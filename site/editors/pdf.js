/* Oxibench · PDF editor. Registers window.OXI_EDITORS.pdf = (mount, ctx) => cleanup.
 * Layout and behaviour: site/DESIGN.md section 4. Page images come from the Rust engine (pdf.render);
 * the exported PDF is built by window.OXI_PDF_LIB (end of simple-engines-pdf.js). Local only: nothing is uploaded.
 * Plain DOM, no innerHTML. All classes are prefixed ed-pdf-. */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});
  const SVGNS = "http://www.w3.org/2000/svg";
  const LIB = () => window.OXI_PDF_LIB;
  const FONT_DIR = new URL("fonts/", (document.currentScript && document.currentScript.src) || new URL("editors/pdf.js", document.baseURI)).href;

  /* ================================================================ small helpers */
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const round1 = (v) => Math.round(v * 10) / 10;
  let uidN = 0;
  const uid = (p) => `${p}${(++uidN).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  const stemOf = (name) => String(name || "document").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 80) || "document";
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  const store = {
    get(k, d) { try { const r = localStorage.getItem(k); return r === null ? d : JSON.parse(r); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } },
  };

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
  function s(tag, attrs, ...kids) {
    const n = document.createElementNS(SVGNS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) n.setAttribute(k, String(v));
    for (const c of kids.flat(Infinity)) if (c) n.append(typeof c === "string" ? document.createTextNode(c) : c);
    return n;
  }

  /* Stroke icons on a 24 grid. */
  const ICONS = {
    back: "M15 18l-6-6 6-6",
    undo: "M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 010 11H11",
    redo: "M15 14l5-5-5-5 M20 9H9.5a5.5 5.5 0 000 11H13",
    zoomIn: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.35-4.35 M11 8v6 M8 11h6",
    zoomOut: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.35-4.35 M8 11h6",
    grid: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
    page: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5",
    select: "M6 3l12 7-5.5 1.6L10 17.5z",
    text: "M5 7V4.5h14V7 M12 4.5v15 M9 19.5h6",
    pen: "M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z M14.5 6.5l3 3",
    highlight: "M9 11l6-6 4 4-6 6z M9 11l-4 4v3h4l2-2 M4 21h8",
    rect: "M4 6.5h16v11H4z",
    ellipse: "M12 5.5c4.4 0 8 2.9 8 6.5s-3.6 6.5-8 6.5-8-2.9-8-6.5 3.6-6.5 8-6.5z",
    line: "M5 19L19 5",
    arrow: "M5 19L19 5 M9 5h10v10",
    whiteout: "M7 20l-3.5-3.5a2 2 0 010-2.8L14 3.2a2 2 0 012.8 0l4 4a2 2 0 010 2.8L11 20 M7 20h13 M8 9l7 7",
    redact: "M4 5.5h16 M4 18.5h9 M4 9.5h16v5H4z M8 12h8",
    image: "M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M9 9.5h.01",
    sign: "M3 15c2-5 3-8 5-8s1 6 3 6 3-6 4-6 1 4 3 4 M3 20h18",
    date: "M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4",
    rotL: "M3 12a9 9 0 109-9 9 9 0 00-6.7 3L3 8 M3 3v5h5",
    rotR: "M21 12a9 9 0 11-9-9 9 9 0 016.7 3L21 8 M21 3v5h-5",
    trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
    copy: "M9 9h11v11H9z M5 15V4h11",
    plus: "M12 5v14 M5 12h14",
    filePlus: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5 M12 12v6 M9 15h6",
    fileIn: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5 M8 14h6 M11.5 11.5L14 14l-2.5 2.5",
    extract: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5 M12 18v-6 M9.5 14.5L12 12l2.5 2.5",
    split: "M12 3v18 M7 8l-4 4 4 4 M17 8l4 4-4 4",
    download: "M12 3v12 M7 10l5 5 5-5 M4 21h16",
    help: "M12 22a10 10 0 100-20 10 10 0 000 20z M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3 M12 17h.01",
    close: "M6 6l12 12 M18 6L6 18",
    check: "M5 12.5l4.5 4.5L19 7.5",
    grip: "M9 6h.01 M15 6h.01 M9 12h.01 M15 12h.01 M9 18h.01 M15 18h.01",
    chevL: "M15 6l-6 6 6 6",
    chevR: "M9 6l6 6-6 6",
    lock: "M6 11h12v9H6z M8 11V8a4 4 0 018 0v3",
    fit: "M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5",
    up: "M12 19V5 M6 11l6-6 6 6",
    sliders: "M4 7h10 M18 7h2 M4 17h2 M10 17h10 M14 5v4 M6 15v4",
    pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z",
    bold: "M7 5h6a3.5 3.5 0 010 7H7z M7 12h7a3.5 3.5 0 010 7H7z",
    italic: "M14 5h-4 M14 19h-4 M15 5l-6 14",
    alignL: "M4 6h16 M4 10h10 M4 14h16 M4 18h10",
    alignC: "M4 6h16 M7 10h10 M4 14h16 M7 18h10",
    alignR: "M4 6h16 M10 10h10 M4 14h16 M10 18h10",
    front: "M8 8h12v12H8z M4 16V4h12",
    bell: "M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9 M10 21h4",
    next: "M5 12h14 M13 6l6 6-6 6",
    eraser: "M7 20l-3.5-3.5a2 2 0 010-2.8L14 3.2a2 2 0 012.8 0l4 4a2 2 0 010 2.8L11 20 M7 20h13",
    form: "M4 4h16v16H4z M7 8h10 M7 12h6 M7 16h4 M15 15l1.5 1.5L19 14",
    search: "M11 19a8 8 0 100-16 8 8 0 000 16z M21 21l-4.35-4.35",
    note: "M4 5h16v11H9l-5 4z M8 9h8 M8 12h5",
    underline: "M7 4v7a5 5 0 0010 0V4 M5 20h14",
    strike: "M5 12h14 M16 6.5c-.7-1.5-2.3-2.5-4.3-2.5-2.5 0-4.2 1.4-4.2 3.2 0 1.3.8 2.2 2.3 2.8 M8 17c.6 1.8 2.3 3 4.4 3 2.6 0 4.4-1.4 4.4-3.4",
    hash: "M5 9h14 M4 15h14 M10 4L8 20 M16 4l-2 16",
    crop: "M6 2v16h16 M2 6h16v16",
    editText: "M4 7V5h10v2 M9 5v12 M7 17h4 M14 19l1-3.5 5-5a1.4 1.4 0 012 2l-5 5z",
  };
  function ico(name, size) {
    const sv = s("svg", { viewBox: "0 0 24 24", width: size || 18, height: size || 18, fill: "none", stroke: "currentColor", "stroke-width": name === "grip" ? 3 : 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "ed-pdf-ico" });
    sv.append(s("path", { d: ICONS[name] || ICONS.page }));
    return sv;
  }

  /* ================================================================ images: decode once, embed as JPEG or Flate */
  async function deflate(u8) {
    const stream = new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function sniff(bytes) {
    const b = bytes;
    const at = (s0, off) => s0.split("").every((c, i) => b[off + i] === c.charCodeAt(0));
    let head = 0;
    for (; head < Math.min(b.length - 5, 1024); head++) if (b[head] === 0x25 && at("%PDF-", head)) return "pdf";
    if (b[0] === 0x89 && at("PNG", 1)) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (at("RIFF", 0) && at("WEBP", 8)) return "image/webp";
    if (at("GIF8", 0)) return "image/gif";
    if (at("BM", 0)) return "image/bmp";
    if (at("ftyp", 4) && (at("avif", 8) || at("avis", 8))) return "image/avif";
    return null;
  }
  /** Prepare a picture: {w,h, url (for display), pdf: {w,h,comps,filter,data,alpha}}. `opts.whiteToAlpha` makes a scan transparent. */
  async function prepareImage(bytes, mime, opts) {
    const o = opts || {};
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const jinfo = mime === "image/jpeg" && !o.whiteToAlpha ? LIB().jpegInfo(bytes) : null;
    if (jinfo && (jinfo.components === 1 || jinfo.components === 3) && jinfo.orientation === 1 && !jinfo.adobe) {
      return { w: jinfo.w, h: jinfo.h, url, pdf: { w: jinfo.w, h: jinfo.h, comps: jinfo.components, filter: "DCTDecode", data: bytes } };
    }
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: "from-image" }); } catch {
      URL.revokeObjectURL(url);
      throw new Error("This picture could not be read. Try a PNG or JPEG.");
    }
    const maxSide = 4096;
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k)), hh = Math.max(1, Math.round(bmp.height * k));
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = hh;
    const cx = cv.getContext("2d", { willReadFrequently: true });
    cx.drawImage(bmp, 0, 0, w, hh);
    const natW = bmp.width, natH = bmp.height;
    if (bmp.close) bmp.close();
    const px = cx.getImageData(0, 0, w, hh).data;
    const rgb = new Uint8Array(w * hh * 3);
    const alpha = new Uint8Array(w * hh);
    let hasAlpha = false;
    for (let i = 0, j = 0, a = 0; i < px.length; i += 4, j += 3, a++) {
      rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2];
      let al = px[i + 3];
      if (o.whiteToAlpha) {
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        al = Math.round(255 * clamp((235 - lum) / 90, 0, 1));
        px[i + 3] = al;
      }
      alpha[a] = al;
      if (al < 255) hasAlpha = true;
    }
    let displayUrl = url;
    if (o.whiteToAlpha) {
      cx.putImageData(new ImageData(px, w, hh), 0, 0);
      const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
      URL.revokeObjectURL(url);
      displayUrl = URL.createObjectURL(blob);
      bytes = new Uint8Array(await blob.arrayBuffer());
    }
    const data = await deflate(rgb);
    return { w: natW, h: natH, url: displayUrl, bytes, mime: o.whiteToAlpha ? "image/png" : mime, pdf: { w, h: hh, comps: 3, filter: "FlateDecode", data, alpha: hasAlpha ? await deflate(alpha) : null } };
  }

  /* ================================================================ text on the page: positions, and editing it in place
   * The PDF core extracts text without positions, so the editor reads page content itself: every text-showing operator
   * becomes a run with its glyph boxes (user space), font, fill colour and the bytes it occupies in the page's content.
   * Find paints its matches from these boxes. Edit text changes a line for real: the source file gets an incremental
   * update in which the changed words' glyphs are gone and the new ones are drawn in the same place of the page's content,
   * so font, size, colour and everything around them stay. Letters that were not touched keep their own codes and spacing.
   * New words use the original font when it holds their letters, else those words use the closest standard font.
   * Hostile files: content size, operator, run, glyph, nesting and font counts are capped; odd input makes text
   * read-only, it never throws past `lines()`. */
  const PT = (() => {
    const I = () => window.OXI_PDF_CORE._internal;
    const LIM = { content: 24 << 20, ops: 600000, runs: 30000, glyphs: 400000, depth: 6, fonts: 200, cmap: 70000, images: 2000, forms: 500 };
    const isNum = (v) => typeof v === "number" && Number.isFinite(v);
    const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
    const WIN_HI = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
    const MAC_HI = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄¤‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
    const winByte = (b) => (b >= 0x20 && b <= 0x7e) || b >= 0xa0 ? String.fromCharCode(b) : b >= 0x80 && b <= 0x9f ? WIN_HI[b - 0x80] : b === 9 ? " " : "";
    const macByte = (b) => (b >= 0x80 ? MAC_HI[b - 0x80] || "" : winByte(b));
    /** Unicode → WinAnsi byte, or -1. */
    function toWinByte(ch) {
      const c = ch.codePointAt(0);
      if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff)) return c;
      const k = WIN_HI.indexOf(ch);
      return k >= 0 && !/[\u0081\u008d\u008f\u0090\u009d]/.test(ch) ? 0x80 + k : -1;
    }
    const GLYPHS = {
      space: " ", exclam: "!", quotedbl: "\"", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quotesingle: "'", quoteright: "’", quoteleft: "‘",
      parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",", hyphen: "-", minus: "−", period: ".", slash: "/", colon: ":", semicolon: ";",
      less: "<", equal: "=", greater: ">", question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_",
      grave: "`", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~", zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
      seven: "7", eight: "8", nine: "9", fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", endash: "–", emdash: "—", bullet: "•", ellipsis: "…",
      quotedblleft: "“", quotedblright: "”", quotesinglbase: "‚", quotedblbase: "„", copyright: "©", registered: "®", trademark: "™", degree: "°",
      section: "§", paragraph: "¶", dagger: "†", daggerdbl: "‡", Euro: "€", sterling: "£", yen: "¥", cent: "¢", nbspace: " ", periodcentered: "·",
      germandbls: "ß", ae: "æ", AE: "Æ", oslash: "ø", Oslash: "Ø", oe: "œ", OE: "Œ", dotlessi: "ı", lslash: "ł", Lslash: "Ł", eth: "ð", thorn: "þ",
    };
    const ACCENTS = { acute: "́", grave: "̀", circumflex: "̂", dieresis: "̈", tilde: "̃", ring: "̊", cedilla: "̧", caron: "̌" };
    function glyphChar(name) {
      if (GLYPHS[name] !== undefined) return GLYPHS[name];
      if (/^[A-Za-z]$/.test(name)) return name;
      let m = /^uni([0-9A-Fa-f]{4})/.exec(name) || /^u([0-9A-Fa-f]{4,6})$/.exec(name);
      if (m) { const cp = parseInt(m[1], 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : null; }
      m = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron)$/.exec(name);
      if (m) return (m[1] + ACCENTS[m[2]]).normalize("NFC");
      return null;
    }
    const STD = { sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"], serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"], mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"] };
    const stdName = (fam, bold, italic) => (STD[fam] || STD.sans)[(bold ? 1 : 0) + (italic ? 2 : 0)];
    const bytesInt = (b) => { let v = 0; for (const x of b) v = v * 256 + x; return v; };
    function utf16(b) {
      if (b.length === 1) return String.fromCharCode(b[0]);
      let s = "";
      for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
      return s;
    }
    function parseCMap(data) {
      const lx = new (I().Lexer)(data, 0);
      const map = new Map(), spaces = [];
      let stack = [], n = 0;
      for (let guard = 0; guard < 3000000; guard++) {
        const t = lx.next();
        if (t.t === "eof") break;
        if (t.t === "kw") {
          if (t.v === "endcodespacerange") {
            for (let i = 0; i + 1 < stack.length; i += 2) { const a = stack[i], b = stack[i + 1]; if (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.length >= 1 && a.length <= 4) spaces.push({ len: a.length, lo: a, hi: b }); }
          } else if (t.v === "endbfchar") {
            for (let i = 0; i + 1 < stack.length; i += 2) { const a = stack[i], b = stack[i + 1]; if (a instanceof Uint8Array && n++ < LIM.cmap) map.set(bytesInt(a) + a.length * 0x100000000, b instanceof Uint8Array ? utf16(b) : typeof b === "string" ? glyphChar(b) || "" : ""); }
          } else if (t.v === "endbfrange") {
            for (let i = 0; i + 2 < stack.length; i += 3) {
              const a = stack[i], b = stack[i + 1], dst = stack[i + 2];
              if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) continue;
              const lo = bytesInt(a), hi = bytesInt(b);
              if (hi < lo || hi - lo > 65535 || (n += hi - lo + 1) > LIM.cmap) continue;
              for (let c = lo; c <= hi; c++) {
                const key = c + a.length * 0x100000000;
                if (Array.isArray(dst)) { const d = dst[c - lo]; if (d instanceof Uint8Array) map.set(key, utf16(d)); }
                else if (dst instanceof Uint8Array && dst.length) {
                  const base = dst.slice();
                  let carry = c - lo;
                  for (let k = base.length - 1; k >= 0 && carry; k--) { const s2 = base[k] + carry; base[k] = s2 & 255; carry = Math.floor(s2 / 256); }
                  map.set(key, utf16(base));
                }
              }
            }
          }
          if (t.v.startsWith("begin") || t.v.startsWith("end")) stack = [];
          continue;
        }
        if (t.t === "str" || t.t === "name" || t.t === "num") stack.push(t.v);
        else if (t.t === "[") { const arr = []; for (let g = 0; g < 70000; g++) { const x = lx.next(); if (x.t === "]" || x.t === "eof") break; if (x.t === "str") arr.push(x.v); } stack.push(arr); }
        if (stack.length > 200000) stack = [];
      }
      return { map, spaces };
    }
    const cleanBase = (s) => String(s || "").replace(/^[A-Z]{6}\+/, "").replace(/-Identity-[HV]$/, "");
    /** Which glyphs of an embedded TrueType font have an outline: (glyph id) => boolean, or null when it cannot be read. */
    async function glyfTable(doc, stm, budget) {
      try {
        const d = await I().decodeStream(doc, stm, budget);
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength), t = {};
        for (let i = 0, n = Math.min(64, v.getUint16(4)); i < n; i++) t[String.fromCharCode(...d.subarray(12 + i * 16, 16 + i * 16))] = v.getUint32(20 + i * 16);
        if (t.loca === undefined || t.head === undefined || t.maxp === undefined) return null;
        const long = v.getInt16(t.head + 50) === 1, n = v.getUint16(t.maxp + 4), loca = t.loca;
        const at = (g) => (long ? v.getUint32(loca + g * 4) : v.getUint16(loca + g * 2) * 2);
        return (g) => { try { return g < n && at(g + 1) > at(g); } catch { return false; } };
      } catch { return null; }
    }
    async function makeFont(doc, ref, budget) {
      const C = I(), R = (v) => doc.resolve(v);
      const font = R(ref);
      const f = { base: "", type: "", twoByte: false, widths: null, first: 0, dw: 1000, cidW: null, map: null, spaces: [], diffs: null, mac: false, scale: 0.001, family: "sans", bold: false, italic: false, embedded: false };
      if (!(font instanceof C.PdfDict)) return f;
      const sub = R(font.get("Subtype"));
      f.type = sub instanceof C.PdfName ? sub.v : "";
      const base = R(font.get("BaseFont"));
      f.base = cleanBase(base instanceof C.PdfName ? base.v : "");
      let desc = R(font.get("FontDescriptor"));
      if (f.type === "Type0") {
        f.twoByte = true;
        const en = R(font.get("Encoding"));
        f.vertical = en instanceof C.PdfName && /-V$/.test(en.v);
        const dfs = R(font.get("DescendantFonts"));
        const df = Array.isArray(dfs) ? R(dfs[0]) : null;
        if (df instanceof C.PdfDict) {
          desc = R(df.get("FontDescriptor"));
          f.gidMap = R(df.get("CIDToGIDMap")) instanceof C.PdfStream;
          const dw = R(df.get("DW"));
          if (isNum(dw)) f.dw = dw;
          const W = R(df.get("W"));
          if (Array.isArray(W)) {
            f.cidW = new Map();
            for (let i = 0; i < W.length && f.cidW.size < 70000;) {
              const a = R(W[i]), b = R(W[i + 1]);
              if (isNum(a) && Array.isArray(b)) { b.slice(0, 70000).forEach((x, k) => { const v = R(x); if (isNum(v)) f.cidW.set(a + k, v); }); i += 2; }
              else if (isNum(a) && isNum(b)) { const v = R(W[i + 2]); if (isNum(v) && b >= a && b - a < 70000) for (let c = a; c <= b; c++) f.cidW.set(c, v); i += 3; }
              else break;
            }
          }
        }
      } else {
        const ws = R(font.get("Widths"));
        const fc = R(font.get("FirstChar"));
        if (Array.isArray(ws)) { f.widths = ws.slice(0, 4096).map((x) => { const v = R(x); return isNum(v) ? v : 0; }); f.first = isNum(fc) ? fc : 0; }
        if (f.type === "Type3") { const fm = R(font.get("FontMatrix")); const a = Array.isArray(fm) ? R(fm[0]) : null; f.scale = isNum(a) && Math.abs(a) < 10 ? Math.abs(a) : 0.001; }
        const enc = R(font.get("Encoding"));
        const benc = enc instanceof C.PdfDict ? R(enc.get("BaseEncoding")) : enc;
        if (benc instanceof C.PdfName && benc.v === "MacRomanEncoding") f.mac = true;
        if (enc instanceof C.PdfDict) {
          const diffs = R(enc.get("Differences"));
          if (Array.isArray(diffs)) {
            f.diffs = new Map();
            let code = 0;
            for (const x of diffs.slice(0, 4096)) { const v = R(x); if (isNum(v)) code = v; else if (v instanceof C.PdfName) { const ch = glyphChar(v.v); if (ch !== null) f.diffs.set(code, ch); code++; } }
          }
        }
      }
      const tu = R(font.get("ToUnicode"));
      if (tu instanceof C.PdfStream) {
        try { const d = await C.decodeStream(doc, tu, budget); if (d && d.length < 4 << 20) { const cm = parseCMap(d); f.map = cm.map; f.spaces = cm.spaces; } } catch { /* unreadable map: fall back to the encoding */ }
      }
      if (f.type !== "Type0") f.spaces = [];
      else if (f.spaces.length) f.twoByte = f.spaces.every((s2) => s2.len === 2);
      let flags = 0, weight = 0, angle = 0;
      if (desc instanceof C.PdfDict) {
        flags = Number(R(desc.get("Flags"))) || 0; weight = Number(R(desc.get("FontWeight"))) || 0; angle = Number(R(desc.get("ItalicAngle"))) || 0;
        f.embedded = ["FontFile", "FontFile2", "FontFile3"].some((k) => desc.has(k));
        if (f.type === "Type0" && desc.has("FontFile2") && !f.gidMap) f.outlines = await glyfTable(doc, R(desc.get("FontFile2")), budget);
      }
      const ws = f.cidW ? [...f.cidW.values()] : f.widths || [], used = new Set(ws.filter((v) => v > 0));
      const fixed = (used.size === 1 && ws.filter((v) => v > 0).length > 3) || (f.type === "Type0" && f.dw > 0 && f.dw !== 1000 && ws.every((v) => v === f.dw));
      const nm = f.base;
      f.family = /courier|mono|monaco|consol|menlo|typewriter/i.test(nm) || flags & 1 || (fixed && !/sans|serif|arial|helvetica|times/i.test(nm)) ? "mono"
        : /sans|arial|helvetica|verdana|calibri|segoe|roboto|inter|gothic/i.test(nm) ? "sans"
          : /times|serif|georgia|garamond|roman|minion|cambria|palatino|book|baskerville|caslon|didot|bodoni/i.test(nm) || flags & 2 ? "serif" : "sans";
      f.bold = /bold|black|heavy|semibold|demi/i.test(nm) || weight >= 600 || Boolean(flags & 262144);
      f.italic = /italic|oblique|kursiv/i.test(nm) || Boolean(flags & 64) || (angle !== 0 && Math.abs(angle) < 45);
      return f;
    }
    function decodeShow(font, bytes) {
      const out = [];
      const sp = font.spaces;
      for (let i = 0; i < bytes.length && out.length < 100000;) {
        let len = font.twoByte ? 2 : 1;
        if (sp.length && !font.twoByte) {
          len = 1;
          for (let Ln = 1; Ln <= 4; Ln++) {
            if (i + Ln > bytes.length) break;
            let hit = false;
            for (const s2 of sp) { if (s2.len !== Ln) continue; let ok = true; for (let k = 0; k < Ln; k++) if (bytes[i + k] < s2.lo[k] || bytes[i + k] > s2.hi[k]) { ok = false; break; } if (ok) { hit = true; break; } }
            if (hit) { len = Ln; break; }
          }
        }
        if (i + len > bytes.length) len = bytes.length - i;
        const code = bytesInt(bytes.subarray(i, i + len));
        let ch;
        if (font.map) {
          ch = font.map.get(code + len * 0x100000000);
          if (ch === undefined && font.type !== "Type0") ch = font.map.get(code + 2 * 0x100000000);
        }
        if (ch === undefined) ch = font.twoByte ? "" : font.diffs && font.diffs.has(code) ? font.diffs.get(code) : font.mac ? macByte(code) : winByte(code);
        out.push({ ch: String(ch).replace(/[\u0000-\u0008\u000b-\u001f]/g, ""), code, len });
        i += len;
      }
      return out;
    }
    const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
    // the other standard fonts, codes 32 to 126
    const STDW = {
      "Helvetica-Bold": "278 333 474 556 556 889 722 278 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 278 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584",
      "Times-Roman": "250 333 408 500 500 833 778 333 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541",
      "Times-Bold": "250 333 555 500 500 1000 833 333 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520",
      "Times-Italic": "250 333 420 500 500 833 778 333 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541",
      "Times-BoldItalic": "250 389 555 500 500 833 778 333 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832 667 667 667 722 667 667 722 778 389 500 667 611 889 722 722 611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500 333 500 500 444 500 444 333 500 556 278 278 500 278 778 556 500 500 500 389 389 278 556 444 667 500 444 389 348 220 348 570",
    };
    /** The width of a WinAnsi byte in a standard font, in ems. An accented letter is as wide as its plain one. */
    function stdW(name, byte) {
      if (/^Courier/.test(name)) return 0.6;
      if (typeof STDW[name] === "string") STDW[name] = STDW[name].split(" ").map(Number);
      const t = STDW[name] || HELV;
      if (byte > 126) { const c = winByte(byte), b = c.normalize("NFD").charCodeAt(0); if (b >= 32 && b <= 126) return t[b - 32] / 1000; const o = { "–": 500, "—": 1000, "…": 1000, "‘": 222, "’": 222, "“": 333, "”": 333, "•": 350, "\u00a0": t[0] }[c]; return (o || 556) / 1000; }
      return (t[byte - 32] || 0) / 1000;
    }
    function glyphW(font, code, len) {
      if (font.twoByte || len > 1) return ((font.cidW && font.cidW.has(code) ? font.cidW.get(code) : font.dw) || 0) / 1000;
      if (font.widths) { const v = font.widths[code - font.first]; return (isNum(v) && v > 0 ? v : font.type === "Type3" ? 0 : 500) * font.scale; }
      return code >= 32 ? stdW(stdName(font.family, font.bold, font.italic), code) : 0;
    }
    function cmykRgb(c, m, y, k) { return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]; }

    /** One page: {data (its content, decoded and joined), runs, crop, rotate}. */
    async function analyze(doc, page) {
      const C = I(), R = (v) => doc.resolve(v);
      const budget = { left: 96 << 20 };
      const contentsV = R(page.dict.get("Contents"));
      const streams = Array.isArray(contentsV) ? contentsV.slice(0, 2000).map(R) : [contentsV];
      const parts = [];
      let total = 0;
      for (const st of streams) {
        if (!(st instanceof C.PdfStream)) continue;
        let d = null;
        try { d = await C.decodeStream(doc, st, budget); } catch { d = null; }
        if (!d) continue;
        total += d.length + 1;
        if (total > LIM.content) throw Object.assign(new Error("The page content is too large to read here."), { code: "E-PDFED-CONTENT-LIMIT" });
        parts.push(d, Uint8Array.of(10));
      }
      const data = new Uint8Array(total);
      { let o = 0; for (const p of parts) { data.set(p, o); o += p.length; } }
      const fonts = new Map();
      const runs = [];
      let glyphCount = 0, opCount = 0, truncated = false;
      async function getFont(res, name) {
        const fd = res instanceof C.PdfDict ? R(res.get("Font")) : null;
        const fv = fd instanceof C.PdfDict ? fd.get(name) : undefined;
        const key = fv instanceof C.PdfRef ? `r${fv.num}` : `n${name}`;
        if (fonts.has(key)) return fonts.get(key);
        if (fonts.size >= LIM.fonts) return null;
        const f = await makeFont(doc, fv, budget);
        f.key = key;
        fonts.set(key, f);
        return f;
      }
      /** How many numbers a named colour space takes, for the preview: 1, 3 or 4, or 0 when it is not a plain one. */
      const spaceOf = (res, name) => {
        const cd = res instanceof C.PdfDict ? R(res.get("ColorSpace")) : null, v = cd instanceof C.PdfDict ? R(cd.get(name)) : null;
        const kind = Array.isArray(v) ? R(v[0]) : v;
        if (!(kind instanceof C.PdfName)) return 0;
        if (kind.v === "ICCBased") { const x = R(v[1]); const n = x instanceof C.PdfStream ? R(x.dict.get("N")) : 0; return [1, 3, 4].includes(n) ? n : 0; }
        return { DeviceGray: 1, CalGray: 1, DeviceRGB: 3, CalRGB: 3, DeviceCMYK: 4 }[kind.v] || 0;
      };
      const forms = new Map(); // chain key ("/12/40": form XObject object numbers from the page down) -> {num, name, data, dict, res, parent, dup}
      const images = [];
      async function run(bytes, res, ctm0, depth, inForm, seen, chain, mc0) {
        if (depth > LIM.depth) return;
        const lx = new C.Lexer(bytes, 0);
        let st = { ctm: ctm0.slice(), fill: [0, 0, 0], fcs: 1, font: null, fname: "", fs: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, tr: 0 };
        const stack = [];
        let tm = [1, 0, 0, 1, 0, 0], tlm = tm.slice();
        let ops = [], opStart = -1;
        const mc = [...(mc0 || [])]; // open marked content: null, or {chain, s, e, tag, dict} when it carries its own copy of the text
        const num = (i) => (isNum(ops[ops.length - i]) ? ops[ops.length - i] : 0);
        const show = (items, kind, s0, e0, extra) => {
          if (!st.font || runs.length >= LIM.runs || glyphCount >= LIM.glyphs) { if (runs.length >= LIM.runs || glyphCount >= LIM.glyphs) truncated = true; return; }
          const f = st.font, fs = st.fs, th = st.th;
          const gm = (t) => mul([fs * th, 0, 0, fs, 0, st.rise], mul(t, st.ctm));
          const m0 = gm(tm);
          if (!m0.every(Number.isFinite) || Math.abs(fs) > 1e5) return;
          const gl = [];
          let adv = 0;
          for (const it of items) {
            if (isNum(it)) { const dx = (-it / 1000) * fs * th; tm = mul([1, 0, 0, 1, dx, 0], tm); adv += dx; continue; }
            if (!(it instanceof Uint8Array)) continue;
            for (const g of decodeShow(f, it)) {
              const m = gm(tm);
              const w = glyphW(f, g.code, g.len);
              const dx = (w * fs + st.tc + (g.len === 1 && g.code === 32 ? st.tw : 0)) * th;
              const o = [m[4], m[5]];
              tm = mul([1, 0, 0, 1, dx, 0], tm);
              adv += dx;
              const e = gm(tm);
              gl.push({ ch: g.ch, code: g.code, len: g.len, o, e: [e[4], e[5]], w });
              glyphCount++;
            }
          }
          if (!gl.length) return;
          runs.push({ i: runs.length, kind, s: s0, e: e0, m: m0, up: [m0[2], m0[3]], size: Math.hypot(m0[2], m0[3]), adv, fs, th, tc: st.tc, tw: st.tw, font: f, fname: st.fname, tr: st.tr, fill: st.fill.slice(), inForm, chain, mc: mc.filter(Boolean), glyphs: gl, text: gl.map((g) => g.ch).join(""), extra });
        };
        for (let guard = 0; guard < 50000000; guard++) {
          lx.skipWs();
          const at = lx.pos;
          const t = lx.next();
          if (t.t === "eof") break;
          if (t.t !== "kw") {
            if (opStart < 0) opStart = at;
            if (t.t === "[") {
              const arr = [];
              for (let g = 0; g < 100000; g++) {
                const before = lx.pos;
                const x = lx.next();
                if (x.t === "]" || x.t === "eof") break;
                if (x.t === "kw") { lx.pos = before; break; } // an unclosed array: the operator after it still counts
                if (x.t === "str" || x.t === "num") arr.push(x.v);
              }
              ops.push(arr);
            } else if (t.t === "<<") {
              const from = at;
              let dpt = 1;
              for (let g = 0; g < 100000 && dpt > 0; g++) {
                const before = lx.pos;
                const x = lx.next();
                if (x.t === "eof") break;
                if (x.t === "kw" && !/^(true|false|null)$/.test(x.v)) { lx.pos = before; break; } // unclosed: stop at the next operator
                if (x.t === "<<") dpt++; else if (x.t === ">>") dpt--;
              }
              ops.push({ from, to: lx.pos });
            } else if (t.t === "str" || t.t === "num" || t.t === "name") ops.push(t.t === "name" ? new C.PdfName(t.v) : t.v);
            if (ops.length > 4096) ops.splice(0, ops.length - 64);
            continue;
          }
          if (++opCount > LIM.ops) { truncated = true; break; }
          const s0 = opStart < 0 ? at : opStart, e0 = lx.pos;
          const op = t.v;
          switch (op) {
            case "BI": {
              let it = lx.next();
              for (let g = 0; g < 10000 && it.t !== "eof" && !(it.t === "kw" && it.v === "ID"); g++) it = lx.next();
              let p = lx.pos + 1;
              for (let g = 0; g < 100000; g++) {
                let ei = -1;
                for (let k = p; k + 1 < bytes.length; k++) if (bytes[k] === 69 && bytes[k + 1] === 73) { ei = k; break; }
                if (ei < 0) { lx.pos = bytes.length; break; }
                const before = bytes[ei - 1], after = bytes[ei + 2];
                if ((before === 32 || before === 10 || before === 13 || before === 9) && (after === undefined || after === 32 || after === 10 || after === 13 || after === 9 || after === 47 || after === 81)) { lx.pos = ei + 2; break; }
                p = ei + 2;
              }
              break;
            }
            case "q": if (stack.length < 256) stack.push({ ...st, ctm: st.ctm.slice(), fill: st.fill.slice() }); break;
            case "Q": if (stack.length) st = stack.pop(); break;
            case "cm": if (ops.length >= 6) st.ctm = mul([num(6), num(5), num(4), num(3), num(2), num(1)], st.ctm); break;
            case "BT": tm = [1, 0, 0, 1, 0, 0]; tlm = tm.slice(); break;
            case "Tf": { const nm = ops[ops.length - 2]; st.fs = num(1); if (nm instanceof C.PdfName) { st.font = await getFont(res, nm.v); st.fname = nm.v; } break; }
            case "Tc": st.tc = num(1); break;
            case "Tw": st.tw = num(1); break;
            case "Tz": st.th = num(1) / 100; break;
            case "TL": st.tl = num(1); break;
            case "Ts": st.rise = num(1); break;
            case "Tr": st.tr = num(1); break;
            case "Td": tlm = mul([1, 0, 0, 1, num(2), num(1)], tlm); tm = tlm.slice(); break;
            case "TD": st.tl = -num(1); tlm = mul([1, 0, 0, 1, num(2), num(1)], tlm); tm = tlm.slice(); break;
            case "Tm": if (ops.length >= 6) { tlm = [num(6), num(5), num(4), num(3), num(2), num(1)]; tm = tlm.slice(); } break;
            case "T*": tlm = mul([1, 0, 0, 1, 0, -st.tl], tlm); tm = tlm.slice(); break;
            case "Tj": { const v = ops[ops.length - 1]; if (v instanceof Uint8Array) show([v], "Tj", s0, e0); break; }
            case "'": { tlm = mul([1, 0, 0, 1, 0, -st.tl], tlm); tm = tlm.slice(); const v = ops[ops.length - 1]; if (v instanceof Uint8Array) show([v], "'", s0, e0); break; }
            case "\"": { st.tw = num(3); st.tc = num(2); tlm = mul([1, 0, 0, 1, 0, -st.tl], tlm); tm = tlm.slice(); const v = ops[ops.length - 1]; if (v instanceof Uint8Array) show([v], "\"", s0, e0, { aw: st.tw, ac: st.tc }); break; }
            case "TJ": { const v = ops[ops.length - 1]; if (Array.isArray(v)) show(v, "TJ", s0, e0); break; }
            case "g": st.fill = [num(1), num(1), num(1)]; break;
            case "rg": st.fill = [num(3), num(2), num(1)]; break;
            case "k": st.fill = cmykRgb(num(4), num(3), num(2), num(1)); break;
            case "BMC": if (mc.length < 512) mc.push(null); break;
            case "EMC": mc.pop(); break;
            case "BDC": {
              const tag = ops[ops.length - 2], v = ops[ops.length - 1];
              let d = null;
              try {
                if (v instanceof C.PdfName) { const pr = res instanceof C.PdfDict ? R(res.get("Properties")) : null; d = pr instanceof C.PdfDict ? R(pr.get(v.v)) : null; }
                else if (v && v.to) d = C.parseValue(new C.Lexer(bytes.subarray(v.from, v.to), 0), 0);
              } catch { d = null; }
              if (mc.length < 512) mc.push(d instanceof C.PdfDict && (d.has("ActualText") || d.has("E")) && tag instanceof C.PdfName ? { chain, s: s0, e: e0, tag: tag.v, dict: d } : null);
              break;
            }
            case "cs": { const v = ops[ops.length - 1]; st.fcs = v instanceof C.PdfName ? ({ DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4 }[v.v] || spaceOf(res, v.v)) : 0; st.fill = [0, 0, 0]; break; }
            case "sc": case "scn": {
              const nums = ops.filter(isNum);
              if (st.fcs === 1 && nums.length >= 1) st.fill = [num(1), num(1), num(1)];
              else if (st.fcs === 3 && nums.length >= 3) st.fill = [num(3), num(2), num(1)];
              else if (st.fcs === 4 && nums.length >= 4) st.fill = cmykRgb(num(4), num(3), num(2), num(1));
              break;
            }
            case "Do": {
              const nm = ops[ops.length - 1];
              const xo = res instanceof C.PdfDict ? R(res.get("XObject")) : null;
              const ref = xo instanceof C.PdfDict && nm instanceof C.PdfName ? xo.get(nm.v) : null;
              const key = ref instanceof C.PdfRef ? ref.num : null;
              const x = R(ref);
              const sub = x instanceof C.PdfStream ? R(x.dict.get("Subtype")) : null;
              if (images.length >= LIM.images) truncated = true;
              else if (sub instanceof C.PdfName && sub.v === "Image" && nm instanceof C.PdfName) {
                const iw = R(x.dict.get("Width")), ih = R(x.dict.get("Height"));
                const m = st.ctm;
                if (m.every(Number.isFinite) && Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-6) images.push({ i: images.length, s: s0, e: e0, name: nm.v, num: key, ctm: m.slice(), chain, inForm, w: isNum(iw) ? iw : 0, h: isNum(ih) ? ih : 0 });
              }
              if (sub instanceof C.PdfName && sub.v === "Form" && !(key !== null && seen.has(key))) {
                let fd = null;
                try { fd = await C.decodeStream(doc, x, budget); } catch { fd = null; }
                if (fd && fd.length <= LIM.content) {
                  const mt = R(x.dict.get("Matrix"));
                  const fm = Array.isArray(mt) && mt.length === 6 && mt.every((v) => isNum(R(v))) ? mt.map(R) : [1, 0, 0, 1, 0, 0];
                  const fres = R(x.dict.get("Resources"));
                  if (key !== null) seen.add(key);
                  const ck = `${chain}/${key === null ? "x" : key}`;
                  const effRes = fres instanceof C.PdfDict ? fres : res;
                  if (forms.has(ck)) forms.get(ck).dup = true;
                  else if (forms.size < LIM.forms) forms.set(ck, { num: key, ref: ref instanceof C.PdfRef ? ref : null, name: nm instanceof C.PdfName ? nm.v : "", data: fd, dict: x.dict, res: effRes, parent: chain, dup: key === null || !(nm instanceof C.PdfName) });
                  await run(fd, effRes, mul(fm, st.ctm), depth + 1, true, seen, forms.has(ck) ? ck : `${ck}!`, mc);
                  if (key !== null) seen.delete(key);
                }
              }
              break;
            }
            default: break;
          }
          ops = [];
          opStart = -1;
        }
      }
      const res0 = R(page.dict.has("Resources") ? page.dict.get("Resources") : page.inh.Resources);
      await run(data, res0, [1, 0, 0, 1, 0, 0], 0, false, new Set(), "");
      // a form drawn twice on the page (or under one that is) cannot be changed for one place only: leave it alone
      const dupChain = (ck) => { if (!ck) return false; if (ck.endsWith("!")) return true; for (let c = ck; c; c = c.slice(0, c.lastIndexOf("/"))) { const f = forms.get(c); if (!f || f.dup) return true; } return false; };
      for (const r of runs) r.dup = dupChain(r.chain);
      for (const im of images) im.dup = dupChain(im.chain);
      return { data, runs, res: res0, truncated, forms, images };
    }

    /** Runs grouped into visual lines (same direction and baseline, no wide gap), each with its text and glyph boxes. */
    function toLines(runs) {
      const lines = [];
      const items = runs.filter((r) => r.size > 0.2 && r.tr !== 3 && r.tr !== 7).map((r) => {
        const L0 = Math.hypot(r.m[0], r.m[1]) || 1;
        const u = [r.m[0] / L0, r.m[1] / L0];
        const nrm = [-u[1], u[0]];
        const o = r.glyphs[0].o;
        return { r, u, along: o[0] * u[0] + o[1] * u[1], perp: o[0] * nrm[0] + o[1] * nrm[1], ang: Math.round(Math.atan2(u[1], u[0]) * 180 / Math.PI) };
      });
      items.sort((a, b) => a.ang - b.ang || a.perp - b.perp || a.along - b.along);
      // bands of one baseline
      const bands = [];
      for (const it of items) {
        const b = bands.find((x) => x.ang === it.ang && Math.abs(x.perp - it.perp) < Math.max(0.5, 0.3 * Math.min(x.size, it.r.size)));
        if (b) b.items.push(it); else bands.push({ ang: it.ang, perp: it.perp, size: it.r.size, items: [it] });
        if (bands.length > 20000) break;
      }
      for (const b of bands) {
        b.items.sort((x, y) => x.along - y.along);
        let cur = null, lastEnd = -Infinity;
        for (const it of b.items) {
          const g0 = it.r.glyphs, startA = it.along;
          const sz = Math.max(it.r.size, cur ? cur.size : 0);
          // the same words drawn again on top (a fake bold, a shadow): one line, changed together
          if (cur && cur.runs.some((r) => r.text === it.r.text && Math.hypot(r.glyphs[0].o[0] - g0[0].o[0], r.glyphs[0].o[1] - g0[0].o[1]) < 0.15 * sz)) continue;
          // spaces at the end of a run do not count: a column or a table cell ends where its last letter does
          let k = g0.length - 1;
          while (k >= 0 && !g0[k].ch.trim()) k--;
          const endA = k < 0 ? startA : g0[k].e[0] * it.u[0] + g0[k].e[1] * it.u[1];
          if (!cur || startA - lastEnd > sz || startA < lastEnd - 3 * sz) { cur = { runs: [], u: it.u, size: it.r.size }; lines.push(cur); lastEnd = -Infinity; }
          cur.runs.push(it.r);
          cur.size = Math.max(cur.size, it.r.size);
          lastEnd = Math.max(lastEnd, endA);
        }
      }
      for (const ln of lines) {
        ln.chars = charsOf(ln.runs);
        ln.text = textOf(ln.chars);
        const r0 = ln.runs[0];
        ln.m = r0.m;
        ln.font = r0.font;
        ln.fill = r0.fill;
        // why a line cannot be changed: its letters are unknown, it is read right to left or downwards, or it is drawn in several places at once
        ln.why = !ln.text.trim() ? (ln.chars.some((c) => !c.ch) ? "letters" : "empty") : RTL.test(ln.text) ? "rtl" : ln.runs.some((r) => r.font.vertical) ? "vertical" : ln.runs.some((r) => r.dup) ? "shared" : ln.runs.some((r) => !r.fs || !r.th) || ln.runs.length > 400 ? "odd" : "";
        ln.editable = !ln.why;
        ln.inForm = ln.runs.some((r) => r.inForm);
      }
      return lines.filter((l) => l.chars.length);
    }
    const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
    /** The letters of a line's runs, in order, with a space where there is only a gap: {ch, o, e, up, r, gi | gap}. */
    function charsOf(runs) {
      const m = runs[0].m, L0 = Math.hypot(m[0], m[1]) || 1, u = [m[0] / L0, m[1] / L0];
      const chars = [];
      let prevEnd = null;
      for (const r of runs) {
        r.glyphs.forEach((g, gi) => {
          if (prevEnd) {
            const gap = (g.o[0] - prevEnd[0]) * u[0] + (g.o[1] - prevEnd[1]) * u[1];
            const last = chars[chars.length - 1];
            if (gap > 0.18 * r.size && last && !/\s/.test(last.ch) && !/^\s/.test(g.ch)) chars.push({ ch: " ", o: prevEnd, e: g.o, up: r.up, r, gap: true });
          }
          chars.push({ ch: g.ch, o: g.o, e: g.e, up: r.up, r, gi });
          prevEnd = g.e;
        });
      }
      return chars;
    }
    const textOf = (chars) => chars.map((c) => c.ch).join("").replace(/\s+$/, "");
    /** A quad (user space) around glyphs a..b of a line, as [x,y] corners. */
    function quad(chars, a, b) {
      const c0 = chars[a], c1 = chars[b];
      const up = c0.up;
      const lo = -0.24, hi = 0.86;
      return [[c0.o[0] + up[0] * lo, c0.o[1] + up[1] * lo], [c1.e[0] + up[0] * lo, c1.e[1] + up[1] * lo], [c1.e[0] + up[0] * hi, c1.e[1] + up[1] * hi], [c0.o[0] + up[0] * hi, c0.o[1] + up[1] * hi]];
    }

    /* ---------------------------------------------------------------- reading, cached per file */
    const docs = new WeakMap();
    function docOf(bytes) {
      let d = docs.get(bytes);
      if (!d) { d = { p: I().openDoc(bytes), pages: new Map() }; docs.set(bytes, d); }
      return d;
    }
    /** {lines, crop, rotate, truncated} for page idx of a PDF (cached). Rejects on a damaged page; callers treat that as "no text". */
    function pageLines(bytes, idx) {
      const d = docOf(bytes);
      if (!d.pages.has(idx)) {
        d.pages.set(idx, d.p.then(async (doc) => {
          const pg = doc.pages()[idx];
          if (!pg) throw new Error("no such page");
          const a = await analyze(doc, pg);
          return { lines: toLines(a.runs), runs: a.runs, images: a.images.filter((im) => !im.dup), truncated: a.truncated, geo: pageGeo(doc, pg) };
        }));
      }
      return d.pages.get(idx);
    }
    function pageGeo(doc, pg) {
      const R = (v) => doc.resolve(v);
      const box = (k) => {
        const b = R(pg.dict.has(k) ? pg.dict.get(k) : pg.inh[k]);
        if (!Array.isArray(b) || b.length < 4) return null;
        const n = b.slice(0, 4).map((x) => Number(R(x)));
        if (!n.every(Number.isFinite)) return null;
        return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
      };
      const media = box("MediaBox") || [0, 0, 612, 792];
      const crop = box("CropBox") || media;
      const r = Number(R(pg.dict.has("Rotate") ? pg.dict.get("Rotate") : pg.inh.Rotate)) || 0;
      return { media, crop, rotate: (((Math.round(r / 90) * 90) % 360) + 360) % 360 };
    }
    /** User space → the editor's page coordinates (points from the top-left of the page as shown, after both turns). */
    function viewMap(geo, rot) {
      const [x0, y0, x1, y1] = geo.crop;
      const W0 = x1 - x0, H0 = y1 - y0;
      return ([ux, uy]) => {
        let vx, vy, W, H;
        if (geo.rotate === 90) { vx = uy - y0; vy = x1 - ux; W = H0; H = W0; }
        else if (geo.rotate === 180) { vx = x1 - ux; vy = y1 - uy; W = W0; H = H0; }
        else if (geo.rotate === 270) { vx = y1 - uy; vy = ux - x0; W = H0; H = W0; }
        else { vx = ux - x0; vy = uy - y0; W = W0; H = H0; }
        let pt = [vx, H - vy], bw = W, bh = H;
        for (let t = 0; t < ((rot || 0) / 90) % 4; t++) { pt = [bh - pt[1], pt[0]]; [bw, bh] = [bh, bw]; }
        return pt;
      };
    }

    /* ---------------------------------------------------------------- writing: an incremental update */
    const fmtN = (n) => { if (!Number.isFinite(n)) return "0"; if (Number.isInteger(n)) return String(n); let s2 = n.toFixed(5).replace(/0+$/, "").replace(/\.$/, ""); if (s2 === "-0" || s2 === "") s2 = "0"; return s2; };
    function fmtName(v) {
      let s2 = "/";
      for (let i = 0; i < v.length; i++) { const c = v.charCodeAt(i) & 0xff; s2 += c < 0x21 || c > 0x7e || "()<>[]{}/%#".includes(String.fromCharCode(c)) ? "#" + c.toString(16).padStart(2, "0") : String.fromCharCode(c); }
      return s2;
    }
    const hex = (b) => { let s2 = "<"; for (const x of b) s2 += x.toString(16).padStart(2, "0"); return s2 + ">"; };
    function ser(v, depth) {
      const C = I();
      if (depth > 60) throw new Error("nested too deeply");
      if (v === null || v === undefined) return "null";
      if (typeof v === "boolean") return v ? "true" : "false";
      if (typeof v === "number") return fmtN(v);
      if (v instanceof C.PdfName) return fmtName(v.v);
      if (v instanceof C.PdfRef) return `${v.num} ${v.gen} R`;
      if (v instanceof C.PdfString) return hex(v.bytes);
      if (Array.isArray(v)) return "[" + v.map((x) => ser(x, depth + 1)).join(" ") + "]";
      if (v instanceof C.PdfDict) { let s2 = "<<"; for (const [k, x] of v.map) s2 += fmtName(k) + " " + ser(x, depth + 1) + "\n"; return s2 + ">>"; }
      return "null";
    }
    const latin1 = (s2) => { const u = new Uint8Array(s2.length); for (let i = 0; i < s2.length; i++) u[i] = s2.charCodeAt(i) & 0xff; return u; };
    async function zlib(u8) {
      if (typeof CompressionStream !== "function") return null;
      const cs = new CompressionStream("deflate");
      const out = new Response(new Blob([u8]).stream().pipeThrough(cs)).arrayBuffer();
      return new Uint8Array(await out);
    }
    function lastStartXref(b) {
      for (let i = b.length - 9; i >= Math.max(0, b.length - 4096); i--) {
        if (b[i] === 115 && String.fromCharCode(...b.subarray(i, i + 9)) === "startxref") { const m = /^\s*(\d+)/.exec(String.fromCharCode(...b.subarray(i + 9, Math.min(b.length, i + 40)))); return m ? Number(m[1]) : null; }
      }
      return null;
    }
    /** Letters → glyph codes of a run's font: what the page draws with it, then what the font says it holds. */
    function codesOf(f, runs) {
      if (f.rev) return f.rev;
      const rev = new Map();
      const add = (ch, code, len) => { if (ch && !rev.has(ch)) rev.set(ch, { code, len, w: glyphW(f, code, len) }); };
      for (const r of runs) if (r.font === f) for (const g of r.glyphs) add(g.ch, g.code, g.len);
      if (f.type === "Type0") {
        // only codes the subset has a width for (and an outline, where that can be checked): a map may list more than the font holds
        if (f.map) for (const [k, ch] of f.map) { const len = Math.floor(k / 0x100000000), code = k % 0x100000000; if ((f.cidW ? f.cidW.has(code) : Boolean(f.outlines)) && (!ch.trim() || !f.outlines || f.outlines(code))) add(ch, code, len); }
      } else if (f.type !== "Type3") {
        const std = !f.embedded && !f.diffs && !f.mac && !f.map; // the reader draws it from its own copy of the font: any WinAnsi letter works
        for (let c = 32; c < 256; c++) {
          if (!std && !(f.widths && f.widths[c - f.first] > 0)) continue;
          if (f.embedded && f.map && !f.map.has(c + 0x100000000) && !f.map.has(c + 2 * 0x100000000)) continue;
          const g = decodeShow(f, Uint8Array.of(c))[0];
          if (g && !/[\u0080-\u009f]/.test(g.ch)) add(g.ch, c, 1);
        }
      }
      f.rev = rev;
      return rev;
    }
    /** A word as glyphs of a font: [{code, len, w}], or the letters it lacks. Ligatures it has are only used when the plain letters are missing. */
    function encodeWith(rev, word) {
      const out = [], miss = [], cs = [...word];
      for (let i = 0; i < cs.length;) {
        let hit = null, n = 1;
        for (; n <= 3 && i + n <= cs.length; n++) { hit = rev.get(cs.slice(i, i + n).join("")); if (hit) break; }
        if (hit) { out.push(hit); i += n; } else { miss.push(cs[i]); i++; }
      }
      return miss.length ? { miss } : { out };
    }
    /**
     * Change a line to new text. Only the words between the common start and end change; every other glyph keeps its code
     * and its spacing, and what follows the change moves by the difference. chars: charsOf(runs). fontName(run, standard
     * font) names a font in the run's resources. Returns {ops: Map(run → its new operator), how, lost, miss, std, grow (user
     * units the line became longer)}.
     */
    function rewrite(chars, text, all, fontName) {
      const pos = [];
      let len = 0;
      for (const c of chars) { pos.push(len); len += c.ch.length; }
      pos.push(len);
      const old = textOf(chars);
      let cp = 0, cs = 0;
      const most = Math.min(old.length, text.length);
      while (cp < most && old[cp] === text[cp]) cp++;
      let i0 = 0;
      while (i0 < chars.length && pos[i0 + 1] <= cp && pos[i0] < old.length) i0++;
      cp = pos[i0];
      while (cs < most - cp && old[old.length - 1 - cs] === text[text.length - 1 - cs]) cs++;
      let i1 = chars.length;
      while (i1 > i0 && pos[i1 - 1] >= old.length - cs) i1--;
      let mid = text.slice(pos[i0], text.length - Math.max(0, old.length - pos[i1]));
      const real = (c) => c && !c.gap;
      const from = chars.slice(i0, i1).find(real) || chars.slice(0, i0).reverse().find(real) || chars.slice(i1).find(real);
      const sr = from.r, f = sr.font, rev = codesOf(f, all);
      const std = stdName(f.family, f.bold, f.italic);
      // letters the font lacks: their whole word goes to the standard font, also the part of it that was not touched
      const lacks = (w) => Boolean(encodeWith(rev, w).miss);
      const words = mid.split(/(\s+)/);
      const same = (c) => real(c) && c.r.font === f && c.ch.trim() && !/\s/.test(c.ch);
      if (words[0] && !/^\s/.test(mid) && lacks(words[0])) while (i0 > 0 && same(chars[i0 - 1])) { i0--; mid = chars[i0].ch + mid; }
      const tail = mid.split(/\s+/).pop();
      if (tail && lacks(tail)) while (i1 < chars.length && same(chars[i1])) { mid += chars[i1].ch; i1++; }

      const m = sr.m, L0 = Math.hypot(m[0], m[1]) || 1, u = [m[0] / L0, m[1] / L0], A = (o) => o[0] * u[0] + o[1] * u[1];
      const em = (r) => Math.hypot(r.m[0], r.m[1]); // one em along the line, in user units
      const per = (r) => em(r) / (r.fs * r.th); // one unit of text space
      const parts = []; // the new words: {glyphs, w} in the original font, {bytes, w} in the standard one, {w} for a gap
      const miss = new Set();
      let lost = 0, usedStd = false;
      const gapW = (() => { const g = chars.filter((c) => c.gap).map((c) => A(c.e) - A(c.o)).sort((a, b) => a - b); return g.length ? g[g.length >> 1] : 0.25 * em(sr); })();
      for (const w of mid.split(/(\s+)/)) {
        if (!w) continue;
        const e = encodeWith(rev, w);
        if (e.out) { for (const g of e.out) g.adv = (g.w * sr.fs + sr.tc + (g.len === 1 && g.code === 32 ? sr.tw : 0)) * sr.th * per(sr); parts.push({ glyphs: e.out }); } else if (!w.trim()) parts.push({ w: gapW * w.length });
        else {
          const bytes = [];
          for (const c of e.miss) if (c.trim()) miss.add(c);
          for (const c of w) { const b = toWinByte(c); if (b < 0) { lost++; bytes.push(63); } else bytes.push(b); }
          usedStd = true;
          parts.push({ bytes, w: bytes.reduce((n, b) => n + stdW(std, b), 0) * em(sr) });
        }
      }
      const width = parts.reduce((n, q) => n + (q.glyphs ? q.glyphs.reduce((a, g) => a + g.adv, 0) : q.w), 0);
      const at = i1 > i0 ? A(chars[i0].o) : i0 > 0 ? A(chars[i0 - 1].e) : A(chars[0].o);
      const grow = at + width - (i1 > i0 ? A(chars[i1 - 1].e) : at);
      const place = new Map(); // glyph → where it goes, and whether it comes after the change
      chars.forEach((c, i) => { if (!c.gap && (i < i0 || i >= i1)) place.set(c.r.glyphs[c.gi], { x: A(c.o) + (i >= i1 ? grow : 0), after: i >= i1 }); });
      const ops = new Map();
      for (const r of new Set(chars.map((c) => c.r))) {
        const one = em(r), home = A(r.glyphs[0].o), out = [];
        let pen = home, arr = [], hx = [];
        const flushHex = () => { if (hx.length) { arr.push(hex(hx)); hx = []; } };
        const flush = () => { flushHex(); if (arr.length) out.push(`[${arr.join(" ")}] TJ`); arr = []; };
        const go = (x) => { if (Math.abs(x - pen) > 0.0005 * one) { flushHex(); arr.push(fmtN(-((x - pen) / one) * 1000)); } pen = x; };
        const put = (g, adv) => { for (let k = g.len - 1; k >= 0; k--) hx.push(Math.floor(g.code / 256 ** k) & 255); pen += adv; };
        const newWords = () => {
          let x = at;
          for (const q of parts) {
            if (q.glyphs) { for (const g of q.glyphs) { go(x); put(g, g.adv); x += g.adv; } } else if (q.bytes) {
              go(x); flush();
              out.push(`${fmtName(fontName(r, std))} ${fmtN(r.fs)} Tf${r.tc ? " 0 Tc" : ""}${r.tw ? " 0 Tw" : ""} [${hex(q.bytes)}] TJ ${fmtName(r.fname)} ${fmtN(r.fs)} Tf${r.tc ? ` ${fmtN(r.tc)} Tc` : ""}${r.tw ? ` ${fmtN(r.tw)} Tw` : ""}`);
              pen += q.w; x += q.w;
            } else x += q.w;
          }
        };
        let done = r !== sr;
        for (const g of r.glyphs) {
          const p = place.get(g);
          if (!p) continue;
          if (!done && p.after) { newWords(); done = true; }
          go(p.x); put(g, A(g.e) - A(g.o));
        }
        if (!done) newWords();
        go(home + r.adv * per(r)); // the pen ends where it did, so nothing after this run moves
        flush();
        ops.set(r, `${r.kind === "'" ? "T* " : r.kind === "\"" ? `${fmtN(r.extra.aw)} Tw ${fmtN(r.extra.ac)} Tc T* ` : ""}${out.join(" ") || "[] TJ"}`);
      }
      return { ops, how: !mid ? "removed" : usedStd ? "standard" : "original", lost, miss: [...miss], std, base: f.base, grow };
    }
    /** What changing a line would do, without doing it: {how, lost, miss, std, base, grow}. */
    const tryLine = (ln, all, text) => rewrite(ln.chars, text, all, () => "F");
    /** Find the runs an edit was made on, in a fresh reading of the (possibly form-filled) file: same text, same origin. */
    function matchRuns(runs, want) {
      const out = [];
      for (const w of want) {
        const byIdx = runs[w.i];
        const ok = (r) => r && r.text === w.text && Math.abs(r.glyphs[0].o[0] - w.o[0]) < 0.6 && Math.abs(r.glyphs[0].o[1] - w.o[1]) < 0.6;
        const r = ok(byIdx) ? byIdx : runs.find(ok);
        if (!r) return null;
        out.push(r);
      }
      return out;
    }
    /** Tags for screen readers may hold a replacement text of their own (/ActualText): where it repeats words that changed, take it out. */
    function dropStructText(doc, cat, gone) {
      const C = I(), R = (v) => doc.resolve(v), out = [];
      const root = R(cat.get("StructTreeRoot"));
      const texts = gone.map((g) => ({ num: g.page.ref ? g.page.ref.num : -1, t: g.text.replace(/\s+/g, "") })).filter((g) => g.t);
      if (!(root instanceof C.PdfDict) || !texts.length) return out;
      const seen = new Set(), stack = [cat.get("StructTreeRoot")];
      for (let n = 0; stack.length && n < 200000; n++) {
        const v = stack.pop();
        if (v instanceof C.PdfRef) { if (seen.has(v.num)) continue; seen.add(v.num); }
        const d = R(v);
        if (Array.isArray(d)) { for (const x of d.slice(0, 100000)) if (x instanceof C.PdfRef || x instanceof C.PdfDict) stack.push(x); continue; }
        if (!(d instanceof C.PdfDict)) continue;
        if (d.has("K")) stack.push(d.get("K"));
        const at = R(d.get("ActualText"));
        if (!(at instanceof C.PdfString) || !(v instanceof C.PdfRef)) continue;
        const b = at.bytes, t = (b[0] === 0xfe && b[1] === 0xff ? utf16(b.subarray(2)) : String.fromCharCode(...b.subarray(0, 20000))).replace(/\s+/g, "");
        const pg = d.get("Pg");
        if (!t || !texts.some((g) => (!(pg instanceof C.PdfRef) || pg.num === g.num) && (t.includes(g.t) || g.t.includes(t)))) continue;
        const nd = new C.PdfDict();
        for (const [k, x] of d.map) if (k !== "ActualText") nd.set(k, x);
        out.push([v, nd]);
      }
      return out;
    }
    /** An incremental update: the objects [[ref, text, stream?]], an xref section with one subsection per object, a trailer pointing at the previous section. */
    function writeUpdate(doc, bytes, objs, next, prev) {
      const C = I();
      const chunks = [bytes, latin1("\n")];
      let off = bytes.length + 1;
      const entries = [];
      for (const [ref, text, stm] of objs) {
        let u;
        if (stm) {
          const head = latin1(`${ref.num} ${ref.gen} obj\n<<${stm.dict ? stm.dict + " " : ""}${stm.Filter ? `/Filter /${stm.Filter} ` : ""}/Length ${stm.data.length}>>\nstream\n`);
          const foot = latin1("\nendstream\nendobj\n");
          u = new Uint8Array(head.length + stm.data.length + foot.length);
          u.set(head, 0); u.set(stm.data, head.length); u.set(foot, head.length + stm.data.length);
        } else u = latin1(`${ref.num} ${ref.gen} obj\n${text}\nendobj\n`);
        entries.push([ref, off]);
        chunks.push(u);
        off += u.length;
      }
      entries.sort((x, y) => x[0].num - y[0].num);
      let xr = "xref\n";
      for (const [ref, o] of entries) xr += `${ref.num} 1\n${String(o).padStart(10, "0")} ${String(ref.gen).padStart(5, "0")} n \n`;
      const tr = new C.PdfDict({ Size: next, Root: doc.trailer.get("Root"), Prev: prev });
      if (doc.trailer.has("Info")) tr.set("Info", doc.trailer.get("Info"));
      if (doc.trailer.has("ID")) tr.set("ID", doc.trailer.get("ID"));
      chunks.push(latin1(`${xr}trailer\n${ser(tr, 0)}\nstartxref\n${off}\n%%EOF\n`));
      let total = 0;
      for (const c of chunks) total += c.length;
      const res = new Uint8Array(total);
      { let o = 0; for (const c of chunks) { res.set(c, o); o += c.length; } }
      return res;
    }
    /**
     * After pages were dropped from a form PDF whose catalog was kept: take the fields whose widgets were all on dropped
     * pages out of /AcroForm /Fields (and out of their parents' /Kids), so the form lists only what is still on a page.
     * Returns the bytes unchanged when there is nothing to prune; throws E-PDFED-* when the file cannot be updated.
     */
    async function pruneFields(bytes) {
      const C = I();
      const doc = await C.openDoc(bytes);
      if (doc.repaired) throw Object.assign(new Error("damaged"), { code: "E-PDFED-REPAIRED" });
      const R = (v) => doc.resolve(v);
      const cat = doc.catalog();
      const afRaw = cat.get("AcroForm");
      const af = R(afRaw);
      if (!(af instanceof C.PdfDict)) return { bytes, removed: 0 };
      const fields = R(af.get("Fields"));
      if (!Array.isArray(fields)) return { bytes, removed: 0 };
      const onPage = new Set();
      for (const pg of doc.pages()) { const an = R(pg.dict.get("Annots")); if (Array.isArray(an)) for (const a of an.slice(0, 5000)) if (a instanceof C.PdfRef) onPage.add(a.num); }
      const changed = new Map(); // ref num -> new dict
      let removed = 0, seen = 0;
      // keep(ref) -> true when the field (or widget) still has a widget on some page
      const visiting = new Set();
      function keep(v, depth) {
        if (++seen > 20000 || depth > 32) return true; // too big or too deep: leave it as it is
        if (!(v instanceof C.PdfRef)) return true; // inline: cannot tell, leave it
        if (visiting.has(v.num)) return true;
        const d = R(v);
        if (!(d instanceof C.PdfDict)) return false;
        const kids = R(d.get("Kids"));
        if (Array.isArray(kids) && kids.length) {
          visiting.add(v.num);
          const left = kids.filter((k) => keep(k, depth + 1));
          visiting.delete(v.num);
          if (left.length !== kids.length) {
            removed += kids.length - left.length;
            if (!left.length) return false;
            const nd = new C.PdfDict();
            for (const [k, x] of d.map) nd.set(k, x);
            nd.set("Kids", left);
            changed.set(v.num, [v, nd]);
          }
          return true;
        }
        // a terminal field: it is its own widget, or it has no widget at all (keep it then: nothing to show anyway)
        const isWidget = d.get("Subtype") instanceof C.PdfName && d.get("Subtype").v === "Widget";
        return !isWidget || onPage.has(v.num);
      }
      const left = fields.filter((f) => keep(f, 0));
      if (left.length === fields.length && !changed.size) return { bytes, removed: 0 };
      removed += fields.length - left.length;
      const prev = lastStartXref(bytes);
      if (prev === null) throw Object.assign(new Error("no xref"), { code: "E-PDFED-XREF" });
      let next = 0;
      for (const k of doc.xref.keys()) if (k >= next) next = k + 1;
      const sz = doc.trailer.get("Size");
      if (isNum(sz) && sz > next) next = sz;
      const objs = [];
      const naf = new C.PdfDict();
      for (const [k, x] of af.map) naf.set(k, x);
      naf.set("Fields", left);
      if (afRaw instanceof C.PdfRef) objs.push([afRaw, ser(naf, 0)]);
      else {
        const rootRef = doc.trailer.get("Root");
        if (!(rootRef instanceof C.PdfRef)) throw Object.assign(new Error("no root"), { code: "E-PDFED-TREE" });
        const nc = new C.PdfDict();
        for (const [k, x] of cat.map) nc.set(k, x);
        nc.set("AcroForm", naf);
        objs.push([rootRef, ser(nc, 0)]);
      }
      for (const [ref, nd] of changed.values()) objs.push([ref, ser(nd, 0)]);
      const res = writeUpdate(doc, bytes, objs, next, prev);
      const check = await C.openDoc(res);
      if (check.pages().length !== doc.pages().length) throw Object.assign(new Error("The changed PDF did not read back correctly."), { code: "E-PDFED-VERIFY" });
      return { bytes: res, removed };
    }
    /**
     * Page boxes, after the build. plans: [{idx, vis: [x0, y0, x1, y1] the part of the page that stays, in the page's
     * displayed space (points from its top-left corner), size: {w, h} | null the paper it goes on, displayed}].
     * Without a size the page gets a CropBox. With one, a new MediaBox of that size: the visible part is scaled to fit,
     * centred and clipped, and every annotation (links, form fields, comments) moves with it. Incremental update.
     */
    async function boxes(bytes, plans) {
      const C = I();
      const doc = await C.openDoc(bytes);
      if (doc.repaired) throw Object.assign(new Error("This PDF is damaged, so its pages cannot be cropped or resized."), { code: "E-PDFED-REPAIRED" });
      const pages = doc.pages();
      const prev = lastStartXref(bytes);
      if (prev === null) throw Object.assign(new Error("This PDF has no cross-reference table to update."), { code: "E-PDFED-XREF" });
      let next = 0;
      for (const k of doc.xref.keys()) if (k >= next) next = k + 1;
      const sz = doc.trailer.get("Size");
      if (isNum(sz) && sz > next) next = sz;
      const objs = [];
      const alloc = () => new C.PdfRef(next++, 0);
      const R = (v) => doc.resolve(v);
      const BOXES = ["MediaBox", "CropBox", "TrimBox", "BleedBox", "ArtBox", "Rotate", "Contents", "Parent"];
      const nums = (v) => { const a = R(v); return Array.isArray(a) && a.length <= 400000 && a.every((x) => isNum(R(x))) ? a.map((x) => Number(R(x))) : null; };
      for (const plan of plans) {
        const pg = pages[plan.idx];
        if (!pg || !pg.ref) throw Object.assign(new Error("A page to crop is missing."), { code: "E-PDFED-PAGE" });
        const geo = pageGeo(doc, pg);
        const [x0, y0, x1, y1] = geo.crop, rot = geo.rotate;
        const H = rot % 180 ? x1 - x0 : y1 - y0;
        const toUser = ([x, yDown]) => {
          const vx = x, vy = H - yDown;
          if (rot === 90) return [x1 - vy, y0 + vx];
          if (rot === 180) return [x1 - vx, y1 - vy];
          if (rot === 270) return [x0 + vy, y1 - vx];
          return [x0 + vx, y0 + vy];
        };
        const v = plan.vis.map(Number);
        if (!v.every(Number.isFinite)) throw Object.assign(new Error("The crop is not a valid box."), { code: "E-PDFED-BOX" });
        const q0 = toUser([v[0], v[1]]), q1 = toUser([v[2], v[3]]);
        const m = geo.media;
        const cb = [Math.max(m[0], Math.min(q0[0], q1[0])), Math.max(m[1], Math.min(q0[1], q1[1])), Math.min(m[2], Math.max(q0[0], q1[0])), Math.min(m[3], Math.max(q0[1], q1[1]))].map((x) => Math.round(x * 1000) / 1000);
        const cw = cb[2] - cb[0], ch = cb[3] - cb[1];
        if (!(cw >= 1 && ch >= 1)) throw Object.assign(new Error("The crop leaves nothing of the page."), { code: "E-PDFED-BOX" });
        const nd = new C.PdfDict();
        for (const [k, x] of pg.dict.map) if (!BOXES.includes(k)) nd.set(k, x);
        nd.set("Parent", pg.dict.get("Parent"));
        if (!nd.has("Resources") && pg.inh.Resources !== undefined) nd.set("Resources", pg.inh.Resources);
        if (rot) nd.set("Rotate", rot);
        if (!plan.size) {
          nd.set("MediaBox", m);
          nd.set("CropBox", cb);
          if (pg.dict.has("Contents")) nd.set("Contents", pg.dict.get("Contents"));
          objs.push([pg.ref, ser(nd, 0)]);
          continue;
        }
        const TW = rot % 180 ? Number(plan.size.h) : Number(plan.size.w), TH = rot % 180 ? Number(plan.size.w) : Number(plan.size.h);
        if (!(TW >= 1 && TH >= 1 && TW <= 14400 && TH <= 14400)) throw Object.assign(new Error("That paper size is not valid."), { code: "E-PDFED-BOX" });
        const k = Math.min(TW / cw, TH / ch), tx = (TW - cw * k) / 2 - cb[0] * k, ty = (TH - ch * k) / 2 - cb[1] * k;
        const T = (x, y) => [Math.round((x * k + tx) * 1000) / 1000, Math.round((y * k + ty) * 1000) / 1000];
        const list = [];
        const cv = pg.dict.get("Contents");
        const cr = R(cv);
        if (Array.isArray(cr)) { for (const x of cr.slice(0, 5000)) if (x instanceof C.PdfRef) list.push(x); } else if (cv instanceof C.PdfRef) list.push(cv);
        const preRef = alloc(), postRef = alloc();
        objs.push([preRef, null, { data: latin1(`q ${fmtN(k)} 0 0 ${fmtN(k)} ${fmtN(tx)} ${fmtN(ty)} cm ${fmtN(cb[0])} ${fmtN(cb[1])} ${fmtN(cw)} ${fmtN(ch)} re W n\n`) }]);
        objs.push([postRef, null, { data: latin1("\nQ\n") }]);
        nd.set("Contents", [preRef, ...list, postRef]);
        nd.set("MediaBox", [0, 0, Math.round(TW * 1000) / 1000, Math.round(TH * 1000) / 1000]);
        // annotations move and scale with the content
        const fixAnnot = (d) => {
          const out = new C.PdfDict();
          for (const [kk, x] of d.map) out.set(kk, x);
          const r = nums(d.get("Rect"));
          if (r && r.length === 4) { const a = T(r[0], r[1]), b = T(r[2], r[3]); out.set("Rect", [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]); }
          for (const key of ["QuadPoints", "L", "Vertices", "CL"]) { const a = nums(d.get(key)); if (a && a.length % 2 === 0) out.set(key, a.flatMap((_, j) => (j % 2 ? [] : T(a[j], a[j + 1])))); }
          const ink = R(d.get("InkList"));
          if (Array.isArray(ink)) out.set("InkList", ink.slice(0, 1000).map((st) => { const a = nums(st); return a ? a.flatMap((_, j) => (j % 2 ? [] : T(a[j], a[j + 1]))) : []; }));
          return out;
        };
        const an = pg.dict.get("Annots");
        const anArr = R(an);
        if (Array.isArray(anArr)) {
          const arr = [];
          for (const x of anArr.slice(0, 5000)) {
            const d = R(x);
            if (!(d instanceof C.PdfDict)) { arr.push(x); continue; }
            if (x instanceof C.PdfRef) { objs.push([x, ser(fixAnnot(d), 0)]); arr.push(x); } else arr.push(fixAnnot(d));
          }
          nd.set("Annots", arr);
        }
        objs.push([pg.ref, ser(nd, 0)]);
      }
      if (!objs.length) return bytes;
      const out = writeUpdate(doc, bytes, objs, next, prev);
      const check = await C.openDoc(out);
      if (check.pages().length !== pages.length) throw Object.assign(new Error("The changed PDF did not read back correctly."), { code: "E-PDFED-VERIFY" });
      return out;
    }
    /**
     * Patch a PDF. plans: [{idx, variant, edits: [{runs: [{i,text,o}], text, fam, bold, italic, color:[r,g,b]}], crop?: [x0,y0,x1,y1]}]
     * Plans with variant=false change the page in place; variant=true add a new page (a changed copy) at the end of the
     * page tree. Returns {bytes, idx: [new page index per plan], fonts: [{how, lost}] per edit}.
     */
    async function patch(bytes, plans) {
      const C = I();
      const doc = await C.openDoc(bytes);
      if (doc.repaired) throw Object.assign(new Error("This PDF is damaged, so its text cannot be changed in place. Use White-out and Text instead."), { code: "E-PDFED-REPAIRED" });
      const pages = doc.pages();
      const prev = lastStartXref(bytes);
      if (prev === null) throw Object.assign(new Error("This PDF has no cross-reference table to update."), { code: "E-PDFED-XREF" });
      let next = 0;
      for (const k of doc.xref.keys()) if (k >= next) next = k + 1;
      const sz = doc.trailer.get("Size");
      if (isNum(sz) && sz > next) next = sz;
      const objs = [];
      const alloc = () => new C.PdfRef(next++, 0);
      const report = [];
      const out = [];
      const variants = [];
      const gone = []; // the words that changed, by page: their copies in the accessibility tree go too
      const stdRefs = new Map();
      const R = (v) => doc.resolve(v);
      const cat = doc.catalog();
      const pagesRef = cat.get("Pages");
      for (const plan of plans) {
        const pg = pages[plan.idx];
        if (!pg) throw Object.assign(new Error("A page to change is missing."), { code: "E-PDFED-PAGE" });
        const geo = pageGeo(doc, pg);
        const res0 = R(pg.dict.has("Resources") ? pg.dict.get("Resources") : pg.inh.Resources);
        const res = new C.PdfDict();
        if (res0 instanceof C.PdfDict) for (const [k, v] of res0.map) res.set(k, v);
        let contents = null;
        if ((plan.edits && plan.edits.length) || (plan.images && plan.images.length)) {
          const a = await analyze(doc, pg);
          const moved = (what) => Object.assign(new Error(`The ${what} you changed could not be found in the file again.`), { code: "E-PDFED-MOVED" });
          const repl = new Map(); // chain key ("" = the page) -> [{s, e, t}]
          const addRepl = (ck, r) => { if (!repl.has(ck)) repl.set(ck, []); repl.get(ck).push(r); };
          const newX = new Map(); // chain key -> [[name, ref]] new XObject entries
          const fontsDict = new C.PdfDict();
          const fd0 = R(res.get("Font"));
          if (fd0 instanceof C.PdfDict) for (const [k, v] of fd0.map) fontsDict.set(k, v);
          let fN = 0, xN = 0;
          const newF = new Map(); // chain key -> Map(standard font → [name, ref])
          const fontName = (r, base) => {
            const ck = r.chain || "";
            if (!newF.has(ck)) newF.set(ck, new Map());
            const m = newF.get(ck);
            if (!m.has(base)) {
              if (!stdRefs.has(base)) {
                const fr = alloc();
                objs.push([fr, ser(new C.PdfDict({ Type: new C.PdfName("Font"), Subtype: new C.PdfName("Type1"), BaseFont: new C.PdfName(base), Encoding: new C.PdfName("WinAnsiEncoding") }), 0)]);
                stdRefs.set(base, fr);
              }
              const fr0 = ck ? a.forms.get(ck)?.res : res;
              const have = fr0 instanceof C.PdfDict ? R(fr0.get("Font")) : null;
              let name = `OxiTE${++fN}`;
              while (have instanceof C.PdfDict && have.has(name)) name = `OxiTE${++fN}`;
              m.set(base, [name, stdRefs.get(base)]);
            }
            return m.get(base)[0];
          };
          const spans = new Set(); // marked content that carries the old words a second time (ActualText)
          for (const ed of plan.edits || []) {
            const rs = matchRuns(a.runs, ed.runs);
            if (!rs || rs.some((r) => r.dup)) throw moved("text");
            const w = rewrite(charsOf(rs), ed.text, a.runs, fontName);
            for (const r of a.runs) {
              // the run itself, and any copy of it drawn on the same spot (a fake bold, a shadow, hidden text)
              const src = rs.find((x) => x === r || (!r.dup && x.text === r.text && x.i !== r.i && Math.hypot(x.glyphs[0].o[0] - r.glyphs[0].o[0], x.glyphs[0].o[1] - r.glyphs[0].o[1]) < 0.15 * x.size));
              if (!src) continue;
              const t = src === r ? w.ops.get(r) : rewrite(charsOf(rs.map((x) => (x === src ? r : x))), ed.text, a.runs, fontName).ops.get(r);
              addRepl(r.chain || "", { s: r.s, e: r.e, t });
              for (const x of r.mc) spans.add(x);
            }
            gone.push({ page: pg, text: ed.orig || rs.map((r) => r.text).join("") });
            report.push({ how: w.how, lost: w.lost, font: w.how === "standard" ? w.std : w.base });
          }
          for (const x of spans) {
            const nd = new C.PdfDict();
            for (const [k, v] of x.dict.map) if (k !== "ActualText" && k !== "E") nd.set(k, v);
            addRepl(x.chain, { s: x.s, e: x.e, t: `${fmtName(x.tag)} ${ser(nd, 0)} BDC` });
          }
          // pictures of the page: each change touches one place it is drawn (a picture used twice stays elsewhere)
          const changed = new Set(); // the places changed below
          for (const im of plan.images || []) {
            const near = (x) => x.name === im.key.name && x.ctm.every((v, j) => Math.abs(v - im.key.ctm[j]) < 0.02);
            const hit = (a.images[im.key.i] && near(a.images[im.key.i]) ? a.images[im.key.i] : a.images.find(near)) || null;
            if (!hit || hit.dup) throw moved("picture");
            const ck = hit.chain || "";
            changed.add(hit);
            if (!im.img) { addRepl(ck, { s: hit.s, e: hit.e, t: "" }); report.push({ how: "image-removed", lost: 0 }); continue; }
            const g = im.img;
            const iw = Math.max(1, Math.round(Number(g.w) || 1)), ih = Math.max(1, Math.round(Number(g.h) || 1));
            const ir = alloc();
            let extra = "";
            if (g.alpha) { const sm = alloc(); objs.push([sm, null, { dict: `/Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceGray /BitsPerComponent 8`, Filter: "FlateDecode", data: g.alpha }]); extra = ` /SMask ${sm.num} ${sm.gen} R`; }
            if (!/^(DCTDecode|FlateDecode)$/.test(g.filter)) throw Object.assign(new Error("That picture cannot be written into the PDF."), { code: "E-PDFED-IMAGE" });
            objs.push([ir, null, { dict: `/Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /${g.comps === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8${extra}`, Filter: g.filter, data: g.data }]);
            const nm = `OxiIM${++xN}`;
            if (!newX.has(ck)) newX.set(ck, []);
            newX.get(ck).push([nm, ir]);
            let t = `${fmtName(nm)} Do`;
            if (im.fit === "fit") {
              const m = hit.ctm, bw = Math.hypot(m[0], m[1]), bh = Math.hypot(m[2], m[3]);
              const B = bw / (bh || 1), ar = iw / ih;
              const [sx, sy] = ar > B ? [1, B / ar] : [ar / B, 1];
              t = `q ${fmtN(sx)} 0 0 ${fmtN(sy)} ${fmtN((1 - sx) / 2)} ${fmtN((1 - sy) / 2)} cm ${t} Q`;
            }
            addRepl(ck, { s: hit.s, e: hit.e, t });
            report.push({ how: "image", lost: 0 });
          }
          const spliced = (data, list) => {
            let body = data;
            for (const rp of (list || []).slice().sort((x, y) => y.s - x.s)) {
              const ins = latin1(" " + rp.t + " ");
              const nb = new Uint8Array(body.length - (rp.e - rp.s) + ins.length);
              nb.set(body.subarray(0, rp.s), 0); nb.set(ins, rp.s); nb.set(body.subarray(rp.e), rp.s + ins.length);
              body = nb;
            }
            return body;
          };
          // drawings (form XObjects) that change get a changed copy, and so does every drawing above them; the page then names the copy
          const touched = new Set();
          for (const ck of [...repl.keys(), ...newX.keys()]) for (let c = ck; c; c = c.slice(0, c.lastIndexOf("/"))) touched.add(c);
          const copyRef = new Map();
          // a picture that is drawn nowhere on the page any more also leaves the resources, so its data is not carried along
          const drop = new Set();
          if (!a.truncated) for (const im of changed) if (im.num !== null && !a.images.some((x) => x.num === im.num && !changed.has(x))) drop.add(im.num);
          const xobjWith = (resDict, ck) => {
            const xd = new C.PdfDict();
            const x0 = resDict instanceof C.PdfDict ? R(resDict.get("XObject")) : null;
            if (x0 instanceof C.PdfDict) for (const [k, v] of x0.map) if (!(v instanceof C.PdfRef && drop.has(v.num))) xd.set(k, v);
            for (const [child, ref] of copyRef) { const f = a.forms.get(child); if (f && f.parent === ck) xd.set(f.name, ref); }
            for (const [nm, ref] of newX.get(ck) || []) xd.set(nm, ref);
            return xd;
          };
          for (const ck of [...touched].sort((x, y) => y.split("/").length - x.split("/").length)) {
            const f = a.forms.get(ck);
            if (!f || f.dup) throw moved("drawing");
            const fres = new C.PdfDict();
            if (f.res instanceof C.PdfDict) for (const [k, v] of f.res.map) fres.set(k, v);
            fres.set("XObject", xobjWith(f.res, ck));
            if (newF.has(ck)) {
              const fd = new C.PdfDict(), f0 = R(fres.get("Font"));
              if (f0 instanceof C.PdfDict) for (const [k, v] of f0.map) fd.set(k, v);
              for (const [nm, ref] of newF.get(ck).values()) fd.set(nm, ref);
              fres.set("Font", fd);
            }
            const nd = new C.PdfDict();
            for (const [k, v] of f.dict.map) if (!["Length", "Filter", "DecodeParms", "Resources"].includes(k)) nd.set(k, v);
            nd.set("Resources", fres);
            const data = spliced(f.data, repl.get(ck));
            const z = await zlib(data).catch(() => null);
            const r = alloc();
            objs.push([r, null, { dict: ser(nd, 0).slice(2, -2), ...(z ? { Filter: "FlateDecode", data: z } : { data }) }]);
            copyRef.set(ck, r);
          }
          if (repl.has("")) {
            const all = spliced(a.data, repl.get(""));
            const z = await zlib(all).catch(() => null);
            const cref = alloc();
            objs.push([cref, null, z ? { Filter: "FlateDecode", data: z } : { data: all }]);
            contents = cref;
          }
          if (copyRef.size || newX.has("") || drop.size) res.set("XObject", xobjWith(res0, ""));
          if (newF.has("")) for (const [nm, ref] of newF.get("").values()) fontsDict.set(nm, ref);
          res.set("Font", fontsDict);
        }
        const nd = new C.PdfDict();
        for (const [k, v] of pg.dict.map) if (!["Parent", "Contents", "Resources", "MediaBox", "CropBox", "Rotate"].includes(k)) nd.set(k, v);
        nd.set("Type", new C.PdfName("Page"));
        const useVariant = plan.variant || !pg.ref;
        if (!useVariant) nd.set("Parent", pg.dict.get("Parent"));
        else nd.set("Parent", pagesRef);
        nd.set("Contents", contents || pg.dict.get("Contents") || []);
        nd.set("Resources", res);
        nd.set("MediaBox", geo.media);
        nd.set("CropBox", plan.crop ? plan.crop.map((x) => Math.round(x * 100) / 100) : geo.crop);
        if (geo.rotate) nd.set("Rotate", geo.rotate);
        if (useVariant) {
          const r = alloc();
          objs.push([r, ser(nd, 0)]);
          variants.push(r);
          out.push(pages.length + variants.length - 1);
        } else {
          objs.push([pg.ref, ser(nd, 0)]);
          out.push(plan.idx);
        }
      }
      if (variants.length) {
        if (!(pagesRef instanceof C.PdfRef)) throw Object.assign(new Error("This PDF's page tree cannot be extended."), { code: "E-PDFED-TREE" });
        const root = R(pagesRef);
        if (!(root instanceof C.PdfDict)) throw Object.assign(new Error("This PDF's page tree is damaged."), { code: "E-PDFED-TREE" });
        const nr = new C.PdfDict();
        for (const [k, v] of root.map) nr.set(k, v);
        const kids = R(root.get("Kids"));
        nr.set("Kids", [...(Array.isArray(kids) ? kids : []), ...variants]);
        const cnt = R(root.get("Count"));
        nr.set("Count", (isNum(cnt) ? cnt : pages.length) + variants.length);
        objs.push([pagesRef, ser(nr, 0)]);
      }
      for (const [ref, nd] of dropStructText(doc, cat, gone)) objs.push([ref, ser(nd, 0)]);
      const res = writeUpdate(doc, bytes, objs, next, prev);
      // read it back: the update must parse and have the pages we expect
      const check = await C.openDoc(res);
      if (check.pages().length !== pages.length + variants.length) throw Object.assign(new Error("The changed PDF did not read back correctly."), { code: "E-PDFED-VERIFY" });
      return { bytes: res, idx: out, fonts: report };
    }
    return { pageLines, viewMap, quad, patch, boxes, pruneFields, tryLine, analyze: async (bytes, idx) => { const doc = await I().openDoc(bytes); const pg = doc.pages()[idx]; const a = await analyze(doc, pg); return { runs: a.runs.length, lines: toLines(a.runs).map((l) => l.text), truncated: a.truncated }; }, stdName };
  })();
  EDITORS.pdfText = PT;

  /* ================================================================ the editor */
  const TOOLS = [
    ["select", "select", "Select", "V"], ["edittext", "editText", "Edit text", "E", "change the PDF’s own words and pictures"], ["text", "text", "Text", "T"], ["note", "note", "Note", "N", "a comment readers open in any PDF app"], ["ink", "pen", "Draw", "P"], ["highlight", "highlight", "Highlight", "H"],
    ["underline", "underline", "Underline", "Y"], ["strike", "strike", "Strike-out", "K"],
    ["rect", "rect", "Rectangle", "U"], ["ellipse", "ellipse", "Ellipse", "O"], ["line", "line", "Line", "L"], ["arrow", "arrow", "Arrow", "A"],
    ["redact", "redact", "Redact", "X", "removes what is under it when you export"], ["whiteout", "whiteout", "White-out", "W", "cosmetic: covers with white, the text stays in the file"],
    ["image", "image", "Image", "I"], ["sign", "sign", "Signature", "S"], ["date", "date", "Date", "D"],
  ];
  const SWATCHES = ["#111111", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#1d4ed8", "#7c3aed", "#ffffff"];
  const HL_SWATCHES = ["#fff200", "#9dff7a", "#7ae7ff", "#ff9ad5", "#ffb866"];
  /* Typed signatures use two bundled OFL handwriting fonts (site/editors/fonts, see README.md there), so they look the same on every
   * device. `has` lists the code points each subset really contains: a letter outside it would fall back to some other font. */
  const SIG_FONTS = [
    { id: "vibes", name: "Formal", family: "Oxi Great Vibes", file: "GreatVibes-Regular.subset.woff2", px: 230,
      has: "20-7E A0-AC AE-148 14A-17E 2013-2014 2018-2019 201C-201D 2026" },
    { id: "beanie", name: "Casual", family: "Oxi Reenie Beanie", file: "ReenieBeanie.subset.woff2", px: 260,
      has: "20-7E A0-107 10C-113 116-11B 122-123 12A-12B 12E-12F 131 136-137 139-13E 141-148 14C-14D 150-15B 160-165 16A-16B 16E-173 178-17E 2013-2014 2018-2019 201C-201D 2026" },
  ];
  const sigFontHas = (f, ch) => {
    const cp = ch.codePointAt(0);
    return f.has.split(" ").some((r) => { const [a, b] = r.split("-").map((x) => parseInt(x, 16)); return cp >= a && cp <= (b === undefined ? a : b); });
  };
  const sigFontLoads = new Map();
  /** Load one bundled signature font with the FontFace API (same origin, once per page). Resolves true when it is ready. */
  function loadSigFont(f) {
    if (!sigFontLoads.has(f.id)) {
      let face;
      try { face = new FontFace(f.family, `url(${JSON.stringify(FONT_DIR + f.file)})`, { display: "block" }); } catch { return Promise.resolve(false); }
      sigFontLoads.set(f.id, face.load().then(() => { document.fonts.add(face); return true; }, () => { sigFontLoads.delete(f.id); return false; }));
    }
    return sigFontLoads.get(f.id);
  }
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DATE_FORMATS = [["iso", "2026-12-17"], ["dmy", "17 Dec 2026"], ["mdy", "Dec 17, 2026"], ["us", "12/17/2026"]];
  function fmtDate(kind, d) {
    const dt = d || new Date();
    const y = dt.getFullYear(), m = dt.getMonth(), dd = dt.getDate();
    const p2 = (n) => String(n).padStart(2, "0");
    if (kind === "dmy") return `${dd} ${MONTHS[m]} ${y}`;
    if (kind === "mdy") return `${MONTHS[m]} ${dd}, ${y}`;
    if (kind === "us") return `${p2(m + 1)}/${p2(dd)}/${y}`;
    return `${y}-${p2(m + 1)}-${p2(dd)}`;
  }
  const THUMB_STEPS = [112, 140, 168, 208, 260, 320];
  const DPI_LADDER = [16, 24, 36, 54, 80, 120, 170, 240, 340, 480];
  const BOX_TYPES = new Set(["text", "highlight", "underline", "strike", "note", "rect", "ellipse", "whiteout", "redact", "image", "sig"]);
  const NOTE_PT = 22; // a note's icon, in points
  const NOTE_SWATCHES = ["#f59f00", "#fab005", "#40c057", "#339af0", "#f06595", "#ff922b"];
  const REDACT_DPI = 220; // pages with a redaction are rebuilt as pictures at this resolution (never below 200, see rasterDpi)
  const mb1 = (n) => `${(n / 1e6).toFixed(1)}`;
  const TEXT_FAMILY = { sans: 'Helvetica, "Helvetica Neue", Arial, "Liberation Sans", sans-serif', serif: '"Times New Roman", Times, "Liberation Serif", serif', mono: 'Courier, "Courier New", "Liberation Mono", monospace' };
  const DEFAULT_OPTS = {
    text: { color: "#111111", size: 14, bold: false, italic: false, font: "sans", align: "left" },
    ink: { color: "#1d4ed8", width: 2.5 },
    highlight: { color: "#fff200" },
    underline: { color: "#1d4ed8" },
    strike: { color: "#dc2626" },
    note: { color: "#f59f00" },
    rect: { color: "#dc2626", width: 2, fill: null },
    ellipse: { color: "#dc2626", width: 2, fill: null },
    line: { color: "#dc2626", width: 2.5 },
    arrow: { color: "#dc2626", width: 2.5 },
    date: { fmt: "dmy" },
  };

  function openEditor(mount, ctx) {
    const L = LIB();
    if (!L || !window.OXI_PDF_CORE) {
      mount.append(h("div", { class: "sx-msg sx-msg--err", role: "alert", text: "The PDF engine script did not load, so the editor cannot open. Reload the page." }));
      return null;
    }
    let disposed = false;
    const cleanups = [];
    const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };
    const toast = (text, kind) => { try { if (ctx.toast) ctx.toast(text, kind); } catch { /* shell without toast */ } };
    const DPR = Math.min(2, window.devicePixelRatio || 1);

    /* ------------------------------------------------ state */
    const S = {
      name: "document",
      sources: new Map(),
      assets: new Map(),
      pages: [],
      sel: new Set(),
      anchor: null,
      focusId: null,
      view: "organize",
      cur: null,
      tool: "select",
      annSel: null,
      editing: null,
      thumbW: store.get("oxi.pdfed.thumbW", 168),
      scale: 0, // 0 = fit the page to the stage, otherwise CSS pixels per point
      sigs: [],
      opts: JSON.parse(JSON.stringify(DEFAULT_OPTS)),
      sheet: false,
      forms: {}, // form field values the user set: `${source id}|${field name}` -> string ("Off" or an on-state for buttons)
    };
    Object.assign(S.opts, store.get("oxi.pdfed.opts", {}));
    const saveOpts = () => store.set("oxi.pdfed.opts", S.opts);
    const pageById = (id) => S.pages.find((p) => p.id === id) || null;
    const pageIndex = (id) => S.pages.findIndex((p) => p.id === id);
    const srcOf = (p) => (p.src ? S.sources.get(p.src) : null);
    /** The page's displayed size in points: source size, or the blank size, swapped for quarter turns. */
    function pageSize(p) {
      let w, h;
      if (p.blank) { w = p.blank.w; h = p.blank.h; } else { const sz = srcOf(p)?.sizes[p.idx]; w = sz ? sz.w : 612; h = sz ? sz.h : 792; }
      return p.rot % 180 ? { w: h, h: w } : { w, h };
    }
    /** Size of the page before the extra rotation (what the picture shows). */
    function baseSize(p) {
      if (p.blank) return { w: p.blank.w, h: p.blank.h };
      const sz = srcOf(p)?.sizes[p.idx];
      return sz ? { w: sz.w, h: sz.h } : { w: 612, h: 792 };
    }
    const nextId = () => uid("p");
    /** How a page sits on its paper: the crop (margins taken off each side, in displayed points) and a new paper size
     *  the visible part is scaled into. W x H is the paper in points, k the scale of the page on it, and (ox, oy) where
     *  the page's own top-left corner lands on the paper (negative when cropped). */
    function frameOf(p) {
      const ps = pageSize(p);
      const c = p.box && p.box.crop ? p.box.crop : null;
      const l = c ? c[0] : 0, t = c ? c[1] : 0;
      const vw = Math.max(1, ps.w - l - (c ? c[2] : 0)), vh = Math.max(1, ps.h - t - (c ? c[3] : 0));
      const sz = p.box && p.box.size;
      if (sz) {
        const lo = Math.min(sz.w, sz.h), hi = Math.max(sz.w, sz.h);
        const land = sz.orient === "landscape" || (sz.orient !== "portrait" && vw > vh);
        const W = land ? hi : lo, H = land ? lo : hi;
        const k = Math.min(W / vw, H / vh);
        return { W, H, k, ox: (W - vw * k) / 2 - l * k, oy: (H - vh * k) / 2 - t * k, vis: [l, t, l + vw, t + vh], sized: true };
      }
      return { W: vw, H: vh, k: 1, ox: -l, oy: -t, vis: [l, t, l + vw, t + vh], sized: false };
    }
    const hasBox = (p) => Boolean(p.box && (p.box.crop || p.box.size));
    const PAPERS = { a3: ["A3", 841.89, 1190.55], a4: ["A4", 595.28, 841.89], a5: ["A5", 419.53, 595.28], letter: ["Letter", 612, 792], legal: ["Legal", 612, 1008], tabloid: ["Tabloid", 792, 1224] };
    const MIN_CROP = 18; // points of the page that always stay (a quarter inch)
    /** Crop margins [left, top, right, bottom] made to fit a page: at least MIN_CROP of it stays. Null when nothing is cut. */
    function fitCrop(c, ps) {
      const v = [0, 1, 2, 3].map((i) => Math.max(0, Number(c && c[i]) || 0));
      for (const [a, b, len] of [[0, 2, ps.w], [1, 3, ps.h]]) {
        const room = Math.max(0, len - Math.min(MIN_CROP, len)), sum = v[a] + v[b];
        if (sum > room) { const f = room / sum; v[a] *= f; v[b] *= f; }
      }
      const out = v.map((x) => Math.round(x * 100) / 100);
      return out.some((x) => x > 0) ? out : null;
    }
    /** A page's box after a quarter turn (dir 90 or -90): the margins turn with the page, a fixed orientation flips. */
    function turnBox(box, dir) {
      if (!box) return box;
      const c = box.crop, o = box.size && box.size.orient;
      return {
        crop: c ? (dir > 0 ? [c[3], c[0], c[1], c[2]] : [c[1], c[2], c[3], c[0]]) : null,
        size: box.size ? { ...box.size, orient: o === "portrait" ? "landscape" : o === "landscape" ? "portrait" : o } : null,
      };
    }

    /* ------------------------------------------------ history */
    const hist = { list: [], i: -1 };
    function histReset() { hist.list = [{ pages: S.pages, forms: S.forms, label: "Open" }]; hist.i = 0; }
    function cleanSelection() {
      const ids = new Set(S.pages.map((p) => p.id));
      for (const id of [...S.sel]) if (!ids.has(id)) S.sel.delete(id);
      if (S.anchor && !ids.has(S.anchor)) S.anchor = null;
      if (S.focusId && !ids.has(S.focusId)) S.focusId = S.pages[0]?.id || null;
      if (S.cur && !ids.has(S.cur)) {
        S.cur = S.pages[0]?.id || null;
        if (!S.cur) S.view = "organize";
      }
      const cp = S.cur ? pageById(S.cur) : null;
      if (S.annSel && !(cp && cp.annots.some((a) => a.id === S.annSel))) S.annSel = null;
    }
    function commit(label, merge) {
      const now = performance.now();
      const top = hist.list[hist.i];
      if (merge && hist.i > 0 && hist.i === hist.list.length - 1 && top && top.merge === merge && now - top.t < 1000) { top.pages = S.pages; top.forms = S.forms; top.t = now; }
      else {
        hist.list.length = hist.i + 1;
        hist.list.push({ pages: S.pages, forms: S.forms, label, merge, t: now });
        hist.i++;
        if (hist.list.length > 120) { hist.list.shift(); hist.i--; }
      }
      afterChange();
    }
    function undo() {
      if (hist.i <= 0) return;
      const lbl = hist.list[hist.i].label;
      hist.i--;
      S.pages = hist.list[hist.i].pages;
      S.forms = hist.list[hist.i].forms || {};
      S.editing = null;
      afterChange();
      toast(`Undid: ${lbl}`);
    }
    function redo() {
      if (hist.i >= hist.list.length - 1) return;
      hist.i++;
      S.pages = hist.list[hist.i].pages;
      S.forms = hist.list[hist.i].forms || {};
      S.editing = null;
      afterChange();
      toast(`Redid: ${hist.list[hist.i].label}`);
    }
    const canUndo = () => hist.i > 0;
    const canRedo = () => hist.i < hist.list.length - 1;
    let afterChange = () => {};

    /* ------------------------------------------------ session persistence */
    const docs = window.OXI_EDSTORE.shelf("pdf", window.OXI_EDSTORE.database("oxibench-pdf-editor"), {
      shared: ["signatures"],
      legacy: async (kv) => { const x = await kv.get("session"); return x && x.pages && x.pages.length ? { name: x.name, t: x.t } : null; },
    });
    /** Store the document. Files and pictures are written once, together with the pages that use them. */
    async function saveSession() {
      const kv = docs.kv, id = docs.id;
      if (!S.pages.length) { for (const x of [...S.sources.values(), ...S.assets.values()]) x.storedIn = null; return kv.clear(); }
      const fresh = [...S.sources.values()].filter((x) => x.kind === "pdf" && x.storedIn !== id), pics = [...S.assets.values()].filter((a) => a.storedIn !== id);
      const srcs = [...S.sources.values()].map((x) => ({ id: x.id, name: x.name, kind: x.kind, n: x.n, sizes: x.sizes, color: x.color, size: x.size, asset: x.asset || null }));
      const assets = [...S.assets.values()].map((a) => ({ id: a.id, mime: a.mime, w: a.w, h: a.h, name: a.name || "" }));
      for (const x of [...fresh, ...pics]) x.storedIn = id;
      try {
        await kv.write([
          ...fresh.map((x) => [`src:${x.id}`, x.bytes]), ...pics.map((a) => [`asset:${a.id}`, { bytes: a.bytes, mime: a.mime }]),
          ["session", { v: 1, name: S.name, pages: S.pages, srcs, assets, forms: S.forms, view: S.view, cur: S.cur, t: Date.now() }],
        ]);
      } catch (e) { for (const x of [...fresh, ...pics]) x.storedIn = null; throw e; }
    }
    async function restoreSession() {
      const kv = docs.kv, id = docs.id;
      const sess = await kv.get("session");
      if (!sess || sess.v !== 1 || !Array.isArray(sess.pages) || !sess.pages.length) return false;
      try {
        for (const a of sess.assets || []) {
          const rec = await kv.get(`asset:${a.id}`);
          if (!rec) continue;
          const prep = await prepareImage(rec.bytes, rec.mime);
          S.assets.set(a.id, { id: a.id, bytes: rec.bytes, mime: rec.mime, w: a.w, h: a.h, url: prep.url, pdf: prep.pdf, name: a.name, storedIn: id });
        }
        for (const x of sess.srcs || []) {
          if (x.kind === "pdf") {
            const bytes = await kv.get(`src:${x.id}`);
            if (!(bytes instanceof Uint8Array)) throw new Error("missing source");
            S.sources.set(x.id, { ...x, bytes, form: await readForm(bytes).catch(() => null), storedIn: id });
          } else S.sources.set(x.id, { ...x });
        }
        const ok = (p) => p.blank || S.sources.has(p.src);
        S.pages = sess.pages.filter(ok);
        if (!S.pages.length) { S.sources.clear(); S.assets.clear(); return false; }
        S.name = sess.name || "document";
        S.forms = sess.forms && typeof sess.forms === "object" ? sess.forms : {};
        S.focusId = S.pages[0].id;
        histReset();
        refresh();
        return true;
      } catch {
        S.sources.clear(); S.assets.clear(); S.pages = [];
        return false;
      }
    }
    async function loadSignatures() {
      const list = await docs.shared.get("signatures").catch(() => null);
      if (Array.isArray(list)) {
        for (const g of list) {
          if (g.kind === "img") { try { const prep = await prepareImage(g.bytes, g.mime); g.url = prep.url; g.pdf = prep.pdf; } catch { continue; } }
          S.sigs.push(g);
        }
      }
    }
    const saveSignatures = () => docs.shared.set("signatures", S.sigs.map((g) => (g.kind === "img" ? { id: g.id, kind: "img", bytes: g.bytes, mime: g.mime, ar: g.ar, ppp: g.ppp, typed: g.typed } : g))).catch(() => toast("The signature couldn’t be saved on this device."));

    /* ------------------------------------------------ engine progress: bytes while a module downloads, then "Working…" */
    const EP = {
      active: 0, since: 0, dl: new Map(), meters: new Set(), timer: 0, warm: false,
      /** What to show now: null when idle, else {text, frac (0..1 or null), downloading}. */
      state() {
        if (EP.dl.size) {
          let loaded = 0, total = 0, fontsOnly = true;
          for (const [k, d] of EP.dl) { loaded += d.loaded; total += d.total; if (!k.startsWith("fonts:")) fontsOnly = false; }
          return { downloading: true, frac: total ? clamp(loaded / total, 0, 1) : null, text: `Downloading ${fontsOnly ? "fonts" : "engine"}: ${mb1(loaded)} of ${mb1(total)} MB` };
        }
        // before the first byte arrives we cannot know if a module has to be fetched; once one has loaded (or a run has finished) it is plain work
        return EP.active ? { downloading: false, frac: null, text: EP.warm ? "Working…" : "Starting the engine…" } : null;
      },
      begin() { if (!EP.active++) EP.since = performance.now(); EP.emit(); },
      end() { EP.active = Math.max(0, EP.active - 1); EP.warm = true; if (!EP.active) EP.dl.clear(); EP.emit(); },
      onDownload(e) { if (e.done) { EP.dl.delete(`${e.kind}:${e.name}`); if (e.kind === "module") EP.warm = true; } else EP.dl.set(`${e.kind}:${e.name}`, { loaded: e.loaded, total: Math.max(e.total, e.loaded) }); EP.emit(); },
      emit() {
        clearTimeout(EP.timer);
        let wait = 0;
        for (const m of [...EP.meters]) { if (!m.el.isConnected && !m.keep) EP.meters.delete(m); else wait = Math.max(wait, m.paint(EP.state(), performance.now() - EP.since)); }
        if (wait > 0 && EP.active) EP.timer = setTimeout(() => EP.emit(), wait);
      },
      /** A progress strip. `quiet`: show "Working…" only after 600 ms (thumbnails render in many short runs); `dlOnly`: bytes only. */
      meter(o) {
        const opts = o || {};
        const txt = h("span", { class: "ed-pdf-eng-txt" });
        const bar = h("span", { class: "ed-pdf-eng-bar", role: "progressbar", "aria-label": "Engine progress", "aria-valuemin": 0, "aria-valuemax": 100 }, h("i"));
        const el = h("div", { class: `ed-pdf-eng${opts.stage ? " ed-pdf-eng--stage" : ""}`, role: "status", "aria-live": "polite", hidden: true }, h("span", { class: "ed-pdf-spin", "aria-hidden": "true" }), h("span", { class: "ed-pdf-eng-body" }, txt, bar));
        const m = {
          el, keep: Boolean(opts.stage),
          paint(st, ms) {
            let show = Boolean(st) && !(opts.dlOnly && !st.downloading);
            let wait = 0;
            if (show && opts.quiet && !st.downloading && ms < 600) { show = false; wait = 620 - ms; }
            el.hidden = !show;
            if (!show) return wait;
            if (txt.textContent !== st.text) txt.textContent = st.text;
            bar.classList.toggle("is-indet", st.frac === null);
            if (st.frac === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(Math.round(st.frac * 100)));
            bar.firstChild.style.width = st.frac === null ? "" : `${Math.round(st.frac * 100)}%`;
            return 0;
          },
        };
        EP.meters.add(m);
        m.paint(EP.state(), performance.now() - EP.since);
        return el;
      },
    };
    {
      const B = window.OXI_WASM_BRIDGE;
      if (B && typeof B.onDownloadProgress === "function") cleanups.push(B.onDownloadProgress((e) => EP.onDownload(e)));
    }
    cleanups.push(() => clearTimeout(EP.timer));

    /* ------------------------------------------------ the engine: page pictures, unlock, compress, protect */
    const engine = {
      async client() {
        const B = window.OXI_WASM_BRIDGE;
        if (!B) throw new Error("The in-browser engine is not available on this page.");
        return (await B.getClient()).client;
      },
      async moduleFor(tools) {
        const B = window.OXI_WASM_BRIDGE;
        const m = await B.loadManifest();
        const mod = B.pickModule(m, { tools });
        if (!mod) throw new Error("This copy of the site does not include the engine module for that step.");
        return mod.name;
      },
      /** Run one tool on one PDF. Returns {promise, cancel}. */
      run(tools, job, bytes, name) {
        let handle = null, cancelled = false;
        const promise = (async () => {
          const client = await engine.client();
          const module = await engine.moduleFor(tools);
          if (cancelled) throw Object.assign(new Error("Cancelled"), { code: "E-CANCELLED" });
          handle = client.run(job, [{ name: name || "in.pdf", data: bytes.slice().buffer }], { module });
          return handle.result;
        })();
        EP.begin();
        promise.then(() => EP.end(), () => EP.end());
        return { promise, cancel: () => { cancelled = true; if (handle) handle.cancel(); } };
      },
    };
    /** The files an engine run produced. A failed run has none: raise the engine's own error (code, message, hint). */
    function engineOutputs(res) {
      const outs = (res && res.outputs ? res.outputs : []).filter((o) => o.data);
      if (outs.length) return outs;
      const f = res && res.summary && res.summary.failures && res.summary.failures[0];
      throw Object.assign(new Error(f && f.message ? f.message : "The engine returned no file."), { code: f && f.code ? f.code : "E-BROWSER", hint: f && f.hint });
    }
    const engineErr = (e) => {
      const msg = (e && e.message) || String(e);
      return { code: (e && e.code) || "E-BROWSER", message: msg, hint: e && e.hint };
    };

    const R = {
      cache: new Map(), // `${src}:${idx}:${dpi}` -> url
      pages: new Map(), // `${src}:${idx}` -> Map(dpi -> url)
      queue: [],
      inflight: new Set(),
      failed: new Set(),
      busy: false,
      error: null,
      listeners: new Set(),
      key: (src, idx, dpi) => `${src}:${idx}:${dpi}`,
      ladder(needDpi, maxDpi) {
        for (const d of DPI_LADDER) if (d >= needDpi) return Math.min(d, maxDpi);
        return Math.min(DPI_LADDER[DPI_LADDER.length - 1], maxDpi);
      },
      /** The best picture on hand for a page: the smallest one that is sharp enough, else the biggest. */
      best(src, idx, dpi) {
        const m = R.pages.get(`${src}:${idx}`);
        if (!m) return null;
        let pick = null, big = null;
        for (const [d, url] of m) {
          if (!big || d > big.d) big = { d, url };
          if (d >= dpi && (!pick || d < pick.d)) pick = { d, url };
        }
        return pick || big;
      },
      setWanted(list) {
        R.queue = list.filter((w) => {
          const k = R.key(w.src, w.idx, w.dpi);
          return !R.cache.has(k) && !R.failed.has(k) && !R.inflight.has(k);
        });
        R.wantedKeys = new Set(list.map((w) => R.key(w.src, w.idx, w.dpi)));
        R.pump();
      },
      async pump() {
        if (R.busy || disposed || !R.queue.length) return;
        R.queue.sort((a, b) => b.prio - a.prio);
        const first = R.queue[0];
        const batch = [first];
        if (first.prio < 10) {
          for (const w of R.queue) if (batch.length < 12 && w !== first && w.src === first.src && w.dpi === first.dpi && w.prio < 10) batch.push(w);
        }
        batch.sort((a, b) => a.idx - b.idx);
        R.queue = R.queue.filter((w) => !batch.includes(w));
        const src = S.sources.get(first.src) || realById.get(first.src);
        if (!src || src.kind !== "pdf" || !src.bytes) return R.pump();
        R.busy = true;
        for (const w of batch) R.inflight.add(R.key(w.src, w.idx, w.dpi));
        try {
          const job = { format: "png", pipeline: { steps: [{ tool: "pdf.render", opts: { dpi: first.dpi, pages: batch.map((w) => w.idx + 1).join(",") } }] } };
          const run = engine.run(["pdf.render"], job, src.bytes, "in.pdf");
          const res = await run.promise;
          const outs = engineOutputs(res);
          if (outs.length !== batch.length) throw new Error("The renderer returned an unexpected number of pages.");
          batch.forEach((w, i) => {
            const url = URL.createObjectURL(new Blob([outs[i].data], { type: "image/png" }));
            const k = R.key(w.src, w.idx, w.dpi);
            R.cache.set(k, url);
            const pk = `${w.src}:${w.idx}`;
            if (!R.pages.has(pk)) R.pages.set(pk, new Map());
            R.pages.get(pk).set(w.dpi, url);
          });
          R.error = null;
        } catch (e) {
          for (const w of batch) R.failed.add(R.key(w.src, w.idx, w.dpi));
          R.error = engineErr(e);
        } finally {
          for (const w of batch) R.inflight.delete(R.key(w.src, w.idx, w.dpi));
          R.busy = false;
        }
        R.evict();
        for (const fn of R.listeners) fn();
        if (!disposed) setTimeout(() => R.pump(), 0);
      },
      /** Forget the pictures of a file. */
      drop(src) { for (const [k, url] of R.cache) if (k.startsWith(`${src}:`)) { R.cache.delete(k); URL.revokeObjectURL(url); } for (const k of [...R.pages.keys()]) if (k.startsWith(`${src}:`)) R.pages.delete(k); },
      evict() {
        if (R.cache.size <= 600) return;
        const keep = R.wantedKeys || new Set();
        for (const [k, url] of R.cache) {
          if (R.cache.size <= 500) break;
          if (keep.has(k)) continue;
          R.cache.delete(k);
          const [src, idx, dpi] = k.split(":");
          R.pages.get(`${src}:${idx}`)?.delete(Number(dpi));
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
      },
    };
    cleanups.push(() => { disposed = true; for (const url of R.cache.values()) URL.revokeObjectURL(url); for (const a of S.assets.values()) if (a.url) URL.revokeObjectURL(a.url); });

    /* ------------------------------------------------ sources and pages */
    const SRC_CLASSES = 6;
    async function addPdfSource(name, bytes) {
      const infos = await L.pageInfo(bytes);
      const src = { id: uid("s"), name, kind: "pdf", bytes, n: infos.length, sizes: infos.map((i) => ({ w: i.w, h: i.h })), color: S.sources.size % SRC_CLASSES, size: bytes.length, form: await readForm(bytes).catch(() => null) };
      S.sources.set(src.id, src);
      return src;
    }
    async function makeAsset(bytes, mime, name, opts) {
      const prep = await prepareImage(bytes, mime, opts);
      const a = { id: uid("a"), bytes: prep.bytes || bytes, mime: prep.mime || mime, w: prep.w, h: prep.h, url: prep.url, pdf: prep.pdf, name: name || "" };
      S.assets.set(a.id, a);
      return a;
    }
    async function addImageSource(name, bytes, mime) {
      const a = await makeAsset(bytes, mime, name);
      let pw = a.w * 0.75, ph = a.h * 0.75;
      const m = Math.max(pw, ph);
      const f = m > 842 ? 842 / m : m < 400 ? 400 / m : 1;
      pw = round1(pw * f); ph = round1(ph * f);
      const src = { id: uid("s"), name, kind: "image", n: 1, sizes: [{ w: pw, h: ph }], color: S.sources.size % SRC_CLASSES, size: bytes.length, asset: a.id };
      S.sources.set(src.id, src);
      return src;
    }
    const pagesOfSource = (src) => Array.from({ length: src.n }, (_, i) => ({ id: nextId(), src: src.id, idx: i, blank: null, rot: 0, annots: [] }));

    /** Read dropped, picked or pasted files into pages. Returns the new pages (not yet added). */
    async function readFiles(files, hooks) {
      const out = [];
      for (const f of files) {
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const kind = sniff(bytes);
          if (kind === "pdf") {
            let data = bytes;
            for (;;) {
              try { out.push(...pagesOfSource(await addPdfSource(f.name || "document.pdf", data))); break; } catch (e) {
                if (e && e.code === "ENCRYPTED" && hooks && hooks.password) {
                  const unlocked = await hooks.password(f.name, bytes);
                  if (!unlocked) { toast(`${f.name} was skipped (password-protected).`); break; }
                  data = unlocked;
                  continue;
                }
                throw e;
              }
            }
          } else if (kind) {
            out.push(...pagesOfSource(await addImageSource(f.name || "image", bytes, kind)));
          } else toast(`${f.name || "That file"} is not a PDF or a picture, so it was skipped.`);
        } catch (e) {
          toast(`${f.name || "A file"}: ${e && e.message ? e.message : "could not be read."}`);
        }
      }
      return out;
    }

    /* ------------------------------------------------ page operations (each is one history entry) */
    const selectedIds = () => S.pages.filter((p) => S.sel.has(p.id)).map((p) => p.id);
    function targetIds() {
      const ids = selectedIds();
      if (ids.length) return ids;
      if (S.view === "page" && S.cur) return [S.cur];
      return [];
    }
    /** Rotate every annotation with the page, so the marks stay where they were on the paper. */
    function turnAnnots(annots, dir, size) {
      const W = size.w, H = size.h; // size before the turn
      const mapPt = dir > 0 ? ([x, y]) => [round1(H - y), round1(x)] : ([x, y]) => [round1(y), round1(W - x)];
      return annots.map((a) => {
        if (BOX_TYPES.has(a.type)) {
          const [cx, cy] = mapPt([a.cx, a.cy]);
          return { ...a, cx, cy, rot: a.type === "note" ? 0 : (((a.rot || 0) + dir) % 360 + 360) % 360 };
        }
        if (a.type === "tedit") {
          const c = [mapPt([a.box.x0, a.box.y0]), mapPt([a.box.x1, a.box.y1])];
          const t = { ...a, box: { x0: Math.min(c[0][0], c[1][0]), y0: Math.min(c[0][1], c[1][1]), x1: Math.max(c[0][0], c[1][0]), y1: Math.max(c[0][1], c[1][1]) } };
          if (a.at) { t.at = mapPt(a.at); t.ang = (a.ang || 0) + dir; }
          if (a.quad) t.quad = a.quad.map(mapPt);
          return t;
        }
        return { ...a, pts: a.pts.map(mapPt) };
      });
    }
    function rotatePages(ids, dir) {
      if (!ids.length) return;
      const set = new Set(ids);
      S.pages = S.pages.map((p) => (set.has(p.id) ? { ...p, rot: (((p.rot + dir) % 360) + 360) % 360, annots: p.annots.length ? turnAnnots(p.annots, dir, pageSize(p)) : p.annots, ...(p.box ? { box: turnBox(p.box, dir) } : {}) } : p));
      commit(dir > 0 ? "Rotate right" : "Rotate left");
    }
    function deletePages(ids) {
      if (!ids.length) return;
      const set = new Set(ids);
      if (set.size >= S.pages.length) { toast("A document needs at least one page. Use New to start over."); return; }
      const idx = Math.min(...ids.map(pageIndex));
      S.pages = S.pages.filter((p) => !set.has(p.id));
      const near = S.pages[Math.min(idx, S.pages.length - 1)];
      S.sel = new Set(near ? [near.id] : []);
      S.focusId = near ? near.id : null;
      if (S.view === "page") S.cur = near ? near.id : null;
      commit(ids.length === 1 ? "Delete page" : `Delete ${ids.length} pages`);
    }
    function cloneAnnots(annots) { return annots.map((a) => ({ ...JSON.parse(JSON.stringify(a)), id: uid("n") })); }
    function duplicatePages(ids) {
      if (!ids.length) return;
      const set = new Set(ids);
      const out = [], created = [];
      for (const p of S.pages) {
        out.push(p);
        if (set.has(p.id)) { const c = { ...p, id: nextId(), annots: cloneAnnots(p.annots) }; out.push(c); created.push(c.id); }
      }
      S.pages = out;
      S.sel = new Set(created);
      S.focusId = created[0];
      commit(ids.length === 1 ? "Duplicate page" : `Duplicate ${ids.length} pages`);
    }
    function insertPages(pages, at, label) {
      if (!pages.length) return;
      const i = clamp(at, 0, S.pages.length);
      S.pages = [...S.pages.slice(0, i), ...pages, ...S.pages.slice(i)];
      S.sel = new Set(pages.map((p) => p.id));
      S.anchor = pages[0].id;
      S.focusId = pages[0].id;
      commit(label || `Insert ${plural(pages.length, "page")}`);
    }
    function blankLike(i) {
      const ref = S.pages[clamp(i, 0, Math.max(0, S.pages.length - 1))];
      const fr = ref ? frameOf(ref) : null;
      const sz = fr ? { w: fr.W, h: fr.H } : { w: 595.28, h: 841.89 };
      return { id: nextId(), src: null, idx: 0, blank: { w: sz.w, h: sz.h }, rot: 0, annots: [] };
    }
    function insertBlank(at) { insertPages([blankLike(Math.max(0, at - 1))], at, "Insert blank page"); }
    /** Move the pages `ids` so that they start at position `to` of the list that remains. */
    function movePages(ids, to) {
      const set = new Set(ids);
      const moving = S.pages.filter((p) => set.has(p.id));
      const rest = S.pages.filter((p) => !set.has(p.id));
      const i = clamp(to, 0, rest.length);
      const next = [...rest.slice(0, i), ...moving, ...rest.slice(i)];
      if (next.every((p, k) => p === S.pages[k])) return false;
      S.pages = next;
      commit(ids.length === 1 ? "Move page" : `Move ${ids.length} pages`);
      return true;
    }
    function selectOnly(ids) { S.sel = new Set(ids); S.anchor = ids[0] || null; if (ids[0]) S.focusId = ids[0]; }

    /* ================================================================ annotation drawing (shared by thumbnails, page view and flatten) */
    const textFont = (a) => ({ family: TEXT_FAMILY[a.font === "mono" ? "mono" : "sans"], weight: a.bold ? "700" : "400", style: a.italic ? "italic" : "normal" });
    function withLayout(a) { return a.type === "text" ? { ...a, h: round1(Math.max(a.size * 1.2, L.textLayout(a).h)) } : a; }
    /** SVG for one annotation, in the page's displayed space (points). `o.inline` embeds pictures as data URLs. */
    function annotSvg(a, o) {
      const opt = o || {};
      const g = s("g", { "data-aid": a.id, class: `ed-pdf-an ed-pdf-an-${a.type}` });
      const place = () => g.setAttribute("transform", `translate(${a.cx} ${a.cy}) rotate(${a.rot || 0})`);
      const hw = (a.w || 0) / 2, hh = (a.h || 0) / 2;
      switch (a.type) {
        case "text": {
          place();
          const lay = L.textLayout(a);
          const f = textFont(a);
          const anchor = a.align === "center" ? "middle" : a.align === "right" ? "end" : "start";
          const x = a.align === "center" ? 0 : a.align === "right" ? hw : -hw;
          g.append(s("rect", { x: -hw, y: -lay.h / 2, width: a.w, height: lay.h, fill: "transparent", class: "ed-pdf-hit" }));
          const t = s("text", { "font-family": f.family, "font-size": a.size, "font-weight": f.weight, "font-style": f.style, fill: a.color, "text-anchor": anchor, "xml:space": "preserve", class: "ed-pdf-an-text" });
          lay.lines.forEach((ln, i) => t.append(s("tspan", { x, y: -lay.h / 2 + lay.ascent + i * lay.lh }, ln.length ? ln : "​")));
          g.append(t);
          break;
        }
        case "highlight":
          place();
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: a.color, style: "mix-blend-mode:multiply" }));
          break;
        case "underline":
        case "strike": {
          place();
          const lw = markLine(a);
          const y = a.type === "underline" ? hh - lw / 2 : 0;
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "transparent", class: "ed-pdf-hit" }),
            s("line", { x1: -hw, y1: y, x2: hw, y2: y, stroke: a.color, "stroke-width": lw, "stroke-linecap": "butt" }));
          break;
        }
        case "note": {
          place();
          const k = a.w / 24;
          const icon = s("g", { transform: `translate(${-hw} ${-hh}) scale(${k})` });
          icon.append(s("path", { d: "M3 3.5h18a1.5 1.5 0 011.5 1.5v11a1.5 1.5 0 01-1.5 1.5H10l-5 4.5V17.5H3A1.5 1.5 0 011.5 16V5A1.5 1.5 0 013 3.5z", fill: a.color, stroke: "#1f2328", "stroke-width": 1.2, "stroke-linejoin": "round" }),
            s("path", { d: "M6 8.5h12 M6 12.5h8", stroke: "#1f2328", "stroke-width": 1.4, "stroke-linecap": "round" }));
          g.append(s("rect", { x: -hw - 4, y: -hh - 4, width: a.w + 8, height: a.h + 8, fill: "transparent", class: "ed-pdf-hit" }), icon);
          if (!opt.inline) g.append(s("title", {}, a.text ? a.text.slice(0, 300) : "Empty note"));
          break;
        }
        case "tedit": {
          // an edit of the PDF's own text: the old line covered with its background colour, the new words drawn over it
          // (the export removes the old glyphs from the file for real; this is only the picture of it)
          const b = a.box || { x0: 0, y0: 0, x1: 0, y1: 0 };
          g.style.pointerEvents = "none";
          g.append(s("rect", { x: b.x0 - 0.8, y: b.y0 - 0.8, width: Math.max(0, b.x1 - b.x0 + 1.6), height: Math.max(0, b.y1 - b.y0 + 1.6), fill: a.bg || "#ffffff", class: "ed-pdf-tedit-cover" }));
          if (a.pic) {
            // a changed picture: the new one fitted inside the old one's place (quad = its top-left, top-right and bottom-left corners)
            const asset = a.img ? S.assets.get(a.img) : null;
            if (asset) {
              const [o, x, y] = a.quad;
              const bw = Math.hypot(x[0] - o[0], x[1] - o[1]) || 1, bh = Math.hypot(y[0] - o[0], y[1] - o[1]) || 1;
              const im = s("image", { x: 0, y: 0, width: bw, height: bh, preserveAspectRatio: "xMidYMid meet", transform: `matrix(${(x[0] - o[0]) / bw} ${(x[1] - o[1]) / bw} ${(y[0] - o[0]) / bh} ${(y[1] - o[1]) / bh} ${o[0]} ${o[1]})` });
              im.setAttribute("href", opt.inline && asset.dataUrl ? asset.dataUrl : asset.url);
              g.append(im);
            }
          } else if (a.text) g.append(s("text", { transform: `translate(${a.at[0]} ${a.at[1]}) rotate(${a.ang || 0})`, "font-family": TEXT_FAMILY[a.fam] || TEXT_FAMILY.sans, "font-size": a.vsize, "font-weight": a.bold ? 700 : 400, "font-style": a.italic ? "italic" : "normal", fill: a.color || "#000000", "xml:space": "preserve", class: "ed-pdf-tedit-text" }, a.text));
          break;
        }
        case "whiteout":
          place();
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "#ffffff", class: "ed-pdf-whiteout" }));
          break;
        case "redact":
          place();
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "#000000", class: "ed-pdf-redact" }));
          break;
        case "rect":
          place();
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: a.fill || "none", stroke: a.width > 0 ? a.color : "none", "stroke-width": a.width, "pointer-events": a.fill ? "all" : "stroke" }));
          if (!a.fill) g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "none", stroke: "transparent", "stroke-width": Math.max(a.width, 12), class: "ed-pdf-hit" }));
          break;
        case "ellipse":
          place();
          g.append(s("ellipse", { cx: 0, cy: 0, rx: hw, ry: hh, fill: a.fill || "none", stroke: a.width > 0 ? a.color : "none", "stroke-width": a.width, "pointer-events": a.fill ? "all" : "stroke" }));
          if (!a.fill) g.append(s("ellipse", { cx: 0, cy: 0, rx: hw, ry: hh, fill: "none", stroke: "transparent", "stroke-width": Math.max(a.width, 12), class: "ed-pdf-hit" }));
          break;
        case "line":
        case "arrow": {
          const [p1, p2] = a.pts;
          const w = Math.max(0.25, a.width);
          if (a.type === "arrow") {
            const hd = L.arrowHead(p1, p2, w);
            g.append(s("line", { x1: p1[0], y1: p1[1], x2: hd.base[0], y2: hd.base[1], stroke: a.color, "stroke-width": w, "stroke-linecap": "round" }),
              s("polygon", { points: `${hd.tip.join(",")} ${hd.left.join(",")} ${hd.right.join(",")}`, fill: a.color }));
          } else g.append(s("line", { x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], stroke: a.color, "stroke-width": w, "stroke-linecap": "round" }));
          g.append(s("line", { x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], stroke: "transparent", "stroke-width": Math.max(w, 14), class: "ed-pdf-hit" }));
          break;
        }
        case "ink": {
          const d = pathD(L.smooth(a.pts));
          g.append(s("path", { d, fill: "none", stroke: a.color, "stroke-width": a.width, "stroke-linecap": "round", "stroke-linejoin": "round" }),
            s("path", { d, fill: "none", stroke: "transparent", "stroke-width": Math.max(a.width, 14), "stroke-linecap": "round", "stroke-linejoin": "round", class: "ed-pdf-hit" }));
          break;
        }
        case "sig": {
          place();
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "transparent", class: "ed-pdf-hit" }));
          const p = s("g", { fill: "none", stroke: a.color, "stroke-width": Math.max(0.2, (a.lw || 0.012) * a.w), "stroke-linecap": "round", "stroke-linejoin": "round" });
          for (const st of a.strokes || []) p.append(s("path", { d: pathD(L.smooth(st.map(([u, v]) => [(u - 0.5) * a.w, (v - 0.5) * a.h]))) }));
          g.append(p);
          break;
        }
        case "image": {
          place();
          const asset = S.assets.get(a.img);
          if (asset) {
            const im = s("image", { x: -hw, y: -hh, width: a.w, height: a.h, preserveAspectRatio: "none" });
            im.setAttribute("href", opt.inline && asset.dataUrl ? asset.dataUrl : asset.url);
            g.append(im);
          }
          g.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, fill: "transparent", class: "ed-pdf-hit" }));
          break;
        }
        default: break;
      }
      return g;
    }
    /** Line weight of an underline or strike-out: a little under a tenth of the text height it marks. */
    function markLine(a) { return clamp(round1(a.h * 0.08), 0.75, 4); }
    function pathD(segs) {
      return segs.map((sg) => `${sg[0]}${sg.slice(1).map(round2).join(" ")}`).join(" ");
    }
    const round2 = (v) => Math.round(v * 100) / 100;
    function fillOverlay(svgEl, page, ps) {
      svgEl.setAttribute("viewBox", `0 0 ${ps.w} ${ps.h}`);
      svgEl.textContent = "";
      for (const a of page.annots) { const n = annotSvg(a); n._a = a; svgEl.append(n); }
    }

    /* ================================================================ interface skeleton */
    const ui = {};
    const root = h("div", { class: "ed-pdf", "data-ed-view": "organize", "data-empty": "true", "data-tool": "select" });
    ui.root = root;

    const TOUCH = matchMedia("(pointer: coarse)").matches; // hints say "tap", never click, Shift or Press
    /** dblclick for the mouse, a second tap within 400 ms for touch (phones send dblclick unreliably). */
    const onDouble = (node, fn) => {
      let fired = 0, t = 0, px = 0, py = 0;
      node.addEventListener("dblclick", (e) => { if (performance.now() - fired < 700) return; fired = performance.now(); fn(e); });
      node.addEventListener("pointerup", (e) => {
        if (e.pointerType === "mouse") return;
        const n = performance.now();
        if (n - t < 400 && Math.hypot(e.clientX - px, e.clientY - py) < 28) { t = 0; if (n - fired < 700) return; fired = n; fn(e); } else { t = n; px = e.clientX; py = e.clientY; }
      });
    };
    const goBack = () => {
      if (typeof ctx.close === "function") return ctx.close();
      if (typeof ctx.back === "function") return ctx.back();
      if (typeof ctx.goHome === "function") return ctx.goHome();
      if (history.length > 1) history.back();
    };
    const iconBtn = (icon, label, onClick, extra) => h("button", { type: "button", class: `ed-pdf-btn ed-pdf-btn--icon${extra && extra.class ? " " + extra.class : ""}`, title: label, "aria-label": label, onClick }, ico(icon));

    ui.name = h("input", { class: "ed-pdf-name", type: "text", "aria-label": "File name", autocomplete: "off", spellcheck: "false", maxlength: "80", onInput: () => { S.name = ui.name.value.replace(/[\\/:*?"<>|]+/g, "_"); ui.name.style.width = `${clamp(S.name.length + 1, 8, 26)}ch`; ui.frame.touch(); }, onChange: () => { if (!ui.name.value.trim()) { S.name = "document"; ui.name.value = S.name; } } });
    ui.meta = h("span", { class: "ed-pdf-meta" });
    ui.segPages = h("button", { type: "button", class: "ed-pdf-seg-btn", onClick: () => setView("organize") }, ico("grid", 16), h("span", { text: "Pages" }));
    ui.segEdit = h("button", { type: "button", class: "ed-pdf-seg-btn", onClick: () => { const id = S.cur || [...S.sel][0] || S.focusId || S.pages[0]?.id; if (id) openPage(id); } }, ico("pencil", 16), h("span", { text: "Edit page" }));
    ui.zoomOut = iconBtn("zoomOut", "Zoom out (−)", () => zoomBy(-1));
    ui.zoomIn = iconBtn("zoomIn", "Zoom in (+)", () => zoomBy(1));
    ui.zoomLabel = h("button", { type: "button", class: "ed-pdf-zoomlabel", title: "Fit page (0)", "aria-label": "Fit page", onClick: () => zoomFit() });
    const isPhone = () => window.matchMedia("(max-width: 760px)").matches;
    ui.editText = h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--ghost ed-pdf-edittext", title: "Edit text (E): change the PDF’s own words", "aria-label": "Edit text", onClick: () => editText() }, ico("editText", 16), h("span", { text: "Edit text" }));
    if (!isPhone()) ui.editText.setAttribute("data-fr-pin", ""); // on a phone it is first in the tool strip
    ui.findBtn = iconBtn("search", "Find text (⌘F)", () => openFind(), { class: "ed-pdf-findbtn" });
    ui.findBtn.setAttribute("data-fr-pin", ""); // stays in the bar longer than the view switch and zoom: phones keep it
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · view, zoom · add new · help · more · export.
    const FR = window.OXI_EDFRAME;
    ui.frame = FR.create({
      editor: "pdf", root, ctx, title: "PDF editor", name: ui.name, ext: h("span", { class: "ed-pdf-ext", text: ".pdf" }), meta: ui.meta,
      back: { run: goBack },
      undo: { run: () => undo() }, redo: { run: () => redo() },
      extra: [h("div", { class: "ed-pdf-seg", role: "group", "aria-label": "View" }, ui.segPages, ui.segEdit), ui.editText, h("div", { class: "ed-pdf-group ed-pdf-zoomgroup", role: "group", "aria-label": "Zoom" }, ui.zoomOut, ui.zoomLabel, ui.zoomIn), ui.findBtn],
      open: { run: () => pickFiles(S.pages.length ? insertAfterSelection() : 0), text: "Add", label: "Add PDFs or pictures as pages" },
      newDoc: { run: () => newDocument(), label: "New document", title: "New document", cls: "ed-pdf-newbtn" },
      help: { run: () => openShortcuts() },
      exportBtn: { run: () => openExport() },
      doc: { docs, name: () => (S.pages.length ? S.name : null), save: saveSession, restore: restoreSession, reset: clearDocument, file: { best: () => "pdf", why: fileLoss, write: async () => new Blob([await buildVector(S.pages, {})], { type: "application/pdf" }) } },
    });
    ui.undo = ui.frame.undo; ui.redo = ui.frame.redo; ui.help = ui.frame.help; ui.newBtn = ui.frame.newDoc; ui.exportBtn = ui.frame.exportBtn;
    ui.top = ui.frame.header;

    ui.tools = h("nav", { class: "ed-pdf-tools", "aria-label": "Tools" });
    // The tool strip never scrolls: what does not fit (a phone's bottom bar, a short window) waits in its More menu.
    ui.toolsFit = FR.fit(ui.tools, { label: "More tools", cls: "ed-pdf-tool", text: true, textCls: "ed-pdf-tool-lbl", iconSize: 20 });
    if (ctx && typeof ctx.onCleanup === "function") ctx.onCleanup(() => ui.toolsFit.destroy());
    ui.org = h("div", { class: "ed-pdf-org", tabindex: "-1" });
    ui.grid = h("div", { class: "ed-pdf-grid", role: "listbox", "aria-multiselectable": "true", "aria-label": "Pages" });
    ui.org.append(ui.grid);
    ui.pv = h("div", { class: "ed-pdf-pv", tabindex: "-1" });
    ui.sheet = h("div", { class: "ed-pdf-sheet" });
    ui.pframe = h("div", { class: "ed-pdf-pframe" }, ui.sheet);
    ui.pbox = h("div", { class: "ed-pdf-pbox" }, ui.pframe); // the size the page takes; while zooming the page itself is only scaled
    ui.pv.append(ui.pbox);
    ui.qbar = h("div", { class: "ed-pdf-qbar", role: "toolbar", "aria-label": "Selected mark" });
    ui.zoomPill = h("div", { class: "ed-pdf-zoompill" }, iconBtn("zoomOut", "Zoom out", () => zoomBy(-1)), iconBtn("fit", "Fit page", () => zoomFit()), iconBtn("zoomIn", "Zoom in", () => zoomBy(1)));
    ui.renderNote = h("div", { class: "ed-pdf-note", role: "status", hidden: true });
    ui.editNote = h("div", { class: "ed-pdf-editnote", role: "status", hidden: true });
    ui.veil = h("div", { class: "ed-pdf-veil", "aria-hidden": "true" }, h("div", {}, ico("fileIn", 28), h("b", { text: "Drop to add pages" }), h("span", { text: "PDFs and pictures" })));

    const emptyInput = h("input", { type: "file", multiple: true, accept: "application/pdf,.pdf,image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif", hidden: true });
    emptyInput.addEventListener("change", () => { const fs = [...emptyInput.files]; emptyInput.value = ""; if (fs.length) addFilesAt(fs, S.pages.length); });
    ui.fileInput = emptyInput;
    ui.empty = FR.home({
      cls: "ed-pdf-empty", icon: ico("fileIn", 30), title: "Open a PDF",
      sub: `${TOUCH ? "Choose PDFs or pictures, or paste them." : "Drop PDFs or pictures here, choose files, or paste."} PNG, JPEG and WebP become pages.`,
      open: () => emptyInput.click(), recent: ui.frame.recent,
      actions: [{ label: "Choose files", primary: true, icon: ico("plus", 16), run: () => emptyInput.click() }, { label: "Try a sample", run: () => openSample() }],
    });

    ui.engMeter = EP.meter({ stage: true, quiet: true });
    ui.find = h("div", { class: "ed-pdf-find", role: "search", hidden: true });
    ui.stage = h("main", { class: "ed-pdf-stage" }, ui.find, ui.org, ui.pv, ui.empty, ui.qbar, ui.zoomPill, ui.renderNote, ui.editNote, ui.engMeter, ui.veil, emptyInput);
    ui.inspector = h("aside", { class: "ed-pdf-inspector", "aria-label": "Properties" });
    ui.sheetHandle = h("button", { type: "button", class: "ed-pdf-sheethandle", "aria-label": "Close properties", onClick: () => { S.sheet = false; refreshInspector(); } }, h("span"));
    ui.strip = h("div", { class: "ed-pdf-strip", role: "tablist", "aria-label": "Pages" });
    ui.body = h("div", { class: "ed-pdf-body" }, ui.tools, ui.stage, ui.inspector, ui.sheetHandle);
    root.append(ui.top, ui.body, ui.strip);
    mount.append(root);

    /* ------------------------------------------------ top bar and tool strip */
    function describeDoc() {
      const n = S.pages.length;
      const files = [...S.sources.values()].filter((x) => S.pages.some((p) => p.src === x.id)).length;
      return `${plural(n, "page")}${files > 1 ? ` · ${files} files` : ""}`;
    }
    function zoomPct() { return Math.round((currentScale() / (96 / 72)) * 100); }
    function paintZoom() { ui.zoomLabel.textContent = S.view === "page" ? `${zoomPct()}%` : `${Math.round((S.thumbW / 168) * 100)}%`; }
    function refreshTop() {
      const has = S.pages.length > 0;
      root.dataset.empty = has ? "false" : "true";
      root.dataset.edView = S.view;
      root.dataset.tool = S.tool;
      if (document.activeElement !== ui.name) ui.name.value = S.name;
      ui.name.style.width = `${clamp(S.name.length + 1, 8, 26)}ch`;
      ui.meta.textContent = has ? describeDoc() : "";
      ui.segPages.setAttribute("aria-pressed", String(S.view === "organize"));
      ui.segEdit.setAttribute("aria-pressed", String(S.view === "page"));
      ui.frame.empty(!has);
      for (const b of [ui.segPages, ui.segEdit]) b.disabled = !has;
      ui.undo.disabled = !canUndo();
      ui.redo.disabled = !canRedo();
      ui.undo.title = canUndo() ? `Undo ${hist.list[hist.i].label} (${FR.MOD}Z)` : `Undo (${FR.MOD}Z)`;
      ui.redo.title = canRedo() ? `Redo ${hist.list[hist.i + 1].label} (${FR.SHIFT}${FR.MOD}Z)` : `Redo (${FR.SHIFT}${FR.MOD}Z)`;
      paintZoom();
      ui.zoomOut.disabled = !has;
      ui.zoomIn.disabled = !has;
      ui.findBtn.disabled = !has;
      ui.editText.disabled = !has;
      ui.editText.setAttribute("aria-pressed", String(S.view === "page" && S.tool === "edittext"));
      ui.findBtn.setAttribute("aria-pressed", String(Boolean(F.open)));
    }
    function toolBtn(icon, label, key, onClick, pressed, disabled) {
      return h("button", { type: "button", class: "ed-pdf-tool", title: key ? `${label} (${key})` : label, "aria-label": label, "aria-pressed": pressed === undefined ? null : String(pressed), disabled: Boolean(disabled), onClick }, ico(icon, 20), h("span", { class: "ed-pdf-tool-lbl", text: label }));
    }
    function refreshTools() {
      ui.tools.textContent = "";
      const has = S.pages.length > 0;
      if (S.view === "organize") {
        const ids = selectedIds();
        const n = ids.length;
        ui.tools.append(
          toolBtn("editText", "Edit text", "E", () => editText(), undefined, !has),
          h("span", { class: "ed-pdf-tool-sep" }),
          toolBtn("filePlus", "Add file", "⌘O", () => pickFiles(insertAfterSelection()), undefined, false),
          toolBtn("plus", "Blank page", "", () => insertBlank(insertAfterSelection()), undefined, !has),
          h("span", { class: "ed-pdf-tool-sep" }),
          toolBtn("rotL", "Rotate left", "⇧R", () => rotatePages(targetIds(), -90), undefined, !n),
          toolBtn("rotR", "Rotate right", "R", () => rotatePages(targetIds(), 90), undefined, !n),
          toolBtn("copy", "Duplicate", "⌘D", () => duplicatePages(targetIds()), undefined, !n),
          toolBtn("crop", "Crop and resize", "", () => openCrop(targetIds()), undefined, !n),
          toolBtn("trash", "Delete", "Del", () => deletePages(targetIds()), undefined, !n),
          h("span", { class: "ed-pdf-tool-sep" }),
          toolBtn("extract", "Extract", "", () => extractSelection(), undefined, !n),
          toolBtn("split", "Split", "", () => openSplit(), undefined, !has),
        );
      } else {
        for (const [id, icon, label, key, note] of TOOLS) {
          const b = toolBtn(icon, label, key, () => chooseTool(id), S.tool === id, !has);
          if (note) b.title = `${label} (${key}): ${note}`;
          ui.tools.append(b);
        }
      }
      ui.tools.append(h("span", { class: "ed-pdf-grow" }), h("button", { type: "button", class: "ed-pdf-tool ed-pdf-tool--sheet", title: "Properties", "aria-label": "Properties", "data-fr-pin": "", onClick: () => { S.sheet = !S.sheet; refreshInspector(); } }, ico("sliders", 20), h("span", { class: "ed-pdf-tool-lbl", text: "Options" })));
    }
    function setView(v) {
      if (v === "page" && !S.cur) return;
      pageZoom.finish(); gridZoom.finish();
      S.view = v;
      S.editing = null;
      if (v === "organize") { S.tool = "select"; S.annSel = null; }
      refresh({ structure: true });
      if (v === "organize" && S.cur) scrollThumbIntoView(S.cur, true);
    }
    function openPage(id) {
      if (!pageById(id)) return;
      pageZoom.finish(); gridZoom.finish();
      S.cur = id;
      S.view = "page";
      S.annSel = null;
      S.editing = null;
      selectOnly([id]);
      refresh({ structure: true });
      ui.pv.scrollTop = 0;
    }
    function gotoPageDelta(d) {
      const i = pageIndex(S.cur);
      const next = S.pages[clamp(i + d, 0, S.pages.length - 1)];
      if (next && next.id !== S.cur) { pageZoom.finish(); S.cur = next.id; S.annSel = null; S.editing = null; selectOnly([next.id]); refresh({ structure: true }); ui.pv.scrollTop = 0; }
    }
    /** Edit text from anywhere: on the open page, else on the selected or first one. Again: back to Select. */
    function editText() {
      if (S.view === "page") { chooseTool(S.tool === "edittext" ? "select" : "edittext"); return; }
      const id = [...S.sel][0] || S.cur || S.pages[0]?.id;
      if (!id) return;
      S.tool = "edittext";
      openPage(pageById(id) ? id : S.pages[0].id);
    }
    function chooseTool(id) {
      if (S.view !== "page") return;
      if (id === "image") { S.tool = "select"; pickImageForPage(); refresh(); return; }
      if (id === "sign") { S.tool = "select"; refresh(); openSignature(); return; }
      if (id === "date") { S.tool = "select"; placeDate(); return; }
      S.tool = id;
      if (id !== "select") S.annSel = null;
      refresh();
      if (S.sheet === false && window.matchMedia("(max-width: 760px)").matches && id !== "select") { /* options stay one tap away */ }
    }
    function insertAfterSelection() {
      const idx = S.pages.map((p, i) => (S.sel.has(p.id) ? i : -1)).filter((i) => i >= 0);
      return idx.length ? Math.max(...idx) + 1 : S.pages.length;
    }

    /* ================================================================ paper (a page picture with its marks) */
    const NONE = new Set();
    /** Show a picture of a page. One of the same page replaces the last only once it is decoded, so a sharper picture never
     *  flashes. eds: the text edits it already has in it (their stand-ins are hidden). */
    function setPicture(pp, url, of, eds) {
      const same = pp.of === of && pp.url && !pp.img.hidden;
      if (pp.next && pp.next.url === url) return;
      pp.next = null;
      if (pp.url === url) { if (pp.eds !== eds) { pp.eds = eds; markBaked(pp); } return; }
      if (!same) { pp.url = url; pp.of = of; pp.eds = eds; pp.img.src = url; markBaked(pp); return; }
      const img = pp.img.cloneNode(false), next = { url };
      pp.next = next;
      img.src = url;
      img.decode().catch(() => {}).then(() => {
        if (pp.next !== next) return;
        pp.next = null;
        img.style.cssText = pp.img.style.cssText;
        pp.img.replaceWith(img);
        pp.img = img; pp.url = url; pp.eds = eds;
        markBaked(pp);
      });
    }
    /** Hide the stand-ins of text edits that the picture shows for real. */
    function markBaked(pp) {
      if (pp === ui.paper) { for (const n of annNodes.values()) n.classList.toggle("is-baked", pp.eds.has(n._a)); } else if (pp.ov) for (const n of pp.ov.children) n.classList.toggle("is-baked", pp.eds.has(n._a));
    }
    /* A page whose own text was changed is drawn from the changed file, a one-page PDF made the way the export makes it, so
     * what the editor shows is what the file will hold. */
    const REAL = new Map(); // "source:page:edits" → {id, kind, bytes, eds, err}
    const realById = new Map();
    let realChain = Promise.resolve(), realN = 0;
    const teditsOf = (p) => (p.annots.length ? p.annots.filter((a) => a.type === "tedit") : []);
    function realOf(page) {
      const src = srcOf(page), eds = teditsOf(page);
      if (!eds.length || !src || src.kind !== "pdf") return null;
      const key = `${src.id}:${page.idx}:${sigOf(eds)}`;
      let r = REAL.get(key);
      if (!r) {
        r = { id: `~${++realN}`, kind: "pdf", bytes: null, eds: new Set(eds), err: null };
        REAL.set(key, r); realById.set(r.id, r);
        realChain = realChain.then(async () => {
          if (disposed || !S.pages.some((p) => p.annots.length && p.src === src.id && sigOf(teditsOf(p)) === sigOf(eds))) { REAL.delete(key); realById.delete(r.id); return; }
          try {
            const done = await PT.patch(src.bytes, [planOf(page.idx, eds, false)]);
            r.bytes = new Uint8Array(await L.build({ sources: { a: done.bytes }, images: {}, pages: [{ kind: "pdf", src: "a", idx: done.idx[0], rot: 0, annots: [] }], opts: {} }));
          } catch (e) { r.err = e; if (e && e.code) toast(e.message); }
          scheduleWant();
        });
        if (REAL.size > 60) { const [k0, r0] = REAL.entries().next().value; REAL.delete(k0); realById.delete(r0.id); R.drop(r0.id); }
      } else if (![...r.eds].every((a) => eds.includes(a))) r.eds = new Set(eds); // the same edits, read back from history or a session
      return r;
    }
    function buildPaper(withOverlay) {
      const img = h("img", { class: "ed-pdf-paper-img", alt: "", draggable: "false", decoding: "async" });
      const paper = h("div", { class: "ed-pdf-paper" }, img);
      const o = { paper, img, ov: null, ovKey: null, url: "", of: "", eds: NONE };
      if (withOverlay) { o.ov = s("svg", { class: "ed-pdf-paper-ov", preserveAspectRatio: "none", "aria-hidden": "true" }); paper.append(o.ov); }
      return o;
    }
    /** Lay a page into a box of boxW x boxH pixels. Returns the pixels-per-point factor. whole: the page as it is in the
     *  file, without its crop or new paper size (the page view and the crop dialog clip it themselves). */
    function fillPaper(pp, page, boxW, boxH, want, prio, whole) {
      const ps = pageSize(page), base = baseSize(page), fr = whole ? frameOf({ ...page, box: null }) : frameOf(page);
      const boxed = !whole && hasBox(page);
      const kf = Math.min(boxW / fr.W, boxH / fr.H);
      const k = kf * fr.k; // pixels per point of the page itself
      const pw = ps.w * k, ph = ps.h * k, bw = base.w * k, bh = base.h * k, ox = fr.ox * kf, oy = fr.oy * kf;
      const st = pp.paper.style;
      st.width = `${fr.W * kf}px`; st.height = `${fr.H * kf}px`;
      pp.paper.classList.toggle("has-box", boxed);
      const im = pp.img.style;
      im.width = `${bw}px`; im.height = `${bh}px`; im.left = `${ox + (pw - bw) / 2}px`; im.top = `${oy + (ph - bh) / 2}px`;
      if (pp.ov) { const os = pp.ov.style; if (boxed) { os.left = `${ox}px`; os.top = `${oy}px`; os.width = `${pw}px`; os.height = `${ph}px`; os.inset = "auto"; } else os.cssText = ""; }
      im.transform = page.rot ? `rotate(${page.rot}deg)` : "";
      const src = srcOf(page);
      let url = null;
      if (page.blank || !src) { pp.img.hidden = true; } else if (src.kind === "image") { url = S.assets.get(src.asset)?.url || null; pp.img.hidden = !url; } else {
        const need = R.ladder(k * 72 * DPR, Math.max(16, Math.floor(4096 / (Math.max(base.w, base.h) / 72))));
        const eds = teditsOf(page), real = realOf(page);
        let of = `${src.id}:${page.idx}`, baked = NONE, best = null;
        if (real && real.bytes) {
          best = R.best(real.id, 0, need);
          if ((!best || best.d < need) && !R.failed.has(R.key(real.id, 0, need))) want.push({ src: real.id, idx: 0, dpi: need, prio });
          if (best) baked = real.eds;
        }
        if (!best && real && !real.err && pp.of === of && pp.eds.size && [...pp.eds].every((a) => eds.includes(a))) { url = pp.url; baked = pp.eds; } // one more edit: keep the picture that has the others
        else {
          if (!best) {
            best = R.best(src.id, page.idx, need);
            if (!best || (best.d < need && (!real || real.err))) want.push({ src: src.id, idx: page.idx, dpi: need, prio });
          }
          url = best ? best.url : null;
        }
        pp.img.hidden = !url;
        if (url) setPicture(pp, url, of, baked);
      }
      if (url && src.kind === "image" && pp.url !== url) { pp.url = url; pp.of = ""; pp.eds = NONE; pp.next = null; pp.img.src = url; }
      pp.paper.classList.toggle("is-loading", Boolean(src && src.kind === "pdf" && !url));
      if (pp.ov) {
        const key = `${page.annots.length ? page.annots : "x"}|${ps.w}x${ps.h}`;
        const ref = page.annots;
        if (pp.ovRef !== ref || pp.ovSize !== `${ps.w}x${ps.h}`) { fillOverlay(pp.ov, page, ps); markBaked(pp); pp.ovRef = ref; pp.ovSize = `${ps.w}x${ps.h}`; }
        void key;
      }
      return k;
    }

    /* ================================================================ organize view: the grid */
    const thumbs = new Map(); // page id -> {el, paper, num, lbl, ...}
    const visible = new Set();
    const io = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
      for (const en of entries) { const id = en.target.dataset.id; if (en.isIntersecting) visible.add(id); else visible.delete(id); }
      scheduleWant();
    }, { root: ui.org, rootMargin: "400px 0px" }) : null;
    cleanups.push(() => io && io.disconnect());
    let wantRaf = 0;
    let cropPreview = null; // set while the crop dialog is open: draws its page and asks for a sharper picture
    function scheduleWant() { if (!wantRaf) wantRaf = requestAnimationFrame(() => { wantRaf = 0; updateWanted(); }); }

    function thumbBox() { const tw = S.thumbW; return { tw, th: Math.round(tw * 1.32) }; }
    function createThumb(page) {
      const pp = buildPaper(true);
      const chk = h("span", { class: "ed-pdf-thumb-chk", "aria-hidden": "true" }, ico("check", 14));
      const grip = h("button", { type: "button", class: "ed-pdf-thumb-grip", tabindex: "-1", "aria-label": "Drag to move", title: "Drag to move" }, ico("grip", 16));
      const open = h("button", { type: "button", class: "ed-pdf-thumb-open", tabindex: "-1", "aria-label": "Edit this page", title: "Edit this page (Enter)", onClick: (e) => { e.stopPropagation(); openPage(page.id); } }, ico("pencil", 15));
      const add = h("button", { type: "button", class: "ed-pdf-thumb-add", tabindex: "-1", "aria-label": "Insert pages here", title: "Insert pages after this one", onClick: (e) => { e.stopPropagation(); openInsertMenu(page.id, add); } }, ico("plus", 14));
      const dot = h("span", { class: "ed-pdf-thumb-dot", "aria-hidden": "true" });
      const num = h("b", { class: "ed-pdf-thumb-num" });
      const lbl = h("span", { class: "ed-pdf-thumb-name" });
      const card = h("div", { class: "ed-pdf-thumb-card" }, pp.paper, chk, dot, grip, open);
      const el = h("div", { class: "ed-pdf-thumb", role: "option", tabindex: "-1", dataset: { id: page.id } }, card, h("div", { class: "ed-pdf-thumb-label" }, num, lbl), add);
      const t = { el, pp, num, lbl, dot, card };
      thumbs.set(page.id, t);
      if (io) io.observe(el);
      return t;
    }
    function removeThumb(id) {
      const t = thumbs.get(id);
      if (!t) return;
      if (io) io.unobserve(t.el);
      t.el.remove();
      thumbs.delete(id);
      visible.delete(id);
    }
    let flipNext = false;
    function syncGrid() {
      const { tw, th } = thumbBox();
      ui.grid.style.setProperty("--tw", `${tw}px`);
      ui.grid.style.setProperty("--th", `${th}px`);
      const before = flipNext ? new Map([...thumbs].map(([id, t]) => [id, layoutRect(t.el)])) : null;
      const alive = new Set(S.pages.map((p) => p.id));
      for (const id of [...thumbs.keys()]) if (!alive.has(id)) removeThumb(id);
      const multi = new Set(S.pages.map((p) => p.src).filter(Boolean)).size > 1;
      S.pages.forEach((p, i) => {
        let t = thumbs.get(p.id);
        if (!t) t = createThumb(p);
        const cur = ui.grid.children[i];
        if (cur !== t.el) ui.grid.insertBefore(t.el, cur || null);
        const src = srcOf(p);
        t.num.textContent = String(i + 1);
        t.lbl.textContent = p.blank ? "Blank" : multi && src ? src.name.replace(/\.[^.]+$/, "") : "";
        t.dot.className = `ed-pdf-thumb-dot${multi && src ? ` ed-pdf-src-${src.color}` : ""}`;
        t.dot.hidden = !(multi && src);
        t.dot.title = multi && src ? src.name : "";
        t.el.setAttribute("aria-label", `Page ${i + 1}${src && multi ? ` of ${src.name}` : ""}${p.blank ? ", blank" : ""}`);
        t.page = p;
      });
      flipNext = false;
      layoutThumbs();
      updateThumbState();
      if (before) animateFlip(before);
    }
    function layoutThumbs() {
      if (gridZoom.live) return;
      const { tw, th } = thumbBox();
      const want = [];
      for (const [id, t] of thumbs) {
        const p = t.page;
        if (!p) continue;
        fillPaper(t.pp, p, tw - 18, th - 18, want, visible.has(id) ? 5 : 1);
      }
      void want;
      scheduleWant();
    }
    /** A thumbnail's rectangle without any running animation transform. */
    function layoutRect(el) {
      const g = ui.grid.getBoundingClientRect();
      const left = g.left + el.offsetLeft - ui.grid.clientLeft, top = g.top + el.offsetTop - ui.grid.clientTop;
      return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight, width: el.offsetWidth, height: el.offsetHeight };
    }
    function animateFlip(before) {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      for (const [id, t] of thumbs) {
        const b = before.get(id);
        if (!b) { t.el.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(0.2,0,0,1)" }); continue; }
        const a = layoutRect(t.el);
        const dx = b.left - a.left, dy = b.top - a.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        t.el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2,0,0,1)" });
      }
    }
    function updateThumbState() {
      for (const [id, t] of thumbs) {
        const on = S.sel.has(id);
        t.el.classList.toggle("is-sel", on);
        t.el.setAttribute("aria-selected", String(on));
        t.el.tabIndex = S.focusId === id ? 0 : -1;
      }
    }
    function scrollThumbIntoView(id, instant) {
      const t = thumbs.get(id);
      if (t) t.el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: instant ? "instant" : "smooth" });
    }

    /** The pictures the screen needs right now, nearest first. */
    function updateWanted() {
      if (disposed) return;
      const want = [];
      if (Z.on || gridZoom.live) return; // the end of the zoom comes back here with the size it needs
      if (S.view === "organize") {
        const { tw, th } = thumbBox();
        for (const [id, t] of thumbs) if (visible.has(id) && t.page) fillPaper(t.pp, t.page, tw - 18, th - 18, want, 5);
      } else {
        const p = pageById(S.cur);
        if (p && ui.paper) {
          const ps = pageSize(p);
          const k = currentScale();
          fillPaper(ui.paper, p, ps.w * k, ps.h * k, want, 10, true);
        }
        for (const [id, t] of stripThumbs) {
          const p2 = pageById(id);
          if (p2 && t.near) fillPaper(t.pp, p2, 52, 70, want, 3);
        }
      }
      if (cropPreview) cropPreview(want);
      const noteBad = R.error && S.pages.some((p) => srcOf(p)?.kind === "pdf");
      ui.renderNote.hidden = !noteBad;
      if (noteBad) ui.renderNote.textContent = `Page pictures could not be drawn (${R.error.message}). You can still reorder, rotate and export.`;
      R.setWanted(want);
    }
    R.listeners.add(() => { if (!disposed) { if (S.view === "organize") layoutThumbs(); else { refreshPageView(); syncStrip(); } updateWanted(); } });

    /* ------------------------------------------------ selection */
    function selectClick(id, e) {
      const meta = e.metaKey || e.ctrlKey;
      if (e.shiftKey && S.anchor && pageById(S.anchor)) {
        const a = pageIndex(S.anchor), b = pageIndex(id);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const ids = S.pages.slice(lo, hi + 1).map((p) => p.id);
        S.sel = meta ? new Set([...S.sel, ...ids]) : new Set(ids);
      } else if (meta) {
        if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id);
        S.anchor = id;
      } else {
        selectOnly([id]);
      }
      S.focusId = id;
      refreshSelection();
    }
    function refreshSelection() {
      updateThumbState();
      refreshTools();
      refreshInspector();
    }

    /* ------------------------------------------------ pointer: select and drag to reorder */
    let down = null, drag = null;
    ui.grid.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const el = e.target.closest(".ed-pdf-thumb");
      if (!el) return;
      if (e.target.closest(".ed-pdf-thumb-open, .ed-pdf-thumb-add")) return;
      const id = el.dataset.id;
      const onGrip = Boolean(e.target.closest(".ed-pdf-thumb-grip"));
      const onChk = Boolean(e.target.closest(".ed-pdf-thumb-chk"));
      down = { id, x: e.clientX, y: e.clientY, pid: e.pointerId, type: e.pointerType, onGrip, onChk, ev: { metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, pointerType: e.pointerType }, moved: false };
      if (e.pointerType !== "touch" || onGrip) { window.addEventListener("pointermove", onDragMove); }
      window.addEventListener("pointerup", onDragUp);
      window.addEventListener("pointercancel", onDragCancel);
    });
    onDouble(ui.grid, (e) => {
      const el = e.target.closest(".ed-pdf-thumb");
      if (el && !e.target.closest("button")) openPage(el.dataset.id);
    });
    ui.grid.addEventListener("keydown", onGridKey);
    ui.org.addEventListener("pointerdown", (e) => { if (e.target === ui.org || e.target === ui.grid) { if (S.sel.size) { S.sel = new Set(); refreshSelection(); } } });

    function endDownListeners() {
      window.removeEventListener("pointermove", onDragMove);
      window.removeEventListener("pointerup", onDragUp);
      window.removeEventListener("pointercancel", onDragCancel);
    }
    function onDragMove(e) {
      if (!down || e.pointerId !== down.pid) return;
      if (!drag) {
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) return;
        startDrag(e);
        if (!drag) return;
      }
      e.preventDefault();
      drag.x = e.clientX; drag.y = e.clientY;
      if (!drag.raf) drag.raf = requestAnimationFrame(stepDrag);
    }
    function onDragUp(e) {
      if (!down || e.pointerId !== down.pid) return;
      const d = down;
      endDownListeners();
      down = null;
      if (drag) { drag.x = e.clientX; drag.y = e.clientY; stepDrag(); finishDrag(true); return; }
      if (d.type === "touch" && !d.onGrip && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
      const ev = d.ev;
      if (d.onChk || (d.type === "touch" && S.sel.size > 0)) ev.metaKey = true;
      selectClick(d.id, ev);
    }
    function onDragCancel() { endDownListeners(); down = null; if (drag) finishDrag(false); }

    function startDrag(e) {
      const prim = thumbs.get(down.id);
      if (!prim) return;
      if (!S.sel.has(down.id)) { if (down.ev.metaKey || down.ev.ctrlKey) S.sel.add(down.id); else S.sel = new Set([down.id]); S.anchor = down.id; updateThumbState(); refreshTools(); refreshInspector(); }
      const ids = S.pages.filter((p) => S.sel.has(p.id)).map((p) => p.id);
      const r = prim.card.getBoundingClientRect();
      const ghost = prim.el.cloneNode(true);
      ghost.className = "ed-pdf-ghost";
      ghost.removeAttribute("id");
      ghost.style.width = `${r.width}px`;
      ghost.style.height = `${r.height}px`;
      ghost.querySelectorAll("button").forEach((b) => b.remove());
      if (ids.length > 1) ghost.append(h("span", { class: "ed-pdf-ghost-count", text: String(ids.length) }));
      root.append(ghost);
      drag = { ids, prim, ghost, offX: down.x - r.left, offY: down.y - r.top, x: e.clientX, y: e.clientY, raf: 0, dropped: false };
      for (const id of ids) { const t = thumbs.get(id); if (t && t !== prim) t.el.classList.add("is-gone"); }
      prim.el.classList.add("is-placeholder");
      ui.grid.classList.add("is-dragging");
      root.classList.add("is-dragging");
      stepDrag();
    }
    function stepDrag() {
      if (!drag) return;
      drag.raf = 0;
      const { ghost, x, y } = drag;
      ghost.style.transform = `translate(${x - drag.offX}px, ${y - drag.offY}px) rotate(2deg)`;
      // auto-scroll near the edges
      const sr = ui.org.getBoundingClientRect();
      const edge = 56;
      let dy = 0;
      if (y < sr.top + edge) dy = -Math.ceil((sr.top + edge - y) / 4);
      else if (y > sr.bottom - edge) dy = Math.ceil((y - (sr.bottom - edge)) / 4);
      if (dy) { ui.org.scrollTop += dy; drag.raf = requestAnimationFrame(stepDrag); }
      // where does the placeholder go?
      const others = [];
      for (const [id, t] of thumbs) if (t !== drag.prim && !drag.ids.includes(id)) others.push(t);
      if (!others.length) return;
      let best = null, bd = Infinity;
      for (const t of others) {
        const r = layoutRect(t.el);
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const d = Math.hypot(x - cx, (y - cy) * 1.4);
        if (d < bd) { bd = d; best = { t, r, cx, cy }; }
      }
      const { t, r, cx } = best;
      const rowAbove = y < r.top, rowBelow = y > r.bottom;
      const after = rowBelow ? true : rowAbove ? false : x > cx;
      const ref = after ? t.el.nextElementSibling : t.el;
      const ph = drag.prim.el;
      if (ref === ph || ph.nextElementSibling === ref) return;
      const before = new Map([...thumbs].map(([id, th2]) => [id, layoutRect(th2.el)]));
      ui.grid.insertBefore(ph, ref);
      animateFlip(new Map([...before].filter(([id]) => id !== drag.prim.page.id)));
    }
    function finishDrag(drop) {
      const d = drag;
      drag = null;
      if (d.raf) cancelAnimationFrame(d.raf);
      ui.grid.classList.remove("is-dragging");
      root.classList.remove("is-dragging");
      let target = null;
      if (drop) {
        const kids = [...ui.grid.children].filter((el) => !d.ids.includes(el.dataset.id) || el === d.prim.el);
        const at = kids.indexOf(d.prim.el);
        target = at;
      }
      const ph = d.prim.el.getBoundingClientRect();
      const finish = () => {
        d.ghost.remove();
        for (const id of d.ids) thumbs.get(id)?.el.classList.remove("is-gone");
        d.prim.el.classList.remove("is-placeholder");
        if (drop && target !== null) {
          flipNext = true;
          const moved = movePages(d.ids, target);
          if (!moved) { flipNext = false; syncGrid(); }
        } else syncGrid();
      };
      if (drop && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        d.ghost.style.transition = "transform 160ms cubic-bezier(0.2,0,0,1)";
        d.ghost.style.transform = `translate(${ph.left}px, ${ph.top}px)`;
        setTimeout(finish, 150);
      } else finish();
    }

    /* ------------------------------------------------ keyboard in the grid */
    function gridCols() {
      const els = [...ui.grid.children].filter((el) => !el.classList.contains("is-gone"));
      if (!els.length) return 1;
      const top0 = els[0].offsetTop;
      let n = 0;
      for (const el of els) { if (el.offsetTop !== top0) break; n++; }
      return Math.max(1, n);
    }
    function onGridKey(e) {
      const id = e.target.closest?.(".ed-pdf-thumb")?.dataset.id || S.focusId;
      if (!id) return;
      const i = pageIndex(id);
      const cols = gridCols();
      const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, Home: -i, End: S.pages.length - 1 - i }[e.key];
      if (move !== undefined) {
        e.preventDefault();
        if (e.altKey) {
          const ids = selectedIds().length ? selectedIds() : [id];
          const first = pageIndex(ids[0]);
          const delta = move === -i ? -first : move;
          flipNext = true;
          if (!movePages(ids, clamp(first + delta, 0, S.pages.length - ids.length))) flipNext = false;
          return;
        }
        const j = clamp(i + move, 0, S.pages.length - 1);
        const nid = S.pages[j].id;
        S.focusId = nid;
        if (e.shiftKey) { selectClick(nid, { shiftKey: true, metaKey: false, ctrlKey: false }); } else { selectOnly([nid]); refreshSelection(); }
        thumbs.get(nid)?.el.focus({ preventScroll: true });
        scrollThumbIntoView(nid, true);
      } else if (e.key === "Enter") { e.preventDefault(); openPage(id); } else if (e.key === " ") {
        e.preventDefault();
        if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id);
        S.anchor = id;
        refreshSelection();
      }
    }

    /* ------------------------------------------------ insert menu */
    let menuEl = null;
    function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
    function openInsertMenu(pageId, anchor) {
      closeMenu();
      const at = pageIndex(pageId) + 1;
      const r = anchor.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      menuEl = h("div", { class: "ed-pdf-menu", role: "menu" },
        h("button", { type: "button", role: "menuitem", onClick: () => { closeMenu(); insertBlank(at); } }, ico("plus", 16), h("span", { text: "Blank page" })),
        h("button", { type: "button", role: "menuitem", onClick: () => { closeMenu(); pickFiles(at); } }, ico("filePlus", 16), h("span", { text: "Pages from a file…" })));
      menuEl.style.left = `${clamp(r.left - rr.left, 8, rr.width - 200)}px`;
      menuEl.style.top = `${r.bottom - rr.top + 4}px`;
      root.append(menuEl);
      menuEl.querySelector("button").focus();
    }
    listen(document, "pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);

    /* ------------------------------------------------ opening files */
    function pickFiles(at) {
      pendingInsert = at;
      emptyInput.click();
    }
    let pendingInsert = null;
    async function addFilesAt(files, at) {
      const idx = pendingInsert !== null ? pendingInsert : at;
      pendingInsert = null;
      setBusy(`Reading ${plural(files.length, "file")}…`);
      try {
        const wasEmpty = !S.pages.length;
        let unlockedNow = false;
        const pages = await readFiles(files, { password: async (...a) => { const u = await askPassword(...a); unlockedNow = unlockedNow || Boolean(u); return u; } });
        if (!pages.length) return;
        if (wasEmpty) {
          S.name = stemOf(files[0].name);
          S.pages = pages;
          S.sel = new Set(); S.focusId = pages[0].id; S.anchor = null;
          histReset();
          S.view = "organize";
          afterChange();
          if (files.length === 1) ui.frame.pristine(files[0], unlockedNow ? `${files[0].name} has a password that saving would remove, so this is saved as a new file.` : ""); // several files made into one are already the person's work
          // A form is there to be filled: open its first page with fields.
          const sc = S.sources.get(pages[0].src);
          const fp = sc && sc.form && formsIn(pages).length === 1 ? firstFieldPage(sc) : null;
          if (fp) { openPage(fp.id); toast(`This PDF is a form with ${plural(sc.form.fields.length, "field")}. ${TOUCH ? "Tap" : "Click"} a field to fill it in.`); return; }
        } else insertPages(pages, idx, `Add ${plural(pages.length, "page")}`);
        toast(`Added ${plural(pages.length, "page")}.`);
      } finally { setBusy(null); }
    }
    async function openSample() {
      setBusy("Making a sample…");
      try {
        const bytes = L.makeSample(6);
        const src = await addPdfSource("oxibench-sample.pdf", bytes);
        S.pages = pagesOfSource(src);
        S.name = "sample";
        S.focusId = S.pages[0].id;
        histReset();
        afterChange();
        ui.frame.pristine();
      } catch (e) { toast(e && e.message ? e.message : "Could not make the sample."); } finally { setBusy(null); }
    }
    let busyEl = null;
    function setBusy(text) {
      if (busyEl) { busyEl.remove(); busyEl = null; }
      if (text) { busyEl = h("div", { class: "ed-pdf-busy", role: "status" }, h("span", { class: "ed-pdf-spin", "aria-hidden": "true" }), h("span", { text })); ui.stage.append(busyEl); }
    }

    /* ================================================================ page view */
    const annNodes = new Map();
    let shownPage = null;
    const stripThumbs = new Map();

    function fitScale() {
      const p = pageById(S.cur);
      if (!p) return 1;
      const fr = frameOf(p);
      const pad = isPhone() ? 24 : 56;
      const w = Math.max(120, (ui.pv.clientWidth || ui.stage.clientWidth || 800) - pad);
      const hh = Math.max(120, (ui.pv.clientHeight || ui.stage.clientHeight || 600) - pad);
      return clamp(Math.min(w / fr.W, hh / fr.H) * fr.k, 0.2, 4);
    }
    const currentScale = () => (S.scale > 0 ? S.scale : fitScale());
    /* Zooming the page: the page is laid out once at Z.k; until the zoom ends every frame only scales it (a transform) and
     * sets the scroll position, so nothing is laid out, drawn or rendered again on the way. settleZoom() lays it out at the
     * new size, in the same place, and asks for a sharper picture of this one page. */
    const Z = { on: false, k: 1, w: 0, h: 0, l: 0, t: 0, x: 0, y: 0 };
    const pageZoom = window.OXI_ZOOM(ui.pv, {
      on: () => S.view === "page" && Boolean(pageById(S.cur)) && Boolean(ui.paper),
      min: () => Math.min(0.25, fitScale()), max: () => 6, get: () => currentScale(), pinch: () => cancelGesture(),
      begin() {
        const r = ui.pframe.getBoundingClientRect();
        Object.assign(Z, { on: true, k: currentScale(), w: r.width, h: r.height, l: r.left, t: r.top, pad: parseFloat(getComputedStyle(ui.pv).paddingLeft) || 0 });
        ui.pbox.classList.add("is-zooming");
      },
      apply(k, x, y) {
        const v = ui.pv.getBoundingClientRect(), vl = v.left + ui.pv.clientLeft, vt = v.top + ui.pv.clientTop, vw = ui.pv.clientWidth, vh = ui.pv.clientHeight;
        const r = k / currentScale(), w = (Z.w * k) / Z.k, hh = (Z.h * k) / Z.k;
        // where the page goes so that the point under (x, y) stays; a page smaller than the view sits in its middle
        const spot = (at, p0, start, room, size) => (size + 2 * Z.pad <= room ? start + (room - size) / 2 : clamp(at - (at - p0) * r, start + room - Z.pad - size, start + Z.pad));
        Z.l = spot(x, Z.l, vl, vw, w); Z.t = spot(y, Z.t, vt, vh, hh);
        S.scale = k;
        ui.pbox.style.width = `${w}px`; ui.pbox.style.height = `${hh}px`;
        ui.pv.scrollLeft = vl + Z.pad - Z.l; ui.pv.scrollTop = vt + Z.pad - Z.t;
        // scroll positions are whole pixels: the page itself takes the rest
        const b = ui.pbox.getBoundingClientRect();
        ui.pframe.style.transform = `translate(${Z.l - b.left}px, ${Z.t - b.top}px) scale(${k / Z.k})`;
        paintZoom();
      },
      settle() {
        ui.pbox.classList.remove("is-zooming");
        ui.pframe.style.transform = "";
        Z.on = false;
        if (disposed || S.view !== "page") return;
        const l = Z.l, t = Z.t;
        refreshPageView();
        const b = ui.pframe.getBoundingClientRect();
        ui.pv.scrollLeft += b.left - l; ui.pv.scrollTop += b.top - t;
        refreshTop();
      },
    });
    function zoomFit(still) {
      if (S.view !== "page") { gridZoom.to(168, null, null, true); return; }
      const back = () => { S.scale = 0; };
      if (still || !ui.paper) { back(); refreshPageView(); refreshTop(); } else pageZoom.to(fitScale(), null, null, true, back);
    }
    /* The page grid: the same way. The grid is scaled in place while the size changes; at the end the pages are dealt out
     * again at the new size and the page under the pointer stays under it. */
    const G = { w: 168, id: null, dy: 0, base: 168 };
    const gridZoom = window.OXI_ZOOM(ui.org, {
      on: () => S.view === "organize" && S.pages.length > 0,
      min: () => THUMB_STEPS[0], max: () => THUMB_STEPS[THUMB_STEPS.length - 1], get: () => S.thumbW,
      begin(x, y) {
        G.base = S.thumbW; G.id = null;
        let bd = Infinity;
        for (const [id, t] of thumbs) { if (!visible.has(id)) continue; const r = t.el.getBoundingClientRect(), d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)); if (d < bd) { bd = d; G.id = id; G.dy = (y - r.top) / (r.height || 1); } }
        const g = ui.grid.getBoundingClientRect();
        G.y = y;
        ui.grid.style.transformOrigin = `${x - g.left}px ${y - g.top}px`;
        ui.grid.style.willChange = "transform";
        ui.org.style.overflowX = "hidden"; // the scaled grid is wider than the view for a moment: no scroll bar for that
      },
      apply(w) { S.thumbW = Math.round(w); ui.grid.style.transform = `scale(${w / G.base})`; paintZoom(); },
      settle() {
        for (const k of ["transform", "transformOrigin", "willChange"]) ui.grid.style[k] = "";
        ui.org.style.overflowX = "";
        if (disposed) return;
        store.set("oxi.pdfed.thumbW", S.thumbW);
        syncGrid();
        const t = thumbs.get(G.id);
        if (t && S.view === "organize") { const r = t.el.getBoundingClientRect(); ui.org.scrollTop += r.top + G.dy * r.height - G.y; }
        refreshTop();
      },
    });
    cleanups.push(() => { pageZoom.destroy(); gridZoom.destroy(); });
    function zoomBy(dir) {
      if (S.view === "organize") {
        const now = gridZoom.target();
        const next = dir > 0 ? THUMB_STEPS.find((v) => v > now + 1) : [...THUMB_STEPS].reverse().find((v) => v < now - 1);
        if (next) gridZoom.to(next, null, null, true);
      } else pageZoom.by(dir > 0 ? 1.2 : 1 / 1.2, null, null, true);
    }

    function refreshPageView() {
      const p = pageById(S.cur);
      if (S.view !== "page" || !p || Z.on) return; // while zooming the page is only scaled; settle() comes back here
      if (!ui.paper) {
        ui.paper = buildPaper(false);
        ui.ann = s("svg", { class: "ed-pdf-ann", preserveAspectRatio: "none" });
        ui.tl = s("g", { class: "ed-pdf-tl" });
        ui.ann.append(s("g", { class: "ed-pdf-ann-layer" }), ui.tl, s("g", { class: "ed-pdf-ann-handles" }));
        ui.sheet.append(ui.paper.paper, ui.ann);
        ui.ann.addEventListener("pointerdown", onAnnDown);
        onDouble(ui.ann, (e) => {
          const node = e.target.closest?.("[data-aid]");
          const a = node && pageById(S.cur)?.annots.find((x) => x.id === node.dataset.aid);
          if (a && a.type === "text") startEdit(a.id);
          else if (a && a.type === "note") { S.annSel = a.id; refreshAnnSel(); focusNoteText(); }
        });
      }
      if (shownPage !== p.id) { annNodes.clear(); ui.ann.firstChild.textContent = ""; shownPage = p.id; closeLineEditor(); }
      const ps = pageSize(p), k = currentScale(), fr = frameOf(p);
      ui.sheet.style.width = `${ps.w * k}px`;
      ui.sheet.style.height = `${ps.h * k}px`;
      // the paper: the page itself, or its crop / new paper size (the page sits inside, clipped)
      const kf = k / fr.k;
      ui.pframe.style.width = `${fr.W * kf}px`;
      ui.pframe.style.height = `${fr.H * kf}px`;
      ui.pbox.style.width = ui.pframe.style.width; ui.pbox.style.height = ui.pframe.style.height;
      ui.sheet.style.left = `${fr.ox * kf}px`;
      ui.sheet.style.top = `${fr.oy * kf}px`;
      ui.pframe.classList.toggle("has-box", fr.W !== ps.w || fr.H !== ps.h || fr.ox !== 0 || fr.oy !== 0);
      ui.ann.setAttribute("viewBox", `0 0 ${ps.w} ${ps.h}`);
      fillPaper(ui.paper, p, ps.w * k, ps.h * k, [], 10, true);
      drawAnnotLayer();
      drawFormLayer();
      drawHandles();
      positionEditor();
      refreshQbar();
      ui.ann.style.touchAction = S.tool !== "select" || S.annSel ? "none" : "pan-x pan-y";
      ui.ann.style.cursor = S.tool === "select" ? "" : S.tool === "text" || S.tool === "edittext" ? "text" : "crosshair";
      if (S.tool !== "edittext" || (TX.ed && TX.ed.rot !== p.rot)) closeLineEditor();
      else if (TX.ed && TX.ed.k !== k) { TX.ed.k = k; TX.ed.place(k); }
      paintTextLayer();
      scheduleWant();
    }
    // The stage changes size when the strip or the inspector appears or the window resizes: refit.
    if ("ResizeObserver" in window) {
      let lastBox = "";
      const ro = new ResizeObserver(() => {
        const box = `${ui.pv.clientWidth}x${ui.pv.clientHeight}`;
        if (box === lastBox) return;
        lastBox = box;
        if (S.view === "page" && S.scale === 0) { refreshPageView(); refreshTop(); }
      });
      ro.observe(ui.pv);
      cleanups.push(() => ro.disconnect());
    }

    function drawAnnotLayer() {
      const p = pageById(S.cur);
      if (!p || !ui.ann) return;
      const layer = ui.ann.firstChild;
      const seen = new Set();
      const ordered = [];
      for (const a of p.annots) {
        let n = annNodes.get(a.id);
        if (!n || n._a !== a) {
          const nn = annotSvg(a);
          nn._a = a;
          if (n && n.parentNode === layer) layer.replaceChild(nn, n);
          annNodes.set(a.id, nn);
          n = nn;
        }
        n.style.opacity = S.editing === a.id ? "0" : "";
        n.classList.toggle("is-baked", Boolean(ui.paper) && ui.paper.eds.has(a));
        seen.add(a.id);
        ordered.push(n);
      }
      for (const [id, n] of annNodes) if (!seen.has(id)) { n.remove(); annNodes.delete(id); }
      ordered.forEach((n, i) => { if (layer.children[i] !== n) layer.insertBefore(n, layer.children[i] || null); });
    }
    /* ================================================================ find text
     * Per-page text from the PDF core (no positions, so matches are listed by page with a snippet), plus the text of
     * your own text marks. Cached per source file. */
    const F = { open: false, q: "", hits: [], i: -1, stale: false, seq: 0 };
    const fold = (t) => String(t || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
    async function sourceText(sc) {
      if (sc.kind !== "pdf") return [];
      if (!sc.textP) sc.textP = L.extractText(sc.bytes).then((r) => r.pages.map((t) => String(t || "")), () => []);
      return sc.textP;
    }
    async function pageTexts() {
      const out = [];
      for (const p of S.pages) {
        const sc = p.blank ? null : srcOf(p);
        let base = sc ? (await sourceText(sc))[p.idx] || "" : "";
        for (const a of p.annots) if (a.type === "tedit" && a.orig) base = base.replace(a.orig, ""); // that line is gone from the file
        const marks = p.annots.filter((a) => (a.type === "text" || a.type === "note" || a.type === "tedit") && a.text).map((a) => a.text).join("\n");
        out.push({ p, text: base, marks });
      }
      return out;
    }
    function snippet(text, at, len) {
      const a = Math.max(0, at - 36), b = Math.min(text.length, at + len + 48);
      const pre = (a ? "…" : "") + text.slice(a, at).replace(/\s+/g, " ").trimStart();
      const post = text.slice(at + len, b).replace(/\s+/g, " ") + (b < text.length ? "…" : "");
      return [pre, text.slice(at, at + len).replace(/\s+/g, " "), post];
    }
    async function runFind() {
      const seq = ++F.seq;
      const q = F.q.trim();
      F.stale = false;
      F.seen = S.pages;
      if (!q) { F.hits = []; F.i = -1; paintFind(); paintTextLayer(); return; }
      F.busy = true; paintFind();
      const all = await pageTexts();
      if (seq !== F.seq) return;
      const nq = fold(q);
      F.hits = [];
      F.noText = all.every((x) => !x.text.trim());
      for (const { p, text, marks } of all) {
        const found = [];
        for (const [src, kind] of [[text, "page"], [marks, "mark"]]) {
          if (!src) continue;
          const ft = fold(src);
          // folding can change lengths (ligatures); fall back to the folded text for the snippet when it does
          const same = ft.length === src.length;
          let at = ft.indexOf(nq), n = 0;
          while (at >= 0 && n < 500) { if (found.length < 3) found.push({ kind, snip: snippet(same ? src : ft, at, nq.length) }); n++; at = ft.indexOf(nq, at + Math.max(1, nq.length)); }
          if (n) found.count = (found.count || 0) + n;
        }
        if (found.length) F.hits.push({ id: p.id, n: found.count, snips: found });
      }
      F.busy = false;
      const curIdx = F.hits.findIndex((x) => x.id === S.cur);
      F.i = F.hits.length ? (curIdx >= 0 ? curIdx : 0) : -1;
      paintFind();
      markHits();
      paintTextLayer();
    }
    function markHits() {
      const counts = new Map(F.open ? F.hits.map((x) => [x.id, x.n]) : []);
      for (const [id, t] of thumbs) { const n = counts.get(id) || 0; t.card.classList.toggle("has-hit", n > 0); t.card.dataset.hits = n ? String(n) : ""; }
      for (const [id, t] of stripThumbs) { const n = counts.get(id) || 0; t.el.classList.toggle("has-hit", n > 0); t.el.dataset.hits = n ? String(n) : ""; }
    }
    let findTimer = 0;
    const phoneFind = () => window.matchMedia("(max-width: 760px)").matches;
    function openFind() {
      if (!S.pages.length) return;
      if (!F.open) {
        F.open = true;
        ui.find.hidden = false;
        ui.find.textContent = "";
        F.input = h("input", { type: "search", class: "ed-pdf-input ed-pdf-find-in", placeholder: "Find in the document", "aria-label": "Find text", autocomplete: "off", spellcheck: "false", value: F.q });
        F.input.addEventListener("focus", () => ui.find.classList.remove("is-folded"));
        F.input.addEventListener("input", () => { ui.find.classList.remove("is-folded"); F.q = F.input.value; clearTimeout(findTimer); findTimer = setTimeout(runFind, 160); });
        F.input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); if (F.stale) runFind().then(() => findStep(0)); else findStep(e.shiftKey ? -1 : 1); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
        });
        F.count = h("span", { class: "ed-pdf-find-count", role: "status", "aria-live": "polite" });
        F.prev = iconBtn("chevL", "Previous page with a match (⇧⌘G)", () => findStep(-1));
        F.next = iconBtn("chevR", "Next page with a match (⌘G)", () => findStep(1));
        F.list = h("ol", { class: "ed-pdf-find-list", "aria-label": "Pages with matches" });
        ui.find.append(h("div", { class: "ed-pdf-find-bar" }, h("span", { class: "ed-pdf-find-ico", "aria-hidden": "true" }, ico("search", 16)), F.input, F.count, F.prev, F.next, iconBtn("close", "Close find (Esc)", () => closeFind())), F.list);
        refreshTop();
      }
      F.input.focus();
      F.input.select();
      if (F.q) runFind();
      else paintFind();
    }
    function closeFind() {
      F.open = false; F.seq++;
      ui.find.hidden = true;
      paintTextLayer();
      ui.find.classList.remove("is-folded");
      markHits();
      refreshTop();
      (S.view === "page" ? ui.pv : ui.org).focus({ preventScroll: true });
    }
    function paintFind() {
      if (!F.open) return;
      const pages = F.hits.length, total = F.hits.reduce((n, x) => n + x.n, 0);
      F.count.textContent = !F.q.trim() ? "" : F.busy ? "Searching…" : pages ? `${F.i + 1} of ${plural(pages, "page")} · ${plural(total, "match", "matches")}` : "No matches";
      F.prev.disabled = F.next.disabled = pages < 1;
      F.list.textContent = "";
      F.list.hidden = !F.q.trim() || F.busy;
      if (F.list.hidden) return;
      if (!pages) {
        F.list.append(h("li", { class: "ed-pdf-find-empty", text: F.noText ? "This document has no text to search. Its pages may be scans (pictures of text)." : `Nothing matches “${F.q.trim()}”.` }));
        return;
      }
      F.hits.forEach((hit, i) => {
        const idx = pageIndex(hit.id);
        F.list.append(h("li", {}, h("button", { type: "button", class: `ed-pdf-find-hit${i === F.i ? " is-cur" : ""}`, "aria-current": i === F.i ? "true" : null, onClick: () => { F.i = i; goHit(); } },
          h("span", { class: "ed-pdf-find-pg", text: `Page ${idx + 1}` }), h("span", { class: "ed-pdf-find-n", text: plural(hit.n, "match", "matches") }),
          ...hit.snips.map((sn) => h("span", { class: "ed-pdf-find-snip" }, sn.kind === "mark" ? h("em", { text: "Your text: " }) : null, sn.snip[0], h("mark", { text: sn.snip[1] }), sn.snip[2])))));
      });
    }
    function findStep(d) {
      if (!F.hits.length) return;
      // the first step shows the current result; later ones move on from the page that is open
      const showing = S.view === "page" && F.hits[F.i] && F.hits[F.i].id === S.cur;
      F.i = d === 0 || !showing ? Math.max(0, F.i) : (F.i + d + F.hits.length) % F.hits.length;
      goHit();
    }
    function goHit() {
      const hit = F.hits[F.i];
      if (!hit || !pageById(hit.id)) return;
      TX.hitScroll = true;
      openPage(hit.id);
      paintFind();
      markHits();
      const cur = F.list.querySelector(".is-cur");
      if (cur) cur.scrollIntoView({ block: "nearest" });
      // on a phone the list would cover the page just opened: fold it away (the bar's arrows keep stepping), and keep
      // the keyboard down; on a desktop the box keeps focus for Enter / Shift+Enter
      if (phoneFind()) { ui.find.classList.add("is-folded"); if (document.activeElement === F.input) F.input.blur(); }
      else if (F.input) F.input.focus({ preventScroll: true });
    }

    /* ================================================================ the PDF's own text: find highlights and Edit text
     * Lines and glyph boxes come from PT (above). The layer sits over the marks: outlines of editable lines with the Edit
     * text tool, and the matches of an open find. An edit is a "tedit" mark: the editor paints the old line over with its
     * background and draws the new words; the export patches the source file (see applyPatches). */
    const TX = { seq: 0, ed: null, hitScroll: false };
    const hexOf = (rgb) => "#" + rgb.map((v) => Math.round(clamp(Number(v) || 0, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
    const rgbOfHex = (hx) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(hx || "")); if (!m) return [0, 0, 0]; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round((v / 255) * 1000) / 1000); };
    async function linesOf(p) {
      const sc = p && !p.blank ? srcOf(p) : null;
      if (!sc || sc.kind !== "pdf") return null;
      try { return await PT.pageLines(sc.bytes, p.idx); } catch { return null; }
    }
    /** A line's box in page coordinates, and where its baseline starts, which way it runs and its size. */
    function lineGeom(ln, vm) {
      const q = PT.quad(ln.chars, 0, ln.chars.length - 1).map(vm);
      const xs = q.map((v) => v[0]), ys = q.map((v) => v[1]);
      const o = vm(ln.chars[0].o), o2 = vm([ln.chars[0].o[0] + ln.m[0], ln.chars[0].o[1] + ln.m[1]]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), at: o, ang: round1((Math.atan2(o2[1] - o[1], o2[0] - o[0]) * 180) / Math.PI), size: ln.size };
    }
    const runKey = (runs) => runs.map((r) => r.i).sort((a, b) => a - b).join(",");
    /** Where a picture of the page sits, in page coordinates: its corners (top-left, top-right, bottom-left) and the box around it. */
    function picGeom(im, vm) {
      const m = im.ctm, at = (u, v) => vm([m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
      const quad = [at(0, 1), at(1, 1), at(0, 0)], all = [...quad, at(1, 0)];
      const xs = all.map((v) => v[0]), ys = all.map((v) => v[1]);
      return { quad, all, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    const picEditOf = (p, im) => p.annots.find((a) => a.type === "tedit" && a.pic && a.pic.i === im.i) || null;
    const editOf = (p, ln) => { const k = runKey(ln.runs); return p.annots.find((a) => a.type === "tedit" && !a.pic && runKey(a.runs) === k) || null; };
    /** The colour behind a line, read from the page picture just outside the line (white when it cannot be read). */
    function sampleBg(p, b) {
      try {
        const img = ui.paper && ui.paper.img;
        if (!img || !img.naturalWidth || p.rot) return "#ffffff";
        const ps = pageSize(p);
        const sx = img.naturalWidth / ps.w, sy = img.naturalHeight / ps.h;
        const cv = document.createElement("canvas");
        const x0 = Math.max(0, Math.floor((b.x0 - 2) * sx)), y0 = Math.max(0, Math.floor((b.y0 - 3) * sy));
        const x1 = Math.min(img.naturalWidth, Math.ceil((b.x1 + 2) * sx)), y1 = Math.min(img.naturalHeight, Math.ceil((b.y1 + 3) * sy));
        const w = x1 - x0, hh = y1 - y0;
        if (w < 2 || hh < 2 || w * hh > 4e6) return "#ffffff";
        cv.width = w; cv.height = hh;
        const c2 = cv.getContext("2d", { willReadFrequently: true });
        c2.drawImage(img, x0, y0, w, hh, 0, 0, w, hh);
        const d = c2.getImageData(0, 0, w, hh).data;
        const votes = new Map();
        const take = (x, y) => { const i = (y * w + x) * 4; const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4); const v = votes.get(k) || [0, 0, 0, 0]; v[0]++; v[1] += d[i]; v[2] += d[i + 1]; v[3] += d[i + 2]; votes.set(k, v); };
        for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 40))) { take(x, 0); take(x, hh - 1); }
        for (let y = 0; y < hh; y += Math.max(1, Math.floor(hh / 10))) { take(0, y); take(w - 1, y); }
        let best = null;
        for (const v of votes.values()) if (!best || v[0] > best[0]) best = v;
        return best ? hexOf([best[1] / best[0] / 255, best[2] / best[0] / 255, best[3] / best[0] / 255]) : "#ffffff";
      } catch { return "#ffffff"; }
    }
    /** Repaint the text layer of the open page: editable lines (Edit text tool) and find matches. */
    async function paintTextLayer() {
      const seq = ++TX.seq;
      const g = ui.tl;
      const p = pageById(S.cur);
      if (!g) return;
      const showEdit = S.view === "page" && S.tool === "edittext";
      const q = F.open ? F.q.trim() : "";
      if (!showEdit) { TX.note = ""; ui.editNote.hidden = true; }
      if (!p || S.view !== "page" || (!showEdit && !q)) { g.textContent = ""; ui.ann.classList.remove("is-edittext"); return; }
      const pl = await linesOf(p);
      if (seq !== TX.seq || disposed) return;
      g.textContent = "";
      ui.ann.classList.toggle("is-edittext", showEdit);
      if (showEdit) {
        const note = whyNoText(p, pl);
        ui.editNote.hidden = !note;
        ui.editNote.textContent = note;
        if (note !== TX.note) { TX.note = note; if (!TX.ed) refreshInspector(true); }
      }
      if (!pl) return;
      const vm = PT.viewMap(pl.geo, p.rot);
      if (showEdit) {
        pl.images.forEach((im) => {
          const q = picGeom(im, vm);
          g.append(s("polygon", { points: [q.all[0], q.all[1], q.all[3], q.all[2]].map((v) => `${round1(v[0])},${round1(v[1])}`).join(" "), class: `ed-pdf-tl-pic${picEditOf(p, im) ? " is-done" : ""}`, "data-pic": im.i }));
        });
        for (let i = 0; i < pl.lines.length; i++) {
          const ln = pl.lines[i];
          if (!ln.editable) continue;
          const done = editOf(p, ln);
          const b = grown(lineGeom(ln, vm), done);
          g.append(s("rect", { x: b.x0 - 1, y: b.y0 - 1, width: b.x1 - b.x0 + 2, height: b.y1 - b.y0 + 2, rx: 1.5, class: `ed-pdf-tl-line${done ? " is-done" : ""}`, "data-line": i }));
        }
      }
      if (q) {
        const nq = fold(q).replace(/\s+/g, " ");
        let first = null, n = 0;
        const mark = (pts) => {
          const poly = s("polygon", { points: pts.map((v) => `${round1(v[0])},${round1(v[1])}`).join(" "), class: "ed-pdf-find-mark" });
          g.append(poly);
          if (!first) first = poly;
          n++;
        };
        for (const ln of pl.lines) {
          if (editOf(p, ln)) continue; // replaced: its new words are matched below
          let ft = "";
          const map = [];
          ln.chars.forEach((c, ci) => { for (const ch of fold(c.ch).replace(/\s/g, " ")) { ft += ch; map.push(ci); } });
          for (let at = ft.indexOf(nq); at >= 0 && n < 2000; at = ft.indexOf(nq, at + Math.max(1, nq.length))) {
            mark(PT.quad(ln.chars, map[at], map[at + nq.length - 1]).map(vm));
          }
        }
        // the words of your text edits, measured in the font they are shown in
        const cv = paintTextLayer.cv || (paintTextLayer.cv = document.createElement("canvas").getContext("2d"));
        for (const a of p.annots) {
          if (a.type !== "tedit" || a.pic || !a.text) continue;
          const ft = fold(a.text);
          if (ft.length !== a.text.length) continue;
          cv.font = `${a.italic ? "italic " : ""}${a.bold ? "700 " : ""}${a.vsize}px ${TEXT_FAMILY[a.fam] || TEXT_FAMILY.sans}`;
          const t = ((a.ang || 0) * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t);
          const P = (u, v) => [a.at[0] + u * c - v * sn, a.at[1] + u * sn + v * c];
          for (let at = ft.indexOf(fold(q)); at >= 0 && n < 2000; at = ft.indexOf(fold(q), at + 1)) {
            const u0 = cv.measureText(a.text.slice(0, at)).width, u1 = cv.measureText(a.text.slice(0, at + q.length)).width;
            mark([P(u0, a.vsize * 0.24), P(u1, a.vsize * 0.24), P(u1, -a.vsize * 0.86), P(u0, -a.vsize * 0.86)]);
          }
        }
        g.dataset.hits = String(n);
        if (first && TX.hitScroll) { TX.hitScroll = false; first.classList.add("is-cur"); const r = first.getBoundingClientRect(), pr = ui.pv.getBoundingClientRect(); if (r.top < pr.top + 40 || r.bottom > pr.bottom - 40) ui.pv.scrollTop += r.top - pr.top - pr.height / 3; }
        else if (first) first.classList.add("is-cur");
      }
    }
    /** The box of a changed line, as long as its new words are. */
    const grown = (b, a) => (a && a.grow && !b.ang ? { ...b, x1: Math.max(b.x0 + 6, b.x1 + a.grow) } : b);
    /** Why a page has no text to change ("" when it has some): said over the page, so a click is never answered with nothing. */
    function whyNoText(p, pl) {
      if (p.blank) return "This is a blank page. Use the Text tool to write on it.";
      if (!pl) { const sc = srcOf(p); return sc && sc.kind === "image" ? "This page is a picture, so it has no text that can be edited." : "The text of this page cannot be read, so it cannot be edited."; }
      if (pl.lines.some((l) => l.editable)) return "";
      const why = pl.lines.find((l) => l.why && l.why !== "empty");
      if (why) return `${WHY[why.why]} No text on this page can be edited.`;
      const area = (pl.geo.crop[2] - pl.geo.crop[0]) * (pl.geo.crop[3] - pl.geo.crop[1]);
      const pics = pl.images.reduce((n, im) => n + Math.abs(im.ctm[0] * im.ctm[3] - im.ctm[1] * im.ctm[2]), 0);
      const hidden = pl.runs.some((r) => (r.tr === 3 || r.tr === 7) && r.text.trim());
      if (pics > 0.4 * area || (hidden && pics)) return `This page is a scan: a picture of text, not real text, so it cannot be edited.${hidden ? " Its hidden search text stays as it is." : ""}`;
      return "This page has no text to edit.";
    }
    const WHY = {
      letters: "This text’s font does not say which letters it draws.", rtl: "Right-to-left text cannot be edited yet.", vertical: "Vertical text cannot be edited yet.",
      shared: "This text is part of a drawing that is used more than once.", odd: "This text is set in a way that cannot be edited.",
    };
    /** A click with the Edit text tool: open the line under the pointer (a little slack on touch). */
    async function pickTextLine(pt) {
      const p = pageById(S.cur);
      const pl = await linesOf(p);
      if (pageById(S.cur) !== p) return;
      if (!pl) { toast(whyNoText(p, pl)); return; }
      const vm = PT.viewMap(pl.geo, p.rot);
      const slack = TOUCH ? 6 : 2;
      let best = null, bd = Infinity, stuck = null;
      for (const ln of pl.lines) {
        const b = grown(lineGeom(ln, vm), editOf(p, ln));
        if (!ln.editable) { if (WHY[ln.why] && pt[0] >= b.x0 && pt[0] <= b.x1 && pt[1] >= b.y0 && pt[1] <= b.y1) stuck = ln; continue; }
        const dx = Math.max(b.x0 - pt[0], 0, pt[0] - b.x1), dy = Math.max(b.y0 - pt[1], 0, pt[1] - b.y1);
        const d = Math.hypot(dx, dy);
        if (d <= slack && d < bd) { bd = d; best = ln; }
      }
      if (!best && stuck) { closeLineEditor(); toast(WHY[stuck.why]); return; }
      if (!best) {
        // no line here: the picture on top under the pointer, if any
        const pic = pl.images.slice().reverse().find((im) => {
          const [o, x, y] = picGeom(im, vm).quad;
          const ax = x[0] - o[0], ay = x[1] - o[1], bx = y[0] - o[0], by = y[1] - o[1], det = ax * by - ay * bx;
          const dx = pt[0] - o[0], dy = pt[1] - o[1];
          const u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det;
          return u >= 0 && u <= 1 && v >= 0 && v <= 1;
        });
        if (pic) { openPictureBar(p, pl, pic); return; }
      }
      if (!best) { closeLineEditor(); toast(whyNoText(p, pl) || `${TOUCH ? "Tap" : "Click"} a line of text or a picture to change it.`); return; }
      openLineEditor(p, pl, best, pt);
    }
    function closeLineEditor() {
      const ed = TX.ed;
      if (!ed) return;
      TX.ed = null;
      ed.wrap.remove();
    }
    /** Replace, remove or restore a picture that is part of the PDF. */
    function openPictureBar(p, pl, im) {
      closeLineEditor();
      const q = picGeom(im, PT.viewMap(pl.geo, p.rot));
      const ex = picEditOf(p, im);
      const change = (img, label) => {
        const cur = pageById(p.id);
        if (!cur || S.cur !== p.id) return;
        const old = picEditOf(cur, im);
        const a = {
          id: old ? old.id : newId(), type: "tedit", runs: [], orig: "", text: "",
          pic: { i: im.i, name: im.name, ctm: im.ctm.slice() }, img,
          bg: old ? old.bg : sampleBg(p, q), quad: q.quad.map((v) => v.map(round1)),
          box: { x0: round1(q.x0), y0: round1(q.y0), x1: round1(q.x1), y1: round1(q.y1) },
        };
        closeLineEditor();
        if (old) updateAnnot(a); else addAnnot(a);
        commit(label);
        ui.pv.focus({ preventScroll: true });
      };
      const btn = (text, act, kind, fn) => h("button", { type: "button", class: `ed-pdf-btn ed-pdf-btn--${kind} ed-pdf-btn--sm`, "data-pic-act": act, onClick: fn }, text);
      const bar = h("div", { class: "ed-pdf-tedit-bar", role: "group", "aria-label": "Picture in the PDF" },
        h("p", { class: "ed-pdf-tedit-info", text: ex ? (ex.img ? "Picture replaced" : "Picture removed") : /scan/.test(whyNoText(p, pl)) ? "This page is a scan, a picture of text. Its words cannot be edited." : `Picture, ${im.w} × ${im.h} px` }),
        btn("Replace…", "replace", "primary", () => choosePicture((asset) => change(asset.id, "Replace picture"))),
        ex && !ex.img ? null : btn("Remove", "remove", "ghost", () => change(null, "Remove picture")),
        ex ? btn("Restore original", "restore", "ghost", () => { closeLineEditor(); removeAnnot(ex.id); commit("Restore picture"); toast("The original picture is back."); }) : null);
      const frame = h("div", { class: "ed-pdf-tedit-pic" });
      const wrap = h("div", { class: "ed-pdf-tedit" }, frame, bar);
      ui.sheet.append(wrap);
      const place = (k) => {
        Object.assign(frame.style, { left: `${q.x0 * k}px`, top: `${q.y0 * k}px`, width: `${(q.x1 - q.x0) * k}px`, height: `${(q.y1 - q.y0) * k}px` });
        const bh = bar.offsetHeight || 40, ph = pageSize(p).h * k;
        bar.style.left = `${Math.max(0, Math.min(q.x0 * k, pageSize(p).w * k - bar.offsetWidth))}px`;
        bar.style.top = `${q.y0 * k - bh - 8 >= 0 ? q.y0 * k - bh - 8 : Math.min(q.y1 * k + 8, ph - bh - 8)}px`;
      };
      TX.ed = { wrap, inp: null, p: p.id, k: currentScale(), rot: p.rot, place };
      place(TX.ed.k);
      bar.querySelector("button").focus({ preventScroll: true });
    }
    function openLineEditor(p, pl, ln, pt) {
      closeLineEditor();
      const vm = PT.viewMap(pl.geo, p.rot);
      const b = lineGeom(ln, vm);
      const ex = editOf(p, ln);
      const fam = ln.font.family, bold = ln.font.bold, italic = ln.font.italic;
      const color = hexOf(ln.fill);
      const bg = ex ? ex.bg : sampleBg(p, b);
      const inp = h("input", { type: "text", class: "ed-pdf-tedit-in", value: ex ? ex.text : ln.text, "aria-label": "Text of this line", spellcheck: "true", autocomplete: "off", maxlength: "2000" });
      const info = h("p", { class: "ed-pdf-tedit-info", role: "status" });
      const restoreBtn = h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--ghost ed-pdf-btn--sm", hidden: !ex, onClick: () => { const id = ex.id; closeLineEditor(); removeAnnot(id); commit("Restore text"); toast("The original text is back."); } }, "Restore original");
      const doneBtn = h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--primary ed-pdf-btn--sm", onClick: () => save() }, "Done");
      const bar = h("div", { class: "ed-pdf-tedit-bar" }, info, restoreBtn, doneBtn);
      const wrap = h("div", { class: "ed-pdf-tedit" }, inp, bar);
      const st = inp.style;
      st.fontFamily = TEXT_FAMILY[fam] || TEXT_FAMILY.sans; st.fontWeight = bold ? "700" : "400"; st.fontStyle = italic ? "italic" : "normal";
      st.color = color; st.background = bg;
      let k = currentScale();
      const cv = document.createElement("canvas").getContext("2d");
      const fontAt = (px) => `${st.fontStyle} ${st.fontWeight} ${px}px ${st.fontFamily}`;
      cv.font = fontAt(100);
      const plainW = (cv.measureText(ln.text).width / 100) * ln.size; // the line in the stand-in font, in points
      const flat = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) && !b.ang;
      const space = flat ? clamp((b.x1 - b.x0 - plainW) / Math.max(1, [...ln.text].length), -0.12 * ln.size, 0.4 * ln.size) : 0; // so the stand-in takes the room of the original
      const fit = () => { inp.style.width = "0px"; inp.style.width = `${Math.max((b.x1 - b.x0) * k + 8, inp.scrollWidth + 6)}px`; };
      const place = (k2) => {
        k = k2;
        st.left = `${b.x0 * k - 3}px`; st.top = `${b.y0 * k - 2}px`;
        st.minWidth = `${(b.x1 - b.x0) * k + 8}px`; st.height = `${(b.y1 - b.y0) * k + 4}px`;
        st.fontSize = `${ln.size * k}px`; st.letterSpacing = `${space * k}px`;
        fit();
        // the bar goes above the line, so the lines below stay readable; below it when there is no room above
        const bh = bar.offsetHeight || 40;
        bar.style.left = `${Math.max(0, Math.min(b.x0 * k - 3, pageSize(p).w * k - bar.offsetWidth))}px`;
        bar.style.top = `${b.y0 * k - 2 - bh - 8 >= 0 ? b.y0 * k - 2 - bh - 8 : b.y1 * k + 8}px`;
      };
      const describe = () => {
        const w = PT.tryLine(ln, pl.runs, inp.value.replace(/[\r\n\t]+/g, " "));
        info.textContent = w.how === "standard"
          ? `Font: ${w.std}, the closest standard font to ${w.base || "the original"}${w.miss.length ? `, which has no ${listOf(w.miss)} here` : ""}${w.lost ? `. ${plural(w.lost, "character")} cannot be written with it and will show as ?` : ""}`
          : `Font: ${w.base || "the original font"} (the original)`;
        const g = grown(b, w), hit = w.grow > 1 && flat && pl.lines.some((l) => { if (l === ln || !l.text.trim()) return false; const o = lineGeom(l, vm); return o.x0 >= b.x1 - 1 && o.x0 < g.x1 && o.y0 < b.y1 - 2 && o.y1 > b.y0 + 2; });
        if (hit) info.textContent += ". This line now runs into the text beside it.";
        info.classList.toggle("is-warn", w.how === "standard" || hit);
        return w;
      };
      inp.addEventListener("input", () => { describe(); place(k); });
      inp.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && /^[-+=_0]$/.test(e.key)) return; // zoom
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); save(); }
        else if (e.key === "Escape") { e.preventDefault(); closeLineEditor(); ui.pv.focus({ preventScroll: true }); }
      });
      inp.addEventListener("blur", () => setTimeout(() => { if (TX.ed && TX.ed.inp === inp && !wrap.contains(document.activeElement)) save(); }, 0));
      function save() {
        if (!TX.ed || TX.ed.inp !== inp) return;
        const text = inp.value.replace(/[\r\n\t]+/g, " ");
        const w = describe();
        closeLineEditor();
        if (text === (ex ? ex.text : ln.text)) return;
        if (text === ln.text) { removeAnnot(ex.id); commit("Restore text"); return; }
        const a = {
          id: ex ? ex.id : newId(), type: "tedit",
          runs: ln.runs.map((r) => ({ i: r.i, text: r.text, o: [Math.round(r.glyphs[0].o[0] * 1000) / 1000, Math.round(r.glyphs[0].o[1] * 1000) / 1000] })),
          orig: ln.text, text, fam, bold, italic, color, bg,
          box: { x0: round1(b.x0), y0: round1(b.y0), x1: round1(b.x1), y1: round1(b.y1) }, at: [round1(b.at[0]), round1(b.at[1])], ang: b.ang, vsize: round1(ln.size * 10) / 10,
          how: w.how, lost: w.lost, font: w.how === "standard" ? w.std : w.base, grow: round1(w.grow),
        };
        if (ex) updateAnnot(a); else addAnnot(a);
        commit(text ? "Edit PDF text" : "Delete PDF text");
        if (w.how === "standard") toast(`${w.base || "The original font"} has no ${listOf(w.miss) || "such letters"} in this PDF, so ${w.lost ? "" : "the changed words are in "}${w.std}${w.lost ? ` is used, and ${plural(w.lost, "character")} it lacks will show as ?` : ", the closest match"}.`);
        ui.pv.focus({ preventScroll: true });
      }
      ui.sheet.append(wrap);
      TX.ed = { wrap, inp, p: p.id, k, rot: p.rot, place };
      describe();
      place(k);
      inp.focus({ preventScroll: true });
      // the caret goes where the click was
      let at = inp.value.length;
      if (pt && flat) {
        cv.font = fontAt(ln.size);
        const x = pt[0] - b.x0;
        let bd = Infinity, off = 0;
        if (ex) for (let i = 0, w = 0; i <= ex.text.length; i++) { w = cv.measureText(ex.text.slice(0, i)).width + space * i; if (Math.abs(w - x) < bd) { bd = Math.abs(w - x); at = i; } }
        else for (const c of ln.chars) { const d = Math.abs(vm(c.o)[0] - pt[0]); if (d < bd && off <= ln.text.length) { bd = d; at = off; } off += c.ch.length; }
        if (!ex && Math.abs(b.x1 - pt[0]) < bd) at = ln.text.length;
      }
      inp.setSelectionRange(at, at);
    }
    const listOf = (cs) => { const l = cs.slice(0, 6).map((c) => `“${c}”`); return cs.length > 6 ? `${l.join(", ")} and more` : l.length > 1 ? `${l.slice(0, -1).join(", ")} or ${l[l.length - 1]}` : l[0] || ""; };
    /** Export: give each source file its text edits (and crops) for real, as an incremental update, before the build reads it.
     *  Pages that share a source page but differ get their own changed copy of it (a variant page). */
    let idxOver = null;
    const idxOf = (p) => (idxOver && idxOver.has(p.id) ? idxOver.get(p.id) : p.idx);
    const sigOf = (eds) => (eds.length ? JSON.stringify(eds.map((a) => [a.runs.map((r) => r.i), a.text, a.pic ? [a.pic.i, a.img] : 0])) : "");
    const planOf = (idx, eds, variant) => ({
      idx, variant, edits: eds.filter((a) => !a.pic).map((a) => ({ runs: a.runs, text: a.text, orig: a.orig })),
      images: eds.filter((a) => a.pic).map((a) => {
        const as = a.img ? S.assets.get(a.img) : null;
        if (a.img && !as) throw Object.assign(new Error("A picture you added is no longer stored in this browser. Replace it again."), { code: "E-PDFED-IMAGE" });
        return { key: a.pic, img: as ? as.pdf : null, fit: "fit" };
      }),
    });
    async function applyPatches(pages, map) {
      idxOver = new Map();
      const groups = new Map(); // src id -> Map(idx -> [{p, sig}])
      for (const p of pages) {
        const sc = p.blank ? null : srcOf(p);
        if (!sc || sc.kind !== "pdf") continue;
        const eds = teditsOf(p), sig = sigOf(eds);
        if (!groups.has(sc.id)) groups.set(sc.id, new Map());
        const gm = groups.get(sc.id);
        if (!gm.has(p.idx)) gm.set(p.idx, []);
        gm.get(p.idx).push({ p, sig, eds });
      }
      const reports = [];
      for (const [srcId, gm] of groups) {
        const plans = [], owners = [];
        for (const [idx, list] of gm) {
          const sigs = [...new Set(list.map((x) => x.sig).filter(Boolean))];
          if (!sigs.length) continue;
          const plain = list.some((x) => !x.sig);
          sigs.forEach((sig, k) => {
            const it = list.find((x) => x.sig === sig);
            plans.push(planOf(idx, it.eds, plain || k > 0));
            owners.push(list.filter((x) => x.sig === sig).map((x) => x.p.id));
          });
        }
        if (!plans.length) continue;
        const sc = S.sources.get(srcId);
        const r = await PT.patch(map.get(srcId) || sc.bytes, plans);
        map.set(srcId, r.bytes);
        plans.forEach((_, k) => { for (const id of owners[k]) idxOver.set(id, r.idx[k]); });
        reports.push(...r.fonts);
      }
      return reports;
    }

    /* ================================================================ form fields (AcroForm)
     * Fields are read from the file with the PDF core (names, types, flags, options, widget rectangles), shown as real
     * inputs over the page, kept in S.forms (undoable, saved with the session) and written with the engine's
     * pdf.fill-form on export, which also draws their appearances. */
    const FORM_MAX = 2000;
    const fkey = (srcId, name) => `${srcId}|${name}`;
    function pdfStr(v) {
      const I = window.OXI_PDF_CORE._internal;
      if (v instanceof I.PdfString) {
        const b = v.bytes;
        let out = "";
        if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { for (let i = 2; i + 1 < b.length; i += 2) out += String.fromCharCode((b[i] << 8) | b[i + 1]); }
        else for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
        return out.slice(0, 20000);
      }
      if (v instanceof I.PdfName) return v.v;
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
      return null;
    }
    /** The page's crop box and /Rotate, as the renderer uses them. */
    function formPageGeo(doc, pg) {
      const R = (v) => doc.resolve(v);
      const box = (k) => {
        const b = R(pg.dict.has(k) ? pg.dict.get(k) : pg.inh[k]);
        if (!Array.isArray(b) || b.length < 4) return null;
        const n = b.slice(0, 4).map((x) => Number(R(x)));
        if (!n.every(Number.isFinite)) return null;
        return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
      };
      const media = box("MediaBox") || [0, 0, 612, 792];
      const crop = box("CropBox") || media;
      const r = Number(R(pg.dict.has("Rotate") ? pg.dict.get("Rotate") : pg.inh.Rotate)) || 0;
      return { crop, rotate: (((Math.round(r / 90) * 90) % 360) + 360) % 360 };
    }
    /** Every fillable field of a PDF, or null when it has none. Hostile files: depth, count and string sizes are capped. */
    async function readForm(bytes) {
      const I = window.OXI_PDF_CORE && window.OXI_PDF_CORE._internal;
      if (!I) return null;
      const doc = await I.openDoc(bytes);
      const R = (v) => doc.resolve(v);
      const af = R(doc.catalog().get("AcroForm"));
      if (!(af instanceof I.PdfDict)) return null;
      const roots = R(af.get("Fields"));
      if (!Array.isArray(roots) || !roots.length) return null;
      const pages = doc.pages();
      const geo = pages.map((pg) => formPageGeo(doc, pg));
      const annPage = new Map();
      pages.forEach((pg, i) => { const an = R(pg.dict.get("Annots")); if (Array.isArray(an)) for (const r of an.slice(0, 5000)) if (r instanceof I.PdfRef) annPage.set(r.num, i); });
      const pageByRef = new Map(pages.map((pg, i) => [pg.ref ? pg.ref.num : -1, i]));
      const daSize = (da) => { const m = /([\d.]+)\s+Tf/.exec(da || ""); return m ? clamp(Number(m[1]) || 0, 0, 200) : 0; };
      const num = (v, d) => { const x = R(v); return typeof x === "number" && Number.isFinite(x) ? x : d; };
      const fields = [];
      const seen = new Set();
      const stack = roots.slice(0, FORM_MAX).reverse().map((r) => ({ r, parent: "", ft: null, ff: 0, v: undefined, da: pdfStr(R(af.get("DA"))) || "", q: 0, opt: null, maxLen: 0, depth: 0 }));
      let visits = 0;
      while (stack.length && fields.length < FORM_MAX && visits++ < FORM_MAX * 8) {
        const it = stack.pop();
        if (it.depth > 32) continue;
        if (it.r instanceof I.PdfRef) { if (seen.has(it.r.num)) continue; seen.add(it.r.num); }
        const d = R(it.r);
        if (!(d instanceof I.PdfDict)) continue;
        const t = d.has("T") ? pdfStr(R(d.get("T"))) : null;
        const name = t === null ? it.parent : it.parent ? `${it.parent}.${t}` : t;
        const ft = d.has("FT") ? pdfStr(R(d.get("FT"))) : it.ft;
        const ff = num(d.get("Ff"), it.ff);
        const v = d.has("V") ? R(d.get("V")) : it.v;
        const da = d.has("DA") ? pdfStr(R(d.get("DA"))) || it.da : it.da;
        const q = num(d.get("Q"), it.q);
        const opt = d.has("Opt") ? R(d.get("Opt")) : it.opt;
        const maxLen = num(d.get("MaxLen"), it.maxLen);
        const kids = R(d.get("Kids"));
        const kidList = Array.isArray(kids) ? kids.slice(0, FORM_MAX) : [];
        const kidFields = kidList.filter((k) => { const kd = R(k); return kd instanceof I.PdfDict && kd.has("T"); });
        if (kidFields.length) {
          for (const k of kidFields.reverse()) stack.push({ r: k, parent: name, ft, ff, v, da, q, opt, maxLen, depth: it.depth + 1 });
          continue;
        }
        const widgets = [];
        for (const w of kidList.length ? kidList : [it.r]) {
          const wd = R(w);
          if (!(wd instanceof I.PdfDict)) continue;
          const rect = R(wd.get("Rect"));
          if (!Array.isArray(rect) || rect.length < 4) continue;
          const rr = rect.slice(0, 4).map((x) => Number(R(x)));
          if (!rr.every(Number.isFinite)) continue;
          let page = w instanceof I.PdfRef && annPage.has(w.num) ? annPage.get(w.num) : -1;
          if (page < 0) { const pr = wd.get("P"); if (pr instanceof I.PdfRef && pageByRef.has(pr.num)) page = pageByRef.get(pr.num); }
          if (page < 0) continue;
          const flags = num(wd.get("F"), 0);
          if (flags & 2) continue; // hidden
          const ap = R(wd.get("AP"));
          const n = ap instanceof I.PdfDict ? R(ap.get("N")) : null;
          const on = n instanceof I.PdfDict ? n.keys().find((x) => x !== "Off") || null : null;
          widgets.push({
            page, rect: [Math.min(rr[0], rr[2]), Math.min(rr[1], rr[3]), Math.max(rr[0], rr[2]), Math.max(rr[1], rr[3])],
            on, as: pdfStr(R(wd.get("AS"))), size: daSize(wd.has("DA") ? pdfStr(R(wd.get("DA"))) : da), q: num(wd.get("Q"), q),
          });
        }
        if (!widgets.length || !name) continue;
        let type = null;
        if (ft === "Tx") type = "text";
        else if (ft === "Btn") type = ff & (1 << 16) ? null : ff & (1 << 15) ? "radio" : "check";
        else if (ft === "Ch") type = ff & (1 << 17) ? "combo" : "list";
        if (!type) continue; // push buttons and signature fields have nothing to fill
        const options = Array.isArray(opt) ? opt.slice(0, 500).map((o) => { const x = R(o); if (Array.isArray(x)) return [pdfStr(R(x[0])) || "", pdfStr(R(x[1])) || pdfStr(R(x[0])) || ""]; const sv = pdfStr(x) || ""; return [sv, sv]; }) : [];
        let value;
        if (type === "check" || type === "radio") { const vv = pdfStr(v); value = vv && vv !== "Off" ? vv : ((widgets.find((w) => w.as && w.as !== "Off") || {}).as || "Off"); }
        else value = (Array.isArray(v) ? pdfStr(R(v[0])) : pdfStr(v)) || "";
        if (fields.some((f) => f.name === name)) continue;
        fields.push({
          name, type, value, options, widgets, maxLen: maxLen > 0 ? Math.min(maxLen, 100000) : 0,
          readonly: Boolean(ff & 1), required: Boolean(ff & 2), multiline: type === "text" && Boolean(ff & (1 << 12)), password: type === "text" && Boolean(ff & (1 << 13)),
        });
      }
      return fields.length ? { fields, geo } : null;
    }
    const formOf = (p) => { const sc = p && !p.blank ? srcOf(p) : null; return sc && sc.form ? sc.form : null; };
    const fieldValue = (srcId, f) => { const k = fkey(srcId, f.name); return Object.prototype.hasOwnProperty.call(S.forms, k) ? S.forms[k] : f.value; };
    const fieldLabel = (f) => (f.name.split(".").pop() || f.name).replace(/[_]+/g, " ").trim() || "Field";
    const filledCount = (src) => src.form.fields.filter((f) => { const v = fieldValue(src.id, f); return f.type === "check" || f.type === "radio" ? v !== "Off" : v !== ""; }).length;
    /** A widget's rectangle on the page as shown: source /Rotate and crop box, then the editor's own turns. */
    function widgetRect(src, p, w) {
      const g = src.form.geo[w.page] || { crop: [0, 0, 612, 792], rotate: 0 };
      const [x0, y0, x1, y1] = g.crop;
      const W0 = x1 - x0, H0 = y1 - y0;
      const vis = ([ux, uy]) => {
        let vx, vy, W, H;
        if (g.rotate === 90) { vx = uy - y0; vy = x1 - ux; W = H0; H = W0; }
        else if (g.rotate === 180) { vx = x1 - ux; vy = y1 - uy; W = W0; H = H0; }
        else if (g.rotate === 270) { vx = y1 - uy; vy = ux - x0; W = H0; H = W0; }
        else { vx = ux - x0; vy = uy - y0; W = W0; H = H0; }
        let pt = [vx, H - vy], bw = W, bh = H;
        for (let t = 0; t < ((p.rot || 0) / 90) % 4; t++) { pt = [bh - pt[1], pt[0]]; [bw, bh] = [bh, bw]; }
        return pt;
      };
      const a = vis([w.rect[0], w.rect[1]]), b = vis([w.rect[2], w.rect[3]]);
      return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]), turned: (g.rotate + (p.rot || 0)) % 180 !== 0 };
    }
    function setField(srcId, f, value) {
      const k = fkey(srcId, f.name);
      if (fieldValue(srcId, f) === value) return;
      S.forms = { ...S.forms, [k]: value };
      commit(`Fill “${fieldLabel(f)}”`, `form:${k}`);
    }
    let formKey = "";
    function drawFormLayer() {
      const p = pageById(S.cur);
      const form = formOf(p);
      if (!ui.form) {
        if (!form) return;
        ui.form = h("div", { class: "ed-pdf-formlayer", role: "group", "aria-label": "Form fields" });
        ui.sheet.append(ui.form);
      }
      ui.form.classList.toggle("is-off", S.tool !== "select");
      const k = currentScale();
      const key = form ? `${p.id}:${p.rot}:${k.toFixed(4)}:${p.src}` : "";
      const src = form ? srcOf(p) : null;
      if (key === formKey) {
        // Same page and zoom: only bring values up to date (undo, redo), never touching the field being typed in.
        for (const el of ui.form.querySelectorAll("[data-fname]")) {
          if (el === document.activeElement) continue;
          const f = form.fields.find((x) => x.name === el.dataset.fname);
          if (!f) continue;
          const v = fieldValue(src.id, f);
          if (el.type === "checkbox") el.checked = v !== "Off";
          else if (el.type === "radio") el.checked = v === el.value;
          else if (el.value !== v) el.value = v;
        }
        return;
      }
      formKey = key;
      ui.form.textContent = "";
      if (!form) return;
      for (const f of form.fields) {
        f.widgets.forEach((w, wi) => {
          if (w.page !== p.idx) return;
          const r = widgetRect(src, p, w);
          if (r.w < 2 || r.h < 2) return;
          const v = fieldValue(src.id, f);
          const label = fieldLabel(f);
          const auto = f.multiline ? 11 : clamp(r.h * (r.turned ? 0.5 : 0.62), 6, 14);
          const fs = (w.size || auto) * k;
          let el;
          if (f.type === "text") {
            el = f.multiline ? h("textarea", { rows: "1" }) : h("input", { type: f.password ? "password" : "text", autocomplete: "off" });
            el.value = v;
            if (f.maxLen) el.maxLength = f.maxLen;
            el.spellcheck = true;
            el.addEventListener("input", () => setField(src.id, f, el.value));
          } else if (f.type === "check" || f.type === "radio") {
            el = h("input", { type: f.type === "radio" ? "radio" : "checkbox", name: `ff-${p.id}-${f.name}`, value: w.on || "Yes" });
            el.checked = f.type === "radio" ? v === (w.on || "Yes") : v !== "Off";
            el.addEventListener("change", () => setField(src.id, f, f.type === "radio" ? (el.checked ? el.value : "Off") : el.checked ? w.on || "Yes" : "Off"));
          } else {
            el = h("select", {}, (f.options.some(([ex]) => ex === v) || !v ? [] : [h("option", { value: v, text: v })]).concat(f.type === "combo" && !f.options.some(([ex]) => ex === "") ? [h("option", { value: "", text: "" })] : [], f.options.map(([ex, disp]) => h("option", { value: ex, text: disp }))));
            el.value = v;
            el.addEventListener("change", () => setField(src.id, f, el.value));
          }
          el.dataset.fname = f.name;
          el.classList.add("ed-pdf-ff", `ed-pdf-ff--${f.type}`);
          if (f.readonly) { el.disabled = f.type !== "text"; el.readOnly = true; el.classList.add("is-ro"); }
          if (f.required) el.required = true;
          el.setAttribute("aria-label", label + (f.required ? " (required)" : ""));
          el.title = f.name;
          Object.assign(el.style, { left: `${r.x * k}px`, top: `${r.y * k}px`, width: `${r.w * k}px`, height: `${r.h * k}px`, fontSize: `${Math.max(6, fs)}px`, textAlign: w.q === 1 ? "center" : w.q === 2 ? "right" : "" });
          el.dataset.w = String(wi);
          // fingers: a field smaller than a fingertip gets a clear pad around it that passes the tap on
          if (TOUCH && !f.readonly && (r.w * k < 40 || r.h * k < 40)) {
            const pw = Math.max(40, r.w * k), ph = Math.max(40, r.h * k);
            const pad = h("span", { class: "ed-pdf-ffpad", "aria-hidden": "true", style: { left: `${r.x * k + (r.w * k - pw) / 2}px`, top: `${r.y * k + (r.h * k - ph) / 2}px`, width: `${pw}px`, height: `${ph}px` } });
            pad.addEventListener("click", (e) => {
              e.preventDefault();
              if (el.type === "checkbox" || el.type === "radio") el.click();
              else { el.focus(); if (el.tagName === "SELECT" && el.showPicker) { try { el.showPicker(); } catch { /* needs a user gesture: the focus is enough */ } } }
            });
            ui.form.prepend(pad); // under every field, so a pad never covers a neighbour
          }
          ui.form.append(el);
        });
      }
    }
    /** Move to the next field without a value (in page order, then top to bottom), opening its page if needed. */
    function focusNextEmpty() {
      const p = pageById(S.cur);
      const order = [];
      for (const pg of S.pages) {
        const sc = pg.blank ? null : srcOf(pg);
        if (!sc || !sc.form) continue;
        for (const f of sc.form.fields) {
          if (f.readonly) continue;
          const v = fieldValue(sc.id, f);
          if (f.type === "check" || f.type === "radio" ? v !== "Off" : v !== "") continue;
          const w = f.widgets.find((x) => x.page === pg.idx);
          if (w) order.push({ pg, f, y: -w.rect[3], x: w.rect[0] });
        }
      }
      const pos = (o) => pageIndex(o.pg.id) * 1e6 + o.y * 10 + o.x / 100;
      order.sort((a, b) => pos(a) - pos(b));
      const curName = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fname : null;
      const ci = p ? pageIndex(p.id) : 0;
      const next = order.find((o) => pageIndex(o.pg.id) > ci || (pageIndex(o.pg.id) === ci && o.f.name !== curName && (!curName || pos(o) > pos(order.find((x) => x.f.name === curName) || { pg: o.pg, y: -Infinity, x: 0 })))) || order[0];
      if (!next) { toast("Every field has a value."); return; }
      if (S.view !== "page" || S.cur !== next.pg.id) openPage(next.pg.id);
      if (S.tool !== "select") chooseTool("select");
      requestAnimationFrame(() => { const el = ui.form && [...ui.form.querySelectorAll("[data-fname]")].find((x) => x.dataset.fname === next.f.name); if (el) { el.focus({ preventScroll: false }); el.scrollIntoView({ block: "nearest", inline: "nearest" }); } });
    }
    /** Clear every field of one file (text to empty, boxes unticked, choices unset). One undo step. */
    function clearForm(src) {
      const next = { ...S.forms };
      for (const f of src.form.fields) if (!f.readonly) next[fkey(src.id, f.name)] = f.type === "check" || f.type === "radio" ? "Off" : "";
      S.forms = next;
      commit("Clear form");
    }
    function firstFieldPage(src) {
      const minPage = Math.min(...src.form.fields.flatMap((f) => f.widgets.map((w) => w.page)));
      return S.pages.find((p) => p.src === src.id && p.idx === minPage) || S.pages.find((p) => p.src === src.id && src.form.fields.some((f) => f.widgets.some((w) => w.page === p.idx))) || null;
    }
    /** The values to write for one file: only fields the user changed. */
    function formValuesFor(src) {
      const out = {};
      if (!src.form) return out;
      for (const f of src.form.fields) { const k = fkey(src.id, f.name); if (Object.prototype.hasOwnProperty.call(S.forms, k) && S.forms[k] !== f.value) out[f.name] = S.forms[k]; }
      return out;
    }
    /** Fill (and, when asked, flatten) the forms of the files these pages come from; the build then reads the filled copies. */
    let filledBytes = null;
    const bytesOf = (sc) => (filledBytes && filledBytes.get(sc.id)) || sc.bytes;
    async function withForms(pages, o, fn) {
      const map = new Map();
      for (const id of new Set(pages.map((p) => p.src).filter(Boolean))) {
        const sc = S.sources.get(id);
        if (!sc || sc.kind !== "pdf" || !sc.form) continue;
        const vals = formValuesFor(sc);
        const flatten = Boolean(o.flattenForm);
        if (!Object.keys(vals).length && !flatten) continue;
        if (o.cancelled()) throw cancelledErr();
        const step = Object.keys(vals).length ? { tool: "pdf.fill-form", opts: { values: JSON.stringify(vals), flatten } } : { tool: "pdf.flatten", opts: {} };
        if (o.onForm) o.onForm();
        const run = engine.run([step.tool], { pipeline: { steps: [step] } }, sc.bytes, "form.pdf");
        o.setCancel(run.cancel);
        map.set(id, new Uint8Array(engineOutputs(await run.promise)[0].data));
      }
      filledBytes = map;
      try {
        const rep = await applyPatches(pages, map);
        if (o.onPatched) o.onPatched(rep);
        return await fn();
      } finally { filledBytes = null; idxOver = null; }
    }
    const formsIn = (pages) => [...new Set(pages.map((p) => p.src).filter(Boolean))].map((id) => S.sources.get(id)).filter((sc) => sc && sc.form);
    const selAnnot = () => { const p = pageById(S.cur); return p && S.annSel ? p.annots.find((a) => a.id === S.annSel) || null : null; };
    function annotBounds(a) {
      if (a.type === "ink" || a.type === "line" || a.type === "arrow") {
        const xs = a.pts.map((q) => q[0]), ys = a.pts.map((q) => q[1]);
        return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      }
      return { x0: a.cx - a.w / 2, y0: a.cy - a.h / 2, x1: a.cx + a.w / 2, y1: a.cy + a.h / 2 };
    }
    function drawHandles() {
      if (!ui.ann) return;
      const g = ui.ann.lastChild;
      g.textContent = "";
      const a = selAnnot();
      if (!a || S.view !== "page") return;
      const u = 1 / currentScale();
      const hs = 5 * u;
      if (BOX_TYPES.has(a.type) && a.type !== "note") {
        const hw = a.w / 2, hh = a.h / 2;
        const grp = s("g", { transform: `translate(${a.cx} ${a.cy}) rotate(${a.rot || 0})` });
        grp.append(s("rect", { x: -hw, y: -hh, width: a.w, height: a.h, class: "ed-pdf-sel", "stroke-width": 1.5 * u, "stroke-dasharray": `${4 * u} ${3 * u}`, "pointer-events": "none" }));
        const spots = a.type === "text"
          ? [["w", -hw, 0, "ew-resize"], ["e", hw, 0, "ew-resize"]]
          : [["nw", -hw, -hh, "nwse-resize"], ["n", 0, -hh, "ns-resize"], ["ne", hw, -hh, "nesw-resize"], ["e", hw, 0, "ew-resize"], ["se", hw, hh, "nwse-resize"], ["s", 0, hh, "ns-resize"], ["sw", -hw, hh, "nesw-resize"], ["w", -hw, 0, "ew-resize"]];
        for (const [name, x, y, cur] of spots) {
          grp.append(s("rect", { x: x - 14 * u, y: y - 14 * u, width: 28 * u, height: 28 * u, fill: "transparent", "data-handle": name, style: `cursor:${cur}` }),
            s("rect", { x: x - hs, y: y - hs, width: hs * 2, height: hs * 2, rx: 1.5 * u, class: "ed-pdf-hd", "stroke-width": 1.5 * u, "pointer-events": "none" }));
        }
        const ry = -hh - 24 * u;
        grp.append(s("line", { x1: 0, y1: -hh, x2: 0, y2: ry, class: "ed-pdf-sel", "stroke-width": 1.5 * u, "pointer-events": "none" }),
          s("circle", { cx: 0, cy: ry, r: 14 * u, fill: "transparent", "data-handle": "rot", style: "cursor:grab" }),
          s("circle", { cx: 0, cy: ry, r: 6 * u, class: "ed-pdf-hd", "stroke-width": 1.5 * u, "pointer-events": "none" }));
        g.append(grp);
      } else if (a.type === "line" || a.type === "arrow") {
        a.pts.forEach((q, i) => g.append(s("circle", { cx: q[0], cy: q[1], r: 14 * u, fill: "transparent", "data-handle": `p${i}`, style: "cursor:move" }), s("circle", { cx: q[0], cy: q[1], r: 6 * u, class: "ed-pdf-hd", "stroke-width": 1.5 * u, "pointer-events": "none" })));
      } else {
        const b = annotBounds(a);
        const pad = 4 * u;
        g.append(s("rect", { x: b.x0 - pad, y: b.y0 - pad, width: b.x1 - b.x0 + pad * 2, height: b.y1 - b.y0 + pad * 2, class: "ed-pdf-sel", "stroke-width": 1.5 * u, "stroke-dasharray": `${4 * u} ${3 * u}`, "pointer-events": "none" }));
      }
    }
    function refreshAnnSel() {
      drawHandles();
      refreshQbar();
      refreshInspector();
      if (ui.ann) ui.ann.style.touchAction = S.tool !== "select" || S.annSel ? "none" : "pan-x pan-y";
    }
    function refreshQbar() {
      ui.qbar.textContent = "";
      const a = selAnnot();
      ui.qbar.hidden = !a || S.view !== "page" || Boolean(S.editing);
      if (ui.qbar.hidden) return;
      ui.qbar.append(
        iconBtn("copy", "Duplicate mark", () => duplicateAnnot()),
        iconBtn("trash", "Delete mark", () => deleteAnnot()),
        iconBtn("check", "Done", () => { S.annSel = null; refreshAnnSel(); }));
    }

    /* ------------------------------------------------ editing marks */
    const toPt = (e) => {
      const r = ui.ann.getBoundingClientRect();
      const p = pageById(S.cur);
      const ps = pageSize(p);
      return [(e.clientX - r.left) * (ps.w / r.width), (e.clientY - r.top) * (ps.h / r.height)];
    };
    function setAnnots(fn, live) {
      const id = S.cur;
      S.pages = S.pages.map((p) => (p.id === id ? { ...p, annots: fn(p.annots, p) } : p));
      void live;
    }
    function updateAnnot(a2) { setAnnots((list) => list.map((x) => (x.id === a2.id ? a2 : x))); }
    function addAnnot(a) { setAnnots((list) => [...list, a]); }
    function removeAnnot(id) { setAnnots((list) => list.filter((x) => x.id !== id)); }
    function liveRedraw() { drawAnnotLayer(); drawHandles(); positionEditor(); }
    function visibleCenter() {
      const p = pageById(S.cur);
      const ps = pageSize(p);
      const k = currentScale();
      const r = ui.ann.getBoundingClientRect(), v = ui.pv.getBoundingClientRect();
      const x0 = Math.max(r.left, v.left), x1 = Math.min(r.right, v.right), y0 = Math.max(r.top, v.top), y1 = Math.min(r.bottom, v.bottom);
      if (x1 <= x0 || y1 <= y0) return { x: ps.w / 2, y: ps.h / 2 };
      return { x: clamp(((x0 + x1) / 2 - r.left) / k, 0, ps.w), y: clamp(((y0 + y1) / 2 - r.top) / k, 0, ps.h) };
    }
    /** Put the caret in the selected note's text box (on a phone the options sheet opens for it). */
    function focusNoteText() {
      if (isPhone()) S.sheet = true;
      refreshInspector(true);
      requestAnimationFrame(() => { const ta = ui.inspector.querySelector(".ed-pdf-notein"); if (ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); } });
    }
    function patchAnnot(patch, label, merge, rebuild) {
      const a = selAnnot();
      if (!a) return;
      let a2 = { ...a, ...patch };
      if (a2.type === "text") a2 = withLayout(a2);
      updateAnnot(a2);
      liveRedraw();
      S.inspLock = !rebuild;
      commit(label, merge ? `${a.id}:${merge}` : undefined);
      S.inspLock = false;
      if (rebuild) refreshInspector(true);
    }
    function deleteAnnot() {
      const a = selAnnot();
      if (!a) return;
      removeAnnot(a.id);
      S.annSel = null;
      commit("Delete mark");
    }
    function duplicateAnnot() {
      const a = selAnnot();
      if (!a) return;
      const c = JSON.parse(JSON.stringify(a));
      c.id = uid("n");
      if (c.pts) c.pts = c.pts.map(([x, y]) => [x + 12, y + 12]); else { c.cx += 12; c.cy += 12; }
      addAnnot(c);
      S.annSel = c.id;
      commit("Duplicate mark");
    }
    function bringToFront() {
      const a = selAnnot();
      if (!a) return;
      setAnnots((list) => [...list.filter((x) => x.id !== a.id), a]);
      commit("Bring to front");
    }
    function placeAnnot(a, label) {
      addAnnot(a);
      S.annSel = a.id;
      S.tool = "select";
      commit(label);
    }
    function newId() { return uid("n"); }

    /* ------------------------------------------------ pointer gestures on the page */
    let gesture = null;
    function cancelGesture() {
      if (!gesture) return;
      window.removeEventListener("pointermove", gesture.move);
      window.removeEventListener("pointerup", gesture.up);
      window.removeEventListener("pointercancel", gesture.cancel);
      if (gesture.restore) { S.pages = gesture.restore; liveRedraw(); }
      gesture = null;
    }
    function beginGesture(e, g) {
      cancelGesture();
      gesture = g;
      g.restore = S.pages;
      g.pid = e.pointerId;
      g.move = (ev) => { if (ev.pointerId === g.pid) { ev.preventDefault(); g.onMove(ev); } };
      g.up = (ev) => { if (ev.pointerId !== g.pid) return; window.removeEventListener("pointermove", g.move); window.removeEventListener("pointerup", g.up); window.removeEventListener("pointercancel", g.cancel); gesture = null; g.onUp(ev); };
      g.cancel = () => cancelGesture();
      window.addEventListener("pointermove", g.move, { passive: false });
      window.addEventListener("pointerup", g.up);
      window.addEventListener("pointercancel", g.cancel);
    }
    function onAnnDown(e) {
      if (e.button > 0 || (e.pointerType === "touch" && !e.isPrimary)) return;
      const p = pageById(S.cur);
      if (!p) return;
      if (S.editing) finishEdit();
      const pt = toPt(e);
      const handle = e.target.closest?.("[data-handle]");
      const node = e.target.closest?.("[data-aid]");
      const a = node ? p.annots.find((x) => x.id === node.dataset.aid) : null;
      if (S.tool === "select") {
        if (handle && S.annSel) { e.preventDefault(); return startResize(handle.dataset.handle, e, pt); }
        if (a) {
          e.preventDefault();
          if (S.annSel !== a.id) { S.annSel = a.id; refreshAnnSel(); }
          return startMove(e, pt, a);
        }
        if (S.annSel) { S.annSel = null; refreshAnnSel(); }
        return;
      }
      e.preventDefault();
      if (S.tool === "edittext") return pickTextLine(pt);
      if (S.tool === "text" && a && a.type === "text") { S.annSel = a.id; return startEdit(a.id); }
      startCreate(e, pt);
    }
    function startMove(e, pt, a0) {
      const orig = a0;
      let moved = false;
      beginGesture(e, {
        onMove(ev) {
          const q = toPt(ev);
          const dx = q[0] - pt[0], dy = q[1] - pt[1];
          if (!moved && Math.hypot(dx, dy) * currentScale() < 3) return;
          moved = true;
          const a2 = orig.pts ? { ...orig, pts: orig.pts.map(([x, y]) => [round1(x + dx), round1(y + dy)]) } : { ...orig, cx: round1(orig.cx + dx), cy: round1(orig.cy + dy) };
          updateAnnot(a2);
          liveRedraw();
        },
        onUp() { if (moved) commit("Move mark"); },
      });
    }
    function startResize(which, e, pt) {
      const orig = selAnnot();
      if (!orig) return;
      const rad = ((orig.rot || 0) * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const toLocal = (q) => { const dx = q[0] - orig.cx, dy = q[1] - orig.cy; return [dx * cos + dy * sin, -dx * sin + dy * cos]; };
      let changed = false;
      const keepAr = orig.type === "image" || orig.type === "sig";
      void pt;
      beginGesture(e, {
        onMove(ev) {
          const q = toPt(ev);
          let a2;
          if (which === "rot") {
            let deg = (Math.atan2(q[1] - orig.cy, q[0] - orig.cx) * 180) / Math.PI + 90;
            if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
            else for (const t of [0, 90, 180, 270, 360]) if (Math.abs(deg - t) < 3) deg = t % 360;
            a2 = { ...orig, rot: ((Math.round(deg * 10) / 10) % 360 + 360) % 360 };
          } else if (which === "p0" || which === "p1") {
            let pt2 = [round1(q[0]), round1(q[1])];
            const other = orig.pts[which === "p0" ? 1 : 0];
            if (ev.shiftKey) { const ang = Math.round(Math.atan2(pt2[1] - other[1], pt2[0] - other[0]) / (Math.PI / 12)) * (Math.PI / 12); const len = Math.hypot(pt2[0] - other[0], pt2[1] - other[1]); pt2 = [round1(other[0] + Math.cos(ang) * len), round1(other[1] + Math.sin(ang) * len)]; }
            a2 = { ...orig, pts: which === "p0" ? [pt2, orig.pts[1]] : [orig.pts[0], pt2] };
          } else {
            const l = toLocal(q);
            const sx = which.includes("e") ? 1 : which.includes("w") ? -1 : 0;
            const sy = which.includes("s") ? 1 : which.includes("n") ? -1 : 0;
            const fx = -sx * (orig.w / 2), fy = -sy * (orig.h / 2);
            const minW = orig.type === "text" ? orig.size * 2 : 6, minH = 6;
            let w = sx ? Math.max(minW, sx * (l[0] - fx)) : orig.w;
            let hh = sy ? Math.max(minH, sy * (l[1] - fy)) : orig.h;
            if (keepAr && sx && sy) {
              const ar = orig.w / orig.h;
              if (w / ar > hh) hh = w / ar; else w = hh * ar;
            }
            const ccx = sx ? fx + (sx * w) / 2 : 0, ccy = sy ? fy + (sy * hh) / 2 : 0;
            a2 = { ...orig, w: round1(w), h: orig.type === "text" ? orig.h : round1(hh), cx: round1(orig.cx + ccx * cos - ccy * sin), cy: round1(orig.cy + ccx * sin + ccy * cos) };
            if (a2.type === "text") a2 = withLayout(a2);
          }
          changed = true;
          updateAnnot(a2);
          liveRedraw();
        },
        onUp() { if (changed) commit(which === "rot" ? "Rotate mark" : "Resize mark"); },
      });
    }
    function startCreate(e, pt) {
      const tool = S.tool;
      const o = S.opts[tool] || {};
      const id = newId();
      const k = currentScale();
      if (tool === "ink") {
        const a = { id, type: "ink", pts: [[round1(pt[0]), round1(pt[1])]], color: o.color, width: o.width };
        addAnnot(a);
        liveRedraw();
        beginGesture(e, {
          onMove(ev) {
            const q = toPt(ev);
            const last = a.pts[a.pts.length - 1];
            if (Math.hypot(q[0] - last[0], q[1] - last[1]) < 1.4 / Math.max(0.5, k)) return;
            a.pts = [...a.pts, [round1(q[0]), round1(q[1])]];
            updateAnnot({ ...a });
            const n = annotSvg(a); n._a = null;
            drawAnnotLayerQuick(a);
          },
          onUp() { updateAnnot({ ...a }); commit("Draw"); },
        });
        return;
      }
      if (tool === "line" || tool === "arrow") {
        const a = { id, type: tool, pts: [[round1(pt[0]), round1(pt[1])], [round1(pt[0]), round1(pt[1])]], color: o.color, width: o.width };
        beginGesture(e, {
          onMove(ev) {
            let q = toPt(ev);
            if (ev.shiftKey) { const ang = Math.round(Math.atan2(q[1] - pt[1], q[0] - pt[0]) / (Math.PI / 12)) * (Math.PI / 12); const len = Math.hypot(q[0] - pt[0], q[1] - pt[1]); q = [pt[0] + Math.cos(ang) * len, pt[1] + Math.sin(ang) * len]; }
            const a2 = { ...a, pts: [a.pts[0], [round1(q[0]), round1(q[1])]] };
            if (!selFound(id)) addAnnot(a2); else updateAnnot(a2);
            liveRedraw();
          },
          onUp() {
            const cur = selFound(id);
            if (!cur || Math.hypot(cur.pts[1][0] - cur.pts[0][0], cur.pts[1][1] - cur.pts[0][1]) * k < 6) { if (cur) removeAnnot(id); liveRedraw(); return; }
            S.annSel = id; S.tool = "select";
            commit(tool === "arrow" ? "Add arrow" : "Add line");
          },
        });
        return;
      }
      if (tool === "note") {
        beginGesture(e, {
          onMove() {},
          onUp() {
            const ps = pageSize(pageById(S.cur));
            const a = { id, type: "note", cx: round1(clamp(pt[0] + NOTE_PT / 2, NOTE_PT / 2, ps.w - NOTE_PT / 2)), cy: round1(clamp(pt[1] - NOTE_PT / 2, NOTE_PT / 2, ps.h - NOTE_PT / 2)), w: NOTE_PT, h: NOTE_PT, rot: 0, color: o.color, text: "" };
            addAnnot(a);
            S.annSel = id; S.tool = "select";
            commit("Add note");
            focusNoteText();
          },
        });
        return;
      }
      // box tools and the text tool: drag a rectangle
      beginGesture(e, {
        onMove(ev) {
          const q = toPt(ev);
          let w = Math.abs(q[0] - pt[0]), hh = Math.abs(q[1] - pt[1]);
          if (ev.shiftKey && (tool === "rect" || tool === "ellipse")) { w = hh = Math.max(w, hh); }
          const cx = pt[0] + (q[0] >= pt[0] ? w / 2 : -w / 2), cy = pt[1] + (q[1] >= pt[1] ? hh / 2 : -hh / 2);
          if (tool === "text") { gesture.box = { cx, cy, w, h: hh, dragged: Math.hypot(q[0] - pt[0], q[1] - pt[1]) * k > 6 }; return; }
          const a = { id, type: tool, cx: round1(cx), cy: round1(cy), w: round1(w), h: round1(hh), rot: 0, ...(tool === "highlight" || tool === "underline" || tool === "strike" ? { color: o.color } : tool === "whiteout" || tool === "redact" ? {} : { color: o.color, width: o.width, fill: o.fill || null }) };
          if (!selFound(id)) addAnnot(a); else updateAnnot(a);
          liveRedraw();
        },
        onUp() {
          if (tool === "text") {
            const ps = pageSize(pageById(S.cur));
            const b = gesture ? null : null;
            void b;
            const box = this.box;
            const w = box && box.dragged ? Math.max(40, box.w) : Math.min(220, ps.w * 0.45);
            const x0 = box && box.dragged ? box.cx - box.w / 2 : pt[0];
            const y0 = box && box.dragged ? box.cy - box.h / 2 : pt[1] - o.size * 0.7;
            const a = withLayout({ id, type: "text", cx: round1(x0 + w / 2), cy: round1(y0), w: round1(w), h: o.size * 1.2, rot: 0, text: "", size: o.size, color: o.color, bold: o.bold, italic: o.italic, font: o.font, align: o.align, draft: true });
            a.cy = round1(y0 + a.h / 2);
            addAnnot(a);
            S.annSel = id;
            S.tool = "select";
            refresh();
            startEdit(id);
            return;
          }
          const cur = selFound(id);
          if (!cur || (cur.w < 4 && cur.h < 4)) { if (cur) removeAnnot(id); liveRedraw(); return; }
          const label = { highlight: "Highlight", underline: "Underline", strike: "Strike-out", rect: "Add rectangle", ellipse: "Add ellipse", whiteout: "White-out", redact: "Add redaction" }[tool];
          if (tool === "highlight" || tool === "underline" || tool === "strike" || tool === "redact") S.annSel = null; else { S.annSel = id; S.tool = "select"; }
          commit(label);
        },
      });
    }
    const selFound = (id) => pageById(S.cur)?.annots.find((x) => x.id === id) || null;
    function drawAnnotLayerQuick() { drawAnnotLayer(); }

    /* ------------------------------------------------ text editing */
    function positionEditor() {
      const ta = ui.editTa;
      if (!ta) return;
      const a = selFound(S.editing);
      if (!a) return;
      const k = currentScale();
      const lay = L.textLayout(a);
      const f = textFont(a);
      const st = ta.style;
      st.left = `${(a.cx - a.w / 2) * k}px`;
      st.top = `${(a.cy - lay.h / 2 - lay.size * 0.0865) * k}px`;
      st.width = `${a.w * k}px`;
      st.height = `${(lay.h + lay.size * 0.2) * k}px`;
      st.fontSize = `${a.size * k}px`;
      st.lineHeight = `${lay.lh * k}px`;
      st.color = a.color;
      st.fontFamily = f.family; st.fontWeight = f.weight; st.fontStyle = f.style;
      st.textAlign = a.align || "left";
      st.transformOrigin = `50% ${(lay.h / 2 + lay.size * 0.0865) * k}px`;
      st.transform = a.rot ? `rotate(${a.rot}deg)` : "";
    }
    function startEdit(id) {
      const a = selFound(id);
      if (!a || a.type !== "text") return;
      if (S.editing && S.editing !== id) finishEdit();
      S.editing = id;
      S.annSel = id;
      const ta = h("textarea", { class: "ed-pdf-edit", "aria-label": "Text of this mark", spellcheck: "false", wrap: "soft", value: a.text });
      ui.editTa = ta;
      ui.sheet.append(ta);
      drawAnnotLayer();
      drawHandles();
      positionEditor();
      refreshQbar();
      ta.addEventListener("input", () => {
        const cur = selFound(id);
        if (!cur) return;
        updateAnnot(withLayout({ ...cur, text: ta.value }));
        liveRedraw();
      });
      ta.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Escape" || ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter")) { ev.preventDefault(); finishEdit(); }
      });
      ta.addEventListener("blur", () => setTimeout(() => { if (S.editing === id && ui.editTa === ta && document.activeElement !== ta) finishEdit(); }, 0));
      refreshInspector(true);
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    function finishEdit() {
      const id = S.editing;
      if (!id) return;
      const ta = ui.editTa;
      S.editing = null;
      ui.editTa = null;
      if (ta) ta.remove();
      const a = selFound(id);
      if (!a) { refresh(); return; }
      if (!String(a.text).trim()) {
        removeAnnot(id);
        S.annSel = null;
        if (a.draft) { liveRedraw(); refreshAnnSel(); refreshTop(); return; }
        commit("Delete text");
        return;
      }
      const { draft, ...rest } = a;
      updateAnnot(rest);
      commit(draft ? "Add text" : "Edit text", draft ? undefined : `edit:${id}`);
    }

    /* ------------------------------------------------ images, signature, date */
    function choosePicture(use) {
      const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif", hidden: true });
      input.addEventListener("change", async () => {
        const f = input.files && input.files[0];
        input.remove();
        if (!f) return;
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const kind = sniff(bytes);
          if (!kind || kind === "pdf") { toast("Choose a PNG, JPEG or WebP picture."); return; }
          const asset = await makeAsset(bytes, kind, f.name);
          use(asset);
        } catch (e) { toast(e && e.message ? e.message : "That picture could not be read."); }
      });
      root.append(input);
      input.click();
    }
    const pickImageForPage = () => choosePicture((asset) => placeImageAsset(asset, "Add image"));
    function placeImageAsset(asset, label, maxFrac, ptPerPx) {
      const p = pageById(S.cur);
      if (!p) return;
      const ps = pageSize(p);
      const c = visibleCenter();
      let w = Math.min(asset.w * (ptPerPx || 0.75), ps.w * (maxFrac || 0.4));
      let hh = (w * asset.h) / asset.w;
      if (hh > ps.h * 0.5) { hh = ps.h * 0.5; w = (hh * asset.w) / asset.h; }
      placeAnnot({ id: newId(), type: "image", img: asset.id, cx: round1(c.x), cy: round1(c.y), w: round1(w), h: round1(hh), rot: 0 }, label);
    }
    function placeSignature(sig) {
      const p = pageById(S.cur);
      if (!p) return;
      const ps = pageSize(p);
      const c = visibleCenter();
      const w = Math.min(190, ps.w * 0.4);
      if (sig.kind === "draw") {
        placeAnnot({ id: newId(), type: "sig", strokes: sig.strokes, color: sig.color, lw: sig.lw || 0.012, cx: round1(c.x), cy: round1(c.y), w: round1(w), h: round1(w / sig.ar), rot: 0 }, "Add signature");
      } else {
        (async () => {
          let asset = sig.assetId && S.assets.get(sig.assetId);
          if (!asset) { asset = await makeAsset(sig.bytes, sig.mime, "signature"); sig.assetId = asset.id; }
          placeImageAsset(asset, "Add signature", sig.ppp ? 0.55 : 0.4, sig.ppp);
        })().catch(() => toast("That signature could not be placed."));
      }
    }
    function placeDate() {
      const p = pageById(S.cur);
      if (!p) return;
      const o = S.opts.date;
      const c = visibleCenter();
      const size = 12;
      const text = fmtDate(o.fmt);
      const w = Math.ceil(L.textWidth(text, size, false, false)) + 6;
      placeAnnot(withLayout({ id: newId(), type: "text", cx: round1(c.x), cy: round1(c.y), w, h: size * 1.2, rot: 0, text, size, color: "#111111", bold: false, italic: false, font: "sans", align: "left", dateFmt: o.fmt }), "Add date");
    }

    /* ------------------------------------------------ page strip */
    function syncStrip() {
      if (S.view !== "page") return;
      const alive = new Set(S.pages.map((p) => p.id));
      for (const [id, t] of [...stripThumbs]) if (!alive.has(id)) { t.el.remove(); stripThumbs.delete(id); }
      const ci = pageIndex(S.cur);
      S.pages.forEach((p, i) => {
        let t = stripThumbs.get(p.id);
        if (!t) {
          const pp = buildPaper(true);
          const num = h("span", { class: "ed-pdf-strip-num" });
          const el = h("button", { type: "button", class: "ed-pdf-strip-item", role: "tab", dataset: { id: p.id }, onClick: () => { if (S.cur !== p.id) { pageZoom.finish(); S.cur = p.id; S.annSel = null; S.editing = null; selectOnly([p.id]); refresh({ structure: true }); ui.pv.scrollTop = 0; } } }, h("span", { class: "ed-pdf-strip-box" }, pp.paper), num);
          t = { el, pp, num };
          stripThumbs.set(p.id, t);
        }
        if (ui.strip.children[i] !== t.el) ui.strip.insertBefore(t.el, ui.strip.children[i] || null);
        t.page = p;
        t.near = Math.abs(i - ci) <= 24;
        t.num.textContent = String(i + 1);
        t.el.setAttribute("aria-selected", String(p.id === S.cur));
        t.el.setAttribute("aria-label", `Page ${i + 1}`);
        t.el.classList.toggle("is-cur", p.id === S.cur);
        fillPaper(t.pp, p, 52, 70, [], 3);
      });
      const cur = stripThumbs.get(S.cur);
      if (cur) cur.el.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    }

    /* ================================================================ inspector */
    S.inspLock = false;
    const fld = (label, ...nodes) => h("div", { class: "ed-pdf-fld" }, label ? h("span", { class: "ed-pdf-lbl", text: label }) : null, ...nodes);
    const section = (title, ...nodes) => h("section", { class: "ed-pdf-sec" }, title ? h("h2", { class: "ed-pdf-sec-title", text: title }) : null, ...nodes);
    const actBtn = (icon, label, onClick, o) => h("button", { type: "button", class: `ed-pdf-act${o && o.danger ? " is-danger" : ""}`, disabled: Boolean(o && o.disabled), title: o && o.title ? o.title : label, onClick }, ico(icon, 16), h("span", { text: label }));
    function swatches(colors, value, onPick, o) {
      const wrap = h("div", { class: "ed-pdf-swatches", role: "group" });
      if (o && o.none) wrap.append(h("button", { type: "button", class: `ed-pdf-sw ed-pdf-sw--none${!value ? " is-on" : ""}`, "aria-label": "No fill", "aria-pressed": String(!value), title: "None", onClick: () => onPick(null) }));
      for (const c of colors) wrap.append(h("button", { type: "button", class: `ed-pdf-sw${String(value).toLowerCase() === c ? " is-on" : ""}${c === "#ffffff" ? " is-light" : ""}`, style: { background: c }, "aria-label": `Colour ${c}`, "aria-pressed": String(String(value).toLowerCase() === c), title: c, onClick: () => onPick(c) }));
      const input = h("input", { type: "color", class: "ed-pdf-colorin", "aria-label": "Custom colour", value: /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#000000", onInput: () => onPick(input.value, true), onChange: () => onPick(input.value) });
      wrap.append(h("label", { class: "ed-pdf-sw ed-pdf-sw--custom", title: "Custom colour" }, input));
      return wrap;
    }
    function segField(opts, value, onPick) {
      const wrap = h("div", { class: "ed-pdf-segs", role: "group" });
      for (const [v, label, icon] of opts) wrap.append(h("button", { type: "button", "data-v": v, "aria-pressed": String(v === value), "aria-label": label, title: label, onClick: () => onPick(v) }, icon ? ico(icon, 16) : label));
      return wrap;
    }
    function rangeField(min, max, step, value, unit, onLive, onFinal) {
      const out = h("output", { class: "ed-pdf-out", text: `${value}${unit}` });
      const input = h("input", { type: "range", min, max, step, value, class: "ed-pdf-range", "aria-label": "Value", onInput: () => { out.textContent = `${input.value}${unit}`; onLive(Number(input.value)); }, onChange: () => onFinal(Number(input.value)) });
      return h("div", { class: "ed-pdf-rangebox" }, input, out);
    }
    /** Controls for one kind of mark, reading and writing through `acc` (a mark, or the defaults of a tool). */
    function markControls(type, acc) {
      const out = [];
      const color = (label, key, list) => out.push(fld(label, swatches(list || SWATCHES, acc.get(key), (c, live) => acc.set({ [key]: c }, !live, live ? "color" : undefined))));
      switch (type) {
        case "text":
          out.push(fld("Font", segField([["sans", "Sans"], ["mono", "Mono"]], acc.get("font") || "sans", (v) => acc.set({ font: v }, true))));
          out.push(fld("Size", h("div", { class: "ed-pdf-row" },
            rangeField(6, 96, 1, acc.get("size"), " pt", (v) => acc.set({ size: v }, false, "size"), (v) => acc.set({ size: v }, true, "size")),
            h("div", { class: "ed-pdf-toggles" },
              h("button", { type: "button", "aria-pressed": String(Boolean(acc.get("bold"))), "aria-label": "Bold", title: "Bold", onClick: () => acc.set({ bold: !acc.get("bold") }, true) }, ico("bold", 16)),
              h("button", { type: "button", "aria-pressed": String(Boolean(acc.get("italic"))), "aria-label": "Italic", title: "Italic", onClick: () => acc.set({ italic: !acc.get("italic") }, true) }, ico("italic", 16))))));
          out.push(fld("Align", segField([["left", "Left", "alignL"], ["center", "Centre", "alignC"], ["right", "Right", "alignR"]], acc.get("align") || "left", (v) => acc.set({ align: v }, true))));
          color("Colour", "color");
          break;
        case "ink":
        case "line":
        case "arrow":
          color("Colour", "color");
          out.push(fld("Thickness", rangeField(0.5, 14, 0.5, acc.get("width"), " pt", (v) => acc.set({ width: v }, false, "width"), (v) => acc.set({ width: v }, true, "width"))));
          break;
        case "highlight":
          color("Colour", "color", HL_SWATCHES);
          break;
        case "underline":
        case "strike":
          color("Colour", "color");
          break;
        case "note": {
          if (acc.get("text") !== undefined) {
            const ta = h("textarea", { class: "ed-pdf-input ed-pdf-notein", rows: "5", maxlength: "5000", "aria-label": "Note text", placeholder: "Write your comment. Readers see it when they open the note." });
            ta.value = acc.get("text") || "";
            ta.addEventListener("input", () => acc.set({ text: ta.value }, true, "note-text"));
            out.push(fld("Note", ta));
          }
          color("Colour", "color", NOTE_SWATCHES);
          break;
        }
        case "rect":
        case "ellipse":
          color("Outline", "color");
          out.push(fld("Thickness", rangeField(0, 14, 0.5, acc.get("width"), " pt", (v) => acc.set({ width: v }, false, "width"), (v) => acc.set({ width: v }, true, "width"))));
          out.push(fld("Fill", swatches(SWATCHES, acc.get("fill"), (c, live) => acc.set({ fill: c }, !live, live ? "fill" : undefined), { none: true })));
          break;
        case "sig":
          out.push(fld("Ink", swatches(["#111111", "#1d4ed8", "#dc2626"], acc.get("color"), (c) => acc.set({ color: c }, true))));
          break;
        default: break;
      }
      return out;
    }
    const REDACT_COPY = `On export, everything under the box is removed for good. The page becomes a ${REDACT_DPI} dpi picture, so its text can no longer be selected or searched.`;
    const MARK_NAMES = { text: "Text", note: "Note", underline: "Underline", strike: "Strike-out", ink: "Drawing", highlight: "Highlight", rect: "Rectangle", ellipse: "Ellipse", line: "Line", arrow: "Arrow", whiteout: "White-out", redact: "Redaction", image: "Image", sig: "Signature", tedit: "Text edit" };

    function inspOrganize() {
      const ids = selectedIds();
      const n = ids.length;
      const out = [];
      if (n) {
        const idx = ids.map(pageIndex);
        out.push(section(n === 1 ? `Page ${idx[0] + 1}` : `${n} pages selected`,
          h("div", { class: "ed-pdf-actgrid" },
            actBtn("rotL", "Rotate left", () => rotatePages(ids, -90)),
            actBtn("rotR", "Rotate right", () => rotatePages(ids, 90)),
            actBtn("copy", "Duplicate", () => duplicatePages(ids)),
            actBtn("trash", "Delete", () => deletePages(ids), { danger: true }),
            actBtn("crop", "Crop and resize…", () => openCrop(ids)),
            actBtn("extract", "Extract to new PDF", () => extractSelection()),
            actBtn("plus", "Blank page after", () => insertBlank(insertAfterSelection())),
            actBtn("filePlus", "Pages from file…", () => pickFiles(insertAfterSelection())),
            n === 1 ? actBtn("pencil", "Edit page", () => openPage(ids[0])) : actBtn("close", "Clear selection", () => { S.sel = new Set(); refreshSelection(); }))));
      } else {
        out.push(section("Pages", h("p", { class: "ed-pdf-hint", text: TOUCH ? "Tap a page to select it, or its circle to select several. Drag the grip to reorder. Double-tap to write on it." : "Click a page to select it; Shift or ⌘/Ctrl selects several. Drag to reorder. Double-click to write on it." }),
          h("div", { class: "ed-pdf-actgrid" },
            actBtn("filePlus", "Add file…", () => pickFiles(S.pages.length)),
            actBtn("plus", "Blank page at end", () => insertBlank(S.pages.length)),
            actBtn("split", "Split into files…", () => openSplit()))));
      }
      const files = [...S.sources.values()].filter((x) => S.pages.some((p) => p.src === x.id));
      if (files.length) {
        out.push(section("Files", h("ul", { class: "ed-pdf-files" }, files.map((x) => {
          const used = S.pages.filter((p) => p.src === x.id).length;
          return h("li", {}, h("span", { class: `ed-pdf-dot ed-pdf-src-${x.color}`, "aria-hidden": "true" }), h("span", { class: "ed-pdf-fname", title: x.name, text: x.name }), h("span", { class: "ed-pdf-fmeta", text: `${used}${used !== x.n ? `/${x.n}` : ""} p · ${fmtBytes(x.size)}` }),
            x.form ? h("button", { type: "button", class: "ed-pdf-linkbtn ed-pdf-formlink", onClick: () => { const fp = firstFieldPage(x); if (fp) openPage(fp.id); } }, `Form: ${filledCount(x)} of ${plural(x.form.fields.length, "field")} filled · Fill in`) : null);
        }))));
      }
      return out;
    }
    function inspPage() {
      const p = pageById(S.cur);
      if (!p) return [];
      const a = selAnnot();
      const out = [];
      if (a) {
        const acc = {
          get: (k) => a[k],
          set: (patch, final, merge) => {
            if (final) patchAnnot(patch, `Change ${MARK_NAMES[a.type].toLowerCase()}`, merge, a.type === "rect" || a.type === "ellipse" || a.type === "text");
            else { let a2 = { ...selAnnot(), ...patch }; if (a2.type === "text") a2 = withLayout(a2); updateAnnot(a2); liveRedraw(); }
          },
        };
        const ctl = markControls(a.type, acc);
        out.push(section(a.dateFmt ? "Date" : MARK_NAMES[a.type], ...ctl,
          a.dateFmt ? fld("Format", segField(DATE_FORMATS.map(([v]) => [v, fmtDate(v)]), a.dateFmt, (v) => patchAnnot({ text: fmtDate(v), dateFmt: v }, "Change date", undefined, true))) : null,
          a.type === "whiteout" ? h("p", { class: "ed-pdf-hint", text: "Only covers the text, which can still be selected and copied. Use Redact to remove it for good." }) : null,
          a.type === "redact" ? h("p", { class: "ed-pdf-hint ed-pdf-hint--strong", text: REDACT_COPY }) : null,
          h("div", { class: "ed-pdf-actgrid" },
            a.type === "text" ? actBtn("pencil", "Edit text", () => startEdit(a.id)) : null,
            actBtn("copy", "Duplicate", () => duplicateAnnot(), { title: "Duplicate (⌘D)" }),
            actBtn("front", "Bring to front", () => bringToFront()),
            actBtn("trash", "Delete", () => deleteAnnot(), { danger: true, title: "Delete (Del)" }))));
        return out;
      }
      if (S.tool === "edittext") {
        const eds = p.annots.filter((a) => a.type === "tedit");
        out.push(section("Edit text",
          h("p", { class: "ed-pdf-hint", text: `${TOUCH ? "Tap" : "Click"} a line of the page’s own text to change it. Letters missing from its font use the closest standard font, for that word only. ${TOUCH ? "Tap" : "Click"} a picture to replace or remove it.` }),
          TX.note ? h("p", { class: "ed-pdf-hint ed-pdf-hint--strong", text: TX.note }) : null,
          eds.length ? h("ul", { class: "ed-pdf-tedit-list", "aria-label": "Changed on this page" }, ...eds.map((a) => h("li", {},
            h("span", { class: "ed-pdf-tedit-was", text: a.pic ? "Picture" : a.orig }), h("span", { class: "ed-pdf-tedit-now", text: a.pic ? (a.img ? `Replaced${S.assets.get(a.img)?.name ? ` with ${S.assets.get(a.img).name}` : ""}` : "(removed)") : a.text || "(removed)" }),
            a.lost ? h("span", { class: "ed-pdf-tedit-warn", text: `${plural(a.lost, "character")} will show as ?` }) : null,
            h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--ghost ed-pdf-btn--sm", onClick: () => { closeLineEditor(); removeAnnot(a.id); commit(a.pic ? "Restore picture" : "Restore text"); } }, "Restore")))) : null));
      }
      if (S.tool === "redact") out.push(section("Redact settings", h("p", { class: "ed-pdf-hint", text: "Drag over the text, picture or mark you want to remove. You can draw several boxes." }), h("p", { class: "ed-pdf-hint ed-pdf-hint--strong", text: REDACT_COPY })));
      if (S.tool !== "select" && S.opts[S.tool]) {
        const t = S.tool;
        const acc = { get: (k) => S.opts[t][k], set: (patch, final) => { Object.assign(S.opts[t], patch); saveOpts(); if (final) refreshInspector(true); } };
        out.push(section(`${MARK_NAMES[t]} settings`, ...markControls(t, acc), h("p", { class: "ed-pdf-hint", text: t === "text" ? (TOUCH ? "Tap the page to type, or drag to set the width." : "Click the page to type, or drag to set the width.") : t === "highlight" ? "Drag over what you want to highlight." : "Drag on the page to draw." })));
      }
      const ps = pageSize(p), fr = frameOf(p);
      const idx = pageIndex(p.id);
      const src = srcOf(p);
      const form = formOf(p);
      if (form) {
        const here = form.fields.filter((f) => f.widgets.some((w) => w.page === p.idx)).length;
        out.push(section("Form",
          h("p", { class: "ed-pdf-hint", text: `${plural(here, "field")} on this page · ${filledCount(src)} of ${form.fields.length} filled in the whole form.${S.tool !== "select" ? " Switch to Select to fill them in." : ""}` }),
          h("div", { class: "ed-pdf-actgrid" },
            actBtn("next", "Next empty field", () => focusNextEmpty()),
            actBtn("eraser", "Clear all fields", () => clearForm(src), { danger: true }))));
      }
      out.push(section(`Page ${idx + 1} of ${S.pages.length}`,
        h("p", { class: "ed-pdf-hint", text: `${Math.round(fr.W)} × ${Math.round(fr.H)} pt${hasBox(p) ? ` (${p.box.crop ? "cropped" : "resized"} from ${Math.round(ps.w)} × ${Math.round(ps.h)})` : ""}${p.rot ? ` · turned ${p.rot}°` : ""}${src ? ` · ${src.name}` : p.blank ? " · blank page" : ""}` }),
        pageHasRedact(p) ? h("p", { class: "ed-pdf-hint ed-pdf-hint--strong", text: `${plural(p.annots.filter(isRedact).length, "redaction")} on this page. On export the covered content is removed for good.` }) : null,
        h("div", { class: "ed-pdf-actgrid" },
          actBtn("rotL", "Rotate left", () => rotatePages([p.id], -90)),
          actBtn("rotR", "Rotate right", () => rotatePages([p.id], 90)),
          actBtn("crop", "Crop and resize…", () => openCrop([p.id])),
          actBtn("copy", "Duplicate page", () => duplicatePages([p.id])),
          actBtn("trash", "Delete page", () => deletePages([p.id]), { danger: true }),
          actBtn("plus", "Blank page after", () => insertBlank(idx + 1)),
          actBtn("grid", "All pages", () => setView("organize")))));
      if (S.tool === "select") out.push(section("", h("p", { class: "ed-pdf-hint", text: TOUCH ? "Pick a tool in the bar below to add text, shapes, highlights, an image or a signature. Tap a mark to move, resize or restyle it." : "Pick a tool on the left to add text, shapes, highlights, an image or a signature. Click a mark to move, resize or restyle it." })));
      return out;
    }
    function refreshInspector(force) {
      if (S.inspLock && !force) return;
      ui.inspector.textContent = "";
      ui.inspector.classList.toggle("is-open", S.sheet);
      ui.sheetHandle.hidden = !S.sheet;
      if (!S.pages.length) { ui.inspector.append(section("", h("p", { class: "ed-pdf-hint", text: "Open a PDF to start." }))); return; }
      ui.inspector.append(...(S.view === "organize" ? inspOrganize() : inspPage()));
    }

    /* ================================================================ refresh everything */
    function refresh() {
      refreshTop();
      refreshTools();
      if (S.pages.length) {
        if (S.view === "organize") syncGrid(); else { refreshPageView(); syncStrip(); }
      } else {
        for (const id of [...thumbs.keys()]) removeThumb(id);
        for (const [, t] of stripThumbs) t.el.remove();
        stripThumbs.clear();
      }
      refreshInspector();
      scheduleWant();
      if (F.open) { if (F.seen !== S.pages) F.stale = true; markHits(); }
    }
    afterChange = () => {
      cleanSelection();
      flipNext = S.view === "organize";
      ui.frame.touch();
      refresh();
    };

    /* ================================================================ dialogs */
    let dlgSeq = 0;
    function dialog(o) {
      const tid = `ed-pdf-dt-${++dlgSeq}`;
      const dlg = h("dialog", { class: `ed-pdf-dlg ${o.cls || ""}`, "aria-labelledby": tid });
      const closeBtn = h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--icon", "aria-label": "Close", title: "Close", onClick: () => dlg.close() }, ico("close"));
      const body = h("div", { class: "ed-pdf-dlg-body" }, o.body);
      const foot = h("div", { class: "ed-pdf-dlg-foot" });
      const ctl = { el: dlg, body, foot, close: () => dlg.close(), btns: {} };
      for (const a of o.actions || []) {
        const b = h("button", { type: "button", class: `ed-pdf-btn ${a.kind === "primary" ? "ed-pdf-btn--primary" : "ed-pdf-btn--ghost"}`, disabled: Boolean(a.disabled), onClick: () => a.onClick(ctl) }, a.label);
        ctl.btns[a.id || a.label] = b;
        foot.append(b);
      }
      dlg.append(h("div", { class: "ed-pdf-dlg-head" }, h("h2", { id: tid, text: o.title }), o.dismissable === false ? null : closeBtn), body, foot);
      dlg.addEventListener("close", () => { dlg.remove(); if (o.onClose) o.onClose(); });
      dlg.addEventListener("click", (e) => { if (e.target === dlg && o.dismissable !== false) dlg.close(); });
      if (o.dismissable === false) dlg.addEventListener("cancel", (e) => e.preventDefault());
      root.append(dlg);
      dlg.showModal();
      const first = dlg.querySelector("input:not([type=file]):not([type=range]), textarea, select");
      if (first && o.focusFirst !== false) first.focus();
      return ctl;
    }
    const dialogOpen = () => Boolean(root.querySelector("dialog[open]"));
    async function newDocument() {
      if (!S.pages.length || !(await ui.frame.leave())) return;
      await ui.frame.closeDoc();
      clearDocument();
    }
    function clearDocument() {
      S.pages = []; S.sel = new Set(); S.cur = null; S.view = "organize"; S.annSel = null; S.editing = null; S.name = "document"; S.forms = {};
      for (const src of S.sources.values()) for (const k of [...R.pages.keys()]) if (k.startsWith(`${src.id}:`)) R.pages.delete(k);
      for (const [k, url] of R.cache) { URL.revokeObjectURL(url); R.cache.delete(k); }
      R.failed.clear();
      for (const a of S.assets.values()) if (a.url) URL.revokeObjectURL(a.url);
      S.sources.clear(); S.assets.clear();
      annNodes.clear(); shownPage = null;
      if (ui.paper) { ui.paper.paper.remove(); ui.ann.remove(); ui.paper = null; ui.ann = null; }
      if (ui.form) { ui.form.remove(); ui.form = null; formKey = ""; }
      hist.list = []; hist.i = -1;
      refresh();
    }
    function openShortcuts() {
      if (TOUCH) {
        const g = [["Tap a page", "Select it"], ["Tap the circle on a page", "Add it to or remove it from the selection"], ["Drag a page's grip", "Reorder pages"], ["Double-tap a page", "Open it to write on it"], ["Pinch", "Zoom the page"], ["Drag a mark", "Move it. Drag its handles to resize"], ["Double-tap text you added", "Edit it"], ["Edit text", "Tap a line of the PDF’s own text to change it"]];
        dialog({
          title: "Touch gestures", cls: "ed-pdf-dlg--wide",
          body: h("div", { class: "ed-pdf-keys" }, h("section", {}, h("dl", {}, g.map(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })])))),
          actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }],
        });
        return;
      }
      const rows = [
        ["Pages", [["Select all", "⌘A"], ["Range / add to selection", "⇧ click · ⌘ click"], ["Move selected pages", "Drag · ⌥ + arrows"], ["Rotate right / left", "R · ⇧R"], ["Delete", "Del"], ["Duplicate", "⌘D"], ["Open the page", "Double-click · Enter"]]],
        ["Writing on a page", [["Edit the PDF’s own text", "E"], ["Select · Text · Draw · Highlight", "V · T · P · H"], ["Rectangle · Ellipse · Line · Arrow", "U · O · L · A"], ["Redact · White-out", "X · W"], ["Image · Signature · Date", "I · S · D"], ["Nudge a mark", "Arrows · ⇧ arrows"], ["Delete a mark", "Del"], ["Previous / next page", "PgUp · PgDn"], ["Zoom", "⌘ + · ⌘ − · ⌘ 0 (fit) · ⌘ scroll · pinch"], ["Back to all pages", "Esc"]]],
        ["Everywhere", [["Undo · Redo", "⌘Z · ⇧⌘Z · Ctrl+Y"], ["Add files", "⌘O"], ["Export", "⌘E"], ["This list", "?"]]],
      ];
      dialog({
        title: "Keyboard shortcuts", cls: "ed-pdf-dlg--wide",
        body: h("div", { class: "ed-pdf-keys" }, rows.map(([title, items]) => h("section", {}, h("h3", { text: title }), h("dl", {}, items.map(([k, v]) => [h("dt", { text: k }), h("dd", {}, v.split(" · ").map((x) => h("kbd", { text: x })))]))))),
        actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }],
      });
    }

    /* ---- crop and page size */
    function openCrop(ids) {
      const set = new Set(ids);
      const list = S.pages.filter((p) => set.has(p.id));
      if (!list.length) return;
      const page = list.find((p) => p.id === S.cur) || list[0];
      const ps = pageSize(page);
      const UNITS = { mm: [72 / 25.4, 1], in: [72, 2], pt: [1, 0] };
      let unit = UNITS[S.opts.cropUnit] ? S.opts.cropUnit : "mm";
      let crop = ((page.box && page.box.crop) || [0, 0, 0, 0]).slice();
      const s0 = page.box && page.box.size;
      let paper = s0 ? s0.name : "", orient = (s0 && s0.orient) || "auto", range = "sel";
      const pp = buildPaper(true);
      const NAMES = ["Left", "Top", "Right", "Bottom"];
      const boxEl = h("div", { class: "ed-pdf-cropbox" }, ["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((d) => h("span", { class: `ed-pdf-croph is-${d}`, dataset: { d } })));
      const prev = h("div", { class: "ed-pdf-cropprev" }, pp.paper, boxEl);
      const show = (pt) => { const [f, dp] = UNITS[unit]; return String(Number((pt / f).toFixed(dp))); };
      const ins = NAMES.map((n, i) => h("input", {
        type: "number", class: "ed-pdf-input", min: 0, step: "any", inputmode: "decimal", "aria-label": `Cut from the ${n.toLowerCase()}`,
        onInput: () => { crop[i] = Math.max(0, Number(ins[i].value) || 0) * UNITS[unit][0]; draw(i); },
        onChange: () => { limit(i); draw(); },
      }));
      const sizeSel = h("select", { class: "ed-pdf-input", "aria-label": "Page size", onChange: () => { paper = sizeSel.value; draw(); } },
        h("option", { value: "", text: "Keep the page’s size" }), Object.entries(PAPERS).map(([k, [n, w, hh]]) => h("option", { value: k, text: `${n} (${Math.round(w / 72 * 25.4)} × ${Math.round(hh / 72 * 25.4)} mm)` })));
      sizeSel.value = PAPERS[paper] ? paper : "";
      paper = sizeSel.value;
      const orSeg = segField([["auto", "Auto"], ["portrait", "Portrait"], ["landscape", "Landscape"]], orient, (v) => { orient = v; draw(); });
      const unitSeg = segField([["mm", "mm"], ["in", "in"], ["pt", "pt"]], unit, (v) => { unit = v; S.opts.cropUnit = v; saveOpts(); draw(); });
      const rangeSeg = S.pages.length > 1 ? segField([["sel", list.length > 1 ? `${list.length} selected pages` : `Page ${pageIndex(page.id) + 1} only`], ["all", `All ${S.pages.length} pages`]], range, (v) => { range = v; draw(); }) : null;
      const result = h("p", { class: "ed-pdf-hint", role: "status" });
      /** Keep a quarter inch of the page: the side being changed gives way. */
      function limit(i) {
        const len = i % 2 ? ps.h : ps.w, other = crop[(i + 2) % 4];
        crop[i] = clamp(crop[i], 0, Math.max(0, len - Math.min(MIN_CROP, len) - other));
      }
      const boxNow = () => {
        const c = fitCrop(crop, ps), P = PAPERS[paper];
        return c || P ? { crop: c, size: P ? { name: paper, w: P[1], h: P[2], orient } : null } : null;
      };
      let k = 1;
      function paint(want) { k = fillPaper(pp, { ...page, box: null }, (prev.clientWidth || 280) - 28, (prev.clientHeight || 300) - 28, want || [], 12, true); }
      function draw(typing) {
        const c = fitCrop(crop, ps) || [0, 0, 0, 0];
        const x0 = pp.paper.offsetLeft, y0 = pp.paper.offsetTop, st = boxEl.style;
        st.left = `${x0 + c[0] * k}px`; st.top = `${y0 + c[1] * k}px`;
        st.width = `${(ps.w - c[0] - c[2]) * k}px`; st.height = `${(ps.h - c[1] - c[3]) * k}px`;
        ins.forEach((n, i) => { if (i !== typing) n.value = show(crop[i]); });
        for (const [seg, v] of [[orSeg, orient], [unitSeg, unit], [rangeSeg, range]]) if (seg) for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.v === v));
        for (const b of orSeg.children) b.disabled = !paper;
        const fr = frameOf({ ...page, box: boxNow() });
        result.textContent = `Page ${pageIndex(page.id) + 1} becomes ${show(fr.W)} × ${show(fr.H)} ${unit}${fr.sized && Math.abs(fr.k - 1) > 0.005 ? `, its content at ${Math.round(fr.k * 100)}%` : ""}.`;
      }
      boxEl.addEventListener("pointerdown", (e) => {
        if (e.button) return;
        e.preventDefault();
        const d = e.target.dataset.d || "move", c0 = crop.slice(), x = e.clientX, y = e.clientY;
        boxEl.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const dx = (ev.clientX - x) / k, dy = (ev.clientY - y) / k;
          crop = c0.slice();
          if (d === "move") {
            const mx = clamp(dx, -c0[0], c0[2]), my = clamp(dy, -c0[1], c0[3]);
            crop = [c0[0] + mx, c0[1] + my, c0[2] - mx, c0[3] - my];
          } else {
            if (d.includes("w")) { crop[0] = c0[0] + dx; limit(0); }
            if (d.includes("e")) { crop[2] = c0[2] - dx; limit(2); }
            if (d.includes("n")) { crop[1] = c0[1] + dy; limit(1); }
            if (d.includes("s")) { crop[3] = c0[3] - dy; limit(3); }
          }
          draw();
        };
        const end = () => { boxEl.removeEventListener("pointermove", move); boxEl.removeEventListener("pointerup", end); boxEl.removeEventListener("pointercancel", end); };
        boxEl.addEventListener("pointermove", move); boxEl.addEventListener("pointerup", end); boxEl.addEventListener("pointercancel", end);
      });
      const refit = () => { paint([]); draw(); };
      dialog({
        title: "Crop and resize", cls: "ed-pdf-dlg--wide ed-pdf-dlg--crop", focusFirst: false,
        body: h("div", { class: "ed-pdf-cropgrid" }, prev, h("div", { class: "ed-pdf-cropside" },
          fld("Cut from each side", h("div", { class: "ed-pdf-cropins" }, NAMES.map((n, i) => h("label", {}, h("span", { text: n }), ins[i]))), unitSeg),
          fld("Page size", sizeSel, orSeg),
          rangeSeg ? fld("Apply to", rangeSeg) : null,
          result,
          h("p", { class: "ed-pdf-hint", text: "Cropping hides the edges; they stay in the file. Use Redact to remove them for good." }))),
        onClose: () => { cropPreview = null; window.removeEventListener("resize", refit); },
        actions: [
          { label: "Reset", onClick: () => { crop = [0, 0, 0, 0]; paper = sizeSel.value = ""; orient = "auto"; draw(); } },
          { label: "Cancel", onClick: (c) => c.close() },
          {
            label: "Apply", kind: "primary", onClick: (c) => {
              const on = range === "all" ? new Set(S.pages.map((p) => p.id)) : set;
              const P = PAPERS[paper];
              let n = 0;
              const pages = S.pages.map((p) => {
                if (!on.has(p.id)) return p;
                const cr = fitCrop(crop, pageSize(p));
                const box = cr || P ? { crop: cr, size: P ? { name: paper, w: P[1], h: P[2], orient } : null } : null;
                if (JSON.stringify(box) === JSON.stringify(p.box || null)) return p;
                n++;
                const q = { ...p };
                if (box) q.box = box; else delete q.box;
                return q;
              });
              c.close();
              if (!n) return;
              S.pages = pages;
              commit(n === 1 ? "Crop page" : `Crop ${n} pages`);
            },
          },
        ],
      });
      cropPreview = paint;
      window.addEventListener("resize", refit);
      refit();
      scheduleWant();
    }

    /* ---- password */
    function askPassword(name, bytes) {
      return new Promise((resolve) => {
        let done = false;
        const err = h("p", { class: "ed-pdf-err", role: "alert", hidden: true });
        const input = h("input", { type: "password", class: "ed-pdf-input", autocomplete: "off", "aria-label": "Password", placeholder: "Password" });
        const finish = (v) => { if (!done) { done = true; resolve(v); } };
        const dlg = dialog({
          title: "This PDF is password-protected", cls: "ed-pdf-dlg--sm",
          body: h("div", {}, h("p", { class: "ed-pdf-dlg-text", text: `${name} needs a password.` }), input, err, EP.meter({})),
          onClose: () => finish(null),
          actions: [
            { label: "Skip file", onClick: (c) => c.close() },
            {
              label: "Unlock", kind: "primary", id: "go", onClick: async (c) => {
                const pw = input.value;
                if (!pw) { err.hidden = false; err.textContent = "Type the password first."; return; }
                c.btns.go.disabled = true; c.btns.go.textContent = "Unlocking…"; err.hidden = true;
                try {
                  const run = engine.run(["pdf.unlock"], { password: pw, pipeline: { steps: [{ tool: "pdf.unlock" }] } }, bytes, name);
                  const res = await run.promise;
                  finish(new Uint8Array(engineOutputs(res)[0].data));
                  c.close();
                } catch (e) {
                  const info = engineErr(e);
                  err.hidden = false;
                  err.textContent = /password|encrypt/i.test(info.message + info.code) ? "That password did not work." : `${info.message}`;
                  c.btns.go.disabled = false; c.btns.go.textContent = "Unlock";
                  input.select();
                }
              },
            },
          ],
        });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); dlg.btns.go.click(); } });
      });
    }

    /* ---- signature */
    function sigPreview(g) {
      if (g.kind === "img") return h("img", { src: g.url || "", alt: "Saved signature" });
      const sv = s("svg", { viewBox: `0 0 ${g.ar * 100} 100`, preserveAspectRatio: "xMidYMid meet" });
      const grp = s("g", { fill: "none", stroke: g.color, "stroke-width": (g.lw || 0.012) * g.ar * 100, "stroke-linecap": "round", "stroke-linejoin": "round" });
      for (const st of g.strokes) grp.append(s("path", { d: pathD(L.smooth(st.map(([u, v]) => [u * g.ar * 100, v * 100]))) }));
      sv.append(grp);
      return sv;
    }
    /** A typed signature as a transparent PNG drawn from the bundled font at about 4x the size it prints, so it matches the preview. */
    async function renderTypedSignature(text, f, color) {
      if (!(await loadSigFont(f))) throw new Error("The handwriting font could not be loaded, so the signature was not made. Check your connection and try again.");
      const spec = (px) => `${px}px "${f.family}"`;
      await document.fonts.load(spec(f.px), text);
      const cv = document.createElement("canvas");
      const c2 = cv.getContext("2d");
      let px = f.px;
      c2.font = spec(px);
      let m = c2.measureText(text);
      const inkW = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
      if (inkW > 3600) { px = Math.max(24, Math.floor((px * 3600) / inkW)); c2.font = spec(px); m = c2.measureText(text); }
      const pad = Math.ceil(px * 0.1);
      const asc = Math.ceil(m.actualBoundingBoxAscent), desc = Math.ceil(m.actualBoundingBoxDescent);
      cv.width = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight) + pad * 2;
      cv.height = asc + desc + pad * 2;
      c2.font = spec(px); c2.fillStyle = color; c2.textBaseline = "alphabetic";
      c2.fillText(text, pad + m.actualBoundingBoxLeft, pad + asc);
      const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
      // 0.2 pt per pixel: a 230 px font prints at about 46 pt, so the same name is the same size whatever the font file measures
      return { id: uid("g"), kind: "img", bytes: new Uint8Array(await blob.arrayBuffer()), mime: "image/png", ar: round2(cv.width / cv.height), ppp: (f.px / px) * 0.2, typed: { text, font: f.id } };
    }
    function openSignature() {
      let tab = "draw";
      let color = "#111111";
      let strokes = [];
      let typed = "";
      let fontIdx = 0;
      let fontsOk = null; // null while the bundled fonts load, then true or false
      let chips = [];
      const badChars = () => [...new Set([...typed.trim()].filter((ch) => !sigFontHas(SIG_FONTS[fontIdx], ch)))];
      let upload = null;
      let whiteOff = true;
      const panel = h("div", { class: "ed-pdf-sig-panel" });
      const savedBox = h("div", { class: "ed-pdf-sig-saved" });
      const saveChk = h("input", { type: "checkbox", checked: true, id: "ed-pdf-sig-save" });
      let canvas = null, cx = null;
      const usable = () => (tab === "draw" ? strokes.length > 0 : tab === "type" ? typed.trim().length > 0 && fontsOk === true && !badChars().length : Boolean(upload));
      const dlg = dialog({
        title: "Add a signature", cls: "ed-pdf-dlg--wide",
        body: h("div", {},
          h("div", { class: "ed-pdf-segs ed-pdf-sig-tabs", role: "tablist" },
            ...[["draw", "Draw"], ["type", "Type"], ["upload", "Upload"]].map(([v, l]) => h("button", { type: "button", role: "tab", "aria-pressed": String(tab === v), dataset: { tab: v }, onClick: () => { tab = v; buildPanel(); syncTabs(); } }, l))),
          panel, savedBox),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Place on page", kind: "primary", id: "use", disabled: true, onClick: () => useIt() }],
        focusFirst: false,
      });
      dlg.foot.prepend(h("label", { class: "ed-pdf-check ed-pdf-sig-savechk" }, saveChk, h("span", { text: "Remember on this device" })));
      const syncTabs = () => { for (const b of dlg.el.querySelectorAll("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === tab)); dlg.btns.use.disabled = !usable(); };
      const inkSwatches = () => h("div", { class: "ed-pdf-sig-ink" }, h("span", { class: "ed-pdf-lbl", text: "Ink" }), swatches(["#111111", "#1d4ed8", "#dc2626"], color, (c) => { color = c; buildPanel(); }));
      function drawCanvas() {
        if (!canvas) return;
        const r = canvas.getBoundingClientRect();
        cx.clearRect(0, 0, r.width, r.height);
        cx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--ed-guide") || "#888";
        cx.globalAlpha = 0.5; cx.lineWidth = 1; cx.setLineDash([4, 4]);
        cx.beginPath(); cx.moveTo(16, r.height * 0.72); cx.lineTo(r.width - 16, r.height * 0.72); cx.stroke();
        cx.globalAlpha = 1; cx.setLineDash([]);
        cx.strokeStyle = color; cx.lineWidth = 2.6; cx.lineCap = "round"; cx.lineJoin = "round";
        for (const st of strokes) {
          cx.beginPath();
          for (const sg of L.smooth(st)) { if (sg[0] === "M") cx.moveTo(sg[1], sg[2]); else if (sg[0] === "L") cx.lineTo(sg[1], sg[2]); else cx.bezierCurveTo(sg[1], sg[2], sg[3], sg[4], sg[5], sg[6]); }
          cx.stroke();
        }
      }
      function buildPanel() {
        panel.textContent = "";
        canvas = null;
        if (tab === "draw") {
          canvas = h("canvas", { class: "ed-pdf-sig-canvas", "aria-label": "Draw your signature here with the mouse, a pen or your finger", role: "img" });
          panel.append(canvas, h("div", { class: "ed-pdf-sig-bar" }, inkSwatches(), h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--ghost ed-pdf-btn--sm", onClick: () => { strokes = []; drawCanvas(); syncTabs(); } }, "Clear")), h("p", { class: "ed-pdf-hint", text: "Sign above the line." }));
          const cvs = canvas;
          requestAnimationFrame(() => {
            if (canvas !== cvs || !cvs.isConnected) return;
            const r = canvas.getBoundingClientRect();
            canvas.width = Math.round(r.width * DPR); canvas.height = Math.round(r.height * DPR);
            cx = canvas.getContext("2d");
            cx.scale(DPR, DPR);
            drawCanvas();
          });
          let cur = null;
          canvas.style.touchAction = "none";
          canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); const r = canvas.getBoundingClientRect(); cur = [[e.clientX - r.left, e.clientY - r.top]]; strokes.push(cur); drawCanvas(); syncTabs(); });
          canvas.addEventListener("pointermove", (e) => { if (!cur) return; const r = canvas.getBoundingClientRect(); const q = [e.clientX - r.left, e.clientY - r.top]; const l = cur[cur.length - 1]; if (Math.hypot(q[0] - l[0], q[1] - l[1]) > 1.5) { cur.push(q); drawCanvas(); } });
          const end = () => { cur = null; };
          canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
        } else if (tab === "type") {
          const warn = h("p", { class: "ed-pdf-warn", role: "alert", hidden: true });
          const note = h("p", { class: "ed-pdf-hint" });
          const paint = () => {
            const word = typed.trim() || "Signature";
            chips.forEach((c, i) => { const t = c.querySelector(".ed-pdf-sig-fonttxt"); t.textContent = word; t.style.color = color; c.setAttribute("aria-pressed", String(i === fontIdx)); });
            const bad = badChars();
            warn.hidden = !bad.length;
            if (bad.length) warn.textContent = `${bad.join(" ")} ${bad.length === 1 ? "is" : "are"} not in the ${SIG_FONTS[fontIdx].name.toLowerCase()} handwriting font, so ${bad.length === 1 ? "it" : "they"} would look different. Try the other style, or use Draw or Upload.`;
            note.textContent = fontsOk === null ? "Loading the handwriting fonts…" : fontsOk ? "" : "The handwriting fonts could not be loaded. Check your connection and reopen this, or use Draw or Upload.";
            syncTabs();
          };
          const input = h("input", { type: "text", class: "ed-pdf-input", "aria-label": "Your name", placeholder: "Type your name", value: typed, maxlength: "40", autocomplete: "off", onInput: () => { typed = input.value; paint(); } });
          chips = SIG_FONTS.map((f, i) => h("button", { type: "button", class: "ed-pdf-sig-font", "aria-pressed": String(i === fontIdx), title: `${f.name} handwriting`, dataset: { font: f.id }, onClick: () => { fontIdx = i; paint(); } },
            h("span", { class: "ed-pdf-sig-fonttxt", style: { fontFamily: `"${f.family}", cursive` } }), h("span", { class: "ed-pdf-sig-fontname", text: f.name })));
          panel.append(input, h("div", { class: "ed-pdf-sig-fonts" }, chips), inkSwatches(), warn, note);
          paint();
          if (fontsOk === null) Promise.all(SIG_FONTS.map(loadSigFont)).then((r) => { fontsOk = r.every(Boolean); if (tab === "type" && panel.isConnected) paint(); else syncTabs(); });
        } else {
          const prev = h("div", { class: "ed-pdf-sig-up" });
          const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "Choose a picture of your signature", onChange: async () => {
            const f = input.files && input.files[0];
            if (!f) return;
            try {
              const bytes = new Uint8Array(await f.arrayBuffer());
              const kind = sniff(bytes);
              if (!kind || kind === "pdf") { toast("Choose a PNG, JPEG or WebP picture."); return; }
              upload = { bytes, mime: kind };
              showUpload(prev);
            } catch (e) { toast(e && e.message ? e.message : "That picture could not be read."); }
          } });
          const white = h("label", { class: "ed-pdf-check" }, h("input", { type: "checkbox", checked: !whiteOff, onChange: (e) => { whiteOff = !e.target.checked; } }), h("span", { text: "Make the white background transparent" }));
          panel.append(h("p", { class: "ed-pdf-hint", text: "Sign on white paper, take a photo or scan, and choose it here." }), input, white, prev);
          if (upload) showUpload(prev);
        }
        syncTabs();
      }
      function showUpload(prev) { prev.textContent = ""; prev.append(h("img", { src: URL.createObjectURL(new Blob([upload.bytes], { type: upload.mime })), alt: "Chosen signature picture" })); syncTabs(); }
      function renderSaved() {
        savedBox.textContent = "";
        if (!S.sigs.length) return;
        savedBox.append(h("span", { class: "ed-pdf-lbl", text: "Saved signatures" }), h("div", { class: "ed-pdf-sig-list" }, S.sigs.map((g) => h("div", { class: "ed-pdf-sig-card" },
          h("button", { type: "button", class: "ed-pdf-sig-use", title: "Place this signature", "aria-label": "Place this saved signature", onClick: () => { placeSignature(g); dlg.close(); } }, sigPreview(g)),
          h("button", { type: "button", class: "ed-pdf-sig-del", title: "Forget this signature", "aria-label": "Forget this signature", onClick: () => { S.sigs = S.sigs.filter((x) => x !== g); saveSignatures(); renderSaved(); } }, ico("close", 12))))));
      }
      async function useIt() {
        dlg.btns.use.disabled = true;
        try {
          let sig;
          if (tab === "draw") {
            const pts = strokes.flat();
            const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
            const x0 = Math.min(...xs) - 4, x1 = Math.max(...xs) + 4, y0 = Math.min(...ys) - 4, y1 = Math.max(...ys) + 4;
            const bw = Math.max(20, x1 - x0), bh = Math.max(12, y1 - y0);
            sig = { id: uid("g"), kind: "draw", color, ar: round2(bw / bh), lw: round2((2.6 / bw) * 1000) / 1000, strokes: strokes.map((st) => st.map(([x, y]) => [round2((x - x0) / bw), round2((y - y0) / bh)])) };
          } else if (tab === "type") {
            sig = await renderTypedSignature(typed.trim(), SIG_FONTS[fontIdx], color);
          } else {
            const prep = await prepareImage(upload.bytes, upload.mime, { whiteToAlpha: !whiteOff });
            sig = { id: uid("g"), kind: "img", bytes: prep.bytes || upload.bytes, mime: prep.mime || upload.mime, ar: round2(prep.w / prep.h) };
            URL.revokeObjectURL(prep.url);
          }
          if (sig.kind === "img") { const prep = await prepareImage(sig.bytes, sig.mime); sig.url = prep.url; sig.pdf = prep.pdf; }
          if (saveChk.checked) { S.sigs = [sig, ...S.sigs].slice(0, 8); saveSignatures(); }
          dlg.close();
          placeSignature(sig);
        } catch (e) {
          toast(e && e.message ? e.message : "The signature could not be made.");
          dlg.btns.use.disabled = false;
        }
      }
      buildPanel();
      renderSaved();
    }

    /* ================================================================ building PDFs */
    const pdfImages = (pages, extra) => {
      const images = { ...(extra || {}) };
      for (const p of pages) {
        const src = srcOf(p);
        if (src && src.kind === "image") { const a = S.assets.get(src.asset); if (a) images[a.id] = a.pdf; }
        for (const a of p.annots) if (a.type === "image") { const as = S.assets.get(a.img); if (as) images[as.id] = as.pdf; }
      }
      return images;
    };
    const cancelledErr = () => Object.assign(new Error("Cancelled"), { code: "E-CANCELLED" });

    /* ---- redaction: a page with a redaction is rebuilt as a picture, so what is under the box is gone, not covered */
    const isRedact = (a) => a.type === "redact";
    const pageHasRedact = (p) => p.annots.some(isRedact);
    const redactCount = (pages) => pages.reduce((n, p) => n + p.annots.filter(isRedact).length, 0);
    /** Box around a mark in the page's displayed space (turned boxes use their corners; strokes get half their width). */
    function markBounds(a) {
      if (a.pts) {
        const xs = a.pts.map((q) => q[0]), ys = a.pts.map((q) => q[1]);
        const pad = (Number(a.width) || 1) / 2 + (a.type === "arrow" ? 8 : 0) + 1;
        return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
      }
      const t = ((a.rot || 0) * Math.PI) / 180, c = Math.abs(Math.cos(t)), sn = Math.abs(Math.sin(t));
      const hw = (a.w * c + a.h * sn) / 2 + (Number(a.width) || 0) / 2, hh = (a.w * sn + a.h * c) / 2 + (Number(a.width) || 0) / 2;
      return { x0: a.cx - hw, y0: a.cy - hh, x1: a.cx + hw, y1: a.cy + hh };
    }
    const boundsHit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    /** Which marks go into the picture: the redactions, and every mark below one it touches (z-order stays right); the rest stay vector on top. */
    function splitRedacted(p) {
      const list = p.annots.filter((a) => a.type !== "tedit");
      const n = list.length, bounds = list.map(markBounds), inPic = new Array(n).fill(false);
      for (let i = n - 1; i >= 0; i--) {
        if (isRedact(list[i])) { inPic[i] = true; continue; }
        for (let j = i + 1; j < n && !inPic[i]; j++) if (inPic[j] && boundsHit(bounds[i], bounds[j])) inPic[i] = true;
      }
      return { burn: list.filter((_, i) => inPic[i]), keep: list.filter((_, i) => !inPic[i]) };
    }

    async function dataUrlOf(asset) {
      if (asset.dataUrl) return asset.dataUrl;
      asset.dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(new Blob([asset.bytes], { type: asset.mime })); });
      return asset.dataUrl;
    }
    /** Draw marks onto a canvas that shows the page at W x H pixels. */
    async function drawMarks(c2, annots0, ps, W, H) {
      const annots = annots0.filter((a) => a.type !== "note" && a.type !== "tedit"); // comments are not page content; text edits are in the (patched) page itself
      if (!annots.length) return;
      for (const a of annots) if (a.type === "image") { const as = S.assets.get(a.img); if (as) await dataUrlOf(as); }
      const svg = s("svg", { xmlns: SVGNS, viewBox: `0 0 ${ps.w} ${ps.h}`, width: W, height: H });
      for (const a of annots) svg.append(annotSvg(a, { inline: true }));
      const xml = new XMLSerializer().serializeToString(svg);
      const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
      try {
        const im = new Image();
        await new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(new Error("The marks could not be drawn.")); im.src = url; });
        c2.drawImage(im, 0, 0, W, H);
      } finally { URL.revokeObjectURL(url); }
    }
    /** Paint pages one at a time as they look (engine picture of the source page, turned), then hand each canvas to `each`.
     *  list: [{p, dpi}]. Pictures from the engine are fetched in small batches and released once no later page needs them. */
    async function paintPages(list, o, each) {
      const bmps = new Map();
      const lastUse = new Map();
      list.forEach((it, i) => { const sc = srcOf(it.p); if (sc && sc.kind === "pdf") lastUse.set(`${sc.id}:${idxOf(it.p)}`, i); });
      try {
        for (let i = 0; i < list.length; i++) {
          if (o.cancelled()) throw cancelledErr();
          const { p, dpi } = list[i];
          const ps = pageSize(p), base = baseSize(p);
          const k = Math.min(dpi / 72, 6000 / Math.max(ps.w, ps.h));
          const W = Math.max(1, Math.round(ps.w * k)), H = Math.max(1, Math.round(ps.h * k));
          const cv = document.createElement("canvas");
          cv.width = W; cv.height = H;
          const c2 = cv.getContext("2d");
          c2.fillStyle = "#ffffff"; c2.fillRect(0, 0, W, H);
          const sc = srcOf(p);
          let bmp = null, key = null;
          if (sc && sc.kind === "pdf") {
            key = `${sc.id}:${idxOf(p)}`;
            if (!bmps.has(key)) {
              const want = [];
              for (let j = i; j < list.length && want.length < 6; j++) { const q = list[j].p, qi = idxOf(q); if (q.src === sc.id && !bmps.has(`${sc.id}:${qi}`) && !want.includes(qi)) want.push(qi); }
              want.sort((a, b) => a - b);
              const run = engine.run(["pdf.render"], { format: "png", pipeline: { steps: [{ tool: "pdf.render", opts: { dpi: Math.round(k * 72), pages: want.map((x) => x + 1).join(",") } }] } }, bytesOf(sc), "in.pdf");
              o.setCancel(run.cancel);
              const outs = engineOutputs(await run.promise);
              if (outs.length !== want.length) throw new Error("The renderer returned an unexpected number of pages.");
              for (let j = 0; j < want.length; j++) bmps.set(`${sc.id}:${want[j]}`, await createImageBitmap(new Blob([outs[j].data], { type: "image/png" })));
            }
            bmp = bmps.get(key);
          } else if (sc && sc.kind === "image") {
            bmp = await createImageBitmap(new Blob([S.assets.get(sc.asset).bytes], { type: S.assets.get(sc.asset).mime }));
          }
          if (bmp) {
            c2.save();
            c2.translate(W / 2, H / 2);
            c2.rotate((p.rot * Math.PI) / 180);
            c2.drawImage(bmp, (-base.w * k) / 2, (-base.h * k) / 2, base.w * k, base.h * k);
            c2.restore();
            if (!key && bmp.close) bmp.close();
          }
          await each(i, p, cv, c2, { ps, k, W, H });
          if (key && lastUse.get(key) === i) { const b = bmps.get(key); if (b && b.close) b.close(); bmps.delete(key); }
          await tick();
        }
      } finally { for (const b of bmps.values()) if (b.close) b.close(); }
    }
    const jpegOf = async (cv, q) => new Uint8Array(await (await new Promise((r) => cv.toBlob(r, "image/jpeg", q))).arrayBuffer());

    /** For every page of `pages` that has a redaction: the page as one JPEG with the black boxes burned in (>= 200 dpi), plus the marks that stay vector. */
    async function redactPages(pages, o) {
      const todo = pages.filter(pageHasRedact);
      const out = new Map();
      if (!todo.length) return out;
      const lowDpi = [];
      const parts = todo.map((p) => ({ p, ...splitRedacted(p) }));
      await paintPages(todo.map((p) => ({ p, dpi: REDACT_DPI })), o, async (i, p, cv, c2, g) => {
        await drawMarks(c2, parts[i].burn, g.ps, g.W, g.H);
        if (g.k * 72 < 199.5) lowDpi.push(p.id);
        const imgId = `rdx:${p.id}`;
        out.set(p.id, { imgId, img: { w: g.W, h: g.H, comps: 3, filter: "DCTDecode", data: await jpegOf(cv, 0.92) }, keep: parts[i].keep, w: round1(g.ps.w), h: round1(g.ps.h), dpi: Math.round(g.k * 72) });
        o.onRedact(i + 1, todo.length);
      });
      o.lowDpiPages = lowDpi.length;
      return out;
    }
    /** Marks as the PDF builder draws them: notes leave (they become real comments), underline and strike-out become lines. */
    function drawable(annots) {
      const out = [];
      for (const a of annots) {
        if (a.type === "note" || a.type === "tedit") continue;
        if (a.type === "underline" || a.type === "strike") {
          const lw = markLine(a), t = ((a.rot || 0) * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t);
          const off = a.type === "underline" ? a.h / 2 - lw / 2 : 0;
          const at = (u) => [round1(a.cx + u * c - off * sn), round1(a.cy + u * sn + off * c)];
          out.push({ id: a.id, type: "line", pts: [at(-a.w / 2), at(a.w / 2)], color: a.color, width: lw, cap: "butt" });
        } else out.push(a);
      }
      return out;
    }
    function vectorSpec(pages, red) {
      const sources = {};
      const extra = {};
      const specPages = pages.map((p) => {
        const src = srcOf(p);
        const r = red && red.get(p.id);
        if (r) { extra[r.imgId] = r.img; return { kind: "image", img: r.imgId, w: r.w, h: r.h, rot: 0, annots: drawable(r.keep) }; }
        if (p.blank) return { kind: "blank", w: p.blank.w, h: p.blank.h, rot: p.rot, annots: drawable(p.annots) };
        if (src.kind === "pdf") { sources[src.id] = bytesOf(src); return { kind: "pdf", src: src.id, idx: idxOf(p), rot: p.rot, annots: drawable(p.annots) }; }
        return { kind: "image", img: src.asset, w: src.sizes[0].w, h: src.sizes[0].h, rot: p.rot, annots: drawable(p.annots) };
      });
      return { sources, images: pdfImages(pages, extra), pages: specPages, keepCatalog: catalogKept(pages, red) };
    }
    /** Only a whole single file, pages unchanged in number, keeps its catalog (bookmarks, the form) on export. */
    /** The file keeps its catalog (form, bookmarks, names) when it is one PDF's own pages, each at most once, in any
     *  order, some perhaps removed: no blank or inserted pages, no copies, no redaction. Removed pages' fields are pruned. */
    function catalogKept(pages, red) {
      const ids = new Set(pages.map((p) => (p.blank ? "" : p.src)));
      if (ids.size !== 1 || ids.has("") || (red && red.size)) return false;
      const sc = S.sources.get([...ids][0]);
      if (!sc || sc.kind !== "pdf" || pages.length > sc.n || !pages.length) return false;
      return new Set(pages.map((p) => p.idx)).size === pages.length;
    }
    const buildOpts = (o) => ({ cancelled: () => false, setCancel: () => {}, onProgress: () => {}, onRedact: () => {}, ...o });
    /** Why saving over the file these pages came from would lose something ("" when it keeps everything). */
    async function fileLoss(ext) {
      if (ext !== "pdf") return "The pages are saved as a new PDF.";
      if (S.pages.some(pageHasRedact)) return "Redacting removes content for good, so this is saved as a new file.";
      if (catalogKept(S.pages, null)) return "";
      for (const sc of S.sources.values()) {
        if (sc.kind !== "pdf" || !S.pages.some((p) => p.src === sc.id)) continue;
        const cat = (await window.OXI_PDF_CORE._internal.openDoc(sc.bytes)).catalog();
        const what = [["AcroForm", "form fields"], ["Outlines", "bookmarks"], ["Names", "links and attachments"], ["StructTreeRoot", "accessibility tags"]].find(([k]) => cat.has(k));
        if (what) return `Pages were added or combined, which drops the ${what[1]} of ${sc.name}, so this is saved as a new file.`;
      }
      return "";
    }
    async function buildVector(pages, opts) {
      const o = buildOpts(opts);
      // A form only stays fillable when the file keeps its catalog; otherwise its values are burned into the page.
      if (formsIn(pages).length && !catalogKept(pages, new Map(pages.filter(pageHasRedact).map((p) => [p.id, 1])))) o.flattenForm = true;
      if (opts) opts.formFlattened = Boolean(o.flattenForm && formsIn(pages).length);
      return withForms(pages, o, async () => {
        const red = await redactPages(pages, o);
        if (opts) opts.lowDpiPages = o.lowDpiPages || 0;
        if (o.cancelled()) throw cancelledErr();
        const spec = vectorSpec(pages, red);
        let built = await L.build({ sources: spec.sources, images: spec.images, pages: spec.pages, opts: { title: o.title, keepCatalog: spec.keepCatalog, onProgress: o.onProgress, cancelled: o.cancelled } });
        // pages were removed from a fillable form: its field list must not name fields that are no longer on a page
        if (spec.keepCatalog && !o.flattenForm && formsIn(pages).length && pages.length < (formsIn(pages)[0].n || 0)) {
          try { const pr = await PT.pruneFields(built instanceof Uint8Array ? built : new Uint8Array(built)); built = pr.bytes; if (opts) opts.prunedFields = pr.removed; }
          catch { /* the form still works; it only lists fields whose pages are gone */ }
        }
        const noted = await addNotes(built, pages, red, o);
        const plans = pages.map((p, i) => { if (!hasBox(p)) return null; const fr = frameOf(p); return { idx: i, vis: fr.vis, size: fr.sized ? { w: fr.W, h: fr.H } : null }; }).filter(Boolean);
        return plans.length ? PT.boxes(noted instanceof Uint8Array ? noted : new Uint8Array(noted), plans) : noted;
      });
    }
    /** The crop box and /Rotate of every page of a source PDF (cached), so a note lands where it was put. */
    function sourceGeo(sc) {
      if (!sc.geoP) sc.geoP = window.OXI_PDF_CORE._internal.openDoc(sc.bytes).then((doc) => doc.pages().map((pg) => formPageGeo(doc, pg)), () => []);
      return sc.geoP;
    }
    /** Notes become real PDF comments (sticky notes) with the engine's pdf.annotate, all in one run. */
    async function addNotes(bytes, pages, red, o) {
      const steps = [];
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const notes = (red && red.get(p.id) ? red.get(p.id).keep : p.annots).filter((a) => a.type === "note");
        if (!notes.length) continue;
        const ps = pageSize(p);
        let crop, rotate;
        if (red && red.get(p.id)) { crop = [0, 0, ps.w, ps.h]; rotate = 0; }
        else if (p.blank || srcOf(p).kind !== "pdf") { const b = baseSize(p); crop = [0, 0, b.w, b.h]; rotate = p.rot || 0; }
        else { const g = (await sourceGeo(srcOf(p)))[p.idx] || { crop: [0, 0, 612, 792], rotate: 0 }; crop = g.crop; rotate = (g.rotate + (p.rot || 0)) % 360; }
        const [x0, y0, x1, y1] = crop;
        const H = rotate % 180 ? x1 - x0 : y1 - y0;
        const toUser = ([x, yDown]) => {
          const vx = x, vy = H - yDown;
          if (rotate === 90) return [x1 - vy, y0 + vx];
          if (rotate === 180) return [x1 - vx, y1 - vy];
          if (rotate === 270) return [x0 + vy, y1 - vx];
          return [x0 + vx, y0 + vy];
        };
        for (const a of notes) {
          const q = [toUser([a.cx - a.w / 2, a.cy - a.h / 2]), toUser([a.cx + a.w / 2, a.cy + a.h / 2])];
          const rx = Math.min(q[0][0], q[1][0]), ry = Math.min(q[0][1], q[1][1]);
          steps.push({ tool: "pdf.annotate", opts: { kind: "note", page: i + 1, rect: [rx, ry, Math.abs(q[0][0] - q[1][0]), Math.abs(q[0][1] - q[1][1])].map((v) => round1(v)).join(","), text: a.text || "", color: a.color || "#f59f00" } });
        }
      }
      if (!steps.length) return bytes;
      if (o.cancelled()) throw cancelledErr();
      if (o.onNotes) o.onNotes(steps.length);
      const run = engine.run(["pdf.annotate"], { pipeline: { steps } }, bytes, "notes.pdf");
      o.setCancel(run.cancel);
      return new Uint8Array(engineOutputs(await run.promise)[0].data);
    }
    const unlockedWarn = () => {
      const bad = S.pages.reduce((n, p) => n + p.annots.filter((a) => a.type === "text" && L.toWin(a.text) !== a.text.replace(/\t/g, "    ")).length, 0);
      return bad;
    };
    /** Every page as one picture: engine pictures, then marks drawn on top. */
    async function buildFlattened(pages, opts) {
      const o = buildOpts({ ...opts, flattenForm: true });
      const items = [];
      await withForms(pages, o, () => paintPages(pages.map((p) => ({ p, dpi: o.dpi })), o, async (i, p, cv, c2, g) => {
        await drawMarks(c2, p.annots, g.ps, g.W, g.H);
        const fr = frameOf(p);
        let pic = cv, wPt = g.ps.w, hPt = g.ps.h;
        if (hasBox(p)) {
          // only the visible part goes into the picture, placed on its paper
          const z = Math.min(g.k / fr.k, 6000 / Math.max(fr.W, fr.H)), q = (z * fr.k) / g.k;
          pic = document.createElement("canvas");
          pic.width = Math.max(1, Math.round(fr.W * z)); pic.height = Math.max(1, Math.round(fr.H * z));
          const x = pic.getContext("2d");
          x.fillStyle = "#ffffff"; x.fillRect(0, 0, pic.width, pic.height);
          const [l, t, r, bt] = fr.vis;
          x.beginPath(); x.rect((fr.ox + l * fr.k) * z, (fr.oy + t * fr.k) * z, (r - l) * fr.k * z, (bt - t) * fr.k * z); x.clip();
          x.drawImage(cv, fr.ox * z, fr.oy * z, g.W * q, g.H * q);
          wPt = fr.W; hPt = fr.H;
        }
        items.push({ jpeg: await jpegOf(pic, 0.86), wPx: pic.width, hPx: pic.height, wPt: round1(wPt), hPt: round1(hPt) });
        o.onProgress(i + 1, pages.length);
      }));
      return L.buildFromJpegs(items, { title: o.title });
    }

    function download(bytes, name) {
      const blob = new Blob([bytes], { type: name.endsWith(".zip") ? "application/zip" : "application/pdf" });
      if (typeof ctx.download === "function") return ctx.download(blob, name, blob.type);
      else { const a = h("a", { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); }
      return true;
    }
    const exportName = () => `${S.name.trim() || "document"}`.replace(/\.pdf$/i, "");
    async function extractSelection() {
      const ids = selectedIds();
      if (!ids.length) return;
      setBusy("Building the new PDF…");
      try {
        const pages = S.pages.filter((p) => S.sel.has(p.id));
        const bytes = await buildVector(pages, { title: `${exportName()} (extract)` });
        download(bytes, `${exportName()}-extract.pdf`);
      } catch (e) { toast(e && e.message ? e.message : "Could not extract those pages."); } finally { setBusy(null); }
    }
    function openSplit() {
      if (!S.pages.length) return;
      const n = S.pages.length;
      let mode = "every";
      const nIn = h("input", { type: "number", class: "ed-pdf-input", min: 1, max: n, value: 1, "aria-label": "Pages per file" });
      const rIn = h("input", { type: "text", class: "ed-pdf-input", placeholder: "1-3, 4-6, 7", "aria-label": "Page ranges", spellcheck: "false" });
      const summary = h("p", { class: "ed-pdf-hint", role: "status" });
      const err = h("p", { class: "ed-pdf-err", role: "alert", hidden: true });
      const groups = () => {
        if (mode === "every") { const k = clamp(Math.floor(Number(nIn.value) || 1), 1, n); const out = []; for (let i = 0; i < n; i += k) out.push(S.pages.slice(i, i + k)); return out; }
        if (mode === "sel") return S.pages.filter((p) => S.sel.has(p.id)).map((p) => [p]);
        const lists = String(rIn.value || "").split(/[;,]+/).map((x) => x.trim()).filter(Boolean);
        return lists.map((part) => window.OXI_PDF_CORE.parsePageRanges(part, n).map((i) => S.pages[i - 1]));
      };
      const upd = () => {
        err.hidden = true;
        try { const g = groups(); summary.textContent = g.length ? `${plural(g.length, "file")} will be made.` : "Nothing to split yet."; } catch (e) { summary.textContent = ""; err.hidden = false; err.textContent = e.message; }
        nIn.parentElement.hidden = mode !== "every"; rIn.parentElement.hidden = mode !== "ranges";
        seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === mode)));
      };
      const seg = segField([["every", "Every N pages"], ["ranges", "Page ranges"], ...(S.sel.size ? [["sel", "Each selected page"]] : [])], mode, (v) => { mode = v; upd(); });
      nIn.addEventListener("input", upd); rIn.addEventListener("input", upd);
      dialog({
        title: "Split into files",
        body: h("div", {}, fld("Split by", seg), fld("Pages per file", nIn), fld("Ranges", rIn), summary, err),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, {
          label: "Split and download", kind: "primary", id: "go", onClick: async (c) => {
            let g;
            try { g = groups(); } catch { return; }
            if (!g.length) return;
            c.btns.go.disabled = true; c.btns.go.textContent = "Working…";
            try {
              const files = [];
              for (let i = 0; i < g.length; i++) { files.push({ name: `${exportName()}-${String(i + 1).padStart(2, "0")}.pdf`, bytes: await buildVector(g[i], { title: `${exportName()} (part ${i + 1})` }) }); await tick(); }
              if (files.length === 1) download(files[0].bytes, files[0].name); else download(window.OXI_ZIP.store(files.map((f) => [f.name, f.bytes])), `${exportName()}-split.zip`);
              c.close();
            } catch (e) { err.hidden = false; err.textContent = e && e.message ? e.message : "Could not split."; c.btns.go.disabled = false; c.btns.go.textContent = "Split and download"; }
          },
        }],
      });
      upd();
    }

    /* ---- export */
    function openExport() {
      if (!S.pages.length) return;
      if (S.editing) finishEdit();
      const allCount = S.pages.length, selCount = selectedIds().length;
      const o = { range: "all", flatten: false, dpi: 150, compress: false, quality: 75, password: "", flattenForm: false, numbers: false, numPos: "bottom-center", numFmt: "{n}" };
      const nameIn = h("input", { type: "text", class: "ed-pdf-input", value: exportName(), "aria-label": "File name", maxlength: "80", spellcheck: "false" });
      const rangeSeg = selCount && selCount < allCount ? segField([["all", `All ${allCount} pages`], ["sel", `${selCount} selected`]], "all", (v) => { o.range = v; syncUi(); }) : null;
      const modeSeg = segField([["vec", "Keep text and vectors"], ["flat", "Flatten to images"]], "vec", (v) => { o.flatten = v === "flat"; syncUi(); });
      const dpiSeg = segField([["100", "100 dpi"], ["150", "150 dpi"], ["200", "200 dpi"]], "150", (v) => { o.dpi = Number(v); syncUi(); });
      const compChk = h("input", { type: "checkbox", id: "ed-pdf-comp", onChange: () => { o.compress = compChk.checked; syncUi(); } });
      const qr = rangeField(20, 100, 5, 75, "%", (v) => { o.quality = v; }, (v) => { o.quality = v; });
      const pwIn = h("input", { type: "password", class: "ed-pdf-input", autocomplete: "new-password", "aria-label": "Password to open the file", placeholder: "Leave empty for no password", onInput: () => { o.password = pwIn.value; } });
      const note = h("p", { class: "ed-pdf-hint" });
      const redNote = h("p", { class: "ed-pdf-hint ed-pdf-hint--strong", role: "note", hidden: true });
      const annCount = S.pages.reduce((n, p) => n + p.annots.filter((a) => !isRedact(a) && a.type !== "tedit").length, 0);
      const teditCount = S.pages.reduce((n, p) => n + p.annots.filter((a) => a.type === "tedit" && !a.pic).length, 0);
      const picCount = S.pages.reduce((n, p) => n + p.annots.filter((a) => a.type === "tedit" && a.pic).length, 0);
      const warnChars = unlockedWarn();
      const dpiFld = fld("Picture quality", dpiSeg);
      const formSeg = segField([["keep", "Keep fillable"], ["flat", "Flatten"]], "keep", (v) => { o.flattenForm = v === "flat"; syncUi(); });
      const formFld = fld("Form fields", formSeg);
      const formNote = h("p", { class: "ed-pdf-hint" });
      const qFld = fld("Image quality", qr);
      const numChk = h("input", { type: "checkbox", id: "ed-pdf-num", onChange: () => { o.numbers = numChk.checked; syncUi(); } });
      const numPosSeg = segField([["bottom-center", "Bottom centre"], ["bottom-right", "Bottom right"], ["top-right", "Top right"]], o.numPos, (v) => { o.numPos = v; syncUi(); });
      const numFmtSeg = segField([["{n}", "1, 2, 3"], ["Page {n} of {total}", "Page 1 of 9"]], o.numFmt, (v) => { o.numFmt = v; syncUi(); });
      const numOpts = h("div", { class: "ed-pdf-numopts" }, numPosSeg, numFmtSeg);
      const noteCount = S.pages.reduce((n, p) => n + p.annots.filter((a) => a.type === "note").length, 0);
      const notesNote = h("p", { class: "ed-pdf-hint" });
      const form = h("div", { class: "ed-pdf-form" },
        fld("File name", h("div", { class: "ed-pdf-namerow" }, nameIn, h("span", { class: "ed-pdf-ext", text: ".pdf" }))),
        rangeSeg ? fld("Pages", rangeSeg) : null,
        fld("Page content", modeSeg),
        dpiFld,
        formFld,
        formNote,
        h("div", { class: "ed-pdf-fld" }, h("label", { class: "ed-pdf-check" }, numChk, h("span", { text: "Add page numbers" })), numOpts),
        notesNote,
        h("div", { class: "ed-pdf-fld" }, h("label", { class: "ed-pdf-check" }, compChk, h("span", { text: "Make the file smaller (compress images)" }))),
        qFld,
        fld("Password (optional)", pwIn),
        note,
        redNote,
        warnChars ? h("p", { class: "ed-pdf-warn", text: `${plural(warnChars, "text box")} use characters outside the standard PDF fonts. Those characters will show as ?.` }) : null);
      function syncUi() {
        dpiFld.hidden = !o.flatten;
        numOpts.hidden = !o.numbers;
        for (const b of numPosSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === o.numPos));
        for (const b of numFmtSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === o.numFmt));
        notesNote.hidden = !noteCount;
        notesNote.textContent = o.flatten ? `${plural(noteCount, "note")} will be left out: pages that become pictures cannot hold comments.` : `${plural(noteCount, "note")} become comments readers can open in any PDF app.`;
        {
          const pgs = o.range === "sel" ? S.pages.filter((p) => S.sel.has(p.id)) : S.pages;
          const forms = formsIn(pgs);
          const kept = catalogKept(pgs, new Map(pgs.filter(pageHasRedact).map((p) => [p.id, 1])));
          formFld.hidden = !forms.length || o.flatten || !kept;
          formNote.hidden = !forms.length;
          const filled = forms.reduce((n, sc) => n + filledCount(sc), 0), total = forms.reduce((n, sc) => n + sc.form.fields.length, 0);
          formNote.textContent = !forms.length ? "" : o.flatten ? `Form: ${filled} of ${total} fields filled. They become part of the page pictures.`
            : !kept ? `Form: ${filled} of ${total} fields filled. Because pages were added or combined, the values become part of the page and can no longer be edited.`
            : o.flattenForm ? `Form: ${filled} of ${total} fields filled. The values become part of the page and can no longer be edited.`
            : `Form: ${filled} of ${total} fields filled. The fields stay fillable in any PDF reader.`;
          for (const b of formSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.v === "flat") === o.flattenForm));
        }
        qFld.hidden = !o.compress;
        const pages = o.range === "sel" ? selCount : allCount;
        const redPages = (o.range === "sel" ? S.pages.filter((p) => S.sel.has(p.id)) : S.pages).filter(pageHasRedact).length;
        note.textContent = o.flatten
          ? `${plural(pages, "page")} become pictures. The text can no longer be selected or searched.`
          : `${plural(pages, "page")}${annCount ? ` · ${plural(annCount, "mark")} saved as real text and shapes` : ""}${teditCount ? ` · ${plural(teditCount, "line")} of the PDF’s text changed in place` : ""}${picCount ? ` · ${plural(picCount, "picture")} replaced or removed` : ""}.${!redPages ? " Text stays selectable." : redPages < pages ? " Text on the other pages stays selectable." : ""}`;
        redNote.hidden = !redPages;
        if (redPages) redNote.textContent = o.flatten
          ? `${plural(redPages, "page")} with a redaction: what is under the boxes is removed for good.`
          : `${plural(redPages, "page")} with a redaction will become ${REDACT_DPI} dpi pictures. Everything under the boxes is removed for good, and those pages can no longer be selected or searched. Bookmarks and form fields are not kept.`;
        for (const b of modeSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.textContent === "Flatten to images") === o.flatten));
        if (rangeSeg) for (const b of rangeSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String((o.range === "sel") === /selected/.test(b.textContent)));
        for (const b of dpiSeg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.textContent === `${o.dpi} dpi`));
      }
      let running = false, cancelled = false, cancelFn = null, resultBytes = null, resultName = "", lowDpi = 0;
      const bar = h("div", { class: "ed-pdf-progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": 0 }, h("span"));
      const status = h("p", { class: "ed-pdf-dlg-text", role: "status" });
      const dlg = dialog({
        title: "Export PDF", cls: "ed-pdf-dlg--export",
        body: form,
        onClose: () => { if (running) { cancelled = true; if (cancelFn) cancelFn(); } },
        actions: [{ label: "Cancel", id: "cancel", onClick: (c) => { if (running) { cancelled = true; if (cancelFn) cancelFn(); status.textContent = "Cancelling…"; } else c.close(); } }, { label: "Export and download", kind: "primary", id: "go", onClick: () => start() }],
      });
      syncUi();
      const setProg = (frac, text) => { bar.firstChild.style.width = `${Math.round(clamp(frac, 0, 1) * 100)}%`; bar.setAttribute("aria-valuenow", String(Math.round(frac * 100))); if (text) status.textContent = text; };
      async function start() {
        const pages = o.range === "sel" ? S.pages.filter((p) => S.sel.has(p.id)) : S.pages;
        const name = (nameIn.value.trim().replace(/[\\/:*?"<>|]+/g, "_").replace(/\.pdf$/i, "") || "document");
        S.name = name; ui.name.value = name; ui.frame.touch(false);
        running = true; cancelled = false;
        dlg.body.textContent = "";
        dlg.body.append(status, bar, EP.meter({ dlOnly: true }));
        dlg.btns.go.hidden = true;
        const steps = 1 + (o.numbers ? 1 : 0) + (o.compress ? 1 : 0) + (o.password ? 1 : 0);
        let stepNo = 0;
        const stepProg = (f, text) => setProg((stepNo + clamp(f, 0, 1)) / steps, text);
        try {
          const before = pages.length;
          setProg(0, "Building the PDF…");
          let bytes;
          const hasRed = !o.flatten && redactCount(pages) > 0;
          const common = {
            title: name, cancelled: () => cancelled, setCancel: (f) => { cancelFn = f; }, flattenForm: o.flattenForm, onForm: () => stepProg(0, "Filling in the form…"), onNotes: (n) => stepProg(0.95, `Adding ${plural(n, "note")}…`),
            onProgress: (d, t) => stepProg(hasRed ? 0.7 + (0.3 * d) / t : d / t, `Building page ${Math.min(d + 1, t)} of ${t}…`),
            onRedact: (d, t) => stepProg((0.7 * d) / t, `Removing redacted content: page ${d} of ${t}…`),
          };
          if (o.flatten) bytes = await buildFlattened(pages, { ...common, dpi: o.dpi });
          else bytes = await buildVector(pages, common);
          lowDpi = common.lowDpiPages || 0;
          const formDone = formsIn(pages).length ? (o.flatten || common.formFlattened ? " · form flattened" : " · form kept fillable") : "";
          if (cancelled) throw new Error("Cancelled");
          stepNo++;
          if (o.numbers) {
            setProg(stepNo / steps, "Numbering the pages…");
            const run = engine.run(["pdf.page-numbers"], { pipeline: { steps: [{ tool: "pdf.page-numbers", opts: { format: o.numFmt, position: o.numPos, size: 10, margin: 24 } }] } }, bytes, `${name}.pdf`);
            cancelFn = run.cancel;
            bytes = new Uint8Array(engineOutputs(await run.promise)[0].data);
            stepNo++;
          }
          let squeeze = null;
          if (o.compress) {
            setProg(stepNo / steps, "Compressing…");
            const run = engine.run(["pdf.compress"], { pipeline: { steps: [{ tool: "pdf.compress", opts: { quality: o.quality, max_dpi: 150 } }] } }, bytes, `${name}.pdf`);
            cancelFn = run.cancel;
            const res = await run.promise;
            const smaller = new Uint8Array(engineOutputs(res)[0].data);
            squeeze = { from: bytes.length, to: Math.min(bytes.length, smaller.length) };
            if (smaller.length < bytes.length) bytes = smaller; else toast("The file was already as small as it gets, so it was left as it was.");
            stepNo++;
          }
          if (o.password) {
            setProg(stepNo / steps, "Adding the password…");
            const run = engine.run(["pdf.protect"], { pipeline: { steps: [{ tool: "pdf.protect", opts: { user_password: o.password } }] } }, bytes, `${name}.pdf`);
            cancelFn = run.cancel;
            const res = await run.promise;
            bytes = new Uint8Array(engineOutputs(res)[0].data);
            stepNo++;
          }
          const redCount = pages.filter(pageHasRedact).length;
          resultBytes = bytes; resultName = `${name}.pdf`;
          setProg(1, "");
          running = false;
          if ((await download(bytes, resultName)) === false) { dlg.close(); return; }
          if (o.range !== "sel") ui.frame.exported();
          dlg.body.textContent = "";
          dlg.body.append(h("div", { class: "ed-pdf-done" }, h("span", { class: "ed-pdf-done-ico" }, ico("check", 22)), h("div", {}, h("b", { text: resultName }), h("p", { class: "ed-pdf-hint", text: `${plural(before, "page")} · ${fmtBytes(bytes.length)}${o.password ? " · password protected" : ""}${o.flatten ? " · flattened" : ""}${formDone}${o.numbers ? " · numbered" : ""}${redCount ? ` · ${plural(redCount, "page")} redacted${lowDpi ? " (very large: under 200 dpi)" : ""}` : ""}` }),
            squeeze ? h("p", { class: `ed-pdf-squeeze${squeeze.to < squeeze.from ? "" : " is-same"}`, "data-from": String(squeeze.from), "data-to": String(squeeze.to) },
              squeeze.to < squeeze.from
                ? [h("span", { text: "Compressed: " }), h("b", { text: `${fmtBytes(squeeze.from)} → ${fmtBytes(squeeze.to)}` }), h("span", { text: ` (${Math.max(1, Math.round((1 - squeeze.to / squeeze.from) * 100))}% smaller)` })]
                : [h("span", { text: `Already as small as it gets: ${fmtBytes(squeeze.from)}` })]) : null)));
          dlg.foot.textContent = "";
          dlg.foot.append(
            h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--ghost", onClick: () => dlg.close() }, "Close"),
            h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--primary", onClick: () => download(resultBytes, resultName) }, ico("download", 16), "Download again"));
        } catch (e) {
          running = false;
          if (cancelled || (e && (e.code === "CANCELLED" || e.code === "E-CANCELLED" || e.message === "Cancelled"))) { dlg.close(); toast("Export cancelled. Nothing was saved."); return; }
          const info = engineErr(e);
          dlg.body.textContent = "";
          dlg.body.append(h("div", { class: "sx-msg sx-msg--err", role: "alert" }, h("p", { text: info.message }), info.hint ? h("p", { class: "ed-pdf-hint", text: info.hint }) : null, h("code", { class: "ed-pdf-code", text: info.code })));
          dlg.foot.textContent = "";
          dlg.foot.append(h("button", { type: "button", class: "ed-pdf-btn ed-pdf-btn--primary", onClick: () => dlg.close() }, "Close"));
        }
      }
    }

    /* ================================================================ keyboard, drop, paste */
    function isTyping(t) {
      if (!t || !t.tagName) return false;
      if (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
      if (t.tagName === "INPUT") return !["range", "checkbox", "radio", "color", "button", "file"].includes(t.type);
      return false;
    }
    const visibleEditor = () => root.isConnected && root.getClientRects().length > 0;
    listen(window, "keydown", (e) => {
      if (disposed || !visibleEditor() || dialogOpen()) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const key = k.length === 1 ? k.toLowerCase() : k;
      // find works from anywhere in the editor, also from a text box (the find box itself included)
      if (mod && key === "f" && !e.altKey && S.pages.length) { e.preventDefault(); openFind(); return; }
      if (mod && key === "g" && F.open) { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return; }
      if (isTyping(e.target)) return;
      if (TX.ed && !TX.ed.inp && !["Tab", "Enter", " ", "Shift", "Meta", "Control", "Alt"].includes(k)) {
        // the picture bar: Esc closes it, any other shortcut closes it and then does its own job
        closeLineEditor();
        if (k === "Escape") { e.preventDefault(); ui.pv.focus({ preventScroll: true }); return; }
      }
      if (mod && key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && key === "y") { e.preventDefault(); redo(); return; }
      if (mod && key === "e") { e.preventDefault(); openExport(); return; }
      if (mod && key === "o") { e.preventDefault(); pickFiles(S.pages.length); return; }
      if (!S.pages.length) return;
      if (mod && key === "a" && S.view === "organize") { e.preventDefault(); S.sel = new Set(S.pages.map((p) => p.id)); S.anchor = S.pages[0].id; refreshSelection(); return; }
      if (mod && key === "d") { e.preventDefault(); if (S.view === "page" && S.annSel) duplicateAnnot(); else duplicatePages(targetIds()); return; }
      // the page, not the whole window
      if (mod && !e.altKey && /^[-+=_0]$/.test(k)) { e.preventDefault(); if (k === "0") zoomFit(); else zoomBy(k === "-" || k === "_" ? -1 : 1); return; }
      if (mod) return;
      if (k === "?" ) { e.preventDefault(); openShortcuts(); return; }
      if (k === "Escape") {
        // Handled here, so the shell must not also leave the editor; with nothing to close or clear, Esc is left to the shell (back to the previous page).
        if (menuEl) { e.preventDefault(); closeMenu(); return; }
        if (F.open) { e.preventDefault(); closeFind(); return; }
        if (S.view === "page") { e.preventDefault(); if (S.annSel) { S.annSel = null; refreshAnnSel(); } else if (S.tool !== "select") chooseTool("select"); else setView("organize"); } else if (S.sel.size) { e.preventDefault(); S.sel = new Set(); refreshSelection(); }
        return;
      }
      if (k === "Delete" || k === "Backspace") {
        e.preventDefault();
        if (S.view === "page") { if (S.annSel) deleteAnnot(); } else deletePages(selectedIds());
        return;
      }
      if (key === "r" && !e.altKey) { e.preventDefault(); rotatePages(targetIds(), e.shiftKey ? -90 : 90); return; }
      if (k === "+" || k === "=") { e.preventDefault(); zoomBy(1); return; }
      if (k === "-" || k === "_") { e.preventDefault(); zoomBy(-1); return; }
      if (k === "0") { e.preventDefault(); zoomFit(); return; }
      if (S.view === "organize" && key === "e" && !e.altKey) { e.preventDefault(); editText(); return; }
      if (S.view === "page") {
        if (k === "PageDown") { e.preventDefault(); gotoPageDelta(1); return; }
        if (k === "PageUp") { e.preventDefault(); gotoPageDelta(-1); return; }
        const a = selAnnot();
        if (k.startsWith("Arrow")) {
          if (a && !S.editing) {
            e.preventDefault();
            const d = e.shiftKey ? 10 : 1;
            const dx = k === "ArrowLeft" ? -d : k === "ArrowRight" ? d : 0, dy = k === "ArrowUp" ? -d : k === "ArrowDown" ? d : 0;
            patchAnnot(a.pts ? { pts: a.pts.map(([x, y]) => [x + dx, y + dy]) } : { cx: a.cx + dx, cy: a.cy + dy }, "Nudge mark", "nudge");
          } else if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); gotoPageDelta(k === "ArrowLeft" ? -1 : 1); }
          return;
        }
        const tool = TOOLS.find((t) => t[3].toLowerCase() === key);
        if (tool && !e.altKey) { e.preventDefault(); chooseTool(tool[0]); }
      }
    }, true); // capture: runs before the shell's own Esc handler, which skips events we already handled
    // drop files
    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    // The shell shows its own "Drop to add" overlay for editors that register ctx.acceptFiles; ours is only for hosts without it.
    const shellDrop = typeof ctx.acceptFiles === "function";
    // Files wait for start-up: one that landed while the last session was still being read would be mixed into it or saved over it.
    let boot = Promise.resolve();
    if (shellDrop) ctx.acceptFiles((files) => boot.then(() => { if (!disposed && files.length) addFilesAt(files, insertAfterSelection()); }));
    listen(root, "dragenter", (e) => { if (!hasFiles(e)) return; dragDepth++; if (!shellDrop) root.classList.add("is-over"); });
    listen(root, "dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
    listen(root, "dragleave", (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) root.classList.remove("is-over"); });
    listen(root, "drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      root.classList.remove("is-over");
      const files = [...e.dataTransfer.files];
      if (!files.length) return;
      let at = S.pages.length;
      if (S.view === "organize" && thumbs.size) {
        let best = null, bd = Infinity;
        for (const [id, t] of thumbs) { const r = t.el.getBoundingClientRect(); const d = Math.hypot(e.clientX - (r.left + r.width / 2), (e.clientY - (r.top + r.height / 2)) * 1.4); if (d < bd) { bd = d; best = { id, r }; } }
        if (best && bd < 400) at = pageIndex(best.id) + (e.clientX > best.r.left + best.r.width / 2 ? 1 : 0);
      }
      addFilesAt(files, at);
    });
    if (!shellDrop) listen(window, "paste", (e) => { // with ctx.acceptFiles the shell routes pasted files to the handler above
      if (disposed || !visibleEditor() || isTyping(e.target) || dialogOpen()) return;
      const files = [...((e.clipboardData && e.clipboardData.files) || [])];
      if (files.length) { e.preventDefault(); addFilesAt(files, S.pages.length); }
    });
    let resizeT = 0;
    listen(window, "resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (S.view === "page") refreshPageView(); else layoutThumbs(); }, 80); });

    /* ================================================================ boot */
    boot = (async () => {
      refresh();
      await loadSignatures();
      if (ctx.file) await addFilesAt([ctx.file], 0);
      else await ui.frame.start();
      refresh();
      // a restored session gets keyboard focus, unless the person is already working in the editor (a sample opened meanwhile)
      if (S.pages.length && !root.contains(document.activeElement)) ui.org.focus({ preventScroll: true });
    })().catch((e) => toast(e && e.message ? e.message : "The editor could not start."));

    return () => {
      disposed = true;
      cancelGesture();
      for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
      root.remove();
    };
  }

  EDITORS.pdf = openEditor;
})();
