/* Oxibench · Document editor. Registers window.OXI_EDITORS.doc = (mount, ctx) => cleanup.
 * Layout and behaviour: site/DESIGN.md section 4.
 *
 * The page is a contenteditable element whose content is kept to a small allow-listed model:
 *   blocks   p, h1–h6, ul/ol/li (nested), table/thead/tbody/tr/th/td, blockquote, pre, hr, page break
 *   inline   a, strong/b, em/i, u, s/strike, code, sup, sub, br, img
 * Everything that comes in (opened files, pastes, drops, the saved session) goes through sanitize()
 * first: an allow-list rebuild on fresh elements, never innerHTML of foreign text. Links keep only
 * http(s), mailto and #anchors; pictures only blob: URLs this editor made or data: pictures it turns
 * into blobs, so nothing remote is ever fetched. Undo/redo is our own snapshot history (typing grouped).
 * Files are read and written by the Rust engine (office module; office-pdf for PDF) with HTML as the
 * exchange format, the format it reads with the least loss. Local only: nothing is uploaded.
 * All classes are prefixed ed-doc-. */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});
  const SVGNS = "http://www.w3.org/2000/svg";

  /* ================================================================ small helpers */
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let uidN = 0;
  const uid = (p) => `${p}${(++uidN).toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);
  const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many || one + "s"}`;
  const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 80);
  const stemOf = (name) => safeName(String(name || "document").replace(/\.[^.]+$/, "")) || "document";
  const store = {
    get(k, d) { try { const r = localStorage.getItem(k); return r === null ? d : JSON.parse(r); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } },
  };
  const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  const MOD = MAC ? "⌘" : "Ctrl+";
  const SHIFT = MAC ? "⇧" : "Shift+";
  const ALT = MAC ? "⌥" : "Alt+";
  /** Paper sizes in points, portrait. */
  const PAGE_SIZES = { a4: { w: 595.3, h: 841.9, label: "A4" }, letter: { w: 612, h: 792, label: "Letter" }, legal: { w: 612, h: 1008, label: "Legal" }, a5: { w: 419.5, h: 595.3, label: "A5" } };
  const MARGIN_PRESETS = [["normal", "Normal", [72, 72, 72, 72]], ["narrow", "Narrow", [36, 36, 36, 36]], ["moderate", "Moderate", [72, 54, 72, 54]], ["wide", "Wide", [72, 144, 72, 144]]];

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
  function svgEl(tag, attrs) {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    return n;
  }
  /* Stroke icons on a 24 grid. */
  const ICONS = {
    back: "M15 18l-6-6 6-6",
    undo: "M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 010 11H11",
    redo: "M15 14l5-5-5-5 M20 9H9.5a5.5 5.5 0 000 11H13",
    help: "M12 22a10 10 0 100-20 10 10 0 000 20z M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3 M12 17h.01",
    plus: "M12 5v14 M5 12h14",
    download: "M12 3v12 M7 10l5 5 5-5 M4 21h16",
    close: "M6 6l12 12 M18 6L6 18",
    check: "M5 12.5l4.5 4.5L19 7.5",
    folder: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z",
    panel: "M4 5h16v14H4z M15 5v14",
    fileIn: "M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z M14 3v5h5 M8 13h8 M8 17h5",
    bold: "M7 5h6a3.5 3.5 0 010 7H7z M7 12h7a3.5 3.5 0 010 7H7z",
    italic: "M10 5h8 M6 19h8 M14 5l-4 14",
    underline: "M7 4v7a5 5 0 0010 0V4 M5 20h14",
    strike: "M4 12h16 M16 7c-.6-1.6-2.1-2.5-4-2.5-2.3 0-4 1.2-4 3 0 1 .5 1.8 1.4 2.4 M8 17c.6 1.7 2.2 2.5 4.2 2.5 2.4 0 4.1-1.3 4.1-3.2 0-.6-.2-1.2-.5-1.7",
    code: "M8 8l-4 4 4 4 M16 8l4 4-4 4 M13.5 6l-3 12",
    link: "M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1 M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1",
    unlink: "M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1 M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1 M4 4l16 16",
    ul: "M9 6h11 M9 12h11 M9 18h11 M4.5 6h.5 M4.5 12h.5 M4.5 18h.5",
    ol: "M10 6h10 M10 12h10 M10 18h10 M4 5l1.5-1v5 M3.5 14.5c0-.8.7-1.5 1.5-1.5s1.5.6 1.5 1.3c0 1.2-3 2.2-3 3.7h3",
    indent: "M4 6h16 M11 10h9 M11 14h9 M4 18h16 M4 9.5l3 2.5-3 2.5",
    outdent: "M4 6h16 M11 10h9 M11 14h9 M4 18h16 M7 9.5L4 12l3 2.5",
    alignL: "M4 6h16 M4 10h10 M4 14h16 M4 18h10",
    alignC: "M4 6h16 M7 10h10 M4 14h16 M7 18h10",
    alignR: "M4 6h16 M10 10h10 M4 14h16 M10 18h10",
    alignJ: "M4 6h16 M4 10h16 M4 14h16 M4 18h16",
    rule: "M4 12h16 M8 7h8 M8 17h8",
    pagebreak: "M6 3v5h12V3 M6 21v-5h12v5 M3 12h2 M8 12h3 M13 12h3 M19 12h2",
    table: "M4 5h16v14H4z M4 10h16 M4 15h16 M10 5v14",
    tableEdit: "M4 5h16v14H4z M4 10h16 M10 5v14 M15 14l3 3 M14 18l4-4",
    image: "M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M9 9.5h.01",
    quote: "M10 8H6v5h4z M10 13c0 2.2-1.2 3.6-3.2 4.2 M19 8h-4v5h4z M19 13c0 2.2-1.2 3.6-3.2 4.2",
    clear: "M6 5h12 M12 5l-3 14 M15 13l5 5 M20 13l-5 5",
    search: "M11 18a7 7 0 100-14 7 7 0 000 14z M20 20l-4-4",
    chevD: "M6 9l6 6 6-6",
    chevU: "M18 15l-6-6-6 6",
    trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
    external: "M14 4h6v6 M20 4l-9 9 M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
    pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z",
    alt: "M4 5h16v14H4z M7.5 15l2.5-6 2.5 6 M8.5 13h3 M15.5 9v6",
    outline: "M4 6h10 M8 12h12 M8 18h12",
    format: "M4 20l5-14h2l5 14 M6.5 14h7 M17 8h4 M19 6v4",
    textA: "M6.5 16L12 3.5 17.5 16 M8.6 11.5h6.8",
    marker: "M14.5 3.5l5 5-7.5 7.5H7v-5z M9.5 13.5l2 2",
    lineSp: "M11 6h9 M11 12h9 M11 18h9 M5.5 4.5v15 M3.5 6.5l2-2 2 2 M3.5 17.5l2 2 2-2",
    sup: "M4 8l7 10 M11 8l-7 10 M15 6.2c0-.9.7-1.5 1.6-1.5.9 0 1.6.6 1.6 1.4 0 1.5-3.2 2.4-3.2 4.2h3.4",
    sub: "M4 6l7 10 M11 6l-7 10 M15 15.2c0-.9.7-1.5 1.6-1.5.9 0 1.6.6 1.6 1.4 0 1.5-3.2 2.4-3.2 4.2h3.4",
    footnote: "M4 8h9 M4 13h9 M4 18h6 M17.5 4v6 M16 5.3l1.5-1.3",
    pageSetup: "M5 3h14v18H5z M8.5 7h7v10h-7z",
    headerFooter: "M5 3h14v18H5z M8 6.5h8 M8 17.5h8 M8 10.5h8 M8 13.5h5",
    merge: "M4 5h16v14H4z M12 5v3.5 M12 15.5V19 M7.5 12h9 M9.5 10l-2 2 2 2 M14.5 10l2 2-2 2",
    split: "M4 5h16v14H4z M12 5v14 M8 12h-2 M18 12h-2",
    fill: "M5.5 12.5l6.5-6.5 6 6-6.5 6.5z M12 6L9.5 3.5 M19.5 15.5c.8 1.1 1.2 2 1.2 2.6a1.2 1.2 0 01-2.4 0c0-.6.4-1.5 1.2-2.6z",
    minus: "M6 12h12",
    crop: "M6 2v14a2 2 0 002 2h14 M2 6h14a2 2 0 012 2v14",
    toc: "M4 6h7 M4 12h7 M4 18h7 M14 6h6 M16 12h4 M16 18h4",
    listStyle: "M11 6h9 M11 12h9 M11 18h9 M3.5 4.5h3v3h-3z M5 13.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z M3.5 16.5h3l-1.5 3z",
  };
  function ico(name, size) {
    const sv = svgEl("svg", { viewBox: "0 0 24 24", width: size || 18, height: size || 18, fill: "none", stroke: "currentColor", "stroke-width": 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "ed-doc-ico" });
    sv.append(svgEl("path", { d: ICONS[name] || ICONS.fileIn }));
    return sv;
  }

  /* ================================================================ persistence (IndexedDB) */
  const DB_NAME = "oxibench-doc-editor";
  let dbP = null;
  function db() {
    if (!dbP) {
      dbP = new Promise((resolve) => {
        try {
          const rq = indexedDB.open(DB_NAME, 1);
          rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
          rq.onsuccess = () => resolve(rq.result);
          rq.onerror = () => resolve(null);
          rq.onblocked = () => resolve(null);
        } catch { resolve(null); }
      });
    }
    return dbP;
  }
  const idb = {
    async get(key) {
      const d = await db();
      if (!d) return undefined;
      return new Promise((res) => { try { const r = d.transaction("kv").objectStore("kv").get(key); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); } catch { res(undefined); } });
    },
    async set(key, val) {
      const d = await db();
      if (!d) return false;
      return new Promise((res) => { try { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(val, key); t.oncomplete = () => res(true); t.onerror = () => res(false); t.onabort = () => res(false); } catch { res(false); } });
    },
    async del(keys) {
      const d = await db();
      if (!d || !keys.length) return;
      return new Promise((res) => { try { const t = d.transaction("kv", "readwrite"); const st = t.objectStore("kv"); for (const k of keys) st.delete(k); t.oncomplete = () => res(); t.onerror = () => res(); t.onabort = () => res(); } catch { res(); } });
    },
    async keys() {
      const d = await db();
      if (!d) return [];
      return new Promise((res) => { try { const r = d.transaction("kv").objectStore("kv").getAllKeys(); r.onsuccess = () => res(r.result.map(String)); r.onerror = () => res([]); } catch { res([]); } });
    },
  };

  /* ================================================================ pictures */
  function sniffImage(b) {
    if (!b || b.length < 12) return null;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
    if (b[0] === 0x42 && b[1] === 0x4d && b.length > 26) return "image/bmp";
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
      if (brand === "avif" || brand === "avis") return "image/avif";
      if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return "image/heic";
    }
    return null;
  }
  /** Pixel size from the header of a PNG, GIF or JPEG (cheap; null when unknown). */
  function headerSize(b, mime) {
    try {
      if (mime === "image/png" && b.length > 24) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
      if (mime === "image/gif" && b.length > 10) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
      if (mime === "image/jpeg") {
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) { i++; continue; }
          const m = b[i + 1];
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: (b[i + 7] << 8) | b[i + 8], h: (b[i + 5] << 8) | b[i + 6] };
          i += 2 + ((b[i + 2] << 8) | b[i + 3]);
        }
      }
    } catch { /* malformed */ }
    return null;
  }
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  function b64ToBytes(s) {
    const bin = atob(s.replace(/[\s]+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.onerror = () => reject(fr.error); fr.readAsDataURL(blob); });
  }
  async function toPngBlob(blob) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    c.getContext("2d").drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    const out = await new Promise((r) => c.toBlob(r, "image/png"));
    c.width = 0;
    if (!out) throw new Error("This picture could not be converted.");
    return out;
  }

  /* ================================================================ sanitizer
   * sanitize(input, opts) → { frag, stats, title, page }. `input` is an HTML string (parsed by DOMParser
   * into an inert document: no scripts run, nothing loads) or a node to read from. The result is built
   * from fresh elements of this document with only the allowed tags and attributes. */
  const DROP = new Set(["script", "style", "template", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "canvas", "video", "audio", "source", "track", "form", "input", "button", "select", "textarea", "option", "optgroup", "datalist", "link", "meta", "head", "title", "base", "param", "map", "area", "dialog", "slot", "xml", "portal", "fencedframe", "rp", "colgroup", "col"]);
  const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "blockquote", "pre", "hr", "section", "article", "header", "footer", "main", "aside", "nav", "figure", "figcaption", "address", "dl", "dt", "dd", "center", "details", "summary", "fieldset", "legend", "hgroup", "body", "html", "menu", "dir", "listing", "plaintext", "xmp"]);
  const BLOCK_SEL = [...BLOCK_TAGS].filter((t) => t !== "body" && t !== "html").join(",");
  const MERGEABLE = new Set(["A", "STRONG", "EM", "U", "S", "CODE", "SUP", "SUB", "SPAN"]);
  const PB_MARK = new WeakSet();
  const OL_TYPES = new Set(["decimal", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman", "decimal-leading-zero"]);
  const UL_TYPES = new Set(["disc", "circle", "square"]);
  const tagOf = (n) => (n.localName || n.nodeName || "").toLowerCase();
  const styleOf = (n) => (n.getAttribute && n.getAttribute("style")) || "";
  function decls(style) {
    const out = [];
    for (const part of String(style).split(";")) {
      const i = part.indexOf(":");
      if (i < 0) continue;
      out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim().toLowerCase()]);
    }
    return out;
  }
  const hasClass = (n, re) => re.test((n.getAttribute && n.getAttribute("class")) || "");
  const PB_BEFORE = /(?:^|;|\s)(?:page-break-before|break-before)\s*:\s*(?:always|page)/i;
  const PB_AFTER = /(?:^|;|\s)(?:page-break-after|break-after)\s*:\s*(?:always|page)/i;
  function alignOf(n) {
    let a = "";
    for (const [k, v] of decls(styleOf(n))) if (k === "text-align") a = v;
    if (!a && n.getAttribute) a = (n.getAttribute("align") || "").toLowerCase();
    if (/center/.test(a)) return "center";
    if (/right|end/.test(a)) return "right";
    if (/justify/.test(a)) return "justify";
    return "";
  }
  function lengthPx(v) {
    const m = /^(-?[\d.]+)\s*(px|pt|in|cm|mm|pc|em)?$/i.exec(String(v || "").trim());
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    const u = (m[2] || "px").toLowerCase();
    const k = { px: 1, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16, em: 16 }[u];
    return n * k;
  }
  /** Declarations with their values' case kept (font names). */
  function rawDecls(style) {
    const out = [];
    for (const part of String(style).split(";")) {
      const i = part.indexOf(":");
      if (i < 0) continue;
      out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()]);
    }
    return out;
  }
  /* Colours are read with a canvas context, which accepts every CSS colour form (names, rgb(), hsl(), #rgb) and hands back
   * #rrggbb or rgba(). Anything it does not accept, or that is mostly transparent, is no colour. */
  let colorCx = null;
  function cssColor(v) {
    const s = String(v || "").trim();
    if (!s || s.length > 80 || /url\(|var\(|expression|attr\(|calc\(/i.test(s)) return null;
    if (/^(inherit|initial|unset|revert|currentcolor|transparent|auto|windowtext|none)$/i.test(s)) return null;
    if (!colorCx) { try { colorCx = document.createElement("canvas").getContext("2d"); } catch { return null; } if (!colorCx) return null; }
    colorCx.fillStyle = "#010203";
    colorCx.fillStyle = s;
    const out = String(colorCx.fillStyle);
    if (out === "#010203" && !/^#010203$/i.test(s)) return null;
    if (/^#[0-9a-f]{6}$/i.test(out)) return out.toLowerCase();
    const m = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(out);
    if (!m || Number(m[4]) < 0.5) return null;
    return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("")}`;
  }
  const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  /** A text colour worth keeping: not the automatic near-black, and not so light it would vanish on white paper. */
  function textColor(v) {
    const c = cssColor(v);
    if (!c) return null;
    const [r, g, b] = rgbOf(c);
    if (Math.max(r, g, b) <= 0x40 && Math.max(r, g, b) - Math.min(r, g, b) <= 16) return null;
    if (Math.min(r, g, b) >= 0xf0) return null;
    return c;
  }
  /** A highlight worth keeping: not white or the page colour. */
  function markColor(v) {
    const c = cssColor(v);
    if (!c) return null;
    const [r, g, b] = rgbOf(c);
    if (Math.min(r, g, b) >= 0xf6) return null;
    return c;
  }
  const GENERIC_FONTS = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|blinkmacsystemfont|emoji|math|fangsong|inherit|initial|unset|revert|segoe ui|helvetica neue)$/i;
  /** The first named family of a font-family list, when it is a real font name. */
  function cssFont(v) {
    for (const part of String(v || "").split(",")) {
      const name = part.trim().replace(/^["']|["']$/g, "").trim();
      if (!name) continue;
      if (GENERIC_FONTS.test(name)) return null;
      if (!/^[\p{L}\p{N} ._-]{1,48}$/u.test(name) || /^(var|calc)\b/i.test(name)) return null;
      return name;
    }
    return null;
  }
  const HTML_FONT_SIZES = { 1: 7.5, 2: 10, 3: 12, 4: 13.5, 5: 18, 6: 24, 7: 36 };
  /** A font size in points from an absolute CSS length, 6 to 96 pt. */
  function cssSizePt(v) {
    const m = /^([\d.]+)\s*(px|pt)$/i.exec(String(v || "").trim());
    if (!m) return null;
    const pt = m[2].toLowerCase() === "px" ? Number(m[1]) * 0.75 : Number(m[1]);
    if (!isFinite(pt) || pt < 6 || pt > 96) return null;
    return Math.round(pt * 2) / 2;
  }
  /** The generic family shown when a font is not on this device (the file keeps the name). */
  const fontFallback = (f) => (/mono|courier|consol|menlo|code/i.test(f) ? "monospace" : /georgia|times|garamond|cambria|serif|book|palatino|baskerville|minion|roman/i.test(f) && !/sans/i.test(f) ? "serif" : "sans-serif");
  /** Fonts offered in the font menu: common to Word, Pages and Google Docs. */
  const FONTS = ["Arial", "Calibri", "Cambria", "Georgia", "Garamond", "Times New Roman", "Verdana", "Trebuchet MS", "Courier New"];
  const quoteFont = (f) => (/^[\p{L}\p{N}_-]+$/u.test(f) ? f : `'${f.replace(/'/g, "")}'`);
  /** The style attribute of a styled run (class ed-doc-st), in a fixed order so equal runs compare equal. */
  function runCss(m) {
    const p = [];
    if (m.fg) p.push(`color: ${m.fg}`);
    if (m.bg) p.push(`background-color: ${m.bg}`);
    if (m.ff) p.push(`font-family: ${quoteFont(m.ff)}, ${fontFallback(m.ff)}`);
    if (m.fs) p.push(`font-size: ${m.fs}pt`);
    return p.join("; ");
  }
  /** Style of a styled run read back from its style attribute. */
  function runMarks(style) {
    const m = {};
    for (const [k, v] of rawDecls(style)) {
      if (k === "color") m.fg = textColor(v) || undefined;
      else if (k === "background-color" || k === "background") m.bg = markColor(v) || undefined;
      else if (k === "font-family") m.ff = cssFont(v) || undefined;
      else if (k === "font-size") m.fs = cssSizePt(v) || undefined;
    }
    for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k];
    return m;
  }
  /** Paragraph look kept from a block: line spacing (a multiple) and left indent (points). */
  function paraLook(n) {
    const o = {};
    for (const [k, v] of decls(styleOf(n))) {
      if (k === "line-height") { const x = /^([\d.]+)(%)?$/.exec(v); if (x) { const lh = x[2] ? Number(x[1]) / 100 : Number(x[1]); if (lh >= 0.8 && lh <= 4) o.lh = Math.round(lh * 100) / 100; } }
      else if (k === "margin-left" || k === "padding-left") { const px = lengthPx(v); if (px !== null && px > 4) o.ind = clamp(Math.round((px * 0.75) / 18) * 18, 0, 288); }
    }
    if (o.ind === 0) delete o.ind;
    if (o.lh === 1.6) delete o.lh; // the page's own spacing
    return o;
  }
  function applyLook(b, look) {
    if (!look) return b;
    if (look.lh) b.style.lineHeight = String(look.lh);
    if (look.ind) b.style.marginLeft = `${look.ind}pt`;
    return b;
  }

  /** A link target we allow: http(s), mailto or an in-document #anchor. Tracking parameters and Google's redirect wrapper are removed. */
  function safeHref(raw) {
    if (!raw) return null;
    const v = String(raw).replace(/[\u0000- \u007f-\u009f]+/g, "");
    if (!v) return null;
    if (v.startsWith("#")) return v.length > 1 && v.length < 512 ? v : null;
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(v);
    if (!m) return null;
    const scheme = m[1].toLowerCase();
    if (scheme === "mailto") return v.length < 2048 ? v : null;
    if (scheme !== "http" && scheme !== "https") return null;
    try {
      let u = new URL(v);
      if (/^(www\.)?google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/url") {
        const q = u.searchParams.get("q") || u.searchParams.get("url");
        if (q && /^https?:/i.test(q)) u = new URL(q);
      }
      for (const k of [...u.searchParams.keys()]) if (/^(utm_[a-z_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|yclid|mc_cid|mc_eid|_hsenc|_hsmi|igshid|si|ref_src|spm)$/i.test(k)) u.searchParams.delete(k);
      const href = u.href;
      return href.length < 2048 ? href : null;
    } catch { return null; }
  }
  /** What the user typed into the link box, made into a link we allow (adds https:// or mailto:). */
  function userHref(raw) {
    const v = String(raw || "").trim();
    if (!v) return null;
    if (v.startsWith("#")) return safeHref(v);
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return safeHref(v);
    if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(v)) return safeHref(`mailto:${v}`);
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(v)) return safeHref(`https://${v}`);
    return null;
  }

  function makeSanitizer(images) {
    const mk = (t) => document.createElement(t);
    /* Pasted and dropped HTML keeps colours, highlights and the usual marks, but not other apps' fonts, sizes and line spacing,
     * which would leave a document in a dozen fonts. Our own runs (class ed-doc-st, copied from this editor) keep everything. */
    let PASTE = false;
    function pageBreak() { const d = mk("div"); d.className = "ed-doc-pb"; d.setAttribute("contenteditable", "false"); return d; }
    function marksFor(node, tag, base) {
      const m = Object.assign({}, base);
      switch (tag) {
        case "b": case "strong": m.b = true; break;
        case "i": case "em": case "cite": case "dfn": case "var": m.i = true; break;
        case "u": case "ins": if (!m.href) m.u = true; break;
        case "s": case "strike": case "del": m.s = true; break;
        case "code": case "kbd": case "samp": case "tt": m.code = true; break;
        case "sup": m.sup = true; m.sub = false; break;
        case "sub": m.sub = true; m.sup = false; break;
        case "a": { const href = safeHref(node.getAttribute("href")); if (href) { m.href = href; m.u = false; } break; }
        case "mark": m.bg = "#ffff00"; break;
        case "font": {
          const fg = textColor(node.getAttribute("color"));
          if (fg) m.fg = fg; else if (node.hasAttribute("color")) delete m.fg;
          if (PASTE) break;
          const ff = cssFont(node.getAttribute("face"));
          if (ff) m.ff = ff;
          const sz = HTML_FONT_SIZES[parseInt(node.getAttribute("size") || "", 10)];
          if (sz) m.fs = sz;
          break;
        }
        default: break;
      }
      const block = BLOCK_TAGS.has(tag);
      const fontsOk = !PASTE || hasClass(node, /\bed-doc-st\b/);
      for (const [k, v] of rawDecls(styleOf(node))) {
        if (k === "color") { const c = textColor(v); if (c) m.fg = c; else if (cssColor(v)) delete m.fg; }
        else if ((k === "background-color" || k === "background") && !block) { const c = markColor(v); if (c) m.bg = c; else if (cssColor(v)) delete m.bg; }
        else if (k === "font-family" && fontsOk) { const f = cssFont(v); if (f) m.ff = f; }
        else if (k === "font-size" && fontsOk) { const s = cssSizePt(v); if (s) m.fs = s; }
      }
      // Headings, code and links carry their own look: a size or a link colour on them is not run formatting.
      if (/^h[1-6]$/.test(tag)) delete m.fs;
      if (m.code) { delete m.ff; }
      if (m.href && m.fg && /^#(0000ee|0563c1|1155cc|1a0dab|0645ad|1a5fd0)$/.test(m.fg)) delete m.fg;
      for (const [k, v] of decls(styleOf(node))) {
        if (k === "font-weight") { if (/bold|bolder|^[6-9]00/.test(v)) m.b = true; else if (/normal|lighter|^[1-5]00/.test(v)) m.b = false; }
        else if (k === "font-style") { if (/italic|oblique/.test(v)) m.i = true; else if (/normal/.test(v)) m.i = false; }
        else if (k === "text-decoration" || k === "text-decoration-line") {
          if (/underline/.test(v) && !m.href) m.u = true;
          if (/line-through/.test(v)) m.s = true;
          if (/^none/.test(v)) { m.u = false; m.s = false; }
        } else if (k === "vertical-align") { if (/super/.test(v)) { m.sup = true; m.sub = false; } else if (/sub/.test(v)) { m.sub = true; m.sup = false; } else if (/baseline/.test(v)) { m.sup = false; m.sub = false; } }
        else if (k === "font-family" && /monospace|courier|consolas|menlo|monaco|source code/.test(v)) m.code = true;
      }
      return m;
    }
    function wrapMarks(node, m) {
      let n = node;
      const wrap = (t) => { const e = mk(t); e.append(n); n = e; };
      if (m.sub) wrap("sub"); else if (m.sup) wrap("sup");
      if (m.code) wrap("code");
      if (m.s) wrap("s");
      if (m.u) wrap("u");
      if (m.i) wrap("em");
      if (m.b) wrap("strong");
      if (m.fg || m.bg || m.ff || m.fs) { const sp = mk("span"); sp.className = "ed-doc-st"; sp.setAttribute("style", runCss(m)); sp.append(n); n = sp; }
      if (m.href) { const a = mk("a"); a.setAttribute("href", m.href); a.append(n); n = a; }
      return n;
    }
    function lastLeaf(el) { let n = el.lastChild; while (n && n.nodeType === 1 && n.lastChild && n.tagName !== "BR" && n.tagName !== "IMG") n = n.lastChild; return n; }
    function addText(dest, text, marks, W) {
      let t = String(text).replace(/﻿/g, "");
      if (!W.keep) {
        t = t.replace(/[\t\n\r\f ]+/g, " ");
        if (t === " ") {
          const last = lastLeaf(dest);
          if (!last || (last.nodeType === 1 && last.tagName === "BR") || (last.nodeType === 3 && /[ ]$/.test(last.data))) return;
        } else if (t.startsWith(" ")) {
          const last = lastLeaf(dest);
          if (last && last.nodeType === 3 && /[ ]$/.test(last.data)) t = t.slice(1);
        }
      }
      if (!t) return;
      dest.append(wrapMarks(document.createTextNode(t), marks));
    }
    function makeImg(node, marks, W) {
      const src = String(node.getAttribute("src") || "").trim();
      let rec = null;
      if (/^blob:/i.test(src)) rec = images.own(src);
      else if (/^data:/i.test(src)) rec = images.fromDataUrl(src);
      if (!rec) {
        if (/^(https?:|\/\/|ftp:)/i.test(src) || node.getAttribute("srcset")) W.stats.remoteImages++;
        else W.stats.droppedImages++;
        return null;
      }
      const img = mk("img");
      img.setAttribute("src", rec.url);
      img.setAttribute("data-id", rec.id);
      const alt = String(node.getAttribute("alt") || node.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 500);
      img.setAttribute("alt", alt);
      let w = null, hh = null;
      for (const [k, v] of decls(styleOf(node))) { if (k === "width") w = lengthPx(v); if (k === "height") hh = lengthPx(v); }
      if (w === null && /^\s*[\d.]+\s*(px)?\s*$/i.test(node.getAttribute("width") || "")) w = parseFloat(node.getAttribute("width"));
      if (hh === null && /^\s*[\d.]+\s*(px)?\s*$/i.test(node.getAttribute("height") || "")) hh = parseFloat(node.getAttribute("height"));
      if (w && !hh && rec.w && rec.h) hh = (w * rec.h) / rec.w;
      if (w && hh && w >= 4 && hh >= 4) {
        const k = Math.min(1, 4000 / Math.max(w, hh));
        img.setAttribute("width", String(Math.round(w * k)));
        img.setAttribute("height", String(Math.round(hh * k)));
      }
      return marks.href ? wrapMarks(img, { href: marks.href }) : img;
    }
    function fieldChip(kind) {
      const f = mk("span");
      f.className = "oxi-field";
      f.setAttribute("data-field", kind === "page-count" ? "page-count" : "page-number");
      f.setAttribute("contenteditable", "false");
      f.textContent = "#";
      return f;
    }
    function noteChip(text, W) {
      const f = mk("sup");
      f.className = "ed-doc-fn";
      f.setAttribute("contenteditable", "false");
      f.setAttribute("data-note", String(text || "").replace(/\s+/g, " ").trim().slice(0, 4000));
      f.textContent = String(++W.fnN);
      return f;
    }
    /** The note a reference points to, when it is a footnote reference (ours, or the engine's and pandoc's `a.footnote-ref`). */
    function noteOf(node, tag, W) {
      if (tag === "sup" && hasClass(node, /\bed-doc-fn\b/)) return { text: node.getAttribute("data-note") || "" };
      let a = null;
      if (tag === "a") a = node;
      else if (tag === "sup") { const kids = [...node.children]; if (kids.length === 1 && tagOf(kids[0]) === "a" && !/\S/.test([...node.childNodes].filter((c) => c.nodeType === 3).map((c) => c.data).join(""))) a = kids[0]; }
      if (!a || !W.notes.size) return null;
      const id = String(a.getAttribute("href") || "").replace(/^#/, "");
      if (!id || !W.notes.has(id)) return null;
      if (!hasClass(a, /\bfootnote-ref\b/) && !/noteref/.test(a.getAttribute("epub:type") || "") && tag !== "sup" && !hasClass(node.parentNode || node, /\bfootnote-ref\b/)) return null;
      return { text: W.notes.get(id) };
    }
    function inl(node, marks, dest, W) {
      if (++W.count > W.limit) { W.stats.truncated = true; return; }
      if (node.nodeType === 3) { addText(dest, node.data, marks, W); return; }
      if (node.nodeType !== 1) return;
      const tag = tagOf(node);
      if (DROP.has(tag)) { if (tag === "script") W.stats.scripts++; return; }
      if (W.skip.has(node)) return;
      if (isHeaderFooter(node, tag)) { keepHeaderFooter(node, tag, W); return; }
      if (tag === "span" && hasClass(node, /\boxi-field\b/)) { dest.append(fieldChip(node.getAttribute("data-field"))); return; }
      if (tag === "sup" || tag === "a") { const note = noteOf(node, tag, W); if (note) { dest.append(noteChip(note.text, W)); return; } }
      if (tag === "br") {
        if (PB_BEFORE.test(styleOf(node)) || PB_AFTER.test(styleOf(node))) { const p = mk("hr"); PB_MARK.add(p); dest.append(p); return; }
        dest.append(mk("br"));
        return;
      }
      if (tag === "img") { const im = makeImg(node, marks, W); if (im) dest.append(im); return; }
      if (hasClass(node, /\b(ed-doc-pb|page-break)\b/)) { const p = mk("hr"); PB_MARK.add(p); dest.append(p); return; }
      const m = marksFor(node, tag, marks);
      if (BLOCK_TAGS.has(tag) || tag === "pre") {
        const last = lastLeaf(dest);
        if (last && !(last.nodeType === 1 && last.tagName === "BR")) dest.append(mk("br"));
        if (tag === "pre") { addPreText(node, dest, m); return; }
      }
      for (const c of [...node.childNodes]) inl(c, m, dest, W);
    }
    function preText(node) {
      let out = "";
      (function walk(n) {
        for (const c of n.childNodes) {
          if (c.nodeType === 3) out += c.data;
          else if (c.nodeType === 1) {
            const t = tagOf(c);
            if (DROP.has(t)) continue;
            if (t === "br") out += "\n";
            else { if (BLOCK_TAGS.has(t) && out && !out.endsWith("\n")) out += "\n"; walk(c); }
          }
        }
      })(node);
      return out.replace(/\r\n?/g, "\n");
    }
    function addPreText(node, dest, marks) {
      const lines = preText(node).replace(/\n+$/, "").split("\n");
      lines.forEach((ln, i) => { if (i) dest.append(mk("br")); if (ln) dest.append(wrapMarks(document.createTextNode(ln), Object.assign({}, marks, { code: true }))); });
    }
    function mergeAdjacent(el) {
      let c = el.firstChild;
      while (c) {
        const nx = c.nextSibling;
        if (c.nodeType === 1 && nx && nx.nodeType === 1 && c.tagName === nx.tagName && MERGEABLE.has(c.tagName) && (c.tagName !== "A" || c.getAttribute("href") === nx.getAttribute("href")) && (c.tagName !== "SPAN" || (c.className === "ed-doc-st" && nx.className === "ed-doc-st" && c.getAttribute("style") === nx.getAttribute("style"))) && !(c.classList.contains("ed-doc-fn") || nx.classList.contains("ed-doc-fn"))) {
          while (nx.firstChild) c.append(nx.firstChild);
          nx.remove();
          continue;
        }
        if (c.nodeType === 1 && c.firstChild) mergeAdjacent(c);
        c = c.nextSibling;
      }
      el.normalize();
    }
    function trimEdges(el, W) {
      if (W.keep) return;
      // leading spaces
      for (let n = el.firstChild; n;) {
        if (n.nodeType === 3) { n.data = n.data.replace(/^[ ]+/, ""); if (n.data) break; const nx = n.nextSibling; n.remove(); n = nx; continue; }
        if (n.nodeType === 1 && MERGEABLE.has(n.tagName)) { n = n.firstChild || n.nextSibling; continue; }
        break;
      }
      // trailing spaces and line breaks
      for (;;) {
        const last = lastLeaf(el);
        if (!last) break;
        if (last.nodeType === 3) { const d = last.data.replace(/[ ]+$/, ""); if (d === last.data) break; last.data = d; if (d) break; removeUp(last, el); continue; }
        if (last.nodeType === 1 && last.tagName === "BR" && el.textContent.replace(/[\s ]/g, "") + "" !== "" ) { removeUp(last, el); continue; }
        break;
      }
      // empty inline wrappers
      for (const e of [...el.querySelectorAll("a,strong,em,u,s,code,sup:not(.ed-doc-fn),sub,span.ed-doc-st")]) if (!e.firstChild) e.remove();
    }
    function removeUp(n, stop) {
      let p = n.parentNode;
      n.remove();
      while (p && p !== stop && !p.firstChild) { const pp = p.parentNode; p.remove(); p = pp; }
    }
    const isEmptyInline = (el) => !el.querySelector("img") && /^[\s ​]*$/.test(el.textContent);
    function emit(el, out, W) {
      const parts = [];
      let cur = el.cloneNode(false);
      for (const c of [...el.childNodes]) {
        if (c.nodeType === 1 && PB_MARK.has(c)) { parts.push(cur, null); cur = el.cloneNode(false); } else cur.append(c);
      }
      parts.push(cur);
      for (const p of parts) {
        if (p === null) { out.append(pageBreak()); continue; }
        mergeAdjacent(p);
        trimEdges(p, W);
        if (isEmptyInline(p)) {
          if (W.keepEmpty && p.tagName === "P" && parts.length === 1) { p.textContent = ""; p.append(mk("br")); out.append(p); }
          continue;
        }
        out.append(p);
      }
    }
    function newBlock(tag, align, look) {
      const b = mk(tag);
      if (align) b.style.textAlign = align;
      if (look && PASTE && look.lh && ![1, 1.15, 1.5, 2].includes(look.lh)) delete look.lh;
      return applyLook(b, look);
    }
    /** The first page header and footer are kept (W.hf), sanitized like the body; later ones are counted. */
    function keepHeaderFooter(node, tag, W) {
      const key = tag === "header" ? "head" : "foot";
      if (!W.hf || W.hf[key]) { W.stats.headerFooter++; return; }
      const f = document.createDocumentFragment();
      const keepNotes = W.fnN;
      blocks(node, f, { marks: {}, align: "" }, W);
      W.fnN = keepNotes;
      for (const n of f.querySelectorAll ? f.querySelectorAll("sup.ed-doc-fn, .ed-doc-pb") : []) n.remove();
      W.hf[key] = f;
    }
    function isHeaderFooter(node, tag) { return (tag === "header" || tag === "footer") && hasClass(node, /\boxi-(header|footer)\b/); }
    function isBreakEl(node, tag) {
      if (tag === "img" || tag === "table") return false;
      const st = styleOf(node);
      const flagged = hasClass(node, /\b(ed-doc-pb|page-break)\b/) || PB_AFTER.test(st) || (tag !== "br" && PB_BEFORE.test(st));
      if (!flagged) return false;
      return !node.querySelector || (!node.querySelector("img") && !/\S/.test(node.textContent || ""));
    }
    function blocks(src, out, C, W) {
      let para = null;
      const flush = () => { if (para) { emit(para, out, W); para = null; } };
      for (const node of [...src.childNodes]) {
        if (W.count > W.limit) { W.stats.truncated = true; break; }
        if (node.nodeType === 3) {
          if (!para && !/[^\s]/.test(node.data.replace(/ /g, W.keep ? "x" : " "))) continue;
          para = para || newBlock("p", C.align);
          inl(node, C.marks, para, W);
          continue;
        }
        if (node.nodeType !== 1) continue;
        const tag = tagOf(node);
        if (DROP.has(tag)) { if (tag === "script") W.stats.scripts++; continue; }
        if (W.skip.has(node)) continue;
        if (isHeaderFooter(node, tag)) { keepHeaderFooter(node, tag, W); continue; }
        if (isBreakEl(node, tag)) { flush(); out.append(pageBreak()); continue; }
        if (BLOCK_TAGS.has(tag) || (node.querySelector && node.querySelector(BLOCK_SEL))) { flush(); block(node, tag, out, C, W); continue; }
        para = para || newBlock("p", C.align);
        inl(node, C.marks, para, W);
      }
      flush();
    }
    function block(el, tag, out, C, W) {
      if (++W.count > W.limit) { W.stats.truncated = true; return; }
      const st = styleOf(el);
      if (PB_BEFORE.test(st)) out.append(pageBreak());
      const align = alignOf(el) || C.align;
      const marks = marksFor(el, tag, C.marks);
      switch (tag) {
        case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": {
          const hb = newBlock(C.inQuote ? "p" : tag, align, paraLook(el));
          // heading ids are link targets (the table of contents); a paste never brings one in, so ids stay unique
          { const hid = el.getAttribute("id"); if (!PASTE && !C.inQuote && hid && /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,79}$/u.test(hid)) hb.id = hid; }
          for (const c of [...el.childNodes]) inl(c, marks, hb, W);
          emit(hb, out, W);
          break;
        }
        case "p": case "dt": case "dd": case "figcaption": case "caption": case "summary": case "legend": case "address": case "li": {
          const asHead = tag === "p" && hasClass(el, /\bMsoTitle\b/) && !C.inQuote;
          const b = newBlock(asHead ? "h1" : "p", align, C.inQuote ? null : Object.assign(paraLook(el), tag === "li" ? { ind: undefined } : {}));
          for (const c of [...el.childNodes]) inl(c, marks, b, W);
          emit(b, out, W);
          break;
        }
        case "ul": case "ol": case "menu": case "dir": { const L = list(el, 0, W); if (L) out.append(L); break; }
        case "table": { const T = table(el, W); if (T) out.append(T); break; }
        case "pre": case "listing": case "xmp": case "plaintext": {
          const text = preText(el).replace(/\n+$/, "");
          if (!text.trim()) break;
          if (C.inQuote) { const p = mk("p"); addPreText(el, p, marks); out.append(p); break; }
          const pre = mk("pre");
          pre.textContent = text.slice(0, 500000);
          out.append(pre);
          break;
        }
        case "blockquote": {
          if (C.inQuote) { blocks(el, out, Object.assign({}, C, { align, marks }), W); break; }
          const q = mk("blockquote");
          blocks(el, q, Object.assign({}, C, { align, marks, inQuote: true }), W);
          for (const c of [...q.children]) if (!/^(P|UL|OL)$/.test(c.tagName)) c.remove();
          if (q.firstChild) out.append(q);
          break;
        }
        case "hr": out.append(mk("hr")); break;
        default:
          blocks(el, out, Object.assign({}, C, { align, marks }), W);
          break;
      }
      if (PB_AFTER.test(st)) out.append(pageBreak());
    }
    function hasInline(li) { return [...li.childNodes].some((c) => !(c.nodeType === 1 && (c.tagName === "UL" || c.tagName === "OL")) && (c.nodeType !== 3 || /\S/.test(c.data))); }
    function liContent(src, li, depth, W, marks) {
      for (const c of [...src.childNodes]) {
        if (c.nodeType === 3) { inl(c, marks, li, W); continue; }
        if (c.nodeType !== 1) continue;
        const t = tagOf(c);
        if (DROP.has(t)) continue;
        if (t === "ul" || t === "ol") { const sub = list(c, depth + 1, W); if (sub) li.append(sub); continue; }
        if (t === "div" || t === "section" || t === "article") { liContent(c, li, depth, W, marksFor(c, t, marks)); continue; }
        if (BLOCK_TAGS.has(t) || t === "pre") {
          if (hasInline(li) && li.lastChild && !(li.lastChild.nodeType === 1 && li.lastChild.tagName === "BR")) li.append(mk("br"));
          if (t === "pre") addPreText(c, li, marks); else for (const cc of [...c.childNodes]) inl(cc, marksFor(c, t, marks), li, W);
          continue;
        }
        inl(c, marks, li, W);
      }
    }
    function finishLi(li, W) {
      const subs = [...li.childNodes].filter((c) => c.nodeType === 1 && (c.tagName === "UL" || c.tagName === "OL"));
      for (const s of subs) s.remove();
      mergeAdjacent(li);
      trimEdges(li, W);
      for (const c of [...li.childNodes]) if (c.nodeType === 1 && PB_MARK.has(c)) c.remove();
      if (isEmptyInline(li)) { li.textContent = ""; if (!subs.length) li.append(mk("br")); }
      for (const s of subs) li.append(s);
    }
    /** The numbering or bullet style of a list, from list-style-type or the old type attribute; only the kinds every export understands. */
    function listTypeOf(el, tag) {
      const st = el.style && el.style.listStyleType ? el.style.listStyleType.trim().toLowerCase() : "";
      const ty = (el.getAttribute && el.getAttribute("type")) || "";
      let v = st || ({ "1": "decimal", a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman", disc: "disc", circle: "circle", square: "square" })[ty.trim()] || "";
      if (v === "lower-latin") v = "lower-alpha";
      if (v === "upper-latin") v = "upper-alpha";
      const ok = tag === "ol" ? OL_TYPES : UL_TYPES;
      return ok.has(v) ? v : "";
    }
    function list(el, depth, W) {
      const tag = tagOf(el) === "ol" ? "ol" : "ul";
      const L = mk(tag);
      if (tag === "ol") { const st = parseInt(el.getAttribute("start") || "", 10); if (st > 1 && st < 1e6) L.setAttribute("start", String(st)); }
      { const ls = listTypeOf(el, tag); if (ls) L.style.listStyleType = ls; }
      let last = null;
      const addLi = () => { last = mk("li"); L.append(last); return last; };
      for (const c of [...el.childNodes]) {
        if (++W.count > W.limit) { W.stats.truncated = true; break; }
        if (c.nodeType === 3) { if (/\S/.test(c.data)) inl(c, {}, last || addLi(), W); continue; }
        if (c.nodeType !== 1) continue;
        const t = tagOf(c);
        if (DROP.has(t)) continue;
        if (t === "li") { const li = addLi(); const a = alignOf(c); if (a) li.style.textAlign = a; const lk = paraLook(c); if (lk.lh) li.style.lineHeight = String(lk.lh); liContent(c, li, depth, W, marksFor(c, t, {})); continue; }
        if (t === "ul" || t === "ol") {
          if (depth >= 8) { liContent(c, last || addLi(), depth, W, {}); continue; }
          const sub = list(c, depth + 1, W);
          if (sub) (last || addLi()).append(sub);
          continue;
        }
        liContent({ childNodes: [c] }, last || addLi(), depth, W, {});
      }
      for (const li of L.children) finishLi(li, W);
      return L.firstChild ? L : null;
    }
    function cellContent(src, cell, W, marks) {
      for (const c of [...src.childNodes]) {
        if (c.nodeType === 3) { inl(c, marks, cell, W); continue; }
        if (c.nodeType !== 1) continue;
        const t = tagOf(c);
        if (DROP.has(t)) continue;
        if (t === "ul" || t === "ol") {
          let n = 0;
          for (const li of c.querySelectorAll("li")) {
            if (cell.firstChild && !(cell.lastChild.nodeType === 1 && cell.lastChild.tagName === "BR")) cell.append(mk("br"));
            cell.append(document.createTextNode(t === "ol" ? `${++n}. ` : "• "));
            for (const cc of [...li.childNodes]) if (!(cc.nodeType === 1 && /^(ul|ol)$/.test(tagOf(cc)))) inl(cc, marks, cell, W);
          }
          continue;
        }
        if (BLOCK_TAGS.has(t) || t === "pre") {
          if (cell.firstChild && !(cell.lastChild.nodeType === 1 && cell.lastChild.tagName === "BR")) cell.append(mk("br"));
          if (t === "pre") addPreText(c, cell, marks); else cellContent(c, cell, W, marksFor(c, t, marks));
          continue;
        }
        inl(c, marks, cell, W);
      }
    }
    function table(el, W) {
      const rows = [];
      (function collect(n) {
        for (const c of n.children) {
          const t = tagOf(c);
          if (t === "tr") rows.push({ tr: c, head: tagOf(n) === "thead" });
          else if (t === "thead" || t === "tbody" || t === "tfoot") collect(c);
        }
      })(el);
      if (!rows.length) return null;
      if (!rows.some((r) => r.head) && [...rows[0].tr.children].every((c) => tagOf(c) === "th")) rows[0].head = true;
      const T = mk("table");
      // Column widths (points) from <colgroup><col>: the engine writes them and reads them back.
      const widths = [];
      for (const cg of [...el.children].filter((c) => tagOf(c) === "colgroup")) {
        const cols = [...cg.children].filter((c) => tagOf(c) === "col");
        for (const col of (cols.length ? cols : [cg])) {
          let px = null;
          for (const [k, v] of decls(styleOf(col))) if (k === "width") px = lengthPx(v);
          if (px === null && /^\s*[\d.]+\s*(px)?\s*$/.test(col.getAttribute("width") || "")) px = parseFloat(col.getAttribute("width"));
          const span = clamp(parseInt(col.getAttribute("span") || "1", 10) || 1, 1, 100);
          for (let i = 0; i < span && widths.length < 100; i++) widths.push(px);
        }
      }
      if (widths.length && widths.every((w) => w !== null && w >= 8 && w <= 4000)) {
        const cg = mk("colgroup");
        for (const w of widths) { const col = mk("col"); col.style.width = `${Math.round(w * 0.75 * 10) / 10}pt`; cg.append(col); }
        T.append(cg);
      }
      const thead = mk("thead"), tbody = mk("tbody");
      let n = 0;
      for (const r of rows.slice(0, 2000)) {
        const cells = [...r.tr.children].filter((c) => tagOf(c) === "td" || tagOf(c) === "th").slice(0, 100);
        if (!cells.length) continue;
        const tr = mk("tr");
        for (const c of cells) {
          if (++W.count > W.limit) { W.stats.truncated = true; break; }
          const cell = mk(r.head || tagOf(c) === "th" ? "th" : "td");
          const cs = parseInt(c.getAttribute("colspan") || "", 10), rs = parseInt(c.getAttribute("rowspan") || "", 10);
          if (cs > 1 && cs <= 100) cell.setAttribute("colspan", String(cs));
          if (rs > 1 && rs <= 2000) cell.setAttribute("rowspan", String(rs));
          const a = alignOf(c);
          if (a) cell.style.textAlign = a;
          let fill = null;
          for (const [k, v] of decls(styleOf(c))) if (k === "background-color" || k === "background") fill = markColor(v) || fill;
          if (!fill && c.getAttribute("bgcolor")) fill = markColor(c.getAttribute("bgcolor"));
          if (fill) cell.style.backgroundColor = fill;
          cellContent(c, cell, W, marksFor(c, tagOf(c), {}));
          mergeAdjacent(cell);
          trimEdges(cell, W);
          for (const x of [...cell.childNodes]) if (x.nodeType === 1 && PB_MARK.has(x)) x.remove();
          if (isEmptyInline(cell)) { cell.textContent = ""; cell.append(mk("br")); }
          tr.append(cell);
        }
        (r.head ? thead : tbody).append(tr);
        n++;
      }
      if (!n) return null;
      if (thead.firstChild) T.append(thead);
      if (tbody.firstChild) T.append(tbody);
      return T;
    }
    /** Word's HTML marks list paragraphs with `mso-list: l0 level2` and a literal bullet/number in a
     *  `mso-list: Ignore` span. Rebuild real nested lists from them. */
    function wordLists(doc) {
      const all = [...doc.querySelectorAll("p, h1, h2, h3, h4, h5, h6, div")].filter((p) => /mso-list\s*:\s*l\d+/i.test(styleOf(p)));
      if (!all.length) return;
      const set = new Set(all);
      const done = new Set();
      for (const first of all) {
        if (done.has(first)) continue;
        const run = [first];
        done.add(first);
        let nx = first.nextElementSibling;
        while (nx && set.has(nx)) { run.push(nx); done.add(nx); nx = nx.nextElementSibling; }
        const holder = doc.createElement("div");
        first.before(holder);
        let stack = [];
        for (const p of run) {
          const st = styleOf(p);
          const level = clamp(parseInt((/level(\d+)/i.exec(st) || [0, "1"])[1], 10) || 1, 1, 9);
          const id = (/mso-list\s*:\s*(l\d+)/i.exec(st) || [0, ""])[1];
          const ign = p.querySelector('[style*="mso-list:ignore" i], [style*="mso-list: ignore" i]');
          let marker = ign ? ign.textContent.replace(/[\s ]+/g, "") : "";
          if (ign) ign.remove();
          else marker = takeSupportListsMarker(p);
          const ordered = /^\(?([0-9]{1,4}|[a-z]|[ivxlcdm]{1,6})[.)]$/i.test(marker);
          while (stack.length && stack[stack.length - 1].level > level) stack.pop();
          let top = stack[stack.length - 1];
          // a different Word list, or bullets switching to numbers at the same level, starts a new list
          if (top && top.level === level && (top.id !== id || (top.list.tagName === "OL") !== ordered)) {
            stack.pop();
            if (level === 1) stack = [];
            top = stack[stack.length - 1];
          }
          if (!top || top.level < level) {
            const L = doc.createElement(ordered ? "ol" : "ul");
            if (top) { let li = top.list.lastElementChild; if (!li) { li = doc.createElement("li"); top.list.append(li); } li.append(L); } else holder.append(L);
            top = { level, list: L, id };
            stack.push(top);
          }
          const li = doc.createElement("li");
          while (p.firstChild) li.append(p.firstChild);
          top.list.append(li);
          p.remove();
        }
      }
    }
    /** Word's older clipboard HTML puts the bullet between <![if !supportLists]> and <![endif]>, which parse as comments. */
    function takeSupportListsMarker(p) {
      const w = p.ownerDocument.createTreeWalker(p, 128 /* comments */);
      for (let c = w.nextNode(); c; c = w.nextNode()) {
        if (!/^\[if !supportLists\]$/i.test(c.data.trim())) continue;
        let text = "";
        let n = c.nextSibling;
        while (n && !(n.nodeType === 8 && /^\[endif\]$/i.test(n.data.trim()))) { const nx = n.nextSibling; text += n.textContent || ""; n.remove(); n = nx; }
        if (n) n.remove();
        c.remove();
        return text.replace(/[\s ]+/g, "");
      }
      return "";
    }
    /** Page size and margins (points) from the first @page rule, as the engine writes it. */
    function pageOf(doc) {
      for (const st of doc.querySelectorAll ? doc.querySelectorAll("style") : []) {
        const rule = /@page[^{]*\{([^}]*)\}/i.exec(st.textContent || "");
        if (!rule) continue;
        const out = {};
        for (const [k, v] of decls(rule[1])) {
          const nums = v.split(/\s+/).map((x) => lengthPx(x)).filter((x) => x !== null).map((x) => x * 0.75);
          if (k === "size" && nums.length === 2 && nums.every((x) => x >= 72 && x <= 5000)) { out.w = nums[0]; out.h = nums[1]; }
          else if (k === "size" && /landscape/.test(v)) out.landscape = true;
          else if (k === "margin" && nums.length && nums.every((x) => x >= 0 && x <= 400)) {
            const [t, r = t, b = t, l = r] = nums;
            out.m = [t, r, b, l];
          }
        }
        if (out.w || out.m) return out;
      }
      return null;
    }
    /** Footnote texts by id, and the note blocks to leave out of the body (they come back as footnotes). */
    function collectNotes(doc, W) {
      const refs = [...doc.querySelectorAll("a[href^='#']")].filter((a) => hasClass(a, /\bfootnote-ref\b/) || /noteref/.test(a.getAttribute("epub:type") || "") || (a.parentElement && tagOf(a.parentElement) === "sup" && hasClass(a.parentElement, /\bfootnote-ref\b/)));
      for (const a of refs.slice(0, 5000)) {
        const id = (a.getAttribute("href") || "").slice(1);
        if (!id || W.notes.has(id)) continue;
        let el = null;
        try { el = doc.getElementById(id); } catch { el = null; }
        if (!el || el.contains(a)) continue;
        const c = el.cloneNode(true);
        for (const x of c.querySelectorAll("a.footnote-back, a[role='doc-backlink'], a[href^='#fnref']")) x.remove();
        W.notes.set(id, (c.textContent || "").replace(/[↩︎]/g, "").replace(/\s+/g, " ").trim().slice(0, 4000));
        const box = el.closest("section.footnotes, div.footnotes, aside.footnotes, section[epub\\:type~='footnotes'], aside");
        W.skip.add(box && box !== doc.body ? box : el);
      }
      for (const hr of doc.querySelectorAll("hr.footnotes-sep")) W.skip.add(hr);
    }
    return function sanitize(input, opts) {
      const o = opts || {};
      PASTE = Boolean(o.paste);
      const W = { keep: Boolean(o.keepSpaces), keepEmpty: Boolean(o.keepEmpty), count: 0, limit: o.limit || 400000, notes: new Map(), skip: new WeakSet(), fnN: 0, hf: o.headerFooter === false ? null : { head: null, foot: null }, stats: { remoteImages: 0, droppedImages: 0, scripts: 0, headerFooter: 0, truncated: false } };
      let doc = null, root = input;
      if (typeof input === "string") {
        doc = new DOMParser().parseFromString(String(input).replace(/<base\b[^>]*>/gi, ""), "text/html");
        root = doc.body || doc.documentElement;
        wordLists(doc);
        collectNotes(doc, W);
      }
      const frag = document.createDocumentFragment();
      blocks(root, frag, { marks: {}, align: "" }, W);
      const titleEl = doc && doc.querySelector("title");
      return { frag, stats: W.stats, title: titleEl ? titleEl.textContent.trim().slice(0, 120) : "", page: doc ? pageOf(doc) : null, header: W.hf && W.hf.head, footer: W.hf && W.hf.foot };
    };
  }

  /* ================================================================ the sample document */
  async function sampleImage() {
    const c = document.createElement("canvas");
    c.width = 480; c.height = 240;
    const x = c.getContext("2d");
    const g = x.createLinearGradient(0, 0, 480, 240);
    g.addColorStop(0, "#e0ecff"); g.addColorStop(1, "#f4f8ff");
    x.fillStyle = g; x.fillRect(0, 0, 480, 240);
    const vals = [42, 64, 51, 88, 73, 96];
    const cols = ["#2563eb", "#3b82f6", "#60a5fa", "#2563eb", "#3b82f6", "#1d4ed8"];
    x.strokeStyle = "#c7d2fe"; x.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { x.beginPath(); x.moveTo(40, 30 + i * 45); x.lineTo(450, 30 + i * 45); x.stroke(); }
    vals.forEach((v, i) => { const bh = v * 1.8; x.fillStyle = cols[i]; x.fillRect(60 + i * 64, 210 - bh, 40, bh); });
    x.fillStyle = "#1e293b"; x.font = "600 16px system-ui, sans-serif"; x.fillText("Monthly readers", 40, 22);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    return blob;
  }
  /** Starting points. Placeholder text says what goes where; headings carry ids so the report's contents link to them. */
  const TEMPLATES = [
    { id: "letter", label: "Letter", sub: "Addresses, date, greeting and sign-off", name: "Letter" },
    { id: "resume", label: "Résumé", sub: "Experience, education and skills", name: "Résumé" },
    { id: "report", label: "Report", sub: "Title, linked contents, sections and a table", name: "Report" },
  ];
  function templateHtml(id) {
    const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    if (id === "letter") return `<p>Your Name<br>Street address<br>Town and postcode<br>you@example.com · 01234 567890</p>
<p>${today}</p>
<p>Recipient Name<br>Job title<br>Organisation<br>Street address<br>Town and postcode</p>
<p>Dear Recipient Name,</p>
<p>Start with why you are writing, in one or two sentences.</p>
<p>Give the details here: what happened, what you need, and any dates, numbers or references that help the reader act on it.</p>
<p>Finish with what you would like to happen next, and thank the reader for their time.</p>
<p>Yours sincerely,</p>
<p><br></p>
<p>Your Name</p>`;
    if (id === "resume") return `<h1>Your Name</h1>
<p>Town · you@example.com · 01234 567890 · <a href="https://example.com">example.com</a></p>
<h2>Profile</h2>
<p>Two or three sentences on who you are, what you are best at and the kind of role you want next.</p>
<h2>Experience</h2>
<h3>Job title, Organisation</h3>
<p><em>Month Year – Present · Town</em></p>
<ul><li>A result you are proud of, with a number: cut response times by 30%.</li><li>Something you built, led or improved, and what changed because of it.</li><li>A skill this job proves, shown through what you did.</li></ul>
<h3>Job title, Organisation</h3>
<p><em>Month Year – Month Year · Town</em></p>
<ul><li>A result with a number.</li><li>A responsibility that matters for the job you want.</li></ul>
<h2>Education</h2>
<h3>Qualification, School or university</h3>
<p><em>Year – Year</em></p>
<h2>Skills</h2>
<p>Skill one · Skill two · Skill three · Language (level)</p>`;
    return `<h1>Report title</h1>
<p><em>Prepared by Your Name · ${today}</em></p>
<p><strong>Contents</strong></p>
<p><a href="#summary">Summary</a></p>
<p><a href="#background">Background</a></p>
<p><a href="#findings">Findings</a></p>
<p style="margin-left:18pt"><a href="#finding-one">Finding one</a></p>
<p style="margin-left:18pt"><a href="#finding-two">Finding two</a></p>
<p><a href="#recommendations">Recommendations</a></p>
<p><a href="#next-steps">Next steps</a></p>
<h2 id="summary">Summary</h2>
<p>The whole report in one paragraph: the question, what you found and what you recommend.</p>
<h2 id="background">Background</h2>
<p>Why this report was written and what it covers. Say where the data came from.</p>
<h2 id="findings">Findings</h2>
<h3 id="finding-one">Finding one</h3>
<p>What you found, with the evidence.</p>
<table><thead><tr><th>Measure</th><th>Before</th><th>After</th></tr></thead><tbody><tr><td>First measure</td><td>0</td><td>0</td></tr><tr><td>Second measure</td><td>0</td><td>0</td></tr></tbody></table>
<h3 id="finding-two">Finding two</h3>
<p>What you found, with the evidence.</p>
<h2 id="recommendations">Recommendations</h2>
<ol><li>The most important thing to do.</li><li>The next thing to do.</li></ol>
<h2 id="next-steps">Next steps</h2>
<p>Who does what, by when. Add headings as you write, then choose Table of contents › Update.</p>`;
  }
  function sampleHtml(imgUrl) {
    return `<h1>Quarterly report</h1>
<p>This sample shows what the editor keeps when you export. It has <strong>bold</strong>, <em>italic</em>, <u>underlined</u> and <s>struck</s> text, <code>inline code</code>, and a <a href="https://example.com/report">link to the full report</a>.</p>
<h2>Highlights</h2>
<ul><li>Readers grew by <strong>18%</strong> since last quarter<ul><li>Most came from search</li><li>Newsletter sign-ups doubled</li></ul></li><li>Pages load in under a second</li></ul>
<h2>Next steps</h2>
<ol><li>Publish the spring guide</li><li>Translate the top ten articles</li><li>Review the numbers in June</li></ol>
<h3>Numbers</h3>
<table><thead><tr><th>Month</th><th>Readers</th><th>Change</th></tr></thead><tbody><tr><td>January</td><td>42,000</td><td>+4%</td></tr><tr><td>February</td><td>51,500</td><td>+23%</td></tr><tr><td>March</td><td>49,800</td><td>−3%</td></tr></tbody></table>
<p style="text-align:center"><img src="${imgUrl}" alt="Bar chart of monthly readers" width="480" height="240"></p>
<blockquote><p>Write the way you talk, then cut it in half.</p></blockquote>
<p>Try typing <code>#</code> and a space at the start of a line for a heading, <code>-</code> and a space for a list, or wrap a word in <code>**</code> to make it bold.</p>`;
  }

  /* ================================================================ selection as text offsets (survives DOM rebuilds) */
  const isAtom = (n) => n.nodeType === 1 && (n.tagName === "IMG" || n.tagName === "BR" || n.tagName === "HR" || (n.classList && (n.classList.contains("ed-doc-pb") || n.classList.contains("ed-doc-fn") || n.classList.contains("oxi-field"))));
  const BLOCK_RE = /^(P|H[1-6]|LI|PRE|TD|TH|BLOCKQUOTE|UL|OL|TABLE|TR|THEAD|TBODY|DIV)$/;
  const isBlockEl = (n) => n.nodeType === 1 && BLOCK_RE.test(n.tagName);
  function offsetOf(root, node, off) {
    let n = 0, done = false;
    (function visit(x) {
      if (x.nodeType === 3) { if (x === node) { n += Math.min(off, x.data.length); done = true; } else n += x.data.length; return; }
      if (x.nodeType !== 1) return;
      if (x !== root && isAtom(x)) { if (x === node) { done = true; return; } n += 1; return; }
      const kids = x.childNodes;
      for (let i = 0; i < kids.length; i++) {
        if (x === node && i === off) { done = true; return; }
        visit(kids[i]);
        if (done) return;
      }
      if (x === node) { done = true; return; }
      if (x !== root && isBlockEl(x)) n += 1;
    })(root);
    return n;
  }
  function pointAt(root, target) {
    let n = 0, res = null;
    (function visit(x) {
      if (res) return;
      if (x.nodeType === 3) { const L = x.data.length; if (target <= n + L) { res = [x, target - n]; return; } n += L; return; }
      if (x.nodeType !== 1) return;
      if (x !== root && isAtom(x)) {
        if (target <= n) { const p = x.parentNode; res = p.isContentEditable || p === root ? [p, [...p.childNodes].indexOf(x)] : [p, 0]; return; }
        n += 1;
        return;
      }
      for (const k of x.childNodes) { visit(k); if (res) return; }
      if (x !== root && isBlockEl(x)) { if (target <= n) { res = [x, x.childNodes.length]; return; } n += 1; }
    })(root);
    return res || [root, root.childNodes.length];
  }

  /* ================================================================ the editor */
  function openEditor(mount, ctx) {
    ctx = ctx || {};
    let disposed = false;
    const cleanups = [];
    const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); cleanups.push(() => t.removeEventListener(ev, fn, o)); };
    const toast = (text, kind) => { try { if (ctx.toast) ctx.toast(text, kind); } catch { /* shell without toast */ } };
    const mk = (t) => document.createElement(t);

    /* ------------------------------------------------ state */
    const S = {
      open: false,
      name: "Untitled document",
      page: store.get("oxi.doced.page", "a4"),
      pw: 595.3, ph: 841.9, landscape: false, margins: [72, 72, 72, 72],
      hf: { head: "", foot: "" },
      panel: store.get("oxi.doced.panel", typeof innerWidth === "number" ? innerWidth >= 1180 : true),
      panelTab: "outline",
      typing: null, typingBefore: null, typeTimer: 0,
      inCmd: false,
      saved: null,
      imgSel: null,
      saveState: "",
      find: { q: "", repl: "", cs: false, ww: false, list: [], cur: -1 },
      internalDrag: false,
    };

    /* ------------------------------------------------ pictures registry */
    const IMGS = new Map(); // id -> {id, blob, url, mime, w, h, persisted}
    const BY_URL = new Map();
    function addImage(blob, mime, w, hh, id) {
      const rec = { id: id || uid("i"), blob, mime, url: URL.createObjectURL(blob), w: w || 0, h: hh || 0, persisted: Boolean(id) };
      IMGS.set(rec.id, rec);
      BY_URL.set(rec.url, rec);
      return rec;
    }
    cleanups.push(() => { for (const r of IMGS.values()) URL.revokeObjectURL(r.url); IMGS.clear(); BY_URL.clear(); });
    const sanitize = makeSanitizer({
      own: (url) => BY_URL.get(url) || null,
      fromDataUrl(src) {
        if (src.length > MAX_IMAGE_BYTES * 1.4) return null;
        const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/is.exec(src);
        if (!m || !/;base64/i.test(m[2])) return null;
        let bytes;
        try { bytes = b64ToBytes(m[3]); } catch { return null; }
        const mime = sniffImage(bytes);
        if (!mime || mime === "image/heic") return null;
        const sz = headerSize(bytes, mime) || {};
        return addImage(new Blob([bytes], { type: mime }), mime, sz.w, sz.h);
      },
    });

    /* ------------------------------------------------ engine progress (bytes while a module downloads, then "Working…") */
    const EP = {
      active: 0, dl: new Map(), meters: new Set(),
      state() {
        if (EP.dl.size) {
          let loaded = 0, total = 0;
          for (const d of EP.dl.values()) { loaded += d.loaded; total += d.total; }
          return { frac: total ? clamp(loaded / total, 0, 1) : null, text: `Downloading the engine: ${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB` };
        }
        return EP.active ? { frac: null, text: "Working…" } : null;
      },
      begin() { EP.active++; EP.emit(); },
      end() { EP.active = Math.max(0, EP.active - 1); if (!EP.active) EP.dl.clear(); EP.emit(); },
      onDownload(e) { if (e.done) EP.dl.delete(e.name); else EP.dl.set(e.name, { loaded: e.loaded, total: Math.max(e.total, e.loaded) }); EP.emit(); },
      emit() { for (const m of [...EP.meters]) { if (!m.el.isConnected && !m.keep) EP.meters.delete(m); else m.paint(EP.state()); } },
      meter(keep) {
        const txt = h("span", { class: "ed-doc-eng-txt" });
        const bar = h("span", { class: "ed-doc-eng-bar", role: "progressbar", "aria-label": "Engine progress", "aria-valuemin": 0, "aria-valuemax": 100 }, h("i"));
        const el = h("div", { class: "ed-doc-eng", role: "status", "aria-live": "polite", hidden: true }, h("span", { class: "ed-doc-spin", "aria-hidden": "true" }), h("span", { class: "ed-doc-eng-body" }, txt, bar));
        const m = {
          el, keep,
          paint(st) {
            el.hidden = !st;
            if (!st) return;
            txt.textContent = st.text;
            bar.classList.toggle("is-indet", st.frac === null);
            if (st.frac === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(Math.round(st.frac * 100)));
            bar.firstChild.style.width = st.frac === null ? "" : `${Math.round(st.frac * 100)}%`;
          },
        };
        EP.meters.add(m);
        m.paint(EP.state());
        return el;
      },
    };
    {
      const B = window.OXI_WASM_BRIDGE;
      if (B && typeof B.onDownloadProgress === "function") cleanups.push(B.onDownloadProgress((e) => EP.onDownload(e)));
    }

    /* ------------------------------------------------ the engine: decode a file to HTML, encode HTML to a format */
    const ENGINE_FMT = { docx: "docx", odt: "odt", rtf: "rtf", md: "markdown", markdown: "markdown", epub: "epub", html: "html", htm: "html", xhtml: "html", txt: "txt", text: "txt" };
    async function engineConvert(bytes, inName, outFmt, o) {
      const opt = o || {};
      const B = window.OXI_WASM_BRIDGE;
      if (!B) throw Object.assign(new Error("The in-browser engine is not available on this page."), { code: "E-BROWSER" });
      const manifest = await B.loadManifest();
      const inFmt = B.formatOf(manifest, inName);
      const tools = [`office.decode.${inFmt}`, `office.encode.${outFmt}`];
      const mod = B.pickModule(manifest, { tools });
      if (!mod) throw Object.assign(new Error("This copy of the site does not include the engine module for that format."), { code: "E-SITE-MODULE" });
      EP.begin();
      try {
        const { client } = await B.getClient();
        if (opt.cancelled && opt.cancelled()) throw Object.assign(new Error("Cancelled"), { code: "E-CANCELLED" });
        const handle = client.run({ format: outFmt }, [{ name: inName, data: bytes.slice().buffer }], {
          module: mod.name,
          onEvent: (ev) => {
            if (ev.event === "warning" && opt.warnings) opt.warnings.push(ev.message || ev.code);
            if (ev.event === "progress" && opt.onProgress && ev.total) opt.onProgress(Number(ev.done) / Number(ev.total));
          },
        });
        if (opt.setCancel) opt.setCancel(() => handle.cancel());
        const res = await handle.result;
        const out = (res.outputs || []).find((x) => x.data && (x.data.byteLength || x.data.length));
        if (!out) {
          const f = (res.summary && res.summary.failures && res.summary.failures[0]) || {};
          throw Object.assign(new Error(f.message || "The engine returned no file."), { code: f.code || "E-SITE-EMPTY", hint: f.hint });
        }
        return new Uint8Array(out.data);
      } finally { EP.end(); }
    }
    const errInfo = (e) => {
      const code = (e && e.code) || "E-BROWSER";
      let msg = (e && e.message) || String(e);
      // The engine's own wording ("not a valid ZIP container…") goes to the console; people get a plain sentence and the code.
      if (/CORRUPT|TRUNCATED|PARSE|-NOT-|INVALID|MALFORMED/.test(code)) { console.info(`[doc editor] ${code}: ${msg}`); msg = "This file could not be read. It looks damaged, or it is not really the kind of file its name says."; }
      else if (/^E-LIMIT/.test(code)) msg = `This document is too large to open here. ${msg}`;
      return { code, message: msg, hint: e && e.hint };
    };

    /* ================================================================ interface */
    const root = h("div", { class: "ed-doc", "data-empty": "true", "data-page": S.page });
    const iconBtn = (icon, label, onClick, cls) => h("button", { type: "button", class: `ed-doc-btn ed-doc-btn--icon${cls ? " " + cls : ""}`, title: label, "aria-label": label, onClick }, ico(icon));
    const goBack = () => {
      if (typeof ctx.close === "function") return ctx.close();
      if (typeof ctx.back === "function") return ctx.back();
      if (history.length > 1) history.back();
    };
    const ui = {};
    ui.name = h("input", { class: "ed-doc-name", type: "text", "aria-label": "Document name", autocomplete: "off", spellcheck: "false", maxlength: "80", onInput: () => { S.name = safeName(ui.name.value) || "Untitled document"; sizeName(); scheduleSave(); }, onChange: () => { if (!ui.name.value.trim()) { S.name = "Untitled document"; ui.name.value = S.name; } }, onKeydown: (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); focusEditor(); } } });
    const sizeName = () => { ui.name.style.width = `${clamp((ui.name.value || "").length + 2, 10, 34)}ch`; };
    ui.meta = h("span", { class: "ed-doc-meta", "aria-live": "polite" });
    ui.panelBtn = iconBtn("panel", "Outline, find and word count", () => togglePanel(), "ed-doc-panelbtn");
    ui.panelBtn.setAttribute("aria-pressed", "false");
    ui.panelBtn.dataset.frPin = ""; // stays in the header on a phone: it is how the outline and find open there
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · panel · open new · help · more · export.
    const FR = window.OXI_EDFRAME;
    ui.frame = FR.create({
      editor: "doc", root, ctx, title: "Document editor", name: ui.name, meta: ui.meta,
      back: { run: goBack },
      undo: { run: () => undo() }, redo: { run: () => redo() },
      extra: [ui.panelBtn], extraLabel: "Panels",
      open: { run: () => pickDocument(), label: "Open a document", cls: "ed-doc-openbtn" },
      newDoc: { run: () => confirmNew(), label: "New document" },
      help: { run: () => openShortcuts(), cls: "ed-doc-helpbtn", touchLabel: "Tips", kbd: `${MOD}/` },
      exportBtn: { run: () => openExport() },
      save: () => { clearTimeout(saveTimer); return saveSession().then(() => !/^Not saved/.test(S.saveState)); },
      keepFocus: true,
    });
    ui.frame.slots.history.classList.add("ed-doc-histgroup");
    ui.undo = ui.frame.undo; ui.redo = ui.frame.redo; ui.openBtn = ui.frame.open; ui.help = ui.frame.help; ui.newBtn = ui.frame.newDoc; ui.exportBtn = ui.frame.exportBtn;
    ui.top = ui.frame.header;

    /* ---- formatting toolbar */
    const TB = {};
    const tbBtn = (id, icon, label, keys, onClick) => {
      const b = h("button", { type: "button", class: "ed-doc-tb", title: keys ? `${label} (${keys})` : label, "aria-label": label, "data-cmd": id, onClick }, ico(icon));
      TB[id] = b;
      return b;
    };
    const sep = () => h("span", { class: "ed-doc-tbsep", "aria-hidden": "true" });
    ui.styleBtn = h("button", { type: "button", class: "ed-doc-tb ed-doc-stylebtn", "aria-haspopup": "menu", "aria-label": "Paragraph style", title: "Paragraph style", "data-cmd": "style", onClick: () => openStyleMenu() }, h("span", { class: "ed-doc-stylelbl", text: "Normal text" }), ico("chevD", 14));
    TB.style = ui.styleBtn;
    ui.tableOps = h("button", { type: "button", class: "ed-doc-tb ed-doc-tb--txt", title: "Table: rows, columns, header", "aria-label": "Table options", "aria-haspopup": "menu", "data-cmd": "tableops", hidden: true, onClick: () => openTableMenu() }, ico("tableEdit"), h("span", { text: "Table" }), ico("chevD", 14));
    TB.tableops = ui.tableOps;
    ui.fontBtn = h("button", { type: "button", class: "ed-doc-tb ed-doc-fontbtn", "aria-haspopup": "menu", "aria-label": "Font", title: "Font", "data-cmd": "font", onClick: () => openFontMenu() }, h("span", { class: "ed-doc-fontlbl", text: "Default" }), ico("chevD", 14));
    TB.font = ui.fontBtn;
    ui.sizeIn = h("input", { type: "text", class: "ed-doc-sizein", inputmode: "decimal", "aria-label": "Font size in points", title: "Font size", autocomplete: "off", spellcheck: "false", maxlength: "4", value: "12" });
    ui.sizeIn.addEventListener("mousedown", () => { S.saved = selOffsets() || S.saved; });
    ui.sizeIn.addEventListener("focus", () => { ui.sizeIn.select(); });
    ui.sizeIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); const v = Math.round(clamp(parseFloat(ui.sizeIn.value) || 12, 6, 96) * 2) / 2; focusEditor(); styleRun("fs", v, "Font size"); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); focusEditor(); refreshToolbar(); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); focusEditor(); bumpSize(e.key === "ArrowUp" ? 1 : -1); setTimeout(() => ui.sizeIn.focus(), 0); }
    });
    ui.sizeGroup = h("span", { class: "ed-doc-size", role: "group", "aria-label": "Font size" },
      tbBtn("sizeDown", "minus", "Smaller text", `${SHIFT}${MOD},`, () => bumpSize(-1)), ui.sizeIn, tbBtn("sizeUp", "plus", "Bigger text", `${SHIFT}${MOD}.`, () => bumpSize(1)));
    const swatchBtn = (id, icon, label, onClick) => { const b = tbBtn(id, icon, label, "", onClick); b.classList.add("ed-doc-tb--swatch"); b.setAttribute("aria-haspopup", "dialog"); b.append(h("i", { class: "ed-doc-swbar", "aria-hidden": "true" })); return b; };
    ui.bar = h("div", { class: "ed-doc-bar", role: "toolbar", "aria-label": "Formatting" },
      ui.styleBtn, sep(),
      tbBtn("bold", "bold", "Bold", `${MOD}B`, () => inlineCmd("bold", "Bold")),
      tbBtn("italic", "italic", "Italic", `${MOD}I`, () => inlineCmd("italic", "Italic")),
      tbBtn("underline", "underline", "Underline", `${MOD}U`, () => inlineCmd("underline", "Underline")),
      swatchBtn("color", "textA", "Text colour", () => openColorPop("fg")),
      swatchBtn("highlight", "marker", "Highlight colour", () => openColorPop("bg")),
      tbBtn("link", "link", "Link", `${MOD}K`, () => openLinkEditor()),
      sep(),
      ui.fontBtn, ui.sizeGroup,
      sep(),
      tbBtn("alignL", "alignL", "Align left", `${SHIFT}${MOD}L`, () => setAlign("")),
      tbBtn("alignC", "alignC", "Center", `${SHIFT}${MOD}E`, () => setAlign("center")),
      tbBtn("alignR", "alignR", "Align right", `${SHIFT}${MOD}R`, () => setAlign("right")),
      tbBtn("alignJ", "alignJ", "Justify", `${SHIFT}${MOD}J`, () => setAlign("justify")),
      tbBtn("spacing", "lineSp", "Line spacing", "", () => openSpacingMenu()),
      sep(),
      tbBtn("ul", "ul", "Bulleted list", `${SHIFT}${MOD}8`, () => toggleList("ul")),
      tbBtn("ol", "ol", "Numbered list", `${SHIFT}${MOD}7`, () => toggleList("ol")),
      tbBtn("liststyle", "listStyle", "List style: numbers, bullets, levels, start", "", () => openListMenu()),
      tbBtn("outdent", "outdent", "Decrease indent", `${MOD}[`, () => listIndent(-1)),
      tbBtn("indent", "indent", "Increase indent", `${MOD}]`, () => listIndent(1)),
      sep(),
      tbBtn("table", "table", "Insert table", "", () => openTablePicker()),
      ui.tableOps,
      tbBtn("image", "image", "Insert picture", "", () => pickImages()),
      tbBtn("footnote", "footnote", "Footnote", `${ALT}${MOD}F`, () => insertFootnote()),
      tbBtn("rule", "rule", "Horizontal line", "", () => insertRule()),
      tbBtn("toc", "toc", "Table of contents", "", () => openTocMenu()),
      tbBtn("pagebreak", "pagebreak", "Page break", `${MOD}Enter`, () => insertPageBreak()),
      sep(),
      tbBtn("strike", "strike", "Strikethrough", `${SHIFT}${MOD}X`, () => inlineCmd("strikeThrough", "Strikethrough")),
      tbBtn("sup", "sup", "Superscript", `${MOD}.`, () => toggleScript("sup")),
      tbBtn("sub", "sub", "Subscript", `${MOD},`, () => toggleScript("sub")),
      tbBtn("code", "code", "Inline code", `${SHIFT}${MOD}C`, () => toggleInlineCode()),
      tbBtn("clear", "clear", "Clear formatting", `${MOD}\\`, () => clearFormatting()),
      sep(),
      tbBtn("pagesetup", "pageSetup", "Page setup", "", () => openPageSetup()),
      tbBtn("headfoot", "headerFooter", "Header, footer and page numbers", "", () => openHeaderFooter("head")),
      h("span", { class: "ed-doc-grow" }),
      tbBtn("find", "search", "Find and replace", `${MOD}F`, () => openFind()));
    // Toolbar buttons never take focus from the page: the selection stays where it was.
    listen(ui.bar, "mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    // The toolbar never scrolls sideways: what does not fit waits in its More menu (DESIGN.md §4.1).
    ui.barFit = FR.fit(ui.bar, { label: "More formatting", cls: "ed-doc-tb", keepFocus: true });
    cleanups.push(() => ui.barFit.destroy());

    /* ---- the page */
    ui.ed = h("div", { class: "ed-doc-content", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Document", spellcheck: "true", translate: "no" });
    const hfBox = (key, label) => {
      const el = h("div", { class: `ed-doc-hf ed-doc-hf--${key}`, role: "button", tabindex: "0", "aria-label": `${label}: click to edit`, title: `${label}: click to edit`, hidden: true, onClick: () => openHeaderFooter(key), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openHeaderFooter(key); } } });
      return el;
    };
    ui.hdr = hfBox("head", "Header");
    ui.ftr = hfBox("foot", "Footer");
    ui.notes = h("div", { class: "ed-doc-notes", hidden: true });
    ui.page = h("div", { class: "ed-doc-page" }, ui.hdr, ui.ed, ui.notes, ui.ftr);
    ui.imgBox = h("div", { class: "ed-doc-imgbox", hidden: true, "aria-hidden": "true" }, h("span", { class: "ed-doc-imgh", title: "Drag to resize" }));
    ui.imgBar = h("div", { class: "ed-doc-imgbar", role: "toolbar", "aria-label": "Picture", hidden: true },
      h("button", { type: "button", class: "ed-doc-chip", onClick: () => sizeImage(0.33), title: "One third of the page width" }, "Small"),
      h("button", { type: "button", class: "ed-doc-chip", onClick: () => sizeImage(0.5), title: "Half the page width" }, "Medium"),
      h("button", { type: "button", class: "ed-doc-chip", onClick: () => sizeImage(1), title: "The full page width" }, "Full width"),
      h("span", { class: "ed-doc-imgalign", role: "group", "aria-label": "Place on the line" },
        ...[["left", "alignL", "Left"], ["center", "alignC", "Centre"], ["right", "alignR", "Right"]].map(([v, icon, name]) =>
          h("button", { type: "button", class: "ed-doc-chip ed-doc-chip--icon", "data-align": v, "aria-pressed": "false", "aria-label": `Picture on the ${name.toLowerCase()}`, title: name === "Centre" ? "Centre the picture" : `Picture on the ${name.toLowerCase()}`, onClick: () => alignImage(v) }, ico(icon, 16)))),
      h("button", { type: "button", class: "ed-doc-chip", onClick: () => editAlt() }, ico("alt", 16), "Alt text"),
      h("button", { type: "button", class: "ed-doc-chip ed-doc-cropbtn", onClick: () => cropImage() }, ico("crop", 16), "Crop"),
      h("button", { type: "button", class: "ed-doc-chip ed-doc-chip--icon", "aria-label": "Delete picture", title: "Delete picture", onClick: () => deleteImage() }, ico("trash", 16)));
    ui.linkBubble = h("div", { class: "ed-doc-linkbub", hidden: true, role: "toolbar", "aria-label": "Link" });
    ui.colLayer = h("div", { class: "ed-doc-collayer", "aria-hidden": "true" });
    ui.sheetWrap = h("div", { class: "ed-doc-sheetwrap" }, ui.page, ui.colLayer, ui.imgBox, ui.imgBar, ui.linkBubble);
    ui.stage = h("main", { class: "ed-doc-stage" }, ui.sheetWrap);
    listen(ui.imgBar, "mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    listen(ui.linkBubble, "mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });

    /* ---- side panel: outline, find and replace, counts */
    ui.tabOutline = h("button", { type: "button", role: "tab", class: "ed-doc-tab", onClick: () => setPanelTab("outline") }, "Outline");
    ui.tabFind = h("button", { type: "button", role: "tab", class: "ed-doc-tab", onClick: () => setPanelTab("find") }, "Find");
    ui.outline = h("nav", { class: "ed-doc-outline", "aria-label": "Document outline" });
    ui.findIn = h("input", { type: "search", class: "ed-doc-input", placeholder: "Find", "aria-label": "Find", autocomplete: "off", spellcheck: "false" });
    ui.replIn = h("input", { type: "text", class: "ed-doc-input", placeholder: "Replace with", "aria-label": "Replace with", autocomplete: "off", spellcheck: "false" });
    ui.findCase = h("input", { type: "checkbox", "aria-label": "Match case" });
    ui.findWord = h("input", { type: "checkbox", "aria-label": "Whole words" });
    ui.findRe = h("input", { type: "checkbox", "aria-label": "Regular expression" });
    ui.findCount = h("span", { class: "ed-doc-findcount", "aria-live": "polite" });
    ui.findPrev = iconBtn("chevU", `Previous match (${SHIFT}Enter)`, () => stepFind(-1));
    ui.findNext = iconBtn("chevD", "Next match (Enter)", () => stepFind(1));
    ui.replOne = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", onClick: () => replaceOne() }, "Replace");
    ui.replAll = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", onClick: () => replaceAll() }, "Replace all");
    ui.findPane = h("div", { class: "ed-doc-findpane", role: "tabpanel" },
      h("div", { class: "ed-doc-findrow" }, ui.findIn, ui.findPrev, ui.findNext),
      h("div", { class: "ed-doc-findmeta" }, ui.findCount),
      h("div", { class: "ed-doc-findrow" }, ui.replIn),
      h("div", { class: "ed-doc-findopts" }, h("label", { class: "ed-doc-check" }, ui.findCase, h("span", { text: "Match case" })), h("label", { class: "ed-doc-check" }, ui.findWord, h("span", { text: "Whole words" })), h("label", { class: "ed-doc-check", title: "Patterns like \\d+ or (\\w+)@(\\w+); use $1, $2 in Replace with" }, ui.findRe, h("span", { text: "Pattern (regex)" }))),
      h("div", { class: "ed-doc-findrow ed-doc-findbtns" }, ui.replOne, ui.replAll));
    ui.outlinePane = h("div", { class: "ed-doc-outlinepane", role: "tabpanel" }, ui.outline);
    ui.stats = h("div", { class: "ed-doc-stats", "aria-live": "polite" });
    ui.side = h("aside", { class: "ed-doc-side", "aria-label": "Outline and find" },
      h("div", { class: "ed-doc-sidehead" }, h("div", { class: "ed-doc-tabs", role: "tablist" }, ui.tabOutline, ui.tabFind), iconBtn("help", TOUCH ? "Tips" : "Keyboard shortcuts", () => openShortcuts(), "ed-doc-sidehelp"), iconBtn("close", "Close panel", () => togglePanel(false), "ed-doc-sideclose")),
      ui.outlinePane, ui.findPane, ui.stats);
    ui.scrim = h("button", { type: "button", class: "ed-doc-scrim", "aria-label": "Close panel", tabindex: "-1", onClick: () => togglePanel(false) });

    /* ---- empty state */
    const docInput = h("input", { type: "file", accept: ".docx,.odt,.rtf,.md,.markdown,.html,.htm,.xhtml,.epub,.txt,.text,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text,text/markdown,text/html,text/plain,application/rtf,application/epub+zip", hidden: true });
    docInput.addEventListener("change", () => { const f = docInput.files && docInput.files[0]; docInput.value = ""; if (f) openFiles([f]); });
    const imgInput = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif", multiple: true, hidden: true });
    imgInput.addEventListener("change", () => { const fs = [...(imgInput.files || [])]; imgInput.value = ""; if (fs.length) insertImageFiles(fs); });
    ui.emptyErr = h("div", { class: "ed-doc-emptyerr", role: "alert", hidden: true });
    ui.empty = h("div", { class: "ed-doc-empty" },
      h("div", { class: "ed-doc-drop", role: "button", tabindex: "0", "aria-label": "Open a document", onClick: () => docInput.click(), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); docInput.click(); } } },
        h("span", { class: "ed-doc-drop-ico" }, ico("fileIn", 30)),
        h("b", { text: "Open a document" }),
        h("span", { class: "ed-doc-drop-sub", text: `${TOUCH ? "Tap to choose a file." : "Drop a file here or click to choose one."} Word (.docx), OpenDocument, RTF, Markdown, HTML, EPUB or text.` }),
        h("span", { class: "ed-doc-drop-sub ed-doc-drop-priv", text: "Everything stays in this tab. Nothing is uploaded." })),
      ui.emptyErr,
      h("div", { class: "ed-doc-empty-actions" },
        h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--primary", onClick: () => newBlank() }, ico("plus", 16), h("span", { text: "New blank document" })),
        h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost", onClick: () => openSample() }, h("span", { text: "Try a sample" }))),
      h("div", { class: "ed-doc-tpls", role: "group", "aria-label": "Start from a template" },
        h("span", { class: "ed-doc-tpls-lbl", text: "Or start from a template" }),
        h("div", { class: "ed-doc-tpls-row" }, TEMPLATES.map((t) => h("button", { type: "button", class: "ed-doc-tpl", "data-tpl": t.id, onClick: () => openTemplate(t.id) }, h("b", { text: t.label }), h("span", { text: t.sub }))))));
    ui.busyText = h("span", { class: "ed-doc-busy-txt" });
    ui.busy = h("div", { class: "ed-doc-busy", hidden: true, role: "status" }, h("div", { class: "ed-doc-busy-card" }, h("span", { class: "ed-doc-spin", "aria-hidden": "true" }), h("div", { class: "ed-doc-busy-body" }, ui.busyText, EP.meter(true))));
    ui.live = h("div", { class: "ed-doc-sr", "aria-live": "polite" });

    ui.body = h("div", { class: "ed-doc-body" }, ui.stage, ui.side, ui.scrim);
    root.append(ui.top, ui.bar, ui.body, ui.empty, ui.busy, ui.live, docInput, imgInput);
    mount.append(root);
    setPage(store.get("oxi.doced.setup", null) || S.page, true);
    const say = (t) => { ui.live.textContent = ""; setTimeout(() => { ui.live.textContent = t; }, 20); };

    const ed = ui.ed;
    try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch { /* old browser */ }
    const inEd = (n) => Boolean(n) && (n === ed || ed.contains(n));
    // Coming back from a toolbar field, popover or dialog: put back the selection the page had when it lost focus
    // (focusing a contenteditable on its own drops the caret at the start).
    const focusEditor = () => { if (!S.open) return; const back = document.activeElement !== ed; ed.focus({ preventScroll: true }); if (back && S.saved) setSelOffsets(S.saved); restoreSaved(); };

    /* ================================================================ selection helpers */
    function curRange() {
      const s = getSelection();
      if (!s || !s.rangeCount) return null;
      const r = s.getRangeAt(0);
      return inEd(r.startContainer) && inEd(r.endContainer) ? r : null;
    }
    function selOffsets() {
      const s = getSelection();
      if (!s || !s.rangeCount || !inEd(s.anchorNode) || !inEd(s.focusNode)) return null;
      return { a: offsetOf(ed, s.anchorNode, s.anchorOffset), f: offsetOf(ed, s.focusNode, s.focusOffset) };
    }
    function setSelOffsets(o) {
      if (!o) return;
      const [an, ao] = pointAt(ed, o.a);
      const [fn, fo] = pointAt(ed, o.f);
      const s = getSelection();
      try { s.setBaseAndExtent(an, ao, fn, fo); } catch { /* detached */ }
    }
    function setCaret(node, off) {
      const s = getSelection();
      try { s.setBaseAndExtent(node, off, node, off); } catch { /* detached */ }
    }
    function caretAtStart(el) {
      if (!el) return;
      let n = el.nodeType === 1 && !el.matches(TEXT_BLOCKS) && el !== ed ? el.querySelector(TEXT_BLOCKS) || el : el;
      if (isAtom(n)) { const p = n.parentNode; setCaret(p, [...p.childNodes].indexOf(n)); return; }
      while (n.firstChild && !isAtom(n.firstChild) && !(n.firstChild.nodeType === 1 && /^(UL|OL)$/.test(n.firstChild.tagName))) n = n.firstChild;
      setCaret(n, 0);
    }
    function caretAtEnd(el) {
      let n = el;
      for (;;) {
        const last = n.lastChild;
        if (!last) break;
        if (last.nodeType === 3) { setCaret(last, last.data.length); return; }
        if (isAtom(last) || /^(UL|OL)$/.test(last.tagName)) { setCaret(n, [...n.childNodes].indexOf(last) + (last.tagName === "BR" ? 0 : 1)); return; }
        n = last;
      }
      setCaret(n, n.childNodes.length);
    }
    function restoreSaved() {
      if (curRange()) return;
      if (S.saved) setSelOffsets(S.saved);
      if (!curRange()) { const last = ed.lastElementChild; if (last) caretAtEnd(last); }
    }
    function ensureRange() {
      if (document.activeElement !== ed) { ed.focus({ preventScroll: true }); if (S.saved) setSelOffsets(S.saved); }
      restoreSaved();
      return curRange();
    }
    /** A bookmark on the selection that survives moving (not recreating) the nodes it points into. */
    function bookmark() {
      const r = curRange();
      if (!r) return null;
      const norm = (c, o) => {
        if (c.nodeType === 3) return [c, o];
        const k = c.childNodes;
        if (k[o] && k[o].nodeType === 3) return [k[o], 0];
        if (o > 0 && k[o - 1] && k[o - 1].nodeType === 3) return [k[o - 1], k[o - 1].data.length];
        return [c, o];
      };
      const [sc, so] = norm(r.startContainer, r.startOffset);
      const [ec, eo] = norm(r.endContainer, r.endOffset);
      return { sc, so, ec, eo, off: selOffsets() };
    }
    const MOVED = new Map();
    function restoreBookmark(bm) {
      if (!bm) return;
      const fix = (c, o) => {
        let n = c;
        while (MOVED.has(n)) n = MOVED.get(n);
        if (n.nodeType === 3 && inEd(n)) return [n, Math.min(o, n.data.length)];
        if (n.nodeType === 1 && inEd(n)) return [n, Math.min(o, n.childNodes.length)];
        return null;
      };
      const a = fix(bm.sc, bm.so), b = fix(bm.ec, bm.eo);
      if (a && b) { try { getSelection().setBaseAndExtent(a[0], a[1], b[0], b[1]); return; } catch { /* fall through */ } }
      if (bm.off) setSelOffsets(bm.off);
    }
    function retag(el, tag) {
      if (el.tagName === tag.toUpperCase()) return el;
      const n = mk(tag);
      const a = el.style && el.style.textAlign;
      if (a && !/^(UL|OL|BLOCKQUOTE|PRE)$/.test(n.tagName)) n.style.textAlign = a;
      if (tag === "ol" && el.getAttribute("start")) n.setAttribute("start", el.getAttribute("start"));
      while (el.firstChild) n.append(el.firstChild);
      el.replaceWith(n);
      MOVED.set(el, n);
      return n;
    }

    /* ---- blocks */
    const TEXT_BLOCKS = "p,h1,h2,h3,h4,h5,h6,pre,li,td,th";
    function blockOf(node) {
      let n = node && node.nodeType === 3 ? node.parentNode : node;
      while (n && n !== ed) { if (n.nodeType === 1 && n.matches(TEXT_BLOCKS)) return n; n = n.parentNode; }
      return null;
    }
    function topOf(node) { let n = node; while (n && n.parentNode !== ed) n = n.parentNode; return n && n.parentNode === ed ? n : null; }
    function selectedBlocks(r) {
      if (!r) return [];
      const b0 = blockOf(r.startContainer);
      if (r.collapsed) return b0 ? [b0] : [];
      const list = [...ed.querySelectorAll(TEXT_BLOCKS)].filter((b) => {
        try { if (!r.intersectsNode(b)) return false; } catch { return false; }
        if (!b.childNodes.length) return true;
        return [...b.childNodes].some((c) => !(c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName)) && r.intersectsNode(c));
      });
      // a range that ends at offset 0 of a block does not select that block
      const endB = blockOf(r.endContainer);
      if (endB && list.length > 1 && r.endOffset === 0 && list[list.length - 1] === endB && textBefore(endB, r.endContainer, r.endOffset) === "") list.pop();
      return list.length ? list : (b0 ? [b0] : []);
    }
    function textBefore(block, node, off) {
      const rr = document.createRange();
      rr.setStart(block, 0);
      try { rr.setEnd(node, off); } catch { return ""; }
      return rr.toString();
    }
    function textAfter(block, node, off) {
      const rr = document.createRange();
      try { rr.setStart(node, off); } catch { return ""; }
      rr.setEnd(block, block.childNodes.length);
      const f = rr.cloneContents();
      for (const l of f.querySelectorAll("ul,ol")) l.remove();
      return f.textContent;
    }
    const isEmptyBlock = (b) => !b.querySelector("img") && /^[\s ​]*$/.test(b.textContent);
    function ensureBr(b) { if (b && !b.firstChild) b.append(mk("br")); }
    function newP() { const p = mk("p"); p.append(mk("br")); return p; }

    /* ================================================================ history */
    const H = { list: [], i: -1 };
    const docMeta = () => JSON.stringify({ hf: S.hf, ps: pageState() });
    function snap(label, before) {
      // the chosen-cells highlight is screen state, not document state: keep it out of history
      const on = [...ed.querySelectorAll(".is-csel")];
      for (const c of on) { c.classList.remove("is-csel"); if (!c.className) c.removeAttribute("class"); }
      const html = ed.innerHTML;
      for (const c of on) c.classList.add("is-csel");
      return { html, meta: docMeta(), sel: selOffsets(), before: before || null, label };
    }
    function histReset(label) { H.list = [snap(label || "Open")]; H.i = 0; S.typing = null; refreshTop(); }
    function push(label, before) {
      const s = snap(label, before);
      const top = H.list[H.i];
      if (top && top.html === s.html && top.meta === s.meta) { top.sel = s.sel; return false; }
      H.list.length = H.i + 1;
      H.list.push(s);
      H.i++;
      if (H.list.length > 200) { H.list.shift(); H.i--; }
      return true;
    }
    function commitTyping() {
      if (!S.typing) return;
      clearTimeout(S.typeTimer);
      const label = S.typing === "delete" ? "Delete" : S.typing === "para" ? "New paragraph" : "Typing";
      const before = S.typingBefore;
      S.typing = null;
      S.typingBefore = null;
      if (push(label, before)) refreshTop();
    }
    function restoreSnap(s, sel) {
      ed.innerHTML = s.html;
      CS.table = CS.a = CS.b = null;
      ed.classList.remove("is-csel-on");
      if (s.meta && s.meta !== docMeta()) {
        try { const m = JSON.parse(s.meta); S.hf = m.hf; setPage(m.ps, true); paintHeaderFooter(); } catch { /* keep */ }
      }
      hideImageUi();
      ed.focus({ preventScroll: true });
      setSelOffsets(sel || s.sel);
      scrollCaretIntoView();
      changed(false);
    }
    function undo() {
      commitTyping();
      if (H.i <= 0) return;
      const from = H.list[H.i];
      H.i--;
      restoreSnap(H.list[H.i], from.before);
      say(`Undid ${from.label.toLowerCase()}`);
      refreshTop();
    }
    function redo() {
      commitTyping();
      if (H.i >= H.list.length - 1) return;
      H.i++;
      restoreSnap(H.list[H.i]);
      say(`Redid ${H.list[H.i].label.toLowerCase()}`);
      refreshTop();
    }
    /** Run one editing command as one undo step. */
    function run(label, fn) {
      if (!S.open) return;
      commitTyping();
      const before = selOffsets() || S.saved;
      S.inCmd = true;
      MOVED.clear();
      let ok;
      try { ok = fn(); } finally { S.inCmd = false; MOVED.clear(); }
      tidy();
      fixSpaces();
      if (ok !== false) { push(label, before); changed(true); }
      refreshTop();
      refreshToolbar();
    }

    /* ---- keep the page to the model after native edits (Chrome adds spans, divs, stray text) */
    function tidy() {
      const needs = () => {
        if (!ed.firstChild) return true;
        for (const c of ed.childNodes) {
          if (c.nodeType === 3) { if (/\S/.test(c.data) || c.data.length) return true; continue; }
          if (c.nodeType !== 1) return true;
          if (!/^(P|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE|HR)$/.test(c.tagName) && !(c.tagName === "DIV" && c.classList.contains("ed-doc-pb"))) return true;
        }
        if (ed.querySelector("span:not(.ed-doc-st):not(.oxi-field), font, div:not(.ed-doc-pb), section, article, b, i, strike, del, ins, center")) return true;
        for (const sp of ed.querySelectorAll("span.ed-doc-st")) if (sp.getAttribute("style") !== runCss(runMarks(sp.getAttribute("style") || "")) || !sp.firstChild) return true;
        const last = ed.lastElementChild;
        return Boolean(last && /^(TABLE|HR)$/.test(last.tagName)) || Boolean(last && last.classList.contains("ed-doc-pb"));
      };
      if (!needs()) return;
      const o = selOffsets();
      const bm = bookmark();
      let run0 = null;
      for (const c of [...ed.childNodes]) {
        if (c.nodeType === 3 && !c.data.length) { c.remove(); continue; }
        if (c.nodeType === 8) { c.remove(); continue; }
        const isBlock = c.nodeType === 1 && (/^(P|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE|HR)$/.test(c.tagName) || c.classList.contains("ed-doc-pb"));
        if (c.nodeType === 1 && c.tagName === "DIV" && !c.classList.contains("ed-doc-pb")) { run0 = null; retag(c, "p"); continue; }
        if (isBlock) { run0 = null; continue; }
        if (c.nodeType === 3 && !/\S/.test(c.data) && !run0) { c.remove(); continue; }
        if (!run0) { run0 = mk("p"); c.before(run0); }
        run0.append(c);
      }
      // inline artifacts: unwrap spans/fonts (their inline styles are not part of the model), canonical tags
      for (const e of [...ed.querySelectorAll("span, font, section, article, center")]) {
        if (!e.isConnected || e.classList.contains("ed-doc-pb") || e.classList.contains("oxi-field")) continue;
        if (e.tagName === "SPAN" && e.className === "ed-doc-st") {
          const css = runCss(runMarks(e.getAttribute("style") || ""));
          if (css && e.firstChild) { if (e.getAttribute("style") !== css) e.setAttribute("style", css); continue; }
        }
        const p = e.parentNode; while (e.firstChild) p.insertBefore(e.firstChild, e); e.remove();
      }
      for (const e of [...ed.querySelectorAll("b")]) retag(e, "strong");
      for (const e of [...ed.querySelectorAll("i")]) retag(e, "em");
      for (const e of [...ed.querySelectorAll("strike, del")]) retag(e, "s");
      for (const e of [...ed.querySelectorAll("ins")]) retag(e, "u");
      for (const e of [...ed.querySelectorAll("li div:not(.ed-doc-pb), td div:not(.ed-doc-pb), th div:not(.ed-doc-pb), blockquote div:not(.ed-doc-pb)")]) {
        if (!e.isConnected) continue;
        if (e.closest("blockquote") && e.parentNode.tagName === "BLOCKQUOTE") { retag(e, "p"); continue; }
        if (e.previousSibling) e.before(mk("br"));
        const p = e.parentNode; while (e.firstChild) p.insertBefore(e.firstChild, e); e.remove();
      }
      if (!ed.firstChild) ed.append(newP());
      const last = ed.lastElementChild;
      if (last && (/^(TABLE|HR)$/.test(last.tagName) || last.classList.contains("ed-doc-pb"))) ed.append(newP());
      for (const b of ed.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,td,th")) if (!b.firstChild) b.append(mk("br"));
      if (bm && bm.sc.isConnected) restoreBookmark(bm); else if (o) setSelOffsets(o);
    }

    /** A no-break space between two words (left by native editing at a former line end) becomes a plain space. Same length, so the selection stays put. */
    function fixSpaces(within) {
      const w = document.createTreeWalker(within || ed, NodeFilter.SHOW_TEXT);
      const blk = (n) => n.parentElement && n.parentElement.closest("p,h1,h2,h3,h4,h5,h6,li,td,th,pre");
      let prev = null;
      for (let n = w.nextNode(); n; prev = n, n = w.nextNode()) {
        if (n.parentElement && n.parentElement.closest("pre")) continue;
        // across nodes: "word\u00a0" + "next"
        if (prev && prev.data.length > 1 && /[^\s]\u00a0$/.test(prev.data) && /^[^\s]/.test(n.data) && blk(prev) === blk(n)) prev.replaceData(prev.data.length - 1, 1, " ");
        if (prev && /^\u00a0[^\s]/.test(n.data) && /[^\s]$/.test(prev.data) && blk(prev) === blk(n)) n.replaceData(0, 1, " ");
        if (!n.data.includes("\u00a0")) continue;
        const d = n.data.replace(/(\S)\u00a0(?=\S)/g, "$1 ");
        if (d !== n.data) for (let i = 0; i < d.length; i++) if (d[i] !== n.data[i]) n.replaceData(i, 1, d[i]);
      }
    }

    /* ================================================================ loading content */
    function setContent(frag) {
      ed.textContent = "";
      ed.append(frag);
      for (const b of ed.querySelectorAll(".ed-doc-pb")) b.setAttribute("contenteditable", "false");
      if (!ed.firstChild) ed.append(newP());
      tidy();
    }
    function load(html, o) {
      const opt = o || {};
      const res = typeof html === "string" ? sanitize(html, { keepEmpty: true }) : html;
      S.open = true;
      S.name = safeName(opt.name || res.title || "Untitled document") || "Untitled document";
      if (opt.page || res.page) setPage(opt.page || res.page, true);
      S.hf = { head: fragHtml(res.header), foot: fragHtml(res.footer) };
      paintHeaderFooter();
      setContent(res.frag);
      renumberNotes();
      hideImageUi();
      root.dataset.empty = "false";
      ui.emptyErr.hidden = true;
      ui.name.value = S.name;
      sizeName();
      ui.stage.scrollTop = 0;
      ed.focus({ preventScroll: true });
      caretAtStart(ed.firstElementChild || ed);
      histReset(opt.label || "Open");
      changed(true, true);
      reportStats(res.stats);
      return res;
    }
    function reportStats(st) {
      if (!st) return;
      const notes = [];
      if (st.remoteImages) notes.push(`${plural(st.remoteImages, "picture")} from the web ${st.remoteImages === 1 ? "was" : "were"} left out (pictures are only kept when they are inside the file)`);
      if (st.droppedImages) notes.push(`${plural(st.droppedImages, "picture")} that could not be read ${st.droppedImages === 1 ? "was" : "were"} left out`);
      if (st.headerFooter) notes.push("only the first page header and footer are kept (first-page and even-page variants are not)");
      if (st.truncated) notes.push("the document is very long and was cut short");
      if (notes.length) toast(`${notes.join("; ").replace(/^./, (c) => c.toUpperCase())}.`, "info");
    }
    function newBlank() {
      clearImages(true);
      load({ frag: (() => { const f = document.createDocumentFragment(); f.append(newP()); return f; })(), stats: null, title: "" }, { name: "Untitled document", label: "New" });
      say("New blank document");
    }
    function openTemplate(id) {
      const t = TEMPLATES.find((x) => x.id === id);
      if (!t) return;
      clearImages(true);
      const res = sanitize(templateHtml(id), { keepEmpty: true });
      load(res, { name: t.name, label: `New ${t.label.toLowerCase()}` });
      say(`${t.label} template opened.`);
    }
    async function openSample() {
      clearImages(true);
      const blob = await sampleImage();
      const rec = addImage(blob, "image/png", 480, 240);
      const res = sanitize(sampleHtml(rec.url), { keepEmpty: true });
      load(res, { name: "Sample report", label: "Open sample" });
      say("Sample opened.");
    }
    function clearImages(all) {
      if (!all) return;
      for (const r of IMGS.values()) URL.revokeObjectURL(r.url);
      IMGS.clear();
      BY_URL.clear();
    }

    /* ---- opening files */
    function extOf(name) { const m = /\.([a-z0-9]+)$/i.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; }
    function pickDocument() { docInput.click(); }
    function pickImages() { if (!S.open) newBlank(); S.saved = selOffsets() || S.saved; imgInput.click(); }
    const isImageFile = (f) => /^image\//.test(f.type || "") || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(f.name || "");
    function openFiles(files) {
      const list = [...files];
      const docs = list.filter((f) => !isImageFile(f));
      const imgs = list.filter(isImageFile);
      if (docs.length) {
        const f = docs[0];
        if (S.open && !isEmptyDoc()) {
          dialog({
            title: `Open ${f.name}?`, cls: "ed-doc-dlg--sm",
            body: h("p", { class: "ed-doc-dlg-text", text: "It replaces the document you are editing, and the undo history. Export first if you want to keep the current one." }),
            actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Open", kind: "primary", onClick: (c) => { c.close(); openFile(f); } }],
          });
        } else openFile(f);
        if (docs.length > 1) toast("Only the first document was opened. The editor works on one document at a time.", "info");
        return;
      }
      if (imgs.length) { if (!S.open) newBlank(); insertImageFiles(imgs); }
    }
    const isEmptyDoc = () => !ed.querySelector("img,table,hr,.ed-doc-pb") && !/\S/.test(ed.textContent);
    async function openFile(file) {
      const ext = extOf(file.name);
      const fmt = ENGINE_FMT[ext];
      const fail = (msg, code) => {
        if (S.open) toast(msg, "err");
        else { ui.emptyErr.hidden = false; ui.emptyErr.textContent = ""; ui.emptyErr.append(h("p", { text: msg }), code ? h("code", { class: "ed-doc-code", text: code }) : null); }
      };
      if (ext === "doc") return fail("Old Word files (.doc) cannot be opened here. Open it in Word or LibreOffice, save it as .docx, then open that.", "E-DOC-OLD-WORD");
      if (ext === "pdf" || file.type === "application/pdf") {
        if (typeof ctx.openTool === "function") { toast("PDFs open in the PDF editor.", "info"); ctx.openTool("pdf-editor", [file]); return; }
        return fail("This editor opens documents, not PDFs. Use the PDF editor for PDFs.", "E-DOC-PDF");
      }
      if (!fmt) return fail(`“${file.name}” is not a document this editor can open. It opens Word (.docx), OpenDocument (.odt), RTF, Markdown, HTML, EPUB and text files.`, "E-DOC-FORMAT");
      if (file.size > 60 * 1024 * 1024) return fail(`“${file.name}” is ${fmtBytes(file.size)}. Documents up to 60 MB can be opened here.`, "E-LIMIT-INPUT");
      ui.busy.hidden = false;
      ui.busyText.textContent = `Opening ${file.name}…`;
      try {
        let html;
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (fmt === "html") html = new TextDecoder().decode(bytes);
        else if (fmt === "txt") html = textToHtml(new TextDecoder().decode(bytes));
        else {
          const out = await engineConvert(bytes, `in.${ext}`, "html");
          html = new TextDecoder().decode(out);
        }
        if (disposed) return;
        clearImages(true);
        const res = sanitize(html, { keepEmpty: true });
        load(res, { name: stemOf(file.name), label: "Open" });
        say(`${file.name} opened.`);
      } catch (e) {
        const info = errInfo(e);
        fail(info.message, info.code);
      } finally {
        ui.busy.hidden = true;
      }
    }
    function textToHtml(text) {
      const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return String(text).replace(/\r\n?/g, "\n").split(/\n/).map((ln) => (ln.trim() ? `<p>${esc(ln)}</p>` : "")).join("");
    }

    /* ================================================================ inline formatting */
    function inlineCmd(cmd, label) {
      if (!S.open) return;
      run(label, () => {
        const r = ensureRange();
        if (!r) return false;
        try { document.execCommand("styleWithCSS", false, false); } catch { /* ignore */ }
        document.execCommand(cmd, false, null);
        return true;
      });
    }
    function splitTextNodes(r) {
      // Split the end first, then the start; splitText moves live range boundaries along with the text.
      if (r.endContainer.nodeType === 3 && r.endOffset > 0 && r.endOffset < r.endContainer.data.length) r.endContainer.splitText(r.endOffset);
      if (r.startContainer.nodeType === 3 && r.startOffset > 0 && r.startOffset < r.startContainer.data.length) {
        const sc = r.startContainer, so = r.startOffset, same = r.endContainer === sc, eo = r.endOffset;
        const t = sc.splitText(so);
        if (r.startContainer !== t) { r.setStart(t, 0); if (same) r.setEnd(t, eo - so); }
      }
      const out = [];
      const w = document.createTreeWalker(r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer.parentNode : r.commonAncestorContainer, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!n.data.length || !inEd(n)) continue;
        const nr = document.createRange();
        nr.selectNodeContents(n);
        if (r.compareBoundaryPoints(Range.START_TO_START, nr) <= 0 && r.compareBoundaryPoints(Range.END_TO_END, nr) >= 0) out.push(n);
      }
      return out;
    }
    function toggleInlineCode() {
      if (!S.open) return;
      const r0 = ensureRange();
      if (!r0) return;
      if (r0.collapsed) {
        const c = r0.startContainer.parentElement && r0.startContainer.parentElement.closest("code");
        if (c && inEd(c)) { run("Inline code off", () => { const bm = bookmark(); unwrap(c); restoreBookmark(bm); }); return; }
        toast("Select some text first, or type it between backticks: `like this`.", "info");
        return;
      }
      run("Inline code", () => {
        const r = curRange();
        if (!r) return false;
        const nodes = splitTextNodes(r).filter((n) => !n.parentElement.closest("pre"));
        if (!nodes.length) return false;
        const allCode = nodes.every((n) => n.parentElement.closest("code"));
        if (allCode) { for (const n of nodes) { const c = n.parentElement.closest("code"); if (c) unwrap(c); } }
        else {
          for (const n of nodes) { if (n.parentElement.closest("code")) continue; const c = mk("code"); n.replaceWith(c); c.append(n); }
          for (const b of new Set(nodes.map((n) => blockOf(n)).filter(Boolean))) mergeCodes(b);
        }
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (first.isConnected && last.isConnected) getSelection().setBaseAndExtent(first, 0, last, last.data.length);
        return true;
      });
    }
    function mergeCodes(b) {
      for (const c of [...b.querySelectorAll("code")]) {
        const nx = c.nextSibling;
        if (nx && nx.nodeType === 1 && nx.tagName === "CODE") { while (nx.firstChild) c.append(nx.firstChild); nx.remove(); }
      }
    }
    function unwrap(el) { const p = el.parentNode; if (!p) return; while (el.firstChild) p.insertBefore(el.firstChild, el); el.remove(); }
    function clearFormatting() {
      if (!S.open) return;
      run("Clear formatting", () => {
        const r = ensureRange();
        if (!r || r.collapsed) return false;
        const nodes = splitTextNodes(r);
        for (const n of nodes) {
          let p = n.parentElement;
          while (p && p !== ed && (/^(STRONG|B|EM|I|U|S|STRIKE|DEL|CODE|SUP|SUB)$/.test(p.tagName) || (p.tagName === "SPAN" && p.className === "ed-doc-st"))) {
            // move the node out of the formatting element, splitting it
            const el = p;
            const after = el.cloneNode(false);
            let sib = n.nextSibling;
            while (sib) { const nx = sib.nextSibling; after.append(sib); sib = nx; }
            el.after(n);
            if (after.firstChild) n.after(after);
            if (!el.firstChild) el.remove();
            p = n.parentElement;
          }
        }
        for (const b of new Set(nodes.map(blockOf).filter(Boolean))) b.normalize();
        return true;
      });
    }

    /* ================================================================ run styles: colour, highlight, font, size */
    /** Moves every sibling around `child` inside `par` into clones of `par` before and after it, so `par` holds only `child`. */
    function splitAround(par, child) {
      const before = par.cloneNode(false), after = par.cloneNode(false);
      while (par.firstChild && par.firstChild !== child) before.append(par.firstChild);
      while (child.nextSibling) after.append(child.nextSibling);
      if (before.firstChild) par.before(before);
      if (after.firstChild) par.after(after);
    }
    /** Splits the elements from `n` up to `anc` so that `anc` holds only the branch leading to `n`. */
    function isolate(n, anc) {
      let node = n;
      while (node.parentNode && node.parentNode !== anc) { const par = node.parentNode; splitAround(par, node); node = par; }
      if (node.parentNode === anc) splitAround(anc, node);
    }
    /** The word around a collapsed caret, or null. */
    function wordAt(r) {
      const n = r.startContainer;
      if (n.nodeType !== 3) return null;
      const t = n.data, re = /[\p{L}\p{N}_'’-]/u;
      let a = r.startOffset, z = r.startOffset;
      while (a > 0 && re.test(t[a - 1])) a--;
      while (z < t.length && re.test(t[z])) z++;
      if (a === z) return null;
      const w = document.createRange();
      w.setStart(n, a); w.setEnd(n, z);
      return w;
    }
    function normalizeRuns(block) {
      if (!block) return;
      for (const sp of [...block.querySelectorAll("span.ed-doc-st span.ed-doc-st")]) {
        // An inner run inside an outer one: the inner one wins, so the outer one is split around it.
        const outer = sp.parentElement.closest("span.ed-doc-st");
        if (!outer || !sp.isConnected) continue;
        const m = Object.assign(runMarks(outer.getAttribute("style")), runMarks(sp.getAttribute("style")));
        isolate(sp, outer);
        outer.setAttribute("style", runCss(m));
        unwrap(sp);
      }
      for (const sp of [...block.querySelectorAll("span.ed-doc-st")]) {
        if (!sp.isConnected) continue;
        const css = runCss(runMarks(sp.getAttribute("style") || ""));
        if (!css || !sp.firstChild) { unwrap(sp); continue; }
        sp.setAttribute("style", css);
        let nx = sp.nextSibling;
        while (nx && nx.nodeType === 1 && nx.tagName === "SPAN" && nx.className === "ed-doc-st" && nx.getAttribute("style") === css) { while (nx.firstChild) sp.append(nx.firstChild); const gone = nx; nx = nx.nextSibling; gone.remove(); }
      }
      block.normalize();
    }
    /** Sets (or with value null, removes) one run style on the selection: fg, bg, ff (font name) or fs (points). A caret applies it to its word. */
    function styleRun(prop, value, label) {
      if (!S.open) return;
      let r0 = ensureRange();
      if (!r0) return;
      if (r0.collapsed) {
        const w = wordAt(r0);
        if (!w) { toast("Select some text first.", "info"); return; }
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(w);
        r0 = w;
      }
      run(label, () => {
        const r = curRange();
        if (!r || r.collapsed) return false;
        const nodes = splitTextNodes(r).filter((n) => n.data.length && !n.parentElement.closest("pre, .oxi-field, .ed-doc-fn") && inEd(n));
        if (!nodes.length) return false;
        for (const n of nodes) {
          const spans = [];
          for (let p = n.parentElement; p && p !== ed; p = p.parentElement) if (p.tagName === "SPAN" && p.className === "ed-doc-st") spans.push(p);
          let m = {};
          let sp = spans[spans.length - 1] || null; // the outermost run
          if (sp) {
            isolate(n, sp);
            for (const x of [...spans].reverse()) Object.assign(m, runMarks(x.getAttribute("style")));
            for (const x of spans) if (x !== sp) unwrap(x);
          } else {
            sp = mk("span"); sp.className = "ed-doc-st"; n.replaceWith(sp); sp.append(n);
          }
          if (value === null || value === undefined || value === "") delete m[prop]; else m[prop] = value;
          const css = runCss(m);
          if (css) sp.setAttribute("style", css); else unwrap(sp);
        }
        for (const b of new Set(nodes.map((n) => blockOf(n)).filter(Boolean))) normalizeRuns(b);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (first.isConnected && last.isConnected) getSelection().setBaseAndExtent(first, 0, last, last.data.length);
        return true;
      });
    }
    /** Look of the text at the caret: colour, highlight, font name and size in points. */
    function runAt(r) {
      const n = r ? (r.startContainer.nodeType === 1 ? r.startContainer.childNodes[r.startOffset] || r.startContainer : r.startContainer.parentElement) : null;
      const el = n && (n.nodeType === 1 ? n : n.parentElement);
      if (!el || !inEd(el)) return null;
      const m = {};
      for (let p = el; p && p !== ed; p = p.parentElement) if (p.tagName === "SPAN" && p.className === "ed-doc-st") for (const [k, v] of Object.entries(runMarks(p.getAttribute("style")))) if (!(k in m)) m[k] = v;
      const cs = getComputedStyle(el);
      m.size = Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2;
      return m;
    }
    const FONT_STEPS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72];
    function bumpSize(dir) {
      const m = runAt(curRange()) || { size: 12 };
      const cur = m.fs || m.size || 12;
      const next = dir > 0 ? FONT_STEPS.find((x) => x > cur + 0.01) || 96 : [...FONT_STEPS].reverse().find((x) => x < cur - 0.01) || 6;
      styleRun("fs", next, dir > 0 ? "Bigger text" : "Smaller text");
    }

    /* ================================================================ paragraph styles */
    const STYLES = [["p", "Normal text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["quote", "Quote"], ["code", "Code block"]];
    function liftLi(li) {
      // nested items move out one level at a time; a top-level item becomes a paragraph
      while (li.parentNode && li.parentNode.parentNode && li.parentNode.parentNode.tagName === "LI") outdentLi(li);
      const L = li.parentNode;
      if (!L || !/^(UL|OL)$/.test(L.tagName)) return li;
      const subs = [...li.children].filter((c) => /^(UL|OL)$/.test(c.tagName));
      const after = [];
      for (let n = li.nextSibling; n; n = n.nextSibling) after.push(n);
      const p = mk("p");
      if (li.style.textAlign) p.style.textAlign = li.style.textAlign;
      for (const c of [...li.childNodes]) if (!subs.includes(c)) p.append(c);
      ensureBr(p);
      let tail = null;
      if (subs.length || after.length) {
        tail = mk(L.tagName.toLowerCase());
        for (const s of subs) for (const it of [...s.children]) tail.append(it);
        for (const n of after) tail.append(n);
      }
      L.after(p);
      if (tail && tail.firstChild) p.after(tail);
      li.remove();
      MOVED.set(li, p);
      if (!L.querySelector("li")) L.remove();
      return p;
    }
    function outdentLi(li) {
      const L = li.parentNode, PL = L && L.parentNode;
      if (!PL || PL.tagName !== "LI") return false;
      const following = [];
      for (let n = li.nextSibling; n; n = n.nextSibling) following.push(n);
      if (following.length) {
        let sub = [...li.children].reverse().find((c) => c.tagName === L.tagName);
        if (!sub) { sub = mk(L.tagName.toLowerCase()); li.append(sub); }
        for (const n of following) sub.append(n);
      }
      PL.after(li);
      if (!L.querySelector("li")) L.remove();
      return true;
    }
    function indentLi(li) {
      const prev = li.previousElementSibling;
      if (!prev || prev.tagName !== "LI") return false;
      let sub = prev.lastElementChild;
      if (!sub || !/^(UL|OL)$/.test(sub.tagName)) { sub = mk(li.parentNode.tagName.toLowerCase()); prev.append(sub); }
      sub.append(li);
      return true;
    }
    function unquote(p) {
      const q = p.parentNode;
      if (!q || q.tagName !== "BLOCKQUOTE") return p;
      const after = [];
      for (let n = p.nextSibling; n; n = n.nextSibling) after.push(n);
      q.after(p);
      if (after.length) { const q2 = mk("blockquote"); for (const n of after) q2.append(n); p.after(q2); }
      if (!q.firstChild) q.remove();
      return p;
    }
    function setBlockType(type) {
      if (!S.open) return;
      const label = (STYLES.find((s) => s[0] === type) || [0, type])[1];
      run(label, () => {
        const r = ensureRange();
        let blocks = selectedBlocks(r).filter((b) => !/^(TD|TH)$/.test(b.tagName));
        if (!blocks.length) { if (blockOf(r && r.startContainer)) toast("Table cells keep normal text. Put headings and quotes outside the table.", "info"); return false; }
        const bm = bookmark();
        blocks = blocks.map((b) => (b.tagName === "LI" ? liftLi(b) : b));
        if (type === "quote") {
          const allQuoted = blocks.every((b) => b.parentNode && b.parentNode.tagName === "BLOCKQUOTE");
          if (allQuoted) { for (const b of blocks) unquote(b); }
          else {
            blocks = blocks.map((b) => (b.tagName === "PRE" ? preToParas(b)[0] : retag(b, "p")));
            const q = mk("blockquote");
            const first = blocks[0];
            const anchor = first.parentNode && first.parentNode.tagName === "BLOCKQUOTE" ? first.parentNode : first;
            anchor.before(q);
            for (const b of blocks) { if (b.parentNode && b.parentNode.tagName === "BLOCKQUOTE" && b.parentNode !== q) { const old = b.parentNode; q.append(b); if (!old.firstChild) old.remove(); } else q.append(b); }
          }
        } else if (type === "code") {
          if (blocks.length === 1 && blocks[0].tagName === "PRE") { preToParas(blocks[0]); }
          else {
            const pre = mk("pre");
            blocks[0].before(pre);
            pre.textContent = blocks.map((b) => blockText(b)).join("\n");
            for (const b of blocks) { const q = b.parentNode; b.remove(); if (q && q.tagName === "BLOCKQUOTE" && !q.firstChild) q.remove(); }
            if (pre.parentNode && pre.parentNode.tagName === "BLOCKQUOTE") { const q = pre.parentNode; unquoteNode(pre, q); }
            restoreBookmark(null);
            caretAtEnd(pre);
            return true;
          }
        } else {
          for (let b of blocks) {
            if (b.tagName === "PRE") { const ps = preToParas(b); if (type !== "p") ps.forEach((p) => retag(p, type)); continue; }
            if (b.parentNode && b.parentNode.tagName === "BLOCKQUOTE") b = unquote(b);
            retag(b, type);
          }
        }
        restoreBookmark(bm);
        return true;
      });
    }
    function unquoteNode(node, q) {
      const after = [];
      for (let n = node.nextSibling; n; n = n.nextSibling) after.push(n);
      q.after(node);
      if (after.length) { const q2 = mk("blockquote"); for (const n of after) q2.append(n); node.after(q2); }
      if (!q.firstChild) q.remove();
    }
    function blockText(b) {
      let s = "";
      (function walk(n) { for (const c of n.childNodes) { if (c.nodeType === 3) s += c.data; else if (c.nodeType === 1) { if (c.tagName === "BR") s += "\n"; else if (!/^(UL|OL)$/.test(c.tagName)) walk(c); } } })(b);
      return s.replace(/\n$/, "");
    }
    function preToParas(pre) {
      const lines = blockText(pre).split("\n");
      const ps = lines.map((ln) => { const p = mk("p"); if (ln) p.textContent = ln; else p.append(mk("br")); return p; });
      pre.after(...ps);
      pre.remove();
      MOVED.set(pre, ps[0]);
      return ps;
    }

    /* ================================================================ lists */
    function toggleList(tag) {
      if (!S.open) return;
      run(tag === "ol" ? "Numbered list" : "Bulleted list", () => {
        const r = ensureRange();
        const blocks = selectedBlocks(r);
        if (!blocks.length) return false;
        if (blocks.some((b) => /^(TD|TH)$/.test(b.tagName))) { toast("Lists cannot go inside table cells.", "info"); return false; }
        const bm = bookmark();
        const lis = blocks.filter((b) => b.tagName === "LI");
        const T = tag.toUpperCase();
        if (lis.length === blocks.length && lis.every((li) => li.parentNode.tagName === T)) {
          for (const li of lis) liftLi(li);
        } else if (lis.length === blocks.length) {
          for (const L of new Set(lis.map((li) => li.parentNode))) retag(L, tag);
        } else {
          for (const L of new Set(lis.map((li) => li.parentNode))) if (L.tagName !== T) retag(L, tag);
          let cur = null;
          for (const b of blocks) {
            if (b.tagName === "LI") { cur = null; continue; }
            const parts = b.tagName === "PRE" ? preToParas(b) : [b];
            for (const p of parts) {
              const prev = p.previousElementSibling;
              if (!cur || prev !== cur) {
                if (prev && prev.tagName === T && !cur) cur = prev;
                else { cur = mk(tag); p.before(cur); }
              }
              const li = mk("li");
              if (p.style && p.style.textAlign) li.style.textAlign = p.style.textAlign;
              while (p.firstChild) li.append(p.firstChild);
              ensureBr(li);
              cur.append(li);
              p.remove();
              MOVED.set(p, li);
            }
            const nx = cur && cur.nextElementSibling;
            if (nx && nx.tagName === T) { while (nx.firstChild) cur.append(nx.firstChild); nx.remove(); }
          }
        }
        restoreBookmark(bm);
        return true;
      });
    }
    function listIndent(dir) {
      if (!S.open) return;
      const r = ensureRange();
      const lis = selectedBlocks(r).filter((b) => b.tagName === "LI");
      if (!lis.length) {
        const paras = selectedBlocks(r).filter((b) => /^(P|H[1-6])$/.test(b.tagName) && b.parentNode === ed);
        if (!paras.length) { toast("Indent works on paragraphs and list items.", "info"); return; }
        run(dir > 0 ? "Indent" : "Outdent", () => {
          let did = false;
          for (const b of paras) {
            const cur = parseFloat(b.style.marginLeft) || 0;
            const next = clamp(Math.round((cur + dir * 36) / 36) * 36, 0, 288);
            if (next === cur) continue;
            b.style.marginLeft = next ? `${next}pt` : "";
            if (!b.getAttribute("style")) b.removeAttribute("style");
            did = true;
          }
          return did;
        });
        return;
      }
      run(dir > 0 ? "Indent" : "Outdent", () => {
        const bm = bookmark();
        let did = false;
        if (dir > 0) { for (const li of lis) did = indentLi(li) || did; }
        else for (const li of [...lis].reverse()) { if (li.parentNode.parentNode && li.parentNode.parentNode.tagName === "LI") did = outdentLi(li) || did; else { liftLi(li); did = true; } }
        restoreBookmark(bm);
        return did;
      });
    }

    /* ---- list styles: numbering format, bullet shape, multi-level presets, start number */
    const LIST_KINDS = [
      ["ol", "decimal", "1. 2. 3."], ["ol", "lower-alpha", "a. b. c."], ["ol", "upper-alpha", "A. B. C."],
      ["ol", "lower-roman", "i. ii. iii."], ["ol", "upper-roman", "I. II. III."], ["ol", "decimal-leading-zero", "01. 02. 03."],
      ["ul", "disc", "● Filled dots"], ["ul", "circle", "○ Hollow dots"], ["ul", "square", "■ Squares"],
    ];
    const LIST_PRESETS = { outline: ["decimal", "lower-alpha", "lower-roman"], legal: ["upper-roman", "upper-alpha", "decimal", "lower-alpha", "lower-roman"] };
    /** The default look of a list at its depth, as the page draws it (doc.css: ol ol is a., ol ol ol is i.; ul ul is ○, ul ul ul is ■). */
    function defaultListType(L) {
      let n = 0;
      for (let p = L.parentElement; p; p = p.parentElement) if (p.tagName === L.tagName) n++;
      return L.tagName === "OL" ? ["decimal", "lower-alpha", "lower-roman"][Math.min(n, 2)] : ["disc", "circle", "square"][Math.min(n, 2)];
    }
    const listTypeNow = (L) => (L.style.listStyleType || defaultListType(L));
    function caretList() {
      const r = curRange();
      if (!r || !ed.contains(r.startContainer)) return null;
      const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
      const L = n && n.closest("ul,ol");
      return L && ed.contains(L) ? L : null;
    }
    function openListMenu() {
      if (!S.open || toggled(TB.liststyle)) return;
      S.saved = selOffsets() || S.saved;
      const L = caretList();
      const cur = L ? listTypeNow(L) : "";
      const item = ([tag, v, label]) => menuItem(label, () => setListType(tag, v), { icon: L && L.tagName.toLowerCase() === tag && cur === v ? "check" : null, cls: `ed-doc-mi-list ed-doc-mi-list--${v}` });
      const menu = h("div", { class: "ed-doc-menu ed-doc-listmenu", role: "menu" },
        h("div", { class: "ed-doc-menuhead", text: "Numbers" }), h("div", { class: "ed-doc-listgrid" }, LIST_KINDS.filter((k) => k[0] === "ol").map(item)),
        h("div", { class: "ed-doc-menuhead", text: "Bullets" }), h("div", { class: "ed-doc-listgrid" }, LIST_KINDS.filter((k) => k[0] === "ul").map(item)),
        h("div", { class: "ed-doc-menuhead", text: "Levels" }),
        menuItem("1. › a. › i.  Outline", () => setListPreset("outline"), { cls: "ed-doc-mi-list--outline" }),
        menuItem("I. › A. › 1. › a.  Legal", () => setListPreset("legal"), { cls: "ed-doc-mi-list--legal" }),
        h("hr", { class: "ed-doc-menusep" }),
        menuItem(L && L.tagName === "OL" && Number(L.getAttribute("start")) > 1 ? `Start at ${L.getAttribute("start")}…` : "Start at…", () => askListStart(), { disabled: !(L && L.tagName === "OL"), cls: "ed-doc-mi-list--start" }));
      menuKeys(menu);
      openPop(TB.liststyle, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    /** Lists the selection touches (innermost first), or none. */
    function selectedLists() {
      const r = ensureRange();
      if (!r) return [];
      const lists = new Set(selectedBlocks(r).filter((b) => b.tagName === "LI").map((li) => li.parentElement));
      const L = caretList();
      if (L) lists.add(L);
      return [...lists].filter((x) => x && ed.contains(x));
    }
    function setListType(tag, v) {
      if (!S.open) return;
      if (!selectedLists().length) { toggleList(tag); if (!selectedLists().length) return; }
      const label = (LIST_KINDS.find((k) => k[1] === v) || [0, 0, v])[2];
      run(`List style ${label}`, () => {
        const bm = bookmark();
        let did = false;
        for (let L of selectedLists()) {
          if (L.tagName.toLowerCase() !== tag) { if (tag === "ul") L.removeAttribute("start"); L = retag(L, tag); }
          L.style.listStyleType = v === defaultListType(L) ? "" : v;
          if (!L.getAttribute("style")) L.removeAttribute("style");
          did = true;
        }
        restoreBookmark(bm);
        return did;
      });
    }
    function setListPreset(name) {
      if (!S.open) return;
      if (!selectedLists().length) { toggleList("ol"); if (!selectedLists().length) return; }
      const seq = LIST_PRESETS[name];
      run(name === "legal" ? "Legal numbering" : "Outline numbering", () => {
        const bm = bookmark();
        // the whole list tree: from the outermost list around the selection down
        const roots = new Set();
        for (const L of selectedLists()) { let top = L; for (let p = L.parentElement; p && p !== ed; p = p.parentElement) if (/^(UL|OL)$/.test(p.tagName)) top = p; roots.add(top); }
        for (let root of roots) {
          if (root.tagName !== "OL") root = retag(root, "ol");
          const walk = (L, d) => {
            if (L.tagName !== "OL") L = retag(L, "ol");
            const v = seq[d % seq.length];
            L.style.listStyleType = v === defaultListType(L) ? "" : v;
            if (!L.getAttribute("style")) L.removeAttribute("style");
            for (const li of L.children) for (const sub of [...li.children]) if (/^(UL|OL)$/.test(sub.tagName)) walk(sub, d + 1);
          };
          walk(root, 0);
        }
        restoreBookmark(bm);
        return roots.size > 0;
      });
    }
    function askListStart() {
      const L = caretList();
      if (!L || L.tagName !== "OL") return;
      const inp = h("input", { type: "number", class: "ed-doc-input", min: "1", max: "99999", step: "1", "aria-label": "First number", value: L.getAttribute("start") || "1" });
      const save = (c) => {
        const n = Math.round(Number(inp.value));
        if (!(n >= 1 && n <= 99999)) { inp.setCustomValidity("A whole number from 1 to 99,999"); inp.reportValidity(); return; }
        c.close();
        run(`Start at ${n}`, () => { if (!L.isConnected) return false; if (n > 1) L.setAttribute("start", String(n)); else L.removeAttribute("start"); return true; });
      };
      inp.addEventListener("input", () => inp.setCustomValidity(""));
      const ctl = dialog({
        title: "Start numbering at", cls: "ed-doc-dlg--sm",
        body: h("div", { class: "ed-doc-form" }, h("label", { class: "ed-doc-fld" }, h("span", { text: "First number" }), inp)),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Save", kind: "primary", onClick: save }],
        onClose: () => focusEditor(),
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(ctl); } });
      setTimeout(() => { inp.focus(); inp.select(); }, 0);
    }

    /* ================================================================ alignment */
    function setAlign(a) {
      if (!S.open) return;
      run(a ? `Align ${a}` : "Align left", () => {
        const r = ensureRange();
        const blocks = selectedBlocks(r).filter((b) => b.tagName !== "PRE");
        if (!blocks.length) return false;
        for (const b of blocks) { b.style.textAlign = a; if (!b.getAttribute("style")) b.removeAttribute("style"); }
        return true;
      });
    }

    /* ================================================================ blocks: rule, page break, table */
    function splitAtCaret(r) {
      const b = blockOf(r.startContainer);
      const top = topOf(r.startContainer);
      const target = b && (b.parentNode === ed || (b.parentNode && b.parentNode.tagName === "BLOCKQUOTE")) && !/^(LI|TD|TH)$/.test(b.tagName) ? b : top;
      if (!target) return { before: ed.lastElementChild, after: null };
      if (target !== b || target.tagName === "PRE") return { before: target, after: null };
      if (isEmptyBlock(target)) return { before: target, after: null, empty: true };
      if (textBefore(target, r.startContainer, r.startOffset) === "" && !blockHasImgBefore(target, r)) return { before: null, after: target };
      if (textAfter(target, r.startContainer, r.startOffset) === "") return { before: target, after: null };
      const tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(target, target.childNodes.length);
      const frag = tail.extractContents();
      const nb = target.cloneNode(false);
      nb.append(frag);
      target.after(nb);
      ensureBr(target); ensureBr(nb);
      return { before: target, after: nb };
    }
    function insertBlock(node, label) {
      if (!S.open) return;
      run(label, () => {
        const r = ensureRange();
        if (!r) return false;
        if (!r.collapsed) { r.collapse(false); }
        const sp = splitAtCaret(r);
        let host = sp.before || sp.after;
        // inside a quote the new block goes after the quote
        if (host && host.parentNode && host.parentNode.tagName === "BLOCKQUOTE" && !(node.tagName === "P")) {
          const q = host.parentNode;
          if (sp.before && sp.after) { const q2 = mk("blockquote"); let n = sp.after; while (n) { const nx = n.nextSibling; q2.append(n); n = nx; } q.after(q2); sp.after = q2; sp.before = q; }
          else if (sp.before) sp.before = q; else sp.after = q;
        }
        if (sp.empty && sp.before) { sp.before.replaceWith(node); }
        else if (sp.before) sp.before.after(node);
        else if (sp.after) sp.after.before(node);
        else ed.append(node);
        let next = node.nextElementSibling;
        if (!next || !/^(P|H[1-6]|UL|OL|BLOCKQUOTE|PRE)$/.test(next.tagName)) { next = newP(); node.after(next); }
        if (node.tagName === "TABLE") caretAtStart(node.querySelector("th,td"));
        else caretAtStart(next.tagName === "UL" || next.tagName === "OL" ? next.querySelector("li") : next);
        return true;
      });
      scrollCaretIntoView();
    }
    function insertRule() { insertBlock(mk("hr"), "Horizontal line"); }
    /* ---- table of contents: one linked paragraph per heading (1 to 3), indented by level; Update rebuilds it in place */
    const HEAD_ID = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,79}$/u;
    function tocHeadings() {
      let hs = [...ed.querySelectorAll("h1,h2,h3")].filter((x) => x.textContent.trim());
      // a single Heading 1 before every other heading is the document's title, not a chapter
      const h1s = hs.filter((x) => x.tagName === "H1");
      if (h1s.length === 1 && hs[0] === h1s[0] && hs.length > 1) hs = hs.slice(1);
      const taken = new Set([...ed.querySelectorAll("[id]")].filter((x) => !/^H[1-3]$/.test(x.tagName)).map((x) => x.id));
      for (const x of hs) {
        if (x.id && HEAD_ID.test(x.id) && !taken.has(x.id)) { taken.add(x.id); continue; }
        // GitHub's and pandoc's slug, so the links also work once the file is Markdown
        const base = x.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]+/gu, "").replace(/\s+/g, "-").slice(0, 60).replace(/^[-_]+|[-_]+$/g, "") || "section";
        let id = base, k = 1;
        while (taken.has(id) || !HEAD_ID.test(id)) id = `${base}-${k++}`;
        x.id = id;
        taken.add(id);
      }
      return hs;
    }
    /** The heading id a contents line points at, when the paragraph is nothing but one link inside the document. */
    function tocLineTarget(p) {
      if (!p || p.tagName !== "P") return null;
      const as = p.querySelectorAll("a");
      if (as.length !== 1) return null;
      const href = as[0].getAttribute("href") || "";
      if (!/^#./.test(href) || p.textContent.trim() !== as[0].textContent.trim() || p.querySelector("img")) return null;
      return href.slice(1);
    }
    /** Runs of contents lines; a run counts when at least one line still points at a heading. */
    function tocRuns() {
      const runs = [];
      let cur = [];
      const flush = () => { if (cur.length && cur.some((p) => { const id = tocLineTarget(p); const t = id && ed.querySelector(`#${CSS.escape(id)}`); return t && /^H[1-6]$/.test(t.tagName); })) runs.push(cur); cur = []; };
      for (const c of ed.children) { if (tocLineTarget(c)) cur.push(c); else flush(); }
      flush();
      return runs;
    }
    function tocLines(hs) {
      const top = Math.min(...hs.map((x) => Number(x.tagName[1])));
      return hs.map((x) => {
        const p = mk("p"), a = mk("a");
        const lvl = Number(x.tagName[1]) - top;
        if (lvl > 0) p.style.marginLeft = `${lvl * 18}pt`;
        a.setAttribute("href", `#${x.id}`);
        a.textContent = x.textContent.replace(/\s+/g, " ").trim().slice(0, 300);
        p.append(a);
        return p;
      });
    }
    function openTocMenu() {
      if (!S.open || toggled(TB.toc)) return;
      S.saved = selOffsets() || S.saved;
      const has = tocRuns().length > 0;
      const menu = h("div", { class: "ed-doc-menu", role: "menu" },
        menuItem("Insert table of contents", () => insertToc(), { cls: "ed-doc-mi-toc--insert" }),
        menuItem("Update table of contents", () => updateToc(), { disabled: !has, cls: "ed-doc-mi-toc--update" }),
        h("p", { class: "ed-doc-menunote", text: "Built from Heading 1, 2 and 3. Each line links to its heading." }));
      menuKeys(menu);
      openPop(TB.toc, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    function insertToc() {
      if (!S.open) return;
      if (!ed.querySelector("h1,h2,h3")) { toast("Add some headings first (Heading 1, 2 or 3): the contents are made from them.", "info"); return; }
      run("Table of contents", () => {
        const r = ensureRange();
        if (!r) return false;
        r.collapse(false);
        const hs = tocHeadings();
        if (!hs.length) return false;
        const lines = tocLines(hs);
        const sp = splitAtCaret(r);
        if (sp.empty && sp.before) sp.before.replaceWith(...lines);
        else if (sp.before) sp.before.after(...lines);
        else if (sp.after) sp.after.before(...lines);
        else ed.append(...lines);
        const last = lines[lines.length - 1];
        let next = last.nextElementSibling;
        if (!next || tocLineTarget(next) || !/^(P|H[1-6]|UL|OL|BLOCKQUOTE|PRE)$/.test(next.tagName)) { next = newP(); last.after(next); }
        caretAtStart(next.tagName === "UL" || next.tagName === "OL" ? next.querySelector("li") : next);
        return true;
      });
      scrollCaretIntoView();
    }
    function updateToc() {
      if (!S.open) return;
      let n = 0;
      run("Update table of contents", () => {
        const runs = tocRuns();
        if (!runs.length) return false;
        const bm = bookmark();
        const hs = tocHeadings();
        for (const ps of runs) {
          const lines = hs.length ? tocLines(hs) : [newP()];
          ps[0].before(...lines);
          for (const p of ps) p.remove();
          n = hs.length;
        }
        restoreBookmark(bm);
        return true;
      });
      toast(n ? `Table of contents updated: ${plural(n, "heading")}.` : "No table of contents to update.", n ? "ok" : "info");
    }
    /** Follow a link inside the document (contents lines, footnotes) to its target. */
    function jumpToAnchor(href) {
      const id = String(href || "").slice(1);
      const t = id && ed.querySelector(`#${CSS.escape(id)}`);
      if (!t) { toast("That heading is not in the document any more. Update the table of contents.", "info"); return false; }
      ed.focus({ preventScroll: true });
      caretAtStart(t);
      scrollToEl(t);
      return true;
    }
    function insertPageBreak() { const d = mk("div"); d.className = "ed-doc-pb"; d.setAttribute("contenteditable", "false"); insertBlock(d, "Page break"); }
    function makeTable(rows, cols) {
      const t = mk("table");
      const th = mk("thead"), tb = mk("tbody");
      for (let r = 0; r < rows; r++) {
        const tr = mk("tr");
        for (let c = 0; c < cols; c++) { const cell = mk(r === 0 ? "th" : "td"); cell.append(mk("br")); tr.append(cell); }
        (r === 0 ? th : tb).append(tr);
      }
      t.append(th);
      if (tb.firstChild) t.append(tb);
      return t;
    }
    function insertTable(rows, cols) {
      const r = curRange() || (restoreSaved(), curRange());
      if (r && r.startContainer && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest("td,th")) { toast("Tables cannot go inside tables. Put the caret below this one first.", "info"); return; }
      insertBlock(makeTable(rows, cols), `Insert ${rows} × ${cols} table`);
    }

    /* ---- table operations, span aware */
    function tableMap(table) {
      const rows = [...table.querySelectorAll(":scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr")];
      const grid = [];
      rows.forEach((tr, r) => {
        grid[r] = grid[r] || [];
        let c = 0;
        for (const cell of tr.cells) {
          while (grid[r][c]) c++;
          const cs = clamp(cell.colSpan || 1, 1, 100), rs = clamp(cell.rowSpan || 1, 1, rows.length - r);
          for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) { grid[r + dr] = grid[r + dr] || []; grid[r + dr][c + dc] = cell; }
          c += cs;
        }
      });
      const width = Math.max(0, ...grid.map((g) => g.length));
      const pos = (cell) => { for (let r = 0; r < grid.length; r++) { const c = grid[r].indexOf(cell); if (c >= 0) return { r, c }; } return null; };
      return { rows, grid, width, pos };
    }
    function cellAtCaret() {
      const r = curRange() || (restoreSaved(), curRange());
      if (!r) return null;
      const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
      const cell = n && n.closest("td,th");
      return cell && inEd(cell) ? cell : null;
    }
    const newCell = (tag) => { const c = mk(tag); c.append(mk("br")); return c; };
    function tableOp(op) {
      const cell = cellAtCaret();
      if (!cell) return;
      const label = { rowAbove: "Insert row above", rowBelow: "Insert row below", colLeft: "Insert column left", colRight: "Insert column right", delRow: "Delete row", delCol: "Delete column", header: "Header row", delTable: "Delete table" }[op];
      run(label, () => {
        const table = cell.closest("table");
        const M = tableMap(table);
        const p = M.pos(cell);
        if (!p) return false;
        let focus = cell;
        if (op === "rowAbove" || op === "rowBelow") {
          const r = op === "rowAbove" ? p.r : p.r + (cell.rowSpan || 1) - 1;
          const ref = M.rows[r];
          const tr = mk("tr");
          const seen = new Set();
          const tag = ref.parentNode.tagName === "THEAD" && op === "rowAbove" ? "th" : "td";
          for (let c = 0; c < M.width; c++) {
            const at = M.grid[r][c];
            if (!at) { tr.append(newCell(tag)); continue; }
            const ap = M.pos(at);
            const spansAcross = op === "rowAbove" ? ap.r < r : ap.r + at.rowSpan - 1 > r;
            if (spansAcross) { if (!seen.has(at)) { seen.add(at); at.rowSpan = (at.rowSpan || 1) + 1; } c += (at.colSpan || 1) - 1; continue; }
            tr.append(newCell(tag));
            c += (at.colSpan || 1) - 1;
          }
          if (op === "rowAbove") ref.before(tr);
          else if (ref.parentNode.tagName === "THEAD") { let tb = table.querySelector(":scope > tbody"); if (!tb) { tb = mk("tbody"); table.append(tb); } tb.prepend(tr); }
          else ref.after(tr);
          focus = tr.cells[0] || cell;
        } else if (op === "colLeft" || op === "colRight") {
          const c = op === "colLeft" ? p.c : p.c + (cell.colSpan || 1) - 1;
          const seen = new Set();
          M.rows.forEach((tr, r) => {
            const at = M.grid[r][c];
            if (at && !seen.has(at)) {
              const ap = M.pos(at);
              const across = op === "colLeft" ? ap.c < c : ap.c + at.colSpan - 1 > c;
              if (across) { seen.add(at); at.colSpan = (at.colSpan || 1) + 1; return; }
            } else if (at) return;
            const tag = tr.parentNode.tagName === "THEAD" ? "th" : "td";
            const nc = newCell(tag);
            const target = op === "colLeft" ? c : c + 1;
            const after = [...tr.cells].find((x) => { const xp = M.pos(x); return xp && xp.r === r && xp.c >= target; });
            if (after) after.before(nc); else tr.append(nc);
            if (tr === cell.parentNode) focus = nc;
          });
          colgroupInsert(table, op === "colLeft" ? c : c + 1, c);
        } else if (op === "delRow") {
          const r = p.r;
          const tr = M.rows[r];
          if (M.rows.length <= 1) { removeTable(table); return true; }
          for (let c = 0; c < M.width; c++) {
            const at = M.grid[r][c];
            if (!at) continue;
            const ap = M.pos(at);
            if (ap.r < r) { if (ap.c === c) at.rowSpan = Math.max(1, at.rowSpan - 1); }
            else if (at.rowSpan > 1 && ap.c === c) {
              // move the spanning cell down into the next row
              const next = M.rows[r + 1];
              at.rowSpan -= 1;
              const after = [...next.cells].find((x) => { const xp = M.pos(x); return xp && xp.r === r + 1 && xp.c > c; });
              if (after) after.before(at); else next.append(at);
            }
          }
          const nextRow = M.rows[r + 1] || M.rows[r - 1];
          tr.remove();
          for (const sec of table.querySelectorAll(":scope > thead, :scope > tbody")) if (!sec.firstElementChild) sec.remove();
          focus = nextRow && nextRow.cells[0];
        } else if (op === "delCol") {
          if (M.width <= 1) { removeTable(table); return true; }
          const seen = new Set();
          for (let r = 0; r < M.rows.length; r++) {
            const at = M.grid[r][p.c];
            if (!at || seen.has(at)) continue;
            seen.add(at);
            if (at.colSpan > 1) at.colSpan -= 1; else at.remove();
          }
          colgroupRemove(table, p.c);
          for (const tr of M.rows) if (!tr.cells.length) tr.remove();
          const tr0 = cell.isConnected ? cell.parentNode : M.rows.find((x) => x.isConnected);
          focus = cell.isConnected ? cell : tr0 && (tr0.cells[Math.max(0, p.c - 1)] || tr0.cells[0]);
        } else if (op === "header") {
          const first = M.rows[0];
          const isHead = first.parentNode.tagName === "THEAD";
          if (isHead) {
            let tb = table.querySelector(":scope > tbody");
            if (!tb) { tb = mk("tbody"); table.append(tb); }
            for (const c of [...first.cells]) retag(c, "td");
            tb.prepend(first);
            const th = table.querySelector(":scope > thead");
            if (th && !th.firstElementChild) th.remove();
          } else {
            let th = table.querySelector(":scope > thead");
            if (!th) { th = mk("thead"); table.prepend(th); }
            for (const c of [...first.cells]) retag(c, "th");
            th.append(first);
            const tb = table.querySelector(":scope > tbody");
            if (tb && !tb.firstElementChild) tb.remove();
          }
          focus = MOVED.get(cell) || cell;
        } else if (op === "delTable") { removeTable(table); return true; }
        if (focus && focus.isConnected) caretAtStart(focus);
        return true;
      });
    }
    function removeTable(table) {
      let next = table.nextElementSibling || table.previousElementSibling;
      table.remove();
      if (!next || !inEd(next)) { next = newP(); ed.append(next); }
      caretAtStart(next.tagName === "UL" || next.tagName === "OL" ? next.querySelector("li") : next);
    }
    /* ---- chosen cells: drag across cells (or Shift+click) to pick a block of them, then merge, colour or clear it */
    const CS = { table: null, a: null, b: null, down: null };
    const cellOf = (n) => { const el = n && (n.nodeType === 1 ? n : n.parentElement); const c = el && el.closest && el.closest("td,th"); return c && inEd(c) ? c : null; };
    /** The block of grid positions that a and b span, grown until no merged cell sticks out of it. */
    function cselRect(M, a, b) {
      const pa = M.pos(a), pb = M.pos(b);
      if (!pa || !pb) return null;
      let r0 = Math.min(pa.r, pb.r), c0 = Math.min(pa.c, pb.c);
      let r1 = Math.max(pa.r + a.rowSpan - 1, pb.r + b.rowSpan - 1), c1 = Math.max(pa.c + a.colSpan - 1, pb.c + b.colSpan - 1);
      for (let grew = true, n = 0; grew && n < 200; n++) {
        grew = false;
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const x = M.grid[r] && M.grid[r][c];
          const px = x && M.pos(x);
          if (!px) continue;
          const xr1 = px.r + x.rowSpan - 1, xc1 = px.c + x.colSpan - 1;
          if (px.r < r0) { r0 = px.r; grew = true; }
          if (px.c < c0) { c0 = px.c; grew = true; }
          if (xr1 > r1) { r1 = xr1; grew = true; }
          if (xc1 > c1) { c1 = xc1; grew = true; }
        }
      }
      return { r0, c0, r1: Math.min(r1, M.grid.length - 1), c1: Math.min(c1, M.width - 1) };
    }
    function cselCells() {
      if (!CS.table || !CS.a || !CS.b || !CS.table.isConnected || !CS.a.isConnected || !CS.b.isConnected) return [];
      const M = tableMap(CS.table);
      const R = cselRect(M, CS.a, CS.b);
      if (!R) return [];
      const out = [];
      for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const x = M.grid[r] && M.grid[r][c]; if (x && !out.includes(x)) out.push(x); }
      return out;
    }
    function paintCsel() {
      const on = new Set(cselCells());
      for (const c of ed.querySelectorAll(".is-csel")) if (!on.has(c)) { c.classList.remove("is-csel"); if (!c.className) c.removeAttribute("class"); }
      for (const c of on) c.classList.add("is-csel");
      ed.classList.toggle("is-csel-on", on.size > 1);
      if (on.size < 2) for (const c of on) { c.classList.remove("is-csel"); if (!c.className) c.removeAttribute("class"); }
    }
    function clearCsel() {
      CS.table = CS.a = CS.b = null;
      if (ed.classList.contains("is-csel-on") || ed.querySelector(".is-csel")) paintCsel();
    }
    const cselOn = () => ed.classList.contains("is-csel-on") && cselCells().length > 1;
    /** The cells a table command works on: the chosen block, else the caret's cell. */
    function targetCells() {
      if (cselOn()) return cselCells();
      const c = cellAtCaret();
      return c ? [c] : [];
    }
    function setCsel(a, b) {
      CS.table = a.closest("table"); CS.a = a; CS.b = b;
      paintCsel();
      refreshToolbar();
    }
    /** After cells leave a table: drop rows left with no cells of their own (only spans from above cross them). */
    function dropHollowRows(table) {
      for (let guard = 0; guard < 2000; guard++) {
        const M = tableMap(table);
        const r = M.rows.findIndex((tr) => !tr.cells.length);
        if (r < 0) return;
        for (const x of new Set(M.grid[r] || [])) if (x && x.rowSpan > 1) x.rowSpan -= 1;
        M.rows[r].remove();
      }
    }
    const tidySpan = (c) => { if (c.colSpan <= 1) c.removeAttribute("colspan"); if (c.rowSpan <= 1) c.removeAttribute("rowspan"); };
    function mergeCells(cellsIn) {
      const cells = cellsIn || cselCells();
      if (cells.length < 2) { toast("Choose two or more cells first: drag across them, or Shift+click.", "info"); return; }
      const table = cells[0].closest("table");
      if (new Set(cells.map((c) => c.parentNode.parentNode.tagName)).size > 1) { toast("Header cells and body cells cannot be merged together.", "info"); return; }
      run("Merge cells", () => {
        const M = tableMap(table);
        let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
        for (const x of cells) { const p = M.pos(x); if (!p) return false; r0 = Math.min(r0, p.r); c0 = Math.min(c0, p.c); r1 = Math.max(r1, p.r + x.rowSpan - 1); c1 = Math.max(c1, p.c + x.colSpan - 1); }
        const keep = M.grid[r0][c0];
        // the other cells' words follow on new lines in the kept cell, in reading order
        for (const x of cells) {
          if (x === keep) continue;
          if (!isEmptyBlock(x)) {
            if (isEmptyBlock(keep)) keep.textContent = ""; else keep.append(mk("br"));
            while (x.firstChild) keep.append(x.firstChild);
            const lb = keep.lastChild;
            if (lb && lb.nodeName === "BR" && keep.childNodes.length > 1) lb.remove();
          }
          x.remove();
        }
        keep.colSpan = c1 - c0 + 1;
        keep.rowSpan = r1 - r0 + 1;
        tidySpan(keep);
        dropHollowRows(table);
        ensureBr(keep);
        clearCsel();
        caretAtEnd(keep);
        return true;
      });
    }
    /** Every cell in the block that a and b span (merges stick out, so the block grows to hold them). */
    function mergeBlock(a, b) {
      const M = tableMap(a.closest("table"));
      const R = cselRect(M, a, b);
      if (!R) return [a];
      const out = [];
      for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const x = M.grid[r] && M.grid[r][c]; if (x && !out.includes(x)) out.push(x); }
      return out;
    }
    function splitCell() {
      const cell = cellAtCaret();
      if (!cell || (cell.colSpan <= 1 && cell.rowSpan <= 1)) { toast("Only merged cells can be split.", "info"); return; }
      run("Split cell", () => {
        const table = cell.closest("table");
        const M = tableMap(table);
        const p = M.pos(cell);
        if (!p) return false;
        const cs = cell.colSpan, rs = Math.min(cell.rowSpan, M.rows.length - p.r);
        cell.removeAttribute("colspan"); cell.removeAttribute("rowspan");
        for (let r = p.r; r < p.r + rs; r++) {
          const tr = M.rows[r];
          const tag = tr.parentNode.tagName === "THEAD" ? "th" : cell.tagName.toLowerCase();
          for (let c = p.c; c < p.c + cs; c++) {
            if (r === p.r && c === p.c) continue;
            const after = [...tr.cells].find((x) => { const xp = M.pos(x); return xp && xp.r === r && xp.c > c; });
            const nc = newCell(tag);
            if (after) after.before(nc); else tr.append(nc);
          }
        }
        caretAtEnd(cell);
        return true;
      });
    }
    function clearCells(cells) {
      run(cells.length > 1 ? `Clear ${cells.length} cells` : "Clear cell", () => {
        for (const c of cells) { c.textContent = ""; c.append(mk("br")); }
        caretAtStart(cells[0]);
        clearCsel();
        return true;
      });
    }
    const CELL_COLORS = [["Light grey", "#f2f2f2"], ["Grey", "#d9d9d9"], ["Light red", "#f4cccc"], ["Light orange", "#fce5cd"], ["Light yellow", "#fff2cc"], ["Light green", "#d9ead3"], ["Light teal", "#d0e0e3"], ["Light blue", "#cfe2f3"], ["Light purple", "#d9d2e9"], ["Light pink", "#ead1dc"]];
    function shadeCells(hex, name) {
      const cells = targetCells();
      if (!cells.length) return;
      run(hex ? `Cell colour: ${name}` : "No cell colour", () => {
        for (const c of cells) { c.style.backgroundColor = hex || ""; if (!c.getAttribute("style")) c.removeAttribute("style"); }
        return true;
      });
      paintCsel();
    }
    function openCellColor() {
      const cells = targetCells();
      if (!cells.length) return;
      const cur = cells[0].style.backgroundColor ? rgbHex(cells[0].style.backgroundColor) : "";
      const pick = (hex, name) => { closePop(); focusEditor(); shadeCells(hex, name); };
      const sw = ([name, hex]) => { const b = h("button", { type: "button", class: "ed-doc-sw", title: name, "aria-label": name, "aria-pressed": String(cur === hex), "data-color": hex, style: `--sw: ${hex}`, onClick: () => pick(hex, name) }); b.addEventListener("mousedown", (e) => e.preventDefault()); return b; };
      const custom = h("input", { type: "color", class: "ed-doc-swcustom", "aria-label": "Custom colour", value: /^#[0-9a-f]{6}$/.test(cur) ? cur : "#fff2cc" });
      custom.addEventListener("change", () => pick(custom.value.toLowerCase(), custom.value));
      const none = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm ed-doc-swnone", onClick: () => pick(null) }, "None");
      none.addEventListener("mousedown", (e) => e.preventDefault());
      const grid = h("div", { class: "ed-doc-swgrid", role: "group", "aria-label": "Cell colour" }, CELL_COLORS.map(sw));
      openPop(ui.tableOps, h("div", { class: "ed-doc-colors" }, h("div", { class: "ed-doc-swhead" }, none, h("label", { class: "ed-doc-swcustomlbl" }, custom, h("span", { text: "Custom" }))), grid), { label: cells.length > 1 ? `Colour of ${cells.length} cells` : "Cell colour", cls: "ed-doc-pop--colors", onEsc: () => focusEditor() });
      setTimeout(() => { const on = grid.querySelector('[aria-pressed="true"]') || grid.firstChild; if (on) on.focus({ preventScroll: true }); }, 0);
    }
    function rgbHex(v) {
      const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v || "");
      if (!m) return /^#[0-9a-f]{6}$/i.test(v || "") ? v.toLowerCase() : "";
      return "#" + [m[1], m[2], m[3]].map((x) => clamp(Number(x), 0, 255).toString(16).padStart(2, "0")).join("");
    }

    /* ---- column widths: drag a column's right edge. Widths go in <colgroup> (points), which Word, ODT and HTML keep. */
    const CR = { table: null, drag: null };
    function colEdges(table) {
      const M = tableMap(table);
      const tr = table.getBoundingClientRect();
      const right = new Array(M.width).fill(null);
      for (let r = 0; r < M.grid.length; r++) for (let c = 0; c < M.width; c++) {
        const x = M.grid[r][c];
        if (!x || right[c] !== null) continue;
        const p = M.pos(x);
        if (p && p.c + x.colSpan - 1 === c && p.r === r) right[c] = x.getBoundingClientRect().right;
      }
      // a column no cell ends in (inside a merge everywhere): share the merge evenly
      for (let c = 0; c < M.width; c++) if (right[c] === null) {
        let n = c; while (n < M.width && right[n] === null) n++;
        const lo = c ? right[c - 1] : tr.left, hi = n < M.width ? right[n] : tr.right;
        for (let k = c; k < n; k++) right[k] = lo + ((hi - lo) * (k - c + 1)) / (n - c + 1);
      }
      return { M, left: tr.left, right, top: tr.top, height: tr.height };
    }
    function placeColUi() {
      const t = CR.drag ? CR.drag.table : CR.table && CR.table.isConnected && inEd(CR.table) ? CR.table : null;
      if (!t || !S.open || ui.page.hidden) { if (ui.colLayer.firstChild) ui.colLayer.textContent = ""; ui.colLayer.dataset.n = ""; return; }
      const E = colEdges(t);
      const wrap = ui.sheetWrap.getBoundingClientRect();
      const kids = [...ui.colLayer.children];
      for (let c = 0; c < E.right.length; c++) {
        let hd = kids[c];
        if (!hd) { hd = h("div", { class: "ed-doc-colres", title: "Drag to change the column width. Double-click: even widths" }); ui.colLayer.append(hd); }
        hd.dataset.col = String(c);
        hd.classList.toggle("is-on", Boolean(CR.drag && CR.drag.col === c));
        Object.assign(hd.style, { left: `${E.right[c] - wrap.left}px`, top: `${E.top - wrap.top}px`, height: `${E.height}px` });
      }
      for (const k of kids.slice(E.right.length)) k.remove();
      ui.colLayer.dataset.n = String(E.right.length);
    }
    function setColWidths(table, px) {
      // screen pixels to points, through any zoom of the page
      const k = table.offsetWidth ? table.offsetWidth / Math.max(1, table.getBoundingClientRect().width) : 1;
      let cg = table.querySelector(":scope > colgroup");
      if (!cg) { cg = mk("colgroup"); table.prepend(cg); }
      while (cg.children.length > px.length) cg.lastChild.remove();
      while (cg.children.length < px.length) cg.append(mk("col"));
      [...cg.children].forEach((col, i) => { col.style.width = `${Math.round(px[i] * k * 0.75 * 10) / 10}pt`; });
    }
    function evenColumns(table) {
      run("Even column widths", () => { const cg = table.querySelector(":scope > colgroup"); if (!cg) return false; cg.remove(); return true; });
      placeColUi();
    }
    /** Keep <colgroup> in step when columns come and go. */
    function colgroupInsert(table, at, of) {
      const cg = table.querySelector(":scope > colgroup");
      if (!cg) return;
      const ref = cg.children[of];
      if (!ref) { cg.remove(); return; }
      const w = parseFloat(ref.style.width) || 0;
      const half = Math.max(18, Math.round((w / 2) * 10) / 10);
      ref.style.width = `${half}pt`;
      const col = mk("col"); col.style.width = `${half}pt`;
      if (cg.children[at]) cg.children[at].before(col); else cg.append(col);
    }
    function colgroupRemove(table, at) {
      const cg = table.querySelector(":scope > colgroup");
      if (cg && cg.children[at]) cg.children[at].remove();
      if (cg && !cg.children.length) cg.remove();
    }
    {
      const MIN = 24;
      const move = (e) => {
        const d = CR.drag;
        if (!d || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x;
        const w = d.w.slice();
        const c = d.col;
        if (c < w.length - 1) {
          const sum = d.w[c] + d.w[c + 1];
          w[c] = clamp(d.w[c] + dx, MIN, sum - MIN);
          w[c + 1] = sum - w[c];
        } else {
          const room = d.max - d.w.slice(0, c).reduce((a, b) => a + b, 0);
          w[c] = clamp(d.w[c] + dx, MIN, Math.max(MIN, room));
        }
        setColWidths(d.table, w);
        placeColUi();
      };
      const end = (e) => {
        const d = CR.drag;
        if (!d || (e && e.pointerId !== d.id)) return;
        CR.drag = null;
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", end, true);
        window.removeEventListener("pointercancel", end, true);
        if (!d.table.isConnected) return;
        run("Column width", () => true);
        placeColUi();
      };
      ui.colLayer.addEventListener("pointerdown", (e) => {
        const hd = e.target.closest(".ed-doc-colres");
        if (!hd || CR.drag || !CR.table) return;
        e.preventDefault();
        e.stopPropagation();
        commitTyping();
        const E = colEdges(CR.table);
        const w = E.right.map((r, i) => r - (i ? E.right[i - 1] : E.left));
        CR.drag = { id: e.pointerId, x: e.clientX, col: Number(hd.dataset.col), w, table: CR.table, max: Math.max(E.right[E.right.length - 1] - E.left, ed.getBoundingClientRect().right - parseFloat(getComputedStyle(ed).paddingRight || "0") - E.left) };
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", end, true);
        window.addEventListener("pointercancel", end, true);
        placeColUi();
      });
      ui.colLayer.addEventListener("dblclick", (e) => { if (e.target.closest(".ed-doc-colres") && CR.table) evenColumns(CR.table); });
      cleanups.push(() => end(CR.drag ? { pointerId: CR.drag.id } : null));
    }

    function moveCell(dir) {
      const cell = cellAtCaret();
      if (!cell) return false;
      const table = cell.closest("table");
      const cells = [...table.querySelectorAll("th,td")].filter((c) => c.closest("table") === table);
      const i = cells.indexOf(cell);
      const next = cells[i + dir];
      if (next) { selectCell(next); return true; }
      if (dir > 0) { tableOp("rowBelow"); const c2 = [...table.querySelectorAll("th,td")]; const n = c2[i + 1]; if (n) selectCell(n); return true; }
      return true;
    }
    function selectCell(c) {
      const rr = document.createRange();
      rr.selectNodeContents(c);
      if (isEmptyBlock(c)) rr.collapse(true);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(rr);
    }

    /* ================================================================ links */
    function linkAt(r) {
      if (!r) return null;
      const pick = (n) => { const e = n && (n.nodeType === 1 ? n : n.parentElement); const a = e && e.closest("a"); return a && inEd(a) ? a : null; };
      return pick(r.startContainer) || (r.collapsed ? null : pick(r.endContainer)) || (r.collapsed ? null : [...ed.querySelectorAll("a")].find((a) => r.intersectsNode(a)) || null);
    }
    function openLinkEditor() {
      if (!S.open || toggled(TB.link)) return;
      const r0 = ensureRange();
      if (!r0) return;
      const keep = selOffsets();
      const a = linkAt(r0);
      const selText = r0.collapsed ? "" : r0.toString();
      const urlIn = h("input", { type: "text", class: "ed-doc-input", placeholder: "example.com or name@example.com", "aria-label": "Link address", autocomplete: "off", spellcheck: "false", inputmode: "url", value: a ? a.getAttribute("href") : "" });
      const textIn = h("input", { type: "text", class: "ed-doc-input", placeholder: "Text to show", "aria-label": "Text to show", value: a ? a.textContent : selText });
      const err = h("p", { class: "ed-doc-err", role: "alert", hidden: true });
      const textRow = h("label", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: "Text" }), textIn);
      if (!a && !r0.collapsed && r0.cloneContents().querySelector("img,p,li,td")) textRow.hidden = true;
      const apply = () => {
        const url = userHref(urlIn.value);
        if (!url) { err.hidden = false; err.textContent = "Type a web address (https://…), an email address, or #anchor."; urlIn.focus(); return; }
        closePop();
        ed.focus({ preventScroll: true });
        setSelOffsets(keep);
        run(a ? "Edit link" : "Add link", () => {
          const r = curRange();
          if (!r) return false;
          const txt = textIn.value;
          if (a && a.isConnected) {
            a.setAttribute("href", url);
            if (!textRow.hidden && txt && txt !== a.textContent) a.textContent = txt;
            caretAtEnd(a);
            return true;
          }
          if (r.collapsed) {
            const n = mk("a");
            n.setAttribute("href", url);
            n.textContent = txt || url.replace(/^mailto:/, "");
            r.insertNode(n);
            const after = document.createTextNode("");
            n.after(after);
            setCaret(after, 0);
            return true;
          }
          if (!textRow.hidden && txt && txt !== selText) {
            r.deleteContents();
            const n = mk("a");
            n.setAttribute("href", url);
            n.textContent = txt;
            r.insertNode(n);
            caretAtEnd(n);
            return true;
          }
          document.execCommand("createLink", false, url);
          for (const x of ed.querySelectorAll("a")) { const sh = safeHref(x.getAttribute("href")); if (!sh) unwrap(x); }
          return true;
        });
      };
      const content = h("form", { class: "ed-doc-linkform", onSubmit: (e) => { e.preventDefault(); apply(); } },
        h("label", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: "Link to" }), urlIn),
        textRow, err,
        h("div", { class: "ed-doc-popfoot" },
          a ? h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", onClick: () => { closePop(); ed.focus({ preventScroll: true }); setSelOffsets(keep); removeLink(a); } }, ico("unlink", 16), "Remove link") : null,
          h("span", { class: "ed-doc-grow" }),
          h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", onClick: () => { closePop(); focusEditor(); } }, "Cancel"),
          h("button", { type: "submit", class: "ed-doc-btn ed-doc-btn--primary ed-doc-btn--sm" }, a ? "Save" : "Add link")));
      openPop(TB.link, content, { cls: "ed-doc-pop--link", label: "Link", focus: urlIn, onEsc: () => focusEditor() });
    }
    function removeLink(a) {
      run("Remove link", () => {
        const target = a || linkAt(curRange());
        if (!target) return false;
        const bm = bookmark();
        unwrap(target);
        restoreBookmark(bm);
        return true;
      });
    }
    function showLinkBubble() {
      const r = curRange();
      const a = r && r.collapsed ? linkAt(r) : null;
      if (!a || S.imgSel) { ui.linkBubble.hidden = true; return; }
      const href = a.getAttribute("href") || "";
      ui.linkBubble.textContent = "";
      ui.linkBubble.append(...[
        h("span", { class: "ed-doc-linkurl", title: href, text: href.replace(/^mailto:/, "").replace(/^https?:\/\//, "") }),
        /^(https?:|mailto:)/i.test(href) ? h("button", { type: "button", class: "ed-doc-chip ed-doc-chip--icon", title: "Open link in a new tab", "aria-label": "Open link in a new tab", onClick: () => window.open(href, "_blank", "noopener,noreferrer") }, ico("external", 16)) : null,
        /^#./.test(href) ? h("button", { type: "button", class: "ed-doc-chip ed-doc-golink", title: `Go to the heading (${MOD}click)`, onClick: () => { ui.linkBubble.hidden = true; jumpToAnchor(href); } }, "Go to") : null,
        h("button", { type: "button", class: "ed-doc-chip ed-doc-chip--icon", title: `Edit link (${MOD}K)`, "aria-label": "Edit link", onClick: () => openLinkEditor() }, ico("pencil", 16)),
        h("button", { type: "button", class: "ed-doc-chip ed-doc-chip--icon", title: "Remove link", "aria-label": "Remove link", onClick: () => removeLink(a) }, ico("unlink", 16))].filter(Boolean));
      ui.linkBubble.hidden = false;
      placeFloat(ui.linkBubble, a.getBoundingClientRect(), true);
    }
    function placeFloat(el, rect, below) {
      const wrap = ui.sheetWrap.getBoundingClientRect();
      const w = el.offsetWidth || 220, hh = el.offsetHeight || 36;
      let x = rect.left - wrap.left;
      let y = below ? rect.bottom - wrap.top + 6 : rect.top - wrap.top - hh - 8;
      if (!below && y < ui.stage.scrollTop + 4 - 0) y = rect.bottom - wrap.top + 8;
      x = clamp(x, 4, Math.max(4, wrap.width - w - 4));
      el.style.left = `${x}px`;
      el.style.top = `${Math.max(0, y)}px`;
    }

    /* ================================================================ pictures */
    async function insertImageFiles(files) {
      if (!S.open) newBlank();
      const made = [];
      for (const f of files) {
        if (f.size > MAX_IMAGE_BYTES) { toast(`${f.name} is ${fmtBytes(f.size)}. Pictures up to 25 MB can be added.`, "err"); continue; }
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          let mime = sniffImage(bytes);
          if (mime === "image/heic") { toast(`${f.name} is a HEIC photo. Convert it with HEIC to JPEG first, then add it.`, "err"); continue; }
          if (!mime) { toast(`${f.name} is not a picture this editor can add. Use PNG, JPEG, GIF or WebP.`, "err"); continue; }
          let blob = new Blob([bytes], { type: mime });
          const bmp = await createImageBitmap(blob);
          const w = bmp.width, hh = bmp.height;
          if (bmp.close) bmp.close();
          if (w * hh > 60e6) { toast(`${f.name} is ${w} × ${hh} pixels, too large to add.`, "err"); continue; }
          if (!/^image\/(png|jpeg|gif)$/.test(mime)) { blob = await toPngBlob(blob); mime = "image/png"; }
          const rec = addImage(blob, mime, w, hh);
          const img = mk("img");
          img.setAttribute("src", rec.url);
          img.setAttribute("data-id", rec.id);
          img.setAttribute("alt", "");
          const maxW = Math.max(120, (ed.clientWidth || 600) - 2);
          const dw = Math.min(w, maxW);
          img.setAttribute("width", String(Math.round(dw)));
          img.setAttribute("height", String(Math.round((dw * hh) / w)));
          made.push(img);
        } catch {
          toast(`${f.name} could not be read as a picture.`, "err");
        }
      }
      if (!made.length) return;
      run(made.length === 1 ? "Insert picture" : `Insert ${made.length} pictures`, () => {
        const r = ensureRange();
        if (!r) return false;
        if (!r.collapsed) r.deleteContents();
        insertInline(made);
        return true;
      });
      scrollCaretIntoView();
      if (made.length === 1 && !TOUCH) setTimeout(() => { if (made[0].isConnected) selectImage(made[0]); }, 60);
    }
    /** Put inline nodes at the caret; in a code block or on a non-text spot, in a new paragraph after it. */
    function insertInline(nodes) {
      const r = curRange();
      if (!r) return;
      const b = blockOf(r.startContainer);
      let host = null;
      if (!b || b.tagName === "PRE") {
        const after = b || topOf(r.startContainer) || ed.lastElementChild;
        host = newP();
        if (after) after.after(host); else ed.append(host);
        host.textContent = "";
        for (const n of nodes) host.append(n);
        caretAtEnd(host);
        return;
      }
      const last = nodes[nodes.length - 1];
      const f = document.createDocumentFragment();
      for (const n of nodes) f.append(n);
      // drop the placeholder <br> of an empty block
      if (isEmptyBlock(b) && b.childNodes.length === 1 && b.firstChild.nodeName === "BR") { b.firstChild.remove(); b.append(f); }
      else r.insertNode(f);
      const s = getSelection();
      try { s.setBaseAndExtent(last.parentNode, [...last.parentNode.childNodes].indexOf(last) + 1, last.parentNode, [...last.parentNode.childNodes].indexOf(last) + 1); } catch { /* ignore */ }
    }
    function selectImage(img) {
      if (!img || !inEd(img)) return hideImageUi();
      S.imgSel = img;
      const rr = document.createRange();
      rr.selectNode(img);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(rr);
      ui.linkBubble.hidden = true;
      placeImageUi();
    }
    function placeImageUi() {
      const img = S.imgSel;
      if (!img || !img.isConnected) return hideImageUi();
      const wrap = ui.sheetWrap.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      Object.assign(ui.imgBox.style, { left: `${r.left - wrap.left}px`, top: `${r.top - wrap.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      ui.imgBox.hidden = false;
      ui.imgBar.hidden = false;
      const bl = blockOf(img);
      const al = (bl && bl.style.textAlign) || "left";
      for (const x of ui.imgBar.querySelectorAll("[data-align]")) x.setAttribute("aria-pressed", String(x.dataset.align === (al === "start" ? "left" : al)));
      placeFloat(ui.imgBar, r, false);
      root.classList.add("has-imgsel");
    }
    function hideImageUi() {
      S.imgSel = null;
      ui.imgBox.hidden = true;
      ui.imgBar.hidden = true;
      root.classList.remove("has-imgsel");
    }
    function textWidth() { const cs = getComputedStyle(ed); return ed.clientWidth - parseFloat(cs.paddingLeft || "0") - parseFloat(cs.paddingRight || "0"); }
    function setImgWidth(img, w) {
      const rec = IMGS.get(img.getAttribute("data-id"));
      const ratio = rec && rec.w && rec.h ? rec.h / rec.w : (img.naturalWidth ? img.naturalHeight / img.naturalWidth : (img.height / Math.max(1, img.width)) || 0.75);
      const ww = Math.round(clamp(w, 16, Math.max(16, textWidth())));
      img.setAttribute("width", String(ww));
      img.setAttribute("height", String(Math.max(1, Math.round(ww * ratio))));
    }
    function sizeImage(frac) {
      const img = S.imgSel;
      if (!img) return;
      run("Resize picture", () => { setImgWidth(img, textWidth() * frac); return true; });
      selectImage(img);
    }
    /** Pictures sit in the text line: placing one left, centre or right aligns its paragraph (or cell), which every export keeps. */
    function alignImage(v) {
      const img = S.imgSel;
      const b = img && blockOf(img);
      if (!b) return;
      run(v === "left" ? "Picture on the left" : v === "center" ? "Centre picture" : "Picture on the right", () => {
        b.style.textAlign = v === "left" ? "" : v;
        if (!b.getAttribute("style")) b.removeAttribute("style");
        return true;
      });
      selectImage(img);
    }
    function deleteImage() {
      const img = S.imgSel;
      if (!img) return;
      run("Delete picture", () => {
        const b = blockOf(img);
        const a = img.parentElement && img.parentElement.tagName === "A" && img.parentElement.childNodes.length === 1 ? img.parentElement : null;
        (a || img).remove();
        hideImageUi();
        if (b) { ensureBr(b); caretAtEnd(b); }
        return true;
      });
    }
    /* ---- crop: drag the box or its corners (or use a shape); the picture is cut to a new image, Undo brings the old one back */
    const CROP_SHAPES = [["free", "Free"], ["1", "Square"], ["4/3", "4:3"], ["3/2", "3:2"], ["16/9", "16:9"]];
    function cropImage() {
      const img = S.imgSel;
      const rec = img && IMGS.get(img.getAttribute("data-id") || "");
      if (!img || !rec) return;
      const W = rec.w || img.naturalWidth, H = rec.h || img.naturalHeight;
      if (!(W > 1 && H > 1)) { toast("This picture cannot be cropped.", "info"); return; }
      const box = { x: 0, y: 0, w: W, h: H }; // in picture pixels
      let shape = "free";
      const pic = h("img", { class: "ed-doc-crop-img", src: rec.url, alt: "", draggable: "false" });
      const shade = h("div", { class: "ed-doc-crop-shade" });
      const frame = h("div", { class: "ed-doc-crop-box", tabindex: "0", role: "slider", "aria-label": "Crop area: drag, or use the arrow keys (Shift for bigger steps; Alt to change the size)" },
        ...["nw", "ne", "sw", "se"].map((k) => h("span", { class: `ed-doc-crop-h ed-doc-crop-h--${k}`, "data-h": k })));
      const stage = h("div", { class: "ed-doc-crop-stage" }, pic, shade, frame);
      const sizeTxt = h("span", { class: "ed-doc-crop-size", "aria-live": "polite" });
      const shapes = h("div", { class: "ed-doc-crop-shapes", role: "radiogroup", "aria-label": "Shape" }, CROP_SHAPES.map(([v, l]) => h("button", { type: "button", role: "radio", class: "ed-doc-chip", "data-shape": v, onClick: () => setShape(v) }, l)));
      // the stage size: the picture scaled to fit the dialog
      const maxW = Math.min(520, window.innerWidth - 64), maxH = Math.min(380, window.innerHeight - 280);
      const k = Math.min(maxW / W, Math.max(120, maxH) / H, 1);
      const sw = Math.max(1, Math.round(W * k)), sh = Math.max(1, Math.round(H * k));
      stage.style.width = `${sw}px`; stage.style.height = `${sh}px`;
      const ratioOf = (v) => (v === "free" ? 0 : v.includes("/") ? Number(v.split("/")[0]) / Number(v.split("/")[1]) : Number(v));
      const MIN = Math.max(1, Math.min(8, W, H));
      function fit() {
        box.w = clamp(box.w, MIN, W); box.h = clamp(box.h, MIN, H);
        box.x = clamp(box.x, 0, W - box.w); box.y = clamp(box.y, 0, H - box.h);
      }
      function paint() {
        frame.style.left = `${box.x * k}px`; frame.style.top = `${box.y * k}px`; frame.style.width = `${box.w * k}px`; frame.style.height = `${box.h * k}px`;
        shade.style.clipPath = `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${box.x * k}px ${box.y * k}px, ${box.x * k}px ${(box.y + box.h) * k}px, ${(box.x + box.w) * k}px ${(box.y + box.h) * k}px, ${(box.x + box.w) * k}px ${box.y * k}px, ${box.x * k}px ${box.y * k}px)`;
        sizeTxt.textContent = `${Math.round(box.w)} × ${Math.round(box.h)} pixels`;
        frame.setAttribute("aria-valuetext", sizeTxt.textContent);
        for (const b of shapes.children) b.setAttribute("aria-checked", String(b.dataset.shape === shape));
        if (ctl && ctl.btns.Crop) ctl.btns.Crop.disabled = Math.round(box.w) >= W && Math.round(box.h) >= H && box.x < 0.5 && box.y < 0.5;
      }
      function setShape(v) {
        shape = v;
        const r = ratioOf(v);
        if (r) { // the largest box of that shape, centred on the current one
          const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
          let w = Math.min(W, H * r), hh = w / r;
          box.w = w; box.h = hh; box.x = cx - w / 2; box.y = cy - hh / 2;
          fit();
        }
        paint();
      }
      let drag = null;
      const onDown = (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        e.preventDefault();
        const hd = e.target.closest(".ed-doc-crop-h");
        drag = { id: e.pointerId, h: hd ? hd.dataset.h : "move", x: e.clientX, y: e.clientY, b: { ...box } };
        try { frame.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      };
      const onMove = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = (e.clientX - drag.x) / k, dy = (e.clientY - drag.y) / k, b = drag.b;
        if (drag.h === "move") { box.x = b.x + dx; box.y = b.y + dy; box.w = b.w; box.h = b.h; fit(); paint(); return; }
        const r = ratioOf(shape);
        const L = drag.h.includes("w"), T = drag.h.includes("n");
        // the corner opposite the handle stays put
        const ax = L ? b.x + b.w : b.x, ay = T ? b.y + b.h : b.y;
        let px = clamp((L ? b.x : b.x + b.w) + dx, 0, W), py = clamp((T ? b.y : b.y + b.h) + dy, 0, H);
        let w = Math.max(MIN, Math.abs(px - ax)), hh = Math.max(MIN, Math.abs(py - ay));
        if (r) { if (w / hh > r) w = hh * r; else hh = w / r; }
        w = Math.min(w, L ? ax : W - ax); hh = Math.min(hh, T ? ay : H - ay);
        if (r) { if (w / hh > r) w = hh * r; else hh = w / r; }
        box.w = w; box.h = hh; box.x = L ? ax - w : ax; box.y = T ? ay - hh : ay;
        fit(); paint();
      };
      const onUp = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
      frame.addEventListener("pointerdown", onDown);
      frame.addEventListener("pointermove", onMove);
      frame.addEventListener("pointerup", onUp);
      frame.addEventListener("pointercancel", onUp);
      frame.addEventListener("keydown", (e) => {
        const step = (e.shiftKey ? 10 : 1) / k;
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (!d) return;
        e.preventDefault();
        if (e.altKey && shape === "free") { box.w += d[0]; box.h += d[1]; } else { box.x += d[0]; box.y += d[1]; }
        fit(); paint();
      });
      let ctl = null;
      const apply = async (c) => {
        const cut = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
        c.btns.Crop.disabled = true;
        try {
          const blob = await cropBlob(rec, cut, W, H);
          const nrec = addImage(blob, blob.type, cut.w, cut.h);
          const shownW = Number(img.getAttribute("width")) || img.getBoundingClientRect().width || W;
          c.close();
          run("Crop picture", () => {
            if (!img.isConnected) return false;
            img.setAttribute("data-id", nrec.id);
            img.setAttribute("src", nrec.url);
            setImgWidth(img, Math.max(16, shownW * (cut.w / W)));
            return true;
          });
          selectImage(img);
          say(`Picture cropped to ${cut.w} by ${cut.h} pixels.`);
        } catch (err) {
          c.btns.Crop.disabled = false;
          toast(`Could not crop the picture: ${err && err.message ? err.message : err}`, "error");
        }
      };
      ctl = dialog({
        title: "Crop picture", cls: "ed-doc-dlg--md ed-doc-dlg--crop",
        body: h("div", { class: "ed-doc-crop" }, stage, h("div", { class: "ed-doc-crop-bar" }, shapes, sizeTxt)),
        actions: [{ label: "Reset", onClick: () => { box.x = 0; box.y = 0; box.w = W; box.h = H; shape = "free"; paint(); } }, { label: "Cancel", onClick: (c) => c.close() }, { label: "Crop", kind: "primary", onClick: apply }],
        onClose: () => { if (img.isConnected) { ed.focus({ preventScroll: true }); selectImage(img); } },
        focusFirst: false,
      });
      paint();
      setTimeout(() => frame.focus(), 0);
    }
    /** The part {x, y, w, h} (picture pixels) of a stored picture, as a new PNG (or JPEG when it was one). */
    async function cropBlob(rec, cut, W, H) {
      if (cut.w * cut.h > 60e6) throw new Error("the picture is too large");
      let src;
      try { src = await createImageBitmap(rec.blob); } catch { src = null; }
      if (!src) {
        src = new Image();
        src.src = rec.url;
        await src.decode();
      }
      // the stored size may differ from the decoded one (EXIF, odd headers): scale the cut to match
      const sx = (src.width || W) / W, sy = (src.height || H) / H;
      const cv = document.createElement("canvas");
      cv.width = cut.w; cv.height = cut.h;
      const g = cv.getContext("2d");
      if (!g) throw new Error("no canvas");
      g.drawImage(src, cut.x * sx, cut.y * sy, cut.w * sx, cut.h * sy, 0, 0, cut.w, cut.h);
      if (src.close) src.close();
      const jpeg = rec.mime === "image/jpeg";
      const blob = await new Promise((res) => cv.toBlob(res, jpeg ? "image/jpeg" : "image/png", 0.92));
      if (!blob) throw new Error("the browser could not encode it");
      return blob;
    }
    function editAlt() {
      const img = S.imgSel;
      if (!img) return;
      const ta = h("textarea", { class: "ed-doc-input ed-doc-textarea", rows: "3", maxlength: "500", "aria-label": "Alt text", placeholder: "For example: Bar chart of readers by month, rising from 42,000 to 96,000" });
      ta.value = img.getAttribute("alt") || "";
      dialog({
        title: "Alt text", cls: "ed-doc-dlg--sm",
        body: h("div", { class: "ed-doc-form" }, h("p", { class: "ed-doc-dlg-text", text: "Describe the picture for people who cannot see it. Screen readers read it aloud, and Word, ODT and EPUB exports keep it." }), ta),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Save", kind: "primary", onClick: (c) => { const v = ta.value.replace(/\s+/g, " ").trim(); c.close(); run("Alt text", () => { img.setAttribute("alt", v); return true; }); selectImage(img); } }],
        onClose: () => { if (img.isConnected) { ed.focus({ preventScroll: true }); selectImage(img); } },
      });
    }
    // drag the corner handle to resize (window listeners: the pointer may leave the handle)
    {
      const handle = ui.imgBox.firstChild;
      let drag = null;
      const move = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        setImgWidth(drag.img, drag.w + (e.clientX - drag.x));
        placeImageUi();
      };
      const end = (e) => {
        if (!drag || (e && e.pointerId !== drag.id)) return;
        const img = drag.img;
        drag = null;
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", end, true);
        window.removeEventListener("pointercancel", end, true);
        if (!img.isConnected) return;
        run("Resize picture", () => true);
        selectImage(img);
      };
      handle.addEventListener("pointerdown", (e) => {
        if (!S.imgSel || drag) return;
        e.preventDefault();
        e.stopPropagation();
        drag = { id: e.pointerId, x: e.clientX, w: S.imgSel.getBoundingClientRect().width, img: S.imgSel };
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", end, true);
        window.addEventListener("pointercancel", end, true);
      });
      cleanups.push(() => end(drag ? { pointerId: drag.id } : null));
    }

    /* ================================================================ paste and drop */
    function insertFragment(res, label) {
      const frag = res.frag;
      run(label, () => {
        const r = ensureRange();
        if (!r) return false;
        if (!r.collapsed) { document.execCommand("delete", false, null); }
        const r2 = curRange();
        if (!r2) return false;
        const blocks = [...frag.childNodes];
        if (!blocks.length) return false;
        const b = blockOf(r2.startContainer);
        const inlineOnly = blocks.length === 1 && blocks[0].nodeType === 1 && blocks[0].tagName === "P";
        const restricted = b && /^(LI|TD|TH|PRE|H[1-6])$/.test(b.tagName);
        if (inlineOnly || (restricted && blocks.every((x) => x.nodeType === 1 && /^(P|H[1-6]|PRE|BLOCKQUOTE)$/.test(x.tagName)) && b.tagName !== "PRE") || (b && /^(TD|TH)$/.test(b.tagName))) {
          const nodes = [];
          blocks.forEach((x, i) => {
            if (i) nodes.push(mk("br"));
            if (x.nodeType === 1 && /^(UL|OL|TABLE)$/.test(x.tagName)) { for (const t of x.querySelectorAll("li, tr")) { if (nodes.length && nodes[nodes.length - 1].nodeName !== "BR") nodes.push(mk("br")); nodes.push(document.createTextNode(t.tagName === "TR" ? [...t.cells].map((c) => c.textContent).join("\t") : t.firstChild ? [...t.childNodes].filter((c) => !/^(UL|OL)$/.test(c.nodeName)).map((c) => c.textContent).join("") : "")); } return; }
            if (x.nodeType === 1 && x.tagName === "BLOCKQUOTE") { [...x.children].forEach((p, j) => { if (j) nodes.push(mk("br")); nodes.push(...p.childNodes); }); return; }
            nodes.push(...(x.nodeType === 1 && x.tagName === "PRE" ? [document.createTextNode(x.textContent)] : x.childNodes));
          });
          const clean = nodes.filter((n) => !(n.nodeType === 1 && n.tagName === "BR" && nodes.indexOf(n) === nodes.length - 1));
          if (b && b.tagName === "PRE") { insertPlain(clean.map((n) => (n.nodeName === "BR" ? "\n" : n.textContent)).join("")); return true; }
          insertInline(clean.length ? clean : [document.createTextNode("")]);
          return true;
        }
        if (b && b.tagName === "PRE") { insertPlain(blocks.map((x) => x.textContent).join("\n")); return true; }
        if (b && b.tagName === "LI") {
          // lists into a list: splice the items in; anything else goes after the list
          const L = b.closest("ul,ol");
          let top = L; while (top.parentNode && top.parentNode !== ed && top.parentNode.tagName !== "BLOCKQUOTE") top = top.parentNode;
          const lastNode = blocks[blocks.length - 1];
          top.after(...blocks);
          caretAtEnd(lastNode.nodeType === 1 ? (lastNode.querySelector && (lastNode.querySelector("li:last-child") || lastNode)) : lastNode);
          return true;
        }
        const sp = splitAtCaret(r2);
        const lastNode = blocks[blocks.length - 1];
        if (sp.empty && sp.before) sp.before.replaceWith(...blocks);
        else if (sp.before) sp.before.after(...blocks);
        else if (sp.after) sp.after.before(...blocks);
        else ed.append(...blocks);
        // a pasted paragraph that follows text joins it
        const first = blocks[0];
        if (sp.before && !sp.empty && first.tagName === "P" && /^(P|H[1-6])$/.test(sp.before.tagName) && sp.before.nextSibling === first) {
          if (sp.before.lastChild && sp.before.lastChild.nodeName === "BR") sp.before.lastChild.remove();
          while (first.firstChild) sp.before.append(first.firstChild);
          first.remove();
        }
        const tgt = lastNode.isConnected ? lastNode : sp.before;
        if (tgt) caretAtEnd(tgt.nodeType === 1 && /^(UL|OL)$/.test(tgt.tagName) ? tgt.querySelector("li:last-child") || tgt : tgt.nodeType === 1 && tgt.tagName === "TABLE" ? tgt.querySelector("tr:last-child > :last-child") : tgt);
        return true;
      });
      reportStats(res.stats);
      scrollCaretIntoView();
    }
    function insertPlain(text) {
      const r = curRange();
      if (!r) return;
      const t = document.createTextNode(text);
      r.deleteContents();
      r.insertNode(t);
      setCaret(t, t.data.length);
    }
    function pasteText(text) {
      const t = String(text).replace(/\r\n?/g, "\n");
      const r = ensureRange();
      const b = r && blockOf(r.startContainer);
      if (b && b.tagName === "PRE") { run("Paste", () => { insertPlain(t); return true; }); return; }
      if (!/\n/.test(t)) { run("Paste", () => { const rr = curRange(); if (!rr) return false; if (!rr.collapsed) rr.deleteContents(); insertInline([document.createTextNode(t)]); const s = getSelection(); const n = s.anchorNode; void n; return true; }); return; }
      const paras = t.split(/\n/);
      const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      insertFragment(sanitize(paras.map((p) => `<p>${esc(p) || "<br>"}</p>`).join(""), { keepEmpty: false }), "Paste");
    }
    listen(ed, "paste", (e) => {
      if (!S.open) return;
      const cd = e.clipboardData;
      if (!cd) return;
      e.preventDefault();
      e.stopPropagation();
      const html = cd.getData("text/html");
      const files = [...(cd.files || [])].filter(isImageFile);
      if (html && /<[a-z!]/i.test(html)) {
        const res = sanitize(html, { keepEmpty: false, paste: true, headerFooter: false });
        if (!res.frag.childNodes.length && files.length) { insertImageFiles(files); return; }
        if (res.frag.childNodes.length) insertFragment(res, "Paste");
        else reportStats(res.stats);
        return;
      }
      if (files.length) { insertImageFiles(files); return; }
      const text = cd.getData("text/plain");
      if (text) pasteText(text);
    });
    listen(ed, "dragstart", () => { S.internalDrag = true; });
    listen(ed, "dragend", () => { S.internalDrag = false; });
    listen(ed, "drop", (e) => {
      if (!S.open) return;
      const dt = e.dataTransfer;
      if (!dt) return;
      const files = [...(dt.files || [])];
      const placeCaret = () => {
        const cr = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
        if (cr && inEd(cr.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(cr); }
      };
      if (files.length) {
        e.preventDefault();
        e.stopPropagation();
        const imgs = files.filter(isImageFile);
        if (imgs.length === files.length) { ed.focus({ preventScroll: true }); placeCaret(); insertImageFiles(imgs); }
        else openFiles(files);
        return;
      }
      if (S.internalDrag) { commitTyping(); return; } // moving text inside the page: the browser does it, history records it
      const html = dt.getData("text/html");
      const text = dt.getData("text/plain");
      if (!html && !text) return;
      e.preventDefault();
      ed.focus({ preventScroll: true });
      placeCaret();
      if (html) insertFragment(sanitize(html, { keepEmpty: false, paste: true, headerFooter: false }), "Drop"); else pasteText(text);
    });

    /* ================================================================ typing: history grouping, Markdown shortcuts, keys */
    const kindOf = (t) => (/^delete/.test(t) ? "delete" : t === "insertParagraph" ? "para" : /^insert(Text|CompositionText|ReplacementText|LineBreak)$/.test(t) ? "type" : "other");
    listen(ed, "beforeinput", (e) => {
      if (e.inputType === "historyUndo") { e.preventDefault(); undo(); return; }
      if (e.inputType === "historyRedo") { e.preventDefault(); redo(); return; }
      if (S.inCmd) return;
      if (/^format/.test(e.inputType)) { e.preventDefault(); return; } // our commands do formatting
      if (e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation") { e.preventDefault(); return; } // the paste handler did it
      const esc = S.markEsc;
      S.markEsc = null;
      if (esc && e.inputType === "insertText" && e.data && esc.isConnected && caretAfterMark(esc)) {
        // Right after **bold** turns into bold, the next character goes outside it (Chrome would keep typing in bold).
        e.preventDefault();
        if (S.typing && S.typing !== "type") commitTyping();
        if (!S.typing) S.typingBefore = selOffsets();
        let tn = esc.nextSibling;
        if (!tn || tn.nodeType !== 3) { tn = document.createTextNode(""); esc.after(tn); }
        const tail = !tn.data.length && !tn.nextSibling;
        const txt = tail ? e.data.replace(/ $/, "\u00a0") : e.data;
        tn.insertData(0, txt);
        setCaret(tn, txt.length);
        S.typing = "type";
        clearTimeout(S.typeTimer);
        S.typeTimer = setTimeout(commitTyping, 900);
        changed(true);
        refreshTop();
        return;
      }
      const k = kindOf(e.inputType);
      if (S.typing && (S.typing !== k || k === "para" || k === "other")) commitTyping();
      if (!S.typing) S.typingBefore = selOffsets();
      if (S.imgSel) hideImageUi();
    });
    listen(ed, "input", (e) => {
      if (S.inCmd) return;
      tidy();
      if (e.inputType === "insertText") { const r = curRange(); const bl = r && blockOf(r.startContainer); if (bl) fixSpaces(bl); }
      const k = kindOf(e.inputType || "");
      S.typing = k;
      clearTimeout(S.typeTimer);
      if (k === "para" || k === "other") commitTyping();
      else S.typeTimer = setTimeout(commitTyping, 900);
      if (e.inputType === "insertText" && e.data) markdownShortcut(e.data);
      changed(true);
      refreshTop();
    });
    function caretAfterMark(el) {
      const r = curRange();
      if (!r || !r.collapsed) return false;
      const c = r.startContainer, o = r.startOffset;
      if (c === el.nextSibling && c.nodeType === 3 && o === 0) return true;
      if (c === el.parentNode && o === [...c.childNodes].indexOf(el) + 1) return true;
      if (el.contains(c)) { const rr = document.createRange(); rr.setStart(c, o); rr.setEnd(el, el.childNodes.length); return rr.toString() === ""; }
      return false;
    }
    function markdownShortcut(data) {
      const r = curRange();
      if (!r || !r.collapsed) return;
      const b = blockOf(r.startContainer);
      if (!b) return;
      if (data === " " && (b.tagName === "P")) {
        const before = textBefore(b, r.startContainer, r.startOffset);
        const m = /^(#{1,3}|[-*+]|(\d{1,6})[.)]|>|```)[  ]$/.exec(before);
        if (!m) return;
        const mark = m[1];
        const inQuote = b.parentNode && b.parentNode.tagName === "BLOCKQUOTE";
        if (inQuote && /^#|```|>/.test(mark)) return;
        commitTyping();
        const label = mark.startsWith("#") ? `Heading ${mark.length}` : /^[-*+]$/.test(mark) ? "Bulleted list" : m[2] ? "Numbered list" : mark === ">" ? "Quote" : "Code block";
        run(`${label} (Markdown)`, () => {
          const rr = document.createRange();
          rr.setStart(b, 0);
          rr.setEnd(r.startContainer, r.startOffset);
          rr.deleteContents();
          ensureBr(b);
          if (b.firstChild && b.firstChild.nodeType === 3 && !b.firstChild.data) b.firstChild.remove();
          if (!b.firstChild) b.append(mk("br"));
          if (mark.startsWith("#")) { const nb = retag(b, `h${mark.length}`); caretAtStart(nb); return true; }
          if (mark === ">") { const q = mk("blockquote"); b.before(q); q.append(b); caretAtStart(b); return true; }
          if (mark === "```") { const pre = mk("pre"); const rest = blockText(b); pre.textContent = rest; if (!rest) pre.append(mk("br")); b.replaceWith(pre); caretAtStart(pre); return true; }
          const tag = m[2] ? "ol" : "ul";
          const L = mk(tag);
          if (m[2] && Number(m[2]) > 1) L.setAttribute("start", String(Number(m[2])));
          const li = mk("li");
          while (b.firstChild) li.append(b.firstChild);
          ensureBr(li);
          L.append(li);
          b.replaceWith(L);
          const prev = L.previousElementSibling;
          if (prev && prev.tagName === L.tagName && !m[2]) { prev.append(li); L.remove(); }
          caretAtStart(li);
          return true;
        });
        return;
      }
      if (!/[*_`~]/.test(data)) return;
      const t = r.startContainer;
      if (t.nodeType !== 3 || !t.parentElement || t.parentElement.closest("code, pre")) return;
      const s = t.data.slice(0, r.startOffset);
      const PATS = [
        [/(\*\*|__)(?=[^\s*_])([^*_]*?[^\s*_])\1$/, "strong"],
        [/~~(?=\S)([^~]*?\S)~~$/, "s"],
        [/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*$/, "em"],
        [/(^|[^_\w])_(?=[^\s_])([^_]*?[^\s_])_$/, "em"],
        [/`([^`]+)`$/, "code"],
      ];
      for (const [re, tag] of PATS) {
        const m = re.exec(s);
        if (!m) continue;
        const inner = tag === "strong" ? m[2] : tag === "em" ? m[2] : m[1];
        const pre = tag === "em" ? m[1].length : 0;
        const start = m.index + pre;
        const end = r.startOffset;
        commitTyping();
        run(`${tag === "strong" ? "Bold" : tag === "em" ? "Italic" : tag === "s" ? "Strikethrough" : "Code"} (Markdown)`, () => {
          const mid = t.splitText(start);
          const post = mid.splitText(end - start);
          mid.data = inner;
          const el = mk(tag);
          mid.replaceWith(el);
          el.append(mid);
          setCaret(post, 0);
          S.markEsc = el;
          return true;
        });
        return;
      }
    }
    function preCaretInfo(pre, r) {
      const before = textBefore(pre, r.startContainer, r.startOffset);
      const rr = document.createRange();
      rr.setStart(r.startContainer, r.startOffset);
      rr.setEnd(pre, pre.childNodes.length);
      const f = rr.cloneContents();
      const afterText = f.textContent;
      const afterBrs = f.querySelectorAll ? f.querySelectorAll("br").length : 0;
      return { before, afterText, afterBrs };
    }
    listen(ed, "keydown", (e) => {
      if (!S.open || e.isComposing) return;
      if (cselOn()) {
        if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); clearCells(cselCells()); return; }
        if (e.key === "Escape") { e.preventDefault(); const a = CS.a; clearCsel(); if (a) caretAtEnd(a); return; }
        if (!/^(Shift|Meta|Control|Alt)$/.test(e.key) && !((e.metaKey || e.ctrlKey) && /^[cm]$/i.test(e.key))) clearCsel();
      }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const key = k.length === 1 ? k.toLowerCase() : k;
      if (/^Arrow|^Page|^Home$|^End$/.test(k)) commitTyping();
      if (mod && !e.altKey) {
        if (key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
        if (key === "y" && !MAC) { e.preventDefault(); redo(); return; }
        if (key === "b") { e.preventDefault(); inlineCmd("bold", "Bold"); return; }
        if (key === "i") { e.preventDefault(); inlineCmd("italic", "Italic"); return; }
        if (key === "u") { e.preventDefault(); inlineCmd("underline", "Underline"); return; }
        if (key === "x" && e.shiftKey) { e.preventDefault(); inlineCmd("strikeThrough", "Strikethrough"); return; }
        if (key === "c" && e.shiftKey) { e.preventDefault(); toggleInlineCode(); return; }
        if (key === "k") { e.preventDefault(); e.stopPropagation(); openLinkEditor(); return; }
        if ((key === "8" || key === "*") && e.shiftKey) { e.preventDefault(); toggleList("ul"); return; }
        if ((key === "7" || key === "&") && e.shiftKey) { e.preventDefault(); toggleList("ol"); return; }
        if (key === "l" && e.shiftKey) { e.preventDefault(); setAlign(""); return; }
        if (key === "e" && e.shiftKey) { e.preventDefault(); setAlign("center"); return; }
        if (key === "r" && e.shiftKey) { e.preventDefault(); setAlign("right"); return; }
        if (key === "j" && e.shiftKey) { e.preventDefault(); setAlign("justify"); return; }
        if (key === "]") { e.preventDefault(); listIndent(1); return; }
        if (key === "[") { e.preventDefault(); listIndent(-1); return; }
        if (key === "\\") { e.preventDefault(); clearFormatting(); return; }
        if ((key === "." || key === ">") && e.shiftKey) { e.preventDefault(); bumpSize(1); return; }
        if ((key === "," || key === "<") && e.shiftKey) { e.preventDefault(); bumpSize(-1); return; }
        if (key === "." && !e.shiftKey) { e.preventDefault(); toggleScript("sup"); return; }
        if (key === "," && !e.shiftKey) { e.preventDefault(); toggleScript("sub"); return; }
        if (k === "Enter") { e.preventDefault(); insertPageBreak(); return; }
      }
      if (mod && e.altKey) {
        const code = e.code || "";
        const d = /^Digit([0-3])$/.exec(code) || /^Numpad([0-3])$/.exec(code);
        if (d) { e.preventDefault(); setBlockType(d[1] === "0" ? "p" : `h${d[1]}`); return; }
        if (code === "KeyF") { e.preventDefault(); insertFootnote(); return; }
      }
      if (k === "Tab" && !mod && !e.altKey) {
        const r = curRange();
        const b = r && blockOf(r.startContainer);
        if (b && /^(TD|TH)$/.test(b.tagName)) { e.preventDefault(); moveCell(e.shiftKey ? -1 : 1); return; }
        if (b && b.tagName === "LI") { e.preventDefault(); listIndent(e.shiftKey ? -1 : 1); return; }
        if (b && b.tagName === "PRE" && !e.shiftKey) { e.preventDefault(); run("Typing", () => { insertPlain("    "); return true; }); return; }
        return; // elsewhere Tab moves focus, as it should
      }
      if (k === "Enter" && !mod && !e.altKey) {
        const r = curRange();
        if (!r) return;
        const b = blockOf(r.startContainer);
        if (!b) return;
        if (b.tagName === "PRE") {
          e.preventDefault();
          const info = preCaretInfo(b, r);
          if (!e.shiftKey && r.collapsed && info.afterText === "" && blockText(b) !== "" && endsWithEmptyLine(b, r)) {
            run("End code block", () => { removeTrailingBreak(b); const p = newP(); b.after(p); caretAtStart(p); return true; });
            return;
          }
          run("New line", () => { document.execCommand("insertLineBreak"); return true; });
          return;
        }
        if (/^(TD|TH)$/.test(b.tagName)) { e.preventDefault(); run("New line", () => { document.execCommand("insertLineBreak"); return true; }); return; }
        if (e.shiftKey) return; // a line break: the browser inserts <br>
        if (b.tagName === "P" && r.collapsed && /^(-{3,}|\*{3,}|_{3,})$/.test(b.textContent.trim()) && b.parentNode === ed) {
          e.preventDefault();
          commitTyping();
          run("Horizontal line (Markdown)", () => { const hr = mk("hr"); b.replaceWith(hr); const p = newP(); hr.after(p); caretAtStart(p); return true; });
          return;
        }
        if (b.tagName === "P" && r.collapsed && /^```[\w+-]*$/.test(b.textContent.trim()) && b.parentNode === ed) {
          e.preventDefault();
          commitTyping();
          run("Code block (Markdown)", () => { const pre = mk("pre"); pre.append(mk("br")); b.replaceWith(pre); caretAtStart(pre); return true; });
          return;
        }
        if (/^H[1-6]$/.test(b.tagName) && r.collapsed && textAfter(b, r.startContainer, r.startOffset) === "" && !isEmptyBlock(b)) {
          e.preventDefault();
          run("New paragraph", () => { const p = newP(); b.after(p); caretAtStart(p); return true; });
          return;
        }
        if (b.tagName === "P" && b.parentNode && b.parentNode.tagName === "BLOCKQUOTE" && isEmptyBlock(b)) {
          e.preventDefault();
          run("End quote", () => { unquote(b); caretAtStart(b); return true; });
          return;
        }
        if (b.tagName === "LI" && isEmptyBlock(b) && ![...b.children].some((c) => /^(UL|OL)$/.test(c.tagName))) {
          e.preventDefault();
          run("End list", () => { const bm = bookmark(); if (b.parentNode.parentNode && b.parentNode.parentNode.tagName === "LI") outdentLi(b); else { const p = liftLi(b); caretAtStart(p); return true; } restoreBookmark(bm); caretAtStart(b); return true; });
          return;
        }
        return;
      }
      if (k === "Backspace" && !mod && !e.altKey) {
        const r = curRange();
        if (!r || !r.collapsed) return;
        const b = blockOf(r.startContainer);
        if (!b || textBefore(b, r.startContainer, r.startOffset) !== "" || (r.startOffset > 0 && r.startContainer.nodeType === 1 && r.startContainer.childNodes[r.startOffset - 1] && r.startContainer.childNodes[r.startOffset - 1].nodeName === "IMG")) return;
        if (blockHasImgBefore(b, r)) return;
        if (b.tagName === "LI") { e.preventDefault(); run("Outdent", () => { const bm = bookmark(); if (b.parentNode.parentNode && b.parentNode.parentNode.tagName === "LI") outdentLi(b); else liftLi(b); restoreBookmark(bm); return true; }); return; }
        if (/^H[1-6]$/.test(b.tagName) || b.tagName === "PRE") { e.preventDefault(); run("Normal text", () => { const bm = bookmark(); if (b.tagName === "PRE") preToParas(b); else retag(b, "p"); restoreBookmark(bm); if (!curRange()) caretAtStart(MOVED.get(b) || b); return true; }); return; }
        if (b.tagName === "P" && b.parentNode && b.parentNode.tagName === "BLOCKQUOTE") { e.preventDefault(); run("Remove quote", () => { const bm = bookmark(); unquote(b); restoreBookmark(bm); return true; }); return; }
        const prev = b.parentNode === ed ? b.previousElementSibling : null;
        if (prev && (prev.tagName === "HR" || prev.classList.contains("ed-doc-pb"))) { e.preventDefault(); run(prev.tagName === "HR" ? "Delete line" : "Delete page break", () => { prev.remove(); return true; }); return; }
        if (prev && prev.tagName === "TABLE") { e.preventDefault(); if (isEmptyBlock(b)) run("Delete paragraph", () => { const last = prev.querySelector("tr:last-child > :last-child"); b.remove(); if (last) caretAtEnd(last); return true; }); return; }
        return;
      }
      if (k === "Delete" && !mod && !e.altKey) {
        const r = curRange();
        if (!r || !r.collapsed) return;
        const b = blockOf(r.startContainer);
        if (!b || b.parentNode !== ed || textAfter(b, r.startContainer, r.startOffset) !== "") return;
        const next = b.nextElementSibling;
        if (next && (next.tagName === "HR" || next.classList.contains("ed-doc-pb"))) { e.preventDefault(); run(next.tagName === "HR" ? "Delete line" : "Delete page break", () => { next.remove(); return true; }); }
        else if (next && next.tagName === "TABLE") e.preventDefault();
      }
    });
    function blockHasImgBefore(b, r) {
      const rr = document.createRange();
      rr.setStart(b, 0);
      try { rr.setEnd(r.startContainer, r.startOffset); } catch { return false; }
      return Boolean(rr.cloneContents().querySelector("img,br"));
    }
    function endsWithEmptyLine(pre, r) {
      // caret at the very end, and the line it is on is empty (the content before it ends with a line break)
      const rr = document.createRange();
      rr.setStart(pre, 0);
      rr.setEnd(r.startContainer, r.startOffset);
      const f = rr.cloneContents();
      let s = "";
      (function walk(n) { for (const c of n.childNodes) { if (c.nodeType === 3) s += c.data; else if (c.nodeName === "BR") s += "\n"; else walk(c); } })(f);
      return s.endsWith("\n") || s === "";
    }
    function removeTrailingBreak(pre) {
      for (;;) {
        const last = pre.lastChild;
        if (!last) break;
        if (last.nodeName === "BR") { last.remove(); continue; }
        if (last.nodeType === 3 && /\n$/.test(last.data)) { last.data = last.data.replace(/\n+$/, ""); if (!last.data) last.remove(); continue; }
        if (last.nodeType === 3 && !last.data) { last.remove(); continue; }
        break;
      }
      if (!pre.firstChild) pre.remove();
    }

    // pointer: pictures, links, saving the selection
    listen(ed, "mousedown", () => { commitTyping(); });
    // chosen cells: press in a cell and drag into another one of the same table, or Shift+click a second cell
    listen(ed, "pointerdown", (e) => {
      if (e.button !== 0) return;
      const cell = cellOf(e.target);
      if (e.shiftKey && cell) {
        const from = (cselOn() && CS.a) || cellAtCaret();
        if (from && from !== cell && from.closest("table") === cell.closest("table")) { e.preventDefault(); setCsel(from, cell); return; }
      }
      clearCsel();
      CS.down = cell && e.pointerType !== "touch" ? { cell, id: e.pointerId } : null;
    });
    listen(ed, "pointermove", (e) => {
      if (CS.down && e.pointerId === CS.down.id && (e.buttons & 1)) {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const cell = cellOf(el);
        if (cell && cell.closest("table") === CS.down.cell.closest("table") && (cell !== CS.down.cell || cselOn())) {
          if (cell !== CS.b || !cselOn()) setCsel(CS.down.cell, cell);
        }
        return;
      }
      if (CR.drag || e.pointerType === "touch") return;
      const t = e.target.closest && e.target.closest("table");
      if (t && inEd(t) && t !== CR.table) { CR.table = t; placeColUi(); }
    });
    listen(window, "pointerup", () => { CS.down = null; });
    listen(ed, "click", (e) => {
      const img = e.target.closest && e.target.closest("img");
      if (img && inEd(img)) { e.preventDefault(); selectImage(img); return; }
      const fn = e.target.closest && e.target.closest("sup.ed-doc-fn");
      if (fn && inEd(fn)) { e.preventDefault(); openNoteEditor(fn); return; }
      const a = e.target.closest && e.target.closest("a");
      if (a && inEd(a) && (e.metaKey || e.ctrlKey)) { const href = a.getAttribute("href") || ""; if (/^(https?:|mailto:)/i.test(href)) { e.preventDefault(); window.open(href, "_blank", "noopener,noreferrer"); } else if (/^#./.test(href)) { e.preventDefault(); jumpToAnchor(href); } }
    });
    // Keep the selection when focus leaves the page for a toolbar field (the size box, reached with Tab or a click):
    // the selectionchange below runs a frame later, when the selection is already gone.
    listen(ed, "blur", () => { const o = selOffsets(); if (o) S.saved = o; });
    let selRaf = 0;
    listen(document, "selectionchange", () => {
      if (disposed || selRaf) return;
      selRaf = requestAnimationFrame(() => {
        selRaf = 0;
        if (disposed) return;
        const o = selOffsets();
        if (o) S.saved = o;
        const r = curRange();
        // the caret moved out of the chosen cells (arrow keys, a tap, a find): they are no longer chosen
        if (r && r.collapsed && cselOn() && !cselCells().includes(cellOf(r.startContainer))) clearCsel();
        if (S.imgSel && !(r && r.startContainer === S.imgSel.parentNode && r.endOffset - r.startOffset === 1 && r.startContainer.childNodes[r.startOffset] === S.imgSel)) hideImageUi();
        refreshToolbar();
        showLinkBubble();
        markOutline();
        if (r && !r.collapsed) refreshStats(); else if (ui.stats.dataset.sel) refreshStats();
      });
    });

    /* ================================================================ toolbar state */
    function refreshToolbar() {
      const r = curRange() || null;
      const open = S.open;
      for (const b of Object.values(TB)) b.disabled = !open;
      if (!open) return;
      const n = r ? (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement) : null;
      const anc = (sel) => Boolean(n && n.closest(sel) && inEd(n.closest(sel)));
      const qs = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
      const inPre = anc("pre");
      const press = (id, on) => TB[id] && TB[id].setAttribute("aria-pressed", String(Boolean(on)));
      press("bold", r && (anc("strong,b") || (qs("bold") && !anc("h1,h2,h3,h4,h5,h6,th"))));
      press("italic", r && (anc("em,i") || qs("italic")));
      press("underline", r && (anc("u") || (qs("underline") && !anc("a"))));
      press("strike", r && (anc("s,strike,del") || qs("strikeThrough")));
      press("code", r && anc("code") && !inPre);
      press("link", r && anc("a"));
      const li = n && n.closest("li");
      press("ul", li && inEd(li) && li.parentNode.tagName === "UL");
      press("ol", li && inEd(li) && li.parentNode.tagName === "OL");
      const b = r ? blockOf(r.startContainer) : null;
      const al = b ? (b.style.textAlign || "") : "";
      press("alignL", b && !/center|right|justify/.test(al));
      press("alignC", al === "center");
      press("alignR", al === "right");
      press("alignJ", al === "justify");
      let style = "p";
      if (b) {
        if (/^H[1-6]$/.test(b.tagName)) style = b.tagName.toLowerCase();
        else if (b.tagName === "PRE") style = "code";
        else if (b.parentNode && b.parentNode.tagName === "BLOCKQUOTE") style = "quote";
        else if (b.tagName === "LI") style = "li";
      }
      const lbl = style === "li" ? "List" : style === "h4" || style === "h5" || style === "h6" ? `Heading ${style[1]}` : (STYLES.find((s) => s[0] === style) || STYLES[0])[1];
      ui.styleBtn.firstChild.textContent = lbl;
      const inCell = Boolean(n && n.closest("td,th") && inEd(n.closest("td,th")));
      ui.tableOps.hidden = !inCell;
      if (inCell && !CR.drag) { const t = n.closest("table"); if (t !== CR.table) CR.table = t; }
      placeColUi();
      TB.table.hidden = inCell;
      for (const id of ["ul", "ol", "indent", "outdent"]) TB[id].disabled = inCell || inPre;
      TB.indent.disabled = TB.indent.disabled || !li;
      TB.outdent.disabled = TB.outdent.disabled || !li;
      for (const id of ["bold", "italic", "underline", "strike", "code", "link", "color", "highlight", "sup", "sub", "sizeUp", "sizeDown", "font", "footnote", "spacing"]) if (inPre && TB[id]) TB[id].disabled = true;
      ui.sizeIn.disabled = !open || inPre;
      press("sup", r && anc("sup:not(.ed-doc-fn)"));
      press("sub", r && anc("sub"));
      const m = runAt(r) || {};
      ui.fontBtn.firstChild.textContent = m.ff || "Default";
      ui.fontBtn.title = m.ff ? `Font: ${m.ff}` : "Font";
      if (document.activeElement !== ui.sizeIn) ui.sizeIn.value = String(m.fs || m.size || 12);
      TB.color.style.setProperty("--swc", m.fg || "var(--ed-ink, #1d1f23)");
      TB.highlight.style.setProperty("--swc", m.bg || "transparent");
      TB.highlight.classList.toggle("is-none", !m.bg);
      press("spacing", b && Boolean(b.style.lineHeight));
    }

    /* ================================================================ menus and popovers */
    let pop = null;
    function closePop() {
      if (!pop) return;
      const p = pop;
      pop = null;
      p.el.remove();
      if (p.anchor && !p.noAria) p.anchor.setAttribute("aria-expanded", "false");
      if (typeof p.onClose === "function") p.onClose();
    }
    function openPop(anchor, content, o) {
      closePop();
      const opt = o || {};
      const el = h("div", { class: `ed-doc-pop ${opt.cls || ""}`, role: opt.role || "dialog", "aria-label": opt.label || "" }, content);
      root.append(el);
      pop = { el, anchor, onEsc: opt.onEsc, noAria: Boolean(opt.noAria) };
      if (anchor && !opt.noAria) anchor.setAttribute("aria-expanded", "true");
      const rr = root.getBoundingClientRect();
      const ar = anchor ? anchor.getBoundingClientRect() : { left: rr.left + 20, bottom: rr.top + 100, top: rr.top + 100 };
      const w = el.offsetWidth, hh = el.offsetHeight;
      let x = ar.left - rr.left, y = ar.bottom - rr.top + 6;
      if (y + hh > rr.height - 8) y = Math.max(8, ar.top - rr.top - hh - 6);
      x = clamp(x, 8, Math.max(8, rr.width - w - 8));
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      if (opt.focus) setTimeout(() => { if (opt.focus.isConnected) { opt.focus.focus(); if (opt.focus.select) opt.focus.select(); } }, 0);
      return el;
    }
    listen(document, "pointerdown", (e) => { if (pop && !pop.el.contains(e.target) && !(pop.anchor && pop.anchor.contains(e.target))) closePop(); }, true);
    function menuItem(label, onClick, o) {
      const opt = o || {};
      const b = h("button", { type: "button", role: "menuitem", class: `ed-doc-menuitem${opt.cls ? " " + opt.cls : ""}`, disabled: Boolean(opt.disabled), onClick: () => { closePop(); onClick(); } }, opt.icon ? ico(opt.icon, 16) : null, h("span", { class: "ed-doc-menulbl", text: label }), opt.keys ? h("kbd", { text: opt.keys }) : null);
      b.addEventListener("mousedown", (e) => e.preventDefault());
      return b;
    }
    function menuKeys(menu) {
      menu.addEventListener("keydown", (e) => {
        const items = [...menu.querySelectorAll("button:not(:disabled)")];
        const i = items.indexOf(document.activeElement);
        if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
        else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
      });
    }
    const toggled = (anchor) => { if (pop && pop.anchor === anchor) { closePop(); return true; } return false; };
    function openStyleMenu() {
      if (!S.open || toggled(ui.styleBtn)) return;
      const keys = { p: `${ALT}${MOD}0`, h1: `${ALT}${MOD}1`, h2: `${ALT}${MOD}2`, h3: `${ALT}${MOD}3` };
      const menu = h("div", { class: "ed-doc-menu", role: "menu" }, STYLES.map(([id, label]) => menuItem(label, () => setBlockType(id), { cls: `ed-doc-mi--${id}`, keys: TOUCH ? null : keys[id] })));
      menuKeys(menu);
      openPop(ui.styleBtn, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    function openTableMenu() {
      if (toggled(ui.tableOps)) return;
      const cell = cellAtCaret();
      if (!cell) return;
      const table = cell.closest("table");
      const isHead = table.querySelector(":scope > thead") !== null;
      const chosen = cselOn() ? cselCells() : [];
      const M = tableMap(table), p = M.pos(cell);
      const right = p && M.grid[p.r][p.c + cell.colSpan], below = p && M.grid[p.r + cell.rowSpan] && M.grid[p.r + cell.rowSpan][p.c];
      const merged = cell.colSpan > 1 || cell.rowSpan > 1;
      const hasWidths = Boolean(table.querySelector(":scope > colgroup"));
      const menu = h("div", { class: "ed-doc-menu", role: "menu" },
        chosen.length > 1 ? menuItem(`Merge ${chosen.length} cells`, () => mergeCells(chosen), { icon: "merge" }) : null,
        !chosen.length && right && right !== cell ? menuItem("Merge with the cell on the right", () => mergeCells(mergeBlock(cell, right)), { icon: "merge" }) : null,
        !chosen.length && below && below !== cell ? menuItem("Merge with the cell below", () => mergeCells(mergeBlock(cell, below)), { icon: "merge" }) : null,
        merged && !chosen.length ? menuItem("Split cell", () => splitCell(), { icon: "split" }) : null,
        menuItem(chosen.length > 1 ? `Colour of ${chosen.length} cells…` : "Cell colour…", () => openCellColor(), { icon: "fill" }),
        hasWidths ? menuItem("Even column widths", () => evenColumns(table)) : null,
        h("hr", { class: "ed-doc-menusep" }),
        menuItem("Insert row above", () => tableOp("rowAbove")),
        menuItem("Insert row below", () => tableOp("rowBelow")),
        menuItem("Insert column left", () => tableOp("colLeft")),
        menuItem("Insert column right", () => tableOp("colRight")),
        h("hr", { class: "ed-doc-menusep" }),
        menuItem("Delete row", () => tableOp("delRow")),
        menuItem("Delete column", () => tableOp("delCol")),
        h("hr", { class: "ed-doc-menusep" }),
        menuItem(isHead ? "Header row: on" : "Header row: off", () => tableOp("header"), { icon: isHead ? "check" : null }),
        menuItem("Delete table", () => tableOp("delTable"), { icon: "trash", cls: "is-danger" }));
      menuKeys(menu);
      openPop(ui.tableOps, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    function openTablePicker() {
      if (!S.open || toggled(TB.table)) return;
      const N = 8;
      let rr = 3, cc = 3;
      const lbl = h("div", { class: "ed-doc-gridlbl", "aria-live": "polite" });
      const cells = [];
      const grid = h("div", { class: "ed-doc-grid", role: "grid", "aria-label": "Table size" });
      const paint = () => { cells.forEach((b) => b.classList.toggle("is-on", Number(b.dataset.r) <= rr && Number(b.dataset.c) <= cc)); lbl.textContent = `${rr} × ${cc} table`; };
      for (let r = 1; r <= N; r++) for (let c = 1; c <= N; c++) {
        const b = h("button", { type: "button", class: "ed-doc-gridcell", "aria-label": `${r} rows by ${c} columns`, dataset: { r, c } });
        b.addEventListener("mouseenter", () => { rr = r; cc = c; paint(); });
        b.addEventListener("focus", () => { rr = r; cc = c; paint(); });
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => { closePop(); insertTable(r, c); });
        cells.push(b);
        grid.append(b);
      }
      grid.addEventListener("keydown", (e) => {
        const map = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
        const d = map[e.key];
        if (!d) return;
        e.preventDefault();
        rr = clamp(rr + d[0], 1, N); cc = clamp(cc + d[1], 1, N);
        cells[(rr - 1) * N + (cc - 1)].focus();
      });
      paint();
      openPop(TB.table, h("div", { class: "ed-doc-tablepick" }, grid, lbl), { label: "Insert table", cls: "ed-doc-pop--grid", onEsc: () => focusEditor() });
    }

    /* ================================================================ font, colour and spacing popovers */
    function openFontMenu() {
      if (!S.open || toggled(ui.fontBtn)) return;
      S.saved = selOffsets() || S.saved;
      const cur = (runAt(curRange()) || {}).ff || "";
      const menu = h("div", { class: "ed-doc-menu ed-doc-fontmenu", role: "menu" },
        menuItem("Default font", () => styleRun("ff", null, "Default font"), { icon: !cur ? "check" : null }),
        h("hr", { class: "ed-doc-menusep" }),
        FONTS.map((f) => { const b = menuItem(f, () => styleRun("ff", f, `Font ${f}`), { icon: cur.toLowerCase() === f.toLowerCase() ? "check" : null }); b.querySelector(".ed-doc-menulbl").style.fontFamily = `${quoteFont(f)}, ${fontFallback(f)}`; return b; }),
        cur && !FONTS.some((f) => f.toLowerCase() === cur.toLowerCase()) ? menuItem(cur, () => {}, { icon: "check", disabled: true }) : null);
      menuKeys(menu);
      openPop(ui.fontBtn, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    const TEXT_COLORS = [["Dark red", "#980000"], ["Red", "#e00000"], ["Orange", "#e67700"], ["Gold", "#bf9000"], ["Green", "#38761d"], ["Teal", "#127c7c"], ["Blue", "#1155cc"], ["Navy", "#073763"], ["Purple", "#674ea7"], ["Magenta", "#a61c76"],
      ["Light red", "#e06666"], ["Light orange", "#f6b26b"], ["Yellow", "#f1c232"], ["Light green", "#6aa84f"], ["Cyan", "#45a5b8"], ["Light blue", "#6fa8dc"], ["Cornflower", "#4a86e8"], ["Lavender", "#8e7cc3"], ["Pink", "#c27ba0"], ["Grey", "#757575"]];
    const MARK_COLORS = [["Yellow", "#ffff00"], ["Green", "#b6f5a3"], ["Cyan", "#a6f0f5"], ["Pink", "#ffc2e2"], ["Orange", "#ffd8a8"], ["Light yellow", "#fff2cc"], ["Light green", "#d9ead3"], ["Light blue", "#cfe2f3"], ["Light purple", "#d9d2e9"], ["Light grey", "#e6e6e6"]];
    function openColorPop(kind) {
      const btn = kind === "fg" ? TB.color : TB.highlight;
      if (!S.open || toggled(btn)) return;
      S.saved = selOffsets() || S.saved;
      const label = kind === "fg" ? "Text colour" : "Highlight colour";
      const cur = (runAt(curRange()) || {})[kind] || "";
      const pick = (hex, name) => { closePop(); focusEditor(); styleRun(kind, hex, hex ? `${label}: ${name}` : kind === "fg" ? "Automatic text colour" : "No highlight"); };
      const sw = ([name, hex]) => { const b = h("button", { type: "button", class: "ed-doc-sw", title: name, "aria-label": name, "aria-pressed": String(cur === hex), "data-color": hex, style: `--sw: ${hex}`, onClick: () => pick(hex, name) }); b.addEventListener("mousedown", (e) => e.preventDefault()); return b; };
      const custom = h("input", { type: "color", class: "ed-doc-swcustom", "aria-label": "Custom colour", value: /^#[0-9a-f]{6}$/.test(cur) ? cur : kind === "fg" ? "#e00000" : "#ffff00" });
      custom.addEventListener("change", () => pick(custom.value.toLowerCase(), custom.value));
      const none = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm ed-doc-swnone", onClick: () => pick(null) }, kind === "fg" ? "Automatic" : "None");
      none.addEventListener("mousedown", (e) => e.preventDefault());
      const grid = h("div", { class: "ed-doc-swgrid", role: "group", "aria-label": label }, (kind === "fg" ? TEXT_COLORS : MARK_COLORS).map(sw));
      grid.addEventListener("keydown", (e) => {
        const items = [...grid.children];
        const i = items.indexOf(document.activeElement);
        const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 }[e.key];
        if (i < 0 || !d) return;
        e.preventDefault();
        (items[clamp(i + d, 0, items.length - 1)]).focus();
      });
      openPop(btn, h("div", { class: "ed-doc-colors" }, h("div", { class: "ed-doc-swhead" }, none, h("label", { class: "ed-doc-swcustomlbl" }, custom, h("span", { text: "Custom" }))), grid), { label, cls: "ed-doc-pop--colors", onEsc: () => focusEditor() });
      setTimeout(() => { const on = grid.querySelector('[aria-pressed="true"]') || grid.firstChild; if (on && document.activeElement !== ed) on.focus({ preventScroll: true }); }, 0);
    }
    const SPACINGS = [[1, "Single"], [1.15, "1.15"], [1.5, "1.5"], [2, "Double"]];
    function openSpacingMenu() {
      if (!S.open || toggled(TB.spacing)) return;
      S.saved = selOffsets() || S.saved;
      const r = curRange();
      const b = r ? blockOf(r.startContainer) : null;
      const cur = b && b.style.lineHeight ? Number(b.style.lineHeight) : 0;
      const menu = h("div", { class: "ed-doc-menu", role: "menu" },
        SPACINGS.map(([v, l]) => menuItem(l, () => setSpacing(v), { icon: cur === v ? "check" : null })),
        menuItem("Page default", () => setSpacing(0), { icon: !cur ? "check" : null }));
      menuKeys(menu);
      openPop(TB.spacing, menu, { role: "presentation", cls: "ed-doc-pop--menu" });
    }
    function setSpacing(v) {
      run(v ? `Line spacing ${v}` : "Default line spacing", () => {
        const r = ensureRange();
        const blocks = selectedBlocks(r).filter((b) => b.tagName !== "PRE" && !/^(TD|TH)$/.test(b.tagName));
        if (!blocks.length) return false;
        for (const b of blocks) { b.style.lineHeight = v ? String(v) : ""; if (!b.getAttribute("style")) b.removeAttribute("style"); }
        return true;
      });
    }
    /** Superscript or subscript on the selection, or off when it all has it already. */
    function toggleScript(tag) {
      if (!S.open) return;
      const r0 = ensureRange();
      if (!r0 || r0.collapsed) { toast("Select some text first.", "info"); return; }
      run(tag === "sup" ? "Superscript" : "Subscript", () => {
        const r = curRange();
        if (!r) return false;
        const nodes = splitTextNodes(r).filter((n) => !n.parentElement.closest("pre, .ed-doc-fn, .oxi-field"));
        if (!nodes.length) return false;
        const T = tag.toUpperCase(), other = tag === "sup" ? "SUB" : "SUP";
        const has = (n) => { for (let p = n.parentElement; p && p !== ed; p = p.parentElement) if (p.tagName === T && !p.classList.contains("ed-doc-fn")) return p; return null; };
        const all = nodes.every(has);
        for (const n of nodes) {
          for (let p = n.parentElement; p && p !== ed; p = p.parentElement) if ((p.tagName === T || p.tagName === other) && !p.classList.contains("ed-doc-fn")) { isolate(n, p); unwrap(p); break; }
          if (!all) { const w = mk(tag); n.replaceWith(w); w.append(n); }
        }
        for (const b of new Set(nodes.map(blockOf).filter(Boolean))) { mergeAdjacentIn(b, T); b.normalize(); }
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (first.isConnected && last.isConnected) getSelection().setBaseAndExtent(first, 0, last, last.data.length);
        return true;
      });
    }
    function mergeAdjacentIn(b, T) {
      for (const e of [...b.querySelectorAll(T)]) { const nx = e.nextSibling; if (e.isConnected && nx && nx.nodeType === 1 && nx.tagName === T && !nx.classList.contains("ed-doc-fn") && !e.classList.contains("ed-doc-fn")) { while (nx.firstChild) e.append(nx.firstChild); nx.remove(); } }
    }

    /* ================================================================ footnotes */
    function renumberNotes() {
      const all = [...ed.querySelectorAll("sup.ed-doc-fn")];
      all.forEach((n, i) => { const t = String(i + 1); if (n.textContent !== t) n.textContent = t; n.setAttribute("contenteditable", "false"); n.title = n.getAttribute("data-note") || "Empty footnote"; });
      ui.notes.textContent = "";
      ui.notes.hidden = !all.length;
      if (!all.length) return;
      ui.notes.append(h("div", { class: "ed-doc-notes-rule", "aria-hidden": "true" }), h("ol", { class: "ed-doc-notes-list", "aria-label": "Footnotes" }, all.map((n, i) => h("li", {}, h("button", { type: "button", class: "ed-doc-fnitem", onClick: () => openNoteEditor(n) }, h("span", { class: "ed-doc-fnitem-n", text: `${i + 1}` }), h("span", { class: "ed-doc-fnitem-t", text: n.getAttribute("data-note") || "Empty footnote: click to write it" }))))));
    }
    function insertFootnote() {
      if (!S.open) return;
      const r0 = ensureRange();
      if (!r0) return;
      if (blockOf(r0.startContainer) && blockOf(r0.startContainer).closest("pre")) { toast("Footnotes cannot go inside a code block.", "info"); return; }
      let chip = null;
      run("Footnote", () => {
        const r = curRange();
        if (!r) return false;
        r.collapse(false);
        chip = mk("sup");
        chip.className = "ed-doc-fn";
        chip.setAttribute("contenteditable", "false");
        chip.setAttribute("data-note", "");
        chip.textContent = "#";
        r.insertNode(chip);
        const after = chip.parentNode;
        setCaret(after, [...after.childNodes].indexOf(chip) + 1);
        renumberNotes();
        return true;
      });
      if (chip && chip.isConnected) openNoteEditor(chip, true);
    }
    function openNoteEditor(chip, fresh) {
      if (!chip || !chip.isConnected) return;
      const ta = h("textarea", { class: "ed-doc-input ed-doc-notein", rows: "4", maxlength: "4000", "aria-label": `Footnote ${chip.textContent}`, placeholder: "Footnote text" });
      ta.value = chip.getAttribute("data-note") || "";
      const save = () => {
        const v = ta.value.replace(/\s+/g, " ").trim();
        if (v === (chip.getAttribute("data-note") || "")) return;
        run("Edit footnote", () => { if (!chip.isConnected) return false; chip.setAttribute("data-note", v); renumberNotes(); return true; });
      };
      const del = () => {
        if (pop) pop.onClose = null;
        closePop();
        run("Delete footnote", () => { if (!chip.isConnected) return false; const p = chip.parentNode, i = [...p.childNodes].indexOf(chip); chip.remove(); setCaret(p, i); renumberNotes(); return true; });
        focusEditor();
      };
      ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); closePop(); focusEditor(); } });
      const box = h("div", { class: "ed-doc-noteed" },
        h("div", { class: "ed-doc-lbl", text: `Footnote ${chip.textContent}` }), ta,
        h("div", { class: "ed-doc-noteed-btns" },
          h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", onClick: del }, ico("trash", 14), "Delete"),
          h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--primary ed-doc-btn--sm", onClick: () => { save(); closePop(); focusEditor(); } }, "Done")));
      chip.scrollIntoView({ block: "nearest" });
      openPop(chip, box, { label: "Footnote", cls: "ed-doc-pop--note", focus: ta, noAria: true, onEsc: () => focusEditor() });
      pop.onClose = save;
      if (fresh) ta.placeholder = "Write the footnote. It is printed at the bottom of the page.";
    }

    /* ================================================================ headers, footers and page numbers */
    function fragHtml(f) {
      if (!f) return "";
      const d = mk("div");
      d.append(f);
      if (!/\S/.test(d.textContent) && !d.querySelector("img,.oxi-field")) return "";
      return d.innerHTML;
    }
    function paintHeaderFooter() {
      for (const [key, el] of [["head", ui.hdr], ["foot", ui.ftr]]) {
        const html = (S.hf && S.hf[key]) || "";
        el.innerHTML = html;
        for (const img of el.querySelectorAll("img")) { const rec = IMGS.get(img.getAttribute("data-id") || ""); if (rec) img.setAttribute("src", rec.url); else img.remove(); }
        el.hidden = !html;
      }
      root.classList.toggle("has-head", Boolean(S.hf && S.hf.head));
      root.classList.toggle("has-foot", Boolean(S.hf && S.hf.foot));
    }
    function openHeaderFooter(focusKey) {
      if (!S.open) return;
      commitTyping();
      closePop();
      const areas = {};
      const mkArea = (key, title) => {
        const area = h("div", { class: "ed-doc-hfedit", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": title, spellcheck: "true", "data-key": key });
        area.innerHTML = (S.hf && S.hf[key]) || "";
        for (const img of area.querySelectorAll("img")) { const rec = IMGS.get(img.getAttribute("data-id") || ""); if (rec) img.setAttribute("src", rec.url); else img.remove(); }
        if (!area.firstChild) area.append(newP());
        areas[key] = area;
        const blockAt = () => {
          const sel = getSelection();
          let n = sel && sel.rangeCount && area.contains(sel.anchorNode) ? sel.anchorNode : area.firstChild;
          while (n && n.parentNode !== area) n = n.parentNode;
          if (!n || n.nodeType !== 1) { const p = newP(); area.append(p); n = p; }
          return n;
        };
        const insertField = (kind) => {
          area.focus();
          const sel = getSelection();
          let r = sel.rangeCount && area.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
          if (!r) { r = document.createRange(); const b = blockAt(); r.selectNodeContents(b); r.collapse(false); }
          r.deleteContents();
          const f = mk("span"); f.className = "oxi-field"; f.setAttribute("data-field", kind); f.setAttribute("contenteditable", "false"); f.textContent = "#";
          r.insertNode(f);
          const sp = document.createTextNode(" ");
          f.after(sp);
          sel.removeAllRanges(); const after = document.createRange(); after.setStart(sp, 1); after.collapse(true); sel.addRange(after);
          for (const br of [...f.parentNode.querySelectorAll(":scope > br")]) if (br.previousSibling || br.nextSibling) br.remove();
        };
        const align = (a) => { const b = blockAt(); b.style.textAlign = a; if (!b.getAttribute("style")) b.removeAttribute("style"); area.focus(); };
        const tool = (icon, label, fn) => { const b = h("button", { type: "button", class: "ed-doc-tb", title: label, "aria-label": label, onClick: fn }, ico(icon)); b.addEventListener("mousedown", (e) => e.preventDefault()); return b; };
        const txt = (text, label, fn) => { const b = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm", title: label, onClick: fn }, text); b.addEventListener("mousedown", (e) => e.preventDefault()); return b; };
        return h("section", { class: "ed-doc-hfsec" },
          h("div", { class: "ed-doc-hfhead" }, h("h3", { text: title }),
            h("div", { class: "ed-doc-hftools", role: "toolbar", "aria-label": `${title} tools` },
              tool("alignL", "Align left", () => align("")), tool("alignC", "Center", () => align("center")), tool("alignR", "Align right", () => align("right")),
              txt("Page number", "Insert the page number", () => insertField("page-number")),
              txt("Page count", "Insert the number of pages", () => insertField("page-count")),
              tool("trash", `Clear the ${title.toLowerCase()}`, () => { area.textContent = ""; area.append(newP()); area.focus(); }))),
          area);
      };
      const presets = h("div", { class: "ed-doc-hfpresets" },
        h("span", { class: "ed-doc-lbl", text: "Quick page numbers" }),
        ...[["Centered: 1", '<p style="text-align: center;">{n}</p>'], ["Right: Page 1 of 3", '<p style="text-align: right;">Page {n} of {c}</p>'], ["Centered: 1 / 3", '<p style="text-align: center;">{n} / {c}</p>']].map(([label, tpl]) => {
          const b = h("button", { type: "button", class: "ed-doc-chip", onClick: () => {
            const f = (k) => `<span class="oxi-field" data-field="${k}" contenteditable="false">#</span>`;
            areas.foot.innerHTML = tpl.replace("{n}", f("page-number")).replace("{c}", f("page-count"));
            areas.foot.focus();
          } }, label);
          return b;
        }));
      const body = h("div", { class: "ed-doc-hfbody" },
        mkArea("head", "Header"), mkArea("foot", "Footer"), presets,
        h("p", { class: "ed-doc-hint", text: "Headers and footers repeat on every page of the exported Word, OpenDocument, RTF and PDF files. # stands for the page number or the page count." }));
      const read = (area) => {
        const res = sanitize(area, { keepEmpty: false, headerFooter: false });
        for (const n of res.frag.querySelectorAll ? res.frag.querySelectorAll("sup.ed-doc-fn, .ed-doc-pb") : []) n.remove();
        return fragHtml(res.frag);
      };
      dialog({
        title: "Header and footer", cls: "ed-doc-dlg--wide ed-doc-dlg--hf", body, focusFirst: false,
        onClose: () => focusEditor(),
        actions: [
          { label: "Remove both", id: "remove", onClick: (c) => { c.close(); applyHf({ head: "", foot: "" }); } },
          { label: "Cancel", onClick: (c) => c.close() },
          { label: "Apply", kind: "primary", id: "apply", onClick: (c) => { const v = { head: read(areas.head), foot: read(areas.foot) }; c.close(); applyHf(v); } },
        ],
      });
      setTimeout(() => { const a = areas[focusKey] || areas.head; a.focus(); const r = document.createRange(); r.selectNodeContents(a); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }, 0);
    }
    function applyHf(v) {
      if (v.head === S.hf.head && v.foot === S.hf.foot) return;
      run(!v.head && !v.foot ? "Remove header and footer" : "Header and footer", () => { S.hf = { head: v.head, foot: v.foot }; paintHeaderFooter(); return true; });
      say(!v.head && !v.foot ? "Header and footer removed" : "Header and footer updated");
    }

    /* ================================================================ page setup dialog */
    function openPageSetup() {
      if (!S.open) return;
      commitTyping();
      closePop();
      const st = pageState();
      const inch = st.page === "letter" || st.page === "legal";
      const unit = inch ? "in" : "cm";
      const toU = (pt) => Math.round((inch ? pt / 72 : (pt / 72) * 2.54) * 100) / 100;
      const fromU = (v) => (inch ? v * 72 : (v / 2.54) * 72);
      const seg = (label, opts, value, onPick) => {
        const g = h("div", { class: "ed-doc-segs", role: "group", "aria-label": label }, opts.map(([v, l]) => h("button", { type: "button", "data-v": v, "aria-pressed": String(v === value), onClick: () => { for (const b of g.children) b.setAttribute("aria-pressed", String(b.dataset.v === v)); onPick(v); preview(); } }, l)));
        return g;
      };
      const sizeSeg = seg("Paper size", Object.entries(PAGE_SIZES).map(([k, v]) => [k, v.label]).concat(st.page === "custom" ? [["custom", "Custom"]] : []), st.page, (v) => { st.page = v; });
      const orientSeg = seg("Orientation", [["portrait", "Portrait"], ["landscape", "Landscape"]], st.landscape ? "landscape" : "portrait", (v) => { st.landscape = v === "landscape"; });
      const mIns = ["Top", "Right", "Bottom", "Left"].map((l, i) => h("input", { type: "number", class: "ed-doc-input ed-doc-num", min: "0", max: inch ? "4" : "10", step: inch ? "0.05" : "0.1", value: String(toU(st.margins[i])), "aria-label": `${l} margin in ${unit === "in" ? "inches" : "centimetres"}`, onInput: () => { st.margins = mIns.map((x) => fromU(Math.max(0, parseFloat(x.value) || 0))); syncPreset(); preview(); } }));
      const presetSeg = seg("Margins", MARGIN_PRESETS.map(([k, l]) => [k, l]), "", (v) => { const p = MARGIN_PRESETS.find((x) => x[0] === v); st.margins = p[2].slice(); mIns.forEach((x, i) => { x.value = String(toU(st.margins[i])); }); });
      const syncPreset = () => { const hit = MARGIN_PRESETS.find((p) => p[2].every((x, i) => Math.abs(x - st.margins[i]) < 1)); for (const b of presetSeg.children) b.setAttribute("aria-pressed", String(Boolean(hit) && b.dataset.v === hit[0])); };
      syncPreset();
      const pv = h("div", { class: "ed-doc-pspv", "aria-hidden": "true" }, h("div", { class: "ed-doc-pspv-text" }));
      const note = h("p", { class: "ed-doc-hint" });
      function preview() {
        const sz = PAGE_SIZES[st.page] || { w: st.pw, h: st.ph };
        let w = sz.w, hh = sz.h;
        if (st.landscape) [w, hh] = [Math.max(w, hh), Math.min(w, hh)];
        const k = 96 / Math.max(w, hh);
        pv.style.width = `${w * k}px`; pv.style.height = `${hh * k}px`;
        const [t, r, b, l] = st.margins;
        Object.assign(pv.firstChild.style, { top: `${t * k}px`, right: `${r * k}px`, bottom: `${b * k}px`, left: `${l * k}px` });
        const bad = r + l > w * 0.8 || t + b > hh * 0.8;
        note.textContent = bad ? "These margins leave almost no room for text." : `${toU(w)} × ${toU(hh)} ${unit}, writing area ${toU(Math.max(0, w - r - l))} × ${toU(Math.max(0, hh - t - b))} ${unit}.`;
        note.classList.toggle("ed-doc-warn", bad);
        dlg.btns.apply.disabled = bad;
      }
      const fld = (label, ctl) => h("div", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: label }), ctl);
      const body = h("div", { class: "ed-doc-psbody" },
        h("div", { class: "ed-doc-form" },
          fld("Paper size", sizeSeg), fld("Orientation", orientSeg), fld("Margins", presetSeg),
          h("div", { class: "ed-doc-psm" }, ["Top", "Right", "Bottom", "Left"].map((l, i) => h("label", { class: "ed-doc-psmf" }, h("span", { text: l }), mIns[i], h("span", { class: "ed-doc-unit", text: unit })))),
          note),
        pv);
      const dlg = dialog({
        title: "Page setup", cls: "ed-doc-dlg--ps", body, focusFirst: false,
        onClose: () => focusEditor(),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Apply", kind: "primary", id: "apply", onClick: (c) => { c.close(); applyPageSetup(st); } }],
      });
      preview();
      setTimeout(() => { const on = sizeSeg.querySelector('[aria-pressed="true"]'); if (on) on.focus(); }, 0);
    }
    function applyPageSetup(st) {
      const before = JSON.stringify(pageState());
      run("Page setup", () => { setPage({ page: st.page, landscape: st.landscape, margins: st.margins, pw: st.pw, ph: st.ph }, true); return JSON.stringify(pageState()) !== before; });
      say(`Page: ${(PAGE_SIZES[S.page] || { label: "custom" }).label} ${S.landscape ? "landscape" : "portrait"}`);
    }

    /* ================================================================ dialogs */
    let dlgSeq = 0;
    function dialog(o) {
      const tid = `ed-doc-dt-${++dlgSeq}`;
      const dlg = h("dialog", { class: `ed-doc-dlg ${o.cls || ""}`, "aria-labelledby": tid });
      const closeBtn = h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--icon", "aria-label": "Close", title: "Close", onClick: () => dlg.close() }, ico("close"));
      const body = h("div", { class: "ed-doc-dlg-body" }, o.body);
      const foot = h("div", { class: "ed-doc-dlg-foot" });
      const ctl = { el: dlg, body, foot, close: () => dlg.close(), btns: {} };
      for (const a of o.actions || []) {
        const b = h("button", { type: "button", class: `ed-doc-btn ${a.kind === "primary" ? "ed-doc-btn--primary" : a.kind === "danger" ? "ed-doc-btn--danger" : "ed-doc-btn--ghost"}`, disabled: Boolean(a.disabled), onClick: () => a.onClick(ctl) }, a.label);
        ctl.btns[a.id || a.label] = b;
        foot.append(b);
      }
      dlg.append(h("div", { class: "ed-doc-dlg-head" }, h("h2", { id: tid, text: o.title }), closeBtn), body, foot);
      dlg.addEventListener("close", () => { dlg.remove(); if (o.onClose) o.onClose(); });
      dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
      root.append(dlg);
      dlg.showModal();
      const first = dlg.querySelector("input:not([type=file]):not([type=checkbox]):not([type=radio]), textarea");
      if (first && o.focusFirst !== false) first.focus();
      else if (ctl.foot.lastChild) ctl.foot.lastChild.focus();
      return ctl;
    }
    const dialogOpen = () => Boolean(root.querySelector("dialog[open]"));
    function confirmNew() {
      if (!S.open) { newBlank(); return; }
      const empty = isEmptyDoc();
      let pick = "blank";
      const opts = [{ id: "blank", label: "Blank", sub: "An empty page" }, ...TEMPLATES];
      const grid = h("div", { class: "ed-doc-tpls-row ed-doc-tpls-row--dlg", role: "radiogroup", "aria-label": "Start from" });
      const sync = () => { for (const b of grid.children) b.setAttribute("aria-checked", String(b.dataset.tpl === pick)); };
      for (const t of opts) grid.append(h("button", { type: "button", role: "radio", class: "ed-doc-tpl", "data-tpl": t.id, onClick: () => { pick = t.id; sync(); }, onDblclick: () => { pick = t.id; go(ctl); } }, h("b", { text: t.label }), h("span", { text: t.sub })));
      sync();
      const go = (c) => { c.close(); idb.del(["session"]); if (pick === "blank") newBlank(); else openTemplate(pick); };
      const ctl = dialog({
        title: "Start a new document", cls: "ed-doc-dlg--md",
        body: h("div", { class: "ed-doc-form" }, grid, empty ? null : h("p", { class: "ed-doc-dlg-text", text: "This clears the document you are editing and its undo history. Export first if you want to keep it." })),
        actions: [{ label: "Cancel", onClick: (c) => c.close() }, { label: empty ? "Create" : "Clear and start new", kind: empty ? "primary" : "danger", id: "go", onClick: go }],
        focusFirst: false,
      });
    }
    function openShortcuts() {
      if (TOUCH) {
        const g = [["Tap a picture", "Resize it, add alt text or delete it"], ["Drag its corner handle", "Make the picture bigger or smaller"], ["Tap a link", "Open, edit or remove it"], ["Double-tap a word", "Select it, then tap B, I or U"], ["Type # and a space", "Heading (## for a smaller one)"], ["Type - and a space", "Bulleted list (1. for numbers)"], ["Type > and a space", "Quote"], ["Wrap text in ** or _", "Bold or italic"], ["The panel button", "Outline, find and replace, word count"]];
        dialog({ title: "Tips", cls: "ed-doc-dlg--wide", body: h("div", { class: "ed-doc-keys" }, h("section", {}, h("dl", {}, g.map(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })])))), actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }] });
        return;
      }
      const rows = [
        ["Text", [["Bold · Italic · Underline", `${MOD}B · ${MOD}I · ${MOD}U`], ["Strikethrough", `${SHIFT}${MOD}X`], ["Superscript · subscript", `${MOD}. · ${MOD},`], ["Bigger · smaller text", `${SHIFT}${MOD}. · ${SHIFT}${MOD},`], ["Inline code", `${SHIFT}${MOD}C`], ["Link", `${MOD}K`], ["Footnote", `${ALT}${MOD}F`], ["Clear formatting", `${MOD}\\`], ["Open a link", `${MOD} click`]]],
        ["Paragraphs", [["Normal · Heading 1–3", `${ALT}${MOD}0 · ${ALT}${MOD}1 · ${ALT}${MOD}2 · ${ALT}${MOD}3`], ["Bulleted · numbered list", `${SHIFT}${MOD}8 · ${SHIFT}${MOD}7`], ["Indent · outdent a list item", `Tab · ${SHIFT}Tab`], ["Indent · outdent a paragraph", `${MOD}] · ${MOD}[`], ["Left · center · right · justify", `${SHIFT}${MOD}L · ${SHIFT}${MOD}E · ${SHIFT}${MOD}R · ${SHIFT}${MOD}J`], ["Line break", `${SHIFT}Enter`], ["Page break", `${MOD}Enter`]]],
        ["Typing shortcuts", [["Heading 1 · 2 · 3", "# · ## · ### then space"], ["Bulleted · numbered list", "- · 1. then space"], ["Quote · code block", "> then space · ```"], ["Bold · italic · code", "**bold** · _italic_ · `code`"], ["Horizontal line", "--- then Enter"]]],
        ["Document", [["Undo · Redo", `${MOD}Z · ${SHIFT}${MOD}Z`], ["Find and replace", `${MOD}F`], ["Next cell · previous cell", `Tab · ${SHIFT}Tab`], ["Open · Export", `${MOD}O · ${MOD}E`]]],
      ];
      dialog({
        title: "Keyboard shortcuts", cls: "ed-doc-dlg--wide",
        body: h("div", { class: "ed-doc-keys" }, rows.map(([title, items]) => h("section", {}, h("h3", { text: title }), h("dl", {}, items.map(([k, v]) => [h("dt", { text: k }), h("dd", {}, v.split(" · ").map((x) => h("kbd", { text: x })))]))))),
        actions: [{ label: "Done", kind: "primary", onClick: (c) => c.close() }],
      });
    }

    /* ================================================================ side panel */
    function togglePanel(force) {
      S.panel = typeof force === "boolean" ? force : !S.panel;
      store.set("oxi.doced.panel", S.panel);
      refreshPanel();
      if (S.panel && S.panelTab === "find") setTimeout(() => ui.findIn.focus(), 0);
    }
    function setPanelTab(t) {
      S.panelTab = t;
      refreshPanel();
      if (t === "find") { ui.findIn.focus(); runFind(); } else clearFindMarks();
    }
    function refreshPanel() {
      root.classList.toggle("has-panel", S.panel);
      ui.panelBtn.setAttribute("aria-pressed", String(S.panel));
      ui.tabOutline.setAttribute("aria-selected", String(S.panelTab === "outline"));
      ui.tabFind.setAttribute("aria-selected", String(S.panelTab === "find"));
      ui.outlinePane.hidden = S.panelTab !== "outline";
      ui.findPane.hidden = S.panelTab !== "find";
      TB.find.setAttribute("aria-pressed", String(S.panel && S.panelTab === "find"));
      if (!S.panel) clearFindMarks();
    }
    function openFind() {
      if (!S.open) return;
      const r = curRange();
      if (r && !r.collapsed && r.toString().length < 200 && !/\n/.test(r.toString())) { ui.findIn.value = r.toString(); }
      S.panel = true;
      S.panelTab = "find";
      refreshPanel();
      ui.findIn.focus();
      ui.findIn.select();
      runFind();
    }
    function refreshOutline() {
      const hs = [...ed.querySelectorAll("h1,h2,h3,h4,h5,h6")];
      ui.outline.textContent = "";
      if (!hs.length) { ui.outline.append(h("p", { class: "ed-doc-hint", text: "Headings show up here. Use Heading 1–3 from the style menu, or type # and a space." })); return; }
      for (const hd of hs) {
        const c = hd.cloneNode(true);
        for (const n of c.querySelectorAll("sup.ed-doc-fn")) n.remove(); // a footnote number is not part of the title
        const t = c.textContent.replace(/\s+/g, " ").trim() || "(empty heading)";
        const b = h("button", { type: "button", class: `ed-doc-oitem ed-doc-oitem--${hd.tagName.toLowerCase()}`, title: t, onClick: () => jumpTo(hd) }, t);
        b._target = hd;
        ui.outline.append(b);
      }
      markOutline();
    }
    function markOutline() {
      const r = curRange();
      const items = [...ui.outline.querySelectorAll(".ed-doc-oitem")];
      if (!items.length) return;
      let cur = null;
      if (r) for (const it of items) { const pos = it._target.compareDocumentPosition(r.startContainer); if (it._target === r.startContainer || it._target.contains(r.startContainer) || (pos & Node.DOCUMENT_POSITION_FOLLOWING)) cur = it; }
      for (const it of items) it.classList.toggle("is-cur", it === cur);
    }
    function jumpTo(el) {
      if (!el.isConnected) return;
      ed.focus({ preventScroll: true });
      caretAtStart(el);
      scrollToEl(el);
      if (matchMedia("(max-width: 760px)").matches) togglePanel(false);
    }
    function scrollToEl(el, rect) {
      const sr = ui.stage.getBoundingClientRect();
      const r = rect || el.getBoundingClientRect();
      if (r.top < sr.top + 40 || r.bottom > sr.bottom - 40) ui.stage.scrollTo({ top: ui.stage.scrollTop + (r.top - sr.top) - sr.height * 0.25, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    function scrollCaretIntoView() {
      const r = curRange();
      if (!r) return;
      let rect = r.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) { const b = blockOf(r.startContainer) || topOf(r.startContainer); if (b && b.getBoundingClientRect) rect = b.getBoundingClientRect(); else return; }
      const sr = ui.stage.getBoundingClientRect();
      if (rect.top < sr.top + 20 || rect.bottom > sr.bottom - 20) ui.stage.scrollTop += rect.top - sr.top - sr.height * 0.35;
    }

    /* ---- find and replace */
    const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    function findRegex() {
      const q = ui.findIn.value;
      if (!q) return null;
      S.find.err = "";
      if (ui.findRe.checked && q.length > 500) { S.find.err = "The pattern is too long"; return null; }
      let src = ui.findRe.checked ? q : escRe(q);
      if (ui.findWord.checked) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
      try { return new RegExp(src, `g${ui.findCase.checked ? "" : "i"}u`); } catch (e) { S.find.err = `Not a valid pattern: ${String(e && e.message || e).replace(/^Invalid regular expression: /, "").slice(0, 120)}`; return null; }
    }
    /** Replace text for one match: in pattern mode $1…$99, $<name>, $& and $$ work as in JavaScript. */
    function replText(m) {
      const t = ui.replIn.value;
      if (!ui.findRe.checked || !m) return t;
      return t.replace(/\$(\$|&|<([^>]*)>|\d{1,2})/g, (all, k, name) => {
        if (k === "$") return "$";
        if (k === "&") return m[0];
        if (name !== undefined) return (m.groups && m.groups[name]) || "";
        const n = Number(k);
        if (n >= 1 && n < m.length) return m[n] || "";
        if (k.length === 2 && Number(k[0]) >= 1 && Number(k[0]) < m.length) return (m[Number(k[0])] || "") + k[1];
        return all;
      });
    }
    function blockTextMap(b) {
      const nodes = [];
      let s = "";
      const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (n.nodeType === 1 ? (n !== b && /^(UL|OL|TABLE|P|LI)$/.test(n.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT) });
      for (let n = w.nextNode(); n; n = w.nextNode()) { nodes.push([n, s.length]); s += n.data; }
      return { s, nodes };
    }
    function rangeFromMap(map, a, z) {
      const at = (i, end) => {
        for (let k = 0; k < map.nodes.length; k++) {
          const [n, st] = map.nodes[k];
          const nx = k + 1 < map.nodes.length ? map.nodes[k + 1][1] : map.s.length;
          if (i < nx || (end && i === nx) || k === map.nodes.length - 1) return [n, clamp(i - st, 0, n.data.length)];
        }
        return null;
      };
      const p = at(a, false), q = at(z, true);
      if (!p || !q) return null;
      const r = document.createRange();
      r.setStart(p[0], p[1]);
      r.setEnd(q[0], q[1]);
      return r;
    }
    function findAll() {
      const re = findRegex();
      const out = [];
      if (!re) return out;
      for (const b of ed.querySelectorAll(TEXT_BLOCKS)) {
        const map = blockTextMap(b);
        if (!map.s) continue;
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(map.s))) {
          if (!m[0].length) { re.lastIndex++; continue; }
          const r = rangeFromMap(map, m.index, m.index + m[0].length);
          if (r) { r.oxiMatch = m; out.push(r); }
          if (out.length > 5000) return out;
        }
      }
      return out;
    }
    const HL = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
    function clearFindMarks() { if (HL) { CSS.highlights.delete("ed-doc-find"); CSS.highlights.delete("ed-doc-find-cur"); } }
    function runFind(keepIndex) {
      if (!S.panel || S.panelTab !== "find") return;
      const prev = S.find.cur;
      S.find.list = findAll();
      if (!S.find.list.length) S.find.cur = -1;
      else if (keepIndex && prev >= 0) S.find.cur = Math.min(prev, S.find.list.length - 1);
      else {
        // first match after the caret
        const r = curRange() || null;
        S.find.cur = 0;
        if (r) { const i = S.find.list.findIndex((m) => m.compareBoundaryPoints(Range.START_TO_START, r) >= 0); S.find.cur = i >= 0 ? i : 0; }
      }
      paintFind();
    }
    function paintFind() {
      const n = S.find.list.length;
      ui.findCount.textContent = !ui.findIn.value ? "" : S.find.err ? S.find.err : n ? `${S.find.cur + 1} of ${n.toLocaleString("en-US")}${n > 5000 ? "+" : ""}` : "No matches";
      ui.findCount.classList.toggle("is-none", Boolean(ui.findIn.value) && !n);
      ui.findPrev.disabled = ui.findNext.disabled = ui.replOne.disabled = ui.replAll.disabled = !n;
      if (HL) {
        clearFindMarks();
        if (n) {
          CSS.highlights.set("ed-doc-find", new Highlight(...S.find.list));
          if (S.find.cur >= 0) CSS.highlights.set("ed-doc-find-cur", new Highlight(S.find.list[S.find.cur]));
        }
      }
      if (n && S.find.cur >= 0) { const m = S.find.list[S.find.cur]; const rect = m.getBoundingClientRect(); scrollToEl(null, rect); }
    }
    function stepFind(d) {
      if (!S.find.list.length) runFind();
      const n = S.find.list.length;
      if (!n) return;
      S.find.cur = (S.find.cur + d + n) % n;
      paintFind();
      if (!HL) { const m = S.find.list[S.find.cur]; const s = getSelection(); s.removeAllRanges(); s.addRange(m.cloneRange()); }
    }
    function replaceRange(r, text) {
      const sc = r.startContainer, so = r.startOffset;
      r.deleteContents();
      if (sc.nodeType === 3 && sc.isConnected) { sc.insertData(so, text); return [sc, so + text.length]; }
      const t = document.createTextNode(text);
      r.insertNode(t);
      return [t, text.length];
    }
    function replaceOne() {
      const n = S.find.list.length;
      if (!n || S.find.cur < 0) return;
      const i = S.find.cur;
      run("Replace", () => {
        const list = findAll();
        const m = list[i];
        if (!m) return false;
        const [node, off] = replaceRange(m, replText(m.oxiMatch));
        setCaret(node, off);
        return true;
      });
      runFind(true);
      say(`Replaced. ${S.find.list.length} left.`);
    }
    function replaceAll() {
      let count = 0;
      run("Replace all", () => {
        const list = findAll();
        for (let i = list.length - 1; i >= 0; i--) { replaceRange(list[i], replText(list[i].oxiMatch)); count++; }
        return count > 0;
      });
      runFind();
      toast(count ? `Replaced ${plural(count, "match", "matches")}.` : "Nothing to replace.", count ? "ok" : "info");
    }
    let findT = 0;
    ui.findIn.addEventListener("input", () => { clearTimeout(findT); findT = setTimeout(() => runFind(), 120); });
    ui.findCase.addEventListener("change", () => runFind());
    ui.findWord.addEventListener("change", () => runFind());
    ui.findRe.addEventListener("change", () => runFind());
    ui.findIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFindToDoc(); }
    });
    ui.replIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); if (e.metaKey || e.ctrlKey) replaceAll(); else replaceOne(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFindToDoc(); }
    });
    function closeFindToDoc() {
      const m = S.find.cur >= 0 ? S.find.list[S.find.cur] : null;
      if (matchMedia("(max-width: 1100px)").matches) togglePanel(false); else { S.panelTab = "outline"; refreshPanel(); }
      clearFindMarks();
      ed.focus({ preventScroll: true });
      if (m && m.startContainer.isConnected) { const s = getSelection(); s.removeAllRanges(); s.addRange(m); }
    }

    /* ---- counts */
    let segmenter = null;
    try { segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "word" }) : null; } catch { segmenter = null; }
    function countWords(text) {
      if (!text) return 0;
      if (segmenter && text.length < 300000) { let n = 0; for (const s of segmenter.segment(text)) if (s.isWordLike) n++; return n; }
      return (text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) || []).length;
    }
    function docText(node) {
      let s = "";
      (function walk(n) {
        for (const c of n.childNodes) {
          if (c.nodeType === 3) s += c.data;
          else if (c.nodeType === 1) { if (c.nodeName === "BR") s += "\n"; else { walk(c); if (isBlockEl(c) && !/^(UL|OL|TABLE|TR|THEAD|TBODY)$/.test(c.tagName)) s += "\n"; } }
        }
      })(node);
      return s;
    }
    function refreshStats() {
      const text = docText(ed);
      const words = countWords(text);
      const chars = [...text.replace(/\n/g, "")].length;
      const r = curRange();
      let selTxt = "";
      if (r && !r.collapsed) { const d = mk("div"); d.append(r.cloneContents()); selTxt = docText(d); }
      const selWords = selTxt ? countWords(selTxt) : 0;
      ui.stats.textContent = "";
      ui.stats.dataset.sel = selTxt ? "1" : "";
      ui.stats.append(
        h("div", { class: "ed-doc-stat" }, h("b", { text: (selTxt ? selWords : words).toLocaleString("en-US") }), h("span", { text: selTxt ? ` of ${words.toLocaleString("en-US")} words selected` : words === 1 ? " word" : " words" })),
        h("div", { class: "ed-doc-stat" }, h("b", { text: (selTxt ? [...selTxt.replace(/\n/g, "")].length : chars).toLocaleString("en-US") }), h("span", { text: selTxt ? ` of ${chars.toLocaleString("en-US")} characters` : chars === 1 ? " character" : " characters" })));
      ui.meta.textContent = S.open ? (S.goal ? `${words.toLocaleString("en-US")} of ${plural(S.goal, "word")}` : plural(words, "word")) : "";
      paintGoal(words);
      paintSave();
      S.words = words;
      S.chars = chars;
    }

    /* ---- word count goal: a bar under the counts, the count in the header, a note when it is reached */
    function paintGoal(words) {
      const g = S.goal || 0;
      const box = h("div", { class: "ed-doc-goal" });
      if (!g) box.append(h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost ed-doc-btn--sm ed-doc-goalset", onClick: () => askGoal() }, "Set a word goal"));
      else {
        const pct = Math.min(100, Math.round((words / g) * 100));
        const bar = h("div", { class: "ed-doc-goalbar", role: "progressbar", "aria-label": "Word goal", "aria-valuemin": "0", "aria-valuemax": String(g), "aria-valuenow": String(Math.min(words, g)) }, h("i", { style: `width:${pct}%` }));
        box.classList.toggle("is-met", words >= g);
        box.append(
          h("div", { class: "ed-doc-goalrow" }, h("span", { class: "ed-doc-goaltxt", text: words >= g ? `Goal reached: ${words.toLocaleString("en-US")} of ${g.toLocaleString("en-US")} words` : `${words.toLocaleString("en-US")} of ${g.toLocaleString("en-US")} words · ${pct}%` }),
            h("button", { type: "button", class: "ed-doc-chip ed-doc-goaledit", title: "Change the goal", onClick: () => askGoal() }, "Change")),
          bar);
        if (words >= g && !S.goalMet && S.goalArmed) toast(`Word goal reached: ${plural(g, "word")}.`, "ok");
        S.goalMet = words >= g;
        S.goalArmed = true;
      }
      ui.stats.append(box);
    }
    function askGoal() {
      const inp = h("input", { type: "number", class: "ed-doc-input", min: "1", max: "1000000", step: "50", "aria-label": "Words", placeholder: "For example 1000", value: S.goal ? String(S.goal) : "" });
      const set = (c, v) => { c.close(); S.goal = v; S.goalMet = (S.words || 0) >= v; S.goalArmed = true; refreshStats(); scheduleSave(); };
      const save = (c) => {
        const n = Math.round(Number(inp.value));
        if (!(n >= 1 && n <= 1e6)) { inp.setCustomValidity("A whole number from 1 to 1,000,000"); inp.reportValidity(); return; }
        set(c, n);
      };
      inp.addEventListener("input", () => inp.setCustomValidity(""));
      const actions = [{ label: "Cancel", onClick: (c) => c.close() }, { label: "Set goal", kind: "primary", onClick: save }];
      if (S.goal) actions.unshift({ label: "Remove goal", kind: "danger", onClick: (c) => set(c, 0) });
      const ctl = dialog({
        title: "Word goal", cls: "ed-doc-dlg--sm",
        body: h("div", { class: "ed-doc-form" }, h("p", { class: "ed-doc-dlg-text", text: "How many words do you want to write? The count in the header and the bar in the side panel show how far you are." }), h("label", { class: "ed-doc-fld" }, h("span", { text: "Words" }), inp)),
        actions,
        onClose: () => focusEditor(),
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(ctl); } });
    }

    /* ================================================================ change tracking, autosave */
    let changeT = 0, saveTimer = 0;
    function changed(save, now) {
      clearTimeout(changeT);
      const work = () => {
        if (disposed) return;
        renumberNotes();
        refreshStats();
        refreshOutline();
        if (S.panel && S.panelTab === "find" && ui.findIn.value) runFind(true);
        if (S.imgSel) placeImageUi();
        placeColUi();
        showLinkBubble();
      };
      if (now) work(); else changeT = setTimeout(work, 180);
      if (save) scheduleSave();
    }
    function paintSave() {
      if (!S.open) { ui.frame.status(""); return; }
      const st = S.saveState;
      ui.frame.status(!st ? "unsaved" : /^Saving/.test(st) ? "saving" : /^Not saved/.test(st) ? "error" : "saved", st);
    }
    function scheduleSave() {
      clearTimeout(saveTimer);
      S.saveState = "Saving…";
      paintSave();
      saveTimer = setTimeout(saveSession, 700);
    }
    let saving = Promise.resolve();
    function collectSession() {
      if (!S.open) return null;
      const res = sanitize(ed, { keepSpaces: true, keepEmpty: true });
      const box = mk("div");
      box.append(res.frag);
      const ids = new Set();
      for (const img of box.querySelectorAll("img")) { ids.add(img.getAttribute("data-id")); img.removeAttribute("src"); }
      const hf = {};
      for (const key of ["head", "foot"]) {
        const t = mk("div"); t.innerHTML = S.hf[key] || "";
        for (const img of t.querySelectorAll("img")) { ids.add(img.getAttribute("data-id")); img.removeAttribute("src"); }
        hf[key] = t.innerHTML;
      }
      const recs = [...ids].map((id) => IMGS.get(id)).filter(Boolean);
      return { sess: { v: 1, name: S.name, page: S.page, setup: pageState(), hf, html: box.innerHTML, images: [...ids], goal: S.goal || 0, t: Date.now() }, ids, recs };
    }
    function saveSession() {
      const data = collectSession(); // taken now: the page may be closing
      saving = saving.then(async () => {
        if (!data) { await idb.del(["session"]); return; }
        for (const rec of data.recs) if (!rec.persisted) rec.persisted = await idb.set(`img:${rec.id}`, { blob: rec.blob, mime: rec.mime, w: rec.w, h: rec.h });
        const ok = await idb.set("session", data.sess);
        const keys = await idb.keys();
        const stale = keys.filter((k) => k.startsWith("img:") && !data.ids.has(k.slice(4)));
        if (stale.length) { await idb.del(stale); for (const k of stale) { const rec = IMGS.get(k.slice(4)); if (rec) rec.persisted = false; } }
        S.saveState = ok ? "Saved in this browser" : "Not saved: storage is blocked";
        if (!disposed) refreshStats();
      }).catch(() => { S.saveState = "Not saved"; paintSave(); });
      return saving;
    }
    async function restoreSession() {
      const sess = await idb.get("session");
      if (!sess || sess.v !== 1 || typeof sess.html !== "string") return false;
      try {
        for (const id of sess.images || []) {
          const rec = await idb.get(`img:${id}`);
          if (rec && rec.blob instanceof Blob) addImage(rec.blob, rec.mime, rec.w, rec.h, id);
        }
        const clean = (html, o2) => {
          const tmp = new DOMParser().parseFromString(`<!doctype html><body>${String(html || "")}</body>`, "text/html");
          for (const img of tmp.querySelectorAll("img")) { const rec = IMGS.get(img.getAttribute("data-id") || ""); if (rec) img.setAttribute("src", rec.url); else img.remove(); }
          return sanitize(tmp.body.innerHTML, o2);
        };
        const res = clean(sess.html, { keepSpaces: true, keepEmpty: true, headerFooter: false });
        if (sess.hf && typeof sess.hf === "object") {
          res.header = clean(sess.hf.head, { keepEmpty: false, headerFooter: false }).frag;
          res.footer = clean(sess.hf.foot, { keepEmpty: false, headerFooter: false }).frag;
        }
        if (sess.setup && typeof sess.setup === "object") setPage(sess.setup, true);
        else if (sess.page) setPage(sess.page, true);
        load(res, { name: sess.name || "Untitled document", label: "Open" });
        S.goal = Number.isInteger(sess.goal) && sess.goal > 0 && sess.goal <= 1e6 ? sess.goal : 0;
        S.goalMet = false;
        S.saveState = "Saved in this browser";
        refreshStats();
        return true;
      } catch { return false; }
    }

    /* ================================================================ page setup: size, orientation, margins (points) */
    /** Page size in points with the orientation applied. */
    function pageDims() {
      const sz = PAGE_SIZES[S.page];
      let w = sz ? sz.w : S.pw, hh = sz ? sz.h : S.ph;
      if (S.landscape !== w > hh) [w, hh] = [hh, w];
      return { w, h: hh };
    }
    function pageState() { return ({ page: S.page, pw: S.pw, ph: S.ph, landscape: S.landscape, margins: S.margins.slice() }); }
    /** Size id ("a4", "letter", "legal", "a5") or a setup object: {w, h} in points (any orientation), margins [t, r, b, l], landscape. */
    function setPage(p, quiet) {
      if (typeof p === "string") {
        S.page = PAGE_SIZES[p] ? p : "a4";
      } else if (p && typeof p === "object") {
        if (p.page && (PAGE_SIZES[p.page] || p.page === "custom")) S.page = p.page;
        if (isFinite(p.pw) && isFinite(p.ph) && p.pw >= 72 && p.ph >= 72) { S.pw = Math.min(p.pw, p.ph); S.ph = Math.max(p.pw, p.ph); }
        if (isFinite(p.w) && isFinite(p.h) && p.w >= 72 && p.h >= 72) {
          const lo = Math.min(p.w, p.h), hi = Math.max(p.w, p.h);
          const id = Object.keys(PAGE_SIZES).find((k) => Math.abs(PAGE_SIZES[k].w - lo) < 4 && Math.abs(PAGE_SIZES[k].h - hi) < 4);
          S.page = id || "custom";
          if (!id) { S.pw = Math.min(lo, 3000); S.ph = Math.min(hi, 5000); }
          S.landscape = p.w > p.h;
        }
        if (typeof p.landscape === "boolean") S.landscape = p.landscape;
        if (Array.isArray(p.margins || p.m) && (p.margins || p.m).length === 4) S.margins = (p.margins || p.m).map((x) => clamp(Number(x) || 0, 0, 400));
      }
      const d = pageDims();
      // Margins never take more than 80 % of the page.
      if (S.margins[1] + S.margins[3] > d.w * 0.8 || S.margins[0] + S.margins[2] > d.h * 0.8) S.margins = [72, 72, 72, 72];
      root.dataset.page = S.page;
      root.dataset.orient = S.landscape ? "landscape" : "portrait";
      const px = (pt) => `${Math.round((pt * 96) / 72)}px`;
      root.style.setProperty("--ed-page-w", px(d.w));
      root.style.setProperty("--ed-page-h", px(d.h));
      root.style.setProperty("--ed-mt", px(S.margins[0]));
      root.style.setProperty("--ed-mr", px(S.margins[1]));
      root.style.setProperty("--ed-mb", px(S.margins[2]));
      root.style.setProperty("--ed-ml", px(S.margins[3]));
      store.set("oxi.doced.page", S.page);
      store.set("oxi.doced.setup", pageState());
      if (!quiet) scheduleSave();
    }

    /* ================================================================ export */
    const FORMATS = [
      { id: "docx", label: "Word", ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", sub: "Opens in Word, Pages, Google Docs" },
      { id: "odt", label: "OpenDocument", ext: "odt", mime: "application/vnd.oasis.opendocument.text", sub: "LibreOffice, Word" },
      { id: "pdf", label: "PDF", ext: "pdf", mime: "application/pdf", sub: "Fixed pages for print and sharing" },
      { id: "markdown", label: "Markdown", ext: "md", mime: "text/markdown", sub: "Plain text with simple marks" },
      { id: "html", label: "Web page", ext: "html", mime: "text/html", sub: "One file, pictures inside" },
      { id: "rtf", label: "Rich text", ext: "rtf", mime: "application/rtf", sub: "Older word processors" },
      { id: "txt", label: "Plain text", ext: "txt", mime: "text/plain", sub: "Words only" },
      { id: "epub", label: "E-book", ext: "epub", mime: "application/epub+zip", sub: "Book readers" },
    ];
    function features() {
      const f = {};
      f.headingAlign = [...ed.querySelectorAll("h1,h2,h3,h4,h5,h6")].some((x) => x.style.textAlign);
      f.align = [...ed.querySelectorAll("p,li,td,th")].some((x) => x.style.textAlign);
      f.underline = Boolean(ed.querySelector("u"));
      f.pageBreak = Boolean(ed.querySelector(".ed-doc-pb"));
      f.merged = Boolean(ed.querySelector("[colspan],[rowspan]"));
      f.images = Boolean(ed.querySelector("img"));
      f.imgAlt = [...ed.querySelectorAll("img")].some((x) => x.getAttribute("alt"));
      f.nested = Boolean(ed.querySelector("li ul, li ol"));
      f.olStart = Boolean(ed.querySelector("ol[start]"));
      f.rule = Boolean(ed.querySelector("hr"));
      f.code = Boolean(ed.querySelector("code, pre"));
      f.tables = Boolean(ed.querySelector("table"));
      f.links = Boolean(ed.querySelector("a"));
      f.format = Boolean(ed.querySelector("strong,em,u,s,code,sup,sub"));
      f.headings = Boolean(ed.querySelector("h1,h2,h3,h4,h5,h6"));
      f.lists = Boolean(ed.querySelector("ul,ol"));
      f.quote = Boolean(ed.querySelector("blockquote"));
      f.colors = Boolean(ed.querySelector("span.ed-doc-st[style*='color']"));
      f.fonts = Boolean(ed.querySelector("span.ed-doc-st[style*='font']"));
      f.spacing = Boolean(ed.querySelector("[style*='line-height'], [style*='margin-left']"));
      f.cells = Boolean(ed.querySelector("td[style*='background'], th[style*='background'], colgroup"));
      f.hf = Boolean(S.hf.head || S.hf.foot);
      f.notes = Boolean(ed.querySelector("sup.ed-doc-fn"));
      f.setup = S.page !== "a4" || S.landscape || S.margins.some((x) => x !== 72);
      f.listLook = [...ed.querySelectorAll("ol,ul")].some((L) => L.style.listStyleType);
      f.ulLook = [...ed.querySelectorAll("ul")].some((L) => L.style.listStyleType);
      f.jumps = [...ed.querySelectorAll("a[href^='#']")].some((a) => a.getAttribute("href").length > 1);
      return f;
    }
    /** What the chosen format drops, for this document only. Learnt by round-tripping each format through the engine. */
    function lossNotes(fmt) {
      const f = features();
      const out = [];
      const add = (cond, text) => { if (cond) out.push(text); };
      if (fmt === "markdown") {
        add(f.align || f.headingAlign, "Text alignment (Markdown has none)");
        add(f.underline, "Underlining");
        add(f.pageBreak, "Page breaks");
        add(f.merged, "Merged table cells (they are split again)");
        add(f.images, "Picture sizes (pictures stay, at their own size)");
        add(f.colors, "Text and highlight colours");
        add(f.fonts, "Fonts and text sizes");
        add(f.spacing, "Line spacing and indents");
        add(f.cells, "Table cell shading and column widths");
        add(f.hf, "The header and footer, and page numbers");
        add(f.listLook, "Numbering and bullet styles (lists use 1. 2. 3. and dots)");
      } else if (fmt === "rtf") {
        add(f.listLook, "Numbering and bullet styles (lists come back as 1. 2. 3. and dots)");
        add(f.jumps, "Links to headings (the table of contents lines stay as text)");
        add(f.olStart, "The start number of numbered lists");
        add(f.rule, "Horizontal lines");
        add(f.imgAlt, "Picture alt text");
        add(f.code, "Code styling (code becomes Courier text)");
        add(f.headingAlign, "Alignment of headings");
      } else if (fmt === "txt") {
        add(f.headings || f.format || f.links || f.tables || f.images || f.lists || f.quote || f.align, "All formatting: headings, bold and italic, links, tables, pictures and alignment become plain text (lists keep - and 1. markers; pictures become their alt text)");
      } else if (fmt === "docx" || fmt === "odt" || fmt === "epub" || fmt === "pdf") {
        add(f.headingAlign, "Alignment of headings (paragraph alignment is kept)");
        if (fmt === "odt") add(f.listLook, "Numbering and bullet styles you chose (OpenDocument lists use 1., a., i. and •, ◦, ▪ by level)");
        if (fmt === "docx") add(f.ulLook && [...ed.querySelectorAll("ul ul")].some((L) => L.style.listStyleType), "Bullet shapes of nested lists (they use the default dot)");
        if (fmt === "docx" || fmt === "odt") add(f.jumps, "Jumps from the table of contents (the lines and their text stay; Word and LibreOffice cannot follow them)");
        if (fmt === "epub") {
          add(f.pageBreak, "Page breaks become chapter breaks in some readers");
          add(f.hf, "The header and footer (e-books have no fixed pages)");
          add(f.setup, "Page size and margins (the reader sets them)");
        }
      }
      return out;
    }
    async function exportHtml(o) {
      const opt = o || {};
      const res = sanitize(ed, { keepSpaces: false, keepEmpty: true });
      const box = mk("div");
      const headBox = mk("header"), footBox = mk("footer");
      headBox.className = "oxi-header"; footBox.className = "oxi-footer";
      for (const [key, el] of [["head", headBox], ["foot", footBox]]) {
        if (!S.hf[key]) continue;
        const tmp = mk("div"); tmp.innerHTML = S.hf[key];
        for (const img of tmp.querySelectorAll("img")) { const rec = IMGS.get(img.getAttribute("data-id") || ""); if (rec) img.setAttribute("src", rec.url); else img.remove(); }
        const r2 = sanitize(tmp, { keepSpaces: false, keepEmpty: false, headerFooter: false });
        el.append(r2.frag);
      }
      if (headBox.firstChild) box.append(headBox);
      box.append(res.frag);
      for (const pb of box.querySelectorAll(".ed-doc-pb")) { const d = mk("div"); d.className = "page-break"; d.setAttribute("style", "page-break-after: always"); pb.replaceWith(d); }
      // Nested lists look like a., i. and ○, ■ on the page (doc.css); say so in the file, or Word numbers them 1. again.
      for (const L of box.querySelectorAll("ul,ol")) if (!L.style.listStyleType) { const v = defaultListType(L); if (v !== "decimal" && v !== "disc") L.style.listStyleType = v; }
      while (box.lastElementChild && box.lastElementChild.tagName === "P" && isEmptyBlock(box.lastElementChild) && box.children.length > 1) box.lastElementChild.remove();
      // Footnotes: the engine's (and pandoc's) form, a numbered reference and a list of notes at the end.
      const notes = [...box.querySelectorAll("sup.ed-doc-fn")];
      if (notes.length) {
        const sec = mk("section"); sec.className = "footnotes";
        const ol = mk("ol");
        notes.forEach((n, i) => {
          const k = i + 1;
          const sup = mk("sup"), a = mk("a");
          a.className = "footnote-ref"; a.setAttribute("href", `#fn${k}`); a.id = `fnref${k}`; a.textContent = String(k);
          sup.append(a);
          const text = n.getAttribute("data-note") || "";
          n.replaceWith(sup);
          const li = mk("li"); li.id = `fn${k}`;
          const p = mk("p"); p.textContent = text || " ";
          li.append(p); ol.append(li);
        });
        sec.append(ol);
        box.append(sec);
      }
      if (footBox.firstChild) box.append(footBox);
      for (const f of box.querySelectorAll(".oxi-field")) f.removeAttribute("contenteditable");
      for (const sp of box.querySelectorAll("span.ed-doc-st")) sp.removeAttribute("class");
      for (const img of [...box.querySelectorAll("img")]) {
        const rec = IMGS.get(img.getAttribute("data-id") || "");
        img.removeAttribute("data-id");
        if (!rec) { img.remove(); continue; }
        if (opt.inlineImages === false) continue;
        let blob = rec.blob;
        if (!/^image\/(png|jpeg|gif)$/.test(rec.mime)) { try { blob = await toPngBlob(blob); } catch { img.remove(); continue; } }
        img.setAttribute("src", await blobToDataUrl(blob));
      }
      const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const d = pageDims();
      const n1 = (x) => String(Math.round(x * 10) / 10);
      const pageCss = `@page { size: ${n1(d.w)}pt ${n1(d.h)}pt; margin: ${S.margins.map((x) => `${n1(x)}pt`).join(" ")}; }`;
      const css = opt.standalone
        ? `${pageCss}\nbody { max-width: 46em; margin: 2em auto; padding: 0 1em; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1f2328; }\nimg { max-width: 100%; height: auto; }\ntable { border-collapse: collapse; }\nth, td { border: 1px solid #c8ccd1; padding: 4px 8px; vertical-align: top; }\nblockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #c8ccd1; color: #444; }\npre { background: #f4f5f7; padding: 12px; overflow-x: auto; }\n.page-break { break-after: page; }\nheader.oxi-header, footer.oxi-footer { color: #555; font-size: 0.85em; }\nheader.oxi-header { border-bottom: 1px solid #ddd; margin-bottom: 1.5em; }\nfooter.oxi-footer { border-top: 1px solid #ddd; margin-top: 2em; }\nsection.footnotes { border-top: 1px solid #ddd; margin-top: 2em; font-size: 0.9em; }`
        : pageCss;
      return `<!DOCTYPE html>\n<html lang="${esc(document.documentElement.lang || "en")}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(S.name)}</title>\n<style>\n${css}\n</style>\n</head>\n<body>\n${box.innerHTML}\n</body>\n</html>\n`;
    }
    function download(bytes, name, mime) {
      const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime || "application/octet-stream" });
      if (typeof ctx.download === "function") { ctx.download(blob, name, mime); return; }
      const url = URL.createObjectURL(blob);
      const a = h("a", { href: url, download: name, hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    async function exportBytes(fmt, o) {
      const opt = o || {};
      if (fmt === "html") return new TextEncoder().encode(await exportHtml({ standalone: true }));
      const html = await exportHtml({});
      return engineConvert(new TextEncoder().encode(html), "document.html", fmt, opt);
    }
    function openExport() {
      if (!S.open) return;
      commitTyping();
      closePop();
      let fmt = FORMATS.find((x) => x.id === store.get("oxi.doced.fmt", "docx")) || FORMATS[0];
      const nameIn = h("input", { type: "text", class: "ed-doc-input", value: S.name, "aria-label": "File name", maxlength: "80", spellcheck: "false" });
      const extLbl = h("span", { class: "ed-doc-ext" });
      const grid = h("div", { class: "ed-doc-fmts", role: "radiogroup", "aria-label": "Format" });
      const pageSeg = h("div", { class: "ed-doc-segs", role: "group", "aria-label": "Page size" },
        Object.entries(PAGE_SIZES).map(([k, v]) => h("button", { type: "button", "data-v": k, onClick: () => { setPage(k); sync(); } }, v.label)));
      const pageMore = h("button", { type: "button", class: "ed-doc-linkbtn", onClick: () => { dlg.close(); openPageSetup(); } }, "Orientation and margins…");
      const pageFld = h("div", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: "Page size" }), pageSeg, pageMore);
      const note = h("div", { class: "ed-doc-note", role: "note" });
      for (const F of FORMATS) {
        const b = h("button", { type: "button", role: "radio", class: "ed-doc-fmt", "data-fmt": F.id, onClick: () => { fmt = F; store.set("oxi.doced.fmt", F.id); sync(); } }, h("b", { text: F.label }), h("span", { class: "ed-doc-fmt-ext", text: `.${F.ext}` }), h("span", { class: "ed-doc-fmt-sub", text: F.sub }));
        grid.append(b);
      }
      grid.addEventListener("keydown", (e) => {
        const btns = [...grid.children];
        const i = btns.findIndex((b) => b.dataset.fmt === fmt.id);
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const nb = btns[(i + d + btns.length) % btns.length];
        nb.click();
        nb.focus();
      });
      function sync() {
        for (const b of grid.children) { const on = b.dataset.fmt === fmt.id; b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1; }
        extLbl.textContent = `.${fmt.ext}`;
        for (const b of pageSeg.children) b.setAttribute("aria-pressed", String(b.dataset.v === S.page));
        pageFld.hidden = !/^(docx|odt|pdf|rtf)$/.test(fmt.id);
        const notes = lossNotes(fmt.id);
        note.textContent = "";
        note.classList.toggle("is-loss", notes.length > 0);
        if (notes.length) note.append(h("b", { text: `${fmt.label} does not keep:` }), h("ul", {}, notes.map((t) => h("li", { text: t }))));
        else note.append(h("span", { text: fmt.id === "html" ? "Everything in this document is kept." : `Everything in this document is kept in ${fmt.label}.` }));
        if (fmt.id === "pdf") note.append(h("p", { class: "ed-doc-hint", text: "PDF needs a larger part of the engine (about 10 MB). It downloads once, the first time." }));
      }
      let running = false, cancelled = false, cancelFn = null, result = null;
      const bar = h("div", { class: "ed-doc-progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Export progress" }, h("span"));
      const status = h("p", { class: "ed-doc-dlg-text", role: "status" });
      const dlg = dialog({
        title: "Export", cls: "ed-doc-dlg--export",
        body: h("div", { class: "ed-doc-form" },
          h("label", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: "File name" }), h("div", { class: "ed-doc-namerow" }, nameIn, extLbl)),
          h("div", { class: "ed-doc-fld" }, h("span", { class: "ed-doc-lbl", text: "Format" }), grid),
          pageFld, note),
        focusFirst: false,
        onClose: () => { if (running) { cancelled = true; if (cancelFn) cancelFn(); } focusEditor(); },
        actions: [
          { label: "Cancel", id: "cancel", onClick: (c) => { if (running) { cancelled = true; if (cancelFn) cancelFn(); status.textContent = "Cancelling…"; } else c.close(); } },
          { label: "Export and download", kind: "primary", id: "go", onClick: () => start() },
        ],
      });
      sync();
      setTimeout(() => { const on = grid.querySelector('[aria-checked="true"]'); if (on) on.focus(); }, 0);
      const setProg = (f, text) => { const v = Math.round(clamp(f, 0, 1) * 100); bar.firstChild.style.width = `${v}%`; bar.setAttribute("aria-valuenow", String(v)); if (text) status.textContent = text; };
      async function start() {
        const name = safeName(nameIn.value.replace(new RegExp(`\\.${fmt.ext}$`, "i"), "")) || "document";
        S.name = name; ui.name.value = name; sizeName(); scheduleSave();
        running = true; cancelled = false;
        dlg.body.textContent = "";
        dlg.body.append(status, bar, EP.meter(false));
        dlg.btns.go.hidden = true;
        const warnings = [];
        try {
          setProg(0.05, `Preparing ${fmt.label}…`);
          if (fmt.id !== "html") setProg(0.15, `Making ${name}.${fmt.ext}…`);
          const bytes = await exportBytes(fmt.id, { cancelled: () => cancelled, setCancel: (f) => { cancelFn = f; }, warnings, onProgress: (x) => setProg(0.15 + 0.8 * x) });
          if (cancelled) throw Object.assign(new Error("Cancelled"), { code: "E-CANCELLED" });
          setProg(1, "");
          running = false;
          result = { bytes, name: `${name}.${fmt.ext}`, mime: fmt.mime };
          download(bytes, result.name, fmt.mime);
          dlg.body.textContent = "";
          dlg.body.append(h("div", { class: "ed-doc-done" }, h("span", { class: "ed-doc-done-ico" }, ico("check", 22)), h("div", {}, h("b", { text: result.name }), h("p", { class: "ed-doc-hint", text: `${fmt.label} · ${fmtBytes(bytes.length)} · downloaded` }))),
            warnings.length ? h("div", { class: "ed-doc-note is-loss" }, h("b", { text: "The engine noted:" }), h("ul", {}, [...new Set(warnings)].slice(0, 6).map((w) => h("li", { text: w })))) : null);
          dlg.foot.textContent = "";
          dlg.foot.append(
            h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--ghost", onClick: () => dlg.close() }, "Close"),
            h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--primary", onClick: () => download(result.bytes, result.name, result.mime) }, ico("download", 16), "Download again"));
          window.__oxiDocLastExport = { name: result.name, size: bytes.length, format: fmt.id };
        } catch (e) {
          running = false;
          if (cancelled || (e && (e.code === "E-CANCELLED" || e.code === "CANCELLED" || /cancel/i.test(e.message || "")))) { dlg.close(); toast("Export cancelled. Nothing was saved.", "info"); return; }
          const info = errInfo(e);
          dlg.body.textContent = "";
          dlg.body.append(h("div", { class: "ed-doc-errbox", role: "alert" }, h("p", { text: info.message }), info.hint ? h("p", { class: "ed-doc-hint", text: info.hint }) : null, h("code", { class: "ed-doc-code", text: info.code })));
          dlg.foot.textContent = "";
          dlg.foot.append(h("button", { type: "button", class: "ed-doc-btn ed-doc-btn--primary", onClick: () => dlg.close() }, "Close"));
        }
      }
    }

    /* ================================================================ top bar state */
    function refreshTop() {
      root.dataset.empty = S.open ? "false" : "true";
      ui.frame.empty(!S.open);
      ui.undo.disabled = !S.open || (H.i <= 0 && !S.typing);
      ui.redo.disabled = !S.open || H.i >= H.list.length - 1;
      const u = H.list[H.i];
      ui.undo.title = S.typing ? `Undo typing (${MOD}Z)` : H.i > 0 && u ? `Undo ${u.label.toLowerCase()} (${MOD}Z)` : `Undo (${MOD}Z)`;
      const nx = H.list[H.i + 1];
      ui.redo.title = nx ? `Redo ${nx.label.toLowerCase()} (${SHIFT}${MOD}Z)` : `Redo (${SHIFT}${MOD}Z)`;
      ui.panelBtn.disabled = !S.open;
      if (!S.open) { ui.meta.textContent = ""; paintSave(); }
    }

    /* ================================================================ global keys (outside the page too) */
    listen(window, "keydown", (e) => {
      if (disposed || !root.isConnected || !root.getClientRects().length) return;
      if (dialogOpen()) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.key === "Escape") {
        if (pop) { e.preventDefault(); e.stopPropagation(); const p = pop; closePop(); if (p.onEsc) p.onEsc(); else focusEditor(); return; }
        if (S.imgSel) { e.preventDefault(); e.stopPropagation(); const img = S.imgSel; hideImageUi(); const s = getSelection(); try { s.setBaseAndExtent(img.parentNode, [...img.parentNode.childNodes].indexOf(img) + 1, img.parentNode, [...img.parentNode.childNodes].indexOf(img) + 1); } catch { /* ignore */ } return; }
        if (S.panel && matchMedia("(max-width: 760px)").matches) { e.preventDefault(); e.stopPropagation(); togglePanel(false); return; }
        return;
      }
      if (!mod) return;
      if (key === "e" && !e.shiftKey && !e.altKey) { e.preventDefault(); openExport(); return; }
      if (key === "o" && !e.shiftKey && !e.altKey) { e.preventDefault(); pickDocument(); return; }
      if (key === "s" && !e.shiftKey && !e.altKey) { e.preventDefault(); if (S.open) ui.frame.saveNow(); return; }
      if (key === "f" && !e.shiftKey && !e.altKey && S.open) { e.preventDefault(); openFind(); return; }
      if (key === "/" && S.open) { e.preventDefault(); openShortcuts(); return; }
      if (!inEd(e.target) && S.open && (key === "z" || key === "y") && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); if (key === "y" || e.shiftKey) redo(); else undo(); }
    }, true);
    listen(window, "resize", () => { if (S.imgSel) placeImageUi(); placeColUi(); if (pop) closePop(); });
    listen(ui.stage, "scroll", () => { if (S.imgSel) placeImageUi(); if (!ui.linkBubble.hidden) showLinkBubble(); }, { passive: true });

    // Files dropped or pasted anywhere on the page (the shell routes them here).
    if (typeof ctx.acceptFiles === "function") ctx.acceptFiles((files) => { if (!disposed && files.length) openFiles(files); });
    else {
      listen(root, "dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
      listen(root, "drop", (e) => { if (e.defaultPrevented) return; const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (fs.length) { e.preventDefault(); openFiles(fs); } });
    }

    /* ================================================================ test and console hooks */
    const api = {
      get state() { return { open: S.open, name: S.name, page: S.page, history: H.list.length, index: H.i, typing: S.typing, images: IMGS.size, words: S.words, chars: S.chars, saveState: S.saveState, goal: S.goal || 0 }; },
      html: () => { const res = sanitize(ed, { keepSpaces: true, keepEmpty: true }); const d = mk("div"); d.append(res.frag); for (const i of d.querySelectorAll("img")) i.removeAttribute("src"); return d.innerHTML; },
      sanitizeToHtml: (s) => { const res = sanitize(s, { keepEmpty: false }); const d = mk("div"); d.append(res.frag); return { html: d.innerHTML, stats: res.stats }; },
      exportHtml: (standalone) => exportHtml({ standalone }),
      exportBytes: (fmt) => exportBytes(fmt, {}),
      lossNotes,
      save: () => { clearTimeout(saveTimer); return saveSession(); },
      undo, redo,
      setBlockType, toggleList, setAlign, insertTable, tableOp, insertPageBreak, insertRule,
      openFiles: (files) => openFiles(files),
      sample: () => openSample(),
      selection: () => selOffsets(),
      select: (start, end) => { ed.focus({ preventScroll: true }); setSelOffsets({ a: start, f: end === undefined ? start : end }); },
      ed,
    };
    root.oxiDoc = api;
    mount.oxiDoc = api;

    /* ================================================================ boot */
    refreshPanel();
    refreshTop();
    refreshToolbar();
    setPanelTab("outline");
    (async () => {
      const f = ctx.file || (ctx.files && ctx.files[0]) || null;
      if (f) {
        await openFile(f);
      } else if (await restoreSession()) {
        toast("Restored your last document. New clears it.", "info");
      }
      refreshTop();
      refreshToolbar();
    })().catch((e) => toast(e && e.message ? e.message : "The editor could not start.", "err"));

    return () => {
      try { if (S.open) { clearTimeout(saveTimer); saveSession(); } } catch { /* ignore */ }
      disposed = true;
      closePop();
      clearFindMarks();
      clearTimeout(changeT);
      clearTimeout(S.typeTimer);
      if (selRaf) cancelAnimationFrame(selRaf);
      for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
      root.remove();
    };
  }

  EDITORS.doc = openEditor;
})();
