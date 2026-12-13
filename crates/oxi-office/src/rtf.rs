//! Rich Text Format codec.
//!
//! Reading tokenizes the file into a group tree (depth checked against
//! `ctx.limits`), then interprets it with group-scoped state: font and colour
//! tables, the style sheet (for headings, quotes and code), list tables,
//! paragraph and character formatting, tables with horizontal and vertical
//! merges, footnotes, fields (hyperlinks, PAGE, NUMPAGES), PNG and JPEG
//! pictures, headers and footers, and page setup. Objects are never run: an
//! embedded object contributes only its cached result picture.
//!
//! Writing is lossy: list numbering formats beyond bullet and decimal, image
//! formats other than PNG and JPEG, and cell alignment details are dropped.

use crate::docx::{Semantic, semantic_para_style};
use crate::util::{self, from_twips, twips};
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Field, Inline, Meta, ParaStyle, Resource, TextStyle,
};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::{BTreeSet, HashMap};

// ---------------------------------------------------------------- tokenizer

#[derive(Debug, Clone)]
enum Tok {
    Group(Vec<Tok>),
    Word(String, Option<i32>),
    Sym(char),
    Hex(u8),
    Text(String),
    Bin(Vec<u8>),
}

fn tokenize(ctx: &Ctx, data: &[u8]) -> Result<Vec<Tok>> {
    let start = data
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(data.len());
    if !data.get(start..).is_some_and(|d| d.starts_with(b"{\\rtf")) {
        return Err(OxiError::corrupt(
            "E-OFFICE-RTF",
            "the file is not RTF: it does not start with `{\\rtf`",
        ));
    }
    let mut stack: Vec<Vec<Tok>> = vec![Vec::new()];
    let mut text = String::new();
    let mut i = start;
    let mut steps: u64 = 0;
    let flush = |text: &mut String, stack: &mut Vec<Vec<Tok>>| {
        if !text.is_empty()
            && let Some(top) = stack.last_mut()
        {
            top.push(Tok::Text(std::mem::take(text)));
        }
    };
    while let Some(&b) = data.get(i) {
        steps += 1;
        if steps.is_multiple_of(65_536) {
            ctx.check_cancelled()?;
        }
        match b {
            b'{' => {
                flush(&mut text, &mut stack);
                stack.push(Vec::new());
                ctx.limits
                    .check_depth(stack.len().saturating_sub(1) as u32)?;
                i += 1;
            }
            b'}' => {
                flush(&mut text, &mut stack);
                if stack.len() > 1 {
                    let g = stack.pop().unwrap_or_default();
                    if let Some(top) = stack.last_mut() {
                        top.push(Tok::Group(g));
                    }
                }
                i += 1;
            }
            b'\\' => {
                flush(&mut text, &mut stack);
                i += 1;
                let Some(&c) = data.get(i) else {
                    break;
                };
                if c.is_ascii_alphabetic() {
                    let ws = i;
                    while data.get(i).is_some_and(|c| c.is_ascii_alphabetic()) && i - ws < 32 {
                        i += 1;
                    }
                    let word =
                        String::from_utf8_lossy(data.get(ws..i).unwrap_or_default()).into_owned();
                    let mut param = None;
                    let neg = data.get(i) == Some(&b'-')
                        && data.get(i + 1).is_some_and(u8::is_ascii_digit);
                    if neg {
                        i += 1;
                    }
                    if data.get(i).is_some_and(u8::is_ascii_digit) {
                        let mut v: i64 = 0;
                        let mut digits = 0;
                        while let Some(d) = data.get(i).filter(|d| d.is_ascii_digit()) {
                            if digits < 10 {
                                v = v * 10 + i64::from(d - b'0');
                            }
                            digits += 1;
                            i += 1;
                        }
                        let v = if neg { -v } else { v };
                        param = Some(v.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32);
                    }
                    if data.get(i) == Some(&b' ') {
                        i += 1;
                    }
                    if word == "bin" {
                        let n = usize::try_from(param.unwrap_or(0).max(0)).unwrap_or(0);
                        let end = i.saturating_add(n).min(data.len());
                        let bytes = data.get(i..end).unwrap_or_default().to_vec();
                        if let Some(top) = stack.last_mut() {
                            top.push(Tok::Bin(bytes));
                        }
                        i = end;
                    } else if let Some(top) = stack.last_mut() {
                        top.push(Tok::Word(word, param));
                    }
                } else if c == b'\'' {
                    let h = data.get(i + 1..i + 3).unwrap_or_default();
                    let v = std::str::from_utf8(h)
                        .ok()
                        .and_then(|s| u8::from_str_radix(s, 16).ok());
                    if let (Some(v), Some(top)) = (v, stack.last_mut()) {
                        top.push(Tok::Hex(v));
                    }
                    i += 3;
                } else if c == b'\n' || c == b'\r' {
                    if let Some(top) = stack.last_mut() {
                        top.push(Tok::Word("par".into(), None));
                    }
                    i += 1;
                } else {
                    if let Some(top) = stack.last_mut() {
                        top.push(Tok::Sym(c as char));
                    }
                    i += 1;
                }
            }
            b'\r' | b'\n' | 0 => i += 1,
            _ => {
                // Collect a run of plain bytes. RTF is 7-bit; stray 8-bit bytes read as cp1252.
                let ws = i;
                while data
                    .get(i)
                    .is_some_and(|c| !matches!(c, b'{' | b'}' | b'\\' | b'\r' | b'\n' | 0))
                {
                    i += 1;
                }
                for &c in data.get(ws..i).unwrap_or_default() {
                    text.push(crate::txt::cp1252(c));
                }
            }
        }
    }
    flush(&mut text, &mut stack);
    // Close groups left open by truncation.
    while stack.len() > 1 {
        let g = stack.pop().unwrap_or_default();
        if let Some(top) = stack.last_mut() {
            top.push(Tok::Group(g));
        }
    }
    Ok(stack.pop().unwrap_or_default())
}

/// What the prober reports about an RTF file.
#[derive(Debug, Default)]
pub struct RtfInfo {
    /// `\nofpages` from the info group.
    pub pages: Option<u64>,
    /// `\author`.
    pub author: Option<String>,
    /// `\operator` (last editor).
    pub operator: Option<String>,
    /// `\title`.
    pub title: Option<String>,
    /// `\object` groups (embedded OLE objects).
    pub objects: u64,
    /// Linked objects and INCLUDEPICTURE / INCLUDETEXT fields.
    pub linked: u64,
    /// HYPERLINK fields.
    pub hyperlinks: u64,
    /// `\pict` groups.
    pub pictures: u64,
}

/// Scan an RTF file's structure without converting it.
pub fn probe_info(ctx: &Ctx, data: &[u8]) -> Result<RtfInfo> {
    let root = tokenize(ctx, data)?;
    let mut info = RtfInfo::default();
    let mut stack: Vec<&[Tok]> = vec![&root];
    while let Some(toks) = stack.pop() {
        if let Some((w, _)) = word_of(toks) {
            let text = || {
                let s = plain_text(toks.get(1..).unwrap_or_default())
                    .trim()
                    .to_string();
                (!s.is_empty()).then_some(s)
            };
            match w {
                "object" => {
                    info.objects += 1;
                    if has_word(toks, "objautlink") || has_word(toks, "objlink") {
                        info.linked += 1;
                    }
                }
                "pict" => info.pictures += 1,
                "author" => info.author = text(),
                "operator" => info.operator = text(),
                "title" => info.title = text(),
                "fldinst" => {
                    let s = plain_text(toks).to_ascii_uppercase();
                    let kind = s.split_whitespace().next().unwrap_or_default().to_string();
                    match kind.as_str() {
                        "HYPERLINK" => info.hyperlinks += 1,
                        "INCLUDEPICTURE" | "INCLUDETEXT" | "LINK" => info.linked += 1,
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        if let Some(n) = param(toks, "nofpages") {
            info.pages = u64::try_from(n).ok();
        }
        for t in toks {
            if let Tok::Group(g) = t {
                stack.push(g);
            }
        }
    }
    Ok(info)
}

// ---------------------------------------------------------------- reader state

#[derive(Debug, Clone, Default)]
struct CharProps {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    sup: bool,
    sub: bool,
    small_caps: bool,
    caps: bool,
    hidden: bool,
    font: Option<i32>,
    size_hp: Option<i32>,
    color: i32,
    highlight: i32,
    shading: i32,
}

#[derive(Debug, Clone, Default)]
struct ParaProps {
    align: Align,
    li: i32,
    ri: i32,
    fi: i32,
    sb: i32,
    sa: i32,
    sl: i32,
    slmult: bool,
    keep: bool,
    pagebb: bool,
    intbl: bool,
    ls: Option<i32>,
    ilvl: i32,
    style: i32,
    outline: Option<i32>,
}

#[derive(Debug, Clone)]
struct St {
    cp: CharProps,
    pp: ParaProps,
    uc: i32,
    default_font: Option<i32>,
}

#[derive(Debug, Clone, Default)]
struct CellDef {
    right: i32,
    hmerge_first: bool,
    hmerge: bool,
    vmerge_first: bool,
    vmerge: bool,
    fill: i32,
}

#[derive(Debug, Clone)]
struct RawCell {
    blocks: Vec<Block>,
    def: CellDef,
}

enum Item {
    Para { pp: ParaProps, inlines: Vec<Inline> },
    Block(Block),
    Row { cells: Vec<RawCell>, header: bool },
}

#[derive(Default)]
struct Sink {
    items: Vec<Item>,
    cur: Vec<Inline>,
    cell_items: Vec<Item>,
    row_cells: Vec<RawCell>,
    rowdef: Vec<CellDef>,
    pending: CellDef,
    row_header: bool,
}

struct Reader<'a> {
    ctx: &'a Ctx,
    fonts: HashMap<i32, String>,
    colors: Vec<Option<Color>>,
    styles: HashMap<i32, String>,
    lists: HashMap<i32, Vec<(bool, u32)>>,
    overrides: HashMap<i32, i32>,
    sinks: Vec<Sink>,
    resources: Vec<Resource>,
    header: Option<Vec<Block>>,
    footer: Option<Vec<Block>>,
    doc: Doc,
    warned: BTreeSet<&'static str>,
    steps: u64,
    note_depth: u32,
}

fn word_of(toks: &[Tok]) -> Option<(&str, bool)> {
    match toks.first() {
        Some(Tok::Word(w, _)) => Some((w.as_str(), false)),
        Some(Tok::Sym('*')) => match toks.get(1) {
            Some(Tok::Word(w, _)) => Some((w.as_str(), true)),
            _ => Some(("", true)),
        },
        _ => None,
    }
}

fn plain_text(toks: &[Tok]) -> String {
    let mut s = String::new();
    for t in toks {
        match t {
            Tok::Text(x) => s.push_str(x),
            Tok::Hex(h) => s.push(crate::txt::cp1252(*h)),
            Tok::Sym(c) if matches!(c, '\\' | '{' | '}') => s.push(*c),
            Tok::Group(g) => s.push_str(&plain_text(g)),
            _ => {}
        }
    }
    s
}

fn param(toks: &[Tok], name: &str) -> Option<i32> {
    toks.iter().find_map(|t| match t {
        Tok::Word(w, p) if w == name => Some(p.unwrap_or(0)),
        _ => None,
    })
}

fn has_word(toks: &[Tok], name: &str) -> bool {
    toks.iter()
        .any(|t| matches!(t, Tok::Word(w, _) if w == name))
}

const SKIP: &[&str] = &[
    "filetbl",
    "rsidtbl",
    "generator",
    "xmlnstbl",
    "themedata",
    "colorschememapping",
    "latentstyles",
    "datastore",
    "pgdsctbl",
    "pntext",
    "pntxta",
    "pntxtb",
    "pn",
    "listtext",
    "nonshppict",
    "bkmkstart",
    "bkmkend",
    "annotation",
    "atnid",
    "atnauthor",
    "revtbl",
    "protusertbl",
    "userprops",
    "docvar",
    "mmathPr",
    "wgrffmtfilter",
    "fchars",
    "lchars",
    "template",
    "xe",
    "tc",
    "deleted",
    "ftnsep",
    "ftnsepc",
    "aftnsep",
    "aftnsepc",
    "headerl",
    "headerf",
    "footerl",
    "footerf",
    "objdata",
    "objclass",
    "objname",
    "blipuid",
    "passwordhash",
];

/// RTF to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let root = tokenize(ctx, data)?;
    let body = match root.as_slice() {
        [Tok::Group(g)] => g.clone(),
        other => other.to_vec(),
    };
    let mut r = Reader {
        ctx,
        fonts: HashMap::new(),
        colors: Vec::new(),
        styles: HashMap::new(),
        lists: HashMap::new(),
        overrides: HashMap::new(),
        sinks: vec![Sink::default()],
        resources: Vec::new(),
        header: None,
        footer: None,
        doc: Doc::default(),
        warned: BTreeSet::new(),
        steps: 0,
        note_depth: 0,
    };
    let st = St {
        cp: CharProps::default(),
        pp: ParaProps::default(),
        uc: 1,
        default_font: None,
    };
    r.run(&body, st, 0)?;
    let blocks = r.finish_sink();
    let mut doc = std::mem::take(&mut r.doc);
    doc.blocks = blocks;
    doc.header = r.header.take().unwrap_or_default();
    doc.footer = r.footer.take().unwrap_or_default();
    doc.resources = std::mem::take(&mut r.resources);
    util::normalize_doc(&mut doc);
    Ok(doc)
}

impl Reader<'_> {
    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    fn sink(&mut self) -> &mut Sink {
        if self.sinks.is_empty() {
            self.sinks.push(Sink::default());
        }
        let n = self.sinks.len() - 1;
        &mut self.sinks[n]
    }

    fn color(&self, i: i32) -> Option<Color> {
        usize::try_from(i)
            .ok()
            .and_then(|i| self.colors.get(i))
            .copied()
            .flatten()
    }

    fn text_style(&self, st: &St) -> TextStyle {
        let cp = &st.cp;
        let font = cp
            .font
            .filter(|f| Some(*f) != st.default_font)
            .and_then(|f| self.fonts.get(&f).cloned());
        let highlight = if cp.highlight > 0 {
            self.color(cp.highlight)
        } else if cp.shading > 0 {
            self.color(cp.shading)
        } else {
            None
        };
        TextStyle {
            bold: cp.bold,
            italic: cp.italic,
            underline: cp.underline,
            strike: cp.strike,
            superscript: cp.sup,
            subscript: cp.sub,
            small_caps: cp.small_caps,
            code: false,
            font,
            size: cp
                .size_hp
                .filter(|s| *s > 0 && *s != 24)
                .map(|s| s as f32 / 2.0),
            color: if cp.color > 0 {
                self.color(cp.color)
            } else {
                None
            },
            highlight,
            letter_spacing: None,
        }
    }

    fn push_text(&mut self, st: &St, s: &str) {
        if st.cp.hidden || s.is_empty() {
            return;
        }
        let text = if st.cp.caps {
            s.to_uppercase()
        } else {
            s.to_string()
        };
        let style = self.text_style(st);
        self.sink().cur.push(Inline::Text { text, style });
    }

    /// Interpret a token list with group-scoped state.
    fn run(&mut self, toks: &[Tok], mut st: St, depth: u32) -> Result<()> {
        self.ctx.limits.check_depth(depth)?;
        if let Some((w, star)) = word_of(toks)
            && self.destination(w, star, toks, &st, depth)?
        {
            return Ok(());
        }
        let mut skip = 0i32;
        let mut pending_bytes: Vec<u8> = Vec::new();
        for t in toks {
            self.steps += 1;
            if self.steps.is_multiple_of(4096) {
                self.ctx.check_cancelled()?;
            }
            if !matches!(t, Tok::Hex(_)) && !pending_bytes.is_empty() {
                let s: String = pending_bytes
                    .iter()
                    .map(|b| crate::txt::cp1252(*b))
                    .collect();
                pending_bytes.clear();
                self.push_text(&st, &s);
            }
            match t {
                Tok::Group(g) => {
                    skip = 0;
                    self.run(g, st.clone(), depth + 1)?;
                }
                Tok::Text(s) => {
                    let mut chars = s.chars();
                    while skip > 0 {
                        if chars.next().is_none() {
                            break;
                        }
                        skip -= 1;
                    }
                    let rest: String = chars.collect();
                    self.push_text(&st, &rest);
                }
                Tok::Hex(h) => {
                    if skip > 0 {
                        skip -= 1;
                    } else {
                        pending_bytes.push(*h);
                    }
                }
                Tok::Bin(_) => {}
                Tok::Sym(c) => {
                    skip = 0;
                    match c {
                        '\\' | '{' | '}' => self.push_text(&st, &c.to_string()),
                        '~' => self.push_text(&st, "\u{a0}"),
                        '_' => self.push_text(&st, "\u{2011}"),
                        '-' => {}
                        _ => {}
                    }
                }
                Tok::Word(w, p) => {
                    if w == "u" {
                        let v = p.unwrap_or(0);
                        let code = if v < 0 { v + 65_536 } else { v };
                        let ch = u32::try_from(code).ok().and_then(char::from_u32);
                        self.push_text(&st, &ch.unwrap_or('\u{fffd}').to_string());
                        skip = st.uc.max(0);
                        continue;
                    }
                    skip = 0;
                    self.word(w, *p, &mut st)?;
                }
            }
        }
        if !pending_bytes.is_empty() {
            let s: String = pending_bytes
                .iter()
                .map(|b| crate::txt::cp1252(*b))
                .collect();
            self.push_text(&st, &s);
        }
        Ok(())
    }

    fn word(&mut self, w: &str, p: Option<i32>, st: &mut St) -> Result<()> {
        let on = p != Some(0);
        let v = p.unwrap_or(0);
        let cp = &mut st.cp;
        let pp = &mut st.pp;
        match w {
            // character formatting
            "plain" => {
                *cp = CharProps {
                    font: st.default_font,
                    ..CharProps::default()
                }
            }
            "b" => cp.bold = on,
            "i" => cp.italic = on,
            "ul" | "uld" | "uldb" | "uldash" | "ulth" | "ulw" | "ulwave" => cp.underline = on,
            "ulnone" => cp.underline = false,
            "strike" | "striked" => cp.strike = on,
            "super" => {
                cp.sup = on;
                cp.sub = false;
            }
            "sub" => {
                cp.sub = on;
                cp.sup = false;
            }
            "nosupersub" => {
                cp.sup = false;
                cp.sub = false;
            }
            "up" => cp.sup = v > 0,
            "dn" => cp.sub = v > 0,
            "scaps" => cp.small_caps = on,
            "caps" => cp.caps = on,
            "v" => cp.hidden = on,
            "f" => cp.font = Some(v),
            "fs" => cp.size_hp = Some(v),
            "cf" => cp.color = v,
            "highlight" => cp.highlight = v,
            "cb" | "chcbpat" => cp.shading = v,
            "uc" => st.uc = v.clamp(0, 8),
            "deff" => {
                st.default_font = Some(v);
                cp.font = Some(v);
            }
            // paragraph formatting
            "pard" => {
                *pp = ParaProps::default();
            }
            "ql" => pp.align = Align::Left,
            "qc" => pp.align = Align::Center,
            "qr" => pp.align = Align::Right,
            "qj" | "qd" => pp.align = Align::Justify,
            "li" | "lin" => pp.li = v,
            "ri" | "rin" => pp.ri = v,
            "fi" => pp.fi = v,
            "sb" => pp.sb = v,
            "sa" => pp.sa = v,
            "sl" => pp.sl = v,
            "slmult" => pp.slmult = on,
            "keepn" => pp.keep = on,
            "pagebb" => pp.pagebb = on,
            "intbl" => pp.intbl = on,
            "ls" => pp.ls = Some(v),
            "ilvl" => pp.ilvl = v.clamp(0, 8),
            "s" => pp.style = v,
            "outlinelevel" => pp.outline = Some(v),
            // breaks and special characters
            "par" | "sect" => self.end_para(st)?,
            "line" => self.sink().cur.push(Inline::LineBreak),
            "page" => {
                self.end_para_if_nonempty(st)?;
                self.sink().items.push(Item::Block(Block::PageBreak));
            }
            "tab" => self.push_text(st, "\t"),
            "emdash" => self.push_text(st, "\u{2014}"),
            "endash" => self.push_text(st, "\u{2013}"),
            "emspace" | "enspace" | "qmspace" => self.push_text(st, " "),
            "bullet" => self.push_text(st, "\u{2022}"),
            "lquote" => self.push_text(st, "\u{2018}"),
            "rquote" => self.push_text(st, "\u{2019}"),
            "ldblquote" => self.push_text(st, "\u{201c}"),
            "rdblquote" => self.push_text(st, "\u{201d}"),
            "chpgn" => self.sink().cur.push(Inline::Field(Field::PageNumber)),
            // tables
            "trowd" => {
                let s = self.sink();
                s.rowdef.clear();
                s.pending = CellDef::default();
                s.row_header = false;
            }
            "trhdr" => self.sink().row_header = true,
            "clmgf" => self.sink().pending.hmerge_first = true,
            "clmrg" => self.sink().pending.hmerge = true,
            "clvmgf" => self.sink().pending.vmerge_first = true,
            "clvmrg" => self.sink().pending.vmerge = true,
            "clcbpat" => self.sink().pending.fill = v,
            "cellx" => {
                let s = self.sink();
                let mut d = std::mem::take(&mut s.pending);
                d.right = v;
                s.rowdef.push(d);
            }
            "cell" | "nestcell" => {
                if w == "nestcell" {
                    self.warn_once(
                        "W-OFFICE-NESTED-TABLE",
                        "nested RTF tables are flattened into their cells",
                    );
                }
                self.end_para_if_nonempty(st)?;
                let s = self.sink();
                let items = std::mem::take(&mut s.cell_items);
                let n = s.row_cells.len();
                let def = s.rowdef.get(n).cloned().unwrap_or_default();
                s.row_cells.push(RawCell {
                    blocks: Vec::new(),
                    def,
                });
                let blocks = self.fold(items);
                if let Some(c) = self.sink().row_cells.last_mut() {
                    c.blocks = blocks;
                }
            }
            "row" | "nestrow" => {
                let s = self.sink();
                let mut cells = std::mem::take(&mut s.row_cells);
                for (n, c) in cells.iter_mut().enumerate() {
                    if let Some(d) = s.rowdef.get(n) {
                        c.def = d.clone();
                    }
                }
                let header = s.row_header;
                s.items.push(Item::Row { cells, header });
            }
            // page setup
            "paperw" if v > 0 => self.doc.page.width = util::snap_page(from_twips(i64::from(v))),
            "paperh" if v > 0 => self.doc.page.height = util::snap_page(from_twips(i64::from(v))),
            "margl" => self.doc.page.margin_left = from_twips(i64::from(v)),
            "margr" => self.doc.page.margin_right = from_twips(i64::from(v)),
            "margt" => self.doc.page.margin_top = from_twips(i64::from(v)),
            "margb" => self.doc.page.margin_bottom = from_twips(i64::from(v)),
            "cols" => self.doc.page.columns = u8::try_from(v.clamp(1, 16)).unwrap_or(1),
            "landscape" => {
                let p = &mut self.doc.page;
                if p.width < p.height {
                    std::mem::swap(&mut p.width, &mut p.height);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn end_para_if_nonempty(&mut self, st: &St) -> Result<()> {
        if !self.sink().cur.is_empty() {
            self.end_para(st)?;
        }
        Ok(())
    }

    fn end_para(&mut self, st: &St) -> Result<()> {
        let inlines = std::mem::take(&mut self.sink().cur);
        let item = Item::Para {
            pp: st.pp.clone(),
            inlines,
        };
        let s = self.sink();
        if st.pp.intbl {
            s.cell_items.push(item);
        } else {
            s.items.push(item);
        }
        Ok(())
    }

    /// Handle a destination group. Returns true when the group was consumed.
    fn destination(
        &mut self,
        w: &str,
        star: bool,
        toks: &[Tok],
        st: &St,
        depth: u32,
    ) -> Result<bool> {
        match w {
            "fonttbl" => {
                self.font_table(toks);
                Ok(true)
            }
            "colortbl" => {
                self.color_table(toks);
                Ok(true)
            }
            "stylesheet" => {
                for t in toks {
                    if let Tok::Group(g) = t {
                        let name = plain_text(g);
                        let name = name.trim().trim_end_matches(';').trim().to_string();
                        let id = param(g, "s").unwrap_or(
                            if has_word(g, "cs") || has_word(g, "ds") || has_word(g, "ts") {
                                -1
                            } else {
                                0
                            },
                        );
                        if id >= 0 && !has_word(g, "cs") {
                            self.styles.insert(id, name);
                        }
                    }
                }
                Ok(true)
            }
            "listtable" => {
                self.list_table(toks);
                Ok(true)
            }
            "listoverridetable" => {
                for t in toks {
                    if let Tok::Group(g) = t
                        && let (Some(id), Some(ls)) = (param(g, "listid"), param(g, "ls"))
                    {
                        self.overrides.insert(ls, id);
                    }
                }
                Ok(true)
            }
            "info" => {
                self.info(toks);
                Ok(true)
            }
            "pict" => {
                self.picture(toks, st);
                Ok(true)
            }
            "field" => {
                self.field(toks, st, depth)?;
                Ok(true)
            }
            "footnote" => {
                if has_word(toks, "ftnalt") {
                    self.warn_once("W-OFFICE-ENDNOTES", "endnotes are laid out as footnotes");
                }
                if self.note_depth >= 3 {
                    return Ok(true);
                }
                self.note_depth += 1;
                self.sinks.push(Sink::default());
                let mut inner = st.clone();
                inner.pp = ParaProps::default();
                let r = self.run(toks.get(1..).unwrap_or_default(), inner, depth + 1);
                let blocks = self.finish_sink();
                self.note_depth -= 1;
                r?;
                self.sink().cur.push(Inline::Footnote(blocks));
                Ok(true)
            }
            "header" | "headerr" | "footer" | "footerr" => {
                self.sinks.push(Sink::default());
                let mut inner = st.clone();
                inner.pp = ParaProps::default();
                let r = self.run(toks.get(1..).unwrap_or_default(), inner, depth + 1);
                let blocks = self.finish_sink();
                r?;
                let slot = if w.starts_with("header") {
                    &mut self.header
                } else {
                    &mut self.footer
                };
                if slot.is_none() {
                    *slot = Some(blocks);
                }
                Ok(true)
            }
            "object" => {
                let result = toks.iter().find_map(|t| match t {
                    Tok::Group(g) if word_of(g).is_some_and(|(w, _)| w == "result") => Some(g),
                    _ => None,
                });
                match result {
                    Some(g) => self.run(g.get(1..).unwrap_or_default(), st.clone(), depth + 1)?,
                    None => self.warn_once(
                        "W-OFFICE-NO-FALLBACK",
                        "an embedded object has no cached result picture and was dropped",
                    ),
                }
                Ok(true)
            }
            "shp" => {
                // Shapes: use the result picture if present.
                let result = toks.iter().find_map(|t| match t {
                    Tok::Group(g) if word_of(g).is_some_and(|(w, _)| w == "shprslt") => Some(g),
                    _ => None,
                });
                if let Some(g) = result {
                    self.run(g.get(1..).unwrap_or_default(), st.clone(), depth + 1)?;
                } else {
                    self.warn_once("W-OFFICE-FLOATING", "floating shapes were dropped");
                }
                Ok(true)
            }
            "shppict" => {
                self.run(toks.get(2..).unwrap_or_default(), st.clone(), depth + 1)?;
                Ok(true)
            }
            "fldrslt" | "result" | "shprslt" => Ok(false),
            _ if SKIP.contains(&w) => Ok(true),
            _ if star => Ok(true),
            _ => Ok(false),
        }
    }

    fn font_table(&mut self, toks: &[Tok]) {
        let mut handle = |g: &[Tok]| {
            if let Some(id) = param(g, "f") {
                // Skip alternate-name and panose sub-groups.
                let direct: Vec<Tok> = g
                    .iter()
                    .filter(|t| !matches!(t, Tok::Group(_)))
                    .cloned()
                    .collect();
                let name = plain_text(&direct);
                let name = name.trim().trim_end_matches(';').trim().to_string();
                if !name.is_empty() {
                    self.fonts.insert(id, name);
                }
            }
        };
        let groups: Vec<&Vec<Tok>> = toks
            .iter()
            .filter_map(|t| match t {
                Tok::Group(g) => Some(g),
                _ => None,
            })
            .collect();
        if groups.is_empty() {
            handle(toks);
        }
        for g in groups {
            handle(g);
        }
    }

    fn color_table(&mut self, toks: &[Tok]) {
        let (mut r, mut g, mut b, mut any) = (0i32, 0i32, 0i32, false);
        for t in toks.iter().skip(1) {
            match t {
                Tok::Word(w, p) => {
                    let v = p.unwrap_or(0).clamp(0, 255);
                    match w.as_str() {
                        "red" => r = v,
                        "green" => g = v,
                        "blue" => b = v,
                        _ => continue,
                    }
                    any = true;
                }
                Tok::Text(s) => {
                    for _ in s.chars().filter(|c| *c == ';') {
                        self.colors.push(if any {
                            Some(Color::rgba8(r as u8, g as u8, b as u8, 255))
                        } else {
                            None
                        });
                        (r, g, b, any) = (0, 0, 0, false);
                    }
                }
                _ => {}
            }
            if self.colors.len() > 4096 {
                break;
            }
        }
    }

    fn list_table(&mut self, toks: &[Tok]) {
        for t in toks {
            let Tok::Group(list) = t else {
                continue;
            };
            let Some(id) = param(list, "listid") else {
                continue;
            };
            let mut levels = Vec::new();
            for l in list {
                if let Tok::Group(level) = l
                    && word_of(level).is_some_and(|(w, _)| w == "listlevel")
                {
                    let nfc = param(level, "levelnfc").or_else(|| param(level, "levelnfcn"));
                    let ordered = !matches!(nfc, Some(23) | Some(255) | None);
                    let start = param(level, "levelstartat")
                        .and_then(|v| u32::try_from(v).ok())
                        .unwrap_or(1);
                    levels.push((ordered, start));
                }
            }
            self.lists.insert(id, levels);
        }
    }

    fn info(&mut self, toks: &[Tok]) {
        for t in toks {
            let Tok::Group(g) = t else {
                continue;
            };
            let Some((w, _)) = word_of(g) else {
                continue;
            };
            let text = || {
                let s = plain_text(g).trim().to_string();
                (!s.is_empty()).then_some(s)
            };
            let date = || {
                let p = |n| param(g, n).unwrap_or(0);
                let (y, mo, d, h, mi) = (p("yr"), p("mo"), p("dy"), p("hr"), p("min"));
                (y > 0).then(|| format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:00Z"))
            };
            let m: &mut Meta = &mut self.doc.meta;
            match w {
                "title" => m.title = text(),
                "author" => m.author = text(),
                "subject" => m.subject = text(),
                "keywords" => {
                    m.keywords = text()
                        .map(|s| {
                            s.split([',', ';'])
                                .map(|k| k.trim().to_string())
                                .filter(|k| !k.is_empty())
                                .collect()
                        })
                        .unwrap_or_default()
                }
                "creatim" => m.created = date(),
                "revtim" => m.modified = date(),
                _ => {}
            }
        }
    }

    fn picture(&mut self, toks: &[Tok], st: &St) {
        let mime = if has_word(toks, "pngblip") {
            "image/png"
        } else if has_word(toks, "jpegblip") {
            "image/jpeg"
        } else {
            self.warn_once(
                "W-OFFICE-IMAGE-FORMAT",
                "a WMF, EMF or bitmap picture in the RTF was dropped",
            );
            return;
        };
        let mut data = Vec::new();
        let mut hi: Option<u8> = None;
        for t in toks {
            match t {
                Tok::Text(s) => {
                    for c in s.chars() {
                        if let Some(d) = c.to_digit(16) {
                            let d = d as u8;
                            match hi.take() {
                                Some(h) => data.push(h * 16 + d),
                                None => hi = Some(d),
                            }
                        }
                    }
                }
                Tok::Bin(b) => data.extend_from_slice(b),
                _ => {}
            }
        }
        if data.is_empty() {
            return;
        }
        let tw = |n| {
            param(toks, n)
                .filter(|v| *v > 0)
                .map(|v| from_twips(i64::from(v)))
        };
        let scale = |n| param(toks, n).filter(|v| *v > 0).map(|v| v as f32 / 100.0);
        let width = tw("picwgoal").map(|w| w * scale("picscalex").unwrap_or(1.0));
        let height = tw("pichgoal").map(|h| h * scale("picscaley").unwrap_or(1.0));
        let index = self.resources.len();
        self.resources.push(Resource {
            name: util::safe_file_name("", mime, index),
            mime: mime.to_string(),
            data: Bytes::from(data),
        });
        if st.cp.hidden {
            return;
        }
        self.sink().cur.push(Inline::Image {
            resource: index,
            alt: String::new(),
            width,
            height,
        });
    }

    fn field(&mut self, toks: &[Tok], st: &St, depth: u32) -> Result<()> {
        let mut inst = String::new();
        let mut result: Option<&Vec<Tok>> = None;
        for t in toks {
            if let Tok::Group(g) = t {
                match word_of(g) {
                    Some(("fldinst", _)) => inst = plain_text(g),
                    Some(("fldrslt", _)) => result = Some(g),
                    _ => {}
                }
            }
        }
        let inst = inst.trim();
        let kind = inst
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        match kind.as_str() {
            "PAGE" => {
                self.sink().cur.push(Inline::Field(Field::PageNumber));
                return Ok(());
            }
            "NUMPAGES" | "SECTIONPAGES" => {
                self.sink().cur.push(Inline::Field(Field::PageCount));
                return Ok(());
            }
            "INCLUDEPICTURE" | "INCLUDETEXT" | "LINK" => {
                self.warn_once(
                    "W-OFFICE-LINKED-CONTENT",
                    "linked content was not fetched; its cached result is used",
                );
            }
            _ => {}
        }
        let Some(result) = result else {
            return Ok(());
        };
        let start = self.sink().cur.len();
        self.run(result.get(1..).unwrap_or_default(), st.clone(), depth + 1)?;
        if kind == "HYPERLINK" {
            let url = hyperlink_target(inst);
            let s = self.sink();
            let start = start.min(s.cur.len());
            let inner: Vec<Inline> = s.cur.drain(start..).collect();
            if !inner.is_empty() {
                s.cur.push(Inline::Link {
                    url,
                    inlines: inner,
                });
            }
        }
        Ok(())
    }

    fn finish_sink(&mut self) -> Vec<Block> {
        let mut s = self.sinks.pop().unwrap_or_default();
        if !s.cur.is_empty() {
            s.items.push(Item::Para {
                pp: ParaProps::default(),
                inlines: std::mem::take(&mut s.cur),
            });
        }
        if !s.row_cells.is_empty() {
            let cells = std::mem::take(&mut s.row_cells);
            s.items.push(Item::Row {
                cells,
                header: false,
            });
        }
        self.fold(s.items)
    }

    fn list_kind(&self, ls: i32, lvl: i32) -> (bool, u32) {
        let id = self.overrides.get(&ls).copied().unwrap_or(ls);
        self.lists
            .get(&id)
            .and_then(|l| l.get(usize::try_from(lvl).unwrap_or(0)))
            .copied()
            .unwrap_or((false, 1))
    }

    fn semantic(&self, pp: &ParaProps) -> Semantic {
        match self.styles.get(&pp.style) {
            Some(name) => semantic_para_style(name, name),
            None => Semantic::None,
        }
    }

    /// Turn items into blocks: paragraphs, headings, lists, quotes, code and tables.
    fn fold(&self, items: Vec<Item>) -> Vec<Block> {
        let mut out: Vec<Block> = Vec::new();
        let mut lists = ListBuilder::default();
        let mut quote: Vec<Block> = Vec::new();
        let mut code: Option<String> = None;
        let mut rows: Vec<(Vec<RawCell>, bool)> = Vec::new();
        for item in items {
            let is_row = matches!(item, Item::Row { .. });
            if !is_row && !rows.is_empty() {
                flush_quote_code(&mut out, &mut quote, &mut code);
                lists.flush(&mut out);
                out.push(Block::Table(build_table(std::mem::take(&mut rows), &|i| {
                    self.color(i)
                })));
            }
            match item {
                Item::Row { cells, header } => {
                    lists.flush(&mut out);
                    flush_quote_code(&mut out, &mut quote, &mut code);
                    rows.push((cells, header));
                }
                Item::Block(b) => {
                    lists.flush(&mut out);
                    flush_quote_code(&mut out, &mut quote, &mut code);
                    out.push(b);
                }
                Item::Para { pp, mut inlines } => {
                    let semantic = self.semantic(&pp);
                    let heading = match semantic {
                        Semantic::Heading(l) => Some(l),
                        _ => pp
                            .outline
                            .filter(|o| (0..=5).contains(o))
                            .and_then(|o| u8::try_from(o + 1).ok()),
                    };
                    if let Some(ls) = pp.ls.filter(|_| heading.is_none()) {
                        flush_quote_code(&mut out, &mut quote, &mut code);
                        let (ordered, start) = self.list_kind(ls, pp.ilvl);
                        let mut style = para_style(&pp);
                        style.indent_left = 0.0;
                        style.indent_first = 0.0;
                        lists.push(
                            &mut out,
                            ls,
                            pp.ilvl,
                            ordered,
                            start,
                            Block::Para { style, inlines },
                        );
                        continue;
                    }
                    lists.flush(&mut out);
                    if let Some(level) = heading {
                        flush_quote_code(&mut out, &mut quote, &mut code);
                        for i in &mut inlines {
                            if let Inline::Text { style, .. } = i {
                                style.bold = false;
                                style.size = None;
                            }
                        }
                        out.push(Block::Heading { level, inlines });
                        continue;
                    }
                    match semantic {
                        Semantic::Code => {
                            if !quote.is_empty() {
                                out.push(Block::Quote(std::mem::take(&mut quote)));
                            }
                            let t = util::inline_text(&inlines);
                            match &mut code {
                                Some(c) => {
                                    c.push('\n');
                                    c.push_str(&t);
                                }
                                None => code = Some(t),
                            }
                        }
                        Semantic::Quote => {
                            if let Some(c) = code.take() {
                                out.push(Block::Code {
                                    lang: None,
                                    text: c,
                                });
                            }
                            let mut style = para_style(&pp);
                            style.indent_left = (style.indent_left - 36.0).max(0.0);
                            style.indent_right = (style.indent_right - 36.0).max(0.0);
                            quote.push(Block::Para { style, inlines });
                        }
                        _ => {
                            flush_quote_code(&mut out, &mut quote, &mut code);
                            let rule = inlines.is_empty()
                                && self
                                    .styles
                                    .get(&pp.style)
                                    .is_some_and(|n| n.eq_ignore_ascii_case("horizontal line"));
                            if rule {
                                out.push(Block::Rule);
                            } else {
                                out.push(Block::Para {
                                    style: para_style(&pp),
                                    inlines,
                                });
                            }
                        }
                    }
                }
            }
        }
        lists.flush(&mut out);
        flush_quote_code(&mut out, &mut quote, &mut code);
        if !rows.is_empty() {
            out.push(Block::Table(build_table(rows, &|i| self.color(i))));
        }
        // Drop a trailing empty paragraph left by the final \par.
        if matches!(out.last(), Some(Block::Para { inlines, .. }) if inlines.is_empty()) {
            out.pop();
        }
        out
    }
}

fn flush_quote_code(out: &mut Vec<Block>, quote: &mut Vec<Block>, code: &mut Option<String>) {
    if let Some(c) = code.take() {
        out.push(Block::Code {
            lang: None,
            text: c,
        });
    }
    if !quote.is_empty() {
        out.push(Block::Quote(std::mem::take(quote)));
    }
}

fn hyperlink_target(inst: &str) -> String {
    let rest = inst.get(9..).unwrap_or_default().trim();
    let mut url = String::new();
    let mut anchor = None;
    let mut parts = rest
        .split('"')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .peekable();
    while let Some(p) = parts.next() {
        if p == "\\l" {
            anchor = parts.next().map(str::to_string);
        } else if p.starts_with('\\') {
            parts.next();
        } else if url.is_empty() {
            url = p.to_string();
        }
    }
    match anchor {
        Some(a) if url.is_empty() => format!("#{a}"),
        Some(a) => format!("{url}#{a}"),
        None => url,
    }
}

#[derive(Default)]
struct ListBuilder {
    ls: Option<i32>,
    stack: Vec<(i32, bool, u32, Vec<Vec<Block>>)>,
}

impl ListBuilder {
    fn push(
        &mut self,
        out: &mut Vec<Block>,
        ls: i32,
        lvl: i32,
        ordered: bool,
        start: u32,
        b: Block,
    ) {
        if self.ls != Some(ls) && !self.stack.is_empty() {
            self.flush(out);
        }
        self.ls = Some(ls);
        while self.stack.last().is_some_and(|t| t.0 > lvl) {
            self.pop_one();
        }
        if self.stack.last().is_none_or(|t| t.0 < lvl) {
            self.stack.push((lvl, ordered, start, Vec::new()));
        }
        if let Some(top) = self.stack.last_mut() {
            top.3.push(vec![b]);
        }
    }

    fn pop_one(&mut self) -> Option<Block> {
        let (_, ordered, start, items) = self.stack.pop()?;
        let list = Block::List {
            ordered,
            start,
            items,
            style: oxi_core::ir::ListStyle::default(),
        };
        match self.stack.last_mut() {
            Some(parent) => {
                match parent.3.last_mut() {
                    Some(last) => last.push(list),
                    None => parent.3.push(vec![list]),
                }
                None
            }
            None => Some(list),
        }
    }

    fn flush(&mut self, out: &mut Vec<Block>) {
        while !self.stack.is_empty() {
            if let Some(b) = self.pop_one() {
                out.push(b);
            }
        }
        self.ls = None;
    }
}

fn build_table(rows: Vec<(Vec<RawCell>, bool)>, color: &dyn Fn(i32) -> Option<Color>) -> DocTable {
    // Grid columns from cell right edges.
    let mut edges: BTreeSet<i32> = BTreeSet::new();
    for (cells, _) in &rows {
        for c in cells {
            edges.insert(c.def.right);
        }
    }
    let edges: Vec<i32> = edges.into_iter().filter(|e| *e > 0).collect();
    let mut widths = Vec::new();
    let mut prev = 0;
    for e in &edges {
        widths.push(from_twips(i64::from(e - prev)));
        prev = *e;
    }
    let col_of = |right: i32| edges.iter().position(|e| *e >= right).unwrap_or(0);

    // First pass: per row, (start col, span, vmerge flags, cell).
    struct G {
        col: usize,
        span: u32,
        vfirst: bool,
        vcont: bool,
        cell: Cell,
    }
    let mut grid: Vec<Vec<G>> = Vec::new();
    let mut header_rows = 0;
    let mut header_open = true;
    for (cells, header) in rows {
        if header && header_open {
            header_rows += 1;
        } else {
            header_open = false;
        }
        let mut row: Vec<G> = Vec::new();
        let mut left_col = 0usize;
        for c in cells {
            let end = if c.def.right > 0 {
                col_of(c.def.right)
            } else {
                left_col
            };
            let span = end.saturating_sub(left_col) + 1;
            if c.def.hmerge
                && let Some(prev) = row.last_mut()
            {
                prev.span += u32::try_from(span).unwrap_or(1);
                left_col = end + 1;
                continue;
            }
            let mut cell = Cell {
                blocks: c.blocks,
                col_span: u32::try_from(span).unwrap_or(1),
                row_span: 1,
                fill: if c.def.fill > 0 {
                    color(c.def.fill)
                } else {
                    None
                },
                align: Align::Left,
                borders: oxi_core::ir::CellBorders::default(),
                ..Cell::default()
            };
            util::lift_cell_align(&mut cell);
            row.push(G {
                col: left_col,
                span: u32::try_from(span).unwrap_or(1),
                vfirst: c.def.vmerge_first,
                vcont: c.def.vmerge,
                cell,
            });
            left_col = end + 1;
        }
        grid.push(row);
    }
    // Vertical merges: a continuation adds to the nearest open restart above in the same column.
    let mut out_rows: Vec<Vec<Cell>> = Vec::new();
    let mut open: HashMap<usize, (usize, usize)> = HashMap::new(); // col -> (row idx, cell idx)
    for (r, row) in grid.into_iter().enumerate() {
        let mut out_row = Vec::new();
        for g in row {
            if g.vcont
                && let Some((rr, ci)) = open.get(&g.col).copied()
                && let Some(c) = out_rows
                    .get_mut(rr)
                    .and_then(|x: &mut Vec<Cell>| x.get_mut(ci))
            {
                c.row_span += 1;
                continue;
            }
            let mut cell = g.cell;
            cell.col_span = g.span.max(1);
            if g.vfirst {
                open.insert(g.col, (r, out_row.len()));
            } else {
                open.remove(&g.col);
            }
            out_row.push(cell);
        }
        out_rows.push(out_row);
    }
    DocTable {
        widths,
        header_rows,
        rows: out_rows,
        borders: None,
        ..DocTable::default()
    }
}

fn para_style(pp: &ParaProps) -> ParaStyle {
    let t = |v: i32| from_twips(i64::from(v));
    ParaStyle {
        align: pp.align,
        indent_left: t(pp.li),
        indent_right: t(pp.ri),
        indent_first: t(pp.fi),
        space_before: t(pp.sb),
        space_after: t(pp.sa),
        line_height: (pp.slmult && pp.sl > 0).then(|| pp.sl as f32 / 240.0),
        keep_with_next: pp.keep,
        page_break_before: pp.pagebb,
        tabs: Vec::new(),
        section_start: None,
    }
}

// ---------------------------------------------------------------- writer

struct W<'a> {
    doc: &'a Doc,
    out: String,
    fonts: Vec<String>,
    colors: Vec<Color>,
    note: u32,
    warned: BTreeSet<&'static str>,
    ctx: &'a Ctx,
}

const S_HEADING: i32 = 1; // s1..s6
const S_QUOTE: i32 = 7;
const S_CODE: i32 = 8;

fn escape(out: &mut String, s: &str) {
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\t' => out.push_str("\\tab "),
            '\n' => out.push_str("\\line "),
            '\r' => {}
            '\u{a0}' => out.push_str("\\~"),
            c if (c as u32) < 0x80 => out.push(c),
            c => {
                let mut buf = [0u16; 2];
                for u in c.encode_utf16(&mut buf) {
                    out.push_str(&format!("\\u{}?", *u as i16));
                }
            }
        }
    }
}

impl W<'_> {
    fn font(&mut self, name: &str) -> usize {
        if let Some(i) = self.fonts.iter().position(|f| f == name) {
            return i;
        }
        self.fonts.push(name.to_string());
        self.fonts.len() - 1
    }

    /// Colour index; 0 is "auto".
    fn color(&mut self, c: &Color) -> usize {
        if let Some(i) = self.colors.iter().position(|x| x == c) {
            return i + 1;
        }
        self.colors.push(*c);
        self.colors.len()
    }

    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    fn para_props(&mut self, p: &ParaStyle, extra_left: i64, extra_right: i64) {
        let a = match p.align {
            Align::Left => "\\ql",
            Align::Center => "\\qc",
            Align::Right => "\\qr",
            Align::Justify => "\\qj",
        };
        self.out.push_str(a);
        let li = twips(p.indent_left) + extra_left;
        for (k, v) in [
            ("li", li),
            ("ri", twips(p.indent_right) + extra_right),
            ("fi", twips(p.indent_first)),
            ("sb", twips(p.space_before)),
            ("sa", twips(p.space_after)),
        ] {
            if v != 0 {
                self.out.push_str(&format!("\\{k}{v}"));
            }
        }
        if let Some(l) = p.line_height {
            self.out
                .push_str(&format!("\\sl{}\\slmult1", (l * 240.0).round() as i64));
        }
        if p.keep_with_next {
            self.out.push_str("\\keepn");
        }
        if p.page_break_before {
            self.out.push_str("\\pagebb");
        }
    }

    fn char_props(&mut self, s: &TextStyle) {
        let start = self.out.len();
        if s.bold {
            self.out.push_str("\\b");
        }
        if s.italic {
            self.out.push_str("\\i");
        }
        if s.underline {
            self.out.push_str("\\ul");
        }
        if s.strike {
            self.out.push_str("\\strike");
        }
        if s.superscript {
            self.out.push_str("\\super");
        } else if s.subscript {
            self.out.push_str("\\sub");
        }
        if s.small_caps {
            self.out.push_str("\\scaps");
        }
        let font = if s.code {
            Some("Courier New".to_string())
        } else {
            s.font.clone()
        };
        if let Some(f) = font {
            let i = self.font(&f);
            self.out.push_str(&format!("\\f{i}"));
        }
        if let Some(sz) = s.size {
            self.out
                .push_str(&format!("\\fs{}", (sz * 2.0).round().max(1.0) as i64));
        }
        if let Some(c) = &s.color {
            let i = self.color(c);
            self.out.push_str(&format!("\\cf{i}"));
        }
        if let Some(c) = &s.highlight {
            let i = self.color(c);
            self.out.push_str(&format!("\\chcbpat{i}\\cb{i}"));
        }
        if self.out.len() > start {
            self.out.push(' ');
        }
    }

    fn inlines(&mut self, list: &[Inline]) {
        for i in list {
            match i {
                Inline::Text { text, style } => {
                    self.out.push('{');
                    self.char_props(style);
                    escape(&mut self.out, text);
                    self.out.push('}');
                }
                Inline::Link { url, inlines } => {
                    self.out.push_str("{\\field{\\*\\fldinst HYPERLINK \"");
                    escape(&mut self.out, &url.replace('"', "%22"));
                    self.out.push_str("\"}{\\fldrslt ");
                    self.inlines(inlines);
                    self.out.push_str("}}");
                }
                Inline::LineBreak => self.out.push_str("\\line "),
                Inline::Field(Field::PageNumber) => self
                    .out
                    .push_str("{\\field{\\*\\fldinst PAGE}{\\fldrslt 1}}"),
                Inline::Field(Field::PageCount) => self
                    .out
                    .push_str("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt 1}}"),
                Inline::Footnote(blocks) => {
                    self.note += 1;
                    self.out
                        .push_str("{\\super\\chftn}{\\footnote\\pard\\plain{\\super\\chftn} ");
                    let n = blocks.len();
                    for (k, b) in blocks.iter().enumerate() {
                        self.block(b, 0, None, k + 1 == n);
                    }
                    self.out.push('}');
                }
                Inline::Image {
                    resource,
                    width,
                    height,
                    ..
                } => {
                    let Some(r) = self.doc.resources.get(*resource) else {
                        continue;
                    };
                    let blip = match r.mime.as_str() {
                        "image/png" => "\\pngblip",
                        "image/jpeg" => "\\jpegblip",
                        _ => {
                            self.warn_once(
                                "W-OFFICE-IMAGE-FORMAT",
                                "RTF holds only PNG and JPEG pictures; other images were dropped",
                            );
                            continue;
                        }
                    };
                    let (iw, ih) = util::image_size_pt(&r.data);
                    let (w, h) = match (width, height) {
                        (Some(w), Some(h)) => (*w, *h),
                        (Some(w), None) => (*w, *w * ih / iw.max(1.0)),
                        (None, Some(h)) => (*h * iw / ih.max(1.0), *h),
                        (None, None) => (iw, ih),
                    };
                    let (pw, ph) = util::image_pixel_size(&r.data).unwrap_or((0, 0));
                    self.out.push_str(&format!(
                        "{{\\pict{blip}\\picw{pw}\\pich{ph}\\picwgoal{}\\pichgoal{}\n",
                        twips(w),
                        twips(h)
                    ));
                    for (n, b) in r.data.iter().enumerate() {
                        self.out.push_str(&format!("{b:02x}"));
                        if n % 64 == 63 {
                            self.out.push('\n');
                        }
                    }
                    self.out.push('}');
                }
            }
        }
    }

    /// One block. `list` carries (`ls`, level) for list paragraphs.
    fn block(&mut self, b: &Block, quote: i64, list: Option<(usize, usize)>, last: bool) {
        let end = if last { "" } else { "\\par\n" };
        let ls = |out: &mut String| {
            if let Some((ls, lvl)) = list {
                out.push_str(&format!("\\ls{ls}\\ilvl{lvl}"));
            }
        };
        match b {
            Block::Para { style, inlines } => {
                self.out.push_str("\\pard\\plain");
                if quote > 0 {
                    self.out.push_str(&format!("\\s{S_QUOTE}"));
                }
                ls(&mut self.out);
                let extra = quote + list.map_or(0, |(_, l)| 360 * (l as i64 + 1));
                let right = if quote > 0 { 720 } else { 0 };
                self.para_props(style, extra, right);
                if list.is_some() {
                    self.out.push_str("\\fi-360");
                }
                self.out.push(' ');
                self.inlines(inlines);
                self.out.push_str(end);
            }
            Block::Heading { level, inlines } => {
                let l = (*level).clamp(1, 6);
                let size = [32, 28, 26, 24, 22, 22][usize::from(l - 1).min(5)];
                self.out.push_str(&format!(
                    "\\pard\\plain\\s{}\\outlinelevel{}\\keepn\\sb240\\sa120\\b\\fs{size} ",
                    S_HEADING + i32::from(l) - 1,
                    l - 1
                ));
                self.inlines(inlines);
                self.out.push_str(end);
            }
            Block::Code { text, .. } => {
                let f = self.font("Courier New");
                self.out
                    .push_str(&format!("\\pard\\plain\\s{S_CODE}\\f{f}\\fs20 "));
                escape(&mut self.out, text);
                self.out.push_str(end);
            }
            Block::Quote(inner) => {
                let n = inner.len();
                for (k, b) in inner.iter().enumerate() {
                    self.block(b, quote + 720, None, last && k + 1 == n);
                }
            }
            Block::Rule => {
                self.out
                    .push_str("\\pard\\plain\\brdrb\\brdrs\\brdrw10\\brsp20 ");
                self.out.push_str(end);
            }
            Block::PageBreak => {
                self.out.push_str("\\pard\\plain\\page ");
                self.out.push_str(end);
            }
            Block::List { ordered, items, .. } => {
                let ls = if *ordered { 2 } else { 1 };
                let lvl = list.map_or(0, |(_, l)| l + 1).min(8);
                let n = items.len();
                for (k, item) in items.iter().enumerate() {
                    let m = item.len();
                    for (j, b) in item.iter().enumerate() {
                        let is_last = last && k + 1 == n && j + 1 == m;
                        match b {
                            Block::List { .. } => self.block(b, quote, Some((ls, lvl)), is_last),
                            Block::Para { .. } if j == 0 => {
                                self.block(b, quote, Some((ls, lvl)), is_last)
                            }
                            other => self.block(other, quote, None, is_last),
                        }
                    }
                }
            }
            Block::Table(t) => {
                self.table(t);
                if last {
                    self.out.push_str("\\pard\\plain ");
                }
            }
        }
    }

    fn table(&mut self, t: &DocTable) {
        let ncols = util::grid_width(&t.rows).max(t.widths.len()).max(1);
        let text_width =
            self.doc.page.width - self.doc.page.margin_left - self.doc.page.margin_right;
        let default_w = (text_width / ncols as f32).max(18.0);
        let mut rights = Vec::with_capacity(ncols);
        let mut acc = 0i64;
        for c in 0..ncols {
            acc += twips(
                t.widths
                    .get(c)
                    .copied()
                    .filter(|w| *w > 0.0)
                    .unwrap_or(default_w),
            );
            rights.push(acc);
        }
        let pos = util::grid_positions(&t.rows);
        // (row, col) -> vertical-merge continuation
        let mut vcont: BTreeSet<(usize, usize)> = BTreeSet::new();
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            for (c, col) in row.iter().zip(cols) {
                for dr in 1..c.row_span.max(1) as usize {
                    vcont.insert((r + dr, *col));
                }
            }
        }
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            self.out.push_str("\\trowd\\trgaph108");
            if r < t.header_rows {
                self.out.push_str("\\trhdr");
            }
            // Cell definitions in grid order, with continuation cells for row spans.
            let mut defs: Vec<(usize, Option<&Cell>)> = Vec::new();
            let mut by_col: HashMap<usize, &Cell> = HashMap::new();
            for (c, col) in row.iter().zip(cols) {
                by_col.insert(*col, c);
            }
            let mut col = 0;
            while col < ncols {
                if let Some(c) = by_col.get(&col) {
                    defs.push((col, Some(c)));
                    col += c.col_span.max(1) as usize;
                } else {
                    defs.push((col, None));
                    col += 1;
                }
            }
            for (col, cell) in &defs {
                let span = cell.map_or(1, |c| c.col_span.max(1) as usize);
                if cell.is_some_and(|c| c.row_span > 1) {
                    self.out.push_str("\\clvmgf");
                } else if cell.is_none() && vcont.contains(&(r, *col)) {
                    self.out.push_str("\\clvmrg");
                }
                if let Some(f) = cell.and_then(|c| c.fill.as_ref()) {
                    let i = self.color(f);
                    self.out.push_str(&format!("\\clcbpat{i}"));
                }
                self.out.push_str(
                    "\\clbrdrt\\brdrs\\brdrw10\\clbrdrl\\brdrs\\brdrw10\\clbrdrb\\brdrs\\brdrw10\\clbrdrr\\brdrs\\brdrw10",
                );
                let right = rights
                    .get((col + span).saturating_sub(1).min(ncols - 1))
                    .copied()
                    .unwrap_or(acc);
                self.out.push_str(&format!("\\cellx{right}"));
            }
            self.out.push('\n');
            for (_, cell) in &defs {
                match cell {
                    Some(c) => {
                        let n = c.blocks.len();
                        if n == 0 {
                            self.out.push_str("\\pard\\plain\\intbl ");
                        }
                        for (k, b) in c.blocks.iter().enumerate() {
                            let mut b = b.clone();
                            if let Block::Para { style, .. } = &mut b {
                                style.align = util::effective_align(style.align, c.align);
                            }
                            let before = self.out.len();
                            self.block(&b, 0, None, true);
                            // Mark every paragraph of the cell as in-table.
                            let chunk = self.out.split_off(before);
                            self.out
                                .push_str(&chunk.replace("\\pard\\plain", "\\pard\\plain\\intbl"));
                            if k + 1 < n {
                                self.out.push_str("\\par\n");
                            }
                        }
                    }
                    None => self.out.push_str("\\pard\\plain\\intbl "),
                }
                self.out.push_str("\\cell\n");
            }
            self.out.push_str("\\row\n");
        }
    }
}

/// `Doc` to RTF.
pub fn encode(ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    let mut w = W {
        doc,
        out: String::new(),
        fonts: vec!["Calibri".into(), "Courier New".into()],
        colors: Vec::new(),
        note: 0,
        warned: BTreeSet::new(),
        ctx,
    };
    let p = &doc.page;
    w.out.push_str(&format!(
        "\\paperw{}\\paperh{}\\margl{}\\margr{}\\margt{}\\margb{}",
        twips(p.width),
        twips(p.height),
        twips(p.margin_left),
        twips(p.margin_right),
        twips(p.margin_top),
        twips(p.margin_bottom)
    ));
    if p.width > p.height {
        w.out.push_str("\\landscape");
    }
    w.out.push_str("\\sectd");
    if p.columns > 1 {
        w.out.push_str(&format!("\\cols{}", p.columns));
    }
    w.out.push('\n');
    for (dest, blocks) in [("header", &doc.header), ("footer", &doc.footer)] {
        if blocks.is_empty() {
            continue;
        }
        w.out.push_str(&format!("{{\\{dest} "));
        for b in blocks {
            w.block(b, 0, None, false);
        }
        w.out.push_str("}\n");
    }
    ctx.check_cancelled()?;
    for (k, b) in doc.blocks.iter().enumerate() {
        if k % 256 == 0 {
            ctx.check_cancelled()?;
        }
        w.block(b, 0, None, false);
    }
    let content = std::mem::take(&mut w.out);

    let mut out = String::from("{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1\n{\\fonttbl");
    for (i, f) in w.fonts.iter().enumerate() {
        let fam = if f == "Courier New" {
            "fmodern"
        } else {
            "fnil"
        };
        out.push_str(&format!("{{\\f{i}\\{fam} "));
        escape(&mut out, f);
        out.push_str(";}");
    }
    out.push_str("}\n{\\colortbl;");
    for c in &w.colors {
        let ch = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
        let (r, g, b) = (ch(c.r), ch(c.g), ch(c.b));
        out.push_str(&format!("\\red{r}\\green{g}\\blue{b};"));
    }
    out.push_str("}\n{\\stylesheet{\\s0 Normal;}");
    for l in 1..=6 {
        out.push_str(&format!(
            "{{\\s{} \\sbasedon0\\snext0 heading {l};}}",
            S_HEADING + l - 1
        ));
    }
    out.push_str(&format!(
        "{{\\s{S_QUOTE} \\li720\\ri720\\sbasedon0\\snext{S_QUOTE} Quote;}}{{\\s{S_CODE} \\f1\\fs20\\sbasedon0\\snext{S_CODE} Source Code;}}}}\n"
    ));
    out.push_str(LIST_TABLE);
    if !ctx.strip_metadata {
        let m = &doc.meta;
        let mut info = String::new();
        for (k, v) in [
            ("title", &m.title),
            ("author", &m.author),
            ("subject", &m.subject),
        ] {
            if let Some(v) = v {
                info.push_str(&format!("{{\\{k} "));
                escape(&mut info, v);
                info.push('}');
            }
        }
        if !m.keywords.is_empty() {
            info.push_str("{\\keywords ");
            escape(&mut info, &m.keywords.join(", "));
            info.push('}');
        }
        if !info.is_empty() {
            out.push_str(&format!("{{\\info{info}}}\n"));
        }
    }
    out.push_str(&content);
    out.push_str("\n}\n");
    Ok(out.into_bytes())
}

const LIST_TABLE: &str = concat!(
    "{\\*\\listtable",
    "{\\list\\listtemplateid1\\listhybrid",
    "{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'01\\u8226 ?;}{\\levelnumbers;}\\fi-360\\li360}",
    "{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'01\\u9702 ?;}{\\levelnumbers;}\\fi-360\\li720}",
    "{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'01\\u9642 ?;}{\\levelnumbers;}\\fi-360\\li1080}",
    "{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'01\\u8226 ?;}{\\levelnumbers;}\\fi-360\\li1440}",
    "{\\listlevel\\levelnfc23\\levelnfcn23\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'01\\u9702 ?;}{\\levelnumbers;}\\fi-360\\li1800}",
    "{\\listname ;}\\listid1}",
    "{\\list\\listtemplateid2\\listhybrid",
    "{\\listlevel\\levelnfc0\\levelnfcn0\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'02\\'00.;}{\\levelnumbers\\'01;}\\fi-360\\li360}",
    "{\\listlevel\\levelnfc4\\levelnfcn4\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'02\\'01.;}{\\levelnumbers\\'01;}\\fi-360\\li720}",
    "{\\listlevel\\levelnfc2\\levelnfcn2\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'02\\'02.;}{\\levelnumbers\\'01;}\\fi-360\\li1080}",
    "{\\listlevel\\levelnfc0\\levelnfcn0\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'02\\'03.;}{\\levelnumbers\\'01;}\\fi-360\\li1440}",
    "{\\listlevel\\levelnfc4\\levelnfcn4\\leveljc0\\levelstartat1\\levelfollow0{\\leveltext\\'02\\'04.;}{\\levelnumbers\\'01;}\\fi-360\\li1800}",
    "{\\listname ;}\\listid2}}\n",
    "{\\*\\listoverridetable{\\listoverride\\listid1\\listoverridecount0\\ls1}{\\listoverride\\listid2\\listoverridecount0\\ls2}}\n"
);

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn dec(s: &str) -> Doc {
        decode(&ctx(), &Bytes::from(s.as_bytes().to_vec())).unwrap()
    }

    #[test]
    fn reads_formatting_and_unicode() {
        let d = dec(
            r"{\rtf1\ansi{\fonttbl{\f0 Times;}}{\colortbl;\red255\green0\blue0;}\pard Hello {\b bold} {\cf1 red} caf\'e9 \u8364? end\par}",
        );
        let Block::Para { inlines, .. } = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        let text = util::inline_text(inlines);
        assert_eq!(text, "Hello bold red caf\u{e9} \u{20ac} end");
        assert!(
            inlines
                .iter()
                .any(|i| matches!(i, Inline::Text { text, style } if text == "bold" && style.bold))
        );
        assert!(inlines.iter().any(|i| matches!(i, Inline::Text { text, style } if text == "red" && style.color == Some(Color::rgba8(255, 0, 0, 255)))));
    }

    #[test]
    fn reads_table_with_merges_and_footnote() {
        let d = dec(concat!(
            r"{\rtf1\ansi",
            r"\trowd\clmgf\cellx1000\clmrg\cellx2000\clvmgf\cellx3000 \pard\intbl A\cell \pard\intbl\cell \pard\intbl C\cell\row",
            r"\trowd\cellx1000\cellx2000\clvmrg\cellx3000 \pard\intbl D\cell \pard\intbl E\cell \pard\intbl\cell\row",
            r"\pard After{\super\chftn}{\footnote\pard\plain{\super\chftn} Note}\par}"
        ));
        let Block::Table(t) = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.rows[0].len(), 2);
        assert_eq!(t.rows[0][0].col_span, 2);
        assert_eq!(t.rows[0][1].row_span, 2);
        assert_eq!(t.rows[1].len(), 2);
        let Block::Para { inlines, .. } = &d.blocks[1] else {
            panic!()
        };
        assert!(inlines.iter().any(|i| matches!(i, Inline::Footnote(_))));
    }

    #[test]
    fn rejects_non_rtf_and_deep_nesting() {
        assert!(decode(&ctx(), &Bytes::from_static(b"hello")).is_err());
        let deep = format!("{{\\rtf1{}x{}}}", "{".repeat(10_000), "}".repeat(10_000));
        let e = decode(&ctx(), &Bytes::from(deep.into_bytes())).unwrap_err();
        assert!(e.code.contains("DEPTH"), "{}", e.code);
        // Truncated input still reads.
        assert!(decode(&ctx(), &Bytes::from_static(b"{\\rtf1 hello {\\b world")).is_ok());
    }

    #[test]
    fn round_trip_keeps_structure() {
        let s = TextStyle::default();
        let doc = Doc {
            blocks: vec![
                Block::Heading {
                    level: 2,
                    inlines: vec![Inline::Text {
                        text: "Title".into(),
                        style: s.clone(),
                    }],
                },
                Block::Para {
                    style: ParaStyle::default(),
                    inlines: vec![
                        Inline::Text {
                            text: "a {b} \\ c \u{4e2d}".into(),
                            style: s.clone(),
                        },
                        Inline::Text {
                            text: " bold".into(),
                            style: TextStyle {
                                bold: true,
                                ..s.clone()
                            },
                        },
                    ],
                },
                Block::List {
                    ordered: true,
                    start: 1,
                    items: vec![
                        vec![Block::Para {
                            style: ParaStyle::default(),
                            inlines: vec![Inline::Text {
                                text: "one".into(),
                                style: s.clone(),
                            }],
                        }],
                        vec![Block::Para {
                            style: ParaStyle::default(),
                            inlines: vec![Inline::Text {
                                text: "two".into(),
                                style: s.clone(),
                            }],
                        }],
                    ],
                    style: oxi_core::ir::ListStyle::default(),
                },
            ],
            ..Doc::default()
        };
        let bytes = encode(&ctx(), &doc).unwrap();
        let back = decode(&ctx(), &Bytes::from(bytes)).unwrap();
        assert_eq!(back.blocks.len(), 3, "{:?}", back.blocks);
        assert!(matches!(&back.blocks[0], Block::Heading { level: 2, .. }));
        let Block::Para { inlines, .. } = &back.blocks[1] else {
            panic!()
        };
        assert_eq!(util::inline_text(inlines), "a {b} \\ c \u{4e2d} bold");
        assert!(
            matches!(&back.blocks[2], Block::List { ordered: true, items, .. } if items.len() == 2)
        );
    }
}
