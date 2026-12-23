/* Oxibench Simple mode · browser-local PDF engine.
 * A pure-JS PDF reader/writer plus the Simple-mode UI for merge, split, rotate, watermark,
 * page numbers, text extraction, images → PDF and text → PDF.
 * Reads PDF 1.0–2.0: classic xref tables, cross-reference streams (/Type /XRef, /W, /Index,
 * /Prev chains), hybrid files (/XRefStm), object streams (/Type /ObjStm) and incremental updates.
 * Streams are decoded with the browser's native DecompressionStream (FlateDecode + PNG/TIFF
 * predictors), plus LZW, ASCIIHex and ASCII85. Output always uses a classic xref table; objects
 * that lived in object streams are written as ordinary indirect objects and page content is
 * copied byte-for-byte (never recompressed).
 * Reading is async (decompression is async), so every function that opens a PDF returns a Promise.
 * Pure vanilla ES2022, zero external dependencies, zero network requests, zero innerHTML.
 * Encrypted PDFs are detected and refused with a structured PdfError (never corrupt output);
 * the UI then points to the `oxi` CLI.
 */
"use strict";

(function () {
  const root = typeof window !== "undefined" ? window : globalThis;

  /* ================================================================ errors */
  class PdfError extends Error {
    constructor(code, message, hint, cause) {
      super(message);
      this.name = "PdfError";
      this.code = code;
      this.hint = hint || "";
      if (cause !== undefined) this.cause = cause;
    }
    toJSON() { return { code: this.code, message: this.message, hint: this.hint }; }
  }
  const CLI_HINT = "Use the oxi CLI or desktop app, which handles every PDF variant.";
  const ERR = {
    notPdf: () => new PdfError("NOT_PDF", "This file is not a PDF (no %PDF- header).", "Choose a .pdf file."),
    encrypted: () => new PdfError("ENCRYPTED", "This PDF is encrypted or password-protected, so it can't be edited in the browser.", `Unlock it first: oxi pdf unlock in.pdf --password -o open.pdf. ${CLI_HINT}`),
    unsupported: (msg) => new PdfError("UNSUPPORTED", msg, CLI_HINT),
    corrupt: (msg, cause) => new PdfError("CORRUPT", msg || "This PDF is damaged and could not be read.", CLI_HINT, cause),
    limit: (msg) => new PdfError("TOO_LARGE", msg, CLI_HINT),
    arg: (msg) => new PdfError("BAD_INPUT", msg, ""),
  };

  const LIMITS = {
    maxInput: 512 * 1024 * 1024,
    maxPages: 20000,
    maxDepth: 64,
    maxNesting: 200,
    maxObjectsCopied: 2000000,
    maxInflate: 96 * 1024 * 1024,
    maxInflateTotal: 384 * 1024 * 1024,
    maxCmapEntries: 200000,
    maxImagePixels: 80 * 1000 * 1000,
    maxXrefEntries: 2000000,
    maxXrefSections: 1000,
    maxObjStms: 200000,
    maxObjStmObjects: 1000000,
    maxPredictorColumns: 1 << 20,
  };

  /* ================================================================ bytes */
  function latin1Bytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }
  function bytesLatin1(u8, start, end) {
    let s = "";
    const e = Math.min(end === undefined ? u8.length : end, u8.length);
    for (let i = start || 0; i < e; i += 8192) {
      s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 8192, e)));
    }
    return s;
  }
  function concatBytes(chunks) {
    let n = 0;
    for (const c of chunks) n += c.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  function indexOfBytes(u8, pat, from, to) {
    const first = pat.charCodeAt(0);
    const end = Math.min(to === undefined ? u8.length : to, u8.length) - pat.length;
    outer: for (let i = Math.max(0, from || 0); i <= end; i++) {
      if (u8[i] !== first) continue;
      for (let j = 1; j < pat.length; j++) if (u8[i + j] !== pat.charCodeAt(j)) continue outer;
      return i;
    }
    return -1;
  }
  function lastIndexOfBytes(u8, pat, from) {
    const first = pat.charCodeAt(0);
    outer: for (let i = Math.min(from === undefined ? u8.length - pat.length : from, u8.length - pat.length); i >= 0; i--) {
      if (u8[i] !== first) continue;
      for (let j = 1; j < pat.length; j++) if (u8[i + j] !== pat.charCodeAt(j)) continue outer;
      return i;
    }
    return -1;
  }
  function toU8(buf) {
    if (buf instanceof Uint8Array) return buf;
    if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
    if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    throw ERR.arg("Expected PDF bytes (Uint8Array or ArrayBuffer).");
  }

  /* ================================================================ object model */
  class PdfName { constructor(v) { this.v = v; } }
  class PdfRef { constructor(num, gen) { this.num = num; this.gen = gen; } }
  class PdfString { constructor(bytes) { this.bytes = bytes; } }
  class PdfOp { constructor(v) { this.v = v; } }
  class PdfDict {
    constructor(entries) {
      this.map = new Map();
      if (entries) for (const k of Object.keys(entries)) if (entries[k] !== undefined) this.map.set(k, entries[k]);
    }
    get(k) { return this.map.has(k) ? this.map.get(k) : undefined; }
    set(k, v) { this.map.set(k, v); return this; }
    has(k) { return this.map.has(k); }
    delete(k) { this.map.delete(k); }
    keys() { return Array.from(this.map.keys()); }
  }
  class PdfStream { constructor(dict, data) { this.dict = dict; this.data = data; } }

  const N = (v) => new PdfName(v);
  const isName = (x, v) => x instanceof PdfName && (v === undefined || x.v === v);
  const isNum = (x) => typeof x === "number" && Number.isFinite(x);
  const strFromText = (s) => new PdfString(latin1Bytes(s));

  /* ================================================================ lexer / parser */
  const WS = new Uint8Array(256);
  for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
  const DELIM = new Uint8Array(256);
  for (const c of "()<>[]{}/%") DELIM[c.charCodeAt(0)] = 1;

  const T_EOF = { t: "eof" };

  class Lexer {
    constructor(bytes, pos) { this.b = bytes; this.pos = pos || 0; }
    skipWs() {
      const b = this.b;
      while (this.pos < b.length) {
        const c = b[this.pos];
        if (WS[c]) { this.pos++; continue; }
        if (c === 37) { // % comment
          while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
          continue;
        }
        break;
      }
    }
    next() {
      this.skipWs();
      const b = this.b;
      if (this.pos >= b.length) return T_EOF;
      const c = b[this.pos];
      if (c === 91) { this.pos++; return { t: "[" }; }
      if (c === 93) { this.pos++; return { t: "]" }; }
      if (c === 123) { this.pos++; return { t: "{" }; }
      if (c === 125) { this.pos++; return { t: "}" }; }
      if (c === 60) {
        if (b[this.pos + 1] === 60) { this.pos += 2; return { t: "<<" }; }
        return { t: "str", v: this.readHex() };
      }
      if (c === 62) {
        if (b[this.pos + 1] === 62) { this.pos += 2; return { t: ">>" }; }
        this.pos++;
        return { t: "junk" };
      }
      if (c === 40) return { t: "str", v: this.readLiteral() };
      if (c === 47) return { t: "name", v: this.readName() };
      if (c === 41) { this.pos++; return { t: "junk" }; }
      if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) return this.readNumber();
      // keyword / operator
      const start = this.pos;
      while (this.pos < b.length && !WS[b[this.pos]] && !DELIM[b[this.pos]]) this.pos++;
      if (this.pos === start) { this.pos++; return { t: "junk" }; }
      return { t: "kw", v: bytesLatin1(b, start, this.pos) };
    }
    readNumber() {
      const b = this.b;
      const start = this.pos;
      let s = "";
      let seenDot = false, seenSign = false;
      while (this.pos < b.length) {
        const c = b[this.pos];
        if (c >= 48 && c <= 57) s += String.fromCharCode(c);
        else if (c === 46 && !seenDot) { seenDot = true; s += "."; }
        else if ((c === 45 || c === 43) && !seenSign && s === "") { seenSign = true; if (c === 45) s += "-"; }
        else if ((c === 45 || c === 43) && s === "-") { /* tolerate "--5" */ }
        else break;
        this.pos++;
      }
      if (this.pos === start) { this.pos++; return { t: "junk" }; }
      let v = Number(s === "-" || s === "." || s === "-." || s === "" ? "0" : s);
      if (!Number.isFinite(v)) v = 0;
      return { t: "num", v, int: !seenDot };
    }
    readName() {
      const b = this.b;
      this.pos++; // '/'
      let s = "";
      while (this.pos < b.length) {
        const c = b[this.pos];
        if (WS[c] || DELIM[c]) break;
        if (c === 35 && this.pos + 2 < b.length) {
          const h = parseInt(String.fromCharCode(b[this.pos + 1], b[this.pos + 2]), 16);
          if (!Number.isNaN(h)) { s += String.fromCharCode(h); this.pos += 3; continue; }
        }
        s += String.fromCharCode(c);
        this.pos++;
      }
      return s;
    }
    readHex() {
      const b = this.b;
      this.pos++; // '<'
      const out = [];
      let hi = -1;
      while (this.pos < b.length) {
        const c = b[this.pos++];
        if (c === 62) break;
        let v = -1;
        if (c >= 48 && c <= 57) v = c - 48;
        else if (c >= 65 && c <= 70) v = c - 55;
        else if (c >= 97 && c <= 102) v = c - 87;
        else continue;
        if (hi < 0) hi = v; else { out.push((hi << 4) | v); hi = -1; }
      }
      if (hi >= 0) out.push(hi << 4);
      return new Uint8Array(out);
    }
    readLiteral() {
      const b = this.b;
      this.pos++; // '('
      const out = [];
      let depth = 1;
      while (this.pos < b.length) {
        let c = b[this.pos++];
        if (c === 92) { // backslash
          if (this.pos >= b.length) break;
          c = b[this.pos++];
          if (c === 110) out.push(10);
          else if (c === 114) out.push(13);
          else if (c === 116) out.push(9);
          else if (c === 98) out.push(8);
          else if (c === 102) out.push(12);
          else if (c === 40 || c === 41 || c === 92) out.push(c);
          else if (c === 13) { if (b[this.pos] === 10) this.pos++; }
          else if (c === 10) { /* line continuation */ }
          else if (c >= 48 && c <= 55) {
            let v = c - 48;
            for (let k = 0; k < 2 && this.pos < b.length && b[this.pos] >= 48 && b[this.pos] <= 55; k++) v = v * 8 + (b[this.pos++] - 48);
            out.push(v & 0xff);
          } else out.push(c);
          continue;
        }
        if (c === 40) depth++;
        else if (c === 41) { depth--; if (depth === 0) break; }
        out.push(c);
      }
      return new Uint8Array(out);
    }
  }

  /* Parse one value. `onKeyword` decides what a bare keyword means (content streams). */
  function parseValue(lx, depth, tok) {
    if (depth > LIMITS.maxNesting) throw ERR.corrupt("PDF objects are nested too deeply.");
    const t = tok || lx.next();
    switch (t.t) {
      case "num": {
        if (t.int && t.v >= 0) {
          const save = lx.pos;
          const t2 = lx.next();
          if (t2.t === "num" && t2.int && t2.v >= 0) {
            const t3 = lx.next();
            if (t3.t === "kw" && t3.v === "R") return new PdfRef(t.v, t2.v);
          }
          lx.pos = save;
        }
        return t.v;
      }
      case "str": return new PdfString(t.v);
      case "name": return new PdfName(t.v);
      case "[": {
        const arr = [];
        for (;;) {
          const n = lx.next();
          if (n.t === "]" || n.t === "eof") break;
          if (n.t === ">>" || n.t === "junk") continue;
          const v = parseValue(lx, depth + 1, n);
          if (v instanceof PdfOp) { if (v.v === "endobj" || v.v === "stream") { lx.pos -= v.v.length; break; } continue; }
          arr.push(v);
        }
        return arr;
      }
      case "<<": {
        const d = new PdfDict();
        for (;;) {
          const k = lx.next();
          if (k.t === ">>" || k.t === "eof") break;
          if (k.t !== "name") {
            if (k.t === "kw" && (k.v === "endobj" || k.v === "stream")) { lx.pos -= k.v.length; break; }
            continue;
          }
          const save = lx.pos;
          const vt = lx.next();
          if (vt.t === ">>") { d.set(k.v, null); break; }
          if (vt.t === "name") {
            d.set(k.v, new PdfName(vt.v));
            continue;
          }
          lx.pos = save;
          const v = parseValue(lx, depth + 1);
          if (v instanceof PdfOp) {
            if (v.v === "endobj" || v.v === "stream") { lx.pos -= v.v.length; break; }
            d.set(k.v, null);
            continue;
          }
          d.set(k.v, v);
        }
        return d;
      }
      case "kw":
        if (t.v === "true") return true;
        if (t.v === "false") return false;
        if (t.v === "null") return null;
        return new PdfOp(t.v);
      case "eof": return new PdfOp("%eof");
      default: return new PdfOp(t.t);
    }
  }

  /* ================================================================ document */
  function isDigit(c) { return c >= 48 && c <= 57; }

  class PdfDoc {
    constructor(bytes) {
      this.b = bytes;
      this.xref = new Map(); // num -> {off, gen, free} | {stm, idx, gen}
      this.trailer = new PdfDict();
      this.cache = new Map();
      this.loading = new Set();
      this.scanTable = null;
      this.objStms = new Map(); // stream num -> {data, first, nums: number[], offs: number[]} | null
      this.version = "1.4";
      this.repaired = false;
      this.xrefStreams = false;
      this.budget = { left: LIMITS.maxInflateTotal };
    }

    static async open(bytes) {
      const doc = new PdfDoc(bytes);
      await doc.parse();
      return doc;
    }

    async parse() {
      const b = this.b;
      if (b.length > LIMITS.maxInput) throw ERR.limit("This PDF is larger than the 512 MB browser limit.");
      const head = indexOfBytes(b, "%PDF-", 0, Math.min(b.length, 1024));
      if (head < 0) throw ERR.notPdf();
      const vm = /^%PDF-(\d\.\d)/.exec(bytesLatin1(b, head, Math.min(b.length, head + 12)));
      if (vm) this.version = vm[1];
      let ok = false;
      try { ok = await this.readXrefChain(); } catch (e) {
        if (e instanceof PdfError && (e.code === "ENCRYPTED" || e.code === "TOO_LARGE")) throw e;
        ok = false;
      }
      this.cache.clear();
      if (ok && this.trailer.get("Root") instanceof PdfRef) {
        this.checkEncrypt();
        try { await this.loadObjStms(); } catch (e) {
          if (e instanceof PdfError && (e.code === "ENCRYPTED" || e.code === "TOO_LARGE")) throw e;
          ok = false;
        }
        // A table that points nowhere useful (e.g. stale offsets) falls through to repair.
        if (ok && !(this.resolve(this.trailer.get("Root")) instanceof PdfDict)) ok = false;
      } else ok = false;
      if (!ok) await this.repair();
      this.checkEncrypt();
    }

    checkEncrypt() {
      if (this.trailer.has("Encrypt") && this.trailer.get("Encrypt") !== null) throw ERR.encrypted();
    }

    async readXrefChain() {
      const b = this.b;
      const sx = lastIndexOfBytes(b, "startxref");
      if (sx < 0) return false;
      const lx = new Lexer(b, sx + 9);
      const t = lx.next();
      if (t.t !== "num" || !t.int) return false;
      let off = t.v;
      const seen = new Set();
      let first = true;
      while (off !== null && off !== undefined) {
        if (!isNum(off) || off < 0 || off >= b.length || seen.has(off) || seen.size >= LIMITS.maxXrefSections) {
          if (first) return false;
          break; // /Prev loop or bad /Prev: keep what we have
        }
        seen.add(off);
        const section = new Map();
        const trailer = await this.readXrefSection(off, section, seen);
        if (!trailer) { if (first) return false; break; }
        if (trailer.has("Encrypt") && trailer.get("Encrypt") !== null) throw ERR.encrypted();
        for (const [num, e] of section) if (!this.xref.has(num)) this.xref.set(num, e);
        for (const k of trailer.keys()) {
          if (k === "Prev" || k === "XRefStm" || k === "Type" || k === "W" || k === "Index" || k === "Length" || k === "Filter" || k === "DecodeParms") continue;
          if (!this.trailer.has(k)) this.trailer.set(k, trailer.get(k));
        }
        const prev = trailer.get("Prev");
        off = isNum(prev) ? prev : null;
        first = false;
      }
      return this.xref.size > 0;
    }

    /* One revision: a classic table (optionally with a hybrid /XRefStm) or an xref stream. */
    async readXrefSection(off, section, seen) {
      const b = this.b;
      const lx = new Lexer(b, off);
      lx.skipWs();
      if (indexOfBytes(b, "xref", lx.pos, lx.pos + 4) !== lx.pos) {
        const r = await this.readXrefStream(off, section);
        return r ? r.dict : null;
      }
      lx.pos += 4;
      for (;;) {
        const t = lx.next();
        if (t.t === "kw" && t.v === "trailer") break;
        if (t.t !== "num") return null;
        const t2 = lx.next();
        if (t2.t !== "num") return null;
        const start = t.v, count = t2.v;
        if (count < 0 || count > LIMITS.maxXrefEntries || start < 0 || start > LIMITS.maxXrefEntries) return null;
        lx.skipWs();
        for (let i = 0; i < count; i++) {
          // tolerant entry parse: "oooooooooo ggggg n"
          const eo = lx.next(), eg = lx.next(), et = lx.next();
          if (eo.t !== "num" || eg.t !== "num" || et.t !== "kw") return null;
          const num = start + i;
          if (num === 0) continue;
          if (!section.has(num)) section.set(num, { off: eo.v, gen: eg.v, free: et.v !== "n" });
        }
      }
      const tr = parseValue(lx, 0);
      if (!(tr instanceof PdfDict)) return null;
      const xs = tr.get("XRefStm");
      if (isNum(xs) && xs >= 0 && xs < b.length && !seen.has(xs)) {
        // Hybrid file: the stream lists the objects that PDF 1.4 readers see as free / absent.
        seen.add(xs);
        try {
          const hidden = new Map();
          const r = await this.readXrefStream(xs, hidden);
          if (r) for (const [num, e] of hidden) { const cur = section.get(num); if (!cur || cur.free) section.set(num, e); }
        } catch (e) { if (e instanceof PdfError && (e.code === "ENCRYPTED" || e.code === "TOO_LARGE")) throw e; }
      }
      return tr;
    }

    /* Parse "N G obj << /Type /XRef … >> stream … endstream" at `off`; fill `section`. */
    async readXrefStream(off, section) {
      const b = this.b;
      const lx = new Lexer(b, off);
      const t1 = lx.next(), t2 = lx.next(), t3 = lx.next();
      if (t1.t !== "num" || t2.t !== "num" || t3.t !== "kw" || t3.v !== "obj") return null;
      const dict = parseValue(lx, 0);
      if (!(dict instanceof PdfDict) || !isName(dict.get("Type"), "XRef")) return null;
      if (dict.has("Encrypt") && dict.get("Encrypt") !== null) throw ERR.encrypted();
      const kw = lx.next();
      if (kw.t !== "kw" || kw.v !== "stream") return null;
      const stream = this.readStream(dict, lx.pos);
      const data = await decodeStream(this, stream, this.budget, true);
      const W = dict.get("W");
      if (!Array.isArray(W) || W.length < 3) throw ERR.corrupt("A cross-reference stream has an invalid /W array.");
      const w = W.slice(0, 3).map((x) => (Number.isInteger(x) && x >= 0 && x <= 8 ? x : -1));
      if (w.some((x) => x < 0) || w[1] === 0) throw ERR.corrupt("A cross-reference stream has an invalid /W array.");
      const rowLen = w[0] + w[1] + w[2];
      const size = dict.get("Size");
      if (!Number.isInteger(size) || size < 0) throw ERR.corrupt("A cross-reference stream has an invalid /Size.");
      let index = dict.get("Index");
      if (!Array.isArray(index)) index = [0, Math.min(size, LIMITS.maxXrefEntries)];
      const rows = Math.floor(data.length / rowLen);
      let row = 0;
      const field = (p, n, dflt) => {
        if (n === 0) return dflt;
        let v = 0;
        for (let k = 0; k < n; k++) v = v * 256 + data[p + k];
        return v;
      };
      for (let i = 0; i + 1 < index.length && row < rows; i += 2) {
        const start = index[i], count = index[i + 1];
        if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 0 || start + count > LIMITS.maxXrefEntries) {
          throw ERR.corrupt("A cross-reference stream has an invalid /Index.");
        }
        for (let k = 0; k < count && row < rows; k++, row++) {
          const p = row * rowLen;
          const type = field(p, w[0], 1);
          const f2 = field(p + w[0], w[1], 0);
          const f3 = field(p + w[0] + w[1], w[2], 0);
          const num = start + k;
          if (num === 0 || section.has(num)) continue;
          if (type === 0) section.set(num, { off: 0, gen: f3, free: true });
          else if (type === 1) section.set(num, { off: f2, gen: f3, free: false });
          else if (type === 2) section.set(num, { stm: f2, idx: f3, gen: 0, free: false });
          // other types: reserved, treated as the null object (absent)
        }
      }
      this.xrefStreams = true;
      return { dict };
    }

    /* Decode every object stream referenced by the xref (async), so get() stays synchronous. */
    async loadObjStms() {
      const nums = new Set();
      for (const e of this.xref.values()) if (e.stm !== undefined) nums.add(e.stm);
      if (nums.size > LIMITS.maxObjStms) throw ERR.limit("This PDF has too many object streams to process in the browser.");
      for (const n of nums) await this.loadObjStm(n);
    }

    async loadObjStm(num) {
      if (this.objStms.has(num)) return this.objStms.get(num);
      this.objStms.set(num, null);
      const e = this.xref.get(num);
      let s = null;
      if (e && !e.free && e.stm === undefined && isNum(e.off) && e.off >= 0 && e.off < this.b.length) s = this.loadAt(num, e);
      if (!(s instanceof PdfStream) && this.scanTable) { const st = this.scanTable.table.get(num); if (st) s = this.loadAt(num, st); }
      if (!(s instanceof PdfStream) || !isName(s.dict.get("Type"), "ObjStm")) return null;
      let data;
      try { data = await decodeStream(this, s, this.budget, true); } catch (err) {
        if (err instanceof PdfError && (err.code === "TOO_LARGE" || err.code === "ENCRYPTED")) throw err;
        return null; // damaged object stream: its objects read as null
      }
      const n = s.dict.get("N"), first = s.dict.get("First");
      if (!Number.isInteger(n) || n < 0 || !Number.isInteger(first) || first < 0 || first > data.length) return null;
      const nums = [], offs = [];
      const lx = new Lexer(data.subarray(0, first), 0);
      // /N may lie (hostile files claim billions): read pairs only while numbers are actually present.
      const max = Math.min(n, LIMITS.maxObjStmObjects);
      for (let i = 0; i < max; i++) {
        const a = lx.next(), b2 = lx.next();
        if (a.t !== "num" || b2.t !== "num" || !a.int || !b2.int || a.v < 0 || b2.v < 0) break;
        nums.push(a.v);
        offs.push(b2.v);
      }
      const entry = { data, first, nums, offs };
      this.objStms.set(num, entry);
      return entry;
    }

    objFromStm(num, e) {
      const os = this.objStms.get(e.stm);
      if (!os) return undefined;
      let i = Number.isInteger(e.idx) && e.idx < os.nums.length && os.nums[e.idx] === num ? e.idx : os.nums.indexOf(num);
      if (i < 0) return undefined;
      const at = os.first + os.offs[i];
      if (at >= os.data.length) return undefined;
      const v = parseValue(new Lexer(os.data, at), 0);
      return v instanceof PdfOp ? null : v;
    }

    buildScanTable() {
      if (this.scanTable) return this.scanTable;
      const table = new Map();
      const s = bytesLatin1(this.b);
      const re = /(\d{1,10})[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+obj(?![A-Za-z])/g;
      let m;
      while ((m = re.exec(s))) {
        const before = m.index > 0 ? s.charCodeAt(m.index - 1) : 10;
        if (isDigit(before)) continue;
        table.set(Number(m[1]), { off: m.index, gen: Number(m[2]), free: false });
      }
      this.scanTable = { table, text: s };
      return this.scanTable;
    }

    /* Rebuild the object table by scanning for "N G obj", including objects inside object streams. */
    async repair() {
      this.repaired = true;
      const { table, text } = this.buildScanTable();
      this.xref = new Map(table);
      this.cache.clear();
      this.objStms.clear();
      let xrefTrailer = null;
      const stms = [];
      if (/\/Type\s*\/(XRef|ObjStm)\b/.test(text)) {
        if (table.size > LIMITS.maxObjectsCopied) throw ERR.limit("This PDF has too many objects to process in the browser.");
        for (const [num, e] of table) {
          const lx = new Lexer(this.b, e.off);
          lx.next(); lx.next(); lx.next();
          lx.skipWs();
          if (this.b[lx.pos] !== 60 || this.b[lx.pos + 1] !== 60) continue; // not a dictionary
          let d;
          try { d = parseValue(lx, 0); } catch { continue; }
          if (!(d instanceof PdfDict)) continue;
          if (isName(d.get("Type"), "ObjStm")) stms.push(num);
          else if (isName(d.get("Type"), "XRef")) {
            if (d.has("Encrypt") && d.get("Encrypt") !== null) throw ERR.encrypted();
            if (d.get("Root") instanceof PdfRef && (!xrefTrailer || e.off > xrefTrailer.off)) xrefTrailer = { off: e.off, dict: d };
          }
        }
        if (stms.length > LIMITS.maxObjStms) throw ERR.limit("This PDF has too many object streams to process in the browser.");
        for (const sn of stms) {
          const os = await this.loadObjStm(sn);
          if (!os) continue;
          os.nums.forEach((n, idx) => { if (!this.xref.has(n)) this.xref.set(n, { stm: sn, idx, gen: 0, free: false }); });
        }
        this.cache.clear();
      }
      // trailer: last classic one with /Root, else the newest xref-stream dictionary, else find the catalog
      let idx = text.lastIndexOf("trailer");
      let found = null;
      while (idx >= 0 && !found) {
        try {
          const v = parseValue(new Lexer(this.b, idx + 7), 0);
          if (v instanceof PdfDict && v.get("Root") instanceof PdfRef) found = v;
        } catch { /* keep looking */ }
        idx = idx > 0 ? text.lastIndexOf("trailer", idx - 1) : -1;
      }
      if (!found && xrefTrailer) found = xrefTrailer.dict;
      if (found && this.resolve(found.get("Root")) instanceof PdfDict) {
        this.trailer = found;
      } else {
        this.trailer = new PdfDict();
        if (found && found.has("Encrypt")) this.trailer.set("Encrypt", found.get("Encrypt"));
        for (const [num, e] of this.xref) {
          const obj = this.get(num);
          if (obj instanceof PdfDict && isName(obj.get("Type"), "Catalog")) { this.trailer.set("Root", new PdfRef(num, e.gen)); break; }
        }
      }
      this.checkEncrypt();
      if (!(this.trailer.get("Root") instanceof PdfRef)) throw ERR.corrupt("No document catalog found; this PDF is damaged.");
    }

    loadAt(num, entry) {
      const lx = new Lexer(this.b, entry.off);
      const t1 = lx.next(), t2 = lx.next(), t3 = lx.next();
      if (t1.t !== "num" || t1.v !== num || t2.t !== "num" || t3.t !== "kw" || t3.v !== "obj") return undefined;
      const v = parseValue(lx, 0);
      if (v instanceof PdfDict) {
        const save = lx.pos;
        const t = lx.next();
        if (t.t === "kw" && t.v === "stream") return this.readStream(v, lx.pos);
        lx.pos = save;
      }
      if (v instanceof PdfOp) return null;
      return v;
    }

    readStream(dict, pos) {
      const b = this.b;
      if (b[pos] === 13 && b[pos + 1] === 10) pos += 2;
      else if (b[pos] === 10 || b[pos] === 13) pos += 1;
      let len = dict.get("Length");
      if (len instanceof PdfRef) len = this.resolve(len);
      let end = -1;
      if (isNum(len) && len >= 0 && pos + len <= b.length) {
        const lx = new Lexer(b, pos + len);
        lx.skipWs();
        if (indexOfBytes(b, "endstream", lx.pos, lx.pos + 9) === lx.pos) end = pos + len;
      }
      if (end < 0) {
        const es = indexOfBytes(b, "endstream", pos);
        if (es < 0) end = Math.min(b.length, isNum(len) && len >= 0 ? pos + len : b.length);
        else {
          end = es;
          if (b[end - 1] === 10) end--;
          if (b[end - 1] === 13) end--;
          if (end < pos) end = pos;
        }
      }
      return new PdfStream(dict, b.subarray(pos, end));
    }

    get(num) {
      if (this.cache.has(num)) return this.cache.get(num);
      if (this.loading.has(num)) return null;
      this.loading.add(num);
      let v;
      try {
        const e = this.xref.get(num);
        if (e && e.free) v = null;
        else if (e && e.stm !== undefined) v = this.objFromStm(num, e);
        else if (e && isNum(e.off) && e.off >= 0 && e.off < this.b.length) v = this.loadAt(num, e);
        if (v === undefined && !this.repaired) {
          const st = this.buildScanTable().table.get(num);
          if (st) v = this.loadAt(num, st);
        }
      } finally {
        this.loading.delete(num);
      }
      if (v === undefined) v = null;
      this.cache.set(num, v);
      return v;
    }

    resolve(v) {
      for (let i = 0; i < 32 && v instanceof PdfRef; i++) v = this.get(v.num);
      return v instanceof PdfRef ? null : v;
    }

    catalog() {
      const c = this.resolve(this.trailer.get("Root"));
      if (!(c instanceof PdfDict)) throw ERR.corrupt("The document catalog is missing or damaged.");
      return c;
    }

    /* Flatten the page tree. Each page: {ref, dict, inh: {Resources, MediaBox, CropBox, Rotate}}. */
    pages() {
      if (this._pages) return this._pages;
      const cat = this.catalog();
      const out = [];
      const treeNodes = new Set();
      const visited = new Set();
      const INH = ["Resources", "MediaBox", "CropBox", "Rotate"];
      const walk = (ref, node, inh, depth) => {
        if (depth > LIMITS.maxDepth) throw ERR.corrupt("The page tree is nested too deeply.");
        if (!(node instanceof PdfDict)) return;
        const kids = this.resolve(node.get("Kids"));
        const type = node.get("Type");
        const isPages = isName(type, "Pages") || (!isName(type, "Page") && Array.isArray(kids));
        const nextInh = Object.assign({}, inh);
        for (const k of INH) if (node.has(k) && node.get(k) !== null) nextInh[k] = node.get(k);
        if (isPages) {
          if (ref) treeNodes.add(ref.num);
          if (!Array.isArray(kids)) return;
          for (const kid of kids) {
            if (kid instanceof PdfRef) {
              if (visited.has(kid.num)) continue;
              visited.add(kid.num);
              walk(kid, this.get(kid.num), nextInh, depth + 1);
            } else if (kid instanceof PdfDict) walk(null, kid, nextInh, depth + 1);
          }
        } else {
          if (out.length >= LIMITS.maxPages) throw ERR.limit(`This PDF has more than ${LIMITS.maxPages} pages.`);
          out.push({ ref, dict: node, inh: nextInh });
        }
      };
      const pagesRef = cat.get("Pages");
      if (pagesRef instanceof PdfRef) visited.add(pagesRef.num);
      walk(pagesRef instanceof PdfRef ? pagesRef : null, this.resolve(pagesRef), {}, 0);
      if (!out.length) throw ERR.corrupt("This PDF has no pages.");
      this._pages = out;
      this._pageNums = new Set(out.filter((p) => p.ref).map((p) => p.ref.num));
      this._treeNodes = treeNodes;
      return out;
    }
  }

  async function openDoc(buf) {
    try {
      const doc = await PdfDoc.open(toU8(buf));
      doc.pages();
      return doc;
    } catch (e) {
      throw wrapErr(e);
    }
  }
  function wrapErr(e) {
    if (e instanceof PdfError) return e;
    if (e instanceof RangeError) return ERR.corrupt("This PDF is too complex or damaged to process in the browser.", e);
    return ERR.corrupt(undefined, e);
  }

  /* ================================================================ writer */
  function fmtNum(n) {
    if (!Number.isFinite(n)) return "0";
    if (Number.isInteger(n)) return Math.abs(n) < 1e15 ? String(n) : n.toFixed(0);
    let s = n.toFixed(5);
    s = s.replace(/0+$/, "").replace(/\.$/, "");
    if (s === "-0" || s === "") s = "0";
    return s;
  }
  function fmtName(v) {
    let s = "/";
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i) & 0xff;
      if (c < 0x21 || c > 0x7e || DELIM[c] || c === 35) s += "#" + c.toString(16).padStart(2, "0");
      else s += String.fromCharCode(c);
    }
    return s;
  }
  function hexStr(bytes) {
    let s = "<";
    for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
    return s + ">";
  }
  function serialize(v, parts, depth) {
    if (depth > LIMITS.maxNesting) throw ERR.corrupt("PDF objects are nested too deeply.");
    if (v === null || v === undefined) { parts.push("null"); return; }
    if (typeof v === "boolean") { parts.push(v ? "true" : "false"); return; }
    if (typeof v === "number") { parts.push(fmtNum(v)); return; }
    if (v instanceof PdfName) { parts.push(fmtName(v.v)); return; }
    if (v instanceof PdfRef) { parts.push(`${v.num} ${v.gen} R`); return; }
    if (v instanceof PdfString) { parts.push(hexStr(v.bytes)); return; }
    if (Array.isArray(v)) {
      parts.push("[");
      v.forEach((x, i) => { if (i) parts.push(" "); serialize(x, parts, depth + 1); });
      parts.push("]");
      return;
    }
    if (v instanceof PdfDict) {
      parts.push("<<");
      for (const [k, x] of v.map) { parts.push(fmtName(k), " "); serialize(x, parts, depth + 1); parts.push("\n"); }
      parts.push(">>");
      return;
    }
    if (v instanceof PdfOp) { parts.push("null"); return; }
    parts.push("null");
  }

  /* Tiny deterministic 128-bit digest for the trailer /ID (not cryptographic). */
  function idDigest(chunks) {
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995, h3 = 0x9e3779b9, h4 = 0x85ebca6b;
    for (const c of chunks) {
      const step = c.length > 65536 ? Math.floor(c.length / 32768) : 1;
      for (let i = 0; i < c.length; i += step) {
        const x = c[i];
        h1 = Math.imul(h1 ^ x, 0x01000193);
        h2 = Math.imul(h2 ^ x, 0x5bd1e995) ^ (h2 >>> 15);
        h3 = Math.imul(h3 + x, 0x27d4eb2d) ^ (h3 >>> 13);
        h4 = Math.imul(h4 ^ (x + i), 0x165667b1) ^ (h4 >>> 16);
      }
      h1 = Math.imul(h1 ^ c.length, 0x01000193);
    }
    const out = new Uint8Array(16);
    [h1, h2, h3, h4].forEach((h, k) => { for (let j = 0; j < 4; j++) out[k * 4 + j] = (h >>> (24 - j * 8)) & 0xff; });
    return out;
  }

  class PdfWriter {
    constructor() { this.objs = [null]; }
    alloc() { this.objs.push(undefined); return new PdfRef(this.objs.length - 1, 0); }
    set(ref, v) { this.objs[ref.num] = v; return ref; }
    add(v) { const r = this.alloc(); this.objs[r.num] = v; return r; }
    getObj(ref) { return this.objs[ref.num]; }
    finish(rootRef, opts) {
      const o = opts || {};
      const version = o.version || "1.4";
      const chunks = [];
      let off = 0;
      const push = (u8) => { chunks.push(u8); off += u8.length; };
      push(latin1Bytes(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`));
      const offsets = new Array(this.objs.length).fill(0);
      for (let i = 1; i < this.objs.length; i++) {
        let v = this.objs[i];
        if (v === undefined) v = null;
        offsets[i] = off;
        const parts = [`${i} 0 obj\n`];
        if (v instanceof PdfStream) {
          const d = new PdfDict();
          for (const [k, x] of v.dict.map) if (k !== "Length") d.set(k, x);
          d.set("Length", v.data.length);
          serialize(d, parts, 0);
          parts.push("\nstream\n");
          push(latin1Bytes(parts.join("")));
          push(v.data);
          push(latin1Bytes("\nendstream\nendobj\n"));
        } else {
          serialize(v, parts, 0);
          parts.push("\nendobj\n");
          push(latin1Bytes(parts.join("")));
        }
      }
      const xrefOff = off;
      const n = this.objs.length;
      const lines = [`xref\n0 ${n}\n0000000000 65535 f \n`];
      for (let i = 1; i < n; i++) lines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
      push(latin1Bytes(lines.join("")));
      const tr = new PdfDict({ Size: n, Root: rootRef });
      if (o.info) tr.set("Info", o.info);
      if (o.extraTrailer) for (const k of Object.keys(o.extraTrailer)) tr.set(k, o.extraTrailer[k]);
      const id = new PdfString(idDigest(chunks));
      tr.set("ID", [id, id]);
      const parts = ["trailer\n"];
      serialize(tr, parts, 0);
      parts.push(`\nstartxref\n${xrefOff}\n%%EOF\n`);
      push(latin1Bytes(parts.join("")));
      return concatBytes(chunks);
    }
  }

  function maxVersion(...vs) {
    let best = "1.4";
    for (const v of vs) if (typeof v === "string" && /^\d\.\d$/.test(v) && v > best) best = v;
    return best;
  }

  /* ================================================================ deep copy with renumbering */
  class Copier {
    constructor(doc, w, pageMap) {
      this.doc = doc;
      this.w = w;
      this.pageMap = pageMap; // srcNum -> PdfRef (new)
      this.map = new Map();
      this.queue = [];
      this.count = 0;
    }
    ref(r) {
      const num = r.num;
      if (this.pageMap.has(num)) return this.pageMap.get(num);
      if (this.doc._pageNums.has(num) || this.doc._treeNodes.has(num)) return null; // dropped page / tree node
      if (this.map.has(num)) return this.map.get(num);
      const src = this.doc.get(num);
      if (src === null || src === undefined) return null;
      // Structural streams of the source are never content; copying them would plant stale tables.
      if (src instanceof PdfStream && (isName(src.dict.get("Type"), "XRef") || isName(src.dict.get("Type"), "ObjStm"))) return null;
      if (++this.count > LIMITS.maxObjectsCopied) throw ERR.limit("This PDF has too many objects to process in the browser.");
      const nr = this.w.alloc();
      this.map.set(num, nr);
      this.queue.push([num, nr]);
      return nr;
    }
    value(v, depth) {
      if (depth > LIMITS.maxNesting) throw ERR.corrupt("PDF objects are nested too deeply.");
      if (v instanceof PdfRef) return this.ref(v);
      if (Array.isArray(v)) return v.map((x) => this.value(x, depth + 1));
      if (v instanceof PdfDict) {
        const d = new PdfDict();
        for (const [k, x] of v.map) d.set(k, this.value(x, depth + 1));
        return d;
      }
      if (v instanceof PdfStream) return new PdfStream(this.value(v.dict, depth + 1), v.data);
      return v; // number, bool, null, name, string (immutable in our use)
    }
    drain() {
      while (this.queue.length) {
        const [num, nr] = this.queue.shift();
        this.w.set(nr, this.value(this.doc.get(num), 0));
      }
    }
  }

  /* ================================================================ page assembly */
  function resolveBox(doc, v) {
    const a = doc.resolve(v);
    if (!Array.isArray(a) || a.length < 4) return null;
    const n = a.slice(0, 4).map((x) => doc.resolve(x));
    if (!n.every(isNum)) return null;
    return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
  }
  function normRotate(v) {
    const r = isNum(v) ? Math.round(v / 90) * 90 : 0;
    return ((r % 360) + 360) % 360;
  }
  function pageGeometry(doc, page) {
    const d = page.dict;
    const media = resolveBox(doc, d.has("MediaBox") ? d.get("MediaBox") : page.inh.MediaBox) || [0, 0, 612, 792];
    const crop = resolveBox(doc, d.has("CropBox") ? d.get("CropBox") : page.inh.CropBox) || media;
    const rot = normRotate(doc.resolve(d.has("Rotate") ? d.get("Rotate") : page.inh.Rotate));
    return { media, crop, rotate: rot };
  }

  /* Build a new PDF from [{doc, indexes(0-based)}]. `pageHook(newPageDict, ctx)` may mutate. */
  function assemble(sources, opts) {
    const o = opts || {};
    const w = new PdfWriter();
    const catalogRef = w.alloc();
    const pagesRef = w.alloc();
    const kids = [];
    const copiers = [];
    const plan = [];
    for (const src of sources) {
      const pages = src.doc.pages();
      const pageMap = new Map();
      const copier = new Copier(src.doc, w, pageMap);
      copiers.push(copier);
      const seen = new Set();
      for (const idx of src.indexes) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        const page = pages[idx];
        if (!page) continue;
        const nr = w.alloc();
        if (page.ref) pageMap.set(page.ref.num, nr);
        plan.push({ src, copier, page, nr, index: idx });
        kids.push(nr);
      }
    }
    if (!kids.length) throw ERR.arg("No pages selected.");
    const total = kids.length;
    plan.forEach((p, i) => {
      const { doc } = p.src;
      const geo = pageGeometry(doc, p.page);
      const d = new PdfDict();
      d.set("Type", N("Page"));
      d.set("Parent", pagesRef);
      for (const [k, x] of p.page.dict.map) {
        if (k === "Parent" || k === "Type" || k === "MediaBox" || k === "CropBox" || k === "Rotate") continue;
        d.set(k, p.copier.value(x, 0));
      }
      if (!d.has("Resources")) d.set("Resources", p.page.inh.Resources !== undefined ? p.copier.value(p.page.inh.Resources, 0) : new PdfDict());
      d.set("MediaBox", geo.media);
      const hasCrop = p.page.dict.has("CropBox") || p.page.inh.CropBox !== undefined;
      if (hasCrop) d.set("CropBox", geo.crop);
      if (geo.rotate) d.set("Rotate", geo.rotate);
      if (o.pageHook) o.pageHook(d, { doc, copier: p.copier, geo, writer: w, outIndex: i, total, srcIndex: p.index });
      w.set(p.nr, d);
    });
    const cat = new PdfDict({ Type: N("Catalog"), Pages: pagesRef });
    if (o.keepCatalogOf) {
      const src = sources.find((s) => s.doc === o.keepCatalogOf);
      const copier = copiers[sources.indexOf(src)];
      if (copier) {
        const old = o.keepCatalogOf.catalog();
        for (const [k, x] of old.map) {
          if (k === "Pages" || k === "Type") continue;
          cat.set(k, copier.value(x, 0));
        }
      }
    }
    // A flat outline (bookmarks), one entry per { title, outIndex }: used by Merge for one bookmark per file.
    const marks = Array.isArray(o.outline) ? o.outline.filter((m) => m && Number.isInteger(m.outIndex) && m.outIndex >= 0 && m.outIndex < kids.length).slice(0, 10000) : [];
    if (marks.length) {
      const rootRef = w.alloc();
      const refs = marks.map(() => w.alloc());
      marks.forEach((m, i) => {
        const it = new PdfDict({ Title: strFromText(String(m.title || `Part ${i + 1}`).slice(0, 300)), Parent: rootRef, Dest: [kids[m.outIndex], N("Fit")] });
        if (i > 0) it.set("Prev", refs[i - 1]);
        if (i < refs.length - 1) it.set("Next", refs[i + 1]);
        w.set(refs[i], it);
      });
      w.set(rootRef, new PdfDict({ Type: N("Outlines"), First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
      cat.set("Outlines", rootRef);
      cat.set("PageMode", N("UseOutlines"));
    }
    w.set(catalogRef, cat);
    // Info from the first source, with our producer.
    let infoRef = null;
    const firstDoc = sources[0].doc;
    const oldInfo = firstDoc.resolve(firstDoc.trailer.get("Info"));
    const info = new PdfDict();
    if (oldInfo instanceof PdfDict && !o.stripInfo) {
      for (const [k, x] of oldInfo.map) {
        const v = firstDoc.resolve(x);
        if (v instanceof PdfString || isNum(v) || isName(v) || typeof v === "boolean") info.set(k, v);
      }
    }
    info.set("Producer", strFromText("Oxibench browser-local PDF engine"));
    infoRef = w.add(info);
    for (const c of copiers) c.drain();
    w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: total }));
    return w.finish(catalogRef, { info: infoRef, version: maxVersion(o.minVersion, ...sources.map((s) => s.doc.version)) });
  }

  /* ================================================================ page ranges */
  function parsePageRanges(spec, total) {
    const s = String(spec == null ? "" : spec).trim().toLowerCase();
    if (!Number.isInteger(total) || total < 1) throw ERR.arg("The PDF has no pages.");
    if (s === "" || s === "all" || s === "*") return Array.from({ length: total }, (_, i) => i + 1);
    const out = [];
    const seen = new Set();
    const add = (n) => { if (!seen.has(n)) { seen.add(n); out.push(n); } };
    for (const partRaw of s.split(/[,;]+/)) {
      const part = partRaw.trim();
      if (!part) continue;
      if (part === "odd" || part === "even") {
        for (let i = part === "odd" ? 1 : 2; i <= total; i += 2) add(i);
        continue;
      }
      const m = /^(\d+|last|end)?\s*(?:(-|–|—|\.\.)\s*(\d+|last|end)?)?$/.exec(part);
      if (!m || (!m[1] && !m[2])) throw ERR.arg(`“${part}” is not a page or range. Use forms like 1, 3-5, 7-, odd or even.`);
      const val = (x, dflt) => (x === undefined ? dflt : x === "last" || x === "end" ? total : Number(x));
      const a = val(m[1], 1);
      const b = m[2] ? val(m[3], total) : a;
      if (a < 1 || b < 1 || a > total || b > total) throw ERR.arg(`Page ${a > total || a < 1 ? a : b} is out of range (this PDF has ${total} page${total === 1 ? "" : "s"}).`);
      if (Math.abs(b - a) > LIMITS.maxPages) throw ERR.limit("Range too large.");
      if (a <= b) for (let i = a; i <= b; i++) add(i);
      else for (let i = a; i >= b; i--) add(i);
    }
    if (!out.length) throw ERR.arg("No pages selected.");
    return out;
  }
  function describePages(list) {
    const parts = [];
    let i = 0;
    while (i < list.length) {
      let j = i;
      while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
      parts.push(j > i ? `${list[i]}–${list[j]}` : String(list[i]));
      i = j + 1;
    }
    return parts.join(", ");
  }

  /* ================================================================ fonts & text encoding */
  // Helvetica advance widths (1/1000 em) for 32..126.
  const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  const WIN_HIGH = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
  const WIN_REV = new Map(Object.entries(WIN_HIGH).map(([cp, b]) => [b, String.fromCharCode(Number(cp))]));

  function encodeWinAnsi(text) {
    const out = [];
    let replaced = 0;
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) out.push(cp);
      else if (WIN_HIGH[cp] !== undefined) out.push(WIN_HIGH[cp]);
      else if (cp === 9) { out.push(32, 32, 32, 32); }
      else { out.push(63); replaced++; }
    }
    return { bytes: Uint8Array.from(out), replaced };
  }
  const MAC_HIGH = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄¤‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
  function decodeMacRomanByte(b) {
    if (b >= 0x80) return MAC_HIGH[b - 0x80] || "";
    return decodeWinAnsiByte(b);
  }
  function decodeWinAnsiByte(b) {
    if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
    if (b >= 0xa0) return String.fromCharCode(b);
    if (WIN_REV.has(b)) return WIN_REV.get(b);
    if (b === 9) return " ";
    return "";
  }
  function helvWidth(bytes) {
    let w = 0;
    for (const b of bytes) w += b >= 32 && b <= 126 ? HELV[b - 32] : b >= 0xa0 ? 556 : 500;
    return w;
  }
  function pdfLiteral(bytes) {
    let s = "(";
    for (const b of bytes) {
      if (b === 40 || b === 41 || b === 92) s += "\\" + String.fromCharCode(b);
      else if (b < 32 || b > 126) s += "\\" + b.toString(8).padStart(3, "0");
      else s += String.fromCharCode(b);
    }
    return s + ")";
  }
  const helvFont = (bold) => new PdfDict({ Type: N("Font"), Subtype: N("Type1"), BaseFont: N(bold ? "Helvetica-Bold" : "Helvetica"), Encoding: N("WinAnsiEncoding") });
  const contentStream = (str) => new PdfStream(new PdfDict(), latin1Bytes(str));

  /* ================================================================ generators */
  const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55], a5: [419.53, 595.28] };

  function wrapLine(line, maxW, fontSize) {
    const enc = (s) => encodeWinAnsi(s).bytes;
    const width = (s) => (helvWidth(enc(s)) * fontSize) / 1000;
    if (width(line) <= maxW) return [line];
    const out = [];
    let rest = line;
    while (rest.length && width(rest) > maxW) {
      // longest prefix that fits
      let lo = 1, hi = rest.length, fit = 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (width(rest.slice(0, mid)) <= maxW) { fit = mid; lo = mid + 1; } else hi = mid - 1;
      }
      let cut = rest.lastIndexOf(" ", fit);
      if (cut <= 0) cut = fit;
      out.push(rest.slice(0, cut).replace(/\s+$/, ""));
      rest = rest.slice(cut).replace(/^ /, "");
    }
    if (rest.length || !out.length) out.push(rest);
    return out;
  }

  function textToPdf(text, opts) {
    const o = opts || {};
    const [W, H] = PAGE_SIZES[o.pageSize === "letter" ? "letter" : "a4"];
    const fontSize = Math.min(36, Math.max(6, Number(o.fontSize) || 11));
    const margin = Math.min(144, Math.max(18, Number(o.margin) || 64));
    const leading = Math.round(fontSize * 1.35 * 100) / 100;
    const maxW = W - margin * 2;
    const perPage = Math.max(1, Math.floor((H - margin * 2) / leading));
    const src = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (src.length > 50 * 1024 * 1024) throw ERR.limit("Text is larger than 50 MB.");
    const lines = [];
    for (const raw of src.split("\n")) for (const l of wrapLine(raw, maxW, fontSize)) lines.push(l);
    const pages = [];
    for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
    if (!pages.length) pages.push([""]);
    if (pages.length > LIMITS.maxPages) throw ERR.limit("Text would produce too many pages.");

    const w = new PdfWriter();
    const catRef = w.alloc();
    const pagesRef = w.alloc();
    const fontRef = w.add(helvFont(false));
    const kids = [];
    let replaced = 0;
    for (const pl of pages) {
      const ops = ["BT", `/F1 ${fmtNum(fontSize)} Tf`, `${fmtNum(leading)} TL`, `${fmtNum(margin)} ${fmtNum(H - margin - fontSize)} Td`];
      pl.forEach((line, i) => {
        if (i > 0) ops.push("T*");
        if (line.length) {
          const e = encodeWinAnsi(line);
          replaced += e.replaced;
          ops.push(`${pdfLiteral(e.bytes)} Tj`);
        }
      });
      ops.push("ET");
      const cRef = w.add(contentStream(ops.join("\n") + "\n"));
      kids.push(w.add(new PdfDict({
        Type: N("Page"), Parent: pagesRef, MediaBox: [0, 0, W, H], Contents: cRef,
        Resources: new PdfDict({ Font: new PdfDict({ F1: fontRef }), ProcSet: [N("PDF"), N("Text")] }),
      })));
    }
    w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
    w.set(catRef, new PdfDict({ Type: N("Catalog"), Pages: pagesRef }));
    const info = new PdfDict({ Producer: strFromText("Oxibench browser-local PDF engine") });
    if (o.title) info.set("Title", strFromText(String(o.title).slice(0, 500)));
    const out = w.finish(catRef, { info: w.add(info), version: "1.4" });
    textToPdf.lastReplaced = replaced;
    return out;
  }

  function makeSamplePdf() {
    const w = new PdfWriter();
    const catRef = w.alloc();
    const pagesRef = w.alloc();
    const f1 = w.add(helvFont(false));
    const f2 = w.add(helvFont(true));
    const res = () => new PdfDict({ Font: new PdfDict({ F1: f1, F2: f2 }), ProcSet: [N("PDF"), N("Text")] });
    const t = (font, size, x, y, s) => `BT /${font} ${size} Tf ${x} ${y} Td ${pdfLiteral(encodeWinAnsi(s).bytes)} Tj ET`;
    const pageOps = [
      [
        "0.38 0.31 0.86 rg 0 712 612 80 re f",
        "1 g", t("F2", 26, 56, 742, "Oxibench Sample Document"),
        "0.15 g", t("F2", 16, 56, 660, "Page one: a quick tour"),
        t("F1", 12, 56, 630, "A sample PDF to try the tools on."),
        t("F1", 12, 56, 612, "Try merging, splitting, rotating, watermarking or numbering it."),
        t("F1", 12, 56, 594, "Every byte stays on your device."),
        "0.93 0.94 0.98 rg 56 420 500 140 re f", "0.38 0.31 0.86 RG 1.5 w 56 420 500 140 re S",
        "0.15 g", t("F2", 14, 76, 530, "Alpha section"),
        t("F1", 12, 76, 506, "Merge combines several PDFs into one file."),
        t("F1", 12, 76, 488, "Split pulls out the pages you choose."),
      ],
      [
        "0.06 0.6 0.5 rg 0 712 612 80 re f",
        "1 g", t("F2", 26, 56, 742, "Oxibench Sample Document"),
        "0.15 g", t("F2", 16, 56, 660, "Page two: the details"),
        t("F1", 12, 56, 630, "Bravo section: rotate pages by 90, 180 or 270 degrees."),
        t("F1", 12, 56, 612, "Stamp a diagonal watermark or add page numbers."),
        t("F1", 12, 56, 594, "Extract the text of every page instantly."),
        "0.06 0.6 0.5 RG 2 w 56 560 m 556 560 l S",
      ],
    ];
    const kids = pageOps.map((ops) => w.add(new PdfDict({
      Type: N("Page"), Parent: pagesRef, MediaBox: [0, 0, 612, 792], Resources: res(),
      Contents: w.add(contentStream(ops.join("\n") + "\n")),
    })));
    w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
    w.set(catRef, new PdfDict({ Type: N("Catalog"), Pages: pagesRef }));
    const info = w.add(new PdfDict({ Title: strFromText("Oxibench Sample Document"), Producer: strFromText("Oxibench browser-local PDF engine") }));
    return w.finish(catRef, { info, version: "1.4" });
  }

  function buildPdfFromJpegs(images, opts) {
    const o = opts || {};
    if (!Array.isArray(images) || !images.length) throw ERR.arg("Add at least one image.");
    if (images.length > LIMITS.maxPages) throw ERR.limit("Too many images.");
    const sizeKey = Object.prototype.hasOwnProperty.call(PAGE_SIZES, o.pageSize) ? o.pageSize : "fit";
    const margin = Math.max(0, Math.min(288, Number(o.margin) || 0));
    const orient = o.orientation === "portrait" || o.orientation === "landscape" ? o.orientation : "auto";
    const w = new PdfWriter();
    const catRef = w.alloc();
    const pagesRef = w.alloc();
    const kids = [];
    images.forEach((im, i) => {
      // JPEG bytes as they are (DCTDecode), or lossless zlib-compressed RGB (FlateDecode) for PNG-like sources.
      const flate = im && im.flateBytes instanceof Uint8Array;
      const bytes = im && (flate ? im.flateBytes : im.jpegBytes);
      const iw = im && im.w, ih = im && im.h;
      if (!(bytes instanceof Uint8Array) || bytes.length < 4 || (flate ? bytes[0] !== 0x78 : bytes[0] !== 0xff || bytes[1] !== 0xd8)) throw ERR.arg(`Image ${i + 1} is not ${flate ? "zlib" : "JPEG"} data.`);
      if (!Number.isInteger(iw) || !Number.isInteger(ih) || iw < 1 || ih < 1 || iw > 65535 || ih > 65535) throw ERR.arg(`Image ${i + 1} has invalid dimensions.`);
      const comps = !flate && im.components === 1 ? 1 : 3;
      const imgRef = w.add(new PdfStream(new PdfDict({
        Type: N("XObject"), Subtype: N("Image"), Width: iw, Height: ih,
        ColorSpace: N(comps === 1 ? "DeviceGray" : "DeviceRGB"), BitsPerComponent: 8, Filter: N(flate ? "FlateDecode" : "DCTDecode"),
      }), bytes));
      const natW = (iw * 72) / 96, natH = (ih * 72) / 96;
      let PW, PH;
      if (sizeKey === "fit") {
        PW = natW + margin * 2; PH = natH + margin * 2;
      } else {
        [PW, PH] = PAGE_SIZES[sizeKey];
        const landscape = orient === "landscape" || (orient === "auto" && iw > ih);
        if (landscape) [PW, PH] = [PH, PW];
      }
      const boxW = Math.max(1, PW - margin * 2), boxH = Math.max(1, PH - margin * 2);
      // "cover" fills the box and lets the page's margin clip the overflow.
      const cover = o.fit === "cover" && sizeKey !== "fit";
      const scale = sizeKey === "fit" ? 1 : (cover ? Math.max : Math.min)(boxW / natW, boxH / natH);
      const dw = natW * scale, dh = natH * scale;
      const x = (PW - dw) / 2, y = (PH - dh) / 2;
      const clip = cover ? `${fmtNum(margin)} ${fmtNum(margin)} ${fmtNum(boxW)} ${fmtNum(boxH)} re W n ` : "";
      const content = `q ${clip}${fmtNum(dw)} 0 0 ${fmtNum(dh)} ${fmtNum(x)} ${fmtNum(y)} cm /Im0 Do Q\n`;
      kids.push(w.add(new PdfDict({
        Type: N("Page"), Parent: pagesRef, MediaBox: [0, 0, PW, PH],
        Resources: new PdfDict({ XObject: new PdfDict({ Im0: imgRef }), ProcSet: [N("PDF"), N(comps === 1 ? "ImageB" : "ImageC")] }),
        Contents: w.add(contentStream(content)),
      })));
    });
    w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
    w.set(catRef, new PdfDict({ Type: N("Catalog"), Pages: pagesRef }));
    const info = new PdfDict({ Producer: strFromText("Oxibench browser-local PDF engine") });
    if (o.title) info.set("Title", strFromText(String(o.title).slice(0, 500)));
    return w.finish(catRef, { info: w.add(info), version: "1.4" });
  }

  /** A picture as the PDF writer wants it: JPEG bytes (a plain JPEG goes in untouched) or exact RGB for
   *  PNG, GIF and BMP. Used by Images to PDF and by the converter. */
  async function imageForPdf(file, o) {
    const { quality = 0.9, lossless = true, rot = 0 } = o || {};
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ji = jpegInfo(bytes);
    // PNG, GIF and BMP are usually screenshots, drawings or scans of text: keep their pixels exact.
    const sharp = lossless && !ji && (/^image\/(png|gif|bmp)$/.test(file.type) || /\.(png|gif|bmp)$/i.test(file.name || ""));
    if (!rot && ji && (ji.components === 1 || ji.components === 3) && ji.orientation === 1 && ji.w * ji.h <= LIMITS.maxImagePixels) {
      return { jpegBytes: bytes, w: ji.w, h: ji.h, components: ji.components };
    }
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes], { type: file.type || "image/png" }), { imageOrientation: "from-image" }); } catch {
      throw ERR.arg(`${file.name} could not be read as an image by this browser.`);
    }
    if (bmp.width * bmp.height > LIMITS.maxImagePixels) { bmp.close(); throw ERR.limit(`${file.name} is larger than 80 megapixels.`); }
    const scale = Math.min(1, 8000 / Math.max(bmp.width, bmp.height));
    const iw = Math.max(1, Math.round(bmp.width * scale)), ih = Math.max(1, Math.round(bmp.height * scale));
    const turned = rot % 180 !== 0;
    const cw = turned ? ih : iw, ch = turned ? iw : ih;
    const canvas = document.createElement("canvas");
    canvas.width = cw; canvas.height = ch;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, cw, ch);
    g.translate(cw / 2, ch / 2);
    g.rotate((rot * Math.PI) / 180);
    g.drawImage(bmp, -iw / 2, -ih / 2, iw, ih);
    bmp.close();
    if (sharp && cw * ch <= 25e6) {
      const px = g.getImageData(0, 0, cw, ch).data;
      canvas.width = canvas.height = 0;
      const rgb = new Uint8Array(cw * ch * 3);
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) { rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2]; }
      const z = new Uint8Array(await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
      return { flateBytes: z, w: cw, h: ch, components: 3 };
    }
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
    canvas.width = canvas.height = 0;
    if (!blob) throw ERR.arg(`${file.name} could not be encoded.`);
    return { jpegBytes: new Uint8Array(await blob.arrayBuffer()), w: cw, h: ch, components: 3 };
  }

  /* JPEG SOF + EXIF orientation reader (for pass-through embedding). */
  function jpegInfo(u8) {
    if (!(u8 instanceof Uint8Array) || u8.length < 4 || u8[0] !== 0xff || u8[1] !== 0xd8) return null;
    let p = 2, orientation = 1, out = null, adobe = false;
    while (p + 4 <= u8.length) {
      if (u8[p] !== 0xff) { p++; continue; }
      const m = u8[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      if (m === 0xd9 || m === 0xda) break;
      const len = (u8[p + 2] << 8) | u8[p + 3];
      if (len < 2 || p + 2 + len > u8.length) break;
      const seg = p + 4;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && len >= 8) {
        out = { h: (u8[seg + 1] << 8) | u8[seg + 2], w: (u8[seg + 3] << 8) | u8[seg + 4], components: u8[seg + 5], sof: m };
      } else if (m === 0xe1 && len > 14 && u8[seg] === 0x45 && u8[seg + 1] === 0x78 && u8[seg + 2] === 0x69 && u8[seg + 3] === 0x66) {
        const t = seg + 6;
        const le = u8[t] === 0x49;
        const r16 = (q) => (q + 1 < u8.length ? (le ? u8[q] | (u8[q + 1] << 8) : (u8[q] << 8) | u8[q + 1]) : 0);
        const r32 = (q) => (q + 3 < u8.length ? (le ? (u8[q] | (u8[q + 1] << 8) | (u8[q + 2] << 16)) + u8[q + 3] * 16777216 : u8[q] * 16777216 + ((u8[q + 1] << 16) | (u8[q + 2] << 8) | u8[q + 3])) : 0);
        const ifd = t + r32(t + 4);
        const cnt = r16(ifd);
        for (let i = 0; i < cnt && i < 256; i++) {
          const e = ifd + 2 + i * 12;
          if (e + 12 > seg + len - 2) break;
          if (r16(e) === 0x0112) { orientation = r16(e + 8) || 1; break; }
        }
      } else if (m === 0xee) adobe = true;
      p += 2 + len;
    }
    if (!out || !out.w || !out.h) return null;
    out.orientation = orientation;
    out.adobe = adobe;
    return out;
  }

  /* ================================================================ edit operations */
  async function mergePdfs(buffers, opts) {
    try {
      if (!Array.isArray(buffers) || buffers.length < 1) throw ERR.arg("Add at least one PDF.");
      const sources = [];
      for (let i = 0; i < buffers.length; i++) {
        try {
          const doc = await openDoc(buffers[i]);
          sources.push({ doc, indexes: doc.pages().map((_, k) => k) });
        } catch (e) {
          const err = wrapErr(e);
          err.fileIndex = i;
          err.message = `File ${i + 1}: ${err.message}`;
          throw err;
        }
      }
      // Optional bookmarks: opts.titles[i] names file i; the entry points at its first page.
      const titles = opts && Array.isArray(opts.titles) ? opts.titles : null;
      let at = 0;
      const outline = titles ? sources.map((src, i) => { const m = { title: titles[i], outIndex: at }; at += src.indexes.length; return m; }) : null;
      return assemble(sources, { outline });
    } catch (e) { throw wrapErr(e); }
  }

  async function splitPdf(buf, pages1Based) {
    try {
      const doc = await openDoc(buf);
      const total = doc.pages().length;
      const list = Array.isArray(pages1Based) ? pages1Based : parsePageRanges(pages1Based, total);
      for (const n of list) if (!Number.isInteger(n) || n < 1 || n > total) throw ERR.arg(`Page ${n} is out of range (this PDF has ${total} pages).`);
      return assemble([{ doc, indexes: list.map((n) => n - 1) }], {});
    } catch (e) { throw wrapErr(e); }
  }

  /* One single-page PDF per listed page, opening (and decompressing) the source only once. */
  async function splitPdfPages(buf, pages1Based) {
    try {
      const doc = await openDoc(buf);
      const total = doc.pages().length;
      const list = Array.isArray(pages1Based) ? pages1Based : parsePageRanges(pages1Based, total);
      for (const n of list) if (!Number.isInteger(n) || n < 1 || n > total) throw ERR.arg(`Page ${n} is out of range (this PDF has ${total} pages).`);
      return list.map((n) => assemble([{ doc, indexes: [n - 1] }], {}));
    } catch (e) { throw wrapErr(e); }
  }

  function selectedSet(pages1Based, total) {
    if (pages1Based === undefined || pages1Based === null || pages1Based === "") return null;
    const list = Array.isArray(pages1Based) ? pages1Based : parsePageRanges(pages1Based, total);
    return new Set(list.map((n) => n - 1));
  }

  async function rotatePdf(buf, angle, pages1Based) {
    try {
      const a = Number(angle);
      if (![90, 180, 270, -90].includes(a)) throw ERR.arg("Angle must be 90, 180 or 270.");
      const doc = await openDoc(buf);
      const total = doc.pages().length;
      const sel = selectedSet(pages1Based, total);
      return assemble([{ doc, indexes: doc.pages().map((_, k) => k) }], {
        keepCatalogOf: doc,
        pageHook(d, c) {
          if (sel && !sel.has(c.srcIndex)) return;
          const r = normRotate(c.geo.rotate + a);
          if (r) d.set("Rotate", r); else d.delete("Rotate");
        },
      });
    } catch (e) { throw wrapErr(e); }
  }

  /** Turn each page by its own angle: turnOf(srcIndex0) gives a multiple of 90 (0 leaves the page alone). */
  async function rotatePagesPdf(buf, turnOf) {
    try {
      const doc = await openDoc(buf);
      return assemble([{ doc, indexes: doc.pages().map((_, k) => k) }], {
        keepCatalogOf: doc,
        pageHook(d, c) {
          const t = Number(turnOf(c.srcIndex)) || 0;
          if (!t) return;
          const r = normRotate(c.geo.rotate + t);
          if (r) d.set("Rotate", r); else d.delete("Rotate");
        },
      });
    } catch (e) { throw wrapErr(e); }
  }

  function uniqueKey(dict, base) {
    let k = base, i = 1;
    while (dict.has(k)) k = `${base}${i++}`;
    return k;
  }
  /* Matrix that maps "visual" coordinates (origin at the displayed bottom-left) to user space. */
  function visualMatrix(geo) {
    const [x0, y0, x1, y1] = geo.crop;
    switch (geo.rotate) {
      case 90: return { m: [0, 1, -1, 0, x1, y0], W: y1 - y0, H: x1 - x0 };
      case 180: return { m: [-1, 0, 0, -1, x1, y1], W: x1 - x0, H: y1 - y0 };
      case 270: return { m: [0, -1, 1, 0, x0, y1], W: y1 - y0, H: x1 - x0 };
      default: return { m: [1, 0, 0, 1, x0, y0], W: x1 - x0, H: y1 - y0 };
    }
  }

  /**
   * Where each image XObject is drawn: object number → the highest resolution (pixels per inch) it is
   * placed at on any page. Follows q/Q/cm and forms; ignores text and inline images. Images the scan
   * cannot see (drawn from patterns, say) are simply absent.
   */
  async function imagePlacements(doc, pages) {
    const out = new Map();
    const budget = { left: LIMITS.maxInflateTotal };
    const pagesInches = (page) => { const vm = visualMatrix(pageGeometry(doc, page)); return Math.max(vm.W, vm.H); };
    async function run(data, resources, ctm0, depth, forms, pageMax) {
      if (depth > 8) return;
      const lx = new Lexer(data, 0);
      const a = [];
      let ctm = ctm0.slice();
      const stack = [];
      for (let guard = 0; guard < 20000000; guard++) {
        const t = lx.next();
        if (t.t === "eof") break;
        if (t.t !== "kw") {
          if (t.t === "]" || t.t === ">>" || t.t === "junk" || t.t === "{" || t.t === "}") continue;
          let v;
          try { v = parseValue(lx, 0, t); } catch { v = null; }
          a.push(v);
          if (a.length > 4096) a.splice(0, a.length - 64);
          continue;
        }
        const num = (i) => (isNum(a[a.length - i]) ? a[a.length - i] : 0);
        switch (t.v) {
          case "BI": {
            // Skip the inline image's data so its bytes are not read as operators.
            let p = lx.pos;
            for (;;) {
              const ei = indexOfBytes(data, "EI", p);
              if (ei < 0) { lx.pos = data.length; break; }
              const after = data[ei + 2];
              if (WS[data[ei - 1]] && (after === undefined || WS[after] || DELIM[after])) { lx.pos = ei + 2; break; }
              p = ei + 2;
            }
            break;
          }
          case "q": stack.push(ctm.slice()); if (stack.length > 512) stack.shift(); break;
          case "Q": if (stack.length) ctm = stack.pop(); break;
          case "cm": if (a.length >= 6) ctm = mul([num(6), num(5), num(4), num(3), num(2), num(1)], ctm); break;
          case "Do": {
            const nm = a[a.length - 1];
            const xo = resources instanceof PdfDict ? doc.resolve(resources.get("XObject")) : null;
            const ref = xo instanceof PdfDict && nm instanceof PdfName ? xo.get(nm.v) : null;
            const x = ref instanceof PdfRef ? doc.get(ref.num) : null;
            if (!(x instanceof PdfStream)) break;
            if (isName(x.dict.get("Subtype"), "Image")) {
              const iw = x.dict.get("Width"), ih = x.dict.get("Height");
              // The unit square drawn through the CTM: its two sides, in points (never larger than the page).
              const wPt = Math.min(pageMax, Math.hypot(ctm[0], ctm[1])), hPt = Math.min(pageMax, Math.hypot(ctm[2], ctm[3]));
              if (isNum(iw) && isNum(ih) && wPt > 0.5 && hPt > 0.5) {
                const dpi = Math.max(iw / (wPt / 72), ih / (hPt / 72));
                out.set(ref.num, Math.max(out.get(ref.num) || 0, dpi));
              }
            } else if (isName(x.dict.get("Subtype"), "Form") && !forms.has(ref.num)) {
              let fd = null;
              try { fd = await decodeStream(doc, x, budget); } catch { fd = null; }
              if (fd) {
                const mtx = doc.resolve(x.dict.get("Matrix"));
                const fm = Array.isArray(mtx) && mtx.length === 6 && mtx.every((v) => isNum(doc.resolve(v))) ? mtx.map((v) => doc.resolve(v)) : [1, 0, 0, 1, 0, 0];
                const fres = doc.resolve(x.dict.get("Resources"));
                forms.add(ref.num);
                await run(fd, fres instanceof PdfDict ? fres : resources, mul(fm, ctm), depth + 1, forms, pageMax);
                forms.delete(ref.num);
              }
            }
            break;
          }
          default: break;
        }
        a.length = 0;
      }
    }
    for (const page of pages) {
      const res = doc.resolve(page.dict.has("Resources") ? page.dict.get("Resources") : page.inh.Resources);
      const cv = doc.resolve(page.dict.get("Contents"));
      const parts = [];
      for (const st of Array.isArray(cv) ? cv.map((x) => doc.resolve(x)) : [cv]) {
        if (!(st instanceof PdfStream)) continue;
        try { const d = await decodeStream(doc, st, budget); if (d) parts.push(d, Uint8Array.of(10)); } catch { /* unreadable part: skip */ }
      }
      await run(concatBytes(parts), res, [1, 0, 0, 1, 0, 0], 0, new Set(), pagesInches(page));
    }
    return out;
  }

  /**
   * Re-encode the JPEG photos of a PDF with the browser's own codec: downsample to `maxDpi`, then
   * JPEG at `quality` (10-100). A photo is only replaced when that saves at least 10 %. The placed
   * size is bounded by the page it sits on, so a photo is never shrunk below `maxDpi` at its real size.
   * Returns { bytes, changed, saved } or null when nothing got smaller.
   */
  async function recompressImages(buf, opts) {
    const o = opts || {};
    const quality = Math.min(1, Math.max(0.1, (Number(o.quality) || 75) / 100));
    const maxDpi = Math.min(1200, Math.max(36, Number(o.maxDpi) || 150));
    const cancelled = typeof o.cancelled === "function" ? o.cancelled : () => false;
    try {
      const doc = await openDoc(buf);
      const pages = doc.pages();
      const found = new Map(); // object number → { W, H } of the largest page it is on, in inches
      const visit = (resV, W, H, depth) => {
        const res = doc.resolve(resV);
        if (!(res instanceof PdfDict) || depth > 4) return;
        const xo = doc.resolve(res.get("XObject"));
        if (!(xo instanceof PdfDict)) return;
        for (const k of xo.keys()) {
          const ref = xo.get(k);
          if (!(ref instanceof PdfRef)) continue;
          const st = doc.get(ref.num);
          if (!(st instanceof PdfStream)) continue;
          if (isName(st.dict.get("Subtype"), "Image")) {
            const cur = found.get(ref.num);
            if (!cur || W * H > cur.W * cur.H) found.set(ref.num, { W, H });
          } else if (isName(st.dict.get("Subtype"), "Form")) visit(st.dict.get("Resources"), W, H, depth + 1);
        }
      };
      for (const pg of pages) {
        const vm = visualMatrix(pageGeometry(doc, pg));
        visit(pg.dict.has("Resources") ? pg.dict.get("Resources") : pg.inh.Resources, Math.max(vm.W, vm.H) / 72, Math.max(vm.W, vm.H) / 72, 0);
      }
      let placed = new Map();
      try { placed = await imagePlacements(doc, pages); } catch (e) { if (e instanceof PdfError && e.code === "TOO_LARGE") throw e; }
      let changed = 0, saved = 0, done = 0;
      for (const [num, pageIn] of found) {
        if (cancelled()) throw Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" });
        if (typeof o.progress === "function") o.progress(++done, found.size);
        const st = doc.get(num);
        const d = st.dict;
        const filt = d.get("Filter");
        const dct = isName(filt, "DCTDecode") || (Array.isArray(filt) && filt.length === 1 && isName(filt[0], "DCTDecode"));
        const iw = d.get("Width"), ih = d.get("Height");
        if (!dct || d.has("Decode") || d.has("ImageMask") || d.has("SMaskInData") || d.get("BitsPerComponent") !== 8) continue;
        if (!Number.isInteger(iw) || !Number.isInteger(ih) || iw < 8 || ih < 8 || iw * ih > LIMITS.maxImagePixels) continue;
        // Only RGB and grey: CMYK and indexed JPEGs do not survive the browser's decoder faithfully.
        let cs = doc.resolve(d.get("ColorSpace"));
        if (Array.isArray(cs) && isName(cs[0], "ICCBased")) { const icc = doc.resolve(cs[1]); const n = icc instanceof PdfStream ? icc.dict.get("N") : 0; cs = n === 3 ? N("DeviceRGB") : n === 1 ? N("DeviceGray") : null; }
        if (!isName(cs, "DeviceRGB") && !isName(cs, "DeviceGray")) continue;
        // The scanned placement when there is one; otherwise the page bounds the placed size from
        // above, which gives the lowest resolution it can have (never shrinks too far).
        const low = placed.get(num) || Math.max(iw / pageIn.W, ih / pageIn.H);
        const k = low > maxDpi * 1.05 ? maxDpi / low : 1;
        const nw = Math.max(1, Math.round(iw * k)), nh = Math.max(1, Math.round(ih * k));
        let bmp;
        try { bmp = await createImageBitmap(new Blob([st.data], { type: "image/jpeg" })); } catch { continue; }
        if (bmp.width !== iw || bmp.height !== ih) { bmp.close(); continue; }
        const cv = document.createElement("canvas");
        cv.width = nw; cv.height = nh;
        const g = cv.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(bmp, 0, 0, nw, nh);
        bmp.close();
        const blob = await new Promise((r) => cv.toBlob(r, "image/jpeg", quality));
        cv.width = cv.height = 0;
        if (!blob) continue;
        const out = new Uint8Array(await blob.arrayBuffer());
        if (out.length > st.data.length * 0.9) continue;
        saved += st.data.length - out.length;
        st.data = out;
        d.set("Width", nw); d.set("Height", nh); d.set("BitsPerComponent", 8); d.set("Filter", N("DCTDecode"));
        d.set("ColorSpace", N("DeviceRGB"));
        d.delete("DecodeParms"); d.delete("Length");
        changed++;
      }
      if (!changed) return null;
      const bytes = assemble([{ doc, indexes: pages.map((_, i) => i) }], { keepCatalogOf: doc });
      return { bytes: await bytes, changed, saved };
    } catch (e) { if (e && e.code === "E-CANCELLED") throw e; throw wrapErr(e); }
  }

  /**
   * Every image the pages draw (image XObjects, also inside forms), once each, in page order.
   * JPEG (DCTDecode) and JPEG 2000 come out byte for byte; other images are decoded here (8-bit RGB,
   * grey, CMYK, indexed and 1-bit, with their soft mask as transparency) and given back as RGBA pixels
   * for the caller to encode. Returns { images: [{ page, w, h, kind: "jpeg"|"jp2"|"rgba", bytes?, rgba? }], skipped }.
   */
  async function extractPdfImages(buf, opts) {
    const o = opts || {};
    const minSide = Math.max(1, Number(o.minSide) || 1);
    const pageSet = Array.isArray(o.pages) && o.pages.length ? new Set(o.pages) : null;
    const cancelled = typeof o.cancelled === "function" ? o.cancelled : () => false;
    try {
      const doc = await openDoc(buf);
      const pages = doc.pages();
      const order = []; // [ref num, page (1-based)]
      const seen = new Set();
      const visit = (resV, pageNo, depth, forms) => {
        const res = doc.resolve(resV);
        if (!(res instanceof PdfDict) || depth > 6) return;
        const xo = doc.resolve(res.get("XObject"));
        if (!(xo instanceof PdfDict)) return;
        for (const k of xo.keys()) {
          const ref = xo.get(k);
          if (!(ref instanceof PdfRef)) continue;
          const st = doc.get(ref.num);
          if (!(st instanceof PdfStream)) continue;
          if (isName(st.dict.get("Subtype"), "Image")) {
            if (!seen.has(ref.num)) { seen.add(ref.num); order.push([ref.num, pageNo]); }
          } else if (isName(st.dict.get("Subtype"), "Form") && !forms.has(ref.num)) {
            forms.add(ref.num);
            visit(st.dict.get("Resources"), pageNo, depth + 1, forms);
          }
        }
      };
      pages.forEach((pg, i) => {
        if (pageSet && !pageSet.has(i + 1)) return;
        visit(pg.dict.has("Resources") ? pg.dict.get("Resources") : pg.inh.Resources, i + 1, 0, new Set());
      });
      if (order.length > 5000) throw ERR.limit("This PDF has more than 5000 images.");
      const budget = { left: LIMITS.maxInflateTotal };
      const images = [];
      let skipped = 0, done = 0;
      const filterNames = (d) => { let f = doc.resolve(d.get("Filter")); if (f instanceof PdfName) f = [f]; return Array.isArray(f) ? f.map((x) => { const v = doc.resolve(x); return v instanceof PdfName ? v.v : ""; }) : []; };
      // The colour space as { n, kind, base?, lookup?, hival? }.
      const colorOf = (csV, depth = 0) => {
        const cs = doc.resolve(csV);
        if (depth > 4) return null;
        if (isName(cs, "DeviceRGB") || isName(cs, "CalRGB") || isName(cs, "RGB")) return { n: 3, kind: "rgb" };
        if (isName(cs, "DeviceGray") || isName(cs, "CalGray") || isName(cs, "G")) return { n: 1, kind: "gray" };
        if (isName(cs, "DeviceCMYK") || isName(cs, "CMYK")) return { n: 4, kind: "cmyk" };
        if (Array.isArray(cs) && cs.length) {
          const head = doc.resolve(cs[0]);
          if (isName(head, "ICCBased")) { const icc = doc.resolve(cs[1]); const n = icc instanceof PdfStream ? icc.dict.get("N") : 0; return n === 3 ? { n: 3, kind: "rgb" } : n === 1 ? { n: 1, kind: "gray" } : n === 4 ? { n: 4, kind: "cmyk" } : null; }
          if (isName(head, "CalRGB")) return { n: 3, kind: "rgb" };
          if (isName(head, "CalGray")) return { n: 1, kind: "gray" };
          if (isName(head, "Indexed") || isName(head, "I")) {
            const base = colorOf(cs[1], depth + 1);
            const hival = doc.resolve(cs[2]);
            let lk = doc.resolve(cs[3]);
            if (!base || base.kind === "indexed" || !isNum(hival)) return null;
            if (lk instanceof PdfString) lk = lk.bytes || lk.v;
            return { n: 1, kind: "indexed", base, hival: Math.max(0, Math.min(255, hival | 0)), lookupV: lk };
          }
        }
        return null;
      };
      for (const [num, pageNo] of order) {
        if (cancelled()) throw Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" });
        if (typeof o.progress === "function") o.progress(++done, order.length);
        const st = doc.get(num);
        const d = st.dict;
        const w = d.get("Width"), h = d.get("Height");
        if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) { skipped++; continue; }
        if (w < minSide && h < minSide) continue;
        if (w * h > LIMITS.maxImagePixels) { skipped++; continue; }
        const fl = filterNames(d);
        const last = fl[fl.length - 1];
        if (last === "DCTDecode" || last === "DCT" || last === "JPXDecode") {
          let bytes = st.data;
          if (fl.length > 1) {
            // Outer filters (Flate around the JPEG) are undone; the JPEG itself is kept as it is.
            const inner = new PdfStream(new PdfDict({ Filter: fl.slice(0, -1).map((x) => N(x)) }), st.data);
            try { bytes = await decodeStream(doc, inner, budget); } catch { bytes = null; }
            if (!bytes) { skipped++; continue; }
          }
          images.push({ page: pageNo, w, h, kind: last === "JPXDecode" ? "jp2" : "jpeg", bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
          continue;
        }
        let data = null;
        try { data = await decodeStream(doc, st, budget); } catch (e) { if (e instanceof PdfError && e.code === "LIMIT") throw e; data = null; }
        if (!data) { skipped++; continue; }
        const mask = d.get("ImageMask") === true;
        const bpc = mask ? 1 : d.get("BitsPerComponent");
        const cs = mask ? { n: 1, kind: "gray" } : colorOf(d.get("ColorSpace"));
        if (!cs || ![1, 2, 4, 8].includes(bpc) || (cs.kind !== "indexed" && bpc !== 8 && !(cs.kind === "gray"))) { skipped++; continue; }
        const rowBytes = Math.ceil((w * cs.n * bpc) / 8);
        if (data.length < rowBytes * h) { skipped++; continue; }
        const rgba = new Uint8ClampedArray(w * h * 4);
        const sample = (row, i) => { // the i-th sample of a row, 0..(2^bpc - 1)
          if (bpc === 8) return data[row + i];
          const bit = i * bpc;
          return (data[row + (bit >> 3)] >> (8 - bpc - (bit & 7))) & ((1 << bpc) - 1);
        };
        const maxV = (1 << bpc) - 1;
        let lookup = null;
        if (cs.kind === "indexed") {
          let lk = cs.lookupV;
          if (lk instanceof PdfStream) { try { lk = await decodeStream(doc, lk, budget); } catch { lk = null; } }
          if (typeof lk === "string") lk = latin1Bytes(lk);
          if (!(lk instanceof Uint8Array)) { skipped++; continue; }
          lookup = lk;
        }
        const dec = doc.resolve(d.get("Decode"));
        const inv = Array.isArray(dec) && dec.length >= 2 && doc.resolve(dec[0]) === 1 && doc.resolve(dec[1]) === 0;
        for (let y = 0; y < h; y++) {
          const row = y * rowBytes;
          for (let x = 0; x < w; x++) {
            const p = (y * w + x) * 4;
            let r, g, b, a = 255;
            if (cs.kind === "indexed") {
              const ix = Math.min(cs.hival, sample(row, x)) * cs.base.n;
              if (cs.base.kind === "rgb") { r = lookup[ix]; g = lookup[ix + 1]; b = lookup[ix + 2]; }
              else if (cs.base.kind === "gray") { r = g = b = lookup[ix]; }
              else { const c = lookup[ix] / 255, m = lookup[ix + 1] / 255, yy = lookup[ix + 2] / 255, k = lookup[ix + 3] / 255; r = 255 * (1 - c) * (1 - k); g = 255 * (1 - m) * (1 - k); b = 255 * (1 - yy) * (1 - k); }
            } else if (cs.kind === "gray") {
              let v = Math.round((sample(row, x) / maxV) * 255);
              if (inv) v = 255 - v;
              if (mask) { a = v ? 0 : 255; v = 0; } // a stencil mask: 0 paints (black), 1 is see-through
              r = g = b = v;
            } else if (cs.kind === "rgb") { const i = row + x * 3; r = data[i]; g = data[i + 1]; b = data[i + 2]; }
            else { const i = row + x * 4; let c = data[i], m = data[i + 1], yy = data[i + 2], k = data[i + 3]; if (inv) { c = 255 - c; m = 255 - m; yy = 255 - yy; k = 255 - k; } r = 255 - Math.min(255, c + k); g = 255 - Math.min(255, m + k); b = 255 - Math.min(255, yy + k); }
            rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = a;
          }
        }
        // A soft mask of the same size becomes the alpha channel.
        const sm = d.get("SMask") instanceof PdfRef ? doc.get(d.get("SMask").num) : null;
        if (sm instanceof PdfStream && sm.dict.get("Width") === w && sm.dict.get("Height") === h && sm.dict.get("BitsPerComponent") === 8) {
          let md = null;
          try { md = await decodeStream(doc, sm, budget); } catch { md = null; }
          if (md && md.length >= w * h) for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = md[i];
        }
        images.push({ page: pageNo, w, h, kind: "rgba", rgba });
        await new Promise((r) => setTimeout(r, 0));
      }
      return { images, skipped, pages: pages.length };
    } catch (e) { if (e && e.code === "E-CANCELLED") throw e; throw wrapErr(e); }
  }

  async function stampPdf(buf, opts) {
    try {
      const o = opts || {};
      const wm = typeof o.watermark === "string" ? o.watermark.trim().slice(0, 200) : "";
      const numbers = Boolean(o.pageNumbers);
      // A picture mark: { w, h, data (Flate RGB), alpha (Flate grey, optional) }, sized as a fraction of the page width.
      const img = o.image && Number.isInteger(o.image.w) && Number.isInteger(o.image.h) && o.image.w > 0 && o.image.h > 0 && o.image.w <= 8000 && o.image.h <= 8000 && o.image.data instanceof Uint8Array ? o.image : null;
      if (o.image && !img) throw ERR.arg("The watermark picture could not be read.");
      const imgScale = Math.min(1, Math.max(0.02, Number(o.imageScale) || 0.4));
      if (!wm && !numbers && !img) throw ERR.arg("Nothing to stamp: give watermark text or enable page numbers.");
      const gray = Math.min(1, Math.max(0, o.gray === undefined ? 0.5 : Number(o.gray)));
      const rgb = Array.isArray(o.color) && o.color.length === 3 && o.color.every((v) => Number.isFinite(Number(v))) ? o.color.map((v) => Math.min(1, Math.max(0, Number(v)))) : null;
      const layout = ["diagonal", "horizontal", "tiled", "top", "bottom"].includes(o.layout) ? o.layout : "diagonal";
      const behind = Boolean(o.behind) && !numbers;
      const opacity = Math.min(1, Math.max(0.02, o.opacity === undefined ? 0.25 : Number(o.opacity)));
      const wmSize = Number(o.fontSize) > 0 ? Math.min(400, Math.max(6, Number(o.fontSize))) : 0;
      const numSize = Math.min(48, Math.max(5, Number(o.numberFontSize) || 10));
      const fmt = typeof o.numberFormat === "string" && o.numberFormat.trim() ? o.numberFormat.slice(0, 120) : "Page {n} of {total}";
      const pos = ["left", "center", "right", "outside"].includes(o.numberPosition) ? o.numberPosition : "center";
      const vpos = o.numberVertical === "top" ? "top" : "bottom";
      const start = Number.isInteger(Number(o.startAt)) ? Number(o.startAt) : 1;
      const doc = await openDoc(buf);
      const total = doc.pages().length;
      const sel = selectedSet(o.pages, total);
      const selCount = sel ? sel.size : total;
      let fontRef = null, gsRef = null, openRef = null, imgRef = null;
      let seq = 0;
      return assemble([{ doc, indexes: doc.pages().map((_, k) => k) }], {
        keepCatalogOf: doc,
        pageHook(d, c) {
          if (sel && !sel.has(c.srcIndex)) return;
          const w = c.writer;
          if (!fontRef) {
            fontRef = w.add(helvFont(false));
            gsRef = w.add(new PdfDict({ Type: N("ExtGState"), ca: opacity, CA: opacity }));
            openRef = w.add(contentStream("q\n"));
            if (img) {
              const dict = new PdfDict({ Type: N("XObject"), Subtype: N("Image"), Width: img.w, Height: img.h, ColorSpace: N("DeviceRGB"), BitsPerComponent: 8, Filter: N("FlateDecode") });
              if (img.alpha instanceof Uint8Array) dict.set("SMask", w.add(new PdfStream(new PdfDict({ Type: N("XObject"), Subtype: N("Image"), Width: img.w, Height: img.h, ColorSpace: N("DeviceGray"), BitsPerComponent: 8, Filter: N("FlateDecode") }), img.alpha)));
              imgRef = w.add(new PdfStream(dict, img.data));
            }
          }
          // page-local copy of Resources so shared dictionaries are never mutated
          const srcRes = c.doc.resolve(c.doc.pages()[c.srcIndex].dict.has("Resources") ? c.doc.pages()[c.srcIndex].dict.get("Resources") : c.doc.pages()[c.srcIndex].inh.Resources);
          const res = srcRes instanceof PdfDict ? c.copier.value(srcRes, 0) : new PdfDict();
          const fontsSrc = c.doc.resolve(srcRes instanceof PdfDict ? srcRes.get("Font") : null);
          const fonts = fontsSrc instanceof PdfDict ? c.copier.value(fontsSrc, 0) : new PdfDict();
          const gsSrc = c.doc.resolve(srcRes instanceof PdfDict ? srcRes.get("ExtGState") : null);
          const gss = gsSrc instanceof PdfDict ? c.copier.value(gsSrc, 0) : new PdfDict();
          const fKey = uniqueKey(fonts, "OxiHelv");
          const gKey = uniqueKey(gss, "OxiGS");
          fonts.set(fKey, fontRef);
          gss.set(gKey, gsRef);
          res.set("Font", fonts);
          res.set("ExtGState", gss);
          let xKey = "";
          if (imgRef) {
            const xoSrc = c.doc.resolve(srcRes instanceof PdfDict ? srcRes.get("XObject") : null);
            const xos = xoSrc instanceof PdfDict ? c.copier.value(xoSrc, 0) : new PdfDict();
            xKey = uniqueKey(xos, "OxiWmImg");
            xos.set(xKey, imgRef);
            res.set("XObject", xos);
          }
          d.set("Resources", res);

          const vm = visualMatrix(c.geo);
          const ops = ["Q", "q", `${vm.m.map(fmtNum).join(" ")} cm`];
          if (img) {
            // Same placements as text; the picture keeps its aspect ratio and never exceeds 90% of the page height.
            let pw = Number(o.imageWidthPt) > 0 ? Math.min(Number(o.imageWidthPt), vm.W * 0.95) : vm.W * (layout === "tiled" ? Math.min(imgScale, 0.3) : layout === "top" || layout === "bottom" ? Math.min(imgScale, 0.35) : imgScale);
            let ph = (pw * img.h) / img.w;
            if (ph > vm.H * 0.9) { ph = vm.H * 0.9; pw = (ph * img.w) / img.h; }
            const ang = layout === "diagonal" ? Math.atan2(vm.H, vm.W) : layout === "tiled" ? Math.PI / 6 : 0;
            const cos = Math.cos(ang), sin = Math.sin(ang);
            const at = (cx, cy) => {
              const tx = cx + (-pw / 2) * cos - (-ph / 2) * sin, ty = cy + (-pw / 2) * sin + (-ph / 2) * cos;
              return `q ${fmtNum(pw * cos)} ${fmtNum(pw * sin)} ${fmtNum(-ph * sin)} ${fmtNum(ph * cos)} ${fmtNum(tx)} ${fmtNum(ty)} cm /${xKey} Do Q`;
            };
            const draws = [];
            if (layout === "tiled") {
              const stepX = pw * 1.6, stepY = Math.max(ph * 1.6, 24);
              let row = 0;
              for (let y = stepY / 2; y < vm.H + stepY && draws.length < 400; y += stepY, row++) for (let x = (row % 2) * (stepX / 2); x < vm.W + stepX / 2; x += stepX) draws.push(at(x, y));
            } else if (layout === "top" || layout === "bottom") {
              const m = Math.max(18, ph / 2 + 12);
              draws.push(at(vm.W / 2, layout === "top" ? vm.H - m : m));
            } else draws.push(at(vm.W / 2, vm.H / 2));
            ops.push("q", `/${gKey} gs`, ...draws, "Q");
          } else if (wm) {
            const e = encodeWinAnsi(wm);
            const units = Math.max(helvWidth(e.bytes) / 1000, 0.5);
            const diag = Math.hypot(vm.W, vm.H);
            let size, ang = 0;
            if (layout === "diagonal") {
              size = wmSize || Math.min(160, Math.max(12, (diag * 0.62) / units));
              if (!wmSize && units * size > diag * 0.8) size = (diag * 0.8) / units;
              ang = Math.atan2(vm.H, vm.W);
            } else if (layout === "horizontal") size = wmSize || Math.min(160, Math.max(10, (vm.W * 0.8) / units));
            else if (layout === "tiled") { size = wmSize || Math.min(48, Math.max(10, (vm.W * 0.3) / units)); ang = Math.PI / 6; }
            else size = wmSize || Math.min(28, Math.max(9, (vm.W * 0.6) / units));
            const cos = Math.cos(ang), sin = Math.sin(ang);
            const tw = units * size;
            const at = (cx, cy) => {
              const ox = -tw / 2, oy = -size * 0.35;
              const tx = cx + ox * cos - oy * sin, ty = cy + ox * sin + oy * cos;
              return `${fmtNum(cos)} ${fmtNum(sin)} ${fmtNum(-sin)} ${fmtNum(cos)} ${fmtNum(tx)} ${fmtNum(ty)} Tm ${pdfLiteral(e.bytes)} Tj`;
            };
            const shows = [];
            if (layout === "tiled") {
              const stepX = Math.max(tw * 1.25, size * 5), stepY = Math.max(size * 4.5, tw * 0.6);
              let row = 0;
              for (let y = stepY / 2; y < vm.H + stepY && shows.length < 600; y += stepY, row++) for (let x = (row % 2) * (stepX / 2); x < vm.W + stepX / 2; x += stepX) shows.push(at(x, y));
            } else if (layout === "top" || layout === "bottom") {
              const m = Math.max(18, size * 1.6);
              shows.push(at(vm.W / 2, layout === "top" ? vm.H - m : m));
            } else shows.push(at(vm.W / 2, vm.H / 2));
            const fill = rgb ? `${rgb.map(fmtNum).join(" ")} rg` : `${fmtNum(gray)} g`;
            ops.push("q", `/${gKey} gs`, fill, "BT", `/${fKey} ${fmtNum(size)} Tf`, ...shows, "ET", "Q");
          }
          if (numbers) {
            seq++;
            const label = fmt.replace(/\{n\}/g, String(seq - 1 + start)).replace(/\{total\}/g, String(selCount - 1 + start)).replace(/\{page\}/g, String(c.srcIndex + 1));
            const e = encodeWinAnsi(label);
            const tw = (helvWidth(e.bytes) * numSize) / 1000;
            const marginX = Math.min(48, vm.W * 0.08);
            // Outside: the right edge of odd (right-hand) pages, the left edge of even ones, as in a printed book.
            const side = pos === "outside" ? ((c.srcIndex + 1) % 2 ? "right" : "left") : pos;
            const x = side === "left" ? marginX : side === "right" ? vm.W - marginX - tw : (vm.W - tw) / 2;
            const y = vpos === "top" ? vm.H - Math.max(24, numSize * 2.4) : Math.max(18, numSize * 2.2);
            ops.push("q", "0.2 g", "BT", `/${fKey} ${fmtNum(numSize)} Tf`, `1 0 0 1 ${fmtNum(x)} ${fmtNum(y)} Tm`, `${pdfLiteral(e.bytes)} Tj`, "ET", "Q");
          }
          ops.push("Q");
          // Behind the content: the stamp is drawn first, in its own q … Q, and the page paints over it.
          if (behind) { ops[0] = "q"; ops.splice(1, 1); }
          const stampRef = w.add(contentStream(ops.join("\n") + "\n"));
          const contents = [];
          const cv = d.get("Contents");
          if (cv instanceof PdfRef) {
            const srcV = c.doc.resolve(c.doc.pages()[c.srcIndex].dict.get("Contents"));
            if (Array.isArray(srcV)) for (const x of srcV) { const r = c.copier.value(x, 0); if (r instanceof PdfRef) contents.push(r); }
            else if (srcV instanceof PdfStream) contents.push(cv);
          } else if (Array.isArray(cv)) for (const x of cv) if (x instanceof PdfRef) contents.push(x);
          d.set("Contents", behind ? [stampRef, ...contents] : [openRef, ...contents, stampRef]);
        },
      });
    } catch (e) { throw wrapErr(e); }
  }

  /* ================================================================ stream decoding */
  let customInflater = null;
  function setInflater(fn) { customInflater = typeof fn === "function" ? fn : null; }

  async function inflateWith(format, data, limit) {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    writer.write(data).catch(() => {});
    writer.close().catch(() => {});
    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) { reader.cancel().catch(() => {}); throw ERR.limit("A compressed stream expands beyond the safety limit."); }
        chunks.push(value);
      }
    } catch (e) {
      if (e instanceof PdfError) throw e;
      if (!total) throw e;
      // truncated/garbage tail: keep what decoded
    }
    return concatBytes(chunks);
  }

  async function inflate(data, limit) {
    if (customInflater) {
      const out = await customInflater(data, limit);
      const u = toU8(out);
      if (u.length > limit) throw ERR.limit("A compressed stream expands beyond the safety limit.");
      return u;
    }
    if (typeof DecompressionStream !== "function") throw new PdfError("UNSUPPORTED", "This browser cannot decompress PDF streams (no DecompressionStream).", CLI_HINT);
    try { return await inflateWith("deflate", data, limit); } catch (e) {
      if (e instanceof PdfError) throw e;
      return inflateWith("deflate-raw", data, limit);
    }
  }

  function asciiHexDecode(u8) {
    const out = [];
    let hi = -1;
    for (const c of u8) {
      if (c === 62) break;
      let v = -1;
      if (c >= 48 && c <= 57) v = c - 48; else if (c >= 65 && c <= 70) v = c - 55; else if (c >= 97 && c <= 102) v = c - 87; else continue;
      if (hi < 0) hi = v; else { out.push((hi << 4) | v); hi = -1; }
    }
    if (hi >= 0) out.push(hi << 4);
    return Uint8Array.from(out);
  }
  function ascii85Decode(u8) {
    const out = [];
    let tuple = 0, cnt = 0;
    let i = 0;
    if (u8[0] === 60 && u8[1] === 126) i = 2;
    for (; i < u8.length; i++) {
      const c = u8[i];
      if (c === 126) break;
      if (WS[c]) continue;
      if (c === 122 && cnt === 0) { out.push(0, 0, 0, 0); continue; }
      if (c < 33 || c > 117) continue;
      tuple = tuple * 85 + (c - 33);
      if (++cnt === 5) {
        out.push((tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255);
        tuple = 0; cnt = 0;
      }
    }
    if (cnt > 1) {
      for (let k = cnt; k < 5; k++) tuple = tuple * 85 + 84;
      const bytes = [(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255];
      for (let k = 0; k < cnt - 1; k++) out.push(bytes[k]);
    }
    return Uint8Array.from(out);
  }

  /* PNG (10–15) and TIFF (2) predictors, as used by xref streams, object streams and images. */
  function applyPredictor(data, parms) {
    const get = (k, dflt) => { const v = parms instanceof PdfDict ? parms.get(k) : undefined; return v === undefined || v === null ? dflt : v; };
    const pred = get("Predictor", 1);
    if (!Number.isInteger(pred)) throw ERR.corrupt("A stream has an invalid /Predictor.");
    if (pred <= 1) return data;
    const colors = get("Colors", 1), bpc = get("BitsPerComponent", 8), cols = get("Columns", 1);
    if (!Number.isInteger(colors) || colors < 1 || colors > 32) throw ERR.corrupt("A stream has invalid predictor /Colors.");
    if (![1, 2, 4, 8, 16].includes(bpc)) throw ERR.corrupt("A stream has invalid predictor /BitsPerComponent.");
    if (!Number.isInteger(cols) || cols < 1 || cols > LIMITS.maxPredictorColumns) throw ERR.corrupt("A stream has invalid predictor /Columns.");
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
    const rowLen = Math.ceil((colors * bpc * cols) / 8);
    if (pred === 2) {
      if (bpc !== 8) throw ERR.unsupported("TIFF predictor with fewer or more than 8 bits per component is not supported in the browser.");
      const out = Uint8Array.from(data);
      for (let r = 0; r + rowLen <= out.length; r += rowLen) for (let i = bpp; i < rowLen; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
      return out;
    }
    if (pred < 10 || pred > 15) throw ERR.corrupt("A stream has an unknown /Predictor.");
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = new Uint8Array(rows * rowLen);
    let prev = new Uint8Array(rowLen);
    for (let r = 0; r < rows; r++) {
      const src = r * (rowLen + 1);
      const type = data[src];
      const o = r * rowLen;
      const cur = out.subarray(o, o + rowLen);
      for (let i = 0; i < rowLen; i++) {
        const x = data[src + 1 + i];
        const left = i >= bpp ? cur[i - bpp] : 0;
        const up = prev[i];
        const ul = i >= bpp ? prev[i - bpp] : 0;
        let v;
        switch (type) {
          case 1: v = x + left; break;
          case 2: v = x + up; break;
          case 3: v = x + ((left + up) >> 1); break;
          case 4: {
            const pp = left + up - ul;
            const pa = Math.abs(pp - left), pb = Math.abs(pp - up), pc = Math.abs(pp - ul);
            v = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
            break;
          }
          default: v = x; // 0 = None; unknown row types are passed through
        }
        cur[i] = v & 255;
      }
      prev = cur;
    }
    return out;
  }

  function lzwDecode(data, earlyChange, limit) {
    const early = earlyChange === 0 ? 0 : 1;
    const out = [];
    let chunk = new Uint8Array(65536), clen = 0, total = 0;
    const emit = (seq) => {
      total += seq.length;
      if (total > limit) throw ERR.limit("A compressed stream expands beyond the safety limit.");
      for (let i = 0; i < seq.length; i++) {
        if (clen === chunk.length) { out.push(chunk); chunk = new Uint8Array(65536); clen = 0; }
        chunk[clen++] = seq[i];
      }
    };
    let dict = [];
    const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict.push(Uint8Array.of(i)); dict.push(null, null); };
    reset();
    let bits = 9, buf = 0, nbuf = 0, prev = null;
    for (let p = 0; p < data.length || nbuf >= bits;) {
      while (nbuf < bits && p < data.length) { buf = ((buf << 8) | data[p++]) >>> 0; nbuf += 8; }
      if (nbuf < bits) break;
      const code = (buf >>> (nbuf - bits)) & ((1 << bits) - 1);
      nbuf -= bits;
      buf &= (1 << nbuf) - 1;
      if (code === 256) { reset(); bits = 9; prev = null; continue; }
      if (code === 257) break;
      let entry;
      if (code < dict.length && dict[code]) entry = dict[code];
      else if (code === dict.length && prev) { entry = new Uint8Array(prev.length + 1); entry.set(prev); entry[prev.length] = prev[0]; }
      else break; // corrupt code: keep what decoded
      emit(entry);
      if (prev && dict.length < 4096) { const n = new Uint8Array(prev.length + 1); n.set(prev); n[prev.length] = entry[0]; dict.push(n); }
      prev = entry;
      const next = dict.length + early;
      bits = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
    }
    out.push(chunk.subarray(0, clen));
    return concatBytes(out);
  }

  /* Decode a stream's filter chain. Returns null for image-only codecs (DCT, JBIG2, CCITT, JPX…)
   * unless `strict`, where anything undecodable throws (xref and object streams must decode). */
  async function decodeStream(doc, stream, budget, strict) {
    let filters = doc.resolve(stream.dict.get("Filter"));
    if (filters instanceof PdfName) filters = [filters];
    if (!Array.isArray(filters)) filters = [];
    if (filters.length > 8) throw ERR.corrupt("A stream has too many filters.");
    let parmsList = doc.resolve(stream.dict.get("DecodeParms"));
    if (parmsList === undefined) parmsList = doc.resolve(stream.dict.get("DP"));
    if (!Array.isArray(parmsList)) parmsList = [parmsList];
    let data = stream.data;
    for (let i = 0; i < filters.length; i++) {
      const f = doc.resolve(filters[i]);
      const name = f instanceof PdfName ? f.v : "";
      const parms = doc.resolve(parmsList[i]);
      const left = () => Math.min(LIMITS.maxInflate, budget.left);
      if (name === "FlateDecode" || name === "Fl") {
        data = await inflate(data, left());
        data = applyPredictor(data, parms);
      } else if (name === "LZWDecode" || name === "LZW") {
        const ec = parms instanceof PdfDict ? parms.get("EarlyChange") : undefined;
        data = lzwDecode(data, ec, left());
        data = applyPredictor(data, parms);
      } else if (name === "ASCIIHexDecode" || name === "AHx") data = asciiHexDecode(data);
      else if (name === "ASCII85Decode" || name === "A85") data = ascii85Decode(data);
      else if (name === "Crypt") { if (!isName(parms instanceof PdfDict ? parms.get("Name") : null, "Identity")) throw ERR.encrypted(); }
      else if (strict) throw ERR.unsupported(`This PDF uses the ${name || "unknown"} filter on a structural stream, which the browser engine cannot decode.`);
      else return null; // RunLength and image codecs: not text
      budget.left -= data.length;
      if (budget.left <= 0) throw ERR.limit("Decompressed content exceeds the browser safety limit.");
    }
    return data;
  }

  /* ================================================================ text extraction */
  const GLYPHS = {
    space: " ", exclam: "!", quotedbl: "\"", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quotesingle: "'", quoteright: "’", quoteleft: "‘",
    parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",", hyphen: "-", minus: "−", period: ".", slash: "/", colon: ":", semicolon: ";",
    less: "<", equal: "=", greater: ">", question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_",
    grave: "`", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~", zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
    seven: "7", eight: "8", nine: "9", fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", endash: "–", emdash: "—", bullet: "•", ellipsis: "…",
    quotedblleft: "“", quotedblright: "”", quotesinglbase: "‚", quotedblbase: "„", copyright: "©", registered: "®", trademark: "™", degree: "°",
    section: "§", paragraph: "¶", dagger: "†", daggerdbl: "‡", Euro: "€", sterling: "£", yen: "¥", cent: "¢", nbspace: " ", periodcentered: "·",
  };
  function glyphToChar(name) {
    if (GLYPHS[name] !== undefined) return GLYPHS[name];
    if (/^[A-Za-z]$/.test(name)) return name;
    let m = /^uni([0-9A-Fa-f]{4,6})/.exec(name);
    if (m) return String.fromCodePoint(Math.min(0x10ffff, parseInt(m[1], 16)));
    m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
    if (m) return String.fromCodePoint(Math.min(0x10ffff, parseInt(m[1], 16)));
    return null;
  }
  function utf16be(bytes) {
    let s = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    if (bytes.length === 1) s = String.fromCharCode(bytes[0]);
    return s;
  }
  function bytesToInt(b) { let v = 0; for (const x of b) v = v * 256 + x; return v; }

  function parseCMap(data) {
    const lx = new Lexer(data, 0);
    const map = new Map();
    const spaces = [];
    let entries = 0;
    const stack = [];
    for (let guard = 0; guard < 5000000; guard++) {
      const t = lx.next();
      if (t.t === "eof") break;
      if (t.t === "kw") {
        if (t.v === "endcodespacerange") {
          for (let i = 0; i + 1 < stack.length; i += 2) {
            const a = stack[i], b = stack[i + 1];
            if (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.length >= 1 && a.length <= 4) spaces.push({ len: a.length, lo: a, hi: b });
          }
        } else if (t.v === "endbfchar") {
          for (let i = 0; i + 1 < stack.length; i += 2) {
            const a = stack[i], b = stack[i + 1];
            if (a instanceof Uint8Array) {
              const key = bytesToInt(a) + a.length * 0x100000000;
              if (b instanceof Uint8Array) map.set(key, utf16be(b));
              else if (typeof b === "string") map.set(key, glyphToChar(b) || "");
              entries++;
            }
          }
        } else if (t.v === "endbfrange") {
          for (let i = 0; i + 2 < stack.length; i += 3) {
            const a = stack[i], b = stack[i + 1], dst = stack[i + 2];
            if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) continue;
            const lo = bytesToInt(a), hi = bytesToInt(b);
            if (hi < lo || hi - lo > 65535) continue;
            entries += hi - lo + 1;
            if (entries > LIMITS.maxCmapEntries) break;
            for (let c = lo; c <= hi; c++) {
              const key = c + a.length * 0x100000000;
              if (Array.isArray(dst)) { const d = dst[c - lo]; if (d instanceof Uint8Array) map.set(key, utf16be(d)); }
              else if (dst instanceof Uint8Array && dst.length) {
                const base = dst.slice();
                let carry = c - lo;
                for (let k = base.length - 1; k >= 0 && carry; k--) { const s = base[k] + carry; base[k] = s & 255; carry = Math.floor(s / 256); }
                map.set(key, utf16be(base));
              }
            }
          }
        }
        if (t.v.startsWith("begin") || t.v.startsWith("end")) stack.length = 0;
        if (entries > LIMITS.maxCmapEntries) break;
        continue;
      }
      if (t.t === "str") stack.push(t.v);
      else if (t.t === "name") stack.push(t.v);
      else if (t.t === "[") {
        const arr = [];
        for (;;) { const x = lx.next(); if (x.t === "]" || x.t === "eof") break; if (x.t === "str") arr.push(x.v); }
        stack.push(arr);
      } else if (t.t === "num") stack.push(t.v);
      if (stack.length > 100000) stack.length = 0;
    }
    return { map, spaces };
  }

  async function makeFont(doc, fontRefOrDict, budget) {
    const font = doc.resolve(fontRefOrDict);
    const f = { map: null, spaces: [], twoByte: false, widths: null, first: 0, dw: 1000, cidW: null, std: null, base: "" };
    if (!(font instanceof PdfDict)) { f.std = "helv"; return f; }
    const sub = doc.resolve(font.get("Subtype"));
    const base = doc.resolve(font.get("BaseFont"));
    f.base = base instanceof PdfName ? base.v : "";
    if (isName(sub, "Type0")) {
      f.twoByte = true;
      const dfs = doc.resolve(font.get("DescendantFonts"));
      const df = Array.isArray(dfs) ? doc.resolve(dfs[0]) : null;
      if (df instanceof PdfDict) {
        const dw = doc.resolve(df.get("DW"));
        if (isNum(dw)) f.dw = dw;
        const W = doc.resolve(df.get("W"));
        if (Array.isArray(W)) {
          f.cidW = new Map();
          for (let i = 0; i < W.length && f.cidW.size < 70000;) {
            const a = doc.resolve(W[i]);
            const b = doc.resolve(W[i + 1]);
            if (isNum(a) && Array.isArray(b)) {
              b.forEach((x, k) => { const v = doc.resolve(x); if (isNum(v)) f.cidW.set(a + k, v); });
              i += 2;
            } else if (isNum(a) && isNum(b)) {
              const v = doc.resolve(W[i + 2]);
              if (isNum(v) && b >= a && b - a < 70000) for (let c = a; c <= b; c++) f.cidW.set(c, v);
              i += 3;
            } else break;
          }
        }
      }
    } else {
      const ws = doc.resolve(font.get("Widths"));
      const fc = doc.resolve(font.get("FirstChar"));
      if (Array.isArray(ws)) { f.widths = ws.map((x) => { const v = doc.resolve(x); return isNum(v) ? v : 0; }); f.first = isNum(fc) ? fc : 0; }
      else if (/Helvetica|Arial/i.test(f.base)) f.std = "helv";
      const enc = doc.resolve(font.get("Encoding"));
      const baseEnc = enc instanceof PdfDict ? doc.resolve(enc.get("BaseEncoding")) : enc;
      if (isName(baseEnc, "MacRomanEncoding")) f.mac = true;
      if (enc instanceof PdfDict) {
        const diffs = doc.resolve(enc.get("Differences"));
        if (Array.isArray(diffs)) {
          f.diffs = new Map();
          let code = 0;
          for (const x of diffs) {
            const v = doc.resolve(x);
            if (isNum(v)) code = v;
            else if (v instanceof PdfName) { const ch = glyphToChar(v.v); if (ch !== null) f.diffs.set(code, ch); code++; }
          }
        }
      }
    }
    const tu = doc.resolve(font.get("ToUnicode"));
    if (tu instanceof PdfStream) {
      try {
        const data = await decodeStream(doc, tu, budget);
        if (data) { const cm = parseCMap(data); f.map = cm.map; f.spaces = cm.spaces; }
      } catch (e) { if (e instanceof PdfError && (e.code === "TOO_LARGE" || e.code === "UNSUPPORTED")) throw e; }
    }
    // Simple fonts (Type1, TrueType, Type3) always use 1-byte codes, whatever codespace their ToUnicode declares.
    if (!isName(sub, "Type0")) { f.spaces = []; f.simple = true; }
    else if (f.spaces.length) f.twoByte = f.spaces.every((s) => s.len === 2);
    return f;
  }

  function decodeShow(font, bytes) {
    // returns [{ch, code, len}] glyph runs
    const out = [];
    const spaces = font.spaces;
    let i = 0;
    while (i < bytes.length) {
      let len = font.twoByte ? 2 : 1;
      if (spaces.length && !font.twoByte) {
        len = 1;
        for (let L = 1; L <= 4; L++) {
          if (i + L > bytes.length) break;
          const hit = spaces.some((s) => s.len === L && Array.from({ length: L }, (_, k) => bytes[i + k] >= s.lo[k] && bytes[i + k] <= s.hi[k]).every(Boolean));
          if (hit) { len = L; break; }
        }
      }
      if (i + len > bytes.length) len = bytes.length - i;
      const codeBytes = bytes.subarray(i, i + len);
      const code = bytesToInt(codeBytes);
      let ch;
      if (font.map) {
        ch = font.map.get(code + len * 0x100000000);
        if (ch === undefined && font.simple) ch = font.map.get(code + 2 * 0x100000000); // <00xx> keys for 1-byte codes
        if (ch === undefined) ch = font.twoByte ? "" : font.diffs && font.diffs.has(code) ? font.diffs.get(code) : font.mac ? decodeMacRomanByte(code) : decodeWinAnsiByte(code);
      } else if (font.twoByte) ch = "";
      else if (font.diffs && font.diffs.has(code)) ch = font.diffs.get(code);
      else ch = font.mac ? decodeMacRomanByte(code) : decodeWinAnsiByte(code);
      out.push({ ch: ch.replace(/[\u0000-\u0008\u000b-\u001f]/g, ""), code, len });
      i += len;
    }
    return out;
  }
  function glyphWidth(font, code, len) {
    if (font.twoByte || len > 1) return (font.cidW && font.cidW.has(code) ? font.cidW.get(code) : font.dw) / 1000;
    if (font.widths) { const k = code - font.first; const v = font.widths[k]; return (isNum(v) && v > 0 ? v : 500) / 1000; }
    if (code >= 32 && code <= 126) return HELV[code - 32] / 1000;
    return 0.5;
  }

  const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

  async function pageText(doc, page, budget, fontCache) {
    const lines = [];
    const st = { cur: "", pending: 0, pendingT: 0, started: false, lastY: null, lastX: null, fsDev: 10 };
    const flushPending = () => {
      if (st.pending > 0) {
        lines.push(st.cur);
        for (let i = 1; i < st.pending; i++) lines.push("");
        st.cur = "";
        st.pending = 0; st.pendingT = 0;
        return true;
      }
      return false;
    };
    const resources0 = doc.resolve(page.dict.has("Resources") ? page.dict.get("Resources") : page.inh.Resources);
    const contentsV = doc.resolve(page.dict.get("Contents"));
    const streams = Array.isArray(contentsV) ? contentsV.map((x) => doc.resolve(x)) : [contentsV];
    const parts = [];
    for (const s of streams) {
      if (!(s instanceof PdfStream)) continue;
      try {
        const d = await decodeStream(doc, s, budget);
        if (d) { parts.push(d, Uint8Array.of(10)); }
      } catch (e) { if (e instanceof PdfError && (e.code === "TOO_LARGE" || e.code === "UNSUPPORTED")) throw e; }
    }
    await runContent(doc, concatBytes(parts), resources0, [1, 0, 0, 1, 0, 0], 0, new Set());

    async function getFont(resources, name) {
      const fonts = resources instanceof PdfDict ? doc.resolve(resources.get("Font")) : null;
      const fv = fonts instanceof PdfDict ? fonts.get(name) : undefined;
      const key = fv instanceof PdfRef ? `r${fv.num}` : fv instanceof PdfDict ? fv : null;
      if (key !== null && fontCache.has(key)) return fontCache.get(key);
      const f = await makeFont(doc, fv, budget);
      if (key !== null) fontCache.set(key, f);
      return f;
    }

    async function runContent(doc_, data, resources, ctm0, depth, formStack) {
      if (depth > 8) return;
      const lx = new Lexer(data, 0);
      const ops = [];
      let ctm = ctm0.slice();
      const gstack = [];
      let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0];
      let font = null, fs = 0, tc = 0, tw = 0, th = 1, tl = 0, rise = 0;
      const show = (bytes) => {
        if (!font || !(bytes instanceof Uint8Array)) return;
        const m = mul([fs * th, 0, 0, fs, 0, rise], mul(tm, ctm));
        const x = m[4], y = m[5];
        const fsDev = Math.max(0.5, Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) / Math.max(0.01, Math.abs(th)));
        const glyphs = decodeShow(font, bytes);
        const text = glyphs.map((g) => g.ch).join("");
        if (!flushPending()) {
          if (st.started && st.lastY !== null) {
            if (Math.abs(y - st.lastY) > Math.max(st.fsDev, fsDev) * 0.6) {
              lines.push(st.cur); st.cur = "";
            } else if (st.lastX !== null) {
              const gap = x - st.lastX;
              if ((gap > fsDev * 0.18 || gap < -fsDev * 2) && st.cur && !/\s$/.test(st.cur) && !/^\s/.test(text)) st.cur += " ";
            }
          }
        }
        st.cur += text;
        st.started = true;
        let adv = 0;
        for (const g of glyphs) {
          adv += (glyphWidth(font, g.code, g.len) * fs + tc + (g.len === 1 && g.code === 32 ? tw : 0)) * th;
        }
        tm = mul([1, 0, 0, 1, adv, 0], tm);
        st.lastX = mul([1, 0, 0, 1, 0, rise], mul(tm, ctm))[4];
        st.lastY = y;
        st.fsDev = fsDev;
      };
      const newLine = (explicit) => {
        if (explicit) { st.pending++; st.pendingT++; }
      };
      const moveTd = (tx, ty) => {
        const beforeY = mul(tlm, ctm)[5];
        tlm = mul([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm.slice();
        const afterY = mul(tlm, ctm)[5];
        if (st.started && Math.abs(afterY - beforeY) > Math.max(0.5, st.fsDev * 0.5)) { st.pending++; }
      };
      for (let guard = 0; guard < 20000000; guard++) {
        const t = lx.next();
        if (t.t === "eof") break;
        if (t.t !== "kw") {
          if (t.t === "]" || t.t === ">>" || t.t === "junk" || t.t === "{" || t.t === "}") continue;
          let v;
          try { v = parseValue(lx, 0, t); } catch { v = null; }
          ops.push(v);
          if (ops.length > 4096) ops.splice(0, ops.length - 64);
          continue;
        }
        const op = t.v;
        const a = ops;
        const num = (i) => (isNum(a[a.length - i]) ? a[a.length - i] : 0);
        switch (op) {
          case "BI": {
            let it = lx.next();
            for (let g = 0; g < 10000 && it.t !== "eof" && !(it.t === "kw" && it.v === "ID"); g++) it = lx.next();
            if (it.t === "eof") break;
            let p = lx.pos + 1;
            for (;;) {
              const ei = indexOfBytes(data, "EI", p);
              if (ei < 0) { lx.pos = data.length; break; }
              const after = data[ei + 2];
              if (WS[data[ei - 1]] && (after === undefined || WS[after] || DELIM[after])) { lx.pos = ei + 2; break; }
              p = ei + 2;
            }
            break;
          }
          case "q": gstack.push(ctm.slice()); if (gstack.length > 512) gstack.shift(); break;
          case "Q": if (gstack.length) ctm = gstack.pop(); break;
          case "cm": if (a.length >= 6) ctm = mul([num(6), num(5), num(4), num(3), num(2), num(1)], ctm); break;
          case "BT": tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; break;
          case "ET": break;
          case "Tf": {
            const nm = a[a.length - 2];
            fs = num(1);
            if (nm instanceof PdfName) font = await getFont(resources, nm.v);
            break;
          }
          case "Tc": tc = num(1); break;
          case "Tw": tw = num(1); break;
          case "Tz": th = num(1) / 100; break;
          case "TL": tl = num(1); break;
          case "Ts": rise = num(1); break;
          case "Td": moveTd(num(2), num(1)); break;
          case "TD": tl = -num(1); moveTd(num(2), num(1)); break;
          case "Tm": {
            if (a.length >= 6) { tlm = [num(6), num(5), num(4), num(3), num(2), num(1)]; tm = tlm.slice(); }
            break;
          }
          case "T*": tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice(); newLine(true); break;
          case "Tj": show(a[a.length - 1] instanceof PdfString ? a[a.length - 1].bytes : null); break;
          case "'":
            tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice(); newLine(true);
            show(a[a.length - 1] instanceof PdfString ? a[a.length - 1].bytes : null);
            break;
          case "\"":
            tw = num(3); tc = num(2);
            tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice(); newLine(true);
            show(a[a.length - 1] instanceof PdfString ? a[a.length - 1].bytes : null);
            break;
          case "TJ": {
            const arr = a[a.length - 1];
            if (Array.isArray(arr)) {
              for (const it of arr) {
                if (it instanceof PdfString) show(it.bytes);
                else if (isNum(it)) {
                  const dx = (-it / 1000) * fs * th;
                  tm = mul([1, 0, 0, 1, dx, 0], tm);
                  if (it < -180 && st.cur && !/\s$/.test(st.cur) && st.pending === 0) st.cur += " ";
                  st.lastX = mul(tm, ctm)[4];
                }
              }
            }
            break;
          }
          case "Do": {
            const nm = a[a.length - 1];
            const xo = resources instanceof PdfDict ? doc.resolve(resources.get("XObject")) : null;
            const ref = xo instanceof PdfDict && nm instanceof PdfName ? xo.get(nm.v) : null;
            const key = ref instanceof PdfRef ? ref.num : null;
            const x = doc.resolve(ref);
            if (x instanceof PdfStream && isName(doc.resolve(x.dict.get("Subtype")), "Form") && !(key !== null && formStack.has(key))) {
              let fd = null;
              try { fd = await decodeStream(doc, x, budget); } catch (e) { if (e instanceof PdfError && (e.code === "TOO_LARGE" || e.code === "UNSUPPORTED")) throw e; }
              if (fd) {
                const mtx = doc.resolve(x.dict.get("Matrix"));
                const fm = Array.isArray(mtx) && mtx.length === 6 && mtx.every((v) => isNum(doc.resolve(v))) ? mtx.map((v) => doc.resolve(v)) : [1, 0, 0, 1, 0, 0];
                const fres = doc.resolve(x.dict.get("Resources"));
                if (key !== null) formStack.add(key);
                await runContent(doc, fd, fres instanceof PdfDict ? fres : resources, mul(fm, ctm), depth + 1, formStack);
                if (key !== null) formStack.delete(key);
              }
            }
            break;
          }
          default: break;
        }
        a.length = 0;
      }
    }
    lines.push(st.cur);
    for (let i = 0; i < st.pendingT; i++) lines.push("");
    return lines.join("\n");
  }

  async function extractPdfText(buf) {
    let doc;
    try { doc = await openDoc(buf); } catch (e) { throw wrapErr(e); }
    const budget = { left: LIMITS.maxInflateTotal };
    const fontCache = new Map();
    const pages = [];
    try {
      for (const p of doc.pages()) pages.push(await pageText(doc, p, budget, fontCache));
    } catch (e) { throw wrapErr(e); }
    return { pages, text: pages.join("\n") };
  }

  /* ================================================================ inspection (never throws) */
  async function inspectPdf(buf) {
    try {
      const doc = await openDoc(buf);
      const info = doc.resolve(doc.trailer.get("Info"));
      let title = "";
      if (info instanceof PdfDict) {
        const t = doc.resolve(info.get("Title"));
        if (t instanceof PdfString) title = decodePdfText(t.bytes);
      }
      return { ok: true, pages: doc.pages().length, version: doc.version, repaired: doc.repaired, xrefStreams: doc.xrefStreams, objectStreams: doc.objStms.size, title };
    } catch (e) {
      const err = wrapErr(e);
      return { ok: false, code: err.code, message: err.message, hint: err.hint };
    }
  }
  function decodePdfText(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return utf16be(bytes.subarray(2));
    let s = "";
    for (const b of bytes) s += decodeWinAnsiByte(b);
    return s;
  }
  /* Wrap any core call into {ok, value} | {ok:false, error:{code,message,hint}}. */
  async function tryRun(fn, ...args) {
    try { return { ok: true, value: await fn(...args) }; } catch (e) {
      const err = wrapErr(e);
      return { ok: false, error: { code: err.code, message: err.message, hint: err.hint } };
    }
  }

  const CORE = {
    PdfError, LIMITS,
    buildPdfFromJpegs, imageForPdf, recompressImages, mergePdfs, splitPdf, splitPdfPages, rotatePdf, rotatePagesPdf, extractPdfImages, stampPdf, extractPdfText, textToPdf, makeSamplePdf,
    inspectPdf, parsePageRanges, describePages, jpegInfo, encodeWinAnsi, setInflater, tryRun,
    _internal: { PdfWriter, PdfDict, PdfName, PdfRef, PdfStream, PdfString, PdfDoc, Lexer, parseValue, openDoc, N, applyPredictor, lzwDecode, decodeStream },
  };
  root.OXI_PDF_CORE = CORE;

  /* ================================================================ UI */
  const E = (root.OXI_ENGINES = root.OXI_ENGINES || {});

  /* Styles for the PDF tools only (file rows, page grid). Everything else uses the shell's field helpers. */
  const PT_CSS = `
.pt-list{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:8px}
.pt-row{position:relative;display:grid;grid-template-columns:auto auto minmax(0,1fr) 148px auto;gap:2px 10px;align-items:center;padding:8px 8px 8px 4px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-sunken);transition:background-color var(--dur-fast) var(--ease-standard),border-color var(--dur-fast) var(--ease-standard),box-shadow var(--dur-fast) var(--ease-standard);animation:sx-in var(--dur-base) var(--ease-emphasized)}
.pt-row.is-drag{background:var(--bg-elevated);border-color:var(--accent-border);box-shadow:0 8px 24px rgb(0 0 0/.22);z-index:2}
.pt-row.is-bad{border-color:color-mix(in oklab,var(--danger) 45%,transparent)}
.pt-grip{width:28px;height:44px;display:grid;place-items:center;padding:0;border:0;border-radius:var(--radius-sm);background:transparent;color:var(--text-tertiary);cursor:grab;touch-action:none}
.pt-grip:hover{color:var(--text-primary)}
.pt-grip:active{cursor:grabbing}
.pt-grip:focus-visible,.pt-page:focus-visible{outline:2px solid var(--accent-primary);outline-offset:2px}
.pt-thumb{width:40px;height:52px;display:grid;place-items:center;overflow:hidden;border:1px solid var(--border-subtle);border-radius:var(--radius-xs);background:var(--bg-surface);font:600 10px/1 var(--font-mono);color:var(--text-tertiary)}
.pt-thumb img{width:100%;height:100%;object-fit:contain;display:block;background:#fff}
.pt-row--img .pt-thumb{background:var(--bg-surface)}
.pt-thumb.is-skel,.pt-sheet.is-skel{background:linear-gradient(100deg,var(--bg-sunken) 30%,var(--bg-elevated) 50%,var(--bg-sunken) 70%);background-size:200% 100%;animation:pt-shim 1.4s linear infinite}
@keyframes pt-shim{to{background-position:-200% 0}}
.pt-main{min-width:0;display:grid;gap:2px}
.pt-name{font-size:14px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt-meta{font-size:12px;color:var(--text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt-range{height:32px;min-width:0;width:100%}
.pt-range.is-invalid{border-color:var(--danger)!important}
.pt-err{grid-column:2/-1;font-size:12.5px;color:var(--danger)}
.pt-rm{width:32px;height:32px;display:grid;place-items:center;padding:0;border:0;border-radius:var(--radius-sm);background:transparent;color:var(--text-tertiary);cursor:pointer}
.pt-rm:hover{background:var(--bg-elevated);color:var(--danger)}
.pt-rm:focus-visible{outline:2px solid var(--accent-primary)}
.pt-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}
.pt-hint{margin:10px 0 0;font-size:13px;color:var(--text-secondary)}
.pt-hint.is-warn{color:var(--warning)}
.pt-card{display:flex;align-items:center;gap:12px;min-width:0;padding:10px 12px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-sunken)}
.pt-card .pt-main{flex:1}
.pt-card .pt-thumb{flex:none}
.pt-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:10px;margin-top:12px}
.pt-gridhead{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-top:14px}
.pt-gridhead b{font-size:13px;font-weight:600;color:var(--text-secondary)}
.pt-page{position:relative;display:grid;gap:6px;justify-items:center;padding:8px 8px 6px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-sunken);color:var(--text-secondary);font:inherit;text-align:center;cursor:pointer;user-select:none;-webkit-user-select:none;transition:background-color var(--dur-fast) var(--ease-standard),border-color var(--dur-fast) var(--ease-standard)}
.pt-page:hover{border-color:var(--border-control)}
.pt-page[aria-pressed="true"]{border-color:var(--accent-primary);background:var(--accent-surface);color:var(--accent-text)}
.pt-page.is-static{cursor:default}
.pt-paper{position:relative;width:100%;padding-top:120%}
.pt-sheet{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);overflow:hidden;border-radius:2px;background:#fff;box-shadow:0 1px 2px rgb(0 0 0/.3),0 0 0 1px rgb(0 0 0/.06)}
.pt-sheet img{position:absolute;left:50%;top:50%;display:block;transform:translate(-50%,-50%) rotate(var(--rot,0deg));transition:transform var(--dur-base) var(--ease-emphasized)}
.pt-num{font:500 12px/16px var(--font-mono)}
.pt-cell{position:relative;display:grid}
.pt-ctools{position:absolute;right:6px;bottom:28px;display:flex;gap:4px;opacity:0;transition:opacity var(--dur-fast) var(--ease-standard)}
.pt-cell:hover .pt-ctools,.pt-cell:focus-within .pt-ctools,.pt-ctools.is-on{opacity:1}
.pt-cbtn{width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid var(--border-control);border-radius:var(--radius-sm);background:var(--bg-elevated);color:var(--text-primary);cursor:pointer;box-shadow:0 1px 3px rgb(0 0 0/.18)}
.pt-cbtn:hover{border-color:var(--accent-border);color:var(--accent-text)}
.pt-cbtn:focus-visible{outline:2px solid var(--accent-primary);outline-offset:1px}
@media (pointer:coarse){.pt-ctools{opacity:1}.pt-cbtn{width:36px;height:36px}}
.pt-chk{position:absolute;top:6px;left:6px;width:18px;height:18px;display:grid;place-items:center;border:2px solid var(--border-control);border-radius:50%;background:var(--bg-surface);color:transparent;transition:background-color var(--dur-fast) var(--ease-standard),border-color var(--dur-fast) var(--ease-standard)}
.pt-page[aria-pressed="true"] .pt-chk{border-color:var(--accent-primary);background:var(--accent-primary);color:var(--on-accent)}
.pt-page.is-static .pt-chk{display:none}
.pt-badge{position:absolute;top:6px;right:6px;padding:1px 6px;border-radius:999px;font:600 10.5px/16px var(--font-mono);background:var(--accent-surface);color:var(--accent-text);border:1px solid var(--accent-border)}
.pt-badge.g1{background:var(--info-surface);color:var(--info);border-color:var(--info)}
.pt-badge.g2{background:var(--success-surface);color:var(--success);border-color:var(--success)}
.pt-badge.g3{background:var(--warning-surface);color:var(--warning);border-color:var(--warning)}
.pt-preview{display:grid;place-items:center;min-height:280px;padding:16px;margin-top:12px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-sunken)}
.pt-preview img{display:block;max-width:100%;max-height:520px;background:#fff;box-shadow:0 2px 10px rgb(0 0 0/.25);transition:opacity var(--dur-base) var(--ease-standard)}
.pt-preview.is-stale img{opacity:.45}
.pt-preview p{margin:0;font-size:13px;color:var(--text-tertiary);text-align:center}
.pt-wm-colrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pt-wm-color{width:44px;height:36px;padding:2px;border:1px solid var(--border-control);border-radius:var(--radius-sm);background:var(--bg-surface);cursor:pointer}
.pt-wm-swatches{display:flex;gap:6px}
.pt-wm-swatch{width:28px;height:28px;border-radius:50%;border:2px solid var(--bg-surface);box-shadow:0 0 0 1px var(--border-control);cursor:pointer;padding:0}
.pt-wm-swatch[aria-pressed=true]{box-shadow:0 0 0 2px var(--accent-primary)}
.pt-wm-swatch:focus-visible{outline:2px solid var(--accent-primary);outline-offset:2px}
@media (pointer:coarse){.pt-wm-swatch{width:36px;height:36px}}
.pt-row--img{grid-template-columns:auto auto minmax(0,1fr) auto}
.pt-acts{display:flex;gap:2px}
.pt-live{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.pt-textarea{width:100%;min-height:240px;resize:vertical}
.pt-stats{margin:8px 0 0;font-size:13px;color:var(--text-tertiary)}
@media (max-width:640px){
  .pt-row{grid-template-columns:auto auto minmax(0,1fr) auto}
  .pt-row:not(.pt-row--img) .pt-main{grid-column:3/-1}
  .pt-range{grid-column:2/4;grid-row:2;margin-top:6px}
  .pt-row .pt-rm-text{grid-column:4;grid-row:2;margin-top:6px}
  .pt-grid{grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}
}
@media (pointer:coarse){.pt-grip{width:36px;height:48px}.pt-rm{width:40px;height:40px}.pt-range{height:40px}}
@media (prefers-reduced-motion:reduce){.pt-row,.pt-sheet img{animation:none;transition:none}.pt-thumb.is-skel,.pt-sheet.is-skel{animation:none}}
`;
  function injectCss() {
    if (document.getElementById("oxi-pdf-tools-css")) return;
    const s = document.createElement("style");
    s.id = "oxi-pdf-tools-css";
    s.textContent = PT_CSS;
    document.head.append(s);
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svgIcon(kind, size) {
    const paths = {
      grip: "M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01",
      x: "M6 6l12 12M18 6L6 18",
      check: "M5 12.5l4.5 4.5L19 7.5",
      rot: "M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5",
      rotl: "M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5",
    };
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", String(size || 16));
    s.setAttribute("height", String(size || 16));
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", kind === "grip" ? "3" : "2");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", paths[kind]);
    s.append(p);
    return s;
  }

  const PDF_ACCEPT = ".pdf,application/pdf";
  const MAX_GRID_PAGES = 600;
  const MAX_SPLIT_FILES = 300;

  /* Everything the tools share: error reporting, reading PDFs, the in-browser engine (page pictures, fallbacks),
   * the single-PDF input card, the page grid and the sortable list. */
  function makeKit(ctx) {
    const { el } = ctx;
    let disposed = false;
    const urls = new Set();
    const cleanups = [];
    ctx.onCleanup(() => {
      disposed = true;
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* gone */ } }
      for (const u of urls) setTimeout(() => URL.revokeObjectURL(u), 500);
      urls.clear();
    });
    const newUrl = (blob) => { const u = URL.createObjectURL(blob); urls.add(u); return u; };
    const dropUrl = (u) => { if (u && urls.delete(u)) setTimeout(() => URL.revokeObjectURL(u), 500); };

    const baseName = (name) => String(name || "document").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 80) || "document";
    const cleanFileName = (name, ext) => {
      const b = baseName(String(name || "").replace(new RegExp(`\\.${ext}$`, "i"), ""));
      return `${b}.${ext}`;
    };
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const uid = (() => { let n = 0; return () => `f${++n}`; })();

    /* --- errors: one plain sentence plus the code */
    function describeError(err) {
      const plain = err && typeof err.code === "string" && err.message && (/^E-/.test(err.code) || !(err instanceof Error));
      const e = err instanceof PdfError || plain ? err : wrapErr(err);
      const raw = String(e.code || "FAILED");
      const code = /^E-/.test(raw) ? raw : `E-PDF-${raw.toUpperCase().replace(/[^A-Z0-9]+/g, "-")}`;
      let message = e.message || "Something went wrong.";
      if (raw === "ENCRYPTED") message = "This PDF is password-protected. Remove the password with Unlock PDF first.";
      else if (raw === "NOT_PDF") message = "This file is not a PDF.";
      else if (e.hint && raw !== "BAD_INPUT" && !/\boxi\b|CLI/.test(e.hint)) message += ` ${e.hint}`;
      return { code, message, kind: raw };
    }
    function fail(err) {
      if (disposed) return;
      const d = describeError(err);
      if (d.kind === "CANCELLED" || d.code === "E-CANCELLED") { ctx.status("info", "Cancelled."); return; }
      ctx.status("err", d.message, { code: d.code });
    }

    /* --- reading PDFs */
    async function readPdf(file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await inspectPdf(bytes);
      return { id: uid(), name: file.name || "document.pdf", size: bytes.length, bytes, info };
    }
    const sampleBytes = (pages) => {
      const L = root.OXI_PDF_LIB;
      try { if (L && typeof L.makeSample === "function") return L.makeSample(pages || 6); } catch { /* use the small one */ }
      return makeSamplePdf();
    };
    /* The shell's "Try a sample" gives a one-page PDF; these tools are better shown on a multi-page one. */
    async function upgradeSample(file, pages) {
      if (file && file.name === "sample.pdf" && file.size < 200000) {
        const head = await file.slice(0, 4000).text(); // the title comes before the chart image
        if (/Oxibench sample (PDF|report)/.test(head)) return new File([typeof pages === "function" ? await pages() : sampleBytes(pages)], "oxibench-sample.pdf", { type: "application/pdf" });
      }
      return file;
    }
    const looksPdf = (f) => /\.pdf$/i.test(f.name || "") || f.type === "application/pdf";

    /* --- the in-browser engine */
    const bridge = () => root.OXI_WASM_BRIDGE || null;
    async function engineRun(tools, job, inputs) {
      const B = bridge();
      if (!B) throw Object.assign(new Error("The in-browser engine is not available on this page."), { code: "E-BROWSER" });
      const [{ client }, manifest] = await Promise.all([B.getClient(), B.loadManifest()]);
      const mod = B.pickModule(manifest, { tools });
      if (!mod) throw Object.assign(new Error("This copy of the site cannot do that step."), { code: "E-BROWSER" });
      const handle = client.run(job, inputs.map((i) => ({ name: i.name, data: i.bytes.slice().buffer })), { module: mod.name });
      return { result: handle.result, cancel: () => handle.cancel() };
    }
    async function engineOutputs(run) {
      const res = await run.result;
      const outs = (res && res.outputs ? res.outputs : []).filter((o) => o.data && (o.data.byteLength || o.data.length));
      if (outs.length) return outs;
      const f = res && res.summary && res.summary.failures && res.summary.failures[0];
      throw Object.assign(new Error(f && f.message ? f.message : "The engine returned no file."), { code: (f && f.code) || "E-BROWSER", hint: f && f.hint });
    }
    /* Bytes while an engine module downloads: cb({loaded, total, name}); returns an unsubscribe function. */
    function watchDownloads(cb) {
      const B = bridge();
      if (!B || typeof B.onDownloadProgress !== "function") return () => {};
      const off = B.onDownloadProgress((e) => { if (!e.done) cb(e); else cb(null); });
      const stop = () => { try { off(); } catch { /* gone */ } };
      cleanups.push(stop);
      return stop;
    }
    const mb = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);

    /* Page pictures through the engine's pdf.render, in small batches, one batch at a time. */
    const renderer = (() => {
      const q = [];
      let busy = false, dead = false;
      const pump = async () => {
        if (busy || disposed || dead || !q.length) return;
        busy = true;
        const first = q.shift();
        const batch = [first];
        for (let i = 0; i < q.length && batch.length < 12;) {
          if (q[i].src === first.src && q[i].dpi === first.dpi) batch.push(...q.splice(i, 1)); else i++;
        }
        const byPage = new Map();
        for (const w of batch) { if (!byPage.has(w.page)) byPage.set(w.page, []); byPage.get(w.page).push(w.cb); }
        const pages = [...byPage.keys()].sort((a, b) => a - b);
        try {
          const run = await engineRun(["pdf.render"], { format: "png", pipeline: { steps: [{ tool: "pdf.render", opts: { dpi: first.dpi, pages: pages.join(",") } }] } }, [{ name: "in.pdf", bytes: first.src.bytes }]);
          const outs = await engineOutputs(run);
          if (outs.length !== pages.length) throw new Error("The renderer returned an unexpected number of pages.");
          pages.forEach((p, i) => {
            const url = newUrl(new Blob([outs[i].data], { type: "image/png" }));
            for (const cb of byPage.get(p)) cb(url);
          });
        } catch (e) {
          if (!bridge() || (e && e.code === "E-BROWSER" && /not available|does not include/.test(e.message))) dead = true;
          for (const cbs of byPage.values()) for (const cb of cbs) cb(null);
        } finally {
          busy = false;
          if (!disposed) setTimeout(pump, 0);
        }
      };
      return {
        /** src: {bytes}; calls cb(url) or cb(null) when the picture cannot be made. */
        request(src, page, dpi, cb) { if (dead) { cb(null); return; } q.push({ src, page, dpi, cb }); pump(); },
        dropFor(src) { for (let i = q.length - 1; i >= 0; i--) if (q[i].src === src) q.splice(i, 1); },
        get dead() { return dead; },
      };
    })();

    /* A small "page previews are loading" line while the render module downloads. */
    function previewNote() {
      const note = el("p", { class: "pt-hint", hidden: true, role: "status" });
      watchDownloads((e) => {
        if (!e) { note.hidden = true; return; }
        if (e.name !== "pdf-render" && e.name !== "ml" && e.name !== "all") return;
        note.hidden = false;
        note.textContent = `Loading page previews: ${mb(e.loaded)} of ${mb(e.total)} MB (once; then offline).`;
      });
      return note;
    }

    /* Fill the shell's result thumbnails with the first page of each PDF result. */
    function pictureResults(box, items, max) {
      if (!box || !box.querySelectorAll) return;
      const thumbs = box.querySelectorAll(".sx-res__thumb");
      items.slice(0, max || 12).forEach((it, i) => {
        const host = thumbs[i];
        if (!host || !it.bytes || !/\.pdf$/i.test(it.name)) return;
        renderer.request({ bytes: it.bytes }, 1, 30, (url) => {
          if (!url || disposed || !host.isConnected) return;
          host.textContent = "";
          host.append(el("img", { src: url, alt: "", style: { width: "100%", height: "100%", objectFit: "contain", background: "#fff" } }));
        });
      });
    }

    /* --- pointer + keyboard reordering for a <ul> of rows with a .pt-grip button */
    function sortable(ul, onMove, live) {
      ul.addEventListener("pointerdown", (e) => {
        const grip = e.target.closest && e.target.closest(".pt-grip");
        if (!grip || (e.button !== undefined && e.button !== 0)) return;
        const li = grip.closest("li");
        if (!li) return;
        e.preventDefault();
        try { grip.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
        const from = [...ul.children].indexOf(li);
        li.classList.add("is-drag");
        const move = (ev) => {
          const y = ev.clientY;
          if (y < 64) window.scrollBy(0, -14); else if (y > window.innerHeight - 64) window.scrollBy(0, 14);
          const sibs = [...ul.children];
          const cur = sibs.indexOf(li);
          let idx = sibs.length - 1;
          for (let i = 0; i < sibs.length; i++) {
            const r = sibs[i].getBoundingClientRect();
            if (y < r.top + r.height / 2) { idx = i; break; }
          }
          if (idx === cur) return;
          ul.insertBefore(li, idx > cur ? sibs[idx].nextSibling : sibs[idx]);
        };
        const up = () => {
          grip.removeEventListener("pointermove", move);
          grip.removeEventListener("pointerup", up);
          grip.removeEventListener("pointercancel", up);
          li.classList.remove("is-drag");
          const to = [...ul.children].indexOf(li);
          if (to !== from) onMove(from, to);
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up);
        grip.addEventListener("pointercancel", up);
      });
      ul.addEventListener("keydown", (e) => {
        const grip = e.target.closest && e.target.closest(".pt-grip");
        if (!grip) return;
        const li = grip.closest("li");
        const i = [...ul.children].indexOf(li);
        const n = ul.children.length;
        const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
        if (to === null) return;
        e.preventDefault();
        if (to < 0 || to >= n || to === i) return;
        onMove(i, to, true);
        if (live) live.textContent = `Moved to position ${to + 1} of ${n}.`;
        const g = ul.children[to] && ul.children[to].querySelector(".pt-grip");
        if (g) g.focus();
      });
    }

    /* --- a list of page numbers, typed or clicked */
    const rangeText = (list) => describePages(list).replace(/–/g, "-");
    function checkRange(text, total, emptyMeansAll) {
      const t = String(text || "").trim();
      if (!total) return { list: null, msg: "" };
      if (!t) return emptyMeansAll ? { list: null, all: true, msg: `All ${plural(total, "page")}` } : { list: null, error: true, msg: "Type pages like 1-3, 5 or odd." };
      try {
        const list = parsePageRanges(t, total);
        return { list, msg: `${list.length} of ${plural(total, "page")}: ${describePages(list)}` };
      } catch (e) { return { list: null, error: true, msg: e.message }; }
    }

    /* --- the page grid: pictures from the engine, optional selection and a visual rotation */
    function pageGrid({ entry, interactive, selected, rotationOf, badgeOf, onToggle, cellTools }) {
      const total = entry.info.pages;
      const shown = Math.min(total, MAX_GRID_PAGES);
      const box = el("div", { class: "pt-grid", role: interactive ? "group" : "list", "aria-label": "Pages" });
      const cells = [];
      let sizes = [];
      const C = 1 / 1.2;
      const lib = root.OXI_PDF_LIB;
      const layout = (c, i) => {
        const A0 = c.aspect;
        const d = ((rotationOf ? rotationOf(i + 1) : 0) % 360 + 360) % 360;
        const swap = d % 180 !== 0;
        const A = swap ? 1 / A0 : A0;
        const w = A <= C ? (100 * A) / C : 100;
        const h = A <= C ? 100 : (100 * C) / A;
        c.sheet.style.width = `${w}%`;
        c.sheet.style.height = `${h}%`;
        c.img.style.width = swap ? `${100 / A}%` : "100%";
        c.img.style.height = swap ? `${100 * A}%` : "100%";
        c.img.style.setProperty("--rot", `${d}deg`);
      };
      const update = () => {
        cells.forEach((c, i) => {
          const n = i + 1;
          const sel = selected ? selected(n) : false;
          if (interactive) c.node.setAttribute("aria-pressed", String(sel));
          layout(c, i);
          const b = badgeOf ? badgeOf(n) : null;
          c.badge.hidden = !b;
          if (b) { c.badge.textContent = b.text; c.badge.className = `pt-badge ${b.cls || ""}`; }
          c.node.setAttribute("aria-label", `Page ${n}${interactive ? (sel ? ", selected" : ", not selected") : ""}${b ? `, ${b.text}` : ""}`);
        });
      };
      const cache = entry.thumbs || (entry.thumbs = new Map());
      let observer = null;
      if (typeof IntersectionObserver === "function") {
        observer = new IntersectionObserver((list) => {
          for (const en of list) {
            if (!en.isIntersecting) continue;
            const c = en.target.__cell;
            observer.unobserve(en.target);
            if (c && !c.requested) {
              c.requested = true;
              const hit = cache.get(c.n);
              if (hit) { c.sheet.classList.remove("is-skel"); c.img.src = hit; continue; }
              renderer.request(entry, c.n, 32, (url) => {
                if (disposed || !c.node.isConnected) return;
                c.sheet.classList.remove("is-skel");
                if (url) { cache.set(c.n, url); c.img.src = url; }
              });
            }
          }
        }, { rootMargin: "400px 0px" });
        cleanups.push(() => observer.disconnect());
      }
      for (let i = 0; i < shown; i++) {
        const n = i + 1;
        const img = el("img", { alt: "", draggable: "false" });
        const sheet = el("span", { class: "pt-sheet is-skel" }, img);
        const badge = el("span", { class: "pt-badge", hidden: true });
        const node = el(interactive ? "button" : "div", { class: `pt-page${interactive ? "" : " is-static"}`, type: interactive ? "button" : null, tabindex: interactive ? (i === 0 ? "0" : "-1") : null, role: interactive ? null : "listitem" },
          el("span", { class: "pt-paper" }, sheet),
          interactive ? el("span", { class: "pt-chk" }, svgIcon("check", 12)) : null,
          badge,
          el("span", { class: "pt-num", text: String(n) }));
        const c = { n, node, sheet, img, badge, aspect: 0.7727, requested: false };
        node.__cell = c;
        if (interactive) node.addEventListener("click", (ev) => { onToggle(n, { shift: ev.shiftKey }); });
        cells.push(c);
        // Per-page buttons (turn this page) sit beside the page button, never inside it.
        if (cellTools) box.append(el("div", { class: "pt-cell" }, node, el("div", { class: "pt-ctools" }, ...cellTools(n))));
        else box.append(node);
        if (observer) observer.observe(node); else if (i < 24) { c.requested = true; renderer.request(entry, n, 32, (url) => { if (url) { cache.set(n, url); sheet.classList.remove("is-skel"); img.src = url; } }); }
      }
      if (interactive) {
        box.addEventListener("keydown", (e) => {
          const cur = e.target.closest && e.target.closest(".pt-page");
          if (!cur) return;
          const i = cells.findIndex((c) => c.node === cur);
          const per = Math.max(1, Math.round(box.clientWidth / (cur.offsetWidth + 10)));
          const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowDown" ? i + per : e.key === "ArrowUp" ? i - per : e.key === "Home" ? 0 : e.key === "End" ? cells.length - 1 : null;
          if (to === null) return;
          e.preventDefault();
          const t = cells[Math.max(0, Math.min(cells.length - 1, to))];
          for (const c of cells) c.node.tabIndex = -1;
          t.node.tabIndex = 0;
          t.node.focus();
        });
      }
      // The real page shapes (landscape pages, existing rotation) arrive without waiting for pictures.
      Promise.resolve().then(async () => {
        try { if (lib && typeof lib.pageInfo === "function") sizes = await lib.pageInfo(entry.bytes); } catch { sizes = []; }
        if (disposed) return;
        sizes.slice(0, shown).forEach((s, i) => {
          if (!s || !s.w || !s.h) return;
          const r = Number(s.rotate) || 0;
          cells[i].aspect = r % 180 !== 0 ? s.h / s.w : s.w / s.h;
        });
        update();
      });
      update();
      return { node: box, update, shown, total };
    }

    /* --- the single-PDF input: drop zone → file card (+ extra nodes below) */
    function singleInput({ title, onLoad, onClear, extra, samplePages }) {
      const card = el("div", { hidden: true });
      const picker = el("input", { type: "file", accept: PDF_ACCEPT, hidden: true });
      let current = null, token = 0;
      const drop = ctx.fileDrop({ accept: PDF_ACCEPT, label: "Drop a PDF here or click to browse", onFiles: (fs) => load(fs[0]) });
      const section = ctx.input(title || "PDF", drop, card, picker, ...(extra || []));
      picker.addEventListener("change", () => { if (picker.files && picker.files[0]) load(picker.files[0]); picker.value = ""; });
      function clear() {
        token++;
        current = null;
        card.hidden = true;
        card.textContent = "";
        drop.classList.remove("is-loaded");
        ctx.status(null);
        if (onClear) onClear();
      }
      function showCard(entry) {
        card.textContent = "";
        // Like every file tool: the drop zone shrinks to one line ("Choose another file") above the file row.
        drop.classList.add("is-loaded");
        const ok = entry.info.ok;
        const meta = ok ? `${plural(entry.info.pages, "page")} · ${ctx.fmtBytes(entry.size)}${entry.info.version ? ` · PDF ${entry.info.version}` : ""}${entry.info.repaired ? " · damaged, repaired" : ""}` : ctx.fmtBytes(entry.size);
        card.append(el("div", { class: "pt-card" },
          el("span", { class: "pt-thumb", text: "PDF" }),
          el("span", { class: "pt-main" }, el("span", { class: "pt-name", title: entry.name, text: entry.name }), el("span", { class: "pt-meta", text: meta })),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", "aria-label": `Remove ${entry.name}`, onClick: clear })));
        if (!ok) card.append(unreadableNotice(entry));
        else if (entry.info.repaired) card.append(el("div", { class: "sx-msg sx-msg--warn", style: { marginTop: "10px" }, role: "status", text: "This file was damaged and has been repaired. Some pages may be missing: check the page count." }));
        card.hidden = false;
      }
      async function load(file) {
        if (!file) return;
        const my = ++token;
        ctx.status(null);
        try {
          file = await upgradeSample(file, samplePages);
          const entry = await readPdf(file);
          if (disposed || my !== token) return;
          current = entry;
          showCard(entry);
          if (entry.info.ok) onLoad(entry); else if (onClear) onClear();
        } catch (e) { if (my === token) fail(e); }
      }
      if (ctx.file) load(ctx.file);
      return { section, get: () => current, load, clear };
    }

    /* A PDF the quick in-browser reader cannot open: say why and what to do. */
    function unreadableNotice(entry) {
      const info = entry.info;
      const enc = info.code === "ENCRYPTED";
      const text = enc ? "This PDF is password-protected. Remove the password first, then come back."
        : info.code === "NOT_PDF" ? "This file is not a PDF."
          : `${info.message || "This PDF could not be read."}`;
      return el("div", { class: "sx-msg sx-msg--warn", style: { marginTop: "10px" }, role: "status" },
        el("span", { text }),
        enc ? el("div", { class: "pt-tools" }, el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Open Unlock PDF", onClick: () => ctx.openTool("pdf-unlock", [new File([entry.bytes], entry.name, { type: "application/pdf" })]) })) : null);
    }

    function segmented(options, value, onChange, label) {
      const wrap = el("div", { class: "sx-seg", role: "group", "aria-label": label || null });
      const btns = options.map(([v, text]) => el("button", { type: "button", "aria-pressed": String(v === value), text, onClick: () => {
        btns.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === v)));
        onChange(v);
      } }));
      wrap.append(...btns);
      return wrap;
    }
    const field = (label, control, cls) => el(/^(INPUT|SELECT|TEXTAREA)$/.test(control.tagName) ? "label" : "div", { class: `sx-field${cls ? ` ${cls}` : ""}` }, el("span", { text: label }), control);

    /* Wrap an action's run: errors become one plain sentence with an E-PDF-… code; Cancel is not an error. */
    const guard = (fn) => async () => {
      try { return await fn(); } catch (e) {
        const d = describeError(e);
        if (d.kind === "CANCELLED" || d.code === "E-CANCELLED") { ctx.status("info", "Cancelled."); return undefined; }
        throw Object.assign(new Error(d.message), { code: d.code });
      }
    };
    return { guard, el, fail, describeError, readPdf, sampleBytes, upgradeSample, looksPdf, engineRun, engineOutputs, watchDownloads, renderer, previewNote, pictureResults, sortable, rangeText, checkRange, pageGrid, singleInput, unreadableNotice, segmented, field, baseName, cleanFileName, plural, newUrl, dropUrl, mb, isDisposed: () => disposed, cleanups };
  }

  /* ================================================================ the tools */
  const TOOLS = {};
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* ---------------------------------------------------------------- MERGE */
  TOOLS.merge = function merge(kit, ctx) {
    const { el } = kit;
    const list = [];
    const ul = el("ul", { class: "pt-list", "aria-label": "PDFs to merge, in order" });
    const live = el("div", { class: "pt-live", role: "status", "aria-live": "polite" });
    const hint = el("p", { class: "pt-hint", role: "status" });
    const tools = el("div", { class: "pt-tools", hidden: true });
    const note = kit.previewNote();
    const nameP = ctx.prefs("name", "merged.pdf");
    const nameIn = el("input", { type: "text", value: nameP.get(), maxlength: "120", autocomplete: "off", spellcheck: "false", "aria-label": "Output file name" });
    nameIn.addEventListener("input", () => nameP.set(nameIn.value));

    const validateRange = (f) => {
      f.rangeList = null; f.rangeErr = "";
      const t = (f.rangeText || "").trim();
      if (!t || !f.info.ok) return;
      const r = kit.checkRange(t, f.info.pages, true);
      if (r.error) f.rangeErr = r.msg; else f.rangeList = r.list;
    };
    function row(f, i) {
      const thumb = el("span", { class: `pt-thumb${f.info.ok && !f.thumbUrl ? " is-skel" : ""}`, text: f.info.ok ? "" : "!" });
      if (f.thumbUrl) { thumb.classList.remove("is-skel"); thumb.append(el("img", { src: f.thumbUrl, alt: "" })); }
      f.thumbEl = thumb;
      const kept = f.rangeList ? f.rangeList.length : f.info.pages;
      const meta = f.info.ok
        ? `${kit.plural(f.info.pages, "page")}${f.rangeList ? ` → ${kept} selected` : ""} · ${ctx.fmtBytes(f.size)}${f.info.repaired ? " · damaged, repaired" : ""}`
        : ctx.fmtBytes(f.size);
      const metaEl = el("span", { class: "pt-meta", text: meta });
      const err = el("div", { class: "pt-err", role: "alert", hidden: !(f.rangeErr || !f.info.ok) });
      const setErr = () => {
        err.textContent = "";
        err.hidden = !(f.rangeErr || !f.info.ok);
        if (!f.info.ok) {
          const enc = f.info.code === "ENCRYPTED";
          err.append(enc ? "Password-protected. Unlock it first. " : f.info.code === "NOT_PDF" ? "Not a PDF. " : `${f.info.message || "Could not be read."} `);
          if (enc) err.append(el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Open Unlock PDF", onClick: () => ctx.openTool("pdf-unlock", [new File([f.bytes], f.name, { type: "application/pdf" })]) }));
        } else if (f.rangeErr) err.textContent = f.rangeErr;
      };
      setErr();
      const rng = el("input", { type: "text", class: `pt-range${f.rangeErr ? " is-invalid" : ""}`, placeholder: "All pages", value: f.rangeText || "", disabled: !f.info.ok, autocomplete: "off", spellcheck: "false", "aria-label": `Pages to use from ${f.name} (blank for all)` });
      rng.addEventListener("input", () => {
        f.rangeText = rng.value;
        validateRange(f);
        rng.classList.toggle("is-invalid", Boolean(f.rangeErr));
        setErr();
        metaEl.textContent = f.info.ok ? `${kit.plural(f.info.pages, "page")}${f.rangeList ? ` → ${f.rangeList.length} selected` : ""} · ${ctx.fmtBytes(f.size)}${f.info.repaired ? " · damaged, repaired" : ""}` : "";
        refresh();
      });
      return el("li", { class: `pt-row${f.info.ok ? "" : " is-bad"}`, dataset: { id: f.id } },
        el("button", { type: "button", class: "pt-grip", "aria-label": `Reorder ${f.name}. Drag, or use the arrow keys.`, title: "Drag to reorder" }, svgIcon("grip", 18)),
        thumb,
        el("span", { class: "pt-main" }, el("span", { class: "pt-name", title: f.name, text: `${i + 1}. ${f.name}` }), metaEl),
        rng,
        el("button", { type: "button", class: "btn btn--ghost btn--sm pt-rm-text", "aria-label": `Remove ${f.name}`, text: "Remove", onClick: () => remove(f) }),
        err);
    }
    function draw() {
      ul.textContent = "";
      list.forEach((f, i) => ul.append(row(f, i)));
      refresh();
    }
    function remove(f) {
      const i = list.indexOf(f);
      if (i < 0) return;
      kit.renderer.dropFor(f);
      list.splice(i, 1);
      draw();
    }
    kit.sortable(ul, (from, to) => { const [m] = list.splice(from, 1); list.splice(to, 0, m); draw(); }, live);

    const act = ctx.action({
      label: "Merge PDFs",
      run: kit.guard(async () => {
        ctx.status("busy", "Merging…");
        await tick();
        const buffers = [];
        for (const f of list) {
          buffers.push(f.rangeList ? await splitPdf(f.bytes, f.rangeList) : f.bytes);
        }
        const out = await mergePdfs(buffers, marksCb.checked ? { titles: list.map((f) => kit.baseName(f.name || (f.file && f.file.name) || "")) } : undefined);
        const info = await inspectPdf(out);
        const name = kit.cleanFileName(nameIn.value || "merged", "pdf");
        const box = ctx.results([{ name, bytes: out, note: `${kit.plural(info.pages, "page")} from ${kit.plural(list.length, "file")}` }], { title: `Merged ${kit.plural(list.length, "PDF")} into ${kit.plural(info.pages, "page")}` });
        kit.pictureResults(box, [{ name, bytes: out }]);
      }),
    });
    function refresh() {
      const bad = list.filter((f) => !f.info.ok);
      const rangeBad = list.some((f) => f.rangeErr);
      const pages = list.reduce((s, f) => s + (f.info.ok ? (f.rangeList ? f.rangeList.length : f.info.pages) : 0), 0);
      const ready = list.length >= 2 && !bad.length && !rangeBad;
      act.setDisabled(!ready);
      act.setLabel(list.length >= 2 ? `Merge ${list.length} PDFs · ${kit.plural(pages, "page")}` : "Merge PDFs");
      tools.hidden = list.length < 2;
      hint.classList.toggle("is-warn", Boolean(bad.length || rangeBad));
      hint.textContent = !list.length ? "Add two or more PDFs. Drag the handle to put them in order."
        : list.length === 1 ? "Add at least one more PDF to merge."
          : bad.length ? "Remove or unlock the PDF marked in red."
            : rangeBad ? "Fix the page range marked in red."
              : `${kit.plural(pages, "page")} in total. Drag to reorder; type pages like 1-3 to use only some.`;
    }
    tools.append(
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Sort A–Z", onClick: () => { list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })); draw(); } }),
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reverse", onClick: () => { list.reverse(); draw(); } }),
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear all", onClick: () => { for (const f of list) kit.renderer.dropFor(f); list.length = 0; ctx.status(null); draw(); } }));

    async function add(files) {
      ctx.status(null);
      for (let file of files) {
        try {
          file = await kit.upgradeSample(file, 3);
          const f = await kit.readPdf(file);
          if (kit.isDisposed()) return;
          f.rangeText = ""; f.rangeList = null; f.rangeErr = ""; f.thumbUrl = null;
          list.push(f);
          if (f.info.ok) kit.renderer.request(f, 1, 24, (url) => {
            if (!url || kit.isDisposed()) return;
            f.thumbUrl = url;
            if (f.thumbEl && f.thumbEl.isConnected) { f.thumbEl.classList.remove("is-skel"); f.thumbEl.append(el("img", { src: url, alt: "" })); }
          });
        } catch (e) { kit.fail(e); }
      }
      draw();
    }
    ctx.input("PDFs to merge",
      ctx.fileDrop({
        accept: PDF_ACCEPT, multiple: true, label: "Drop PDFs here or click to add", onFiles: add,
        // Merging needs two files: the sample is a pair, so Merge works right after "Try a sample".
        sample: () => [new File([kit.sampleBytes(3)], "sample-report.pdf", { type: "application/pdf" }), new File([kit.sampleBytes(2)], "sample-appendix.pdf", { type: "application/pdf" })],
      }),
      ul, tools, hint, note, live);
    const marksP = ctx.prefs("bookmarks", true);
    const marksCb = el("input", { type: "checkbox", checked: Boolean(marksP.get()), "data-opt": "bookmarks" });
    marksCb.addEventListener("change", () => marksP.set(marksCb.checked));
    ctx.options("Output", kit.field("File name", nameIn),
      el("label", { class: "sx-check", style: { marginTop: "8px" } }, marksCb, el("span", { text: "Add a bookmark for each file (shown in the reader's sidebar)" })));
    ctx.output("Result");
    if (ctx.files && ctx.files.length) add(ctx.files);
    refresh();
  };

  /* ---------------------------------------------------------------- page selection shared by split / rotate */
  function selectionState(kit, ctx, { emptyMeansAll, onChange }) {
    const rangeIn = kit.el("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: emptyMeansAll ? "All pages (or e.g. 2-5, odd)" : "e.g. 1-3, 5, 8-", "aria-label": "Pages" });
    const msg = kit.el("p", { class: "pt-hint", role: "status" });
    const st = { total: 0, list: [], all: Boolean(emptyMeansAll), none: false, error: false, last: 0, rangeIn, msg };
    const sync = () => {
      if (st.none) {
        st.error = false; st.all = false; st.list = [];
        rangeIn.classList.remove("is-invalid"); rangeIn.setAttribute("aria-invalid", "false");
        msg.textContent = st.total ? "Select at least one page." : "";
        msg.classList.add("is-warn");
        onChange();
        return;
      }
      if (!emptyMeansAll && !rangeIn.value.trim()) {
        st.error = false; st.all = false; st.list = [];
        rangeIn.classList.remove("is-invalid"); rangeIn.setAttribute("aria-invalid", "false");
        msg.textContent = st.total ? "Click the pages you want, or type a range like 1-3, 5." : "";
        msg.classList.remove("is-warn");
        onChange();
        return;
      }
      const r = kit.checkRange(rangeIn.value, st.total, emptyMeansAll);
      st.error = Boolean(r.error);
      rangeIn.classList.toggle("is-invalid", st.error);
      rangeIn.setAttribute("aria-invalid", String(st.error));
      if (r.all) { st.all = true; st.list = Array.from({ length: st.total }, (_, i) => i + 1); } else { st.all = false; st.list = r.list || []; }
      msg.textContent = st.total ? r.msg : "";
      msg.classList.toggle("is-warn", st.error);
      onChange();
    };
    rangeIn.addEventListener("input", () => { st.none = false; sync(); });
    st.sync = sync;
    st.has = (n) => st.list.includes(n);
    st.setList = (list) => {
      const sorted = [...new Set(list)].sort((a, b) => a - b);
      st.none = emptyMeansAll && sorted.length === 0;
      if (emptyMeansAll && sorted.length === st.total) rangeIn.value = "";
      else rangeIn.value = kit.rangeText(sorted);
      sync();
    };
    st.toggle = (n, { shift }) => {
      const set = new Set(st.list);
      if (shift && st.last) {
        const [a, b] = [Math.min(st.last, n), Math.max(st.last, n)];
        const on = !set.has(n);
        for (let i = a; i <= b; i++) { if (on) set.add(i); else set.delete(i); }
      } else if (set.has(n)) set.delete(n); else set.add(n);
      st.last = n;
      st.setList([...set]);
    };
    st.reset = (total) => { st.total = total; st.last = 0; st.none = false; rangeIn.value = ""; sync(); };
    return st;
  }
  function quickPicks(kit, st, getTotal) {
    const mk = (text, fn) => kit.el("button", { type: "button", class: "btn btn--ghost btn--sm", text, onClick: () => { const t = getTotal(); if (t) st.setList(fn(t)); } });
    const seq = (t, step, from) => { const o = []; for (let i = from; i <= t; i += step) o.push(i); return o; };
    return kit.el("div", { class: "pt-tools", style: { marginTop: "0" } },
      mk("All", (t) => seq(t, 1, 1)), mk("Odd", (t) => seq(t, 2, 1)), mk("Even", (t) => seq(t, 2, 2)),
      mk("Invert", (t) => seq(t, 1, 1).filter((n) => !st.has(n))), mk("None", () => []));
  }

  /* ---------------------------------------------------------------- SPLIT */
  TOOLS.split = function split(kit, ctx) {
    const { el } = kit;
    const modeP = ctx.prefs("mode", "extract");
    const everyP = ctx.prefs("every", 1);
    let mode = ["extract", "every", "ranges", "size"].includes(modeP.get()) ? modeP.get() : "extract";
    const sizeP = ctx.prefs("maxMb", 5);
    const sizeIn = el("input", { type: "number", class: "sx-w-num", min: "0.1", step: "0.5", value: String(sizeP.get() || 5), "data-opt": "maxMb" });
    const sizeMsg = el("p", { class: "pt-hint", role: "status" });
    let entry = null, grid = null;
    const gridHost = el("div", {});
    const note = kit.previewNote();
    const everyIn = el("input", { type: "number", class: "sx-w-num", min: "1", step: "1", value: String(everyP.get() || 1), "aria-label": "Pages per file" });
    const groupsIn = el("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: "e.g. 1-3, 4-6, 7-", "aria-label": "One range per file", value: "" });
    const groupsMsg = el("p", { class: "pt-hint", role: "status" });
    const everyMsg = el("p", { class: "pt-hint", role: "status" });
    const sel = selectionState(kit, ctx, { emptyMeansAll: false, onChange: () => refresh() });
    const picks = quickPicks(kit, sel, () => (entry ? entry.info.pages : 0));

    const everyRow = el("div", {}, kit.field("Pages per file", everyIn), everyMsg);
    const sizeRow = el("div", {}, kit.field("Largest file size (MB)", sizeIn), sizeMsg);
    const groupsRow = el("div", {}, kit.field("One range per file, separated by commas", groupsIn), groupsMsg);
    const sepP = ctx.prefs("separate", false);
    const sepCb = el("input", { type: "checkbox", checked: Boolean(sepP.get()), "data-opt": "separate" });
    sepCb.addEventListener("change", () => { sepP.set(sepCb.checked); refresh(); });
    const extractRow = el("div", {}, kit.field("Pages to keep", sel.rangeIn), sel.msg,
      el("label", { class: "sx-check" }, sepCb, "Save each selected page as its own PDF"));
    const modeSeg = kit.segmented([["extract", "Extract"], ["every", "Every N"], ["ranges", "Ranges"], ["size", "By size"]], mode, (v) => { mode = v; modeP.set(v); buildGrid(); refresh(); }, "How to split");
    const help = el("p", { class: "pt-hint" });

    /* what the current settings would produce: { files: [{pages}], error?, msg } */
    function plan() {
      if (!entry || !entry.info.ok) return { files: null, msg: "" };
      const total = entry.info.pages;
      if (mode === "extract") {
        if (sel.error) return { files: null, error: true, msg: "" };
        // Nothing picked yet: the most common wish is "every page on its own", so that is what the button does.
        if (!sel.list.length) {
          if (total > MAX_SPLIT_FILES) return { files: null, msg: "" };
          return { files: Array.from({ length: total }, (_, i) => ({ pages: [i + 1] })), everyPage: true };
        }
        if (sepCb.checked && sel.list.length > 1) return { files: sel.list.slice(0, MAX_SPLIT_FILES).map((n) => ({ pages: [n] })) };
        return { files: [{ pages: sel.list }] };
      }
      if (mode === "every") {
        const n = Math.floor(Number(everyIn.value));
        if (!Number.isFinite(n) || n < 1) return { files: null, error: true, msg: "Enter 1 or more pages per file." };
        const files = [];
        for (let i = 1; i <= total; i += n) files.push({ pages: Array.from({ length: Math.min(n, total - i + 1) }, (_, k) => i + k) });
        if (files.length > MAX_SPLIT_FILES) return { files: null, error: true, msg: `That makes ${files.length} files; the most is ${MAX_SPLIT_FILES}. Use more pages per file.` };
        return { files, msg: `${kit.plural(files.length, "file")}${files.length > 1 ? ` of ${n} page${n === 1 ? "" : "s"} (the last may be shorter)` : ""}` };
      }
      if (mode === "size") {
        const mb = Number(sizeIn.value);
        if (!Number.isFinite(mb) || mb < 0.1) return { files: null, error: true, msg: "Enter 0.1 MB or more." };
        // How the pages fall into files is only known by writing them, so the button does that.
        return { files: [], bySize: Math.round(mb * 1e6), msg: `Pages stay in order; each file holds as many as fit. This PDF is ${ctx.fmtBytes(entry.size)}.` };
      }
      const parts = groupsIn.value.split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) return { files: null, msg: "Type one range per file, like 1-3, 4-6, 7-." };
      if (parts.length > MAX_SPLIT_FILES) return { files: null, error: true, msg: `That makes ${parts.length} files; the most is ${MAX_SPLIT_FILES}.` };
      const files = [];
      for (const p of parts) {
        try { files.push({ pages: parsePageRanges(p, total) }); } catch (e) { return { files: null, error: true, msg: `“${p}”: ${e.message}` }; }
      }
      return { files, msg: `${kit.plural(files.length, "file")}: ${files.map((f) => describePages(f.pages)).join(" · ")}` };
    }
    function badgeOf(n) {
      if (mode === "extract") return null;
      const p = last;
      if (!p || !p.files) return null;
      const k = p.files.findIndex((f) => f.pages.includes(n));
      return k < 0 ? null : { text: `file ${k + 1}`, cls: `g${k % 4}` };
    }
    let last = null;
    function buildGrid() {
      gridHost.textContent = "";
      grid = null;
      if (!entry || !entry.info.ok) return;
      const interactive = mode === "extract";
      grid = kit.pageGrid({ entry, interactive, selected: (n) => interactive && sel.has(n), badgeOf, onToggle: (n, o) => sel.toggle(n, o) });
      const head = el("div", { class: "pt-gridhead" },
        el("b", { text: interactive ? "Click the pages to keep (⇧ for a range)" : "Pages in each file" }),
        interactive ? picks : null);
      gridHost.append(head, grid.node);
      if (entry.info.pages > grid.shown) gridHost.append(el("p", { class: "pt-hint", text: `Previews for the first ${grid.shown} pages. The page boxes still apply to all ${entry.info.pages}.` }));
    }
    function refresh() {
      everyRow.hidden = mode !== "every";
      groupsRow.hidden = mode !== "ranges";
      extractRow.hidden = mode !== "extract";
      sel.msg.hidden = mode !== "extract";
      help.textContent = mode === "extract" ? "Examples: 1-3, 5 · 4- (to the end) · odd · even · 5-1 (reversed). The order you type is kept."
        : mode === "every" ? "Every file gets this many pages, in order."
          : mode === "size" ? "For e-mail and upload limits." : "Each range becomes its own PDF. Ranges may overlap.";
      last = plan();
      if (mode === "every") { everyMsg.textContent = last.msg || ""; everyMsg.classList.toggle("is-warn", Boolean(last.error)); }
      sizeRow.hidden = mode !== "size";
      if (mode === "size") { sizeMsg.textContent = last.msg || ""; sizeMsg.classList.toggle("is-warn", Boolean(last.error)); }
      if (mode === "ranges") { groupsMsg.textContent = last.msg || ""; groupsMsg.classList.toggle("is-warn", Boolean(last.error)); }
      groupsIn.classList.toggle("is-invalid", mode === "ranges" && Boolean(last.error));
      if (grid) grid.update();
      const n = last.files ? last.files.length : 0;
      act.setDisabled(!last.files);
      if (mode === "extract" && entry && entry.info.ok && !sel.list.length && !sel.error) {
        sel.msg.textContent = `Nothing picked: every page becomes its own PDF (${kit.plural(entry.info.pages, "file")}). Click pages to extract only those.`;
        sel.msg.classList.remove("is-warn");
      }
      act.setLabel(last.bySize ? "Split by size" : !last.files ? (mode === "extract" ? "Extract pages" : "Split PDF")
        : last.everyPage ? `Split into ${kit.plural(n, "PDF")}`
          : mode === "extract" && n === 1 ? `Extract ${kit.plural(last.files[0].pages.length, "page")}` : `Split into ${kit.plural(n, "PDF")}`);
    }
    everyIn.addEventListener("input", () => { everyP.set(Number(everyIn.value) || 1); refresh(); });
    groupsIn.addEventListener("input", refresh);
    sizeIn.addEventListener("input", () => { if (Number(sizeIn.value) >= 0.1) sizeP.set(Number(sizeIn.value)); refresh(); });

    /** Consecutive pages in as few files as fit the limit (a single page over it gets a file of its own). */
    async function groupsBySize(limit) {
      const total = entry.info.pages, files = [];
      for (let start = 1; start <= total;) {
        const range = (n) => Array.from({ length: n }, (_, k) => start + k);
        const size = async (n) => (await splitPdf(entry.bytes, range(n))).length;
        let fit = 1, over = 0;
        // Double until too big, then halve the gap.
        for (let n = 2; start + n - 1 <= total; n *= 2) { if (await size(n) <= limit) fit = n; else { over = n; break; } }
        if (!over) over = total - start + 2;
        while (over - fit > 1) {
          const mid = (fit + over) >> 1;
          if (await size(mid) <= limit) fit = mid; else over = mid;
        }
        files.push({ pages: range(fit) });
        if (files.length > MAX_SPLIT_FILES) throw new Error(`That makes more than ${MAX_SPLIT_FILES} files. Allow a larger size.`);
        start += fit;
        ctx.status("busy", `Measuring… page ${start - 1} of ${total}`, { progress: (start - 1) / total });
        await tick();
      }
      return files;
    }

    const act = ctx.action({
      label: "Extract pages",
      run: kit.guard(async () => {
        const p = plan();
        if (!p.files || !entry) throw new Error("Choose pages first.");
        if (p.bySize) p.files = await groupsBySize(p.bySize);
        const base = kit.baseName(entry.name);
        const outs = [];
        const used = new Set();
        const nameFor = (pages) => {
          let b = `${base}-pages-${kit.rangeText(pages).replace(/,\s*/g, "_")}`.slice(0, 90);
          if (pages.length === 1) b = `${base}-page-${String(pages[0]).padStart(String(entry.info.pages).length, "0")}`;
          let name = `${b}.pdf`, k = 2;
          while (used.has(name)) name = `${b}-${k++}.pdf`;
          used.add(name);
          return name;
        };
        ctx.status("busy", p.files.length > 1 ? `Splitting into ${p.files.length} files…` : "Extracting…", { progress: 0 });
        await tick();
        if (p.files.length > 1 && p.files.every((f) => f.pages.length === 1)) {
          const parts = await splitPdfPages(entry.bytes, p.files.map((f) => f.pages[0]));
          p.files.forEach((f, i) => outs.push({ name: nameFor(f.pages), bytes: parts[i] }));
        } else {
          for (let i = 0; i < p.files.length; i++) {
            const bytes = await splitPdf(entry.bytes, p.files[i].pages);
            outs.push({ name: nameFor(p.files[i].pages), bytes });
            act.setProgress((i + 1) / p.files.length);
            if (p.files.length > 1 && i % 4 === 3) { ctx.status("busy", `Splitting… ${i + 1} of ${p.files.length}`, { progress: (i + 1) / p.files.length }); await tick(); }
          }
        }
        if (outs.length === 1) outs[0].before = entry.size;
        const big = p.bySize ? outs.filter((o) => o.bytes.length > p.bySize).length : 0;
        const box = ctx.results(outs, { title: outs.length === 1 ? `Extracted ${kit.plural(p.files[0].pages.length, "page")}` : `Split into ${kit.plural(outs.length, "PDF")}`, zipName: `${base}-split.zip` });
        kit.pictureResults(box, outs, 12);
        if (big) ctx.status("warn", `${big === 1 ? "1 page is" : `${big} pages are`} larger than the limit on their own. Compress the PDF to shrink them.`);
      }),
    });

    kit.singleInput({
      title: "PDF to split",
      samplePages: 6,
      extra: [gridHost, note],
      onLoad: (e) => {
        entry = e;
        sel.reset(e.info.pages);
        groupsIn.value = "";
        buildGrid();
        refresh();
      },
      onClear: () => { entry = null; sel.reset(0); buildGrid(); refresh(); },
    });
    ctx.options("Split", modeSeg, el("div", { style: { marginTop: "12px", display: "grid", gap: "8px" } }, extractRow, everyRow, groupsRow, sizeRow, help));
    ctx.output("Result");
    refresh();
  };

  /* ---------------------------------------------------------------- ROTATE */
  TOOLS.rotate = function rotate(kit, ctx) {
    const { el } = kit;
    const angleP = ctx.prefs("angle", 90);
    let angle = [90, 180, 270].includes(Number(angleP.get())) ? Number(angleP.get()) : 90;
    let entry = null, grid = null;
    // Turns made with a page's own buttons, on top of the turn for the selected pages.
    const extra = new Map();
    const gridHost = el("div", {});
    const note = kit.previewNote();
    const sel = selectionState(kit, ctx, { emptyMeansAll: true, onChange: () => refresh() });
    const picks = quickPicks(kit, sel, () => (entry ? entry.info.pages : 0));
    const seg = kit.segmented([[90, "90° right"], [180, "180°"], [270, "90° left"]], angle, (v) => { angle = Number(v); angleP.set(angle); refresh(); }, "Rotation");
    const norm = (d) => ((d % 360) + 360) % 360;
    const turnOf = (n) => norm((sel.has(n) ? angle : 0) + (extra.get(n) || 0));
    const turned = () => (entry ? Array.from({ length: entry.info.pages }, (_, i) => i + 1).filter((n) => turnOf(n)) : []);
    const resetBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reset page turns", hidden: true, onClick: () => { extra.clear(); refresh(); } });
    const nudge = (n, d) => { extra.set(n, norm((extra.get(n) || 0) + d)); refresh(); };
    const degText = (d) => (d === 90 ? "90° right" : d === 270 ? "90° left" : d === 180 ? "180°" : "no turn");

    function buildGrid() {
      gridHost.textContent = "";
      grid = null;
      if (!entry || !entry.info.ok) return;
      grid = kit.pageGrid({
        entry, interactive: true, selected: (n) => sel.has(n), rotationOf: turnOf, onToggle: (n, o) => sel.toggle(n, o),
        cellTools: (n) => [
          el("button", { type: "button", class: "pt-cbtn", title: "Turn this page left", "aria-label": `Turn page ${n} left`, dataset: { turn: "-90", page: String(n) }, onClick: () => nudge(n, -90) }, svgIcon("rotl", 16)),
          el("button", { type: "button", class: "pt-cbtn", title: "Turn this page right", "aria-label": `Turn page ${n} right`, dataset: { turn: "90", page: String(n) }, onClick: () => nudge(n, 90) }, svgIcon("rot", 16)),
        ],
      });
      gridHost.append(el("div", { class: "pt-gridhead" }, el("b", { text: "Click pages to include them (⇧ for a range), or turn one page with its own buttons" }), picks), grid.node, el("div", { class: "pt-tools" }, resetBtn));
      if (entry.info.pages > grid.shown) gridHost.append(el("p", { class: "pt-hint", text: `Previews for the first ${grid.shown} pages. The Pages box applies to all ${entry.info.pages}.` }));
    }
    function refresh() {
      if (grid) grid.update();
      resetBtn.hidden = ![...extra.values()].some(Boolean);
      const list = turned();
      const ok = Boolean(entry && entry.info.ok) && !sel.error && list.length > 0;
      act.setDisabled(!ok);
      act.setLabel(ok ? `Rotate ${kit.plural(list.length, "page")}` : "Rotate pages");
      if (entry && entry.info.ok && !sel.error && !sel.list.length) {
        sel.msg.textContent = list.length ? "Only the pages turned with their own buttons change." : "Select at least one page, or turn a page with its own buttons.";
        sel.msg.classList.toggle("is-warn", !list.length);
      }
    }
    const act = ctx.action({
      label: "Rotate pages",
      run: kit.guard(async () => {
        ctx.status("busy", "Rotating…");
        await tick();
        const list = turned();
        const mixed = [...extra.values()].some(Boolean);
        const all = sel.list.length === entry.info.pages;
        const out = mixed ? await rotatePagesPdf(entry.bytes, (i) => turnOf(i + 1)) : await rotatePdf(entry.bytes, angle, all ? undefined : sel.list);
        const label = mixed ? "each page by its own turn" : degText(angle);
        const where = list.length === entry.info.pages ? "all pages" : describePages(list);
        const box = ctx.results([{ name: `${kit.baseName(entry.name)}-rotated.pdf`, bytes: out, before: entry.size, note: `${label} · ${where}` }], { title: mixed ? `Rotated ${kit.plural(list.length, "page")}` : `Rotated ${kit.plural(list.length, "page")} ${label}` });
        kit.pictureResults(box, [{ name: "x.pdf", bytes: out }]);
      }),
    });
    kit.singleInput({
      title: "PDF to rotate",
      samplePages: 6,
      extra: [gridHost, note],
      onLoad: (e) => { entry = e; extra.clear(); sel.reset(e.info.pages); buildGrid(); refresh(); },
      onClear: () => { entry = null; extra.clear(); sel.reset(0); buildGrid(); refresh(); },
    });
    ctx.options("Rotation", kit.field("Turn clockwise by", seg), el("div", { style: { marginTop: "12px" } }, kit.field("Pages", sel.rangeIn), sel.msg));
    ctx.output("Result");
    refresh();
  };

  /* ---------------------------------------------------------------- WATERMARK and PAGE NUMBERS */
  TOOLS.stamp = function stamp(kit, ctx, isWm) {
    const { el } = kit;
    let entry = null;
    const P = (k, d) => ctx.prefs(k, d);
    const sel = selectionState(kit, ctx, { emptyMeansAll: true, onChange: () => { refresh(); schedulePreview(); } });
    /* Text outside WinAnsi (Cyrillic, Greek, CJK, Arabic, ...) goes through the engine's pdf.watermark or
     * pdf.page-numbers, which embed a subset Unicode font; Latin text keeps the in-page writer (stampPdf). */
    const needsEngine = (o) => !o.image && encodeWinAnsi(isWm ? o.watermark : o.numberFormat).replaced > 0;
    const hexRgb = (h) => { const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(h)); return m ? [1, 2, 3].map((i) => Math.round((parseInt(m[i], 16) / 255) * 1000) / 1000) : [0.45, 0.45, 0.45]; };
    const rgbHex = (c) => `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
    /** Any picture (or a canvas) as a watermark: RGB and alpha planes, each Flate-compressed for an image XObject. */
    async function pictureMark(src, maxSide = 1600) {
      let bmp;
      if (src instanceof HTMLCanvasElement) bmp = src;
      else {
        if (src.size > 40 * 1048576) throw Object.assign(new Error("Pictures over 40 MB are too large for a watermark."), { code: "E-PDF-LIMIT" });
        bmp = await createImageBitmap(src);
      }
      const srcW = bmp.width, srcH = bmp.height;
      if (!srcW || !srcH) throw Object.assign(new Error("The picture is empty."), { code: "E-PDF-IMAGE" });
      const k = Math.min(1, maxSide / Math.max(srcW, srcH));
      const w = Math.max(1, Math.round(srcW * k)), h = Math.max(1, Math.round(srcH * k));
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const g = cv.getContext("2d");
      g.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
      const px = g.getImageData(0, 0, w, h).data;
      const rgb = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
      let clear = false;
      for (let i = 0, j = 0, a = 0; i < px.length; i += 4, j += 3, a++) {
        rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2];
        alpha[a] = px[i + 3];
        if (px[i + 3] < 255) clear = true;
      }
      cv.width = cv.height = 0;
      const deflate = async (u8) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
      return { w, h, srcW, srcH, data: await deflate(rgb), alpha: clear ? await deflate(alpha) : null };
    }
    /** Text the standard font cannot set, drawn as a picture (only for the tiled layout, which the engine has no form of). */
    async function textPicture(o) {
      const text = o.watermark.trim().slice(0, 200);
      const cv = document.createElement("canvas");
      const g = cv.getContext("2d");
      const px = 160;
      const font = `bold ${px}px system-ui, "Noto Sans", sans-serif`;
      g.font = font;
      const tw = Math.max(1, Math.ceil(g.measureText(text).width));
      cv.width = Math.min(8000, tw + 24); cv.height = Math.round(px * 1.35);
      g.font = font;
      g.textBaseline = "middle";
      g.fillStyle = rgbHex(o.color || [0.45, 0.45, 0.45]);
      g.fillText(text, 12, cv.height / 2);
      const m = await pictureMark(cv, 8000);
      // The picture's width in points: the chosen size, or about 30% of a Letter page (like the Latin tiles).
      const sizePt = Number(o.fontSize) > 0 ? Number(o.fontSize) : Math.min(48, Math.max(10, (612 * 0.3 * px) / tw));
      return { ...o, watermark: undefined, image: m, imageWidthPt: (cv.width / px) * sizePt };
    }
    const grayHex = (g) => { const v = Math.round(Math.min(1, Math.max(0, g)) * 255).toString(16).padStart(2, "0"); return `#${v}${v}${v}`; };
    async function engineStamp(bytes, o) {
      const doc = await openDoc(bytes);
      const pages = doc.pages();
      const idx = Math.min(pages.length - 1, Math.max(0, (sel.list.length ? sel.list[0] : 1) - 1));
      const vm = visualMatrix(pageGeometry(doc, pages[idx]));
      let step;
      if (isWm) {
        const text = o.watermark.trim().slice(0, 200);
        // Same sizing as stampPdf, wide characters counted as one em.
        let units = 0;
        for (const ch of text) units += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u.test(ch) ? 1 : 0.6;
        units = Math.max(units, 0.5);
        const diag = Math.hypot(vm.W, vm.H);
        const fixed = Number(o.fontSize) > 0 ? Math.min(400, Math.max(6, Number(o.fontSize))) : 0;
        const layout = o.layout || "diagonal";
        let size, angle = 0, position = "center";
        if (layout === "diagonal") {
          size = fixed || Math.min(160, Math.max(12, (diag * 0.62) / units));
          if (!fixed && units * size > diag * 0.8) size = (diag * 0.8) / units;
          angle = Math.round((Math.atan2(vm.H, vm.W) * 1800) / Math.PI) / 10;
        } else if (layout === "horizontal") size = fixed || Math.min(160, Math.max(10, (vm.W * 0.8) / units));
        else { size = fixed || Math.min(28, Math.max(9, (vm.W * 0.6) / units)); position = layout === "top" ? "top" : "bottom"; }
        const color = Array.isArray(o.color) ? rgbHex(o.color) : grayHex(o.gray === undefined ? 0.5 : Number(o.gray));
        const opts = { text, size: Math.round(size * 10) / 10, opacity: Math.min(1, Math.max(0.02, o.opacity === undefined ? 0.25 : Number(o.opacity))), angle, color, position };
        if (o.behind) opts.behind = true;
        if (o.pages) opts.pages = o.pages.replace(/\s+/g, "");
        step = { tool: "pdf.watermark", opts };
      } else {
        const size = Math.min(48, Math.max(5, Number(o.numberFontSize) || 10));
        const top = o.numberVertical === "top";
        const pos = ["left", "center", "right"].includes(o.numberPosition) ? o.numberPosition : "center";
        // stampPdf's baseline: max(18, 2.2 em) from the bottom, or max(24, 2.4 em) below the top edge.
        const margin = top ? Math.max(24, size * 2.4) - size : Math.max(18, size * 2.2);
        const opts = { format: o.numberFormat.slice(0, 120).replace(/\{page\}/g, "{n}"), size, start: Number(o.startAt) || 0, margin: Math.round(margin * 10) / 10, position: `${top ? "top" : "bottom"}-${pos}`, color: "#333333" };
        if (o.pages) opts.pages = o.pages.replace(/\s+/g, "");
        step = { tool: "pdf.page-numbers", opts };
      }
      const B = root.OXI_WASM_BRIDGE;
      if (!B) throw Object.assign(new Error("These characters need the full engine, which is not available on this page."), { code: "E-BROWSER" });
      const [{ client }, manifest] = await Promise.all([B.getClient(), B.loadManifest()]);
      const mod = B.pickModule(manifest, { tools: [step.tool] });
      if (!mod) throw Object.assign(new Error("This copy of the site cannot do that step."), { code: "E-BROWSER" });
      const warnings = [];
      const onEvent = (e) => { if (e && e.event === "warning" && e.code === "W-PDF-GLYPHS-MISSING") warnings.push(e.message); };
      const handle = client.run({ pipeline: { steps: [step] } }, [{ name: "in.pdf", data: bytes.slice().buffer }], { module: mod.name, onEvent });
      const outs = await kit.engineOutputs({ result: handle.result });
      return { bytes: new Uint8Array(outs[0].data), warnings };
    }
    /** Stamp with the in-page writer, or the engine when the text needs a Unicode font. */
    async function stampAny(bytes, o) {
      if (needsEngine(o)) return isWm && o.layout === "tiled" ? { bytes: await stampPdf(bytes, await textPicture(o)), warnings: [] } : engineStamp(bytes, o);
      return { bytes: await stampPdf(bytes, o), warnings: [] };
    }
    const pv = el("div", { class: "pt-preview", "aria-live": "polite" }, el("p", { text: "A preview of the first stamped page appears here." }));
    const note = kit.previewNote();
    let getOpts;
    const controls = [];
    const bind = (pref, node, read, write, evt) => {
      write(pref.get());
      node.addEventListener(evt || "input", () => { pref.set(read()); schedulePreview(); refresh(); });
    };
    const rangeLabel = el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Pages" }), sel.rangeIn);

    if (isWm) {
      const textP = P("text", "CONFIDENTIAL"), opP = P("opacity", 20), szP = P("size", 0), kindP = P("kind", "text"), layP = P("layout", "diagonal"), behindP = P("behind", false), scaleP = P("imgScale", 40);
      // The colour replaces the old grey "tone" slider; an old tone carries over as its grey.
      const colorP = P("color", grayHex(Number(P("tone", 45).get()) / 100));
      let kind = kindP.get() === "picture" ? "picture" : "text";
      let mark = null, markSeq = 0;
      const textIn = el("input", { type: "text", maxlength: "120", "aria-label": "Watermark text", autocomplete: "off" });
      const opIn = el("input", { type: "range", min: "5", max: "100", "aria-label": "Opacity" });
      const szIn = el("input", { type: "range", min: "0", max: "160", step: "4", "aria-label": "Size" });
      const scIn = el("input", { type: "range", min: "5", max: "100", step: "5", "aria-label": "Picture width" });
      const colIn = el("input", { type: "color", "aria-label": "Colour", class: "pt-wm-color" });
      const laySel = el("select", { "aria-label": "Layout" },
        el("option", { value: "diagonal", text: "Diagonal across the page" }), el("option", { value: "horizontal", text: "Straight across the middle" }),
        el("option", { value: "tiled", text: "Tiled over the whole page" }), el("option", { value: "top", text: "Header (top centre)" }), el("option", { value: "bottom", text: "Footer (bottom centre)" }));
      const behindCb = el("input", { type: "checkbox", "data-opt": "behind" });
      const fileIn = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml", "aria-label": "Watermark picture" });
      const fileInfo = el("p", { class: "pt-hint", text: "PNG with a transparent background works best." });
      const opOut = el("output"), szOut = el("output"), scOut = el("output");
      const warn = el("p", { class: "pt-hint", hidden: true });
      bind(textP, textIn, () => textIn.value, (v) => { textIn.value = v; });
      bind(opP, opIn, () => Number(opIn.value), (v) => { opIn.value = v; opOut.textContent = `${v}%`; });
      bind(szP, szIn, () => Number(szIn.value), (v) => { szIn.value = v; szOut.textContent = Number(v) ? `${v} pt` : "Auto"; });
      bind(scaleP, scIn, () => Number(scIn.value), (v) => { scIn.value = v; scOut.textContent = `${v}% of the page width`; });
      bind(colorP, colIn, () => colIn.value, (v) => { colIn.value = /^#[0-9a-f]{6}$/i.test(String(v)) ? v : "#737373"; });
      bind(layP, laySel, () => laySel.value, (v) => { laySel.value = ["diagonal", "horizontal", "tiled", "top", "bottom"].includes(v) ? v : "diagonal"; }, "change");
      bind(behindP, behindCb, () => behindCb.checked, (v) => { behindCb.checked = Boolean(v); }, "change");
      opIn.addEventListener("input", () => { opOut.textContent = `${opIn.value}%`; });
      szIn.addEventListener("input", () => { szOut.textContent = Number(szIn.value) ? `${szIn.value} pt` : "Auto"; });
      scIn.addEventListener("input", () => { scOut.textContent = `${scIn.value}% of the page width`; });
      const swatches = el("div", { class: "pt-wm-swatches", role: "group", "aria-label": "Colour presets" },
        ...[["#737373", "Grey"], ["#d32f2f", "Red"], ["#1e5bb8", "Blue"], ["#000000", "Black"]].map(([hex, name]) => {
          const b = el("button", { type: "button", class: "pt-wm-swatch", title: name, "aria-label": name, style: { background: hex } });
          b.dataset.hex = hex;
          b.addEventListener("click", () => { colIn.value = hex; colorP.set(hex); syncSwatch(); schedulePreview(); });
          return b;
        }));
      const syncSwatch = () => { for (const b of swatches.children) b.setAttribute("aria-pressed", String(b.dataset.hex === colIn.value.toLowerCase())); };
      colIn.addEventListener("input", syncSwatch);
      syncSwatch();
      const syncWarn = () => {
        const r = kind === "text" && encodeWinAnsi(textIn.value).replaced;
        warn.hidden = !r;
        warn.textContent = !r ? "" : laySel.value === "tiled" ? "Tiled text outside Latin-1 is drawn as a picture, so it cannot be selected or searched." : "Uses an embedded Unicode font.";
      };
      textIn.addEventListener("input", syncWarn);
      laySel.addEventListener("change", syncWarn);
      const textField = kit.field("Watermark text", textIn);
      const colorField = el("div", { class: "sx-field" }, el("span", { text: "Colour" }), el("div", { class: "pt-wm-colrow" }, colIn, swatches));
      const sizeField = el("label", { class: "sx-field" }, el("span", {}, "Size ", szOut), szIn);
      const pictureField = el("div", { class: "sx-field" }, el("span", { text: "Picture" }), fileIn, fileInfo);
      const scaleField = el("label", { class: "sx-field" }, el("span", {}, "Width ", scOut), scIn);
      const syncKind = () => {
        const pic = kind === "picture";
        textField.hidden = colorField.hidden = sizeField.hidden = pic;
        pictureField.hidden = scaleField.hidden = !pic;
        syncWarn();
      };
      fileIn.addEventListener("change", async () => {
        const f = fileIn.files && fileIn.files[0];
        const my = ++markSeq;
        mark = null;
        if (!f) { fileInfo.textContent = "PNG with a transparent background works best."; refresh(); return; }
        fileInfo.textContent = `Reading ${f.name}…`;
        try {
          const m = await pictureMark(f);
          if (my !== markSeq) return;
          mark = m;
          fileInfo.textContent = `${f.name} · ${m.srcW} × ${m.srcH}${m.alpha ? " · transparent background kept" : ""}`;
        } catch (e) {
          if (my !== markSeq) return;
          fileInfo.textContent = `That picture could not be read (${kit.describeError(e).message}).`;
        }
        refresh();
        schedulePreview();
      });
      syncKind();
      controls.push(
        kit.field("Mark", kit.segmented([["text", "Text"], ["picture", "Picture"]], kind, (v) => { kind = v; kindP.set(v); syncKind(); refresh(); schedulePreview(); }, "Mark")),
        textField, warn, pictureField,
        kit.field("Layout", laySel),
        colorField,
        el("label", { class: "sx-field" }, el("span", {}, "Opacity ", opOut), opIn),
        sizeField, scaleField,
        el("label", { class: "sx-check" }, behindCb, el("span", { text: "Put it behind the page (hidden under scans)" })),
        rangeLabel, sel.msg);
      getOpts = () => {
        const base = { opacity: Number(opIn.value) / 100, layout: laySel.value, behind: behindCb.checked, pages: sel.all ? undefined : sel.rangeIn.value.trim() };
        if (kind === "picture") {
          if (!mark) throw Object.assign(new Error("Choose a picture for the watermark first."), { code: "BAD_INPUT" });
          return { ...base, image: mark, imageScale: Number(scIn.value) / 100, markSeq };
        }
        if (!textIn.value.trim()) throw Object.assign(new Error("Type the watermark text first."), { code: "BAD_INPUT" });
        return { ...base, watermark: textIn.value, color: hexRgb(colIn.value), fontSize: Number(szIn.value) || undefined };
      };
    } else {
      const fmtP = P("format", "Page {n} of {total}"), customP = P("custom", "Page {n} of {total}"), sizeP = P("size", "10"), startP = P("start", 1), posP = P("pos", "center"), edgeP = P("edge", "bottom");
      const fmtSel = el("select", { "aria-label": "Number format" },
        el("option", { value: "Page {n} of {total}", text: "Page 1 of 9" }), el("option", { value: "{n}", text: "1" }),
        el("option", { value: "{n} / {total}", text: "1 / 9" }), el("option", { value: "- {n} -", text: "- 1 -" }), el("option", { value: "custom", text: "Custom…" }));
      const customIn = el("input", { type: "text", maxlength: "120", autocomplete: "off", "aria-label": "Custom format: {n} is the page number, {total} the count" });
      const customWrap = el("label", { class: "sx-field" }, el("span", { text: "Custom format ({n}, {total})" }), customIn);
      const sizeSel = el("select", { "aria-label": "Font size" }, ...[8, 9, 10, 11, 12, 14, 16].map((s) => el("option", { value: String(s), text: `${s} pt` })));
      const startIn = el("input", { type: "number", class: "sx-w-num", min: "0", max: "99999", step: "1", "aria-label": "Start numbering at" });
      let pos = posP.get(), edge = edgeP.get();
      bind(fmtP, fmtSel, () => fmtSel.value, (v) => { fmtSel.value = v; }, "change");
      bind(customP, customIn, () => customIn.value, (v) => { customIn.value = v; });
      bind(sizeP, sizeSel, () => sizeSel.value, (v) => { sizeSel.value = String(v); }, "change");
      bind(startP, startIn, () => Number(startIn.value) || 0, (v) => { startIn.value = String(v); });
      const outsideHint = el("p", { class: "pt-hint", hidden: true, text: "Outside: right on odd pages, left on even pages, for printing double-sided." });
      const syncOutside = () => { outsideHint.hidden = pos !== "outside"; };
      syncOutside();
      const syncCustom = () => { customWrap.hidden = fmtSel.value !== "custom"; };
      fmtSel.addEventListener("change", syncCustom);
      syncCustom();
      controls.push(kit.field("Format", fmtSel), customWrap,
        el("div", { class: "sx-row" }, kit.field("Size", sizeSel), kit.field("Start at", startIn)),
        kit.field("Position", kit.segmented([["left", "Left"], ["center", "Center"], ["right", "Right"], ["outside", "Outside"]], pos, (v) => { pos = v; posP.set(v); syncOutside(); refresh(); schedulePreview(); }, "Position")),
        outsideHint,
        kit.field("Edge", kit.segmented([["bottom", "Footer"], ["top", "Header"]], edge, (v) => { edge = v; edgeP.set(v); schedulePreview(); }, "Edge")),
        rangeLabel, sel.msg);
      getOpts = () => {
        const o = {
          pageNumbers: true, numberFormat: fmtSel.value === "custom" ? customIn.value : fmtSel.value, numberPosition: pos, numberVertical: edge,
          numberFontSize: Number(sizeSel.value), startAt: Math.max(0, Math.floor(Number(startIn.value) || 0)), pages: sel.all ? undefined : sel.rangeIn.value.trim(),
        };
        if (pos === "outside" && needsEngine(o)) throw Object.assign(new Error("Outside (mirrored) numbers work with Latin letters only. Choose Left, Center or Right for this format."), { code: "BAD_INPUT" });
        return o;
      };
    }

    /* live preview: stamp the whole file in memory, draw one page with the engine */
    let timer = 0, token = 0, pvUrl = null;
    const pvText = (t) => { pv.textContent = ""; pv.classList.remove("is-stale"); pv.append(el("p", { text: t })); pvUrl = null; };
    function schedulePreview() {
      clearTimeout(timer);
      if (!entry || !entry.info.ok) return;
      pv.classList.add("is-stale");
      timer = setTimeout(renderPreview, 320);
    }
    ctx.onCleanup(() => clearTimeout(timer));
    async function renderPreview() {
      if (!entry || !entry.info.ok || kit.isDisposed()) return;
      const my = ++token;
      if (sel.error) { pv.classList.remove("is-stale"); return; }
      if (entry.size > 40 * 1048576) { pvText("This file is large, so there is no live preview. The result is the same."); return; }
      let opts;
      try { opts = getOpts(); } catch (e) { pvText(e.message); return; }
      const page = sel.list.length ? sel.list[0] : 1;
      try {
        const stamped = (await stampAny(entry.bytes, opts)).bytes;
        if (my !== token) return;
        const run = await kit.engineRun(["pdf.render"], { format: "png", pipeline: { steps: [{ tool: "pdf.render", opts: { dpi: 72, pages: String(page) } }] } }, [{ name: "in.pdf", bytes: stamped }]);
        const outs = await kit.engineOutputs(run);
        if (my !== token || kit.isDisposed()) return;
        const old = pvUrl;
        pvUrl = kit.newUrl(new Blob([outs[0].data], { type: "image/png" }));
        pv.textContent = "";
        pv.classList.remove("is-stale");
        pv.append(el("img", { src: pvUrl, alt: `Preview of page ${page} with the ${isWm ? "watermark" : "page number"}` }));
        if (old) kit.dropUrl(old);
      } catch (e) {
        if (my === token) pvText(`No preview (${kit.describeError(e).message}). The result is not affected.`);
      }
    }

    function refresh() {
      let valid = true;
      try { getOpts(); } catch { valid = false; }
      const ready = Boolean(entry && entry.info.ok) && !sel.error && valid;
      act.setDisabled(!ready);
    }
    const act = ctx.action({
      label: isWm ? "Add watermark" : "Add page numbers",
      run: kit.guard(async () => {
        ctx.status("busy", isWm ? "Stamping…" : "Numbering…");
        await tick();
        const opts = getOpts();
        const { bytes: out, warnings } = await stampAny(entry.bytes, opts);
        const count = sel.all ? entry.info.pages : sel.list.length;
        const missing = warnings.length ? ` · ${warnings[0]}` : "";
        const box = ctx.results([{ name: `${kit.baseName(entry.name)}-${isWm ? "watermarked" : "numbered"}.pdf`, bytes: out, before: entry.size, note: `${isWm ? "Watermark" : "Page numbers"} on ${sel.all ? "all" : ""} ${kit.plural(count, "page")}${missing}`.replace("  ", " ") }], { title: isWm ? "Watermark added" : "Page numbers added" });
        kit.pictureResults(box, [{ name: "x.pdf", bytes: out }]);
      }),
    });
    kit.singleInput({
      title: "PDF",
      samplePages: 4,
      extra: [pv, note],
      onLoad: (e) => { entry = e; sel.reset(e.info.pages); refresh(); schedulePreview(); },
      onClear: () => { entry = null; sel.reset(0); token++; clearTimeout(timer); pvText("A preview of the first stamped page appears here."); refresh(); },
    });
    ctx.options(isWm ? "Watermark" : "Page numbers", ...controls);
    ctx.output("Result");
    refresh();
  };

  /* ---------------------------------------------------------------- EXTRACT TEXT */
  TOOLS.text = function text(kit, ctx) {
    const { el } = kit;
    let entry = null, result = null, token = 0;
    const markersP = ctx.prefs("markers", false);
    const markers = el("input", { type: "checkbox", checked: Boolean(markersP.get()) });
    const out = el("textarea", { class: "sx-in pt-textarea", readonly: true, rows: "14", "aria-label": "Extracted text", placeholder: "The text appears here." });
    const stats = el("p", { class: "pt-stats", role: "status" });
    const ocrHost = el("div", {});
    const copyBtn = el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Copy text", onClick: () => ctx.copy(out.value, "text") });
    const dlBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download .txt", onClick: () => ctx.download(new Blob([out.value], { type: "text/plain;charset=utf-8" }), `${kit.baseName(entry.name)}.txt`, "text/plain") });
    const sel = selectionState(kit, ctx, { emptyMeansAll: true, onChange: () => render() });
    const body = ctx.output("Extracted text").querySelector(".sx-sec__b");
    let mounted = false;
    function render() {
      if (!result) return;
      const nums = sel.all || !sel.list.length ? result.pages.map((_, i) => i + 1) : sel.list.filter((n) => n <= result.pages.length);
      const parts = nums.map((n) => result.pages[n - 1]);
      out.value = markers.checked ? nums.map((n, i) => `--- Page ${n} ---\n${parts[i]}`).join("\n\n") : parts.join("\n\n");
      const words = (parts.join(" ").match(/\S+/g) || []).length;
      stats.textContent = `${kit.plural(nums.length, "page")} · ${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${out.value.length.toLocaleString()} characters`;
      ocrHost.textContent = "";
      if (words === 0) {
        stats.textContent += ". No text layer found: this PDF may be a scan.";
        const sh = root.OXI_SHELL;
        if (sh && sh.byId && sh.byId.get && sh.byId.get("ocr-pdf")) ocrHost.append(el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Try Scan to searchable PDF (OCR)", onClick: () => ctx.openTool("ocr-pdf", [new File([entry.bytes], entry.name, { type: "application/pdf" })]) }));
      }
      copyBtn.disabled = dlBtn.disabled = !out.value;
    }
    markers.addEventListener("change", () => { markersP.set(markers.checked); render(); });
    async function extract(e) {
      const my = ++token;
      entry = e; result = null; out.value = ""; stats.textContent = "";
      sel.reset(e.info.pages);
      if (!mounted) { body.append(out, stats, el("div", { class: "pt-tools" }, copyBtn, dlBtn), ocrHost); mounted = true; }
      copyBtn.disabled = dlBtn.disabled = true;
      ctx.status("busy", "Reading the text…");
      await tick();
      try {
        const r = await extractPdfText(e.bytes);
        if (kit.isDisposed() || my !== token) return;
        result = r;
        ctx.status(null);
        render();
        ctx.sound && ctx.sound("success");
      } catch (err) { if (my === token) kit.fail(err); }
    }
    kit.singleInput({
      title: "PDF to read",
      samplePages: 3,
      onLoad: extract,
      onClear: () => { token++; entry = null; result = null; out.value = ""; stats.textContent = ""; ocrHost.textContent = ""; copyBtn.disabled = dlBtn.disabled = true; },
    });
    ctx.options("Text", el("label", { class: "sx-check" }, markers, "Mark page breaks"), el("div", { style: { marginTop: "12px" } }, kit.field("Pages", sel.rangeIn), sel.msg));
  };

  /* ---------------------------------------------------------------- PDF → IMAGES INSIDE IT */
  TOOLS.images = function images(kit, ctx) {
    const { el } = kit;
    let entry = null, stop = false;
    const smallP = ctx.prefs("skipSmall", true);
    const small = el("input", { type: "checkbox", checked: Boolean(smallP.get()), "data-opt": "skip-small" });
    small.addEventListener("change", () => smallP.set(small.checked));
    const sel = selectionState(kit, ctx, { emptyMeansAll: true, onChange: () => refresh() });
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Cancel", hidden: true, onClick: () => { stop = true; } });
    const act = ctx.action({
      label: "Extract images",
      run: kit.guard(async () => {
        stop = false; cancelBtn.hidden = false;
        try {
          ctx.status("busy", "Looking for images…");
          await tick();
          const my = entry;
          const r = await extractPdfImages(my.bytes, {
            pages: sel.all || !sel.list.length ? null : sel.list,
            minSide: small.checked ? 32 : 1,
            cancelled: () => stop || kit.isDisposed(),
            progress: (n, of) => ctx.status("busy", `Reading image ${n} of ${of}…`),
          });
          const base = kit.baseName(my.name);
          const files = [];
          for (const im of r.images) {
            if (stop || kit.isDisposed()) throw Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" });
            let ext = im.kind === "jp2" ? "jp2" : "jpg", bytes = im.bytes;
            if (im.kind === "rgba") {
              const cv = document.createElement("canvas");
              cv.width = im.w; cv.height = im.h;
              cv.getContext("2d").putImageData(new ImageData(im.rgba, im.w, im.h), 0, 0);
              const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
              cv.width = cv.height = 0; im.rgba = null;
              if (!blob) { r.skipped++; continue; }
              bytes = new Uint8Array(await blob.arrayBuffer()); ext = "png";
            }
            files.push({ name: `${base}-p${im.page}-${String(files.length + 1).padStart(3, "0")}.${ext}`, bytes, note: `page ${im.page} · ${im.w} × ${im.h} px` });
          }
          const left = r.skipped ? `${kit.plural(r.skipped, "image")} could not be read (unusual format).` : "";
          if (!files.length) {
            ctx.status("err", r.skipped ? `No image could be extracted. ${left}` : `No images${small.checked ? " of 32 px or more" : ""} in ${sel.all || !sel.list.length ? "this PDF" : "these pages"}. Drawings and text are not images: use PDF to SVG or convert the pages to PNG.`);
            return;
          }
          ctx.results(files, { title: `${kit.plural(files.length, "image")} found`, zipName: `${base}-images.zip` });
          if (left) ctx.status("warn", left);
        } finally { cancelBtn.hidden = true; }
      }),
    });
    function refresh() { act.setDisabled(!(entry && entry.info.ok) || Boolean(sel.error)); }
    kit.singleInput({
      title: "PDF with images",
      samplePages: async () => {
        const pics = [["#4f46e5", "#22d3ee"], ["#ea580c", "#facc15"]].map(([a, b], i) => {
          const cv = document.createElement("canvas");
          cv.width = 960; cv.height = 640;
          const g = cv.getContext("2d"), gr = g.createLinearGradient(0, 0, 960, 640);
          gr.addColorStop(0, a); gr.addColorStop(1, b);
          g.fillStyle = gr; g.fillRect(0, 0, 960, 640);
          g.fillStyle = "#ffffff"; g.font = "700 64px system-ui, sans-serif"; g.fillText(`Sample picture ${i + 1}`, 60, 340);
          return cv;
        });
        const images = [];
        for (const cv of pics) { const bl = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.9)); images.push({ jpegBytes: new Uint8Array(await bl.arrayBuffer()), w: cv.width, h: cv.height, components: 3 }); }
        return buildPdfFromJpegs(images, { pageSize: "a4", margin: 36 });
      },
      onLoad: (e) => { entry = e; sel.reset(e.info.pages); refresh(); },
      onClear: () => { entry = null; stop = true; sel.reset(0); refresh(); },
    });
    ctx.options("Images", el("label", { class: "sx-check" }, small, "Skip tiny images (under 32 px)"),
      el("div", { style: { marginTop: "12px" } }, kit.field("Pages", sel.rangeIn), sel.msg),
      el("p", { class: "pt-hint", text: "JPEG photos come out unchanged. Other images are saved as PNG." }), cancelBtn);
    ctx.output("Result");
    refresh();
  };

  /* ---------------------------------------------------------------- IMAGES → PDF */
  TOOLS["from-images"] = function fromImages(kit, ctx) {
    const { el } = kit;
    const list = [];
    const P = (k, d) => ctx.prefs(k, d);
    const sizeP = P("page", "a4"), fitP = P("fit", "contain"), orientP = P("orientation", "auto"), marginP = P("margin", "18"), qualP = P("quality", 90), losslessP = P("lossless", true), eachP = P("each", false);
    let each = Boolean(eachP.get());
    const losslessCb = el("input", { type: "checkbox", checked: Boolean(losslessP.get()), "data-opt": "lossless" });
    losslessCb.addEventListener("change", () => losslessP.set(losslessCb.checked));
    let pageSize = ["a4", "letter", "fit"].includes(sizeP.get()) ? sizeP.get() : "a4";
    let orient = ["auto", "portrait", "landscape"].includes(orientP.get()) ? orientP.get() : "auto";
    let fit = fitP.get() === "cover" ? "cover" : "contain";
    // Fit only means something on a paper size; "Fit image" pages are the picture itself.
    const fitWrap = el("div", { style: { marginTop: "12px" }, hidden: pageSize === "fit" }, kit.field("Image on the page", kit.segmented([["contain", "Whole image"], ["cover", "Fill page (crops)"]], fit, (v) => { fit = v; fitP.set(v); }, "Image on the page")));
    const ul = el("ul", { class: "pt-list", "aria-label": "Images, one per page, in order" });
    const live = el("div", { class: "pt-live", role: "status", "aria-live": "polite" });
    const hint = el("p", { class: "pt-hint", role: "status" });
    const tools = el("div", { class: "pt-tools", hidden: true });
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Cancel", hidden: true });
    let cancelled = false;
    cancelBtn.addEventListener("click", () => { cancelled = true; });
    const marginSel = el("select", { "aria-label": "Margin" },
      el("option", { value: "0", text: "None" }), el("option", { value: "18", text: "Small (¼ in)" }), el("option", { value: "36", text: "Normal (½ in)" }), el("option", { value: "72", text: "Wide (1 in)" }));
    marginSel.value = String(marginP.get());
    if (!marginSel.value) marginSel.value = "18";
    marginSel.addEventListener("change", () => marginP.set(marginSel.value));
    const qIn = el("input", { type: "range", min: "50", max: "100", value: String(qualP.get()), "aria-label": "JPEG quality" });
    const qOut = el("output", { text: `${qIn.value}%` });
    qIn.addEventListener("input", () => { qOut.textContent = `${qIn.value}%`; qualP.set(Number(qIn.value)); });
    const nameIn = el("input", { type: "text", maxlength: "120", placeholder: "Automatic", autocomplete: "off", spellcheck: "false", "aria-label": "Output file name" });
    const nameWrap = el("div", { style: { marginTop: "12px" } }, kit.field("File name", nameIn));

    const isImage = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name || "");
    function row(f, i) {
      const img = el("img", { src: f.url, alt: "", draggable: "false", style: { objectFit: "cover", transform: `rotate(${f.rot}deg)`, transition: "transform var(--dur-base) var(--ease-emphasized)" } });
      f.imgEl = img;
      return el("li", { class: "pt-row pt-row--img", dataset: { id: f.id } },
        el("button", { type: "button", class: "pt-grip", "aria-label": `Reorder ${f.file.name}. Drag, or use the arrow keys.`, title: "Drag to reorder" }, svgIcon("grip", 18)),
        el("span", { class: "pt-thumb" }, img),
        el("span", { class: "pt-main" }, el("span", { class: "pt-name", title: f.file.name, text: `${i + 1}. ${f.file.name}` }), el("span", { class: "pt-meta", text: `${ctx.fmtBytes(f.file.size)}${f.rot ? ` · turned ${f.rot}°` : ""}` })),
        el("span", { class: "pt-acts" },
          el("button", { type: "button", class: "pt-rm", "aria-label": `Turn ${f.file.name} 90° right`, title: "Turn 90° right", onClick: () => { f.rot = (f.rot + 90) % 360; draw(); } }, svgIcon("rot", 16)),
          el("button", { type: "button", class: "pt-rm", "aria-label": `Remove ${f.file.name}`, title: "Remove", onClick: () => { kit.dropUrl(f.url); list.splice(list.indexOf(f), 1); draw(); } }, svgIcon("x", 16))));
    }
    function draw() {
      ul.textContent = "";
      list.forEach((f, i) => ul.append(row(f, i)));
      refresh();
    }
    kit.sortable(ul, (from, to) => { const [m] = list.splice(from, 1); list.splice(to, 0, m); draw(); }, live);
    function refresh() {
      tools.hidden = list.length < 2;
      act.setDisabled(!list.length);
      act.setLabel(!list.length ? "Create PDF" : each && list.length > 1 ? `Create ${list.length} PDFs` : `Create ${list.length}-page PDF`);
      nameWrap.hidden = each && list.length > 1;
      hint.textContent = !list.length ? "Add one or more images. Each becomes a page, in this order."
        : list.length === 1 ? "One image makes a one-page PDF. Add more for more pages."
          : `${list.length} pages. Drag to reorder.`;
    }
    tools.append(
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Sort by name", onClick: () => { list.sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: "base" })); draw(); } }),
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reverse", onClick: () => { list.reverse(); draw(); } }),
      el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove all", onClick: () => { for (const f of list) kit.dropUrl(f.url); list.length = 0; draw(); } }));
    function add(files) {
      ctx.status(null);
      for (const f of files) {
        if (!isImage(f)) { ctx.toast(`${f.name} is not an image`, "warn"); continue; }
        list.push({ id: `i${list.length}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, file: f, url: kit.newUrl(f), rot: 0 });
      }
      draw();
    }
    const act = ctx.action({
      label: "Create PDF",
      run: kit.guard(async () => {
        cancelled = false;
        cancelBtn.hidden = false;
        try {
          const imgs = [];
          for (let i = 0; i < list.length; i++) {
            if (cancelled || kit.isDisposed()) throw Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" });
            ctx.status("busy", `Reading image ${i + 1} of ${list.length}…`, { progress: i / list.length });
            act.setProgress(i / list.length);
            imgs.push(await imageForPdf(list[i].file, { quality: Number(qIn.value) / 100, lossless: losslessCb.checked, rot: list[i].rot }));
          }
          ctx.status("busy", "Building the PDF…");
          await tick();
          const layout = { pageSize, orientation: orient, margin: Number(marginSel.value), fit };
          if (each && list.length > 1) {
            const used = new Set();
            const files = imgs.map((im, i) => {
              let name = `${kit.baseName(list[i].file.name)}.pdf`;
              for (let k = 2; used.has(name.toLowerCase()); k++) name = `${kit.baseName(list[i].file.name)}-${k}.pdf`;
              used.add(name.toLowerCase());
              return { name, bytes: buildPdfFromJpegs([im], layout), before: list[i].file.size, note: "1 page" };
            });
            ctx.results(files, { title: `Made ${files.length} PDFs, one per image` });
            return;
          }
          const out = buildPdfFromJpegs(imgs, layout);
          const typed = nameIn.value.trim();
          const name = typed ? kit.cleanFileName(typed, "pdf") : list.length === 1 ? `${kit.baseName(list[0].file.name)}.pdf` : "images.pdf";
          const before = list.reduce((s, f) => s + f.file.size, 0);
          const box = ctx.results([{ name, bytes: out, before, note: kit.plural(imgs.length, "page") }], { title: `Made a ${imgs.length}-page PDF` });
          kit.pictureResults(box, [{ name, bytes: out }]);
        } finally { cancelBtn.hidden = true; }
      }),
    });
    ctx.input("Images (one per page, in order)",
      ctx.fileDrop({ accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif", multiple: true, label: "Drop images here or click to add", hint: "JPEGs are embedded as they are, without recompression.", onFiles: add }),
      ul, el("div", { class: "pt-tools" }, tools, cancelBtn), hint, live);
    ctx.options("Page",
      kit.field("Page size", kit.segmented([["a4", "A4"], ["letter", "Letter"], ["fit", "Fit image"]], pageSize, (v) => { pageSize = v; sizeP.set(v); fitWrap.hidden = v === "fit"; }, "Page size")),
      fitWrap,
      el("div", { style: { marginTop: "12px" } }, kit.field("Orientation", kit.segmented([["auto", "Auto"], ["portrait", "Portrait"], ["landscape", "Landscape"]], orient, (v) => { orient = v; orientP.set(v); }, "Orientation"))),
      el("div", { style: { marginTop: "12px" } }, kit.field("Margin", marginSel)),
      el("div", { style: { marginTop: "12px" } }, kit.field("Save as", kit.segmented([[false, "One PDF"], [true, "A PDF per image"]], each, (v) => { each = v; eachP.set(v); refresh(); }, "Save as"))),
      el("label", { class: "sx-check", style: { marginTop: "8px" } }, losslessCb, el("span", { text: "Keep PNG, GIF and BMP pixel-exact (best for screenshots and text; larger file)" })),
      el("label", { class: "sx-field", style: { marginTop: "12px" } }, el("span", {}, "JPEG quality for photos that are re-encoded ", qOut), qIn),
      nameWrap);
    ctx.output("Result");
    if (ctx.files && ctx.files.length) add(ctx.files);
    refresh();
  };

  /* ---------------------------------------------------------------- TEXT → PDF */
  TOOLS["from-text"] = function fromText(kit, ctx) {
    const { el } = kit;
    const P = (k, d) => ctx.prefs(k, d);
    const fmtP = P("format", "plain"), sizeP = P("page", "a4"), fsP = P("fontSize", "11");
    let format = fmtP.get() === "markdown" && root.OXI_CONVERT ? "markdown" : "plain";
    let size = sizeP.get() === "letter" ? "letter" : "a4";
    const ta = el("textarea", { class: "sx-in pt-textarea", rows: "12", "aria-label": "Text to convert", placeholder: "Type or paste text, or drop a .txt or .md file below.", spellcheck: "false" });
    ta.value = "Meeting notes\n\n- Everything here becomes a PDF.\n- Long lines wrap automatically.\n";
    const titleIn = el("input", { type: "text", maxlength: "120", placeholder: "Document title (also the file name)", autocomplete: "off", "aria-label": "Document title" });
    const fsSel = el("select", { "aria-label": "Font size" }, ...[9, 10, 11, 12, 14].map((s) => el("option", { value: String(s), text: `${s} pt` })));
    fsSel.value = String(fsP.get()) || "11";
    if (!fsSel.value) fsSel.value = "11";
    fsSel.addEventListener("change", () => fsP.set(fsSel.value));
    const note = el("p", { class: "pt-stats", role: "status" });
    const noteAct = el("div", {});
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Cancel", hidden: true });
    let fileBase = "document", running = null;
    cancelBtn.addEventListener("click", () => { if (running && running.cancel) running.cancel(); });
    const plainOnly = el("div", {});
    let fmtSeg;
    function updNote() {
      const r = encodeWinAnsi(ta.value.replace(/[\r\n\f\t]/g, "")).replaced;
      const n = ta.value.length;
      noteAct.textContent = "";
      note.textContent = `${n.toLocaleString()} characters`;
      if (format === "plain" && r) {
        note.textContent += ` · ${kit.plural(r, "character")} outside Latin-1 will print as “?” (the standard font has no others).`;
        if (root.OXI_CONVERT) noteAct.append(el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Use Markdown mode (full engine, any language)", onClick: () => fmtSeg.querySelectorAll("button")[1].click() }));
      }
      act.setDisabled(!n);
    }
    ta.addEventListener("input", updNote);
    async function loadText(file) {
      try {
        if (file.size > 20 * 1024 * 1024) throw ERR.limit("Text files over 20 MB are not supported here.");
        ta.value = await file.text();
        fileBase = kit.baseName(file.name);
        if (!titleIn.value) titleIn.value = "";
        if (/\.(md|markdown)$/i.test(file.name) && root.OXI_CONVERT && format !== "markdown") fmtSeg.querySelectorAll("button")[1].click();
        updNote();
      } catch (e) { kit.fail(e); }
    }
    fmtSeg = kit.segmented([["plain", "Plain text"], ["markdown", "Markdown"]], format, (v) => {
      if (v === "markdown" && !root.OXI_CONVERT) { ctx.toast("Markdown needs the full engine, which is not loaded on this page.", "warn"); return; }
      format = v; fmtP.set(v);
      plainOnly.hidden = v !== "plain";
      mdNote.hidden = mdForm.hidden = v !== "markdown";
      updNote();
    }, "Format");
    const mdNote = el("p", { class: "pt-hint", text: "Markdown becomes headings, lists, tables and code. The first use downloads the engine.", hidden: format !== "markdown" });
    // Paper, margins and the rest: the converter's own controls, so both offer the same choices.
    const mdP = P("markdownOptions", {}), mdOpts = Object.assign({}, mdP.get());
    const mdForm = el("div", { style: { marginTop: "12px" }, hidden: format !== "markdown" });
    if (root.OXI_CONVERT && root.OXI_CONVERT.optionForm) {
      mdForm.append(root.OXI_CONVERT.optionForm(root.OXI_CONVERT.optionKeys("pdf", ["markdown"]), mdOpts, () => mdP.set(mdOpts)));
    }
    plainOnly.append(
      el("div", { style: { marginTop: "12px" } }, kit.field("Page size", kit.segmented([["a4", "A4"], ["letter", "Letter"]], size, (v) => { size = v; sizeP.set(v); }, "Page size"))),
      el("div", { style: { marginTop: "12px" } }, kit.field("Font size", fsSel)));
    plainOnly.hidden = format !== "plain";

    const act = ctx.action({
      label: "Create PDF",
      run: kit.guard(async () => {
        const title = titleIn.value.trim();
        const name = `${title ? kit.baseName(title) : fileBase}.pdf`;
        if (format === "plain") {
          ctx.status("busy", "Creating the PDF…");
          await tick();
          const out = textToPdf(ta.value, { title: title || undefined, pageSize: size, fontSize: Number(fsSel.value) });
          const info = await inspectPdf(out);
          const box = ctx.results([{ name, bytes: out, note: kit.plural(info.pages, "page") }], { title: `Made a ${info.pages}-page PDF` });
          kit.pictureResults(box, [{ name, bytes: out }]);
          return;
        }
        const conv = root.OXI_CONVERT;
        if (!conv) throw Object.assign(new Error("The full engine is not available on this page."), { code: "E-BROWSER" });
        cancelBtn.hidden = false;
        try {
          ctx.status("busy", "Starting the engine…");
          const file = new File([ta.value], `${fileBase === "document" && title ? kit.baseName(title) : fileBase}.md`, { type: "text/markdown" });
          running = conv.convert(file, "pdf", mdOpts, (p) => {
            ctx.status("busy", p.text || "Working…", typeof p.total === "number" && p.total > 0 ? { progress: Math.min(1, (p.done || 0) / p.total) } : undefined);
            if (p.total > 0) act.setProgress(Math.min(1, (p.done || 0) / p.total));
          });
          const res = await running;
          const bytes = new Uint8Array(await res.blob.arrayBuffer());
          const info = await inspectPdf(bytes);
          const box = ctx.results([{ name, bytes, note: info.ok ? kit.plural(info.pages, "page") : null }], { title: `Made a ${info.ok ? `${info.pages}-page ` : ""}PDF` });
          kit.pictureResults(box, [{ name, bytes }]);
        } finally { running = null; cancelBtn.hidden = true; }
      }),
    });
    ctx.input("Text",
      ta, note, noteAct,
      el("div", { class: "pt-tools" }, cancelBtn),
      el("div", { style: { marginTop: "12px" } },
        ctx.fileDrop({ accept: ".txt,.md,.markdown,.csv,.log,text/plain,text/markdown", label: "Or drop a .txt or .md file", onFiles: (fs) => loadText(fs[0]) })));
    ctx.options("Document", kit.field("Format", fmtSeg), mdNote, mdForm, el("div", { style: { marginTop: "12px" } }, kit.field("Title", titleIn)), plainOnly);
    ctx.output("Result");
    if (ctx.file) loadText(ctx.file);
    updNote();
  };

  E.pdf = function runPdf(mount, ctx) {
    injectCss();
    const mode = (ctx.tool.kind || "").split(":")[1] || "merge";
    const kit = makeKit(ctx);
    const fn = mode === "watermark" ? (k, c) => TOOLS.stamp(k, c, true) : mode === "numbers" ? (k, c) => TOOLS.stamp(k, c, false) : TOOLS[mode];
    if (!fn) { mount.append(ctx.el("div", { class: "sx-msg sx-msg--warn", text: `Unknown PDF tool “${mode}”.` })); return; }
    fn(kit, ctx);
  };

  /* ================================================================ PDF editor library (used by site/editors/pdf.js)
   * Builds one PDF from pages of several PDFs, blank pages and images, in any order, with extra rotation and
   * annotations burned in as vector text, paths and embedded images. Reuses the reader, copier and writer above. */
  const HELV_B = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
  const TEXT_ASCENT = 0.86, TEXT_LEADING = 1.2;

  function edTextWidth(str, size, bold, mono) {
    const { bytes } = encodeWinAnsi(str);
    if (mono) return bytes.length * 0.6 * size;
    const T = bold ? HELV_B : HELV;
    let w = 0;
    for (const b of bytes) w += b >= 32 && b <= 126 ? T[b - 32] : b >= 0xa0 ? 556 : 500;
    return (w * size) / 1000;
  }
  /** The text as the PDF will hold it: characters outside WinAnsi become "?". */
  function edToWin(text) {
    const s = String(text == null ? "" : text);
    let out = "";
    for (const ch of s) out += encodeWinAnsi(ch).replaced ? "?" : ch === "\t" ? "    " : ch;
    return out;
  }
  function edWrap(text, maxW, size, bold, mono) {
    maxW = Math.max(maxW, size * 0.6);
    const meas = (s) => edTextWidth(s, size, bold, mono);
    const out = [];
    const hardBreak = (line) => {
      while (line.length > 1 && meas(line) > maxW) {
        let lo = 1, hi = line.length, fit = 1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (meas(line.slice(0, mid)) <= maxW) { fit = mid; lo = mid + 1; } else hi = mid - 1; }
        out.push(line.slice(0, fit));
        line = line.slice(fit);
      }
      return line;
    };
    for (const para of String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n")) {
      if (!para.length) { out.push(""); continue; }
      let line = "";
      for (const tok of para.split(/( +)/)) {
        if (tok === "") continue;
        if (line === "" || meas((line + tok).replace(/ +$/, "")) <= maxW) { line += tok; continue; }
        out.push(line.replace(/ +$/, ""));
        line = hardBreak(/^ +$/.test(tok) ? "" : tok);
      }
      line = hardBreak(line);
      out.push(line.replace(/ +$/, ""));
    }
    return out;
  }
  function edTextLayout(a) {
    const size = Math.max(1, Number(a.size) || 12);
    const lines = edWrap(edToWin(a.text), Number(a.w) || 100, size, Boolean(a.bold), a.font === "mono");
    const lh = size * TEXT_LEADING;
    return { lines, lh, size, h: Math.max(1, lines.length) * lh, ascent: size * TEXT_ASCENT };
  }
  const edHex = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    const n = m ? parseInt(m[1], 16) : 0;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  /** Smooth a hand-drawn polyline into [op, ...numbers] segments (M, L, C); the same list feeds SVG and PDF. */
  function edSmooth(pts) {
    if (!pts.length) return [];
    const p = pts;
    if (p.length === 1) return [["M", p[0][0], p[0][1]], ["L", p[0][0] + 0.01, p[0][1]]];
    if (p.length === 2) return [["M", p[0][0], p[0][1]], ["L", p[1][0], p[1][1]]];
    const seg = [["M", p[0][0], p[0][1]]];
    let cur = p[0];
    for (let i = 1; i < p.length - 1; i++) {
      const end = [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];
      const c = p[i];
      seg.push(["C", cur[0] + (2 / 3) * (c[0] - cur[0]), cur[1] + (2 / 3) * (c[1] - cur[1]), end[0] + (2 / 3) * (c[0] - end[0]), end[1] + (2 / 3) * (c[1] - end[1]), end[0], end[1]]);
      cur = end;
    }
    seg.push(["L", p[p.length - 1][0], p[p.length - 1][1]]);
    return seg;
  }
  /** Arrowhead triangle points for a line from a to b. */
  function edArrowHead(a, b, width) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const L = Math.min(len * 0.9, Math.max(8, width * 4.5));
    const half = 0.46; // ~26 degrees
    const rot = (ang) => [b[0] - L * (ux * Math.cos(ang) - uy * Math.sin(ang)), b[1] - L * (ux * Math.sin(ang) + uy * Math.cos(ang))];
    return { tip: b, left: rot(half), right: rot(-half), base: [b[0] - ux * L * 0.8, b[1] - uy * L * 0.8] };
  }

  const FONT_BASE = { sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"], mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"] };

  /* Operators for one annotation, in the page's visual space (y down, origin top-left, points).
   * `R` hands out resource names: font(a), multiply(), image(id). */
  function edAnnotOps(a, H, R) {
    const f = fmtNum;
    const colour = (hex, stroke) => `${edHex(hex).map(f).join(" ")} ${stroke ? "RG" : "rg"}`;
    const boxCm = () => {
      const t = (-(a.rot || 0) * Math.PI) / 180;
      const c = Math.cos(t), s = Math.sin(t);
      return `${f(c)} ${f(s)} ${f(-s)} ${f(c)} ${f(a.cx)} ${f(H - a.cy)} cm`;
    };
    const Y = (y) => H - y;
    const hw = (a.w || 0) / 2, hh = (a.h || 0) / 2;
    switch (a.type) {
      case "text": {
        const lay = edTextLayout(a);
        if (!lay.lines.some((l) => l.length)) return "";
        const fk = R.font(a);
        const ops = ["q", boxCm(), "BT", `/${fk} ${f(lay.size)} Tf`, colour(a.color || "#000000")];
        lay.lines.forEach((line, i) => {
          if (!line.length) return;
          const e = encodeWinAnsi(line);
          const tw = edTextWidth(line, lay.size, a.bold, a.font === "mono");
          const x = a.align === "center" ? -tw / 2 : a.align === "right" ? hw - tw : -hw;
          const y = lay.h / 2 - lay.ascent - i * lay.lh;
          ops.push(`1 0 0 1 ${f(x)} ${f(y)} Tm`, `${pdfLiteral(e.bytes)} Tj`);
        });
        ops.push("ET", "Q");
        return ops.join("\n");
      }
      case "highlight":
        return ["q", `/${R.multiply()} gs`, boxCm(), colour(a.color || "#fff200"), `${f(-hw)} ${f(-hh)} ${f(a.w)} ${f(a.h)} re f`, "Q"].join("\n");
      case "whiteout":
        return ["q", boxCm(), "1 g", `${f(-hw)} ${f(-hh)} ${f(a.w)} ${f(a.h)} re f`, "Q"].join("\n");
      case "redact": // the black box itself; the editor rasterizes the page under it first (the PDF text is removed, not covered)
        return ["q", boxCm(), "0 g", `${f(-hw)} ${f(-hh)} ${f(a.w)} ${f(a.h)} re f`, "Q"].join("\n");
      case "rect": {
        const sw = Number(a.width) || 0;
        const ops = ["q", boxCm()];
        if (sw > 0) ops.push(`${f(sw)} w`, colour(a.color || "#000000", true), "0 j");
        if (a.fill) ops.push(colour(a.fill));
        ops.push(`${f(-hw)} ${f(-hh)} ${f(a.w)} ${f(a.h)} re`, a.fill && sw > 0 ? "B" : a.fill ? "f" : sw > 0 ? "S" : "n", "Q");
        return ops.join("\n");
      }
      case "ellipse": {
        const sw = Number(a.width) || 0;
        const k = 0.5522847498;
        const ops = ["q", boxCm()];
        if (sw > 0) ops.push(`${f(sw)} w`, colour(a.color || "#000000", true));
        if (a.fill) ops.push(colour(a.fill));
        ops.push(`${f(hw)} 0 m`,
          `${f(hw)} ${f(hh * k)} ${f(hw * k)} ${f(hh)} 0 ${f(hh)} c`,
          `${f(-hw * k)} ${f(hh)} ${f(-hw)} ${f(hh * k)} ${f(-hw)} 0 c`,
          `${f(-hw)} ${f(-hh * k)} ${f(-hw * k)} ${f(-hh)} 0 ${f(-hh)} c`,
          `${f(hw * k)} ${f(-hh)} ${f(hw)} ${f(-hh * k)} ${f(hw)} 0 c`, "h",
          a.fill && sw > 0 ? "B" : a.fill ? "f" : sw > 0 ? "S" : "n", "Q");
        return ops.join("\n");
      }
      case "line":
      case "arrow": {
        const [p1, p2] = a.pts;
        const sw = Math.max(0.25, Number(a.width) || 1);
        const ops = ["q", "1 J 1 j", `${f(sw)} w`, colour(a.color || "#000000", true)];
        if (a.type === "arrow") {
          const hd = edArrowHead(p1, p2, sw);
          ops.push(`${f(p1[0])} ${f(Y(p1[1]))} m ${f(hd.base[0])} ${f(Y(hd.base[1]))} l S`, colour(a.color || "#000000"),
            `${f(hd.tip[0])} ${f(Y(hd.tip[1]))} m ${f(hd.left[0])} ${f(Y(hd.left[1]))} l ${f(hd.right[0])} ${f(Y(hd.right[1]))} l h f`);
        } else ops.push(`${f(p1[0])} ${f(Y(p1[1]))} m ${f(p2[0])} ${f(Y(p2[1]))} l S`);
        ops.push("Q");
        return ops.join("\n");
      }
      case "ink": {
        if (!a.pts || !a.pts.length) return "";
        const ops = ["q", "1 J 1 j", `${f(Math.max(0.25, Number(a.width) || 2))} w`, colour(a.color || "#000000", true)];
        for (const s of edSmooth(a.pts)) {
          if (s[0] === "M") ops.push(`${f(s[1])} ${f(Y(s[2]))} m`);
          else if (s[0] === "L") ops.push(`${f(s[1])} ${f(Y(s[2]))} l`);
          else ops.push(`${f(s[1])} ${f(Y(s[2]))} ${f(s[3])} ${f(Y(s[4]))} ${f(s[5])} ${f(Y(s[6]))} c`);
        }
        ops.push("S", "Q");
        return ops.join("\n");
      }
      case "sig": {
        const ops = ["q", boxCm(), "1 J 1 j", `${f(Math.max(0.2, (a.lw || 0.012) * a.w))} w`, colour(a.color || "#111111", true)];
        for (const stroke of a.strokes || []) {
          const loc = stroke.map(([u, v]) => [(u - 0.5) * a.w, (0.5 - v) * a.h]);
          for (const s of edSmooth(loc)) {
            if (s[0] === "M") ops.push(`${f(s[1])} ${f(s[2])} m`);
            else if (s[0] === "L") ops.push(`${f(s[1])} ${f(s[2])} l`);
            else ops.push(s.slice(1).map(f).join(" ") + " c");
          }
          ops.push("S");
        }
        ops.push("Q");
        return ops.join("\n");
      }
      case "image": {
        const nm = R.image(a.img);
        if (!nm) return "";
        return ["q", boxCm(), `${f(a.w)} 0 0 ${f(a.h)} ${f(-hw)} ${f(-hh)} cm`, `/${nm} Do`, "Q"].join("\n");
      }
      default: return "";
    }
  }

  function edCancelled() { return new PdfError("CANCELLED", "The export was cancelled.", ""); }
  async function edTick(o, done, total) {
    if (o.cancelled && o.cancelled()) throw edCancelled();
    if (o.onProgress) o.onProgress(done, total);
    await new Promise((r) => setTimeout(r, 0));
  }

  const edDocCache = new WeakMap();
  async function edOpen(bytes) {
    let d = edDocCache.get(bytes);
    if (!d) { d = await openDoc(bytes); edDocCache.set(bytes, d); }
    return d;
  }

  /* spec: {
   *   sources: { id: Uint8Array },                       PDFs
   *   images:  { id: {w,h,comps,filter,data,alpha?} },   pictures ready to embed (pages and annotations)
   *   pages:   [ {kind:"pdf",src,idx,rot,annots} | {kind:"blank",w,h,rot,annots} | {kind:"image",img,w,h,rot,annots} ]
   *   opts:    { title, keepCatalog, onProgress(done,total), cancelled() }
   * } → Uint8Array */
  async function edBuild(spec) {
    try {
      const o = spec.opts || {};
      const pagesIn = spec.pages || [];
      if (!pagesIn.length) throw ERR.arg("There are no pages to export.");
      if (pagesIn.length > LIMITS.maxPages) throw ERR.limit("Too many pages.");
      const w = new PdfWriter();
      const catRef = w.alloc();
      const pagesRef = w.alloc();
      const docs = new Map();
      const docFor = async (id) => {
        let d = docs.get(id);
        if (!d) {
          const bytes = spec.sources[id];
          if (!(bytes instanceof Uint8Array)) throw ERR.arg("A source file is missing.");
          const doc = await edOpen(bytes);
          const pageMap = new Map();
          d = { doc, pages: doc.pages(), pageMap, copier: new Copier(doc, w, pageMap) };
          docs.set(id, d);
        }
        return d;
      };
      // Pass 1: one page object per output page; link targets resolve to the first copy of a page.
      const plan = [];
      for (const p of pagesIn) {
        const nr = w.alloc();
        if (p.kind === "pdf") {
          const d = await docFor(p.src);
          const page = d.pages[p.idx];
          if (!page) throw ERR.arg("A page of a source file is missing.");
          if (page.ref && !d.pageMap.has(page.ref.num)) d.pageMap.set(page.ref.num, nr);
          plan.push({ p, nr, d, page });
        } else plan.push({ p, nr });
      }
      const imgRefs = new Map();
      const imageRef = (id) => {
        if (imgRefs.has(id)) return imgRefs.get(id);
        const im = spec.images && spec.images[id];
        if (!im) { imgRefs.set(id, null); return null; }
        const dict = new PdfDict({ Type: N("XObject"), Subtype: N("Image"), Width: im.w, Height: im.h, ColorSpace: N(im.comps === 1 ? "DeviceGray" : "DeviceRGB"), BitsPerComponent: 8, Filter: N(im.filter) });
        if (im.alpha) dict.set("SMask", w.add(new PdfStream(new PdfDict({ Type: N("XObject"), Subtype: N("Image"), Width: im.w, Height: im.h, ColorSpace: N("DeviceGray"), BitsPerComponent: 8, Filter: N("FlateDecode") }), im.alpha)));
        const r = w.add(new PdfStream(dict, im.data));
        imgRefs.set(id, r);
        return r;
      };
      const fontRefs = new Map();
      const fontRef = (base) => {
        if (!fontRefs.has(base)) fontRefs.set(base, w.add(new PdfDict({ Type: N("Font"), Subtype: N("Type1"), BaseFont: N(base), Encoding: N("WinAnsiEncoding") })));
        return fontRefs.get(base);
      };
      let multiplyRef = null;
      let openRef = null;
      const kids = [];
      let maxVer = "1.4";
      for (let i = 0; i < plan.length; i++) {
        const { p, nr, d, page } = plan[i];
        const dict = new PdfDict();
        dict.set("Type", N("Page"));
        dict.set("Parent", pagesRef);
        let geo, srcContents = [], srcRes = null;
        let res = new PdfDict();
        if (p.kind === "pdf") {
          geo = pageGeometry(d.doc, page);
          for (const [k, x] of page.dict.map) {
            if (k === "Parent" || k === "Type" || k === "MediaBox" || k === "CropBox" || k === "Rotate") continue;
            dict.set(k, d.copier.value(x, 0));
          }
          srcRes = d.doc.resolve(page.dict.has("Resources") ? page.dict.get("Resources") : page.inh.Resources);
          res = srcRes instanceof PdfDict ? d.copier.value(srcRes, 0) : new PdfDict();
          if (!dict.has("Resources")) dict.set("Resources", res);
          dict.set("MediaBox", geo.media);
          if (page.dict.has("CropBox") || page.inh.CropBox !== undefined) dict.set("CropBox", geo.crop);
          const cv = dict.get("Contents");
          if (cv instanceof PdfRef) {
            const srcV = d.doc.resolve(page.dict.get("Contents"));
            if (Array.isArray(srcV)) { for (const x of srcV) { const r = d.copier.value(x, 0); if (r instanceof PdfRef) srcContents.push(r); } } else if (srcV instanceof PdfStream) srcContents.push(cv);
          } else if (Array.isArray(cv)) for (const x of cv) if (x instanceof PdfRef) srcContents.push(x);
          maxVer = maxVersion(maxVer, d.doc.version);
        } else {
          geo = { media: [0, 0, p.w, p.h], crop: [0, 0, p.w, p.h], rotate: 0 };
          dict.set("MediaBox", geo.media);
          dict.set("Resources", res);
          if (p.kind === "image") {
            const nm = "OxiBg";
            const ir = imageRef(p.img);
            if (!ir) throw ERR.arg("An image is missing.");
            res.set("XObject", new PdfDict({ [nm]: ir }));
            srcContents.push(w.add(contentStream(`q ${fmtNum(p.w)} 0 0 ${fmtNum(p.h)} 0 0 cm /${nm} Do Q\n`)));
          }
        }
        const rotate = normRotate(geo.rotate + (p.rot || 0));
        if (rotate) dict.set("Rotate", rotate);
        const annots = p.annots || [];
        if (annots.length) {
          const vm = visualMatrix({ crop: geo.crop, rotate });
          const sub = (key) => {
            let nd;
            if (d) { const cur = d.doc.resolve(srcRes instanceof PdfDict ? srcRes.get(key) : null); nd = cur instanceof PdfDict ? d.copier.value(cur, 0) : new PdfDict(); } else nd = res.get(key) instanceof PdfDict ? res.get(key) : new PdfDict();
            res.set(key, nd);
            return nd;
          };
          const fonts = sub("Font"), gss = sub("ExtGState"), xos = sub("XObject");
          const R = {
            font: (a) => {
              const fam = a.font === "mono" ? FONT_BASE.mono : FONT_BASE.sans;
              const base = fam[(a.bold ? 1 : 0) + (a.italic ? 2 : 0)];
              const key = "OxiF_" + base.replace(/-/g, "");
              if (!fonts.has(key)) fonts.set(key, fontRef(base));
              return key;
            },
            multiply: () => {
              if (!multiplyRef) multiplyRef = w.add(new PdfDict({ Type: N("ExtGState"), BM: N("Multiply"), ca: 1, CA: 1 }));
              if (!gss.has("OxiMul")) gss.set("OxiMul", multiplyRef);
              return "OxiMul";
            },
            image: (id) => {
              const r = imageRef(id);
              if (!r) return null;
              const key = "OxiI_" + String(id).replace(/[^A-Za-z0-9]/g, "");
              if (!xos.has(key)) xos.set(key, r);
              return key;
            },
          };
          const ops = ["Q", "q", `${vm.m.map(fmtNum).join(" ")} cm`];
          for (const a of annots) { const s = edAnnotOps(a, vm.H, R); if (s) ops.push(s); }
          ops.push("Q");
          if (!openRef) openRef = w.add(contentStream("q\n"));
          dict.set("Resources", res);
          dict.set("Contents", [openRef, ...srcContents, w.add(contentStream(ops.join("\n") + "\n"))]);
          if (annots.some((a) => a.type === "highlight" || a.type === "image")) maxVer = maxVersion(maxVer, "1.4");
        } else if (p.kind === "image") dict.set("Contents", srcContents[0]);
        w.set(nr, dict);
        kids.push(nr);
        if (i % 8 === 7) await edTick(o, i + 1, plan.length);
      }
      for (const d of docs.values()) d.copier.drain();
      const cat = new PdfDict({ Type: N("Catalog"), Pages: pagesRef });
      if (o.keepCatalog && docs.size === 1 && !plan.some((x) => x.p.kind !== "pdf")) {
        const [only] = docs.values();
        for (const [k, x] of only.doc.catalog().map) {
          if (k === "Pages" || k === "Type") continue;
          cat.set(k, only.copier.value(x, 0));
        }
        only.copier.drain();
      }
      w.set(catRef, cat);
      w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
      const info = new PdfDict({ Producer: strFromText("Oxibench PDF editor") });
      if (o.title) info.set("Title", strFromText(String(o.title).slice(0, 500)));
      const out = w.finish(catRef, { info: w.add(info), version: maxVer });
      if (o.onProgress) o.onProgress(plan.length, plan.length);
      return out;
    } catch (e) { throw wrapErr(e); }
  }

  /* Pages that are pictures: [{jpeg, wPx, hPx, wPt, hPt}] */
  async function edBuildFromJpegs(items, o) {
    try {
      const opts = o || {};
      if (!items.length) throw ERR.arg("There are no pages to export.");
      const w = new PdfWriter();
      const catRef = w.alloc(), pagesRef = w.alloc();
      const kids = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const ir = w.add(new PdfStream(new PdfDict({ Type: N("XObject"), Subtype: N("Image"), Width: it.wPx, Height: it.hPx, ColorSpace: N("DeviceRGB"), BitsPerComponent: 8, Filter: N("DCTDecode") }), it.jpeg));
        kids.push(w.add(new PdfDict({
          Type: N("Page"), Parent: pagesRef, MediaBox: [0, 0, it.wPt, it.hPt],
          Resources: new PdfDict({ XObject: new PdfDict({ Im0: ir }), ProcSet: [N("PDF"), N("ImageC")] }),
          Contents: w.add(contentStream(`q ${fmtNum(it.wPt)} 0 0 ${fmtNum(it.hPt)} 0 0 cm /Im0 Do Q\n`)),
        })));
        if (i % 4 === 3) await edTick(opts, i + 1, items.length);
      }
      w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
      w.set(catRef, new PdfDict({ Type: N("Catalog"), Pages: pagesRef }));
      const info = new PdfDict({ Producer: strFromText("Oxibench PDF editor") });
      if (opts.title) info.set("Title", strFromText(String(opts.title).slice(0, 500)));
      return w.finish(catRef, { info: w.add(info), version: "1.4" });
    } catch (e) { throw wrapErr(e); }
  }

  /** [{w,h,rotate}] for every page; w and h are the displayed size in points (rotation applied). */
  async function edPageInfo(bytes) {
    try {
      const doc = await edOpen(bytes);
      return doc.pages().map((pg) => { const g = pageGeometry(doc, pg); const vm = visualMatrix(g); return { w: vm.W, h: vm.H, rotate: g.rotate }; });
    } catch (e) { throw wrapErr(e); }
  }

  /** A made-up multi-page document for "Try a sample": distinct colours, a landscape page, unique text per page. */
  function edSample(count) {
    const n = Math.max(1, Math.min(40, count || 6));
    const w = new PdfWriter();
    const catRef = w.alloc(), pagesRef = w.alloc();
    const f1 = w.add(helvFont(false)), f2 = w.add(helvFont(true));
    const hues = [[0.38, 0.31, 0.86], [0.06, 0.6, 0.5], [0.85, 0.35, 0.2], [0.15, 0.45, 0.8], [0.7, 0.25, 0.55], [0.3, 0.55, 0.2]];
    const t = (font, size, x, y, s) => `BT /${font} ${size} Tf ${x} ${y} Td ${pdfLiteral(encodeWinAnsi(s).bytes)} Tj ET`;
    const kids = [];
    for (let i = 0; i < n; i++) {
      const landscape = i === 3;
      const [W, H] = landscape ? [792, 612] : [612, 792];
      const [r, g, b] = hues[i % hues.length];
      const ops = [
        `${r} ${g} ${b} rg 0 ${H - 90} ${W} 90 re f`, "1 g", t("F2", 28, 48, H - 56, `Oxibench sample page ${i + 1}`),
        "0.15 g", t("F2", 64, 48, H - 190, String(i + 1)),
        t("F1", 13, 48, H - 240, `This is page ${i + 1} of ${n} of the sample document.`),
        t("F1", 13, 48, H - 260, "Try the tools on it."),
        t("F1", 13, 48, H - 280, "Drag pages to reorder them, rotate them, add text and sign."),
        `${r} ${g} ${b} RG 2 w 48 ${H - 300} m ${W - 48} ${H - 300} l S`,
        `${r} ${g} ${b} rg`,
      ];
      for (let k = 0; k < 5; k++) ops.push(`${48 + k * 60} 120 40 ${40 + ((i + k * 3) % 5) * 28} re f`);
      ops.push("0.4 g", t("F1", 10, 48, 60, `oxibench-sample · page ${i + 1}`));
      kids.push(w.add(new PdfDict({
        Type: N("Page"), Parent: pagesRef, MediaBox: [0, 0, W, H],
        Resources: new PdfDict({ Font: new PdfDict({ F1: f1, F2: f2 }), ProcSet: [N("PDF"), N("Text")] }),
        Contents: w.add(contentStream(ops.join("\n") + "\n")),
      })));
    }
    w.set(pagesRef, new PdfDict({ Type: N("Pages"), Kids: kids, Count: kids.length }));
    w.set(catRef, new PdfDict({ Type: N("Catalog"), Pages: pagesRef }));
    return w.finish(catRef, { info: w.add(new PdfDict({ Title: strFromText("Oxibench sample"), Producer: strFromText("Oxibench PDF editor") })), version: "1.4" });
  }

  root.OXI_PDF_LIB = {
    PdfError, build: edBuild, buildFromJpegs: edBuildFromJpegs, pageInfo: edPageInfo, makeSample: edSample,
    textLayout: edTextLayout, wrapText: edWrap, textWidth: edTextWidth, toWin: edToWin, smooth: edSmooth, arrowHead: edArrowHead,
    jpegInfo, extractText: extractPdfText, annotOps: edAnnotOps, TEXT_ASCENT, TEXT_LEADING,
  };
})();
