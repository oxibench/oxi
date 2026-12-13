//! SPDX expression check against the permissive allow list.
//!
//! An `OR` expression is accepted when one branch is entirely allowed, which is
//! how `cargo-deny` reads dual licenses (`MIT OR GPL-3.0-only` may be used under
//! MIT). An `AND` expression must satisfy every branch. A bare copyleft or
//! non-commercial id fails.

use std::collections::BTreeSet;

/// Union of the task allow list and `deny.toml` `[licenses].allow`.
const ALLOWED: &[&str] = &[
    "MIT",
    "MIT-0",
    "Apache-2.0",
    "Apache-2.0 WITH LLVM-exception",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "Zlib",
    "Unicode-3.0",
    "Unicode-DFS-2016",
    "CC0-1.0",
    "BSL-1.0",
    "MPL-2.0",
    "OFL-1.1",
    "CDLA-Permissive-2.0",
    "bzip2-1.0.6",
];

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Ident(String),
    And,
    Or,
    With,
    LParen,
    RParen,
}

#[derive(Debug, PartialEq)]
enum Expr {
    Atom(String),
    With(String, String),
    And(Vec<Expr>),
    Or(Vec<Expr>),
}

/// `Ok(())` when the expression can be satisfied from the allow list.
pub(crate) fn assess(license: Option<&str>) -> Result<(), String> {
    let Some(raw) = license.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err("no license declared".into());
    };
    let expr = parse(raw).map_err(|e| format!("unparseable license expression ({e})"))?;
    match rejection(&expr) {
        None => Ok(()),
        Some(bad) => Err(describe(&bad)),
    }
}

fn allowed_atom(id: &str) -> bool {
    ALLOWED.iter().any(|a| a.eq_ignore_ascii_case(id))
}

fn allowed_with(license: &str, exception: &str) -> bool {
    let formed = format!("{license} WITH {exception}");
    ALLOWED.iter().any(|a| a.eq_ignore_ascii_case(&formed))
}

fn rejection(expr: &Expr) -> Option<BTreeSet<String>> {
    match expr {
        Expr::Atom(id) => {
            if allowed_atom(id) {
                None
            } else {
                Some(BTreeSet::from([id.clone()]))
            }
        }
        Expr::With(license, exception) => {
            if allowed_with(license, exception) {
                None
            } else {
                Some(BTreeSet::from([format!("{license} WITH {exception}")]))
            }
        }
        Expr::And(parts) => union_failures(parts, false),
        Expr::Or(parts) => union_failures(parts, true),
    }
}

/// `or_mode`: success if any part succeeds. Otherwise success only if every part succeeds.
fn union_failures(parts: &[Expr], or_mode: bool) -> Option<BTreeSet<String>> {
    if parts.is_empty() {
        return Some(BTreeSet::from(["<empty>".into()]));
    }
    let mut bad = BTreeSet::new();
    let mut any_ok = false;
    let mut all_ok = true;
    for part in parts {
        match rejection(part) {
            None => {
                any_ok = true;
            }
            Some(reasons) => {
                all_ok = false;
                bad.extend(reasons);
            }
        }
    }
    let ok = if or_mode { any_ok } else { all_ok };
    if ok { None } else { Some(bad) }
}

fn describe(bad: &BTreeSet<String>) -> String {
    let list = bad.iter().cloned().collect::<Vec<_>>().join(", ");
    let mut tags = Vec::new();
    if bad.iter().any(|t| is_copyleft(t)) {
        tags.push("copyleft");
    }
    if bad.iter().any(|t| is_noncommercial(t)) {
        tags.push("non-commercial");
    }
    if tags.is_empty() {
        format!("rejected: {list}")
    } else {
        format!("rejected: {list}; {}", tags.join(", "))
    }
}

fn is_copyleft(token: &str) -> bool {
    token.split_whitespace().any(|part| {
        let u = part.to_ascii_uppercase();
        u.starts_with("GPL") || u.contains("LGPL") || u.contains("AGPL") || u.contains("SSPL")
    })
}

fn is_noncommercial(token: &str) -> bool {
    let u = token.to_ascii_uppercase();
    u.contains("NONCOMMERCIAL")
        || u.contains("-NC")
        || u.contains("COMMONS-CLAUSE")
        || u.split_whitespace().any(|p| p.starts_with("BUSL"))
}

fn parse(input: &str) -> Result<Expr, String> {
    let toks = tokenize(input)?;
    let mut p = Parser { toks: &toks, i: 0 };
    let expr = parse_expr(&mut p)?;
    if p.i != p.toks.len() {
        return Err("trailing tokens".into());
    }
    Ok(expr)
}

struct Parser<'a> {
    toks: &'a [Tok],
    i: usize,
}

fn parse_expr(p: &mut Parser<'_>) -> Result<Expr, String> {
    let mut parts = vec![parse_and(p)?];
    while p.eat(&Tok::Or) {
        parts.push(parse_and(p)?);
    }
    collapse(parts, true)
}

fn parse_and(p: &mut Parser<'_>) -> Result<Expr, String> {
    let mut parts = vec![parse_factor(p)?];
    while p.eat(&Tok::And) {
        parts.push(parse_factor(p)?);
    }
    collapse(parts, false)
}

fn collapse(parts: Vec<Expr>, or_mode: bool) -> Result<Expr, String> {
    let mut iter = parts.into_iter();
    let Some(first) = iter.next() else {
        return Err("empty expression".into());
    };
    let rest: Vec<Expr> = iter.collect();
    if rest.is_empty() {
        Ok(first)
    } else {
        let mut all = Vec::with_capacity(rest.len() + 1);
        all.push(first);
        all.extend(rest);
        Ok(if or_mode {
            Expr::Or(all)
        } else {
            Expr::And(all)
        })
    }
}

fn parse_factor(p: &mut Parser<'_>) -> Result<Expr, String> {
    let base = parse_primary(p)?;
    if !p.eat(&Tok::With) {
        return Ok(base);
    }
    let exception = p.expect_ident()?;
    match base {
        Expr::Atom(license) => Ok(Expr::With(license, exception)),
        _ => Err("WITH must follow a license id".into()),
    }
}

fn parse_primary(p: &mut Parser<'_>) -> Result<Expr, String> {
    if p.eat(&Tok::LParen) {
        let inner = parse_expr(p)?;
        if !p.eat(&Tok::RParen) {
            return Err("missing closing parenthesis".into());
        }
        return Ok(inner);
    }
    Ok(Expr::Atom(p.expect_ident()?))
}

impl Parser<'_> {
    fn eat(&mut self, tok: &Tok) -> bool {
        if self.toks.get(self.i) == Some(tok) {
            self.i += 1;
            true
        } else {
            false
        }
    }

    fn expect_ident(&mut self) -> Result<String, String> {
        match self.toks.get(self.i) {
            Some(Tok::Ident(id)) => {
                let id = id.clone();
                self.i += 1;
                Ok(id)
            }
            Some(_) => Err("expected a license id".into()),
            None => Err("unexpected end of license expression".into()),
        }
    }
}

fn tokenize(input: &str) -> Result<Vec<Tok>, String> {
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let c = bytes[i];
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match c {
            b'(' => {
                out.push(Tok::LParen);
                i += 1;
            }
            b')' => {
                out.push(Tok::RParen);
                i += 1;
            }
            b'/' => {
                out.push(Tok::Or);
                i += 1;
            }
            _ if is_id_byte(c) => {
                let start = i;
                i += 1;
                while i < bytes.len() && is_id_byte(bytes[i]) {
                    i += 1;
                }
                let word = input
                    .get(start..i)
                    .ok_or_else(|| "license id is not valid UTF-8".to_string())?;
                out.push(word_tok(word));
            }
            _ => {
                return Err(format!("unexpected character '{}'", char::from(c)));
            }
        }
    }
    Ok(out)
}

fn is_id_byte(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'.' || c == b'-' || c == b'+'
}

fn word_tok(word: &str) -> Tok {
    if word.eq_ignore_ascii_case("AND") {
        Tok::And
    } else if word.eq_ignore_ascii_case("OR") {
        Tok::Or
    } else if word.eq_ignore_ascii_case("WITH") {
        Tok::With
    } else {
        Tok::Ident(word.to_string())
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn ok(expr: &str) {
        assert!(assess(Some(expr)).is_ok(), "{expr} should pass");
    }

    fn bad(expr: &str) -> String {
        assess(Some(expr)).expect_err(expr)
    }

    #[test]
    fn permissive_expressions_pass() {
        ok("MIT");
        ok("Apache-2.0");
        ok("MIT OR Apache-2.0");
        ok("Apache-2.0 OR MIT");
        ok("MIT/Apache-2.0");
        ok("Apache-2.0 / MIT");
        ok("Apache-2.0/MIT");
        ok("Unlicense OR MIT");
        ok("Unlicense/MIT");
        ok("Apache-2.0 WITH LLVM-exception");
        ok("Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT");
        ok("(MIT OR Apache-2.0) AND Unicode-3.0");
        ok("BSD-3-Clause AND MIT");
        ok("MIT OR Apache-2.0 OR LGPL-2.1-or-later");
        ok("Apache-2.0 OR GPL-2.0-only");
        ok("0BSD OR MIT OR Apache-2.0");
        ok("Zlib OR Apache-2.0 OR MIT");
        ok("MPL-2.0");
        ok("bzip2-1.0.6");
        ok("CDLA-Permissive-2.0");
        ok("OFL-1.1");
        ok("MIT-0");
    }

    #[test]
    fn gpl_and_ncsa_fail() {
        let gpl = bad("GPL-3.0-only");
        assert!(gpl.contains("copyleft"), "{gpl}");
        assert!(gpl.contains("GPL-3.0-only"), "{gpl}");

        let both = bad("MIT AND GPL-3.0-only");
        assert!(both.contains("copyleft"), "{both}");

        let ncsa = bad("(MIT OR Apache-2.0) AND NCSA");
        assert!(ncsa.contains("NCSA"), "{ncsa}");
        assert!(!ncsa.contains("copyleft"), "{ncsa}");

        let nc = bad("CC-BY-NC-4.0");
        assert!(nc.contains("non-commercial"), "{nc}");
    }

    #[test]
    fn missing_and_garbage_fail() {
        assert!(assess(None).unwrap_err().contains("no license"));
        assert!(assess(Some("  ")).unwrap_err().contains("no license"));
        assert!(assess(Some("MIT AND")).unwrap_err().contains("unparseable"));
        assert!(assess(Some("@@@")).unwrap_err().contains("unparseable"));
    }
}
