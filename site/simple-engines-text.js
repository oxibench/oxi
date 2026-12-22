/* Oxibench Simple mode · Data, Crypto/Privacy, Text, Developer, Design & Calculator engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 *
 * Layout of this file:
 *   1. pure helpers (parsers, formatters, maths) - no DOM, so they also run in a Web Worker
 *   2. PURE: tool id → compute(text, options) used by the live-tool scaffold, in the page or in a worker
 *   3. the scaffold (liveTool) that gives every typing tool the same layout
 *   4. one runner per family: E.data, E.crypto, E.text, E.dev, E.design, E.calc
 *
 * The same file is loaded as a classic Web Worker for inputs of 100 KB or more: the worker only
 * needs sections 1 and 2, then returns before touching the DOM.
 */
"use strict";

(function () {
  const IN_WORKER = typeof window === "undefined";
  const SCRIPT_URL = !IN_WORKER && document.currentScript ? document.currentScript.src : "";
  const E = IN_WORKER ? {} : (window.OXI_ENGINES = window.OXI_ENGINES || {});

  /* ================================================ 1. pure helpers */
  class ToolError extends Error {
    constructor(message, code) { super(message); this.code = code || ""; }
  }
  const fail = (message, code) => { throw new ToolError(message, code); };
  const hex2 = (n) => n.toString(16).padStart(2, "0");
  const bytesHex = (u8) => { let s = ""; for (let i = 0; i < u8.length; i++) s += hex2(u8[i]); return s; };
  const utf8Len = (s) => new TextEncoder().encode(s).length;
  const kb = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
  const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many || (/(?:ch|sh|s|x|z)$/.test(one) ? `${one}es` : `${one}s`)}`;
  const rid = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0]; };

  function randInt(max) {
    if (!(max >= 1)) return 0;
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max;
    let v;
    do { crypto.getRandomValues(arr); v = arr[0]; } while (v >= limit);
    return v % max;
  }

  /* ---- CSV */
  const DELIMS = { auto: "auto", comma: ",", semicolon: ";", tab: "\t", pipe: "|" };
  // Pick the delimiter that splits the first lines into the same number of (>1) cells most consistently.
  function detectDelimiter(text) {
    const head = text.slice(0, 20000).split(/\r\n|\r|\n/).filter((l) => l.trim()).slice(0, 8);
    let best = ",", bestScore = -1;
    for (const d of [",", ";", "\t", "|"]) {
      const counts = head.map((l) => { let n = 0, q = false; for (const c of l) { if (c === '"') q = !q; else if (c === d && !q) n++; } return n; });
      if (!counts.length || counts[0] === 0) continue;
      const same = counts.filter((n) => n === counts[0]).length;
      const score = same * 1000 + counts[0];
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  function parseCsv(text, delim) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const d = !delim || delim === "auto" ? detectDelimiter(text) : delim;
    const rows = [];
    let row = [], cell = "", inQ = false, wasQuoted = false;
    const n = text.length;
    for (let i = 0; i < n; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
        else cell += ch;
      } else if (ch === '"' && cell === "" && !wasQuoted) { inQ = true; wasQuoted = true; }
      else if (ch === d) { row.push(cell); cell = ""; wasQuoted = false; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = ""; wasQuoted = false;
      } else cell += ch;
    }
    if (inQ) fail("A quoted cell is never closed: add the missing \" at the end.", "E-CSV-QUOTE");
    if (cell.length || row.length || wasQuoted) { row.push(cell); rows.push(row); }
    return { rows: rows.filter((r) => r.some((c) => c !== "")), delim: d };
  }
  function toCsv(rows, delim = ",") {
    const need = new RegExp(`["\\n\\r${delim === "\t" ? "\\t" : delim.replace(/[\\\]^-]/g, "\\$&")}]`);
    return rows.map((r) => r.map((c) => {
      const s = String(c ?? "");
      return need.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(delim)).join("\n");
  }
  const delimName = (d) => (d === "\t" ? "tab" : d === "," ? "comma" : d === ";" ? "semicolon" : "pipe");
  // "12" "-3.5" "1e3" become numbers; "007", "1,5" and 17+ digit ids stay text so nothing is silently changed.
  function csvTyped(v) {
    if (/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,15})?(?:[eE][-+]?\d{1,3})?$/.test(v)) return Number(v);
    if (v === "true") return true;
    if (v === "false") return false;
    return v;
  }

  /* ---- YAML (block subset: mappings, sequences, scalars, flow [] {}, | and > blocks) */
  const YAML_RESERVED = /^(?:true|false|null|yes|no|on|off|y|n|~|\.inf|-\.inf|\.nan)$/i;
  function yamlNeedsQuote(s) {
    return s === "" || YAML_RESERVED.test(s) || /^[-+]?(?:\d|\.\d)/.test(s) || /^[-?:,[\]{}#&*!|>'"%@`\s]/.test(s)
      || /:\s|:$|\s#|\s$/.test(s) || /[\u0000-\u001f\u007f\u2028\u2029]/.test(s);
  }
  const yamlStr = (s) => (yamlNeedsQuote(s) ? JSON.stringify(s) : s);

  function toYaml(val, indent = 0) {
    const sp = "  ".repeat(indent);
    const isBox = (v) => v !== null && typeof v === "object" && Object.keys(v).length > 0;
    const scalar = (v) => {
      if (v === null || v === undefined) return "null";
      if (typeof v === "boolean" || typeof v === "number") return String(v);
      if (typeof v === "string") return yamlStr(v);
      return Array.isArray(v) ? "[]" : "{}";
    };
    if (!isBox(val)) return sp + scalar(val);
    if (Array.isArray(val)) {
      return val.map((item) => (isBox(item) ? `${sp}-\n${toYaml(item, indent + 1)}` : `${sp}- ${scalar(item)}`)).join("\n");
    }
    return Object.entries(val).map(([k, v]) => (isBox(v)
      ? `${sp}${yamlStr(k)}:\n${toYaml(v, indent + 1)}`
      : `${sp}${yamlStr(k)}: ${scalar(v)}`)).join("\n");
  }

  function yamlError(msg, lineNo) { return new ToolError(lineNo ? `YAML line ${lineNo}: ${msg}` : `YAML: ${msg}`, "E-YAML-PARSE"); }

  // Strip a trailing comment that is outside quotes.
  function yamlStripComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q) { if (q === "'" && s[i + 1] === "'") i++; else q = null; } else if (c === "\\" && q === '"') i++; }
      else if (c === '"' || c === "'") { if (i === 0 || /[\s[{,:-]/.test(s[i - 1])) q = c; }
      else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).replace(/\s+$/, "");
    }
    return s.replace(/\s+$/, "");
  }

  // Index of the ":" that separates a mapping key from its value, or -1.
  function yamlKeySplit(s) {
    let q = null, depth = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q) { if (q === "'" && s[i + 1] === "'") i++; else q = null; } else if (c === "\\" && q === '"') i++; continue; }
      if ((c === '"' || c === "'") && i === 0) { q = c; continue; }
      if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") depth--;
      else if (c === ":" && depth === 0 && (i + 1 === s.length || s[i + 1] === " ")) return i;
    }
    return -1;
  }

  function yamlFlow(src, lineNo) {
    let i = 0;
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    function val() {
      ws();
      const c = src[i];
      if (c === "[") {
        i++; const arr = [];
        for (;;) {
          ws();
          if (src[i] === "]") { i++; return arr; }
          arr.push(val()); ws();
          if (src[i] === ",") { i++; continue; }
          if (src[i] === "]") { i++; return arr; }
          throw yamlError("expected , or ] in flow sequence", lineNo);
        }
      }
      if (c === "{") {
        i++; const obj = {};
        for (;;) {
          ws();
          if (src[i] === "}") { i++; return obj; }
          const k = val(); ws();
          if (src[i] !== ":") throw yamlError("expected : in flow mapping", lineNo);
          i++;
          const v = val();
          obj[String(k)] = v; ws();
          if (src[i] === ",") { i++; continue; }
          if (src[i] === "}") { i++; return obj; }
          throw yamlError("expected , or } in flow mapping", lineNo);
        }
      }
      if (c === '"' || c === "'") {
        const start = i; i++;
        while (i < src.length && src[i] !== c) { if (c === '"' && src[i] === "\\") i++; else if (c === "'" && src[i] === "'" && src[i + 1] === "'") i++; i++; }
        if (i >= src.length) throw yamlError("unterminated quoted string", lineNo);
        i++;
        return yamlScalar(src.slice(start, i), lineNo);
      }
      const start = i;
      while (i < src.length && !/[,\]}]/.test(src[i]) && !(src[i] === ":" && (src[i + 1] === " " || /[,\]}]/.test(src[i + 1] || "")))) i++;
      return yamlScalar(src.slice(start, i).trim(), lineNo);
    }
    const out = val(); ws();
    if (i < src.length) throw yamlError("unexpected text after flow value", lineNo);
    return out;
  }

  function yamlScalar(s, lineNo) {
    if (s === "" || s === "~" || /^null$/i.test(s)) return null;
    if (s[0] === '"') {
      if (!s.endsWith('"') || s.length < 2) throw yamlError("unterminated double-quoted string", lineNo);
      try { return JSON.parse(s.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1").replace(/\\\//g, "/").replace(/\t/g, "\\t")); }
      catch { throw yamlError("bad escape in double-quoted string", lineNo); }
    }
    if (s[0] === "'") {
      if (!s.endsWith("'") || s.length < 2) throw yamlError("unterminated single-quoted string", lineNo);
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s[0] === "[" || s[0] === "{") return yamlFlow(s, lineNo);
    if (s[0] === "&" || s[0] === "*" || s.startsWith("!!") || s[0] === "!") throw yamlError("anchors, aliases and tags are not supported here; use the oxi CLI", lineNo);
    if (/^(?:true|false)$/i.test(s)) return s.toLowerCase() === "true";
    if (/^[-+]?(?:0|[1-9][\d_]*)$/.test(s)) { const n = Number(s.replace(/_/g, "")); return Number.isSafeInteger(n) ? n : s; }
    if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
    if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
    if (/^[-+]?(?:\d[\d_]*)?\.?\d*(?:[eE][-+]?\d+)?$/.test(s) && /\d/.test(s)) return Number(s.replace(/_/g, ""));
    if (/^[-+]?\.inf$/i.test(s) || /^\.nan$/i.test(s)) throw yamlError(`${s} has no JSON equivalent`, lineNo);
    return s;
  }

  function fromYaml(text) {
    const lines = [];
    text.replace(/^﻿/, "").split(/\r?\n/).forEach((raw, idx) => {
      if (/^ *\t/.test(raw) && raw.trim()) throw yamlError("tabs are not allowed for indentation", idx + 1);
      lines.push({ raw, no: idx + 1 });
    });
    let docs = 0;
    const items = [];
    for (const l of lines) {
      const t = l.raw.trim();
      if (t === "---" || t.startsWith("--- ")) { if (++docs > 1 && items.length) throw yamlError("multiple documents are not supported", l.no); continue; }
      if (t === "...") break;
      if (t.startsWith("%")) continue;
      items.push(l);
    }
    let p = 0;
    const indentOf = (s) => s.length - s.trimStart().length;
    const meaningful = () => { while (p < items.length && !yamlStripComment(items[p].raw).trim()) p++; return p < items.length; };

    function blockScalar(header, parentIndent) {
      const fold = header[0] === ">";
      const keep = header.includes("+"), strip = header.includes("-");
      const body = [];
      let ind = -1;
      while (p < items.length) {
        const raw = items[p].raw;
        if (!raw.trim()) { body.push(""); p++; continue; }
        const n = indentOf(raw);
        if (n <= parentIndent) break;
        if (ind < 0) ind = n;
        if (n < ind) break;
        body.push(raw.slice(ind)); p++;
      }
      if (ind < 0 && body.length === 0) return "";
      let trail = 0;
      while (body.length && body[body.length - 1] === "") { body.pop(); trail++; }
      let s;
      if (fold) {
        s = "";
        for (const ln of body) {
          if (ln === "") { s += "\n"; continue; }
          if (s && !s.endsWith("\n")) s += " ";
          s += ln;
        }
      } else s = body.join("\n");
      if (strip) return s;
      if (keep) return s + "\n".repeat(trail + 1);
      return body.length ? `${s}\n` : s;
    }

    function value(rest, indent, lineNo, inSeq) {
      const v = rest.trim();
      if (v === "") {
        if (!meaningful()) return null;
        const n = indentOf(items[p].raw);
        const t = items[p].raw.trim();
        if (n > indent || (!inSeq && n === indent && (t === "-" || t.startsWith("- ")))) return block(n);
        return null;
      }
      if (/^[|>][-+0-9]*$/.test(v)) return blockScalar(v, indent);
      return yamlScalar(v, lineNo);
    }

    function block(indent) {
      if (!meaningful()) return null;
      const first = yamlStripComment(items[p].raw).trim();
      if (first === "-" || first.startsWith("- ")) {
        const arr = [];
        while (meaningful()) {
          const l = items[p];
          const n = indentOf(l.raw);
          const t = yamlStripComment(l.raw).trim();
          if (n < indent) break;
          if (n > indent) throw yamlError("bad indentation", l.no);
          if (!(t === "-" || t.startsWith("- "))) break;
          p++;
          const rest = t === "-" ? "" : t.slice(2);
          const restTrim = rest.trim();
          if (restTrim && !/^[[{]/.test(restTrim) && (yamlKeySplit(restTrim) > 0 || restTrim === "-" || restTrim.startsWith("- "))) {
            // "- key: value" (or "- - x") starts a nested block whose other lines sit at the same column.
            const inner = n + 2 + (rest.length - rest.trimStart().length);
            p--; items[p] = { raw: " ".repeat(inner) + restTrim, no: l.no }; // replace the consumed line in place (splice made long lists quadratic)
            arr.push(block(inner));
          } else {
            arr.push(value(rest, n, l.no, true));
          }
        }
        return arr;
      }
      const obj = {};
      while (meaningful()) {
        const l = items[p];
        const n = indentOf(l.raw);
        const t = yamlStripComment(l.raw).trim();
        if (n < indent) break;
        if (n > indent) throw yamlError("bad indentation", l.no);
        if (t === "-" || t.startsWith("- ")) break;
        const k = yamlKeySplit(t);
        if (k < 0) {
          if (/^[[{]/.test(t) && indent === 0 && Object.keys(obj).length === 0) { p++; return yamlScalar(t, l.no); }
          throw yamlError(`expected "key: value", got "${t.slice(0, 40)}"`, l.no);
        }
        p++;
        const rawKey = t.slice(0, k).trim();
        const key = /^["']/.test(rawKey) ? String(yamlScalar(rawKey, l.no)) : rawKey;
        if (key === "<<") throw yamlError("merge keys (<<) are not supported", l.no);
        if (Object.prototype.hasOwnProperty.call(obj, key)) throw yamlError(`duplicate key "${key}"`, l.no);
        obj[key] = value(t.slice(k + 1), n, l.no);
      }
      return obj;
    }

    if (!meaningful()) return null;
    const firstLine = items[p];
    const firstT = yamlStripComment(firstLine.raw).trim();
    let result;
    if (yamlKeySplit(firstT) < 0 && !(firstT === "-" || firstT.startsWith("- "))) {
      // A bare scalar or flow document.
      p++;
      result = yamlScalar(firstT, firstLine.no);
    } else {
      result = block(indentOf(firstLine.raw));
    }
    if (meaningful()) throw yamlError("unexpected content (check the indentation)", items[p].no);
    return result;
  }

  /* ---- TOML 1.0 writer and reader */
  const tomlKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
  function tomlValue(v, path) {
    if (v === null || v === undefined) throw new ToolError(`TOML has no null: remove or fill "${path}"`);
    if (typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return v > 0 ? "inf" : v < 0 ? "-inf" : "nan";
      return Number.isInteger(v) && Math.abs(v) >= 1e21 ? v.toExponential() : String(v);
    }
    if (typeof v === "boolean") return String(v);
    if (Array.isArray(v)) return `[${v.map((x, i) => tomlValue(x, `${path}[${i}]`)).join(", ")}]`;
    return `{ ${Object.entries(v).map(([k, x]) => `${tomlKey(k)} = ${tomlValue(x, `${path}.${k}`)}`).join(", ")} }`;
  }
  function toToml(obj) {
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new ToolError("TOML needs a JSON object at the top level");
    const out = [];
    const isTable = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    const isTableArray = (v) => Array.isArray(v) && v.length > 0 && v.every(isTable);
    function emit(o, prefix) {
      const plain = [], tables = [], arrays = [];
      for (const [k, v] of Object.entries(o)) {
        if (isTable(v)) tables.push([k, v]);
        else if (isTableArray(v)) arrays.push([k, v]);
        else plain.push([k, v]);
      }
      const name = (k) => (prefix ? `${prefix}.${tomlKey(k)}` : tomlKey(k));
      for (const [k, v] of plain) out.push(`${tomlKey(k)} = ${tomlValue(v, prefix ? `${prefix}.${k}` : k)}`);
      for (const [k, v] of tables) { out.push("", `[${name(k)}]`); emit(v, name(k)); }
      for (const [k, v] of arrays) for (const item of v) { out.push("", `[[${name(k)}]]`); emit(item, name(k)); }
    }
    emit(obj, "");
    return out.join("\n").replace(/^\n+/, "");
  }

  function fromToml(src) {
    let i = 0, line = 1;
    const root = {};
    const defined = new Set();
    const err = (m) => new ToolError(`TOML line ${line}: ${m}`, "E-TOML-PARSE");
    const peek = () => src[i];
    const skipWs = () => { while (i < src.length && (src[i] === " " || src[i] === "\t")) i++; };
    const skipComment = () => { if (src[i] === "#") while (i < src.length && src[i] !== "\n") i++; };
    const skipNl = () => {
      for (;;) {
        skipWs(); skipComment();
        if (src[i] === "\r" && src[i + 1] === "\n") { i += 2; line++; }
        else if (src[i] === "\n") { i++; line++; }
        else return;
      }
    };
    const endOfLine = () => {
      skipWs(); skipComment();
      if (i < src.length && src[i] !== "\n" && !(src[i] === "\r" && src[i + 1] === "\n")) throw err(`unexpected "${src[i]}"`);
    };
    function basicString(multi) {
      let s = "";
      if (multi && src[i] === "\n") { i++; line++; } else if (multi && src.startsWith("\r\n", i)) { i += 2; line++; }
      for (;;) {
        if (i >= src.length) throw err("unterminated string");
        const c = src[i];
        if (c === '"') {
          if (!multi) { i++; return s; }
          let q = 0;
          while (src[i + q] === '"') q++;
          if (q >= 3) { if (q > 5) throw err("too many quotes"); s += '"'.repeat(q - 3); i += q; return s; }
          s += '"'.repeat(q); i += q; continue;
        }
        if (!multi && c === "\n") throw err("newline in string");
        if (c === "\\") {
          const e = src[i + 1];
          if (multi && (e === "\n" || e === " " || e === "\t" || e === "\r")) {
            i++; while (/[\s]/.test(src[i] || "")) { if (src[i] === "\n") line++; i++; } continue;
          }
          const map = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\u001b", '"': '"', "\\": "\\" };
          if (e in map) { s += map[e]; i += 2; continue; }
          if (e === "u" || e === "U" || e === "x") {
            const len = e === "u" ? 4 : e === "U" ? 8 : 2;
            const hex = src.slice(i + 2, i + 2 + len);
            if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) throw err("bad unicode escape");
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw err("bad unicode escape");
            s += String.fromCodePoint(cp); i += 2 + len; continue;
          }
          throw err(`bad escape \\${e}`);
        }
        if (c === "\n") line++;
        s += c; i++;
      }
    }
    function literalString(multi) {
      if (multi && src[i] === "\n") { i++; line++; } else if (multi && src.startsWith("\r\n", i)) { i += 2; line++; }
      const end = src.indexOf(multi ? "'''" : "'", i);
      if (end < 0) throw err("unterminated string");
      let close = multi ? 3 : 1;
      if (multi) { while (src[end + close] === "'" && close < 5) close++; }
      const s = src.slice(i, end) + "'".repeat(close - (multi ? 3 : 1));
      if (!multi && s.includes("\n")) throw err("newline in string");
      line += (s.match(/\n/g) || []).length;
      i = end + close;
      return s;
    }
    function key() {
      skipWs();
      const c = peek();
      if (c === '"') { i++; return basicString(false); }
      if (c === "'") { i++; return literalString(false); }
      const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 256));
      if (!m) throw err("expected a key");
      i += m[0].length;
      return m[0];
    }
    function dottedKey() {
      const parts = [key()];
      for (;;) { skipWs(); if (peek() !== ".") return parts; i++; parts.push(key()); }
    }
    function value() {
      skipWs();
      const c = peek();
      if (src.startsWith('"""', i)) { i += 3; return basicString(true); }
      if (src.startsWith("'''", i)) { i += 3; return literalString(true); }
      if (c === '"') { i++; return basicString(false); }
      if (c === "'") { i++; return literalString(false); }
      if (c === "[") {
        i++; const arr = [];
        for (;;) {
          skipNl();
          if (peek() === "]") { i++; return arr; }
          arr.push(value());
          skipNl();
          if (peek() === ",") { i++; continue; }
          if (peek() === "]") { i++; return arr; }
          throw err("expected , or ] in array");
        }
      }
      if (c === "{") {
        i++; const obj = {};
        skipWs();
        if (peek() === "}") { i++; return obj; }
        for (;;) {
          const ks = dottedKey(); skipWs();
          if (peek() !== "=") throw err("expected = in inline table");
          i++;
          setPath(obj, ks, value(), new Set());
          skipWs();
          if (peek() === ",") { i++; continue; }
          if (peek() === "}") { i++; return obj; }
          throw err("expected , or } in inline table");
        }
      }
      const m = /^[^\s,\]}#]+(?: \d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/.exec(src.slice(i, i + 128));
      if (!m) throw err("expected a value");
      const tok = m[0];
      i += tok.length;
      if (tok === "true") return true;
      if (tok === "false") return false;
      if (/^[+-]?(?:inf|nan)$/.test(tok)) throw err(`${tok} has no JSON equivalent`);
      if (/^\d{4}-\d{2}-\d{2}|^\d{2}:\d{2}/.test(tok)) return tok.replace(" ", "T");
      if (/^0x[0-9a-fA-F_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ""), 16);
      if (/^0o[0-7_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ""), 8);
      if (/^0b[01_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ""), 2);
      if (/^[+-]?(?:0|[1-9](?:_?\d)*)$/.test(tok)) {
        const n = Number(tok.replace(/_/g, ""));
        if (!Number.isSafeInteger(n)) throw err(`integer ${tok} is too large for JSON numbers`);
        return n;
      }
      if (/^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(tok)) return Number(tok.replace(/_/g, ""));
      throw err(`invalid value "${tok.slice(0, 40)}"`);
    }
    function setPath(obj, ks, v, frozen) {
      let o = obj;
      for (let k = 0; k < ks.length - 1; k++) {
        if (!Object.prototype.hasOwnProperty.call(o, ks[k])) o[ks[k]] = {};
        o = o[ks[k]];
        if (o === null || typeof o !== "object" || Array.isArray(o) || frozen.has(o)) throw err(`key "${ks.join(".")}" conflicts with an existing value`);
      }
      const last = ks[ks.length - 1];
      if (Object.prototype.hasOwnProperty.call(o, last)) throw err(`duplicate key "${ks.join(".")}"`);
      o[last] = v;
    }
    const inline = new Set();
    let cur = root;
    if (src.charCodeAt(0) === 0xfeff) i = 1;
    for (;;) {
      skipNl();
      if (i >= src.length) break;
      if (peek() === "[") {
        const arrayTable = src[i + 1] === "[";
        i += arrayTable ? 2 : 1;
        const ks = dottedKey(); skipWs();
        if (arrayTable ? !src.startsWith("]]", i) : peek() !== "]") throw err("unterminated table header");
        i += arrayTable ? 2 : 1;
        endOfLine();
        let o = root;
        for (let k = 0; k < ks.length - 1; k++) {
          if (!Object.prototype.hasOwnProperty.call(o, ks[k])) o[ks[k]] = {};
          o = o[ks[k]];
          if (Array.isArray(o)) o = o[o.length - 1];
          if (o === null || typeof o !== "object" || inline.has(o)) throw err(`table [${ks.join(".")}] conflicts with a value`);
        }
        const last = ks[ks.length - 1];
        const full = ks.join("\u0000");
        if (arrayTable) {
          if (!Object.prototype.hasOwnProperty.call(o, last)) o[last] = [];
          if (!Array.isArray(o[last])) throw err(`[[${ks.join(".")}]] conflicts with a value`);
          cur = {}; o[last].push(cur);
        } else {
          if (defined.has(full)) throw err(`table [${ks.join(".")}] is defined twice`);
          defined.add(full);
          if (!Object.prototype.hasOwnProperty.call(o, last)) o[last] = {};
          cur = o[last];
          if (cur === null || typeof cur !== "object" || Array.isArray(cur) || inline.has(cur)) throw err(`table [${ks.join(".")}] conflicts with a value`);
        }
        continue;
      }
      const ks = dottedKey(); skipWs();
      if (peek() !== "=") throw err("expected =");
      i++;
      const v = value();
      if (v && typeof v === "object" && !Array.isArray(v)) inline.add(v);
      setPath(cur, ks, v, inline);
      endOfLine();
    }
    return root;
  }


  /* ---- JSON helpers */
  function parseJson(text, label = "JSON") {
    try { return JSON.parse(text); } catch (err) {
      fail(`This is not valid ${label}: ${String(err.message || err).replace(/^JSON\.parse: /, "").slice(0, 180)}`, "E-JSON-PARSE");
    }
    return undefined;
  }
  // Re-indent without touching any token: no number rounding, no dropped duplicate keys.
  // indent: a number of spaces, a string such as "\t", or 0 to minify.
  function reformatJson(text, indent) {
    parseJson(text); // validates and gives the browser's error message
    const unit = typeof indent === "string" ? indent : " ".repeat(indent);
    const out = [];
    const pad = (n) => (unit ? `\n${unit.repeat(n)}` : "");
    let depth = 0, i = 0;
    const s = text.replace(/^﻿/, "");
    while (i < s.length) {
      const c = s[i];
      if (c === " " || c === "\n" || c === "\r" || c === "\t") { i++; continue; }
      if (c === '"') {
        let j = i + 1;
        while (s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
        out.push(s.slice(i, j + 1)); i = j + 1; continue;
      }
      if (c === "{" || c === "[") {
        let j = i + 1;
        while (j < s.length && /\s/.test(s[j])) j++;
        if (s[j] === (c === "{" ? "}" : "]")) { out.push(c + s[j]); i = j + 1; continue; }
        depth++; out.push(c + pad(depth)); i++; continue;
      }
      if (c === "}" || c === "]") { depth--; out.push(pad(depth) + c); i++; continue; }
      if (c === ",") { out.push(`,${pad(depth)}`); i++; continue; }
      if (c === ":") { out.push(unit ? ": " : ":"); i++; continue; }
      let j = i;
      while (j < s.length && !/[\s,:{}[\]"]/.test(s[j])) j++;
      out.push(s.slice(i, j)); i = j;
    }
    return out.join("");
  }
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // JSONPath subset: $, .key, ['key'], [n], [-n], [*], .*, ..key, ..*, [a:b], [?(@.x > 1 && @.y)]
  function compileFilter(src) {
    const toks = [];
    const rx = /\s+|(@)|(\.[A-Za-z_$][\w$-]*)|\[\s*'((?:[^'\\]|\\.)*)'\s*\]|\[\s*"((?:[^"\\]|\\.)*)"\s*\]|\[\s*(\d+)\s*\]|(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(true|false|null)\b|(==|!=|<=|>=|&&|\|\||[<>!()])/gy;
    let m, last = 0;
    while (last < src.length && (m = rx.exec(src))) {
      last = rx.lastIndex;
      if (m[0].trim() === "") continue;
      if (m[1]) toks.push({ k: "at" });
      else if (m[2]) toks.push({ k: "key", v: m[2].slice(1) });
      else if (m[3] !== undefined) toks.push({ k: "key", v: m[3].replace(/\\(.)/g, "$1") });
      else if (m[4] !== undefined) toks.push({ k: "key", v: JSON.parse(`"${m[4]}"`) });
      else if (m[5] !== undefined) toks.push({ k: "idx", v: Number(m[5]) });
      else if (m[6] !== undefined) toks.push({ k: "lit", v: Number(m[6]) });
      else if (m[7] !== undefined) toks.push({ k: "lit", v: m[7].replace(/\\(.)/g, "$1") });
      else if (m[8] !== undefined) toks.push({ k: "lit", v: JSON.parse(`"${m[8]}"`) });
      else if (m[9]) toks.push({ k: "lit", v: m[9] === "true" ? true : m[9] === "false" ? false : null });
      else toks.push({ k: "op", v: m[10] });
    }
    if (last !== src.length) fail(`Cannot read the filter near "${src.slice(last, last + 16)}"`, "E-JSONPATH-FILTER");
    let p = 0;
    const peekOp = (...ops) => toks[p] && toks[p].k === "op" && ops.includes(toks[p].v);
    function operand() {
      const t = toks[p];
      if (!t) fail("The filter ends too early", "E-JSONPATH-FILTER");
      if (t.k === "lit") { p++; return () => t.v; }
      if (t.k === "op" && t.v === "(") { p++; const e = orExpr(); if (!peekOp(")")) fail("Missing ) in the filter", "E-JSONPATH-FILTER"); p++; return e; }
      if (t.k === "op" && t.v === "!") { p++; const e = operand(); return (n) => !e(n); }
      if (t.k !== "at") fail("A filter compares @ paths such as @.price < 10", "E-JSONPATH-FILTER");
      p++;
      const path = [];
      while (toks[p] && (toks[p].k === "key" || toks[p].k === "idx")) path.push(toks[p++].v);
      return (n) => { let v = n; for (const k of path) { if (v === null || typeof v !== "object" || !hasOwn(v, k)) return undefined; v = v[k]; } return v; };
    }
    function cmp() {
      const l = operand();
      if (!peekOp("==", "!=", "<", ">", "<=", ">=")) return l;
      const op = toks[p++].v;
      const r = operand();
      return (n) => {
        const a = l(n), b = r(n);
        if (op === "==") return a === b;
        if (op === "!=") return a !== b;
        if (typeof a !== typeof b || (typeof a !== "number" && typeof a !== "string")) return false;
        return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
      };
    }
    function andExpr() { let l = cmp(); while (peekOp("&&")) { p++; const a = l, r = cmp(); l = (n) => Boolean(a(n)) && Boolean(r(n)); } return l; }
    function orExpr() { let l = andExpr(); while (peekOp("||")) { p++; const a = l, r = andExpr(); l = (n) => Boolean(a(n)) || Boolean(r(n)); } return l; }
    const f = orExpr();
    if (p < toks.length) fail("Unexpected text at the end of the filter", "E-JSONPATH-FILTER");
    return (n) => { const v = f(n); return v !== undefined && v !== false && v !== null; };
  }
  function jsonPath(data, expr) {
    let s = expr.trim();
    if (!s.startsWith("$")) fail("A JSONPath starts with $, for example $.items[*].name", "E-JSONPATH-SYNTAX");
    s = s.slice(1);
    let cur = [data];
    const isBox = (x) => x !== null && typeof x === "object";
    const kids = (x) => (Array.isArray(x) ? x : isBox(x) ? Object.values(x) : []);
    const descend = (x, acc = []) => { acc.push(x); for (const k of kids(x)) descend(k, acc); return acc; };
    const pick = (name) => (x) => (isBox(x) && !Array.isArray(x) && hasOwn(x, name) ? [x[name]] : []);
    let i = 0;
    while (i < s.length) {
      const rest = s.slice(i, i + 4096);
      let m;
      if ((m = /^\.\.(\*|[A-Za-z_$][\w$-]*)/.exec(rest))) {
        const all = cur.flatMap((x) => descend(x));
        cur = m[1] === "*" ? all.flatMap((x) => kids(x)) : all.flatMap(pick(m[1]));
      } else if ((m = /^\.\*/.exec(rest)) || (m = /^\[\*\]/.exec(rest))) {
        cur = cur.flatMap(kids);
      } else if ((m = /^\.([A-Za-z_$][\w$-]*)/.exec(rest))) {
        cur = cur.flatMap(pick(m[1]));
      } else if ((m = /^\[\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*\]/.exec(rest))) {
        cur = cur.flatMap(pick(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : JSON.parse(`"${m[2]}"`)));
      } else if ((m = /^\[\s*(-?\d+)\s*\]/.exec(rest))) {
        const n = Number(m[1]);
        cur = cur.flatMap((x) => (Array.isArray(x) && n < x.length && n >= -x.length ? [x.at(n)] : []));
      } else if ((m = /^\[\s*(-?\d*)\s*:\s*(-?\d*)\s*\]/.exec(rest))) {
        cur = cur.flatMap((x) => (Array.isArray(x) ? x.slice(m[1] === "" ? 0 : Number(m[1]), m[2] === "" ? undefined : Number(m[2])) : []));
      } else if (rest.startsWith("[?(")) {
        let depth = 0, q = null, end = -1;
        for (let k = 2; k < rest.length; k++) {
          const c = rest[k];
          if (q) { if (c === "\\") k++; else if (c === q) q = null; continue; }
          if (c === "'" || c === '"') q = c;
          else if (c === "(") depth++;
          else if (c === ")") { depth--; if (depth === 0 && rest[k + 1] === "]") { end = k; break; } }
        }
        if (end < 0) fail("The filter [?( … )] is not closed", "E-JSONPATH-FILTER");
        const test = compileFilter(rest.slice(3, end));
        cur = cur.flatMap((x) => kids(x).filter(test));
        m = { 0: rest.slice(0, end + 2) };
      } else {
        fail(`Unsupported JSONPath syntax at "${rest.slice(0, 20)}". Supported: .key ['key'] [n] [*] .. [a:b] [?(@.x > 1)]`, "E-JSONPATH-SYNTAX");
      }
      i += m[0].length;
    }
    return cur;
  }

  function jsonDiff(a, b, o = {}) {
    const out = [];
    const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
    const keyPath = (p, k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? `${p}.${k}` : `${p}[${JSON.stringify(k)}]`);
    const walk = (x, y, p, depth) => {
      if (depth > 400) fail("The documents are nested too deeply to compare.", "E-JSON-DEPTH");
      const tx = typeOf(x), ty = typeOf(y);
      if (tx !== ty) { out.push({ t: "chg", path: p, a: x, b: y }); return; }
      if (tx === "object") {
        for (const k of Object.keys(x)) {
          if (!hasOwn(y, k)) out.push({ t: "del", path: keyPath(p, k), a: x[k] });
          else walk(x[k], y[k], keyPath(p, k), depth + 1);
        }
        for (const k of Object.keys(y)) if (!hasOwn(x, k)) out.push({ t: "add", path: keyPath(p, k), b: y[k] });
      } else if (tx === "array") {
        if (o.arrays === "set") {
          const left = new Map();
          for (const v of y) { const s = JSON.stringify(v); left.set(s, (left.get(s) || 0) + 1); }
          const gone = [];
          for (const v of x) { const s = JSON.stringify(v); if (left.get(s) > 0) left.set(s, left.get(s) - 1); else gone.push(v); }
          for (const v of gone) out.push({ t: "del", path: `${p}[]`, a: v });
          for (const v of y) { const s = JSON.stringify(v); if (left.get(s) > 0) { left.set(s, left.get(s) - 1); out.push({ t: "add", path: `${p}[]`, b: v }); } }
        } else {
          const n = Math.max(x.length, y.length);
          for (let i = 0; i < n; i++) {
            if (i >= y.length) out.push({ t: "del", path: `${p}[${i}]`, a: x[i] });
            else if (i >= x.length) out.push({ t: "add", path: `${p}[${i}]`, b: y[i] });
            else walk(x[i], y[i], `${p}[${i}]`, depth + 1);
          }
        }
      } else if (x !== y) out.push({ t: "chg", path: p, a: x, b: y });
    };
    walk(a, b, "$", 0);
    return out;
  }
  const brief = (v) => { const s = JSON.stringify(v); return s === undefined ? "undefined" : s.length > 90 ? `${s.slice(0, 87)}…` : s; };

  // Sequence diff on arbitrary tokens (lines or words), with an exact LCS for ordinary inputs and a
  // linear-time resynchronising scan for huge ones. key() lets callers ignore case or whitespace.
  function diffSeq(A, B, key) {
    const ka = key ? A.map(key) : A, kb = key ? B.map(key) : B;
    const out = [];
    let lo = 0;
    while (lo < A.length && lo < B.length && ka[lo] === kb[lo]) { out.push({ t: "eq", v: A[lo], w: B[lo] }); lo++; }
    let ea = A.length, eb = B.length;
    const tail = [];
    while (ea > lo && eb > lo && ka[ea - 1] === kb[eb - 1]) { ea--; eb--; tail.push({ t: "eq", v: A[ea], w: B[eb] }); }
    tail.reverse();
    const n = ea - lo, m = eb - lo;
    if (n * m <= 4_000_000) {
      const w = m + 1;
      const L = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        L[i * w + j] = ka[lo + i] === kb[lo + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
      }
      let i = 0, j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && ka[lo + i] === kb[lo + j]) { out.push({ t: "eq", v: A[lo + i], w: B[lo + j] }); i++; j++; }
        else if (i < n && (j >= m || L[(i + 1) * w + j] >= L[i * w + j + 1])) { out.push({ t: "del", v: A[lo + i] }); i++; }
        else { out.push({ t: "add", v: B[lo + j] }); j++; }
      }
    } else {
      const index = (arr, from, to) => { const mp = new Map(); for (let k = from; k < to; k++) { const l = mp.get(arr[k]); if (l) l.push(k); else mp.set(arr[k], [k]); } return mp; };
      const posA = index(ka, lo, ea), posB = index(kb, lo, eb);
      const next = (mp, k, from) => {
        const l = mp.get(k);
        if (!l) return -1;
        let a = 0, z = l.length;
        while (a < z) { const mid = (a + z) >> 1; if (l[mid] < from) a = mid + 1; else z = mid; }
        return a < l.length ? l[a] : -1;
      };
      let i = lo, j = lo;
      while (i < ea || j < eb) {
        if (i < ea && j < eb && ka[i] === kb[j]) { out.push({ t: "eq", v: A[i], w: B[j] }); i++; j++; }
        else if (i >= ea) { out.push({ t: "add", v: B[j++] }); }
        else if (j >= eb) { out.push({ t: "del", v: A[i++] }); }
        else {
          const nb = next(posB, ka[i], j), na = next(posA, kb[j], i);
          if (nb < 0) out.push({ t: "del", v: A[i++] });
          else if (na < 0) out.push({ t: "add", v: B[j++] });
          else if (nb - j <= na - i) { while (j < nb) out.push({ t: "add", v: B[j++] }); }
          else { while (i < na) out.push({ t: "del", v: A[i++] }); }
        }
      }
    }
    for (const t of tail) out.push(t);
    return out;
  }

  function flattenObj(obj, prefix = "", out = {}) {
    const keyPart = (k) => (/^[A-Za-z_$][\w$-]*$/.test(k) ? (prefix ? `${prefix}.${k}` : k) : `${prefix}[${JSON.stringify(k)}]`);
    if (obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).length) {
      for (const [k, v] of Object.entries(obj)) flattenObj(v, keyPart(k), out);
    } else if (Array.isArray(obj) && obj.length) {
      obj.forEach((v, i) => flattenObj(v, `${prefix}[${i}]`, out));
    } else {
      out[prefix || "value"] = obj;
    }
    return out;
  }

  function unflattenObj(flat) {
    if (!flat || typeof flat !== "object" || Array.isArray(flat)) throw new ToolError("Unflatten needs a flat JSON object of path → value");
    let root;
    for (const [path, v] of Object.entries(flat)) {
      const parts = [];
      const rx = /(?:^|\.)([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/gy;
      let m, last = 0;
      while (last < path.length && (m = rx.exec(path))) {
        parts.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? Number(m[2]) : JSON.parse(m[3]));
        last = rx.lastIndex;
      }
      if (last !== path.length || !parts.length) throw new ToolError(`Cannot read the path "${path}"`);
      if (root === undefined) root = typeof parts[0] === "number" ? [] : {};
      let o = root;
      for (let k = 0; k < parts.length; k++) {
        const p = parts[k];
        if ((typeof p === "number") !== Array.isArray(o)) throw new ToolError(`Path "${path}" mixes array and object`);
        if (k === parts.length - 1) { o[p] = v; break; }
        if (o[p] === undefined) o[p] = typeof parts[k + 1] === "number" ? [] : {};
        o = o[p];
        if (o === null || typeof o !== "object") throw new ToolError(`Path "${path}" conflicts with a value`);
      }
    }
    return root === undefined ? {} : root;
  }

  // JSONPath subset: $, .key, ['key'], [n], [-n], [*], .*, ..key, ..*, [a:b]
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    }
    return v;
  }

  // Line diff from a longest-common-subsequence table; falls back to a greedy scan for huge inputs.

  /* ---- text helpers */
  const LINE_SPLIT = /\r\n|\r|\n/;
  const SLUG_MAP = { ß: "ss", æ: "ae", Æ: "ae", ø: "o", Ø: "o", œ: "oe", Œ: "oe", đ: "d", Đ: "d", ł: "l", Ł: "l", þ: "th", Þ: "th", ð: "d", Ð: "d", ı: "i", "&": " and " };
  function slugify(s, sep, lower) {
    let t = s.replace(/[ßæÆøØœŒđĐłŁþÞðÐı&]/g, (c) => SLUG_MAP[c]).normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’`]/g, "");
    if (lower) t = t.toLowerCase();
    t = t.replace(/[^A-Za-z0-9]+/g, sep);
    const e = sep.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
    return t.replace(new RegExp(`^(?:${e})+|(?:${e})+$`, "g"), "");
  }
  const SMALL_WORDS = new Set("a an and as at but by for in nor of on or per the to up via vs".split(" "));
  function identWords(s) {
    return s.trim().replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  }
  function caseVariants(s) {
    const words = identWords(s);
    const cap = (w) => { const [f, ...r] = [...w]; return f.toUpperCase() + r.join("").toLowerCase(); };
    const lowerAll = s.toLowerCase();
    const title = lowerAll.replace(/(^|[\s"'(\[{“‘—-])(\p{L}[\p{L}\p{M}'’]*)/gu, (m0, p, w) => p + w[0].toUpperCase() + w.slice(1));
    // AP-style: small words stay lower case unless first or last in the line.
    const titleSmart = lowerAll.split("\n").map((ln) => {
      const parts = ln.split(/(\s+)/);
      const idx = parts.map((p, i) => (/\S/.test(p) ? i : -1)).filter((i) => i >= 0);
      return parts.map((p, i) => {
        if (!/\S/.test(p)) return p;
        const first = i === idx[0], last = i === idx[idx.length - 1];
        const bare = p.replace(/[^\p{L}]/gu, "");
        if (!first && !last && SMALL_WORDS.has(bare)) return p;
        return p.replace(/\p{L}/u, (c) => c.toUpperCase());
      }).join("");
    }).join("\n");
    const sentence = lowerAll.replace(/(^\s*|[.!?]\s+|\n\s*)(\p{L})/gu, (m0, p, c) => p + c.toUpperCase()).replace(/\bi\b/g, "I");
    const alt = [...s].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join("");
    const inv = [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join("");
    return [
      ["UPPERCASE", s.toUpperCase(), false],
      ["lowercase", lowerAll, false],
      ["Title Case", titleSmart, false],
      ["Capitalize Every Word", title, false],
      ["Sentence case", sentence, false],
      ["camelCase", words.map((w, i) => (i ? cap(w) : w.toLowerCase())).join(""), true],
      ["PascalCase", words.map(cap).join(""), true],
      ["snake_case", words.map((w) => w.toLowerCase()).join("_"), true],
      ["kebab-case", words.map((w) => w.toLowerCase()).join("-"), true],
      ["CONSTANT_CASE", words.map((w) => w.toUpperCase()).join("_"), true],
      ["dot.case", words.map((w) => w.toLowerCase()).join("."), true],
      ["Train-Case", words.map(cap).join("-"), true],
      ["aLtErNaTiNg", alt, false],
      ["InVeRsE", inv, false],
    ];
  }

  function countText(s, o) {
    const hasCjk = /[぀-ヿ㐀-鿿가-힯]/.test(s);
    const wordSeg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;
    let wordList;
    if (hasCjk && wordSeg) wordList = [...wordSeg.segment(s)].filter((x) => x.isWordLike).map((x) => x.segment);
    else wordList = (s.match(/\S+/g) || []).filter((w) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(w));
    const words = wordList.length;
    const lines = s ? s.split(LINE_SPLIT).length - (/(\r\n|\r|\n)$/.test(s) ? 1 : 0) : 0;
    const gseg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
    let chars = 0, noSpace = 0;
    if (gseg && s.length < 3_000_000) { for (const g of gseg.segment(s)) { chars++; if (!/^\s+$/.test(g.segment)) noSpace++; } }
    else { for (const c of s) { chars++; if (!/\s/.test(c)) noSpace++; } }
    const sseg = typeof Intl !== "undefined" && Intl.Segmenter && s.length < 3_000_000 ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;
    const sentences = sseg ? [...sseg.segment(s)].filter((x) => /[\p{L}\p{N}]/u.test(x.segment)).length : (s.match(/[^.!?]+[.!?]+(\s|$)/g) || []).length || (words ? 1 : 0);
    const paragraphs = s.split(/\n\s*\n/).filter((p) => p.trim()).length;
    const freq = new Map();
    let letters = 0;
    for (const w of wordList) {
      const k = w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (k) { freq.set(k, (freq.get(k) || 0) + 1); }
      letters += [...w.replace(/[^\p{L}\p{N}]/gu, "")].length;
    }
    const top = [...freq].filter(([k]) => k.length > 2 || /\d/.test(k)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
    const t = (wpm) => {
      if (!words) return "0 sec";
      const sec = Math.round((words / wpm) * 60);
      return sec < 60 ? `${Math.max(1, sec)} sec` : sec < 3600 ? `${Math.floor(sec / 60)} min ${sec % 60} sec` : `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min`;
    };
    return {
      words, chars, noSpace, lines, sentences, paragraphs, bytes: utf8Len(s), unique: freq.size,
      avg: words ? Math.round((letters / words) * 10) / 10 : 0,
      reading: t(o.read || 230), speaking: t(o.speak || 130), top,
    };
  }

  // Text → hex/binary/… and back.
  function textCodes(s) {
    const bytes = new TextEncoder().encode(s);
    const arr = Array.from(bytes);
    // Accented letters with their own code (É ..-..) use it; others fall back to the plain letter (Ő → O).
    const morseOf = (c) => MORSE[c] || MORSE[c.normalize("NFD").replace(/[\u0300-\u036f]/g, "")] || "";
    const unknown = [...new Set([...s.toUpperCase()].filter((c) => !/\s/.test(c) && !morseOf(c)))];
    const morse = s.trim().toUpperCase().split(/\s+/).filter(Boolean).map((w) => [...w].map(morseOf).filter(Boolean).join(" ")).join(" / ");
    return {
      bytes: arr.length,
      sections: [
        ["Hex", arr.map((b) => hex2(b)).join(" ")],
        ["Binary", arr.map((b) => b.toString(2).padStart(8, "0")).join(" ")],
        ["Decimal", arr.join(" ")],
        ["Octal", arr.map((b) => b.toString(8).padStart(3, "0")).join(" ")],
        ["Morse", morse],
      ],
      unknown,
    };
  }
  function codesToText(s, dir) {
    if (dir === "morse") {
      const words = s.trim().split(/\s*(?:\/|\||\s{3,}|\n)\s*/).filter(Boolean);
      const bad = [];
      const text = words.map((w) => w.split(/\s+/).map((code) => {
        const c = MORSE_REV[code.replace(/[·•]/g, ".").replace(/[–—_−]/g, "-")];
        if (!c) bad.push(code);
        return c || "?";
      }).join("")).join(" ");
      return { text, warn: bad.length ? `Unknown Morse sequence(s): ${[...new Set(bad)].slice(0, 8).join(" ")}` : "" };
    }
    const base = { hex: 16, bin: 2, dec: 10, oct: 8 }[dir];
    let toks;
    if (dir === "hex") {
      const clean = s.replace(/0x/gi, "").replace(/[\s,:;-]+/g, " ").trim();
      toks = clean.includes(" ") ? clean.split(" ") : clean.match(/.{1,2}/g) || [];
      if (toks.some((t) => t.length > 2)) toks = clean.replace(/ /g, "").match(/.{1,2}/g) || [];
    } else if (dir === "bin") {
      const clean = s.replace(/0b/gi, "").replace(/[\s,]+/g, " ").trim();
      toks = clean.includes(" ") ? clean.split(" ") : clean.match(/.{1,8}/g) || [];
    } else toks = s.trim().split(/[\s,;]+/).filter(Boolean);
    const re = { 16: /^[0-9a-f]{1,2}$/i, 2: /^[01]{1,8}$/, 10: /^\d{1,3}$/, 8: /^[0-7]{1,3}$/ }[base];
    const bytes = toks.map((t) => {
      const v = parseInt(t, base);
      if (!re.test(t) || v > 255) fail(`"${t.slice(0, 20)}" is not a ${{ 16: "hex", 2: "binary", 10: "decimal", 8: "octal" }[base]} byte (0 to 255).`, "E-ENCODING-BYTE");
      return v;
    });
    try { return { text: utf8Strict(new Uint8Array(bytes)), warn: "", count: bytes.length }; }
    catch { return { text: new TextDecoder("latin1").decode(new Uint8Array(bytes)), warn: "These bytes are not valid UTF-8, so they are shown as Latin-1.", count: bytes.length }; }
  }

  /* Text extraction. */
  function extractAll(s, kinds, unique) {
    const out = [];
    const take = (arr, ci) => {
      if (!unique) return arr;
      if (!ci) return [...new Set(arr)];
      const seen = new Set();
      return arr.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    };
    if (kinds.emails) out.push(["Emails", take(s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) || [], true)]);
    if (kinds.urls) {
      out.push(["URLs", take((s.match(/\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi) || []).map((u) => {
        let v = u.replace(/[.,;:!?'"]+$/, "");
        while (/[)\]}]$/.test(v) && (v.match(/[([{]/g) || []).length < (v.match(/[)\]}]/g) || []).length) v = v.slice(0, -1).replace(/[.,;:!?]+$/, "");
        return v;
      }))]);
    }
    if (kinds.hashtags) out.push(["Hashtags", take([...s.matchAll(/(^|[^\p{L}\p{N}_&#/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu)].map((m) => `#${m[2]}`), true)]);
    if (kinds.mentions) out.push(["Mentions", take([...s.matchAll(/(^|[^\p{L}\p{N}_@.])@([A-Za-z0-9_]{1,30})\b(?!@)/gu)].map((m) => `@${m[2]}`), true)]);
    if (kinds.ips) out.push(["IPv4 addresses", take((s.match(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g) || []))]);
    if (kinds.numbers) {
      const stripped = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|\b(?:https?:\/\/|www\.)\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b/gi, " ");
      out.push(["Numbers", take(stripped.match(/(?<![\p{L}\d.])[-+]?\d+(?:[.,]\d+)*(?![\p{L}\d])/gu) || [])]);
    }
    return out;
  }

  // Mathematical alphanumeric styles; holes in the Unicode block are filled from Letterlike Symbols.
  const FANCY = {
    Bold: { U: 0x1d400, L: 0x1d41a, D: 0x1d7ce },
    Italic: { U: 0x1d434, L: 0x1d44e, X: { h: 0x210e } },
    "Bold italic": { U: 0x1d468, L: 0x1d482 },
    Script: { U: 0x1d49c, L: 0x1d4b6, X: { B: 0x212c, E: 0x2130, F: 0x2131, H: 0x210b, I: 0x2110, L: 0x2112, M: 0x2133, R: 0x211b, e: 0x212f, g: 0x210a, o: 0x2134 } },
    "Bold script": { U: 0x1d4d0, L: 0x1d4ea },
    Fraktur: { U: 0x1d504, L: 0x1d51e, X: { C: 0x212d, H: 0x210c, I: 0x2111, R: 0x211c, Z: 0x2128 } },
    "Bold fraktur": { U: 0x1d56c, L: 0x1d586 },
    "Double-struck": { U: 0x1d538, L: 0x1d552, D: 0x1d7d8, X: { C: 0x2102, H: 0x210d, N: 0x2115, P: 0x2119, Q: 0x211a, R: 0x211d, Z: 0x2124 } },
    "Sans-serif": { U: 0x1d5a0, L: 0x1d5ba, D: 0x1d7e2 },
    "Sans bold": { U: 0x1d5d4, L: 0x1d5ee, D: 0x1d7ec },
    "Sans italic": { U: 0x1d608, L: 0x1d622 },
    "Sans bold italic": { U: 0x1d63c, L: 0x1d656 },
    Monospace: { U: 0x1d670, L: 0x1d68a, D: 0x1d7f6 },
    Circled: { U: 0x24b6, L: 0x24d0, D1: 0x2460, D0: 0x24ea },
    Fullwidth: { full: true },
    "Small caps": { map: "ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ" },
    Strikethrough: { mark: "̶" },
    Underline: { mark: "̲" },
    "Upside down": { flip: true },
  };
  const FLIP_FROM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,!?'\"()[]{}<>&_;";
  const FLIP_TO = ["ɐ", "q", "ɔ", "p", "ǝ", "ɟ", "ƃ", "ɥ", "ᴉ", "ɾ", "ʞ", "l", "ɯ", "u", "o", "d", "b", "ɹ", "s", "ʇ", "n", "ʌ", "ʍ", "x", "ʎ", "z",
    "∀", "q", "Ɔ", "p", "Ǝ", "Ⅎ", "פ", "H", "I", "ſ", "ʞ", "˥", "W", "N", "O", "Ԁ", "Q", "ɹ", "S", "┴", "∩", "Λ", "M", "X", "⅄", "Z",
    "0", "Ɩ", "ᄅ", "Ɛ", "ㄣ", "ϛ", "9", "ㄥ", "8", "6", "˙", "'", "¡", "¿", ",", "„", ")", "(", "]", "[", "}", "{", ">", "<", "⅋", "‾", "؛"];
  function fancyText(s, st) {
    const chars = [...s];
    if (st.flip) return chars.map((c) => { const i = FLIP_FROM.indexOf(c); return i >= 0 ? FLIP_TO[i] : c; }).reverse().join("");
    return chars.map((c) => {
      if (st.mark) return /\s/.test(c) ? c : c + st.mark;
      if (st.full) { const code = c.codePointAt(0); return code === 32 ? "　" : code > 32 && code < 127 ? String.fromCodePoint(code + 0xfee0) : c; }
      if (st.map) { const i = c.toLowerCase().charCodeAt(0) - 97; return c.length === 1 && i >= 0 && i < 26 ? st.map[i] : c; }
      if (st.X && st.X[c]) return String.fromCodePoint(st.X[c]);
      const code = c.codePointAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(st.U + code - 65);
      if (code >= 97 && code <= 122) return String.fromCodePoint(st.L + code - 97);
      if (st.D && code >= 48 && code <= 57) return String.fromCodePoint(st.D + code - 48);
      if (st.D1 && code >= 49 && code <= 57) return String.fromCodePoint(st.D1 + code - 49);
      if (st.D0 && code === 48) return String.fromCodePoint(st.D0);
      return c;
    }).join("");
  }

  /* Checksums that WebCrypto does not offer. */
  function md5(u8) {
    const K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    const n = u8.length, total = (((n + 8) >>> 6) + 1) << 6;
    const buf = new Uint8Array(total);
    buf.set(u8); buf[n] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, (n << 3) >>> 0, true);
    dv.setUint32(total - 4, Math.floor(n / 536870912), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const M = new Uint32Array(16);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
        else { F = C ^ (B | ~D); g = (7 * i) & 15; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        const s = S[((i >> 4) << 2) | (i & 3)];
        B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16), ov = new DataView(out.buffer);
    ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
    return bytesHex(out);
  }
  let crcTable = null;
  function crc32(u8) {
    if (!crcTable) { crcTable = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; } }
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
  }

  // Luhn check for card numbers.
  function luhnOk(digits) {
    let sum = 0, dbl = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = digits.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d; dbl = !dbl;
    }
    return sum % 10 === 0;
  }
  function redactText(s, o) {
    const counts = {};
    const tag = (kind, repl) => (m0) => {
      counts[kind] = (counts[kind] || 0) + 1;
      if (o.style === "block") return "█".repeat(Math.min(12, Math.max(4, m0.length)));
      if (o.style === "stars") return "*".repeat(Math.min(12, Math.max(4, m0.length)));
      return `[REDACTED:${repl}]`;
    };
    let t = s;
    if (o.emails) t = t.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, tag("emails", "EMAIL"));
    if (o.cards) {
      t = t.replace(/(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g, (m0) => {
        const d = m0.replace(/\D/g, "");
        if (d.length < 13 || d.length > 19 || (!o.anyCard && !luhnOk(d))) return m0;
        return tag("cards", "CARD")(m0);
      });
    }
    if (o.ssn) t = t.replace(/\b\d{3}-\d{2}-\d{4}\b/g, tag("ssn", "SSN"));
    if (o.phones) {
      t = t.replace(/\+\d[\d\s().-]{6,20}\d/g, (m0) => { const d = m0.replace(/\D/g, "").length; return d < 8 || d > 15 ? m0 : tag("phones", "PHONE")(m0); });
      t = t.replace(/(?<![\d.])(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\d-])/g, tag("phones", "PHONE"));
    }
    if (o.ips) t = t.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, tag("ips", "IP"));
    if (o.custom) {
      for (const w of o.custom.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean)) {
        const rx = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        t = t.replace(rx, tag("custom", "TEXT"));
      }
    }
    return { text: t, counts };
  }

  // Link cleaning.
  const TRACKER = /^(?:utm_[a-z0-9_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|igsh|ref_src|yclid|twclid|ttclid|li_fat_id|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|vero_conv|_ga|_gl|epik|s_cid|wickedid|rb_clickid|spm|si)$/i;
  function cleanLink(raw, extra) {
    const m = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(raw);
    const removed = [];
    const kept = (m[2] || "").split("&").filter((p) => {
      if (!p) return false;
      let k = p.split("=")[0];
      try { k = decodeURIComponent(k.replace(/\+/g, " ")); } catch { /* keep raw */ }
      if (TRACKER.test(k) || extra.includes(k.toLowerCase())) { removed.push(k); return false; }
      return true;
    });
    return { url: m[1] + (kept.length ? `?${kept.join("&")}` : "") + (m[3] || ""), removed };
  }

  /* Unified diff text from the row list produced by diffSeq (rows carry t and the original line v). */
  function unifiedDiff(rows, nameA, nameB, ctxLines = 3) {
    const info = [];
    let la = 0, lb = 0;
    for (const r of rows) { info.push({ r, a: la, b: lb }); if (r.t !== "add") la++; if (r.t !== "del") lb++; }
    const hunks = [];
    let i = 0;
    while (i < info.length) {
      if (info[i].r.t === "eq") { i++; continue; }
      let s = Math.max(0, i - ctxLines), e = i;
      for (let k = i; k < info.length; k++) {
        if (info[k].r.t !== "eq") e = k;
        else if (k - e > ctxLines * 2) break;
      }
      e = Math.min(info.length - 1, e + ctxLines);
      hunks.push([s, e]);
      i = e + 1;
    }
    const lines = [`--- ${nameA}`, `+++ ${nameB}`];
    for (const [s, e] of hunks) {
      let ca = 0, cb = 0;
      for (let k = s; k <= e; k++) { if (info[k].r.t !== "add") ca++; if (info[k].r.t !== "del") cb++; }
      lines.push(`@@ -${ca ? info[s].a + 1 : info[s].a},${ca} +${cb ? info[s].b + 1 : info[s].b},${cb} @@`);
      for (let k = s; k <= e; k++) { const r = info[k].r; lines.push(`${r.t === "add" ? "+" : r.t === "del" ? "-" : " "}${r.v}`); }
    }
    return hunks.length ? lines.join("\n") : "";
  }
  // Fold long unchanged runs: keep `ctxLines` around changes.
  function foldDiff(rows, ctxLines = 3) {
    const keep = new Uint8Array(rows.length);
    rows.forEach((r, i) => { if (r.t !== "eq") for (let k = Math.max(0, i - ctxLines); k <= Math.min(rows.length - 1, i + ctxLines); k++) keep[k] = 1; });
    const out = [];
    let skipped = 0;
    rows.forEach((r, i) => {
      if (keep[i] || rows.length <= ctxLines * 2 + 2) { if (skipped) { out.push({ t: "skip", n: skipped }); skipped = 0; } out.push(r); } else skipped++;
    });
    if (skipped) out.push({ t: "skip", n: skipped });
    return out;
  }

  const SQL_CLAUSES = ["SELECT DISTINCT", "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "UNION ALL", "UNION", "INTERSECT", "EXCEPT", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "RETURNING", "WITH", "LEFT OUTER JOIN", "RIGHT OUTER JOIN", "FULL OUTER JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "FULL JOIN", "CROSS JOIN", "JOIN", "ON CONFLICT", "WINDOW"];
  const SQL_KEYWORDS = new Set("ADD ALL ALTER AND ANY AS ASC BETWEEN BY CASE CAST CHECK COLUMN CONFLICT CONSTRAINT CREATE CROSS DEFAULT DELETE DESC DISTINCT DO DROP ELSE END EXCEPT EXISTS FALSE FETCH FIRST FOR FOREIGN FROM FULL GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT NOT NOTHING NULL NULLS OFFSET ON OR ORDER OUTER OVER PARTITION PRIMARY REFERENCES RETURNING RIGHT ROWS SELECT SET TABLE THEN TRUE UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WINDOW WITH COUNT SUM AVG MIN MAX COALESCE".split(" "));
  function sqlTokens(src) {
    const toks = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      let m;
      const rest = src.slice(i);
      if (/\s/.test(c)) { i++; continue; }
      if ((m = /^--[^\n]*/.exec(rest)) || (m = /^\/\*[\s\S]*?(?:\*\/|$)/.exec(rest))) { toks.push({ t: "comment", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^'(?:[^']|'')*(?:'|$)/.exec(rest)) || (m = /^"(?:[^"]|"")*(?:"|$)/.exec(rest)) || (m = /^`[^`]*(?:`|$)/.exec(rest)) || (m = /^\[[^\]]*\]/.exec(rest)) || (m = /^\$(\w*)\$[\s\S]*?\$\1\$/.exec(rest))) { toks.push({ t: "str", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^(?:\d+\.?\d*(?:e[-+]?\d+)?|\.\d+)/i.exec(rest))) { toks.push({ t: "num", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_À-￿][\w$À-￿]*/.exec(rest))) { toks.push({ t: "word", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^(?:<>|<=|>=|!=|::|\|\||->>|->|[(),;.*=<>+\-/%!:?@#&|^~])/.exec(rest))) { toks.push({ t: "op", v: m[0] }); i += m[0].length; continue; }
      toks.push({ t: "op", v: c }); i++;
    }
    return toks;
  }
  function formatSql(src, minify, opts = {}) {
    const kwOut = (orig, upper) => (opts.kw === "lower" ? upper.toLowerCase() : opts.kw === "keep" ? orig : upper);
    const unit = opts.indent === "tab" ? "\t" : " ".repeat(opts.indent || 2);
    const toks = sqlTokens(src);
    if (minify) {
      let out = "";
      for (const tk of toks) {
        if (tk.t === "comment") continue;
        const v = tk.t === "word" && SQL_KEYWORDS.has(tk.v.toUpperCase()) ? kwOut(tk.v, tk.v.toUpperCase()) : tk.v;
        if (out && /[\w'"`\]$]$/.test(out) && /^[\w'"`[$]/.test(v)) out += " ";
        else if (out && tk.t === "op" && /^[=<>!|+\-*/%]/.test(v) && !/^\.|^::$/.test(v)) out += /[\s(]$/.test(out) ? "" : " ";
        else if (out && /[=<>!|+\-%]$/.test(out) && !/[(.]$/.test(out) && v !== ")" && v !== "," && v !== ";") out += " ";
        out += v;
      }
      return out.replace(/ ;/g, ";");
    }
    const lines = [];
    let line = "";
    let depth = 0;
    const stack = [];
    const ind = () => unit.repeat(depth);
    const newline = (extra = 0) => { if (line.trim()) lines.push(line.replace(/\s+$/, "")); line = ind() + unit.repeat(extra); };
    let prev = null;
    let inBetween = false;
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      let v = tk.v;
      if (tk.t === "comment") { if (line.trim()) line += ` ${v}`; else line += v; if (v.startsWith("--")) newline(); prev = tk; continue; }
      if (tk.t === "word") {
        const up = v.toUpperCase();
        let clause = null;
        for (const cl of SQL_CLAUSES) {
          const parts = cl.split(" ");
          if (parts.every((p, n) => toks[k + n] && toks[k + n].t === "word" && toks[k + n].v.toUpperCase() === p)) { clause = cl; break; }
        }
        if (clause) {
          newline();
          line += kwOut(toks.slice(k, k + clause.split(" ").length).map((x) => x.v).join(" "), clause);
          k += clause.split(" ").length - 1;
          prev = { t: "word", v: clause };
          continue;
        }
        if (up === "BETWEEN") inBetween = true;
        else if (up === "AND" && inBetween) inBetween = false;
        else if ((up === "AND" || up === "OR") && !(stack.length && !stack[stack.length - 1])) { newline(1); line += kwOut(v, up); prev = tk; continue; }
        if (SQL_KEYWORDS.has(up)) v = kwOut(v, up);
      }
      if (v === "(") {
        const sub = toks[k + 1] && toks[k + 1].t === "word" && /^(SELECT|WITH)$/i.test(toks[k + 1].v);
        stack.push(sub);
        const spacey = /^(?:IN|AS|ON|AND|OR|NOT|EXISTS|VALUES|FROM|JOIN|WHERE|SELECT|USING|OVER|BY|THEN|ELSE|WHEN|INTO|TABLE|SET|WITH|UNION|ALL|ANY|CASE|RETURNING|HAVING)$/i;
        line += (prev && ((prev.t === "word" && !spacey.test(prev.v.split(" ").pop())) || prev.v === ")") && !sub ? "" : line.trim() && !/[\s(]$/.test(line) ? " " : "") + "(";
        if (sub) { depth++; }
        prev = tk; continue;
      }
      if (v === ")") {
        const sub = stack.pop();
        if (sub) { depth = Math.max(0, depth - 1); newline(); }
        line += ")"; prev = tk; continue;
      }
      if (v === ",") { line += ","; if (stack.length === 0 || stack[stack.length - 1]) newline(1); else line += " "; prev = tk; continue; }
      if (v === ";") { line += ";"; newline(); lines.push(""); prev = tk; continue; }
      if (v === "." || v === "::") { line = line.replace(/\s+$/, "") + v; prev = tk; continue; }
      const glue = !line.trim() || /[(.]$/.test(line) || (prev && (prev.v === "." || prev.v === "::")) || /\s$/.test(line);
      line += (glue ? "" : " ") + v;
      prev = tk;
    }
    newline();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join("\n");
  }

  // Linear time: sticky regexes (no slicing the source) and an array buffer (no re-reading a growing string).
  const CSS_RX = {
    comment: /\/\*[\s\S]*?(?:\*\/|$)/y,
    dq: /"(?:[^"\\\n]|\\[\s\S])*"?/y,
    sq: /'(?:[^'\\\n]|\\[\s\S])*'?/y,
    url: /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/iy,
    ws: /\s+/y,
    word: /[^\s{}:;,>~"'/]+|\//y,
  };
  const stick = (rx, s, i) => { rx.lastIndex = i; return rx.exec(s); };
  function cssTokens(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      let m;
      if (c === "/" && src[i + 1] === "*" && (m = stick(CSS_RX.comment, src, i))) { if (src.startsWith("/*!", i)) out.push({ t: "str", v: m[0] }); i += m[0].length; continue; }
      if ((c === '"' && (m = stick(CSS_RX.dq, src, i))) || (c === "'" && (m = stick(CSS_RX.sq, src, i))) || ((c === "u" || c === "U") && (m = stick(CSS_RX.url, src, i)))) { out.push({ t: "str", v: m[0] }); i += m[0].length; continue; }
      if ((m = stick(CSS_RX.ws, src, i))) { out.push({ t: "ws" }); i += m[0].length; continue; }
      if ("{}:;,>~".includes(c)) { out.push({ t: "p", v: c }); i += 1; continue; }
      m = stick(CSS_RX.word, src, i);
      if (!m) { out.push({ t: "w", v: c }); i += 1; continue; }
      out.push({ t: "w", v: m[0] }); i += m[0].length;
    }
    return out;
  }
  /** Output buffer that can look at and trim its tail without flattening a huge string each time. */
  function tailBuf() {
    const a = [];
    return {
      add(s) { if (s) a.push(s); },
      last() { return a.length ? a[a.length - 1].slice(-1) : ""; },
      empty() { return !a.length; },
      trimEnd(rx) { while (a.length) { const t = a[a.length - 1].replace(rx, ""); if (t === "") a.pop(); else { a[a.length - 1] = t; break; } } },
      toString() { return a.join(""); },
    };
  }
  function minifyCss(src) {
    const toks = cssTokens(src);
    const out = tailBuf();
    let depth = 0;
    const declContext = [];
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      if (tk.t === "ws") {
        const prevC = out.last(), next = toks[k + 1];
        if (out.empty() || !next || next.t === "ws") continue;
        const nv = next.v || "";
        if ("{};,>~(".includes(prevC) || /^[{};,>~)]/.test(nv) || (prevC === ":" && depth > 0)) continue;
        if (nv === ":" && depth > 0 && declContext[declContext.length - 1]) continue;
        out.add(" ");
        continue;
      }
      if (tk.v === "{") { out.trimEnd(/ $/); out.add("{"); depth++; declContext.push(true); continue; }
      if (tk.v === "}") { out.trimEnd(/;$/); out.add("}"); depth = Math.max(0, depth - 1); declContext.pop(); continue; }
      out.add(tk.v);
    }
    return out.toString().trim();
  }
  function beautifyCss(src) {
    const min = minifyCss(src);
    const toks = cssTokens(min);
    const out = tailBuf();
    let depth = 0;
    const ind = () => "  ".repeat(depth);
    const nextStop = (k) => { for (let j = k + 1; j < toks.length; j++) if (toks[j].v === "{" || toks[j].v === ";" || toks[j].v === "}") return toks[j].v; return "}"; };
    toks.forEach((tk, k) => {
      if (tk.t === "ws") { out.add(" "); return; }
      if (tk.v === "{") { out.trimEnd(/\s+$/); out.add(" {\n"); depth++; out.add(ind()); return; }
      if (tk.v === "}") { depth = Math.max(0, depth - 1); out.trimEnd(/\s+$/); if (!/[{};]/.test(out.last())) out.add(";"); out.add(`\n${ind()}}\n${depth ? "" : "\n"}${ind()}`); return; }
      if (tk.v === ";") { out.add(`;\n${ind()}`); return; }
      if (tk.v === ":" && depth > 0 && nextStop(k) !== "{") { out.add(": "); return; }
      if (tk.v === ",") { out.add(nextStop(k) === "{" ? ",\n" + ind() : ", "); return; }
      out.add(tk.v);
    });
    return out.toString().replace(/: :/g, "::").replace(/\{\n\s*\n/g, "{\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  }
  const HTML_BLOCK = /^(?:address|article|aside|blockquote|body|br|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hgroup|hr|html|li|link|main|meta|nav|ol|option|p|pre|script|section|style|summary|table|tbody|td|tfoot|th|thead|title|tr|ul|!doctype)$/i;
  function minifyHtml(src) {
    const parts = [];
    const rx = /<!--[\s\S]*?-->|<(pre|textarea|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[A-Za-z!][^>]*>|[^<]+|</g;
    let m;
    while ((m = rx.exec(src))) parts.push(m[0]);
    const tagName = (t) => { const mm = /^<\/?\s*([A-Za-z!][\w:-]*)/.exec(t || ""); return mm ? mm[1] : null; };
    let out = "";
    parts.forEach((p, idx) => {
      if (p.startsWith("<!--")) { if (/^<!--\[if|^<!--!/.test(p)) out += p; return; }
      if (p.startsWith("<")) {
        if (/^<(pre|textarea|script|style)\b/i.test(p)) {
          const open = /^<[^>]*>/.exec(p)[0];
          const close = /<\/[^>]*>$/.exec(p)[0];
          let inner = p.slice(open.length, p.length - close.length);
          if (/^<style/i.test(open)) inner = minifyCss(inner);
          out += open.replace(/\s+/g, " ").replace(/\s+>/, ">") + inner + close;
        } else out += p.replace(/\s+/g, " ").replace(/\s+(\/?)>$/, "$1>");
        return;
      }
      let t = p.replace(/\s+/g, " ");
      if (t === " ") {
        const prevT = tagName(parts[idx - 1]), nextT = tagName(parts[idx + 1]);
        if (!prevT || !nextT || HTML_BLOCK.test(prevT) || HTML_BLOCK.test(nextT)) return;
      } else {
        if (HTML_BLOCK.test(tagName(parts[idx - 1]) || "") || idx === 0) t = t.replace(/^ /, "");
        if (HTML_BLOCK.test(tagName(parts[idx + 1]) || "") || idx === parts.length - 1) t = t.replace(/ $/, "");
      }
      out += t;
    });
    return out.trim();
  }

  const CRON_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const CRON_DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  function parseCron(expr) {
    const macros = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };
    let e = expr.trim().replace(/\s+/g, " ");
    if (/^@reboot$/i.test(e)) throw new ToolError("@reboot runs once at startup; it has no schedule");
    if (macros[e.toLowerCase()]) e = macros[e.toLowerCase()];
    const f = e.split(" ");
    if (f.length === 6) throw new ToolError("6 fields: this looks like a seconds or Quartz cron. Standard cron has 5 fields: minute hour day-of-month month day-of-week");
    if (f.length !== 5) throw new ToolError(`Expected 5 fields (minute hour day month weekday), got ${f.length}`);
    const specs = [[0, 59, null, "minute"], [0, 23, null, "hour"], [1, 31, null, "day of month"], [1, 12, CRON_MONTHS, "month"], [0, 7, CRON_DAYS, "day of week"]];
    const sets = f.map((field, idx) => {
      const [lo, hi, names, label] = specs[idx];
      const val = (s) => {
        const up = s.toUpperCase();
        if (names && names.includes(up)) return names.indexOf(up) + (idx === 3 ? 1 : 0);
        if (!/^\d+$/.test(s)) throw new ToolError(`Invalid ${label} value "${s}"`);
        const n = Number(s);
        if (n < lo || n > hi) throw new ToolError(`${label} ${n} is outside ${lo}–${hi}`);
        return n;
      };
      const set = new Set();
      for (const part of field.split(",")) {
        const m = /^(\*|\?|[^/-]+(?:-[^/-]+)?)(?:\/(\d+))?$/.exec(part);
        if (!m) throw new ToolError(`Invalid ${label} field "${field}"`);
        const step = m[2] !== undefined ? Number(m[2]) : 1;
        if (step < 1) throw new ToolError(`Step must be at least 1 in "${part}"`);
        let a, b;
        if (m[1] === "*" || m[1] === "?") { a = lo; b = idx === 4 ? 6 : hi; }
        else if (m[1].includes("-")) { [a, b] = m[1].split("-").map(val); if (a > b) throw new ToolError(`Range ${m[1]} runs backwards`); }
        else { a = val(m[1]); b = m[2] !== undefined ? (idx === 4 ? 6 : hi) : a; }
        for (let v = a; v <= b; v += step) set.add(idx === 4 && v === 7 ? 0 : v);
      }
      return set;
    });
    return { fields: f, sets, domStar: f[2] === "*" || f[2] === "?", dowStar: f[4] === "*" || f[4] === "?" };
  }
  // utc: read and step the clock in UTC instead of the browser's zone.
  function cronNext(c, from, count, utc) {
    const G = utc ? "UTC" : "";
    const get = (d, f) => d[`get${G}${f}`]();
    const set = (d, f, ...v) => d[`set${G}${f}`](...v);
    const dayOk = (d) => {
      const dom = c.sets[2].has(get(d, "Date")), dow = c.sets[4].has(get(d, "Day"));
      if (c.domStar && c.dowStar) return true;
      if (c.domStar) return dow;
      if (c.dowStar) return dom;
      return dom || dow;
    };
    const out = [];
    const d = new Date(from.getTime());
    set(d, "Seconds", 0, 0);
    set(d, "Minutes", get(d, "Minutes") + 1);
    const limit = from.getTime() + 5 * 366 * 86400000;
    let guard = 0;
    while (out.length < count && d.getTime() < limit && guard++ < 2_000_000) {
      if (!c.sets[3].has(get(d, "Month") + 1)) { set(d, "Month", get(d, "Month") + 1, 1); set(d, "Hours", 0, 0, 0, 0); continue; }
      if (!dayOk(d)) { set(d, "Date", get(d, "Date") + 1); set(d, "Hours", 0, 0, 0, 0); continue; }
      if (!c.sets[1].has(get(d, "Hours"))) { set(d, "Hours", get(d, "Hours") + 1, 0, 0, 0); continue; }
      if (!c.sets[0].has(get(d, "Minutes"))) { set(d, "Minutes", get(d, "Minutes") + 1, 0, 0); continue; }
      out.push(new Date(d.getTime()));
      set(d, "Minutes", get(d, "Minutes") + 1, 0, 0);
    }
    return out;
  }
  function describeCron(c) {
    const [mi, hr, , mo] = c.fields;
    const list = (set, fmt) => { const a = [...set].sort((x, y) => x - y).map(fmt); return a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}` : a[0]; };
    const pad = (n) => String(n).padStart(2, "0");
    const stepOf = (f) => { const m = /^\*\/(\d+)$/.exec(f); return m ? Number(m[1]) : 0; };
    let time;
    if (c.sets[0].size === 1 && c.sets[1].size === 1) time = `At ${pad([...c.sets[1]][0])}:${pad([...c.sets[0]][0])}`;
    else if (c.sets[0].size === 1 && c.sets[1].size <= 6 && !stepOf(hr) && hr !== "*") time = `At ${list(c.sets[1], (h) => `${pad(h)}:${pad([...c.sets[0]][0])}`)}`;
    else {
      const m = mi === "*" ? "Every minute" : stepOf(mi) ? `Every ${stepOf(mi)} minutes` : `At minute ${list(c.sets[0], String)}`;
      const h = hr === "*" ? (mi === "*" || stepOf(mi) ? "" : " past every hour") : stepOf(hr) ? ` past every ${stepOf(hr)} hours` : c.sets[1].size > 6 && /-/.test(hr) && !hr.includes(",") ? ` from ${pad(Math.min(...c.sets[1]))}:00 to ${pad(Math.max(...c.sets[1]))}:${pad(Math.max(...c.sets[0]))}` : ` during hour ${list(c.sets[1], pad)}`;
      time = m + h;
    }
    const parts = [time];
    if (!c.domStar) parts.push(`on day ${list(c.sets[2], String)} of the month`);
    if (!c.dowStar) {
      const days = [...c.sets[4]].sort((a, b) => a - b);
      const consecutive = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
      parts.push(`${c.domStar ? "on" : "or on"} ${consecutive ? `${DAY_NAMES[days[0]]} through ${DAY_NAMES[days[days.length - 1]]}` : list(c.sets[4], (d) => DAY_NAMES[d])}`);
    }
    if (mo !== "*" && mo !== "?") parts.push(`in ${list(c.sets[3], (m) => MONTH_NAMES[m - 1])}`);
    return `${parts.join(" ")}.`;
  }

  function parseBig(str, base) {
    let s = str.trim().replace(/[_\s]/g, "");
    let neg = false;
    if (s.startsWith("-")) { neg = true; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
    if (base === 0) {
      const pm = /^0([xbo])/i.exec(s);
      base = pm ? { x: 16, b: 2, o: 8 }[pm[1].toLowerCase()] : 10;
      if (pm) s = s.slice(2);
    } else if ((base === 16 && /^0x/i.test(s)) || (base === 2 && /^0b/i.test(s)) || (base === 8 && /^0o/i.test(s))) s = s.slice(2);
    if (!s) throw new ToolError("Enter a number");
    const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, base);
    let n = 0n;
    const B = BigInt(base);
    for (const ch of s.toLowerCase()) {
      const d = digits.indexOf(ch);
      if (d < 0) throw new ToolError(`"${ch}" is not a base-${base} digit`);
      n = n * B + BigInt(d);
    }
    return neg ? -n : n;
  }

  const LOREM = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum".split(" ");

  /* ---- developer helpers */
  const HTTP_CODES = [
    [100, "Continue", "The server received the headers; send the request body."],
    [101, "Switching Protocols", "Upgrading the connection, for example to WebSocket."],
    [102, "Processing", "WebDAV: still working on a long request."],
    [103, "Early Hints", "Preload hints sent before the final response."],
    [200, "OK", "The request succeeded."],
    [201, "Created", "A new resource was created."],
    [202, "Accepted", "Queued for processing, not finished yet."],
    [203, "Non-Authoritative Information", "Returned by a proxy that changed the response."],
    [204, "No Content", "Succeeded with an empty body."],
    [205, "Reset Content", "Succeeded; the client should reset its form or view."],
    [206, "Partial Content", "A range request was served."],
    [207, "Multi-Status", "WebDAV: several results in one response."],
    [208, "Already Reported", "WebDAV: members were already listed."],
    [226, "IM Used", "A delta encoding was applied to the response."],
    [300, "Multiple Choices", "More than one representation is available."],
    [301, "Moved Permanently", "The resource has a new permanent URL."],
    [302, "Found", "Temporary redirect."],
    [303, "See Other", "Fetch the result with GET at another URL."],
    [304, "Not Modified", "Use the cached copy."],
    [305, "Use Proxy", "Deprecated: use the given proxy."],
    [307, "Temporary Redirect", "Redirect that keeps the request method."],
    [308, "Permanent Redirect", "Permanent redirect that keeps the request method."],
    [400, "Bad Request", "The request is malformed or invalid."],
    [401, "Unauthorized", "Authentication is required or failed."],
    [402, "Payment Required", "Reserved; sometimes used for paywalls."],
    [403, "Forbidden", "Authenticated, but not allowed."],
    [404, "Not Found", "The resource does not exist."],
    [405, "Method Not Allowed", "The HTTP method is not supported here."],
    [406, "Not Acceptable", "No representation matches the Accept headers."],
    [407, "Proxy Authentication Required", "Log in to the proxy first."],
    [408, "Request Timeout", "The client took too long to send the request."],
    [409, "Conflict", "The request conflicts with the current state."],
    [410, "Gone", "The resource was removed for good."],
    [411, "Length Required", "Content-Length is missing."],
    [412, "Precondition Failed", "An If-Match or If-Unmodified-Since check failed."],
    [413, "Content Too Large", "The request body is too big."],
    [414, "URI Too Long", "The request URL is too long."],
    [415, "Unsupported Media Type", "The Content-Type is not supported."],
    [416, "Range Not Satisfiable", "The Range header cannot be served."],
    [417, "Expectation Failed", "The Expect header cannot be met."],
    [418, "I'm a teapot", "RFC 2324: refusing to brew coffee with a teapot."],
    [421, "Misdirected Request", "Sent to a server that cannot answer for this host."],
    [422, "Unprocessable Content", "Well-formed but failed validation."],
    [423, "Locked", "WebDAV: the resource is locked."],
    [424, "Failed Dependency", "WebDAV: an earlier request failed."],
    [425, "Too Early", "Refusing to risk a replayed request."],
    [426, "Upgrade Required", "Switch to another protocol."],
    [428, "Precondition Required", "A conditional request is required."],
    [429, "Too Many Requests", "Rate limit exceeded."],
    [431, "Request Header Fields Too Large", "The headers are too big."],
    [451, "Unavailable For Legal Reasons", "Blocked for legal reasons."],
    [499, "Client Closed Request", "nginx: the client hung up before the answer."],
    [500, "Internal Server Error", "Unhandled failure on the server."],
    [501, "Not Implemented", "The server does not support this method."],
    [502, "Bad Gateway", "A gateway got an invalid answer from upstream."],
    [503, "Service Unavailable", "Overloaded or down for maintenance."],
    [504, "Gateway Timeout", "A gateway timed out waiting for upstream."],
    [505, "HTTP Version Not Supported", "The HTTP version is refused."],
    [506, "Variant Also Negotiates", "A configuration loop in content negotiation."],
    [507, "Insufficient Storage", "WebDAV: the server is out of space."],
    [508, "Loop Detected", "WebDAV: an infinite loop was found."],
    [510, "Not Extended", "Further extensions are required."],
    [511, "Network Authentication Required", "Log in to the network first (captive portal)."],
    [520, "Web Server Returned an Unknown Error", "Cloudflare: the origin sent an unexpected answer."],
    [521, "Web Server Is Down", "Cloudflare: the origin refused the connection."],
    [522, "Connection Timed Out", "Cloudflare: the origin did not answer in time."],
    [523, "Origin Is Unreachable", "Cloudflare: cannot reach the origin."],
    [524, "A Timeout Occurred", "Cloudflare: the origin answered too slowly."],
  ];

  const utf8Strict = (u8) => new TextDecoder("utf-8", { fatal: true }).decode(u8);
  function bytesToB64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64ToBytes(str) {
    let t = String(str).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (!t || /[^A-Za-z0-9+/=]/.test(t) || /=[^=]/.test(t)) fail("This is not valid Base64: it may only contain A-Z, a-z, 0-9, + and / (or - and _).", "E-BASE64-INPUT");
    t = t.replace(/=+$/, "");
    if (t.length % 4 === 1) fail("This is not valid Base64: the length does not fit (a character is missing).", "E-BASE64-INPUT");
    const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  const MORSE = { A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..", 0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-", 5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.", ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--", "/": "-..-.", "(": "-.--.", ")": "-.--.-", "&": ".-...", ":": "---...", ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-", "_": "..--.-", '"': ".-..-.", "@": ".--.-.", "À": ".--.-", "Ä": ".-.-", "Ç": "-.-..", "É": "..-..", "È": ".-..-", "Ñ": "--.--", "Ö": "---.", "Ü": "..--" };
  const MORSE_REV = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));


  const HTML_INLINE = /^(?:a|abbr|acronym|b|bdi|bdo|big|cite|code|data|del|dfn|em|font|i|ins|kbd|label|mark|q|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|button|img|input|select|textarea)$/i;
  const HTML_VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|!doctype)$/i;
  function beautifyHtml(src, unit = "  ") {
    const tokens = [];
    const rx = /<!--[\s\S]*?-->|<(pre|textarea|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[A-Za-z!][^>]*>|[^<]+|</g;
    let m;
    while ((m = rx.exec(src))) tokens.push(m[0]);
    const nameOf = (t) => { const mm = /^<\/?\s*([A-Za-z!][\w:-]*)/.exec(t); return mm ? mm[1].toLowerCase() : ""; };
    const lines = [];
    let depth = 0, cur = "", curDepth = 0;
    const flush = () => { const t = cur.trim(); if (t) lines.push(unit.repeat(curDepth) + t); cur = ""; };
    const own = (t) => { flush(); lines.push(unit.repeat(depth) + t); };
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k];
      if (t.startsWith("<!--")) { own(t); continue; }
      if (t.startsWith("<") && t.length > 1) {
        const name = nameOf(t);
        if (/^(?:pre|textarea|script|style)$/.test(name) && /<\/[^>]+>$/.test(t) && !t.startsWith("</")) {
          const open = /^<[^>]*>/.exec(t)[0];
          const close = /<\/[^>]*>$/.exec(t)[0];
          const inner = t.slice(open.length, t.length - close.length);
          if (name === "pre" || name === "textarea") own(t);
          else {
            own(open);
            const body = name === "style" ? beautifyCss(inner) : inner.replace(/^\s*\n|\s+$/g, "").split("\n").map((l) => l.trim()).join("\n");
            if (body.trim()) for (const l of body.split("\n")) lines.push(l ? unit.repeat(depth + 1) + l : "");
            lines.push(unit.repeat(depth) + close);
          }
          continue;
        }
        if (t.startsWith("</")) {
          if (HTML_INLINE.test(name)) { if (!cur) curDepth = depth; cur += t; continue; }
          depth = Math.max(0, depth - 1);
          own(t);
          continue;
        }
        const selfClosing = /\/>$/.test(t) || HTML_VOID.test(name);
        if (HTML_INLINE.test(name) || (selfClosing && HTML_INLINE.test(name))) { if (!cur) curDepth = depth; cur += t; continue; }
        if (selfClosing) { own(t); continue; }
        // <li>short text</li> stays on one line.
        const next = tokens[k + 1], after = tokens[k + 2];
        if (next !== undefined && !next.startsWith("<") && after !== undefined && after.startsWith("</") && nameOf(after) === name && next.trim().length <= 100) {
          own(t + next.replace(/\s+/g, " ").trim() + after);
          k += 2;
          continue;
        }
        own(t);
        depth++;
        continue;
      }
      const text = t.replace(/\s+/g, " ");
      if (!text.trim()) { if (cur) cur += " "; continue; }
      if (!cur) curDepth = depth;
      cur += text;
    }
    flush();
    return lines.join("\n");
  }

  function cidrInfo(s) {
    const m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\s*\/\s*(\d{1,2})|\s+(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}))?\s*$/.exec(s);
    if (!m) fail("Enter an IPv4 address with an optional prefix or netmask, for example 192.168.1.42/24 or 10.0.0.5 255.255.0.0.", "E-CIDR-SYNTAX");
    const octs = m.slice(1, 5).map(Number);
    if (octs.some((n) => n > 255)) fail("Each part of an IPv4 address must be 0 to 255.", "E-CIDR-OCTET");
    let p = m[5] === undefined ? 32 : Number(m[5]);
    if (m[6] !== undefined) {
      const mo = m.slice(6, 10).map(Number);
      if (mo.some((n) => n > 255)) fail("Each part of the netmask must be 0 to 255.", "E-CIDR-OCTET");
      const mk = ((mo[0] << 24) | (mo[1] << 16) | (mo[2] << 8) | mo[3]) >>> 0;
      const inv = (~mk) >>> 0;
      if ((inv & (inv + 1)) !== 0 && inv !== 0xffffffff) fail("That netmask is not valid: it must be a run of 1 bits followed by 0 bits, such as 255.255.255.0.", "E-CIDR-MASK");
      p = 32 - (inv === 0 ? 0 : 32 - Math.clz32(inv));
    }
    if (p > 32) fail("The prefix length must be 0 to 32.", "E-CIDR-PREFIX");
    const ip = ((octs[0] << 24) | (octs[1] << 16) | (octs[2] << 8) | octs[3]) >>> 0;
    const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
    const net = (ip & mask) >>> 0;
    const bcast = (net | (~mask >>> 0)) >>> 0;
    const f = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
    const bin = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].map((x) => x.toString(2).padStart(8, "0")).join(".");
    const total = 2 ** (32 - p);
    const first = p >= 31 ? net : net + 1, last = p >= 31 ? bcast : bcast - 1;
    const usable = p === 32 ? 1 : p === 31 ? 2 : total - 2;
    const o = octs;
    let scope = "Public";
    if (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)) scope = "Private (RFC 1918)";
    else if (o[0] === 127) scope = "Loopback";
    else if (o[0] === 169 && o[1] === 254) scope = "Link-local";
    else if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) scope = "Carrier-grade NAT";
    else if (o[0] >= 224 && o[0] <= 239) scope = "Multicast";
    else if (o[0] >= 240) scope = "Reserved";
    else if (o[0] === 0) scope = "This network";
    return {
      p,
      rows: [
        ["Address", `${f(ip)}/${p}`], ["Network", `${f(net)}/${p}`], ["Netmask", f(mask)], ["Wildcard", f(~mask >>> 0)],
        ["Broadcast", p >= 31 ? "n/a" : f(bcast)], ["First host", f(first)], ["Last host", f(last)],
        ["Usable hosts", usable.toLocaleString("en-US")], ["Total addresses", total.toLocaleString("en-US")], ["Scope", scope],
        ["Netmask (binary)", bin(mask)], ["Address (binary)", bin(ip)],
      ],
    };
  }

  /* ================================================ 2. PURE: id → compute(a, options, b) */
  const PURE = Object.create(null);
  const pct = (a, b) => (a ? `${b <= a ? "−" : "+"}${Math.abs(Math.round((1 - b / a) * 100))}%` : "");

  PURE.json = (a, o) => {
    const unit = o.indent === "tab" ? "\t" : Number(o.indent) || 2;
    let text, warn = "";
    if (o.sort) {
      text = JSON.stringify(sortKeys(parseJson(a)), null, unit);
      if (/\d{16,}/.test(a)) warn = "Sorting keys rewrites numbers through JavaScript, so integers longer than 15 digits may lose digits. Turn sorting off to keep them exactly.";
    } else text = reformatJson(a, unit);
    return { text, ext: "json", warn, note: `Valid JSON · ${/^\s*\[/.test(a) ? "array" : /^\s*\{/.test(a) ? "object" : "value"} · ${kb(utf8Len(a))} → ${kb(utf8Len(text))}` };
  };
  PURE.jsonmin = (a) => {
    const text = reformatJson(a, 0);
    return { text, ext: "json", note: `${a.length.toLocaleString("en-US")} → ${text.length.toLocaleString("en-US")} characters (${pct(a.length, text.length)})` };
  };
  PURE.flatten = (a, o) => {
    const v = parseJson(a);
    const r = o.dir === "unflatten" ? unflattenObj(v) : flattenObj(v);
    return { text: JSON.stringify(r, null, 2), ext: "json", note: o.dir === "unflatten" ? "Rebuilt the nested JSON" : `${plural(Object.keys(r).length, "path")} in the flat object` };
  };
  PURE.jsonpath = (a, o) => {
    if (!String(o.expr || "").trim()) fail("Type a JSONPath such as $.items[*].name", "E-JSONPATH-SYNTAX");
    const cur = jsonPath(parseJson(a), o.expr);
    return { text: JSON.stringify(cur, null, 2), ext: "json", note: `${plural(cur.length, "match", "matches")}` };
  };
  PURE.csvjson = (a, o) => {
    const { rows, delim } = parseCsv(a, o.delim);
    if (!rows.length) return { text: "", note: "No rows found" };
    const cv = o.types ? csvTyped : (v) => v;
    let warn = "";
    let data;
    if (o.header) {
      const seen = new Map();
      const hdr = rows[0].map((h, i) => {
        let name = h.trim() || `column${i + 1}`;
        const n = (seen.get(name) || 0) + 1;
        seen.set(name, n);
        if (n > 1) name = `${name}_${n}`;
        return name;
      });
      const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
      for (let i = hdr.length; i < width; i++) hdr.push(`column${i + 1}`);
      data = rows.slice(1).map((r) => Object.fromEntries(hdr.map((h, i) => [h, cv(r[i] ?? "")])));
      const ragged = rows.slice(1).filter((r) => r.length !== rows[0].length).length;
      if (ragged) warn = `${plural(ragged, "row")} ${ragged === 1 ? "has" : "have"} a different number of cells than the header; missing cells are empty.`;
    } else data = rows.map((r) => r.map(cv));
    return { text: JSON.stringify(data, null, 2), ext: "json", warn, note: `${plural(data.length, "row")} converted (${delimName(delim)}-separated)` };
  };
  PURE.jsoncsv = (a, o) => {
    const arr = parseJson(a);
    const list = Array.isArray(arr) ? arr : [arr];
    if (!list.length) return { text: "", ext: "csv", warn: "The array is empty, so there is nothing to put in a CSV.", note: "0 rows" };
    const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
    const d = o.delim === "auto" || !o.delim ? "," : o.delim;
    const cell = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : v);
    let rows;
    if (list.length && list.every(Array.isArray)) rows = list.map((r) => r.map(cell));
    else {
      const flat = list.map((x) => (isObj(x) ? (o.flatten ? flattenObj(x) : x) : { value: x }));
      const cols = [];
      const seen = new Set();
      for (const x of flat) for (const k of Object.keys(x)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
      rows = [cols, ...flat.map((x) => cols.map((c) => cell(x[c])))];
    }
    return { text: toCsv(rows, d), ext: d === "\t" ? "tsv" : "csv", note: `${plural(Math.max(0, rows.length - (list.every(Array.isArray) ? 0 : 1)), "row")} · ${plural(rows[0] ? rows[0].length : 0, "column")}` };
  };
  PURE.yaml = (a, o) => {
    const t = a.trim();
    let json;
    let dir = o.dir;
    if (dir === "auto") {
      dir = "toyaml";
      if (t.startsWith("{") || t.startsWith("[") || t.startsWith('"')) { try { json = JSON.parse(t); } catch { json = undefined; } }
      if (json === undefined) dir = "tojson";
    }
    if (dir === "toyaml") {
      if (json === undefined) json = parseJson(a);
      return { text: toYaml(json), ext: "yaml", note: "JSON → YAML" };
    }
    return { text: JSON.stringify(fromYaml(a), null, 2), ext: "json", note: "YAML → JSON" };
  };
  PURE.toml = (a, o) => {
    const t = a.trim();
    let dir = o.dir;
    if (dir === "auto") dir = t.startsWith("{") ? "totoml" : "tojson";
    if (dir === "totoml") return { text: toToml(parseJson(a)), ext: "toml", note: "JSON → TOML" };
    return { text: JSON.stringify(fromToml(a), null, 2), ext: "json", note: "TOML → JSON" };
  };
  PURE.csvclean = (a, o) => {
    const { rows: raw, delim } = parseCsv(a, o.delim);
    const outDelim = o.outDelim === "same" || !o.outDelim ? delim : o.outDelim;
    let rows = raw.map((r) => (o.trim ? r.map((c) => c.trim()) : r));
    if (o.dropEmpty) rows = rows.filter((r) => r.some((c) => c !== ""));
    const hdr = rows[0] || [];
    let body = rows.slice(1);
    const before = body.length;
    if (o.dedupe) { const seen = new Set(); body = body.filter((r) => { const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; }); }
    if (o.dropEmptyCols && hdr.length) {
      const keep = hdr.map((_, i) => body.some((r) => (r[i] ?? "") !== ""));
      const idx = keep.map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
      hdr.splice(0, hdr.length, ...idx.map((i) => hdr[i]));
      body = body.map((r) => idx.map((i) => r[i] ?? ""));
    }
    if (o.sort) {
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      body = body.slice().sort((x, y) => { for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = coll.compare(x[i] ?? "", y[i] ?? ""); if (d) return d; } return 0; });
    }
    return { text: toCsv(hdr.length || body.length ? [hdr, ...body] : [], outDelim), ext: outDelim === "\t" ? "tsv" : "csv", note: `${plural(before, "data row")} → ${body.length.toLocaleString("en-US")} (${delimName(delim)}-separated input)` };
  };
  PURE.csvstats = (a, o) => {
    const { rows, delim } = parseCsv(a, o.delim);
    const hdr = rows[0] || [];
    const body = rows.slice(1);
    const fmtN = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))));
    const cols = hdr.map((name, i) => {
      const all = body.map((r) => (r[i] ?? "").trim());
      const vals = all.filter((v) => v !== "");
      const nums = vals.filter((v) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(v)).map(Number);
      const isDate = vals.length && vals.every((v) => /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/.test(v));
      const type = !vals.length ? "empty" : nums.length === vals.length ? "number" : isDate ? "date" : nums.length ? "mixed" : "text";
      let min = "—", max = "—", mean = "—", median = "—";
      if (type === "number") {
        let lo = Infinity, hi = -Infinity, sum = 0;
        for (const x of nums) { if (x < lo) lo = x; if (x > hi) hi = x; sum += x; }
        const sorted = nums.slice().sort((x, y) => x - y);
        const mid = sorted.length >> 1;
        min = fmtN(lo); max = fmtN(hi); mean = fmtN(sum / nums.length);
        median = fmtN(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
      } else if (type === "text" || type === "date") {
        const sorted = vals.slice().sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
        min = sorted[0]; max = sorted[sorted.length - 1];
      }
      return { name, type, count: vals.length, empty: all.length - vals.length, unique: new Set(vals).size, min, max, mean, median };
    });
    const head = ["Column", "Type", "Non-empty", "Empty", "Unique", "Min", "Max", "Mean", "Median"];
    const text = toCsv([head, ...cols.map((c) => [c.name, c.type, c.count, c.empty, c.unique, c.min, c.max, c.mean, c.median])]);
    return { text, ext: "csv", data: { cols }, note: `${plural(body.length, "row")}, ${plural(hdr.length, "column")} (${delimName(delim)}-separated)` };
  };

  PURE.slug = (a, o) => {
    const sep = o.sep || "-";
    const one = (s) => { let r = slugify(s, sep, o.lower !== false); if (o.max > 0 && r.length > o.max) r = r.slice(0, o.max).replace(new RegExp(`(?:${sep.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")})+$`), ""); return r; };
    const text = o.perLine ? a.split(LINE_SPLIT).map(one).join("\n") : one(a);
    const warn = !text.trim() && a.trim() ? "There are no Latin letters or digits to keep. Slugs here are ASCII-only." : "";
    return { text, warn, note: `${text.length.toLocaleString("en-US")} characters` };
  };
  PURE.lines = (a, o) => {
    let arr = a.split(LINE_SPLIT);
    if (o.trim) arr = arr.map((l) => l.trim());
    if (o.dropEmpty) arr = arr.filter((l) => l.trim() !== "");
    const before = arr.length;
    if (o.dedupe) {
      const seen = new Set();
      arr = arr.filter((l) => { const k = o.matchCase ? l : l.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    }
    const coll = new Intl.Collator(undefined, { sensitivity: "base" });
    const nat = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    const v = o.order;
    if (v === "az") arr.sort((x, y) => coll.compare(x, y) || (x < y ? -1 : x > y ? 1 : 0));
    else if (v === "za") arr.sort((x, y) => coll.compare(y, x) || (x < y ? 1 : x > y ? -1 : 0));
    else if (v === "num") arr.sort((x, y) => nat.compare(x, y));
    else if (v === "len") arr.sort((x, y) => x.length - y.length || (x < y ? -1 : 1));
    else if (v === "reverse") arr.reverse();
    else if (v === "shuffle") for (let i = arr.length - 1; i > 0; i--) { const j = randInt(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    return { text: arr.join("\n"), note: `${plural(arr.length, "line")}${before !== arr.length ? ` · ${plural(before - arr.length, "duplicate")} removed` : ""}` };
  };
  PURE.replace = (a, o) => {
    if (!o.find) return { text: a, warn: "Type something to find." };
    let pattern = o.regex ? o.find : o.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (o.word) pattern = `\\b(?:${pattern})\\b`;
    const fl = `g${o.matchCase ? "" : "i"}${o.multiline ? "m" : ""}`;
    let rx;
    try { rx = new RegExp(pattern, `${fl}u`); } catch { try { rx = new RegExp(pattern, fl); } catch (err) { fail(`This pattern is not valid: ${String(err.message).replace(/^Invalid regular expression: /, "")}`, "E-REPLACE-PATTERN"); } }
    let count = 0;
    const repl = o.regex ? (o.repl || "").replace(/\\n/g, "\n").replace(/\\t/g, "\t") : o.repl || "";
    const text = a.replace(rx, (...args) => {
      count++;
      if (!o.regex) return repl;
      const groups = typeof args[args.length - 1] === "object" ? args[args.length - 1] : null;
      const m0 = args[0];
      const caps = args.slice(1, groups ? -3 : -2);
      return repl.replace(/\$(\$|&|\d{1,2}|<([^>]+)>)/g, (t, g, name) => {
        if (g === "$") return "$";
        if (g === "&") return m0;
        if (name !== undefined) return groups && groups[name] !== undefined ? groups[name] : "";
        const n = Number(g);
        return n >= 1 && n <= caps.length ? caps[n - 1] ?? "" : t;
      });
    });
    return { text, note: count ? `${plural(count, "replacement")}` : "No matches" };
  };
  PURE.replace.risky = true;
  PURE.regex = (a, o) => {
    const src = o.pattern || "";
    if (!src) return { empty: true };
    const flags = String(o.flags || "").replace(/[^dgimsuvy]/g, "");
    let rx;
    try { rx = new RegExp(src, flags.includes("g") ? flags : `${flags}g`); } catch (err) { fail(String(err.message).replace(/^Invalid regular expression: /, "").replace(/^\/.*\/[a-z]*: /, ""), "E-REGEX-PATTERN"); }
    const MAXM = 5000;
    const matches = [];
    let total = 0, m;
    while ((m = rx.exec(a)) !== null) {
      total++;
      if (matches.length < MAXM) matches.push({ i: m.index, n: m[0].length, text: m[0].length > 300 ? `${m[0].slice(0, 300)}…` : m[0], groups: m.slice(1).map((x) => (x === undefined ? null : x.length > 300 ? `${x.slice(0, 300)}…` : x)), named: m.groups ? Object.fromEntries(Object.entries(m.groups).map(([k, v]) => [k, v === undefined ? null : v])) : null });
      if (m[0].length === 0) rx.lastIndex++;
      if (!rx.global || total >= 200000) break;
    }
    let replaced = null;
    if (o.repl !== undefined && o.repl !== null && o.repl !== "") {
      const rx2 = new RegExp(src, flags.includes("g") ? flags : `${flags}g`);
      replaced = a.replace(rx2, o.repl.replace(/\\n/g, "\n").replace(/\\t/g, "\t"));
    }
    const text = replaced !== null ? replaced : matches.map((x) => x.text).join("\n");
    return { text, ext: "txt", data: { matches, total, truncated: total > MAXM, replaced: replaced !== null }, note: total ? `${plural(total, "match")}${total > MAXM ? ` (first ${MAXM.toLocaleString("en-US")} listed)` : ""}` : "No matches" };
  };
  PURE.regex.risky = true;
  PURE.extract = (a, o) => {
    const groups = extractAll(a, o.kinds, o.unique);
    if (o.sort) for (const g of groups) g[1].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    const total = groups.reduce((n, g) => n + g[1].length, 0);
    const text = o.kinds && groups.length === 1 ? groups[0][1].join("\n") : groups.map(([name, items]) => `${name} (${items.length})\n${items.join("\n")}`).join("\n\n");
    return { text, note: `${plural(total, "item")} found`, data: { groups: groups.map(([n, items]) => [n, items.length]) } };
  };
  PURE.quotes = (a, o) => {
    let t;
    if (o.dir === "straight") {
      t = a.replace(/[“”„‟«»″]/g, '"').replace(/[‘’‚‛′]/g, "'");
      if (o.dashes) t = t.replace(/—/g, "--").replace(/–/g, "-").replace(/…/g, "...");
    } else {
      t = a.replace(/(^|[\s([{—-])"/g, "$1“").replace(/"/g, "”")
        .replace(/(\p{L})'(\p{L})/gu, "$1’$2").replace(/(^|[\s([{—-])'/g, "$1‘").replace(/'/g, "’");
      if (o.dashes) t = t.replace(/ -- /g, " — ").replace(/--/g, "—").replace(/\.\.\./g, "…");
    }
    return { text: t, note: t === a ? "Nothing to change" : "Quotes converted" };
  };
  PURE.numbers = (a, o) => {
    const ls = a.split(LINE_SPLIT);
    if (o.dir === "strip") return { text: ls.map((l) => l.replace(/^\s*\d+(?:[ \t]*[|:.)\]][ \t]?|\t| )/, "")).join("\n"), note: "Numbers removed" };
    const start = Number.isFinite(o.start) ? Math.trunc(o.start) : 1;
    let n = start - 1;
    const counted = ls.filter((l) => !(o.skipBlank && !l.trim())).length;
    const w = String(start + Math.max(0, counted - 1)).length;
    const sep = o.sep === "tab" ? "\t" : o.sep === "colon" ? ": " : o.sep === "dot" ? ". " : o.sep === "paren" ? ") " : " | ";
    const text = ls.map((l) => {
      if (o.skipBlank && !l.trim()) return l;
      n++;
      const num = o.pad === "zeros" ? String(n).padStart(w, "0") : o.pad === "none" ? String(n) : String(n).padStart(w, " ");
      return `${num}${sep}${l}`;
    }).join("\n");
    return { text, note: `${plural(counted, "line")} numbered` };
  };
  PURE.fancy = (a) => {
    const LIMIT = 20000;
    const src = a.length > LIMIT ? a.slice(0, LIMIT) : a;
    const styles = Object.entries(FANCY).map(([name, st]) => ({ name, text: fancyText(src, st) }));
    return { text: styles.map((s) => `${s.name}: ${s.text}`).join("\n"), data: { styles }, warn: src !== a ? `Only the first ${LIMIT.toLocaleString("en-US")} characters were styled.` : "", note: `${styles.length} styles` };
  };
  PURE.clean = (a, o) => {
    let removed = 0;
    let t = a;
    t = t.replace(/\r\n?/g, "\n");
    if (o.invisible) t = t.replace(/[​-‍⁠﻿­᠎‎‏‪-‮⁦-⁩]/g, () => { removed++; return ""; }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, () => { removed++; return ""; });
    if (o.spaces) t = t.replace(/[   -   　]/g, " ");
    if (o.collapse) t = t.split("\n").map((l) => l.replace(/(\S)[ \t]{2,}/g, "$1 ")).join("\n");
    if (o.trim) t = t.split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n");
    if (o.trimStart) t = t.split("\n").map((l) => l.replace(/^[ \t]+/, "")).join("\n");
    if (o.blank === "all") t = t.split("\n").filter((l) => l.trim()).join("\n");
    else if (o.blank === "one") t = t.replace(/\n{3,}/g, "\n\n");
    if (o.trimEnds) t = t.replace(/^\s+|\s+$/g, "");
    if (o.eol === "crlf") t = t.replace(/\n/g, "\r\n");
    return { text: t, note: removed ? `${plural(removed, "invisible character")} removed` : "Cleaned" };
  };
  PURE.count = (a, o) => {
    const st = countText(a, o);
    const rows = [["Words", st.words], ["Characters", st.chars], ["Characters without spaces", st.noSpace], ["Lines", st.lines], ["Sentences", st.sentences], ["Paragraphs", st.paragraphs], ["Unique words", st.unique], ["Average word length", st.avg], ["Reading time", st.reading], ["Speaking time", st.speaking], ["UTF-8 bytes", st.bytes]];
    return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: st, note: `${plural(st.words, "word")}` };
  };
  PURE.case = (a, o) => {
    const perLine = o.perLine && /\n/.test(a);
    let rows;
    if (perLine) {
      const per = a.split(LINE_SPLIT).map((l) => caseVariants(l));
      rows = per[0].map(([name, , ident], i) => ({ name, value: per.map((p) => p[i][1]).join("\n"), ident }));
    } else rows = caseVariants(a).map(([name, value, ident]) => ({ name, value, ident }));
    return { text: rows.map((r) => `${r.name}: ${r.value}`).join("\n"), data: { rows }, note: `${rows.length} styles` };
  };
  PURE.redact = (a, o) => {
    const { text, counts } = redactText(a, o);
    const n = Object.values(counts).reduce((x, y) => x + y, 0);
    const names = { emails: "email", cards: "card number", ssn: "SSN", phones: "phone number", ips: "IP address", custom: "custom word" };
    return { text, note: n ? `${plural(n, "item")} hidden: ${Object.entries(counts).map(([k, v]) => plural(v, names[k] || k)).join(", ")}` : "Nothing sensitive found" };
  };
  PURE.b64 = (a, o) => {
    if (o.dir === "dec") {
      const m = /^\s*data:([\w.+/-]*)(?:;[\w=.+-]+)*;base64,/i.exec(a);
      const bytes = b64ToBytes(m ? a.slice(m[0].length) : a);
      try { return { text: utf8Strict(bytes), note: `${plural(bytes.length, "byte")} decoded as text`, data: { bytes: bytes.length, mime: m ? m[1] : "" } }; }
      catch { return { text: "", binary: true, note: `${plural(bytes.length, "byte")} of binary data (not text)`, data: { bytes: bytes.length, mime: m ? m[1] : "" } }; }
    }
    let t = bytesToB64(new TextEncoder().encode(a));
    if (o.urlsafe) t = t.replace(/\+/g, "-").replace(/\//g, "_");
    if (o.nopad) t = t.replace(/=+$/, "");
    if (o.wrap) t = t.replace(/(.{76})(?=.)/g, "$1\n");
    return { text: t, note: `${plural(utf8Len(a), "byte")} → ${plural(t.length, "character")}` };
  };
  PURE.url = (a, o) => {
    let text;
    if (o.dir === "dec") {
      try { text = decodeURIComponent(o.mode === "form" ? a.replace(/\+/g, " ") : a); } catch { fail("This is not valid percent-encoding: a % sign is not followed by two hex digits, or the bytes are not UTF-8.", "E-URL-DECODE"); }
    } else if (o.mode === "full") text = encodeURI(a);
    else if (o.mode === "form") text = encodeURIComponent(a).replace(/%20/g, "+");
    else text = encodeURIComponent(a);
    let parts = null;
    const trimmed = a.trim();
    if (trimmed && !/\s/.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
        parts = [["Protocol", u.protocol], ["Host", u.hostname], ...(u.port ? [["Port", u.port]] : []), ...(u.username ? [["User", dec(u.username)]] : []), ["Path", dec(u.pathname)],
          ...[...u.searchParams].map(([k, v]) => [`Query · ${k}`, v]), ...(u.hash ? [["Fragment", dec(u.hash.slice(1))]] : [])];
      } catch { /* not an absolute URL */ }
    }
    return { text, data: { parts }, note: o.dir === "dec" ? "Decoded" : `${plural(a.length, "character")} → ${plural(text.length, "character")}` };
  };
  PURE.utm = (a, o) => {
    const extra = (o.extra || "").split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    let removedN = 0, links = 0, bad = 0;
    const lines = a.split(LINE_SPLIT).map((l) => {
      const raw = l.trim();
      if (!raw) return l;
      try { new URL(raw); } catch { bad++; return l; }
      links++;
      if (o.all) { const m = /^([^?#]*)(?:\?[^#]*)?(#.*)?$/.exec(raw); if (raw.includes("?")) removedN++; return m[1] + (o.keepHash === false ? "" : m[2] || ""); }
      const r = cleanLink(raw, extra);
      removedN += r.removed.length;
      return r.url;
    });
    return {
      text: lines.join("\n"),
      warn: bad ? `${plural(bad, "line")} ${bad === 1 ? "is" : "are"} not a full link (it must start with http:// or https://), so ${bad === 1 ? "it was" : "they were"} left as it is.` : "",
      note: links ? `${plural(links, "link")} cleaned · ${plural(removedN, o.all ? "link had a query removed" : "tracking parameter")} removed`.replace("links had", "had") : "No links found",
    };
  };
  PURE.encodings = (a, o) => {
    if (o.dir === "enc") {
      const r = textCodes(a);
      return { text: r.sections.map(([k, v]) => `${k}:\n${v}`).join("\n\n"), data: r, note: `${plural(r.bytes, "UTF-8 byte")}`, warn: r.unknown.length ? `No Morse code for: ${r.unknown.slice(0, 20).join(" ")}` : "" };
    }
    const r = codesToText(a, o.dir);
    return { text: r.text, warn: r.warn, note: r.count !== undefined ? `${plural(r.count, "byte")} decoded` : "Morse decoded" };
  };
  PURE.sql = (a, o) => {
    const text = formatSql(a, o.mode === "minify", { kw: o.kw, indent: o.indent === "tab" ? "tab" : Number(o.indent) || 2 });
    return { text, ext: "sql", note: o.mode === "minify" ? `${a.length.toLocaleString("en-US")} → ${text.length.toLocaleString("en-US")} characters (${pct(a.length, text.length)})` : `${plural(text.split("\n").length, "line")}` };
  };
  PURE.minify = (a, o) => {
    let lang = o.lang;
    if (lang === "auto") lang = /^\s*</.test(a) ? "html" : "css";
    const text = lang === "html" ? (o.action === "pretty" ? beautifyHtml(a) : minifyHtml(a)) : (o.action === "pretty" ? beautifyCss(a) : minifyCss(a));
    return { text, ext: lang, note: `${lang === "html" ? "HTML" : "CSS"} ${o.action === "pretty" ? "formatted" : "minified"}: ${a.length.toLocaleString("en-US")} → ${text.length.toLocaleString("en-US")} characters (${pct(a.length, text.length)})` };
  };
  PURE.cron = (a, o) => {
    const c = parseCron(a);
    const runs = cronNext(c, new Date(o.now || Date.now()), o.count || 5, Boolean(o.utc)).map((d) => d.getTime());
    return { text: "", data: { desc: describeCron(c), runs, fields: c.fields }, note: describeCron(c) };
  };
  PURE.cidr = (a) => {
    const r = cidrInfo(a);
    return { text: r.rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows: r.rows }, note: `/${r.p} subnet` };
  };
  PURE.base = (a, o) => {
    const n = parseBig(a, Number(o.base));
    const sign = n < 0n ? "-" : "";
    const x = n < 0n ? -n : n;
    const group = (s, k) => s.replace(new RegExp(`\\B(?=(.{${k}})+$)`, "g"), " ");
    const rows = [
      ["Decimal", n.toString(10)], ["Hex", `${sign}0x${x.toString(16).toUpperCase()}`], ["Binary", `${sign}0b${x.toString(2)}`], ["Octal", `${sign}0o${x.toString(8)}`], ["Base 36", `${sign}${x.toString(36).toUpperCase()}`],
      ["Binary (grouped)", sign + group(x.toString(2).padStart(Math.ceil(x.toString(2).length / 4) * 4, "0"), 4)],
      ["Bits needed", String(x === 0n ? 1 : x.toString(2).length)],
    ];
    return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows }, note: "Arbitrary-precision BigInt conversion" };
  };
  PURE.textdiff = (a, o, b) => {
    const words = o.mode === "words";
    const split = (s) => (words ? s.split(/(\s+)/).filter((x) => x !== "") : s.split(LINE_SPLIT));
    const A = split(a), B = split(b);
    if (A.length + B.length > 2_000_000) fail("These texts are too long to compare in the browser. Compare smaller parts or use the oxi CLI.", "E-DIFF-SIZE");
    const key = (x) => { let k = x; if (o.ignoreCase) k = k.toLowerCase(); if (o.ignoreSpace) k = words ? k.replace(/\s+/g, " ") : k.replace(/\s+/g, " ").trim(); return k; };
    const rows = diffSeq(A, B, o.ignoreCase || o.ignoreSpace ? key : undefined);
    const add = rows.filter((r) => r.t === "add").length, del = rows.filter((r) => r.t === "del").length;
    const text = words
      ? rows.map((r) => (r.t === "del" ? `[-${r.v}-]` : r.t === "add" ? `{+${r.v}+}` : r.v)).join("")
      : unifiedDiff(rows, "A", "B");
    const unit = words ? "word" : "line";
    return { text, ext: words ? "txt" : "diff", data: { rows: words ? (rows.length > 40000 ? null : rows) : foldDiff(rows), add, del, words }, note: add || del ? `${plural(add, unit)} added, ${plural(del, unit)} removed` : "The texts are identical" };
  };
  PURE.jsondiff = (a, o, b) => {
    const list = jsonDiff(parseJson(a, "JSON in A"), parseJson(b, "JSON in B"), { arrays: o.arrays });
    const rows = list.map((d) => ({ t: d.t, path: d.path, a: d.a === undefined ? "" : brief(d.a), b: d.b === undefined ? "" : brief(d.b) }));
    const text = rows.map((r) => (r.t === "add" ? `+ ${r.path}: ${r.b}` : r.t === "del" ? `- ${r.path}: ${r.a}` : `~ ${r.path}: ${r.a} → ${r.b}`)).join("\n");
    const n = (t) => rows.filter((r) => r.t === t).length;
    return { text, data: { rows }, note: rows.length ? `${plural(n("add"), "addition")}, ${plural(n("del"), "removal")}, ${plural(n("chg"), "change")}` : "The two documents are equal" };
  };

  /* Lorem ipsum. */
  function makeLorem(o) {
    const n = Math.min(500, Math.max(1, Math.floor(o.count || 1)));
    const word = () => LOREM[randInt(LOREM.length)];
    const sentence = (first) => {
      const len = 6 + randInt(10);
      const w = first ? ["lorem", "ipsum", "dolor", "sit", "amet,", "consectetur", "adipiscing", "elit"] : Array.from({ length: len }, (_, k) => word() + (k > 2 && k < len - 2 && randInt(100) < 12 ? "," : ""));
      const s = w.join(" ");
      return `${s[0].toUpperCase()}${s.slice(1)}.`;
    };
    const start = o.start !== false;
    if (o.unit === "w") {
      const w = Array.from({ length: n }, (_, k) => (start && k < 5 ? LOREM[k] : word()));
      return `${w.join(" ").replace(/^./, (c) => c.toUpperCase())}.`;
    }
    if (o.unit === "s") return Array.from({ length: n }, (_, k) => sentence(start && k === 0)).join(" ");
    return Array.from({ length: n }, (_, p) => Array.from({ length: 4 + randInt(3) }, (_, k) => sentence(start && p === 0 && k === 0)).join(" ")).join("\n\n");
  }
  PURE.lorem = (a, o) => ({ text: makeLorem(o), note: `${o.count} ${o.unit === "w" ? "words" : o.unit === "s" ? "sentences" : "paragraphs"}` });

  if (IN_WORKER) {
    self.onmessage = (ev) => {
      const { id, key, a, o, b } = ev.data;
      try { self.postMessage({ id, r: PURE[key](a, o || {}, b) }); }
      catch (err) { self.postMessage({ id, e: { message: String((err && err.message) || err), code: err && err.code } }); }
    };
    return;
  }

  function safeHref(url) {
    const u = String(url || "").trim();
    if (/^(?:https?:|mailto:)/i.test(u) || /^(?:[#/?.]|[\w-]+(?:[/.#?]|$))/.test(u) && !/^[\w+.-]+:/.test(u)) return u;
    return null;
  }
  function mdInline(text, el) {
    const nodes = [];
    // Characters collect in an array: growing a string and testing its end flattens it each time (O(n^2)).
    let buf = [];
    let escAt = -1; // index of an escaped character, which never makes a hard break
    const flush = () => { if (buf.length) { nodes.push(document.createTextNode(buf.join(""))); buf = []; escAt = -1; } };
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      // Only build the look-ahead window at markup characters (slicing every char was O(n^2)),
      // and bound it so an unmatched "*" or "`" cannot rescan a multi-megabyte paragraph.
      if (!/[\\`![<*_~\n]/.test(c)) { buf.push(c); i++; continue; }
      const rest = text.slice(i, i + 4096);
      let m;
      if (c === "\\" && /[\\`*_{}[\]()#+\-.!~|<>]/.test(text[i + 1] || "")) { buf.push(text[i + 1]); escAt = buf.length - 1; i += 2; continue; }
      if (c === "`" && (m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) {
        flush(); nodes.push(el("code", { text: m[2].replace(/^ (.*) $/, "$1") })); i += m[0].length; continue;
      }
      if (c === "!" && (m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
        flush();
        const href = safeHref(m[2]);
        nodes.push(href ? el("a", { href, rel: "noopener noreferrer", text: `[image: ${m[1] || href}]` }) : document.createTextNode(`[image: ${m[1]}]`));
        i += m[0].length; continue;
      }
      if (c === "[" && (m = /^\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
        flush();
        const href = safeHref(m[2]);
        const kids = mdInline(m[1], el);
        nodes.push(href ? el("a", { href, rel: "noopener noreferrer" }, ...kids) : el("span", {}, ...kids));
        i += m[0].length; continue;
      }
      if (c === "<" && (m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest))) {
        flush(); nodes.push(el("a", { href: m[1], rel: "noopener noreferrer", text: m[1].replace(/^mailto:/i, "") })); i += m[0].length; continue;
      }
      if ((c === "*" || c === "_") && (m = (c === "*" ? /^\*\*(?=\S)([\s\S]*?\S)\*\*/ : /^__(?=\S)([\s\S]*?\S)__(?!\w)/).exec(rest))) {
        flush(); nodes.push(el("strong", {}, ...mdInline(m[1], el))); i += m[0].length; continue;
      }
      if ((c === "*" || c === "_") && (c === "*" || !/\w/.test(text[i - 1] || "")) && (m = (c === "*" ? /^\*(?=\S)([\s\S]*?[^\s*])\*(?!\*)/ : /^_(?=\S)([\s\S]*?\S)_(?!\w)/).exec(rest))) {
        flush(); nodes.push(el("em", {}, ...mdInline(m[1], el))); i += m[0].length; continue;
      }
      if (c === "~" && (m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
        flush(); nodes.push(el("del", {}, ...mdInline(m[1], el))); i += m[0].length; continue;
      }
      if (c === "\n") {
        const last = buf[buf.length - 1];
        if (last === "\\" && escAt !== buf.length - 1) { buf.pop(); flush(); nodes.push(el("br")); }
        else if (last === " " && buf[buf.length - 2] === " ") { while (buf[buf.length - 1] === " ") buf.pop(); flush(); nodes.push(el("br")); }
        else buf.push("\n");
        i++; continue;
      }
      buf.push(c); i++;
    }
    flush();
    return nodes;
  }
  function renderMarkdown(md, el) {
    const lines = md.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
    const out = [];
    let i = 0;
    const isBlank = (l) => !l.trim();
    const listRe = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
    const startsBlock = (l) => /^ {0,3}(?:#{1,6}(?:\s|$)|>|```|~~~|(?:[-*_] *){3,}$)/.test(l) || listRe.test(l);
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) { i++; continue; }
      let m;
      if ((m = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/.exec(line))) {
        const fence = m[1];
        const body = [];
        i++;
        while (i < lines.length && !lines[i].trimStart().startsWith(fence)) body.push(lines[i++]);
        i++;
        const code = el("code", { text: body.join("\n") });
        if (m[2]) code.className = `language-${m[2]}`;
        out.push(el("pre", {}, code));
        continue;
      }
      if ((m = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line))) {
        out.push(el(`h${m[1].length}`, {}, ...mdInline(m[2] || "", el))); i++; continue;
      }
      if (/^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) { out.push(el("hr")); i++; continue; }
      if (/^ {0,3}>/.test(line)) {
        const inner = [];
        while (i < lines.length && !isBlank(lines[i]) && (/^ {0,3}>/.test(lines[i]) || !startsBlock(lines[i]))) inner.push(lines[i++].replace(/^ {0,3}> ?/, ""));
        out.push(el("blockquote", {}, ...renderMarkdown(inner.join("\n"), el)));
        continue;
      }
      if (/\|/.test(line) && i + 1 < lines.length && /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/.test(lines[i + 1])) {
        const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
        const head = cells(line);
        const aligns = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : /^:-+/.test(c) ? "left" : null));
        i += 2;
        const body = [];
        while (i < lines.length && !isBlank(lines[i]) && /\|/.test(lines[i])) body.push(cells(lines[i++]));
        const cellEl = (tag, txt, k) => { const c = el(tag, {}, ...mdInline(txt, el)); if (aligns[k]) c.style.textAlign = aligns[k]; return c; };
        out.push(el("table", {},
          el("thead", {}, el("tr", {}, ...head.map((h, k) => cellEl("th", h, k)))),
          body.length ? el("tbody", {}, ...body.map((r) => el("tr", {}, ...head.map((_, k) => cellEl("td", r[k] || "", k))))) : null,
        ));
        continue;
      }
      if ((m = listRe.exec(line))) {
        const ordered = /\d/.test(m[2]);
        const list = el(ordered ? "ol" : "ul");
        if (ordered && parseInt(m[2], 10) !== 1) list.setAttribute("start", String(parseInt(m[2], 10)));
        const baseIndent = m[1].length;
        while (i < lines.length) {
          const lm = listRe.exec(lines[i]);
          if (!lm || lm[1].length !== baseIndent || /\d/.test(lm[2]) !== ordered) break;
          const contentIndent = lm[0].length;
          const itemLines = [lines[i].slice(contentIndent)];
          i++;
          let sawBlank = false;
          while (i < lines.length) {
            const l = lines[i];
            if (isBlank(l)) { sawBlank = true; itemLines.push(""); i++; continue; }
            const ind = l.length - l.trimStart().length;
            if (ind >= contentIndent || (ind > baseIndent && listRe.test(l))) { itemLines.push(l.slice(Math.min(ind, contentIndent))); i++; sawBlank = false; continue; }
            if (!sawBlank && !startsBlock(l)) { itemLines.push(l.trim()); i++; continue; }
            break;
          }
          while (itemLines.length && !itemLines[itemLines.length - 1].trim()) itemLines.pop();
          let txt = itemLines.join("\n");
          const li = el("li");
          const task = /^\[([ xX])\] /.exec(txt);
          if (task) { li.append(el("input", { type: "checkbox", disabled: true, checked: task[1] !== " " }), " "); txt = txt.slice(4); }
          const kids = renderMarkdown(txt, el);
          if (kids.length === 1 && kids[0].tagName === "P") li.append(...kids[0].childNodes);
          else if (kids.length && kids[0].tagName === "P" && !itemLines.includes("")) { li.append(...kids[0].childNodes); li.append(...kids.slice(1)); }
          else li.append(...kids);
          list.append(li);
          if (i < lines.length && isBlank(lines[i - 1] || "x") && !listRe.test(lines[i])) break;
        }
        out.push(list);
        continue;
      }
      const para = [];
      while (i < lines.length && !isBlank(lines[i]) && (para.length === 0 || !startsBlock(lines[i]))) {
        if (para.length && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i])) {
          out.push(el(lines[i].trim()[0] === "=" ? "h1" : "h2", {}, ...mdInline(para.join("\n").trim(), el)));
          para.length = 0; i++; break;
        }
        para.push(lines[i++].replace(/^ {1,3}/, ""));
      }
      if (para.length) out.push(el("p", {}, ...mdInline(para.join("\n").trim(), el)));
    }
    return out;
  }

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "HEAD", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "SVG", "CANVAS", "TITLE", "META", "LINK"]);
  const BLOCK_TAGS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TR", "UL", "BODY", "HTML", "CAPTION", "DETAILS", "SUMMARY"]);

  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    // Output pieces go in an array and only the tail is inspected: appending to one long string
    // and testing its end (regex $ or endsWith) flattens it every time, which is O(n^2).
    const parts = [];
    const lastCh = () => { for (let k = parts.length - 1; k >= 0; k--) if (parts[k]) return parts[k][parts[k].length - 1]; return ""; };
    const trimTail = () => { while (parts.length) { const p = parts[parts.length - 1].replace(/[ \t]+$/, ""); if (p) { parts[parts.length - 1] = p; return; } parts.pop(); } };
    const nl = (n) => {
      trimTail();
      if (!parts.length) return;
      let have = 0;
      for (let k = parts.length - 1; k >= 0 && have < n; k--) {
        const p = parts[k];
        let j = p.length - 1;
        while (j >= 0 && p[j] === "\n" && have < n) { have++; j--; }
        if (j >= 0) break;
      }
      if (have < n) parts.push("\n".repeat(n - have));
    };
    function walk(node, pre) {
      if (node.nodeType === 3) {
        let t = node.nodeValue;
        if (!pre) { t = t.replace(/[ \t\r\n\f]+/g, " "); const l = lastCh(); if (!l || l === "\n" || l === " ") t = t.replace(/^ /, ""); }
        if (t) parts.push(t);
        return;
      }
      if (node.nodeType !== 1 || SKIP_TAGS.has(node.tagName)) return;
      const tag = node.tagName;
      if (tag === "BR") { if (lastCh() === " ") parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1); parts.push("\n"); return; }
      if (tag === "IMG") { const alt = node.getAttribute("alt"); if (alt) parts.push(alt); return; }
      const block = BLOCK_TAGS.has(tag);
      const para = /^(?:P|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE|HR)$/.test(tag);
      if (block) nl(para ? 2 : 1);
      if (tag === "LI") parts.push(node.parentElement && node.parentElement.tagName === "OL" ? `${Array.prototype.indexOf.call(node.parentElement.children, node) + 1}. ` : "• ");
      if ((tag === "TD" || tag === "TH") && node.previousElementSibling) parts.push("\t");
      for (const k of node.childNodes) walk(k, pre || tag === "PRE" || tag === "TEXTAREA");
      if (block) nl(para ? 2 : 1);
    }
    walk(doc.body || doc.documentElement, false);
    return parts.join("").replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function htmlToMarkdown(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const esc = (t) => t.replace(/([\\`*_[\]])/g, "\\$1").replace(/^(\s*)([-+]|\d+\.|#{1,6})(?=\s)/gm, "$1\\$2").replace(/^(\s*)>/gm, "$1\\>");
    function inline(node, pre) {
      let s = "";
      for (const k of node.childNodes) {
        if (k.nodeType === 3) { s += pre ? k.nodeValue : esc(k.nodeValue.replace(/[ \t\r\n\f]+/g, " ")); continue; }
        if (k.nodeType !== 1 || SKIP_TAGS.has(k.tagName)) continue;
        if (BLOCK_TAGS.has(k.tagName)) { s += `\n\n${block(k).trim()}\n\n`; continue; }
        const t = k.tagName;
        const inner = () => inline(k, pre);
        const wrap = (mark) => { const v = inner(); const mm = /^(\s*)([\s\S]*?)(\s*)$/.exec(v); return mm[2] ? `${mm[1]}${mark}${mm[2]}${mark}${mm[3]}` : v; };
        if (t === "BR") s += "  \n";
        else if (t === "STRONG" || t === "B") s += wrap("**");
        else if (t === "EM" || t === "I") s += wrap("*");
        else if (t === "DEL" || t === "S" || t === "STRIKE") s += wrap("~~");
        else if (t === "CODE" || t === "KBD" || t === "SAMP") { const v = k.textContent; const ticks = "`".repeat(Math.max(1, ...(v.match(/`+/g) || [""]).map((x) => x.length + 1))); s += `${ticks}${/^`|`$/.test(v) ? ` ${v} ` : v}${ticks}`; }
        else if (t === "A") { const href = k.getAttribute("href"); const v = inner().trim(); s += href && !/^\s*javascript:/i.test(href) ? `[${v || href}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})` : v; }
        else if (t === "IMG") { const src = k.getAttribute("src") || ""; s += `![${esc(k.getAttribute("alt") || "")}](${src.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`; }
        else s += inner();
      }
      return s;
    }
    function list(node) {
      const ordered = node.tagName === "OL";
      let n = Number(node.getAttribute("start")) || 1;
      const items = [];
      for (const li of node.children) {
        if (li.tagName !== "LI") continue;
        const marker = ordered ? `${n++}. ` : "- ";
        const body = block(li).trim().split("\n");
        items.push(`${marker}${body[0] || ""}${body.slice(1).map((l) => (l ? `\n${" ".repeat(marker.length)}${l}` : "\n")).join("")}`);
      }
      return items.join("\n");
    }
    function block(node) {
      const parts = [];
      let line = "";
      const flushLine = () => { if (line.trim()) parts.push(line.replace(/^[ \t]+|[ \t]+$/g, "").replace(/ {2,}/g, " ").replace(/ ?\n /g, "\n")); line = ""; };
      for (const k of node.childNodes) {
        if (k.nodeType === 3) { line += esc(k.nodeValue.replace(/[ \t\r\n\f]+/g, " ")); continue; }
        if (k.nodeType !== 1 || SKIP_TAGS.has(k.tagName)) continue;
        const t = k.tagName;
        if (!BLOCK_TAGS.has(t)) { line += inline({ childNodes: [k] }, false); continue; }
        flushLine();
        if (/^H[1-6]$/.test(t)) parts.push(`${"#".repeat(Number(t[1]))} ${inline(k, false).trim().replace(/\n+/g, " ")}`);
        else if (t === "P") { const v = inline(k, false).trim(); if (v) parts.push(v.replace(/[ \t]+\n/g, (x) => (x.startsWith("  ") ? x : "\n")).replace(/\n /g, "\n")); }
        else if (t === "UL" || t === "OL") parts.push(list(k));
        else if (t === "PRE") { const code = k.querySelector("code"); const lang = code && /language-([\w+-]+)/.exec(code.className || ""); const v = k.textContent.replace(/\n$/, ""); const fence = "`".repeat((v.match(/`{3,}/g) || [""]).reduce((m, x) => Math.max(m, x.length + 1), 3)); parts.push(`${fence}${lang ? lang[1] : ""}\n${v}\n${fence}`); }
        else if (t === "BLOCKQUOTE") parts.push(block(k).trim().split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
        else if (t === "HR") parts.push("---");
        else if (t === "TABLE") {
          const rows = [...k.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(c, false).trim().replace(/\|/g, "\\|").replace(/\n+/g, " ")));
          if (rows.length) {
            const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
            const pad = (r) => [...r, ...Array(w - r.length).fill("")];
            parts.push([`| ${pad(rows[0]).join(" | ")} |`, `| ${Array(w).fill("---").join(" | ")} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`)].join("\n"));
          }
        } else parts.push(block(k).trim());
      }
      flushLine();
      return parts.filter((p) => p.trim()).join("\n\n");
    }
    return block(doc.body || doc.documentElement).replace(/\n{3,}/g, "\n\n").trim();
  }

  const WORDS = "amber anchor apple arrow atlas badge baker bamboo barrel beacon berry birch blade bloom board bolt border boulder brass breeze brick bridge bronze brook brush bucket cabin cable cactus canyon carbon cedar chain chalk cedar chest cider cinder cipher circle cliff cloak clock cloud clover cobalt comet compass copper coral corner crater creek crest crown crystal cube current cypress dagger dawn delta denim desert diamond diesel dock dolphin domino dragon drift drum dusk eagle earth ember emerald engine epoch falcon feather fern fiber field figment Finch flame flint float flora flute focus forge fossil frost galaxy garden garnet gear glacier globe granite grape graph gravel harbor hazel helium heron hollow honey horizon humble ivory jacket jade jasmine juniper kayak kernel kettle kindle koala lagoon lantern larch laser laurel lava lemon lens leopard lichen light lime linen lion lotus lunar magnet maple marble margin marsh matrix meadow melon mercury meteor mica mint mirror mist model monarch moon moss motor mountain mulberry nectar needle neon nest nettle nickel nightingale nimble north oak oasis obsidian ocean olive onyx opal orbit orchid ore otter owl oxide oyster palm panda paper parallel parcel park parrot paste path pearl pebble cedar pelican pepper perch petal pewter phoenix piano pine pioneer pixel planet plasma quartz quilt quiver rabbit radar radio radish raft rain raven redwood reef relay ribbon ridge ripple river robin rocket rosewood ruby rudder saffron sage salmon salt sand sapphire satin Saturn cedar scarab scarlet scepter school sconce scout scroll sea seal cedar seed sequoia shadow shale shell shield shimmer shore sierra signal silk silver slate sled slope prism snow solar sonic spark sparrow spear sphere spice spider spire spirit sponge spruce square squirrel stable staff stage starling statue steam steel stem step sterling stone stork storm strand stream stride studio summit sunbeam sundial sunrise sunset surf swallow swan swift sycamore symbol tablet talon tangent taper tapestry target cedar teal temple tempo tensor terrace thistle thorn thread thrift thrush thunder thyme tide tiger timber tin titan toast topaz torch tornado torrent totem tower trace track trail train tranquil treasure tree trek tremor trend triad tribe trident trigger trio tripod triumph trolley trophy trout trumpet trunk trust tulip tundra tunnel turbine turf turkey turquoise turtle tusk twilight twin twist umber umbrella unicorn union unit unity universe upland urchin urn valley valor valve vanilla vapor vault vector velvet veneer venture venus veranda verdict verge vertex vessel vestige veteran viaduct vibrant victor video view vigil vigor village vine vinegar violet violin viper virtue vision vista vital vivid vocal vodka voice void volcano volley volt volume vortex voyage waffle wagon waist walnut walrus wand wander ward warm warmth warn warp warren wash wasp watch water watt wave wax wayfarer wealth weapon wear weather weave web wedge weed week weigh weight weird welcome weld well welt west wet whale wharf wheat wheel whelp where whet whey whiff while whim whine whip whirl whisk whisper whistle white whittle whole wick wide widow width wield wife wig wild wile will willow wilt wily win winch wind window wine wing wink winner winter wipe wire wisdom wise wish wisp wistful wit witch with wither witness witticism wizard wobble woe woke wolf woman womb won wonder wont wood wool word work world worm worn worry worse worst worth worthy would wound woven wrack wrath wreak wreath wreck wren wrench wrest wrestle wretch wriggle wring wrinkle wrist write writhe wrong wrote wrought wrung wry".split(/\s+/);
  const WORD_LIST = [...new Set(WORDS.map((w) => w.toLowerCase()))];


  /* ================================================ 3. scaffold (page only) */
  const SAMPLE_JSON = JSON.stringify({ project: "Oxibench", version: "0.1.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "image.compress", "apple.ocr"], owner: { team: "core", contact: null } }, null, 2);
  const SAMPLE_CSV = "name,role,ms\npdf.merge,transform,16.9\noffice.md,convert,14.6\ncrypto.hash,inspect,7.8\npdf.merge,transform,16.9";
  const SAMPLE_PROSE = "Oxibench converts PDFs, images, audio and documents right in your browser.\nNothing is uploaded: the work happens on this device.\n\nIt also ships a command line tool, so the same engine can run in scripts.";
  const BIG = 100000; // characters: from here on, heavy work moves to a Web Worker
  const SHOW_MAX = 300000; // characters shown in an output box; Copy and Download always use everything
  const MIME = { json: "application/json", csv: "text/csv", tsv: "text/tab-separated-values", yaml: "application/yaml", toml: "application/toml", html: "text/html", css: "text/css", sql: "application/sql", svg: "image/svg+xml", md: "text/markdown", diff: "text/x-diff", txt: "text/plain" };

  const STYLES = `
.tx-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px}
.tx-meta{margin-left:auto;font:12px/16px var(--font-mono);color:var(--text-tertiary);text-align:right;min-width:0;overflow-wrap:anywhere}
.tx-edit,.tx-out{display:grid;gap:0;min-width:0}
.tx-ta{width:100%}
.tx-view:empty{display:none}
.tx-view{margin:0;display:grid;gap:12px;min-width:0}
.tx-list{display:grid;border:1px solid var(--border-subtle);border-radius:var(--radius-md);overflow:hidden;background:var(--bg-canvas)}
.tx-row{display:grid;grid-template-columns:minmax(96px,170px) minmax(0,1fr) auto;gap:6px 12px;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle)}
.tx-row:first-child{border-top:0}
.tx-row__k{font:600 11px/14px var(--font-sans);letter-spacing:.07em;text-transform:uppercase;color:var(--text-tertiary)}
.tx-row__v{font:500 13.5px/20px var(--font-mono);overflow-wrap:anywhere;white-space:pre-wrap;min-width:0}
.tx-row__v.is-big{font-size:22px;line-height:28px;font-weight:600}
.tx-code{margin:0;padding:12px 14px;font:400 13px/20px var(--font-mono);border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-canvas);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;user-select:text}
.tx-note{margin:0;font-size:12.5px;line-height:18px;color:var(--text-tertiary)}
.tx-pass{font:600 clamp(18px,3vw,26px)/1.35 var(--font-mono);overflow-wrap:anywhere;padding:14px 16px;border-radius:var(--radius-md);border:1px solid var(--border-subtle);background:var(--bg-canvas);user-select:all;min-height:56px}
.tx-chips{display:flex;flex-wrap:wrap;gap:6px}
.tx-chip{height:32px;padding:0 10px;border-radius:var(--radius-md);border:1px solid var(--border-strong);background:var(--bg-surface);font:500 12.5px/1 var(--font-mono);cursor:pointer;color:var(--text-primary)}
.tx-chip:hover{border-color:var(--border-control);background:var(--bg-elevated)}
.tx-ins{background:var(--success-surface);color:var(--success);text-decoration:none;border-radius:2px}
.tx-del{background:var(--danger-surface);color:var(--danger);text-decoration:line-through;border-radius:2px}
.tx-mark{background:var(--accent-surface);color:var(--accent-text);border-radius:2px;box-shadow:0 0 0 1px var(--accent-border)}
.tx-colorrow{display:grid;grid-template-columns:44px minmax(0,1fr);gap:8px;align-items:center}
.tx-pick{width:44px;height:40px;padding:2px;border:1px solid var(--border-strong);border-radius:var(--radius-md);background:var(--bg-surface);cursor:pointer}
.tx-sw{display:inline-block;width:18px;height:18px;border-radius:4px;border:1px solid var(--border-strong);vertical-align:-4px;margin-right:6px}
.tx-big{height:96px;border-radius:var(--radius-md);border:1px solid var(--border-strong)}
.tx-sws{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px}
.tx-swb{display:grid;gap:4px;padding:6px;text-align:left;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-surface);cursor:pointer;color:var(--text-primary);min-height:40px}
.tx-swb:hover{border-color:var(--border-control)}
.tx-swb__c{display:block;height:44px;border-radius:6px;border:1px solid var(--border-subtle)}
.tx-swb__n{font:600 11px/14px var(--font-sans);letter-spacing:.06em;text-transform:uppercase;color:var(--text-tertiary)}
.tx-swb__v{font:500 12px/16px var(--font-mono);overflow-wrap:anywhere}
.tx-contrast{display:grid;gap:6px;padding:18px 20px;border-radius:var(--radius-md);border:1px solid var(--border-strong);background:#fff;color:#767676}
.tx-contrast strong{font-size:24px;line-height:32px}
.tx-ratio{font:600 clamp(32px,6vw,52px)/1.1 var(--font-mono)}
.tx-pass-b,.tx-fail-b{font:600 12px/16px var(--font-sans);padding:3px 10px;border-radius:999px}
.tx-pass-b{background:var(--success-surface);color:var(--success)}
.tx-fail-b{background:var(--danger-surface);color:var(--danger)}
.tx-stops{display:grid;gap:8px}
.tx-stop2{display:grid;grid-template-columns:44px minmax(0,1fr) 84px auto;gap:8px;align-items:center}
.tx-preview{height:120px;border-radius:var(--radius-md);border:1px solid var(--border-strong)}
.tx-stage{display:grid;place-items:center;min-height:200px;padding:28px;border-radius:var(--radius-md);border:1px solid var(--border-subtle);position:relative;overflow:hidden}
.tx-shadowbox{width:160px;height:110px;display:grid;place-items:center;background:#fff;color:#444;border-radius:12px;font:500 13px/1 var(--font-sans)}
.tx-stage--art{background:linear-gradient(135deg,#4facfe,#a855f7 55%,#f97316)}
.tx-blob{position:absolute;border-radius:50%;filter:blur(2px)}
.tx-blob--a{width:120px;height:120px;background:#fde047;left:12%;top:14%}
.tx-blob--b{width:90px;height:90px;background:#22d3ee;right:14%;bottom:12%}
.tx-glass{position:relative;display:grid;gap:4px;padding:22px 28px;color:#fff;min-width:200px;text-shadow:0 1px 2px rgba(0,0,0,.25)}
.tx-clampbox{display:grid;gap:6px;padding:16px 18px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);overflow:hidden}
.tx-clampbox__t{line-height:1.15;font-weight:600;overflow-wrap:anywhere}
.tx-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.tx-fig{margin:0;display:grid;gap:6px;min-width:0}
.tx-nosample .sx-file__sample{display:none}
.tx-clock{padding:8px 0 4px;text-align:center;font:600 clamp(44px,8vw,72px)/1.1 var(--font-mono);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.tx-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;align-items:end}
.tx-perm{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.tx-mini{width:100%;height:12px;border-radius:6px;border:1px solid var(--border-subtle)}
.tx-stop{display:grid;grid-template-columns:36px minmax(0,1fr) 84px 36px;gap:8px;align-items:center}
.tx-stop input[type=color]{width:36px;height:36px;padding:2px}
@media (max-width:560px){.tx-two{grid-template-columns:minmax(0,1fr)}.tx-stop2{grid-template-columns:44px minmax(0,1fr) 72px}.tx-stop2 .btn{grid-column:1/-1}.tx-row{grid-template-columns:minmax(0,1fr) auto}.tx-row__k{grid-column:1/-1}.tx-perm{grid-template-columns:minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){.tx-ins,.tx-del{transition:none}}`;
  function injectStyles() {
    if (document.getElementById("tx-style")) return;
    const st = document.createElement("style");
    st.id = "tx-style";
    st.textContent = STYLES;
    document.head.append(st);
  }

  // Run a PURE function in a Web Worker so a huge input never freezes the page; falls back to the page itself.
  function makeRunner() {
    let worker = null, pending = null, seq = 0, dead = !SCRIPT_URL || typeof Worker === "undefined";
    function cancel(why) {
      if (worker) { worker.terminate(); worker = null; }
      if (pending) { const p = pending; pending = null; clearTimeout(p.timer); p.reject(Object.assign(new Error(why || "cancelled"), { cancelled: true })); }
    }
    function call(key, a, o, b, timeoutMs) {
      if (pending) cancel();
      return new Promise((resolve, reject) => {
        if (dead) { try { resolve(PURE[key](a, o, b)); } catch (err) { reject(err); } return; }
        try { worker = worker || new Worker(SCRIPT_URL); } catch { dead = true; try { resolve(PURE[key](a, o, b)); } catch (err) { reject(err); } return; }
        const id = ++seq;
        const timer = timeoutMs ? setTimeout(() => {
          if (!pending || pending.id !== id) return;
          const p = pending; pending = null;
          if (worker) { worker.terminate(); worker = null; }
          p.reject(new ToolError(`Stopped after ${timeoutMs / 1000} s: this pattern takes far too long on this text (catastrophic backtracking). Simplify the pattern.`, "E-REGEX-TIMEOUT"));
        }, timeoutMs) : 0;
        pending = { id, resolve, reject, timer };
        worker.onmessage = (ev) => {
          if (!pending || ev.data.id !== id) return;
          const p = pending; pending = null; clearTimeout(p.timer);
          if (ev.data.e) p.resolve({ __error: ev.data.e }); else p.resolve(ev.data.r);
        };
        worker.onerror = () => {
          if (!pending || pending.id !== id) return;
          const p = pending; pending = null; clearTimeout(p.timer);
          worker = null; dead = true;
          try { p.resolve(PURE[key](a, o, b)); } catch (err) { p.reject(err); }
        };
        worker.postMessage({ id, key, a, o, b });
      });
    }
    return { call, cancel };
  }

  function controls(ctx) {
    const { el } = ctx;
    const mkCtl = (node, input, get, set) => {
      const subs = [];
      const ctl = { node, input, get, set: (v) => { set(v); }, listen: (fn) => { subs.push(fn); }, fire: () => subs.forEach((f) => f()) };
      return ctl;
    };
    const wrap = (label, input, cls) => el("label", { class: `sx-field${cls ? ` ${cls}` : ""}` }, el("span", { text: label }), input);
    return {
      select(key, label, pairs, def) {
        const pr = ctx.prefs(key, def);
        const s = el("select", { "aria-label": label, "data-opt": key }, ...pairs.map(([v, t]) => el("option", { value: v, text: t })));
        const v = String(pr.get());
        s.value = pairs.some(([x]) => x === v) ? v : def;
        const c = mkCtl(wrap(label, s), s, () => s.value, (x) => { s.value = x; });
        s.addEventListener("input", () => { pr.set(s.value); c.fire(); });
        return c;
      },
      check(key, label, def) {
        const pr = ctx.prefs(key, def);
        const cb = el("input", { type: "checkbox", "data-opt": key });
        cb.checked = Boolean(pr.get());
        const c = mkCtl(el("label", { class: "sx-check" }, cb, label), cb, () => cb.checked, (x) => { cb.checked = Boolean(x); });
        cb.addEventListener("input", () => { pr.set(cb.checked); c.fire(); });
        return c;
      },
      number(key, label, def, a = {}) {
        const pr = ctx.prefs(key, def);
        const inp = el("input", { type: "number", inputmode: "decimal", "aria-label": label, "data-opt": key, min: a.min !== undefined ? String(a.min) : null, max: a.max !== undefined ? String(a.max) : null, step: a.step !== undefined ? String(a.step) : "any" });
        const v = pr.get();
        inp.value = String(typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? v : def);
        const c = mkCtl(wrap(label, inp), inp, () => (inp.value.trim() === "" ? NaN : Number(inp.value)), (x) => { inp.value = String(x); });
        inp.addEventListener("input", () => { pr.set(inp.value); c.fire(); });
        return c;
      },
      text(key, label, def, a = {}) {
        const pr = a.remember === false ? { get: () => def, set() {} } : ctx.prefs(key, def);
        const inp = el("input", { type: a.type || "text", "aria-label": label, "data-opt": key, placeholder: a.placeholder || "", spellcheck: "false", autocomplete: "off" });
        inp.value = String(pr.get());
        const c = mkCtl(wrap(label, inp, a.grow ? "sx-field--grow" : ""), inp, () => inp.value, (x) => { inp.value = x; });
        inp.addEventListener("input", () => { pr.set(inp.value); c.fire(); });
        return c;
      },
      range(key, label, def, a) {
        const pr = ctx.prefs(key, def);
        const r = el("input", { type: "range", min: String(a.min), max: String(a.max), step: String(a.step || 1), "aria-label": label, "data-opt": key });
        const out = el("output", { text: "" });
        const fmt = a.fmt || ((x) => String(x));
        const start = Number(pr.get());
        r.value = String(Number.isFinite(start) ? start : def);
        out.textContent = fmt(Number(r.value));
        const c = mkCtl(el("label", { class: "sx-field" }, el("span", {}, `${label}: `, out), r), r, () => Number(r.value), (x) => { r.value = String(x); out.textContent = fmt(Number(r.value)); });
        r.addEventListener("input", () => { out.textContent = fmt(Number(r.value)); pr.set(Number(r.value)); c.fire(); });
        return c;
      },
      seg(key, label, pairs, def) {
        const pr = ctx.prefs(key, def);
        let cur = pairs.some(([x]) => x === pr.get()) ? pr.get() : def;
        const btns = pairs.map(([v, t]) => el("button", { type: "button", "data-v": v, text: t, onClick: () => { set(v); pr.set(v); c.fire(); } }));
        const set = (v) => { cur = v; for (const b of btns) b.setAttribute("aria-pressed", String(b.dataset.v === v)); };
        const node = el("div", { class: "sx-field", role: "group", "aria-label": label }, el("span", { text: label }), el("div", { class: "sx-seg" }, ...btns));
        const c = mkCtl(node, btns[0], () => cur, set);
        set(cur);
        return c;
      },
    };
  }

  const toolCode = (ctx, fallback) => `E-${String(fallback || ctx.tool.kind.split(":")[1] || "TEXT").toUpperCase()}-INPUT`;

  async function readTextFile(file) {
    if (file.size > 25 * 1048576) throw new ToolError("This file is over 25 MB, which is too much for a text box. Use the oxi command line for large files.", "E-FILE-SIZE");
    const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
    if (head.includes(0)) throw new ToolError("This looks like a binary file, not text. Pick a text file.", "E-FILE-BINARY");
    return file.text();
  }

  function makeEditor(ctx, def) {
    const { el } = ctx;
    const ta = el("textarea", { class: "tx-ta", rows: String(def.rows || 10), spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off", "aria-label": def.label, placeholder: def.placeholder || "", "data-tx": def.key });
    const meta = el("span", { class: "tx-meta" });
    const fileIn = el("input", { type: "file", hidden: true, accept: def.accept || "" });
    const subs = [];
    const btn = (text, fn) => el("button", { type: "button", class: "btn btn--ghost btn--sm", text, onClick: fn });
    const clearBtn = btn("Clear", () => { api.set(""); ta.focus(); });
    const touch = () => {
      const n = ta.value.length;
      meta.textContent = n ? `${n.toLocaleString("en-US")} characters` : "";
      clearBtn.disabled = !n;
    };
    const api = {
      key: def.key, ta,
      get value() { return ta.value; },
      set(v) { ta.value = v; touch(); subs.forEach((f) => f()); },
      listen(fn) { subs.push(fn); },
      async loadFile(file) {
        try { api.set(await readTextFile(file)); ctx.toast(`Loaded ${file.name}`, "ok"); }
        catch (err) { ctx.toast(err.message || "Could not read this file.", "err"); }
      },
    };
    const sampleText = () => (typeof def.sample === "function" ? def.sample() : def.sample);
    api.node = el("div", { class: "tx-edit" }, ta,
      el("div", { class: "tx-bar" },
        btn("Paste", async () => {
          try {
            const t = await navigator.clipboard.readText();
            if (t) api.set(t); else ctx.toast("The clipboard is empty.", "info");
          } catch { ctx.toast("The browser blocked clipboard access. Press Ctrl/⌘+V inside the box instead.", "info"); ta.focus(); }
        }),
        def.sample !== undefined ? btn("Try a sample", () => api.set(sampleText())) : null,
        btn("Open file", () => fileIn.click()),
        clearBtn, meta, fileIn));
    fileIn.addEventListener("change", () => { const f = fileIn.files && fileIn.files[0]; fileIn.value = ""; if (f) api.loadFile(f); });
    ta.addEventListener("input", () => { touch(); subs.forEach((f) => f()); });
    touch();
    return api;
  }

  function liveTool(ctx, cfg) {
    injectStyles();
    const { el } = ctx;
    const editors = cfg.inputs.map((d) => makeEditor(ctx, d));
    const byKey = Object.fromEntries(editors.map((e) => [e.key, e]));
    const ctls = cfg.controls || {};
    const runner = makeRunner();
    let seq = 0, timer = 0, busyTimer = 0, last = null;
    const outTa = cfg.noText ? null : el("textarea", { class: "tx-ta", readonly: true, rows: String((cfg.out && cfg.out.rows) || 10), spellcheck: "false", "aria-label": (cfg.out && cfg.out.label) || "Output", placeholder: (cfg.out && cfg.out.placeholder) || "The result appears here.", "data-tx": "out" });
    const view = el("div", { class: "tx-view", "data-tx": "view" });
    const meta = el("span", { class: "tx-meta", "data-tx": "note" });
    const cut = el("p", { class: "tx-note", hidden: true });
    const sb = (text, fn, cls) => el("button", { type: "button", class: `btn ${cls || "btn--ghost"} btn--sm`, text, onClick: fn });
    const copyBtn = sb("Copy", () => ctx.copy(fullText(), "result"), "btn--primary");
    // Copy is the main button of a live tool; when the tool also has a primary action (generators:
    // "Generate new"), that one is the page's only primary and Copy goes ghost.
    queueMicrotask(() => { if (copyBtn.closest(".sx-wb")?.querySelector(".sx-wb__act .sx-act")) copyBtn.classList.replace("btn--primary", "btn--ghost"); });
    const dlBtn = sb("Download", () => download());
    const useBtn = cfg.noChain || !editors.length ? null : sb("Use as input", () => { editors[0].set(fullText()); editors[0].ta.focus(); });
    const cancelBtn = sb("Cancel", () => { runner.cancel(); ++seq; busy(false); ctx.status("info", "Cancelled. Change the input to run again."); });
    cancelBtn.hidden = true;
    const extraBtns = (cfg.outButtons || []).map((b) => sb(b.label, () => b.run(last), b.cls));
    const tbar = el("div", { class: "tx-bar" }, copyBtn, dlBtn, ...extraBtns, useBtn, cancelBtn, meta);
    const fullText = () => (last && typeof last.text === "string" ? last.text : "");
    const download = () => {
      const ext = (last && last.ext) || (cfg.out && cfg.out.ext) || "txt";
      ctx.download(fullText(), `${(cfg.out && cfg.out.name) || `oxibench-${ctx.tool.id}`}.${ext}`, MIME[ext] || "text/plain");
    };
    const setButtons = () => {
      const has = fullText().length > 0 || Boolean(last && last.copyable);
      copyBtn.disabled = !has;
      dlBtn.disabled = !has;
      if (useBtn) useBtn.disabled = !fullText().length;
      for (const b of extraBtns) b.disabled = !last;
    };
    const busy = (on) => { cancelBtn.hidden = !on; clearTimeout(busyTimer); if (!on) ctx.status(null); };
    function clearOutput() {
      last = null;
      if (outTa) outTa.value = "";
      view.textContent = "";
      meta.textContent = "";
      cut.hidden = true;
      setButtons();
    }
    function show(res) {
      last = res;
      const text = typeof res.text === "string" ? res.text : "";
      if (outTa) {
        outTa.value = text.length > SHOW_MAX ? text.slice(0, SHOW_MAX) : text;
        cut.hidden = text.length <= SHOW_MAX;
        if (text.length > SHOW_MAX) cut.textContent = `Showing the first ${SHOW_MAX.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters. Copy and Download use all of it.`;
      }
      view.textContent = "";
      if (cfg.view) cfg.view(res, view);
      meta.textContent = res.note || "";
      if (res.warn) ctx.status("warn", res.warn); else ctx.status(null);
      setButtons();
    }
    function showError(err) {
      clearOutput();
      const msg = String((err && err.message) || err).replace(/^(?:Error|TypeError|SyntaxError|RangeError): /, "").split("\n")[0].slice(0, 300);
      ctx.status("err", msg, { code: (err && err.code) || toolCode(ctx, cfg.code) });
    }
    const total = () => editors.reduce((n, e) => n + e.ta.value.length, 0);
    async function exec() {
      const my = ++seq;
      const vals = {};
      for (const e of editors) vals[e.key] = e.ta.value;
      if (!cfg.runEmpty && editors.length && editors.every((e) => !e.ta.value.length)) { runner.cancel(); busy(false); clearOutput(); ctx.status(null); return; }
      const o = cfg.collect ? cfg.collect() : Object.fromEntries(Object.entries(ctls).map(([k, c]) => [k, c.get()]));
      const n = total();
      const risky = cfg.work && PURE[cfg.work] && PURE[cfg.work].risky;
      const useWorker = cfg.work && (n >= BIG || risky);
      let res;
      try {
        if (useWorker) {
          busyTimer = setTimeout(() => { if (my === seq) { ctx.status("busy", "Working…", { autoHide: false }); cancelBtn.hidden = false; } }, 250);
          res = await runner.call(cfg.work, vals.a, o, vals.b, risky ? 2000 : 0);
          clearTimeout(busyTimer);
          if (res && res.__error) throw new ToolError(res.__error.message, res.__error.code);
        } else if (cfg.work) res = PURE[cfg.work](vals.a, o, vals.b);
        else {
          if (n >= BIG) { busyTimer = setTimeout(() => { if (my === seq) ctx.status("busy", "Working…", { autoHide: false }); }, 250); await new Promise((r) => setTimeout(r, 0)); }
          res = await cfg.compute(vals, o);
          clearTimeout(busyTimer);
        }
      } catch (err) {
        clearTimeout(busyTimer);
        if (err && err.cancelled) return;
        if (my !== seq) return;
        cancelBtn.hidden = true;
        showError(err);
        return;
      }
      if (my !== seq) return;
      cancelBtn.hidden = true;
      if (res && res.empty) { clearOutput(); ctx.status(null); return; }
      show(res);
    }
    function schedule(now) {
      clearTimeout(timer);
      const n = total();
      timer = setTimeout(exec, now ? 0 : n > 1000000 ? 500 : n > BIG ? 250 : 90);
    }
    editors.forEach((e) => e.listen(() => schedule()));
    Object.values(ctls).forEach((c) => c.listen(() => schedule(true)));
    ctx.onCleanup(() => { clearTimeout(timer); clearTimeout(busyTimer); runner.cancel(); });

    const inNodes = [...(cfg.before || []), ...(editors.length > 1 ? [el("div", { class: "sx-split" }, ...editors.map((e) => e.node))] : editors.map((e) => e.node)), ...(cfg.after || [])];
    if (inNodes.length) ctx.input(cfg.inTitle || (editors.length > 1 ? "Inputs" : "Input"), ...inNodes);
    // Generators with a visual result (a shadow, a gradient) show it first, in the output: the input
    // column only holds what the user types or picks (DESIGN.md §3, archetype "generate").
    if (cfg.preview && cfg.preview.length) ctx.output(cfg.previewTitle || "Preview", ...cfg.preview);
    // The readable result (a big value, swatches, a table, a rendered preview) comes first; the
    // copyable text and its Copy / Download bar follow, the same order in every live tool.
    ctx.output((cfg.out && cfg.out.title) || "Output", view, ...(outTa ? [outTa, cut] : []), tbar);

    // Files from the home screen, "Use in…" or a drop/paste anywhere.
    let focused = editors[0];
    editors.forEach((e) => e.ta.addEventListener("focus", () => { focused = e; }));
    const takeFiles = async (fs) => {
      const list = fs.filter(Boolean);
      if (!list.length || !editors.length) return;
      if (editors.length > 1 && list.length > 1) { await editors[0].loadFile(list[0]); await editors[1].loadFile(list[1]); }
      else await focused.loadFile(list[0]);
    };
    const handler = cfg.onFiles || takeFiles;
    if (editors.length || cfg.onFiles) ctx.acceptFiles(handler);
    setButtons();
    if (ctx.files && ctx.files.length && (editors.length || cfg.onFiles)) handler(ctx.files);
    else if (cfg.runEmpty) exec();
    return { editors, byKey, schedule, exec, show, clearOutput, view, outTa };
  }

  /* ---- small view helpers shared by the runners */
  function kvView(ctx, rows, o = {}) {
    const { el } = ctx;
    return el("div", { class: "tx-list", role: "list" }, ...rows.map(([k, v, extra]) => el("div", { class: "tx-row", role: "listitem" },
      el("span", { class: "tx-row__k", text: k }),
      el("span", { class: `tx-row__v${extra && extra.big ? " is-big" : ""}`, text: String(v) }),
      o.copy === false ? el("span") : el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy", "aria-label": `Copy ${k}`, onClick: () => ctx.copy(String(extra && extra.copy !== undefined ? extra.copy : v), k) }))));
  }
  function tableView(ctx, head, rows, numFrom = 99) {
    const { el } = ctx;
    return el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" },
      el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", { class: i >= numFrom ? "num" : null, text: h })))),
      el("tbody", {}, ...rows.map((r) => el("tr", {}, ...r.map((c, i) => el("td", { class: i >= numFrom ? "num" : null, text: String(c) })))))));
  }


  /* ================================================ 4a. DATA */
  E.data = function runData(mount, ctx) {
    injectStyles(); // every runner owns its styles: a tool opened first (deep link) must not look unstyled
    const mode = ctx.tool.kind.split(":")[1] || "json";
    const { el } = ctx;
    const C = controls(ctx);
    const DELIMS_OPT = [["auto", "Auto-detect"], [",", "Comma"], [";", "Semicolon"], ["\t", "Tab"], ["|", "Pipe"]];
    const sampleList = JSON.stringify([{ name: "pdf.merge", role: "transform", ms: 16.9, tags: ["pdf"] }, { name: "office.md", role: "convert", ms: 14.6, tags: ["docs", "md"] }, { name: "crypto.hash", role: "inspect", ms: 7.8, tags: [] }], null, 2);
    const sampleB = JSON.stringify({ project: "Oxibench", version: "0.2.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "apple.ocr", "pdf.to-svg"], owner: { team: "core" } }, null, 2);
    const fieldNote = (t) => el("p", { class: "tx-note", text: t });

    if (mode === "json") {
      const indent = C.select("indent", "Indent", [["2", "2 spaces"], ["4", "4 spaces"], ["tab", "Tab"]], "2");
      const sort = C.check("sort", "Sort keys A → Z", false);
      ctx.options("Options", indent.node, sort.node, fieldNote("Every number and string stays exactly as written unless you sort keys."));
      liveTool(ctx, { work: "json", code: "JSON", controls: { indent, sort }, inputs: [{ key: "a", label: "JSON input", placeholder: "Paste JSON here, drop a .json file, or try a sample.", sample: SAMPLE_JSON, accept: ".json,.txt,application/json" }], out: { title: "Formatted JSON", ext: "json" } });
    } else if (mode === "jsonmin") {
      liveTool(ctx, { work: "jsonmin", code: "JSON", inputs: [{ key: "a", label: "JSON input", placeholder: "Paste JSON here to remove every space and newline.", sample: SAMPLE_JSON, accept: ".json,.txt,application/json" }], out: { title: "Minified JSON", ext: "json" } });
      ctx.options("Options", fieldNote("Whitespace outside strings is removed. Nothing else changes."));
    } else if (mode === "flatten") {
      const dir = C.seg("dir", "Direction", [["flatten", "Flatten"], ["unflatten", "Unflatten"]], "flatten");
      ctx.options("Options", dir.node, fieldNote("Flatten turns {\"a\":{\"b\":1}} into {\"a.b\":1}. Unflatten rebuilds the nesting from dotted paths such as a.b and list[0]."));
      liveTool(ctx, { work: "flatten", code: "JSON", controls: { dir }, inputs: [{ key: "a", label: "JSON input", placeholder: "Paste nested JSON (to flatten) or a flat path → value object (to unflatten).", sample: () => { if (dir.get() === "unflatten") return JSON.stringify({ "project": "Oxibench", "tools[0]": "pdf.merge", "tools[1]": "apple.ocr", "owner.team": "core" }, null, 2); return SAMPLE_JSON; }, accept: ".json,.txt,application/json" }], out: { title: "Result", ext: "json" } });
    } else if (mode === "jsondiff") {
      const arrays = C.seg("arrays", "Arrays are compared", [["position", "By position"], ["set", "As sets"]], "position");
      ctx.options("Options", arrays.node, fieldNote("Keys are matched by name, so key order never counts as a change. 'As sets' ignores the order of items in lists."));
      liveTool(ctx, {
        work: "jsondiff", code: "JSON", noText: true, noChain: true, controls: { arrays }, inTitle: "Two JSON documents",
        inputs: [{ key: "a", label: "JSON A (before)", rows: 12, placeholder: "Paste the first JSON document.", sample: SAMPLE_JSON, accept: ".json,.txt,application/json" }, { key: "b", label: "JSON B (after)", rows: 12, placeholder: "Paste the second JSON document.", sample: sampleB, accept: ".json,.txt,application/json" }],
        out: { title: "Differences", ext: "txt" },
        view(res, host) {
          const rows = res.data.rows;
          if (!rows.length) { host.append(el("div", { class: "sx-msg sx-msg--ok", text: "The two documents are equal." })); return; }
          const line = (cls, sign, path, v) => el("div", { class: cls, text: `${sign} ${path}${v === "" ? "" : `: ${v}`}` });
          host.append(el("div", { class: "sx-diff", "data-tx": "diff" }, ...rows.slice(0, 5000).flatMap((r) => (r.t === "add" ? [line("add", "+", r.path, r.b)] : r.t === "del" ? [line("del", "−", r.path, r.a)] : [line("del", "−", r.path, r.a), line("add", "+", r.path, r.b)]))));
          if (rows.length > 5000) host.append(el("p", { class: "tx-note", text: `Showing the first 5,000 of ${rows.length.toLocaleString("en-US")} differences. Copy has them all.` }));
        },
      });
    } else if (mode === "jsonpath") {
      const expr = C.text("expr", "JSONPath expression", "$", { grow: true, placeholder: "$.tools[*]" });
      const chips = el("div", { class: "tx-chips", "aria-label": "Example paths" }, ...["$.tools[*]", "$.owner.team", "$..name", "$.tools[0:2]", "$.tools[-1]"].map((p) => el("button", { type: "button", class: "tx-chip", text: p, onClick: () => { expr.set(p); expr.fire(); } })));
      ctx.options("Syntax", fieldNote("$ root · .key or ['key'] · [n] and [-n] · [*] or .* all children · ..key anywhere below · [a:b] slice · [?(@.price < 10 && @.stock)] filter."));
      liveTool(ctx, { work: "jsonpath", code: "JSONPATH", controls: { expr }, before: [expr.node, chips], inputs: [{ key: "a", label: "JSON input", placeholder: "Paste JSON here, then type a path above.", sample: () => { expr.set("$.tools[*]"); return SAMPLE_JSON; }, accept: ".json,.txt,application/json" }], out: { title: "Matches", ext: "json" } });
    } else if (mode === "csvjson") {
      const delim = C.select("delim", "Delimiter", DELIMS_OPT, "auto");
      const header = C.check("header", "First row is the header", true);
      const types = C.check("types", "Turn numbers and true/false into JSON values", true);
      ctx.options("Options", delim.node, header.node, types.node, fieldNote("Values like 007 or 1,5 stay text so nothing is silently changed."));
      liveTool(ctx, { work: "csvjson", code: "CSV", controls: { delim, header, types }, inputs: [{ key: "a", label: "CSV input", placeholder: "Paste CSV here or drop a .csv file.", sample: SAMPLE_CSV, accept: ".csv,.tsv,.txt,text/csv" }], out: { title: "JSON", ext: "json" } });
    } else if (mode === "jsoncsv") {
      const delim = C.select("delim", "Delimiter", DELIMS_OPT.slice(1), ",");
      const flatten = C.check("flatten", "Spread nested objects into columns (a.b)", true);
      ctx.options("Options", delim.node, flatten.node, fieldNote("Input is a JSON array of objects (or one object). Lists and nested values that are not spread become JSON text in the cell."));
      liveTool(ctx, { work: "jsoncsv", code: "JSON", controls: { delim, flatten }, inputs: [{ key: "a", label: "JSON input", placeholder: "Paste a JSON array of objects.", sample: sampleList, accept: ".json,.txt,application/json" }], out: { title: "CSV", ext: "csv" } });
    } else if (mode === "yaml") {
      const dir = C.seg("dir", "Convert", [["auto", "Auto"], ["toyaml", "JSON → YAML"], ["tojson", "YAML → JSON"]], "auto");
      ctx.options("Options", dir.node, fieldNote("Auto reads the input as JSON first and as YAML otherwise. Anchors, aliases, tags and multiple documents are not supported here; the oxi command line handles them."));
      liveTool(ctx, { work: "yaml", code: "YAML", controls: { dir }, inputs: [{ key: "a", label: "JSON or YAML input", placeholder: "Paste JSON or YAML here.", sample: SAMPLE_JSON, accept: ".json,.yaml,.yml,.txt" }], out: { title: "Result" } });
    } else if (mode === "toml") {
      const dir = C.seg("dir", "Convert", [["auto", "Auto"], ["totoml", "JSON → TOML"], ["tojson", "TOML → JSON"]], "auto");
      ctx.options("Options", dir.node, fieldNote("TOML has no null, so JSON null cannot be written. Dates are kept as text."));
      liveTool(ctx, { work: "toml", code: "TOML", controls: { dir }, inputs: [{ key: "a", label: "JSON or TOML input", placeholder: "Paste JSON or TOML here.", sample: JSON.stringify({ title: "Oxibench", version: "0.1.0", owner: { team: "core", active: true }, tools: [{ id: "pdf.merge", ms: 16.9 }, { id: "apple.ocr", ms: 31 }] }, null, 2), accept: ".json,.toml,.txt" }], out: { title: "Result" } });
    } else if (mode === "csvclean") {
      const delim = C.select("delim", "Input delimiter", DELIMS_OPT, "auto");
      const outDelim = C.select("outDelim", "Output delimiter", [["same", "Same as input"], [",", "Comma"], [";", "Semicolon"], ["\t", "Tab"], ["|", "Pipe"]], "same");
      const trim = C.check("trim", "Trim spaces around every cell", true);
      const dropEmpty = C.check("dropEmpty", "Remove empty rows", true);
      const dedupe = C.check("dedupe", "Remove duplicate rows", true);
      const dropEmptyCols = C.check("dropEmptyCols", "Remove columns with no values", false);
      const sort = C.check("sort", "Sort rows (column by column)", false);
      ctx.options("Options", delim.node, outDelim.node, trim.node, dropEmpty.node, dedupe.node, dropEmptyCols.node, sort.node, fieldNote("The first row is always kept as the header."));
      liveTool(ctx, { work: "csvclean", code: "CSV", controls: { delim, outDelim, trim, dropEmpty, dedupe, dropEmptyCols, sort }, inputs: [{ key: "a", label: "CSV input", placeholder: "Paste CSV here or drop a .csv file.", sample: `${SAMPLE_CSV}\n\n  office.md , convert,14.6\n`, accept: ".csv,.tsv,.txt,text/csv" }], out: { title: "Clean CSV", ext: "csv" } });
    } else {
      const delim = C.select("delim", "Delimiter", DELIMS_OPT, "auto");
      ctx.options("Options", delim.node, fieldNote("Numbers are detected per column; min, max and median use numeric order, text columns use alphabetical order."));
      liveTool(ctx, {
        work: "csvstats", code: "CSV", noText: true, noChain: true, controls: { delim }, inputs: [{ key: "a", label: "CSV input", placeholder: "Paste CSV here or drop a .csv file.", sample: SAMPLE_CSV, accept: ".csv,.tsv,.txt,text/csv" }], out: { title: "Column profile", ext: "csv" },
        view(res, host) {
          const cols = res.data.cols;
          if (!cols.length) return;
          host.append(tableView(ctx, ["Column", "Type", "Non-empty", "Empty", "Unique", "Min", "Max", "Mean", "Median"], cols.map((c) => [c.name, c.type, c.count, c.empty, c.unique, c.min, c.max, c.mean, c.median]), 2));
        },
      });
    }
  };


  /* ================================================ 4b. CRYPTO & PRIVACY */
  async function deriveAesKey(pass, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function oxEncrypt(raw, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(pass, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, raw));
    const out = new Uint8Array(32 + ct.length);
    out.set(new TextEncoder().encode("OXI1"), 0);
    out.set(salt, 4); out.set(iv, 20); out.set(ct, 32);
    return out;
  }
  async function oxDecrypt(raw, pass) {
    if (raw.length < 48 || new TextDecoder().decode(raw.subarray(0, 4)) !== "OXI1") throw new ToolError("This is not a file made by 'Encrypt a file' (.oxenc). Files from the oxi command line (.age) open with oxi.", "E-CRYPTO-FORMAT");
    const key = await deriveAesKey(pass, raw.subarray(4, 20));
    try { return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(20, 32) }, key, raw.subarray(32))); }
    catch { throw new ToolError("Wrong passphrase, or the file was changed or damaged.", "E-CRYPTO-AUTH"); }
  }
  const strengthOf = (bits) => (bits < 40 ? ["Weak", "var(--danger)"] : bits < 60 ? ["Fair", "var(--warning)"] : bits < 80 ? ["Strong", "var(--success)"] : ["Very strong", "var(--success)"]);

  E.crypto = function runCrypto(mount, ctx) {
    injectStyles(); // every runner owns its styles: a tool opened first (deep link) must not look unstyled
    const mode = ctx.tool.kind.split(":")[1] || "password";
    const { el } = ctx;
    const C = controls(ctx);
    const note = (t) => el("p", { class: "tx-note", text: t });
    const strengthView = (bits, host) => {
      const [label, color] = strengthOf(bits);
      const fill = el("i", { style: { width: `${Math.min(100, Math.round((bits / 128) * 100))}%`, background: color } });
      host.append(el("div", { class: "sx-meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "128", "aria-valuenow": String(Math.round(bits)), "aria-label": "Strength" }, fill),
        el("p", { class: "tx-note", "data-tx": "strength", text: `${label} · about ${Math.round(bits)} bits of entropy, from a secure random source` }));
    };
    const listOf = (items, host) => {
      if (items.length === 1) host.append(el("div", { class: "tx-pass", "data-tx": "secret", text: items[0] }));
      else host.append(kvView(ctx, items.map((x, i) => [String(i + 1), x, { copy: x }])));
    };

    if (mode === "password") {
      const len = C.range("len", "Length", 20, { min: 8, max: 128, fmt: (n) => `${n} characters` });
      const up = C.check("up", "Uppercase A–Z", true);
      const lo = C.check("lo", "Lowercase a–z", true);
      const di = C.check("di", "Digits 0–9", true);
      const sy = C.check("sy", "Symbols !@#$%…", true);
      const amb = C.check("amb", "Skip look-alikes (0 O o 1 l I)", true);
      const each = C.check("each", "Include at least one of each type", true);
      const count = C.number("count", "How many", 1, { min: 1, max: 20, step: 1 });
      ctx.options("Options", len.node, up.node, lo.node, di.node, sy.node, amb.node, each.node, count.node);
      const sets = (o) => {
        const strip = (s) => (o.amb ? s.replace(/[O0oIl1|]/g, "") : s);
        const list = [];
        if (o.up) list.push(strip("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
        if (o.lo) list.push(strip("abcdefghijklmnopqrstuvwxyz"));
        if (o.di) list.push(strip("0123456789"));
        if (o.sy) list.push("!@#$%^&*-_=+?");
        return list;
      };
      const lt = liveTool(ctx, {
        runEmpty: true, noText: true, noChain: true, code: "PASSWORD", controls: { len, up, lo, di, sy, amb, each, count }, inputs: [], out: { title: "Password", name: "oxibench-passwords" },
        compute(vals, o) {
          const list = sets(o);
          if (!list.length) throw new ToolError("Pick at least one kind of character.", "E-PASSWORD-CHARSET");
          const pool = list.join("");
          const n = Math.min(20, Math.max(1, Math.floor(o.count) || 1));
          const items = [];
          for (let k = 0; k < n; k++) {
            const chars = [];
            if (o.each && o.len >= list.length) for (const s of list) chars.push(s[randInt(s.length)]);
            while (chars.length < o.len) chars.push(pool[randInt(pool.length)]);
            for (let i = chars.length - 1; i > 0; i--) { const j = randInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
            items.push(chars.join(""));
          }
          const bits = o.len * Math.log2(pool.length);
          return { text: items.join("\n"), data: { items, bits, pool: pool.length }, note: `${pool.length} possible characters` };
        },
        view(res, host) { listOf(res.data.items, host); strengthView(res.data.bits, host); },
      });
      ctx.action({ label: "Generate new", run: () => { lt.exec(); } });
    } else if (mode === "passphrase") {
      const words = C.range("words", "Words", 6, { min: 3, max: 12, fmt: (n) => `${n} words` });
      const sep = C.select("sep", "Separator", [["-", "Hyphen  -"], [" ", "Space"], [".", "Dot  ."], ["_", "Underscore  _"], ["", "None"]], "-");
      const cap = C.check("cap", "Capitalize each word", false);
      const num = C.check("num", "Add a number at the end", false);
      const count = C.number("count", "How many", 1, { min: 1, max: 20, step: 1 });
      ctx.options("Options", words.node, sep.node, cap.node, num.node, count.node, note(`Words come from a list of ${WORD_LIST.length} words, about ${Math.log2(WORD_LIST.length).toFixed(2)} bits each. Use 6 or more words for anything important.`));
      const lt = liveTool(ctx, {
        runEmpty: true, noText: true, noChain: true, code: "PASSPHRASE", controls: { words, sep, cap, num, count }, inputs: [], out: { title: "Passphrase", name: "oxibench-passphrases" },
        compute(vals, o) {
          const n = Math.min(20, Math.max(1, Math.floor(o.count) || 1));
          const items = Array.from({ length: n }, () => {
            const w = Array.from({ length: o.words }, () => { const x = WORD_LIST[randInt(WORD_LIST.length)]; return o.cap ? x[0].toUpperCase() + x.slice(1) : x; });
            return w.join(o.sep) + (o.num ? `${o.sep}${randInt(100)}` : "");
          });
          const bits = o.words * Math.log2(WORD_LIST.length) + (o.num ? Math.log2(100) : 0);
          return { text: items.join("\n"), data: { items, bits }, note: `${WORD_LIST.length}-word list` };
        },
        view(res, host) { listOf(res.data.items, host); strengthView(res.data.bits, host); },
      });
      ctx.action({ label: "Generate new", run: () => { lt.exec(); } });
    } else if (mode === "uuid") {
      const ver = C.seg("ver", "Version", [["4", "v4 random"], ["7", "v7 time-ordered"]], "4");
      const count = C.number("count", "How many", 5, { min: 1, max: 1000, step: 1 });
      const upper = C.check("upper", "Uppercase", false);
      const dashes = C.check("dashes", "Keep hyphens", true);
      ctx.options("Options", ver.node, count.node, upper.node, dashes.node, note("v4 is random. v7 starts with the current time in milliseconds, so new ids sort after older ones: handy for database keys."));
      const v7 = () => {
        const b = new Uint8Array(16);
        crypto.getRandomValues(b);
        const ms = BigInt(Date.now());
        for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt((5 - i) * 8)) & 0xffn);
        b[6] = (b[6] & 0x0f) | 0x70;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = bytesHex(b);
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      };
      const lt = liveTool(ctx, {
        runEmpty: true, noChain: true, code: "UUID", controls: { ver, count, upper, dashes }, inputs: [], out: { title: "UUIDs", name: "oxibench-uuids", rows: 10 },
        compute(vals, o) {
          const n = Math.min(1000, Math.max(1, Math.floor(o.count) || 1));
          let list = Array.from({ length: n }, () => (o.ver === "7" ? v7() : crypto.randomUUID()));
          if (!o.dashes) list = list.map((x) => x.replace(/-/g, ""));
          if (o.upper) list = list.map((x) => x.toUpperCase());
          return { text: list.join("\n"), note: `${plural(n, "UUID")} · v${o.ver}` };
        },
      });
      ctx.action({ label: "Generate new", run: () => { lt.exec(); } });
    } else if (mode === "key") {
      const bytes = C.select("bytes", "Size", [["16", "16 bytes (128 bits)"], ["24", "24 bytes (192 bits)"], ["32", "32 bytes (256 bits)"], ["48", "48 bytes (384 bits)"], ["64", "64 bytes (512 bits)"]], "32");
      const fmt = C.select("fmt", "Format", [["hex", "Hex"], ["base64", "Base64"], ["base64url", "Base64 URL-safe"]], "hex");
      const prefix = C.text("prefix", "Prefix (optional)", "", { placeholder: "sk_live_" });
      const count = C.number("count", "How many", 1, { min: 1, max: 50, step: 1 });
      ctx.options("Options", bytes.node, fmt.node, prefix.node, count.node);
      const lt = liveTool(ctx, {
        runEmpty: true, noChain: true, code: "KEY", controls: { bytes, fmt, prefix, count }, inputs: [], out: { title: "Secret keys", name: "oxibench-keys", rows: 6 },
        compute(vals, o) {
          const n = Math.min(50, Math.max(1, Math.floor(o.count) || 1));
          const list = Array.from({ length: n }, () => {
            const b = new Uint8Array(Number(o.bytes));
            crypto.getRandomValues(b);
            const t = o.fmt === "hex" ? bytesHex(b) : bytesToB64(b);
            return o.prefix + (o.fmt === "base64url" ? t.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : t);
          });
          return { text: list.join("\n"), note: `${Number(o.bytes) * 8} bits of randomness each` };
        },
      });
      ctx.action({ label: "Generate new", run: () => { lt.exec(); } });
    } else if (mode === "hash") {
      let fileState = null; // { name, size, bytes }
      const upper = C.check("upper", "Uppercase hex", false);
      const expected = C.text("expected", "Compare with a known checksum", "", { grow: true, remember: false, placeholder: "Paste the checksum from the download page" });
      const fileInfo = el("p", { class: "tx-note", hidden: true });
      const clearFile = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Use the text box instead", onClick: () => { fileState = null; fileInfo.hidden = true; fileRow.hidden = true; drop.classList.remove("is-loaded"); lt.exec(); } });
      const fileRow = el("div", { class: "tx-bar", hidden: true }, fileInfo, clearFile);
      const hashFiles = async (fs) => {
        const f = fs[0];
        if (!f) return;
        if (f.size > 1.5 * 1073741824) { ctx.status("err", "This file is over 1.5 GB, which is more than a browser tab can hash at once. Use the oxi command line.", { code: "E-HASH-SIZE" }); return; }
        ctx.status("busy", `Reading ${f.name}…`, { autoHide: false });
        const bytes = new Uint8Array(await f.arrayBuffer());
        fileState = { name: f.name, size: f.size, bytes };
        fileInfo.textContent = `Hashing the file ${f.name} (${ctx.fmtBytes(f.size)}). Type in the box to hash text instead.`;
        fileInfo.hidden = false; fileRow.hidden = false;
        lt.exec();
      };
      const drop = ctx.fileDrop({ label: "Drop any file to checksum it", hint: "Files are read in this tab and never uploaded.", multiple: false, onFiles: hashFiles, sample: () => new File(["The quick brown fox jumps over the lazy dog"], "fox.txt", { type: "text/plain" }) });
      ctx.options("Options", upper.node, note("SHA-256 is the one to use today. MD5, SHA-1 and CRC-32 are listed because many download pages still publish them."));
      const lt = liveTool(ctx, {
        runEmpty: true, noText: true, noChain: true, code: "HASH", controls: { upper, expected }, after: [drop, fileRow, expected.node], onFiles: hashFiles,
        inputs: [{ key: "a", label: "Text to checksum", rows: 6, placeholder: "Type or paste text, or drop a file below.", sample: "The quick brown fox jumps over the lazy dog", accept: ".txt,text/plain" }], out: { title: "Checksums", ext: "txt" },
        async compute(vals, o) {
          const bytes = fileState ? fileState.bytes : new TextEncoder().encode(vals.a);
          if (!fileState && !vals.a) return { empty: true };
          const algos = [["SHA-256", "SHA-256"], ["SHA-1", "SHA-1 (legacy)"], ["SHA-384", "SHA-384"], ["SHA-512", "SHA-512"]];
          const digests = [];
          for (const [a, label] of algos) digests.push([label, bytesHex(new Uint8Array(await crypto.subtle.digest(a, bytes)))]);
          digests.push(["MD5 (legacy)", md5(bytes)], ["CRC-32", crc32(bytes)]);
          const rows = digests.map(([k, v]) => [k, o.upper ? v.toUpperCase() : v]);
          const want = String(o.expected || "").trim().toLowerCase().replace(/^(?:sha-?(?:1|256|384|512)|md5|crc-?32)\s*[:=-]\s*/, "").split(/\s+/)[0] || "";
          const hit = want ? rows.find(([, v]) => v.toLowerCase() === want) : null;
          ctx.status(null);
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows, want, hit: hit ? hit[0] : null, size: bytes.length }, note: `${plural(bytes.length, "byte")}${fileState ? ` · ${fileState.name}` : ""}` };
        },
        view(res, host) {
          const { rows, want, hit } = res.data;
          if (want) host.append(el("div", { class: `sx-msg ${hit ? "sx-msg--ok" : "sx-msg--err"}`, role: "status", "data-tx": "verdict", text: hit ? `Match: the checksum you pasted is the ${hit} of this ${fileState ? "file" : "text"}.` : "No match: the checksum you pasted is not any of the checksums below. The file or text is different, or the checksum is incomplete." }));
          host.append(kvView(ctx, rows));
        },
      });
    } else if (mode === "encrypt" || mode === "decrypt") {
      const enc = mode === "encrypt";
      let picked = null;
      const info = el("p", { class: "tx-note", "data-tx": "picked", text: "No file chosen yet." });
      const drop = ctx.fileDrop({
        label: enc ? "Drop the file to lock" : "Drop the .oxenc file to open", accept: enc ? "" : ".oxenc", multiple: false,
        hint: "Everything happens in this tab. Your file and passphrase are never uploaded.",
        onFiles: (fs) => setFile(fs[0]),
        sample: enc
          ? () => new File(["Oxibench sample file.\nLock it with any passphrase, then open the .oxenc with Decrypt a file.\n"], "secret-notes.txt", { type: "text/plain" })
          : async () => {
            const out = await oxEncrypt(new TextEncoder().encode("Oxibench sample file. Decrypting this worked.\n"), "oxibench");
            pass.set("oxibench"); pass.input.dispatchEvent(new Event("input", { bubbles: true }));
            ctx.toast("Sample loaded. The passphrase is oxibench.", "info");
            return new File([out], "sample.txt.oxenc", { type: "application/octet-stream" });
          },
      });
      const pass = C.text("pass", "Passphrase", "", { type: "password", remember: false, placeholder: enc ? "Choose a long passphrase" : "The passphrase you used" });
      const pass2 = enc ? C.text("pass2", "Repeat the passphrase", "", { type: "password", remember: false }) : null;
      const show = C.check("show", "Show the passphrase", false);
      show.input.addEventListener("input", () => { const t = show.get() ? "text" : "password"; pass.input.type = t; if (pass2) pass2.input.type = t; });
      const hint = el("p", { class: "tx-note", "data-tx": "hint" });
      const setHint = () => {
        const n = pass.get().length;
        hint.textContent = enc ? (n ? (n < 12 ? "Short passphrases are easy to guess. Use 12 or more characters, or 5 or more random words." : `${n} characters. If you lose it, the file cannot be recovered.`) : "If you lose the passphrase, the file cannot be recovered.") : "";
      };
      pass.input.addEventListener("input", setHint);
      setHint();
      function setFile(f) {
        if (!f) return;
        picked = f;
        info.textContent = `${f.name} · ${ctx.fmtBytes(f.size)}`;
        ctx.status(null);
        act.setDisabled(false);
        if (!enc && !/\.oxenc$/i.test(f.name)) ctx.status("warn", "This file does not end in .oxenc. It will only open if it was made by Encrypt a file.");
      }
      ctx.input(enc ? "File to encrypt" : "File to decrypt", drop, info);
      ctx.options("Passphrase", pass.node, pass2 ? pass2.node : null, show.node, hint,
        note(enc ? "AES-256-GCM with a key from your passphrase (PBKDF2-SHA-256, 250,000 rounds). Only this page opens .oxenc files; for age files use the oxi command line." : "Only files made by Encrypt a file on this site open here."));
      ctx.output("Result");
      const act = ctx.action({
        label: enc ? "Encrypt file" : "Decrypt file",
        async run() {
          if (!picked) throw new ToolError("Choose a file first.", "E-CRYPTO-NOFILE");
          if (!pass.get()) throw new ToolError("Enter a passphrase.", "E-CRYPTO-NOPASS");
          if (enc && pass.get() !== pass2.get()) throw new ToolError("The two passphrases are different.", "E-CRYPTO-MISMATCH");
          if (picked.size > 512 * 1048576) throw new ToolError("This file is over 512 MB, which is too large to encrypt in a browser tab. Use the oxi command line.", "E-CRYPTO-SIZE");
          ctx.status("busy", enc ? "Encrypting…" : "Decrypting…", { autoHide: false });
          const raw = new Uint8Array(await picked.arrayBuffer());
          const out = enc ? await oxEncrypt(raw, pass.get()) : await oxDecrypt(raw, pass.get());
          const name = enc ? `${picked.name}.oxenc` : picked.name.replace(/\.oxenc$/i, "") || "decrypted.bin";
          ctx.results([{ name, blob: new Blob([out], { type: "application/octet-stream" }), before: picked.size }], { title: enc ? "Encrypted file" : "Decrypted file" });
          ctx.status("ok", enc ? "Encrypted. Keep the passphrase safe: there is no way to recover it." : "Decrypted. The passphrase was correct.");
        },
      });
      act.setDisabled(true);
      ctx.acceptFiles((fs) => setFile(fs[0]));
      if (ctx.file) setFile(ctx.file);
    } else if (mode === "redact") {
      const emails = C.check("emails", "Email addresses", true);
      const phones = C.check("phones", "Phone numbers", true);
      const cards = C.check("cards", "Card numbers (checked with the Luhn test)", true);
      const anyCard = C.check("anyCard", "Hide any 13–19 digit number as a card", false);
      const ssn = C.check("ssn", "US Social Security numbers", true);
      const ips = C.check("ips", "IPv4 addresses", true);
      const style = C.select("style", "Replace with", [["label", "[REDACTED:TYPE]"], ["block", "████ blocks"], ["stars", "**** stars"]], "label");
      const custom = C.text("custom", "Also hide these words (comma separated)", "", { remember: false, placeholder: "Project Falcon, Acme" });
      ctx.options("What to hide", emails.node, phones.node, cards.node, anyCard.node, ssn.node, ips.node, custom.node, style.node, note("Pattern matching finds common formats, not names or addresses. Read the result before you share it."));
      liveTool(ctx, {
        work: "redact", code: "REDACT", controls: { emails, phones, cards, anyCard, ssn, ips, style, custom },
        inputs: [{ key: "a", label: "Text to clean", placeholder: "Paste text that contains emails, phone numbers, cards or IP addresses.", sample: "Contact jane.doe@example.com or +1 (555) 234-5678 from 192.168.1.42.\nCard 4111 1111 1111 1111, SSN 078-05-1120, ticket #4411 stays.", accept: ".txt,.log,.md,.csv,.json" }], out: { title: "Redacted text" },
      });
    } else {
      // compare
      let A = null, B = null;
      const infoA = el("p", { class: "tx-note", text: "Nothing chosen yet." }), infoB = el("p", { class: "tx-note", text: "Nothing chosen yet." });
      const mkDrop = (which) => ctx.fileDrop({
        label: `Drop file ${which}`, multiple: true, hint: "Compared in this tab; never uploaded. Drop two files at once to fill both.",
        onFiles: (fs) => { if (fs.length > 1) { set("A", fs[0]); set("B", fs[1]); } else set(which, fs[0]); },
        sample: () => [new File(["Oxibench\nversion 1\nsame line\n"], "notes-a.txt", { type: "text/plain" }), new File(["Oxibench\nversion 2\nsame line\n"], "notes-b.txt", { type: "text/plain" })],
      });
      const dropA = mkDrop("A"), dropB = mkDrop("B");
      ctx.input("Two files", el("div", { class: "sx-split" }, el("div", {}, dropA, infoA), el("div", {}, dropB, infoB)));
      const body = ctx.output("Result");
      const host = body.querySelector(".sx-sec__b");
      let seq = 0;
      function set(which, f) {
        if (!f) return;
        if (which === "A") { A = f; infoA.textContent = `${f.name} · ${ctx.fmtBytes(f.size)}`; } else { B = f; infoB.textContent = `${f.name} · ${ctx.fmtBytes(f.size)}`; }
        // Both boxes shrink to one line once they hold a file, whichever box the files were dropped on.
        dropA.classList.toggle("is-loaded", Boolean(A)); dropB.classList.toggle("is-loaded", Boolean(B));
        check();
      }
      async function check() {
        if (!A || !B) { host.textContent = ""; return; }
        const my = ++seq;
        ctx.status("busy", "Comparing…", { autoHide: false });
        try {
          if (A.size > 1.5 * 1073741824 || B.size > 1.5 * 1073741824) throw new ToolError("A file over 1.5 GB is too large to compare in a browser tab.", "E-COMPARE-SIZE");
          const [ba, bb] = [new Uint8Array(await A.arrayBuffer()), new Uint8Array(await B.arrayBuffer())];
          const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", ba), crypto.subtle.digest("SHA-256", bb)]);
          if (my !== seq) return;
          let first = -1;
          const n = Math.min(ba.length, bb.length);
          for (let i = 0; i < n; i++) if (ba[i] !== bb[i]) { first = i; break; }
          if (first < 0 && ba.length !== bb.length) first = n;
          const same = first < 0;
          const rows = [
            ["Result", same ? "Identical, byte for byte" : "Different", { big: true }],
            [`A · ${A.name}`, `${ba.length.toLocaleString("en-US")} bytes`], ["A SHA-256", bytesHex(new Uint8Array(ha))],
            [`B · ${B.name}`, `${bb.length.toLocaleString("en-US")} bytes`], ["B SHA-256", bytesHex(new Uint8Array(hb))],
          ];
          if (!same) {
            const at = (u, i) => (i < u.length ? `0x${hex2(u[i])}` : "end of file");
            rows.push(["First difference", `byte ${first.toLocaleString("en-US")} (A has ${at(ba, first)}, B has ${at(bb, first)})`]);
            if (ba.length !== bb.length) rows.push(["Size difference", `${Math.abs(ba.length - bb.length).toLocaleString("en-US")} bytes`]);
          }
          host.textContent = "";
          host.append(el("div", { class: `sx-msg ${same ? "sx-msg--ok" : "sx-msg--warn"}`, role: "status", "data-tx": "verdict", text: same ? "These files are identical." : "These files are different." }), kvView(ctx, rows));
          ctx.status(null);
        } catch (err) {
          if (my !== seq) return;
          host.textContent = "";
          ctx.status("err", err.message || String(err), { code: err.code || "E-COMPARE-READ" });
        }
      }
      ctx.acceptFiles((fs) => { if (fs.length > 1) { set("A", fs[0]); set("B", fs[1]); } else if (!A || B) set("A", fs[0]); else set("B", fs[0]); });
      const given = ctx.files || [];
      if (given[0]) set("A", given[0]);
      if (given[1]) set("B", given[1]);
    }
  };


  /* ================================================ 4c. TEXT */
  E.text = function runText(mount, ctx) {
    injectStyles(); // every runner owns its styles: a tool opened first (deep link) must not look unstyled
    const mode = ctx.tool.kind.split(":")[1] || "count";
    const { el } = ctx;
    const C = controls(ctx);
    const note = (t) => el("p", { class: "tx-note", text: t });
    const textIn = (over) => Object.assign({ key: "a", label: "Text input", placeholder: "Type or paste text, or drop a text file.", sample: SAMPLE_PROSE, accept: ".txt,.md,.csv,.log,.json,.html,text/plain" }, over);

    if (mode === "count") {
      const read = C.number("read", "Reading speed (words per minute)", 230, { min: 50, max: 1000, step: 10 });
      const speak = C.number("speak", "Speaking speed (words per minute)", 130, { min: 50, max: 400, step: 10 });
      ctx.options("Options", read.node, speak.node);
      liveTool(ctx, {
        work: "count", code: "COUNT", noText: true, noChain: true, controls: { read, speak }, inputs: [textIn({ rows: 12, placeholder: "Type or paste text to count its words, characters and sentences." })], out: { title: "Statistics", ext: "txt" },
        collect: () => ({ read: read.get() > 0 ? read.get() : 230, speak: speak.get() > 0 ? speak.get() : 130 }),
        view(res, host) {
          const st = res.data;
          const cell = (k, v, big) => el("div", {}, el("dt", { text: k }), el("dd", { class: big ? "is-big" : null, text: String(v), "data-stat": k }));
          host.append(el("dl", { class: "sx-kv", "data-tx": "stats" },
            cell("Words", st.words.toLocaleString("en-US"), true), cell("Characters", st.chars.toLocaleString("en-US"), true), cell("No spaces", st.noSpace.toLocaleString("en-US")),
            cell("Lines", st.lines.toLocaleString("en-US")), cell("Sentences", st.sentences.toLocaleString("en-US")), cell("Paragraphs", st.paragraphs.toLocaleString("en-US")),
            cell("Unique words", st.unique.toLocaleString("en-US")), cell("Avg word length", st.avg), cell("Reading time", st.reading), cell("Speaking time", st.speaking), cell("UTF-8 bytes", st.bytes.toLocaleString("en-US"))));
          if (st.top.length) host.append(tableView(ctx, ["Most used words", "Times"], st.top.map(([w, n]) => [w, n]), 1));
        },
      });
    } else if (mode === "case") {
      const perLine = C.check("perLine", "Convert each line separately", true);
      ctx.options("Options", perLine.node, note("camelCase, snake_case and the other code styles split words at spaces, dashes, dots, underscores and capital letters. Title Case keeps small words such as 'of' and 'the' in lower case."));
      liveTool(ctx, {
        work: "case", code: "CASE", noText: true, noChain: true, controls: { perLine }, inputs: [textIn({ rows: 6, placeholder: "Type or paste text to see it in every case.", sample: "the quick brown fox jumps over the lazy dog\nHTTP server error_code" })], out: { title: "All cases", ext: "txt" },
        view(res, host) {
          host.append(kvView(ctx, res.data.rows.map((r) => [r.name, r.value.length > 2000 ? `${r.value.slice(0, 2000)}… (${r.value.length.toLocaleString("en-US")} characters; Copy has all)` : r.value, { copy: r.value }])));
        },
      });
    } else if (mode === "slug") {
      const sep = C.select("sep", "Separator", [["-", "Hyphen  -"], ["_", "Underscore  _"], [".", "Dot  ."]], "-");
      const lower = C.check("lower", "Lower case", true);
      const max = C.number("max", "Longest slug (0 = no limit)", 0, { min: 0, max: 500, step: 1 });
      const perLine = C.check("perLine", "One slug per line", true);
      ctx.options("Options", sep.node, lower.node, max.node, perLine.node, note("Accents are removed (é → e) and & becomes 'and'. Slugs are ASCII only."));
      liveTool(ctx, { work: "slug", code: "SLUG", controls: { sep, lower, max, perLine }, inputs: [textIn({ rows: 5, placeholder: "Type a title, for example Crème Brûlée & Tarts: 10 Tips!", sample: "Crème Brûlée & Tarts: 10 Tips!\nÜber den Wölken — 2026" })], out: { title: "Slug", rows: 5 } });
    } else if (mode === "lines") {
      const order = C.select("order", "Order", [["az", "Sort A → Z"], ["za", "Sort Z → A"], ["num", "Natural sort (2 before 10)"], ["len", "By length"], ["none", "Keep the order"], ["reverse", "Reverse the order"], ["shuffle", "Shuffle"]], "az");
      const dedupe = C.check("dedupe", "Remove duplicate lines", true);
      const matchCase = C.check("matchCase", "Duplicates are case-sensitive", false);
      const dropEmpty = C.check("dropEmpty", "Remove empty lines", true);
      const trim = C.check("trim", "Trim spaces around each line", true);
      ctx.options("Options", order.node, dedupe.node, matchCase.node, dropEmpty.node, trim.node);
      liveTool(ctx, { work: "lines", code: "LINES", controls: { order, dedupe, matchCase, dropEmpty, trim }, inputs: [textIn({ placeholder: "One item per line.", sample: "pear\nApple\napple\n\nbanana\nfile10\nfile2\npear" })], out: { title: "Result" } });
    } else if (mode === "replace") {
      const find = C.text("find", "Find", "", { grow: true, remember: false, placeholder: "Text or pattern" });
      const repl = C.text("repl", "Replace with", "", { grow: true, remember: false, placeholder: "Replacement ($1 for groups in regex mode)" });
      const regex = C.check("regex", "Regular expression", false);
      const matchCase = C.check("matchCase", "Match case", true);
      const word = C.check("word", "Whole words only", false);
      const multiline = C.check("multiline", "^ and $ match at every line", false);
      ctx.options("Find & replace", find.node, repl.node, regex.node, matchCase.node, word.node, multiline.node, note("In regex mode use $1, $<name> and $& in the replacement; \\n and \\t mean newline and tab."));
      liveTool(ctx, { work: "replace", code: "REPLACE", controls: { find, repl, regex, matchCase, word, multiline }, inputs: [textIn({ placeholder: "Paste the text to change.", sample: "Oxibench converts PDFs.\nOxibench is free. oxibench runs locally.", rows: 10 })], out: { title: "Result" } });
    } else if (mode === "diff") {
      const diffMode = C.seg("mode", "Compare by", [["lines", "Lines"], ["words", "Words"]], "lines");
      const ic = C.check("ignoreCase", "Ignore upper/lower case", false);
      const is = C.check("ignoreSpace", "Ignore extra spaces", false);
      ctx.options("Options", diffMode.node, ic.node, is.node, note("Copy and Download give a unified diff (lines) that the patch command understands, or [-removed-]{+added+} marks (words)."));
      liveTool(ctx, {
        work: "textdiff", code: "DIFF", noText: true, noChain: true, controls: { mode: diffMode, ignoreCase: ic, ignoreSpace: is }, inTitle: "Two texts",
        inputs: [textIn({ key: "a", label: "Text A (before)", rows: 12, placeholder: "The original text.", sample: "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads.\nRuns offline everywhere." }), textIn({ key: "b", label: "Text B (after)", rows: 12, placeholder: "The changed text.", sample: "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads. 30.1 MiB binary.\nRuns offline everywhere.\nOpen source." })],
        out: { title: "Differences", ext: "diff" },
        view(res, host) {
          const d = res.data;
          if (!d.add && !d.del) { host.append(el("div", { class: "sx-msg sx-msg--ok", role: "status", text: "The texts are identical." })); return; }
          if (d.words) {
            if (!d.rows) { host.append(el("div", { class: "sx-msg sx-msg--warn", text: "This text is too long to show word by word. Switch to Lines, or copy the marked-up result." })); return; }
            host.append(el("div", { class: "tx-code", "data-tx": "diff" }, ...d.rows.map((r) => (r.t === "eq" ? document.createTextNode(r.v) : el(r.t === "add" ? "ins" : "del", { class: r.t === "add" ? "tx-ins" : "tx-del", text: r.v })))));
            return;
          }
          const rows = d.rows;
          const MAXR = 5000;
          const shown = rows.slice(0, MAXR).map((r) => {
            if (r.t === "skip") return el("div", { style: { color: "var(--text-tertiary)", fontStyle: "italic" }, text: `… ${r.n.toLocaleString("en-US")} unchanged line${r.n === 1 ? "" : "s"}` });
            return el("div", { class: r.t === "add" ? "add" : r.t === "del" ? "del" : null, text: `${r.t === "add" ? "+" : r.t === "del" ? "−" : " "} ${r.v}` });
          });
          host.append(el("div", { class: "sx-diff", "data-tx": "diff" }, ...shown));
          if (rows.length > MAXR) host.append(el("p", { class: "tx-note", text: `Showing the first ${MAXR.toLocaleString("en-US")} rows. Copy and Download have the whole diff.` }));
        },
      });
    } else if (mode === "extract") {
      const kinds = { emails: C.check("emails", "Email addresses", true), urls: C.check("urls", "Web links", true), hashtags: C.check("hashtags", "#hashtags", false), mentions: C.check("mentions", "@mentions", false), ips: C.check("ips", "IPv4 addresses", false), numbers: C.check("numbers", "Numbers", false) };
      const unique = C.check("unique", "Remove duplicates", true);
      const sort = C.check("sort", "Sort A → Z", false);
      ctx.options("Find", ...Object.values(kinds).map((c) => c.node), unique.node, sort.node);
      liveTool(ctx, {
        work: "extract", code: "EXTRACT", controls: { ...kinds, unique, sort }, noChain: true,
        collect: () => ({ kinds: Object.fromEntries(Object.entries(kinds).map(([k, c]) => [k, c.get()])), unique: unique.get(), sort: sort.get() }),
        inputs: [textIn({ placeholder: "Paste text that contains emails, links, hashtags or numbers.", sample: "Mail hello@oxibench.dev or sales@example.org. Docs: https://oxibench.dev/docs, www.example.com/a.\nIt scored 4.5 stars from 1,200 readers. #local #privacy @oxibench\nHello@Oxibench.dev again." })], out: { title: "Found" },
      });
    } else if (mode === "quotes") {
      const dir = C.seg("dir", "Convert", [["curly", "Straight → curly"], ["straight", "Curly → straight"]], "straight");
      const dashes = C.check("dashes", "Also convert dashes and …", true);
      ctx.options("Options", dir.node, dashes.node, note("Curly: \"x\" → “x”, 'x' → ‘x’, it's → it’s, -- → —, ... → …. Straight does the reverse."));
      liveTool(ctx, { work: "quotes", code: "QUOTES", controls: { dir, dashes }, inputs: [textIn({ rows: 8, placeholder: "Paste text with quotes.", sample: "“Smart quotes” aren’t always welcome in code — use \"straight\" ones…" })], out: { title: "Result" } });
    } else if (mode === "numbers") {
      const dir = C.seg("dir", "Action", [["add", "Add numbers"], ["strip", "Remove numbers"]], "add");
      const start = C.number("start", "Start at", 1, { step: 1 });
      const sep = C.select("sep", "Separator", [["pipe", "1 | text"], ["colon", "1: text"], ["dot", "1. text"], ["paren", "1) text"], ["tab", "1⇥text"]], "pipe");
      const pad = C.select("pad", "Alignment", [["spaces", "Pad with spaces"], ["zeros", "Pad with zeros"], ["none", "No padding"]], "spaces");
      const skipBlank = C.check("skipBlank", "Do not number empty lines", false);
      ctx.options("Options", dir.node, start.node, sep.node, pad.node, skipBlank.node);
      liveTool(ctx, { work: "numbers", code: "NUMBERS", controls: { dir, start, sep, pad, skipBlank }, inputs: [textIn({ rows: 8, placeholder: "Paste lines to number (or numbered lines to clean).", sample: "First line\nSecond line\n\nFourth line" })], out: { title: "Result" } });
    } else if (mode === "fancy") {
      liveTool(ctx, {
        work: "fancy", code: "FANCY", noText: true, noChain: true, inputs: [textIn({ rows: 4, placeholder: "Type a short text, for example your name or bio.", sample: "Oxibench 2026" })], out: { title: "Styles (copy any)", ext: "txt" },
        view(res, host) {
          host.append(kvView(ctx, res.data.styles.map((s) => [s.name, s.text, { copy: s.text }])), el("p", { class: "tx-note", text: "These are look-alike Unicode symbols, not real fonts. Screen readers may read them letter by letter, and search may not find them, so use them for decoration only." }));
        },
      });
      ctx.options("Options", note("Letters and digits are styled; everything else stays as typed. Styles that have no glyph for a character leave it unchanged."));
    } else if (mode === "lorem") {
      const unit = C.select("unit", "Unit", [["p", "Paragraphs"], ["s", "Sentences"], ["w", "Words"]], "p");
      const count = C.number("count", "How many", 3, { min: 1, max: 500, step: 1 });
      const start = C.check("start", "Start with “Lorem ipsum dolor sit amet”", true);
      ctx.options("Options", unit.node, count.node, start.node);
      const lt = liveTool(ctx, { runEmpty: true, noChain: true, code: "LOREM", controls: { unit, count, start }, inputs: [], out: { title: "Placeholder text", rows: 14 }, compute: (v, o) => PURE.lorem("", { unit: o.unit, count: Math.floor(o.count) || 1, start: o.start }) });
      ctx.action({ label: "Generate new", run: () => { lt.exec(); } });
    } else if (mode === "clean") {
      const invisible = C.check("invisible", "Remove invisible characters (zero-width, BOM, soft hyphen, control)", true);
      const spaces = C.check("spaces", "Turn non-breaking and exotic spaces into normal spaces", true);
      const collapse = C.check("collapse", "Collapse repeated spaces inside a line", true);
      const trim = C.check("trim", "Trim the end of every line", true);
      const trimStart = C.check("trimStart", "Trim the start of every line", false);
      const blank = C.select("blank", "Blank lines", [["keep", "Keep them"], ["one", "Collapse to a single blank line"], ["all", "Remove all blank lines"]], "one");
      const trimEnds = C.check("trimEnds", "Trim the start and end of the whole text", true);
      const eol = C.select("eol", "Line endings", [["lf", "LF (Mac, Linux, web)"], ["crlf", "CRLF (Windows)"]], "lf");
      ctx.options("Options", invisible.node, spaces.node, collapse.node, trim.node, trimStart.node, blank.node, trimEnds.node, eol.node);
      liveTool(ctx, { work: "clean", code: "CLEAN", controls: { invisible, spaces, collapse, trim, trimStart, blank, trimEnds, eol }, inputs: [textIn({ placeholder: "Paste messy text.", sample: "  Hello  world​!  \r\n\r\n\r\n\r\nSecond   line­ with   odd　spaces.   \r\n" })], out: { title: "Clean text" } });
    } else if (mode === "md") {
      const viewSeg = C.seg("view", "Show", [["preview", "Preview"], ["html", "HTML code"]], "preview");
      const page = C.check("page", "Wrap as a full HTML page", false);
      ctx.options("Options", viewSeg.node, page.node, note("Headings, lists, tables, code, quotes, links and emphasis. Raw HTML in the Markdown is shown as text, links are limited to http, https and mailto, and images appear as links."));
      const PREVIEW_MAX = 200000;
      liveTool(ctx, {
        code: "MARKDOWN", noText: true, noChain: true, controls: { view: viewSeg, page }, inputs: [textIn({ rows: 14, placeholder: "Write or paste Markdown.", sample: "# Oxibench\n\nEvery file format, one **local** workbench.\n\n- Zero uploads\n- Zero ads\n- Pure Rust engine\n\n| Tool | Time |\n| --- | ---: |\n| pdf.merge | 16 ms |\n\nRead the [docs](https://oxibench.dev/docs) or run `oxi --help`.", accept: ".md,.markdown,.txt" })],
        out: { title: "Result", ext: "html" },
        compute(vals, o) {
          const nodes = renderMarkdown(vals.a, el);
          const frag = nodes.map((n) => n.outerHTML).join("\n");
          const html = o.page ? `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Document</title>\n</head>\n<body>\n${frag}\n</body>\n</html>\n` : frag;
          const cut = vals.a.length > PREVIEW_MAX;
          return { text: html, ext: "html", note: `${plural(nodes.length, "block")} · ${kb(utf8Len(html))} of HTML`, data: { nodes: cut ? renderMarkdown(vals.a.slice(0, PREVIEW_MAX), el) : nodes, cut, view: o.view } };
        },
        view(res, host) {
          if (res.data.view === "html") { host.append(el("pre", { class: "tx-code", "data-tx": "html", text: res.text.length > SHOW_MAX ? res.text.slice(0, SHOW_MAX) : res.text })); return; }
          host.append(el("div", { class: "sx-md", "data-tx": "preview" }, ...res.data.nodes));
          if (res.data.cut) host.append(el("p", { class: "tx-note", text: `The preview shows the first ${PREVIEW_MAX.toLocaleString("en-US")} characters. Copy and Download have the complete HTML.` }));
        },
      });
    } else {
      const toMd = mode === "htmlmd";
      liveTool(ctx, {
        code: toMd ? "HTMLMD" : "HTMLTEXT", controls: {},
        inputs: [textIn({ rows: 12, placeholder: "Paste HTML here.", sample: "<h1>Oxibench</h1><p>One <strong>local</strong> workbench for <a href=\"https://oxibench.dev\">every file</a>.</p><ul><li>Zero uploads</li><li>Zero ads</li></ul><script>alert('never runs')</script>", accept: ".html,.htm,.txt" })],
        out: { title: toMd ? "Markdown" : "Plain text", ext: toMd ? "md" : "txt" },
        compute: (vals) => { const t = toMd ? htmlToMarkdown(vals.a) : htmlToText(vals.a); return { text: t, ext: toMd ? "md" : "txt", note: `${vals.a.length.toLocaleString("en-US")} → ${t.length.toLocaleString("en-US")} characters` }; },
      });
      ctx.options("Options", note("The HTML is parsed as an inert document: scripts, styles and embedded content are dropped and nothing is loaded."));
    }
  };


  /* ================================================ 4d. DEVELOPER */
  const ENTITY_NAMES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const ENTITY_EXTRA = { " ": "&nbsp;", "©": "&copy;", "®": "&reg;", "™": "&trade;", "€": "&euro;", "£": "&pound;", "¥": "&yen;", "§": "&sect;", "°": "&deg;", "±": "&plusmn;", "×": "&times;", "÷": "&divide;", "…": "&hellip;", "—": "&mdash;", "–": "&ndash;", "‘": "&lsquo;", "’": "&rsquo;", "“": "&ldquo;", "”": "&rdquo;", "•": "&bull;", "→": "&rarr;", "←": "&larr;" };
  function escapeEntities(s, nonAscii, named) {
    let out = s.replace(/[&<>"']/g, (c) => ENTITY_NAMES[c]);
    if (nonAscii) out = out.replace(/[^\x20-\x7e\n\r\t]/gu, (c) => (named && ENTITY_EXTRA[c]) || `&#${c.codePointAt(0)};`);
    return out;
  }
  function unescapeEntities(s) {
    const ta = document.createElement("textarea");
    // A textarea parses entities but never runs markup, so this is inert.
    let out = "";
    const STEP = 200000;
    for (let i = 0; i < s.length; ) {
      let j = Math.min(s.length, i + STEP);
      if (j < s.length) { const amp = s.lastIndexOf("&", j); if (amp > i && j - amp < 40) j = amp; }
      ta.innerHTML = s.slice(i, j).replace(/</g, "&lt;");
      out += ta.value;
      i = j;
    }
    return out;
  }
  async function hmacCheck(alg, secret, signingInput, sig) {
    const hash = { HS256: "SHA-256", HS384: "SHA-384", HS512: "SHA-512" }[alg];
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)));
    if (mac.length !== sig.length) return false;
    let d = 0;
    for (let i = 0; i < mac.length; i++) d |= mac[i] ^ sig[i];
    return d === 0;
  }
  async function decodeJwt(token, secret) {
    const t = token.trim().replace(/^bearer\s+/i, "").replace(/\s+/g, "");
    const parts = t.split(".");
    if (parts.length < 2 || parts.length > 3 || parts.some((p, i) => i < 2 && !p)) fail("A JWT has three parts separated by dots (header.payload.signature).", "E-JWT-FORMAT");
    const dec = (p, what) => {
      try { return JSON.parse(utf8Strict(b64ToBytes(p))); } catch { fail(`The ${what} is not valid Base64URL-encoded JSON.`, "E-JWT-FORMAT"); }
      return null;
    };
    const header = dec(parts[0], "header"), payload = dec(parts[1], "payload");
    const alg = header && typeof header.alg === "string" ? header.alg : "";
    let sig = { state: "none", text: "This token has no signature (alg none). Anyone could have written it." };
    if (parts[2]) {
      if (/^HS(256|384|512)$/.test(alg)) {
        if (!secret) sig = { state: "unchecked", text: `Signed with ${alg}. Type the secret in the options to verify it.` };
        else {
          let ok = false;
          try { ok = await hmacCheck(alg, secret, `${parts[0]}.${parts[1]}`, b64ToBytes(parts[2])); } catch { ok = false; }
          sig = ok ? { state: "valid", text: `Signature valid (${alg}). The secret matches.` } : { state: "invalid", text: `Signature does NOT match this secret (${alg}).` };
        }
      } else sig = { state: "unchecked", text: `Signed with ${alg || "an unknown algorithm"}. Checking needs a public key, which this tool does not take. The contents shown are decoded, not verified.` };
    }
    return { header, payload, alg, sig, parts };
  }

  E.dev = function runDev(mount, ctx) {
    injectStyles(); // every runner owns its styles: a tool opened first (deep link) must not look unstyled
    const mode = ctx.tool.kind.split(":")[1] || "base64";
    const { el } = ctx;
    const C = controls(ctx);
    const note = (t) => el("p", { class: "tx-note", text: t });
    const grab = (c) => c.get();

    if (mode === "base64") {
      const dir = C.seg("dir", "Direction", [["enc", "Encode"], ["dec", "Decode"]], "enc");
      const urlsafe = C.check("urlsafe", "URL-safe alphabet (- and _)", false);
      const nopad = C.check("nopad", "Leave out = padding", false);
      const wrap = C.check("wrap", "Wrap lines at 76 characters", false);
      ctx.options("Options", dir.node, urlsafe.node, nopad.node, wrap.node, note("Decoding accepts both alphabets, with or without padding, and a data:…;base64, prefix. Drop any file here to encode it."));
      let fileState = null;
      let prevUrl = null;
      let lt;
      const clearFile = () => { fileState = null; };
      lt = liveTool(ctx, {
        runEmpty: true, code: "BASE64", noChain: false, controls: { dir, urlsafe, nopad, wrap },
        inputs: [{ key: "a", label: "Input", rows: 9, placeholder: "Text to encode, or Base64 to decode. You can also drop any file to encode it.", sample: () => (dir.get() === "dec" ? "T3hpYmVuY2ggcnVucyAxMDAlIGxvY2FsbHkh" : "Oxibench runs 100% locally! ✓ héllo"), accept: "" }],
        out: { title: "Result", ext: "txt", rows: 9 },
        onFiles: async (files) => {
          const f = files[0];
          if (!f) return;
          if (f.size > 25 * 1048576) { ctx.toast("This file is over 25 MB. Use the oxi command line for large files.", "err"); return; }
          const u8 = new Uint8Array(await f.arrayBuffer());
          dir.set("enc");
          lt.byKey.a.ta.value = "";
          lt.byKey.a.set("");
          fileState = { name: f.name, u8 };
          lt.exec();
        },
        compute(vals, o) {
          if (fileState && o.dir === "enc") {
            let t = bytesToB64(fileState.u8);
            if (o.urlsafe) t = t.replace(/\+/g, "-").replace(/\//g, "_");
            if (o.nopad) t = t.replace(/=+$/, "");
            if (o.wrap) t = t.replace(/(.{76})(?=.)/g, "$1\n");
            return { text: t, note: `${fileState.name}: ${plural(fileState.u8.length, "byte")} → ${plural(t.length, "character")}`, data: { file: fileState.name } };
          }
          if (!vals.a) return { empty: true };
          const res = PURE.b64(vals.a, o);
          if (res.binary) {
            const m = /^\s*data:([\w.+/-]*)(?:;[\w=.+-]+)*;base64,/i.exec(vals.a);
            res.data.u8 = b64ToBytes(m ? vals.a.slice(m[0].length) : vals.a);
            res.copyable = false;
          }
          return res;
        },
        view(res, host) {
          if (prevUrl) { URL.revokeObjectURL(prevUrl); prevUrl = null; }
          if (!res.binary) return;
          const u8 = res.data.u8;
          const mime = res.data.mime || "application/octet-stream";
          host.append(el("div", { class: "sx-msg sx-msg--warn", role: "status", text: `This is binary data (${ctx.fmtBytes(u8.length)}), not text. Download it as a file.` }));
          if (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(mime) || (u8[0] === 0x89 && u8[1] === 0x50) || (u8[0] === 0xff && u8[1] === 0xd8)) {
            const type = /^image\//.test(mime) ? mime : u8[0] === 0x89 ? "image/png" : "image/jpeg";
            prevUrl = URL.createObjectURL(new Blob([u8], { type }));
            host.append(el("div", { class: "sx-preview__box" }, el("img", { src: prevUrl, alt: "Decoded image", style: { maxWidth: "100%", maxHeight: "320px" } })));
          }
          const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" })[mime] || (u8[0] === 0x25 && u8[1] === 0x50 ? "pdf" : u8[0] === 0x89 ? "png" : u8[0] === 0xff && u8[1] === 0xd8 ? "jpg" : "bin");
          host.append(el("div", { class: "tx-bar" }, el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Download decoded file", onClick: () => ctx.download(u8, `decoded.${ext}`, mime) })));
        },
      });
      lt.byKey.a.listen(() => { if (lt.byKey.a.ta.value) clearFile(); });
      ctx.onCleanup(() => { if (prevUrl) URL.revokeObjectURL(prevUrl); });
    } else if (mode === "url") {
      const dir = C.seg("dir", "Direction", [["enc", "Encode"], ["dec", "Decode"]], "enc");
      const m = C.select("mode", "Encode as", [["component", "Component (everything, for one value)"], ["full", "Whole URL (keeps : / ? # &)"], ["form", "Form data (space becomes +)"]], "component");
      ctx.options("Options", dir.node, m.node, note("Decoding turns %XX back into characters; in Form mode + also means a space. When the input is a full URL its parts are listed below."));
      liveTool(ctx, {
        work: "url", code: "URL", controls: { dir, mode: m },
        inputs: [{ key: "a", label: "Input", rows: 6, placeholder: "Text or a URL.", sample: () => (dir.get() === "dec" ? "https://oxibench.dev/tools?from=pdf&q=caf%C3%A9%20menu#top" : "https://oxibench.dev/tools?from=pdf&to=svg&q=café menu#top"), accept: ".txt" }],
        out: { title: "Result", rows: 6 },
        view(res, host) {
          const p = res.data && res.data.parts;
          if (p && p.length) host.append(kvView(ctx, p));
        },
      });
    } else if (mode === "utm") {
      const all = C.check("all", "Remove every query parameter", false);
      const extra = C.text("extra", "Also remove these parameters", "", { grow: true, placeholder: "ref, session_id" });
      ctx.options("Options", all.node, extra.node, note("Removes utm_*, fbclid, gclid, msclkid, mc_eid, igshid, ref_src and other known trackers. One link per line. Nothing is fetched or opened."));
      liveTool(ctx, { work: "utm", code: "UTM", controls: { all, extra }, inputs: [{ key: "a", label: "Links", rows: 8, placeholder: "Paste one or more links, one per line.", sample: "https://example.com/launch?utm_source=twitter&utm_medium=social&fbclid=abc123&id=42\nhttps://shop.example/p/9?gclid=XYZ&color=red#reviews", accept: ".txt" }], out: { title: "Clean links", rows: 8 } });
    } else if (mode === "entities") {
      const dir = C.seg("dir", "Direction", [["esc", "Escape"], ["unesc", "Unescape"]], "esc");
      const non = C.check("nonAscii", "Also convert non-ASCII characters (é → &eacute; / &#233;)", false);
      ctx.options("Options", dir.node, non.node, note("Escape handles & < > \" '. Unescape understands every named entity (&copy;), decimal (&#169;) and hex (&#xA9;) entity. Nothing is rendered or run."));
      liveTool(ctx, {
        code: "ENTITIES", controls: { dir, nonAscii: non },
        inputs: [{ key: "a", label: "Input", rows: 8, placeholder: "Text or HTML to escape, or entities to unescape.", sample: () => (dir.get() === "unesc" ? "&lt;div class=&quot;hero&quot;&gt;Oxibench &amp; friends &copy; 2026 &#9731; &#x1F600;&lt;/div&gt;" : "<div class=\"hero\">Oxibench & friends © 2026 ☃</div>"), accept: ".html,.txt,.xml" }],
        out: { title: "Result", rows: 8 },
        compute(vals, o) {
          const t = o.dir === "unesc" ? unescapeEntities(vals.a) : escapeEntities(vals.a, o.nonAscii, true);
          return { text: t, note: `${vals.a.length.toLocaleString("en-US")} → ${t.length.toLocaleString("en-US")} characters` };
        },
      });
    } else if (mode === "encodings") {
      const dir = C.select("dir", "Convert", [["enc", "Text → hex, binary, decimal, Morse…"], ["hex", "Hex → text"], ["bin", "Binary → text"], ["dec", "Decimal bytes → text"], ["morse", "Morse → text"]], "enc");
      ctx.options("Options", dir.node, note("Text is encoded as UTF-8, so é is two bytes (C3 A9). Morse uses spaces between letters and / between words."));
      liveTool(ctx, {
        work: "encodings", code: "ENCODINGS", controls: { dir },
        inputs: [{ key: "a", label: "Input", rows: 6, placeholder: "Text to convert, or hex / binary / decimal / Morse to decode.", sample: () => ({ enc: "Oxibench é", hex: "4f 78 69 62 65 6e 63 68", bin: "01001111 01111000 01101001", dec: "79 120 105 98 101 110 99 104", morse: "... --- ..." })[dir.get()], accept: ".txt" }],
        out: { title: "Result", rows: 10 },
      });
    } else if (mode === "jwt") {
      const secret = C.text("secret", "HMAC secret (optional, to verify HS256/384/512)", "", { type: "password", remember: false, grow: true, placeholder: "your-256-bit-secret" });
      ctx.options("Options", secret.node, note("Decoding happens on this device. The token and the secret are never sent anywhere. Only HMAC signatures can be checked here; RS/ES/PS tokens are decoded but not verified."));
      const fmtDate = (s) => {
        const d = new Date(s * 1000);
        if (!Number.isFinite(d.getTime())) return String(s);
        const diff = Math.round((d.getTime() - Date.now()) / 1000), a = Math.abs(diff);
        const unit = a >= 86400 ? [Math.round(a / 86400), "day"] : a >= 3600 ? [Math.round(a / 3600), "hour"] : a >= 60 ? [Math.round(a / 60), "minute"] : [a, "second"];
        return `${d.toISOString().replace(".000Z", "Z")} (${unit[0]} ${unit[1]}${unit[0] === 1 ? "" : "s"} ${diff < 0 ? "ago" : "from now"})`;
      };
      liveTool(ctx, {
        code: "JWT", controls: { secret }, noChain: true,
        inputs: [{ key: "a", label: "Token", rows: 7, placeholder: "Paste a JSON Web Token (eyJ…).", sample: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", accept: ".txt,.jwt" }],
        out: { title: "Decoded", ext: "json", rows: 12 },
        async compute(vals, o) {
          const r = await decodeJwt(vals.a, o.secret);
          const text = JSON.stringify({ header: r.header, payload: r.payload }, null, 2);
          return { text, ext: "json", note: r.alg ? `alg ${r.alg}` : "", data: r };
        },
        view(res, host) {
          const r = res.data;
          const cls = r.sig.state === "valid" ? "ok" : r.sig.state === "invalid" ? "err" : "warn";
          host.append(el("div", { class: `sx-msg sx-msg--${cls}`, role: "status", "data-tx": "sig", "data-state": r.sig.state, text: r.sig.text }));
          const p = r.payload && typeof r.payload === "object" ? r.payload : {};
          const rows = [];
          for (const [k, label] of [["iss", "Issuer"], ["sub", "Subject"], ["aud", "Audience"], ["jti", "Token id"]]) if (p[k] !== undefined) rows.push([label, typeof p[k] === "string" ? p[k] : JSON.stringify(p[k])]);
          for (const [k, label] of [["iat", "Issued at"], ["nbf", "Not before"], ["exp", "Expires"]]) if (typeof p[k] === "number") rows.push([label, fmtDate(p[k])]);
          if (typeof p.exp === "number") rows.push(["Status", p.exp * 1000 < Date.now() ? "Expired" : "Not expired"]);
          if (rows.length) host.append(kvView(ctx, rows));
        },
      });
    } else if (mode === "regex") {
      const pattern = C.text("pattern", "Pattern", "", { grow: true, placeholder: "e.g. (\\w+)@(\\w+)\\.com", remember: false });
      const FL = [["g", "g global"], ["i", "i ignore case"], ["m", "m multiline"], ["s", "s dot matches newline"], ["u", "u unicode"]];
      const flagCtl = Object.fromEntries(FL.map(([f, t]) => [f, C.check(`f_${f}`, t, f === "g")]));
      const repl = C.text("repl", "Replace with (optional preview)", "", { grow: true, placeholder: "$1 or $<name>", remember: false });
      ctx.options("Replace", repl.node, note("Leave empty to list the matches. Use $1, $<name> and $& in the replacement. Patterns that run over 2 seconds are stopped."));
      const flagsNode = el("div", { class: "sx-row", role: "group", "aria-label": "Flags" }, ...Object.values(flagCtl).map((c) => c.node));
      let lt;
      lt = liveTool(ctx, {
        work: "regex", code: "REGEX", noChain: true, runEmpty: false,
        controls: { pattern, ...flagCtl, repl },
        before: [pattern.node, flagsNode],
        collect: () => ({ pattern: pattern.get(), flags: Object.keys(flagCtl).filter((f) => flagCtl[f].get()).join(""), repl: repl.get() }),
        inputs: [{ key: "a", label: "Test text", rows: 9, placeholder: "Paste the text to search.", sample: () => { if (!pattern.get()) pattern.set("[\\w.]+@[\\w.]+"); return "Contact ada@example.com or grace@navy.mil.\nCall 555-0100 before 5pm. Invoice #INV-2041 is due 2026-12-31."; }, accept: ".txt,.log,.md,.csv,.json" }],
        out: { title: "Matches", rows: 6 },
        view(res, host) {
          const d = res.data;
          const text = lt.byKey.a.value;
          if (!d.total) { host.append(el("div", { class: "sx-msg sx-msg--warn", role: "status", text: "No matches. Check the pattern and flags." })); return; }
          if (!d.replaced) {
            if (text.length <= 100000) {
              const box = el("div", { class: "tx-code", "data-tx": "highlight" });
              let pos = 0;
              for (const m of d.matches.slice(0, 3000)) {
                if (m.i < pos) continue;
                if (m.i > pos) box.append(document.createTextNode(text.slice(pos, m.i)));
                if (m.n) box.append(el("mark", { class: "tx-mark", text: text.slice(m.i, m.i + m.n) }));
                pos = m.i + m.n;
              }
              box.append(document.createTextNode(text.slice(pos)));
              host.append(box);
            }
            const gmax = d.matches.reduce((n, m) => Math.max(n, m.groups.length), 0);
            const head = ["#", "At", "Match", ...Array.from({ length: gmax }, (_, i) => `$${i + 1}`)];
            const rowsShown = d.matches.slice(0, 200).map((m, i) => [i + 1, m.i, m.text, ...Array.from({ length: gmax }, (_, k) => (m.groups[k] === null || m.groups[k] === undefined ? "—" : m.groups[k]))]);
            host.append(tableView(ctx, head, rowsShown, 0));
            const named = d.matches.find((m) => m.named);
            if (named) host.append(note(`Named groups: ${Object.keys(named.named).join(", ")}. First match: ${JSON.stringify(named.named)}`));
            if (d.matches.length > 200) host.append(note(`Showing the first 200 matches. Copy and Download list every match found.`));
          }
        },
      });
    } else if (mode === "sql") {
      const m = C.seg("mode", "Action", [["format", "Format"], ["minify", "Minify"]], "format");
      const kw = C.select("kw", "Keywords", [["upper", "UPPER CASE"], ["lower", "lower case"], ["keep", "Keep as typed"]], "upper");
      const indent = C.select("indent", "Indent", [["2", "2 spaces"], ["4", "4 spaces"], ["tab", "Tab"]], "2");
      ctx.options("Options", m.node, kw.node, indent.node, note("Works on standard SQL (SELECT, INSERT, UPDATE, CREATE …). Strings, quoted names and comments are kept as they are. The SQL is never run."));
      liveTool(ctx, { work: "sql", code: "SQL", controls: { mode: m, kw, indent }, inputs: [{ key: "a", label: "SQL", rows: 10, placeholder: "Paste SQL.", sample: "select u.id, u.name, count(o.id) as orders from users u left join orders o on o.user_id = u.id where u.active = 1 and o.total > 10.5 group by u.id, u.name having count(o.id) > 2 order by orders desc limit 20;", accept: ".sql,.txt" }], out: { title: "Result", ext: "sql", rows: 10 } });
    } else if (mode === "minify") {
      const lang = C.select("lang", "Language", [["auto", "Detect automatically"], ["css", "CSS"], ["html", "HTML"]], "auto");
      const action = C.seg("action", "Action", [["min", "Minify"], ["pretty", "Beautify"]], "min");
      ctx.options("Options", lang.node, action.node, note("CSS and HTML only. Comments are removed, whitespace is collapsed, and <pre>, <textarea>, <script> and <style> contents are left alone."));
      liveTool(ctx, { work: "minify", code: "MINIFY", controls: { lang, action }, inputs: [{ key: "a", label: "Source", rows: 11, placeholder: "Paste CSS or HTML.", sample: ".card {\n  /* a card */\n  margin: 0 auto;\n  padding: 16px 24px;\n  color: #ff0000;\n}\n\n.card:hover { box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2); }", accept: ".css,.html,.htm,.txt" }], out: { title: "Result", ext: "css", rows: 11 } });
    } else if (mode === "cron") {
      const count = C.number("count", "Show next runs", 8, { min: 1, max: 50, step: 1 });
      const tz = C.seg("tz", "Time zone", [["local", "My local time"], ["utc", "UTC"]], "local");
      ctx.options("Options", count.node, tz.node, note("Standard 5-field cron (minute hour day month weekday) and shortcuts such as @daily. When both day-of-month and day-of-week are set, either may match, as cron does."));
      liveTool(ctx, {
        work: "cron", code: "CRON", noChain: true, noText: true, controls: { count, tz },
        collect: () => ({ count: Math.max(1, Math.min(50, Math.floor(count.get()) || 8)), utc: tz.get() === "utc", now: Date.now() }),
        inputs: [{ key: "a", label: "Cron expression", rows: 2, placeholder: "*/15 9-17 * * 1-5", sample: "*/15 9-17 * * 1-5", accept: ".txt" }],
        out: { title: "Schedule" },
        view(res, host) {
          const d = res.data;
          host.append(el("div", { class: "sx-msg sx-msg--ok", role: "status", "data-tx": "cron-desc", text: d.desc }));
          const utc = tz.get() === "utc";
          const fmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: utc ? "UTC" : undefined });
          host.append(tableView(ctx, ["#", `Next runs (${utc ? "UTC" : "local time"})`], d.runs.map((t, i) => [i + 1, fmt.format(new Date(t))]), 0));
          const names = ["Minute", "Hour", "Day of month", "Month", "Day of week"];
          host.append(kvView(ctx, d.fields.map((f, i) => [names[i], f]), { copy: false }));
        },
      });
    } else if (mode === "chmod") {
      injectStyles();
      const roles = ["Owner", "Group", "Everyone else"];
      const perms = ["Read (4)", "Write (2)", "Execute (1)"];
      const cbs = Array.from({ length: 9 }, (_, i) => el("input", { type: "checkbox", "aria-label": `${roles[Math.floor(i / 3)]} ${perms[i % 3]}`, "data-bit": String(i) }));
      const spec = ["Setuid (4)", "Setgid (2)", "Sticky (1)"].map((t) => el("input", { type: "checkbox", "aria-label": t }));
      const pr = ctx.prefs("octal", "755");
      const octIn = el("input", { type: "text", inputmode: "numeric", maxlength: "4", spellcheck: "false", autocomplete: "off", "aria-label": "Octal permissions", "data-tx": "octal" });
      const symIn = el("input", { type: "text", maxlength: "9", spellcheck: "false", autocomplete: "off", "aria-label": "Symbolic permissions", "data-tx": "symbolic" });
      const out = el("div", { "data-tx": "view" });
      const err = el("div", { class: "sx-msg sx-msg--err", role: "alert", hidden: true });
      let current = "755";
      const symbolic = () => [0, 3, 6].map((o, k) => {
        const x = cbs[o + 2].checked, special = spec[k].checked;
        const xc = special ? (k === 2 ? (x ? "t" : "T") : (x ? "s" : "S")) : (x ? "x" : "-");
        return (cbs[o].checked ? "r" : "-") + (cbs[o + 1].checked ? "w" : "-") + xc;
      }).join("");
      const octal = () => {
        const sp = (spec[0].checked ? 4 : 0) + (spec[1].checked ? 2 : 0) + (spec[2].checked ? 1 : 0);
        return (sp ? String(sp) : "") + [0, 3, 6].map((o) => (cbs[o].checked ? 4 : 0) + (cbs[o + 1].checked ? 2 : 0) + (cbs[o + 2].checked ? 1 : 0)).join("");
      };
      const setFromOctal = (v) => {
        const sp = v.length === 4 ? Number(v[0]) : 0;
        spec.forEach((c, i) => { c.checked = Boolean(sp & (4 >> i)); });
        v.slice(-3).split("").map(Number).forEach((n, i) => { cbs[i * 3].checked = Boolean(n & 4); cbs[i * 3 + 1].checked = Boolean(n & 2); cbs[i * 3 + 2].checked = Boolean(n & 1); });
      };
      const parseSym = (s) => {
        if (!/^[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]$/.test(s)) return null;
        const bits = [], sp = [false, false, false];
        for (let i = 0; i < 9; i++) {
          const c = s[i];
          const k = Math.floor(i / 3);
          if (i % 3 === 2) { bits.push(c === "x" || c === "s" || c === "t"); if (c === "s" || c === "S" || c === "t" || c === "T") sp[k] = true; } else bits.push(c !== "-");
        }
        return { bits, sp };
      };
      const draw = (source) => {
        const o = octal(), s = symbolic();
        current = o;
        if (source !== "octal") octIn.value = o;
        if (source !== "sym") symIn.value = s;
        err.hidden = true;
        pr.set(o);
        out.textContent = "";
        out.append(kvView(ctx, [["Octal", o, { big: true }], ["Symbolic", s, { big: true }], ["Command", `chmod ${o} file`], ["Long form", `chmod ${["u", "g", "o"].map((w, k) => `${w}=${[cbs[k * 3].checked ? "r" : "", cbs[k * 3 + 1].checked ? "w" : "", cbs[k * 3 + 2].checked ? "x" : ""].join("")}`).join(",")} file`], ["ls -l style", `-${s}`]]));
        out.append(el("p", { class: "tx-note", text: o.length === 4 ? "The first digit holds the special bits: 4 setuid, 2 setgid, 1 sticky." : "A leading 0 can be added for the special bits, e.g. 1777 for a sticky directory." }));
      };
      cbs.forEach((c) => c.addEventListener("change", () => draw()));
      spec.forEach((c) => c.addEventListener("change", () => draw()));
      octIn.addEventListener("input", () => {
        const v = octIn.value.trim();
        if (!/^[0-7]{3,4}$/.test(v)) { err.hidden = false; err.textContent = "Enter 3 or 4 octal digits (0–7), for example 644."; return; }
        setFromOctal(v); draw("octal");
      });
      symIn.addEventListener("input", () => {
        const p = parseSym(symIn.value.trim());
        if (!p) { err.hidden = false; err.textContent = "Enter 9 characters such as rwxr-xr-x (r, w, x, s, t or -)."; return; }
        p.bits.forEach((b, i) => { cbs[i].checked = b; });
        p.sp.forEach((b, i) => { spec[i].checked = b; });
        draw("sym");
      });
      const initial = /^[0-7]{3,4}$/.test(String(pr.get())) ? String(pr.get()) : "755";
      setFromOctal(initial);
      ctx.input("Permissions",
        el("div", { class: "tx-grid" }, el("label", { class: "sx-field" }, el("span", { text: "Octal" }), octIn), el("label", { class: "sx-field" }, el("span", { text: "Symbolic" }), symIn)),
        el("div", { class: "tx-perm" }, ...roles.map((r, ri) => el("div", { class: "sx-field", role: "group", "aria-label": r }, el("span", { text: r }), ...perms.map((p, pi) => el("label", { class: "sx-check" }, cbs[ri * 3 + pi], p))))),
        el("div", { class: "sx-field", role: "group", "aria-label": "Special bits" }, el("span", { text: "Special bits" }), el("div", { class: "sx-row" }, ...["Setuid (4)", "Setgid (2)", "Sticky (1)"].map((p, i) => el("label", { class: "sx-check" }, spec[i], p)))),
        err);
      ctx.output("Result", out, el("div", { class: "tx-bar" }, el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Copy command", onClick: () => ctx.copy(`chmod ${current} file`, "command") })));
      draw();
    } else if (mode === "cidr") {
      liveTool(ctx, {
        work: "cidr", code: "CIDR", noChain: true, noText: true,
        inputs: [{ key: "a", label: "IPv4 address with prefix", rows: 2, placeholder: "192.168.10.37/24", sample: "192.168.10.37/24", accept: ".txt" }],
        out: { title: "Network" },
        view(res, host) {
          host.append(kvView(ctx, res.data.rows));
        },
      });
      ctx.options("Options", note("IPv4 only. Enter an address and prefix (10.0.0.5/16), or an address and mask (10.0.0.5 255.255.0.0). Nothing is looked up online."));
    } else if (mode === "http") {
      injectStyles();
      const q = el("input", { type: "search", "aria-label": "Search status codes", placeholder: "Search a code or name (404, timeout)…", spellcheck: "false", autocomplete: "off", "data-tx": "q" });
      const cls = C.select("cls", "Class", [["", "All classes"], ["1", "1xx Informational"], ["2", "2xx Success"], ["3", "3xx Redirection"], ["4", "4xx Client error"], ["5", "5xx Server error"]], "");
      const body = el("tbody");
      const none = el("div", { class: "sx-msg sx-msg--warn", role: "status", "data-tx": "none", hidden: true, text: "No status code matches." });
      const count = el("span", { class: "tx-meta" });
      const draw = () => {
        const s = q.value.trim().toLowerCase(), c = cls.get();
        body.textContent = "";
        let n = 0;
        for (const [code, name, desc] of HTTP_CODES) {
          if (c && String(code)[0] !== c) continue;
          if (s && !`${code} ${name} ${desc}`.toLowerCase().includes(s)) continue;
          n++;
          body.append(el("tr", { "data-code": String(code) }, el("td", { class: "num", text: String(code) }), el("td", { text: name }), el("td", { text: desc })));
        }
        none.hidden = n > 0;
        count.textContent = `${n} of ${HTTP_CODES.length}`;
      };
      q.addEventListener("input", draw);
      cls.listen(draw);
      ctx.input("Search", q);
      ctx.options("Options", cls.node);
      ctx.output("Status codes", el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" }, el("thead", {}, el("tr", {}, el("th", { class: "num", text: "Code" }), el("th", { text: "Name" }), el("th", { text: "Meaning" }))), body)), none, el("div", { class: "tx-bar" }, count));
      draw();
    } else {
      // number base
      const base = C.select("base", "Input base", [["10", "Decimal (10)"], ["16", "Hexadecimal (16)"], ["2", "Binary (2)"], ["8", "Octal (8)"], ["36", "Base 36"]], "10");
      ctx.options("Options", base.node, note("Any size: values are exact BigInts, not rounded floating-point numbers. Prefixes 0x, 0b and 0o and a leading minus are accepted."));
      liveTool(ctx, {
        work: "base", code: "BASE", noChain: true, noText: true, controls: { base },
        inputs: [{ key: "a", label: "Number", rows: 2, placeholder: "255", sample: () => ({ 10: "18446744073709551615", 16: "0xDEADBEEF", 2: "0b1011", 8: "0o755", 36: "zz" })[base.get()], accept: ".txt" }],
        out: { title: "In every base" },
        view(res, host) { host.append(kvView(ctx, res.data.rows)); },
      });
    }
  };


  /* ================================================ 4e. DESIGN */
  // ---- colour maths. Every function takes sRGB 0..255 triples and works without a DOM.
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const srgbToLin = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const linToSrgb = (l) => (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055) * 255;
  function rgbToOklab([r, g, b]) {
    const R = srgbToLin(r), G = srgbToLin(g), B = srgbToLin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  function oklabToLin([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }
  const inGamut = (lin) => lin.every((v) => v >= -0.0001 && v <= 1.0001);
  const linToRgb = (lin) => lin.map((v) => clamp(linToSrgb(clamp(v, 0, 1)), 0, 255));
  function oklabToRgb(lab) { return linToRgb(oklabToLin(lab)); }
  function oklchToRgb(L, C, H) {
    const rad = (H * Math.PI) / 180;
    const at = (c) => oklabToLin([L, c * Math.cos(rad), c * Math.sin(rad)]);
    let lin = at(C);
    if (!inGamut(lin)) { let lo = 0, hi = C; for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (inGamut(at(mid))) lo = mid; else hi = mid; } lin = at(lo); }
    return linToRgb(lin);
  }
  function rgbToOklch(rgb) {
    const [L, a, b] = rgbToOklab(rgb);
    const C = Math.hypot(a, b);
    let H = (Math.atan2(b, a) * 180) / Math.PI;
    if (H < 0) H += 360;
    return [L, C, C < 0.0002 ? 0 : H];
  }
  function rgbToHslF([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s * 100, l * 100];
  }
  function hslToRgbF(h, s, l) {
    h = ((h % 360) + 360) % 360; s = clamp(s, 0, 100) / 100; l = clamp(l, 0, 100) / 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => { const k = (n + h / 30) % 12; return (l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))) * 255; };
    return [f(0), f(8), f(4)];
  }
  const rgbToHwb = (rgb) => { const [h] = rgbToHslF(rgb); const w = Math.min(...rgb) / 255, bl = 1 - Math.max(...rgb) / 255; return [h, w * 100, bl * 100]; };
  function hwbToRgb(h, w, b) {
    w = clamp(w, 0, 100) / 100; b = clamp(b, 0, 100) / 100;
    if (w + b >= 1) { const g = (w / (w + b)) * 255; return [g, g, g]; }
    return hslToRgbF(h, 100, 50).map((c) => (c / 255 * (1 - w - b) + w) * 255);
  }
  function rgbToCmyk([r, g, b]) {
    const R = r / 255, G = g / 255, B = b / 255, k = 1 - Math.max(R, G, B);
    if (k >= 1) return [0, 0, 0, 100];
    return [((1 - R - k) / (1 - k)) * 100, ((1 - G - k) / (1 - k)) * 100, ((1 - B - k) / (1 - k)) * 100, k * 100];
  }
  const relLum = (rgb) => 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
  function contrastRatio(a, b) { const l1 = relLum(a), l2 = relLum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
  const hex2c = (v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0");
  const rgbToHex = (rgb, a) => `#${rgb.map(hex2c).join("")}${a !== undefined && a < 1 ? hex2c(a * 255) : ""}`;
  const rnd = (x, d = 0) => { const f = 10 ** d; const v = Math.round(x * f) / f; return Object.is(v, -0) ? 0 : v; };
  const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  let colorCanvas = null;
  function parseColor(text) {
    const t = String(text || "").trim().toLowerCase();
    if (!t) return null;
    let m = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(t);
    if (m && (t[0] === "#" || m[1].length === 6 || m[1].length === 8)) {
      let h = m[1];
      if (h.length <= 4) h = h.split("").map((c) => c + c).join("");
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return { rgb: [n(0), n(2), n(4)], a: h.length === 8 ? n(6) / 255 : 1 };
    }
    m = /^(rgba?|hsla?|hwb|oklch|oklab)\(\s*([^)]*)\)$/.exec(t);
    if (m) {
      const fn = m[1].replace(/a$/, "") === "rgb" ? "rgb" : m[1] === "hsla" ? "hsl" : m[1];
      const toks = m[2].trim().split(/[\s,/]+/).filter(Boolean);
      if (toks.length < 3 || toks.length > 4) return null;
      const parseTok = (s, ref, hue) => {
        if (s === "none") return 0;
        const mm = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|turn|grad)?$/.exec(s);
        if (!mm) return NaN;
        const v = Number(mm[1]);
        if (hue) return mm[2] === "turn" ? v * 360 : mm[2] === "rad" ? (v * 180) / Math.PI : mm[2] === "grad" ? v * 0.9 : v;
        return mm[2] === "%" ? (v * ref) / 100 : v;
      };
      let a = 1;
      if (toks[3] !== undefined) { a = parseTok(toks[3], 1); if (!Number.isFinite(a)) return null; a = clamp(a, 0, 1); }
      let rgb;
      if (fn === "rgb") { rgb = toks.slice(0, 3).map((s) => parseTok(s, 255)); if (rgb.some((v) => !Number.isFinite(v))) return null; rgb = rgb.map((v) => clamp(v, 0, 255)); }
      else if (fn === "hsl") { const h = parseTok(toks[0], 360, true), s = parseTok(toks[1], 100), l = parseTok(toks[2], 100); if (![h, s, l].every(Number.isFinite)) return null; rgb = hslToRgbF(h, s, l); }
      else if (fn === "hwb") { const h = parseTok(toks[0], 360, true), w = parseTok(toks[1], 100), b = parseTok(toks[2], 100); if (![h, w, b].every(Number.isFinite)) return null; rgb = hwbToRgb(h, w, b); }
      else if (fn === "oklch") { const L = parseTok(toks[0], 1), C = parseTok(toks[1], 0.4), H = parseTok(toks[2], 360, true); if (![L, C, H].every(Number.isFinite)) return null; rgb = oklchToRgb(clamp(L, 0, 1), Math.max(0, C), H); }
      else { const L = parseTok(toks[0], 1), A = parseTok(toks[1], 0.4), B = parseTok(toks[2], 0.4); if (![L, A, B].every(Number.isFinite)) return null; rgb = oklabToRgb([clamp(L, 0, 1), A, B]); }
      return { rgb: rgb.map((v) => Math.round(v)), a }; // a screen shows 8-bit channels, so the maths uses them too
    }
    if (t === "transparent") return { rgb: [0, 0, 0], a: 0 };
    if (/^[a-z]+$/.test(t) && typeof document !== "undefined") { // colour names: let the browser's own table answer
      if (!colorCanvas) colorCanvas = document.createElement("canvas").getContext("2d");
      colorCanvas.fillStyle = "#010203";
      colorCanvas.fillStyle = t;
      const v = colorCanvas.fillStyle;
      if (v === "#010203" && t !== "#010203") return null;
      const p = parseColor(v);
      return p;
    }
    return null;
  }
  const colorFormats = (rgb, a = 1) => {
    const [h, s, l] = rgbToHslF(rgb), [hw, w, bk] = rgbToHwb(rgb), [c, mg, y, k] = rgbToCmyk(rgb), [L, C, H] = rgbToOklch(rgb), [oL, oa, ob] = rgbToOklab(rgb);
    const al = a < 1 ? rnd(a, 3) : null;
    const r3 = rgb.map((v) => Math.round(v));
    return {
      hex: rgbToHex(rgb, a), hex8: `${rgbToHex(rgb)}${hex2c(a * 255)}`,
      rgb: al === null ? `rgb(${r3.join(", ")})` : `rgba(${r3.join(", ")}, ${al})`,
      hsl: al === null ? `hsl(${rnd(h)}, ${rnd(s)}%, ${rnd(l)}%)` : `hsla(${rnd(h)}, ${rnd(s)}%, ${rnd(l)}%, ${al})`,
      hwb: `hwb(${rnd(hw)} ${rnd(w)}% ${rnd(bk)}%${al === null ? "" : ` / ${al}`})`,
      cmyk: `cmyk(${rnd(c)}%, ${rnd(mg)}%, ${rnd(y)}%, ${rnd(k)}%)`,
      oklch: `oklch(${rnd(L, 3)} ${rnd(C, 3)} ${rnd(H, 1)}${al === null ? "" : ` / ${al}`})`,
      oklab: `oklab(${rnd(oL, 3)} ${rnd(oa, 3)} ${rnd(ob, 3)}${al === null ? "" : ` / ${al}`})`,
    };
  };
  function fmtColor(rgb, kind) {
    const f = colorFormats(rgb);
    return { hex: f.hex, rgb: f.rgb, hsl: f.hsl, oklch: f.oklch }[kind] || f.hex;
  }
  function suggestAccessible(fg, bg, target) {
    const [L, C, H] = rgbToOklch(fg);
    let best = null;
    for (const dir of [1, -1]) {
      for (let i = 1; i <= 200; i++) {
        const l = L + dir * i * 0.005;
        if (l < 0 || l > 1) break;
        const rgb = oklchToRgb(l, C, H);
        if (contrastRatio(rgb, bg) >= target) { if (!best || i * 0.005 < best.d) best = { rgb, d: i * 0.005 }; break; }
      }
    }
    return best && best.rgb;
  }
  function exportColors(list, name, kind, fmt) {
    const slug = String(name || "color").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "color";
    const v = (c) => fmtColor(c.rgb, fmt);
    if (kind === "css") return `:root {\n${list.map((c) => `  --${slug}-${c.name}: ${v(c)};`).join("\n")}\n}\n`;
    if (kind === "scss") return `${list.map((c) => `$${slug}-${c.name}: ${v(c)};`).join("\n")}\n`;
    if (kind === "tailwind") return `// tailwind.config.js → theme.extend.colors\n${slug.replace(/-(\w)/g, (_, x) => x.toUpperCase())}: {\n${list.map((c) => `  ${/^\d/.test(c.name) ? c.name : JSON.stringify(c.name)}: '${v(c)}',`).join("\n")}\n},\n`;
    if (kind === "json") return `${JSON.stringify({ [slug]: Object.fromEntries(list.map((c) => [c.name, v(c)])) }, null, 2)}\n`;
    return `${list.map((c) => `${c.name}: ${v(c)}`).join("\n")}\n`;
  }

  // CSS that the generators emit: numbers only, so it is safe to put into style attributes.
  const num = (x, d = 2) => String(rnd(x, d));
  const SHADE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
  const SHADE_L = [0.975, 0.94, 0.885, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42, 0.34, 0.25];
  function makeShades(rgb) {
    const [L, C, H] = rgbToOklch(rgb);
    let near = 0;
    SHADE_L.forEach((t, i) => { if (Math.abs(t - L) < Math.abs(SHADE_L[near] - L)) near = i; });
    return SHADE_STEPS.map((step, i) => {
      if (i === near) return { name: String(step), rgb: rgb.slice() };
      const ch = C * (1 - 0.35 * Math.abs(SHADE_L[i] - 0.6) / 0.4);
      return { name: String(step), rgb: oklchToRgb(SHADE_L[i], Math.max(0, ch), H) };
    });
  }
  const SCHEMES = {
    complementary: [0, 180], analogous: [-30, 0, 30], triadic: [0, 120, 240], tetradic: [0, 60, 180, 240], split: [0, 150, 210], square: [0, 90, 180, 270],
  };
  function makeHarmony(rgb, scheme) {
    const [h, s, l] = rgbToHslF(rgb);
    if (scheme === "mono") return [18, 32, 50, 68, 84].map((tl, i) => ({ name: String(i + 1), rgb: hslToRgbF(h, s, tl) }));
    return (SCHEMES[scheme] || SCHEMES.complementary).map((d, i) => ({ name: String(i + 1), rgb: d === 0 ? rgb.slice() : hslToRgbF(h + d, s, l) }));
  }
  // Sizes are typed in px or rem; the answer is always in rem so it follows the reader's own font size.
  function clampCss(o) {
    const root = o.root > 0 ? o.root : 16;
    const toPx = (v) => (o.unit === "rem" ? v * root : v);
    const min = toPx(o.min), max = toPx(o.max), v1 = o.vmin, v2 = o.vmax;
    if (![min, max, v1, v2].every(Number.isFinite) || v1 < 0 || v2 <= v1) fail("Enter two sizes and two screen widths, the second width larger than the first.", "E-CLAMP-INPUT");
    const slope = (max - min) / (v2 - v1);
    const inter = min - slope * v1;
    const rem = (px) => `${rnd(px / root, 4)}rem`;
    const lo = Math.min(min, max), hi = Math.max(min, max);
    return { css: `clamp(${rem(lo)}, ${rem(inter)} ${slope < 0 ? "-" : "+"} ${rnd(Math.abs(slope) * 100, 4)}vw, ${rem(hi)})`, root, at: (vw) => clamp(inter + slope * vw, lo, hi) };
  }

  E.design = function runDesign(mount, ctx) {
    injectStyles();
    const mode = ctx.tool.kind.split(":")[1] || "color";
    const { el } = ctx;
    const C = controls(ctx);
    const note = (t) => el("p", { class: "tx-note", text: t });
    const swatch = (rgb, a = 1, label) => el("span", { class: "tx-sw", style: { background: rgbToHex(rgb, a) }, role: "img", "aria-label": label || rgbToHex(rgb, a) });
    const needColor = (text, what) => { const p = parseColor(text); if (!p) fail(`"${String(text).slice(0, 40)}" is not a colour I can read${what ? ` (${what})` : ""}. Try #1a73e8, rgb(26 115 232), hsl(217 80% 51%) or oklch(0.6 0.19 260).`, "E-COLOR-PARSE"); return p; };
    // Colour control: text box plus the system picker, kept in sync.
    const colorCtl = (key, label, def) => {
      const t = C.text(key, label, def, { placeholder: "#1a73e8" });
      const pick = el("input", { type: "color", "aria-label": `${label}: pick a colour`, class: "tx-pick" });
      const sync = () => { const p = parseColor(t.input.value); if (p) pick.value = rgbToHex(p.rgb); };
      sync();
      pick.addEventListener("input", () => { t.input.value = pick.value; t.input.dispatchEvent(new Event("input", { bubbles: true })); });
      t.input.addEventListener("input", sync);
      const node = el("div", { class: "sx-field" }, el("span", { text: label }), el("div", { class: "tx-colorrow" }, pick, t.input));
      return Object.assign(t, { node, setText: (x) => { t.input.value = x; sync(); t.input.dispatchEvent(new Event("input", { bubbles: true })); } });
    };
    const exportCtls = () => ({
      kind: C.select("kind", "Export as", [["css", "CSS variables"], ["scss", "SCSS variables"], ["tailwind", "Tailwind config"], ["json", "JSON"], ["list", "Plain list"]], "css"),
      fmt: C.select("fmt", "Colour format", [["hex", "HEX"], ["rgb", "RGB"], ["hsl", "HSL"], ["oklch", "OKLCH"]], "hex"),
      name: C.text("name", "Name", "brand", { placeholder: "brand" }),
    });
    const swatchView = (list, fmt, host) => host.append(el("div", { class: "tx-sws", "data-tx": "swatches" }, ...list.map((c) => {
      const txt = fmtColor(c.rgb, fmt);
      return el("button", { type: "button", class: "tx-swb", title: `Copy ${txt}`, "aria-label": `Copy ${c.name} ${txt}`, onClick: () => ctx.copy(txt, txt) }, el("span", { class: "tx-swb__c", style: { background: rgbToHex(c.rgb) } }), el("span", { class: "tx-swb__n", text: c.name }), el("span", { class: "tx-swb__v", text: txt }));
    })));

    if (mode === "color") {
      const input = colorCtl("color", "Colour", "#1a73e8");
      const eye = typeof window !== "undefined" && window.EyeDropper ? el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Pick from screen", onClick: async () => { try { const r = await new window.EyeDropper().open(); input.setText(r.sRGBHex); } catch { /* cancelled */ } } }) : null;
      ctx.options("Options", note("Reads HEX (3, 4, 6 or 8 digits), rgb(), hsl(), hwb(), oklch(), oklab() and colour names such as rebeccapurple. Out-of-range OKLCH colours are brought into the sRGB range."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "COLOR", controls: { color: input }, inTitle: "Pick a colour",
        before: [input.node, el("div", { class: "tx-bar" }, eye, el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Try a sample", onClick: () => input.setText("oklch(0.7 0.19 40)") }))],
        inputs: [], out: { title: "All formats", ext: "txt", rows: 8 },
        compute(_, o) {
          const p = needColor(o.color);
          const f = colorFormats(p.rgb, p.a);
          const rows = [["HEX", f.hex], ["RGB", f.rgb], ["HSL", f.hsl], ["HWB", f.hwb], ["CMYK", f.cmyk], ["OKLCH", f.oklch], ["OKLab", f.oklab]];
          if (p.a < 1) rows.splice(1, 0, ["HEX8", f.hex8]);
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows, rgb: p.rgb, a: p.a }, note: "" };
        },
        view(res, host) {
          host.append(el("div", { class: "tx-big", style: { background: rgbToHex(res.data.rgb, res.data.a) }, "data-tx": "big-swatch", role: "img", "aria-label": `Colour ${res.data.rows[0][1]}` }), kvView(ctx, res.data.rows));
        },
      });
    } else if (mode === "contrast") {
      const fg = colorCtl("fg", "Text colour", "#767676");
      const bg = colorCtl("bg", "Background colour", "#ffffff");
      ctx.options("Options", el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Swap colours", onClick: () => { const a = fg.get(), b = bg.get(); fg.setText(b); bg.setText(a); } }), note("WCAG 2.2 ratios. AA needs 4.5:1 for normal text and 3:1 for large text (24 px, or 19 px bold) and interface parts. AAA needs 7:1 and 4.5:1. A translucent text colour is blended over the background first."));
      const sample = el("div", { class: "tx-contrast", "data-tx": "sample" }, el("strong", { text: "Large text, 24 px" }), el("span", { text: "Normal text at 16 px: the quick brown fox jumps over the lazy dog." }));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "CONTRAST", controls: { fg, bg }, inTitle: "Colours", before: [fg.node, bg.node, sample], inputs: [], out: { title: "Result", ext: "txt", rows: 8 },
        compute(_, o) {
          const f = needColor(o.fg, "text"), b = needColor(o.bg, "background");
          const bgRgb = b.rgb, fgRgb = f.a < 1 ? mixRgb(bgRgb, f.rgb, f.a) : f.rgb;
          const ratio = contrastRatio(fgRgb, bgRgb);
          // Rounded like other checkers (4.48), but never rounded up into a pass it has not earned.
          const R0 = Math.round(ratio * 100) / 100;
          const R = [3, 4.5, 7].some((t) => R0 >= t && ratio < t) ? Math.floor(ratio * 100) / 100 : R0;
          const checks = [["Normal text · AA", 4.5], ["Normal text · AAA", 7], ["Large text · AA", 3], ["Large text · AAA", 4.5], ["Graphics & controls · AA", 3]];
          const rows = checks.map(([k, t]) => [k, ratio >= t, t]);
          const sug = ratio < 4.5 ? suggestAccessible(fgRgb, bgRgb, 4.5) : null;
          const text = `Contrast ratio ${R.toFixed(2)}:1\n${rows.map(([k, ok, t]) => `${k} (${t}:1): ${ok ? "Pass" : "Fail"}`).join("\n")}${sug ? `\nSuggested text colour for AA: ${rgbToHex(sug)} (${contrastRatio(sug, bgRgb).toFixed(2)}:1)` : ""}`;
          return { text, data: { ratio: R, fg: fgRgb, bg: bgRgb, rows, sug }, note: `${R.toFixed(2)}:1` };
        },
        view(res, host) {
          const d = res.data;
          sample.style.color = rgbToHex(d.fg); sample.style.background = rgbToHex(d.bg);
          host.append(el("div", { class: "tx-ratio", "data-tx": "ratio", text: `${d.ratio.toFixed(2)}:1`, "aria-label": `Contrast ratio ${d.ratio.toFixed(2)} to 1` }));
          host.append(el("div", { class: "tx-list", role: "list" }, ...d.rows.map(([k, ok, t]) => el("div", { class: "tx-row", role: "listitem", "data-ok": String(ok) }, el("span", { class: "tx-row__k", text: k }), el("span", { class: "tx-row__v", text: `needs ${t}:1` }), el("span", { class: ok ? "tx-pass-b" : "tx-fail-b", text: ok ? "Pass" : "Fail" })))));
          if (d.sug) {
            const hx = rgbToHex(d.sug);
            host.append(el("div", { class: "sx-msg sx-msg--warn", role: "status", "data-tx": "suggest" }, swatch(d.sug), el("span", { text: ` Try ${hx} for the text: ${contrastRatio(d.sug, d.bg).toFixed(2)}:1, passes AA. ` }), el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Use it", onClick: () => fg.setText(hx) })));
          }
        },
      });
    } else if (mode === "harmony") {
      const base = colorCtl("base", "Base colour", "#1a73e8");
      const scheme = C.select("scheme", "Scheme", [["complementary", "Complementary"], ["analogous", "Analogous"], ["triadic", "Triadic"], ["split", "Split-complementary"], ["tetradic", "Tetradic"], ["square", "Square"], ["mono", "Monochrome"]], "triadic");
      const ex = exportCtls();
      ctx.options("Options", scheme.node, ex.fmt.node, ex.kind.node, ex.name.node);
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "HARMONY", controls: { base, scheme, ...ex }, inTitle: "Base colour", before: [base.node], inputs: [], out: { title: "Palette", ext: "css", rows: 8 },
        compute(_, o) {
          const p = needColor(o.base);
          const list = makeHarmony(p.rgb, o.scheme);
          return { text: exportColors(list, o.name, o.kind, o.fmt), ext: o.kind === "json" ? "json" : o.kind === "scss" ? "scss" : o.kind === "tailwind" ? "js" : o.kind === "css" ? "css" : "txt", data: { list, fmt: o.fmt }, note: `${list.length} colours` };
        },
        view(res, host) { swatchView(res.data.list, res.data.fmt, host); },
      });
    } else if (mode === "shades") {
      const base = colorCtl("base", "Base colour", "#1a73e8");
      const ex = exportCtls();
      ctx.options("Options", ex.fmt.node, ex.kind.node, ex.name.node, note("Eleven steps from 50 (lightest) to 950 (darkest), spaced evenly in OKLCH so each step looks like the same distance. The step closest to your colour is replaced by your exact colour."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "SHADES", controls: { base, ...ex }, inTitle: "Base colour", before: [base.node], inputs: [], out: { title: "Scale", ext: "css", rows: 12 },
        compute(_, o) {
          const p = needColor(o.base);
          const list = makeShades(p.rgb);
          return { text: exportColors(list, o.name, o.kind, o.fmt), ext: o.kind === "json" ? "json" : o.kind === "scss" ? "scss" : o.kind === "tailwind" ? "js" : o.kind === "css" ? "css" : "txt", data: { list, fmt: o.fmt }, note: "11 steps" };
        },
        view(res, host) { swatchView(res.data.list, res.data.fmt, host); },
      });
    } else if (mode === "gradient") {
      const type = C.seg("type", "Type", [["linear", "Linear"], ["radial", "Radial"], ["conic", "Conic"]], "linear");
      const angle = C.range("angle", "Angle", 135, { min: 0, max: 360, step: 1, fmt: (v) => `${v}°` });
      let stops = [{ c: "#ff5f6d", p: 0 }, { c: "#ffc371", p: 100 }];
      const subs = [];
      const stopBox = el("div", { class: "tx-stops", "data-tx": "stops" });
      const fire = () => subs.forEach((f) => f());
      const drawStops = () => {
        stopBox.textContent = "";
        stops.forEach((s, i) => {
          const pick = el("input", { type: "color", class: "tx-pick", "aria-label": `Stop ${i + 1} colour`, value: (parseColor(s.c) ? rgbToHex(parseColor(s.c).rgb) : "#000000") });
          const txt = el("input", { type: "text", "aria-label": `Stop ${i + 1} colour text`, value: s.c, spellcheck: "false", autocomplete: "off" });
          const pos = el("input", { type: "number", min: "0", max: "100", step: "1", "aria-label": `Stop ${i + 1} position in percent`, value: String(s.p) });
          const del = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", "aria-label": `Remove stop ${i + 1}`, disabled: stops.length <= 2, onClick: () => { stops.splice(i, 1); drawStops(); fire(); } });
          pick.addEventListener("input", () => { s.c = pick.value; txt.value = pick.value; fire(); });
          txt.addEventListener("input", () => { s.c = txt.value; const p = parseColor(txt.value); if (p) pick.value = rgbToHex(p.rgb); fire(); });
          pos.addEventListener("input", () => { s.p = pos.value === "" ? NaN : Number(pos.value); fire(); });
          stopBox.append(el("div", { class: "tx-stop2" }, pick, txt, pos, del));
        });
      };
      const addBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Add colour stop", onClick: () => { if (stops.length >= 8) { ctx.toast("Eight colour stops is the limit here.", "info"); return; } stops.push({ c: "#6a11cb", p: 50 }); drawStops(); fire(); } });
      const PRESETS = { Sunset: [["#ff5f6d", 0], ["#ffc371", 100]], Ocean: [["#2193b0", 0], ["#6dd5ed", 100]], Mint: [["#00b09b", 0], ["#96c93d", 100]], Violet: [["#8e2de2", 0], ["#4a00e0", 100]], Dusk: [["#1f1c2c", 0], ["#928dab", 100]] };
      const presetRow = el("div", { class: "tx-chips", role: "group", "aria-label": "Presets" }, ...Object.entries(PRESETS).map(([n, st]) => el("button", { type: "button", class: "tx-chip", text: n, onClick: () => { stops = st.map(([c, p]) => ({ c, p })); drawStops(); fire(); } })));
      const stopCtl = { node: el("div", { class: "sx-field" }, el("span", { text: "Colour stops" }), stopBox, el("div", { class: "tx-bar" }, addBtn)), get: () => stops.map((s) => ({ ...s })), listen: (f) => { subs.push(f); }, fire };
      drawStops();
      const prev = el("div", { class: "tx-preview", "data-tx": "preview", role: "img", "aria-label": "Gradient preview" });
      ctx.options("Options", type.node, angle.node, note("Position is a percentage along the gradient line. Stops are sorted by position in the CSS."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "GRADIENT", controls: { type, angle, stops: stopCtl }, inTitle: "Gradient", preview: [prev], before: [presetRow, stopCtl.node], inputs: [], out: { title: "CSS", ext: "css", rows: 5 },
        compute(_, o) {
          const list = o.stops.map((s, i) => { const p = needColor(s.c, `stop ${i + 1}`); if (!Number.isFinite(s.p) || s.p < 0 || s.p > 100) fail(`Stop ${i + 1} needs a position from 0 to 100.`, "E-GRADIENT-INPUT"); return { hex: rgbToHex(p.rgb, p.a), p: s.p }; }).sort((a, b) => a.p - b.p);
          const parts = list.map((s) => `${s.hex} ${rnd(s.p, 1)}%`).join(", ");
          const fn = o.type === "radial" ? `radial-gradient(circle at center, ${parts})` : o.type === "conic" ? `conic-gradient(from ${Math.round(o.angle)}deg at center, ${parts})` : `linear-gradient(${Math.round(o.angle)}deg, ${parts})`;
          const css = `background: ${list[0].hex};\nbackground: ${fn};\n`;
          return { text: css, ext: "css", data: { fn }, note: `${list.length} stops` };
        },
        view(res) { prev.style.background = res.data.fn; },
      });
      angle.node.hidden = false;
      type.listen(() => { angle.node.hidden = type.get() === "radial"; });
      angle.node.hidden = type.get() === "radial";
    } else if (mode === "shadow") {
      const x = C.range("x", "Horizontal offset", 0, { min: -80, max: 80, step: 1, fmt: (v) => `${v}px` });
      const y = C.range("y", "Vertical offset", 8, { min: -80, max: 80, step: 1, fmt: (v) => `${v}px` });
      const blur = C.range("blur", "Blur", 24, { min: 0, max: 120, step: 1, fmt: (v) => `${v}px` });
      const spread = C.range("spread", "Spread", 0, { min: -50, max: 50, step: 1, fmt: (v) => `${v}px` });
      const color = colorCtl("color", "Shadow colour", "#000000");
      const opacity = C.range("opacity", "Opacity", 20, { min: 0, max: 100, step: 1, fmt: (v) => `${v}%` });
      const inset = C.check("inset", "Inner shadow (inset)", false);
      const smooth = C.check("smooth", "Layered, smoother shadow (5 layers)", false);
      const bgc = colorCtl("bg", "Preview background", "#f4f5f7");
      ctx.options("Options", x.node, y.node, blur.node, spread.node, color.node, opacity.node, inset.node, smooth.node, bgc.node);
      const box = el("div", { class: "tx-shadowbox", "data-tx": "box" }, el("span", { text: "Preview" }));
      const stage = el("div", { class: "tx-stage", "data-tx": "preview" }, box);
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "SHADOW", controls: { x, y, blur, spread, color, opacity, inset, smooth, bg: bgc }, preview: [stage], inputs: [], out: { title: "CSS", ext: "css", rows: 4 },
        compute(_, o) {
          const p = needColor(o.color, "shadow");
          const bgp = needColor(o.bg, "background");
          const a = clamp(o.opacity, 0, 100) / 100;
          const col = (al) => `rgba(${p.rgb.map(Math.round).join(", ")}, ${num(al * p.a, 3)})`;
          const ins = o.inset ? "inset " : "";
          let layers;
          if (o.smooth) layers = [1, 2, 4, 8, 16].map((k) => { const f = k / 16; return `${ins}${num(o.x * f, 1)}px ${num(o.y * f, 1)}px ${num(o.blur * f, 1)}px ${num(o.spread * f, 1)}px ${col(a * 0.35)}`; });
          else layers = [`${ins}${o.x}px ${o.y}px ${o.blur}px ${o.spread}px ${col(a)}`];
          const val = layers.join(",\n    ");
          return { text: `box-shadow: ${val};\n`, ext: "css", data: { val: layers.join(", "), bg: rgbToHex(bgp.rgb) }, note: o.smooth ? "5 layers" : "" };
        },
        view(res) { box.style.boxShadow = res.data.val; stage.style.background = res.data.bg; },
      });
    } else if (mode === "glass") {
      const tint = colorCtl("tint", "Glass colour", "#ffffff");
      const alpha = C.range("alpha", "Glass opacity", 25, { min: 0, max: 100, step: 1, fmt: (v) => `${v}%` });
      const blur = C.range("blur", "Blur", 12, { min: 0, max: 40, step: 1, fmt: (v) => `${v}px` });
      const sat = C.range("sat", "Saturation", 180, { min: 50, max: 250, step: 5, fmt: (v) => `${v}%` });
      const border = C.range("border", "Border opacity", 30, { min: 0, max: 100, step: 1, fmt: (v) => `${v}%` });
      const radius = C.range("radius", "Corner radius", 16, { min: 0, max: 60, step: 1, fmt: (v) => `${v}px` });
      const shadow = C.check("shadow", "Soft outer shadow", true);
      ctx.options("Options", tint.node, alpha.node, blur.node, sat.node, border.node, radius.node, shadow.node, note("Glass needs something colourful behind it. backdrop-filter works in all current browsers; the -webkit- line covers older Safari."));
      const card = el("div", { class: "tx-glass", "data-tx": "glass" }, el("strong", { text: "Frosted glass" }), el("span", { text: "Blurs what is behind it." }));
      const stage = el("div", { class: "tx-stage tx-stage--art", "data-tx": "preview" }, el("i", { class: "tx-blob tx-blob--a" }), el("i", { class: "tx-blob tx-blob--b" }), card);
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "GLASS", controls: { tint, alpha, blur, sat, border, radius, shadow }, preview: [stage], inputs: [], out: { title: "CSS", ext: "css", rows: 9 },
        compute(_, o) {
          const p = needColor(o.tint, "glass");
          const rgb = p.rgb.map(Math.round).join(", ");
          const bf = `blur(${o.blur}px) saturate(${o.sat}%)`;
          const lines = [`background: rgba(${rgb}, ${num(o.alpha / 100, 2)});`, `backdrop-filter: ${bf};`, `-webkit-backdrop-filter: ${bf};`, `border: 1px solid rgba(${rgb}, ${num(o.border / 100, 2)});`, `border-radius: ${o.radius}px;`];
          if (o.shadow) lines.push("box-shadow: 0 8px 32px rgba(31, 38, 135, 0.2);");
          return { text: `${lines.join("\n")}\n`, ext: "css", data: { lines }, note: "" };
        },
        view(res) { card.style.cssText = res.data.lines.join(" "); },
      });
    } else if (mode === "clamp") {
      const min = C.number("min", "Smallest size", 18, { min: 0, step: "any" });
      const max = C.number("max", "Largest size", 32, { min: 0, step: "any" });
      const unit = C.seg("unit", "Unit", [["px", "px"], ["rem", "rem"]], "px");
      const vmin = C.number("vmin", "From screen width (px)", 375, { min: 0, step: 1 });
      const vmax = C.number("vmax", "To screen width (px)", 1440, { min: 1, step: 1 });
      const root = C.number("root", "Root font size (px)", 16, { min: 1, step: 1 });
      const vw = C.range("vw", "Preview screen width", 800, { min: 280, max: 1920, step: 5, fmt: (v) => `${v}px` });
      ctx.options("Options", min.node, max.node, unit.node, vmin.node, vmax.node, root.node, note("The size grows in a straight line between the two widths and stays fixed outside them. The result is always written in rem, so it respects the reader's font size setting, plus a vw part."));
      const sample = el("div", { class: "tx-clampbox", "data-tx": "preview" }, el("span", { class: "tx-clampbox__t", text: "The quick brown fox" }), el("span", { class: "tx-note", "data-tx": "at" }));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "CLAMP", controls: { min, max, unit, vmin, vmax, root, vw }, preview: [sample, vw.node], inputs: [], out: { title: "CSS", ext: "css", rows: 3 },
        compute(_, o) {
          const r = clampCss({ min: o.min, max: o.max, unit: o.unit, vmin: o.vmin, vmax: o.vmax, root: o.root });
          const css = r.css;
          return { text: `font-size: ${css};\n`, ext: "css", data: { css, at: r.at, root: r.root }, note: css };
        },
        view(res) { const px = res.data.at(vw.get()); sample.querySelector(".tx-clampbox__t").style.fontSize = `${px}px`; sample.querySelector("[data-tx=at]").textContent = `At ${vw.get()}px wide: ${rnd(px, 2)}px (${rnd(px / res.data.root, 3)}rem)`; },
      });
    } else if (mode === "pxrem") {
      const value = C.number("value", "Value", 24, { step: "any" });
      const from = C.seg("from", "From", [["px", "px"], ["rem", "rem"], ["em", "em"], ["pt", "pt"]], "px");
      const root = C.number("root", "Root font size (px)", 16, { min: 1, step: 1 });
      ctx.options("Options", from.node, root.node, note("1 rem = the root font size (16 px by default). em is computed against the same size. 1 pt = 4/3 px."));
      const TOPX = { px: 1, rem: 1, em: 1, pt: 4 / 3 };
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "PXREM", controls: { value, from, root }, inTitle: "Convert", before: [value.node], inputs: [], out: { title: "Result", rows: 6 },
        compute(_, o) {
          if (!Number.isFinite(o.value)) fail("Type a number to convert.", "E-PXREM-INPUT");
          const rt = o.root > 0 ? o.root : 16;
          const px = o.from === "px" ? o.value : o.from === "pt" ? o.value * TOPX.pt : o.value * rt;
          const rows = [["px", rnd(px, 4)], ["rem", rnd(px / rt, 4)], ["em", rnd(px / rt, 4)], ["pt", rnd(px * 0.75, 4)]].map(([k, v]) => [k, `${v}${k}`]);
          const table = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 96].map((p) => [`${p}px`, `${rnd(p / rt, 4)}rem`, `${rnd(p * 0.75, 2)}pt`]);
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows, table }, note: `root ${rt}px` };
        },
        view(res, host) { host.append(kvView(ctx, res.data.rows), tableView(ctx, ["Pixels", "rem", "Points"], res.data.table, 1)); },
      });
    } else {
      // svg-optimize
      const prec = C.number("prec", "Decimal places for numbers", 2, { min: 0, max: 8, step: 1 });
      const meta = C.check("meta", "Remove comments, metadata and editor data", true);
      const title = C.check("title", "Remove <title> and <desc>", false);
      const ws = C.check("ws", "Remove extra whitespace", true);
      const ids = C.check("ids", "Remove unused id attributes", true);
      ctx.options("Options", prec.node, meta.node, title.node, ws.node, ids.node, note("Scripts, event handlers (onclick…), javascript: links and <foreignObject> are always removed. Nothing is fetched. The previews are drawn in an image, which cannot run scripts."));
      let urlA = null, urlB = null;
      const revoke = () => { if (urlA) URL.revokeObjectURL(urlA); if (urlB) URL.revokeObjectURL(urlB); urlA = urlB = null; };
      ctx.onCleanup(revoke);
      const NUM = /-?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi;
      const roundNums = (s, p) => s.replace(NUM, (n) => { const v = Number(n); if (!Number.isFinite(v)) return n; let r = String(rnd(v, p)); if (/e/i.test(r)) r = v.toFixed(p); return r.replace(/^(-?)0\./, "$1."); });
      const NUMATTR = /^(?:d|points|transform|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|stroke-width|offset|viewBox|stroke-dasharray|fx|fy|font-size)$/;
      function optimize(src, o) {
        const doc = new DOMParser().parseFromString(src, "image/svg+xml");
        const perr = doc.querySelector("parsererror");
        if (perr || !doc.documentElement || doc.documentElement.localName !== "svg") fail(`This is not valid SVG: ${perr ? (perr.textContent || "").split("\n").find((l) => l.trim() && !/error/i.test(l.slice(0, 5))) || "the XML could not be parsed" : "the root element must be <svg>"}.`.slice(0, 220), "E-SVG-PARSE");
        const root = doc.documentElement;
        let removedUnsafe = 0, nodes = 0;
        const walk = (node) => {
          for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === 8 && o.meta) { node.removeChild(child); continue; }
            if (child.nodeType === 3 && o.ws && !/\S/.test(child.nodeValue) && !["text", "tspan", "textPath"].includes(node.localName)) { node.removeChild(child); continue; }
            if (child.nodeType !== 1) continue;
            const ln = child.localName.toLowerCase();
            if (ln === "script" || ln === "foreignobject") { node.removeChild(child); removedUnsafe++; continue; }
            if (o.meta && (ln === "metadata" || /^(?:namedview|perspective)$/.test(ln) || /^(?:sodipodi|inkscape)/i.test(child.prefix || "") || /(?:sodipodi|inkscape|serif|sketch)/.test(child.namespaceURI || ""))) { node.removeChild(child); continue; }
            if (o.title && (ln === "title" || ln === "desc")) { node.removeChild(child); continue; }
            nodes++;
            for (const at of Array.from(child.attributes)) {
              const n = at.name, ln2 = at.localName;
              if (/^on/i.test(n) || (/^(?:href|xlink:href)$/i.test(n) && /^\s*javascript:/i.test(at.value))) { child.removeAttribute(n); removedUnsafe++; continue; }
              if (o.meta && (/^(?:sodipodi|inkscape|serif|sketch|xmlns:(?:sodipodi|inkscape|serif|sketch|dc|cc|rdf))/i.test(n) || /^(?:data-name|xml:space)$/i.test(n))) { child.removeAttribute(n); continue; }
              if (NUMATTR.test(ln2) && /\d/.test(at.value) && !(ln2 === "d" && /[aA]/.test(at.value))) { const v = roundNums(at.value, o.prec); if (v !== at.value) child.setAttribute(n, v); }
            }
            walk(child);
            if (child.localName === "g" && !child.attributes.length && !child.childNodes.length) node.removeChild(child);
          }
        };
        for (const at of Array.from(root.attributes)) { if (/^on/i.test(at.name)) { root.removeAttribute(at.name); removedUnsafe++; } else if (o.meta && /^xmlns:(?:sodipodi|inkscape|dc|cc|rdf|serif|sketch)/i.test(at.name)) root.removeAttribute(at.name); else if (NUMATTR.test(at.localName) && /\d/.test(at.value)) { const v = roundNums(at.value, o.prec); if (v !== at.value) root.setAttribute(at.name, v); } }
        walk(root);
        if (o.ids) {
          const all = Array.from(root.querySelectorAll("[id]"));
          const textAll = new XMLSerializer().serializeToString(root);
          for (const n of all) { const id = n.getAttribute("id"); const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); if (!new RegExp(`#${esc}(?![\\w-])|[\\s"'(]${esc}[\\s"')]`).test(textAll.replace(` id="${id}"`, ""))) n.removeAttribute("id"); }
        }
        let out = new XMLSerializer().serializeToString(root);
        if (o.ws) out = out.replace(/>\s+</g, "><").replace(/\s{2,}/g, " ").trim();
        if (!/\sxmlns=/.test(out.slice(0, 400))) out = out.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
        return { out, removedUnsafe, nodes };
      }
      liveTool(ctx, {
        code: "SVG", controls: { prec, meta, title, ws, ids }, inputs: [{ key: "a", label: "SVG code", rows: 11, placeholder: "Paste SVG markup or drop an .svg file.", sample: '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Created with an editor -->\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="48.000000" height="48.000000" viewBox="0 0 48.000000 48.000000">\n  <metadata>editor data</metadata>\n  <title>Dot</title>\n  <g id="layer1" inkscape:label="Layer 1">\n    <circle id="dot" cx="24.0000001" cy="24.123456" r="20.000" fill="#1a73e8"/>\n    <path d="M 14.000000 24.500000 L 22.000000 32.250000 L 34.0000 16.000" fill="none" stroke="#fff" stroke-width="4.000"/>\n  </g>\n</svg>', accept: ".svg,image/svg+xml,.txt" }],
        out: { title: "Optimised SVG", ext: "svg", rows: 9 },
        compute(vals, o) {
          const r = optimize(vals.a, { ...o, prec: clamp(Math.floor(o.prec) || 0, 0, 8) });
          const before = utf8Len(vals.a), after = utf8Len(r.out);
          return { text: r.out, ext: "svg", data: { before, after, srcText: vals.a }, warn: r.removedUnsafe ? `Removed ${plural(r.removedUnsafe, "unsafe item")} (script, event handler or javascript: link).` : "", note: `${kb(before)} → ${kb(after)} (${pct(before, after)})` };
        },
        view(res, host) {
          revoke();
          if (res.text.length > 3000000) { host.append(note("The image is too large to preview here, but the optimised code is ready to copy or download.")); return; }
          urlA = URL.createObjectURL(new Blob([res.data.srcText], { type: "image/svg+xml" }));
          urlB = URL.createObjectURL(new Blob([res.text], { type: "image/svg+xml" }));
          const cell = (t, u, k) => el("figure", { class: "tx-fig" }, el("div", { class: "sx-preview__box" }, el("img", { src: u, alt: `${t} SVG`, style: { maxWidth: "100%", maxHeight: "220px" }, "data-tx": k })), el("figcaption", { class: "tx-note", text: t }));
          host.append(el("div", { class: "tx-two" }, cell(`Original · ${ctx.fmtBytes(res.data.before)}`, urlA, "svg-before"), cell(`Optimised · ${ctx.fmtBytes(res.data.after)}`, urlB, "svg-after")));
        },
      });
    }
  };


  /* ================================================ 4f. CALCULATORS */
  const UNITS = {
    Length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, "µm": 1e-6, nm: 1e-9, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254, nmi: 1852 },
    Weight: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125, st: 6.35029318 },
    Temperature: { "°C": "C", "°F": "F", K: "K" },
    Speed: { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704, kn: 1852 / 3600, "ft/s": 0.3048 },
    Area: { "m²": 1, "km²": 1e6, "cm²": 1e-4, ha: 1e4, acre: 4046.8564224, "ft²": 0.09290304, "in²": 0.00064516, "mi²": 2589988.110336 },
    Volume: { L: 1, mL: 0.001, "m³": 1000, "US gal": 3.785411784, "UK gal": 4.54609, "US cup": 0.2365882365, "US fl oz": 0.0295735295625, tbsp: 0.01478676478125, tsp: 0.00492892159375 },
    Time: { s: 1, ms: 0.001, min: 60, h: 3600, day: 86400, week: 604800, month: 2629746, year: 31556952 },
    Pressure: { Pa: 1, kPa: 1000, bar: 100000, atm: 101325, psi: 6894.757293168, mmHg: 133.322387415, inHg: 3386.389 },
    Energy: { J: 1, kJ: 1000, cal: 4.184, kcal: 4184, Wh: 3600, kWh: 3600000, BTU: 1055.05585262, eV: 1.602176634e-19 },
    Angle: { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 },
  };
  const UNIT_DEFAULT = { Length: ["mi", "km"], Weight: ["lb", "kg"], Temperature: ["°F", "°C"], Speed: ["mph", "km/h"], Area: ["acre", "ha"], Volume: ["US gal", "L"], Time: ["h", "min"], Pressure: ["psi", "kPa"], Energy: ["kcal", "kJ"], Angle: ["deg", "rad"] };
  function convertUnit(cat, v, from, to) {
    const t = UNITS[cat];
    if (!t || t[from] === undefined || t[to] === undefined) fail("Pick two units from the same category.", "E-UNITS-INPUT");
    if (cat !== "Temperature") return (v * t[from]) / t[to];
    const k = from === "°C" ? v + 273.15 : from === "°F" ? (v - 32) * (5 / 9) + 273.15 : v;
    return to === "°C" ? k - 273.15 : to === "°F" ? (k - 273.15) * 1.8 + 32 : k;
  }
  const fmtNum = (n, d = 6) => (Number.isFinite(n) ? (Math.abs(n) >= 1e15 || (Math.abs(n) < 10 ** -d && n !== 0) ? n.toExponential(4) : Number(n.toFixed(d)).toLocaleString("en-US", { maximumFractionDigits: d })) : "—");
  const money = (n, sym = "") => `${n < 0 ? "−" : ""}${sym}${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) { [a, b] = [b, a % b]; } return a; };
  const pad2 = (n) => String(n).padStart(2, "0");
  // "1.5 GiB", "250 MB", "100 Mbit", "4096". Capital B = byte, small b after a capital prefix (Mb) = bit; all-lowercase text means bytes.
  function parseSize(text) {
    const m = /^\s*([+-]?(?:\d[\d,_ ]*\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(text);
    if (!m) fail("Type a size such as 1.5 GiB, 250 MB, 4096 bytes or 100 Mbit.", "E-BYTES-INPUT");
    const v = Number(m[1].replace(/[,_ ]/g, ""));
    const u = m[2];
    const um = /^([kmgtp]?)(i?)(bits?|bytes?|b)?$/i.exec(u);
    if (!Number.isFinite(v) || !um || (um[2] && !um[1])) fail(`"${u}" is not a size unit I know. Use B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB or bit.`, "E-BYTES-UNIT");
    const word = um[3] || "B";
    const isBit = /^bits?$/i.test(word) || (word === "b" && (um[1] === "" || um[1] !== um[1].toLowerCase()));
    const power = um[1] ? "kmgtp".indexOf(um[1].toLowerCase()) + 1 : 0;
    return (v * (um[2] ? 1024 : 1000) ** power) / (isBit ? 8 : 1);
  }
  const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const parseDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ""); if (!m) return null; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return d.getUTCDate() === +m[3] ? d : null; };
  function dateDiff(a, b, includeEnd) {
    let d1 = a, d2 = b, swapped = false;
    if (d2 < d1) { [d1, d2] = [d2, d1]; swapped = true; }
    // Whole months first (a month that does not exist, such as Feb 31, ends on the last day of that month), then the days left over.
    const addMonths = (d, n) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d.getUTCDate(), daysIn(t.getUTCFullYear(), t.getUTCMonth())))); };
    let months = (d2.getUTCFullYear() - d1.getUTCFullYear()) * 12 + d2.getUTCMonth() - d1.getUTCMonth();
    if (addMonths(d1, months) > d2) months--;
    const d = Math.round((d2 - addMonths(d1, months)) / 86400000);
    const y = Math.floor(months / 12), m = months % 12;
    const days = Math.round((d2 - d1) / 86400000) + (includeEnd ? 1 : 0);
    // Business days (Mon to Fri) in [d1, d2) plus the end day when asked.
    const total = Math.round((d2 - d1) / 86400000) + (includeEnd ? 1 : 0);
    let biz = Math.floor(total / 7) * 5;
    for (let i = 0, dow = d1.getUTCDay(); i < total % 7; i++, dow = (dow + 1) % 7) if (dow !== 0 && dow !== 6) biz++;
    return { y, m, d, days, biz, swapped };
  }
  function isoWeek(d) {
    const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dn = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - dn);
    const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return [t.getUTCFullYear(), Math.ceil(((t - y0) / 86400000 + 1) / 7)];
  }
  function amortize(P, rate, years, extra) {
    const n = Math.round(years * 12), r = rate / 1200;
    const pay = r === 0 ? P / n : (P * r) / (1 - (1 + r) ** -n);
    const rows = [];
    let bal = P, tInt = 0, i = 0;
    while (bal > 0.005 && i < n + 1) {
      i++;
      const interest = bal * r;
      let princ = Math.min(bal, pay - interest + extra);
      if (princ < 0) princ = 0;
      bal -= princ; tInt += interest;
      rows.push({ i, pay: princ + interest, princ, interest, bal: Math.max(0, bal) });
      if (i > 12 * 100) break;
    }
    return { pay, rows, tInt, n };
  }

  E.calc = function runCalc(mount, ctx) {
    injectStyles();
    const mode = ctx.tool.kind.split(":")[1] || "units";
    const { el } = ctx;
    const C = controls(ctx);
    const note = (t) => el("p", { class: "tx-note", text: t });
    const relabel = (ctl, text) => { const s = ctl.node.querySelector("span"); if (s) s.textContent = text; ctl.input.setAttribute("aria-label", text); };
    // A select whose options change at run time (units depend on the category).
    const dynSelect = (label) => {
      const s = el("select", { "aria-label": label });
      const subs = [];
      const c = { node: el("label", { class: "sx-field" }, el("span", { text: label }), s), input: s, get: () => s.value, set: (v) => { s.value = v; }, listen: (f) => subs.push(f), fire: () => subs.forEach((f) => f()) };
      s.addEventListener("input", () => c.fire());
      c.fill = (list, val) => { s.textContent = ""; for (const x of list) s.append(el("option", { value: x, text: x })); if (val !== undefined) s.value = val; };
      return c;
    };

    if (mode === "units") {
      const cat = C.select("cat", "Category", Object.keys(UNITS).map((k) => [k, k]), "Length");
      const value = C.number("value", "Value", 1, { step: "any" });
      const from = dynSelect("From"), to = dynSelect("To");
      const dp = C.number("dp", "Decimal places", 6, { min: 0, max: 12, step: 1 });
      const fill = (keepPair) => {
        const k = cat.get(), names = Object.keys(UNITS[k]);
        const d = UNIT_DEFAULT[k];
        from.fill(names, keepPair && names.includes(from.get()) ? from.get() : d[0]);
        to.fill(names, keepPair && names.includes(to.get()) ? to.get() : d[1]);
      };
      fill(false);
      const swap = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Swap units", onClick: () => { const a = from.get(); from.set(to.get()); to.set(a); from.fire(); } });
      cat.listen(() => { fill(false); });
      ctx.options("Options", dp.node, note("Temperatures use the exact formulas (°F = °C × 1.8 + 32). Month and year are averages (30.44 and 365.24 days). Results are rounded for display only."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "UNITS", controls: { cat, value, from, to, dp }, inTitle: "Convert",
        before: [el("div", { class: "tx-grid" }, cat.node, value.node, from.node, to.node), el("div", { class: "tx-bar" }, swap)], inputs: [], out: { title: "Result", rows: 6 },
        compute(_, o) {
          if (!Number.isFinite(o.value)) fail("Type a number to convert.", "E-UNITS-INPUT");
          const d = clamp(Math.floor(o.dp) || 0, 0, 12);
          const r = convertUnit(o.cat, o.value, o.from, o.to);
          const line = `${fmtNum(o.value, d)} ${o.from} = ${fmtNum(r, d)} ${o.to}`;
          const rows = Object.keys(UNITS[o.cat]).filter((u) => u !== o.from).map((u) => [u, fmtNum(convertUnit(o.cat, o.value, o.from, u), d)]);
          return { text: `${line}\n${rows.map(([u, v]) => `${v} ${u}`).join("\n")}`, data: { line, rows, raw: r }, note: "" };
        },
        view(res, host) {
          host.append(el("div", { class: "tx-ratio", "data-tx": "result", text: res.data.line }), tableView(ctx, ["Unit", `Same value in each unit`], res.data.rows.map(([u, v]) => [u, v]), 1));
        },
      });
    } else if (mode === "bytes") {
      ctx.options("Options", note("KB, MB, GB use 1000 (SI, as disks and networks count). KiB, MiB, GiB use 1024 (as memory and many operating systems count). 8 bits = 1 byte."));
      const human = (b, base, units) => { let i = 0, v = b; while (Math.abs(v) >= base && i < units.length - 1) { v /= base; i++; } return `${fmtNum(v, i ? 2 : 0)} ${units[i]}`; };
      liveTool(ctx, {
        code: "BYTES", noChain: true, noText: false,
        inputs: [{ key: "a", label: "Size", rows: 2, placeholder: "1.5 GiB, 250 MB, 4096 bytes, 100 Mbit", sample: "1.5 GiB", accept: ".txt" }], out: { title: "In every unit", rows: 8 },
        compute(vals) {
          const lines = vals.a.split("\n").filter((l) => l.trim());
          const b = parseSize(lines[0]);
          const rows = [["Bytes", fmtNum(b, 2)], ["Bits", fmtNum(b * 8, 0)], ["Readable (1000)", human(b, 1000, ["B", "KB", "MB", "GB", "TB", "PB"])], ["Readable (1024)", human(b, 1024, ["B", "KiB", "MiB", "GiB", "TiB", "PiB"])],
            ["Kilobytes (KB)", fmtNum(b / 1e3, 4)], ["Megabytes (MB)", fmtNum(b / 1e6, 4)], ["Gigabytes (GB)", fmtNum(b / 1e9, 6)], ["Terabytes (TB)", fmtNum(b / 1e12, 8)],
            ["Kibibytes (KiB)", fmtNum(b / 1024, 4)], ["Mebibytes (MiB)", fmtNum(b / 1024 ** 2, 4)], ["Gibibytes (GiB)", fmtNum(b / 1024 ** 3, 6)], ["Tebibytes (TiB)", fmtNum(b / 1024 ** 4, 8)],
            ["Megabits per second at 1 s", `${fmtNum((b * 8) / 1e6, 4)} Mbit/s`]];
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows, bytes: b }, note: human(b, 1000, ["B", "KB", "MB", "GB", "TB", "PB"]) };
        },
        view(res, host) { host.append(kvView(ctx, res.data.rows)); },
      });
    } else if (mode === "timestamp") {
      let zones = ["UTC"];
      try { zones = ["UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")]; } catch { zones = ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Dhaka", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"]; }
      const tz = C.select("tz", "Show time in", [["local", "My time zone"], ...zones.map((z) => [z, z])], "local");
      ctx.options("Options", tz.node, note("Numbers are read as seconds, milliseconds, microseconds or nanoseconds from their size. Dates such as 2026-12-17T10:30:00Z are read exactly; without a zone they count as your local time. Type now for the current moment."));
      const rel = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
      const relative = (ms) => {
        const s = Math.round((ms - Date.now()) / 1000), a = Math.abs(s);
        const [v, u] = a < 60 ? [s, "second"] : a < 3600 ? [Math.round(s / 60), "minute"] : a < 86400 ? [Math.round(s / 3600), "hour"] : a < 2592000 ? [Math.round(s / 86400), "day"] : a < 31536000 ? [Math.round(s / 2592000), "month"] : [Math.round(s / 31536000), "year"];
        return rel.format(v, u);
      };
      const nowBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Use the current time", onClick: () => { lt.byKey.a.set(String(Math.floor(Date.now() / 1000))); } });
      let lt;
      lt = liveTool(ctx, {
        code: "TIMESTAMP", noChain: true, controls: { tz }, after: [el("div", { class: "tx-bar" }, nowBtn)],
        inputs: [{ key: "a", label: "Timestamp or date", rows: 2, placeholder: "1700000000, 1700000000000, 2026-12-17T10:30:00Z or now", sample: "1700000000", accept: ".txt" }], out: { title: "All formats", rows: 10 },
        compute(vals, o) {
          const t = vals.a.trim().split("\n")[0].trim();
          let ms, unit = "";
          if (/^now$/i.test(t)) { ms = Date.now(); unit = "now"; }
          else if (/^[+-]?\d+(?:\.\d+)?$/.test(t)) {
            const n = Number(t), a = Math.abs(n);
            if (a < 1e11) { ms = n * 1000; unit = "seconds"; } else if (a < 1e14) { ms = n; unit = "milliseconds"; } else if (a < 1e17) { ms = n / 1000; unit = "microseconds"; } else { ms = n / 1e6; unit = "nanoseconds"; }
          } else { ms = Date.parse(t); unit = "date text"; }
          if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) fail("I could not read that as a timestamp or date. Try 1700000000 or 2026-12-17T10:30:00Z.", "E-TIMESTAMP-PARSE");
          const d = new Date(ms);
          const zone = o.tz === "local" ? undefined : o.tz;
          const inZone = (z) => {
            const f = new Intl.DateTimeFormat("en-CA", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short" });
            const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
            return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
          };
          const [wy, wk] = isoWeek(d);
          const y0 = Date.UTC(d.getUTCFullYear(), 0, 0);
          const rows = [["Unix seconds", String(Math.floor(ms / 1000))], ["Unix milliseconds", String(Math.round(ms))], ["ISO 8601 (UTC)", d.toISOString()], [zone ? zone : "Local time", inZone(zone)], ["RFC 2822 (UTC)", d.toUTCString()], ["Relative", relative(ms)], ["Weekday (UTC)", ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getUTCDay()]], ["Day of year (UTC)", String(Math.floor((ms - y0) / 86400000))], ["ISO week (UTC)", `${wy}-W${pad2(wk)}`]];
          if (zone && zone !== "UTC") rows.splice(4, 0, ["Local time", inZone(undefined)]);
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows }, note: `read as ${unit}` };
        },
        view(res, host) { host.append(kvView(ctx, res.data.rows)); },
      });
    } else if (mode === "datediff") {
      const today = new Date();
      const iso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const a = C.text("from", "From", "2026-01-01", { type: "date", remember: false });
      const b = C.text("to", "To", iso(today), { type: "date", remember: false });
      const inc = C.check("inc", "Count the end day too", false);
      const add = C.number("add", "Add days to the first date (optional)", "", { min: -1000000, max: 1000000, step: 1, remember: false });
      ctx.options("Options", inc.node, add.node, note("Use a minus sign to go back in time."), note("Years, months and days are counted calendar-wise (Jan 31 → Mar 1 is 1 month and 1 day here). Business days are Monday to Friday; public holidays are not known. The order of the two dates does not matter."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "DATEDIFF", controls: { from: a, to: b, inc, add }, inTitle: "Dates", before: [el("div", { class: "tx-grid" }, a.node, b.node)], inputs: [], out: { title: "Difference", rows: 7 },
        compute(_, o) {
          const d1 = parseDay(o.from), d2 = parseDay(o.to);
          if (!d1 || !d2) fail("Pick two valid dates.", "E-DATEDIFF-INPUT");
          const r = dateDiff(d1, d2, o.inc);
          const part = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
          const human = [r.y && part(r.y, "year"), r.m && part(r.m, "month"), (r.d || (!r.y && !r.m)) && part(r.d, "day")].filter(Boolean).join(", ");
          const rows = [["Difference", human], ["Total days", r.days.toLocaleString("en-US")], ["Weeks", `${Math.floor(r.days / 7).toLocaleString("en-US")} weeks and ${r.days % 7} days`], ["Business days (Mon–Fri)", r.biz.toLocaleString("en-US")], ["Hours", (r.days * 24).toLocaleString("en-US")], ["Minutes", (r.days * 1440).toLocaleString("en-US")]];
          if (Number.isFinite(o.add)) {
            const n = Math.trunc(o.add), t = new Date(d1.getTime() + n * 864e5);
            if (Math.abs(n) > 1e6 || !(t.getUTCFullYear() >= 1 && t.getUTCFullYear() <= 9999)) fail("That is too many days: the date would be outside the years 1 to 9999.", "E-DATEDIFF-RANGE");
            rows.unshift([`${n < 0 ? "−" : "+"}${part(Math.abs(n), "day")}`, new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(t)]);
          }
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows, r }, note: r.swapped ? "dates swapped" : "" };
        },
        view(res, host) { host.append(kvView(ctx, res.data.rows)); },
      });
    } else if (mode === "aspect") {
      const w = C.number("w", "Width", 1920, { min: 1, step: 1 });
      const h = C.number("h", "Height", 1080, { min: 1, step: 1 });
      const tw = C.number("tw", "New width (optional)", "", { min: 1, step: 1 });
      const th = C.number("th", "New height (optional)", "", { min: 1, step: 1 });
      ctx.options("Options", tw.node, th.node, note("Enter a new width or a new height and the other side follows, keeping the ratio. If both are filled the width wins."));
      const CHIPS = [[16, 9], [4, 3], [3, 2], [1, 1], [21, 9], [9, 16], [4, 5], [2, 1]];
      const chips = el("div", { class: "tx-chips", role: "group", "aria-label": "Common ratios" }, ...CHIPS.map(([a, b]) => el("button", { type: "button", class: "tx-chip", "data-ratio": `${a}:${b}`, text: `${a}:${b}`, onClick: () => { const cw = w.get() > 0 ? w.get() : 1920; w.set(cw); h.set(Math.round((cw * b) / a)); w.fire(); } })));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "ASPECT", controls: { w, h, tw, th }, inTitle: "Size", before: [el("div", { class: "tx-grid" }, w.node, h.node), chips], inputs: [], out: { title: "Ratio", rows: 6 },
        compute(_, o) {
          const W = Math.round(o.w), H = Math.round(o.h);
          if (!(W >= 1 && H >= 1) || W > 1e9 || H > 1e9) fail("Width and height must be whole numbers of at least 1.", "E-ASPECT-INPUT");
          const g = gcd(W, H), ra = W / g, rb = H / g;
          const common = CHIPS.find(([a, b]) => Math.abs(a / b - W / H) < 0.004);
          const rows = [["Ratio", `${ra}:${rb}`], ["Decimal", fmtNum(W / H, 4)], ["Orientation", W === H ? "Square" : W > H ? "Landscape" : "Portrait"], ["Megapixels", fmtNum((W * H) / 1e6, 3)]];
          if (common && !(common[0] === ra && common[1] === rb)) rows.splice(1, 0, ["Closest common ratio", `${common[0]}:${common[1]}`]);
          if (Number.isFinite(o.tw) && o.tw > 0) rows.push(["Height for that width", String(Math.round((o.tw * H) / W))]);
          else if (Number.isFinite(o.th) && o.th > 0) rows.push(["Width for that height", String(Math.round((o.th * W) / H))]);
          return { text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"), data: { rows }, note: `${ra}:${rb}` };
        },
        view(res, host) { host.append(kvView(ctx, res.data.rows)); },
      });
    } else if (mode === "percent") {
      const kind = C.select("kind", "Question", [["of", "What is X% of Y?"], ["is", "X is what percent of Y?"], ["change", "Percent change from X to Y"], ["inc", "Increase X by Y%"], ["dec", "Decrease X by Y%"], ["rev", "X is Y% of what number?"]], "of");
      const x = C.number("x", "X", 15, { step: "any" });
      const y = C.number("y", "Y", 200, { step: "any" });
      const LABELS = { of: ["Percent (X)", "Number (Y)"], is: ["Part (X)", "Whole (Y)"], change: ["From (X)", "To (Y)"], inc: ["Number (X)", "Percent (Y)"], dec: ["Number (X)", "Percent (Y)"], rev: ["Part (X)", "Percent (Y)"] };
      const relabelAll = () => { relabel(x, LABELS[kind.get()][0]); relabel(y, LABELS[kind.get()][1]); };
      kind.listen(relabelAll);
      relabelAll();
      ctx.options("Options", note("Type any two numbers. Negative numbers and decimals work. The formula is shown with the result."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "PERCENT", controls: { kind, x, y }, inTitle: "Question", before: [kind.node, el("div", { class: "tx-grid" }, x.node, y.node)], inputs: [], out: { title: "Answer", rows: 4 },
        compute(_, o) {
          const X = o.x, Y = o.y;
          if (!Number.isFinite(X) || !Number.isFinite(Y)) fail("Type a number in both boxes.", "E-PERCENT-INPUT");
          let v, f, unit = "";
          if (o.kind === "of") { v = (X * Y) / 100; f = `${X}% × ${Y} ÷ 100`; }
          else if (o.kind === "is") { if (Y === 0) fail("Y cannot be 0 here: nothing is a percent of zero.", "E-PERCENT-ZERO"); v = (X / Y) * 100; f = `${X} ÷ ${Y} × 100`; unit = "%"; }
          else if (o.kind === "change") { if (X === 0) fail("The starting value cannot be 0: a change from zero has no percent.", "E-PERCENT-ZERO"); v = ((Y - X) / Math.abs(X)) * 100; f = `(${Y} − ${X}) ÷ |${X}| × 100`; unit = "%"; }
          else if (o.kind === "inc") { v = X * (1 + Y / 100); f = `${X} × (1 + ${Y}/100)`; }
          else if (o.kind === "dec") { v = X * (1 - Y / 100); f = `${X} × (1 − ${Y}/100)`; }
          else { if (Y === 0) fail("The percent cannot be 0.", "E-PERCENT-ZERO"); v = (X * 100) / Y; f = `${X} ÷ (${Y}/100)`; }
          const s = `${fmtNum(v, 6)}${unit}`;
          return { text: `${s}\n${f} = ${s}`, data: { s, f }, note: "" };
        },
        view(res, host) { host.append(el("div", { class: "tx-ratio", "data-tx": "answer", text: res.data.s }), note(`${res.data.f} = ${res.data.s}`)); },
      });
    } else if (mode === "loan") {
      const kind = C.seg("kind", "Calculate", [["loan", "Loan payment"], ["save", "Savings growth"]], "loan");
      const amount = C.number("amount", "Loan amount", 250000, { min: 0, step: "any" });
      const rate = C.number("rate", "Annual interest rate (%)", 6.5, { min: 0, max: 100, step: "any" });
      const years = C.number("years", "Years", 30, { min: 0.0833, max: 100, step: "any" });
      const extra = C.number("extra", "Extra payment per month", 0, { min: 0, step: "any" });
      const sym = C.text("sym", "Currency symbol", "$", { placeholder: "$" });
      const sync = () => { const sv = kind.get() === "save"; relabel(amount, sv ? "Starting balance" : "Loan amount"); relabel(extra, sv ? "Monthly deposit" : "Extra payment per month"); };
      kind.listen(sync);
      sync();
      ctx.options("Options", kind.node, extra.node, sym.node, note("Payments are monthly, interest compounds monthly, fixed rate. This is an estimate for planning, not a quote: fees, taxes and insurance are not included."));
      liveTool(ctx, {
        runEmpty: true, noChain: true, code: "LOAN", controls: { kind, amount, rate, years, extra, sym }, inTitle: "Details", before: [el("div", { class: "tx-grid" }, amount.node, rate.node, years.node)], inputs: [], out: { title: "Schedule (CSV)", ext: "csv", rows: 8 },
        compute(_, o) {
          const P = o.amount, rt = o.rate, yr = o.years, ex = Number.isFinite(o.extra) ? o.extra : 0;
          if (![P, rt, yr].every(Number.isFinite) || P < 0 || rt < 0 || yr <= 0 || yr > 100) fail("Enter an amount, a rate of 0 or more, and 1 to 100 years.", "E-LOAN-INPUT");
          const s = o.sym || "";
          if (o.kind === "save") {
            const r = rt / 1200, n = Math.round(yr * 12);
            let bal = P, dep = 0, int = 0;
            const rows = [], csv = ["month,deposit,interest,balance"];
            const yearly = [];
            let yd = 0, yi = 0;
            for (let i = 1; i <= n; i++) {
              const interest = bal * r; bal += interest + ex; dep += ex; int += interest; yd += ex; yi += interest;
              csv.push(`${i},${ex.toFixed(2)},${interest.toFixed(2)},${bal.toFixed(2)}`);
              if (i % 12 === 0 || i === n) { yearly.push([Math.ceil(i / 12), money(yd, s), money(yi, s), money(bal, s)]); yd = 0; yi = 0; }
            }
            rows.push(["Final balance", money(bal, s)], ["Total deposited", money(P + dep, s)], ["Interest earned", money(int, s)]);
            return { text: csv.join("\n"), ext: "csv", data: { rows, head: ["Year", "Deposits", "Interest", "Balance"], table: yearly, big: money(bal, s) }, note: `${n} months` };
          }
          const a = amortize(P, rt, yr, ex);
          const base = ex > 0 ? amortize(P, rt, yr, 0) : a;
          const csv = ["month,payment,principal,interest,balance", ...a.rows.map((r) => `${r.i},${r.pay.toFixed(2)},${r.princ.toFixed(2)},${r.interest.toFixed(2)},${r.bal.toFixed(2)}`)];
          const yearly = [];
          for (let i = 0; i < a.rows.length; i += 12) { const ch = a.rows.slice(i, i + 12); yearly.push([i / 12 + 1, money(ch.reduce((x, r) => x + r.princ, 0), s), money(ch.reduce((x, r) => x + r.interest, 0), s), money(ch[ch.length - 1].bal, s)]); }
          const rows = [["Monthly payment", money(a.pay, s)], ["Total interest", money(a.tInt, s)], ["Total paid", money(P + a.tInt, s)], ["Months to pay off", `${a.rows.length} (${(a.rows.length / 12).toFixed(1)} years)`]];
          if (ex > 0) rows.push(["Interest saved by paying extra", money(base.tInt - a.tInt, s)], ["Months saved", String(base.rows.length - a.rows.length)]);
          return { text: csv.join("\n"), ext: "csv", data: { rows, head: ["Year", "Principal paid", "Interest paid", "Balance at year end"], table: yearly, big: money(a.pay, s) }, note: `${a.rows.length} payments` };
        },
        view(res, host) {
          host.append(el("div", { class: "tx-ratio", "data-tx": "big", text: res.data.big }), kvView(ctx, res.data.rows), tableView(ctx, res.data.head, res.data.table, 1));
        },
      });
    } else if (mode === "timer") {
      const kind = C.seg("kind", "Mode", [["sw", "Stopwatch"], ["cd", "Countdown"], ["pomo", "Pomodoro"]], "sw");
      const cdMin = C.number("cdMin", "Countdown minutes", 5, { min: 0, max: 999, step: 1 });
      const cdSec = C.number("cdSec", "Countdown seconds", 0, { min: 0, max: 59, step: 1 });
      const focus = C.number("focus", "Focus minutes", 25, { min: 1, max: 180, step: 1 });
      const rest = C.number("rest", "Break minutes", 5, { min: 1, max: 60, step: 1 });
      ctx.options("Options", kind.node, cdMin.node, cdSec.node, focus.node, rest.node, note("The time is taken from the system clock, so it stays right even if the tab is in the background. Keep this tab open for the end sound."));
      const disp = el("div", { class: "tx-clock", role: "timer", "aria-live": "off", "data-tx": "clock", text: "00:00.0" });
      const phaseEl = el("p", { class: "tx-note", "data-tx": "phase", style: { textAlign: "center" } });
      const lapList = el("ol", { class: "tx-laps", "data-tx": "laps" });
      let running = false, acc = 0, startedAt = 0, timerId = 0, phase = "focus", laps = [];
      const total = () => (kind.get() === "cd" ? Math.max(1000, ((Math.floor(cdMin.get()) || 0) * 60 + (Math.floor(cdSec.get()) || 0)) * 1000) : kind.get() === "pomo" ? Math.max(1, Math.floor(phase === "focus" ? focus.get() : rest.get()) || 1) * 60000 : 0);
      const elapsed = () => acc + (running ? performance.now() - startedAt : 0);
      const fmt = (ms, tenth) => { const t = Math.max(0, ms), s = Math.floor(t / 1000), h = Math.floor(s / 3600); return `${h ? `${h}:` : ""}${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}${tenth ? `.${Math.floor((t % 1000) / 100)}` : ""}`; };
      let act;
      const paint = () => {
        const k = kind.get();
        if (k === "sw") disp.textContent = fmt(elapsed(), true);
        else disp.textContent = fmt(Math.ceil((total() - elapsed()) / 1000) * 1000 + (running ? 0 : 0), false);
        lapBtn.disabled = !(running && k === "sw");
        phaseEl.textContent = k === "pomo" ? `${phase === "focus" ? "Focus" : "Break"} · ${Math.round(total() / 60000)} minutes` : k === "cd" ? "Countdown" : "";
      };
      const finish = () => {
        ctx.sound("success");
        if (kind.get() === "pomo") {
          phase = phase === "focus" ? "rest" : "focus"; acc = 0; startedAt = performance.now();
          ctx.toast(phase === "focus" ? "Break is over. Back to focus." : "Focus session done. Take a break.", "ok");
          return;
        }
        halt(); acc = 0; ctx.toast("Time is up.", "ok"); disp.textContent = "00:00"; act.setLabel("Start");
      };
      const tick = () => { if (kind.get() !== "sw" && elapsed() >= total()) { finish(); if (!running) return; } paint(); };
      const halt = () => { if (running) { acc += performance.now() - startedAt; running = false; } clearInterval(timerId); timerId = 0; };
      act = ctx.action({
        label: "Start",
        run() {
          if (running) { halt(); act.setLabel("Resume"); paint(); return; }
          if (kind.get() !== "sw" && acc >= total()) acc = 0;
          running = true; startedAt = performance.now();
          clearInterval(timerId); timerId = setInterval(tick, 100);
          act.setLabel("Pause"); paint();
        },
      });
      const reset = () => { halt(); acc = 0; phase = "focus"; laps = []; lapList.textContent = ""; lapBtn.disabled = true; act.setLabel("Start"); paint(); };
      const lapBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Lap", disabled: true, onClick: () => { const t = elapsed(); laps.push(t); lapList.prepend(el("li", { text: `Lap ${laps.length}: ${fmt(t, true)}${laps.length > 1 ? `  (+${fmt(t - laps[laps.length - 2], true)})` : ""}` })); } });
      const resetBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reset", onClick: reset });
      const modeChange = () => { reset(); lapBtn.hidden = kind.get() !== "sw"; };
      kind.listen(modeChange);
      for (const c of [cdMin, cdSec, focus, rest]) c.listen(() => { if (!running) paint(); });
      ctx.onCleanup(() => { clearInterval(timerId); });
      ctx.output("Timer", disp, phaseEl, el("div", { class: "tx-bar", style: { justifyContent: "center" } }, lapBtn, resetBtn));
      ctx.output("Laps", lapList);
      lapBtn.hidden = kind.get() !== "sw";
      paint();
    } else {
      // random picker
      const kind = C.seg("kind", "Mode", [["pick", "Pick from a list"], ["dice", "Roll dice"], ["coin", "Flip a coin"]], "pick");
      const count = C.number("count", "How many to pick / dice to roll", 1, { min: 1, max: 100, step: 1 });
      const sides = C.number("sides", "Sides per die", 6, { min: 2, max: 1000, step: 1 });
      const unique = C.check("unique", "Never pick the same entry twice", true);
      ctx.options("Options", kind.node, count.node, sides.node, unique.node, note("Uses your device's secure random generator, with no bias. Nothing is stored except the list in this tab."));
      const editor = makeEditor(ctx, { key: "a", label: "Choices", rows: 8, placeholder: "One choice per line.", sample: "Ada\nGrace\nLinus\nMargaret\nAlan", accept: ".txt,.csv" });
      const big = el("div", { class: "tx-ratio", "data-tx": "pick", "aria-live": "polite", text: "—" });
      const hist = el("ol", { class: "tx-laps", "data-tx": "history" });
      let history = [], lastText = "";
      const copyBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy result", disabled: true, onClick: () => ctx.copy(lastText, "result") });
      const visible = () => { editor.node.hidden = kind.get() !== "pick"; unique.node.hidden = kind.get() !== "pick"; sides.node.hidden = kind.get() !== "dice"; count.node.hidden = kind.get() === "coin"; relabel(count, kind.get() === "dice" ? "Number of dice" : "How many to pick"); act.setLabel(kind.get() === "pick" ? "Pick" : kind.get() === "dice" ? "Roll" : "Flip"); };
      const act = ctx.action({
        label: "Pick",
        run() {
          const k = kind.get();
          let text;
          if (k === "coin") text = randInt(2) ? "Heads" : "Tails";
          else if (k === "dice") {
            const n = clamp(Math.floor(count.get()) || 1, 1, 100), sd = clamp(Math.floor(sides.get()) || 6, 2, 1000);
            const rolls = Array.from({ length: n }, () => 1 + randInt(sd));
            text = n === 1 ? String(rolls[0]) : `${rolls.join(" + ")} = ${rolls.reduce((a, b) => a + b, 0)}`;
          } else {
            const items = editor.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            if (!items.length) { ctx.status("err", "Add at least one choice, one per line.", { code: "E-RANDOM-EMPTY" }); return; }
            const n = clamp(Math.floor(count.get()) || 1, 1, 100);
            const pool = items.slice(), out = [];
            for (let i = 0; i < n; i++) {
              if (!pool.length) break;
              const j = randInt(pool.length);
              out.push(pool[j]);
              if (unique.get()) pool.splice(j, 1);
            }
            text = out.join(", ");
          }
          ctx.status(null);
          lastText = text; big.textContent = text; copyBtn.disabled = false;
          history.unshift(text); history = history.slice(0, 10);
          hist.textContent = "";
          for (const h of history) hist.append(el("li", { text: h }));
        },
      });
      kind.listen(visible);
      ctx.input("Choices", editor.node);
      ctx.output("Result", big, el("div", { class: "tx-bar" }, copyBtn), hist);
      visible();
      ctx.acceptFiles((fs) => { if (fs[0]) editor.loadFile(fs[0]); });
      if (ctx.files && ctx.files.length) editor.loadFile(ctx.files[0]);
    }
  };


})();
