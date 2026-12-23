/* Oxibench · Spreadsheet editor. Registers window.OXI_EDITORS.sheet = (mount, ctx) => cleanup.
 * Layout and behaviour: site/DESIGN.md section 4. The grid is drawn on a canvas over a native scroller, so
 * 100,000 rows scroll at frame rate; cell text is never parsed as HTML. Formulas run in our own evaluator
 * (below). The Rust engine (window.OXI_WASM_BRIDGE) reads XLSX and ODS, checks every XLSX/ODS file this editor
 * writes, and turns the sheet into PDF. All classes are prefixed ed-sheet-. Local only: nothing is uploaded.
 *
 * What the engine carries: values and sheet names (no formulas, no styles; a column that mixes text and numbers
 * comes back as text). So XLSX files are also read here for their formulas, cell types and styles, and XLSX/ODS
 * files are written here with formulas, fonts, colours, fills, borders, merged cells, alignment and number formats, then decoded by the engine as a check. */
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
  // Not Math.max(...list): a list of 100,000 values is more than a call can take.
  const maxOf = (list) => list.reduce((a, b) => Math.max(a, b), -Infinity), minOf = (list) => list.reduce((a, b) => Math.min(a, b), Infinity);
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
    SPILL: new FErr("#SPILL!"), CALC: new FErr("#CALC!"),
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

  /* Number formats. A format is a string "base" or "base:option" (always in its canonical form, see parseFmt):
       gen General (default)         num 1,234.50   fix 1234.50   pct 12.50%   usd $1,234.50   eur €1,234.50   gbp £1,234.50
       sci 1.23E+04 (sci:0 … sci:10 decimals)   frac 3 1/2 (one-digit denominator) and frac:2 3 17/50 (two digits)
       jpy ¥1,235   inr ₹1,234.50   krw ₩1,235   chf CHF 1,234.50   sek 1,234.50 kr (symbol before, or after for kr, as is customary)
       <currency>:a  accounting: the symbol at the cell's left edge, the number at the right, negatives in (parentheses), zero as -  ("usd:a", "usd:0a")
       num:0 … num:10  the same with 0 to 10 decimal places (two is the default and is written without a suffix; yen and won default to none)
       date 2024-01-31 and date:dmy 31/01/2024, date:mdy 01/31/2024, date:dmon 31 Jan 2024, date:mond Jan 31, 2024, date:dmons 31-Jan-24
       time 14:05:00 and time:hm 14:05, time:hmsp 2:05:00 PM, time:hmp 2:05 PM
       datetime 2024-01-31 14:05 (seconds only when there are some), datetime:<date style>[.hms|.hmp|.hmsp]
       text (shown and kept as typed). Anything else (an old or hostile session, a made-up code) reads as General. */
  /** The currencies: symbol, whether it follows the number, the decimals its format has by default, the ISO code and the language/country an ODS style names. */
  const CURS = {
    usd: { sym: "$", after: 0, dec: 2, iso: "USD", lang: "en", country: "US", name: "$" },
    eur: { sym: "€", after: 0, dec: 2, iso: "EUR", lang: "en", country: "US", name: "€" },
    gbp: { sym: "£", after: 0, dec: 2, iso: "GBP", lang: "en", country: "GB", name: "£" },
    jpy: { sym: "¥", after: 0, dec: 0, iso: "JPY", lang: "ja", country: "JP", name: "¥" },
    inr: { sym: "₹", after: 0, dec: 2, iso: "INR", lang: "en", country: "IN", name: "₹" },
    krw: { sym: "₩", after: 0, dec: 0, iso: "KRW", lang: "ko", country: "KR", name: "₩" },
    chf: { sym: "CHF ", after: 0, dec: 2, iso: "CHF", lang: "de", country: "CH", name: "CHF" },
    sek: { sym: "kr", after: 1, dec: 2, iso: "SEK", lang: "sv", country: "SE", name: "kr" },
  };
  const NUM_BASES = new Set(["num", "fix", "pct", "sci", ...Object.keys(CURS)]);
  const FMT_BASES = new Set([...NUM_BASES, "frac", "date", "time", "datetime", "text"]);
  const DEC_MAX = 10, DEC_DEFAULT = 2;
  const baseDec = (b) => (CURS[b] ? CURS[b].dec : DEC_DEFAULT);
  /** Date and time styles as token lists: y4 y2 (year) m2 (month number) mmm (month name) d1 d2 (day) h2 h1 (hour; h1 is 12-hour) n2 (minute) s2 ap (AM/PM); anything else is literal text. */
  const DATE_STYLES = new Map([
    ["iso", { name: "yyyy-mm-dd", ex: "2024-01-31", t: ["y4", "-", "m2", "-", "d2"], xl: "yyyy\\-mm\\-dd" }],
    ["dmy", { name: "dd/mm/yyyy", ex: "31/01/2024", t: ["d2", "/", "m2", "/", "y4"], xl: "dd/mm/yyyy" }],
    ["mdy", { name: "mm/dd/yyyy", ex: "01/31/2024", t: ["m2", "/", "d2", "/", "y4"], xl: "mm/dd/yyyy" }],
    ["dmon", { name: "d mmm yyyy", ex: "31 Jan 2024", t: ["d1", " ", "mmm", " ", "y4"], xl: "d\\ mmm\\ yyyy" }],
    ["mond", { name: "mmm d, yyyy", ex: "Jan 31, 2024", t: ["mmm", " ", "d1", ", ", "y4"], xl: "mmm\\ d\\,\\ yyyy" }],
    ["dmons", { name: "d-mmm-yy", ex: "31-Jan-24", t: ["d1", "-", "mmm", "-", "y2"], xl: "d\\-mmm\\-yy" }],
  ]);
  const TIME_STYLES = new Map([
    ["hms", { name: "hh:mm:ss (24-hour)", ex: "14:05:00", t: ["h2", ":", "n2", ":", "s2"], xl: "hh:mm:ss" }],
    ["hm", { name: "hh:mm (24-hour)", ex: "14:05", t: ["h2", ":", "n2"], xl: "hh:mm" }],
    ["hmsp", { name: "h:mm:ss AM/PM", ex: "2:05:00 PM", t: ["h1", ":", "n2", ":", "s2", " ", "ap"], xl: "h:mm:ss\\ AM/PM" }],
    ["hmp", { name: "h:mm AM/PM", ex: "2:05 PM", t: ["h1", ":", "n2", " ", "ap"], xl: "h:mm\\ AM/PM" }],
  ]);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const FMT_PARSE = new Map();
  /** A format string as { base, canon, dec, ds, ts } (canon: its canonical text), or null for General and anything unknown. Never throws. */
  function parseFmt(f) {
    if (typeof f !== "string" || f === "" || f === "gen") return null;
    let o = FMT_PARSE.get(f);
    if (o !== undefined) return o;
    const s = f.slice(0, 40), i = s.indexOf(":");
    const base = i < 0 ? s : s.slice(0, i), arg = i < 0 ? "" : s.slice(i + 1);
    o = null;
    if (FMT_BASES.has(base)) {
      o = { base, canon: base, dec: DEC_DEFAULT, ds: "iso", ts: "", acct: false, dig: 1 };
      if (NUM_BASES.has(base)) {
        const m = /^(\d{1,4})?(a)?$/.exec(arg), def = baseDec(base);
        const n = m && m[1] !== undefined ? Math.min(DEC_MAX, +m[1]) : def, acct = !!(m && m[2] && CURS[base]);
        o.dec = n; o.acct = acct;
        o.canon = n === def && !acct ? base : `${base}:${n === def ? "" : n}${acct ? "a" : ""}`;
      } else if (base === "frac") {
        o.dig = arg === "2" ? 2 : 1; o.canon = o.dig === 2 ? "frac:2" : "frac";
      } else if (base === "date") {
        o.ds = DATE_STYLES.has(arg) ? arg : "iso"; o.canon = o.ds === "iso" ? "date" : `date:${o.ds}`;
      } else if (base === "time") {
        o.ts = TIME_STYLES.has(arg) ? arg : "hms"; o.canon = o.ts === "hms" ? "time" : `time:${o.ts}`;
      } else if (base === "datetime") {
        const [d, t] = arg.split(".");
        o.ds = DATE_STYLES.has(d) ? d : "iso"; o.ts = t === "hms" || t === "hmp" || t === "hmsp" ? t : "";
        o.canon = o.ds === "iso" && !o.ts ? "datetime" : `datetime:${o.ds}${o.ts ? "." + o.ts : ""}`;
      }
    }
    if (FMT_PARSE.size > 5000) FMT_PARSE.clear();
    FMT_PARSE.set(f, o);
    return o;
  }
  /** The canonical format for any text ("" for General): an unknown base or style reads as General or as the base's default, decimals clamp to 0–10. */
  const normFmt = (f) => { const p = parseFmt(f); return p ? p.canon : ""; };
  /** The format's base ("gen" for General) and whether it shows a date. */
  const fmtBase = (f) => { const p = parseFmt(f); return p ? p.base : "gen"; };
  const isDateFmt = (f) => { const p = parseFmt(f); return !!p && (p.base === "date" || p.base === "datetime"); };
  /** The same format with n decimal places (numeric formats only; anything else comes back as it was). */
  const fmtWithDecimals = (f, n) => { const p = parseFmt(f); if (!p || !NUM_BASES.has(p.base)) return f || ""; return normFmt(`${p.base}:${Math.max(0, Math.min(DEC_MAX, Math.trunc(Number(n)) || 0))}${p.acct ? "a" : ""}`); };
  /** The decimal places a numeric format shows (null for a format with none). */
  const fmtDecimals = (f) => { const p = parseFmt(f); return p && NUM_BASES.has(p.base) ? p.dec : null; };
  const FORMATS = [
    ["gen", "General"], ["num", "Number 1,234.50"], ["fix", "Fixed 1234.50"], ["pct", "Percent 12.50%"], ["sci", "Scientific 1.23E+04"], ["frac", "Fraction 1/2"], ["frac:2", "Fraction 17/50"],
    ["usd", "Currency $"], ["eur", "Currency €"], ["gbp", "Currency £"], ["jpy", "Currency ¥"], ["inr", "Currency ₹"], ["krw", "Currency ₩"], ["chf", "Currency CHF"], ["sek", "Currency kr"],
    ["usd:a", "Accounting $"], ["eur:a", "Accounting €"], ["gbp:a", "Accounting £"], ["jpy:a", "Accounting ¥"], ["inr:a", "Accounting ₹"], ["krw:a", "Accounting ₩"], ["chf:a", "Accounting CHF"], ["sek:a", "Accounting kr"],
    ...[...DATE_STYLES].map(([k, d]) => [k === "iso" ? "date" : `date:${k}`, `Date ${d.name}`]),
    ...[...TIME_STYLES].map(([k, d]) => [k === "hms" ? "time" : `time:${k}`, `Time ${d.name}`]),
    ["datetime", "Date and time"], ["datetime:dmy", "Date and time dd/mm/yyyy"], ["datetime:mdy", "Date and time mm/dd/yyyy"], ["datetime:iso.hmp", "Date and time, 12-hour"], ["text", "Text"],
  ];
  /** The Format menu entry for a format: the format without its decimals ("fix:3" is "fix"). */
  const fmtMenuId = (f) => { const p = parseFmt(f); return !p ? "gen" : NUM_BASES.has(p.base) ? p.base + (p.acct ? ":a" : "") : p.canon; };
  const NF_CACHE = new Map();
  const nfFor = (dec, group) => { const k = dec * 2 + (group ? 1 : 0); let n = NF_CACHE.get(k); if (!n) { n = new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: group }); NF_CACHE.set(k, n); } return n; };
  function fmtGeneral(v) {
    if (!Number.isFinite(v)) return "#NUM!";
    if (Object.is(v, -0)) return "0";
    const a = Math.abs(v);
    if (Number.isInteger(v) && a < 1e15) return String(v);
    if (a !== 0 && (a >= 1e15 || a < 1e-9)) return v.toExponential(5).replace(/\.?0+e/, "E").replace("E+", "E+").replace(/e/, "E");
    return String(Number(v.toPrecision(15)));
  }
  function renderTokens(toks, p) {
    let s = "";
    for (const t of toks) {
      switch (t) {
        case "y4": s += String(p.y).padStart(4, "0"); break;
        case "y2": s += p2(p.y % 100); break;
        case "m2": s += p2(p.m); break;
        case "mmm": s += MONTHS[p.m - 1]; break;
        case "d1": s += String(p.d); break;
        case "d2": s += p2(p.d); break;
        case "h2": s += p2(p.hh); break;
        case "h1": s += String(p.hh % 12 || 12); break;
        case "n2": s += p2(p.mm); break;
        case "s2": s += p2(p.ss); break;
        case "ap": s += p.hh < 12 ? "AM" : "PM"; break;
        default: s += t;
      }
    }
    return s;
  }
  /** A number in scientific form with `dec` decimals: 12345 is 1.23E+04, 0.00012 is 1.20E-04 (the exponent has two digits at least). */
  function fmtSci(v, dec) {
    if (v === 0) return `${(0).toFixed(dec)}E+00`;
    const m = /^(-?[\d.]+)e([+-])(\d+)$/.exec(v.toExponential(dec));
    return m ? `${m[1]}E${m[2]}${m[3].padStart(2, "0")}` : fmtGeneral(v);
  }
  /** A number as a mixed fraction with the closest denominator of up to `dig` digits: 3.5 is 3 1/2, 0.333 is 1/3, 2 is 2. */
  function fmtFrac(v, dig) {
    const a = Math.abs(v);
    if (!Number.isFinite(v) || a >= 1e15) return fmtGeneral(v);
    const maxD = dig === 2 ? 99 : 9;
    let w = Math.floor(a);
    const fr = a - w;
    let bn = 0, bd = 1, be = Infinity;
    for (let d = 1; d <= maxD; d++) { const n = Math.round(fr * d); const e = Math.abs(fr - n / d); if (e < be - 1e-12) { be = e; bn = n; bd = d; } }
    if (bn >= bd) { w += 1; bn = 0; }
    const txt = !bn ? String(w) : w ? `${w} ${bn}/${bd}` : `${bn}/${bd}`;
    return v < 0 && txt !== "0" ? `-${txt}` : txt;
  }
  /** An accounting number in two parts, the symbol (left edge) and the figures (right edge): "$" and "1,234.50", "(1,234.50)" or "-". Currencies that follow
   *  the number (kr) have no left part. null when the format is not an accounting format. */
  function acctParts(v, f) {
    const c = CURS[f.base];
    if (!f.acct || !c || !Number.isFinite(v) || Math.abs(v) >= 1e21) return null;
    const body = v === 0 ? "-" : v < 0 ? `(${nfFor(f.dec, true).format(-v)})` : nfFor(f.dec, true).format(v);
    return c.after ? { l: "", r: `${body} ${c.sym}`, neg: v < 0 } : { l: c.sym.trim(), r: body, neg: v < 0 };
  }
  /** The two parts an accounting cell draws (see acctParts), or null for any other number. */
  function fmtAcctParts(v, fmt) {
    if (typeof v !== "number") return null;
    const f = fmt ? parseFmt(fmt) : null;
    return f && f.acct ? acctParts(v, f) : null;
  }
  function fmtValue(v, fmt) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return "#NUM!";
      const f = fmt ? parseFmt(fmt) : null;
      if (!f) return fmtGeneral(v);
      switch (f.base) {
        case "num": return nfFor(f.dec, true).format(v);
        case "fix": return nfFor(f.dec, false).format(v);
        case "pct": return `${nfFor(f.dec, false).format(v * 100)}%`;
        case "sci": return fmtSci(v, f.dec);
        case "frac": return fmtFrac(v, f.dig);
        case "usd": case "eur": case "gbp": case "jpy": case "inr": case "krw": case "chf": case "sek": {
          const c = CURS[f.base];
          if (Math.abs(v) >= 1e21) return fmtGeneral(v); // too wide to group: show it as General does (1E+300), not as 300 digits
          if (f.acct) { const a = acctParts(v, f); return a.l ? `${a.l} ${a.r}` : a.r; }
          const body = nfFor(f.dec, true).format(Math.abs(v));
          return `${v < 0 ? "-" : ""}${c.after ? `${body} ${c.sym}` : `${c.sym}${body}`}`;
        }
        case "time": {
          const p = serialParts(v);
          return p ? renderTokens(TIME_STYLES.get(f.ts).t, p) : fmtGeneral(v);
        }
        case "date": case "datetime": {
          const p = serialParts(v);
          if (!p || p.y < 1 || p.y > 9999) return fmtGeneral(v);
          const d = renderTokens(DATE_STYLES.get(f.ds).t, p);
          if (f.base === "date") return d;
          return `${d} ${f.ts ? renderTokens(TIME_STYLES.get(f.ts).t, p) : `${p2(p.hh)}:${p2(p.mm)}${p.ss ? ":" + p2(p.ss) : ""}`}`;
        }
        default: return fmtGeneral(v);
      }
    }
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (isErr(v)) return v.code;
    return String(v);
  }
  /** A format as an Excel number-format code (what XLSX and mso-number-format carry); "" for General. */
  function fmtToCode(fmt) {
    const f = parseFmt(fmt);
    if (!f) return "";
    const d = f.dec ? "." + "0".repeat(f.dec) : "";
    switch (f.base) {
      case "num": return `#,##0${d}`;
      case "fix": return `0${d}`;
      case "pct": return `0${d}%`;
      case "sci": return `0${d}E+00`;
      case "frac": return f.dig === 2 ? "# ??/??" : "# ?/?";
      case "usd": case "eur": case "gbp": case "jpy": case "inr": case "krw": case "chf": case "sek": {
        const c = CURS[f.base];
        if (!f.acct) return c.after ? `#,##0${d}\\ "${c.sym}"` : `"${c.sym}"#,##0${d}`;
        // Excel's own accounting code: figures right, symbol left (the `* ` fill), negatives in parentheses, zero as a dash
        const zero = `"-"${f.dec ? "??" : ""}`;
        return c.after ? `_(* #,##0${d}_)\\ "${c.sym}";_(* \\(#,##0${d}\\)\\ "${c.sym}";_(* ${zero}_)\\ "${c.sym}";_(@_)`
          : `_("${c.sym}"* #,##0${d}_);_("${c.sym}"* \\(#,##0${d}\\);_("${c.sym}"* ${zero}_);_(@_)`;
      }
      case "date": return DATE_STYLES.get(f.ds).xl;
      case "time": return TIME_STYLES.get(f.ts).xl;
      case "datetime": return `${DATE_STYLES.get(f.ds).xl}\\ ${f.ts ? TIME_STYLES.get(f.ts).xl : "hh:mm"}`;
      case "text": return "@";
      default: return "";
    }
  }

  /* A number format code (Excel's formatCode, mso-number-format, a Google Sheets pattern) as one of this editor's formats,
     or null when none is equivalent. Only read with string tests: nothing in a code is ever run. */
  const NAMED_FMT = { general: "gen", standard: "num", fixed: "fix", percent: "pct", scientific: "sci", currency: "usd", "short date": "date:mdy", "medium date": "date:dmons", "long date": "date:mond", "general date": "datetime:mdy", "short time": "time:hm", "medium time": "time:hmp", "long time": "time", "@": "text", text: "text" };
  /** The date part of a code as a date style, from the order of its year, month and day and whether the month is a name. */
  function dateStyleFromTokens(dt) {
    const order = dt.map((t) => t.k).join("");
    const mon = dt.find((t) => t.k === "m"), yr = dt.find((t) => t.k === "y");
    const hasD = order.includes("d");
    if (mon && mon.n >= 3) {
      if (hasD && order[0] === "m") return "mond";
      return hasD && yr && yr.n <= 2 ? "dmons" : "dmon";
    }
    if (!order.includes("y") && !hasD) return "iso";
    const first = order[0];
    return first === "d" ? "dmy" : first === "m" ? "mdy" : "iso";
  }
  function fmtFromCode(raw) {
    if (typeof raw !== "string") return null;
    const code = raw.trim();
    if (!code || code.length > 255) return null;
    const named = NAMED_FMT[code.toLowerCase()];
    if (named) return named;
    // the first section only (the one for positive numbers); quotes and backslashes mark literal text
    let sec = "", q = false;
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === "\\" && !q) { sec += ch + (code[i + 1] || ""); i++; continue; }
      if (ch === '"') q = !q;
      else if (ch === ";" && !q) break;
      sec += ch;
    }
    // an accounting code holds a fill ("* "): the symbol sits at one edge, the figures at the other
    const fill = /(^|[^_])\*./.test(sec.replace(/"[^"]*"/g, "").replace(/\\./g, ""));
    let lit = "";
    let s = sec
      .replace(/"([^"]*)"?/g, (m, t) => { lit += t; return " "; })
      .replace(/\\(.)/g, (m, ch) => { lit += ch; return " "; })
      .replace(/\[\$([^\]-]*)[^\]]*\]/g, (m, sym) => { lit += sym; return " "; })
      .replace(/\[(h+|m+|s+)\]/gi, "h")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/[_*]./g, " ");
    if (/^\s*general\s*$/i.test(s)) return "gen";
    s = s.replace(/general/gi, "0");
    // unquoted letters other than date, time, era and exponent tokens: not a number format (e.g. "expression(…)")
    if (/[^ymdhsegb]/i.test(s.replace(/am\/pm|a\/p/gi, "").replace(/[^A-Za-z]/g, ""))) return null;
    const digits = /[0#?]/.test(s);
    if (/@/.test(s) && !digits) return "text";
    // date and time tokens in order; an "m" run beside hours or seconds is minutes, else a month
    const raw2 = [...s.matchAll(/am\/pm|a\/p|y+|d+|h+|s+|m+/gi)].map((m) => ({ t: m[0].toLowerCase() }));
    let ampm = false, hasH = false, hasS = false, hasMin = false;
    const dt = [];
    raw2.forEach((x, i) => {
      const k = x.t[0];
      if (x.t === "am/pm" || x.t === "a/p") ampm = true;
      else if (k === "h") hasH = true;
      else if (k === "s") hasS = true;
      else if (k === "m") {
        const prev = raw2[i - 1], next = raw2[i + 1];
        if ((prev && prev.t[0] === "h") || (next && next.t[0] === "s")) hasMin = true; else dt.push({ k: "m", n: x.t.length });
      } else if (k === "y") dt.push({ k: "y", n: x.t.length });
      else if (k === "d" && x.t.length < 3) dt.push({ k: "d", n: x.t.length });
      else if (k === "d") dt.push({ k: "w", n: x.t.length });
    });
    const hasDate = dt.some((t) => t.k !== "w") || (!digits && dt.length > 0);
    const hasTime = hasH || hasS || hasMin || ampm;
    if (hasDate || hasTime) {
      const ds = hasDate ? dateStyleFromTokens(dt.filter((t) => t.k !== "w")) : "iso";
      const ts = ampm ? (hasS ? "hmsp" : "hmp") : hasS ? "hms" : "hm";
      if (hasDate && hasTime) return normFmt(`datetime:${ds}${ts === "hm" ? "" : "." + ts}`);
      if (hasDate) return normFmt(`date:${ds}`);
      return normFmt(`time:${ts}`);
    }
    if (!digits) return null;
    if (/e[+-]/i.test(s)) {
      const sm = /[#,]*0(?:\.([0#?]*))?E[+-]0+/i.exec(s);
      return sm ? normFmt(`sci:${Math.min(DEC_MAX, (sm[1] || "").length)}`) : null;
    }
    const fr = /\?{1,3}\s*\/\s*(\?{1,3}|\d+)/.exec(s);
    if (fr) return /^\d/.test(fr[1]) ? null : normFmt(fr[1].length >= 2 ? "frac:2" : "frac"); // a fixed denominator (# ?/4) is not kept
    if (/[0#?],+(?![0#?])/.test(s)) return null; // thousands or millions scaling: not kept
    const dm = /\.([0#?]*)/.exec(s);
    const dec = dm ? Math.min(DEC_MAX, dm[1].length) : 0;
    const dFmt = (base, acct) => normFmt(`${base}:${dec}${acct ? "a" : ""}`);
    if (/%/.test(s)) return dFmt("pct");
    const cur = lit + s;
    const cb = /€|\bEUR\b/i.test(cur) ? "eur" : /£|\bGBP\b/i.test(cur) ? "gbp" : /¥|\b(JPY|CNY|RMB)\b/i.test(cur) ? "jpy" : /₹|\bINR\b/i.test(cur) ? "inr" : /₩|\bKRW\b/i.test(cur) ? "krw"
      : /\bCHF\b/i.test(cur) ? "chf" : /(^|[^A-Za-z])kr(?![A-Za-z])|\b(SEK|NOK|DKK)\b/i.test(cur) ? "sek" : /\$|\bUSD\b/i.test(cur) ? "usd" : null;
    if (cb) return dFmt(cb, fill);
    if (/[₽¤]|\b[A-Z]{3}\b/.test(cur)) return null;
    if (/[0#?],[0#?]/.test(s)) return dFmt("num");
    if (/\//.test(s)) return null; // fractions
    const ip = (s.split(".")[0] || "").replace(/[^0#?]/g, "");
    if (!dm && /00/.test(ip)) return null; // zero padding such as 00000 is not an integer format
    return dFmt("fix");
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
  // 3-D references: Jan:Mar!B2, 'Q1 2024:Q4 2024'!B2:C9 (sheet names cannot hold a colon, so a colon inside the quotes splits them)
  const RX_SHEET3Q = /^'((?:[^':]|'')+):((?:[^':]|'')+)'!/;
  const RX_SHEET3U = /^([A-Za-z_À-￿][\w.À-￿]*):([A-Za-z_À-￿][\w.À-￿]*)!/;
  const RX_CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/;
  const RX_COLS = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/;
  const RX_ERRLIT = /^#(?:REF!|DIV\/0!|NAME\?|VALUE!|N\/A|NUM!|NULL!|CIRC!|ERROR!|SPILL!|CALC!)/i;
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
      let sheet = null, pre = 0, sheet2 = null;
      if ((m = RX_SHEET3Q.exec(rest))) { sheet = m[1].replace(/''/g, "'"); sheet2 = m[2].replace(/''/g, "'"); pre = m[0].length; }
      else if ((m = RX_SHEET3U.exec(rest)) && !RX_CELL.test(m[1] + "!") ) { sheet = m[1]; sheet2 = m[2]; pre = m[0].length; }
      else if ((m = RX_SHEETQ.exec(rest))) { sheet = m[1].replace(/''/g, "'"); pre = m[0].length; }
      else if ((m = RX_SHEETU.exec(rest))) { sheet = m[1]; pre = m[0].length; }
      const j = i + pre;
      if (sheet !== null && s.slice(j, j + 6).toUpperCase() === "#REF!") { out.push({ t: "err", s: s.slice(i, j + 5), v: ERR.REF }); i = j + 5; continue; }
      const cm = RX_COLS.exec(s.slice(j, j + 12));
      if (cm && refEnd(s, j + cm[0].length) && !(sheet === null && /^\d/.test(s[j + cm[0].length] || ""))) {
        const c0 = colIndex(cm[2]), c1 = colIndex(cm[4]);
        if (c0 < MAXC && c1 < MAXC) {
          out.push({ t: "ref", s: s.slice(i, j + cm[0].length), sheet, sheet2, cols: true, a: { r: 0, c: Math.min(c0, c1), ar: true, ac: !!cm[1] }, b: { r: MAXR - 1, c: Math.max(c0, c1), ar: true, ac: !!cm[3] } });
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
          out.push({ t: "ref", s: s.slice(i, end), sheet, sheet2, a: { r: ca.r, c: ca.c, ar: ca.ar, ac: ca.ac }, b: cb ? { r: cb.r, c: cb.c, ar: cb.ar, ac: cb.ac } : null });
          i = end; continue;
        }
      }
      if (sheet !== null && pre) { out.push({ t: "bad", s: s.slice(i, j) }); i = j; continue; }
      if ((m = RX_NUMTOK.exec(rest))) { out.push({ t: "num", s: m[0], v: Number(m[0]) }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_À-￿][\w.À-￿]*/.exec(rest))) {
        let k = i + m[0].length;
        while (k < s.length && /\s/.test(s[k])) k++;
        const name = m[0].toUpperCase();
        if (s[k] === "(") out.push({ t: "fn", s: m[0], v: name.replace(/^(?:_XLFN\.)?(?:_XLWS\.)?/, "") });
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
  /** The sheet part of a reference: Sheet1!, 'My sheet'!, Jan:Mar! or 'Q1 2024:Q4 2024'! */
  const sheetPre = (a, b) => {
    if (a === null || a === undefined) return "";
    if (b === null || b === undefined) return `${quoteSheet(a)}!`;
    const qa = quoteSheet(a), qb = quoteSheet(b);
    return qa === a && qb === b ? `${a}:${b}!` : `'${a.replace(/'/g, "''")}:${b.replace(/'/g, "''")}'!`;
  };
  function refText(t) {
    const pre = sheetPre(t.sheet, t.sheet2);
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
        case "ref": {
          const b = t.b || t.a;
          if (t.sheet2 !== null && t.sheet2 !== undefined) return { k: "ref3", sh: t.sheet, sh2: t.sheet2, r0: Math.min(t.a.r, b.r), c0: Math.min(t.a.c, b.c), r1: Math.max(t.a.r, b.r), c1: Math.max(t.a.c, b.c) };
          return t.b || t.cols ? { k: "rng", sh: t.sheet, r0: Math.min(t.a.r, t.b.r), c0: Math.min(t.a.c, t.b.c), r1: Math.max(t.a.r, t.b.r), c1: Math.max(t.a.c, t.b.c) } : { k: "ref", sh: t.sheet, r: t.a.r, c: t.a.c };
        }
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
    else if (ast.k === "ref3") out.push({ sh: ast.sh, sh2: ast.sh2, r0: ast.r0, c0: ast.c0, r1: ast.r1, c1: ast.c1 });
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
  /* Arrays (dynamic arrays). An array value is a range over rows of its own ({ rng, arr, sheet: { rows } }), so every function that
     reads a range reads an array as it is. A formula whose result is an array spills it into the cells below and to the right. */
  const ARR_MAX = 1_000_000; // values one array may hold
  const mkArr = (data) => ({ rng: true, arr: true, sheet: { rows: data }, r0: 0, c0: 0, r1: Math.max(0, data.length - 1), c1: Math.max(0, (data[0] || [null]).length - 1) });
  const isMulti = (v) => !!(v && v.rng && (v.r0 !== v.r1 || v.c0 !== v.c1));
  /** Rows and columns of a range or array. A huge range (a whole column) counts only to the sheet's last row with anything in it. */
  function dimsOf(R) {
    let rows = R.r1 - R.r0 + 1;
    if (!R.arr && rows > 100000) rows = Math.max(1, Math.min(rows, R.sheet.rows.length - R.r0));
    return [rows, R.c1 - R.c0 + 1];
  }
  /** A range or array as rows of values (blank: null); null when it is too large. */
  function gridOf(R) {
    const [rows, cols] = dimsOf(R);
    if (rows * cols > ARR_MAX) return null;
    const out = new Array(rows);
    for (let r = 0; r < rows; r++) { const row = new Array(cols); for (let c = 0; c < cols; c++) row[c] = rangeGet(R, r, c); out[r] = row; }
    return out;
  }
  const asRange = (v) => (v && v.rng ? v : isErr(v) ? v : mkArr([[v === undefined ? null : v]]));
  /** Element-wise over scalars, ranges and arrays (Excel's broadcasting): a one-row or one-column side stretches; past a side's end, #N/A. */
  function zipN(vals, fn) {
    const ds = vals.map((v) => (isMulti(v) ? dimsOf(v) : null));
    let rows = 1, cols = 1;
    for (const d of ds) if (d) { rows = Math.max(rows, d[0]); cols = Math.max(cols, d[1]); }
    if (rows * cols > ARR_MAX) return ERR.NUM;
    const at = (v, d, r, c) => {
      if (!d) return v && v.rng ? rangeGet(v, 0, 0) : v;
      const rr = d[0] === 1 ? 0 : r, cc = d[1] === 1 ? 0 : c;
      return rr >= d[0] || cc >= d[1] ? ERR.NA : rangeGet(v, rr, cc);
    };
    const out = new Array(rows);
    const xs = new Array(vals.length);
    for (let r = 0; r < rows; r++) {
      const row = out[r] = new Array(cols);
      for (let c = 0; c < cols; c++) { for (let i = 0; i < vals.length; i++) xs[i] = at(vals[i], ds[i], r, c); row[c] = fn(...xs); }
    }
    return mkArr(out);
  }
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
    const C0 = args[0].k === "blank" ? false : ev(args[0]);
    if (isMulti(C0)) { // an array of conditions gives an array: =IF(A1:A9>5, "big", "small")
      const T = args.length > 1 ? (args[1].k === "blank" ? 0 : ev(args[1])) : true;
      const E = args.length > 2 ? (args[2].k === "blank" ? 0 : ev(args[2])) : false;
      return zipN([C0, T, E], (c, t, e) => { const b = toBool(c); return isErr(b) ? b : b ? (t === null ? 0 : t) : (e === null ? 0 : e); });
    }
    const c = toBool(scalar(C0));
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
  /* ---- arrays, conditional aggregates, lookups, text, dates and statistics */
  /** A range argument (a reference, a range, or an expression that gives a range or an array); a scalar becomes a 1×1 array. */
  const rngArg = (a, ev) => (a.k === "ref" ? ev({ ...a, k: "rng", r0: a.r, c0: a.c, r1: a.r, c1: a.c }) : a.k === "blank" ? ERR.VALUE : asRange(ev(a)));
  const gridArg = (a, ev) => { const R = rngArg(a, ev); if (isErr(R)) return R; return gridOf(R) || ERR.NUM; };
  /** An array result: one value stays a value. */
  const arrOut = (rows) => (rows.length === 1 && rows[0].length === 1 ? (rows[0][0] === null ? 0 : rows[0][0]) : mkArr(rows));
  const transpose = (M) => { const h = M.length, w = h ? M[0].length : 0; const out = new Array(w); for (let c = 0; c < w; c++) { const row = out[c] = new Array(h); for (let r = 0; r < h; r++) row[r] = M[r][c]; } return out; };
  const numsOf = (args, ev) => { const xs = []; const e = numbersOf(args, ev, xs); return e || xs; };

  function ifsAgg(args, ev, mode) {
    const off = mode === "count" ? 0 : 1;
    if (args.length < off + 2 || (args.length - off) % 2) return ERR.VALUE;
    const T = off ? rngArg(args[0], ev) : null;
    if (isErr(T)) return T;
    const conds = [];
    for (let i = off; i < args.length; i += 2) {
      const R = rngArg(args[i], ev);
      if (isErr(R)) return R;
      const cv = arg(args, i + 1, ev, "");
      if (isErr(cv)) return cv;
      conds.push([R, criteria(cv)]);
    }
    const first = T || conds[0][0];
    const hh = first.r1 - first.r0, ww = first.c1 - first.c0;
    for (const [R] of conds) if (R.r1 - R.r0 !== hh || R.c1 - R.c0 !== ww) return ERR.VALUE;
    let rows = hh + 1;
    if (rows > 100000) { let m = 0; for (const R of [T, ...conds.map((x) => x[0])]) if (R) m = Math.max(m, R.arr ? rows : R.sheet.rows.length - R.r0); rows = Math.max(0, Math.min(rows, m)); }
    let sum = 0, n = 0, best = null;
    for (let r = 0; r < rows; r++) for (let c = 0; c <= ww; c++) {
      let ok = true;
      for (const [R, test] of conds) if (!test(rangeGet(R, r, c))) { ok = false; break; }
      if (!ok) continue;
      if (mode === "count") { n++; continue; }
      const x = rangeGet(T, r, c);
      if (isErr(x)) return x;
      if (typeof x !== "number") continue;
      sum += x; n++;
      if (best === null || (mode === "max" ? x > best : x < best)) best = x;
    }
    if (mode === "count") return n;
    if (mode === "avg") return n ? sum / n : ERR.DIV0;
    if (mode === "max" || mode === "min") return best === null ? 0 : best;
    return sum;
  }
  FN.SUMIFS = (a, ev) => ifsAgg(a, ev, "sum");
  FN.COUNTIFS = (a, ev) => ifsAgg(a, ev, "count");
  FN.AVERAGEIFS = (a, ev) => ifsAgg(a, ev, "avg");
  FN.MAXIFS = (a, ev) => ifsAgg(a, ev, "max");
  FN.MINIFS = (a, ev) => ifsAgg(a, ev, "min");

  // logic and choice
  const pick = (a, ev) => (a.k === "blank" ? 0 : ev(a));
  FN.IFS = (args, ev) => {
    if (args.length < 2 || args.length % 2) return ERR.VALUE;
    for (let i = 0; i < args.length; i += 2) { const b = toBool(arg(args, i, ev, false)); if (isErr(b)) return b; if (b) return pick(args[i + 1], ev); }
    return ERR.NA;
  };
  FN.SWITCH = (args, ev) => {
    if (args.length < 3) return ERR.VALUE;
    const x = arg(args, 0, ev, null);
    if (isErr(x)) return x;
    let i = 1;
    for (; i + 1 < args.length; i += 2) { const v = arg(args, i, ev, null); if (isErr(v)) return v; if (v !== null && x !== null && typeRank(v) === typeRank(x) && compare(x, v) === 0) return pick(args[i + 1], ev); }
    return i < args.length ? pick(args[i], ev) : ERR.NA;
  };
  FN.CHOOSE = (args, ev) => {
    if (args.length < 2) return ERR.VALUE;
    const k = toNum(arg(args, 0, ev, 0));
    if (isErr(k)) return k;
    const i = Math.trunc(k);
    return i < 1 || i >= args.length ? ERR.VALUE : pick(args[i], ev);
  };

  // text
  FN.TEXTJOIN = (args, ev) => {
    if (args.length < 3) return ERR.VALUE;
    const d = toStr(arg(args, 0, ev, ""));
    if (isErr(d)) return d;
    const skip = toBool(arg(args, 1, ev, true));
    if (isErr(skip)) return skip;
    const parts = [];
    let len = 0;
    const add = (x) => { if (isErr(x)) return x; const t = toStr(x); if (skip && t === "") return null; parts.push(t); len += t.length + d.length; return len > LIMIT.cellChars + d.length ? ERR.VALUE : null; };
    for (let i = 2; i < args.length; i++) {
      if (args[i].k === "blank") { if (!skip) parts.push(""); continue; }
      const v = ev(args[i]);
      if (v && v.rng) {
        const [rows, cols] = dimsOf(v);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const e = add(rangeGet(v, r, c)); if (e) return e; }
      } else { const e = add(v); if (e) return e; }
    }
    return parts.join(d);
  };
  FN.TEXT = str1((v, f) => {
    const code = toStr(f);
    if (isErr(code)) return code;
    let x = v;
    if (typeof x === "string") { const p = parseInput(x, true); if (typeof p.v !== "number") return x; x = p.v; }
    const n = toNum(x);
    return isErr(n) ? n : fmtCode(n, code);
  }, 2, 2);
  const charFn = (max) => (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const n = toNum(arg(args, 0, ev, 0)); if (isErr(n)) return n; return n >= 1 && n <= max ? String.fromCodePoint(Math.trunc(n)) : ERR.VALUE; };
  FN.CHAR = charFn(255);
  FN.UNICHAR = charFn(0x10ffff);
  FN.CODE = str1((s) => { const t = toStr(s); return t ? t.charCodeAt(0) : ERR.VALUE; });
  FN.UNICODE = str1((s) => { const t = toStr(s); return t ? t.codePointAt(0) : ERR.VALUE; });
  FN.CLEAN = str1((s) => toStr(s).replace(/[\u0000-\u001f]/g, ""));
  const textSide = (after) => str1((s, d, k = 1) => {
    const t = toStr(s), dl = toStr(d), n = Math.trunc(toNum(k));
    if (isErr(n)) return n;
    if (!dl) return after ? t : "";
    if (n === 0) return ERR.VALUE;
    let at = -1;
    if (n > 0) { for (let i = 0, from = 0; i < n; i++) { at = t.indexOf(dl, from); if (at < 0) return ERR.NA; from = at + dl.length; } }
    else { for (let i = 0, from = t.length; i < -n; i++) { at = t.lastIndexOf(dl, from); if (at < 0) return ERR.NA; from = at - 1; } }
    return after ? t.slice(at + dl.length) : t.slice(0, at);
  }, 2, 3);
  FN.TEXTBEFORE = textSide(false);
  FN.TEXTAFTER = textSide(true);
  FN.TEXTSPLIT = (args, ev) => {
    if (!need(args, 2, 4)) return ERR.VALUE;
    const t = toStr(arg(args, 0, ev, "")), cd = toStr(arg(args, 1, ev, "")), rd = toStr(arg(args, 2, ev, "")), ign = toBool(arg(args, 3, ev, false));
    for (const x of [t, cd, rd, ign]) if (isErr(x)) return x;
    let rows = (rd ? t.split(rd) : [t]).map((line) => (cd ? line.split(cd) : [line]));
    if (ign) rows = rows.map((r) => r.filter((x) => x !== "")).filter((r) => r.length);
    if (!rows.length) return ERR.CALC;
    const w = maxOf(rows.map((r) => r.length));
    if (rows.length * w > ARR_MAX) return ERR.NUM;
    return arrOut(rows.map((r) => r.concat(new Array(w - r.length).fill(ERR.NA))));
  };

  // maths and statistics
  const kth = (small) => (args, ev) => {
    if (!need(args, 2, 2)) return ERR.VALUE;
    const xs = numsOf([args[0]], ev);
    if (isErr(xs)) return xs;
    const k = toNum(arg(args, 1, ev, 0));
    if (isErr(k)) return k;
    const i = Math.ceil(k) - 1;
    if (i < 0 || i >= xs.length) return ERR.NUM;
    xs.sort((a, b) => (small ? a - b : b - a));
    return xs[i];
  };
  FN.LARGE = kth(false);
  FN.SMALL = kth(true);
  FN.RANK = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const x = toNum(arg(args, 0, ev, 0));
    if (isErr(x)) return x;
    const xs = numsOf([args[1]], ev);
    if (isErr(xs)) return xs;
    const asc = args.length > 2 ? toBool(arg(args, 2, ev, false)) : false;
    if (isErr(asc)) return asc;
    if (!xs.includes(x)) return ERR.NA;
    let n = 1;
    for (const y of xs) if (asc ? y < x : y > x) n++;
    return n;
  };
  FN["RANK.EQ"] = FN.RANK;
  const variance = (xs, sample) => { const n = xs.length; if (n < (sample ? 2 : 1)) return ERR.DIV0; let m = 0; for (const x of xs) m += x; m /= n; let s = 0; for (const x of xs) s += (x - m) * (x - m); return s / (sample ? n - 1 : n); };
  const statFn = (fn) => (args, ev) => { const xs = numsOf(args, ev); return isErr(xs) ? xs : fn(xs); };
  FN.VAR = FN["VAR.S"] = statFn((xs) => variance(xs, true));
  FN.VARP = FN["VAR.P"] = statFn((xs) => variance(xs, false));
  FN.STDEV = FN["STDEV.S"] = statFn((xs) => { const v = variance(xs, true); return isErr(v) ? v : Math.sqrt(v); });
  FN.STDEVP = FN["STDEV.P"] = statFn((xs) => { const v = variance(xs, false); return isErr(v) ? v : Math.sqrt(v); });
  FN.MODE = FN["MODE.SNGL"] = statFn((xs) => { const m = new Map(); let best = null, bn = 1; for (const x of xs) { const n = (m.get(x) || 0) + 1; m.set(x, n); if (n > bn) { bn = n; best = x; } } return best === null ? ERR.NA : best; });
  const pctile = (xs, p) => { if (!xs.length || p < 0 || p > 1) return ERR.NUM; const s = xs.slice().sort((a, b) => a - b); const at = (s.length - 1) * p, lo = Math.floor(at); return s[lo] + (at - lo) * ((s[lo + 1] === undefined ? s[lo] : s[lo + 1]) - s[lo]); };
  FN.PERCENTILE = FN["PERCENTILE.INC"] = (args, ev) => {
    if (!need(args, 2, 2)) return ERR.VALUE;
    const xs = numsOf([args[0]], ev); if (isErr(xs)) return xs;
    const p = toNum(arg(args, 1, ev, 0)); return isErr(p) ? p : pctile(xs, p);
  };
  FN.QUARTILE = FN["QUARTILE.INC"] = (args, ev) => {
    if (!need(args, 2, 2)) return ERR.VALUE;
    const xs = numsOf([args[0]], ev); if (isErr(xs)) return xs;
    const q = toNum(arg(args, 1, ev, 0)); if (isErr(q)) return q;
    return q < 0 || q >= 5 ? ERR.NUM : pctile(xs, Math.trunc(q) / 4);
  };
  FN.SUMPRODUCT = (args, ev) => {
    if (!args.length) return ERR.VALUE;
    const Rs = [];
    for (const a of args) { const R = rngArg(a, ev); if (isErr(R)) return R; Rs.push(R); }
    const [hh, ww] = dimsOf(Rs[0]);
    for (const R of Rs) { const d = dimsOf(R); if (d[0] !== hh || d[1] !== ww) return ERR.VALUE; }
    let s = 0;
    for (let r = 0; r < hh; r++) for (let c = 0; c < ww; c++) {
      let p = 1;
      for (const R of Rs) { const x = rangeGet(R, r, c); if (isErr(x)) return x; p *= typeof x === "number" ? x : 0; }
      s += p;
    }
    return numResult(s);
  };
  FN.SUMSQ = agg((xs) => { let s = 0; for (const x of xs) s += x * x; return s; }, 0);
  const snapTo = (fn) => num1((x, s = 1) => (s === 0 ? 0 : Number((fn(Number((x / s).toPrecision(15))) * s).toPrecision(15))), 1, 2);
  FN.CEILING = FN["CEILING.MATH"] = snapTo(Math.ceil);
  FN.FLOOR = FN["FLOOR.MATH"] = snapTo(Math.floor);
  FN.MROUND = num1((x, m) => (m === 0 ? 0 : x * m < 0 ? NaN : Number((roundHalfAway(x / m, 0) * m).toPrecision(15))), 2, 2);
  FN.LN = num1((x) => (x <= 0 ? NaN : Math.log(x)));
  FN.LOG = num1((x, b = 10) => (x <= 0 || b <= 0 || b === 1 ? NaN : Math.log(x) / Math.log(b)), 1, 2);
  FN.LOG10 = num1((x) => (x <= 0 ? NaN : Math.log10(x)));
  FN.EXP = num1((x) => Math.exp(x));
  FN.QUOTIENT = num1((a, b) => (b === 0 ? NaN : Math.trunc(a / b)), 2, 2);
  FN.QUOTIENT = ((f) => (args, ev) => { const b = toNum(arg(args, 1, ev, 0)); return b === 0 ? ERR.DIV0 : f(args, ev); })(FN.QUOTIENT);
  FN.FACT = num1((n) => { if (n < 0 || n > 170) return NaN; let f = 1; for (let i = 2; i <= Math.trunc(n); i++) f *= i; return f; });
  FN.RAND = () => Math.random();
  FN.RANDBETWEEN = num1((a, b) => (b < a ? NaN : Math.ceil(a) + Math.floor(Math.random() * (Math.floor(b) - Math.ceil(a) + 1))), 2, 2);
  const parity = (odd) => (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const n = toNum(arg(args, 0, ev, 0)); return isErr(n) ? n : Math.abs(Math.trunc(n)) % 2 === (odd ? 1 : 0); };
  FN.ISEVEN = parity(false);
  FN.ISODD = parity(true);

  // dates and times
  const dayOfWeek = (v) => new Date(Math.floor(v) * 86400000 + EPOCH).getUTCDay(); // 0 is Sunday
  const serialOf = (ms) => (ms - EPOCH) / 86400000;
  const addMonths = (v, n, end) => {
    const p = serialParts(v);
    if (!p) return NaN;
    const k = Math.trunc(n);
    if (end) return serialOf(Date.UTC(p.y, p.m + k, 0));
    const last = new Date(Date.UTC(p.y, p.m + k, 0)).getUTCDate();
    return serialOf(Date.UTC(p.y, p.m - 1 + k, Math.min(p.d, last)));
  };
  FN.EDATE = num1((v, n) => addMonths(v, n, false), 2, 2);
  FN.EOMONTH = num1((v, n) => addMonths(v, n, true), 2, 2);
  FN.WEEKDAY = num1((v, t = 1) => { const d = dayOfWeek(v); return t === 2 ? ((d + 6) % 7) + 1 : t === 3 ? (d + 6) % 7 : t === 1 ? d + 1 : NaN; }, 1, 2);
  FN.WEEKNUM = num1((v, t = 1) => { const p = serialParts(v); if (!p) return NaN; const jan1 = serialOf(Date.UTC(p.y, 0, 1)); const off = t === 2 ? (dayOfWeek(jan1) + 6) % 7 : dayOfWeek(jan1); return Math.floor((Math.floor(v) - jan1 + off) / 7) + 1; }, 1, 2);
  FN.HOUR = datePart("hh");
  FN.MINUTE = datePart("mm");
  FN.SECOND = datePart("ss");
  FN.TIME = num1((hh, mm, ss) => ((((Math.trunc(hh) * 3600 + Math.trunc(mm) * 60 + Math.trunc(ss)) % 86400) + 86400) % 86400) / 86400, 3, 3);
  FN.DAYS = num1((a, b) => Math.floor(a) - Math.floor(b), 2, 2);
  FN.DATEVALUE = str1((s) => { if (typeof s === "number") return Math.floor(s); const p = parseInput(toStr(s).trim(), true); return typeof p.v === "number" ? Math.floor(p.v) : ERR.VALUE; });
  FN.DATEDIF = (args, ev) => {
    if (!need(args, 3, 3)) return ERR.VALUE;
    const a = toNum(arg(args, 0, ev, 0)), b = toNum(arg(args, 1, ev, 0)), u = toStr(arg(args, 2, ev, ""));
    for (const x of [a, b, u]) if (isErr(x)) return x;
    if (b < a) return ERR.NUM;
    const p = serialParts(a), q = serialParts(b);
    if (!p || !q) return ERR.NUM;
    const months = (q.y - p.y) * 12 + (q.m - p.m) - (q.d < p.d ? 1 : 0);
    switch (u.toUpperCase()) {
      case "D": return Math.floor(b) - Math.floor(a);
      case "M": return months;
      case "Y": return Math.floor(months / 12);
      case "YM": return months % 12;
      case "MD": { let d = q.d - p.d; if (d < 0) d += new Date(Date.UTC(q.y, q.m - 1, 0)).getUTCDate(); return d; }
      case "YD": { const end = Date.UTC(q.y, q.m - 1, q.d); let s = Date.UTC(q.y, p.m - 1, p.d); if (s > end) s = Date.UTC(q.y - 1, p.m - 1, p.d); return Math.round((end - s) / 86400000); }
      default: return ERR.NUM;
    }
  };
  const holidays = (a, ev) => { if (!a || a.k === "blank") return new Set(); const xs = numsOf([a], ev); return isErr(xs) ? xs : new Set(xs.map(Math.floor)); };
  const isWork = (d, hol) => { const w = dayOfWeek(d); return w !== 0 && w !== 6 && !hol.has(d); };
  FN.NETWORKDAYS = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const a = toNum(arg(args, 0, ev, 0)), b = toNum(arg(args, 1, ev, 0));
    if (isErr(a)) return a; if (isErr(b)) return b;
    const hol = holidays(args[2], ev);
    if (isErr(hol)) return hol;
    const lo = Math.floor(Math.min(a, b)), hi = Math.floor(Math.max(a, b));
    if (hi - lo > 400000) return ERR.NUM;
    let n = 0;
    for (let d = lo; d <= hi; d++) if (isWork(d, hol)) n++;
    return b < a ? -n : n;
  };
  FN.WORKDAY = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const a = toNum(arg(args, 0, ev, 0)), k = toNum(arg(args, 1, ev, 0));
    if (isErr(a)) return a; if (isErr(k)) return k;
    const hol = holidays(args[2], ev);
    if (isErr(hol)) return hol;
    let n = Math.trunc(k), d = Math.floor(a);
    if (Math.abs(n) > 200000) return ERR.NUM;
    const step = n < 0 ? -1 : 1;
    while (n !== 0) { d += step; if (isWork(d, hol)) n -= step; }
    return d;
  };

  // information
  FN.ISLOGICAL = (args, ev) => typeof arg(args, 0, ev, null) === "boolean";
  FN.ISNONTEXT = (args, ev) => typeof arg(args, 0, ev, null) !== "string";
  FN.ISERR = (args, ev) => { const v = arg(args, 0, ev, null); return isErr(v) && v !== ERR.NA; };
  FN.N = (args, ev) => { const v = arg(args, 0, ev, null); return typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : isErr(v) ? v : 0; };
  const rowCol = (col) => (args, ev, X) => {
    if (!args.length || args[0].k === "blank") return X && X.r !== undefined ? (col ? X.c : X.r) + 1 : ERR.VALUE;
    const a = args[0];
    return a.k === "ref" ? (col ? a.c : a.r) + 1 : a.k === "rng" ? (col ? a.c0 : a.r0) + 1 : ERR.VALUE;
  };
  FN.ROW = rowCol(false);
  FN.COLUMN = rowCol(true);
  FN.ROWS = (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const R = rngArg(args[0], ev); return isErr(R) ? R : R.r1 - R.r0 + 1; };
  FN.COLUMNS = (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const R = rngArg(args[0], ev); return isErr(R) ? R : R.c1 - R.c0 + 1; };

  // lookups
  /** Position of `needle` in a one-row or one-column range: mode 0 exact, -1 exact or next smaller, 1 exact or next larger, 2 wildcards; search -1 from the end. */
  function xfind(R, needle, mode, search) {
    const [hh, ww] = dimsOf(R);
    const len = hh === 1 ? ww : hh;
    const at = (i) => (hh === 1 ? rangeGet(R, 0, i) : rangeGet(R, i, 0));
    const wild = mode === 2 && typeof needle === "string" ? criteria(needle) : null;
    let best = -1, bestV = null;
    for (let k = 0; k < len; k++) {
      const i = search < 0 ? len - 1 - k : k, v = at(i);
      if (wild) { if (wild(v)) return i; continue; }
      if (v === null || typeRank(v) !== typeRank(needle)) continue;
      const d = compare(v, needle);
      if (d === 0) return i;
      if (mode === -1 && d < 0 && (bestV === null || compare(v, bestV) > 0)) { best = i; bestV = v; }
      if (mode === 1 && d > 0 && (bestV === null || compare(v, bestV) < 0)) { best = i; bestV = v; }
    }
    return best;
  }
  FN.XLOOKUP = (args, ev) => {
    if (!need(args, 3, 6)) return ERR.VALUE;
    const needle = arg(args, 0, ev, null);
    if (isErr(needle)) return needle;
    const L = rngArg(args[1], ev);
    if (isErr(L)) return L;
    const T = rngArg(args[2], ev);
    if (isErr(T)) return T;
    const mode = toNum(arg(args, 4, ev, 0)), search = toNum(arg(args, 5, ev, 1));
    if (isErr(mode)) return mode; if (isErr(search)) return search;
    const [lh, lw] = dimsOf(L), [th, tw] = dimsOf(T);
    if (lh !== 1 && lw !== 1) return ERR.VALUE;
    const down = lw === 1 && !(lh === 1 && th === 1 && tw > 1);
    if (down ? th !== lh : tw !== lw) return ERR.VALUE;
    const i = xfind(L, needle === null ? "" : needle, Math.trunc(mode), search);
    if (i < 0) return args.length > 3 && args[3].k !== "blank" ? ev(args[3]) : ERR.NA;
    if (down) { if (tw === 1) return rangeGet(T, i, 0); const row = []; for (let c = 0; c < tw; c++) row.push(rangeGet(T, i, c)); return mkArr([row]); }
    if (th === 1) return rangeGet(T, 0, i);
    const out = [];
    for (let r = 0; r < th; r++) out.push([rangeGet(T, r, i)]);
    return mkArr(out);
  };
  FN.XMATCH = (args, ev) => {
    if (!need(args, 2, 4)) return ERR.VALUE;
    const needle = arg(args, 0, ev, null);
    if (isErr(needle)) return needle;
    const L = rngArg(args[1], ev);
    if (isErr(L)) return L;
    const mode = toNum(arg(args, 2, ev, 0)), search = toNum(arg(args, 3, ev, 1));
    if (isErr(mode)) return mode; if (isErr(search)) return search;
    const [lh, lw] = dimsOf(L);
    if (lh !== 1 && lw !== 1) return ERR.VALUE;
    const i = xfind(L, needle === null ? "" : needle, Math.trunc(mode), search);
    return i < 0 ? ERR.NA : i + 1;
  };

  // dynamic arrays: their results spill into the cells around the formula
  const truthy = (x) => (isErr(x) ? x : toBool(x === null ? false : x));
  FN.FILTER = (args, ev) => {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const A = gridArg(args[0], ev);
    if (isErr(A)) return A;
    if (args[1].k === "blank") return ERR.VALUE;
    const I0 = ev(args[1]);
    if (isErr(I0)) return I0;
    const I = gridOf(asRange(I0));
    if (!I) return ERR.NUM;
    const hh = A.length, ww = A[0].length, ih = I.length, iw = I[0].length;
    let out;
    if (iw === 1 && ih === hh) {
      out = [];
      for (let r = 0; r < hh; r++) { const b = truthy(I[r][0]); if (isErr(b)) return b; if (b) out.push(A[r]); }
    } else if (ih === 1 && iw === ww) {
      const cols = [];
      for (let c = 0; c < ww; c++) { const b = truthy(I[0][c]); if (isErr(b)) return b; if (b) cols.push(c); }
      out = cols.length ? A.map((row) => cols.map((c) => row[c])) : [];
    } else return ERR.VALUE;
    if (!out.length) return args.length > 2 && args[2].k !== "blank" ? ev(args[2]) : ERR.CALC;
    return arrOut(out);
  };
  /** SORT's order: numbers, then text, then TRUE/FALSE, then errors; empty cells last in either direction. */
  const sortKey = (a, b, dir) => {
    const ea = a === null || a === "", eb = b === null || b === "";
    if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;
    const ra = isErr(a) ? 4 : typeRank(a), rb = isErr(b) ? 4 : typeRank(b);
    if (ra !== rb) return (ra - rb) * dir;
    return ra === 4 ? 0 : compare(a, b) * dir;
  };
  FN.SORT = (args, ev) => {
    if (!need(args, 1, 4)) return ERR.VALUE;
    const A = gridArg(args[0], ev);
    if (isErr(A)) return A;
    const idx = toNum(arg(args, 1, ev, 1)), ord = toNum(arg(args, 2, ev, 1)), byCol = toBool(arg(args, 3, ev, false));
    for (const x of [idx, ord, byCol]) if (isErr(x)) return x;
    if (ord !== 1 && ord !== -1) return ERR.VALUE;
    const M = byCol ? transpose(A) : A;
    const k = Math.trunc(idx) - 1;
    if (k < 0 || k >= M[0].length) return ERR.VALUE;
    const ix = M.map((_, i) => i).sort((x, y) => sortKey(M[x][k], M[y][k], ord) || x - y);
    const out = ix.map((i) => M[i]);
    return arrOut(byCol ? transpose(out) : out);
  };
  FN.SORTBY = (args, ev) => {
    if (args.length < 2) return ERR.VALUE;
    const A = gridArg(args[0], ev);
    if (isErr(A)) return A;
    const keys = [];
    for (let i = 1; i < args.length; i += 2) {
      const K = gridArg(args[i], ev);
      if (isErr(K)) return K;
      const o = i + 1 < args.length ? toNum(arg(args, i + 1, ev, 1)) : 1;
      if (isErr(o)) return o;
      if (o !== 1 && o !== -1) return ERR.VALUE;
      const down = K[0].length === 1 && K.length === A.length, across = !down && K.length === 1 && K[0].length === A[0].length;
      if (!down && !across) return ERR.VALUE;
      keys.push({ v: down ? K.map((r) => r[0]) : K[0], o, down });
    }
    if (keys.some((k) => k.down !== keys[0].down)) return ERR.VALUE;
    const M = keys[0].down ? A : transpose(A);
    const ix = M.map((_, i) => i).sort((x, y) => { for (const k of keys) { const d = sortKey(k.v[x], k.v[y], k.o); if (d) return d; } return x - y; });
    const out = ix.map((i) => M[i]);
    return arrOut(keys[0].down ? out : transpose(out));
  };
  FN.UNIQUE = (args, ev) => {
    if (!need(args, 1, 3)) return ERR.VALUE;
    const A = gridArg(args[0], ev);
    if (isErr(A)) return A;
    const byCol = toBool(arg(args, 1, ev, false)), once = toBool(arg(args, 2, ev, false));
    if (isErr(byCol)) return byCol; if (isErr(once)) return once;
    const M = byCol ? transpose(A) : A;
    const keyOf = (row) => row.map((v) => (v === null ? "\u0000" : typeof v === "string" ? "s" + v.toLowerCase() : typeof v === "number" ? "n" + v : typeof v === "boolean" ? "b" + v : "e" + v.code)).join("\u0001");
    const count = new Map(), first = [];
    for (const row of M) { const k = keyOf(row); const n = count.get(k); if (n === undefined) { count.set(k, 1); first.push([k, row]); } else count.set(k, n + 1); }
    const out = first.filter(([k]) => !once || count.get(k) === 1).map(([, row]) => row);
    if (!out.length) return ERR.CALC;
    return arrOut(byCol ? transpose(out) : out);
  };
  FN.SEQUENCE = (args, ev) => {
    if (!need(args, 1, 4)) return ERR.VALUE;
    const rows = toNum(arg(args, 0, ev, 1)), cols = toNum(arg(args, 1, ev, 1)), start = toNum(arg(args, 2, ev, 1)), step = toNum(arg(args, 3, ev, 1));
    for (const x of [rows, cols, start, step]) if (isErr(x)) return x;
    const h = Math.trunc(rows), w = Math.trunc(cols);
    if (h < 1 || w < 1) return ERR.CALC;
    if (h * w > ARR_MAX) return ERR.NUM;
    const out = new Array(h);
    for (let r = 0; r < h; r++) { const row = out[r] = new Array(w); for (let c = 0; c < w; c++) row[c] = Number((start + step * (r * w + c)).toPrecision(15)); }
    return arrOut(out);
  };
  FN.TRANSPOSE = (args, ev) => { if (!need(args, 1, 1)) return ERR.VALUE; const A = gridArg(args[0], ev); return isErr(A) ? A : arrOut(transpose(A)); };
  const stack = (across) => (args, ev) => {
    if (!args.length) return ERR.VALUE;
    const parts = [];
    for (const a of args) { const G = gridArg(a, ev); if (isErr(G)) return G; parts.push(across ? transpose(G) : G); }
    const w = Math.max(...parts.map((p) => p[0].length));
    const rows = [];
    for (const p of parts) for (const row of p) { rows.push(row.length < w ? row.concat(new Array(w - row.length).fill(ERR.NA)) : row); if (rows.length * w > ARR_MAX) return ERR.NUM; }
    return arrOut(across ? transpose(rows) : rows);
  };
  FN.VSTACK = stack(false);
  FN.HSTACK = stack(true);

  /** TEXT's format codes: 0 # ? , . % and quoted or escaped text for numbers; y m d h s AM/PM for dates and times. */
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function fmtCode(v, code) {
    if (code.length > 255) return ERR.VALUE;
    const secs = [];
    let cur = "", q = false;
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === "\\" && !q) { cur += ch + (code[i + 1] || ""); i++; continue; }
      if (ch === '"') q = !q;
      if (ch === ";" && !q) { secs.push(cur); cur = ""; continue; }
      cur += ch;
    }
    secs.push(cur);
    let sec = secs[0], x = v, signed = true;
    if (v < 0 && secs.length > 1 && secs[1] !== "") { sec = secs[1]; x = -v; signed = false; }
    else if (v === 0 && secs.length > 2 && secs[2] !== "") sec = secs[2];
    const toks = [];
    let lit = "";
    const flush = () => { if (lit) { toks.push({ k: "lit", s: lit }); lit = ""; } };
    for (let i = 0; i < sec.length;) {
      const ch = sec[i], rest = sec.slice(i, i + 12);
      let m;
      if (ch === '"') { const j = sec.indexOf('"', i + 1); lit += sec.slice(i + 1, j < 0 ? sec.length : j); i = j < 0 ? sec.length : j + 1; continue; }
      if (ch === "\\") { lit += sec[i + 1] || ""; i += 2; continue; }
      if (ch === "_") { lit += " "; i += 2; continue; }
      if (ch === "*") { i += 2; continue; }
      if (ch === "[") { const j = sec.indexOf("]", i); i = j < 0 ? sec.length : j + 1; continue; }
      if ((m = /^(am\/pm|a\/p)/i.exec(rest))) { flush(); toks.push({ k: "ap", s: m[0] }); i += m[0].length; continue; }
      if ((m = /^(y+|m+|d+|h+|s+)/i.exec(rest))) { flush(); toks.push({ k: "dt", s: m[0].toLowerCase() }); i += m[0].length; continue; }
      if ((m = /^[0#?][0#?,.]*/.exec(sec.slice(i))) || (ch === "." && (m = /^\.[0#?]+/.exec(sec.slice(i))))) { flush(); toks.push({ k: "num", s: m[0] }); i += m[0].length; continue; }
      if (ch === "%") { flush(); toks.push({ k: "pct" }); i++; continue; }
      if (ch === "@") { flush(); toks.push({ k: "at" }); i++; continue; }
      lit += ch; i++;
    }
    flush();
    if (toks.some((t) => t.k === "dt" || t.k === "ap")) {
      const p = serialParts(x);
      if (!p || x < 0) return ERR.VALUE;
      const ap = toks.some((t) => t.k === "ap");
      const dw = dayOfWeek(x);
      const dts = toks.filter((t) => t.k === "dt");
      let out = "";
      for (const t of toks) {
        if (t.k === "lit") out += t.s;
        else if (t.k === "num") out += t.s;
        else if (t.k === "pct") out += "%";
        else if (t.k === "ap") { const pm = p.hh >= 12; out += t.s.length > 3 ? (pm ? "PM" : "AM") : pm ? "P" : "A"; }
        else if (t.k === "dt") {
          const s = t.s, c = s[0], n = s.length;
          if (c === "y") out += n <= 2 ? p2(p.y % 100) : String(p.y);
          else if (c === "d") out += n === 1 ? p.d : n === 2 ? p2(p.d) : n === 3 ? DAY_NAMES[dw].slice(0, 3) : DAY_NAMES[dw];
          else if (c === "h") { const hr = ap ? ((p.hh + 11) % 12) + 1 : p.hh; out += n === 1 ? hr : p2(hr); }
          else if (c === "s") out += n === 1 ? p.ss : p2(p.ss);
          else {
            const j = dts.indexOf(t), prev = dts[j - 1], next = dts[j + 1];
            const minute = n <= 2 && ((prev && prev.s[0] === "h") || (next && next.s[0] === "s"));
            if (minute) out += n === 1 ? p.mm : p2(p.mm);
            else out += n === 1 ? p.m : n === 2 ? p2(p.m) : n === 3 ? MONTHS[p.m - 1] : n === 5 ? MONTH_NAMES[p.m - 1][0] : MONTH_NAMES[p.m - 1];
          }
        }
      }
      return out;
    }
    const pats = toks.filter((t) => t.k === "num");
    if (!pats.length) return toks.map((t) => (t.k === "lit" ? t.s : t.k === "at" ? fmtGeneral(v) : t.k === "pct" ? "%" : "")).join("");
    let n = x;
    if (toks.some((t) => t.k === "pct")) n *= 100;
    const pat = pats[0].s, dot = pat.indexOf(".");
    const ip = dot < 0 ? pat : pat.slice(0, dot), fp = dot < 0 ? "" : pat.slice(dot + 1).replace(/,/g, "");
    const scale = /[0#?](,+)$/.exec(ip);
    if (scale) n /= Math.pow(1000, scale[1].length);
    const dec = fp.replace(/[^0#?]/g, "").length, minDec = (fp.match(/0/g) || []).length, minInt = (ip.match(/0/g) || []).length;
    const group = /[0#?],[0#?]/.test(ip);
    const neg = n < 0 && signed;
    let [ii, ff = ""] = roundHalfAway(Math.abs(n), dec).toFixed(dec).split(".");
    while (ff.length > minDec && ff.endsWith("0")) ff = ff.slice(0, -1);
    if (ii === "0" && minInt === 0) ii = "";
    ii = ii.padStart(minInt, "0");
    if (group) ii = ii.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const numTxt = ii + (dot >= 0 ? "." + ff : "");
    let first = true;
    const out = toks.map((t) => (t.k === "lit" ? t.s : t.k === "pct" ? "%" : t.k === "at" ? fmtGeneral(v) : t.k === "num" ? (first ? ((first = false), numTxt) : t.s) : "")).join("");
    return neg && /[1-9]/.test(numTxt) ? "-" + out : out;
  }
  const FN_NAMES = Object.keys(FN).sort();
  /** What each function takes and does, for the formula suggestions and argument hints. [arguments, description] */
  const FN_SIG = {
    ABS: ["number", "The number without its sign."], AND: ["logical1, [logical2], …", "TRUE when every argument is TRUE."],
    AVERAGE: ["number1, [number2], …", "The mean of the numbers."], AVERAGEIF: ["range, criteria, [average_range]", "The mean of the cells that meet a condition."],
    AVERAGEIFS: ["average_range, criteria_range1, criteria1, …", "The mean of the cells that meet every condition."],
    CEILING: ["number, [significance]", "Rounds up to a multiple of significance."], "CEILING.MATH": ["number, [significance]", "Rounds up to a multiple of significance."],
    CHAR: ["number", "The character with that code (1 to 255)."], CHOOSE: ["index, value1, [value2], …", "The value at the position index."],
    CLEAN: ["text", "The text without control characters."], CODE: ["text", "The code of the first character."],
    COLUMN: ["[reference]", "The column number of a reference, or of this cell."], COLUMNS: ["range", "How many columns a range has."],
    CONCAT: ["text1, [text2], …", "Joins texts and ranges."], CONCATENATE: ["text1, [text2], …", "Joins texts."],
    COUNT: ["value1, [value2], …", "How many numbers there are."], COUNTA: ["value1, [value2], …", "How many cells are not empty."],
    COUNTBLANK: ["range", "How many cells are empty."], COUNTIF: ["range, criteria", "How many cells meet a condition."],
    COUNTIFS: ["criteria_range1, criteria1, …", "How many rows meet every condition."],
    DATE: ["year, month, day", "A date from its parts."], DATEDIF: ["start_date, end_date, unit", "Days (\"D\"), months (\"M\") or years (\"Y\") between dates."],
    DATEVALUE: ["date_text", "The date a text names."], DAY: ["date", "The day of the month."], DAYS: ["end_date, start_date", "Days between two dates."],
    EDATE: ["start_date, months", "The same day some months later or earlier."], EOMONTH: ["start_date, months", "The last day of a month some months away."],
    EXACT: ["text1, text2", "TRUE when two texts match exactly, case included."], EXP: ["number", "e raised to a power."],
    FACT: ["number", "The factorial."], FALSE: ["", "The logical value FALSE."],
    FILTER: ["array, include, [if_empty]", "The rows (or columns) where include is TRUE. Spills."],
    FIND: ["find_text, within_text, [start]", "Where a text starts (case-sensitive)."], FLOOR: ["number, [significance]", "Rounds down to a multiple of significance."],
    "FLOOR.MATH": ["number, [significance]", "Rounds down to a multiple of significance."],
    HLOOKUP: ["lookup, range, row_index, [approximate]", "Looks across the first row, returns from another row."],
    HOUR: ["time", "The hour (0 to 23)."], HSTACK: ["array1, [array2], …", "Arrays side by side. Spills."],
    IF: ["condition, value_if_true, [value_if_false]", "One value or another, depending on a condition."],
    IFERROR: ["value, value_if_error", "The value, or another when it is an error."], IFNA: ["value, value_if_na", "The value, or another when it is #N/A."],
    IFS: ["condition1, value1, [condition2, value2], …", "The value of the first condition that is TRUE."],
    INDEX: ["range, row, [column]", "The value at a row and column of a range."], INT: ["number", "Rounds down to a whole number."],
    ISBLANK: ["value", "TRUE when the cell is empty."], ISERR: ["value", "TRUE for any error except #N/A."], ISERROR: ["value", "TRUE for any error."],
    ISEVEN: ["number", "TRUE for an even number."], ISLOGICAL: ["value", "TRUE for TRUE or FALSE."], ISNA: ["value", "TRUE for #N/A."],
    ISNONTEXT: ["value", "TRUE when the value is not text."], ISNUMBER: ["value", "TRUE for a number."], ISODD: ["number", "TRUE for an odd number."],
    ISTEXT: ["value", "TRUE for text."], LARGE: ["range, k", "The k-th largest number."], LEFT: ["text, [count]", "The first characters of a text."],
    LEN: ["text", "How many characters a text has."], LN: ["number", "The natural logarithm."], LOG: ["number, [base]", "The logarithm (base 10 unless given)."],
    LOG10: ["number", "The base-10 logarithm."], LOWER: ["text", "The text in lower case."],
    MATCH: ["lookup, range, [match_type]", "The position of a value in a row or column."], MAX: ["number1, [number2], …", "The largest number."],
    MAXIFS: ["max_range, criteria_range1, criteria1, …", "The largest number among the rows that meet every condition."],
    MEDIAN: ["number1, [number2], …", "The middle number."], MID: ["text, start, count", "Characters from the middle of a text."],
    MIN: ["number1, [number2], …", "The smallest number."], MINIFS: ["min_range, criteria_range1, criteria1, …", "The smallest number among the rows that meet every condition."],
    MINUTE: ["time", "The minute (0 to 59)."], MOD: ["number, divisor", "The remainder of a division."], MODE: ["number1, [number2], …", "The most frequent number."],
    "MODE.SNGL": ["number1, [number2], …", "The most frequent number."], MONTH: ["date", "The month (1 to 12)."],
    MROUND: ["number, multiple", "Rounds to the nearest multiple."], N: ["value", "The value as a number."], NA: ["", "The #N/A error."],
    NETWORKDAYS: ["start_date, end_date, [holidays]", "Working days (Monday to Friday) between two dates."],
    NOT: ["logical", "The opposite of a logical value."], NOW: ["", "The date and time now."], OR: ["logical1, [logical2], …", "TRUE when any argument is TRUE."],
    PERCENTILE: ["range, k", "The k-th percentile (k from 0 to 1)."], "PERCENTILE.INC": ["range, k", "The k-th percentile (k from 0 to 1)."],
    PI: ["", "The number π."], POWER: ["number, power", "A number raised to a power."], PRODUCT: ["number1, [number2], …", "Multiplies the numbers."],
    PROPER: ["text", "Each word with a capital first letter."], QUARTILE: ["range, quart", "A quartile (0 to 4)."], "QUARTILE.INC": ["range, quart", "A quartile (0 to 4)."],
    QUOTIENT: ["numerator, denominator", "The whole part of a division."], RAND: ["", "A random number from 0 to 1."],
    RANDBETWEEN: ["bottom, top", "A random whole number between two numbers."], RANK: ["number, range, [ascending]", "The rank of a number in a list."],
    "RANK.EQ": ["number, range, [ascending]", "The rank of a number in a list."], REPT: ["text, times", "The text repeated."],
    RIGHT: ["text, [count]", "The last characters of a text."], ROUND: ["number, digits", "Rounds to a number of digits."],
    ROUNDDOWN: ["number, digits", "Rounds toward zero."], ROUNDUP: ["number, digits", "Rounds away from zero."],
    ROW: ["[reference]", "The row number of a reference, or of this cell."], ROWS: ["range", "How many rows a range has."],
    SEARCH: ["find_text, within_text, [start]", "Where a text starts (any case; * and ? match)."], SECOND: ["time", "The second (0 to 59)."],
    SEQUENCE: ["rows, [columns], [start], [step]", "A grid of numbers in sequence. Spills."], SIGN: ["number", "1, 0 or -1 by the sign."],
    SMALL: ["range, k", "The k-th smallest number."], SORT: ["array, [sort_index], [sort_order], [by_col]", "The array sorted (order 1 up, -1 down). Spills."],
    SORTBY: ["array, by_array1, [order1], …", "The array sorted by other arrays. Spills."], SQRT: ["number", "The square root."],
    STDEV: ["number1, [number2], …", "Standard deviation of a sample."], "STDEV.S": ["number1, [number2], …", "Standard deviation of a sample."],
    STDEVP: ["number1, [number2], …", "Standard deviation of a population."], "STDEV.P": ["number1, [number2], …", "Standard deviation of a population."],
    SUBSTITUTE: ["text, old_text, new_text, [instance]", "Replaces text with other text."], SUM: ["number1, [number2], …", "Adds the numbers."],
    SUMIF: ["range, criteria, [sum_range]", "Adds the cells that meet a condition."], SUMIFS: ["sum_range, criteria_range1, criteria1, …", "Adds the rows that meet every condition."],
    SUMPRODUCT: ["array1, [array2], …", "Multiplies the arrays item by item and adds the products."], SUMSQ: ["number1, [number2], …", "Adds the squares."],
    SWITCH: ["expression, value1, result1, …, [default]", "The result of the first value that matches."],
    TEXT: ["value, format", "A number as text in a format such as \"0.00\" or \"yyyy-mm-dd\"."], TEXTAFTER: ["text, delimiter, [instance]", "The text after a delimiter."],
    TEXTBEFORE: ["text, delimiter, [instance]", "The text before a delimiter."], TEXTJOIN: ["delimiter, ignore_empty, text1, …", "Joins texts and ranges with a delimiter."],
    TEXTSPLIT: ["text, col_delimiter, [row_delimiter], [ignore_empty]", "Splits text into cells. Spills."],
    TIME: ["hour, minute, second", "A time from its parts."], TODAY: ["", "Today's date."], TRANSPOSE: ["array", "Rows become columns. Spills."],
    TRIM: ["text", "The text without extra spaces."], TRUE: ["", "The logical value TRUE."], TRUNC: ["number, [digits]", "Cuts off the decimals."],
    UNICHAR: ["number", "The Unicode character with that code."], UNICODE: ["text", "The Unicode code of the first character."],
    UNIQUE: ["array, [by_col], [exactly_once]", "The distinct rows of an array. Spills."], UPPER: ["text", "The text in capitals."],
    VALUE: ["text", "The number a text shows."], VAR: ["number1, [number2], …", "Variance of a sample."], "VAR.S": ["number1, [number2], …", "Variance of a sample."],
    VARP: ["number1, [number2], …", "Variance of a population."], "VAR.P": ["number1, [number2], …", "Variance of a population."],
    VLOOKUP: ["lookup, range, column_index, [approximate]", "Looks down the first column, returns from another column."],
    VSTACK: ["array1, [array2], …", "Arrays one under another. Spills."], WEEKDAY: ["date, [type]", "The day of the week (1 Sunday to 7 Saturday)."],
    WEEKNUM: ["date, [type]", "The week of the year."], WORKDAY: ["start_date, days, [holidays]", "The working day some working days away."],
    XLOOKUP: ["lookup, lookup_array, return_array, [if_not_found], [match_mode], [search_mode]", "Finds a value in one range and returns from another."],
    XMATCH: ["lookup, lookup_array, [match_mode], [search_mode]", "The position of a value in a range."],
    XOR: ["logical1, [logical2], …", "TRUE when an odd number of arguments are TRUE."], YEAR: ["date", "The year."],
  };

  /** Functions that take 3-D references (Jan:Mar!B2), as in Excel: each sheet's range becomes one more argument. */
  const FN3D = new Set(["SUM", "AVERAGE", "AVERAGEA", "COUNT", "COUNTA", "COUNTBLANK", "MAX", "MAXA", "MIN", "MINA", "PRODUCT", "STDEV", "STDEV.S", "STDEV.P", "STDEVA", "STDEVP", "VAR", "VAR.S", "VAR.P", "VARA", "VARP", "MEDIAN", "SUMSQ", "LARGE", "SMALL", "MODE", "MODE.SNGL"]);
  /** The sheets a 3-D reference spans, in workbook order (either end may come first); null when a sheet is missing. */
  function sheetsBetween(book, a, b) {
    const i = book.sheets.indexOf(book.sheetByName(a)), j = book.sheets.indexOf(book.sheetByName(b));
    if (i < 0 || j < 0) return null;
    return book.sheets.slice(Math.min(i, j), Math.max(i, j) + 1);
  }
  /** Evaluate a parsed formula. X: { book, sheet (the formula's own), now }. */
  function evaluate(ast, X) {
    const sheetOf = (name) => (name === null ? X.sheet : X.book.sheetByName(name));
    let nameDepth = 0;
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
        case "name": {
          const N = X.book.names && X.book.names.get(n.v);
          if (!N || !N.ast) return ERR.NAME;
          if (nameDepth > 16) return ERR.CIRC;
          nameDepth++;
          try {
            // a name for one cell reads like a one-cell range, so SUM(Total) skips text as SUM(B9) does
            const a = N.ast.k === "ref" ? { k: "rng", sh: N.ast.sh, r0: N.ast.r, c0: N.ast.c, r1: N.ast.r, c1: N.ast.c } : N.ast;
            return ev(a);
          } finally { nameDepth--; }
        }
        case "ref3": return ERR.VALUE; // only inside SUM, AVERAGE, COUNT and the like
        case "neg": case "pct": {
          const A = ev(n.a);
          const one = (x) => { const v = toNum(x); return isErr(v) ? v : n.k === "neg" ? -v : v / 100; };
          return isMulti(A) ? zipN([A], one) : one(scalar(A));
        }
        case "fn": {
          const f = FN[n.name];
          if (!f) return ERR.NAME;
          let args = n.args;
          if (args.some((a) => a.k === "ref3")) {
            if (!FN3D.has(n.name)) return ERR.VALUE;
            const out = [];
            for (const a of args) {
              if (a.k !== "ref3") { out.push(a); continue; }
              const list = sheetsBetween(X.book, a.sh, a.sh2);
              if (!list) return ERR.REF;
              for (const sh of list) out.push({ k: "rng", sh: sh.name, r0: a.r0, c0: a.c0, r1: a.r1, c1: a.c1 });
            }
            args = out;
          }
          return f(args, ev, X);
        }
        case "bin": {
          const A = ev(n.a);
          if (isErr(A)) return A;
          const B = ev(n.b);
          if (isMulti(A) || isMulti(B)) return zipN([A, B], (a, b) => (isErr(a) ? a : isErr(b) ? b : binop(n.op, a, b)));
          const a = scalar(A);
          if (isErr(a)) return a;
          const b = scalar(B);
          if (isErr(b)) return b;
          return binop(n.op, a, b);
        }
        default: return ERR.VALUE;
      }
    };
    const v0 = ev(ast);
    if (X.arrays && isMulti(v0)) return v0; // the caller spills it
    const v = scalar(v0);
    return v === null ? 0 : v;
  }
  function binop(op, a, b) {
    switch (op) {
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
        switch (op) {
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

  /* ================================================================ the workbook */
  // A sheet: rows[r][c] holds the shown value (a formula's last result). fx: Map<key, F> holds formulas,
  // st: Map<key, style> styles ({ b: 1, al: "l"|"c"|"r", fmt }). colW: column widths in px (sparse).
  // A style is a frozen, shared object (one per distinct look, never one per cell):
  //   b i u sk  bold, italic, underline, strikethrough (0/1)      al  "l" | "c" | "r" horizontal alignment
  //   va  "t" | "m" | "b" vertical alignment                       wr  wrap text (0/1)
  //   fg  text colour "#rrggbb" ("" = automatic)                   bg  fill colour "#rrggbb" ("" = none)
  //   sz  font size in points (0 = the default, 11)                bd  borders: the sides "trbl" in that order, each followed by
  //   fmt number format                                                its line when it is not thin: "t2rb6" = top medium, right thin, bottom double
  // Lines (BD_LINES, named as OOXML names them): 1 thin, 2 medium, 3 thick, 4 dashed, 5 dotted, 6 double, 7 dashDot, 8 dashDotDot, 9 mediumDashed,
  // 10 mediumDashDot, 11 slantDashDot, 12 mediumDashDotDot, 13 hair. A line is written after its side as one character of BD_CODE (2…9, then A…D):
  // "t2rb6" = top medium, right thin, bottom double. The sides are t r b l, then u and d for the two diagonals (up: bottom-left to
  // top-right, down: top-left to bottom-right): "tu7" = top thin and an up diagonal dash-dot. Sessions saved before line styles hold plain
  // sides ("trbl"), which read as thin. A border's colour follows the text colour (fg), or is automatic (black) when there is none, unless
  //   bk  names one: border colours, a side letter then six hex digits each ("trff0000b1f6cb0": top red, bottom blue; a side that has no colour follows the text colour).
  //       Sessions saved before border colours have no bk and load as they were. A colour equal to what automatic gives (the text colour, else black) is not kept.
  const STYLE_CACHE = new Map();
  const BD_SIDES = "trblud";
  const BD_CODE = "123456789ABCD";
  const BD_LINES = ["", "thin", "medium", "thick", "dashed", "dotted", "double", "dashDot", "dashDotDot", "mediumDashed", "mediumDashDot", "slantDashDot", "mediumDashDotDot", "hair"];
  const BD_NAMES = ["", "Thin", "Medium", "Thick", "Dashed", "Dotted", "Double", "Dash-dot", "Dash-dot-dot", "Medium dashed", "Medium dash-dot", "Slant dash-dot", "Medium dash-dot-dot", "Hair"];
  const BD_MAX = BD_LINES.length - 1;
  /** The line on one side of a bd string: 0 for none, else 1–13. */
  const bdLine = (bd, ch) => { const i = bd ? bd.indexOf(ch) : -1; if (i < 0) return 0; const n = BD_CODE.indexOf(bd[i + 1]) + 1; return n >= 2 ? n : 1; };
  /** A bd string from the line on each side (0 none, 1–13), in the canonical order; u and d are the diagonals. */
  const bdOf = (t, r, b, l, u, d) => { let o = ""; for (const [ch, n] of [["t", t], ["r", r], ["b", b], ["l", l], ["u", u], ["d", d]]) { const k = Math.trunc(Number(n)) || 0; if (k >= 1 && k <= BD_MAX) o += k === 1 ? ch : ch + BD_CODE[k - 1]; } return o; };
  /** Any bd-like text (a session, a paste) as the canonical string: unknown characters are dropped, a missing line is thin. */
  const normBd = (s) => {
    if (!s) return "";
    const t = String(s).slice(0, 48);
    const lv = { t: 0, r: 0, b: 0, l: 0, u: 0, d: 0 };
    let side = "";
    for (const ch of t) {
      if (BD_SIDES.includes(ch)) { side = ch; if (!lv[ch]) lv[ch] = 1; }
      else if (side && BD_CODE.includes(ch)) { lv[side] = BD_CODE.indexOf(ch) + 1; side = ""; }
      else side = "";
    }
    return bdOf(lv.t, lv.r, lv.b, lv.l, lv.u, lv.d);
  };
  /** Border colours as the canonical string: side letters (BD_SIDES order) each followed by six hex digits. Only sides that have a line in `bd` keep a colour. */
  const normBk = (s, bd) => {
    if (!s || typeof s !== "string") return "";
    const t = s.slice(0, 42), got = {};
    for (let i = 0; i + 7 <= t.length; i += 7) {
      const ch = t[i], hx = t.slice(i + 1, i + 7).toLowerCase();
      if (BD_SIDES.includes(ch) && /^[0-9a-f]{6}$/.test(hx) && bdLine(bd, ch) && !got[ch]) got[ch] = hx;
    }
    let o = "";
    for (const ch of BD_SIDES) if (got[ch]) o += ch + got[ch];
    return o;
  };
  /** The colour ("#rrggbb") of one side in a bk string, or "" when that side follows the text colour. */
  const bkColor = (bk, ch) => { if (!bk) return ""; for (let i = 0; i + 7 <= bk.length; i += 7) if (bk[i] === ch) return `#${bk.slice(i + 1, i + 7)}`; return ""; };
  /** A bk string from a colour ("#rrggbb" or "") per side, in the canonical order (t r b l u d). */
  const bkOf = (t, r, b, l, u, d) => { let o = ""; for (const [ch, c] of [["t", t], ["r", r], ["b", b], ["l", l], ["u", u], ["d", d]]) { const h = typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c.slice(1).toLowerCase() : ""; if (h) o += ch + h; } return o; };
  /** What an imported colour keeps: nothing when it is what automatic gives anyway (the text colour, else black), else "#rrggbb". */
  const bdKeep = (c, fg) => (c && c !== (fg || "#000000") ? c : "");
  const normHex = (v) => {
    const t = typeof v === "string" ? v.trim() : "";
    if (/^#[0-9a-f]{6}$/i.test(t)) return t.toLowerCase();
    const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(t);
    return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase() : "";
  };
  /** A gradient fill, canonical: "l<degree>" (linear, clockwise from left-to-right) or "p<left>,<right>,<top>,<bottom>" (path: the
   *  stops grow outward from that inner box), then ";<hex>@<position>" per stop (2–8 stops, positions 0–1, ascending). "" when invalid. */
  const normGd = (v) => {
    if (typeof v !== "string" || v.length > 400) return "";
    const parts = v.split(";");
    const head = parts.shift();
    const num = (x, lo, hi) => { const n = Number(x); return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 1000) / 1000 : null; };
    let h;
    if (/^l/.test(head)) { const d = num(head.slice(1), -3600, 3600); if (d === null) return ""; h = `l${((d % 360) + 360) % 360}`; }
    else if (/^p/.test(head)) { const q = head.slice(1).split(",").map((x) => num(x, 0, 1)); if (q.length !== 4 || q.some((x) => x === null)) return ""; h = `p${q.join(",")}`; }
    else return "";
    const stops = [];
    for (const t of parts.slice(0, 8)) { const m = /^(#[0-9a-f]{6})@([\d.]+)$/i.exec(t); const pos = m ? num(m[2], 0, 1) : null; if (pos === null) return ""; if (stops.length && pos < stops[stops.length - 1][1]) return ""; stops.push([m[1].toLowerCase(), pos]); }
    return stops.length >= 2 ? `${h};${stops.map(([c, q]) => `${c}@${q}`).join(";")}` : "";
  };
  /** A parsed gradient: { kind: "l", deg } or { kind: "p", box: [l, r, t, b] }, with stops [[hex, pos]]. */
  const gdParse = (gd) => {
    const parts = gd.split(";"), head = parts.shift();
    const stops = parts.map((t) => { const [c, q] = t.split("@"); return [c, Number(q)]; });
    return head[0] === "l" ? { kind: "l", deg: Number(head.slice(1)), stops } : { kind: "p", box: head.slice(1).split(",").map(Number), stops };
  };
  /** The one colour that stands for a gradient where a single colour is all a format or a control can show: the stops' average. */
  const gdAverage = (stops) => {
    let r = 0, gg = 0, b = 0;
    for (const [c] of stops) { const n = parseInt(c.slice(1), 16); r += n >> 16; gg += (n >> 8) & 255; b += n & 255; }
    const k = stops.length || 1, hx = (x) => Math.round(x / k).toString(16).padStart(2, "0");
    return `#${hx(r)}${hx(gg)}${hx(b)}`;
  };
  /** CSS for a gradient (HTML copy): Excel's 0° runs left to right, CSS's 90°. */
  const gdCss = (gd) => {
    const g = gdParse(gd), st = g.stops.map(([c, q]) => `${c} ${Math.round(q * 1000) / 10}%`).join(", ");
    if (g.kind === "l") return `linear-gradient(${(g.deg + 90) % 360}deg, ${st})`;
    const [l, r, t, b] = g.box;
    return `radial-gradient(farthest-corner at ${Math.round(((l + r) / 2) * 100)}% ${Math.round(((t + b) / 2) * 100)}%, ${st})`;
  };
  const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24, 36];
  const DEFAULT_PT = 11;
  const normSz = (v) => { const n = Math.round(Number(v) * 2) / 2; return Number.isFinite(n) && n >= 4 && n <= 96 && n !== DEFAULT_PT ? n : 0; };
  const styleKey = (o) => `${o.b ? 1 : 0}${o.i ? 1 : 0}${o.u ? 1 : 0}${o.sk ? 1 : 0}${o.wr ? 1 : 0}|${o.al || ""}|${o.va || ""}|${normFmt(o.fmt)}|${normHex(o.fg)}|${normHex(o.bg)}|${normSz(o.sz)}|${normBd(o.bd)}|${normBk(o.bk, normBd(o.bd))}|${normHex(o.bg) ? normGd(o.gd) : ""}`;
  function style(o) {
    if (!o) return null;
    const b = o.b ? 1 : 0, i = o.i ? 1 : 0, u = o.u ? 1 : 0, sk = o.sk ? 1 : 0, wr = o.wr ? 1 : 0;
    const al = o.al === "l" || o.al === "c" || o.al === "r" ? o.al : "", va = o.va === "t" || o.va === "m" || o.va === "b" ? o.va : "";
    const fmt = normFmt(o.fmt);
    const fg = normHex(o.fg), bg = normHex(o.bg), sz = normSz(o.sz), bd = normBd(o.bd), bk = normBk(o.bk, bd), gd = bg ? normGd(o.gd) : "";
    if (!b && !i && !u && !sk && !wr && !al && !va && !fmt && !fg && !bg && !sz && !bd) return null;
    const k = `${b}${i}${u}${sk}${wr}|${al}|${va}|${fmt}|${fg}|${bg}|${sz}|${bd}|${bk}|${gd}`;
    let s = STYLE_CACHE.get(k);
    if (!s) { s = Object.freeze({ b, i, u, sk, wr, al, va, fmt, fg, bg, sz, bd, bk, gd }); STYLE_CACHE.set(k, s); if (STYLE_CACHE.size > 400000) STYLE_CACHE.clear(); }
    return s;
  }
  /** A cell that names no look of its own while its row or column has one keeps the plain look: this marker in `st`. styleAt answers null for it,
   *  so it never shows as a style; it is only there to stop the row or column look reaching the cell (and it is saved and written as such). */
  const PLAIN = Object.freeze({ b: 0, i: 0, u: 0, sk: 0, wr: 0, al: "", va: "", fmt: "", fg: "", bg: "", sz: 0, bd: "", bk: "", gd: "", plain: 1 });
  /** Caps on whole-row and whole-column styles: how many a sheet may name (a column style is one entry per column, a row style one per row). */
  const ROWCOL = { ranges: 20000, rows: 100000, cols: MAXC, work: 400000 };
  /** Merged ranges ({ r0, c0, r1, c1 }) are kept in an array; a hostile file cannot ask for more than these. */
  const MERGE_LIMIT = { count: 20000, cells: 400000 };
  /** Drop what cannot be a merge: single cells, ranges outside the grid, overlaps with an earlier one, and anything past the limits. Returns { list, dropped }. */
  function cleanMerges(raw) {
    const list = [], seen = new Set();
    let area = 0, dropped = 0;
    for (const g of raw) {
      const r0 = Math.min(g.r0, g.r1), r1 = Math.max(g.r0, g.r1), c0 = Math.min(g.c0, g.c1), c1 = Math.max(g.c0, g.c1);
      if (!(r0 >= 0 && c0 >= 0 && r1 < MAXR && c1 < MAXC) || (r0 === r1 && c0 === c1)) { dropped++; continue; }
      const a = (r1 - r0 + 1) * (c1 - c0 + 1);
      if (list.length >= MERGE_LIMIT.count || area + a > MERGE_LIMIT.cells) { dropped++; continue; }
      let clash = false;
      for (let r = r0; r <= r1 && !clash; r++) for (let c = c0; c <= c1; c++) if (seen.has(key(r, c))) { clash = true; break; }
      if (clash) { dropped++; continue; }
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) seen.add(key(r, c));
      area += a;
      list.push({ r0, c0, r1, c1 });
    }
    return { list, dropped };
  }
  /** Merges after inserting n rows (axis "r") or columns ("c") at index `at`: one that spans the insert grows, one below it moves. */
  function mergesInsert(list, axis, at, n) {
    const lo = axis + "0", hi = axis + "1", max = axis === "r" ? MAXR : MAXC;
    const out = [];
    for (const g of list) {
      const o = { ...g };
      if (o[lo] >= at) { o[lo] += n; o[hi] += n; } else if (o[hi] >= at) o[hi] += n;
      if (o[hi] >= max) { if (o[lo] >= max) continue; o[hi] = max - 1; }
      out.push(o);
    }
    return out;
  }
  /** Merges after deleting n rows/columns from `at`: one that spans the cut shrinks, one inside it goes, one that is left with a single cell is unmerged. */
  function mergesDelete(list, axis, at, n) {
    const lo = axis + "0", hi = axis + "1", end = at + n - 1;
    const out = [];
    for (const g of list) {
      const o = { ...g };
      if (o[hi] < at) { out.push(o); continue; }
      if (o[lo] > end) { o[lo] -= n; o[hi] -= n; out.push(o); continue; }
      if (o[lo] >= at && o[hi] <= end) continue;
      const nlo = o[lo] < at ? o[lo] : at, nhi = o[hi] > end ? o[hi] - n : at - 1;
      if (nhi < nlo) continue;
      o[lo] = nlo; o[hi] = nhi;
      if (o.r0 === o.r1 && o.c0 === o.c1) continue;
      out.push(o);
    }
    return out;
  }
  const sameMerges = (a, b) => a.length === b.length && a.every((g, i) => g.r0 === b[i].r0 && g.c0 === b[i].c0 && g.r1 === b[i].r1 && g.c1 === b[i].c1);
  /* Grouped rows and columns (an outline): sh.outR and sh.outC map a row or column to its level, 1 to 7. Every run of consecutive
     rows at level k or deeper is a group at level k; its summary row is the one under it (its summary column the one to its right),
     where the button that folds it sits. Folding hides its rows. The maps are replaced, never changed in place (their groups are cached). */
  const OUTLINE_MAX = 7;
  const OG_CACHE = new WeakMap();
  const NO_GROUPS = Object.freeze({ list: [], byEnd: new Map(), max: 0 });
  function outGroups(m) {
    if (!m || !m.size) return NO_GROUPS;
    let g = OG_CACHE.get(m);
    if (g) return g;
    const list = [], open = [];
    let prev = -2, max = 0;
    const closeTo = (lv) => { while (open.length > lv) { const k = open.length; list.push({ lv: k, a: open[k - 1], b: prev }); open.length--; } };
    for (const i of [...m.keys()].sort((x, y) => x - y)) {
      const lv = m.get(i);
      if (i !== prev + 1) closeTo(0);
      closeTo(lv);
      while (open.length < lv) open.push(i);
      if (lv > max) max = lv;
      prev = i;
    }
    closeTo(0);
    list.sort((x, y) => x.a - y.a || x.lv - y.lv);
    const byEnd = new Map();
    for (const q of list) { const e = byEnd.get(q.b); if (e) e.push(q); else byEnd.set(q.b, [q]); }
    g = { list, byEnd, max };
    OG_CACHE.set(m, g);
    return g;
  }
  /** A group is folded when every row (or column) of it is hidden. */
  function groupFolded(hid, q) {
    if (!hid.size || q.b - q.a + 1 > hid.size) return false;
    for (let i = q.a; i <= q.b; i++) if (!hid.has(i)) return false;
    return true;
  }
  /** An outline map from [index, level] pairs (a file or a session), checked. */
  function outlineFrom(list, max) {
    const m = new Map();
    if (Array.isArray(list)) for (const e of list) { if (m.size >= ROWCOL.rows) break; if (Array.isArray(e) && Number.isInteger(e[0]) && e[0] >= 0 && e[0] < max && Number.isInteger(e[1]) && e[1] >= 1) m.set(e[0], Math.min(OUTLINE_MAX, e[1])); }
    return m;
  }
  /** Move the keys of a Map<row, value> for a row insert (n > 0 at `at`) or delete (n < 0). */
  function shiftRowMap(m, at, n) {
    if (!m.size) return m;
    const out = new Map();
    for (const [r, v] of m) {
      if (n > 0) out.set(r >= at ? r + n : r, v);
      else { const end = at - n - 1; if (r < at) out.set(r, v); else if (r > end) out.set(r + n, v); }
    }
    return out;
  }
  /** Row or column looks (Map index -> style) after an insert (n > 0 at `at`) or a delete (n < 0): the ones in the deleted span go, the rest move. */
  const shiftLooks = (m, at, n, max) => {
    if (!m.size) return m;
    const out = shiftRowMap(m, at, n);
    for (const k of out.keys()) if (k >= max) out.delete(k);
    return out;
  };
  let sheetSeq = 0;
  class Sheet {
    constructor(name) {
      this.id = `s${Date.now().toString(36)}${(++sheetSeq).toString(36)}`;
      this.name = name;
      this.rows = [];
      this.fx = new Map();
      this.st = new Map();
      this.rowSt = new Map();   // whole-row looks: row -> style, the look of a cell that names none of its own (a row look wins over a column look)
      this.colSt = new Map();   // whole-column looks: column -> style
      this.colW = [];
      this.freeze = 0; // frozen rows at the top
      this.freezeC = 0; // frozen columns at the left
      this.filter = null;   // { cols: Map<c, Set<hidden text>>, conds: Map<c, condition> } with row 1 as the header
      this.view = null;     // Int32Array of shown rows while a filter (or hiding) leaves some out
      this.hiddenR = new Set(); // rows hidden by hand
      this.hiddenC = new Set(); // columns hidden by hand
      this.outR = new Map();    // grouped rows: row -> outline level 1..7 (see outGroups)
      this.outC = new Map();    // grouped columns
      this.cf = [];             // conditional formats, first rule first
      this.dv = [];             // validation rules (dropdown lists and checks)
      this.notes = new Map();   // cell notes: key -> plain text
      this.charts = [];         // charts over the grid
      this.pivots = [];         // pivot tables shown on this sheet (see pivotClean)
      this.merges = [];     // [{ r0, c0, r1, c1 }], never overlapping; the top-left cell holds the value
      this.rowBase = new Map(); // row heights a file set (px); only rows taller than the default
      this.rowH = new Map();    // row heights in use (px): rowBase, or taller where wrapped or large text needs it
      this.hasFit = false;      // some cell wraps or has a size, so rows may need to grow
      this.rowHVer = 0;
      this._mm = null;
      this._mv = 0;
      this._used = null;
    }
    setMerges(list) { this.merges = list; this._mm = null; this._mv++; this._used = null; }
    /** Map of every cell inside a merge (the top-left one too) to its merge. Built on demand; the limits keep it small. */
    mmap() {
      if (!this._mm) { const m = new Map(); for (const g of this.merges) for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) m.set(key(r, c), g); this._mm = m; }
      return this._mm;
    }
    mergeAt(r, c) { return this.merges.length ? this.mmap().get(key(r, c)) || null : null; }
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
    /** The look of a cell: its own, else its row's, else its column's. Nothing is created for a row or column that has a look. */
    styleAt(r, c) {
      const s = this.st.get(key(r, c));
      if (s) return s === PLAIN ? null : s;
      if (this.rowSt.size) { const rs = this.rowSt.get(r); if (rs) return rs; }
      if (this.colSt.size) { const cs = this.colSt.get(c); if (cs) return cs; }
      return null;
    }
    /** Whether a row or column look could reach the cell. */
    inherits(r, c) { return (this.rowSt.size > 0 && this.rowSt.has(r)) || (this.colSt.size > 0 && this.colSt.has(c)); }
    hasRowCol() { return this.rowSt.size > 0 || this.colSt.size > 0; }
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
      for (const g of this.merges) { rows = Math.max(rows, g.r1 + 1); cols = Math.max(cols, g.c1 + 1); }
      for (const k of this.notes.keys()) { rows = Math.max(rows, keyR(k) + 1); cols = Math.max(cols, keyC(k) + 1); }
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
      const walk = (n) => { if (!n || F.unknown) return; if (n.k === "fn" && !FN[n.name]) { F.unknown = n.name; return; } if (n.k === "name") { (F.names || (F.names = new Set())).add(n.v); return; } walk(n.a); walk(n.b); if (n.args) n.args.forEach(walk); };
      walk(F.ast);
    }
    return F;
  }

  /** Spilled arrays: F.spill { rows, cols } is the area a formula's array fills now (its own cell at the top left), F.want the area it
   *  needs (also while something blocks it and it shows #SPILL!). Book.spillers holds the formulas with an array result. */
  /* ------------------------------------------------ cell ranges as text, and rules that hold ranges (conditional formats, validation) */
  /** "A2:C9, E:E" → [{ r0, c0, r1, c1 }], or null when a part is not a range on this sheet. */
  function parseRangesText(text) {
    const parts = String(text || "").split(/[\s,;]+/).filter(Boolean);
    if (!parts.length || parts.length > 64) return null;
    const out = [];
    for (const p of parts) {
      let m = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i.exec(p);
      if (m) {
        const c0 = colIndex(m[1].toUpperCase()), r0 = +m[2] - 1, c1 = m[3] ? colIndex(m[3].toUpperCase()) : c0, r1 = m[4] ? +m[4] - 1 : r0;
        if (!(c0 >= 0 && c1 >= 0 && c0 < MAXC && c1 < MAXC && r0 >= 0 && r1 >= 0 && r0 < MAXR && r1 < MAXR)) return null;
        out.push({ r0: Math.min(r0, r1), c0: Math.min(c0, c1), r1: Math.max(r0, r1), c1: Math.max(c0, c1) });
        continue;
      }
      m = /^\$?([A-Z]{1,3}):\$?([A-Z]{1,3})$/i.exec(p);
      if (m) { const c0 = colIndex(m[1].toUpperCase()), c1 = colIndex(m[2].toUpperCase()); if (!(c0 >= 0 && c1 >= 0 && c0 < MAXC && c1 < MAXC)) return null; out.push({ r0: 0, c0: Math.min(c0, c1), r1: MAXR - 1, c1: Math.max(c0, c1) }); continue; }
      m = /^\$?(\d{1,7}):\$?(\d{1,7})$/.exec(p);
      if (m) { const r0 = +m[1] - 1, r1 = +m[2] - 1; if (!(r0 >= 0 && r1 >= 0 && r0 < MAXR && r1 < MAXR)) return null; out.push({ r0: Math.min(r0, r1), c0: 0, r1: Math.max(r0, r1), c1: MAXC - 1 }); continue; }
      return null;
    }
    return out;
  }
  function rangesText(list, sep = ", ") {
    return list.map((g) => {
      if (g.r0 === 0 && g.r1 >= MAXR - 1) return `${colName(g.c0)}:${colName(g.c1)}`;
      if (g.c0 === 0 && g.c1 >= MAXC - 1) return `${g.r0 + 1}:${g.r1 + 1}`;
      return g.r0 === g.r1 && g.c0 === g.c1 ? a1(g.r0, g.c0) : `${a1(g.r0, g.c0)}:${a1(g.r1, g.c1)}`;
    }).join(sep);
  }
  const inRanges = (list, r, c) => { for (const g of list) if (r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1) return true; return false; };
  /** Ranges after rows (axis "r") or columns are inserted (n > 0) or deleted (n < 0) at `at`; ranges wholly deleted go. */
  function shiftRanges(list, axis, at, n) {
    const out = [];
    const MAX = axis === "r" ? MAXR - 1 : MAXC - 1;
    for (const g of list) {
      let a = axis === "r" ? g.r0 : g.c0, b = axis === "r" ? g.r1 : g.c1;
      if (n > 0) { if (a >= at) a = Math.min(MAX, a + n); if (b >= at) b = Math.min(MAX, b + n); }
      else {
        const k = -n, end = at + k - 1;
        if (a >= at && b <= end) continue;
        a = a < at ? a : a > end ? a - k : at;
        b = b < at ? b : b > end ? b - k : at - 1;
        if (b < a) continue;
      }
      out.push(axis === "r" ? { ...g, r0: a, r1: b } : { ...g, c0: a, c1: b });
    }
    return out;
  }
  const hexOk = (x) => (typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x) ? x.toLowerCase() : "");
  const intIn = (x, lo, hi) => { const n = Math.trunc(+x); return Number.isFinite(n) ? clamp(n, lo, hi) : lo; };
  const cleanRanges = (a) => (Array.isArray(a) ? a : []).slice(0, 64).filter((g) => g && typeof g === "object")
    .map((g) => ({ r0: intIn(g.r0, 0, MAXR - 1), c0: intIn(g.c0, 0, MAXC - 1), r1: intIn(g.r1, 0, MAXR - 1), c1: intIn(g.c1, 0, MAXC - 1) }))
    .filter((g) => g.r0 <= g.r1 && g.c0 <= g.c1);

  /* Conditional formats: sh.cf is a list of rules, the first one that sets a property wins it. A rule:
     { ranges, t, fmt: { bg, fg, b, i, u, sk } } with t one of: gt ge lt le eq ne (a), between notBetween (a, b) on the value;
     contains notContains begins ends (text); blank notBlank; dup unique; top bottom (n, pct); above below (the average);
     formula (f, written for the top-left cell of the first range); scale (colors: 2 or 3); bar (color). */
  const CF_CMP = ["gt", "ge", "lt", "le", "eq", "ne", "between", "notBetween"];
  const CF_TEXT = ["contains", "notContains", "begins", "ends"];
  const CF_TYPES = new Set([...CF_CMP, ...CF_TEXT, "blank", "notBlank", "dup", "unique", "top", "bottom", "above", "below", "formula", "scale", "bar"]);
  const CF_MAX = 200;
  /** A rule from a file, the session or the dialog, checked and copied; null if it cannot be used. */
  function cfClean(o) {
    if (!o || typeof o !== "object" || !CF_TYPES.has(o.t)) return null;
    const ranges = cleanRanges(o.ranges);
    if (!ranges.length) return null;
    const out = { t: o.t, ranges };
    const val = (v) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.length ? v.slice(0, 255) : null);
    if (CF_CMP.includes(o.t)) {
      out.a = val(o.a);
      if (out.a === null) return null;
      if (o.t === "between" || o.t === "notBetween") { out.b = val(o.b); if (out.b === null) return null; }
    } else if (CF_TEXT.includes(o.t)) {
      out.text = typeof o.text === "string" ? o.text.slice(0, 255) : typeof o.text === "number" ? String(o.text) : "";
      if (!out.text) return null;
    } else if (o.t === "top" || o.t === "bottom") { out.n = intIn(o.n || 10, 1, 1000); out.pct = !!o.pct; }
    else if (o.t === "formula") { const f = String(o.f || "").trim().slice(0, 2000); if (!f || f === "=") return null; out.f = f.startsWith("=") ? f : `=${f}`; }
    if (o.t === "scale") { const cs = (Array.isArray(o.colors) ? o.colors : []).map(hexOk).filter(Boolean); if (cs.length < 2 || cs.length > 3) return null; out.colors = cs; }
    else if (o.t === "bar") out.color = hexOk(o.color) || "#638ec6";
    else {
      const f = o.fmt && typeof o.fmt === "object" ? o.fmt : {};
      out.fmt = { bg: hexOk(f.bg), fg: hexOk(f.fg), b: !!f.b, i: !!f.i, u: !!f.u, sk: !!f.sk };
      if (!out.fmt.bg && !out.fmt.fg && !out.fmt.b && !out.fmt.i && !out.fmt.u && !out.fmt.sk) out.fmt = { bg: "#ffc7ce", fg: "#9c0006", b: false, i: false, u: false, sk: false };
    }
    return out;
  }
  const XL_CF_OPS = { gt: "greaterThan", ge: "greaterThanOrEqual", lt: "lessThan", le: "lessThanOrEqual", eq: "equal", ne: "notEqual", between: "between", notBetween: "notBetween" };
  const xlLit = (v) => (typeof v === "number" ? numText(v) : `"${String(v).replace(/"/g, '""')}"`);
  const xlRgb = (hex) => `FF${hex.slice(1).toUpperCase()}`;
  /** One rule as an XLSX <conditionalFormatting>; dxf(fmt) gives the differential format id. */
  function cfToXlsx(rule, dxf, prio) {
    const tl = a1(rule.ranges[0].r0, rule.ranges[0].c0);
    const sq = rule.ranges.map((g) => (g.r0 === g.r1 && g.c0 === g.c1 ? a1(g.r0, g.c0) : `${a1(g.r0, g.c0)}:${a1(g.r1, g.c1)}`)).join(" ");
    const fx = (s) => `<formula>${xmlEsc(s)}</formula>`;
    const d = rule.fmt ? ` dxfId="${dxf(rule.fmt)}"` : "";
    const head = (type, extra = "") => `<cfRule type="${type}"${d} priority="${prio}"${extra}>`;
    let x;
    const t = rule.t;
    if (CF_CMP.includes(t)) x = `${head("cellIs", ` operator="${XL_CF_OPS[t]}"`)}${fx(xlLit(rule.a))}${rule.b !== undefined ? fx(xlLit(rule.b)) : ""}</cfRule>`;
    else if (t === "contains") x = `${head("containsText", ` operator="containsText" text="${xmlEsc(rule.text)}"`)}${fx(`NOT(ISERROR(SEARCH(${xlLit(rule.text)},${tl})))`)}</cfRule>`;
    else if (t === "notContains") x = `${head("notContainsText", ` operator="notContains" text="${xmlEsc(rule.text)}"`)}${fx(`ISERROR(SEARCH(${xlLit(rule.text)},${tl}))`)}</cfRule>`;
    else if (t === "begins") x = `${head("beginsWith", ` operator="beginsWith" text="${xmlEsc(rule.text)}"`)}${fx(`LEFT(${tl},LEN(${xlLit(rule.text)}))=${xlLit(rule.text)}`)}</cfRule>`;
    else if (t === "ends") x = `${head("endsWith", ` operator="endsWith" text="${xmlEsc(rule.text)}"`)}${fx(`RIGHT(${tl},LEN(${xlLit(rule.text)}))=${xlLit(rule.text)}`)}</cfRule>`;
    else if (t === "blank") x = `${head("containsBlanks")}${fx(`LEN(TRIM(${tl}))=0`)}</cfRule>`;
    else if (t === "notBlank") x = `${head("notContainsBlanks")}${fx(`LEN(TRIM(${tl}))>0`)}</cfRule>`;
    else if (t === "dup" || t === "unique") x = `${head(t === "dup" ? "duplicateValues" : "uniqueValues")}</cfRule>`;
    else if (t === "top" || t === "bottom") x = `${head("top10", ` rank="${rule.n}"${rule.pct ? ' percent="1"' : ""}${t === "bottom" ? ' bottom="1"' : ""}`)}</cfRule>`;
    else if (t === "above" || t === "below") x = `${head("aboveAverage", t === "below" ? ' aboveAverage="0"' : "")}</cfRule>`;
    else if (t === "formula") x = `${head("expression")}${fx(formulaFor(rule.f, "xlsx"))}</cfRule>`;
    else if (t === "scale") x = `<cfRule type="colorScale" priority="${prio}"><colorScale><cfvo type="min"/>${rule.colors.length === 3 ? '<cfvo type="percentile" val="50"/>' : ""}<cfvo type="max"/>${rule.colors.map((c) => `<color rgb="${xlRgb(c)}"/>`).join("")}</colorScale></cfRule>`;
    else x = `<cfRule type="dataBar" priority="${prio}"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="${xlRgb(rule.color)}"/></dataBar></cfRule>`;
    return `<conditionalFormatting sqref="${sq}">${x}</conditionalFormatting>`;
  }
  /** A differential format (<dxf>) for a rule's look. */
  function dxfXml(f) {
    const font = `${f.b ? "<b/>" : ""}${f.i ? "<i/>" : ""}${f.sk ? "<strike/>" : ""}${f.u ? "<u/>" : ""}${f.fg ? `<color rgb="${xlRgb(f.fg)}"/>` : ""}`;
    return `<dxf>${font ? `<font>${font}</font>` : ""}${f.bg ? `<fill><patternFill patternType="solid"><fgColor rgb="${xlRgb(f.bg)}"/><bgColor rgb="${xlRgb(f.bg)}"/></patternFill></fill>` : ""}</dxf>`;
  }
  /** The <dxfs> of a styles.xml: what conditional formats look like. */
  function parseDxfs(t, theme) {
    const block = /<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/.exec(t);
    if (!block) return [];
    return [...block[1].matchAll(/<dxf\b[^>]*?(?:\/>|>([\s\S]*?)<\/dxf>)/g)].slice(0, 5000).map((m) => {
      const inner = m[1] || "";
      const font = /<font\b[^>]*>([\s\S]*?)<\/font>/.exec(inner), fi = font ? font[1] : "";
      const col = /<color\b([^>]*?)\/?>/.exec(fi);
      let bg = "";
      const fill = /<fill\b[^>]*>([\s\S]*?)<\/fill>/.exec(inner);
      if (fill) { const c = /<bgColor\b([^>]*?)\/?>/.exec(fill[1]) || /<fgColor\b([^>]*?)\/?>/.exec(fill[1]); if (c) bg = xlColor(attrs(c[1]), theme); }
      return { fg: col ? xlColor(attrs(col[1]), theme) : "", bg, b: xlFlag("b", fi), i: xlFlag("i", fi), u: xlFlag("u", fi), sk: xlFlag("strike", fi) };
    });
  }
  /** A cellIs operand: a number, "text", or else null (a formula). */
  function xlLiteral(s) {
    const t = String(s).trim();
    if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return Number(t);
    const m = /^"((?:[^"]|"")*)"$/.exec(t);
    return m ? m[1].replace(/""/g, '"') : null;
  }
  /** The <conditionalFormatting> rules of a worksheet, highest priority first. */
  function readCfXlsx(xml, dxfs) {
    const found = [];
    for (const m of xml.matchAll(/<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/g)) {
      if (found.length >= CF_MAX) break;
      const ranges = parseRangesText(attrs(m[1]).sqref || "");
      if (!ranges) continue;
      const tl = a1(ranges[0].r0, ranges[0].c0);
      for (const rm of m[2].matchAll(/<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/g)) {
        const a = attrs(rm[1]), inner = rm[2] || "";
        const fs = [...inner.matchAll(/<formula>([\s\S]*?)<\/formula>/g)].map((x) => xmlUnesc(x[1]));
        const fmt = a.dxfId !== undefined && dxfs[+a.dxfId] ? dxfs[+a.dxfId] : null;
        const prio = Number.isFinite(+a.priority) ? +a.priority : 1e9;
        let rule = null;
        const op = Object.keys(XL_CF_OPS).find((k) => XL_CF_OPS[k] === a.operator);
        if (a.type === "cellIs" && op) {
          const x = fs.map(xlLiteral);
          if (x.every((v) => v !== null)) rule = { t: op, a: x[0], b: x[1] };
          else if (fs[0]) { // an operand that is a formula: the same test as a custom formula
            const sym = { gt: ">", ge: ">=", lt: "<", le: "<=", eq: "=", ne: "<>" }[op];
            rule = sym ? { t: "formula", f: `=${tl}${sym}(${fs[0]})` } : fs[1] ? { t: "formula", f: `=${op === "between" ? "" : "NOT("}AND(${tl}>=MIN(${fs[0]},${fs[1]}),${tl}<=MAX(${fs[0]},${fs[1]}))${op === "between" ? "" : ")"}` } : null;
          }
        } else if (a.type === "containsText" || a.type === "notContainsText" || a.type === "beginsWith" || a.type === "endsWith") rule = { t: { containsText: "contains", notContainsText: "notContains", beginsWith: "begins", endsWith: "ends" }[a.type], text: a.text || "" };
        else if (a.type === "containsBlanks") rule = { t: "blank" };
        else if (a.type === "notContainsBlanks") rule = { t: "notBlank" };
        else if (a.type === "duplicateValues") rule = { t: "dup" };
        else if (a.type === "uniqueValues") rule = { t: "unique" };
        else if (a.type === "top10") rule = { t: a.bottom === "1" || a.bottom === "true" ? "bottom" : "top", n: +a.rank || 10, pct: a.percent === "1" || a.percent === "true" };
        else if (a.type === "aboveAverage") rule = { t: a.aboveAverage === "0" || a.aboveAverage === "false" ? "below" : "above" };
        else if (a.type === "expression" && fs[0]) rule = { t: "formula", f: `=${fs[0]}` };
        else if (a.type === "colorScale") rule = { t: "scale", colors: [...inner.matchAll(/<color\b([^>]*?)\/?>/g)].map((c) => xlColor(attrs(c[1]), null)) };
        else if (a.type === "dataBar") { const c = /<color\b([^>]*?)\/?>/.exec(inner); rule = { t: "bar", color: c ? xlColor(attrs(c[1]), null) : "" }; }
        if (!rule) continue;
        rule.ranges = ranges;
        if (fmt) rule.fmt = fmt;
        const ok = cfClean(rule);
        if (ok) found.push([prio, found.length, ok]);
        if (found.length >= CF_MAX) break;
      }
    }
    return found.sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]);
  }
  /* Validation (sh.dv, the first rule that covers a cell decides): { ranges, t, strict, blank, drop } with t one of:
     list (items, or f: a range like =$H$2:$H$9 or =Lists!$A$1:$A$20), num, int, date, len (op, a, b), formula (f, for the first range's
     top-left cell). strict: a value that breaks the rule is refused (else a warning); blank: empty cells pass; drop: a list shows its arrow. */
  const DV_TYPES = new Set(["list", "num", "int", "date", "len", "formula"]);
  const DV_OPS = ["between", "notBetween", "eq", "ne", "gt", "lt", "ge", "le"];
  const DV_MAX = 200;
  function dvClean(o) {
    if (!o || typeof o !== "object" || !DV_TYPES.has(o.t)) return null;
    const ranges = cleanRanges(o.ranges);
    if (!ranges.length) return null;
    const out = { t: o.t, ranges, strict: o.strict !== false, blank: o.blank !== false, drop: o.drop !== false };
    if (o.t === "list") {
      if (typeof o.f === "string" && o.f.trim()) { const f = o.f.trim().slice(0, 500); out.f = f.startsWith("=") ? f : `=${f}`; }
      else { out.items = [...new Set((Array.isArray(o.items) ? o.items : []).map((x) => (typeof x === "number" ? fmtGeneral(x) : String(x ?? "")).trim().slice(0, 255)).filter(Boolean))].slice(0, 1000); if (!out.items.length) return null; }
    } else if (o.t === "formula") { const f = String(o.f || "").trim().slice(0, 2000); if (!f || f === "=") return null; out.f = f.startsWith("=") ? f : `=${f}`; }
    else {
      out.op = DV_OPS.includes(o.op) ? o.op : "between";
      const n = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
      out.a = n(o.a);
      if (out.a === null) return null;
      if (out.op === "between" || out.op === "notBetween") { out.b = n(o.b); if (out.b === null) return null; }
    }
    return out;
  }
  const XL_DV_OPS = { between: "between", notBetween: "notBetween", eq: "equal", ne: "notEqual", gt: "greaterThan", lt: "lessThan", ge: "greaterThanOrEqual", le: "lessThanOrEqual" };
  function dvToXlsx(rule) {
    const sq = rule.ranges.map((g) => (g.r0 === g.r1 && g.c0 === g.c1 ? a1(g.r0, g.c0) : `${a1(g.r0, g.c0)}:${a1(g.r1, g.c1)}`)).join(" ");
    const type = { list: "list", num: "decimal", int: "whole", date: "date", len: "textLength", formula: "custom" }[rule.t];
    let f1 = "", f2 = "";
    if (rule.t === "list") {
      if (rule.f) f1 = formulaFor(rule.f, "xlsx");
      else { // Excel holds at most 255 characters of items, separated by commas
        let txt = "";
        for (const it of rule.items) { const x = it.replace(/,/g, " ").replace(/"/g, "'"); if (txt.length + x.length + 1 > 255) break; txt += (txt ? "," : "") + x; }
        f1 = `"${txt}"`;
      }
    } else if (rule.t === "formula") f1 = formulaFor(rule.f, "xlsx");
    else { f1 = numText(rule.a); if (rule.b !== undefined) f2 = numText(rule.b); }
    const op = rule.t !== "list" && rule.t !== "formula" && rule.op !== "between" ? ` operator="${XL_DV_OPS[rule.op]}"` : "";
    return `<dataValidation type="${type}"${op}${rule.blank ? ' allowBlank="1"' : ""}${rule.t === "list" && !rule.drop ? ' showDropDown="1"' : ""}${rule.strict ? "" : ' errorStyle="warning"'} showErrorMessage="1" sqref="${sq}"><formula1>${xmlEsc(f1)}</formula1>${f2 ? `<formula2>${xmlEsc(f2)}</formula2>` : ""}</dataValidation>`;
  }
  /* Validation in ODS: a <table:content-validation> with a condition in the OpenFormula form LibreOffice writes; cells name it. */
  const ODS_DV_OP = { eq: "=", ne: "!=", gt: ">", lt: "<", ge: ">=", le: "<=" };
  function dvToOds(rule, name, sheetName) {
    const g = rule.ranges[0];
    const expr = (f) => formulaFor(f, "ods").replace(/^of:=/, "");
    let cond;
    if (rule.t === "list") cond = `cell-content-is-in-list(${rule.f ? expr(rule.f) : rule.items.map((x) => `"${x.replace(/"/g, '""')}"`).join(";")})`;
    else if (rule.t === "formula") cond = `is-true-formula(${expr(rule.f)})`;
    else {
      const lead = { num: "cell-content-is-decimal-number() and ", int: "cell-content-is-whole-number() and ", date: "cell-content-is-date() and ", len: "" }[rule.t] || "";
      const base = rule.t === "len" ? "cell-content-text-length" : "cell-content";
      if (rule.op === "between" || rule.op === "notBetween") cond = `${lead}${base}-is-${rule.op === "between" ? "between" : "not-between"}(${numText(rule.a)};${numText(rule.b)})`;
      else cond = `${lead}${base}()${ODS_DV_OP[rule.op]}${numText(rule.a)}`;
    }
    const sq = /^[A-Za-z_]\w*$/.test(sheetName) ? sheetName : `'${sheetName.replace(/'/g, "''")}'`;
    return `<table:content-validation table:name="${name}" table:condition="of:${xmlEsc(cond)}" table:allow-empty-cell="${rule.blank ? "true" : "false"}" table:base-cell-address="${xmlEsc(`${sq}.${a1(g.r0, g.c0)}`)}"${rule.t === "list" ? ` table:display-list="${rule.drop ? "unsorted" : "none"}"` : ""}><table:error-message table:message-type="${rule.strict ? "stop" : "warning"}" table:display="true"/></table:content-validation>`;
  }
  /** A content-validation's condition as a rule (without its ranges), or null for one this editor does not check. */
  function odsToDv(condRaw, allowEmpty, displayList, errType) {
    let c = String(condRaw || "").trim().replace(/^(of|oooc|msoxl):/, "").slice(0, 4000);
    const out = { blank: allowEmpty !== "false", strict: errType === "stop", drop: displayList !== "none" };
    const num = (x) => { const t = String(x).trim(); const n = Number(t); return t !== "" && Number.isFinite(n) ? n : null; };
    const OPS = { "=": "eq", "!=": "ne", "<>": "ne", ">": "gt", "<": "lt", ">=": "ge", "<=": "le" };
    let t = null, m;
    const lead = /^cell-content-is-(decimal-number|whole-number|date|time)\(\)\s*and\s*/.exec(c);
    if (lead) { t = { "decimal-number": "num", "whole-number": "int", date: "date", time: "num" }[lead[1]]; c = c.slice(lead[0].length).trim(); }
    if ((m = /^cell-content-is-in-list\(([\s\S]*)\)$/.exec(c))) {
      const body = m[1].trim();
      if (body.startsWith('"')) {
        if (body.replace(/"((?:[^"]|"")*)"/g, "").replace(/[;\s]/g, "") !== "") return null;
        return { ...out, t: "list", items: [...body.matchAll(/"((?:[^"]|"")*)"/g)].map((x) => x[1].replace(/""/g, '"')) };
      }
      const f = odsFormulaText(`of:=${body}`);
      return f ? { ...out, t: "list", f } : null;
    }
    if ((m = /^is-true-formula\(([\s\S]*)\)$/.exec(c))) { const f = odsFormulaText(`of:=${m[1]}`); return f ? { ...out, t: "formula", f } : null; }
    if ((m = /^cell-content(-text-length)?-is-(not-)?between\(([^;()]*);([^;()]*)\)$/.exec(c))) {
      const a = num(m[3]), b = num(m[4]);
      if (a === null || b === null) return null;
      return { ...out, t: m[1] ? "len" : t || "num", op: m[2] ? "notBetween" : "between", a, b };
    }
    if ((m = /^cell-content(-text-length)?\(\)\s*(!=|<>|>=|<=|=|<|>)\s*([^;()]+)$/.exec(c))) {
      const a = num(m[3]);
      if (a === null) return null;
      return { ...out, t: m[1] ? "len" : t || "num", op: OPS[m[2]], a };
    }
    return null;
  }
  /** <dataValidation>s of a worksheet, and the Excel 2010 kind in extLst (lists from another sheet). */
  function readDvXlsx(xml) {
    const out = [];
    const one = (a, f1, f2, sqref) => {
      const ranges = parseRangesText(sqref || "");
      if (!ranges || out.length >= DV_MAX) return;
      const t = { list: "list", decimal: "num", whole: "int", date: "date", textLength: "len", custom: "formula" }[a.type];
      if (!t) return;
      const o = { t, ranges, blank: a.allowBlank === "1" || a.allowBlank === "true", strict: !(a.errorStyle === "warning" || a.errorStyle === "information"), drop: !(a.showDropDown === "1" || a.showDropDown === "true") };
      if (t === "list") {
        const m = /^"([\s\S]*)"$/.exec((f1 || "").trim());
        if (m) o.items = m[1].replace(/""/g, '"').split(",");
        else if (f1) o.f = `=${f1.trim()}`;
      } else if (t === "formula") o.f = f1 ? `=${f1}` : "";
      else {
        o.op = Object.keys(XL_DV_OPS).find((k) => XL_DV_OPS[k] === (a.operator || "between")) || "between";
        o.a = xlLiteral(f1 || ""); o.b = f2 !== undefined ? xlLiteral(f2) : undefined;
        if (typeof o.a !== "number" || (o.b !== undefined && typeof o.b !== "number")) return; // bounds from cells are not kept
      }
      const ok = dvClean(o);
      if (ok) out.push(ok);
    };
    for (const m of xml.matchAll(/<dataValidation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/dataValidation>)/g)) {
      const inner = m[2] || "";
      const f1 = /<formula1>([\s\S]*?)<\/formula1>/.exec(inner), f2 = /<formula2>([\s\S]*?)<\/formula2>/.exec(inner);
      const a = attrs(m[1]);
      one(a, f1 ? xmlUnesc(f1[1]) : "", f2 ? xmlUnesc(f2[1]) : undefined, a.sqref);
    }
    for (const m of xml.matchAll(/<x14:dataValidation\b([^>]*?)>([\s\S]*?)<\/x14:dataValidation>/g)) {
      const inner = m[2];
      const f1 = /<x14:formula1>\s*<xm:f>([\s\S]*?)<\/xm:f>/.exec(inner), f2 = /<x14:formula2>\s*<xm:f>([\s\S]*?)<\/xm:f>/.exec(inner), sq = /<xm:sqref>([\s\S]*?)<\/xm:sqref>/.exec(inner);
      one(attrs(m[1]), f1 ? xmlUnesc(f1[1]) : "", f2 ? xmlUnesc(f2[1]) : undefined, sq ? sq[1] : "");
    }
    return out;
  }
  /* Charts: sh.charts, each { id, t, src, title, legend, rows, at: { r, c, dx, dy }, w, h }. t is col, bar, line, area, pie or
     scatter; src the data range on the same sheet (series by column, or by row when `rows`); at the cell its top-left corner
     sits in and the offset into it, w and h its size in px. */
  const CHART_TYPES = ["col", "bar", "line", "area", "pie", "scatter"];
  const CHART_MAX = 50;
  const NAMES_MAX = 2000; // named ranges a workbook keeps
  // the series colours, in a fixed order (validated for colour-blind separation): light and dark steps of the same hues
  const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
  let chartSeq = 0;
  const chartId = () => `c${Date.now().toString(36)}${(++chartSeq).toString(36)}`;
  function chartClean(o) {
    if (!o || typeof o !== "object" || !CHART_TYPES.includes(o.t)) return null;
    const src = cleanRanges([o.src])[0];
    if (!src) return null;
    const at = o.at && typeof o.at === "object" ? o.at : {};
    const num = (x, lo, hi, d) => (typeof x === "number" && Number.isFinite(x) ? clamp(Math.round(x), lo, hi) : d);
    return {
      id: typeof o.id === "string" && /^[\w-]{1,40}$/.test(o.id) ? o.id : chartId(), t: o.t, src,
      title: typeof o.title === "string" ? o.title.replace(/[\u0000-\u001f]/g, " ").slice(0, 200) : "",
      legend: o.legend !== false, rows: o.rows === true,
      at: { r: num(at.r, 0, MAXR - 1, 0), c: num(at.c, 0, MAXC - 1, 0), dx: num(at.dx, 0, 4000, 0), dy: num(at.dy, 0, 4000, 0) },
      w: num(o.w, 120, 3000, 480), h: num(o.h, 90, 3000, 300),
    };
  }
  /** Charts follow inserted and deleted rows and columns: their data range, and the cell they sit on. */
  function shiftCharts(sh, axis, at, n) {
    if (!sh.charts || !sh.charts.length) return;
    sh.charts = sh.charts.map((ch) => {
      const src = shiftRanges([ch.src], axis, at, n)[0];
      if (!src) return null;
      const k = axis === "r" ? "r" : "c", v = ch.at[k];
      const nv = n > 0 ? (v >= at ? v + n : v) : v >= at - n ? v + n : v >= at ? at : v;
      return { ...ch, src, at: { ...ch.at, [k]: clamp(nv, 0, (axis === "r" ? MAXR : MAXC) - 1) } };
    }).filter(Boolean);
  }
  const EMU = 9525; // per px
  const xlRef = (sheet, r0, c0, r1, c1) => `${quoteSheet(sheet)}!$${colName(c0)}$${r0 + 1}${r1 === r0 && c1 === c0 ? "" : `:$${colName(c1)}$${r1 + 1}`}`;
  const xlHex = (h) => h.slice(1).toUpperCase();
  /** One chart as a DrawingML chart part, from its laid-out data ({ cats, series: [{ name, vals, ref, nameRef }], catRef, xs }). */
  function chartXml(ch, d) {
    const esc = xmlEsc;
    const strCache = (list) => `<c:strCache><c:ptCount val="${list.length}"/>${list.map((x, i) => `<c:pt idx="${i}"><c:v>${esc(String(x))}</c:v></c:pt>`).join("")}</c:strCache>`;
    const numCache = (list) => `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${list.length}"/>${list.map((x, i) => (typeof x === "number" && Number.isFinite(x) ? `<c:pt idx="${i}"><c:v>${x}</c:v></c:pt>` : "")).join("")}</c:numCache>`;
    const tx = (s) => (s.nameRef ? `<c:tx><c:strRef><c:f>${esc(s.nameRef)}</c:f>${strCache([s.name])}</c:strRef></c:tx>` : `<c:tx><c:v>${esc(s.name)}</c:v></c:tx>`);
    const cat = d.catRef ? `<c:cat><c:strRef><c:f>${esc(d.catRef)}</c:f>${strCache(d.cats)}</c:strRef></c:cat>` : "";
    const val = (s, tag = "val") => `<c:${tag}><c:numRef><c:f>${esc(s.ref)}</c:f>${numCache(s.vals)}</c:numRef></c:${tag}>`;
    const fill = (i) => `<a:solidFill><a:srgbClr val="${xlHex(SERIES_LIGHT[i % 8])}"/></a:solidFill>`;
    const ax = (catPos, valPos, catTag = "catAx") => `<c:${catTag}><c:axId val="5001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${catPos}"/>${catTag === "valAx" ? '<c:numFmt formatCode="General" sourceLinked="1"/>' : ""}<c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="5002"/><c:crosses val="autoZero"/>${catTag === "catAx" ? '<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>' : '<c:crossBetween val="midCat"/>'}</c:${catTag}>`
      + `<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${valPos}"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="5001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
    const ids = '<c:axId val="5001"/><c:axId val="5002"/>';
    let plot;
    const S = d.series;
    if (ch.t === "col" || ch.t === "bar") plot = `<c:barChart><c:barDir val="${ch.t}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${S.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx(s)}<c:spPr>${fill(i)}</c:spPr><c:invertIfNegative val="0"/>${cat}${val(s)}</c:ser>`).join("")}<c:gapWidth val="80"/>${ids}</c:barChart>${ax(ch.t === "col" ? "b" : "l", ch.t === "col" ? "l" : "b")}`;
    else if (ch.t === "line") plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${S.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx(s)}<c:spPr><a:ln w="28575" cap="rnd">${fill(i)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${fill(i)}</c:spPr></c:marker>${cat}${val(s)}<c:smooth val="0"/></c:ser>`).join("")}<c:marker val="1"/>${ids}</c:lineChart>${ax("b", "l")}`;
    else if (ch.t === "area") plot = `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${S.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx(s)}<c:spPr><a:solidFill><a:srgbClr val="${xlHex(SERIES_LIGHT[i % 8])}"><a:alpha val="60000"/></a:srgbClr></a:solidFill></c:spPr>${cat}${val(s)}</c:ser>`).join("")}${ids}</c:areaChart>${ax("b", "l")}`;
    else if (ch.t === "pie") { const s = S[0] || { name: "", vals: [], ref: "" }; plot = `<c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/>${tx(s)}${d.cats.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${fill(i)}<a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join("")}${cat}${val(s)}</c:ser><c:firstSliceAng val="0"/></c:pieChart>`; }
    else plot = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${S.map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx(s)}<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="7"/><c:spPr>${fill(i)}</c:spPr></c:marker>${d.xRef ? `<c:xVal><c:numRef><c:f>${esc(d.xRef)}</c:f>${numCache(d.xs)}</c:numRef></c:xVal>` : ""}${val(s, "yVal")}<c:smooth val="0"/></c:ser>`).join("")}${ids}</c:scatterChart>${ax("b", "l", "valAx")}`;
    const title = ch.title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${esc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>` : '<c:autoTitleDeleted val="1"/>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart>'
      + `${title}<c:plotArea><c:layout/>${plot}</c:plotArea>${ch.legend ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ""}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
  }
  /** A chart's data laid out: categories (or x values for scatter), up to 8 series, the XLSX references of each part. The range's first
   *  row names the series when it holds text over numbers; its first column gives the categories when it holds text or dates (for a
   *  scatter chart: the x values). `shown(r)` leaves out hidden rows. */
  function chartData(sh, ch, shown) {
    const u = sh.used();
    const { r0, c0 } = ch.src;
    const r1 = Math.min(ch.src.r1, Math.max(r0, u.rows - 1)), c1 = Math.min(ch.src.c1, Math.max(c0, u.cols - 1));
    const byRow = ch.rows;
    const nPos = byRow ? c1 - c0 + 1 : r1 - r0 + 1, nSer = byRow ? r1 - r0 + 1 : c1 - c0 + 1;
    const rc = (p, q) => (byRow ? [r0 + q, c0 + p] : [r0 + p, c0 + q]);
    const get = (p, q) => { const [r, c] = rc(p, q); const v = sh.get(r, c); return isErr(v) ? null : v; };
    const isNum = (v) => typeof v === "number" && Number.isFinite(v);
    const show = (p, q) => { const [r, c] = rc(p, q); const v = sh.get(r, c); if (v === null || v === undefined) return ""; const st = sh.styleAt(r, c); return isErr(v) ? v.code : fmtValue(v, st && st.fmt); };
    let hdr = false;
    if (nPos > 1) {
      for (let q = 0; q < Math.min(nSer, 64); q++) { const v = get(0, q); if (typeof v === "string" && v.trim()) hdr = true; }
      if (hdr) { let any = false; for (let p = 1; p < Math.min(nPos, 50) && !any; p++) for (let q = 0; q < Math.min(nSer, 64); q++) if (isNum(get(p, q))) { any = true; break; } hdr = any; }
    }
    const p0 = hdr ? 1 : 0;
    let catLine = false;
    if (nSer > 1) {
      if (ch.t === "scatter") catLine = true;
      else {
        let nums = 0, texts = 0;
        for (let p = p0; p < Math.min(nPos, 200); p++) {
          const v = get(p, 0);
          const [r, c] = rc(p, 0);
          const st = typeof v === "number" ? sh.styleAt(r, c) : null;
          if (isNum(v) && !(st && isDateFmt(st.fmt))) nums++; else if (v !== null && v !== "") texts++;
        }
        catLine = texts > 0 && texts >= nums;
      }
    }
    const pos = [];
    let cut = false;
    for (let p = p0; p < nPos; p++) { const [r] = rc(p, 0); if (!byRow && shown && !shown(r)) continue; if (pos.length >= 2000) { cut = true; break; } pos.push(p); }
    const ref = (q) => { const [ra, ca] = rc(pos.length ? pos[0] : p0, q), [rb, cb] = rc(pos.length ? pos[pos.length - 1] : p0, q); return xlRef(sh.name, ra, ca, rb, cb); };
    const out = { cats: [], series: [], catRef: null, xs: null, xRef: null, cut, hdr, catLine };
    if (catLine && ch.t === "scatter") { out.xs = pos.map((p) => { const v = get(p, 0); return isNum(v) ? v : null; }); out.xRef = ref(0); }
    else if (catLine) { out.cats = pos.map((p) => show(p, 0)); out.catRef = ref(0); }
    else out.cats = pos.map((p, i) => String(i + 1));
    for (let q = catLine ? 1 : 0; q < nSer; q++) {
      if (out.series.length >= 64) { out.cut = true; break; }
      const [hr, hc] = rc(0, q);
      out.series.push({
        name: hdr ? show(0, q) || `Series ${out.series.length + 1}` : `Series ${out.series.length + 1}`,
        nameRef: hdr ? xlRef(sh.name, hr, hc, hr, hc) : null,
        vals: pos.map((p) => { const v = get(p, q); return isNum(v) ? v : null; }), ref: ref(q),
      });
    }
    // a column of text (names, notes) is not a series: it would take a colour and a legend entry and draw nothing
    out.series = out.series.filter((x) => x.vals.some((v) => v !== null));
    if (out.series.length > 8) { out.series = out.series.slice(0, 8); out.cut = true; }
    return out;
  }
  /** Round numbers for an axis from lo to hi: about n steps of 1, 2, 2.5 or 5 times a power of ten. */
  function niceTicks(lo, hi, n = 5) {
    if (!(hi > lo)) { if (lo === 0 || !Number.isFinite(lo)) { lo = 0; hi = 1; } else if (lo > 0) lo = 0; else hi = 0; }
    const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0)), f = step0 / mag;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
    const ticks = [];
    for (let k = 0; a + k * step <= b + step / 2 && ticks.length < 40; k++) { const v = a + k * step; ticks.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12)); }
    return { a, b: Math.max(b, a + step), ticks };
  }
  const tickFmt = (() => { const big = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }), small = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }); return (v) => (Math.abs(v) >= 10000 ? big.format(v) : small.format(v)); })();
  const cut = (s, n) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
  /** A chart as SVG, w × h px. P gives the colours: text, text2, grid, axis, surface, series (8), and the font. */
  function chartSvg(ch, d, W, H, P) {
    const esc = xmlEsc, o = [];
    const tw = (s, px = 11) => s.length * px * 0.56;
    const T = (x, y, s, a = {}) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${a.fill || P.text2}" font-size="${a.size || 11}"${a.anchor ? ` text-anchor="${a.anchor}"` : ""}${a.weight ? ` font-weight="${a.weight}"` : ""}>${esc(s)}</text>`;
    let top = 10;
    if (ch.title) { o.push(T(12, 24, cut(ch.title, Math.floor((W - 24) / 8)), { fill: P.text, size: 14, weight: 600 })); top = 36; }
    const S = d.series;
    const pie = ch.t === "pie";
    // pie: the first series, positive values; past 7 slices the rest fold into Other
    let slices = [];
    if (pie && S.length) {
      const all = d.cats.map((c, i) => ({ name: c || `Item ${i + 1}`, v: S[0].vals[i] })).filter((x) => typeof x.v === "number" && x.v > 0);
      slices = all.length > 8 ? [...all.slice(0, 7), { name: "Other", v: all.slice(7).reduce((a, x) => a + x.v, 0), other: true }] : all;
    }
    const names = pie ? slices.map((x) => x.name) : S.map((x) => x.name);
    const colorOf = (i, other) => (other ? P.text2 : P.series[i % 8]);
    if (ch.legend && (pie ? names.length > 0 : S.length >= 2)) {
      let x = 12, y = top + 8, rows = 1;
      for (let i = 0; i < names.length; i++) {
        const label = cut(names[i], 24), w = 16 + tw(label) + 14;
        if (x + w > W - 12 && x > 12) { if (rows >= 3) break; rows++; x = 12; y += 18; }
        o.push(`<rect x="${x}" y="${y - 8}" width="10" height="10" rx="2" fill="${colorOf(i, pie && slices[i].other)}"/>`, T(x + 15, y + 1, label));
        x += w;
      }
      top = y + 14;
    }
    const L = 12, R = W - 14, B = H - 10;
    const finite = (v) => typeof v === "number" && Number.isFinite(v);
    const vals = S.flatMap((x) => x.vals).filter(finite);
    if (!vals.length || (pie && !slices.length) || B - top < 40 || R - L < 60) {
      o.push(T(W / 2, (top + B) / 2, vals.length ? "Too small to draw" : "No numbers in the chart's range", { anchor: "middle" }));
    } else if (pie) {
      const total = slices.reduce((a, x) => a + x.v, 0);
      const cx = (L + R) / 2, cy = (top + B) / 2, rad = Math.max(10, Math.min(R - L, B - top) / 2 - 4);
      let a0 = -Math.PI / 2;
      slices.forEach((x, i) => {
        const frac = x.v / total, a1 = a0 + frac * Math.PI * 2;
        const tip = `${x.name}: ${tickFmt(x.v)} (${(frac * 100).toFixed(1)}%)`;
        const col = colorOf(i, x.other);
        if (frac >= 0.9999) o.push(`<g><title>${esc(tip)}</title><circle cx="${cx}" cy="${cy}" r="${rad}" fill="${col}"/></g>`);
        else {
          const p = (a) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
          o.push(`<g><title>${esc(tip)}</title><path d="M${cx},${cy}L${p(a0)}A${rad},${rad} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z" fill="${col}" stroke="${P.surface}" stroke-width="2" stroke-linejoin="round"/></g>`);
        }
        if (frac >= 0.06 && rad > 40) {
          const am = (a0 + a1) / 2, lx = cx + rad * 0.62 * Math.cos(am), ly = cy + rad * 0.62 * Math.sin(am) + 4;
          o.push(T(lx, ly, `${Math.round(frac * 100)}%`, { anchor: "middle", fill: col === P.series[3] ? "#0b0b0b" : "#ffffff", weight: 600 }));
        }
        a0 = a1;
      });
    } else {
      const horiz = ch.t === "bar", scat = ch.t === "scatter";
      let lo = minOf(vals), hi = maxOf(vals);
      if (ch.t === "col" || ch.t === "bar" || ch.t === "area" || (lo > 0 && lo < hi / 2) || (hi < 0 && hi > lo / 2)) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      const Y = niceTicks(lo, hi, Math.max(2, Math.min(6, Math.floor((horiz ? R - L : B - top) / 48))));
      const n = scat ? 0 : d.cats.length;
      const ylab = Y.ticks.map(tickFmt);
      const lw = horiz ? Math.min(140, Math.max(...d.cats.map((c) => tw(cut(c, 18)))) + 10) : Math.max(...ylab.map((x) => tw(x))) + 10;
      const x0 = L + lw, x1 = R, y0 = top + 4, y1 = B - 18;
      if (x1 - x0 < 30 || y1 - y0 < 30) o.push(T(W / 2, (top + B) / 2, "Too small to draw", { anchor: "middle" }));
      else {
        const vy = (v) => y1 - ((v - Y.a) / (Y.b - Y.a)) * (y1 - y0), vx = (v) => x0 + ((v - Y.a) / (Y.b - Y.a)) * (x1 - x0);
        // value grid and labels
        Y.ticks.forEach((t, k) => {
          if (horiz) { const x = vx(t); o.push(`<line x1="${x.toFixed(1)}" y1="${y0}" x2="${x.toFixed(1)}" y2="${y1}" stroke="${t === 0 ? P.axis : P.grid}" stroke-width="1"/>`, T(x, y1 + 14, ylab[k], { anchor: "middle" })); }
          else { const y = vy(t); o.push(`<line x1="${x0}" y1="${y.toFixed(1)}" x2="${x1}" y2="${y.toFixed(1)}" stroke="${t === 0 ? P.axis : P.grid}" stroke-width="1"/>`, T(x0 - 6, y + 4, ylab[k], { anchor: "end" })); }
        });
        // scatter: an x axis of numbers
        let X = null;
        if (scat) {
          const xsAll = (d.xs || d.cats.map((_, i) => i + 1)).filter(finite);
          X = niceTicks(minOf(xsAll), maxOf(xsAll), Math.max(2, Math.min(8, Math.floor((x1 - x0) / 70))));
          X.ticks.forEach((t) => { const x = x0 + ((t - X.a) / (X.b - X.a)) * (x1 - x0); o.push(`<line x1="${x.toFixed(1)}" y1="${y0}" x2="${x.toFixed(1)}" y2="${y1}" stroke="${P.grid}" stroke-width="1"/>`, T(x, y1 + 14, tickFmt(t), { anchor: "middle" })); });
        }
        // category labels: as many as fit
        if (!scat && n) {
          const band = (horiz ? y1 - y0 : x1 - x0) / n;
          const need = horiz ? 14 : Math.min(...[80, Math.max(...d.cats.map((c) => tw(cut(c, 14))))]) + 8;
          const every = Math.max(1, Math.ceil(need / Math.max(1, band)));
          for (let i = 0; i < n; i += every) {
            const label = cut(d.cats[i], horiz ? 18 : Math.max(3, Math.floor((band * every - 6) / 6.2)));
            if (horiz) o.push(T(x0 - 6, y0 + band * (i + 0.5) + 4, label, { anchor: "end" }));
            else o.push(T(x0 + band * (i + 0.5), y1 + 14, label, { anchor: "middle" }));
          }
        }
        const tipOf = (i, s, v) => `${scat ? `${tickFmt((d.xs || [])[i] ?? i + 1)}, ` : d.cats[i] ? `${d.cats[i]} · ` : ""}${s.name}: ${tickFmt(v)}`;
        if (ch.t === "col" || ch.t === "bar") {
          const k = S.length, band = (horiz ? y1 - y0 : x1 - x0) / n, inner = band * (k > 1 ? 0.8 : 0.66);
          const bw = Math.max(1, (inner - 2 * (k - 1)) / k), base = horiz ? vx(0) : vy(0);
          for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) {
            const v = S[j].vals[i];
            if (!finite(v) || v === 0) continue;
            const at = (horiz ? y0 : x0) + band * i + (band - inner) / 2 + j * (bw + 2);
            const end = horiz ? vx(v) : vy(v), len = Math.abs(end - base), rr = Math.min(4, len, bw / 2);
            let dpath;
            if (!horiz) {
              const yt = Math.min(end, base), yb = Math.max(end, base), up = v > 0;
              dpath = up ? `M${at},${yb}V${yt + rr}Q${at},${yt} ${at + rr},${yt}H${at + bw - rr}Q${at + bw},${yt} ${at + bw},${yt + rr}V${yb}Z`
                : `M${at},${yt}V${yb - rr}Q${at},${yb} ${at + rr},${yb}H${at + bw - rr}Q${at + bw},${yb} ${at + bw},${yb - rr}V${yt}Z`;
            } else {
              const xl = Math.min(end, base), xr = Math.max(end, base), right = v > 0;
              dpath = right ? `M${xl},${at}H${xr - rr}Q${xr},${at} ${xr},${at + rr}V${at + bw - rr}Q${xr},${at + bw} ${xr - rr},${at + bw}H${xl}Z`
                : `M${xr},${at}H${xl + rr}Q${xl},${at} ${xl},${at + rr}V${at + bw - rr}Q${xl},${at + bw} ${xl + rr},${at + bw}H${xr}Z`;
            }
            o.push(`<path d="${dpath.replace(/(\d+\.\d{2})\d+/g, "$1")}" fill="${P.series[j]}"><title>${esc(tipOf(i, S[j], v))}</title></path>`);
          }
        } else {
          const band = scat ? 0 : (x1 - x0) / n;
          const px = (i) => (scat ? x0 + ((((d.xs || [])[i] ?? i + 1) - X.a) / (X.b - X.a)) * (x1 - x0) : x0 + band * (i + 0.5));
          const dots = scat || n <= 40;
          S.forEach((s, j) => {
            if (!scat) {
              let path = "", area = "", run = [];
              const flush = () => { if (run.length) { path += `M${run.join("L")}`; if (ch.t === "area" && run.length > 1) area += `M${run[0].split(",")[0]},${vy(0).toFixed(1)}L${run.join("L")}L${run[run.length - 1].split(",")[0]},${vy(0).toFixed(1)}Z`; } run = []; };
              s.vals.forEach((v, i) => { if (finite(v)) run.push(`${px(i).toFixed(1)},${vy(v).toFixed(1)}`); else flush(); });
              flush();
              if (area) o.push(`<path d="${area}" fill="${P.series[j]}" fill-opacity="0.18"/>`);
              if (path) o.push(`<path d="${path}" fill="none" stroke="${P.series[j]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
            }
            if (dots) s.vals.forEach((v, i) => { if (finite(v) && (!scat || finite((d.xs || [])[i] ?? i + 1))) o.push(`<circle cx="${px(i).toFixed(1)}" cy="${vy(v).toFixed(1)}" r="4" fill="${P.series[j]}" stroke="${P.surface}" stroke-width="2"><title>${esc(tipOf(i, s, v))}</title></circle>`); });
          });
        }
        o.push(`<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="${P.axis}" stroke-width="1"/>`);
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${esc(P.font)}"><rect width="${W}" height="${H}" fill="${P.surface}"/>${o.join("")}</svg>`;
  }
  /** The drawing part that places a sheet's charts: one anchor per chart, at its cell with its size. */
  function drawingXml(charts) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
      + charts.map((ch, i) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${ch.at.c}</xdr:col><xdr:colOff>${ch.at.dx * EMU}</xdr:colOff><xdr:row>${ch.at.r}</xdr:row><xdr:rowOff>${ch.at.dy * EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${ch.w * EMU}" cy="${ch.h * EMU}"/>`
        + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"${ch.title ? ` descr="${xmlEsc(ch.title)}"` : ""}/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`).join("")
      + "</xdr:wsDr>";
  }
  /** Parse "Sheet1!$A$1:$B$5" (or without the sheet) into { sheet, r0, c0, r1, c1 }. */
  function parseXlRef(f) {
    const m = /^\s*(?:(?:'((?:[^']|'')+)'|([^!'(]+))!)?\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?\s*$/i.exec(String(f || ""));
    if (!m) return null;
    const c0 = colIndex(m[3].toUpperCase()), r0 = +m[4] - 1, c1 = m[5] ? colIndex(m[5].toUpperCase()) : c0, r1 = m[6] ? +m[6] - 1 : r0;
    if (![c0, r0, c1, r1].every((x) => Number.isInteger(x) && x >= 0) || r0 >= MAXR || r1 >= MAXR || c0 >= MAXC || c1 >= MAXC) return null;
    return { sheet: m[1] ? m[1].replace(/''/g, "'") : m[2] ? m[2].trim() : null, r0: Math.min(r0, r1), c0: Math.min(c0, c1), r1: Math.max(r0, r1), c1: Math.max(c0, c1) };
  }
  /** A sheet's charts from its drawing part: the kind, title, legend, the data range their series read (on this sheet), where and how big. */
  async function readXlsxCharts(srels, text, relsOf, sheetName, colW, rowH, warn) {
    const out = [];
    for (const rel of srels.values()) {
      if (!/\/drawing$/.test(rel.type)) continue;
      const dx = await text(rel.target);
      if (!dx) continue;
      const drels = await relsOf(rel.target);
      const anchors = [...dx.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[^>]*>([\s\S]*?)<\/xdr:\1>/g)];
      for (const a of anchors) {
        if (out.length >= CHART_MAX) break;
        const cm = /<c:chart\b[^>]*\br:id="([^"]+)"/.exec(a[2]);
        if (!cm) continue;
        const cr = drels.get(cm[1]);
        if (!cr) continue;
        const cx = await text(cr.target);
        if (!cx) continue;
        const kind = /<c:(bar|bar3D|line|line3D|area|area3D|pie|pie3D|doughnut|scatter)Chart>/.exec(cx);
        if (!kind) { warn("chart"); continue; }
        let t = { bar: "col", bar3D: "col", line: "line", line3D: "line", area: "area", area3D: "area", pie: "pie", pie3D: "pie", doughnut: "pie", scatter: "scatter" }[kind[1]];
        if (t === "col" && /<c:barDir val="bar"\/>/.test(cx)) t = "bar";
        const refs = [...cx.matchAll(/<c:f>([\s\S]*?)<\/c:f>/g)].map((m) => parseXlRef(xmlUnesc(m[1]))).filter(Boolean);
        const mine = refs.filter((r) => r.sheet === null || r.sheet.toLowerCase() === sheetName.toLowerCase());
        if (!mine.length || mine.length !== refs.length) { warn("chart"); continue; }
        const src = { r0: Math.min(...mine.map((r) => r.r0)), c0: Math.min(...mine.map((r) => r.c0)), r1: Math.max(...mine.map((r) => r.r1)), c1: Math.max(...mine.map((r) => r.c1)) };
        const v1 = /<c:(?:val|yVal)>\s*<c:numRef>\s*<c:f>([\s\S]*?)<\/c:f>/.exec(cx), vr = v1 ? parseXlRef(xmlUnesc(v1[1])) : null;
        const rows = !!vr && vr.r0 === vr.r1 && vr.c1 > vr.c0;
        const tm = /<c:title>([\s\S]*?)<\/c:title>/.exec(cx.replace(/<c:valAx>[\s\S]*?<\/c:valAx>|<c:catAx>[\s\S]*?<\/c:catAx>|<c:dateAx>[\s\S]*?<\/c:dateAx>/g, ""));
        const title = tm ? [...tm[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>|<c:v>([\s\S]*?)<\/c:v>/g)].map((m) => xmlUnesc(m[1] !== undefined ? m[1] : m[2])).join("") : "";
        const num = (tag, body) => { const m = new RegExp(`<xdr:${tag}>(\\d+)</xdr:${tag}>`).exec(body); return m ? +m[1] : 0; };
        const colPx = (c) => colW[c] || 100;
        const rowPx = (r) => rowH.get(r) || 20;
        let at = { r: 0, c: 0, dx: 0, dy: 0 }, w = 480, h = 300;
        const from = /<xdr:from>([\s\S]*?)<\/xdr:from>/.exec(a[2]);
        if (from) at = { r: num("row", from[1]), c: num("col", from[1]), dx: Math.round(num("colOff", from[1]) / EMU), dy: Math.round(num("rowOff", from[1]) / EMU) };
        const ext = /<xdr:ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(a[2]);
        const to = /<xdr:to>([\s\S]*?)<\/xdr:to>/.exec(a[2]);
        if (a[1] === "twoCellAnchor" && to) {
          const tc = num("col", to[1]), tr = num("row", to[1]);
          let ww = -at.dx, hh = -at.dy;
          for (let c = at.c; c < tc && c < at.c + 300; c++) ww += colPx(c);
          for (let r = at.r; r < tr && r < at.r + 1000; r++) hh += rowPx(r);
          w = ww + Math.round(num("colOff", to[1]) / EMU); h = hh + Math.round(num("rowOff", to[1]) / EMU);
        } else if (ext) { w = Math.round(+ext[1] / EMU); h = Math.round(+ext[2] / EMU); }
        const ch = chartClean({ t, src, title, legend: /<c:legend>/.test(cx), rows, at, w, h });
        if (ch) out.push(ch);
      }
    }
    return out;
  }
  /* Filter conditions: a column shows only the rows whose value passes { op, a, b } (as well as its value list). */
  const FCOND_OPS = ["empty", "notEmpty", "contains", "notContains", "begins", "ends", "exact", "gt", "ge", "lt", "le", "eq", "ne", "between", "notBetween", "top", "bottom", "above", "below"];
  function fcondClean(o) {
    if (!o || typeof o !== "object" || !FCOND_OPS.includes(o.op)) return null;
    const v = (x) => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" ? x.slice(0, 500) : undefined);
    const out = { op: o.op };
    if (["contains", "notContains", "begins", "ends", "exact"].includes(o.op)) { if (typeof o.a !== "string" || !o.a) return null; out.a = o.a.slice(0, 500); }
    else if (["gt", "ge", "lt", "le", "eq", "ne", "between", "notBetween"].includes(o.op)) {
      out.a = v(o.a); if (out.a === undefined || out.a === "") return null;
      if (o.op === "between" || o.op === "notBetween") { out.b = v(o.b); if (out.b === undefined || out.b === "") return null; }
    } else if (o.op === "top" || o.op === "bottom") out.a = typeof o.a === "number" && Number.isFinite(o.a) ? clamp(Math.trunc(o.a), 1, 1000000) : 10;
    return out;
  }
  /** A filtered column's values as the sheet shows them (row 1 is the header). */
  function colValues(sh, c, rows) {
    const out = new Set();
    for (let r = 1; r < rows; r++) { const st = sh.styleAt(r, c); out.add(fmtValue(sh.get(r, c), st && st.fmt)); }
    return out;
  }
  /** The <autoFilter> of a sheet with a filter: each column's condition, or the values it shows. */
  function xlFilterXml(sh, u) {
    const f = sh.filter, cols = [];
    const ids = new Set([...f.cols].filter(([, x]) => x.size).map(([c]) => c));
    if (f.conds) for (const c of f.conds.keys()) ids.add(c);
    const wild = (x) => String(x).replace(/[*?~]/g, "~$&");
    const val = (x) => xmlEsc(typeof x === "number" ? numText(x) : String(x));
    const one = (op, v) => `<customFilter${op === "equal" ? "" : ` operator="${op}"`} val="${v}"/>`;
    for (const c of [...ids].sort((x, y) => x - y)) {
      if (c >= u.cols) continue;
      const cond = f.conds && f.conds.get(c);
      let inner = "";
      if (cond) {
        const XO = { gt: "greaterThan", ge: "greaterThanOrEqual", lt: "lessThan", le: "lessThanOrEqual", eq: "equal", ne: "notEqual" };
        const o = cond.op;
        if (o === "empty") inner = '<filters blank="1"/>';
        else if (o === "notEmpty") inner = `<customFilters>${one("notEqual", " ")}</customFilters>`;
        else if (o === "contains" || o === "notContains") inner = `<customFilters>${one(o === "contains" ? "equal" : "notEqual", xmlEsc(`*${wild(cond.a)}*`))}</customFilters>`;
        else if (o === "begins") inner = `<customFilters>${one("equal", xmlEsc(`${wild(cond.a)}*`))}</customFilters>`;
        else if (o === "ends") inner = `<customFilters>${one("equal", xmlEsc(`*${wild(cond.a)}`))}</customFilters>`;
        else if (o === "exact") inner = `<customFilters>${one("equal", xmlEsc(wild(cond.a)))}</customFilters>`;
        else if (XO[o]) inner = `<customFilters>${one(XO[o], val(cond.a))}</customFilters>`;
        else if (o === "between") inner = `<customFilters and="1">${one("greaterThanOrEqual", val(cond.a))}${one("lessThanOrEqual", val(cond.b))}</customFilters>`;
        else if (o === "notBetween") inner = `<customFilters>${one("lessThan", val(cond.a))}${one("greaterThan", val(cond.b))}</customFilters>`;
        else if (o === "top" || o === "bottom") inner = `<top10${o === "bottom" ? ' top="0"' : ""} val="${cond.a}"/>`;
        else if (o === "above" || o === "below") inner = `<dynamicFilter type="${o}Average"/>`;
      } else {
        const hidden = f.cols.get(c), shown = [...colValues(sh, c, u.rows)].filter((x) => !hidden.has(x));
        inner = `<filters${shown.includes("") ? ' blank="1"' : ""}>${shown.filter((x) => x !== "").slice(0, 10000).map((x) => `<filter val="${xmlEsc(x)}"/>`).join("")}</filters>`;
      }
      if (inner) cols.push(`<filterColumn colId="${c}">${inner}</filterColumn>`);
    }
    const ref = `A1:${colName(u.cols - 1)}${Math.max(1, u.rows)}`;
    return cols.length ? `<autoFilter ref="${ref}">${cols.join("")}</autoFilter>` : `<autoFilter ref="${ref}"/>`;
  }
  /** A sheet's <autoFilter>: { c0, end, cols: [[c, { show, blank }]], conds: [[c, cond]] }, or null when it has none or does not start on row 1. */
  function readAutoFilter(xml) {
    const m = /<autoFilter\b([^>]*?)(\/>|>([\s\S]*?)<\/autoFilter>)/.exec(xml);
    if (!m) return null;
    const g = parseXlRef(attrs(m[1]).ref);
    if (!g || g.r0 !== 0) return null;
    const out = { c0: g.c0, end: g.r1, cols: [], conds: [], skipped: 0 };
    const unw = (x) => x.replace(/~([*?~])/g, "$1");
    const plain = (x) => !/(^|[^~])[*?]/.test(x);
    const num = (x) => { const n = Number(x); return x.trim() !== "" && Number.isFinite(n) ? n : x; };
    for (const fc of (m[3] || "").matchAll(/<filterColumn\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filterColumn>)/g)) {
      if (out.cols.length + out.conds.length >= 200) break;
      const id = Math.trunc(+attrs(fc[1]).colId);
      const c = g.c0 + id;
      if (!Number.isInteger(id) || id < 0 || c >= MAXC) { out.skipped++; continue; }
      const body = fc[2] || "";
      let cond = null, done = false;
      const fl = /<filters\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filters>)/.exec(body);
      if (fl) {
        const blank = attrs(fl[1]).blank === "1" || attrs(fl[1]).blank === "true";
        const inner = fl[2] || "";
        if (/<dateGroupItem/.test(inner)) { out.skipped++; continue; }
        const show = [...inner.matchAll(/<filter\b([^>]*?)\/?>/g)].map((x) => attrs(x[1]).val).filter((x) => typeof x === "string").slice(0, 10000);
        if (!show.length && blank) cond = { op: "empty" };
        else { out.cols.push([c, { show, blank }]); done = true; }
      }
      const cf = /<customFilters\b([^>]*?)>([\s\S]*?)<\/customFilters>/.exec(body);
      if (!done && !cond && cf) {
        const and = attrs(cf[1]).and === "1" || attrs(cf[1]).and === "true";
        const fs = [...cf[2].matchAll(/<customFilter\b([^>]*?)\/?>/g)].map((x) => { const a = attrs(x[1]); return { op: a.operator || "equal", v: a.val === undefined ? "" : a.val }; });
        const XO = { greaterThan: "gt", greaterThanOrEqual: "ge", lessThan: "lt", lessThanOrEqual: "le", equal: "eq", notEqual: "ne" };
        if (fs.length === 1) {
          const { op, v } = fs[0];
          if (op === "notEqual" && v === " ") cond = { op: "notEmpty" };
          else if ((op === "equal" || op === "notEqual") && /^\*.*\*$/.test(v) && v.length > 2 && plain(v.slice(1, -1))) cond = { op: op === "equal" ? "contains" : "notContains", a: unw(v.slice(1, -1)) };
          else if (op === "equal" && /\*$/.test(v) && v.length > 1 && plain(v.slice(0, -1))) cond = { op: "begins", a: unw(v.slice(0, -1)) };
          else if (op === "equal" && /^\*/.test(v) && v.length > 1 && plain(v.slice(1))) cond = { op: "ends", a: unw(v.slice(1)) };
          else if (plain(v) && XO[op]) { const x = num(unw(v)); cond = op === "equal" && typeof x === "string" ? { op: "exact", a: x } : { op: XO[op], a: x }; }
        } else if (fs.length === 2) {
          const [p, q] = fs;
          if (and && p.op === "greaterThanOrEqual" && q.op === "lessThanOrEqual") cond = { op: "between", a: num(p.v), b: num(q.v) };
          else if (!and && p.op === "lessThan" && q.op === "greaterThan") cond = { op: "notBetween", a: num(p.v), b: num(q.v) };
        }
      }
      const t10 = /<top10\b([^>]*?)\/?>/.exec(body);
      if (!done && !cond && t10) { const a = attrs(t10[1]); if (a.percent !== "1" && a.percent !== "true") cond = { op: a.top === "0" || a.top === "false" ? "bottom" : "top", a: Math.trunc(+a.val) || 10 }; }
      const dyn = /<dynamicFilter\b([^>]*?)\/?>/.exec(body);
      if (!done && !cond && dyn) { const ty = attrs(dyn[1]).type; if (ty === "aboveAverage" || ty === "belowAverage") cond = { op: ty === "aboveAverage" ? "above" : "below" }; }
      if (done) continue;
      const clean = cond && fcondClean(cond);
      if (clean) out.conds.push([c, clean]); else out.skipped++;
    }
    return out;
  }
  /** Put a read <autoFilter> on a sheet: values shown become the values hidden; rows the file hid under it are left to the filter. */
  function applyReadFilter(sh, af) {
    if (!af) return;
    const u = sh.used(), cols = new Map();
    for (const [c, { show, blank }] of af.cols) {
      const keep = new Set(show);
      if (blank) keep.add("");
      const hidden = new Set([...colValues(sh, c, u.rows)].filter((x) => !keep.has(x)));
      if (hidden.size) cols.set(c, hidden);
    }
    sh.filter = { cols, conds: new Map(af.conds) };
    if (cols.size || af.conds.length || af.skipped) for (const r of [...sh.hiddenR]) if (r >= 1 && r <= af.end) sh.hiddenR.delete(r);
  }
  /* Notes: plain text on a cell (Excel's notes, the older kind of comment; ODF annotations). */
  const NOTE_MAX = 10000, NOTE_CHARS = 32767;
  function cleanNote(t) {
    if (typeof t !== "string") return null;
    const x = t.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, NOTE_CHARS).replace(/\s+$/, "");
    return x.trim() ? x : null;
  }
  /** Notes from a list of [r, c, text] (a file) or [key, text] (a session), checked. */
  function notesFrom(list, keyed) {
    const out = new Map();
    if (!Array.isArray(list)) return out;
    for (const x of list) {
      if (out.size >= NOTE_MAX) break;
      if (!Array.isArray(x)) continue;
      const r = keyed ? keyR(x[0]) : x[0], c = keyed ? keyC(x[0]) : x[1], t = cleanNote(keyed ? x[1] : x[2]);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= MAXR || c >= MAXC || !t || (keyed && !Number.isInteger(x[0]))) continue;
      out.set(key(r, c), t);
    }
    return out;
  }
  /** A sheet's notes as an XLSX comments part, its VML drawing (Excel shows notes through it) and the sheet's relationships. */
  function xlsxNoteParts(sh, n) {
    const list = [...sh.notes].sort((x, y) => x[0] - y[0]).slice(0, NOTE_MAX);
    const comments = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author></author></authors><commentList>'
      + list.map(([k, t]) => `<comment ref="${a1(keyR(k), keyC(k))}" authorId="0"><text><t xml:space="preserve">${xmlEsc(t)}</t></text></comment>`).join("") + "</commentList></comments>";
    const vml = '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">'
      + `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${n}"/></o:shapelayout>`
      + '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>'
      + list.map(([k], i) => {
        const r = keyR(k), c = keyC(k);
        return `<v:shape id="_x0000_s${n * 1024 + i + 1}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:${i + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${r}, 2, ${c + 3}, 15, ${r + 4}, 16</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
      }).join("") + "</xml>";
    return [{ name: `xl/comments${n}.xml`, data: comments }, { name: `xl/drawings/vmlDrawing${n}.vml`, data: vml }];
  }
  /** Notes of a worksheet: its comments part, and Excel 365's threaded comments (first post, then the replies) where there are some. */
  async function readXlsxNotes(srels, text) {
    const notes = new Map();
    const at = (ref) => { const g = parseRangesText(String(ref || "")); return g && g.length === 1 && g[0].r0 === g[0].r1 && g[0].c0 === g[0].c1 ? key(g[0].r0, g[0].c0) : null; };
    for (const r of srels.values()) {
      if (!/\/comments$/.test(r.type)) continue;
      const t = await text(r.target);
      if (t) for (const m of t.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/g)) {
        if (notes.size >= NOTE_MAX) break;
        const k = at(attrs(m[1]).ref), x = cleanNote(tText(m[2]));
        if (k !== null && x) notes.set(k, x);
      }
    }
    for (const r of srels.values()) {
      if (!/\/threadedComment$/.test(r.type)) continue;
      const t = await text(r.target);
      if (!t) continue;
      const th = new Map();
      for (const m of t.matchAll(/<threadedComment\b([^>]*)>([\s\S]*?)<\/threadedComment>/g)) {
        const k = at(attrs(m[1]).ref), b = /<text>([\s\S]*?)<\/text>/.exec(m[2]);
        if (k === null || !b) continue;
        if (!th.has(k)) th.set(k, []);
        if (th.get(k).length < 100) th.get(k).push(ooxmlUnesc(xmlUnesc(b[1])));
      }
      for (const [k, posts] of th) { const x = cleanNote(posts.join("\n\n")); if (x && (notes.has(k) || notes.size < NOTE_MAX)) notes.set(k, x); }
    }
    return [...notes].map(([k, t]) => [keyR(k), keyC(k), t]);
  }
  /** The text of an ODF paragraph: spans, runs of spaces (text:s), tabs and line breaks. */
  function odsParaText(p) {
    let out = "", n = 0;
    const walk = (el, depth) => {
      for (const x of el.childNodes) {
        if (out.length > NOTE_CHARS || ++n > 100000) return;
        if (x.nodeType === 3) out += x.nodeValue;
        else if (x.nodeType === 1) {
          if (x.localName === "s") out += " ".repeat(clamp(parseInt(x.getAttribute("text:c") || x.getAttributeNS("urn:oasis:names:tc:opendocument:xmlns:text:1.0", "c"), 10) || 1, 1, 1000));
          else if (x.localName === "tab") out += "\t";
          else if (x.localName === "line-break") out += "\n";
          else if (depth < 8 && x.localName !== "annotation" && x.localName !== "note") walk(x, depth + 1);
        }
      }
    };
    walk(p, 0);
    return out;
  }
  /** An ODS cell with its note: an office:annotation goes first inside the cell. */
  function odsAnn(cell, note) {
    const ann = `<office:annotation>${odsText(note)}</office:annotation>`;
    if (cell.endsWith("/>")) return `${cell.slice(0, -2)}>${ann}</table:table-cell>`;
    const i = cell.indexOf(">");
    return cell.slice(0, i + 1) + ann + cell.slice(i + 1);
  }
  /** The parts of range g that lie outside every range of `cut` (at most four pieces per cut). */
  function cutRange(g, cut) {
    let parts = [g];
    for (const k of cut) {
      const next = [];
      for (const p of parts) {
        if (k.r1 < p.r0 || k.r0 > p.r1 || k.c1 < p.c0 || k.c0 > p.c1) { next.push(p); continue; }
        if (p.r0 < k.r0) next.push({ r0: p.r0, c0: p.c0, r1: k.r0 - 1, c1: p.c1 });
        if (p.r1 > k.r1) next.push({ r0: k.r1 + 1, c0: p.c0, r1: p.r1, c1: p.c1 });
        const r0 = Math.max(p.r0, k.r0), r1 = Math.min(p.r1, k.r1);
        if (p.c0 < k.c0) next.push({ r0, c0: p.c0, r1, c1: k.c0 - 1 });
        if (p.c1 > k.c1) next.push({ r0, c0: k.c1 + 1, r1, c1: p.c1 });
      }
      parts = next;
      if (parts.length > 256) break;
    }
    return parts;
  }
  /** Conditional formats (and validation rules) follow inserted and deleted rows and columns: their ranges, and a custom formula's references. */
  function shiftRules(sh, axis, at, n) {
    const move = (list) => list.map((rule) => {
      const ranges = shiftRanges(rule.ranges, axis, at, n);
      if (!ranges.length) return null;
      const out = { ...rule, ranges };
      delete out._st; delete out._fc; delete out._it;
      if (rule.f) {
        // written as for the top-left cell of the first range: its references move as a cell's formula would
        out.f = mapRefs(rule.f, (t) => {
          if (t.sheet !== null || (t.cols && axis === "r")) return undefined;
          const mv = (p) => { const v = axis === "r" ? p.r : p.c; if (n > 0) return v >= at ? { ...p, [axis]: v + n } : p; if (v >= at && v < at - n) return null; return v >= at - n ? { ...p, [axis]: v + n } : p; };
          const a = mv(t.a), b = t.b ? mv(t.b) : null;
          if (!a || (t.b && !b)) return "#REF!";
          return { ...t, a, b };
        });
      }
      return out;
    }).filter(Boolean);
    if (sh.cf.length) sh.cf = move(sh.cf);
    if (sh.dv && sh.dv.length) sh.dv = move(sh.dv);
    shiftCharts(sh, axis, at, n);
  }
  /** Pivot tables follow inserted and deleted rows and columns of sheet sh: their data (when it is on sh, with its fields) and the cell
   *  they sit on (when they are on sh). One whose data is deleted goes; its cells keep their values. */
  function shiftPivots(book, sh, axis, at, n) {
    const mv = (v) => (n > 0 ? (v >= at ? v + n : v) : v >= at - n ? v + n : v >= at ? null : v);
    for (const host of book.sheets) {
      if (!host.pivots || !host.pivots.length) continue;
      if (host !== sh && !host.pivots.some((P) => P.src.sheetId === sh.id)) continue;
      host.pivots = host.pivots.map((P) => {
        let Q = P;
        if (P.src.sheetId === sh.id) {
          const g = shiftRanges([P.src], axis, at, n)[0];
          if (!g || g.r1 <= g.r0) return null;
          Q = { ...Q, src: { ...P.src, r0: g.r0, c0: g.c0, r1: g.r1, c1: g.c1 } };
          if (axis === "c") {
            const ok = (c) => c !== null;
            Q.rows = P.rows.map(mv).filter(ok); Q.cols = P.cols.map(mv).filter(ok);
            Q.vals = P.vals.map((v) => ({ ...v, c: mv(v.c) })).filter((v) => ok(v.c));
            Q.filters = P.filters.map((f) => ({ ...f, c: mv(f.c) })).filter((f) => ok(f.c));
          }
        }
        if (host === sh) {
          const k = axis === "r" ? "r" : "c";
          const v = mv(P.at[k]);
          Q = { ...Q, at: { ...P.at, [k]: clamp(v === null ? at : v, 0, (axis === "r" ? MAXR : MAXC) - 1) } };
        }
        return Q;
      }).filter(Boolean);
    }
  }
  /** Row or column numbers after n are inserted at `at` (n > 0) or -n are deleted from it (those go). */
  function shiftSet(set, at, n) {
    const out = new Set();
    for (const i of set) { if (i < at) out.add(i); else if (n > 0) out.add(i + n); else if (i >= at - n) out.add(i + n); }
    return out;
  }
  const inSpill = (F, A, r, c) => !!A && r >= F.r && c >= F.c && r < F.r + A.rows && c < F.c + A.cols;
  const spillArea = (F, A) => ({ sh: F.sh, r: F.r, c: F.c, r1: F.r + A.rows - 1, c1: F.c + A.cols - 1, by: F });
  const meets = (F, A, q) => q.r <= F.r + A.rows - 1 && (q.r1 === undefined ? q.r : q.r1) >= F.r && q.c <= F.c + A.cols - 1 && (q.c1 === undefined ? q.c : q.c1) >= F.c;
  /** A saved array area (a session's, or an XLSX array formula's ref): its cells belong to the formula until it is calculated again. */
  function ownSpill(b, F, sp) {
    if (!F || !Array.isArray(sp)) return;
    const rows = Math.trunc(+sp[0]), cols = Math.trunc(+sp[1]);
    if (!(rows >= 1 && cols >= 1) || rows * cols > ARR_MAX || rows * cols === 1 || F.r + rows > MAXR || F.c + cols > MAXC) return;
    F.spill = { rows, cols };
    F.want = F.spill;
    b.spillers.add(F);
  }
  class Book {
    constructor() { this.sheets = []; this.dep = null; this.now = 0; this.spillers = new Set(); this.pend = []; this.names = new Map(); this.refVer = 0; }
    /* ---- named ranges: names Map<UPPER NAME, { name, ref, ast, refs }>; ref is what the name refers to, a formula without "=" (Sales!$C$2:$C$25) */
    /** Define, change (when `old` names the one to replace) or remove (ref null) a name. Does not recalculate. */
    setName(name, ref, old) {
      if (old) this.names.delete(String(old).toUpperCase());
      if (ref === null || ref === undefined) { this.names.delete(String(name).toUpperCase()); return null; }
      const N = { name: String(name), ref: String(ref).replace(/^=/, "") };
      try { N.ast = parseFormula(N.ref); N.refs = collectRefs(N.ast, []); } catch { N.ast = null; N.refs = []; }
      this.names.set(N.name.toUpperCase(), N);
      return N;
    }
    /** Every name as [name, ref] pairs (for undo, sessions and files). */
    /** Every name as [name, ref] pairs, in name order (as Excel lists them; files come out the same every time). */
    nameList() { return [...this.names.values()].sort((a, b) => (a.name.toUpperCase() < b.name.toUpperCase() ? -1 : a.name.toUpperCase() > b.name.toUpperCase() ? 1 : 0)).map((N) => [N.name, N.ref]); }
    setNames(list) { this.names = new Map(); for (const [n, r] of list) this.setName(n, r); this.reindex(); }
    /** The cells a formula reads: its own references, each sheet of its 3-D references, and what its names refer to. */
    _refs(F) {
      if (!F.names && !F.refs.some((R) => R.sh2)) return F.refs;
      if (F._xr && F._xrv === this.refVer) return F._xr;
      const out = [];
      const add = (R, depth) => {
        if (R.sh2) { const list = sheetsBetween(this, R.sh, R.sh2); if (list) for (const sh of list) out.push({ sh: sh.name, r0: R.r0, c0: R.c0, r1: R.r1, c1: R.c1 }); }
        else out.push(R);
      };
      for (const R of F.refs) add(R);
      if (F.names) {
        const seen = new Set();
        const walk = (nm, depth) => {
          if (seen.has(nm) || depth > 16) return;
          seen.add(nm);
          const N = this.names.get(nm);
          if (!N || !N.ast) return;
          for (const R of N.refs) add(R);
          const inner = (n) => { if (!n) return; if (n.k === "name") walk(n.v, depth + 1); inner(n.a); inner(n.b); if (n.args) n.args.forEach(inner); };
          inner(N.ast);
        };
        for (const nm of F.names) walk(nm, 0);
      }
      F._xr = out; F._xrv = this.refVer;
      return out;
    }
    /** The formula whose spilled array covers (sh, r, c), its own cell not counted; null when none. */
    spillOwner(sh, r, c) {
      if (!this.spillers.size) return null;
      for (const F of this.spillers) if (F.sh === sh && F.spill && inSpill(F, F.spill, r, c) && !(F.r === r && F.c === c)) return F;
      return null;
    }
    /** Clear what F spilled (its own cell keeps its value). The cleared area waits in pend for the next recalculation. */
    _unspill(F) {
      const A = F.spill;
      if (!A) return;
      F.spill = null;
      const sh = F.sh;
      for (let r = F.r; r < F.r + A.rows; r++) {
        const row = sh.rows[r];
        if (!row) continue;
        for (let c = F.c; c < Math.min(F.c + A.cols, row.length); c++) if (!(r === F.r && c === F.c) && row[c] !== undefined) sh.put(r, c, null);
      }
      this.pend.push(spillArea(F, A));
    }
    /** A cell is about to get a value of its own: the array that covered it gives it up (the formula then shows #SPILL!). */
    detachAt(sh, r, c) { const F = this.spillOwner(sh, r, c); if (F) this._unspill(F); }
    _dropSpill(F) { this._unspill(F); F.want = null; this.spillers.delete(F); }
    /** Write the array R from formula F into the cells it covers; gives the formula cell's own value, or #SPILL! when something is in the way. */
    _spill(F, R) {
      const grid = gridOf(R);
      if (!grid || !grid.length || !grid[0].length) { this._dropSpill(F); return grid ? ERR.CALC : ERR.SPILL; }
      const sh = F.sh, rows = grid.length, cols = grid[0].length;
      F.want = { rows: Math.min(rows, MAXR - F.r), cols: Math.min(cols, MAXC - F.c) };
      this.spillers.add(F);
      const old = F.spill;
      if (F.r + rows > MAXR || F.c + cols > MAXC) { this._unspill(F); return ERR.SPILL; }
      // a formula that reads the cells its own array would fill
      for (const R2 of this._refs(F)) if ((R2.sh === null || this.sheetByName(R2.sh) === sh) && R2.r0 <= F.r + rows - 1 && R2.r1 >= F.r && R2.c0 <= F.c + cols - 1 && R2.c1 >= F.c) { this._unspill(F); return ERR.CIRC; }
      let blocked = false;
      for (let r = F.r; r < F.r + rows && !blocked; r++) {
        const row = sh.rows[r];
        for (let c = F.c; c < F.c + cols; c++) {
          if ((r === F.r && c === F.c) || (old && inSpill(F, old, r, c))) continue;
          if ((row && row[c] !== undefined && row[c] !== null) || sh.fx.has(key(r, c))) { blocked = true; break; }
        }
      }
      if (!blocked) for (const G of this.spillers) if (G !== F && G.sh === sh && G.spill && meets(G, G.spill, { r: F.r, c: F.c, r1: F.r + rows - 1, c1: F.c + cols - 1 })) { blocked = true; break; }
      if (blocked) { this._unspill(F); return ERR.SPILL; }
      if (!old || old.rows !== rows || old.cols !== cols) { this._unspill(F); this.pend.push(spillArea(F, { rows, cols })); }
      for (let r = 0; r < rows; r++) {
        const src = grid[r];
        for (let c = 0; c < cols; c++) if (r || c) { const v = src[c]; sh.put(F.r + r, F.c + c, v === "" ? null : v); }
      }
      F.spill = { rows, cols };
      sh._used = null;
      return grid[0][0];
    }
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
      this.refVer++;
      this.dep = new Map();
      for (const s of this.sheets) for (const F of s.fx.values()) this._index(F, true);
    }
    _bucket(sid) { let b = this.dep.get(sid); if (!b) { b = { cells: new Map(), ranges: [] }; this.dep.set(sid, b); } return b; }
    _index(F, add) {
      if (!this.dep) return;
      for (const R of this._refs(F)) {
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
    /** Formulas that read any cell of an area { sh, r, c, r1, c1 }. */
    dependentsArea(q, out) {
      const b = this.dep && this.dep.get(q.sh.id);
      if (!b) return;
      if ((q.r1 - q.r + 1) * (q.c1 - q.c + 1) <= b.cells.size) {
        for (let r = q.r; r <= q.r1; r++) for (let c = q.c; c <= q.c1; c++) { const set = b.cells.get(key(r, c)); if (set) for (const F of set) out.push(F); }
      } else for (const [k, set] of b.cells) { const r = keyR(k), c = keyC(k); if (r >= q.r && r <= q.r1 && c >= q.c && c <= q.c1) for (const F of set) out.push(F); }
      for (const x of b.ranges) if (x.r0 <= q.r1 && x.r1 >= q.r && x.c0 <= q.c1 && x.c1 >= q.c) out.push(x.F);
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
      if (old) { this._index(old, false); sh.fx.delete(k); if (old.want) this._dropSpill(old); }
      if (src) { const F = makeF(sh, r, c, src); sh.fx.set(k, F); this._index(F, true); sh._used = null; return F; }
      sh._used = null;
      return null;
    }

    /** Recalculate. changed: [{sh, r, c}] cells whose value changed, or null for every formula. extra: formulas to include. */
    recalc(changed, extra, depth = 0) {
      if (!this.dep) this.reindex();
      let affected;
      // what a formula's result reaches: its cell, and the cells its array fills
      const outOf = (F, q) => { q.push({ sh: F.sh, r: F.r, c: F.c }); if (F.spill) q.push(spillArea(F, F.spill)); };
      if (!changed) { affected = new Set(this.allF()); this.pend = []; }
      else {
        affected = new Set(extra || []);
        const queue = changed.concat(this.pend);
        this.pend = [];
        // a value typed into (or cleared from) the area an array needs changes whether it can spill
        if (this.spillers.size) for (const q of queue) for (const F of this.spillers) if (F !== q.by && F.want && F.sh === q.sh && meets(F, F.want, q)) affected.add(F);
        for (const F of affected) outOf(F, queue);
        const tmp = [];
        for (let qi = 0; qi < queue.length; qi++) {
          const q = queue[qi];
          tmp.length = 0;
          if (q.r1 === undefined) this.dependents(q.sh, q.r, q.c, tmp); else this.dependentsArea(q, tmp);
          for (const F of tmp) if (!affected.has(F)) { affected.add(F); outOf(F, queue); }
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
        for (const R of this._refs(F)) {
          const sh = R.sh === null ? F.sh : this.sheetByName(R.sh);
          if (!sh || !sh.fx.size) continue;
          const area = (R.r1 - R.r0 + 1) * (R.c1 - R.c0 + 1);
          if (area <= sh.fx.size) {
            for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const G = sh.fx.get(key(r, c)); if (G && affected.has(G)) pre.add(G); }
          } else {
            for (const G of sh.fx.values()) if (G.r >= R.r0 && G.r <= R.r1 && G.c >= R.c0 && G.c <= R.c1 && affected.has(G)) pre.add(G);
          }
          // an array another formula spills into the cells this one reads
          if (this.spillers.size) for (const G of this.spillers) if (G !== F && G.sh === sh && G.spill && affected.has(G) && meets(G, G.spill, { r: R.r0, c: R.c0, r1: R.r1, c1: R.c1 })) pre.add(G);
        }
        indeg.set(F, pre.size);
        for (const G of pre) { let s = succ.get(G); if (!s) succ.set(G, (s = [])); s.push(F); }
      }
      const ready = list.filter((F) => indeg.get(F) === 0);
      const X = { book: this, sheet: null, now: this.now || Date.now(), arrays: true, r: 0, c: 0 };
      let done = 0;
      while (ready.length) {
        const F = ready.pop();
        X.sheet = F.sh; X.r = F.r; X.c = F.c;
        let v;
        if (F.keep && (F.unknown || F.perr || (F.names && [...F.names].some((nm) => !this.names.has(nm))))) v = F.sh.get(F.r, F.c); // a function or name we do not have: keep the value saved in the file
        else if (!F.ast) v = ERR.PARSE;
        else { try { v = evaluate(F.ast, X); } catch { v = ERR.VALUE; } }
        if (v && v.rng) v = this._spill(F, v);
        else if (F.want) this._dropSpill(F);
        F.sh.put(F.r, F.c, v === "" ? "" : v);
        if (v === "") { const row = F.sh.rows[F.r] || (F.sh.rows[F.r] = []); row[F.c] = ""; }
        done++;
        const s = succ.get(F);
        if (s) for (const G of s) { const n = indeg.get(G) - 1; indeg.set(G, n); if (n === 0) ready.push(G); }
      }
      if (done < list.length) for (const F of list) if (indeg.get(F) > 0) { if (F.want) this._dropSpill(F); F.sh.put(F.r, F.c, ERR.CIRC); }
      // arrays that appeared, grew, shrank or went: what reads their cells runs again
      if (this.pend.length && depth < 6) { const p = this.pend; this.pend = []; this.recalc(p, null, depth + 1); }
      else if (depth >= 6) this.pend = [];
      return list.length;
    }

    /* ---- structural edits. Each returns what undo needs. Formula texts are rewritten everywhere. */
    _rewriteAll(target, fn) {
      // fn(tokenPoint) on refs that point at `target`; returns changed [{F, before}]
      const changed = [];
      for (const s of this.sheets) {
        for (const F of s.fx.values()) {
          const after = mapRefs(F.src, (t) => {
            if (t.sheet2 !== null && t.sheet2 !== undefined) return undefined; // a 3-D reference keeps its cells when one sheet changes, as in Excel
            const sh = t.sheet === null ? s : this.sheetByName(t.sheet);
            if (sh !== target) return undefined;
            return fn(t);
          });
          if (after !== F.src) changed.push({ F, before: F.src, after });
        }
      }
      return changed.concat(this._nameRw((t) => {
        if (t.sheet2 !== null && t.sheet2 !== undefined) return undefined;
        if (t.sheet === null || this.sheetByName(t.sheet) !== target) return undefined;
        return fn(t);
      }));
    }
    /** Rewrite what names refer to; entries { N: name, before, after } for undo, like formulas'. */
    _nameRw(fn) {
      const out = [];
      for (const N of this.names.values()) {
        const before = "=" + N.ref, after = mapRefs(before, fn);
        if (after !== before) out.push({ N: N.name, before, after });
      }
      return out;
    }
    _applyRewrites(changed) {
      for (const x of changed) {
        if (x.N) { this.setName(x.N, x.after.slice(1)); continue; }
        const F = x.F; const n = makeF(F.sh, F.r, F.c, x.after); F.src = n.src; F.ast = n.ast; F.refs = n.refs; F.perr = n.perr; F.unknown = n.unknown; F.names = n.names; F._xr = null;
      }
    }
    _rekey(sh, map, fn) {
      const out = new Map();
      for (const [k, v] of map) { const nk = fn(keyR(k), keyC(k)); if (nk !== null) out.set(nk, v); }
      return out;
    }
    /** Arrays and a structural edit: rows or columns added inside an array widen it, removed ones narrow it, and an array whose
     *  formula is removed goes with it. axis "r" or "c"; n > 0 adds at `at`, n < 0 removes -n from `at`. */
    _spillsFollow(sh, axis, at, n) {
      for (const F of [...this.spillers]) {
        if (F.sh !== sh || !F.spill) continue;
        const p = axis === "r" ? F.r : F.c, len = axis === "r" ? F.spill.rows : F.spill.cols;
        const set = (k) => { F.spill = axis === "r" ? { rows: k, cols: F.spill.cols } : { rows: F.spill.rows, cols: k }; F.want = F.spill; };
        if (n > 0) { if (p < at && at < p + len) set(len + n); continue; }
        const end = at - n - 1;
        if (p >= at && p <= end) this._dropSpill(F);
        else if (p < at && at < p + len) set(len - (Math.min(end, p + len - 1) - at + 1));
      }
    }
    insertRows(sh, at, n) {
      this._spillsFollow(sh, "r", at, n);
      if (at < sh.freeze) sh.freeze = Math.min(1000, sh.freeze + n);
      if (sh.hiddenR.size) sh.hiddenR = shiftSet(sh.hiddenR, at, n);
      if (sh.outR.size) sh.outR = shiftRowMap(sh.outR, at, n);
      shiftRules(sh, "r", at, n);
      shiftPivots(this, sh, "r", at, n);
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
      if (sh.notes.size) sh.notes = this._rekey(sh, sh.notes, (r, c) => (r >= at ? (r + n < MAXR ? key(r + n, c) : null) : key(r, c)));
      sh.setMerges(mergesInsert(sh.merges, "r", at, n));
      sh.rowBase = shiftRowMap(sh.rowBase, at, n);
      sh.rowSt = shiftLooks(sh.rowSt, at, n, MAXR);
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    deleteRows(sh, at, n) {
      this._spillsFollow(sh, "r", at, -n);
      if (at < sh.freeze) sh.freeze -= Math.min(n, sh.freeze - at);
      if (sh.hiddenR.size) sh.hiddenR = shiftSet(sh.hiddenR, at, -n);
      if (sh.outR.size) sh.outR = shiftRowMap(sh.outR, at, -n);
      shiftRules(sh, "r", at, -n);
      shiftPivots(this, sh, "r", at, -n);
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
      if (sh.notes.size) sh.notes = this._rekey(sh, sh.notes, (r, c) => (r < at ? key(r, c) : r > end ? key(r - n, c) : null));
      sh.setMerges(mergesDelete(sh.merges, "r", at, n));
      sh.rowBase = shiftRowMap(sh.rowBase, at, -n);
      sh.rowSt = shiftLooks(sh.rowSt, at, -n, MAXR);
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return { rw, removed, fxGone, stGone };
    }
    insertCols(sh, at, n) {
      this._spillsFollow(sh, "c", at, n);
      if (at < sh.freezeC) sh.freezeC = Math.min(200, sh.freezeC + n);
      if (sh.hiddenC.size) sh.hiddenC = shiftSet(sh.hiddenC, at, n);
      if (sh.outC.size) sh.outC = shiftRowMap(sh.outC, at, n);
      shiftRules(sh, "c", at, n);
      shiftPivots(this, sh, "c", at, n);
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
      if (sh.notes.size) sh.notes = this._rekey(sh, sh.notes, (r, c) => (c >= at ? (c + n < MAXC ? key(r, c + n) : null) : key(r, c)));
      if (sh.filter) {
        const mv = (map) => { const m = new Map(); for (const [c, v] of map) m.set(c >= at ? c + n : c, v); return m; };
        sh.filter.cols = mv(sh.filter.cols); if (sh.filter.conds) sh.filter.conds = mv(sh.filter.conds);
      }
      sh.setMerges(mergesInsert(sh.merges, "c", at, n));
      sh.colSt = shiftLooks(sh.colSt, at, n, MAXC);
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    deleteCols(sh, at, n) {
      this._spillsFollow(sh, "c", at, -n);
      if (at < sh.freezeC) sh.freezeC -= Math.min(n, sh.freezeC - at);
      if (sh.hiddenC.size) sh.hiddenC = shiftSet(sh.hiddenC, at, -n);
      if (sh.outC.size) sh.outC = shiftRowMap(sh.outC, at, -n);
      shiftRules(sh, "c", at, -n);
      shiftPivots(this, sh, "c", at, -n);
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
      if (sh.notes.size) sh.notes = this._rekey(sh, sh.notes, (r, c) => (c < at ? key(r, c) : c > end ? key(r, c - n) : null));
      let filterBefore = null;
      if (sh.filter) {
        filterBefore = { cols: new Map(sh.filter.cols), conds: new Map(sh.filter.conds || []) };
        const mv = (map) => { const m = new Map(); for (const [c, v] of map) { if (c < at) m.set(c, v); else if (c > end) m.set(c - n, v); } return m; };
        sh.filter.cols = mv(sh.filter.cols); sh.filter.conds = mv(sh.filter.conds || []);
      }
      sh.setMerges(mergesDelete(sh.merges, "c", at, n));
      sh.colSt = shiftLooks(sh.colSt, at, -n, MAXC);
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return { rw, removed, widths, fxGone, stGone, filterBefore };
    }
    /** Put rows r0..r1 in the order `order` (order[i] = old row of new row r0+i). Formulas move like a copy. */
    permuteRows(sh, r0, order) {
      const n = order.length;
      // arrays in the rows that move are cleared and spill again from wherever their formulas land
      for (const F of [...this.spillers]) if (F.sh === sh && F.spill && meets(F, F.spill, { r: r0, c: 0, r1: r0 + n - 1, c1: MAXC - 1 })) this._unspill(F);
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
      if (sh.notes.size) sh.notes = this._rekey(sh, sh.notes, (r, c) => key(mv(r), c));
      this._applyRewrites(rw);
      sh._used = null;
      this.reindex();
      return rw;
    }
    renameSheet(sh, name) {
      const old = sh.name;
      const rw = [];
      const same = (x) => x !== null && x !== undefined && x.toLowerCase() === old.toLowerCase();
      const fn = (t) => (same(t.sheet) || same(t.sheet2) ? { ...t, sheet: same(t.sheet) ? name : t.sheet, sheet2: same(t.sheet2) ? name : t.sheet2 } : undefined);
      for (const s of this.sheets) for (const F of s.fx.values()) {
        const after = mapRefs(F.src, fn);
        if (after !== F.src) rw.push({ F, before: F.src, after });
      }
      rw.push(...this._nameRw(fn));
      sh.name = name;
      this._applyRewrites(rw);
      this.reindex();
      return rw;
    }
    removeSheet(sh) {
      const i = this.sheets.indexOf(sh);
      const rw = [];
      const same = (x) => x !== null && x !== undefined && x.toLowerCase() === sh.name.toLowerCase();
      const fn = (t) => {
        if (t.sheet2 === null || t.sheet2 === undefined) return same(t.sheet) ? "#REF!" : undefined;
        if (!same(t.sheet) && !same(t.sheet2)) return undefined;
        // a 3-D reference whose end sheet goes: the span ends at the next sheet inside it, as in Excel
        const ia = this.sheets.indexOf(this.sheetByName(t.sheet)), ib = this.sheets.indexOf(this.sheetByName(t.sheet2));
        if (ia < 0 || ib < 0 || ia === ib) return "#REF!";
        const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
        const nlo = lo === i ? lo + 1 : lo, nhi = hi === i ? hi - 1 : hi;
        if (nlo > nhi) return "#REF!";
        return nlo === nhi ? { ...t, sheet: this.sheets[nlo].name, sheet2: null } : { ...t, sheet: this.sheets[nlo].name, sheet2: this.sheets[nhi].name };
      };
      for (const s of this.sheets) if (s !== sh) for (const F of s.fx.values()) {
        const after = mapRefs(F.src, fn);
        if (after !== F.src) rw.push({ F, before: F.src, after });
      }
      rw.push(...this._nameRw(fn));
      this.sheets.splice(i, 1);
      for (const F of [...this.spillers]) if (F.sh === sh) this.spillers.delete(F);
      this._applyRewrites(rw);
      this.reindex();
      return { index: i, rw };
    }
    restoreSrc(list, which) {
      for (const x of list) {
        if (x.N) { this.setName(x.N, (which === "before" ? x.before : x.after).slice(1)); continue; }
        const F = x.F; const n = makeF(F.sh, F.r, F.c, which === "before" ? x.before : x.after); F.src = n.src; F.ast = n.ast; F.refs = n.refs; F.perr = n.perr; F.unknown = n.unknown; F.names = n.names; F._xr = null;
      }
      this.reindex();
    }
  }

  /* ------------------------------------------------ pivot tables */
  /* A pivot table lives on the sheet that shows it: { id, name, src: { sheetId, r0, c0, r1, c1 } (row r0 holds the field names),
     rows: [column], cols: [column], vals: [{ c, fn }], filters: [{ c, hide: [shown text] }], at: { r, c }, area: { rows, cols } }.
     Its cells are ordinary values (so formulas, charts and every file format see them); refreshing writes them again. In XLSX and ODS
     it is also written as a real pivot table (pivot cache + definition, or a DataPilot) that Excel and LibreOffice can refresh. */
  const PIVOT_FNS = [["sum", "Sum"], ["count", "Count"], ["average", "Average"], ["min", "Min"], ["max", "Max"]];
  const PIVOT_LIMIT = { rows: 100000, cols: 1000, fields: 8, pivots: 20 };
  const pivotFnLabel = (fn) => (PIVOT_FNS.find(([k]) => k === fn) || PIVOT_FNS[0])[1];
  let pivotSeq = 0;
  function pivotClean(o) {
    if (!o || typeof o !== "object" || !o.src || typeof o.src !== "object") return null;
    const int = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
    const s = o.src;
    const r0 = int(s.r0, 0, MAXR - 1), c0 = int(s.c0, 0, MAXC - 1), r1 = int(s.r1, 0, MAXR - 1), c1 = int(s.c1, 0, MAXC - 1);
    if (r0 === null || c0 === null || r1 === null || c1 === null || r1 < r0 || c1 < c0 || c1 - c0 >= 1000 || typeof s.sheetId !== "string") return null;
    const inSrc = (c) => Number.isInteger(c) && c >= c0 && c <= c1;
    const cols = (a) => (Array.isArray(a) ? [...new Set(a.filter(inSrc))].slice(0, PIVOT_LIMIT.fields) : []);
    const rows = cols(o.rows), cl = cols(o.cols).filter((c) => !rows.includes(c));
    const vals = (Array.isArray(o.vals) ? o.vals : []).filter((v) => v && inSrc(v.c)).map((v) => ({ c: v.c, fn: PIVOT_FNS.some(([k]) => k === v.fn) ? v.fn : "sum" })).slice(0, PIVOT_LIMIT.fields);
    const filters = (Array.isArray(o.filters) ? o.filters : []).filter((f) => f && inSrc(f.c)).map((f) => ({ c: f.c, hide: (Array.isArray(f.hide) ? f.hide : []).filter((t) => typeof t === "string").slice(0, 10000) })).slice(0, PIVOT_LIMIT.fields);
    const at = o.at && typeof o.at === "object" ? o.at : {};
    const area = o.area && typeof o.area === "object" ? o.area : {};
    return {
      id: typeof o.id === "string" && /^[\w-]{1,40}$/.test(o.id) ? o.id : `pv${Date.now().toString(36)}${(++pivotSeq).toString(36)}`,
      name: typeof o.name === "string" && /^[^\u0000-\u001f]{1,60}$/.test(o.name) ? o.name : "PivotTable1",
      src: { sheetId: s.sheetId, r0, c0, r1, c1 }, rows, cols: cl, vals, filters,
      at: { r: int(at.r, 0, MAXR - 1) || 0, c: int(at.c, 0, MAXC - 1) || 0 },
      area: { rows: int(area.rows, 0, PIVOT_LIMIT.rows + 10) || 0, cols: int(area.cols, 0, PIVOT_LIMIT.cols + 20) || 0 },
    };
  }
  /** The field names of a source block: its first row's text (a blank one is named after its column). */
  function pivotFieldNames(sh, src) {
    const out = [];
    for (let c = src.c0; c <= src.c1; c++) {
      const v = sh.get(src.r0, c), st = sh.styleAt(src.r0, c);
      const t = v === null ? "" : fmtValue(v, st && st.fmt).trim();
      out.push(t || `Column ${colName(c)}`);
    }
    // names must differ (Excel and LibreOffice match fields by name)
    const seen = new Map();
    return out.map((t) => { const k = t.toLowerCase(); const n = (seen.get(k) || 0) + 1; seen.set(k, n); return n > 1 ? `${t} ${n}` : t; });
  }
  /** Lay a pivot table out: { grid: rows of values, fmts: rows of number formats, head (header rows), total (index of the grand
   *  total row or -1), labels, keys } or { err }. */
  function computePivot(book, P) {
    const sh = book.sheetById(P.src.sheetId);
    if (!sh) return { err: "The sheet the pivot table reads was deleted." };
    const { r0, c0, r1, c1 } = P.src;
    const names = pivotFieldNames(sh, P.src);
    const nm = (c) => names[c - c0] || colName(c);
    const fmtOf = (r, c) => { const st = sh.styleAt(r, c); return st && st.fmt ? st.fmt : ""; };
    const txt = (v, f) => (v === null || v === undefined || v === "" ? "" : isErr(v) ? v.code : fmtValue(v, f));
    const hidden = P.filters.map((f) => ({ c: f.c, set: new Set(f.hide) }));
    const R = P.rows, Cc = P.cols, V = P.vals;
    const rowMap = new Map(), colMap = new Map();
    const cells = new Map(); // rowKey \u0002 colKey -> accumulators per value field
    const acc = () => V.map(() => ({ s: 0, n: 0, cnt: 0, mn: Infinity, mx: -Infinity }));
    const add = (a, v) => { for (let i = 0; i < V.length; i++) { const x = v[i]; if (x === null || x === undefined || x === "") continue; a[i].cnt++; if (typeof x === "number" && Number.isFinite(x)) { a[i].s += x; a[i].n++; if (x < a[i].mn) a[i].mn = x; if (x > a[i].mx) a[i].mx = x; } } };
    const lastR = Math.min(r1, sh.rows.length - 1);
    let records = 0;
    const vfmt = V.map(() => "");
    const keyOf = (r, list, map) => {
      if (!list.length) { if (!map.has("")) map.set("", { parts: [], vals: [] }); return ""; }
      const parts = [], vals = [];
      for (const c of list) { const v = sh.get(r, c); const f = fmtOf(r, c); parts.push(txt(v, f)); vals.push([v === "" ? null : isErr(v) ? v.code : v, f]); }
      const k = parts.join("\u0001");
      if (!map.has(k)) { if (map.size >= (list === Cc ? PIVOT_LIMIT.cols : PIVOT_LIMIT.rows)) return null; map.set(k, { parts, vals }); }
      return k;
    };
    for (let r = r0 + 1; r <= lastR; r++) {
      const row = sh.rows[r];
      if (!row) continue;
      let any = false;
      for (let c = c0; c <= Math.min(c1, row.length - 1); c++) if (row[c] !== undefined && row[c] !== null && row[c] !== "") { any = true; break; }
      if (!any) continue;
      let skip = false;
      for (const f of hidden) if (f.set.has(txt(sh.get(r, f.c), fmtOf(r, f.c)))) { skip = true; break; }
      if (skip) continue;
      records++;
      const rk = keyOf(r, R, rowMap), ck = keyOf(r, Cc, colMap);
      if (rk === null || ck === null) return { err: `The pivot table would have more than ${(rk === null ? PIVOT_LIMIT.rows : PIVOT_LIMIT.cols).toLocaleString("en-US")} ${rk === null ? "rows" : "columns"}. Use fewer or other fields.` };
      const vv = V.map((x) => sh.get(r, x.c));
      V.forEach((x, i) => { if (!vfmt[i]) { const f = fmtOf(r, x.c); if (f && typeof vv[i] === "number") vfmt[i] = f; } });
      for (const k of [`${rk}\u0002${ck}`, `${rk}\u0002\u0003`, `\u0003\u0002${ck}`, "\u0003\u0002\u0003"]) { let a = cells.get(k); if (!a) cells.set(k, (a = acc())); add(a, vv); }
    }
    // order: numbers and dates by value, text alphabetically, blanks last; field by field
    const cmpKey = (a, b) => {
      for (let i = 0; i < a.vals.length; i++) {
        const x = a.vals[i][0], y = b.vals[i][0];
        const bx = x === null || x === undefined, by = y === null || y === undefined;
        if (bx || by) { if (bx !== by) return bx ? 1 : -1; continue; }
        if (typeof x === "number" && typeof y === "number") { if (x !== y) return x - y; continue; }
        if (typeof x === "number") return -1;
        if (typeof y === "number") return 1;
        const d = String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
        if (d) return d;
      }
      return 0;
    };
    const rowKeys = [...rowMap].sort((a, b) => cmpKey(a[1], b[1]));
    const colKeys = [...colMap].sort((a, b) => cmpKey(a[1], b[1]));
    const labels = V.map((x) => `${pivotFnLabel(x.fn)} of ${nm(x.c)}`);
    const out = (a, i) => {
      if (!a) return null;
      const x = a[i], fn = V[i].fn;
      if (fn === "count") return x.cnt;
      if (fn === "sum") return x.n ? numResult(x.s) : x.cnt ? 0 : null;
      if (fn === "average") return x.n ? x.s / x.n : x.cnt ? ERR.DIV0 : null;
      if (fn === "min") return x.n ? x.mn : x.cnt ? 0 : null;
      return x.n ? x.mx : x.cnt ? 0 : null;
    };
    const ofmt = (i) => (V[i].fn === "count" ? "" : V[i].fn === "average" && !vfmt[i] ? "num" : vfmt[i]);
    const k = R.length;
    const lead = Math.max(1, k);
    const grid = [], fmts = [];
    const blankRow = (n) => new Array(n).fill(null);
    const width = lead + (V.length ? (Cc.length ? colKeys.length * V.length + V.length : V.length) : (Cc.length ? colKeys.length : 0));
    if (width > PIVOT_LIMIT.cols + 20) return { err: `The pivot table would be ${width.toLocaleString("en-US")} columns wide. Use fewer column fields.` };
    let head = 1;
    if (Cc.length) {
      head = 2;
      const top = blankRow(width), tf = blankRow(width).fill("");
      top[0] = V.length === 1 ? labels[0] : V.length ? "Values" : "";
      top[lead] = Cc.map(nm).join(" / ");
      grid.push(top); fmts.push(tf);
    }
    {
      const hr = blankRow(width), hf = blankRow(width).fill("");
      if (k) R.forEach((c, i) => { hr[i] = nm(c); }); else hr[0] = "";
      let j = lead;
      if (Cc.length) {
        for (const [, ck] of colKeys) for (let i = 0; i < Math.max(1, V.length); i++) hr[j++] = (ck.parts.join(" · ") || "(blank)") + (V.length > 1 ? ` · ${labels[i]}` : "");
        for (let i = 0; i < V.length; i++) hr[j++] = V.length > 1 ? `Total ${labels[i]}` : "Grand total";
      } else for (let i = 0; i < V.length; i++) hr[j++] = labels[i];
      grid.push(hr); fmts.push(hf);
    }
    const bodyRow = (rk, rinfo) => {
      const line = blankRow(width), lf = blankRow(width).fill("");
      if (rinfo) rinfo.vals.forEach(([v, f], i) => { line[i] = v === null ? "(blank)" : v; lf[i] = f; });
      let j = lead;
      if (Cc.length) {
        for (const [ck] of colKeys) for (let i = 0; i < Math.max(1, V.length); i++) { if (V.length) { line[j] = out(cells.get(`${rk}\u0002${ck}`), i); lf[j] = ofmt(i); } j++; }
        for (let i = 0; i < V.length; i++) { line[j] = out(cells.get(`${rk}\u0002\u0003`), i); lf[j] = ofmt(i); j++; }
      } else for (let i = 0; i < V.length; i++) { line[j] = out(cells.get(`${rk}\u0002\u0003`), i); lf[j] = ofmt(i); j++; }
      return [line, lf];
    };
    if (k) for (const [rk, info] of rowKeys) { const [a, b] = bodyRow(rk, info); grid.push(a); fmts.push(b); }
    // grand total
    const [tl, tf] = bodyRow("\u0003", null);
    tl[0] = "Grand total";
    grid.push(tl); fmts.push(tf);
    return { grid, fmts, head, total: grid.length - 1, labels, names, rowKeys, colKeys, records, lead, width };
  }
  /** The parts of one pivot table in an XLSX package: cache definition, cache records and the table definition. */
  function pivotXlsx(book, sh, P, L, cacheId) {
    const src = book.sheetById(P.src.sheetId);
    if (!src || !L || L.err) return null;
    const { r0, c0, r1, c1 } = P.src;
    const lastR = Math.min(r1, Math.max(r0, src.rows.length - 1));
    const names = L.names;
    const axis = new Set([...P.rows, ...P.cols, ...P.filters.map((f) => f.c)]);
    const fields = [];
    const records = [];
    for (let r = r0 + 1; r <= lastR; r++) {
      const row = src.rows[r];
      if (!row) continue;
      let any = false;
      for (let c = c0; c <= Math.min(c1, row.length - 1); c++) if (row[c] !== undefined && row[c] !== null && row[c] !== "") { any = true; break; }
      if (any) records.push(r);
    }
    for (let c = c0; c <= c1; c++) {
      const f = { c, name: names[c - c0], axis: axis.has(c), items: [], index: new Map(), num: 0, str: 0, blank: 0, min: Infinity, max: -Infinity };
      for (const r of records) {
        const v = src.get(r, c);
        if (v === null || v === "") f.blank++;
        else if (typeof v === "number") { f.num++; if (v < f.min) f.min = v; if (v > f.max) f.max = v; }
        else f.str++;
        if (f.axis) { const k = v === null || v === "" ? "\u0000" : typeof v === "number" ? `n${v}` : `s${isErr(v) ? v.code : String(v)}`; if (!f.index.has(k)) { f.index.set(k, f.items.length); f.items.push(v === "" ? null : v); } }
      }
      fields.push(f);
    }
    const sharedAttrs = (f) => {
      const a = [];
      if (f.num && !f.str) a.push('containsSemiMixedTypes="0"', 'containsString="0"', 'containsNumber="1"', `minValue="${numText(f.min)}"`, `maxValue="${numText(f.max)}"`);
      else if (f.num) a.push('containsMixedTypes="1"', 'containsNumber="1"');
      if (f.blank) a.push('containsBlank="1"');
      return a.length ? " " + a.join(" ") : "";
    };
    const itemXml = (v) => (v === null ? "<m/>" : typeof v === "number" ? `<n v="${numText(v)}"/>` : typeof v === "boolean" ? `<b v="${v ? 1 : 0}"/>` : isErr(v) ? `<e v="${xmlEsc(v.code)}"/>` : `<s v="${xmlEsc(String(v))}"/>`);
    const cacheFields = fields.map((f) => `<cacheField name="${xmlEsc(f.name)}" numFmtId="0"><sharedItems${sharedAttrs(f)}${f.axis ? ` count="${f.items.length}">${f.items.map(itemXml).join("")}</sharedItems>` : "/>"}</cacheField>`).join("");
    const def = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1" refreshOnLoad="1" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3"'
      + ` recordCount="${records.length}"><cacheSource type="worksheet"><worksheetSource ref="${a1(r0, c0)}:${a1(Math.max(lastR, r0 + 1), c1)}" sheet="${xmlEsc(src.name)}"/></cacheSource><cacheFields count="${fields.length}">${cacheFields}</cacheFields></pivotCacheDefinition>`;
    const recs = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<pivotCacheRecords xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" count="' + records.length + '">'];
    for (const r of records) {
      let line = "<r>";
      for (const f of fields) {
        const v = src.get(r, f.c);
        if (f.axis) { const k = v === null || v === "" ? "\u0000" : typeof v === "number" ? `n${v}` : `s${isErr(v) ? v.code : String(v)}`; line += `<x v="${f.index.get(k)}"/>`; }
        else line += itemXml(v === "" ? null : v);
      }
      recs.push(line + "</r>");
    }
    recs.push("</pivotCacheRecords>");
    // the table: tabular layout without subtotals, as this editor draws it
    const idx = (c) => c - c0;
    const pf = fields.map((f) => {
      const ax = P.rows.includes(f.c) ? "axisRow" : P.cols.includes(f.c) ? "axisCol" : P.filters.some((x) => x.c === f.c) ? "axisPage" : "";
      const isData = P.vals.some((v) => v.c === f.c);
      const filt = P.filters.find((x) => x.c === f.c);
      const hide = filt ? new Set(filt.hide) : null;
      const items = ax ? `<items count="${f.items.length}">${f.items.map((v, i) => `<item x="${i}"${hide && hide.has(v === null ? "" : typeof v === "number" ? fmtValue(v, "") : isErr(v) ? v.code : String(v)) ? ' h="1"' : ""}/>`).join("")}</items>` : "";
      return `<pivotField${ax ? ` axis="${ax}"` : ""}${isData ? ' dataField="1"' : ""} compact="0" outline="0" showAll="0" defaultSubtotal="0"${hide && hide.size ? ' multipleItemSelectionAllowed="1"' : ""}>${items}</pivotField>`;
    }).join("");
    // rowItems / colItems from the laid-out keys (Excel rebuilds them on refresh; they are written so the file is complete)
    const itemIndex = (c, v) => { const f = fields[idx(c)]; const k = v === null || v === "(blank)" ? "\u0000" : typeof v === "number" ? `n${v}` : `s${String(v)}`; return f.index.has(k) ? f.index.get(k) : 0; };
    let rowItems = "";
    if (P.rows.length) {
      let prev = null;
      const its = L.rowKeys.map(([, info]) => {
        const ix = info.vals.map(([v], i) => itemIndex(P.rows[i], v));
        let same = 0;
        if (prev) while (same < ix.length - 1 && prev[same] === ix[same]) same++;
        prev = ix;
        return `<i${same ? ` r="${same}"` : ""}>${ix.slice(same).map((x) => (x ? `<x v="${x}"/>` : "<x/>")).join("")}</i>`;
      });
      rowItems = `<rowFields count="${P.rows.length}">${P.rows.map((c) => `<field x="${idx(c)}"/>`).join("")}</rowFields><rowItems count="${its.length + 1}">${its.join("")}<i t="grand"><x/></i></rowItems>`;
    } else rowItems = '<rowItems count="1"><i/></rowItems>';
    const multiV = P.vals.length > 1;
    const colFieldList = [...P.cols.map(idx), ...(multiV ? [-2] : [])];
    let colItems;
    if (P.cols.length) {
      const its = [];
      for (const [, info] of L.colKeys) {
        const ix = info.vals.map(([v], i) => itemIndex(P.cols[i], v));
        if (multiV) P.vals.forEach((_, d) => its.push(`<i${d ? ` r="${ix.length}" i="${d}"` : ""}>${d ? `<x v="${d}"/>` : ix.map((x) => (x ? `<x v="${x}"/>` : "<x/>")).join("") + "<x/>"}</i>`));
        else its.push(`<i>${ix.map((x) => (x ? `<x v="${x}"/>` : "<x/>")).join("")}</i>`);
      }
      if (multiV) P.vals.forEach((_, d) => its.push(`<i t="grand"${d ? ` i="${d}"` : ""}><x${d ? ` v="${d}"` : ""}/></i>`)); else its.push('<i t="grand"><x/></i>');
      colItems = `<colItems count="${its.length}">${its.join("")}</colItems>`;
    } else colItems = multiV ? `<colItems count="${P.vals.length}">${P.vals.map((_, d) => `<i${d ? ` i="${d}"` : ""}><x${d ? ` v="${d}"` : ""}/></i>`).join("")}</colItems>` : '<colItems count="1"><i/></colItems>';
    const colFields = colFieldList.length ? `<colFields count="${colFieldList.length}">${colFieldList.map((x) => `<field x="${x}"/>`).join("")}</colFields>` : "";
    const pageFields = P.filters.length ? `<pageFields count="${P.filters.length}">${P.filters.map((f) => `<pageField fld="${idx(f.c)}" hier="-1"/>`).join("")}</pageFields>` : "";
    const dataFields = P.vals.length ? `<dataFields count="${P.vals.length}">${P.vals.map((v, i) => `<dataField name="${xmlEsc(L.labels[i])}" fld="${idx(v.c)}"${v.fn === "sum" ? "" : ` subtotal="${v.fn}"`} baseField="0" baseItem="0"/>`).join("")}</dataFields>` : "";
    const ref = `${a1(P.at.r, P.at.c)}:${a1(P.at.r + L.grid.length - 1, P.at.c + L.width - 1)}`;
    const firstHeaderRow = 1, firstDataRow = L.head, firstDataCol = Math.max(1, P.rows.length);
    const table = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
      + ` name="${xmlEsc(P.name)}" cacheId="${cacheId}" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="Values" grandTotalCaption="Grand total" updatedVersion="6" minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" createdVersion="6" indent="0" compact="0" compactData="0" outline="0" outlineData="0" gridDropZones="1" multipleFieldFilters="0">`
      + `<location ref="${ref}" firstHeaderRow="${firstHeaderRow}" firstDataRow="${firstDataRow}" firstDataCol="${firstDataCol}"${P.filters.length ? ` rowPageCount="${P.filters.length}" colPageCount="1"` : ""}/>`
      + `<pivotFields count="${fields.length}">${pf}</pivotFields>${rowItems}${colFields}${colItems}${pageFields}${dataFields}`
      + '<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/></pivotTableDefinition>';
    return { def, recs: recs.join(""), table };
  }
  /** One pivot table as an ODF DataPilot (LibreOffice's pivot table). */
  function pivotOds(book, sh, P, L) {
    const src = book.sheetById(P.src.sheetId);
    if (!src || !L || L.err) return "";
    const q = (x) => (/^[A-Za-z_][\w]*$/.test(x) ? x : `'${x.replace(/'/g, "''")}'`);
    const { r0, c0, r1, c1 } = P.src;
    const lastR = Math.min(r1, Math.max(r0 + 1, src.rows.length - 1));
    const target = `${q(sh.name)}.${a1(P.at.r, P.at.c)}:${q(sh.name)}.${a1(P.at.r + L.grid.length - 1, P.at.c + L.width - 1)}`;
    const source = `${q(src.name)}.${a1(r0, c0)}:${q(src.name)}.${a1(lastR, c1)}`;
    const level = '<table:data-pilot-level table:show-empty="false"><table:data-pilot-subtotals/></table:data-pilot-level>';
    const f = [];
    const nm = (c) => L.names[c - c0];
    // a filter's hidden values are members not displayed
    for (const x of P.filters) {
      const mem = x.hide.slice(0, 10000).map((t) => `<table:data-pilot-member table:name="${xmlEsc(t)}" table:display="false" table:show-details="true"/>`).join("");
      f.push(`<table:data-pilot-field table:source-field-name="${xmlEsc(nm(x.c))}" table:orientation="page"><table:data-pilot-level table:show-empty="false"><table:data-pilot-subtotals/>${mem ? `<table:data-pilot-members>${mem}</table:data-pilot-members>` : ""}</table:data-pilot-level></table:data-pilot-field>`);
    }
    for (const c of P.rows) f.push(`<table:data-pilot-field table:source-field-name="${xmlEsc(nm(c))}" table:orientation="row">${level}</table:data-pilot-field>`);
    for (const c of P.cols) f.push(`<table:data-pilot-field table:source-field-name="${xmlEsc(nm(c))}" table:orientation="column">${level}</table:data-pilot-field>`);
    for (const v of P.vals) f.push(`<table:data-pilot-field table:source-field-name="${xmlEsc(nm(v.c))}" table:orientation="data" table:function="${v.fn}"/>`);
    if (P.vals.length > 1) f.push('<table:data-pilot-field table:source-field-name="" table:is-data-layout-field="true" table:orientation="column"/>');
    return `<table:data-pilot-table table:name="${xmlEsc(P.name)}" table:target-range-address="${xmlEsc(target)}" table:grand-total="both" table:show-filter-button="false" table:drill-down-on-double-click="false"><table:source-cell-range table:cell-range-address="${xmlEsc(source)}"/>${f.join("")}</table:data-pilot-table>`;
  }
  /** Pivot tables read back from an XLSX package: the parts of one sheet's pivotTable relations, as plain definitions keyed by source
   *  sheet name (resolved to sheet ids once every sheet is known). */
  function readPivotXlsx(tableXml, cacheXml) {
    if (!tableXml || !cacheXml) return null;
    const src = /<worksheetSource\b([^>]*)\/?>/.exec(cacheXml);
    if (!src) return null;
    const sa = attrs(src[1]);
    const m = /^\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)$/i.exec(sa.ref || "");
    if (!m || !sa.sheet) return null;
    const r0 = +m[2] - 1, c0 = colIndex(m[1].toUpperCase()), r1 = +m[4] - 1, c1 = colIndex(m[3].toUpperCase());
    if (!(r0 >= 0 && r1 >= r0 && c0 >= 0 && c1 >= c0 && c1 - c0 < 1000 && r1 < MAXR)) return null;
    const ta = attrs((/<pivotTableDefinition\b([^>]*)>/.exec(tableXml) || [])[1] || "");
    const loc = attrs((/<location\b([^>]*)\/?>/.exec(tableXml) || [])[1] || "");
    const lm = /^([A-Z]{1,3})(\d+)/i.exec(loc.ref || "");
    if (!lm) return null;
    const list = (tag) => { const x = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(tableXml); return x ? [...x[1].matchAll(/<field\b[^>]*\bx="(-?\d+)"/g)].map((y) => +y[1]).filter((y) => y >= 0 && y <= c1 - c0).map((y) => c0 + y) : []; };
    const vals = [];
    const df = /<dataFields\b[^>]*>([\s\S]*?)<\/dataFields>/.exec(tableXml);
    if (df) for (const x of df[1].matchAll(/<dataField\b([^>]*)\/?>/g)) { const a = attrs(x[1]); const fld = +a.fld; if (fld >= 0 && fld <= c1 - c0) vals.push({ c: c0 + fld, fn: a.subtotal || "sum" }); }
    const filters = [];
    const pg = /<pageFields\b[^>]*>([\s\S]*?)<\/pageFields>/.exec(tableXml);
    if (pg) for (const x of pg[1].matchAll(/<pageField\b([^>]*)\/?>/g)) { const fld = +attrs(x[1]).fld; if (fld >= 0 && fld <= c1 - c0) filters.push({ c: c0 + fld, hide: [] }); }
    // hidden items of filter fields: <item x="i" h="1"/> against the cache's shared items
    if (filters.length) {
      const pfs = [...tableXml.matchAll(/<pivotField\b[^>]*?(?:\/>|>([\s\S]*?)<\/pivotField>)/g)];
      const cfs = [...cacheXml.matchAll(/<cacheField\b[^>]*?(?:\/>|>([\s\S]*?)<\/cacheField>)/g)];
      for (const f of filters) {
        const fi = f.c - c0, body = pfs[fi] && pfs[fi][1], cbody = cfs[fi] && cfs[fi][1];
        if (!body || !cbody) continue;
        const shared = [...cbody.matchAll(/<(s|n|m|b|e|d)\b(?:[^>]*\bv="([^"]*)")?[^>]*\/>/g)].map((y) => (y[1] === "m" ? "" : y[1] === "n" ? fmtValue(+y[2], "") : xmlUnesc(y[2] || "")));
        for (const it of body.matchAll(/<item\b([^>]*)\/>/g)) { const a = attrs(it[1]); if (a.h === "1" && a.x !== undefined && shared[+a.x] !== undefined) f.hide.push(shared[+a.x]); }
      }
    }
    const firstHeaderRow = +loc.firstHeaderRow || 0;
    // the table this editor writes starts at the location's top-left cell; a compact Excel layout one row higher has a header row more
    return { name: ta.name || "PivotTable1", srcSheet: xmlUnesc(sa.sheet), src: { r0, c0, r1, c1 }, rows: list("rowFields"), cols: list("colFields"), vals, filters, at: { r: +lm[2] - 1 - (firstHeaderRow > 1 ? firstHeaderRow - 1 : 0), c: colIndex(lm[1].toUpperCase()) } };
  }
  /** Pivot tables (DataPilots) of an ODS content.xml document. */
  function readPivotOds(doc, T) {
    const out = [];
    for (const dp of doc.getElementsByTagNameNS(T, "data-pilot-table")) {
      if (out.length >= PIVOT_LIMIT.pivots * 10) break;
      const srcEl = dp.getElementsByTagNameNS(T, "source-cell-range")[0];
      if (!srcEl) continue;
      const cell = (x) => { const y = /^\$?(?:'((?:[^']|'')*)'|([^.']*))\.\$?([A-Z]{1,3})\$?(\d+)$/i.exec(x || ""); return y ? { sheet: y[1] !== undefined ? y[1].replace(/''/g, "'") : y[2], c: colIndex(y[3].toUpperCase()), r: +y[4] - 1 } : null; };
      const [sa, sb] = (srcEl.getAttributeNS(T, "cell-range-address") || "").split(":");
      const [ta] = (dp.getAttributeNS(T, "target-range-address") || "").split(":");
      const A = cell(sa), B = cell(sb), Tg = cell(ta);
      if (!A || !B || !Tg || B.r < A.r || B.c < A.c || B.c - A.c >= 1000) continue;
      const fields = [...dp.children].filter((x) => x.localName === "data-pilot-field");
      out.push({ name: dp.getAttributeNS(T, "name") || "PivotTable1", srcSheet: A.sheet, src: { r0: A.r, c0: A.c, r1: B.r, c1: B.c }, tgtSheet: Tg.sheet, at: { r: Tg.r, c: Tg.c },
        fields: fields.slice(0, 200).map((x) => ({ name: x.getAttributeNS(T, "source-field-name") || "", or: x.getAttributeNS(T, "orientation") || "", fn: (x.getAttributeNS(T, "function") || "sum").toLowerCase().replace(/^.*:/, ""), layout: x.getAttributeNS(T, "is-data-layout-field") === "true",
          hide: [...x.getElementsByTagNameNS(T, "data-pilot-member")].slice(0, 10000).filter((m) => m.getAttributeNS(T, "display") === "false").map((m) => m.getAttributeNS(T, "name") || "") })) });
    }
    return out;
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
  /** A number written with a decimal comma (1.234,5 or 12,5 or 1.234) as one with a decimal point; anything else unchanged. */
  /** Where numbers use a decimal comma, dates are written day first (15.01.2024 or 15/01/2024): those as ISO dates. */
  const decComma = (t) => {
    if (/^\s*[-+]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?\s*%?\s*$/.test(t) && /[.,]/.test(t)) return t.replace(/\./g, "").replace(",", ".");
    const d = /^\s*(\d{1,2})[./](\d{1,2})[./](\d{4})(\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*$/.exec(t);
    if (d && +d[1] >= 1 && +d[1] <= 31 && +d[2] >= 1 && +d[2] <= 12) return `${d[3]}-${d[2].padStart(2, "0")}-${d[1].padStart(2, "0")}${d[4] || ""}`;
    return t;
  };
  /** Text after its first n lines (a preamble before the table). */
  function skipLines(text, n) {
    let i = 0;
    for (let k = 0; k < n; k++) { const j = text.indexOf("\n", i); if (j < 0) return ""; i = j + 1; }
    return i ? text.slice(i) : text;
  }
  /** Parse delimited text into a Sheet. Yields to the page every few ms; progress(fraction). Never evaluates formulas.
   *  o: { text: keep every cell as typed text, dec: "," when numbers use a decimal comma }. */
  async function parseDelimited(text, delim, name, progress, budget, o) {
    const asText = !!(o && o.text), dec = o && o.dec === ",";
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
        if (val !== "" && asText) row[c] = val;
        else if (val !== "") {
          const p = parseInput(dec ? decComma(val) : val, true);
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
      if (cells > LIMIT.cells) throw new LimitError(`This file has more than ${(LIMIT.cells / 1e6).toFixed(0)} million cells, more than this editor can hold. Split it first or open fewer columns.`);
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
    if (typeof v === "number") return shown || (st && isDateFmt(st.fmt)) ? fmtValue(v, st && st.fmt) : fmtGeneral(v);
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
  async function streamBytes(stream, max) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (max && total > max) { try { await reader.cancel(); } catch { /* ignore */ } throw new LimitError(`This workbook unpacks to more than ${fmtBytes(LIMIT.unzipped)} of data, more than this editor can open. Save it as CSV, or split it into smaller workbooks.`); }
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
        if (spent > (budget || LIMIT.unzipped)) throw new LimitError(`This workbook unpacks to more than ${fmtBytes(budget || LIMIT.unzipped)} of data, more than this editor can open. Save it as CSV, or split it into smaller workbooks.`);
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
      const crc = window.OXI_ZIP.crc32(data);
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
  /** An XLSX number format (built-in id, or a custom formatCode) as this editor's format; "gen" when none is equivalent. */
  function fmtFromXlsx(id, code) {
    if (code) return fmtFromCode(code) || "gen";
    const B = { 1: "fix:0", 2: "fix", 3: "num:0", 4: "num", 5: "usd:0", 6: "usd:0", 7: "usd", 8: "usd", 9: "pct:0", 10: "pct", 11: "sci", 12: "frac", 13: "frac:2", 41: "num:0", 42: "usd:0a", 43: "num", 44: "usd:a", 48: "sci:1", 14: "date:mdy", 15: "date:dmons", 16: "date:dmon", 17: "date:dmon", 18: "time:hmp", 19: "time:hmsp", 20: "time:hm", 21: "time",
      22: "datetime:mdy", 37: "num:0", 38: "num:0", 39: "num", 40: "num", 45: "time", 46: "time", 47: "time", 49: "text" };
    return B[id] || "gen";
  }
  /** OOXML border styles as this editor's lines (BD_LINES: every one has a line of its own); an unknown name reads as thin. */
  const XL_LINE = new Map(BD_LINES.map((n, i) => [n, i]).filter(([n]) => n));
  /* ---- colours in OOXML: rgb, theme (with tint), indexed, auto */
  const INDEXED = "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333".split(" ");
  const OFFICE_THEME = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"]; // lt1 dk1 lt2 dk2 accent1-6 hlink folHlink
  function tintHex(hex, tint) {
    if (!tint) return hex;
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let hh = 0, ss = 0, l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      ss = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      hh = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      hh /= 6;
    }
    l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
    l = Math.min(1, Math.max(0, l));
    const q = l < 0.5 ? l * (1 + ss) : l + ss - l * ss, p = 2 * l - q;
    const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    if (ss === 0) r = g = b = l; else { r = f(hh + 1 / 3); g = f(hh); b = f(hh - 1 / 3); }
    const h2 = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
    return `#${h2(r)}${h2(g)}${h2(b)}`;
  }
  /** The "#rrggbb" of a <color>/<fgColor> element's attributes, or "" for automatic or unreadable. */
  function xlColor(a, theme) {
    if (!a) return "";
    if (a.rgb && /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(a.rgb)) return `#${a.rgb.slice(-6)}`.toLowerCase();
    if (a.theme !== undefined && /^\d+$/.test(a.theme)) { const t = (theme || OFFICE_THEME)[+a.theme]; return t ? tintHex(`#${t}`.toLowerCase(), Number(a.tint) || 0) : ""; }
    if (a.indexed !== undefined && /^\d+$/.test(a.indexed)) { const t = INDEXED[+a.indexed]; return t ? `#${t}`.toLowerCase() : ""; }
    return "";
  }
  function parseTheme(xml) {
    const out = OFFICE_THEME.slice();
    const scheme = /<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/.exec(xml);
    if (!scheme) return out;
    const order = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
    order.forEach((name, i) => {
      const m = new RegExp(`<a:${name}\\b[^>]*>([\\s\\S]*?)</a:${name}>`).exec(scheme[1]);
      if (!m) return;
      const c = /<a:srgbClr\b[^>]*\bval="([0-9a-fA-F]{6})"/.exec(m[1]) || /<a:sysClr\b[^>]*\blastClr="([0-9a-fA-F]{6})"/.exec(m[1]);
      if (c) out[i] = c[1].toUpperCase();
    });
    return out;
  }
  const xlFlag = (tag, inner) => { const m = new RegExp(`<${tag}\\b([^>]*?)/?>`).exec(inner); if (!m) return false; const a = attrs(m[1]); return !(a.val === "0" || a.val === "false" || (tag === "u" && a.val === "none")); };
  /** cellXfs of a styles.xml as editor styles (null where an xf looks like the default). Reads fonts, fills, borders, alignment and number formats. */
  /** How much of a cell each Excel fill pattern inks with its pattern colour (the share of pattern pixels in its 8×8 tile). */
  const XL_PATTERN_INK = { gray0625: 0.0625, gray125: 0.125, lightGray: 0.25, mediumGray: 0.5, darkGray: 0.75,
    lightHorizontal: 0.25, lightVertical: 0.25, lightDown: 0.25, lightUp: 0.25, lightGrid: 0.4375, lightTrellis: 0.375,
    darkHorizontal: 0.5, darkVertical: 0.5, darkDown: 0.5, darkUp: 0.5, darkGrid: 0.75, darkTrellis: 0.75 };
  function parseXlsxStyles(t, theme) {
    const fmts = new Map();
    for (const m of t.matchAll(/<numFmt\b([^>]*)\/?>/g)) { const a = attrs(m[1]); fmts.set(+a.numFmtId, a.formatCode || ""); }
    const block = (tag) => (new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(t) || [])[1] || "";
    const fonts = [...block("fonts").matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].slice(0, 20000).map((m) => {
      const inner = m[1] || "";
      const col = /<color\b([^>]*?)\/?>/.exec(inner);
      let fg = xlColor(col ? attrs(col[1]) : null, theme);
      if (fg === "#000000") fg = "";
      const sz = /<sz\b[^>]*\bval="([\d.]+)"/.exec(inner);
      return { b: xlFlag("b", inner), i: xlFlag("i", inner), u: xlFlag("u", inner), sk: xlFlag("strike", inner), fg, sz: sz ? +sz[1] : 0 };
    });
    const baseSz = fonts[0] && fonts[0].sz ? fonts[0].sz : DEFAULT_PT;
    const fills = [...block("fills").matchAll(/<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g)].slice(0, 20000).map((m) => {
      const gf = /<gradientFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/gradientFill>)/.exec(m[1] || "");
      if (gf) {
        const a = attrs(gf[1]);
        const stops = [...(gf[2] || "").matchAll(/<stop\b([^>]*?)>([\s\S]*?)<\/stop>/g)].slice(0, 8).map((sm) => {
          const cm = /<color\b([^>]*?)\/?>/.exec(sm[2]);
          return [(cm && xlColor(attrs(cm[1]), theme)) || "#ffffff", Math.max(0, Math.min(1, Number(attrs(sm[1]).position) || 0))];
        }).sort((x, y) => x[1] - y[1]);
        if (!stops.length) return { bg: "", gd: "" };
        if (stops.length === 1) return { bg: stops[0][0], gd: "" };
        const n = (v, d) => { const x = Number(v); return Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : d; };
        const head = a.type === "path" ? `p${n(a.left, 0)},${n(a.right, 0)},${n(a.top, 0)},${n(a.bottom, 0)}` : `l${Number(a.degree) || 0}`;
        return { bg: gdAverage(stops), gd: normGd(`${head};${stops.map(([c, q]) => `${c}@${q}`).join(";")}`) };
      }
      const pf = /<patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/patternFill>)/.exec(m[1] || "");
      if (!pf) return { bg: "", gd: "" };
      const type = attrs(pf[1]).patternType || "none";
      if (type === "none") return { bg: "", gd: "" };
      const fgc = /<fgColor\b([^>]*?)\/?>/.exec(pf[2] || ""), bgc = /<bgColor\b([^>]*?)\/?>/.exec(pf[2] || "");
      const fgx = (fgc && xlColor(attrs(fgc[1]), theme)) || (type === "solid" ? "" : "#000000");
      if (type === "solid") return { bg: fgx, gd: "" };
      // A hatch or dot pattern: the editor shows its overall tone, the pattern colour mixed over the background at the pattern's ink coverage.
      const ink = XL_PATTERN_INK[type];
      if (ink === undefined) return { bg: "", gd: "" };
      const bgx = (bgc && xlColor(attrs(bgc[1]), theme)) || "#ffffff";
      const f = parseInt(fgx.slice(1), 16), b = parseInt(bgx.slice(1), 16);
      const mixc = (sh) => Math.round(((b >> sh) & 255) * (1 - ink) + ((f >> sh) & 255) * ink).toString(16).padStart(2, "0");
      return { bg: `#${mixc(16)}${mixc(8)}${mixc(0)}`, gd: "" };
    });
    const borders = [...block("borders").matchAll(/<border\b([^>]*?)(?:\/>|>([\s\S]*?)<\/border>)/g)].slice(0, 20000).map((m) => {
      const lv = { t: 0, r: 0, b: 0, l: 0, u: 0, d: 0 }, cl = { t: "", r: "", b: "", l: "", u: "", d: "" };
      const ba = attrs(m[1] || "");
      const on = (v) => v === "1" || v === "true";
      for (const sm of (m[2] || "").matchAll(/<(left|right|top|bottom|start|end|diagonal)\b([^>]*?)(?:\/>|>[\s\S]*?<\/\1>)/g)) {
        const st = attrs(sm[2]).style;
        if (!st || st === "none") continue;
        const ln = XL_LINE.get(st) || 1;
        const cm = /<color\b([^>]*?)\/?>/.exec(sm[0]);
        const col = cm ? xlColor(attrs(cm[1]), theme) : "";
        if (sm[1] === "diagonal") { if (on(ba.diagonalUp)) { lv.u = ln; cl.u = col; } if (on(ba.diagonalDown)) { lv.d = ln; cl.d = col; } continue; }
        const side = sm[1] === "left" || sm[1] === "start" ? "l" : sm[1] === "right" || sm[1] === "end" ? "r" : sm[1] === "top" ? "t" : "b";
        lv[side] = ln; cl[side] = col;
      }
      return { bd: bdOf(lv.t, lv.r, lv.b, lv.l, lv.u, lv.d), cl };
    });
    const xfXml = block("cellXfs");
    return [...xfXml.matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)].slice(0, 65000).map((m) => {
      const a = attrs(m[1]);
      const al = attrs((/<alignment\b([^>]*)\/?>/.exec(m[2] || "") || [])[1] || "");
      const id = +(a.numFmtId || 0);
      const f = fonts[+(a.fontId || 0)] || {};
      const sz = f.sz && f.sz !== baseSz ? f.sz : 0;
      return style({
        b: f.b ? 1 : 0, i: f.i ? 1 : 0, u: f.u ? 1 : 0, sk: f.sk ? 1 : 0, fg: f.fg || "", sz,
        bg: (fills[+(a.fillId || 0)] || {}).bg || "", gd: (fills[+(a.fillId || 0)] || {}).gd || "", bd: (borders[+(a.borderId || 0)] || {}).bd || "",
        bk: (() => { const cl = (borders[+(a.borderId || 0)] || {}).cl; return cl ? bkOf(bdKeep(cl.t, f.fg), bdKeep(cl.r, f.fg), bdKeep(cl.b, f.fg), bdKeep(cl.l, f.fg), bdKeep(cl.u, f.fg), bdKeep(cl.d, f.fg)) : ""; })(),
        al: al.horizontal === "center" || al.horizontal === "centerContinuous" ? "c" : al.horizontal === "right" ? "r" : al.horizontal === "left" ? "l" : "",
        va: al.vertical === "top" ? "t" : al.vertical === "center" ? "m" : al.vertical === "bottom" ? "b" : "",
        wr: al.wrapText === "1" || al.wrapText === "true" ? 1 : 0,
        fmt: fmtFromXlsx(id, fmts.get(id)),
      });
    });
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
    let sst = [], xfs = [], theme = null, dxfs = [];
    for (const r of rels.values()) if (/\/theme$/.test(r.type)) { const t = await text(r.target); if (t) theme = parseTheme(t); }
    for (const r of rels.values()) {
      if (/sharedStrings$/.test(r.type)) { const t = await text(r.target); if (t) sst = [...t.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((m) => (m[1] ? tText(m[1]) : "")); }
      else if (/\/styles$/.test(r.type)) {
        const t = await text(r.target);
        if (t) { xfs = parseXlsxStyles(t, theme); dxfs = parseDxfs(t, theme); }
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
      const out = { name: a.name || `Sheet${sheets.length + 1}`, rows: [], fx: [], st: [], colW: [], freeze: 0, freezeC: 0, hiddenR: [], hiddenC: [], outR: [], outC: [], cf: [], dv: [], notes: [], charts: [], merges: [], rowH: [], dropped: 0, rowSt: new Map(), colSt: new Map() };
      if (xml.includes("<conditionalFormatting")) out.cf = readCfXlsx(xml, dxfs);
      if (xml.includes("ataValidation")) out.dv = readDvXlsx(xml);
      if (xml.includes("<autoFilter")) out.af = readAutoFilter(xml);
      const srels = await relsOf(rel.target);
      out.notes = await readXlsxNotes(srels, text);
      const pane = /<pane\b([^>]*)\/?>/.exec(xml);
      if (pane) {
        const p = attrs(pane[1]);
        if (p.state === "frozen" || p.state === "frozenSplit") { out.freeze = clamp(Math.trunc(+p.ySplit) || 0, 0, 1000); out.freezeC = clamp(Math.trunc(+p.xSplit) || 0, 0, 200); }
      }
      // whole-column looks (<col style>) and whole-row looks (<row s customFormat="1">) stay column and row looks: nothing is made for the cells they cover
      const colSt = out.colSt, rowSt = out.rowSt;
      let colWork = 0;
      for (const cm of xml.matchAll(/<col\b([^>]*)\/?>/g)) {
        const ca = attrs(cm[1]);
        const lo = Math.max(1, +ca.min || 1), hiAll = Math.min(Math.max(+ca.max || lo, lo), MAXC);
        if (!(lo <= MAXC)) continue;
        if (ca.style) { const xs = xfs[+ca.style]; if (xs) for (let c = lo; c <= hiAll && colWork < ROWCOL.work; c++, colWork++) colSt.set(c - 1, xs); }
        if ((ca.hidden === "1" || ca.hidden === "true") && hiAll - lo < 2000) for (let c = lo; c <= hiAll; c++) out.hiddenC.push(c - 1);
        if (+ca.outlineLevel >= 1 && hiAll - lo < 2000) for (let c = lo; c <= hiAll; c++) out.outC.push([c - 1, Math.min(OUTLINE_MAX, Math.trunc(+ca.outlineLevel))]);
        if (!ca.width) continue;
        const hi = Math.min(hiAll, lo + 200);
        for (let c = lo; c <= hi; c++) out.colW[c - 1] = clamp(Math.round(+ca.width * 7 + 5), 24, 800);
      }
      const shared = new Map();
      let row = -1, col = -1, rowStyle = null;
      for (const x of xml.matchAll(/<row\b([^>]*?)\/?>|<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (x[1] !== undefined) {
          const ra = attrs(x[1]);
          row = ra.r ? +ra.r - 1 : row + 1; col = -1;
          rowStyle = (ra.customFormat === "1" || ra.customFormat === "true") && ra.s ? xfs[+ra.s] || null : null;
          if (rowStyle && row >= 0 && row < MAXR && rowSt.size < ROWCOL.rows) rowSt.set(row, rowStyle);
          if ((ra.hidden === "1" || ra.hidden === "true") && row >= 0 && row < MAXR && out.hiddenR.length < ROWCOL.rows) out.hiddenR.push(row);
          if (+ra.outlineLevel >= 1 && row >= 0 && row < MAXR && out.outR.length < ROWCOL.rows) out.outR.push([row, Math.min(OUTLINE_MAX, Math.trunc(+ra.outlineLevel))]);
          const ht = +ra.ht;
          if (ht > 0 && row >= 0 && row < MAXR && (ra.customHeight === "1" || ra.customHeight === "true" || ht * 4 / 3 > 26) && out.rowH.length < 100000) out.rowH.push([row, Math.min(409 * 4 / 3, Math.round(ht * 4 / 3))]);
          continue;
        }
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
          if (xf && isDateFmt(xf.fmt)) v += 1462;
        }
        const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
        if (fm) {
          const fa = attrs(fm[1]);
          let src = fm[2] ? "=" + ooxmlUnesc(xmlUnesc(fm[2])).replace(/_xlfn\.|_xlws\./gi, "") : null;
          if (fa.t === "shared" && fa.si !== undefined) {
            if (src) shared.set(fa.si, { r: row, c: col, src });
            else { const ms = shared.get(fa.si); if (ms) src = shiftFormula(ms.src, row - ms.r, col - ms.c); }
          }
          // an array formula (Excel 365's dynamic arrays are saved so too): the cells of its ref are its array, not values of their own
          let sp = 0;
          if (fa.t === "array" && fa.ref) { const am = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(fa.ref); if (am && am[3]) { const rr = +am[4] - +am[2] + 1, cc = colIndex(am[3]) - colIndex(am[1]) + 1; if (rr >= 1 && cc >= 1 && rr * cc <= ARR_MAX) sp = [rr, cc]; } }
          if (src) out.fx.push([row, col, src, sp]);
        }
        if (v !== null && v !== "") { const rr = out.rows[row] || (out.rows[row] = []); rr[col] = v; }
        // a cell's own look; one equal to what its row or column gives it is not kept. A cell that names the default look inside a styled row or column keeps it (PLAIN).
        const s = ca.s ? xfs[+ca.s] : null;
        const inh = rowStyle || (colSt.size ? colSt.get(col) : null) || null;
        if (s) { if (s !== inh) out.st.push([row, col, s]); }
        else if (ca.s !== undefined && inh) out.st.push([row, col, PLAIN]);
        if (++cells > limitCells) throw new LimitError(`This workbook has more than ${(LIMIT.cells / 1e6).toFixed(0)} million cells, more than this editor can hold.`);
      }
      // merged cells: <mergeCells><mergeCell ref="A1:C2"/>…
      const rawMerges = [];
      for (const mm of xml.matchAll(/<mergeCell\b[^>]*?\bref="\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?"/g)) {
        if (rawMerges.length >= 4 * MERGE_LIMIT.count) { out.dropped++; continue; }
        const c0 = colIndex(mm[1]), r0 = +mm[2] - 1, c1 = mm[3] ? colIndex(mm[3]) : c0, r1 = mm[4] ? +mm[4] - 1 : r0;
        rawMerges.push({ r0, c0, r1, c1 });
      }
      const cm = cleanMerges(rawMerges);
      out.merges = cm.list;
      out.dropped += cm.dropped;
      out.chartsSkipped = 0;
      out.charts = await readXlsxCharts(srels, text, relsOf, out.name, out.colW, new Map(out.rowH), () => { out.chartsSkipped++; });
      out.pivots = [];
      for (const pr of srels.values()) {
        if (!/\/pivotTable$/.test(pr.type) || out.pivots.length >= PIVOT_LIMIT.pivots) continue;
        try {
          const tx = await text(pr.target);
          const prels = await relsOf(pr.target);
          let cx = null;
          for (const q of prels.values()) if (/\/pivotCacheDefinition$/.test(q.type)) cx = await text(q.target);
          const P = readPivotXlsx(tx, cx);
          if (P) out.pivots.push(P);
        } catch (e) { if (e && /DTD/.test(e.message)) throw e; }
      }
      sheets.push(out);
    }
    sheets.names = readDefinedNames(wb, sheets.map((x) => x.name));
    return sheets;
  }
  /** A name a workbook may define: a letter or _ first, then letters, digits, _ and dots; not a cell (A1, R1C1) and not R, C, TRUE or FALSE. */
  const NAME_RX = /^[A-Za-z_À-￿][\w.À-￿]{0,254}$/;
  /** A formula with its references to renamed sheets (map: old name in lower case -> new name) rewritten. */
  function renameRefs(src, map) {
    const nm = (x) => (x === null || x === undefined ? x : map.get(x.toLowerCase()) || x);
    return mapRefs(String(src), (t) => (t.sheet !== null && (map.has(t.sheet.toLowerCase()) || (t.sheet2 && map.has(t.sheet2.toLowerCase()))) ? { ...t, sheet: nm(t.sheet), sheet2: nm(t.sheet2) } : undefined));
  }
  function validName(n) {
    const t = String(n || "");
    return NAME_RX.test(t) && !/^[A-Za-z]{1,3}\d{1,7}$/.test(t) && !/^[Rr]\d*[Cc]\d*$/.test(t) && !/^(TRUE|FALSE|R|C)$/i.test(t);
  }
  /** Workbook-wide names from workbook.xml: [[name, ref]]. Print areas and titles (_xlnm.), names for one sheet, hidden names, names
   *  for external workbooks and anything that does not parse are left out. */
  function readDefinedNames(wb, sheetNames) {
    const out = [];
    const m0 = /<definedNames>([\s\S]*?)<\/definedNames>/.exec(wb);
    if (!m0) return out;
    for (const m of m0[1].matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) {
      if (out.length >= NAMES_MAX) break;
      const a = attrs(m[1]);
      const name = a.name || "";
      if (!validName(name) || a.localSheetId !== undefined || a.hidden === "1" || a.hidden === "true") continue;
      const ref = xmlUnesc(m[2]).trim().replace(/^=/, "").replace(/_xlfn\.(?:_xlws\.)?/gi, "");
      if (!ref || ref.length > 2000 || /\[\d+\]/.test(ref)) continue;
      try { parseFormula(ref); } catch { continue; }
      if (out.some(([n]) => n.toUpperCase() === name.toUpperCase())) continue;
      out.push([name, ref]);
    }
    return out;
  }

  /* ================================================================ files: writing XLSX and ODS */
  // functions newer than Excel 2007 are saved with a prefix, or older Excel reads them as unknown names
  const XLFN = new Map(["CONCAT", "IFNA", "XOR", "XLOOKUP", "XMATCH", "SORTBY", "UNIQUE", "SEQUENCE", "IFS", "SWITCH", "TEXTJOIN", "MAXIFS", "MINIFS", "STDEV.S", "STDEV.P", "VAR.S", "VAR.P",
    "MODE.SNGL", "PERCENTILE.INC", "QUARTILE.INC", "RANK.EQ", "CEILING.MATH", "FLOOR.MATH", "DAYS", "TEXTBEFORE", "TEXTAFTER", "TEXTSPLIT", "VSTACK", "HSTACK", "UNICHAR", "UNICODE"].map((n) => [n, "_xlfn."]));
  XLFN.set("FILTER", "_xlfn._xlws.").set("SORT", "_xlfn._xlws.");
  function formulaFor(src, kind) {
    // kind "xlsx": no "=", commas, _xlfn. prefixes. kind "ods": of:=, [.A1] references, semicolons.
    const toks = tokenize(String(src).replace(/^=/, ""));
    let out = "";
    for (const t of toks) {
      if (t.t === "sep") out += kind === "ods" ? ";" : ",";
      else if (t.t === "fn") out += kind === "xlsx" && XLFN.has(t.v) ? `${XLFN.get(t.v)}${t.v}` : t.v;
      else if (t.t === "ref" && kind === "ods") {
        const q = (x) => (/^[A-Za-z_][\w]*$/.test(x) ? x : `'${x.replace(/'/g, "''")}'`);
        const sh = t.sheet === null ? "" : q(t.sheet);
        const one = (p, cols) => (cols ? `${p.ac ? "$" : ""}${colName(p.c)}` : `${p.ac ? "$" : ""}${colName(p.c)}${p.ar ? "$" : ""}${p.r + 1}`);
        if (t.sheet2 !== null && t.sheet2 !== undefined) out += `[$${sh}.${one(t.a, t.cols)}:$${q(t.sheet2)}.${one(t.b || t.a, t.cols)}]`; // 3-D: [$Jan.B2:$Mar.B2]
        else out += t.b ? `[${sh}.${one(t.a, t.cols)}:.${one(t.b, t.cols)}]` : `[${sh}.${one(t.a)}]`;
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
      let sheet = null, sheet2 = null;
      const cells = [];
      for (const part of body.split(":")) {
        const m = /^\$?(?:'((?:[^']|'')*)'|([^.']*))\.(.+)$/.exec(part);
        if (!m || /#REF!/i.test(m[3])) return "#REF!";
        const sh = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
        if (sh && sheet === null) sheet = sh;
        else if (sh && sh.toLowerCase() !== sheet.toLowerCase()) sheet2 = sh; // [$Jan.B2:$Mar.B2] is a 3-D reference
        cells.push(m[3]);
      }
      if (sheet2) { const same = cells.length === 2 && cells[0].replace(/\$/g, "") === cells[1].replace(/\$/g, ""); return sheetPre(sheet, sheet2) + (same ? cells[0] : cells.join(":")); }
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
  /** LibreOffice keeps frozen rows and columns in settings.xml, per table: VerticalSplitPosition rows, HorizontalSplitPosition columns. */
  async function odsViewSettings(z) {
    const out = new Map();
    let raw = null;
    try { raw = await z.read("settings.xml"); } catch { raw = null; }
    if (!raw || raw.length > 8 * 1048576) return out;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(raw), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) return out;
    const CF = "urn:oasis:names:tc:opendocument:xmlns:config:1.0";
    for (const named of doc.getElementsByTagNameNS(CF, "config-item-map-named")) {
      if (named.getAttributeNS(CF, "name") !== "Tables") continue;
      for (const ent of named.children) {
        if (ent.localName !== "config-item-map-entry") continue;
        const items = {};
        for (const it of ent.children) if (it.localName === "config-item") items[it.getAttributeNS(CF, "name")] = it.textContent.trim();
        const name = ent.getAttributeNS(CF, "name");
        if (!out.has(name)) out.set(name, items);
        if (out.size > 4096) return out;
      }
    }
    return out;
  }
  function odsFreeze(items, headerRows) {
    const n = (k) => Math.trunc(+((items && items[k]) || 0)) || 0;
    const rows = items && n("VerticalSplitMode") === 2 ? clamp(n("VerticalSplitPosition"), 0, 1000) : 0;
    const cols = items && n("HorizontalSplitMode") === 2 ? clamp(n("HorizontalSplitPosition"), 0, 200) : 0;
    return { freeze: rows || headerRows, freezeC: cols };
  }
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
    // number formats: each data style is turned into an Excel-style code (from its parts, in order) and read like one
    const dataFmt = new Map();
    const dataCode = (el) => {
      let code = "";
      const kids = [...el.children].slice(0, 60);
      for (const k of kids) {
        const n = k.localName;
        const long = k.getAttributeNS(NUM, "style") === "long";
        if (n === "year") code += long ? "yyyy" : "yy";
        else if (n === "month") code += k.getAttributeNS(NUM, "textual") === "true" ? "mmm" : long ? "mm" : "m";
        else if (n === "day") code += long ? "dd" : "d";
        else if (n === "hours") code += long ? "hh" : "h";
        else if (n === "minutes") code += long ? "mm" : "m";
        else if (n === "seconds") code += long ? "ss" : "s";
        else if (n === "am-pm") code += "AM/PM";
        else if (n === "scientific-number") { const dp = Math.min(DEC_MAX, Math.max(0, parseInt(k.getAttributeNS(NUM, "decimal-places"), 10) || 0)); code += `0${dp ? "." + "0".repeat(dp) : ""}E+00`; }
        else if (n === "fraction") { const md = Math.min(3, Math.max(1, parseInt(k.getAttributeNS(NUM, "min-denominator-digits"), 10) || 1)); code += `# ${"?".repeat(md)}/${"?".repeat(md)}`; }
        else if (n === "text") code += `"${(k.textContent || "").replace(/"/g, "").slice(0, 20)}"`;
        else if (n === "currency-symbol") code += `"${(k.textContent || "").replace(/"/g, "").slice(0, 8)}"`;
        else if (n === "number") {
          const dp = parseInt(k.getAttributeNS(NUM, "decimal-places"), 10);
          const group = k.getAttributeNS(NUM, "grouping") === "true";
          // no decimal-places: LibreOffice's General (a plain number style), else two
          if (!(dp >= 0)) code += group || el.localName !== "number-style" ? `${group ? "#,##0" : "0"}.00` : "General";
          else { const dec = Math.min(dp, DEC_MAX); code += `${group ? "#,##0" : "0"}${dec ? "." + "0".repeat(dec) : ""}`; }
        }
      }
      return { code };
    };
    for (const el of doc.getElementsByTagNameNS(NUM, "*")) {
      const name = el.getAttributeNS(ST, "name");
      if (!name) continue;
      const k = el.localName;
      if (k === "text-style") { dataFmt.set(name, "text"); continue; }
      if (!/^(number|percentage|currency|date|time|scientific-number|fraction)-style$/.test(k)) continue;
      const { code } = dataCode(el);
      let f = null;
      if (k === "percentage-style") f = fmtFromCode(code.replace(/"%"/g, "") + "%") || "pct";
      else if (k === "currency-style") {
        const sym = ((el.getElementsByTagNameNS(NUM, "currency-symbol")[0] || {}).textContent || "").trim();
        f = fmtFromCode(code) || Object.keys(CURS).find((b) => CURS[b].sym.trim() === sym) || "num";
        // a style map with parentheses in the style is an accounting layout: the figures in brackets when negative
        const p = parseFmt(f);
        if (p && CURS[p.base] && el.getElementsByTagNameNS(ST, "map").length && [...el.getElementsByTagNameNS(NUM, "text")].some((t) => /\(/.test(t.textContent || ""))) f = normFmt(`${p.base}:${p.dec}a`);
      }
      else if (k === "date-style") f = fmtFromCode(code) || (el.getElementsByTagNameNS(NUM, "hours").length ? "datetime" : "date");
      else if (k === "time-style") f = fmtFromCode(code) || "time";
      else f = fmtFromCode(code);
      if (f && f !== "gen") dataFmt.set(name, f);
    }
    // cell and column styles
    const cellSt = new Map(), colWidth = new Map(), rowHeight = new Map();
    const toPx = (len) => { const m = /^([\d.]+)(cm|mm|in|pt|px)$/.exec(String(len || "").trim()); if (!m) return 0; const v = +m[1]; return Math.round(m[2] === "cm" ? v / 2.54 * 96 : m[2] === "mm" ? v / 25.4 * 96 : m[2] === "in" ? v * 96 : m[2] === "pt" ? v / 72 * 96 : v); };
    const hexOf = (v) => normHex(String(v || "").replace(/^transparent$/i, ""));
    /** "0.74pt solid #000000" is a thin line; "none", "hidden" and "0pt" are none. Widths under 1.1 pt are thin, under 2 pt medium. */
    const odsLine = (v) => {
      const t = String(v || "").trim().toLowerCase().slice(0, 200);
      if (!t || /(^|\s)(none|hidden)(\s|$)/.test(t) || /^0(\.0+)?(pt|px|cm|mm|in)\b/.test(t)) return 0;
      if (/\bdouble\b/.test(t)) return 6;
      if (/\bdotted\b/.test(t)) return 5;
      if (/\b(dashed|dash-dot|dash-dot-dot|fine-dashed)\b/.test(t)) return 4;
      if (/\bthick\b/.test(t)) return 3;
      if (/\bmedium\b/.test(t)) return 2;
      const m = /(\d*\.?\d+)(pt|px|cm|mm|in)\b/.exec(t);
      if (!m) return 1;
      const pt = +m[1] * ({ pt: 1, px: 0.75, cm: 72 / 2.54, mm: 72 / 25.4, in: 72 })[m[2]];
      return pt >= 2 ? 3 : pt >= 1.1 ? 2 : 1;
    };
    for (const el of doc.getElementsByTagNameNS(ST, "style")) {
      const name = el.getAttributeNS(ST, "name"), fam = el.getAttributeNS(ST, "family");
      if (fam === "table-column") { const p = el.getElementsByTagNameNS(ST, "table-column-properties")[0]; const w = p ? toPx(p.getAttributeNS(ST, "column-width")) : 0; if (w) colWidth.set(name, clamp(w, 16, 1200)); continue; }
      if (fam === "table-row") { const p = el.getElementsByTagNameNS(ST, "table-row-properties")[0]; const hpx = p ? toPx(p.getAttributeNS(ST, "row-height")) : 0; if (hpx) rowHeight.set(name, clamp(hpx, 1, 545)); continue; }
      if (fam !== "table-cell") continue;
      const tp = el.getElementsByTagNameNS(ST, "text-properties")[0], pp = el.getElementsByTagNameNS(ST, "paragraph-properties")[0], cp = el.getElementsByTagNameNS(ST, "table-cell-properties")[0];
      const fw = tp ? tp.getAttributeNS(FO, "font-weight") : "";
      const ta = pp ? pp.getAttributeNS(FO, "text-align") : "";
      const line = (a) => { const v = tp ? tp.getAttributeNS(ST, a) : ""; return v && v !== "none" ? 1 : 0; };
      const fsz = tp ? /^([\d.]+)(pt|px)$/.exec(tp.getAttributeNS(FO, "font-size") || "") : null;
      const side = (n) => (cp ? odsLine(cp.getAttributeNS(FO, `border-${n}`) || cp.getAttributeNS(FO, "border")) : 0);
      const diag = (n) => (cp ? odsLine(cp.getAttributeNS(ST, `diagonal-${n}`)) : 0);
      // the colour in a border value ("0.74pt solid #c92f33"); one that automatic gives anyway (the text colour, else black) is not kept
      const odsFg = tp && tp.getAttributeNS(FO, "color") !== "transparent" ? hexOf(tp.getAttributeNS(FO, "color")) : "";
      const colOf = (v) => { const m = /#[0-9a-fA-F]{3,6}\b/.exec(String(v || "").slice(0, 200)); return bdKeep(m ? normHex(m[0]) : "", odsFg); };
      const sideC = (n) => (cp ? colOf(cp.getAttributeNS(FO, `border-${n}`) || cp.getAttributeNS(FO, "border")) : "");
      const diagC = (n) => (cp ? colOf(cp.getAttributeNS(ST, `diagonal-${n}`)) : "");
      const vt = cp ? cp.getAttributeNS(ST, "vertical-align") : "";
      const st = style({
        b: fw === "bold" || +fw >= 600 ? 1 : 0, al: /^(center)$/.test(ta) ? "c" : /^(end|right)$/.test(ta) ? "r" : /^(start|left)$/.test(ta) ? "l" : "", fmt: dataFmt.get(el.getAttributeNS(ST, "data-style-name")) || "",
        i: tp && tp.getAttributeNS(FO, "font-style") === "italic" ? 1 : 0, u: line("text-underline-style"), sk: line("text-line-through-style"),
        fg: tp && tp.getAttributeNS(FO, "color") !== "transparent" ? hexOf(tp.getAttributeNS(FO, "color")) : "", sz: fsz ? (fsz[2] === "pt" ? +fsz[1] : +fsz[1] * 0.75) : 0,
        bg: cp ? hexOf(cp.getAttributeNS(FO, "background-color")) : "", wr: cp && cp.getAttributeNS(FO, "wrap-option") === "wrap" ? 1 : 0,
        va: vt === "top" ? "t" : vt === "middle" ? "m" : vt === "bottom" ? "b" : "", bd: bdOf(side("top"), side("right"), side("bottom"), side("left"), diag("bl-tr"), diag("tl-br")),
        bk: bkOf(sideC("top"), sideC("right"), sideC("bottom"), sideC("left"), diagC("bl-tr"), diagC("tl-br")),
      });
      if (st) cellSt.set(name, st);
    }
    const out = [];
    let total = 0, emptyBudget = 200000, rowHTotal = 0;
    const count = () => { if (++total > LIMIT.cells) throw new LimitError("The workbook has more cells than this editor holds in a browser tab."); };
    const odsHeaderRows = (tbl) => {
      const hr = tbl.getElementsByTagNameNS(T, "table-header-rows")[0];
      if (!hr) return 0;
      let n = 0;
      for (const row of hr.getElementsByTagNameNS(T, "table-row")) { n += clamp(Math.trunc(+row.getAttributeNS(T, "number-rows-repeated")) || 1, 1, 1000); if (n >= 1000) break; }
      return Math.min(n, 1000);
    };
    const views = await odsViewSettings(z);
    // conditional formats name cell styles: LibreOffice keeps them in styles.xml
    const cfLooks = new Map();
    if (text.includes("conditional-format")) {
      let sr = null;
      try { sr = await z.read("styles.xml"); } catch { sr = null; }
      if (sr && sr.length < 16 * 1048576) { const sd = new DOMParser().parseFromString(new TextDecoder().decode(sr), "application/xml"); if (!sd.getElementsByTagName("parsererror").length) odsCfLooks(sd, cfLooks); }
      odsCfLooks(doc, cfLooks);
    }
    // validation rules by name; cells name theirs
    const dvDefs = new Map();
    for (const el of doc.getElementsByTagNameNS(T, "content-validation")) {
      if (dvDefs.size >= 1000) break;
      const em = el.getElementsByTagNameNS(T, "error-message")[0];
      const errType = em && em.getAttributeNS(T, "display") !== "false" ? em.getAttributeNS(T, "message-type") || "stop" : "";
      const def = odsToDv(el.getAttributeNS(T, "condition"), el.getAttributeNS(T, "allow-empty-cell"), el.getAttributeNS(T, "display-list"), errType);
      dvDefs.set(el.getAttributeNS(T, "name"), def);
    }
    for (const tbl of doc.getElementsByTagNameNS(T, "table")) {
      const dvLists = new Map(), dvOpen = new Map(); // name -> its rectangles; name -> the rectangles that can still grow down, by columns
      const dvSkip = new Set();
      const fx = [], sts = [], colW = [], rawMerges = [], rowH = [], hiddenR = [], hiddenC = [], notes = [], outR = [], outC = [];
      // grouped rows and columns: how many row (or column) groups hold an element, up to the table
      const depth = (el, tag) => { let n = 0; for (let p = el.parentElement; p && p !== tbl && n < 64; p = p.parentElement) if (p.localName === tag) n++; return Math.min(OUTLINE_MAX, n); };
      // default cell styles on rows and columns (table:default-cell-style-name) stay row and column looks: nothing is made for the cells they cover
      const rowSt = new Map(), colSt = new Map();
      let colWork = 0, rowWork = 0;
      // the first row and column that hold anything: the engine crops its table to them, so its values are moved back by this much
      let orR = Infinity, orC = Infinity;
      let c0 = 0;
      for (const col of tbl.getElementsByTagNameNS(T, "table-column")) {
        const n = clamp(parseInt(col.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
        const w = colWidth.get(col.getAttributeNS(T, "style-name")), def = cellSt.get(col.getAttributeNS(T, "default-cell-style-name") || "");
        if (col.getAttributeNS(T, "visibility") === "collapse") for (let k = 0; k < n && c0 + k < MAXC && hiddenC.length < 2000; k++) hiddenC.push(c0 + k);
        { const lv = depth(col, "table-column-group"); if (lv) for (let k = 0; k < n && c0 + k < MAXC && outC.length < 2000; k++) outC.push([c0 + k, lv]); }
        for (let k = 0; k < Math.min(n, 2000 - c0); k++) if (w) colW[c0 + k] = w;
        if (def) for (let k = 0; k < n && c0 + k < MAXC && colWork < ROWCOL.work; k++, colWork++) colSt.set(c0 + k, def);
        c0 += n;
        if (c0 >= MAXC) break;
      }
      let r = 0;
      for (const row of tbl.getElementsByTagNameNS(T, "table-row")) {
        const rr = clamp(parseInt(row.getAttributeNS(T, "number-rows-repeated"), 10) || 1, 1, MAXR);
        const rowF = [], rowS = [];
        const hpx = rowHeight.get(row.getAttributeNS(T, "style-name")) || 0;
        if (hpx > 26) for (let k = 0; k < Math.min(rr, 2000) && rowHTotal < 100000; k++, rowHTotal++) rowH.push([r + k, hpx]);
        const rowDef = cellSt.get(row.getAttributeNS(T, "default-cell-style-name") || "") || null;
        if (row.getAttributeNS(T, "visibility") === "collapse") for (let k = 0; k < rr && r + k < MAXR && hiddenR.length < ROWCOL.rows; k++) hiddenR.push(r + k);
        { const lv = depth(row, "table-row-group"); if (lv) for (let k = 0; k < rr && r + k < MAXR && outR.length < ROWCOL.rows; k++) outR.push([r + k, lv]); }
        if (rowDef) for (let k = 0; k < rr && r + k < MAXR && rowSt.size < ROWCOL.rows && rowWork < ROWCOL.work; k++, rowWork++) rowSt.set(r + k, rowDef);
        let c = 0;
        const runs = []; // [name, c0, c1] of validated cells in this row
        for (const cell of row.children) {
          if (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell") continue;
          const cr = clamp(parseInt(cell.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
          const vn = dvDefs.size ? cell.getAttributeNS(T, "content-validation-name") : "";
          if (vn) {
            if (!dvDefs.get(vn)) { if (dvSkip.size < 1000) dvSkip.add(vn); }
            else { const last = runs[runs.length - 1]; const c1 = Math.min(MAXC - 1, c + cr - 1); if (last && last[0] === vn && last[2] + 1 === c) last[2] = c1; else if (runs.length < 200) runs.push([vn, c, c1]); }
          }
          const f = cell.getAttributeNS(T, "formula");
          const src = f ? odsFormulaText(f) : null;
          const filled = src || cell.hasAttributeNS(OFF, "value-type");
          const sname = cell.getAttributeNS(T, "style-name");
          if ((filled || cell.firstElementChild) && r < orR) orR = r;
          if ((filled || cell.firstElementChild) && c < orC) orC = c;
          // the cell's own look; one equal to what its row or column gives it is not kept; a named plain look inside a styled row or column is PLAIN
          let st = sname ? cellSt.get(sname) || null : null;
          let visualOnly = false;
          if (!filled && st && !(st.bg || st.bd)) st = null;
          if (!filled && st) { if (emptyBudget > 0) visualOnly = true; else st = null; }
          const inh = rowDef || colSt.get(c) || null;
          let put = st;
          if (st && !visualOnly && st === inh && cr === 1) put = null;
          else if (!st && sname && inh && (filled || cr === 1)) put = PLAIN;
          if (cell.localName === "table-cell" && cr === 1 && rr === 1) {
            const cs = parseInt(cell.getAttributeNS(T, "number-columns-spanned"), 10) || 1, rs = parseInt(cell.getAttributeNS(T, "number-rows-spanned"), 10) || 1;
            if ((cs > 1 || rs > 1) && rawMerges.length < 4 * MERGE_LIMIT.count) rawMerges.push({ r0: r, c0: c, r1: r + Math.min(rs, MAXR) - 1, c1: c + Math.min(cs, MAXC) - 1 });
          }
          // an array formula: table:number-matrix-*-spanned give the cells its array fills
          const mc = parseInt(cell.getAttributeNS(T, "number-matrix-columns-spanned"), 10) || 0, mr = parseInt(cell.getAttributeNS(T, "number-matrix-rows-spanned"), 10) || 0;
          const sp = src && cr === 1 && mc >= 1 && mr >= 1 && mr * mc > 1 ? [mr, mc] : 0;
          if (cell.firstElementChild && notes.length < NOTE_MAX) for (const ch of cell.children) {
            if (ch.localName !== "annotation" || ch.namespaceURI !== OFF) continue;
            const lines = [];
            for (const p of ch.children) if (p.localName === "p" || p.localName === "h") lines.push(odsParaText(p));
            const t = cleanNote(lines.join("\n"));
            if (t) notes.push([r, c, t]);
            break;
          }
          for (let k = 0; (filled || put) && k < Math.min(cr, MAXC - c); k++) {
            if (src) rowF.push([c + k, src, sp]);
            if (put) { if (visualOnly && --emptyBudget < 0) break; rowS.push([c + k, put]); }
          }
          c += cr;
          if (c >= MAXC) break;
        }
        for (const [vn, a, b] of runs) {
          let list = dvLists.get(vn), open = dvOpen.get(vn);
          if (!list) { dvLists.set(vn, (list = [])); dvOpen.set(vn, (open = new Map())); }
          const kk = `${a}:${b}`, rect = open.get(kk), r1 = Math.min(MAXR - 1, r + rr - 1);
          if (rect && rect.r1 === r - 1) rect.r1 = r1;
          else if (list.length < 200) { const nr = { r0: r, c0: a, r1, c1: b }; list.push(nr); open.set(kk, nr); }
        }
        for (let k = 0; (rowF.length || rowS.length) && k < Math.min(rr, MAXR - r); k++) {
          for (const [cc, src, sp] of rowF) { fx.push([r + k, cc, src, k ? 0 : sp]); count(); }
          for (const [cc, st] of rowS) { sts.push([r + k, cc, st]); count(); }
        }
        r += rr;
        if (r >= MAXR) break;
      }
      const dvOut = [];
      for (const [vn, list] of dvLists) { const rule = dvClean({ ...dvDefs.get(vn), ranges: list }); if (rule && dvOut.length < DV_MAX) dvOut.push(rule); }
      const cm = cleanMerges(rawMerges);
      out.push({ cf: cfLooks.size || text.includes("conditional-format") ? readCfOds(tbl, cfLooks) : [], dv: dvOut, dvSkipped: dvSkip.size, origin: [Number.isFinite(orR) ? orR : 0, Number.isFinite(orC) ? orC : 0], name: tbl.getAttributeNS(T, "name") || "", fx, st: sts, colW, ...odsFreeze(views.get(tbl.getAttributeNS(T, "name") || ""), odsHeaderRows(tbl)), hiddenR, hiddenC, outR, outC, notes, merges: cm.list, rowH, dropped: cm.dropped, rowSt, colSt });
    }
    out.pivots = readPivotOds(doc, T);
    // named ranges and named expressions of the whole document (a table's own named expressions are left out)
    out.names = [];
    for (const ne of doc.getElementsByTagNameNS(T, "named-expressions")) {
      if (ne.parentNode && ne.parentNode.localName === "table") continue;
      for (const el of ne.children) {
        if (out.names.length >= NAMES_MAX) break;
        const name = el.getAttributeNS(T, "name") || "";
        if (!validName(name) || out.names.some(([n]) => n.toUpperCase() === name.toUpperCase())) continue;
        let ref = null;
        if (el.localName === "named-range") { const a = el.getAttributeNS(T, "cell-range-address") || ""; if (a && a.length < 400 && !/[[\]]/.test(a)) ref = odsFormulaText(`=[${a}]`); }
        else if (el.localName === "named-expression") { const x = el.getAttributeNS(T, "expression") || ""; if (x.length < 2000) ref = odsFormulaText(/^[a-z]+:=/i.test(x) ? x : `=${x}`); }
        if (!ref || ref === "=#REF!") continue;
        ref = ref.replace(/^=/, "");
        try { parseFormula(ref); } catch { continue; }
        out.names.push([name, ref]);
      }
    }
    return out;
  }
  /* ---- conditional formats in ODS: LibreOffice's calcext:conditional-formats inside each table, looks as named cell styles in styles.xml */
  const CALCEXT = "urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0";
  const odsQ = (x) => (/^[A-Za-z_][\w]*$/.test(x) ? x : `'${String(x).replace(/'/g, "''")}'`);
  /** The calcext:conditional-formats of one sheet; styleOf(fmt) names the cell style of a look. "" when the sheet has no rules. */
  function odsCfXml(sh, styleOf) {
    if (!sh.cf.length) return "";
    const q = odsQ(sh.name);
    const cell = (r, c) => `${q}.${colName(c)}${r + 1}`;
    const lit = (v) => (typeof v === "number" ? numText(v) : `"${String(v).replace(/"/g, '""')}"`);
    const fx = (src) => formulaFor(src, "ods").replace(/^of:=/, "");
    const parts = [];
    for (const rule of sh.cf.slice(0, CF_MAX)) {
      const g0 = rule.ranges[0];
      const target = rule.ranges.map((g) => (g.r0 === g.r1 && g.c0 === g.c1 ? cell(g.r0, g.c0) : `${cell(g.r0, g.c0)}:${cell(g.r1, g.c1)}`)).join(" ");
      const tl = a1(g0.r0, g0.c0), base = cell(g0.r0, g0.c0);
      const t = rule.t;
      let inner;
      if (t === "scale") {
        const pts = rule.colors.length === 3 ? [["minimum", 0], ["percentile", 50], ["maximum", 0]] : [["minimum", 0], ["maximum", 0]];
        inner = `<calcext:color-scale>${pts.map(([ty, v], i) => `<calcext:color-scale-entry calcext:value="${v}" calcext:type="${ty}" calcext:color="${rule.colors[i]}"/>`).join("")}</calcext:color-scale>`;
      } else if (t === "bar") {
        inner = `<calcext:data-bar calcext:max-length="100" calcext:negative-color="#ff0000" calcext:positive-color="${rule.color}" calcext:axis-color="#000000"><calcext:formatting-entry calcext:value="0" calcext:type="auto-minimum"/><calcext:formatting-entry calcext:value="0" calcext:type="auto-maximum"/></calcext:data-bar>`;
      } else {
        const sym = { gt: ">", ge: ">=", lt: "<", le: "<=", eq: "=", ne: "!=" }[t];
        let v;
        if (sym) v = `${sym}${lit(rule.a)}`;
        else if (t === "between" || t === "notBetween") v = `${t === "between" ? "between" : "not-between"}(${lit(rule.a)},${lit(rule.b)})`;
        else if (CF_TEXT.includes(t)) v = `${{ contains: "contains-text", notContains: "not-contains-text", begins: "begins-with", ends: "ends-with" }[t]}(${lit(rule.text)})`;
        else if (t === "blank" || t === "notBlank") v = `formula-is(${fx(`=LEN(TRIM(${tl}))${t === "blank" ? "=" : ">"}0`)})`;
        else if (t === "dup") v = "duplicate";
        else if (t === "unique") v = "unique";
        else if (t === "top" || t === "bottom") v = `${t}-${rule.pct ? "percent" : "elements"}(${rule.n})`;
        else if (t === "above" || t === "below") v = `${t}-average`;
        else if (t === "formula") v = `formula-is(${fx(rule.f)})`;
        else continue;
        inner = `<calcext:condition calcext:apply-style-name="${styleOf(rule.fmt)}" calcext:value="${xmlEsc(v)}" calcext:base-cell-address="${xmlEsc(base)}"/>`;
      }
      parts.push(`<calcext:conditional-format calcext:target-range-address="${xmlEsc(target)}">${inner}</calcext:conditional-format>`);
    }
    return parts.length ? `<calcext:conditional-formats>${parts.join("")}</calcext:conditional-formats>` : "";
  }
  /** A named cell style for a rule's look, as styles.xml holds it. */
  function odsCfStyle(name, f) {
    const cp = f.bg ? `<style:table-cell-properties fo:background-color="${f.bg}"/>` : "";
    const tp = `${f.b ? ' fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"' : ""}${f.i ? ' fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"' : ""}${f.u ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : ""}${f.sk ? ' style:text-line-through-style="solid" style:text-line-through-type="single"' : ""}${f.fg ? ` fo:color="${f.fg}"` : ""}`;
    return `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default">${cp}${tp ? `<style:text-properties${tp}/>` : ""}</style:style>`;
  }
  // LibreOffice's own condition styles, used when a file names one without defining it
  const ODS_CF_BUILTIN = { good: { bg: "#c6efce", fg: "#006100" }, bad: { bg: "#ffc7ce", fg: "#9c0006" }, neutral: { bg: "#ffeb9c", fg: "#9c5700" }, accent: { b: true }, note: { bg: "#ffffcc" }, warning: { fg: "#cc0000" }, error: { bg: "#cc0000", fg: "#ffffff", b: true } };
  /** The looks of the table-cell styles in a styles document (name → { bg, fg, b, i, u, sk }). */
  function odsCfLooks(doc, into) {
    const ST = "urn:oasis:names:tc:opendocument:xmlns:style:1.0", FO = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
    for (const el of doc.getElementsByTagNameNS(ST, "style")) {
      if (into.size >= 5000) break;
      if (el.getAttributeNS(ST, "family") !== "table-cell") continue;
      const tp = el.getElementsByTagNameNS(ST, "text-properties")[0], cp = el.getElementsByTagNameNS(ST, "table-cell-properties")[0];
      const fw = tp ? tp.getAttributeNS(FO, "font-weight") : "";
      const line = (a) => { const v = tp ? tp.getAttributeNS(ST, a) : ""; return !!v && v !== "none"; };
      const look = { bg: cp ? hexOk(normHex(cp.getAttributeNS(FO, "background-color"))) : null, fg: tp ? hexOk(normHex(tp.getAttributeNS(FO, "color"))) : null, b: fw === "bold" || +fw >= 600, i: !!tp && tp.getAttributeNS(FO, "font-style") === "italic", u: line("text-underline-style"), sk: line("text-line-through-style") };
      const nm = el.getAttributeNS(ST, "name"), dn = el.getAttributeNS(ST, "display-name");
      into.set(nm, look);
      if (dn && !into.has(dn)) into.set(dn, look);
      const dec = odsNameDecode(nm);
      if (dec !== nm && !into.has(dec)) into.set(dec, look);
    }
    return into;
  }
  /** A style name as LibreOffice writes it in XML ("Good_20_Result", "My_5f_Style") back to the name ("Good Result", "My_Style"). */
  const odsNameDecode = (s) => String(s || "").replace(/_([0-9a-f]{2,4})_/gi, (m, x) => { const n = parseInt(x, 16); return n >= 32 && n < 0xd800 ? String.fromCharCode(n) : m; });
  /** Split "a,b" at top-level commas (not inside quotes or brackets). */
  function odsArgs(s) {
    const out = [];
    let depth = 0, cur = "", inQ = false;
    for (let i = 0; i < s.length && out.length < 8; i++) {
      const ch = s[i];
      if (ch === '"') inQ = !inQ;
      if (!inQ && (ch === "(" || ch === "[")) depth++;
      if (!inQ && (ch === ")" || ch === "]")) depth--;
      if (!inQ && depth === 0 && (ch === "," || ch === ";")) { out.push(cur); cur = ""; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map((x) => x.trim());
  }
  /** "Sheet1.A1:Sheet1.B5 Sheet1.D2" → ranges on that sheet, or null. */
  function odsCfRanges(addr) {
    const items = String(addr || "").slice(0, 4000).match(/(?:'(?:[^']|'')*'|[^\s'])+/g) || []; // spaces split ranges, except inside a quoted sheet name
    if (!items.length || items.length > 64) return null;
    const strip = (p) => { const m = /^\$?(?:'(?:[^']|'')*'|[^.']*)\.(.+)$/.exec(p); return (m ? m[1] : p).replace(/\$/g, ""); };
    return parseRangesText(items.map((it) => it.split(":").map(strip).join(":")).join(" "));
  }
  /** The calcext:conditional-formats of one table as rules; looks maps style names to looks. Unknown conditions are skipped. */
  function readCfOds(tbl, looks) {
    const out = [];
    for (const cfs of tbl.children) {
      if (cfs.localName !== "conditional-formats" || cfs.namespaceURI !== CALCEXT) continue;
      for (const cf of cfs.children) {
        if (out.length >= CF_MAX) break;
        if (cf.localName !== "conditional-format") continue;
        const ranges = odsCfRanges(cf.getAttributeNS(CALCEXT, "target-range-address"));
        if (!ranges) continue;
        const tl = a1(ranges[0].r0, ranges[0].c0);
        for (const el of cf.children) {
          if (out.length >= CF_MAX) break;
          let rule = null;
          if (el.localName === "color-scale") {
            const colors = [...el.children].filter((e) => e.localName === "color-scale-entry").slice(0, 3).map((e) => hexOk(normHex(e.getAttributeNS(CALCEXT, "color"))));
            rule = { t: "scale", colors };
          } else if (el.localName === "data-bar") rule = { t: "bar", color: hexOk(normHex(el.getAttributeNS(CALCEXT, "positive-color"))) };
          else if (el.localName === "condition") {
            const v = String(el.getAttributeNS(CALCEXT, "value") || "").slice(0, 4000).trim();
            const sname = el.getAttributeNS(CALCEXT, "apply-style-name") || "";
            const fmt = looks.get(sname) || looks.get(odsNameDecode(sname)) || ODS_CF_BUILTIN[odsNameDecode(sname).toLowerCase()] || null;
            const fn = /^([a-z-]+)\(([\s\S]*)\)$/.exec(v);
            const cmp = /^(>=|<=|!=|<>|>|<|=)([\s\S]+)$/.exec(v);
            const odsF = (x) => { const s = odsFormulaText(`of:=${x}`); return s && s !== "=" ? s : null; };
            if (cmp) {
              const t = { ">": "gt", ">=": "ge", "<": "lt", "<=": "le", "=": "eq", "!=": "ne", "<>": "ne" }[cmp[1]];
              const a = xlLiteral(cmp[2]);
              if (a !== null) rule = { t, a };
              else { const f = odsF(cmp[2]); if (f) rule = { t: "formula", f: `=${tl}${cmp[1] === "!=" ? "<>" : cmp[1]}(${f.slice(1)})` }; }
            } else if (v === "duplicate" || v === "unique") rule = { t: v === "duplicate" ? "dup" : "unique" };
            else if (v === "above-average" || v === "below-average" || v === "above-equal-average" || v === "below-equal-average") rule = { t: v.startsWith("above") ? "above" : "below" };
            else if (v === "is-error" || v === "is-no-error") rule = { t: "formula", f: `=${v === "is-error" ? "" : "NOT("}ISERROR(${tl})${v === "is-error" ? "" : ")"}` };
            else if (fn) {
              const args = odsArgs(fn[2]);
              const k = fn[1];
              if (k === "between" || k === "not-between") { const a = xlLiteral(args[0] || ""), b = xlLiteral(args[1] || ""); if (a !== null && b !== null) rule = { t: k === "between" ? "between" : "notBetween", a, b }; }
              else if (k === "contains-text" || k === "not-contains-text" || k === "begins-with" || k === "ends-with") { const s = xlLiteral(args[0] || ""); if (s !== null) rule = { t: { "contains-text": "contains", "not-contains-text": "notContains", "begins-with": "begins", "ends-with": "ends" }[k], text: String(s) }; }
              else if (/^(top|bottom)-(elements|percent)$/.test(k)) rule = { t: k.startsWith("top") ? "top" : "bottom", n: Math.trunc(+args[0]) || 10, pct: k.endsWith("percent") };
              else if (k === "formula-is") { const f = odsF(fn[2]); if (f) rule = f === `=LEN(TRIM(${tl}))=0` ? { t: "blank" } : f === `=LEN(TRIM(${tl}))>0` ? { t: "notBlank" } : { t: "formula", f }; }
            }
            if (rule && fmt) rule.fmt = fmt;
          }
          if (!rule) continue;
          rule.ranges = ranges;
          const ok = cfClean(rule);
          if (ok) out.push(ok);
        }
      }
    }
    return out;
  }
  function odsPivotsXml(book) {
    const parts = [];
    for (const sh of book.sheets) for (const P of (sh.pivots || []).slice(0, PIVOT_LIMIT.pivots)) { const L = computePivot(book, P); if (L && !L.err) parts.push(pivotOds(book, sh, P, L)); }
    return parts.filter(Boolean).length ? `<table:data-pilot-tables>${parts.join("")}</table:data-pilot-tables>` : "";
  }
  /** Names as ODF named ranges (a reference) or named expressions (anything else). */
  function odsNamesXml(book) {
    if (!book.names || !book.names.size) return "";
    const q = (x) => (/^[A-Za-z_][\w]*$/.test(x) ? x : `'${x.replace(/'/g, "''")}'`);
    const items = [];
    const base = book.sheets.length ? `$${q(book.sheets[0].name)}.$A$1` : "$Sheet1.$A$1";
    for (const N of book.names.values()) {
      const a = N.ast;
      if (a && (a.k === "ref" || a.k === "rng") && a.sh) {
        const one = (r, c) => `$${colName(c)}$${r + 1}`;
        const addr = a.k === "ref" ? `$${q(a.sh)}.${one(a.r, a.c)}` : `$${q(a.sh)}.${one(a.r0, a.c0)}:.${one(Math.min(a.r1, MAXR - 1), a.c1)}`;
        items.push(`<table:named-range table:name="${xmlEsc(N.name)}" table:base-cell-address="${xmlEsc(base)}" table:cell-range-address="${xmlEsc(addr)}"/>`);
      } else items.push(`<table:named-expression table:name="${xmlEsc(N.name)}" table:base-cell-address="${xmlEsc(base)}" table:expression="${xmlEsc(formulaFor("=" + N.ref, "ods"))}"/>`);
    }
    return `<table:named-expressions>${items.join("")}</table:named-expressions>`;
  }
  /** XLSX built-in number format ids for the formats that have one; any other format gets a custom id from 164, in order of use. */
  const XL_BUILTIN = new Map([["fix:0", 1], ["fix", 2], ["num:0", 3], ["num", 4], ["pct:0", 9], ["pct", 10], ["sci", 11], ["frac", 12], ["frac:2", 13], ["date:dmons", 15], ["text", 49]]);
  const numText = (v) => (Number.isFinite(v) ? (Number.isInteger(v) && Math.abs(v) < 1e21 ? String(v) : String(v).replace("e", "E")) : "0");
  async function writeXlsx(book, progress) {
    const sst = new Map(), sstList = [];
    const sid = (s) => { let i = sst.get(s); if (i === undefined) { i = sstList.length; sst.set(s, i); sstList.push(s); } return i; };
    const xfKeys = new Map(), xfList = [null];
    const xf = (st) => { if (!st) return 0; const k = styleKey(st); let i = xfKeys.get(k); if (i === undefined) { i = xfList.length; xfKeys.set(k, i); xfList.push(st); } return i; };
    const files = [];
    const names = book.sheets.map((s) => s.name);
    const dxfList = []; // conditional formats' looks, shared by every sheet
    const noteSheets = []; // sheets (numbered from 1) that have notes
    const drawParts = [], chartParts = []; // drawing and chart parts, numbered from 1
    const pivotParts = []; // pivot tables, each with its own cache, numbered from 1
    const dxfOf = (f) => { const x = dxfXml(f); let k = dxfList.indexOf(x); if (k < 0) { k = dxfList.length; dxfList.push(x); } return k; };
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
      parts.push(`<dimension ref="${u.rows && u.cols ? `A1:${a1(u.rows - 1, u.cols - 1)}` : "A1"}"/>`);
      parts.push(`<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ""}>${xlsxPane(sh)}</sheetView></sheetViews>`);
      // grouped rows and columns: outlineLevel on each, collapsed="1" on the summary row or column of a folded group
      const ogR = outGroups(sh.outR), ogC = outGroups(sh.outC);
      const foldR = new Set(ogR.list.filter((q) => groupFolded(sh.hiddenR, q)).map((q) => q.b + 1).filter((r) => r < MAXR));
      const foldC = new Set(ogC.list.filter((q) => groupFolded(sh.hiddenC, q)).map((q) => q.b + 1).filter((c) => c < MAXC));
      parts.push(`<sheetFormatPr defaultRowHeight="15"${ogR.max ? ` outlineLevelRow="${ogR.max}"` : ""}${ogC.max ? ` outlineLevelCol="${ogC.max}"` : ""}/>`);
      // columns: a width and/or a whole-column look; neighbours that agree share one <col min max>
      const colIdx = new Set([...sh.colSt.keys(), ...sh.hiddenC, ...sh.outC.keys(), ...foldC]);
      for (let c = 0; c < Math.min(sh.colW.length, MAXC); c++) if (sh.colW[c]) colIdx.add(c);
      const colList = [];
      for (const c of [...colIdx].sort((x, y) => x - y)) {
        const w = sh.colW[c] || 0, sx = sh.colSt.has(c) ? xf(sh.colSt.get(c)) : 0, hd = sh.hiddenC.has(c) ? 1 : 0, ol = sh.outC.get(c) || 0, cl = foldC.has(c) ? 1 : 0;
        const last = colList[colList.length - 1];
        if (last && last.max === c && last.w === w && last.sx === sx && last.hd === hd && last.ol === ol && last.cl === cl) last.max = c + 1; else colList.push({ min: c + 1, max: c + 1, w, sx, hd, ol, cl });
      }
      if (colList.length) parts.push(`<cols>${colList.map((x) => `<col min="${x.min}" max="${x.max}" width="${Math.max(1, ((x.w || 100) - 5) / 7).toFixed(2)}"${x.w ? ' customWidth="1"' : ""}${x.sx ? ` style="${x.sx}"` : ""}${x.hd ? ' hidden="1"' : ""}${x.ol ? ` outlineLevel="${x.ol}"` : ""}${x.cl ? ' collapsed="1"' : ""}/>`).join("")}</cols>`);
      parts.push("<sheetData>");
      // rows a filter hides are saved hidden, as Excel does (it does not filter again on opening)
      let fHid = null;
      if (sh.filter && sh.view && u.rows > 1) { const shown = new Set(sh.view); fHid = new Set(); for (let r = 1; r < Math.min(u.rows, sh.vBase); r++) if (!shown.has(r) && !sh.hiddenR.has(r)) fHid.add(r); if (!fHid.size) fHid = null; }
      for (let r = 0; r < u.rows; r++) {
        const row = sh.rows[r] || [];
        const cellsXml = [];
        const last = Math.max(row.length, u.cols);
        for (let c = 0; c < last; c++) {
          const k = key(r, c);
          const F = sh.fx.get(k);
          const own = sh.st.get(k);
          let v = row[c];
          if (v === undefined) v = null;
          if (v === null && !F && !own) continue;
          const ref = a1(r, c);
          // the look in force (its own, else its row's or column's); a cell that is plain inside a styled row or column says so with s="0"
          const s = xf(own ? (own === PLAIN ? null : own) : sh.styleAt(r, c));
          const sAttr = s || own === PLAIN ? ` s="${s}"` : "";
          if (F) {
            const f = `<f${F.spill ? ` t="array" ref="${ref}:${a1(F.r + F.spill.rows - 1, F.c + F.spill.cols - 1)}"` : ""}>${xmlEsc(formulaFor(F.src, "xlsx"))}</f>`;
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
        const ht = sh.rowH.get(r);
        const rs = sh.rowSt.size ? xf(sh.rowSt.get(r) || null) : 0;
        const hd = (sh.hiddenR.size && sh.hiddenR.has(r)) || (fHid && fHid.has(r));
        const ol = sh.outR.size ? sh.outR.get(r) || 0 : 0, cl = foldR.size && foldR.has(r);
        if (cellsXml.length || ht || rs || hd || ol || cl) parts.push(`<row r="${r + 1}"${rs ? ` s="${rs}" customFormat="1"` : ""}${ht ? ` ht="${(ht * 0.75).toFixed(2)}" customHeight="1"` : ""}${hd ? ' hidden="1"' : ""}${ol ? ` outlineLevel="${ol}"` : ""}${cl ? ' collapsed="1"' : ""}>${cellsXml.join("")}</row>`);
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      // whole-row looks below the last used row: a row with no cells, so nothing is made for them
      // and hidden rows past it
      if (sh.rowSt.size || sh.hiddenR.size || sh.outR.size) for (const r of [...new Set([...sh.rowSt.keys(), ...sh.hiddenR, ...sh.outR.keys(), ...foldR])].filter((x) => x >= u.rows && x < MAXR).sort((x, y) => x - y)) { const rs = sh.rowSt.has(r) ? xf(sh.rowSt.get(r)) : 0, hd = sh.hiddenR.has(r), ol = sh.outR.get(r) || 0, cl = foldR.has(r); if (rs || hd || ol || cl) parts.push(`<row r="${r + 1}"${rs ? ` s="${rs}" customFormat="1"` : ""}${hd ? ' hidden="1"' : ""}${ol ? ` outlineLevel="${ol}"` : ""}${cl ? ' collapsed="1"' : ""}/>`); }
      parts.push("</sheetData>");
      if (sh.filter && u.cols) parts.push(xlFilterXml(sh, u));
      if (sh.merges.length) parts.push(`<mergeCells count="${sh.merges.length}">${sh.merges.map((g) => `<mergeCell ref="${a1(g.r0, g.c0)}:${a1(g.r1, g.c1)}"/>`).join("")}</mergeCells>`);
      sh.cf.forEach((rule, k) => parts.push(cfToXlsx(rule, dxfOf, k + 1)));
      if (sh.dv.length) parts.push(`<dataValidations count="${sh.dv.length}">${sh.dv.map(dvToXlsx).join("")}</dataValidations>`);
      const srels = [];
      const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
      if (sh.charts.length) {
        const dn = drawParts.length + 1, items = sh.charts.slice(0, CHART_MAX);
        const crels = items.map((ch, i) => { const k = chartParts.length + 1; chartParts.push(k); files.push({ name: `xl/charts/chart${k}.xml`, data: chartXml(ch, chartData(sh, ch)) }); return `<Relationship Id="rId${i + 1}" Type="${REL}/chart" Target="../charts/chart${k}.xml"/>`; });
        files.push({ name: `xl/drawings/drawing${dn}.xml`, data: drawingXml(items) }, { name: `xl/drawings/_rels/drawing${dn}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${crels.join("")}</Relationships>` });
        drawParts.push(dn);
        srels.push(`<Relationship Id="rId3" Type="${REL}/drawing" Target="../drawings/drawing${dn}.xml"/>`);
        parts.push('<drawing r:id="rId3"/>');
      }
      if (sh.notes.size) {
        parts.push('<legacyDrawing r:id="rId1"/>'); files.push(...xlsxNoteParts(sh, si + 1)); noteSheets.push(si + 1);
        srels.push(`<Relationship Id="rId1" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing${si + 1}.vml"/>`, `<Relationship Id="rId2" Type="${REL}/comments" Target="../comments${si + 1}.xml"/>`);
      }
      for (const P of (sh.pivots || []).slice(0, PIVOT_LIMIT.pivots)) {
        const L = computePivot(book, P);
        const k = pivotParts.length + 1;
        const x = L && !L.err ? pivotXlsx(book, sh, P, L, k) : null;
        if (!x) continue;
        pivotParts.push(k);
        files.push({ name: `xl/pivotCache/pivotCacheDefinition${k}.xml`, data: x.def }, { name: `xl/pivotCache/pivotCacheRecords${k}.xml`, data: x.recs },
          { name: `xl/pivotCache/_rels/pivotCacheDefinition${k}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/pivotCacheRecords" Target="pivotCacheRecords${k}.xml"/></Relationships>` },
          { name: `xl/pivotTables/pivotTable${k}.xml`, data: x.table },
          { name: `xl/pivotTables/_rels/pivotTable${k}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/pivotCacheDefinition" Target="../pivotCache/pivotCacheDefinition${k}.xml"/></Relationships>` });
        srels.push(`<Relationship Id="rId${20 + k}" Type="${REL}/pivotTable" Target="../pivotTables/pivotTable${k}.xml"/>`);
      }
      if (srels.length) files.push({ name: `xl/worksheets/_rels/sheet${si + 1}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${srels.join("")}</Relationships>` });
      parts.push("</worksheet>");
      files.push({ name: `xl/worksheets/sheet${si + 1}.xml`, data: parts.join("") });
    }
    const fmtIds = new Map(), numFmts = []; // custom number formats: [id, code]
    const xlFmtId = (fmt) => {
      const b = XL_BUILTIN.get(fmt);
      if (b) return b;
      let id = fmtIds.get(fmt);
      if (!id) { id = 164 + numFmts.length; fmtIds.set(fmt, id); numFmts.push([id, fmtToCode(fmt)]); }
      return id;
    };
    // fonts, fills and borders are shared tables: an xf points at them by index
    const fontKeys = new Map(), fontList = [], fillKeys = new Map(), fillList = [], bdKeys = new Map(), bdList = [];
    const rgb = (hex) => `FF${hex.slice(1).toUpperCase()}`;
    const fontId = (st) => {
      const k = `${st.b ? 1 : 0}${st.i ? 1 : 0}${st.u ? 1 : 0}${st.sk ? 1 : 0}|${st.fg || ""}|${st.sz || 0}`;
      let i = fontKeys.get(k);
      if (i === undefined) { i = fontList.length; fontKeys.set(k, i); fontList.push(`<font>${st.b ? "<b/>" : ""}${st.i ? "<i/>" : ""}${st.sk ? "<strike/>" : ""}${st.u ? "<u/>" : ""}<sz val="${st.sz || DEFAULT_PT}"/>${st.fg ? `<color rgb="${rgb(st.fg)}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`); }
      return i;
    };
    fontId({});
    const fillId = (st) => {
      if (!st.bg) return 0;
      const fk = st.gd ? `${st.bg}|${st.gd}` : st.bg;
      let i = fillKeys.get(fk);
      if (i === undefined) {
        i = fillList.length + 2; fillKeys.set(fk, i);
        if (st.gd) {
          const g = gdParse(st.gd);
          const head = g.kind === "l" ? `<gradientFill degree="${g.deg}">` : `<gradientFill type="path" left="${g.box[0]}" right="${g.box[1]}" top="${g.box[2]}" bottom="${g.box[3]}">`;
          fillList.push(`<fill>${head}${g.stops.map(([c, q]) => `<stop position="${q}"><color rgb="${rgb(c)}"/></stop>`).join("")}</gradientFill></fill>`);
        } else fillList.push(`<fill><patternFill patternType="solid"><fgColor rgb="${rgb(st.bg)}"/><bgColor indexed="64"/></patternFill></fill>`);
      }
      return i;
    };
    const borderId = (st) => {
      if (!st.bd) return 0;
      const k = `${st.bd}|${st.fg || ""}|${st.bk || ""}`;
      let i = bdKeys.get(k);
      if (i === undefined) {
        i = bdList.length + 1; bdKeys.set(k, i);
        // a side with its own colour, else the text colour, else automatic
        const colOf = (ch) => { const c = bkColor(st.bk, ch) || st.fg; return c ? `<color rgb="${rgb(c)}"/>` : '<color auto="1"/>'; };
        const col = colOf("u") !== '<color auto="1"/>' ? colOf("u") : colOf("d");
        const side = (tag, ch) => { const n = bdLine(st.bd, ch); return n ? `<${tag} style="${BD_LINES[n]}">${colOf(ch)}</${tag}>` : `<${tag}/>`; };
        // one <diagonal> line serves both directions in OOXML: the up diagonal's line, else the down diagonal's
        const du = bdLine(st.bd, "u"), dd = bdLine(st.bd, "d"), dn = du || dd;
        bdList.push(`<border${du ? ' diagonalUp="1"' : ""}${dd ? ' diagonalDown="1"' : ""}>${side("left", "l")}${side("right", "r")}${side("top", "t")}${side("bottom", "b")}${dn ? `<diagonal style="${BD_LINES[dn]}">${col}</diagonal>` : "<diagonal/>"}</border>`);
      }
      return i;
    };
    const xfXml = xfList.map((st) => {
      if (!st) return '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
      const fid = st.fmt ? xlFmtId(st.fmt) : 0;
      const fo = fontId(st), fi = fillId(st), bo = borderId(st);
      const aAttr = `${st.al ? ` horizontal="${st.al === "c" ? "center" : st.al === "r" ? "right" : "left"}"` : ""}${st.va ? ` vertical="${st.va === "t" ? "top" : st.va === "m" ? "center" : "bottom"}"` : ""}${st.wr ? ' wrapText="1"' : ""}`;
      return `<xf numFmtId="${fid}" fontId="${fo}" fillId="${fi}" borderId="${bo}" xfId="0"${fid ? ' applyNumberFormat="1"' : ""}${fo ? ' applyFont="1"' : ""}${fi ? ' applyFill="1"' : ""}${bo ? ' applyBorder="1"' : ""}${aAttr ? ' applyAlignment="1"><alignment' + aAttr + "/></xf>" : "/>"}`;
    }).join("");
    const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + (numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${xmlEsc(code)}"/>`).join("")}</numFmts>` : "")
      + `<fonts count="${fontList.length}">${fontList.join("")}</fonts>`
      + `<fills count="${fillList.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillList.join("")}</fills>`
      + `<borders count="${bdList.length + 1}"><border><left/><right/><top/><bottom/><diagonal/></border>${bdList.join("")}</borders>`
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${xfList.length}">${xfXml}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + (dxfList.length ? `<dxfs count="${dxfList.length}">${dxfList.join("")}</dxfs>` : "") + "</styleSheet>";
    const n = book.sheets.length;
    const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + (noteSheets.length ? '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>' : "") + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
      + Array.from({ length: n }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
      + noteSheets.map((k) => `<Override PartName="/xl/comments${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>`).join("")
      + drawParts.map((k) => `<Override PartName="/xl/drawings/drawing${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join("")
      + chartParts.map((k) => `<Override PartName="/xl/charts/chart${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join("")
      + pivotParts.map((k) => `<Override PartName="/xl/pivotTables/pivotTable${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotCache/pivotCacheDefinition${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/><Override PartName="/xl/pivotCache/pivotCacheRecords${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml"/>`).join("") + "</Types>";
    const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>'
      + names.map((nm, i) => `<sheet name="${xmlEsc(nm)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + '</sheets>'
      + (book.names && book.names.size ? `<definedNames>${[...book.names.values()].map((N) => `<definedName name="${xmlEsc(N.name)}">${xmlEsc(formulaFor("=" + N.ref, "xlsx"))}</definedName>`).join("")}</definedNames>` : "")
      + '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
      + (pivotParts.length ? `<pivotCaches>${pivotParts.map((k) => `<pivotCache cacheId="${k}" r:id="rId${n + 2 + k}"/>`).join("")}</pivotCaches>` : "") + "</workbook>";
    const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
      + `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
      + pivotParts.map((k) => `<Relationship Id="rId${n + 2 + k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition${k}.xml"/>`).join("") + "</Relationships>";
    const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sstList.length}" uniqueCount="${sstList.length}">`
      + sstList.map((s) => `<si><t xml:space="preserve">${xmlEsc(s).replace(/_x([0-9A-Fa-f]{4})_/g, "_x005F_x$1_")}</t></si>`).join("") + "</sst>";
    if (progress) progress(0.8);
    return buildZip([
      { name: "[Content_Types].xml", data: ct }, { name: "_rels/.rels", data: rootRels }, { name: "xl/workbook.xml", data: wbXml },
      { name: "xl/_rels/workbook.xml.rels", data: wbRels }, { name: "xl/styles.xml", data: stylesXml }, { name: "xl/sharedStrings.xml", data: sstXml }, ...files,
    ]);
  }
  /** Each line as an ODF border: thin, medium and thick are LibreOffice's 0.75, 1.5 and 2.25 pt. ODF has no dash-dot lines, so those are written as
   *  the nearest it has (dashed; the medium ones 1.5 pt; hair as a fine dotted line). */
  const ODS_LINE = ["", "0.74pt solid", "1.5pt solid", "2.25pt solid", "0.74pt dashed", "0.74pt dotted", "2.26pt double", "0.74pt dashed", "0.74pt dashed", "1.5pt dashed", "1.5pt dashed", "1.5pt dashed", "1.5pt dashed", "0.26pt dotted"];
  const odsDataName = (fmt) => `N${fmt.replace(/[:.]/g, "_")}`;
  const ODS_TOK = { y4: '<number:year number:style="long"/>', y2: "<number:year/>", m2: '<number:month number:style="long"/>', mmm: '<number:month number:textual="true"/>', d1: "<number:day/>", d2: '<number:day number:style="long"/>', h2: '<number:hours number:style="long"/>', h1: "<number:hours/>", n2: '<number:minutes number:style="long"/>', s2: '<number:seconds number:style="long"/>', ap: "<number:am-pm/>" };
  const odsToks = (toks) => toks.map((t) => ODS_TOK[t] || `<number:text>${xmlEsc(t)}</number:text>`).join("");
  /** One number format as an ODF data style (number, percentage, currency, date, time or text). */
  function odsDataStyle(fmt) {
    const f = parseFmt(fmt);
    if (!f) return "";
    const name = odsDataName(f.canon);
    const num = (grp) => `<number:number number:decimal-places="${f.dec}" number:min-decimal-places="${f.dec}" number:min-integer-digits="1"${grp ? ' number:grouping="true"' : ""}/>`;
    switch (f.base) {
      case "num": return `<number:number-style style:name="${name}">${num(true)}</number:number-style>`;
      case "fix": return `<number:number-style style:name="${name}">${num(false)}</number:number-style>`;
      case "pct": return `<number:percentage-style style:name="${name}">${num(false)}<number:text>%</number:text></number:percentage-style>`;
      case "sci": return `<number:scientific-number-style style:name="${name}"><number:scientific-number number:decimal-places="${f.dec}" number:min-integer-digits="1" number:min-exponent-digits="2"/></number:scientific-number-style>`;
      case "frac": return `<number:fraction-style style:name="${name}"><number:fraction number:min-integer-digits="0" number:min-numerator-digits="1" number:min-denominator-digits="${f.dig}"/></number:fraction-style>`;
      case "usd": case "eur": case "gbp": case "jpy": case "inr": case "krw": case "chf": case "sek": {
        const c = CURS[f.base];
        const sym = `<number:currency-symbol number:language="${c.lang}" number:country="${c.country}">${xmlEsc(c.sym.trim())}</number:currency-symbol>`;
        const sp = (t) => `<number:text>${t}</number:text>`;
        const body = (neg) => (c.after ? `${neg ? sp("(") : ""}${num(true)}${neg ? sp(")") : ""}${sp(" ")}${sym}` : `${sym}${sp(" ")}${neg ? sp("(") : ""}${num(true)}${neg ? sp(")") : ""}`);
        if (!f.acct) return `<number:currency-style style:name="${name}">${c.after ? `${num(true)}${sp(" ")}${sym}` : `${f.base === "chf" ? `${sym}${sp(" ")}` : sym}${num(true)}`}</number:currency-style>`;
        // accounting: figures in parentheses when negative (the style itself), and the plain layout for zero and above (a style map, as LibreOffice writes it)
        return `<number:currency-style style:name="${name}_p" style:volatile="true">${body(false)}</number:currency-style>`
          + `<number:currency-style style:name="${name}">${body(true)}<style:map style:condition="value()&gt;=0" style:apply-style-name="${name}_p"/></number:currency-style>`;
      }
      case "time": return `<number:time-style style:name="${name}">${odsToks(TIME_STYLES.get(f.ts).t)}</number:time-style>`;
      case "date": return `<number:date-style style:name="${name}">${odsToks(DATE_STYLES.get(f.ds).t)}</number:date-style>`;
      case "datetime": return `<number:date-style style:name="${name}">${odsToks([...DATE_STYLES.get(f.ds).t, " ", ...(f.ts ? TIME_STYLES.get(f.ts).t : ["h2", ":", "n2"])])}</number:date-style>`;
      case "text": return `<number:text-style style:name="${name}"><number:text-content/></number:text-style>`;
      default: return "";
    }
  }
  function odsText(s) {
    return String(s).split("\n").map((line) => `<text:p>${xmlEsc(line).replace(/\t/g, "<text:tab/>").replace(/ {2,}/g, (m) => ` <text:s text:c="${m.length - 1}"/>`)}</text:p>`).join("");
  }
  async function writeOds(book, progress) {
    const cellStyles = new Map(); // style key -> { name, st }
    const csName = (st) => {
      if (!st) return null;
      const k = styleKey(st);
      let n = cellStyles.get(k);
      if (!n) { n = { name: `ce${cellStyles.size + 1}`, st }; cellStyles.set(k, n); }
      return n.name;
    };
    const colStyles = new Map(), rowStyles = new Map();
    const cfStyles = new Map(); // a conditional format's look -> [style name, look]
    const cfStyleOf = (f) => { const k = JSON.stringify(f); let e = cfStyles.get(k); if (!e) { e = [`OxiCondition${cfStyles.size + 1}`, f]; cfStyles.set(k, e); } return e[0]; };
    const body = [];
    const odsVals = []; // <table:content-validation>s of every sheet
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      body.push(`<table:table table:name="${xmlEsc(sh.name)}">`);
      // validation: each rule is named; its cells (also empty ones, and up to 1,000 rows and 50 columns past the data) carry the name
      const dvNames = sh.dv.map((rule, k) => { const n = `val${si + 1}_${k + 1}`; odsVals.push(dvToOds(rule, n, sh.name)); return n; });
      let dvR = 0, dvC = 0;
      for (const rule of sh.dv) for (const g of rule.ranges) { dvR = Math.max(dvR, g.r1 + 1); dvC = Math.max(dvC, g.c1 + 1); }
      const dvAtCell = (r, c) => { for (let k = 0; k < sh.dv.length; k++) for (const g of sh.dv[k].ranges) if (r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1) return dvNames[k]; return null; };
      let outEnd = 0;
      for (const r of sh.outR.keys()) if (r + 1 > outEnd) outEnd = r + 1;
      const rowsEnd = Math.max(u.rows, Math.min(dvR, u.rows + 1000), Math.min(outEnd, MAXR));
      const ncols = Math.max(1, u.cols, Math.min(dvC, u.cols + 50));
      // columns: a width and a whole-column look each; neighbours that agree are one repeated <table:table-column>. Columns past the data are only written where they have a look.
      let lastCol = ncols - 1;
      for (const c of sh.colSt.keys()) if (c > lastCol) lastCol = c;
      for (const c of sh.hiddenC) if (c > lastCol && c < MAXC) lastCol = c;
      for (const c of sh.outC.keys()) if (c > lastCol && c < MAXC) lastCol = c;
      let run = null;
      const flushCol = () => { if (run) body.push(`<table:table-column table:style-name="${run.cs}"${run.def ? ` table:default-cell-style-name="${run.def}"` : ""}${run.n > 1 ? ` table:number-columns-repeated="${run.n}"` : ""}${run.vis}/>`); run = null; };
      // grouped columns and rows: nested table:table-column-group / table:table-row-group, table:display="false" when folded
      const ogC = outGroups(sh.outC), ogR = outGroups(sh.outR);
      const opensAt = (og) => { const m = new Map(); for (const q of og.list) { const e = m.get(q.a); if (e) e.push(q); else m.set(q.a, [q]); } return m; };
      const openC = opensAt(ogC), openR = opensAt(ogR);
      let depthC = 0;
      for (let c = 0; c <= lastCol; c++) {
        if (ogC.max) {
          const lv = sh.outC.get(c) || 0;
          if (lv !== depthC || openC.has(c)) {
            flushCol();
            const starts = (openC.get(c) || []).length;
            const keep = lv - starts; // the groups that go on past this column
            while (depthC > keep) { body.push("</table:table-column-group>"); depthC--; }
            for (const q of (openC.get(c) || []).sort((x, y) => x.lv - y.lv)) { body.push(`<table:table-column-group${groupFolded(sh.hiddenC, q) ? ' table:display="false"' : ""}>`); depthC++; }
          }
        }
        const w = sh.colW[c] || 100;
        let cs = colStyles.get(w);
        if (!cs) { cs = `co${colStyles.size + 1}`; colStyles.set(w, cs); }
        const cst = sh.colSt.get(c);
        const def = cst ? csName(cst) : "";
        const vis = sh.hiddenC.has(c) ? ' table:visibility="collapse"' : "";
        if (run && run.cs === cs && run.def === def && run.vis === vis) run.n++; else { flushCol(); run = { cs, def, vis, n: 1 }; }
      }
      flushCol();
      while (depthC > 0) { body.push("</table:table-column-group>"); depthC--; }
      const hdr = Math.min(+sh.freeze || 0, u.rows);
      if (hdr) body.push("<table:table-header-rows>");
      let blank = 0;
      const mm = sh.merges.length ? sh.mmap() : null;
      let ext = null; // past the data: equal rows of validated cells are written once, repeated
      const flushExt = () => { if (ext) { body.push(ext.n > 1 ? ext.x.replace("<table:table-row", `<table:table-row table:number-rows-repeated="${ext.n}"`) : ext.x); ext = null; } };
      let depthR = 0;
      const flushBlank = () => { if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; } };
      for (let r = 0; r < rowsEnd; r++) {
        // row groups open and close between rows (never inside the header rows)
        if (ogR.max && r >= hdr) {
          const lv = sh.outR.get(r) || 0;
          if (lv !== depthR || openR.has(r)) {
            flushBlank(); flushExt();
            const starts = (openR.get(r) || []).length;
            while (depthR > lv - starts) { body.push("</table:table-row-group>"); depthR--; }
            for (const q of (openR.get(r) || []).sort((x, y) => x.lv - y.lv)) { body.push(`<table:table-row-group${groupFolded(sh.hiddenR, q) ? ' table:display="false"' : ""}>`); depthR++; }
          }
        }
        const row = sh.rows[r] || [];
        let any = false;
        const cells = [];
        const rh = sh.rowH.get(r);
        let rowAttr = "";
        if (rh) { let rn = rowStyles.get(rh); if (!rn) { rn = `ro${rowStyles.size + 1}`; rowStyles.set(rh, rn); } rowAttr = ` table:style-name="${rn}"`; any = true; }
        const rst = sh.rowSt.get(r);
        if (rst) { rowAttr += ` table:default-cell-style-name="${csName(rst)}"`; any = true; }
        if (sh.hiddenR.size && sh.hiddenR.has(r)) { rowAttr += ' table:visibility="collapse"'; any = true; }
        for (let c = 0; c < ncols; c++) {
          const k = key(r, c);
          const F = sh.fx.get(k), own = sh.st.get(k);
          const st = own ? (own === PLAIN ? null : own) : sh.styleAt(r, c); // the look in force: its own, else its row's or column's
          const g = mm ? mm.get(k) : null;
          // a cell that is plain inside a styled row or column names the Default style, so the row or column look does not reach it
          const nameOf = (x) => csName(x) || (own === PLAIN ? "Default" : null);
          if (g && (g.r0 !== r || g.c0 !== c)) { any = true; const cn = nameOf(st); cells.push(`<table:covered-table-cell${cn ? ` table:style-name="${cn}"` : ""}/>`); continue; }
          let v = row[c];
          if (v === undefined) v = null;
          const note = sh.notes.size ? sh.notes.get(k) : undefined;
          const vn = sh.dv.length ? dvAtCell(r, c) : null;
          if (v === null && !F && !own && !g && note === undefined) { if (vn) { any = true; cells.push(`<table:table-cell table:content-validation-name="${vn}"/>`); } else cells.push("<table:table-cell/>"); continue; }
          any = true;
          const sn = nameOf(st);
          let a = sn ? ` table:style-name="${sn}"` : "";
          if (vn) a += ` table:content-validation-name="${vn}"`;
          if (g) a += ` table:number-columns-spanned="${g.c1 - g.c0 + 1}" table:number-rows-spanned="${g.r1 - g.r0 + 1}"`;
          if (F) a += ` table:formula="${xmlEsc(formulaFor(F.src, "ods"))}"${F.spill ? ` table:number-matrix-columns-spanned="${F.spill.cols}" table:number-matrix-rows-spanned="${F.spill.rows}"` : ""}`;
          const fmt = st && st.fmt;
          const fb = fmtBase(fmt);
          if (typeof v === "number") {
            if (isDateFmt(fmt) && serialParts(v)) {
              const p = serialParts(v);
              cells.push(`<table:table-cell${a} office:value-type="date" office:date-value="${String(p.y).padStart(4, "0")}-${p2(p.m)}-${p2(p.d)}T${p2(p.hh)}:${p2(p.mm)}:${p2(p.ss)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            } else if (fb === "pct") cells.push(`<table:table-cell${a} office:value-type="percentage" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            else if (CURS[fb]) cells.push(`<table:table-cell${a} office:value-type="currency" office:currency="${CURS[fb].iso}" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
            else cells.push(`<table:table-cell${a} office:value-type="float" office:value="${numText(v)}">${odsText(fmtValue(v, fmt))}</table:table-cell>`);
          } else if (typeof v === "boolean") cells.push(`<table:table-cell${a} office:value-type="boolean" office:boolean-value="${v}">${odsText(v ? "TRUE" : "FALSE")}</table:table-cell>`);
          else if (v === null) cells.push(`<table:table-cell${a}/>`);
          else cells.push(`<table:table-cell${a} office:value-type="string">${odsText(isErr(v) ? v.code : v)}</table:table-cell>`);
          if (note !== undefined) cells[cells.length - 1] = odsAnn(cells[cells.length - 1], note);
        }
        if (!any) { flushExt(); blank++; if (r < hdr) { body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; } }
        else {
          if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; }
          let end = cells.length;
          while (end > 1 && cells[end - 1] === "<table:table-cell/>") end--;
          const xr = `<table:table-row${rowAttr}>${cells.slice(0, end).join("")}</table:table-row>`;
          if (r >= u.rows) { if (ext && ext.x === xr) ext.n++; else { flushExt(); ext = { x: xr, n: 1 }; } }
          else body.push(xr);
        }
        if (r === hdr - 1) body.push("</table:table-header-rows>");
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      flushExt();
      if (depthR) { flushBlank(); while (depthR > 0) { body.push("</table:table-row-group>"); depthR--; } }
      // whole-row looks below the last used row: rows with no cells, so nothing is made for them
      const tail = sh.rowSt.size || sh.hiddenR.size ? [...new Set([...sh.rowSt.keys(), ...sh.hiddenR])].filter((x) => x >= rowsEnd && x < MAXR).sort((x, y) => x - y) : [];
      if (!rowsEnd && !tail.length) body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
      if (tail.length) {
        if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; }
        let pos = rowsEnd;
        for (let i = 0; i < tail.length;) {
          let j = i;
          const rs = sh.rowSt.get(tail[i]), hd = sh.hiddenR.has(tail[i]);
          while (j + 1 < tail.length && tail[j + 1] === tail[j] + 1 && sh.rowSt.get(tail[j + 1]) === rs && sh.hiddenR.has(tail[j + 1]) === hd) j++;
          if (tail[i] > pos) body.push(`<table:table-row table:number-rows-repeated="${tail[i] - pos}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
          body.push(`<table:table-row${j > i ? ` table:number-rows-repeated="${j - i + 1}"` : ""}${rs ? ` table:default-cell-style-name="${csName(rs)}"` : ""}${hd ? ' table:visibility="collapse"' : ""}><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
          pos = tail[j] + 1;
          i = j + 1;
        }
      }
      body.push(odsCfXml(sh, cfStyleOf));
      body.push("</table:table>");
    }
    const dataStyles = [...new Set([...cellStyles.values()].map(({ st }) => st.fmt).filter(Boolean))].map(odsDataStyle).join("");
    const autoStyles = [...colStyles].map(([w, n]) => `<style:style style:name="${n}" style:family="table-column"><style:table-column-properties style:column-width="${(w / 96 * 2.54).toFixed(3)}cm"/></style:style>`).join("")
      + [...rowStyles].map(([hpx, n]) => `<style:style style:name="${n}" style:family="table-row"><style:table-row-properties style:row-height="${(hpx / 96 * 2.54).toFixed(3)}cm" style:use-optimal-row-height="false"/></style:style>`).join("")
      + [...cellStyles.values()].map(({ name, st }) => {
        const bdc = (ch) => bkColor(st.bk, ch) || st.fg || "#000000";
        const side = (tag, ch) => { const n = bdLine(st.bd, ch); return n ? ` fo:border-${tag}="${ODS_LINE[n]} ${bdc(ch)}"` : ""; };
        const diag = (tag, ch) => { const n = bdLine(st.bd, ch); return n ? ` style:diagonal-${tag}="${ODS_LINE[n]} ${bdc(ch)}"` : ""; };
        const cellProps = `${st.bg ? ` fo:background-color="${st.bg}"` : ""}${side("top", "t")}${side("right", "r")}${side("bottom", "b")}${side("left", "l")}${diag("bl-tr", "u")}${diag("tl-br", "d")}${st.va ? ` style:vertical-align="${st.va === "t" ? "top" : st.va === "m" ? "middle" : "bottom"}"` : ""}${st.wr ? ' fo:wrap-option="wrap"' : ""}`;
        const textProps = `${st.b ? ' fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"' : ""}${st.i ? ' fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"' : ""}${st.u ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : ""}${st.sk ? ' style:text-line-through-style="solid" style:text-line-through-type="single"' : ""}${st.fg ? ` fo:color="${st.fg}"` : ""}${st.sz ? ` fo:font-size="${st.sz}pt" style:font-size-asian="${st.sz}pt" style:font-size-complex="${st.sz}pt"` : ""}`;
        return `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${st.fmt ? ` style:data-style-name="${odsDataName(st.fmt)}"` : ""}>${cellProps ? `<style:table-cell-properties${cellProps}/>` : ""}${st.al ? `<style:paragraph-properties fo:text-align="${st.al === "c" ? "center" : st.al === "r" ? "end" : "start"}"/>` : ""}${textProps ? `<style:text-properties${textProps}/>` : ""}</style:style>`;
      }).join("");
    const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS} office:version="1.2"><office:automatic-styles>${dataStyles}${autoStyles}</office:automatic-styles><office:body><office:spreadsheet>${odsVals.length ? `<table:content-validations>${odsVals.join("")}</table:content-validations>` : ""}${body.join("")}${odsNamesXml(book)}${odsPivotsXml(book)}</office:spreadsheet></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${NS} office:version="1.2"><office:styles><style:style style:name="Default" style:family="table-cell"/>${[...cfStyles.values()].map(([n, f]) => odsCfStyle(n, f)).join("")}</office:styles></office:document-styles>`;
    const meta = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-meta ${NS} office:version="1.2"><office:meta><meta:generator>Oxibench spreadsheet editor</meta:generator></office:meta></office:document-meta>`;
    const manifest = '<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>';
    // frozen rows and columns live in the view settings, as LibreOffice writes them
    const ci = (n, t, v) => `<config:config-item config:name="${n}" config:type="${t}">${v}</config:config-item>`;
    const frozen = book.sheets.filter((sh) => sh.freeze || sh.freezeC);
    const settings = frozen.length ? `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.2"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${ci("ViewId", "string", "view1")}<config:config-item-map-named config:name="Tables">${frozen.map((sh) => {
      const r = +sh.freeze || 0, c = +sh.freezeC || 0;
      return `<config:config-item-map-entry config:name="${xmlEsc(sh.name)}">${ci("HorizontalSplitMode", "short", c ? 2 : 0)}${ci("VerticalSplitMode", "short", r ? 2 : 0)}${ci("HorizontalSplitPosition", "int", c)}${ci("VerticalSplitPosition", "int", r)}${ci("ActiveSplitRange", "short", 2)}${ci("PositionLeft", "int", 0)}${ci("PositionRight", "int", c)}${ci("PositionTop", "int", 0)}${ci("PositionBottom", "int", r)}</config:config-item-map-entry>`;
    }).join("")}</config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>` : null;
    const manifest2 = settings ? manifest.replace("</manifest:manifest>", '<manifest:file-entry manifest:full-path="settings.xml" manifest:media-type="text/xml"/></manifest:manifest>') : manifest;
    if (progress) progress(0.8);
    return buildZip([
      { name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet", store: true },
      { name: "META-INF/manifest.xml", data: manifest2 }, { name: "content.xml", data: content }, { name: "styles.xml", data: styles }, { name: "meta.xml", data: meta },
      ...(settings ? [{ name: "settings.xml", data: settings }] : []),
    ]);
  }
  /** JSON: one sheet is an array (of row objects keyed by the header row, or of arrays); several, an object keyed by sheet name. */
  function jsonValue(v, st) {
    if (v === null) return null;
    if (typeof v === "number") return st && isDateFmt(st.fmt) ? fmtValue(v, st.fmt) : Number.isFinite(v) ? v : null;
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
  /** A sheet's frozen rows and columns as an XLSX <pane>. */
  function xlsxPane(sh) {
    const r = Math.max(0, Math.trunc(+sh.freeze) || 0), c = Math.max(0, Math.trunc(+sh.freezeC) || 0);
    if (!r && !c) return "";
    const ap = r && c ? "bottomRight" : r ? "bottomLeft" : "topRight";
    return `<pane${c ? ` xSplit="${c}"` : ""}${r ? ` ySplit="${r}"` : ""} topLeftCell="${colName(c)}${r + 1}" activePane="${ap}" state="frozen"/><selection pane="${ap}"/>`;
  }
  /* Printing: page sizes in points, margins, and the HTML the engine lays out as a PDF. */
  const PAPER = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55] };
  const MARGINS = { normal: 54, narrow: 18, wide: 72, none: 0 };
  /** The rows a print shows: not hidden by hand, not hidden by the filter. */
  function printRows(sh, r0, r1) {
    const inView = sh.view ? new Set(sh.view) : null;
    const out = [];
    for (let r = r0; r <= r1 && out.length < LIMIT.pdfRows; r++) {
      if (sh.hiddenR.size && sh.hiddenR.has(r)) continue;
      if (inView && r < sh.vBase && !inView.has(r)) continue;
      out.push(r);
    }
    return out;
  }
  /**
   * A sheet (or several, or a range of one) as an HTML page for the engine's PDF writer: @page size and margins, the header rows in a
   * <thead> so they repeat on every page, column widths that fit the page (or column pages, left to right, when not fitting), the cells'
   * looks, merged cells, and page numbers. o: { paper, land, margin, fit, scale, head, headings, numbers, range, images: Map<sheet, [{ src, w, h }]> }.
   * fit: true all columns on one page (the default, and what "page" gets for a selection), false actual size, "percent" at `scale`.
   */
  function sheetHtml(book, sheets, title, o = {}) {
    const esc = (x) => String(x).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
    let [pw, ph] = Object.hasOwn(PAPER, o.paper) ? PAPER[o.paper] : PAPER.a4;
    if (o.land === true) [pw, ph] = [ph, pw];
    const m = Object.hasOwn(MARGINS, o.margin) ? MARGINS[o.margin] : MARGINS.normal;
    const tw = pw - 2 * m - 2;
    const mode = o.fit === false ? "actual" : o.fit === "page" || o.fit === "percent" ? o.fit : "width";
    const zoom = mode === "percent" ? Math.max(10, Math.min(400, Number(o.scale) || 100)) / 100 : 1;
    const HW = o.headings ? 24 : 0; // the row-number column
    const pt = (x) => Math.round(x * 100) / 100;
    const parts = [`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>@page { size: ${pt(pw)}pt ${pt(ph)}pt; margin: ${m}pt; }</style></head><body>`];
    if (o.numbers !== false) parts.push(`<header class="oxi-header"><p style="text-align: right; font-size: 8pt; color: #666666">${esc(title)}</p></header><footer class="oxi-footer"><p style="text-align: center">Page <span class="oxi-field" data-field="page-number">1</span> of <span class="oxi-field" data-field="page-count">1</span></p></footer>`);
    let first = true;
    const pageBreak = () => { if (!first) parts.push('<div style="page-break-after: always"></div>'); first = false; };
    for (const sh of sheets) {
      const u = sh.used();
      const g = o.range && sheets.length === 1 ? o.range : { r0: 0, c0: 0, r1: Math.max(0, u.rows - 1), c1: Math.max(0, u.cols - 1) };
      const rows = printRows(sh, g.r0, Math.min(g.r1, Math.max(0, u.rows - 1)));
      const cols = [];
      for (let c = g.c0; c <= Math.min(g.c1, Math.max(0, u.cols - 1)); c++) if (!(sh.hiddenC.size && sh.hiddenC.has(c))) cols.push(c);
      const imgs = (o.images && o.images.get(sh)) || [];
      if (!rows.length || !cols.length) { if (!imgs.length && sheets.length === 1) { pageBreak(); parts.push("<p>This sheet is empty.</p>"); } }
      // header rows: the frozen rows, else row 1
      const hr = o.head === false ? 0 : sh.freeze > 0 ? sh.freeze : 1;
      const nHead = rows.filter((r) => r < hr).length;
      const w0 = cols.map((c) => Math.max(8, (sh.colW[c] || 100) * 0.75));
      // column pages: all on one (scaled to fit) or as many as fit, in order
      const chunks = [];
      if (mode === "width" || mode === "page") chunks.push(cols.map((c, i) => [c, w0[i]]));
      else {
        let cur = [], sum = 0;
        cols.forEach((c, i) => { const w = Math.min(w0[i] * zoom, tw - HW); if (cur.length && sum + w > tw - HW) { chunks.push(cur); cur = []; sum = 0; } cur.push([c, w]); sum += w; });
        if (cur.length) chunks.push(cur);
      }
      const rowIx = new Map(rows.map((r, i) => [r, i]));
      for (const chunk of rows.length && !o.chartsOnly ? chunks : []) {
        pageBreak();
        if (sheets.length > 1) parts.push(`<h2>${esc(sh.name)}</h2>`);
        const sum = chunk.reduce((a, [, w]) => a + w, 0);
        const k = sum > tw - HW ? (tw - HW) / sum : 1;
        // the text shrinks with the columns, so what fits a cell on screen still fits it on paper
        let fs = mode === "percent" ? Math.max(3, Math.round(100 * zoom) / 10) : Math.max(5, Math.round(100 * k) / 10);
        const colIx = new Map(chunk.map(([c], i) => [c, i]));
        // the size goes on the text: the engine does not take it from the table
        const sized = (html) => (fs === 10 ? String(html) : `<span style="font-size: ${fs}pt">${html}</span>`);
        parts.push(`<table${o.gridlines === false ? ' border="0"' : ""} style="font-size: ${fs}pt"><colgroup>${HW ? `<col style="width: ${HW}pt">` : ""}${chunk.map(([, w]) => `<col style="width: ${pt(w * k)}pt">`).join("")}</colgroup>`);
        const emit = (list, tag) => {
          for (const r of list) {
            parts.push("<tr>");
            if (HW) parts.push(`<${tag} style="text-align: center; background-color: #eeeeee">${sized(r + 1)}</${tag}>`);
            for (const [c] of chunk) {
              let span = "";
              const mg = sh.merges.length ? sh.mergeAt(r, c) : null;
              if (mg && !(mg.r0 === mg.r1 && mg.c0 === mg.c1)) {
                // the merge shows from its first printed row and column; the rest of it is covered
                const fr = rows.find((x) => x >= mg.r0 && x <= mg.r1 && (r < hr) === (x < hr));
                const fc = chunk.find(([x]) => x >= mg.c0 && x <= mg.c1);
                if (fr !== r || !fc || fc[0] !== c) continue;
                let rs = 0, cs = 0;
                for (let x = rowIx.get(r); x < rows.length && rows[x] <= mg.r1 && (rows[x] < hr) === (r < hr); x++) rs++;
                for (let x = colIx.get(c); x < chunk.length && chunk[x][0] <= mg.c1; x++) cs++;
                if (rs > 1) span += ` rowspan="${rs}"`;
                if (cs > 1) span += ` colspan="${cs}"`;
              }
              const r0 = mg ? mg.r0 : r, c0 = mg ? mg.c0 : c;
              const v = sh.get(r0, c0), st0 = sh.styleAt(r0, c0);
              // conditional formats print over the cell's own look (data bars are not printed)
              const cfl = o.look && sh.cf.length ? o.look(sh, r0, c0) : null;
              const st = cfl ? { ...(st0 || {}), ...Object.fromEntries(["bg", "fg", "b", "i", "u", "sk"].filter((k2) => cfl[k2]).map((k2) => [k2, cfl[k2]])) } : st0;
              let raw = String(fmtValue(v, st && st.fmt));
              // text that is not set to wrap stays on one line where its column can hold it
              if (fs < 10 && !(st && st.wr) && raw.length * fs * 0.5 <= chunk[colIx.get(c)][1] * k) raw = raw.replace(/ /g, "\u00a0");
              let t = esc(raw).replace(/\r?\n/g, "<br>");
              const css = [];
              if (st) {
                if (st.b && tag === "td") t = `<b>${t}</b>`;
                if (st.i) t = `<i>${t}</i>`;
                if (st.u) t = `<u>${t}</u>`;
                if (st.sk) t = `<s>${t}</s>`;
                if (st.fg) t = `<span style="color: ${st.fg}">${t}</span>`;
                if (st.bg) css.push(`background-color: ${st.bg}`);
              }
              const al = st && st.al ? { l: "left", c: "center", r: "right" }[st.al] : typeof v === "number" ? "right" : typeof v === "boolean" ? "center" : "";
              if (al) css.push(`text-align: ${al}`);
              parts.push(`<${tag}${span}${css.length ? ` style="${css.join("; ")}"` : ""}>${t ? sized(t) : ""}</${tag}>`);
            }
            parts.push("</tr>");
          }
        };
        const letters = HW ? `<tr><th style="background-color: #eeeeee"></th>${chunk.map(([c]) => `<th style="text-align: center; background-color: #eeeeee">${sized(colName(c))}</th>`).join("")}</tr>` : "";
        if (nHead || letters) { parts.push("<thead>", letters); emit(rows.slice(0, nHead), "th"); parts.push("</thead>"); }
        parts.push("<tbody>"); emit(rows.slice(nHead), "td"); parts.push("</tbody></table>");
      }
      if (o.chartsOnly && imgs.length) pageBreak();
      for (const im of imgs) {
        if (first) first = false;
        const k = Math.min(1, tw / Math.max(1, im.w * 0.75));
        parts.push(`<p><img src="${im.src}" alt="${esc(im.alt || "Chart")}" width="${pt(im.w * 0.75 * k)}pt" height="${pt(im.h * 0.75 * k)}pt"></p>`);
      }
    }
    parts.push("</body></html>");
    return parts.join("");
  }

  window.OXI_SHEET_CORE = { FN_SIG, fmtCode, fmtFromCode, fmtFromXlsx, tokenize, parseFormula, evaluate, shiftFormula, mapRefs, parseInput, fmtValue, fmtGeneral, Book, Sheet, makeF, style, ERR, FN_NAMES, colName, colIndex, a1, key, parseDelimited, toDelimited, sniffDelimiter, decodeText, writeXlsx, writeOds, readXlsxDetails, readOdsFormulas, odsFormulaText, openZip, buildZip, sheetJson, bookJson, sheetHtml, formulaFor, dateToSerial, LIMIT, styleKey, cleanMerges, MERGE_LIMIT, SIZES, computePivot, pivotClean, pivotFieldNames, readPivotXlsx, readPivotOds, outGroups, validName, renameRefs, readDefinedNames, PIVOT_LIMIT, OUTLINE_MAX };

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
    cf: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z M15 6h3 M6 15h3",
    back: "M15 18l-6-6 6-6",
    sigma: "M18 5H6l6 7-6 7h12",
    note: "M5 4h14v12H10l-5 4z M8 8h8 M8 11h5",
    chart: "M4 4v16h16 M8 16v-5 M12 16V8 M16 16v-3",
    dv: "M4 5h16v6H4z M15 7.5l1.5 1.5 1.5-1.5 M4 15h9 M4 19h6 M15 17l2 2 4-4",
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
    decMore: "M3 17h.01 M7 8h3v8H7z M13 8h3v8h-3z M21 8l-3 3 3 3",
    decLess: "M3 17h.01 M7 8h3v8H7z M13 8h3v8h-3z M18 8l3 3-3 3",
    check: "M5 12.5l4.5 4.5L19 7.5",
    width: "M4 12h16 M8 8l-4 4 4 4 M16 8l4 4-4 4",
    clear: "M7 20l-3.5-3.5a2 2 0 010-2.8L14 3.2a2 2 0 012.8 0l4 4a2 2 0 010 2.8L11 20 M7 20h13",
    italic: "M10 4h8 M6 20h8 M15 4L9 20",
    underline: "M7 4v7a5 5 0 0010 0V4 M5 20h14",
    strike: "M4 12h16 M16.5 7.5C15.8 6 14.2 5 12 5c-2.4 0-4 1.2-4 3 0 1.3.9 2.2 2.8 2.8 M7.5 16.5C8.2 18 9.8 19 12 19c2.4 0 4-1.2 4-3 0-.5-.1-.9-.4-1.3",
    fill: "M5 12.5l6.5-6.5 6.5 6.5-6.5 6.5z M9 3l3.5 3.5 M20 16.5c0 1.1-.9 2-1.5 2.8-.6-.8-1.5-1.7-1.5-2.8a1.5 1.5 0 013 0z",
    textcolor: "M6.5 17L12 4l5.5 13 M8.4 12.5h7.2",
    borders: "M4 4h16v16H4z M12 4v16 M4 12h16",
    merge: "M4 5h16v14H4z M4 9.5h5 M15 9.5h5 M4 14.5h5 M15 14.5h5 M9.5 12h5 M11.5 10l-2 2 2 2 M12.5 10l2 2-2 2",
    wrap: "M4 6h16 M4 12h11.5a3 3 0 010 6H12 M13.5 16l-2 2 2 2 M4 18h4",
    valT: "M4 4h16 M12 20V9 M8 13l4-4 4 4",
    valM: "M4 12h16 M12 3v6 M9 6l3 3 3-3 M12 21v-6 M9 18l3-3 3 3",
    valB: "M4 20h16 M12 4v11 M8 11l4 4 4-4",
    type: "M5 7V5h14v2 M12 5v14 M9 19h6",
    data: "M4 5h16v14H4z M4 10h16 M10 10v9",
    pivot: "M4 4h16v16H4z M4 9h16 M9 4v16 M13 13h4v4",
    palette: "M12 3a9 9 0 100 18c1.2 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 004-4c0-4.4-4-8-9-8z M7.5 11.5h.01 M10 7.5h.01 M14.5 7.5h.01",
  };
  function ico(name, size) {
    const sv = document.createElementNS(SVGNS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size || 18, height: size || 18, fill: "none", stroke: "currentColor", "stroke-width": name === "more" ? 3 : 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "ed-sheet-ico" })) sv.setAttribute(k, String(v));
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", ICONS[name] || ICONS.sheet);
    sv.append(p);
    return sv;
  }

  /* ================================================================ storage on this device (editors/store.js) */
  const DB = window.OXI_EDSTORE.database("oxibench-sheet-editor");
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
    sales.freeze = 1;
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
    sum.freeze = 1;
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
      bdLine: 1,                    // the line new borders get (BD_LINES): thin until another is chosen
      bdColor: "",                  // the colour new borders get ("#rrggbb"); "" follows the text colour
    };
    const RH = TOUCH ? 30 : 24, HH = TOUCH ? 28 : 24, DW = TOUCH ? 96 : 100;
    let RW = 46;
    let OLR = 0; // the row header's outline gutter (grouped rows), at its left
    const OLSTEP = TOUCH ? 16 : 12;

    /* ------------------------------------------------ layout */
    const ui = {};
    const root = h("div", { class: "ed-sheet", "data-empty": "true" });
    const goBack = () => {
      if (typeof ctx.close === "function") return ctx.close();
      if (typeof ctx.back === "function") return ctx.back();
      if (history.length > 1) history.back();
    };
    const iconBtn = (icon, label, onClick, cls) => h("button", { type: "button", class: `ed-sheet-btn ed-sheet-btn--icon${cls ? " " + cls : ""}`, title: label, "aria-label": label.replace(/\s*\(.*\)$/, ""), onClick }, ico(icon));
    ui.name = h("input", { class: "ed-sheet-name", type: "text", "aria-label": "File name", autocomplete: "off", spellcheck: "false", maxlength: "80", onInput: () => { S.name = ui.name.value.replace(/[\\/:*?"<>|]+/g, "_"); ui.name.style.width = `${clamp(S.name.length + 1, 8, 28)}ch`; markDirty(null, "meta"); }, onChange: () => { if (!ui.name.value.trim()) { S.name = "spreadsheet"; ui.name.value = S.name; } } });
    ui.meta = h("span", { class: "ed-sheet-meta" });
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · open new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const REDO_KEY = MOD === "⌘" ? "⇧⌘Z" : "Ctrl+Y";
    const docs = window.OXI_EDSTORE.shelf("sheet", DB, { legacy: async (kv) => { const m = await kv.get("meta"); return m && Array.isArray(m.sheets) && m.sheets.length ? { name: m.name, t: m.t } : null; } });
    ui.frame = FR.create({
      editor: "sheet", root, ctx, title: "Spreadsheet editor", name: ui.name, meta: ui.meta,
      back: { run: goBack },
      undo: { run: () => undo() }, redo: { run: () => redo(), kbd: REDO_KEY },
      open: { run: () => fileIn.click(), label: "Open a spreadsheet (its sheets join this workbook)" },
      newDoc: { run: () => newWorkbook(), label: "New workbook", title: "New or recent workbook", cls: "ed-sheet-newbtn" },
      help: { run: () => openHelp(), kbd: `${MOD}/` },
      exportBtn: { run: () => openExport(), cls: "ed-sheet-exportbtn" },
      doc: {
        docs, delay: 700, name: () => (book.sheets.length ? S.name : null), save: saveSession, restore: restoreSession, reset: clearAll,
        blank: () => totalCells() === 0 && book.sheets.length === 1,
        file: { best: () => "xlsx", why: fileLoss, write: async (ext, how) => (await buildExport(ext, { guard: false, bom: false, visibleOnly: false, ...how }, null)).blob },
      },
    });
    ui.frame.slots.history.classList.add("ed-sheet-histgroup");
    ui.undo = ui.frame.undo; ui.redo = ui.frame.redo; ui.help = ui.frame.help; ui.newBtn = ui.frame.newDoc; ui.exportBtn = ui.frame.exportBtn;
    ui.top = ui.frame.header;

    // toolbar (desktop) and the same commands in a bottom bar (phones)
    ui.fmtSel = h("select", { class: "ed-sheet-select", "aria-label": "Number format", title: "Number format", onChange: () => { cmd.format(ui.fmtSel.value); focusGrid(); } }, FORMATS.map(([v, l]) => h("option", { value: v, text: l })));
    const tb = (icon, label, run, extra) => h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: label, "aria-label": label.replace(/\s*\(.*\)$/, ""), dataset: { cmd: extra || icon }, onClick: (e) => { run(e); } }, ico(icon));
    // the toolbar's "⋯" menu shows one line per item: a long tooltip needs a short name there
    const named = (name, el) => { el.dataset.frLabel = name; return el; };
    ui.bBold = tb("bold", `Bold (${MOD}B)`, () => cmd.bold(), "bold");
    ui.bItalic = tb("italic", `Italic (${MOD}I)`, () => cmd.toggle("i", "Italic"), "italic");
    ui.bUnder = tb("underline", `Underline (${MOD}U)`, () => cmd.toggle("u", "Underline"), "underline");
    ui.bAl = { l: tb("alignL", "Align left", () => cmd.align("l"), "al-l"), c: tb("alignC", "Align center", () => cmd.align("c"), "al-c"), r: tb("alignR", "Align right", () => cmd.align("r"), "al-r") };
    ui.bDecLess = tb("decLess", "Decrease decimal places", () => cmd.decimals(-1), "dec-less");
    ui.bDecMore = tb("decMore", "Increase decimal places", () => cmd.decimals(1), "dec-more");
    ui.bFilter = tb("filter", "Filter by values (row 1 is the header)", () => cmd.toggleFilter(), "filter");
    // dropdown buttons: an icon and a small chevron. Fill and text colour carry a swatch of the colour of the active cell.
    const drop = (icon, label, run, extra, swatch) => h("button", { type: "button", class: `ed-sheet-btn ed-sheet-btn--drop${swatch ? " ed-sheet-swbtn" : ""}`, title: label, "aria-label": label, "aria-haspopup": "true", dataset: { cmd: extra || icon }, onClick: (e) => run(e) }, ico(icon), swatch ? h("i", { class: "ed-sheet-swbar" }) : null, ico("chevD", 12));
    ui.bFreeze = drop("freeze", "Freeze rows and columns", (e) => openMenu(freezeItems(), { anchor: e.currentTarget }), "freeze");
    ui.bFill = drop("fill", "Fill colour", (e) => openPalette("bg", e.currentTarget), "fill-color", true);
    ui.bText = drop("textcolor", "Text colour", (e) => openPalette("fg", e.currentTarget), "text-color", true);
    ui.bBorders = drop("borders", "Borders", (e) => openMenu(borderItems(e.currentTarget), { anchor: e.currentTarget }), "borders");
    ui.bMerge = drop("merge", "Merge cells", (e) => openMenu(mergeItems(), { anchor: e.currentTarget }), "merge");
    ui.bFormat = drop("type", "More formatting: font size, strikethrough, wrap, vertical alignment", (e) => openFormatPanel(e.currentTarget), "format-panel");
    ui.bar = h("div", { class: "ed-sheet-bar", role: "toolbar", "aria-label": "Format and data" },
      ui.bBold, ui.bItalic, ui.bUnder, h("span", { class: "ed-sheet-sep" }), ui.bFill, ui.bText, ui.bBorders, ui.bMerge, h("span", { class: "ed-sheet-sep" }),
      ui.bAl.l, ui.bAl.c, ui.bAl.r, ui.bFormat, h("span", { class: "ed-sheet-sep" }), ui.fmtSel, ui.bDecLess, ui.bDecMore, h("span", { class: "ed-sheet-sep" }),
      tb("sortAsc", "Sort A to Z by this column", () => cmd.sortQuick(true)), tb("sortDesc", "Sort Z to A by this column", () => cmd.sortQuick(false)),
      h("button", { type: "button", class: "ed-sheet-btn", title: "Sort with options", onClick: () => openSortDialog() }, h("span", { text: "Sort…" })),
      ui.bFilter,
      h("button", { type: "button", class: "ed-sheet-btn ed-sheet-databtn", "aria-haspopup": "menu", title: "Data: remove duplicates, trim, split, pivot tables, named ranges, groups", dataset: { cmd: "data", frLabel: "Data" }, onClick: (e) => openMenu(dataItems(), { anchor: e.currentTarget }) }, ico("data", 16), h("span", { text: "Data" }), ico("chevD", 14)),
      h("span", { class: "ed-sheet-sep" }),
      h("button", { type: "button", class: "ed-sheet-btn", "aria-haspopup": "menu", title: "Insert rows or columns", onClick: (e) => openMenu(insertItems(), { anchor: e.currentTarget }) }, ico("rowAdd", 16), h("span", { text: "Insert" }), ico("chevD", 14)),
      h("button", { type: "button", class: "ed-sheet-btn", "aria-haspopup": "menu", title: "Delete rows or columns", onClick: (e) => openMenu(deleteItems(), { anchor: e.currentTarget }) }, ico("trash", 16), h("span", { text: "Delete" }), ico("chevD", 14)),
      tb("fillDown", `Fill down (${MOD}D)`, () => cmd.fill("down"), "fill"), ui.bFreeze, h("span", { class: "ed-sheet-sep" }),
      tb("cf", "Conditional formatting", () => openCfDialog(), "cf"),
      named("Data validation", tb("dv", "Data validation: dropdown lists and allowed values", () => openDvDialog(), "dv")),
      tb("note", "Insert or edit a note (Shift+F2)", () => openNoteDialog(), "note"),
      tb("chart", "Insert a chart from the selected data", () => openChartDialog(null), "chart"),
      drop("sigma", `AutoSum and other totals (${MOD === "⌘" ? "⌥=" : "Alt+="})`, (e) => openMenu(sumItems(), { anchor: e.currentTarget }), "autosum"),
      tb("search", `Find and replace (${MOD}F)`, () => openFind(false), "find"));
    const mb = (icon, label, run, key2) => h("button", { type: "button", class: "ed-sheet-mbtn", "aria-label": label, dataset: { cmd: key2 || icon }, onClick: (e) => run(e) }, ico(icon, 20), h("span", { text: label }));
    ui.mbar = h("nav", { class: "ed-sheet-mbar", "aria-label": "Sheet tools" },
      mb("pencil", "Edit", () => startEdit("edit"), "edit"),
      mb("copy", "Copy", () => cmd.copy(false), "copy"), mb("cut", "Cut", () => cmd.copy(true), "cut"), mb("paste", "Paste", () => cmd.pasteFromClipboard(), "paste"),
      mb("bold", "Bold", () => cmd.bold(), "bold"),
      mb("type", "Format", (e) => openFormatPanel(e.currentTarget), "format"),
      mb("rowAdd", "Insert", (e) => openMenu(insertItems(), { anchor: e.currentTarget }), "insert"),
      mb("trash", "Delete", (e) => openMenu(deleteItems(), { anchor: e.currentTarget }), "delete"),
      mb("sortAsc", "Sort", (e) => openMenu(sortItems(), { anchor: e.currentTarget }), "sort"),
      mb("filter", "Filter", () => cmd.toggleFilter(), "filter"),
      mb("data", "Data", (e) => openMenu(dataItems(), { anchor: e.currentTarget }), "data"),
      mb("fillDown", "Fill", () => cmd.fill("down"), "fill"),
      mb("search", "Find", () => openFind(false), "find"),
      mb("freeze", "Freeze", (e) => openMenu(freezeItems(), { anchor: e.currentTarget }), "freeze"));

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
    // formula suggestions (a list of functions under the editor) and the argument hint of the function the caret is in
    ui.ac = h("div", { class: "ed-sheet-ac", role: "listbox", id: "ed-sheet-ac", "aria-label": "Functions", hidden: true });
    ui.hint = h("div", { class: "ed-sheet-fnhint", role: "tooltip", id: "ed-sheet-fnhint", hidden: true });
    for (const t of [ui.cellIn, ui.fbar]) { t.setAttribute("aria-autocomplete", "list"); t.setAttribute("aria-controls", "ed-sheet-ac"); }
    ui.sink = h("textarea", { class: "ed-sheet-sink", "aria-label": "Spreadsheet keyboard input", tabindex: "0", spellcheck: "false", autocomplete: "off", inputmode: TOUCH ? "none" : null });
    ui.handle = h("div", { class: "ed-sheet-handle", hidden: true, "aria-hidden": "true" });
    ui.live = h("div", { class: "ed-sheet-live", role: "status", "aria-live": "polite" });
    ui.notePop = h("div", { class: "ed-sheet-notepop", role: "note", hidden: true });
    ui.charts = h("div", { class: "ed-sheet-charts" });
    ui.loading = h("div", { class: "ed-sheet-loading", role: "status", "aria-live": "polite", hidden: true });
    ui.gridwrap = h("div", { class: "ed-sheet-gridwrap" }, ui.scroll, ui.canvas, ui.charts, ui.cellIn, ui.handle, ui.sink, ui.live);

    // empty state
    const fileIn = h("input", { type: "file", accept: ".csv,.tsv,.tab,.txt,.xlsx,.xlsm,.ods,.json,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet,application/json", hidden: true, multiple: true });
    listen(fileIn, "change", () => { const fs = [...fileIn.files]; fileIn.value = ""; if (fs.length) openFiles(fs); });
    ui.emptyErr = h("p", { class: "ed-sheet-err", role: "alert", hidden: true });
    ui.empty = FR.home({
      cls: "ed-sheet-empty", icon: ico("sheet", 28), title: "Open a spreadsheet",
      sub: `${TOUCH ? "Tap to choose a file." : "Drop a file here, click to choose one, or paste."} Excel, OpenDocument, CSV, TSV or JSON.`,
      open: () => fileIn.click(), error: ui.emptyErr, recent: ui.frame.recent,
      actions: [
        { label: "New blank spreadsheet", icon: ico("plus", 16), primary: true, cls: "ed-sheet-newblank", run: () => newBlank() },
        { label: "Try a sample", cls: "ed-sheet-sample", run: () => openSample() },
      ],
    });

    // sheet tabs and status
    ui.tabs = h("div", { class: "ed-sheet-tabs", role: "tablist", "aria-label": "Sheets" });
    ui.stat = h("div", { class: "ed-sheet-stat", "aria-live": "off" });
    ui.tabbar = h("div", { class: "ed-sheet-tabbar" }, h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon ed-sheet-addsheet", title: "Add a sheet", "aria-label": "Add a sheet", onClick: () => cmd.addSheet() }, ico("plus", 16)), ui.tabs, ui.stat);

    ui.main = h("div", { class: "ed-sheet-main" }, ui.bar, ui.fx, ui.findHost, ui.gridwrap, ui.tabbar, ui.mbar);
    // toolbars never scroll sideways: what does not fit waits in their More menu
    ui.barFit = FR.fit(ui.bar, { label: "More formatting and data tools", cls: "ed-sheet-btn ed-sheet-btn--icon" });
    ui.mbarFit = FR.fit(ui.mbar, { label: "More sheet tools", text: true, cls: "ed-sheet-mbtn", iconSize: 20, pin: "[data-cmd=bold], [data-cmd=format], [data-fr-pin]" }); // Bold and Format stay: Format opens the whole format sheet
    ui.stage = h("main", { class: "ed-sheet-stage" }, ui.main, ui.empty, ui.loading, fileIn);
    root.append(ui.top, ui.stage, ui.ac, ui.hint, ui.notePop);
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
    const fontPx = (st) => (st && st.sz ? Math.round((13 * st.sz) / DEFAULT_PT * 10) / 10 : 13);
    const fontOf = (st, bold) => `${st && st.i ? "italic " : ""}${bold || (st && st.b) ? "600 " : ""}${fontPx(st)}px ${FONT}`;
    function measure(t, bold, st) {
      const k = `${bold || (st && st.b) ? "b" : "n"}${st && st.i ? "i" : "n"}${fontPx(st)}|${t}`;
      let w = textW.get(k);
      if (w === undefined) { g.font = fontOf(st, bold); w = g.measureText(t).width; if (textW.size > 20000) textW.clear(); textW.set(k, w); }
      return w;
    }
    /** Lines of a wrapped cell: break at spaces, and inside a word that is wider than the cell. */
    const wrapCache = new Map();
    function wrapLines(txt, maxW, st) {
      maxW = Math.max(8, maxW);
      const ck = `${Math.round(maxW)}|${fontOf(st)}|${txt}`;
      let out = wrapCache.get(ck);
      if (out) return out;
      g.font = fontOf(st);
      out = [];
      for (const para of String(txt).slice(0, 2000).split("\n")) {
        let line = "";
        for (let word of para.split(" ")) {
          const cand = line ? `${line} ${word}` : word;
          if (g.measureText(cand).width <= maxW) { line = cand; continue; }
          if (line) { out.push(line); line = ""; }
          while (word.length > 1 && g.measureText(word).width > maxW) {
            let k = 1;
            while (k < word.length - 1 && g.measureText(word.slice(0, k + 1)).width <= maxW) k++;
            out.push(word.slice(0, k)); word = word.slice(k);
            if (out.length > 300) break;
          }
          line = word;
        }
        out.push(line);
        if (out.length > 300) break;
      }
      if (wrapCache.size > 4000) wrapCache.clear();
      wrapCache.set(ck, out);
      return out;
    }
    const autoText = (bg) => { const n = parseInt(bg.slice(1), 16); return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150 ? "#111111" : "#ffffff"; };
    /** Text colour of a cell: its own, else black or white against its fill, else the theme's. Borders use the same ink. */
    const inkOf = (st) => (st && st.fg) || (st && st.bg ? autoText(st.bg) : C.text);
    /** A cell's fill: its colour, or its gradient (linear along the angle so the end stops reach the corners; path as an ellipse from the inner box). */
    const paintFill = (st, x, y, w, h) => {
      if (!st.gd || w < 1 || h < 1) { g.fillStyle = st.bg; g.fillRect(x, y, w, h); return; }
      const gp = gdParse(st.gd);
      let gr;
      if (gp.kind === "l") {
        const a = (gp.deg * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a), half = Math.abs((w / 2) * dx) + Math.abs((h / 2) * dy);
        const mx = x + w / 2, my = y + h / 2;
        gr = g.createLinearGradient(mx - dx * half, my - dy * half, mx + dx * half, my + dy * half);
      } else {
        const [l, r, t, b] = gp.box, px = x + ((l + r) / 2) * w, py = y + ((t + b) / 2) * h;
        const rx = Math.max(px - x, x + w - px, 1), ry = Math.max(py - y, y + h - py, 1);
        g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
        g.translate(px, py); g.scale(rx, ry);
        gr = g.createRadialGradient(0, 0, 0, 0, 0, Math.SQRT2);
        for (const [c, q] of gp.stops) gr.addColorStop(q, c);
        g.fillStyle = gr; g.fillRect(-(px - x) / rx, -(py - y) / ry, w / rx, h / ry);
        g.restore();
        return;
      }
      for (const [c, q] of gp.stops) gr.addColorStop(q, c);
      g.fillStyle = gr; g.fillRect(x, y, w, h);
    };
    /* ---- row heights: a row grows to fit wrapped text or a large font, and never shrinks below what the file set */
    const MAXROW = 545;
    const colSpanW = (sh, c0, c1) => { let w = 0; for (let c = c0; c <= c1 && c < c0 + 200; c++) w += (sh.colW[c]) || DW; return w; };
    /** The height one cell asks for (0 = the default is enough). */
    function cellFitHeight(sh, r, c, st) {
      const mg = sh.merges.length ? sh.mergeAt(r, c) : null;
      if (mg && (mg.r0 !== r || mg.c0 !== c || mg.r1 > mg.r0)) return 0;
      const px = fontPx(st), lineH = Math.round(px * 1.3);
      if (!st.wr) return st.sz ? Math.min(MAXROW, lineH + 8) : 0;
      const v = sh.get(r, c);
      if (v === null || v === "") return st.sz ? Math.min(MAXROW, lineH + 8) : 0;
      const w = mg ? colSpanW(sh, mg.c0, mg.c1) : sh.colW[c] || DW;
      const lines = wrapLines(fmtValue(v, st.fmt).slice(0, 2000), w - 8, st).length;
      return Math.min(MAXROW, lines * lineH + 8);
    }
    /** Recompute the heights of some rows after their cells changed. */
    function refitRows(sh, rows) {
      let changed = false;
      const cols = Math.min(sh.used().cols, 4000);
      for (const r of rows) {
        let hgt = sh.rowBase.get(r) || 0;
        if (sh.hasFit) for (let c = 0; c < cols; c++) { const st = sh.styleAt(r, c); if (st && (st.wr || st.sz)) hgt = Math.max(hgt, cellFitHeight(sh, r, c, st)); }
        hgt = hgt > RH ? Math.round(hgt) : 0;
        if ((sh.rowH.get(r) || 0) !== hgt) { if (hgt) sh.rowH.set(r, hgt); else sh.rowH.delete(r); changed = true; }
      }
      if (changed) sh.rowHVer++;
    }
    /** Recompute every row height: after a file opens, a sort, an insert or delete, or a column width change. */
    function refitAll(sh) {
      const next = new Map();
      for (const [r, hgt] of sh.rowBase) if (hgt > RH) next.set(r, hgt);
      if (sh.hasFit) for (const [k, st] of sh.st) {
        if (!(st.wr || st.sz)) continue;
        const r = keyR(k), hgt = cellFitHeight(sh, r, keyC(k), st);
        if (hgt > RH && hgt > (next.get(r) || 0)) next.set(r, Math.round(hgt));
      }
      // a row or column look that wraps or sizes text: the cells that hold a value and name no look of their own
      if (sh.hasFit && rcFits(sh)) sh.rows.forEach((row, r) => { if (row) for (let c = 0; c < row.length; c++) { if (row[c] === undefined || row[c] === null || sh.st.has(key(r, c))) continue; const st = sh.styleAt(r, c); if (st && (st.wr || st.sz)) { const hgt = cellFitHeight(sh, r, c, st); if (hgt > RH && hgt > (next.get(r) || 0)) next.set(r, Math.round(hgt)); } } });
      sh.rowH = next;
      sh.rowHVer++;
    }
    const rcFits = (sh) => { for (const st of sh.rowSt.values()) if (st.wr || st.sz) return true; for (const st of sh.colSt.values()) if (st.wr || st.sz) return true; return false; };
    const noteFit = (sh) => { if (!sh.hasFit && (rcFits(sh) || [...sh.st.values()].some((st) => st.wr || st.sz))) sh.hasFit = true; };

    /* ------------------------------------------------ geometry */
    let cx = new Float64Array(1);  // cx[c] = left of column c in grid space
    let gridCols = 26, gridRows = 1000;
    const colW = (c) => { const sh = S.cur; if (!sh) return DW; if (sh.hiddenC.size && sh.hiddenC.has(c)) return 0; return sh.colW[c] || DW; };
    const colHidden = (c) => !!S.cur && S.cur.hiddenC.size > 0 && S.cur.hiddenC.has(c);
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
      OLR = sh.outR.size ? 6 + outGroups(sh.outR).max * OLSTEP : 0;
      RW = Math.max(TOUCH ? 40 : 46, 14 + digits * 8) + OLR;
      const W = RW + cx[gridCols], H = HH + rowTop(dispCount());
      ui.spacer.style.width = `${W}px`;
      ui.spacer.style.height = `${H}px`;
    }
    /* Frozen panes: ZR display rows and ZC columns stay put while the rest scrolls; ZH and ZW are their size. A file may freeze
       more than fits, so the frozen part never takes more than the screen less two rows (or columns) of room to scroll in. */
    let ZR = 0, ZC = 0, ZH = 0, ZW = 0;
    function syncFz() {
      const sh = S.cur;
      ZR = 0; ZC = 0;
      if (sh) {
        const fr = Math.min(+sh.freeze || 0, dispCount()), fc = Math.min(+sh.freezeC || 0, gridCols);
        if (fr > 0) ZR = Math.min(fr, rowAtY(Math.max(0, ui.scroll.clientHeight - HH - RH * 2)));
        if (fc > 0) ZC = Math.min(fc, colAt(Math.max(0, ui.scroll.clientWidth - RW - 160)));
      }
      ZH = ZR ? rowTop(ZR) : 0; ZW = ZC ? cx[ZC] : 0;
      return ZR;
    }
    /* Row layout. Rows are RH tall unless the file, wrapped text or a large font made one taller; then tops[i] holds the offset of
       display row i, rebuilt only when heights or the filter change, so a sheet without taller rows pays nothing. */
    function lay() {
      const sh = S.cur;
      if (!sh || !sh.rowH.size) return null;
      const n = dispCount();
      const L = sh._lay;
      if (L && L.n === n && L.ver === sh.rowHVer && L.view === sh.view && L.vBase === sh.vBase) return L;
      const tops = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) tops[i + 1] = tops[i] + (sh.rowH.get(dispToRow(i)) || RH);
      return (sh._lay = { n, ver: sh.rowHVer, view: sh.view, vBase: sh.vBase, tops });
    }
    function rowTop(i) { const L = lay(); if (!L) return i * RH; return i <= L.n ? L.tops[i] : L.tops[L.n] + (i - L.n) * RH; }
    function rowHt(i) { const L = lay(); if (!L) return RH; return i >= 0 && i < L.n ? L.tops[i + 1] - L.tops[i] : RH; }
    function rowAtY(y) {
      const L = lay();
      if (y <= 0) return 0;
      if (!L) return Math.floor(y / RH);
      if (y >= L.tops[L.n]) return L.n + Math.floor((y - L.tops[L.n]) / RH);
      let lo = 0, hi = L.n - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (L.tops[m] <= y) lo = m; else hi = m - 1; }
      return lo;
    }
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
    function rowY(i, st) { return i < ZR ? HH + rowTop(i) : HH + rowTop(i) - st; }
    function colX(c, sl) { return c < ZC ? RW + cx[c] : RW + cx[c] - sl; }
    function colR(c, sl) { return colX(c, sl) + colW(c); } // the right edge of column c
    function hit(clientX, clientY) {
      const rect = ui.scroll.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      const v = view();
      const res = { x, y, kind: "cell", r: 0, c: 0, edge: -1 };
      if (x < RW && y < HH) { res.kind = "corner"; return res; }
      syncFz();
      const gx = ZC && x - RW < ZW ? x - RW : Math.max(0, x - RW + v.sl);
      let c = colAt(Math.max(0, gx));
      res.c = c;
      if (y < HH) {
        res.kind = "colhead";
        // the fold button of a column group: at the top left of its summary column
        if (S.cur && S.cur.outC.size && c > 0 && y < 14) {
          const ends = outGroups(S.cur.outC).byEnd.get(c - 1);
          const lx = gx - cx[c];
          if (ends && lx >= 0 && lx < 4 + ends.length * 12) { const q = ends.slice().sort((x2, y2) => x2.lv - y2.lv)[clamp(Math.floor((lx - 2) / 12), 0, ends.length - 1)]; res.outline = { axis: "c", g: q }; return res; }
        }
        if (c > 0 && colHidden(c - 1) && Math.abs(gx - cx[c]) <= (TOUCH ? 10 : 6)) { let a = c - 1; while (a > 0 && colHidden(a - 1)) a--; res.unhide = { axis: "c", a, b: c - 1 }; return res; }
        if (!TOUCH) {
          if (Math.abs(gx - cx[c + 1]) <= 4) res.edge = c;
          else if (c > 0 && Math.abs(gx - cx[c]) <= 4) res.edge = c - 1;
          while (res.edge >= 0 && colHidden(res.edge)) res.edge--;
        }
        return res;
      }
      let i;
      if (ZR && y - HH < ZH) i = rowAtY(y - HH); else i = rowAtY(y - HH + v.st);
      i = clamp(i, 0, dispCount() - 1);
      res.r = dispToRow(i);
      if (x < RW) {
        res.kind = "rowhead";
        const sh = S.cur, top = rowY(i, v.st);
        // the fold button of a row group: in the gutter, on its summary row
        if (sh && OLR && x < OLR && res.r > 0) {
          const ends = outGroups(sh.outR).byEnd.get(res.r - 1);
          if (ends) { const k = clamp(Math.floor((x - 3) / OLSTEP) + 1, 1, OUTLINE_MAX); res.outline = { axis: "r", g: ends.find((q) => q.lv === k) || ends.reduce((a, b) => (Math.abs(b.lv - k) < Math.abs(a.lv - k) ? b : a)) }; return res; }
        }
        if (sh && sh.hiddenR.size && res.r > 0 && sh.hiddenR.has(res.r - 1) && y - top <= (TOUCH ? 10 : 6)) { let a = res.r - 1; while (a > 0 && sh.hiddenR.has(a - 1)) a--; res.unhide = { axis: "r", a, b: res.r - 1 }; }
        return res;
      }
      return res;
    }
    function cellRect(r, c) { // in scroller-visible coordinates; a merged cell is one box
      const v = view();
      syncFz();
      const m = S.cur && S.cur.merges.length ? S.cur.mergeAt(r, c) : null;
      if (m) {
        const a = Math.max(0, rowToDisp(m.r0) < 0 ? nearestShown(m.r0, 1) : rowToDisp(m.r0)), b = Math.max(a, rowToDisp(m.r1) < 0 ? nearestShown(m.r1, -1) : rowToDisp(m.r1));
        const y = rowY(a, v.st);
        return { x: colX(m.c0, v.sl), y, w: cx[Math.min(m.c1 + 1, gridCols)] - cx[m.c0], h: rowY(b, v.st) + rowHt(b) - y };
      }
      const i = rowToDisp(r);
      return { x: colX(c, v.sl), y: rowY(Math.max(0, i), v.st), w: colW(c), h: rowHt(Math.max(0, i)) };
    }
    function scrollIntoView(r, c) {
      const v = view();
      const i = rowToDisp(r);
      if (i < 0) return;
      syncFz();
      const top = HH + ZH;
      if (i >= ZR) {
        const y = HH + rowTop(i) - v.st, hh = rowHt(i);
        if (y < top) ui.scroll.scrollTop = HH + rowTop(i) - top;
        else if (y + hh > v.H) ui.scroll.scrollTop = HH + rowTop(i) + hh - v.H;
      }
      if (c < ZC) return;
      const x = RW + cx[Math.min(c, gridCols - 1)] - v.sl, w = colW(c);
      if (x < RW + ZW) ui.scroll.scrollLeft = cx[c] - ZW;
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
    /** The selected rectangle. A merged cell is never cut: a selection that touches one takes all of it. */
    const selRange = () => {
      const s = { r0: Math.min(S.ar, S.er), r1: Math.max(S.ar, S.er), c0: Math.min(S.ac, S.ec), c1: Math.max(S.ac, S.ec) };
      const sh = S.cur;
      if (sh && sh.merges.length) {
        for (let pass = 0, ch = true; ch && pass < 8; pass++) {
          ch = false;
          for (const m of sh.merges) {
            if (m.r1 < s.r0 || m.r0 > s.r1 || m.c1 < s.c0 || m.c0 > s.c1) continue;
            if (m.r0 < s.r0) { s.r0 = m.r0; ch = true; }
            if (m.r1 > s.r1) { s.r1 = m.r1; ch = true; }
            if (m.c0 < s.c0) { s.c0 = m.c0; ch = true; }
            if (m.c1 > s.c1) { s.c1 = m.c1; ch = true; }
          }
        }
      }
      return s;
    };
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
      const f = syncFz(), fc = ZC;
      const fh = ZH, fw = ZW;
      const c0 = Math.max(fc, colAt(v.sl + fw)), n = dispCount();
      let c1 = c0;
      while (c1 < gridCols - 1 && cx[c1 + 1] - v.sl < W - RW) c1++;
      const iStart = Math.max(f, rowAtY(v.st + fh));
      const iEnd = Math.min(n - 1, rowAtY(v.st + (H - HH)) + 1);
      const sel = selRange();
      const bodyTop = HH + fh, bodyLeft = RW + fw;
      const pane = (x, y, w, h, iA, iB, ca, cb) => { if (w <= 0 || h <= 0 || iB < iA || cb < ca) return; g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); drawRows(iA, iB, ca, cb, v, sel); if (S.cur.notes.size) drawNoteMarks(iA, iB, ca, cb, v); g.restore(); };
      pane(bodyLeft, bodyTop, W - bodyLeft, H - bodyTop, iStart, iEnd, c0, c1); // the scrolled body
      if (f) pane(bodyLeft, HH, W - bodyLeft, fh, 0, f - 1, c0, c1);
      if (fc) pane(RW, bodyTop, fw, H - bodyTop, iStart, iEnd, 0, fc - 1);
      if (f && fc) pane(RW, HH, fw, fh, 0, f - 1, 0, fc - 1);
      g.fillStyle = C.gridStrong;
      if (f) g.fillRect(0, HH + fh - 1, W, 2);
      if (fc) g.fillRect(RW + fw - 1, 0, 2, H);
      drawSelection(v, sel, f);
      if (S.cur.dv.length) drawDvBtn();
      drawHeaders(v, c0, c1, iStart, iEnd, sel, f);
      placeCharts(v);
      placeHandle(v, sel);
      if (S.editing) placeEditor();
      placeNotePop();
      S.lastDraw = performance.now() - t0;
    }
    /** A cell's look with its conditional formats laid over it. */
    function cellStyle(sh, r, c) {
      const st = sh.styleAt(r, c);
      if (!sh.cf.length) return st;
      const f = cfAt(sh, r, c);
      if (!f) return st;
      const o = { ...(st || PLAIN) };
      delete o.plain;
      if (f.bg) { o.bg = f.bg; o.gd = ""; }
      if (f.fg) o.fg = f.fg;
      if (f.b) o.b = 1;
      if (f.i) o.i = 1;
      if (f.u) o.u = 1;
      if (f.sk) o.sk = 1;
      if (f.bar) o._bar = f.bar;
      return o;
    }
    /* ------------------------------------------------ conditional formats at draw time */
    S.cfSeq = 1;
    /** What a rule needs to know about all of its cells (numbers in order, counts of values), worked out once per change. */
    function cfStats(sh, rule) {
      if (rule._st && rule._st.seq === S.cfSeq) return rule._st;
      const st = { seq: S.cfSeq, nums: [], counts: null };
      const dup = rule.t === "dup" || rule.t === "unique";
      if (dup) st.counts = new Map();
      const u = sh.used();
      let budget = 400000;
      for (const g of rule.ranges) {
        const r1 = Math.min(g.r1, u.rows - 1), c1 = Math.min(g.c1, u.cols - 1);
        for (let r = g.r0; r <= r1 && budget > 0; r++) {
          const row = sh.rows[r];
          if (!row) continue;
          for (let c = g.c0; c <= c1 && budget > 0; c++, budget--) {
            const v = row[c];
            if (v === undefined || v === null || v === "" || isErr(v)) continue;
            if (typeof v === "number") st.nums.push(v);
            if (dup) { const k = cfKey(v); st.counts.set(k, (st.counts.get(k) || 0) + 1); }
          }
        }
      }
      const a = st.nums.sort((x, y) => x - y), n = a.length;
      if (n) {
        st.min = a[0]; st.max = a[n - 1];
        const m = (n - 1) / 2; st.mid = (a[Math.floor(m)] + a[Math.ceil(m)]) / 2;
        let sum = 0; for (const x of a) sum += x; st.avg = sum / n;
        if (rule.t === "top" || rule.t === "bottom") { const k = clamp(rule.pct ? Math.floor((n * rule.n) / 100) || 1 : rule.n, 1, n); st.cut = rule.t === "top" ? a[n - k] : a[k - 1]; }
      }
      rule._st = st;
      return st;
    }
    const cfKey = (v) => (typeof v === "string" ? `s${v.trim().toLowerCase()}` : `${typeof v}${String(v)}`);
    const mixHex = (a, b, t) => { const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`; };
    function cfTest(sh, rule, v, r, c) {
      const t = rule.t;
      const empty = v === null || v === "" || (typeof v === "string" && !v.trim());
      if (t === "blank") return empty ? rule.fmt : null;
      if (t === "notBlank") return empty ? null : rule.fmt;
      if (t === "formula") return cfFormula(sh, rule, r, c) ? rule.fmt : null;
      if (empty || isErr(v)) return null;
      if (CF_CMP.includes(t)) {
        const num = typeof v === "number", a = rule.a, b = rule.b;
        if (t === "between" || t === "notBetween") {
          if (!num || typeof a !== "number" || typeof b !== "number") return t === "notBetween" && !num ? rule.fmt : null;
          const inside = v >= Math.min(a, b) && v <= Math.max(a, b);
          return inside === (t === "between") ? rule.fmt : null;
        }
        let k;
        if (num && typeof a === "number") k = v < a ? -1 : v > a ? 1 : 0;
        else if (!num && typeof a === "string") { const x = String(v).toLowerCase(), y = a.toLowerCase(); k = x < y ? -1 : x > y ? 1 : 0; }
        else return t === "ne" ? rule.fmt : null;
        const ok = t === "gt" ? k > 0 : t === "ge" ? k >= 0 : t === "lt" ? k < 0 : t === "le" ? k <= 0 : t === "eq" ? k === 0 : k !== 0;
        return ok ? rule.fmt : null;
      }
      if (CF_TEXT.includes(t)) {
        const x = (typeof v === "string" ? v : fmtValue(v, null)).toLowerCase(), y = rule.text.toLowerCase();
        const ok = t === "contains" ? x.includes(y) : t === "notContains" ? !x.includes(y) : t === "begins" ? x.startsWith(y) : x.endsWith(y);
        return ok ? rule.fmt : null;
      }
      if (t === "dup" || t === "unique") { const n = cfStats(sh, rule).counts.get(cfKey(v)) || 0; return (t === "dup" ? n > 1 : n === 1) ? rule.fmt : null; }
      if (typeof v !== "number") return null;
      const S2 = cfStats(sh, rule);
      if (t === "top") return v >= S2.cut ? rule.fmt : null;
      if (t === "bottom") return v <= S2.cut ? rule.fmt : null;
      if (t === "above") return v > S2.avg ? rule.fmt : null;
      if (t === "below") return v < S2.avg ? rule.fmt : null;
      if (t === "scale") {
        const cs = rule.colors;
        if (S2.max === S2.min) return { bg: cs[cs.length === 3 ? 1 : 0] };
        if (cs.length === 2) return { bg: mixHex(cs[0], cs[1], (v - S2.min) / (S2.max - S2.min)) };
        if (v <= S2.mid) return { bg: S2.mid === S2.min ? cs[1] : mixHex(cs[0], cs[1], (v - S2.min) / (S2.mid - S2.min)) };
        return { bg: S2.max === S2.mid ? cs[1] : mixHex(cs[1], cs[2], (v - S2.mid) / (S2.max - S2.mid)) };
      }
      if (t === "bar") { const lo = Math.min(0, S2.min), span = S2.max - lo; return { bar: { f: span > 0 ? clamp((v - lo) / span, 0, 1) : 1, color: rule.color } }; }
      return null;
    }
    /** A custom formula rule for one cell: the formula moves from the first range's top-left cell to this one, like a copied formula. */
    function cfFormula(sh, rule, r, c) {
      if (!rule._fc || rule._fc.seq !== S.cfSeq) rule._fc = { seq: S.cfSeq, m: new Map(), asts: new Map() };
      const k = r * MAXC + c;
      let res = rule._fc.m.get(k);
      if (res !== undefined) return res;
      const R = rule.ranges[0];
      res = false;
      try {
        const src = shiftFormula(rule.f, r - R.r0, c - R.c0);
        let ast = rule._fc.asts.get(src);
        if (ast === undefined) { ast = parseFormula(src); if (rule._fc.asts.size > 5000) rule._fc.asts.clear(); rule._fc.asts.set(src, ast); }
        let x = evaluate(ast, { book, sheet: sh, now: Date.now(), arrays: false, r, c });
        if (x && x.rng) x = scalar(x);
        res = x === true || (typeof x === "number" && x !== 0) || (typeof x === "string" && x.toUpperCase() === "TRUE");
      } catch { res = false; }
      if (rule._fc.m.size > 100000) rule._fc.m.clear();
      rule._fc.m.set(k, res);
      return res;
    }
    function cfAt(sh, r, c) {
      let out = null;
      for (const rule of sh.cf) {
        if (!inRanges(rule.ranges, r, c)) continue;
        const res = cfTest(sh, rule, sh.get(r, c), r, c);
        if (!res) continue;
        if (!out) out = {};
        for (const k of ["bg", "fg", "b", "i", "u", "sk", "bar"]) if (res[k] && out[k] === undefined) out[k] = res[k];
      }
      return out;
    }
    /* ------------------------------------------------ validation */
    function dvAt(sh, r, c) { if (!sh || !sh.dv.length) return null; for (const rule of sh.dv) if (inRanges(rule.ranges, r, c)) return rule; return null; }
    const dvText = (v) => (typeof v === "number" ? fmtGeneral(v) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : v === null || v === undefined ? "" : String(v));
    /** A list rule's items, from the rule or read from its range; kept until the next change to the workbook. */
    function dvItems(sh, rule) {
      if (rule.t !== "list") return { list: [], set: new Map() };
      if (rule._it && (!rule.f || rule._it.seq === S.cfSeq)) return rule._it;
      let list = [];
      if (rule.items) list = rule.items;
      else {
        const seen = new Set();
        try {
          const R = rule.ranges[0];
          const x = evaluate(parseFormula(rule.f), { book, sheet: sh, now: Date.now(), arrays: true, r: R.r0, c: R.c0 });
          const add = (v) => { if (list.length >= 1000) return false; if (v === null || v === undefined || v === "" || isErr(v)) return true; const t = dvText(v).trim(); if (t && !seen.has(t)) { seen.add(t); list.push(t); } return true; };
          if (x && x.rng) rangeEach(x, add); else add(x);
        } catch { list = []; }
      }
      const set = new Map();
      for (const t of list) if (!set.has(t.toLowerCase())) set.set(t.toLowerCase(), t);
      rule._it = { seq: S.cfSeq, list, set };
      return rule._it;
    }
    function dvCmp(rule, x) {
      const { a, b } = rule;
      switch (rule.op) {
        case "between": return x >= Math.min(a, b) && x <= Math.max(a, b);
        case "notBetween": return x < Math.min(a, b) || x > Math.max(a, b);
        case "eq": return x === a;
        case "ne": return x !== a;
        case "gt": return x > a;
        case "lt": return x < a;
        case "ge": return x >= a;
        default: return x <= a;
      }
    }
    /** Whether a value passes a rule. For a custom formula, `fresh` says the value is not in the cell yet: it is put there for the test. */
    function dvOk(sh, rule, v, r, c, fresh) {
      if (v === null || v === undefined || v === "") return true;
      if (isErr(v)) return rule.t === "formula" ? false : false;
      switch (rule.t) {
        case "list": return dvItems(sh, rule).set.has(dvText(v).trim().toLowerCase());
        case "num": return typeof v === "number" && dvCmp(rule, v);
        case "int": return typeof v === "number" && Number.isInteger(v) && dvCmp(rule, v);
        case "date": return typeof v === "number" && dvCmp(rule, v);
        case "len": return dvCmp(rule, dvText(v).length);
        case "formula": {
          if (!fresh) return cfFormula(sh, rule, r, c);
          const old = sh.get(r, c);
          let ok = false;
          try {
            sh.put(r, c, v);
            const R = rule.ranges[0];
            let x = evaluate(parseFormula(shiftFormula(rule.f, r - R.r0, c - R.c0)), { book, sheet: sh, now: Date.now(), arrays: false, r, c });
            if (x && x.rng) x = scalar(x);
            ok = x === true || (typeof x === "number" && x !== 0) || (typeof x === "string" && x.toUpperCase() === "TRUE");
          } catch { ok = false; }
          finally { sh.put(r, c, old); }
          return ok;
        }
        default: return true;
      }
    }
    const dvNum = (rule, x) => (rule.t === "date" ? fmtValue(x, "date:dmon") : fmtGeneral(x));
    /** What a rule takes, in words: "a whole number between 1 and 10". */
    function dvDescribe(sh, rule) {
      if (rule.t === "list") { const it = dvItems(sh, rule).list; return it.length ? `one of: ${it.slice(0, 6).join(", ")}${it.length > 6 ? ", …" : ""}` : "an item of the list"; }
      if (rule.t === "formula") return `values for which ${rule.f} is TRUE`;
      const what = { num: "a number", int: "a whole number", date: "a date", len: "text with a length" }[rule.t];
      const A = dvNum(rule, rule.a), B = rule.b !== undefined ? dvNum(rule, rule.b) : "";
      const w = { between: `between ${A} and ${B}`, notBetween: `not between ${A} and ${B}`, eq: `equal to ${A}`, ne: `other than ${A}`, gt: rule.t === "date" ? `after ${A}` : `greater than ${A}`, lt: rule.t === "date" ? `before ${A}` : `less than ${A}`, ge: rule.t === "date" ? `on or after ${A}` : `of at least ${A}`, le: rule.t === "date" ? `on or before ${A}` : `of at most ${A}` }[rule.op];
      return `${what} ${w}`;
    }
    /** The active cell holds a dropdown list. */
    function dvListAt(r = S.ar, c = S.ac) { const rule = dvAt(S.cur, r, c); return rule && rule.t === "list" && rule.drop ? rule : null; }
    /** Where the dropdown arrow of the active cell sits, in canvas pixels, or null. */
    function dvBtnRect() {
      if (!S.cur || S.editing || !dvListAt()) return null;
      const b = cellRect(S.ar, S.ac);
      if (b.w < 24 || b.h < 10) return null;
      const bw = TOUCH ? 24 : 18;
      return { x: b.x + b.w - bw - 1, y: b.y + 1, w: bw, h: b.h - 2 };
    }
    function drawDvBtn() {
      const b = dvBtnRect();
      if (!b || b.x < RW || b.y < HH) return;
      g.fillStyle = C.cell; g.fillRect(b.x, b.y, b.w, b.h);
      g.fillStyle = C.text2;
      const mx = b.x + b.w / 2, my = b.y + b.h / 2;
      g.beginPath(); g.moveTo(mx - 4, my - 2); g.lineTo(mx + 4, my - 2); g.lineTo(mx, my + 3); g.closePath(); g.fill();
    }
    function onDvBtn(hh) { const b = dvBtnRect(); return !!b && hh.kind === "cell" && hh.r === S.ar && hh.c === S.ac && hh.x >= b.x - 2 && hh.x <= b.x + b.w + 1 && hh.y >= b.y && hh.y <= b.y + b.h; }
    /** Open the active cell's list; choosing an item puts it in the cell. */
    function openDvList() {
      const sh = S.cur, rule = dvListAt();
      if (!rule) return false;
      if (S.editing) commitEdit(0, 0);
      const r = S.ar, c = S.ac;
      const items = dvItems(sh, rule).list;
      if (!items.length) { toast("This list has no items: its range is empty.", "warn"); return true; }
      const cur = dvText(sh.get(r, c)).trim().toLowerCase();
      const b = cellRect(r, c), sr = ui.scroll.getBoundingClientRect();
      openMenu(items.map((t) => ({ label: t, checked: t.toLowerCase() === cur, run: () => { editCells(sh, [{ r, c, a: inputToCell(sh, r, c, t) }], "Choose from list", { selBefore: [r, c, r, c] }); refreshCellUi(); redraw(); focusGrid(); } })), { x: sr.left + b.x, y: sr.top + b.y + b.h + 2 });
      if (menuEl) { menuEl.classList.add("ed-sheet-dvmenu"); menuEl.setAttribute("aria-label", `Choose a value for ${a1(r, c)}`); const on = menuEl.querySelector('[aria-checked="true"]'); if (on) on.focus({ preventScroll: true }); }
      return true;
    }
    /** Check an entry against the validation rules of every cell it goes to. Returns false, with the editor left open, when a strict
     *  rule refuses it; a warning rule lets it in and says so. A list entry takes the list's spelling. */
    function dvGate(E, text) {
      const sh = E.sh;
      if (!sh.dv.length) return { ok: true, text };
      const s = E.all ? targetRange() : { r0: E.r, c0: E.c, r1: E.r, c1: E.c };
      let warn = null, n = 0;
      for (let r = s.r0; r <= s.r1 && n < 20000; r++) for (let c = s.c0; c <= s.c1 && n < 20000; c++, n++) {
        const rule = dvAt(sh, r, c);
        if (!rule) continue;
        const a = inputToCell(sh, r, c, text);
        if (a.f) continue; // a formula's result is not known until it runs
        if (dvOk(sh, rule, a.v, r, c, true)) { if (rule.t === "list" && !E.all) { const it = dvItems(sh, rule).set.get(dvText(a.v).trim().toLowerCase()); if (it && typeof a.v === "string") text = it; } continue; }
        if (rule.strict) {
          toast(`${a1(r, c)} only takes ${dvDescribe(sh, rule)}.`, "warn");
          return { ok: false };
        }
        if (!warn) warn = `${a1(r, c)} should hold ${dvDescribe(sh, rule)}; it is kept and marked.`;
      }
      if (warn) toast(warn, "warn");
      return { ok: true, text };
    }
    /* ------------------------------------------------ charts */
    const chartEls = new Map();
    let chDrag = null;
    function chartPal() {
      const lum = (() => { const m = /^#?([0-9a-f]{6})$/i.exec(C.cell); if (!m) return 1; const n = parseInt(m[1], 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255; })();
      return { text: C.text, text2: C.text2, grid: C.grid, axis: C.gridStrong, surface: C.cell, series: lum < 0.5 ? SERIES_DARK : SERIES_LIGHT, font: FONT, dark: lum < 0.5 };
    }
    const rowShown = (r) => !S.cur.view || rowToDisp(r) >= 0;
    function chartDescribe(ch, d) {
      const kind = { col: "Column", bar: "Bar", line: "Line", area: "Area", pie: "Pie", scatter: "Scatter" }[ch.t];
      return `${kind} chart${ch.title ? `: ${ch.title}` : ""}. ${d.series.length ? `${ch.t === "pie" ? d.series[0].name : d.series.map((x) => x.name).join(", ")}${d.cats.length && d.catLine ? `, by ${d.cats.length} categories` : ""}` : "No numbers"}. Data ${rangesText([ch.src])}.`;
    }
    function setCharts(sh, next, label) {
      const before = sh.charts;
      const put = (list) => { sh.charts = list; markDirty(sh, "meta"); if (sh === S.cur) redraw(); };
      put(next);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(next) });
      afterChange();
    }
    const chartById = (id) => (S.cur ? S.cur.charts.find((x) => x.id === id) || null : null);
    function updateChart(id, patch, label) {
      const sh = S.cur, ch = chartById(id);
      if (!ch) return;
      const next = chartClean({ ...ch, ...patch, id });
      if (next) setCharts(sh, sh.charts.map((x) => (x.id === id ? next : x)), label);
    }
    function deleteChart(id) {
      const sh = S.cur;
      if (!chartById(id)) return;
      if (S.chartSel === id) S.chartSel = null;
      setCharts(sh, sh.charts.filter((x) => x.id !== id), "Delete chart");
      focusGrid();
    }
    function selectChart(id, focus) {
      S.chartSel = id;
      if (!focus) { redraw(); return; }
      // drawn now, and focused after a closing dialog has handed focus back to the grid
      draw();
      const go = () => { const el = chartEls.get(id); if (el && S.chartSel === id) el.focus({ preventScroll: true }); };
      go();
      setTimeout(go, 0);
    }
    /** Grid space (unscrolled, under the headers) of a chart's anchor, and back. */
    const colLeft = (c) => (c <= gridCols ? cx[c] : cx[gridCols] + (c - gridCols) * DW);
    function anchorXY(at) {
      let i = rowToDisp(at.r);
      if (i < 0) i = nearestShown(at.r, 1);
      return { x: colLeft(at.c) + at.dx, y: rowTop(Math.max(0, i)) + at.dy };
    }
    function xyAnchor(x, y) {
      x = Math.max(0, x); y = Math.max(0, y);
      const c = x >= cx[gridCols] ? gridCols - 1 : colAt(x), i = clamp(rowAtY(y), 0, Math.max(0, dispCount() - 1));
      return { r: dispToRow(i), c, dx: Math.round(clamp(x - cx[c], 0, 4000)), dy: Math.round(clamp(y - rowTop(i), 0, 4000)) };
    }
    function chartEl(ch) {
      let el = chartEls.get(ch.id);
      if (el) return el;
      el = h("div", { class: "ed-sheet-chart", tabindex: "0", role: "img", dataset: { id: ch.id } }, h("div", { class: "ed-sheet-chart-svg" }), h("span", { class: "ed-sheet-chart-rs", "aria-hidden": "true" }));
      const id = ch.id;
      el.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        e.preventDefault(); e.stopPropagation();
        if (S.editing) commitEdit(0, 0);
        closeMenu();
        const c = chartById(id);
        if (!c) return;
        const rs = e.target.closest(".ed-sheet-chart-rs");
        const p = anchorXY(c.at);
        chDrag = { id, mode: rs ? "size" : "move", x0: e.clientX, y0: e.clientY, x: p.x, y: p.y, w: c.w, h: c.h, moved: false, pid: e.pointerId, t: performance.now() };
        S.chartSel = id;
        el.focus({ preventScroll: true });
        try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        redraw();
      });
      el.addEventListener("pointermove", (e) => {
        if (!chDrag || chDrag.id !== id || e.pointerId !== chDrag.pid) return;
        const dx = e.clientX - chDrag.x0, dy = e.clientY - chDrag.y0;
        if (!chDrag.moved && Math.hypot(dx, dy) < 4) return;
        chDrag.moved = true;
        const v = view();
        if (chDrag.mode === "move") { chDrag.nx = Math.max(0, chDrag.x + dx); chDrag.ny = Math.max(0, chDrag.y + dy); el.style.transform = `translate(${chDrag.nx - v.sl}px, ${chDrag.ny - v.st}px)`; }
        else { chDrag.nw = clamp(chDrag.w + dx, 120, 3000); chDrag.nh = clamp(chDrag.h + dy, 90, 3000); el.style.width = `${chDrag.nw}px`; el.style.height = `${chDrag.nh}px`; }
      });
      const end = (e) => {
        if (!chDrag || chDrag.id !== id || e.pointerId !== chDrag.pid) return;
        const d = chDrag;
        chDrag = null;
        if (e.type === "pointercancel" || !d.moved) { redraw(); if (!d.moved && e.type === "pointerup" && e.pointerType !== "mouse" && performance.now() - d.t > 550) openMenu(chartItems(id), { x: e.clientX, y: e.clientY }); return; }
        if (d.mode === "move") updateChart(id, { at: xyAnchor(d.nx, d.ny) }, "Move chart");
        else updateChart(id, { w: d.nw, h: d.nh }, "Resize chart");
      };
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
      el.addEventListener("dblclick", (e) => { e.preventDefault(); openChartDialog(id); });
      el.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); selectChart(id); openMenu(chartItems(id), { x: e.clientX, y: e.clientY }); });
      el.addEventListener("wheel", (e) => { e.preventDefault(); ui.scroll.scrollLeft += e.deltaX; ui.scroll.scrollTop += e.deltaY; }, { passive: false });
      el.addEventListener("focus", () => { if (S.chartSel !== id) { S.chartSel = id; redraw(); } });
      el.addEventListener("keydown", (e) => {
        const c = chartById(id);
        if (!c) return;
        const k = e.key, stop = () => { e.preventDefault(); e.stopPropagation(); };
        if (k === "Delete" || k === "Backspace") { stop(); deleteChart(id); }
        else if (k === "Enter" || k === " ") { stop(); openChartDialog(id); }
        else if (k === "Escape") { stop(); S.chartSel = null; redraw(); focusGrid(); }
        else if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) { stop(); const b = el.getBoundingClientRect(); openMenu(chartItems(id), { x: b.left + 12, y: b.top + 12 }); }
        else if (k.startsWith("Arrow")) {
          stop();
          const step = e.shiftKey ? 1 : 10, p = anchorXY(c.at);
          const dx = k === "ArrowLeft" ? -step : k === "ArrowRight" ? step : 0, dy = k === "ArrowUp" ? -step : k === "ArrowDown" ? step : 0;
          if (e.altKey) updateChart(id, { w: c.w + dx, h: c.h + dy }, "Resize chart");
          else updateChart(id, { at: xyAnchor(p.x + dx, p.y + dy) }, "Move chart");
        }
      });
      chartEls.set(ch.id, el);
      ui.charts.append(el);
      return el;
    }
    /** Lay the current sheet's charts over the grid, drawing each again when its data, size or the colours change. */
    function placeCharts(v) {
      const sh = S.cur;
      const list = sh ? sh.charts : [];
      if (!list.length && !chartEls.size) return;
      ui.charts.style.left = `${RW}px`; ui.charts.style.top = `${HH}px`;
      ui.charts.style.width = `${Math.max(0, v.W - RW)}px`; ui.charts.style.height = `${Math.max(0, v.H - HH)}px`;
      const seen = new Set();
      const pal = chartPal(), pk = `${pal.dark}|${pal.text}|${pal.surface}|${FONT}`;
      for (const ch of list) {
        const el = chartEl(ch);
        seen.add(ch.id);
        el.classList.toggle("is-sel", S.chartSel === ch.id);
        if (chDrag && chDrag.id === ch.id && chDrag.moved) continue;
        const p = anchorXY(ch.at);
        // with frozen panes: a chart anchored in them stays put on that axis; one below or right of them scrolls under them
        syncFz();
        const fzY = ZR ? rowTop(ZR) : 0, fzX = ZC ? cx[ZC] : 0;
        const ai = rowToDisp(ch.at.r);
        const fixY = ZR > 0 && ai >= 0 && ai < ZR, fixX = ZC > 0 && ch.at.c < ZC;
        const x = Math.round(p.x - (fixX ? 0 : v.sl)), y = Math.round(p.y - (fixY ? 0 : v.st));
        el.style.transform = `translate(${x}px, ${y}px)`;
        const ct = !fixY && fzY ? Math.max(0, Math.round(fzY - y)) : 0, cl = !fixX && fzX ? Math.max(0, Math.round(fzX - x)) : 0;
        const clip = ct || cl ? `inset(${Math.min(ct, ch.h)}px 0 0 ${Math.min(cl, ch.w)}px)` : "";
        if (el.style.clipPath !== clip) el.style.clipPath = clip;
        el.style.visibility = ct >= ch.h || cl >= ch.w ? "hidden" : "";
        el.style.width = `${ch.w}px`; el.style.height = `${ch.h}px`;
        const k = `${S.cfSeq}|${pk}|${ch.t}|${ch.w}|${ch.h}|${ch.title}|${ch.legend}|${ch.rows}|${ch.src.r0},${ch.src.c0},${ch.src.r1},${ch.src.c1}|${sh.view ? sh.view.length : -1}`;
        if (el._k !== k) {
          el._k = k;
          const d = chartData(sh, ch, rowShown);
          el.firstChild.innerHTML = chartSvg(ch, d, ch.w, ch.h, pal);
          el.setAttribute("aria-label", `${chartDescribe(ch, d)} Enter to edit, Delete to remove, arrow keys to move.`);
        }
      }
      for (const [id, el] of chartEls) if (!seen.has(id)) { el.remove(); chartEls.delete(id); }
    }
    function chartItems(id) {
      return [
        { label: "Edit chart…", run: () => openChartDialog(id) },
        { label: "Save as PNG image", run: () => saveChartImage(id, "png") },
        { label: "Save as SVG image", run: () => saveChartImage(id, "svg") },
        { sep: true },
        { label: "Delete chart", run: () => deleteChart(id) },
      ];
    }
    /** A chart as an image file: SVG as drawn, or PNG at twice the size (light colours either way, for documents). */
    async function chartBlob(id, kind) {
      const ch = chartById(id);
      if (!ch) return null;
      return chartPng(S.cur, ch, kind);
    }
    /** A chart of any sheet as a PNG (twice its size) or SVG, in the light palette. */
    async function chartPng(sh, ch, kind) {
      const P = { text: "#191919", text2: "#666666", grid: "#e6e6e6", axis: "#b3b3b3", surface: "#ffffff", series: SERIES_LIGHT, font: FONT };
      const inView = sh.view ? new Set(sh.view) : null;
      const svg = chartSvg(ch, chartData(sh, ch, (r) => !inView || r >= sh.vBase || inView.has(r)), ch.w, ch.h, P);
      if (kind === "svg") return new Blob([svg], { type: "image/svg+xml" });
      const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      try {
        const img = new Image();
        await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("The chart could not be drawn as an image.")); img.src = url; });
        const cv = document.createElement("canvas");
        cv.width = ch.w * 2; cv.height = ch.h * 2;
        const g2 = cv.getContext("2d");
        g2.scale(2, 2); g2.drawImage(img, 0, 0);
        return await new Promise((ok) => cv.toBlob(ok, "image/png"));
      } finally { URL.revokeObjectURL(url); }
    }
    async function saveChartImage(id, kind) {
      const ch = chartById(id);
      try {
        const b = await chartBlob(id, kind);
        if (b) download(b, `${(ch.title || "chart").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "chart"}.${kind}`, b.type);
      } catch (e) { toast(String((e && e.message) || e), "err"); }
    }
    /** The block of filled cells around a cell (as Ctrl+A picks in Excel), capped. */
    function currentRegion(r, c) {
      const sh = S.cur;
      const filled = (rr, cc) => { const v = sh.get(rr, cc); return v !== null && v !== ""; };
      let r0 = r, r1 = r, c0 = c, c1 = c, grew = true, n = 0;
      while (grew && n++ < 200) {
        grew = false;
        const rowAny = (rr) => { for (let cc = Math.max(0, c0 - 1); cc <= c1 + 1; cc++) if (filled(rr, cc)) return true; return false; };
        const colAny = (cc) => { for (let rr = Math.max(0, r0 - 1); rr <= Math.min(r1 + 1, r0 + 20000); rr++) if (filled(rr, cc)) return true; return false; };
        if (r0 > 0 && rowAny(r0 - 1)) { r0--; grew = true; }
        while (r1 < MAXR - 1 && r1 - r0 < 20000 && rowAny(r1 + 1)) { r1++; grew = true; }
        if (c0 > 0 && colAny(c0 - 1)) { c0--; grew = true; }
        if (c1 < MAXC - 1 && c1 - c0 < 200 && colAny(c1 + 1)) { c1++; grew = true; }
      }
      return { r0, c0, r1, c1 };
    }
    const CHART_KINDS = [["col", "Column"], ["bar", "Bar"], ["line", "Line"], ["area", "Area"], ["pie", "Pie"], ["scatter", "Scatter (x, y)"]];
    /** What a new chart reads from the block `g`: a column of labels and the number columns beside it that share one number
     *  format (the run holding column `at`, else the first). Units, prices and percentages on one axis cannot be read. */
    function chartRange(sh, g, at) {
      const kind = (c) => {
        let n = 0, other = 0, fmt = "";
        for (let r = g.r0 + 1; r <= Math.min(g.r1, g.r0 + 50); r++) {
          const v = sh.get(r, c), f = (sh.styleAt(r, c) || {}).fmt || "";
          if (typeof v === "number" && !isDateFmt(f)) { n++; fmt = f; } else if (v !== null && v !== undefined && v !== "") other++;
        }
        return n > other ? `n${fmt}` : "";
      };
      const kinds = [];
      for (let c = g.c0; c <= g.c1; c++) kinds.push(kind(c));
      const runs = [];
      kinds.forEach((k, i) => { if (!k) return; const last = runs[runs.length - 1]; if (last && last.b === i - 1 && kinds[i - 1] === k) last.b = i; else runs.push({ a: i, b: i }); });
      const labelled = runs.filter((x) => x.a > 0 && !kinds[x.a - 1]), from = labelled.length ? labelled : runs;
      const run = from.find((x) => at - g.c0 >= (labelled.length ? x.a - 1 : x.a) && at - g.c0 <= x.b) || from[0];
      return run ? { r0: g.r0, c0: g.c0 + run.a - (labelled.length ? 1 : 0), r1: g.r1, c1: g.c0 + run.b } : g;
    }
    function openChartDialog(id) {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const old = id ? chartById(id) : null;
      if (id && !old) return;
      if (!old && sh.charts.length >= CHART_MAX) { toast(`A sheet holds at most ${CHART_MAX} charts.`, "warn"); return; }
      const sel = selRange();
      const u = sh.used();
      let src0 = old ? old.src : isSingleSel(sel) ? chartRange(sh, currentRegion(S.ar, S.ac), S.ac) : { r0: sel.r0, c0: sel.c0, r1: Math.min(sel.r1, Math.max(sel.r0, u.rows - 1)), c1: Math.min(sel.c1, Math.max(sel.c0, u.cols - 1)) };
      const range = h("input", { type: "text", class: "ed-sheet-input", value: rangesText([src0]), "aria-label": "Data range", spellcheck: "false" });
      const kind = h("select", { class: "ed-sheet-input", "aria-label": "Chart type" }, CHART_KINDS.map(([v, t]) => h("option", { value: v, text: t })));
      kind.value = old ? old.t : "col";
      const title = h("input", { type: "text", class: "ed-sheet-input", value: old ? old.title : "", "aria-label": "Title", placeholder: "No title", maxlength: 200 });
      const rows = h("input", { type: "checkbox", checked: old ? old.rows : false });
      const legend = h("input", { type: "checkbox", checked: old ? old.legend : true });
      const prev = h("div", { class: "ed-sheet-chartprev", "aria-hidden": "true" });
      const err = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      const build = () => {
        const g0 = parseRangesText(range.value);
        if (!g0 || g0.length !== 1) return null;
        return chartClean({ ...(old || {}), t: kind.value, src: g0[0], title: title.value.trim(), rows: rows.checked, legend: legend.checked, at: old ? old.at : { r: g0[0].r0, c: Math.min(MAXC - 1, g0[0].c1 + 2), dx: 0, dy: 0 }, w: old ? old.w : 480, h: old ? old.h : 300 });
      };
      const sync = () => {
        err.textContent = "";
        const c = build();
        if (!c) { prev.innerHTML = ""; return; }
        const pw = Math.max(240, Math.min(420, (ctl ? ctl.body.clientWidth : 420) - 4)), ph = Math.round(pw * 0.58);
        prev.innerHTML = chartSvg(c, chartData(sh, c, rowShown), pw, ph, chartPal());
      };
      for (const el of [range, title]) el.addEventListener("input", sync);
      for (const el of [kind, rows, legend]) el.addEventListener("change", sync);
      const actions = [];
      if (old) actions.push({ label: "Delete chart", kind: "danger", onClick: (cl) => { cl.close(); deleteChart(old.id); } });
      actions.push({ label: "Cancel", onClick: (cl) => cl.close() }, { label: old ? "Save" : "Insert", kind: "primary", onClick: (cl) => {
        const c = build();
        if (!c) { err.textContent = "Type one range on this sheet, like A1:C20."; range.focus(); return; }
        const d = chartData(sh, c, rowShown);
        if (!d.series.some((x) => x.vals.some((v) => typeof v === "number"))) { err.textContent = "That range has no numbers to chart."; range.focus(); return; }
        cl.close();
        if (old) { setCharts(sh, sh.charts.map((x) => (x.id === old.id ? c : x)), "Edit chart"); selectChart(c.id, true); return; }
        // a new chart: beside the data, in view; on a narrow screen under it
        const v = view();
        if (v.W < 700) c.at = xyAnchor(Math.max(0, v.sl + 8), rowTop(Math.max(0, rowToDisp(c.src.r1) + 2)));
        c.w = Math.min(c.w, Math.max(240, v.W - RW - 16)); c.h = Math.min(c.h, Math.max(180, Math.round(c.w * 0.62)));
        setCharts(sh, [...sh.charts, c], "Insert chart");
        const p = anchorXY(c.at);
        if (p.x + c.w > v.sl + v.W - RW || p.x < v.sl) ui.scroll.scrollLeft = Math.max(0, p.x - 16);
        if (p.y + c.h > v.st + v.H - HH || p.y < v.st) ui.scroll.scrollTop = Math.max(0, p.y - 16);
        selectChart(c.id, true);
        if (d.cut) toast("The chart shows the first 8 series and 2,000 points of the range.", "info");
      } });
      const field = (label, el) => h("label", { class: "ed-sheet-field" }, h("span", { text: label }), el);
      const ctl = dialog({
        title: old ? "Edit chart" : "Insert chart", cls: "ed-sheet-dlg--wide",
        body: h("div", { class: "ed-sheet-chartform" }, h("div", { class: "ed-sheet-form" }, field("Data range", range), field("Chart type", kind), field("Title", title),
          h("label", { class: "ed-sheet-check" }, rows, "Series in rows"), h("label", { class: "ed-sheet-check" }, legend, "Show the legend"), err), prev),
        actions, focusBtn: old ? "Save" : "Insert",
      });
      sync();
    }
    /* ------------------------------------------------ notes */
    /** What a screen reader hears for the active cell: its address, value, note and list. */
    function liveText(sh, st) {
      const note = sh.notes.size ? sh.notes.get(key(S.ar, S.ac)) : null;
      let extra = "";
      if (sh.dv.length) {
        const rule = dvAt(sh, S.ar, S.ac), v = sh.get(S.ar, S.ac);
        if (rule && v !== null && v !== "" && !dvOk(sh, rule, v, S.ar, S.ac, false)) extra += `. Not valid: should be ${dvDescribe(sh, rule)}`;
      }
      if (sh.filter && S.ar === 0 && S.ac < Math.max(1, sh.used().cols)) {
        const on = (sh.filter.cols.has(S.ac) && sh.filter.cols.get(S.ac).size > 0) || !!(sh.filter.conds && sh.filter.conds.has(S.ac));
        extra += `. ${on ? "Filtered" : "Filter"}: Alt+Down for options`;
      }
      return `${a1(S.ar, S.ac)}: ${fmtValue(sh.get(S.ar, S.ac), st && st.fmt) || "empty"}${note ? `. Note: ${note.slice(0, 300)}` : ""}${sh.dv.length && dvListAt() ? ". Has a list: Alt+Down to choose" : ""}${extra}`;
    }
    function setNote(sh, r, c, text) {
      const k = key(r, c), before = sh.notes.has(k) ? sh.notes.get(k) : null, after = text ? cleanNote(text) : null;
      if (before === after) return false;
      if (after && !before && sh.notes.size >= NOTE_MAX) { toast(`A sheet holds at most ${NOTE_MAX.toLocaleString("en-US")} notes.`, "warn"); return false; }
      const put = (t) => { if (t) sh.notes.set(k, t); else sh.notes.delete(k); sh._used = null; markDirty(sh, "meta"); if (sh === S.cur) { refreshCellUi(); redraw(); } };
      put(after);
      pushHist({ label: !after ? "Delete note" : before ? "Edit note" : "Add note", size: 1, sheetId: sh.id, sel: [r, c, r, c], undo: () => put(before), redo: () => put(after) });
      afterChange();
      return true;
    }
    function openNoteDialog(r = S.ar, c = S.ac) {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      S.noteHover = null;
      const old = sh.notes.get(key(r, c)) || "";
      const ta = h("textarea", { class: "ed-sheet-input ed-sheet-notetext", rows: 6, maxlength: NOTE_CHARS, "aria-label": `Note on ${a1(r, c)}`, spellcheck: "true" });
      ta.value = old;
      const save = (cl) => { cl.close(); setNote(sh, r, c, ta.value); };
      const actions = [];
      if (old) actions.push({ label: "Delete note", kind: "danger", onClick: (cl) => { cl.close(); setNote(sh, r, c, null); } });
      actions.push({ label: "Cancel", onClick: (cl) => cl.close() }, { label: "Save", kind: "primary", onClick: save });
      const ctl = dialog({
        title: old ? `Note on ${a1(r, c)}` : `New note on ${a1(r, c)}`, cls: "ed-sheet-dlg--sm",
        body: h("div", { class: "ed-sheet-form" }, ta, h("p", { class: "ed-sheet-dlg-text", text: `${MOD}Enter saves. Kept in XLSX and ODS files, not in CSV.` })),
        actions,
      });
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(ctl); } });
    }
    /** The note of the cell under the pointer, else of the active cell, in a small card beside the cell. */
    function placeNotePop() {
      const sh = S.cur, pop = ui.notePop;
      let t = null, r = 0, c = 0;
      if (sh && sh.notes.size && !S.editing && !dialogOpen()) {
        const hv = S.noteHover && sh.notes.has(key(S.noteHover.r, S.noteHover.c)) ? S.noteHover : null;
        if (hv) { r = hv.r; c = hv.c; } else { r = S.ar; c = S.ac; }
        t = sh.notes.get(key(r, c)) || null;
      }
      if (t && (rowToDisp(r) < 0 || colHidden(c))) t = null;
      if (!t) { if (!pop.hidden) pop.hidden = true; return; }
      const b = cellRect(r, c);
      if (b.x + b.w <= RW || b.y + b.h <= HH || b.x >= cw || b.y >= ch) { pop.hidden = true; return; }
      if (pop.textContent !== t) pop.textContent = t;
      pop.dataset.cell = a1(r, c);
      pop.hidden = false;
      const sr = ui.scroll.getBoundingClientRect(), rr = root.getBoundingClientRect();
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      let x = sr.left - rr.left + b.x + b.w + 6, y = sr.top - rr.top + b.y;
      if (x + pw > rr.width - 8) x = sr.left - rr.left + b.x - pw - 6;
      if (x < 8) { x = clamp(sr.left - rr.left + b.x, 8, Math.max(8, rr.width - pw - 8)); y = sr.top - rr.top + b.y + b.h + 4; }
      if (y + ph > rr.height - 8) y = Math.max(8, rr.height - ph - 8);
      pop.style.left = `${Math.round(x)}px`; pop.style.top = `${Math.round(y)}px`;
    }
    /** The selection is one cell, or exactly the one merged cell the active cell sits in. */
    function isSingleSel(s) {
      if (s.r0 === s.r1 && s.c0 === s.c1) return true;
      const m = S.cur && S.cur.merges.length ? S.cur.mergeAt(S.ar, S.ac) : null;
      return !!m && m.r0 === s.r0 && m.r1 === s.r1 && m.c0 === s.c0 && m.c1 === s.c1;
    }
    /** One border line along a grid line at `at` (a pixel row when `horiz`, else a column), from a0 to a1. Each line is centred on
     *  the grid line, so the two cells that share an edge draw the same pixels. Dashes are phased on the canvas, so they line up. */
    // How each line is drawn: [width in px, dash pattern]. A solid line has no pattern; double is two thin lines with the paper between.
    const LINE_DRAW = [null, [1, []], [2, []], [3, []], [1, [4, 2]], [1, [1, 1]], [3, []], [1, [5, 2, 1, 2]], [1, [5, 2, 1, 2, 1, 2]], [2, [5, 3]], [2, [5, 2, 1, 2]], [2, [8, 2, 2, 2]], [2, [5, 2, 1, 2, 1, 2]], [1, [1, 3]]];
    function borderLine(horiz, at, a0, a1, n, ink, paper) {
      g.fillStyle = ink;
      const seg = (p0, p1, q, thick) => { if (p1 > p0) { if (horiz) g.fillRect(p0, q, p1 - p0, thick); else g.fillRect(q, p0, thick, p1 - p0); } };
      const [w, dash] = LINE_DRAW[n] || LINE_DRAW[1];
      if (n === 6) {
        seg(a0, a1, at - 1, 1); seg(a0, a1, at + 1, 1);
        g.fillStyle = paper; seg(a0, a1, at, 1); g.fillStyle = ink;
      } else if (!dash.length) seg(a0, a1, n === 3 ? at - 1 : at, w);
      else {
        g.save();
        g.strokeStyle = ink; g.lineWidth = w;
        g.setLineDash(dash);
        g.lineDashOffset = a0;
        g.beginPath();
        const q = at + w / 2;
        if (horiz) { g.moveTo(a0, q); g.lineTo(a1, q); } else { g.moveTo(q, a0); g.lineTo(q, a1); }
        g.stroke();
        g.restore();
      }
    }
    /** One cell's border lines (a bd string: sides and their lines), drawn on the lines shared with its neighbours. */
    function drawBorders(sides, st, x, y, w, h, firstRow, firstCol, bk) {
      const base = inkOf(st), paper = st && st.bg ? st.bg : C.cell;
      const inkFor = (ch) => bkColor(bk, ch) || base;
      g.fillStyle = base;
      const sx = firstCol ? x : x - 1, ty = firstRow ? y : y - 1;
      let n;
      if ((n = bdLine(sides, "t"))) borderLine(true, ty, sx, x + w, n, inkFor("t"), paper);
      if ((n = bdLine(sides, "b"))) borderLine(true, y + h - 1, sx, x + w, n, inkFor("b"), paper);
      if ((n = bdLine(sides, "l"))) borderLine(false, sx, ty, y + h, n, inkFor("l"), paper);
      if ((n = bdLine(sides, "r"))) borderLine(false, x + w - 1, ty, y + h, n, inkFor("r"), paper);
      // diagonals: up runs from the bottom-left corner to the top-right, down from the top-left to the bottom-right, inside the cell
      const du = bdLine(sides, "u"), dd = bdLine(sides, "d");
      if (du || dd) {
        g.save();
        g.beginPath(); g.rect(x, y, w - 1, h - 1); g.clip();
        for (const [k, up] of [[du, true], [dd, false]]) {
          if (!k) continue;
          g.strokeStyle = inkFor(up ? "u" : "d");
          const [lw, dash] = LINE_DRAW[k] || LINE_DRAW[1];
          g.lineWidth = lw; g.setLineDash(dash);
          g.beginPath();
          if (up) { g.moveTo(x, y + h - 1); g.lineTo(x + w - 1, y); } else { g.moveTo(x, y); g.lineTo(x + w - 1, y + h - 1); }
          g.stroke();
        }
        g.restore();
      }
    }
    /** The text of one cell (or one merged cell) inside the box x, y, w, rh. */
    function paintCell(val, st, x, y, w, rh, o) {
      const wrap = !!(st && st.wr);
      let txt = val === undefined || val === null ? "" : fmtValue(val, st && st.fmt);
      const lim = wrap ? 2000 : 400;
      if (txt.length > lim) txt = txt.slice(0, lim);
      if (!wrap) { const nl = txt.indexOf("\n"); if (nl >= 0) txt = txt.slice(0, nl) + " …"; }
      const bold = st && st.b;
      let al = st && st.al;
      if (!al) al = typeof val === "number" ? "r" : typeof val === "boolean" || isErr(val) ? "c" : "l";
      const fbtn = o.fbtn || 0, avail = w - 8 - fbtn;
      const px = fontPx(st), va = st && st.va, lineH = Math.round(px * 1.3);
      const ink = isErr(val) && !(st && st.fg) ? C.danger : inkOf(st);
      const lines = (xx, tw, ty) => { // underline and strikethrough in the text's colour
        if (st && st.u) g.fillRect(Math.round(xx), Math.round(ty + px * 0.52), Math.max(1, Math.round(tw)), 1);
        if (st && st.sk) g.fillRect(Math.round(xx), Math.round(ty), Math.max(1, Math.round(tw)), 1);
      };
      if (wrap && txt) {
        const ls = wrapLines(txt, avail, st);
        const tws = ls.map((ln) => measure(ln, bold, st));
        const total = ls.length * lineH;
        const top = va === "t" ? y + 3 : va === "b" ? y + rh - 3 - total : y + Math.max(2, (rh - total) / 2);
        g.save(); g.beginPath(); g.rect(x + 1, y, w - 2, rh - 1); g.clip();
        g.font = fontOf(st); g.fillStyle = ink; g.textBaseline = "middle";
        ls.forEach((ln, k) => {
          const tx = al === "r" ? x + w - 4 - fbtn - tws[k] : al === "c" ? x + (w - fbtn - tws[k]) / 2 : x + 4;
          const ty = top + k * lineH + lineH / 2 + 0.5;
          g.fillText(ln, tx, ty); lines(tx, tws[k], ty);
        });
        g.restore();
        return;
      }
      const tw = txt ? measure(txt, bold, st) : 0;
      g.font = fontOf(st);
      g.fillStyle = ink;
      g.textBaseline = "middle";
      const ty = va === "t" ? y + 3 + px / 2 : va === "b" ? y + rh - 4 - px / 2 : y + rh / 2 + 0.5;
      // an accounting number: the symbol at the left edge, the figures at the right (a positive one leaves the width of a closing bracket, so it lines up with a negative)
      const ac = txt && tw <= avail && typeof val === "number" && !(st && st.al) ? fmtAcctParts(val, st && st.fmt) : null;
      if (ac && ac.l) {
        const rw = measure(ac.r, bold, st), pad = ac.r.endsWith(")") ? 0 : measure(")", bold, st);
        const lw = measure(ac.l, bold, st);
        g.fillText(ac.l, x + 4, ty); lines(x + 4, lw, ty);
        g.fillText(ac.r, x + w - 4 - fbtn - pad - rw, ty); lines(x + w - 4 - fbtn - pad - rw, rw, ty);
      } else if (tw <= avail) {
        const tx = al === "r" ? x + w - 4 - fbtn - tw : al === "c" ? x + (w - fbtn - tw) / 2 : x + 4;
        g.fillText(txt, tx, ty); lines(tx, tw, ty);
      } else if (typeof val === "number") {
        const hashes = "#".repeat(Math.max(1, Math.floor(avail / measure("#", bold, st))));
        g.font = fontOf(st);
        g.fillText(hashes, x + 4, ty);
      } else {
        // text runs on over empty cells to the right, like a spreadsheet; otherwise it is cut at the edge
        let room = avail;
        if (al === "l" && !fbtn && o.row) for (let k = o.c + 1; k <= o.c1 + 3 && room < tw; k++) { const nv = o.row[k]; if (nv !== undefined && nv !== null && nv !== "") break; if (o.fl && o.r === 0) break; if (o.mm && o.mm.has(key(o.r, k))) break; room += colW(k); }
        g.save(); g.beginPath(); g.rect(x + 1, y, room + 6, rh - 1); g.clip();
        const tx = al === "r" && room === avail ? x + w - 4 - fbtn - tw : x + 4;
        g.fillText(txt, tx, ty); lines(tx, tw, ty);
        g.restore();
      }
    }
    function drawRows(iA, iB, c0, c1, v, sel) {
      const sh = S.cur;
      const fl = sh.filter;
      const hasSt = sh.st.size > 0 || sh.hasRowCol(), hasMg = sh.merges.length > 0, hasCf = sh.cf.length > 0, hasDv = sh.dv.length > 0;
      const mm = hasMg ? sh.mmap() : null;
      const rng = !isSingleSel(sel);
      // grid lines first, so fills, text and borders sit on top of them
      const gx0 = colX(c0, v.sl), gw = colR(c1, v.sl) - gx0 + 2;
      for (let i = iA; i <= iB; i++) { g.fillStyle = C.grid; g.fillRect(gx0, rowY(i, v.st) + rowHt(i) - 1, gw, 1); }
      const yTop = rowY(iA, v.st), yBot = rowY(iB, v.st) + rowHt(iB);
      g.fillStyle = C.grid;
      for (let c = c0; c <= c1; c++) g.fillRect(colR(c, v.sl) - 1, yTop, 1, yBot - yTop);
      for (let i = iA; i <= iB; i++) {
        const r = dispToRow(i);
        const y = rowY(i, v.st), rh = rowHt(i);
        const row = sh.rows[r];
        if (hasSt || hasCf) for (let c = c0; c <= c1; c++) {
          const st = hasCf ? cellStyle(sh, r, c) : sh.styleAt(r, c);
          if (st && st.bg) paintFill(st, colX(c, v.sl), y, colW(c), rh);
          if (st && st._bar) { const w = colW(c) - 4; g.globalAlpha = 0.55; g.fillStyle = st._bar.color; g.fillRect(colX(c, v.sl) + 2, y + 3, Math.max(2, Math.round(w * st._bar.f)), rh - 7); g.globalAlpha = 1; }
        }
        if (rng && r >= sel.r0 && r <= sel.r1) {
          const xa = colX(Math.max(c0, sel.c0), v.sl), xb = colR(Math.min(c1, sel.c1), v.sl);
          if (xb > xa && sel.c1 >= c0 && sel.c0 <= c1) { g.fillStyle = C.accentSurf; g.fillRect(xa, y, xb - xa, rh); }
        }
        if (S.find && S.find.hits && S.find.hits.length) {
          const hs = S.find.keysFor(sh);
          if (hs.size) for (let c = c0; c <= c1; c++) if (hs.has(key(r, c))) { g.fillStyle = C.warnSurf; g.fillRect(colX(c, v.sl), y, colW(c), rh); }
        }
        if (!row && !(fl && r === 0)) continue;
        for (let c = c0; c <= c1; c++) {
          const val = row ? row[c] : undefined;
          const isFilterHead = fl && r === 0 && c < Math.max(1, sh.used().cols);
          if ((val === undefined || val === null || val === "") && !isFilterHead) continue;
          if (hasMg && mm.has(key(r, c))) continue; // a merged cell is painted whole, below
          const x = colX(c, v.sl), w = colW(c);
          paintCell(val, cellStyle(sh, r, c), x, y, w, rh, { fbtn: isFilterHead ? 18 : 0, row, r, c, c1, fl, mm });
          if (hasDv) { const rule = dvAt(sh, r, c); if (rule && !dvOk(sh, rule, val, r, c, false)) { g.fillStyle = C.danger; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.closePath(); g.fill(); } }
          if (isFilterHead) {
            const on = (sh.filter.cols.has(c) && sh.filter.cols.get(c).size > 0) || !!(sh.filter.conds && sh.filter.conds.has(c));
            const bx = x + w - 18, by = y + (rh - 16) / 2;
            g.fillStyle = on ? C.accent : C.head; g.fillRect(bx, by, 15, 16);
            g.strokeStyle = on ? C.accent : C.gridStrong; g.lineWidth = 1; g.strokeRect(bx + 0.5, by + 0.5, 14, 15);
            g.fillStyle = on ? C.cell : C.text2;
            g.beginPath(); g.moveTo(bx + 4, by + 6); g.lineTo(bx + 11, by + 6); g.lineTo(bx + 7.5, by + 10.5); g.closePath(); g.fill();
          }
        }
      }
      // borders
      if (hasSt) {
        for (let i = iA; i <= iB; i++) {
          const r = dispToRow(i), y = rowY(i, v.st), rh = rowHt(i);
          for (let c = c0; c <= c1; c++) {
            const k = key(r, c);
            const st = sh.styleAt(r, c);
            if (!st || !st.bd || (hasMg && mm.has(k))) continue;
            drawBorders(st.bd, st, colX(c, v.sl), y, colW(c), rh, r === 0, c === 0, st.bk);
          }
        }
      }
      // merged cells: one box over the grid lines, the top-left cell's value and look, and the edges' borders
      if (hasMg) {
        for (const m of sh.merges) {
          let a = m.r0, b = m.r1;
          if (sh.view) { const i0 = rowToDisp(m.r0), i1 = rowToDisp(m.r1); a = i0 >= 0 ? i0 : nearestShown(m.r0, 1); b = i1 >= 0 ? i1 : nearestShown(m.r1, -1); if (b < a) continue; }
          if (a > iB || b < iA || m.c0 > c1 || m.c1 < c0) continue;
          const x = colX(m.c0, v.sl), w = cx[m.c1 + 1] - cx[m.c0], y = rowY(a, v.st), h = rowY(b, v.st) + rowHt(b) - y;
          const st = cellStyle(sh, m.r0, m.c0);
          if (st && st.bg) paintFill(st, x, y, w, h); else { g.fillStyle = C.cell; g.fillRect(x, y, w, h); }
          if (!(st && st.bg)) { g.fillStyle = C.grid; g.fillRect(x, y + h - 1, w, 1); g.fillRect(x + w - 1, y, 1, h); }
          if (rng && m.r1 >= sel.r0 && m.r0 <= sel.r1 && m.c1 >= sel.c0 && m.c0 <= sel.c1) { g.fillStyle = C.accentSurf; g.fillRect(x, y, w, h); }
          const val = sh.get(m.r0, m.c0);
          if (val !== null && val !== "") paintCell(val, st, x, y, w, h, { fbtn: 0, row: null, r: m.r0, c: m.c0, c1, fl: null, mm: null });
          // the merge's edges: top and left from its top-left cell, right from its top-right, bottom from its bottom-left
          const eStyle = (r, c) => sh.styleAt(r, c);
          const er = eStyle(m.r0, m.c1), eb = eStyle(m.r1, m.c0);
          const sides = bdOf(bdLine(st && st.bd, "t"), bdLine(er && er.bd, "r"), bdLine(eb && eb.bd, "b"), bdLine(st && st.bd, "l"), bdLine(st && st.bd, "u"), bdLine(st && st.bd, "d"));
          if (sides) drawBorders(sides, st, x, y, w, h, m.r0 === 0, m.c0 === 0, bkOf(bkColor(st && st.bk, "t"), bkColor(er && er.bk, "r"), bkColor(eb && eb.bk, "b"), bkColor(st && st.bk, "l"), bkColor(st && st.bk, "u"), bkColor(st && st.bk, "d")));
        }
      }
    }
    /** A small triangle in the top-right corner of every cell with a note (of a merge: its top-left cell's note, at the merge's corner). */
    function drawNoteMarks(iA, iB, c0, c1, v) {
      const sh = S.cur;
      const mm = sh.merges.length ? sh.mmap() : null;
      g.fillStyle = C.accent;
      for (let i = iA; i <= iB; i++) {
        const r = dispToRow(i), y = rowY(i, v.st);
        for (let c = c0; c <= c1; c++) {
          if (!sh.notes.has(key(r, c))) continue;
          let x2 = colX(c, v.sl) + colW(c);
          const m = mm ? mm.get(key(r, c)) : null;
          if (m) { if (m.r0 !== r || m.c0 !== c) continue; x2 = colX(m.c0, v.sl) + cx[Math.min(m.c1 + 1, gridCols)] - cx[m.c0]; }
          if (colW(c) < 8) continue;
          g.beginPath(); g.moveTo(x2 - 8, y); g.lineTo(x2 - 1, y); g.lineTo(x2 - 1, y + 7); g.closePath(); g.fill();
        }
      }
    }
    function rangeBox(v, r0, r1, c0, c1) {
      const i0 = rowToDisp(r0), i1 = rowToDisp(r1);
      const a = i0 < 0 ? nearestShown(r0, 1) : i0, b = i1 < 0 ? nearestShown(r1, -1) : i1;
      const x = colX(Math.min(c0, gridCols - 1), v.sl), x2 = colR(Math.min(c1, gridCols - 1), v.sl);
      let y = rowY(a, v.st), y2 = rowY(b, v.st) + rowHt(b);
      return { x, y, w: x2 - x, h: y2 - y };
    }
    function nearestShown(r, dir) { const sh = S.cur; if (!sh.view) return r; let i = rowToDisp(r); let rr = r; while (i < 0 && rr >= 0 && rr < MAXR) { rr += dir; i = rowToDisp(rr); } return Math.max(0, i); }
    function drawSelection(v, sel, f) {
      const W = cw, H = ch;
      const bodyTop = HH + ZH, bodyLeft = RW + ZW;
      // each pane draws the part of a range that lies in it; an edge that runs on into the next pane is pushed out of the clip
      const rb = ZR ? dispToRow(ZR - 1) + 1 : 0;
      const panes = [{ x: bodyLeft, y: bodyTop, w: W - bodyLeft, h: H - bodyTop, r0: rb, r1: MAXR - 1, c0: ZC, c1: MAXC - 1 }];
      if (ZR) panes.push({ x: bodyLeft, y: HH, w: W - bodyLeft, h: ZH, r0: 0, r1: rb - 1, c0: ZC, c1: MAXC - 1 });
      if (ZC) panes.push({ x: RW, y: bodyTop, w: ZW, h: H - bodyTop, r0: rb, r1: MAXR - 1, c0: 0, c1: ZC - 1 });
      if (ZR && ZC) panes.push({ x: RW, y: HH, w: ZW, h: ZH, r0: 0, r1: rb - 1, c0: 0, c1: ZC - 1 });
      const part = (p, r0, r1, c0, c1) => {
        const a0 = Math.max(r0, p.r0), a1 = Math.min(r1, p.r1), b0 = Math.max(c0, p.c0), b1 = Math.min(c1, p.c1);
        if (a0 > a1 || b0 > b1) return null;
        const b = rangeBox(v, a0, a1, b0, b1);
        if (r0 < p.r0) { b.y -= 6; b.h += 6; }
        if (r1 > p.r1) b.h += 6;
        if (c0 < p.c0) { b.x -= 6; b.w += 6; }
        if (c1 > p.c1) b.w += 6;
        return b;
      };
      const inP = (p, r, c) => r >= p.r0 && r <= p.r1 && c >= p.c0 && c <= p.c1;
      for (const p of panes) {
        g.save(); g.beginPath(); g.rect(p.x, p.y, p.w, p.h); g.clip();
        // copy marquee
        if (S.clip && S.clip.sheetId === S.cur.id && S.clip.live) {
          const q = S.clip, b = part(p, q.r0, q.r0 + q.nr - 1, q.c0, q.c0 + q.nc - 1);
          if (b) { g.setLineDash([5, 3]); g.strokeStyle = C.accent; g.lineWidth = 1.5; g.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2); g.setLineDash([]); }
        }
        const b = part(p, sel.r0, sel.r1, sel.c0, sel.c1);
        if (b) {
          g.strokeStyle = C.accent; g.lineWidth = 2; g.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
          if (!isSingleSel(sel) && inP(p, S.ar, S.ac)) { const a = rangeBox(v, S.ar, S.ar, S.ac, S.ac); g.strokeStyle = C.accent; g.lineWidth = 1; g.strokeRect(a.x + 2.5, a.y + 2.5, a.w - 5, a.h - 5); }
          if (!TOUCH && !S.editing && inP(p, sel.r1, sel.c1)) { g.fillStyle = C.accent; g.fillRect(b.x + b.w - 4, b.y + b.h - 4, 7, 7); g.fillStyle = C.cell; g.fillRect(b.x + b.w - 5, b.y + b.h - 5, 1, 9); g.fillRect(b.x + b.w - 5, b.y + b.h - 5, 9, 1); }
        }
        if (S.fillDrag) { const d = S.fillDrag.target, fb = part(p, d.r0, d.r1, d.c0, d.c1); if (fb) { g.setLineDash([4, 3]); g.strokeStyle = C.text2; g.lineWidth = 1; g.strokeRect(fb.x + 0.5, fb.y + 0.5, fb.w - 1, fb.h - 1); g.setLineDash([]); } }
        g.restore();
      }
    }
    /** Where rows (horiz) or columns are hidden: a line on the edge and a pair of small arrows; a click there brings them back. */
    function hiddenMark(x, y, horiz) {
      g.fillStyle = C.text3;
      if (horiz) {
        g.fillRect(4, y - 1, RW - 8, 2);
        g.beginPath(); g.moveTo(x - 4, y - 3); g.lineTo(x + 4, y - 3); g.lineTo(x, y - 7); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(x - 4, y + 3); g.lineTo(x + 4, y + 3); g.lineTo(x, y + 7); g.closePath(); g.fill();
      } else {
        g.fillRect(x - 1, 3, 2, HH - 6);
        g.beginPath(); g.moveTo(x - 3, y - 4); g.lineTo(x - 3, y + 4); g.lineTo(x - 7, y); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(x + 3, y - 4); g.lineTo(x + 3, y + 4); g.lineTo(x + 7, y); g.closePath(); g.fill();
      }
    }
    /** A group's fold button: − when open, + when folded. */
    function foldBox(x, y, open) {
      const sz = 9;
      g.fillStyle = C.cell; g.fillRect(x, y, sz, sz);
      g.strokeStyle = C.text2; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, sz - 1, sz - 1);
      g.fillStyle = C.text; g.fillRect(x + 2, y + 4, sz - 4, 1);
      if (!open) g.fillRect(x + 4, y + 2, 1, sz - 4);
    }
    function drawHeaders(v, c0, c1, iA, iB, sel, f) {
      const W = cw, H = ch;
      const fh = ZH;
      const full = (sel.r0 === 0 && sel.r1 >= MAXR - 1), fullC = (sel.c0 === 0 && sel.c1 >= MAXC - 1);
      g.font = `500 12px ${FONT}`;
      g.textBaseline = "middle";
      // column letters: the frozen ones last, over the scrolled ones
      g.fillStyle = C.head; g.fillRect(RW, 0, W - RW, HH);
      const colHead = (c) => {
        const x = colX(c, v.sl), w = colW(c);
        const on = c >= sel.c0 && c <= sel.c1;
        if (on) { g.fillStyle = full ? C.accent : C.accentSurf; g.fillRect(x, 0, w, HH); }
        g.fillStyle = on ? (full ? C.cell : C.accentText) : C.text2;
        const t = colName(c);
        g.fillText(t, x + (w - measure(t)) / 2, HH / 2 + 0.5);
        g.fillStyle = C.grid; g.fillRect(x + w - 1, 0, 1, HH);
        if (c > 0 && colHidden(c - 1)) hiddenMark(x, HH / 2, false);
        if (S.cur.outC.size) {
          // grouped columns: a line per level along the top; the fold buttons on the summary column
          const lv = S.cur.outC.get(c) || 0;
          g.fillStyle = C.text3;
          for (let k = 1; k <= lv; k++) g.fillRect(x, 1 + (k - 1) * 2, w, 1);
          const ends = c > 0 ? outGroups(S.cur.outC).byEnd.get(c - 1) : null;
          if (ends) ends.slice().sort((a, b) => a.lv - b.lv).forEach((q, j) => foldBox(x + 2 + j * 12, 2, !groupFolded(S.cur.hiddenC, q)));
        }
      };
      g.save(); g.beginPath(); g.rect(RW + ZW, 0, W, HH); g.clip();
      for (let c = c0; c <= c1; c++) colHead(c);
      g.restore();
      for (let c = 0; c < ZC; c++) colHead(c);
      if (ZC) { g.fillStyle = C.gridStrong; g.fillRect(RW + ZW - 1, 0, 2, HH); }
      g.fillStyle = C.gridStrong; g.fillRect(RW, HH - 1, W - RW, 1);
      // row numbers
      g.save(); g.beginPath(); g.rect(0, HH + fh, RW, H); g.clip();
      g.fillStyle = C.head; g.fillRect(0, HH, RW, H - HH);
      const rowNum = (i) => {
        const r = dispToRow(i), y = rowY(i, v.st), rh = rowHt(i);
        const on = r >= sel.r0 && r <= sel.r1;
        if (on) { g.fillStyle = fullC ? C.accent : C.accentSurf; g.fillRect(0, y, RW, rh); }
        g.font = `500 12px ${FONT}`;
        g.fillStyle = on ? (fullC ? C.cell : C.accentText) : S.cur.filter && S.cur.view && r < S.cur.vBase ? C.accentText : C.text2;
        const t = String(r + 1);
        g.fillText(t, RW - 8 - measure(t), y + Math.min(rh, RH) / 2 + 0.5);
        g.fillStyle = C.grid; g.fillRect(0, y + rh - 1, RW, 1);
        if (r > 0 && S.cur.hiddenR.size && S.cur.hiddenR.has(r - 1)) hiddenMark(OLR + (RW - OLR) / 2, y, true);
        if (OLR) {
          // grouped rows: a line per level in the gutter, a tick where a group ends, the fold buttons on the summary row
          const lv = S.cur.outR.get(r) || 0;
          g.fillStyle = C.text3;
          for (let k = 1; k <= lv; k++) { const lx = 3 + (k - 1) * OLSTEP + 4; g.fillRect(lx, y, 1, rh); if ((S.cur.outR.get(r + 1) || 0) < k) g.fillRect(lx, y + rh - 2, 5, 1); }
          const ends = r > 0 ? outGroups(S.cur.outR).byEnd.get(r - 1) : null;
          if (ends) for (const q of ends) foldBox(3 + (q.lv - 1) * OLSTEP, y + Math.min(rh, RH) / 2 - 4.5, !groupFolded(S.cur.hiddenR, q));
        }
      };
      for (let i = iA; i <= iB; i++) rowNum(i);
      g.restore();
      if (f) { g.fillStyle = C.head; g.fillRect(0, HH, RW, fh); for (let i = 0; i < f; i++) rowNum(i); g.fillStyle = C.gridStrong; g.fillRect(0, HH + fh - 1, RW, 2); }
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
      // the active cell of a merged cell is its top-left one
      const mg = S.cur && S.cur.merges.length ? S.cur.mergeAt(ar, ac) : null;
      if (mg && (mg.r0 !== ar || mg.c0 !== ac)) { if (er === ar && ec === ac) { er = mg.r0; ec = mg.c0; } ar = mg.r0; ac = mg.c0; }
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
      if (document.activeElement !== ui.nameBox) ui.nameBox.value = nameOfSel(sh, sel) || (isSingleSel(sel) ? a1(S.ar, S.ac) : rangeName(sel));
      if (!S.editing) {
        const F = sh.fx.get(key(S.ar, S.ac));
        const st = sh.styleAt(S.ar, S.ac);
        ui.fbar.value = F ? F.src : rawText(sh.get(S.ar, S.ac), st);
      }
      const st = sh.styleAt(S.ar, S.ac) || {};
      ui.bBold.setAttribute("aria-pressed", st.b ? "true" : "false");
      ui.bItalic.setAttribute("aria-pressed", st.i ? "true" : "false");
      ui.bUnder.setAttribute("aria-pressed", st.u ? "true" : "false");
      ui.bMerge.setAttribute("aria-pressed", sh.merges.length && sh.mergeAt(S.ar, S.ac) ? "true" : "false");
      ui.bFill.style.setProperty("--sw", st.bg || "transparent");
      ui.bText.style.setProperty("--sw", st.fg || "var(--text-primary)");
      ui.bFill.dataset.has = st.bg ? "1" : "";
      ui.bText.dataset.has = st.fg ? "1" : "";
      for (const a of ["l", "c", "r"]) ui.bAl[a].setAttribute("aria-pressed", st.al === a ? "true" : "false");
      ui.fmtSel.value = fmtMenuId(st.fmt);
      ui.bFilter.setAttribute("aria-pressed", sh.filter ? "true" : "false");
      ui.bFreeze.setAttribute("aria-pressed", sh.freeze || sh.freezeC ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=filter]")) b.setAttribute("aria-pressed", sh.filter ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=freeze]")) b.setAttribute("aria-pressed", sh.freeze || sh.freezeC ? "true" : "false");
      for (const b of ui.mbar.querySelectorAll("[data-cmd=bold]")) b.setAttribute("aria-pressed", st.b ? "true" : "false");
      ui.live.textContent = liveText(sh, st);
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
        if (isDateFmt(f)) return fmtValue(v, fmtBase(f)); // typed back, it is read as a date again
        if (fmtBase(f) === "pct") return `${fmtGeneral(Number((v * 100).toPrecision(15)))}%`;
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
      if (isSingleSel(s)) { ui.stat.textContent = ""; return; }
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
      // a merged cell is one step: leave it from its far edge
      const mg = sh.merges.length ? sh.mergeAt(r, c) : null;
      if (mg) { if (dr > 0) r = mg.r1; else if (dr < 0) r = mg.r0; if (dc > 0) c = mg.c1; else if (dc < 0) c = mg.c0; }
      if (dr) {
        let i = rowToDisp(r);
        if (i < 0) i = nearestShown(r, 1);
        i = clamp(i + dr, 0, dispCount() - 1);
        r = dispToRow(i);
      }
      if (dc) { let n = clamp(c + dc, 0, MAXC - 1); while (colHidden(n) && n + dc >= 0 && n + dc < MAXC) n += dc; if (!colHidden(n)) c = n; }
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
        else { let nc = c + dc; while (nc >= 0 && nc < MAXC && colHidden(nc)) nc += dc; if (nc < 0 || nc >= MAXC) return false; c = nc; }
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
      S.cfSeq++;
      if (!S.cur) return;
      if ((S.cur.filter || S.cur.hiddenR.size || S.cur.view) && S.refilter) { applyFilter(S.cur); S.refilter = false; }
      sheetDims();
      refreshTop();
      refreshCellUi();
      if (S.find) refreshFind(true);
      redraw();
    }

    /* ------------------------------------------------ cell edits (values, formulas, styles) as one undo step */
    // a cell an array spilled into holds no value of its own: undo gives it back to the array
    const snap = (sh, r, c) => { const k = key(r, c); const F = sh.fx.get(k); return { v: F || book.spillOwner(sh, r, c) ? null : sh.get(r, c), f: F ? F.src : null, s: sh.st.get(k) || null }; };
    function applyCells(sh, items, which) {
      const changed = [], newF = [], fitRowsSet = new Set();
      for (const it of items) {
        const x = it[which];
        const k = key(it.r, it.c);
        if ("s" in x) { if (x.s) { sh.st.set(k, x.s); if (x.s.wr || x.s.sz) sh.hasFit = true; } else sh.st.delete(k); sh._used = null; }
        if (sh.hasFit || sh.rowH.size) fitRowsSet.add(it.r);
        if ("v" in x || "f" in x) {
          book.detachAt(sh, it.r, it.c);
          if (x.f) { const F = book.setFormula(sh, it.r, it.c, x.f); newF.push(F); }
          else { if (sh.fx.has(k)) book.setFormula(sh, it.r, it.c, null); sh.put(it.r, it.c, x.v === undefined ? null : x.v); changed.push({ sh, r: it.r, c: it.c }); }
        }
        markRow(sh, it.r);
      }
      if (changed.length || newF.length) book.recalc(changed, newF);
      if (fitRowsSet.size) refitRows(sh, fitRowsSet);
      markDirty(sh, "cells");
    }
    /** items: [{ r, c, a: { v?, f?, s? } }]. */
    function editCells(sh, items, label, o) {
      const mc = o && o.merges; // { sh, before, after }: the merged cells that change with these edits (a paste of merged cells)
      const rc = (o && o.rowcol) || []; // [{ axis: "r" | "c", i, b, a }]: whole-row and whole-column looks that change with these edits
      const applyRC = (which) => {
        for (const x of rc) { const m = x.axis === "r" ? sh.rowSt : sh.colSt; if (x[which]) m.set(x.i, x[which]); else m.delete(x.i); }
        if (rc.length) { sh._used = null; if (which === "a" && rc.some((x) => x.a && (x.a.wr || x.a.sz))) sh.hasFit = true; if (sh.hasFit) refitAll(sh); markDirty(sh, "meta"); }
      };
      applyRC("a");
      if (mc) { mc.sh.setMerges(mc.after); if (mc.sh.hasFit) refitAll(mc.sh); }
      if (sh.merges.length) {
        // only the top-left cell of a merged cell holds a value; the others keep just their look
        const mm = sh.mmap();
        items = items.filter((it) => {
          const gm = mm.get(key(it.r, it.c));
          if (!gm || (gm.r0 === it.r && gm.c0 === it.c)) return true;
          if (!("v" in it.a || "f" in it.a)) return true;
          const a = { ...it.a }; delete a.v; delete a.f;
          if (!Object.keys(a).length) return false;
          it.a = a;
          return true;
        });
      }
      if (!items.length && !rc.length) { if (mc) { mc.sh.setMerges(mc.before); if (mc.sh.hasFit) refitAll(mc.sh); } return; }
      // a cell cleared of its look inside a row or column that has one is made plain explicitly, or the row or column look would show again
      if (sh.hasRowCol()) for (const it of items) if ("s" in it.a && !it.a.s && sh.inherits(it.r, it.c)) it.a = { ...it.a, s: PLAIN };
      for (const it of items) { const b = snap(sh, it.r, it.c); it.b = {}; if ("v" in it.a || "f" in it.a) { it.b.v = b.v; it.b.f = b.f; } if ("s" in it.a) it.b.s = b.s; }
      applyCells(sh, items, "a");
      const before = (o && o.selBefore) || [S.ar, S.ac, S.er, S.ec];
      pushHist({
        label, size: items.length, sheetId: sh.id, sel: before, selAfter: o && o.selAfter,
        undo: () => { applyCells(sh, items, "b"); applyRC("b"); if (mc) { mc.sh.setMerges(mc.before); if (mc.sh.hasFit) refitAll(mc.sh); } },
        redo: () => { if (mc) { mc.sh.setMerges(mc.after); if (mc.sh.hasFit) refitAll(mc.sh); } applyCells(sh, items, "a"); applyRC("a"); },
      });
      afterChange();
    }
    /** What typing `text` into a cell stores. */
    function inputToCell(sh, r, c, text) {
      const st0 = sh.styleAt(r, c);
      // a Text cell keeps what is typed as it is, formulas and numbers included (as Excel does for "@")
      if (st0 && st0.fmt === "text") return { v: text === "" || text === null || text === undefined ? null : String(text), f: null };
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
      ui.cellIn.style.fontStyle = st && st.i ? "italic" : "";
      ui.cellIn.style.fontSize = st && st.sz && st.sz !== DEFAULT_PT ? `${Math.round(st.sz * 4 / 3)}px` : "";
      ui.cellIn.style.textAlign = st && st.al ? { l: "left", c: "center", r: "right" }[st.al] : "left";
      placeEditor();
      root.classList.add("is-editing");
      const target = viaBar ? ui.fbar : ui.cellIn;
      target.focus({ preventScroll: true });
      const end = target.value.length;
      try { target.setSelectionRange(end, end); } catch { /* ignore */ }
      acUpdate();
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
      ui.cellIn.style.minHeight = `${Math.max(RH, b.h) + 1}px`;
      autoGrow();
    }
    function autoGrow() {
      const t = ui.cellIn;
      const E = S.editing, est = E && E.sh ? E.sh.styleAt(E.r, E.c) : null;
      const px = est && est.sz ? Math.round(est.sz * 4 / 3) : 13;
      g.font = `${est && est.i ? "italic " : ""}${est && est.b ? "600 " : ""}${px}px ${FONT}`;
      const lines = t.value.split("\n");
      const w = Math.max(...lines.map((l) => g.measureText(l).width)) + 18;
      t.style.width = `${Math.ceil(w)}px`;
      t.style.height = `${Math.max(RH + 1, lines.length * Math.round(px * 1.4) + 8)}px`;
    }
    /** Finish the edit. A value a validation rule refuses keeps the editor open when the commit came from a key in it (`stay`);
     *  from anywhere else (a click, a menu) the entry is dropped. */
    function commitEdit(dr, dc, stay) {
      const E = S.editing;
      if (!E) return;
      let text = (E.via === "bar" ? ui.fbar : ui.cellIn).value;
      if (text !== E.orig && E.sh.dv.length) {
        const gate = dvGate(E, text);
        if (!gate.ok) {
          E.all = false;
          if (stay) { const el = E.via === "bar" ? ui.fbar : ui.cellIn; el.focus({ preventScroll: true }); el.select(); }
          else cancelEdit();
          return false;
        }
        text = gate.text;
      }
      S.editing = null;
      S.pointing = null;
      hideHints();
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
      hideHints();
      if (S.cur !== E.sh && book.sheets.includes(E.sh)) { switchSheet(E.sh, true); setSel(E.r, E.c); }
      S.pointing = null;
      ui.cellIn.hidden = true;
      root.classList.remove("is-editing");
      refreshCellUi();
      redraw();
      focusGrid();
    }
    function focusGrid() { if (!disposed && S.cur) ui.sink.focus({ preventScroll: true }); }

    /* ------------------------------------------------ formula suggestions and argument hints */
    const AC = { list: [], i: 0, from: 0, to: 0, el: null };
    const acOpen = () => !ui.ac.hidden;
    function closeAc() {
      if (!ui.ac.hidden) { ui.ac.hidden = true; ui.ac.textContent = ""; }
      for (const t of [ui.cellIn, ui.fbar]) { t.removeAttribute("aria-activedescendant"); t.setAttribute("aria-expanded", "false"); }
      AC.list = [];
    }
    function hideHints() { closeAc(); ui.hint.hidden = true; }
    /** Where to show the list and the hint: under the cell editor, or under the formula bar when typing there. */
    function acAnchor(el) {
      const r = el.getBoundingClientRect(), R = root.getBoundingClientRect();
      return { x: r.left - R.left, y: r.bottom - R.top + 2, top: r.top - R.top, w: R.width, h: R.height };
    }
    function placePop(pop, a) {
      pop.style.left = `${Math.max(4, Math.min(a.x, a.w - pop.offsetWidth - 4))}px`;
      const below = a.y + pop.offsetHeight <= a.h - 4;
      pop.style.top = `${below ? a.y : Math.max(4, a.top - pop.offsetHeight - 2)}px`;
    }
    /** The function call the caret is inside: { name, arg } (arg counts from 0), or null. Text in quotes is skipped. */
    function callAt(text, pos) {
      const stack = [];
      let q = false;
      for (let i = 1; i < pos; i++) {
        const ch = text[i];
        if (ch === '"') { q = !q; continue; }
        if (q) continue;
        if (ch === "(") { const m = /([A-Za-z_][A-Za-z0-9_.]*)\s*$/.exec(text.slice(1, i)); stack.push({ name: m ? m[1].toUpperCase().replace(/^(?:_XLFN\.)?(?:_XLWS\.)?/, "") : null, arg: 0 }); }
        else if (ch === ")") stack.pop();
        else if ((ch === "," || ch === ";") && stack.length) stack[stack.length - 1].arg++;
      }
      for (let k = stack.length - 1; k >= 0; k--) if (stack[k].name && FN_SIG[stack[k].name]) return stack[k];
      return null;
    }
    function acUpdate() {
      const E = S.editing;
      if (!E) { hideHints(); return; }
      const el = E.via === "bar" ? ui.fbar : ui.cellIn;
      const text = el.value, pos = el.selectionStart === el.selectionEnd ? el.selectionStart : -1;
      if (!text.startsWith("=") || pos < 1) { hideHints(); return; }
      const before = text.slice(0, pos);
      const inQuote = (before.match(/"/g) || []).length % 2 === 1;
      const m = inQuote ? null : /(^=|[=(,;+\-*/^&<>:\s{])([A-Za-z_][A-Za-z0-9_.]*)$/.exec(before);
      const next = text[pos] || "";
      const a = acAnchor(el);
      if (m && !/[A-Za-z0-9_.(]/.test(next)) {
        const pre = m[2].toUpperCase();
        const starts = FN_NAMES.filter((n) => n.startsWith(pre) && FN_SIG[n]);
        const list = starts.length ? starts.slice(0, 8) : [];
        if (list.length && !(list.length === 1 && list[0] === pre && next === "(")) {
          const keep = AC.list[AC.i];
          AC.list = list; AC.from = pos - m[2].length; AC.to = pos; AC.el = el;
          AC.i = Math.max(0, list.indexOf(keep));
          renderAc();
          ui.ac.hidden = false;
          placePop(ui.ac, a);
          ui.hint.hidden = true;
          return;
        }
      }
      closeAc();
      const call = callAt(text, pos);
      if (!call) { ui.hint.hidden = true; return; }
      const [sig, desc] = FN_SIG[call.name];
      const parts = sig ? sig.split(", ") : [];
      const dots = parts.length && parts[parts.length - 1] === "…";
      const named = dots ? parts.length - 1 : parts.length;
      let cur = call.arg;
      if (cur >= named && named) cur = dots ? Math.max(0, named - 1) : -1;
      ui.hint.textContent = "";
      const line = h("div", { class: "ed-sheet-fnhint-sig" }, h("b", { text: call.name }), "(");
      parts.forEach((p, i) => { if (i) line.append(", "); line.append(i === cur ? h("strong", { class: "is-cur", text: p }) : h("span", { text: p })); });
      line.append(")");
      ui.hint.append(line, h("div", { class: "ed-sheet-fnhint-desc", text: desc }));
      ui.hint.hidden = false;
      placePop(ui.hint, a);
    }
    function renderAc() {
      ui.ac.textContent = "";
      AC.list.forEach((n, i) => {
        const [sig, desc] = FN_SIG[n];
        const it = h("div", { class: "ed-sheet-ac-it", role: "option", id: `ed-sheet-ac-${i}`, "aria-selected": String(i === AC.i), dataset: { fn: n },
          onPointerdown: (e) => { e.preventDefault(); AC.i = i; acAccept(); } },
          h("span", { class: "ed-sheet-ac-name" }, h("b", { text: n }), h("span", { class: "ed-sheet-ac-args", text: `(${sig})` })), h("span", { class: "ed-sheet-ac-desc", text: desc }));
        ui.ac.append(it);
      });
      for (const t of [ui.cellIn, ui.fbar]) { t.setAttribute("aria-expanded", "true"); t.setAttribute("aria-activedescendant", `ed-sheet-ac-${AC.i}`); }
      const sel = ui.ac.children[AC.i];
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
    }
    function acMove(d) { if (!AC.list.length) return; AC.i = (AC.i + d + AC.list.length) % AC.list.length; renderAc(); }
    function acAccept() {
      const el = AC.el, n = AC.list[AC.i];
      if (!el || !n || !S.editing) { closeAc(); return; }
      const v = el.value;
      const hasParen = v[AC.to] === "(";
      el.value = v.slice(0, AC.from) + n + (hasParen ? "" : "(") + v.slice(AC.to);
      const at = AC.from + n.length + 1;
      el.focus({ preventScroll: true });
      el.setSelectionRange(at, at);
      S.pointing = null;
      syncEditors(el);
      closeAc();
      acUpdate();
    }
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
      acUpdate();
      redraw();
    }

    /* ------------------------------------------------ clipboard */
    const CSS_LINE = ["", "1px solid", "2px solid", "3px solid", "1px dashed", "1px dotted", "3px double", "1px dashed", "1px dashed", "2px dashed", "2px dashed", "2px dashed", "2px dashed", "1px dotted"]; // HTML has no dash-dot: the nearest
    /** A format code escaped the way Excel's clipboard HTML does (every symbol behind a backslash, quotes as \0022). */
    const msoEscape = (code) => code.replace(/[^A-Za-z0-9]/g, (ch) => (ch === '"' ? "\\0022 " : `\\${ch}`));
    /** Inline CSS for one cell's look, so a paste into Excel, Sheets or a document keeps it. */
    function cellCss(st) {
      if (!st) return "";
      const p = [];
      if (st.al) p.push(`text-align:${{ l: "left", c: "center", r: "right" }[st.al]}`);
      if (st.va) p.push(`vertical-align:${{ t: "top", m: "middle", b: "bottom" }[st.va]}`);
      if (st.bg) p.push(`background:${st.bg}`);
      if (st.gd) p.push(`background-image:${gdCss(st.gd)}`);
      if (st.fg) p.push(`color:${st.fg}`);
      if (st.b) p.push("font-weight:bold");
      if (st.i) p.push("font-style:italic");
      const dec = [st.u ? "underline" : "", st.sk ? "line-through" : ""].filter(Boolean).join(" ");
      if (dec) p.push(`text-decoration:${dec}`);
      if (st.sz) p.push(`font-size:${st.sz}pt`);
      if (st.wr) p.push("white-space:normal");
      for (const [ch, name] of [["t", "top"], ["r", "right"], ["b", "bottom"], ["l", "left"]]) { const n = bdLine(st.bd, ch); if (n) p.push(`border-${name}:${CSS_LINE[n]} ${bkColor(st.bk, ch) || st.fg || "#000000"}`); }
      // the number format as Excel writes it, so a paste into Excel (or back here) keeps it
      if (st.fmt && fmtToCode(st.fmt)) p.push(`mso-number-format:'${msoEscape(fmtToCode(st.fmt))}'`);
      return p.join(";");
    }
    function clipCells(cut) {
      const sh = S.cur;
      const s = targetRange();
      const rows = [];
      for (let r = s.r0; r <= s.r1; r++) if (isShown(r)) rows.push(r);
      const nc = s.c1 - s.c0 + 1;
      if (rows.length * nc > 2_000_000) { toast("That is too much to copy at once. Select fewer than 2 million cells.", "warn"); return null; }
      const cells = [], tsv = [], html = ["<table>"];
      const esc = (t) => t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
      // merged cells that lie wholly inside the copied block travel with it
      const inside = sh.merges.filter((m) => m.r0 >= s.r0 && m.r1 <= s.r1 && m.c0 >= s.c0 && m.c1 <= s.c1);
      const mm = new Map();
      for (const m of inside) for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) mm.set(key(r, c), m);
      const shownIn = (m) => { let n = 0; for (let r = m.r0; r <= m.r1; r++) if (isShown(r)) n++; return n; };
      for (const r of rows) {
        const line = [], cr = [];
        html.push("<tr>");
        for (let c = s.c0; c <= s.c1; c++) {
          const sn = snap(sh, r, c);
          cr.push(sn);
          const st = sn.s;
          let t = fmtValue(sh.get(r, c), st && st.fmt);
          const gm = mm.get(key(r, c));
          const covered = gm && (gm.r0 !== r || gm.c0 !== c) && isShown(gm.r0) ;
          if (!covered || !gm) {
            const hcell = esc(t).replace(/\n/g, "<br>");
            const css = cellCss(st);
            const span = gm ? `${gm.c1 > gm.c0 ? ` colspan="${gm.c1 - gm.c0 + 1}"` : ""}${gm.r1 > gm.r0 ? ` rowspan="${shownIn(gm)}"` : ""}` : "";
            const raw = sh.get(r, c);
            const xnum = typeof raw === "number" && Number.isFinite(raw) ? ` x:num="${raw}"` : "";
            html.push(`<td${span}${xnum}${css ? ` style="${css}"` : ""}>${st && st.b ? `<b>${hcell}</b>` : hcell}</td>`);
          }
          if (/[\t\n\r"]/.test(t)) t = `"${t.replace(/"/g, '""')}"`;
          line.push(t);
        }
        html.push("</tr>");
        cells.push(cr);
        tsv.push(line.join("\t"));
      }
      html.push("</table>");
      const text = tsv.join("\n");
      const notes = [];
      if (sh.notes.size) { const ri = new Map(rows.map((r, i) => [r, i])); for (const [k, t] of sh.notes) { const i = ri.get(keyR(k)), c = keyC(k); if (i !== undefined && c >= s.c0 && c <= s.c1) notes.push([i, c - s.c0, t]); } }
      S.clip = { sheetId: sh.id, r0: s.r0, c0: s.c0, nr: s.r1 - s.r0 + 1, nc, rows, cells, notes, tsv: text, cut, live: true, merges: inside.map((m) => ({ r0: m.r0 - s.r0, c0: m.c0 - s.c0, r1: m.r1 - s.r0, c1: m.c1 - s.c0 })) };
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
    /* ------------------------------------------------ pasting formatted cells (text/html from Excel, Google Sheets, LibreOffice, this editor)
       The clipboard's HTML is hostile. It is parsed into an inert document (DOMParser runs no script and loads nothing) and never
       put in the page; only text, the look the sheet model has (see style()) and colspan/rowspan come out of it. */
    const HTML_PASTE = { chars: 8_000_000, cells: 200_000, styleChars: 4000, sheetChars: 200_000, rules: 5000, span: 1000, depth: 8 };
    let colorCtx = null;
    /** A CSS colour as "#rrggbb", or "" for none, automatic or anything unreadable. */
    function cssColor(v) {
      const t = String(v || "").trim().toLowerCase();
      if (!t || t.length > 64 || /^(auto|automatic|none|transparent|inherit|initial|unset|revert|currentcolor|windowtext|window|buttontext|canvastext)$/.test(t)) return "";
      const hex = normHex(t);
      if (hex) return hex;
      const m = /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)\s*(?:[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(t);
      if (m) {
        if (m[4] !== undefined && Number(m[4]) === 0) return "";
        return `#${[m[1], m[2], m[3]].map((x) => Math.min(255, Math.round(Number(x))).toString(16).padStart(2, "0")).join("")}`;
      }
      if (!/^[a-z]{3,24}$/.test(t)) return "";
      // a named colour: a detached canvas turns it into hex (it is never drawn or shown)
      try { colorCtx = colorCtx || document.createElement("canvas").getContext("2d"); } catch { colorCtx = null; }
      if (!colorCtx) return "";
      colorCtx.fillStyle = "#010203";
      colorCtx.fillStyle = t;
      const out = String(colorCtx.fillStyle);
      return out === "#010203" ? "" : normHex(out);
    }
    const LINE = /\b(solid|dashed|dotted|double|groove|ridge|inset|outset|thin|medium|thick|hairline)\b/;
    /** Is a border declaration a visible line? "none", "hidden", zero widths and transparent lines are not. */
    const lineOn = (v) => !/\b(none|hidden|transparent)\b/.test(v) && !/rgba\([^)]*,\s*0(\.0+)?\s*\)/.test(v) && !/(^|\s)0(\.0+)?(px|pt|em|cm|mm|in)?(\s|$)/.test(v) && LINE.test(v);
    /** The line weight a border width gives: Excel writes .5pt / 1pt / 1.5pt, Google Sheets and this editor 1px / 2px / 3px. */
    const lineWeight = (v) => {
      if (/\bthick\b/.test(v)) return 3;
      if (/\bmedium\b/.test(v)) return 2;
      if (/\bthin\b/.test(v)) return 1;
      const m = /(\d*\.?\d+)(px|pt|em|cm|mm|in)\b/.exec(v);
      if (!m) return 1;
      const px = +m[1] * ({ px: 1, pt: 4 / 3, em: 16, cm: 96 / 2.54, mm: 96 / 25.4, in: 96 })[m[2]];
      return m[2] === "pt" ? (+m[1] >= 1.25 ? 3 : +m[1] >= 0.75 ? 2 : 1) : px >= 2.5 ? 3 : px >= 1.5 ? 2 : 1;
    };
    /** A border style keyword's line, or 0 when it has none. "solid" (and the 3D styles) take their weight from the width. */
    const lineKind = (v, weight) => (/\bdouble\b/.test(v) ? 6 : /\b(dotted|hairline)\b/.test(v) ? 5 : /\bdashed\b/.test(v) ? 4 : LINE.test(v) ? weight : 0);
    /** One border declaration ("1pt solid windowtext") as a line: 0 none, 1–6 (BD_LINES). */
    const cssLine = (v) => (lineOn(v) ? lineKind(v, lineWeight(v)) : 0);
    const NOT_COLOUR = /^(solid|dashed|dotted|double|groove|ridge|inset|outset|none|hidden|thin|medium|thick|hairline|px|pt|em|rem|cm|mm|in|important)$/;
    /** The colours in a CSS value ("#c92f33", "rgb(1, 2, 3)", "red", "windowtext"), in order: "" for a word that is no colour or means automatic. At most four. */
    function cssColors(v) {
      const out = [];
      for (const tok of String(v).slice(0, 300).match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|[a-z]+/g) || []) {
        if (NOT_COLOUR.test(tok)) continue;
        out.push(cssColor(tok));
        if (out.length >= 4) break;
      }
      return out;
    }
    /** A CSS declaration block split at the semicolons that are not inside quotes or escaped ("\;" in Excel's number formats). */
    function cssDecls(src) {
      const out = [];
      let cur = "", q = "";
      for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === "\\") { cur += ch + (src[i + 1] || ""); i++; continue; }
        if (q) { if (ch === q) q = ""; } else if (ch === '"' || ch === "'") q = ch;
        else if (ch === ";") { out.push(cur); cur = ""; continue; }
        cur += ch;
      }
      out.push(cur);
      return out;
    }
    /** A CSS string's text: outer quotes off, escapes ("\0022", "\#") resolved. Never more than 1,000 characters are read. */
    function cssUnquote(v) {
      let t = String(v).trim().slice(0, 1000);
      if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) t = t.slice(1, -1);
      return t.replace(/\\([0-9a-fA-F]{1,6})[ \t\n]?|\\([\s\S])/g, (m, hx, ch) => {
        if (ch !== undefined) return ch;
        // Excel writes \0022 with exactly four digits and no space after it, so "\0022CHF" is a quote and CHF, not U+0022C and HF
        if (hx.length > 4 && hx.startsWith("00")) { const n4 = parseInt(hx.slice(0, 4), 16); if (n4 >= 0x20 && n4 < 0x7f) return String.fromCharCode(n4) + hx.slice(4); }
        const n = parseInt(hx, 16);
        return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\ufffd";
      });
    }
    /** Applies one CSS declaration block, in order, to a paste style state. */
    /** A CSS linear-gradient() (an angle or "to <side>", 2–8 colour stops) as a gradient fill, else "". */
    function cssGradient(v) {
      const m = /linear-gradient\((.*)\)/.exec(v);
      if (!m || m[1].length > 400) return "";
      const args = m[1].split(/,(?![^(]*\))/).map((x) => x.trim());
      let deg = 180;
      const SIDES = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
      const am = /^(-?[\d.]+)(deg|turn|rad)$/.exec(args[0] || "");
      if (am) { deg = Number(am[1]) * (am[2] === "turn" ? 360 : am[2] === "rad" ? 180 / Math.PI : 1); args.shift(); }
      else if (args[0] in SIDES) deg = SIDES[args.shift()];
      const stops = [];
      for (const a of args.slice(0, 8)) {
        const pm = /\s+(-?[\d.]+)%$/.exec(a);
        const c = cssColor(pm ? a.slice(0, pm.index).trim() : a);
        if (!c) return "";
        stops.push([c, pm ? Math.max(0, Math.min(1, Number(pm[1]) / 100)) : null]);
      }
      if (stops.length < 2) return "";
      if (stops[0][1] === null) stops[0][1] = 0;
      if (stops[stops.length - 1][1] === null) stops[stops.length - 1][1] = 1;
      for (let i = 1; i < stops.length - 1; i++) if (stops[i][1] === null) { let j = i; while (stops[j][1] === null) j++; const a0 = stops[i - 1][1], a1 = stops[j][1]; for (let q = i; q < j; q++) stops[q][1] = a0 + ((a1 - a0) * (q - i + 1)) / (j - i + 1); }
      for (let i = 1; i < stops.length; i++) stops[i][1] = Math.max(stops[i][1], stops[i - 1][1]);
      return normGd(`l${(((deg - 90) % 360) + 360) % 360};${stops.map(([c, q]) => `${c}@${Math.round(q * 1000) / 1000}`).join(";")}`);
    }
    function applyCss(st, text) {
      const src = String(text || "").slice(0, HTML_PASTE.styleChars);
      for (const part of cssDecls(src)) {
        const at = part.indexOf(":");
        if (at < 1) continue;
        const k = part.slice(0, at).trim().toLowerCase();
        if (k === "mso-number-format") { st.nf = fmtFromCode(cssUnquote(part.slice(at + 1).replace(/\s*!important\s*$/i, ""))); continue; }
        const v = part.slice(at + 1).trim().replace(/\s*!important$/i, "").toLowerCase();
        if (!v || k.length > 40) continue;
        if (k === "font-weight") st.b = v === "bold" || v === "bolder" || (Number(v) >= 600) ? 1 : 0;
        else if (k === "font-style") st.i = /italic|oblique/.test(v) ? 1 : 0;
        else if (k === "text-decoration" || k === "text-decoration-line") { st.u = /underline/.test(v) ? 1 : 0; st.sk = /line-through/.test(v) ? 1 : 0; }
        else if (k === "color") { const c = cssColor(v); st.fg = c === "#000000" ? "" : c; } // black is the automatic text colour
        else if (k === "background-color") st.bg = cssColor(v);
        else if (k === "background-image") { const gd = cssGradient(v); if (gd) { st.gd = gd; if (!st.bg) st.bg = gdAverage(gdParse(gd).stops); } }
        else if (k === "background") {
          st.bg = ""; st.gd = "";
          const gd = cssGradient(v);
          if (gd) { st.gd = gd; st.bg = gdAverage(gdParse(gd).stops); }
          else for (const tok of v.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b[a-z]{3,24}\b/g) || []) { const c = cssColor(tok); if (c) { st.bg = c; break; } }
        } else if (k === "font-size") {
          const m = /^([\d.]+)\s*(pt|px)?$/.exec(v);
          if (m) st.sz = m[2] === "px" ? Number(m[1]) * 0.75 : Number(m[1]);
        } else if (k === "font") {
          if (/\bbold\b|\b[6-9]00\b/.test(v)) st.b = 1;
          if (/\bitalic\b|\boblique\b/.test(v)) st.i = 1;
          const m = /([\d.]+)(pt|px)\b/.exec(v);
          if (m) st.sz = m[2] === "px" ? Number(m[1]) * 0.75 : Number(m[1]);
        } else if (k === "text-align") st.al = /^(left|start)$/.test(v) ? "l" : /^(center|-webkit-center|centeracross|center-across)$/.test(v) ? "c" : /^(right|end)$/.test(v) ? "r" : "";
        else if (k === "vertical-align") st.va = /^(top|text-top)$/.test(v) ? "t" : /^(middle|center)$/.test(v) ? "m" : /^(bottom|text-bottom)$/.test(v) ? "b" : "";
        else if (k === "white-space") st.wr = /^(normal|pre-wrap|pre-line|break-spaces)$/.test(v) ? 1 : 0;
        else if (k === "border") { st.bt = st.br = st.bb = st.bl = cssLine(v); st.kt = st.kr = st.kb = st.kl = cssColors(v)[0] || ""; }
        else if (/^border-(top|right|bottom|left)$/.test(k)) { st["b" + k[7]] = cssLine(v); st["k" + k[7]] = cssColors(v)[0] || ""; }
        else if (k === "border-color") { const [t = "", r = t, b = t, l = r] = cssColors(v); st.kt = t; st.kr = r; st.kb = b; st.kl = l; }
        else if (/^border-(top|right|bottom|left)-color$/.test(k)) st["k" + k[7]] = cssColors(v)[0] || "";
        else if (/^border-(top|right|bottom|left)-style$/.test(k)) { const p = "b" + k[7]; st[p] = /\b(none|hidden)\b/.test(v) ? 0 : lineKind(v, st[p] >= 1 && st[p] <= 3 ? st[p] : 1); }
        else if (k === "border-style") {
          const w = v.split(/\s+/).slice(0, 4).map((x) => (/\b(none|hidden)\b/.test(x) ? 0 : lineKind(x, 1)));
          const [t, r = t, b = t, l = r] = w;
          st.bt = t; st.br = r; st.bb = b; st.bl = l;
        } else if (/^border-(top|right|bottom|left)-width$/.test(k)) {
          const p = "b" + k[7];
          if (/^0(\.0+)?[a-z]*$/.test(v)) st[p] = 0; else if (st[p] >= 1 && st[p] <= 3) st[p] = lineWeight(v);
        } else if (k === "border-width" && /^0(\.0+)?[a-z]*$/.test(v)) st.bt = st.br = st.bb = st.bl = 0;
      }
    }
    const TAG_LOOK = { B: "b", STRONG: "b", I: "i", EM: "i", U: "u", INS: "u", S: "sk", STRIKE: "sk", DEL: "sk" };
    /** Class rules from the clipboard's <style> blocks (".xl65 {…}", "td.xl65 {…}"). Element rules ("td {…}") are the source
     *  app's defaults and gridlines (Google Sheets: "td {border: 1px solid #cccccc}"), so they are left out. */
    function classRules(doc) {
      const rules = new Map();
      let text = "";
      for (const el of doc.querySelectorAll("style")) { text += el.textContent || ""; if (text.length > HTML_PASTE.sheetChars) break; }
      text = text.slice(0, HTML_PASTE.sheetChars).replace(/<!--|-->/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
      const re = /([^{}]+)\{([^{}]*)\}/g;
      let m, n = 0;
      while ((m = re.exec(text)) && n++ < HTML_PASTE.rules) {
        for (const sel of m[1].split(",")) {
          const cm = /^\s*(?:td|th|span|font)?\.([\w-]{1,60})\s*$/i.exec(sel);
          if (cm) { const k = cm[1].toLowerCase(); rules.set(k, (rules.get(k) || "") + ";" + m[2]); }
        }
      }
      return rules;
    }
    /** What an element says about the look: its tag (b, i, u, s), its classes, its inline style and a <font color>. */
    function applyElement(st, el, rules) {
      const look = TAG_LOOK[el.tagName];
      if (look) st[look] = 1;
      for (const c of el.classList) { const r = rules.get(c.toLowerCase()); if (r) applyCss(st, r); }
      if (el.tagName === "FONT" && el.getAttribute("color")) { const c = cssColor(el.getAttribute("color")); if (c) st.fg = c === "#000000" ? "" : c; }
      const inline = el.getAttribute("style");
      if (inline) applyCss(st, inline);
      if (el.tagName === "TD" || el.tagName === "TH") {
        const al = (el.getAttribute("align") || "").toLowerCase(), va = (el.getAttribute("valign") || "").toLowerCase();
        if (al && !inline?.toLowerCase().includes("text-align")) applyCss(st, `text-align:${al}`);
        if (va && !inline?.toLowerCase().includes("vertical-align")) applyCss(st, `vertical-align:${va}`);
        const bg = el.getAttribute("bgcolor");
        if (bg && !st.bg) st.bg = cssColor(bg);
      }
    }
    /** A small JSON attribute (Google Sheets' data-sheets-value, data-sheets-numberformat) as an object, or null. Capped, never run. */
    function attrJson(el, name) {
      const t = el.getAttribute(name);
      if (!t || t.length > 2000) return null;
      try { const o = JSON.parse(t); return o && typeof o === "object" && !Array.isArray(o) ? o : null; } catch { return null; }
    }
    const RX_RAWNUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d{1,3})?$/;
    const SHEETS_FMT_TYPE = { 1: "text", 3: "pct", 4: "usd", 5: "date", 6: "time", 7: "datetime", 8: "sci" };
    /** The value a source app stored under the shown text: Excel's x:num, or a number in Google Sheets' data-sheets-value. */
    function cellNumber(td) {
      const x = td.getAttribute("x:num");
      if (x && x.length <= 64 && RX_RAWNUM.test(x.trim())) { const n = Number(x.trim()); if (Number.isFinite(n)) return n; }
      const o = attrJson(td, "data-sheets-value");
      if (o && o[1] === 3 && typeof o[3] === "number" && Number.isFinite(o[3])) return o[3];
      return undefined;
    }
    /** Google Sheets' number format on a cell: its pattern, else its type. undefined when there is none, null when unknown. */
    function sheetsFormat(td) {
      const o = attrJson(td, "data-sheets-numberformat");
      if (!o) return undefined;
      const byCode = typeof o[2] === "string" ? fmtFromCode(o[2]) : null;
      return byCode || SHEETS_FMT_TYPE[o[1]] || null;
    }
    /** The clipboard's first <table> as { rows: text[][], styles: (style|null)[][], merges: [{ r0, c0, r1, c1 }] } (block-relative), or null.
     *  fmts[r][c] is a number format the source app gave the cell (null: none, or none this editor has); nums[r][c] its raw number. */
    function parseHtmlClip(html) {
      if (typeof html !== "string" || html.length > HTML_PASTE.chars) return null;
      let doc;
      try { doc = new DOMParser().parseFromString(html, "text/html"); } catch { return null; }
      const table = doc.querySelector("table");
      if (!table) return null;
      const rules = classRules(doc);
      const trs = [...table.rows];
      const rows = [], looks = [], merges = [], fmts = [], nums = [];
      const taken = new Set();
      let cells = 0, nr = 0;
      const at = (arr, r) => (arr[r] = arr[r] || []);
      for (let r = 0; r < trs.length; r++) {
        let c = 0;
        at(rows, r); at(looks, r);
        for (const td of trs[r].cells) {
          while (taken.has(key(r, c)) && c < MAXC) c++;
          if (c >= MAXC) break;
          const num = (n) => { const v = parseInt(td.getAttribute(n) || "1", 10); return Number.isFinite(v) && v > 0 ? Math.min(HTML_PASTE.span, v) : 1; };
          const cs = num("colspan"), rs = num("rowspan");
          cells += cs * rs;
          if (cells > HTML_PASTE.cells) return null; // too big to read the formatting: the plain text is pasted instead
          for (const br of td.querySelectorAll("br")) br.replaceWith("\n");
          const text = (td.textContent || "").replace(/\u00a0/g, " ").replace(/^\s+|\s+$/g, "");
          // the look: the cell, then a single element that holds all of its text (<b>, <span style>, <font class>)
          const st = { b: 0, i: 0, u: 0, sk: 0, wr: 0, al: "", va: "", fg: "", bg: "", sz: 0, bt: 0, br: 0, bb: 0, bl: 0, kt: "", kr: "", kb: "", kl: "", nf: undefined };
          applyElement(st, td, rules);
          const gf = sheetsFormat(td);
          if (gf !== undefined) st.nf = gf;
          let el = td;
          for (let d = 0; d < HTML_PASTE.depth && el.children.length === 1 && text && (el.children[0].textContent || "").trim() === (el.textContent || "").trim(); d++) {
            el = el.children[0];
            applyElement(st, el, rules);
          }
          const rawNum = cellNumber(td);
          for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs && cc < MAXC; cc++) {
            taken.add(key(rr, cc));
            at(rows, rr)[cc] = rr === r && cc === c ? text : "";
            at(looks, rr)[cc] = st;
            at(fmts, rr)[cc] = st.nf ? normFmt(st.nf) || null : null;
            if (rr === r && cc === c && rawNum !== undefined) at(nums, rr)[cc] = rawNum;
          }
          if (cs > 1 || rs > 1) merges.push({ r0: r, c0: c, r1: r + rs - 1, c1: Math.min(MAXC - 1, c + cs - 1) });
          nr = Math.max(nr, r + rs);
          c += cs;
        }
      }
      if (!nr) return null;
      for (let r = 0; r < nr; r++) { at(rows, r); at(looks, r); }
      // Google Sheets marks every cell "vertical-align: bottom": a value every cell shares is the source's default, not a choice.
      const all = looks.flat().filter(Boolean);
      if (all.length && all.every((x) => x.va === "b")) for (const x of all) x.va = "";
      const memo = new Map();
      const styles = looks.map((row) => Array.from(row, (x) => {
        if (!x) return null;
        if (memo.has(x)) return memo.get(x);
        const s = style({ ...x, fmt: "", bd: bdOf(x.bt, x.br, x.bb, x.bl), bk: bkOf(bdKeep(x.kt, x.fg), bdKeep(x.kr, x.fg), bdKeep(x.kb, x.fg), bdKeep(x.kl, x.fg)) });
        memo.set(x, s);
        return s;
      }));
      const styled = merges.length > 0 || styles.some((row) => row.some(Boolean));
      return { rows: rows.map((row) => Array.from(row, (t) => (t === undefined ? "" : t))), styles, merges, styled, fmts, nums };
    }
    function pasteData(text, html) {
      const sh = S.cur;
      if (!sh) return;
      const clip = S.clip;
      if (clip && normEol(text) === normEol(clip.tsv)) return pasteInternal(clip);
      const hc = html && /<table/i.test(html) ? parseHtmlClip(html) : null;
      const m = (hc && hc.rows) || (text ? parseTsv(text) : null);
      if (!m || !m.length) return;
      const nr = m.length, nc = maxOf(m.map((r) => r.length));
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
          // a number format from the source app (mso-number-format, data-sheets-numberformat) that this editor has
          const nf = hc && hc.fmts[i] ? hc.fmts[i][j] || null : null;
          const raw = hc && hc.nums[i] ? hc.nums[i][j] : undefined;
          let a;
          if (nf === "text") a = { v: t === "" ? null : t, f: null };
          else {
            a = inputToCell(sh, r, c, t);
            // the source's own number replaces the rounded text it shows, when the format is known or the text is a number too
            if (raw !== undefined && !a.f && (nf || typeof a.v === "number")) a.v = raw;
          }
          if (hc && hc.styled) {
            // formatted cells bring their look and replace the one underneath; the number format is the source's when it
            // has one this editor knows, else the sheet's
            const st0 = "s" in a ? a.s : sh.styleAt(r, c);
            a.s = style({ ...((hc.styles[i] && hc.styles[i][j]) || {}), fmt: nf || (st0 && st0.fmt) || "" });
          } else if (nf) a.s = style({ ...(("s" in a ? a.s : sh.styleAt(r, c)) || {}), fmt: nf });
          items.push({ r, c, a });
        }
      // merged cells (colspan / rowspan) come with the paste and replace any under it; all of it is one undo step
      let mergeOpt;
      if (hc && hc.styled) {
        const bx = { r0: s.r0, c0: s.c0, r1: Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), c1: Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1) };
        const hit = (g) => g.r0 <= bx.r1 && g.r1 >= bx.r0 && g.c0 <= bx.c1 && g.c1 >= bx.c0;
        if (hc.merges.length || sh.merges.some(hit)) {
          const next = sh.merges.filter((g) => !hit(g));
          for (let tr = 0; tr < tile[0]; tr++) for (let tc = 0; tc < tile[1]; tc++) for (const g of hc.merges) {
            const q = { r0: s.r0 + tr * nr + g.r0, c0: s.c0 + tc * nc + g.c0, r1: s.r0 + tr * nr + g.r1, c1: s.c0 + tc * nc + g.c1 };
            if (q.r1 < MAXR && q.c1 < MAXC) next.push(q);
          }
          const after = cleanMerges(next).list;
          if (!sameMerges(after, sh.merges)) mergeOpt = { merges: { sh, before: sh.merges, after } };
        }
      }
      editCells(sh, items, "Paste", mergeOpt);
      setSel(s.r0, s.c0, Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1), { scroll: false });
      if (cut) toast("Part of the paste fell outside the sheet and was left out.", "warn");
    }
    /** Notes go with copied cells: the block's notes land on the pasted cells (replacing the notes under it), and a cut takes them
     *  away from where they were. Part of the paste's undo step. */
    function pasteNotes(clip, src, sh, s, tile) {
      const cn = clip.notes || [];
      if (!cn.length) return;
      const nr = clip.rows.length, nc = clip.nc;
      const bx = { r0: s.r0, c0: s.c0, r1: Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), c1: Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1) };
      const want = new Map();
      for (const k of sh.notes.keys()) { const r = keyR(k), c = keyC(k); if (r >= bx.r0 && r <= bx.r1 && c >= bx.c0 && c <= bx.c1) want.set(k, null); }
      let room = NOTE_MAX - sh.notes.size;
      for (let tr = 0; tr < tile[0]; tr++) for (let tc = 0; tc < tile[1]; tc++) for (const [i, j, t] of cn) {
        const r = s.r0 + tr * nr + i, c = s.c0 + tc * nc + j;
        if (r >= MAXR || c >= MAXC) continue;
        const k = key(r, c);
        if (!sh.notes.has(k)) { if (room <= 0) continue; room--; }
        want.set(k, t);
      }
      const changes = [];
      if (clip.cut && src) for (const [i, j] of cn) { const k = key(clip.rows[i], clip.c0 + j); if (src === sh && want.has(k)) continue; if (src.notes.has(k)) changes.push([src, k, src.notes.get(k), null]); }
      for (const [k, t] of want) { const b = sh.notes.has(k) ? sh.notes.get(k) : null; if (b !== t) changes.push([sh, k, b, t]); }
      if (!changes.length) return;
      const put = (after) => {
        for (const [x, k, b, a] of changes) { const v = after ? a : b; if (v) x.notes.set(k, v); else x.notes.delete(k); x._used = null; markDirty(x, "meta"); }
        if (S.cur) { refreshCellUi(); redraw(); }
      };
      put(true);
      const e = hist.list[hist.i];
      if (e) { const u = e.undo, re = e.redo; e.undo = () => { put(false); u(); }; e.redo = () => { re(); put(true); }; }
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
      // merged cells: the pasted block brings its own, and replaces any that sat under it
      let mergeOpt = null;
      {
        const bx = { r0: s.r0, c0: s.c0, r1: Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), c1: Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1) };
        const hit = (m) => m.r0 <= bx.r1 && m.r1 >= bx.r0 && m.c0 <= bx.c1 && m.c1 >= bx.c0;
        const cm = clip.merges || [];
        const contiguous = clip.rows.every((r, i) => r === clip.r0 + i);
        const fromHere = clip.cut && src === sh;
        const inSrc = (m) => m.r0 >= clip.r0 && m.r1 <= clip.r0 + nr - 1 && m.c0 >= clip.c0 && m.c1 <= clip.c0 + nc - 1;
        if (sh.merges.some(hit) || (cm.length && contiguous) || (fromHere && sh.merges.some(inSrc))) {
          const next = sh.merges.filter((m) => !hit(m) && !(fromHere && inSrc(m)));
          if (contiguous) for (let tr = 0; tr < tile[0]; tr++) for (let tc = 0; tc < tile[1]; tc++) for (const m of cm) {
            const q = { r0: s.r0 + tr * nr + m.r0, c0: s.c0 + tc * nc + m.c0, r1: s.r0 + tr * nr + m.r1, c1: s.c0 + tc * nc + m.c1 };
            if (q.r1 < MAXR && q.c1 < MAXC) next.push(q);
          }
          const after = cleanMerges(next).list;
          if (!sameMerges(after, sh.merges)) mergeOpt = { merges: { sh, before: sh.merges, after } };
        }
      }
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
        editCells(sh, items, "Move cells", mergeOpt);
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
      } else editCells(sh, items, clip.cut ? "Move cells" : "Paste", mergeOpt);
      pasteNotes(clip, src, sh, s, tile);
      if (clip.cut) { S.clip = null; }
      setSel(s.r0, s.c0, Math.min(MAXR - 1, s.r0 + nr * tile[0] - 1), Math.min(MAXC - 1, s.c0 + nc * tile[1] - 1), { scroll: false });
    }

    /* ------------------------------------------------ fill (Ctrl+D, Ctrl+R, the fill handle) */
    /** What dragging the fill handle continues: numbers and dates by their step (a single date by a day, whole months by months),
     *  month and day names, Q1 to Q4, and text that ends in a number ("Item 1", "Week 07"). A function k -> value, or null to repeat. */
    function seriesOf(vals, fmts) {
      const n = vals.length;
      if (vals.every((x) => typeof x === "number")) {
        const date = fmts.every((f) => isDateFmt(f));
        if (n === 1) return date ? (k) => vals[0] + k : null;
        if (date) {
          const ps = vals.map(serialParts);
          if (ps.every((p) => p && p.d === ps[0].d)) {
            const mi = ps.map((p) => p.y * 12 + p.m - 1), dm = mi[1] - mi[0];
            if (dm !== 0 && mi.every((m, i) => !i || m - mi[i - 1] === dm)) {
              const frac = vals[0] - Math.floor(vals[0]);
              return (k) => { const t = Date.UTC(ps[0].y, ps[0].m - 1 + dm * k, 1); const last = new Date(Date.UTC(ps[0].y, ps[0].m + dm * k, 0)).getUTCDate(); const d = new Date(t); return (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), Math.min(ps[0].d, last)) - EPOCH) / 86400000 + frac; };
            }
          }
        }
        const d = vals[1] - vals[0];
        if (vals.every((x, i) => i === 0 || Math.abs(x - vals[i - 1] - d) < 1e-9 * Math.max(1, Math.abs(d)))) return (k) => Number((vals[0] + d * k).toPrecision(15));
        return null;
      }
      if (!vals.every((x) => typeof x === "string" && x.length <= 200)) return null;
      const stepOf = (idx, len) => {
        if (n === 1) return 1;
        const d = (((idx[1] - idx[0]) % len) + len) % len;
        return idx.every((x, i) => !i || (((x - idx[i - 1]) % len) + len) % len === d) && d ? d : null;
      };
      const caseOf = (s) => (s === s.toUpperCase() ? "u" : s === s.toLowerCase() ? "l" : "t");
      const inCase = (s, c) => (c === "u" ? s.toUpperCase() : c === "l" ? s.toLowerCase() : s);
      for (const list of [MONTH_NAMES, DAY_NAMES]) {
        const idx = vals.map((v) => { const t = v.trim().toLowerCase(); return list.findIndex((nm) => nm.toLowerCase() === t || (t.length === 3 && nm.slice(0, 3).toLowerCase() === t)); });
        if (!idx.every((i) => i >= 0)) continue;
        const d = stepOf(idx, list.length);
        if (d === null) return null;
        const short = vals[0].trim().length === 3, c = caseOf(vals[0].trim());
        return (k) => { const nm = list[(((idx[0] + d * k) % list.length) + list.length) % list.length]; return inCase(short ? nm.slice(0, 3) : nm, c); };
      }
      const q = vals.map((v) => /^(q|qtr|quarter ?)([1-4])$/i.exec(v.trim()));
      if (q.every((m) => m && m[1].toLowerCase() === q[0][1].toLowerCase())) {
        const d = stepOf(q.map((m) => +m[2] - 1), 4);
        if (d === null) return null;
        return (k) => q[0][1] + (((((+q[0][2] - 1 + d * k) % 4) + 4) % 4) + 1);
      }
      const m = vals.map((v) => /^([\s\S]*?)(\d{1,15})(\D*)$/.exec(v));
      if (m.every((x) => x && x[1] === m[0][1] && x[3] === m[0][3]) && (m[0][1] || m[0][3])) {
        const ns = m.map((x) => +x[2]), d = n === 1 ? 1 : ns[1] - ns[0];
        if (!ns.every((x, i) => !i || x - ns[i - 1] === d)) return null;
        const w = m[0][2].length, pad = m[0][2].length > 1 && m[0][2][0] === "0";
        return (k) => { const x = Math.abs(ns[0] + d * k); return m[0][1] + (pad ? String(x).padStart(w, "0") : String(x)) + m[0][3]; };
      }
      return null;
    }
    function fillInto(src, dst, label, o) {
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
        // The fill handle continues a series (seriesOf); fill down and right (Ctrl+D, Ctrl+R) copy, as in Excel.
        const gen = o && o.series && cells.every((x) => !x.s.f && x.s.v !== null) ? seriesOf(cells.map((x) => x.s.v), cells.map((x) => { const st = sh.styleAt(x.r, x.c); return (st && st.fmt) || ""; })) : null;
        const lo = vertical ? dst.r0 - src.r0 : dst.c0 - src.c0, hi = vertical ? dst.r1 - src.r0 : dst.c1 - src.c0;
        for (let k = lo; k <= hi; k++) {
          if (k >= 0 && k < n) continue;
          const [r, c] = at(k);
          if (vertical && !isShown(r)) continue;
          const from = cells[((k % n) + n) % n];
          const a = { s: from.s.s };
          if (from.s.f) { a.f = shiftFormula(from.s.f, r - from.r, c - from.c); a.v = null; }
          else if (gen) { a.v = gen(k); a.f = null; }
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
      const sh = S.cur;
      // merged ranges and file-set row heights move with rows and columns; undo puts them back as they were
      const meta = { merges: sh.merges, rowBase: new Map(sh.rowBase), rowSt: new Map(sh.rowSt), colSt: new Map(sh.colSt), fz: [sh.freeze, sh.freezeC], hid: [sh.hiddenR, sh.hiddenC], rules: [sh.cf, sh.dv], notes: sh.notes, charts: sh.charts, pv: book.sheets.map((x) => [x, x.pivots]), out: [sh.outR, sh.outC] };
      let state = doIt();
      refitAll(sh);
      book.recalc(null);
      markDirty(S.cur, "all");
      S.refilter = true;
      pushHist({
        label, size: 1000, sheetId: sh.id, sel: before, selAfter: sel,
        undo: () => { undoIt(state); sh.setMerges(meta.merges); sh.rowBase = new Map(meta.rowBase); sh.rowSt = new Map(meta.rowSt); sh.colSt = new Map(meta.colSt); [sh.freeze, sh.freezeC] = meta.fz; [sh.hiddenR, sh.hiddenC] = meta.hid; [sh.cf, sh.dv] = meta.rules; sh.notes = meta.notes; sh.charts = meta.charts; for (const [x, l] of meta.pv) x.pivots = l; [sh.outR, sh.outC] = meta.out; sh._used = null; S._wDirty = true; refitAll(sh); book.recalc(null); markDirty(sh, "all"); S.refilter = true; },
        redo: () => { state = doIt(); refitAll(sh); book.recalc(null); markDirty(sh, "all"); S.refilter = true; },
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
        if (st.filterBefore && sh.filter) { sh.filter.cols = st.filterBefore.cols; sh.filter.conds = st.filterBefore.conds; }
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
    /** Sort by one column (col, asc) or by several: col is then [{ c, asc }], the first deciding, the next breaking ties. */
    function sortBy(col, asc, header) {
      const sh = S.cur;
      const ks = (Array.isArray(col) ? col : [{ c: col, asc }]).filter((k) => Number.isInteger(k.c) && k.c >= 0 && k.c < MAXC).slice(0, 8);
      if (!ks.length) return;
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
      const crossing = sh.merges.find((m) => m.r1 >= r0 && m.r0 <= r1);
      if (crossing) { toast(`Sorting needs cells that are not merged, and ${a1(crossing.r0, crossing.c0)}:${a1(crossing.r1, crossing.c1)} is. Unmerge it first (Merge cells, then Unmerge), then sort.`, "warn"); return; }
      if (r0 > 1 || r1 < u.rows - 1) ui.live.textContent = `Sorted rows ${r0 + 1} to ${r1 + 1}.`;
      const idx = [];
      for (let r = r0; r <= r1; r++) idx.push(r);
      const keys = new Map();
      for (const r of idx) keys.set(r, ks.map((k) => sh.get(r, k.c)));
      idx.sort((x, y) => {
        const A = keys.get(x), B = keys.get(y);
        for (let i = 0; i < ks.length; i++) {
          const ka = A[i], kb = B[i];
          const ea = ka === null || ka === "", eb = kb === null || kb === "";
          if (ea || eb) { if (ea && eb) continue; return ea ? 1 : -1; }
          const k = sortCmp(ka, kb);
          if (k) return ks[i].asc ? k : -k;
        }
        return x - y;
      });
      const inv = new Array(idx.length);
      idx.forEach((old, i) => { inv[old - r0] = r0 + i; });
      let rw = null;
      const what = ks.length > 1 ? `Sort by ${ks.map((k) => colName(k.c)).join(", ")}` : `Sort ${ks[0].asc ? "A to Z" : "Z to A"} by ${colName(ks[0].c)}`;
      structural(what, () => (rw = book.permuteRows(sh, r0, idx)), () => { book.permuteRows(sh, r0, inv); book.restoreSrc(rw, "before"); }, [r0, ks[0].c, r0, ks[0].c]);
    }
    /** The rows on show: those the filter keeps and that are not hidden. sh.view lists them up to sh.vBase; every row from there shows. */
    /** A test for one column's condition: (r) -> whether the row passes. Top/bottom and average look at the column's numbers. */
    function fcondTest(sh, c, cond, rows) {
      const raw = (r) => { const v = sh.get(r, c); return isErr(v) ? null : v; };
      const text = (r) => { const st = sh.styleAt(r, c); return fmtValue(sh.get(r, c), st && st.fmt).toLowerCase(); };
      const num = (x) => { if (typeof x === "number") return x; const p = parseInput(String(x).trim(), true); return p && typeof p.v === "number" ? p.v : null; };
      const op = cond.op;
      if (op === "empty") return (r) => { const v = raw(r); return v === null || v === ""; };
      if (op === "notEmpty") return (r) => { const v = raw(r); return v !== null && v !== ""; };
      if (["contains", "notContains", "begins", "ends", "exact"].includes(op)) {
        const q = String(cond.a).toLowerCase();
        return (r) => { const t = text(r); return op === "contains" ? t.includes(q) : op === "notContains" ? !t.includes(q) : op === "begins" ? t.startsWith(q) : op === "ends" ? t.endsWith(q) : t === q; };
      }
      if (["top", "bottom", "above", "below"].includes(op)) {
        const nums = [];
        for (let r = 1; r < rows; r++) { const v = raw(r); if (typeof v === "number") nums.push(v); }
        if (!nums.length) return () => false;
        if (op === "above" || op === "below") { const avg = nums.reduce((a, x) => a + x, 0) / nums.length; return (r) => { const v = raw(r); return typeof v === "number" && (op === "above" ? v > avg : v < avg); }; }
        nums.sort((x, y) => (op === "top" ? y - x : x - y));
        const cut = nums[Math.min(nums.length, cond.a) - 1];
        return (r) => { const v = raw(r); return typeof v === "number" && (op === "top" ? v >= cut : v <= cut); };
      }
      const a = num(cond.a), b = cond.b !== undefined ? num(cond.b) : null;
      if (a === null || ((op === "between" || op === "notBetween") && b === null)) {
        // not numbers: compare as text
        const qa = String(cond.a).toLowerCase();
        return (r) => { const t = text(r); return op === "eq" ? t === qa : op === "ne" ? t !== qa : op === "gt" ? t > qa : op === "ge" ? t >= qa : op === "lt" ? t < qa : op === "le" ? t <= qa : false; };
      }
      const lo = Math.min(a, b === null ? a : b), hi = Math.max(a, b === null ? a : b);
      return (r) => {
        const v = raw(r);
        if (typeof v !== "number") return op === "ne" || op === "notBetween";
        return op === "gt" ? v > a : op === "ge" ? v >= a : op === "lt" ? v < a : op === "le" ? v <= a : op === "eq" ? v === a : op === "ne" ? v !== a : op === "between" ? v >= lo && v <= hi : v < lo || v > hi;
      };
    }
    const filterOn = (f) => !!f && ([...f.cols.values()].some((s) => s.size) || !!(f.conds && f.conds.size));
    function applyFilter(sh) {
      const hasF = filterOn(sh.filter), hid = sh.hiddenR;
      if (!hasF && !hid.size) { sh.view = null; sh.vBase = 0; return; }
      const u = sh.used();
      let maxH = -1;
      for (const r of hid) if (r > maxH) maxH = r;
      const base = Math.max(hasF ? Math.max(1, u.rows) : 0, maxH + 1);
      const out = [];
      const tests = hasF ? [...sh.filter.cols].filter(([, s]) => s.size) : [];
      const ctests = hasF && sh.filter.conds ? [...sh.filter.conds].map(([c, cond]) => fcondTest(sh, c, cond, u.rows)) : [];
      for (let r = 0; r < base; r++) {
        if (hid.size && hid.has(r)) continue;
        if (hasF && r >= 1 && r < u.rows) {
          let ok = true;
          for (const [c, hidden] of tests) { const st = sh.styleAt(r, c); const t = fmtValue(sh.get(r, c), st && st.fmt); if (hidden.has(t)) { ok = false; break; } }
          if (ok) for (const t of ctests) if (!t(r)) { ok = false; break; }
          if (!ok) continue;
        }
        out.push(r);
      }
      sh.view = Int32Array.from(out);
      sh.vBase = base;
      if (sh === S.cur && !isShown(S.ar)) { const i = nearestShown(S.ar, 1); const r = dispToRow(i); S.ar = S.er = r; }
    }
    function setHidden(sh, axis, next, label) {
      const before = axis === "r" ? sh.hiddenR : sh.hiddenC;
      const put = (set) => {
        if (axis === "r") { sh.hiddenR = set; applyFilter(sh); } else sh.hiddenC = set;
        S._wDirty = true; markDirty(sh, "meta"); sheetDims(); if (sh === S.cur) { redraw(); refreshCellUi(); }
      };
      put(next);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(next) });
      afterChange();
    }
    /* ------------------------------------------------ grouped rows and columns (outline) */
    /** Change a sheet's outline (and, with it, which rows or columns are hidden) as one undo step. */
    function setOutline(sh, axis, next, label, hidNext) {
      const before = axis === "r" ? sh.outR : sh.outC;
      const hidBefore = axis === "r" ? sh.hiddenR : sh.hiddenC;
      const hidAfter = hidNext || hidBefore;
      const put = (m, hid) => {
        if (axis === "r") { sh.outR = m; sh.hiddenR = hid; applyFilter(sh); } else { sh.outC = m; sh.hiddenC = hid; }
        S._wDirty = true; markDirty(sh, "meta"); sheetDims(); if (sh === S.cur) { redraw(); refreshCellUi(); }
      };
      put(next, hidAfter);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before, hidBefore), redo: () => put(next, hidAfter) });
      afterChange();
    }
    /** Group (d = 1) or ungroup (d = -1) the selected rows or columns: one level deeper or shallower, as in Excel (Alt+Shift+→ and ←). */
    function groupSel(axis, d) {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const s = selRange();
      const max = axis === "r" ? MAXR : MAXC;
      const lo = axis === "r" ? s.r0 : s.c0;
      let hi = axis === "r" ? s.r1 : s.c1;
      // the whole sheet along this axis: its used part
      if (hi >= max - 1) { const u = sh.used(); hi = Math.max(lo, (axis === "r" ? u.rows : u.cols) - 1); }
      const cap = axis === "r" ? ROWCOL.rows : 2000;
      if (hi - lo + 1 > cap) { toast(`That is more than ${cap.toLocaleString("en-US")} ${axis === "r" ? "rows" : "columns"} to group. Select fewer.`, "warn"); return; }
      const cur = axis === "r" ? sh.outR : sh.outC, hid = axis === "r" ? sh.hiddenR : sh.hiddenC;
      const next = new Map(cur);
      let changed = 0;
      for (let i = lo; i <= hi; i++) { const v = next.get(i) || 0, w = clamp(v + d, 0, OUTLINE_MAX); if (w !== v) { changed++; if (w) next.set(i, w); else next.delete(i); } }
      const what = axis === "r" ? (hi > lo ? "rows" : "row") : (hi > lo ? "columns" : "column");
      if (!changed) { toast(d > 0 ? `Groups go ${OUTLINE_MAX} levels deep at most.` : `There is no group in the selected ${what}.`, "info"); return; }
      // ungrouping a folded group shows its rows again (nothing else could)
      let hidNext = null;
      if (d < 0 && hid.size) {
        const show = new Set();
        for (const q of outGroups(cur).list) if (q.b >= lo && q.a <= hi && groupFolded(hid, q)) for (let i = Math.max(lo, q.a); i <= Math.min(hi, q.b); i++) if ((next.get(i) || 0) < q.lv) show.add(i);
        if (show.size) hidNext = new Set([...hid].filter((i) => !show.has(i)));
      }
      setOutline(sh, axis, next, `${d > 0 ? "Group" : "Ungroup"} ${what}`, hidNext);
      ui.live.textContent = `${d > 0 ? "Grouped" : "Ungrouped"} ${axis === "r" ? `rows ${lo + 1} to ${hi + 1}` : `columns ${colName(lo)} to ${colName(hi)}`}.`;
    }
    /** Fold a group (hide its rows or columns) or open it (show them, with the groups inside it). */
    function toggleGroup(axis, q) {
      const sh = S.cur;
      if (!sh || !q) return;
      if (S.editing) commitEdit(0, 0);
      const hid = axis === "r" ? sh.hiddenR : sh.hiddenC;
      const folded = groupFolded(hid, q);
      const cap = axis === "r" ? ROWCOL.rows : 2000;
      if (!folded && hid.size + (q.b - q.a + 1) > cap) { toast(`A sheet hides at most ${cap.toLocaleString("en-US")} ${axis === "r" ? "rows" : "columns"}.`, "warn"); return; }
      const set = new Set(hid);
      for (let i = q.a; i <= q.b; i++) { if (folded) set.delete(i); else set.add(i); }
      setOutline(sh, axis, axis === "r" ? sh.outR : sh.outC, folded ? "Expand group" : "Collapse group", set);
      if (!folded) {
        // the active cell moves off what was folded, to the summary row or column
        if (axis === "r" && S.ar >= q.a && S.ar <= q.b) setSel(Math.min(MAXR - 1, q.b + 1), S.ac);
        if (axis === "c" && S.ac >= q.a && S.ac <= q.b) setSel(S.ar, Math.min(MAXC - 1, q.b + 1));
      }
      ui.live.textContent = `${folded ? "Expanded" : "Collapsed"} the group of ${axis === "r" ? `rows ${q.a + 1} to ${q.b + 1}` : `columns ${colName(q.a)} to ${colName(q.b)}`}.`;
    }
    /** Fold or open every group on the sheet (rows and columns), one undo step each axis. */
    function foldAll(fold) {
      const sh = S.cur;
      if (!sh) return;
      for (const axis of ["r", "c"]) {
        const og = outGroups(axis === "r" ? sh.outR : sh.outC);
        if (!og.list.length) continue;
        const hid = axis === "r" ? sh.hiddenR : sh.hiddenC;
        const set = new Set(hid);
        for (const q of og.list) if (q.lv === 1) for (let i = q.a; i <= q.b; i++) { if (fold) set.add(i); else set.delete(i); }
        if (set.size > (axis === "r" ? ROWCOL.rows : 2000)) { toast("That would hide more rows than a sheet can.", "warn"); continue; }
        setOutline(sh, axis, axis === "r" ? sh.outR : sh.outC, fold ? "Collapse all groups" : "Expand all groups", set);
      }
      if (fold) { if (sh.hiddenR.has(S.ar) || sh.hiddenC.has(S.ac)) { let r = S.ar, c = S.ac; while (r < MAXR - 1 && sh.hiddenR.has(r)) r++; while (c < MAXC - 1 && sh.hiddenC.has(c)) c++; setSel(r, c); } }
    }
    function setFilter(sh, next, label) {
      const copy = (f) => (f ? { cols: new Map([...f.cols].map(([c, s]) => [c, new Set(s)])), conds: new Map([...(f.conds || [])].map(([c, x]) => [c, { ...x }])) } : null);
      const before = copy(sh.filter), after = copy(next);
      const put = (f) => { sh.filter = copy(f); applyFilter(sh); markDirty(sh, "meta"); sheetDims(); };
      put(after);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(after) });
      afterChange();
      // after afterChange, which reads out the cell: how many rows the filter leaves
      {
        if (sh === S.cur && sh.filter) { const u = sh.used(), all = Math.max(0, u.rows - 1); const shown = sh.view ? [...sh.view].filter((r) => r >= 1 && r < u.rows).length : all; ui.live.textContent = filterOn(sh.filter) ? `Filter: showing ${shown.toLocaleString("en-US")} of ${all.toLocaleString("en-US")} rows.` : "Filter cleared: every row shows."; }
      }
    }

    /* ------------------------------------------------ commands (toolbar, menus, keys) */
    function styleRange(fn, label) {
      const sh = S.cur;
      if (!sh) return;
      const s = targetRange();
      // whole columns (or whole rows) selected: the column (row) keeps the look, so cells below the data and new ones get it, and nothing is made for them
      const raw = selRange();
      const wholeCols = raw.r0 === 0 && raw.r1 >= MAXR - 1, wholeRows = !wholeCols && raw.c0 === 0 && raw.c1 >= MAXC - 1;
      const rowcol = [];
      if (wholeCols || wholeRows) {
        const axis = wholeCols ? "c" : "r", lo = wholeCols ? raw.c0 : raw.r0, hi = wholeCols ? raw.c1 : raw.r1;
        const map = wholeCols ? sh.colSt : sh.rowSt, cap = wholeCols ? ROWCOL.cols : ROWCOL.rows;
        if (hi - lo + 1 > cap) toast(`That is more than ${cap.toLocaleString("en-US")} ${wholeCols ? "columns" : "rows"}. Select fewer.`, "warn");
        else for (let i = lo; i <= hi; i++) { const cur = map.get(i) || null; const nx = style(fn(cur || {})); if (nx !== cur) rowcol.push({ axis, i, b: cur, a: nx }); }
      }
      const items = [];
      for (let r = s.r0; r <= s.r1; r++) {
        if (!isShown(r)) continue;
        for (let c = s.c0; c <= s.c1; c++) {
          // under a whole-column look only cells with a look of their own, or inside a styled row, need an edit; the rest follow the column
          if (wholeCols && !sh.st.has(key(r, c)) && !sh.rowSt.has(r)) continue;
          if (wholeRows && !sh.st.has(key(r, c))) continue;
          const cur = sh.styleAt(r, c); const nx = style(fn(cur || {})); if (nx !== cur) items.push({ r, c, a: { s: nx } });
        }
        if (items.length > 3_000_000) break;
      }
      editCells(sh, items, label, rowcol.length ? { rowcol } : undefined);
    }
    /* ------------------------------------------------ borders and merged cells */
    const BORDER_LABELS = { all: "All borders", outer: "Outer borders", inner: "Inner borders", top: "Top border", bottom: "Bottom border", left: "Left border", right: "Right border", diagup: "Diagonal up", diagdown: "Diagonal down", none: "No borders" };
    /** Lines in the chosen style (thin unless another is picked) and colour (the text colour, black when there is none, unless a colour is chosen). A line shared with a
     *  styled or selected neighbour is set on both cells, so "No borders" also clears the neighbour's side of it. */
    function applyBorders(kind, lineArg, colorArg) {
      const sh = S.cur;
      if (!sh || !BORDER_LABELS[kind]) return;
      const line = lineArg >= 1 && lineArg <= BD_MAX ? Math.trunc(lineArg) : S.bdLine;
      // the colour of the lines this step draws: the one given, else the one chosen in the menu; "" is the text colour
      const color = colorArg === undefined || colorArg === null ? S.bdColor : normHex(colorArg);
      if (S.editing) commitEdit(0, 0);
      const s = targetRange();
      if ((s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1) > 2_000_000) { toast("That is too many cells for one border step. Select fewer than 2 million cells.", "warn"); return; }
      const cells = new Map();
      const get = (r, c) => {
        const k = key(r, c);
        let e = cells.get(k);
        if (!e) {
          const st0 = sh.styleAt(r, c) || {}, cur = st0.bd || "";
          e = { r, c, bd: new Map(), bk: new Map() };
          for (const ch of BD_SIDES) { const n = bdLine(cur, ch); if (n) { e.bd.set(ch, n); const col = bkColor(st0.bk, ch); if (col) e.bk.set(ch, col); } }
          cells.set(k, e);
        }
        return e;
      };
      const OPP = { t: "b", b: "t", l: "r", r: "l" };
      const put = (r, c, side, on) => {
        if (r < 0 || c < 0 || r >= MAXR || c >= MAXC) return;
        const e = get(r, c);
        if (on) { e.bd.set(side, line); if (color) e.bk.set(side, color); else e.bk.delete(side); } else { e.bd.delete(side); e.bk.delete(side); }
        const nr = r + (side === "b" ? 1 : side === "t" ? -1 : 0), nc = c + (side === "r" ? 1 : side === "l" ? -1 : 0);
        if (!(nr >= 0 && nc >= 0 && nr < MAXR && nc < MAXC)) return;
        // Adding: copy the line to a neighbour only inside the selection or one that is already styled, so a border
        // on the edge of the data does not style (and export) the empty cell beyond it. Clearing clears both sides.
        const inSel = nr >= s.r0 && nr <= s.r1 && nc >= s.c0 && nc <= s.c1;
        if (on && !inSel && !sh.styleAt(nr, nc)) return;
        const n = get(nr, nc);
        if (on) { n.bd.set(OPP[side], line); if (color) n.bk.set(OPP[side], color); else n.bk.delete(OPP[side]); } else { n.bd.delete(OPP[side]); n.bk.delete(OPP[side]); }
      };
      // a diagonal belongs to its cell alone: it is set on every selected cell, or cleared when they all have it already
      const dsd = kind === "diagup" ? "u" : "d";
      let diagOn = kind === "diagup" || kind === "diagdown";
      if (diagOn) for (let r = s.r0; r <= s.r1 && diagOn; r++) { if (!isShown(r)) continue; for (let c = s.c0; c <= s.c1; c++) if (!bdLine((sh.styleAt(r, c) || {}).bd, dsd)) { diagOn = false; break; } }
      for (let r = s.r0; r <= s.r1; r++) {
        if (!isShown(r)) continue;
        for (let c = s.c0; c <= s.c1; c++) {
          const top = r === s.r0, bot = r === s.r1, left = c === s.c0, right = c === s.c1;
          if (kind === "diagup" || kind === "diagdown") { const e = get(r, c); if (diagOn) { e.bd.delete(dsd); e.bk.delete(dsd); } else { e.bd.set(dsd, line); if (color) e.bk.set(dsd, color); else e.bk.delete(dsd); } continue; }
          if (kind === "none") { for (const sd of "tbrl") put(r, c, sd, false); const e = get(r, c); for (const dg of "ud") { e.bd.delete(dg); e.bk.delete(dg); } continue; }
          if (kind === "all") { for (const sd of "tbrl") put(r, c, sd, true); continue; }
          if (kind === "outer") { if (top) put(r, c, "t", true); if (bot) put(r, c, "b", true); if (left) put(r, c, "l", true); if (right) put(r, c, "r", true); continue; }
          if (kind === "inner") { if (!top) put(r, c, "t", true); if (!bot) put(r, c, "b", true); if (!left) put(r, c, "l", true); if (!right) put(r, c, "r", true); continue; }
          if (kind === "top" && top) put(r, c, "t", true);
          else if (kind === "bottom" && bot) put(r, c, "b", true);
          else if (kind === "left" && left) put(r, c, "l", true);
          else if (kind === "right" && right) put(r, c, "r", true);
        }
      }
      const items = [];
      for (const e of cells.values()) {
        const cur = sh.styleAt(e.r, e.c);
        const nx = style({ ...(cur || {}), bd: bdOf(e.bd.get("t"), e.bd.get("r"), e.bd.get("b"), e.bd.get("l"), e.bd.get("u"), e.bd.get("d")), bk: bkOf(e.bk.get("t"), e.bk.get("r"), e.bk.get("b"), e.bk.get("l"), e.bk.get("u"), e.bk.get("d")) });
        if (nx !== cur) items.push({ r: e.r, c: e.c, a: { s: nx } });
      }
      if (!items.length) { ui.live.textContent = "Nothing to change."; return; }
      editCells(sh, items, BORDER_LABELS[kind]);
    }
    /** Change the merged cells (and clear the cells they cover) as one undo step. */
    function changeMerges(sh, items, next, label, sel) {
      const before = sh.merges;
      for (const it of items) it.b = snap(sh, it.r, it.c);
      const selBefore = [S.ar, S.ac, S.er, S.ec];
      const run = (which) => {
        if (items.length) applyCells(sh, items, which);
        sh.setMerges(which === "a" ? next : before);
        if (sh.hasFit) refitAll(sh);
        markDirty(sh, "meta");
      };
      run("a");
      pushHist({ label, size: items.length + 1, sheetId: sh.id, sel: selBefore, selAfter: sel, undo: () => run("b"), redo: () => run("a") });
      afterChange();
      if (sel) setSel(...sel);
    }
    function mergeCells(kind) {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const s = targetRange();
      const hit = sh.merges.filter((m) => m.r1 >= s.r0 && m.r0 <= s.r1 && m.c1 >= s.c0 && m.c0 <= s.c1);
      if (kind === "unmerge") {
        if (!hit.length) { toast("There are no merged cells in the selection.", "info"); return; }
        changeMerges(sh, [], sh.merges.filter((m) => !hit.includes(m)), "Unmerge cells", [s.r0, s.c0, s.r1, s.c1]);
        return;
      }
      const rows = s.r1 - s.r0 + 1, cols = s.c1 - s.c0 + 1;
      if (kind === "across" ? cols < 2 : rows * cols < 2) { toast(kind === "across" ? "Select at least two columns to merge across." : "Select two or more cells to merge.", "info"); return; }
      const news = [];
      if (kind === "across") for (let r = s.r0; r <= s.r1; r++) news.push({ r0: r, r1: r, c0: s.c0, c1: s.c1 });
      else news.push({ r0: s.r0, r1: s.r1, c0: s.c0, c1: s.c1 });
      const next = sh.merges.filter((m) => !hit.includes(m)).concat(news);
      const chk = cleanMerges(next);
      if (chk.dropped || chk.list.length !== next.length) { toast(`That is more merged cells than this editor handles (${MERGE_LIMIT.count.toLocaleString("en-US")} merged cells, ${MERGE_LIMIT.cells.toLocaleString("en-US")} cells in all). Merge a smaller area.`, "warn"); return; }
      // only the top-left cell of each merged cell keeps its content
      const clear = [];
      for (const n of news) for (let r = n.r0; r <= n.r1; r++) {
        const row = sh.rows[r];
        for (let c = n.c0; c <= n.c1; c++) {
          if (r === n.r0 && c === n.c0) continue;
          const v = row ? row[c] : undefined;
          if (sh.fx.has(key(r, c)) || (v !== undefined && v !== null && v !== "")) clear.push({ r, c, a: { v: null, f: null } });
        }
      }
      changeMerges(sh, clear, chk.list, kind === "across" ? "Merge across" : "Merge cells", [s.r0, s.c0, s.r1, s.c1]);
      if (clear.length) toast(`Kept the top-left value; ${plural(clear.length, "other value")} ${clear.length === 1 ? "was" : "were"} removed. Undo brings ${clear.length === 1 ? "it" : "them"} back.`, "info");
    }
    /** The Borders menu: which lines, then the line style new borders get (picking one keeps the menu open to choose the lines). */
    function borderItems(anchor) {
      return [
        { label: BORDER_LABELS.all, run: () => cmd.border("all") }, { label: BORDER_LABELS.outer, run: () => cmd.border("outer") }, { label: BORDER_LABELS.inner, run: () => cmd.border("inner") },
        { sep: true },
        { label: BORDER_LABELS.top, run: () => cmd.border("top") }, { label: BORDER_LABELS.bottom, run: () => cmd.border("bottom") }, { label: BORDER_LABELS.left, run: () => cmd.border("left") }, { label: BORDER_LABELS.right, run: () => cmd.border("right") },
        { sep: true },
        { label: BORDER_LABELS.diagup, run: () => cmd.border("diagup") }, { label: BORDER_LABELS.diagdown, run: () => cmd.border("diagdown") },
        { label: BORDER_LABELS.none, run: () => cmd.border("none") },
        { sep: true },
        ...BD_NAMES.slice(1).map((name, i) => ({ label: `${name} line`, line: i + 1, checked: S.bdLine === i + 1, run: () => { cmd.borderLine(i + 1); if (anchor && anchor.isConnected) openMenu(borderItems(anchor), { anchor }); } })),
        { sep: true },
        { label: `Border colour: ${bdColorName()}…`, colour: true, run: () => { if (S.cur) openPopover(paletteNode("bc", () => { closeMenu(); if (anchor && anchor.isConnected) openMenu(borderItems(anchor), { anchor }); }), { anchor, label: "Border colour" }, "ed-sheet-pop--pal"); } },
      ];
    }
    /** The name of the colour new borders get: a palette name, the hex, or "automatic" (the text colour). */
    function bdColorName() { if (!S.bdColor) return "automatic"; const hit = PALETTE.find(([, hex]) => hex === S.bdColor); return hit ? hit[0].toLowerCase() : S.bdColor; }
    function mergeItems() {
      const s = selRange();
      const any = S.cur.merges.some((m) => m.r1 >= s.r0 && m.r0 <= s.r1 && m.c1 >= s.c0 && m.c0 <= s.c1);
      return [
        { label: "Merge all", run: () => cmd.merge("all") },
        { label: "Merge across", run: () => cmd.merge("across") },
        { label: "Unmerge", disabled: !any, run: () => cmd.merge("unmerge") },
      ];
    }

    /* ------------------------------------------------ colours and the Format panel */
    // Swatches from the design tokens in their light-theme values (accent, danger, warning, success, info) plus neutrals, then a light tint of each.
    // They are written into the file as plain colours, so a sheet looks the same in either theme and in other programs.
    const PALETTE = [
      ["Black", "#000000"], ["Slate", "#5f6368"], ["Orange", "#c44400"], ["Red", "#c92f33"], ["Amber", "#d98e04"], ["Green", "#137d41"], ["Teal", "#0f8b8d"], ["Blue", "#1f6cb0"], ["Purple", "#6b46c1"], ["Pink", "#c2185b"],
      ["White", "#ffffff"], ["Light grey", "#e8eaed"], ["Light orange", "#fbe3d4"], ["Light red", "#fbd9da"], ["Light amber", "#fdefc8"], ["Light green", "#d5efdf"], ["Light teal", "#d0eeee"], ["Light blue", "#d6e6f5"], ["Light purple", "#e6dcf6"], ["Light pink", "#f8d7e6"],
    ];
    const curStyle = () => (S.cur && S.cur.styleAt(S.ar, S.ac)) || {};
    /** The decimal places the active cell shows, or null when its format has none (a date, a time, text). General shows what the number needs. */
    function shownDecimals() {
      const st = curStyle(), f = st.fmt;
      const d = fmtDecimals(f);
      if (d !== null) return d;
      if (fmtBase(f) !== "gen") return null;
      const v = S.cur ? S.cur.get(S.ar, S.ac) : null;
      if (typeof v !== "number") return 0;
      const m = /\.(\d+)(?:E|$)/.exec(fmtGeneral(v));
      return m ? Math.min(DEC_MAX, m[1].length) : 0;
    }
    /** A palette for "bg" (fill), "fg" (text) or "bc" (the colour new borders get): None or Automatic, 20 swatches, and a custom colour. */
    function paletteNode(kind, after) {
      const label = kind === "bg" ? "Fill colour" : kind === "bc" ? "Border colour" : "Text colour";
      const wrap = h("div", { class: "ed-sheet-pal", role: "group", "aria-label": label, dataset: { kind } });
      const pick = (hex) => { if (kind === "bg") cmd.fillColor(hex); else if (kind === "bc") cmd.borderColor(hex); else cmd.textColor(hex); if (after) after(hex); };
      const none = h("button", { type: "button", class: "ed-sheet-pal-none", dataset: { hex: "" }, onClick: () => pick("") }, h("i", { class: "ed-sheet-sw ed-sheet-sw--none", "aria-hidden": "true" }), h("span", { text: kind === "bg" ? "No fill" : kind === "bc" ? "Automatic (text colour)" : "Automatic" }));
      const grid = h("div", { class: "ed-sheet-pal-grid" });
      for (const [name, hex] of PALETTE) grid.append(h("button", { type: "button", class: "ed-sheet-sw", title: name, "aria-label": name, "aria-pressed": "false", style: { background: hex }, dataset: { hex }, onClick: () => pick(hex) }));
      const custom = h("input", { type: "color", class: "ed-sheet-pal-custom", "aria-label": `Custom ${label.toLowerCase()}`, value: "#c44400" });
      custom.addEventListener("change", () => pick(normHex(custom.value)));
      const hex = h("input", { type: "text", class: "ed-sheet-input ed-sheet-pal-hex", "aria-label": "Colour as #rrggbb", placeholder: "#rrggbb", maxlength: "7", spellcheck: "false", autocomplete: "off" });
      const useHex = () => { const v = normHex(hex.value); if (v) { pick(v); custom.value = v; } else if (hex.value.trim()) toast("Type a colour like #c44400.", "warn"); };
      hex.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); useHex(); } });
      hex.addEventListener("change", useHex);
      wrap.append(none, grid, h("div", { class: "ed-sheet-pal-cust" }, h("span", { text: "Custom" }), custom, hex));
      wrap.refresh = () => {
        const cur = (kind === "bc" ? S.bdColor : curStyle()[kind]) || "";
        for (const b of wrap.querySelectorAll("[data-hex]")) b.setAttribute("aria-pressed", String(b.dataset.hex === cur));
        if (cur) { custom.value = cur; hex.value = cur; } else hex.value = "";
      };
      wrap.refresh();
      return wrap;
    }
    /** A floating panel under a button, or a sheet at the bottom of a phone. Closes on Esc or a click outside, like a menu. */
    function openPopover(node, at, cls) {
      closeMenu();
      const phone = matchMedia("(max-width: 760px)").matches;
      const prevFocus = document.activeElement;
      const m = h("div", { class: `ed-sheet-menu ed-sheet-pop${phone ? " is-sheet" : ""}${cls ? " " + cls : ""}`, role: "dialog", "aria-label": at.label || "Options" }, node);
      m._restore = () => { if (prevFocus && prevFocus.isConnected && prevFocus.focus) prevFocus.focus({ preventScroll: true }); };
      root.append(m);
      menuEl = m;
      if (!phone) {
        const rr = root.getBoundingClientRect();
        const b = at.anchor.getBoundingClientRect();
        let x = b.left - rr.left, y = b.bottom - rr.top + 4;
        const mw = m.offsetWidth, mh = m.offsetHeight;
        if (x + mw > rr.width - 8) x = Math.max(8, rr.width - mw - 8);
        if (y + mh > rr.height - 8) y = Math.max(8, b.top - rr.top - mh - 4);
        m.style.left = `${x}px`; m.style.top = `${y}px`;
      }
      const first = m.querySelector("button:not(:disabled)");
      if (first && !TOUCH) first.focus({ preventScroll: true });
      return m;
    }
    function openPalette(kind, anchor) {
      if (!S.cur) return;
      openPopover(paletteNode(kind, () => closeMenu()), { anchor, label: kind === "bg" ? "Fill colour" : "Text colour" }, "ed-sheet-pop--pal");
    }
    /** Everything about how a cell looks, in one panel: the Format sheet on a phone, the "more" panel on desktop. */
    function openFormatPanel(anchor) {
      if (!S.cur) return;
      const refreshers = [];
      const act = (fn) => () => { fn(); refreshers.forEach((f) => f()); };
      const sec = (title, ...kids) => h("section", { class: "ed-sheet-fp-sec" }, h("h3", { text: title }), ...kids);
      const tog = (icon, label, get, run, cmdName) => {
        const b = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-fp-btn", title: label, "aria-label": label, "aria-pressed": "false", dataset: { cmd: cmdName }, onClick: act(run) }, ico(icon, 18), h("span", { text: label }));
        refreshers.push(() => b.setAttribute("aria-pressed", String(!!get(curStyle()))));
        return b;
      };
      const plain = (icon, label, run, cmdName) => h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-fp-btn", title: label, "aria-label": label, dataset: { cmd: cmdName }, onClick: act(run) }, icon ? ico(icon, 18) : null, h("span", { text: label }));
      const sizeSel = h("select", { class: "ed-sheet-input ed-sheet-fp-size", "aria-label": "Font size", title: "Font size" }, SIZES.map((n) => h("option", { value: String(n), text: n === DEFAULT_PT ? `${n} (default)` : String(n) })));
      sizeSel.addEventListener("change", act(() => cmd.size(+sizeSel.value)));
      refreshers.push(() => { const z = curStyle().sz || DEFAULT_PT; if (![...sizeSel.options].some((o) => +o.value === z)) sizeSel.append(h("option", { value: String(z), text: String(z) })); sizeSel.value = String(z); });
      const fmtSel = h("select", { class: "ed-sheet-input ed-sheet-fp-fmt", "aria-label": "Number format", title: "Number format" }, FORMATS.map(([v, l]) => h("option", { value: v, text: l })));
      fmtSel.addEventListener("change", act(() => cmd.format(fmtSel.value)));
      const decSel = h("select", { class: "ed-sheet-input ed-sheet-fp-dec", "aria-label": "Decimal places", title: "Decimal places", dataset: { cmd: "decimals" } }, Array.from({ length: DEC_MAX + 1 }, (_, i) => h("option", { value: String(i), text: i === 0 ? "0 (whole numbers)" : String(i) })));
      decSel.addEventListener("change", act(() => cmd.setDecimals(+decSel.value)));
      refreshers.push(() => { fmtSel.value = fmtMenuId(curStyle().fmt); const d = shownDecimals(); decSel.value = String(d === null ? 0 : d); decSel.disabled = d === null; });
      const bcPal = paletteNode("bc", () => refreshers.forEach((f) => f()));
      refreshers.push(() => bcPal.refresh());
      const lineSel = h("select", { class: "ed-sheet-input ed-sheet-fp-line", "aria-label": "Border line", title: "Border line", dataset: { cmd: "border-line" } }, BD_NAMES.slice(1).map((name, i) => h("option", { value: String(i + 1), text: name })));
      lineSel.addEventListener("change", () => cmd.borderLine(+lineSel.value));
      refreshers.push(() => { lineSel.value = String(S.bdLine); });
      const phone = matchMedia("(max-width: 760px)").matches;
      // the colour palettes are on the toolbar on a desktop; on a phone they live in this sheet
      const bgPal = phone ? paletteNode("bg", () => refreshers.forEach((f) => f())) : null, fgPal = phone ? paletteNode("fg", () => refreshers.forEach((f) => f())) : null;
      if (phone) refreshers.push(() => bgPal.refresh(), () => fgPal.refresh());
      const body = h("div", { class: "ed-sheet-fp", dataset: { panel: "format" } },
        phone ? h("div", { class: "ed-sheet-fp-head" }, h("b", { text: "Format" }), h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => closeMenu() }, "Done")) : null,
        sec("Text", h("div", { class: "ed-sheet-fp-row" },
          tog("bold", "Bold", (st) => st.b, () => cmd.bold(), "bold"), tog("italic", "Italic", (st) => st.i, () => cmd.toggle("i", "Italic"), "italic"),
          tog("underline", "Underline", (st) => st.u, () => cmd.toggle("u", "Underline"), "underline"), tog("strike", "Strikethrough", (st) => st.sk, () => cmd.toggle("sk", "Strikethrough"), "strike")),
          h("label", { class: "ed-sheet-fp-field" }, h("span", { text: "Size" }), sizeSel)),
        sec("Align", h("div", { class: "ed-sheet-fp-row" },
          tog("alignL", "Left", (st) => st.al === "l", () => cmd.align("l"), "al-l"), tog("alignC", "Center", (st) => st.al === "c", () => cmd.align("c"), "al-c"), tog("alignR", "Right", (st) => st.al === "r", () => cmd.align("r"), "al-r")),
          h("div", { class: "ed-sheet-fp-row" },
            tog("valT", "Top", (st) => st.va === "t", () => cmd.valign("t"), "va-t"), tog("valM", "Middle", (st) => st.va === "m", () => cmd.valign("m"), "va-m"), tog("valB", "Bottom", (st) => st.va === "b", () => cmd.valign("b"), "va-b"),
            tog("wrap", "Wrap text", (st) => st.wr, () => cmd.toggle("wr", "Wrap text"), "wrap"))),
        phone ? sec("Fill colour", bgPal) : null,
        phone ? sec("Text colour", fgPal) : null,
        sec("Borders", h("label", { class: "ed-sheet-fp-field" }, h("span", { text: "Line" }), lineSel), h("div", { class: "ed-sheet-fp-field ed-sheet-fp-bc" }, h("span", { text: "Border colour" }), bcPal), h("div", { class: "ed-sheet-fp-grid" }, ["all", "outer", "inner", "top", "bottom", "left", "right", "diagup", "diagdown", "none"].map((k) => plain(null, BORDER_LABELS[k], () => cmd.border(k), `border-${k}`)))),
        sec("Merge", h("div", { class: "ed-sheet-fp-row" }, plain("merge", "Merge all", () => cmd.merge("all"), "merge-all"), plain(null, "Merge across", () => cmd.merge("across"), "merge-across"), plain(null, "Unmerge", () => cmd.merge("unmerge"), "unmerge"))),
        sec("Number", fmtSel, h("div", { class: "ed-sheet-fp-row ed-sheet-fp-decs" }, plain("decLess", "Fewer decimals", () => cmd.decimals(-1), "dec-less"), plain("decMore", "More decimals", () => cmd.decimals(1), "dec-more")), h("label", { class: "ed-sheet-fp-field" }, h("span", { text: "Decimal places" }), decSel)),
        h("div", { class: "ed-sheet-fp-row ed-sheet-fp-foot" }, plain("clear", "Clear formatting", () => cmd.clearFormat(), "clear-format")));
      refreshers.forEach((f) => f());
      openPopover(body, { anchor, label: "Format" }, "ed-sheet-pop--fmt");
    }

    const cmd = {
      bold() { const on = !(S.cur.styleAt(S.ar, S.ac) || {}).b; styleRange((st) => ({ ...st, b: on ? 1 : 0 }), on ? "Bold" : "Not bold"); },
      align(a) { const cur = (S.cur.styleAt(S.ar, S.ac) || {}).al; const next = cur === a ? "" : a; styleRange((st) => ({ ...st, al: next }), "Align"); },
      format(f) {
        // going from one number format to another keeps the decimal places the cell shows
        const d = fmtDecimals(curStyle().fmt);
        styleRange((st) => { const keep = d !== null && d !== DEC_DEFAULT && fmtDecimals(f) !== null && fmtDecimals(st.fmt) === d; return { ...st, fmt: f === "gen" ? "" : keep ? fmtWithDecimals(f, d) : f }; }, "Number format");
      },
      /** One more (+1) or one fewer (-1) decimal place on the selection, stepped from the active cell: a General number starts from the decimals it shows. */
      decimals(delta) {
        const from = shownDecimals();
        if (from === null) { ui.live.textContent = "Decimal places apply to numbers, not to dates, times or text."; return; }
        cmd.setDecimals(Math.max(0, Math.min(DEC_MAX, from + delta)));
      },
      /** Show n (0–10) decimal places on the selection: numeric formats keep their kind, General numbers become Fixed. */
      setDecimals(n) {
        const d = Math.max(0, Math.min(DEC_MAX, Math.trunc(Number(n)) || 0));
        styleRange((st) => { const b = fmtBase(st.fmt); return NUM_BASES.has(b) ? { ...st, fmt: fmtWithDecimals(st.fmt, d) } : b === "gen" ? { ...st, fmt: normFmt(`fix:${d}`) } : st; }, "Decimal places");
      },
      /** Toggle a yes/no look (i, u, sk, wr) on the selection, from the active cell's state. */
      toggle(prop, label) { const on = !(S.cur.styleAt(S.ar, S.ac) || {})[prop]; styleRange((st) => ({ ...st, [prop]: on ? 1 : 0 }), on ? label : `Not ${label.toLowerCase()}`); },
      fillColor(hex) { styleRange((st) => ({ ...st, bg: hex || "", gd: "" }), hex ? "Fill colour" : "No fill"); },
      textColor(hex) { styleRange((st) => ({ ...st, fg: hex || "" }), hex ? "Text colour" : "Automatic text colour"); },
      size(pt) { styleRange((st) => ({ ...st, sz: normSz(pt) }), "Font size"); },
      valign(v) { const cur = (S.cur.styleAt(S.ar, S.ac) || {}).va; const next = cur === v ? "" : v; styleRange((st) => ({ ...st, va: next }), "Vertical alignment"); },
      clearFormat() { styleRange(() => null, "Clear formatting"); },
      border(kind, line, color) { applyBorders(kind, line, color); },
      /** The colour the next border steps draw in ("#rrggbb"); "" follows the text colour. Lines already drawn are not changed. */
      borderColor(hex) { S.bdColor = normHex(hex); ui.live.textContent = `Border colour: ${bdColorName()}.`; },
      /** The line new borders get: 1 thin, 2 medium, 3 thick, 4 dashed, 5 dotted, 6 double. */
      borderLine(n) { if (n >= 1 && n <= BD_MAX) { S.bdLine = Math.trunc(n); ui.live.textContent = `Border line: ${BD_NAMES[S.bdLine].toLowerCase()}.`; } },
      merge(kind) { mergeCells(kind); },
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
        if (!ok) {
          const d = clipCells(cut);
          if (d && navigator.clipboard) {
            const plain = () => navigator.clipboard.writeText(d.text).catch(() => {});
            if (typeof ClipboardItem === "function" && navigator.clipboard.write) {
              navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([d.text], { type: "text/plain" }), "text/html": new Blob([d.html], { type: "text/html" }) })]).catch(plain);
            } else plain();
          }
        }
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
      /** Freeze the top `rows` rows and the left `cols` columns (undefined keeps that part as it is). */
      setFreeze(rows, cols) {
        const sh = S.cur; if (!sh) return;
        const was = [+sh.freeze || 0, +sh.freezeC || 0];
        const now = [rows === undefined ? was[0] : clamp(Math.trunc(rows) || 0, 0, 1000), cols === undefined ? was[1] : clamp(Math.trunc(cols) || 0, 0, 200)];
        if (now[0] === was[0] && now[1] === was[1]) return;
        const put = (v) => { sh.freeze = v[0]; sh.freezeC = v[1]; markDirty(sh, "meta"); sheetDims(); if (sh === S.cur) { scrollIntoView(S.ar, S.ac); redraw(); refreshCellUi(); } };
        put(now);
        const what = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
        const label = !now[0] && !now[1] ? "Unfreeze" : `Freeze ${[now[0] ? what(now[0], "row", "rows") : "", now[1] ? what(now[1], "column", "columns") : ""].filter(Boolean).join(" and ")}`;
        pushHist({ label, size: 1, sheetId: sh.id, undo: () => put(was), redo: () => put(now) });
        syncFz();
        if ((now[0] && ZR < now[0]) || (now[1] && ZC < now[1])) toast("Not all of the frozen part fits on screen; the rest scrolls.", "info");
      },
      setWidth(c0, c1, w) {
        const sh = S.cur;
        const before = [];
        for (let c = c0; c <= c1; c++) before.push(sh.colW[c]);
        const put = (ws) => { for (let c = c0; c <= c1; c++) { const v = ws === null ? w : ws[c - c0]; if (v) sh.colW[c] = v; else delete sh.colW[c]; } S._wDirty = true; if (sh.hasFit) refitAll(sh); markDirty(sh, "meta"); sheetDims(); redraw(); };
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
        const put = (arr) => { for (let c = c0; c <= c1; c++) { const v = arr[c - c0]; if (v) sh.colW[c] = v; else delete sh.colW[c]; } S._wDirty = true; if (sh.hasFit) refitAll(sh); markDirty(sh, "meta"); sheetDims(); redraw(); };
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
        cp.rowSt = new Map(sh.rowSt);
        cp.colSt = new Map(sh.colSt);
        cp.colW = sh.colW.slice();
        cp.freeze = sh.freeze; cp.freezeC = sh.freezeC; cp.hiddenR = new Set(sh.hiddenR); cp.hiddenC = new Set(sh.hiddenC); cp.cf = sh.cf.map(cfClean).filter(Boolean); cp.dv = sh.dv.map(dvClean).filter(Boolean); cp.notes = new Map(sh.notes); cp.charts = sh.charts.map((ch) => ({ ...ch, id: chartId(), src: { ...ch.src }, at: { ...ch.at } }));
        // its pivot tables come along (reading the same data); a pivot of its own data reads the copy's
        cp.pivots = sh.pivots.map((P) => { const Q = pivotClean({ ...P, id: undefined, src: { ...P.src, sheetId: P.src.sheetId === sh.id ? cp.id : P.src.sheetId } }); if (Q && P.auto === false) Q.auto = false; return Q; }).filter(Boolean);
        cp.merges = sh.merges.map((m) => ({ ...m }));
        cp.outR = new Map(sh.outR); cp.outC = new Map(sh.outC);
        cp.rowBase = new Map(sh.rowBase);
        cp.rowH = new Map(sh.rowH);
        cp.hasFit = sh.hasFit;
        const at = book.sheets.indexOf(sh) + 1;
        const put = () => { book.sheets.splice(at, 0, cp); for (const F of sh.fx.values()) book.setFormula(cp, F.r, F.c, F.src); book.reindex(); book.recalc(null); markDirty(cp, "all"); switchSheet(cp); };
        put();
        pushHist({ label: "Duplicate sheet", size: sh.cellCount(), sheetId: cp.id, undo: () => { book.sheets.splice(book.sheets.indexOf(cp), 1); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(sh); }, redo: () => { cp.fx = new Map(); put(); } });
      },
      selectAll() { setSel(0, 0, MAXR - 1, MAXC - 1, { scroll: false }); },
      /** AutoSum (Alt+=): one cell starts =SUM( over the numbers above it (else to its left); a range gets a total under each column. */
      autoSum(fn = "SUM") {
        const sh = S.cur;
        if (!sh) return;
        if (S.editing) commitEdit(0, 0);
        const s = selRange();
        const isNum = (r, c) => typeof sh.get(r, c) === "number";
        if (isSingleSel(s)) {
          const r = S.ar, c = S.ac;
          let ref = "";
          if (r > 0 && isNum(r - 1, c)) { let a = r - 1; while (a > 0 && isNum(a - 1, c)) a--; ref = `${a1(a, c)}:${a1(r - 1, c)}`; }
          else if (c > 0 && isNum(r, c - 1)) { let a = c - 1; while (a > 0 && isNum(r, a - 1)) a--; ref = `${a1(r, a)}:${a1(r, c - 1)}`; }
          startEdit("type", `=${fn}(${ref})`);
          if (!ref) { const el = ui.cellIn; const at = el.value.length - 1; el.setSelectionRange(at, at); acUpdate(); }
          return;
        }
        const r1 = Math.min(s.r1, Math.max(s.r0, sh.used().rows - 1)), c1 = Math.min(s.c1, Math.max(s.c0, sh.used().cols - 1));
        let lastEmpty = true;
        for (let c = s.c0; c <= c1; c++) if (sh.get(r1, c) !== null || sh.fx.has(key(r1, c))) { lastEmpty = false; break; }
        const at = lastEmpty && r1 > s.r0 ? r1 : r1 + 1, end = at - 1;
        if (at >= MAXR) return;
        const items = [];
        for (let c = s.c0; c <= c1; c++) {
          let any = false;
          for (let r = s.r0; r <= end && !any; r++) if (isNum(r, c)) any = true;
          if (any) items.push({ r: at, c, a: { f: `=${fn}(${a1(s.r0, c)}:${a1(end, c)})`, v: null } });
        }
        if (!items.length) { toast("There are no numbers in the selection to total.", "info"); return; }
        editCells(sh, items, fn === "SUM" ? "AutoSum" : `Auto ${fn.toLowerCase()}`, { selAfter: [s.r0, s.c0, at, c1] });
        setSel(s.r0, s.c0, at, c1, { scroll: false });
      },
      /** Hide the selected rows (axis "r") or columns ("c"); unhide the hidden ones inside the selection. */
      hide(axis) {
        const sh = S.cur; if (!sh) return;
        const s = selRange();
        const lo = axis === "r" ? s.r0 : s.c0, hi = axis === "r" ? s.r1 : s.c1;
        const max = axis === "r" ? ROWCOL.rows : 2000;
        if (hi - lo + 1 > max) { toast(`That is more than ${max.toLocaleString("en-US")} ${axis === "r" ? "rows" : "columns"} to hide. Select fewer.`, "warn"); return; }
        const set = new Set(axis === "r" ? sh.hiddenR : sh.hiddenC);
        for (let i = lo; i <= hi; i++) set.add(i);
        const n = hi - lo + 1;
        setHidden(sh, axis, set, `Hide ${n === 1 ? (axis === "r" ? "row" : "column") : `${n} ${axis === "r" ? "rows" : "columns"}`}`);
        // the active cell moves off what was hidden
        if (axis === "r") { const r = hi + 1 < MAXR ? hi + 1 : Math.max(0, lo - 1); setSel(isShown(r) ? r : dispToRow(nearestShown(r, -1)), S.ac); }
        else { let c = hi + 1; while (c < MAXC && colHidden(c)) c++; if (c >= MAXC) { c = lo - 1; while (c > 0 && colHidden(c)) c--; } setSel(S.ar, Math.max(0, c)); }
      },
      unhide(axis) {
        const sh = S.cur; if (!sh) return;
        const s = selRange();
        const cur = axis === "r" ? sh.hiddenR : sh.hiddenC;
        let lo = axis === "r" ? s.r0 : s.c0, hi = axis === "r" ? s.r1 : s.c1;
        // one row or column selected: the hidden ones touching it come back, as in Sheets
        if (lo === hi) { while (lo > 0 && cur.has(lo - 1)) lo--; while (hi + 1 < (axis === "r" ? MAXR : MAXC) && cur.has(hi + 1)) hi++; }
        const set = new Set([...cur].filter((i) => i < lo || i > hi));
        if (set.size === cur.size) { toast(`There are no hidden ${axis === "r" ? "rows" : "columns"} in the selection.`, "info"); return; }
        setHidden(sh, axis, set, `Unhide ${axis === "r" ? "rows" : "columns"}`);
      },
      /** The marker where rows or columns are hidden: a click brings them back. */
      unhideAt(u) {
        const sh = S.cur; if (!sh) return;
        const cur = u.axis === "r" ? sh.hiddenR : sh.hiddenC;
        setHidden(sh, u.axis, new Set([...cur].filter((i) => i < u.a || i > u.b)), `Unhide ${u.axis === "r" ? "rows" : "columns"}`);
        if (u.axis === "r") setSel(u.a, 0, u.b, MAXC - 1, { scroll: false }); else setSel(0, u.a, MAXR - 1, u.b, { scroll: false });
      },
      /** ⌘; today's date, ⇧⌘; the time now: into the edit, or as a new edit of the active cell. */
      stamp(time) {
        if (!S.cur) return;
        const d = new Date();
        const txt = time ? `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` : `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
        if (!S.editing) { startEdit("type", txt); return; }
        const el = S.editing.via === "bar" ? ui.fbar : ui.cellIn;
        const a = el.selectionStart, b = el.selectionEnd;
        el.value = el.value.slice(0, a) + txt + el.value.slice(b);
        el.setSelectionRange(a + txt.length, a + txt.length);
        syncEditors(el);
      },
      /** ⌘- and ⇧⌘= : whole rows or columns go or come at once; a block of cells asks which. */
      structureKey(del, anchor) {
        const s = selRange();
        const rows = s.c0 === 0 && s.c1 >= MAXC - 1, cols = s.r0 === 0 && s.r1 >= MAXR - 1;
        if (rows && !cols) { if (del) cmd.deleteRows(); else cmd.insertRows("above"); return; }
        if (cols && !rows) { if (del) cmd.deleteCols(); else cmd.insertCols("left"); return; }
        const b = cellRect(S.ar, S.ac), rr = ui.scroll.getBoundingClientRect();
        openMenu(del ? deleteItems() : insertItems().slice(0, 4), anchor || { x: rr.left + b.x + b.w, y: rr.top + b.y + b.h });
      },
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
    function hideItems(axis) {
      const s = selRange(), sh = S.cur;
      const lo = axis === "r" ? s.r0 : s.c0, hi = axis === "r" ? s.r1 : s.c1;
      const name = (i) => (axis === "r" ? String(i + 1) : colName(i));
      const what = lo === hi ? `${axis === "r" ? "row" : "column"} ${name(lo)}` : `${axis === "r" ? "rows" : "columns"} ${name(lo)}–${name(hi)}`;
      const cur = axis === "r" ? sh.hiddenR : sh.hiddenC;
      let any = false;
      for (const i of cur) if (i >= lo - 1 && i <= hi + 1) { any = true; break; }
      const keys = axis === "r" ? (MOD === "⌘" ? "⌃9" : "Ctrl+9") : (MOD === "⌘" ? "⌃0" : "Ctrl+0");
      const out = [{ label: `Hide ${what}`, kbd: keys, run: () => cmd.hide(axis) }];
      if (any) out.push({ label: `Unhide ${axis === "r" ? "rows" : "columns"}`, kbd: axis === "r" ? (MOD === "⌘" ? "⇧⌃9" : "Ctrl+Shift+9") : (MOD === "⌘" ? "⇧⌃0" : "Ctrl+Shift+0"), run: () => cmd.unhide(axis) });
      return out;
    }
    function freezeItems() {
      const sh = S.cur;
      const r = sh ? +sh.freeze || 0 : 0, c = sh ? +sh.freezeC || 0 : 0;
      const upR = S.ar + 1, upC = S.ac + 1;
      const rows = [[0, "No frozen rows"], [1, "Freeze 1 row"], [2, "Freeze 2 rows"]];
      if (upR > 2) rows.push([upR, `Freeze up to row ${upR}`]);
      if (r > 2 && r !== upR) rows.push([r, `Freeze up to row ${r}`]);
      const cols = [[0, "No frozen columns"], [1, "Freeze column A"], [2, "Freeze columns A–B"]];
      if (upC > 2) cols.push([upC, `Freeze up to column ${colName(S.ac)}`]);
      if (c > 2 && c !== upC) cols.push([c, `Freeze up to column ${colName(c - 1)}`]);
      return [...rows.map(([n, label]) => ({ label, checked: r === n, run: () => cmd.setFreeze(n, undefined) })), { sep: true },
        ...cols.map(([n, label]) => ({ label, checked: c === n, run: () => cmd.setFreeze(undefined, n) }))];
    }
    function sumItems() {
      return [["SUM", "Sum"], ["AVERAGE", "Average"], ["COUNT", "Count numbers"], ["MAX", "Max"], ["MIN", "Min"]].map(([fn, label]) => ({ label, kbd: fn === "SUM" ? (MOD === "⌘" ? "⌥=" : "Alt+=") : undefined, run: () => cmd.autoSum(fn) }));
    }
    function sortItems() {
      return [
        { label: `Sort A to Z by ${colName(S.ac)}`, run: () => cmd.sortQuick(true) },
        { label: `Sort Z to A by ${colName(S.ac)}`, run: () => cmd.sortQuick(false) },
        { label: "Sort with options…", run: () => openSortDialog() },
      ];
    }
    function cellMenuItems(kind) {
      const items = [
        { label: "Cut", kbd: `${MOD}X`, run: () => cmd.copy(true) },
        { label: "Copy", kbd: `${MOD}C`, run: () => cmd.copy(false) },
        { label: "Paste", kbd: `${MOD}V`, run: () => cmd.pasteFromClipboard() },
        { label: "Paste special…", run: () => openMenu(pasteSpecialItems(), lastMenuAt || { x: 120, y: 120 }) },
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
      items.push({ label: "Conditional formatting…", run: () => openCfDialog() });
      items.push({ label: "Data validation…", run: () => openDvDialog() });
      items.push({ label: "Insert chart…", run: () => openChartDialog(null) });
      if (kind === "cell") {
        const has = S.cur.notes.has(key(S.ar, S.ac));
        items.push({ label: has ? "Edit note…" : "Insert note…", kbd: "Shift+F2", run: () => openNoteDialog() });
        if (has) items.push({ label: "Delete note", run: () => setNote(S.cur, S.ar, S.ac, null) });
      }
      if (kind === "cell" && dvListAt()) items.push({ label: "Choose from the list", kbd: "Alt+↓", run: () => openDvList() });
      if (kind === "cell") { const P = pivotAt(S.cur, S.ar, S.ac); if (P) items.push({ sep: true }, ...pivotItemsMenu(S.cur, P)); }
      if (kind === "colhead") { items.push({ sep: true }, { label: "Column width…", run: () => openWidthDialog() }, { label: "Fit to contents", run: () => { const s = selRange(); cmd.autofit(s.c0, Math.min(s.c1, s.c0 + 200)); } }); }
      if (kind === "colhead" || kind === "rowhead") items.push({ sep: true }, ...hideItems(kind === "rowhead" ? "r" : "c"));
      return items;
    }

    /* ------------------------------------------------ menus and dialogs */
    let menuEl = null, lastMenuAt = null;
    function closeMenu() { if (menuEl) { const m = menuEl; menuEl = null; m.remove(); if (m._restore) m._restore(); } }
    function openMenu(items, at) {
      closeMenu();
      lastMenuAt = at.anchor && !at.anchor.isConnected ? lastMenuAt : { ...at, held: false };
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
        m.append(h("button", { type: "button", class: "ed-sheet-menu-it", role: it.line ? "menuitemradio" : it.checked !== undefined ? "menuitemcheckbox" : "menuitem", dataset: it.line ? { line: String(it.line) } : undefined, "aria-checked": it.checked !== undefined ? String(!!it.checked) : null, disabled: it.disabled, onClick: () => { if (guard) { guard = false; return; } closeMenu(); it.run(); } },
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
      dlg.addEventListener("close", () => {
        dlg.remove();
        if (o.onClose) o.onClose();
        const chEl = S.chartSel ? chartEls.get(S.chartSel) : null; // a chart just inserted or edited keeps the focus
        if (chEl) chEl.focus({ preventScroll: true }); else if (S.cur && !S.editing) focusGrid();
      });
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

    /* ------------------------------------------------ conditional formatting dialogs */
    const CF_KINDS = [["gt", "Greater than"], ["ge", "Greater than or equal to"], ["lt", "Less than"], ["le", "Less than or equal to"], ["eq", "Equal to"], ["ne", "Not equal to"], ["between", "Between"], ["notBetween", "Not between"],
      ["contains", "Text contains"], ["notContains", "Text does not contain"], ["begins", "Text starts with"], ["ends", "Text ends with"], ["blank", "Is empty"], ["notBlank", "Is not empty"],
      ["dup", "Duplicate values"], ["unique", "Unique values"], ["top", "Top"], ["bottom", "Bottom"], ["above", "Above average"], ["below", "Below average"],
      ["formula", "Custom formula is"], ["scale", "Colour scale"], ["bar", "Data bar"]];
    const CF_LOOKS = [["red", "Light red fill, dark red text", { bg: "#ffc7ce", fg: "#9c0006" }], ["yellow", "Yellow fill, dark yellow text", { bg: "#ffeb9c", fg: "#9c5700" }], ["green", "Green fill, dark green text", { bg: "#c6efce", fg: "#006100" }],
      ["redtext", "Red text", { fg: "#c00000" }], ["bold", "Bold text", { b: true }], ["custom", "Custom colours", null]];
    const CF_SCALES = [["gyr", "Green, yellow, red", ["#63be7b", "#ffeb84", "#f8696b"]], ["ryg", "Red, yellow, green", ["#f8696b", "#ffeb84", "#63be7b"]], ["wg", "White to green", ["#ffffff", "#63be7b"]], ["wr", "White to red", ["#ffffff", "#f8696b"]], ["bwr", "Blue, white, red", ["#5a8ac6", "#ffffff", "#f8696b"]]];
    const CF_BARS = [["#638ec6", "Blue"], ["#63c384", "Green"], ["#ff555a", "Red"], ["#ffb628", "Orange"], ["#a05ac6", "Purple"]];
    function cfDescribe(rule) {
      const name = (CF_KINDS.find((k) => k[0] === rule.t) || [0, rule.t])[1];
      const lit = (v) => (typeof v === "number" ? fmtGeneral(v) : `“${v}”`);
      if (CF_CMP.includes(rule.t)) return rule.b !== undefined ? `${name} ${lit(rule.a)} and ${lit(rule.b)}` : `${name} ${lit(rule.a)}`;
      if (CF_TEXT.includes(rule.t)) return `${name} “${rule.text}”`;
      if (rule.t === "top" || rule.t === "bottom") return `${name} ${rule.n}${rule.pct ? "%" : ""}`;
      if (rule.t === "formula") return `${name} ${rule.f}`;
      if (rule.t === "scale") { const p = CF_SCALES.find((x) => x[2].join() === rule.colors.join()); return p ? `Colour scale: ${p[1].toLowerCase()}` : "Colour scale"; }
      if (rule.t === "bar") return "Data bar";
      return name;
    }
    function cfSwatch(rule) {
      const sw = h("span", { class: "ed-sheet-cfsw", text: rule.t === "bar" || rule.t === "scale" ? "" : "123" });
      if (rule.t === "scale") sw.style.background = `linear-gradient(90deg, ${rule.colors.join(", ")})`;
      else if (rule.t === "bar") sw.style.background = `linear-gradient(90deg, ${rule.color} 60%, transparent 60%)`;
      else { const f = rule.fmt; if (f.bg) sw.style.background = f.bg; if (f.fg) sw.style.color = f.fg; if (f.b) sw.style.fontWeight = "700"; if (f.i) sw.style.fontStyle = "italic"; }
      return sw;
    }
    function setCf(sh, next, label) {
      const before = sh.cf;
      const put = (list) => { sh.cf = list; markDirty(sh, "meta"); if (sh === S.cur) redraw(); };
      put(next);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(next) });
      afterChange();
    }
    function openCfDialog() {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const list = h("div", { class: "ed-sheet-cflist", role: "list", "aria-label": "Rules on this sheet" });
      const render = () => {
        list.textContent = "";
        if (!sh.cf.length) { list.append(h("p", { class: "ed-sheet-dlg-text", text: "No rules yet. A rule colours cells by their values." })); return; }
        sh.cf.forEach((rule, i) => {
          list.append(h("div", { class: "ed-sheet-cfitem", role: "listitem" }, cfSwatch(rule),
            h("div", { class: "ed-sheet-cfdesc" }, h("strong", { text: cfDescribe(rule) }), h("span", { text: rangesText(rule.ranges) })),
            h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", text: "Edit", "aria-label": `Edit rule ${i + 1}`, onClick: () => { ctl.close(); openCfRule(i); } }),
            h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: "Delete this rule", "aria-label": `Delete rule ${i + 1}`, onClick: () => { setCf(sh, sh.cf.filter((_, j) => j !== i), "Delete conditional format"); render(); } }, ico("trash", 16))));
        });
      };
      render();
      const ctl = dialog({
        title: "Conditional formatting", cls: "ed-sheet-dlg--wide",
        body: h("div", { class: "ed-sheet-form" }, list),
        actions: [{ label: "Add rule", onClick: (c) => { c.close(); openCfRule(null); } }, { label: "Done", kind: "primary", onClick: (c) => c.close() }],
        focusBtn: "Add rule",
      });
    }
    function openCfRule(index) {
      const sh = S.cur;
      if (!sh) return;
      const old = index === null ? null : sh.cf[index];
      const sel = selRange();
      const u = sh.used();
      const defRange = old ? rangesText(old.ranges) : rangesText([{ r0: sel.r0, c0: sel.c0, r1: Math.min(sel.r1, Math.max(sel.r0, u.rows - 1)), c1: Math.min(sel.c1, Math.max(sel.c0, u.cols - 1)) }]);
      const range = h("input", { type: "text", class: "ed-sheet-input", value: defRange, "aria-label": "Apply to range", spellcheck: "false" });
      const kind = h("select", { class: "ed-sheet-input", "aria-label": "Format cells if" }, CF_KINDS.map(([v, t]) => h("option", { value: v, text: t })));
      kind.value = old ? old.t : "gt";
      const va = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Value", spellcheck: "false" });
      const vb = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Second value", spellcheck: "false" });
      const pct = h("input", { type: "checkbox" });
      const look = h("select", { class: "ed-sheet-input", "aria-label": "Look" }, CF_LOOKS.map(([v, t]) => h("option", { value: v, text: t })));
      const fill = h("input", { type: "color", value: "#ffc7ce", "aria-label": "Fill colour" }), ink = h("input", { type: "color", value: "#9c0006", "aria-label": "Text colour" });
      const bold = h("input", { type: "checkbox" });
      const scale = h("select", { class: "ed-sheet-input", "aria-label": "Colours" }, CF_SCALES.map(([v, t]) => h("option", { value: v, text: t })));
      const bar = h("select", { class: "ed-sheet-input", "aria-label": "Bar colour" }, CF_BARS.map(([v, t]) => h("option", { value: v, text: t })));
      const err = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      const fA = h("label", { class: "ed-sheet-field" }, h("span", { text: "Value" }), va), fB = h("label", { class: "ed-sheet-field" }, h("span", { text: "and" }), vb);
      const fPct = h("label", { class: "ed-sheet-check" }, pct, "Per cent of the cells");
      const fLook = h("label", { class: "ed-sheet-field" }, h("span", { text: "Look" }), look);
      const fCustom = h("div", { class: "ed-sheet-cfcustom" }, h("label", { class: "ed-sheet-check" }, fill, "Fill"), h("label", { class: "ed-sheet-check" }, ink, "Text"), h("label", { class: "ed-sheet-check" }, bold, "Bold"));
      const fScale = h("label", { class: "ed-sheet-field" }, h("span", { text: "Colours (lowest to highest)" }), scale), fBar = h("label", { class: "ed-sheet-field" }, h("span", { text: "Bar colour" }), bar);
      if (old) {
        if (old.a !== undefined) va.value = typeof old.a === "number" ? fmtGeneral(old.a) : old.a;
        if (old.b !== undefined) vb.value = typeof old.b === "number" ? fmtGeneral(old.b) : old.b;
        if (old.text !== undefined) va.value = old.text;
        if (old.n !== undefined) { va.value = String(old.n); pct.checked = old.pct; }
        if (old.f) va.value = old.f;
        if (old.fmt) {
          const p = CF_LOOKS.find((x) => x[2] && (x[2].bg || "") === old.fmt.bg && (x[2].fg || "") === old.fmt.fg && !!x[2].b === old.fmt.b && !old.fmt.i && !old.fmt.u && !old.fmt.sk);
          look.value = p ? p[0] : "custom";
          if (old.fmt.bg) fill.value = old.fmt.bg;
          if (old.fmt.fg) ink.value = old.fmt.fg;
          bold.checked = old.fmt.b;
        }
        if (old.colors) { const p = CF_SCALES.find((x) => x[2].join() === old.colors.join()); if (p) scale.value = p[0]; }
        if (old.color && CF_BARS.some((x) => x[0] === old.color)) bar.value = old.color;
      }
      const sync = () => {
        const t = kind.value;
        const one = CF_CMP.includes(t) || CF_TEXT.includes(t) || t === "top" || t === "bottom" || t === "formula";
        fA.hidden = !one; fB.hidden = !(t === "between" || t === "notBetween"); fPct.hidden = !(t === "top" || t === "bottom");
        fA.firstChild.textContent = t === "formula" ? "Formula (for the first cell of the range)" : t === "top" || t === "bottom" ? "How many" : CF_TEXT.includes(t) ? "Text" : "Value";
        va.placeholder = t === "formula" ? `=${a1(parseRangesText(range.value) ? parseRangesText(range.value)[0].r0 : 0, parseRangesText(range.value) ? parseRangesText(range.value)[0].c0 : 0)}>100` : t === "top" || t === "bottom" ? "10" : "";
        fLook.hidden = t === "scale" || t === "bar"; fCustom.hidden = fLook.hidden || look.value !== "custom";
        fScale.hidden = t !== "scale"; fBar.hidden = t !== "bar";
        err.textContent = "";
      };
      kind.addEventListener("change", sync); look.addEventListener("change", sync);
      sync();
      const num = (x) => { const p = parseInput(String(x).trim()); return p && typeof p.v === "number" ? p.v : String(x).trim(); };
      dialog({
        title: old ? "Edit the rule" : "New conditional format", cls: "ed-sheet-dlg--sm",
        body: h("div", { class: "ed-sheet-form" },
          h("label", { class: "ed-sheet-field" }, h("span", { text: "Apply to range" }), range),
          h("label", { class: "ed-sheet-field" }, h("span", { text: "Format cells if" }), kind),
          fA, fB, fPct, fLook, fCustom, fScale, fBar, err),
        actions: [{ label: "Cancel", onClick: (c) => { c.close(); openCfDialog(); } }, { label: "Save", kind: "primary", onClick: (c) => {
          const ranges = parseRangesText(range.value);
          if (!ranges) { err.textContent = "Type a range on this sheet, like B2:B50 or B:B (several with commas)."; range.focus(); return; }
          const t = kind.value;
          const o = { t, ranges };
          if (CF_CMP.includes(t)) { if (!va.value.trim()) { err.textContent = "Type a value to compare with."; va.focus(); return; } o.a = num(va.value); if (t === "between" || t === "notBetween") { if (!vb.value.trim()) { err.textContent = "Type the second value."; vb.focus(); return; } o.b = num(vb.value); } }
          else if (CF_TEXT.includes(t)) o.text = va.value;
          else if (t === "top" || t === "bottom") { o.n = Math.trunc(+va.value) || 10; o.pct = pct.checked; }
          else if (t === "formula") {
            const f = va.value.trim().startsWith("=") ? va.value.trim() : `=${va.value.trim()}`;
            const F = makeF(sh, ranges[0].r0, ranges[0].c0, f);
            if (F.perr || F.unknown) { err.textContent = F.perr ? `That formula has a mistake: ${F.perr}` : `There is no function called ${F.unknown}.`; va.focus(); return; }
            o.f = f;
          }
          if (t === "scale") o.colors = (CF_SCALES.find((x) => x[0] === scale.value) || CF_SCALES[0])[2];
          else if (t === "bar") o.color = bar.value;
          else { const p = CF_LOOKS.find((x) => x[0] === look.value); o.fmt = p && p[2] ? { ...p[2] } : { bg: fill.value, fg: ink.value, b: bold.checked }; }
          const rule = cfClean(o);
          if (!rule) { err.textContent = CF_TEXT.includes(t) ? "Type the text to look for." : "Check the values: this rule cannot be used."; return; }
          if (index === null && sh.cf.length >= CF_MAX) { err.textContent = `A sheet holds at most ${CF_MAX} rules.`; return; }
          const next = sh.cf.slice();
          if (index === null) next.push(rule); else next[index] = rule;
          c.close();
          setCf(sh, next, old ? "Edit conditional format" : "Add conditional format");
          openCfDialog();
        } }],
      });
    }
    function setDv(sh, next, label) {
      const before = sh.dv;
      const put = (list) => { sh.dv = list; markDirty(sh, "meta"); if (sh === S.cur) { refreshCellUi(); redraw(); } };
      put(next);
      pushHist({ label, size: 1, sheetId: sh.id, sel: [S.ar, S.ac, S.er, S.ec], undo: () => put(before), redo: () => put(next) });
      afterChange();
    }
    const DV_KINDS = [["list", "Dropdown list of items"], ["range", "Dropdown list from a range"], ["num", "Number"], ["int", "Whole number"], ["date", "Date"], ["len", "Text length"], ["formula", "Custom formula is TRUE"]];
    const DV_OP_TEXT = [["between", "between"], ["notBetween", "not between"], ["eq", "equal to"], ["ne", "not equal to"], ["gt", "greater than"], ["lt", "less than"], ["ge", "greater than or equal to"], ["le", "less than or equal to"]];
    /** Validation for the selection: edits the rule that covers the active cell, or makes a new one for the selected cells. */
    function openDvDialog() {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const old = dvAt(sh, S.ar, S.ac);
      const index = old ? sh.dv.indexOf(old) : -1;
      const sel = selRange();
      const range = h("input", { type: "text", class: "ed-sheet-input", value: old ? rangesText(old.ranges) : rangesText([sel]), "aria-label": "Apply to range", spellcheck: "false" });
      const kind = h("select", { class: "ed-sheet-input", "aria-label": "Allow" }, DV_KINDS.map(([v, t]) => h("option", { value: v, text: t })));
      kind.value = old ? (old.t === "list" && old.f ? "range" : old.t) : "list";
      const items = h("textarea", { class: "ed-sheet-input ed-sheet-dvitems", rows: 5, "aria-label": "Items, one per line", spellcheck: "false" });
      const src = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Range of items", placeholder: "=$H$2:$H$20", spellcheck: "false" });
      const op = h("select", { class: "ed-sheet-input", "aria-label": "Condition" }, DV_OP_TEXT.map(([v, t]) => h("option", { value: v, text: t })));
      const va = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Value", spellcheck: "false" });
      const vb = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Second value", spellcheck: "false" });
      const fx = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Formula", spellcheck: "false" });
      const drop = h("input", { type: "checkbox", checked: old ? old.drop : true });
      const strict = h("select", { class: "ed-sheet-input", "aria-label": "If the data is not valid" }, h("option", { value: "1", text: "Refuse the entry" }), h("option", { value: "0", text: "Accept it and mark the cell" }));
      strict.value = old && !old.strict ? "0" : "1";
      const err = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      if (old) {
        if (old.items) items.value = old.items.join("\n");
        if (old.t === "list" && old.f) src.value = old.f;
        if (old.op) op.value = old.op;
        const show = (x) => (old.t === "date" ? fmtValue(x, "date") : fmtGeneral(x));
        if (old.a !== undefined) va.value = show(old.a);
        if (old.b !== undefined) vb.value = show(old.b);
        if (old.t === "formula") fx.value = old.f;
      }
      const field = (label, el) => h("label", { class: "ed-sheet-field" }, h("span", { text: label }), el);
      const fItems = field("Items, one per line", items), fSrc = field("Range with the items", src), fOp = field("Condition", op);
      const fA = field("Value", va), fB = field("and", vb), fFx = field("Formula (for the first cell of the range)", fx);
      const fDrop = h("label", { class: "ed-sheet-check" }, drop, "Show a dropdown arrow in the cell");
      const sync = () => {
        const t = kind.value, cmpK = ["num", "int", "date", "len"].includes(t);
        fItems.hidden = t !== "list"; fSrc.hidden = t !== "range"; fDrop.hidden = t !== "list" && t !== "range";
        fOp.hidden = !cmpK; fA.hidden = !cmpK; fB.hidden = !cmpK || (op.value !== "between" && op.value !== "notBetween");
        fFx.hidden = t !== "formula";
        va.placeholder = t === "date" ? "2026-01-31" : t === "len" ? "10" : "";
        vb.placeholder = va.placeholder;
        const R = parseRangesText(range.value);
        fx.placeholder = `=ISNUMBER(${a1(R ? R[0].r0 : 0, R ? R[0].c0 : 0)})`;
        err.textContent = "";
      };
      kind.addEventListener("change", sync); op.addEventListener("change", sync);
      sync();
      const num = (x, t) => {
        const p = parseInput(String(x).trim(), true);
        if (!p || typeof p.v !== "number") return null;
        return t === "int" || t === "len" ? (Number.isInteger(p.v) ? p.v : null) : p.v;
      };
      const actions = [];
      if (old) actions.push({ label: "Remove rule", kind: "danger", onClick: (c) => { c.close(); setDv(sh, sh.dv.filter((x) => x !== old), "Remove validation"); toast("Validation removed."); } });
      actions.push({ label: "Cancel", onClick: (c) => c.close() }, { label: "Save", kind: "primary", onClick: (c) => {
        const ranges = parseRangesText(range.value);
        if (!ranges) { err.textContent = "Type a range on this sheet, like B2:B50 or B:B (several with commas)."; range.focus(); return; }
        const t = kind.value;
        const o = { t: t === "range" ? "list" : t, ranges, strict: strict.value === "1", blank: true, drop: drop.checked };
        if (t === "list") {
          const lines = items.value.split("\n").map((x) => x.trim()).filter(Boolean);
          o.items = lines.length === 1 && lines[0].includes(",") ? lines[0].split(",").map((x) => x.trim()).filter(Boolean) : lines; // one line: a comma list
          if (!o.items.length) { err.textContent = "Type at least one item."; items.focus(); return; }
        } else if (t === "range") {
          const f = src.value.trim().startsWith("=") ? src.value.trim() : `=${src.value.trim()}`;
          const F = makeF(sh, ranges[0].r0, ranges[0].c0, f);
          if (f === "=" || F.perr || F.unknown || !F.refs.length) { err.textContent = "Type the range that holds the items, like H2:H20 or Lists!A1:A9."; src.focus(); return; }
          o.f = f;
          const probe = dvClean(o);
          if (!probe || !dvItems(sh, probe).list.length) { err.textContent = "That range is empty: put the items in it first."; src.focus(); return; }
        } else if (t === "formula") {
          const f = fx.value.trim().startsWith("=") ? fx.value.trim() : `=${fx.value.trim()}`;
          const F = makeF(sh, ranges[0].r0, ranges[0].c0, f);
          if (f === "=" || F.perr || F.unknown) { err.textContent = f === "=" ? "Type a formula." : F.perr ? `That formula has a mistake: ${F.perr}` : `There is no function called ${F.unknown}.`; fx.focus(); return; }
          o.f = f;
        } else {
          o.op = op.value;
          o.a = num(va.value, t);
          if (o.a === null) { err.textContent = t === "date" ? "Type a date, like 2026-01-31." : t === "int" || t === "len" ? "Type a whole number." : "Type a number."; va.focus(); return; }
          if (o.op === "between" || o.op === "notBetween") { o.b = num(vb.value, t); if (o.b === null) { err.textContent = "Type the second value."; vb.focus(); return; } }
        }
        const rule = dvClean(o);
        if (!rule) { err.textContent = "Check the values: this rule cannot be used."; return; }
        if (!old && sh.dv.length >= DV_MAX) { err.textContent = `A sheet holds at most ${DV_MAX} validation rules.`; return; }
        // a new rule takes its cells from older rules, so one cell never has two
        const next = [];
        for (const x of sh.dv) {
          if (x === old) continue;
          const keep = [];
          for (const g of x.ranges) for (const part of cutRange(g, ranges)) keep.push(part);
          if (keep.length) next.push({ ...x, ranges: keep.slice(0, 64) });
        }
        if (index >= 0) next.splice(Math.min(index, next.length), 0, rule); else next.push(rule);
        c.close();
        setDv(sh, next.map((x) => { const y = { ...x }; delete y._it; delete y._fc; return y; }), old ? "Edit validation" : "Add validation");
        toast(old ? "Validation updated." : `Validation added to ${rangesText(ranges)}.`);
      } });
      dialog({
        title: "Data validation", cls: "ed-sheet-dlg--sm",
        body: h("div", { class: "ed-sheet-form" }, field("Apply to range", range), field("Allow", kind), fItems, fSrc, fOp, fA, fB, fFx, fDrop, field("If the data is not valid", strict), err),
        actions, focusBtn: "Save",
      });
    }
    /** Put the open workbook away and show the home screen: a blank one, a file, Recent. */
    async function newWorkbook() {
      if (S.editing) commitEdit(0, 0);
      if (!(await ui.frame.leave())) return;
      await ui.frame.closeDoc();
      if (disposed) return;
      clearAll();
      ui.empty.querySelector(".ed-sheet-newblank").focus({ preventScroll: true });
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
        ["Editing", [["Edit the cell", "F2 · double-click · type"], ["Finish / cancel", "Enter · Tab · Esc"], ["New line in a cell", "Alt+Enter"], ["Same entry in every selected cell", `${M}Enter`], ["Clear", "Del · Backspace"], ["Fill down / right", `${M}D · ${M}R`], ["Bold · Italic · Underline", `${M}B · ${M}I · ${M}U`], ["Strikethrough", `${M}5`], ["Point at cells in a formula", "Click or drag while typing after = ( , or an operator"], ["Switch $ in the reference", "F4 while typing a formula"], ["Add or edit a note", "Shift+F2"], ["Open a cell's dropdown list", "Alt+↓"], ["Pick a suggested function", "↑ · ↓ · Tab"], ["AutoSum", M === "⌘" ? "⌥=" : "Alt+="], ["Today's date · time now", `${M}; · ${M === "⌘" ? "⇧⌘;" : "Ctrl+Shift+;"}`]]],
        ["Rows, columns, format", [["Insert rows / columns or cells", M === "⌘" ? "⇧⌘=" : "Ctrl++"], ["Delete rows / columns or cells", `${M}-`], ["Clear formatting", `${M}\\`], ["Number · time · date · currency · percent", "Ctrl+Shift+1 … 5"], ["Filter on / off", M === "⌘" ? "⇧⌘L" : "Ctrl+Shift+L"], ["Hide rows · columns", "Ctrl+9 · Ctrl+0"], ["Unhide rows · columns", "Ctrl+Shift+9 · Ctrl+Shift+0"]]],
        ["Workbook", [["Undo · Redo", `${M}Z · ${M === "⌘" ? "⇧⌘Z" : "Ctrl+Y"}`], ["Cut · Copy · Paste", `${M}X · ${M}C · ${M}V`], ["Find · Replace", `${M}F · ${M}H`], ["Open a file · Export", `${M}O · ${M}E`], ["Print to PDF (page settings)", `${M}P`], ["Previous / next sheet", "Alt+PgUp · Alt+PgDn"], ["This list", `${M}/`]]],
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
      const names = headerNames(sh);
      const list = h("div", { class: "ed-sheet-sortkeys" });
      const rows = [];
      const label = (c) => (hdr.checked && names[c] ? `${colName(c)} · ${names[c].slice(0, 40)}` : `Column ${colName(c)}`);
      const fill = (sel) => { const v = sel.value; sel.textContent = ""; for (let c = 0; c < Math.max(1, u.cols); c++) sel.append(h("option", { value: c, text: label(c) })); if (v !== "") sel.value = v; };
      const addBtn = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm ed-sheet-sortadd", text: "Add another sort column", onClick: () => { addKey(); addBtn.hidden = rows.length >= 5; } });
      const relabel = () => rows.forEach((k, i) => { k.lead.textContent = i ? "then by" : "Sort by"; k.del.hidden = rows.length < 2; });
      function addKey(c) {
        const sel = h("select", { class: "ed-sheet-input", "aria-label": `Sort column ${rows.length + 1}` });
        fill(sel);
        const used = new Set(rows.map((k) => +k.sel.value));
        let pick = c !== undefined ? c : 0;
        if (c === undefined) while (used.has(pick) && pick < u.cols - 1) pick++;
        sel.value = String(Math.min(pick, Math.max(0, u.cols - 1)));
        const ord = h("select", { class: "ed-sheet-input", "aria-label": `Order ${rows.length + 1}` }, h("option", { value: "a", text: "A to Z, smallest first" }), h("option", { value: "d", text: "Z to A, largest first" }));
        const lead = h("span", { class: "ed-sheet-sortkey-lead" });
        const k = { sel, ord, lead };
        k.del = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: "Remove this sort column", "aria-label": "Remove this sort column", onClick: () => { rows.splice(rows.indexOf(k), 1); k.row.remove(); addBtn.hidden = false; relabel(); } }, ico("close", 16));
        k.row = h("div", { class: "ed-sheet-sortkey" }, lead, sel, ord, k.del);
        rows.push(k);
        list.append(k.row);
        relabel();
      }
      addKey(Math.min(S.ac, Math.max(0, u.cols - 1)));
      hdr.addEventListener("change", () => rows.forEach((k) => fill(k.sel)));
      dialog({
        title: "Sort the sheet",
        body: h("div", { class: "ed-sheet-form" },
          list, addBtn,
          h("label", { class: "ed-sheet-check" }, hdr, "Row 1 is a header (keep it on top)"),
          h("p", { class: "ed-sheet-dlg-text", text: "Whole rows move together. Empty cells go last." })),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Sort", kind: "primary", onClick: (c) => { c.close(); sortBy(rows.map((k) => ({ c: +k.sel.value, asc: k.ord.value === "a" })), undefined, hdr.checked); } }],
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
      // by condition: one rule for the column, as well as the values ticked below
      const cond0 = sh.filter && sh.filter.conds ? sh.filter.conds.get(c) : null;
      const cop = h("select", { class: "ed-sheet-input", "aria-label": "Filter by condition" }, h("option", { value: "", text: "None" }),
        [["empty", "Is empty"], ["notEmpty", "Is not empty"], ["contains", "Text contains"], ["notContains", "Text does not contain"], ["begins", "Text starts with"], ["ends", "Text ends with"], ["exact", "Text is exactly"],
          ["gt", "Greater than"], ["ge", "Greater than or equal to"], ["lt", "Less than"], ["le", "Less than or equal to"], ["eq", "Is equal to"], ["ne", "Is not equal to"], ["between", "Is between"], ["notBetween", "Is not between"],
          ["top", "Top N"], ["bottom", "Bottom N"], ["above", "Above average"], ["below", "Below average"]].map(([v, t]) => h("option", { value: v, text: t })));
      const ca = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Condition value", spellcheck: "false" });
      const cb2 = h("input", { type: "text", class: "ed-sheet-input", "aria-label": "Second value", spellcheck: "false" });
      const cErr = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      if (cond0) { cop.value = cond0.op; if (cond0.a !== undefined) ca.value = typeof cond0.a === "number" ? fmtGeneral(cond0.a) : cond0.a; if (cond0.b !== undefined) cb2.value = typeof cond0.b === "number" ? fmtGeneral(cond0.b) : cond0.b; }
      const csync = () => {
        const op = cop.value;
        ca.hidden = !op || ["empty", "notEmpty", "above", "below"].includes(op);
        cb2.hidden = op !== "between" && op !== "notBetween";
        ca.placeholder = op === "top" || op === "bottom" ? "How many (10)" : ["contains", "notContains", "begins", "ends", "exact"].includes(op) ? "Text" : op === "between" || op === "notBetween" ? "From" : "Value";
        cb2.placeholder = "To";
        cErr.textContent = "";
      };
      cop.addEventListener("change", csync);
      csync();
      const readCond = () => {
        const op = cop.value;
        if (!op) return { ok: true, cond: null };
        const val = (x) => { const t = x.trim(); const p = parseInput(t, true); return p && typeof p.v === "number" ? p.v : t; };
        const o = { op };
        if (!ca.hidden) o.a = op === "top" || op === "bottom" ? Math.trunc(+ca.value) || 10 : ["contains", "notContains", "begins", "ends", "exact"].includes(op) ? ca.value.trim() : val(ca.value);
        if (!cb2.hidden) o.b = val(cb2.value);
        const cond = fcondClean(o);
        return cond ? { ok: true, cond } : { ok: false };
      };
      dialog({
        title: `Filter ${name}`, cls: "ed-sheet-dlg--sm ed-sheet-dlg--filter",
        body: h("div", { class: "ed-sheet-form" },
          h("div", { class: "ed-sheet-row" }, h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => { root.querySelector("dialog[open]").close(); sortBy(c, true, true); } }, ico("sortAsc", 14), "Sort A to Z"), h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", onClick: () => { root.querySelector("dialog[open]").close(); sortBy(c, false, true); } }, ico("sortDesc", 14), "Sort Z to A")),
          h("div", { class: "ed-sheet-fcond" }, h("span", { class: "ed-sheet-fhead", text: "By condition" }), cop, ca, cb2, cErr),
          h("span", { class: "ed-sheet-fhead", text: "By values" }), search, h("label", { class: "ed-sheet-check ed-sheet-fall" }, all, "Select all"), list, note),
        actions: [
          { label: "Clear", onClick: (d) => { d.close(); const next = { cols: new Map(sh.filter ? sh.filter.cols : []), conds: new Map(sh.filter && sh.filter.conds ? sh.filter.conds : []) }; next.cols.delete(c); next.conds.delete(c); setFilter(sh, next, "Clear filter"); } },
          { label: "Apply", kind: "primary", onClick: (d) => {
            const rc = readCond();
            if (!rc.ok) { cErr.textContent = "Type the value to compare with."; ca.focus(); return; }
            d.close();
            const next = { cols: new Map(sh.filter ? sh.filter.cols : []), conds: new Map(sh.filter && sh.filter.conds ? sh.filter.conds : []) };
            if (hidden.size) next.cols.set(c, new Set(hidden)); else next.cols.delete(c);
            if (rc.cond) next.conds.set(c, rc.cond); else next.conds.delete(c);
            setFilter(sh, next, "Filter");
          } },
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
      const optAll = h("input", { type: "checkbox", dataset: { opt: "all" } }), optRx = h("input", { type: "checkbox", dataset: { opt: "regex" } });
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
        h("div", { class: "ed-sheet-find-row ed-sheet-find-opts" }, h("label", { class: "ed-sheet-check" }, optCase, "Match case"), h("label", { class: "ed-sheet-check" }, optWhole, "Whole cell"), h("label", { class: "ed-sheet-check" }, optF, "Look in formulas"),
          h("label", { class: "ed-sheet-check", title: "Search every sheet of the workbook" }, optAll, "All sheets"), h("label", { class: "ed-sheet-check", title: "Regular expression: \\d+ digits, ^ start, $ end, (…) groups; $1 in Replace with puts a group back" }, optRx, "Regular expression")));
      const F = S.find = {
        panel, input, rep, hits: [], hitSet: new Set(), idx: -1, sheet: S.cur, replaceOpen: false, _for: null,
        showReplace(on) { F.replaceOpen = on; repRow.hidden = !on; panel.querySelector(".ed-sheet-find-toggle").setAttribute("aria-expanded", String(on)); if (on) rep.focus(); },
        /** The matching cells of one sheet (drawn highlighted). */
        keysFor(sh) { if (F._for !== sh) { F._for = sh; F.hitSet = new Set(F.hits.filter((x) => x.sh === sh).map((x) => x.k)); } return F.hitSet; },
      };
      F.showReplace(!!replace);
      ui.findHost.append(panel);
      root.classList.add("has-find");
      let t = 0;
      const again = () => { clearTimeout(t); t = setTimeout(() => refreshFind(false), 120); };
      input.addEventListener("input", again);
      for (const o of [optCase, optWhole, optF, optAll, optRx]) o.addEventListener("change", () => refreshFind(false));
      const keys = (e) => {
        if (e.key === "Enter") { e.preventDefault(); if (e.target === rep) replaceOne(); else step(e.shiftKey ? -1 : 1); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
      };
      input.addEventListener("keydown", keys);
      rep.addEventListener("keydown", keys);
      F.opts = () => ({ q: input.value, mc: optCase.checked, whole: optWhole.checked, inF: optF.checked, all: optAll.checked, rx: optRx.checked });
      F.setOpts = (o) => { for (const [k, el] of [["mc", optCase], ["whole", optWhole], ["inF", optF], ["all", optAll], ["rx", optRx]]) if (k in o) el.checked = !!o[k]; if ("q" in o) input.value = o.q; if ("rep" in o) rep.value = o.rep; refreshFind(false); };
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
      const order = (x) => book.sheets.indexOf(x.sh) * MAXR * KM + x.k;
      function step(d) {
        if (!F.hits.length) return;
        // from the active cell, the next hit in reading order (sheet by sheet when searching them all)
        const cur = order({ sh: S.cur, k: key(S.ar, S.ac) });
        let i;
        if (d > 0) { i = F.hits.findIndex((x) => order(x) > cur); if (i < 0) i = 0; }
        else { i = -1; for (let j = F.hits.length - 1; j >= 0; j--) if (order(F.hits[j]) < cur) { i = j; break; } if (i < 0) i = F.hits.length - 1; }
        F.idx = i;
        const x = F.hits[i];
        if (x.sh !== S.cur) switchSheet(x.sh, true);
        setSel(keyR(x.k), keyC(x.k));
        count.textContent = `${i + 1} of ${F.hits.length.toLocaleString("en-US")}${F.multi ? ` · ${x.sh.name}` : ""}`;
      }
      F.step = step;
      function replaced(text, o) {
        if (o.rx) { const rx = findRx(o, "g"); return rx ? text.replace(rx, o.rep) : text; }
        if (o.whole) return o.rep;
        const rx = new RegExp(o.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), o.mc ? "g" : "gi");
        return text.replace(rx, () => o.rep);
      }
      function replItem(sh, k, o) {
        const r = keyR(k), c = keyC(k);
        const Fx = sh.fx.get(k);
        if (Fx && !o.inF) return null; // a formula's result cannot be replaced; replace in the formula itself
        if (!Fx && book.spillOwner(sh, r, c)) return null;
        const text = Fx ? Fx.src : rawText(sh.get(r, c), sh.styleAt(r, c));
        const nt = replaced(text, o);
        if (nt === text) return null;
        return { r, c, a: inputToCell(sh, r, c, nt) };
      }
      function replaceOne() {
        const o = { ...F.opts(), rep: rep.value };
        if (!o.q) return;
        const sh = S.cur, k = key(S.ar, S.ac);
        if (F.keysFor(sh).has(k)) { const it = replItem(sh, k, o); if (it) editCells(sh, [it], "Replace"); else toast("This match is a formula's result. Tick Look in formulas to change the formula.", "info"); }
        refreshFind(true);
        step(1);
      }
      function replaceAll() {
        const o = { ...F.opts(), rep: rep.value };
        if (!o.q || !F.hits.length) return 0;
        const groups = new Map();
        let n = 0;
        for (const x of F.hits) { const it = replItem(x.sh, x.k, o); if (!it) continue; if (!groups.has(x.sh)) groups.set(x.sh, []); groups.get(x.sh).push(it); n++; }
        const skipped = F.hits.length - n;
        editSheets([...groups].map(([sh, items]) => ({ sh, items })), "Replace all");
        toast(`Replaced in ${plural(n, "cell")}${groups.size > 1 ? ` on ${plural(groups.size, "sheet")}` : ""}.${skipped ? ` ${plural(skipped, "formula result")} left as they are.` : ""}`, n ? "ok" : "info");
        refreshFind(false);
        return n;
      }
      F.replaceAll = replaceAll;
      refreshFind(false);
    }
    /** A search as a RegExp (regular-expression mode), or null when the pattern does not compile. */
    function findRx(o, flags) {
      try { return new RegExp(o.whole ? `^(?:${o.q})$` : o.q, (o.mc ? "" : "i") + (flags || "") + "u"); } catch { try { return new RegExp(o.whole ? `^(?:${o.q})$` : o.q, (o.mc ? "" : "i") + (flags || "")); } catch { return null; } }
    }
    /** Cell edits on several sheets as one undo step. groups: [{ sh, items }] as editCells takes them. */
    function editSheets(groups, label) {
      groups = groups.filter((g) => g.items.length);
      if (!groups.length) return;
      if (groups.length === 1) { editCells(groups[0].sh, groups[0].items, label); return; }
      for (const g of groups) for (const it of g.items) { const b = snap(g.sh, it.r, it.c); it.b = {}; if ("v" in it.a || "f" in it.a) { it.b.v = b.v; it.b.f = b.f; } if ("s" in it.a) it.b.s = b.s; }
      for (const g of groups) applyCells(g.sh, g.items, "a");
      const size = groups.reduce((n, g) => n + g.items.length, 0);
      pushHist({ label, size, sel: [S.ar, S.ac, S.er, S.ec], undo: () => { for (const g of groups) applyCells(g.sh, g.items, "b"); }, redo: () => { for (const g of groups) applyCells(g.sh, g.items, "a"); } });
      afterChange();
    }
    function refreshFind(keepIdx) {
      const F = S.find;
      if (!F) return;
      const o = F.opts();
      F.sheet = S.cur;
      F.hits = [];
      F._for = null;
      F.multi = false;
      let bad = false;
      if (o.q) {
        let test;
        if (o.rx) { const rx = findRx(o); if (!rx) bad = true; else test = (t) => { rx.lastIndex = 0; return rx.test(t); }; }
        else { const q = o.mc ? o.q : o.q.toLowerCase(); test = (t) => { const x = o.mc ? t : t.toLowerCase(); return o.whole ? x === q : x.includes(q); }; }
        const sheets = o.all ? book.sheets : [S.cur];
        F.multi = o.all && book.sheets.length > 1;
        if (!bad) for (const sh of sheets) {
          const shown = sh === S.cur ? isShown : () => true;
          const u = sh.used();
          const keys = new Set();
          for (let r = 0; r < u.rows; r++) {
            if (!shown(r)) continue;
            const row = sh.rows[r];
            const maxc = row ? row.length : 0;
            for (let c = 0; c < maxc; c++) {
              const t = F.matchText(sh, r, c, o);
              if (t === null) continue;
              if (test(t)) { const k = key(r, c); F.hits.push({ sh, k }); keys.add(k); }
              if (F.hits.length >= 200000) break;
            }
            if (F.hits.length >= 200000) break;
          }
          if (o.inF) for (const [k, Fx] of sh.fx) { if (keys.has(k) || !shown(keyR(k))) continue; if (test(Fx.src)) F.hits.push({ sh, k }); }
          if (F.hits.length >= 200000) break;
        }
        const si = (sh) => book.sheets.indexOf(sh);
        F.hits.sort((a, b) => si(a.sh) - si(b.sh) || a.k - b.k);
      }
      F.count.textContent = bad ? "Not a valid pattern" : o.q ? (F.hits.length ? `${F.hits.length.toLocaleString("en-US")} found${F.multi ? ` on ${plural(new Set(F.hits.map((x) => x.sh)).size, "sheet")}` : ""}` : "No matches") : "";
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

    /* ------------------------------------------------ named ranges */
    /** The cells a name stands for ({ sh, r0, c0, r1, c1 }), or null when it is not a plain reference (a constant, a formula). */
    function nameRange(N) {
      const a = N && N.ast;
      if (!a || (a.k !== "ref" && a.k !== "rng")) return null;
      const sh = a.sh === null ? S.cur : book.sheetByName(a.sh);
      if (!sh) return null;
      return a.k === "ref" ? { sh, r0: a.r, c0: a.c, r1: a.r, c1: a.c } : { sh, r0: a.r0, c0: a.c0, r1: Math.min(a.r1, MAXR - 1), c1: Math.min(a.c1, MAXC - 1) };
    }
    /** An absolute reference to a range of a sheet, as a name refers to it: Sales!$C$2:$C$25. */
    const absRef = (sh, s) => `${quoteSheet(sh.name)}!$${colName(s.c0)}$${s.r0 + 1}${s.r0 === s.r1 && s.c0 === s.c1 ? "" : `:$${colName(s.c1)}$${s.r1 + 1}`}`;
    /** Replace every name (one undo step); formulas that use names calculate again. */
    function setNamesUndo(after, label) {
      const before = book.nameList();
      const put = (list) => { book.setNames(list); book.recalc(null); markDirty(null, "allsheets"); afterChange(); };
      put(after);
      pushHist({ label, size: 1, undo: () => put(before), redo: () => put(after) });
    }
    /** Why a name cannot be used, or "" when it can. `except` is the name being edited. */
    function nameProblem(name, except) {
      if (!name) return "Type a name.";
      if (!validName(name)) return /^\d/.test(name) ? "A name starts with a letter or an underscore." : /\s/.test(name) ? "A name has no spaces; use an underscore, like Sales_2024." : /^[A-Za-z]{1,3}\d+$|^[Rr]\d*[Cc]\d*$/.test(name) ? `${name} is a cell reference, so it cannot be a name.` : "A name holds letters, digits, underscores and dots, starting with a letter or an underscore.";
      const hit = book.names.get(name.toUpperCase());
      if (hit && (!except || except.toUpperCase() !== name.toUpperCase())) return `${hit.name} is already a name in this workbook.`;
      if (book.names.size >= NAMES_MAX && !hit) return `A workbook holds at most ${NAMES_MAX.toLocaleString("en-US")} names.`;
      return "";
    }
    /** What a name may refer to, typed by hand: a range (B2:B9, Sales!B2:B9, $B$2) or a formula. Plain ranges are made absolute
     *  and given this sheet. Returns { ref } or { err }. */
    function nameRefFrom(text) {
      let t = String(text || "").trim().replace(/^=/, "");
      if (!t) return { err: "Type the cells the name stands for, like B2:B25, or a value." };
      let toks;
      try { parseFormula(t); toks = tokenize(t); } catch (e) { return { err: e && e.message ? e.message : "That is not a reference or a formula." }; }
      const refs = toks.filter((x) => x.t === "ref");
      if (refs.length === 1 && toks.filter((x) => x.t !== "ws").length === 1 && !refs[0].sheet2) {
        const r = refs[0];
        if (r.sheet !== null && !book.sheetByName(r.sheet)) return { err: `There is no sheet called ${r.sheet}.` };
        const abs = { ...r, sheet: r.sheet === null ? S.cur.name : r.sheet, a: { ...r.a, ar: !r.cols, ac: true }, b: r.b ? { ...r.b, ar: !r.cols, ac: true } : null };
        t = refText(abs);
      }
      return { ref: t };
    }
    function openNamesDialog(focusName) {
      if (!S.cur) return;
      if (S.editing) commitEdit(0, 0);
      const list = h("div", { class: "ed-sheet-cflist", role: "list", "aria-label": "Names in this workbook" });
      const err = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      const nameIn = h("input", { type: "text", class: "ed-sheet-input", spellcheck: "false", autocomplete: "off", "aria-label": "Name", placeholder: "Sales_2024" });
      const refIn = h("input", { type: "text", class: "ed-sheet-input", spellcheck: "false", autocomplete: "off", "aria-label": "Refers to" });
      let editing = null; // the name being changed, or null for a new one
      const addBtn = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--primary ed-sheet-btn--sm", onClick: () => save() }, "Add name");
      const cancelEdit2 = h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", hidden: true, onClick: () => reset() }, "Cancel");
      const reset = () => { editing = null; nameIn.value = ""; refIn.value = absRef(S.cur, selRange()); addBtn.textContent = "Add name"; cancelEdit2.hidden = true; err.textContent = ""; };
      const render = () => {
        list.textContent = "";
        const all = [...book.names.values()].sort((a, b) => a.name.localeCompare(b.name));
        if (!all.length) { list.append(h("p", { class: "ed-sheet-dlg-text", text: "No names yet. Name a range, such as Sales for C2:C25, then use it in formulas: =SUM(Sales)." })); return; }
        for (const N of all) {
          const rg = nameRange(N);
          list.append(h("div", { class: "ed-sheet-cfitem ed-sheet-nameitem", role: "listitem", dataset: { name: N.name } },
            h("div", { class: "ed-sheet-cfdesc" }, h("strong", { text: N.name }), h("span", { text: "=" + N.ref })),
            rg ? h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", "aria-label": `Go to ${N.name}`, onClick: () => { ctl.close(); goToName(N); } }, "Go to") : h("span"),
            h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", "aria-label": `Edit ${N.name}`, onClick: () => { editing = N.name; nameIn.value = N.name; refIn.value = N.ref; addBtn.textContent = "Save"; cancelEdit2.hidden = false; err.textContent = ""; nameIn.focus(); } }, "Edit"),
            h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: `Delete ${N.name}`, "aria-label": `Delete ${N.name}`, onClick: () => { setNamesUndo(book.nameList().filter(([n]) => n !== N.name), "Delete name"); if (editing === N.name) reset(); render(); } }, ico("trash", 16))));
        }
      };
      const save = () => {
        const name = nameIn.value.trim();
        const why = nameProblem(name, editing);
        if (why) { err.textContent = why; nameIn.focus(); return; }
        const r = nameRefFrom(refIn.value);
        if (r.err) { err.textContent = r.err; refIn.focus(); return; }
        const next = book.nameList().filter(([n]) => n !== editing);
        next.push([name, r.ref]);
        setNamesUndo(next, editing ? "Change name" : "Add name");
        reset(); render();
        nameIn.focus();
      };
      for (const inp of [nameIn, refIn]) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
      reset();
      render();
      const ctl = dialog({
        title: "Named ranges", cls: "ed-sheet-dlg--wide ed-sheet-namesdlg",
        body: h("div", { class: "ed-sheet-form" }, list,
          h("div", { class: "ed-sheet-namegrid" }, h("label", { class: "ed-sheet-field" }, h("span", { text: "Name" }), nameIn), h("label", { class: "ed-sheet-field" }, h("span", { text: "Refers to" }), refIn)),
          h("div", { class: "ed-sheet-row" }, addBtn, cancelEdit2), err),
        actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }],
      });
      if (focusName) { const N = book.names.get(String(focusName).toUpperCase()); if (N) { editing = N.name; nameIn.value = N.name; refIn.value = N.ref; addBtn.textContent = "Save"; cancelEdit2.hidden = false; } }
      nameIn.focus();
    }
    function goToName(N) {
      const rg = nameRange(N);
      if (!rg) { toast(`${N.name} is a value (=${N.ref}), not cells.`, "info"); return false; }
      if (rg.sh !== S.cur) switchSheet(rg.sh, true);
      setSel(rg.r0, rg.c0, rg.r1, rg.c1);
      focusGrid();
      return true;
    }
    /** The name of exactly these cells, if one has them (shown in the cell box, as Excel does). */
    function nameOfSel(sh, s) {
      if (!book.names.size) return "";
      for (const N of book.names.values()) { const rg = nameRange(N); if (rg && rg.sh === sh && rg.r0 === s.r0 && rg.c0 === s.c0 && rg.r1 === s.r1 && rg.c1 === s.c1) return N.name; }
      return "";
    }

    /* ------------------------------------------------ the Data menu: cleanup, names, pivot tables, groups */
    function dataItems() {
      const sh = S.cur;
      const items = [
        { label: "Sort range…", run: () => openSortDialog() },
        { label: sh && sh.filter ? "Remove filter" : "Create a filter", kbd: `${MOD === "⌘" ? "⇧⌘" : "Ctrl+Shift+"}L`, run: () => cmd.toggleFilter() },
        { sep: true },
        { label: "Remove duplicates…", run: () => openDedupeDialog() },
        { label: "Trim whitespace", run: () => trimCells() },
        { label: "Split text to columns…", run: () => openSplitDialog() },
        { sep: true },
        { label: "Import text file (CSV, TSV)…", run: () => importPick.click() },
        { label: "Pivot table…", run: () => openPivotDialog(null) },
        { label: "Named ranges…", run: () => openNamesDialog() },
        { label: "Data validation…", run: () => openDvDialog() },
        { sep: true },
        { label: "Group rows", kbd: `${MOD === "⌘" ? "⌥⇧" : "Alt+Shift+"}→`, run: () => groupSel("r", 1) },
        { label: "Ungroup rows", kbd: `${MOD === "⌘" ? "⌥⇧" : "Alt+Shift+"}←`, run: () => groupSel("r", -1) },
        { label: "Group columns", run: () => groupSel("c", 1) },
        { label: "Ungroup columns", run: () => groupSel("c", -1) },
      ];
      if (sh && (sh.outR.size || sh.outC.size)) items.push({ label: "Expand all groups", run: () => foldAll(false) }, { label: "Collapse all groups", run: () => foldAll(true) });
      return items;
    }
    /** The block a data command works on: the selection, or the data around the active cell when one cell is selected. */
    function dataBlock() {
      const s = selRange();
      if (s.r0 !== s.r1 || s.c0 !== s.c1) {
        const u = S.cur.used();
        return { r0: s.r0, c0: s.c0, r1: Math.min(s.r1, Math.max(s.r0, u.rows - 1)), c1: Math.min(s.c1, Math.max(s.c0, u.cols - 1)) };
      }
      return bigRegion(S.ar, S.ac);
    }
    /** currentRegion, but a block that reaches its 20,000-row search limit goes on down to the last filled row. */
    function bigRegion(r, c) {
      const g = currentRegion(r, c);
      if (g.r1 - g.r0 >= 20000) {
        const sh = S.cur, u = sh.used();
        let last = g.r1;
        for (let rr = u.rows - 1; rr > g.r1; rr--) { let any = false; for (let cc = g.c0; cc <= g.c1; cc++) { const v = sh.get(rr, cc); if (v !== null && v !== "") { any = true; break; } } if (any) { last = rr; break; } }
        g.r1 = last;
      }
      return g;
    }
    /** Whether the first row of a block looks like a header: text over numbers or dates, or a frozen or filtered header row. */
    function headerLike(sh, s) {
      if (s.r1 <= s.r0) return false;
      if ((sh.freeze && sh.freeze === s.r0 + 1) || (sh.filter && s.r0 === 0)) return true;
      let t0 = 0, n1 = 0, cols = 0;
      for (let c = s.c0; c <= Math.min(s.c1, s.c0 + 200); c++) { cols++; const a = sh.get(s.r0, c), b = sh.get(s.r0 + 1, c); if (typeof a === "string" && a) t0++; if (b !== null && typeof b !== "string") n1++; }
      return t0 >= Math.ceil(cols / 2) && n1 > 0;
    }
    /** Rewrite a block of cells from rows of the same block (src[i] is the old row that row r0+i gets, or -1 for an empty row); values,
     *  formulas (moved like a copy) and looks go along. One undo step. */
    function rewriteRows(sh, s, src, label) {
      const items = [];
      for (let i = 0; i <= s.r1 - s.r0; i++) {
        const r = s.r0 + i, from = src[i];
        if (from === r) continue;
        for (let c = s.c0; c <= s.c1; c++) {
          if (from < 0) { if (sh.get(r, c) !== null || sh.fx.has(key(r, c)) || sh.st.has(key(r, c))) items.push({ r, c, a: { v: null, f: null, s: null } }); continue; }
          const F = sh.fx.get(key(from, c));
          const st = sh.st.get(key(from, c)) || null;
          if (F) items.push({ r, c, a: { f: shiftFormula(F.src, r - from, 0), v: null, s: st } });
          else items.push({ r, c, a: { v: book.spillOwner(sh, from, c) ? null : sh.get(from, c), f: null, s: st } });
        }
      }
      if (items.length) editCells(sh, items, label);
      return items.length;
    }
    const cellKeyText = (v, mc) => { if (v === null || v === undefined) return ""; if (isErr(v)) return v.code; const t = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : String(v).toUpperCase(); return mc ? t : t.toLowerCase(); };
    function openDedupeDialog() {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const s = dataBlock();
      if (s.r1 <= s.r0 && !(sh.get(s.r0, s.c0) !== null)) { toast("Select the data to check first.", "info"); return; }
      const hdr = h("input", { type: "checkbox" });
      hdr.checked = headerLike(sh, s);
      const mc = h("input", { type: "checkbox" });
      const cols = h("div", { class: "ed-sheet-flist ed-sheet-dedupecols", role: "group", "aria-label": "Columns to compare" });
      const boxes = [];
      const renderCols = () => {
        cols.textContent = "";
        boxes.length = 0;
        for (let c = s.c0; c <= Math.min(s.c1, s.c0 + 199); c++) {
          const b = h("input", { type: "checkbox", checked: true });
          b.checked = true;
          boxes.push([c, b]);
          const head = hdr.checked ? fmtValue(sh.get(s.r0, c), sh.styleAt(s.r0, c) && sh.styleAt(s.r0, c).fmt) : "";
          cols.append(h("label", { class: "ed-sheet-check ed-sheet-fitem" }, b, h("span", { class: "ed-sheet-fval", text: head ? `${head} (${colName(c)})` : `Column ${colName(c)}` })));
        }
      };
      hdr.addEventListener("change", renderCols);
      renderCols();
      dialog({
        title: "Remove duplicates", cls: "ed-sheet-dlg--sm",
        body: h("div", { class: "ed-sheet-form" },
          h("p", { class: "ed-sheet-dlg-text", text: `Rows ${s.r0 + 1}–${s.r1 + 1}, columns ${colName(s.c0)}–${colName(s.c1)}. Rows whose ticked columns repeat an earlier row are removed.` }),
          h("label", { class: "ed-sheet-check" }, hdr, "The first row is a header"),
          h("span", { class: "ed-sheet-field", text: "Columns to compare" }), cols,
          h("label", { class: "ed-sheet-check" }, mc, "Match case (and surrounding spaces count)")),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Remove duplicates", kind: "primary", onClick: (c) => {
          const use = boxes.filter(([, b]) => b.checked).map(([cc]) => cc);
          if (!use.length) { toast("Tick at least one column to compare.", "warn"); return; }
          c.close();
          removeDuplicates(s, use, hdr.checked, mc.checked);
        } }],
      });
    }
    /** Remove rows of block s whose values in columns `use` repeat an earlier row's. Returns how many went. */
    function removeDuplicates(s, use, header, matchCase) {
      const sh = S.cur;
      const seen = new Set(), keep = [];
      let gone = 0;
      const r0 = header ? s.r0 + 1 : s.r0;
      for (let r = r0; r <= s.r1; r++) {
        let k = "";
        for (const c of use) {
          const v = sh.get(r, c);
          k += (matchCase ? (v === null ? "" : isErr(v) ? v.code : typeof v === "string" ? v : String(v)) : cellKeyText(v, false)) + "\u0001";
        }
        if (seen.has(k)) { gone++; continue; }
        seen.add(k); keep.push(r);
      }
      if (!gone) { toast("No duplicate rows found.", "info"); return 0; }
      const src = [];
      for (let r = s.r0; r < r0; r++) src.push(r);
      for (const r of keep) src.push(r);
      while (src.length < s.r1 - s.r0 + 1) src.push(-1);
      rewriteRows(sh, s, src, "Remove duplicates");
      setSel(s.r0, s.c0, s.r0 + (r0 - s.r0) + keep.length - 1, s.c1, { scroll: false });
      toast(`Removed ${plural(gone, "duplicate row")}. ${plural(keep.length, "unique row")} left.`, "ok");
      ui.live.textContent = `Removed ${plural(gone, "duplicate row")}.`;
      return gone;
    }
    /** Trim spaces at the ends of text cells and squeeze runs of spaces inside (non-breaking and zero-width spaces too). */
    function trimCells() {
      const sh = S.cur;
      if (!sh) return 0;
      if (S.editing) commitEdit(0, 0);
      const s0 = selRange();
      const u = sh.used();
      const s = s0.r0 === s0.r1 && s0.c0 === s0.c1 ? dataBlock() : { r0: s0.r0, c0: s0.c0, r1: Math.min(s0.r1, u.rows - 1), c1: Math.min(s0.c1, u.cols - 1) };
      const items = [];
      for (let r = s.r0; r <= s.r1; r++) {
        const row = sh.rows[r];
        if (!row) continue;
        for (let c = s.c0; c <= Math.min(s.c1, row.length - 1); c++) {
          const v = row[c];
          if (typeof v !== "string" || sh.fx.has(key(r, c)) || book.spillOwner(sh, r, c)) continue;
          const t = v.replace(/[​-‍﻿]/g, "").replace(/[ \t  -   　]+/g, " ").replace(/ *\n */g, "\n").trim();
          if (t === v) continue;
          // what is left reads like typing it (a number stays a number), but never as a formula
          let a = inputToCell(sh, r, c, t);
          if (a.f) a = { v: t, f: null };
          items.push({ r, c, a });
        }
      }
      if (!items.length) { toast("No extra spaces found.", "info"); return 0; }
      editCells(sh, items, "Trim whitespace");
      toast(`Trimmed ${plural(items.length, "cell")}.`, "ok");
      ui.live.textContent = `Trimmed ${plural(items.length, "cell")}.`;
      return items.length;
    }
    const SPLIT_SEPS = [["auto", "Detect automatically"], [",", "Comma"], [";", "Semicolon"], [".", "Period"], [" ", "Space"], ["\t", "Tab"], ["custom", "Custom"]];
    /** Split one cell's text by a separator (quotes keep a separator inside them, like CSV). */
    function splitText(t, sep, merge) {
      if (!sep) return [t];
      const out = [];
      let cur = "", q = false;
      for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        if (ch === '"' && sep !== '"') { if (q && t[i + 1] === '"') { cur += '"'; i++; } else if (q || cur === "") q = !q; else cur += ch; continue; }
        if (!q && t.startsWith(sep, i)) { out.push(cur); cur = ""; i += sep.length - 1; continue; }
        cur += ch;
      }
      out.push(cur);
      return merge ? out.filter((x, i) => x !== "" || i === 0) : out;
    }
    function detectSep(texts) {
      let best = ",", score = -1;
      for (const sep of [",", ";", "\t", "|", " ", "/", "-"]) {
        let n = 0, hits = 0;
        for (const t of texts.slice(0, 200)) { const k = t.split(sep).length - 1; if (k) { hits++; n += k; } }
        const sc = hits * 1000 + n;
        if (hits && sc > score) { score = sc; best = sep; }
      }
      return best;
    }
    function openSplitDialog() {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      const s0 = selRange();
      if (s0.c0 !== s0.c1) { toast("Select cells in one column to split.", "info"); return; }
      const u = sh.used();
      let s = { ...s0, r1: Math.min(s0.r1, Math.max(s0.r0, u.rows - 1)) };
      if (s0.r0 === s0.r1) { const g = bigRegion(s0.r0, s0.c0); s = { r0: g.r0, r1: g.r1, c0: s0.c0, c1: s0.c0 }; }
      const texts = [];
      for (let r = s.r0; r <= s.r1; r++) { const v = sh.get(r, s.c0); if (typeof v === "string" && !sh.fx.has(key(r, s.c0))) texts.push(v); }
      if (!texts.length) { toast("There is no text to split in this column.", "info"); return; }
      const sel = h("select", { class: "ed-sheet-input", "aria-label": "Separator" }, SPLIT_SEPS.map(([v, l]) => h("option", { value: v, text: l })));
      const custom = h("input", { type: "text", class: "ed-sheet-input", maxlength: "8", "aria-label": "Custom separator", placeholder: "e.g. |", hidden: true });
      const merge = h("input", { type: "checkbox" });
      const prev = h("div", { class: "ed-sheet-splitprev", role: "table", "aria-label": "Preview" });
      const info = h("p", { class: "ed-sheet-dlg-text", "aria-live": "polite" });
      const sepNow = () => (sel.value === "auto" ? detectSep(texts) : sel.value === "custom" ? custom.value : sel.value);
      const draw2 = () => {
        custom.hidden = sel.value !== "custom";
        const sep = sepNow();
        prev.textContent = "";
        let maxN = 1;
        for (const t of texts) maxN = Math.max(maxN, splitText(t, sep, merge.checked).length);
        for (const t of texts.slice(0, 6)) {
          const parts = splitText(t, sep, merge.checked);
          prev.append(h("div", { class: "ed-sheet-splitrow", role: "row" }, ...parts.slice(0, 8).map((p) => h("span", { role: "cell", text: p || " " }))));
        }
        const name = sel.value === "auto" ? `Detected: ${({ ",": "comma", ";": "semicolon", "\t": "tab", "|": "bar", " ": "space", "/": "slash", "-": "hyphen" })[sep] || sep}. ` : "";
        info.textContent = `${name}${plural(texts.length, "cell")} into up to ${plural(Math.min(maxN, MAXC - s.c0), "column")} (${colName(s.c0)}–${colName(Math.min(MAXC - 1, s.c0 + maxN - 1))}).`;
      };
      for (const x of [sel, custom, merge]) x.addEventListener(x === custom ? "input" : "change", draw2);
      draw2();
      dialog({
        title: "Split text to columns", cls: "ed-sheet-dlg--wide",
        body: h("div", { class: "ed-sheet-form" },
          h("div", { class: "ed-sheet-row" }, h("label", { class: "ed-sheet-field ed-sheet-grow" }, h("span", { text: "Separator" }), sel), custom),
          h("label", { class: "ed-sheet-check" }, merge, "Treat repeated separators as one"), prev, info),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Split", kind: "primary", onClick: (c) => { const sep = sepNow(); if (!sep) { toast("Type a separator.", "warn"); return; } c.close(); splitColumn(s, sep, merge.checked); } }],
      });
    }
    /** Split the text cells of column s.c0 (rows s.r0..s.r1) into that column and the ones to its right. */
    function splitColumn(s, sep, mergeSeps) {
      const sh = S.cur;
      const items = [];
      let over = 0, maxN = 1;
      for (let r = s.r0; r <= s.r1; r++) {
        const v = sh.get(r, s.c0);
        if (typeof v !== "string" || sh.fx.has(key(r, s.c0))) continue;
        const parts = splitText(v, sep, mergeSeps);
        if (parts.length < 2) continue;
        maxN = Math.max(maxN, parts.length);
        parts.forEach((p, j) => {
          const c = s.c0 + j;
          if (c >= MAXC) return;
          if (j > 0 && (sh.get(r, c) !== null || sh.fx.has(key(r, c)))) over++;
          let a = inputToCell(sh, r, c, p.trim() === p ? p : p.trim());
          if (a.f) a = { v: p, f: null }; // text that starts with "=" stays text
          items.push({ r, c, a });
        });
      }
      if (!items.length) { toast("No cell holds that separator.", "info"); return 0; }
      const go = () => { editCells(sh, items, "Split text to columns"); setSel(s.r0, s.c0, s.r1, Math.min(MAXC - 1, s.c0 + maxN - 1), { scroll: false }); toast(`Split into ${plural(maxN, "column")}.`, "ok"); };
      if (over) {
        dialog({ title: "Replace the cells to the right?", cls: "ed-sheet-dlg--sm", body: h("p", { class: "ed-sheet-dlg-text", text: `${plural(over, "cell")} to the right already hold something and will be replaced. Undo brings them back.` }),
          actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Replace", kind: "primary", onClick: (c) => { c.close(); go(); } }], focusBtn: "Replace" });
      } else go();
      return items.length;
    }

    /* ------------------------------------------------ paste special */
    /** Paste what this tab copied, in part: "values" (results, no formulas or looks), "formats" (looks only), "formulas" (formulas and values,
     *  no looks) or "transpose" (rows become columns). Text copied elsewhere pastes as values (transposed when asked). */
    async function pasteSpecial(mode) {
      const sh = S.cur;
      if (!sh) return;
      if (S.editing) commitEdit(0, 0);
      let clip = S.clip && book.sheetById(S.clip.sheetId) ? S.clip : null;
      let text = "";
      if (!clip || clip.ext) {
        try { if (navigator.clipboard && navigator.clipboard.readText) text = await navigator.clipboard.readText(); } catch { text = ""; }
        if (clip && normEol(text) !== normEol(clip.tsv) && text) clip = null;
      } else {
        try { if (navigator.clipboard && navigator.clipboard.readText) { const t = await navigator.clipboard.readText(); if (t && normEol(t) !== normEol(clip.tsv)) { clip = null; text = t; } } } catch { /* the tab's own copy */ }
      }
      return pasteSpecialFrom(mode, clip, text);
    }
    /** A formula pasted transposed, as Excel does: a reference relative in both ways keeps its offset with rows and columns
     *  swapped (=A1+B1 beside its cells becomes =E5+E6 above its cells); absolute parts stay; a mixed one moves like a paste. */
    function transposeFormula(src, r0, c0, r, c) {
      return mapRefs(src, (t) => {
        const mv = (p) => {
          if (t.cols || (p.ar && p.ac)) return t.cols ? { ...p, c: p.ac ? p.c : p.c + (c - c0) } : p;
          if (!p.ar && !p.ac) return { ...p, r: r + (p.c - c0), c: c + (p.r - r0) };
          return { ...p, r: p.ar ? p.r : p.r + (r - r0), c: p.ac ? p.c : p.c + (c - c0) };
        };
        const a = mv(t.a), b = t.b ? mv(t.b) : null;
        for (const p of [a, b]) if (p && (p.r < 0 || p.r >= MAXR || p.c < 0 || p.c >= MAXC)) return "#REF!";
        if (b && !t.cols) return { ...t, a: { ...a, r: Math.min(a.r, b.r), c: Math.min(a.c, b.c) }, b: { ...b, r: Math.max(a.r, b.r), c: Math.max(a.c, b.c) } };
        return { ...t, a, b };
      });
    }
    function pasteSpecialFrom(mode, clip, text) {
      const sh = S.cur;
      const s = selRange();
      const items = [];
      let nr, nc;
      if (clip) {
        const src = book.sheetById(clip.sheetId);
        nr = clip.rows.length; nc = clip.nc;
        if (mode === "transpose" && nr * nc > 1e6) { toast("That is too much to transpose at once.", "warn"); return 0; }
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
          const x = clip.cells[i][j];
          const r = mode === "transpose" ? s.r0 + j : s.r0 + i, c = mode === "transpose" ? s.c0 + i : s.c0 + j;
          if (r >= MAXR || c >= MAXC) continue;
          const srcR = clip.rows[i], srcC = clip.c0 + j;
          const shown = src ? src.get(srcR, srcC) : x.v;
          if (mode === "values") {
            // the result as it stands, with the number format so a date stays a date; no formula, no other look
            const st = x.s && x.s.fmt ? style({ ...(sh.styleAt(r, c) || {}), fmt: x.s.fmt }) : sh.st.get(key(r, c)) || null;
            items.push({ r, c, a: { v: isErr(shown) ? shown : shown === undefined ? null : shown, f: null, s: st } });
          } else if (mode === "formats") items.push({ r, c, a: { s: x.s || null } });
          else if (mode === "formulas") items.push({ r, c, a: x.f ? { f: shiftFormula(x.f, r - srcR, c - srcC), v: null } : { v: x.v, f: null } });
          else items.push({ r, c, a: x.f ? { f: transposeFormula(x.f, srcR, srcC, r, c), v: null, s: x.s } : { v: x.v, f: null, s: x.s } });
        }
      } else {
        const m = text ? parseTsv(text) : null;
        if (!m || !m.length) { toast(TOUCH ? "Nothing to paste yet. Copy cells first." : `Copy cells first, then paste special.`, "info"); return 0; }
        if (mode === "formats") { toast("Formats can be pasted only from cells copied in this editor.", "info"); return 0; }
        nr = m.length; nc = maxOf(m.map((r) => r.length));
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
          const r = mode === "transpose" ? s.r0 + j : s.r0 + i, c = mode === "transpose" ? s.c0 + i : s.c0 + j;
          if (r >= MAXR || c >= MAXC) continue;
          const t = m[i][j] === undefined ? "" : m[i][j];
          let a = inputToCell(sh, r, c, t);
          if (a.f && mode === "values") a = { v: t, f: null };
          items.push({ r, c, a });
        }
      }
      if (!items.length) return 0;
      const label = { values: "Paste values", formats: "Paste formats", formulas: "Paste formulas", transpose: "Paste transposed" }[mode] || "Paste";
      editCells(sh, items, label);
      const rr = mode === "transpose" ? nc : nr, cc = mode === "transpose" ? nr : nc;
      setSel(s.r0, s.c0, Math.min(MAXR - 1, s.r0 + rr - 1), Math.min(MAXC - 1, s.c0 + cc - 1), { scroll: false });
      if (clip && clip.cut && mode !== "formats") { S.clip.live = false; }
      ui.live.textContent = `${label}.`;
      return items.length;
    }
    const pasteSpecialItems = () => [
      { label: "Paste values only", kbd: `${MOD === "⌘" ? "⇧⌘" : "Ctrl+Shift+"}V`, run: () => pasteSpecial("values") },
      { label: "Paste formats only", run: () => pasteSpecial("formats") },
      { label: "Paste formulas only", run: () => pasteSpecial("formulas") },
      { label: "Paste transposed", run: () => pasteSpecial("transpose") },
    ];

    /* ------------------------------------------------ import a text file with options (CSV, TSV, other delimiters, encodings) */
    const IMPORT_ENC = [["auto", "Detect (UTF-8, else Windows Western)"], ["utf-8", "UTF-8"], ["windows-1252", "Western European (Windows-1252)"], ["iso-8859-2", "Central European (ISO-8859-2)"], ["windows-1251", "Cyrillic (Windows-1251)"], ["utf-16le", "UTF-16 LE"], ["utf-16be", "UTF-16 BE"], ["shift_jis", "Japanese (Shift_JIS)"], ["gbk", "Chinese, simplified (GBK)"], ["big5", "Chinese, traditional (Big5)"], ["euc-kr", "Korean (EUC-KR)"]];
    const IMPORT_DELIM = [["auto", "Detect"], [",", "Comma ,"], [";", "Semicolon ;"], ["\t", "Tab"], ["|", "Vertical bar |"], [" ", "Space"], ["custom", "Other…"]];
    const delimName = (d) => (IMPORT_DELIM.find(([k]) => k === d) || [d, `“${d}”`])[1];
    function decodeAs(bytes, enc) {
      if (enc === "auto") return decodeText(bytes);
      let u8 = bytes;
      if (enc === "utf-8" && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) u8 = u8.subarray(3);
      if (enc === "utf-16le" && u8[0] === 0xff && u8[1] === 0xfe) u8 = u8.subarray(2);
      if (enc === "utf-16be" && u8[0] === 0xfe && u8[1] === 0xff) u8 = u8.subarray(2);
      try { return new TextDecoder(enc).decode(u8); } catch { return decodeText(bytes); }
    }
    const importPick = h("input", { type: "file", accept: ".csv,.tsv,.tab,.txt,.dat,.prn,text/csv,text/plain,text/tab-separated-values", hidden: true });
    listen(importPick, "change", () => { const f = importPick.files[0]; importPick.value = ""; if (f) openImportDialog(f); });
    ui.stage.append(importPick);
    /** The import dialog: how the text is read (encoding, delimiter, decimal comma, lines to skip, header, types) with a live
     *  preview, and where it goes (a new sheet, or the selected cell). One undo step. */
    async function openImportDialog(file) {
      if (S.editing) commitEdit(0, 0);
      if (file.size > LIMIT.csvBytes) { toast(`${file.name} is ${fmtBytes(file.size)}. This editor opens text files up to ${fmtBytes(LIMIT.csvBytes)}.`, "warn"); return; }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sel = (list, label) => h("select", { class: "ed-sheet-input", "aria-label": label }, list.map(([k, l]) => h("option", { value: k, text: l })));
      const encSel = sel(IMPORT_ENC, "Character set");
      const delimSel = sel(IMPORT_DELIM, "Delimiter");
      const customIn = h("input", { type: "text", class: "ed-sheet-input ed-sheet-impcustom", maxlength: "1", "aria-label": "Other delimiter (one character)", hidden: true });
      const decSel = sel([[".", "1,234.5 (decimal point)"], [",", "1.234,5 (decimal comma)"]], "Numbers");
      const skipIn = h("input", { type: "number", class: "ed-sheet-input", min: "0", max: "1000", value: "0", "aria-label": "Lines to skip at the top" });
      const headChk = h("input", { type: "checkbox" });
      const typesChk = h("input", { type: "checkbox", checked: true });
      typesChk.checked = true;
      const placeSel = sel([["new", "A new sheet"], ["here", "This sheet, from the selected cell"]], "Put it on");
      if (!S.cur) placeSel.disabled = true;
      const prev = h("div", { class: "ed-sheet-pvprev ed-sheet-impprev", role: "region", "aria-label": "Preview" });
      const info = h("p", { class: "ed-sheet-dlg-text", "aria-live": "polite" });
      let text = "";
      const decode = () => { text = decodeAs(bytes, encSel.value); };
      const opts = () => {
        const skip = clamp(Math.trunc(+skipIn.value) || 0, 0, 1000);
        const body = skipLines(text, skip);
        const d = delimSel.value === "auto" ? sniffDelimiter(body) : delimSel.value === "custom" ? customIn.value || "," : delimSel.value;
        return { skip, delim: d, dec: decSel.value, text: !typesChk.checked, header: headChk.checked, place: placeSel.value };
      };
      let seq = 0;
      async function render() {
        const my = ++seq;
        customIn.hidden = delimSel.value !== "custom";
        const o = opts();
        let head = skipLines(text, o.skip).slice(0, 65536);
        const cut = head.lastIndexOf("\n");
        if (cut > 0 && head.length === 65536) head = head.slice(0, cut);
        let res;
        try { res = await parseDelimited(head, o.delim, "preview", null, null, o); } catch (e) { if (my === seq) { prev.textContent = ""; info.textContent = e.message || String(e); } return; }
        if (my !== seq) return;
        const sh = res.sheet, u = sh.used();
        prev.textContent = "";
        const tbl = h("table", { class: "ed-sheet-pvtable" });
        for (let r = 0; r < Math.min(u.rows, 8); r++) {
          const tr = h("tr", { class: r === 0 && o.header ? "is-head" : "" });
          for (let c = 0; c < Math.min(u.cols, 8); c++) { const v = sh.get(r, c); const st = sh.styleAt(r, c); tr.append(h(r === 0 && o.header ? "th" : "td", { class: typeof v === "number" ? "is-num" : "", text: v === null ? "" : fmtValue(v, st && st.fmt) })); }
          tbl.append(tr);
        }
        prev.append(tbl);
        const lines = (text.match(/\n/g) || []).length + 1;
        info.textContent = `${delimSel.value === "auto" ? `Delimiter: ${delimName(o.delim)} (detected). ` : ""}${plural(u.cols, "column")}; about ${plural(Math.max(0, lines - o.skip), "line")}.`;
      }
      decode();
      for (const el of [encSel]) el.addEventListener("change", () => { decode(); render(); });
      for (const el of [delimSel, decSel, placeSel]) el.addEventListener("change", render);
      for (const el of [customIn, skipIn]) el.addEventListener("input", render);
      for (const el of [headChk, typesChk]) el.addEventListener("change", render);
      // a semicolon file is usually written with decimal commas
      if (sniffDelimiter(text) === ";") decSel.value = ",";
      const field = (label, el) => h("label", { class: "ed-sheet-field" }, h("span", { text: label }), el);
      dialog({
        title: `Import ${file.name}`, cls: "ed-sheet-dlg--wide ed-sheet-importdlg",
        body: h("div", { class: "ed-sheet-form" },
          h("div", { class: "ed-sheet-pdfgrid" }, field("Character set", encSel), h("div", { class: "ed-sheet-field" }, h("span", { text: "Delimiter" }), h("div", { class: "ed-sheet-row" }, delimSel, customIn)), field("Numbers", decSel), field("Lines to skip at the top", skipIn), field("Put it on", placeSel)),
          h("label", { class: "ed-sheet-check" }, headChk, "The first row holds the column names (bold, and kept in view)"),
          h("label", { class: "ed-sheet-check" }, typesChk, "Read numbers and dates (off: keep every cell as text, like codes with leading zeros)"),
          h("h3", { class: "ed-sheet-pvh", text: "Preview" }), info, prev),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { id: "ok", label: "Import", kind: "primary", onClick: async (c) => { const o = opts(); c.close(); await importText(file.name, text, o); } }],
        focusFirst: false, focusBtn: "Import",
      });
      await render();
    }
    /** Read text as a table with the import options and put it where they say. */
    async function importText(name, text, o) {
      const L = showLoading(`Importing ${name}…`);
      let res;
      try { res = await parseDelimited(skipLines(text, o.skip), o.delim, book.uniqueName(stemOf(name)), (f) => { if (L.cancelled) throw new Cancelled(); L.progress(f); }, { used: totalCells() }, o); }
      catch (e) { L.done(); if (!(e instanceof Cancelled)) toast(e.message || String(e), "err"); return false; }
      L.done();
      const sh = res.sheet;
      for (const w of res.warnings) toast(CSV_WARN[w], "warn");
      if (o.header) { const row = sh.rows[0] || []; for (let c = 0; c < row.length; c++) if (row[c] !== undefined && row[c] !== null) sh.st.set(key(0, c), style({ ...(sh.st.get(key(0, c)) || {}), b: 1 })); }
      if (o.place === "here" && S.cur) {
        const u = sh.used();
        if (u.rows * u.cols > 2e6) { toast("That is more than 2 million cells to place at once. Import it to a new sheet.", "warn"); return false; }
        const items = [];
        for (let r = 0; r < u.rows && S.ar + r < MAXR; r++) for (let c = 0; c < u.cols && S.ac + c < MAXC; c++) { const v = sh.get(r, c); items.push({ r: S.ar + r, c: S.ac + c, a: { v, f: null, s: sh.st.get(key(r, c)) || null } }); }
        editCells(S.cur, items, "Import text");
        setSel(S.ar, S.ac, Math.min(MAXR - 1, S.ar + u.rows - 1), Math.min(MAXC - 1, S.ac + u.cols - 1), { scroll: false });
        afterChange();
        return true;
      }
      if (book.sheets.length >= LIMIT.sheets) { toast(`A workbook here holds at most ${LIMIT.sheets} sheets.`, "warn"); return false; }
      if (o.header) sh.freeze = 1;
      const fresh = !book.sheets.length;
      const prevSh = S.cur;
      const put = () => { book.sheets.push(sh); book.reindex(); book.recalc(null); noteFit(sh); if (sh.hasFit) refitAll(sh); markDirty(sh, "all"); markDirty(null, "meta"); switchSheet(sh); };
      put();
      if (fresh) { S.name = stemOf(name); hist.list = []; hist.i = -1; hist.cells = 0; }
      else pushHist({ label: "Import text file", size: 1, sheetId: sh.id, undo: () => { book.sheets.splice(book.sheets.indexOf(sh), 1); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(prevSh); }, redo: put });
      setSel(0, 0);
      afterChange();
      toast(`Imported ${plural(sh.used().rows, "row")} into ${sh.name}.`, "ok");
      return true;
    }

    /* ------------------------------------------------ pivot tables */
    /** The pivot table whose cells hold (r, c) on a sheet, if any. */
    function pivotAt(sh, r, c) {
      for (const P of sh.pivots || []) if (r >= P.at.r && c >= P.at.c && r < P.at.r + Math.max(1, P.area.rows) && c < P.at.c + Math.max(1, P.area.cols)) return P;
      return null;
    }
    // bold and rules only, no fills: the table reads the same in a light or dark theme, printed, and in other programs
    const pivotLook = { head: style({ b: 1, bd: "b" }), headFirst: style({ b: 1 }), total: style({ b: 1, bd: "t2" }) };
    /** The cell edits that write pivot P's layout L where it sits (clearing what it covered before and no longer does). */
    function pivotItems(sh, P, L, oldArea) {
      const items = [];
      const rows = L.grid.length, cols = L.width;
      const seen = new Set();
      for (let i = 0; i < rows; i++) {
        const r = P.at.r + i;
        if (r >= MAXR) break;
        for (let j = 0; j < cols; j++) {
          const c = P.at.c + j;
          if (c >= MAXC) break;
          const v = L.grid[i][j];
          const f = L.fmts[i][j] || "";
          let look = i < L.head ? (i === L.head - 1 ? pivotLook.head : pivotLook.headFirst) : i === L.total ? pivotLook.total : null;
          if (f) look = style({ ...(look || {}), fmt: f });
          items.push({ r, c, a: { v: v === undefined || v === "" ? null : v, f: null, s: look } });
          seen.add(key(r, c));
        }
      }
      if (oldArea) for (let i = 0; i < oldArea.rows; i++) for (let j = 0; j < oldArea.cols; j++) {
        const r = P.at.r + i, c = P.at.c + j;
        if (r < MAXR && c < MAXC && !seen.has(key(r, c))) items.push({ r, c, a: { v: null, f: null, s: null } });
      }
      return items;
    }
    /** Write pivot P on sheet sh again from its source (one undo step). Returns false with a message when it cannot. */
    function refreshPivot(sh, P, label, quiet) {
      const L = computePivot(book, P);
      if (L.err) { if (!quiet) toast(L.err, "warn"); return false; }
      const before = { ...P.area };
      const items = pivotItems(sh, P, L, P.area);
      const after = { rows: L.grid.length, cols: L.width };
      // unchanged: nothing to do (a quiet refresh when the sheet opens)
      if (quiet && before.rows === after.rows && before.cols === after.cols && items.every((it) => { const v = sh.get(it.r, it.c); const s0 = sh.st.get(key(it.r, it.c)) || null; return (v === it.a.v || (isErr(v) && isErr(it.a.v) && v.code === it.a.v.code)) && s0 === it.a.s && !sh.fx.has(key(it.r, it.c)); })) return true;
      P.area = after;
      if (quiet) {
        // a refresh nobody asked for (the sheet was opened) is not an undo step: the next opening writes it again anyway
        const its = items.filter((it) => { const v = sh.get(it.r, it.c); return !(v === it.a.v || (isErr(v) && isErr(it.a.v) && v.code === it.a.v.code)) || (sh.st.get(key(it.r, it.c)) || null) !== it.a.s || sh.fx.has(key(it.r, it.c)); });
        applyCells(sh, its, "a");
        markDirty(sh, "meta");
        return true;
      }
      editCells(sh, items, label || "Refresh pivot table");
      const e = hist.list[hist.i];
      if (e && e.label === (label || "Refresh pivot table")) {
        const u = e.undo, re = e.redo;
        e.undo = () => { u(); P.area = before; markDirty(sh, "meta"); };
        e.redo = () => { re(); P.area = after; markDirty(sh, "meta"); };
      }
      markDirty(sh, "meta");
      return true;
    }
    /** Pivots read their source: refresh the ones on a sheet when it is shown (only if their numbers changed). */
    function refreshPivotsOn(sh) {
      for (const P of sh.pivots || []) if (P.auto !== false) refreshPivot(sh, P, "Refresh pivot table", true);
    }
    /** A pivot table read from a file: its size, and whether its cells are what this editor would write there. When they are not (another
     *  program laid it out, or its data changed since), it is not rewritten on its own when its sheet opens: Refresh does that, as an undo step. */
    function adoptPivots(sh) {
      for (const P of sh.pivots || []) {
        const L = computePivot(book, P);
        if (L.err) { P.auto = false; continue; }
        P.area = { rows: L.grid.length, cols: L.width };
        const items = pivotItems(sh, P, L, null);
        P.auto = items.every((it) => { const v = sh.get(it.r, it.c), w = it.a.v; return v === w || (typeof v === "number" && typeof w === "number" && Math.abs(v - w) <= 1e-9 * Math.max(1, Math.abs(w))) || (isErr(v) && isErr(w) && v.code === w.code); });
      }
    }
    function deletePivot(sh, P) {
      const items = [];
      for (let i = 0; i < P.area.rows; i++) for (let j = 0; j < P.area.cols; j++) { const r = P.at.r + i, c = P.at.c + j; if (r < MAXR && c < MAXC) items.push({ r, c, a: { v: null, f: null, s: null } }); }
      const before = sh.pivots, after = sh.pivots.filter((x) => x !== P);
      editCells(sh, items, "Delete pivot table");
      sh.pivots = after;
      const e = hist.list[hist.i];
      if (e && e.label === "Delete pivot table") { const u = e.undo, re = e.redo; e.undo = () => { u(); sh.pivots = before; markDirty(sh, "meta"); }; e.redo = () => { re(); sh.pivots = after; markDirty(sh, "meta"); }; }
      markDirty(sh, "meta");
      afterChange();
    }
    const pivotItemsMenu = (sh, P) => [
      { label: "Edit pivot table…", run: () => openPivotDialog(P) },
      { label: "Refresh pivot table", run: () => { if (refreshPivot(sh, P, "Refresh pivot table")) toast("Pivot table refreshed.", "ok"); } },
      { label: "Delete pivot table", run: () => deletePivot(sh, P) },
    ];
    /** Parse "Sales!A1:H25" or "A1:H25" (this sheet) as a pivot source; { sh, r0, c0, r1, c1 } or { err }. */
    function parseSrcRange(text) {
      const m = /^\s*(?:(?:'((?:[^']|'')+)'|([^!]+))!)?\$?([A-Za-z]{1,3})\$?(\d{1,7}):\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(text || "");
      if (!m) return { err: "Type the data's range with its header row, like A1:H500 or Sales!A1:H500." };
      const name = m[1] ? m[1].replace(/''/g, "'") : m[2];
      const sh = name ? book.sheetByName(name.trim()) : S.cur;
      if (!sh) return { err: `There is no sheet called ${name}.` };
      const r0 = +m[4] - 1, r1 = +m[6] - 1, c0 = colIndex(m[3].toUpperCase()), c1 = colIndex(m[5].toUpperCase());
      const a = { sh, r0: Math.min(r0, r1), r1: Math.min(MAXR - 1, Math.max(r0, r1)), c0: Math.min(c0, c1), c1: Math.min(MAXC - 1, Math.max(c0, c1)) };
      if (a.r1 === a.r0) return { err: "The range needs a header row and at least one row of data." };
      if (a.c1 - a.c0 >= 1000) return { err: "A pivot table reads at most 1,000 columns." };
      return a;
    }
    /** The pivot table editor: drag fields (or use each field's Add menu) into Rows, Columns, Values and Filters; the table
     *  previews live. P: the pivot to edit, or null for a new one from the selection (or the data around the active cell). */
    function openPivotDialog(P0) {
      if (!S.cur) return;
      if (S.editing) commitEdit(0, 0);
      if (!P0) { const hereP = pivotAt(S.cur, S.ar, S.ac); if (hereP) P0 = hereP; }
      const hostSh = P0 ? book.sheets.find((x) => (x.pivots || []).includes(P0)) : null;
      let srcSh = P0 ? book.sheetById(P0.src.sheetId) : S.cur;
      let blk = P0 ? { ...P0.src } : dataBlock();
      if (!P0 && blk.r1 <= blk.r0) { toast("Select the data first: a header row and the rows under it.", "info"); return; }
      const st = P0 ? { rows: P0.rows.slice(), cols: P0.cols.slice(), vals: P0.vals.map((v) => ({ ...v })), filters: P0.filters.map((f) => ({ c: f.c, hide: f.hide.slice() })) } : { rows: [], cols: [], vals: [], filters: [] };
      const srcIn = h("input", { type: "text", class: "ed-sheet-input", spellcheck: "false", "aria-label": "Data range (with its header row)", value: `${quoteSheet(srcSh.name)}!${a1(blk.r0, blk.c0)}:${a1(blk.r1, blk.c1)}` });
      const err = h("p", { class: "ed-sheet-dlg-err", role: "alert" });
      const fieldsEl = h("div", { class: "ed-sheet-pvfields", role: "list", "aria-label": "Fields" });
      const zone = (id, label, hint) => {
        const list = h("div", { class: "ed-sheet-pvzone-list", role: "list", "aria-label": label });
        const el = h("section", { class: "ed-sheet-pvzone", dataset: { zone: id } }, h("h3", { text: label }), list, h("p", { class: "ed-sheet-pvzone-hint", text: hint }));
        el.addEventListener("dragover", (e) => { if (drag) { e.preventDefault(); el.classList.add("is-over"); } });
        el.addEventListener("dragleave", (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove("is-over"); });
        el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("is-over"); if (!drag) return; const before = [...list.children].find((ch) => { const b = ch.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; }); moveField(drag.c, drag.from, id, before ? +before.dataset.i : null); drag = null; });
        return { el, list };
      };
      const Z = { rows: zone("rows", "Rows", "Drop a field here: one row per value."), cols: zone("cols", "Columns", "One column per value."), vals: zone("vals", "Values", "Numbers to add up, count or average."), filters: zone("filters", "Filters", "Leave some values out.") };
      const prev = h("div", { class: "ed-sheet-pvprev", role: "region", "aria-label": "Preview" });
      const info = h("p", { class: "ed-sheet-dlg-text", "aria-live": "polite" });
      const placeNew = h("input", { type: "radio", name: "ed-sheet-pvplace", checked: true });
      const placeHere = h("input", { type: "radio", name: "ed-sheet-pvplace" });
      placeNew.checked = true;
      const atIn = h("input", { type: "text", class: "ed-sheet-input ed-sheet-pvat", spellcheck: "false", "aria-label": "Top-left cell for the pivot table", value: "" });
      let names = [];
      let drag = null;
      const readFields = () => { names = pivotFieldNames(srcSh, blk); };
      const zoneOf = (c) => (st.rows.includes(c) ? "rows" : st.cols.includes(c) ? "cols" : st.filters.some((f) => f.c === c) ? "filters" : null);
      function moveField(c, from, to, beforeIdx) {
        // a field is in Rows, Columns or Filters at most once (Values may take the same field again, with another sum)
        if (from === "vals" && to !== "vals") st.vals = st.vals.filter((v, i) => !(v.c === c && i === drag?.i));
        if (to !== "vals") { st.rows = st.rows.filter((x) => x !== c); st.cols = st.cols.filter((x) => x !== c); st.filters = st.filters.filter((f) => f.c !== c); }
        if (to === "rows" || to === "cols") { const list = st[to]; const at = beforeIdx === null || beforeIdx === undefined ? list.length : clamp(beforeIdx, 0, list.length); list.splice(at, 0, c); if (list.length > PIVOT_LIMIT.fields) list.length = PIVOT_LIMIT.fields; }
        else if (to === "filters") st.filters.push({ c, hide: [] });
        else if (to === "vals") {
          if (from === "vals" && drag && drag.i !== undefined) { const [v] = st.vals.splice(drag.i, 1); st.vals.splice(beforeIdx === null || beforeIdx === undefined ? st.vals.length : clamp(beforeIdx, 0, st.vals.length), 0, v); }
          else if (st.vals.length < PIVOT_LIMIT.fields) st.vals.push({ c, fn: numericCol(c) ? "sum" : "count" });
        }
        render();
      }
      const numericCol = (c) => { let n = 0, t = 0; for (let r = blk.r0 + 1; r <= Math.min(blk.r1, blk.r0 + 200); r++) { const v = srcSh.get(r, c); if (typeof v === "number") n++; else if (v !== null && v !== "") t++; } return n > 0 && n >= t; };
      const addMenu = (c, btn) => openMenu([
        { label: "Add to Rows", run: () => moveField(c, null, "rows") }, { label: "Add to Columns", run: () => moveField(c, null, "cols") },
        { label: "Add to Values", run: () => moveField(c, null, "vals") }, { label: "Add to Filters", run: () => moveField(c, null, "filters") },
      ], { anchor: btn });
      const chip = (c, zoneId, i) => {
        const nameText = names[c - blk.c0] || colName(c);
        const el = h("div", { class: "ed-sheet-pvchip", role: "listitem", draggable: "true", dataset: { c: String(c), i: String(i === undefined ? -1 : i) } });
        el.addEventListener("dragstart", (e) => { drag = { c, from: zoneId, i }; e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", nameText); } catch { /* ignore */ } el.classList.add("is-drag"); });
        el.addEventListener("dragend", () => { el.classList.remove("is-drag"); drag = null; for (const z of Object.values(Z)) z.el.classList.remove("is-over"); });
        el.append(h("span", { class: "ed-sheet-pvgrip", "aria-hidden": "true", text: "⋮⋮" }), h("span", { class: "ed-sheet-pvname", text: nameText }));
        if (!zoneId) {
          el.append(h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", "aria-haspopup": "menu", "aria-label": `Add ${nameText} to…`, onClick: (e) => addMenu(c, e.currentTarget) }, "Add", ico("chevD", 12)));
          const z = zoneOf(c) || (st.vals.some((v) => v.c === c) ? "vals" : null);
          if (z) el.classList.add("is-used");
        } else {
          if (zoneId === "vals") {
            const sel = h("select", { class: "ed-sheet-input ed-sheet-pvfn", "aria-label": `Summarise ${nameText} by` }, PIVOT_FNS.map(([k, l]) => h("option", { value: k, text: l })));
            sel.value = st.vals[i].fn;
            sel.addEventListener("change", () => { st.vals[i].fn = sel.value; render(); });
            el.append(sel);
          }
          if (zoneId === "filters") {
            const f = st.filters.find((x) => x.c === c);
            el.append(h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--ghost ed-sheet-btn--sm", "aria-label": `Choose the values of ${nameText} to show`, onClick: (e) => filterPick(c, f, e.currentTarget) }, f.hide.length ? `${f.hide.length} hidden` : "All shown"));
          }
          el.append(h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon ed-sheet-pvrm", title: `Remove ${nameText}`, "aria-label": `Remove ${nameText} from ${zoneId === "vals" ? "Values" : zoneId === "rows" ? "Rows" : zoneId === "cols" ? "Columns" : "Filters"}`, onClick: () => {
            if (zoneId === "vals") st.vals.splice(i, 1); else if (zoneId === "filters") st.filters = st.filters.filter((x) => x.c !== c); else st[zoneId] = st[zoneId].filter((x) => x !== c);
            render();
          } }, ico("close", 14)));
        }
        return el;
      };
      const filterPick = (c, f, btn) => {
        const vals = new Map();
        for (let r = blk.r0 + 1; r <= Math.min(blk.r1, srcSh.rows.length - 1); r++) { const v = srcSh.get(r, c); const s2 = srcSh.styleAt(r, c); const t = v === null || v === "" ? "" : isErr(v) ? v.code : fmtValue(v, s2 && s2.fmt); vals.set(t, (vals.get(t) || 0) + 1); if (vals.size > 500) break; }
        const hide = new Set(f.hide);
        const boxes = [...vals.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((t) => { const b = h("input", { type: "checkbox" }); b.checked = !hide.has(t); return [t, b]; });
        dialog({ title: `Show these values of ${names[c - blk.c0]}`, cls: "ed-sheet-dlg--sm",
          body: h("div", { class: "ed-sheet-flist" }, ...boxes.map(([t, b]) => h("label", { class: "ed-sheet-check ed-sheet-fitem" }, b, h("span", { class: "ed-sheet-fval", text: t || "(blank)" })))),
          actions: [{ label: "Done", kind: "primary", onClick: (cc) => { f.hide = boxes.filter(([, b]) => !b.checked).map(([t]) => t); cc.close(); render(); } }] });
      };
      const draft = () => pivotClean({ id: P0 ? P0.id : undefined, name: P0 ? P0.name : undefined, src: { sheetId: srcSh.id, r0: blk.r0, c0: blk.c0, r1: blk.r1, c1: blk.c1 }, rows: st.rows, cols: st.cols, vals: st.vals, filters: st.filters, at: P0 ? P0.at : { r: 0, c: 0 } });
      let lastL = null;
      function render() {
        fieldsEl.textContent = "";
        for (let c = blk.c0; c <= Math.min(blk.c1, blk.c0 + 199); c++) fieldsEl.append(chip(c, null));
        for (const id of ["rows", "cols", "filters"]) { Z[id].list.textContent = ""; const list = id === "filters" ? st.filters.map((f) => f.c) : st[id]; list.forEach((c, i) => Z[id].list.append(chip(c, id, i))); Z[id].el.classList.toggle("has-items", list.length > 0); }
        Z.vals.list.textContent = "";
        st.vals.forEach((v, i) => Z.vals.list.append(chip(v.c, "vals", i)));
        Z.vals.el.classList.toggle("has-items", st.vals.length > 0);
        // live preview
        prev.textContent = "";
        const P = draft();
        if (!P || (!P.rows.length && !P.cols.length && !P.vals.length)) { info.textContent = "Drag a field into Rows and one into Values to start (or use a field's Add menu)."; lastL = null; ctl && (ctl.btns.ok.disabled = true); return; }
        const L = computePivot(book, P);
        lastL = L;
        if (L.err) { info.textContent = L.err; if (ctl) ctl.btns.ok.disabled = true; return; }
        if (ctl) ctl.btns.ok.disabled = false;
        info.textContent = `${plural(L.grid.length, "row")} × ${plural(L.width, "column")} from ${plural(L.records, "row")} of data.`;
        const tbl = h("table", { class: "ed-sheet-pvtable" });
        L.grid.slice(0, 9).forEach((row, i) => {
          const tr = h("tr", { class: i < L.head ? "is-head" : i === L.total ? "is-total" : "" });
          row.slice(0, 7).forEach((v, j) => tr.append(h(i < L.head ? "th" : "td", { class: typeof v === "number" ? "is-num" : "", text: v === null || v === undefined ? "" : isErr(v) ? v.code : fmtValue(v, L.fmts[i][j]) })));
          tbl.append(tr);
        });
        if (L.grid.length > 9) { const tr = h("tr", { class: "is-more" }); tr.append(h("td", { colspan: String(Math.min(7, L.width)), text: `… ${plural(L.grid.length - 9, "more row")}` })); tbl.append(tr); }
        prev.append(tbl);
      }
      srcIn.addEventListener("change", () => {
        const a = parseSrcRange(srcIn.value);
        if (a.err) { err.textContent = a.err; return; }
        err.textContent = "";
        const changedSheet = a.sh !== srcSh;
        srcSh = a.sh; blk = { r0: a.r0, c0: a.c0, r1: a.r1, c1: a.c1 };
        const inside = (c) => c >= blk.c0 && c <= blk.c1;
        if (changedSheet) { st.rows = []; st.cols = []; st.vals = []; st.filters = []; }
        else { st.rows = st.rows.filter(inside); st.cols = st.cols.filter(inside); st.vals = st.vals.filter((v) => inside(v.c)); st.filters = st.filters.filter((f) => inside(f.c)); }
        readFields(); render();
      });
      readFields();
      const placeRow = P0 ? null : h("fieldset", { class: "ed-sheet-pvplace" }, h("legend", { text: "Put it on" }),
        h("label", { class: "ed-sheet-check" }, placeNew, "A new sheet"),
        h("div", { class: "ed-sheet-row" }, h("label", { class: "ed-sheet-check" }, placeHere, "This sheet, at"), atIn));
      if (!P0) { const u = S.cur.used(); atIn.value = a1(0, Math.min(MAXC - 1, Math.max(blk.c1 + 2, u.cols + 1))); atIn.addEventListener("focus", () => { placeHere.checked = true; }); }
      let ctl = null;
      ctl = dialog({
        title: P0 ? "Edit pivot table" : "Pivot table", cls: "ed-sheet-dlg--pivot",
        body: h("div", { class: "ed-sheet-pv" },
          h("label", { class: "ed-sheet-field" }, h("span", { text: "Data (with its header row)" }), srcIn), err,
          h("div", { class: "ed-sheet-pvgrid" },
            h("section", { class: "ed-sheet-pvzone ed-sheet-pvzone--fields" }, h("h3", { text: "Fields" }), fieldsEl, h("p", { class: "ed-sheet-pvzone-hint", text: TOUCH ? "Tap Add to place a field." : "Drag a field into a box, or use Add." })),
            h("div", { class: "ed-sheet-pvzones" }, Z.filters.el, Z.cols.el, Z.rows.el, Z.vals.el)),
          h("div", { class: "ed-sheet-pvprevwrap" }, h("h3", { class: "ed-sheet-pvh", text: "Preview" }), info, prev), placeRow),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { id: "ok", label: P0 ? "Update" : "Create", kind: "primary", onClick: (c) => {
          const P = draft();
          if (!P || !lastL || lastL.err) return;
          if (P0) {
            const sh = hostSh;
            const before = { ...P0, src: { ...P0.src }, rows: P0.rows.slice(), cols: P0.cols.slice(), vals: P0.vals.map((v) => ({ ...v })), filters: P0.filters.map((f) => ({ ...f, hide: f.hide.slice() })), area: { ...P0.area } };
            Object.assign(P0, { src: P.src, rows: P.rows, cols: P.cols, vals: P.vals, filters: P.filters });
            c.close();
            if (!refreshPivot(sh, P0, "Edit pivot table")) { Object.assign(P0, before); return; }
            const e = hist.list[hist.i];
            const afterP = { src: { ...P0.src }, rows: P0.rows.slice(), cols: P0.cols.slice(), vals: P0.vals.map((v) => ({ ...v })), filters: P0.filters.map((f) => ({ ...f, hide: f.hide.slice() })) };
            if (e && e.label === "Edit pivot table") { const u = e.undo, re = e.redo; e.undo = () => { u(); Object.assign(P0, { src: before.src, rows: before.rows, cols: before.cols, vals: before.vals, filters: before.filters }); }; e.redo = () => { Object.assign(P0, afterP); re(); }; }
            afterChange();
            return;
          }
          let target = null;
          if (placeHere.checked) {
            const m = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(atIn.value);
            if (!m) { err.textContent = "Type the top-left cell for the pivot table, like J1."; atIn.focus(); return; }
            target = { sh: S.cur, r: +m[2] - 1, c: colIndex(m[1].toUpperCase()) };
            const R2 = { r0: target.r, c0: target.c, r1: target.r + lastL.grid.length - 1, c1: target.c + lastL.width - 1 };
            if (target.sh === srcSh && R2.r0 <= blk.r1 && R2.r1 >= blk.r0 && R2.c0 <= blk.c1 && R2.c1 >= blk.c0) { err.textContent = "The pivot table would cover its own data. Choose a cell beside it or a new sheet."; atIn.focus(); return; }
            let filled = 0;
            for (let r = R2.r0; r <= Math.min(R2.r1, R2.r0 + 5000); r++) for (let cc = R2.c0; cc <= R2.c1; cc++) if (target.sh.get(r, cc) !== null || target.sh.fx.has(key(r, cc))) filled++;
            if (filled && !c.confirmed) { err.textContent = `${plural(filled, "cell")} there already hold something and would be replaced. Press Create again to replace them.`; c.confirmed = true; return; }
          }
          c.close();
          createPivot(P, target);
        } }],
        focusFirst: false, focusBtn: "Cancel",
      });
      render();
    }
    /** Put a new pivot table on a new sheet (target null) or at a cell; one undo step. */
    function createPivot(P, target) {
      if (S.editing) commitEdit(0, 0);
      let sh;
      const prevSheet = S.cur;
      const used = new Set(book.sheets.flatMap((x) => (x.pivots || []).map((q) => q.name)));
      let n = 1; while (used.has(`PivotTable${n}`)) n++;
      P.name = `PivotTable${n}`;
      if (target) { sh = target.sh; P.at = { r: target.r, c: target.c }; }
      else {
        sh = new Sheet(book.uniqueName(`Pivot table ${n}`));
        P.at = { r: 0, c: 0 };
        book.sheets.splice(book.sheets.indexOf(S.cur) + 1, 0, sh);
        book.reindex();
        switchSheet(sh, true);
      }
      if ((sh.pivots || []).length >= PIVOT_LIMIT.pivots) { toast(`A sheet holds at most ${PIVOT_LIMIT.pivots} pivot tables.`, "warn"); return null; }
      P.area = { rows: 0, cols: 0 };
      sh.pivots = [...(sh.pivots || []), P];
      if (!refreshPivot(sh, P, "Insert pivot table")) { sh.pivots = sh.pivots.filter((x) => x !== P); return null; }
      // the new sheet and the pivot list go with the cells in the same undo step
      const e = hist.list[hist.i];
      const list = sh.pivots;
      if (e && e.label === "Insert pivot table") {
        const u = e.undo, re = e.redo;
        e.undo = () => { u(); sh.pivots = list.filter((x) => x !== P); if (!target) { book.sheets.splice(book.sheets.indexOf(sh), 1); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(prevSheet, true); } };
        e.redo = () => { if (!target) { book.sheets.splice(book.sheets.indexOf(prevSheet) + 1, 0, sh); book.reindex(); switchSheet(sh, true); } sh.pivots = list; re(); };
        e.sheetId = target ? sh.id : prevSheet.id;
      }
      // column widths that fit the labels
      if (!target) { const L = computePivot(book, P); if (!L.err) for (let j = 0; j < Math.min(L.width, 50); j++) { let w = 0; for (const row of L.grid.slice(0, 200)) { const v = row[j]; const t = v === null || v === undefined ? "" : isErr(v) ? v.code : typeof v === "number" ? fmtValue(v, "num") : String(v); w = Math.max(w, measure(t)); } sh.colW[j] = clamp(Math.ceil(w + 24), 60, 360); } }
      markDirty(sh, "all"); markDirty(null, "meta");
      S._wDirty = true;
      setSel(P.at.r, P.at.c);
      afterChange();
      renderTabs();
      toast(`Pivot table added${target ? "" : ` on ${sh.name}`}. ${TOUCH ? "Press and hold" : "Right-click"} it to edit or refresh; it refreshes itself when its sheet opens.`, "ok");
      return P;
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
        body: h("p", { class: "ed-sheet-dlg-text", text: "Formulas on other sheets that point at it will show #REF!. You can undo this." }),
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
      if (sh.pivots && sh.pivots.length) refreshPivotsOn(sh);
      if ((sh.filter || sh.hiddenR.size) && !sh.view) applyFilter(sh);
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
      ui.frame.empty(!has);
      if (document.activeElement !== ui.name) ui.name.value = S.name;
      ui.name.style.width = `${clamp(S.name.length + 1, 8, 28)}ch`;
      if (has) { const u = S.cur.used(); ui.meta.textContent = `${u.rows.toLocaleString("en-US")} × ${u.cols.toLocaleString("en-US")}${book.sheets.length > 1 ? ` · ${book.sheets.length} sheets` : ""}`; }
      else ui.meta.textContent = "";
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
        // one file, or a list of { name, data } for a step that takes several
        const inputs = (Array.isArray(bytes) ? bytes : [{ name, data: bytes }]).map((x) => ({ name: x.name, data: x.data.slice().buffer }));
        const hd = client.run(job, inputs, { module: mod.name });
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
      if (code === "E-LIMIT-DEPTH") return "It is nested far deeper than a real workbook, so it was not opened.";
      if (/^E-LIMIT-(PAGES|PIXELS|ENTRIES)/.test(code)) return "It holds more than this editor opens at once, so it was not opened.";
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
      if ((kind === "xlsx" || kind === "ods") && !zip) throw Object.assign(new Error(`${file.name} is named like a${kind === "xlsx" ? "n Excel" : "n OpenDocument"} workbook, but it is not one. If it holds comma-separated text, rename it to .csv.`), { code: "E-SHEET-NOT-ZIP" });
      if ((kind === "xlsx" || kind === "ods") && file.size > LIMIT.bookBytes) throw Object.assign(new Error(`${file.name} is ${fmtBytes(file.size)}. This editor opens workbooks up to ${fmtBytes(LIMIT.bookBytes)} in a browser tab; save it as CSV or split it first.`), { code: "E-SHEET-LIMIT" });
      if (kind !== "xlsx" && kind !== "ods" && file.size > LIMIT.csvBytes) throw Object.assign(new Error(`${file.name} is ${fmtBytes(file.size)}. This editor opens text files up to ${fmtBytes(LIMIT.csvBytes)} in a browser tab; split it first (the Split tool can).`), { code: "E-SHEET-LIMIT" });
      if (kind === "csv" || kind === "tsv") {
        L.setText(`Reading ${file.name}…`, 0);
        const raw = await file.arrayBuffer();
        const text = decodeText(raw);
        if (L.cancelled) throw new Cancelled();
        const delim = kind === "tsv" ? "\t" : sniffDelimiter(text);
        const res = await parseDelimited(text, delim, book.uniqueName(stem), (f) => { if (L.cancelled) throw new Cancelled(); L.progress(f); }, { used: totalCells() });
        for (const w of res.warnings) warnings.push(CSV_WARN[w]);
        return { sheets: [res.sheet], warnings, stem, shape: () => textShape(text, delim, raw, res.sheet) };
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
      const renames = new Map(); // the file's sheet name -> the name it gets here (when this workbook already has one so named)
      const byFile = new Map(); // the file's sheet name (lower case) -> its sheet here
      let fileNames = [];
      let odsPv = null;
      if (det.status === "fulfilled" && det.value.length) {
        fileNames = det.value.names || [];
        for (const d of det.value) {
          const sh = new Sheet(book.uniqueName(d.name));
          if (sh.name !== d.name) renames.set(d.name.toLowerCase(), sh.name);
          byFile.set(String(d.name).toLowerCase(), sh);
          sh._pv = d.pivots || [];
          sh.rows = d.rows;
          sh.colW = d.colW;
          sh.freeze = +d.freeze || 0; sh.freezeC = +d.freezeC || 0; sh.hiddenR = new Set(d.hiddenR || []); sh.hiddenC = new Set(d.hiddenC || []); sh.cf = (d.cf || []).map(cfClean).filter(Boolean).slice(0, CF_MAX); sh.dv = (d.dv || []).map(dvClean).filter(Boolean).slice(0, DV_MAX); sh.notes = notesFrom(d.notes); sh.charts = (d.charts || []).map(chartClean).filter(Boolean).slice(0, CHART_MAX); sh.outR = outlineFrom(d.outR, MAXR); sh.outC = outlineFrom(d.outC, MAXC);
          if (d.chartsSkipped) warnings.push(`${sh.name}: ${d.chartsSkipped} chart${d.chartsSkipped === 1 ? " was" : "s were"} left out (a kind this editor does not draw, or data on another sheet).`);
          for (const [r, c, s] of d.st) sh.st.set(key(r, c), s);
          if (d.rowSt) sh.rowSt = d.rowSt;
          if (d.colSt) sh.colSt = d.colSt;
          sh._fx = d.fx;
          if (d.merges && d.merges.length) sh.setMerges(d.merges);
          if (d.rowH && d.rowH.length) sh.rowBase = new Map(d.rowH);
          if (d.dropped) warnings.push(`${sh.name}: ${d.dropped.toLocaleString("en-US")} merged range${d.dropped === 1 ? " was" : "s were"} left unmerged (overlapping, out of range or too many).`);
          if (d.af) { applyReadFilter(sh, d.af); if (d.af.skipped) warnings.push(`${sh.name}: ${d.af.skipped} filter${d.af.skipped === 1 ? " was" : "s were"} left out (by date group, percent or colour). Its rows are shown.`); }
          sheets.push(sh);
        }
        if (eng.status === "rejected") warnings.push("The engine could not check this file, so some details may be missing.");
      } else if (eng.status === "fulfilled") {
        for (const d of eng.value) {
          const sh = new Sheet(book.uniqueName(d.name || stem));
          d.rows.forEach((row, r) => { row.forEach((v, c) => { if (v === null || v === undefined) return; let x = v; let fmt; if (typeof v === "string") { const p = parseInput(v, true); x = p.v; fmt = p.fmt; } if (x !== null) { sh.put(r, c, x); if (fmt) sh.st.set(key(r, c), style({ fmt })); } }); });
          sheets.push(sh);
        }
        if (kind === "ods") {
          if (odsF.ok && odsF.v) {
            fileNames = odsF.v.names || [];
            eng.value.forEach((d, j) => { if (d.name && sheets[j] && sheets[j].name !== d.name) renames.set(String(d.name).toLowerCase(), sheets[j].name); if (d.name && sheets[j]) byFile.set(String(d.name).toLowerCase(), sheets[j]); });
            odsPv = odsF.v.pivots || null;
            // by sheet name, or by position when the engine returned one unnamed sheet
            odsF.v.forEach((d, i) => {
              const sh = sheets.find((x, j) => eng.value[j] && eng.value[j].name === d.name) || (eng.value.length === 1 && i === 0 ? sheets[0] : null);
              if (!sh) return;
              if (d.name) byFile.set(String(d.name).toLowerCase(), sh);
              // the engine drops the empty rows above the data (and may drop empty columns): line its first value up with the file's
              let er = Infinity, ec = Infinity;
              sh.rows.forEach((row, r) => { if (row) row.forEach((v, c) => { if (v !== undefined && v !== null) { if (r < er) er = r; if (c < ec) ec = c; } }); });
              const or = Number.isFinite(er) && d.origin ? d.origin[0] - er : 0, oc = Number.isFinite(ec) && d.origin ? d.origin[1] - ec : 0;
              if ((or > 0 || oc > 0) && or >= 0 && oc >= 0 && or < MAXR && oc < MAXC) {
                const rows0 = sh.rows, st0 = sh.st;
                sh.rows = []; sh.st = new Map();
                rows0.forEach((row, r) => { if (row && r + or < MAXR) row.forEach((v, c) => { if (v !== undefined && v !== null && c + oc < MAXC) sh.put(r + or, c + oc, v); }); });
                for (const [k, s] of st0) if (keyR(k) + or < MAXR && keyC(k) + oc < MAXC) sh.st.set(key(keyR(k) + or, keyC(k) + oc), s);
              }
              if (d.fx.length) sh._fx = d.fx;
              for (const [r, c, st] of d.st) sh.st.set(key(r, c), st);
              if (d.rowSt) sh.rowSt = d.rowSt;
              if (d.colSt) sh.colSt = d.colSt;
              if (d.colW.length) sh.colW = d.colW;
              sh.freeze = +d.freeze || 0; sh.freezeC = +d.freezeC || 0; sh.hiddenR = new Set(d.hiddenR || []); sh.hiddenC = new Set(d.hiddenC || []); sh.cf = (d.cf || []).map(cfClean).filter(Boolean).slice(0, CF_MAX); sh.dv = (d.dv || []).map(dvClean).filter(Boolean).slice(0, DV_MAX); sh.notes = notesFrom(d.notes); sh.charts = (d.charts || []).map(chartClean).filter(Boolean).slice(0, CHART_MAX); sh.outR = outlineFrom(d.outR, MAXR); sh.outC = outlineFrom(d.outC, MAXC);
          if (d.chartsSkipped) warnings.push(`${sh.name}: ${d.chartsSkipped} chart${d.chartsSkipped === 1 ? " was" : "s were"} left out (a kind this editor does not draw, or data on another sheet).`);
              if (d.merges && d.merges.length) sh.setMerges(d.merges);
              if (d.rowH && d.rowH.length) sh.rowBase = new Map(d.rowH);
              if (d.dropped) warnings.push(`${sh.name}: ${d.dropped.toLocaleString("en-US")} merged range${d.dropped === 1 ? " was" : "s were"} left unmerged (overlapping, out of range or too many).`);
              if (d.dvSkipped) warnings.push(`${sh.name}: ${d.dvSkipped} validation rule${d.dvSkipped === 1 ? " was" : "s were"} left out (a kind this editor does not check).`);
            });
            if (eng.value.length === 1 && !eng.value[0].name && odsF.v[0] && odsF.v[0].name) sheets[0].name = book.uniqueName(odsF.v[0].name);
          } else warnings.push(odsF.ok ? "This .ods file is too large for its formulas and formatting to be read here, so their saved values were kept." : "The formulas and formatting in this .ods file could not be read, so their saved values were kept.");
        } else warnings.push("Formulas and formatting in this file could not be read, so its values were kept.");
      } else throw Object.assign(new Error(`${file.name} could not be read. ${friendlyEngine(eng.reason)}`), { code: "E-SHEET-READ" });
      if (!sheets.length) sheets = [new Sheet(book.uniqueName(stem))];
      // formulas and names that point at a sheet renamed on the way in follow it
      if (renames.size) {
        for (const sh of sheets) if (sh._fx) sh._fx = sh._fx.map((e) => { const x = e.slice(); x[2] = renameRefs(x[2], renames); return x; });
        fileNames = fileNames.map(([n, r]) => [n, renameRefs("=" + r, renames).slice(1)]);
      }
      // pivot tables: their data's sheet by the file's name for it
      const fileSheet = (n) => byFile.get(String(n || "").toLowerCase()) || null;
      let pvSkipped = 0;
      const keepPv = (host, o) => {
        const P = pivotClean(o);
        if (P && (P.rows.length || P.cols.length || P.vals.length) && host.pivots.length < PIVOT_LIMIT.pivots) host.pivots.push(P); else pvSkipped++;
      };
      for (const sh of sheets) {
        for (const p of sh._pv || []) { const src = fileSheet(p.srcSheet); if (src) keepPv(sh, { ...p, src: { ...p.src, sheetId: src.id } }); else pvSkipped++; }
        delete sh._pv;
      }
      if (odsPv) for (const p of odsPv) {
        const host = fileSheet(p.tgtSheet), src = fileSheet(p.srcSheet);
        if (!host || !src) { pvSkipped++; continue; }
        const names = pivotFieldNames(src, p.src).map((t) => t.toLowerCase());
        const col = (n) => { const i = names.indexOf(String(n).toLowerCase()); return i < 0 ? null : p.src.c0 + i; };
        const o = { name: p.name, src: { ...p.src, sheetId: src.id }, at: p.at, rows: [], cols: [], vals: [], filters: [] };
        for (const f of p.fields) {
          if (f.layout) continue;
          const c = col(f.name);
          if (c === null) continue;
          if (f.or === "row") o.rows.push(c); else if (f.or === "column") o.cols.push(c);
          else if (f.or === "data") o.vals.push({ c, fn: f.fn === "countnums" ? "count" : f.fn });
          else if (f.or === "page") o.filters.push({ c, hide: f.hide });
        }
        keepPv(host, o);
      }
      if (pvSkipped) warnings.push(`${pvSkipped} pivot table${pvSkipped === 1 ? " was" : "s were"} read as plain values (its data is in another file, or it uses something this editor does not have).`);
      return { sheets, warnings, stem, names: fileNames };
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
        if (keys.length) sh.freeze = 1;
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
      const addedNames = [];
      let shape = null;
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
          shape = res.shape || null;
          for (const nr of res.names || []) addedNames.push(nr);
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
      // names from the files join the workbook's; one this workbook already has keeps its meaning here
      const namesBefore = book.nameList();
      const clash = [];
      for (const [n, r] of addedNames) { if (book.names.has(n.toUpperCase())) { if (book.names.get(n.toUpperCase()).ref !== r) clash.push(n); continue; } if (book.names.size < NAMES_MAX) book.setName(n, r); }
      if (clash.length) notes.push(`The name${clash.length === 1 ? "" : "s"} ${clash.slice(0, 4).join(", ")}${clash.length > 4 ? " and more" : ""} already mean${clash.length === 1 ? "s" : ""} something in this workbook, so the file's meaning was not used.`);
      const namesAfter = book.nameList();
      const install = () => {
        for (const sh of added) {
          book.sheets.push(sh);
          if (sh._fx) { for (const [r, c, src, sp] of sh._fx) { const F = book.setFormula(sh, r, c, src); F.keep = true; ownSpill(book, F, sp); } }
        }
        book.reindex();
        book.recalc(null);
        for (const sh of added) { noteFit(sh); if (sh.hasFit || sh.rowBase.size) refitAll(sh); }
        for (const sh of added) markDirty(sh, "all");
        markDirty(null, "meta");
      };
      install();
      for (const sh of added) delete sh._fx;
      for (const sh of added) if (sh.pivots.length) adoptPivots(sh);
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
          undo: () => { for (const sh of added) book.sheets.splice(book.sheets.indexOf(sh), 1); book.setNames(namesBefore); book.reindex(); book.recalc(null); markDirty(null, "allsheets"); switchSheet(prev); },
          redo: () => { for (const sh of added) book.sheets.push(sh); book.setNames(namesAfter); book.reindex(); book.recalc(null); for (const sh of added) markDirty(sh, "all"); switchSheet(added[0]); } });
        switchSheet(added[0]);
        toast(`Added ${plural(added.length, "sheet")}: ${added.map((s) => s.name).join(", ")}.`, "ok");
      }
      afterChange();
      if (fresh && files.length === 1) {
        const w = window.OXI_NATIVE && shape ? shape() : null;
        ui.frame.pristine(files[0], notes.length || (w && !w.same) ? `${files[0].name} has parts this editor would write differently, so this is saved as a new file.` : "", w && w.how);
      } else if (fresh) ui.frame.pristine();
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
      ui.frame.pristine();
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
      ui.frame.pristine();
    }
    function clearAll() {
      if (S.editing) cancelEdit();
      closeFind();
      book = new Book();
      S.cur = null;
      S.clip = null;
      S.name = "spreadsheet";
      hist.list = []; hist.i = -1; hist.cells = 0;
      S.views.clear();
      dirty.sheets.clear(); dirty.meta = false;
      ui.tabs.textContent = "";
      ui.stat.textContent = "";
      refreshTop();
    }

    /* ------------------------------------------------ export */
    const EXPORTS = [
      { id: "xlsx", label: "Excel workbook", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", note: "Formulas, formatting, pivot tables and charts." },
      { id: "ods", label: "OpenDocument", ext: "ods", mime: "application/vnd.oasis.opendocument.spreadsheet", note: "Formulas, formatting and pivot tables. Charts are kept only in the Excel workbook." },
      { id: "csv", label: "CSV", ext: "csv", mime: "text/csv;charset=utf-8", note: "This sheet only, as values: CSV has no formulas, formatting or other sheets." },
      { id: "tsv", label: "TSV", ext: "tsv", mime: "text/tab-separated-values;charset=utf-8", note: "This sheet only, as values, separated by tabs." },
      { id: "json", label: "JSON", ext: "json", mime: "application/json", note: "Values only. One sheet becomes an array; several, an object keyed by sheet name." },
      { id: "pdf", label: "PDF", ext: "pdf", mime: "application/pdf", note: `Values and formatting as shown, without hidden rows (up to ${LIMIT.pdfRows.toLocaleString("en-US")} rows a sheet).` },
    ];
    /** Why saving as this file type would lose something of the workbook ("" when it keeps everything). */
    function fileLoss(ext) {
      if (ext === "xlsx") return "";
      const has = (f) => book.sheets.some(f);
      const F = EXPORTS.find((x) => x.id === ext);
      if (!F || ext === "pdf" || ext === "json") return `This editor does not save workbooks as .${ext}, so this is saved as a new file.`;
      const lost = ext === "ods" ? (has((s) => s.charts.length) ? "charts" : "")
        : book.sheets.length > 1 ? "more than one sheet" : has((s) => s.fx.size) ? "formulas" : has((s) => s.charts.length) ? "charts"
          : has((s) => s.st.size || s.rowSt.size || s.colSt.size || s.merges.length || s.merges.size) ? "formatting" : has((s) => s.notes.size) ? "notes" : "";
      return lost ? `${F.label} does not keep ${lost}, so this is saved as a new file.` : "";
    }
    /** How a CSV file was written (separator, byte order mark), so saving it again keeps that (desktop app). */
    function textShape(text, delim, bytes, sh) {
      const u = new Uint8Array(bytes);
      const how = { delim, bom: u[0] === 0xef && u[1] === 0xbb && u[2] === 0xbf };
      const flat = (s) => s.replace(/\r\n?/g, "\n").replace(/["\ufeff]/g, "").replace(new RegExp(`\\${delim}+$`, "gm"), "").trimEnd();
      let utf = true;
      try { new TextDecoder("utf-8", { fatal: true }).decode(u); } catch { utf = false; }
      return { how, same: utf && flat(toDelimited(sh, { delim, guard: false })) === flat(text) };
    }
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
        const po = { ...pdfPrefs(), ...o.pdf };
        const sheets = po.what === "all" ? book.sheets.filter((x) => x.used().rows || x.charts.length) : [sh];
        if (!sheets.length) sheets.push(sh);
        const sel = selRange();
        const range = po.what === "sel" ? { r0: sel.r0, c0: sel.c0, r1: sel.r1, c1: sel.c1 } : null;
        // One page a sheet is the engine's own print layout, the one the converter uses: it sizes rows and
        // columns together, which a web page cannot. Charts are drawn here, so they follow on pages of their own.
        if (po.fit === "page" && !range) {
          prog(null, "Making the PDF with the engine…");
          const data = new Uint8Array(await (await writeXlsx(book, prog)).arrayBuffer());
          const onOff = (v) => (v ? "on" : "off");
          const out = await engine.run({ format: "pdf", convert_opts: {
            scaling: "fit-page", paper: po.paper, orientation: po.land ? "landscape" : "portrait", margins: po.margin,
            sheets: sheets.map((x) => book.sheets.indexOf(x) + 1).join(","), gridlines: onOff(po.gridlines), headings: onOff(po.headings), repeat_header: onOff(po.head), page_numbers: po.numbers !== false,
          } }, `${stemOf(S.name)}.xlsx`, data, ["sheet.convert.xlsx-doc", "office.encode.pdf"]);
          let data2 = out.data;
          const images = po.charts !== false ? await chartImages(sheets, prog) : new Map();
          if (images.size) {
            prog(null, "Adding the charts…");
            const only = sheetHtml(book, [...images.keys()], S.name, { ...po, images, chartsOnly: true, numbers: false });
            const charts = await engine.run({ format: "pdf" }, "charts.html", new TextEncoder().encode(only), ["office.encode.pdf"]);
            const both = await engine.run({ pipeline: { steps: [{ tool: "pdf.merge" }] } }, "", [{ name: "sheets.pdf", data: new Uint8Array(data2) }, { name: "charts.pdf", data: new Uint8Array(charts.data) }], ["pdf.merge"]);
            data2 = both.data;
          }
          const bars = sheets.some((x) => x.cf.some((r) => r.t === "bar"));
          return { blob: new Blob([data2], { type: "application/pdf" }), note: bars ? "Data bars are not printed." : "" };
        }
        const images = po.charts !== false && !range ? await chartImages(sheets, prog) : new Map();
        prog(null, "Making the PDF with the engine…");
        const html = sheetHtml(book, sheets, S.name, { ...po, range, images, look: (x, r, c) => cfAt(x, r, c) });
        const out = await engine.run({ format: "pdf" }, `${stemOf(S.name)}.html`, new TextEncoder().encode(html), ["office.encode.pdf"]);
        const cut = sheets.some((x) => printRows(x, 0, x.used().rows - 1).length >= LIMIT.pdfRows && x.used().rows > LIMIT.pdfRows);
        return { blob: new Blob([out.data], { type: "application/pdf" }), html, note: cut ? `Only the first ${LIMIT.pdfRows.toLocaleString("en-US")} rows of a sheet are in the PDF.` : "" };
      }
      throw new Error("Unknown format");
    }
    /** Each sheet's charts as pictures, for the sheets that have any. */
    async function chartImages(sheets, prog) {
      const images = new Map();
      if (sheets.some((x) => x.charts.length)) prog(null, "Drawing the charts…");
      for (const x of sheets) {
        const list = [];
        for (const ch of x.charts.slice(0, 20)) { try { const b = await chartPng(x, ch); if (b) list.push({ src: await blobUrl(b), w: ch.w, h: ch.h, alt: ch.title || "Chart" }); } catch { /* a chart that will not draw is left out */ } }
        if (list.length) images.set(x, list);
      }
      return images;
    }
    function download(blob, name, mime) {
      if (typeof ctx.download === "function") return ctx.download(blob, name, mime);
      const a = h("a", { href: URL.createObjectURL(blob), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return undefined;
    }
    const blobUrl = (b) => new Promise((ok, bad) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result)); fr.onerror = () => bad(fr.error); fr.readAsDataURL(b); });
    /** PDF page settings, kept between exports. Letter where it is the usual paper. */
    function pdfPrefs() {
      let o = {};
      try { o = JSON.parse(localStorage.getItem("oxi-sheet-pdf") || "{}") || {}; } catch { o = {}; }
      const lang = (navigator.language || "").toLowerCase();
      const letter = /^en-(us|ca)|^es-(mx|us)|^fr-ca/.test(lang);
      return {
        what: ["sheet", "sel", "all"].includes(o.what) && o.what !== "sel" ? o.what : "sheet",
        paper: Object.hasOwn(PAPER, o.paper) ? o.paper : letter ? "letter" : "a4",
        land: o.land === true, margin: Object.hasOwn(MARGINS, o.margin) ? o.margin : "normal",
        fit: o.fit === "page" || o.fit === "percent" ? o.fit : o.fit !== false, scale: Math.max(10, Math.min(400, Number(o.scale) || 100)), headings: o.headings === true, head: o.head !== false, numbers: o.numbers !== false, charts: o.charts !== false, gridlines: o.gridlines !== false,
      };
    }
    function openExport(want) {
      if (!S.cur) return;
      if (S.editing) commitEdit(0, 0);
      let fmt = (() => { try { return localStorage.getItem("oxi-sheet-export") || "xlsx"; } catch { return "xlsx"; } })();
      if (want) fmt = want;
      if (!EXPORTS.some((x) => x.id === fmt)) fmt = "xlsx";
      const nameIn = h("input", { class: "ed-sheet-input", type: "text", value: stemOf(S.name), "aria-label": "File name", spellcheck: "false" });
      const ext = h("span", { class: "ed-sheet-ext" });
      const radios = h("div", { class: "ed-sheet-fmts", role: "radiogroup", "aria-label": "Format" });
      const note = h("p", { class: "ed-sheet-dlg-text ed-sheet-fmtnote" });
      const optsBox = h("div", { class: "ed-sheet-form" });
      const status = h("p", { class: "ed-sheet-dlg-text", role: "status", hidden: true });
      const bar = h("span", { class: "ed-sheet-loading-bar", hidden: true }, h("i"));
      const o = { guard: true, bom: true, shown: false, header: true, allSheets: true, delim: ",", visibleOnly: true, pdf: pdfPrefs() };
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
          optsBox.append(chk("Protect against formula injection", "guard", "Adds a leading ' to text that starts with = + - or @, so a spreadsheet cannot run it as a formula."));
          if (fmt === "csv") optsBox.append(chk("Add a byte-order mark", "bom", "Excel needs it to read accents and other non-English letters correctly."));
          optsBox.append(chk("Numbers as shown", "shown", "1,234.50 and $5.00 instead of 1234.5 and 5."));
          if (sh.view) optsBox.append(chk("Only the rows the filter shows", "visibleOnly"));
          if (book.sheets.length > 1) optsBox.append(h("p", { class: "ed-sheet-dlg-text", text: `Exports ${sh.name}. Switch sheets to export another.` }));
        } else if (fmt === "json") {
          optsBox.append(chk("Row 1 is the header", "header", "Each row becomes an object keyed by the header. Off: each row is an array."));
          if (book.sheets.length > 1) optsBox.append(chk("All sheets", "allSheets", `Off: only ${sh.name}.`));
        } else if (fmt === "pdf") {
          const pp = o.pdf;
          const save = () => { try { const { what, ...rest } = pp; localStorage.setItem("oxi-sheet-pdf", JSON.stringify({ ...rest, what: what === "sel" ? "sheet" : what })); } catch { /* ignore */ } };
          const sel = (label, k, list, conv) => {
            const s2 = h("select", { class: "ed-sheet-input", "aria-label": label }, list.map(([v, t]) => h("option", { value: v, text: t })));
            s2.value = String(pp[k]);
            s2.addEventListener("change", () => { pp[k] = conv ? conv(s2.value) : s2.value; save(); });
            return h("label", { class: "ed-sheet-field" }, h("span", { text: label }), s2);
          };
          const tick = (label, k, help) => { const c = h("input", { type: "checkbox", checked: pp[k] }); c.addEventListener("change", () => { pp[k] = c.checked; save(); }); return h("label", { class: "ed-sheet-check ed-sheet-check--top" }, c, h("span", {}, label, help ? h("small", { text: help }) : null)); };
          const s = selRange(), many = s.r1 > s.r0 || s.c1 > s.c0;
          const what = [["sheet", `This sheet (${sh.name})`]];
          if (many) what.push(["sel", `Selected cells (${a1(s.r0, s.c0)}:${a1(s.r1, s.c1)})`]);
          if (book.sheets.length > 1) what.push(["all", `All ${book.sheets.length} sheets`]);
          if (!what.some(([v]) => v === pp.what)) pp.what = "sheet";
          const head = sh.freeze > 0 ? `Repeat the ${sh.freeze === 1 ? "frozen row" : `${sh.freeze} frozen rows`} on every page` : "Repeat row 1 on every page";
          const pctIn = h("input", { class: "ed-sheet-input", type: "number", min: "10", max: "400", value: String(pp.scale), "aria-label": "Percent" });
          pctIn.addEventListener("input", () => { pp.scale = Math.max(10, Math.min(400, Number(pctIn.value) || 100)); save(); });
          const percent = h("label", { class: "ed-sheet-field", hidden: pp.fit !== "percent" }, h("span", { text: "Percent" }), pctIn);
          optsBox.addEventListener("change", () => { percent.hidden = pp.fit !== "percent"; });
          optsBox.append(...[h("div", { class: "ed-sheet-pdfgrid" },
            what.length > 1 ? sel("Print", "what", what) : null,
            sel("Paper", "paper", [["a4", "A4"], ["letter", "Letter"], ["legal", "Legal"], ["a3", "A3"]]),
            sel("Orientation", "land", [["false", "Portrait"], ["true", "Landscape"]], (v) => v === "true"),
            sel("Margins", "margin", [["normal", "Normal"], ["narrow", "Narrow"], ["wide", "Wide"], ["none", "None"]]),
            // the same scaling choices, in the same words, as the converter's
            sel("Scaling", "fit", [["true", "All columns on one page"], ["page", "Each sheet on one page"], ["false", "Actual size"], ["percent", "Custom percent"]], (v) => (v === "true" ? true : v === "false" ? false : v)),
            percent),
            tick(head, "head"),
            tick("Page numbers and the file name", "numbers"),
            tick("Row and column headings", "headings"),
            tick("Gridlines", "gridlines"),
            book.sheets.some((x) => x.charts.length) ? tick("Charts", "charts", "Printed after the table, not with a selection.") : null].filter(Boolean));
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
                if ((await download(res.blob, name, x.mime)) === false) { status.textContent = "Not saved."; c.btns.go.disabled = false; c.btns.go.textContent = "Export"; return; }
                if (/^(xlsx|ods|pdf|json)$/.test(fmt) || book.sheets.length === 1) ui.frame.exported(); // CSV and TSV hold one sheet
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
    let saveChain = Promise.resolve();
    function markRow(sh, r) { let d = dirty.sheets.get(sh.id); if (!d) dirty.sheets.set(sh.id, (d = { rows: new Set(), all: false })); d.rows.add(Math.floor(r / CHUNK)); }
    function markDirty(sh, what) {
      S.cfSeq++;
      if (what === "allsheets") { for (const s of book.sheets) markDirty(s, "all"); dirty.meta = true; }
      else if (sh) { let d = dirty.sheets.get(sh.id); if (!d) dirty.sheets.set(sh.id, (d = { rows: new Set(), all: false })); if (what === "all") d.all = true; d.meta = true; dirty.meta = true; }
      else dirty.meta = true;
      ui.frame.touch();
    }
    /** Save what changed. One save after another: each takes its document's storage now, in case another document opens. */
    function saveSession() {
      const kv = docs.kv;
      dirty.meta = true;
      saveChain = saveChain.catch(() => {}).then(() => writeSession(kv));
      return saveChain;
    }
    async function writeSession(kv) {
      if (!book.sheets.length) return;
      const todo = new Map(dirty.sheets);
      const doMeta = dirty.meta;
      dirty.sheets.clear(); dirty.meta = false;
      try { await writeChanges(kv, todo, doMeta); }
      catch (e) { // not stored: these changes are still waiting
        for (const [id, d] of todo) { const now = dirty.sheets.get(id); if (now) { now.all = now.all || d.all; for (const r of d.rows) now.rows.add(r); } else dirty.sheets.set(id, d); }
        dirty.meta = true;
        throw e;
      }
    }
    async function writeChanges(kv, todo, doMeta) {
      // whole-row and whole-column looks: [index, [look fields]] pairs
      const looksOut = (m) => [...m].slice(0, ROWCOL.rows).map(([i, s]) => [i, [s.b, s.i, s.u, s.sk, s.wr, s.al, s.va, s.fmt, s.fg, s.bg, s.sz, s.bd, s.bk, s.gd]]);
      const meta = {
        v: 2, t: Date.now(), name: S.name, active: S.cur ? S.cur.id : null, sel: [S.ar, S.ac, S.er, S.ec], names: book.nameList().slice(0, NAMES_MAX),
        sheets: book.sheets.map((s) => ({ id: s.id, name: s.name, freeze: +s.freeze || 0, fc: +s.freezeC || 0, hr: [...s.hiddenR].slice(0, ROWCOL.rows), hc: [...s.hiddenC].slice(0, 2000), or: [...s.outR].slice(0, ROWCOL.rows), oc: [...s.outC].slice(0, 2000), cf: s.cf.map(cfClean).filter(Boolean), dv: s.dv.map(dvClean).filter(Boolean), notes: [...s.notes].slice(0, NOTE_MAX), charts: s.charts.map(chartClean).filter(Boolean), pv: s.pivots.map((P) => { const Q = pivotClean(P); if (Q && P.auto === false) Q.auto = 0; return Q; }).filter(Boolean), colW: s.colW.slice(0, 2000),
          merges: s.merges.map((g) => [g.r0, g.c0, g.r1, g.c1]), rowLooks: looksOut(s.rowSt), colLooks: looksOut(s.colSt), rowBase: [...s.rowBase].slice(0, 20000), filter: s.filter ? [...s.filter.cols].map(([c, set]) => [c, [...set]]) : null, fconds: s.filter && s.filter.conds ? [...s.filter.conds] : null, chunks: Math.ceil(s.rows.length / CHUNK) })),
      };
      const live = new Set(book.sheets.map((s) => s.id));
      let pairs = [], rows = 0; // a small change is stored in one go, which still works while the tab closes
      for (const [id, d] of todo) {
        const sh = book.sheetById(id);
        if (!sh) continue;
        const n = Math.ceil(sh.rows.length / CHUNK);
        const chunks = d.all ? [...Array(n).keys()] : [...d.rows].filter((i) => i < n);
        // a few chunks per transaction, with a breath between, so typing stays smooth while a big sheet saves
        for (const k of chunks) {
          if (rows === 4) { await kv.write(pairs); pairs = []; rows = 0; await tick(0); }
          pairs.push([`rows:${id}:${k}`, sh.rows.slice(k * CHUNK, (k + 1) * CHUNK)]);
          rows++;
        }
        const fx = [];
        for (const F of sh.fx.values()) fx.push([F.r, F.c, F.src, F.keep ? 1 : 0, F.spill ? [F.spill.rows, F.spill.cols] : 0]);
        // styles: a table of the distinct looks, then (row, column, index) triples in one flat typed array
        const table = [], at = new Map(), flat = new Int32Array(sh.st.size * 3);
        let w = 0;
        for (const [k, s] of sh.st) {
          let ix = at.get(s);
          if (ix === undefined) { ix = table.length; at.set(s, ix); table.push(s === PLAIN ? 0 : [s.b, s.i, s.u, s.sk, s.wr, s.al, s.va, s.fmt, s.fg, s.bg, s.sz, s.bd, s.bk, s.gd]); }
          flat[w++] = keyR(k); flat[w++] = keyC(k); flat[w++] = ix;
        }
        pairs.push([`fx:${id}`, fx], [`st2:${id}`, { table, flat }]);
      }
      if (doMeta || todo.size) {
        await kv.write([...pairs, ["meta", meta]]);
        const keys = await kv.keys();
        const stale = keys.filter((k) => { const m = /^(rows|fx|st|st2):([^:]+)(?::(\d+))?$/.exec(k); if (!m) return false; if (!live.has(m[2])) return true; if (m[1] === "rows") { const s = meta.sheets.find((x) => x.id === m[2]); return +m[3] >= s.chunks; } return false; });
        if (stale.length) await kv.del(stale);
      }
    }
    async function restoreSession() {
      const kv = docs.kv;
      const meta = await kv.get("meta");
      if (!meta || (meta.v !== 1 && meta.v !== 2) || !Array.isArray(meta.sheets) || !meta.sheets.length) return false;
      const b = new Book();
      const revive = (v) => (v && typeof v === "object" && typeof v.code === "string" ? errOf(v.code) || v.code : v);
      for (const m of meta.sheets) {
        const sh = new Sheet(String(m.name));
        sh.id = m.id;
        sh.freeze = m.freeze === true ? 1 : clamp(Math.trunc(+m.freeze) || 0, 0, 1000); sh.freezeC = clamp(Math.trunc(+m.fc) || 0, 0, 200);
        const ints = (a, max) => (Array.isArray(a) ? a.filter((x) => Number.isInteger(x) && x >= 0 && x < max) : []);
        sh.hiddenR = new Set(ints(m.hr, MAXR)); sh.hiddenC = new Set(ints(m.hc, MAXC));
        sh.outR = outlineFrom(m.or, MAXR); sh.outC = outlineFrom(m.oc, MAXC);
        sh.cf = (Array.isArray(m.cf) ? m.cf : []).map(cfClean).filter(Boolean).slice(0, CF_MAX);
        sh.dv = (Array.isArray(m.dv) ? m.dv : []).map(dvClean).filter(Boolean).slice(0, DV_MAX);
        sh.notes = notesFrom(m.notes, true);
        sh.charts = (Array.isArray(m.charts) ? m.charts : []).map(chartClean).filter(Boolean).slice(0, CHART_MAX);
        sh.pivots = (Array.isArray(m.pv) ? m.pv : []).slice(0, PIVOT_LIMIT.pivots).map((x) => { const P = pivotClean(x); if (P && x.auto === 0) P.auto = false; return P; }).filter(Boolean);
        sh.colW = Array.isArray(m.colW) ? m.colW : [];
        for (let k = 0; k < (m.chunks || 0); k++) {
          const part = await kv.get(`rows:${m.id}:${k}`);
          if (!Array.isArray(part)) continue;
          part.forEach((row, i) => { if (row) { for (let c = 0; c < row.length; c++) { const v = row[c]; if (v && typeof v === "object") row[c] = revive(v); } sh.rows[k * CHUNK + i] = row; } });
        }
        b.sheets.push(sh);
        const st2 = await kv.get(`st2:${m.id}`);
        if (st2 && Array.isArray(st2.table) && st2.flat) {
          const looks = st2.table.map((a) => (Array.isArray(a) ? style({ b: a[0], i: a[1], u: a[2], sk: a[3], wr: a[4], al: a[5], va: a[6], fmt: a[7], fg: a[8], bg: a[9], sz: a[10], bd: a[11], bk: a[12], gd: a[13] }) : a === 0 ? PLAIN : null));
          const f = st2.flat;
          for (let i = 0; i + 2 < f.length; i += 3) { const s = looks[f[i + 2]]; if (s) sh.st.set(key(f[i], f[i + 1]), s); }
        } else for (const [r, c, s0, al, fmt] of (await kv.get(`st:${m.id}`)) || []) { const s = style({ b: s0, al, fmt }); if (s) sh.st.set(key(r, c), s); }
        // whole-row and whole-column looks (sessions saved before them have none)
        const looksIn = (arr, max, into) => { if (Array.isArray(arr)) for (const e of arr.slice(0, ROWCOL.rows)) { if (!Array.isArray(e) || !Array.isArray(e[1]) || !(e[0] >= 0 && e[0] < max)) continue; const a = e[1]; const st = style({ b: a[0], i: a[1], u: a[2], sk: a[3], wr: a[4], al: a[5], va: a[6], fmt: a[7], fg: a[8], bg: a[9], sz: a[10], bd: a[11], bk: a[12], gd: a[13] }); if (st) into.set(e[0] | 0, st); } };
        looksIn(m.rowLooks, MAXR, sh.rowSt); looksIn(m.colLooks, MAXC, sh.colSt);
        if (Array.isArray(m.merges)) sh.setMerges(cleanMerges(m.merges.filter((g) => Array.isArray(g) && g.length === 4).map((g) => ({ r0: +g[0], c0: +g[1], r1: +g[2], c1: +g[3] }))).list);
        if (Array.isArray(m.rowBase)) for (const e of m.rowBase) if (Array.isArray(e) && e[0] >= 0 && e[0] < MAXR && e[1] > 0 && e[1] < 5000) sh.rowBase.set(e[0] | 0, +e[1]);
        sh._fx = (await kv.get(`fx:${m.id}`)) || [];
        if (m.filter) sh.filter = { cols: new Map(m.filter.map(([c, arr]) => [c, new Set(arr)])), conds: new Map((Array.isArray(m.fconds) ? m.fconds : []).filter((x) => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && x[0] < MAXC).map(([c, x]) => [c, fcondClean(x)]).filter((x) => x[1]).slice(0, 200)) };
      }
      if (Array.isArray(meta.names)) for (const e of meta.names.slice(0, NAMES_MAX)) if (Array.isArray(e) && validName(e[0]) && typeof e[1] === "string" && e[1].length < 4000) b.setName(e[0], e[1]);
      for (const sh of b.sheets) { for (const [r, c, src, keep, sp] of sh._fx) { const F = b.setFormula(sh, r, c, src); if (keep) F.keep = true; ownSpill(b, F, sp); } delete sh._fx; }
      b.reindex();
      b.recalc(null);
      book = b;
      for (const sh of book.sheets) { noteFit(sh); if (sh.hasFit || sh.rowBase.size) refitAll(sh); }
      S.name = String(meta.name || "spreadsheet");
      const act = book.sheetById(meta.active) || book.sheets[0];
      for (const sh of book.sheets) if (sh.filter) applyFilter(sh);
      switchSheet(act, true);
      if (Array.isArray(meta.sel)) setSel(meta.sel[0] || 0, meta.sel[1] || 0, meta.sel[2] || 0, meta.sel[3] || 0);
      afterChange();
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
      syncFz();
      const x = colR(hh.c, v.sl);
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
      if (drag.mode === "cells") setSel(S.ar, S.ac, hh.kind === "colhead" ? dispToRow(rowAtY(ui.scroll.scrollTop)) : hh.r, hh.c, { scroll: false });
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
      syncFz();
      if (y > H - 4) dy = Math.min(60, (y - H + 4) / 2 + 6); else if (y < HH + ZH && drag.mode !== "cols") dy = -Math.min(60, (HH + ZH - y) / 2 + 6);
      if (x > W - 4) dx = Math.min(60, (x - W + 4) / 2 + 6); else if (x < RW + ZW && drag.mode !== "rows") dx = -Math.min(60, (RW + ZW - x) / 2 + 6);
      if (dx || dy) {
        ui.scroll.scrollTop += dy; ui.scroll.scrollLeft += dx;
        dragMove({ clientX: clamp(lastPt.clientX, r.left + RW + 1, r.left + W - 2), clientY: clamp(lastPt.clientY, r.top + HH + 1, r.top + H - 2) });
        autoT = requestAnimationFrame(autoScroll);
      }
    }
    listen(ui.scroll, "mousedown", (e) => { if (inBody(e)) e.preventDefault(); });
    listen(ui.scroll, "pointerdown", () => { if (S.chartSel) { S.chartSel = null; redraw(); } }, { capture: true });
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
        if (hh.outline) { toggleGroup(hh.outline.axis, hh.outline.g); return; }
        if (hh.kind === "colhead") {
          if (hh.unhide) { cmd.unhideAt(hh.unhide); return; }
          if (hh.edge >= 0) { drag = { mode: "resize", c: hh.edge, x0: e.clientX, w0: colW(hh.edge), before: S.cur.colW[hh.edge] }; }
          else { const c0 = e.shiftKey ? S.ac : hh.c; setSel(0, c0, MAXR - 1, hh.c, { scroll: false }); drag = { mode: "cols", c0 }; }
        } else if (hh.kind === "rowhead") {
          if (hh.unhide) { cmd.unhideAt(hh.unhide); return; }
          const r0 = e.shiftKey ? S.ar : hh.r; setSel(r0, 0, hh.r, MAXC - 1, { scroll: false }); drag = { mode: "rows", r0 };
        } else if (onFillHandle(hh.x, hh.y)) { drag = { mode: "fill" }; S.fillDrag = { target: selRange() }; }
        else if (onDvBtn(hh)) { openDvList(); return; }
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
      const nh = hh.kind === "cell" && S.cur.notes.size && S.cur.notes.has(key(hh.r, hh.c)) ? { r: hh.r, c: hh.c } : null;
      if (nh ? !S.noteHover || S.noteHover.r !== nh.r || S.noteHover.c !== nh.c : S.noteHover) { S.noteHover = nh; placeNotePop(); }
      ui.scroll.style.cursor = hh.unhide || hh.outline ? "pointer" : hh.kind === "colhead" && hh.edge >= 0 ? "col-resize" : onFillHandle(hh.x, hh.y) ? "crosshair" : onFilterBtn(hh) || onDvBtn(hh) ? "pointer" : hh.kind === "cell" ? "cell" : "default";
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
        if (t && (t.r0 !== s.r0 || t.r1 !== s.r1 || t.c0 !== s.c0 || t.c1 !== s.c1)) { fillInto(s, t, "Fill", { series: true }); setSel(t.r0, t.c0, t.r1, t.c1, { scroll: false }); }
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
    listen(ui.scroll, "pointerleave", () => { if (S.noteHover) { S.noteHover = null; placeNotePop(); } });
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
      if (hh.outline) { toggleGroup(hh.outline.axis, hh.outline.g); lastTap = null; return; }
      if (hh.unhide) { cmd.unhideAt(hh.unhide); lastTap = null; return; }
      if (hh.kind === "colhead") { setSel(0, hh.c, MAXR - 1, hh.c, { scroll: false }); lastTap = null; return; }
      if (hh.kind === "rowhead") { setSel(hh.r, 0, hh.r, MAXC - 1, { scroll: false }); lastTap = null; return; }
      if (onFilterBtn(hh)) { setSel(0, hh.c, 0, hh.c, { scroll: false }); openFilterPanel(hh.c); lastTap = null; return; }
      if (onDvBtn(hh)) { openDvList(); lastTap = null; return; }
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
      if (k === "ArrowDown" && e.altKey && !mod && !shift) { if (dvListAt()) openDvList(); else if (S.cur.filter && S.ar === 0 && S.ac < Math.max(1, S.cur.used().cols)) openFilterPanel(S.ac); return done(); }
      // Alt+Shift+→ / ← group and ungroup the selected rows (columns when whole columns are selected), as in Excel and Sheets
      if ((k === "ArrowRight" || k === "ArrowLeft") && e.altKey && shift && !mod) { const s = selRange(); groupSel(s.r0 === 0 && s.r1 >= MAXR - 1 && !(s.c0 === 0 && s.c1 >= MAXC - 1) ? "c" : "r", k === "ArrowRight" ? 1 : -1); return done(); }
      if (mod && shift && !e.altKey && k.toLowerCase() === "v") { pasteSpecial("values"); return done(); }
      if (k.startsWith("Arrow")) {
        const dr = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0, dc = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
        if (mod) jump(dr, dc, shift); else moveBy(dr, dc, shift);
        return done();
      }
      if (k === "Enter" && !mod && !e.altKey) {
        const s = selRange();
        if (!isSingleSel(s)) { // move inside the selection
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
      if (k === "F2" && shift) { openNoteDialog(); return done(); }
      if (k === "F2") { startEdit("edit"); return done(); }
      if ((k === "Delete" || k === "Backspace") && !mod) { cmd.clear(); return done(); }
      if (e.altKey && !mod && (e.code === "Equal" || k === "=")) { cmd.autoSum(); return done(); }
      if (e.ctrlKey && !e.altKey && (e.code === "Digit9" || e.code === "Digit0")) { const ax = e.code === "Digit9" ? "r" : "c"; if (shift) cmd.unhide(ax); else cmd.hide(ax); return done(); }
      if (e.ctrlKey && shift && /^Digit[1-5]$/.test(e.code)) { cmd.format(["num", "time:hmp", "date:dmons", "usd", "pct:0"][+e.code.slice(5) - 1]); return done(); }
      if (mod && !e.altKey && (k === ";" || k === ":" || e.code === "Semicolon")) { cmd.stamp(shift || k === ":"); return done(); }
      if (mod && !e.altKey && shift && k.toLowerCase() === "l") { cmd.toggleFilter(); return done(); }
      if (mod && !e.altKey && (k === "-" || k === "_") && !shift) { cmd.structureKey(true); return done(); }
      if (mod && !e.altKey && (k === "+" || (shift && e.code === "Equal"))) { cmd.structureKey(false); return done(); }
      if (mod && !e.altKey && k === "\\") { cmd.clearFormat(); return done(); }
      if (k === " " && shift && !mod) { setSel(S.ar, 0, S.er, MAXC - 1, { scroll: false }); return done(); }
      if (k === " " && e.ctrlKey && !e.metaKey) { setSel(0, S.ac, MAXR - 1, S.ec, { scroll: false }); return done(); }
      if (mod && !e.altKey) {
        const lk = k.toLowerCase();
        if (lk === "a") { cmd.selectAll(); return done(); }
        if (lk === "b") { cmd.bold(); return done(); }
        if (lk === "i") { cmd.toggle("i", "Italic"); return done(); }
        if (lk === "u") { cmd.toggle("u", "Underline"); return done(); }
        if (lk === "5") { cmd.toggle("sk", "Strikethrough"); return done(); }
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
      if (acOpen() && !mod && !e.altKey) {
        if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); acMove(k === "ArrowDown" ? 1 : -1); return; }
        if (k === "Tab" || (k === "Enter" && !e.shiftKey)) { e.preventDefault(); acAccept(); return; }
      }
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
        if (mod) { E.all = true; commitEdit(0, 0, true); return; }
        commitEdit(e.shiftKey ? -1 : 1, 0, true);
        return;
      }
      if (k === "Tab") { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1, true); return; }
      if (k === "F2") { e.preventDefault(); E.mode = E.mode === "type" ? "edit" : "type"; return; }
      if (k === "F4" && el.value.startsWith("=")) { e.preventDefault(); cycleRef(el); return; }
      if (mod && !e.altKey && (k === ";" || k === ":" || e.code === "Semicolon")) { e.preventDefault(); cmd.stamp(e.shiftKey || k === ":"); return; }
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
        if (!e.shiftKey) { e.preventDefault(); commitEdit(dr, dc, true); }
      }
    }
    /** F4 while typing a formula: the reference at the caret goes A1 → $A$1 → A$1 → $A1 → A1. */
    function cycleRef(el) {
      const text = el.value, pos = el.selectionEnd;
      let at = 1;
      for (const t of tokenize(text.slice(1))) {
        const end = at + t.s.length;
        if (t.t === "ref" && pos >= at && pos <= end) {
          const p = t.cols ? null : t.a;
          const state = t.cols ? (t.a.ac ? 1 : 0) : (p.ac ? 2 : 0) + (p.ar ? 1 : 0); // 0 A1, 3 $A$1, 1 A$1, 2 $A1
          const next = t.cols ? { ac: !t.a.ac, ar: true } : ({ 0: { ac: true, ar: true }, 3: { ac: false, ar: true }, 1: { ac: true, ar: false }, 2: { ac: false, ar: false } })[state];
          const nt = { ...t, a: { ...t.a, ...next }, b: t.b ? { ...t.b, ...next } : null };
          if (t.cols) { nt.a.ar = true; nt.b.ar = true; }
          const out = refText(nt);
          el.value = text.slice(0, at) + out + text.slice(end);
          el.setSelectionRange(at + out.length, at + out.length);
          S.pointing = null;
          syncEditors(el);
          return;
        }
        at = end;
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
    listen(ui.cellIn, "input", () => { S.pointing = null; syncEditors(ui.cellIn); acUpdate(); });
    for (const t of [ui.cellIn, ui.fbar]) {
      listen(t, "keyup", (e) => { if (/^(Arrow|Home|End)/.test(e.key) && S.editing) acUpdate(); });
      listen(t, "click", () => { if (S.editing) acUpdate(); });
      listen(t, "blur", () => { setTimeout(() => { if (document.activeElement !== ui.cellIn && document.activeElement !== ui.fbar) hideHints(); }, 0); });
    }
    listen(ui.fbar, "input", () => {
      if (!S.cur) { ui.fbar.value = ""; return; }
      if (!S.editing) { const t = ui.fbar.value; startEdit("edit", t, true); }
      S.pointing = null; syncEditors(ui.fbar); acUpdate();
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
      // a name: go to its cells; a new name: name the selected cells (as in Excel)
      if (validName(txt) && !/^[A-Za-z]{1,3}\d{1,7}$/.test(txt)) {
        const N = book.names.get(txt.toUpperCase());
        if (N) { if (!goToName(N)) refreshCellUi(); return; }
        const why = nameProblem(txt, null);
        if (why) { toast(why, "warn"); return; }
        const s = selRange();
        setNamesUndo([...book.nameList(), [txt, absRef(S.cur, s)]], "Add name");
        toast(`Named ${isSingleSel(s) ? a1(s.r0, s.c0) : rangeName(s)} ${txt}. Formulas can use it: =SUM(${txt}).`, "ok");
        refreshCellUi();
        focusGrid();
        return;
      }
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
        if (acOpen()) { closeAc(); return stop(); }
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
      if (lk === "e") { if (S.cur) openExport(); return stop(); }
      if (lk === "p" && !e.shiftKey && !e.altKey) { if (S.cur) openExport("pdf"); return stop(); }
      if (lk === "s" && !e.shiftKey) { if (S.editing) commitEdit(0, 0); ui.frame.saveNow(); return stop(); }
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
    // Files wait for start-up: one that landed while the last session was still being read would be mixed into it or saved over it.
    let boot = Promise.resolve();
    if (shellDrop) ctx.acceptFiles((files) => boot.then(() => { if (!disposed && files.length) openFiles([...files]); }));
    else {
      listen(root, "dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); root.classList.add("is-drop"); } });
      listen(root, "dragleave", (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove("is-drop"); });
      listen(root, "drop", (e) => { root.classList.remove("is-drop"); const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (fs.length) { e.preventDefault(); openFiles(fs); } });
    }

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
      /** Conditional formats: what applies to a cell, replace the current sheet's rules, open the dialog. */
      cf(ref) { const { sh, r, c } = parseRef(ref); return cfAt(sh, r, c); },
      setRules(list) { setCf(S.cur, list.map(cfClean).filter(Boolean), "Rules"); return S.cur.cf.length; },
      /** Validation: the rule of a cell, replace the current sheet's rules, the items of a cell's list, open the dialog or the list. */
      dv(ref) { const p = parseRef(ref); const rule = p ? dvAt(S.cur, p.r, p.c) : null; if (!rule) return null; const o = { ...rule }; delete o._it; delete o._fc; return JSON.parse(JSON.stringify(o)); },
      setDv(list) { setDv(S.cur, list.map(dvClean).filter(Boolean), "Validation"); return S.cur.dv.length; },
      dvItems(ref) { const p = parseRef(ref); const rule = p ? dvAt(S.cur, p.r, p.c) : null; return rule ? dvItems(S.cur, rule).list.slice() : null; },
      dvOk(ref) { const p = parseRef(ref); const rule = p ? dvAt(S.cur, p.r, p.c) : null; return rule ? dvOk(S.cur, rule, S.cur.get(p.r, p.c), p.r, p.c, false) : true; },
      openDvDialog, openDvList,
      /** Charts: list, add (returns its id), replace all, the SVG and image of one, select one, open the dialog, place now. */
      charts() { return JSON.parse(JSON.stringify(S.cur.charts)); },
      addChart(o) { const c = chartClean(o); if (!c) return null; setCharts(S.cur, [...S.cur.charts, c], "Insert chart"); return c.id; },
      setCharts(list) { setCharts(S.cur, list.map(chartClean).filter(Boolean).slice(0, CHART_MAX), "Charts"); return S.cur.charts.length; },
      chartData(id) { const c = chartById(id); return c ? chartData(S.cur, c, rowShown) : null; },
      chartBlob, openChartDialog, selectChart, chartEl: (id) => chartEls.get(id) || null,
      /** Notes: a cell's note, set or clear one (undoable), open the dialog. */
      note(ref) { const { sh, r, c } = parseRef(ref); return sh.notes.get(key(r, c)) || null; },
      setNote(ref, text) { const { sh, r, c } = parseRef(ref); return setNote(sh, r, c, text); },
      openNoteDialog(ref) { if (ref) { const { r, c } = parseRef(ref); openNoteDialog(r, c); } else openNoteDialog(); },
      openCfDialog,
      /** The fill handle: drag the selection a..b out to c..d. */
      fillRange(a, b, c, d) { const p = parseRef(a), q = parseRef(b), u = parseRef(c), v = parseRef(d); fillInto({ r0: p.r, c0: p.c, r1: q.r, c1: q.c }, { r0: u.r, c0: u.c, r1: v.r, c1: v.c }, "Fill", { series: true }); },
      filter(c, values) { const sh = S.cur; const cols = new Map(sh.filter ? sh.filter.cols : []); if (values) cols.set(c, new Set(values)); else cols.delete(c); setFilter(sh, { cols, conds: sh.filter && sh.filter.conds }, "Filter"); },
      filterCond(c, cond) { const sh = S.cur; const conds = new Map(sh.filter && sh.filter.conds ? sh.filter.conds : []); const x = cond ? fcondClean(cond) : null; if (x) conds.set(c, x); else conds.delete(c); setFilter(sh, { cols: sh.filter ? sh.filter.cols : new Map(), conds }, "Filter"); return !!x; },
      openFind, closeFind,
      exportBlob: (fmt, o) => buildExport(fmt, o || {}).then((r) => r.blob),
      engineDecode: (bytes, fmt) => engine.decodeTable(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), fmt),
      openFile: (file) => openFiles([file]),
      sample: openSample, newBlank, clearAll, openExport,
      saveNow: (all) => { markDirty(null, all ? "allsheets" : "meta"); return ui.frame.flush(true); },
      cellCenter(ref) { const { sh, r, c } = parseRef(ref); if (sh !== S.cur) switchSheet(sh, true); const b = cellRect(r, c); const rr = ui.scroll.getBoundingClientRect(); return { x: rr.left + b.x + Math.min(b.w, 60) / 2, y: rr.top + b.y + b.h / 2 }; },
      /** A cell's box in canvas pixels (CSS px), and the colour of the canvas at an offset from its top-left. For tests. */
      cellBox(ref) { const { sh, r, c } = parseRef(ref); if (sh !== S.cur) switchSheet(sh, true); return cellRect(r, c); },
      pixel(x, y) { const k = ui.canvas.width / (parseFloat(ui.canvas.style.width) || ui.canvas.width); const d = g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data; return [d[0], d[1], d[2]]; },
      geom: () => ({ RW, HH, RH, OLR, OLSTEP }),
      /** Round 2: names, data cleanup, paste special, pivots, outline. */
      names: () => book.nameList(),
      setName: (name, ref) => { const err = nameProblem(name); if (err) return err; const x = nameRefFrom(ref); if (x.err) return x.err; setNamesUndo([...book.nameList(), [name, x.ref]], "Name a range"); return null; },
      openNamesDialog, openDedupeDialog, openSplitDialog, openPivotDialog, trimCells, openImportDialog, importText, dataItems: () => dataItems().filter((x) => !x.sep).map((x) => x.label),
      removeDuplicates: (cols, header, matchCase) => { const s = dataBlock(); return removeDuplicates(s, cols, header, matchCase); },
      splitColumn: (sep, merge) => splitColumn(selRange(), sep, merge),
      pasteSpecialFrom,
      pivots: (name) => { const sh = name ? book.sheetByName(name) : S.cur; return sh ? JSON.parse(JSON.stringify(sh.pivots)) : null; },
      createPivot: (o, at) => { const src = parseSrcRange(o.src); if (src.err) throw new Error(src.err); const P = pivotClean({ ...o, src: { sheetId: src.sh.id, r0: src.r0, c0: src.c0, r1: src.r1, c1: src.c1 } }); if (!P) return null; let target = null; if (at) { const q = parseRef(at); target = { sh: q.sh, r: q.r, c: q.c }; } const out = createPivot(P, target); return out ? out.name : null; },
      refreshPivots: () => { let n = 0; for (const P of S.cur.pivots) if (refreshPivot(S.cur, P, "Refresh pivot table")) n++; afterChange(); return n; },
      deletePivot: (i) => { const P = S.cur.pivots[i || 0]; if (P) deletePivot(S.cur, P); return !!P; },
      group: (axis, d) => groupSel(axis, d === undefined ? 1 : d),
      outline: () => ({ r: [...S.cur.outR], c: [...S.cur.outC], hr: [...S.cur.hiddenR].sort((a, b) => a - b), hc: [...S.cur.hiddenC].sort((a, b) => a - b) }),
      toggleGroupAt: (axis, end, lv) => { const q = outGroups(axis === "r" ? S.cur.outR : S.cur.outC).byEnd.get(end); if (q) toggleGroup(axis, q.find((x) => x.lv === lv) || q[q.length - 1]); return !!q; },
      foldAll,
      lastDraw: () => S.lastDraw,
      redrawNow: () => { rafId && cancelAnimationFrame(rafId); rafId = 0; draw(); return S.lastDraw; },
    };

    /* ================================================================ boot */
    readColors();
    refreshTop();
    boot = (async () => {
      if (ctx.file) await openFiles([ctx.file]);
      else {
        if ((await ui.frame.start()) && !disposed) focusGrid();
      }
      refreshTop();
      root.dataset.ready = "true";
    })().catch((e) => { root.dataset.ready = "true"; toast(e && e.message ? e.message : "The editor could not start.", "err"); });

    return () => {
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
