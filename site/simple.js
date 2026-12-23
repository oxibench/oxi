/* Oxibench Simple mode · the app shell.
 *
 * Views and URL routing (#/, #/tools, #/c/<cat>, #/t/<tool>, #/search/<q>, #/recent, #/favorites),
 * the sidebar and drawer, the home file flow, the tool workbench and the `ctx` API engines use
 * (DESIGN.md section 3), results with "Use in…", toasts, menus and bottom sheets, drop and paste
 * anywhere, keyboard shortcuts and the PWA entry points (file handlers, share target).
 * The command palette lives in shell/palette.js and talks to this file through window.OXI_SHELL.
 *
 * Pure vanilla JS, no external requests, no innerHTML with data.
 */
"use strict";

(function () {
  const CATS = window.OXI_CATS || [];
  const TOOLS = window.OXI_TOOLS || [];
  const F = window.OXI_FORMATS;
  const byId = new Map(TOOLS.map((t) => [t.id, t]));
  const catById = new Map(CATS.map((c) => [c.id, c]));
  const countByCat = new Map(CATS.map((c) => [c.id, TOOLS.filter((t) => t.cat === c.id).length]));

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const root = document.documentElement;
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  const MOD = IS_MAC ? "⌘" : "Ctrl";
  const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  /** "Drop a PDF here or click to browse" reads wrong on a phone: "Tap to choose a PDF". */
  function touchLabel(s) {
    const m = /^(or )?drop (.+?) here or (?:click|tap) to (?:browse|pick|add)$/i.exec(s);
    if (m) return m[1] ? `Or tap to choose ${m[2]}` : (/^files$/i.test(m[2]) ? "Tap to choose files" : `Tap to choose ${m[2]}`);
    return s.replace(/^(or )?drop /i, (_, or) => (or ? "Or choose " : "Choose "));
  }

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
    json(k, fallback) {
      try {
        const raw = localStorage.getItem(k);
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    },
  };

  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isTyping = (t) => Boolean(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
  const inSimple = () => root.getAttribute("data-mode") === "simple";

  /* ------------------------------------------------ safe DOM & SVG helpers */
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    // el("div", childNode) / el("p", "text"): the second argument is a child, not attributes.
    if (attrs instanceof Node || typeof attrs === "string" || typeof attrs === "number" || Array.isArray(attrs)) {
      children.unshift(attrs);
      attrs = null;
    }
    if (attrs && typeof attrs === "object") {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class" || k === "className") node.className = v;
        else if (k === "style" && typeof v === "object") {
          for (const [sk, sv] of Object.entries(v)) {
            if (sk.startsWith("--")) node.style.setProperty(sk, sv);
            else node.style[sk] = sv;
          }
        } else if (k === "dataset" && typeof v === "object") {
          for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
        } else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === "text") {
          node.textContent = String(v);
        } else if (k === "value" && ("value" in node)) {
          node.value = v;
        } else if (k === "checked" && ("checked" in node)) {
          node.checked = Boolean(v);
        } else if (v === true) {
          node.setAttribute(k, "");
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      node.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return node;
  }

  function svgPaths(paths, size = 16) {
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("viewBox", `0 0 ${size} ${size}`);
    s.setAttribute("width", String(size));
    s.setAttribute("height", String(size));
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.5");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      s.appendChild(p);
    }
    return s;
  }

  function svgUse(id) {
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("class", "sx-i");
    // Fallback size; CSS (.sx-i and container rules) overrides it.
    s.setAttribute("width", "16");
    s.setAttribute("height", "16");
    const u = document.createElementNS(SVG_NS, "use");
    u.setAttribute("href", `#${id}`);
    s.appendChild(u);
    return s;
  }

  function iconBox(paths, cls, size) {
    return el("span", { class: `sx-ico ${cls || ""}${size ? ` sx-ico--${size}` : ""}` }, svgPaths(paths));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(2)} MB`;
    return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  /* Highlighted text: ranges = [[start, end], …] into text. */
  function marked(text, ranges) {
    if (!ranges || !ranges.length) return [text];
    const out = [];
    let at = 0;
    for (const [a, b] of ranges) {
      if (a > at) out.push(text.slice(at, a));
      out.push(el("mark", { text: text.slice(a, b) }));
      at = b;
    }
    if (at < text.length) out.push(text.slice(at));
    return out;
  }

  const NAV_ICONS = {
    home: ["M2.5 7.5 8 2.5l5.5 5", "M4 6.5V13.5h8V6.5"],
    all: ["M2.5 2.5h4.5v4.5H2.5ZM9 2.5h4.5v4.5H9ZM2.5 9h4.5v4.5H2.5ZM9 9h4.5v4.5H9Z"],
    recent: ["M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z", "M8 4.5V8l2.5 1.5"],
    fav: ["M8 1.8l1.85 3.9 4.25.5-3.15 2.9.85 4.2L8 11.2l-3.8 2.1.85-4.2L1.9 6.2l4.25-.5Z"],
    batch: ["M2.5 4.5h7M2.5 8h7M2.5 11.5h4", "M10.5 11.2l1.6 1.6 2.6-3.4"],
    search: ["M7 2.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2Z", "M10.5 10.5 14 14"],
    theme: ["M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z"],
    keys: ["M1.5 4h13v8h-13Z", "M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6"],
    adv: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"],
    file: ["M4 1.5h5.5L13 5v9.5H4Z", "M9.5 1.5V5H13"],
  };
  const FALLBACK_CAT = { id: "all", name: "Tools", cls: "c-all", icon: NAV_ICONS.all, desc: "" };
  const catOf = (tool) => catById.get(tool.cat) || FALLBACK_CAT;

  /* Per-tool glyphs: one picture per verb (merge, crop, lock…), tinted by the category colour, so a
   * grid of tools is scannable instead of 17 copies of the category icon. 16×16 stroke paths.
   * First matching rule wins; tools that match none keep their category icon. */
  const G = {
    convert: ["M2.5 5.5h10l-2.5-2.5", "M13.5 10.5h-10l2.5 2.5"],
    merge: ["M3 2.5v2.5a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3V2.5", "M8 8v5.5", "M5.8 11.3 8 13.5l2.2-2.2"],
    split: ["M8 2.5V8", "M8 8 4 12v1.5M8 8l4 4v1.5", "M5.8 4.7 8 2.5l2.2 2.2"],
    compress: ["M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5"],
    resize: ["M2.5 9.5v4h4M2.5 13.5l4.5-4.5", "M13.5 6.5v-4h-4M13.5 2.5 9 7"],
    crop: ["M4.5 1.5v10h10", "M1.5 4.5h10v10"],
    rotate: ["M13.2 8.5a5.2 5.2 0 1 1-1.6-4.3", "M13.2 2.5v3h-3"],
    stamp: ["M8 2c2.6 3 4 5.1 4 7.1a4 4 0 0 1-8 0C4 7.1 5.4 5 8 2Z"],
    hash: ["M6.2 2.5 5 13.5M11 2.5l-1.2 11M2.5 6h11M2 10h11"],
    lock: ["M3.5 7.5h9v6.5h-9Z", "M5.5 7.5V5.2a2.5 2.5 0 0 1 5 0v2.3", "M8 10v1.5"],
    unlock: ["M3.5 7.5h9v6.5h-9Z", "M5.5 7.5V5.2a2.5 2.5 0 0 1 4.8-1", "M8 10v1.5"],
    lines: ["M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6"],
    info: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 7.5v4", "M8 5h.01"],
    eraser: ["M9.5 2.8 13.2 6.5 7 12.7H3.6L2.8 11.9a1.2 1.2 0 0 1 0-1.7Z", "M6.2 6.2l3.6 3.6", "M7 12.7h6.5"],
    scissors: ["M4.5 6a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4ZM4.5 13.4a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z", "M5.9 5.2 14 12M5.9 10.8 14 4"],
    wave: ["M2 8h1.2M4.6 5.5v5M7 3v10M9.4 5v6M11.8 6.5v3M14 8h-.8"],
    volume: ["M2.5 6h2.5l3.5-3v10L5 10H2.5Z", "M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"],
    fade: ["M2 13.5h2.5l9-10.5", "M2 13.5h12"],
    note: ["M6 12.5V3.5l7-1.5v9", "M6 12.5a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 6 12.5ZM13 11a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 13 11Z"],
    film: ["M2 3h12v10H2Z", "M5 3v10M11 3v10M2 6h3M2 10h3M11 6h3M11 10h3"],
    camera: ["M2 5h2.5L6 3h4l1.5 2H14v8H2Z", "M8 11a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 8 11Z"],
    frames: ["M2 4h5v4H2ZM9 4h5v4H9ZM2 10h5v2.5H2ZM9 10h5v2.5H9Z"],
    key: ["M5.5 13.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M7.6 8.4 13 3M11 5l1.7 1.7"],
    asterisk: ["M8 2.5v11M3.2 5.2l9.6 5.6M12.8 5.2 3.2 10.8"],
    dice: ["M2.5 2.5h11v11h-11Z", "M5.5 5.5h.01M10.5 10.5h.01M8 8h.01M10.5 5.5h.01M5.5 10.5h.01"],
    clock: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 4.5V8l2.5 1.5"],
    calendar: ["M2.5 3.5h11v10h-11Z", "M2.5 6.5h11M5.5 2v3M10.5 2v3"],
    calc: ["M3.5 1.5h9v13h-9Z", "M5.5 4h5v2.5h-5Z", "M5.5 9h.01M8 9h.01M10.5 9h.01M5.5 11.5h.01M8 11.5h.01M10.5 11.5h.01"],
    ruler: ["M1.5 10.5 10.5 1.5l4 4-9 9Z", "M4 8l1.5 1.5M6 6l1.5 1.5M8 4l1.5 1.5"],
    braces: ["M5.5 2.5c-1.5 0-2 .7-2 2V6c0 1-.5 2-1.5 2 1 0 1.5 1 1.5 2v1.5c0 1.3.5 2 2 2", "M10.5 2.5c1.5 0 2 .7 2 2V6c0 1 .5 2 1.5 2-1 0-1.5 1-1.5 2v1.5c0 1.3-.5 2-2 2"],
    table: ["M2 2.5h12v11H2Z", "M2 6h12M2 9.5h12M6.5 2.5v11"],
    diff: ["M2.5 2.5h4.5v11H2.5ZM9 2.5h4.5v11H9Z", "M4.2 6h1.2M10.6 8h1.2M11.2 7.4v1.2"],
    search: ["M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z", "M10.6 10.6 14 14"],
    link: ["M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.7.7", "M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.7-.7"],
    unbox: ["M2 6.5h12v7.5H2Z", "M8 11V2M5.5 4.5 8 2l2.5 2.5"],
    box: ["M2 4.5h12v9.5H2Z", "M1.5 2h13v2.5h-13Z", "M6.5 7.5h3"],
    wifi: ["M1.8 6.2a8.8 8.8 0 0 1 12.4 0M3.9 8.7a5.8 5.8 0 0 1 8.2 0M6 11.2a2.8 2.8 0 0 1 4 0", "M8 13.5h.01"],
    person: ["M8 8a2.8 2.8 0 1 0 0-5.6A2.8 2.8 0 0 0 8 8Z", "M2.8 14c.6-2.6 2.7-4 5.2-4s4.6 1.4 5.2 4"],
    sparkle: ["M8 1.5c.4 3.2 1.3 4.1 4.5 4.5-3.2.4-4.1 1.3-4.5 4.5-.4-3.2-1.3-4.1-4.5-4.5 3.2-.4 4.1-1.3 4.5-4.5Z", "M12.5 10.5v3M11 12h3"],
    eye: ["M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z", "M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"],
    bars: ["M3 13.5V8.5M6.5 13.5v-9M10 13.5V7M13.5 13.5v-11"],
    scan: ["M2 5V2.5h2.5M11.5 2.5H14V5M14 11v2.5h-2.5M4.5 13.5H2V11", "M5 6h6M5 8h6M5 10h4"],
    pixel: ["M2.5 2.5h11v11h-11Z", "M2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11"],
    corner: ["M2.5 13.5V7.5a5 5 0 0 1 5-5h6", "M13.5 13.5h-4"],
    pen: ["M3.5 12.5C6 12 8.5 8.5 9 3.5", "M2.5 11.5h2v2h-2ZM8 1.5h2v2H8Z", "M10 2.5h3.5"],
    tiles: ["M2.5 2.5h5v5h-5ZM8.5 8.5h5v5h-5Z", "M8.5 2.5h5v5h-5"],
    gradient: ["M2.5 2.5h11v11h-11Z", "M2.5 13.5 13.5 2.5M2.5 8 8 2.5M8 13.5 13.5 8"],
    layers: ["M2.5 2.5h8v8h-8Z", "M5.5 13.5h8v-8"],
    contrast: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 1.5v13", "M8 4h4M8 7h6M8 10h5.5M8 13h2.5"],
    circles: ["M8 7.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM5 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM11 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
    dropper: ["M10.3 2.3a1.6 1.6 0 0 1 2.3 0l1.1 1.1a1.6 1.6 0 0 1 0 2.3L12 7.4 8.6 4Z", "M9.8 5.2 3.6 11.4l-.6 2.6 2.6-.6 6.2-6.2"],
    redact: ["M2.5 4h11M2.5 12h11M2.5 8h3", "M7.5 6.5h6v3h-6Z"],
    barcode: ["M2.5 3v10M4.5 3v10M7 3v10M9 3v10M11.5 3v10M13.5 3v10"],
    globe: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M1.5 8h13", "M8 1.5c1.9 2 2.8 4.2 2.8 6.5S9.9 12.5 8 14.5C6.1 12.5 5.2 10.3 5.2 8S6.1 3.5 8 1.5Z"],
    tag: ["M2.5 2.5h5.5l6 6-5.5 5.5-6-6Z", "M5.3 5.3h.01"],
    window: ["M2 3.5h12v9H2Z", "M2 6h12", "M4 4.8h.01M5.6 4.8h.01"],
    type: ["M2.5 3.5h11M8 3.5v10M5.5 13.5h5"],
    code: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"],
    quote: ["M3 9.5c0-3 1-5 3.5-6M3 9.5h3v3.5H3ZM9.5 9.5c0-3 1-5 3.5-6M9.5 9.5h3v3.5h-3Z"],
    qr: ["M2 2h5v5H2ZM9 2h5v5H9ZM2 9h5v5H2Z", "M9.5 9.5h1.5v1.5M13.5 9.5v1M9.5 13.5h4M12 12v.01"],
    sheet: ["M2 2.5h12v11H2Z", "M2 6h12M2 9.75h12M6 2.5v11M10 2.5v11"],
    doc: ["M3.5 1.5h6l3 3v10h-9Z", "M9.5 1.5v3h3", "M5.5 7.5h5M5.5 10h5M5.5 12.5h3"],
  };
  const TOOL_GLYPH = [
    [/img-to-svg/, "pen"], [/trim/, "scissors"], [/image-bg-remove/, "sparkle"],
    [/^convert-any$|heic|^image-convert$|-to-|^json-yaml$|^json-toml$|^html-to-|^gif-to|^xlsx-to|^svg-to-png$|^images-to-pdf$|^text-to-pdf$|^video-convert$|^audio-convert$|^case-convert$/, "convert"],
    [/^image-editor$/, "crop"], [/^video-editor$/, "film"], [/^pdf-editor$/, "pen"], [/^audio-editor$/, "wave"],
    [/^sheet-editor$/, "sheet"], [/^doc-editor$/, "doc"],
    [/merge|zip-create|tar-create/, "merge"], [/split|frames$/, "split"],
    [/compress|minify|zstd|svg-optimize/, "compress"], [/resize|aspect/, "resize"], [/crop/, "crop"],
    [/rotate|deskew/, "rotate"], [/watermark/, "stamp"], [/numbers|checksum|number-base|hex/, "hash"],
    [/unlock|decrypt/, "unlock"], [/protect|encrypt|chmod/, "lock"], [/strip|exif|clean|link-cleaner/, "eraser"],
    [/extract-text|^text-extract$|lorem|line-tools/, "lines"], [/ocr|barcode/, "scan"],
    [/info|inspect|-tags$|http-status/, "info"],
    [/fade/, "fade"], [/volume|normalize/, "volume"], [/waveform|silence|resample/, "wave"], [/extract-audio|^audio-/, "note"],
    [/thumbnail|screenshot/, "camera"], [/^video-/, "film"], [/password|passphrase|uuid/, "asterisk"],
    [/secret-key|jwt|^age-/, "key"], [/random/, "dice"], [/timer|timestamp|cron/, "clock"], [/date/, "calendar"],
    [/loan|percent/, "calc"], [/diff|compare/, "diff"], [/word-count|csv-stats/, "bars"], [/unit|byte-size|px-rem|clamp/, "ruler"], [/^json-|regex|base64|url-encode|entities|encodings|sql/, "braces"],
    [/^csv-/, "table"], [/diff|compare/, "diff"], [/find-replace/, "search"], [/^zip-extract$|7z-extract/, "unbox"],
    [/wifi/, "wifi"], [/vcard|avatar/, "person"], [/bg-remove|lift|filters|fancy/, "sparkle"], [/preview/, "eye"],
    [/word-count|csv-stats/, "bars"], [/pixelate/, "pixel"], [/rounded/, "corner"], [/img-to-svg/, "pen"],
    [/icon/, "tiles"], [/gradient|shades/, "gradient"], [/shadow|glass/, "layers"], [/contrast/, "contrast"],
    [/harmony/, "circles"], [/palette|color-picker/, "dropper"], [/redact/, "redact"], [/cidr/, "globe"],
    [/smart-quotes/, "quote"], [/slugify/, "link"], [/^qr-/, "qr"], [/pdf-to-word|to-md$/, "convert"],
  ];
  const glyphCache = new Map();
  function toolGlyph(tool) {
    if (glyphCache.has(tool.id)) return glyphCache.get(tool.id);
    const hit = TOOL_GLYPH.find(([re]) => re.test(tool.id));
    const g = hit ? G[hit[1]] : catOf(tool).icon;
    glyphCache.set(tool.id, g);
    return g;
  }
  const toolIcon = (tool, size) => iconBox(toolGlyph(tool), catOf(tool).cls, size);

  /* ------------------------------------------------ subtle Web Audio cues */
  let audioCtx = null;
  function playSound(kind) {
    if (store.get("oxi-sound") !== "on") return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx || audioCtx.state === "closed") audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const t0 = audioCtx.currentTime + 0.004;
      const note = (f0, f1, dur, gain, type = "sine", delay = 0) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t0 + delay);
        if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t0 + delay + dur);
        g.gain.setValueAtTime(0.0001, t0 + delay);
        g.gain.exponentialRampToValueAtTime(gain, t0 + delay + Math.min(0.005, dur / 3));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + dur);
        o.connect(g);
        g.connect(audioCtx.destination);
        o.onended = () => { try { o.disconnect(); g.disconnect(); } catch { /* already gone */ } };
        o.start(t0 + delay);
        o.stop(t0 + delay + dur + 0.02);
      };
      if (kind === "click") note(880, 620, 0.02, 0.025, "triangle");
      else if (kind === "drop") note(220, 115, 0.05, 0.045, "sine");
      else if (kind === "save") note(660, 990, 0.07, 0.035, "sine");
      else if (kind === "error") note(190, 140, 0.09, 0.04, "triangle");
      else if (kind === "success") {
        note(523.25, 523.25, 0.085, 0.035, "sine", 0);
        note(783.99, 783.99, 0.13, 0.035, "sine", 0.065);
      }
    } catch { /* audio is optional */ }
  }

  /* ------------------------------------------------ toasts */
  /** connect.js listens: it counts opened tools and error codes, and offers to report a problem. */
  const tell = (type, detail) => window.dispatchEvent(new CustomEvent(type, { detail }));

  let toastHost = null;
  const TOAST_ICON = { ok: "i-check", info: "i-info", warn: "i-alert", err: "i-alert" };
  function toast(msg, kindOrOpts) {
    const o = kindOrOpts && typeof kindOrOpts === "object" ? kindOrOpts : { kind: kindOrOpts };
    if (window.OXI_NATIVE) msg = window.OXI_NATIVE.dress(msg, o);
    const KIND_ALIAS = { error: "err", danger: "err", warning: "warn", success: "ok", done: "ok" };
    const k0 = KIND_ALIAS[o.kind] || o.kind;
    const kind = ["ok", "info", "warn", "err"].includes(k0) ? k0 : "ok";
    if (!toastHost) {
      toastHost = el("div", { class: "sx-toasts", role: "region", "aria-label": "Notifications" });
      document.body.append(toastHost);
    }
    let timer = null;
    let left = o.duration || (kind === "err" ? 6500 : o.action ? 6000 : 3200);
    let started = 0;
    const node = el("div", { class: `sx-toast sx-toast--${kind}`, role: kind === "err" ? "alert" : "status" },
      el("span", { class: "sx-toast__ico" }, svgUse(TOAST_ICON[kind])),
      el("span", { class: "sx-toast__t", text: msg }),
      o.action ? el("button", { type: "button", class: "sx-toast__act", text: o.action.label, onClick: () => { dismiss(); o.action.run(); } }) : null,
      el("button", { type: "button", class: "sx-toast__x", "aria-label": "Dismiss", onClick: () => dismiss() }, svgUse("i-close")),
    );
    const start = () => { started = Date.now(); timer = setTimeout(dismiss, left); };
    const pause = () => { clearTimeout(timer); left = Math.max(1200, left - (Date.now() - started)); };
    function dismiss() {
      clearTimeout(timer);
      if (!node.isConnected) return;
      node.classList.remove("is-on");
      node.classList.add("is-out");
      setTimeout(() => node.remove(), reducedMotion() ? 0 : 220);
    }
    node.addEventListener("pointerenter", pause);
    node.addEventListener("pointerleave", start);
    node.addEventListener("focusin", pause);
    toastHost.append(node);
    while (toastHost.children.length > 4) toastHost.firstElementChild.remove();
    requestAnimationFrame(() => node.classList.add("is-on"));
    start();
    if (kind === "err") { playSound("error"); tell("oxi-problem", { text: msg }); }
    return { dismiss };
  }
  function clearToasts() { if (toastHost) toastHost.textContent = ""; }

  async function copyText(text, what) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(String(text));
      } else {
        const ta = el("textarea", { value: String(text), style: { position: "fixed", opacity: "0" } });
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      playSound("save");
      toast(what ? `Copied ${what}` : "Copied to clipboard");
      return true;
    } catch {
      toast(TOUCH ? "Copying was blocked. Select the text and choose Copy." : `Select the text and press ${MOD}+C to copy`, "warn");
      return false;
    }
  }

  /** Save a file. opts.button: confirm on that button ("Saved") instead of a toast, so nothing
   *  covers the result the user is looking at. Returns true; in the desktop app a promise, false when the person
   *  cancelled the Save dialog: `if (!(await download(…))) return;` before saying that something was saved. */
  function downloadFile(data, filename, mime = "application/octet-stream", opts) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    if (window.OXI_NATIVE) {
      return window.OXI_NATIVE.saveAs(blob, filename).then((ok) => {
        if (ok) { playSound("save"); if (opts && opts.button && opts.button.isConnected) savedFeedback(opts.button, `Saved ${filename}`); }
        return ok;
      });
    }
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    playSound("save");
    const btn = opts && opts.button;
    if (btn && btn.isConnected) savedFeedback(btn, `Saved ${filename}`);
    else toast(`Saved ${filename} · ${fmtBytes(blob.size)}`);
    return true;
  }
  /** A button says "Saved" with a check for a moment; screen readers hear it through a live region. */
  function savedFeedback(btn, spoken) {
    const t = btn.querySelector(".sx-act__t, span:not(.sx-act__spin):not(.sx-act__bar)");
    if (!t) return;
    if (!btn.dataset.label) btn.dataset.label = t.textContent;
    clearTimeout(Number(btn.dataset.savedTimer || 0));
    t.textContent = "Saved";
    btn.classList.add("is-saved");
    announce(spoken);
    btn.dataset.savedTimer = String(setTimeout(() => {
      t.textContent = btn.dataset.label;
      btn.classList.remove("is-saved");
    }, 2200));
  }
  let liveEl = null;
  // Debounced: a filter typed letter by letter announces the count once the typing pauses.
  let announceTimer = 0;
  function announceSoon(text) {
    clearTimeout(announceTimer);
    if (text) announceTimer = setTimeout(() => announce(text), 450);
  }
  function announce(text) {
    if (!liveEl) { liveEl = el("div", { class: "sx-vh", role: "status", "aria-live": "polite" }); document.body.append(liveEl); }
    liveEl.textContent = "";
    setTimeout(() => { liveEl.textContent = text; }, 30);
  }

  /* ------------------------------------------------ menus (popover on desktop, bottom sheet on phones) */
  let menuState = null;
  function closeMenu(restoreFocus = true) {
    if (!menuState) return;
    const { menu, scrim, anchor, onDoc } = menuState;
    menuState = null;
    document.removeEventListener("pointerdown", onDoc, true);
    if (anchor) anchor.setAttribute("aria-expanded", "false");
    menu.classList.add("is-out");
    if (scrim) scrim.classList.add("is-out");
    setTimeout(() => { menu.remove(); if (scrim) scrim.remove(); }, reducedMotion() ? 0 : 160);
    if (restoreFocus && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
  }

  /* items: [{ label, icon?, hint?, onClick, disabled? } | { sep: true } | { heading: "…" } | { node }] */
  function openMenu(anchor, opts) {
    if (menuState && menuState.anchor === anchor) { closeMenu(); return; }
    closeMenu(false);
    const sheet = window.matchMedia("(max-width: 640px)").matches;
    const list = el("div", { class: "sx-menu__list", role: "menu" });
    const fill = (items) => {
      list.textContent = "";
      for (const it of items) {
        if (it.sep) list.append(el("div", { class: "sx-menu__sep", role: "separator" }));
        else if (it.heading) list.append(el("div", { class: "sx-menu__h", text: it.heading }));
        else if (it.node) list.append(it.node);
        else {
          list.append(el("button", {
            type: "button", class: "sx-menu__item", role: "menuitem", disabled: it.disabled || null,
            onClick: () => { closeMenu(false); it.onClick(); },
          }, it.iconNode || (it.icon ? svgUse(it.icon) : el("span", { class: "sx-menu__sp" })), el("span", { class: "sx-menu__t", text: it.label }),
          it.hint ? el("span", { class: "sx-menu__hint", text: it.hint }) : null));
        }
      }
    };
    fill(opts.items || []);
    const menu = el("div", { class: `sx-menu${sheet ? " sx-menu--sheet" : ""}`, role: "dialog", "aria-label": opts.title || "Menu" },
      sheet ? el("span", { class: "sx-menu__grab", "aria-hidden": "true" }) : null,
      opts.title ? el("div", { class: "sx-menu__title", text: opts.title }) : null,
      list);
    const scrim = sheet ? el("div", { class: "sx-menu-scrim", onClick: () => closeMenu() }) : null;
    if (scrim) document.body.append(scrim);
    document.body.append(menu);
    if (!sheet) {
      const r = anchor.getBoundingClientRect();
      const w = menu.offsetWidth;
      const h = menu.offsetHeight;
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      let left = opts.alignLeft ? r.left : r.right - w;
      left = Math.max(8, Math.min(left, vw - w - 8));
      let top = r.bottom + 6;
      if (top + h > vh - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(Math.max(8, top))}px`;
    }
    const onDoc = (e) => {
      if (menu.contains(e.target) || (scrim && scrim === e.target) || anchor.contains(e.target)) return;
      closeMenu(false);
    };
    document.addEventListener("pointerdown", onDoc, true);
    menu.addEventListener("keydown", (e) => {
      const items = $$(".sx-menu__item:not(:disabled)", menu);
      const i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0])?.focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1])?.focus(); }
      else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
      else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); }
      else if (e.key === "Tab") closeMenu(false);
    });
    anchor.setAttribute("aria-expanded", "true");
    menuState = { menu, scrim, anchor, onDoc };
    requestAnimationFrame(() => {
      menu.classList.add("is-on");
      if (scrim) scrim.classList.add("is-on");
      const first = $(".sx-menu__item:not(:disabled)", menu);
      if (first) first.focus({ preventScroll: true });
    });
    return { update: (items) => fill(items), close: () => closeMenu() };
  }

  /* ------------------------------------------------ mode toggle (Simple | Advanced) */
  function setMode(mode, opts = {}) {
    const next = mode === "advanced" ? "advanced" : "simple";
    const prev = root.getAttribute("data-mode");
    root.setAttribute("data-mode", next);
    store.set("oxi-mode", next);
    clearToasts();
    closeMenu(false);
    // A ?mode= in the address would bring the old mode back on reload; the choice is saved instead.
    if (prev && prev !== next && /[?&]mode=/.test(location.search)) {
      try {
        const u = new URL(location.href);
        u.searchParams.delete("mode");
        history.replaceState(history.state, "", u.pathname + u.search + u.hash);
      } catch { /* keep the address */ }
    }
    if (!opts.silent) playSound("click");
    if (next === "advanced") {
      if (current) teardownView();
      if (opts.hash) {
        requestAnimationFrame(() => {
          const target = document.getElementById(opts.hash);
          if (target) target.scrollIntoView({ behavior: "smooth" });
        });
      } else if (!opts.silent) window.scrollTo({ top: 0, behavior: "instant" });
    } else if (prev !== "simple" && !opts.silent) {
      renderRoute(parseHash(location.hash) || { name: "home" }, {});
    }
  }

  document.addEventListener("click", (e) => {
    const modeBtn = e.target.closest("[data-set-mode]");
    if (modeBtn) {
      e.preventDefault();
      setMode(modeBtn.dataset.setMode);
      return;
    }
    const gotoBtn = e.target.closest("[data-goto-advanced]");
    if (gotoBtn) {
      e.preventDefault();
      setMode("advanced", { hash: gotoBtn.dataset.gotoAdvanced });
    }
  });

  /* ------------------------------------------------ state: favorites, recent, prefs */
  let favorites = new Set(store.json("oxi-favs", []).filter((id) => byId.has(id)));
  let recent = store.json("oxi-recent", []).filter((id) => byId.has(id));
  let current = null; // { view, key, tool?, ctx?, isEditor?, dropHandler(), primary(), cleanups[] }
  let activeCleanups = [];

  function saveFavs() { store.set("oxi-favs", JSON.stringify([...favorites])); }
  function recordRecent(id) {
    recent = [id, ...recent.filter((x) => x !== id)].slice(0, 12);
    store.set("oxi-recent", JSON.stringify(recent));
  }
  function toggleFav(id, btn) {
    const tool = byId.get(id);
    if (!tool) return;
    const was = favorites.has(id);
    if (was) favorites.delete(id); else favorites.add(id);
    saveFavs();
    playSound("click");
    toast(was ? `Removed ${tool.name} from favorites` : `Added ${tool.name} to favorites`, {
      kind: "ok",
      action: { label: "Undo", run: () => toggleFav(id) },
    });
    syncStars(id);
    if (btn) {
      btn.classList.remove("is-pop");
      void btn.offsetWidth;
      btn.classList.add("is-pop");
    }
    renderSidebar();
    if (current && current.view === "fav") renderList({ name: "fav" });
    if (current && current.view === "home") renderQuick();
  }
  function syncStars(id) {
    const on = favorites.has(id);
    const tool = byId.get(id);
    for (const b of $$(`[data-star="${CSS.escape(id)}"]`)) {
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", on ? `Remove ${tool.name} from favorites` : `Add ${tool.name} to favorites`);
      b.title = on ? "Remove from favorites (F)" : "Add to favorites (F)";
    }
  }

  const prefsAll = () => store.json("oxi-prefs", {});
  function prefsFor(toolId) {
    return {
      get(key, def) { const p = prefsAll()[toolId]; return p && key in p ? p[key] : def; },
      set(key, value) {
        const all = prefsAll();
        all[toolId] = Object.assign(all[toolId] || {}, { [key]: value });
        store.set("oxi-prefs", JSON.stringify(all));
      },
      clear() { const all = prefsAll(); delete all[toolId]; store.set("oxi-prefs", JSON.stringify(all)); },
      any() { const p = prefsAll()[toolId]; return Boolean(p && Object.keys(p).length); },
    };
  }

  /* An editor with work that is in no file asks before the page changes. ctx.guard({ needed: () => bool, ask: () => promise<bool> }) */
  let leaveGuard = null;
  let asking = false;
  /** True when the editor on screen has to be asked first; go() runs when the person agrees to leave. */
  function askBeforeLeaving(proceed) {
    if (asking) return true;
    if (!leaveGuard || !leaveGuard.needed()) return false;
    const guard = leaveGuard;
    asking = true;
    guard.ask().catch(() => true).then((ok) => {
      asking = false;
      if (!ok || leaveGuard !== guard) return;
      leaveGuard = null;
      proceed();
    });
    return true;
  }

  function runCleanups() {
    leaveGuard = null;
    const list = activeCleanups;
    activeCleanups = [];
    for (const fn of list) { try { fn(); } catch { /* a tool's cleanup must not break navigation */ } }
  }

  /* ------------------------------------------------ sidebar & drawer */
  const sxRoot = $("#sx");
  const navEl = $("#sx-nav");
  const scrim = $("#sx-scrim");
  const drawerBtn = $("#sx-drawer-btn");
  const drawerClose = $("#sx-side-close");
  const side = $("#sx-side");

  function setDrawer(open) {
    if (!sxRoot) return;
    sxRoot.classList.toggle("is-drawer", open);
    if (scrim) scrim.hidden = !open;
    if (drawerBtn) drawerBtn.setAttribute("aria-expanded", String(open));
    if (open && side) {
      const cur = $('[aria-current="page"]', side) || $(".sx-item", side);
      if (cur) setTimeout(() => cur.focus({ preventScroll: true }), 30);
    }
  }
  if (drawerBtn) drawerBtn.addEventListener("click", () => { setDrawer(!sxRoot.classList.contains("is-drawer")); playSound("click"); });
  if (drawerClose) drawerClose.addEventListener("click", () => setDrawer(false));
  if (scrim) scrim.addEventListener("click", () => setDrawer(false));

  function viewKeyOf(route) {
    if (!route) return "home";
    if (route.name === "cat") return `cat:${route.arg}`;
    if (route.name === "tool") return `tool:${route.arg}`;
    return route.name;
  }

  function renderSidebar() {
    if (!navEl) return;
    const activeKey = current ? current.key : "home";
    const activeCat = current && current.tool ? `cat:${current.tool.cat}` : null;
    navEl.textContent = "";
    const makeItem = (viewId, label, paths, cls, count) => {
      const active = activeKey === viewId;
      return el("a", {
        href: hashForView(viewId),
        class: `sx-item${!active && activeCat === viewId ? " is-parent" : ""}`,
        dataset: { view: viewId },
        "aria-current": active ? "page" : null,
      }, iconBox(paths, cls), el("span", { class: "sx-item__t", text: label }), count !== null ? el("span", { class: "sx-count", text: count }) : null);
    };
    navEl.append(
      makeItem("home", "Home", NAV_ICONS.home, "c-home", null),
      makeItem("all", "All tools", NAV_ICONS.all, "c-all", TOOLS.length),
      makeItem("recent", "Recent", NAV_ICONS.recent, "c-recent", recent.length || null),
      makeItem("fav", "Favorites", NAV_ICONS.fav, "c-fav", favorites.size || null),
    );
    // Pinned: the favourite tools themselves, one click from every page (up to 8; the rest are on Favorites).
    const pinned = [...favorites].map((id) => byId.get(id)).filter(Boolean);
    if (pinned.length) {
      navEl.append(el("span", { class: "label sx-nav__label", text: "Pinned" }));
      for (const t of pinned.slice(0, 8)) {
        const active = activeKey === `tool:${t.id}`;
        navEl.append(el("a", {
          href: toolHash(t.id), class: "sx-item sx-item--tool", dataset: { tool: t.id }, "aria-current": active ? "page" : null,
          onClick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); setDrawer(false); playSound("click"); openTool(t.id); },
        }, toolIcon(t), el("span", { class: "sx-item__t", text: t.name })));
      }
      if (pinned.length > 8) navEl.append(el("a", { href: hashForView("fav"), class: "sx-item sx-item--more", dataset: { view: "fav" } }, el("span", { class: "sx-item__t", text: `All ${pinned.length} favorites` })));
    }
    navEl.append(el("span", { class: "label sx-nav__label", text: "Categories" }));
    for (const c of CATS) navEl.append(makeItem(`cat:${c.id}`, c.name, c.icon, c.cls, countByCat.get(c.id)));
  }

  /* ------------------------------------------------ router */
  function hashForView(viewId, arg) {
    if (viewId === "home") return "#/";
    if (viewId === "all") return "#/tools";
    if (viewId === "recent") return "#/recent";
    if (viewId === "fav") return "#/favorites";
    if (viewId === "search") return `#/search/${encodeURIComponent(arg || "")}`;
    if (viewId.startsWith("cat:")) return `#/c/${encodeURIComponent(viewId.slice(4))}`;
    if (viewId.startsWith("tool:")) return `#/t/${encodeURIComponent(viewId.slice(5))}`;
    return "#/";
  }
  const toolHash = (id) => `#/t/${encodeURIComponent(id)}`;

  function parseHash(h) {
    const s = String(h || "").replace(/^#/, "");
    if (!s || s === "/") return { name: "home" };
    if (!s.startsWith("/")) return null; // an in-page anchor (Advanced mode), not a route
    const parts = s.slice(1).split("/");
    let rest = parts.slice(1).join("/");
    try { rest = decodeURIComponent(rest); } catch { /* keep raw */ }
    switch (parts[0]) {
      case "tools": return { name: "all" };
      case "c": return catById.has(rest) ? { name: "cat", arg: rest } : { name: "all" };
      case "t": return { name: "tool", arg: rest };
      case "search": return rest.trim() ? { name: "search", arg: rest } : { name: "all" };
      case "recent": return { name: "recent" };
      case "favorites": return { name: "fav" };
      case "open": return { name: "home" };
      case "studio": case "batch": case "watch": case "models": return { name: parts[0], station: true, unknown: !window.OXI_NATIVE }; // desktop app only
      case "shared": return { name: "shared" };
      default: return { name: "home", unknown: true };
    }
  }

  let histIdx = 0;
  const canGoBack = () => histIdx > 0;

  function go(hash, opts = {}) {
    if (askBeforeLeaving(() => go(hash, opts))) return;
    const url = location.pathname + location.search + hash;
    const route = parseHash(hash) || { name: "home" };
    if (location.hash !== hash || opts.force) {
      if (opts.replace || location.hash === hash) history.replaceState({ oxi: histIdx }, "", url);
      else { histIdx++; history.pushState({ oxi: histIdx }, "", url); }
    }
    renderRoute(route, opts);
  }

  function back(fallbackHash) {
    if (canGoBack()) history.back();
    else go(fallbackHash || "#/", { replace: true });
  }

  window.addEventListener("popstate", (e) => {
    const from = histIdx;
    if (e.state && typeof e.state.oxi === "number") histIdx = e.state.oxi;
    else {
      // A new entry made outside go(): a typed hash, a plain link or location.hash = …
      histIdx++;
      try { history.replaceState({ oxi: histIdx }, "", location.href); } catch { /* ignore */ }
    }
    if (!inSimple()) return;
    const route = parseHash(location.hash);
    if (!route) return;
    if (shownKey() === viewKeyOf(route) && route.name !== "search") return;
    // The address has already changed: put it back while the editor asks, and make the same step again afterwards.
    const step = histIdx - from;
    if (step && askBeforeLeaving(() => history.go(step))) { history.go(-step); return; }
    renderRoute(route, { fromHistory: true });
  });
  window.addEventListener("hashchange", () => {
    if (!inSimple()) return;
    const route = parseHash(location.hash);
    if (!route || asking || shownKey() === viewKeyOf(route)) return;
    renderRoute(route, { fromHistory: true });
  });

  const homeSec = $("#sx-home");
  const listSec = $("#sx-list");
  const toolSec = $("#sx-tool");
  const mainEl = $("#sx-view");

  function teardownView() {
    runCleanups();
    if (current && current.revoke) current.revoke();
    current = null;
    if (sxRoot) sxRoot.classList.remove("is-editor", "is-tool");
  }

  /** Key of the view on screen, or of the one a transition is about to show. */
  let pendingKey = null;
  function shownKey() { return pendingKey || (current ? current.key : null); }

  function withTransition(fn, opts) {
    const animate = !opts.noAnim && !reducedMotion() && !document.hidden;
    // In-app clicks render synchronously so the new view exists the moment the click returns
    // (scripts and fast double clicks rely on it); back/forward gets a cross-fade.
    if (animate && opts.fromHistory && typeof document.startViewTransition === "function" && current) {
      try {
        const vt = document.startViewTransition(fn);
        // A newer navigation skips this one; that is not an error.
        const quiet = () => {};
        if (vt.ready) vt.ready.catch(quiet);
        if (vt.finished) vt.finished.catch(quiet);
        if (vt.updateCallbackDone) vt.updateCallbackDone.catch(quiet);
        return;
      } catch { /* fall through */ }
    }
    fn();
    if (animate && mainEl) {
      mainEl.classList.remove("is-enter");
      void mainEl.offsetWidth;
      mainEl.classList.add("is-enter");
    }
  }

  function renderRoute(route, opts = {}) {
    if (!inSimple()) return;
    if (route.name === "shared") { receiveShared(); return; }
    if (route.name === "tool" && !byId.has(route.arg)) {
      // A mistyped or old link (#/t/pdf-compres): search for its words, so the closest tool is one click away.
      const words = String(route.arg || "").replace(/[-_.+/]+/g, " ").replace(/[^\p{L}\p{N} ]+/gu, "").trim().slice(0, 60);
      const hits = words ? F.search(words, {}) : [];
      // A real typo matches a name or tag (8 and up); 2 or 3 is a word somewhere in a description.
      if (hits.length && hits[0].score >= 8) {
        toast(`No tool is called “${route.arg}”. Here are the closest matches.`, "warn");
        go(`#/search/${encodeURIComponent(words)}`, { replace: true });
      } else {
        toast("That tool does not exist.", "warn");
        go("#/tools", { replace: true });
      }
      return;
    }
    if (route.unknown) { toast("That page does not exist.", "warn"); go("#/", { replace: true }); return; }
    root.removeAttribute("data-route");
    setDrawer(false);
    closeMenu(false);
    pendingKey = viewKeyOf(route);
    const doRender = () => {
      pendingKey = null;
      teardownView();
      const key = viewKeyOf(route);
      current = { view: route.name === "cat" ? "cat" : route.name, key, route };
      if (homeSec) homeSec.hidden = route.name !== "home";
      if (listSec) listSec.hidden = !["all", "cat", "search", "recent", "fav"].includes(route.name);
      if (toolSec) toolSec.hidden = route.name !== "tool" && !route.station;
      if (route.name === "home") { renderHome(); document.title = "Oxibench · Every file tool, on your device"; }
      else if (route.name === "tool") renderTool(byId.get(route.arg), opts.files || null, opts.params || null);
      else if (route.station) { window.OXI_NATIVE.wb.show(route.name, toolSec); document.title = `${route.name[0].toUpperCase()}${route.name.slice(1)} · Oxibench`; }
      else renderList(route);
      if (window.OXI_NATIVE) window.OXI_NATIVE.wb.paintTabs();
      tell("oxi-view", { view: route.name, tool: current.tool ? current.tool.id : null });
      renderSidebar();
      if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: "instant" });
    };
    withTransition(doRender, opts);
    if (booted && !opts.keepFocus) focusViewSoon();
  }

  /* After an in-app navigation, keyboard and screen-reader users land on the new page's heading (the clicked link
   * is gone, so focus would otherwise fall back to <body> at the top of the document). Not on the first load, and
   * not when the new view already put focus somewhere inside itself (a tool focusing its editor). */
  let booted = false;
  let focusTimer = 0;
  function viewHeading() {
    if (!current) return null;
    if (current.view === "home") return $("#sx-title");
    if (current.route.station) return $("#sx-tool h1");
    if (current.view === "tool") return sxRoot && sxRoot.classList.contains("is-editor") ? null : $("#sx-tool .sx-th h1");
    return $("#sx-list-title");
  }
  function focusViewSoon() {
    cancelAnimationFrame(focusTimer);
    focusTimer = requestAnimationFrame(() => requestAnimationFrame(() => {
      const a = document.activeElement;
      if (document.querySelector("dialog[open], .sx-menu:not([hidden])")) return;
      if (a && a !== document.body && a.isConnected && mainEl && mainEl.contains(a) && a.getClientRects().length) return;
      const h = viewHeading();
      if (!h || !h.getClientRects().length) return;
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }));
  }
  // "Skip to content" jumps over the nav and the sidebar to the page's own heading.
  const skipLink = $(".skip");
  if (skipLink) skipLink.addEventListener("click", (e) => {
    if (!inSimple()) return;
    const h = viewHeading();
    if (!h || !h.getClientRects().length) return;
    e.preventDefault();
    h.setAttribute("tabindex", "-1");
    h.focus();
  });

  function openTool(id, files, params) {
    if (!byId.has(id)) return;
    const list = !files ? null : Array.isArray(files) ? files : [files];
    if (!inSimple()) setMode("simple", { silent: true });
    go(toolHash(id), { files: list, params, force: Boolean(list) });
  }

  /* ------------------------------------------------ cards */
  function starButton(tool, extraCls) {
    const on = favorites.has(tool.id);
    const b = el("button", {
      type: "button",
      class: `sx-star${extraCls ? ` ${extraCls}` : ""}`,
      dataset: { star: tool.id },
      "aria-pressed": String(on),
      "aria-label": on ? `Remove ${tool.name} from favorites` : `Add ${tool.name} to favorites`,
      title: on ? "Remove from favorites (F)" : "Add to favorites (F)",
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); toggleFav(tool.id, b); },
    }, svgUse("i-star"));
    return b;
  }

  // Recent page: take one tool out of the history (Undo puts it back where it was); focus moves to the next card.
  function recentRemoveButton(tool, route) {
    return el("button", {
      type: "button",
      class: "sx-star sx-card__rm",
      "aria-label": `Remove ${tool.name} from recent`,
      title: "Remove from recent",
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation();
        const at = recent.indexOf(tool.id);
        if (at < 0) return;
        const next = recent[at + 1] || recent[at - 1];
        recent = recent.filter((id) => id !== tool.id);
        store.set("oxi-recent", JSON.stringify(recent));
        renderSidebar();
        renderList(route);
        const focusCard = (id) => { const a = id && document.querySelector(`#sx-grid .sx-card__main[data-tool="${CSS.escape(id)}"]`); (a || document.querySelector("#sx-empty .btn, h1"))?.focus?.({ preventScroll: false }); };
        focusCard(next);
        toast(`${tool.name} removed from recent`, { kind: "info", action: { label: "Undo", run: () => {
          if (recent.includes(tool.id)) return;
          recent.splice(Math.min(at, recent.length), 0, tool.id);
          store.set("oxi-recent", JSON.stringify(recent));
          renderSidebar();
          if (current && current.view === "recent") { renderList(route); focusCard(tool.id); }
        } } });
      },
    }, svgUse("i-close"));
  }

  function badgeOf(tool) {
    if (!tool.badge) return null;
    const b = String(tool.badge);
    const kind = /new/i.test(b) ? "new" : tool.cat === "apple" ? "local" : "info";
    return el("span", { class: `sx-badge sx-badge--${kind}`, text: b.toUpperCase() === "NEW" ? "New" : b });
  }

  function makeCard(tool, idx, hits, params, opts = {}) {
    const cat = catOf(tool);
    return el("article", { class: `sx-card ${cat.cls}`, style: { "--i": String(Math.min(idx || 0, 16)) } },
      el("a", {
        href: toolHash(tool.id),
        class: "sx-card__main",
        dataset: { tool: tool.id },
        onClick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          playSound("click");
          openTool(tool.id, null, params);
        },
      },
        toolIcon(tool, "md"),
        el("span", { class: "sx-card__t" }, el("span", { class: "sx-card__n" }, ...(hits ? marked(tool.name, hits) : [tool.name])), opts.noBadge ? null : badgeOf(tool)),
        el("span", { class: "sx-card__d", text: tool.desc }),
        // "pdf to jpg": say that the converter opens with the target already picked.
        params && params.format ? el("span", { class: "sx-card__via" }, svgUse("i-arrow"), `Opens with ${String(params.format).toUpperCase()} picked`) : null,
      ),
      starButton(tool),
    );
  }

  /* ------------------------------------------------ home */
  const STUDIO = ["convert-any", "image-editor", "video-editor", "pdf-editor", "audio-editor", "sheet-editor", "doc-editor"];
  // Short card copy (the catalog descriptions are written for tool pages and get clipped here).
  const STUDIO_BLURB = {
    "convert-any": "Drop any file and turn it into another format: documents, images, audio, video, data.",
    "image-editor": "Crop, adjust, add text and layers.",
    "video-editor": "Cut clips, add titles and music.",
    "pdf-editor": "Edit text, reorder pages, sign.",
    "audio-editor": "Cut, fade and clean up sound.",
    "sheet-editor": "Formulas, sort and filter for CSV and Excel.",
    "doc-editor": "Write Word, Markdown and HTML documents.",
  };

  function studioArt(id) {
    const art = el("span", { class: `sx-art sx-art--${id}`, "aria-hidden": "true" });
    if (id === "convert-any") {
      const rows = [["DOCX", "PDF"], ["HEIC", "JPG"], ["MOV", "MP4"]];
      for (const [a, b] of rows) art.append(el("span", { class: "sx-art__row" }, el("i", { text: a }), el("b"), el("i", { text: b })));
    } else if (id === "image-editor") {
      art.append(el("span", { class: "sx-art__photo" }, el("i", { class: "sun" }), el("i", { class: "m1" }), el("i", { class: "m2" })),
        el("span", { class: "sx-art__crop" }, el("i"), el("i"), el("i"), el("i")));
    } else if (id === "video-editor") {
      const strip = el("span", { class: "sx-art__frames" });
      for (let i = 0; i < 5; i++) strip.append(el("i"));
      const tl = el("span", { class: "sx-art__tl" }, el("i", { style: { "--w": "38%" } }), el("i", { style: { "--w": "24%" } }), el("i", { style: { "--w": "30%" } }));
      art.append(strip, tl, el("span", { class: "sx-art__head" }));
    } else if (id === "pdf-editor") {
      for (let i = 0; i < 3; i++) {
        const page = el("span", { class: "sx-art__page" });
        for (let j = 0; j < 5; j++) page.append(el("i"));
        art.append(page);
      }
      art.append(el("span", { class: "sx-art__sign", text: "Signed" }));
    } else if (id === "audio-editor") {
      const wave = el("span", { class: "sx-art__wave" });
      for (let i = 0; i < 36; i++) {
        const h = 18 + Math.round(70 * Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.21)));
        wave.append(el("i", { style: { "--h": `${h}%` } }));
      }
      art.append(wave, el("span", { class: "sx-art__sel" }));
    } else if (id === "sheet-editor") {
      const grid = el("span", { class: "sx-art__grid" });
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) grid.append(el("i", { class: r === 0 ? "h" : c === 0 ? "k" : r === 2 && c === 2 ? "sel" : "" }));
      art.append(grid, el("span", { class: "sx-art__fx", text: "=SUM(B2:B4)" }));
    } else if (id === "doc-editor") {
      const page = el("span", { class: "sx-art__doc" });
      page.append(el("i", { class: "h1" }));
      for (let j = 0; j < 6; j++) page.append(el("i", { class: j === 3 ? "short" : "" }));
      art.append(page, el("span", { class: "sx-art__caret" }));
    }
    return art;
  }

  function renderStudio() {
    const host = $("#sx-studio");
    if (!host) return;
    host.textContent = "";
    STUDIO.forEach((id, i) => {
      const t = byId.get(id);
      if (!t) return;
      host.append(el("a", {
        href: toolHash(t.id),
        class: `sx-studio__card${i === 0 ? " is-hero" : ""}`,
        dataset: { tool: t.id },
        onClick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); playSound("click"); openTool(t.id); },
      },
        studioArt(t.id),
        el("span", { class: "sx-studio__body" },
          el("span", { class: "sx-studio__t", text: t.name }),
          el("span", { class: "sx-studio__d", text: STUDIO_BLURB[t.id] || t.desc }),
          el("span", { class: "sx-studio__go" }, i === 0 ? "Convert a file" : "Open editor", svgUse("i-arrow")),
        ),
      ));
    });
  }

  function chipFor(tool, opts = {}) {
    const cat = catOf(tool);
    return el("a", {
      href: toolHash(tool.id),
      class: `sx-qchip ${cat.cls}`,
      onClick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); playSound("click"); openTool(tool.id); },
    }, toolIcon(tool, "sm"), el("span", { text: tool.name }), opts.star ? el("span", { class: "sx-qchip__star" }, svgUse("i-star")) : null);
  }

  function renderQuick() {
    const host = $("#sx-quick");
    const wrap = $("#sx-quick-block");
    if (!host || !wrap) return;
    host.textContent = "";
    const favs = [...favorites].map((id) => byId.get(id)).filter(Boolean);
    const rec = recent.map((id) => byId.get(id)).filter((t) => t && !favorites.has(t.id));
    const items = [...favs.map((t) => [t, true]), ...rec.map((t) => [t, false])].slice(0, 10);
    wrap.hidden = items.length === 0;
    for (const [t, star] of items) host.append(chipFor(t, { star }));
  }

  function renderHome() {
    renderStudio();
    renderQuick();
    const popEl = $("#sx-popular");
    if (popEl) {
      popEl.textContent = "";
      TOOLS.filter((t) => t.popular && t.cat !== "studio").slice(0, 12).forEach((t, i) => popEl.append(makeCard(t, i, null, undefined, { noBadge: true })));
    }
    const catsEl = $("#sx-cats");
    if (catsEl) {
      catsEl.textContent = "";
      // Studio has its own section just above, so the category grid starts at PDF (and has no orphan card).
      for (const c of CATS.filter((x) => x.id !== "studio")) {
        catsEl.append(el("a", {
          href: hashForView(`cat:${c.id}`),
          class: `sx-cat ${c.cls}`,
          dataset: { view: `cat:${c.id}` },
        },
          iconBox(c.icon, c.cls, "md"),
          el("span", { class: "sx-cat__t", text: c.name }),
          el("span", { class: "sx-count", text: countByCat.get(c.id) }),
          el("span", { class: "sx-cat__d", text: c.desc }),
        ));
      }
    }
    const allLink = $("#sx-all-link");
    if (allLink) allLink.textContent = `All ${TOOLS.length} tools`;
  }
  // The developer page quotes the CLI's own tool count; it also names this app's count, from the catalog.
  for (const n of $$("[data-web-count]")) n.textContent = String(TOOLS.length);

  /* ------------------------------------------------ list views: all, category, search, recent, favorites */
  // Filter state per list view (All tools, each category), so Back returns to the same narrowed list.
  const listStates = new Map();
  const listStateFor = (key) => {
    if (!listStates.has(key)) listStates.set(key, { filter: "all", sort: "popular", q: "", cat: "all" });
    return listStates.get(key);
  };
  let listState = listStateFor("all");

  function renderList(route, opts = {}) {
    const titleEl = $("#sx-list-title");
    const subEl = $("#sx-list-sub");
    const icoEl = $("#sx-list-ico");
    const toolsEl = $("#sx-list-tools");
    const gridEl = $("#sx-grid");
    const emptyEl = $("#sx-empty");
    if (!gridEl) return;
    listState = listStateFor(route.name === "cat" ? `cat:${route.arg}` : route.name);

    let items = [];
    let title = "All tools";
    let sub = `${TOOLS.length} tools. Everything runs in this tab.`;
    let ico = null;
    let grouped = false;
    let hitsFor = null;
    let filterable = false;

    if (route.name === "search") {
      const res = route.arg.trim() ? F.search(route.arg, { recent }) : [];
      items = res.map((r) => r.tool);
      const hm = new Map(res.map((r) => [r.tool.id, r.hits]));
      hitsFor = (t) => hm.get(t.id);
      title = route.arg.trim() ? `“${route.arg.trim()}”` : "Search";
      sub = items.length ? `${items.length} matching ${items.length === 1 ? "tool" : "tools"}` : "";
      document.title = route.arg.trim() ? `Search: ${route.arg.trim()} · Oxibench` : "Search · Oxibench";
    } else if (route.name === "all") {
      items = TOOLS;
      grouped = true;
      filterable = true;
      document.title = "All tools · Oxibench";
    } else if (route.name === "recent") {
      items = recent.map((id) => byId.get(id)).filter(Boolean);
      title = "Recent";
      sub = items.length ? "Tools you opened in this browser, newest first." : "";
      ico = iconBox(NAV_ICONS.recent, "c-recent", "lg");
      document.title = "Recent · Oxibench";
    } else if (route.name === "fav") {
      items = [...favorites].map((id) => byId.get(id)).filter(Boolean);
      title = "Favorites";
      sub = items.length ? "Your pinned tools, saved in this browser." : "";
      ico = iconBox(NAV_ICONS.fav, "c-fav", "lg");
      document.title = "Favorites · Oxibench";
    } else if (route.name === "cat") {
      const cat = catById.get(route.arg);
      items = TOOLS.filter((t) => t.cat === route.arg);
      title = cat ? cat.name : "Tools";
      sub = cat ? cat.desc : "";
      ico = cat ? iconBox(cat.icon, cat.cls, "lg") : null;
      filterable = true;
      document.title = `${title} tools · Oxibench`;
    }

    if (titleEl) titleEl.textContent = title;
    if (subEl) { subEl.textContent = sub; subEl.hidden = !sub; }
    if (icoEl) { icoEl.textContent = ""; if (ico) icoEl.append(ico); icoEl.hidden = !ico; }
    if (current) current.listItems = items;

    // Filter bar (All tools and categories): a filter field, category chips (All tools only),
    // what the tool takes, and the sort order. Everything narrows the grid in place.
    let filterInput = null;
    if (toolsEl && opts.gridOnly) {
      // Typing in the filter: keep the bar (and the caret, and any IME composition) as it is.
      const clr = $(".sx-filter__clear", toolsEl);
      if (clr && filterable) clr.hidden = !listState.q;
    } else if (toolsEl) {
      const keepFocus = document.activeElement && document.activeElement.id === "sx-filter";
      const caret = keepFocus ? document.activeElement.selectionStart : null;
      toolsEl.textContent = "";
      toolsEl.hidden = !filterable;
      if (route.name === "search") {
        // The query stays editable on its own page: results follow as you type (the URL follows too, without
        // adding history entries), ↓ or Enter go to the first result, Esc clears.
        toolsEl.hidden = false;
        let t = 0;
        const input = el("input", {
          type: "search", id: "sx-filter", class: "sx-filter__input", value: route.arg, autocomplete: "off", spellcheck: "false",
          enterkeyhint: "search", placeholder: `Search ${TOOLS.length} tools`, "aria-label": "Search tools", "aria-controls": "sx-grid",
          onInput: (e) => {
            clearTimeout(t);
            const v = e.target.value;
            clrBtn.hidden = !v;
            t = setTimeout(() => {
              route.arg = v;
              try { history.replaceState(history.state, "", `${location.pathname}${location.search}#/search/${encodeURIComponent(v.trim())}`); } catch { /* ignore */ }
              renderList(route, { gridOnly: true });
              announceSoon(v.trim() ? (gridEl.querySelector(".sx-card") ? sub0() : "No tool matches") : "");
            }, 90);
          },
          onKeydown: (e) => {
            if (e.key === "Escape" && e.target.value) { e.preventDefault(); e.stopPropagation(); e.target.value = ""; e.target.dispatchEvent(new Event("input")); }
            else if (e.key === "ArrowDown" || e.key === "Enter") {
              const firstCard = gridEl.querySelector(".sx-card__main");
              if (!firstCard) return;
              e.preventDefault();
              if (e.key === "Enter") firstCard.click(); else firstCard.focus();
            }
          },
        });
        const sub0 = () => (subEl ? subEl.textContent : "");
        const clrBtn = el("button", { type: "button", class: "sx-filter__clear", hidden: !route.arg, "aria-label": "Clear search", title: "Clear (Esc)", onClick: () => {
          input.value = ""; input.dispatchEvent(new Event("input")); input.focus();
        } }, svgUse("i-close"));
        toolsEl.append(el("div", { class: "sx-filterbar" }, el("label", { class: "sx-filter" }, svgUse("i-search"), input, clrBtn)));
      }
      if (filterable) {
        const counts = new Map();
        for (const t of items) {
          const ins = F.inputsOf(t);
          const keys = ins.length ? ins.filter((g) => g !== "any" && g !== "gif") : ["none"];
          if (ins.includes("any")) keys.push("any");
          for (const k of new Set(keys)) counts.set(k, (counts.get(k) || 0) + 1);
        }
        const keys = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
        if (!["all", ...keys].includes(listState.filter)) listState.filter = "all";
        const label = (k) => (k === "none" ? "No file needed" : k === "any" ? "Any file" : (F.GROUPS[k] || { label: k }).label);

        filterInput = el("input", {
          type: "search", id: "sx-filter", class: "sx-filter__input", value: listState.q, autocomplete: "off", spellcheck: "false",
          placeholder: route.name === "cat" ? `Filter ${items.length} ${title} tools` : `Filter ${items.length} tools`,
          "aria-label": "Filter tools", "aria-controls": "sx-grid",
          onInput: (e) => { listState.q = e.target.value; renderList(route, { gridOnly: true }); },
          onKeydown: (e) => {
            if (e.key === "Escape" && listState.q) { e.preventDefault(); e.stopPropagation(); e.target.value = ""; listState.q = ""; renderList(route, { gridOnly: true }); }
            else if (e.key === "ArrowDown" || e.key === "Enter") {
              const firstCard = gridEl.querySelector(".sx-card__main");
              if (!firstCard) return;
              e.preventDefault();
              if (e.key === "Enter") firstCard.click(); else firstCard.focus();
            }
          },
        });
        const field = el("label", { class: "sx-filter" }, svgUse("i-search"), filterInput,
          el("button", { type: "button", class: "sx-filter__clear", hidden: !listState.q, "aria-label": "Clear filter", title: "Clear (Esc)", onClick: () => {
            listState.q = ""; filterInput.value = ""; renderList(route, { gridOnly: true }); filterInput.focus();
          } }, svgUse("i-close")));

        const takes = el("label", { class: "sx-sort" }, el("span", { class: "sx-vh", text: "Takes" }),
          el("select", { onChange: (e) => { listState.filter = e.target.value; renderList(route); } },
            el("option", { value: "all", text: "Takes any input" }),
            ...keys.map((k) => el("option", { value: k, text: `${label(k)} (${counts.get(k)})` }))));
        takes.querySelector("select").value = listState.filter;
        takes.hidden = keys.length <= 1;
        const sort = el("label", { class: "sx-sort" }, el("span", { class: "sx-vh", text: "Sort" }),
          el("select", { onChange: (e) => { listState.sort = e.target.value; renderList(route); } },
            el("option", { value: "popular", text: "Popular first" }), el("option", { value: "az", text: "A to Z" })));
        sort.querySelector("select").value = listState.sort;
        const row = el("div", { class: "sx-filterbar" }, field, el("div", { class: "sx-filterbar__sel" }, takes, sort));
        toolsEl.append(row);

        if (route.name === "all") {
          if (listState.cat !== "all" && !catById.has(listState.cat)) listState.cat = "all";
          const chips = el("div", { class: "sx-chipbar", role: "group", "aria-label": "Category" });
          const mk = (id, text, n, cls) => el("button", {
            type: "button", class: `sx-chip${cls ? ` ${cls}` : ""}`, "aria-pressed": String(listState.cat === id), dataset: { cat: id },
            onClick: () => { listState.cat = id; playSound("click"); renderList(route); },
          }, text, el("span", { class: "sx-chip__n", text: n }));
          chips.append(mk("all", "All", items.length));
          for (const c of CATS) chips.append(mk(c.id, c.name, countByCat.get(c.id) || 0, c.cls));
          toolsEl.append(chips);
          requestAnimationFrame(() => { const on = chips.querySelector('[aria-pressed="true"]'); if (on && on.dataset.cat !== "all") on.scrollIntoView({ block: "nearest", inline: "nearest" }); });
        }
        if (keepFocus) { filterInput.focus(); try { filterInput.setSelectionRange(caret, caret); } catch { /* search inputs */ } }
      }
    }

    if (toolsEl && route.name === "recent" && items.length) {
      toolsEl.hidden = false;
      toolsEl.append(el("span", { class: "sx-list__note", text: "Kept only in this browser" }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => {
          const was = recent.slice();
          recent = [];
          store.set("oxi-recent", "[]");
          renderSidebar();
          renderList(route);
          toast("Recent tools cleared", { kind: "info", action: { label: "Undo", run: () => {
            recent = was; store.set("oxi-recent", JSON.stringify(was)); renderSidebar();
            if (current && current.view === "recent") renderList(route);
          } } });
        } }, svgUse("i-close"), el("span", { text: "Clear history" })));
    }

    let shown = items;
    if (filterable && route.name === "all" && listState.cat !== "all") shown = shown.filter((t) => t.cat === listState.cat);
    if (filterable && listState.filter !== "all") {
      shown = shown.filter((t) => {
        const ins = F.inputsOf(t);
        if (listState.filter === "none") return ins.length === 0;
        return ins.includes(listState.filter);
      });
    }
    const q = filterable ? listState.q.trim() : "";
    if (q) {
      // Typed filter: ranked like search (names, descriptions, tags, formats), matches highlighted.
      const res = F.search(q, { recent, tools: shown });
      const hm = new Map(res.map((r) => [r.tool.id, r.hits]));
      shown = res.map((r) => r.tool);
      hitsFor = (t) => hm.get(t.id);
      if (listState.sort === "az") shown = shown.slice().sort((a, b) => a.name.localeCompare(b.name));
    } else if (filterable && listState.sort === "az") shown = shown.slice().sort((a, b) => a.name.localeCompare(b.name));
    else if (filterable && route.name === "cat") shown = shown.slice().sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular)));
    if (filterable) {
      const narrowed = shown.length !== items.length;
      if (subEl && narrowed) { subEl.textContent = `${shown.length} of ${items.length} tools`; subEl.hidden = false; }
      announceSoon(narrowed ? `${shown.length} ${shown.length === 1 ? "tool" : "tools"}` : "");
    }

    gridEl.textContent = "";
    if (grouped && listState.sort !== "az" && !q) {
      gridEl.className = "sx-groups";
      let i = 0;
      for (const c of CATS) {
        const inCat = shown.filter((t) => t.cat === c.id);
        if (!inCat.length) continue;
        const grid = el("div", { class: "sx-grid" });
        for (const t of inCat) grid.append(makeCard(t, i++));
        gridEl.append(el("section", { class: "sx-group", "aria-label": c.name },
          el("header", { class: "sx-group__h" },
            iconBox(c.icon, c.cls, "sm"),
            el("h2", { text: c.name }),
            el("span", { class: "sx-count", text: inCat.length }),
            el("a", { class: "sx-link", href: hashForView(`cat:${c.id}`), dataset: { view: `cat:${c.id}` } }, "Open", svgUse("i-arrow")),
          ),
          grid));
      }
    } else {
      gridEl.className = "sx-grid";
      // "pdf to jpg" opens Convert anything with JPG already picked.
      const to = route.name === "search" && typeof F.targetOf === "function" ? F.targetOf(route.arg) : null;
      shown.forEach((t, i) => {
        const card = makeCard(t, i, hitsFor ? hitsFor(t) : null, to && t.id === "convert-any" ? { format: to } : undefined);
        if (route.name === "recent") { card.classList.add("sx-card--rm"); card.append(recentRemoveButton(t, route)); }
        gridEl.append(card);
      });
    }

    if (emptyEl) {
      emptyEl.hidden = shown.length > 0;
      if (!shown.length) {
        emptyEl.textContent = "";
        const [head, text, btn] = route.name === "search"
          ? (route.arg.trim() ? ["No tool matches that", "Try a format or a task: pdf, heic, compress, qr, json, password.", null] : ["Search every tool", "Type a format or a task, such as pdf to word, heic, compress or qr.", null])
          : route.name === "fav"
            ? ["No favorites yet", TOUCH ? "Tap the star on any tool to pin it here." : "Press the star on any tool, or F on a tool page, to pin it here.", ["Browse all tools", "#/tools"]]
            : route.name === "recent"
              ? ["Nothing opened yet", "Tools you open appear here.", ["Browse all tools", "#/tools"]]
              : ["No tools match", q ? `Nothing here matches “${q}”. Try another word, or search every tool.` : "Pick another filter above.", null];
        emptyEl.append(
          el("span", { class: "sx-empty__ico" }, route.name === "recent" ? svgPaths(NAV_ICONS.recent) : svgUse(route.name === "search" ? "i-search" : "i-star")),
          el("b", { text: head }),
          el("span", { text }),
          ...(btn ? [el("a", { class: "btn btn--ghost btn--sm", href: btn[1], dataset: { view: "all" }, text: btn[0] })] : []),
        );
        if (filterable) {
          emptyEl.append(el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => {
            Object.assign(listState, { q: "", filter: "all", cat: "all" });
            renderList(route);
          } }, svgUse("i-reset"), "Clear filters"));
          if (q) emptyEl.append(el("a", { class: "btn btn--ghost btn--sm", href: `#/search/${encodeURIComponent(q)}` }, svgUse("i-search"), `Search all tools for “${q}”`));
        }
        if (route.name === "search") {
          const typed = route.arg.trim();
          if (typed) {
            const near = F.nearest(typed, 4, TOOLS);
            const list = el("div", { class: "sx-empty__sugg", role: "group", "aria-label": near.close ? "Closest tools" : "Popular tools" });
            for (const t of near.tools) {
              list.append(el("a", { class: "sx-chip sx-chip--tool", href: toolHash(t.id), onClick: (e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault(); playSound("click"); openTool(t.id);
              } }, toolIcon(t), el("span", { text: t.name })));
            }
            emptyEl.append(el("span", { class: "sx-empty__lead", text: near.close ? "Did you mean" : "Popular tools" }), list,
              el("div", { class: "sx-empty__acts" },
                el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => {
                  const i = $("#sx-filter");
                  if (i) { i.value = ""; i.dispatchEvent(new Event("input")); i.focus(); }
                } }, svgUse("i-close"), "Clear search"),
                el("a", { class: "btn btn--ghost btn--sm", href: "#/tools", dataset: { view: "all" } }, svgUse("i-grid"), `All ${TOOLS.length} tools`)));
          } else {
            const sugg = el("div", { class: "sx-empty__sugg" });
            for (const q of ["pdf", "heic", "compress", "qr", "json", "video"]) sugg.append(el("a", { class: "sx-chip", href: `#/search/${q}`, text: q }));
            emptyEl.append(sugg);
          }
        }
      }
    }
  }

  /* ------------------------------------------------ samples (for "Try a sample") */
  function samplePng() {
    const c = document.createElement("canvas");
    c.width = 960; c.height = 600;
    const g = c.getContext("2d");
    const bg = g.createLinearGradient(0, 0, 960, 600);
    bg.addColorStop(0, "#1b2430");
    bg.addColorStop(1, "#4a2a1c");
    g.fillStyle = bg;
    g.fillRect(0, 0, 960, 600);
    g.fillStyle = "#f2b35b";
    g.beginPath(); g.arc(700, 190, 90, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#28323f";
    g.beginPath(); g.moveTo(0, 600); g.lineTo(260, 300); g.lineTo(470, 520); g.lineTo(640, 360); g.lineTo(960, 600); g.closePath(); g.fill();
    g.fillStyle = "#f2f3f5";
    g.font = "600 52px -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText("Oxibench sample", 56, 110);
    return new Promise((resolve) => c.toBlob((blob) => resolve(new File([blob], "sample-photo.png", { type: "image/png" })), "image/png"));
  }
  function samplePdf() {
    // A one-page report written by hand with a correct xref table. Its streams are stored without
    // compression (a heading, a paragraph and a 200 × 120 colour chart as raw RGB), the way simple
    // generators write PDFs, so Compress PDF has something real to shrink and text tools find text.
    const enc = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 0xff; return u; };
    const W = 200, H = 120;
    const img = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3;
        const bar = Math.floor(x / 40);
        const top = H - 20 - [70, 52, 88, 40, 64][bar];
        const inBar = x % 40 > 6 && x % 40 < 34 && y > top && y < H - 12;
        const c = inBar ? [[217, 72, 15], [28, 126, 214], [47, 158, 68], [240, 140, 0], [132, 94, 247]][bar] : [246, 247, 248];
        img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2];
      }
    }
    const para = [
      "This one-page report was made in your browser to try this tool.",
      "Nothing was uploaded: the file was written by the page itself.",
      "Its text and the chart below are stored without compression,",
      "the way many simple PDF writers save them, so a compressor",
      "has real work to do. Oxibench runs every step in this tab.",
    ];
    let content = "BT /F1 26 Tf 72 760 Td (Oxibench sample report) Tj ET\n";
    para.forEach((line, i) => { content += `BT /F1 12 Tf 72 ${724 - i * 18} Td (${line}) Tj ET\n`; });
    content += "q 400 0 0 240 72 360 cm /Im1 Do Q\n";
    content += "BT /F1 10 Tf 72 340 Td (Figure 1. Files processed per day, by family.) Tj ET\n";
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>",
      [`<< /Length ${content.length} >>\nstream\n${content}endstream`],
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      [`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${img.length} >>\nstream\n`, img, "\nendstream"],
    ];
    const parts = [];
    let len = 0;
    const put = (p) => { const u = typeof p === "string" ? enc(p) : p; parts.push(u); len += u.length; };
    put("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
    const offs = [];
    objs.forEach((o, i) => {
      offs.push(len);
      put(`${i + 1} 0 obj\n`);
      for (const p of Array.isArray(o) ? o : [o]) put(p);
      put("\nendobj\n");
    });
    const xref = len;
    let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (const o of offs) tail += `${String(o).padStart(10, "0")} 00000 n \n`;
    tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    put(tail);
    return new File(parts, "sample.pdf", { type: "application/pdf" });
  }
  function sampleWav() {
    const rate = 22050;
    const n = rate * 2;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = Math.min(1, t * 8, (2 - t) * 8);
      const v = Math.sin(2 * Math.PI * 440 * t) * 0.35 * env + Math.sin(2 * Math.PI * 660 * t) * 0.15 * env;
      dv.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return new File([buf], "sample-tone.wav", { type: "audio/wav" });
  }
  const SAMPLE_TEXT = {
    json: () => new File([JSON.stringify({ project: "Oxibench", local: true, tools: TOOLS.length, families: ["pdf", "image", "office", "data", "archive"] }, null, 2)], "sample.json", { type: "application/json" }),
    csv: () => new File(["name,team,score\nAda,blue,91\nGrace,red,87\nAlan,blue,78\nGrace,red,87\n"], "sample.csv", { type: "text/csv" }),
    md: () => new File(["# Sample notes\n\nThis **Markdown** file was made in your browser.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"], "sample.md", { type: "text/markdown" }),
    text: () => new File(["Oxibench sample text.\nContact: ada@example.com or https://example.com\nEverything stays on this device.\n"], "sample.txt", { type: "text/plain" }),
    html: () => new File(["<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Sample page</title></head>\n<body><h1>Sample page</h1><p>Made in your browser by <b>Oxibench</b>.</p><ul><li>one</li><li>two</li></ul></body></html>\n"], "sample.html", { type: "text/html" }),
    yaml: () => new File(["project: Oxibench\nlocal: true\nfamilies:\n  - pdf\n  - image\n  - data\n"], "sample.yaml", { type: "application/yaml" }),
    toml: () => new File(["project = \"Oxibench\"\nlocal = true\nfamilies = [\"pdf\", \"image\", \"data\"]\n"], "sample.toml", { type: "application/toml" }),
    svg: () => new File(['<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect width="240" height="160" rx="18" fill="#fde7dc"/><circle cx="80" cy="80" r="44" fill="#d9480f"/><rect x="138" y="44" width="72" height="72" rx="12" fill="#1c7ed6"/><text x="120" y="148" font-family="sans-serif" font-size="14" text-anchor="middle" fill="#333">Oxibench</text></svg>'], "sample.svg", { type: "image/svg+xml" }),
  };
  /** A small ZIP of the text samples (needs the media engine's zip writer). */
  async function sampleZip() {
    if (typeof window.OXI_BUILD_ZIP !== "function") return null;
    const parts = [SAMPLE_TEXT.text(), SAMPLE_TEXT.csv(), SAMPLE_TEXT.md()];
    const zip = await window.OXI_BUILD_ZIP(await Promise.all(parts.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
    return new File([zip], "sample.zip", { type: "application/zip" });
  }
  /** An office document made by the engine from the Markdown sample (downloads the office module once). */
  async function sampleOffice(fmt) {
    const conv = window.OXI_CONVERT;
    if (!conv || typeof conv.convert !== "function") return null;
    const out = await conv.convert(SAMPLE_TEXT.md(), fmt);
    return new File([out.blob], `sample.${fmt}`, { type: out.mime });
  }
  /* A sample the tool can take, or null. groups = format groups the tool accepts. */
  async function makeSampleFor(groups) {
    const g = new Set(groups);
    if (g.has("svg") && !g.has("image")) return SAMPLE_TEXT.svg();
    if (g.has("image") || g.has("any")) return samplePng();
    if (g.has("pdf")) return samplePdf();
    if (g.has("audio")) return sampleWav();
    if (g.has("json")) return SAMPLE_TEXT.json();
    if (g.has("csv")) return SAMPLE_TEXT.csv();
    if (g.has("md")) return SAMPLE_TEXT.md();
    if (g.has("html")) return SAMPLE_TEXT.html();
    if (g.has("yaml")) return SAMPLE_TEXT.yaml();
    if (g.has("toml")) return SAMPLE_TEXT.toml();
    if (g.has("text")) return SAMPLE_TEXT.text();
    if (g.has("svg")) return SAMPLE_TEXT.svg();
    if (g.has("zip")) return sampleZip().catch(() => null);
    for (const fmt of ["docx", "xlsx", "pptx"]) if (g.has(fmt)) return sampleOffice(fmt).catch(() => null);
    return null;
  }
  let sampleIdx = 0;
  function homeSample() {
    const kinds = [samplePng, samplePdf, SAMPLE_TEXT.json, SAMPLE_TEXT.csv];
    return Promise.resolve(kinds[sampleIdx++ % kinds.length]());
  }

  /* ------------------------------------------------ accept matching for drops */
  function acceptLabel(accept) {
    if (!accept) return [];
    const out = [];
    for (const raw of accept.split(",")) {
      const a = raw.trim().toLowerCase();
      let t = null;
      if (a.startsWith(".")) t = a.slice(1).toUpperCase();
      else if (a === "image/*") t = "Images";
      else if (a === "video/*") t = "Video";
      else if (a === "audio/*") t = "Audio";
      if (t && !out.includes(t)) out.push(t);
    }
    return out.slice(0, 8);
  }

  /* ------------------------------------------------ results ("one standard result list") */
  const MIME_BY_EXT = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp", ico: "image/x-icon",
    svg: "image/svg+xml", avif: "image/avif", pdf: "application/pdf", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime",
    webm: "video/webm", mkv: "video/x-matroska", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", flac: "audio/flac",
    ogg: "audio/ogg", opus: "audio/ogg", txt: "text/plain", md: "text/markdown", html: "text/html", csv: "text/csv",
    json: "application/json", yaml: "text/yaml", yml: "text/yaml", toml: "text/plain", xml: "application/xml", zip: "application/zip",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  const mimeOf = (name) => MIME_BY_EXT[F.extOf(name)] || "application/octet-stream";
  // Office files, e-books and archives are ZIPs ("…openxmlformats…" contains "xml" but is binary).
  const TEXT_EXT = new Set(["md", "markdown", "csv", "tsv", "txt", "text", "log", "json", "jsonl", "ndjson", "yaml", "yml", "toml", "svg", "html", "htm", "xml", "css", "js", "sql", "ini", "srt", "vtt", "ics", "vcf", "diff", "patch"]);
  const BINARY_EXT = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "zip", "gz", "tgz", "zst", "xz", "bz2", "7z", "tar", "pdf", "rtf", "doc", "xls", "ppt", "wasm", "bin", "oxenc", "enc", "age", "ttf", "otf", "woff", "woff2", "jar", "apk"]);
  function isTextual(mime, name) {
    const ext = F.extOf(name);
    if (BINARY_EXT.has(ext)) return false;
    if (TEXT_EXT.has(ext)) return true;
    return /^text\//.test(mime) || /^application\/(json|xml|yaml|x-yaml|toml|javascript|x-ndjson)$/.test(mime) || /^image\/svg\+xml$/.test(mime) || /\+(json|xml)$/.test(mime);
  }
  /** Tint of a file-type tile, by extension. */
  function tileClass(name) {
    const ext = F.extOf(name);
    if (ext === "pdf") return "fmt--pdf";
    if (/^(docx?|odt|rtf|md|markdown|html?|txt|epub)$/.test(ext)) return "fmt--docs";
    if (/^(xlsx?|ods|csv|tsv)$/.test(ext)) return "fmt--sheets";
    if (/^(pptx?|odp)$/.test(ext)) return "fmt--slides";
    if (/^(zip|gz|tgz|zst|xz|bz2|7z|tar|jar|apk)$/.test(ext)) return "fmt--archive";
    if (/^(json|ya?ml|toml|xml|oxenc|enc|age)$/.test(ext)) return "fmt--security";
    if (/^(ttf|otf|woff2?|mp4|mov|webm|mkv|svg)$/.test(ext)) return "fmt--media";
    return "";
  }
  const fileTile = (name) => el("span", { class: `sx-res__ext ${tileClass(name)}` },
    svgUse("i-file"), el("b", { text: (F.extOf(name) || "file").toUpperCase().slice(0, 5) }));
  /** Tools whose job is a smaller file: only they show "−42%" (a framed screenshot is meant to grow). */
  const SIZE_GOAL = /compress|optimi[sz]e|minify|shrink|strip|exif|clean|zstd|gzip|metadata/i;
  const isSizeGoal = (tool, opts) => (opts && typeof opts.sizeGoal === "boolean" ? opts.sizeGoal : Boolean(tool && SIZE_GOAL.test(`${tool.id} ${tool.name}`)));
  const EDITOR_FOR = { image: "image-editor", video: "video-editor", audio: "audio-editor", pdf: "pdf-editor" };
  function editorsFor(file) {
    const gs = F.groupsOfName(file.name, file.type);
    const out = [];
    for (const [g, id] of Object.entries(EDITOR_FOR)) if (gs.has(g) && byId.has(id)) out.push(byId.get(id));
    return out;
  }

  async function suggestedToolsFor(file, excludeId) {
    let ids = null;
    if (typeof window.OXI_INSPECT_FILE === "function") {
      try { ids = (await window.OXI_INSPECT_FILE(file, { quick: true })).suggestedIds || []; } catch { ids = null; }
    }
    const list = ids ? ids.map((id) => byId.get(id)).filter(Boolean) : F.toolsForFile(file).slice(0, 10);
    return list.filter((t) => t.id !== excludeId);
  }

  function useInMenu(anchor, file, fromTool) {
    const loading = el("div", { class: "sx-menu__loading" }, el("span", { class: "sx-spin" }), "Finding tools for this file…");
    const m = openMenu(anchor, { title: `Use ${file.name} in…`, items: [{ node: loading }] });
    suggestedToolsFor(file, fromTool && fromTool.id).then((tools) => {
      if (!m || !menuState || menuState.anchor !== anchor) return;
      const items = [];
      const eds = editorsFor(file).filter((t) => !fromTool || t.id !== fromTool.id);
      const conv = byId.get("convert-any");
      if (eds.length || (conv && (!fromTool || fromTool.id !== conv.id))) {
        items.push({ heading: "Studio" });
        for (const t of eds) items.push({ label: t.name, iconNode: toolIcon(t, "sm"), onClick: () => openTool(t.id, [file]) });
        if (conv && (!fromTool || fromTool.id !== conv.id)) items.push({ label: "Convert to another format", iconNode: toolIcon(conv, "sm"), onClick: () => openTool(conv.id, [file]) });
      }
      const rest = tools.filter((t) => !eds.includes(t) && t.id !== "convert-any");
      if (rest.length) {
        items.push({ heading: "Tools" });
        for (const t of rest.slice(0, 9)) items.push({ label: t.name, iconNode: toolIcon(t, "sm"), onClick: () => openTool(t.id, [file]) });
      }
      if (!items.length) items.push({ node: el("div", { class: "sx-menu__loading", text: "No other tool takes this file." }) });
      m.update(items);
      const first = $(".sx-menu__item", menuState.menu);
      if (first) first.focus({ preventScroll: true });
    });
  }

  /** Result thumbnail. item.thumb (optional) overrides the built-in preview: a Blob, an image URL, a Node,
   *  or a function returning (a promise of) one of those, e.g. a rendered first page of a PDF. */
  function thumbFor(item, url, track) {
    const box = el("span", { class: "sx-res__thumb" }, previewFor(item, url));
    const put = (t) => {
      if (!t) return;
      if (t instanceof Node) { box.replaceChildren(t); return; }
      let src = t;
      if (t instanceof Blob) { src = URL.createObjectURL(t); track(src); }
      if (typeof src === "string") box.replaceChildren(el("img", { src, alt: "", loading: "lazy", decoding: "async" }));
    };
    try {
      const t = typeof item.thumb === "function" ? item.thumb() : item.thumb;
      if (t && typeof t.then === "function") t.then(put, () => {}); else put(t);
    } catch { /* keep the built-in preview */ }
    return box;
  }

  function previewFor(item, url) {
    const { mime, name, blob } = item;
    if (/^image\/(png|jpeg|webp|gif|bmp|avif|svg\+xml|x-icon)$/.test(mime)) return el("img", { src: url, alt: "", loading: "lazy", decoding: "async" });
    if (/^video\//.test(mime)) return el("video", { src: url, muted: true, preload: "metadata", playsinline: true });
    if (/^audio\//.test(mime)) {
      const wrap = el("span", { class: "sx-res__audio" }, svgPaths(["M6 12.5V3.5l7-1.5v9", "M6 12.5a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 6 12.5ZM13 11a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 13 11Z"]));
      return wrap;
    }
    if (isTextual(mime, name) && blob.size < 400000) {
      const pre = el("span", { class: "sx-res__text" });
      blob.slice(0, 600).text().then((t) => {
        // Never draw binary as text: control bytes or replacement characters mean it is not text.
        if (/[\u0000-\u0008\u000E-\u001F�]/.test(t)) { pre.replaceWith(fileTile(name)); return; }
        pre.textContent = t.split("\n").slice(0, 7).join("\n");
      }).catch(() => {});
      return pre;
    }
    return fileTile(name);
  }

  /** opts: title, append, zipName, done (a "Done in 1.2 s." line for the header), sizeGoal (show −42%).
   *  Returns the result box; box.oxiNext = { label, run(btn) } is the next step for the phone action bar. */
  function renderResults(host, list, opts, tool, track) {
    const items = list.map((f) => {
      const name = String(f.name || "result");
      const mime = f.mime || (f.blob && f.blob.type) || mimeOf(name);
      const blob = f.blob instanceof Blob ? (f.blob.type ? f.blob : new Blob([f.blob], { type: mime })) : new Blob([f.bytes || f.data || ""], { type: mime });
      return { name, mime, blob, before: typeof f.before === "number" ? f.before : null, note: f.note || null, thumb: f.thumb || null };
    });
    const sizeGoal = isSizeGoal(tool, opts);
    const total = items.reduce((s, i) => s + i.blob.size, 0);
    const before = sizeGoal && items.every((i) => i.before !== null) ? items.reduce((s, i) => s + i.before, 0) : null;
    // Smaller is the goal: a saving is green; a file that grew is a warning, never styled like a saving.
    const delta = (b, a) => {
      if (!b) return null;
      const p = Math.round(((a - b) / b) * 100);
      if (p > 0) return el("span", { class: "sx-delta is-up", text: `${p}% larger` });
      return el("span", { class: `sx-delta ${p < 0 ? "is-down" : ""}`, text: p === 0 ? "same size" : `−${Math.abs(p)}%` });
    };
    const zipAll = async (btn) => {
      if (typeof window.OXI_BUILD_ZIP !== "function") { toast("ZIP export is still loading. Try again in a moment.", "warn"); return; }
      if (btn) btn.disabled = true;
      try {
        const zip = await window.OXI_BUILD_ZIP(await Promise.all(items.map(async (i) => ({ name: i.name, bytes: new Uint8Array(await i.blob.arrayBuffer()) }))));
        downloadFile(zip, opts.zipName || `${tool ? tool.id : "oxibench"}-results.zip`, "application/zip", { button: btn });
      } catch (err) {
        toast(`Could not build the ZIP: ${err && err.message ? err.message : err}`, "err");
      } finally { if (btn) btn.disabled = false; }
    };
    const ul = el("ul", { class: "sx-res__list" });
    for (const it of items) {
      const url = URL.createObjectURL(it.blob);
      track(url);
      const file = new File([it.blob], it.name, { type: it.mime });
      const textual = isTextual(it.mime, it.name) && it.blob.size < 2_000_000;
      const showBefore = sizeGoal && it.before !== null;
      ul.append(el("li", { class: "sx-res__item" },
        thumbFor(it, url, track),
        el("span", { class: "sx-res__meta" },
          el("b", { class: "sx-res__name", title: it.name, text: it.name }),
          el("span", { class: "sx-res__size" },
            showBefore ? el("span", { class: "sx-res__before", text: fmtBytes(it.before) }) : null,
            showBefore ? svgUse("i-arrow") : null,
            el("span", { text: fmtBytes(it.blob.size) }),
            showBefore ? delta(it.before, it.blob.size) : null),
          it.note ? el("span", { class: "sx-res__note", text: it.note }) : null,
        ),
        el("span", { class: "sx-res__acts" },
          el("button", { type: "button", class: `btn btn--sm ${items.length === 1 ? "btn--primary" : "btn--ghost"}`, onClick: (e) => downloadFile(it.blob, it.name, it.mime, { button: e.currentTarget }) }, svgUse("i-download"), el("span", { text: "Download" })),
          textual ? el("button", { type: "button", class: "btn btn--ghost btn--sm", "aria-label": `Copy ${it.name}`, onClick: async () => copyText(await it.blob.text(), it.name) }, svgUse("i-copy"), el("span", { class: "sx-hide-sm", text: "Copy" })) : null,
          el("button", { type: "button", class: "btn btn--ghost btn--sm sx-usein", "aria-haspopup": "menu", "aria-expanded": "false", onClick: (e) => useInMenu(e.currentTarget, file, tool) }, el("span", { text: "Use in…" }), svgUse("i-chevron")),
        ),
      ));
    }
    const head = el("div", { class: "sx-res__head" },
      el("span", { class: "sx-res__ok" }, svgUse("i-check")),
      el("span", { class: "sx-res__title" },
        el("b", { text: opts.title || (items.length === 1 ? "Your file is ready" : `${items.length} files are ready`) }),
        el("span", { class: "sx-res__sum" },
          before !== null ? `${fmtBytes(before)} → ${fmtBytes(total)}` : `${items.length} ${items.length === 1 ? "file" : "files"} · ${fmtBytes(total)}`,
          before !== null ? delta(before, total) : null,
          el("span", { class: "sx-res__done", text: opts.done || "", hidden: !opts.done }))),
      items.length > 1 ? el("button", { type: "button", class: "btn btn--primary btn--sm", onClick: (e) => zipAll(e.currentTarget) },
        svgUse("i-download"), el("span", { text: "Download all (.zip)" })) : null,
    );
    const box = el("section", { class: "sx-res", "aria-label": "Results" }, head, ul);
    box.oxiNext = items.length === 1
      ? { label: "Download", run: (btn) => downloadFile(items[0].blob, items[0].name, items[0].mime, { button: btn }) }
      : { label: "Download all", run: (btn) => zipAll(btn) };
    if (!opts.append) host.textContent = "";
    host.append(box);
    playSound("success");
    return box;
  }

  /* ------------------------------------------------ the tool workbench */
  const RUN_RE = /^(Run|Merge|Split|Convert|Compress|Encrypt|Decrypt|Rotate|Watermark|Number|Extract|Make|Create|Generate|Vectori[sz]e|Remove|Resize|Crop|Apply|Build|Protect|Unlock|Trim|Scan|Lift|Render|Optimi[sz]e|Clean|Strip|Pixelate|Process)\b/i;
  const kbdHint = () => el("kbd", { class: "sx-act__kbd", "aria-hidden": "true", text: `${MOD === "⌘" ? "⌘" : "Ctrl"} ↵` });

  function outputsOf(tool) {
    const spec = window.OXI_WASM_BRIDGE && window.OXI_WASM_BRIDGE.SPECS && window.OXI_WASM_BRIDGE.SPECS[tool.id];
    if (spec && spec.outFmt) return [String(spec.outFmt).toUpperCase()];
    if (tool.layout === "editor") return ["Same kinds of files, edited"];
    const m = /\bto ([A-Za-z0-9.+ /&-]+)$/.exec(tool.name);
    if (m && !/another/i.test(m[1])) return m[1].split(/\s*\/\s*|\s+or\s+/).map((s) => s.trim()).filter(Boolean);
    return null;
  }

  function aboutCard(tool, cat) {
    const ins = F.inputsOf(tool);
    const insEls = ins.length
      ? ins.filter((g) => g !== "gif" || ins.length === 1).map((g) => el("span", { class: `fmt ${(F.GROUPS[g] || {}).cls || ""}`, text: (F.GROUPS[g] || { label: g }).label }))
      : [el("span", { class: "sx-about__plain", text: ["text", "dev", "data"].includes(tool.cat) ? "Text you type or paste" : "Nothing. It makes something new." })];
    const outs = outputsOf(tool);
    const rows = [
      el("div", {}, el("dt", { text: "Takes" }), el("dd", {}, ...insEls)),
      outs ? el("div", {}, el("dt", { text: "Makes" }), el("dd", {}, ...outs.map((o) => el("span", { class: "fmt", text: o })))) : null,
      el("div", {}, el("dt", { text: "Runs" }), el("dd", { class: "sx-about__plain", text: /^(wasm|ml|convert|editor):/.test(tool.kind) ? "On this device. Works offline after first use." : "On this device." })),
    ];
    const cli = [];
    const cmds = Array.isArray(tool.cmds) ? tool.cmds : tool.cli ? [[null, tool.cli]] : [];
    for (const [label, cmd] of cmds.slice(0, 3)) {
      cli.push(el("div", { class: "sx-about__cli" },
        label ? el("span", { class: "sx-about__clil", text: label }) : null,
        el("code", { text: cmd }),
        el("button", { type: "button", class: "icon-btn icon-btn--sm", "aria-label": "Copy command", title: "Copy command", onClick: () => copyText(cmd, "command") }, svgUse("i-copy"))));
    }
    const related = TOOLS.filter((t) => t.cat === tool.cat && t.id !== tool.id)
      .sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular))).slice(0, 4);
    // Technical detail (command line, engine notes from ctx.details) in one disclosure, closed by default.
    const detailsBody = el("div", { class: "sx-details__b" },
      cli.length ? el("div", { class: "sx-details__sec" }, el("h3", { text: "Command line" }), ...cli) : null);
    const details = el("details", { class: "sx-details sx-about__more", hidden: !cli.length },
      el("summary", {}, el("span", { text: "Details" }), svgUse("i-chevron")), detailsBody);
    return el("section", { class: "sx-about", "aria-label": "About this tool" },
      el("h2", { class: "sx-about__h", text: "About this tool" }),
      el("dl", { class: "sx-about__dl" }, ...rows),
      related.length ? el("div", { class: "sx-about__sec" },
        el("h3", { text: `More ${cat.name}` }),
        el("ul", { class: "sx-about__rel" }, ...related.map((t) => el("li", {},
          el("a", { href: toolHash(t.id), onClick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); openTool(t.id); } },
            toolIcon(t, "xs"), el("span", { text: t.name }))))),
        el("a", { class: "sx-link sx-about__all", href: hashForView(`cat:${cat.id}`), dataset: { view: `cat:${cat.id}` } }, `All ${countByCat.get(cat.id)} tools`, svgUse("i-arrow"))) : null,
      details,
    );
  }

  function toolHeader(tool, cat) {
    const shareBtn = el("button", {
      type: "button", class: "sx-hbtn", "aria-label": "Copy link to this tool", title: "Copy link",
      onClick: async () => {
        const url = `${location.origin}${location.pathname}${toolHash(tool.id)}`;
        if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
          try { await navigator.share({ title: `${tool.name} · Oxibench`, url }); return; } catch { /* cancelled: copy instead */ }
        }
        copyText(url, "link");
      },
    }, svgUse("i-share"), el("span", { class: "sx-hbtn__t", text: "Share" }));
    const moreBtn = el("button", {
      type: "button", class: "sx-hbtn sx-hbtn--icon", "aria-label": "More actions", title: "More", "aria-haspopup": "menu", "aria-expanded": "false",
      onClick: (e) => {
        const prefs = prefsFor(tool.id);
        openMenu(e.currentTarget, {
          title: tool.name,
          items: [
            tool.cli ? { label: "Copy CLI command", icon: "i-copy", onClick: () => copyText(tool.cli, "command") } : null,
            { label: "Copy link", icon: "i-share", onClick: () => copyText(`${location.origin}${location.pathname}${toolHash(tool.id)}`, "link") },
            { label: favorites.has(tool.id) ? "Remove from favorites" : "Add to favorites", icon: "i-star", hint: TOUCH ? null : "F", onClick: () => toggleFav(tool.id) },
            { label: "Reset remembered options", icon: "i-reset", disabled: !prefs.any(), onClick: () => { prefs.clear(); openTool(tool.id); toast("Options reset to their defaults"); } },
            { sep: true },
            { label: `All ${cat.name} tools`, icon: "i-grid", onClick: () => go(hashForView(`cat:${cat.id}`)) },
            TOUCH ? null : { label: "Keyboard shortcuts", icon: "i-keys", hint: "?", onClick: () => showShortcuts() },
          ].filter(Boolean),
        });
      },
    }, svgUse("i-more"));
    return el("header", { class: "sx-th" },
      el("div", { class: "sx-th__bar" },
        el("button", { type: "button", class: "sx-th__back", "aria-label": `Back to ${cat.name}`, onClick: () => { playSound("click"); back(hashForView(`cat:${cat.id}`)); } }, svgUse("i-back"), el("span", { text: cat.name })),
        el("nav", { class: "sx-crumbs", "aria-label": "Breadcrumb" },
          el("a", { href: "#/", dataset: { view: "home" }, text: "Home" }),
          svgUse("i-chevron-r"),
          el("a", { href: hashForView(`cat:${cat.id}`), dataset: { view: `cat:${cat.id}` }, text: cat.name }),
          svgUse("i-chevron-r"),
          el("span", { "aria-current": "page", text: tool.name })),
        el("div", { class: "sx-th__acts" }, starButton(tool, "sx-hbtn sx-hbtn--icon"), shareBtn, moreBtn)),
      el("div", { class: "sx-th__head" },
        toolIcon(tool, "xl"),
        el("div", { class: "sx-th__txt" },
          el("h1", {}, tool.name, badgeOf(tool)),
          el("p", { text: tool.desc }))),
    );
  }

  function section(title, nodes, cls, collapsible) {
    if (collapsible) {
      const d = el("details", { class: `sx-panel sx-sec ${cls}`, open: true },
        el("summary", { class: "sx-sec__h" }, el("span", { text: title || "Options" }), svgUse("i-chevron")),
        el("div", { class: "sx-sec__b" }, ...nodes));
      d.addEventListener("toggle", () => {
        // On the desktop rail options are always open.
        if (!d.open && d.closest(".sx-wb.is-rail")) d.open = true;
      });
      return d;
    }
    return el("section", { class: `sx-panel sx-sec ${cls}` },
      title ? el("h2", { class: "sx-sec__h", text: title }) : null,
      el("div", { class: "sx-sec__b" }, ...nodes));
  }

  /* Layout archetypes (DESIGN.md §3). Every non-editor tool is exactly one of:
   *   process   file(s) in → options → primary action → result files
   *   inspect   file in → a report or derived value appears by itself (no primary action)
   *   live      text in → result updates as you type (no primary action)
   *   generate  nothing to load: values and options → a live preview or result (action optional)
   * A catalog entry may set `arch` explicitly; otherwise it follows from its engine and mode. */
  const ARCHES = ["process", "inspect", "live", "generate"];
  const ARCH_BY_ENGINE = {
    wasm: "process", ml: "process", convert: "process", zip: "process", pdf: "process", image: "process",
    inspect: "inspect", hex: "inspect",
    text: "live", data: "live", dev: "live",
    design: "generate", calc: "generate", qr: "generate", crypto: "generate",
  };
  const ARCH_BY_KIND = {
    "image:base64": "inspect", "image:palette": "inspect", "pdf:text": "inspect", "crypto:compare": "inspect",
    "crypto:encrypt": "process", "crypto:decrypt": "process",
    "crypto:hash": "live", "crypto:redact": "live", "calc:bytes": "live", "calc:timestamp": "live", "design:svg": "live",
    "dev:chmod": "generate", "text:lorem": "generate",
  };
  function archetypeOf(tool) {
    if (!tool) return null;
    if (tool.layout === "editor") return "editor";
    if (ARCHES.includes(tool.arch)) return tool.arch;
    const kind = String(tool.kind || "");
    return ARCH_BY_KIND[kind] || ARCH_BY_ENGINE[kind.split(":")[0]] || "process";
  }

  function renderTool(tool, files, params) {
    if (!tool || !toolSec) return;
    recordRecent(tool.id);
    const cat = catOf(tool);
    const isEditor = tool.layout === "editor";
    const urls = new Set();
    const track = (u) => urls.add(u);
    toolSec.textContent = "";
    sxRoot.classList.add("is-tool");
    sxRoot.classList.toggle("is-editor", isEditor);
    document.title = `${tool.name} · Oxibench`;

    let wb = null;
    let mount;
    if (isEditor) {
      mount = el("div", { class: "sx-editor-mount" });
      toolSec.append(mount);
    } else {
      wb = {
        input: el("div", { class: "sx-wb__in" }),
        legacy: el("div", { class: "sx-ws__body" }),
        output: el("div", { class: "sx-wb__out" }),
        options: el("div", { class: "sx-wb__opts" }),
        action: el("div", { class: "sx-wb__act" }),
        bar: el("div", { class: "sx-actionbar", hidden: true }),
      };
      wb.status = el("div", { class: "sx-status", hidden: true, role: "status" });
      wb.results = el("div", { class: "sx-wb__res" });
      wb.output.append(wb.status, wb.results);
      const about = aboutCard(tool, cat);
      wb.detailsEl = $(".sx-details", about);
      wb.details = $(".sx-details__b", about);
      const arch = archetypeOf(tool);
      wb.arch = arch;
      wb.root = el("div", { class: `sx-wb sx-wb--${arch}${arch === "live" || arch === "generate" ? " is-live" : ""}`, dataset: { arch } },
        el("div", { class: "sx-wb__main" }, wb.input, wb.legacy, wb.output),
        el("aside", { class: "sx-wb__rail", "aria-label": "Options and details" }, wb.options, wb.action, about));
      toolSec.append(el("div", { class: `sx-tool ${cat.cls}` }, toolHeader(tool, cat), wb.root, wb.bar));
      mount = wb.legacy;
      setupNextStep(wb);
      // Rail or stacked: decided by the width the workbench gets, not the window.
      if ("ResizeObserver" in window) {
        const rail = $(".sx-wb__rail", wb.root);
        const ro = new ResizeObserver(() => {
          wb.root.classList.toggle("is-rail", wb.root.clientWidth >= 860);
          // Sticky only while the rail fits the window; a taller rail scrolls with the page.
          const navH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-h")) || 60;
          wb.root.classList.toggle("is-tallrail", Boolean(rail) && rail.scrollHeight > window.innerHeight - navH - 32);
        });
        ro.observe(wb.root);
        if (rail) ro.observe(rail);
        activeCleanups.push(() => ro.disconnect());
      } else wb.root.classList.add("is-rail");
      // While the fixed bottom bar shows, <html> gets .sx-barpad so the footer and toasts clear it.
      // (A CSS :has(… ~ .sx-actionbar) rule did this before, but Chrome did not always re-evaluate
      // it after in-app navigation, and the bar then covered the end of the page.)
      const html = document.documentElement;
      const syncPad = () => html.classList.toggle("sx-barpad", wb.root.isConnected && !wb.root.classList.contains("is-rail") && !wb.bar.hidden);
      const padObs = new MutationObserver(syncPad);
      padObs.observe(wb.bar, { attributes: true, attributeFilter: ["hidden"] });
      padObs.observe(wb.root, { attributes: true, attributeFilter: ["class"] });
      syncPad();
      activeCleanups.push(() => { padObs.disconnect(); html.classList.remove("sx-barpad"); });
    }

    const ctx = makeCtx(tool, files, params, wb, mount, track);
    current.tool = tool;
    current.ctx = ctx;
    current.isEditor = isEditor;
    current.wb = wb;
    current.revoke = () => {
      // A <video>/<audio> keeps issuing range requests after it leaves the page; stop it before its URL goes.
      for (const m of document.querySelectorAll("video[src^='blob:'], audio[src^='blob:']")) {
        if (!urls.has(m.src)) continue;
        try { m.pause(); m.removeAttribute("src"); m.load(); } catch { /* already gone */ }
      }
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };

    const [engineKey] = String(tool.kind || "").split(":");
    const failed = (err) => mount.replaceChildren(el("div", { class: "sx-msg sx-msg--err", role: "alert", text: `This tool could not start: ${err && err.message ? err.message : err}` }));
    const start = () => {
      try { window.OXI_ENGINES[engineKey](mount, ctx); } catch (err) { failed(err); }
      ready();
    };
    const code = window.OXI_TOOL_CODE && window.OXI_TOOL_CODE(engineKey);
    if (!code) { start(); return; }
    mount.append(el("div", { class: "sx-menu__loading", role: "status" }, el("span", { class: "sx-spin" }), "Loading…"));
    current.codeLoads = code;
    code.then(() => { if (current && current.ctx === ctx) { current.codeLoads = null; mount.replaceChildren(); start(); } }, failed);

    function ready() {
      if (wb) { enhanceLegacy(tool, wb, ctx); markNoteSections(wb); }
      // Several files from the home flow or "Use in…": hand all of them to the tool's file input.
      // Editors read ctx.files themselves.
      if (files && files.length > 1 && !current.isEditor) {
        const h = current.dropHandler && current.dropHandler(files);
        if (h) h(files);
      }
    }
  }

  /* After a result, the bottom bar (phones and narrow windows) turns into the next step: Download or
   * Download all, plus "Run again" when the tool has a primary action. Any edit (an option, a new file)
   * or clearing the results brings the tool's own action back. The desktop rail keeps its action. */
  function setupNextStep(wb) {
    wb.next = el("div", { class: "sx-actionbar__next" });
    wb.bar.append(wb.next);
    wb.nextOn = false;
    wb.syncBar = () => { wb.bar.hidden = !(current && current.primaryCtl); };
    const hasPrimary = () => Boolean(current && (current.primaryCtl || (current.legacyPrimary && current.legacyPrimary.isConnected)));
    wb.setNext = (box) => {
      const nx = box && box.oxiNext;
      if (!nx) return;
      wb.next.textContent = "";
      wb.next.append(...[
        el("button", { type: "button", class: "btn btn--primary sx-nextbtn sx-nextbtn--dl", onClick: (e) => nx.run(e.currentTarget) },
          svgUse("i-download"), el("span", { text: nx.label })),
        hasPrimary() ? el("button", {
          type: "button", class: "btn btn--ghost sx-nextbtn sx-nextbtn--again",
          onClick: () => { wb.clearNext(); runPrimary(); },
        }, svgUse("i-reset"), el("span", { text: "Run again" })) : null,
      ].filter(Boolean));
      wb.nextOn = true;
      wb.bar.classList.add("is-next");
      wb.bar.hidden = false;
    };
    wb.clearNext = () => {
      if (!wb.nextOn) return;
      wb.nextOn = false;
      wb.bar.classList.remove("is-next");
      wb.next.textContent = "";
      wb.syncBar();
    };
    const onEdit = (e) => { if (e.isTrusted && e.target instanceof Element && !e.target.closest(".sx-wb__res")) wb.clearNext(); };
    wb.root.addEventListener("input", onEdit);
    wb.root.addEventListener("change", onEdit);
    const mo = new MutationObserver(() => { if (wb.nextOn && !wb.results.querySelector(".sx-res")) wb.clearNext(); });
    mo.observe(wb.results, { childList: true });
    activeCleanups.push(() => mo.disconnect());
  }

  /* Engine status lines ("Checking the in-browser engine…") are detail, not part of the task: they live
   * in Details. A note that says something the user must act on (a first download of 3 MB, a model to
   * add) stays where the tool put it. Its section hides when nothing else is in it. */
  const ENGINE_NOTE = /^Checking the in-browser engine/;
  function routeEngineNote(node, sec) {
    const wb = current && current.wb;
    if (!wb || !node.parentNode) return;
    const ph = document.createComment("note");
    node.parentNode.insertBefore(ph, node);
    const body = $(".sx-sec__b", sec) || sec;
    const place = () => {
      const t = node.textContent.trim();
      const tech = !t || ENGINE_NOTE.test(t);
      if (tech && node.parentNode !== wb.details) wb.details.append(node);
      else if (!tech && node.parentNode === wb.details) ph.after(node);
      sec.hidden = body.children.length === 0;
      wb.detailsEl.hidden = ![...wb.details.children].some((c) => c.textContent.trim());
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(node, { childList: true, characterData: true, subtree: true });
    activeCleanups.push(() => mo.disconnect());
  }

  /** Bring a fresh result into view below the sticky header and above the bottom bar (CSS scroll margins). */
  function revealResult(box) {
    requestAnimationFrame(() => {
      if (!box.isConnected) return;
      const nav = $(".nav");
      const top = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
      const bar = current && current.wb && current.wb.bar;
      const barTop = bar && !bar.hidden && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect().top : window.innerHeight;
      const first = $(".sx-res__item", box) || box;
      const r = box.getBoundingClientRect();
      if (r.top >= top && first.getBoundingClientRect().bottom <= barTop) return; // already on screen
      box.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    });
  }

  /* An options section with no control in it (only a sentence such as "First run downloads 2 MB")
   * is a note, not options: it loses its heading and its box (.sx-sec--note), so the rail never shows
   * an "Engine" or "Report" panel with nothing to set. Re-checked when the section's content changes.
   * (Live and generate tools put the output before the options when stacked: .is-live, set from the
   * archetype in renderTool.) */
  function markNoteSections(wb) {
    const CTRL = "input, select, textarea, button, [role=button], [role=radio], [role=tab], canvas, img";
    let raf = 0;
    const check = () => {
      raf = 0;
      for (const s of $$(".sx-wb__opts > .sx-sec", wb.root)) {
        const body = $(".sx-sec__b", s);
        const note = Boolean(body) && !body.querySelector(CTRL);
        if (s.classList.contains("sx-sec--note") === note) continue;
        s.classList.toggle("sx-sec--note", note);
        if (note && s.tagName === "DETAILS") s.open = true;
      }
    };
    check();
    const mo = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(check); });
    mo.observe(wb.options, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    activeCleanups.push(() => { mo.disconnect(); cancelAnimationFrame(raf); });
  }

  /* Give legacy (ctx.panel) tools the shared frame: a mirrored primary action on narrow
   * screens, ⌘↵, and remembered options. */
  function enhanceLegacy(tool, wb, ctx) {
    const prefs = prefsFor(tool.id);
    // Remembered options: named selects, ranges, checkboxes and numbers.
    const saveable = (n) => n && n.name && (n.tagName === "SELECT" || (n.tagName === "INPUT" && ["range", "checkbox", "number", "radio"].includes(n.type)));
    for (const n of $$("select[name], input[name]", wb.legacy)) {
      if (!saveable(n)) continue;
      const v = prefs.get(`f:${n.name}`, undefined);
      if (v === undefined) continue;
      if (n.type === "checkbox") { if (n.checked === Boolean(v)) continue; n.checked = Boolean(v); }
      else if (n.type === "radio") { if (n.value !== v) continue; n.checked = true; }
      else {
        if (n.value === String(v)) continue;
        if (n.tagName === "SELECT" && !$$("option", n).some((o) => o.value === String(v))) continue;
        n.value = String(v);
      }
      n.dispatchEvent(new Event("input", { bubbles: true }));
      n.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const onChange = (e) => {
      if (!e.isTrusted || !saveable(e.target)) return;
      const n = e.target;
      prefs.set(`f:${n.name}`, n.type === "checkbox" ? n.checked : n.value);
    };
    wb.legacy.addEventListener("change", onChange);

    // Primary action mirror.
    let mirrored = null;
    let attrObs = null;
    let io = null;
    let visible = true;
    const barBtn = el("button", { type: "button", class: "btn btn--primary sx-act sx-act--bar", onClick: () => { if (mirrored) mirrored.click(); } },
      el("span", { class: "sx-act__t" }));
    const sync = () => {
      if (current.primaryCtl) return; // ctx.action owns the bar
      if (mirrored) {
        $(".sx-act__t", barBtn).textContent = mirrored.textContent.trim();
        barBtn.disabled = mirrored.disabled;
      }
      if (wb.nextOn) { wb.bar.hidden = false; return; }
      if (!mirrored) { wb.bar.hidden = true; return; }
      wb.bar.hidden = visible || mirrored.hidden || !mirrored.isConnected;
    };
    wb.syncBar = () => { if (current.primaryCtl) wb.bar.hidden = false; else sync(); };
    // A run of the legacy primary action: its result may be revealed, and the bar shows the action again.
    const onRun = (e) => {
      if (mirrored && e.target instanceof Element && e.target.closest("button") === mirrored) { current.runAt = Date.now(); wb.clearNext(); }
    };
    wb.root.addEventListener("click", onRun, true);
    const find = () => {
      if (current.primaryCtl) return;
      const cand = $$("button.btn--primary", wb.legacy).find((b) => RUN_RE.test(b.textContent.trim()) && !/^(Download|Copy|Save)\b/i.test(b.textContent.trim()) && !b.closest("[hidden]"));
      if (cand === mirrored) { sync(); return; }
      if (attrObs) attrObs.disconnect();
      if (io) io.disconnect();
      mirrored = cand || null;
      current.legacyPrimary = mirrored;
      if (mirrored) {
        attrObs = new MutationObserver(sync);
        attrObs.observe(mirrored, { attributes: true, childList: true, characterData: true, subtree: true });
        if ("IntersectionObserver" in window) {
          io = new IntersectionObserver((ents) => { for (const en of ents) visible = en.isIntersecting; sync(); }, { rootMargin: "0px 0px -72px 0px" });
          io.observe(mirrored);
        }
        if (!barBtn.isConnected) wb.bar.prepend(barBtn);
      }
      sync();
    };
    let raf = 0;
    const mo = new MutationObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(find); });
    mo.observe(wb.legacy, { childList: true, subtree: true });
    find();
    activeCleanups.push(() => { mo.disconnect(); if (attrObs) attrObs.disconnect(); if (io) io.disconnect(); cancelAnimationFrame(raf); wb.legacy.removeEventListener("change", onChange); wb.root.removeEventListener("click", onRun, true); });
  }

  function makeCtx(tool, files, params, wb, mount, track) {
    const file = files && files.length ? files[0] : null;
    let acceptHandler = null;
    let early = []; // dropped or pasted while an editor's scripts were still loading; handed over when it registers
    let legacyDrop = null;
    let statusTimer = null;
    const prefs = prefsFor(tool.id);
    const host = (slot) => (wb ? wb[slot] : mount);

    current.dropHandler = (incoming) => {
      if (acceptHandler) return acceptHandler;
      if (current.isEditor) return (fs) => { early.push(...fs); };
      if (!legacyDrop) return null;
      if (incoming && legacyDrop.accept && !incoming.some((f) => F.acceptMatches(legacyDrop.accept, f))) return null;
      return (fs) => {
        const ok = legacyDrop.accept ? fs.filter((f) => F.acceptMatches(legacyDrop.accept, f)) : fs;
        legacyDrop.onFiles(legacyDrop.multiple ? ok : ok.slice(0, 1));
      };
    };
    current.dropWaits = () => Boolean(current.isEditor && !acceptHandler);
    current.dropAccept = () => (acceptHandler ? null : legacyDrop && legacyDrop.accept);

    const ctx = {
      tool,
      file,
      files: files || [],
      params: params || {},
      el,
      fmtBytes,
      toast,
      sound: playSound,
      copy: copyText,
      download: downloadFile,
      onCleanup(fn) { if (typeof fn === "function") activeCleanups.push(fn); },
      gotoAdvanced(hash) { setMode("advanced", { hash }); },
      /* Leave this tool: back to where the user came from (home for editors, else the category). */
      close() { back(tool.layout === "editor" ? "#/" : hashForView(`cat:${catOf(tool).id}`)); },
      back() { ctx.close(); },
      openTool(id, f, p) { openTool(id, f ? (Array.isArray(f) ? f : [f]) : null, p); },

      /* Legacy: a section the engine appends to its mount (the main column). */
      panel(title, ...children) {
        return el("section", { class: "sx-panel" }, title ? el("span", { class: "label", text: title }) : null, ...children);
      },

      input(title, ...nodes) {
        const s = section(title, nodes, "sx-sec--in");
        host("input").append(s);
        return s;
      },
      options(title, ...nodes) {
        const s = section(title, nodes, "sx-sec--opts", true);
        host("options").append(s);
        if (wb) for (const n of nodes) if (n instanceof Element && n.classList.contains("xw-note")) routeEngineNote(n, s);
        return s;
      },

      /* Technical detail for people who want it (engine module, versions, limits): the closed
       * "Details" disclosure under About, never the main flow. */
      details(...nodes) {
        if (!wb) { mount.append(...nodes.filter(Boolean)); return; }
        wb.details.append(...nodes.filter(Boolean));
        wb.detailsEl.hidden = false;
      },
      output(title, ...nodes) {
        const s = section(title, nodes, "sx-sec--out");
        const body = $(".sx-sec__b", s);
        // Hidden while it has nothing to show (no nodes, or only empty containers such as a results
        // host the tool fills later), so the page never shows an empty "Results" box.
        const empty = () => !body.textContent.trim() && !body.querySelector("img, canvas, svg, video, audio, iframe, input, textarea, select, button");
        if (!nodes.length || empty()) {
          s.hidden = true;
          const mo = new MutationObserver(() => { s.hidden = empty(); });
          mo.observe(body, { childList: true, subtree: true, characterData: true });
          activeCleanups.push(() => mo.disconnect());
        }
        if (wb) wb.output.insertBefore(s, wb.results); else mount.append(s);
        return s;
      },

      action(spec) {
        const o = spec || {};
        let label = o.label || "Run";
        let busy = false;
        let disabled = false;
        let busyText = null;
        const mk = (extra) => el("button", { type: "button", class: `btn btn--primary sx-act ${extra}`, onClick: () => trigger() },
          el("span", { class: "sx-act__spin", "aria-hidden": "true" }),
          el("span", { class: "sx-act__t", text: label }),
          o.kbd === false ? null : kbdHint(),
          el("span", { class: "sx-act__bar", "aria-hidden": "true" }, el("i")));
        const btns = [mk("sx-act--rail")];
        if (wb) {
          btns.push(mk("sx-act--bar"));
          wb.action.textContent = "";
          wb.action.append(btns[0]);
          wb.bar.textContent = "";
          wb.bar.append(btns[1], wb.next);
          wb.bar.hidden = false;
          wb.root.classList.add("has-action");
        } else mount.append(btns[0]);
        const sync = () => {
          for (const b of btns) {
            b.disabled = busy || disabled;
            b.classList.toggle("is-busy", busy);
            b.setAttribute("aria-busy", String(busy));
            $(".sx-act__t", b).textContent = busy && busyText ? busyText : label;
          }
        };
        async function trigger() {
          if (busy || disabled) return;
          playSound("click");
          current.runAt = Date.now();
          if (wb) wb.clearNext();
          let r;
          try {
            r = o.run && o.run();
            if (r && typeof r.then === "function") {
              ctl.setBusy(true);
              await r;
            }
          } catch (err) {
            ctx.status("err", err && err.message ? err.message : String(err), { code: err && err.code });
          } finally {
            if (r && typeof r.then === "function") ctl.setBusy(false);
          }
        }
        const ctl = {
          setBusy(b, text) { busy = Boolean(b); busyText = b ? text || "Working…" : null; if (!b) ctl.setProgress(null); sync(); },
          setDisabled(b) { disabled = Boolean(b); sync(); },
          setLabel(t) { label = String(t); sync(); },
          setProgress(p) {
            for (const b of btns) {
              const bar = $(".sx-act__bar", b);
              b.classList.toggle("has-progress", typeof p === "number");
              if (typeof p === "number") bar.firstChild.style.width = `${Math.max(0, Math.min(1, p)) * 100}%`;
            }
          },
          run: () => trigger(),
          el: btns[0],
        };
        current.primaryCtl = ctl;
        if (wb) wb.bar.hidden = false;
        if (wb && wb.nextOn) wb.bar.classList.add("is-next");
        return ctl;
      },

      results(list, opts) {
        const target = wb ? wb.results : mount;
        if (!list || !list.length) { target.textContent = ""; return null; }
        // One success state: a "Done in …" line already shown moves into the result's header.
        const o = Object.assign({}, opts || {});
        if (wb && !o.done && !wb.status.hidden && wb.status.classList.contains("sx-status--ok")) o.done = wb.status.textContent.trim();
        ctx.status(null);
        const box = renderResults(target, list, o, tool, track);
        if (wb) {
          wb.setNext(box);
          // Reveal the result after a run the user started (not on every live update while typing).
          if (current.runAt && Date.now() - current.runAt < 15 * 60e3) { current.runAt = 0; revealResult(box); }
        }
        return box;
      },

      status(kind, text, opts) {
        const s = wb ? wb.status : null;
        if (!s) { if (kind && text) toast(text, kind === "err" ? "err" : kind === "warn" ? "warn" : "info"); return; }
        clearTimeout(statusTimer);
        // A hidden banner keeps no kind: scripts and styles that read sx-status--busy must not see a stale one.
        if (!kind) { s.hidden = true; s.textContent = ""; s.className = "sx-status"; return; }
        const o = opts || {};
        // A success line after the result: shown in the result's header, not as a second banner.
        const doneEl = kind === "ok" && !o.code ? $$(".sx-res__done", wb.results).pop() : null;
        if (doneEl) { doneEl.textContent = text; doneEl.hidden = false; s.hidden = true; s.textContent = ""; s.className = "sx-status"; return; }
        s.className = `sx-status sx-status--${kind}`;
        s.setAttribute("role", kind === "err" ? "alert" : "status");
        s.textContent = "";
        s.append(
          kind === "busy" ? el("span", { class: "sx-spin" }) : el("span", { class: "sx-status__ico" }, svgUse(kind === "ok" ? "i-check" : kind === "info" ? "i-info" : "i-alert")),
          el("span", { class: "sx-status__t" }, el("span", { text }), o.code ? el("code", { class: "sx-status__code", text: o.code }) : null),
          ...(typeof o.progress === "number" ? [el("span", { class: "sx-progress" }, el("i", { style: { width: `${Math.max(0, Math.min(1, o.progress)) * 100}%` } }))] : []),
        );
        if (kind === "err" && window.OXI_CONNECT) s.append(window.OXI_CONNECT.reportButton(o.code, text));
        s.hidden = false;
        if (kind === "err") { playSound("error"); tell("oxi-problem", { code: o.code, text }); }
        // A run that ended without a result says so where the user can see it: on a phone the banner is far below the button.
        if ((kind === "err" || kind === "warn") && current && current.runAt && Date.now() - current.runAt < 15 * 60e3) { current.runAt = 0; revealResult(s); }
        if (kind === "ok" && o.autoHide !== false) statusTimer = setTimeout(() => { s.hidden = true; }, o.autoHide || 6000);
      },

      guard(g) { leaveGuard = g; },

      acceptFiles(handler) {
        if (typeof handler !== "function") return;
        acceptHandler = handler;
        if (!early.length) return;
        const fs = early;
        early = [];
        const at = current;
        setTimeout(() => { if (current === at) handler(fs); }, 0); // after the editor has finished setting itself up
      },

      prefs(key, def) {
        return {
          get: () => prefs.get(`p:${key}`, def),
          set: (v) => prefs.set(`p:${key}`, v),
        };
      },

      /* Legacy file box; also registers the tool's drop/paste target. */
      fileDrop({ accept, multiple, label, hint, onFiles, sample }) {
        const firstDrop = !legacyDrop;
        if (!legacyDrop) legacyDrop = { accept: accept || "", multiple: Boolean(multiple), onFiles };
        current.hasFileDrop = true;
        if (firstDrop) legacyDrop.onFiles = (fs) => take(fs);
        const input = el("input", { type: "file", accept: accept || null, multiple: Boolean(multiple), hidden: true });
        // Every tool shows what it holds. Tools that list their files themselves keep their list; for
        // the others the shell lists them under the box, with Remove (which starts the tool afresh).
        // A single file from home arrives as ctx.file; several go through take() after the tool starts.
        let held = firstDrop && files && files.length === 1 ? files.slice() : [];
        const autoUl = el("ul", { class: "sx-files sx-files--auto", hidden: true, "aria-label": "Files in this tool" });
        let autoRaf = 0;
        let autoObs = null;
        const removeAll = () => {
          const was = held.slice();
          playSound("click");
          go(toolHash(tool.id), { replace: true, force: true, keepScroll: true });
          toast(was.length === 1 ? `Removed ${was[0].name}` : `Removed ${was.length} files`, { kind: "info", action: { label: "Undo", run: () => openTool(tool.id, was) } });
        };
        const drawAuto = () => {
          autoRaf = 0;
          if (!box.isConnected) return;
          if (!autoUl.isConnected) box.after(autoUl);
          const scope = box.closest(".sx-wb__in, .sx-ws__body") || box.parentElement;
          autoUl.hidden = true;
          autoUl.textContent = "";
          // A tool with its own file list beside the box (even an empty one) keeps it: it knows what it holds.
          if (box.parentElement && box.parentElement.querySelector(":scope > ul:not(.sx-files--auto)")) return;
          const shownText = held.length ? scope.innerText : "";
          const listed = held.length > 0 && held.every((f) => shownText.includes(f.name));
          if (!held.length || listed) return;
          held.slice(0, 20).forEach((f, i) => autoUl.append(el("li", {},
            el("span", { text: f.name, title: f.name }),
            el("span", { class: "sx-files__size", text: fmtBytes(f.size) }),
            held.length === 1 || i === Math.min(held.length, 20) - 1
              ? el("button", { type: "button", class: "btn btn--ghost btn--sm", "aria-label": held.length === 1 ? `Remove ${f.name}` : "Remove all files", onClick: (e) => { e.stopPropagation(); removeAll(); } }, held.length === 1 ? "Remove" : "Remove all")
              : null)));
          if (held.length > 20) autoUl.append(el("li", {}, el("span", { text: `+ ${held.length - 20} more` })));
          autoUl.hidden = false;
        };
        const scheduleAuto = () => {
          if (!autoRaf) autoRaf = requestAnimationFrame(drawAuto);
          if (!autoObs && box.isConnected) {
            const scope = box.closest(".sx-wb__in, .sx-ws__body") || box.parentElement;
            autoObs = new MutationObserver((recs) => { if (recs.some((r) => !autoUl.contains(r.target))) scheduleAuto(); });
            autoObs.observe(scope, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
            activeCleanups.push(() => { autoObs.disconnect(); cancelAnimationFrame(autoRaf); });
          }
        };
        if (held.length) setTimeout(scheduleAuto, 300);
        // Once a file is in, the box shrinks to one line. Tools with a file list beside the box
        // (a sibling <ul>) shrink it from CSS while the list has rows, so Remove brings it back.
        const take = (fs) => {
          if (!fs.length) return;
          playSound("drop");
          current.runAt = Date.now();
          if (!box.parentElement || !box.parentElement.querySelector(":scope > ul:not(.sx-files--auto)")) box.classList.add("is-loaded");
          held = multiple ? held.concat(fs) : fs.slice(0, 1);
          onFiles(fs);
          scheduleAuto();
          setTimeout(scheduleAuto, 400);
        };
        const kinds = acceptLabel(accept);
        const ins = F.inputsOf(tool);
        const sampleBtn = el("button", {
          type: "button", class: "sx-file__sample",
          onClick: async (e) => {
            e.stopPropagation();
            if (typeof sample === "function") {
              // The tool's own sample (e.g. a multi-page PDF for split): File, [File] or a promise of either.
              try { const got = await sample(); const fs = (Array.isArray(got) ? got : [got]).filter(Boolean); if (fs.length) { take(fs); return; } }
              catch { /* fall back to the generic sample */ }
            }
            const groups = accept ? [...new Set(accept.split(",").flatMap((a) => {
              const s = a.trim().toLowerCase();
              if (s === "image/*" || s.startsWith("image/")) return s === "image/svg+xml" ? ["svg"] : ["image"];
              if (s.startsWith("audio/")) return ["audio"];
              return s.startsWith(".") ? [...F.groupsOfName(`x${s}`)].filter((g) => g !== "any") : [];
            }))] : ins;
            const f = await makeSampleFor(groups.length ? groups : ins);
            if (f && (!accept || F.acceptMatches(accept, f))) take([f]);
            else toast("No sample for this kind of file. Drop one of your own.", "info");
          },
        }, "Try a sample");
        const box = el("div", {
          class: "sx-file",
          role: "button",
          tabindex: "0",
          "aria-label": label || "Choose a file",
          onClick: () => input.click(),
          // Only the box itself: Enter on "Try a sample" inside it must press that button, not open the picker.
          onKeydown: (e) => { if (e.target === box && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); input.click(); } },
          onDragover: (e) => { e.preventDefault(); box.classList.add("is-over"); },
          onDragleave: () => box.classList.remove("is-over"),
          onDrop: (e) => {
            e.preventDefault();
            box.classList.remove("is-over");
            take(Array.from(e.dataTransfer?.files || []));
          },
        },
          el("span", { class: "sx-file__ico" }, svgUse("i-upload")),
          el("b", { class: "sx-file__full", text: TOUCH ? touchLabel(label || "Drop a file here or click to browse") : label || "Drop a file here or click to browse" }),
          // Shown instead of the full box once a file is in (CSS :has on the file list below).
          el("b", { class: "sx-file__again", text: multiple ? (TOUCH ? "Tap to add more files" : "Add more files") : (TOUCH ? "Tap to choose another file" : "Choose another file") }),
          hint ? el("small", { text: hint }) : null,
          el("span", { class: "sx-file__foot" },
            kinds.length ? el("span", { class: "sx-file__kinds" }, ...kinds.map((k) => el("span", { class: "fmt", text: k }))) : null,
            el("span", { class: "sx-file__or", text: `or paste with ${MOD}+V` }),
            ins.length || accept ? sampleBtn : null),
          input,
        );
        input.addEventListener("change", () => {
          take(Array.from(input.files || []));
          input.value = "";
        });
        return box;
      },
    };
    return ctx;
  }

  /* ------------------------------------------------ home: the universal file flow */
  const dropEl = $("#sx-drop");
  // Nothing can be dropped on a phone: name what the buttons below do instead.
  const dropTitle = $("#sx-drop-h");
  if (TOUCH && dropTitle) dropTitle.textContent = "Open any file";
  const dropTitleText = dropTitle ? dropTitle.textContent : "";
  /* Once a file is in, the drop zone shrinks to one line ("Open another file") so the file card is the hero. */
  function setDropHasFile(on) {
    if (!dropEl) return;
    dropEl.classList.toggle("has-file", on);
    if (dropTitle) dropTitle.textContent = on ? "Open another file" : dropTitleText;
  }
  const pickBtn = $("#sx-pick");
  const pasteBtn = $("#sx-paste");
  const sampleBtn = $("#sx-sample");
  const fileInput = $("#sx-file");
  const resultEl = $("#sx-result");
  let homeThumbUrl = null;

  function clearFileCard() {
    if (!resultEl) return;
    resultEl.hidden = true;
    resultEl.textContent = "";
    if (homeThumbUrl) { URL.revokeObjectURL(homeThumbUrl); homeThumbUrl = null; }
    setDropHasFile(false);
  }

  /* A "Convert to" chip: the format tag, plus the label only when it says more than the tag
   * ("DOCX Word", "SVG vector"), never "PDF PDF" or "JPG JPEG". */
  const SAME_FMT = { jpg: "jpeg", tif: "tiff", htm: "html", yml: "yaml", md: "markdown", txt: "text" };
  function cchipBody(t) {
    const tag = (t.ext || t.format || "").toString().toUpperCase().replace(/^\./, "");
    const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    let extra = String(t.label || "");
    const paren = extra.match(/^(.*?)\s*\((.*)\)\s*$/);
    if (paren) extra = norm(paren[1]) === norm(tag) ? paren[2] : norm(paren[2]) === norm(tag) ? paren[1] : extra;
    const n = norm(extra), k = norm(tag);
    if (n === k || SAME_FMT[k] === n || SAME_FMT[n] === k) extra = "";
    return [
      el("b", { text: tag }),
      extra ? el("span", { text: extra }) : null,
      t.lossy ? el("i", { class: "sx-cchip__lossy", "aria-hidden": "true" }) : null,
      t.lossy ? el("span", { class: "sx-vh", text: " (loses some quality)" }) : null,
    ];
  }

  let dropSeq = 0;
  async function handleUniversalFiles(files) {
    files = (files || []).filter(Boolean);
    if (!files.length || !resultEl) return;
    if (!current || current.view !== "home") go("#/");
    const file = files[0];
    const mine = ++dropSeq; // a slow big file must not replace the card of one dropped after it
    playSound("drop");
    if (homeThumbUrl) { URL.revokeObjectURL(homeThumbUrl); homeThumbUrl = null; }
    resultEl.hidden = false;
    resultEl.textContent = "";
    resultEl.append(el("div", { class: "sx-result__skel", "aria-hidden": "true" },
      el("span", { class: "sx-skel sx-skel--thumb" }), el("span", { class: "sx-skel sx-skel--line" }), el("span", { class: "sx-skel sx-skel--line short" })),
    el("span", { class: "sx-vh", role: "status", text: `Reading ${file.name}…` }));
    // Where focus was when the file came in: from the drop zone's own buttons (or nowhere), it moves to the card.
    const fromDrop = !document.activeElement || document.activeElement === document.body || (dropEl && dropEl.contains(document.activeElement));
    setDropHasFile(true);
    requestAnimationFrame(() => resultEl.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" }));

    let info;
    try {
      info = typeof window.OXI_INSPECT_FILE === "function"
        ? await window.OXI_INSPECT_FILE(file, { quick: true })
        : { format: (F.extOf(file.name) || "file").toUpperCase(), badgeClass: "fmt", mime: file.type || "application/octet-stream", size: file.size, sha256: "", details: [], suggestedIds: F.toolsForFile(file).slice(0, 8).map((t) => t.id) };
    } catch (err) {
      if (mine !== dropSeq) return;
      resultEl.textContent = "";
      resultEl.append(el("div", { class: "sx-msg sx-msg--err", text: `Could not read this file: ${err && err.message ? err.message : err}` }));
      playSound("error");
      return;
    }
    if (mine !== dropSeq) return;

    resultEl.textContent = "";
    const facts = [["Size", fmtBytes(info.size ?? file.size)], ["Type", info.mime || "application/octet-stream"], ...(info.details || [])];
    if (info.sha256) facts.push(["SHA-256", `${info.sha256.slice(0, 16)}…`]);

    let thumb;
    if (/^image\/(png|jpeg|webp|gif|bmp|avif|svg\+xml)$/.test(info.mime || file.type)) {
      homeThumbUrl = URL.createObjectURL(file);
      thumb = el("span", { class: "sx-result__thumb" }, el("img", { src: homeThumbUrl, alt: "", onError: () => {
        if (mine !== dropSeq || !thumb.isConnected) return;
        thumb.replaceWith(el("span", { class: "sx-result__thumb sx-result__thumb--fmt" }, svgUse("i-alert"), el("b", { text: info.format || "FILE" })));
        convertBox.replaceWith(el("div", { class: "sx-msg sx-msg--warn", text: "This image did not open. It may be damaged or incomplete." }));
      } }));
    } else {
      thumb = el("span", { class: `sx-result__thumb sx-result__thumb--fmt ${String(info.badgeClass || "").replace(/^fmt\s*/, "")}` }, svgUse("i-file"), el("b", { text: info.format || "FILE" }));
    }

    const actions = el("div", { class: "sx-actions" });
    for (const id of (info.suggestedIds || [])) {
      const t = byId.get(id);
      if (!t) continue;
      const cat = catOf(t);
      actions.append(el("button", { type: "button", class: `sx-action ${cat.cls}`, onClick: () => openTool(t.id, files) }, toolIcon(t, "sm"), t.name));
    }

    // Several files: offer the tools that take many at once.
    const multi = [];
    if (files.length > 1) {
      const all = (g) => files.every((f) => F.groupsOfName(f.name, f.type).has(g));
      if (all("pdf") && byId.has("pdf-merge")) multi.push("pdf-merge");
      if (all("image") && byId.has("images-to-pdf")) multi.push("images-to-pdf");
      if (byId.has("zip-create")) multi.push("zip-create");
    }

    const editors = editorsFor(file);
    const convertBox = el("div", { class: "sx-convert", hidden: true });
    const conv = window.OXI_CONVERT;
    if (conv && typeof conv.targets === "function") {
      convertBox.hidden = false;
      convertBox.append(el("p", { class: "label sx-result__label", text: "Convert to" }),
        el("div", { class: "sx-convert__chips" }, ...[0, 1, 2, 3].map(() => el("span", { class: "sx-skel sx-skel--chip" }))));
      Promise.resolve().then(() => conv.targets(file)).then((targets) => {
        const chips = $(".sx-convert__chips", convertBox);
        chips.textContent = "";
        if (!targets || !targets.length) { convertBox.hidden = true; return; }
        const shown = targets.slice(0, 14);
        for (const t of shown) {
          const body = cchipBody(t);
          chips.append(el("button", {
            type: "button", class: body[1] ? "sx-cchip" : "sx-cchip sx-cchip--solo", title: t.lossy ? `${t.label} (some quality or detail is lost)` : t.label,
            onClick: () => {
              playSound("click");
              if (typeof conv.open === "function") conv.open(file, t.format);
              else openTool("convert-any", [file], { format: t.format });
            },
          }, ...body));
        }
        if (shown.some((t) => t.lossy)) {
          convertBox.append(el("p", { class: "sx-convert__legend" }, el("i", { class: "sx-cchip__lossy", "aria-hidden": "true" }), "Loses some quality or detail"));
        }
        if (targets.length > shown.length) chips.append(el("button", { type: "button", class: "sx-cchip sx-cchip--more", onClick: () => openTool("convert-any", [file]), text: `+${targets.length - shown.length} more` }));
      }).catch(() => { convertBox.hidden = true; });
    }

    resultEl.append(...[
      el("div", { class: "sx-result__head" },
        thumb,
        el("div", { class: "sx-result__id" },
          el("span", { class: "sx-result__name", role: "heading", "aria-level": "2", tabindex: "-1", title: file.name, text: file.name }),
          el("span", { class: "sx-result__meta" },
            el("span", { class: info.badgeClass || "fmt", text: info.format || "FILE" }),
            el("span", { text: fmtBytes(file.size) }),
            files.length > 1 ? el("span", { text: `+ ${files.length - 1} more ${files.length === 2 ? "file" : "files"}` }) : null)),
        el("button", { type: "button", class: "icon-btn", "aria-label": "Clear", title: "Clear", onClick: () => {
          clearFileCard();
          playSound("click");
          toast(files.length === 1 ? `Cleared ${file.name}` : `Cleared ${files.length} files`, { kind: "info", action: { label: "Undo", run: () => handleUniversalFiles(files) } });
        } }, svgUse("i-close")),
      ),
      convertBox,
      multi.length ? el("div", {},
        el("p", { class: "label sx-result__label", text: `All ${files.length} files` }),
        el("div", { class: "sx-actions" }, ...multi.map((id) => {
          const t = byId.get(id);
          const cat = catOf(t);
          return el("button", { type: "button", class: `sx-action sx-action--multi ${cat.cls}`, onClick: () => openTool(id, files) }, toolIcon(t, "sm"), t.name);
        }))) : null,
      el("p", { class: "label sx-result__label", text: "Best tools for this file" }),
      actions,
      editors.length ? el("div", { class: "sx-result__eds" }, ...editors.map((t) => el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => openTool(t.id, [file]) }, svgUse("i-edit"), `Open in ${t.name}`))) : null,
      // What the file is (type, version, checksum): there for those who want it, after the actions.
      el("details", { class: "sx-details sx-result__more" },
        el("summary", {}, el("span", { text: "File details" }), svgUse("i-chevron")),
        el("dl", { class: "sx-facts" }, ...facts.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { text: v }))))),
    ].filter(Boolean));
    // One line for screen readers instead of reading every chip of the card.
    const nTools = actions.childElementCount + multi.length;
    announce(`${file.name}, ${info.format || "file"}, ${fmtBytes(file.size)}. ${nTools ? `${nTools} suggested ${nTools === 1 ? "tool" : "tools"}` : "No tool suggestions"}${editors.length ? `, or open it in the ${editors[0].name.toLowerCase()}` : ""}.`);
    if (fromDrop) { const nm = $(".sx-result__name", resultEl); if (nm) nm.focus({ preventScroll: true }); }
    playSound("success");
  }

  if (dropEl && fileInput) {
    dropEl.addEventListener("click", (e) => {
      if (e.target.closest("button, a")) return;
      fileInput.click();
    });
    dropEl.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target === dropEl) { e.preventDefault(); fileInput.click(); }
    });
    dropEl.addEventListener("dragover", (e) => { e.preventDefault(); dropEl.classList.add("is-over"); });
    dropEl.addEventListener("dragleave", () => dropEl.classList.remove("is-over"));
    dropEl.addEventListener("drop", (e) => {
      e.preventDefault();
      dropEl.classList.remove("is-over");
      hideDropOverlay();
      const fs = Array.from(e.dataTransfer?.files || []);
      if (fs.length) handleUniversalFiles(fs);
    });
    fileInput.addEventListener("change", () => {
      const fs = Array.from(fileInput.files || []);
      if (fs.length) handleUniversalFiles(fs);
      fileInput.value = "";
    });
  }
  if (pickBtn && fileInput) pickBtn.addEventListener("click", () => fileInput.click());
  if (sampleBtn) sampleBtn.addEventListener("click", async () => { handleUniversalFiles([await homeSample()]); });
  if (pasteBtn) {
    pasteBtn.addEventListener("click", async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imgType = item.types.find((t) => t.startsWith("image/"));
            if (imgType) {
              const blob = await item.getType(imgType);
              handleUniversalFiles([new File([blob], `pasted.${imgType.split("/")[1] || "png"}`, { type: imgType })]);
              return;
            }
          }
        }
        if (navigator.clipboard && navigator.clipboard.readText) {
          const txt = await navigator.clipboard.readText();
          if (txt) { handleUniversalFiles([textAsFile(txt)]); return; }
        }
        toast(pasteHelp(), "info");
      } catch {
        toast(pasteHelp(), "info");
      }
    });
  }

  /* Phones have no ⌘+V: say what works there. */
  function pasteHelp() {
    return TOUCH
      ? "Nothing to paste. Copy a photo or text first, or tap Choose a file."
      : `Press ${MOD}+V anywhere on the page to paste a file or text`;
  }

  function textAsFile(txt) {
    const t = txt.trim();
    const name = t.startsWith("{") || t.startsWith("[") ? "pasted.json" : /^<svg[\s>]/i.test(t) ? "pasted.svg" : /^<!doctype html|^<html/i.test(t) ? "pasted.html" : "pasted.txt";
    return new File([txt], name, { type: name.endsWith(".json") ? "application/json" : name.endsWith(".svg") ? "image/svg+xml" : name.endsWith(".html") ? "text/html" : "text/plain" });
  }

  /* ------------------------------------------------ drop and paste anywhere */
  const dropOv = el("div", { class: "sx-dropov", hidden: true, "aria-hidden": "true" },
    el("div", { class: "sx-dropov__card" },
      el("span", { class: "sx-dropov__ico" }, svgUse("i-upload")),
      el("b", { class: "sx-dropov__t" }),
      el("span", { class: "sx-dropov__s" })));
  document.body.append(dropOv);
  let dropTimer = null;
  const hasFiles = (e) => Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));

  function dropTarget() {
    if (current && current.view === "tool" && current.tool) {
      const h = current.dropHandler && current.dropHandler(null);
      if (h) return { kind: "tool", title: `Drop to add to ${current.tool.name}`, sub: current.dropAccept && current.dropAccept() ? `Takes ${acceptLabel(current.dropAccept()).join(", ") || "these files"}` : "" };
      if (current.isEditor) return null;
    }
    return { kind: "home", title: "Drop to open", sub: "" };
  }
  function showDropOverlay() {
    const t = dropTarget();
    if (!t) return;
    $(".sx-dropov__t", dropOv).textContent = t.title;
    $(".sx-dropov__s", dropOv).textContent = t.sub;
    if (dropOv.hidden) {
      dropOv.hidden = false;
      requestAnimationFrame(() => dropOv.classList.add("is-on"));
    }
  }
  function hideDropOverlay() {
    clearTimeout(dropTimer);
    dropOv.classList.remove("is-on");
    dropOv.hidden = true;
  }

  function routeFiles(files, how) {
    if (!files.length) return;
    if (current && current.view === "tool" && current.tool) {
      if (current.codeLoads) { current.codeLoads.then(() => routeFiles(files, how), () => {}); return; }
      const h = current.dropHandler && current.dropHandler(files);
      if (h) {
        playSound("drop");
        const waits = current.dropWaits && current.dropWaits();
        h(files);
        const what = files.length === 1 ? files[0].name : `${files.length} files`;
        toast(waits ? `${what} will open when the editor is ready` : `${what} added`, waits ? "info" : "ok");
        return;
      }
      if (current.isEditor) return;
      toast(`${current.tool.name} cannot take ${files.length === 1 ? files[0].name : "these files"}. Here is what you can do with ${files.length === 1 ? "it" : "them"}.`, "info");
    }
    handleUniversalFiles(files);
    void how;
  }

  window.addEventListener("dragenter", (e) => { if (inSimple() && hasFiles(e)) showDropOverlay(); });
  window.addEventListener("dragover", (e) => {
    if (!inSimple() || !hasFiles(e)) return;
    e.preventDefault();
    showDropOverlay();
    clearTimeout(dropTimer);
    dropTimer = setTimeout(hideDropOverlay, 260);
  });
  window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) { clearTimeout(dropTimer); dropTimer = setTimeout(hideDropOverlay, 80); } });
  window.addEventListener("drop", (e) => {
    hideDropOverlay();
    if (!inSimple() || !hasFiles(e)) return;
    if (e.defaultPrevented) return; // a drop zone of the tool took it
    e.preventDefault();
    routeFiles(Array.from(e.dataTransfer.files || []), "drop");
  });

  window.addEventListener("paste", (e) => {
    if (!inSimple() || e.defaultPrevented) return;
    if (isTyping(document.activeElement) || isTyping(e.target)) return;
    if ($("dialog[open]")) return;
    const fs = Array.from(e.clipboardData?.files || []);
    if (fs.length) { e.preventDefault(); routeFiles(fs.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `pasted-${i + 1}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }))), "paste"); return; }
    const txt = e.clipboardData?.getData("text/plain");
    if (txt && current && current.view === "home") {
      e.preventDefault();
      handleUniversalFiles([textAsFile(txt)]);
    }
  });

  /* ------------------------------------------------ keyboard shortcuts */
  const SHORTCUTS = [
    ["Search tools and actions", [`${MOD}`, "K"], ["/"]],
    ["Run the tool's main action", [`${MOD}`, "↵"]],
    ["Favorite the open tool", ["F"]],
    ["Go home", ["G", "H"]],
    ["All tools", ["G", "A"]],
    ["Favorites", ["G", "F"]],
    ["Recent tools", ["G", "R"]],
    ["Move between tool cards", ["←", "↑", "↓", "→"]],
    ["Close, or go back", ["Esc"]],
    ["Paste a file or image", [`${MOD}`, "V"]],
    ["This list", ["?"]],
  ];
  let shortcutsDlg = null;
  function showShortcuts() {
    if (!shortcutsDlg) {
      const keys = (ks) => el("span", { class: "sx-keys" }, ...ks.map((k) => el("kbd", { text: k })));
      shortcutsDlg = el("dialog", { class: "sx-dialog sx-shortcuts", "aria-labelledby": "sx-sc-h" },
        el("div", { class: "sx-dialog__head" },
          el("h2", { id: "sx-sc-h", text: "Keyboard shortcuts" }),
          el("button", { type: "button", class: "icon-btn", "aria-label": "Close", onClick: () => shortcutsDlg.close() }, svgUse("i-close"))),
        el("dl", { class: "sx-shortcuts__list" }, ...SHORTCUTS.map(([what, a, b]) => el("div", {},
          el("dt", { text: what }),
          el("dd", {}, keys(a), b ? el("span", { class: "sx-shortcuts__or", text: "or" }) : null, b ? keys(b) : null)))),
        el("p", { class: "sx-shortcuts__foot", text: "Editors list their own shortcuts in their ? menu." }));
      shortcutsDlg.addEventListener("click", (e) => { if (e.target === shortcutsDlg) shortcutsDlg.close(); });
      document.body.append(shortcutsDlg);
    }
    if (!shortcutsDlg.open) shortcutsDlg.showModal();
  }

  function runPrimary() {
    if (!current || current.view !== "tool") return false;
    if (current.primaryCtl) { current.primaryCtl.run(); return true; }
    const b = current.legacyPrimary;
    if (b && b.isConnected && !b.disabled) { b.click(); return true; }
    return false;
  }

  let gAt = 0;
  window.addEventListener("keydown", (e) => {
    if (!inSimple()) return;
    const k = e.key;
    const typing = isTyping(e.target);
    const dialogOpen = Boolean($("dialog[open]"));
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === "k") {
      e.preventDefault();
      if (window.OXI_PALETTE) window.OXI_PALETTE.toggle();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && k === "Enter") {
      if (runPrimary()) e.preventDefault();
      return;
    }
    if (k === "Escape") {
      if (dialogOpen || menuState) return;
      if (sxRoot && sxRoot.classList.contains("is-drawer")) { setDrawer(false); drawerBtn && drawerBtn.focus(); return; }
      if (typing) { e.target.blur(); return; }
      if (e.defaultPrevented) return;
      e.preventDefault(); // or this same key press would close the question an editor asks before leaving
      if (current && current.view === "tool") { back(hashForView(`cat:${current.tool.cat}`)); return; }
      if (current && current.view !== "home") { back("#/"); }
      return;
    }
    if (typing || dialogOpen || e.metaKey || e.ctrlKey || e.altKey) return;
    if (current && current.isEditor) return; // editors own single-key shortcuts
    if (k === "/") { e.preventDefault(); if (window.OXI_PALETTE) window.OXI_PALETTE.open(); return; }
    if (k === "?") { e.preventDefault(); showShortcuts(); return; }
    const now = Date.now();
    if (k === "g" || k === "G") { gAt = now; return; }
    if (now - gAt < 1200) {
      gAt = 0;
      const to = { h: "#/", a: "#/tools", f: "#/favorites", r: "#/recent" }[k.toLowerCase()];
      if (to) { e.preventDefault(); go(to); }
      return;
    }
    if ((k === "f" || k === "F") && current && current.view === "tool" && current.tool) {
      e.preventDefault();
      const b = $(`.sx-th [data-star="${CSS.escape(current.tool.id)}"]`);
      toggleFav(current.tool.id, b);
    }
  });

  /* ------------------------------------------------ arrow keys between tool cards */
  // In any card grid (list pages, Popular tools): ← → ↑ ↓ move to the nearest card in that direction, by
  // position on screen, so it works for 1 to 4 columns and grouped lists. ↑ from the top row returns to the filter.
  document.addEventListener("keydown", (e) => {
    if (!inSimple() || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    const from = dir && e.target.closest && e.target.closest(".sx-card__main");
    if (!from) return;
    const scope = from.closest("#sx-grid, #sx-popular");
    if (!scope) return;
    const r0 = from.getBoundingClientRect();
    const cx = r0.left + r0.width / 2, cy = r0.top + r0.height / 2;
    let best = null, bestD = Infinity;
    for (const c of scope.querySelectorAll(".sx-card__main")) {
      if (c === from) continue;
      const r = c.getBoundingClientRect();
      const dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
      const along = dir[0] ? dx * dir[0] : dy * dir[1];
      const across = dir[0] ? Math.abs(dy) : Math.abs(dx);
      if (along <= 4) continue;
      if (dir[0] && across > r0.height / 2) continue; // left / right stay on the row
      const d = along + across * 3;
      if (d < bestD) { bestD = d; best = c; }
    }
    if (best) { e.preventDefault(); best.focus(); best.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" }); }
    else if (e.key === "ArrowUp" && scope.id === "sx-grid") { const f = $("#sx-filter"); if (f && !f.closest("[hidden]")) { e.preventDefault(); f.focus(); } }
  });

  /* ------------------------------------------------ links and buttons that navigate */
  const VIEW_RE = /^(home|all|recent|fav|batch|cat:[a-z0-9-]+)$/;
  document.addEventListener("click", (e) => {
    if (!inSimple()) return;
    const brandLink = e.target.closest(".brand");
    if (brandLink) {
      e.preventDefault();
      clearFileCard();
      go("#/");
      return;
    }
    // Only the shell's own view links: known ids, never inside an editor or other tool content.
    const viewBtn = e.target.closest("[data-view]");
    const shellView = viewBtn && VIEW_RE.test(viewBtn.dataset.view || "") && !viewBtn.closest(".sx-editor-mount, .sx-ws__body, .sx-wb__in, .sx-wb__out");
    if (shellView && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      playSound("click");
      go(hashForView(viewBtn.dataset.view));
      return;
    }
    // A link whose own handler already navigated (cards, chips: they may pass files or a format) is done.
    const routeLink = !e.defaultPrevented && e.target.closest('a[href^="#/"]');
    if (routeLink && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      go(routeLink.getAttribute("href"));
    }
  });

  // Home search (phones and tablets): Search goes to the results page, where the query stays editable.
  const homeSearch = $("#sx-hsearch");
  if (homeSearch) {
    const q = $("#sx-hsearch-q", homeSearch);
    if (q) q.placeholder = `Search ${TOOLS.length} tools${matchMedia("(max-width: 480px)").matches ? "" : ": compress, pdf to word…"}`;
    homeSearch.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = q ? q.value.trim() : "";
      if (!v) { if (q) q.focus(); return; }
      if (q) { q.value = ""; q.blur(); }
      go(`#/search/${encodeURIComponent(v)}`);
    });
  }

  const navSearch = $("#nav-search");
  const sideSearch = $("#sx-side-search");
  const openPalette = () => { if (!inSimple()) setMode("simple"); setDrawer(false); if (window.OXI_PALETTE) window.OXI_PALETTE.open(); };
  if (navSearch) navSearch.addEventListener("click", openPalette);
  if (sideSearch) sideSearch.addEventListener("click", openPalette);
  const kbdEl = $("#nav-search kbd");
  if (kbdEl) kbdEl.textContent = `${MOD === "⌘" ? "⌘" : "Ctrl "}K`;
  const sideKbd = $("#sx-side-search kbd");
  if (sideKbd) sideKbd.textContent = `${MOD === "⌘" ? "⌘" : "Ctrl "}K`;

  /* ------------------------------------------------ PWA: opened with files, or shared to */
  if ("launchQueue" in window && window.launchQueue && typeof window.launchQueue.setConsumer === "function") {
    window.launchQueue.setConsumer(async (params) => {
      if (!params || !params.files || !params.files.length) return;
      const fs = (await Promise.all(params.files.map((h) => h.getFile().catch(() => null)))).filter(Boolean);
      if (!fs.length) return;
      if (!inSimple()) setMode("simple", { silent: true });
      handleUniversalFiles(fs);
    });
  }

  async function receiveShared() {
    history.replaceState({ oxi: histIdx }, "", `${location.pathname}${location.search}#/`);
    renderRoute({ name: "home" }, { noAnim: true });
    let fs = [];
    try {
      const cache = await caches.open("oxibench-share");
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        if (res) {
          const blob = await res.blob();
          const name = decodeURIComponent(res.headers.get("x-oxi-name") || "shared");
          fs.push(new File([blob], name, { type: blob.type || res.headers.get("content-type") || "" }));
        }
        await cache.delete(req);
      }
    } catch { fs = []; }
    if (fs.length) handleUniversalFiles(fs);
    else toast("Nothing was shared, or the share expired. Drop the file here instead.", "info");
  }

  /* ------------------------------------------------ public shell API (palette, editors, converter) */
  window.OXI_SHELL = {
    el, svgUse, iconBox, toolIcon, marked, fmtBytes, toast, copyText, playSound, catOf, MOD, archetypeOf, ARCHES,
    tools: TOOLS, cats: CATS, byId, catById,
    go, back, openTool, hashForView, toolHash,
    recent: () => recent.slice(),
    favorites: () => [...favorites],
    current: () => (current ? { view: current.view, tool: current.tool || null } : null),
    close: () => (current && current.ctx ? current.ctx.close() : back("#/")),
    toggleFav: (id) => toggleFav(id),
    toggleTheme: () => { if (window.OXI_THEME) window.OXI_THEME.toggle(); else { const b = $("#theme-toggle"); if (b) b.click(); } },
    setTheme: (pref) => { if (window.OXI_THEME) window.OXI_THEME.set(pref); },
    showShortcuts,
    openFiles: (files) => handleUniversalFiles(Array.from(files || [])),
    routeFiles,
    /** Is there an editor on screen with work that is in no file? beforeLeaving(go) asks its question first and says whether it does. */
    unsaved: () => Boolean(leaveGuard && leaveGuard.needed()),
    beforeLeaving: askBeforeLeaving,
    /** The "Use in…" menu of a result, for tools that draw their own result rows (Convert anything). */
    useIn: (anchor, file, fromId) => useInMenu(anchor, file, fromId ? byId.get(fromId) : null),
    setMode,
  };

  /* ------------------------------------------------ boot */
  renderSidebar();
  history.replaceState({ oxi: 0 }, "", location.href);
  if (inSimple()) {
    const r = parseHash(location.hash);
    renderRoute(r || { name: "home" }, { noAnim: true });
  }
  booted = true;
  requestAnimationFrame(() => root.classList.add("sx-ready"));
})();
