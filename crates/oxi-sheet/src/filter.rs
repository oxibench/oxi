//! `sheet.filter`: keep rows matching a small, safe expression language.
//!
//! ```text
//! expr    = or
//! or      = and *( "or" and )
//! and     = not *( "and" not )
//! not     = "not" not | pred
//! pred    = "(" expr ")" | operand [ cmp-op operand | "contains" operand
//!         | "starts_with" operand | "ends_with" operand | "is" ["not"] "null" ]
//! operand = column | 'text' | "text" | number | true | false | null
//! column  = bare name (letters, digits, _ and .) | `any name` | [any name]
//! cmp-op  = = | == | != | <> | < | <= | > | >=
//! ```
//!
//! Keywords are case-insensitive. A comparison with an empty cell is false,
//! as in SQL; use `is null` to find empty cells. A bare column is true when
//! the cell is `true`. Nothing is ever evaluated beyond this grammar.

use crate::table::{CellRef, get, sheet_rows, take_rows};
use crate::tools::apply_to_sheets;
use crate::{infer::parse_float, one_table, table::parse_datetime};
use oxi_core::ir::{Column, Sheet};
use oxi_core::{
    Ctx, IrKind, Kind, OptionSchema, OxiError, Result, Signature, Tool, ToolOptions, Value,
};
use std::cmp::Ordering;

/// Longest accepted expression, in bytes.
const MAX_EXPR: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Lit {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Operand {
    Col(String),
    Lit(Lit),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Op {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Contains,
    StartsWith,
    EndsWith,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Expr {
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Not(Box<Expr>),
    Cmp(Operand, Op, Operand),
    IsNull(Operand, bool),
    Truthy(Operand),
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Word(String),
    Col(String),
    Str(String),
    Num(String),
    LParen,
    RParen,
    Op(Op),
}

fn perr(msg: impl Into<String>) -> OxiError {
    OxiError::usage("E-SHEET-FILTER", msg.into()).with_hint(
        "example: age >= 18 and (city = 'Oslo' or name contains 'son') and email is not null",
    )
}

fn lex(src: &str) -> Result<Vec<Tok>> {
    let chars: Vec<char> = src.chars().collect();
    let mut toks = Vec::new();
    let mut i = 0usize;
    while let Some(&c) = chars.get(i) {
        match c {
            c if c.is_whitespace() => i += 1,
            '(' => {
                toks.push(Tok::LParen);
                i += 1;
            }
            ')' => {
                toks.push(Tok::RParen);
                i += 1;
            }
            '\'' | '"' | '`' | '[' => {
                let close = if c == '[' { ']' } else { c };
                let mut s = String::new();
                i += 1;
                loop {
                    match chars.get(i) {
                        None => {
                            return Err(perr(format!("unterminated {c} at the end of the filter")));
                        }
                        // A doubled quote inside a string is a literal quote.
                        Some(&q) if q == close && chars.get(i + 1) == Some(&close) && c != '[' => {
                            s.push(q);
                            i += 2;
                        }
                        Some(&q) if q == close => {
                            i += 1;
                            break;
                        }
                        Some(&q) => {
                            s.push(q);
                            i += 1;
                        }
                    }
                }
                toks.push(if c == '`' || c == '[' {
                    Tok::Col(s)
                } else {
                    Tok::Str(s)
                });
            }
            '=' | '!' | '<' | '>' => {
                let next = chars.get(i + 1).copied();
                let (op, len) = match (c, next) {
                    ('=', Some('=')) => (Op::Eq, 2),
                    ('=', _) => (Op::Eq, 1),
                    ('!', Some('=')) => (Op::Ne, 2),
                    ('<', Some('>')) => (Op::Ne, 2),
                    ('<', Some('=')) => (Op::Le, 2),
                    ('<', _) => (Op::Lt, 1),
                    ('>', Some('=')) => (Op::Ge, 2),
                    ('>', _) => (Op::Gt, 1),
                    _ => return Err(perr("`!` must be followed by `=`; use `not` to negate")),
                };
                toks.push(Tok::Op(op));
                i += len;
            }
            c if c.is_ascii_digit()
                || (c == '-' && chars.get(i + 1).is_some_and(char::is_ascii_digit)) =>
            {
                let start = i;
                i += 1;
                while chars.get(i).is_some_and(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-' | '_' | ':')
                }) {
                    // Allow exponents but stop a minus that starts a new token.
                    if matches!(chars.get(i), Some('+' | '-'))
                        && !matches!(chars.get(i - 1), Some('e' | 'E'))
                        && !looks_like_date(&chars[start..i])
                    {
                        break;
                    }
                    i += 1;
                }
                toks.push(Tok::Num(chars[start..i].iter().collect()));
            }
            c if c.is_alphanumeric() || c == '_' => {
                let start = i;
                while chars
                    .get(i)
                    .is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '.'))
                {
                    i += 1;
                }
                toks.push(Tok::Word(chars[start..i].iter().collect()));
            }
            other => {
                return Err(perr(format!(
                    "unexpected character `{other}` in the filter"
                )));
            }
        }
    }
    Ok(toks)
}

fn looks_like_date(prefix: &[char]) -> bool {
    prefix.len() >= 4 && prefix.iter().take(4).all(char::is_ascii_digit)
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
    depth: u32,
    max_depth: u32,
}

fn kw(t: Option<&Tok>, word: &str) -> bool {
    matches!(t, Some(Tok::Word(w)) if w.eq_ignore_ascii_case(word))
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }
    fn bump(&mut self) -> Option<Tok> {
        let t = self.toks.get(self.pos).cloned();
        self.pos += 1;
        t
    }
    fn enter(&mut self) -> Result<()> {
        self.depth += 1;
        if self.depth > self.max_depth {
            return Err(perr(format!(
                "the filter nests deeper than {} levels",
                self.max_depth
            )));
        }
        Ok(())
    }
    fn or(&mut self) -> Result<Expr> {
        self.enter()?;
        let mut left = self.and()?;
        while kw(self.peek(), "or") {
            self.pos += 1;
            left = Expr::Or(Box::new(left), Box::new(self.and()?));
        }
        self.depth -= 1;
        Ok(left)
    }
    fn and(&mut self) -> Result<Expr> {
        let mut left = self.not()?;
        while kw(self.peek(), "and") {
            self.pos += 1;
            left = Expr::And(Box::new(left), Box::new(self.not()?));
        }
        Ok(left)
    }
    fn not(&mut self) -> Result<Expr> {
        if kw(self.peek(), "not") {
            self.pos += 1;
            self.enter()?;
            let inner = self.not()?;
            self.depth -= 1;
            return Ok(Expr::Not(Box::new(inner)));
        }
        self.pred()
    }
    fn pred(&mut self) -> Result<Expr> {
        if self.peek() == Some(&Tok::LParen) {
            self.pos += 1;
            let e = self.or()?;
            if self.bump() != Some(Tok::RParen) {
                return Err(perr("missing `)`"));
            }
            return Ok(e);
        }
        let left = self.operand()?;
        let op = match self.peek() {
            Some(Tok::Op(op)) => Some(*op),
            t if kw(t, "contains") => Some(Op::Contains),
            t if kw(t, "starts_with") => Some(Op::StartsWith),
            t if kw(t, "ends_with") => Some(Op::EndsWith),
            t if kw(t, "is") => {
                self.pos += 1;
                let negate = kw(self.peek(), "not");
                if negate {
                    self.pos += 1;
                }
                if !kw(self.peek(), "null") {
                    return Err(perr("expected `null` after `is`"));
                }
                self.pos += 1;
                return Ok(Expr::IsNull(left, negate));
            }
            _ => None,
        };
        match op {
            Some(op) => {
                self.pos += 1;
                let right = self.operand()?;
                Ok(Expr::Cmp(left, op, right))
            }
            None => match left {
                Operand::Col(_) | Operand::Lit(Lit::Bool(_)) => Ok(Expr::Truthy(left)),
                Operand::Lit(l) => Err(perr(format!("a lone value `{l:?}` is not a condition"))),
            },
        }
    }
    fn operand(&mut self) -> Result<Operand> {
        match self.bump() {
            Some(Tok::Col(c)) => Ok(Operand::Col(c)),
            Some(Tok::Str(s)) => Ok(Operand::Lit(Lit::Str(s))),
            Some(Tok::Num(n)) => {
                if let Ok(i) = n.parse::<i64>() {
                    Ok(Operand::Lit(Lit::Int(i)))
                } else if let Some(f) = n.parse::<f64>().ok().filter(|f| f.is_finite()) {
                    Ok(Operand::Lit(Lit::Float(f)))
                } else if parse_datetime(&n).is_some() {
                    Ok(Operand::Lit(Lit::Str(n)))
                } else {
                    Err(perr(format!("`{n}` is not a number")))
                }
            }
            Some(Tok::Word(w)) => {
                let lower = w.to_ascii_lowercase();
                Ok(match lower.as_str() {
                    "true" => Operand::Lit(Lit::Bool(true)),
                    "false" => Operand::Lit(Lit::Bool(false)),
                    "null" => Operand::Lit(Lit::Null),
                    "and" | "or" | "not" | "is" | "contains" | "starts_with" | "ends_with" => {
                        return Err(perr(format!("expected a column or value, found `{w}`")));
                    }
                    _ => Operand::Col(w),
                })
            }
            Some(Tok::LParen) => Err(perr("expected a column or value, found `(`")),
            Some(Tok::RParen) => Err(perr("unexpected `)`")),
            Some(Tok::Op(_)) => Err(perr("expected a column or value before the operator")),
            None => Err(perr("the filter ends too early")),
        }
    }
}

/// Parse a filter expression. Fails with `E-SHEET-FILTER`.
pub(crate) fn parse(src: &str, max_depth: u32) -> Result<Expr> {
    if src.len() > MAX_EXPR {
        return Err(perr("the filter is longer than 64 KB"));
    }
    let toks = lex(src)?;
    if toks.is_empty() {
        return Err(perr("the filter is empty"));
    }
    let mut p = Parser {
        toks,
        pos: 0,
        depth: 0,
        max_depth: max_depth.max(1),
    };
    let e = p.or()?;
    if let Some(t) = p.peek() {
        return Err(perr(format!("unexpected {t:?} after a complete condition")));
    }
    Ok(e)
}

/// Columns an expression refers to.
pub(crate) fn columns(e: &Expr, out: &mut Vec<String>) {
    let mut op = |o: &Operand| {
        if let Operand::Col(c) = o
            && !out.contains(c)
        {
            out.push(c.clone());
        }
    };
    match e {
        Expr::And(a, b) | Expr::Or(a, b) => {
            columns(a, out);
            columns(b, out);
        }
        Expr::Not(a) => columns(a, out),
        Expr::Cmp(a, _, b) => {
            op(a);
            op(b);
        }
        Expr::IsNull(a, _) | Expr::Truthy(a) => op(a),
    }
}

fn resolve<'a>(o: &'a Operand, sheet: &'a Sheet, row: usize) -> CellRef<'a> {
    match o {
        Operand::Col(name) => sheet
            .columns
            .iter()
            .find(|(n, _)| n == name)
            .map_or(CellRef::Null, |(_, c)| get(c, row)),
        Operand::Lit(Lit::Null) => CellRef::Null,
        Operand::Lit(Lit::Bool(b)) => CellRef::Bool(*b),
        Operand::Lit(Lit::Int(i)) => CellRef::Int(*i),
        Operand::Lit(Lit::Float(f)) => CellRef::Float(*f),
        Operand::Lit(Lit::Str(s)) => CellRef::Str(s),
    }
}

fn compare(a: CellRef<'_>, b: CellRef<'_>) -> Option<Ordering> {
    use CellRef as C;
    match (a, b) {
        (C::Null, _) | (_, C::Null) => None,
        (C::Int(x), C::Int(y)) => Some(x.cmp(&y)),
        (C::Bool(x), C::Bool(y)) => Some(x.cmp(&y)),
        (C::Date(x), C::Date(y)) => Some(x.cmp(&y)),
        (C::Date(x), C::Str(s)) => parse_datetime(s).map(|y| x.cmp(&y)),
        (C::Str(s), C::Date(y)) => parse_datetime(s).map(|x| x.cmp(&y)),
        (C::Str(x), C::Str(y)) => Some(x.cmp(y)),
        (x, y) => match (x.as_f64(), y.as_f64()) {
            (Some(p), Some(q)) => p.partial_cmp(&q),
            (Some(p), None) => match y {
                C::Str(s) => parse_float(s.trim())
                    .or_else(|| s.trim().parse().ok())
                    .and_then(|q: f64| p.partial_cmp(&q)),
                _ => Some(x.display().cmp(&y.display())),
            },
            (None, Some(q)) => match x {
                C::Str(s) => s.trim().parse::<f64>().ok().and_then(|p| p.partial_cmp(&q)),
                _ => Some(x.display().cmp(&y.display())),
            },
            (None, None) => Some(x.display().cmp(&y.display())),
        },
    }
}

/// Evaluate an expression on one row.
pub(crate) fn eval(e: &Expr, sheet: &Sheet, row: usize) -> bool {
    match e {
        Expr::And(a, b) => eval(a, sheet, row) && eval(b, sheet, row),
        Expr::Or(a, b) => eval(a, sheet, row) || eval(b, sheet, row),
        Expr::Not(a) => !eval(a, sheet, row),
        Expr::IsNull(o, negate) => resolve(o, sheet, row).is_null() != *negate,
        Expr::Truthy(o) => matches!(resolve(o, sheet, row), CellRef::Bool(true)),
        Expr::Cmp(l, op, r) => {
            let (a, b) = (resolve(l, sheet, row), resolve(r, sheet, row));
            if a.is_null() || b.is_null() {
                return false;
            }
            match op {
                Op::Contains => a.display().contains(&b.display()),
                Op::StartsWith => a.display().starts_with(&b.display()),
                Op::EndsWith => a.display().ends_with(&b.display()),
                cmp => compare(a, b).is_some_and(|o| match cmp {
                    Op::Eq => o == Ordering::Equal,
                    Op::Ne => o != Ordering::Equal,
                    Op::Lt => o == Ordering::Less,
                    Op::Le => o != Ordering::Greater,
                    Op::Gt => o == Ordering::Greater,
                    Op::Ge => o != Ordering::Less,
                    _ => false,
                }),
            }
        }
    }
}

#[derive(ToolOptions)]
struct FilterOpts {
    /// Condition rows must meet, such as `age >= 18 and city = 'Oslo'`
    #[opt(positional, alias = "where")]
    expr: String,
}

/// `sheet.filter`
pub(crate) struct Filter;
impl Tool for Filter {
    fn id(&self) -> &'static str {
        "sheet.filter"
    }
    fn summary(&self) -> &'static str {
        "Keep rows that match a condition (comparisons, and/or/not, contains, is null)"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Table))
    }
    fn options(&self) -> &'static OptionSchema {
        FilterOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = FilterOpts::from_options(opts)?;
        let expr = parse(&o.expr, ctx.limits.max_depth)?;
        let mut cols = Vec::new();
        columns(&expr, &mut cols);
        let table = one_table(inputs)?;
        let out = apply_to_sheets(ctx, table, &cols, "filter", |sheet| {
            let rows = sheet_rows(sheet);
            let mut keep = Vec::new();
            for r in 0..rows {
                if r.is_multiple_of(65_536) {
                    ctx.check_cancelled()?;
                }
                if eval(&expr, sheet, r) {
                    keep.push(r);
                }
            }
            Ok(Sheet {
                name: sheet.name.clone(),
                columns: sheet
                    .columns
                    .iter()
                    .map(|(n, c): &(String, Column)| (n.clone(), take_rows(c, &keep)))
                    .collect(),
            })
        })?;
        Ok(vec![out.into()])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_precedence() {
        let e = parse("a = 1 or b = 2 and not c", 64).unwrap();
        assert!(matches!(e, Expr::Or(_, _)));
        let e = parse("(a = 1 or b = 2) and c is not null", 64).unwrap();
        assert!(matches!(e, Expr::And(_, _)));
        let e = parse("[first name] contains 'O''Brien'", 64).unwrap();
        assert_eq!(
            e,
            Expr::Cmp(
                Operand::Col("first name".into()),
                Op::Contains,
                Operand::Lit(Lit::Str("O'Brien".into()))
            )
        );
        let e = parse("d >= 2024-01-01 and x > -1.5e3", 64).unwrap();
        let mut cols = Vec::new();
        columns(&e, &mut cols);
        assert_eq!(cols, vec!["d".to_string(), "x".to_string()]);
    }

    #[test]
    fn rejects_bad_expressions() {
        for bad in [
            "",
            "a =",
            "= 1",
            "a = 1 and",
            "(a = 1",
            "a = 1)",
            "a = 'oops",
            "a ! 1",
            "a is 3",
            "1",
            "a = 1 b = 2",
            "a $ 1",
            "and",
            "not",
            "a contains",
            "x = 1.2.3",
        ] {
            let err = parse(bad, 64).unwrap_err();
            assert_eq!(err.code, "E-SHEET-FILTER", "{bad}");
        }
        let deep = format!("{}a = 1{}", "(".repeat(100), ")".repeat(100));
        assert_eq!(parse(&deep, 64).unwrap_err().code, "E-SHEET-FILTER");
        let nots = format!("{}a", "not ".repeat(100));
        assert_eq!(parse(&nots, 64).unwrap_err().code, "E-SHEET-FILTER");
        assert!(parse(&"a".repeat(70_000), 64).is_err());
    }
}
