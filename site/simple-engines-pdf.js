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
  const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };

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
        t("F1", 12, 56, 630, "This PDF was generated in your browser, with no uploads."),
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
    const sizeKey = o.pageSize === "a4" || o.pageSize === "letter" ? o.pageSize : "fit";
    const margin = Math.max(0, Math.min(288, Number(o.margin) || 0));
    const orient = o.orientation === "portrait" || o.orientation === "landscape" ? o.orientation : "auto";
    const w = new PdfWriter();
    const catRef = w.alloc();
    const pagesRef = w.alloc();
    const kids = [];
    images.forEach((im, i) => {
      const bytes = im && im.jpegBytes;
      const iw = im && im.w, ih = im && im.h;
      if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw ERR.arg(`Image ${i + 1} is not JPEG data.`);
      if (!Number.isInteger(iw) || !Number.isInteger(ih) || iw < 1 || ih < 1 || iw > 65535 || ih > 65535) throw ERR.arg(`Image ${i + 1} has invalid dimensions.`);
      const comps = im.components === 1 ? 1 : 3;
      const imgRef = w.add(new PdfStream(new PdfDict({
        Type: N("XObject"), Subtype: N("Image"), Width: iw, Height: ih,
        ColorSpace: N(comps === 1 ? "DeviceGray" : "DeviceRGB"), BitsPerComponent: 8, Filter: N("DCTDecode"),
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
      const scale = sizeKey === "fit" ? 1 : Math.min(boxW / natW, boxH / natH);
      const dw = natW * scale, dh = natH * scale;
      const x = (PW - dw) / 2, y = (PH - dh) / 2;
      const content = `q ${fmtNum(dw)} 0 0 ${fmtNum(dh)} ${fmtNum(x)} ${fmtNum(y)} cm /Im0 Do Q\n`;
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
  async function mergePdfs(buffers) {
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
      return assemble(sources, {});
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

  async function stampPdf(buf, opts) {
    try {
      const o = opts || {};
      const wm = typeof o.watermark === "string" ? o.watermark.trim().slice(0, 200) : "";
      const numbers = Boolean(o.pageNumbers);
      if (!wm && !numbers) throw ERR.arg("Nothing to stamp: give watermark text or enable page numbers.");
      const gray = Math.min(1, Math.max(0, o.gray === undefined ? 0.5 : Number(o.gray)));
      const opacity = Math.min(1, Math.max(0.02, o.opacity === undefined ? 0.25 : Number(o.opacity)));
      const wmSize = Number(o.fontSize) > 0 ? Math.min(400, Math.max(6, Number(o.fontSize))) : 0;
      const numSize = Math.min(48, Math.max(5, Number(o.numberFontSize) || 10));
      const fmt = typeof o.numberFormat === "string" && o.numberFormat.trim() ? o.numberFormat.slice(0, 120) : "Page {n} of {total}";
      const pos = ["left", "center", "right"].includes(o.numberPosition) ? o.numberPosition : "center";
      const vpos = o.numberVertical === "top" ? "top" : "bottom";
      const start = Number.isInteger(Number(o.startAt)) ? Number(o.startAt) : 1;
      const doc = await openDoc(buf);
      const total = doc.pages().length;
      const sel = selectedSet(o.pages, total);
      const selCount = sel ? sel.size : total;
      let fontRef = null, gsRef = null, openRef = null;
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
          d.set("Resources", res);

          const vm = visualMatrix(c.geo);
          const ops = ["Q", "q", `${vm.m.map(fmtNum).join(" ")} cm`];
          if (wm) {
            const e = encodeWinAnsi(wm);
            const units = helvWidth(e.bytes) / 1000;
            const diag = Math.hypot(vm.W, vm.H);
            let size = wmSize || Math.min(160, Math.max(12, (diag * 0.62) / Math.max(units, 0.5)));
            if (!wmSize && units * size > diag * 0.8) size = (diag * 0.8) / units;
            const ang = Math.atan2(vm.H, vm.W);
            const cos = Math.cos(ang), sin = Math.sin(ang);
            const ox = (-units * size) / 2, oy = -size * 0.35;
            const tx = vm.W / 2 + ox * cos - oy * sin, ty = vm.H / 2 + ox * sin + oy * cos;
            ops.push("q", `/${gKey} gs`, `${fmtNum(gray)} g`, "BT", `/${fKey} ${fmtNum(size)} Tf`,
              `${fmtNum(cos)} ${fmtNum(sin)} ${fmtNum(-sin)} ${fmtNum(cos)} ${fmtNum(tx)} ${fmtNum(ty)} Tm`,
              `${pdfLiteral(e.bytes)} Tj`, "ET", "Q");
          }
          if (numbers) {
            seq++;
            const label = fmt.replace(/\{n\}/g, String(seq - 1 + start)).replace(/\{total\}/g, String(selCount - 1 + start)).replace(/\{page\}/g, String(c.srcIndex + 1));
            const e = encodeWinAnsi(label);
            const tw = (helvWidth(e.bytes) * numSize) / 1000;
            const marginX = Math.min(48, vm.W * 0.08);
            const x = pos === "left" ? marginX : pos === "right" ? vm.W - marginX - tw : (vm.W - tw) / 2;
            const y = vpos === "top" ? vm.H - Math.max(24, numSize * 2.4) : Math.max(18, numSize * 2.2);
            ops.push("q", "0.2 g", "BT", `/${fKey} ${fmtNum(numSize)} Tf`, `1 0 0 1 ${fmtNum(x)} ${fmtNum(y)} Tm`, `${pdfLiteral(e.bytes)} Tj`, "ET", "Q");
          }
          ops.push("Q");
          const stampRef = w.add(contentStream(ops.join("\n") + "\n"));
          const contents = [];
          const cv = d.get("Contents");
          if (cv instanceof PdfRef) {
            const srcV = c.doc.resolve(c.doc.pages()[c.srcIndex].dict.get("Contents"));
            if (Array.isArray(srcV)) for (const x of srcV) { const r = c.copier.value(x, 0); if (r instanceof PdfRef) contents.push(r); }
            else if (srcV instanceof PdfStream) contents.push(cv);
          } else if (Array.isArray(cv)) for (const x of cv) if (x instanceof PdfRef) contents.push(x);
          d.set("Contents", [openRef, ...contents, stampRef]);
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

  /* ================================================================ tiny ZIP (store) */
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zipStore(files) {
    const chunks = [], central = [];
    let off = 0;
    const enc = new TextEncoder();
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.bytes);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true);
      h.setUint32(18, f.bytes.length, true); h.setUint32(22, f.bytes.length, true); h.setUint16(26, name.length, true);
      chunks.push(new Uint8Array(h.buffer), name, f.bytes);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, f.bytes.length, true); c.setUint32(24, f.bytes.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + f.bytes.length;
    }
    const cd = concatBytes(central);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cd.length, true); e.setUint32(16, off, true);
    return concatBytes([...chunks, cd, new Uint8Array(e.buffer)]);
  }

  const CORE = {
    PdfError, LIMITS,
    buildPdfFromJpegs, mergePdfs, splitPdf, splitPdfPages, rotatePdf, stampPdf, extractPdfText, textToPdf, makeSamplePdf,
    inspectPdf, parsePageRanges, describePages, jpegInfo, encodeWinAnsi, setInflater, tryRun, zipStore,
    _internal: { PdfWriter, PdfDict, PdfName, PdfRef, PdfStream, PdfString, PdfDoc, Lexer, parseValue, openDoc, N, applyPredictor, lzwDecode, decodeStream },
  };
  root.OXI_PDF_CORE = CORE;

  /* ================================================================ UI */
  const E = (root.OXI_ENGINES = root.OXI_ENGINES || {});

  E.pdf = function runPdf(mount, ctx) {
    const mode = (ctx.tool.kind || "").split(":")[1] || "merge";
    const { el } = ctx;
    const urls = new Set();
    const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };
    const newUrl = (blob) => { const u = URL.createObjectURL(blob); urls.add(u); return u; };
    const dropUrl = (u) => { if (u && urls.has(u)) { urls.delete(u); deferRevoke(u); } };
    let disposed = false;
    ctx.onCleanup(() => { disposed = true; for (const u of urls) deferRevoke(u); urls.clear(); });

    const baseName = (name) => String(name || "document").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80) || "document";
    const shq = (s) => (/^[A-Za-z0-9._\/-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);
    const cliFor = (names) => {
      const cli = ctx.tool.cli || "oxi --help";
      if (!names || !names.length) return cli;
      const pdfTokens = cli.match(/\b[\w.-]+\.pdf\b(?!\S*\/)/g) || [];
      if (ctx.tool.id === "pdf-merge") return `oxi pdf merge ${names.map(shq).join(" ")} -o merged.pdf`;
      if (!pdfTokens.length) return cli;
      return cli.replace(pdfTokens[0], shq(names[0]));
    };

    /* --- shared widgets */
    function noticeFor(info, names) {
      const cmd = cliFor(names);
      const reason = info.code === "ENCRYPTED"
        ? "This PDF is password-protected or encrypted. Browser-local editing would have to decrypt it, so it was left untouched."
        : info.code === "UNSUPPORTED"
          ? `${info.message || "This PDF uses a feature the browser engine cannot decode."} It was left untouched rather than risk a broken file.`
          : info.code === "NOT_PDF" ? "This file doesn't start with a PDF header." : info.message || "This PDF could not be read in the browser.";
      return el("div", { class: "sx-msg sx-msg--warn", role: "status" },
        el("b", { text: info.code === "NOT_PDF" ? "Not a PDF" : "Use the full engine for this file" }),
        el("p", { style: { margin: "4px 0 8px" }, text: reason }),
        info.code === "ENCRYPTED" ? el("p", { style: { margin: "0 0 8px" } }, "Remove the password first with ", el("code", { text: "oxi pdf unlock in.pdf --password -o open.pdf" }), ", or use the Unlock PDF tool.") : null,
        el("pre", { class: "sx-out", style: { margin: "0 0 8px" }, text: cmd }),
        el("div", { class: "sx-btns" },
          el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Copy CLI", onClick: () => ctx.copy(cmd) }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Install oxi →", onClick: () => ctx.gotoAdvanced("install") }),
        ),
      );
    }
    function errBox(err) {
      const e = err instanceof PdfError ? err : wrapErr(err);
      if (e.code === "ENCRYPTED" || e.code === "UNSUPPORTED" || e.code === "NOT_PDF") return noticeFor(e, []);
      return el("div", { class: "sx-msg sx-msg--err", role: "alert", text: `${e.message}${e.hint && e.code !== "BAD_INPUT" ? ` ${e.hint}` : ""}` });
    }

    const resultBox = el("div", { "aria-live": "polite" });
    let lastResultUrl = null;
    function showResult(bytes, name, detail) {
      resultBox.textContent = "";
      if (lastResultUrl) { dropUrl(lastResultUrl); lastResultUrl = null; }
      const mime = name.endsWith(".zip") ? "application/zip" : name.endsWith(".txt") ? "text/plain" : "application/pdf";
      const blob = new Blob([bytes], { type: mime });
      lastResultUrl = newUrl(blob);
      resultBox.append(el("div", { class: "sx-msg sx-msg--ok", style: { marginTop: "12px" } },
        el("b", { text: `✓ ${name}` }), ` — ${detail ? `${detail} · ` : ""}${ctx.fmtBytes(blob.size)}`,
        el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Download again", onClick: () => ctx.download(blob, name, mime) }),
          mime === "application/pdf" ? el("a", { class: "btn btn--ghost btn--sm", href: lastResultUrl, target: "_blank", rel: "noopener", text: "Open preview ↗" }) : null,
        ),
      ));
      ctx.download(blob, name, mime);
    }
    function fail(err) {
      resultBox.textContent = "";
      resultBox.append(errBox(err));
      if (ctx.sound) ctx.sound("error");
    }

    async function readFile(file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { name: file.name || "document.pdf", size: bytes.length, bytes, info: await inspectPdf(bytes) };
    }
    const sampleEntry = async () => { const bytes = makeSamplePdf(); return { name: "oxibench-sample.pdf", size: bytes.length, bytes, info: await inspectPdf(bytes) }; };
    const sampleBtn = (label, onPick) => el("button", { type: "button", class: "btn btn--ghost", text: label, onClick: () => sampleEntry().then((e) => { if (!disposed) onPick(e); }, fail) });
    const seg = (options, value, onChange) => {
      const wrap = el("div", { class: "sx-seg", role: "group" });
      const btns = options.map(([v, label]) => el("button", { type: "button", "aria-pressed": String(v === value), text: label, onClick: () => {
        btns.forEach((b) => b.setAttribute("aria-pressed", "false"));
        btn(v).setAttribute("aria-pressed", "true");
        onChange(v);
      } }));
      const btn = (v) => btns[options.findIndex((o) => o[0] === v)];
      wrap.append(...btns);
      return wrap;
    };
    const busy = (button, label, fn) => async () => {
      if (button.disabled) return;
      const old = button.textContent;
      button.disabled = true;
      button.textContent = label;
      try { await new Promise((r) => setTimeout(r, 16)); await fn(); } catch (e) { fail(e); } finally {
        if (!disposed) { button.textContent = old; button.disabled = false; refreshAll(); }
      }
    };
    let refreshAll = () => {};

    /* --- single-PDF loader used by split / rotate / watermark / numbers / text */
    function singleLoader(onLoad) {
      const status = el("div", {});
      let current = null;
      const set = (entry) => {
        current = entry;
        status.textContent = "";
        if (!entry.info.ok) {
          status.append(el("div", { class: "sx-msg", style: { marginTop: "10px" } }, el("b", { text: entry.name }), ` · ${ctx.fmtBytes(entry.size)}`), noticeFor(entry.info, [entry.name]));
        } else {
          status.append(el("dl", { class: "sx-facts" },
            el("div", {}, el("dt", { text: "File" }), el("dd", { text: entry.name })),
            el("div", {}, el("dt", { text: "Pages" }), el("dd", { text: String(entry.info.pages) })),
            el("div", {}, el("dt", { text: "Size" }), el("dd", { text: ctx.fmtBytes(entry.size) })),
            el("div", {}, el("dt", { text: "PDF version" }), el("dd", { text: entry.info.version + (entry.info.xrefStreams ? " · compressed object table" : "") + (entry.info.repaired ? " (repaired xref)" : "") })),
          ));
        }
        resultBox.textContent = "";
        onLoad(entry);
      };
      const panel = ctx.panel("Choose a PDF",
        ctx.fileDrop({ accept: ".pdf,application/pdf", label: "Drop a PDF here or click to browse", hint: "Processed 100% locally — nothing is uploaded.", onFiles: async (fs) => { try { set(await readFile(fs[0])); } catch (e) { fail(e); } } }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, sampleBtn("Load sample PDF", set)),
        status,
      );
      if (ctx.file) readFile(ctx.file).then((e) => { if (!disposed) set(e); }, fail);
      return { panel, get: () => current };
    }

    const rangeHelp = (input, getTotal, outEl, allowEmpty) => {
      const upd = () => {
        const total = getTotal();
        if (!total) { outEl.textContent = ""; return null; }
        const v = input.value.trim();
        if (!v && allowEmpty) { outEl.textContent = `All ${total} pages`; outEl.style.color = ""; return null; }
        try {
          const list = parsePageRanges(v, total);
          outEl.textContent = `${list.length} of ${total} page${total === 1 ? "" : "s"}: ${describePages(list)}`;
          outEl.style.color = "";
          return list;
        } catch (e) {
          outEl.textContent = e.message;
          outEl.style.color = "var(--danger)";
          return false;
        }
      };
      input.addEventListener("input", () => { upd(); refreshAll(); });
      return upd;
    };

    /* ================= MERGE */
    if (mode === "merge") {
      const list = [];
      const ul = el("ul", { class: "sx-files" });
      const notes = el("div", {});
      const go = el("button", { type: "button", class: "btn btn--primary", text: "Merge & Download" });
      const draw = () => {
        ul.textContent = "";
        notes.textContent = "";
        list.forEach((f, i) => {
          ul.append(el("li", {},
            el("span", { text: `${i + 1}. ${f.name}` }),
            el("span", { class: "muted", text: f.info.ok ? `${f.info.pages} page${f.info.pages === 1 ? "" : "s"} · ${ctx.fmtBytes(f.size)}` : "needs CLI" }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "↑", "aria-label": `Move ${f.name} up`, disabled: i === 0, onClick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "↓", "aria-label": `Move ${f.name} down`, disabled: i === list.length - 1, onClick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "×", "aria-label": `Remove ${f.name}`, onClick: () => { list.splice(i, 1); draw(); } }),
          ));
        });
        const bad = list.filter((f) => !f.info.ok);
        if (bad.length) notes.append(noticeFor(bad[0].info, list.map((f) => f.name)));
        const pages = list.reduce((s, f) => s + (f.info.ok ? f.info.pages : 0), 0);
        go.disabled = list.length < 2 || bad.length > 0;
        go.textContent = list.length >= 2 && !bad.length ? `Merge ${list.length} PDFs (${pages} pages) & Download` : "Merge & Download";
      };
      refreshAll = draw;
      const add = async (files) => {
        for (const f of files) { try { list.push(await readFile(f)); } catch (e) { fail(e); } }
        if (!disposed) draw();
      };
      go.addEventListener("click", busy(go, "Merging…", async () => {
        const out = await mergePdfs(list.map((f) => f.bytes));
        const info = await inspectPdf(out);
        showResult(out, "merged.pdf", `${info.pages} pages from ${list.length} files`);
      }));
      mount.append(ctx.panel("PDFs to merge (in order)",
        ctx.fileDrop({ accept: ".pdf,application/pdf", multiple: true, label: "Drop PDFs here or click to add", hint: "Merged locally in memory — nothing is uploaded.", onFiles: add }),
        ul,
        notes,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go, sampleBtn("Add sample PDF", (e) => { list.push(e); draw(); })),
        resultBox,
      ));
      if (ctx.file) add([ctx.file]);
      draw();
      return;
    }

    /* ================= SPLIT */
    if (mode === "split") {
      const rangeIn = el("input", { type: "text", value: "1", placeholder: "e.g. 1, 2-3, 5-", "aria-label": "Pages to extract" });
      const rangeOut = el("output", {});
      let asZip = false;
      const go = el("button", { type: "button", class: "btn btn--primary", text: "Split & Download", disabled: true });
      const loader = singleLoader((e) => { if (e.info.ok && e.info.pages > 1) rangeIn.value = `1-${Math.min(e.info.pages, 2)}`; upd(); refreshAll(); });
      const upd = rangeHelp(rangeIn, () => (loader.get() && loader.get().info.ok ? loader.get().info.pages : 0), rangeOut, false);
      refreshAll = () => { const cur = loader.get(); go.disabled = !cur || !cur.info.ok || !upd(); };
      go.addEventListener("click", busy(go, "Splitting…", async () => {
        const cur = loader.get();
        const list = parsePageRanges(rangeIn.value, cur.info.pages);
        const base = baseName(cur.name);
        if (asZip) {
          const parts = await splitPdfPages(cur.bytes, list);
          const files = list.map((n, i) => ({ name: `${base}-page-${String(n).padStart(3, "0")}.pdf`, bytes: parts[i] }));
          showResult(zipStore(files), `${base}-pages.zip`, `${files.length} single-page PDFs`);
        } else {
          const out = await splitPdf(cur.bytes, list);
          showResult(out, `${base}-pages-${describePages(list).replace(/[–]/g, "-").replace(/[^0-9,-]+/g, "").replace(/,/g, "_").slice(0, 40)}.pdf`, `${list.length} page${list.length === 1 ? "" : "s"}`);
        }
      }));
      mount.append(loader.panel, ctx.panel("Pages",
        el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Pages to keep (1-based) — ", rangeOut), rangeIn),
          el("div", { class: "sx-field" }, el("span", { text: "Output" }), seg([["one", "One PDF"], ["zip", "One file per page (.zip)"]], "one", (v) => { asZip = v === "zip"; })),
        ),
        el("p", { class: "muted", style: { fontSize: "12.5px", margin: "8px 0 0" }, text: "Examples: 1-3, 5 · 4- (to the end) · odd · even · 5-1 (reversed). Order is kept as typed." }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go),
        resultBox,
      ));
      return;
    }

    /* ================= ROTATE */
    if (mode === "rotate") {
      let angle = 90;
      const rangeIn = el("input", { type: "text", value: "", placeholder: "All pages (or e.g. 2, 4-6)", "aria-label": "Pages to rotate" });
      const rangeOut = el("output", {});
      const go = el("button", { type: "button", class: "btn btn--primary", text: "Rotate & Download", disabled: true });
      const loader = singleLoader(() => { upd(); refreshAll(); });
      const upd = rangeHelp(rangeIn, () => (loader.get() && loader.get().info.ok ? loader.get().info.pages : 0), rangeOut, true);
      refreshAll = () => { const cur = loader.get(); go.disabled = !cur || !cur.info.ok || upd() === false; };
      go.addEventListener("click", busy(go, "Rotating…", async () => {
        const cur = loader.get();
        const out = await rotatePdf(cur.bytes, angle, rangeIn.value.trim() || undefined);
        showResult(out, `${baseName(cur.name)}-rotated.pdf`, `${angle}° on ${rangeIn.value.trim() ? describePages(parsePageRanges(rangeIn.value, cur.info.pages)) : "all pages"}`);
      }));
      mount.append(loader.panel, ctx.panel("Rotation",
        el("div", { class: "sx-row" },
          el("div", { class: "sx-field" }, el("span", { text: "Angle (clockwise)" }), seg([[90, "90° right"], [180, "180°"], [270, "90° left"]], 90, (v) => { angle = v; })),
          el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Pages — ", rangeOut), rangeIn),
        ),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go),
        resultBox,
      ));
      return;
    }

    /* ================= WATERMARK & PAGE NUMBERS */
    if (mode === "watermark" || mode === "numbers") {
      const isWm = mode === "watermark";
      const rangeIn = el("input", { type: "text", value: "", placeholder: "All pages (or e.g. 2-)", "aria-label": "Pages to stamp" });
      const rangeOut = el("output", {});
      const go = el("button", { type: "button", class: "btn btn--primary", text: isWm ? "Stamp & Download" : "Add Numbers & Download", disabled: true });
      const loader = singleLoader(() => { upd(); refreshAll(); });
      const upd = rangeHelp(rangeIn, () => (loader.get() && loader.get().info.ok ? loader.get().info.pages : 0), rangeOut, true);
      const controls = el("div", {});
      let getOpts;
      if (isWm) {
        const textIn = el("input", { type: "text", value: "CONFIDENTIAL", maxlength: "120", "aria-label": "Watermark text" });
        const opIn = el("input", { type: "range", min: "5", max: "100", value: "20" });
        const opOut = el("output", { text: "20%" });
        const grIn = el("input", { type: "range", min: "0", max: "90", value: "45" });
        const grOut = el("output", { text: "Medium" });
        const szIn = el("input", { type: "range", min: "0", max: "160", value: "0", step: "4" });
        const szOut = el("output", { text: "Auto" });
        const warn = el("p", { class: "muted", style: { fontSize: "12.5px", margin: "8px 0 0" } });
        opIn.addEventListener("input", () => { opOut.textContent = `${opIn.value}%`; });
        grIn.addEventListener("input", () => { const g = Number(grIn.value); grOut.textContent = g < 20 ? "Black" : g < 40 ? "Dark" : g < 60 ? "Medium" : "Light"; });
        szIn.addEventListener("input", () => { szOut.textContent = szIn.value === "0" ? "Auto" : `${szIn.value} pt`; });
        textIn.addEventListener("input", () => {
          const r = encodeWinAnsi(textIn.value).replaced;
          warn.textContent = r ? `${r} character${r === 1 ? "" : "s"} outside Latin-1 will print as “?” (standard Helvetica). The oxi CLI embeds full Unicode fonts.` : "";
          refreshAll();
        });
        controls.append(
          el("div", { class: "sx-row" },
            el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Watermark text" }), textIn),
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Pages — ", rangeOut), rangeIn),
          ),
          el("div", { class: "sx-row" },
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Opacity ", opOut), opIn),
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Tone ", grOut), grIn),
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Size ", szOut), szIn),
          ),
          warn,
        );
        getOpts = () => {
          if (!textIn.value.trim()) throw ERR.arg("Type the watermark text first.");
          return { watermark: textIn.value, opacity: Number(opIn.value) / 100, gray: Number(grIn.value) / 100, fontSize: Number(szIn.value) || undefined, pages: rangeIn.value.trim() || undefined };
        };
        refreshAll = () => { const cur = loader.get(); go.disabled = !cur || !cur.info.ok || upd() === false || !textIn.value.trim(); };
      } else {
        const fmtSel = el("select", { "aria-label": "Number format" },
          el("option", { value: "Page {n} of {total}", text: "Page 1 of 9" }),
          el("option", { value: "{n}", text: "1" }),
          el("option", { value: "{n} / {total}", text: "1 / 9" }),
          el("option", { value: "- {n} -", text: "- 1 -" }),
          el("option", { value: "custom", text: "Custom…" }),
        );
        const customIn = el("input", { type: "text", value: "Page {n} of {total}", "aria-label": "Custom format, {n} and {total} are replaced" });
        const customWrap = el("label", { class: "sx-field sx-field--grow", style: { display: "none" } }, el("span", { text: "Custom format ({n}, {total})" }), customIn);
        let pos = "center", vpos = "bottom";
        const sizeSel = el("select", { "aria-label": "Font size" }, ...[8, 9, 10, 11, 12, 14, 16].map((s) => el("option", { value: String(s), text: `${s} pt` })));
        sizeSel.value = "10";
        const startIn = el("input", { type: "number", class: "sx-w-num", min: "0", max: "99999", value: "1", "aria-label": "Start numbering at" });
        fmtSel.addEventListener("change", () => { customWrap.style.display = fmtSel.value === "custom" ? "" : "none"; });
        controls.append(
          el("div", { class: "sx-row" },
            el("label", { class: "sx-field" }, el("span", { text: "Format" }), fmtSel),
            customWrap,
            el("label", { class: "sx-field" }, el("span", { text: "Size" }), sizeSel),
            el("label", { class: "sx-field" }, el("span", { text: "Start at" }), startIn),
          ),
          el("div", { class: "sx-row" },
            el("div", { class: "sx-field" }, el("span", { text: "Position" }), seg([["left", "Left"], ["center", "Center"], ["right", "Right"]], "center", (v) => { pos = v; })),
            el("div", { class: "sx-field" }, el("span", { text: "Edge" }), seg([["bottom", "Footer"], ["top", "Header"]], "bottom", (v) => { vpos = v; })),
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Pages — ", rangeOut), rangeIn),
          ),
        );
        getOpts = () => ({
          pageNumbers: true, numberFormat: fmtSel.value === "custom" ? customIn.value : fmtSel.value, numberPosition: pos, numberVertical: vpos,
          numberFontSize: Number(sizeSel.value), startAt: Math.max(0, Math.floor(Number(startIn.value) || 0)), pages: rangeIn.value.trim() || undefined,
        });
        refreshAll = () => { const cur = loader.get(); go.disabled = !cur || !cur.info.ok || upd() === false; };
      }
      go.addEventListener("click", busy(go, isWm ? "Stamping…" : "Numbering…", async () => {
        const cur = loader.get();
        const out = await stampPdf(cur.bytes, getOpts());
        showResult(out, `${baseName(cur.name)}-${isWm ? "watermarked" : "numbered"}.pdf`, `${cur.info.pages} pages`);
      }));
      mount.append(loader.panel, ctx.panel(isWm ? "Watermark" : "Page numbers", controls, el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go), resultBox));
      return;
    }

    /* ================= EXTRACT TEXT */
    if (mode === "text") {
      const out = el("textarea", { class: "sx-in", readonly: true, rows: "14", "aria-label": "Extracted text", placeholder: "Text appears here instantly." });
      const stats = el("p", { class: "muted", style: { margin: "8px 0 0", fontSize: "13px" } });
      const markers = el("input", { type: "checkbox" });
      const copyBtn = el("button", { type: "button", class: "btn btn--primary", text: "Copy text", disabled: true, onClick: () => ctx.copy(out.value) });
      const dlBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Download .txt", disabled: true });
      let result = null, name = "document";
      let token = 0;
      const render = () => {
        if (!result) return;
        out.value = markers.checked ? result.pages.map((p, i) => `--- Page ${i + 1} ---\n${p}`).join("\n\n") : result.text;
        const words = (result.text.match(/\S+/g) || []).length;
        stats.textContent = `${result.pages.length} page${result.pages.length === 1 ? "" : "s"} · ${words.toLocaleString()} words · ${result.text.length.toLocaleString()} characters` +
          (words === 0 ? " — no text layer found. Scanned PDF? Try Scan to searchable PDF (local OCR)." : "");
        copyBtn.disabled = dlBtn.disabled = false;
      };
      markers.addEventListener("change", render);
      dlBtn.addEventListener("click", () => ctx.download(new Blob([out.value], { type: "text/plain;charset=utf-8" }), `${name}.txt`, "text/plain"));
      const loader = singleLoader(async (entry) => {
        const my = ++token;
        result = null; out.value = ""; stats.textContent = ""; copyBtn.disabled = dlBtn.disabled = true;
        if (!entry.info.ok) return;
        name = baseName(entry.name);
        stats.textContent = "Extracting…";
        try {
          const r = await extractPdfText(entry.bytes);
          if (disposed || my !== token) return;
          result = r;
          render();
          if (ctx.sound) ctx.sound("success");
        } catch (e) { if (!disposed && my === token) { stats.textContent = ""; fail(e); } }
      });
      mount.append(loader.panel, ctx.panel("Text",
        out, stats,
        el("div", { class: "sx-row", style: { marginTop: "10px" } },
          el("label", { class: "sx-check" }, markers, "Mark page breaks"),
          el("div", { class: "sx-btns" }, copyBtn, dlBtn),
        ),
        resultBox,
      ));
      return;
    }

    /* ================= IMAGES → PDF */
    if (mode === "from-images") {
      const list = [];
      const ul = el("ul", { class: "sx-files" });
      let pageSize = "a4", orient = "auto";
      const marginSel = el("select", { "aria-label": "Margin" },
        el("option", { value: "0", text: "None" }), el("option", { value: "18", text: "Small (¼ in)" }),
        el("option", { value: "36", text: "Normal (½ in)" }), el("option", { value: "72", text: "Wide (1 in)" }));
      marginSel.value = "18";
      const qIn = el("input", { type: "range", min: "50", max: "100", value: "90" });
      const qOut = el("output", { text: "90%" });
      qIn.addEventListener("input", () => { qOut.textContent = `${qIn.value}%`; });
      const go = el("button", { type: "button", class: "btn btn--primary", text: "Create PDF & Download", disabled: true });
      const draw = () => {
        ul.textContent = "";
        list.forEach((f, i) => {
          ul.append(el("li", {},
            el("img", { src: f.url, alt: "", width: "36", height: "36", style: { objectFit: "cover", borderRadius: "4px", flex: "0 0 auto" } }),
            el("span", { text: `${i + 1}. ${f.file.name}` }),
            el("span", { class: "muted", text: ctx.fmtBytes(f.file.size) }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "↑", "aria-label": "Move up", disabled: i === 0, onClick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "↓", "aria-label": "Move down", disabled: i === list.length - 1, onClick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "×", "aria-label": `Remove ${f.file.name}`, onClick: () => { dropUrl(f.url); list.splice(i, 1); draw(); } }),
          ));
        });
        go.disabled = !list.length;
        go.textContent = list.length ? `Create ${list.length}-page PDF & Download` : "Create PDF & Download";
      };
      refreshAll = draw;
      const add = (files) => {
        for (const f of files) {
          if (!/^image\//.test(f.type) && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name)) { ctx.toast(`${f.name} is not an image`); continue; }
          list.push({ file: f, url: newUrl(f) });
        }
        draw();
      };
      async function toJpeg(file, quality) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const ji = jpegInfo(bytes);
        if (ji && (ji.components === 1 || ji.components === 3) && ji.orientation === 1 && ji.w * ji.h <= LIMITS.maxImagePixels) {
          return { jpegBytes: bytes, w: ji.w, h: ji.h, components: ji.components };
        }
        let bmp;
        try { bmp = await createImageBitmap(new Blob([bytes], { type: file.type || "image/png" }), { imageOrientation: "from-image" }); } catch {
          throw ERR.arg(`${file.name} could not be decoded by this browser.`);
        }
        if (bmp.width * bmp.height > LIMITS.maxImagePixels) { bmp.close(); throw ERR.limit(`${file.name} is larger than 80 megapixels.`); }
        const scale = Math.min(1, 8000 / Math.max(bmp.width, bmp.height));
        const cw = Math.max(1, Math.round(bmp.width * scale)), ch = Math.max(1, Math.round(bmp.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = cw; canvas.height = ch;
        const g = canvas.getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, cw, ch);
        g.drawImage(bmp, 0, 0, cw, ch);
        bmp.close();
        const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
        canvas.width = canvas.height = 0;
        if (!blob) throw ERR.arg(`${file.name} could not be encoded.`);
        return { jpegBytes: new Uint8Array(await blob.arrayBuffer()), w: cw, h: ch, components: 3 };
      }
      go.addEventListener("click", busy(go, "Building PDF…", async () => {
        const imgs = [];
        for (const f of list) {
          if (disposed) return;
          imgs.push(await toJpeg(f.file, Number(qIn.value) / 100));
        }
        const out = buildPdfFromJpegs(imgs, { pageSize, orientation: orient, margin: Number(marginSel.value) });
        showResult(out, list.length === 1 ? `${baseName(list[0].file.name)}.pdf` : "album.pdf", `${imgs.length} page${imgs.length === 1 ? "" : "s"}`);
      }));
      mount.append(ctx.panel("Images (one per page, in order)",
        ctx.fileDrop({ accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif", multiple: true, label: "Drop images here or click to add", hint: "PNG, JPG, WebP… JPEGs are embedded without recompression when possible.", onFiles: add }),
        ul,
      ), ctx.panel("Layout",
        el("div", { class: "sx-row" },
          el("div", { class: "sx-field" }, el("span", { text: "Page size" }), seg([["a4", "A4"], ["letter", "Letter"], ["fit", "Fit image"]], "a4", (v) => { pageSize = v; })),
          el("div", { class: "sx-field" }, el("span", { text: "Orientation" }), seg([["auto", "Auto"], ["portrait", "Portrait"], ["landscape", "Landscape"]], "auto", (v) => { orient = v; })),
          el("label", { class: "sx-field" }, el("span", { text: "Margin" }), marginSel),
          el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "JPEG quality (PNG/WebP) ", qOut), qIn),
        ),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go),
        resultBox,
      ));
      if (ctx.file) add([ctx.file]);
      draw();
      return;
    }

    /* ================= TEXT → PDF */
    if (mode === "from-text") {
      const ta = el("textarea", { class: "sx-in", rows: "12", "aria-label": "Text to convert", placeholder: "Type or paste text, or drop a .txt / .md file." });
      ta.value = "Meeting notes\n\n- Everything here becomes a clean, paginated PDF.\n- Long lines wrap automatically.\n- Nothing leaves your browser.\n";
      const titleIn = el("input", { type: "text", value: "", placeholder: "Document title (metadata)", "aria-label": "Document title" });
      let size = "a4";
      const fsSel = el("select", { "aria-label": "Font size" }, ...[9, 10, 11, 12, 14].map((s) => el("option", { value: String(s), text: `${s} pt` })));
      fsSel.value = "11";
      const note = el("p", { class: "muted", style: { fontSize: "12.5px", margin: "8px 0 0" } });
      const go = el("button", { type: "button", class: "btn btn--primary", text: "Create PDF & Download" });
      let fileBase = "document";
      const updNote = () => {
        const r = encodeWinAnsi(ta.value.replace(/[\r\n\f]/g, "")).replaced;
        note.textContent = `${ta.value.length.toLocaleString()} characters` + (r ? ` · ${r} outside Latin-1 will print as “?” (standard Helvetica; the oxi CLI embeds full Unicode fonts).` : "");
        go.disabled = !ta.value.length;
      };
      ta.addEventListener("input", updNote);
      refreshAll = updNote;
      const loadText = async (file) => {
        try {
          if (file.size > 20 * 1024 * 1024) throw ERR.limit("Text files over 20 MB are not supported here.");
          ta.value = await file.text();
          fileBase = baseName(file.name);
          if (!titleIn.value) titleIn.value = fileBase;
          updNote();
        } catch (e) { fail(e); }
      };
      go.addEventListener("click", busy(go, "Creating…", async () => {
        const out = textToPdf(ta.value, { title: titleIn.value.trim() || undefined, pageSize: size, fontSize: Number(fsSel.value) });
        const info = await inspectPdf(out);
        showResult(out, `${titleIn.value.trim() ? baseName(titleIn.value.trim()) : fileBase}.pdf`, `${info.pages} page${info.pages === 1 ? "" : "s"}`);
      }));
      mount.append(ctx.panel("Text",
        ctx.fileDrop({ accept: ".txt,.md,.markdown,.csv,.log,text/plain,text/markdown", label: "Drop a .txt or .md file (optional)", hint: "Read locally — nothing is uploaded.", onFiles: (fs) => loadText(fs[0]) }),
        el("div", { style: { marginTop: "10px" } }, ta),
        note,
      ), ctx.panel("Layout",
        el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Title" }), titleIn),
          el("div", { class: "sx-field" }, el("span", { text: "Page size" }), seg([["a4", "A4"], ["letter", "Letter"]], "a4", (v) => { size = v; })),
          el("label", { class: "sx-field" }, el("span", { text: "Font size" }), fsSel),
        ),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, go),
        resultBox,
      ));
      if (ctx.file) loadText(ctx.file);
      updNote();
      return;
    }

    mount.append(el("div", { class: "sx-msg sx-msg--warn", text: `Unknown PDF mode “${mode}”.` }));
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
        t("F1", 13, 48, H - 260, "It was generated in your browser. Nothing was uploaded."),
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
    jpegInfo, zipStore, extractText: extractPdfText, annotOps: edAnnotOps, TEXT_ASCENT, TEXT_LEADING,
  };
})();
