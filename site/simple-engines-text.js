/* Oxibench Simple mode · Data, Crypto/Privacy, Text, Developer, Design & Calculator engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});

  /* ------------------------------------------------ helpers */
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", inQ = false;
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cell += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ",") { row.push(cell); cell = ""; }
        else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
        else if (ch !== "\r") cell += ch;
      }
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c !== ""));
  }

  function toCsv(rows) {
    return rows.map((r) => r.map((c) => {
      const s = String(c ?? "");
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(",")).join("\n");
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

  function yamlError(msg, lineNo) { return new Error(lineNo ? `YAML line ${lineNo}: ${msg}` : `YAML: ${msg}`); }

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
            items.splice(p, 0, { raw: " ".repeat(inner) + restTrim, no: l.no });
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
    if (v === null || v === undefined) throw new Error(`TOML has no null: remove or fill "${path}"`);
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
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) throw new Error("TOML needs a JSON object at the top level");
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
    const err = (m) => new Error(`TOML line ${line}: ${m}`);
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

  /* ---- JSON re-indent that keeps every token exactly (no number rounding, no dropped duplicate keys) */
  function reformatJson(text, indent) {
    JSON.parse(text); // validates and gives the browser's error message
    const out = [];
    const pad = (n) => (indent ? `\n${" ".repeat(indent * n)}` : "");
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
        while (/\s/.test(s[j])) j++;
        if (s[j] === (c === "{" ? "}" : "]")) { out.push(c + s[j]); i = j + 1; continue; }
        depth++; out.push(c + pad(depth)); i++; continue;
      }
      if (c === "}" || c === "]") { depth--; out.push(pad(depth) + c); i++; continue; }
      if (c === ",") { out.push(`,${pad(depth)}`); i++; continue; }
      if (c === ":") { out.push(indent ? ": " : ":"); i++; continue; }
      let j = i;
      while (j < s.length && !/[\s,:{}[\]"]/.test(s[j])) j++;
      out.push(s.slice(i, j)); i = j;
    }
    return out.join("");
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
    if (!flat || typeof flat !== "object" || Array.isArray(flat)) throw new Error("Unflatten needs a flat JSON object of path → value");
    let root;
    for (const [path, v] of Object.entries(flat)) {
      const parts = [];
      const rx = /(?:^|\.)([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/gy;
      let m, last = 0;
      while (last < path.length && (m = rx.exec(path))) {
        parts.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? Number(m[2]) : JSON.parse(m[3]));
        last = rx.lastIndex;
      }
      if (last !== path.length || !parts.length) throw new Error(`Cannot read the path "${path}"`);
      if (root === undefined) root = typeof parts[0] === "number" ? [] : {};
      let o = root;
      for (let k = 0; k < parts.length; k++) {
        const p = parts[k];
        if ((typeof p === "number") !== Array.isArray(o)) throw new Error(`Path "${path}" mixes array and object`);
        if (k === parts.length - 1) { o[p] = v; break; }
        if (o[p] === undefined) o[p] = typeof parts[k + 1] === "number" ? [] : {};
        o = o[p];
        if (o === null || typeof o !== "object") throw new Error(`Path "${path}" conflicts with a value`);
      }
    }
    return root === undefined ? {} : root;
  }

  // JSONPath subset: $, .key, ['key'], [n], [-n], [*], .*, ..key, ..*, [a:b]
  function jsonPath(data, expr) {
    let s = expr.trim();
    if (!s.startsWith("$")) throw new Error("A JSONPath starts with $");
    s = s.slice(1);
    let cur = [data];
    const kids = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : []);
    const descend = (x, acc = []) => { acc.push(x); for (const k of kids(x)) descend(k, acc); return acc; };
    const pick = (name) => (x) => (x && typeof x === "object" && !Array.isArray(x) && Object.prototype.hasOwnProperty.call(x, name) ? [x[name]] : []);
    let i = 0;
    while (i < s.length) {
      const rest = s.slice(i);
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
        cur = cur.flatMap((x) => (Array.isArray(x) && x.at(n) !== undefined && Math.abs(n) <= x.length ? [x.at(n)] : []));
      } else if ((m = /^\[\s*(-?\d*)\s*:\s*(-?\d*)\s*\]/.exec(rest))) {
        cur = cur.flatMap((x) => (Array.isArray(x) ? x.slice(m[1] === "" ? 0 : Number(m[1]), m[2] === "" ? undefined : Number(m[2])) : []));
      } else {
        throw new Error(`Unsupported JSONPath syntax at "${rest.slice(0, 20)}" (supported: .key ['key'] [n] [*] .. [a:b]; use oxi data query for filters)`);
      }
      i += m[0].length;
    }
    return cur;
  }

  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    }
    return v;
  }

  // Line diff from a longest-common-subsequence table; falls back to a greedy scan for huge inputs.
  function diffLines(a, b) {
    const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
    const out = [];
    let lo = 0;
    while (lo < A.length && lo < B.length && A[lo] === B[lo]) out.push({ t: "eq", v: `  ${A[lo++]}` });
    let ea = A.length, eb = B.length;
    const tail = [];
    while (ea > lo && eb > lo && A[ea - 1] === B[eb - 1]) { ea--; eb--; tail.unshift({ t: "eq", v: `  ${A[ea]}` }); }
    const n = ea - lo, m = eb - lo;
    if (n * m <= 4_000_000) {
      const w = m + 1;
      const L = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        L[i * w + j] = A[lo + i] === B[lo + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
      }
      let i = 0, j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && A[lo + i] === B[lo + j]) { out.push({ t: "eq", v: `  ${A[lo + i]}` }); i++; j++; }
        else if (i < n && (j >= m || L[(i + 1) * w + j] >= L[i * w + j + 1])) { out.push({ t: "del", v: `- ${A[lo + i]}` }); i++; }
        else { out.push({ t: "add", v: `+ ${B[lo + j]}` }); j++; }
      }
    } else {
      let i = lo, j = lo;
      while (i < ea || j < eb) {
        if (i < ea && j < eb && A[i] === B[j]) { out.push({ t: "eq", v: `  ${A[i]}` }); i++; j++; }
        else if (j < eb && (i >= ea || B.indexOf(A[i], j) > j)) { out.push({ t: "add", v: `+ ${B[j]}` }); j++; }
        else { out.push({ t: "del", v: `- ${A[i]}` }); i++; }
      }
    }
    return out.concat(tail);
  }

  /* ------------------------------------------------ DATA ENGINE */
  E.data = function runData(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "json";
    const { el } = ctx;
    const sampleJson = JSON.stringify({ project: "Oxibench", version: "0.1.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "image.compress", "apple.ocr"] }, null, 2);
    const sampleCsv = "name,role,ms\npdf.merge,transform,16.9\noffice.md,convert,14.6\ncrypto.hash,inspect,7.8\npdf.merge,transform,16.9";

    const inA = el("textarea", { value: mode.startsWith("csv") ? sampleCsv : sampleJson });
    const inB = el("textarea", { value: JSON.stringify({ project: "Oxibench", version: "0.1.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "apple.ocr", "pdf.to-svg"] }, null, 2) });
    const pathIn = el("input", { type: "text", value: "$.tools[*]" });
    const outEl = el("textarea", { readonly: true });
    const msg = el("div", { class: "sx-msg sx-msg--ok" });
    const extra = el("div", {});
    const dirSel = el("select", {},
      el("option", { value: "flatten", text: "Flatten (nested → dot paths)" }),
      el("option", { value: "unflatten", text: "Unflatten (dot paths → nested)" }),
    );
    const sortCb = el("input", { type: "checkbox" });
    const dedupeCb = el("input", { type: "checkbox", checked: true });
    let outExt = "txt";

    function ok(text) { msg.className = "sx-msg sx-msg--ok"; msg.textContent = text; }

    function run() {
      extra.textContent = "";
      try {
        if (mode === "json") {
          outEl.value = reformatJson(inA.value, 2);
          outExt = "json";
          ok("Valid JSON");
        } else if (mode === "jsonmin") {
          outEl.value = reformatJson(inA.value, 0);
          outExt = "json";
          ok(`${inA.value.length} → ${outEl.value.length} chars`);
        } else if (mode === "flatten") {
          const parsed = JSON.parse(inA.value);
          outEl.value = JSON.stringify(dirSel.value === "flatten" ? flattenObj(parsed) : unflattenObj(parsed), null, 2);
          outExt = "json";
          ok(dirSel.value === "flatten" ? "Flattened to dot paths" : "Rebuilt nested JSON");
        } else if (mode === "jsondiff") {
          const a = JSON.stringify(sortKeys(JSON.parse(inA.value)), null, 2);
          const b = JSON.stringify(sortKeys(JSON.parse(inB.value)), null, 2);
          const diff = diffLines(a, b);
          const box = el("div", { class: "sx-diff" }, ...diff.map((d) => el("div", { class: d.t === "eq" ? null : d.t, text: d.v })));
          extra.append(ctx.panel("JSON Diff (keys sorted)", box));
          const n = diff.filter((d) => d.t !== "eq").length;
          ok(n ? `${n} changed lines` : "The two documents are equal");
        } else if (mode === "jsonpath") {
          const cur = jsonPath(JSON.parse(inA.value), pathIn.value);
          outEl.value = JSON.stringify(cur, null, 2);
          outExt = "json";
          ok(`${cur.length} match(es)`);
        } else if (mode === "csvjson") {
          const rows = parseCsv(inA.value);
          const hdr = rows[0] || [];
          const objs = rows.slice(1).map((r) => Object.fromEntries(hdr.map((h, i) => [h, r[i] ?? ""])));
          outEl.value = JSON.stringify(objs, null, 2);
          outExt = "json";
          ok(`${objs.length} row${objs.length === 1 ? "" : "s"} converted`);
        } else if (mode === "jsoncsv") {
          const arr = JSON.parse(inA.value);
          const list = Array.isArray(arr) ? arr : [arr];
          const isObj = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
          const cols = [...new Set(list.flatMap((o) => (isObj(o) ? Object.keys(o) : ["value"])))];
          const cell = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : v);
          outEl.value = toCsv([cols, ...list.map((o) => cols.map((c) => cell(isObj(o) ? o[c] : c === "value" ? o : undefined)))]);
          outExt = "csv";
          ok(`${list.length} row${list.length === 1 ? "" : "s"} → CSV`);
        } else if (mode === "yaml") {
          const t = inA.value.trim();
          let json;
          if (t.startsWith("{") || t.startsWith("[")) { try { json = JSON.parse(t); } catch { json = undefined; } }
          if (json !== undefined) { outEl.value = toYaml(json); outExt = "yaml"; ok("JSON → YAML"); }
          else { outEl.value = JSON.stringify(fromYaml(inA.value), null, 2); outExt = "json"; ok("YAML → JSON"); }
        } else if (mode === "toml") {
          const t = inA.value.trim();
          if (t.startsWith("{")) { outEl.value = toToml(JSON.parse(t)); outExt = "toml"; ok("JSON → TOML"); }
          else { outEl.value = JSON.stringify(fromToml(inA.value), null, 2); outExt = "json"; ok("TOML → JSON"); }
        } else if (mode === "csvclean") {
          const rows = parseCsv(inA.value).map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
          const hdr = rows[0] || [];
          const seen = new Set();
          let body = rows.slice(1).filter((r) => { if (!dedupeCb.checked) return true; const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; });
          if (sortCb.checked) {
            const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
            body = body.slice().sort((x, y) => { for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = coll.compare(x[i] ?? "", y[i] ?? ""); if (d) return d; } return 0; });
          }
          outEl.value = toCsv([hdr, ...body]);
          outExt = "csv";
          ok(`${Math.max(0, rows.length - 1)} → ${body.length} rows`);
        } else if (mode === "csvstats") {
          const rows = parseCsv(inA.value);
          const hdr = rows[0] || [];
          const body = rows.slice(1);
          const tbody = el("tbody");
          const fmtN = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))));
          hdr.forEach((col, i) => {
            const vals = body.map((r) => (r[i] ?? "").trim()).filter((v) => v !== "");
            const nums = vals.filter((v) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(v)).map(Number);
            const type = !vals.length ? "empty" : nums.length === vals.length ? "number" : nums.length ? "mixed" : "text";
            let min = "—", max = "—", mean = "—";
            if (type === "number") {
              min = fmtN(Math.min(...nums)); max = fmtN(Math.max(...nums));
              mean = fmtN(nums.reduce((a, b) => a + b, 0) / nums.length);
            } else if (type === "text") {
              const sorted = vals.slice().sort((a, b) => a.localeCompare(b));
              min = sorted[0]; max = sorted[sorted.length - 1];
            }
            tbody.append(el("tr", {},
              el("td", { text: col }),
              el("td", { text: type }),
              el("td", { class: "num", text: String(vals.length) }),
              el("td", { class: "num", text: String(new Set(vals).size) }),
              el("td", { class: "num", text: min }),
              el("td", { class: "num", text: max }),
              el("td", { class: "num", text: mean }),
            ));
          });
          extra.append(ctx.panel("Column profile",
            el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" },
              el("thead", {}, el("tr", {}, ...["Column", "Type", "Non-empty", "Unique", "Min", "Max", "Mean"].map((h, i) => el("th", { class: i > 1 ? "num" : null, text: h })))),
              tbody,
            )),
          ));
          ok(`${body.length} rows, ${hdr.length} columns`);
        }
      } catch (err) {
        outEl.value = "";
        msg.className = "sx-msg sx-msg--err";
        msg.textContent = err.message || String(err);
      }
    }

    inA.addEventListener("input", run);
    inB.addEventListener("input", run);
    pathIn.addEventListener("input", run);
    dirSel.addEventListener("input", run);
    sortCb.addEventListener("input", run);
    dedupeCb.addEventListener("input", run);

    const extraBtns = [];
    if (mode === "json") {
      extraBtns.push(el("button", { type: "button", class: "btn btn--ghost", text: "Sort keys", onClick: () => { try { inA.value = JSON.stringify(sortKeys(JSON.parse(inA.value)), null, 2); run(); } catch (err) { msg.className = "sx-msg sx-msg--err"; msg.textContent = err.message; } } }));
    }

    if (mode === "jsondiff") {
      mount.append(el("div", { class: "sx-split" }, ctx.panel("JSON A", inA), ctx.panel("JSON B", inB)), msg, extra);
    } else if (mode === "csvstats") {
      mount.append(ctx.panel("CSV Input", inA), msg, extra);
    } else {
      mount.append(
        mode === "jsonpath" ? ctx.panel("JSONPath expression", pathIn) : null,
        mode === "flatten" ? ctx.panel("Direction", dirSel) : null,
        mode === "csvclean" ? ctx.panel("Options", el("div", { class: "sx-row" },
          el("label", { class: "sx-check" }, dedupeCb, "Remove duplicate rows"),
          el("label", { class: "sx-check" }, sortCb, "Sort rows"),
        )) : null,
        el("div", { class: "sx-split" },
          ctx.panel("Input", inA),
          ctx.panel("Output", outEl, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(outEl.value) }),
            el("button", { type: "button", class: "btn btn--ghost", text: "Download", onClick: () => ctx.download(outEl.value, `oxibench-${mode}.${outExt}`, "text/plain") }),
            ...extraBtns,
          )),
        ),
        msg,
      );
    }
    if (ctx.file) ctx.file.text().then((t) => { inA.value = t; run(); });
    else run();
  };

  /* ------------------------------------------------ CRYPTO & PRIVACY ENGINE */
  const WORDS = "amber anchor apple arrow atlas badge baker bamboo barrel beacon berry birch blade bloom board bolt border boulder brass breeze brick bridge bronze brook brush bucket cabin cable cactus canyon carbon cedar chain chalk cedar chest cider cinder cipher circle cliff cloak clock cloud clover cobalt comet compass copper coral corner crater creek crest crown crystal cube current cypress dagger dawn delta denim desert diamond diesel dock dolphin domino dragon drift drum dusk eagle earth ember emerald engine epoch falcon feather fern fiber field figment Finch flame flint float flora flute focus forge fossil frost galaxy garden garnet gear glacier globe granite grape graph gravel harbor hazel helium heron hollow honey horizon humble ivory jacket jade jasmine juniper kayak kernel kettle kindle koala lagoon lantern larch laser laurel lava lemon lens leopard lichen light lime linen lion lotus lunar magnet maple marble margin marsh matrix meadow melon mercury meteor mica mint mirror mist model monarch moon moss motor mountain mulberry nectar needle neon nest nettle nickel nightingale nimble north oak oasis obsidian ocean olive onyx opal orbit orchid ore otter owl oxide oyster palm panda paper parallel parcel park parrot paste path pearl pebble cedar pelican pepper perch petal pewter phoenix piano pine pioneer pixel planet plasma quartz quilt quiver rabbit radar radio radish raft rain raven redwood reef relay ribbon ridge ripple river robin rocket rosewood ruby rudder saffron sage salmon salt sand sapphire satin Saturn cedar scarab scarlet scepter school sconce scout scroll sea seal cedar seed sequoia shadow shale shell shield shimmer shore sierra signal silk silver slate sled slope prism snow solar sonic spark sparrow spear sphere spice spider spire spirit sponge spruce square squirrel stable staff stage starling statue steam steel stem step sterling stone stork storm strand stream stride studio summit sunbeam sundial sunrise sunset surf swallow swan swift sycamore symbol tablet talon tangent taper tapestry target cedar teal temple tempo tensor terrace thistle thorn thread thrift thrush thunder thyme tide tiger timber tin titan toast topaz torch tornado torrent totem tower trace track trail train tranquil treasure tree trek tremor trend triad tribe trident trigger trio tripod triumph trolley trophy trout trumpet trunk trust tulip tundra tunnel turbine turf turkey turquoise turtle tusk twilight twin twist umber umbrella unicorn union unit unity universe upland urchin urn valley valor valve vanilla vapor vault vector velvet veneer venture venus veranda verdict verge vertex vessel vestige veteran viaduct vibrant victor video view vigil vigor village vine vinegar violet violin viper virtue vision vista vital vivid vocal vodka voice void volcano volley volt volume vortex voyage waffle wagon waist walnut walrus wand wander ward warm warmth warn warp warren wash wasp watch water watt wave wax wayfarer wealth weapon wear weather weave web wedge weed week weigh weight weird welcome weld well welt west wet whale wharf wheat wheel whelp where whet whey whiff while whim whine whip whirl whisk whisper whistle white whittle whole wick wide widow width wield wife wig wild wile will willow wilt wily win winch wind window wine wing wink winner winter wipe wire wisdom wise wish wisp wistful wit witch with wither witness witticism wizard wobble woe woke wolf woman womb won wonder wont wood wool word work world worm worn worry worse worst worth worthy would wound woven wrack wrath wreak wreath wreck wren wrench wrest wrestle wretch wriggle wring wrinkle wrist write writhe wrong wrote wrought wrung wry".split(/\s+/);
  const WORD_LIST = [...new Set(WORDS.map((w) => w.toLowerCase()))];

  function randInt(max) {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max;
    let v;
    do { crypto.getRandomValues(arr); v = arr[0]; } while (v >= limit);
    return v % max;
  }

  async function deriveAesKey(pass, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  E.crypto = function runCrypto(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "password";
    const { el } = ctx;

    if (mode === "password") {
      const lenIn = el("input", { type: "range", min: "8", max: "64", value: "20" });
      const lenOut = el("output", { text: "20" });
      const cUp = el("input", { type: "checkbox", checked: true });
      const cLo = el("input", { type: "checkbox", checked: true });
      const cDi = el("input", { type: "checkbox", checked: true });
      const cSy = el("input", { type: "checkbox", checked: true });
      const out = el("pre", { class: "sx-out" });
      const meterFill = el("i");
      const meta = el("p", { class: "muted", style: { marginTop: "6px" } });

      function gen() {
        let pool = "";
        if (cUp.checked) pool += "ABCDEFGHJKLMNPQRSTUVWXYZ";
        if (cLo.checked) pool += "abcdefghijkmnopqrstuvwxyz";
        if (cDi.checked) pool += "23456789";
        if (cSy.checked) pool += "!@#$%^&*-_=+?";
        if (!pool) pool = "abcdefghijkmnopqrstuvwxyz";
        const len = Number(lenIn.value);
        lenOut.textContent = String(len);
        let pw = "";
        for (let i = 0; i < len; i++) pw += pool[randInt(pool.length)];
        const bits = Math.round(len * Math.log2(pool.length));
        out.textContent = pw;
        meterFill.style.width = `${Math.min(100, Math.round((bits / 128) * 100))}%`;
        meterFill.style.background = bits >= 90 ? "var(--success)" : bits >= 60 ? "var(--warning)" : "var(--danger)";
        meta.textContent = `${bits} bits of entropy · ${bits >= 90 ? "Very strong" : bits >= 60 ? "Strong" : "Moderate"} (CSPRNG)`;
      }
      [lenIn, cUp, cLo, cDi, cSy].forEach((n) => n.addEventListener("input", gen));
      mount.append(
        ctx.panel("Options",
          el("div", { class: "sx-row" },
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Length: ", lenOut), lenIn),
            el("label", { class: "sx-check" }, cUp, "A–Z"),
            el("label", { class: "sx-check" }, cLo, "a–z"),
            el("label", { class: "sx-check" }, cDi, "0–9"),
            el("label", { class: "sx-check" }, cSy, "Symbols"),
          ),
        ),
        ctx.panel("Generated password",
          out,
          el("div", { class: "sx-meter", style: { marginTop: "10px" } }, meterFill),
          meta,
          el("div", { class: "sx-btns", style: { marginTop: "12px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy password", onClick: () => ctx.copy(out.textContent) }),
            el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: () => { gen(); ctx.sound("click"); } }),
          ),
        ),
      );
      gen();
      return;
    }

    if (mode === "passphrase") {
      const countIn = el("input", { type: "range", min: "3", max: "10", value: "5" });
      const countOut = el("output", { text: "5 words" });
      const sepIn = el("input", { type: "text", class: "sx-w-num", value: "-" });
      const out = el("pre", { class: "sx-out" });
      const meta = el("p", { class: "muted", style: { marginTop: "6px" } });
      function gen() {
        const n = Number(countIn.value);
        countOut.textContent = `${n} words`;
        const w = Array.from({ length: n }, () => WORD_LIST[randInt(WORD_LIST.length)]);
        out.textContent = w.join(sepIn.value || "-");
        meta.textContent = `${Math.round(n * Math.log2(WORD_LIST.length))} bits of entropy (${WORD_LIST.length}-word list)`;
      }
      countIn.addEventListener("input", gen);
      sepIn.addEventListener("input", gen);
      mount.append(
        ctx.panel("Passphrase", el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Words: ", countOut), countIn),
          el("label", { class: "sx-field" }, el("span", { text: "Separator" }), sepIn),
        )),
        ctx.panel("Result", out, meta, el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.textContent) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: gen }),
        )),
      );
      gen();
      return;
    }

    if (mode === "uuid" || mode === "key") {
      const countIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "50", value: "5" });
      const out = el("textarea", { readonly: true });
      function makeV7() {
        const b = new Uint8Array(16);
        crypto.getRandomValues(b);
        const ms = BigInt(Date.now());
        for (let i = 5; i >= 0; i--) b[5 - i] = Number((ms >> BigInt(i * 8)) & 0xffn);
        b[6] = (b[6] & 0x0f) | 0x70;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      }
      function gen() {
        const n = Math.min(50, Math.max(1, Number(countIn.value) || 5));
        if (mode === "uuid") {
          const v4 = Array.from({ length: n }, () => crypto.randomUUID());
          const v7 = Array.from({ length: n }, () => makeV7());
          out.value = `UUID v4 (random):\n${v4.join("\n")}\n\nUUID v7 (time-ordered):\n${v7.join("\n")}`;
        } else {
          const lines = [];
          for (let i = 0; i < n; i++) {
            const b = new Uint8Array(32); crypto.getRandomValues(b);
            const hex = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
            const b64 = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
            lines.push(`hex: ${hex}\nb64url: ${b64}`);
          }
          out.value = lines.join("\n\n");
        }
      }
      countIn.addEventListener("input", gen);
      mount.append(
        ctx.panel("Generate", el("div", { class: "sx-row" },
          el("label", { class: "sx-field" }, el("span", { text: "Count" }), countIn),
          el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: gen }),
          el("button", { type: "button", class: "btn btn--primary", text: "Copy all", onClick: () => ctx.copy(out.value) }),
        )),
        ctx.panel("Output", out),
      );
      gen();
      return;
    }

    if (mode === "hash") {
      const ta = el("textarea", { value: "Hello from Oxibench — 100% local." });
      const expIn = el("input", { type: "text", placeholder: "Optional expected hex digest to verify…" });
      const kv = el("dl", { class: "sx-kv sx-kv--wide" });
      const verMsg = el("div", { class: "sx-msg", hidden: true });
      let lastBuf = new TextEncoder().encode(ta.value).buffer;
      let gen = 0;

      async function compute(buf) {
        lastBuf = buf;
        const my = ++gen;
        const algos = ["SHA-256", "SHA-384", "SHA-512", "SHA-1"];
        const found = [];
        for (const a of algos) {
          const h = await crypto.subtle.digest(a, buf);
          found.push(Array.from(new Uint8Array(h)).map((x) => x.toString(16).padStart(2, "0")).join(""));
        }
        if (my !== gen) return;
        kv.textContent = "";
        algos.forEach((a, i) => kv.append(el("div", {}, el("dt", { text: a }), el("dd", { class: "is-small", text: found[i] }))));
        const expected = expIn.value.trim().toLowerCase().replace(/^(?:sha(?:1|256|384|512)[:=-]\s*)/, "").split(/\s+/)[0] || "";
        verMsg.hidden = !expected;
        if (expected) {
          const ok = found.includes(expected);
          verMsg.className = `sx-msg ${ok ? "sx-msg--ok" : "sx-msg--err"}`;
          verMsg.textContent = ok ? "Digest verified — exact match!" : "Mismatch — digest does not match.";
        }
      }
      ta.addEventListener("input", () => compute(new TextEncoder().encode(ta.value).buffer));
      expIn.addEventListener("input", () => compute(lastBuf));
      mount.append(
        ctx.panel("Hash text or drop a file",
          ctx.fileDrop({ label: "Drop any file to hash", onFiles: async (fs) => compute(await fs[0].arrayBuffer()) }),
          el("div", { style: { marginTop: "10px" } }, ta),
          el("div", { style: { marginTop: "10px" } }, expIn),
        ),
        verMsg,
        ctx.panel("Checksums", kv),
      );
      if (ctx.file) ctx.file.arrayBuffer().then(compute);
      else compute(lastBuf);
      return;
    }

    if (mode === "encrypt" || mode === "decrypt") {
      const passIn = el("input", { type: "password", placeholder: "Enter strong passphrase…" });
      const msg = el("div", { class: "sx-msg", hidden: true });
      let picked = ctx.file || null;
      const runBtn = el("button", { type: "button", class: "btn btn--primary", text: mode === "encrypt" ? "Encrypt & download .oxenc" : "Decrypt & download file", onClick: async () => {
        if (!picked) { ctx.toast("Drop a file first"); return; }
        if (!passIn.value) { ctx.toast("Enter a passphrase"); return; }
        try {
          const raw = new Uint8Array(await picked.arrayBuffer());
          if (mode === "encrypt") {
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const key = await deriveAesKey(passIn.value, salt);
            const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, raw));
            const out = new Uint8Array(4 + 16 + 12 + ct.length);
            out.set(new TextEncoder().encode("OXI1"), 0);
            out.set(salt, 4); out.set(iv, 20); out.set(ct, 32);
            ctx.download(out, `${picked.name}.oxenc`);
            msg.hidden = false; msg.className = "sx-msg sx-msg--ok"; msg.textContent = `Encrypted ${picked.name} with AES-256-GCM (PBKDF2-SHA256).`;
          } else {
            if (raw.length < 36 || new TextDecoder().decode(raw.subarray(0, 4)) !== "OXI1") throw new Error("Not a valid .oxenc file");
            const key = await deriveAesKey(passIn.value, raw.subarray(4, 20));
            const pt = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(20, 32) }, key, raw.subarray(32)));
            ctx.download(pt, picked.name.replace(/\.oxenc$/, "") || "decrypted.bin");
            msg.hidden = false; msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Decrypted successfully!";
          }
        } catch (err) {
          msg.hidden = false; msg.className = "sx-msg sx-msg--err"; msg.textContent = `Failed: ${err && err.name === "OperationError" ? "wrong password, or the file was modified or damaged" : err.message || "wrong password or corrupt file"}`;
          ctx.sound("error");
        }
      } });
      const fileInfo = el("p", { class: "muted", text: picked ? `Selected: ${picked.name} (${ctx.fmtBytes(picked.size)})` : "No file selected yet." });
      mount.append(
        ctx.panel(mode === "encrypt" ? "Encrypt file (AES-256-GCM)" : "Decrypt .oxenc file",
          ctx.fileDrop({ label: "Drop file here", onFiles: (fs) => { picked = fs[0]; fileInfo.textContent = `Selected: ${picked.name} (${ctx.fmtBytes(picked.size)})`; } }),
          fileInfo,
          el("div", { class: "sx-row", style: { marginTop: "10px" } },
            el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Passphrase" }), passIn),
            runBtn,
          ),
        ),
        msg,
      );
      return;
    }

    if (mode === "redact") {
      const ta = el("textarea", { value: "Contact jane.doe@example.com or +1 (555) 234-5678 from 192.168.1.42 with card 4111-2222-3333-4444." });
      const out = el("textarea", { readonly: true });
      const msg = el("div", { class: "sx-msg sx-msg--ok" });
      function run() {
        let count = 0;
        const rep = (rx, tag) => (s) => s.replace(rx, () => { count++; return `[REDACTED:${tag}]`; });
        let t = ta.value;
        t = rep(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "EMAIL")(t);
        t = rep(/\b(?:\d[ -]*?){13,16}\b/g, "CARD")(t);
        // International numbers (+CC …, 8–15 digits) first, then North-American style.
        t = t.replace(/\+\d[\d\s().-]{6,20}\d/g, (m0) => { const d = m0.replace(/\D/g, "").length; if (d < 8 || d > 15) return m0; count++; return "[REDACTED:PHONE]"; });
        t = rep(/(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "PHONE")(t);
        t = rep(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "IP")(t);
        out.value = t;
        msg.textContent = `${count} sensitive item(s) redacted`;
      }
      ta.addEventListener("input", run);
      mount.append(el("div", { class: "sx-split" }, ctx.panel("Original text", ta), ctx.panel("Redacted", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) })))), msg);
      run();
      return;
    }

    // compare
    let fa = ctx.file || null, fb = null;
    const msg = el("div", { class: "sx-msg", text: "Drop two files to compare SHA-256 digests." });
    async function check() {
      if (!fa || !fb) return;
      const ha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await fa.arrayBuffer()))).map((x) => x.toString(16).padStart(2, "0")).join("");
      const hb = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await fb.arrayBuffer()))).map((x) => x.toString(16).padStart(2, "0")).join("");
      const same = ha === hb && fa.size === fb.size;
      msg.className = `sx-msg ${same ? "sx-msg--ok" : "sx-msg--warn"}`;
      msg.textContent = same ? `Byte-for-byte identical (${ctx.fmtBytes(fa.size)}, SHA-256 ${ha.slice(0, 16)}…)` : `Files differ (${fa.name}: ${ctx.fmtBytes(fa.size)} vs ${fb.name}: ${ctx.fmtBytes(fb.size)})`;
    }
    mount.append(
      el("div", { class: "sx-split" },
        ctx.panel("File A", ctx.fileDrop({ label: fa ? fa.name : "Drop first file", onFiles: (fs) => { fa = fs[0]; check(); } })),
        ctx.panel("File B", ctx.fileDrop({ label: "Drop second file", onFiles: (fs) => { fb = fs[0]; check(); } })),
      ),
      msg,
    );
  };

  /* ------------------------------------------------ TEXT ENGINE */
  // Safe Markdown → DOM (CommonMark subset). Only DOM APIs and textContent are used; link URLs are
  // limited to http(s), mailto, relative and #anchors; images are never loaded (shown as links).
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
        else if (t === "PRE") { const code = k.querySelector("code"); const lang = code && /language-([\w+-]+)/.exec(code.className || ""); const v = k.textContent.replace(/\n$/, ""); const fence = "`".repeat(Math.max(3, ...(v.match(/`{3,}/g) || [""]).map((x) => x.length + 1))); parts.push(`${fence}${lang ? lang[1] : ""}\n${v}\n${fence}`); }
        else if (t === "BLOCKQUOTE") parts.push(block(k).trim().split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
        else if (t === "HR") parts.push("---");
        else if (t === "TABLE") {
          const rows = [...k.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(c, false).trim().replace(/\|/g, "\\|").replace(/\n+/g, " ")));
          if (rows.length) {
            const w = Math.max(...rows.map((r) => r.length));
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

  const LOREM = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum".split(" ");

  // Mathematical alphanumeric styles; holes in the Unicode block are filled from Letterlike Symbols.
  const FANCY = {
    Bold: { U: 0x1d400, L: 0x1d41a, D: 0x1d7ce },
    Italic: { U: 0x1d434, L: 0x1d44e, X: { h: 0x210e } },
    "Bold italic": { U: 0x1d468, L: 0x1d482 },
    Script: { U: 0x1d49c, L: 0x1d4b6, X: { B: 0x212c, E: 0x2130, F: 0x2131, H: 0x210b, I: 0x2110, L: 0x2112, M: 0x2133, R: 0x211b, e: 0x212f, g: 0x210a, o: 0x2134 } },
    "Double-struck": { U: 0x1d538, L: 0x1d552, D: 0x1d7d8, X: { C: 0x2102, H: 0x210d, N: 0x2115, P: 0x2119, Q: 0x211a, R: 0x211d, Z: 0x2124 } },
    Monospace: { U: 0x1d670, L: 0x1d68a, D: 0x1d7f6 },
  };
  function fancyText(s, st) {
    return [...s].map((c) => {
      if (st.X && st.X[c]) return String.fromCodePoint(st.X[c]);
      const code = c.codePointAt(0);
      if (code >= 65 && code <= 90) return String.fromCodePoint(st.U + code - 65);
      if (code >= 97 && code <= 122) return String.fromCodePoint(st.L + code - 97);
      if (st.D && code >= 48 && code <= 57) return String.fromCodePoint(st.D + code - 48);
      return c;
    }).join("");
  }

  E.text = function runText(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "count";
    const { el } = ctx;
    const sample = "# Oxibench\n\nEvery file format, one **local** workbench.\n\n- Zero uploads\n- Zero ads\n- Pure Rust engine\n\nRead the [docs](https://oxibench.dev/docs) or run `oxi --help`.";
    const ta = el("textarea", { value: mode === "md" ? sample : mode.startsWith("html") ? "<h1>Oxibench</h1><p>One <strong>local</strong> workbench for every file.</p><ul><li>Zero uploads</li><li>Zero ads</li></ul>" : "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads.\nOxibench converts PDFs, images, and documents locally." });
    const ta2 = el("textarea", { value: "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads. 30.1 MiB binary.\nRuns offline everywhere." });
    const out = el("textarea", { readonly: true });
    const extra = el("div", {});
    const msg = el("div", { class: "sx-msg sx-msg--ok", hidden: true });
    const findIn = el("input", { type: "text", value: "Oxibench" });
    const replIn = el("input", { type: "text", value: "OxiSuite" });
    const rxCb = el("input", { type: "checkbox" });
    const caseCb = el("input", { type: "checkbox", checked: true });
    const opts = el("div", { class: "sx-row" });
    const sel = (pairs) => el("select", {}, ...pairs.map(([v, t]) => el("option", { value: v, text: t })));
    const cb = (on) => el("input", { type: "checkbox", checked: on });
    const linesSort = sel([["az", "Sort A → Z"], ["za", "Sort Z → A"], ["num", "Natural sort (2 < 10)"], ["len", "By length"], ["none", "Keep order"], ["reverse", "Reverse order"], ["shuffle", "Shuffle"]]);
    const linesDedupe = cb(true), linesEmpty = cb(true), linesTrim = cb(true);
    const quoteDir = sel([["straight", "Curly → straight"], ["curly", "Straight → curly"]]);
    const numDir = sel([["add", "Add line numbers"], ["strip", "Remove line numbers"]]);
    const loremN = el("input", { type: "number", class: "sx-w-num", min: "1", max: "500", value: "3" });
    const loremUnit = sel([["p", "Paragraphs"], ["s", "Sentences"], ["w", "Words"]]);
    let loremText = "";

    function setMsg(text, kind = "ok") { msg.hidden = !text; msg.className = `sx-msg sx-msg--${kind}`; msg.textContent = text || ""; }

    function makeLorem() {
      const n = Math.min(500, Math.max(1, Math.floor(Number(loremN.value) || 1)));
      const word = () => LOREM[Math.floor(Math.random() * LOREM.length)];
      const sentence = (first) => {
        const len = 6 + Math.floor(Math.random() * 10);
        const w = first ? ["lorem", "ipsum", "dolor", "sit", "amet,", "consectetur", "adipiscing", "elit"] : Array.from({ length: len }, (_, k) => word() + (k > 2 && k < len - 2 && Math.random() < 0.12 ? "," : ""));
        const s = w.join(" ");
        return `${s[0].toUpperCase()}${s.slice(1)}.`;
      };
      if (loremUnit.value === "w") {
        const w = Array.from({ length: n }, (_, k) => (k < 5 ? LOREM[k] : word()));
        return `${w.join(" ").replace(/^./, (c) => c.toUpperCase())}.`;
      }
      if (loremUnit.value === "s") return Array.from({ length: n }, (_, k) => sentence(k === 0)).join(" ");
      return Array.from({ length: n }, (_, p) => Array.from({ length: 4 + Math.floor(Math.random() * 3) }, (_, k) => sentence(p === 0 && k === 0)).join(" ")).join("\n\n");
    }

    function run() {
      extra.textContent = "";
      setMsg("");
      const s = ta.value;
      if (mode === "count") {
        // A lone dash or bullet between spaces is punctuation, not a word.
        const words = (s.match(/\S+/g) || []).filter((w) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(w)).length;
        const lines = s ? s.split(/\r\n|\r|\n/).length - (/(\r\n|\r|\n)$/.test(s) ? 1 : 0) : 0;
        const seg = (gran) => (typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: gran }).segment(s)] : null);
        const graphemes = seg("grapheme");
        const chars = graphemes ? graphemes.length : [...s].length;
        const sentSeg = seg("sentence");
        const sents = sentSeg ? sentSeg.filter((x) => /\S/.test(x.segment)).length : (s.match(/[^.!?]+[.!?]+(\s|$)/g) || []).length || (words ? 1 : 0);
        const paras = s.split(/\n\s*\n/).filter((p) => p.trim()).length;
        const bytes = new TextEncoder().encode(s).length;
        const mins = (wpm) => (words ? (words / wpm < 1 ? `${Math.max(1, Math.round((words / wpm) * 60))} sec` : `${Math.round(words / wpm)} min`) : "0 sec");
        extra.append(ctx.panel("Statistics", el("dl", { class: "sx-kv" },
          el("div", {}, el("dt", { text: "Words" }), el("dd", { class: "is-big", text: String(words) })),
          el("div", {}, el("dt", { text: "Characters" }), el("dd", { class: "is-big", text: String(chars) })),
          el("div", {}, el("dt", { text: "No spaces" }), el("dd", { text: String((graphemes ? graphemes.map((g) => g.segment) : [...s]).filter((g) => !/^\s+$/.test(g)).length) })),
          el("div", {}, el("dt", { text: "Lines" }), el("dd", { text: String(lines) })),
          el("div", {}, el("dt", { text: "Sentences" }), el("dd", { text: String(sents) })),
          el("div", {}, el("dt", { text: "Paragraphs" }), el("dd", { text: String(paras) })),
          el("div", {}, el("dt", { text: "Reading time" }), el("dd", { text: mins(230) })),
          el("div", {}, el("dt", { text: "Speaking time" }), el("dd", { text: mins(130) })),
          el("div", {}, el("dt", { text: "UTF-8 bytes" }), el("dd", { text: String(bytes) })),
        )));
      } else if (mode === "md") {
        const nodes = renderMarkdown(s, el);
        out.value = nodes.map((n) => n.outerHTML).join("\n");
        // Laying out a multi-megabyte preview freezes the tab; the HTML output above stays complete.
        const PREVIEW_MAX = 200000;
        const cut = s.length > PREVIEW_MAX;
        const box = el("div", { class: "sx-md" }, ...(cut ? renderMarkdown(s.slice(0, PREVIEW_MAX), el) : nodes));
        extra.append(ctx.panel("Safe live preview", box, cut ? el("p", { class: "muted", text: `Preview shows the first ${PREVIEW_MAX.toLocaleString()} of ${s.length.toLocaleString()} characters; the HTML output is complete.` }) : null));
      } else if (mode === "htmlmd") {
        out.value = htmlToMarkdown(s);
      } else if (mode === "htmltext") {
        out.value = htmlToText(s);
      } else if (mode === "case") {
        const words = s.trim().replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").split(/[\s_\-./]+/u).filter(Boolean);
        const cap = (w) => { const [f, ...r] = [...w]; return f.toUpperCase() + r.join("").toLowerCase(); };
        const sentence = s.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (m0, p, c) => p + c.toUpperCase()).replace(/\bi\b/g, "I");
        const cases = [
          ["UPPERCASE", s.toUpperCase()],
          ["lowercase", s.toLowerCase()],
          ["Title Case", s.toLowerCase().replace(/(^|[\s"'(\[{“‘-])(\p{L})/gu, (m0, p, c) => p + c.toUpperCase())],
          ["Sentence case", sentence],
          ["camelCase", words.map((w, i) => (i ? cap(w) : w.toLowerCase())).join("")],
          ["PascalCase", words.map(cap).join("")],
          ["snake_case", words.map((w) => w.toLowerCase()).join("_")],
          ["kebab-case", words.map((w) => w.toLowerCase()).join("-")],
          ["CONSTANT_CASE", words.map((w) => w.toUpperCase()).join("_")],
        ];
        extra.append(ctx.panel("All cases (click to copy)", el("dl", { class: "sx-kv" }, ...cases.map(([k, v]) =>
          el("div", { style: { cursor: "pointer" }, onClick: () => ctx.copy(v) }, el("dt", { text: k }), el("dd", { class: "is-small", text: v.length > 2000 ? `${v.slice(0, 2000)}… (${v.length.toLocaleString()} chars; click to copy all)` : v })),
        ))));
      } else if (mode === "slug") {
        const map = { ß: "ss", æ: "ae", Æ: "ae", ø: "o", Ø: "o", œ: "oe", Œ: "oe", đ: "d", Đ: "d", ł: "l", Ł: "l", þ: "th", Þ: "th", ð: "d", Ð: "d", ı: "i", "&": " and " };
        out.value = s.replace(/[ßæÆøØœŒđĐłŁþÞðÐı&]/g, (c) => map[c]).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
          .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        if (!out.value && s.trim()) setMsg("No Latin letters or digits to keep. Slugs here are ASCII-only.", "warn");
      } else if (mode === "lines") {
        let arr = s.split(/\r\n|\r|\n/);
        if (linesTrim.checked) arr = arr.map((l) => l.trim());
        if (linesEmpty.checked) arr = arr.filter((l) => l.trim() !== "");
        const before = arr.length;
        if (linesDedupe.checked) arr = [...new Set(arr)];
        const coll = new Intl.Collator(undefined, { sensitivity: "base" });
        const nat = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
        const v = linesSort.value;
        if (v === "az") arr.sort((a, b) => coll.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
        else if (v === "za") arr.sort((a, b) => coll.compare(b, a) || (a < b ? 1 : a > b ? -1 : 0));
        else if (v === "num") arr.sort((a, b) => nat.compare(a, b));
        else if (v === "len") arr.sort((a, b) => a.length - b.length);
        else if (v === "reverse") arr.reverse();
        else if (v === "shuffle") for (let i = arr.length - 1; i > 0; i--) { const j = randInt(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
        out.value = arr.join("\n");
        setMsg(`${arr.length} line(s)${before !== arr.length ? `, ${before - arr.length} duplicate(s) removed` : ""}`);
      } else if (mode === "replace") {
        if (!findIn.value) { out.value = s; setMsg("Type something to find.", "warn"); return; }
        let rx;
        try {
          const pat = rxCb.checked ? findIn.value : findIn.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          rx = new RegExp(pat, `g${caseCb.checked ? "" : "i"}u`);
        } catch (err) { out.value = s; setMsg(`Invalid pattern: ${err.message}`, "err"); return; }
        let count = 0;
        out.value = s.replace(rx, (...args) => {
          count++;
          if (!rxCb.checked) return replIn.value;
          const groups = typeof args[args.length - 1] === "object" ? args[args.length - 1] : null;
          const m0 = args[0];
          const caps = args.slice(1, groups ? -3 : -2);
          return replIn.value.replace(/\$(\$|&|\d{1,2}|<([^>]+)>)/g, (t, g, name) => {
            if (g === "$") return "$";
            if (g === "&") return m0;
            if (name !== undefined) return groups && groups[name] !== undefined ? groups[name] : "";
            const n = Number(g);
            return n >= 1 && n <= caps.length ? caps[n - 1] ?? "" : t;
          });
        });
        setMsg(`${count} replacement(s)`);
      } else if (mode === "diff") {
        const d = diffLines(ta.value, ta2.value);
        const add = d.filter((x) => x.t === "add").length, del = d.filter((x) => x.t === "del").length;
        setMsg(add || del ? `${add} line(s) added, ${del} removed` : "The texts are identical");
        extra.append(ctx.panel("Line diff", el("div", { class: "sx-diff" }, ...d.map((x) => el("div", { class: x.t === "eq" ? null : x.t, text: x.v })))));
      } else if (mode === "extract") {
        const emails = [...new Set(s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) || [])];
        const urls = [...new Set((s.match(/\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi) || []).map((u) => {
          let v = u.replace(/[.,;:!?'"]+$/, "");
          while (/[)\]}]$/.test(v) && (v.match(/[([{]/g) || []).length < (v.match(/[)\]}]/g) || []).length) v = v.slice(0, -1).replace(/[.,;:!?]+$/, "");
          return v;
        }))];
        const tags = [...new Set([...s.matchAll(/(^|[^\p{L}\p{N}_&#/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu)].map((m) => `#${m[2]}`))];
        const stripped = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|\b(?:https?:\/\/|www\.)\S+/gi, " ");
        const nums = stripped.match(/(?<![\p{L}\d.])[-+]?\d+(?:[.,]\d+)*(?![\p{L}\d])/gu) || [];
        out.value = `Emails (${emails.length}):\n${emails.join("\n")}\n\nURLs (${urls.length}):\n${urls.join("\n")}\n\nHashtags (${tags.length}):\n${tags.join(" ")}\n\nNumbers (${nums.length}):\n${nums.join(", ")}`;
      } else if (mode === "quotes") {
        if (quoteDir.value === "straight") {
          out.value = s.replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/g, '"').replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
            .replace(/\u2014/g, "--").replace(/\u2013/g, "-").replace(/\u2026/g, "...");
        } else {
          out.value = s
            .replace(/(^|[\s([{\u2014-])"/g, "$1\u201c").replace(/"/g, "\u201d")
            .replace(/(\p{L})'(\p{L})/gu, "$1\u2019$2")
            .replace(/(^|[\s([{\u2014-])'/g, "$1\u2018").replace(/'/g, "\u2019")
            .replace(/ -- /g, " \u2014 ").replace(/--/g, "\u2014").replace(/\.\.\./g, "\u2026");
        }
      } else if (mode === "numbers") {
        const ls = s.split(/\r\n|\r|\n/);
        if (numDir.value === "add") {
          const w = String(ls.length).length;
          out.value = ls.map((l, i) => `${String(i + 1).padStart(w, " ")} | ${l}`).join("\n");
        } else {
          out.value = ls.map((l) => l.replace(/^\s*\d+(?:\s*[|:.)\]]\s?|\t| )/, "")).join("\n");
        }
      } else if (mode === "fancy") {
        const pad = Math.max(...Object.keys(FANCY).map((k) => k.length)) + 2;
        // Six styled copies of a huge text would freeze the page; fancy text is for short strings.
        const LIMIT = 20000;
        const src = s.length > LIMIT ? s.slice(0, LIMIT) : s;
        out.value = Object.entries(FANCY).map(([k, st]) => `${`${k}:`.padEnd(pad, " ")}${fancyText(src, st)}`).join("\n");
        if (src !== s) setMsg(`Only the first ${LIMIT.toLocaleString()} characters were styled.`);
      } else if (mode === "lorem") {
        out.value = loremText;
      } else {
        let removed = 0;
        const t = s.replace(/\r\n?/g, "\n")
          .replace(/[\u200b-\u200d\u2060\ufeff\u00ad\u180e]/g, () => { removed++; return ""; })
          .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, () => { removed++; return ""; })
          .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ");
        out.value = t.split("\n").map((l) => l.trim().replace(/[ \t]+/g, " ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
        setMsg(`${removed} invisible or control character(s) removed`);
      }
    }

    [ta, ta2, findIn, replIn].forEach((n) => n.addEventListener("input", run));
    [rxCb, caseCb, linesSort, linesDedupe, linesEmpty, linesTrim, quoteDir, numDir].forEach((n) => n.addEventListener("input", run));
    const regenLorem = () => { loremText = makeLorem(); run(); };
    [loremN, loremUnit].forEach((n) => n.addEventListener("input", regenLorem));

    if (mode === "lines") opts.append(el("label", { class: "sx-field" }, el("span", { text: "Order" }), linesSort), el("label", { class: "sx-check" }, linesDedupe, "Remove duplicates"), el("label", { class: "sx-check" }, linesEmpty, "Drop empty lines"), el("label", { class: "sx-check" }, linesTrim, "Trim spaces"));
    if (mode === "quotes") opts.append(el("label", { class: "sx-field" }, el("span", { text: "Direction" }), quoteDir));
    if (mode === "numbers") opts.append(el("label", { class: "sx-field" }, el("span", { text: "Action" }), numDir));
    if (mode === "replace") opts.append(
      el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Find" }), findIn),
      el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Replace with" }), replIn),
      el("label", { class: "sx-check" }, rxCb, "Regular expression ($1 for groups)"),
      el("label", { class: "sx-check" }, caseCb, "Match case"),
    );
    if (mode === "lorem") opts.append(el("label", { class: "sx-field" }, el("span", { text: "How many" }), loremN), el("label", { class: "sx-field" }, el("span", { text: "Of" }), loremUnit),
      el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: regenLorem }));

    if (mode === "diff") {
      mount.append(el("div", { class: "sx-split" }, ctx.panel("Text A", ta), ctx.panel("Text B", ta2)), msg, extra);
    } else if (mode === "count" || mode === "case") {
      mount.append(ctx.panel("Text", ta), extra);
    } else if (mode === "lorem") {
      mount.append(ctx.panel("Options", opts), ctx.panel("Placeholder text", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
        el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) }))));
    } else {
      mount.append(
        opts.childNodes.length ? ctx.panel(mode === "replace" ? "Find & Replace" : "Options", opts) : null,
        el("div", { class: "sx-split" },
          ctx.panel("Input", ta),
          ctx.panel("Output", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) }),
            el("button", { type: "button", class: "btn btn--ghost", text: "Download", onClick: () => ctx.download(out.value, `oxibench-${mode}.${mode === "md" ? "html" : mode === "htmlmd" ? "md" : "txt"}`, "text/plain") }),
          )),
        ),
        msg,
        extra,
      );
    }
    if (mode === "lorem") regenLorem();
    else if (ctx.file) ctx.file.text().then((t) => { ta.value = t; run(); });
    else run();
  };

  /* ------------------------------------------------ DEVELOPER ENGINE */
  const HTTP_CODES = [[100,"Continue","Send the request body"],[101,"Switching Protocols","Upgrading, e.g. to WebSocket"],[200,"OK","Request succeeded"],[201,"Created","New resource created"],[202,"Accepted","Queued for processing"],[204,"No Content","Succeeded with empty body"],[206,"Partial Content","Range request served"],[301,"Moved Permanently","Permanent redirect"],[302,"Found","Temporary redirect"],[303,"See Other","Redirect with GET"],[304,"Not Modified","Use cached copy"],[307,"Temporary Redirect","Redirect keeping the method"],[308,"Permanent Redirect","Permanent redirect keeping the method"],[400,"Bad Request","Malformed syntax or input"],[401,"Unauthorized","Authentication required"],[402,"Payment Required","Reserved; sometimes used for paywalls"],[403,"Forbidden","Authenticated but denied"],[404,"Not Found","Resource does not exist"],[405,"Method Not Allowed","Wrong HTTP method"],[406,"Not Acceptable","No representation matches Accept"],[408,"Request Timeout","Client too slow"],[409,"Conflict","State conflict"],[410,"Gone","Removed for good"],[411,"Length Required","Content-Length missing"],[412,"Precondition Failed","If-Match / If-Unmodified-Since failed"],[413,"Content Too Large","Request body too big"],[414,"URI Too Long","Request URL too long"],[415,"Unsupported Media Type","Wrong Content-Type"],[416,"Range Not Satisfiable","Bad Range header"],[418,"I'm a teapot","RFC 2324 classic"],[421,"Misdirected Request","Wrong server for this host"],[422,"Unprocessable Content","Validation failed"],[425,"Too Early","Replay risk"],[426,"Upgrade Required","Switch protocol"],[428,"Precondition Required","Conditional request needed"],[429,"Too Many Requests","Rate limit exceeded"],[431,"Request Header Fields Too Large","Headers too big"],[451,"Unavailable For Legal Reasons","Blocked for legal reasons"],[500,"Internal Server Error","Unhandled server failure"],[501,"Not Implemented","Method not supported"],[502,"Bad Gateway","Invalid upstream response"],[503,"Service Unavailable","Temporarily overloaded"],[504,"Gateway Timeout","Upstream timed out"],[505,"HTTP Version Not Supported","Protocol version refused"],[507,"Insufficient Storage","Server out of space"],[511,"Network Authentication Required","Captive portal login"]];

  function bytesToB64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64ToBytes(str) {
    let t = String(str).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (!t || /[^A-Za-z0-9+/=]/.test(t) || /=[^=]/.test(t)) throw new Error("Not valid Base64");
    t = t.replace(/=+$/, "");
    if (t.length % 4 === 1) throw new Error("Not valid Base64 (wrong length)");
    const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  const utf8Strict = (u8) => new TextDecoder("utf-8", { fatal: true }).decode(u8);

  const MORSE = { A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..", 0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-", 5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.", ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--", "/": "-..-.", "(": "-.--.", ")": "-.--.-", "&": ".-...", ":": "---...", ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-", _: "..--.-", '"': ".-..-.", $: "...-..-", "@": ".--.-." };
  const MORSE_REV = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));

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
  function formatSql(src, minify) {
    const toks = sqlTokens(src);
    if (minify) {
      let out = "";
      for (const tk of toks) {
        if (tk.t === "comment") continue;
        const v = tk.t === "word" && SQL_KEYWORDS.has(tk.v.toUpperCase()) ? tk.v.toUpperCase() : tk.v;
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
    const ind = () => "  ".repeat(depth);
    const newline = (extra = 0) => { if (line.trim()) lines.push(line.replace(/\s+$/, "")); line = ind() + "  ".repeat(extra); };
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
          line += clause;
          k += clause.split(" ").length - 1;
          prev = { t: "word", v: clause };
          continue;
        }
        if (up === "BETWEEN") inBetween = true;
        else if (up === "AND" && inBetween) inBetween = false;
        else if ((up === "AND" || up === "OR") && !(stack.length && !stack[stack.length - 1])) { newline(1); line += up; prev = tk; continue; }
        if (SQL_KEYWORDS.has(up)) v = up;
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

  function cssTokens(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const rest = src.slice(i);
      let m;
      if ((m = /^\/\*[\s\S]*?(?:\*\/|$)/.exec(rest))) { if (rest.startsWith("/*!")) out.push({ t: "str", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^"(?:[^"\\\n]|\\[\s\S])*"?/.exec(rest)) || (m = /^'(?:[^'\\\n]|\\[\s\S])*'?/.exec(rest)) || (m = /^url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/i.exec(rest))) { out.push({ t: "str", v: m[0] }); i += m[0].length; continue; }
      if ((m = /^\s+/.exec(rest))) { out.push({ t: "ws" }); i += m[0].length; continue; }
      if ((m = /^[{}:;,>~]/.exec(rest))) { out.push({ t: "p", v: m[0] }); i += 1; continue; }
      m = /^[^\s{}:;,>~"'/]+|^\//.exec(rest);
      out.push({ t: "w", v: m[0] }); i += m[0].length;
    }
    return out;
  }
  function minifyCss(src) {
    const toks = cssTokens(src);
    let out = "";
    let depth = 0;
    const declContext = [];
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      if (tk.t === "ws") {
        const prevC = out.slice(-1), next = toks[k + 1];
        if (!out || !next || next.t === "ws") continue;
        const nv = next.v || "";
        if ("{};,>~(".includes(prevC) || /^[{};,>~)]/.test(nv) || (prevC === ":" && depth > 0)) continue;
        if (nv === ":" && depth > 0 && declContext[declContext.length - 1]) continue;
        out += " ";
        continue;
      }
      if (tk.v === "{") { out = out.replace(/ $/, ""); out += "{"; depth++; declContext.push(true); continue; }
      if (tk.v === "}") { out = out.replace(/;$/, ""); out += "}"; depth = Math.max(0, depth - 1); declContext.pop(); continue; }
      out += tk.v;
    }
    return out.trim();
  }
  function beautifyCss(src) {
    const min = minifyCss(src);
    const toks = cssTokens(min);
    let out = "", depth = 0;
    const ind = () => "  ".repeat(depth);
    const nextStop = (k) => { for (let j = k + 1; j < toks.length; j++) if (toks[j].v === "{" || toks[j].v === ";" || toks[j].v === "}") return toks[j].v; return "}"; };
    toks.forEach((tk, k) => {
      if (tk.t === "ws") { out += " "; return; }
      if (tk.v === "{") { out = out.replace(/\s+$/, ""); out += " {\n"; depth++; out += ind(); return; }
      if (tk.v === "}") { depth = Math.max(0, depth - 1); out = out.replace(/\s+$/, ""); if (!/[{};]$/.test(out)) out += ";"; out += `\n${ind()}}\n${depth ? "" : "\n"}${ind()}`; return; }
      if (tk.v === ";") { out += `;\n${ind()}`; return; }
      if (tk.v === ":" && depth > 0 && nextStop(k) !== "{") { out += ": "; return; }
      if (tk.v === ",") { out += nextStop(k) === "{" ? ",\n" + ind() : ", "; return; }
      out += tk.v;
    });
    return out.replace(/: :/g, "::").replace(/\{\n\s*\n/g, "{\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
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
    if (/^@reboot$/i.test(e)) throw new Error("@reboot runs once at startup; it has no schedule");
    if (macros[e.toLowerCase()]) e = macros[e.toLowerCase()];
    const f = e.split(" ");
    if (f.length === 6) throw new Error("6 fields: this looks like a seconds or Quartz cron. Standard cron has 5 fields: minute hour day-of-month month day-of-week");
    if (f.length !== 5) throw new Error(`Expected 5 fields (minute hour day month weekday), got ${f.length}`);
    const specs = [[0, 59, null, "minute"], [0, 23, null, "hour"], [1, 31, null, "day of month"], [1, 12, CRON_MONTHS, "month"], [0, 7, CRON_DAYS, "day of week"]];
    const sets = f.map((field, idx) => {
      const [lo, hi, names, label] = specs[idx];
      const val = (s) => {
        const up = s.toUpperCase();
        if (names && names.includes(up)) return names.indexOf(up) + (idx === 3 ? 1 : 0);
        if (!/^\d+$/.test(s)) throw new Error(`Invalid ${label} value "${s}"`);
        const n = Number(s);
        if (n < lo || n > hi) throw new Error(`${label} ${n} is outside ${lo}–${hi}`);
        return n;
      };
      const set = new Set();
      for (const part of field.split(",")) {
        const m = /^(\*|\?|[^/-]+(?:-[^/-]+)?)(?:\/(\d+))?$/.exec(part);
        if (!m) throw new Error(`Invalid ${label} field "${field}"`);
        const step = m[2] !== undefined ? Number(m[2]) : 1;
        if (step < 1) throw new Error(`Step must be at least 1 in "${part}"`);
        let a, b;
        if (m[1] === "*" || m[1] === "?") { a = lo; b = idx === 4 ? 6 : hi; }
        else if (m[1].includes("-")) { [a, b] = m[1].split("-").map(val); if (a > b) throw new Error(`Range ${m[1]} runs backwards`); }
        else { a = val(m[1]); b = m[2] !== undefined ? (idx === 4 ? 6 : hi) : a; }
        for (let v = a; v <= b; v += step) set.add(idx === 4 && v === 7 ? 0 : v);
      }
      return set;
    });
    return { fields: f, sets, domStar: f[2] === "*" || f[2] === "?", dowStar: f[4] === "*" || f[4] === "?" };
  }
  function cronMatchesDay(c, d) {
    const dom = c.sets[2].has(d.getDate()), dow = c.sets[4].has(d.getDay());
    if (c.domStar && c.dowStar) return true;
    if (c.domStar) return dow;
    if (c.dowStar) return dom;
    return dom || dow;
  }
  function cronNext(c, from, count) {
    const out = [];
    const d = new Date(from.getTime());
    d.setSeconds(0, 0);
    d.setMinutes(d.getMinutes() + 1);
    const limit = from.getTime() + 5 * 366 * 86400000;
    while (out.length < count && d.getTime() < limit) {
      if (!c.sets[3].has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
      if (!cronMatchesDay(c, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
      if (!c.sets[1].has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
      if (!c.sets[0].has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
      out.push(new Date(d.getTime()));
      d.setMinutes(d.getMinutes() + 1, 0, 0);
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
      const h = hr === "*" ? (mi === "*" || stepOf(mi) ? "" : " past every hour") : stepOf(hr) ? ` past every ${stepOf(hr)} hours` : c.sets[1].size > 6 && /-/.test(hr) && !hr.includes(",") ? ` from ${pad(Math.min(...c.sets[1]))}:00 to ${pad(Math.max(...c.sets[1]))}:59` : ` during hour ${list(c.sets[1], pad)}`;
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
    if (!s) throw new Error("Enter a number");
    const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, base);
    let n = 0n;
    const B = BigInt(base);
    for (const ch of s.toLowerCase()) {
      const d = digits.indexOf(ch);
      if (d < 0) throw new Error(`"${ch}" is not a base-${base} digit`);
      n = n * B + BigInt(d);
    }
    return neg ? -n : n;
  }

  let regexWorkerUrl = null;
  function runRegexSafely(pattern, flags, text, timeoutMs) {
    return new Promise((resolve) => {
      let w;
      try {
        if (!regexWorkerUrl) {
          const src = "onmessage=function(e){try{var r=new RegExp(e.data.p,e.data.f.indexOf('g')<0?e.data.f+'g':e.data.f),m,o=[];while((m=r.exec(e.data.t))!==null){o.push([m.index,m[0].length,Array.prototype.slice.call(m,1).map(function(x){return x===undefined?null:x})]);if(o.length>=10000)break;if(!m[0].length)r.lastIndex++;}postMessage({ok:o})}catch(err){postMessage({err:String(err.message||err)})}}";
          regexWorkerUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
        }
        w = new Worker(regexWorkerUrl);
      } catch {
        w = null;
      }
      if (!w) {
        try {
          if (text.length > 200000) { resolve({ err: "Text too long to test safely here (over 200,000 characters)" }); return; }
          const r = new RegExp(pattern, flags.includes("g") ? flags : `${flags}g`);
          const o = [];
          let m;
          while ((m = r.exec(text)) !== null) { o.push([m.index, m[0].length, m.slice(1).map((x) => (x === undefined ? null : x))]); if (o.length >= 10000) break; if (!m[0].length) r.lastIndex++; }
          resolve({ ok: o });
        } catch (err) { resolve({ err: err.message }); }
        return;
      }
      const timer = setTimeout(() => { w.terminate(); resolve({ err: `Stopped after ${timeoutMs / 1000} s: the pattern backtracks catastrophically on this text` }); }, timeoutMs);
      w.onmessage = (e) => { clearTimeout(timer); w.terminate(); resolve(e.data); };
      w.onerror = (e) => { clearTimeout(timer); w.terminate(); resolve({ err: e.message || "Regex failed" }); };
      w.postMessage({ p: pattern, f: flags, t: text });
    });
  }

  E.dev = function runDev(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "base64";
    const { el } = ctx;
    const sel = (pairs) => el("select", {}, ...pairs.map(([v, t]) => el("option", { value: v, text: t })));

    if (mode === "chmod") {
      const def = [true, true, true, true, false, true, true, false, true]; // 755
      const cbs = def.map((v) => el("input", { type: "checkbox", checked: v }));
      const spec = [0, 1, 2].map(() => el("input", { type: "checkbox" })); // setuid 4, setgid 2, sticky 1
      const octIn = el("input", { type: "text", class: "sx-w-num", value: "755", inputmode: "numeric", maxlength: "4" });
      const out = el("dl", { class: "sx-kv" });
      const err = el("div", { class: "sx-msg sx-msg--err", hidden: true });
      function draw(fromInput) {
        if (fromInput) {
          const v = octIn.value.trim();
          if (!/^[0-7]{3,4}$/.test(v)) { err.hidden = false; err.textContent = "Enter 3 or 4 octal digits (0–7), e.g. 644"; return; }
          err.hidden = true;
          const sp = v.length === 4 ? Number(v[0]) : 0;
          spec.forEach((c, i) => { c.checked = Boolean(sp & (4 >> i)); });
          const d = v.slice(-3).split("").map(Number);
          d.forEach((n, i) => { cbs[i * 3].checked = Boolean(n & 4); cbs[i * 3 + 1].checked = Boolean(n & 2); cbs[i * 3 + 2].checked = Boolean(n & 1); });
        }
        const sp = (spec[0].checked ? 4 : 0) + (spec[1].checked ? 2 : 0) + (spec[2].checked ? 1 : 0);
        const oct = (sp ? String(sp) : "") + [0, 3, 6].map((o) => (cbs[o].checked ? 4 : 0) + (cbs[o + 1].checked ? 2 : 0) + (cbs[o + 2].checked ? 1 : 0)).join("");
        // setuid/setgid show as s (S without execute), sticky as t (T), as ls -l does.
        const sym = [0, 3, 6].map((o, k) => {
          const x = cbs[o + 2].checked;
          const special = spec[k].checked;
          const xc = special ? (k === 2 ? (x ? "t" : "T") : (x ? "s" : "S")) : (x ? "x" : "-");
          return (cbs[o].checked ? "r" : "-") + (cbs[o + 1].checked ? "w" : "-") + xc;
        }).join("");
        if (!fromInput) { octIn.value = oct; err.hidden = true; }
        out.textContent = "";
        out.append(
          el("div", {}, el("dt", { text: "Octal" }), el("dd", { class: "is-big", text: oct })),
          el("div", {}, el("dt", { text: "Symbolic" }), el("dd", { class: "is-big", text: sym })),
          el("div", {}, el("dt", { text: "Command" }), el("dd", { class: "is-small", text: `chmod ${oct} file` })),
        );
      }
      [...cbs, ...spec].forEach((c) => c.addEventListener("change", () => draw(false)));
      octIn.addEventListener("input", () => draw(true));
      const roles = ["Owner", "Group", "Public"];
      const perms = ["Read (4)", "Write (2)", "Execute (1)"];
      mount.append(
        ctx.panel("Permissions", el("div", { class: "sx-row" },
          el("label", { class: "sx-field" }, el("span", { text: "Octal" }), octIn),
          ...roles.map((r, ri) => el("div", { class: "sx-field" }, el("span", { text: r }), ...perms.map((p, pi) => el("label", { class: "sx-check" }, cbs[ri * 3 + pi], p)))),
          el("div", { class: "sx-field" }, el("span", { text: "Special" }), ...["Setuid (4)", "Setgid (2)", "Sticky (1)"].map((p, i) => el("label", { class: "sx-check" }, spec[i], p))),
        )),
        err,
        ctx.panel("Result", out),
      );
      draw(false);
      return;
    }

    if (mode === "http") {
      const q = el("input", { type: "search", placeholder: "Filter status code or name (e.g. 404, timeout)…" });
      const tbody = el("tbody");
      const none = el("p", { class: "muted", hidden: true, text: "No status code matches." });
      function draw() {
        const s = q.value.trim().toLowerCase();
        tbody.textContent = "";
        let n = 0;
        for (const [code, name, desc] of HTTP_CODES) {
          if (s && !`${code} ${name} ${desc}`.toLowerCase().includes(s)) continue;
          n++;
          tbody.append(el("tr", {}, el("td", { class: "num", text: String(code) }), el("td", { text: name }), el("td", { text: desc })));
        }
        none.hidden = n > 0;
      }
      q.addEventListener("input", draw);
      mount.append(ctx.panel("Search", q), ctx.panel("Status codes", el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" }, el("thead", {}, el("tr", {}, el("th", { class: "num", text: "Code" }), el("th", { text: "Name" }), el("th", { text: "Meaning" }))), tbody)), none));
      draw();
      return;
    }

    const defaults = {
      base64: "Oxibench runs 100% locally!",
      url: "https://oxibench.dev/tools?from=pdf&to=svg&q=caf%C3%A9%20menu#top",
      utm: "https://example.com/launch?utm_source=twitter&utm_medium=social&fbclid=abc123&id=42",
      entities: "<div class=\"hero\">Oxibench &amp; OxiSuite &copy; 2026</div>",
      encodings: "Oxibench",
      jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJveGliZW5jaCIsImxvY2FsIjp0cnVlLCJleHAiOjE5OTk5OTk5OTl9.signature",
      regex: "oxi pdf merge a.pdf b.pdf -o out.pdf\noxi image resize photo.jpg --width 1280",
      sql: "select id, name, size from files where local = true and size > 10 order by size desc limit 10;",
      minify: ".hero {\n  color: #f27842;\n  padding: 24px;\n}\n",
      cron: "*/15 9-17 * * mon-fri",
      cidr: "192.168.1.42/24",
      base: "255",
    };

    const ta = el("textarea", { value: defaults[mode] || "" });
    const rxIn = el("input", { type: "text", value: "\\b[a-z]+\\.(?:pdf|jpg)\\b" });
    const flagsIn = el("input", { type: "text", class: "sx-w-num", value: "g" });
    const out = el("textarea", { readonly: true });
    const hlBox = el("div", { class: "sx-out sx-out--hl" });
    const msg = el("div", { class: "sx-msg sx-msg--ok" });
    const encDir = sel([["enc", "Text → codes"], ["hex", "Hex → text"], ["bin", "Binary → text"], ["dec", "Decimal → text"], ["oct", "Octal → text"], ["morse", "Morse → text"]]);
    const sqlMode = sel([["format", "Format"], ["minify", "Minify"]]);
    const minMode = sel([["auto", "Auto-detect"], ["css-min", "Minify CSS"], ["css-pretty", "Format CSS"], ["html-min", "Minify HTML"]]);
    const baseSel = sel([["0", "Auto (0x, 0b, 0o prefixes)"], ["10", "Decimal"], ["16", "Hex"], ["2", "Binary"], ["8", "Octal"], ["36", "Base 36"]]);
    const controls = el("div", { class: "sx-row" });
    let decodedBytes = null;
    let fileBytes = null;
    let runId = 0;

    async function run() {
      const my = ++runId;
      try {
        const s = ta.value;
        msg.className = "sx-msg sx-msg--ok";
        if (mode === "base64") {
          decodedBytes = null;
          if (fileBytes) {
            out.value = bytesToB64(fileBytes);
            msg.textContent = `File encoded: ${fileBytes.length} bytes → ${out.value.length} Base64 characters`;
            return;
          }
          const enc = bytesToB64(new TextEncoder().encode(s));
          let decLine = "";
          try {
            decodedBytes = b64ToBytes(s);
            try { decLine = `\n\nDecoded (UTF-8):\n${utf8Strict(decodedBytes)}`; } catch { decLine = `\n\nDecoded: ${decodedBytes.length} binary bytes (not UTF-8 text; use “Download decoded”)`; }
          } catch { decodedBytes = null; }
          out.value = `Encoded:\n${enc}\n\nURL-safe:\n${enc.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}${decLine}`;
          msg.textContent = decodedBytes ? "Input is also valid Base64, so it is decoded too" : "UTF-8 safe Base64";
        } else if (mode === "url") {
          let dec;
          try { dec = decodeURIComponent(s.replace(/\+/g, " ")); } catch { dec = "(not valid percent-encoding)"; }
          const lines = [`Encoded: ${encodeURIComponent(s)}`, `Decoded: ${dec}`];
          try {
            const u = new URL(s.trim());
            lines.push("", `Protocol: ${u.protocol}`, `Host:     ${u.hostname}`, ...(u.port ? [`Port:     ${u.port}`] : []), `Path:     ${decodeURIComponent(u.pathname)}`);
            if (u.username) lines.push(`User:     ${u.username}`);
            const ps = [...u.searchParams];
            if (ps.length) lines.push("Query:", ...ps.map(([k, v]) => `  ${k} = ${v}`));
            if (u.hash) lines.push(`Fragment: ${decodeURIComponent(u.hash.slice(1))}`);
          } catch { /* not a URL: encode/decode only */ }
          out.value = lines.join("\n");
          msg.textContent = "Percent-encoding";
        } else if (mode === "utm") {
          const raw = s.trim();
          new URL(raw); // validates
          const m = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(raw);
          const tracker = /^(?:utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|igsh|ref_src|yclid|twclid|ttclid|li_fat_id|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|vero_conv|_ga|_gl|epik|s_cid|wickedid|rb_clickid)$/i;
          let removed = 0;
          const kept = (m[2] || "").split("&").filter((p) => {
            if (!p) return false;
            let k = p.split("=")[0];
            try { k = decodeURIComponent(k.replace(/\+/g, " ")); } catch { /* keep raw */ }
            if (tracker.test(k)) { removed++; return false; }
            return true;
          });
          out.value = m[1] + (kept.length ? `?${kept.join("&")}` : "") + (m[3] || "");
          msg.textContent = `Removed ${removed} tracking parameter(s)`;
        } else if (mode === "entities") {
          const esc = s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
          const parser = new DOMParser();
          const unesc = s.replace(/&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});?/gi, (ent) => {
            const t = parser.parseFromString(`<!doctype html><body>${ent}`, "text/html").body.textContent;
            return t || ent;
          });
          out.value = `Escaped:\n${esc}\n\nUnescaped:\n${unesc}`;
          msg.textContent = "HTML entities";
        } else if (mode === "encodings") {
          const dir = encDir.value;
          if (dir === "enc") {
            const bytes = new TextEncoder().encode(s);
            const arr = Array.from(bytes);
            const unknown = [...new Set([...s.toUpperCase()].filter((c) => !/\s/.test(c) && !MORSE[c]))];
            const morse = s.trim().toUpperCase().split(/\s+/).filter(Boolean).map((w) => [...w].map((c) => MORSE[c] || "").filter(Boolean).join(" ")).join(" / ");
            out.value = `Hex:\n${arr.map((b) => b.toString(16).padStart(2, "0")).join(" ")}\n\nBinary:\n${arr.map((b) => b.toString(2).padStart(8, "0")).join(" ")}\n\nDecimal:\n${arr.join(" ")}\n\nOctal:\n${arr.map((b) => b.toString(8).padStart(3, "0")).join(" ")}\n\nMorse:\n${morse}${unknown.length ? `\n(no Morse code for: ${unknown.join(" ")})` : ""}`;
            msg.textContent = `${bytes.length} UTF-8 bytes`;
          } else if (dir === "morse") {
            const words = s.trim().split(/\s*(?:\/|\|| {3,}|\n)\s*/).filter(Boolean);
            const bad = [];
            const text = words.map((w) => w.split(/\s+/).map((code) => { const c = MORSE_REV[code.replace(/[·•]/g, ".").replace(/[–—_−]/g, "-")]; if (!c) bad.push(code); return c || "?"; }).join("")).join(" ");
            out.value = text;
            if (bad.length) { msg.className = "sx-msg sx-msg--warn"; msg.textContent = `Unknown Morse sequence(s): ${[...new Set(bad)].slice(0, 8).join(" ")}`; }
            else msg.textContent = "Morse decoded";
          } else {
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
              if (!re.test(t) || v > 255) throw new Error(`"${t}" is not a ${{ 16: "hex", 2: "binary", 10: "decimal", 8: "octal" }[base]} byte (0–255)`);
              return v;
            });
            try { out.value = utf8Strict(new Uint8Array(bytes)); msg.textContent = `${bytes.length} bytes decoded as UTF-8`; }
            catch { out.value = new TextDecoder("latin1").decode(new Uint8Array(bytes)); msg.className = "sx-msg sx-msg--warn"; msg.textContent = "Bytes are not valid UTF-8; shown as Latin-1"; }
          }
        } else if (mode === "jwt") {
          const parts = s.trim().split(".");
          if (parts.length !== 3 && parts.length !== 5) throw new Error("A JWT has three dot-separated parts: header.payload.signature");
          if (parts.length === 5) throw new Error("This is an encrypted JWE token; its payload cannot be read without the key");
          const part = (x, name) => {
            let txt;
            try { txt = utf8Strict(b64ToBytes(x)); } catch { throw new Error(`The ${name} is not Base64url-encoded UTF-8`); }
            try { return JSON.parse(txt); } catch { throw new Error(`The ${name} is not JSON`); }
          };
          const header = part(parts[0], "header"), payload = part(parts[1], "payload");
          const times = {};
          for (const k of ["iat", "nbf", "exp"]) if (typeof payload[k] === "number") times[k] = new Date(payload[k] * 1000).toISOString();
          out.value = JSON.stringify({ header, payload, ...(Object.keys(times).length ? { dates_utc: times } : {}) }, null, 2);
          const expired = typeof payload.exp === "number" && payload.exp * 1000 < Date.now();
          msg.className = `sx-msg ${expired ? "sx-msg--warn" : "sx-msg--ok"}`;
          msg.textContent = `${expired ? "Expired token. " : ""}Decoded locally (signature not verified)`;
        } else if (mode === "regex") {
          const flags = flagsIn.value.trim();
          if (!/^[dgimsuyv]*$/.test(flags) || new Set(flags).size !== flags.length) throw new Error("Flags may be d g i m s u v y, each once");
          new RegExp(rxIn.value, flags); // syntax check with a clear message
          msg.textContent = "Testing…";
          const res = await runRegexSafely(rxIn.value, flags, s, 1500);
          if (my !== runId) return;
          if (res.err) throw new Error(res.err);
          hlBox.textContent = "";
          let last = 0;
          const list = flags.includes("g") ? res.ok : res.ok.slice(0, 1);
          for (const [idx, len] of list) {
            if (idx > last) hlBox.append(document.createTextNode(s.slice(last, idx)));
            if (len) hlBox.append(el("mark", { text: s.slice(idx, idx + len) }));
            last = idx + len;
          }
          if (last < s.length) hlBox.append(document.createTextNode(s.slice(last)));
          // Capture-group names in order, read from the pattern (skipping escapes and [...] classes).
          const names = [];
          for (let k = 0, inCls = false; k < rxIn.value.length; k++) {
            const ch = rxIn.value[k];
            if (ch === "\\") { k++; continue; }
            if (inCls) { if (ch === "]") inCls = false; continue; }
            if (ch === "[") { inCls = true; continue; }
            if (ch !== "(") continue;
            if (rxIn.value[k + 1] !== "?") names.push(null);
            else { const nm = /^\?<([A-Za-z_$][\w$]*)>/.exec(rxIn.value.slice(k + 1, k + 80)); if (nm) names.push(nm[1]); }
          }
          const groups = list.filter((r) => r[2].length).slice(0, 20).map((r, i) => `#${i + 1}: ${r[2].map((g, k) => `$${k + 1}${names[k] ? `<${names[k]}>` : ""}=${g === null ? "∅" : JSON.stringify(g)}`).join(" ")}`);
          out.value = groups.join("\n");
          msg.className = "sx-msg sx-msg--ok";
          msg.textContent = `${list.length}${list.length >= 10000 ? "+" : ""} match(es)${groups.length ? ` · groups: ${groups[0]}${groups.length > 1 ? " …" : ""}` : ""}`;
        } else if (mode === "sql") {
          out.value = formatSql(s, sqlMode.value === "minify");
          msg.textContent = sqlMode.value === "minify" ? `${s.length} → ${out.value.length} chars` : "Formatted SQL";
        } else if (mode === "minify") {
          let kind = minMode.value;
          if (kind === "auto") kind = /^\s*</.test(s) ? "html-min" : "css-min";
          out.value = kind === "html-min" ? minifyHtml(s) : kind === "css-pretty" ? beautifyCss(s) : minifyCss(s);
          msg.textContent = `${kind === "html-min" ? "HTML" : "CSS"}: ${s.length} → ${out.value.length} chars`;
        } else if (mode === "cron") {
          const c = parseCron(s);
          const next = cronNext(c, new Date(), 5);
          const fmt = (d) => d.toLocaleString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
          out.value = `${describeCron(c)}\n\nNext runs (your local time):\n${next.length ? next.map(fmt).join("\n") : "none in the next 5 years"}\n\nMinute: ${c.fields[0]}\nHour: ${c.fields[1]}\nDay of month: ${c.fields[2]}\nMonth: ${c.fields[3]}\nDay of week: ${c.fields[4]}`;
          msg.textContent = describeCron(c);
        } else if (mode === "cidr") {
          const m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\s*\/\s*(\d{1,2}))?\s*$/.exec(s);
          if (!m) throw new Error("Enter an IPv4 address with an optional prefix, e.g. 192.168.1.42/24");
          const octs = m.slice(1, 5).map(Number);
          if (octs.some((n) => n > 255)) throw new Error("Each IPv4 part must be 0–255");
          const p = m[5] === undefined ? 32 : Number(m[5]);
          if (p > 32) throw new Error("The prefix length must be 0–32");
          const ip = ((octs[0] << 24) | (octs[1] << 16) | (octs[2] << 8) | octs[3]) >>> 0;
          const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
          const net = (ip & mask) >>> 0;
          const bcast = (net | (~mask >>> 0)) >>> 0;
          const f = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
          const total = 2 ** (32 - p);
          const first = p >= 31 ? net : net + 1, last = p >= 31 ? bcast : bcast - 1;
          const usable = p === 32 ? 1 : p === 31 ? 2 : total - 2;
          const priv = (octs[0] === 10) || (octs[0] === 172 && octs[1] >= 16 && octs[1] <= 31) || (octs[0] === 192 && octs[1] === 168);
          out.value = `Address:   ${f(ip)}/${p}\nNetwork:   ${f(net)}/${p}\nNetmask:   ${f(mask)}\nWildcard:  ${f(~mask >>> 0)}\nBroadcast: ${p >= 31 ? "n/a" : f(bcast)}\nFirst host: ${f(first)}\nLast host:  ${f(last)}\nUsable hosts: ${usable.toLocaleString("en-US")}\nTotal addresses: ${total.toLocaleString("en-US")}\nScope: ${priv ? "private (RFC 1918)" : octs[0] === 127 ? "loopback" : octs[0] === 169 && octs[1] === 254 ? "link-local" : octs[0] >= 224 && octs[0] <= 239 ? "multicast" : "public"}`;
          msg.textContent = `/${p} subnet`;
        } else if (mode === "base") {
          const n = parseBig(s, Number(baseSel.value));
          const sign = n < 0n ? "-" : "";
          const a = n < 0n ? -n : n;
          out.value = `Decimal: ${n.toString(10)}\nHex:     ${sign}0x${a.toString(16).toUpperCase()}\nBinary:  ${sign}0b${a.toString(2)}\nOctal:   ${sign}0o${a.toString(8)}\nBase 36: ${sign}${a.toString(36).toUpperCase()}`;
          msg.textContent = "Arbitrary-precision BigInt conversion";
        }
      } catch (err) {
        if (my !== runId) return;
        if (mode === "regex") hlBox.textContent = "";
        else out.value = "";
        msg.className = "sx-msg sx-msg--err";
        msg.textContent = err.message || String(err);
      }
    }

    ta.addEventListener("input", () => { fileBytes = null; run(); });
    [rxIn, flagsIn, encDir, sqlMode, minMode, baseSel].forEach((n) => n.addEventListener("input", run));
    if (mode === "regex") controls.append(el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Pattern" }), rxIn), el("label", { class: "sx-field" }, el("span", { text: "Flags" }), flagsIn));
    if (mode === "encodings") controls.append(el("label", { class: "sx-field" }, el("span", { text: "Direction" }), encDir));
    if (mode === "sql") controls.append(el("label", { class: "sx-field" }, el("span", { text: "Action" }), sqlMode));
    if (mode === "minify") controls.append(el("label", { class: "sx-field" }, el("span", { text: "Action" }), minMode));
    if (mode === "base") controls.append(el("label", { class: "sx-field" }, el("span", { text: "Input base" }), baseSel));
    const b64Extras = mode === "base64" ? [
      ctx.fileDrop({ label: "Or drop a file to Base64-encode it", onFiles: async (fs) => { fileBytes = new Uint8Array(await fs[0].arrayBuffer()); run(); } }),
    ] : [];
    mount.append(
      controls.childNodes.length ? ctx.panel(mode === "regex" ? "Pattern" : "Options", controls) : null,
      el("div", { class: "sx-split" },
        ctx.panel("Input", ta, ...b64Extras),
        ctx.panel("Result", mode === "regex" ? hlBox : out, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(mode === "regex" ? hlBox.textContent : out.value) }),
          mode === "base64" ? el("button", { type: "button", class: "btn btn--ghost", text: "Download decoded", onClick: () => { if (decodedBytes) ctx.download(decodedBytes, "decoded.bin"); else ctx.toast("The input is not valid Base64"); } }) : null,
        )),
      ),
      mode === "regex" ? ctx.panel("Capture groups", out) : null,
      msg,
    );
    run();
  };

  /* ------------------------------------------------ DESIGN & COLOR ENGINE */
  function hexToRgb(hex) {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  }
  const rgbToHex = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
  function relLum([r, g, b]) {
    const f = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function contrastRatio(a, b) {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? ((b - r) / d + 2) : ((r - g) / d + 4);
      h *= 60;
    }
    return [Math.round(h) % 360, Math.round(s * 100), Math.round(l * 100)];
  }
  function hslToRgb(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }
  function rgbToOklch([r, g, b]) {
    const lin = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const Bv = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const C = Math.hypot(A, Bv);
    let H = (Math.atan2(Bv, A) * 180) / Math.PI;
    if (H < 0) H += 360;
    return [L, C, C < 0.0001 ? 0 : H];
  }
  // Any CSS colour → [r, g, b] using the browser's own parser (no network, no DOM insertion).
  let colorCtx = null;
  function parseCssColor(text) {
    const t = String(text || "").trim();
    if (/^#?[0-9a-f]{3}$|^#?[0-9a-f]{6}$/i.test(t)) return hexToRgb(t);
    if (!colorCtx) colorCtx = document.createElement("canvas").getContext("2d");
    colorCtx.fillStyle = "#010203";
    colorCtx.fillStyle = t;
    const v = colorCtx.fillStyle;
    if (v === "#010203" && !/^(?:#010203|rgb\(\s*1\s*,\s*2\s*,\s*3\s*\))$/i.test(t)) return null;
    if (v.startsWith("#")) return hexToRgb(v);
    const m = /rgba?\(([^)]+)\)/.exec(v);
    return m ? m[1].split(",").slice(0, 3).map((x) => Math.round(Number(x))) : null;
  }
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  E.design = function runDesign(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "color";
    const { el } = ctx;
    const num = (v, min, max, step) => el("input", { type: "number", class: "sx-w-num", value: String(v), min: String(min), max: String(max), step: String(step || 1) });
    const field = (label, input) => el("label", { class: "sx-field" }, el("span", { text: label }), input);
    // A colour picker paired with a text box that accepts any CSS colour.
    function colorField(label, initial, onChange) {
      const pick = el("input", { type: "color", value: initial });
      const txt = el("input", { type: "text", class: "sx-w-num", value: initial, spellcheck: "false", style: { width: "9em" } });
      const api = { rgb: hexToRgb(initial), hex: initial, valid: true };
      pick.addEventListener("input", () => { txt.value = pick.value; api.rgb = hexToRgb(pick.value); api.hex = pick.value; api.valid = true; txt.removeAttribute("aria-invalid"); onChange(); });
      txt.addEventListener("input", () => {
        const rgb = parseCssColor(txt.value);
        api.valid = Boolean(rgb);
        if (rgb) { api.rgb = rgb; api.hex = rgbToHex(rgb); pick.value = api.hex; txt.removeAttribute("aria-invalid"); }
        else txt.setAttribute("aria-invalid", "true");
        onChange();
      });
      api.node = el("label", { class: "sx-field" }, el("span", { text: label }), el("div", { class: "sx-row", style: { gap: "6px", alignItems: "center" } }, pick, txt));
      return api;
    }
    const errMsg = el("div", { class: "sx-msg sx-msg--err", hidden: true });
    const setErr = (t) => { errMsg.hidden = !t; errMsg.textContent = t || ""; };

    if (mode === "contrast") {
      const demo = el("div", { class: "sx-demo", text: "Oxibench Graphite & Oxide Copper — Aa Bb Cc" });
      const kv = el("dl", { class: "sx-kv" });
      const fg = colorField("Text color", "#f27842", run);
      const bg = colorField("Background", "#0b0c0f", run);
      function run() {
        if (!fg.valid || !bg.valid) { kv.textContent = ""; setErr("Enter a valid CSS color (e.g. #336699, rgb(10 20 30), teal)."); return; }
        setErr("");
        const ratio = contrastRatio(fg.rgb, bg.rgb);
        const shown = Math.floor(ratio * 100) / 100;
        demo.style.background = bg.hex;
        demo.style.color = fg.hex;
        demo.style.fontSize = "22px";
        demo.style.fontWeight = "600";
        const row = (k, need) => el("div", {}, el("dt", { text: k }), el("dd", { text: ratio >= need ? `PASS (≥ ${need})` : `FAIL (needs ${need})` }));
        kv.textContent = "";
        kv.append(
          el("div", {}, el("dt", { text: "Contrast ratio" }), el("dd", { class: "is-big", text: `${shown.toFixed(2)}:1` })),
          row("AA normal text", 4.5), row("AA large text", 3), row("AAA normal text", 7), row("AAA large text", 4.5), row("UI components (1.4.11)", 3),
        );
      }
      mount.append(
        ctx.panel("Pick colors", el("div", { class: "sx-row" }, fg.node, bg.node,
          el("button", { type: "button", class: "btn btn--ghost", text: "Swap", onClick: () => { const f = fg.hex, b = bg.hex; for (const [api, v] of [[fg, b], [bg, f]]) { const [pick, txt] = api.node.querySelectorAll("input"); pick.value = v; txt.value = v; api.rgb = hexToRgb(v); api.hex = v; api.valid = true; } run(); } }))),
        errMsg,
        ctx.panel("Preview & WCAG 2.1 score", demo, el("div", { style: { marginTop: "12px" } }, kv)),
      );
      run();
      return;
    }

    if (mode === "gradient" || mode === "shadow" || mode === "glass") {
      const demo = el("div", { class: "sx-demo" });
      const cssOut = el("pre", { class: "sx-out" });
      const controls = el("div", { class: "sx-row" });
      const inputs = [];
      const add = (label, input) => { inputs.push(input); controls.append(field(label, input)); return input; };
      let run;
      if (mode === "gradient") {
        const c1 = colorField("Color 1", "#e8622b", () => run());
        const c2 = colorField("Color 2", "#17191d", () => run());
        controls.append(c1.node, c2.node);
        const type = add("Type", el("select", {}, ...[["linear", "Linear"], ["radial", "Radial"], ["conic", "Conic"]].map(([v, t]) => el("option", { value: v, text: t }))));
        const ang = add("Angle (°)", num(135, 0, 360));
        run = () => {
          const a = Math.round(Number(ang.value) || 0) % 360;
          const css = type.value === "linear" ? `background: linear-gradient(${a}deg, ${c1.hex}, ${c2.hex});`
            : type.value === "radial" ? `background: radial-gradient(circle at center, ${c1.hex}, ${c2.hex});`
              : `background: conic-gradient(from ${a}deg at 50% 50%, ${c1.hex}, ${c2.hex}, ${c1.hex});`;
          demo.style.cssText = css;
          cssOut.textContent = css;
        };
      } else if (mode === "shadow") {
        const col = colorField("Shadow color", "#000000", () => run());
        controls.append(col.node);
        const x = add("Offset X (px)", num(0, -100, 100));
        const y = add("Offset Y (px)", num(12, -100, 100));
        const blur = add("Blur (px)", num(32, 0, 200));
        const spread = add("Spread (px)", num(-6, -100, 100));
        const op = add("Opacity (%)", num(35, 0, 100));
        const layers = add("Layers", num(2, 1, 4));
        const inset = el("input", { type: "checkbox" });
        inputs.push(inset);
        controls.append(el("label", { class: "sx-check" }, inset, "Inset"));
        run = () => {
          const n = Math.min(4, Math.max(1, Math.round(Number(layers.value) || 1)));
          const [r, g, b] = col.rgb;
          const parts = [];
          for (let i = n; i >= 1; i--) {
            const f = i / n;
            const alpha = Math.max(0, Math.min(1, (Number(op.value) || 0) / 100)) / Math.sqrt(n);
            parts.push(`${inset.checked ? "inset " : ""}${Math.round((Number(x.value) || 0) * f)}px ${Math.round((Number(y.value) || 0) * f)}px ${Math.round((Number(blur.value) || 0) * f)}px ${Math.round((Number(spread.value) || 0) * f)}px rgba(${r}, ${g}, ${b}, ${Math.min(1, alpha).toFixed(2)})`);
          }
          const value = parts.join(",\n            ");
          demo.style.background = "var(--bg-elevated)";
          demo.style.boxShadow = parts.join(", ");
          cssOut.textContent = `box-shadow: ${value};`;
        };
      } else {
        const tint = colorField("Tint", "#ffffff", () => run());
        controls.append(tint.node);
        const blur = add("Blur (px)", num(12, 0, 60));
        const op = add("Tint opacity (%)", num(12, 0, 100));
        const bop = add("Border opacity (%)", num(18, 0, 100));
        run = () => {
          const [r, g, b] = tint.rgb;
          const bl = Math.max(0, Number(blur.value) || 0);
          const css = `background: rgba(${r}, ${g}, ${b}, ${((Number(op.value) || 0) / 100).toFixed(2)});\nbackdrop-filter: blur(${bl}px);\n-webkit-backdrop-filter: blur(${bl}px);\nborder: 1px solid rgba(${r}, ${g}, ${b}, ${((Number(bop.value) || 0) / 100).toFixed(2)});\nborder-radius: 16px;`;
          const glass = el("div", { style: { padding: "22px", borderRadius: "16px", background: `rgba(${r}, ${g}, ${b}, ${((Number(op.value) || 0) / 100).toFixed(2)})`, border: `1px solid rgba(${r}, ${g}, ${b}, ${((Number(bop.value) || 0) / 100).toFixed(2)})`, backdropFilter: `blur(${bl}px)`, webkitBackdropFilter: `blur(${bl}px)` }, text: "Frosted glass" });
          demo.textContent = "";
          demo.style.background = "linear-gradient(135deg, #e8622b, #3b82f6)";
          demo.style.padding = "28px";
          demo.append(glass);
          cssOut.textContent = css;
        };
      }
      inputs.forEach((n) => n.addEventListener("input", () => run()));
      mount.append(
        ctx.panel("Controls", controls),
        ctx.panel("Preview & CSS", demo, el("div", { style: { marginTop: "12px" } }, cssOut), el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy CSS", onClick: () => ctx.copy(cssOut.textContent) }),
        )),
      );
      run();
      return;
    }

    if (mode === "pxrem") {
      const pxIn = num(24, -10000, 10000, "any");
      const remIn = num(1.5, -1000, 1000, "any");
      const rootIn = num(16, 1, 1000, "any");
      const out = el("pre", { class: "sx-out" });
      const trim = (n) => String(Number(n.toFixed(4)));
      function draw(from) {
        const r = Number(rootIn.value);
        if (!(r > 0)) { setErr("The root font size must be greater than 0."); return; }
        setErr("");
        if (from === "rem") { const rem = Number(remIn.value); if (Number.isFinite(rem) && remIn.value !== "") pxIn.value = trim(rem * r); }
        else { const px = Number(pxIn.value); if (Number.isFinite(px) && pxIn.value !== "") remIn.value = trim(px / r); }
        const px = Number(pxIn.value) || 0;
        out.textContent = `${trim(px)}px = ${trim(px / r)}rem  (root ${trim(r)}px)\n\n${[8, 12, 14, 16, 20, 24, 32, 48].map((p) => `${String(p).padStart(2)}px = ${trim(p / r)}rem`).join("\n")}`;
      }
      pxIn.addEventListener("input", () => draw("px"));
      remIn.addEventListener("input", () => draw("rem"));
      rootIn.addEventListener("input", () => draw("px"));
      mount.append(ctx.panel("Values", el("div", { class: "sx-row" }, field("Pixels (px)", pxIn), field("Rem", remIn), field("Root font size (px)", rootIn))), errMsg,
        ctx.panel("CSS", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.textContent) }))));
      draw("px");
      return;
    }

    if (mode === "clamp") {
      const minS = num(18, 1, 1000, "any"), maxS = num(32, 1, 1000, "any");
      const minV = num(375, 100, 10000), maxV = num(1440, 100, 10000), root = num(16, 1, 100, "any");
      const out = el("pre", { class: "sx-out" });
      const t = (n) => String(Number(n.toFixed(4)));
      function draw() {
        const a = Number(minS.value), b = Number(maxS.value), va = Number(minV.value), vb = Number(maxV.value), r = Number(root.value);
        if (![a, b, va, vb, r].every((n) => Number.isFinite(n) && n > 0)) { setErr("All values must be positive numbers."); out.textContent = ""; return; }
        if (vb <= va) { setErr("The maximum viewport must be wider than the minimum viewport."); out.textContent = ""; return; }
        setErr("");
        const slope = (b - a) / (vb - va);
        const intercept = a - slope * va;
        const lo = Math.min(a, b), hi = Math.max(a, b);
        out.textContent = `font-size: clamp(${t(lo / r)}rem, ${t(intercept / r)}rem + ${t(slope * 100)}vw, ${t(hi / r)}rem);\n\n/* ${t(a)}px at ${va}px wide → ${t(b)}px at ${vb}px wide */`;
      }
      [minS, maxS, minV, maxV, root].forEach((n) => n.addEventListener("input", draw));
      mount.append(ctx.panel("Fluid size", el("div", { class: "sx-row" }, field("Min size (px)", minS), field("Max size (px)", maxS), field("Min viewport (px)", minV), field("Max viewport (px)", maxV), field("Root (px)", root))), errMsg,
        ctx.panel("CSS", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.textContent.split("\n")[0]) }))));
      draw();
      return;
    }

    if (mode === "svg") {
      const ta = el("textarea", { value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="120" height="120">\n  <!-- Oxibench bevel mark -->\n  <path fill="#f27842" d="M3 13H13V15H3Z"/>\n  <path fill="#f2f3f5" fill-rule="evenodd" d="M5.5 1H10.5L13 3.5V8.5L10.5 11H5.5L3 8.5V3.5ZM6.33 3L5 4.33V7.67L6.33 9H9.67L11 7.67V4.33L9.67 3Z"/>\n</svg>` });
      const out = el("textarea", { readonly: true });
      const img = el("img", { alt: "Sandboxed SVG preview" });
      const info = el("div", { class: "sx-msg sx-msg--ok" });
      let blobUrl = null;
      const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };
      ctx.onCleanup(() => { img.removeAttribute("src"); deferRevoke(blobUrl); blobUrl = null; });
      img.onerror = () => { if (img.getAttribute("src")) { info.className = "sx-msg sx-msg--err"; info.textContent = "The browser could not render this SVG."; } };
      function run() {
        const src = ta.value;
        const doc = new DOMParser().parseFromString(src, "image/svg+xml");
        const rootEl = doc.documentElement;
        if (doc.getElementsByTagName("parsererror").length || !rootEl || rootEl.localName !== "svg") {
          out.value = "";
          img.removeAttribute("src");
          info.className = "sx-msg sx-msg--err";
          info.textContent = !src.trim() ? "Paste or drop an SVG." : "This is not well-formed SVG XML.";
          return;
        }
        const min = src
          .replace(/<\?xml[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>/gi, "").replace(/<!--[\s\S]*?-->/g, "")
          .replace(/<metadata[\s\S]*?<\/metadata>/gi, "").replace(/<(sodipodi|inkscape):[\w-]+\b[^>]*?(?:\/>|>[\s\S]*?<\/\1:[\w-]+>)/g, "")
          .replace(/\s(?:sodipodi|inkscape):[\w-]+="[^"]*"/g, "").replace(/\sxmlns:(?:sodipodi|inkscape)="[^"]*"/g, "")
          .replace(/>\s+</g, "><").replace(/\s{2,}/g, " ").replace(/\s+(\/?>)/g, "$1").trim();
        out.value = min;
        const before = new TextEncoder().encode(src).length, after = new TextEncoder().encode(min).length;
        info.className = "sx-msg sx-msg--ok";
        info.textContent = `${before} → ${after} bytes (${before ? Math.round((1 - after / before) * 100) : 0}% smaller). ${/<script|\son\w+\s*=|javascript:/i.test(src) ? "Contains script or event handlers; they never run in this preview." : ""}`;
        deferRevoke(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([min], { type: "image/svg+xml" }));
        img.src = blobUrl;
      }
      ta.addEventListener("input", run);
      mount.append(
        ctx.panel("Open an SVG", ctx.fileDrop({ accept: ".svg,image/svg+xml", label: "Drop an .svg file or paste below", onFiles: async (fs) => { ta.value = await fs[0].text(); run(); } })),
        el("div", { class: "sx-split" }, ctx.panel("SVG source", ta), ctx.panel("Optimized SVG", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Download", onClick: () => { if (out.value) ctx.download(out.value, "optimized.svg", "image/svg+xml"); } }),
        ))),
        info,
        ctx.panel("Sandboxed preview", el("div", { class: "sx-preview__box" }, img)),
      );
      if (ctx.file) ctx.file.text().then((t) => { ta.value = t; run(); });
      else run();
      return;
    }

    // color / harmony / shades
    const kv = el("dl", { class: "sx-kv" });
    const sw = el("div", {});
    const cssOut = el("pre", { class: "sx-out" });
    const base = colorField("Color", "#e8622b", run);
    const swatch = (hex, label) => el("button", { type: "button", class: "sx-swatch", onClick: () => ctx.copy(hex) },
      el("i", { style: { background: hex } }),
      el("span", { text: label ? `${label} ${hex}` : hex }),
    );
    function run() {
      if (!base.valid) { setErr("Enter a valid CSS color (e.g. #336699, rgb(10 20 30), teal)."); return; }
      setErr("");
      const rgb = base.rgb;
      const [h, s, l] = rgbToHsl(rgb);
      const [L, C, H] = rgbToOklch(rgb);
      kv.textContent = "";
      kv.append(
        el("div", {}, el("dt", { text: "HEX" }), el("dd", { text: rgbToHex(rgb).toUpperCase() })),
        el("div", {}, el("dt", { text: "RGB" }), el("dd", { text: `rgb(${rgb.join(", ")})` })),
        el("div", {}, el("dt", { text: "HSL" }), el("dd", { text: `hsl(${h} ${s}% ${l}%)` })),
        el("div", {}, el("dt", { text: "OKLCH" }), el("dd", { text: `oklch(${(L * 100).toFixed(2)}% ${C.toFixed(4)} ${H.toFixed(2)})` })),
      );
      sw.textContent = "";
      cssOut.textContent = "";
      if (mode === "shades") {
        const steps = [[50, 0.95], [100, 0.9], [200, 0.75], [300, 0.6], [400, 0.3], [500, 0], [600, -0.15], [700, -0.3], [800, -0.45], [900, -0.6], [950, -0.75]];
        const list = steps.map(([k, t]) => [k, rgbToHex(t >= 0 ? mix(rgb, [255, 255, 255], t) : mix(rgb, [0, 0, 0], -t))]);
        sw.append(el("div", { class: "sx-swatches" }, ...list.map(([k, hex]) => swatch(hex, String(k)))));
        cssOut.textContent = `:root {\n${list.map(([k, hex]) => `  --color-${k}: ${hex};`).join("\n")}\n}`;
      } else if (mode === "harmony") {
        const rot = (d) => rgbToHex(hslToRgb((h + d + 360) % 360, s, l));
        const groups = [["Complementary", [0, 180]], ["Analogous", [-30, 0, 30]], ["Split complementary", [0, 150, 210]], ["Triadic", [0, 120, 240]], ["Tetradic (square)", [0, 90, 180, 270]]];
        for (const [name, ds] of groups) {
          sw.append(el("p", { class: "label", style: { margin: "10px 0 4px" }, text: name }), el("div", { class: "sx-swatches" }, ...ds.map((d) => swatch(d === 0 ? rgbToHex(rgb) : rot(d)))));
        }
        cssOut.textContent = groups.map(([name, ds]) => `/* ${name} */ ${ds.map((d) => (d === 0 ? rgbToHex(rgb) : rot(d))).join(", ")}`).join("\n");
      }
    }
    mount.append(
      ctx.panel("Pick base color", el("div", { class: "sx-row" }, base.node)),
      errMsg,
      ctx.panel("Values", kv),
      mode === "color" ? null : ctx.panel(mode === "shades" ? "Tints & shades 50–950 (click to copy)" : "Harmonies (click to copy)", sw),
      mode === "color" ? null : ctx.panel(mode === "shades" ? "CSS variables" : "CSS", cssOut, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
        el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(cssOut.textContent) }))),
    );
    run();
  };

  /* ------------------------------------------------ CALCULATORS & UTILITIES */
  const UNITS = {
    Length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254, nmi: 1852 },
    Weight: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125, st: 6.35029318 },
    Temperature: { "°C": "C", "°F": "F", K: "K" },
    Speed: { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704, kn: 1852 / 3600, "ft/s": 0.3048 },
    Area: { "m²": 1, "km²": 1e6, "cm²": 1e-4, ha: 1e4, acre: 4046.8564224, "ft²": 0.09290304, "in²": 0.00064516, "mi²": 2589988.110336 },
    Volume: { L: 1, mL: 0.001, "m³": 1000, "US gal": 3.785411784, "UK gal": 4.54609, "US cup": 0.2365882365, "US fl oz": 0.0295735295625, tbsp: 0.01478676478125, tsp: 0.00492892159375 },
  };
  function convertUnit(cat, v, from, to) {
    if (cat !== "Temperature") return (v * UNITS[cat][from]) / UNITS[cat][to];
    const k = from === "°C" ? v + 273.15 : from === "°F" ? (v - 32) * (5 / 9) + 273.15 : v;
    return to === "°C" ? k - 273.15 : to === "°F" ? (k - 273.15) * 1.8 + 32 : k;
  }
  const fmtNum = (n, d = 6) => (Number.isFinite(n) ? (Math.abs(n) >= 1e15 || (Math.abs(n) < 1e-6 && n !== 0) ? n.toExponential(4) : Number(n.toFixed(d)).toLocaleString("en-US", { maximumFractionDigits: d })) : "—");

  E.calc = function runCalc(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "units";
    const { el } = ctx;
    const sel = (pairs, value) => { const s = el("select", {}, ...pairs.map(([v, t]) => el("option", { value: v, text: t }))); if (value !== undefined) s.value = value; return s; };
    const field = (label, input, grow) => el("label", { class: `sx-field${grow ? " sx-field--grow" : ""}` }, el("span", { text: label }), input);
    const kv = el("dl", { class: "sx-kv" });
    const err = el("div", { class: "sx-msg sx-msg--err", hidden: true });
    const add = (k, v) => kv.append(el("div", {}, el("dt", { text: k }), el("dd", { text: String(v) })));
    const fail = (t) => { kv.textContent = ""; err.hidden = false; err.textContent = t; };
    const okay = () => { kv.textContent = ""; err.hidden = true; };
    const numIn = (v, extra) => el("input", Object.assign({ type: "number", value: String(v), step: "any" }, extra || {}));
    const pad2 = (n) => String(n).padStart(2, "0");
    const dateStr = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    const parseDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ""); if (!m) return null; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return d.getUTCDate() === +m[3] ? d : null; };

    if (mode === "timer") {
      let running = false, elapsed = 0, id = null, last = 0, laps = [];
      let pomo = null; // { phase: "focus" | "break", left }
      const disp = el("div", { class: "sx-big", text: "00:00.0" });
      const phaseEl = el("p", { class: "muted", style: { textAlign: "center" }, text: "Stopwatch" });
      const lapList = el("ol", { class: "sx-files" });
      const modeSel = sel([["sw", "Stopwatch"], ["pomo", "Pomodoro 25 / 5"]]);
      const fmt = (ms) => {
        const t = Math.max(0, ms);
        const s = Math.floor(t / 1000);
        const h = Math.floor(s / 3600);
        return `${h ? `${h}:` : ""}${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}.${Math.floor((t % 1000) / 100)}`;
      };
      const show = () => { disp.textContent = pomo ? fmt(pomo.left).replace(/\.\d$/, "") : fmt(elapsed); };
      const tick = () => {
        const now = performance.now();
        const dt = now - last; last = now;
        if (pomo) {
          pomo.left -= dt;
          if (pomo.left <= 0) {
            ctx.sound("success");
            pomo = pomo.phase === "focus" ? { phase: "break", left: 5 * 60000 } : { phase: "focus", left: 25 * 60000 };
            phaseEl.textContent = pomo.phase === "focus" ? "Focus — 25 minutes" : "Break — 5 minutes";
          }
        } else elapsed += dt;
        show();
      };
      const stop = () => { running = false; if (id) clearInterval(id); id = null; };
      const reset = () => {
        stop(); elapsed = 0; laps = []; lapList.textContent = "";
        pomo = modeSel.value === "pomo" ? { phase: "focus", left: 25 * 60000 } : null;
        phaseEl.textContent = pomo ? "Focus — 25 minutes" : "Stopwatch";
        lapBtn.disabled = Boolean(pomo);
        show();
      };
      ctx.onCleanup(stop);
      const lapBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Lap", onClick: () => {
        if (pomo || !elapsed) return;
        const prev = laps.length ? laps[laps.length - 1] : 0;
        laps.push(elapsed);
        lapList.append(el("li", {}, el("span", { text: `Lap ${laps.length}` }), el("span", { class: "muted", text: `${fmt(elapsed - prev)} (total ${fmt(elapsed)})` })));
      } });
      modeSel.addEventListener("input", reset);
      mount.append(ctx.panel("Stopwatch / Focus timer",
        el("div", { class: "sx-row", style: { justifyContent: "center" } }, field("Mode", modeSel)),
        disp, phaseEl,
        el("div", { class: "sx-btns", style: { justifyContent: "center" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Start / Pause", onClick: () => {
            if (running) stop();
            else { running = true; last = performance.now(); id = setInterval(tick, 100); }
          } }),
          lapBtn,
          el("button", { type: "button", class: "btn btn--ghost", text: "Reset", onClick: reset }),
        ),
        lapList,
      ));
      reset();
      return;
    }

    if (mode === "random") {
      const ta = el("textarea", { value: "Alice\nBob\nCharlie\nDana\nEli" });
      const out = el("div", { class: "sx-big", text: "Click to roll" });
      const dieSel = sel([["4", "d4"], ["6", "d6"], ["8", "d8"], ["10", "d10"], ["12", "d12"], ["20", "d20"], ["100", "d100"]], "20");
      const nDice = el("input", { type: "number", class: "sx-w-num", min: "1", max: "100", value: "1" });
      mount.append(
        ctx.panel("Choices (one per line)", ta),
        ctx.panel("Dice", el("div", { class: "sx-row" }, field("Die", dieSel), field("How many", nDice))),
        ctx.panel("Result", out, el("div", { class: "sx-btns", style: { justifyContent: "center" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Pick random", onClick: () => { const items = ta.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean); out.textContent = items.length ? items[randInt(items.length)] : "Add at least one choice"; ctx.sound("success"); } }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Roll dice", onClick: () => {
            const sides = Number(dieSel.value), n = Math.min(100, Math.max(1, Math.floor(Number(nDice.value) || 1)));
            const rolls = Array.from({ length: n }, () => randInt(sides) + 1);
            out.textContent = n === 1 ? `d${sides} → ${rolls[0]}` : `${n}d${sides} → ${rolls.join(" + ")} = ${rolls.reduce((a, b) => a + b, 0)}`;
            ctx.sound("click");
          } }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Flip coin", onClick: () => { out.textContent = randInt(2) ? "Heads" : "Tails"; ctx.sound("click"); } }),
        )),
      );
      return;
    }

    const row = el("div", { class: "sx-row" });
    let run = () => {};
    const inputs = [];
    const reg = (...ns) => { inputs.push(...ns); return ns[0]; };

    if (mode === "units") {
      const cat = reg(sel(Object.keys(UNITS).map((k) => [k, k])));
      const v = reg(numIn(100));
      const from = reg(el("select")), to = reg(el("select"));
      const fill = () => {
        const keys = Object.keys(UNITS[cat.value]);
        for (const s of [from, to]) { s.textContent = ""; keys.forEach((k) => s.append(el("option", { value: k, text: k }))); }
        to.value = keys[Math.min(keys.length - 1, cat.value === "Length" ? 4 : 1)];
      };
      cat.addEventListener("input", fill);
      fill();
      row.append(field("Category", cat), field("Value", v, true), field("From", from), field("To", to));
      run = () => {
        const x = Number(v.value);
        if (v.value === "" || !Number.isFinite(x)) return fail("Enter a number.");
        if (cat.value === "Temperature" && convertUnit("Temperature", x, from.value, "K") < 0) return fail("That is below absolute zero.");
        okay();
        add(`${fmtNum(x)} ${from.value} =`, `${fmtNum(convertUnit(cat.value, x, from.value, to.value))} ${to.value}`);
        for (const u of Object.keys(UNITS[cat.value])) if (u !== from.value && u !== to.value) add(u, fmtNum(convertUnit(cat.value, x, from.value, u)));
      };
    } else if (mode === "bytes") {
      const v = reg(numIn(30.1, { min: "0" }));
      const unit = reg(sel([["1", "B"], ["1e3", "KB"], ["1e6", "MB"], ["1e9", "GB"], ["1e12", "TB"], ["1024", "KiB"], ["1048576", "MiB"], ["1073741824", "GiB"], ["1099511627776", "TiB"]], "1048576"));
      row.append(field("Value", v, true), field("Unit", unit));
      run = () => {
        const x = Number(v.value);
        if (v.value === "" || !Number.isFinite(x) || x < 0) return fail("Enter a size of 0 or more.");
        okay();
        const bytes = x * Number(unit.value);
        add("Bytes", Number.isSafeInteger(Math.round(bytes)) ? Math.round(bytes).toLocaleString("en-US") : bytes.toExponential(6));
        for (const [name, f] of [["KB", 1e3], ["MB", 1e6], ["GB", 1e9], ["TB", 1e12], ["KiB", 1024], ["MiB", 1048576], ["GiB", 1073741824], ["TiB", 1099511627776]]) add(name, fmtNum(bytes / f, 4));
      };
    } else if (mode === "timestamp") {
      const v = reg(el("input", { type: "text", inputmode: "numeric", value: String(Math.floor(Date.now() / 1000)) }));
      const dt = reg(el("input", { type: "datetime-local", step: "1" }));
      const zone = reg(sel([["local", "Your local time"], ["utc", "UTC"]]));
      const nowEl = el("p", { class: "muted" });
      const nowTick = () => { nowEl.textContent = `Now: ${Math.floor(Date.now() / 1000)} (Unix seconds)`; };
      nowTick();
      const nowId = setInterval(nowTick, 1000);
      ctx.onCleanup(() => clearInterval(nowId));
      row.append(field("Unix time (s or ms)", v, true), field("…or a date", dt), field("Date is in", zone),
        el("button", { type: "button", class: "btn btn--ghost", text: "Now", onClick: () => { v.value = String(Math.floor(Date.now() / 1000)); dt.value = ""; run(); } }));
      let source = "unix";
      dt.addEventListener("input", () => { source = "date"; });
      zone.addEventListener("input", () => { source = dt.value ? "date" : "unix"; });
      v.addEventListener("input", () => { source = "unix"; });
      run = () => {
        let ms;
        let note = "";
        if (source === "date" && dt.value) {
          const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(dt.value);
          if (!m) return fail("Enter a complete date and time.");
          const parts = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)];
          ms = zone.value === "utc" ? Date.UTC(...parts) : new Date(...parts).getTime();
          v.value = String(Math.floor(ms / 1000));
        } else {
          const t = v.value.trim();
          if (!/^-?\d+(?:\.\d+)?$/.test(t)) return fail("Enter Unix time as digits, e.g. 1700000000.");
          const n = Number(t);
          if (Math.abs(n) >= 1e11) { ms = n; note = " (read as milliseconds)"; } else ms = n * 1000;
        }
        const d = new Date(ms);
        if (Number.isNaN(d.getTime())) return fail("That time is outside the range a date can hold.");
        okay();
        const diff = (ms - Date.now()) / 1000;
        const rel = Math.abs(diff) < 60 ? "just now" : (() => { const units = [["year", 31557600], ["day", 86400], ["hour", 3600], ["minute", 60]]; const [u, s] = units.find(([, sec]) => Math.abs(diff) >= sec); const n = Math.floor(Math.abs(diff) / s); return diff < 0 ? `${n} ${u}${n > 1 ? "s" : ""} ago` : `in ${n} ${u}${n > 1 ? "s" : ""}`; })();
        add(`Unix seconds${note}`, String(Math.floor(ms / 1000)));
        add("Milliseconds", String(ms));
        add("ISO 8601 (UTC)", d.toISOString());
        add("Local", d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" }));
        add("Relative", rel);
      };
      mount.append(ctx.panel("Inputs", row, nowEl), err, ctx.panel("Calculated", kv));
      inputs.forEach((n) => n.addEventListener("input", () => run()));
      run();
      return;
    } else if (mode === "datediff") {
      const today = new Date();
      const todayStr = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
      const a = reg(el("input", { type: "date", value: todayStr }));
      const b = reg(el("input", { type: "date", value: `${today.getFullYear()}-12-31` }));
      const n = reg(numIn(30, { step: "1" }));
      const bizOnly = reg(el("input", { type: "checkbox" }));
      row.append(field("Start date", a), field("End date", b), field("Add N days to start", n), el("label", { class: "sx-check" }, bizOnly, "Count business days (Mon–Fri)"));
      run = () => {
        const da = parseDay(a.value), db = parseDay(b.value);
        if (!da) return fail("Pick a valid start date.");
        okay();
        if (db) {
          const days = Math.round((db - da) / 86400000);
          const [lo, hi] = days >= 0 ? [da, db] : [db, da];
          // Whole months first (day clamped to the target month's length, so Jan 31 + 1 month = Feb 28/29),
          // then the remaining days; a plain field-by-field subtraction can go negative.
          const addMonths = (dt, n) => { const yy = dt.getUTCFullYear(), mm = dt.getUTCMonth() + n; const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate(); return new Date(Date.UTC(yy, mm, Math.min(dt.getUTCDate(), last))); };
          let months = (hi.getUTCFullYear() - lo.getUTCFullYear()) * 12 + hi.getUTCMonth() - lo.getUTCMonth();
          if (addMonths(lo, months) > hi) months--;
          const y = Math.floor(months / 12), m = months % 12;
          const d = Math.round((hi - addMonths(lo, months)) / 86400000);
          let biz = 0;
          const total = Math.abs(days);
          const full = Math.floor(total / 7);
          biz = full * 5;
          for (let k = full * 7; k < total; k++) { const wd = (lo.getUTCDay() + k) % 7; if (wd !== 0 && wd !== 6) biz++; }
          add("Days between", `${days.toLocaleString("en-US")}${days < 0 ? " (end is before start)" : ""}`);
          add("Weeks", `${Math.floor(total / 7)} weeks ${total % 7} days`);
          add("Years, months, days", `${y} y ${m} m ${d} d`);
          add("Business days (Mon–Fri, end date excluded)", biz.toLocaleString("en-US"));
        }
        const k = Math.trunc(Number(n.value));
        if (Number.isFinite(k)) {
          let res;
          if (bizOnly.checked) {
            res = new Date(da.getTime());
            let left = Math.abs(k);
            const step = k < 0 ? -1 : 1;
            while (left > 0) { res = new Date(res.getTime() + step * 86400000); const wd = res.getUTCDay(); if (wd !== 0 && wd !== 6) left--; }
          } else res = new Date(da.getTime() + k * 86400000);
          add(`Start ${k >= 0 ? "+" : "−"} ${Math.abs(k)} ${bizOnly.checked ? "business " : ""}days`, `${dateStr(res)} (${DAY_NAMES[res.getUTCDay()]})`);
        }
      };
    } else if (mode === "aspect") {
      const w = reg(numIn(1920, { min: "1" })), h = reg(numIn(1080, { min: "1" }));
      const nw = reg(numIn(1280, { min: "1" })), dpi = reg(numIn(300, { min: "1" }));
      row.append(field("Width (px)", w), field("Height (px)", h), field("New width (px)", nw), field("Print DPI", dpi));
      run = () => {
        const W = Number(w.value), H = Number(h.value), NW = Number(nw.value), D = Number(dpi.value);
        if (!(W > 0) || !(H > 0)) return fail("Width and height must be greater than 0.");
        okay();
        const gcd = (x, y) => (y ? gcd(y, x % y) : x);
        const wi = Math.round(W), hi = Math.round(H);
        const g = gcd(wi, hi) || 1;
        add("Aspect ratio", `${wi / g}:${hi / g}  (${(W / H).toFixed(4)}:1)`);
        add("Megapixels", `${((W * H) / 1e6).toFixed(2)} MP`);
        if (NW > 0) add(`Height at ${NW}px wide`, `${Math.round((NW * H) / W)} px`);
        if (D > 0) add(`Print size at ${D} DPI`, `${(W / D).toFixed(2)} × ${(H / D).toFixed(2)} in  (${((W / D) * 2.54).toFixed(1)} × ${((H / D) * 2.54).toFixed(1)} cm)`);
      };
    } else if (mode === "percent") {
      const a = reg(numIn(100)), b = reg(numIn(20));
      row.append(field("Value A", a, true), field("Percent / Value B", b, true));
      run = () => {
        const A = Number(a.value), B = Number(b.value);
        if (a.value === "" || b.value === "" || !Number.isFinite(A) || !Number.isFinite(B)) return fail("Enter two numbers.");
        okay();
        add(`${B}% of ${A}`, fmtNum((A * B) / 100, 4));
        add(`${A} after a ${B}% discount`, fmtNum(A * (1 - B / 100), 4));
        add(`${A} plus a ${B}% tip`, fmtNum(A * (1 + B / 100), 4));
        add(`${A} is what % of ${B}`, B ? `${fmtNum((A / B) * 100, 4)}%` : "—");
        add(`Change from ${A} to ${B}`, A ? `${B >= A ? "+" : ""}${fmtNum(((B - A) / A) * 100, 4)}%` : "—");
        add(`Price for a ${B}% margin on cost ${A}`, B < 100 ? fmtNum(A / (1 - B / 100), 4) : "— (margin must be below 100%)");
        add(`Price for a ${B}% markup on cost ${A}`, fmtNum(A * (1 + B / 100), 4));
      };
    } else if (mode === "loan") {
      const p = reg(numIn(250000, { min: "0" })), r = reg(numIn(6.5, { min: "0" })), yrs = reg(numIn(30, { min: "1", max: "100" })), dep = reg(numIn(0, { min: "0" }));
      row.append(field("Principal / starting balance", p, true), field("Annual rate (%)", r), field("Years", yrs), field("Monthly deposit (savings)", dep));
      run = () => {
        const P = Number(p.value), R = Number(r.value), Y = Number(yrs.value), Dp = Number(dep.value) || 0;
        if (!(P >= 0) || !(R >= 0) || !(Y > 0) || !(Dp >= 0)) return fail("Use a principal ≥ 0, a rate ≥ 0 and at least 1 year.");
        okay();
        const n = Math.round(Y * 12), i = R / 100 / 12;
        const pmt = i > 0 ? (P * i) / (1 - (1 + i) ** -n) : P / n;
        const money = (x) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        add(`Loan: monthly payment (${n} months)`, money(pmt));
        add("Loan: total paid", money(pmt * n));
        add("Loan: total interest", money(pmt * n - P));
        const fv = P * (1 + i) ** n + (i > 0 ? Dp * (((1 + i) ** n - 1) / i) : Dp * n);
        add(`Savings after ${Y} years (monthly compounding)`, money(fv));
        add("Savings: interest earned", money(fv - P - Dp * n));
      };
    }

    inputs.forEach((nn) => nn.addEventListener("input", () => run()));
    mount.append(ctx.panel("Inputs", row), err, ctx.panel("Calculated", kv));
    run();
  };
})();
