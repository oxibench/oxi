/* Oxibench · Spreadsheet editor. Registers window.OXI_EDITORS.sheet = (mount, ctx) => cleanup.
 * Layout and behaviour: site/DESIGN.md section 4. The grid is drawn on a canvas over a native scroller, so
 * 100,000 rows scroll at frame rate; cell text is never parsed as HTML. Formulas run in our own evaluator
 * (below). The Rust engine (window.OXI_WASM_BRIDGE) reads XLSX and ODS, checks every XLSX/ODS file this editor
 * writes, and turns the sheet into PDF. All classes are prefixed ed-sheet-. Local only: nothing is uploaded.
 *
 * What the engine carries: values and sheet names (no formulas, no styles; a column that mixes text and numbers
 * comes back as text). So XLSX files are also read here for their formulas, cell types and styles, and XLSX/ODS
 * files are written here with formulas, bold, alignment and number formats, then decoded by the engine as a check. */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});

  /* ================================================================ limits */
  const MAXR = 1048576, MAXC = 16384, KM = 16384; // Excel's grid; a cell key is r * KM + c
  const LIMIT = {
    cells: 12_000_000,         // cells a workbook may hold in this tab
    csvBytes: 300 * 1048576,   // a CSV/TSV file
    bookBytes: 60 * 1048576,   // an XLSX/ODS file
    unzipped: 400 * 1048576,   // bytes an XLSX may inflate to
    cellChars: 32767,          // Excel's cell limit
    sheets: 200,
    pdfRows: 5000,
  };

  /* ================================================================ small helpers */
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const key = (r, c) => r * KM + c;
  const keyR = (k) => Math.floor(k / KM);
  const keyC = (k) => k % KM;
  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many || one + "s"}`;
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);
  const stemOf = (name) => String(name || "spreadsheet").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 80) || "spreadsheet";
  function colName(c) { let s = ""; let n = c + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  function colIndex(letters) { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
  const a1 = (r, c) => colName(c) + (r + 1);
  const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;")).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
  function xmlUnesc(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (e === "amp") return "&"; if (e === "lt") return "<"; if (e === "gt") return ">"; if (e === "quot") return '"'; if (e === "apos") return "'";
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    });
  }
  const quoteSheet = (name) => (/^[A-Za-z_À-￿][\w.À-￿]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

  /* ================================================================ values and errors */
  class FErr { constructor(code) { this.code = code; } toString() { return this.code; } }
  const ERR = {
    NULL: new FErr("#NULL!"), DIV0: new FErr("#DIV/0!"), VALUE: new FErr("#VALUE!"), REF: new FErr("#REF!"), NAME: new FErr("#NAME?"),
    NUM: new FErr("#NUM!"), NA: new FErr("#N/A"), CIRC: new FErr("#CIRC!"), PARSE: new FErr("#ERROR!"),
  };
  const ERR_BY = new Map(Object.values(ERR).map((e) => [e.code, e]));
  const errOf = (code) => ERR_BY.get(String(code).toUpperCase()) || null;
  const isErr = (v) => v instanceof FErr;
  const XLSX_ERRS = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]);

  /* Dates are Excel serial numbers (1900 system) carrying a date format. */
  const EPOCH = Date.UTC(1899, 11, 30);
  const dateToSerial = (y, m, d, hh = 0, mm = 0, ss = 0) => (Date.UTC(y, m - 1, d, hh, mm, ss) - EPOCH) / 86400000;
  function serialParts(v) {
    const ms = Math.round(v * 86400000) + EPOCH;
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return null;
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() };
  }
  const p2 = (n) => String(n).padStart(2, "0");

  /* Number formats: gen (default), num 1,234.50, pct 12.50%, usd $1,234.50, eur €1,234.50, gbp £1,234.50, date 2024-01-31, datetime 2024-01-31 14:05. */
  const FORMATS = [["gen", "General"], ["num", "Number 1,234.50"], ["pct", "Percent 12.50%"], ["usd", "Currency $"], ["eur", "Currency €"], ["gbp", "Currency £"], ["date", "Date 2024-01-31"], ["datetime", "Date and time"]];
  const CUR = { usd: "$", eur: "€", gbp: "£" };
  const nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function fmtGeneral(v) {
    if (!Number.isFinite(v)) return "#NUM!";
    if (Object.is(v, -0)) return "0";
    const a = Math.abs(v);
    if (Number.isInteger(v) && a < 1e15) return String(v);
    if (a !== 0 && (a >= 1e15 || a < 1e-9)) return v.toExponential(5).replace(/\.?0+e/, "E").replace("E+", "E+").replace(/e/, "E");
    return String(Number(v.toPrecision(15)));
  }
  function fmtValue(v, fmt) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return "#NUM!";
      switch (fmt) {
        case "num": return nf2.format(v);
        case "pct": return `${nf2.format(v * 100).replace(/,/g, "")}%`;
        case "usd": case "eur": case "gbp": return `${v < 0 ? "-" : ""}${CUR[fmt]}${nf2.format(Math.abs(v))}`;
        case "date": case "datetime": {
          const p = serialParts(v);
          if (!p || p.y < 1 || p.y > 9999) return fmtGeneral(v);
          const d = `${String(p.y).padStart(4, "0")}-${p2(p.m)}-${p2(p.d)}`;
          return fmt === "date" ? d : `${d} ${p2(p.hh)}:${p2(p.mm)}${p.ss ? ":" + p2(p.ss) : ""}`;
        }
        default: return fmtGeneral(v);
      }
    }
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (isErr(v)) return v.code;
    return String(v);
  }

  /** What a typed (or pasted) text means: {v, fmt} for a value, {f} for a formula. `noFormula` for CSV import. */
  const RX_NUM = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  const RX_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  function parseNumber(t) {
    if (!t || !RX_NUM.test(t) || !/\d/.test(t)) return null;
    const n = Number(t.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  function parseInput(text, noFormula) {
    if (text === null || text === undefined) return { v: null };
    const s = String(text);
    if (s === "") return { v: null };
    if (s[0] === "'") return { v: s.slice(1), text: true };
    if (!noFormula && s[0] === "=" && s.length > 1) return { f: s };
    const t = s.trim();
    if (!t) return { v: s };
    const c0 = t.charCodeAt(0);
    if ((c0 >= 48 && c0 <= 57) || c0 === 43 || c0 === 45 || c0 === 46 || c0 === 36 || c0 === 0x20ac || c0 === 0xa3) {
      // Leading zeros are kept as text (zip codes, ids), like a careful import should.
      if (/^0\d/.test(t) && !/[.,eE]/.test(t)) return { v: s };
      let n = parseNumber(t);
      if (n !== null) return { v: n, fmt: /,/.test(t) ? "num" : undefined };
      let m = /^([+-]?[\d,.]+(?:[eE][+-]?\d+)?)\s?%$/.exec(t);
      if (m && (n = parseNumber(m[1])) !== null) return { v: n / 100, fmt: "pct" };
      m = /^(-?)([$€£])\s?([\d,.]+)$/.exec(t) || /^(-?)([\d,.]+)\s?([€£$])$/.exec(t);
      if (m) {
        const sym = /[$€£]/.test(m[2]) ? m[2] : m[3], num = /[$€£]/.test(m[2]) ? m[3] : m[2];
        if ((n = parseNumber(num)) !== null) return { v: m[1] ? -n : n, fmt: sym === "$" ? "usd" : sym === "€" ? "eur" : "gbp" };
      }
      m = RX_DATE.exec(t);
      if (m) {
        const y = +m[1], mo = +m[2], d = +m[3];
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 9999) {
          const hh = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0, ss = m[6] ? +m[6] : 0;
          if (hh < 24 && mi < 60 && ss < 60) {
            const dt = new Date(Date.UTC(y, mo - 1, d));
            if (dt.getUTCMonth() === mo - 1) return { v: dateToSerial(y, mo, d, hh, mi, ss), fmt: m[4] ? "datetime" : "date" };
          }
        }
      }
      return { v: s };
    }
    if (t.length === 4 || t.length === 5) {
      const u = t.toUpperCase();
      if (u === "TRUE") return { v: true };
      if (u === "FALSE") return { v: false };
    }
    return { v: s };
  }

  /* ================================================================ formulas: tokens */
  const RX_SHEETQ = /^'((?:[^']|'')+)'!/;
  const RX_SHEETU = /^([A-Za-z_À-￿][\w.À-￿]*)!/;
  const RX_CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/;
  const RX_COLS = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/;
  const RX_ERRLIT = /^#(?:REF!|DIV\/0!|NAME\?|VALUE!|N\/A|NUM!|NULL!|CIRC!|ERROR!)/i;
  const RX_NUMTOK = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
  const OPS2 = ["<=", ">=", "<>"];
  const OPS1 = "+-*/^&=<>%";
  const refEnd = (s, i) => i >= s.length || !/[A-Za-z0-9_.(!]/.test(s[i]);
  function cellAt(s, i) {
    const m = RX_CELL.exec(s.slice(i, i + 16));
    if (!m) return null;
    const c = colIndex(m[2]), r = +m[4] - 1;
    if (c >= MAXC || r < 0 || r >= MAXR) return null;
    return { len: m[0].length, c, r, ac: !!m[1], ar: !!m[3] };
  }
  /** Split a formula (without the leading "=") into tokens that keep their source text, so a formula can be rewritten
   *  (rows inserted, cells copied) without touching anything but its references. */
  function tokenize(src) {
    const s = String(src);
    const out = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      const rest = s.slice(i, i + 300);
      let m;
      if (/\s/.test(ch)) { m = /^\s+/.exec(rest); out.push({ t: "ws", s: m[0] }); i += m[0].length; continue; }
      if (ch === '"') {
        let j = i + 1, val = "";
        for (;;) {
          if (j >= s.length) return out.concat({ t: "bad", s: s.slice(i) });
          if (s[j] === '"') { if (s[j + 1] === '"') { val += '"'; j += 2; continue; } j++; break; }
          val += s[j++];
        }
        out.push({ t: "str", s: s.slice(i, j), v: val }); i = j; continue;
      }
      if ((m = RX_ERRLIT.exec(rest))) { out.push({ t: "err", s: m[0], v: errOf(m[0]) }); i += m[0].length; continue; }
      // sheet-qualified or plain reference
      let sheet = null, pre = 0;
      if ((m = RX_SHEETQ.exec(rest))) { sheet = m[1].replace(/''/g, "'"); pre = m[0].length; }
      else if ((m = RX_SHEETU.exec(rest))) { sheet = m[1]; pre = m[0].length; }
      const j = i + pre;
      if (sheet !== null && s.slice(j, j + 6).toUpperCase() === "#REF!") { out.push({ t: "err", s: s.slice(i, j + 5), v: ERR.REF }); i = j + 5; continue; }
      const cm = RX_COLS.exec(s.slice(j, j + 12));
      if (cm && refEnd(s, j + cm[0].length) && !(sheet === null && /^\d/.test(s[j + cm[0].length] || ""))) {
        const c0 = colIndex(cm[2]), c1 = colIndex(cm[4]);
        if (c0 < MAXC && c1 < MAXC) {
          out.push({ t: "ref", s: s.slice(i, j + cm[0].length), sheet, cols: true, a: { r: 0, c: Math.min(c0, c1), ar: true, ac: !!cm[1] }, b: { r: MAXR - 1, c: Math.max(c0, c1), ar: true, ac: !!cm[3] } });
          i = j + cm[0].length; continue;
        }
      }
      const ca = cellAt(s, j);
      if (ca) {
        let end = j + ca.len, cb = null;
        if (s[end] === ":") {
          let k = end + 1;
          // Sheet1!A1:Sheet1!B2 is not supported; A1:B2 is.
          cb = cellAt(s, k);
          if (cb && refEnd(s, k + cb.len)) end = k + cb.len; else cb = null;
        }
        if (refEnd(s, end)) {
          out.push({ t: "ref", s: s.slice(i, end), sheet, a: { r: ca.r, c: ca.c, ar: ca.ar, ac: ca.ac }, b: cb ? { r: cb.r, c: cb.c, ar: cb.ar, ac: cb.ac } : null });
          i = end; continue;
        }
      }
      if (sheet !== null && pre) { out.push({ t: "bad", s: s.slice(i, j) }); i = j; continue; }
      if ((m = RX_NUMTOK.exec(rest))) { out.push({ t: "num", s: m[0], v: Number(m[0]) }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_À-￿][\w.À-￿]*/.exec(rest))) {
        let k = i + m[0].length;
        while (k < s.length && /\s/.test(s[k])) k++;
        const name = m[0].toUpperCase();
        if (s[k] === "(") out.push({ t: "fn", s: m[0], v: name.replace(/^_XLFN\.|^_XLWS\./, "") });
        else if (name === "TRUE" || name === "FALSE") out.push({ t: "bool", s: m[0], v: name === "TRUE" });
        else out.push({ t: "name", s: m[0], v: name });
        i += m[0].length; continue;
      }
      const two = s.slice(i, i + 2);
      if (OPS2.includes(two)) { out.push({ t: "op", s: two }); i += 2; continue; }
      if (OPS1.includes(ch)) { out.push({ t: "op", s: ch }); i++; continue; }
      if (ch === "(") { out.push({ t: "lp", s: ch }); i++; continue; }
      if (ch === ")") { out.push({ t: "rp", s: ch }); i++; continue; }
      if (ch === "," || ch === ";") { out.push({ t: "sep", s: ch }); i++; continue; }
      if (ch === ":") { out.push({ t: "op", s: ch }); i++; continue; }
      out.push({ t: "bad", s: ch }); i++;
    }
    return out;
  }
  function refText(t) {
    const pre = t.sheet === null ? "" : `${quoteSheet(t.sheet)}!`;
    if (t.cols) return `${pre}${t.a.ac ? "$" : ""}${colName(t.a.c)}:${t.b.ac ? "$" : ""}${colName(t.b.c)}`;
    const one = (p) => `${p.ac ? "$" : ""}${colName(p.c)}${p.ar ? "$" : ""}${p.r + 1}`;
    return pre + one(t.a) + (t.b ? ":" + one(t.b) : "");
  }
  /** Rewrite every reference of a formula ("=..."). fn(tok) returns a new ref token, "#REF!" or undefined (unchanged). */
  function mapRefs(src, fn) {
    const body = src.slice(1);
    const toks = tokenize(body);
    let changed = false, out = "";
    for (const t of toks) {
      if (t.t === "ref") {
        const n = fn(t);
        if (n === "#REF!") { out += "#REF!"; changed = true; continue; } // like Excel, the sheet name goes too: =#REF!*2
        if (n) { const txt = refText(n); if (txt !== t.s) changed = true; out += txt; continue; }
      }
      out += t.s;
    }
    return changed ? "=" + out : src;
  }
  /** Copying a formula by (dr, dc): relative parts move; a reference pushed off the grid becomes #REF!. */
  function shiftFormula(src, dr, dc) {
    if (!dr && !dc) return src;
    return mapRefs(src, (t) => {
      const mv = (p, cols) => ({ r: cols || p.ar ? p.r : p.r + dr, c: p.ac ? p.c : p.c + dc, ar: p.ar, ac: p.ac });
      const a = mv(t.a, t.cols), b = t.b ? mv(t.b, t.cols) : null;
      for (const p of [a, b]) if (p && (p.r < 0 || p.r >= MAXR || p.c < 0 || p.c >= MAXC)) return "#REF!";
      return { ...t, a, b };
    });
  }

  /* ================================================================ formulas: parser */
  function parseFormula(src) {
    const toks = tokenize(String(src).replace(/^=/, "")).filter((t) => t.t !== "ws");
    let i = 0;
    const peek = () => toks[i];
    const isOp = (s) => toks[i] && toks[i].t === "op" && toks[i].s === s;
    const fail = (why) => { throw new SyntaxError(why); };
    function primary() {
      const t = toks[i++];
      if (!t) fail("The formula ends too early.");
      switch (t.t) {
        case "num": return { k: "n", v: t.v };
        case "str": return { k: "s", v: t.v };
        case "bool": return { k: "b", v: t.v };
        case "err": return { k: "e", v: t.v };
        case "ref": return t.b || t.cols ? { k: "rng", sh: t.sheet, r0: Math.min(t.a.r, t.b.r), c0: Math.min(t.a.c, t.b.c), r1: Math.max(t.a.r, t.b.r), c1: Math.max(t.a.c, t.b.c) } : { k: "ref", sh: t.sheet, r: t.a.r, c: t.a.c };
        case "name": return { k: "name", v: t.v };
        case "lp": { const e = expr(); if (!peek() || peek().t !== "rp") fail("A bracket is not closed."); i++; return e; }
        case "fn": {
          i++; // (
          const args = [];
          if (peek() && peek().t === "rp") { i++; return { k: "fn", name: t.v, args }; }
          for (;;) {
            if (peek() && (peek().t === "sep" || peek().t === "rp")) args.push({ k: "blank" });
            else args.push(expr());
            const n = toks[i++];
            if (!n) fail("A bracket is not closed.");
            if (n.t === "rp") break;
            if (n.t !== "sep") fail(`Unexpected "${n.s}".`);
          }
          return { k: "fn", name: t.v, args };
        }
        case "op": if (t.s === "-" || t.s === "+") { const a = unary(); return t.s === "-" ? { k: "neg", a } : a; } break;
        default: break;
      }
      fail(`Unexpected "${t.s}".`);
      return null;
    }
    function postfix() { let a = primary(); while (isOp("%")) { i++; a = { k: "pct", a }; } return a; }
    function unary() { if (isOp("-")) { i++; return { k: "neg", a: unary() }; } if (isOp("+")) { i++; return unary(); } return postfix(); }
    function power() { let a = unary(); while (isOp("^")) { i++; a = { k: "bin", op: "^", a, b: unary() }; } return a; }
    function mult() { let a = power(); while (isOp("*") || isOp("/")) { const op = toks[i++].s; a = { k: "bin", op, a, b: power() }; } return a; }
    function add() { let a = mult(); while (isOp("+") || isOp("-")) { const op = toks[i++].s; a = { k: "bin", op, a, b: mult() }; } return a; }
    function concat() { let a = add(); while (isOp("&")) { i++; a = { k: "bin", op: "&", a, b: add() }; } return a; }
    function expr() {
      let a = concat();
      while (peek() && peek().t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(peek().s)) { const op = toks[i++].s; a = { k: "bin", op, a, b: concat() }; }
      return a;
    }
    if (!toks.length) fail("The formula is empty.");
    const bad = toks.find((t) => t.t === "bad");
    if (bad) fail(`"${bad.s}" is not understood here.`);
    const ast = expr();
    if (i < toks.length) fail(`Unexpected "${toks[i].s}".`);
    return ast;
  }
  function collectRefs(ast, out) {
    if (!ast) return out;
    if (ast.k === "ref") out.push({ sh: ast.sh, r0: ast.r, c0: ast.c, r1: ast.r, c1: ast.c });
    else if (ast.k === "rng") out.push({ sh: ast.sh, r0: ast.r0, c0: ast.c0, r1: ast.r1, c1: ast.c1 });
    if (ast.a) collectRefs(ast.a, out);
    if (ast.b) collectRefs(ast.b, out);
    if (ast.args) for (const x of ast.args) collectRefs(x, out);
    return out;
  }

  /* ================================================================ formulas: evaluation */
  // A range value: { rng: true, sheet, r0, c0, r1, c1 }. Cells hold number | string | boolean | FErr | null.
  function rangeEach(R, fn) {
    const rows = R.sheet.rows;
    const r1 = Math.min(R.r1, rows.length - 1);
    for (let r = R.r0; r <= r1; r++) {
      const row = rows[r];
      if (!row) continue;
      const c1 = Math.min(R.c1, row.length - 1);
      for (let c = R.c0; c <= c1; c++) { const v = row[c]; if (v !== undefined && v !== null) if (fn(v, r, c) === false) return; }
    }
  }
  const rangeGet = (R, r, c) => { const row = R.sheet.rows[R.r0 + r]; const v = row ? row[R.c0 + c] : undefined; return v === undefined ? null : v; };
  const rangeRows = (R) => Math.min(R.r1, Math.max(R.r0, R.sheet.rows.length - 1)) - R.r0 + 1;
  function toNum(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (isErr(v)) return v;
    if (v.rng) return ERR.VALUE;
    const p = parseInput(String(v), true);
    return typeof p.v === "number" ? p.v : ERR.VALUE;
  }
  function toStr(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return fmtGeneral(v);
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (isErr(v)) return v;
    return String(v);
  }
  function toBool(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    if (isErr(v)) return v;
    const u = String(v).toUpperCase();
    if (u === "TRUE") return true;
    if (u === "FALSE") return false;
    return ERR.VALUE;
  }
  const typeRank = (v) => (typeof v === "number" ? 1 : typeof v === "string" ? 2 : typeof v === "boolean" ? 3 : 0);
  function compare(a, b) {
    if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
    if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
    const ta = typeRank(a), tb = typeRank(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    if (ta === 2) { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
    const x = +a, y = +b;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const numResult = (x) => (Number.isFinite(x) ? x : ERR.NUM);
  function roundHalfAway(x, d) {
    const m = Math.pow(10, d);
    const v = Number((Math.abs(x) * m).toPrecision(15));
    return Math.sign(x) * Math.round(v) / m;
  }
  /** Criteria of SUMIF / COUNTIF: ">=5", "<>x", "a*", 3. */
  function criteria(c) {
    if (typeof c === "number" || typeof c === "boolean") return (v) => v === c;
    const s = toStr(c);
    if (isErr(s)) return () => false;
    const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(s);
    const op = m[1] || "=";
    const raw = m[2];
    const p = raw === "" ? { v: null } : parseInput(raw, true);
    const target = p.v;
    if (typeof target === "string" && (op === "=" || op === "<>") && /[*?]/.test(target)) {
      const rx = new RegExp(`^${target.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, "[\\s\\S]*").replace(/\?/g, "[\\s\\S]").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?")}$`, "i");
      return (v) => (typeof v === "string" && rx.test(v)) === (op === "=");
    }
    return (v) => {
      if (target === null) return op === "=" ? v === null || v === "" : op === "<>" ? !(v === null || v === "") : false;
      if (v === null) return op === "<>";
      if (typeRank(v) !== typeRank(target)) return op === "<>";
      const k = compare(v, target);
      switch (op) { case "=": return k === 0; case "<>": return k !== 0; case "<": return k < 0; case ">": return k > 0; case "<=": return k <= 0; default: return k >= 0; }
    };
  }

  /** Formula functions. Each gets (args: AST[], ev: node => value, X: context) and returns a value. */
  const FN = {};
  function numbersOf(args, ev, out, opt) {
    for (const a of args) {
      if (a.k === "blank") { if (opt && opt.blankZero) out.push(0); continue; }
      const v = ev(a.k === "ref" ? { ...a, k: "rng", r0: a.r, c0: a.c, r1: a.r, c1: a.c } : a);
      if (v && v.rng) {
        let e = null;
        rangeEach(v, (x) => { if (typeof x === "number") out.push(x); else if (isErr(x)) { e = x; return false; } return true; });
        if (e) return e;
      } else if (isErr(v)) return v;
      else if (v !== null) { const n = toNum(v); if (isErr(n)) return n; out.push(n); }
    }
    return null;
  }
  const agg = (fn, empty) => (args, ev) => { const xs = []; const e = numbersOf(args, ev, xs); if (e) return e; return xs.length ? numResult(fn(xs)) : empty; };
  FN.SUM = agg((xs) => { let s = 0; for (const x of xs) s += x; return s; }, 0);
  FN.PRODUCT = agg((xs) => xs.reduce((a, b) => a * b, 1), 0);
  FN.AVERAGE = agg((xs) => { let s = 0; for (const x of xs) s += x; return s / xs.length; }, ERR.DIV0);
  FN.MIN = agg((xs) => { let m = Infinity; for (const x of xs) if (x < m) m = x; return m; }, 0);
  FN.MAX = agg((xs) => { let m = -Infinity; for (const x of xs) if (x > m) m = x; return m; }, 0);
  FN.MEDIAN = agg((xs) => { const s = xs.slice().sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }, ERR.NUM);
  FN.COUNT = (args, ev) => {
    let n = 0;
    for (const a of args) {
      if (a.k === "blank") continue;
      const v = ev(a.k === "ref" ? { ...a, k: "rng", r0: a.r, c0: a.c, r1: a.r, c1: a.c } : a);
      if (v && v.rng) rangeEach(v, (x) => { if (typeof x === "number") n++; });
      else if (typeof v === "number" || (typeof v === "string" && typeof parseInput(v, true).v === "number") || typeof v === "boolean") n++;
    }
    return n;
  };
  FN.COUNTA = (args, ev) => {
    let n = 0;
    for (const a of args) {
      if (a.k === "blank") continue;
      const v = ev(a.k === "ref" ? { ...a, k: "rng", r0: a.r, c0: a.c, r1: a.r, c1: a.c } : a);
      if (v && v.rng) rangeEach(v, (x) => { if (x !== "") n++; });
      else if (v !== null) n++;
    }
    return n;
  };
  FN.COUNTBLANK = (args, ev) => {
    const v = args[0] ? ev(args[0].k === "ref" ? { ...args[0], k: "rng", r0: args[0].r, c0: args[0].c, r1: args[0].r, c1: args[0].c } : args[0]) : ERR.VALUE;
    if (!v || !v.rng) return isErr(v) ? v : ERR.VALUE;
    let filled = 0;
    rangeEach(v, (x) => { if (x !== "") filled++; });
    return (v.r1 - v.r0 + 1) * (v.c1 - v.c0 + 1) - filled;
  };
  const scalar = (v) => {
    if (v && v.rng) {
      if (v.r0 === v.r1 && v.c0 === v.c1) return rangeGet(v, 0, 0);
      return ERR.VALUE;
    }
    return v;
  };
  const arg = (args, i, ev, dflt) => (args[i] === undefined || args[i].k === "blank" ? dflt : scalar(ev(args[i])));
  const need = (args, lo, hi) => args.length >= lo && args.length <= hi;
  const num1 = (fn, lo = 1, hi = 1) => (args, ev) => {
    if (!need(args, lo, hi)) return ERR.VALUE;
    const xs = [];
    for (let i = 0; i < args.length; i++) { const n = toNum(arg(args, i, ev, 0)); if (isErr(n)) return n; xs.push(n); }
    return numResult(fn(...xs));
  };
  const str1 = (fn, lo = 1, hi = 1) => (args, ev) => {
    if (!need(args, lo, hi)) return ERR.VALUE;
    const xs = [];
    for (let i = 0; i < args.length; i++) { const v = arg(args, i, ev, null); if (isErr(v)) return v; xs.push(v); }
    return fn(...xs);
  };
  FN.IF = (args, ev) => {
    if (!need(args, 1, 3)) return ERR.VALUE;
    const c = toBool(arg(args, 0, ev, false));
    if (isErr(c)) return c;
    if (c) return args.length > 1 ? (args[1].k === "blank" ? 0 : scalar(ev(args[1]))) : true;
    return args.length > 2 ? (args[2].k === "blank" ? 0 : scalar(ev(args[2]))) : false;
  };
  FN.IFERROR = (args, ev) => { if (!need(args, 2, 2)) return ERR.VALUE; const v = arg(args, 0, ev, 0); return isErr(v) ? arg(args, 1, ev, 0) : v; };
  FN.IFNA = (args, ev) => { if (!need(args, 2, 2)) return ERR.VALUE; const v = arg(args, 0, ev, 0); return v === ERR.NA ? arg(args, 1, ev, 0) : v; };
  function logic(args, ev, fn) {
    if (!args.length) return ERR.VALUE;
    const xs = [];
    for (const a of args) {
      const v = ev(a);
      if (v && v.rng) { let e = null; rangeEach(v, (x) => { if (isErr(x)) { e = x; return false; } if (typeof x === "boolean" || typeof x === "number") xs.push(Boolean(x)); return true; }); if (e) return e; }
      else { const b = toBool(v); if (isErr(b)) return b; xs.push(b); }
    }
    return xs.length ? fn(xs) : ERR.VALUE;
  }
  FN.AND = (args, ev) => logic(args, ev, (xs) => xs.every(Boolean));
  FN.OR = (args, ev) => logic(args, ev, (xs) => xs.some(Boolean));
  FN.XOR = (args, ev) => logic(args, ev, (xs) => xs.filter(Boolean).length % 2 === 1);
  FN.NOT = (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const b = toBool(arg(args, 0, ev, false)); return isErr(b) ? b : !b; };
  FN.TRUE = () => true;
  FN.FALSE = () => false;
  FN.ROUND = num1((x, d) => roundHalfAway(x, Math.trunc(d)), 2, 2);
  FN.ROUNDUP = num1((x, d) => { const m = Math.pow(10, Math.trunc(d)); return Math.sign(x) * Math.ceil(Number((Math.abs(x) * m).toPrecision(15))) / m; }, 2, 2);
  FN.ROUNDDOWN = num1((x, d) => { const m = Math.pow(10, Math.trunc(d)); return Math.sign(x) * Math.floor(Number((Math.abs(x) * m).toPrecision(15))) / m; }, 2, 2);
  FN.INT = num1((x) => Math.floor(x));
  FN.TRUNC = num1((x, d = 0) => { const m = Math.pow(10, Math.trunc(d)); return Math.trunc(x * m) / m; }, 1, 2);
  FN.ABS = num1((x) => Math.abs(x));
  FN.SIGN = num1((x) => Math.sign(x));
  FN.SQRT = (args, ev) => { const n = toNum(arg(args, 0, ev, 0)); if (isErr(n)) return n; return n < 0 ? ERR.NUM : Math.sqrt(n); };
  FN.POWER = num1((a, b) => Math.pow(a, b), 2, 2);
  FN.MOD = (args, ev) => { if (!need(args, 2, 2)) return ERR.VALUE; const a = toNum(arg(args, 0, ev, 0)), b = toNum(arg(args, 1, ev, 0)); if (isErr(a)) return a; if (isErr(b)) return b; if (b === 0) return ERR.DIV0; return numResult(a - b * Math.floor(a / b)); };
  FN.PI = () => Math.PI;
  FN.LEN = str1((s) => toStr(s).length);
  FN.UPPER = str1((s) => toStr(s).toUpperCase());
  FN.LOWER = str1((s) => toStr(s).toLowerCase());
  FN.PROPER = str1((s) => toStr(s).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()));
  FN.TRIM = str1((s) => toStr(s).replace(/ +/g, " ").trim());
  FN.EXACT = str1((a, b) => toStr(a) === toStr(b), 2, 2);
  FN.REPT = str1((s, n) => { const k = toNum(n); if (isErr(k)) return k; if (k < 0 || toStr(s).length * k > LIMIT.cellChars) return ERR.VALUE; return toStr(s).repeat(Math.floor(k)); }, 2, 2);
  FN.LEFT = str1((s, n = 1) => { const k = toNum(n); if (isErr(k)) return k; return k < 0 ? ERR.VALUE : toStr(s).slice(0, Math.floor(k)); }, 1, 2);
  FN.RIGHT = str1((s, n = 1) => { const k = toNum(n); if (isErr(k)) return k; if (k < 0) return ERR.VALUE; const t = toStr(s); return k === 0 ? "" : t.slice(-Math.floor(k)); }, 1, 2);
  FN.MID = str1((s, a, n) => { const st = toNum(a), k = toNum(n); if (isErr(st)) return st; if (isErr(k)) return k; if (st < 1 || k < 0) return ERR.VALUE; return toStr(s).substr(Math.floor(st) - 1, Math.floor(k)); }, 3, 3);
  const findFn = (ci) => str1((needle, hay, start = 1) => {
    const st = toNum(start); if (isErr(st)) return st;
    const h = toStr(hay), n = toStr(needle);
    if (st < 1 || st > h.length + 1) return ERR.VALUE;
    const at = ci ? h.toLowerCase().indexOf(n.toLowerCase(), st - 1) : h.indexOf(n, st - 1);
    return at < 0 ? ERR.VALUE : at + 1;
  }, 2, 3);
  FN.FIND = findFn(false);
  FN.SEARCH = findFn(true);
  FN.SUBSTITUTE = str1((s, a, b, nth) => {
    const t = toStr(s), x = toStr(a), y = toStr(b);
    if (!x) return t;
    if (nth === undefined || nth === null) return t.split(x).join(y);
    const k = toNum(nth); if (isErr(k)) return k;
    let idx = -1;
    for (let i = 0; i < k; i++) { idx = t.indexOf(x, idx + 1); if (idx < 0) return t; }
    return t.slice(0, idx) + y + t.slice(idx + x.length);
  }, 3, 4);
  const concatFn = (args, ev) => {
    let out = "";
    for (const a of args) {
      if (a.k === "blank") continue;
      const v = ev(a);
      if (v && v.rng) { let e = null; rangeEach(v, (x) => { if (isErr(x)) { e = x; return false; } out += toStr(x); return true; }); if (e) return e; }
      else { const s = toStr(v); if (isErr(s)) return s; out += s; }
      if (out.length > LIMIT.cellChars) return ERR.VALUE;
    }
    return out;
  };
  FN.CONCAT = concatFn;
  FN.CONCATENATE = concatFn;
  FN.VALUE = str1((s) => { if (typeof s === "number") return s; const n = toNum(toStr(s).trim()); return n; });
  FN.ISBLANK = (args, ev) => arg(args, 0, ev, null) === null;
  FN.ISNUMBER = (args, ev) => typeof arg(args, 0, ev, null) === "number";
  FN.ISTEXT = (args, ev) => typeof arg(args, 0, ev, null) === "string";
  FN.ISERROR = (args, ev) => isErr(arg(args, 0, ev, null));
  FN.ISNA = (args, ev) => arg(args, 0, ev, null) === ERR.NA;
  FN.NA = () => ERR.NA;
  FN.DATE = num1((y, m, d) => (Date.UTC(Math.trunc(y) < 1900 ? Math.trunc(y) + 1900 : Math.trunc(y), Math.trunc(m) - 1, Math.trunc(d)) - EPOCH) / 86400000, 3, 3);
  const datePart = (k) => num1((v) => { const p = serialParts(v); return p ? p[k] : NaN; });
  FN.YEAR = datePart("y");
  FN.MONTH = datePart("m");
  FN.DAY = datePart("d");
  FN.TODAY = (args, ev, X) => Math.floor(((X && X.now) || Date.now()) / 86400000 - EPOCH / 86400000 - new Date().getTimezoneOffset() / 1440);
  FN.NOW = (args, ev, X) => ((X && X.now) || Date.now()) / 86400000 - EPOCH / 86400000 - new Date().getTimezoneOffset() / 1440;
  function sumIf(args, ev, mode) {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const R = ev(args[0].k === "ref" ? { ...args[0], k: "rng", r0: args[0].r, c0: args[0].c, r1: args[0].r, c1: args[0].c } : args[0]);
    if (!R || !R.rng) return isErr(R) ? R : ERR.VALUE;
    const test = criteria(arg(args, 1, ev, ""));
    let S = R;
    if (args[2]) { S = ev(args[2].k === "ref" ? { ...args[2], k: "rng", r0: args[2].r, c0: args[2].c, r1: args[2].r, c1: args[2].c } : args[2]); if (!S || !S.rng) return isErr(S) ? S : ERR.VALUE; }
    let sum = 0, n = 0;
    const rows = Math.min(R.r1 - R.r0, Math.max(0, R.sheet.rows.length - 1 - R.r0)) + 1;
    for (let r = 0; r < rows; r++) for (let c = 0; c <= R.c1 - R.c0; c++) {
      const v = rangeGet(R, r, c);
      if (!test(v)) continue;
      if (mode === "count") { n++; continue; }
      const x = rangeGet(S, r, c);
      if (isErr(x)) return x;
      if (typeof x === "number") { sum += x; n++; }
    }
    if (mode === "count") return n;
    if (mode === "avg") return n ? sum / n : ERR.DIV0;
    return sum;
  }
  FN.SUMIF = (a, ev) => sumIf(a, ev, "sum");
  FN.COUNTIF = (a, ev) => sumIf(a, ev, "count");
  FN.AVERAGEIF = (a, ev) => sumIf(a, ev, "avg");
  function lookupIn(R, along, n, needle, exact) {
    // along: "col" searches the first column (VLOOKUP), "row" the first row (HLOOKUP). Returns index or -1.
    const len = along === "col" ? rangeRows(R) : R.c1 - R.c0 + 1;
    const at = (i) => (along === "col" ? rangeGet(R, i, 0) : rangeGet(R, 0, i));
    if (exact) {
      const test = typeof needle === "string" && /[*?]/.test(needle) ? criteria(needle) : null;
      for (let i = 0; i < len; i++) { const v = at(i); if (test ? test(v) : v !== null && typeRank(v) === typeRank(needle) && compare(v, needle) === 0) return i; }
      return -1;
    }
    let best = -1;
    for (let i = 0; i < len; i++) {
      const v = at(i);
      if (v === null || typeRank(v) !== typeRank(needle)) continue;
      if (compare(v, needle) <= 0) best = i; else break;
    }
    return best;
  }
  function vhLookup(args, ev, along) {
    if (!need(args, 3, 4)) return ERR.VALUE;
    const needle = arg(args, 0, ev, null);
    if (isErr(needle)) return needle;
    const R = ev(args[1]);
    if (!R || !R.rng) return isErr(R) ? R : ERR.VALUE;
    const k = toNum(arg(args, 2, ev, 0));
    if (isErr(k)) return k;
    const approx = args.length > 3 ? toBool(arg(args, 3, ev, true)) : true;
    if (isErr(approx)) return approx;
    const span = along === "col" ? R.c1 - R.c0 + 1 : R.r1 - R.r0 + 1;
    if (k < 1) return ERR.VALUE;
    if (k > span) return ERR.REF;
    const i = lookupIn(R, along, 0, needle === null ? 0 : needle, !approx);
    if (i < 0) return ERR.NA;
    return along === "col" ? rangeGet(R, i, Math.floor(k) - 1) : rangeGet(R, Math.floor(k) - 1, i);
  }
  FN.VLOOKUP = (a, ev) => vhLookup(a, ev, "col");
  FN.HLOOKUP = (a, ev) => vhLookup(a, ev, "row");
  FN.MATCH = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const needle = arg(args, 0, ev, null);
    if (isErr(needle)) return needle;
    const R = ev(args[1]);
    if (!R || !R.rng) return isErr(R) ? R : ERR.VALUE;
    const type = args.length > 2 ? toNum(arg(args, 2, ev, 1)) : 1;
    if (isErr(type)) return type;
    const along = R.c0 === R.c1 ? "col" : "row";
    if (type === 0 || type === 1) { const i = lookupIn(R, along, 0, needle, type === 0); return i < 0 ? ERR.NA : i + 1; }
    const len = along === "col" ? rangeRows(R) : R.c1 - R.c0 + 1;
    let best = -1;
    for (let i = 0; i < len; i++) { const v = along === "col" ? rangeGet(R, i, 0) : rangeGet(R, 0, i); if (v === null) continue; if (compare(v, needle) >= 0) best = i; else break; }
    return best < 0 ? ERR.NA : best + 1;
  };
  FN.INDEX = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const R = ev(args[0]);
    if (!R || !R.rng) return isErr(R) ? R : ERR.VALUE;
    let r = toNum(arg(args, 1, ev, 0)), c = args.length > 2 ? toNum(arg(args, 2, ev, 0)) : 1;
    if (isErr(r)) return r; if (isErr(c)) return c;
    if (R.r0 === R.r1 && args.length === 2) { c = r; r = 1; }
    if (r < 1 || c < 1 || r > R.r1 - R.r0 + 1 || c > R.c1 - R.c0 + 1) return ERR.REF;
    return rangeGet(R, Math.floor(r) - 1, Math.floor(c) - 1);
  };
  const FN_NAMES = Object.keys(FN).sort();

  /** Evaluate a parsed formula. X: { book, sheet (the formula's own), now }. */
  function evaluate(ast, X) {
    const sheetOf = (name) => (name === null ? X.sheet : X.book.sheetByName(name));
    const ev = (n) => {
      switch (n.k) {
        case "n": case "s": case "b": case "e": return n.v;
        case "blank": return null;
        case "ref": {
          const sh = sheetOf(n.sh);
          if (!sh) return ERR.REF;
          const row = sh.rows[n.r];
          const v = row ? row[n.c] : undefined;
          return v === undefined ? null : v;
        }
        case "rng": {
          const sh = sheetOf(n.sh);
          if (!sh) return ERR.REF;
          return { rng: true, sheet: sh, r0: n.r0, c0: n.c0, r1: n.r1, c1: n.c1 };
        }
        case "name": return ERR.NAME;
        case "neg": { const v = toNum(scalar(ev(n.a))); return isErr(v) ? v : -v; }
        case "pct": { const v = toNum(scalar(ev(n.a))); return isErr(v) ? v : v / 100; }
        case "fn": { const f = FN[n.name]; return f ? f(n.args, ev, X) : ERR.NAME; }
        case "bin": {
          const a = scalar(ev(n.a));
          if (isErr(a)) return a;
          const b = scalar(ev(n.b));
          if (isErr(b)) return b;
          switch (n.op) {
            case "&": { const x = toStr(a), y = toStr(b); if (isErr(x)) return x; if (isErr(y)) return y; return x.length + y.length > LIMIT.cellChars ? ERR.VALUE : x + y; }
            case "=": return compare(a, b) === 0;
            case "<>": return compare(a, b) !== 0;
            case "<": return compare(a, b) < 0;
            case ">": return compare(a, b) > 0;
            case "<=": return compare(a, b) <= 0;
            case ">=": return compare(a, b) >= 0;
            default: {
              const x = toNum(a), y = toNum(b);
              if (isErr(x)) return x;
              if (isErr(y)) return y;
              switch (n.op) {
                case "+": return numResult(x + y);
                case "-": return numResult(x - y);
                case "*": return numResult(x * y);
                case "/": return y === 0 ? ERR.DIV0 : numResult(x / y);
                case "^": return x === 0 && y < 0 ? ERR.DIV0 : numResult(Math.pow(x, y));
                default: return ERR.VALUE;
              }
            }
          }
        }
        default: return ERR.VALUE;
      }
    };
    const v = scalar(ev(ast));
    return v === null ? 0 : v;
  }

  /* ================================================================ the workbook */
  // A sheet: rows[r][c] holds the shown value (a formula's last result). fx: Map<key, F> holds formulas,
  // st: Map<key, style> styles ({ b: 1, al: "l"|"c"|"r", fmt }). colW: column widths in px (sparse).
  const STYLE_CACHE = new Map();
  function style(o) {
    if (!o) return null;
    const b = o.b ? 1 : 0, al = o.al || "", fmt = o.fmt && o.fmt !== "gen" ? o.fmt : "";
    if (!b && !al && !fmt) return null;
    const k = `${b}|${al}|${fmt}`;
    let s = STYLE_CACHE.get(k);
    if (!s) { s = Object.freeze({ b, al, fmt }); STYLE_CACHE.set(k, s); }
    return s;
  }
  let sheetSeq = 0;
  class Sheet {
    constructor(name) {
      this.id = `s${Date.now().toString(36)}${(++sheetSeq).toString(36)}`;
      this.name = name;
      this.rows = [];
      this.fx = new Map();
      this.st = new Map();
      this.colW = [];
      this.freeze = false;
      this.filter = null;   // { cols: Map<c, Set<hidden text>> } with row 1 as the header
      this.view = null;     // Int32Array of shown rows while a filter hides some
      this._used = null;
    }
    get(r, c) { const row = this.rows[r]; const v = row ? row[c] : undefined; return v === undefined ? null : v; }
    put(r, c, v) {
      let row = this.rows[r];
      if (v === null || v === undefined || v === "") {
        if (row && c < row.length) { row[c] = undefined; while (row.length && (row[row.length - 1] === undefined || row[row.length - 1] === null)) row.length--; }
      } else {
        if (!row) { if (this.rows.length <= r) this.rows.length = r + 1; row = this.rows[r] = []; }
        if (row.length <= c) row.length = c + 1;
        row[c] = v;
      }
      this._used = null;
    }
    styleAt(r, c) { return this.st.get(key(r, c)) || null; }
    /** Rows and columns that hold anything (values, formulas or styles). */
    used() {
      if (this._used) return this._used;
      let rows = 0, cols = 0;
      for (let r = this.rows.length - 1; r >= 0; r--) {
        const row = this.rows[r];
        if (!row || !row.length) continue;
        if (!rows) rows = r + 1;
        if (row.length > cols) cols = row.length;
      }
      for (const k of this.fx.keys()) { rows = Math.max(rows, keyR(k) + 1); cols = Math.max(cols, keyC(k) + 1); }
      for (const k of this.st.keys()) { rows = Math.max(rows, keyR(k) + 1); cols = Math.max(cols, keyC(k) + 1); }
      this._used = { rows, cols };
      return this._used;
    }
    cellCount() { let n = 0; for (const row of this.rows) if (row) n += row.length; return n; }
  }

  /** A formula cell. */
  function makeF(sheet, r, c, src) {
    const F = { sh: sheet, r, c, src, ast: null, refs: [], perr: null };
    try { F.ast = parseFormula(src); F.refs = collectRefs(F.ast, []); }
    catch (e) { F.ast = null; F.perr = e && e.message ? e.message : "The formula has a mistake."; }
    if (F.ast) {
      const walk = (n) => { if (!n || F.unknown) return; if (n.k === "fn" && !FN[n.name]) { F.unknown = n.name; return; } if (n.k === "name") { F.unknown = n.v; return; } walk(n.a); walk(n.b); if (n.args) n.args.forEach(walk); };
      walk(F.ast);
    }
    return F;
  }

  class Book {
    constructor() { this.sheets = []; this.dep = null; this.now = 0; }
    sheetByName(name) {
      const n = String(name).toLowerCase();
      return this.sheets.find((s) => s.name.toLowerCase() === n) || null;
    }
    sheetById(id) { return this.sheets.find((s) => s.id === id) || null; }
    uniqueName(base) {
      let n = String(base || "Sheet").replace(/[[\]:*?/\\]/g, "").trim().slice(0, 31) || "Sheet";
      if (!this.sheetByName(n)) return n;
      for (let i = 2; ; i++) { const t = `${n.slice(0, 27)} (${i})`; if (!this.sheetByName(t)) return t; }
    }
    allF() { const out = []; for (const s of this.sheets) for (const F of s.fx.values()) out.push(F); return out; }

    /* ---- dependency index: for each sheet, exact cells and ranges that formulas read */
    reindex() {
      this.dep = new Map();
      for (const s of this.sheets) for (const F of s.fx.values()) this._index(F, true);
    }
    _bucket(sid) { let b = this.dep.get(sid); if (!b) { b = { cells: new Map(), ranges: [] }; this.dep.set(sid, b); } return b; }
    _index(F, add) {
      if (!this.dep) return;
      for (const R of F.refs) {
        const sh = R.sh === null ? F.sh : this.sheetByName(R.sh);
        if (!sh) continue;
        const b = this._bucket(sh.id);
        if (R.r0 === R.r1 && R.c0 === R.c1) {
          const k = key(R.r0, R.c0);
          let set = b.cells.get(k);
          if (add) { if (!set) b.cells.set(k, (set = new Set())); set.add(F); } else if (set) set.delete(F);
        } else if (add) b.ranges.push({ F, r0: R.r0, c0: R.c0, r1: R.r1, c1: R.c1 });
        else b.ranges = b.ranges.filter((x) => x.F !== F);
      }
    }
    /** Formulas that read cell (sheet, r, c). */
    dependents(sh, r, c, out) {
      const b = this.dep && this.dep.get(sh.id);
      if (!b) return;
      const set = b.cells.get(key(r, c));
      if (set) for (const F of set) out.push(F);
      for (const x of b.ranges) if (r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1) out.push(x.F);
    }

    /** Set a formula (src "=...") or remove it (src null). Does not recalculate. */
    setFormula(sh, r, c, src) {
      const k = key(r, c);
      const old = sh.fx.get(k);
      if (old) { this._index(old, false); sh.fx.delete(k); }
      if (src) { const F = makeF(sh, r, c, src); sh.fx.set(k, F); this._index(F, true); sh._used = null; return F; }
      sh._used = null;
      return null;
    }

    /** Recalculate. changed: [{sh, r, c}] cells whose value changed, or null for every formula. extra: formulas to include. */
    recalc(changed, extra) {
      if (!this.dep) this.reindex();
      let affected;
      if (!changed) affected = new Set(this.allF());
      else {
        affected = new Set(extra || []);
        const queue = changed.slice();
        for (const F of affected) queue.push({ sh: F.sh, r: F.r, c: F.c });
        const tmp = [];
        for (let qi = 0; qi < queue.length; qi++) {
          const q = queue[qi];
          tmp.length = 0;
          this.dependents(q.sh, q.r, q.c, tmp);
          for (const F of tmp) if (!affected.has(F)) { affected.add(F); queue.push({ sh: F.sh, r: F.r, c: F.c }); }
          if (affected.size > 2_000_000) break;
        }
      }
      if (!affected.size) return 0;
      // Order: a formula after every affected formula it reads (Kahn). What never gets free is a cycle: #CIRC!.
      const list = [...affected];
      const succ = new Map(), indeg = new Map();
      for (const F of list) { indeg.set(F, 0); }
      for (const F of list) {
        const pre = new Set();
        for (const R of F.refs) {
          const sh = R.sh === null ? F.sh : this.sheetByName(R.sh);
          if (!sh || !sh.fx.size) continue;
          const area = (R.r1 - R.r0 + 1) * (R.c1 - R.c0 + 1);
          if (area <= sh.fx.size) {
            for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const G = sh.fx.get(key(r, c)); if (G && affected.has(G)) pre.add(G); }
          } else {
            for (const G of sh.fx.values()) if (G.r >= R.r0 && G.r <= R.r1 && G.c >= R.c0 && G.c <= R.c1 && affected.has(G)) pre.add(G);
          }
        }
        indeg.set(F, pre.size);
        for (const G of pre) { let s = succ.get(G); if (!s) succ.set(G, (s = [])); s.push(F); }
      }
      const ready = list.filter((F) => indeg.get(F) === 0);
      const X = { book: this, sheet: null, now: this.now || Date.now() };
      let done = 0;
      while (ready.length) {
        const F = ready.pop();
        X.sheet = F.sh;
        let v;
        if (F.keep && (F.unknown || F.perr)) v = F.sh.get(F.r, F.c); // a function we do not calculate: keep the value saved in the file
        else if (!F.ast) v = ERR.PARSE;
        else { try { v = evaluate(F.ast, X); } catch { v = ERR.VALUE; } }
        F.sh.put(F.r, F.c, v === "" ? "" : v);
        if (v === "") { const row = F.sh.rows[F.r] || (F.sh.rows[F.r] = []); row[F.c] = ""; }
        done++;
        const s = succ.get(F);
        if (s) for (const G of s) { const n = indeg.get(G) - 1; indeg.set(G, n); if (n === 0) ready.push(G); }
      }
      if (done < list.length) for (const F of list) if (indeg.get(F) > 0) F.sh.put(F.r, F.c, ERR.CIRC);
      return list.length;
    }

    /* ---- structural edits. Each returns what undo needs. Formula texts are rewritten everywhere. */
    _rewriteAll(target, fn) {
      // fn(tokenPoint) on refs that point at `target`; returns changed [{F, before}]
      const changed = [];
      for (const s of this.sheets) {
        for (const F of s.fx.values()) {
          const after = mapRefs(F.src, (t) => {
            const sh = t.sheet === null ? s : this.sheetByName(t.sheet);
            if (sh !== target) return undefined;
            return fn(t);
          });
          if (after !== F.src) changed.push({ F, before: F.src, after });
        }
      }
      return changed;
    }
    _applyRewrites(changed) {
      for (const x of changed) { const F = x.F; const n = makeF(F.sh, F.r, F.c, x.after); F.src = n.src; F.ast = n.ast; F.refs = n.refs; F.perr = n.perr; F.unknown = n.unknown; }
    }
    _rekey(sh, map, fn) {
      const out = new Map();
      for (const [k, v] of map) { const nk = fn(keyR(k), keyC(k)); if (nk !== null) out.set(nk, v); }
      return out;
    }
    insertRows(sh, at, n) {
      const shift = (p, isB) => ({ ...p, r: p.r >= at ? p.r + n : p.r });
      const rw = this._rewriteAll(sh, (t) => {
        if (t.cols) return undefined;
        const a = shift(t.a), b = t.b ? shift(t.b, true) : null;
        if ((a.r >= MAXR) || (b && b.r >= MAXR)) return "#REF!";
        return { ...t, a, b };
      });
      if (sh.rows.length > at) sh.rows.splice(at, 0, ...new Array(n));
      sh.fx = this._rekey(sh, sh.fx, (r, c) => (r >= at ? (r + n < MAXR ? key(r + n, c) : null) : key(r, c)));
      for (const [k, F] of sh.fx) { F.r = keyR(k); F.c = keyC(k); }
      sh.st = this._rekey(sh, sh.st, (r, c) => (r >= at ? (r + n < MAXR ? key(r + n, c) : null) : key(r, c)));
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    deleteRows(sh, at, n) {
      const end = at + n - 1;
      const rw = this._rewriteAll(sh, (t) => {
        if (t.cols) return undefined;
        if (!t.b) { if (t.a.r >= at && t.a.r <= end) return "#REF!"; return { ...t, a: { ...t.a, r: t.a.r > end ? t.a.r - n : t.a.r } }; }
        const lo = Math.min(t.a.r, t.b.r), hi = Math.max(t.a.r, t.b.r);
        if (lo >= at && hi <= end) return "#REF!";
        const nlo = lo > end ? lo - n : lo >= at ? at : lo;
        const nhi = hi > end ? hi - n : hi >= at ? at - 1 : hi;
        const aIsLo = t.a.r <= t.b.r;
        return { ...t, a: { ...t.a, r: aIsLo ? nlo : nhi }, b: { ...t.b, r: aIsLo ? nhi : nlo } };
      });
      const removed = sh.rows.length > at ? sh.rows.splice(at, n) : [];
      const fxGone = [], stGone = [];
      for (const [k, F] of sh.fx) { const r = keyR(k); if (r >= at && r <= end) { fxGone.push([r - at, keyC(k), F.src]); this._index(F, false); } }
      for (const [k, s] of sh.st) { const r = keyR(k); if (r >= at && r <= end) stGone.push([r - at, keyC(k), s]); }
      sh.fx = this._rekey(sh, sh.fx, (r, c) => (r < at ? key(r, c) : r > end ? key(r - n, c) : null));
      for (const [k, F] of sh.fx) { F.r = keyR(k); F.c = keyC(k); }
      sh.st = this._rekey(sh, sh.st, (r, c) => (r < at ? key(r, c) : r > end ? key(r - n, c) : null));
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return { rw, removed, fxGone, stGone };
    }
    insertCols(sh, at, n) {
      const shift = (p) => ({ ...p, c: p.c >= at ? p.c + n : p.c });
      const rw = this._rewriteAll(sh, (t) => {
        const a = shift(t.a), b = t.b ? shift(t.b) : null;
        if (a.c >= MAXC || (b && b.c >= MAXC)) return "#REF!";
        return { ...t, a, b };
      });
      for (const row of sh.rows) if (row && row.length > at) row.splice(at, 0, ...new Array(n));
      if (sh.colW.length > at) sh.colW.splice(at, 0, ...new Array(n));
      sh.fx = this._rekey(sh, sh.fx, (r, c) => (c >= at ? (c + n < MAXC ? key(r, c + n) : null) : key(r, c)));
      for (const [k, F] of sh.fx) { F.r = keyR(k); F.c = keyC(k); }
      sh.st = this._rekey(sh, sh.st, (r, c) => (c >= at ? (c + n < MAXC ? key(r, c + n) : null) : key(r, c)));
      if (sh.filter) { const m = new Map(); for (const [c, v] of sh.filter.cols) m.set(c >= at ? c + n : c, v); sh.filter.cols = m; }
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    deleteCols(sh, at, n) {
      const end = at + n - 1;
      const rw = this._rewriteAll(sh, (t) => {
        if (!t.b) { if (t.a.c >= at && t.a.c <= end) return "#REF!"; return { ...t, a: { ...t.a, c: t.a.c > end ? t.a.c - n : t.a.c } }; }
        const lo = Math.min(t.a.c, t.b.c), hi = Math.max(t.a.c, t.b.c);
        if (lo >= at && hi <= end) return "#REF!";
        const nlo = lo > end ? lo - n : lo >= at ? at : lo;
        const nhi = hi > end ? hi - n : hi >= at ? at - 1 : hi;
        const aIsLo = t.a.c <= t.b.c;
        return { ...t, a: { ...t.a, c: aIsLo ? nlo : nhi }, b: { ...t.b, c: aIsLo ? nhi : nlo } };
      });
      const removed = [];
      for (let r = 0; r < sh.rows.length; r++) { const row = sh.rows[r]; if (row && row.length > at) { const cut = row.splice(at, n); if (cut.some((v) => v !== undefined && v !== null)) removed.push([r, cut]); } }
      const widths = sh.colW.length > at ? sh.colW.splice(at, n) : [];
      const fxGone = [], stGone = [];
      for (const [k, F] of sh.fx) { const c = keyC(k); if (c >= at && c <= end) { fxGone.push([keyR(k), c - at, F.src]); this._index(F, false); } }
      for (const [k, s] of sh.st) { const c = keyC(k); if (c >= at && c <= end) stGone.push([keyR(k), c - at, s]); }
      sh.fx = this._rekey(sh, sh.fx, (r, c) => (c < at ? key(r, c) : c > end ? key(r, c - n) : null));
      for (const [k, F] of sh.fx) { F.r = keyR(k); F.c = keyC(k); }
      sh.st = this._rekey(sh, sh.st, (r, c) => (c < at ? key(r, c) : c > end ? key(r, c - n) : null));
      let filterBefore = null;
      if (sh.filter) { filterBefore = new Map(sh.filter.cols); const m = new Map(); for (const [c, v] of sh.filter.cols) { if (c < at) m.set(c, v); else if (c > end) m.set(c - n, v); } sh.filter.cols = m; }
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return { rw, removed, widths, fxGone, stGone, filterBefore };
    }
    /** Put rows r0..r1 in the order `order` (order[i] = old row of new row r0+i). Formulas move like a copy. */
    permuteRows(sh, r0, order) {
      const n = order.length;
      const oldRows = sh.rows.slice(r0, r0 + n);
      const newPos = new Int32Array(n);
      order.forEach((old, i) => { newPos[old - r0] = r0 + i; });
      for (let i = 0; i < n; i++) { const row = oldRows[order[i] - r0]; if (row || r0 + i < sh.rows.length) { if (sh.rows.length <= r0 + i) sh.rows.length = r0 + i + 1; sh.rows[r0 + i] = row; } }
      const rw = [];
      const mv = (r) => (r >= r0 && r < r0 + n ? newPos[r - r0] : r);
      const fx = new Map();
      for (const [k, F] of sh.fx) {
        const r = keyR(k), nr = mv(r);
        if (nr !== r) {
          const after = shiftFormula(F.src, nr - r, 0);
          if (after !== F.src) rw.push({ F, before: F.src, after });
          F.r = nr;
        }
        fx.set(key(F.r, F.c), F);
      }
      sh.fx = fx;
      sh.st = this._rekey(sh, sh.st, (r, c) => key(mv(r), c));
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    renameSheet(sh, name) {
      const old = sh.name;
      const rw = [];
      for (const s of this.sheets) for (const F of s.fx.values()) {
        const after = mapRefs(F.src, (t) => (t.sheet !== null && t.sheet.toLowerCase() === old.toLowerCase() ? { ...t, sheet: name } : undefined));
        if (after !== F.src) rw.push({ F, before: F.src, after });
      }
      sh.name = name;
      this._applyRewrites(rw);
      this.reindex();
      return rw;
    }
    removeSheet(sh) {
      const i = this.sheets.indexOf(sh);
      const rw = [];
      for (const s of this.sheets) if (s !== sh) for (const F of s.fx.values()) {
        const after = mapRefs(F.src, (t) => (t.sheet !== null && t.sheet.toLowerCase() === sh.name.toLowerCase() ? "#REF!" : undefined));
        if (after !== F.src) rw.push({ F, before: F.src, after });
      }
      this.sheets.splice(i, 1);
      this._applyRewrites(rw);
      this.reindex();
      return { index: i, rw };
    }
    restoreSrc(list, which) {
      for (const x of list) { const F = x.F; const n = makeF(F.sh, F.r, F.c, which === "before" ? x.before : x.after); F.src = n.src; F.ast = n.ast; F.refs = n.refs; F.perr = n.perr; F.unknown = n.unknown; }
      this.reindex();
    }
  }

  /* ================================================================ files: text decoding and CSV / TSV */
  class LimitError extends Error { constructor(msg) { super(msg); this.code = "E-SHEET-LIMIT"; } }
  function decodeText(bytes) {
    let u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder("utf-16le").decode(u8.subarray(2));
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder("utf-16be").decode(u8.subarray(2));
    if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) u8 = u8.subarray(3);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(u8); }
    catch { return new TextDecoder("windows-1252").decode(u8); } // older Excel CSV exports
  }
  function sniffDelimiter(text) {
    const head = text.slice(0, 20000).split(/\r\n|\n|\r/).slice(0, 8).filter(Boolean);
    let best = ",", bestScore = 0;
    for (const d of [",", ";", "\t", "|"]) {
      const counts = head.map((l) => l.replace(/"[^"]*"/g, "").split(d).length - 1);
      const min = Math.min(...counts), max = Math.max(...counts);
      const score = counts.length ? (min > 0 ? min * 10 + (min === max ? 5 : 0) : max) : 0;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  /** Parse delimited text into a Sheet. Yields to the page every few ms; progress(fraction). Never evaluates formulas. */
  async function parseDelimited(text, delim, name, progress, budget) {
    const sh = new Sheet(name);
    const n = text.length, D = delim.charCodeAt(0);
    const warn = new Set();
    let pos = 0, r = 0, cells = budget ? budget.used : 0, t0 = performance.now();
    while (pos < n) {
      const row = [];
      let c = 0;
      for (;;) {
        let val;
        if (text.charCodeAt(pos) === 34) {
          let s = pos + 1, acc = "";
          for (;;) {
            const q = text.indexOf('"', s);
            if (q < 0) { acc += text.slice(s); pos = n; warn.add("quote"); break; }
            if (text.charCodeAt(q + 1) === 34) { acc += text.slice(s, q + 1); s = q + 2; continue; }
            acc += text.slice(s, q); pos = q + 1; break;
          }
          let e = pos;
          while (e < n) { const ch = text.charCodeAt(e); if (ch === D || ch === 10 || ch === 13) break; e++; }
          if (e > pos) { acc += text.slice(pos, e); warn.add("stray"); }
          pos = e; val = acc;
        } else {
          let e = pos;
          while (e < n) { const ch = text.charCodeAt(e); if (ch === D || ch === 10 || ch === 13) break; e++; }
          val = text.slice(pos, e); pos = e;
        }
        if (val.length > LIMIT.cellChars) { val = val.slice(0, LIMIT.cellChars); warn.add("long"); }
        if (val !== "") {
          const p = parseInput(val, true);
          if (p.v !== null) {
            row[c] = p.v;
            if (p.fmt) sh.st.set(key(r, c), style({ fmt: p.fmt }));
          }
        }
        c++;
        if (c > MAXC) throw new LimitError(`Row ${r + 1} has more than ${MAXC.toLocaleString("en-US")} columns. A sheet holds at most ${MAXC.toLocaleString("en-US")}; is the delimiter right?`);
        if (pos >= n) break;
        const ch = text.charCodeAt(pos);
        if (ch === D) { pos++; if (pos >= n) { c++; break; } continue; }
        pos += ch === 13 && text.charCodeAt(pos + 1) === 10 ? 2 : 1;
        break;
      }
      if (row.length) { if (sh.rows.length < r) sh.rows.length = r; sh.rows[r] = row; }
      cells += c;
      r++;
      if (r > MAXR) throw new LimitError(`This file has more than ${MAXR.toLocaleString("en-US")} rows, the most a sheet can hold. Split it first (the Split tool can do that).`);
      if (cells > LIMIT.cells) throw new LimitError(`This file has more than ${(LIMIT.cells / 1e6).toFixed(0)} million cells, more than this editor holds in a browser tab. Split it first or open fewer columns.`);
      if ((r & 1023) === 0 && performance.now() - t0 > 14) {
        if (progress) progress(pos / n);
        await tick(0);
        t0 = performance.now();
      }
    }
    if (budget) budget.used = cells;
    sh._used = null;
    return { sheet: sh, warnings: [...warn] };
  }
  const CSV_WARN = {
    quote: "A quote in the file is never closed, so the rest of the file was read into one cell.",
    stray: "Some quoted cells had extra text after the closing quote; it was kept.",
    long: "Some cells were longer than 32,767 characters and were cut there.",
  };
  /** A cell as text for CSV/TSV/clipboard. */
  function cellText(sh, r, c, shown) {
    const v = sh.get(r, c);
    if (v === null) return "";
    const st = sh.styleAt(r, c);
    if (typeof v === "number") return shown || (st && (st.fmt === "date" || st.fmt === "datetime")) ? fmtValue(v, st && st.fmt) : fmtGeneral(v);
    return fmtValue(v, st && st.fmt);
  }
  const INJECT = /^[=+\-@\t\r]/;
  function toDelimited(sh, o) {
    const delim = o.delim || ",";
    const u = sh.used();
    const lines = [];
    const rowsList = o.rows || null;
    const total = rowsList ? rowsList.length : u.rows;
    for (let i = 0; i < total; i++) {
      const r = rowsList ? rowsList[i] : i;
      const out = new Array(u.cols);
      for (let c = 0; c < u.cols; c++) {
        let t = cellText(sh, r, c, o.shown);
        const v = sh.get(r, c);
        if (o.guard && typeof v === "string" && INJECT.test(t)) t = "'" + t;
        if (t.includes(delim) || t.includes('"') || t.includes("\n") || t.includes("\r")) t = `"${t.replace(/"/g, '""')}"`;
        out[c] = t;
      }
      lines.push(out.join(delim));
    }
    return (o.bom ? "﻿" : "") + lines.join("\r\n") + (lines.length ? "\r\n" : "");
  }

  /* ================================================================ files: ZIP (read for XLSX details, write for XLSX/ODS) */
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  async function streamBytes(stream, max) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (max && total > max) { try { await reader.cancel(); } catch { /* ignore */ } throw new LimitError(`This workbook unpacks to more than ${fmtBytes(LIMIT.unzipped)} of data, more than this editor opens in a browser tab. Save it as CSV, or split it into smaller workbooks.`); }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const ch of chunks) { out.set(ch, o); o += ch.length; }
    return out;
  }
  const deflateRaw = (u8) => streamBytes(new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate-raw")));
  const inflateRaw = (u8, max) => streamBytes(new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw")), max);
  function openZip(bytes, budget) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("not a zip");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory");
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      entries.set(name.replace(/^\/+/, ""), { method, csize, usize, off });
      p += 46 + nlen + xlen + clen;
    }
    let spent = 0;
    return {
      names: [...entries.keys()],
      async read(name) {
        const e = entries.get(name.replace(/^\/+/, ""));
        if (!e) return null;
        if (e.off + 30 > u8.length || dv.getUint32(e.off, true) !== 0x04034b50) throw new Error("bad local header");
        const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
        if (start + e.csize > u8.length || e.csize === 0xffffffff) throw new Error("truncated entry");
        const raw = u8.subarray(start, start + e.csize);
        const left = (budget || LIMIT.unzipped) - spent;
        const out = e.method === 0 ? raw.slice() : e.method === 8 ? await inflateRaw(raw, left) : null;
        if (!out) throw new Error("unsupported compression");
        spent += out.length;
        if (spent > (budget || LIMIT.unzipped)) throw new LimitError(`This workbook unpacks to more than ${fmtBytes(budget || LIMIT.unzipped)} of data, more than this editor opens in a browser tab. Save it as CSV, or split it into smaller workbooks.`);
        return out;
      },
    };
  }
  /** Build a ZIP. entries: [{ name, data: Uint8Array | string, store }]. Fixed timestamps: identical input, identical file. */
  async function buildZip(entries) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let off = 0;
    for (const e of entries) {
      const name = enc.encode(e.name);
      const data = typeof e.data === "string" ? enc.encode(e.data) : e.data;
      const crc = crc32(data);
      const comp = e.store ? data : await deflateRaw(data);
      const method = e.store ? 0 : 8;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
      lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, comp.length, true); lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, comp);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
      ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, comp.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
      central.push(new Uint8Array(ch.buffer), name);
      off += 30 + name.length + comp.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
  }

  /* ================================================================ files: XLSX details (formulas, types, styles) */
  function attrs(s) {
    const o = {};
    for (const m of String(s).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const v = xmlUnesc(m[2] !== undefined ? m[2] : m[3]);
      o[m[1]] = v;
      const local = m[1].includes(":") ? m[1].split(":").pop() : null;
      if (local && !(local in o)) o[local] = v;
    }
    return o;
  }
  const ooxmlUnesc = (s) => s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const tText = (inner) => { let s = ""; for (const m of inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)) s += m[1] ? ooxmlUnesc(xmlUnesc(m[1])) : ""; return s; };
  function fmtFromXlsx(id, code) {
    if (id === 14 || (id >= 15 && id <= 17)) return "date";
    if (id === 22 || (id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return "datetime";
    if (id === 9 || id === 10) return "pct";
    if (id === 2 || id === 3 || id === 4) return "num";
    if (id === 5 || id === 6 || id === 7 || id === 8) return "usd";
    if (!code) return "gen";
    const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, (m) => (/[€£$]/.test(m) ? m : ""));
    if (/%/.test(c)) return "pct";
    if (/€/.test(code)) return "eur";
    if (/£/.test(code)) return "gbp";
    if (/\$/.test(code)) return "usd";
    if (/[yd]/i.test(c) || /m{1,4}/i.test(c) && /[yd]/i.test(c)) return /h/i.test(c) ? "datetime" : "date";
    if (/[#0],[#0]|0\.0/.test(c)) return "num";
    return "gen";
  }
  async function readXlsxDetails(bytes, limitCells) {
    const z = openZip(bytes);
    const dec = new TextDecoder();
    const text = async (p) => { const u = await z.read(p); if (!u) return null; const t = dec.decode(u); if (/<!DOCTYPE/i.test(t)) throw new Error("DTD in workbook part"); return t; };
    const dir = (p) => p.replace(/[^/]*$/, "");
    const resolve = (base, target) => {
      if (target.startsWith("/")) return target.slice(1);
      const segs = (dir(base) + target).split("/");
      const out = [];
      for (const s of segs) { if (s === "..") out.pop(); else if (s !== "." && s !== "") out.push(s); }
      return out.join("/");
    };
    const relsOf = async (part) => {
      const t = await text(`${dir(part)}_rels/${part.split("/").pop()}.rels`);
      const m = new Map();
      if (t) for (const x of t.matchAll(/<Relationship\b([^>]*)\/?>/g)) { const a = attrs(x[1]); if (a.TargetMode !== "External") m.set(a.Id, { type: a.Type || "", target: resolve(part, a.Target || "") }); }
      return m;
    };
    const root = await relsOf("");
    let wbPath = "xl/workbook.xml";
    for (const r of root.values()) if (/officeDocument$/.test(r.type)) wbPath = r.target;
    const wb = await text(wbPath);
    if (!wb) throw new Error("no workbook part");
    const date1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(wb);
    const rels = await relsOf(wbPath);
    let sst = [], fmts = new Map(), xfs = [];
    for (const r of rels.values()) {
      if (/sharedStrings$/.test(r.type)) { const t = await text(r.target); if (t) sst = [...t.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((m) => (m[1] ? tText(m[1]) : "")); }
      else if (/\/styles$/.test(r.type)) {
        const t = await text(r.target);
        if (t) {
          for (const m of t.matchAll(/<numFmt\b([^>]*)\/?>/g)) { const a = attrs(m[1]); fmts.set(+a.numFmtId, a.formatCode || ""); }
          const fontsXml = (/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/.exec(t) || [])[1] || "";
          const bold = [...fontsXml.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map((m) => /<b(?:\s+val="(?:1|true)")?\s*\/>/.test(m[1] || ""));
          const xfXml = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(t) || [])[1] || "";
          xfs = [...xfXml.matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)].map((m) => {
            const a = attrs(m[1]);
            const al = attrs((/<alignment\b([^>]*)\/?>/.exec(m[2] || "") || [])[1] || "").horizontal;
            const id = +(a.numFmtId || 0);
            return style({ b: bold[+(a.fontId || 0)] ? 1 : 0, al: al === "center" ? "c" : al === "right" ? "r" : al === "left" ? "l" : "", fmt: fmtFromXlsx(id, fmts.get(id)) });
          });
        }
      }
    }
    const sheets = [];
    let cells = 0;
    for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
      const a = attrs(m[1]);
      const rid = a["r:id"] || a.id;
      const rel = rels.get(rid);
      if (!rel || !/\/worksheet$/.test(rel.type)) continue;
      const xml = await text(rel.target);
      if (!xml) continue;
      const out = { name: a.name || `Sheet${sheets.length + 1}`, rows: [], fx: [], st: [], colW: [], freeze: false };
      const pane = /<pane\b([^>]*)\/?>/.exec(xml);
      if (pane) { const p = attrs(pane[1]); out.freeze = (p.state === "frozen" || p.state === "frozenSplit") && +(p.ySplit || 0) === 1; }
      for (const cm of xml.matchAll(/<col\b([^>]*)\/?>/g)) {
        const ca = attrs(cm[1]);
        if (!ca.width) continue;
        const lo = Math.max(1, +ca.min || 1), hi = Math.min(+ca.max || lo, lo + 200);
        for (let c = lo; c <= hi; c++) out.colW[c - 1] = clamp(Math.round(+ca.width * 7 + 5), 24, 800);
      }
      const shared = new Map();
      let row = -1, col = -1;
      for (const x of xml.matchAll(/<row\b([^>]*?)\/?>|<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (x[1] !== undefined) { const ra = attrs(x[1]); row = ra.r ? +ra.r - 1 : row + 1; col = -1; continue; }
        const ca = attrs(x[2]);
        if (ca.r) { const p = /^([A-Z]{1,3})(\d+)$/i.exec(ca.r); if (p) { col = colIndex(p[1]); row = +p[2] - 1; } else col++; } else col++;
        if (row < 0 || row >= MAXR || col < 0 || col >= MAXC) continue;
        const inner = x[3] || "";
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vm ? xmlUnesc(vm[1]) : null;
        let v = null;
        switch (ca.t) {
          case "s": v = raw === null ? null : sst[+raw] ?? null; break;
          case "str": v = raw === null ? null : ooxmlUnesc(raw); break;
          case "inlineStr": { const is = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner); v = is ? tText(is[1]) : null; break; }
          case "b": v = raw === null ? null : raw.trim() === "1" || raw.trim() === "true"; break;
          case "e": v = raw === null ? null : errOf(raw.trim()) || String(raw); break;
          case "d": { const p = parseInput(raw || "", true); v = typeof p.v === "number" ? p.v : raw; break; }
          default: v = raw === null || raw.trim() === "" ? null : Number(raw); if (typeof v === "number" && !Number.isFinite(v)) v = raw; break;
        }
        if (typeof v === "number" && date1904) {
          const xf = xfs[+(ca.s || 0)];
          if (xf && (xf.fmt === "date" || xf.fmt === "datetime")) v += 1462;
        }
        const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
        if (fm) {
          const fa = attrs(fm[1]);
          let src = fm[2] ? "=" + ooxmlUnesc(xmlUnesc(fm[2])).replace(/_xlfn\.|_xlws\./gi, "") : null;
          if (fa.t === "shared" && fa.si !== undefined) {
            if (src) shared.set(fa.si, { r: row, c: col, src });
            else { const ms = shared.get(fa.si); if (ms) src = shiftFormula(ms.src, row - ms.r, col - ms.c); }
          }
          if (src) out.fx.push([row, col, src]);
        }
        if (v !== null && v !== "") { const rr = out.rows[row] || (out.rows[row] = []); rr[col] = v; }
        const s = ca.s ? xfs[+ca.s] : null;
        if (s) out.st.push([row, col, s]);
        if (++cells > limitCells) throw new LimitError(`This workbook has more than ${(LIMIT.cells / 1e6).toFixed(0)} million cells, more than this editor holds in a browser tab.`);
      }
      sheets.push(out);
    }
    return sheets;
  }

  /* ================================================================ files: writing XLSX and ODS */
  const XLFN = new Set(["CONCAT", "IFNA", "XOR"]);
  function formulaFor(src, kind) {
    // kind "xlsx": no "=", commas, _xlfn. prefixes. kind "ods": of:=, [.A1] references, semicolons.
    const toks = tokenize(String(src).replace(/^=/, ""));
    let out = "";
    for (const t of toks) {
      if (t.t === "sep") out += kind === "ods" ? ";" : ",";
      else if (t.t === "fn") out += kind === "xlsx" && XLFN.has(t.v) ? `_xlfn.${t.v}` : t.v;
      else if (t.t === "ref" && kind === "ods") {
        const sh = t.sheet === null ? "" : (/^[A-Za-z_][\w]*$/.test(t.sheet) ? t.sheet : `'${t.sheet.replace(/'/g, "''")}'`);
        const one = (p, cols) => (cols ? `${p.ac ? "$" : ""}${colName(p.c)}` : `${p.ac ? "$" : ""}${colName(p.c)}${p.ar ? "$" : ""}${p.r + 1}`);
        out += t.b ? `[${sh}.${one(t.a, t.cols)}:.${one(t.b, t.cols)}]` : `[${sh}.${one(t.a)}]`;
      } else if (t.t === "err" && kind === "ods" && t.v === ERR.REF) out += "[.#REF!]";
      else out += t.s;
    }
    return kind === "ods" ? `of:=${out}` : out;
  }
  /** An OpenFormula ("of:=SUM([.A1:.B2];[Sheet2.C3])") as this editor's formula ("=SUM(A1:B2,Sheet2!C3)"); null if unreadable. */
  function odsFormulaText(f) {
    const s = String(f).replace(/^(?:of|oooc|msoxl):/i, "");
    if (!s.startsWith("=")) return null;
    const ref = (body) => {
      let sheet = null;
      const cells = [];
      for (const part of body.split(":")) {
        const m = /^\$?(?:'((?:[^']|'')*)'|([^.']*))\.(.+)$/.exec(part);
        if (!m || /#REF!/i.test(m[3])) return "#REF!";
        const sh = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
        if (sh && sheet === null) sheet = sh;
        cells.push(m[3]);
      }
      return (sheet ? `${quoteSheet(sheet)}!` : "") + cells.join(":");
    };
    let out = "", i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') { let j = i + 1; while (j < s.length && !(s[j] === '"' && s[j + 1] !== '"')) j += s[j] === '"' ? 2 : 1; out += s.slice(i, j + 1); i = j + 1; continue; }
      if (ch === "[") { const j = s.indexOf("]", i); if (j < 0) return null; out += ref(s.slice(i + 1, j)); i = j + 1; continue; }
      out += ch === ";" ? "," : ch;
      i++;
    }
    return out;
  }
  /** Formulas, styles, column widths and the frozen header of an .ods file, per sheet in order:
   *  [{ name, fx: [[r, c, src]], st: [[r, c, style]], colW, freeze }]. The engine reads the values. null: too big to parse here. */
  async function readOdsFormulas(bytes) {
    const z = openZip(bytes);
    const raw = await z.read("content.xml");
    if (!raw) return [];
    if (raw.length > 120 * 1048576) return null;
    const text = new TextDecoder().decode(raw);
    const doc = new DOMParser().parseFromString(text, "application/xml"); // a browser's XML parser loads no external entities or DTDs
    if (doc.getElementsByTagName("parsererror").length) throw new Error("content.xml is not well-formed");
    const T = "urn:oasis:names:tc:opendocument:xmlns:table:1.0", ST = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
    const FO = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0", NUM = "urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0";
    const OFF = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
    // number formats
    const dataFmt = new Map();
    for (const el of doc.getElementsByTagNameNS(NUM, "*")) {
      const name = el.getAttributeNS(ST, "name");
      if (!name) continue;
      const k = el.localName;
      if (k === "percentage-style") dataFmt.set(name, "pct");
      else if (k === "currency-style") { const sym = (el.getElementsByTagNameNS(NUM, "currency-symbol")[0] || {}).textContent || ""; dataFmt.set(name, /€/.test(sym) ? "eur" : /£/.test(sym) ? "gbp" : /\$/.test(sym) ? "usd" : "num"); }
      else if (k === "date-style") dataFmt.set(name, el.getElementsByTagNameNS(NUM, "hours").length ? "datetime" : "date");
      else if (k === "number-style") { const n = el.getElementsByTagNameNS(NUM, "number")[0]; if (n && n.getAttributeNS(NUM, "grouping") === "true") dataFmt.set(name, "num"); }
    }
    // cell and column styles
    const cellSt = new Map(), colWidth = new Map();
    const toPx = (len) => { const m = /^([\d.]+)(cm|mm|in|pt|px)$/.exec(String(len || "").trim()); if (!m) return 0; const v = +m[1]; return Math.round(m[2] === "cm" ? v / 2.54 * 96 : m[2] === "mm" ? v / 25.4 * 96 : m[2] === "in" ? v * 96 : m[2] === "pt" ? v / 72 * 96 : v); };
    for (const el of doc.getElementsByTagNameNS(ST, "style")) {
      const name = el.getAttributeNS(ST, "name"), fam = el.getAttributeNS(ST, "family");
      if (fam === "table-column") { const p = el.getElementsByTagNameNS(ST, "table-column-properties")[0]; const w = p ? toPx(p.getAttributeNS(ST, "column-width")) : 0; if (w) colWidth.set(name, clamp(w, 16, 1200)); continue; }
      if (fam !== "table-cell") continue;
      const tp = el.getElementsByTagNameNS(ST, "text-properties")[0], pp = el.getElementsByTagNameNS(ST, "paragraph-properties")[0];
      const fw = tp ? tp.getAttributeNS(FO, "font-weight") : "";
      const ta = pp ? pp.getAttributeNS(FO, "text-align") : "";
      const st = style({ b: fw === "bold" || +fw >= 600 ? 1 : 0, al: /^(center)$/.test(ta) ? "c" : /^(end|right)$/.test(ta) ? "r" : /^(start|left)$/.test(ta) ? "l" : "", fmt: dataFmt.get(el.getAttributeNS(ST, "data-style-name")) || "" });
      if (st) cellSt.set(name, st);
    }
    const out = [];
    let total = 0;
    const count = () => { if (++total > LIMIT.cells) throw new LimitError("The workbook has more cells than this editor holds in a browser tab."); };
    for (const tbl of doc.getElementsByTagNameNS(T, "table")) {
      const fx = [], sts = [], colW = [], colDef = [];
      let c0 = 0;
      for (const col of tbl.getElementsByTagNameNS(T, "table-column")) {
        const n = clamp(parseInt(col.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
        const w = colWidth.get(col.getAttributeNS(T, "style-name")), def = col.getAttributeNS(T, "default-cell-style-name");
        for (let k = 0; k < Math.min(n, 2000 - c0); k++) { if (w) colW[c0 + k] = w; if (def) colDef[c0 + k] = def; }
        c0 += n;
        if (c0 >= 2000) break;
      }
      let r = 0;
      for (const row of tbl.getElementsByTagNameNS(T, "table-row")) {
        const rr = clamp(parseInt(row.getAttributeNS(T, "number-rows-repeated"), 10) || 1, 1, MAXR);
        const rowF = [], rowS = [];
        let c = 0;
        for (const cell of row.children) {
          if (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell") continue;
          const cr = clamp(parseInt(cell.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
          const f = cell.getAttributeNS(T, "formula");
          const src = f ? odsFormulaText(f) : null;
          const filled = src || cell.hasAttributeNS(OFF, "value-type");
          const st = filled ? cellSt.get(cell.getAttributeNS(T, "style-name") || colDef[c] || "") : null;
          for (let k = 0; filled && k < Math.min(cr, MAXC - c); k++) { if (src) rowF.push([c + k, src]); if (st) rowS.push([c + k, st]); }
          c += cr;
          if (c >= MAXC) break;
        }
        for (let k = 0; (rowF.length || rowS.length) && k < Math.min(rr, MAXR - r); k++) {
          for (const [cc, src] of rowF) { fx.push([r + k, cc, src]); count(); }
          for (const [cc, st] of rowS) { sts.push([r + k, cc, st]); count(); }
        }
        r += rr;
        if (r >= MAXR) break;
      }
      out.push({ name: tbl.getAttributeNS(T, "name") || "", fx, st: sts, colW, freeze: tbl.getElementsByTagNameNS(T, "table-header-rows").length > 0 });
    }
    return out;
  }
  const XLSX_FMT = { num: [4, null], pct: [10, null], usd: [164, '"$"#,##0.00'], eur: [165, '"€"#,##0.00'], gbp: [166, '"£"#,##0.00'], date: [167, "yyyy\\-mm\\-dd"], datetime: [168, "yyyy\\-mm\\-dd\\ hh:mm"] };
  const numText = (v) => (Number.isFinite(v) ? (Number.isInteger(v) && Math.abs(v) < 1e21 ? String(v) : String(v).replace("e", "E")) : "0");
  async function writeXlsx(book, progress) {
    const sst = new Map(), sstList = [];
    const sid = (s) => { let i = sst.get(s); if (i === undefined) { i = sstList.length; sst.set(s, i); sstList.push(s); } return i; };
    const xfKeys = new Map([["0||", 0]]), xfList = [{ b: 0, al: "", fmt: "" }];
    const xf = (st) => { if (!st) return 0; const k = `${st.b ? 1 : 0}|${st.al || ""}|${st.fmt || ""}`; let i = xfKeys.get(k); if (i === undefined) { i = xfList.length; xfKeys.set(k, i); xfList.push(st); } return i; };
    const files = [];
    const names = book.sheets.map((s) => s.name);
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
      parts.push(`<dimension ref="${u.rows && u.cols ? `A1:${a1(u.rows - 1, u.cols - 1)}` : "A1"}"/>`);
      parts.push(`<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ""}>${sh.freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews>`);
      parts.push('<sheetFormatPr defaultRowHeight="15"/>');
      const widths = [];
      for (let c = 0; c < Math.min(sh.colW.length, MAXC); c++) if (sh.colW[c]) widths.push(`<col min="${c + 1}" max="${c + 1}" width="${Math.max(1, (sh.colW[c] - 5) / 7).toFixed(2)}" customWidth="1"/>`);
      if (widths.length) parts.push(`<cols>${widths.join("")}</cols>`);
      parts.push("<sheetData>");
      for (let r = 0; r < u.rows; r++) {
        const row = sh.rows[r] || [];
        const cellsXml = [];
        const last = Math.max(row.length, u.cols);
        for (let c = 0; c < last; c++) {
          const k = key(r, c);
          const F = sh.fx.get(k);
          const st = sh.st.get(k);
          let v = row[c];
          if (v === undefined) v = null;
          if (v === null && !F && !st) continue;
          const ref = a1(r, c);
          const s = xf(st);
          const sAttr = s ? ` s="${s}"` : "";
          if (F) {
            const f = `<f>${xmlEsc(formulaFor(F.src, "xlsx"))}</f>`;
            if (typeof v === "number") cellsXml.push(`<c r="${ref}"${sAttr}>${f}<v>${numText(v)}</v></c>`);
            else if (typeof v === "boolean") cellsXml.push(`<c r="${ref}"${sAttr} t="b">${f}<v>${v ? 1 : 0}</v></c>`);
            else if (isErr(v) && XLSX_ERRS.has(v.code)) cellsXml.push(`<c r="${ref}"${sAttr} t="e">${f}<v>${v.code}</v></c>`);
            else cellsXml.push(`<c r="${ref}"${sAttr} t="str">${f}<v>${xmlEsc(v === null ? "" : String(v))}</v></c>`);
          } else if (v === null) cellsXml.push(`<c r="${ref}"${sAttr}/>`);
          else if (typeof v === "number") cellsXml.push(`<c r="${ref}"${sAttr}><v>${numText(v)}</v></c>`);
          else if (typeof v === "boolean") cellsXml.push(`<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`);
          else if (isErr(v)) cellsXml.push(XLSX_ERRS.has(v.code) ? `<c r="${ref}"${sAttr} t="e"><v>${v.code}</v></c>` : `<c r="${ref}"${sAttr} t="s"><v>${sid(v.code)}</v></c>`);
          else cellsXml.push(`<c r="${ref}"${sAttr} t="s"><v>${sid(String(v))}</v></c>`);
        }
        if (cellsXml.length) parts.push(`<row r="${r + 1}">${cellsXml.join("")}</row>`);
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      parts.push("</sheetData>");
      if (sh.filter && u.cols) parts.push(`<autoFilter ref="A1:${a1(Math.max(0, u.rows - 1), u.cols - 1)}"/>`);
      parts.push("</worksheet>");
      files.push({ name: `xl/worksheets/sheet${si + 1}.xml`, data: parts.join("") });
    }
    const numFmts = Object.values(XLSX_FMT).filter(([id, code]) => code);
    const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + `<numFmts count="${numFmts.length}">${numFmts.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${xmlEsc(code)}"/>`).join("")}</numFmts>`
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${xfList.length}">${xfList.map((s) => {
        const fid = s.fmt ? XLSX_FMT[s.fmt][0] : 0;
        const al = s.al ? `<alignment horizontal="${s.al === "c" ? "center" : s.al === "r" ? "right" : "left"}"/>` : "";
        return `<xf numFmtId="${fid}" fontId="${s.b ? 1 : 0}" fillId="0" borderId="0" xfId="0"${fid ? ' applyNumberFormat="1"' : ""}${s.b ? ' applyFont="1"' : ""}${al ? ' applyAlignment="1">' + al + "</xf>" : "/>"}`;
      }).join("")}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    const n = book.sheets.length;
    const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
      + Array.from({ length: n }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + "</Types>";
    const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>'
      + names.map((nm, i) => `<sheet name="${xmlEsc(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';
    const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
      + `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
    const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sstList.length}" uniqueCount="${sstList.length}">`
      + sstList.map((s) => `<si><t xml:space="preserve">${xmlEsc(s).replace(/_x([0-9A-Fa-f]{4})_/g, "_x005F_x$1_")}</t></si>`).join("") + "</sst>";
    if (progress) progress(0.8);
    return buildZip([
      { name: "[Content_Types].xml", data: ct }, { name: "_rels/.rels", data: rootRels }, { name: "xl/workbook.xml", data: wbXml },
      { name: "xl/_rels/workbook.xml.rels", data: wbRels }, { name: "xl/styles.xml", data: stylesXml }, { name: "xl/sharedStrings.xml", data: sstXml }, ...files,
    ]);
  }
  function odsText(s) {
    return String(s).split("\n").map((line) => `<text:p>${xmlEsc(line).replace(/\t/g, "<text:tab/>").replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`)}</text:p>`).join("");
  }
  async function writeOds(book, progress) {
    const cellStyles = new Map(); // style key -> name
    const csName = (st) => {
      if (!st) return null;
      const k = `${st.b ? 1 : 0}|${st.al || ""}|${st.fmt || ""}`;
      let n = cellStyles.get(k);
      if (!n) { n = `ce${cellStyles.size + 1}`; cellStyles.set(k, n); }
      return n;
    };
    const colStyles = new Map();
    const body = [];
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      body.push(`<table:table table:name="${xmlEsc(sh.name)}">`);
      const ncols = Math.max(1, u.cols);
      for (let c = 0; c < ncols; c++) {
        const w = sh.colW[c] || 100;
        let cs = colStyles.get(w);
        if (!cs) { cs = `co${colStyles.size + 1}`; colStyles.set(w, cs); }
        body.push(`<table:table-column table:style-name="${cs}"/>`);
      }
      if (sh.freeze && u.rows) body.push("<table:table-header-rows>");
      let blank = 0;
      for (let r = 0; r < u.rows; r++) {
        const row = sh.rows[r] || [];
        let any = false;
        const cells = [];
        for (let c = 0; c < ncols; c++) {
          const k = key(r, c);
          const F = sh.fx.get(k), st = sh.st.get(k);
          let v = row[c];
          if (v === undefined) v = null;
          if (v === null && !F && !st) { cells.push("<table:table-cell/>"); continue; }
          any = true;
          const sn = csName(st);
          let a = sn ? ` table:style-name="${sn}"` : "";
          if (F) a += ` table:formula="${xmlEsc(formulaFor(F.src, "ods"))}"`;
          const fmt = st && st.fmt;
          if (typeof v === "number") {
            if ((fmt === "date" || fmt === "datetime") && serialParts(v)) {
              const p = serialParts(v);
              cells.push(`<table:table-cell${a} office:value-type="date" office:date-value="${String(p.y).padStart(4, "0")}-${p2(p.m)}-${p2(p.d)}T${p2(p.hh)}:${p2(p.mm)}:${p2(p.ss)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            } else if (fmt === "pct") cells.push(`<table:table-cell${a} office:value-type="percentage" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            else if (fmt === "usd" || fmt === "eur" || fmt === "gbp") cells.push(`<table:table-cell${a} office:value-type="currency" office:currency="${fmt.toUpperCase()}" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            else cells.push(`<table:table-cell${a} office:value-type="float" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
          } else if (typeof v === "boolean") cells.push(`<table:table-cell${a} office:value-type="boolean" office:boolean-value="${v}">${odsText(v ? "TRUE" : "FALSE")}</table:table-cell>`);
          else if (v === null) cells.push(`<table:table-cell${a}/>`);
          else cells.push(`<table:table-cell${a} office:value-type="string">${odsText(isErr(v) ? v.code : v)}</table:table-cell>`);
        }
        if (!any) { blank++; if (r === 0 && sh.freeze) { body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; } }
        else {
          if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; }
          let end = cells.length;
          while (end > 1 && cells[end - 1] === "<table:table-cell/>") end--;
          body.push(`<table:table-row>${cells.slice(0, end).join("")}</table:table-row>`);
        }
        if (r === 0 && sh.freeze) body.push("</table:table-header-rows>");
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      if (!u.rows) body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
      body.push("</table:table>");
    }
    const dataStyles = '<number:number-style style:name="Nnum"><number:number number:decimal-places="2" number:min-decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>'
      + '<number:percentage-style style:name="Npct"><number:number number:decimal-places="2" number:min-decimal-places="2" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>'
      + [["usd", "$", "USD"], ["eur", "€", "EUR"], ["gbp", "£", "GBP"]].map(([k, sym, code]) => `<number:currency-style style:name="N${k}"><number:currency-symbol number:language="en" number:country="${code === "GBP" ? "GB" : "US"}">${sym}</number:currency-symbol><number:number number:decimal-places="2" number:min-decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:currency-style>`).join("")
      + '<number:date-style style:name="Ndate"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>'
      + '<number:date-style style:name="Ndatetime"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/><number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/></number:date-style>';
    const autoStyles = [...colStyles].map(([w, n]) => `<style:style style:name="${n}" style:family="table-column"><style:table-column-properties style:column-width="${(w / 96 * 2.54).toFixed(3)}cm"/></style:style>`).join("")
      + [...cellStyles].map(([k, n]) => {
        const [b, al, fmt] = k.split("|");
        return `<style:style style:name="${n}" style:family="table-cell" style:parent-style-name="Default"${fmt ? ` style:data-style-name="N${fmt}"` : ""}>${al ? `<style:paragraph-properties fo:text-align="${al === "c" ? "center" : al === "r" ? "end" : "start"}"/>` : ""}${b === "1" ? '<style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/>' : ""}</style:style>`;
      }).join("");
    const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"';
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS} office:version="1.2"><office:automatic-styles>${dataStyles}${autoStyles}</office:automatic-styles><office:body><office:spreadsheet>${body.join("")}</office:spreadsheet></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${NS} office:version="1.2"><office:styles><style:style style:name="Default" style:family="table-cell"/></office:styles></office:document-styles>`;
    const meta = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-meta ${NS} office:version="1.2"><office:meta><meta:generator>Oxibench spreadsheet editor</meta:generator></office:meta></office:document-meta>`;
    const manifest = '<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>';
    if (progress) progress(0.8);
    return buildZip([
      { name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet", store: true },
      { name: "META-INF/manifest.xml", data: manifest }, { name: "content.xml", data: content }, { name: "styles.xml", data: styles }, { name: "meta.xml", data: meta },
    ]);
  }
  /** JSON: one sheet is an array (of row objects keyed by the header row, or of arrays); several, an object keyed by sheet name. */
  function jsonValue(v, st) {
    if (v === null) return null;
    if (typeof v === "number") return st && (st.fmt === "date" || st.fmt === "datetime") ? fmtValue(v, st.fmt) : Number.isFinite(v) ? v : null;
    if (isErr(v)) return v.code;
    return v;
  }
  function sheetJson(sh, header) {
    const u = sh.used();
    const out = [];
    if (!header) {
      for (let r = 0; r < u.rows; r++) { const a = []; for (let c = 0; c < u.cols; c++) a.push(jsonValue(sh.get(r, c), sh.styleAt(r, c))); out.push(a); }
      return out;
    }
    const keys = [];
    const seen = new Map();
    for (let c = 0; c < u.cols; c++) {
      let k = fmtValue(sh.get(0, c), sh.styleAt(0, c) && sh.styleAt(0, c).fmt).trim() || `column_${c + 1}`;
      const base = k;
      let i = seen.get(base.toLowerCase()) || 0;
      while (keys.some((x) => x.toLowerCase() === k.toLowerCase())) { i++; k = `${base} (${i + 1})`; }
      seen.set(base.toLowerCase(), i);
      keys.push(k);
    }
    for (let r = 1; r < u.rows; r++) {
      const o = {};
      let any = false;
      for (let c = 0; c < u.cols; c++) { const v = jsonValue(sh.get(r, c), sh.styleAt(r, c)); if (v !== null) any = true; o[keys[c]] = v; }
      if (any) out.push(o);
    }
    return out;
  }
  function bookJson(book, sheets, header) {
    if (sheets.length === 1) return JSON.stringify(sheetJson(sheets[0], header), null, 2);
    const o = {};
    for (const sh of sheets) o[sh.name] = sheetJson(sh, header);
    return JSON.stringify(o, null, 2);
  }
  function sheetHtml(book, sheets, title) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
    const parts = [`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>`];
    for (const sh of sheets) {
      const u = sh.used();
      if (sheets.length > 1) parts.push(`<h2>${esc(sh.name)}</h2>`);
      parts.push("<table>");
      const rows = Math.min(u.rows, LIMIT.pdfRows);
      for (let r = 0; r < rows; r++) {
        const head = r === 0 && sh.freeze;
        parts.push("<tr>");
        for (let c = 0; c < u.cols; c++) {
          const st = sh.styleAt(r, c);
          const t = esc(fmtValue(sh.get(r, c), st && st.fmt));
          const tag = head ? "th" : "td";
          parts.push(`<${tag}>${st && st.b && !head ? `<b>${t}</b>` : t}</${tag}>`);
        }
        parts.push("</tr>");
      }
      parts.push("</table>");
    }
    parts.push("</body></html>");
    return parts.join("");
  }

  window.OXI_SHEET_CORE = { tokenize, parseFormula, evaluate, shiftFormula, mapRefs, parseInput, fmtValue, fmtGeneral, Book, Sheet, makeF, style, ERR, FN_NAMES, colName, colIndex, a1, key, parseDelimited, toDelimited, sniffDelimiter, decodeText, writeXlsx, writeOds, readXlsxDetails, readOdsFormulas, odsFormulaText, openZip, buildZip, crc32, sheetJson, bookJson, sheetHtml, formulaFor, dateToSerial, LIMIT };

  /* ================================================================ DOM helpers */
  const SVGNS = "http://www.w3.org/2000/svg";
  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
        else if (k === "text") n.textContent = String(v);
        else if (k === "dataset") for (const [dk, dv] of Object.entries(v)) n.dataset[dk] = String(dv);
        else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === "value" || k === "checked" || k === "disabled" || k === "hidden") n[k] = v;
        else n.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const c of kids.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      n.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return n;
  }
  const ICONS = {
    back: "M15 18l-6-6 6-6",
    undo: "M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 010 11H11",
    redo: "M15 14l5-5-5-5 M20 9H9.5a5.5 5.5 0 000 11H13",
    plus: "M12 5v14 M5 12h14",
    download: "M12 3v12 M7 10l5 5 5-5 M4 21h16",
    help: "M12 22a10 10 0 100-20 10 10 0 000 20z M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3 M12 17h.01",
    close: "M6 6l12 12 M18 6L6 18",
    sheet: "M4 4h16v16H4z M4 9.5h16 M4 15h16 M9.5 4v16",
    fileIn: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5 M8 14h6 M11.5 11.5L14 14l-2.5 2.5",
    bold: "M7 5h6a3.5 3.5 0 010 7H7z M7 12h7a3.5 3.5 0 010 7H7z",
    alignL: "M4 6h16 M4 10h10 M4 14h16 M4 18h10",
    alignC: "M4 6h16 M7 10h10 M4 14h16 M7 18h10",
    alignR: "M4 6h16 M10 10h10 M4 14h16 M10 18h10",
    sortAsc: "M4 6h9 M4 12h6 M4 18h3 M17 5v14 M14 16l3 3 3-3",
    sortDesc: "M4 6h3 M4 12h6 M4 18h9 M17 5v14 M14 16l3 3 3-3",
    filter: "M4 5h16l-6 7.5V19l-4 1.5v-8z",
    rowIns: "M4 4h16v6H4z M4 14h16v6H4z M12 11v2 M17 7h-2 M7 17h2",
    rowAdd: "M3 10h18 M3 14h18 M12 3v4 M10 5h4 M3 4h18v16H3z",
    colAdd: "M10 3v18 M14 3v18 M4 3h16v18H4z",
    trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
    fillDown: "M12 4v12 M7 11l5 5 5-5 M5 20h14",
    freeze: "M4 4h16v16H4z M4 9h16",
    search: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.35-4.35",
    fx: "M10 20c1.5 0 2-1 2.5-3l2-10c.4-2 1-3 2.5-3 M9 10h7 M16 14l4 4 M20 14l-4 4",
    copy: "M9 9h11v11H9z M5 15V4h11",
    cut: "M6 7a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M6 22a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M8 6l12 12 M8 18L20 6",
    paste: "M9 4h6v3H9z M7 5H5v16h14V5h-2",
    pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z",
    more: "M5 12h.01 M12 12h.01 M19 12h.01",
    chevD: "M6 9l6 6 6-6",
    chevL: "M15 6l-6 6 6 6",
    chevR: "M9 6l6 6-6 6",
    hash: "M5 9h14 M5 15h14 M10 4L8 20 M16 4l-2 16",
    check: "M5 12.5l4.5 4.5L19 7.5",
    width: "M4 12h16 M8 8l-4 4 4 4 M16 8l4 4-4 4",
    clear: "M7 20l-3.5-3.5a2 2 0 010-2.8L14 3.2a2 2 0 012.8 0l4 4a2 2 0 010 2.8L11 20 M7 20h13",
  };
  function ico(name, size) {
    const sv = document.createElementNS(SVGNS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size || 18, height: size || 18, fill: "none", stroke: "currentColor", "stroke-width": name === "more" ? 3 : 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "ed-sheet-ico" })) sv.setAttribute(k, String(v));
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", ICONS[name] || ICONS.sheet);
    sv.append(p);
    return sv;
  }

  /* ================================================================ persistence (IndexedDB) */
  const DB_NAME = "oxibench-sheet-editor";
  let dbP = null;
  function db() {
    if (!dbP) dbP = new Promise((resolve) => {
      try {
        const rq = indexedDB.open(DB_NAME, 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => resolve(null);
        rq.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
    return dbP;
  }
  const idb = {
    async get(k) { const d = await db(); if (!d) return undefined; return new Promise((res) => { try { const r = d.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); } catch { res(undefined); } }); },
    async setMany(pairs, dels) {
      const d = await db(); if (!d) return false;
      return new Promise((res) => { try { const t = d.transaction("kv", "readwrite"); const st = t.objectStore("kv"); for (const [k, v] of pairs) st.put(v, k); for (const k of dels || []) st.delete(k); t.oncomplete = () => res(true); t.onerror = () => res(false); t.onabort = () => res(false); } catch { res(false); } });
    },
    async keys() { const d = await db(); if (!d) return []; return new Promise((res) => { try { const r = d.transaction("kv").objectStore("kv").getAllKeys(); r.onsuccess = () => res(r.result.map(String)); r.onerror = () => res([]); } catch { res([]); } }); },
    async clear() { const d = await db(); if (!d) return; return new Promise((res) => { try { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").clear(); t.oncomplete = () => res(); t.onerror = () => res(); } catch { res(); } }); },
  };
  const CHUNK = 4096;

  /* ================================================================ the sample workbook */
  function sampleBook() {
    const b = new Book();
    const sales = new Sheet("Sales");
    const sum = new Sheet("Summary");
    b.sheets.push(sales, sum);
    const head = ["Date", "Region", "Product", "Units", "Price", "Revenue", "Discount", "Status"];
    head.forEach((t, c) => { sales.put(0, c, t); sales.st.set(key(0, c), style({ b: 1 })); });
    const regions = ["North", "South", "East", "West"];
    const products = [["Notebook", 4.5], ["Pen", 1.25], ["Backpack", 39], ["Lamp", 24.99], ["Mug", 8.75]];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 1; i <= 24; i++) {
      const [p, price] = products[(i * 3) % products.length];
      sales.put(i, 0, dateToSerial(2026, 1 + Math.floor((i - 1) / 4), 1 + ((i * 5) % 27)));
      sales.st.set(key(i, 0), style({ fmt: "date" }));
      sales.put(i, 1, regions[i % 4]);
      sales.put(i, 2, p);
      sales.put(i, 3, 5 + Math.floor(rnd() * 60));
      sales.put(i, 4, price);
      sales.st.set(key(i, 4), style({ fmt: "usd" }));
      b.setFormula(sales, i, 5, `=D${i + 1}*E${i + 1}`);
      sales.st.set(key(i, 5), style({ fmt: "usd" }));
      sales.put(i, 6, [0, 0.05, 0.1, 0.15][i % 4]);
      sales.st.set(key(i, 6), style({ fmt: "pct" }));
      b.setFormula(sales, i, 7, `=IF(F${i + 1}>=500,"Large",IF(F${i + 1}>=100,"Medium","Small"))`);
    }
    sales.put(26, 2, "Total");
    sales.st.set(key(26, 2), style({ b: 1, al: "r" }));
    b.setFormula(sales, 26, 3, "=SUM(D2:D25)");
    b.setFormula(sales, 26, 5, "=SUM(F2:F25)");
    sales.st.set(key(26, 5), style({ b: 1, fmt: "usd" }));
    sales.put(27, 2, "Average");
    sales.st.set(key(27, 2), style({ al: "r" }));
    b.setFormula(sales, 27, 3, "=ROUND(AVERAGE(D2:D25),1)");
    b.setFormula(sales, 27, 5, "=AVERAGE(F2:F25)");
    sales.st.set(key(27, 5), style({ fmt: "usd" }));
    sales.freeze = true;
    sales.colW = [110, 90, 110, 70, 90, 110, 90, 90];
    ["Region", "Revenue", "Orders", "Share"].forEach((t, c) => { sum.put(0, c, t); sum.st.set(key(0, c), style({ b: 1 })); });
    regions.forEach((r, i) => {
      sum.put(i + 1, 0, r);
      b.setFormula(sum, i + 1, 1, `=SUMIF(Sales!B2:B25,A${i + 2},Sales!F2:F25)`);
      sum.st.set(key(i + 1, 1), style({ fmt: "usd" }));
      b.setFormula(sum, i + 1, 2, `=COUNTIF(Sales!B2:B25,A${i + 2})`);
      b.setFormula(sum, i + 1, 3, `=B${i + 2}/Sales!$F$27`);
      sum.st.set(key(i + 1, 3), style({ fmt: "pct" }));
    });
    sum.put(6, 0, "Best region");
    sum.st.set(key(6, 0), style({ b: 1 }));
    b.setFormula(sum, 6, 1, "=INDEX(A2:A5,MATCH(MAX(B2:B5),B2:B5,0))");
    sum.put(7, 0, "Price of a lamp");
    b.setFormula(sum, 7, 1, '=VLOOKUP("Lamp",Sales!C2:E25,3,FALSE)');
    sum.st.set(key(7, 1), style({ fmt: "usd" }));
    sum.put(8, 0, "Label");
    b.setFormula(sum, 8, 1, '=CONCAT("Top: ",B7,", ",ROUND(MAX(D2:D5)*100,1),"%")');
    sum.colW = [130, 120, 80, 80];
    sum.freeze = true;
    b.reindex();
    b.recalc(null);
    return b;
  }

  /* ================================================================ the editor */
  function openEditor(mount, ctx) {
    ctx = ctx || {};
    const TOUCH = matchMedia("(pointer: coarse)").matches;
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl+";
    const cleanups = [];
    let disposed = false;
    const listen = (t, ev, fn, opt) => { t.addEventListener(ev, fn, opt); cleanups.push(() => t.removeEventListener(ev, fn, opt)); };
    const toast = (text, kind) => {
      if (typeof ctx.toast === "function") ctx.toast(text, kind || "ok");
      else if (window.OXI_SHELL && window.OXI_SHELL.toast) window.OXI_SHELL.toast(text, kind || "ok");
    };

    let book = new Book();
    const S = {
      name: "spreadsheet",
      cur: null,
      ar: 0, ac: 0, er: 0, ec: 0,   // active cell and the other corner of the selection
      editing: null,
      clip: null,
      views: new Map(),             // sheet id -> { ar, ac, er, ec, top, left }
      loading: null,
      find: null,
    };
    const RH = TOUCH ? 30 : 24, HH = TOUCH ? 28 : 24, DW = TOUCH ? 96 : 100;
    let RW = 46;

    /* ------------------------------------------------ layout */
    const ui = {};
    const root = h("div", { class: "ed-sheet", "data-empty": "true" });
    const goBack = () => {
      if (typeof ctx.close === "function") return ctx.close();
      if (typeof ctx.back === "function") return ctx.back();
      if (history.length > 1) history.back();
    };
    const iconBtn = (icon, label, onClick, cls) => h("button", { type: "button", class: `ed-sheet-btn ed-sheet-btn--icon${cls ? " " + cls : ""}`, title: label, "aria-label": label.replace(/\s*\(.*\)$/, ""), onClick }, ico(icon));
    ui.name = h("input", { class: "ed-sheet-name", type: "text", "aria-label": "File name", autocomplete: "off", spellcheck: "false", maxlength: "80", onInput: () => { S.name = ui.name.value.replace(/[\\/:*?"<>|]+/g, "_"); markDirty(null, "meta"); }, onChange: () => { if (!ui.name.value.trim()) { S.name = "spreadsheet"; ui.name.value = S.name; } } });
    ui.meta = h("span", { class: "ed-sheet-meta" });
    ui.undo = iconBtn("undo", `Undo (${MOD}Z)`, () => undo());
    ui.redo = iconBtn("redo", `Redo (${MOD === "⌘" ? "⇧⌘Z" : "Ctrl+Y"})`, () => redo());
    ui.help = iconBtn("help", TOUCH ? "Touch gestures" : `Keyboard shortcuts (${MOD}/)`, () => openHelp());
    ui.newBtn = h("button", { type: "button", class: "ed-hd-btn ed-hd-btn--new ed-sheet-newbtn", title: "New workbook (clears this one)", "aria-label": "New workbook", onClick: () => confirmNew() }, ico("plus", 16), h("span", { class: "ed-hd-lbl", text: "New" }));
    ui.exportBtn = h("button", { type: "button", class: "ed-hd-btn ed-hd-btn--primary ed-sheet-exportbtn", title: `Export (${MOD}E)`, "aria-label": "Export", onClick: () => openExport() }, ico("download", 16), h("span", { class: "ed-hd-lbl", text: "Export" }));
    ui.top = h("header", { class: "ed-sheet-top" },
      h("button", { type: "button", class: "ed-hd-btn ed-hd-btn--back ed-sheet-back", "aria-label": "Back to tools", title: "Back to tools", onClick: goBack }, ico("back", 16), h("span", { class: "ed-hd-lbl", text: "Tools" })),
      h("div", { class: "ed-sheet-namebox" }, ui.name, ui.meta),
      h("span", { class: "ed-sheet-grow" }),
      h("div", { class: "ed-sheet-group ed-sheet-histgroup" }, ui.undo, ui.redo),
      ui.help, ui.newBtn, ui.exportBtn);

    // toolbar (desktop) and the same commands in a bottom bar (phones)
    ui.fmtSel = h("select", { class: "ed-sheet-select", "aria-label": "Number format", title: "Number format", onChange: () => { cmd.format(ui.fmtSel.value); focusGrid(); } }, FORMATS.map(([v, l]) => h("option", { value: v, text: l })));
    const tb = (icon, label, run, extra) => h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: label, "aria-label": label.replace(/\s*\(.*\)$/, ""), dataset: { cmd: extra || icon }, onClick: (e) => { run(e); } }, ico(icon));
    ui.bBold = tb("bold", `Bold (${MOD}B)`, () => cmd.bold(), "bold");
    ui.bAl = { l: tb("alignL", "Align left", () => cmd.align("l"), "al-l"), c: tb("alignC", "Align center", () => cmd.align("c"), "al-c"), r: tb("alignR", "Align right", () => cmd.align("r"), "al-r") };
    ui.bFilter = tb("filter", "Filter by values (row 1 is the header)", () => cmd.toggleFilter(), "filter");
    ui.bFreeze = tb("freeze", "Freeze the first row", () => cmd.toggleFreeze(), "freeze");
    ui.bar = h("div", { class: "ed-sheet-bar", role: "toolbar", "aria-label": "Format and data" },
      ui.bBold, h("span", { class: "ed-sheet-sep" }), ui.bAl.l, ui.bAl.c, ui.bAl.r, h("span", { class: "ed-sheet-sep" }), ui.fmtSel, h("span", { class: "ed-sheet-sep" }),
      tb("sortAsc", "Sort A to Z by this column", () => cmd.sortQuick(true)), tb("sortDesc", "Sort Z to A by this column", () => cmd.sortQuick(false)),
      h("button", { type: "button", class: "ed-sheet-btn", title: "Sort with options", onClick: () => openSortDialog() }, h("span", { text: "Sort…" })),
      ui.bFilter, h("span", { class: "ed-sheet-sep" }),
      h("button", { type: "button", class: "ed-sheet-btn", "aria-haspopup": "menu", title: "Insert rows or columns", onClick: (e) => openMenu(insertItems(), { anchor: e.currentTarget }) }, ico("rowAdd", 16), h("span", { text: "Insert" }), ico("chevD", 14)),
      h("button", { type: "button", class: "ed-sheet-btn", "aria-haspopup": "menu", title: "Delete rows or columns", onClick: (e) => openMenu(deleteItems(), { anchor: e.currentTarget }) }, ico("trash", 16), h("span", { text: "Delete" }), ico("chevD", 14)),
      tb("fillDown", `Fill down (${MOD}D)`, () => cmd.fill("down"), "fill"), ui.bFreeze, h("span", { class: "ed-sheet-sep" }),
      tb("search", `Find and replace (${MOD}F)`, () => openFind(false), "find"));
    const mb = (icon, label, run, key2) => h("button", { type: "button", class: "ed-sheet-mbtn", "aria-label": label, dataset: { cmd: key2 || icon }, onClick: (e) => run(e) }, ico(icon, 20), h("span", { text: label }));
    ui.mbar = h("nav", { class: "ed-sheet-mbar", "aria-label": "Sheet tools" },
      mb("pencil", "Edit", () => startEdit("edit"), "edit"),
      mb("copy", "Copy", () => cmd.copy(false), "copy"), mb("cut", "Cut", () => cmd.copy(true), "cut"), mb("paste", "Paste", () => cmd.pasteFromClipboard(), "paste"),
      mb("bold", "Bold", () => cmd.bold(), "bold"),
      mb("hash", "Format", (e) => openMenu(formatItems(), { anchor: e.currentTarget }), "format"),
      mb("rowAdd", "Insert", (e) => openMenu(insertItems(), { anchor: e.currentTarget }), "insert"),
      mb("trash", "Delete", (e) => openMenu(deleteItems(), { anchor: e.currentTarget }), "delete"),
      mb("sortAsc", "Sort", (e) => openMenu(sortItems(), { anchor: e.currentTarget }), "sort"),
      mb("filter", "Filter", () => cmd.toggleFilter(), "filter"),
      mb("fillDown", "Fill", () => cmd.fill("down"), "fill"),
      mb("search", "Find", () => openFind(false), "find"),
      mb("freeze", "Freeze", () => cmd.toggleFreeze(), "freeze"));

    // formula bar
    ui.nameBox = h("input", { class: "ed-sheet-namebox-in", type: "text", "aria-label": "Cell reference (type one to go there)", spellcheck: "false", autocomplete: "off" });
    ui.fbar = h("textarea", { class: "ed-sheet-fbar-in", rows: "1", "aria-label": "Cell contents", spellcheck: "false", autocomplete: "off", placeholder: "" });
    ui.fx = h("div", { class: "ed-sheet-fbar" }, ui.nameBox, h("span", { class: "ed-sheet-fxlbl", "aria-hidden": "true" }, ico("fx", 16)), ui.fbar);
    ui.findHost = h("div", { class: "ed-sheet-findhost" });

    // grid
    ui.scroll = h("div", { class: "ed-sheet-scroll", role: "grid", "aria-label": "Spreadsheet", "aria-readonly": "false" });
    ui.spacer = h("div", { class: "ed-sheet-spacer" });
    ui.scroll.append(ui.spacer);
    ui.canvas = h("canvas", { class: "ed-sheet-canvas", "aria-hidden": "true" });
    ui.cellIn = h("textarea", { class: "ed-sheet-cellin", rows: "1", spellcheck: "false", autocomplete: "off", "aria-label": "Edit cell", hidden: true });
    ui.sink = h("textarea", { class: "ed-sheet-sink", "aria-label": "Spreadsheet keyboard input", tabindex: "0", spellcheck: "false", autocomplete: "off", inputmode: TOUCH ? "none" : null });
    ui.handle = h("div", { class: "ed-sheet-handle", hidden: true, "aria-hidden": "true" });
    ui.live = h("div", { class: "ed-sheet-live", role: "status", "aria-live": "polite" });
    ui.loading = h("div", { class: "ed-sheet-loading", role: "status", "aria-live": "polite", hidden: true });
    ui.gridwrap = h("div", { class: "ed-sheet-gridwrap" }, ui.scroll, ui.canvas, ui.cellIn, ui.handle, ui.sink, ui.live);

    // empty state
    const fileIn = h("input", { type: "file", accept: ".csv,.tsv,.tab,.txt,.xlsx,.xlsm,.ods,.json,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet,application/json", hidden: true, multiple: true });
    listen(fileIn, "change", () => { const fs = [...fileIn.files]; fileIn.value = ""; if (fs.length) openFiles(fs); });
    ui.emptyErr = h("p", { class: "ed-sheet-err", role: "alert", hidden: true });
    ui.empty = h("div", { class: "ed-sheet-empty" },
      h("div", { class: "ed-sheet-drop", role: "button", tabindex: "0", "aria-label": "Open a spreadsheet", onClick: () => fileIn.click(), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileIn.click(); } } },
        h("span", { class: "ed-sheet-drop-ico" }, ico("sheet", 30)),
        h("b", { text: "Open a spreadsheet" }),
        h("span", { class: "ed-sheet-drop-sub", text: TOUCH ? "Choose a CSV, TSV, Excel (.xlsx), OpenDocument (.ods) or JSON file." : "Drop a CSV, TSV, Excel (.xlsx), OpenDocument (.ods) or JSON file here, choose one, or paste." }),
        h("span", { class: "ed-sheet-drop-sub ed-sheet-drop-priv", text: "Everything stays in this tab. Nothing is uploaded." })),
      ui.emptyErr,
      h("div", { class: "ed-sheet-empty-actions" },
        h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--primary", onClick: () => fileIn.click() }, ico("fileIn", 16), h("span", { text: "Choose a file" })),
        h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-newblank", onClick: () => newBlank() }, ico("plus", 16), h("span", { text: "New blank sheet" })),
        h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-sample", onClick: () => openSample() }, h("span", { text: "Try a sample" }))));

    // sheet tabs and status
    ui.tabs = h("div", { class: "ed-sheet-tabs", role: "tablist", "aria-label": "Sheets" });
    ui.stat = h("div", { class: "ed-sheet-stat", "aria-live": "off" });
    ui.tabbar = h("div", { class: "ed-sheet-tabbar" }, h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon ed-sheet-addsheet", title: "Add a sheet", "aria-label": "Add a sheet", onClick: () => cmd.addSheet() }, ico("plus", 16)), ui.tabs, ui.stat);

    ui.main = h("div", { class: "ed-sheet-main" }, ui.bar, ui.fx, ui.findHost, ui.gridwrap, ui.tabbar, ui.mbar);
    ui.stage = h("main", { class: "ed-sheet-stage" }, ui.main, ui.empty, ui.loading, fileIn);
    root.append(ui.top, ui.stage);
    mount.append(root);
    const g = ui.canvas.getContext("2d", { alpha: false });

    /* ------------------------------------------------ colours from the design tokens (both themes) */
    let C = {};
    function readColors() {
      const cs = getComputedStyle(root);
      const probe = document.createElement("canvas").getContext("2d");
      const tmp = h("span", { style: { display: "none" } });
      root.append(tmp);
      const res = (name, fb) => {
        tmp.style.color = "";
        tmp.style.color = cs.getPropertyValue(name).trim() || fb;
        const v = getComputedStyle(tmp).color || fb;
        probe.fillStyle = "#010203";
        probe.fillStyle = v;
        return probe.fillStyle === "#010203" && v !== "#010203" ? fb : probe.fillStyle;
      };
      C = {
        cell: res("--bg-surface", "#fff"), canvas: res("--bg-canvas", "#f6f6f6"), head: res("--bg-elevated", "#f0f0f0"),
        grid: res("--border-subtle", "#ddd"), gridStrong: res("--border-strong", "#bbb"), text: res("--text-primary", "#111"), text2: res("--text-secondary", "#555"), text3: res("--text-tertiary", "#888"),
        accent: res("--accent-primary", "#2563eb"), accentSurf: res("--accent-surface", "rgba(37,99,235,.12)"), accentText: res("--accent-text", "#1d4ed8"), danger: res("--danger", "#c00"),
        warnSurf: res("--warning-surface", "rgba(250,200,0,.25)"),
      };
      tmp.remove();
      FONT = `${cs.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif"}`;
      textW.clear();
    }
    let FONT = "system-ui, sans-serif";
    const textW = new Map();
    function measure(t, bold) {
      const k = (bold ? "b" : "n") + t;
      let w = textW.get(k);
      if (w === undefined) { g.font = `${bold ? "600 " : ""}13px ${FONT}`; w = g.measureText(t).width; if (textW.size > 20000) textW.clear(); textW.set(k, w); }
      return w;
    }

    /* ------------------------------------------------ geometry */
    let cx = new Float64Array(1);  // cx[c] = left of column c in grid space
    let gridCols = 26, gridRows = 1000;
    const colW = (c) => (S.cur && S.cur.colW[c]) || DW;
    function sheetDims() {
      const sh = S.cur;
      if (!sh) return;
      const u = sh.used();
      const rows = clamp(Math.max(u.rows + 200, 1000, Math.max(S.ar, S.er) + 50), 1, MAXR);
      const cols = clamp(Math.max(u.cols + 6, 26, Math.max(S.ac, S.ec) + 4), 1, MAXC);
      if (cols !== gridCols || cx.length !== cols + 1 || S._wDirty) {
        gridCols = cols;
        cx = new Float64Array(cols + 1);
        for (let c = 0; c < cols; c++) cx[c + 1] = cx[c] + colW(c);
        S._wDirty = false;
      }
      gridRows = rows;
      const digits = String(rows).length;
      RW = Math.max(TOUCH ? 40 : 46, 14 + digits * 8);
      const W = RW + cx[gridCols], H = HH + dispCount() * RH;
      ui.spacer.style.width = `${W}px`;
      ui.spacer.style.height = `${H}px`;
    }
    const fz = () => (S.cur && S.cur.freeze ? 1 : 0);
    // Display rows: with a filter, the rows it shows (view), then every row after the filtered block.
    const dispCount = () => { const sh = S.cur; if (!sh || !sh.view) return gridRows; return sh.view.length + Math.max(0, gridRows - sh.vBase); };
    function dispToRow(i) { const sh = S.cur; if (!sh || !sh.view) return i; return i < sh.view.length ? sh.view[i] : sh.vBase + (i - sh.view.length); }
    function rowToDisp(r) {
      const sh = S.cur;
      if (!sh || !sh.view) return r;
      if (r >= sh.vBase) return sh.view.length + (r - sh.vBase);
      let lo = 0, hi = sh.view.length - 1;
      while (lo <= hi) { const m = (lo + hi) >> 1; const v = sh.view[m]; if (v === r) return m; if (v < r) lo = m + 1; else hi = m - 1; }
      return -1;
    }
    const isShown = (r) => rowToDisp(r) >= 0;
    function colAt(x) { // grid-space x -> column
      let lo = 0, hi = gridCols - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cx[m] <= x) lo = m; else hi = m - 1; }
      return lo;
    }
    const view = () => ({ W: ui.scroll.clientWidth, H: ui.scroll.clientHeight, sl: ui.scroll.scrollLeft, st: ui.scroll.scrollTop });
    function rowY(i, st) { return i < fz() ? HH + i * RH : HH + i * RH - st; }
    function hit(clientX, clientY) {
      const rect = ui.scroll.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      const v = view();
      const res = { x, y, kind: "cell", r: 0, c: 0, edge: -1 };
      if (x < RW && y < HH) { res.kind = "corner"; return res; }
      let c = colAt(Math.max(0, x - RW + v.sl));
      res.c = c;
      if (y < HH) {
        res.kind = "colhead";
        const gx = x - RW + v.sl;
        if (!TOUCH) {
          if (Math.abs(gx - cx[c + 1]) <= 4) res.edge = c;
          else if (c > 0 && Math.abs(gx - cx[c]) <= 4) res.edge = c - 1;
        }
        return res;
      }
      let i;
      if (fz() && y < HH + RH) i = 0; else i = Math.floor((y - HH + v.st) / RH);
      i = clamp(i, 0, dispCount() - 1);
      res.r = dispToRow(i);
      if (x < RW) { res.kind = "rowhead"; return res; }
      return res;
    }
    function cellRect(r, c) { // in scroller-visible coordinates
      const v = view();
      const i = rowToDisp(r);
      return { x: RW + cx[c] - v.sl, y: rowY(Math.max(0, i), v.st), w: colW(c), h: RH };
    }
    function scrollIntoView(r, c) {
      const v = view();
      const i = rowToDisp(r);
      if (i < 0) return;
      const top = HH + fz() * RH;
      if (i >= fz()) {
        const y = HH + i * RH - v.st;
        if (y < top) ui.scroll.scrollTop = HH + i * RH - top;
        else if (y + RH > v.H) ui.scroll.scrollTop = HH + i * RH + RH - v.H;
      }
      const x = RW + cx[Math.min(c, gridCols - 1)] - v.sl, w = colW(c);
      if (x < RW) ui.scroll.scrollLeft = cx[c];
      else if (x + w > v.W) ui.scroll.scrollLeft = Math.max(0, cx[c] + w - (v.W - RW));
    }

    /* ------------------------------------------------ drawing */
    let rafId = 0;
    const redraw = () => { if (!rafId && !disposed) rafId = requestAnimationFrame(draw); };
    let dpr = 1, cw = 0, ch = 0;
    function sizeCanvas() {
      const W = ui.scroll.clientWidth, H = ui.scroll.clientHeight;
      dpr = Math.min(3, window.devicePixelRatio || 1);
      if (W !== cw || H !== ch || ui.canvas.width !== Math.round(W * dpr)) {
        cw = W; ch = H;
        ui.canvas.width = Math.max(1, Math.round(W * dpr));
        ui.canvas.height = Math.max(1, Math.round(H * dpr));
        ui.canvas.style.width = `${W}px`;
        ui.canvas.style.height = `${H}px`;
      }
    }
    const selRange = () => ({ r0: Math.min(S.ar, S.er), r1: Math.max(S.ar, S.er), c0: Math.min(S.ac, S.ec), c1: Math.max(S.ac, S.ec) });
    S.lastDraw = 0;
    function draw() {
      rafId = 0;
      const t0 = performance.now();
      const sh = S.cur;
      if (!sh || disposed) return;
      sizeCanvas();
      const v = view();
      const W = cw, H = ch;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = C.cell;
      g.fillRect(0, 0, W, H);
      const f = fz();
      const c0 = colAt(v.sl), n = dispCount();
      let c1 = c0;
      while (c1 < gridCols - 1 && cx[c1 + 1] - v.sl < W - RW) c1++;
      const iStart = f ? Math.max(1, Math.floor(v.st / RH) + 1) : Math.floor(v.st / RH);
      const iEnd = Math.min(n - 1, iStart + Math.ceil((H - HH) / RH) + 1);
      const sel = selRange();
      const bodyTop = HH + f * RH;
      // scrolled body
      g.save();
      g.beginPath(); g.rect(RW, bodyTop, W - RW, H - bodyTop); g.clip();
      drawRows(iStart, iEnd, c0, c1, v, sel);
      g.restore();
      if (f) {
        g.save();
        g.beginPath(); g.rect(RW, HH, W - RW, RH); g.clip();
        drawRows(0, 0, c0, c1, v, sel);
        g.restore();
        g.fillStyle = C.gridStrong;
        g.fillRect(0, HH + RH - 1, W, 2);
      }
      drawSelection(v, sel, f);
      drawHeaders(v, c0, c1, iStart, iEnd, sel, f);
      placeHandle(v, sel);
      if (S.editing) placeEditor();
      S.lastDraw = performance.now() - t0;
    }
    function cellStyle(sh, r, c) { return sh.st.get(key(r, c)) || null; }
    function drawRows(iA, iB, c0, c1, v, sel) {
      const sh = S.cur;
      const fl = sh.filter;
      // selection fill under the text
      for (let i = iA; i <= iB; i++) {
        const r = dispToRow(i);
        const y = rowY(i, v.st);
        const row = sh.rows[r];
        if (r >= sel.r0 && r <= sel.r1 && (sel.r0 !== sel.r1 || sel.c0 !== sel.c1)) {
          const xa = RW + cx[Math.max(c0, sel.c0)] - v.sl, xb = RW + cx[Math.min(c1, sel.c1) + 1] - v.sl;
          if (xb > xa && sel.c1 >= c0 && sel.c0 <= c1) { g.fillStyle = C.accentSurf; g.fillRect(xa, y, xb - xa, RH); }
        }
        if (S.find && S.find.hits && S.find.hitSet && S.find.sheet === sh) {
          for (let c = c0; c <= c1; c++) if (S.find.hitSet.has(key(r, c))) { g.fillStyle = C.warnSurf; g.fillRect(RW + cx[c] - v.sl, y, colW(c), RH); }
        }
        // grid lines
        g.fillStyle = C.grid;
        g.fillRect(RW, y + RH - 1, cx[c1 + 1] - cx[c0] + 2, 1);
        if (!row && !(fl && r === 0)) continue;
        for (let c = c0; c <= c1; c++) {
          const val = row ? row[c] : undefined;
          const isFilterHead = fl && r === 0 && c < Math.max(1, sh.used().cols);
          if ((val === undefined || val === null || val === "") && !isFilterHead) continue;
          const x = RW + cx[c] - v.sl, w = colW(c);
          const st = cellStyle(sh, r, c);
          let txt = val === undefined || val === null ? "" : fmtValue(val, st && st.fmt);
          if (txt.length > 400) txt = txt.slice(0, 400);
          const nl = txt.indexOf("\n");
          if (nl >= 0) txt = txt.slice(0, nl) + " …";
          const bold = st && st.b;
          let al = st && st.al;
          if (!al) al = typeof val === "number" ? "r" : typeof val === "boolean" || isErr(val) ? "c" : "l";
          const fbtn = isFilterHead ? 18 : 0;
          const avail = w - 8 - fbtn;
          const tw = txt ? measure(txt, bold) : 0;
          g.font = `${bold ? "600 " : ""}13px ${FONT}`;
          g.fillStyle = isErr(val) ? C.danger : C.text;
          g.textBaseline = "middle";
          const ty = y + RH / 2 + 0.5;
          if (tw <= avail) {
            const tx = al === "r" ? x + w - 4 - fbtn - tw : al === "c" ? x + (w - fbtn - tw) / 2 : x + 4;
            g.fillText(txt, tx, ty);
          } else if (typeof val === "number") {
            const hashes = "#".repeat(Math.max(1, Math.floor(avail / measure("#", bold))));
            g.fillText(hashes, x + 4, ty);
          } else {
            // text runs on over empty cells to the right, like a spreadsheet; otherwise it is cut at the edge
            let room = avail;
            if (al === "l" && !fbtn) for (let k = c + 1; k <= c1 + 3 && room < tw; k++) { const nv = row ? row[k] : undefined; if (nv !== undefined && nv !== null && nv !== "") break; if (fl && r === 0) break; room += colW(k); }
            g.save(); g.beginPath(); g.rect(x + 1, y, room + 6, RH - 1); g.clip();
            g.fillText(txt, al === "r" && room === avail ? x + w - 4 - fbtn - tw : x + 4, ty);
            g.restore();
          }
          if (isFilterHead) {
            const on = sh.filter.cols.has(c) && sh.filter.cols.get(c).size > 0;
            const bx = x + w - 18, by = y + (RH - 16) / 2;
            g.fillStyle = on ? C.accent : C.head; g.fillRect(bx, by, 15, 16);
            g.strokeStyle = on ? C.accent : C.gridStrong; g.lineWidth = 1; g.strokeRect(bx + 0.5, by + 0.5, 14, 15);
            g.fillStyle = on ? C.cell : C.text2;
            g.beginPath(); g.moveTo(bx + 4, by + 6); g.lineTo(bx + 11, by + 6); g.lineTo(bx + 7.5, by + 10.5); g.closePath(); g.fill();
          }
        }
      }
      // vertical grid lines
      const yTop = rowY(iA, v.st), yBot = rowY(iB, v.st) + RH;
      g.fillStyle = C.grid;
      for (let c = c0; c <= c1; c++) g.fillRect(RW + cx[c + 1] - v.sl - 1, yTop, 1, yBot - yTop);
    }
    function rangeBox(v, r0, r1, c0, c1) {
      const i0 = rowToDisp(r0), i1 = rowToDisp(r1);
      const a = i0 < 0 ? nearestShown(r0, 1) : i0, b = i1 < 0 ? nearestShown(r1, -1) : i1;
      const x = RW + cx[Math.min(c0, gridCols - 1)] - v.sl, x2 = RW + cx[Math.min(c1 + 1, gridCols)] - v.sl;
      let y = rowY(a, v.st), y2 = rowY(b, v.st) + RH;
      return { x, y, w: x2 - x, h: y2 - y };
    }
    function nearestShown(r, dir) { const sh = S.cur; if (!sh.view) return r; let i = rowToDisp(r); let rr = r; while (i < 0 && rr >= 0 && rr < MAXR) { rr += dir; i = rowToDisp(rr); } return Math.max(0, i); }
    function drawSelection(v, sel, f) {
      const W = cw, H = ch;
      const bodyTop = HH + f * RH;
      const clipTo = (top) => { g.save(); g.beginPath(); g.rect(RW, top, W - RW, H - top); g.clip(); };
      // copy marquee
      if (S.clip && S.clip.sheetId === S.cur.id && S.clip.live) {
        const q = S.clip;
        clipTo(HH);
        const b = rangeBox(v, q.r0, q.r0 + q.nr - 1, q.c0, q.c0 + q.nc - 1);
        g.setLineDash([5, 3]); g.strokeStyle = C.accent; g.lineWidth = 1.5; g.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2); g.setLineDash([]);
        g.restore();
      }
      const draws = (top, rowsFn) => {
        clipTo(top);
        const b = rangeBox(v, sel.r0, sel.r1, sel.c0, sel.c1);
        if (rowsFn(b)) {
          g.strokeStyle = C.accent; g.lineWidth = 2; g.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
          const a = rangeBox(v, S.ar, S.ar, S.ac, S.ac);
          if (sel.r0 !== sel.r1 || sel.c0 !== sel.c1) { g.strokeStyle = C.accent; g.lineWidth = 1; g.strokeRect(a.x + 2.5, a.y + 2.5, a.w - 5, a.h - 5); }
          if (!TOUCH && !S.editing) { g.fillStyle = C.accent; g.fillRect(b.x + b.w - 4, b.y + b.h - 4, 7, 7); g.fillStyle = C.cell; g.fillRect(b.x + b.w - 5, b.y + b.h - 5, 1, 9); g.fillRect(b.x + b.w - 5, b.y + b.h - 5, 9, 1); }
          if (S.fillDrag) { const d = S.fillDrag.target; const fb = rangeBox(v, d.r0, d.r1, d.c0, d.c1); g.setLineDash([4, 3]); g.strokeStyle = C.text2; g.lineWidth = 1; g.strokeRect(fb.x + 0.5, fb.y + 0.5, fb.w - 1, fb.h - 1); g.setLineDash([]); }
        }
        g.restore();
      };
      draws(bodyTop, () => true);
      if (f && sel.r0 === 0) draws(HH, () => true);
    }
    function drawHeaders(v, c0, c1, iA, iB, sel, f) {
      const W = cw, H = ch;
      const full = (sel.r0 === 0 && sel.r1 >= MAXR - 1), fullC = (sel.c0 === 0 && sel.c1 >= MAXC - 1);
      g.font = `500 12px ${FONT}`;
      g.textBaseline = "middle";
      // column letters
      g.fillStyle = C.head; g.fillRect(RW, 0, W - RW, HH);
      for (let c = c0; c <= c1; c++) {
        const x = RW + cx[c] - v.sl, w = colW(c);
        const on = c >= sel.c0 && c <= sel.c1;
        if (on) { g.fillStyle = full ? C.accent : C.accentSurf; g.fillRect(x, 0, w, HH); }
        g.fillStyle = on ? (full ? C.cell : C.accentText) : C.text2;
        const t = colName(c);
        g.fillText(t, x + (w - measure(t)) / 2, HH / 2 + 0.5);
        g.fillStyle = C.grid; g.fillRect(x + w - 1, 0, 1, HH);
      }
      g.fillStyle = C.gridStrong; g.fillRect(RW, HH - 1, W - RW, 1);
      // row numbers
      g.save(); g.beginPath(); g.rect(0, HH + f * RH, RW, H); g.clip();
      g.fillStyle = C.head; g.fillRect(0, HH, RW, H - HH);
      const rowNum = (i) => {
        const r = dispToRow(i), y = rowY(i, v.st);
        const on = r >= sel.r0 && r <= sel.r1;
        if (on) { g.fillStyle = fullC ? C.accent : C.accentSurf; g.fillRect(0, y, RW, RH); }
        g.fillStyle = on ? (fullC ? C.cell : C.accentText) : S.cur.view && r < S.cur.vBase ? C.accentText : C.text2;
        const t = String(r + 1);
        g.fillText(t, RW - 8 - measure(t), y + RH / 2 + 0.5);
        g.fillStyle = C.grid; g.fillRect(0, y + RH - 1, RW, 1);
      };
      for (let i = iA; i <= iB; i++) rowNum(i);
      g.restore();
      if (f) { g.fillStyle = C.head; g.fillRect(0, HH, RW, RH); rowNum(0); g.fillStyle = C.gridStrong; g.fillRect(0, HH + RH - 1, RW, 2); }
      g.fillStyle = C.gridStrong; g.fillRect(RW - 1, 0, 1, H);
      // corner
      g.fillStyle = C.head; g.fillRect(0, 0, RW - 1, HH - 1);
      g.fillStyle = C.text3;
      g.beginPath(); g.moveTo(RW - 6, HH - 6); g.lineTo(RW - 6, HH - 14); g.lineTo(RW - 14, HH - 6); g.closePath(); g.fill();
    }
    function placeHandle(v, sel) {
      if (!TOUCH || S.editing || !S.cur) { ui.handle.hidden = true; return; }
      const b = rangeBox(v, sel.r0, sel.r1, sel.c0, sel.c1);
      const x = b.x + b.w, y = b.y + b.h;
      const visible = x > RW && y > HH && x < cw + 4 && y < ch + 4;
      ui.handle.hidden = !visible;
      if (visible) ui.handle.style.transform = `translate(${Math.round(x - 14)}px, ${Math.round(y - 14)}px)`;
    }

    /* ------------------------------------------------ selection */
    function setSel(ar, ac, er, ec, o) {
      const opt = o || {};
      ar = clamp(ar, 0, MAXR - 1); ac = clamp(ac, 0, MAXC - 1);
      er = er === undefined ? ar : clamp(er, 0, MAXR - 1); ec = ec === undefined ? ac : clamp(ec, 0, MAXC - 1);
      S.ar = ar; S.ac = ac; S.er = er; S.ec = ec;
      if (Math.max(ar, er) + 50 > gridRows || Math.max(ac, ec) + 4 > gridCols) sheetDims();
      if (opt.scroll !== false) scrollIntoView(opt.scrollTo ? opt.scrollTo[0] : er, opt.scrollTo ? opt.scrollTo[1] : ec);
      refreshCellUi();
      redraw();
    }
    function refreshCellUi() {
      const sh = S.cur;
      if (!sh) return;
      const sel = selRange();
      if (document.activeElement !== ui.nameBox) ui.nameBox.value = sel.r0 === sel.r1 && sel.c0 === sel.c1 ? a1(S.ar, S.ac) : rangeName(sel);
      if (!S.editing) {
        const F = sh.fx.get(key(S.ar, S.ac));
        const st = sh.styleAt(S.ar, S.ac);
        ui.fbar.value = F ? F.src : rawText(sh.get(S.ar, S.ac), st);
      }
      const st = sh.styleAt(S.ar, S.ac) || {};
      ui.bBold.setAttribute("aria-pressed", st.b ? "true" : "false");
      for (const a of ["l", "c", "r"]) ui.bAl[a].setAttribute("aria-pressed", st.al === a ? "true" : "false");
      ui.fmtSel.value = st.fmt || "gen";
      ui.bFilter.setAttribute("aria-pressed", sh.filter ? "true" : "false");
      ui.bFreeze.setAttribute("aria-pressed", sh.freeze ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=filter]")) b.setAttribute("aria-pressed", sh.filter ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=freeze]")) b.setAttribute("aria-pressed", sh.freeze ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=bold]")) b.setAttribute("aria-pressed", st.b ? "true" : "false");
      ui.live.textContent = `${a1(S.ar, S.ac)}: ${fmtValue(sh.get(S.ar, S.ac), st.fmt) || "empty"}`;
      scheduleStat();
    }
    const rangeName = (s) => {
      if (s.r0 === 0 && s.r1 >= MAXR - 1) return `${colName(s.c0)}:${colName(s.c1)}`;
      if (s.c0 === 0 && s.c1 >= MAXC - 1) return `${s.r0 + 1}:${s.r1 + 1}`;
      return `${a1(s.r0, s.c0)}:${a1(s.r1, s.c1)}`;
    };
    /** The text a cell shows in the formula bar: dates and percents as typed, numbers in full. */
    function rawText(v, st) {
      if (v === null || v === undefined) return "";
      if (typeof v === "number") {
        const f = st && st.fmt;
        if (f === "date" || f === "datetime") return fmtValue(v, f);
        if (f === "pct") return `${fmtGeneral(Number((v * 100).toPrecision(15)))}%`;
        return fmtGeneral(v);
      }
      if (typeof v === "string") { const p = parseInput(v); return p.v === v && !p.f ? v : `'${v}`; }
      return fmtValue(v, null);
    }
    let statT = 0;
    function scheduleStat() { clearTimeout(statT); statT = setTimeout(updateStat, 60); }
    function updateStat() {
      const sh = S.cur;
      if (!sh) { ui.stat.textContent = ""; return; }
      const s = targetRange();
      if (s.r0 === s.r1 && s.c0 === s.c1) { ui.stat.textContent = ""; return; }
      let n = 0, cnt = 0, sum = 0;
      const area = (s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1);
      if (area > 3e6) { ui.stat.textContent = ""; return; }
      for (let r = s.r0; r <= s.r1; r++) {
        if (!isShown(r)) continue;
        const row = sh.rows[r];
        if (!row) continue;
        for (let c = s.c0; c <= Math.min(s.c1, row.length - 1); c++) { const v = row[c]; if (v === undefined || v === null || v === "") continue; cnt++; if (typeof v === "number") { n++; sum += v; } }
      }
      const f = (x) => fmtGeneral(Number(x.toPrecision(12)));
      ui.stat.textContent = n ? `Sum ${f(sum)} · Average ${f(sum / n)} · Count ${cnt.toLocaleString("en-US")}` : cnt ? `Count ${cnt.toLocaleString("en-US")}` : "";
    }
    /** The selection, cut to the cells in use when whole rows or columns are selected. */
    function targetRange() {
      const s = selRange();
      const u = S.cur.used();
      if (s.r1 - s.r0 > 100000 || s.r1 >= MAXR - 1) s.r1 = Math.max(s.r0, Math.min(s.r1, u.rows - 1));
      if (s.c1 - s.c0 > 2000 || s.c1 >= MAXC - 1) s.c1 = Math.max(s.c0, Math.min(s.c1, u.cols - 1));
      return s;
    }
    function moveBy(dr, dc, extend) {
      const sh = S.cur;
      let r = extend ? S.er : S.ar, c = extend ? S.ec : S.ac;
      if (dr) {
        let i = rowToDisp(r);
        if (i < 0) i = nearestShown(r, 1);
        i = clamp(i + dr, 0, dispCount() - 1);
        r = dispToRow(i);
      }
      c = clamp(c + dc, 0, MAXC - 1);
      if (extend) setSel(S.ar, S.ac, r, c);
      else setSel(r, c);
      void sh;
    }
    const filled = (r, c) => { const v = S.cur.get(r, c); return v !== null && v !== ""; };
    /** Ctrl+arrow: to the edge of the block of filled cells, or the next filled cell. */
    function jump(dr, dc, extend) {
      let r = extend ? S.er : S.ar, c = extend ? S.ec : S.ac;
      const u = S.cur.used();
      const lastR = dr > 0 ? Math.max(u.rows, gridRows) - 1 : 0, lastC = dc > 0 ? Math.max(u.cols, gridCols) - 1 : 0;
      const step = () => {
        if (dr) { let i = rowToDisp(r) + dr; if (i < 0 || i >= dispCount()) return false; r = dispToRow(i); }
        else { const nc = c + dc; if (nc < 0 || nc >= MAXC) return false; c = nc; }
        return true;
      };
      const here = filled(r, c);
      const peek = () => { const sr = r, sc = c; const ok = step(); const f = ok && filled(r, c); r = sr; c = sc; return f; };
      if (here && peek()) { while (peek()) step(); }
      else { let guard = 0; while (step() && !filled(r, c) && guard++ < MAXR) { if (dr > 0 && r >= u.rows) { r = lastR; break; } if (dc > 0 && c >= u.cols) { c = lastC; break; } } }
      if (extend) setSel(S.ar, S.ac, r, c); else setSel(r, c);
    }

    /* ------------------------------------------------ undo / redo */
    const hist = { list: [], i: -1, cells: 0 };
    function pushHist(entry) {
      hist.list.length = hist.i + 1;
      entry.sheetId = entry.sheetId || (S.cur && S.cur.id);
      hist.list.push(entry);
      hist.cells += entry.size || 1;
      while (hist.list.length > 200 || (hist.cells > 4_000_000 && hist.list.length > 1)) { const x = hist.list.shift(); hist.cells -= x.size || 1; }
      hist.i = hist.list.length - 1;
      refreshHist();
    }
    function refreshHist() {
      ui.undo.disabled = hist.i < 0;
      ui.redo.disabled = hist.i >= hist.list.length - 1;
      ui.undo.title = hist.i >= 0 ? `Undo ${hist.list[hist.i].label.toLowerCase()} (${MOD}Z)` : `Undo (${MOD}Z)`;
      ui.redo.title = hist.i < hist.list.length - 1 ? `Redo ${hist.list[hist.i + 1].label.toLowerCase()} (${MOD === "⌘" ? "⇧⌘Z" : "Ctrl+Y"})` : `Redo (${MOD === "⌘" ? "⇧⌘Z" : "Ctrl+Y"})`;
    }
    function undo() {
      if (S.editing) cancelEdit();
      if (hist.i < 0) return;
      const e = hist.list[hist.i--];
      const sh = book.sheetById(e.sheetId);
      if (sh && sh !== S.cur) switchSheet(sh, true);
      e.undo();
      if (e.sel && S.cur && S.cur.id === e.sheetId) setSel(...e.sel);
      afterChange();
      refreshHist();
      ui.live.textContent = `Undid ${e.label.toLowerCase()}`;
    }
    function redo() {
      if (S.editing) cancelEdit();
      if (hist.i >= hist.list.length - 1) return;
      const e = hist.list[++hist.i];
      const sh = book.sheetById(e.sheetId);
      if (sh && sh !== S.cur) switchSheet(sh, true);
      e.redo();
      if (e.selAfter && S.cur && S.cur.id === e.sheetId) setSel(...e.selAfter);
      afterChange();
      refreshHist();
      ui.live.textContent = `Redid ${e.label.toLowerCase()}`;
    }
    function afterChange() {
      if (!S.cur) return;
      if (S.cur.filter && S.refilter) { applyFilter(S.cur); S.refilter = false; }
      sheetDims();
      refreshTop();
      refreshCellUi();
      if (S.find) refreshFind(true);
      redraw();
    }

    /* ------------------------------------------------ cell edits (values, formulas, styles) as one undo step */
    const snap = (sh, r, c) => { const k = key(r, c); const F = sh.fx.get(k); return { v: F ? null : sh.get(r, c), f: F ? F.src : null, s: sh.st.get(k) || null }; };
    function applyCells(sh, items, which) {
      const changed = [], newF = [];
      for (const it of items) {
        const x = it[which];
        const k = key(it.r, it.c);
        if ("s" in x) { if (x.s) sh.st.set(k, x.s); else sh.st.delete(k); sh._used = null; }
        if ("v" in x || "f" in x) {
          if (x.f) { const F = book.setFormula(sh, it.r, it.c, x.f); newF.push(F); }
          else { if (sh.fx.has(k)) book.setFormula(sh, it.r, it.c, null); sh.put(it.r, it.c, x.v === undefined ? null : x.v); changed.push({ sh, r: it.r, c: it.c }); }
        }
        markRow(sh, it.r);
      }
      if (changed.length || newF.length) book.recalc(changed, newF);
      markDirty(sh, "cells");
    }
    /** items: [{ r, c, a: { v?, f?, s? } }]. */
    function editCells(sh, items, label, o) {
      if (!items.length) return;
      for (const it of items) { const b = snap(sh, it.r, it.c); it.b = {}; if ("v" in it.a || "f" in it.a) { it.b.v = b.v; it.b.f = b.f; } if ("s" in it.a) it.b.s = b.s; }
      applyCells(sh, items, "a");
      const before = (o && o.selBefore) || [S.ar, S.ac, S.er, S.ec];
      pushHist({
        label, size: items.length, sheetId: sh.id, sel: before, selAfter: o && o.selAfter,
        undo: () => applyCells(sh, items, "b"), redo: () => applyCells(sh, items, "a"),
      });
      afterChange();
    }
    /** What typing `text` into a cell stores. */
    function inputToCell(sh, r, c, text) {
      const p = parseInput(text);
      const a = {};
      if (p.f) {
        a.f = normalizeFormula(p.f);
        a.v = null;
      } else {
        a.v = p.v;
        a.f = null;
        const st = sh.styleAt(r, c);
        if (p.fmt && !(st && st.fmt)) a.s = style({ ...(st || {}), fmt: p.fmt });
        if (p.text && st && st.fmt) a.s = style({ ...st, fmt: "" });
      }
      return a;
    }
    function normalizeFormula(src) {
      try {
        const toks = tokenize(src.slice(1));
        return "=" + toks.map((t) => (t.t === "fn" ? t.v : t.t === "ref" ? refText(t) : t.t === "bool" ? t.s.toUpperCase() : t.s)).join("");
      } catch { return src; }
    }

    /* ------------------------------------------------ in-cell editing */
    function startEdit(mode, initial, viaBar) {
      const sh = S.cur;
      if (!sh || S.editing) return;
      if (!isShown(S.ar)) return;
      const F = sh.fx.get(key(S.ar, S.ac));
      const orig = F ? F.src : rawText(sh.get(S.ar, S.ac), sh.styleAt(S.ar, S.ac));
      S.editing = { r: S.ar, c: S.ac, sh, mode, orig, via: viaBar ? "bar" : "cell" };
      const text = initial !== undefined ? initial : orig;
      ui.cellIn.value = text;
      ui.fbar.value = text;
      ui.cellIn.hidden = false;
      const st = sh.styleAt(S.ar, S.ac);
      ui.cellIn.style.fontWeight = st && st.b ? "600" : "";
      ui.cellIn.style.textAlign = st && st.al ? { l: "left", c: "center", r: "right" }[st.al] : "left";
      placeEditor();
      root.classList.add("is-editing");
      const target = viaBar ? ui.fbar : ui.cellIn;
      target.focus({ preventScroll: true });
      const end = target.value.length;
      try { target.setSelectionRange(end, end); } catch { /* ignore */ }
      redraw();
    }
    function placeEditor() {
      const E = S.editing;
      if (!E || E.sh !== S.cur) return;
      const b = cellRect(E.r, E.c);
      const maxW = Math.max(b.w, Math.min(cw - Math.max(RW, b.x) - 4, 520));
      ui.cellIn.style.left = `${Math.max(RW, b.x)}px`;
      ui.cellIn.style.top = `${Math.max(HH, b.y)}px`;
      ui.cellIn.style.minWidth = `${b.w + 1}px`;
      ui.cellIn.style.maxWidth = `${maxW}px`;
      ui.cellIn.style.minHeight = `${RH + 1}px`;
      autoGrow();
    }
    function autoGrow() {
      const t = ui.cellIn;
      g.font = `13px ${FONT}`;
      const lines = t.value.split("\n");
      const w = Math.max(...lines.map((l) => g.measureText(l).width)) + 18;
      t.style.width = `${Math.ceil(w)}px`;
      t.style.height = `${Math.max(RH + 1, lines.length * 18 + 8)}px`;
    }
    function commitEdit(dr, dc) {
      const E = S.editing;
      if (!E) return;
      const text = (E.via === "bar" ? ui.fbar : ui.cellIn).value;
      S.editing = null;
      S.pointing = null;
      ui.cellIn.hidden = true;
      root.classList.remove("is-editing");
      if (S.cur !== E.sh && book.sheets.includes(E.sh)) { switchSheet(E.sh, true); setSel(E.r, E.c); }
      if (text !== E.orig) {
        const a = inputToCell(E.sh, E.r, E.c, text);
        if (E.all) {
          // Ctrl+Enter: the same entry in every selected cell (formulas move like a copy)
          const s = targetRange();
          const items = [];
          for (let r = s.r0; r <= s.r1; r++) { if (!isShown(r)) continue; for (let c = s.c0; c <= s.c1; c++) items.push({ r, c, a: a.f ? { f: shiftFormula(a.f, r - E.r, c - E.c), v: null } : { ...a } }); }
          editCells(E.sh, items, "Fill entry");
        } else editCells(E.sh, [{ r: E.r, c: E.c, a }], "Edit cell", { selBefore: [E.r, E.c, E.r, E.c] });
        const F = E.sh.fx.get(key(E.r, E.c));
        if (F && F.perr) toast(`That formula has a mistake: ${F.perr}`, "warn");
        else if (F && F.unknown) toast(`${F.unknown} is not a function this editor knows, so the cell shows #NAME?.`, "warn");
      }
      if (dr || dc) moveBy(dr, dc, false); else { refreshCellUi(); redraw(); }
      focusGrid();
    }
    function cancelEdit() {
      if (!S.editing) return;
      const E = S.editing;
      S.editing = null;
      if (S.cur !== E.sh && book.sheets.includes(E.sh)) { switchSheet(E.sh, true); setSel(E.r, E.c); }
      S.pointing = null;
      ui.cellIn.hidden = true;
      root.classList.remove("is-editing");
      refreshCellUi();
      redraw();
      focusGrid();
    }
    function focusGrid() { if (!disposed && S.cur) ui.sink.focus({ preventScroll: true }); }
    /** While a formula is typed, a click on the grid puts that cell's reference into it. */
    function canPoint() {
      const E = S.editing;
      if (!E) return false;
      const t = E.via === "bar" ? ui.fbar : ui.cellIn;
      if (!t.value.startsWith("=")) return false;
      const pos = t.selectionStart;
      if (S.pointing && pos === S.pointing.end) return true;
      const before = t.value.slice(0, pos).replace(/\s+$/, "");
      return /[=(,;+\-*/^&<>:]$/.test(before);
    }
    function pointAt(r0, c0, r1, c1) {
      const E = S.editing;
      const t = E.via === "bar" ? ui.fbar : ui.cellIn;
      let ref = r0 === r1 && c0 === c1 ? a1(r0, c0) : `${a1(Math.min(r0, r1), Math.min(c0, c1))}:${a1(Math.max(r0, r1), Math.max(c0, c1))}`;
      if (S.cur !== E.sh) ref = `${quoteSheet(S.cur.name)}!${ref}`;
      const start = S.pointing ? S.pointing.start : t.selectionStart;
      const end = S.pointing ? S.pointing.end : t.selectionEnd;
      t.value = t.value.slice(0, start) + ref + t.value.slice(end);
      S.pointing = { start, end: start + ref.length, r0, c0 };
      t.setSelectionRange(S.pointing.end, S.pointing.end);
      (t === ui.fbar ? ui.cellIn : ui.fbar).value = t.value;
      if (t === ui.cellIn) autoGrow();
      redraw();
    }

    /* ------------------------------------------------ clipboard */
    function clipCells(cut) {
      const sh = S.cur;
      const s = targetRange();
      const rows = [];
      for (let r = s.r0; r <= s.r1; r++) if (isShown(r)) rows.push(r);
      const nc = s.c1 - s.c0 + 1;
      if (rows.length * nc > 2_000_000) { toast("That is too much to copy at once. Select fewer than 2 million cells.", "warn"); return null; }
      const cells = [], tsv = [], html = ["<table>"];
      const esc = (t) => t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
      for (const r of rows) {
        const line = [], cr = [];
        html.push("<tr>");
        for (let c = s.c0; c <= s.c1; c++) {
          const sn = snap(sh, r, c);
          cr.push(sn);
          const st = sn.s;
          let t = fmtValue(sh.get(r, c), st && st.fmt);
          const hcell = esc(t).replace(/\n/g, "<br>");
          html.push(`<td${st && st.al ? ` style="text-align:${{ l: "left", c: "center", r: "right" }[st.al]}"` : ""}>${st && st.b ? `<b>${hcell}</b>` : hcell}</td>`);
          if (/[\t\n\r"]/.test(t)) t = `"${t.replace(/"/g, '""')}"`;
          line.push(t);
        }
        html.push("</tr>");
        cells.push(cr);
        tsv.push(line.join("\t"));
      }
      html.push("</table>");
      const text = tsv.join("\n");
      S.clip = { sheetId: sh.id, r0: s.r0, c0: s.c0, nr: s.r1 - s.r0 + 1, nc, rows, cells, tsv: text, cut, live: true };
      redraw();
      return { text, html: `<meta charset="utf-8">${html.join("")}` };
    }
    const normEol = (t) => String(t || "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
    function parseTsv(text) {
      const t = String(text).replace(/\r\n?/g, "\n").replace(/\n$/, "");
      const rows = [];
      let row = [], i = 0;
      while (i <= t.length) {
        if (t[i] === '"') {
          let j = i + 1, val = "";
          for (;;) {
            const q = t.indexOf('"', j);
            if (q < 0) { val += t.slice(j); j = t.length; break; }
            if (t[q + 1] === '"') { val += t.slice(j, q + 1); j = q + 2; continue; }
            val += t.slice(j, q); j = q + 1; break;
          }
          let e = j; while (e < t.length && t[e] !== "\t" && t[e] !== "\n") e++;
          val += t.slice(j, e);
          row.push(val); i = e;
        } else {
          let e = i; while (e < t.length && t[e] !== "\t" && t[e] !== "\n") e++;
          row.push(t.slice(i, e)); i = e;
        }
        if (i >= t.length) { rows.push(row); break; }
        if (t[i] === "\t") { i++; if (i >= t.length) { row.push(""); rows.push(row); break; } continue; }
        rows.push(row); row = []; i++;
      }
      return rows;
    }
    function parseHtmlTable(html) {
      let doc;
      try { doc = new DOMParser().parseFromString(html, "text/html"); } catch { return null; }
      const table = doc.querySelector("table");
      if (!table) return null;
      const rows = [];
      for (const tr of table.querySelectorAll("tr")) {
        const row = [];
        for (const td of tr.querySelectorAll("td, th")) {
          for (const br of td.querySelectorAll("br")) br.replaceWith("\n");
          row.push((td.textContent || "").replace(/ /g, " ").replace(/^\s+|\s+$/g, ""));
          const span = Math.min(50, parseInt(td.getAttribute("colspan") || "1", 10) || 1);
          for (let k = 1; k < span; k++) row.push("");
        }
        rows.push(row);
      }
      return rows.length ? rows : null;
    }
    function pasteData(text, html) {
      const sh = S.cur;
      if (!sh) return;
      const clip = S.clip;
      if (clip && normEol(text) === normEol(clip.tsv)) return pasteInternal(clip);
      const m = (html && /<table/i.test(html) && parseHtmlTable(html)) || (text ? parseTsv(text) : null);
      if (!m || !m.length) return;
      const nr = m.length, nc = Math.max(...m.map((r) => r.length));
      if (nr * nc > 2_000_000) { toast("That is too much to paste at once (more than 2 million cells).", "warn"); return; }
      const s = selRange();
      const tile = (s.r1 - s.r0 + 1) % nr === 0 && (s.c1 - s.c0 + 1) % nc === 0 && (s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1) <= 1e6 ? [(s.r1 - s.r0 + 1) / nr, (s.c1 - s.c0 + 1) / nc] : [1, 1];
      const items = [];
      let cut = false;
      for (let tr = 0; tr < tile[0]; tr++) for (let tc = 0; tc < tile[1]; tc++)
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
          const r = s.r0 + tr * nr + i, c = s.c0 + tc * nc + j;
          if (r >= MAXR || c >= MAXC) { cut = true; continue; }
          const t = m[i][j] === undefined ? "" : m[i][j];
          items.push({ r, c, a: inputToCell(sh, r, c, t) });
        }
      editCells(sh, items, "Paste");
      setSel(s.r0, s.c0, Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1), { scroll: false });
      if (cut) toast("Part of the paste fell outside the sheet and was left out.", "warn");
    }
    function pasteInternal(clip) {
      const sh = S.cur;
      const src = book.sheetById(clip.sheetId);
      const s = selRange();
      const nr = clip.rows.length, nc = clip.nc;
      const tile = !clip.cut && (s.r1 - s.r0 + 1) % nr === 0 && (s.c1 - s.c0 + 1) % nc === 0 && (s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1) <= 1e6 ? [(s.r1 - s.r0 + 1) / nr, (s.c1 - s.c0 + 1) / nc] : [1, 1];
      const items = [];
      const dest = new Set();
      // A cut block moved on its own sheet takes its references along: formulas anywhere that point into it follow it,
      // like Excel. (Rows hidden by a filter make the block uneven; then references stay put.)
      const dr = s.r0 - clip.r0, dc = s.c0 - clip.c0;
      const even = clip.rows.every((r, i) => r === clip.r0 + i);
      const follow = clip.cut && src === sh && even && (dr || dc);
      const R0 = { r0: clip.r0, r1: clip.r0 + nr - 1, c0: clip.c0, c1: clip.c0 + nc - 1 };
      const moveRef = (home) => (t) => {
        if (t.cols) return undefined;
        const target = t.sheet === null ? home : book.sheetByName(t.sheet);
        if (target !== src) return undefined;
        const inside = (p) => p.r >= R0.r0 && p.r <= R0.r1 && p.c >= R0.c0 && p.c <= R0.c1;
        if (!inside(t.a) || (t.b && !inside(t.b))) return undefined;
        const mv = (p) => ({ ...p, r: p.r + dr, c: p.c + dc });
        const a = mv(t.a), b = t.b ? mv(t.b) : null;
        for (const p of [a, b]) if (p && (p.r >= MAXR || p.c >= MAXC)) return "#REF!";
        return { ...t, a, b };
      };
      for (let tr = 0; tr < tile[0]; tr++) for (let tc = 0; tc < tile[1]; tc++)
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
          const r = s.r0 + tr * nr + i, c = s.c0 + tc * nc + j;
          if (r >= MAXR || c >= MAXC) continue;
          const x = clip.cells[i][j];
          // A copied formula moves with the paste; a cut formula keeps its references (it was moved, not copied).
          const f = x.f ? (clip.cut ? (follow ? mapRefs(x.f, moveRef(sh)) : x.f) : shiftFormula(x.f, r - clip.rows[i], c - (clip.c0 + j))) : null;
          items.push({ r, c, a: f ? { f, v: null, s: x.s } : { v: x.v, f: null, s: x.s } });
          dest.add(key(r, c));
        }
      if (clip.cut && src === sh) {
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { const r = clip.rows[i], c = clip.c0 + j; if (!dest.has(key(r, c))) items.push({ r, c, a: { v: null, f: null, s: null } }); }
      }
      if (clip.cut && src && src !== sh) {
        // moving between sheets: clear the source as a separate step of the same undo entry
        const srcItems = [];
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) srcItems.push({ r: clip.rows[i], c: clip.c0 + j, a: { v: null, f: null, s: null } });
        for (const it of srcItems) { const b = snap(src, it.r, it.c); it.b = b; }
        for (const it of items) { const b = snap(sh, it.r, it.c); it.b = b; }
        applyCells(src, srcItems, "a");
        applyCells(sh, items, "a");
        pushHist({ label: "Move cells", size: items.length * 2, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => { applyCells(sh, items, "b"); applyCells(src, srcItems, "b"); }, redo: () => { applyCells(src, srcItems, "a"); applyCells(sh, items, "a"); } });
        afterChange();
      } else if (follow) {
        // formulas outside the block that point into it (the moved ones are rewritten in items)
        const rw = [];
        for (const F of book.allF()) {
          if (F.sh === sh && ((F.r >= R0.r0 && F.r <= R0.r1 && F.c >= R0.c0 && F.c <= R0.c1) || dest.has(key(F.r, F.c)))) continue;
          const after = mapRefs(F.src, moveRef(F.sh));
          if (after !== F.src) rw.push({ F, before: F.src, after });
        }
        editCells(sh, items, "Move cells");
        if (rw.length) {
          book.restoreSrc(rw, "after");
          book.recalc(null);
          const e = hist.list[hist.i], u = e.undo, re = e.redo;
          e.undo = () => { book.restoreSrc(rw, "before"); u(); book.recalc(null); };
          e.redo = () => { re(); book.restoreSrc(rw, "after"); book.recalc(null); };
          for (const x of rw) markRow(x.F.sh, x.F.r);
          markDirty(null, "allsheets");
          afterChange();
        }
      } else editCells(sh, items, clip.cut ? "Move cells" : "Paste");
      if (clip.cut) { S.clip = null; }
      setSel(s.r0, s.c0, Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1), { scroll: false });
    }

    /* ------------------------------------------------ fill (Ctrl+D, Ctrl+R, the fill handle) */
    function fillInto(src, dst, label) {
      // src and dst are ranges; dst contains src and extends it along one axis.
      const sh = S.cur;
      const vertical = dst.c0 === src.c0 && dst.c1 === src.c1;
      const items = [];
      const n = vertical ? src.r1 - src.r0 + 1 : src.c1 - src.c0 + 1;
      const lines = vertical ? [src.c0, src.c1] : [src.r0, src.r1];
      for (let L = lines[0]; L <= lines[1]; L++) {
        const at = (k) => (vertical ? [src.r0 + k, L] : [L, src.c0 + k]);
        const cells = [];
        for (let k = 0; k < n; k++) { const [r, c] = at(k); cells.push({ r, c, s: snap(sh, r, c) }); }
        // A run of plain numbers (2 or more) continues as a series; anything else repeats.
        let step = null;
        if (n >= 2 && cells.every((x) => !x.s.f && typeof x.s.v === "number")) {
          const d = cells[1].s.v - cells[0].s.v;
          if (cells.every((x, i) => i === 0 || Math.abs(x.s.v - cells[i - 1].s.v - d) < 1e-9 * Math.max(1, Math.abs(d)))) step = d;
        }
        const lo = vertical ? dst.r0 - src.r0 : dst.c0 - src.c0, hi = vertical ? dst.r1 - src.r0 : dst.c1 - src.c0;
        for (let k = lo; k <= hi; k++) {
          if (k >= 0 && k < n) continue;
          const [r, c] = at(k);
          if (vertical && !isShown(r)) continue;
          const from = cells[((k % n) + n) % n];
          const a = { s: from.s.s };
          if (from.s.f) { a.f = shiftFormula(from.s.f, r - from.r, c - from.c); a.v = null; }
          else if (step !== null) { a.v = Number((cells[0].s.v + step * k).toPrecision(15)); a.f = null; }
          else { a.v = from.s.v; a.f = null; }
          items.push({ r, c, a });
        }
      }
      editCells(sh, items, label);
    }
    function fill(dir) {
      const s = targetRange();
      if (dir === "down") {
        if (s.r0 === s.r1) { if (s.r0 === 0) return; fillInto({ ...s, r0: s.r0 - 1, r1: s.r0 - 1 }, { ...s, r0: s.r0 - 1 }, "Fill down"); }
        else fillInto({ ...s, r1: s.r0 }, s, "Fill down");
      } else {
        if (s.c0 === s.c1) { if (s.c0 === 0) return; fillInto({ ...s, c0: s.c0 - 1, c1: s.c0 - 1 }, { ...s, c0: s.c0 - 1 }, "Fill right"); }
        else fillInto({ ...s, c1: s.c0 }, s, "Fill right");
      }
    }

    /* ------------------------------------------------ rows, columns, sort, filter */
    function structural(label, doIt, undoIt, sel) {
      const before = [S.ar, S.ac, S.er, S.ec];
      let state = doIt();
      book.recalc(null);
      markDirty(S.cur, "all");
      const sh = S.cur;
      S.refilter = true;
      pushHist({
        label, size: 1000, sheetId: sh.id, sel: before, selAfter: sel,
        undo: () => { undoIt(state); book.recalc(null); markDirty(sh, "all"); S.refilter = true; },
        redo: () => { state = doIt(); book.recalc(null); markDirty(sh, "all"); S.refilter = true; },
      });
      if (S.clip) S.clip.live = false;
      S._wDirty = true;
      afterChange();
      if (sel) setSel(...sel);
    }
    function insertRows(at, n) {
      const sh = S.cur;
      if (sh.used().rows + n > MAXR) { toast(`A sheet holds at most ${MAXR.toLocaleString("en-US")} rows.`, "warn"); return; }
      structural(n === 1 ? "Insert row" : `Insert ${n} rows`, () => book.insertRows(sh, at, n), (rw) => { book.deleteRows(sh, at, n); book.restoreSrc(rw, "before"); }, [at, S.ac, at + n - 1, S.ac]);
    }
    function deleteRows(at, n) {
      const sh = S.cur;
      structural(n === 1 ? "Delete row" : `Delete ${n} rows`, () => book.deleteRows(sh, at, n), (st) => {
        book.insertRows(sh, at, n);
        st.removed.forEach((row, i) => { if (row) { if (sh.rows.length <= at + i) sh.rows.length = at + i + 1; sh.rows[at + i] = row; } });
        for (const [r, c, src] of st.fxGone) book.setFormula(sh, at + r, c, src);
        for (const [r, c, s] of st.stGone) sh.st.set(key(at + r, c), s);
        book.restoreSrc(st.rw, "before");
        sh._used = null;
      }, [at, S.ac, at, S.ac]);
    }
    function insertCols(at, n) {
      const sh = S.cur;
      if (sh.used().cols + n > MAXC) { toast(`A sheet holds at most ${MAXC.toLocaleString("en-US")} columns.`, "warn"); return; }
      structural(n === 1 ? "Insert column" : `Insert ${n} columns`, () => book.insertCols(sh, at, n), (rw) => { book.deleteCols(sh, at, n); book.restoreSrc(rw, "before"); }, [S.ar, at, S.ar, at + n - 1]);
    }
    function deleteCols(at, n) {
      const sh = S.cur;
      structural(n === 1 ? "Delete column" : `Delete ${n} columns`, () => book.deleteCols(sh, at, n), (st) => {
        book.insertCols(sh, at, n);
        for (const [r, cut] of st.removed) { const row = sh.rows[r] || (sh.rows[r] = []); cut.forEach((v, j) => { if (v !== undefined && v !== null) { if (row.length <= at + j) row.length = at + j + 1; row[at + j] = v; } }); }
        st.widths.forEach((w, j) => { if (w) sh.colW[at + j] = w; });
        for (const [r, c, src] of st.fxGone) book.setFormula(sh, r, at + c, src);
        for (const [r, c, s] of st.stGone) sh.st.set(key(r, at + c), s);
        if (st.filterBefore) sh.filter.cols = st.filterBefore;
        book.restoreSrc(st.rw, "before");
        sh._used = null;
      }, [S.ar, at, S.ar, at]);
    }
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    function sortCmp(a, b) {
      const ea = a === null || a === "", eb = b === null || b === "";
      if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;
      const ra = typeof a === "number" ? 0 : typeof a === "string" ? 1 : typeof a === "boolean" ? 2 : 3;
      const rb = typeof b === "number" ? 0 : typeof b === "string" ? 1 : typeof b === "boolean" ? 2 : 3;
      if (ra !== rb) return ra - rb;
      if (ra === 0) return a - b;
      if (ra === 1) return collator.compare(a, b);
      if (ra === 2) return (a ? 1 : 0) - (b ? 1 : 0);
      return String(a).localeCompare(String(b));
    }
    function guessHeader(sh) {
      if (sh.freeze || sh.filter) return true;
      const u = sh.used();
      if (u.rows < 2) return false;
      let text0 = 0, nonText1 = 0;
      for (let c = 0; c < u.cols; c++) { const a = sh.get(0, c), b = sh.get(1, c); if (typeof a === "string" && a) text0++; if (b !== null && typeof b !== "string") nonText1++; }
      return text0 > 0 && text0 >= Math.ceil(u.cols / 2) && nonText1 > 0;
    }
    function sortBy(col, asc, header) {
      const sh = S.cur;
      const u = sh.used();
      // Sort the selected rows, or else the block of filled rows around the active cell (a blank row ends it),
      // so totals under a blank row stay where they are.
      const s = selRange();
      let a0, b0;
      if (s.r1 > s.r0 && s.r1 < MAXR - 1) { a0 = s.r0; b0 = Math.min(s.r1, u.rows - 1); }
      else {
        const empty = (r) => { const row = sh.rows[r]; if (!row) return true; for (let c = 0; c < row.length; c++) { const v = row[c]; if (v !== undefined && v !== null && v !== "") return false; } return true; };
        a0 = Math.min(S.ar, Math.max(0, u.rows - 1)); b0 = a0;
        if (empty(a0)) { a0 = 0; b0 = u.rows - 1; }
        else { while (a0 > 0 && !empty(a0 - 1)) a0--; while (b0 < u.rows - 1 && !empty(b0 + 1)) b0++; }
      }
      const r0 = a0 + (header ? 1 : 0), r1 = b0;
      if (r1 <= r0) { toast("There is nothing to sort below the header.", "info"); return; }
      if (r0 > 1 || r1 < u.rows - 1) ui.live.textContent = `Sorted rows ${r0 + 1} to ${r1 + 1}.`;
      const idx = [];
      for (let r = r0; r <= r1; r++) idx.push(r);
      const keys = new Map();
      for (const r of idx) keys.set(r, sh.get(r, col));
      idx.sort((x, y) => { const ka = keys.get(x), kb = keys.get(y); const ea = ka === null || ka === "", eb = kb === null || kb === ""; if (ea || eb) return ea && eb ? x - y : ea ? 1 : -1; const k = sortCmp(ka, kb); return (asc ? k : -k) || x - y; });
      const inv = new Array(idx.length);
      idx.forEach((old, i) => { inv[old - r0] = r0 + i; });
      let rw = null;
      structural(`Sort ${asc ? "A to Z" : "Z to A"} by ${colName(col)}`, () => (rw = book.permuteRows(sh, r0, idx)), () => { book.permuteRows(sh, r0, inv); book.restoreSrc(rw, "before"); }, [r0, col, r0, col]);
    }
    function applyFilter(sh) {
      if (!sh.filter || ![...sh.filter.cols.values()].some((s) => s.size)) { sh.view = null; sh.vBase = 0; return; }
      const u = sh.used();
      const out = [0];
      const tests = [...sh.filter.cols].filter(([, s]) => s.size);
      for (let r = 1; r < u.rows; r++) {
        let ok = true;
        for (const [c, hidden] of tests) { const st = sh.styleAt(r, c); const t = fmtValue(sh.get(r, c), st && st.fmt); if (hidden.has(t)) { ok = false; break; } }
        if (ok) out.push(r);
      }
      sh.view = Int32Array.from(out);
      sh.vBase = Math.max(1, u.rows);
      if (!isShown(S.ar) && sh === S.cur) { const r = sh.view.length > 1 ? sh.view[1] : 0; S.ar = S.er = r; }
    }
    function setFilter(sh, next, label) {
      const before = sh.filter ? { cols: new Map([...sh.filter.cols].map(([c, s]) => [c, new Set(s)])) } : null;
      const after = next ? { cols: new Map([...next.cols].map(([c, s]) => [c, new Set(s)])) } : null;
      const put = (f) => { sh.filter = f ? { cols: new Map([...f.cols].map(([c, s]) => [c, new Set(s)])) } : null; applyFilter(sh); markDirty(sh, "meta"); sheetDims(); };
      put(after);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(after) });
      afterChange();
    }

    /* ------------------------------------------------ commands (toolbar, menus, keys) */
    function styleRange(fn, label) {
      const sh = S.cur;
      if (!sh) return;
      const s = targetRange();
      const items = [];
      for (let r = s.r0; r <= s.r1; r++) {
        if (!isShown(r)) continue;
        for (let c = s.c0; c <= s.c1; c++) { const cur = sh.styleAt(r, c); const nx = style(fn(cur || {})); if (nx !== cur) items.push({ r, c, a: { s: nx } }); }
        if (items.length > 3_000_000) break;
      }
      editCells(sh, items, label);
    }
    const cmd = {
      bold() { const on = !(S.cur.styleAt(S.ar, S.ac) || {}).b; styleRange((st) => ({ ...st, b: on ? 1 : 0 }), on ? "Bold" : "Not bold"); },
      align(a) { const cur = (S.cur.styleAt(S.ar, S.ac) || {}).al; const next = cur === a ? "" : a; styleRange((st) => ({ ...st, al: next }), "Align"); },
      format(f) { styleRange((st) => ({ ...st, fmt: f === "gen" ? "" : f }), "Number format"); },
      clear() {
        const sh = S.cur, s = targetRange(), items = [];
        for (let r = s.r0; r <= s.r1; r++) { if (!isShown(r)) continue; const row = sh.rows[r]; for (let c = s.c0; c <= s.c1; c++) if ((row && row[c] !== undefined && row[c] !== null) || sh.fx.has(key(r, c))) items.push({ r, c, a: { v: null, f: null } }); }
        editCells(sh, items, "Clear");
      },
      fill(dir) { if (S.cur) fill(dir); },
      copy(cut) {
        if (!S.cur) return;
        focusGrid();
        S.cutNext = cut;
        let ok = false;
        try { ok = document.execCommand(cut ? "cut" : "copy"); } catch { ok = false; }
        if (!ok) { const d = clipCells(cut); if (d && navigator.clipboard) navigator.clipboard.writeText(d.text).catch(() => {}); }
        S.cutNext = false;
      },
      async pasteFromClipboard() {
        if (!S.cur) return;
        try {
          if (navigator.clipboard && navigator.clipboard.read) {
            const items = await navigator.clipboard.read();
            let text = "", html = "";
            for (const it of items) {
              if (it.types.includes("text/html")) html = await (await it.getType("text/html")).text();
              if (it.types.includes("text/plain")) text = await (await it.getType("text/plain")).text();
            }
            if (text || html) { pasteData(text, html); return; }
          } else if (navigator.clipboard && navigator.clipboard.readText) { const t = await navigator.clipboard.readText(); if (t) { pasteData(t, ""); return; } }
        } catch { /* not allowed: fall back to what this tab copied */ }
        if (S.clip) { pasteInternal(S.clip); return; }
        toast(TOUCH ? "Nothing to paste here yet. Copy cells first." : `Press ${MOD}V to paste.`, "info");
      },
      insertRows(where) { const s = selRange(); const n = Math.min(s.r1 - s.r0 + 1, 10000); insertRows(where === "below" ? s.r1 + 1 : s.r0, s.r1 >= MAXR - 1 ? 1 : n); },
      insertCols(where) { const s = selRange(); const n = Math.min(s.c1 - s.c0 + 1, 1000); insertCols(where === "right" ? s.c1 + 1 : s.c0, s.c1 >= MAXC - 1 ? 1 : n); },
      deleteRows() { const s = selRange(); const u = S.cur.used(); const r1 = Math.min(s.r1, Math.max(s.r0, u.rows - 1)); deleteRows(s.r0, r1 - s.r0 + 1); },
      deleteCols() { const s = selRange(); const u = S.cur.used(); const c1 = Math.min(s.c1, Math.max(s.c0, u.cols - 1)); deleteCols(s.c0, c1 - s.c0 + 1); },
      sortQuick(asc) { if (S.cur) sortBy(S.ac, asc, guessHeader(S.cur)); },
      toggleFilter() {
        const sh = S.cur;
        if (!sh) return;
        if (sh.filter) setFilter(sh, null, "Remove filter");
        else { if (!sh.used().rows) { toast("Type a header row first: row 1 names the columns you filter.", "info"); return; } setFilter(sh, { cols: new Map() }, "Add filter"); toast(TOUCH ? "Tap the arrow in a header cell to filter that column." : "Click the arrow in a header cell to filter that column.", "info"); }
      },
      toggleFreeze() {
        const sh = S.cur; if (!sh) return;
        const put = (v) => { sh.freeze = v; markDirty(sh, "meta"); sheetDims(); redraw(); refreshCellUi(); };
        const was = sh.freeze;
        put(!was);
        pushHist({ label: was ? "Unfreeze row 1" : "Freeze row 1", size: 1, sheetId: sh.id, undo: () => put(was), redo: () => put(!was) });
        refreshCellUi();
      },
      setWidth(c0, c1, w) {
        const sh = S.cur;
        const before = [];
        for (let c = c0; c <= c1; c++) before.push(sh.colW[c]);
        const put = (ws) => { for (let c = c0; c <= c1; c++) { const v = ws === null ? w : ws[c - c0]; if (v) sh.colW[c] = v; else delete sh.colW[c]; } S._wDirty = true; markDirty(sh, "meta"); sheetDims(); redraw(); };
        put(null);
        pushHist({ label: "Column width", size: 1, sheetId: sh.id, undo: () => put(before), redo: () => put(null) });
      },
      autofit(c0, c1) {
        const sh = S.cur;
        const u = sh.used();
        const ws = [];
        for (let c = c0; c <= c1; c++) {
          let w = measure(colName(c)) + 16;
          const lim = Math.min(u.rows, 5000);
          for (let r = 0; r < lim; r++) { const v = sh.get(r, c); if (v === null) continue; const st = sh.styleAt(r, c); const t = fmtValue(v, st && st.fmt).split("\n")[0]; w = Math.max(w, measure(t.slice(0, 200), st && st.b) + 14 + (sh.filter && r === 0 ? 18 : 0)); }
          ws.push(clamp(Math.ceil(w), 32, 600));
        }
        const before = [];
        for (let c = c0; c <= c1; c++) before.push(sh.colW[c]);
        const put = (arr) => { for (let c = c0; c <= c1; c++) { const v = arr[c - c0]; if (v) sh.colW[c] = v; else delete sh.colW[c]; } S._wDirty = true; markDirty(sh, "meta"); sheetDims(); redraw(); };
        put(ws);
        pushHist({ label: "Fit column width", size: 1, sheetId: sh.id, undo: () => put(before), redo: () => put(ws) });
      },
      addSheet() {
        const sh = new Sheet(book.uniqueName(`Sheet${book.sheets.length + 1}`));
        const at = book.sheets.indexOf(S.cur) + 1;
        const put = () => { book.sheets.splice(at, 0, sh); book.reindex(); book.recalc(null); markDirty(sh, "all"); switchSheet(sh); };
        const prev = S.cur;
        put();
        pushHist({ label: "Add sheet", size: 1, sheetId: sh.id, undo: () => { book.sheets.splice(book.sheets.indexOf(sh), 1); book.reindex(); book.recalc(null); markDirty(null, "meta"); switchSheet(prev); }, redo: put });
      },
      renameSheet(sh, name) {
        name = String(name || "").replace(/[[\]:*?/\\]/g, "").trim().slice(0, 31);
        if (!name || name === sh.name) return false;
        const other = book.sheetByName(name);
        if (other && other !== sh) { toast(`There is already a sheet called ${other.name}.`, "warn"); return false; }
        const old = sh.name;
        let rw = book.renameSheet(sh, name);
        book.recalc(null);
        markDirty(null, "allsheets");
        pushHist({ label: "Rename sheet", size: 1, sheetId: sh.id,
          undo: () => { book.renameSheet(sh, old); book.restoreSrc(rw, "before"); book.recalc(null); markDirty(null, "allsheets"); },
          redo: () => { rw = book.renameSheet(sh, name); book.recalc(null); markDirty(null, "allsheets"); } });
        afterChange();
        return true;
      },
      deleteSheet(sh) {
        if (book.sheets.length <= 1) { toast("A workbook keeps at least one sheet.", "info"); return; }
        const doIt = () => { const r = book.removeSheet(sh); book.recalc(null); markDirty(null, "allsheets"); if (S.cur === sh) switchSheet(book.sheets[Math.min(r.index, book.sheets.length - 1)]); else renderTabs(); return r; };
        let st = doIt();
        pushHist({ label: "Delete sheet", size: sh.cellCount(), sheetId: S.cur.id,
          undo: () => { book.sheets.splice(st.index, 0, sh); book.restoreSrc(st.rw, "before"); book.reindex(); book.recalc(null); markDirty(sh, "all"); markDirty(null, "allsheets"); switchSheet(sh); },
          redo: () => { st = doIt(); } });
        afterChange();
      },
      moveSheet(sh, to) {
        const from = book.sheets.indexOf(sh);
        to = clamp(to, 0, book.sheets.length - 1);
        if (from === to) return;
        const put = (a, b) => { book.sheets.splice(a, 1); book.sheets.splice(b, 0, sh); markDirty(null, "meta"); renderTabs(); };
        put(from, to);
        pushHist({ label: "Move sheet", size: 1, sheetId: sh.id, undo: () => put(to, from), redo: () => put(from, to) });
      },
      duplicateSheet(sh) {
        const cp = new Sheet(book.uniqueName(`${sh.name} copy`));
        cp.rows = sh.rows.map((r) => (r ? r.slice() : r));
        cp.st = new Map(sh.st);
        cp.colW = sh.colW.slice();
        cp.freeze = sh.freeze;
        const at = book.sheets.indexOf(sh) + 1;
        const put = () => { book.sheets.splice(at, 0, cp); for (const F of sh.fx.values()) book.setFormula(cp, F.r, F.c, F.src); book.reindex(); book.recalc(null); markDirty(cp, "all"); switchSheet(cp); };
        put();
        pushHist({ label: "Duplicate sheet", size: sh.cellCount(), sheetId: cp.id, undo: () => { book.sheets.splice(book.sheets.indexOf(cp), 1); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(sh); }, redo: () => { cp.fx = new Map(); put(); } });
      },
      selectAll() { setSel(0, 0, MAXR - 1, MAXC - 1, { scroll: false }); },
    };
    function insertItems() {
      const s = selRange();
      const nr = s.r1 >= MAXR - 1 ? 1 : s.r1 - s.r0 + 1, nc = s.c1 >= MAXC - 1 ? 1 : s.c1 - s.c0 + 1;
      return [
        { label: nr > 1 ? `${nr} rows above` : "Row above", run: () => cmd.insertRows("above") },
        { label: nr > 1 ? `${nr} rows below` : "Row below", run: () => cmd.insertRows("below") },
        { label: nc > 1 ? `${nc} columns left` : "Column left", run: () => cmd.insertCols("left") },
        { label: nc > 1 ? `${nc} columns right` : "Column right", run: () => cmd.insertCols("right") },
        { sep: true },
        { label: "Sheet", run: () => cmd.addSheet() },
      ];
    }
    function deleteItems() {
      const s = selRange();
      const rows = s.r0 === s.r1 ? `row ${s.r0 + 1}` : s.r1 >= MAXR - 1 ? "rows" : `rows ${s.r0 + 1}–${s.r1 + 1}`;
      const cols = s.c0 === s.c1 ? `column ${colName(s.c0)}` : s.c1 >= MAXC - 1 ? "columns" : `columns ${colName(s.c0)}–${colName(s.c1)}`;
      return [
        { label: `Delete ${rows}`, run: () => cmd.deleteRows() },
        { label: `Delete ${cols}`, run: () => cmd.deleteCols() },
        { label: "Clear contents", kbd: "Del", run: () => cmd.clear() },
      ];
    }
    function sortItems() {
      return [
        { label: `Sort A to Z by ${colName(S.ac)}`, run: () => cmd.sortQuick(true) },
        { label: `Sort Z to A by ${colName(S.ac)}`, run: () => cmd.sortQuick(false) },
        { label: "Sort with options…", run: () => openSortDialog() },
      ];
    }
    function formatItems() {
      const cur = (S.cur.styleAt(S.ar, S.ac) || {});
      return [
        ...FORMATS.map(([v, l]) => ({ label: l, checked: (cur.fmt || "gen") === v, run: () => cmd.format(v) })),
        { sep: true },
        { label: "Align left", checked: cur.al === "l", run: () => cmd.align("l") },
        { label: "Align center", checked: cur.al === "c", run: () => cmd.align("c") },
        { label: "Align right", checked: cur.al === "r", run: () => cmd.align("r") },
        { sep: true },
        { label: "Column width…", run: () => openWidthDialog() },
      ];
    }
    function cellMenuItems(kind) {
      const items = [
        { label: "Cut", kbd: `${MOD}X`, run: () => cmd.copy(true) },
        { label: "Copy", kbd: `${MOD}C`, run: () => cmd.copy(false) },
        { label: "Paste", kbd: `${MOD}V`, run: () => cmd.pasteFromClipboard() },
        { sep: true },
      ];
      if (kind !== "colhead") items.push(...insertItems().slice(0, 2));
      if (kind !== "rowhead") items.push(...insertItems().slice(2, 4));
      items.push({ sep: true });
      const del = deleteItems();
      if (kind !== "colhead") items.push(del[0]);
      if (kind !== "rowhead") items.push(del[1]);
      items.push(del[2], { sep: true });
      if (kind !== "rowhead") items.push(...sortItems().slice(0, 2));
      items.push({ label: S.cur.filter ? "Remove filter" : "Filter", run: () => cmd.toggleFilter() });
      if (kind === "colhead") { items.push({ sep: true }, { label: "Column width…", run: () => openWidthDialog() }, { label: "Fit to contents", run: () => { const s = selRange(); cmd.autofit(s.c0, Math.min(s.c1, s.c0 + 200)); } }); }
      return items;
    }

    /* ------------------------------------------------ menus and dialogs */
    let menuEl = null;
    function closeMenu() { if (menuEl) { const m = menuEl; menuEl = null; m.remove(); if (m._restore) m._restore(); } }
    function openMenu(items, at) {
      closeMenu();
      const phone = matchMedia("(max-width: 760px)").matches;
      const prevFocus = document.activeElement;
      const m = h("div", { class: `ed-sheet-menu${phone ? " is-sheet" : ""}`, role: "menu" });
      m._restore = () => { if (prevFocus && prevFocus.isConnected && prevFocus.focus) prevFocus.focus({ preventScroll: true }); };
      // Opened by a long press: the finger is still down, and lifting it must not choose the item under it.
      let guard = !!at.held;
      m.addEventListener("pointerdown", () => { guard = false; });
      m.addEventListener("keydown", () => { guard = false; });
      for (const it of items) {
        if (it.sep) { m.append(h("div", { class: "ed-sheet-menu-sep", role: "separator" })); continue; }
        m.append(h("button", { type: "button", class: "ed-sheet-menu-it", role: it.checked !== undefined ? "menuitemcheckbox" : "menuitem", "aria-checked": it.checked !== undefined ? String(!!it.checked) : null, disabled: it.disabled, onClick: () => { if (guard) { guard = false; return; } closeMenu(); it.run(); } },
          h("span", { class: "ed-sheet-menu-chk" }, it.checked ? ico("check", 14) : null), h("span", { class: "ed-sheet-menu-lbl", text: it.label }), it.kbd && !TOUCH ? h("kbd", { text: it.kbd }) : null));
      }
      m.addEventListener("keydown", (e) => {
        const btns = [...m.querySelectorAll("button:not(:disabled)")];
        const i = btns.indexOf(document.activeElement);
        if (e.key === "ArrowDown") { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
        else if (e.key === "ArrowUp") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
        else if (e.key === "Tab") { e.preventDefault(); closeMenu(); }
      });
      root.append(m);
      menuEl = m;
      if (!phone) {
        const rr = root.getBoundingClientRect();
        let x, y;
        if (at.anchor) { const b = at.anchor.getBoundingClientRect(); x = b.left - rr.left; y = b.bottom - rr.top + 4; }
        else { x = at.x - rr.left; y = at.y - rr.top; }
        const mw = m.offsetWidth, mh = m.offsetHeight;
        if (x + mw > rr.width - 8) x = Math.max(8, rr.width - mw - 8);
        if (y + mh > rr.height - 8) y = Math.max(8, (at.anchor ? at.anchor.getBoundingClientRect().top - rr.top - mh - 4 : y - mh));
        m.style.left = `${x}px`; m.style.top = `${y}px`;
      }
      const first = m.querySelector("button:not(:disabled)");
      if (first) first.focus({ preventScroll: true });
    }
    let dlgSeq = 0;
    function dialog(o) {
      const tid = `ed-sheet-dt-${++dlgSeq}`;
      const dlg = h("dialog", { class: `ed-sheet-dlg ${o.cls || ""}`, "aria-labelledby": tid });
      const closeBtn = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", "aria-label": "Close", title: "Close", onClick: () => dlg.close() }, ico("close"));
      const body = h("div", { class: "ed-sheet-dlg-body" }, o.body);
      const foot = h("div", { class: "ed-sheet-dlg-foot" });
      const ctl = { el: dlg, body, foot, close: () => dlg.close(), btns: {} };
      for (const a of o.actions || []) {
        const b = h("button", { type: "button", class: `ed-sheet-btn ${a.kind === "primary" ? "ed-sheet-btn--primary" : a.kind === "danger" ? "ed-sheet-btn--danger" : "ed-sheet-btn--ghost"}`, disabled: Boolean(a.disabled), onClick: () => a.onClick(ctl) }, a.label);
        ctl.btns[a.id || a.label] = b;
        foot.append(b);
      }
      dlg.append(h("div", { class: "ed-sheet-dlg-head" }, h("h2", { id: tid, text: o.title }), closeBtn), body, foot);
      dlg.addEventListener("close", () => { dlg.remove(); if (o.onClose) o.onClose(); if (S.cur && !S.editing) focusGrid(); });
      // close on a backdrop click only when the press also started there: the click that follows the tap that opened
      // the dialog (a phone sends it after the finger lifts) must not close it again
      let downOnBackdrop = false;
      dlg.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === dlg; });
      dlg.addEventListener("click", (e) => { if (e.target === dlg && downOnBackdrop && o.dismissable !== false) dlg.close(); downOnBackdrop = false; });
      if (o.dismissable === false) dlg.addEventListener("cancel", (e) => e.preventDefault());
      root.append(dlg);
      dlg.showModal();
      const first = dlg.querySelector("input:not([type=radio]):not([type=checkbox]), select, textarea");
      if (first && o.focusFirst !== false) first.focus();
      else if (ctl.btns[o.focusBtn]) ctl.btns[o.focusBtn].focus();
      return ctl;
    }
    const dialogOpen = () => Boolean(root.querySelector("dialog[open]"));
    function confirmNew() {
      if (!book.sheets.length) return;
      dialog({
        title: "Start a new workbook?", cls: "ed-sheet-dlg--sm", focusBtn: "Cancel",
        body: h("p", { class: "ed-sheet-dlg-text", text: "This closes every sheet and clears your undo history. Export first if you want to keep this workbook." }),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Start new", kind: "primary", onClick: (c) => { c.close(); clearAll(); } }],
      });
    }
    function openHelp() {
      if (TOUCH) {
        const rows = [["Tap a cell", "Select it"], ["Double-tap a cell", "Edit it (or tap Edit below)"], ["Drag the round handle", "Select more cells"], ["Tap a row number or column letter", "Select the row or column"], ["Long-press a cell or header", "More actions: insert, delete, sort, width"], ["Tap the formula bar", "Edit the selected cell there"], ["Tap a sheet tab twice", "Rename it; long-press it for more"]];
        dialog({ title: "Touch gestures", cls: "ed-sheet-dlg--wide", body: h("div", { class: "ed-sheet-keys" }, h("dl", {}, rows.map(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })]))), actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }] });
        return;
      }
      const M = MOD;
      const groups = [
        ["Moving", [["Next cell", "Arrows · Tab · Enter"], ["Edge of the data", `${M}Arrows`], ["Start / end of the row", "Home · End"], ["First cell / last used cell", `${M}Home · ${M}End`], ["Page up / down", "PgUp · PgDn"], ["Select a range", "Shift+Arrows · Shift+click · drag"], ["Select row / column / all", `Shift+Space · Ctrl+Space · ${M}A`]]],
        ["Editing", [["Edit the cell", "F2 · double-click · type"], ["Finish / cancel", "Enter · Tab · Esc"], ["New line in a cell", "Alt+Enter"], ["Same entry in every selected cell", `${M}Enter`], ["Clear", "Del · Backspace"], ["Fill down / right", `${M}D · ${M}R`], ["Bold", `${M}B`], ["Point at cells in a formula", "Click or drag while typing after = ( , or an operator"]]],
        ["Workbook", [["Undo · Redo", `${M}Z · ${M === "⌘" ? "⇧⌘Z" : "Ctrl+Y"}`], ["Cut · Copy · Paste", `${M}X · ${M}C · ${M}V`], ["Find · Replace", `${M}F · ${M}H`], ["Open a file · Export", `${M}O · ${M}E`], ["Previous / next sheet", "Alt+PgUp · Alt+PgDn"], ["This list", `${M}/`]]],
      ];
      dialog({
        title: "Keyboard shortcuts", cls: "ed-sheet-dlg--wide",
        body: h("div", { class: "ed-sheet-keys" }, groups.map(([t, items]) => h("section", {}, h("h3", { text: t }), h("dl", {}, items.map(([k, v]) => [h("dt", { text: k }), h("dd", {}, v.split(" · ").map((x) => h("kbd", { text: x })))]))))),
        actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }],
      });
    }
    function headerNames(sh) {
      const u = sh.used();
      const out = [];
      for (let c = 0; c < Math.max(1, u.cols); c++) { const v = sh.get(0, c); out.push(v === null ? "" : fmtValue(v, null)); }
      return out;
    }
    function openSortDialog() {
      const sh = S.cur;
      if (!sh) return;
      const u = sh.used();
      const hdr = h("input", { type: "checkbox", checked: guessHeader(sh) });
      const sel = h("select", { class: "ed-sheet-input", "aria-label": "Sort by column" });
      const names = headerNames(sh);
      const fillOpts = () => { sel.textContent = ""; for (let c = 0; c < Math.max(1, u.cols); c++) sel.append(h("option", { value: c, text: hdr.checked && names[c] ? `${colName(c)} · ${names[c].slice(0, 40)}` : `Column ${colName(c)}` })); sel.value = String(Math.min(S.ac, Math.max(0, u.cols - 1))); };
      fillOpts();
      hdr.addEventListener("change", fillOpts);
      const asc = h("input", { type: "radio", name: "ed-sheet-ord", checked: true });
      const desc = h("input", { type: "radio", name: "ed-sheet-ord" });
      dialog({
        title: "Sort the sheet", cls: "ed-sheet-dlg--sm",
        body: h("div", { class: "ed-sheet-form" },
          h("label", { class: "ed-sheet-field" }, h("span", { text: "Sort by" }), sel),
          h("div", { class: "ed-sheet-field", role: "radiogroup", "aria-label": "Order" }, h("span", { text: "Order" }), h("label", { class: "ed-sheet-check" }, asc, "A to Z, smallest first"), h("label", { class: "ed-sheet-check" }, desc, "Z to A, largest first")),
          h("label", { class: "ed-sheet-check" }, hdr, "Row 1 is a header (keep it on top)"),
          h("p", { class: "ed-sheet-dlg-text", text: "Whole rows move together. Empty cells go last." })),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Sort", kind: "primary", onClick: (c) => { c.close(); sortBy(+sel.value, asc.checked, hdr.checked); } }],
      });
    }
    function openWidthDialog() {
      const s = selRange();
      const c1 = Math.min(s.c1, s.c0 + 500);
      const inp = h("input", { type: "number", class: "ed-sheet-input", min: "24", max: "800", value: String(colW(s.c0)), "aria-label": "Width in pixels" });
      dialog({
        title: s.c0 === c1 ? `Width of column ${colName(s.c0)}` : `Width of columns ${colName(s.c0)}–${colName(c1)}`, cls: "ed-sheet-dlg--sm",
        body: h("label", { class: "ed-sheet-field" }, h("span", { text: "Width in pixels (24 to 800)" }), inp),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Fit to contents", onClick: (c) => { c.close(); cmd.autofit(s.c0, c1); } }, { label: "Apply", kind: "primary", onClick: (c) => { const w = clamp(Math.round(+inp.value || DW), 24, 800); c.close(); cmd.setWidth(s.c0, c1, w); } }],
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const w = clamp(Math.round(+inp.value || DW), 24, 800); root.querySelector("dialog[open]").close(); cmd.setWidth(s.c0, c1, w); } });
    }

    /* ------------------------------------------------ filter panel */
    function openFilterPanel(c, anchorRect) {
      closeMenu();
      const sh = S.cur;
      const u = sh.used();
      const counts = new Map();
      for (let r = 1; r < u.rows; r++) { const st = sh.styleAt(r, c); const t = fmtValue(sh.get(r, c), st && st.fmt); counts.set(t, (counts.get(t) || 0) + 1); }
      const hidden = new Set(sh.filter && sh.filter.cols.get(c) ? sh.filter.cols.get(c) : []);
      const vals = [...counts.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : collator.compare(a, b)));
      const MAXLIST = 2000;
      const list = h("div", { class: "ed-sheet-flist", role: "group", "aria-label": "Values" });
      const search = h("input", { type: "search", class: "ed-sheet-input", placeholder: "Search values", "aria-label": "Search values" });
      const all = h("input", { type: "checkbox" });
      const note = h("p", { class: "ed-sheet-dlg-text", hidden: true });
      const render = () => {
        list.textContent = "";
        const q = search.value.trim().toLowerCase();
        const shown = q ? vals.filter((v) => v.toLowerCase().includes(q)) : vals;
        for (const v of shown.slice(0, MAXLIST)) {
          const cb = h("input", { type: "checkbox", checked: !hidden.has(v) });
          cb.addEventListener("change", () => { if (cb.checked) hidden.delete(v); else hidden.add(v); syncAll(); });
          list.append(h("label", { class: "ed-sheet-check ed-sheet-fitem" }, cb, h("span", { class: "ed-sheet-fval", text: v === "" ? "(Blanks)" : v }), h("span", { class: "ed-sheet-fcount", text: counts.get(v).toLocaleString("en-US") })));
        }
        note.hidden = shown.length <= MAXLIST;
        note.textContent = `Showing the first ${MAXLIST.toLocaleString("en-US")} of ${shown.length.toLocaleString("en-US")} values. Search to find others.`;
        syncAll();
      };
      const syncAll = () => { all.checked = hidden.size === 0; all.indeterminate = hidden.size > 0 && hidden.size < vals.length; };
      all.addEventListener("change", () => { if (all.checked) hidden.clear(); else for (const v of vals) hidden.add(v); render(); });
      search.addEventListener("input", render);
      const name = fmtValue(sh.get(0, c), null) || `column ${colName(c)}`;
      dialog({
        title: `Filter ${name}`, cls: "ed-sheet-dlg--sm ed-sheet-dlg--filter",
        body: h("div", { class: "ed-sheet-form" },
          h("div", { class: "ed-sheet-row" }, h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => { root.querySelector("dialog[open]").close(); sortBy(c, true, true); } }, ico("sortAsc", 14), "Sort A to Z"), h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => { root.querySelector("dialog[open]").close(); sortBy(c, false, true); } }, ico("sortDesc", 14), "Sort Z to A")),
          search, h("label", { class: "ed-sheet-check ed-sheet-fall" }, all, "Select all"), list, note),
        actions: [
          { label: "Clear", onClick: (d) => { d.close(); const next = { cols: new Map(sh.filter ? sh.filter.cols : []) }; next.cols.delete(c); setFilter(sh, next, "Clear filter"); } },
          { label: "Apply", kind: "primary", onClick: (d) => { d.close(); const next = { cols: new Map(sh.filter ? sh.filter.cols : []) }; if (hidden.size) next.cols.set(c, new Set(hidden)); else next.cols.delete(c); setFilter(sh, next, "Filter"); } },
        ],
      });
      void anchorRect;
      render();
    }

    /* ------------------------------------------------ find and replace */
    function openFind(replace) {
      if (!S.cur) return;
      if (S.editing) commitEdit(0, 0);
      if (S.find) { S.find.showReplace(replace || S.find.replaceOpen); S.find.input.focus(); S.find.input.select(); return; }
      const input = h("input", { type: "search", class: "ed-sheet-input ed-sheet-find-in", placeholder: "Find", "aria-label": "Find", spellcheck: "false" });
      const rep = h("input", { type: "text", class: "ed-sheet-input ed-sheet-find-in", placeholder: "Replace with", "aria-label": "Replace with", spellcheck: "false" });
      const optCase = h("input", { type: "checkbox" }), optWhole = h("input", { type: "checkbox" }), optF = h("input", { type: "checkbox" });
      const count = h("span", { class: "ed-sheet-find-count", "aria-live": "polite" });
      const repRow = h("div", { class: "ed-sheet-find-row ed-sheet-find-reprow" }, rep,
        h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => replaceOne() }, "Replace"),
        h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => replaceAll() }, "Replace all"));
      const panel = h("div", { class: "ed-sheet-find", role: "search" },
        h("div", { class: "ed-sheet-find-row" }, input, count,
          iconBtn("chevL", "Previous match (Shift+Enter)", () => step(-1)), iconBtn("chevR", "Next match (Enter)", () => step(1)),
          h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--sm ed-sheet-find-toggle", "aria-expanded": "false", onClick: () => F.showReplace(!F.replaceOpen) }, "Replace"),
          iconBtn("close", "Close (Esc)", () => closeFind())),
        repRow,
        h("div", { class: "ed-sheet-find-row ed-sheet-find-opts" }, h("label", { class: "ed-sheet-check" }, optCase, "Match case"), h("label", { class: "ed-sheet-check" }, optWhole, "Whole cell"), h("label", { class: "ed-sheet-check" }, optF, "Look in formulas")));
      const F = S.find = {
        panel, input, rep, hits: [], hitSet: new Set(), idx: -1, sheet: S.cur, replaceOpen: false,
        showReplace(on) { F.replaceOpen = on; repRow.hidden = !on; panel.querySelector(".ed-sheet-find-toggle").setAttribute("aria-expanded", String(on)); if (on) rep.focus(); },
      };
      F.showReplace(!!replace);
      ui.findHost.append(panel);
      root.classList.add("has-find");
      let t = 0;
      const again = () => { clearTimeout(t); t = setTimeout(() => refreshFind(false), 120); };
      input.addEventListener("input", again);
      for (const o of [optCase, optWhole, optF]) o.addEventListener("change", () => refreshFind(false));
      const keys = (e) => {
        if (e.key === "Enter") { e.preventDefault(); if (e.target === rep) replaceOne(); else step(e.shiftKey ? -1 : 1); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
      };
      input.addEventListener("keydown", keys);
      rep.addEventListener("keydown", keys);
      F.opts = () => ({ q: input.value, mc: optCase.checked, whole: optWhole.checked, inF: optF.checked });
      F.count = count;
      sheetDims();
      input.focus();
      function matchText(sh, r, c, o) {
        const Fx = sh.fx.get(key(r, c));
        let t2;
        if (o.inF && Fx) t2 = Fx.src;
        else { const v = sh.get(r, c); if (v === null) return null; const st = sh.styleAt(r, c); t2 = fmtValue(v, st && st.fmt); }
        return t2;
      }
      F.matchText = matchText;
      function step(d) {
        if (!F.hits.length) return;
        // from the active cell, the next hit in reading order
        const cur = key(S.ar, S.ac);
        let i;
        if (d > 0) { i = F.hits.findIndex((k) => k > cur); if (i < 0) i = 0; }
        else { i = -1; for (let j = F.hits.length - 1; j >= 0; j--) if (F.hits[j] < cur) { i = j; break; } if (i < 0) i = F.hits.length - 1; }
        F.idx = i;
        const k = F.hits[i];
        setSel(keyR(k), keyC(k));
        count.textContent = `${i + 1} of ${F.hits.length.toLocaleString("en-US")}`;
      }
      F.step = step;
      function replaced(text, o) {
        if (o.whole) return o.rep;
        const rx = new RegExp(o.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), o.mc ? "g" : "gi");
        return text.replace(rx, () => o.rep);
      }
      function replItem(sh, k, o) {
        const r = keyR(k), c = keyC(k);
        const Fx = sh.fx.get(k);
        if (Fx && !o.inF) return null; // a formula's result cannot be replaced; replace in the formula itself
        const text = Fx ? Fx.src : rawText(sh.get(r, c), sh.styleAt(r, c));
        const nt = replaced(text, o);
        if (nt === text) return null;
        return { r, c, a: inputToCell(sh, r, c, nt) };
      }
      function replaceOne() {
        const o = { ...F.opts(), rep: rep.value };
        if (!o.q) return;
        const sh = S.cur, k = key(S.ar, S.ac);
        if (F.hitSet.has(k)) { const it = replItem(sh, k, o); if (it) editCells(sh, [it], "Replace"); else toast("This match is a formula's result. Tick Look in formulas to change the formula.", "info"); }
        refreshFind(false);
        step(1);
      }
      function replaceAll() {
        const o = { ...F.opts(), rep: rep.value };
        if (!o.q || !F.hits.length) return;
        const sh = S.cur;
        const items = F.hits.map((k) => replItem(sh, k, o)).filter(Boolean);
        const skipped = F.hits.length - items.length;
        editCells(sh, items, "Replace all");
        toast(`Replaced in ${plural(items.length, "cell")}.${skipped ? ` ${plural(skipped, "formula result")} left as they are.` : ""}`, items.length ? "ok" : "info");
        refreshFind(false);
      }
      refreshFind(false);
    }
    function refreshFind(keepIdx) {
      const F = S.find;
      if (!F) return;
      const o = F.opts();
      F.sheet = S.cur;
      F.hits = [];
      F.hitSet = new Set();
      if (o.q) {
        const sh = S.cur;
        const u = sh.used();
        const q = o.mc ? o.q : o.q.toLowerCase();
        for (let r = 0; r < u.rows; r++) {
          if (!isShown(r)) continue;
          const row = sh.rows[r];
          const maxc = Math.max(row ? row.length : 0, 0);
          for (let c = 0; c < maxc; c++) {
            let t = F.matchText(sh, r, c, o);
            if (t === null) continue;
            if (!o.mc) t = t.toLowerCase();
            if (o.whole ? t === q : t.includes(q)) { const k = key(r, c); F.hits.push(k); F.hitSet.add(k); }
            if (F.hits.length >= 200000) break;
          }
          if (F.hits.length >= 200000) break;
        }
        if (o.inF) { for (const [k, Fx] of sh.fx) { if (F.hitSet.has(k) || !isShown(keyR(k))) continue; const t = o.mc ? Fx.src : Fx.src.toLowerCase(); if (o.whole ? t === q : t.includes(q)) { F.hits.push(k); F.hitSet.add(k); } } F.hits.sort((a, b) => a - b); }
      }
      F.count.textContent = o.q ? (F.hits.length ? `${F.hits.length.toLocaleString("en-US")} found` : "No matches") : "";
      if (!keepIdx && F.hits.length && o.q) F.step(1);
      redraw();
    }
    function closeFind() {
      if (!S.find) return;
      S.find.panel.remove();
      S.find = null;
      root.classList.remove("has-find");
      redraw();
      focusGrid();
    }

    /* ------------------------------------------------ sheet tabs */
    function renderTabs() {
      ui.tabs.textContent = "";
      book.sheets.forEach((sh, i) => {
        const tab = h("button", { type: "button", class: "ed-sheet-tab", role: "tab", "aria-selected": String(sh === S.cur), title: TOUCH ? sh.name : `${sh.name} (double-click to rename, right-click for more)`, dataset: { id: sh.id } }, h("span", { text: sh.name }));
        let lastTap = 0;
        tab.addEventListener("click", () => {
          const now = performance.now();
          if (sh === S.cur && TOUCH && now - lastTap < 450) { renameInline(tab, sh); lastTap = 0; return; }
          lastTap = now;
          if (sh !== S.cur) switchSheet(sh);
          else focusGrid();
        });
        tab.addEventListener("dblclick", (e) => { e.preventDefault(); renameInline(tab, sh); });
        const menu = (x, y, held) => openMenu([
          { label: "Rename", run: () => renameInline(ui.tabs.querySelector(`[data-id="${sh.id}"]`) || tab, sh) },
          { label: "Duplicate", run: () => cmd.duplicateSheet(sh) },
          { label: "Move left", disabled: i === 0, run: () => cmd.moveSheet(sh, i - 1) },
          { label: "Move right", disabled: i === book.sheets.length - 1, run: () => cmd.moveSheet(sh, i + 1) },
          { sep: true },
          { label: "Delete sheet", disabled: book.sheets.length <= 1, run: () => confirmDeleteSheet(sh) },
        ], { x, y, held });
        tab.addEventListener("contextmenu", (e) => { e.preventDefault(); menu(e.clientX, e.clientY); });
        // drag to reorder; long-press for the menu on touch
        let down = null;
        tab.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          down = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, timer: e.pointerType !== "mouse" ? setTimeout(() => { if (down && !down.moved) { down.long = true; menu(down.x, down.y - 120, true); } }, 520) : 0 };
        });
        tab.addEventListener("pointermove", (e) => {
          if (!down || down.id !== e.pointerId) return;
          if (!down.moved && Math.abs(e.clientX - down.x) > 8 && e.pointerType === "mouse") { down.moved = true; tab.setPointerCapture(e.pointerId); tab.classList.add("is-drag"); }
          if (down.moved) tab.style.transform = `translateX(${e.clientX - down.x}px)`;
        });
        const end = (e) => {
          if (!down) return;
          clearTimeout(down.timer);
          if (down.moved) {
            tab.classList.remove("is-drag");
            tab.style.transform = "";
            const tabs = [...ui.tabs.children];
            let to = tabs.length - 1;
            for (let k = 0; k < tabs.length; k++) { const b = tabs[k].getBoundingClientRect(); if (e.clientX < b.left + b.width / 2) { to = k > i ? k - 1 : k; break; } }
            cmd.moveSheet(sh, to);
            e.preventDefault();
          }
          down = null;
        };
        tab.addEventListener("pointerup", end);
        tab.addEventListener("pointercancel", () => { if (down) clearTimeout(down.timer); down = null; tab.classList.remove("is-drag"); tab.style.transform = ""; });
        ui.tabs.append(tab);
      });
      const cur = ui.tabs.querySelector('[aria-selected="true"]');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    function renameInline(tab, sh) {
      const inp = h("input", { class: "ed-sheet-tabname", value: sh.name, maxlength: "31", "aria-label": "Sheet name", spellcheck: "false" });
      tab.replaceWith(inp);
      inp.focus();
      inp.select();
      let done = false;
      const finish = (ok) => { if (done) return; done = true; if (ok) cmd.renameSheet(sh, inp.value); renderTabs(); focusGrid(); };
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } });
      inp.addEventListener("blur", () => finish(true));
    }
    function confirmDeleteSheet(sh) {
      if (!sh.cellCount() && !sh.fx.size) { cmd.deleteSheet(sh); return; }
      dialog({
        title: `Delete ${sh.name}?`, cls: "ed-sheet-dlg--sm", focusBtn: "Cancel",
        body: h("p", { class: "ed-sheet-dlg-text", text: "Its cells go with it, and formulas on other sheets that point at it show #REF!. You can undo this." }),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Delete sheet", kind: "danger", onClick: (c) => { c.close(); cmd.deleteSheet(sh); } }],
      });
    }
    function switchSheet(sh, quiet) {
      if (!sh) return;
      // While a formula waits for a reference, another sheet can be opened to point at its cells; the entry moves to
      // the formula bar and the cell editor waits on its own sheet.
      const pointing = !!S.editing && sh !== S.cur && canPoint();
      if (S.editing && !pointing) commitEdit(0, 0);
      if (pointing) {
        const E = S.editing;
        if (E.via !== "bar") { ui.fbar.value = ui.cellIn.value; E.via = "bar"; }
        S.pointing = null;
      }
      if (S.cur) S.views.set(S.cur.id, { ar: S.ar, ac: S.ac, er: S.er, ec: S.ec, top: ui.scroll.scrollTop, left: ui.scroll.scrollLeft });
      S.cur = sh;
      if (sh.filter && !sh.view) applyFilter(sh);
      const v = S.views.get(sh.id) || { ar: 0, ac: 0, er: 0, ec: 0, top: 0, left: 0 };
      S.ar = v.ar; S.ac = v.ac; S.er = v.er; S.ec = v.ec;
      S._wDirty = true;
      sheetDims();
      ui.scroll.scrollTop = v.top;
      ui.scroll.scrollLeft = v.left;
      renderTabs();
      refreshTop();
      refreshCellUi();
      if (S.find) refreshFind(true);
      markDirty(null, "meta");
      if (S.editing) {
        ui.cellIn.hidden = sh !== S.editing.sh;
        const end = ui.fbar.value.length;
        ui.fbar.focus({ preventScroll: true });
        try { ui.fbar.setSelectionRange(end, end); } catch { /* ignore */ }
      }
      redraw();
      if (!quiet && !S.editing) focusGrid();
    }
    function refreshTop() {
      const has = book.sheets.length > 0 && !!S.cur;
      root.dataset.empty = has ? "false" : "true";
      if (document.activeElement !== ui.name) ui.name.value = S.name;
      ui.name.style.width = `${clamp(S.name.length + 1, 8, 28)}ch`;
      if (has) { const u = S.cur.used(); ui.meta.textContent = `${u.rows.toLocaleString("en-US")} × ${u.cols.toLocaleString("en-US")}${book.sheets.length > 1 ? ` · ${book.sheets.length} sheets` : ""}`; }
      else ui.meta.textContent = "";
      ui.exportBtn.disabled = !has;
      ui.newBtn.disabled = !has;
      refreshHist();
    }

    /* ------------------------------------------------ the engine */
    const engine = {
      handle: null,
      async run(job, name, bytes, tools) {
        const B = window.OXI_WASM_BRIDGE;
        if (!B) throw Object.assign(new Error("The in-browser engine is not available on this page."), { offline: true });
        const manifest = await B.loadManifest();
        const mod = B.pickModule(manifest, { tools });
        if (!mod) throw Object.assign(new Error("This copy of the site does not include the engine module for that step."), { offline: true });
        const { client } = await B.getClient();
        const hd = client.run(job, [{ name, data: bytes.slice().buffer }], { module: mod.name });
        engine.handle = hd;
        let res;
        try { res = await hd.result; } finally { if (engine.handle === hd) engine.handle = null; }
        const out = (res && res.outputs ? res.outputs : []).find((o) => o.data);
        if (!out) {
          const f = res && res.summary && res.summary.failures && res.summary.failures[0];
          throw Object.assign(new Error(f && f.message ? f.message : "The engine returned no file."), { engine: true, code: (f && f.code) || "E-ENGINE", hint: f && f.hint });
        }
        return out;
      },
      /** A workbook through the engine: { name: rows-of-values } per sheet (header off, so row 1 stays a row). */
      async decodeTable(bytes, fmt) {
        const job = { pipeline: { steps: [{ tool: `sheet.decode.${fmt}`, opts: { header: false } }, { tool: "data.convert.table-data" }, { tool: "data.encode.json" }] } };
        const out = await engine.run(job, `book.${fmt}`, bytes, [`sheet.decode.${fmt}`, "data.convert.table-data", "data.encode.json"]);
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(out.data)));
        const toRows = (arr) => arr.map((o) => { const row = []; let i = 0; for (const [k, v] of Object.entries(o)) { const m = /^column_(\d+)$/.exec(k); const c = m ? +m[1] - 1 : /^[A-Z]{1,3}$/.test(k) ? colIndex(k) : i; if (v !== null && v !== undefined) row[c] = v; i++; } return row; });
        if (Array.isArray(json)) return [{ name: null, rows: toRows(json) }];
        return Object.entries(json).map(([name, arr]) => ({ name, rows: Array.isArray(arr) ? toRows(arr) : [] }));
      },
    };
    let dlOff = null;
    {
      const B = window.OXI_WASM_BRIDGE;
      if (B && typeof B.onDownloadProgress === "function") {
        dlOff = B.onDownloadProgress((e) => {
          if (!S.loading || e.done) return;
          S.loading.setText(`Downloading the engine: ${(e.loaded / 1048576).toFixed(1)} of ${(e.total / 1048576).toFixed(1)} MB`, e.total ? e.loaded / e.total : null);
        });
        cleanups.push(() => dlOff && dlOff());
      }
    }
    // The engine speaks to the command line too; keep its sentence, drop advice about flags, builds and cargo.
    const friendlyEngine = (e) => {
      const code = (e && e.code) || "";
      if (/^E-LIMIT/.test(code)) return "It unpacks to far more data than its size suggests (it looks like a zip bomb), so it was not opened.";
      if (code === "E-NO-ROUTE") return "It is not a workbook this editor can read.";
      let msg = String(e && e.message ? e.message : e).replace(/`/g, "").replace(/;\s*(raise|install|use|pass|try)\b.*$/i, "").trim();
      msg = msg.charAt(0).toUpperCase() + msg.slice(1);
      const hint = e && e.hint ? String(e.hint).replace(/`/g, "") : "";
      const useHint = hint && !/cargo|--|flag|Limits field|install|build/i.test(hint);
      return `${/[.!?]$/.test(msg) ? msg : msg + "."}${useHint ? ` ${hint.charAt(0).toUpperCase() + hint.slice(1)}${/[.!?]$/.test(hint) ? "" : "."}` : ""}`;
    };

    /* ------------------------------------------------ opening files */
    function showLoading(text) {
      let cancelled = false;
      const txt = h("span", { class: "ed-sheet-loading-txt", text });
      const bar = h("span", { class: "ed-sheet-loading-bar is-indet", role: "progressbar", "aria-label": "Progress", "aria-valuemin": "0", "aria-valuemax": "100" }, h("i"));
      const cancel = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => { cancelled = true; if (engine.handle) engine.handle.cancel(); } }, "Cancel");
      ui.loading.textContent = "";
      ui.loading.append(h("div", { class: "ed-sheet-loading-card" }, h("span", { class: "ed-sheet-spin", "aria-hidden": "true" }), h("div", { class: "ed-sheet-loading-body" }, txt, bar), cancel));
      ui.loading.hidden = false;
      const L = {
        get cancelled() { return cancelled; },
        setText(t, frac) { txt.textContent = t; L.progress(frac); },
        progress(frac) { const ind = frac === null || frac === undefined; bar.classList.toggle("is-indet", ind); bar.firstChild.style.width = ind ? "" : `${Math.round(frac * 100)}%`; if (!ind) bar.setAttribute("aria-valuenow", String(Math.round(frac * 100))); },
        done() { ui.loading.hidden = true; ui.loading.textContent = ""; if (S.loading === L) S.loading = null; },
      };
      S.loading = L;
      return L;
    }
    class Cancelled extends Error { constructor() { super("Cancelled"); this.code = "E-CANCELLED"; } }
    function kindOf(file, head) {
      const ext = (String(file.name || "").split(".").pop() || "").toLowerCase();
      const zip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
      const ole = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
      if (ext === "xlsx" || ext === "xlsm") return { kind: "xlsx", zip };
      if (ext === "ods") return { kind: "ods", zip };
      if (ext === "xls" || ole) return { kind: zip ? "xlsx" : "xls", zip };
      if (ext === "json") return { kind: "json", zip };
      if (ext === "tsv" || ext === "tab") return { kind: "tsv", zip };
      if (ext === "numbers") return { kind: "numbers", zip };
      if (zip) return { kind: "zip", zip };
      if (/^(csv|txt|text|dat|)$/.test(ext) || /text\/(csv|plain|tab-separated-values)/.test(file.type || "")) return { kind: "csv", zip };
      return { kind: "other", zip };
    }
    /** Read one file into sheets. Throws an Error whose message is one plain sentence. */
    async function readFile(file, L) {
      const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      let { kind, zip } = kindOf(file, head);
      const stem = stemOf(file.name);
      const warnings = [];
      if (kind === "zip") {
        const z = await (async () => { try { return openZip(new Uint8Array(await file.arrayBuffer())); } catch { return null; } })();
        kind = z && z.names.includes("xl/workbook.xml") ? "xlsx" : z && z.names.includes("content.xml") ? "ods" : "other";
      }
      if (kind === "xls") throw Object.assign(new Error("Old Excel files (.xls) are not supported. Save the file as .xlsx in Excel, Numbers or LibreOffice, then open it here."), { code: "E-SHEET-XLS" });
      if (kind === "numbers") throw Object.assign(new Error("Numbers files cannot be opened here. In Numbers, choose File › Export To › Excel, then open the .xlsx file."), { code: "E-SHEET-NUMBERS" });
      if (kind === "other") throw Object.assign(new Error(`${file.name} is not a spreadsheet this editor can open. It opens CSV, TSV, Excel (.xlsx), OpenDocument (.ods) and JSON files.`), { code: "E-SHEET-TYPE" });
      if ((kind === "xlsx" || kind === "ods") && !zip) throw Object.assign(new Error(`${file.name} is named like a${kind === "xlsx" ? "n Excel" : "n OpenDocument"} workbook, but it is not one: a real .${kind} file is a zip package. If it holds comma-separated text, rename it to .csv.`), { code: "E-SHEET-NOT-ZIP" });
      if ((kind === "xlsx" || kind === "ods") && file.size > LIMIT.bookBytes) throw Object.assign(new Error(`${file.name} is ${fmtBytes(file.size)}. This editor opens workbooks up to ${fmtBytes(LIMIT.bookBytes)} in a browser tab; save it as CSV or split it first.`), { code: "E-SHEET-LIMIT" });
      if (kind !== "xlsx" && kind !== "ods" && file.size > LIMIT.csvBytes) throw Object.assign(new Error(`${file.name} is ${fmtBytes(file.size)}. This editor opens text files up to ${fmtBytes(LIMIT.csvBytes)} in a browser tab; split it first (the Split tool can).`), { code: "E-SHEET-LIMIT" });
      if (kind === "csv" || kind === "tsv") {
        L.setText(`Reading ${file.name}…`, 0);
        const text = decodeText(await file.arrayBuffer());
        if (L.cancelled) throw new Cancelled();
        const delim = kind === "tsv" ? "\t" : sniffDelimiter(text);
        const res = await parseDelimited(text, delim, book.uniqueName(stem), (f) => { if (L.cancelled) throw new Cancelled(); L.progress(f); }, { used: totalCells() });
        for (const w of res.warnings) warnings.push(CSV_WARN[w]);
        return { sheets: [res.sheet], warnings, stem };
      }
      if (kind === "json") {
        L.setText(`Reading ${file.name}…`, null);
        let data;
        try { data = JSON.parse(decodeText(await file.arrayBuffer())); } catch (e) { throw Object.assign(new Error(`${file.name} is not valid JSON (${String(e.message || e).replace(/^JSON\.parse: /, "")}).`), { code: "E-SHEET-JSON" }); }
        return { sheets: jsonToSheets(data, stem), warnings, stem };
      }
      // XLSX / ODS: the engine reads the values (it is hardened against hostile files); our reader adds formulas and styles.
      const bytes = new Uint8Array(await file.arrayBuffer());
      L.setText(`Reading ${file.name}…`, null);
      const [eng, det] = await Promise.allSettled([engine.decodeTable(bytes, kind), kind === "xlsx" ? readXlsxDetails(bytes, LIMIT.cells - totalCells()) : Promise.reject(new Error("ods"))]);
      const odsF = kind === "ods" ? await readOdsFormulas(bytes).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })) : null;
      if (odsF && !odsF.ok && odsF.e instanceof LimitError) throw odsF.e;
      if (L.cancelled) throw new Cancelled();
      if (eng.status === "rejected" && eng.reason && eng.reason.engine) {
        const e = eng.reason;
        throw Object.assign(new Error(`${file.name} could not be read. ${friendlyEngine(e)}`), { code: e.code || "E-SHEET-READ" });
      }
      if (det.status === "rejected" && det.reason instanceof LimitError) throw det.reason;
      let sheets = [];
      if (det.status === "fulfilled" && det.value.length) {
        for (const d of det.value) {
          const sh = new Sheet(book.uniqueName(d.name));
          sh.rows = d.rows;
          sh.colW = d.colW;
          sh.freeze = d.freeze;
          for (const [r, c, s] of d.st) sh.st.set(key(r, c), s);
          sh._fx = d.fx;
          sheets.push(sh);
        }
        if (eng.status === "rejected") warnings.push("The engine could not check this file (it may not be downloaded yet), so it was read by the editor alone.");
      } else if (eng.status === "fulfilled") {
        for (const d of eng.value) {
          const sh = new Sheet(book.uniqueName(d.name || stem));
          d.rows.forEach((row, r) => { row.forEach((v, c) => { if (v === null || v === undefined) return; let x = v; let fmt; if (typeof v === "string") { const p = parseInput(v, true); x = p.v; fmt = p.fmt; } if (x !== null) { sh.put(r, c, x); if (fmt) sh.st.set(key(r, c), style({ fmt })); } }); });
          sheets.push(sh);
        }
        if (kind === "ods") {
          if (odsF.ok && odsF.v) {
            // by sheet name, or by position when the engine returned one unnamed sheet
            odsF.v.forEach((d, i) => {
              const sh = sheets.find((x, j) => eng.value[j] && eng.value[j].name === d.name) || (eng.value.length === 1 && i === 0 ? sheets[0] : null);
              if (!sh) return;
              if (d.fx.length) sh._fx = d.fx;
              for (const [r, c, st] of d.st) sh.st.set(key(r, c), st);
              if (d.colW.length) sh.colW = d.colW;
              sh.freeze = d.freeze;
            });
            if (eng.value.length === 1 && !eng.value[0].name && odsF.v[0] && odsF.v[0].name) sheets[0].name = book.uniqueName(odsF.v[0].name);
          } else warnings.push(odsF.ok ? "This .ods file is too large for its formulas and formatting to be read here, so their saved values were kept." : "The formulas and formatting in this .ods file could not be read, so their saved values were kept.");
        } else warnings.push("Formulas and formatting in this file could not be read, so its values were kept.");
      } else throw Object.assign(new Error(`${file.name} could not be read. ${friendlyEngine(eng.reason)}`), { code: "E-SHEET-READ" });
      if (!sheets.length) sheets = [new Sheet(book.uniqueName(stem))];
      return { sheets, warnings, stem };
    }
    function jsonToSheets(data, stem) {
      const toSheet = (name, arr) => {
        const sh = new Sheet(book.uniqueName(name));
        const val = (v) => { if (v === null || v === undefined) return { v: null }; if (typeof v === "object") return { v: JSON.stringify(v).slice(0, LIMIT.cellChars) }; if (typeof v === "string") return parseInput(v, true); return { v }; };
        const set = (r, c, v) => { const p = val(v); if (p.v !== null) { sh.put(r, c, p.v); if (p.fmt) sh.st.set(key(r, c), style({ fmt: p.fmt })); } };
        if (!Array.isArray(arr)) arr = [arr];
        if (arr.length > MAXR) throw new LimitError(`The JSON has more than ${MAXR.toLocaleString("en-US")} rows, the most a sheet can hold.`);
        if (arr.every((x) => Array.isArray(x))) { arr.forEach((row, r) => row.slice(0, MAXC).forEach((v, c) => set(r, c, v))); return sh; }
        const keys = [];
        const idx = new Map();
        for (const o of arr) if (o && typeof o === "object" && !Array.isArray(o)) for (const k of Object.keys(o)) if (!idx.has(k) && keys.length < MAXC) { idx.set(k, keys.length); keys.push(k); }
        keys.forEach((k, c) => { sh.put(0, c, k); sh.st.set(key(0, c), style({ b: 1 })); });
        arr.forEach((o, i) => { if (o && typeof o === "object" && !Array.isArray(o)) { for (const [k, v] of Object.entries(o)) if (idx.has(k)) set(i + 1, idx.get(k), v); } else set(i + 1, 0, o); });
        if (keys.length) sh.freeze = true;
        return sh;
      };
      if (data && typeof data === "object" && !Array.isArray(data)) {
        const entries = Object.entries(data);
        if (entries.length && entries.length <= LIMIT.sheets && entries.every(([, v]) => Array.isArray(v))) return entries.map(([k, v]) => toSheet(k, v));
        return [toSheet(stem, [data])];
      }
      return [toSheet(stem, Array.isArray(data) ? data : [data])];
    }
    const totalCells = () => book.sheets.reduce((n, s) => n + s.cellCount(), 0);
    /** Open files: into an empty editor as the workbook, otherwise as new sheets (one undo step). */
    let opening = Promise.resolve();
    function openFiles(files) {
      opening = opening.then(() => openFilesNow(files)).catch(() => {});
      return opening;
    }
    async function openFilesNow(files) {
      if (disposed || !files.length) return;
      if (S.editing) commitEdit(0, 0);
      const fresh = !book.sheets.length;
      const added = [];
      const notes = [];
      ui.emptyErr.hidden = true;
      for (const file of files) {
        const L = showLoading(`Opening ${file.name}…`);
        try {
          const res = await readFile(file, L);
          if (fresh && !added.length) S.name = res.stem;
          for (const sh of res.sheets) {
            if (book.sheets.length + added.length >= LIMIT.sheets) throw new LimitError(`A workbook here holds at most ${LIMIT.sheets} sheets.`);
            added.push(sh);
          }
          notes.push(...res.warnings);
        } catch (e) {
          L.done();
          if (e instanceof Cancelled || (e && e.code === "E-CANCELLED")) { toast("Stopped opening the file.", "info"); continue; }
          const msg = e && e.message ? e.message : `${file.name} could not be opened.`;
          if (!book.sheets.length && !added.length) { ui.emptyErr.hidden = false; ui.emptyErr.textContent = ""; ui.emptyErr.append(h("span", { text: msg }), " ", h("code", { text: e.code || "E-SHEET-OPEN" })); }
          else toast(msg, "err");
          continue;
        }
        L.done();
      }
      if (!added.length) return;
      const install = () => {
        for (const sh of added) {
          book.sheets.push(sh);
          if (sh._fx) { for (const [r, c, src] of sh._fx) { const F = book.setFormula(sh, r, c, src); F.keep = true; } }
        }
        book.reindex();
        book.recalc(null);
        for (const sh of added) markDirty(sh, "all");
        markDirty(null, "meta");
      };
      install();
      for (const sh of added) delete sh._fx;
      const unknown = new Set();
      for (const sh of added) for (const F of sh.fx.values()) if (F.unknown) unknown.add(F.unknown);
      if (unknown.size) notes.push(`Some formulas use ${[...unknown].slice(0, 4).join(", ")}${unknown.size > 4 ? " and more" : ""}, which this editor does not calculate; they keep the values saved in the file.`);
      if (fresh) {
        hist.list = []; hist.i = -1; hist.cells = 0;
        S.views.clear();
        switchSheet(added[0]);
        setSel(0, 0);
      } else {
        const prev = S.cur;
        pushHist({ label: added.length === 1 ? "Add sheet from file" : "Add sheets from files", size: 1, sheetId: added[0].id,
          undo: () => { for (const sh of added) book.sheets.splice(book.sheets.indexOf(sh), 1); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(prev); },
          redo: () => { for (const sh of added) book.sheets.push(sh); book.reindex(); book.recalc(null); for (const sh of added) markDirty(sh, "all"); switchSheet(added[0]); } });
        switchSheet(added[0]);
        toast(`Added ${plural(added.length, "sheet")}: ${added.map((s) => s.name).join(", ")}.`, "ok");
      }
      afterChange();
      for (const n of notes) toast(n, "warn");
      focusGrid();
    }
    function newBlank() {
      book = new Book();
      const sh = new Sheet("Sheet1");
      book.sheets.push(sh);
      book.reindex();
      S.name = "spreadsheet";
      hist.list = []; hist.i = -1; hist.cells = 0;
      S.views.clear();
      ui.emptyErr.hidden = true;
      markDirty(sh, "all"); markDirty(null, "meta");
      switchSheet(sh);
      setSel(0, 0);
      afterChange();
    }
    function openSample() {
      book = sampleBook();
      S.name = "sample-sales";
      hist.list = []; hist.i = -1; hist.cells = 0;
      S.views.clear();
      ui.emptyErr.hidden = true;
      for (const sh of book.sheets) markDirty(sh, "all");
      markDirty(null, "meta");
      switchSheet(book.sheets[0]);
      setSel(1, 0);
      afterChange();
    }
    async function clearAll() {
      if (S.editing) cancelEdit();
      closeFind();
      book = new Book();
      S.cur = null;
      S.clip = null;
      S.name = "spreadsheet";
      hist.list = []; hist.i = -1; hist.cells = 0;
      S.views.clear();
      dirty.sheets.clear(); dirty.meta = false;
      clearTimeout(saveT);
      await saveChain;
      await idb.clear();
      ui.tabs.textContent = "";
      ui.stat.textContent = "";
      refreshTop();
    }

    /* ------------------------------------------------ export */
    const EXPORTS = [
      { id: "xlsx", label: "Excel workbook", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", note: "Every sheet, with formulas, bold, alignment, number formats, column widths and the frozen first row." },
      { id: "ods", label: "OpenDocument", ext: "ods", mime: "application/vnd.oasis.opendocument.spreadsheet", note: "Every sheet, with formulas, bold, alignment, number formats and column widths. LibreOffice and Google Sheets open it." },
      { id: "csv", label: "CSV", ext: "csv", mime: "text/csv;charset=utf-8", note: "This sheet only, as values: CSV has no formulas, formatting or other sheets." },
      { id: "tsv", label: "TSV", ext: "tsv", mime: "text/tab-separated-values;charset=utf-8", note: "This sheet only, as values, separated by tabs." },
      { id: "json", label: "JSON", ext: "json", mime: "application/json", note: "Values only. One sheet becomes an array; several, an object keyed by sheet name." },
      { id: "pdf", label: "PDF", ext: "pdf", mime: "application/pdf", note: `This sheet as a printed table, values as shown (up to ${LIMIT.pdfRows.toLocaleString("en-US")} rows). Made by the engine.` },
    ];
    async function buildExport(fmt, o, P) {
      const sh = S.cur;
      const prog = P || (() => {});
      if (fmt === "xlsx" || fmt === "ods") {
        const blob = fmt === "xlsx" ? await writeXlsx(book, prog) : await writeOds(book, prog);
        let verified = false, note = "";
        if (o.verify !== false && blob.size < 40 * 1048576) {
          prog(0.9, "Checking the file with the engine…");
          try {
            const sheets = await engine.decodeTable(new Uint8Array(await blob.arrayBuffer()), fmt);
            verified = sheets.length === book.sheets.length || (sheets.length === 1 && book.sheets.length === 1);
            if (!verified) note = `The engine read ${sheets.length} sheets back instead of ${book.sheets.length}.`;
          } catch (e) { note = e && e.offline ? "" : `The engine could not read the file back: ${friendlyEngine(e)}`; }
        }
        return { blob, verified, note };
      }
      if (fmt === "csv" || fmt === "tsv") {
        const rows = sh.view && o.visibleOnly ? [...sh.view] : null;
        const text = toDelimited(sh, { delim: fmt === "tsv" ? "\t" : o.delim || ",", guard: o.guard !== false, shown: !!o.shown, bom: fmt === "csv" && !!o.bom, rows });
        return { blob: new Blob([text], { type: EXPORTS.find((x) => x.id === fmt).mime }) };
      }
      if (fmt === "json") {
        const text = bookJson(book, o.allSheets === false ? [sh] : book.sheets, o.header !== false);
        return { blob: new Blob([text], { type: "application/json" }) };
      }
      if (fmt === "pdf") {
        prog(null, "Making the PDF with the engine…");
        const html = sheetHtml(book, [sh], S.name);
        const out = await engine.run({ format: "pdf" }, `${stemOf(S.name)}.html`, new TextEncoder().encode(html), ["office.encode.pdf"]);
        return { blob: new Blob([out.data], { type: "application/pdf" }), note: sh.used().rows > LIMIT.pdfRows ? `Only the first ${LIMIT.pdfRows.toLocaleString("en-US")} rows are in the PDF.` : "" };
      }
      throw new Error("Unknown format");
    }
    function download(blob, name, mime) {
      if (typeof ctx.download === "function") return ctx.download(blob, name, mime);
      const a = h("a", { href: URL.createObjectURL(blob), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return undefined;
    }
    function openExport() {
      if (!S.cur) return;
      if (S.editing) commitEdit(0, 0);
      let fmt = (() => { try { return localStorage.getItem("oxi-sheet-export") || "xlsx"; } catch { return "xlsx"; } })();
      if (!EXPORTS.some((x) => x.id === fmt)) fmt = "xlsx";
      const nameIn = h("input", { class: "ed-sheet-input", type: "text", value: stemOf(S.name), "aria-label": "File name", spellcheck: "false" });
      const ext = h("span", { class: "ed-sheet-ext" });
      const radios = h("div", { class: "ed-sheet-fmts", role: "radiogroup", "aria-label": "Format" });
      const note = h("p", { class: "ed-sheet-dlg-text ed-sheet-fmtnote" });
      const optsBox = h("div", { class: "ed-sheet-form" });
      const status = h("p", { class: "ed-sheet-dlg-text", role: "status", hidden: true });
      const bar = h("span", { class: "ed-sheet-loading-bar", hidden: true }, h("i"));
      const o = { guard: true, bom: true, shown: false, header: true, allSheets: true, delim: ",", visibleOnly: true };
      const chk = (label, k, help) => { const c = h("input", { type: "checkbox", checked: o[k] }); c.addEventListener("change", () => { o[k] = c.checked; }); return h("label", { class: "ed-sheet-check ed-sheet-check--top" }, c, h("span", {}, label, help ? h("small", { text: help }) : null)); };
      const renderOpts = () => {
        optsBox.textContent = "";
        const sh = S.cur;
        if (fmt === "csv" || fmt === "tsv") {
          if (fmt === "csv") {
            const sel = h("select", { class: "ed-sheet-input", "aria-label": "Separator" }, [[",", "Comma ,"], [";", "Semicolon ; (Excel in many European languages)"]].map(([v, l]) => h("option", { value: v, text: l })));
            sel.value = o.delim;
            sel.addEventListener("change", () => { o.delim = sel.value; });
            optsBox.append(h("label", { class: "ed-sheet-field" }, h("span", { text: "Separator" }), sel));
          }
          optsBox.append(chk("Protect against formula injection", "guard", "Text that starts with = + - or @ gets a leading ' so Excel and Sheets show it as text instead of running it. Turn off only for a program that needs the raw text."));
          if (fmt === "csv") optsBox.append(chk("Add a byte-order mark", "bom", "Excel needs it to read accents and other non-English letters correctly."));
          optsBox.append(chk("Numbers as shown", "shown", "1,234.50 and $5.00 instead of 1234.5 and 5. Plain numbers are easier for other programs."));
          if (sh.view) optsBox.append(chk("Only the rows the filter shows", "visibleOnly"));
          if (book.sheets.length > 1) optsBox.append(h("p", { class: "ed-sheet-dlg-text", text: `Exports ${sh.name}. Switch sheets to export another.` }));
        } else if (fmt === "json") {
          optsBox.append(chk("Row 1 is the header", "header", "Each row becomes an object keyed by the header. Off: each row is an array."));
          if (book.sheets.length > 1) optsBox.append(chk("All sheets", "allSheets", `Off: only ${sh.name}.`));
        }
      };
      const pick = (id) => {
        fmt = id;
        try { localStorage.setItem("oxi-sheet-export", id); } catch { /* ignore */ }
        const x = EXPORTS.find((e) => e.id === id);
        ext.textContent = `.${x.ext}`;
        note.textContent = x.note;
        for (const b of radios.children) b.setAttribute("aria-checked", String(b.dataset.id === id));
        renderOpts();
      };
      for (const x of EXPORTS) radios.append(h("button", { type: "button", role: "radio", class: "ed-sheet-fmt", dataset: { id: x.id }, onClick: () => pick(x.id) }, h("b", { text: x.label }), h("small", { text: `.${x.ext}` })));
      radios.addEventListener("keydown", (e) => {
        if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
        e.preventDefault();
        const i = EXPORTS.findIndex((x) => x.id === fmt);
        const n = EXPORTS[(i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + EXPORTS.length) % EXPORTS.length];
        pick(n.id);
        radios.querySelector(`[data-id="${n.id}"]`).focus();
      });
      let busy = false, cancelled = false;
      const d = dialog({
        title: "Export", cls: "ed-sheet-dlg--wide ed-sheet-dlg--export", focusFirst: false,
        body: h("div", { class: "ed-sheet-form" }, radios, note, optsBox, h("label", { class: "ed-sheet-field" }, h("span", { text: "File name" }), h("div", { class: "ed-sheet-namerow" }, nameIn, ext)), status, bar),
        onClose: () => { cancelled = true; if (busy && engine.handle) engine.handle.cancel(); },
        actions: [
          { label: "Cancel", onClick: (c) => c.close() },
          {
            label: "Export", kind: "primary", id: "go", onClick: async (c) => {
              if (busy) return;
              busy = true; cancelled = false;
              c.btns.go.disabled = true; c.btns.go.textContent = "Exporting…";
              status.hidden = false; status.textContent = "Writing the file…"; bar.hidden = false;
              const P = (f, t) => { if (t) status.textContent = t; bar.classList.toggle("is-indet", f === null); bar.firstChild.style.width = f === null ? "" : `${Math.round(f * 100)}%`; };
              try {
                const res = await buildExport(fmt, o, P);
                if (cancelled) return;
                const x = EXPORTS.find((e) => e.id === fmt);
                const name = `${stemOf(nameIn.value || S.name)}.${x.ext}`;
                download(res.blob, name, x.mime);
                c.close();
                toast(`Saved ${name} (${fmtBytes(res.blob.size)})${res.verified ? ", checked by the engine" : ""}.${res.note ? ` ${res.note}` : ""}`, res.note ? "warn" : "ok");
                if (typeof ctx.sound === "function") ctx.sound("save");
              } catch (e) {
                if (cancelled) return;
                status.textContent = `${e && e.message ? (/^E-CANCELLED/.test(e.code || "") ? "Stopped." : friendlyEngine(e)) : "The export failed."}`;
                c.btns.go.disabled = false; c.btns.go.textContent = "Try again";
              } finally { busy = false; bar.hidden = true; }
            },
          },
        ],
      });
      void d;
      pick(fmt);
      const cur = radios.querySelector(`[data-id="${fmt}"]`);
      if (cur) cur.focus();
    }

    /* ------------------------------------------------ session (IndexedDB, in row chunks so a big sheet saves in pieces) */
    const dirty = { meta: false, sheets: new Map() };
    let saveT = 0, saveChain = Promise.resolve();
    function markRow(sh, r) { let d = dirty.sheets.get(sh.id); if (!d) dirty.sheets.set(sh.id, (d = { rows: new Set(), all: false })); d.rows.add(Math.floor(r / CHUNK)); }
    function markDirty(sh, what) {
      if (what === "allsheets") { for (const s of book.sheets) markDirty(s, "all"); dirty.meta = true; }
      else if (sh) { let d = dirty.sheets.get(sh.id); if (!d) dirty.sheets.set(sh.id, (d = { rows: new Set(), all: false })); if (what === "all") d.all = true; d.meta = true; dirty.meta = true; }
      else dirty.meta = true;
      clearTimeout(saveT);
      saveT = setTimeout(() => { saveChain = saveChain.then(saveSession).catch(() => {}); }, 700);
    }
    async function saveSession() {
      if (disposed && !book.sheets.length) return;
      if (!book.sheets.length) return;
      const todo = new Map(dirty.sheets);
      const doMeta = dirty.meta;
      dirty.sheets.clear(); dirty.meta = false;
      const meta = {
        v: 1, name: S.name, active: S.cur ? S.cur.id : null, sel: [S.ar, S.ac, S.er, S.ec],
        sheets: book.sheets.map((s) => ({ id: s.id, name: s.name, freeze: s.freeze, colW: s.colW.slice(0, 2000), filter: s.filter ? [...s.filter.cols].map(([c, set]) => [c, [...set]]) : null, chunks: Math.ceil(s.rows.length / CHUNK) })),
      };
      const live = new Set(book.sheets.map((s) => s.id));
      for (const [id, d] of todo) {
        const sh = book.sheetById(id);
        if (!sh) continue;
        const n = Math.ceil(sh.rows.length / CHUNK);
        const chunks = d.all ? [...Array(n).keys()] : [...d.rows].filter((i) => i < n);
        // a few chunks per transaction, with a breath between, so typing stays smooth while a big sheet saves
        for (let i = 0; i < chunks.length; i += 4) {
          const pairs = chunks.slice(i, i + 4).map((k) => [`rows:${id}:${k}`, sh.rows.slice(k * CHUNK, (k + 1) * CHUNK)]);
          await idb.setMany(pairs);
          if (chunks.length > 4) await tick(0);
        }
        const fx = [], st = [];
        for (const F of sh.fx.values()) fx.push([F.r, F.c, F.src, F.keep ? 1 : 0]);
        for (const [k, s] of sh.st) st.push([keyR(k), keyC(k), s.b, s.al, s.fmt]);
        await idb.setMany([[`fx:${id}`, fx], [`st:${id}`, st]]);
      }
      if (doMeta || todo.size) {
        const keys = await idb.keys();
        const stale = keys.filter((k) => { const m = /^(rows|fx|st):([^:]+)(?::(\d+))?$/.exec(k); if (!m) return false; if (!live.has(m[2])) return true; if (m[1] === "rows") { const s = meta.sheets.find((x) => x.id === m[2]); return +m[3] >= s.chunks; } return false; });
        await idb.setMany([["meta", meta]], stale);
      }
    }
    async function restoreSession() {
      const meta = await idb.get("meta");
      if (!meta || meta.v !== 1 || !Array.isArray(meta.sheets) || !meta.sheets.length) return false;
      const b = new Book();
      const revive = (v) => (v && typeof v === "object" && typeof v.code === "string" ? errOf(v.code) || v.code : v);
      for (const m of meta.sheets) {
        const sh = new Sheet(String(m.name));
        sh.id = m.id;
        sh.freeze = !!m.freeze;
        sh.colW = Array.isArray(m.colW) ? m.colW : [];
        for (let k = 0; k < (m.chunks || 0); k++) {
          const part = await idb.get(`rows:${m.id}:${k}`);
          if (!Array.isArray(part)) continue;
          part.forEach((row, i) => { if (row) { for (let c = 0; c < row.length; c++) { const v = row[c]; if (v && typeof v === "object") row[c] = revive(v); } sh.rows[k * CHUNK + i] = row; } });
        }
        b.sheets.push(sh);
        for (const [r, c, s0, al, fmt] of (await idb.get(`st:${m.id}`)) || []) { const s = style({ b: s0, al, fmt }); if (s) sh.st.set(key(r, c), s); }
        sh._fx = (await idb.get(`fx:${m.id}`)) || [];
        if (m.filter) sh.filter = { cols: new Map(m.filter.map(([c, arr]) => [c, new Set(arr)])) };
      }
      for (const sh of b.sheets) { for (const [r, c, src, keep] of sh._fx) { const F = b.setFormula(sh, r, c, src); if (keep) F.keep = true; } delete sh._fx; }
      b.reindex();
      b.recalc(null);
      book = b;
      S.name = String(meta.name || "spreadsheet");
      const act = book.sheetById(meta.active) || book.sheets[0];
      for (const sh of book.sheets) if (sh.filter) applyFilter(sh);
      switchSheet(act, true);
      if (Array.isArray(meta.sel)) setSel(meta.sel[0] || 0, meta.sel[1] || 0, meta.sel[2] || 0, meta.sel[3] || 0);
      return true;
    }

    /* ------------------------------------------------ pointer: mouse */
    let drag = null;
    let autoT = 0, lastPt = null;
    const inBody = (e) => { const r = ui.scroll.getBoundingClientRect(); return e.clientX - r.left < ui.scroll.clientWidth && e.clientY - r.top < ui.scroll.clientHeight; };
    function onFillHandle(x, y) {
      if (TOUCH || S.editing) return false;
      const b = rangeBox(view(), ...(() => { const s = selRange(); return [s.r0, s.r1, s.c0, s.c1]; })());
      return Math.abs(x - (b.x + b.w)) <= 5 && Math.abs(y - (b.y + b.h)) <= 5;
    }
    function onFilterBtn(hh) {
      const sh = S.cur;
      if (!sh || !sh.filter || hh.kind !== "cell" || hh.r !== 0 || hh.c >= Math.max(1, sh.used().cols)) return false;
      const v = view();
      const x = RW + cx[hh.c] - v.sl + colW(hh.c);
      return hh.x >= x - 22 && hh.x <= x;
    }
    function fillTarget(hh) {
      const s = selRange();
      const down = hh.r > s.r1 ? hh.r - s.r1 : 0, up = hh.r < s.r0 ? s.r0 - hh.r : 0;
      const right = hh.c > s.c1 ? hh.c - s.c1 : 0, left = hh.c < s.c0 ? s.c0 - hh.c : 0;
      // rows count more than columns, so a diagonal drag fills down like most spreadsheets
      const vr = Math.max(down, up) * 1.0001, hc = Math.max(right, left);
      if (!vr && !hc) return s;
      if (vr >= hc) return down ? { ...s, r1: hh.r } : { ...s, r0: hh.r };
      return right ? { ...s, c1: hh.c } : { ...s, c0: hh.c };
    }
    function dragMove(e) {
      if (!drag) return;
      const hh = hit(e.clientX, e.clientY);
      if (drag.mode === "cells") setSel(S.ar, S.ac, hh.kind === "colhead" ? dispToRow(Math.max(0, Math.floor(ui.scroll.scrollTop / RH))) : hh.r, hh.c, { scroll: false });
      else if (drag.mode === "rows") setSel(drag.r0, 0, hh.r, MAXC - 1, { scroll: false });
      else if (drag.mode === "cols") setSel(0, drag.c0, MAXR - 1, hh.c, { scroll: false });
      else if (drag.mode === "point") pointAt(drag.r0, drag.c0, hh.r, hh.c);
      else if (drag.mode === "fill") { S.fillDrag = { target: fillTarget(hh) }; redraw(); }
      else if (drag.mode === "resize") {
        const w = clamp(Math.round(drag.w0 + e.clientX - drag.x0), 16, 1200);
        S.cur.colW[drag.c] = w; S._wDirty = true; sheetDims(); redraw();
      }
    }
    function autoScroll() {
      autoT = 0;
      if (!drag || !lastPt || drag.mode === "resize") return;
      const r = ui.scroll.getBoundingClientRect();
      const x = lastPt.clientX - r.left, y = lastPt.clientY - r.top;
      const W = ui.scroll.clientWidth, H = ui.scroll.clientHeight;
      let dx = 0, dy = 0;
      if (y > H - 4) dy = Math.min(60, (y - H + 4) / 2 + 6); else if (y < HH + fz() * RH && drag.mode !== "cols") dy = -Math.min(60, (HH + fz() * RH - y) / 2 + 6);
      if (x > W - 4) dx = Math.min(60, (x - W + 4) / 2 + 6); else if (x < RW && drag.mode !== "rows") dx = -Math.min(60, (RW - x) / 2 + 6);
      if (dx || dy) {
        ui.scroll.scrollTop += dy; ui.scroll.scrollLeft += dx;
        dragMove({ clientX: clamp(lastPt.clientX, r.left + RW + 1, r.left + W - 2), clientY: clamp(lastPt.clientY, r.top + HH + 1, r.top + H - 2) });
        autoT = requestAnimationFrame(autoScroll);
      }
    }
    listen(ui.scroll, "mousedown", (e) => { if (inBody(e)) e.preventDefault(); });
    listen(ui.scroll, "pointerdown", (e) => {
      if (e.pointerType === "touch" || e.button !== 0 || !S.cur || !inBody(e)) return;
      closeMenu();
      const hh = hit(e.clientX, e.clientY);
      if (S.editing && hh.kind === "cell" && canPoint()) {
        e.preventDefault();
        if (e.shiftKey && S.pointing) pointAt(S.pointing.r0, S.pointing.c0, hh.r, hh.c);
        else pointAt(hh.r, hh.c, hh.r, hh.c);
        drag = { mode: "point", r0: S.pointing.r0, c0: S.pointing.c0 };
      } else {
        if (S.editing) commitEdit(0, 0);
        if (hh.kind === "corner") { cmd.selectAll(); return; }
        if (hh.kind === "colhead") {
          if (hh.edge >= 0) { drag = { mode: "resize", c: hh.edge, x0: e.clientX, w0: colW(hh.edge), before: S.cur.colW[hh.edge] }; }
          else { const c0 = e.shiftKey ? S.ac : hh.c; setSel(0, c0, MAXR - 1, hh.c, { scroll: false }); drag = { mode: "cols", c0 }; }
        } else if (hh.kind === "rowhead") {
          const r0 = e.shiftKey ? S.ar : hh.r; setSel(r0, 0, hh.r, MAXC - 1, { scroll: false }); drag = { mode: "rows", r0 };
        } else if (onFillHandle(hh.x, hh.y)) { drag = { mode: "fill" }; S.fillDrag = { target: selRange() }; }
        else if (onFilterBtn(hh)) { setSel(0, hh.c, 0, hh.c, { scroll: false }); openFilterPanel(hh.c); return; }
        else {
          if (e.shiftKey) setSel(S.ar, S.ac, hh.r, hh.c, { scroll: false });
          else setSel(hh.r, hh.c, hh.r, hh.c, { scroll: false });
          drag = { mode: "cells" };
        }
        focusGrid();
      }
      lastPt = e;
      try { ui.scroll.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    listen(ui.scroll, "pointermove", (e) => {
      if (e.pointerType === "touch") return;
      if (drag) { lastPt = e; dragMove(e); if (!autoT) autoT = requestAnimationFrame(autoScroll); return; }
      if (!S.cur || !inBody(e)) { ui.scroll.style.cursor = ""; return; }
      const hh = hit(e.clientX, e.clientY);
      ui.scroll.style.cursor = hh.kind === "colhead" && hh.edge >= 0 ? "col-resize" : onFillHandle(hh.x, hh.y) ? "crosshair" : onFilterBtn(hh) ? "pointer" : hh.kind === "cell" ? "cell" : "default";
    });
    const endDrag = (e) => {
      if (!drag || (e && e.pointerType === "touch")) return;
      const d = drag;
      drag = null;
      if (autoT) { cancelAnimationFrame(autoT); autoT = 0; }
      if (d.mode === "resize") {
        const w = S.cur.colW[d.c];
        if (d.before) S.cur.colW[d.c] = d.before; else delete S.cur.colW[d.c];
        if (w !== d.before) cmd.setWidth(d.c, d.c, w);
      } else if (d.mode === "fill") {
        const t = S.fillDrag && S.fillDrag.target;
        S.fillDrag = null;
        const s = selRange();
        if (t && (t.r0 !== s.r0 || t.r1 !== s.r1 || t.c0 !== s.c0 || t.c1 !== s.c1)) { fillInto(s, t, "Fill"); setSel(t.r0, t.c0, t.r1, t.c1, { scroll: false }); }
        redraw();
      } else if (d.mode === "point") {
        (S.editing && S.editing.via === "bar" ? ui.fbar : ui.cellIn).focus({ preventScroll: true });
        return;
      }
      if (!S.editing) focusGrid();
    };
    listen(ui.scroll, "pointerup", endDrag);
    listen(ui.scroll, "pointercancel", endDrag);
    listen(ui.scroll, "lostpointercapture", endDrag);
    listen(ui.scroll, "dblclick", (e) => {
      if (!S.cur || !inBody(e)) return;
      const hh = hit(e.clientX, e.clientY);
      if (hh.kind === "colhead" && hh.edge >= 0) { const s = selRange(); const all = s.r0 === 0 && s.r1 >= MAXR - 1 && hh.edge >= s.c0 && hh.edge <= s.c1; cmd.autofit(all ? s.c0 : hh.edge, all ? Math.min(s.c1, s.c0 + 200) : hh.edge); return; }
      if (hh.kind === "cell" && !onFilterBtn(hh) && !S.editing) startEdit("edit");
    });
    listen(ui.scroll, "contextmenu", (e) => {
      if (!S.cur) return;
      e.preventDefault();
      if (S.editing) commitEdit(0, 0);
      const hh = hit(e.clientX, e.clientY);
      if (tp) { clearTimeout(tp.long); tp.fired = true; } // a long press on a phone: the finger is still down
      showCellMenu(hh, { x: e.clientX, y: e.clientY, held: !!tp });
    });
    function showCellMenu(hh, at) {
      const s = selRange();
      if (hh.kind === "colhead") { if (!(hh.c >= s.c0 && hh.c <= s.c1 && s.r0 === 0 && s.r1 >= MAXR - 1)) setSel(0, hh.c, MAXR - 1, hh.c, { scroll: false }); }
      else if (hh.kind === "rowhead") { if (!(hh.r >= s.r0 && hh.r <= s.r1 && s.c0 === 0 && s.c1 >= MAXC - 1)) setSel(hh.r, 0, hh.r, MAXC - 1, { scroll: false }); }
      else if (hh.kind === "cell" && !(hh.r >= s.r0 && hh.r <= s.r1 && hh.c >= s.c0 && hh.c <= s.c1)) setSel(hh.r, hh.c, hh.r, hh.c, { scroll: false });
      const items = cellMenuItems(hh.kind);
      if (hh.kind === "cell") items.unshift({ label: "Edit cell", kbd: "F2", run: () => startEdit("edit") }, { sep: true });
      openMenu(items, at);
    }

    // a tap or click anywhere else closes an open menu
    listen(document, "pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);

    /* ------------------------------------------------ pointer: touch (the browser scrolls; we read taps) */
    let tp = null, lastTap = null;
    listen(ui.scroll, "pointerdown", (e) => {
      if (e.pointerType !== "touch" || !S.cur) return;
      closeMenu();
      tp = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, long: 0, moved: false };
      const p = tp;
      tp.long = setTimeout(() => {
        if (tp !== p || p.moved) return;
        p.fired = true;
        if (S.editing) commitEdit(0, 0);
        const hh = hit(p.x, p.y);
        showCellMenu(hh, { x: p.x, y: p.y, held: true });
      }, 520);
    });
    listen(ui.scroll, "pointermove", (e) => {
      if (!tp || e.pointerId !== tp.id) return;
      if (Math.hypot(e.clientX - tp.x, e.clientY - tp.y) > 10) { tp.moved = true; clearTimeout(tp.long); }
    });
    listen(ui.scroll, "pointercancel", (e) => { if (tp && e.pointerId === tp.id) { clearTimeout(tp.long); tp = null; } });
    listen(ui.scroll, "pointerup", (e) => {
      if (!tp || e.pointerId !== tp.id) return;
      const p = tp;
      tp = null;
      clearTimeout(p.long);
      if (p.moved || p.fired || performance.now() - p.t > 700) return;
      const hh = hit(e.clientX, e.clientY);
      const now = performance.now();
      if (S.editing && hh.kind === "cell" && canPoint()) { e.preventDefault(); pointAt(hh.r, hh.c, hh.r, hh.c); lastTap = null; return; }
      if (S.editing) commitEdit(0, 0);
      if (hh.kind === "corner") { cmd.selectAll(); lastTap = null; return; }
      if (hh.kind === "colhead") { setSel(0, hh.c, MAXR - 1, hh.c, { scroll: false }); lastTap = null; return; }
      if (hh.kind === "rowhead") { setSel(hh.r, 0, hh.r, MAXC - 1, { scroll: false }); lastTap = null; return; }
      if (onFilterBtn(hh)) { setSel(0, hh.c, 0, hh.c, { scroll: false }); openFilterPanel(hh.c); lastTap = null; return; }
      const dbl = lastTap && now - lastTap.t < 380 && lastTap.r === hh.r && lastTap.c === hh.c;
      setSel(hh.r, hh.c, hh.r, hh.c, { scroll: false });
      if (dbl) { lastTap = null; startEdit("edit"); return; }
      lastTap = { t: now, r: hh.r, c: hh.c };
      focusGrid();
    });
    // the round handle under the selection: drag it to select more cells
    let hdrag = null;
    listen(ui.handle, "pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); hdrag = { id: e.pointerId }; try { ui.handle.setPointerCapture(e.pointerId); } catch { /* ignore */ } });
    listen(ui.handle, "pointermove", (e) => {
      if (!hdrag || e.pointerId !== hdrag.id) return;
      const hh = hit(e.clientX, e.clientY - 10);
      setSel(S.ar, S.ac, hh.r, hh.c, { scroll: false });
      const r = ui.scroll.getBoundingClientRect();
      if (e.clientY > r.bottom - 30) ui.scroll.scrollTop += 12; else if (e.clientY < r.top + HH + 20) ui.scroll.scrollTop -= 12;
      if (e.clientX > r.right - 30) ui.scroll.scrollLeft += 12; else if (e.clientX < r.left + RW + 20) ui.scroll.scrollLeft -= 12;
    });
    const hEnd = () => { hdrag = null; };
    listen(ui.handle, "pointerup", hEnd);
    listen(ui.handle, "pointercancel", hEnd);

    /* ------------------------------------------------ scroll, size, theme */
    listen(ui.scroll, "scroll", () => { redraw(); if (tp) { tp.moved = true; clearTimeout(tp.long); } }, { passive: true });
    const ro = new ResizeObserver(() => { if (S.cur) { sheetDims(); redraw(); } });
    ro.observe(ui.scroll);
    cleanups.push(() => ro.disconnect());
    const themeMo = new MutationObserver(() => { readColors(); redraw(); });
    themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    cleanups.push(() => themeMo.disconnect());
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onMq = () => { readColors(); redraw(); };
    if (mq.addEventListener) { mq.addEventListener("change", onMq); cleanups.push(() => mq.removeEventListener("change", onMq)); }

    /* ------------------------------------------------ keyboard: the grid */
    const pageRows = () => Math.max(1, Math.floor((ui.scroll.clientHeight - HH) / RH) - 1);
    listen(ui.sink, "keydown", (e) => {
      if (!S.cur || e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const shift = e.shiftKey;
      const done = () => { e.preventDefault(); e.stopPropagation(); };
      if (k.startsWith("Arrow")) {
        const dr = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0, dc = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
        if (mod) jump(dr, dc, shift); else moveBy(dr, dc, shift);
        return done();
      }
      if (k === "Enter" && !mod && !e.altKey) {
        const s = selRange();
        if (s.r0 !== s.r1 || s.c0 !== s.c1) { // move inside the selection
          let r = S.ar + (shift ? -1 : 1), c = S.ac;
          if (r > s.r1) { r = s.r0; c = c + 1 > s.c1 ? s.c0 : c + 1; } else if (r < s.r0) { r = s.r1; c = c - 1 < s.c0 ? s.c1 : c - 1; }
          if (s.r1 - s.r0 < 100000 && s.c1 - s.c0 < 2000) { S.ar = r; S.ac = c; scrollIntoView(r, c); refreshCellUi(); redraw(); return done(); }
        }
        moveBy(shift ? -1 : 1, 0, false); return done();
      }
      if (k === "Tab") { moveBy(0, shift ? -1 : 1, false); return done(); }
      if (k === "Home") { if (mod) { if (!shift) { ui.scroll.scrollTop = 0; ui.scroll.scrollLeft = 0; setSel(0, 0); } else setSel(S.ar, S.ac, 0, 0); } else if (shift) setSel(S.ar, S.ac, S.er, 0); else setSel(S.ar, 0); return done(); }
      if (k === "End") {
        const u = S.cur.used();
        if (mod) { const r = Math.max(0, u.rows - 1), c = Math.max(0, u.cols - 1); if (shift) setSel(S.ar, S.ac, r, c); else setSel(r, c); }
        else { const row = S.cur.rows[S.er] || []; let c = row.length - 1; while (c > 0 && (row[c] === undefined || row[c] === null || row[c] === "")) c--; c = Math.max(0, c); if (shift) setSel(S.ar, S.ac, S.er, c); else setSel(S.ar, c); }
        return done();
      }
      if (k === "PageDown" || k === "PageUp") {
        if (e.altKey) return;
        const n = pageRows() * (k === "PageDown" ? 1 : -1);
        moveBy(n, 0, shift);
        return done();
      }
      if (k === "F2") { startEdit("edit"); return done(); }
      if ((k === "Delete" || k === "Backspace") && !mod) { cmd.clear(); return done(); }
      if (k === " " && shift && !mod) { setSel(S.ar, 0, S.er, MAXC - 1, { scroll: false }); return done(); }
      if (k === " " && e.ctrlKey && !e.metaKey) { setSel(0, S.ac, MAXR - 1, S.ec, { scroll: false }); return done(); }
      if (mod && !e.altKey) {
        const lk = k.toLowerCase();
        if (lk === "a") { cmd.selectAll(); return done(); }
        if (lk === "b") { cmd.bold(); return done(); }
        if (lk === "d") { cmd.fill("down"); return done(); }
        if (lk === "r") { cmd.fill("right"); return done(); }
        if (lk === "enter") return done();
        return; // copy, cut, paste and the window shortcuts
      }
      if (k.length === 1 && !e.altKey) { startEdit("type", k); return done(); }
    });
    // IME, dictation and phone keyboards type into the sink: start editing with what arrived
    listen(ui.sink, "input", () => {
      const t = ui.sink.value;
      ui.sink.value = "";
      if (t && S.cur && !S.editing) startEdit("type", t);
    });
    listen(ui.sink, "compositionend", (e) => {
      ui.sink.value = "";
      if (e.data && S.cur && !S.editing) startEdit("type", e.data);
    });

    /* ------------------------------------------------ keyboard: the cell editor and the formula bar */
    function editorKeys(e, el) {
      const E = S.editing;
      if (!E || e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      if (k === "Enter") {
        if (e.altKey) {
          e.preventDefault();
          const a = el.selectionStart, b = el.selectionEnd;
          el.value = el.value.slice(0, a) + "\n" + el.value.slice(b);
          el.setSelectionRange(a + 1, a + 1);
          syncEditors(el);
          return;
        }
        e.preventDefault();
        if (mod) { E.all = true; commitEdit(0, 0); return; }
        commitEdit(e.shiftKey ? -1 : 1, 0);
        return;
      }
      if (k === "Tab") { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1); return; }
      if (k === "F2") { e.preventDefault(); E.mode = E.mode === "type" ? "edit" : "type"; return; }
      if (k.startsWith("Arrow") && !mod && !e.altKey && E.mode === "type" && el === ui.cellIn) {
        const dr = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0, dc = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
        if (canPoint()) {
          e.preventDefault();
          const base = S.pointing ? { r: S.pointing.kr === undefined ? S.pointing.r0 : S.pointing.kr, c: S.pointing.kc === undefined ? S.pointing.c0 : S.pointing.kc } : { r: E.r, c: E.c };
          const r = clamp(base.r + dr, 0, MAXR - 1), c = clamp(base.c + dc, 0, MAXC - 1);
          if (e.shiftKey && S.pointing) { pointAt(S.pointing.r0, S.pointing.c0, r, c); }
          else pointAt(r, c, r, c);
          S.pointing.kr = r; S.pointing.kc = c;
          scrollIntoView(r, c);
          return;
        }
        if (!e.shiftKey) { e.preventDefault(); commitEdit(dr, dc); }
      }
    }
    function syncEditors(from) {
      const other = from === ui.cellIn ? ui.fbar : ui.cellIn;
      other.value = from.value;
      if (S.editing) autoGrow();
    }
    listen(ui.cellIn, "keydown", (e) => editorKeys(e, ui.cellIn));
    listen(ui.fbar, "keydown", (e) => {
      if (!S.editing && S.cur) {
        if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); focusGrid(); return; }
        startEdit("edit", undefined, true);
      }
      editorKeys(e, ui.fbar);
    });
    listen(ui.cellIn, "input", () => { S.pointing = null; syncEditors(ui.cellIn); });
    listen(ui.fbar, "input", () => {
      if (!S.cur) { ui.fbar.value = ""; return; }
      if (!S.editing) { const t = ui.fbar.value; startEdit("edit", t, true); }
      S.pointing = null; syncEditors(ui.fbar);
    });
    listen(ui.fbar, "focus", () => {
      if (!S.cur) return;
      if (S.editing) { if (S.editing.via !== "bar") { S.editing.via = "bar"; ui.fbar.value = ui.cellIn.value; } return; }
      if (!isShown(S.ar)) return;
      startEdit("edit", undefined, true);
    });
    listen(ui.cellIn, "focus", () => { if (S.editing && S.editing.via !== "cell") { S.editing.via = "cell"; ui.cellIn.value = ui.fbar.value; } });
    listen(ui.cellIn, "mousedown", (e) => e.stopPropagation());

    // the cell reference box: type A1, B2:D9 or Sheet2!A1 and press Enter
    listen(ui.nameBox, "focus", () => ui.nameBox.select());
    listen(ui.nameBox, "keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); refreshCellUi(); focusGrid(); return; }
      if (e.key !== "Enter") return;
      e.preventDefault();
      const txt = ui.nameBox.value.trim();
      const m = /^(?:(?:'((?:[^']|'')+)'|([^!]+))!)?\$?([A-Za-z]{1,3})\$?(\d{1,7})(?::\$?([A-Za-z]{1,3})\$?(\d{1,7}))?$/.exec(txt);
      if (!m) { toast(`${txt || "That"} is not a cell reference. Type something like B7 or A1:C20.`, "warn"); refreshCellUi(); return; }
      const sname = m[1] ? m[1].replace(/''/g, "'") : m[2];
      if (sname) { const sh = book.sheetByName(sname); if (!sh) { toast(`There is no sheet called ${sname}.`, "warn"); return; } if (sh !== S.cur) switchSheet(sh, true); }
      const r0 = clamp(+m[4] - 1, 0, MAXR - 1), c0 = clamp(colIndex(m[3].toUpperCase()), 0, MAXC - 1);
      const r1 = m[6] ? clamp(+m[6] - 1, 0, MAXR - 1) : r0, c1 = m[5] ? clamp(colIndex(m[5].toUpperCase()), 0, MAXC - 1) : c0;
      setSel(r0, c0, r1, c1);
      focusGrid();
    });
    listen(ui.nameBox, "blur", () => refreshCellUi());

    /* ------------------------------------------------ keyboard: the whole editor (capture, before the shell) */
    listen(window, "keydown", (e) => {
      if (disposed || !root.isConnected) return;
      const t = e.target;
      const inside = root.contains(t) || t === document.body || t === document.documentElement;
      if (!inside) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === "Escape") {
        if (menuEl) { closeMenu(); return stop(); }
        if (dialogOpen()) { e.stopPropagation(); return; } // the dialog closes itself
        if (S.editing) { cancelEdit(); return stop(); }
        if (t === ui.name || t === ui.nameBox) { if (t === ui.name) ui.name.blur(); refreshCellUi(); focusGrid(); return stop(); }
        if (S.find && ui.findHost.contains(t)) { closeFind(); return stop(); }
        if (S.loading) { if (engine.handle) engine.handle.cancel(); return stop(); }
        if (S.clip && S.clip.live) { S.clip.live = false; redraw(); return stop(); }
        if (S.cur && (S.ar !== S.er || S.ac !== S.ec)) { setSel(S.ar, S.ac, S.ar, S.ac, { scroll: false }); return stop(); }
        if (S.find) { closeFind(); return stop(); }
        stop();
        goBack();
        return;
      }
      if (dialogOpen() || menuEl) return;
      if (e.altKey && !mod && (k === "PageDown" || k === "PageUp") && S.cur) {
        const i = book.sheets.indexOf(S.cur) + (k === "PageDown" ? 1 : -1);
        if (i >= 0 && i < book.sheets.length) switchSheet(book.sheets[i]);
        return stop();
      }
      if (!mod || e.altKey) return;
      const lk = k.toLowerCase();
      const textTarget = (t === ui.name || t === ui.nameBox || ui.findHost.contains(t) || ((t === ui.cellIn || t === ui.fbar) && S.editing));
      if ((lk === "z" || lk === "y") && !textTarget) { if (lk === "y" || e.shiftKey) redo(); else undo(); return stop(); }
      if (lk === "e" || lk === "s") { if (S.cur) openExport(); return stop(); }
      if (lk === "o") { fileIn.click(); return stop(); }
      if (lk === "f" && S.cur) { if (S.editing) commitEdit(0, 0); openFind(false); return stop(); }
      if (lk === "h" && S.cur) { if (S.editing) commitEdit(0, 0); openFind(true); return stop(); }
      if (k === "/" || k === "?") { openHelp(); return stop(); }
    }, true);

    /* ------------------------------------------------ clipboard events (only while the grid has the focus) */
    const onCopy = (e) => {
      if (disposed || document.activeElement !== ui.sink || !S.cur || S.editing) return;
      const d = clipCells(S.cutNext || e.type === "cut");
      if (!d) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", d.text);
      e.clipboardData.setData("text/html", d.html);
      ui.live.textContent = S.clip && S.clip.cut ? "Cut. Paste to move the cells." : "Copied.";
    };
    listen(document, "copy", onCopy);
    listen(document, "cut", onCopy);
    listen(document, "paste", (e) => {
      if (disposed || dialogOpen()) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const files = [...(cd.files || [])];
      const text = cd.getData("text/plain"), html = cd.getData("text/html");
      if (document.activeElement === ui.sink && S.cur && !S.editing) {
        e.preventDefault();
        e.stopPropagation();
        if (files.length && !text) { openFiles(files); return; }
        pasteData(text, html);
        return;
      }
      // pasting a table into the empty editor starts a new sheet with it
      if (!book.sheets.length && root.isConnected && !files.length && text && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "")) {
        e.preventDefault();
        newBlank();
        pasteData(text, html);
      }
    });

    /* ------------------------------------------------ files from the shell (drop, paste) or a drop on the editor */
    const shellDrop = typeof ctx.acceptFiles === "function";
    if (shellDrop) ctx.acceptFiles((files) => { if (!disposed && files.length) openFiles([...files]); });
    else {
      listen(root, "dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); root.classList.add("is-drop"); } });
      listen(root, "dragleave", (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove("is-drop"); });
      listen(root, "drop", (e) => { root.classList.remove("is-drop"); const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (fs.length) { e.preventDefault(); openFiles(fs); } });
    }

    /* ------------------------------------------------ save when the tab hides */
    const flush = () => { if (dirty.meta || dirty.sheets.size) { clearTimeout(saveT); saveChain = saveChain.then(saveSession).catch(() => {}); } return saveChain; };
    listen(document, "visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
    listen(window, "pagehide", flush);

    /* ------------------------------------------------ the test and automation surface */
    const parseRef = (ref) => {
      const m = /^(?:(?:'((?:[^']|'')+)'|([^!]+))!)?\$?([A-Z]{1,3})\$?(\d+)$/i.exec(String(ref).trim());
      if (!m) throw new Error(`Bad reference ${ref}`);
      const sname = m[1] ? m[1].replace(/''/g, "'") : m[2];
      const sh = sname ? book.sheetByName(sname) : S.cur;
      if (!sh) throw new Error(`No sheet ${sname}`);
      return { sh, r: +m[4] - 1, c: colIndex(m[3].toUpperCase()) };
    };
    mount.oxiSheet = {
      get book() { return book; },
      get S() { return S; },
      get hist() { return hist; },
      ui,
      cmd,
      core: window.OXI_SHEET_CORE,
      setCell(ref, text) { const { sh, r, c } = parseRef(ref); if (sh !== S.cur) switchSheet(sh, true); editCells(sh, [{ r, c, a: inputToCell(sh, r, c, String(text)) }], "Edit cell"); },
      value(ref) { const { sh, r, c } = parseRef(ref); const v = sh.get(r, c); return isErr(v) ? v.code : v; },
      text(ref) { const { sh, r, c } = parseRef(ref); const st = sh.styleAt(r, c); return fmtValue(sh.get(r, c), st && st.fmt); },
      formula(ref) { const { sh, r, c } = parseRef(ref); const F = sh.fx.get(key(r, c)); return F ? F.src : null; },
      style(ref) { const { sh, r, c } = parseRef(ref); return sh.styleAt(r, c); },
      select(a, b) { const p = parseRef(a); const q = b ? parseRef(b) : p; if (p.sh !== S.cur) switchSheet(p.sh, true); setSel(p.r, p.c, q.r, q.c); focusGrid(); },
      sheet(name) { const sh = book.sheetByName(name); if (sh) switchSheet(sh); return !!sh; },
      undo, redo, sortBy, insertRows, deleteRows, insertCols, deleteCols, fill,
      filter(c, values) { const sh = S.cur; const cols = new Map(sh.filter ? sh.filter.cols : []); if (values) cols.set(c, new Set(values)); else cols.delete(c); setFilter(sh, { cols }, "Filter"); },
      openFind, closeFind,
      exportBlob: (fmt, o) => buildExport(fmt, o || {}).then((r) => r.blob),
      engineDecode: (bytes, fmt) => engine.decodeTable(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), fmt),
      openFile: (file) => openFiles([file]),
      sample: openSample, newBlank, clearAll, openExport,
      saveNow: (all) => { markDirty(null, all ? "allsheets" : "meta"); return flush(); },
      cellCenter(ref) { const { sh, r, c } = parseRef(ref); if (sh !== S.cur) switchSheet(sh, true); const b = cellRect(r, c); const rr = ui.scroll.getBoundingClientRect(); return { x: rr.left + b.x + Math.min(b.w, 60) / 2, y: rr.top + b.y + b.h / 2 }; },
      geom: () => ({ RW, HH, RH }),
      lastDraw: () => S.lastDraw,
      redrawNow: () => { rafId && cancelAnimationFrame(rafId); rafId = 0; draw(); return S.lastDraw; },
    };

    /* ================================================================ boot */
    readColors();
    refreshTop();
    (async () => {
      if (ctx.file) await openFiles([ctx.file]);
      else {
        let ok = false;
        try { ok = await restoreSession(); } catch { ok = false; }
        if (ok && !disposed) { afterChange(); toast("Restored your last session. New clears it.", "info"); focusGrid(); }
      }
      refreshTop();
      root.dataset.ready = "true";
    })().catch((e) => { root.dataset.ready = "true"; toast(e && e.message ? e.message : "The editor could not start.", "err"); });

    return () => {
      try { if (book.sheets.length) flush(); } catch { /* ignore */ }
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (autoT) cancelAnimationFrame(autoT);
      clearTimeout(statT);
      closeMenu();
      if (engine.handle) { try { engine.handle.cancel(); } catch { /* ignore */ } }
      for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
      delete mount.oxiSheet;
      root.remove();
    };
  }

  EDITORS.sheet = openEditor;
})();
