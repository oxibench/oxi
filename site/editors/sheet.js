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
  const BD_ORDER = "trbl";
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
      this.freeze = false;
      this.filter = null;   // { cols: Map<c, Set<hidden text>> } with row 1 as the header
      this.view = null;     // Int32Array of shown rows while a filter hides some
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
    /** Set a cell's own look; none puts the plain marker where a row or column look would otherwise show. */
    setStyle(r, c, s) {
      const k = key(r, c);
      if (s) this.st.set(k, s);
      else if (this.inherits(r, c)) this.st.set(k, PLAIN);
      else this.st.delete(k);
      this._used = null;
    }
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
      sh.setMerges(mergesInsert(sh.merges, "r", at, n));
      sh.rowBase = shiftRowMap(sh.rowBase, at, n);
      sh.rowSt = shiftLooks(sh.rowSt, at, n, MAXR);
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
      sh.setMerges(mergesDelete(sh.merges, "r", at, n));
      sh.rowBase = shiftRowMap(sh.rowBase, at, -n);
      sh.rowSt = shiftLooks(sh.rowSt, at, -n, MAXR);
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
      sh.setMerges(mergesInsert(sh.merges, "c", at, n));
      sh.colSt = shiftLooks(sh.colSt, at, n, MAXC);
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
    let sst = [], xfs = [], theme = null;
    for (const r of rels.values()) if (/\/theme$/.test(r.type)) { const t = await text(r.target); if (t) theme = parseTheme(t); }
    for (const r of rels.values()) {
      if (/sharedStrings$/.test(r.type)) { const t = await text(r.target); if (t) sst = [...t.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((m) => (m[1] ? tText(m[1]) : "")); }
      else if (/\/styles$/.test(r.type)) {
        const t = await text(r.target);
        if (t) xfs = parseXlsxStyles(t, theme);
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
      const out = { name: a.name || `Sheet${sheets.length + 1}`, rows: [], fx: [], st: [], colW: [], freeze: false, merges: [], rowH: [], dropped: 0, rowSt: new Map(), colSt: new Map() };
      const pane = /<pane\b([^>]*)\/?>/.exec(xml);
      if (pane) { const p = attrs(pane[1]); out.freeze = (p.state === "frozen" || p.state === "frozenSplit") && +(p.ySplit || 0) === 1; }
      // whole-column looks (<col style>) and whole-row looks (<row s customFormat="1">) stay column and row looks: nothing is made for the cells they cover
      const colSt = out.colSt, rowSt = out.rowSt;
      let colWork = 0;
      for (const cm of xml.matchAll(/<col\b([^>]*)\/?>/g)) {
        const ca = attrs(cm[1]);
        const lo = Math.max(1, +ca.min || 1), hiAll = Math.min(Math.max(+ca.max || lo, lo), MAXC);
        if (!(lo <= MAXC)) continue;
        if (ca.style) { const xs = xfs[+ca.style]; if (xs) for (let c = lo; c <= hiAll && colWork < ROWCOL.work; c++, colWork++) colSt.set(c - 1, xs); }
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
          if (src) out.fx.push([row, col, src]);
        }
        if (v !== null && v !== "") { const rr = out.rows[row] || (out.rows[row] = []); rr[col] = v; }
        // a cell's own look; one equal to what its row or column gives it is not kept. A cell that names the default look inside a styled row or column keeps it (PLAIN).
        const s = ca.s ? xfs[+ca.s] : null;
        const inh = rowStyle || (colSt.size ? colSt.get(col) : null) || null;
        if (s) { if (s !== inh) out.st.push([row, col, s]); }
        else if (ca.s !== undefined && inh) out.st.push([row, col, PLAIN]);
        if (++cells > limitCells) throw new LimitError(`This workbook has more than ${(LIMIT.cells / 1e6).toFixed(0)} million cells, more than this editor holds in a browser tab.`);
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
    for (const tbl of doc.getElementsByTagNameNS(T, "table")) {
      const fx = [], sts = [], colW = [], rawMerges = [], rowH = [];
      // default cell styles on rows and columns (table:default-cell-style-name) stay row and column looks: nothing is made for the cells they cover
      const rowSt = new Map(), colSt = new Map();
      let colWork = 0, rowWork = 0;
      // the first row and column that hold anything: the engine crops its table to them, so its values are moved back by this much
      let orR = Infinity, orC = Infinity;
      let c0 = 0;
      for (const col of tbl.getElementsByTagNameNS(T, "table-column")) {
        const n = clamp(parseInt(col.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
        const w = colWidth.get(col.getAttributeNS(T, "style-name")), def = cellSt.get(col.getAttributeNS(T, "default-cell-style-name") || "");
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
        if (rowDef) for (let k = 0; k < rr && r + k < MAXR && rowSt.size < ROWCOL.rows && rowWork < ROWCOL.work; k++, rowWork++) rowSt.set(r + k, rowDef);
        let c = 0;
        for (const cell of row.children) {
          if (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell") continue;
          const cr = clamp(parseInt(cell.getAttributeNS(T, "number-columns-repeated"), 10) || 1, 1, MAXC);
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
          for (let k = 0; (filled || put) && k < Math.min(cr, MAXC - c); k++) {
            if (src) rowF.push([c + k, src]);
            if (put) { if (visualOnly && --emptyBudget < 0) break; rowS.push([c + k, put]); }
          }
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
      const cm = cleanMerges(rawMerges);
      out.push({ origin: [Number.isFinite(orR) ? orR : 0, Number.isFinite(orC) ? orC : 0], name: tbl.getAttributeNS(T, "name") || "", fx, st: sts, colW, freeze: tbl.getElementsByTagNameNS(T, "table-header-rows").length > 0, merges: cm.list, rowH, dropped: cm.dropped, rowSt, colSt });
    }
    return out;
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
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
      parts.push(`<dimension ref="${u.rows && u.cols ? `A1:${a1(u.rows - 1, u.cols - 1)}` : "A1"}"/>`);
      parts.push(`<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ""}>${sh.freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews>`);
      parts.push('<sheetFormatPr defaultRowHeight="15"/>');
      // columns: a width and/or a whole-column look; neighbours that agree share one <col min max>
      const colIdx = new Set(sh.colSt.keys());
      for (let c = 0; c < Math.min(sh.colW.length, MAXC); c++) if (sh.colW[c]) colIdx.add(c);
      const colList = [];
      for (const c of [...colIdx].sort((x, y) => x - y)) {
        const w = sh.colW[c] || 0, sx = sh.colSt.has(c) ? xf(sh.colSt.get(c)) : 0;
        const last = colList[colList.length - 1];
        if (last && last.max === c && last.w === w && last.sx === sx) last.max = c + 1; else colList.push({ min: c + 1, max: c + 1, w, sx });
      }
      if (colList.length) parts.push(`<cols>${colList.map((x) => `<col min="${x.min}" max="${x.max}" width="${Math.max(1, ((x.w || 100) - 5) / 7).toFixed(2)}"${x.w ? ' customWidth="1"' : ""}${x.sx ? ` style="${x.sx}"` : ""}/>`).join("")}</cols>`);
      parts.push("<sheetData>");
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
        const ht = sh.rowH.get(r);
        const rs = sh.rowSt.size ? xf(sh.rowSt.get(r) || null) : 0;
        if (cellsXml.length || ht || rs) parts.push(`<row r="${r + 1}"${rs ? ` s="${rs}" customFormat="1"` : ""}${ht ? ` ht="${(ht * 0.75).toFixed(2)}" customHeight="1"` : ""}>${cellsXml.join("")}</row>`);
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      // whole-row looks below the last used row: a row with no cells, so nothing is made for them
      if (sh.rowSt.size) for (const r of [...sh.rowSt.keys()].filter((x) => x >= u.rows && x < MAXR).sort((x, y) => x - y)) { const rs = xf(sh.rowSt.get(r)); if (rs) parts.push(`<row r="${r + 1}" s="${rs}" customFormat="1"/>`); }
      parts.push("</sheetData>");
      if (sh.filter && u.cols) parts.push(`<autoFilter ref="A1:${a1(Math.max(0, u.rows - 1), u.cols - 1)}"/>`);
      if (sh.merges.length) parts.push(`<mergeCells count="${sh.merges.length}">${sh.merges.map((g) => `<mergeCell ref="${a1(g.r0, g.c0)}:${a1(g.r1, g.c1)}"/>`).join("")}</mergeCells>`);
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
        const body = [];
    for (let si = 0; si < book.sheets.length; si++) {
      const sh = book.sheets[si];
      const u = sh.used();
      body.push(`<table:table table:name="${xmlEsc(sh.name)}">`);
      const ncols = Math.max(1, u.cols);
      // columns: a width and a whole-column look each; neighbours that agree are one repeated <table:table-column>. Columns past the data are only written where they have a look.
      let lastCol = ncols - 1;
      for (const c of sh.colSt.keys()) if (c > lastCol) lastCol = c;
      let run = null;
      const flushCol = () => { if (run) body.push(`<table:table-column table:style-name="${run.cs}"${run.def ? ` table:default-cell-style-name="${run.def}"` : ""}${run.n > 1 ? ` table:number-columns-repeated="${run.n}"` : ""}/>`); run = null; };
      for (let c = 0; c <= lastCol; c++) {
        const w = sh.colW[c] || 100;
        let cs = colStyles.get(w);
        if (!cs) { cs = `co${colStyles.size + 1}`; colStyles.set(w, cs); }
        const cst = sh.colSt.get(c);
        const def = cst ? csName(cst) : "";
        if (run && run.cs === cs && run.def === def) run.n++; else { flushCol(); run = { cs, def, n: 1 }; }
      }
      flushCol();
      if (sh.freeze && u.rows) body.push("<table:table-header-rows>");
      let blank = 0;
      const mm = sh.merges.length ? sh.mmap() : null;
      for (let r = 0; r < u.rows; r++) {
        const row = sh.rows[r] || [];
        let any = false;
        const cells = [];
        const rh = sh.rowH.get(r);
        let rowAttr = "";
        if (rh) { let rn = rowStyles.get(rh); if (!rn) { rn = `ro${rowStyles.size + 1}`; rowStyles.set(rh, rn); } rowAttr = ` table:style-name="${rn}"`; any = true; }
        const rst = sh.rowSt.get(r);
        if (rst) { rowAttr += ` table:default-cell-style-name="${csName(rst)}"`; any = true; }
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
          if (v === null && !F && !own && !g) { cells.push("<table:table-cell/>"); continue; }
          any = true;
          const sn = nameOf(st);
          let a = sn ? ` table:style-name="${sn}"` : "";
          if (g) a += ` table:number-columns-spanned="${g.c1 - g.c0 + 1}" table:number-rows-spanned="${g.r1 - g.r0 + 1}"`;
          if (F) a += ` table:formula="${xmlEsc(formulaFor(F.src, "ods"))}"`;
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
        }
        if (!any) { blank++; if (r === 0 && sh.freeze) { body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; } }
        else {
          if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; }
          let end = cells.length;
          while (end > 1 && cells[end - 1] === "<table:table-cell/>") end--;
          body.push(`<table:table-row${rowAttr}>${cells.slice(0, end).join("")}</table:table-row>`);
        }
        if (r === 0 && sh.freeze) body.push("</table:table-header-rows>");
        if ((r & 8191) === 8191) { if (progress) progress((si + r / Math.max(1, u.rows)) / book.sheets.length * 0.7); await tick(0); }
      }
      // whole-row looks below the last used row: rows with no cells, so nothing is made for them
      const tail = sh.rowSt.size ? [...sh.rowSt.keys()].filter((x) => x >= u.rows && x < MAXR).sort((x, y) => x - y) : [];
      if (!u.rows && !tail.length) body.push(`<table:table-row><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
      if (tail.length) {
        if (blank) { body.push(`<table:table-row table:number-rows-repeated="${blank}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`); blank = 0; }
        let pos = u.rows;
        for (let i = 0; i < tail.length;) {
          let j = i;
          const rs = sh.rowSt.get(tail[i]);
          while (j + 1 < tail.length && tail[j + 1] === tail[j] + 1 && sh.rowSt.get(tail[j + 1]) === rs) j++;
          if (tail[i] > pos) body.push(`<table:table-row table:number-rows-repeated="${tail[i] - pos}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
          body.push(`<table:table-row${j > i ? ` table:number-rows-repeated="${j - i + 1}"` : ""} table:default-cell-style-name="${csName(rs)}"><table:table-cell table:number-columns-repeated="${ncols}"/></table:table-row>`);
          pos = tail[j] + 1;
          i = j + 1;
        }
      }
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

  window.OXI_SHEET_CORE = { fmtFromCode, fmtFromXlsx, tokenize, parseFormula, evaluate, shiftFormula, mapRefs, parseInput, fmtValue, fmtGeneral, Book, Sheet, makeF, style, ERR, FN_NAMES, colName, colIndex, a1, key, parseDelimited, toDelimited, sniffDelimiter, decodeText, writeXlsx, writeOds, readXlsxDetails, readOdsFormulas, odsFormulaText, openZip, buildZip, crc32, sheetJson, bookJson, sheetHtml, formulaFor, dateToSerial, LIMIT, styleKey, cleanMerges, MERGE_LIMIT, SIZES };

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
      bdLine: 1,                    // the line new borders get (BD_LINES): thin until another is chosen
      bdColor: "",                  // the colour new borders get ("#rrggbb"); "" follows the text colour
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
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · open new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const REDO_KEY = MOD === "⌘" ? "⇧⌘Z" : "Ctrl+Y";
    ui.frame = FR.create({
      editor: "sheet", root, ctx, title: "Spreadsheet editor", name: ui.name, meta: ui.meta,
      back: { run: goBack },
      undo: { run: () => undo() }, redo: { run: () => redo(), kbd: REDO_KEY },
      open: { run: () => fileIn.click(), label: "Open a spreadsheet (its sheets join this workbook)" },
      newDoc: { run: () => confirmNew(), label: "New workbook", title: "New workbook (clears this one)", cls: "ed-sheet-newbtn" },
      help: { run: () => openHelp(), kbd: `${MOD}/` },
      exportBtn: { run: () => openExport(), cls: "ed-sheet-exportbtn" },
      save: () => saveNowAll(),
    });
    ui.frame.slots.history.classList.add("ed-sheet-histgroup");
    ui.undo = ui.frame.undo; ui.redo = ui.frame.redo; ui.help = ui.frame.help; ui.newBtn = ui.frame.newDoc; ui.exportBtn = ui.frame.exportBtn;
    ui.top = ui.frame.header;

    // toolbar (desktop) and the same commands in a bottom bar (phones)
    ui.fmtSel = h("select", { class: "ed-sheet-select", "aria-label": "Number format", title: "Number format", onChange: () => { cmd.format(ui.fmtSel.value); focusGrid(); } }, FORMATS.map(([v, l]) => h("option", { value: v, text: l })));
    const tb = (icon, label, run, extra) => h("button", { type: "button", class: "ed-sheet-btn ed-sheet-btn--icon", title: label, "aria-label": label.replace(/\s*\(.*\)$/, ""), dataset: { cmd: extra || icon }, onClick: (e) => { run(e); } }, ico(icon));
    ui.bBold = tb("bold", `Bold (${MOD}B)`, () => cmd.bold(), "bold");
    ui.bItalic = tb("italic", `Italic (${MOD}I)`, () => cmd.toggle("i", "Italic"), "italic");
    ui.bUnder = tb("underline", `Underline (${MOD}U)`, () => cmd.toggle("u", "Underline"), "underline");
    ui.bAl = { l: tb("alignL", "Align left", () => cmd.align("l"), "al-l"), c: tb("alignC", "Align center", () => cmd.align("c"), "al-c"), r: tb("alignR", "Align right", () => cmd.align("r"), "al-r") };
    ui.bDecLess = tb("decLess", "Decrease decimal places", () => cmd.decimals(-1), "dec-less");
    ui.bDecMore = tb("decMore", "Increase decimal places", () => cmd.decimals(1), "dec-more");
    ui.bFilter = tb("filter", "Filter by values (row 1 is the header)", () => cmd.toggleFilter(), "filter");
    ui.bFreeze = tb("freeze", "Freeze the first row", () => cmd.toggleFreeze(), "freeze");
    // dropdown buttons: an icon and a small chevron. Fill and text colour carry a swatch of the colour of the active cell.
    const drop = (icon, label, run, extra, swatch) => h("button", { type: "button", class: `ed-sheet-btn ed-sheet-btn--drop${swatch ? " ed-sheet-swbtn" : ""}`, title: label, "aria-label": label, "aria-haspopup": "true", dataset: { cmd: extra || icon }, onClick: (e) => run(e) }, ico(icon), swatch ? h("i", { class: "ed-sheet-swbar" }) : null, ico("chevD", 12));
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
      mb("type", "Format", (e) => openFormatPanel(e.currentTarget), "format"),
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
    // toolbars never scroll sideways: what does not fit waits in their More menu
    ui.barFit = FR.fit(ui.bar, { label: "More formatting and data tools", cls: "ed-sheet-btn ed-sheet-btn--icon" });
    ui.mbarFit = FR.fit(ui.mbar, { label: "More sheet tools", text: true, cls: "ed-sheet-mbtn", iconSize: 20, pin: "[data-cmd=bold], [data-cmd=format], [data-fr-pin]" }); // Bold and Format stay: Format opens the whole format sheet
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
      const W = RW + cx[gridCols], H = HH + rowTop(dispCount());
      ui.spacer.style.width = `${W}px`;
      ui.spacer.style.height = `${H}px`;
    }
    const fz = () => (S.cur && S.cur.freeze ? 1 : 0);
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
    function rowY(i, st) { return i < fz() ? HH + rowTop(i) : HH + rowTop(i) - st; }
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
      if (fz() && y < HH + rowHt(0)) i = 0; else i = rowAtY(y - HH + v.st);
      i = clamp(i, 0, dispCount() - 1);
      res.r = dispToRow(i);
      if (x < RW) { res.kind = "rowhead"; return res; }
      return res;
    }
    function cellRect(r, c) { // in scroller-visible coordinates; a merged cell is one box
      const v = view();
      const m = S.cur && S.cur.merges.length ? S.cur.mergeAt(r, c) : null;
      if (m) {
        const a = Math.max(0, rowToDisp(m.r0) < 0 ? nearestShown(m.r0, 1) : rowToDisp(m.r0)), b = Math.max(a, rowToDisp(m.r1) < 0 ? nearestShown(m.r1, -1) : rowToDisp(m.r1));
        const y = rowY(a, v.st);
        return { x: RW + cx[m.c0] - v.sl, y, w: cx[Math.min(m.c1 + 1, gridCols)] - cx[m.c0], h: rowY(b, v.st) + rowHt(b) - y };
      }
      const i = rowToDisp(r);
      return { x: RW + cx[c] - v.sl, y: rowY(Math.max(0, i), v.st), w: colW(c), h: rowHt(Math.max(0, i)) };
    }
    function scrollIntoView(r, c) {
      const v = view();
      const i = rowToDisp(r);
      if (i < 0) return;
      const top = HH + (fz() ? rowHt(0) : 0);
      if (i >= fz()) {
        const y = HH + rowTop(i) - v.st, hh = rowHt(i);
        if (y < top) ui.scroll.scrollTop = HH + rowTop(i) - top;
        else if (y + hh > v.H) ui.scroll.scrollTop = HH + rowTop(i) + hh - v.H;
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
      const f = fz();
      const fh = f ? rowHt(0) : 0;
      const c0 = colAt(v.sl), n = dispCount();
      let c1 = c0;
      while (c1 < gridCols - 1 && cx[c1 + 1] - v.sl < W - RW) c1++;
      const iStart = f ? Math.max(1, rowAtY(v.st) + 1) : rowAtY(v.st);
      const iEnd = Math.min(n - 1, rowAtY(v.st + (H - HH)) + 1);
      const sel = selRange();
      const bodyTop = HH + fh;
      // scrolled body
      g.save();
      g.beginPath(); g.rect(RW, bodyTop, W - RW, H - bodyTop); g.clip();
      drawRows(iStart, iEnd, c0, c1, v, sel);
      g.restore();
      if (f) {
        g.save();
        g.beginPath(); g.rect(RW, HH, W - RW, fh); g.clip();
        drawRows(0, 0, c0, c1, v, sel);
        g.restore();
        g.fillStyle = C.gridStrong;
        g.fillRect(0, HH + fh - 1, W, 2);
      }
      drawSelection(v, sel, f);
      drawHeaders(v, c0, c1, iStart, iEnd, sel, f);
      placeHandle(v, sel);
      if (S.editing) placeEditor();
      S.lastDraw = performance.now() - t0;
    }
    function cellStyle(sh, r, c) { return sh.styleAt(r, c); }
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
      const hasSt = sh.st.size > 0 || sh.hasRowCol(), hasMg = sh.merges.length > 0;
      const mm = hasMg ? sh.mmap() : null;
      const rng = !isSingleSel(sel);
      // grid lines first, so fills, text and borders sit on top of them
      for (let i = iA; i <= iB; i++) { g.fillStyle = C.grid; g.fillRect(RW, rowY(i, v.st) + rowHt(i) - 1, cx[c1 + 1] - cx[c0] + 2, 1); }
      const yTop = rowY(iA, v.st), yBot = rowY(iB, v.st) + rowHt(iB);
      g.fillStyle = C.grid;
      for (let c = c0; c <= c1; c++) g.fillRect(RW + cx[c + 1] - v.sl - 1, yTop, 1, yBot - yTop);
      for (let i = iA; i <= iB; i++) {
        const r = dispToRow(i);
        const y = rowY(i, v.st), rh = rowHt(i);
        const row = sh.rows[r];
        if (hasSt) for (let c = c0; c <= c1; c++) { const st = sh.styleAt(r, c); if (st && st.bg) paintFill(st, RW + cx[c] - v.sl, y, colW(c), rh); }
        if (rng && r >= sel.r0 && r <= sel.r1) {
          const xa = RW + cx[Math.max(c0, sel.c0)] - v.sl, xb = RW + cx[Math.min(c1, sel.c1) + 1] - v.sl;
          if (xb > xa && sel.c1 >= c0 && sel.c0 <= c1) { g.fillStyle = C.accentSurf; g.fillRect(xa, y, xb - xa, rh); }
        }
        if (S.find && S.find.hits && S.find.hitSet && S.find.sheet === sh) {
          for (let c = c0; c <= c1; c++) if (S.find.hitSet.has(key(r, c))) { g.fillStyle = C.warnSurf; g.fillRect(RW + cx[c] - v.sl, y, colW(c), rh); }
        }
        if (!row && !(fl && r === 0)) continue;
        for (let c = c0; c <= c1; c++) {
          const val = row ? row[c] : undefined;
          const isFilterHead = fl && r === 0 && c < Math.max(1, sh.used().cols);
          if ((val === undefined || val === null || val === "") && !isFilterHead) continue;
          if (hasMg && mm.has(key(r, c))) continue; // a merged cell is painted whole, below
          const x = RW + cx[c] - v.sl, w = colW(c);
          paintCell(val, cellStyle(sh, r, c), x, y, w, rh, { fbtn: isFilterHead ? 18 : 0, row, r, c, c1, fl, mm });
          if (isFilterHead) {
            const on = sh.filter.cols.has(c) && sh.filter.cols.get(c).size > 0;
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
            drawBorders(st.bd, st, RW + cx[c] - v.sl, y, colW(c), rh, r === 0, c === 0, st.bk);
          }
        }
      }
      // merged cells: one box over the grid lines, the top-left cell's value and look, and the edges' borders
      if (hasMg) {
        for (const m of sh.merges) {
          let a = m.r0, b = m.r1;
          if (sh.view) { const i0 = rowToDisp(m.r0), i1 = rowToDisp(m.r1); a = i0 >= 0 ? i0 : nearestShown(m.r0, 1); b = i1 >= 0 ? i1 : nearestShown(m.r1, -1); if (b < a) continue; }
          if (a > iB || b < iA || m.c0 > c1 || m.c1 < c0) continue;
          const x = RW + cx[m.c0] - v.sl, w = cx[m.c1 + 1] - cx[m.c0], y = rowY(a, v.st), h = rowY(b, v.st) + rowHt(b) - y;
          const st = sh.styleAt(m.r0, m.c0);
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
    function rangeBox(v, r0, r1, c0, c1) {
      const i0 = rowToDisp(r0), i1 = rowToDisp(r1);
      const a = i0 < 0 ? nearestShown(r0, 1) : i0, b = i1 < 0 ? nearestShown(r1, -1) : i1;
      const x = RW + cx[Math.min(c0, gridCols - 1)] - v.sl, x2 = RW + cx[Math.min(c1 + 1, gridCols)] - v.sl;
      let y = rowY(a, v.st), y2 = rowY(b, v.st) + rowHt(b);
      return { x, y, w: x2 - x, h: y2 - y };
    }
    function nearestShown(r, dir) { const sh = S.cur; if (!sh.view) return r; let i = rowToDisp(r); let rr = r; while (i < 0 && rr >= 0 && rr < MAXR) { rr += dir; i = rowToDisp(rr); } return Math.max(0, i); }
    function drawSelection(v, sel, f) {
      const W = cw, H = ch;
      const bodyTop = HH + (f ? rowHt(0) : 0);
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
          if (!isSingleSel(sel)) { g.strokeStyle = C.accent; g.lineWidth = 1; g.strokeRect(a.x + 2.5, a.y + 2.5, a.w - 5, a.h - 5); }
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
      const fh = f ? rowHt(0) : 0;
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
      g.save(); g.beginPath(); g.rect(0, HH + fh, RW, H); g.clip();
      g.fillStyle = C.head; g.fillRect(0, HH, RW, H - HH);
      const rowNum = (i) => {
        const r = dispToRow(i), y = rowY(i, v.st), rh = rowHt(i);
        const on = r >= sel.r0 && r <= sel.r1;
        if (on) { g.fillStyle = fullC ? C.accent : C.accentSurf; g.fillRect(0, y, RW, rh); }
        g.font = `500 12px ${FONT}`;
        g.fillStyle = on ? (fullC ? C.cell : C.accentText) : S.cur.view && r < S.cur.vBase ? C.accentText : C.text2;
        const t = String(r + 1);
        g.fillText(t, RW - 8 - measure(t), y + Math.min(rh, RH) / 2 + 0.5);
        g.fillStyle = C.grid; g.fillRect(0, y + rh - 1, RW, 1);
      };
      for (let i = iA; i <= iB; i++) rowNum(i);
      g.restore();
      if (f) { g.fillStyle = C.head; g.fillRect(0, HH, RW, fh); rowNum(0); g.fillStyle = C.gridStrong; g.fillRect(0, HH + fh - 1, RW, 2); }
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
      if (document.activeElement !== ui.nameBox) ui.nameBox.value = isSingleSel(sel) ? a1(S.ar, S.ac) : rangeName(sel);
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
      const changed = [], newF = [], fitRowsSet = new Set();
      for (const it of items) {
        const x = it[which];
        const k = key(it.r, it.c);
        if ("s" in x) { if (x.s) { sh.st.set(k, x.s); if (x.s.wr || x.s.sz) sh.hasFit = true; } else sh.st.delete(k); sh._used = null; }
        if (sh.hasFit || sh.rowH.size) fitRowsSet.add(it.r);
        if ("v" in x || "f" in x) {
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
      S.clip = { sheetId: sh.id, r0: s.r0, c0: s.c0, nr: s.r1 - s.r0 + 1, nc, rows, cells, tsv: text, cut, live: true, merges: inside.map((m) => ({ r0: m.r0 - s.r0, c0: m.c0 - s.c0, r1: m.r1 - s.r0, c1: m.c1 - s.c0 })) };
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
      const sh = S.cur;
      // merged ranges and file-set row heights move with rows and columns; undo puts them back as they were
      const meta = { merges: sh.merges, rowBase: new Map(sh.rowBase), rowSt: new Map(sh.rowSt), colSt: new Map(sh.colSt) };
      let state = doIt();
      refitAll(sh);
      book.recalc(null);
      markDirty(S.cur, "all");
      S.refilter = true;
      pushHist({
        label, size: 1000, sheetId: sh.id, sel: before, selAfter: sel,
        undo: () => { undoIt(state); sh.setMerges(meta.merges); sh.rowBase = new Map(meta.rowBase); sh.rowSt = new Map(meta.rowSt); sh.colSt = new Map(meta.colSt); refitAll(sh); book.recalc(null); markDirty(sh, "all"); S.refilter = true; },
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
      const crossing = sh.merges.find((m) => m.r1 >= r0 && m.r0 <= r1);
      if (crossing) { toast(`Sorting needs cells that are not merged, and ${a1(crossing.r0, crossing.c0)}:${a1(crossing.r1, crossing.c1)} is. Unmerge it first (Merge cells, then Unmerge), then sort.`, "warn"); return; }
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
        cp.freeze = sh.freeze;
        cp.merges = sh.merges.map((m) => ({ ...m }));
        cp.rowBase = new Map(sh.rowBase);
        cp.rowH = new Map(sh.rowH);
        cp.hasFit = sh.hasFit;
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
        ["Editing", [["Edit the cell", "F2 · double-click · type"], ["Finish / cancel", "Enter · Tab · Esc"], ["New line in a cell", "Alt+Enter"], ["Same entry in every selected cell", `${M}Enter`], ["Clear", "Del · Backspace"], ["Fill down / right", `${M}D · ${M}R`], ["Bold · Italic · Underline", `${M}B · ${M}I · ${M}U`], ["Strikethrough", `${M}5`], ["Point at cells in a formula", "Click or drag while typing after = ( , or an operator"]]],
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
          if (d.rowSt) sh.rowSt = d.rowSt;
          if (d.colSt) sh.colSt = d.colSt;
          sh._fx = d.fx;
          if (d.merges && d.merges.length) sh.setMerges(d.merges);
          if (d.rowH && d.rowH.length) sh.rowBase = new Map(d.rowH);
          if (d.dropped) warnings.push(`${sh.name}: ${d.dropped.toLocaleString("en-US")} merged range${d.dropped === 1 ? " was" : "s were"} left unmerged (overlapping, out of range or too many).`);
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
              sh.freeze = d.freeze;
              if (d.merges && d.merges.length) sh.setMerges(d.merges);
              if (d.rowH && d.rowH.length) sh.rowBase = new Map(d.rowH);
              if (d.dropped) warnings.push(`${sh.name}: ${d.dropped.toLocaleString("en-US")} merged range${d.dropped === 1 ? " was" : "s were"} left unmerged (overlapping, out of range or too many).`);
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
        for (const sh of added) { noteFit(sh); if (sh.hasFit || sh.rowBase.size) refitAll(sh); }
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
      { id: "xlsx", label: "Excel workbook", ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", note: "Every sheet, with formulas, fonts and colours, fills, borders, merged cells, alignment, number formats, column widths and the frozen first row." },
      { id: "ods", label: "OpenDocument", ext: "ods", mime: "application/vnd.oasis.opendocument.spreadsheet", note: "Every sheet, with formulas, fonts and colours, fills, borders, merged cells, alignment, number formats and column widths. LibreOffice and Google Sheets open it." },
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
      if (book.sheets.length) ui.frame.status("saving");
      saveT = setTimeout(() => { saveChain = saveChain.then(saveSession).then(savedOk, savedFail); }, 700);
    }
    const savedOk = () => { if (!disposed) ui.frame.status(book.sheets.length ? "saved" : ""); };
    const savedFail = () => { if (!disposed) ui.frame.status("error"); };
    /** ⌘S: write what is pending now. */
    function saveNowAll() {
      clearTimeout(saveT);
      dirty.meta = true;
      saveChain = saveChain.then(saveSession).then(() => true, () => false);
      return saveChain;
    }
    async function saveSession() {
      if (disposed && !book.sheets.length) return;
      if (!book.sheets.length) return;
      const todo = new Map(dirty.sheets);
      const doMeta = dirty.meta;
      dirty.sheets.clear(); dirty.meta = false;
      // whole-row and whole-column looks: [index, [look fields]] pairs
      const looksOut = (m) => [...m].slice(0, ROWCOL.rows).map(([i, s]) => [i, [s.b, s.i, s.u, s.sk, s.wr, s.al, s.va, s.fmt, s.fg, s.bg, s.sz, s.bd, s.bk, s.gd]]);
      const meta = {
        v: 2, name: S.name, active: S.cur ? S.cur.id : null, sel: [S.ar, S.ac, S.er, S.ec],
        sheets: book.sheets.map((s) => ({ id: s.id, name: s.name, freeze: s.freeze, colW: s.colW.slice(0, 2000),
          merges: s.merges.map((g) => [g.r0, g.c0, g.r1, g.c1]), rowLooks: looksOut(s.rowSt), colLooks: looksOut(s.colSt), rowBase: [...s.rowBase].slice(0, 20000), filter: s.filter ? [...s.filter.cols].map(([c, set]) => [c, [...set]]) : null, chunks: Math.ceil(s.rows.length / CHUNK) })),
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
        const fx = [];
        for (const F of sh.fx.values()) fx.push([F.r, F.c, F.src, F.keep ? 1 : 0]);
        // styles: a table of the distinct looks, then (row, column, index) triples in one flat typed array
        const table = [], at = new Map(), flat = new Int32Array(sh.st.size * 3);
        let w = 0;
        for (const [k, s] of sh.st) {
          let ix = at.get(s);
          if (ix === undefined) { ix = table.length; at.set(s, ix); table.push(s === PLAIN ? 0 : [s.b, s.i, s.u, s.sk, s.wr, s.al, s.va, s.fmt, s.fg, s.bg, s.sz, s.bd, s.bk, s.gd]); }
          flat[w++] = keyR(k); flat[w++] = keyC(k); flat[w++] = ix;
        }
        await idb.setMany([[`fx:${id}`, fx], [`st2:${id}`, { table, flat }]]);
      }
      if (doMeta || todo.size) {
        const keys = await idb.keys();
        const stale = keys.filter((k) => { const m = /^(rows|fx|st|st2):([^:]+)(?::(\d+))?$/.exec(k); if (!m) return false; if (!live.has(m[2])) return true; if (m[1] === "rows") { const s = meta.sheets.find((x) => x.id === m[2]); return +m[3] >= s.chunks; } return false; });
        await idb.setMany([["meta", meta]], stale);
      }
    }
    async function restoreSession() {
      const meta = await idb.get("meta");
      if (!meta || (meta.v !== 1 && meta.v !== 2) || !Array.isArray(meta.sheets) || !meta.sheets.length) return false;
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
        const st2 = await idb.get(`st2:${m.id}`);
        if (st2 && Array.isArray(st2.table) && st2.flat) {
          const looks = st2.table.map((a) => (Array.isArray(a) ? style({ b: a[0], i: a[1], u: a[2], sk: a[3], wr: a[4], al: a[5], va: a[6], fmt: a[7], fg: a[8], bg: a[9], sz: a[10], bd: a[11], bk: a[12], gd: a[13] }) : a === 0 ? PLAIN : null));
          const f = st2.flat;
          for (let i = 0; i + 2 < f.length; i += 3) { const s = looks[f[i + 2]]; if (s) sh.st.set(key(f[i], f[i + 1]), s); }
        } else for (const [r, c, s0, al, fmt] of (await idb.get(`st:${m.id}`)) || []) { const s = style({ b: s0, al, fmt }); if (s) sh.st.set(key(r, c), s); }
        // whole-row and whole-column looks (sessions saved before them have none)
        const looksIn = (arr, max, into) => { if (Array.isArray(arr)) for (const e of arr.slice(0, ROWCOL.rows)) { if (!Array.isArray(e) || !Array.isArray(e[1]) || !(e[0] >= 0 && e[0] < max)) continue; const a = e[1]; const st = style({ b: a[0], i: a[1], u: a[2], sk: a[3], wr: a[4], al: a[5], va: a[6], fmt: a[7], fg: a[8], bg: a[9], sz: a[10], bd: a[11], bk: a[12], gd: a[13] }); if (st) into.set(e[0] | 0, st); } };
        looksIn(m.rowLooks, MAXR, sh.rowSt); looksIn(m.colLooks, MAXC, sh.colSt);
        if (Array.isArray(m.merges)) sh.setMerges(cleanMerges(m.merges.filter((g) => Array.isArray(g) && g.length === 4).map((g) => ({ r0: +g[0], c0: +g[1], r1: +g[2], c1: +g[3] }))).list);
        if (Array.isArray(m.rowBase)) for (const e of m.rowBase) if (Array.isArray(e) && e[0] >= 0 && e[0] < MAXR && e[1] > 0 && e[1] < 5000) sh.rowBase.set(e[0] | 0, +e[1]);
        sh._fx = (await idb.get(`fx:${m.id}`)) || [];
        if (m.filter) sh.filter = { cols: new Map(m.filter.map(([c, arr]) => [c, new Set(arr)])) };
      }
      for (const sh of b.sheets) { for (const [r, c, src, keep] of sh._fx) { const F = b.setFormula(sh, r, c, src); if (keep) F.keep = true; } delete sh._fx; }
      b.reindex();
      b.recalc(null);
      book = b;
      for (const sh of book.sheets) { noteFit(sh); if (sh.hasFit || sh.rowBase.size) refitAll(sh); }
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
      if (k === "F2") { startEdit("edit"); return done(); }
      if ((k === "Delete" || k === "Backspace") && !mod) { cmd.clear(); return done(); }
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
      if (lk === "e") { if (S.cur) openExport(); return stop(); }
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
      /** A cell's box in canvas pixels (CSS px), and the colour of the canvas at an offset from its top-left. For tests. */
      cellBox(ref) { const { sh, r, c } = parseRef(ref); if (sh !== S.cur) switchSheet(sh, true); return cellRect(r, c); },
      pixel(x, y) { const k = ui.canvas.width / (parseFloat(ui.canvas.style.width) || ui.canvas.width); const d = g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data; return [d[0], d[1], d[2]]; },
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
