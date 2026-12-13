//! Parsing sizes (`2G`) and durations (`60s`).

use oxi::OxiError;

/// Parse a byte size: `1048576`, `512K`, `2G`, `1.5GB`, `2GiB`. Units are binary.
pub fn parse_size(flag: &str, s: &str) -> Result<u64, OxiError> {
    let t = s.trim();
    let split = t
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(t.len());
    let (num, unit) = t.split_at(split);
    let mult: u64 = match unit.trim().to_ascii_lowercase().as_str() {
        "" | "b" => 1,
        "k" | "kb" | "kib" => 1 << 10,
        "m" | "mb" | "mib" => 1 << 20,
        "g" | "gb" | "gib" => 1 << 30,
        "t" | "tb" | "tib" => 1 << 40,
        _ => return Err(bad(flag, s, "a size such as 512M or 2G")),
    };
    let n: f64 = num
        .parse()
        .map_err(|_| bad(flag, s, "a size such as 512M or 2G"))?;
    let v = n * mult as f64;
    if !v.is_finite() || v < 0.0 || v > u64::MAX as f64 {
        return Err(bad(flag, s, "a size such as 512M or 2G"));
    }
    Ok(v as u64)
}

/// Parse a duration into milliseconds: `500ms`, `60s`, `2m`, `1h`; a bare number is seconds.
pub fn parse_duration_ms(flag: &str, s: &str) -> Result<u64, OxiError> {
    let t = s.trim();
    let split = t
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(t.len());
    let (num, unit) = t.split_at(split);
    let mult = match unit.trim().to_ascii_lowercase().as_str() {
        "ms" => 1.0,
        "" | "s" | "sec" => 1000.0,
        "m" | "min" => 60_000.0,
        "h" => 3_600_000.0,
        _ => return Err(bad(flag, s, "a duration such as 500ms, 60s or 2m")),
    };
    let n: f64 = num
        .parse()
        .map_err(|_| bad(flag, s, "a duration such as 500ms, 60s or 2m"))?;
    let v = n * mult;
    if !v.is_finite() || v < 0.0 || v > u64::MAX as f64 {
        return Err(bad(flag, s, "a duration such as 500ms, 60s or 2m"));
    }
    Ok(v.round() as u64)
}

/// Parse a plain count.
pub fn parse_count(flag: &str, s: &str) -> Result<u64, OxiError> {
    s.trim()
        .replace('_', "")
        .parse()
        .map_err(|_| bad(flag, s, "a whole number"))
}

fn bad(flag: &str, got: &str, want: &str) -> OxiError {
    OxiError::usage(
        "E-CLI-VALUE",
        format!("--{flag} expects {want}, got `{got}`"),
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn sizes() {
        assert_eq!(parse_size("x", "2G").unwrap(), 2 << 30);
        assert_eq!(parse_size("x", "512m").unwrap(), 512 << 20);
        assert_eq!(parse_size("x", "1.5KB").unwrap(), 1536);
        assert_eq!(parse_size("x", "100").unwrap(), 100);
        assert_eq!(parse_size("x", "2GiB").unwrap(), 2 << 30);
        assert_eq!(parse_size("x", "two").unwrap_err().code, "E-CLI-VALUE");
        assert!(parse_size("x", "3Q").is_err());
    }

    #[test]
    fn durations() {
        assert_eq!(parse_duration_ms("t", "60s").unwrap(), 60_000);
        assert_eq!(parse_duration_ms("t", "500ms").unwrap(), 500);
        assert_eq!(parse_duration_ms("t", "2m").unwrap(), 120_000);
        assert_eq!(parse_duration_ms("t", "1.5").unwrap(), 1500);
        assert!(parse_duration_ms("t", "soon").is_err());
        assert_eq!(parse_count("n", "10_000").unwrap(), 10_000);
    }
}
