/* Oxibench · Image editor (DESIGN.md section 4).
 *
 * A layered, non-destructive photo editor in plain JS:
 *   - the document is plain JSON (layers with transforms, adjustments, strokes); pixels live
 *     in immutable "sources" (the original file blobs) kept in IndexedDB with the session;
 *   - previews render at screen resolution (sources are decoded downscaled), adjustments run
 *     on the GPU (WebGL 2) with a CPU fallback in editors/image-worker.js; export re-renders
 *     everything from the full-resolution sources;
 *   - formats the browser cannot decode or encode go through the Rust engine
 *     (window.OXI_WASM_BRIDGE): TIFF, QOI, ICO, BMP in; AVIF, TIFF, BMP, GIF, ICO, QOI out.
 * Registers window.OXI_EDITORS.image = (mount, ctx) => cleanup. No innerHTML anywhere. */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});
  const SCRIPT_BASE = (document.currentScript && document.currentScript.src) || new URL("editors/image.js", document.baseURI).href;

  // The template gallery, several-sizes export and batch edits live in their own files, fetched when the editor has
  // started (so they are cached for offline use) or on first use.
  const PARTS = ["image-templates", "image-studio"];
  let partsP = null;
  function loadParts() {
    if (!partsP) {
      partsP = Promise.all(PARTS.map((name) => new Promise((res, rej) => {
        if (document.querySelector(`script[data-ed-image="${name}"]`)) return res();
        const s = document.createElement("script");
        s.src = new URL(`${name}.js`, SCRIPT_BASE).href;
        s.dataset.edImage = name;
        s.onload = () => res();
        s.onerror = () => { s.remove(); rej(new Error(`Could not load editors/${name}.js. Check your connection and try again.`)); };
        document.head.append(s);
      })));
      partsP.catch(() => { partsP = null; });
    }
    return partsP;
  }

  /* ================================================================ small helpers */
  const SVGNS = "http://www.w3.org/2000/svg";
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = isMac ? "⌘" : "Ctrl+";
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 2 : 1)} MB`);
  const stem = (n) => String(n || "image").replace(/\.[^.]+$/, "") || "image";
  const raf = (fn) => requestAnimationFrame(fn);
  const deg = (r) => (r * 180) / Math.PI;
  const rad = (d) => (d * Math.PI) / 180;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") e.className = v;
        else if (k === "text") e.textContent = v;
        else if (k === "style" && typeof v === "object") Object.assign(e.style, v);
        else if (k === "dataset") Object.assign(e.dataset, v);
        else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === "value" && "value" in e) e.value = v;
        else if (v === true) e.setAttribute(k, "");
        else e.setAttribute(k, String(v));
      }
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }

  /* Icons: 24×24 stroke paths (drawn here, nothing fetched). */
  const ICONS = {
    back: ["M15 18l-6-6 6-6"],
    undo: ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
    redo: ["M15 14l5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
    move: ["M4.5 3.5l6.5 16 2.2-6.8 6.8-2.2z"],
    crop: ["M6 2v14a2 2 0 0 0 2 2h14", "M18 22V8a2 2 0 0 0-2-2H2"],
    text: ["M4 7V5h16v2", "M12 5v14", "M9 19h6"],
    underline: ["M6 4v6a6 6 0 0 0 12 0V4", "M4 20h16"],
    strike: ["M16 6.5A4.5 4.5 0 0 0 12 4.5c-2.5 0-4 1.4-4 3.2 0 1.6 1 2.6 3 3.3", "M4 12h16", "M15.4 14.2c.4.5.6 1.1.6 1.8 0 2-1.8 3.5-4 3.5a4.6 4.6 0 0 1-4.5-2.6"],
    caps: ["M2.5 18L7 6l4.5 12", "M4.2 14h5.6", "M13.5 18L17 9l3.5 9", "M14.7 15.2h4.6"],
    ruler: ["M3 8h18v8H3z", "M7 8v3", "M11 8v4", "M15 8v3", "M19 8v4"],
    guides: ["M8 3v18", "M3 15h18", "M14 3v2", "M14 8v2"],
    triangle: ["M12 4l9 16H3z"],
    polygon: ["M12 3l8.5 6.2-3.3 10H6.8l-3.3-10z"],
    star: ["M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.3L12 17.1l-5.6 3.1 1.2-6.3L3 9.6l6.3-.8z"],
    heart: ["M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"],
    bubble: ["M4 5h16v11H10l-4 4v-4H4z"],
    brush: ["M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08", "M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"],
    eraser: ["M7 21l-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 21", "M22 21H7", "M5 11l9 9"],
    highlighter: ["M9 11l-6 6v3h9l3-3", "M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"],
    shape: ["M3 3h10v10H3z", "M21 16a5 5 0 1 1-10 0 5 5 0 0 1 10 0z"],
    redact: ["M4 5h16", "M4 19h11", "M4 9.5h16v5H4z", "M7 12h10"],
    eyedropper: ["M2 22l1-1h3l9-9", "M3 21v-3l9-9", "M15 6l3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4z"],
    hand: ["M18 11V6a2 2 0 0 0-4 0v5", "M14 10V4a2 2 0 0 0-4 0v2", "M10 10.5V6a2 2 0 0 0-4 0v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"],
    zoom: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3", "M11 8v6", "M8 11h6"],
    zoomOut: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3", "M8 11h6"],
    eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
    eyeOff: ["M3 3l18 18", "M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1", "M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6", "M9.9 9.9a3 3 0 0 0 4.2 4.2"],
    lock: ["M5 11h14v10H5z", "M8 11V7a4 4 0 0 1 8 0v4"],
    unlock: ["M5 11h14v10H5z", "M8 11V7a4 4 0 0 1 7.8-1.2"],
    plus: ["M12 5v14", "M5 12h14"],
    minus: ["M5 12h14"],
    trash: ["M3 6h18", "M8 6V4h8v2", "M6 6l1 14h10l1-14"],
    duplicate: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
    mergeDown: ["M5 3h14v5H5z", "M12 8v7", "M9 12l3 3 3-3", "M5 17h14v4H5z"],
    flatten: ["M12 2l10 5-10 5L2 7z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"],
    image: ["M3 3h18v18H3z", "M8.5 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z", "M21 15l-5-5L5 21"],
    rotateR: ["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"],
    rotateL: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5"],
    flipH: ["M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3", "M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3", "M12 20v2", "M12 14v2", "M12 8v2", "M12 2v2"],
    flipV: ["M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3", "M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3", "M4 12H2", "M10 12H8", "M16 12h-2", "M22 12h-2"],
    export: ["M12 15V3", "M7 8l5-5 5 5", "M5 21h14"],
    fit: ["M3 9V3h6", "M21 9V3h-6", "M3 15v6h6", "M21 15v6h-6"],
    keyboard: ["M2 6h20v12H2z", "M6 10h.01", "M10 10h.01", "M14 10h.01", "M18 10h.01", "M7 14h10"],
    compare: ["M12 3v18", "M4 5h16v14H4z"],
    close: ["M6 6l12 12", "M18 6L6 18"],
    newFile: ["M14 3H6v18h12V7z", "M14 3v4h4", "M12 11v6", "M9 14h6"],
    open: ["M3 6h6l2 2h10v11H3z"],
    more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
    check: ["M5 12l5 5L20 7"],
    link: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"],
    unlink: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7", "M3 3l18 18"],
    rect: ["M4 6h16v12H4z"],
    ellipse: ["M12 5c4.4 0 8 3.1 8 7s-3.6 7-8 7-8-3.1-8-7 3.6-7 8-7z"],
    line: ["M5 19L19 5"],
    arrow: ["M5 19L19 5", "M9 5h10v10"],
    alignL: ["M4 3v18", "M8 7h12v4H8z", "M8 14h7v4H8z"],
    alignCH: ["M12 3v18", "M5 7h14v4H5z", "M8 14h8v4H8z"],
    alignR: ["M20 3v18", "M4 7h12v4H4z", "M9 14h7v4H9z"],
    alignT: ["M3 4h18", "M7 8h4v12H7z", "M14 8h4v7h-4z"],
    alignCV: ["M3 12h18", "M7 5h4v14H7z", "M14 8h4v8h-4z"],
    alignB: ["M3 20h18", "M7 4h4v12H7z", "M14 9h4v7h-4z"],
    textL: ["M4 6h16", "M4 10h10", "M4 14h16", "M4 18h10"],
    textC: ["M4 6h16", "M7 10h10", "M4 14h16", "M7 18h10"],
    textR: ["M4 6h16", "M10 10h10", "M4 14h16", "M10 18h10"],
    grip: ["M9 6h.01", "M15 6h.01", "M9 12h.01", "M15 12h.01", "M9 18h.01", "M15 18h.01"],
    clipboard: ["M8 4h8v4H8z", "M16 6h2v15H6V6h2"],
    sparkle: ["M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z", "M19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7z"],
    ruler: ["M3 17L17 3l4 4L7 21z", "M7 13l2 2", "M10 10l2 2", "M13 7l2 2"],
    sliders: ["M4 21v-7", "M4 10V3", "M12 21v-9", "M12 8V3", "M20 21v-5", "M20 12V3", "M1 14h6", "M9 8h6", "M17 16h6"],
    layers: ["M12 2l10 5-10 5L2 7z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"],
    history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l3 3"],
    wand: ["M15 4V2", "M15 16v-2", "M8 9h2", "M20 9h2", "M17.8 11.8L19 13", "M15 9h.01", "M17.8 6.2L19 5", "M3 21l9-9", "M12.2 6.2L11 5"],
    chevronDown: ["M6 9l6 6 6-6"],
    chevronRight: ["M9 6l6 6-6 6"],
    folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    ungroup: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M9 13h6"],
    distH: ["M4 3v18", "M20 3v18", "M9.5 7h5v10h-5z"],
    distV: ["M3 4h18", "M3 20h18", "M7 9.5h10v5H7z"],
    template: ["M4 4h16v16H4z", "M4 9h16", "M9 9v11"],
    replace: ["M4 7h11", "M12 4l3 3-3 3", "M20 17H9", "M12 14l-3 3 3 3"],
    sizes: ["M3 9h8v12H3z", "M13 5h8v16h-8z", "M7 3v3", "M17 2v1"],
    batch: ["M7 3h12a2 2 0 0 1 2 2v12", "M4 7h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z", "M6 17l3-4 2 2 2-3 2 5"],
    chevronUp: ["M18 15l-6-6-6 6"],
    help: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6", "M12 17h.01"],
    sun: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"],
    copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
    download: ["M12 3v12", "M7 10l5 5 5-5", "M5 21h14"],
    drawLayer: ["M3 21l3.5-1 11-11-2.5-2.5-11 11z", "M14 6l2.5 2.5"],
    textLayer: ["M5 6V4h14v2", "M12 4v16", "M9 20h6"],
    redactLayer: ["M4 6h16v12H4z", "M4 12h16", "M10 6v12"],
    arrowUp: ["M12 19V5", "M5 12l7-7 7 7"],
    arrowDown: ["M12 5v14", "M19 12l-7 7-7-7"],
    select: ["M4 7V4h3", "M10 4h4", "M17 4h3v3", "M20 10v4", "M20 17v3h-3", "M14 20h-4", "M7 20H4v-3", "M4 14v-4"],
    lasso: ["M7.5 16.2C4.8 15.2 3 13.2 3 11c0-3.9 4-7 9-7s9 3.1 9 7-4 7-9 7c-.9 0-1.8-.1-2.6-.3", "M7 15.5a2 2 0 1 0 1.4 3.4c.5.6.6 1.4.1 2.1"],
    fill: ["M19 11l-8-8-8.5 8.5a2.1 2.1 0 0 0 0 3l5 5a2.1 2.1 0 0 0 3 0z", "M5 2l5 5", "M2.5 13H18", "M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4z"],
    gradient: ["M4 4h16v16H4z", "M4 14L14 4", "M4 20L20 4", "M10 20L20 10"],
    stamp: ["M5 22h14", "M19.3 13.7A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.7-.3-1.3-.7-1.8z", "M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"],
    heal: ["M2 8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z", "M6 6v12", "M18 6v12", "M10 10h.01", "M14 10h.01", "M10 14h.01", "M14 14h.01"],
    mask: ["M3 3h18v18H3z", "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z"],
    adjLayer: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 3v18", "M12 7h4", "M12 11h6", "M12 15h5"],
    moon: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"],
    drop: ["M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"],
    sharp: ["M12 3l9 16H3z"],
    target: ["M12 3v4", "M12 17v4", "M3 12h4", "M17 12h4", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
    persp: ["M7 5h10l4 14H3z"],
    invert: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 3v18", "M12 8l4 4-4 4"],
  };
  function icon(name, size = 18) {
    const s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", size);
    s.setAttribute("height", size);
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.75");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    s.classList.add("ed-image-ico");
    for (const d of ICONS[name] || []) {
      const p = document.createElementNS(SVGNS, "path");
      p.setAttribute("d", d);
      s.append(p);
    }
    return s;
  }

  /* ================================================================ constants */
  const BLENDS = [
    ["source-over", "Normal"], ["multiply", "Multiply"], ["screen", "Screen"], ["overlay", "Overlay"],
    ["darken", "Darken"], ["lighten", "Lighten"], ["color-dodge", "Color dodge"], ["color-burn", "Color burn"],
    ["soft-light", "Soft light"], ["hard-light", "Hard light"], ["difference", "Difference"], ["exclusion", "Exclusion"],
    ["hue", "Hue"], ["saturation", "Saturation"], ["color", "Color"], ["luminosity", "Luminosity"],
  ];

  const FONTS = [
    ["System", 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'],
    ["Helvetica / Arial", '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif'],
    ["Rounded", 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", "Varela Round", Nunito, system-ui, sans-serif'],
    ["Avenir / Futura", '"Avenir Next", Avenir, Futura, "Century Gothic", "URW Gothic", "Trebuchet MS", sans-serif'],
    ["Gill Sans", '"Gill Sans", "Gill Sans MT", Calibri, Carlito, "Segoe UI", sans-serif'],
    ["Verdana", 'Verdana, "DejaVu Sans", Geneva, Tahoma, sans-serif'],
    ["Trebuchet", '"Trebuchet MS", "Lucida Grande", "Lucida Sans Unicode", "DejaVu Sans", sans-serif'],
    ["Condensed", '"Avenir Next Condensed", "Arial Narrow", "Roboto Condensed", "Liberation Sans Narrow", sans-serif-condensed, sans-serif'],
    ["Impact", 'Impact, Haettenschweiler, "Arial Narrow Bold", Oswald, Anton, sans-serif-condensed, sans-serif'],
    ["Georgia", 'Georgia, "DejaVu Serif", "Noto Serif", serif'],
    ["Times", '"Times New Roman", Times, "Liberation Serif", "Noto Serif", serif'],
    ["Palatino", '"Palatino Linotype", Palatino, "Book Antiqua", "URW Palladio L", P052, serif'],
    ["Garamond", 'Garamond, "EB Garamond", "Apple Garamond", Baskerville, "Libre Baskerville", serif'],
    ["Didot / Bodoni", 'Didot, "Bodoni 72", "Bodoni MT", "Noto Serif Display", serif'],
    ["Slab", 'Rockwell, "Roboto Slab", "Courier New", serif'],
    ["Courier", '"Courier New", Courier, "Liberation Mono", "Noto Mono", monospace'],
    ["Monospace", 'ui-monospace, "SF Mono", Menlo, Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Roboto Mono", monospace'],
    ["Handwriting", '"Bradley Hand", "Segoe Print", "Comic Sans MS", "Chalkboard SE", "Dancing Script", cursive'],
    ["Marker", '"Marker Felt", Chalkduster, "Segoe Print", "Comic Sans MS", "Permanent Marker", cursive'],
    ["Script", '"Snell Roundhand", "Brush Script MT", "Segoe Script", "Dancing Script", cursive'],
  ];
  // Fonts the user added (their own .ttf/.otf/.woff/.woff2 files): [name, stack]. Kept in IndexedDB as a small library.
  const userFonts = [];
  const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
  const FONT_MAX = 20 * 1024 * 1024;
  const isFontFile = (f) => Boolean(f && (FONT_EXT.test(f.name || "") || /^font\/|application\/(x-)?font/i.test(f.type || "")));
  const fontStack = (name) => (userFonts.find((f) => f[0] === name) || FONTS.find((f) => f[0] === name) || FONTS[0])[1];

  /* Adjustments. Values are the slider values; the shader gets them normalised in uniformsOf(). */
  const ADJ_GROUPS = [
    ["Light", [
      ["exposure", "Exposure", -100, 100], ["brightness", "Brightness", -100, 100], ["contrast", "Contrast", -100, 100],
      ["highlights", "Highlights", -100, 100], ["shadows", "Shadows", -100, 100], ["whites", "Whites", -100, 100], ["blacks", "Blacks", -100, 100],
    ]],
    ["Colour", [
      ["temperature", "Temperature", -100, 100], ["tint", "Tint", -100, 100], ["vibrance", "Vibrance", -100, 100],
      ["saturation", "Saturation", -100, 100], ["hue", "Hue", -180, 180],
    ]],
    ["Detail", [["sharpen", "Sharpen", 0, 100], ["clarity", "Clarity", -100, 100], ["blur", "Blur", 0, 100]]],
    ["Effects", [["vignette", "Vignette", -100, 100], ["grain", "Grain", 0, 100], ["fade", "Fade", 0, 100], ["pixelate", "Pixelate", 0, 100]]],
  ];
  const ADJ_KEYS = ADJ_GROUPS.flatMap((g) => g[1].map((a) => a[0]));
  const ADJ_LABEL = Object.fromEntries(ADJ_GROUPS.flatMap((g) => g[1].map((a) => [a[0], a[1]])));
  const SPLIT_KEYS = ["splitSH", "splitSS", "splitHH", "splitHS"];

  const FILTERS = [
    { id: "vivid", name: "Vivid", p: { saturation: 22, vibrance: 28, contrast: 14 } },
    { id: "warm", name: "Warm", p: { temperature: 32, vibrance: 10, exposure: 3 } },
    { id: "cool", name: "Cool", p: { temperature: -32, tint: -4, contrast: 6 } },
    { id: "golden", name: "Golden hour", p: { temperature: 42, tint: 8, exposure: 4, highlights: -12, vibrance: 16, splitHH: 38, splitHS: 32 } },
    { id: "lush", name: "Lush", p: { vibrance: 40, tint: -10, shadows: 14, temperature: 6, contrast: 6 } },
    { id: "crisp", name: "Crisp", p: { clarity: 35, sharpen: 40, contrast: 10, vibrance: 10 } },
    { id: "dramatic", name: "Dramatic", p: { contrast: 34, clarity: 40, highlights: -35, shadows: 24, saturation: -14, vignette: 32 } },
    { id: "teal", name: "Teal & orange", p: { splitSH: 190, splitSS: 48, splitHH: 30, splitHS: 42, contrast: 12, vibrance: 10 } },
    { id: "cinema", name: "Cinematic", p: { contrast: 20, saturation: -10, splitSH: 200, splitSS: 34, splitHH: 36, splitHS: 24, blacks: -10, vignette: 22 } },
    { id: "chrome", name: "Chrome", p: { contrast: 20, saturation: 18, highlights: -15, splitSH: 220, splitSS: 16 } },
    { id: "film", name: "Film", p: { contrast: 10, fade: 22, grain: 30, splitSH: 210, splitSS: 20, splitHH: 40, splitHS: 20 } },
    { id: "vintage", name: "Vintage", p: { fade: 32, temperature: 22, saturation: -22, splitSH: 195, splitSS: 18, vignette: 30, grain: 22 } },
    { id: "polaroid", name: "Instant", p: { fade: 22, temperature: 12, tint: 6, contrast: -8, splitHH: 50, splitHS: 16, vignette: 16 } },
    { id: "matte", name: "Matte", p: { fade: 45, contrast: -14, saturation: -10 } },
    { id: "pastel", name: "Pastel", p: { fade: 26, saturation: -26, exposure: 8, contrast: -20, highlights: -10, tint: 5 } },
    { id: "dusk", name: "Dusk", p: { temperature: -10, tint: 20, splitSH: 260, splitSS: 36, splitHH: 20, splitHS: 26, exposure: -5 } },
    { id: "sepia", name: "Sepia", p: { saturation: -100, splitSH: 32, splitSS: 46, splitHH: 40, splitHS: 36, fade: 10 } },
    { id: "mono", name: "Mono", p: { saturation: -100, contrast: 10 } },
    { id: "noir", name: "Noir", p: { saturation: -100, contrast: 46, blacks: -20, vignette: 36, clarity: 15 } },
    { id: "silver", name: "Silver", p: { saturation: -100, fade: 40, contrast: -10, highlights: 10 } },
  ];
  const FILTER_BY_ID = Object.fromEntries(FILTERS.map((f) => [f.id, f]));

  const CANVAS_PRESETS = [
    ["Instagram post", 1080, 1080], ["Instagram portrait", 1080, 1350], ["Story / Reel", 1080, 1920],
    ["YouTube thumbnail", 1280, 720], ["Full HD", 1920, 1080], ["A4 at 150 dpi", 1240, 1754],
    ["Letter at 150 dpi", 1275, 1650], ["Twitter / X post", 1600, 900], ["Open Graph", 1200, 630],
  ];

  /** Crop presets: the frame keeps the shape and Apply resizes the result to exactly these pixels. */
  const CROP_SIZES = [
    ["Social", [["Instagram post", 1080, 1080], ["Instagram portrait", 1080, 1350], ["Story, Reel, TikTok", 1080, 1920], ["Facebook post", 1200, 630], ["Facebook cover", 1640, 624], ["X post", 1600, 900], ["X header", 1500, 500], ["LinkedIn post", 1200, 627], ["LinkedIn banner", 1584, 396], ["YouTube thumbnail", 1280, 720], ["YouTube banner", 2560, 1440], ["Pinterest pin", 1000, 1500]]],
    ["Print (300 dpi)", [["4 × 6 in photo", 1800, 1200], ["5 × 7 in photo", 2100, 1500], ["A4 portrait", 2480, 3508], ["US Letter portrait", 2550, 3300], ["Passport 2 × 2 in", 600, 600]]],
    ["Screens", [["Full HD", 1920, 1080], ["4K UHD", 3840, 2160], ["Phone wallpaper", 1290, 2796], ["Desktop wallpaper", 2560, 1440], ["Open Graph", 1200, 630]]],
  ];
  const CROP_SIZE_BY_NAME = Object.fromEntries(CROP_SIZES.flatMap(([, list]) => list.map((z) => [z[0], z])));
  const ASPECTS = [["free", "Free"], ["original", "Original"], ["1:1", "1:1"], ["4:5", "4:5"], ["3:2", "3:2"], ["16:9", "16:9"], ["9:16", "9:16"], ["custom", "Custom"]];

  const DEFAULT_CURVES = () => ({ rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] });
  const DEFAULT_LEVELS = () => ({ inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 });

  const PREVIEW_LONG = 3200;   // longest side of a decoded preview source
  const PREVIEW_AREA = 8e6;    // and its area cap

  /* ================================================================ colour helpers */
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || "").trim());
    if (!m) return null;
    let s = m[1];
    if (s.length === 3) s = s.split("").map((c) => c + c).join("");
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  const rgbToHex = (r, g, b) => "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
  function rgba(hex, a) { const c = hexToRgb(hex) || [0, 0, 0]; return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }
  function hueRgb(hDeg) {
    const h6 = (((hDeg % 360) + 360) % 360) / 60;
    const x = 1 - Math.abs((h6 % 2) - 1);
    const t = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(h6) % 6];
    return t;
  }

  /* Monotone cubic interpolation through sorted [x, y] points (0..1). */
  function curveFn(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0]);
    const n = p.length;
    if (n < 2) return (x) => x;
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    return (x) => {
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      let i = 0;
      while (i < n - 2 && x > xs[i + 1]) i++;
      const hh = xs[i + 1] - xs[i], t = (x - xs[i]) / hh;
      const t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hh * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hh * m[i + 1];
    };
  }
  const isIdentityCurve = (pts) => !pts || (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1);
  const isIdentityLevels = (l) => !l || (l.inBlack === 0 && l.inWhite === 255 && l.gamma === 1 && l.outBlack === 0 && l.outWhite === 255);

  const isZero3 = (v) => !v || (!v[0] && !v[1] && !v[2]);
  const hasCb = (cb) => Boolean(cb && (!isZero3(cb.s) || !isZero3(cb.m) || !isZero3(cb.h)));
  const hasPost = (p) => Boolean(p && (p.invert || p.posterize > 1 || p.threshold > 0));
  /** RGBA LUT (256 entries) for levels, curves, colour balance, then invert / posterize / threshold; null when all are identity. */
  function buildLut(layer) {
    const cv = layer.curves, lv = layer.levels, cb = layer.cb, post = layer.post;
    const noCurves = !cv || (isIdentityCurve(cv.rgb) && isIdentityCurve(cv.r) && isIdentityCurve(cv.g) && isIdentityCurve(cv.b));
    if (noCurves && isIdentityLevels(lv) && !hasCb(cb) && !hasPost(post)) return null;
    const L = lv || DEFAULT_LEVELS();
    const master = curveFn((cv && cv.rgb) || [[0, 0], [1, 1]]);
    const ch = ["r", "g", "b"].map((k) => curveFn((cv && cv[k]) || [[0, 0], [1, 1]]));
    const out = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      let x = clamp((i - L.inBlack) / Math.max(1, L.inWhite - L.inBlack), 0, 1);
      x = Math.pow(x, 1 / clamp(L.gamma, 0.1, 9.99));
      x = (L.outBlack + (L.outWhite - L.outBlack) * x) / 255;
      const m = clamp(master(x), 0, 1);
      for (let c = 0; c < 3; c++) {
        let v = clamp(ch[c](m), 0, 1);
        // Colour balance: each channel moves by the shadows, midtones and highlights amounts, weighted by its own level.
        if (hasCb(cb)) v = clamp(v + (((cb.s || [])[c] || 0) * (1 - v) * (1 - v) + ((cb.m || [])[c] || 0) * 4 * v * (1 - v) + ((cb.h || [])[c] || 0) * v * v) / 100 * 0.32, 0, 1);
        if (post && post.invert) v = 1 - v;
        if (post && post.posterize > 1) { const n = Math.round(clamp(post.posterize, 2, 64)); v = Math.round(v * (n - 1)) / (n - 1); }
        if (post && post.threshold > 0) v = v * 255 >= post.threshold ? 1 : 0;
        out[i * 4 + c] = Math.round(v * 255);
      }
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  /** Effective adjustment values for an image layer: the user's sliders plus the filter preset. */
  function effAdj(layer) {
    const a = layer.adj || {};
    const f = layer.filter && FILTER_BY_ID[layer.filter.id];
    const k = f ? clamp((layer.filter.amount == null ? 100 : layer.filter.amount) / 100, 0, 1) : 0;
    const p = {};
    for (const key of ADJ_KEYS) p[key] = (a[key] || 0) + (f && f.p[key] ? f.p[key] * k : 0);
    for (const key of SPLIT_KEYS) p[key] = f && f.p[key] != null ? f.p[key] : 0;
    p.splitSS *= k; p.splitHS *= k;
    // Threshold works on brightness: the picture is made grey first, then the LUT cuts every channel at the same level.
    if (layer.post && layer.post.threshold > 0) p.saturation = -100;
    return p;
  }
  /** Pixelate a canvas in place: blocks of `frac` × its longer side, each the block's average. */
  function pixelateCanvas(c, frac) {
    const long = Math.max(c.width, c.height);
    const k = Math.max(1, Math.round(frac * long));
    if (k < 2) return c;
    const sw = Math.max(1, Math.ceil(c.width / k)), sh = Math.max(1, Math.ceil(c.height / k));
    const small = newCanvas(sw, sh), sx = small.getContext("2d");
    sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = "high";
    sx.drawImage(c, 0, 0, c.width / k, c.height / k);
    const out = newCanvas(c.width, c.height), ox = out.getContext("2d");
    ox.imageSmoothingEnabled = false;
    ox.drawImage(small, 0, 0, sw * k, sh * k);
    return out;
  }
  const pixFrac = (v) => (v > 0 ? (v / 100) * 0.06 : 0);
  /** Normalised shader parameters. */
  function uniformsOf(p) {
    const split = (hDeg, s) => { const c = hueRgb(hDeg); const k = (s / 100) * 0.5; return [(c[0] - 0.5) * k, (c[1] - 0.5) * k, (c[2] - 0.5) * k]; };
    return {
      ev: clamp(p.exposure, -200, 200) / 50, bri: clamp(p.brightness / 100, -1.5, 1.5), con: clamp(p.contrast / 100, -1, 1.5),
      high: p.highlights / 100, shad: p.shadows / 100, wht: p.whites / 100, blk: p.blacks / 100,
      temp: clamp(p.temperature / 100, -1.5, 1.5), tint: clamp(p.tint / 100, -1.5, 1.5),
      sat: clamp(p.saturation / 100, -1, 1.5), vib: clamp(p.vibrance / 100, -1, 1.5), hue: rad(p.hue),
      sharp: clamp(p.sharpen / 100, 0, 1.5), clar: clamp(p.clarity / 100, -1, 1.5), blur: clamp(p.blur / 100, 0, 1),
      vig: clamp(p.vignette / 100, -1, 1), grain: clamp(p.grain / 100, 0, 1.5), fade: clamp(p.fade / 100, 0, 1),
      splitS: split(p.splitSH, p.splitSS), splitH: split(p.splitHH, p.splitHS),
    };
  }
  const isNeutral = (U) => U.ev === 0 && U.bri === 0 && U.con === 0 && U.high === 0 && U.shad === 0 && U.wht === 0 && U.blk === 0 &&
    U.temp === 0 && U.tint === 0 && U.sat === 0 && U.vib === 0 && U.hue === 0 && U.sharp === 0 && U.clar === 0 && U.blur === 0 &&
    U.vig === 0 && U.grain === 0 && U.fade === 0 && U.splitS.every((v) => v === 0) && U.splitH.every((v) => v === 0);

  /* ================================================================ GPU pipeline (WebGL 2) */
  const VS = `#version 300 es
in vec2 a; out vec2 uv;
void main() { uv = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;
  const FS_COPY = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D t; uniform float lod;
void main() { o = textureLod(t, uv, lod); }`;
  const FS_BLUR = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D t; uniform vec2 dir; uniform float sigma;
void main() {
  float s = max(sigma, 0.01);
  int r = int(ceil(s * 3.0));
  vec4 acc = texture(t, uv); float wsum = 1.0;
  for (int i = 1; i <= 30; i++) {
    if (i > r) break;
    float w = exp(-float(i * i) / (2.0 * s * s));
    acc += (texture(t, uv + dir * float(i)) + texture(t, uv - dir * float(i))) * w;
    wsum += 2.0 * w;
  }
  o = acc / wsum;
}`;
  const FS_MAIN = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D t, tb, ts, tc, lut;
uniform float ev, bri, con, high, shad, wht, blk, temp, tint, sat, vib, hue, sharp, clar, vig, grain, fade;
uniform vec3 splitS, splitH; uniform bool useLut, useBlur; uniform vec2 gcells;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float hash(vec2 p) { return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  float a = hash(i), b = hash(i + vec2(1, 0)), c = hash(i + vec2(0, 1)), d = hash(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec4 src = useBlur ? texture(tb, uv) : texture(t, uv);
  vec3 c = src.rgb;
  if (sharp > 0.0) c += (c - texture(ts, uv).rgb) * sharp * 2.0;
  if (clar != 0.0) { float L0 = dot(c, LUMA); float mid = 1.0 - pow(abs(L0 * 2.0 - 1.0), 2.0); c += (c - texture(tc, uv).rgb) * clar * 1.2 * mid; }
  c = clamp(c, 0.0, 1.0);
  if (ev != 0.0) c = pow(pow(c, vec3(2.2)) * exp2(ev), vec3(1.0 / 2.2));
  c = clamp(c * vec3(1.0 + 0.18 * temp + 0.04 * tint, 1.0 - 0.12 * tint, 1.0 - 0.18 * temp + 0.04 * tint), 0.0, 1.0);
  if (bri != 0.0) c = pow(c, vec3(exp2(-bri * 0.85)));
  if (con != 0.0) { float f = con > 0.0 ? 1.0 + con * 1.2 : 1.0 + con * 0.75; c = (c - 0.5) * f + 0.5; }
  float L = dot(clamp(c, 0.0, 1.0), LUMA);
  float ws = 1.0 - smoothstep(0.0, 0.55, L), wh = smoothstep(0.45, 1.0, L), wb = 1.0 - smoothstep(0.0, 0.3, L), ww = smoothstep(0.7, 1.0, L);
  c += shad * 0.3 * ws + high * 0.3 * wh + blk * 0.18 * wb + wht * 0.18 * ww;
  if (fade != 0.0) c = fade * 0.12 + c * (1.0 - fade * 0.2);
  c = clamp(c, 0.0, 1.0);
  L = dot(c, LUMA);
  float sv = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float sf = max(0.0, 1.0 + sat + vib * (1.0 - sv) * (vib > 0.0 ? 1.3 : 1.0));
  c = mix(vec3(L), c, sf);
  if (hue != 0.0) {
    float Y = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    float I = 0.596 * c.r - 0.274 * c.g - 0.322 * c.b;
    float Q = 0.211 * c.r - 0.523 * c.g + 0.312 * c.b;
    float ch = cos(hue), sh = sin(hue);
    float I2 = I * ch - Q * sh, Q2 = I * sh + Q * ch;
    c = vec3(Y + 0.956 * I2 + 0.621 * Q2, Y - 0.272 * I2 - 0.647 * Q2, Y - 1.106 * I2 + 1.703 * Q2);
  }
  L = dot(clamp(c, 0.0, 1.0), LUMA);
  c += splitS * (1.0 - L) * (1.0 - L) + splitH * L * L;
  c = clamp(c, 0.0, 1.0);
  if (useLut) {
    vec3 q = floor(c * 255.0 + 0.5) / 256.0 + 0.5 / 256.0;
    c = vec3(texture(lut, vec2(q.r, 0.5)).r, texture(lut, vec2(q.g, 0.5)).g, texture(lut, vec2(q.b, 0.5)).b);
  }
  if (vig != 0.0) {
    vec2 p = (uv - 0.5) * 2.0;
    float vv = smoothstep(0.3, 1.0, length(p) / 1.41421356);
    if (vig > 0.0) c *= 1.0 - vig * vv * 0.85; else c += (1.0 - c) * (-vig * vv * 0.7);
  }
  if (grain > 0.0) c += (vnoise(uv * gcells) - 0.5) * grain * 0.22;
  o = vec4(clamp(c, 0.0, 1.0), src.a);
}`;

  class Gfx {
    constructor() {
      this.canvas = document.createElement("canvas");
      const gl = this.canvas.getContext("webgl2", { premultipliedAlpha: false, alpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
      if (!gl) throw new Error("no webgl2");
      this.gl = gl;
      this.lost = false;
      this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
      this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      const mk = (fs) => {
        const p = gl.createProgram();
        for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
          const s = gl.createShader(type);
          gl.shaderSource(s, src); gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
          gl.attachShader(p, s);
        }
        gl.bindAttribLocation(p, 0, "a");
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        const u = {};
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
        return { p, u };
      };
      this.pCopy = mk(FS_COPY); this.pBlur = mk(FS_BLUR); this.pMain = mk(FS_MAIN);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.lutTex = this.tex(256, 1, false);
      this.srcs = new Map(); // key → texture (mipmapped), least recently used first
      this.pool = [];
    }
    get ok() { return !this.lost && !this.gl.isContextLost(); }
    tex(w, h, mip) {
      const gl = this.gl;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (w && h) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      return t;
    }
    /** A render target (texture + framebuffer) of a given size, from a small pool. */
    target(w, h, mip) {
      const gl = this.gl;
      const t = this.tex(w, h, mip);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      const rt = { t, fb, w, h };
      this.pool.push(rt);
      return rt;
    }
    freePool() {
      const gl = this.gl;
      for (const rt of this.pool) { gl.deleteFramebuffer(rt.fb); gl.deleteTexture(rt.t); }
      this.pool = [];
    }
    draw(prog, rt, w, h) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fb : null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prog.p);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    bindTex(unit, t) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }
    /** Gaussian blur of texture `t` (w×h, mipmapped) with sigma in pixels → render target. */
    blur(t, w, h, sigma) {
      const gl = this.gl;
      let d = 1;
      while (sigma / d > 7 && d < 64) d *= 2;
      const bw = Math.max(1, Math.ceil(w / d)), bh = Math.max(1, Math.ceil(h / d));
      const a = this.target(bw, bh, false), b = this.target(bw, bh, false);
      this.bindTex(0, t);
      gl.useProgram(this.pCopy.p);
      gl.uniform1i(this.pCopy.u.t, 0);
      gl.uniform1f(this.pCopy.u.lod, Math.log2(d));
      this.draw(this.pCopy, a, bw, bh);
      gl.useProgram(this.pBlur.p);
      gl.uniform1i(this.pBlur.u.t, 0);
      gl.uniform1f(this.pBlur.u.sigma, sigma / d);
      this.bindTex(0, a.t);
      gl.uniform2f(this.pBlur.u.dir, 1 / bw, 0);
      this.draw(this.pBlur, b, bw, bh);
      this.bindTex(0, b.t);
      gl.uniform2f(this.pBlur.u.dir, 0, 1 / bh);
      this.draw(this.pBlur, a, bw, bh);
      return a;
    }
    /** Run the adjustment pipeline on `source` (canvas / bitmap) into a new 2D canvas. */
    process(key, source, w, h, U, lut, into) {
      const gl = this.gl;
      if (w > this.maxTex || h > this.maxTex) throw new Error("too large for the GPU");
      this.canvas.width = w; this.canvas.height = h;
      let src = this.srcs.get(key);
      if (src) { this.srcs.delete(key); this.srcs.set(key, src); }
      else {
        const t = this.tex(0, 0, true);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.generateMipmap(gl.TEXTURE_2D);
        src = { key, tex: t, w, h };
        this.srcs.set(key, src);
        while (this.srcs.size > 6) {
          const [k0, v0] = this.srcs.entries().next().value;
          gl.deleteTexture(v0.tex);
          this.srcs.delete(k0);
        }
      }
      const long = Math.max(w, h);
      let base = src.tex;
      let baseMip = true;
      if (U.blur > 0) {
        const rt = this.blur(src.tex, w, h, U.blur * 0.02 * long);
        // The other blurs read the blurred base; give it mipmaps.
        const full = this.target(w, h, true);
        this.bindTex(0, rt.t);
        gl.useProgram(this.pCopy.p);
        gl.uniform1i(this.pCopy.u.t, 0); gl.uniform1f(this.pCopy.u.lod, 0);
        this.draw(this.pCopy, full, w, h);
        gl.bindTexture(gl.TEXTURE_2D, full.t);
        gl.generateMipmap(gl.TEXTURE_2D);
        base = full.t; baseMip = true;
      }
      void baseMip;
      const ts = U.sharp > 0 ? this.blur(base, w, h, Math.max(1, long * 0.0004)).t : base;
      const tc = U.clar !== 0 ? this.blur(base, w, h, long * 0.012).t : base;
      const P = this.pMain, u = P.u;
      gl.useProgram(P.p);
      this.bindTex(0, src.tex); gl.uniform1i(u.t, 0);
      this.bindTex(1, base); gl.uniform1i(u.tb, 1);
      this.bindTex(2, ts); gl.uniform1i(u.ts, 2);
      this.bindTex(3, tc); gl.uniform1i(u.tc, 3);
      this.bindTex(4, this.lutTex); gl.uniform1i(u.lut, 4);
      if (lut) {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
      }
      gl.uniform1i(u.useLut, lut ? 1 : 0);
      gl.uniform1i(u.useBlur, U.blur > 0 ? 1 : 0);
      for (const k of ["ev", "bri", "con", "high", "shad", "wht", "blk", "temp", "tint", "sat", "vib", "hue", "sharp", "clar", "vig", "grain", "fade"]) gl.uniform1f(u[k], U[k]);
      gl.uniform3fv(u.splitS, U.splitS); gl.uniform3fv(u.splitH, U.splitH);
      gl.uniform2f(u.gcells, 900 * (w / long), 900 * (h / long));
      this.draw(P, null, w, h);
      const out = into || document.createElement("canvas");
      if (out.width !== w || out.height !== h) { out.width = w; out.height = h; }
      const c2 = out.getContext("2d");
      c2.clearRect(0, 0, w, h);
      c2.drawImage(this.canvas, 0, 0);
      this.freePool();
      return out;
    }
    dropSource(key) {
      for (const [k, v] of [...this.srcs]) if (!key || k === key || k.startsWith(key + ":")) { this.gl.deleteTexture(v.tex); this.srcs.delete(k); }
    }
  }
  let gfx = null, gfxFails = 0;
  function getGfx() {
    if (gfx && !gfx.ok) gfx = null;
    if (!gfx && gfxFails < 2) {
      try { gfx = new Gfx(); } catch { gfx = null; gfxFails++; }
    }
    return gfx;
  }

  /* ================================================================ CPU fallback (worker) */
  let cpuWorker = null, cpuSeq = 0;
  const cpuWait = new Map();
  /** A message to the pixel worker (editors/image-worker.js); resolves with its whole reply. */
  function workerCall(msg, transfer) {
    if (!cpuWorker) {
      cpuWorker = new Worker(new URL("image-worker.js", SCRIPT_BASE));
      cpuWorker.onmessage = (e) => {
        const w2 = cpuWait.get(e.data.id);
        if (!w2) return;
        cpuWait.delete(e.data.id);
        e.data.error ? w2.rej(new Error(e.data.error)) : w2.res(e.data);
      };
    }
    const id = ++cpuSeq;
    return new Promise((res, rej) => {
      cpuWait.set(id, { res, rej });
      cpuWorker.postMessage({ ...msg, id }, transfer || []);
    });
  }
  function cpuProcess(source, w, h, U, lut) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(source, 0, 0, w, h);
    const img = x.getImageData(0, 0, w, h);
    const lutCopy = lut ? lut.slice().buffer : null;
    return workerCall({ w, h, data: img.data.buffer, P: U, lut: lutCopy }, [img.data.buffer].concat(lutCopy ? [lutCopy] : [])).then((r) => {
      x.putImageData(new ImageData(new Uint8ClampedArray(r.data), w, h), 0, 0);
      return c;
    });
  }
  /** Colour-range region of a canvas, found in the worker. mode "point": pixels like the one at (px, py), joined to it when
   *  contiguous; mode "border": the background, i.e. pixels like the typical edge colour joined to the edges.
   *  Resolves with a canvas of the same size: white, alpha 255 inside the region. */
  async function floodMask(src, o) {
    const w = src.width, hh = src.height;
    const c = newCanvas(w, hh);
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(src, 0, 0);
    const img = x.getImageData(0, 0, w, hh);
    const r = await workerCall({ type: "flood", w, h: hh, data: img.data.buffer, mode: o.mode || "point", px: Math.floor(o.px || 0), py: Math.floor(o.py || 0), tol: clamp(o.tol == null ? 32 : o.tol, 0, 255), contiguous: o.contiguous !== false }, [img.data.buffer]);
    x.clearRect(0, 0, w, hh);
    x.putImageData(new ImageData(new Uint8ClampedArray(r.data), w, hh), 0, 0);
    return { canvas: c, count: r.count || 0 };
  }

  /** Background removal (graph cut, see image-worker.js) in a worker of its own, so Cancel stops it at once. The picture
   *  goes at most CUT_REFINE_AREA pixels; the mask comes back at that size. tok.stop() cancels. Resolves with
   *  { canvas: white, alpha = how much to hide, mode: "plain" | "cut", fg: share of the picture kept }. */
  const CUT_REFINE_AREA = 1.2e6;
  function cutMask(img, o, onProgress, tok) {
    const s = Math.min(1, Math.sqrt(CUT_REFINE_AREA / Math.max(1, img.width * img.height)));
    const w = Math.max(1, Math.round(img.width * s)), hh = Math.max(1, Math.round(img.height * s));
    const c = newCanvas(w, hh);
    const x = c.getContext("2d", { willReadFrequently: true });
    x.imageSmoothingQuality = "high";
    x.drawImage(img, 0, 0, w, hh);
    const data = x.getImageData(0, 0, w, hh).data;
    return new Promise((res, rej) => {
      const wk = new Worker(new URL("image-worker.js", SCRIPT_BASE));
      const stop = (err) => { wk.terminate(); tok.stop = null; rej(err); };
      tok.stop = () => stop(new Error("cancelled"));
      wk.onerror = (e) => { e.preventDefault(); stop(new Error(e.message || "The background worker failed.")); };
      wk.onmessage = (e) => {
        const d = e.data;
        if (d.progress != null) { if (onProgress) onProgress(d.progress); return; }
        wk.terminate();
        tok.stop = null;
        if (d.error) { rej(new Error(d.error)); return; }
        const a = new Uint8Array(d.alpha), out = x.createImageData(w, hh);
        for (let i = 0; i < a.length; i++) { const j = i * 4; out.data[j] = 255; out.data[j + 1] = 255; out.data[j + 2] = 255; out.data[j + 3] = a[i]; }
        x.putImageData(out, 0, 0);
        res({ canvas: c, mode: d.mode, fg: d.fg });
      };
      wk.postMessage({ type: "cut", id: 1, w, h: hh, data: data.buffer, tol: o.tol, rect: o.rect || null, strokes: o.strokes || [] }, [data.buffer]);
    });
  }

  /* ================================================================ IndexedDB session store */
  const DB_NAME = "oxi-image-editor";
  let dbP = null;
  function db() {
    if (!dbP) {
      dbP = new Promise((res, rej) => {
        const r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("srcs"); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      dbP.catch(() => { dbP = null; });
    }
    return dbP;
  }
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction(store, mode);
      const os = tx.objectStore(store);
      let out;
      Promise.resolve(fn(os)).then((r) => { out = r; });
      tx.oncomplete = () => res(out && typeof out === "object" && "result" in out ? out.result : out);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }
  const idbGet = (store, key) => idb(store, "readonly", (os) => os.get(key));
  const idbKeys = (store) => idb(store, "readonly", (os) => os.getAllKeys());
  const idbPut = (store, key, val) => idb(store, "readwrite", (os) => { os.put(val, key); });
  const idbDel = (store, key) => idb(store, "readwrite", (os) => { os.delete(key); });
  const idbClear = (store) => idb(store, "readwrite", (os) => { os.clear(); });

  /* ================================================================ engine (Rust → wasm) */
  async function engineRun(job, files, moduleName, onHandle) {
    const B = window.OXI_WASM_BRIDGE;
    if (!B) throw new Error("The conversion engine is not available on this page.");
    const { client } = await B.getClient();
    const inputs = await Promise.all(files.map(async (f) => ({ name: f.name, data: f.data ? f.data : await f.blob.arrayBuffer() })));
    const handle = client.run(job, inputs, moduleName ? { module: moduleName } : {});
    if (onHandle) onHandle(handle);
    const res = await handle.result;
    const out = (res.outputs || []).find((o) => o.data);
    if (!out) {
      const fail = res.summary && res.summary.failures && res.summary.failures[0];
      throw new Error((fail && (fail.message || (fail.error && fail.error.message))) || "The engine returned no file.");
    }
    return out;
  }
  const ENGINE_DECODE = { tif: "tiff", tiff: "tiff", qoi: "qoi", ico: "ico", bmp: "bmp", gif: "gif", webp: "webp" };

  /* ================================================================ decoding */
  function fitSize(w, h, long, area) {
    let s = Math.min(1, long / Math.max(w, h));
    if (w * h * s * s > area) s = Math.sqrt(area / (w * h));
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), s };
  }
  async function decodeSvg(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await img.decode();
      let w = img.naturalWidth, hh = img.naturalHeight;
      if (!w || !hh) { w = 1200; hh = 1200; }
      const s = Math.min(Math.max(1, 2000 / Math.max(w, hh)), 8192 / Math.max(w, hh));
      const c = document.createElement("canvas");
      c.width = Math.round(w * s); c.height = Math.round(hh * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const png = await new Promise((r) => c.toBlob(r, "image/png"));
      return png;
    } finally { URL.revokeObjectURL(url); }
  }
  /** An iPhone photo as PNG, decoded by this browser (editors/heic-decode.js: WebCodecs HEVC, or Safari). */
  let heicLoad = null;
  async function heicToPng(file) {
    if (!window.OXI_HEIC) {
      heicLoad = heicLoad || new Promise((resolve, reject) => {
        const sc = document.createElement("script");
        sc.src = new URL("editors/heic-decode.js", document.baseURI).href;
        sc.onload = resolve;
        sc.onerror = () => { heicLoad = null; reject(new Error("Could not load the HEIC decoder. Check your connection and try again.")); };
        document.head.append(sc);
      });
      await heicLoad;
    }
    let r;
    try { r = await window.OXI_HEIC.decode(file); } catch (e) {
      if (e && e.code === "E-HEIC-NO-DECODER") throw new Error("This browser cannot decode HEIC photos. Safari can, and so can Chrome or Edge on a Mac or Windows PC. To save JPEG on an iPhone: Settings › Camera › Formats › Most Compatible.");
      throw new Error((e && e.message) || "The HEIC photo could not be decoded.");
    }
    const blob = await r.canvas.convertToBlob({ type: "image/png" });
    r.canvas.width = 0;
    return blob;
  }
  /** Width and height from the file header (PNG, JPEG, GIF, WebP, BMP), read before any decoding so that a small file that
   *  claims a huge picture (a decompression bomb) is refused before the browser allocates it. null when unknown. */
  async function probeSize(blob) {
    let u;
    try { u = new Uint8Array(await blob.slice(0, 256 * 1024).arrayBuffer()); } catch { return null; }
    const n = u.length;
    const be16 = (o) => (u[o] << 8) | u[o + 1], le16 = (o) => u[o] | (u[o + 1] << 8);
    const be32 = (o) => ((u[o] << 24) | (u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]) >>> 0;
    const le32 = (o) => (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24)) | 0;
    if (n >= 24 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return { w: be32(16), h: be32(20) };
    if (n >= 10 && u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46) return { w: le16(6), h: le16(8) };
    if (n >= 26 && u[0] === 0x42 && u[1] === 0x4d) return { w: Math.abs(le32(18)), h: Math.abs(le32(22)) };
    if (n >= 30 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46 && u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) {
      const tag = String.fromCharCode(u[12], u[13], u[14], u[15]);
      if (tag === "VP8X") return { w: 1 + (u[24] | (u[25] << 8) | (u[26] << 16)), h: 1 + (u[27] | (u[28] << 8) | (u[29] << 16)) };
      if (tag === "VP8L") { const b = u[21] | (u[22] << 8) | (u[23] << 16) | (u[24] << 24); return { w: 1 + (b & 0x3fff), h: 1 + ((b >>> 14) & 0x3fff) }; }
      if (tag === "VP8 ") return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
      return null;
    }
    if (n >= 4 && u[0] === 0xff && u[1] === 0xd8) {
      let i = 2;
      while (i + 9 < n) {
        if (u[i] !== 0xff) { i++; continue; }
        const m = u[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) };
        if (m === 0xda || m === 0xd9) return null;
        i += 2 + be16(i + 2);
      }
    }
    return null;
  }
  /** A blob the browser can decode (PNG from the engine if needed) and its size. */
  async function normaliseBlob(file) {
    const name = file.name || "image";
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (file.type === "image/svg+xml" || ext === "svg") {
      try { return { blob: await decodeSvg(file), converted: "SVG" }; } catch { /* fall through */ }
    }
    const dims = await probeSize(file);
    if (dims) {
      const why = sizeProblem(dims.w, dims.h);
      if (why) throw new Error(`“${name}” is ${dims.w} × ${dims.h} pixels. ${why} Make it smaller in another app first.`);
    }
    try {
      const bmp = await createImageBitmap(file);
      const w = bmp.width, hh = bmp.height;
      bmp.close();
      return { blob: file, w, h: hh };
    } catch { /* not decodable by this browser */ }
    const fmt = ENGINE_DECODE[ext] || (file.type === "image/tiff" ? "tiff" : null);
    if (/heic|heif/.test(ext) || /heic|heif/.test(file.type)) return { blob: await heicToPng(file), converted: "HEIC" };
    if (!fmt) {
      throw new Error(`“${name}” is not an image this editor can open.`);
    }
    const out = await engineRun({ format: "png" }, [{ name, blob: file }], "image");
    return { blob: new Blob([out.data], { type: "image/png" }), converted: fmt.toUpperCase() };
  }

  /* ================================================================ export helpers */
  const EXPORTS = [
    { id: "png", label: "PNG", mime: "image/png", ext: "png", lossy: false, via: "canvas", note: "Lossless, keeps transparency." },
    { id: "jpeg", label: "JPEG", mime: "image/jpeg", ext: "jpg", lossy: true, via: "canvas", note: "Smallest for photos. No transparency." },
    { id: "webp", label: "WebP", mime: "image/webp", ext: "webp", lossy: true, via: "canvas", note: "Small, keeps transparency." },
    { id: "avif", label: "AVIF", mime: "image/avif", ext: "avif", lossy: true, via: "engine", module: "image-avif", note: "Smallest files, modern browsers." },
    { id: "tiff", label: "TIFF", mime: "image/tiff", ext: "tiff", lossy: false, via: "engine", module: "image", note: "Lossless, for print and archives." },
    { id: "bmp", label: "BMP", mime: "image/bmp", ext: "bmp", lossy: false, via: "engine", module: "image", note: "Uncompressed bitmap." },
    { id: "gif", label: "GIF", mime: "image/gif", ext: "gif", lossy: false, via: "engine", module: "image", note: "256 colours." },
    { id: "ico", label: "ICO", mime: "image/x-icon", ext: "ico", lossy: false, via: "engine", module: "image", note: "Icon, at most 256 × 256." },
    { id: "qoi", label: "QOI", mime: "image/qoi", ext: "qoi", lossy: false, via: "engine", module: "image", note: "Fast lossless." },
  ];
  const EXPORT_BY_ID = Object.fromEntries(EXPORTS.map((e) => [e.id, e]));
  const canvasBlob = (c, mime, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("The browser could not encode this image."))), mime, q));

  /** Copy the EXIF block (APP1) of a JPEG into another JPEG, with Orientation reset to 1. */
  function exifSegment(bytes) {
    const u = new Uint8Array(bytes);
    if (u[0] !== 0xff || u[1] !== 0xd8) return null;
    let i = 2;
    while (i + 4 < u.length && u[i] === 0xff) {
      const marker = u[i + 1], len = (u[i + 2] << 8) | u[i + 3];
      if (marker === 0xe1 && u[i + 4] === 0x45 && u[i + 5] === 0x78 && u[i + 6] === 0x69 && u[i + 7] === 0x66) {
        const seg = u.slice(i, i + 2 + len);
        try { resetOrientation(seg); } catch { /* keep as is */ }
        return seg;
      }
      if (marker === 0xda) break;
      i += 2 + len;
    }
    return null;
  }
  function resetOrientation(seg) {
    const t = 10; // TIFF header after FFE1 len "Exif\0\0"
    const le = seg[t] === 0x49;
    const r16 = (o) => (le ? seg[o] | (seg[o + 1] << 8) : (seg[o] << 8) | seg[o + 1]);
    const r32 = (o) => (le ? (seg[o] | (seg[o + 1] << 8) | (seg[o + 2] << 16) | (seg[o + 3] << 24)) >>> 0 : ((seg[o] << 24) | (seg[o + 1] << 16) | (seg[o + 2] << 8) | seg[o + 3]) >>> 0);
    const ifd = t + r32(t + 4);
    const n = r16(ifd);
    for (let k = 0; k < n; k++) {
      const e = ifd + 2 + k * 12;
      if (r16(e) === 0x0112) { if (le) { seg[e + 8] = 1; seg[e + 9] = 0; } else { seg[e + 8] = 0; seg[e + 9] = 1; } }
    }
  }
  async function withExif(jpegBlob, exif) {
    const u = new Uint8Array(await jpegBlob.arrayBuffer());
    // Insert after SOI and any APP0 (JFIF) segment.
    let i = 2;
    if (u[2] === 0xff && u[3] === 0xe0) i = 4 + ((u[4] << 8) | u[5]);
    return new Blob([u.slice(0, i), exif, u.slice(i)], { type: "image/jpeg" });
  }


  /* ================================================================ layer rendering (pure) */
  const mctx = document.createElement("canvas").getContext("2d");
  const hasCtxFilter = typeof mctx.filter === "string";
  function newCanvas(w, hh) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(hh));
    return c;
  }
  function roundRectPath(x, x0, y0, w, hh, r) {
    r = Math.max(0, Math.min(r, w / 2, hh / 2));
    x.beginPath();
    x.moveTo(x0 + r, y0);
    x.arcTo(x0 + w, y0, x0 + w, y0 + hh, r);
    x.arcTo(x0 + w, y0 + hh, x0, y0 + hh, r);
    x.arcTo(x0, y0 + hh, x0, y0, r);
    x.arcTo(x0, y0, x0 + w, y0, r);
    x.closePath();
  }
  const isLine = (L) => L && L.type === "shape" && (L.kind === "line" || L.kind === "arrow");
  const normAngle = (a) => { a = ((a + 180) % 360 + 360) % 360 - 180; return Math.abs(a) < 1e-9 ? 0 : a; };
  function rotAbout(x, y, cx, cy, aDeg) {
    const a = rad(aDeg), c = Math.cos(a), s = Math.sin(a);
    const dx = x - cx, dy = y - cy;
    return [cx + dx * c - dy * s, cy + dx * s + dy * c];
  }
  /* Layer geometry. A layer's content lives in its box, addressed as (u, v) in 0..1 (strokes, masks and clips are stored
     that way). Content → document: perspective (L.persp: the four corners' offsets, in box units), flip, skew (L.skx,
     degrees), rotation, then the box centre. compose() draws with the same order. */
  const skewT = (L) => (L.skx ? Math.tan(rad(clamp(L.skx, -80, 80))) : 0);
  /** Vertical skew (L.sky, degrees): the left and right edges stay upright, the top and bottom tilt. The two skews act
   *  as one shear [1 tx; ty 1]; skewSet keeps |tx·ty| ≤ 0.8 so the shape never folds flat. */
  const skewY = (L) => (L.sky ? Math.tan(rad(clamp(L.sky, -80, 80))) : 0);
  const SHEAR_MAX = 0.8;
  function skewSet(L, axis, degs) {
    let d = clamp(Number(degs) || 0, -70, 70);
    const other = axis === "x" ? skewY(L) : skewT(L);
    if (other) { const lim = deg(Math.atan(SHEAR_MAX / Math.abs(other))); d = clamp(d, -lim, lim); }
    d = Math.abs(d) < 0.05 ? 0 : +d.toFixed(2);
    if (axis === "x") L.skx = d; else L.sky = d;
  }
  const hasSkew = (L) => Boolean(L.skx || L.sky);
  /** Homography taking the unit square to the quad q (8 numbers: TL, TR, BR, BL). */
  function homography(q) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = q;
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
    const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
    const den = dx1 * dy2 - dx2 * dy1;
    const g = Math.abs(den) < 1e-12 ? 0 : (sx * dy2 - dx2 * sy) / den;
    const hh = Math.abs(den) < 1e-12 ? 0 : (dx1 * sy - sx * dy1) / den;
    return [x1 - x0 + g * x1, x3 - x0 + hh * x3, x0, y1 - y0 + g * y1, y3 - y0 + hh * y3, y0, g, hh];
  }
  const homPt = (Hm, u, v) => { const w = Hm[6] * u + Hm[7] * v + 1; return [(Hm[0] * u + Hm[1] * v + Hm[2]) / w, (Hm[3] * u + Hm[4] * v + Hm[5]) / w]; };
  function homInv(Hm, x, y) {
    const [a, b, c, d, e, f, g, hh] = Hm;
    // Solve (a - g x) u + (b - h x) v = x - c ; (d - g y) u + (e - h y) v = y - f
    const A = a - g * x, B = b - hh * x, C = d - g * y, D = e - hh * y, R1 = x - c, R2 = y - f;
    const det = A * D - B * C;
    if (Math.abs(det) < 1e-12) return [NaN, NaN];
    return [(R1 * D - B * R2) / det, (A * R2 - R1 * C) / det];
  }
  const UNIT_Q = [0, 0, 1, 0, 1, 1, 0, 1];
  const perspQuad = (L) => UNIT_Q.map((v, i) => v + (L.persp ? L.persp[i] || 0 : 0));
  const hasPersp = (L) => Boolean(L.persp && L.persp.some((v) => Math.abs(v) > 1e-6));
  /** Box units → the layer's local, unrotated frame (centre at 0, before flip and skew). */
  function contentLocal(L, u, v) {
    let p = [u, v];
    if (hasPersp(L)) p = homPt(homography(perspQuad(L)), u, v);
    return [(p[0] - 0.5) * L.w, (p[1] - 0.5) * L.h];
  }
  /** Content point (box units) → document. */
  function layerToDoc(L, u, v) {
    let [px, py] = contentLocal(L, u, v);
    if (L.flipX) px = -px;
    if (L.flipY) py = -py;
    const tx = skewT(L), ty = skewY(L);
    [px, py] = [px + tx * py, py + ty * px];
    return rotAbout(L.x + px, L.y + py, L.x, L.y, L.rot || 0);
  }
  /** Document point → content (box units). */
  function docToLayer(L, dx, dy) {
    const a = -rad(L.rot || 0), ox = dx - L.x, oy = dy - L.y;
    let lx = ox * Math.cos(a) - oy * Math.sin(a), ly = ox * Math.sin(a) + oy * Math.cos(a);
    const tx = skewT(L), ty = skewY(L);
    if (tx || ty) { const det = 1 - tx * ty || 1e-9; [lx, ly] = [(lx - tx * ly) / det, (ly - ty * lx) / det]; }
    if (L.flipX) lx = -lx;
    if (L.flipY) ly = -ly;
    const q = [lx / L.w + 0.5, ly / L.h + 0.5];
    return hasPersp(L) ? homInv(homography(perspQuad(L)), q[0], q[1]) : q;
  }
  /** The affine map document → box units (exact without perspective; with it, the map of the undistorted box). */
  function docToLayerAff(L) {
    const P = { ...L, persp: null };
    const o = docToLayer(P, 0, 0), ax = docToLayer(P, 1, 0), ay = docToLayer(P, 0, 1);
    return [ax[0] - o[0], ax[1] - o[1], ay[0] - o[0], ay[1] - o[1], o[0], o[1]];
  }
  /** Corners of a layer's box in document coordinates (TL, TR, BR, BL of its unflipped frame). */
  function boxCorners(L, grow = 0) {
    if (!grow && !hasPersp(L)) {
      const t = skewT(L), ty = skewY(L), hw = L.w / 2, hh = L.h / 2;
      return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => rotAbout(L.x + a + t * b, L.y + b + ty * a, L.x, L.y, L.rot || 0));
    }
    if (grow) {
      const t = skewT(L), ty = skewY(L), hw = L.w / 2 + grow, hh = L.h / 2 + grow;
      return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => rotAbout(L.x + a + t * b, L.y + b + ty * a, L.x, L.y, L.rot || 0));
    }
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => layerToDoc(L, L.flipX ? 1 - u : u, L.flipY ? 1 - v : v));
  }

  /* ---------------------------------------------------------------- selections, clips and paint operations
     A selection is { ops, inv, feather } in some space: the document (pixels) or a layer's box (0..1). Each op adds
     ("add"), removes ("sub") or keeps only its overlap ("int") with what the ops before it made:
       { mode, kind: "poly", pts: [x0, y0, x1, y1, …] }            a polygon (rectangles and ellipses become polygons)
       { mode, kind: "mask", src, m: [a, b, c, d, e, f] }          a colour-range mask image (a source), placed by the affine m
                                                                   that takes its unit square into the space
       { mode, kind: "sel", sel }                                 a whole selection (keeps feather and invert apart)
     Painting operations (brush, fill, gradient, clear) carry the selection they were made in as `clip`, mapped into the
     layer's box, so the picture stays editable and resolution independent. */
  const affMul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const affPt = (A, x, y) => [A[0] * x + A[2] * y + A[4], A[1] * x + A[3] * y + A[5]];
  function mapSel(sel, A, fk, dec = 5) {
    if (!sel) return null;
    const r = (v) => +v.toFixed(dec);
    return {
      inv: Boolean(sel.inv), feather: (sel.feather || 0) * fk,
      ops: sel.ops.map((o) => {
        if (o.kind === "poly") { const pts = []; for (let i = 0; i + 1 < o.pts.length; i += 2) { const p = affPt(A, o.pts[i], o.pts[i + 1]); pts.push(r(p[0]), r(p[1])); } return { mode: o.mode, kind: "poly", pts }; }
        if (o.kind === "mask") return { mode: o.mode, kind: "mask", src: o.src, m: affMul(A, o.m) };
        return { mode: o.mode, kind: "sel", sel: mapSel(o.sel, A, fk, dec) };
      }),
    };
  }
  /** Every source a document uses: photo layers and the colour-range masks inside selections, clips and layer masks. */
  function srcRefs(doc, out = new Set()) {
    const walk = (v, depth) => {
      if (!v || typeof v !== "object" || depth > 40) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
      if (typeof v.src === "string" && (v.kind === "mask" || v.type === "image")) out.add(v.src);
      if (v.type === "image" && v.slot && typeof v.slot.orig === "string") out.add(v.slot.orig); // a framed photo's original
      for (const k in v) if (k !== "src" && v[k] && typeof v[k] === "object") walk(v[k], depth + 1);
    };
    walk(doc && doc.layers, 0);
    walk(doc && doc.selection, 0);
    return out;
  }
  const selEmpty = (sel) => !sel || !sel.ops || (!sel.ops.length && !sel.inv);
  function ellipsePts(x0, y0, x1, y1) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    const n = clamp(Math.round(Math.sqrt(rx + ry) * 6), 24, 160), pts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push(+(cx + rx * Math.cos(a)).toFixed(2), +(cy + ry * Math.sin(a)).toFixed(2)); }
    return pts;
  }
  const rectPts = (x0, y0, x1, y1) => { const a = Math.min(x0, x1), b = Math.min(y0, y1), c = Math.max(x0, x1), d = Math.max(y0, y1); return [a, b, c, b, c, d, a, d].map((v) => +v.toFixed(2)); };
  /** Blur the alpha of a canvas by a Gaussian of sd r pixels (canvas filter where there is one, box blurs otherwise). */
  function blurCanvas(c, r) {
    if (r < 0.3) return c;
    const out = newCanvas(c.width, c.height), x = out.getContext("2d");
    if (hasCtxFilter) { x.filter = `blur(${r.toFixed(2)}px)`; x.drawImage(c, 0, 0); x.filter = "none"; return out; }
    const sx = c.getContext("2d", { willReadFrequently: true }), img = sx.getImageData(0, 0, c.width, c.height);
    const a = new Float32Array(c.width * c.height);
    for (let i = 0; i < a.length; i++) a[i] = img.data[i * 4 + 3];
    blur1(a, c.width, c.height, r);
    for (let i = 0; i < a.length; i++) img.data[i * 4 + 3] = a[i];
    x.putImageData(img, 0, 0);
    return out;
  }
  /** Render a selection into a W × H alpha canvas; (kx, ky) take selection units to canvas pixels. */
  function renderSel(sel, W, H, kx, ky, getMask) {
    const c = newCanvas(W, H), x = c.getContext("2d");
    if (!sel) return c;
    x.fillStyle = "#ffffff";
    for (const o of sel.ops || []) {
      x.save();
      x.globalCompositeOperation = o.mode === "sub" ? "destination-out" : o.mode === "int" ? "destination-in" : "source-over";
      if (o.kind === "poly") {
        x.setTransform(kx, 0, 0, ky, 0, 0);
        x.beginPath();
        for (let i = 0; i + 1 < o.pts.length; i += 2) (i ? x.lineTo(o.pts[i], o.pts[i + 1]) : x.moveTo(o.pts[i], o.pts[i + 1]));
        x.closePath();
        x.fill();
      } else if (o.kind === "mask") {
        const img = getMask && getMask(o.src);
        const m = o.m;
        if (img) { x.setTransform(kx * m[0], ky * m[1], kx * m[2], ky * m[3], kx * m[4], ky * m[5]); x.imageSmoothingEnabled = true; x.drawImage(img, 0, 0, 1, 1); }
        else if (o.mode === "int") x.clearRect(0, 0, W, H);
      } else if (o.kind === "sel") {
        x.drawImage(renderSel(o.sel, W, H, kx, ky, getMask), 0, 0);
      }
      x.restore();
    }
    if (sel.inv) { x.globalCompositeOperation = "xor"; x.fillRect(0, 0, W, H); x.globalCompositeOperation = "source-over"; }
    if (sel.feather > 0) return blurCanvas(c, sel.feather * kx);
    return c;
  }
  /** Separable box blur (three passes ≈ Gaussian of sd r) of a single-channel float image, in place. */
  function blur1(a, w, hh, sd) {
    const r = Math.max(1, Math.round(sd * 0.9));
    const t = new Float32Array(a.length);
    const pass = (src, dst, n, m, step, stride) => {
      // n lines of m samples; sample j of line i at i * stride + j * step.
      const inv = 1 / (2 * r + 1);
      for (let i = 0; i < n; i++) {
        const base = i * stride;
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += src[base + clamp(k, 0, m - 1) * step];
        for (let j = 0; j < m; j++) {
          dst[base + j * step] = acc * inv;
          acc += src[base + Math.min(m - 1, j + r + 1) * step] - src[base + Math.max(0, j - r) * step];
        }
      }
    };
    for (let k = 0; k < 3; k++) { pass(a, t, hh, w, 1, w); pass(t, a, w, hh, w, 1); }
  }
  /** One painting operation into context x of a W × H content canvas. mask: x is a layer mask (alpha = shown): paint
   *  reveals, op.hide hides, and a gradient replaces the mask in its area. */
  function drawOp(x, op, W, H, getMask, mask) {
    const t = op.tool;
    const erase = t === "eraser" || t === "clear" || (mask && op.hide && t !== "gradient");
    if (!op.clip && (t === "brush" || t === "highlighter" || t === "eraser") && !mask) { drawStroke(x, op, W, H); return; }
    const c = newCanvas(W, H), cx = c.getContext("2d");
    const col = mask || erase ? "#ffffff" : op.color || "#000000";
    if (t === "brush" || t === "highlighter" || t === "eraser") drawStroke(cx, { ...op, tool: t === "eraser" ? "brush" : t, color: col, opacity: t === "eraser" ? 1 : op.opacity }, W, H);
    else if (t === "fill" || t === "clear") { cx.globalAlpha = t === "clear" ? 1 : op.opacity == null ? 1 : op.opacity; cx.fillStyle = col; cx.fillRect(0, 0, W, H); cx.globalAlpha = 1; }
    else if (t === "gradient") {
      const [ax, ay] = [op.a[0] * W, op.a[1] * H], [bx, by] = [op.b[0] * W, op.b[1] * H];
      const g = op.kind === "radial" ? cx.createRadialGradient(ax, ay, 0, ax, ay, Math.max(1, Math.hypot(bx - ax, by - ay))) : cx.createLinearGradient(ax, ay, bx, by);
      if (mask) { g.addColorStop(0, op.hide ? "rgba(255,255,255,0)" : "#ffffff"); g.addColorStop(1, op.hide ? "#ffffff" : "rgba(255,255,255,0)"); }
      else { g.addColorStop(0, op.c1 || "#000000"); g.addColorStop(1, op.c2 ? op.c2 : rgba(op.c1 || "#000000", 0)); }
      cx.globalAlpha = mask ? 1 : op.opacity == null ? 1 : op.opacity;
      cx.fillStyle = g; cx.fillRect(0, 0, W, H); cx.globalAlpha = 1;
    } else return;
    let region = null;
    if (op.clip) {
      region = renderSel(op.clip, W, H, W, H, getMask);
      cx.globalCompositeOperation = "destination-in"; cx.drawImage(region, 0, 0); cx.globalCompositeOperation = "source-over";
    }
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    if (mask && t === "gradient") {
      // A mask gradient replaces the mask where it is drawn.
      x.globalCompositeOperation = "destination-out";
      if (region) x.drawImage(region, 0, 0); else x.fillRect(0, 0, W, H);
    }
    x.globalCompositeOperation = erase ? "destination-out" : "source-over";
    x.drawImage(c, 0, 0);
    x.restore();
  }
  /** A layer mask as a W × H canvas over the layer's box (alpha = shown). */
  function renderLayerMask(lm, W, H, getMask, live) {
    const c = newCanvas(W, H), x = c.getContext("2d");
    if (lm.fill !== 0) { x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H); }
    for (const op of lm.ops || []) drawOp(x, op, W, H, getMask, true);
    if (live) drawOp(x, live, W, H, getMask, true);
    if (lm.inv) { x.globalCompositeOperation = "xor"; x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H); x.globalCompositeOperation = "source-over"; }
    return c;
  }
  const maskOn = (L) => Boolean(L && L.lmask && L.lmask.on !== false);
  /** r ({ img, mx, my }: content covering the box grown by mx, my) with the layer mask applied. Outside the box the mask
   *  is its base (shown or hidden). */
  function applyLayerMask(L, r, getMask, maskCanvasFor) {
    const iw = r.img.width, ih = r.img.height;
    const kx = iw / (L.w + 2 * r.mx), ky = ih / (L.h + 2 * r.my);
    const bw = Math.max(1, Math.round(L.w * kx)), bh = Math.max(1, Math.round(L.h * ky));
    const bx = Math.round(r.mx * kx), by = Math.round(r.my * ky);
    const M = maskCanvasFor ? maskCanvasFor(bw, bh) : renderLayerMask(L.lmask, bw, bh, getMask);
    const out = newCanvas(iw, ih), x = out.getContext("2d");
    x.drawImage(r.img, 0, 0);
    x.globalCompositeOperation = "destination-in";
    if (r.mx || r.my) {
      const full = newCanvas(iw, ih), fx = full.getContext("2d");
      if ((L.lmask.fill !== 0) !== Boolean(L.lmask.inv)) { fx.fillStyle = "#ffffff"; fx.fillRect(0, 0, iw, ih); fx.clearRect(bx, by, bw, bh); }
      fx.drawImage(M, bx, by, bw, bh);
      x.drawImage(full, 0, 0);
    } else x.drawImage(M, 0, 0, iw, ih);
    return { img: out, mx: r.mx, my: r.my };
  }

  /* ---------------------------------------------------------------- retouching (clone, heal, spot heal, dodge, burn, sharpen, blur)
     Operations on a photo layer's own pixels, in box units, applied in order to the layer's content canvas before its
     adjustments. Radii scale with the canvas, so the preview and the full-size export agree. */
  function strokeBox(op, W, H, pad) {
    const p = op.pts;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < p.length; i += 2) { x0 = Math.min(x0, p[i] * W); x1 = Math.max(x1, p[i] * W); y0 = Math.min(y0, p[i + 1] * H); y1 = Math.max(y1, p[i + 1] * H); }
    const r = (op.size * W) / 2 + pad;
    const a = clamp(Math.floor(x0 - r), 0, W), b = clamp(Math.floor(y0 - r), 0, H), c = clamp(Math.ceil(x1 + r), 0, W), d = clamp(Math.ceil(y1 + r), 0, H);
    return { x0: a, y0: b, w: c - a, h: d - b };
  }
  function strokeMaskData(op, W, H, B, getMask) {
    const m = newCanvas(B.w, B.h), mx = m.getContext("2d", { willReadFrequently: true });
    mx.translate(-B.x0, -B.y0);
    drawStroke(mx, { pts: op.pts, size: op.size, hard: op.hard == null ? 0.6 : op.hard, opacity: 1, tool: "brush", color: "#ffffff" }, W, H);
    mx.setTransform(1, 0, 0, 1, 0, 0);
    if (op.clip) { mx.globalCompositeOperation = "destination-in"; mx.drawImage(renderSel(op.clip, W, H, W, H, getMask), -B.x0, -B.y0); }
    return mx.getImageData(0, 0, B.w, B.h).data;
  }
  function applyRetouch(c, op, getMask) {
    const W = c.width, H = c.height;
    const rpx = Math.max(1, (op.size * W) / 2);
    const amt = clamp(op.amt == null ? 0.5 : op.amt, 0, 1);
    const sigma = op.tool === "heal" || op.tool === "spot" ? Math.max(2, rpx * 0.6) : op.tool === "blur" ? Math.max(1, rpx * 0.25) : op.tool === "sharpen" ? Math.max(0.8, W * 0.0012) : 0;
    const B = strokeBox(op, W, H, Math.ceil(sigma * 3) + 2);
    if (B.w < 1 || B.h < 1) return;
    const x = c.getContext("2d", { willReadFrequently: true });
    const M = strokeMaskData(op, W, H, B, getMask);
    const D = x.getImageData(B.x0, B.y0, B.w, B.h), d = D.data, n = B.w * B.h;
    if (op.tool === "clone" || op.tool === "heal" || op.tool === "spot") {
      const ox = Math.round(op.off[0] * W), oy = Math.round(op.off[1] * H);
      const t = newCanvas(B.w, B.h), tx = t.getContext("2d", { willReadFrequently: true });
      tx.drawImage(c, -(B.x0 + ox), -(B.y0 + oy));
      const S = tx.getImageData(0, 0, B.w, B.h).data;
      const op1 = op.tool === "clone" ? amt : 1;
      if (op.tool === "clone") {
        for (let i = 0; i < n; i++) {
          const j = i * 4, a = (M[j + 3] / 255) * op1 * (S[j + 3] / 255);
          if (a <= 0) continue;
          for (let k = 0; k < 4; k++) d[j + k] = d[j + k] + (S[j + k] - d[j + k]) * a;
        }
      } else {
        // Healing: the source's texture, with the target's colour and light. The difference target − source is known around
        // the stroke; it is spread smoothly inside (normalised convolution) and added to the source.
        const wgt = new Float32Array(n), dr = new Float32Array(n), dg = new Float32Array(n), db = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const j = i * 4;
          if (M[j + 3] < 6 && S[j + 3] > 0) { wgt[i] = 1; dr[i] = d[j] - S[j]; dg[i] = d[j + 1] - S[j + 1]; db[i] = d[j + 2] - S[j + 2]; }
        }
        blur1(wgt, B.w, B.h, sigma); blur1(dr, B.w, B.h, sigma); blur1(dg, B.w, B.h, sigma); blur1(db, B.w, B.h, sigma);
        for (let i = 0; i < n; i++) {
          const j = i * 4, a = (M[j + 3] / 255) * (S[j + 3] > 0 ? 1 : 0);
          if (a <= 0) continue;
          const w2 = wgt[i] > 1e-4 ? 1 / wgt[i] : 0;
          const nr = S[j] + dr[i] * w2, ng = S[j + 1] + dg[i] * w2, nb = S[j + 2] + db[i] * w2;
          d[j] += (nr - d[j]) * a; d[j + 1] += (ng - d[j + 1]) * a; d[j + 2] += (nb - d[j + 2]) * a;
        }
      }
    } else if (op.tool === "dodge" || op.tool === "burn") {
      for (let i = 0; i < n; i++) {
        const j = i * 4, m = (M[j + 3] / 255) * amt;
        if (m <= 0) continue;
        const g = op.tool === "dodge" ? 1 / (1 + m * 1.4) : 1 + m * 1.4;
        for (let k = 0; k < 3; k++) d[j + k] = 255 * Math.pow(d[j + k] / 255, g);
      }
    } else if (op.tool === "blur" || op.tool === "sharpen") {
      const ch = [0, 1, 2].map((k) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + k]; blur1(a, B.w, B.h, sigma); return a; });
      for (let i = 0; i < n; i++) {
        const j = i * 4, m = (M[j + 3] / 255) * amt;
        if (m <= 0) continue;
        for (let k = 0; k < 3; k++) d[j + k] = op.tool === "blur" ? d[j + k] + (ch[k][i] - d[j + k]) * m : d[j + k] + (d[j + k] - ch[k][i]) * m * 1.6;
      }
    }
    x.putImageData(D, B.x0, B.y0);
  }
  /** Draw img (its box grown by mx, my) through the layer's perspective: a mesh of small affine triangles. The context's
   *  transform is the layer's local frame (centre at 0). */
  function drawPersp(x, img, L, mx, my) {
    const Hm = homography(perspQuad(L));
    const N = 14, iw = img.width, ih = img.height;
    const u0 = -mx / L.w, v0 = -my / L.h, u1 = 1 + mx / L.w, v1 = 1 + my / L.h;
    const P = (i, j) => { const u = u0 + ((u1 - u0) * i) / N, v = v0 + ((v1 - v0) * j) / N; const p = homPt(Hm, u, v); return [(p[0] - 0.5) * L.w, (p[1] - 0.5) * L.h]; };
    const T = (i, j) => [(iw * i) / N, (ih * j) / N];
    const grid = [];
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) grid.push(P(i, j));
    const G = (i, j) => grid[j * (N + 1) + i];
    const m = x.getTransform(), px = 0.7 / Math.max(1e-6, Math.hypot(m.a, m.b)); // about 0.7 output pixels, to hide seams
    const tri = (d0, d1, d2, s0, s1, s2) => {
      const cx = (d0[0] + d1[0] + d2[0]) / 3, cy = (d0[1] + d1[1] + d2[1]) / 3;
      const grow = (p) => { const dx = p[0] - cx, dy = p[1] - cy, l = Math.hypot(dx, dy) || 1; return [p[0] + (dx / l) * px, p[1] + (dy / l) * px]; };
      const [e0, e1, e2] = [grow(d0), grow(d1), grow(d2)];
      // affine s → d
      const sx1 = s1[0] - s0[0], sy1 = s1[1] - s0[1], sx2 = s2[0] - s0[0], sy2 = s2[1] - s0[1];
      const det = sx1 * sy2 - sx2 * sy1;
      if (Math.abs(det) < 1e-9) return;
      const dx1 = d1[0] - d0[0], dy1 = d1[1] - d0[1], dx2 = d2[0] - d0[0], dy2 = d2[1] - d0[1];
      const a = (dx1 * sy2 - dx2 * sy1) / det, c = (dx2 * sx1 - dx1 * sx2) / det;
      const b = (dy1 * sy2 - dy2 * sy1) / det, d = (dy2 * sx1 - dy1 * sx2) / det;
      const e = d0[0] - a * s0[0] - c * s0[1], f = d0[1] - b * s0[0] - d * s0[1];
      x.save();
      x.beginPath(); x.moveTo(e0[0], e0[1]); x.lineTo(e1[0], e1[1]); x.lineTo(e2[0], e2[1]); x.closePath(); x.clip();
      x.transform(a, b, c, d, e, f);
      x.drawImage(img, 0, 0);
      x.restore();
    };
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      tri(G(i, j), G(i + 1, j), G(i + 1, j + 1), T(i, j), T(i + 1, j), T(i + 1, j + 1));
      tri(G(i, j), G(i + 1, j + 1), G(i, j + 1), T(i, j), T(i + 1, j + 1), T(i, j + 1));
    }
  }
  function bboxOf(L) {
    const p = boxCorners(L);
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    return { l, r, t, b, cx: (l + r) / 2, cy: (t + b) / 2 };
  }

  /* Text */
  const textFont = (L, size) => `${L.italic ? "italic " : ""}${L.weight || 400} ${size}px ${fontStack(L.font)}`;
  function lineWidth(t, sp) {
    if (!sp) return mctx.measureText(t).width;
    const chars = [...t];
    let w = 0;
    for (const ch of chars) w += mctx.measureText(ch).width;
    return w + sp * Math.max(0, chars.length - 1);
  }
  const textOf = (L) => { const t = String(L.text == null ? "" : L.text); return L.caps ? t.toUpperCase() : t; };
  const curveOf = (L) => clamp(Number(L.curve) || 0, -100, 100);
  /** Wrap width of a text layer's lines (document px), or 0 when the box fits the text. */
  const wrapOf = (L) => (Number(L.wrap) > 0 ? clamp(Number(L.wrap), Math.max(1, L.size * 0.6), 100000) : 0);
  /** Break paragraphs into lines no wider than W (mctx.font must be set): at spaces, and inside words longer than W. */
  function wrapLines(paras, W, sp) {
    const out = [];
    for (const para of paras) {
      if (!para) { out.push(""); continue; }
      let cur = "";
      for (const tok of para.split(/(\s+)/)) {
        if (!tok) continue;
        const test = cur + tok;
        if (!cur || lineWidth(test.trimEnd(), sp) <= W) {
          if (cur || !/^\s+$/.test(tok)) cur = test;
        } else {
          out.push(cur.trimEnd());
          cur = /^\s+$/.test(tok) ? "" : tok;
        }
        // A single word wider than the box: break it between letters (trailing spaces never count).
        while (cur && lineWidth(cur.trimEnd(), sp) > W && [...cur.trimEnd()].length > 1) {
          const ch = [...cur.trimEnd()];
          let n = 1;
          while (n < ch.length && lineWidth(ch.slice(0, n + 1).join(""), sp) <= W) n++;
          out.push(ch.slice(0, n).join(""));
          cur = ch.slice(n).join("");
        }
      }
      out.push(cur.trimEnd());
    }
    return out;
  }
  /** Layout of a text layer. With a curve, lines follow concentric arcs and each glyph has its own place and angle
   *  (glyphs: [{ t, x, y, rot }] around the arc centre, which sits at ox, oy in the box). flat ignores the curve. */
  function textMetrics(L, flat) {
    mctx.font = textFont(L, L.size);
    const sp = ((L.letterSpacing || 0) * L.size) / 100;
    const wrapW = wrapOf(L);
    const lines = wrapW ? wrapLines(textOf(L).split("\n"), wrapW, sp) : textOf(L).split("\n");
    const widths = lines.map((t) => lineWidth(t, sp));
    const lh = L.size * (L.lineHeight || 1.2);
    const pad = L.bg && L.bg.on ? L.size * 0.45 : L.size * 0.08;
    const maxW = wrapW || Math.max(L.size * 0.6, ...widths);
    const cv = flat ? 0 : curveOf(L);
    if (Math.abs(cv) < 0.5) return { lines, widths, lh, pad, sp, w: maxW + pad * 2, h: Math.max(1, lines.length) * lh + pad * 2 };
    const up = cv > 0, n = lines.length;
    const R = Math.max(lh * 0.6, maxW / ((Math.abs(cv) / 100) * Math.PI * 2 * 0.96));
    const glyphs = [], arcs = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    lines.forEach((t, i) => {
      const Ri = Math.max(lh * 0.5, up ? R + ((n - 1) / 2 - i) * lh : R + (i - (n - 1) / 2) * lh);
      const lw = widths[i];
      let s = L.align === "left" ? -maxW / 2 : L.align === "right" ? maxW / 2 - lw : -lw / 2;
      arcs.push({ R: Ri, a0: s / Ri, a1: (s + lw) / Ri });
      for (const ch of t) {
        const cw = mctx.measureText(ch).width;
        const phi = (s + cw / 2) / Ri;
        const gx = Ri * Math.sin(phi), gy = up ? -Ri * Math.cos(phi) : Ri * Math.cos(phi), rot = up ? phi : -phi;
        glyphs.push({ t: ch, x: gx, y: gy, rot });
        const c = Math.cos(rot), sn = Math.sin(rot);
        for (const [u, v] of [[-cw / 2, -lh / 2], [cw / 2, -lh / 2], [cw / 2, lh / 2], [-cw / 2, lh / 2]]) {
          const px = gx + u * c - v * sn, py = gy + u * sn + v * c;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
        s += cw + sp;
      }
    });
    if (!glyphs.length) { x0 = -L.size * 0.3; x1 = L.size * 0.3; y0 = -lh / 2; y1 = lh / 2; }
    return { lines, widths, lh, pad, sp, curve: { up, glyphs, arcs }, ox: pad - x0, oy: pad - y0, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
  }
  function fitText(L) { const m = textMetrics(L); L.w = m.w; L.h = m.h; return m; }
  function textMargin(L) {
    let m = 2;
    if (L.stroke && (L.stroke.on || L.hollow)) m += Math.max(L.stroke.width, L.hollow ? L.size * 0.03 : 0);
    if (L.shadow && L.shadow.on) m += L.shadow.blur * 1.5 + Math.max(Math.abs(L.shadow.x), Math.abs(L.shadow.y));
    return m;
  }
  function renderText(L, s) {
    const M = textMetrics(L);
    const m = textMargin(L);
    const c = newCanvas((M.w + 2 * m) * s, (M.h + 2 * m) * s);
    const x = c.getContext("2d");
    const kx = c.width / (M.w + 2 * m), ky = c.height / (M.h + 2 * m);
    x.scale(kx, ky);
    x.translate(m, m);
    const sh = L.shadow && L.shadow.on ? L.shadow : null;
    const shadowOn = (far = 0) => {
      if (!sh) return;
      x.shadowColor = rgba(sh.color, sh.opacity == null ? 0.5 : sh.opacity);
      x.shadowBlur = sh.blur * kx;
      x.shadowOffsetX = (sh.x + far) * kx;
      x.shadowOffsetY = sh.y * ky;
    };
    const shadowOff = () => { x.shadowColor = "transparent"; x.shadowBlur = 0; x.shadowOffsetX = 0; x.shadowOffsetY = 0; };
    if (L.bg && L.bg.on) {
      shadowOn();
      x.fillStyle = rgba(L.bg.color, L.bg.opacity == null ? 1 : L.bg.opacity);
      roundRectPath(x, 0, 0, M.w, M.h, (Math.min(M.w, M.h) / 2) * ((L.bg.radius == null ? 40 : L.bg.radius) / 100));
      x.fill();
      shadowOff();
    }
    x.font = textFont(L, L.size);
    x.textBaseline = "middle";
    x.lineJoin = "round";
    x.miterLimit = 2;
    mctx.font = x.font;
    const C = M.curve;
    // Decoration lines (underline, strike-through): straight per line, or arcs along a curve.
    const deco = L.deco === "underline" ? 0.36 : L.deco === "strike" ? 0.04 : null;
    const decoPath = () => {
      x.beginPath();
      if (C) {
        for (const a of C.arcs) {
          if (a.a1 <= a.a0) continue;
          if (C.up) x.arc(M.ox, M.oy, Math.max(1, a.R - deco * L.size), a.a0 - Math.PI / 2, a.a1 - Math.PI / 2);
          else x.arc(M.ox, M.oy, a.R + deco * L.size, Math.PI / 2 - a.a0, Math.PI / 2 - a.a1, true);
        }
      } else {
        M.lines.forEach((t, i) => {
          const lw = M.widths[i];
          if (!lw) return;
          const y = M.pad + i * M.lh + M.lh / 2 + deco * L.size;
          const x0 = L.align === "center" ? (M.w - lw) / 2 : L.align === "right" ? M.w - M.pad - lw : M.pad;
          x.moveTo(x0, y); x.lineTo(x0 + lw, y);
        });
      }
    };
    const each = (fn) => {
      if (C) {
        x.textAlign = "center";
        for (const g of C.glyphs) { x.save(); x.translate(M.ox + g.x, M.oy + g.y); x.rotate(g.rot); fn(g.t, 0, 0); x.restore(); }
        return;
      }
      x.textAlign = "left";
      M.lines.forEach((t, i) => {
        const lw = M.widths[i];
        const y = M.pad + i * M.lh + M.lh / 2;
        const x0 = L.align === "center" ? (M.w - lw) / 2 : L.align === "right" ? M.w - M.pad - lw : M.pad;
        if (!M.sp) { fn(t, x0, y); return; }
        let xx = x0;
        for (const ch of t) { fn(ch, xx, y); xx += mctx.measureText(ch).width + M.sp; }
      });
    };
    const decoW = Math.max(1, L.size * 0.06);
    const fillAll = (dx = 0) => {
      each((t, a, b) => x.fillText(t, a + dx, b));
      if (deco != null) { x.save(); x.translate(dx, 0); x.lineWidth = decoW; x.lineCap = "butt"; x.strokeStyle = x.fillStyle; decoPath(); x.stroke(); x.restore(); }
    };
    const strokeW = L.hollow ? Math.max(L.stroke && L.stroke.on ? L.stroke.width : 0, L.size * 0.03) : L.stroke && L.stroke.on ? L.stroke.width : 0;
    const strokeC = L.hollow ? (L.stroke && L.stroke.on ? L.stroke.color : L.color) : L.stroke && L.stroke.color;
    if (L.hollow) {
      // Hollow letters: only an outline; a shadow is cast by the filled letters, so "Splice" reads as a solid offset copy.
      if (sh && !(L.bg && L.bg.on)) { const far = M.w + m * 4 + 64; shadowOn(far); x.fillStyle = "#000000"; fillAll(-far); shadowOff(); }
      x.strokeStyle = strokeC;
      x.lineWidth = strokeW;
      each((t, a, b) => x.strokeText(t, a, b));
      if (deco != null) { x.lineWidth = decoW; x.lineCap = "butt"; decoPath(); x.stroke(); }
      return { img: c, mx: m, my: m };
    }
    if (!(L.bg && L.bg.on)) shadowOn();
    if (strokeW > 0) {
      x.strokeStyle = strokeC;
      x.lineWidth = strokeW * 2;
      each((t, a, b) => x.strokeText(t, a, b));
      if (deco != null) { x.lineWidth = decoW + strokeW * 2; x.lineCap = "butt"; decoPath(); x.stroke(); }
      shadowOff();
    }
    x.fillStyle = L.color;
    fillAll();
    return { img: c, mx: m, my: m };
  }

  /* Shapes */
  const arrowHead = (L) => Math.max(L.stroke.width * 3.2, 14);
  function shapeMargin(L) {
    const sw = L.stroke && (L.stroke.on || isLine(L)) ? L.stroke.width : 0;
    return sw / 2 + 2 + (L.kind === "arrow" ? arrowHead(L) * 0.7 : 0);
  }
  /** Corner points of the polygon-like shapes, scaled to fill the w × hh box. */
  function shapePoints(L, w, hh) {
    let pts;
    if (L.kind === "triangle") pts = [[0.5, 0], [1, 1], [0, 1]];
    else {
      const star = L.kind === "star";
      const n = star ? clamp(Math.round(L.points || 5), 3, 24) : clamp(Math.round(L.sides || 6), 3, 24);
      const inner = clamp((L.inner == null ? 45 : L.inner) / 100, 0.05, 0.95);
      const raw = [];
      for (let i = 0; i < (star ? 2 * n : n); i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / (star ? 2 * n : n), r = star && i % 2 ? inner : 1;
        raw.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      const xs = raw.map((p) => p[0]), ys = raw.map((p) => p[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), sw = Math.max(...xs) - x0 || 1, sh = Math.max(...ys) - y0 || 1;
      pts = raw.map(([a, b]) => [(a - x0) / sw, (b - y0) / sh]);
    }
    return pts.map(([a, b]) => [a * w, b * hh]);
  }
  /** A closed path through pts with corners rounded by r (clamped so neighbouring corners never overlap). */
  function roundedPoly(x, pts, r) {
    const n = pts.length;
    x.beginPath();
    if (!(r > 0)) { pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.closePath(); return; }
    const m = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const start = m(pts[n - 1], pts[0]);
    x.moveTo(start[0], start[1]);
    for (let i = 0; i < n; i++) {
      const p = pts[i], prev = pts[(i + n - 1) % n], next = pts[(i + 1) % n];
      const lim = Math.min(Math.hypot(p[0] - prev[0], p[1] - prev[1]), Math.hypot(next[0] - p[0], next[1] - p[1])) / 2;
      // arcTo's radius is the circle's; keep the tangent points inside each half edge.
      const a1 = Math.atan2(prev[1] - p[1], prev[0] - p[0]), a2 = Math.atan2(next[1] - p[1], next[0] - p[0]);
      let ang = Math.abs(a1 - a2); if (ang > Math.PI) ang = 2 * Math.PI - ang;
      const t = Math.tan(ang / 2) || 1;
      x.arcTo(p[0], p[1], next[0], next[1], Math.max(0, Math.min(r, lim * t)));
    }
    x.closePath();
  }
  function shapePath(x, L, w, hh) {
    const r = Math.max(0, L.radius || 0);
    if (L.kind === "ellipse") { x.beginPath(); x.ellipse(w / 2, hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2); return; }
    if (L.kind === "triangle" || L.kind === "polygon" || L.kind === "star") { roundedPoly(x, shapePoints(L, w, hh), r); return; }
    if (L.kind === "heart") {
      x.beginPath();
      const P = (u, v) => [u * w, v * hh];
      x.moveTo(...P(0.5, 0.24));
      x.bezierCurveTo(...P(0.5, 0.06), ...P(0.3, 0), ...P(0.18, 0));
      x.bezierCurveTo(...P(0.06, 0), ...P(0, 0.12), ...P(0, 0.28));
      x.bezierCurveTo(...P(0, 0.56), ...P(0.3, 0.72), ...P(0.5, 1));
      x.bezierCurveTo(...P(0.7, 0.72), ...P(1, 0.56), ...P(1, 0.28));
      x.bezierCurveTo(...P(1, 0.12), ...P(0.94, 0), ...P(0.82, 0));
      x.bezierCurveTo(...P(0.7, 0), ...P(0.5, 0.06), ...P(0.5, 0.24));
      x.closePath();
      return;
    }
    if (L.kind === "bubble") {
      const bh = hh * 0.78;
      const pts = [[0, 0], [w, 0], [w, bh], [w * 0.36, bh], [w * 0.14, hh], [w * 0.2, bh], [0, bh]];
      // Round the body's corners only; the tail keeps its point.
      const rr = Math.min(r, w / 2, bh / 2);
      x.beginPath();
      x.moveTo(rr, 0);
      x.arcTo(w, 0, w, bh, rr); x.arcTo(w, bh, pts[3][0], bh, rr);
      x.lineTo(pts[3][0], bh); x.lineTo(pts[4][0], pts[4][1]); x.lineTo(pts[5][0], bh);
      x.arcTo(0, bh, 0, 0, rr); x.arcTo(0, 0, w, 0, rr);
      x.closePath();
      return;
    }
    roundRectPath(x, 0, 0, w, hh, r);
  }
  function setDash(x, st) {
    const lw = Math.max(0.5, st.width || 1);
    if (st.dash === "dash") { x.setLineDash([lw * 3, lw * 2]); x.lineCap = "butt"; }
    else if (st.dash === "dot") { x.setLineDash([0.001, lw * 2]); x.lineCap = "round"; }
    else x.setLineDash([]);
  }
  function renderShape(L, s) {
    const m = shapeMargin(L);
    const c = newCanvas((L.w + 2 * m) * s, (L.h + 2 * m) * s);
    const x = c.getContext("2d");
    x.scale(c.width / (L.w + 2 * m), c.height / (L.h + 2 * m));
    x.translate(m, m);
    x.lineJoin = "round";
    x.lineCap = "round";
    const w = L.w, hh = L.h;
    if (isLine(L)) {
      x.strokeStyle = L.stroke.color;
      x.fillStyle = L.stroke.color;
      x.lineWidth = L.stroke.width;
      const head = L.kind === "arrow" ? arrowHead(L) : 0;
      x.save();
      setDash(x, L.stroke);
      x.beginPath();
      x.moveTo(0, hh / 2);
      x.lineTo(Math.max(0, w - head * 0.7), hh / 2);
      x.stroke();
      x.restore();
      if (head) {
        x.beginPath();
        x.moveTo(w, hh / 2);
        x.lineTo(w - head, hh / 2 - head * 0.55);
        x.lineTo(w - head * 0.78, hh / 2);
        x.lineTo(w - head, hh / 2 + head * 0.55);
        x.closePath();
        x.fill();
      }
      return { img: c, mx: m, my: m };
    }
    shapePath(x, L, w, hh);
    if (L.fill && L.fill.on) { x.fillStyle = L.fill.color; x.fill(); }
    if (L.stroke && L.stroke.on && L.stroke.width > 0) { x.strokeStyle = L.stroke.color; x.lineWidth = L.stroke.width; setDash(x, L.stroke); x.stroke(); }
    return { img: c, mx: m, my: m };
  }

  /* Freehand strokes. Points and size are normalised to the layer box (0..1, size relative to its width). */
  function drawStroke(x, st, W, H) {
    const p = st.pts;
    const n = Math.floor(p.length / 2);
    if (!n) return;
    const lw = Math.max(0.5, st.size * W);
    const hard = st.tool === "highlighter" ? 1 : st.hard == null ? 1 : st.hard;
    const col = st.tool === "eraser" ? "#000000" : st.color;
    x.save();
    x.globalCompositeOperation = st.tool === "eraser" ? "destination-out" : "source-over";
    x.globalAlpha = st.tool === "highlighter" ? 0.42 : st.opacity == null ? 1 : st.opacity;
    x.lineCap = st.tool === "highlighter" ? "square" : "round";
    x.lineJoin = "round";
    x.strokeStyle = col;
    x.fillStyle = col;
    const width = hard < 0.99 ? lw * (0.35 + 0.65 * hard) : lw;
    if (hard < 0.99) { x.shadowColor = col; x.shadowBlur = lw * (1 - hard) * 0.75; }
    x.lineWidth = width;
    if (n === 1) {
      x.beginPath();
      x.arc(p[0] * W, p[1] * H, width / 2, 0, Math.PI * 2);
      x.fill();
    } else {
      x.beginPath();
      x.moveTo(p[0] * W, p[1] * H);
      for (let i = 1; i < n - 1; i++) {
        const xc = ((p[2 * i] + p[2 * i + 2]) / 2) * W, yc = ((p[2 * i + 1] + p[2 * i + 3]) / 2) * H;
        x.quadraticCurveTo(p[2 * i] * W, p[2 * i + 1] * H, xc, yc);
      }
      x.lineTo(p[2 * n - 2] * W, p[2 * n - 1] * H);
      x.stroke();
    }
    x.restore();
  }

  /* Redaction: blur, pixelate or a solid box over whatever is below it. */
  function applyRedact(x, L, sx, sy) {
    const c = x.canvas;
    const pts = boxCorners(L).map(([a, b]) => [a * sx, b * sy]);
    const path = () => { x.beginPath(); pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.closePath(); };
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.globalCompositeOperation = "source-over";
    if (L.mode === "box") { x.fillStyle = L.color || "#000000"; path(); x.fill(); x.restore(); return; }
    const k = Math.max(2, (L.strength || 16) * Math.max(sx, sy));
    const pad = L.mode === "blur" ? Math.ceil(k * 2) : 0;
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const rx0 = Math.max(0, Math.floor(Math.min(...xs)) - pad), ry0 = Math.max(0, Math.floor(Math.min(...ys)) - pad);
    const rx1 = Math.min(c.width, Math.ceil(Math.max(...xs)) + pad), ry1 = Math.min(c.height, Math.ceil(Math.max(...ys)) + pad);
    const rw = rx1 - rx0, rh = ry1 - ry0;
    if (rw < 1 || rh < 1) { x.restore(); return; }
    const tmp = newCanvas(rw, rh);
    tmp.getContext("2d").drawImage(c, rx0, ry0, rw, rh, 0, 0, rw, rh);
    const out = newCanvas(rw, rh);
    const o = out.getContext("2d");
    if (L.mode === "pixelate") {
      const sw = Math.max(1, Math.ceil(rw / k)), sh = Math.max(1, Math.ceil(rh / k));
      const small = newCanvas(sw, sh);
      const sc = small.getContext("2d");
      if (rw * rh <= 12e6) {
        // A true average of every k × k block, aligned to the top-left of the region (a scaled-down draw only samples a few pixels).
        const src = tmp.getContext("2d").getImageData(0, 0, rw, rh).data;
        const acc = new Float64Array(sw * sh * 4), cnt = new Uint32Array(sw * sh);
        for (let y = 0; y < rh; y++) {
          const row = Math.min(sh - 1, Math.floor(y / k)) * sw;
          for (let x = 0; x < rw; x++) {
            const cell = row + Math.min(sw - 1, Math.floor(x / k)), i = (y * rw + x) * 4, a = src[i + 3], j = cell * 4;
            acc[j] += src[i] * a; acc[j + 1] += src[i + 1] * a; acc[j + 2] += src[i + 2] * a; acc[j + 3] += a; cnt[cell]++;
          }
        }
        const img = sc.createImageData(sw, sh);
        for (let cell = 0; cell < sw * sh; cell++) {
          const j = cell * 4, a = acc[j + 3];
          if (a > 0) { img.data[j] = Math.round(acc[j] / a); img.data[j + 1] = Math.round(acc[j + 1] / a); img.data[j + 2] = Math.round(acc[j + 2] / a); }
          img.data[j + 3] = cnt[cell] ? Math.round(a / cnt[cell]) : 0;
        }
        sc.putImageData(img, 0, 0);
      } else {
        sc.imageSmoothingEnabled = true;
        sc.imageSmoothingQuality = "medium";
        sc.drawImage(tmp, 0, 0, sw, sh);
      }
      o.imageSmoothingEnabled = false;
      o.drawImage(small, 0, 0, sw * k, sh * k);
    } else if (hasCtxFilter) {
      o.drawImage(tmp, 0, 0);
      o.filter = `blur(${(k * 0.6).toFixed(2)}px)`;
      o.drawImage(tmp, 0, 0);
      o.drawImage(out, 0, 0);
      o.filter = "none";
    } else {
      const sw = Math.max(1, Math.round(rw / (k * 0.8))), sh = Math.max(1, Math.round(rh / (k * 0.8)));
      const small = newCanvas(sw, sh);
      const sc = small.getContext("2d");
      sc.imageSmoothingQuality = "high";
      sc.drawImage(tmp, 0, 0, sw, sh);
      o.drawImage(tmp, 0, 0);
      o.imageSmoothingQuality = "high";
      o.drawImage(small, 0, 0, rw, rh);
    }
    path();
    x.clip();
    x.drawImage(out, rx0, ry0);
    x.restore();
  }

  /* Layer effects: drop shadow, outer glow and outline on any picture layer. Sizes are document pixels;
   * L.fx = { shadow: { on, color, opacity, blur, x, y }, glow: { on, color, opacity, size }, stroke: { on, color, opacity, width } }. */
  const fxPart = (L, k) => { const f = L && L.fx && L.fx[k]; return f && f.on ? f : null; };
  const fxOn = (L) => Boolean(L && L.fx && L.type !== "adjust" && L.type !== "redact" && (fxPart(L, "shadow") || fxPart(L, "glow") || (fxPart(L, "stroke") && L.fx.stroke.width > 0)));
  const num0 = (v, lo, hi) => clamp(Number.isFinite(Number(v)) ? Number(v) : 0, lo, hi);
  /** How far (document pixels) the effects reach beyond the layer's own pixels. */
  function fxReach(L) {
    const st = fxPart(L, "stroke"), sh = fxPart(L, "shadow"), gl = fxPart(L, "glow");
    const sw = st ? num0(st.width, 0, 2000) : 0;
    let r = sw;
    if (sh) r = Math.max(r, sw + Math.max(Math.abs(num0(sh.x, -5000, 5000)), Math.abs(num0(sh.y, -5000, 5000))) + num0(sh.blur, 0, 2000) * 1.5);
    if (gl) r = Math.max(r, sw + num0(gl.size, 0, 2000) * 1.5);
    return r;
  }
  /** The layer's pixels drawn onto tx (a canvas covering output pixels offX.., offY..) at full opacity. */
  function paintLayer(tx, L, r, sx, sy, ox, oy, offX, offY) {
    tx.save();
    tx.setTransform(sx, 0, 0, sy, -ox * sx - offX, -oy * sy - offY);
    tx.translate(L.x, L.y);
    tx.rotate(rad(L.rot || 0));
    if (hasSkew(L)) tx.transform(1, skewY(L), skewT(L), 1, 0, 0);
    tx.scale(L.flipX ? -1 : 1, L.flipY ? -1 : 1);
    tx.imageSmoothingEnabled = true;
    tx.imageSmoothingQuality = "high";
    if (hasPersp(L)) drawPersp(tx, r.img, L, r.mx, r.my);
    else tx.drawImage(r.img, -L.w / 2 - r.mx, -L.h / 2 - r.my, L.w + 2 * r.mx, L.h + 2 * r.my);
    tx.restore();
  }
  /** Only the shadow of img (no img itself), offset dx, dy and blurred by blur canvas pixels. */
  function castShadow(x, img, dx, dy, blur, color, alpha) {
    if (!(alpha > 0)) return;
    const far = img.width + Math.abs(dx) + blur * 4 + 64;
    x.save();
    x.shadowColor = rgba(color, clamp(alpha, 0, 1));
    x.shadowBlur = Math.max(0, blur);
    x.shadowOffsetX = dx + far;
    x.shadowOffsetY = dy;
    x.drawImage(img, -far, 0);
    x.restore();
  }
  /** One row or column of the squared Euclidean distance transform (Felzenszwalb and Huttenlocher). */
  function edt1(f, n, d, v, z) {
    let k = 0;
    v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let p = v[k], s = (f[q] + q * q - (f[p] + p * p)) / (2 * (q - p));
      while (s <= z[k] && k > 0) { k--; p = v[k]; s = (f[q] + q * q - (f[p] + p * p)) / (2 * (q - p)); }
      if (s <= z[k]) { v[0] = q; z[1] = 1e20; continue; } // k is 0: q replaces the only parabola
      k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const t = q - v[k]; d[q] = t * t + f[v[k]]; }
  }
  const EDT_AREA = 32e6; // largest region the distance transform takes (a Float32 per pixel, plus the pixels)
  /** The layer's silhouette in one colour, grown by rpx canvas pixels. Narrow outlines copy the silhouette around
   *  small circles; wider ones use a distance transform, which costs the same for any width and has round corners. */
  function outlineOf(src, color, rpx) {
    const w = src.width, hh = src.height;
    if (rpx > 3 && w * hh <= EDT_AREA) {
      const id = src.getContext("2d").getImageData(0, 0, w, hh), a = id.data, n = w * hh;
      const f = new Float32Array(n), INF = 1e20;
      for (let i = 0, j = 3; i < n; i++, j += 4) f[i] = a[j] >= 128 ? 0 : INF;
      const m = Math.max(w, hh), col = new Float64Array(m), out = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
      for (let x = 0; x < w; x++) {
        let any = false;
        for (let y = 0, i = x; y < hh; y++, i += w) { col[y] = f[i]; if (col[y] === 0) any = true; }
        if (!any) continue; // stays "far" all the way down
        edt1(col, hh, out, v, z);
        for (let y = 0, i = x; y < hh; y++, i += w) f[i] = out[y];
      }
      const lim = (rpx + 1) * (rpx + 1);
      for (let y = 0; y < hh; y++) {
        const o = y * w;
        let any = false;
        for (let x = 0; x < w; x++) { col[x] = f[o + x]; if (col[x] < lim) any = true; }
        if (!any) { for (let x = 0; x < w; x++) f[o + x] = INF; continue; }
        edt1(col, w, out, v, z);
        for (let x = 0; x < w; x++) f[o + x] = out[x];
      }
      const [cr, cg, cb] = hexToRgb(color) || [255, 255, 255];
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        const cov = Math.min(1, Math.max(0, rpx + 1 - Math.sqrt(f[i])));
        a[j] = cr; a[j + 1] = cg; a[j + 2] = cb;
        a[j + 3] = Math.max(a[j + 3], Math.round(cov * 255));
      }
      const c = newCanvas(w, hh);
      c.getContext("2d").putImageData(id, 0, 0);
      return c;
    }
    const sil = newCanvas(w, hh), s = sil.getContext("2d");
    s.drawImage(src, 0, 0);
    s.globalCompositeOperation = "source-in";
    s.fillStyle = color;
    s.fillRect(0, 0, sil.width, sil.height);
    const c = newCanvas(w, hh), x = c.getContext("2d");
    x.drawImage(sil, 0, 0);
    const rings = rpx <= 2 ? 1 : Math.min(5, Math.ceil(rpx / 3));
    for (let k = 1; k <= rings; k++) {
      const rr = (rpx * k) / rings, n = clamp(Math.ceil(rr * 1.7), 8, 56);
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; x.drawImage(sil, Math.cos(a) * rr, Math.sin(a) * rr); }
    }
    sil.width = sil.height = 0; // free it now: on a 24 MP photo every full-size canvas is about 100 MB
    return c;
  }
  const FX_AREA = 64e6; // largest effect canvas (output pixels); past that the layer is drawn plain
  /** Draw a layer with its effects into x. Returns false when it cannot (the caller then draws it plain). */
  const fxImgIds = new WeakMap();
  let fxImgSeq = 0;
  const fxImgId = (im) => { let v = fxImgIds.get(im); if (!v) { v = ++fxImgSeq; fxImgIds.set(im, v); } return v; };
  function fxBlit(x, L, g, gx0, gy0, q = 1) {
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = clamp(L.opacity == null ? 1 : L.opacity, 0, 1);
    x.globalCompositeOperation = L.blend || "source-over";
    if (q === 1) x.drawImage(g, gx0, gy0);
    else { x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "low"; x.drawImage(g, gx0 / q, gy0 / q, g.width / q, g.height / q); }
    x.restore();
  }
  /** Draw a layer with its effects into x. Returns false when it cannot (the caller then draws it plain).
   *  fc (optional, the live preview's): layer key → the finished effect picture, so moving a layer only redraws it.
   *  q < 1 draws a quicker draft at that fraction of the resolution (while an effect slider is being dragged). */
  function drawWithFx(x, L, r, sx0, sy0, ox, oy, fc, q = 1) {
    const c = x.canvas;
    if (!(q > 0 && q < 1)) q = 1;
    if (q !== 1) { // small effects are quick at full quality: draft only big ones
      const bb = bboxOf(L), rr = fxReach(L) * Math.max(sx0, sy0) * 2;
      if (((bb.r - bb.l) * sx0 + rr) * ((bb.b - bb.t) * sy0 + rr) < 1e6) q = 1;
    }
    const sx = sx0 * q, sy = sy0 * q, k = Math.max(sx, sy), cw = c.width * q, ch = c.height * q;
    if (q !== 1) fc = null;
    const reach = Math.ceil(fxReach(L) * k) + 4;
    const b = bboxOf(L), mm = Math.max(r.mx || 0, r.my || 0) * 1.5;
    const ux0 = Math.floor((b.l - mm - ox) * sx) - reach, uy0 = Math.floor((b.t - mm - oy) * sy) - reach;
    const ux1 = Math.ceil((b.r + mm - ox) * sx) + reach, uy1 = Math.ceil((b.b + mm - oy) * sy) + reach;
    const x0 = Math.max(ux0, -reach), y0 = Math.max(uy0, -reach), x1 = Math.min(ux1, Math.ceil(cw) + reach), y1 = Math.min(uy1, Math.ceil(ch) + reach);
    const rw = x1 - x0, rh = y1 - y0;
    if (rw < 1 || rh < 1) return true;
    if (rw * rh > FX_AREA) return false;
    let ckey = null, slot = null;
    if (fc) {
      slot = `${L.id}|${sx}|${sy}|${ox}|${oy}`;
      ckey = JSON.stringify([fxImgId(r.img), r.mx, r.my, L.fx, L.w, L.h, L.rot, L.skx, L.sky, L.flipX, L.flipY, L.persp]);
      const e = fc.get(slot);
      if (e && e.key === ckey) {
        // Same picture, only moved: draw the finished effect at the new place (whole output pixels).
        fxBlit(x, L, e.g, e.x0 + Math.round((L.x - e.lx) * sx), e.y0 + Math.round((L.y - e.ly) * sy));
        return true;
      }
    }
    const lay = newCanvas(rw, rh);
    paintLayer(lay.getContext("2d"), L, r, sx, sy, ox, oy, x0, y0);
    const st = fxPart(L, "stroke"), sh = fxPart(L, "shadow"), gl = fxPart(L, "glow");
    const g = newCanvas(rw, rh), gx = g.getContext("2d");
    let outline = null, body = lay;
    const stA = st && st.opacity != null ? clamp(st.opacity, 0, 1) : 1;
    if (st && st.width > 0) {
      outline = outlineOf(lay, st.color || "#ffffff", num0(st.width, 0, 2000) * k);
      if (stA >= 1) { outline.getContext("2d").drawImage(lay, 0, 0); body = outline; outline = null; } // opaque: the outline canvas becomes the body
      else {
        body = newCanvas(rw, rh);
        const bx = body.getContext("2d");
        bx.drawImage(outline, 0, 0);
        bx.drawImage(lay, 0, 0);
      }
    }
    if (sh) castShadow(gx, body, num0(sh.x, -5000, 5000) * k, num0(sh.y, -5000, 5000) * k, num0(sh.blur, 0, 2000) * k, sh.color || "#000000", sh.opacity == null ? 0.5 : sh.opacity);
    if (gl) {
      const a = gl.opacity == null ? 0.8 : clamp(gl.opacity, 0, 1), sz = num0(gl.size, 0, 2000) * k;
      // Two passes: a wide halo and a tighter, brighter core, as a glow looks in other editors.
      castShadow(gx, body, 0, 0, sz, gl.color || "#ffd166", a);
      castShadow(gx, body, 0, 0, sz * 0.4, gl.color || "#ffd166", a * 0.7);
    }
    if (outline) { gx.globalAlpha = stA; gx.drawImage(outline, 0, 0); gx.globalAlpha = 1; }
    gx.drawImage(body === lay || outline ? lay : body, 0, 0);
    fxBlit(x, L, g, x0, y0, q);
    // Keep it for moves only when nothing was cut off at the canvas edge (a move could bring that part in).
    if (fc && x0 === ux0 && y0 === uy0 && x1 === ux1 && y1 === uy1) {
      fc.delete(slot);
      fc.set(slot, { key: ckey, g, x0, y0, lx: L.x, ly: L.y });
      while (fc.size > 6) fc.delete(fc.keys().next().value);
    } else if (fc) fc.delete(slot);
    return true;
  }

  /** Draw a document into context x: sx, sy are output pixels per document pixel; get(L) returns
   *  { img, mx, my } (the layer's pixels covering its box grown by mx, my) or null. */
  function compose(x, doc, sx, sy, get, o = {}) {
    const c = x.canvas;
    const ox = o.ox || 0, oy = o.oy || 0, fx = o.fx || null;
    const from = o.from || 0, to = o.to == null ? doc.layers.length : o.to;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.globalCompositeOperation = "source-over";
    if (o.clear !== false) {
      x.clearRect(0, 0, c.width, c.height);
      if (doc.bg) { x.fillStyle = doc.bg; x.fillRect(0, 0, c.width, c.height); }
    }
    for (let i = from; i < to; i++) {
      const L = doc.layers[i];
      if (!L.visible || L.id === o.skipId) continue;
      if (L.type === "redact") { applyRedact(x, L, sx, sy); continue; }
      if (L.type === "adjust") {
        if (fx && fx.adjust) drawAdjusted(x, L, fx.adjust(L, c), fx.adjMask ? fx.adjMask(L, c.width, c.height, sx, sy, ox, oy) : null);
        continue;
      }
      let r = get(L);
      if (!r || !r.img) continue;
      if (maskOn(L) && fx && fx.mask) r = fx.mask(L, r) || r;
      // Text and shape pictures are always new canvases when they change, so their effects can be kept for moves.
      if (fxOn(L) && drawWithFx(x, L, r, sx, sy, ox, oy, (L.type === "text" || L.type === "shape") && !maskOn(L) ? o.fxc : null, o.fxq)) continue;
      x.save();
      x.setTransform(sx, 0, 0, sy, -ox * sx, -oy * sy);
      x.translate(L.x, L.y);
      x.rotate(rad(L.rot || 0));
      if (hasSkew(L)) x.transform(1, skewY(L), skewT(L), 1, 0, 0);
      x.scale(L.flipX ? -1 : 1, L.flipY ? -1 : 1);
      x.globalAlpha = clamp(L.opacity == null ? 1 : L.opacity, 0, 1);
      x.globalCompositeOperation = L.blend || "source-over";
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = "high";
      if (hasPersp(L)) {
        // Draw the mesh on its own layer first, so the triangles' overlaps do not show through the opacity or blend mode.
        const t = newCanvas(c.width, c.height), tx = t.getContext("2d");
        tx.setTransform(x.getTransform());
        tx.imageSmoothingQuality = "high";
        drawPersp(tx, r.img, L, r.mx, r.my);
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.drawImage(t, 0, 0);
      } else x.drawImage(r.img, -L.w / 2 - r.mx, -L.h / 2 - r.my, L.w + 2 * r.mx, L.h + 2 * r.my);
      x.restore();
    }
  }
  /** An adjustment layer: `processed` is the picture below with the adjustments applied; mask (canvas size) limits it. */
  function drawAdjusted(x, L, processed, mask) {
    if (!processed) return;
    const c = x.canvas;
    let img = processed;
    if (mask) {
      const t = newCanvas(c.width, c.height), tx = t.getContext("2d");
      tx.drawImage(processed, 0, 0, c.width, c.height);
      tx.globalCompositeOperation = "destination-in";
      tx.drawImage(mask, 0, 0);
      img = t;
    }
    const op = clamp(L.opacity == null ? 1 : L.opacity, 0, 1);
    const normal = !L.blend || L.blend === "source-over";
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = op;
    x.globalCompositeOperation = !mask && op >= 1 && normal ? "copy" : normal ? "source-atop" : L.blend;
    x.drawImage(img, 0, 0, c.width, c.height);
    x.restore();
  }
  /** An adjustment layer's mask in canvas space (W × H, the canvas shows document units × sx, sy from ox, oy). */
  function adjustMaskCanvas(L, W, H, sx, sy, ox, oy, getMask, live) {
    if (!maskOn(L)) return null;
    const bw = Math.max(1, Math.round(L.w * sx)), bh = Math.max(1, Math.round(L.h * sy));
    const M = renderLayerMask(L.lmask, bw, bh, getMask, live);
    const c = newCanvas(W, H), x = c.getContext("2d");
    if ((L.lmask.fill !== 0) !== Boolean(L.lmask.inv)) { x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H); }
    x.setTransform(sx, 0, 0, sy, -ox * sx, -oy * sy);
    x.translate(L.x, L.y);
    x.rotate(rad(L.rot || 0));
    x.scale(L.flipX ? -1 : 1, L.flipY ? -1 : 1);
    x.clearRect(-L.w / 2, -L.h / 2, L.w, L.h);
    x.drawImage(M, -L.w / 2, -L.h / 2, L.w, L.h);
    return c;
  }

  /** A procedural landscape at sunset (no files needed), as a JPEG blob. */
  async function makeSamplePhoto(W = 2400, H = 1600) {
    const c = newCanvas(W, H), x = c.getContext("2d");
    const horizon = H * 0.6;
    let g = x.createLinearGradient(0, 0, 0, horizon);
    g.addColorStop(0, "#1b2f5c"); g.addColorStop(0.38, "#5a5f9c"); g.addColorStop(0.7, "#e7907a"); g.addColorStop(0.9, "#ffc58a"); g.addColorStop(1, "#ffe0a8");
    x.fillStyle = g; x.fillRect(0, 0, W, horizon);
    const sunX = W * 0.64, sunY = horizon - H * 0.07;
    g = x.createRadialGradient(sunX, sunY, 0, sunX, sunY, H * 0.55);
    g.addColorStop(0, "rgba(255,240,200,0.95)"); g.addColorStop(0.12, "rgba(255,214,150,0.55)"); g.addColorStop(1, "rgba(255,180,120,0)");
    x.fillStyle = g; x.fillRect(0, 0, W, horizon);
    x.fillStyle = "#fff6dc"; x.beginPath(); x.arc(sunX, sunY, H * 0.042, 0, Math.PI * 2); x.fill();
    // clouds
    const cloud = (cx, cy, s, a) => {
      for (let i = 0; i < 7; i++) {
        const gx = cx + (i - 3) * s * 0.55, gy = cy + Math.sin(i * 1.7) * s * 0.12;
        const r = s * (0.35 + 0.18 * Math.sin(i * 2.3 + cx));
        const cg = x.createRadialGradient(gx, gy, 0, gx, gy, r);
        cg.addColorStop(0, `rgba(255,214,200,${a})`); cg.addColorStop(1, "rgba(255,214,200,0)");
        x.fillStyle = cg; x.beginPath(); x.ellipse(gx, gy, r * 1.6, r * 0.55, 0, 0, Math.PI * 2); x.fill();
      }
    };
    cloud(W * 0.22, H * 0.2, W * 0.09, 0.35); cloud(W * 0.75, H * 0.14, W * 0.07, 0.28); cloud(W * 0.45, H * 0.33, W * 0.06, 0.3);
    const ridge = (base, amp, seed, top, bottom) => {
      x.beginPath(); x.moveTo(0, horizon + 2);
      for (let i = 0; i <= 240; i++) {
        const t = i / 240;
        const y = base - amp * (0.55 * Math.sin(t * 5.1 + seed) + 0.3 * Math.sin(t * 13.7 + seed * 2.1) + 0.15 * Math.sin(t * 37.3 + seed * 3.7));
        x.lineTo(t * W, Math.min(y, horizon));
      }
      x.lineTo(W, horizon + 2); x.closePath();
      const rg = x.createLinearGradient(0, base - amp, 0, horizon);
      rg.addColorStop(0, top); rg.addColorStop(1, bottom);
      x.fillStyle = rg; x.fill();
    };
    ridge(horizon - H * 0.16, H * 0.09, 1.3, "#9b8db5", "#c7a3a8");
    ridge(horizon - H * 0.09, H * 0.07, 4.2, "#5f5a8a", "#7d6c90");
    ridge(horizon - H * 0.03, H * 0.045, 7.9, "#33375c", "#45466b");
    // water with the sky mirrored in it
    const sky = newCanvas(W, horizon);
    sky.getContext("2d").drawImage(c, 0, 0);
    x.fillStyle = "#2b3358"; x.fillRect(0, horizon, W, H - horizon);
    x.save(); x.globalAlpha = 0.62; x.translate(0, horizon * 2); x.scale(1, -1); x.drawImage(sky, 0, 0); x.restore();
    g = x.createLinearGradient(0, horizon, 0, H);
    g.addColorStop(0, "rgba(30,36,70,0.05)"); g.addColorStop(1, "rgba(16,20,44,0.75)");
    x.fillStyle = g; x.fillRect(0, horizon, W, H - horizon);
    for (let i = 0; i < 160; i++) {
      const t = i / 160, y = horizon + 6 + Math.pow(t, 1.6) * (H - horizon) * 0.55;
      const len = W * (0.02 + 0.1 * ((i * 7919) % 13) / 13), xx = sunX + Math.sin(i * 12.9898) * W * 0.08 * (1 + t * 3) - len / 2;
      x.fillStyle = `rgba(255,220,170,${0.28 * (1 - t)})`;
      x.fillRect(xx, y, len, 1.5 + t * 2.5);
    }
    // foreground shore with pines
    x.beginPath(); x.moveTo(0, H);
    for (let i = 0; i <= 120; i++) { const t = i / 120; x.lineTo(t * W, H * 0.86 - H * 0.07 * Math.pow(Math.max(0, 1 - t * 1.7), 1.5) - H * 0.015 * Math.sin(t * 19)); }
    x.lineTo(W, H); x.closePath();
    x.fillStyle = "#121a26"; x.fill();
    const pine = (px, py, hh) => {
      x.fillStyle = "#0d141e";
      for (let k = 0; k < 5; k++) {
        const y0 = py - hh * (k / 5), wv = hh * 0.32 * (1 - k / 6);
        x.beginPath(); x.moveTo(px, y0 - hh * 0.28); x.lineTo(px - wv, y0); x.lineTo(px + wv, y0); x.closePath(); x.fill();
      }
      x.fillRect(px - hh * 0.02, py - hh * 0.05, hh * 0.04, hh * 0.08);
    };
    [[0.05, 0.84, 0.3], [0.11, 0.85, 0.22], [0.16, 0.86, 0.17], [0.02, 0.88, 0.2], [0.93, 0.88, 0.16], [0.97, 0.87, 0.21]].forEach(([a, b, s]) => pine(a * W, b * H, s * H));
    // film grain
    const img = x.getImageData(0, 0, W, H), d = img.data;
    let seed = 1234567;
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const nn = ((seed >> 8) % 9) - 4;
      d[i] += nn; d[i + 1] += nn; d[i + 2] += nn;
    }
    x.putImageData(img, 0, 0);
    return canvasBlob(c, "image/jpeg", 0.92);
  }

  /* ================================================================ editor constants */
  const TOOLS = [
    { id: "move", label: "Move", key: "V", icon: "move" },
    { id: "select", label: "Select", key: "M", icon: "select" },
    { id: "crop", label: "Crop & rotate", key: "C", icon: "crop" },
    { id: "text", label: "Text", key: "T", icon: "text" },
    { id: "shape", label: "Shapes", key: "U", icon: "shape" },
    { id: "brush", label: "Brush", key: "B", icon: "brush" },
    { id: "eraser", label: "Eraser", key: "E", icon: "eraser" },
    { id: "fill", label: "Gradient & fill", key: "G", icon: "gradient" },
    { id: "retouch", label: "Retouch", key: "J", icon: "heal" },
    { id: "redact", label: "Redact", key: "R", icon: "redact" },
    { id: "picker", label: "Eyedropper", key: "I", icon: "eyedropper" },
    { id: "hand", label: "Hand", key: "H", icon: "hand" },
    { id: "zoom", label: "Zoom", key: "Z", icon: "zoom" },
  ];
  const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t]));
  const TOOL_BY_KEY = Object.fromEntries(TOOLS.map((t) => [t.key, t]));
  // Keys that pick a tool in a given mode (as in other photo editors): L lasso, W magic wand, K paint bucket, S clone, O dodge.
  const KEY_MODES = { M: ["select", "rect"], L: ["select", "lasso"], W: ["select", "wand"], G: ["fill", "gradient"], K: ["fill", "bucket"], J: ["retouch", "spot"], S: ["retouch", "clone"], O: ["retouch", "dodge"] };
  const RETOUCH = [["spot", "Spot heal", "heal"], ["heal", "Heal", "heal"], ["clone", "Clone", "stamp"], ["dodge", "Dodge", "sun"], ["burn", "Burn", "moon"], ["sharpen", "Sharpen", "sharp"], ["blur", "Blur", "drop"]];
  const RETOUCH_NAME = Object.fromEntries(RETOUCH.map((r) => [r[0], r[1]]));
  const TYPE_NAMES = { image: "Photo", text: "Text", shape: "Shape", draw: "Drawing", redact: "Redaction", adjust: "Adjustment" };
  const TYPE_ICONS = { image: "image", text: "textLayer", shape: "shape", draw: "drawLayer", redact: "redactLayer", adjust: "adjLayer" };
  const SHAPE_NAMES = { rect: "Rectangle", ellipse: "Ellipse", triangle: "Triangle", polygon: "Polygon", star: "Star", heart: "Heart", bubble: "Speech bubble", line: "Line", arrow: "Arrow" };
  const SHAPE_KINDS = [["rect", "Rectangle", "rect"], ["ellipse", "Ellipse", "ellipse"], ["triangle", "Triangle", "triangle"], ["polygon", "Polygon", "polygon"], ["star", "Star", "star"], ["heart", "Heart", "heart"], ["bubble", "Speech bubble", "bubble"], ["line", "Line", "line"], ["arrow", "Arrow", "arrow"]];
  const ROUNDABLE = new Set(["rect", "triangle", "polygon", "star", "bubble"]);
  const ACCEPT = "image/*,.tif,.tiff,.qoi,.ico,.bmp,.svg,.avif,.heic,.heif,.webp";
  const LIMIT_SIDE = 16384, LIMIT_AREA = 268e6, HIST_MAX = 80;
  function sizeProblem(w, hh) {
    if (!(w >= 1 && hh >= 1)) return "Width and height must be at least 1 pixel.";
    if (w > LIMIT_SIDE || hh > LIMIT_SIDE) return `Each side can be at most ${LIMIT_SIDE} pixels.`;
    if (w * hh > LIMIT_AREA) return "That is more pixels than a browser canvas can hold.";
    return null;
  }
  const WEIGHTS = [[300, "Light"], [400, "Regular"], [500, "Medium"], [600, "Semibold"], [700, "Bold"], [800, "Extra bold"], [900, "Black"]];
  const NEW_PRESETS = [
    ["Instagram post", 1080, 1080], ["Instagram story", 1080, 1920], ["YouTube thumbnail", 1280, 720], ["A4 at 150 dpi", 1240, 1754],
    ["Instagram portrait", 1080, 1350], ["Full HD", 1920, 1080], ["Open Graph", 1200, 630], ["Letter at 150 dpi", 1275, 1650],
  ];
  const DEFAULTS = {
    brush: { size: 24, hard: 0.85, color: "#ff5a36", opacity: 1, mode: "brush" },
    eraser: { size: 48, hard: 0.7 },
    text: { font: "System", size: 0, weight: 700, italic: false, color: "#ffffff", align: "center", lineHeight: 1.15, letterSpacing: 0, curve: 0, deco: "none", caps: false, hollow: false,
      stroke: { on: false, color: "#000000", width: 4 }, shadow: { on: true, color: "#000000", blur: 14, x: 0, y: 4, opacity: 0.45 },
      bg: { on: false, color: "#111111", radius: 40, opacity: 0.85 } },
    shape: { kind: "rect", fill: { on: true, color: "#f27842" }, stroke: { on: false, color: "#ffffff", width: 6, dash: "solid" }, radius: 16, sides: 6, points: 5, inner: 45 },
    redact: { mode: "pixelate", strength: 18, color: "#000000" },
    select: { mode: "rect", op: "new", tol: 32, contiguous: true },
    fill: { mode: "gradient", kind: "linear", to: "transparent", c2: "#ffffff", opacity: 1, tol: 32, contiguous: true },
    retouch: { mode: "spot", size: 40, hard: 0.5, amt: 0.5 },
    mask: { hide: true },
    bgTol: 40,
    align: "selection", // several layers: align to their own box, or to the canvas
    cut: { size: 24, mode: "keep" }, // background refine strokes: screen pixels, and keep / remove / box
    recent: ["#ffffff", "#000000", "#f27842", "#ffd166", "#06d6a0", "#118ab2", "#ef476f", "#8338ec"],
    exp: { fmt: "png", q: 85, mode: "scale", scale: 100, strip: true, long: 2048, limit: false, maxKB: 500, trim: false },
    view: { rulers: false, guides: true },
  };
  function mergeSettings(def, saved) {
    const out = structuredClone(def);
    if (!saved || typeof saved !== "object") return out;
    for (const k of Object.keys(def)) {
      const v = saved[k];
      if (v == null) continue;
      if (Array.isArray(def[k])) { if (Array.isArray(v)) out[k] = v.filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 12); }
      else if (typeof def[k] === "object") {
        for (const kk of Object.keys(def[k])) {
          if (v[kk] == null) continue;
          out[k][kk] = typeof def[k][kk] === "object" && def[k][kk] ? { ...def[k][kk], ...v[kk] } : v[kk];
        }
      } else if (typeof v === typeof def[k]) out[k] = v;
    }
    return out;
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const pctFmt = (z) => `${z >= 0.1 ? Math.round(z * 100) : (z * 100).toFixed(1)}%`;

  /* ================================================================ the editor */
  EDITORS.image = function openImageEditor(mount, ctx) {
    const offs = [];
    const on = (t, type, fn, o) => { t.addEventListener(type, fn, o); offs.push(() => t.removeEventListener(type, fn, o)); };
    const toast = (t, kind) => { try { if (ctx && typeof ctx.toast === "function") ctx.toast(t, kind); } catch { /* no toasts */ } };
    const coarse = matchMedia("(pointer: coarse)").matches;
    const phoneMq = matchMedia("(max-width: 760px)");
    let alive = true;

    // The selection: one primary layer (S.sel, whose settings the panels show) and any number of others (Shift-click,
    // a marquee, a group). Setting S.sel directly selects that layer alone.
    let selId = null, selMore = [];
    const S = {
      get sel() { return selId; },
      set sel(v) { selId = v || null; selMore = []; },
      doc: null, tool: "move", prevTool: "move", tab: "tool", fit: true, hist: [], hi: -1, crop: null,
      compare: false, compareHold: false, editing: null, editBefore: "", live: null, sheet: false, busy: false,
      pickFor: null, guides: [], hover: null, pointer: null,
      maskEdit: null, cloneSrc: null, cloneOff: null, pickSrc: false, distort: false,
      cut: null, // the layer id whose background cut is being refined (Keep / Remove strokes, a box)
      closed: new Set(), // groups folded up in the Layers panel
      pick: false,       // touch: row taps add to the selection
    };
    const V = { z: 1, x: 0, y: 0 };
    const sources = new Map();
    let set = structuredClone(DEFAULTS);
    let act = null;

    /** dblclick for the mouse, a second tap within 400 ms for touch (phones send dblclick unreliably). */
    const onDouble = (el, fn) => {
      let fired = 0, t = 0, px = 0, py = 0;
      el.addEventListener("dblclick", (e) => { if (performance.now() - fired < 700) return; fired = performance.now(); fn(e); });
      el.addEventListener("pointerup", (e) => {
        if (e.pointerType === "mouse") return;
        const n = performance.now();
        if (n - t < 400 && Math.hypot(e.clientX - px, e.clientY - py) < 28) { t = 0; if (n - fired < 700) return; fired = n; fn(e); } else { t = n; px = e.clientX; py = e.clientY; }
      });
    };

    /* ---------------------------------------------------------- small UI factories */
    const ibtn = (name, label, onClick, o = {}) => h("button", {
      type: "button", class: `ed-image-ib ${o.cls || ""}`, "aria-label": label, title: o.title || label, onClick, ...(o.attrs || {}),
    }, icon(name, o.size || 18), o.text ? h("span", { text: o.text }) : null);
    const tbtn = (text, onClick, o = {}) => h("button", {
      type: "button", class: `ed-image-b ${o.primary ? "ed-image-b--primary" : ""} ${o.cls || ""}`, onClick, title: o.title || null, ...(o.attrs || {}),
    }, o.icon ? icon(o.icon, 16) : null, h("span", { text }));

    /* ---------------------------------------------------------- DOM */
    const fileIn = h("input", { type: "file", accept: ACCEPT, hidden: true, multiple: true });
    let fileMode = "open";
    // The file name is editable; the extension stays and is shown beside it.
    const nameEl = h("input", { class: "ed-image-name", "aria-label": "Image name", spellcheck: "false", value: "" });
    const extEl = h("span", { class: "ed-image-ext" });
    const metaEl = h("span", { class: "ed-image-meta" });
    nameEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); nameEl.blur(); } else if (e.key === "Escape") { e.preventDefault(); updateMeta(); nameEl.blur(); } });
    nameEl.addEventListener("change", () => {
      if (!S.doc) return;
      const v = nameEl.value.replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 120);
      if (!v) { updateMeta(); return; }
      const m = /\.[^.]+$/.exec(S.doc.name || "");
      const next = v + (m ? m[0] : "");
      if (next === S.doc.name) return;
      // A rename is not an edit to undo: every history step keeps the new name.
      S.doc.name = next;
      for (const e of S.hist) e.doc.name = next;
      updateMeta();
      saveSoon();
    });
    const zoomLbl = h("button", { type: "button", class: "ed-image-zoomlbl", title: "Zoom options", "aria-haspopup": "menu", onClick: () => openMenu(zoomLbl, zoomItems()) }, "100%");
    const zoomOutB = ibtn("zoomOut", "Zoom out", () => zoomBy(1 / 1.25), { title: `Zoom out (${MOD}−)`, cls: "ed-image-hide-xs" });
    const zoomInB = ibtn("zoom", "Zoom in", () => zoomBy(1.25), { title: `Zoom in (${MOD}+)`, cls: "ed-image-hide-xs" });
    const compareB = ibtn("compare", "Compare with the original", () => setCompare(!S.compare), { title: "Before / after (hold \\)", attrs: { "aria-pressed": "false" } });
    const topEl = h("header", { class: "ed-image-top" }); // replaced by the shared frame header once the root exists
    const toolBtns = new Map();
    const toolsEl = h("nav", { class: "ed-image-tools", "aria-label": "Tools" }, TOOLS.map((t) => {
      const b = h("button", { type: "button", class: "ed-image-tool", "aria-label": `${t.label} (${t.key})`, title: `${t.label} (${t.key})`, "aria-pressed": "false", onClick: () => setTool(t.id, false, true) }, icon(t.icon, 20));
      toolBtns.set(t.id, b);
      return b;
    }));
    toolBtns.get(S.tool)?.setAttribute("aria-pressed", "true"); // the starting tool shows as chosen
    const canvas = h("canvas", { class: "ed-image-canvas", role: "img", "aria-label": "Image canvas" });
    const sctx = canvas.getContext("2d");
    const textEd = h("textarea", { class: "ed-image-textedit", spellcheck: "false", "aria-label": "Edit text", rows: "1", hidden: true });
    const emptyErr = h("p", { class: "ed-image-err", role: "alert", hidden: true });
    const emptyEl = h("div", { class: "ed-image-empty" },
      h("div", {
        class: "ed-image-drop", role: "button", tabindex: "0", "aria-label": "Open an image",
        onClick: (e) => { if (e.target.closest("button")) return; pick("open"); },
        onKeydown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick("open"); } },
      },
        h("span", { class: "ed-image-drop-ico" }, icon("image", 30)),
        h("h2", { text: "Open a photo" }),
        h("p", { text: `${coarse ? "Choose a photo, or paste one." : "Drop an image here, paste one, or choose a file."} JPEG, PNG, WebP, AVIF, GIF, TIFF, BMP, ICO, QOI and SVG.` }),
        h("div", { class: "ed-image-row ed-image-row--c" },
          tbtn("Choose image", () => pick("open"), { primary: true, icon: "open" }),
          tbtn("Try a sample", () => openSample(), { icon: "sparkle" })),
      ),
      h("div", { class: "ed-image-blank" },
        h("span", { class: "ed-image-lbl", text: "Or start from a design" }),
        h("button", { type: "button", class: "ed-image-tplopen", onClick: () => openStudio("openTemplates") },
          h("span", { class: "ed-image-tplopen-ico" }, icon("template", 22)),
          h("span", {}, h("b", { text: "Browse templates" }), h("small", { text: "Posts, stories, thumbnails, banners, posters, cards and invitations" }))),
        h("span", { class: "ed-image-lbl", text: "Or start with a blank canvas" }),
        h("div", { class: "ed-image-chips" },
          NEW_PRESETS.slice(0, 4).map(([n, w, hh]) => h("button", { type: "button", class: "ed-image-chip", onClick: () => openNewCanvas(n) }, h("b", { text: n }), h("small", { text: `${w} × ${hh}` }))),
          h("button", { type: "button", class: "ed-image-chip", onClick: () => openNewCanvas("custom") }, h("b", { text: "Custom size" }), h("small", { text: "Any size, colour or transparent" })))),
      emptyErr,
      h("p", { class: "ed-image-private", text: "Your images never leave this device." }),
    );
    const cropBar = h("div", { class: "ed-image-floatbar", hidden: true },
      tbtn("Reset", () => { initCrop(); syncPanelSoft(); requestDraw(); }),
      tbtn("Cancel", () => cancelCrop()),
      tbtn("Apply crop", () => applyCrop(), { primary: true, icon: "check", title: "Apply crop (Enter)" }));
    const slotBarB = tbtn("Add your photo", () => { const L = emptySlots()[0]; if (L) pickSlot(L); }, { primary: true, icon: "image" });
    const slotBar = h("div", { class: "ed-image-floatbar ed-image-slotbar", hidden: true }, slotBarB);
    const maskBarText = h("span", { class: "ed-image-maskbar-t", text: "Editing a mask" });
    const maskBar = h("div", { class: "ed-image-floatbar ed-image-maskbar", hidden: true, role: "status" },
      icon("mask", 16), maskBarText,
      tbtn("Done", () => setMaskEdit(null), { primary: true, icon: "check", title: "Stop painting the mask (Esc)" }));
    const busyText = h("span", { text: "Working…" });
    let busyStop = null, busyBase = "";
    const busyCancel = tbtn("Cancel", () => { if (busyStop) busyStop(); }, { attrs: { hidden: true } });
    const busyEl = h("div", { class: "ed-image-busy", hidden: true, role: "status", "aria-live": "polite" }, h("span", { class: "ed-image-spin", "aria-hidden": "true" }), busyText, busyCancel);
    const cutModeBtns = [["keep", "Keep", "plus"], ["remove", "Remove", "minus"], ["box", "Box", "rect"]].map(([v, text, ic]) => {
      const b = h("button", { type: "button", role: "radio", class: "ed-image-segb", "aria-checked": "false", title: { keep: "Paint over parts to keep", remove: "Paint over parts to remove", box: "Drag a box around the subject" }[v] }, icon(ic, 16), h("span", { text }));
      b.addEventListener("click", () => setCutMode(v));
      b.dataset.v = v;
      return b;
    });
    const cutBar = h("div", { class: "ed-image-floatbar ed-image-cutbar", hidden: true, role: "toolbar", "aria-label": "Refine the background cut" },
      h("div", { class: "ed-image-seg", role: "radiogroup", "aria-label": "Refine with" }, cutModeBtns),
      tbtn("Done", () => setCut(null), { primary: true, icon: "check", title: "Stop refining (Esc)" }));
    const dropHint = h("div", { class: "ed-image-drophint", hidden: true }, icon("plus", 20), h("span", { text: "Drop to add as a layer" }));
    const stage = h("main", { class: "ed-image-stage" }, canvas, textEd, emptyEl, cropBar, slotBar, maskBar, cutBar, busyEl, dropHint);
    const tabsEl = h("div", { class: "ed-image-tabs", role: "tablist", "aria-label": "Inspector" });
    const panel = h("div", { class: "ed-image-panel", role: "tabpanel", tabindex: "-1" });
    const sheetGrip = h("button", { type: "button", class: "ed-image-grip", "aria-label": "Show or hide the panel", onClick: () => setSheet(!S.sheet) });
    const insp = h("aside", { class: "ed-image-insp", "aria-label": "Inspector" }, sheetGrip, tabsEl, panel);
    // The open-a-picture input stays the first file input in the editor (the panel's "Add a font…" input comes later).
    const root = h("div", { class: "ed-image", "data-tool": "move" }, fileIn, topEl, toolsEl, stage, insp);
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · zoom compare · open new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const fr = FR.create({
      editor: "image", root, ctx, title: "Image editor", name: nameEl, ext: extEl, meta: metaEl,
      back: { run: () => goBack() },
      undo: { run: () => undo() }, redo: { run: () => redo() },
      extra: [zoomOutB, zoomLbl, zoomInB, compareB], extraLabel: "View",
      open: { run: () => pick("open"), label: "Open an image" },
      newDoc: { run: () => askNew(), label: "New image", title: "New image (closes this one)", cls: "ed-image-newb" },
      help: { run: () => openHelp() },
      exportBtn: { run: () => openExport(), cls: "ed-image-exportb" },
      menu: () => fileItems(), moreLabel: "File and more", moreCls: "ed-image-ib",
      save: () => saveNow(),
    });
    topEl.replaceWith(fr.header);
    const undoB = fr.undo, redoB = fr.redo, newB = fr.newDoc;
    const toolsFit = FR.fit(toolsEl, { cls: "ed-image-tool", iconSize: 20, label: "More tools" });
    mount.append(root);

    /* ---------------------------------------------------------- theme (overlay colours) */
    let accent = "#f27842";
    const theme = { surface: "#1a1b1f", text: "#8a8f98", line: "#3a3d44" };
    const readTheme = () => {
      const cs = getComputedStyle(root);
      const v = cs.getPropertyValue("--accent-primary").trim(); if (v) accent = v;
      theme.surface = cs.getPropertyValue("--bg-surface").trim() || theme.surface;
      theme.text = cs.getPropertyValue("--text-tertiary").trim() || theme.text;
      theme.line = cs.getPropertyValue("--border-strong").trim() || theme.line;
      requestDraw();
    };
    const themeObs = new MutationObserver(readTheme);
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    offs.push(() => themeObs.disconnect());
    const darkMq = matchMedia("(prefers-color-scheme: dark)");
    on(darkMq, "change", readTheme);
    on(phoneMq, "change", () => { renderTabs(); if (S.fit) fitView(); });

    /* ---------------------------------------------------------- view */
    let stageW = 1, stageH = 1;
    const toS = (x, y) => [x * V.z + V.x, y * V.z + V.y];
    const toD = (sx, sy) => [(sx - V.x) / V.z, (sy - V.y) / V.z];
    function resizeStage() {
      const r = stage.getBoundingClientRect();
      stageW = Math.max(1, r.width); stageH = Math.max(1, r.height);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(stageW * dpr); canvas.height = Math.round(stageH * dpr);
      canvas.style.width = `${stageW}px`; canvas.style.height = `${stageH}px`;
      if (S.fit) fitView(); else requestDraw();
    }
    const ro = new ResizeObserver(() => resizeStage());
    ro.observe(stage);
    offs.push(() => ro.disconnect());
    function fitView() {
      if (!S.doc) { requestDraw(); return; }
      const pad = stageW < 520 ? 16 : 40;
      const z = Math.min((stageW - 2 * pad) / S.doc.w, (stageH - 2 * pad - (S.crop ? 56 : 0)) / S.doc.h);
      V.z = clamp(z, 0.005, 32);
      V.x = (stageW - S.doc.w * V.z) / 2;
      V.y = (stageH - S.doc.h * V.z) / 2 - (S.crop ? 24 : 0);
      S.fit = true;
      updateZoom();
      requestDraw();
    }
    function zoomTo(z, cx = stageW / 2, cy = stageH / 2) {
      if (!S.doc) return;
      const nz = clamp(z, 0.005, 32);
      V.x = cx - ((cx - V.x) * nz) / V.z;
      V.y = cy - ((cy - V.y) * nz) / V.z;
      V.z = nz;
      S.fit = false;
      updateZoom();
      requestDraw();
    }
    const zoomBy = (f, cx, cy) => zoomTo(V.z * f, cx, cy);
    function updateZoom() { zoomLbl.textContent = pctFmt(V.z); if (S.editing) positionTextEd(); }

    /* ---------------------------------------------------------- preview pipeline */
    const docCanvas = document.createElement("canvas");
    const dctx = docCanvas.getContext("2d");
    let ps = 1, needCompose = true, rafId = 0;
    function requestDraw(recompose) {
      if (recompose) needCompose = true;
      if (!rafId && alive) rafId = requestAnimationFrame(frame);
    }
    function frame() {
      rafId = 0;
      if (!alive) return;
      if (needCompose && S.doc) { needCompose = false; recompose(); }
      drawStage();
    }
    function recompose() {
      const D = S.doc;
      ps = Math.min(1, PREVIEW_LONG / Math.max(D.w, D.h), Math.sqrt(PREVIEW_AREA / (D.w * D.h)));
      const w = Math.max(1, Math.round(D.w * ps)), hh = Math.max(1, Math.round(D.h * ps));
      if (docCanvas.width !== w || docCanvas.height !== hh) { docCanvas.width = w; docCanvas.height = hh; }
      compose(dctx, D, w / D.w, hh / D.h, previewContent, { skipId: S.editing, fx: previewFx, fxc: fxCache, fxq: fxDraft ? 0.5 : 1 });
      detail.stale = true; detail.gen++; // the sharp zoomed-in render no longer matches the document
      composed++;
      thumbSoon();
      sideSoon();
    }
    /* History thumbnails: the composed preview scaled down, taken when the browser is idle and only while the picture
     * on screen is the current step's. At most HIST_MAX canvases of THUMB_LONG² pixels (under 3 MB), freed with their step. */
    const THUMB_LONG = 96;
    let composed = 0, thumbT = 0, thumbIdle = 0;
    const thumbStats = { made: 0, ms: 0, worst: 0 };
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 60));
    function thumbSoon() {
      clearTimeout(thumbT);
      thumbT = setTimeout(() => { if (!thumbIdle) thumbIdle = idle(() => { thumbIdle = 0; makeThumb(); }, { timeout: 2000 }); }, 250);
    }
    function makeThumb() {
      const e = alive && S.doc ? S.hist[S.hi] : null;
      if (!e || e.thumbAt === composed || needCompose) return;
      // Mid-gesture, while typing or comparing, the screen is not the step: the next composition comes back here.
      if (act || S.editing || S.live || S.compare || fxDraft) return;
      const t0 = performance.now();
      if (JSON.stringify(e.doc) !== JSON.stringify(S.doc)) return;
      const k = THUMB_LONG / Math.max(docCanvas.width, docCanvas.height);
      const c = e.thumb || document.createElement("canvas");
      c.width = Math.max(1, Math.round(docCanvas.width * k)); c.height = Math.max(1, Math.round(docCanvas.height * k));
      const x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(docCanvas, 0, 0, c.width, c.height);
      e.thumb = c;
      e.thumbAt = composed;
      const ms = performance.now() - t0;
      thumbStats.made++; thumbStats.ms += ms; thumbStats.worst = Math.max(thumbStats.worst, ms);
      const slot = panel.querySelector(`.ed-image-histb[data-i="${S.hi}"] .ed-image-histthumb`);
      if (slot && slot.firstChild !== c) slot.replaceChildren(c);
    }
    const cache = new Map();   // layer id → { key, val } for text and shapes
    const fxCache = new Map(); // layer and scale → its finished layer effects, so a move does not redo them
    // While an effect slider is dragged the effects are drawn at half resolution; full quality follows on release.
    let fxDraft = false, fxDraftT = 0;
    function fxLive() { fxDraft = true; clearTimeout(fxDraftT); fxDraftT = setTimeout(() => { fxDraft = false; requestDraw(true); }, 400); }
    function fxSettle() { clearTimeout(fxDraftT); if (fxDraft) { fxDraft = false; requestDraw(true); } }
    const pcache = new Map();  // layer id → processed photo
    const mcache = new Map();  // layer id → photo with eraser mask
    const dcache = new Map();  // layer id → drawing strokes
    const rcache = new Map();  // layer id → retouched photo (preview size)
    const lmcache = new Map(); // layer id → layer mask (preview size)
    const acache = new Map();  // layer id → adjustment layer result from the CPU worker
    const getMask = (id) => { const s = sources.get(id); return s ? s.prev : null; };
    let scratch = null, scratch2 = null;
    function liveCopy(src, second) {
      let c = second ? scratch2 : scratch;
      if (!c || c.width !== src.width || c.height !== src.height) { c = newCanvas(src.width, src.height); if (second) scratch2 = c; else scratch = c; }
      const x = c.getContext("2d");
      x.globalCompositeOperation = "source-over";
      x.clearRect(0, 0, c.width, c.height);
      x.drawImage(src, 0, 0);
      return c;
    }
    function cached(L, key, make) {
      const e = cache.get(L.id);
      if (e && e.key === key) return e.val;
      const val = make();
      cache.set(L.id, { key, val });
      return val;
    }
    function previewContent(L) {
      const s = ps;
      if (L.type === "image") return imageContent(L);
      if (L.type === "text") return cached(L, `t${s}${JSON.stringify([L.text, L.font, L.size, L.weight, L.italic, L.color, L.align, L.lineHeight, L.letterSpacing, L.stroke, L.shadow, L.bg, L.curve, L.deco, L.caps, L.hollow, L.wrap])}`, () => renderText(L, s));
      if (L.type === "shape") return cached(L, `s${s}${JSON.stringify([L.kind, L.w, L.h, L.fill, L.stroke, L.radius, L.sides, L.points, L.inner])}`, () => renderShape(L, s));
      if (L.type === "draw") return drawContent(L, s);
      return null;
    }
    const liveOf = (L, target) => (S.live && S.live.layerId === L.id && S.live.target === target ? S.live.stroke : null);
    function imageContent(L) {
      const src = sources.get(L.src);
      if (!src) return null;
      const p = processedPreview(L, src, retouchedPreview(L, src));
      const live = liveOf(L, "mask");
      if (!(L.mask && L.mask.length) && !live) return { img: p.img, mx: 0, my: 0 };
      const ids = (L.mask || []).map((st) => st.id).join(",");
      let e = mcache.get(L.id);
      if (!e || e.ver !== p.ver || e.ids !== ids) {
        const c = e && e.canvas.width === p.img.width && e.canvas.height === p.img.height ? e.canvas : newCanvas(p.img.width, p.img.height);
        const x = c.getContext("2d");
        x.globalCompositeOperation = "source-over";
        x.clearRect(0, 0, c.width, c.height);
        x.drawImage(p.img, 0, 0);
        for (const st of L.mask || []) drawOp(x, st, c.width, c.height, getMask);
        e = { ver: p.ver, ids, canvas: c };
        mcache.set(L.id, e);
      }
      if (!live) return { img: e.canvas, mx: 0, my: 0 };
      const t = liveCopy(e.canvas);
      drawOp(t.getContext("2d"), live, t.width, t.height, getMask);
      return { img: t, mx: 0, my: 0 };
    }
    /** The photo with its retouching (clone, heal, dodge …), built up one operation at a time. */
    function retouchedPreview(L, src) {
      const ops = L.retouch || [];
      const live = liveOf(L, "retouch");
      if (!ops.length && !live) return { img: src.prev, ver: `raw:${src.id}` };
      const ids = ops.map((o) => o.id);
      let e = rcache.get(L.id);
      const prefix = e && e.src === src.id && e.ids.length <= ids.length && e.ids.every((v, i) => v === ids[i]);
      if (!prefix) {
        const c = newCanvas(src.prev.width, src.prev.height);
        c.getContext("2d").drawImage(src.prev, 0, 0);
        e = { src: src.id, ids: [], canvas: c };
        rcache.set(L.id, e);
      }
      for (let i = e.ids.length; i < ids.length; i++) { try { applyRetouch(e.canvas, ops[i], getMask); } catch { /* a bad operation leaves the pixels alone */ } }
      e.ids = ids;
      const ver = `rt:${src.id}:${ids.join(",")}`;
      if (!live) return { img: e.canvas, ver };
      const t = liveCopy(e.canvas, true);
      if (live.tool === "spot" || ((live.tool === "clone" || live.tool === "heal") && !live.off)) {
        // Spot healing picks its source when the stroke ends: until then, show the area it will heal.
        drawStroke(t.getContext("2d"), { ...live, tool: "brush", color: accent, opacity: 0.5 }, t.width, t.height);
      } else { try { applyRetouch(t, live, getMask); } catch { /* ignore */ } }
      return { img: t, ver: `${ver}:live${live.pts.length}` };
    }
    const hashStr = (str) => { let hsh = 2166136261; for (let i = 0; i < str.length; i++) { hsh ^= str.charCodeAt(i); hsh = Math.imul(hsh, 16777619); } return (hsh >>> 0).toString(36); };
    function processedPreview(L, src, base) {
      if (S.compare) return { img: src.prev, ver: `raw:${src.id}` };
      const U = uniformsOf(effAdj(L));
      const lut = buildLut(L);
      const pix = pixFrac((L.adj && L.adj.pixelate) || 0);
      if (isNeutral(U) && !lut && !pix) return base;
      const key = base.ver + JSON.stringify([L.adj, L.filter, L.curves, L.levels, L.cb, L.post]);
      let e = pcache.get(L.id);
      if (!e) { e = {}; pcache.set(L.id, e); }
      if (e.key === key && e.canvas) return { img: e.canvas, ver: key };
      const img = base.img;
      if (isNeutral(U) && !lut) { e.canvas = pixelateCanvas(img, pix); e.key = key; e.cpu = false; return { img: e.canvas, ver: key }; }
      const g = getGfx();
      if (g && img.width <= g.maxTex && img.height <= g.maxTex) {
        try {
          let out = g.process(`${src.id}:p${base.ver === `raw:${src.id}` ? "" : hashStr(base.ver)}`, img, img.width, img.height, U, lut, e.canvas && !e.cpu && !e.pix ? e.canvas : null);
          e.pix = Boolean(pix);
          if (pix) out = pixelateCanvas(out, pix);
          e.canvas = out; e.key = key; e.cpu = false;
          return { img: e.canvas, ver: key };
        } catch { /* fall back to the CPU */ }
      }
      cpuRequest(e, key, img, U, lut, pix);
      return e.canvas ? { img: e.canvas, ver: e.key } : base;
    }
    function cpuRequest(e, key, srcC, U, lut, pix) {
      if (e.busy) { e.queued = { key, srcC: liveCopyOf(srcC), U, lut, pix }; return; }
      e.busy = true;
      cpuProcess(srcC, srcC.width, srcC.height, U, lut)
        .then((c) => { e.canvas = pix ? pixelateCanvas(c, pix) : c; e.key = key; e.cpu = true; })
        .catch(() => { /* keep the last good result */ })
        .finally(() => {
          e.busy = false;
          const q = e.queued;
          e.queued = null;
          if (q && q.key !== e.key) cpuRequest(e, q.key, q.srcC, q.U, q.lut, q.pix);
          requestDraw(true);
        });
    }
    const liveCopyOf = (c) => { const t = newCanvas(c.width, c.height); t.getContext("2d").drawImage(c, 0, 0); return t; };
    function drawContent(L, s) {
      const W = Math.max(1, Math.round(L.w * s)), H = Math.max(1, Math.round(L.h * s));
      const ids = (L.strokes || []).map((st) => st.id);
      let e = dcache.get(L.id);
      const prefix = e && e.ids.length <= ids.length && e.ids.every((v, i) => v === ids[i]);
      if (!e || e.W !== W || e.H !== H || !prefix) { e = { W, H, ids: [], canvas: newCanvas(W, H) }; dcache.set(L.id, e); }
      if (e.ids.length !== ids.length) {
        const x = e.canvas.getContext("2d");
        for (let i = e.ids.length; i < ids.length; i++) drawOp(x, L.strokes[i], W, H, getMask);
        e.ids = ids;
      }
      const live = liveOf(L, "strokes");
      if (live) {
        const t = liveCopy(e.canvas);
        drawOp(t.getContext("2d"), live, W, H, getMask);
        return { img: t, mx: 0, my: 0 };
      }
      return { img: e.canvas, mx: 0, my: 0 };
    }
    /* Layer masks and adjustment layers in the preview. */
    const previewFx = {
      mask(L, r) {
        return applyLayerMask(L, r, getMask, (bw, bh) => {
          const live = liveOf(L, "lmask");
          if (live) return renderLayerMask(L.lmask, bw, bh, getMask, live);
          const key = `${bw}x${bh}:${JSON.stringify(L.lmask)}`;
          let e = lmcache.get(L.id);
          if (!e || e.key !== key) { e = { key, canvas: renderLayerMask(L.lmask, bw, bh, getMask) }; lmcache.set(L.id, e); }
          return e.canvas;
        });
      },
      adjust: (L, c) => previewAdjust(L, c),
      adjMask: (L, W, H, sx, sy, ox, oy) => adjustMaskCanvas(L, W, H, sx, sy, ox, oy, getMask, liveOf(L, "lmask")),
    };
    let adjSeq = 0;
    function previewAdjust(L, c) {
      if (S.compare) return null;
      const U = uniformsOf(effAdj(L)), lut = buildLut(L), pix = pixFrac((L.adj && L.adj.pixelate) || 0);
      if (isNeutral(U) && !lut && !pix) return null;
      let out = null;
      if (isNeutral(U) && !lut) out = c;
      else {
        const g = getGfx();
        if (g && c.width <= g.maxTex && c.height <= g.maxTex) {
          try { out = g.process(`adj:${++adjSeq}`, c, c.width, c.height, U, lut, null); } catch { out = null; }
          try { g.dropSource("adj"); } catch { /* lost context */ }
        }
        if (!out) out = cpuAdjust(L, c, U, lut);
      }
      return out && pix ? pixelateCanvas(out, pix) : out;
    }
    /** Without WebGL: the worker adjusts the picture below; the result is kept until anything below or the layer changes. */
    function cpuAdjust(L, c, U, lut) {
      const i = idxOf(L.id);
      const sig = JSON.stringify([S.doc.layers.slice(0, i + 1), c.width, c.height, S.live && (S.live.stroke.pts ? S.live.stroke.pts.length : JSON.stringify(S.live.stroke.b))], (k, v) => (k === "pts" ? v.length : v));
      let e = acache.get(L.id);
      if (!e) { e = { sig: "", canvas: null, busy: false }; acache.set(L.id, e); }
      if (e.sig === sig && e.canvas) return e.canvas;
      if (!e.busy) {
        e.busy = true;
        cpuProcess(c, c.width, c.height, U, lut).then((out) => { e.canvas = out; e.sig = sig; }).catch(() => { /* keep the picture unadjusted */ }).finally(() => { e.busy = false; requestDraw(true); });
      }
      return null;
    }
    function pruneCaches() {
      const ids = new Set(S.doc ? S.doc.layers.map((l) => l.id) : []);
      for (const m of [cache, pcache, mcache, dcache, rcache, lmcache, acache, detail.layers]) for (const k of [...m.keys()]) if (!ids.has(k)) m.delete(k);
    }

    /* ---------------------------------------------------------- stage drawing */
    const checker = (() => {
      const c = newCanvas(16, 16), x = c.getContext("2d");
      x.fillStyle = "#f3f3f3"; x.fillRect(0, 0, 16, 16);
      x.fillStyle = "#d6d6d6"; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
      return c;
    })();
    let checkerPat = null;
    function drawStage() {
      const dpr = window.devicePixelRatio || 1;
      const x = sctx;
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.clearRect(0, 0, canvas.width, canvas.height);
      if (!S.doc) return;
      const D = S.doc;
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.save();
      x.translate(V.x, V.y);
      x.scale(V.z, V.z);
      if (S.crop) { x.translate(D.w / 2, D.h / 2); x.rotate(rad(S.crop.angle)); x.translate(-D.w / 2, -D.h / 2); }
      x.save();
      x.shadowColor = "rgba(0,0,0,0.3)";
      x.shadowBlur = 20 * dpr;
      x.shadowOffsetY = 2 * dpr;
      if (!checkerPat) checkerPat = x.createPattern(checker, "repeat");
      if (checkerPat && checkerPat.setTransform) checkerPat.setTransform(new DOMMatrix([1 / V.z, 0, 0, 1 / V.z, 0, 0]));
      x.fillStyle = checkerPat || "#eeeeee";
      x.fillRect(0, 0, D.w, D.h);
      x.restore();
      x.imageSmoothingEnabled = V.z / ps < 3;
      x.imageSmoothingQuality = "high";
      x.drawImage(docCanvas, 0, 0, D.w, D.h);
      if (detail.canvas && !detail.stale && detailEligible()) {
        x.imageSmoothingEnabled = true;
        x.drawImage(detail.canvas, detail.x, detail.y, detail.w, detail.h);
      }
      x.restore();
      drawOverlays(x);
      drawGuides(x);
      drawRulers(x);
      if (S.editing) positionTextEd();
      detailSoon();
    }

    /* ---------------------------------------------------------- rulers and guides
       Guides live in the document (D.guides = { x: [], y: [] }, document pixels), so undo, the session and
       canvas transforms carry them. Drag one out of a ruler; drag it with the Move tool; drop it on a ruler to remove it. */
    const RULER = 20;
    const rulersOn = () => Boolean(S.doc && set.view && set.view.rulers);
    const guidesOn = () => Boolean(S.doc && (!set.view || set.view.guides !== false));
    const docGuides = () => { const G = S.doc && S.doc.guides; return { x: G && Array.isArray(G.x) ? G.x.filter(Number.isFinite) : [], y: G && Array.isArray(G.y) ? G.y.filter(Number.isFinite) : [] }; };
    const GUIDE_COLOUR = "#1fb6ff";
    function drawGuides(x) {
      if (!S.doc || S.crop) return;
      const G = docGuides(), A = act && act.type === "guide" ? act : null;
      if (!guidesOn() && !A) return;
      x.save();
      x.lineWidth = 1;
      const line = (axis, v, col) => {
        x.strokeStyle = col;
        x.beginPath();
        if (axis === "x") { const sx = Math.round(v * V.z + V.x) + 0.5; x.moveTo(sx, 0); x.lineTo(sx, stageH); }
        else { const sy = Math.round(v * V.z + V.y) + 0.5; x.moveTo(0, sy); x.lineTo(stageW, sy); }
        x.stroke();
      };
      if (guidesOn()) for (const axis of ["x", "y"]) G[axis].forEach((v, i) => { if (!(A && A.axis === axis && A.idx === i)) line(axis, v, GUIDE_COLOUR); });
      if (A && A.started) {
        if (!A.out) line(A.axis, A.pos, accent);
        const [px, py] = A.p || [0, 0];
        const label = A.out ? (A.idx >= 0 ? "Remove guide" : "Drop to cancel") : `${A.axis === "x" ? "X" : "Y"} ${Math.round(A.pos)} px`;
        x.font = "600 11px system-ui, sans-serif";
        const tw = x.measureText(label).width + 12;
        const lx = clamp(px + 12, 2, stageW - tw - 2), ly = clamp(py + 14, 2, stageH - 22);
        x.fillStyle = "rgba(0,0,0,0.78)"; roundRectPath(x, lx, ly, tw, 20, 5); x.fill();
        x.fillStyle = "#ffffff"; x.textBaseline = "middle"; x.fillText(label, lx + 6, ly + 10);
      }
      x.restore();
    }
    const RULER_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000];
    function drawRulers(x) {
      if (!rulersOn()) return;
      const D = S.doc, z = V.z;
      const step = RULER_STEPS.find((v) => v * z >= 64) || 20000;
      const sub = [10, 5, 2].map((n) => step / n).find((v) => v * z >= 6 && Number.isInteger(v)) || step;
      x.save();
      x.fillStyle = theme.surface;
      x.fillRect(0, 0, stageW, RULER); x.fillRect(0, 0, RULER, stageH);
      // The document's extent, a little lighter.
      x.fillStyle = "rgba(127,127,127,0.12)";
      x.fillRect(Math.max(RULER, V.x), 0, Math.max(0, Math.min(stageW, V.x + D.w * z) - Math.max(RULER, V.x)), RULER);
      x.fillRect(0, Math.max(RULER, V.y), RULER, Math.max(0, Math.min(stageH, V.y + D.h * z) - Math.max(RULER, V.y)));
      x.strokeStyle = theme.line; x.fillStyle = theme.text; x.lineWidth = 1;
      x.font = "10px system-ui, sans-serif"; x.textBaseline = "top";
      x.beginPath();
      const a0 = Math.floor(toD(RULER, 0)[0] / sub) * sub, a1 = toD(stageW, 0)[0];
      for (let d = a0, n = 0; d <= a1 && n < 4000; d += sub, n++) {
        const sx = Math.round(d * z + V.x) + 0.5;
        if (sx < RULER) continue;
        const major = Math.abs(d / step - Math.round(d / step)) < 1e-9, half = !major && Math.abs((2 * d) / step - Math.round((2 * d) / step)) < 1e-9;
        x.moveTo(sx, RULER); x.lineTo(sx, major ? 2 : half ? RULER - 8 : RULER - 5);
        if (major) x.fillText(String(Math.round(d)), sx + 3, 2);
      }
      const b0 = Math.floor(toD(0, RULER)[1] / sub) * sub, b1 = toD(0, stageH)[1];
      for (let d = b0, n = 0; d <= b1 && n < 4000; d += sub, n++) {
        const sy = Math.round(d * z + V.y) + 0.5;
        if (sy < RULER) continue;
        const major = Math.abs(d / step - Math.round(d / step)) < 1e-9, half = !major && Math.abs((2 * d) / step - Math.round((2 * d) / step)) < 1e-9;
        x.moveTo(RULER, sy); x.lineTo(major ? 2 : half ? RULER - 8 : RULER - 5, sy);
        if (major) { x.save(); x.translate(2, sy + 3); x.rotate(Math.PI / 2); x.fillText(String(Math.round(d)), 0, -10); x.restore(); }
      }
      x.moveTo(0, RULER + 0.5); x.lineTo(stageW, RULER + 0.5);
      x.moveTo(RULER + 0.5, 0); x.lineTo(RULER + 0.5, stageH);
      x.stroke();
      // Where the pointer is.
      if (S.pointer) {
        x.strokeStyle = accent; x.beginPath();
        const [px, py] = S.pointer;
        if (px > RULER) { x.moveTo(Math.round(px) + 0.5, 0); x.lineTo(Math.round(px) + 0.5, RULER); }
        if (py > RULER) { x.moveTo(0, Math.round(py) + 0.5); x.lineTo(RULER, Math.round(py) + 0.5); }
        x.stroke();
      }
      x.fillStyle = theme.surface; x.fillRect(0, 0, RULER, RULER);
      x.restore();
    }
    /** Pointer down on a ruler (a new guide) or on a guide with the Move tool (move it). */
    function guideDown(p, e) {
      if (!S.doc || S.crop) return false;
      const onTop = rulersOn() && p[1] < RULER, onLeft = rulersOn() && p[0] < RULER;
      if (onTop && onLeft) return true;
      if (onTop || onLeft) {
        const axis = onTop ? "y" : "x";
        act = { type: "guide", axis, idx: -1, pos: toD(...p)[axis === "x" ? 0 : 1], p, out: true, started: false };
        return true;
      }
      if (!guidesOn() || S.tool !== "move" || e.altKey) return false;
      const G = docGuides(), tol = coarse ? 10 : 4;
      for (const axis of ["x", "y"]) {
        const i = G[axis].findIndex((v) => Math.abs((axis === "x" ? v * V.z + V.x - p[0] : v * V.z + V.y - p[1])) <= tol);
        if (i >= 0) { act = { type: "guide", axis, idx: i, pos: G[axis][i], p, out: false, started: false }; return true; }
      }
      return false;
    }
    function guideMove(p, e) {
      const A = act;
      A.started = true;
      A.p = p;
      let v = toD(...p)[A.axis === "x" ? 0 : 1];
      if (!(e && (e.metaKey || e.ctrlKey))) {
        const D = S.doc, c = A.axis === "x" ? [0, D.w / 2, D.w] : [0, D.h / 2, D.h];
        for (const o of D.layers) { if (!o.visible || o.type === "adjust") continue; const bb = bboxOf(o); if (A.axis === "x") c.push(bb.l, bb.cx, bb.r); else c.push(bb.t, bb.cy, bb.b); }
        const sn = snap1([v], c);
        if (sn) v = sn.v;
      }
      A.pos = Math.round(v * 2) / 2;
      A.out = rulersOn() ? (A.axis === "x" ? p[0] < RULER : p[1] < RULER) : A.axis === "x" ? p[0] < 0 || p[0] > stageW : p[1] < 0 || p[1] > stageH;
      setCursor(A.axis === "x" ? "ew-resize" : "ns-resize");
      requestDraw();
    }
    function guideUp(A) {
      setCursor();
      requestDraw();
      if (!A.started) return;
      const G = docGuides();
      let label = null;
      if (A.idx >= 0) {
        if (A.out) { G[A.axis].splice(A.idx, 1); label = "Remove guide"; }
        else if (G[A.axis][A.idx] !== A.pos) { G[A.axis][A.idx] = A.pos; label = "Move guide"; }
      } else if (!A.out) { G[A.axis].push(A.pos); label = "Add guide"; }
      if (!label) return;
      S.doc.guides = G;
      if (!guidesOn()) set.view.guides = true;
      commit(label, { panel: false });
    }
    function clearGuides() {
      if (!S.doc) return;
      const G = docGuides();
      if (!G.x.length && !G.y.length) return;
      S.doc.guides = { x: [], y: [] };
      commit("Clear guides", { panel: false });
    }
    function toggleRulers() { set.view.rulers = !set.view.rulers; saveSettings(); requestDraw(); toast(set.view.rulers ? "Rulers on. Drag from a ruler to add a guide." : "Rulers off.", "info"); }
    function toggleGuides() { set.view.guides = !guidesOn(); saveSettings(); requestDraw(); }
    /** Carry guides through a canvas transform fn(x, y) → [x, y]; a guide that is no longer straight is dropped. */
    function mapGuides(D, fn, W, H) {
      const G = D.guides;
      if (!G || !((G.x || []).length || (G.y || []).length)) return;
      const out = { x: [], y: [] };
      const put = (a, b) => {
        if (Math.abs(a[0] - b[0]) < 0.01) out.x.push(Math.round(a[0] * 2) / 2);
        else if (Math.abs(a[1] - b[1]) < 0.01) out.y.push(Math.round(a[1] * 2) / 2);
      };
      for (const v of G.x || []) if (Number.isFinite(v)) put(fn(v, 0, W, H), fn(v, H, W, H));
      for (const v of G.y || []) if (Number.isFinite(v)) put(fn(0, v, W, H), fn(W, v, W, H));
      D.guides = out;
    }

    /* ---------------------------------------------------------- sharp detail when zoomed in
       The preview is capped (PREVIEW_LONG), so a tight crop of a big photo would show an upscaled, soft
       picture. When the screen shows the document at a higher resolution than the preview, the visible
       part is re-rendered from the full-size sources at screen resolution and drawn over the preview.
       It runs after the view and the document have been still for a moment, never during a gesture, and
       a stale result is never shown. Photos above DETAIL_MAX_PIXELS are left on the preview. */
    const DETAIL_MAX_PIXELS = 64e6, DETAIL_REGION_AREA = 9e6, DETAIL_STEPS = [0.25, 0.35, 0.5, 0.7, 1];
    const detail = { canvas: null, x: 0, y: 0, w: 0, h: 0, s: 0, stale: true, gen: 0, timer: 0, running: false, layers: new Map() };
    function detailScale() { return Math.min(1, V.z * (window.devicePixelRatio || 1)); }
    const detailWanted = () => detailEligible() && !act;
    function detailEligible() {
      const D = S.doc;
      if (!D || !alive || ps >= 1 || S.crop || S.compare || S.editing || S.busy) return false;
      if (detailScale() <= ps * 1.2) return false;
      for (const L of D.layers) {
        if (!L.visible) continue;
        if (L.type === "redact" || L.type === "adjust") return false;
        if (L.type === "image") { const s = sources.get(L.src); if (!s || s.w * s.h > DETAIL_MAX_PIXELS) return false; }
      }
      return true;
    }
    function dropDetail() {
      detail.gen++;
      detail.canvas = null; detail.stale = true; detail.layers.clear();
      if (detail.timer) { clearTimeout(detail.timer); detail.timer = 0; }
    }
    /** The part of the document on screen (document units), padded, clipped to the document. */
    function detailRect() {
      const D = S.doc;
      const [ax, ay] = toD(0, 0), [bx, by] = toD(stageW, stageH);
      const pw = (bx - ax) * 0.12, ph = (by - ay) * 0.12;
      const x0 = clamp(ax - pw, 0, D.w), y0 = clamp(ay - ph, 0, D.h), x1 = clamp(bx + pw, 0, D.w), y1 = clamp(by + ph, 0, D.h);
      return { x0, y0, x1, y1 };
    }
    const detailCovers = () => {
      if (!detail.canvas || detail.stale) return false;
      const D = S.doc, [ax, ay] = toD(0, 0), [bx, by] = toD(stageW, stageH);
      const e = 0.5 / Math.max(detail.s, 1e-3);
      return detail.x <= Math.max(0, ax) + e && detail.y <= Math.max(0, ay) + e && detail.x + detail.w >= Math.min(D.w, bx) - e && detail.y + detail.h >= Math.min(D.h, by) - e
        && Math.abs(detail.s - detailStep()) < 1e-6;
    };
    const detailStep = () => { const need = detailScale(); return DETAIL_STEPS.find((v) => v >= need - 1e-6) || 1; };
    function detailSoon() {
      if (!detailEligible()) { if (detail.canvas || detail.layers.size) { detail.canvas = null; detail.layers.clear(); } return; }
      if (detailCovers()) return;
      if (detail.timer) clearTimeout(detail.timer);
      detail.timer = setTimeout(() => { detail.timer = 0; if (act) detailSoon(); else renderDetail(); }, act ? 300 : 160);
    }
    async function renderDetail() {
      if (!detailWanted() || detail.running) { if (detail.running) detailSoon(); return; }
      const D = S.doc, gen = ++detail.gen, s = detailStep();
      const r = detailRect();
      // Whole pixels at scale s; shrink the padded region if the canvas would be too big.
      let px0 = Math.floor(r.x0 * s), py0 = Math.floor(r.y0 * s), px1 = Math.ceil(r.x1 * s), py1 = Math.ceil(r.y1 * s);
      if ((px1 - px0) * (py1 - py0) > DETAIL_REGION_AREA) { detail.stale = true; return; }
      const cw = px1 - px0, ch = py1 - py0;
      if (cw < 1 || ch < 1) return;
      detail.running = true;
      try {
        const contents = new Map();
        const ver = JSON.stringify(D.layers.map((l) => l.id));
        for (const L of D.layers) {
          if (!L.visible) continue;
          if (L.type === "image") {
            const key = JSON.stringify([L.src, s, L.w, L.h, L.adj, L.filter, L.curves, L.levels, L.cb, L.post, (L.mask || []).map((m) => m.id), (L.retouch || []).map((m) => m.id)]);
            let e = detail.layers.get(L.id);
            if (!e || e.key !== key) {
              const c = await fullImageContent(L, s, s);
              if (gen !== detail.gen || !detailWanted()) return;
              e = { key, c };
              detail.layers.set(L.id, e);
            }
            contents.set(L.id, e.c);
          } else if (L.type === "text") contents.set(L.id, renderText(L, s));
          else if (L.type === "shape") contents.set(L.id, renderShape(L, s));
          else if (L.type === "draw") {
            if (L.w * s * L.h * s > 40e6) return;
            const c = newCanvas(Math.max(1, Math.round(L.w * s)), Math.max(1, Math.round(L.h * s)));
            const x = c.getContext("2d");
            for (const st of L.strokes || []) drawOp(x, st, c.width, c.height, getMask);
            contents.set(L.id, { img: c, mx: 0, my: 0 });
          }
        }
        for (const k of [...detail.layers.keys()]) if (!D.layers.some((l) => l.id === k && l.visible)) detail.layers.delete(k);
        if (gen !== detail.gen || !detailWanted() || ver !== JSON.stringify(S.doc.layers.map((l) => l.id))) return;
        const out = detail.canvas && detail.canvas.width === cw && detail.canvas.height === ch ? detail.canvas : newCanvas(cw, ch);
        compose(out.getContext("2d"), D, s, s, (L) => contents.get(L.id), { ox: px0 / s, oy: py0 / s, fx: { mask: (L, r) => applyLayerMask(L, r, getMask) } });
        detail.canvas = out; detail.x = px0 / s; detail.y = py0 / s; detail.w = cw / s; detail.h = ch / s; detail.s = s;
        detail.stale = false;
        requestDraw(false);
      } catch { /* keep the preview */ } finally {
        detail.running = false;
        if (gen !== detail.gen) detailSoon();
      }
    }
    function handlesShown(L) {
      if (!L || !L.visible || S.editing || L.type === "adjust") return false;
      const t = S.tool;
      return t === "move" || (t === "text" && L.type === "text") || (t === "shape" && L.type === "shape") || (t === "redact" && L.type === "redact");
    }
    function outlinePath(x, L) {
      const p = boxCorners(L).map(([a, b]) => toS(a, b));
      x.beginPath();
      p.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b)));
      x.closePath();
    }
    function handlesOf(L) {
      const r = rad(L.rot || 0), c = Math.cos(r), s = Math.sin(r);
      const P = (lx, ly) => toS(L.x + lx * c - ly * s, L.y + lx * s + ly * c);
      const hw = L.w / 2;
      if (isLine(L)) return [{ k: "end", e: -1, p: P(-hw, 0) }, { k: "end", e: 1, p: P(hw, 0) }];
      const C = boxCorners(L).map(([a, b]) => toS(a, b)); // TL, TR, BR, BL of the unflipped frame, on screen
      const persp = (S.distort && L.type !== "text") || hasPersp(L);
      const out = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([hx, hy], i) => ({ k: persp ? "persp" : "scale", hx, hy, i, p: C[i] }));
      if (!persp) {
        // Text has no top and bottom handles (its height follows its lines); its side handles set the wrap width.
        if (L.type !== "text") out.push({ k: "scale", hx: 0, hy: -1, p: mid(C[0], C[1]) }, { k: "scale", hx: 0, hy: 1, p: mid(C[2], C[3]) });
        out.push({ k: "scale", hx: -1, hy: 0, p: mid(C[3], C[0]) }, { k: "scale", hx: 1, hy: 0, p: mid(C[1], C[2]) });
      }
      const base = mid(C[0], C[1]), cen = [(C[0][0] + C[1][0] + C[2][0] + C[3][0]) / 4, (C[0][1] + C[1][1] + C[2][1] + C[3][1]) / 4];
      const dl = Math.hypot(base[0] - cen[0], base[1] - cen[1]) || 1, d = coarse ? 40 : 26;
      const dir = dl > 1 ? [(base[0] - cen[0]) / dl, (base[1] - cen[1]) / dl] : [s, -c];
      out.push({ k: "rot", p: [base[0] + dir[0] * d, base[1] + dir[1] * d], base });
      return out;
    }
    function hitHandle(L, p) {
      const tol = coarse ? 24 : 9; // 48 px target on touch screens, 18 px with a mouse
      let best = null, bd = Infinity;
      for (const hd of handlesOf(L)) {
        const d = dist(hd.p, p);
        if (d <= tol && d < bd) { best = hd; bd = d; }
      }
      return best;
    }
    function drawOverlays(x) {
      const D = S.doc;
      x.save();
      if (S.crop) { drawCrop(x); x.restore(); return; }
      if (S.hover && !isSelected(S.hover) && !act && (S.tool === "move" || S.tool === "text")) {
        const H = layerById(S.hover);
        if (H) { x.strokeStyle = accent; x.globalAlpha = 0.7; x.lineWidth = 1; outlinePath(x, H); x.stroke(); x.globalAlpha = 1; }
      }
      drawSelectionOverlay(x);
      if (S.cut) { drawCutOverlay(x); if (S.pointer && set.cut.mode !== "box" && !(act && act.type === "pan")) { const r = Math.max(1, set.cut.size / 2); x.beginPath(); x.arc(S.pointer[0], S.pointer[1], r, 0, Math.PI * 2); x.strokeStyle = "rgba(0,0,0,0.7)"; x.lineWidth = 3; x.stroke(); x.strokeStyle = "rgba(255,255,255,0.95)"; x.lineWidth = 1.25; x.stroke(); } x.restore(); return; }
      if (act && act.type === "marq" && act.moved) {
        const [ax, ay] = toS(...act.a), [bx, by] = toS(...act.b);
        x.fillStyle = rgba(accent.startsWith("#") ? accent : "#f27842", 0.1);
        x.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
        x.strokeStyle = accent; x.lineWidth = 1;
        x.strokeRect(Math.round(Math.min(ax, bx)) + 0.5, Math.round(Math.min(ay, by)) + 0.5, Math.round(Math.abs(bx - ax)), Math.round(Math.abs(by - ay)));
        x.globalAlpha = 0.8;
        for (const id of act.hits || []) { const H = layerById(id); if (H) { outlinePath(x, H); x.stroke(); } }
        x.globalAlpha = 1;
      }
      const multi = isMulti();
      if (multi && !S.editing && !["hand", "zoom", "picker", "select", "retouch", "fill"].includes(S.tool)) drawMultiOverlay(x);
      const L = multi ? null : selLayer();
      if (L && L.visible && L.type !== "adjust" && !S.editing && !["hand", "zoom", "picker", "select", "retouch", "fill"].includes(S.tool)) {
        x.strokeStyle = accent;
        x.lineWidth = 1.5;
        if (isLine(L)) { const [a, b] = handlesOf(L).map((q) => q.p); x.setLineDash([4, 3]); x.beginPath(); x.moveTo(...a); x.lineTo(...b); x.stroke(); x.setLineDash([]); }
        else { outlinePath(x, L); x.stroke(); }
        if (handlesShown(L) && !L.locked) {
          for (const hd of handlesOf(L)) {
            const q = coarse ? 1.6 : 1; // bigger marks under a finger (the touch target is larger still)
            if (hd.k === "rot") {
              x.beginPath(); x.moveTo(...hd.base); x.lineTo(...hd.p); x.stroke();
              x.beginPath(); x.arc(hd.p[0], hd.p[1], 5.5 * q, 0, Math.PI * 2); x.fillStyle = "#ffffff"; x.fill(); x.stroke();
            } else if (hd.k === "end" || hd.k === "persp") {
              x.beginPath(); x.arc(hd.p[0], hd.p[1], 6 * q, 0, Math.PI * 2); x.fillStyle = "#ffffff"; x.fill(); x.stroke();
            } else {
              x.fillStyle = "#ffffff";
              x.beginPath(); x.rect(hd.p[0] - 4.5 * q, hd.p[1] - 4.5 * q, 9 * q, 9 * q); x.fill(); x.stroke();
            }
          }
        }
      }
      if (S.guides.length) {
        x.strokeStyle = "#ff2bd6"; x.lineWidth = 1; x.setLineDash([]);
        for (const g of S.guides) {
          x.beginPath();
          if (g.x != null) { const [sx] = toS(g.x, 0); x.moveTo(Math.round(sx) + 0.5, 0); x.lineTo(Math.round(sx) + 0.5, stageH); }
          else { const [, sy] = toS(0, g.y); x.moveTo(0, Math.round(sy) + 0.5); x.lineTo(stageW, Math.round(sy) + 0.5); }
          x.stroke();
        }
      }
      if (S.pointer && (S.tool === "brush" || S.tool === "eraser" || S.tool === "retouch") && !(act && act.type === "pan")) {
        const b = S.tool === "eraser" ? set.eraser : S.tool === "retouch" ? set.retouch : set.brush;
        const r = Math.max(1, (b.size * V.z) / 2);
        x.beginPath(); x.arc(S.pointer[0], S.pointer[1], r, 0, Math.PI * 2);
        x.strokeStyle = "rgba(0,0,0,0.7)"; x.lineWidth = 3; x.stroke();
        x.strokeStyle = "rgba(255,255,255,0.95)"; x.lineWidth = 1.25; x.stroke();
      }
      x.restore();
      void D;
    }
    function drawMultiOverlay(x) {
      x.save();
      x.strokeStyle = accent; x.lineWidth = 1; x.globalAlpha = 0.85;
      for (const L of selLayers()) { if (!L.visible) continue; if (isLine(L)) { const [a, b] = handlesOf(L).map((q) => q.p); x.beginPath(); x.moveTo(...a); x.lineTo(...b); } else outlinePath(x, L); x.stroke(); }
      x.globalAlpha = 1;
      if (act && act.type === "mrot") {
        // While turning, the box turns with the layers.
        const B = act.box0, c = [B.cx, B.cy];
        const P = [[B.l, B.t], [B.r, B.t], [B.r, B.b], [B.l, B.b]].map(([a, b]) => toS(...rotAbout(a, b, c[0], c[1], act.ang || 0)));
        x.setLineDash([5, 4]); x.lineWidth = 1.5; x.beginPath(); P.forEach((q, i) => (i ? x.lineTo(...q) : x.moveTo(...q))); x.closePath(); x.stroke(); x.setLineDash([]);
        x.restore();
        return;
      }
      const B = selBox();
      if (!B) { x.restore(); return; }
      const [ax, ay] = toS(B.l, B.t), [bx, by] = toS(B.r, B.b);
      x.lineWidth = 1.5; x.setLineDash([5, 4]);
      x.strokeRect(Math.round(ax) + 0.5, Math.round(ay) + 0.5, Math.round(bx - ax), Math.round(by - ay));
      x.setLineDash([]);
      if (S.tool === "move" && !selLayers().some((l) => l.locked)) {
        const q = coarse ? 1.6 : 1;
        for (const hd of multiHandles()) {
          x.fillStyle = "#ffffff";
          if (hd.k === "mrot") { x.beginPath(); x.moveTo(...hd.base); x.lineTo(...hd.p); x.stroke(); x.beginPath(); x.arc(hd.p[0], hd.p[1], 5.5 * q, 0, Math.PI * 2); x.fill(); x.stroke(); }
          else { x.beginPath(); x.rect(hd.p[0] - 4.5 * q, hd.p[1] - 4.5 * q, 9 * q, 9 * q); x.fill(); x.stroke(); }
        }
      }
      // How many are selected, under the box.
      const label = `${selIds().length} layers`;
      x.font = "600 11px system-ui, sans-serif";
      const tw = x.measureText(label).width + 12, lx = clamp((ax + bx) / 2 - tw / 2, 2, stageW - tw - 2), ly = clamp(by + 8, 2, stageH - 22);
      x.fillStyle = accent; roundRectPath(x, lx, ly, tw, 20, 5); x.fill();
      x.fillStyle = "#ffffff"; x.textBaseline = "middle"; x.fillText(label, lx + 6, ly + 10);
      x.restore();
    }
    /** Marching ants around the selection, the shape being dragged, the gradient line and the clone source. */
    function drawSelectionOverlay(x) {
      const D = S.doc;
      const a = antsFor();
      if (a) {
        x.save();
        x.imageSmoothingEnabled = false;
        x.drawImage(a, V.x, V.y, D.w * V.z, D.h * V.z);
        x.restore();
      }
      if (act && act.type === "sel" && act.moved) {
        x.save();
        x.beginPath();
        if (act.mode === "lasso") { for (let i = 0; i + 1 < act.pts.length; i += 2) { const q = toS(act.pts[i], act.pts[i + 1]); i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]); } x.closePath(); }
        else {
          const pts = act.mode === "ellipse" ? ellipsePts(act.a[0], act.a[1], act.b[0], act.b[1]) : rectPts(act.a[0], act.a[1], act.b[0], act.b[1]);
          for (let i = 0; i + 1 < pts.length; i += 2) { const q = toS(pts[i], pts[i + 1]); i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]); }
          x.closePath();
        }
        x.lineWidth = 1; x.strokeStyle = "#000000"; x.setLineDash([5, 4]); x.stroke();
        x.strokeStyle = "#ffffff"; x.lineDashOffset = 5; x.stroke();
        x.restore();
      }
      if (act && act.type === "grad" && act.moved) {
        const [p, q] = [toS(...act.a), toS(...act.b)];
        x.save();
        x.lineWidth = 3; x.strokeStyle = "rgba(0,0,0,0.6)"; x.beginPath(); x.moveTo(...p); x.lineTo(...q); x.stroke();
        x.lineWidth = 1.5; x.strokeStyle = "#ffffff"; x.stroke();
        for (const c of [p, q]) { x.beginPath(); x.arc(c[0], c[1], 5, 0, Math.PI * 2); x.fillStyle = "#ffffff"; x.fill(); x.strokeStyle = accent; x.stroke(); }
        x.restore();
      }
      if (S.tool === "retouch" && (set.retouch.mode === "clone" || set.retouch.mode === "heal") && S.cloneSrc) {
        let c = S.cloneSrc;
        if (S.cloneOff && S.pointer) { const d = toD(...S.pointer); c = [d[0] + S.cloneOff[0], d[1] + S.cloneOff[1]]; }
        const [cx, cy] = toS(c[0], c[1]);
        x.save();
        x.lineWidth = 3; x.strokeStyle = "rgba(0,0,0,0.6)";
        const cross = () => { x.beginPath(); x.moveTo(cx - 9, cy); x.lineTo(cx + 9, cy); x.moveTo(cx, cy - 9); x.lineTo(cx, cy + 9); x.stroke(); };
        cross(); x.lineWidth = 1.5; x.strokeStyle = "#ffffff"; cross();
        x.beginPath(); x.arc(cx, cy, Math.max(4, (set.retouch.size * V.z) / 2), 0, Math.PI * 2); x.setLineDash([3, 3]); x.stroke();
        x.restore();
      }
    }
    const ants = { key: "", canvas: null, edges: null, img: null, w: 1, phase: 0, timer: 0 };
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    function antsFor() {
      const D = S.doc, sel = D && D.selection;
      if (!D || selEmpty(sel) || S.crop) { stopAnts(); return null; }
      const dpr = window.devicePixelRatio || 1;
      // At or just below screen resolution (a power of two), so the 1 px outline is drawn at 1 to 2 screen pixels and never
      // falls between sampled pixels; capped at 3072 px on the long side.
      const k = Math.min(3072 / Math.max(D.w, D.h), Math.pow(2, Math.floor(Math.log2(Math.max(1e-3, V.z * dpr)))));
      const key = `${JSON.stringify(sel)}:${D.w}x${D.h}:${k}`;
      if (ants.key !== key) {
        const w = Math.max(1, Math.round(D.w * k)), hh = Math.max(1, Math.round(D.h * k));
        const m = renderSel(sel, w, hh, w / D.w, hh / D.h, getMask);
        const a = m.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, hh).data;
        const edges = [];
        for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
          const i = y * w + xx;
          if (a[i * 4 + 3] < 128) continue;
          if (xx === 0 || y === 0 || xx === w - 1 || y === hh - 1 || a[(i - 1) * 4 + 3] < 128 || a[(i + 1) * 4 + 3] < 128 || a[(i - w) * 4 + 3] < 128 || a[(i + w) * 4 + 3] < 128) edges.push(i);
        }
        ants.key = key; ants.edges = Int32Array.from(edges); ants.w = w;
        ants.canvas = newCanvas(w, hh); ants.img = ants.canvas.getContext("2d").createImageData(w, hh);
        paintAnts();
      }
      if (!ants.timer && !reduceMotion) ants.timer = setInterval(() => { if (!alive || !visible()) return; ants.phase = (ants.phase + 1) % 8; paintAnts(); requestDraw(); }, 160);
      return ants.canvas;
    }
    function paintAnts() {
      const d = ants.img.data, w = ants.w;
      for (const i of ants.edges) { const v = (((i % w) + ((i / w) | 0) + ants.phase) >> 2) & 1 ? 0 : 255; const j = i * 4; d[j] = v; d[j + 1] = v; d[j + 2] = v; d[j + 3] = 255; }
      ants.canvas.getContext("2d").putImageData(ants.img, 0, 0);
    }
    function stopAnts() { if (ants.timer) { clearInterval(ants.timer); ants.timer = 0; } ants.key = ""; ants.canvas = null; }
    function drawCrop(x) {
      const r = S.crop.rect;
      const [x0, y0] = toS(r.x, r.y);
      const w = r.w * V.z, hh = r.h * V.z;
      x.fillStyle = "rgba(0,0,0,0.58)";
      x.beginPath(); x.rect(0, 0, stageW, stageH); x.rect(x0, y0, w, hh); x.fill("evenodd");
      const n = act && act.type === "crop-rot" ? 6 : 3;
      x.strokeStyle = "rgba(255,255,255,0.4)"; x.lineWidth = 1;
      x.beginPath();
      for (let i = 1; i < n; i++) {
        x.moveTo(Math.round(x0 + (w * i) / n) + 0.5, y0); x.lineTo(Math.round(x0 + (w * i) / n) + 0.5, y0 + hh);
        x.moveTo(x0, Math.round(y0 + (hh * i) / n) + 0.5); x.lineTo(x0 + w, Math.round(y0 + (hh * i) / n) + 0.5);
      }
      x.stroke();
      x.strokeStyle = "rgba(255,255,255,0.95)";
      x.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(w), Math.round(hh));
      x.lineWidth = 3.5; x.lineCap = "square";
      const L = Math.min(20, w / 3, hh / 3);
      x.beginPath();
      for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x0 + w, y0, -1, 1], [x0 + w, y0 + hh, -1, -1], [x0, y0 + hh, 1, -1]]) {
        x.moveTo(cx, cy + sy * L); x.lineTo(cx, cy); x.lineTo(cx + sx * L, cy);
      }
      const e = Math.min(12, w / 4, hh / 4);
      x.moveTo(x0 + w / 2 - e, y0); x.lineTo(x0 + w / 2 + e, y0);
      x.moveTo(x0 + w / 2 - e, y0 + hh); x.lineTo(x0 + w / 2 + e, y0 + hh);
      x.moveTo(x0, y0 + hh / 2 - e); x.lineTo(x0, y0 + hh / 2 + e);
      x.moveTo(x0 + w, y0 + hh / 2 - e); x.lineTo(x0 + w, y0 + hh / 2 + e);
      x.stroke();
      const label = `${Math.round(r.w)} × ${Math.round(r.h)}${S.crop.angle ? `  ·  ${S.crop.angle.toFixed(1)}°` : ""}`;
      x.font = "600 12px system-ui, sans-serif";
      const tw = x.measureText(label).width + 16;
      const ly = y0 + hh + 10 + 24 < stageH ? y0 + hh + 10 : y0 + hh - 34;
      x.fillStyle = "rgba(0,0,0,0.72)";
      roundRectPath(x, x0 + w / 2 - tw / 2, ly, tw, 24, 6); x.fill();
      x.fillStyle = "#ffffff"; x.textAlign = "center"; x.textBaseline = "middle";
      x.fillText(label, x0 + w / 2, ly + 12);
    }

    /* ---------------------------------------------------------- layers */
    const layerById = (id) => (S.doc && id ? S.doc.layers.find((l) => l.id === id) : null) || null;
    const selLayer = () => layerById(S.sel);
    const idxOf = (id) => (S.doc ? S.doc.layers.findIndex((l) => l.id === id) : -1);
    const docK = () => (S.doc ? Math.max(1, Math.max(S.doc.w, S.doc.h) / 2000) : 1);
    function mkLayer(type, props) {
      const n = S.doc ? S.doc.layers.filter((l) => l.type === type).length + 1 : 1;
      const base = type === "shape" && props.kind ? SHAPE_NAMES[props.kind] : TYPE_NAMES[type];
      return { id: uid(), type, name: n === 1 ? base : `${base} ${n}`, visible: true, locked: false, opacity: 1, blend: "source-over", x: 0, y: 0, w: 1, h: 1, rot: 0, flipX: false, flipY: false, ...props };
    }
    // Text layers keep their automatic name ("Text", "Text 2") until renamed; show their words instead.
    function lname(L) {
      if (L.type === "text" && /^Text( \d+)?$/.test(L.name) && L.text && L.text.trim()) {
        const t = L.text.trim().replace(/\s+/g, " ");
        return t.length > 28 ? `${t.slice(0, 27)}…` : t;
      }
      return L.name;
    }
    function insertLayer(L) {
      const i = idxOf(S.sel);
      if (i >= 0) S.doc.layers.splice(i + 1, 0, L); else S.doc.layers.push(L);
      S.sel = L.id;
    }
    function select(id) {
      if (S.sel === id && !selMore.length) return;
      endTextEdit();
      S.sel = id;
      if (S.maskEdit && S.maskEdit !== id) setMaskEdit(null, true);
      requestDraw();
      renderPanel();
    }
    /* ---------------------------------------------------------- several layers at once, and groups
       Groups live in the document: D.groups = [{ id, name, open }], and each member layer has L.group = its id. A group's
       members are always next to each other in D.layers (normGroups keeps it so); one level, no groups inside groups. */
    /** Every selected layer id, in stacking order (bottom first). */
    function selIds() {
      if (!S.doc || !selId) return [];
      const want = new Set([selId, ...selMore]);
      return S.doc.layers.filter((l) => want.has(l.id)).map((l) => l.id);
    }
    const selLayers = () => selIds().map(layerById).filter(Boolean);
    const isMulti = () => selMore.length > 0 && selIds().length > 1;
    const isSelected = (id) => id === selId || selMore.includes(id);
    /** Select exactly these layers; primary (or the topmost) is the one the panels show. */
    function setSels(ids, primary, quiet) {
      const have = new Set(S.doc ? S.doc.layers.map((l) => l.id) : []);
      const list = [...new Set(ids)].filter((id) => have.has(id));
      endTextEdit();
      const p = list.includes(primary) ? primary : list[list.length - 1] || null;
      selId = p;
      selMore = list.filter((id) => id !== p);
      if (S.maskEdit && S.maskEdit !== p) setMaskEdit(null, true);
      if (quiet) return;
      requestDraw();
      renderPanel();
    }
    const groupsOf = (D = S.doc) => (D && Array.isArray(D.groups) ? D.groups : []);
    const groupById = (gid, D = S.doc) => (gid ? groupsOf(D).find((g) => g.id === gid) || null : null);
    const membersOf = (gid, D = S.doc) => (D && gid ? D.layers.filter((l) => l.group === gid) : []);
    /** What a click on the canvas picks: the layer's whole group, or the layer alone. */
    const unitOf = (L) => (L.group && groupById(L.group) ? membersOf(L.group).map((l) => l.id) : [L.id]);
    /** The group whose members are exactly the selection (or null). */
    function selGroup() {
      const ids = selIds();
      if (!ids.length) return null;
      const L = layerById(ids[0]);
      const g = L && groupById(L.group);
      if (!g) return null;
      const m = membersOf(g.id);
      return m.length === ids.length && m.every((l) => isSelected(l.id)) ? g : null;
    }
    /** Keep each group's members together (at the place of its topmost member) and drop empty or unknown groups. */
    function normGroups(D) {
      if (!D || !Array.isArray(D.groups)) { if (D) for (const L of D.layers) if (L.group) delete L.group; return; }
      const known = new Set(D.groups.map((g) => g.id));
      for (const L of D.layers) if (L.group && !known.has(L.group)) delete L.group;
      D.groups = D.groups.filter((g) => D.layers.some((l) => l.group === g.id));
      for (const g of D.groups) {
        const idx = [];
        D.layers.forEach((l, i) => { if (l.group === g.id) idx.push(i); });
        if (idx[idx.length - 1] - idx[0] === idx.length - 1) continue;
        // Gather the members just under where the topmost one was.
        const members = idx.map((i) => D.layers[i]);
        const below = D.layers.slice(0, idx[idx.length - 1]).filter((l) => l.group !== g.id).length;
        const rest = D.layers.filter((l) => l.group !== g.id);
        rest.splice(below, 0, ...members);
        D.layers = rest;
      }
      if (!D.groups.length) delete D.groups;
    }
    /** Units for arranging (bottom first): the selected layers as one block where the topmost of them is, other groups
     *  as blocks, every other layer alone. */
    function arrangeUnits(D, sel) {
      const rest = D.layers.filter((l) => !sel.has(l.id));
      const units = [];
      for (const L of rest) {
        const last = units[units.length - 1];
        if (L.group && last && last.group === L.group) last.layers.push(L);
        else units.push({ group: L.group || null, layers: [L] });
      }
      const selUnit = { sel: true, layers: D.layers.filter((l) => sel.has(l.id)) };
      if (!selUnit.layers.length) return { units, selUnit: null };
      const topIdx = D.layers.findIndex((l) => l.id === selUnit.layers[selUnit.layers.length - 1].id);
      const below = D.layers.slice(0, topIdx).filter((l) => !sel.has(l.id)).length;
      let n = 0, ui = 0;
      while (ui < units.length && n + units[ui].layers.length <= below) { n += units[ui].layers.length; ui++; }
      if (n < below) ui++; // the topmost selected layer was inside another group: the block goes above that group
      units.splice(ui, 0, selUnit);
      return { units, selUnit };
    }
    /** Union of the selected layers' boxes (document pixels). */
    function selBox(ids = selIds()) {
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const id of ids) {
        const L = layerById(id);
        if (!L) continue;
        const q = bboxOf(L);
        l = Math.min(l, q.l); t = Math.min(t, q.t); r = Math.max(r, q.r); b = Math.max(b, q.b);
      }
      if (!Number.isFinite(l)) return null;
      return { l, t, r, b, cx: (l + r) / 2, cy: (t + b) / 2, w: r - l, h: b - t };
    }
    function adjTarget() {
      const L = selLayer();
      if (L && (L.type === "image" || L.type === "adjust")) return L;
      return S.doc ? S.doc.layers.find((l) => l.type === "image") || null : null;
    }
    function hitLayer(dx, dy, filter) {
      if (!S.doc) return null;
      for (let i = S.doc.layers.length - 1; i >= 0; i--) {
        const L = S.doc.layers[i];
        if (!L.visible || L.locked || L.id === S.editing || L.type === "adjust" || (filter && !filter(L))) continue;
        const tol = 4 / V.z;
        if (isLine(L) || (!hasSkew(L) && !hasPersp(L))) {
          const a = -rad(L.rot || 0), ox = dx - L.x, oy = dy - L.y;
          const lx = ox * Math.cos(a) - oy * Math.sin(a), ly = ox * Math.sin(a) + oy * Math.cos(a);
          const tolY = isLine(L) ? Math.max(10 / V.z, L.h) : tol;
          if (Math.abs(lx) <= L.w / 2 + tol && Math.abs(ly) <= L.h / 2 + tolY) return L;
          continue;
        }
        const [u, v] = docToLayer(L, dx, dy);
        if (u >= -tol / L.w && u <= 1 + tol / L.w && v >= -tol / L.h && v <= 1 + tol / L.h) return L;
      }
      return null;
    }
    const toNorm = (L, dx, dy) => docToLayer(L, dx, dy);
    /** The selection, mapped into layer L's box, for an operation to carry as its clip (null without a selection). */
    function clipFor(L) {
      const sel = S.doc && S.doc.selection;
      if (selEmpty(sel)) return null;
      return mapSel(sel, docToLayerAff(L), 1 / Math.max(1e-6, L.w));
    }
    /** Where paint goes: the mask being edited, the selected drawing layer, or a new drawing layer. */
    function paintTarget(newName) {
      const L = selLayer();
      if (S.maskEdit && L && L.id === S.maskEdit && L.lmask) {
        if (L.locked) { toast("This layer is locked."); return null; }
        return { L, target: "lmask", created: false };
      }
      if (L && L.type === "draw" && !L.locked && L.visible) return { L, target: "strokes", created: false };
      const D = S.doc;
      const N = mkLayer("draw", { name: newName, x: D.w / 2, y: D.h / 2, w: D.w, h: D.h, strokes: [] });
      insertLayer(N);
      return { L: N, target: "strokes", created: true };
    }
    function pushOp(L, target, op) {
      if (target === "lmask") L.lmask.ops.push(op);
      else if (target === "mask") (L.mask = L.mask || []).push(op);
      else if (target === "retouch") (L.retouch = L.retouch || []).push(op);
      else (L.strokes = L.strokes || []).push(op);
    }
    function dropLayer(id) { const i = idxOf(id); if (i >= 0) S.doc.layers.splice(i, 1); if (S.sel === id) S.sel = null; }
    /** A canvas made into a source (a colour-range mask): kept in memory and with the session. */
    async function addCanvasSource(c, name) {
      const blob = await canvasBlob(c, "image/png");
      const src = { id: uid(), blob, name, type: "image/png", w: c.width, h: c.height, prev: c };
      sources.set(src.id, src);
      try { await idbPut("srcs", src.id, { blob, name }); } catch { /* storage full or blocked */ }
      return src.id;
    }

    /* ---------------------------------------------------------- history */
    function initHistory(label) {
      S.hist = [{ label, doc: structuredClone(S.doc), sel: S.sel, t: Date.now() }];
      S.hi = 0;
      updateUndo();
    }
    function commit(label, o = {}) {
      if (!S.doc) return;
      normGroups(S.doc);
      const last = S.hist[S.hi];
      const snap = structuredClone(S.doc);
      if (last && JSON.stringify(last.doc) === JSON.stringify(snap)) { if (o.panel !== false) renderPanel(); return; }
      S.hist.length = S.hi + 1;
      if (o.merge && last && last.label === label && Date.now() - last.t < 1200 && S.hi > 0) S.hist[S.hi] = { label, doc: snap, sel: S.sel, more: selMore.slice(), t: Date.now() };
      else S.hist.push({ label, doc: snap, sel: S.sel, more: selMore.slice(), t: Date.now() });
      while (S.hist.length > HIST_MAX) S.hist.shift();
      S.hi = S.hist.length - 1;
      updateUndo();
      updateMeta();
      saveSoon();
      requestDraw(true);
      if (o.panel !== false) renderPanel(); else sideSoon();
    }
    function goHist(i) {
      if (!S.doc || i < 0 || i >= S.hist.length || i === S.hi) return;
      if (S.editing) endTextEdit();
      cancelAct();
      const e = S.hist[i];
      const sized = S.doc.w !== e.doc.w || S.doc.h !== e.doc.h;
      S.hi = i;
      S.doc = structuredClone(e.doc);
      S.sel = layerById(e.sel) ? e.sel : null;
      if (S.sel && e.more) selMore = e.more.filter((id) => id !== S.sel && layerById(id));
      if (S.maskEdit && !(layerById(S.maskEdit) || {}).lmask) setMaskEdit(null, true);
      if (S.cut && !cutOpOf(layerById(S.cut))) setCut(null, true);
      if (S.crop) initCrop();
      pruneCaches();
      updateUndo();
      updateMeta();
      saveSoon();
      if (sized) fitView();
      requestDraw(true);
      renderPanel();
    }
    /** Keep the current history step's selection up to date, so undoing the next edit selects what that edit acted on
     *  (a selection change alone is not a step). Skipped while a layer that is not in that step yet is selected. */
    function noteSel() {
      const e = S.hist[S.hi];
      if (!e || !S.doc) return;
      const ids = selIds();
      if (!ids.every((id) => e.doc.layers.some((l) => l.id === id))) return;
      e.sel = S.sel; e.more = selMore.slice();
    }
    for (const type of ["pointerdown", "pointermove", "keydown", "click"]) on(window, type, (e) => { if (type !== "pointermove" || e.buttons) noteSel(); }, true);
    const undo = () => goHist(S.hi - 1);
    const redo = () => goHist(S.hi + 1);
    function updateUndo() {
      undoB.disabled = !S.doc || S.hi <= 0;
      redoB.disabled = !S.doc || S.hi >= S.hist.length - 1;
      undoB.title = S.hi > 0 ? `Undo ${S.hist[S.hi].label} (${MOD}Z)` : `Undo (${MOD}Z)`;
      redoB.title = S.hi < S.hist.length - 1 ? `Redo ${S.hist[S.hi + 1].label} (⇧${MOD}Z)` : `Redo (⇧${MOD}Z)`;
    }
    function updateMeta() {
      fr.empty(!S.doc);
      if (!S.doc) { nameEl.value = ""; extEl.textContent = ""; metaEl.textContent = ""; fr.status(""); return; }
      const full = S.doc.name || "Untitled";
      const m = /\.[^.]+$/.exec(full);
      if (document.activeElement !== nameEl) nameEl.value = m ? full.slice(0, m.index) : full;
      extEl.textContent = m ? m[0] : "";
      nameEl.title = full;
      metaEl.textContent = `${S.doc.w} × ${S.doc.h}${S.doc.size ? ` · ${fmtBytes(S.doc.size)}` : ""}`;
    }

    /* ---------------------------------------------------------- tools */
    function setTool(id, keepPick, fromUser, mode) {
      if (!TOOL_BY_ID[id]) return;
      if (mode && set[id] && set[id].mode !== mode) {
        set[id].mode = mode;
        saveSettings();
        if (S.tool === id) { renderPanel(); setCursor(); requestDraw(); if (!(phoneMq.matches && fromUser)) return; }
      }
      if (!keepPick) S.pickFor = null;
      if (S.cut && id !== "move") setCut(null, true);
      // Tapping the tool you already have opens its settings sheet on a phone. Opening a file must not: the photo gets the whole screen.
      if (S.tool === id && id !== "crop") { if (phoneMq.matches && fromUser) setTab("tool", true); return; }
      endTextEdit();
      cancelAct();
      if (S.crop && id !== "crop") { S.crop = null; cropBar.hidden = true; if (S.fit) fitView(); }
      if (id !== "picker") S.prevTool = id;
      S.tool = id;
      root.dataset.tool = id;
      for (const [k, b] of toolBtns) b.setAttribute("aria-pressed", String(k === id));
      if (id === "crop" && S.doc) { if (!S.crop) initCrop(); cropBar.hidden = false; fitView(); }
      setCursor();
      if (!["hand", "zoom"].includes(id) || S.tab === "tool") S.tab = "tool";
      renderTabs();
      renderPanel();
      requestDraw();
    }
    function setCursor(c) {
      if (S.cut && !spaceDown) { canvas.style.cursor = set.cut.mode === "box" ? "crosshair" : "none"; return; }
      if (c) { canvas.style.cursor = c; return; }
      const t = S.tool;
      canvas.style.cursor = spaceDown || t === "hand" ? "grab" : t === "zoom" ? "zoom-in" : t === "text" ? "text" : t === "brush" || t === "eraser" || t === "retouch" ? "none" : t === "picker" || t === "shape" || t === "redact" || t === "select" || t === "fill" ? "crosshair" : "default";
    }
    function setCompare(v, hold) {
      if (!S.doc) return;
      S.compare = v;
      S.compareHold = Boolean(v && hold);
      compareB.setAttribute("aria-pressed", String(v));
      root.classList.toggle("is-compare", v);
      requestDraw(true);
    }

    /* ---------------------------------------------------------- pointer */
    const ptrs = new Map();
    let spaceDown = false;
    const stagePt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    on(canvas, "pointerdown", (e) => {
      if (!S.doc || S.busy) return;
      const p = stagePt(e);
      ptrs.set(e.pointerId, p);
      try { canvas.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      if (S.editing) endTextEdit();
      if (ptrs.size === 2) {
        cancelAct();
        const [a, b] = [...ptrs.values()];
        act = { type: "pinch", d0: Math.max(1, dist(a, b)), m0: mid(a, b), z0: V.z, x0: V.x, y0: V.y };
        return;
      }
      if (ptrs.size > 2 || act) return;
      e.preventDefault();
      if (e.button === 1 || (e.button === 0 && (spaceDown || S.tool === "hand"))) {
        act = { type: "pan", p0: p, x0: V.x, y0: V.y };
        setCursor("grabbing");
        return;
      }
      if (e.button !== 0) return;
      if (guideDown(p, e)) return;
      startAction(e, p);
    });
    on(canvas, "pointermove", (e) => {
      const p = stagePt(e);
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, p);
      S.pointer = e.pointerType === "mouse" || ptrs.size ? p : null;
      if (!act) { hover(p); return; }
      if (act.type === "pinch") {
        if (ptrs.size < 2) return;
        const [a, b] = [...ptrs.values()];
        const nz = clamp((act.z0 * dist(a, b)) / act.d0, 0.005, 32);
        const m = mid(a, b);
        V.x = m[0] - ((act.m0[0] - act.x0) * nz) / act.z0;
        V.y = m[1] - ((act.m0[1] - act.y0) * nz) / act.z0;
        V.z = nz;
        S.fit = false;
        updateZoom();
        requestDraw();
        return;
      }
      const evs = act.type === "stroke" && e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs.length ? evs : [e]) moveAction(ev === e ? p : stagePt(ev), e);
    });
    const endPtr = (e, cancelled) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (!act) return;
      if (act.type === "pinch") { if (ptrs.size === 0) act = null; return; }
      if (cancelled) cancelAct(); else endAction(stagePt(e), e);
    };
    on(canvas, "pointerup", (e) => endPtr(e, false));
    on(canvas, "pointercancel", (e) => endPtr(e, true));
    on(canvas, "pointerleave", () => { if (!act) { S.pointer = null; if (S.hover) { S.hover = null; } requestDraw(); } });
    onDouble(canvas, (e) => {
      if (!S.doc || S.tool !== "move") return;
      const [dx, dy] = toD(...stagePt(e));
      const L = hitLayer(dx, dy);
      if (L && L.type === "text") { if (selMore.length) setSels([L.id], L.id); startTextEdit(L); }
      else if (L && L.slot) { setSels([L.id], L.id); pickSlot(L); }
      else if (L && L.group) setSels([L.id], L.id); // a double-click goes into the group: just this layer
    });
    on(canvas, "wheel", (e) => {
      if (!S.doc) return;
      e.preventDefault();
      const p = stagePt(e);
      if (e.ctrlKey || e.metaKey) {
        const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        zoomTo(V.z * Math.exp(-d * 0.0035), p[0], p[1]);
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        V.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k;
        V.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
        S.fit = false;
        requestDraw();
      }
    }, { passive: false });

    function hover(p) {
      if (!S.doc) return;
      let cur = null;
      const L = selLayer();
      if (S.crop) {
        const c = cropZone(p);
        cur = c.kind === "h" ? (c.hx && c.hy ? (c.hx === c.hy ? "nwse-resize" : "nesw-resize") : c.hx ? "ew-resize" : "ns-resize") : c.kind === "move" ? "move" : "alias";
      } else if (isMulti() && S.tool === "move") {
        const hd = hitMultiHandle(p);
        if (hd) cur = hd.k === "mrot" ? "alias" : hd.i % 2 ? "nesw-resize" : "nwse-resize";
      } else if (L && handlesShown(L) && !L.locked) {
        const hd = hitHandle(L, p);
        if (hd) cur = hd.k === "rot" ? "alias" : hd.k === "end" ? "pointer" : hd.k === "persp" ? "crosshair" : resizeCursor(hd, L);
      }
      if (rulersOn() && (p[0] < RULER || p[1] < RULER)) { setCursor(p[0] < RULER && p[1] < RULER ? undefined : p[1] < RULER ? "ns-resize" : "ew-resize"); requestDraw(); return; }
      if (!cur && guidesOn() && S.tool === "move") {
        const G = docGuides(), tol = coarse ? 10 : 4;
        if (G.x.some((v) => Math.abs(v * V.z + V.x - p[0]) <= tol)) cur = "ew-resize";
        else if (G.y.some((v) => Math.abs(v * V.z + V.y - p[1]) <= tol)) cur = "ns-resize";
      }
      let hov = null;
      if (S.tool === "move" || S.tool === "text") {
        const [dx, dy] = toD(...p);
        const H = hitLayer(dx, dy, S.tool === "text" ? (l) => l.type === "text" : null);
        hov = H ? H.id : null;
        if (!cur && H && S.tool === "move") cur = "move";
      }
      if (hov !== S.hover) { S.hover = hov; requestDraw(); }
      setCursor(cur || undefined);
      if (S.tool === "brush" || S.tool === "eraser" || S.tool === "retouch" || S.cut) requestDraw();
    }
    function resizeCursor(hd, L) {
      const a = normAngle(deg(Math.atan2(hd.hy, hd.hx)) + (L.rot || 0));
      const k = Math.round((((a % 180) + 180) % 180) / 45) % 4;
      return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][k];
    }

    function startAction(e, p) {
      const [dx, dy] = toD(...p);
      const L = selLayer();
      const tool = S.tool;
      if (S.cut) { cutDown(dx, dy); return; }
      if (tool === "crop") { cropDown(p); return; }
      if (tool === "zoom") { zoomBy(e.altKey ? 1 / 1.6 : 1.6, p[0], p[1]); return; }
      if (tool === "picker") { pickColor(dx, dy); return; }
      if (tool === "brush" || tool === "eraser") { strokeDown(dx, dy); return; }
      if (tool === "select") { selectDown(e, dx, dy, p); return; }
      if (tool === "fill") { fillDown(e, dx, dy, p); return; }
      if (tool === "retouch") { retouchDown(e, dx, dy); return; }
      if (isMulti() && tool === "move") {
        const hd = hitMultiHandle(p);
        if (hd) { multiDown(hd, p); return; }
      } else if (L && handlesShown(L) && !L.locked) {
        const hd = hitHandle(L, p);
        if (hd) { transformDown(L, hd, p, e); return; }
      }
      if (tool === "shape" || tool === "redact") {
        const want = tool;
        const hit = hitLayer(dx, dy, (l) => l.type === want);
        if (hit) { select(hit.id); moveDown(hit, p); return; }
        createDown(tool, dx, dy, p);
        return;
      }
      if (tool === "text") {
        const hit = hitLayer(dx, dy, (l) => l.type === "text");
        if (hit) { select(hit.id); moveDown(hit, p, true); return; }
        createText(dx, dy);
        return;
      }
      const hit = hitLayer(dx, dy);
      const plus = e.shiftKey, deep = e.metaKey || e.ctrlKey;
      if (!hit && isMulti() && !plus && !deep) {
        // Inside the box around several layers, a drag moves them all.
        const B = selBox();
        if (B && dx >= B.l && dx <= B.r && dy >= B.t && dy <= B.b && layerById(S.sel)) { moveDown(layerById(S.sel), p); return; }
      }
      if (!hit) {
        // A drag on an empty spot selects every layer it touches (Shift or ⌘ adds to the selection).
        if (!plus && !deep && S.sel) select(null);
        act = { type: "marq", p0: p, a: [dx, dy], b: [dx, dy], add: plus || deep, base: selIds(), moved: false };
        return;
      }
      // A click picks the layer's whole group; ⌘/Ctrl-click picks the layer inside it; Shift-click adds or removes.
      const unit = deep && hit.group ? [hit.id] : unitOf(hit);
      if (plus) {
        const ids = selIds(), allIn = unit.every(isSelected);
        setSels(allIn ? ids.filter((id) => !unit.includes(id)) : [...ids, ...unit], allIn ? (S.sel && !unit.includes(S.sel) ? S.sel : undefined) : hit.id);
        return;
      }
      const keep = isMulti() && !(deep && hit.group) && unit.every(isSelected);
      if (keep) { if (S.sel !== hit.id) setSels(selIds(), hit.id); }
      else if (unit.length > 1 || S.sel !== hit.id || selMore.length) setSels(unit, hit.id);
      moveDown(hit, p);
    }
    function snapTargets(L) {
      const D = S.doc;
      const skip = L instanceof Set ? L : new Set([L.id]);
      const xs = [0, D.w / 2, D.w], ys = [0, D.h / 2, D.h];
      if (guidesOn()) { const G = docGuides(); xs.push(...G.x); ys.push(...G.y); }
      for (const o of D.layers) {
        if (skip.has(o.id) || !o.visible) continue;
        const b = bboxOf(o);
        xs.push(b.l, b.cx, b.r);
        ys.push(b.t, b.cy, b.b);
      }
      return { xs, ys };
    }
    function snap1(vals, cands) {
      const thr = 6 / V.z;
      let best = null;
      for (const v of vals) for (const t of cands) { const d = t - v; if (Math.abs(d) < thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, v: t }; }
      return best;
    }
    function moveDown(L, p, editOnClick) {
      if (L.locked) { toast("This layer is locked. Unlock it in Layers to move it."); return; }
      const ids = isMulti() && isSelected(L.id) ? selIds().filter((id) => !layerById(id).locked) : [L.id];
      if (ids.length > 1) {
        act = { type: "move", id: L.id, ids, L0s: new Map(ids.map((id) => [id, structuredClone(layerById(id))])), p0: p, moved: false, snaps: snapTargets(new Set(ids)), bb0: selBox(ids) };
        return;
      }
      act = { type: "move", id: L.id, p0: p, L0: structuredClone(L), moved: false, snaps: snapTargets(L), bb0: bboxOf(L), editOnClick };
    }
    /* The selection box of several layers: corners scale them together (keeping their shapes), the round handle turns
       them about its centre. */
    function multiHandles() {
      const B = selBox();
      if (!B) return [];
      const C = [[B.l, B.t], [B.r, B.t], [B.r, B.b], [B.l, B.b]].map(([a, b]) => toS(a, b));
      const out = C.map((p, i) => ({ k: "mscale", i, p }));
      const top = mid(C[0], C[1]);
      out.push({ k: "mrot", p: [top[0], top[1] - (coarse ? 40 : 26)], base: top });
      return out;
    }
    function hitMultiHandle(p) {
      if (selLayers().some((l) => l.locked)) return null;
      const tol = coarse ? 24 : 9;
      let best = null, bd = Infinity;
      for (const hd of multiHandles()) { const d = dist(hd.p, p); if (d <= tol && d < bd) { best = hd; bd = d; } }
      return best;
    }
    function multiDown(hd, p) {
      const ids = selIds();
      act = { type: hd.k, hd, ids, L0s: new Map(ids.map((id) => [id, structuredClone(layerById(id))])), box0: selBox(ids), p0: p, moved: false };
    }
    /** Layer L (whose state before the drag is L0) scaled by f about document point A, with its text size, outlines,
     *  corners and effects. */
    function scaleLayerFrom(L, L0, A, f) {
      L.x = A[0] + (L0.x - A[0]) * f;
      L.y = A[1] + (L0.y - A[1]) * f;
      if (L0.type === "text") {
        L.size = Math.max(1, L0.size * f);
        if (L0.wrap > 0) L.wrap = L0.wrap * f;
        L.stroke = { ...L0.stroke, width: L0.stroke.width * f };
        L.shadow = { ...L0.shadow, blur: L0.shadow.blur * f, x: L0.shadow.x * f, y: L0.shadow.y * f };
        fitText(L);
      } else {
        L.w = Math.max(1, L0.w * f);
        L.h = Math.max(1, L0.h * f);
        if (L0.type === "shape") {
          L.stroke = { ...L0.stroke, width: L0.stroke.width * f };
          L.radius = (L0.radius || 0) * f;
          if (isLine(L)) L.h = Math.max(2, L.stroke.width);
        }
        if (L0.type === "redact" && L0.strength) L.strength = L0.strength * f;
      }
      if (L0.fx) {
        L.fx = structuredClone(L0.fx);
        const { shadow: sh, glow: gl, stroke: st } = L.fx;
        if (sh) { sh.blur *= f; sh.x *= f; sh.y *= f; }
        if (gl) gl.size *= f;
        if (st) st.width *= f;
      }
    }
    /** Layers whose boxes touch the document rectangle a–b (the marquee), with their groups. */
    function layersInBox(a, b) {
      const l = Math.min(a[0], b[0]), r = Math.max(a[0], b[0]), t = Math.min(a[1], b[1]), bt = Math.max(a[1], b[1]);
      const out = [];
      for (const L of S.doc.layers) {
        if (!L.visible || L.locked || L.type === "adjust") continue;
        const q = bboxOf(L);
        if (q.r < l || q.l > r || q.b < t || q.t > bt) continue;
        for (const id of unitOf(L)) if (!out.includes(id)) out.push(id);
      }
      return out;
    }
    function transformDown(L, hd, p, e) {
      let type = hd.k === "rot" ? "rotate" : hd.k === "end" ? "end" : hd.k === "persp" ? "persp" : "scale";
      // ⌘/Ctrl-drag: a corner distorts (perspective), the top or bottom edge skews.
      if (type === "scale" && e && (e.metaKey || e.ctrlKey) && L.type !== "text") {
        if (hd.hx && hd.hy) type = "persp";
        else if (hd.hy && !hd.hx) type = "skew";
        else if (hd.hx && !hd.hy) type = "skewy";
      }
      act = { type, id: L.id, hd, L0: structuredClone(L), p0: p, c0: toS(L.x, L.y), moved: false };
    }
    /* Selections: rectangle, ellipse, lasso and magic wand. Shift adds, Alt subtracts, Shift+Alt intersects. */
    function selOpOf(e) {
      if (e && e.shiftKey && e.altKey) return "int";
      if (e && e.shiftKey) return "add";
      if (e && e.altKey) return "sub";
      return set.select.op;
    }
    function selectDown(e, dx, dy, p) {
      const op = selOpOf(e);
      if (set.select.mode === "wand") { wandAt(dx, dy, op); return; }
      act = { type: "sel", mode: set.select.mode, op, a: [dx, dy], b: [dx, dy], pts: [+dx.toFixed(2), +dy.toFixed(2)], p0: p, moved: false };
    }
    /** cur combined with a new part ({ kind, … }) by op: "new" replaces, "add", "sub" or "int". */
    function combineSel(cur, op, part) {
      const empty = selEmpty(cur);
      if (op === "new" || (empty && op === "add")) return { ops: [{ mode: "add", ...part }], inv: false, feather: 0 };
      if (empty) return null; // nothing to take from or to intersect with
      const base = cur.inv || cur.feather ? [{ mode: "add", kind: "sel", sel: cur }] : cur.ops.slice();
      return { ops: base.concat([{ mode: op, ...part }]), inv: false, feather: 0 };
    }
    function setSelection(sel, label) {
      if (!S.doc) return;
      S.doc.selection = sel && !selEmpty(sel) ? sel : null;
      commit(label, { panel: S.tab === "tool" });
      requestDraw();
    }
    const fullSel = () => ({ ops: [{ mode: "add", kind: "poly", pts: rectPts(0, 0, S.doc.w, S.doc.h) }], inv: false, feather: 0 });
    function selectAll() { if (S.doc) setSelection(fullSel(), "Select all"); }
    /** ⌥⌘A: every visible, unlocked layer (adjustment layers are not on the canvas, so not these). */
    function selectAllLayers() {
      if (!S.doc) return;
      const ids = S.doc.layers.filter((l) => l.visible && !l.locked && l.type !== "adjust").map((l) => l.id);
      if (!ids.length) { toast("There are no unlocked layers to select.", "info"); return; }
      if (S.tool !== "move") setTool("move");
      setSels(ids, ids.includes(S.sel) ? S.sel : undefined);
    }
    function deselect() { if (S.doc && S.doc.selection) setSelection(null, "Deselect"); }
    function invertSel() {
      if (!S.doc) return;
      const cur = S.doc.selection;
      setSelection(selEmpty(cur) ? fullSel() : { ...cur, inv: !cur.inv }, "Invert selection");
    }
    const freshCompose = () => { if (needCompose && S.doc) { needCompose = false; recompose(); } };
    /** A colour-range selection part from the composite picture: the wand at a point, or the background from the edges. */
    async function rangePart(o) {
      const D = S.doc;
      freshCompose();
      const kx = docCanvas.width / D.w, ky = docCanvas.height / D.h;
      const r = await floodMask(docCanvas, { ...o, px: (o.px || 0) * kx, py: (o.py || 0) * ky });
      if (!r.count) return null;
      const id = await addCanvasSource(r.canvas, "selection");
      return { kind: "mask", src: id, m: [D.w, 0, 0, D.h, 0, 0], count: r.count };
    }
    async function wandAt(dx, dy, op) {
      const D = S.doc;
      if (dx < 0 || dy < 0 || dx >= D.w || dy >= D.h) { toast("Click inside the image to select by colour."); return; }
      setBusy("Selecting…");
      try {
        const part = await rangePart({ mode: "point", px: dx, py: dy, tol: set.select.tol, contiguous: set.select.contiguous });
        if (!part) { toast("Nothing to select there."); return; }
        delete part.count;
        setSelection(combineSel(D.selection, op, part), "Magic wand");
      } catch (err) { toast(`Could not select: ${err && err.message ? err.message : err}`, "err"); } finally { setBusy(null); }
    }
    async function selectBackground() {
      if (!S.doc) return;
      setBusy("Finding the background…");
      try {
        const part = await rangePart({ mode: "border", tol: set.bgTol });
        if (!part) { toast("No plain background found at the edges. Try a higher tolerance."); return; }
        delete part.count;
        setSelection(combineSel(null, "new", part), "Select background");
      } catch (err) { toast(`Could not select: ${err && err.message ? err.message : err}`, "err"); } finally { setBusy(null); }
    }
    /* Gradient and paint bucket. */
    function fillDown(e, dx, dy, p) {
      const f = set.fill;
      if (f.mode === "bucket") { bucketAt(dx, dy); return; }
      const T = paintTarget("Gradient");
      if (!T) return;
      const L = T.L, a = toNorm(L, dx, dy).map((v) => +v.toFixed(5));
      const op = T.target === "lmask"
        ? { id: uid(), tool: "gradient", kind: f.kind, a, b: a.slice(), hide: set.mask.hide }
        : { id: uid(), tool: "gradient", kind: f.kind, a, b: a.slice(), c1: set.brush.color, c2: f.to === "color" ? f.c2 : null, opacity: f.opacity };
      const clip = clipFor(L);
      if (clip) op.clip = clip;
      S.live = { layerId: L.id, target: T.target, stroke: op };
      act = { type: "grad", id: L.id, created: T.created, a: [dx, dy], b: [dx, dy], p0: p, moved: false };
      requestDraw(true);
    }
    async function bucketAt(dx, dy) {
      const D = S.doc, f = set.fill;
      if (dx < 0 || dy < 0 || dx >= D.w || dy >= D.h) { toast("Click inside the image to fill."); return; }
      freshCompose();
      const T = paintTarget("Fill");
      if (!T) return;
      setBusy("Filling…");
      try {
        const part = await rangePart({ mode: "point", px: dx, py: dy, tol: f.tol, contiguous: f.contiguous });
        if (!part) throw new Error("Nothing to fill there.");
        delete part.count;
        const region = selEmpty(D.selection) ? { ops: [{ mode: "add", ...part }], inv: false, feather: 0 } : { ops: [{ mode: "add", kind: "sel", sel: D.selection }, { mode: "int", ...part }], inv: false, feather: 0 };
        const clip = mapSel(region, docToLayerAff(T.L), 1 / Math.max(1e-6, T.L.w));
        pushOp(T.L, T.target, T.target === "lmask" ? { id: uid(), tool: "fill", hide: set.mask.hide, clip } : { id: uid(), tool: "fill", color: set.brush.color, opacity: f.opacity, clip });
        commit("Paint bucket", { panel: T.created });
      } catch (err) {
        if (T.created) dropLayer(T.L.id);
        toast(err && err.message ? err.message : String(err), "err");
        requestDraw(true);
      } finally { setBusy(null); }
    }
    /* Retouching brushes on a photo layer. */
    function retouchDown(e, dx, dy) {
      const L = activeLayer((l) => l.type === "image"), b = set.retouch, mode = b.mode;
      if (!L || L.type !== "image") { toast("Select a photo layer to retouch it."); return; }
      if (L.locked) { toast("This layer is locked."); return; }
      const needsSrc = mode === "clone" || mode === "heal";
      if (needsSrc && (e.altKey || S.pickSrc)) {
        S.cloneSrc = [dx, dy]; S.cloneOff = null; S.pickSrc = false;
        toast(coarse ? "Source set. Now paint where it should go." : "Source set. Now paint where it should go.");
        renderPanel(); requestDraw();
        return;
      }
      if (needsSrc && !S.cloneSrc) { toast(coarse ? "Tap “Set source”, then tap the spot to copy from." : "Alt-click the spot to copy from first."); return; }
      const [u, v] = toNorm(L, dx, dy);
      const op = { id: uid(), tool: mode, pts: [+u.toFixed(5), +v.toFixed(5)], size: b.size / L.w, hard: b.hard, amt: b.amt };
      if (needsSrc) {
        if (!S.cloneOff) S.cloneOff = [S.cloneSrc[0] - dx, S.cloneSrc[1] - dy]; // aligned: the offset stays for later strokes
        const [su, sv] = toNorm(L, dx + S.cloneOff[0], dy + S.cloneOff[1]);
        op.off = [+(su - u).toFixed(5), +(sv - v).toFixed(5)];
      }
      const clip = clipFor(L);
      if (clip) op.clip = clip;
      S.live = { layerId: L.id, target: "retouch", stroke: op };
      act = { type: "stroke", id: L.id, created: false, last: [dx, dy] };
      requestDraw(true);
    }
    /** Spot healing: the nearby patch whose surroundings best match the stroke's surroundings (12 directions, 3 distances). */
    function spotOffset(L, op) {
      const src = sources.get(L.src);
      const img = src ? retouchedPreview(L, src).img : null;
      if (!img) return [0.05, 0];
      const W = img.width, H = img.height;
      const B = strokeBox(op, W, H, 0);
      if (B.w < 1 || B.h < 1) return [0.05, 0];
      const ring = Math.max(3, Math.round((op.size * W) / 4));
      const R = strokeBox(op, W, H, ring);
      const M = strokeMaskData(op, W, H, R, getMask);
      const D0 = Math.max(B.w, B.h) * 1.1 + ring;
      const reach = Math.ceil(D0 * 2.2 + 2);
      const gx = clamp(R.x0 - reach, 0, W), gy = clamp(R.y0 - reach, 0, H);
      const gw = clamp(R.x0 + R.w + reach, 0, W) - gx, gh = clamp(R.y0 + R.h + reach, 0, H) - gy;
      const t = newCanvas(gw, gh), tx = t.getContext("2d", { willReadFrequently: true });
      tx.drawImage(img, -gx, -gy);
      const G = tx.getImageData(0, 0, gw, gh).data;
      const step = Math.max(1, Math.floor(Math.sqrt((R.w * R.h) / 2500)));
      const ringPts = [], inPts = [];
      for (let y = 0; y < R.h; y += step) for (let x = 0; x < R.w; x += step) {
        const m = M[(y * R.w + x) * 4 + 3];
        (m < 8 ? ringPts : m > 128 ? inPts : []).push(R.x0 + x - gx, R.y0 + y - gy);
      }
      const px = (x, y) => (y * gw + x) * 4;
      let best = null;
      for (const k of [1, 1.5, 2.1]) for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2, ox = Math.round(Math.cos(a) * D0 * k), oy = Math.round(Math.sin(a) * D0 * k);
        if (R.x0 + ox < gx || R.y0 + oy < gy || R.x0 + R.w + ox > gx + gw || R.y0 + R.h + oy > gy + gh) continue;
        let diff = 0, n = 0;
        for (let j = 0; j < ringPts.length; j += 2) {
          const q = px(ringPts[j], ringPts[j + 1]), r = px(ringPts[j] + ox, ringPts[j + 1] + oy);
          diff += Math.abs(G[q] - G[r]) + Math.abs(G[q + 1] - G[r + 1]) + Math.abs(G[q + 2] - G[r + 2]); n++;
        }
        let s1 = 0, s2 = 0, m = 0;
        for (let j = 0; j < inPts.length; j += 2) { const r = px(inPts[j] + ox, inPts[j + 1] + oy); const l = G[r] * 0.3 + G[r + 1] * 0.59 + G[r + 2] * 0.11; s1 += l; s2 += l * l; m++; }
        const sd = m ? Math.sqrt(Math.max(0, s2 / m - (s1 / m) ** 2)) : 0;
        const score = (n ? diff / n : 0) + sd * 0.8 + k * 4;
        if (!best || score < best.score) best = { score, ox, oy };
      }
      if (!best) best = { ox: Math.round(D0 * (B.x0 + B.w / 2 < W / 2 ? 1 : -1)), oy: 0 };
      return [+(best.ox / W).toFixed(5), +(best.oy / H).toFixed(5)];
    }
    function createDown(tool, dx, dy, p) {
      const k = docK();
      let L;
      if (tool === "shape") {
        const d = set.shape;
        const sw = Math.max(1, Math.round(d.stroke.width * k));
        L = mkLayer("shape", { kind: d.kind, fill: { ...d.fill }, stroke: { ...d.stroke, width: sw }, radius: d.kind === "rect" || d.kind === "bubble" ? Math.round(d.radius * k) : 0, sides: d.sides, points: d.points, inner: d.inner, x: dx, y: dy, w: 1, h: isLine({ type: "shape", kind: d.kind }) ? Math.max(2, sw) : 1 });
      } else {
        const d = set.redact;
        L = mkLayer("redact", { mode: d.mode, strength: Math.round(d.strength * k), color: d.color, x: dx, y: dy, w: 1, h: 1 });
      }
      insertLayer(L);
      act = { type: "create", id: L.id, a: [dx, dy], p0: p, moved: false };
      requestDraw(true);
    }
    function createText(dx, dy) {
      const d = set.text;
      const size = d.size > 0 ? d.size : Math.max(12, Math.round(Math.min(S.doc.w, S.doc.h) * 0.08));
      const k = size / 96;
      const L = mkLayer("text", {
        text: "Your text", font: d.font, size, weight: d.weight, italic: d.italic, color: d.color, align: d.align, lineHeight: d.lineHeight, letterSpacing: d.letterSpacing,
        curve: d.curve || 0, deco: d.deco || "none", caps: Boolean(d.caps), hollow: Boolean(d.hollow),
        stroke: { ...d.stroke, width: Math.max(1, Math.round(d.stroke.width * k)) }, shadow: { ...d.shadow, blur: Math.round(d.shadow.blur * k), x: Math.round(d.shadow.x * k), y: Math.round(d.shadow.y * k) }, bg: { ...d.bg },
        x: dx, y: dy,
      });
      fitText(L);
      insertLayer(L);
      commit("Add text", { panel: true });
      startTextEdit(L, true);
    }
    function strokeDown(dx, dy) {
      let L = selLayer();
      const eraser = S.tool === "eraser";
      let created = false, target = "strokes", newMask = false;
      if (S.maskEdit && L && L.id === S.maskEdit && L.lmask) {
        if (L.locked) { toast("This layer is locked."); return; }
        target = "lmask";
      } else if (eraser) {
        if (!L || L.type === "redact") { toast("Select a layer to erase."); return; }
        if (L.locked) { toast("This layer is locked."); return; }
        if (L.type === "draw") target = "strokes";
        else if (L.type === "image") target = "mask";
        else {
          // Text, shapes and adjustment layers erase through a layer mask, so they stay editable.
          if (!L.lmask) { L.lmask = { fill: 255, inv: false, on: true, ops: [] }; newMask = true; }
          target = "lmask";
        }
      } else if (!L || L.type !== "draw" || L.locked || !L.visible) {
        L = mkLayer("draw", { x: S.doc.w / 2, y: S.doc.h / 2, w: S.doc.w, h: S.doc.h, strokes: [] });
        insertLayer(L);
        created = true;
      }
      const b = eraser ? set.eraser : set.brush;
      const [u, v] = toNorm(L, dx, dy);
      const stroke = { id: uid(), tool: eraser ? "eraser" : b.mode === "highlighter" ? "highlighter" : "brush", color: b.color, size: b.size / L.w, hard: b.hard, opacity: eraser ? 1 : b.opacity, pts: [+u.toFixed(5), +v.toFixed(5)] };
      if (target === "lmask") {
        stroke.tool = "brush";
        stroke.hide = S.maskEdit === L.id ? (eraser ? !set.mask.hide : set.mask.hide) : true;
      }
      const clip = clipFor(L);
      if (clip) stroke.clip = clip;
      S.live = { layerId: L.id, target, stroke };
      act = { type: "stroke", id: L.id, created, newMask, last: [dx, dy] };
      requestDraw(true);
    }

    function moveAction(p, e) {
      const L = act.id ? layerById(act.id) : null;
      switch (act.type) {
        case "guide": guideMove(p, e); return;
        case "cut": {
          const d = toD(...p), last = act.pts[act.pts.length - 1];
          if (act.box) act.pts[1] = d;
          else if (Math.hypot(d[0] - last[0], d[1] - last[1]) * V.z >= 2) act.pts.push(d);
          requestDraw();
          return;
        }
        case "pan":
          V.x = act.x0 + p[0] - act.p0[0]; V.y = act.y0 + p[1] - act.p0[1]; S.fit = false; requestDraw(); return;
        case "move": {
          if (!L) return;
          if (!act.moved && dist(p, act.p0) < 3) return;
          act.moved = true;
          let ddx = (p[0] - act.p0[0]) / V.z, ddy = (p[1] - act.p0[1]) / V.z;
          if (e.shiftKey) { if (Math.abs(ddx) > Math.abs(ddy)) ddy = 0; else ddx = 0; }
          S.guides = [];
          if (!(e.metaKey || e.ctrlKey)) {
            const b = act.bb0;
            const sx = e.shiftKey && ddx === 0 ? null : snap1([b.l + ddx, b.cx + ddx, b.r + ddx], act.snaps.xs);
            const sy = e.shiftKey && ddy === 0 ? null : snap1([b.t + ddy, b.cy + ddy, b.b + ddy], act.snaps.ys);
            if (sx) { ddx += sx.d; S.guides.push({ x: sx.v }); }
            if (sy) { ddy += sy.d; S.guides.push({ y: sy.v }); }
          }
          if (act.L0s) {
            for (const [id, L0] of act.L0s) { const X = layerById(id); if (X) { X.x = L0.x + ddx; X.y = L0.y + ddy; } }
          } else { L.x = act.L0.x + ddx; L.y = act.L0.y + ddy; }
          requestDraw(true);
          return;
        }
        case "marq": {
          if (!act.moved && dist(p, act.p0) < 3) return;
          act.moved = true;
          act.b = toD(...p);
          const ids = layersInBox(act.a, act.b);
          act.hits = ids;
          requestDraw();
          return;
        }
        case "mscale": {
          const B = act.box0, C = [[B.l, B.t], [B.r, B.t], [B.r, B.b], [B.l, B.b]];
          const i = act.hd.i, A = e.altKey ? [B.cx, B.cy] : C[(i + 2) % 4], Q = C[i];
          const [px, py] = toD(...p);
          const vx = Q[0] - A[0], vy = Q[1] - A[1];
          const f = clamp(((px - A[0]) * vx + (py - A[1]) * vy) / (vx * vx + vy * vy || 1), 0.02, 50);
          for (const [id, L0] of act.L0s) { const X = layerById(id); if (X) scaleLayerFrom(X, L0, A, f); }
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "mrot": {
          const B = act.box0, c = toS(B.cx, B.cy);
          let da = deg(Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(act.p0[1] - c[1], act.p0[0] - c[0]));
          if (e.shiftKey) da = Math.round(da / 15) * 15;
          for (const [id, L0] of act.L0s) {
            const X = layerById(id);
            if (!X) continue;
            [X.x, X.y] = rotAbout(L0.x, L0.y, B.cx, B.cy, da);
            X.rot = normAngle((L0.rot || 0) + da);
          }
          act.ang = da;
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "scale": return scaleMove(L, p, e);
        case "rotate": {
          const a0 = Math.atan2(act.p0[1] - act.c0[1], act.p0[0] - act.c0[0]);
          const a1 = Math.atan2(p[1] - act.c0[1], p[0] - act.c0[0]);
          let r = (act.L0.rot || 0) + deg(a1 - a0);
          if (e.shiftKey) r = Math.round(r / 15) * 15;
          else { const near = Math.round(r / 90) * 90; if (Math.abs(r - near) < 1.5) r = near; }
          L.rot = normAngle(r);
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "end": {
          const L0 = act.L0;
          const O = rotAbout(L0.x - act.hd.e * (L0.w / 2), L0.y, L0.x, L0.y, L0.rot || 0);
          let [nx, ny] = toD(...p);
          if (e.shiftKey) { const len = Math.hypot(nx - O[0], ny - O[1]); const a = rad(Math.round(deg(Math.atan2(ny - O[1], nx - O[0])) / 15) * 15); nx = O[0] + len * Math.cos(a); ny = O[1] + len * Math.sin(a); }
          setLine(L, act.hd.e === 1 ? O : [nx, ny], act.hd.e === 1 ? [nx, ny] : O);
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "create": {
          if (!L) return;
          if (!act.moved && dist(p, act.p0) < 4) return;
          act.moved = true;
          let [x2, y2] = toD(...p);
          const [x1, y1] = act.a;
          if (isLine(L)) {
            if (e.shiftKey) { const len = Math.hypot(x2 - x1, y2 - y1); const a = rad(Math.round(deg(Math.atan2(y2 - y1, x2 - x1)) / 15) * 15); x2 = x1 + len * Math.cos(a); y2 = y1 + len * Math.sin(a); }
            setLine(L, [x1, y1], [x2, y2]);
          } else {
            let w = x2 - x1, hh = y2 - y1;
            if (e.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(hh)); w = Math.sign(w || 1) * m; hh = Math.sign(hh || 1) * m; }
            if (e.altKey) { L.x = x1; L.y = y1; L.w = Math.max(1, Math.abs(w) * 2); L.h = Math.max(1, Math.abs(hh) * 2); }
            else { L.x = x1 + w / 2; L.y = y1 + hh / 2; L.w = Math.max(1, Math.abs(w)); L.h = Math.max(1, Math.abs(hh)); }
          }
          requestDraw(true);
          return;
        }
        case "stroke": {
          const [dx, dy] = toD(...p);
          if (Math.hypot(dx - act.last[0], dy - act.last[1]) * V.z < 0.75) return;
          act.last = [dx, dy];
          const T = layerById(S.live.layerId);
          if (!T) return;
          const [u, v] = toNorm(T, dx, dy);
          S.live.stroke.pts.push(+u.toFixed(5), +v.toFixed(5));
          requestDraw(true);
          return;
        }
        case "sel": {
          if (!act.moved && dist(p, act.p0) < 3) return;
          act.moved = true;
          const [dx, dy] = toD(...p);
          if (act.mode === "lasso") {
            const n = act.pts.length;
            if (Math.hypot(dx - act.pts[n - 2], dy - act.pts[n - 1]) * V.z >= 2) act.pts.push(+dx.toFixed(2), +dy.toFixed(2));
          } else {
            act.b = [dx, dy];
          }
          requestDraw();
          return;
        }
        case "grad": {
          if (!act.moved && dist(p, act.p0) < 3) return;
          act.moved = true;
          let [bx, by] = toD(...p);
          if (e.shiftKey) { const len = Math.hypot(bx - act.a[0], by - act.a[1]); const a = rad(Math.round(deg(Math.atan2(by - act.a[1], bx - act.a[0])) / 45) * 45); bx = act.a[0] + len * Math.cos(a); by = act.a[1] + len * Math.sin(a); }
          act.b = [bx, by];
          const T = layerById(S.live && S.live.layerId);
          if (T) S.live.stroke.b = toNorm(T, bx, by).map((v) => +v.toFixed(5));
          requestDraw(true);
          return;
        }
        case "persp": {
          if (!L) return;
          const L0 = act.L0, hd = act.hd;
          const fu = hd.hx > 0 ? 1 : 0, fv = hd.hy > 0 ? 1 : 0;
          const cu = L0.flipX ? 1 - fu : fu, cv = L0.flipY ? 1 - fv : fv;
          const j = cu === 0 ? (cv === 0 ? 0 : 3) : (cv === 0 ? 1 : 2);
          const q = docToLayer({ ...L0, persp: null }, ...toD(...p));
          const P = (L0.persp || [0, 0, 0, 0, 0, 0, 0, 0]).slice();
          P[2 * j] = +clamp(q[0] - cu, -1.5, 1.5).toFixed(5);
          P[2 * j + 1] = +clamp(q[1] - cv, -1.5, 1.5).toFixed(5);
          L.persp = P;
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "skew": {
          if (!L) return;
          const L0 = act.L0, r0 = rad(L0.rot || 0);
          const [ax, ay] = toD(...act.p0), [bx, by] = toD(...p);
          const ddx = bx - ax, ddy = by - ay;
          const lx = ddx * Math.cos(r0) + ddy * Math.sin(r0);
          const t = skewT(L0) + (act.hd.hy * lx) / Math.max(1, L0.h / 2);
          let sk = clamp(deg(Math.atan(t)), -70, 70);
          if (e.shiftKey) sk = Math.round(sk / 5) * 5;
          skewSet(L, "x", sk);
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "skewy": {
          if (!L) return;
          const L0 = act.L0, r0 = rad(L0.rot || 0);
          const [ax, ay] = toD(...act.p0), [bx, by] = toD(...p);
          const ddx = bx - ax, ddy = by - ay;
          const ly = -ddx * Math.sin(r0) + ddy * Math.cos(r0);
          const t = skewY(L0) + (act.hd.hx * ly) / Math.max(1, L0.w / 2);
          let sk = clamp(deg(Math.atan(t)), -70, 70);
          if (e.shiftKey) sk = Math.round(sk / 5) * 5;
          skewSet(L, "y", sk);
          act.moved = true;
          requestDraw(true);
          return;
        }
        case "crop-move": case "crop-h": case "crop-rot": cropMove(p, e); return;
      }
    }
    function setLine(L, A, B) {
      L.x = (A[0] + B[0]) / 2; L.y = (A[1] + B[1]) / 2;
      L.w = Math.max(1, Math.hypot(B[0] - A[0], B[1] - A[1]));
      L.h = Math.max(2, L.stroke.width);
      L.rot = normAngle(deg(Math.atan2(B[1] - A[1], B[0] - A[0])));
    }
    function scaleMove(L, p, e) {
      const L0 = act.L0, hd = act.hd;
      const [dx, dy] = toD(...p);
      const r0 = rad(L0.rot || 0), c = Math.cos(r0), s = Math.sin(r0);
      const ox = dx - L0.x, oy = dy - L0.y;
      const lx = ox * c + oy * s, ly = -ox * s + oy * c;
      const { hx, hy } = hd;
      const alt = e.altKey;
      const minS = Math.max(1, 4 / V.z);
      let w = L0.w, hh = L0.h;
      if (hx) w = Math.max(minS, alt ? 2 * hx * lx : hx * lx + L0.w / 2);
      if (hy) hh = Math.max(minS, alt ? 2 * hy * ly : hy * ly + L0.h / 2);
      if (L0.type === "text" && hx && !hy && !e.shiftKey) {
        // A side handle on text sets the width the lines wrap at (the size stays); the top edge stays put.
        const pad = textMetrics(L0, true).pad;
        L.wrap = Math.max(L0.size * 0.6, w - pad * 2);
        fitText(L);
        const ww = L.w, h2 = L.h;
        const ccx = alt ? 0 : -hx * (L0.w / 2) + hx * (ww / 2), ccy = (h2 - L0.h) / 2;
        L.x = L0.x + ccx * c - ccy * s;
        L.y = L0.y + ccx * s + ccy * c;
        act.moved = true;
        act.wrapped = true;
        requestDraw(true);
        return;
      }
      if (e.shiftKey || L0.type === "text" || (coarse && hx && hy)) { // no Shift on a phone: corners keep the shape
        const f = hx && hy ? Math.max(w / L0.w, hh / L0.h) : hx ? w / L0.w : hh / L0.h;
        w = L0.w * f; hh = L0.h * f;
      }
      if (L0.type === "text") {
        const f = w / L0.w;
        L.size = Math.max(2, L0.size * f);
        if (L0.wrap > 0) L.wrap = L0.wrap * f;
        L.stroke = { ...L0.stroke, width: L0.stroke.width * f };
        L.shadow = { ...L0.shadow, blur: L0.shadow.blur * f, x: L0.shadow.x * f, y: L0.shadow.y * f };
        fitText(L);
        w = L.w; hh = L.h;
      } else { L.w = w; L.h = hh; }
      let cx = 0, cy = 0;
      if (!alt) { if (hx) cx = -hx * (L0.w / 2) + hx * (w / 2); if (hy) cy = -hy * (L0.h / 2) + hy * (hh / 2); }
      L.x = L0.x + cx * c - cy * s;
      L.y = L0.y + cx * s + cy * c;
      act.moved = true;
      requestDraw(true);
    }
    function endAction(p, e) {
      const a = act;
      act = null;
      S.guides = [];
      const L = a.id ? layerById(a.id) : null;
      switch (a.type) {
        case "guide": guideUp(a); return;
        case "cut": cutUp(a); requestDraw(); return;
        case "pan": setCursor(); requestDraw(); return;
        case "marq": {
          if (a.moved) {
            const ids = layersInBox(a.a, a.b);
            setSels(a.add ? [...a.base, ...ids] : ids, a.add && S.sel ? S.sel : undefined);
          }
          requestDraw();
          return;
        }
        case "mscale": case "mrot":
          if (a.moved) commit(a.type === "mrot" ? "Rotate layers" : "Resize layers", { panel: false });
          requestDraw();
          syncPanelSoft();
          return;
        case "move":
          if (a.moved) commit(a.L0s ? "Move layers" : "Move layer", { panel: false });
          else if (a.editOnClick && L) startTextEdit(L);
          requestDraw();
          syncPanelSoft();
          return;
        case "scale": case "rotate": case "end": case "persp": case "skew": case "skewy":
          if (a.moved) commit(a.wrapped ? "Text box width" : { rotate: "Rotate layer", persp: "Distort layer", skew: "Skew layer", skewy: "Skew layer" }[a.type] || "Resize layer", { panel: a.wrapped || a.type === "persp" || a.type === "skew" || a.type === "skewy" });
          syncPanelSoft();
          return;
        case "sel": {
          const D = S.doc;
          if (!a.moved) {
            if (a.op === "new" && D.selection) setSelection(null, "Deselect");
            requestDraw();
            return;
          }
          let part = null;
          if (a.mode === "lasso") { if (a.pts.length >= 6) part = { kind: "poly", pts: a.pts }; }
          else if (Math.abs(a.b[0] - a.a[0]) * V.z >= 2 && Math.abs(a.b[1] - a.a[1]) * V.z >= 2) {
            part = { kind: "poly", pts: a.mode === "ellipse" ? ellipsePts(a.a[0], a.a[1], a.b[0], a.b[1]) : rectPts(a.a[0], a.a[1], a.b[0], a.b[1]) };
          }
          if (part) setSelection(combineSel(D.selection, a.op, part), a.mode === "lasso" ? "Lasso selection" : a.mode === "ellipse" ? "Ellipse selection" : "Rectangle selection");
          requestDraw();
          return;
        }
        case "grad": {
          const lv = S.live;
          S.live = null;
          const T = lv && layerById(lv.layerId);
          if (!a.moved || !T) {
            if (a.created && T) dropLayer(T.id);
            toast("Drag across the image to draw a gradient.");
            requestDraw(true);
            if (a.created) renderPanel();
            return;
          }
          pushOp(T, lv.target, lv.stroke);
          commit(lv.target === "lmask" ? "Mask gradient" : "Gradient", { panel: a.created });
          return;
        }
        case "create": {
          if (!L) return;
          if (!a.moved) {
            const m = Math.min(S.doc.w, S.doc.h);
            if (isLine(L)) setLine(L, [a.a[0] - m * 0.18, a.a[1]], [a.a[0] + m * 0.18, a.a[1]]);
            else { L.x = a.a[0]; L.y = a.a[1]; L.w = L.type === "redact" ? m * 0.3 : m * 0.3; L.h = L.type === "redact" ? m * 0.12 : m * 0.2; }
          }
          commit(L.type === "redact" ? "Add redaction" : `Add ${SHAPE_NAMES[L.kind].toLowerCase()}`, { panel: true });
          return;
        }
        case "stroke": {
          const lv = S.live;
          S.live = null;
          const T = lv && layerById(lv.layerId);
          if (T) {
            if (lv.target === "retouch" && lv.stroke.tool === "spot") { try { lv.stroke.off = spotOffset(T, lv.stroke); } catch { lv.stroke.off = [0.05, 0]; } }
            pushOp(T, lv.target, lv.stroke);
          }
          const label = !lv ? "Brush stroke" : lv.target === "retouch" ? RETOUCH_NAME[lv.stroke.tool] || "Retouch"
            : lv.target === "lmask" ? (S.maskEdit === lv.layerId ? (lv.stroke.hide ? "Hide on mask" : "Show on mask") : "Erase")
              : lv.stroke.tool === "eraser" ? "Erase" : lv.stroke.tool === "highlighter" ? "Highlight" : "Brush stroke";
          commit(label, { panel: a.created || a.newMask });
          return;
        }
        case "crop-move": case "crop-h": case "crop-rot": syncPanelSoft(); requestDraw(); return;
      }
      void e; void p;
    }
    function cancelAct() {
      if (!act) return;
      const a = act;
      act = null;
      S.guides = [];
      if (a.type === "stroke" || a.type === "grad") {
        S.live = null;
        if (a.created) { const i = idxOf(a.id); if (i >= 0) S.doc.layers.splice(i, 1); S.sel = null; }
        if (a.newMask) { const L = layerById(a.id); if (L) delete L.lmask; }
      } else if (a.type === "sel") {
        /* nothing was changed */
      } else if (a.type === "create") {
        const i = idxOf(a.id);
        if (i >= 0) S.doc.layers.splice(i, 1);
        S.sel = null;
      } else if (a.L0s) {
        for (const [id, L0] of a.L0s) { const X = layerById(id); if (X) Object.assign(X, structuredClone(L0)); }
      } else if (a.L0) {
        const L = layerById(a.id);
        if (L) Object.assign(L, structuredClone(a.L0));
      } else if (a.r0 && S.crop) {
        S.crop.rect = { ...a.r0 }; S.crop.base = { ...a.r0 };
        if (a.a0 != null) S.crop.angle = a.a0;
      }
      setCursor();
      requestDraw(true);
    }

    /* ---------------------------------------------------------- eyedropper */
    function pickColor(dx, dy) {
      if (!S.doc || dx < 0 || dy < 0 || dx >= S.doc.w || dy >= S.doc.h) { toast("Click inside the image to pick a colour."); return; }
      const px = clamp(Math.floor(dx * ps), 0, docCanvas.width - 1), py = clamp(Math.floor(dy * ps), 0, docCanvas.height - 1);
      const d = dctx.getImageData(px, py, 1, 1).data;
      if (d[3] === 0) { toast("That spot is transparent."); return; }
      const hex = rgbToHex(d[0], d[1], d[2]);
      addRecent(hex);
      if (S.pickFor) {
        const f = S.pickFor;
        S.pickFor = null;
        f(hex);
        setTool(S.prevTool && S.prevTool !== "picker" ? S.prevTool : "move");
        return;
      }
      set.brush.color = hex;
      const L = selLayer();
      if (L && L.type === "text") { L.color = hex; commit("Text colour"); }
      else if (L && L.type === "shape") { if (isLine(L)) L.stroke.color = hex; else L.fill = { on: true, color: hex }; commit("Shape colour"); }
      else renderPanel();
      saveSettings();
      toast(`Picked ${hex}`);
    }
    function addRecent(hex) {
      hex = String(hex).toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(hex)) return;
      set.recent = [hex, ...set.recent.filter((c) => c !== hex)].slice(0, 12);
      saveSettings();
    }

    /* ---------------------------------------------------------- crop and straighten */
    function cropRatio() {
      const a = S.crop && S.crop.aspect;
      if (!a || a === "free") return null;
      if (a === "original") return S.doc.w / S.doc.h;
      if (a === "custom") { const [cw, chh] = S.crop.custom; return cw > 0 && chh > 0 ? cw / chh : null; }
      if (a === "size") { const z = S.crop.size; return z && z[1] > 0 && z[2] > 0 ? z[1] / z[2] : null; }
      const [p, q] = a.split(":").map(Number);
      return p / q;
    }
    function initCrop() {
      const D = S.doc;
      const prev = S.crop;
      S.crop = { angle: 0, aspect: prev ? prev.aspect : "free", custom: prev ? prev.custom : [4, 3], size: prev ? prev.size : null, rect: { x: 0, y: 0, w: D.w, h: D.h }, base: { x: 0, y: 0, w: D.w, h: D.h } };
      if (cropRatio()) setAspect(S.crop.aspect);
    }
    function cropValid(r, ang) {
      const D = S.doc, eps = 0.01 + 0.5 / Math.max(1, V.z);
      for (const [qx, qy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]) {
        const [px, py] = rotAbout(qx, qy, D.w / 2, D.h / 2, -ang);
        if (px < -eps || py < -eps || px > D.w + eps || py > D.h + eps) return false;
      }
      return true;
    }
    const lerpRect = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });
    function scaleRect(r, s) { const cx = r.x + r.w / 2, cy = r.y + r.h / 2; return { x: cx - (r.w * s) / 2, y: cy - (r.h * s) / 2, w: r.w * s, h: r.h * s }; }
    function fitRect(base, ang) {
      if (cropValid(base, ang)) return { ...base };
      let lo = 0, hi = 1;
      for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (cropValid(scaleRect(base, m), ang)) lo = m; else hi = m; }
      if (lo * Math.min(base.w, base.h) < 8) {
        const D = S.doc;
        const centred = { x: D.w / 2 - base.w / 2, y: D.h / 2 - base.h / 2, w: base.w, h: base.h };
        lo = 0; hi = 1;
        for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (cropValid(scaleRect(centred, m), ang)) lo = m; else hi = m; }
        return scaleRect(centred, lo);
      }
      return scaleRect(base, lo);
    }
    function bestValid(a, b) {
      if (cropValid(b, S.crop.angle)) return b;
      let lo = 0, hi = 1;
      for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (cropValid(lerpRect(a, b, m), S.crop.angle)) lo = m; else hi = m; }
      return lerpRect(a, b, lo);
    }
    function setAspect(a) {
      const D = S.doc;
      S.crop.aspect = a;
      const R = cropRatio();
      if (!R) { if (a === "free") { S.crop.base = { x: 0, y: 0, w: D.w, h: D.h }; S.crop.rect = fitRect(S.crop.base, S.crop.angle); } return; }
      let w = D.w, hh = w / R;
      if (hh > D.h) { hh = D.h; w = hh * R; }
      S.crop.base = { x: D.w / 2 - w / 2, y: D.h / 2 - hh / 2, w, h: hh };
      S.crop.rect = fitRect(S.crop.base, S.crop.angle);
    }
    function setStraighten(a) {
      S.crop.angle = clamp(a, -45, 45);
      S.crop.rect = fitRect(S.crop.base, S.crop.angle);
      requestDraw();
    }
    function cropZone(p) {
      const r = S.crop.rect;
      const [x0, y0] = toS(r.x, r.y);
      const x1 = x0 + r.w * V.z, y1 = y0 + r.h * V.z;
      const tol = coarse ? 22 : 12;
      const inY = p[1] > y0 - tol && p[1] < y1 + tol, inX = p[0] > x0 - tol && p[0] < x1 + tol;
      const hx = inY ? (Math.abs(p[0] - x0) < tol ? -1 : Math.abs(p[0] - x1) < tol ? 1 : 0) : 0;
      const hy = inX ? (Math.abs(p[1] - y0) < tol ? -1 : Math.abs(p[1] - y1) < tol ? 1 : 0) : 0;
      if (hx || hy) return { kind: "h", hx, hy };
      if (p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1) return { kind: "move" };
      return { kind: "rot", c: [(x0 + x1) / 2, (y0 + y1) / 2] };
    }
    function cropDown(p) {
      const z = cropZone(p);
      const r0 = { ...S.crop.rect };
      if (z.kind === "h") act = { type: "crop-h", hx: z.hx, hy: z.hy, r0, p0: p };
      else if (z.kind === "move") act = { type: "crop-move", r0, p0: p };
      else act = { type: "crop-rot", r0, a0: S.crop.angle, p0: p, c: z.c };
    }
    function cropMove(p, e) {
      const C = S.crop;
      if (act.type === "crop-rot") {
        const a0 = Math.atan2(act.p0[1] - act.c[1], act.p0[0] - act.c[0]);
        const a1 = Math.atan2(p[1] - act.c[1], p[0] - act.c[0]);
        let a = act.a0 + deg(a1 - a0);
        a = normAngle(a);
        if (e.shiftKey) a = Math.round(a);
        setStraighten(clamp(a, -45, 45));
        syncPanelSoft();
        return;
      }
      const ddx = (p[0] - act.p0[0]) / V.z, ddy = (p[1] - act.p0[1]) / V.z;
      const r0 = act.r0;
      let r;
      if (act.type === "crop-move") {
        r = bestValid(r0, { ...r0, x: r0.x + ddx });
        r = bestValid(r, { ...r, y: r0.y + ddy });
      } else {
        const MIN = Math.max(8, 16 / V.z);
        let x0 = r0.x, x1 = r0.x + r0.w, y0 = r0.y, y1 = r0.y + r0.h;
        const { hx, hy } = act;
        if (hx < 0) x0 = Math.min(x0 + ddx, x1 - MIN);
        if (hx > 0) x1 = Math.max(x1 + ddx, x0 + MIN);
        if (hy < 0) y0 = Math.min(y0 + ddy, y1 - MIN);
        if (hy > 0) y1 = Math.max(y1 + ddy, y0 + MIN);
        let R = cropRatio();
        if (!R && e.shiftKey) R = r0.w / r0.h;
        if (R) {
          let w = x1 - x0, hh = y1 - y0;
          if (hx && hy) {
            if (w / hh > R) w = hh * R; else hh = w / R;
            if (hx < 0) x0 = x1 - w; else x1 = x0 + w;
            if (hy < 0) y0 = y1 - hh; else y1 = y0 + hh;
          } else if (hx) {
            hh = w / R; const cy = r0.y + r0.h / 2; y0 = cy - hh / 2; y1 = cy + hh / 2;
          } else {
            w = hh * R; const cx = r0.x + r0.w / 2; x0 = cx - w / 2; x1 = cx + w / 2;
          }
        }
        r = bestValid(r0, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
      C.rect = r;
      C.base = { ...r };
      requestDraw();
    }
    function cancelCrop() { S.crop = null; cropBar.hidden = true; setTool("move"); fitView(); }
    function applyCrop() {
      const C = S.crop, D = S.doc;
      if (!C || !D) return;
      const R = C.rect;
      const nw = Math.max(1, Math.round(R.w)), nh = Math.max(1, Math.round(R.h));
      for (const L of D.layers) {
        const q = rotAbout(L.x, L.y, D.w / 2, D.h / 2, C.angle);
        L.x = q[0] - R.x;
        L.y = q[1] - R.y;
        L.rot = normAngle((L.rot || 0) + C.angle);
      }
      if (D.selection) {
        const W0 = D.w, H0 = D.h;
        D.selection = mapSel(D.selection, affOf((x, y) => { const q = rotAbout(x, y, W0 / 2, H0 / 2, C.angle); return [q[0] - R.x, q[1] - R.y]; }), 1, 2);
      }
      { const W0 = D.w, H0 = D.h; mapGuides(D, (x, y) => { const q = rotAbout(x, y, W0 / 2, H0 / 2, C.angle); return [q[0] - R.x, q[1] - R.y]; }, W0, H0); }
      D.w = nw; D.h = nh;
      const Z = C.aspect === "size" && C.size ? C.size : null;
      if (Z && !checkSize(Z[1], Z[2]) && (Z[1] !== nw || Z[2] !== nh)) {
        if (D.selection) D.selection = mapSel(D.selection, affOf((x, y) => [(x * Z[1]) / nw, (y * Z[2]) / nh]), (Z[1] / nw + Z[2] / nh) / 2, 2);
        mapGuides(D, (x, y) => [(x * Z[1]) / nw, (y * Z[2]) / nh], nw, nh);
        resizeLayers(D, Z[1], Z[2]);
      }
      fitAdjustLayers(D);
      S.crop = null;
      cropBar.hidden = true;
      commit(Z ? `Crop to ${Z[0]}` : C.angle ? "Crop and straighten" : "Crop");
      setTool("move");
      fitView();
    }
    /** The affine map of a point function (document → document), for moving selections with the canvas. */
    const affOf = (fn) => { const o = fn(0, 0), a = fn(1, 0), b = fn(0, 1); return [a[0] - o[0], a[1] - o[1], b[0] - o[0], b[1] - o[1], o[0], o[1]]; };
    function fitAdjustLayers(D) {
      for (const L of D.layers) if (L.type === "adjust" && !L.lmask) Object.assign(L, { x: D.w / 2, y: D.h / 2, w: D.w, h: D.h, rot: 0, skx: 0, sky: 0, flipX: false, flipY: false });
    }
    function transformDoc(fn, label, selMap, fk = 1) {
      if (!S.doc) return;
      const W0 = S.doc.w, H0 = S.doc.h;
      fn(S.doc);
      if (S.doc.selection && selMap) S.doc.selection = mapSel(S.doc.selection, affOf((x, y) => selMap(x, y, W0, H0)), fk, 2);
      if (selMap) mapGuides(S.doc, selMap, W0, H0);
      fitAdjustLayers(S.doc);
      if (S.crop) initCrop();
      commit(label);
      fitView();
    }
    function rotateDoc(dir) {
      transformDoc((D) => {
        const W = D.w, H = D.h;
        for (const L of D.layers) {
          const x = L.x, y = L.y;
          if (dir > 0) { L.x = H - y; L.y = x; } else { L.x = y; L.y = W - x; }
          L.rot = normAngle((L.rot || 0) + 90 * dir);
        }
        D.w = H; D.h = W;
      }, dir > 0 ? "Rotate right" : "Rotate left", (x, y, W, H) => (dir > 0 ? [H - y, x] : [y, W - x]));
    }
    function flipDoc(axis) {
      transformDoc((D) => {
        for (const L of D.layers) {
          if (axis === "h") { L.x = D.w - L.x; L.flipX = !L.flipX; } else { L.y = D.h - L.y; L.flipY = !L.flipY; }
          L.rot = normAngle(-(L.rot || 0));
          if (L.skx) L.skx = -L.skx;
          if (L.sky) L.sky = -L.sky;
        }
      }, axis === "h" ? "Flip horizontal" : "Flip vertical", (x, y, W, H) => (axis === "h" ? [W - x, y] : [x, H - y]));
    }
    const checkSize = sizeProblem;
    /** Scale every layer of D to a new canvas size (no history step). */
    function resizeLayers(D, nw, nh) {
      const fx = nw / D.w, fy = nh / D.h, f = (fx + fy) / 2;
      for (const L of D.layers) {
        L.x *= fx; L.y *= fy;
        if (L.type === "text") {
          L.size *= Math.min(fx, fy);
          if (L.wrap > 0) L.wrap *= Math.min(fx, fy);
          L.stroke.width *= f; L.shadow.blur *= f; L.shadow.x *= f; L.shadow.y *= f;
          fitText(L);
        } else {
          L.w *= fx; L.h *= fy;
          if (L.type === "shape") { L.stroke.width *= f; L.radius *= f; if (isLine(L)) L.h = Math.max(2, L.stroke.width); }
          if (L.type === "redact") L.strength *= f;
        }
        if (L.fx) {
          const sh = L.fx.shadow, gl = L.fx.glow, st = L.fx.stroke;
          if (sh) { sh.blur *= f; sh.x *= f; sh.y *= f; }
          if (gl) gl.size *= f;
          if (st) st.width *= f;
        }
      }
      D.w = nw; D.h = nh;
    }
    function resizeDoc(nw, nh) {
      const err = checkSize(nw, nh);
      if (err) { toast(err, "warn"); return; }
      transformDoc((D) => resizeLayers(D, nw, nh), "Resize image", (x, y, W, H) => [(x * nw) / W, (y * nh) / H], (nw / S.doc.w + nh / S.doc.h) / 2);
    }
    function canvasSizeDoc(nw, nh, ax, ay) {
      const err = checkSize(nw, nh);
      if (err) { toast(err, "warn"); return; }
      transformDoc((D) => {
        const dx = (nw - D.w) * ax, dy = (nh - D.h) * ay;
        for (const L of D.layers) { L.x += dx; L.y += dy; }
        D.w = nw; D.h = nh;
      }, "Canvas size", (x, y, W, H) => [x + (nw - W) * ax, y + (nh - H) * ay]);
    }

    /* ---------------------------------------------------------- text editing on the canvas */
    function startTextEdit(L, selectAll) {
      if (!L || L.type !== "text" || L.locked) return;
      if (S.editing) endTextEdit();
      S.sel = L.id;
      S.editing = L.id;
      S.editBefore = L.text;
      textEd.hidden = false;
      textEd.value = L.text;
      positionTextEd();
      requestDraw(true);
      renderPanel();
      setTimeout(() => { if (S.editing !== L.id) return; textEd.focus({ preventScroll: true }); if (selectAll) textEd.select(); }, 0);
    }
    function positionTextEd() {
      const L = layerById(S.editing);
      if (!L) return;
      const M = textMetrics(L, true);
      const z = V.z, st = textEd.style;
      st.textTransform = L.caps ? "uppercase" : "none";
      st.textDecoration = L.deco === "underline" ? "underline" : L.deco === "strike" ? "line-through" : "none";
      st.font = textFont(L, L.size * z);
      st.lineHeight = `${M.lh * z}px`;
      st.letterSpacing = `${M.sp * z}px`;
      st.textAlign = L.align;
      st.color = L.color;
      st.padding = `${M.pad * z}px`;
      // Wrapped text: the editing box wraps at the same width as the picture; otherwise lines never wrap.
      const wrapping = wrapOf(L) > 0;
      st.whiteSpace = wrapping ? "pre-wrap" : "pre";
      st.overflowWrap = wrapping ? "break-word" : "normal";
      st.width = wrapping ? `${(M.w - 2 * M.pad) * z + 1}px` : `${M.w * z + Math.max(8, L.size * z * 0.5)}px`;
      st.height = `${M.h * z}px`;
      const [cx, cy] = toS(L.x, L.y);
      st.left = `${cx}px`;
      st.top = `${cy}px`;
      st.transform = `translate(-50%, -50%) rotate(${L.rot || 0}deg) scale(${L.flipX ? -1 : 1}, ${L.flipY ? -1 : 1})`;
      st.background = L.bg && L.bg.on ? rgba(L.bg.color, L.bg.opacity) : "transparent";
      st.borderRadius = L.bg && L.bg.on ? `${(Math.min(M.w, M.h) / 2) * (L.bg.radius / 100) * z}px` : "0";
      st.textShadow = L.shadow && L.shadow.on ? `${L.shadow.x * z}px ${L.shadow.y * z}px ${L.shadow.blur * z}px ${rgba(L.shadow.color, L.shadow.opacity)}` : "none";
      st.webkitTextStroke = L.stroke && L.stroke.on ? `${Math.min(L.stroke.width * z, 6)}px ${L.stroke.color}` : "0";
      st.opacity = String(L.opacity == null ? 1 : L.opacity);
    }
    on(textEd, "input", () => {
      const L = layerById(S.editing);
      if (!L) return;
      L.text = textEd.value;
      fitText(L);
      positionTextEd();
      syncTextArea();
      requestDraw();
    });
    on(textEd, "blur", () => { if (S.editing) setTimeout(() => { if (document.activeElement !== textEd) endTextEdit(); }, 0); });
    on(textEd, "keydown", (e) => {
      if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); endTextEdit(); canvas.focus && canvas.focus(); }
      e.stopPropagation();
    });
    function endTextEdit() {
      if (!S.editing) return;
      const L = layerById(S.editing);
      S.editing = null;
      textEd.hidden = true;
      if (L) {
        if (!String(L.text).trim()) {
          S.doc.layers.splice(idxOf(L.id), 1);
          if (S.sel === L.id) S.sel = null;
          commit("Remove empty text");
        } else if (L.text !== S.editBefore) commit("Edit text");
        else renderPanel();
      }
      requestDraw(true);
    }

    /* ---------------------------------------------------------- inspector: components */
    let fid = 0;
    const nid = () => `ed-image-f${++fid}-${Math.random().toString(36).slice(2, 6)}`;
    const note = (text) => h("p", { class: "ed-image-note", text });
    function section(title, kids, o = {}) {
      const d = h("details", { class: "ed-image-sec", open: o.open === false ? null : true },
        h("summary", {}, h("span", { text: title }), o.extra || null, icon("chevronDown", 16)),
        h("div", { class: "ed-image-secbody" }, kids));
      return d;
    }
    function slider(o) {
      const id = nid();
      const def = o.def == null ? 0 : o.def, step = o.step || 1;
      const dec = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
      const fmtV = (v) => Number(v).toFixed(dec);
      const range = h("input", { type: "range", id, class: "ed-image-range", min: o.min, max: o.max, step, value: o.value });
      const num = h("input", { type: "number", class: "ed-image-num", min: o.numMin == null ? o.min : o.numMin, max: o.numMax == null ? o.max : o.numMax, step, value: fmtV(o.value), "aria-label": `${o.label} value`, inputmode: "decimal" });
      const lbl = h("label", { for: id, class: "ed-image-lbl", text: o.label, title: coarse ? "Double-tap to reset" : "Double-click to reset" });
      const row = h("div", { class: "ed-image-slider" },
        h("div", { class: "ed-image-slider-top" }, lbl, h("span", { class: "ed-image-numwrap" }, num, o.unit ? h("span", { class: "ed-image-unit", text: o.unit }) : null)),
        range);
      const paint = (v) => {
        const span = o.max - o.min || 1;
        range.style.setProperty("--p", String(clamp((v - o.min) / span, 0, 1)));
        range.style.setProperty("--z", String(clamp((clamp(def, o.min, o.max) - o.min) / span, 0, 1)));
        row.classList.toggle("is-changed", Math.abs(v - def) > 1e-9);
      };
      paint(Number(o.value));
      const live = (v) => { paint(v); if (o.onInput) o.onInput(v); };
      range.addEventListener("input", () => { const v = Number(range.value); num.value = fmtV(v); live(v); });
      range.addEventListener("change", () => { if (o.onCommit) o.onCommit(Number(range.value)); });
      num.addEventListener("change", () => {
        const lo = o.numMin == null ? o.min : o.numMin, hi = o.numMax == null ? o.max : o.numMax;
        const v = clamp(Number(num.value) || 0, lo, hi);
        range.value = String(v); num.value = fmtV(v); live(v);
        if (o.onCommit) o.onCommit(v);
      });
      const reset = () => { range.value = String(def); num.value = fmtV(def); live(def); if (o.onCommit) o.onCommit(def); };
      range.addEventListener("dblclick", reset);
      onDouble(lbl, reset);
      row.setValue = (v) => { range.value = String(v); num.value = fmtV(v); paint(Number(v)); };
      return row;
    }
    function seg(opts, value, onChange, label, o = {}) {
      const g = h("div", { class: `ed-image-seg ${o.cls || ""}`, role: "radiogroup", "aria-label": label || null });
      const btns = [];
      for (const [v, text, ic] of opts) {
        const b = h("button", { type: "button", role: "radio", class: "ed-image-segb", "aria-checked": String(v === value), title: ic ? text : null, "aria-label": ic ? text : null }, ic ? icon(ic, 16) : null, ic ? null : h("span", { text }));
        b.addEventListener("click", () => { for (const x of btns) x.setAttribute("aria-checked", String(x === b)); onChange(v); });
        btns.push(b);
        g.append(b);
      }
      g.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const i = btns.findIndex((b) => b.getAttribute("aria-checked") === "true");
        const j = clamp(i + (e.key === "ArrowRight" ? 1 : -1), 0, btns.length - 1);
        if (j !== i) { btns[j].click(); btns[j].focus(); e.preventDefault(); }
      });
      return label && !o.bare ? h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: label }), g) : g;
    }
    function check(label, value, onChange) {
      const id = nid();
      const inp = h("input", { type: "checkbox", id, class: "ed-image-switch", checked: value ? true : null });
      inp.addEventListener("change", () => onChange(inp.checked));
      return h("label", { class: "ed-image-check", for: id }, inp, h("span", { text: label }));
    }
    function selectEl(label, opts, value, onChange) {
      const id = nid();
      const s = h("select", { id, class: "ed-image-select" }, opts.map(([v, t, style]) => h("option", { value: String(v), selected: String(v) === String(value) ? true : null, style: style || null }, t)));
      s.addEventListener("change", () => onChange(s.value));
      return h("div", { class: "ed-image-field" }, h("label", { class: "ed-image-lbl", for: id, text: label }), s);
    }
    function colorField(o) {
      const id = nid();
      const sw = h("input", { type: "color", id, class: "ed-image-color", value: o.value });
      const hex = h("input", { type: "text", class: "ed-image-hex", value: o.value, maxlength: "7", spellcheck: "false", "aria-label": `${o.label}, hex code` });
      const rec = h("div", { class: "ed-image-recents", role: "group", "aria-label": "Recent colours" });
      const paintRecents = () => {
        rec.textContent = "";
        for (const c of set.recent.slice(0, 10)) rec.append(h("button", { type: "button", class: "ed-image-sw", style: { background: c }, title: c, "aria-label": `Use ${c}`, onClick: () => apply(c, true) }));
      };
      const apply = (c, done) => {
        c = String(c).toLowerCase();
        sw.value = c; hex.value = c;
        if (o.onInput) o.onInput(c);
        if (done) { if (o.onCommit) o.onCommit(c); addRecent(c); paintRecents(); }
      };
      sw.addEventListener("input", () => apply(sw.value, false));
      sw.addEventListener("change", () => apply(sw.value, true));
      hex.addEventListener("change", () => {
        let v = hex.value.trim();
        if (!v.startsWith("#")) v = `#${v}`;
        const c = hexToRgb(v);
        if (c) apply(rgbToHex(...c), true); else hex.value = sw.value;
      });
      const pickB = ibtn("eyedropper", "Pick a colour from the image", () => {
        S.pickFor = (c) => apply(c, true);
        setTool("picker", true);
        toast("Click the image to pick a colour.");
      }, { cls: "ed-image-ib--sm" });
      paintRecents();
      return h("div", { class: "ed-image-field" }, h("label", { class: "ed-image-lbl", for: id, text: o.label }), h("div", { class: "ed-image-colorrow" }, sw, hex, pickB), rec);
    }
    function numIn(label, value, onCommit, o = {}) {
      const id = nid();
      const inp = h("input", { type: "number", id, class: "ed-image-in", value: String(value), step: o.step || "1", min: o.min == null ? null : String(o.min), max: o.max == null ? null : String(o.max), inputmode: "decimal" });
      inp.addEventListener("change", () => { const v = Number(inp.value); if (!Number.isFinite(v)) { inp.value = String(value); return; } onCommit(v, inp); });
      const wrap = h("div", { class: "ed-image-mini" }, h("label", { for: id, text: label }), inp, o.unit ? h("span", { class: "ed-image-unit", text: o.unit }) : null);
      wrap.input = inp;
      return wrap;
    }
    /** Live edits of a layer (or of the defaults for new ones) and their history entries. */
    function binder(T, isLayer) {
      const live = (fn) => (v) => {
        fn(v);
        if (!isLayer) return;
        if (T.type === "text") { fitText(T); if (S.editing === T.id) positionTextEd(); }
        if (isLine(T)) T.h = Math.max(2, T.stroke.width);
        requestDraw(true);
      };
      const done = (label) => () => { if (isLayer) commit(label, { panel: false }); else saveSettings(); };
      const both = (fn, label, rerender) => (v) => { live(fn)(v); done(label)(); if (rerender) renderPanel(); };
      return { live, done, both };
    }

    /* ---------------------------------------------------------- inspector: tabs */
    let panelSync = null, panelTextArea = null;
    const syncPanelSoft = () => { if (panelSync) panelSync(); };
    const syncTextArea = () => { const L = selLayer(); if (panelTextArea && L && L.type === "text" && document.activeElement !== panelTextArea) panelTextArea.value = L.text; };
    function renderTabs() {
      const t = TOOL_BY_ID[S.tool];
      const tabs = [["tool", t.label.replace(" & rotate", ""), t.icon], ["adjust", "Adjust", "sliders"], ["filters", "Filters", "sparkle"], ["layers", "Layers", "layers"]];
      tabsEl.textContent = "";
      for (const [id, label, ic] of tabs) {
        tabsEl.append(h("button", {
          type: "button", role: "tab", class: "ed-image-tab", id: `ed-image-tab-${id}`, "aria-selected": String(S.tab === id), "aria-controls": "ed-image-panel", tabindex: S.tab === id ? "0" : "-1",
          onClick: () => setTab(id, true),
        }, icon(ic, 16), h("span", { text: label })));
      }
      panel.id = "ed-image-panel";
      root.classList.toggle("is-sheet", S.sheet);
    }
    on(tabsEl, "keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const ids = ["tool", "adjust", "filters", "layers"];
      const i = ids.indexOf(S.tab);
      const j = (i + (e.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length;
      setTab(ids[j]);
      const b = tabsEl.querySelector(`#ed-image-tab-${ids[j]}`);
      if (b) b.focus();
      e.preventDefault();
    });
    function setTab(id, user) {
      if (user && phoneMq.matches) {
        if (S.tab === id && S.sheet) { setSheet(false); return; }
        setSheet(true);
      }
      if (S.tab === id) return;
      S.tab = id;
      renderTabs();
      renderPanel();
    }
    function setSheet(v) { S.sheet = v; root.classList.toggle("is-sheet", v); sheetGrip.setAttribute("aria-expanded", String(v)); }
    function renderPanel() {
      if (!alive) return;
      panelSync = null;
      panelTextArea = null;
      updateSlotBar();
      const keep = panel.dataset.view === S.tab + S.tool;
      const st = panel.scrollTop;
      panel.textContent = "";
      panel.dataset.view = S.tab + S.tool;
      panel.setAttribute("aria-labelledby", `ed-image-tab-${S.tab}`);
      if (!S.doc) { panel.append(note("Open a photo or start a blank canvas to begin.")); return; }
      const build = { tool: toolPanel, adjust: adjustPanel, filters: filtersPanel, layers: layersPanel }[S.tab] || toolPanel;
      for (const n of [].concat(build()).filter(Boolean)) panel.append(n);
      if (keep) panel.scrollTop = st;
      sideSoon();
    }
    let sideT = 0;
    function sideSoon() { clearTimeout(sideT); sideT = setTimeout(sideUpdate, 120); }
    function sideUpdate() {
      if (!alive || !S.doc) return;
      if (S.tab === "adjust") drawHistogram();
      if (S.tab === "layers") drawLayerThumbs();
      if (S.tab === "filters") drawFilterThumbs();
    }

    /* ---------------------------------------------------------- tool panels */
    function toolPanel() {
      switch (S.tool) {
        case "crop": return cropPanel();
        case "text": return textPanel();
        case "shape": return shapePanel();
        case "brush": return brushPanel();
        case "eraser": return eraserPanel();
        case "select": return selectPanel();
        case "fill": return fillPanel();
        case "retouch": return retouchPanel();
        case "redact": return redactPanel();
        case "picker": return pickerPanel();
        case "hand": case "zoom": return viewPanel();
        default: return movePanel();
      }
    }
    function layerHead(L) {
      return h("div", { class: "ed-image-head" }, h("span", { class: "ed-image-headico" }, icon(TYPE_ICONS[L.type], 16)), h("b", { text: lname(L) }), lname(L) === TYPE_NAMES[L.type] ? null : h("small", { text: TYPE_NAMES[L.type] }), L.locked ? h("small", { class: "ed-image-tag", text: "Locked" }) : null);
    }
    function addButtons() {
      return h("div", { class: "ed-image-grid2" },
        tbtn("Photo…", () => pick("layer"), { icon: "image" }),
        tbtn("Text", () => { setTool("text"); createText(S.doc.w / 2, S.doc.h / 2); }, { icon: "textLayer" }),
        tbtn("Shape", () => addShapeCentred(), { icon: "shape" }),
        tbtn("Drawing", () => addDrawLayer(), { icon: "drawLayer" }));
    }
    /** Units to align or distribute: a group that is selected whole moves as one (unless it is the whole selection). */
    function alignUnits() {
      const ids = selIds(), g = selGroup(), out = [], seen = new Set();
      for (const id of ids) {
        if (seen.has(id)) continue;
        const L = layerById(id);
        if (!L || L.locked) continue;
        const grp = !g && L.group ? membersOf(L.group) : null;
        const whole = grp && grp.every((m) => isSelected(m.id));
        const members = whole ? grp.filter((m) => !m.locked) : [L];
        for (const m of members) seen.add(m.id);
        out.push({ layers: members, box: selBox(members.map((m) => m.id)) });
      }
      return out;
    }
    /** Align the selected layers' edges or centres to the selection's box, or to the canvas. */
    function alignLayers(how, toCanvas) {
      const D = S.doc, U = alignUnits();
      if (!U.length) return;
      const T = toCanvas || U.length < 2 ? { l: 0, t: 0, r: D.w, b: D.h, cx: D.w / 2, cy: D.h / 2 } : selBox();
      for (const u of U) {
        const b = u.box;
        let dx = 0, dy = 0;
        if (how === "l") dx = T.l - b.l; if (how === "r") dx = T.r - b.r; if (how === "ch") dx = T.cx - b.cx;
        if (how === "t") dy = T.t - b.t; if (how === "b") dy = T.b - b.b; if (how === "cv") dy = T.cy - b.cy;
        for (const L of u.layers) { L.x += dx; L.y += dy; }
      }
      commit(U.length > 1 ? "Align layers" : "Align layer", { panel: false });
      syncPanelSoft();
    }
    /** Even gaps between three or more layers, from the first to the last along the axis (they stay inside that span). */
    function distributeLayers(axis) {
      const U = alignUnits();
      if (U.length < 3) { toast("Select three or more layers to space them evenly.", "info"); return; }
      const lo = axis === "h" ? "l" : "t", hi = axis === "h" ? "r" : "b", c = axis === "h" ? "cx" : "cy";
      U.sort((p, q) => p.box[c] - q.box[c]);
      const span = U[U.length - 1].box[hi] - U[0].box[lo];
      const sizes = U.reduce((n, u) => n + (u.box[hi] - u.box[lo]), 0);
      const gap = (span - sizes) / (U.length - 1);
      let at = U[0].box[lo];
      for (const u of U) {
        const d = at - u.box[lo];
        for (const L of u.layers) { if (axis === "h") L.x += d; else L.y += d; }
        at += u.box[hi] - u.box[lo] + gap;
      }
      commit(axis === "h" ? "Distribute horizontally" : "Distribute vertically", { panel: false });
      syncPanelSoft();
    }
    async function mergeSelected() {
      const D = S.doc, ids = selIds();
      if (ids.length < 2) return;
      const sel = new Set(ids);
      const { units, selUnit } = arrangeUnits(D, sel);
      D.layers = units.flatMap((u) => u.layers);
      const at = D.layers.indexOf(selUnit.layers[0]);
      const normal = selUnit.layers.every((l) => !l.blend || l.blend === "source-over");
      const bottom = at === 0;
      await rasterizeInto(selUnit.layers, at, selUnit.layers.length, selUnit.layers[selUnit.layers.length - 1].name, `Merge ${ids.length} layers`, false, {
        bakeBg: bottom, blend: "source-over", note: normal || bottom ? null : "Merged. A blend mode was involved, so the merged layer can look a little different.",
      });
    }
    /** Save some layers on their own as a PNG, cut to their pixels (a group, or the selected layers). */
    async function exportLayersPng(ids, name) {
      if (S.busy || !ids.length) return;
      setBusy("Exporting…");
      try {
        const D = S.doc, want = new Set(ids);
        const c = trimCanvas(await renderDocAt({ ...D, bg: null, selection: null, layers: D.layers.filter((l) => want.has(l.id)) }, D.w, D.h));
        const blob = await canvasBlob(c, "image/png");
        const fname = `${String(name || "layers").replace(/[\\/:*?"<>|]+/g, "-").trim() || "layers"}.png`;
        if (typeof ctx.download === "function") ctx.download(blob, fname, "image/png");
        toast(`Exported ${fname} · ${c.width} × ${c.height} · ${fmtBytes(blob.size)}`);
      } catch (e) {
        toast(`Could not export: ${e && e.message ? e.message : e}`, "err");
      } finally { setBusy(null); }
    }
    function multiPanel() {
      const Ls = selLayers(), g = selGroup(), n = Ls.length;
      const locked = Ls.some((l) => l.locked);
      const dis = locked ? { disabled: true } : {};
      const anyGrouped = Ls.some((l) => l.group);
      const toCanvas = set.align === "canvas";
      const units = alignUnits().length;
      return [
        h("div", { class: "ed-image-head" }, h("span", { class: "ed-image-headico" }, icon(g ? "folder" : "layers", 16)), h("b", { text: g ? g.name : `${n} layers selected` }), g ? h("small", { text: `Group of ${n}` }) : null, locked ? h("small", { class: "ed-image-tag", text: "Some locked" }) : null),
        h("div", { class: "ed-image-grid2" },
          g || anyGrouped ? tbtn("Ungroup", () => ungroupSelected(), { icon: "ungroup", title: `Ungroup (⇧${MOD}G)` }) : tbtn("Group", () => groupSelected(), { icon: "folder", title: `Group (${MOD}G)` }),
          tbtn("Duplicate", () => duplicateLayers(), { icon: "duplicate", title: `Duplicate (${MOD}J)` }),
          tbtn("Merge", () => mergeSelected(), { icon: "mergeDown", title: "Merge the selected layers into one", attrs: dis }),
          tbtn("Delete", () => deleteLayer(), { icon: "trash", title: "Delete (Delete)" })),
        section("Align", [
          seg([["selection", "To selection"], ["canvas", "To canvas"]], toCanvas ? "canvas" : "selection", (v) => { set.align = v; saveSettings(); }, "Align to"),
          h("div", { class: "ed-image-btnrow" },
            ibtn("alignL", "Align left edges", () => alignLayers("l", set.align === "canvas"), { attrs: dis }), ibtn("alignCH", "Align horizontal centres", () => alignLayers("ch", set.align === "canvas"), { attrs: dis }), ibtn("alignR", "Align right edges", () => alignLayers("r", set.align === "canvas"), { attrs: dis }),
            ibtn("alignT", "Align top edges", () => alignLayers("t", set.align === "canvas"), { attrs: dis }), ibtn("alignCV", "Align vertical centres", () => alignLayers("cv", set.align === "canvas"), { attrs: dis }), ibtn("alignB", "Align bottom edges", () => alignLayers("b", set.align === "canvas"), { attrs: dis })),
          h("div", { class: "ed-image-grid2" },
            tbtn("Space horizontally", () => distributeLayers("h"), { icon: "distH", title: "Even gaps from left to right", attrs: units >= 3 ? {} : { disabled: true } }),
            tbtn("Space vertically", () => distributeLayers("v"), { icon: "distV", title: "Even gaps from top to bottom", attrs: units >= 3 ? {} : { disabled: true } })),
          units < 3 ? note("Select three or more layers to space them evenly.") : null,
        ]),
        section("Opacity", [multiOpacity()]),
        section("Export", [tbtn(g ? "Export group as PNG" : "Export these layers as PNG", () => exportLayersPng(selIds(), g ? g.name : "layers"), { icon: "download" }), note("Just these layers, without the background, cut to their edges.")], { open: false }),
        note(coarse ? "Drag inside the box to move them, its corners to resize them together, the round handle to turn them." : `Drag inside the box to move them, a corner to resize them together, the round handle to turn them. Shift-click adds or removes a layer; a drag on an empty spot selects all it touches; ${MOD}-click picks one layer inside a group.`),
      ];
    }
    function movePanel() {
      if (isMulti()) return multiPanel();
      const L = selLayer();
      if (!L) {
        return [note(coarse ? "Tap a layer on the image to select it. Drag to move. Corner handles resize it and keep its shape, side handles stretch it, and the round handle rotates it." : "Click a layer on the image to select it. Drag to move, use the handles to resize and rotate. Shift keeps proportions and snaps angles to 15°."),
          section("Add a layer", [addButtons()])];
      }
      const fmtN = (v) => String(Math.round(v * 10) / 10);
      const fields = [];
      const numF = (label, get, setV, unit) => {
        const f = numIn(label, fmtN(get()), (v, inp) => { setV(v); requestDraw(true); commit(`Layer ${label.toLowerCase()}`, { panel: false }); inp.value = fmtN(get()); }, { unit });
        if (L.locked) f.input.disabled = true;
        fields.push(() => { if (document.activeElement !== f.input) f.input.value = fmtN(get()); });
        return f;
      };
      const setW = (v) => { v = Math.max(1, v); if (L.type === "text") { const f = v / L.w; L.size *= f; if (L.wrap > 0) L.wrap *= f; fitText(L); } else L.w = v; if (isLine(L)) L.h = Math.max(2, L.stroke.width); };
      const setH = (v) => { v = Math.max(1, v); if (L.type === "text") { const f = v / L.h; L.size *= f; if (L.wrap > 0) L.wrap *= f; fitText(L); } else if (!isLine(L)) L.h = v; };
      panelSync = () => fields.forEach((f) => f());
      const align = (how) => {
        const b = bboxOf(L), D = S.doc;
        if (how === "l") L.x -= b.l; if (how === "r") L.x += D.w - b.r; if (how === "ch") L.x += D.w / 2 - b.cx;
        if (how === "t") L.y -= b.t; if (how === "b") L.y += D.h - b.b; if (how === "cv") L.y += D.h / 2 - b.cy;
        commit("Align layer", { panel: false }); syncPanelSoft();
      };
      const dis = L.locked ? { disabled: true } : {};
      const out = [layerHead(L),
        section("Position and size", [
          h("div", { class: "ed-image-grid2" },
            numF("X", () => L.x - L.w / 2, (v) => { L.x = v + L.w / 2; }, "px"),
            numF("Y", () => L.y - L.h / 2, (v) => { L.y = v + L.h / 2; }, "px"),
            numF("W", () => L.w, setW, "px"),
            numF("H", () => L.h, setH, "px"),
            numF("Angle", () => L.rot || 0, (v) => { L.rot = normAngle(v); }, "°"),
            L.type !== "text" && !isLine(L) ? numF("Skew H", () => L.skx || 0, (v) => { skewSet(L, "x", v); }, "°") : null,
            L.type !== "text" && !isLine(L) ? numF("Skew V", () => L.sky || 0, (v) => { skewSet(L, "y", v); }, "°") : null),
          h("div", { class: "ed-image-btnrow" },
            ibtn("flipH", "Flip layer horizontally", () => { L.flipX = !L.flipX; commit("Flip layer"); }, { attrs: dis }),
            ibtn("flipV", "Flip layer vertically", () => { L.flipY = !L.flipY; commit("Flip layer"); }, { attrs: dis }),
            ibtn("rotateL", "Rotate layer 90° left", () => { L.rot = normAngle((L.rot || 0) - 90); commit("Rotate layer"); }, { attrs: dis }),
            ibtn("rotateR", "Rotate layer 90° right", () => { L.rot = normAngle((L.rot || 0) + 90); commit("Rotate layer"); }, { attrs: dis }),
            L.type !== "text" && !isLine(L) ? ibtn("persp", "Distort: drag the corners freely", () => { S.distort = !S.distort; requestDraw(); renderPanel(); }, { attrs: { ...dis, "aria-pressed": String(S.distort) }, cls: S.distort ? "is-on" : "" }) : null),
          hasPersp(L) || hasSkew(L) ? tbtn("Reset distortion", () => { L.persp = null; L.skx = 0; L.sky = 0; commit("Reset distortion"); }, { attrs: dis }) : null,
          L.type !== "text" && !isLine(L) ? note(coarse ? "Turn on Distort to drag each corner for perspective." : `Distort (or ${MOD}-drag a corner) moves corners freely for perspective. ${MOD}-drag the top or bottom edge to skew sideways, the left or right edge to skew up or down.`) : null,
        ]),
        section("Align to canvas", [h("div", { class: "ed-image-btnrow" },
          ibtn("alignL", "Align left", () => align("l"), { attrs: dis }), ibtn("alignCH", "Centre horizontally", () => align("ch"), { attrs: dis }), ibtn("alignR", "Align right", () => align("r"), { attrs: dis }),
          ibtn("alignT", "Align top", () => align("t"), { attrs: dis }), ibtn("alignCV", "Centre vertically", () => align("cv"), { attrs: dis }), ibtn("alignB", "Align bottom", () => align("b"), { attrs: dis }))]),
        section("Blending", layerBlendControls(L)),
        effectsSection(L),
      ];
      if (L.type === "image" && L.slot) out.push(frameSection(L));
      if (L.type === "image") {
        const cutOp = cutOpOf(L), refining = S.cut === L.id && Boolean(cutOp);
        out.push(section("Remove background", [
          tbtn("Remove background", () => removeBackground(L), { icon: "target", attrs: dis }),
          cutOp ? h("div", { class: "ed-image-grid2" },
            tbtn("Refine", () => { setCut(refining ? null : L.id); if (!refining && phoneMq.matches) setSheet(false); }, { icon: "brush", title: "Paint Keep or Remove, or drag a box around the subject", attrs: L.locked ? { disabled: true } : { "aria-pressed": String(refining) }, cls: refining ? "is-on" : "" }),
            tbtn("Start over", () => removeBackground(L, { rect: null, strokes: [] }, "Refine background: start over"), { title: "Drop the strokes and the box", attrs: !L.locked && cutOp.cut && (cutOp.cut.rect || (cutOp.cut.strokes || []).length) ? {} : { disabled: true } })) : null,
          refining ? h("div", { class: "ed-image-maskbox" },
            seg([["keep", "Keep"], ["remove", "Remove"], ["box", "Box"]], set.cut.mode, (v) => setCutMode(v), "Refine with"),
            set.cut.mode === "box" ? note("Drag a box around the subject: everything outside it is background.")
              : slider({ label: "Brush size", min: 4, max: 120, value: set.cut.size, def: 24, unit: "px", onInput: (v) => { set.cut.size = v; requestDraw(); }, onCommit: () => saveSettings() }),
            tbtn("Done refining", () => setCut(null), { icon: "check" })) : null,
          slider({ label: "Plain backdrop tolerance", min: 4, max: 128, value: set.bgTol, def: 40, onInput: (v) => { set.bgTol = v; }, onCommit: () => saveSettings() }),
          note("A plain backdrop is removed by colour; a busy one by finding the subject. Each stroke or box re-runs the cut. It all lives in the layer mask, so undo and mask painting work."),
        ], { open: Boolean(cutOp) }));
      }
      const more = [];
      if (L.type === "text") more.push(tbtn("Edit text", () => startTextEdit(L, true), { icon: "text" }), tbtn("Text style", () => setTool("text"), { icon: "sliders" }));
      if (L.type === "shape") more.push(tbtn("Shape style", () => setTool("shape"), { icon: "sliders" }));
      if (L.type === "image") more.push(tbtn("Adjust", () => setTab("adjust", true), { icon: "sliders" }), tbtn("Filters", () => setTab("filters", true), { icon: "sparkle" }));
      if (L.type === "draw") more.push(tbtn("Brush", () => setTool("brush"), { icon: "brush" }), tbtn("Eraser", () => setTool("eraser"), { icon: "eraser" }));
      if (L.type === "redact") more.push(tbtn("Redaction style", () => setTool("redact"), { icon: "sliders" }));
      if (more.length) out.splice(1, 0, h("div", { class: "ed-image-grid2" }, more));
      return out;
    }
    /* ---------------------------------------------------------- photo frames (templates)
       A frame is a photo layer with L.slot. Filling it keeps the picture's original and makes a copy cut to the
       frame's shape, so it can be re-framed or swapped at any time. */
    const emptySlots = () => (S.doc ? S.doc.layers.filter((l) => l.type === "image" && l.slot && !l.slot.orig && l.visible && !l.locked).sort((a, b) => a.slot.n - b.slot.n) : []);
    function updateSlotBar() {
      const n = emptySlots().length;
      slotBar.hidden = !n || S.tool !== "move" || Boolean(S.crop || S.cut || S.maskEdit);
      if (n) slotBarB.querySelector("span").textContent = n > 1 ? `Add your photos (${n} frames)` : "Add your photo";
    }
    let slotPick = null;
    function pickSlot(L) { slotPick = L.id; pick("slot"); }
    async function frameSlot(L, origId, at) {
      const orig = sources.get(origId);
      if (!orig) throw new Error("The original picture is no longer here. Choose it again.");
      const ratio = L.w / L.h, zoom = clamp(at.zoom || 1, 1, 8);
      const cw = Math.min(orig.w, orig.h * ratio) / zoom, ch = cw / ratio;
      const sx = (orig.w - cw) * clamp(at.ox, 0, 1), sy = (orig.h - ch) * clamp(at.oy, 0, 1);
      const k = Math.min(1, 6000 / Math.max(cw, ch));
      const c = newCanvas(cw * k, ch * k), x = c.getContext("2d");
      const circle = L.slot.shape === "circle", radius = (L.slot.radius || 0) * (c.width / L.w);
      if (circle) { x.beginPath(); x.ellipse(c.width / 2, c.height / 2, c.width / 2, c.height / 2, 0, 0, Math.PI * 2); x.clip(); }
      else if (radius > 0) { x.beginPath(); roundRectPath(x, 0, 0, c.width, c.height, radius); x.clip(); }
      x.imageSmoothingQuality = "high";
      const bmp = await createImageBitmap(orig.blob);
      x.drawImage(bmp, sx, sy, cw, ch, 0, 0, c.width, c.height);
      bmp.close();
      const png = circle || radius > 0 || !/jpe?g/i.test(orig.type);
      const blob = await canvasBlob(c, png ? "image/png" : "image/jpeg", png ? undefined : 0.95);
      const src = await decodeSource(uid(), blob, orig.name);
      sources.set(src.id, src);
      try { await idbPut("srcs", src.id, { blob, name: src.name }); } catch { /* storage full or blocked */ }
      L.src = src.id;
      L.slot = { ...L.slot, orig: origId, ox: at.ox, oy: at.oy, zoom };
    }
    let frameQ = Promise.resolve();
    function reframe(id, patch) {
      frameQ = frameQ.then(async () => {
        const L = layerById(id);
        if (!L || !L.slot || !L.slot.orig) return;
        const next = { ...L, slot: { ...L.slot } };
        await frameSlot(next, L.slot.orig, { ...L.slot, ...patch });
        if (layerById(id) !== L) return; // undone or closed while it was being cut
        L.src = next.src; L.slot = next.slot;
        commit("Reframe photo", { panel: false, merge: true });
      }).catch((e) => toast(String((e && e.message) || e), "err"));
    }
    function frameSection(L) {
      const s = L.slot, filled = Boolean(s.orig), dis = L.locked ? { disabled: true } : {};
      const pos = (label, key, min, max, val, def, to) => slider({ label, min, max, value: val, def, unit: "%", onInput: () => {}, onCommit: (v) => reframe(L.id, { [key]: to(v) }) });
      return section("Photo frame", [
        tbtn(filled ? "Replace photo" : "Choose photo", () => pickSlot(L), { icon: filled ? "replace" : "image", primary: !filled, attrs: dis }),
        filled ? [pos("Zoom in the frame", "zoom", 100, 400, Math.round((s.zoom || 1) * 100), 100, (v) => v / 100),
          pos("Move left and right", "ox", 0, 100, Math.round(s.ox * 100), 50, (v) => v / 100),
          pos("Move up and down", "oy", 0, 100, Math.round(s.oy * 100), 50, (v) => v / 100)] : null,
        note(filled ? "The picture is cut to the frame. These move it inside the frame without losing anything." : "Drop a picture on the frame, paste one, or choose a file. It is cut to fit."),
      ], { open: true });
    }
    /** Layer effects (shadow, glow, outline) with one-click looks. Text has its own outline and shadow, so it only gets the glow here. */
    function fxDefaults() {
      const k = docK();
      return {
        shadow: { on: false, color: "#000000", opacity: 0.45, blur: Math.round(18 * k), x: 0, y: Math.round(10 * k) },
        glow: { on: false, color: "#ffd166", opacity: 0.85, size: Math.round(28 * k) },
        stroke: { on: false, color: "#ffffff", opacity: 1, width: Math.round(10 * k) },
      };
    }
    const FX_LOOKS = [
      ["none", "None"], ["sticker", "Sticker"], ["soft", "Soft"], ["lift", "Lifted"], ["hard", "Hard"], ["glow", "Glow"], ["outline", "Outline"],
    ];
    function applyLook(L, look) {
      const d = fxDefaults(), k = docK();
      const fx = { shadow: { ...d.shadow }, glow: { ...d.glow }, stroke: { ...d.stroke } };
      if (look === "sticker") { fx.stroke = { ...d.stroke, on: true, width: Math.round(14 * k) }; fx.shadow = { ...d.shadow, on: true, blur: Math.round(14 * k), y: Math.round(6 * k), opacity: 0.35 }; }
      if (look === "soft") fx.shadow = { ...d.shadow, on: true, blur: Math.round(30 * k), y: Math.round(14 * k), opacity: 0.4 };
      if (look === "lift") fx.shadow = { ...d.shadow, on: true, blur: Math.round(60 * k), y: Math.round(34 * k), opacity: 0.32 };
      if (look === "hard") fx.shadow = { ...d.shadow, on: true, blur: 0, x: Math.round(12 * k), y: Math.round(12 * k), opacity: 0.85 };
      if (look === "glow") fx.glow = { ...d.glow, on: true };
      if (look === "outline") fx.stroke = { ...d.stroke, on: true, color: "#111111", width: Math.round(6 * k) };
      if (L.type === "text") { fx.shadow.on = false; fx.stroke.on = false; }
      L.fx = look === "none" ? null : fx;
    }
    const TEXT_LOOKS = [["plain", "Plain"], ["shadow", "Shadow"], ["lift", "Lift"], ["hollow", "Hollow"], ["splice", "Splice"], ["outline", "Outline"], ["neon", "Neon"], ["pill", "Pill"]];
    const darkHex = (hex) => { const c = hexToRgb(hex) || [255, 255, 255]; return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 110; };
    function textLookOf(L) {
      const glow = fxPart(L, "glow");
      if (L.hollow) return L.shadow && L.shadow.on ? "splice" : "hollow";
      if (glow) return "neon";
      if (L.bg && L.bg.on) return "pill";
      if (L.stroke && L.stroke.on) return "outline";
      if (L.shadow && L.shadow.on) return L.shadow.x === 0 && L.shadow.blur >= L.size * 0.2 ? "lift" : "shadow";
      return "plain";
    }
    function applyTextLook(L, id) {
      const z = L.size || 96, r1 = (v) => Math.round(v * 10) / 10;
      const glowOff = () => { if (L.fx && L.fx.glow) L.fx.glow.on = false; };
      L.hollow = false; L.stroke = { ...L.stroke, on: false }; L.shadow = { ...L.shadow, on: false }; L.bg = { ...L.bg, on: false }; glowOff();
      if (id === "shadow") L.shadow = { on: true, color: "#000000", blur: r1(z * 0.08), x: r1(z * 0.03), y: r1(z * 0.05), opacity: 0.55 };
      if (id === "lift") L.shadow = { on: true, color: "#000000", blur: r1(z * 0.3), x: 0, y: r1(z * 0.08), opacity: 0.4 };
      if (id === "hollow") { L.hollow = true; L.stroke = { on: true, color: L.color, width: r1(Math.max(1, z * 0.03)) }; }
      if (id === "splice") { L.hollow = true; L.stroke = { on: true, color: L.color, width: r1(Math.max(1, z * 0.03)) }; L.shadow = { on: true, color: darkHex(L.color) ? "#ffd166" : "#f27842", blur: 0, x: r1(z * 0.06), y: r1(z * 0.06), opacity: 1 }; }
      if (id === "outline") L.stroke = { on: true, color: darkHex(L.color) ? "#ffffff" : "#111111", width: r1(Math.max(1, z * 0.05)) };
      if (id === "neon") {
        const base = L.color && L.color.toLowerCase() !== "#ffffff" ? L.color : "#ff3ea5";
        const c = hexToRgb(base) || [255, 62, 165];
        L.color = rgbToHex(...c.map((v) => Math.round(v + (255 - v) * 0.7)));
        if (!L.fx) L.fx = {};
        L.fx.glow = { on: true, color: base, size: r1(z * 0.35), opacity: 0.95 };
      }
      if (id === "pill") L.bg = { on: true, color: darkHex(L.color) ? "#ffffff" : "#111111", radius: 40, opacity: 0.9 };
    }
    function effectsSection(L) {
      if (!L || L.type === "adjust" || L.type === "redact") return null;
      const text = L.type === "text";
      const dis = L.locked;
      const d = fxDefaults();
      const part = (key) => { if (!L.fx) L.fx = {}; if (!L.fx[key]) L.fx[key] = { ...d[key] }; return L.fx[key]; };
      const B0 = binder(L, true);
      const B = {
        live: (fn) => { const g = B0.live(fn); return (v) => { fxLive(); g(v); }; },
        done: (label) => { const g = B0.done(label); return () => { fxSettle(); g(); }; },
      };
      const looks = h("div", { class: "ed-image-looks", role: "group", "aria-label": "Effect looks" },
        (text ? FX_LOOKS.filter(([id]) => id === "none" || id === "glow") : FX_LOOKS).map(([id, label]) => h("button", {
          type: "button", class: "ed-image-look", disabled: dis ? true : null, dataset: { look: id },
          onClick: () => { applyLook(L, id); commit(id === "none" ? "Remove effects" : `Effect: ${label}`); },
        }, h("span", { class: `ed-image-lookic ed-image-lookic--${id}` }), h("span", { text: label }))));
      const block = (key, title, kids) => {
        const f = (L.fx && L.fx[key]) || d[key];
        return h("div", { class: "ed-image-fxblock" },
          check(title, Boolean(f.on), (v) => { part(key).on = v; requestDraw(true); commit(v ? `${title} on` : `${title} off`); }),
          f.on ? h("div", { class: "ed-image-fxbody" }, kids(part(key))) : null);
      };
      const k = docK(), big = Math.max(100, Math.round(200 * k));
      const out = [looks];
      if (!text) out.push(block("shadow", "Drop shadow", (f) => [
        colorField({ label: "Shadow colour", value: f.color, onInput: B.live((c) => { f.color = c; }), onCommit: B.done("Shadow colour") }),
        slider({ label: "Blur", min: 0, max: big, value: Math.round(f.blur), def: d.shadow.blur, unit: "px", onInput: B.live((v) => { f.blur = v; }), onCommit: B.done("Shadow blur") }),
        slider({ label: "Offset X", min: -big, max: big, value: Math.round(f.x), def: 0, unit: "px", onInput: B.live((v) => { f.x = v; }), onCommit: B.done("Shadow offset") }),
        slider({ label: "Offset Y", min: -big, max: big, value: Math.round(f.y), def: d.shadow.y, unit: "px", onInput: B.live((v) => { f.y = v; }), onCommit: B.done("Shadow offset") }),
        slider({ label: "Opacity", min: 0, max: 100, value: Math.round((f.opacity == null ? 0.5 : f.opacity) * 100), def: 45, unit: "%", onInput: B.live((v) => { f.opacity = v / 100; }), onCommit: B.done("Shadow opacity") }),
      ]));
      out.push(block("glow", "Outer glow", (f) => [
        colorField({ label: "Glow colour", value: f.color, onInput: B.live((c) => { f.color = c; }), onCommit: B.done("Glow colour") }),
        slider({ label: "Size", min: 0, max: big, value: Math.round(f.size), def: d.glow.size, unit: "px", onInput: B.live((v) => { f.size = v; }), onCommit: B.done("Glow size") }),
        slider({ label: "Opacity", min: 0, max: 100, value: Math.round((f.opacity == null ? 0.85 : f.opacity) * 100), def: 85, unit: "%", onInput: B.live((v) => { f.opacity = v / 100; }), onCommit: B.done("Glow opacity") }),
      ]));
      if (!text) out.push(block("stroke", "Outline", (f) => [
        colorField({ label: "Outline colour", value: f.color, onInput: B.live((c) => { f.color = c; }), onCommit: B.done("Outline colour") }),
        slider({ label: "Width", min: 0, max: Math.max(60, Math.round(120 * k)), value: Math.round(f.width), def: d.stroke.width, unit: "px", onInput: B.live((v) => { f.width = v; }), onCommit: B.done("Outline width") }),
        slider({ label: "Opacity", min: 0, max: 100, value: Math.round((f.opacity == null ? 1 : f.opacity) * 100), def: 100, unit: "%", onInput: B.live((v) => { f.opacity = v / 100; }), onCommit: B.done("Outline opacity") }),
      ]));
      out.push(note(text ? "Use Outline and Shadow above for the letters; the glow lights up around them." : "Effects follow the layer's shape, including a removed background, and stay editable."));
      return section("Effects", out, { open: fxOn(L), extra: fxOn(L) ? h("span", { class: "ed-image-badge", text: "On" }) : null });
    }
    function layerBlendControls(L) {
      return [
        slider({ label: "Opacity", min: 0, max: 100, value: Math.round((L.opacity == null ? 1 : L.opacity) * 100), def: 100, unit: "%", onInput: (v) => { L.opacity = v / 100; requestDraw(true); }, onCommit: () => commit("Layer opacity", { panel: false }) }),
        selectEl("Blend mode", BLENDS, L.blend || "source-over", (v) => { L.blend = v; commit("Blend mode", { panel: false }); }),
      ];
    }
    function cropPanel() {
      if (!S.crop) initCrop();
      const C = S.crop, D = S.doc;
      const readout = h("p", { class: "ed-image-readout" });
      const straight = slider({ label: "Straighten", min: -45, max: 45, step: 0.1, value: C.angle, def: 0, unit: "°", onInput: (v) => { setStraighten(v); readout.textContent = `${Math.round(S.crop.rect.w)} × ${Math.round(S.crop.rect.h)} px`; } });
      let paintSizeNote = () => {};
      panelSync = () => { if (!S.crop) return; straight.setValue(S.crop.angle); readout.textContent = `${Math.round(S.crop.rect.w)} × ${Math.round(S.crop.rect.h)} px`; paintSizeNote(); };
      const aspects = h("div", { class: "ed-image-aspects", role: "radiogroup", "aria-label": "Aspect ratio" }, ASPECTS.map(([id, label]) => h("button", {
        type: "button", role: "radio", class: "ed-image-segb", "aria-checked": String(C.aspect === id),
        onClick: () => { setAspect(id); requestDraw(); renderPanel(); },
      }, h("span", { text: label }))));
      const sizeSel = h("select", { class: "ed-image-select", id: nid(), "aria-label": "Crop to a size" },
        h("option", { value: "", text: "Social and print sizes…" }),
        CROP_SIZES.map(([group, list]) => h("optgroup", { label: group }, list.map(([n, w, hh]) => h("option", { value: n, selected: C.aspect === "size" && C.size && C.size[0] === n ? true : null }, `${n} · ${w} × ${hh}`)))));
      sizeSel.addEventListener("change", () => {
        const z = CROP_SIZE_BY_NAME[sizeSel.value];
        if (z) { C.size = z; setAspect("size"); } else { C.size = null; setAspect("free"); }
        requestDraw(); renderPanel();
      });
      const sizeNote = h("p", { class: "ed-image-note ed-image-sizenote" });
      paintSizeNote = () => {
        const z = S.crop && S.crop.aspect === "size" ? S.crop.size : null;
        sizeNote.hidden = !z;
        if (!z) return;
        const up = Math.max(z[1] / Math.max(1, S.crop.rect.w), z[2] / Math.max(1, S.crop.rect.h));
        sizeNote.textContent = `Apply makes it exactly ${z[1]} × ${z[2]} px${up > 1.02 ? `, enlarged ${Math.round(up * 100)} % from the crop (it may look soft)` : ""}.`;
        sizeNote.classList.toggle("is-warn", up > 1.02);
      };
      const custom = C.aspect === "custom" ? h("div", { class: "ed-image-grid2" },
        numIn("Ratio W", C.custom[0], (v) => { C.custom[0] = Math.max(0.01, v); setAspect("custom"); requestDraw(); syncPanelSoft(); }, { min: 0.01, step: "0.1" }),
        numIn("Ratio H", C.custom[1], (v) => { C.custom[1] = Math.max(0.01, v); setAspect("custom"); requestDraw(); syncPanelSoft(); }, { min: 0.01, step: "0.1" })) : null;
      // image size
      let lock = true;
      const iw = numIn("Width", D.w, (v) => { if (lock) ih.input.value = String(Math.max(1, Math.round((v * D.h) / D.w))); }, { min: 1, unit: "px" });
      const ih = numIn("Height", D.h, (v) => { if (lock) iw.input.value = String(Math.max(1, Math.round((v * D.w) / D.h))); }, { min: 1, unit: "px" });
      const lockB = ibtn("link", "Keep proportions", () => { lock = !lock; lockB.setAttribute("aria-pressed", String(lock)); lockB.replaceChildren(icon(lock ? "link" : "unlink", 18)); }, { attrs: { "aria-pressed": "true" }, cls: "ed-image-lock" });
      // canvas size
      let anchor = [0.5, 0.5];
      const cw = numIn("Width", D.w, () => {}, { min: 1, unit: "px" });
      const chh = numIn("Height", D.h, () => {}, { min: 1, unit: "px" });
      const anchors = h("div", { class: "ed-image-anchor", role: "radiogroup", "aria-label": "Anchor" });
      for (const ay of [0, 0.5, 1]) for (const ax of [0, 0.5, 1]) {
        const b = h("button", { type: "button", role: "radio", class: "ed-image-anchorb", "aria-checked": String(ax === anchor[0] && ay === anchor[1]), "aria-label": `Anchor ${["top", "middle", "bottom"][ay * 2]} ${["left", "centre", "right"][ax * 2]}` });
        b.addEventListener("click", () => { anchor = [ax, ay]; for (const x of anchors.children) x.setAttribute("aria-checked", String(x === b)); });
        anchors.append(b);
      }
      panelSync();
      return [
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Aspect ratio" }), aspects),
        custom,
        sizeSel,
        sizeNote,
        straight,
        readout,
        h("div", { class: "ed-image-btnrow" },
          ibtn("rotateL", "Rotate 90° left", () => rotateDoc(-1)), ibtn("rotateR", "Rotate 90° right", () => rotateDoc(1)),
          ibtn("flipH", "Flip horizontal", () => flipDoc("h")), ibtn("flipV", "Flip vertical", () => flipDoc("v"))),
        h("div", { class: "ed-image-grid2" }, tbtn("Cancel", () => cancelCrop()), tbtn("Apply crop", () => applyCrop(), { primary: true, icon: "check" })),
        note(coarse ? "Drag the corners to crop, drag inside to move the frame, drag outside it to straighten. Pick an aspect ratio above to keep the shape." : "Drag the corners to crop, drag inside to move the frame, drag outside it to straighten. Shift keeps the shape."),
        section("Image size", [
          h("div", { class: "ed-image-sizerow" }, iw, lockB, ih),
          tbtn("Resize image", () => resizeDoc(Math.round(Number(iw.input.value)), Math.round(Number(ih.input.value))), { icon: "check" }),
        ], { open: false }),
        section("Canvas size", [
          h("div", { class: "ed-image-sizerow" }, cw, h("span", { class: "ed-image-x", text: "×" }), chh),
          h("div", { class: "ed-image-anchorrow" }, h("span", { class: "ed-image-lbl", text: "Anchor" }), anchors),
          tbtn("Change canvas size", () => canvasSizeDoc(Math.round(Number(cw.input.value)), Math.round(Number(chh.input.value)), anchor[0], anchor[1]), { icon: "check" }),
        ], { open: false }),
        section("Background", [
          check("Transparent", !D.bg, (v) => { D.bg = v ? null : "#ffffff"; commit("Background"); }),
          D.bg ? colorField({ label: "Colour", value: D.bg, onInput: (c) => { D.bg = c; requestDraw(true); }, onCommit: () => commit("Background colour", { panel: false }) }) : null,
        ], { open: false }),
      ];
    }
    function textPanel() {
      const L = selLayer();
      const isL = Boolean(L && L.type === "text");
      const T = isL ? L : set.text;
      const B = binder(T, isL);
      const out = [];
      if (isL) {
        out.push(layerHead(L));
        const ta = h("textarea", { class: "ed-image-ta", rows: "3", "aria-label": "Text" });
        ta.value = L.text;
        ta.addEventListener("input", () => { L.text = ta.value; fitText(L); if (S.editing === L.id) { textEd.value = ta.value; positionTextEd(); } requestDraw(true); });
        ta.addEventListener("change", () => { if (L.text.trim()) commit("Edit text", { panel: false }); });
        panelTextArea = ta;
        out.push(ta);
        out.push(h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Text style" }),
          h("div", { class: "ed-image-tlooks", role: "group", "aria-label": "Text styles" }, TEXT_LOOKS.map(([id, label]) => h("button", {
            type: "button", class: "ed-image-tlook", dataset: { look: id }, disabled: L.locked ? true : null, "aria-pressed": String(textLookOf(L) === id),
            onClick: () => { applyTextLook(L, id); fitText(L); commit(`Text style: ${label}`); },
          }, h("span", { class: `ed-image-tlookic ed-image-tlookic--${id}`, text: "Ag" }), h("span", { class: "ed-image-tlookn", text: label }))))));
      } else out.push(note("Click the image to add text. These settings apply to new text; select a text layer to change it."));
      const maxSize = Math.max(400, Math.round(Math.min(S.doc.w, S.doc.h) * 0.8));
      const toggle = (key, ic, label, val, on) => { const b = ibtn(ic, label, () => { const v = on(); b.setAttribute("aria-pressed", String(v)); B.both(() => {}, label)(); renderPanel(); }, { attrs: { "aria-pressed": String(Boolean(val)) }, cls: `ed-image-${key}` }); return b; };
      out.push(
        selectEl("Font", [...FONTS, ...userFonts].map(([n, stack]) => [n, n, `font-family:${stack}`]), T.font, B.both((v) => { T.font = v; }, "Font")),
        (() => {
          const inp = h("input", { type: "file", accept: ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2", multiple: true, hidden: true, class: "ed-image-fontfile", "aria-label": "Choose a font file", tabindex: "-1" });
          inp.addEventListener("change", () => { const fs = [...(inp.files || [])]; inp.value = ""; if (fs.length) addFontFiles(fs); });
          return h("div", { class: "ed-image-fontadd" },
            tbtn("Add a font…", () => inp.click(), { icon: "plus", cls: "ed-image-fontaddb", title: "Use your own font file (.ttf, .otf, .woff or .woff2)" }), inp,
            userFonts.length ? null : h("span", { class: "ed-image-hint", text: ".ttf, .otf or .woff file" }));
        })(),
        h("div", { class: "ed-image-grid2" },
          selectEl("Weight", WEIGHTS, T.weight, B.both((v) => { T.weight = Number(v); }, "Font weight")),
          h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Alignment" }),
            seg([["left", "Align left", "textL"], ["center", "Centre", "textC"], ["right", "Align right", "textR"]], T.align, B.both((v) => { T.align = v; }, "Text alignment"), "Alignment", { bare: true }))),
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Style" }), h("div", { class: "ed-image-btnrow ed-image-btnrow--tight", role: "group", "aria-label": "Style" },
          toggle("italic", "text", "Italic", T.italic, () => (T.italic = !T.italic)),
          toggle("underline", "underline", "Underline", T.deco === "underline", () => { T.deco = T.deco === "underline" ? "none" : "underline"; return T.deco === "underline"; }),
          toggle("strike", "strike", "Strike-through", T.deco === "strike", () => { T.deco = T.deco === "strike" ? "none" : "strike"; return T.deco === "strike"; }),
          toggle("caps", "caps", "All capitals", T.caps, () => (T.caps = !T.caps)))),
        slider({ label: "Curve", min: -100, max: 100, value: Math.round(T.curve || 0), def: 0, unit: "%", onInput: B.live((v) => { T.curve = v; }), onCommit: B.done("Curve text") }),
        isL ? check("Wrap lines at a set width", wrapOf(T) > 0, (v) => {
          if (v) { const m = textMetrics({ ...T, wrap: 0 }, true); T.wrap = Math.ceil(m.w - m.pad * 2) + 1; } else T.wrap = 0;
          fitText(T);
          if (S.editing === T.id) positionTextEd();
          commit(v ? "Wrap text" : "Fit the box to the text");
          renderPanel();
        }) : null,
        isL && wrapOf(T) > 0 ? slider({ label: "Box width", min: Math.max(4, Math.round(T.size * 0.6)), max: Math.max(200, Math.round(S.doc.w * 1.5)), numMax: 100000, value: Math.round(wrapOf(T)), def: Math.round(wrapOf(T)), unit: "px", onInput: B.live((v) => { T.wrap = v; }), onCommit: B.done("Text box width") }) : null,
        isL && wrapOf(T) > 0 ? note("Or drag a side handle of the text box.") : null,
        slider({ label: isL ? "Size" : "Size (0 = fit the image)", min: isL ? 4 : 0, max: maxSize, numMax: 4000, value: Math.round(T.size || 0), def: isL ? Math.round(T.size) : 0, unit: "px", onInput: B.live((v) => { T.size = isL ? Math.max(4, v) : v; }), onCommit: B.done("Text size") }),
        colorField({ label: "Colour", value: T.color, onInput: B.live((c) => { T.color = c; }), onCommit: B.done("Text colour") }),
        slider({ label: "Line height", min: 0.7, max: 3, step: 0.05, value: T.lineHeight, def: 1.15, onInput: B.live((v) => { T.lineHeight = v; }), onCommit: B.done("Line height") }),
        slider({ label: "Letter spacing", min: -20, max: 100, value: T.letterSpacing || 0, def: 0, unit: "%", onInput: B.live((v) => { T.letterSpacing = v; }), onCommit: B.done("Letter spacing") }),
        section("Outline", [
          check("Outline", T.stroke.on, B.both((v) => { T.stroke.on = v; }, "Outline")),
          check("Hollow letters (outline only)", Boolean(T.hollow), B.both((v) => { T.hollow = v; }, "Hollow letters")),
          colorField({ label: "Outline colour", value: T.stroke.color, onInput: B.live((c) => { T.stroke.color = c; }), onCommit: B.done("Outline colour") }),
          slider({ label: "Width", min: 0, max: Math.max(40, Math.round((T.size || 96) / 3)), step: 0.5, value: T.stroke.width, def: 0, unit: "px", onInput: B.live((v) => { T.stroke.width = v; if (v > 0) T.stroke.on = true; }), onCommit: B.done("Outline width") }),
        ], { open: Boolean(T.stroke.on || T.hollow) }),
        section("Shadow", [
          check("Shadow", T.shadow.on, B.both((v) => { T.shadow.on = v; }, "Shadow")),
          colorField({ label: "Shadow colour", value: T.shadow.color, onInput: B.live((c) => { T.shadow.color = c; }), onCommit: B.done("Shadow colour") }),
          slider({ label: "Blur", min: 0, max: Math.max(100, Math.round(T.size || 96)), value: Math.round(T.shadow.blur), def: 0, unit: "px", onInput: B.live((v) => { T.shadow.blur = v; }), onCommit: B.done("Shadow blur") }),
          h("div", { class: "ed-image-grid2" },
            slider({ label: "Offset X", min: -200, max: 200, value: Math.round(T.shadow.x), def: 0, onInput: B.live((v) => { T.shadow.x = v; }), onCommit: B.done("Shadow offset") }),
            slider({ label: "Offset Y", min: -200, max: 200, value: Math.round(T.shadow.y), def: 0, onInput: B.live((v) => { T.shadow.y = v; }), onCommit: B.done("Shadow offset") })),
          slider({ label: "Opacity", min: 0, max: 100, value: Math.round((T.shadow.opacity == null ? 0.5 : T.shadow.opacity) * 100), def: 50, unit: "%", onInput: B.live((v) => { T.shadow.opacity = v / 100; }), onCommit: B.done("Shadow opacity") }),
        ], { open: Boolean(T.shadow.on) }),
        section("Background", [
          check("Background pill", T.bg.on, B.both((v) => { T.bg.on = v; }, "Text background")),
          colorField({ label: "Background colour", value: T.bg.color, onInput: B.live((c) => { T.bg.color = c; }), onCommit: B.done("Text background colour") }),
          slider({ label: "Roundness", min: 0, max: 100, value: T.bg.radius, def: 40, unit: "%", onInput: B.live((v) => { T.bg.radius = v; }), onCommit: B.done("Background roundness") }),
          slider({ label: "Opacity", min: 0, max: 100, value: Math.round((T.bg.opacity == null ? 1 : T.bg.opacity) * 100), def: 85, unit: "%", onInput: B.live((v) => { T.bg.opacity = v / 100; }), onCommit: B.done("Background opacity") }),
        ], { open: Boolean(T.bg.on) }),
        isL ? effectsSection(L) : null,
      );
      return out;
    }
    function shapePanel() {
      const L = selLayer();
      const isL = Boolean(L && L.type === "shape");
      const T = isL ? L : set.shape;
      const B = binder(T, isL);
      const line = T.kind === "line" || T.kind === "arrow";
      const out = [isL ? layerHead(L) : note(coarse ? "Drag on the image to draw a shape." : "Drag on the image to draw a shape. Shift makes squares and circles and snaps lines to 15°.")];
      out.push(seg(SHAPE_KINDS, T.kind, (v) => {
        const wasLine = isLine(T);
        T.kind = v;
        if (isL) {
          if (isLine(T) && !wasLine) { T.h = Math.max(2, T.stroke.width); }
          else if (!isLine(T) && wasLine) { T.h = Math.max(8, T.w * 0.6); }
          if (/^(Rectangle|Ellipse|Triangle|Polygon|Star|Heart|Speech bubble|Line|Arrow)( \d+)?$/.test(T.name || "")) T.name = SHAPE_NAMES[v];
          requestDraw(true);
          commit("Shape type");
        } else { saveSettings(); renderPanel(); }
      }, "Shape", { cls: "ed-image-seg--wrap" }));
      if (T.kind === "polygon") out.push(slider({ label: "Sides", min: 3, max: 12, value: T.sides || 6, def: 6, onInput: B.live((v) => { T.sides = v; }), onCommit: B.done("Polygon sides") }));
      if (T.kind === "star") out.push(
        slider({ label: "Points", min: 3, max: 20, value: T.points || 5, def: 5, onInput: B.live((v) => { T.points = v; }), onCommit: B.done("Star points") }),
        slider({ label: "Inner size", min: 10, max: 90, value: T.inner == null ? 45 : T.inner, def: 45, unit: "%", onInput: B.live((v) => { T.inner = v; }), onCommit: B.done("Star inner size") }));
      const maxW = Math.max(60, Math.round(Math.min(S.doc.w, S.doc.h) / 10));
      if (line) {
        out.push(
          colorField({ label: "Colour", value: T.stroke.color, onInput: B.live((c) => { T.stroke.color = c; }), onCommit: B.done("Line colour") }),
          slider({ label: "Width", min: 1, max: maxW, step: 0.5, value: T.stroke.width, def: 6, unit: "px", onInput: B.live((v) => { T.stroke.width = v; }), onCommit: B.done("Line width") }),
          seg([["solid", "Solid"], ["dash", "Dashed"], ["dot", "Dotted"]], T.stroke.dash || "solid", B.both((v) => { T.stroke.dash = v; }, "Line style"), "Line style"));
      } else {
        out.push(
          section("Fill", [
            check("Fill", T.fill.on, B.both((v) => { T.fill.on = v; }, "Fill")),
            colorField({ label: "Fill colour", value: T.fill.color, onInput: B.live((c) => { T.fill.color = c; T.fill.on = true; }), onCommit: B.done("Fill colour") }),
          ]),
          section("Outline", [
            check("Outline", T.stroke.on, B.both((v) => { T.stroke.on = v; }, "Outline")),
            colorField({ label: "Outline colour", value: T.stroke.color, onInput: B.live((c) => { T.stroke.color = c; T.stroke.on = true; }), onCommit: B.done("Outline colour") }),
            slider({ label: "Width", min: 0, max: maxW, step: 0.5, value: T.stroke.width, def: 6, unit: "px", onInput: B.live((v) => { T.stroke.width = v; }), onCommit: B.done("Outline width") }),
            seg([["solid", "Solid"], ["dash", "Dashed"], ["dot", "Dotted"]], T.stroke.dash || "solid", B.both((v) => { T.stroke.dash = v; }, "Line style"), "Line style"),
          ], { open: Boolean(T.stroke.on) }),
        );
        if (ROUNDABLE.has(T.kind)) out.push(slider({ label: "Corner radius", min: 0, max: Math.max(200, Math.round(Math.min(T.w || 400, T.h || 400) / 2)), value: Math.round(T.radius || 0), def: 0, unit: "px", onInput: B.live((v) => { T.radius = v; }), onCommit: B.done("Corner radius") }));
      }
      if (isL) out.push(effectsSection(L), section("Blending", layerBlendControls(L), { open: false }));
      return out;
    }
    function drawTargetNote(eraser) {
      const L = selLayer();
      const inSel = S.doc && !selEmpty(S.doc.selection) ? " Only inside the selection." : "";
      if (S.maskEdit && L && L.id === S.maskEdit) return maskPaintControls(L, eraser);
      if (eraser) return note(L && L.type !== "redact" ? `Erasing on “${lname(L)}”.${L.type === "image" || L.type === "draw" ? "" : " It erases through a layer mask, so the layer stays editable."}${inSel} Undo brings it back.` : "Select a layer to erase it.");
      return note(L && L.type === "draw" ? `Drawing on “${lname(L)}”.${inSel}` : `Your strokes go on a new drawing layer above the selected one.${inSel}`);
    }
    /** While a layer mask is being painted: what the brush does to it. */
    function maskPaintControls(L, eraser) {
      return h("div", { class: "ed-image-maskbox" },
        h("p", { class: "ed-image-note", text: `Painting the mask of “${lname(L)}”. ${eraser ? "The eraser does the opposite of the brush." : "Hide paints the layer away, Show paints it back."}` }),
        seg([["hide", "Hide"], ["show", "Show"]], set.mask.hide ? "hide" : "show", (v) => { set.mask.hide = v === "hide"; saveSettings(); }, "Brush on the mask"),
        tbtn("Done editing the mask", () => setMaskEdit(null), { icon: "check" }));
    }
    function setMaskEdit(id, quiet) {
      S.maskEdit = id || null;
      root.classList.toggle("is-maskedit", Boolean(S.maskEdit));
      maskBar.hidden = !S.maskEdit;
      if (S.maskEdit) {
        const L = layerById(S.maskEdit);
        maskBarText.textContent = L ? `Editing the mask of “${lname(L)}”` : "Editing a mask";
        if (!["brush", "eraser", "fill"].includes(S.tool)) setTool("brush");
      }
      if (!quiet) { renderPanel(); requestDraw(); }
    }
    function newMask(L, fromSel) {
      if (!L || L.locked) return;
      const sel = S.doc.selection;
      if (fromSel && !selEmpty(sel)) {
        L.lmask = { fill: 0, inv: false, on: true, ops: [{ id: uid(), tool: "fill", hide: false, clip: mapSel(sel, docToLayerAff(L), 1 / Math.max(1e-6, L.w)) }] };
        S.doc.selection = null;
        commit("Mask from selection");
      } else {
        L.lmask = { fill: 255, inv: false, on: true, ops: [] };
        commit("Add layer mask");
        setMaskEdit(L.id);
      }
    }
    /* Everything the selection tools can do with a selection. */
    /** The selected layer or, with none selected, the only layer that fits (a one-photo document needs no extra click). */
    function activeLayer(ok = () => true) {
      const L = selLayer();
      if (L || !S.doc) return L;
      const c = S.doc.layers.filter((l) => l.visible && ok(l));
      if (c.length !== 1) return null;
      S.sel = c[0].id;
      return c[0];
    }
    function needLayer() { const L = activeLayer(); if (!L) toast("Select a layer first."); else if (L.locked) { toast("This layer is locked."); return null; } return L; }
    function deleteInSel() {
      const D = S.doc, L = needLayer();
      if (!L || selEmpty(D.selection)) return;
      const clip = clipFor(L);
      if (L.type === "image") (L.mask = L.mask || []).push({ id: uid(), tool: "clear", clip });
      else if (L.type === "draw") L.strokes.push({ id: uid(), tool: "clear", clip });
      else if (L.type === "redact") { toast("Redactions cannot be partly deleted. Delete the layer instead."); return; }
      else {
        if (!L.lmask || L.lmask.on === false) L.lmask = { fill: 255, inv: false, on: true, ops: [] };
        L.lmask.ops.push({ id: uid(), tool: "fill", hide: !L.lmask.inv, clip });
      }
      commit("Delete selected pixels");
    }
    function fillSel() {
      const D = S.doc;
      if (selEmpty(D.selection)) return;
      const T = paintTarget("Fill");
      if (!T) return;
      const clip = clipFor(T.L);
      pushOp(T.L, T.target, T.target === "lmask" ? { id: uid(), tool: "fill", hide: set.mask.hide, clip } : { id: uid(), tool: "fill", color: set.brush.color, opacity: 1, clip });
      commit("Fill selection");
    }
    function copySelToLayer() {
      const D = S.doc, L = activeLayer();
      if (!L) { toast("Select a layer first."); return; }
      if (selEmpty(D.selection)) { duplicateLayer(); return; }
      if (L.type === "redact") { toast("Redactions cannot be copied in part."); return; }
      const c = structuredClone(L);
      c.id = uid();
      c.name = `${L.name} (copy)`;
      c.locked = false;
      const out = mapSel(D.selection, docToLayerAff(L), 1 / Math.max(1e-6, L.w));
      out.inv = !out.inv;
      if (!c.lmask || c.lmask.on === false) c.lmask = { fill: 255, inv: false, on: true, ops: [] };
      c.lmask.ops.push({ id: uid(), tool: "fill", hide: !c.lmask.inv, clip: out });
      insertLayer(c);
      if (S.maskEdit) setMaskEdit(null, true);
      commit("Copy to new layer");
    }
    function adjLayerFromSel() { addAdjustLayer(true); }
    function cropToSel() {
      const D = S.doc;
      if (selEmpty(D.selection)) return;
      const k = Math.min(1, 1600 / Math.max(D.w, D.h));
      const w = Math.max(1, Math.round(D.w * k)), hh = Math.max(1, Math.round(D.h * k));
      const m = renderSel(D.selection, w, hh, w / D.w, hh / D.h, getMask);
      const a = m.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, hh).data;
      let x0 = w, y0 = hh, x1 = -1, y1 = -1;
      for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (a[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) { toast("The selection is empty."); return; }
      const r = { x: x0 / k, y: y0 / k, w: (x1 + 1 - x0) / k, h: (y1 + 1 - y0) / k };
      r.x = clamp(r.x, 0, D.w); r.y = clamp(r.y, 0, D.h); r.w = Math.min(r.w, D.w - r.x); r.h = Math.min(r.h, D.h - r.y);
      setTool("crop");
      S.crop.aspect = "free"; S.crop.angle = 0;
      S.crop.rect = { ...r }; S.crop.base = { ...r };
      renderPanel(); requestDraw();
      toast("Check the frame, then Apply crop.");
    }
    function addAdjustLayer(fromSel) {
      const D = S.doc;
      if (!D) return;
      const L = mkLayer("adjust", { x: D.w / 2, y: D.h / 2, w: D.w, h: D.h, adj: {}, curves: null, levels: null, cb: null, post: null, filter: null });
      if (fromSel && !selEmpty(D.selection)) {
        L.lmask = { fill: 0, inv: false, on: true, ops: [{ id: uid(), tool: "fill", hide: false, clip: mapSel(D.selection, docToLayerAff(L), 1 / L.w) }] };
      }
      insertLayer(L);
      if (S.maskEdit) setMaskEdit(null, true);
      S.tab = "adjust";
      renderTabs();
      commit(L.lmask ? "Adjustment layer from selection" : "Add adjustment layer");
    }
    /** The layer-mask operation that holds a layer's background cut (it records its box and strokes in `cut`). */
    const cutOpOf = (L) => (L && L.lmask && L.lmask.on !== false && (L.lmask.ops || []).find((o) => o.cut)) || null;
    /** Remove the background of a photo layer: a plain backdrop by colour, anything else by a graph cut in the worker.
     *  The result hides the background through the layer mask (one operation, replaced when the cut is refined), so it
     *  stays editable and undoable. spec: { rect: [u0, v0, u1, v1] | null, strokes: [{ keep, r, pts }] } in box units. */
    async function removeBackground(L, spec, label) {
      const src = L && sources.get(L.src);
      if (!src || L.locked || S.busy) return false;
      const id = L.id;
      const cut = spec || { rect: null, strokes: [] };
      const tok = { stop: null, cancelled: false };
      setBusy(spec ? "Refining the cut…" : "Removing the background…", { cancel: () => { tok.cancelled = true; if (tok.stop) tok.stop(); } });
      try {
        const r = await cutMask(retouchedPreview(L, src).img, { tol: set.bgTol, rect: cut.rect, strokes: cut.strokes }, busyProgress, tok);
        const L2 = layerById(id);
        if (tok.cancelled || !L2) return false;
        if (r.fg < 0.002) { toast("No subject found. Use Refine to draw a box around it or paint Keep over it.", "warn"); return false; }
        if (r.fg > 0.995) { toast(r.mode === "plain" ? "That would remove almost everything. Try a lower tolerance." : "The whole layer looks like the subject. Use Refine and paint Remove over the background.", "warn"); return false; }
        const srcId = await addCanvasSource(r.canvas, "background");
        const clip = { ops: [{ mode: "add", kind: "mask", src: srcId, m: [1, 0, 0, 1, 0, 0] }], inv: false, feather: r.mode === "plain" ? +(0.7 / r.canvas.width).toFixed(6) : 0 };
        const prev = cutOpOf(L2);
        if (prev) { prev.clip = clip; prev.cut = cut; prev.hide = !L2.lmask.inv; }
        else {
          if (!L2.lmask || L2.lmask.on === false) L2.lmask = { fill: 255, inv: false, on: true, ops: [] };
          L2.lmask.ops.push({ id: uid(), tool: "fill", hide: !L2.lmask.inv, clip, cut });
        }
        commit(label || "Remove background");
        if (!spec) toast(`Removed ${Math.round((1 - r.fg) * 100)}% of the layer. Refine fixes what it missed.`);
        return true;
      } catch (err) {
        if (!tok.cancelled) toast(`Could not remove the background: ${err && err.message ? err.message : err}`, "err");
        return false;
      } finally { setBusy(null); }
    }
    /* Refining the cut: Keep and Remove strokes and a box re-run it with those as hard seeds. */
    function setCut(id, quiet) {
      const L = id ? layerById(id) : null;
      S.cut = L && cutOpOf(L) ? id : null;
      if (S.cut && S.maskEdit) setMaskEdit(null, true);
      if (S.cut && S.tool !== "move") setTool("move");
      cutBar.hidden = !S.cut;
      root.classList.toggle("is-cutedit", Boolean(S.cut));
      for (const b of cutModeBtns) b.setAttribute("aria-checked", String(b.dataset.v === set.cut.mode));
      setCursor();
      if (!quiet) { renderPanel(); requestDraw(); }
    }
    function setCutMode(v) {
      set.cut.mode = v;
      saveSettings();
      for (const b of cutModeBtns) b.setAttribute("aria-checked", String(b.dataset.v === v));
      setCursor();
      renderPanel();
      requestDraw();
    }
    function cutDown(dx, dy) {
      const L = layerById(S.cut);
      if (!L || !cutOpOf(L)) { setCut(null); return; }
      if (L.locked) { toast("This layer is locked. Unlock it in Layers to refine it."); return; }
      act = { type: "cut", id: L.id, box: set.cut.mode === "box", keep: set.cut.mode !== "remove", size: set.cut.size / V.z, pts: [[dx, dy], [dx, dy]] };
      requestDraw();
    }
    function cutUp(a) {
      const L = layerById(a.id), op = cutOpOf(L);
      if (!L || !op) return;
      const toBox = (p) => docToLayer(L, p[0], p[1]).map((v) => +clamp(v, -0.05, 1.05).toFixed(5));
      const cut = structuredClone(op.cut || { rect: null, strokes: [] });
      if (a.box) {
        const [u0, v0] = toBox(a.pts[0]), [u1, v1] = toBox(a.pts[1]);
        const r = [clamp(Math.min(u0, u1), 0, 1), clamp(Math.min(v0, v1), 0, 1), clamp(Math.max(u0, u1), 0, 1), clamp(Math.max(v0, v1), 0, 1)].map((v) => +v.toFixed(5));
        if ((r[2] - r[0]) * L.w < 8 || (r[3] - r[1]) * L.h < 8) { toast("Drag a box around the subject."); return; }
        cut.rect = r;
      } else {
        const pts = [];
        for (const p of a.pts.length > 2 ? a.pts.slice(1) : a.pts.slice(0, 1)) pts.push(...toBox(p));
        cut.strokes = (cut.strokes || []).concat([{ keep: a.keep, r: +((a.size / 2) / Math.max(1, L.w)).toFixed(6), pts }]);
      }
      removeBackground(L, cut, `Refine background: ${a.box ? "box" : a.keep ? "keep" : "remove"}`);
    }
    /** The refine marks over the canvas: the box and the strokes so far, and the one being drawn. */
    function drawCutOverlay(x) {
      const L = layerById(S.cut), op = cutOpOf(L);
      if (!L || !op) return;
      const cut = op.cut || {};
      const line = (pts, keep, wpx) => {
        if (!pts.length) return;
        x.save();
        x.lineCap = "round"; x.lineJoin = "round"; x.lineWidth = Math.max(2, wpx);
        x.strokeStyle = keep ? "rgba(40, 200, 90, 0.5)" : "rgba(235, 60, 60, 0.5)";
        x.beginPath();
        pts.forEach((p, i) => { const [sx, sy] = toS(p[0], p[1]); if (i) x.lineTo(sx, sy); else { x.moveTo(sx, sy); x.lineTo(sx + 0.01, sy); } });
        x.stroke();
        x.restore();
      };
      for (const st of cut.strokes || []) {
        const pts = [];
        for (let i = 0; i + 1 < st.pts.length; i += 2) pts.push(layerToDoc(L, st.pts[i], st.pts[i + 1]));
        line(pts, st.keep, st.r * 2 * L.w * V.z);
      }
      const boxPath = (q) => { x.beginPath(); q.forEach((p, i) => { const [sx, sy] = toS(p[0], p[1]); if (i) x.lineTo(sx, sy); else x.moveTo(sx, sy); }); x.closePath(); };
      if (cut.rect) {
        const [u0, v0, u1, v1] = cut.rect;
        boxPath([[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => layerToDoc(L, u, v)));
        x.save(); x.setLineDash([6, 4]); x.lineWidth = 1.5; x.strokeStyle = accent; x.stroke(); x.restore();
      }
      if (act && act.type === "cut") {
        if (act.box) {
          const [a, b] = act.pts;
          boxPath([a, [b[0], a[1]], b, [a[0], b[1]]]);
          x.save(); x.setLineDash([6, 4]); x.lineWidth = 1.5; x.strokeStyle = accent; x.stroke(); x.restore();
        } else line(act.pts.slice(1), act.keep, act.size * V.z);
      }
    }
    function selectPanel() {
      const sl = set.select, D = S.doc, has = !selEmpty(D.selection);
      const out = [
        seg([["rect", "Rectangle", "rect"], ["ellipse", "Ellipse", "ellipse"], ["lasso", "Lasso", "lasso"], ["wand", "Magic wand", "wand"]], sl.mode, (v) => { sl.mode = v; saveSettings(); renderPanel(); }, "Select by"),
        seg([["new", "New"], ["add", "Add"], ["sub", "Subtract"], ["int", "Overlap"]], sl.op, (v) => { sl.op = v; saveSettings(); }, "Combine"),
      ];
      if (sl.mode === "wand") {
        out.push(slider({ label: "Tolerance", min: 0, max: 128, value: sl.tol, def: 32, onInput: (v) => { sl.tol = v; }, onCommit: () => saveSettings() }),
          check("Only connected pixels", sl.contiguous, (v) => { sl.contiguous = v; saveSettings(); }));
      }
      out.push(h("div", { class: "ed-image-grid2" },
        tbtn("Select all", () => selectAll(), { title: `Select all (${MOD}A)` }),
        tbtn("Deselect", () => deselect(), { title: `Deselect (${MOD}D)`, attrs: has ? {} : { disabled: true } }),
        tbtn("Invert", () => invertSel(), { icon: "invert", title: `Invert selection (⇧${MOD}I)` }),
        tbtn("Background", () => selectBackground(), { icon: "target", title: "Select the plain background that touches the edges" })));
      if (sl.mode !== "wand") out.push(slider({ label: "Background tolerance", min: 0, max: 128, value: set.bgTol, def: 40, onInput: (v) => { set.bgTol = v; }, onCommit: () => saveSettings() }));
      if (has) {
        const sel = D.selection;
        out.push(slider({ label: "Feather", min: 0, max: Math.max(50, Math.round(Math.min(D.w, D.h) / 8)), value: Math.round(sel.feather || 0), def: 0, unit: "px",
          onInput: (v) => { D.selection.feather = v; requestDraw(true); }, onCommit: () => commit("Feather selection", { panel: false, merge: true }) }));
        const L = selLayer() || (D.layers.filter((l) => l.visible).length === 1 ? D.layers.find((l) => l.visible) : null);
        out.push(section("With the selection", [
          h("div", { class: "ed-image-grid2" },
            tbtn("Delete pixels", () => deleteInSel(), { icon: "trash", title: "Delete what is selected on this layer (Delete)", attrs: L ? {} : { disabled: true } }),
            tbtn("Fill", () => fillSel(), { icon: "fill", title: "Fill with the brush colour" }),
            tbtn("Copy to layer", () => copySelToLayer(), { icon: "duplicate", title: `Copy to a new layer (${MOD}J)`, attrs: L ? {} : { disabled: true } }),
            tbtn("Layer mask", () => newMask(activeLayer(), true), { icon: "mask", title: "Mask the selected layer to the selection", attrs: L && !L.locked ? {} : { disabled: true } }),
            tbtn("Adjust only this", () => adjLayerFromSel(), { icon: "adjLayer", title: "New adjustment layer limited to the selection" }),
            tbtn("Crop to it", () => cropToSel(), { icon: "crop" })),
        ]));
      }
      out.push(note(coarse ? "Drag to select. Use Combine to add to or take from the selection. Edits, brushes and filters only change what is selected." : "Drag to select. Shift adds, Alt subtracts, Shift+Alt intersects. Brushes, fills, erasing and deleting only change what is selected. M rectangle, L lasso, W wand."));
      return out;
    }
    function fillPanel() {
      const f = set.fill;
      const L = selLayer();
      const out = [seg([["gradient", "Gradient"], ["bucket", "Paint bucket"]], f.mode, (v) => { f.mode = v; saveSettings(); renderPanel(); }, "Tool")];
      const masking = S.maskEdit && L && L.id === S.maskEdit;
      if (f.mode === "gradient") {
        out.push(seg([["linear", "Linear"], ["radial", "Radial"]], f.kind, (v) => { f.kind = v; saveSettings(); }, "Shape"));
        if (!masking) {
          out.push(colorField({ label: "Start colour", value: set.brush.color, onInput: (c) => { set.brush.color = c; }, onCommit: () => saveSettings() }),
            seg([["transparent", "To transparent"], ["color", "To a colour"]], f.to, (v) => { f.to = v; saveSettings(); renderPanel(); }, "Ends"));
          if (f.to === "color") out.push(colorField({ label: "End colour", value: f.c2, onInput: (c) => { f.c2 = c; }, onCommit: () => saveSettings() }));
        }
      } else {
        if (!masking) out.push(colorField({ label: "Colour", value: set.brush.color, onInput: (c) => { set.brush.color = c; }, onCommit: () => saveSettings() }));
        out.push(slider({ label: "Tolerance", min: 0, max: 128, value: f.tol, def: 32, onInput: (v) => { f.tol = v; }, onCommit: () => saveSettings() }),
          check("Only connected pixels", f.contiguous, (v) => { f.contiguous = v; saveSettings(); }));
      }
      if (!masking) out.push(slider({ label: "Opacity", min: 5, max: 100, value: Math.round(f.opacity * 100), def: 100, unit: "%", onInput: (v) => { f.opacity = v / 100; }, onCommit: () => saveSettings() }));
      out.push(masking ? maskPaintControls(L, false) : note(`${f.mode === "gradient" ? (coarse ? "Drag across the image to draw the gradient." : "Drag across the image to draw the gradient. Shift snaps to 45°.") : "Click an area to fill it with colour. Tolerance sets how alike the pixels must be."} ${L && L.type === "draw" ? `It goes on “${lname(L)}”.` : "It goes on a new drawing layer."}${!selEmpty(S.doc.selection) ? " Only inside the selection." : ""}`));
      return out;
    }
    function retouchPanel() {
      const b = set.retouch, L = selLayer();
      const grid = h("div", { class: "ed-image-rgrid", role: "radiogroup", "aria-label": "Retouch tool" }, RETOUCH.map(([id, label, ic]) => h("button", {
        type: "button", role: "radio", class: "ed-image-segb", "aria-checked": String(b.mode === id), title: label,
        onClick: () => { b.mode = id; S.pickSrc = false; saveSettings(); renderPanel(); requestDraw(); },
      }, icon(ic, 16), h("span", { text: label }))));
      const out = [grid,
        slider({ label: "Size", min: 2, max: 600, value: b.size, def: 40, unit: "px", onInput: (v) => { b.size = v; requestDraw(); }, onCommit: () => saveSettings() }),
        slider({ label: "Hardness", min: 0, max: 100, value: Math.round(b.hard * 100), def: 50, unit: "%", onInput: (v) => { b.hard = v / 100; }, onCommit: () => saveSettings() })];
      if (!["spot", "heal"].includes(b.mode)) out.push(slider({ label: "Strength", min: 1, max: 100, value: Math.round(b.amt * 100), def: 50, unit: "%", onInput: (v) => { b.amt = v / 100; }, onCommit: () => saveSettings() }));
      if (b.mode === "clone" || b.mode === "heal") {
        const setB = tbtn(S.pickSrc ? "Tap the source…" : S.cloneSrc ? "Set a new source" : "Set source", () => { S.pickSrc = !S.pickSrc; renderPanel(); if (S.pickSrc) toast(coarse ? "Tap the spot to copy from." : "Click the spot to copy from."); }, { icon: "target", attrs: { "aria-pressed": String(S.pickSrc) } });
        out.push(h("div", { class: "ed-image-grid2" }, setB, tbtn("Clear source", () => { S.cloneSrc = null; S.cloneOff = null; S.pickSrc = false; renderPanel(); requestDraw(); }, { attrs: S.cloneSrc ? {} : { disabled: true } })));
      }
      const tips = {
        spot: "Paint over a blemish, dust or a small object. The editor finds matching texture nearby and blends it in.",
        heal: "Set a source, then paint. It copies the source's texture and keeps the light and colour of where you paint.",
        clone: "Set a source, then paint to copy it exactly. The source follows your brush.",
        dodge: "Paint to lighten.", burn: "Paint to darken.", sharpen: "Paint to sharpen details.", blur: "Paint to soften.",
      };
      out.push(note(`${tips[b.mode]}${b.mode === "clone" || b.mode === "heal" ? (coarse ? "" : " Alt-click also sets the source.") : ""}`));
      out.push(note(L && L.type === "image" ? `Retouching “${lname(L)}”${!selEmpty(S.doc.selection) ? ", only inside the selection" : ""}. Every stroke can be undone and the original stays untouched.` : "Select a photo layer to retouch it."));
      return out;
    }
    function brushPanel() {
      const b = set.brush;
      const save = () => saveSettings();
      return [
        seg([["brush", "Brush"], ["highlighter", "Highlighter"]], b.mode, (v) => { b.mode = v; save(); }, "Mode"),
        slider({ label: "Size", min: 1, max: 500, value: b.size, def: 24, unit: "px", onInput: (v) => { b.size = v; requestDraw(); }, onCommit: save }),
        slider({ label: "Hardness", min: 0, max: 100, value: Math.round(b.hard * 100), def: 85, unit: "%", onInput: (v) => { b.hard = v / 100; }, onCommit: save }),
        slider({ label: "Opacity", min: 5, max: 100, value: Math.round(b.opacity * 100), def: 100, unit: "%", onInput: (v) => { b.opacity = v / 100; }, onCommit: save }),
        colorField({ label: "Colour", value: b.color, onInput: (c) => { b.color = c; }, onCommit: save }),
        drawTargetNote(false),
        note(coarse ? "Use the Size slider to change the brush. Pan and zoom with two fingers." : "[ and ] change the size. Hold Space to pan while drawing."),
      ];
    }
    function eraserPanel() {
      const b = set.eraser;
      return [
        slider({ label: "Size", min: 1, max: 600, value: b.size, def: 48, unit: "px", onInput: (v) => { b.size = v; requestDraw(); }, onCommit: () => saveSettings() }),
        slider({ label: "Hardness", min: 0, max: 100, value: Math.round(b.hard * 100), def: 70, unit: "%", onInput: (v) => { b.hard = v / 100; }, onCommit: () => saveSettings() }),
        drawTargetNote(true),
      ];
    }
    function redactPanel() {
      const L = selLayer();
      const isL = Boolean(L && L.type === "redact");
      const T = isL ? L : set.redact;
      const B = binder(T, isL);
      return [
        isL ? layerHead(L) : note("Drag over anything you want to hide: faces, names, numbers."),
        seg([["pixelate", "Pixelate"], ["blur", "Blur"], ["box", "Black box"]], T.mode, (v) => { T.mode = v; if (isL) { requestDraw(true); commit("Redaction style"); } else { saveSettings(); renderPanel(); } }, "Style"),
        T.mode === "box"
          ? colorField({ label: "Colour", value: T.color || "#000000", onInput: B.live((c) => { T.color = c; }), onCommit: B.done("Redaction colour") })
          : slider({ label: "Strength", min: 4, max: 200, value: Math.round(T.strength), def: 18, unit: "px", onInput: B.live((v) => { T.strength = v; }), onCommit: B.done("Redaction strength") }),
        note("For text you must hide, use Pixelate with a high strength or Black box: light blur can sometimes be reversed."),
      ];
    }
    function pickerPanel() {
      const c = set.brush.color;
      return [
        note(S.pickFor ? "Click the image to pick a colour for the field you came from." : "Click the image to pick a colour. It becomes the brush colour and, if a text or shape layer is selected, its colour."),
        h("div", { class: "ed-image-pickedrow" }, h("span", { class: "ed-image-picked", style: { background: c } }), h("code", { text: c })),
        h("div", { class: "ed-image-recents" }, set.recent.map((r) => h("button", { type: "button", class: "ed-image-sw", style: { background: r }, title: r, "aria-label": `Use ${r}`, onClick: () => { set.brush.color = r; addRecent(r); renderPanel(); } }))),
      ];
    }
    function viewPanel() {
      return [
        h("div", { class: "ed-image-grid2" },
          tbtn("Fit on screen", () => fitView(), { title: `${MOD}0` }), tbtn("100 %", () => zoomTo(1), { title: `${MOD}1` }),
          tbtn("Zoom in", () => zoomBy(1.25), { icon: "zoom" }), tbtn("Zoom out", () => zoomBy(1 / 1.25), { icon: "zoomOut" })),
        note(coarse ? `Drag to pan and pinch to zoom.${S.tool === "zoom" ? " Tap to zoom in. Use Zoom out above to zoom back." : ""}` : `Scroll to pan, ${MOD}-scroll or pinch to zoom. Hold Space and drag, or drag with the middle mouse button, to pan with any tool.${S.tool === "zoom" ? " Click to zoom in, Alt-click to zoom out." : ""}`),
      ];
    }

    /* ---------------------------------------------------------- Adjust */
    function setAdj(L, key, v) {
      if (!L.adj) L.adj = {};
      if (v === 0) delete L.adj[key]; else L.adj[key] = v;
      requestDraw(true);
    }
    function autoAdjust(L) {
      const src = sources.get(L.src);
      if (!src) return;
      const t = newCanvas(160, Math.max(1, Math.round((160 * src.prev.height) / src.prev.width)));
      const tx = t.getContext("2d", { willReadFrequently: true });
      tx.drawImage(src.prev, 0, 0, t.width, t.height);
      const d = tx.getImageData(0, 0, t.width, t.height).data;
      const hist = new Uint32Array(256);
      let n = 0, sum = 0, satSum = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 8) continue;
        const l = Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
        hist[l]++; n++; sum += l;
        satSum += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
      }
      if (!n) return;
      const pct = (q) => { let acc = 0; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= q * n) return i / 255; } return 1; };
      const lo = pct(0.01), hi = pct(0.99), mean = sum / n / 255, sat = satSum / n / 255;
      const A = {};
      const ev = Math.log2(0.46 / Math.max(0.05, mean));
      A.exposure = Math.round(clamp(ev * 40, -50, 50));
      if (hi - lo < 0.85) A.contrast = Math.round(clamp((0.85 - (hi - lo)) * 70, 0, 35));
      if (hi < 0.96) A.whites = Math.round(clamp((0.97 - hi) * 160, 0, 40));
      if (lo > 0.03) A.blacks = -Math.round(clamp(lo * 160, 0, 40));
      if (mean > 0.55) A.highlights = -Math.round(clamp((mean - 0.55) * 120, 0, 40));
      if (mean < 0.4) A.shadows = Math.round(clamp((0.4 - mean) * 120, 0, 40));
      A.vibrance = Math.round(clamp((0.3 - sat) * 80, 0, 30));
      for (const k of Object.keys(A)) if (!A[k]) delete A[k];
      L.adj = { ...(L.adj || {}), ...A };
      for (const k of Object.keys(L.adj)) if (!L.adj[k]) delete L.adj[k];
      commit("Auto adjust");
    }
    let cbTone = "m";
    function adjustPanel() {
      const L = adjTarget();
      const newAdjB = tbtn("New adjustment layer", () => addAdjustLayer(true), { icon: "adjLayer", title: "Adjust every layer below it, without changing them (limited to the selection if there is one)" });
      if (!L) return [note("Adjustments work on photo layers and adjustment layers."), newAdjB, tbtn("Add a photo…", () => pick("layer"), { icon: "image" })];
      const isAdj = L.type === "adjust";
      const multi = S.doc.layers.filter((l) => l.type === "image" || l.type === "adjust").length > 1;
      const histo = h("canvas", { class: "ed-image-histo", width: 536, height: 128, role: "img", "aria-label": "Histogram" });
      const holdB = tbtn("Compare", () => {}, { icon: "compare", title: "Hold to see the original (or hold \\)" });
      holdB.addEventListener("pointerdown", (e) => { e.preventDefault(); setCompare(true, true); });
      for (const t of ["pointerup", "pointerleave", "pointercancel"]) holdB.addEventListener(t, () => { if (S.compareHold) setCompare(false); });
      holdB.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setCompare(!S.compare); } });
      const out = [
        h("div", { class: "ed-image-head" }, h("span", { class: "ed-image-headico" }, icon(isAdj ? "adjLayer" : "image", 16)), h("b", { text: lname(L) }), isAdj ? h("small", { text: "Changes every layer below" }) : multi ? h("small", { text: "Select another layer to adjust it" }) : null),
        histo,
        h("div", { class: "ed-image-grid3" },
          isAdj ? null : tbtn("Auto", () => autoAdjust(L), { icon: "wand", title: "Balance exposure, contrast and colour automatically" }),
          holdB,
          tbtn("Reset", () => { L.adj = {}; L.curves = null; L.levels = null; L.cb = null; L.post = null; commit("Reset adjustments"); }, { title: "Reset all adjustments" })),
        isAdj ? null : newAdjB,
      ];
      for (const [gname, items] of ADJ_GROUPS) {
        out.push(section(gname, items.map(([key, label, min, max]) => slider({
          label, min, max, value: (L.adj && L.adj[key]) || 0, def: 0,
          onInput: (v) => setAdj(L, key, v), onCommit: () => commit(label, { panel: false }),
        })), { open: gname !== "Effects" || ["vignette", "grain", "fade", "pixelate"].some((k) => L.adj && L.adj[k]) }));
      }
      out.push(section("Levels", levelsEditor(L), { open: !isIdentityLevels(L.levels) }));
      out.push(section("Curves", [curvesEditor(L)], { open: Boolean(L.curves) }));
      // Colour balance: shift shadows, midtones or highlights toward a colour.
      const cbOf = () => L.cb || { s: [0, 0, 0], m: [0, 0, 0], h: [0, 0, 0] };
      const cbRows = [["Cyan – Red", 0], ["Magenta – Green", 1], ["Yellow – Blue", 2]].map(([label, k]) => slider({
        label, min: -100, max: 100, value: cbOf()[cbTone][k], def: 0,
        onInput: (v) => { const c = structuredClone(cbOf()); c[cbTone][k] = v; L.cb = hasCb(c) ? c : null; requestDraw(true); },
        onCommit: () => commit("Colour balance", { panel: false }),
      }));
      out.push(section("Colour balance", [
        seg([["s", "Shadows"], ["m", "Midtones"], ["h", "Highlights"]], cbTone, (v) => { cbTone = v; cbRows.forEach((r, k) => r.setValue(cbOf()[v][k])); }, "Tones"),
        ...cbRows,
      ], { open: hasCb(L.cb) }));
      const postOf = () => L.post || { invert: false, posterize: 0, threshold: 0 };
      const setPost = (k, v) => { const q = { ...postOf(), [k]: v }; L.post = hasPost(q) ? q : null; requestDraw(true); };
      out.push(section("Invert, posterize, threshold", [
        check("Invert colours", postOf().invert, (v) => { setPost("invert", v); commit(v ? "Invert" : "Remove invert", { panel: false }); }),
        slider({ label: "Posterize (levels)", min: 0, max: 32, value: postOf().posterize || 0, def: 0, onInput: (v) => setPost("posterize", v === 1 ? 2 : v), onCommit: () => commit("Posterize", { panel: false }) }),
        slider({ label: "Threshold", min: 0, max: 255, value: postOf().threshold || 0, def: 0, onInput: (v) => setPost("threshold", v), onCommit: () => commit("Threshold", { panel: false }) }),
      ], { open: hasPost(L.post) }));
      out.push(note(`${coarse ? "Double-tap a slider's name to reset it." : "Double-click a slider to reset it."} ${isAdj ? "An adjustment layer changes the layers below it; paint its mask to limit where." : "Adjustments never change the original pixels."}`));
      return out.filter(Boolean);
    }
    /** Levels: input black/white points, midtone gamma, output range. Runs before the curve. */
    function levelsEditor(L) {
      const lv = () => L.levels || DEFAULT_LEVELS();
      const rows = {};
      const set = (key, v) => {
        const n = { ...lv(), [key]: v };
        // The black point stays below the white point, in and out (one level apart at least).
        if (key === "inBlack") n.inBlack = Math.min(v, n.inWhite - 1);
        if (key === "inWhite") n.inWhite = Math.max(v, n.inBlack + 1);
        L.levels = isIdentityLevels(n) ? null : n;
        if (rows[key] && n[key] !== v) rows[key].setValue(n[key]);
        requestDraw(true);
      };
      const row = (key, label, min, max, o = {}) => {
        rows[key] = slider({
          label, min, max, step: o.step || 1, def: o.def, value: lv()[key],
          onInput: (v) => set(key, v), onCommit: () => commit(`Levels: ${label}`, { panel: false }),
        });
        return rows[key];
      };
      return [
        row("inBlack", "Input black", 0, 254, { def: 0 }),
        row("gamma", "Midtones", 0.1, 5, { step: 0.01, def: 1 }),
        row("inWhite", "Input white", 1, 255, { def: 255 }),
        row("outBlack", "Output black", 0, 254, { def: 0 }),
        row("outWhite", "Output white", 1, 255, { def: 255 }),
      ];
    }
    function curvesEditor(L) {
      let ch = "rgb";
      const cv = h("canvas", { class: "ed-image-curves", width: 512, height: 512, role: "img", "aria-label": coarse ? "Tone curve. Drag to add or move points, double-tap a point to remove it." : "Tone curve. Drag to add or move points, double-click a point to remove it." });
      const cx = cv.getContext("2d");
      const pts = () => (L.curves && L.curves[ch]) || [[0, 0], [1, 1]];
      const COL = { rgb: "#e8e8e8", r: "#ff5b5b", g: "#4fd17a", b: "#5b8cff" };
      const draw = () => {
        const W = cv.width, H = cv.height;
        cx.clearRect(0, 0, W, H);
        cx.strokeStyle = "rgba(128,128,128,0.35)"; cx.lineWidth = 1;
        cx.beginPath();
        for (let i = 1; i < 4; i++) { cx.moveTo((W * i) / 4, 0); cx.lineTo((W * i) / 4, H); cx.moveTo(0, (H * i) / 4); cx.lineTo(W, (H * i) / 4); }
        cx.stroke();
        cx.strokeStyle = "rgba(128,128,128,0.5)"; cx.setLineDash([6, 6]);
        cx.beginPath(); cx.moveTo(0, H); cx.lineTo(W, 0); cx.stroke(); cx.setLineDash([]);
        const f = curveFn(pts());
        cx.strokeStyle = ch === "rgb" ? accent : COL[ch]; cx.lineWidth = 4;
        cx.beginPath();
        for (let i = 0; i <= 128; i++) { const x = i / 128, y = clamp(f(x), 0, 1); i ? cx.lineTo(x * W, (1 - y) * H) : cx.moveTo(x * W, (1 - y) * H); }
        cx.stroke();
        for (const [x, y] of pts()) { cx.beginPath(); cx.arc(x * W, (1 - y) * H, 10, 0, Math.PI * 2); cx.fillStyle = "#ffffff"; cx.fill(); cx.lineWidth = 3; cx.stroke(); }
      };
      const posOf = (e) => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)]; };
      let drag = -1, moved = false;
      cv.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const [x, y] = posOf(e);
        if (!L.curves) L.curves = DEFAULT_CURVES();
        const P = L.curves[ch];
        const r = cv.getBoundingClientRect();
        const tol = (coarse ? 18 : 10) / r.width;
        drag = P.findIndex(([px, py]) => Math.hypot(px - x, py - y) < tol * 1.4);
        if (drag < 0) { P.push([x, clamp(curveFn(P)(x), 0, 1)]); P.sort((a, b) => a[0] - b[0]); drag = P.findIndex((q) => q[0] === x); }
        moved = false;
        cv.setPointerCapture(e.pointerId);
        draw();
      });
      cv.addEventListener("pointermove", (e) => {
        if (drag < 0 || !L.curves) return;
        const P = L.curves[ch];
        let [x, y] = posOf(e);
        const lo = drag > 0 ? P[drag - 1][0] + 0.01 : 0, hi = drag < P.length - 1 ? P[drag + 1][0] - 0.01 : 1;
        x = clamp(x, lo, hi);
        P[drag] = [x, y];
        moved = true;
        draw();
        requestDraw(true);
      });
      const end = () => { if (drag < 0) return; drag = -1; commit("Curves", { panel: false }); void moved; };
      cv.addEventListener("pointerup", end);
      cv.addEventListener("pointercancel", end);
      onDouble(cv, (e) => {
        if (!L.curves) return;
        const P = L.curves[ch];
        const [x, y] = posOf(e);
        const i = P.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.05);
        if (i > 0 && i < P.length - 1) { P.splice(i, 1); draw(); requestDraw(true); commit("Curves", { panel: false }); }
      });
      draw();
      return h("div", { class: "ed-image-curvewrap" },
        seg([["rgb", "RGB"], ["r", "Red"], ["g", "Green"], ["b", "Blue"]], ch, (v) => { ch = v; draw(); }, "Channel", { bare: true }),
        cv,
        tbtn("Reset curve", () => { if (L.curves) { L.curves[ch] = [[0, 0], [1, 1]]; if (["rgb", "r", "g", "b"].every((k) => isIdentityCurve(L.curves[k]))) L.curves = null; draw(); commit("Reset curve", { panel: false }); } }));
    }
    function drawHistogram() {
      const c = panel.querySelector(".ed-image-histo");
      if (!c || !docCanvas.width) return;
      const tw = Math.min(256, docCanvas.width), th = Math.max(1, Math.round((tw * docCanvas.height) / docCanvas.width));
      const t = newCanvas(tw, th);
      const tx = t.getContext("2d", { willReadFrequently: true });
      tx.drawImage(docCanvas, 0, 0, tw, th);
      const d = tx.getImageData(0, 0, tw, th).data;
      const H = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) continue; H[0][d[i]]++; H[1][d[i + 1]]++; H[2][d[i + 2]]++; }
      let max = 1;
      for (const a of H) { const s = [...a].sort((p, q) => p - q); max = Math.max(max, s[251]); }
      const x = c.getContext("2d");
      x.clearRect(0, 0, c.width, c.height);
      x.globalCompositeOperation = "lighter";
      const cols = ["rgba(255,84,84,0.65)", "rgba(70,210,110,0.6)", "rgba(80,130,255,0.7)"];
      H.forEach((a, k) => {
        x.fillStyle = cols[k];
        x.beginPath();
        x.moveTo(0, c.height);
        for (let i = 0; i < 256; i++) x.lineTo((i / 255) * c.width, c.height - Math.min(1, a[i] / max) * (c.height - 4));
        x.lineTo(c.width, c.height);
        x.closePath();
        x.fill();
      });
      x.globalCompositeOperation = "source-over";
    }

    /* ---------------------------------------------------------- Filters */
    const tcache = new Map();
    const thumbSrc = new Map();
    function thumbOf(src) {
      let t = thumbSrc.get(src.id);
      if (t) return t;
      const f = fitSize(src.prev.width, src.prev.height, 176, 176 * 176);
      t = newCanvas(f.w, f.h);
      const x = t.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(src.prev, 0, 0, f.w, f.h);
      thumbSrc.set(src.id, t);
      return t;
    }
    function filtersPanel() {
      const L = adjTarget();
      if (!L) return [note("Filters work on photo layers and adjustment layers."), tbtn("New adjustment layer", () => addAdjustLayer(true), { icon: "adjLayer" }), tbtn("Add a photo…", () => pick("layer"), { icon: "image" })];
      const cur = L.filter && L.filter.id;
      const out = [];
      if (cur) {
        out.push(slider({ label: `Intensity · ${FILTER_BY_ID[cur] ? FILTER_BY_ID[cur].name : ""}`, min: 0, max: 100, value: L.filter.amount == null ? 100 : L.filter.amount, def: 100, unit: "%",
          onInput: (v) => { L.filter.amount = v; requestDraw(true); }, onCommit: () => commit("Filter intensity", { panel: false }) }));
      }
      const grid = h("div", { class: "ed-image-fgrid", role: "radiogroup", "aria-label": "Filters" });
      for (const f of [{ id: "", name: "Original" }, ...FILTERS]) {
        const b = h("button", { type: "button", role: "radio", class: "ed-image-fthumb", "aria-checked": String((cur || "") === f.id) },
          h("canvas", { class: "ed-image-fcanvas", width: 1, height: 1, dataset: { f: f.id } }), h("span", { text: f.name }));
        b.addEventListener("click", () => {
          L.filter = f.id ? { id: f.id, amount: L.filter && L.filter.amount != null ? L.filter.amount : 100 } : null;
          commit(f.id ? `Filter: ${f.name}` : "Remove filter");
        });
        grid.append(b);
      }
      out.push(grid, note("Filters stack on top of your adjustments. Thumbnails show your photo with each filter at full strength."));
      return out;
    }
    let thumbJob = 0;
    function drawFilterThumbs() {
      const L = adjTarget();
      const src = L && (L.type === "adjust" ? { id: `doc${S.hi}`, prev: docCanvas } : sources.get(L.src));
      if (!src) return;
      const th = thumbOf(src);
      const base = JSON.stringify([L.adj, L.curves, L.levels, L.cb, L.post]);
      const els = [...panel.querySelectorAll(".ed-image-fcanvas")];
      const job = ++thumbJob;
      if (tcache.size > 240) tcache.clear();
      let i = 0;
      const step = async () => {
        if (job !== thumbJob || !alive) return;
        const t0 = performance.now();
        while (i < els.length && performance.now() - t0 < 12) {
          const el = els[i++];
          const fid2 = el.dataset.f;
          const key = src.id + fid2 + base;
          let c = tcache.get(key);
          if (!c) {
            const U = uniformsOf(effAdj({ ...L, filter: fid2 ? { id: fid2, amount: 100 } : null }));
            const lut = buildLut(L);
            if (isNeutral(U) && !lut) c = th;
            else {
              const g = getGfx();
              try { c = g ? g.process(`${src.id}:t`, th, th.width, th.height, U, lut, null) : null; } catch { c = null; }
              if (!c) { try { c = await cpuProcess(th, th.width, th.height, U, lut); } catch { c = th; } }
              if (job !== thumbJob) return;
            }
            tcache.set(key, c);
          }
          el.width = c.width; el.height = c.height;
          el.getContext("2d").drawImage(c, 0, 0);
        }
        if (i < els.length) setTimeout(step, 0);
      };
      step();
    }

    /* ---------------------------------------------------------- Layers */
    function layersPanel() {
      const D = S.doc;
      const multi = isMulti();
      const L = multi ? null : selLayer();
      const out = [];
      if (L) out.push(...layerBlendControls(L));
      else if (multi) out.push(multiOpacity());
      const list = h("ul", { class: "ed-image-layers", role: "listbox", "aria-label": "Layers", "aria-multiselectable": "true" });
      const rows = [...D.layers].reverse();
      let lastGroup = null;
      for (const Ly of rows) {
        const g = groupById(Ly.group);
        if (g && g.id !== lastGroup) list.append(groupRow(g, list));
        lastGroup = g ? g.id : null;
        if (g && S.closed.has(g.id)) continue;
        list.append(layerRow(Ly, list, Boolean(g)));
      }
      if (!rows.length) list.append(h("li", { class: "ed-image-note", text: "No layers yet. Add a photo, text or a shape." }));
      const ids = selIds();
      const i = L ? idxOf(L.id) : -1;
      const sg = selGroup(), anyGrouped = selLayers().some((l) => l.group);
      out.push(list,
        h("div", { class: "ed-image-btnrow ed-image-layerbar" },
          ibtn("plus", "Add a layer", (e) => openMenu(e.currentTarget, [
            { label: "Photo…", icon: "image", onClick: () => pick("layer") },
            { label: "Text", icon: "textLayer", onClick: () => { setTool("text"); createText(D.w / 2, D.h / 2); } },
            { label: "Shape", icon: "shape", onClick: () => addShapeCentred() },
            { label: "Drawing layer", icon: "drawLayer", onClick: () => addDrawLayer() },
            { label: "Adjustment layer", icon: "adjLayer", onClick: () => addAdjustLayer(true) },
          ]), { attrs: { "aria-haspopup": "menu" } }),
          sg || (anyGrouped && !multi)
            ? ibtn("ungroup", "Ungroup", () => ungroupSelected(), { title: `Ungroup (⇧${MOD}G)` })
            : ibtn("folder", "Group the selected layers", () => groupSelected(), { title: `Group (${MOD}G)`, attrs: ids.length ? {} : { disabled: true } }),
          ibtn("duplicate", ids.length > 1 ? "Duplicate layers" : "Duplicate layer", () => duplicateLayer(), { title: `Duplicate (${MOD}J)`, attrs: ids.length ? {} : { disabled: true } }),
          ibtn("arrowUp", "Move up", () => moveLayer(1), { title: `Bring forward (${MOD}])`, attrs: ids.length && D.layers.length > 1 && (multi || i < D.layers.length - 1) ? {} : { disabled: true } }),
          ibtn("arrowDown", "Move down", () => moveLayer(-1), { title: `Send backward (${MOD}[)`, attrs: ids.length && D.layers.length > 1 && (multi || i > 0) ? {} : { disabled: true } }),
          ibtn("mergeDown", multi ? "Merge the selected layers" : "Merge down", () => (multi ? mergeSelected() : mergeDown()), { attrs: (multi && ids.length > 1) || (L && i > 0) ? {} : { disabled: true } }),
          ibtn("trash", ids.length > 1 ? "Delete layers" : "Delete layer", () => deleteLayer(), { title: "Delete (Delete)", attrs: ids.length ? {} : { disabled: true } })),
        tbtn("Flatten image", () => flattenDoc(), { icon: "flatten", attrs: D.layers.length > 1 ? {} : { disabled: true } }),
        note(coarse ? "Tap to pick a layer. Turn on Select several to pick more than one." : `Shift-click picks a run of layers, ${MOD}-click adds one. ${MOD}G groups them.`),
        coarse ? check("Select several", S.pick, (v) => { S.pick = v; }) : null,
        L && L.type !== "redact" ? maskSection(L) : null,
        historySection());
      return out.filter(Boolean);
    }
    /** One slider for the opacity of several layers (each keeps its own value until it is moved). */
    function multiOpacity() {
      const Ls = selLayers().filter((l) => !l.locked);
      const v0 = Math.round(((Ls[0] && Ls[0].opacity != null ? Ls[0].opacity : 1)) * 100);
      return slider({ label: "Opacity", min: 0, max: 100, value: v0, def: 100, unit: "%", onInput: (v) => { for (const L of Ls) L.opacity = v / 100; requestDraw(true); }, onCommit: () => commit("Layer opacity", { panel: false }) });
    }
    /** Click on a row: the layer alone; Shift: everything between it and the primary layer; ⌘/Ctrl (or Select several on touch): add or remove it. */
    function rowPick(ids, e, primary) {
      const toggle = e.metaKey || e.ctrlKey || (coarse && S.pick);
      if (e.shiftKey && S.sel) {
        const order = [...S.doc.layers].reverse().map((l) => l.id);
        const a = order.indexOf(S.sel), b = Math.max(...ids.map((id) => order.indexOf(id)));
        const c = Math.min(...ids.map((id) => order.indexOf(id)));
        const lo = Math.min(a, c), hi = Math.max(a, b);
        setSels([...selIds(), ...order.slice(lo, hi + 1)], S.sel);
        return;
      }
      if (toggle) {
        const allIn = ids.every(isSelected);
        const cur = selIds();
        setSels(allIn ? cur.filter((id) => !ids.includes(id)) : [...cur, ...ids], allIn ? undefined : primary);
        return;
      }
      setSels(ids, primary);
    }
    function groupRow(g, list) {
      const m = membersOf(g.id);
      const allSel = m.length > 0 && m.every((l) => isSelected(l.id));
      const open = !S.closed.has(g.id);
      const nameS = h("span", { class: "ed-image-lname", text: g.name, title: coarse ? "Double-tap to rename" : "Double-click to rename" });
      const allHidden = m.every((l) => !l.visible), allLocked = m.every((l) => l.locked);
      const grip = h("span", { class: "ed-image-lgrip", title: "Drag to move the group" }, icon("grip", 16));
      const caret = ibtn(open ? "chevronDown" : "chevronRight", open ? `Collapse ${g.name}` : `Expand ${g.name}`, () => { if (open) S.closed.add(g.id); else S.closed.delete(g.id); renderPanel(); focusRow(g.id); }, { cls: "ed-image-ib--sm ed-image-caret", attrs: { "aria-expanded": String(open) } });
      const row = h("li", {
        class: `ed-image-lrow ed-image-grow${allSel ? " is-sel" : ""}${allHidden ? " is-hidden" : ""}`, role: "option", "aria-selected": String(allSel), "aria-expanded": String(open),
        "aria-label": `Group ${g.name}, ${m.length} layers`, tabindex: allSel && m.some((l) => l.id === S.sel) ? "0" : "-1", dataset: { gid: g.id, id: g.id },
      },
        grip, caret,
        h("span", { class: "ed-image-gicon" }, icon("folder", 18)),
        nameS,
        h("small", { class: "ed-image-gcount", text: String(m.length) }),
        ibtn("more", `More for ${g.name}`, (e) => openMenu(e.currentTarget, [
          { label: "Export group as PNG", icon: "download", onClick: () => exportLayersPng(m.map((l) => l.id), g.name) },
          { label: "Rename", icon: "text", onClick: () => rename(nameS, null, g) },
          { label: "Ungroup", icon: "ungroup", onClick: () => { setSels(m.map((l) => l.id), null, true); ungroupSelected(); } },
          { label: "Delete group and layers", icon: "trash", onClick: () => deleteLayers(m.map((l) => l.id)) },
        ]), { cls: "ed-image-ib--sm", attrs: { "aria-haspopup": "menu" } }),
        ibtn(allHidden ? "eyeOff" : "eye", allHidden ? `Show ${g.name}` : `Hide ${g.name}`, () => { for (const l of m) l.visible = allHidden; commit(allHidden ? "Show group" : "Hide group"); }, { cls: "ed-image-ib--sm", attrs: { "aria-pressed": String(allHidden) } }),
        ibtn(allLocked ? "lock" : "unlock", allLocked ? `Unlock ${g.name}` : `Lock ${g.name}`, () => { for (const l of m) l.locked = !allLocked; commit(allLocked ? "Unlock group" : "Lock group"); }, { cls: `ed-image-ib--sm${allLocked ? " is-on" : ""}`, attrs: { "aria-pressed": String(allLocked) } }));
      row.addEventListener("click", (e) => { if (e.target.closest("button,input")) return; rowPick(m.map((l) => l.id), e, (m[m.length - 1] || {}).id); focusRow(g.id); });
      onDouble(nameS, () => rename(nameS, null, g));
      row.addEventListener("keydown", (e) => {
        if (e.target !== row) return;
        if (e.key === "ArrowLeft" && open) { e.preventDefault(); caret.click(); return; }
        if (e.key === "ArrowRight" && !open) { e.preventDefault(); caret.click(); return; }
        if (rowKeys(e, row, list, () => rename(nameS, null, g), () => deleteLayers(m.map((l) => l.id)), m.map((l) => l.id))) return;
      });
      dragRows(grip, row, list, m.map((l) => l.id));
      return row;
    }
    /** Keys shared by layer and group rows. Returns true when it handled the key. */
    function rowKeys(e, row, list, doRename, doDelete, ids) {
      const items = [...list.querySelectorAll(".ed-image-lrow")];
      const k = items.indexOf(row);
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        if (e.altKey) { setSels(ids, ids[ids.length - 1], true); moveLayer(e.key === "ArrowUp" ? 1 : -1); focusRow(row.dataset.id); return true; }
        const n = items[clamp(k + (e.key === "ArrowUp" ? -1 : 1), 0, items.length - 1)];
        if (n) {
          const nid2 = n.dataset.gid ? membersOf(n.dataset.gid).map((l) => l.id) : [n.dataset.id];
          if (e.shiftKey) setSels([...selIds(), ...nid2], S.sel); else setSels(nid2, nid2[nid2.length - 1]);
          focusRow(n.dataset.id);
        }
        return true;
      }
      if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); doRename(); return true; }
      if (e.key === " ") { e.preventDefault(); rowPick(ids, e, ids[ids.length - 1]); focusRow(row.dataset.id); return true; }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); doDelete(); return true; }
      return false;
    }
    /** Drag a row (a layer, or a whole group by its header) by its grip to a new place in the stack. Dropped on a
     *  member of a group, a layer joins that group; dropped on a group's header or an ungrouped layer, it leaves its group. */
    function dragRows(grip, row, list, ids) {
      grip.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        const items = [...list.querySelectorAll(".ed-image-lrow")];
        const rects = items.map((r) => r.getBoundingClientRect());
        const i0 = items.indexOf(row), y0 = e.clientY;
        let target = i0;
        row.classList.add("is-drag");
        const mv = (ev) => {
          const dy = ev.clientY - y0;
          row.style.transform = `translateY(${dy}px)`;
          const cy = rects[i0].top + rects[i0].height / 2 + dy;
          target = rects.findIndex((r) => cy < r.bottom);
          if (target < 0) target = items.length - 1;
          items.forEach((r, j) => { r.classList.toggle("is-above", j === target && j < i0); r.classList.toggle("is-below", j === target && j > i0); });
        };
        const done = () => {
          grip.removeEventListener("pointermove", mv);
          grip.removeEventListener("pointerup", done);
          grip.removeEventListener("pointercancel", done);
          row.style.transform = "";
          row.classList.remove("is-drag");
          items.forEach((r) => r.classList.remove("is-above", "is-below"));
          if (target !== i0) dropRows(ids, items[target], target < i0, Boolean(row.dataset.gid));
        };
        grip.addEventListener("pointermove", mv);
        grip.addEventListener("pointerup", done);
        grip.addEventListener("pointercancel", done);
      });
    }
    function dropRows(ids, onto, upward, isGroup) {
      const D = S.doc;
      if (!onto || ids.includes(onto.dataset.id)) return;
      const ontoGroup = onto.dataset.gid || null;
      const ontoL = ontoGroup ? null : layerById(onto.dataset.id);
      const sel = new Set(ids);
      if (!isGroup && ids.length === 1 && ontoL) {
        // One layer takes the place of the one it was dropped on, and joins (or leaves) that one's group.
        const m = layerById(ids[0]);
        const src = idxOf(m.id), dst = idxOf(ontoL.id);
        D.layers.splice(src, 1);
        D.layers.splice(dst, 0, m);
        if (ontoL.group) m.group = ontoL.group; else delete m.group;
        setSels([m.id], m.id, true);
        commit("Reorder layers");
        return;
      }
      // A group (or a layer dropped on a group's header): move the block above or below the unit it was dropped on.
      if (!isGroup) for (const id of ids) { const L = layerById(id); if (L) delete L.group; }
      const { units, selUnit } = arrangeUnits(D, sel);
      units.splice(units.indexOf(selUnit), 1);
      const anchorId = ontoGroup ? (membersOf(ontoGroup)[0] || {}).id : ontoL.id;
      let ui = units.findIndex((u) => u.layers.some((l) => l.id === anchorId));
      if (ui < 0) return;
      // Moving up the panel puts the block above the unit; moving down puts it below.
      if (upward) ui++;
      units.splice(ui, 0, selUnit);
      D.layers = units.flatMap((u) => u.layers);
      setSels(ids, ids[ids.length - 1], true);
      commit(isGroup ? "Move group" : "Reorder layers");
    }
    function maskSection(L) {
      const dis = L.locked ? { disabled: true } : {};
      if (!L.lmask) {
        return section("Layer mask", [
          h("div", { class: "ed-image-grid2" },
            tbtn("Add mask", () => newMask(L, false), { icon: "mask", attrs: dis }),
            tbtn("From selection", () => newMask(L, true), { icon: "select", attrs: !L.locked && !selEmpty(S.doc.selection) ? {} : { disabled: true } })),
          note("A mask hides parts of a layer without erasing them. Paint it with the brush, eraser or gradient."),
        ]);
      }
      const lm = L.lmask, editing = S.maskEdit === L.id;
      return section("Layer mask", [
        h("div", { class: "ed-image-grid2" },
          tbtn(editing ? "Done editing" : "Edit mask", () => setMaskEdit(editing ? null : L.id), { icon: editing ? "check" : "brush", attrs: { ...dis, "aria-pressed": String(editing) } }),
          tbtn("Invert mask", () => { lm.inv = !lm.inv; commit("Invert mask"); }, { icon: "invert", attrs: dis }),
          tbtn(lm.on === false ? "Turn on" : "Turn off", () => { lm.on = lm.on === false; commit(lm.on ? "Turn mask on" : "Turn mask off"); }, { attrs: dis }),
          tbtn("Delete mask", () => { delete L.lmask; if (editing) setMaskEdit(null, true); commit("Delete mask"); }, { icon: "trash", attrs: dis })),
      ]);
    }
    function layerRow(L, list, child) {
      const sel = isSelected(L.id);
      const nameS = h("span", { class: "ed-image-lname", text: lname(L), title: coarse ? "Double-tap to rename" : "Double-click to rename" });
      const grip = h("span", { class: "ed-image-lgrip", title: "Drag to reorder" }, icon("grip", 16));
      const row = h("li", {
        class: `ed-image-lrow${child ? " is-child" : ""}${sel ? " is-sel" : ""}${L.visible ? "" : " is-hidden"}`, role: "option", "aria-selected": String(sel), tabindex: L.id === S.sel || (!S.sel && L === S.doc.layers[S.doc.layers.length - 1]) ? "0" : "-1", dataset: { id: L.id },
      },
        grip,
        h("span", { class: "ed-image-lthumbs" },
          h("canvas", { class: "ed-image-lthumb", width: 80, height: 80, dataset: { id: L.id }, "aria-hidden": "true" }),
          L.lmask ? h("button", {
            type: "button", class: `ed-image-mthumb${S.maskEdit === L.id ? " is-on" : ""}${L.lmask.on === false ? " is-off" : ""}`, "aria-label": `${S.maskEdit === L.id ? "Stop editing" : "Edit"} the mask of ${lname(L)}`, "aria-pressed": String(S.maskEdit === L.id),
            title: "Layer mask: click to paint it", onClick: () => { select(L.id); setMaskEdit(S.maskEdit === L.id ? null : L.id); },
          }, h("canvas", { class: "ed-image-mcanvas", width: 80, height: 80, dataset: { id: L.id } })) : null),
        nameS,
        ibtn(L.visible ? "eye" : "eyeOff", L.visible ? `Hide ${lname(L)}` : `Show ${lname(L)}`, () => { L.visible = !L.visible; commit(L.visible ? "Show layer" : "Hide layer"); }, { cls: "ed-image-ib--sm", attrs: { "aria-pressed": String(!L.visible) } }),
        ibtn(L.locked ? "lock" : "unlock", L.locked ? `Unlock ${lname(L)}` : `Lock ${lname(L)}`, () => { L.locked = !L.locked; commit(L.locked ? "Lock layer" : "Unlock layer"); }, { cls: `ed-image-ib--sm${L.locked ? " is-on" : ""}`, attrs: { "aria-pressed": String(L.locked) } }));
      row.addEventListener("click", (e) => { if (e.target.closest("button,input")) return; rowPick([L.id], e, L.id); focusRow(L.id); });
      onDouble(nameS, () => rename(nameS, L));
      row.addEventListener("keydown", (e) => {
        if (e.target !== row) return;
        rowKeys(e, row, list, () => rename(nameS, L), () => deleteLayer(isMulti() && isSelected(L.id) ? undefined : L.id), [L.id]);
      });
      dragRows(grip, row, list, [L.id]);
      return row;
    }
    function focusRow(id) { const r = panel.querySelector(`.ed-image-lrow[data-id="${id}"]`); if (r) r.focus(); }
    function rename(span, L, G) {
      const cur = G ? G.name : lname(L);
      const inp = h("input", { type: "text", class: "ed-image-in ed-image-rename", value: cur, "aria-label": G ? "Group name" : "Layer name", maxlength: "60" });
      span.replaceWith(inp);
      inp.focus();
      inp.select();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        const v = inp.value.trim();
        if (ok && v && v !== cur) { if (G) G.name = v; else L.name = v; commit(G ? "Rename group" : "Rename layer"); } else renderPanel();
      };
      inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); });
      inp.addEventListener("blur", () => finish(true));
    }
    function drawLayerThumbs() {
      for (const c of panel.querySelectorAll(".ed-image-mcanvas")) {
        const L = layerById(c.dataset.id);
        if (!L || !L.lmask) continue;
        const s = Math.min(72 / L.w, 72 / L.h), bw = Math.max(1, Math.round(L.w * s)), bh = Math.max(1, Math.round(L.h * s));
        const M = renderLayerMask(L.lmask, bw, bh, getMask);
        const x = c.getContext("2d");
        x.clearRect(0, 0, 80, 80);
        x.fillStyle = "#000000"; x.fillRect((80 - bw) / 2, (80 - bh) / 2, bw, bh);
        x.drawImage(M, (80 - bw) / 2, (80 - bh) / 2);
      }
      for (const c of panel.querySelectorAll(".ed-image-lthumb")) {
        const L = layerById(c.dataset.id);
        if (!L) continue;
        const x = c.getContext("2d");
        x.clearRect(0, 0, c.width, c.height);
        if (L.type === "redact") {
          x.fillStyle = L.mode === "box" ? L.color || "#000" : "#8a8f98";
          x.fillRect(10, 26, 60, 28);
          continue;
        }
        if (L.type === "adjust") {
          // Half dark, half light: the usual sign for an adjustment.
          x.beginPath(); x.arc(40, 40, 26, 0, Math.PI * 2); x.fillStyle = "#ecedf0"; x.fill();
          x.beginPath(); x.arc(40, 40, 26, -Math.PI / 2, Math.PI / 2); x.closePath(); x.fillStyle = "#3b3f47"; x.fill();
          x.beginPath(); x.arc(40, 40, 26, 0, Math.PI * 2); x.strokeStyle = "#8a8f98"; x.lineWidth = 2; x.stroke();
          continue;
        }
        if (L.type === "text") {
          // White text on the transparent checker is invisible: put it on a contrasting tile.
          const m = /^#?([0-9a-f]{6})$/i.exec(L.color || "");
          const v = m ? parseInt(m[1], 16) : 0;
          const lum = m ? (0.299 * (v >> 16) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 : 0;
          x.fillStyle = lum > 0.6 ? "#3b3f47" : "#ecedf0";
          roundRectPath(x, 2, 2, c.width - 4, c.height - 4, 10);
          x.fill();
        }
        const r = previewContent(L);
        if (!r || !r.img) continue;
        const iw = r.img.width, ih = r.img.height;
        const s = Math.min((c.width - 8) / iw, (c.height - 8) / ih);
        const w = Math.max(1, iw * s), hh = Math.max(1, ih * s);
        x.imageSmoothingQuality = "high";
        x.drawImage(r.img, (c.width - w) / 2, (c.height - hh) / 2, w, hh);
      }
    }
    function historySection() {
      const ol = h("ol", { class: "ed-image-hist", "aria-label": "History" });
      S.hist.forEach((e, i) => {
        ol.append(h("li", {}, h("button", {
          type: "button", class: `ed-image-histb${i === S.hi ? " is-cur" : ""}${i > S.hi ? " is-future" : ""}`, "aria-current": i === S.hi ? "step" : null,
          dataset: { i }, onClick: () => goHist(i),
        }, h("span", { class: "ed-image-histthumb", "aria-hidden": "true" }, e.thumb || null), h("span", { class: "ed-image-histlabel", text: e.label }))));
      });
      setTimeout(() => { const cur = ol.querySelector(".is-cur"); if (cur && ol.scrollHeight > ol.clientHeight) ol.scrollTop = cur.offsetTop - ol.clientHeight / 2; }, 0);
      return section(`History (${S.hist.length})`, [ol, note(`${MOD}Z undoes, ⇧${MOD}Z redoes. Click a step to go back to it.`)]);
    }
    function deleteLayer(id) {
      if (id == null && isMulti()) { deleteLayers(selIds()); return; }
      if (id == null) id = S.sel;
      const i = idxOf(id);
      if (i < 0) return;
      const L = S.doc.layers[i];
      if (S.editing === L.id) { S.editing = null; textEd.hidden = true; }
      S.doc.layers.splice(i, 1);
      S.sel = (S.doc.layers[i - 1] || S.doc.layers[i] || {}).id || null;
      commit(`Delete ${lname(L)}`);
    }
    function deleteLayers(ids) {
      const D = S.doc, set0 = new Set(ids);
      if (!set0.size) return;
      if (S.editing && set0.has(S.editing)) { S.editing = null; textEd.hidden = true; }
      const low = D.layers.findIndex((l) => set0.has(l.id));
      D.layers = D.layers.filter((l) => !set0.has(l.id));
      S.sel = (D.layers[low - 1] || D.layers[low] || {}).id || null;
      commit(set0.size > 1 ? `Delete ${set0.size} layers` : "Delete layer");
    }
    /** Copies of every selected layer, just above the topmost of them, offset a little; a whole group copies as a new group. */
    function duplicateLayers() {
      const D = S.doc, ids = selIds();
      if (!ids.length) return;
      const off = Math.round(16 * docK());
      const newGroup = new Map();
      const copies = ids.map((id) => {
        const L = layerById(id), c = structuredClone(L);
        c.id = uid();
        c.name = `${L.name} copy`;
        c.x += off; c.y += off;
        if (L.group) {
          const g = groupById(L.group);
          if (g && membersOf(g.id).every((m) => isSelected(m.id))) {
            if (!newGroup.has(g.id)) { const ng = { id: uid(), name: `${g.name} copy`, open: g.open !== false }; newGroup.set(g.id, ng); D.groups.push(ng); }
            c.group = newGroup.get(g.id).id;
          } else delete c.group;
        }
        return c;
      });
      const top = Math.max(...ids.map(idxOf));
      // Above a whole group, not inside it.
      let at = top + 1;
      const topL = D.layers[top];
      if (topL.group && newGroup.size) while (at < D.layers.length && D.layers[at].group === topL.group) at++;
      D.layers.splice(at, 0, ...copies);
      setSels(copies.map((c) => c.id), copies[copies.length - 1].id, true);
      commit(copies.length > 1 ? `Duplicate ${copies.length} layers` : "Duplicate layer");
    }
    function duplicateLayer() {
      if (isMulti()) { duplicateLayers(); return; }
      const L = selLayer();
      if (!L) return;
      const c = structuredClone(L);
      c.id = uid();
      c.name = `${L.name} copy`;
      const off = Math.round(16 * docK());
      c.x += off; c.y += off;
      insertLayer(c);
      commit("Duplicate layer");
    }
    /** The one selected layer when it is part of a bigger group (arranging then stays inside the group), else null. */
    function loneMember() {
      const ids = selIds();
      const L = ids.length === 1 ? layerById(ids[0]) : null;
      return L && L.group && membersOf(L.group).length > 1 ? L : null;
    }
    /** Selected layers whose group is only partly selected leave it when they are arranged as a block. */
    function freeFromGroups(ids) {
      for (const id of ids) {
        const L = layerById(id);
        if (L && L.group && !membersOf(L.group).every((m) => isSelected(m.id))) delete L.group;
      }
    }
    function moveLayerToEnd(top) {
      const D = S.doc, one = loneMember();
      if (one) {
        const m = membersOf(one.group), i = idxOf(one.id), j = idxOf((top ? m[m.length - 1] : m[0]).id);
        if (i === j) return;
        D.layers.splice(i, 1);
        D.layers.splice(j, 0, one);
        commit(top ? "Bring to front of group" : "Send to back of group");
        return;
      }
      const ids = selIds();
      if (!ids.length) return;
      freeFromGroups(ids);
      const { units, selUnit } = arrangeUnits(D, new Set(ids));
      const k = units.indexOf(selUnit), j = top ? units.length - 1 : 0;
      if (k === j) { normGroups(D); return; }
      units.splice(k, 1);
      units.splice(j, 0, selUnit);
      D.layers = units.flatMap((u) => u.layers);
      commit(top ? "Bring to front" : "Send to back");
    }
    function moveLayer(dir) {
      const D = S.doc, one = loneMember();
      if (one) {
        const i = idxOf(one.id), j = i + dir, N = D.layers[j];
        if (N && N.group === one.group) {
          D.layers.splice(i, 1);
          D.layers.splice(j, 0, one);
          commit(dir > 0 ? "Move layer up" : "Move layer down");
        } else {
          // At the edge of its group: one more step takes it out (it stays where it is in the picture).
          delete one.group;
          commit("Move out of group");
        }
        return;
      }
      const ids = selIds();
      if (!ids.length) return;
      freeFromGroups(ids);
      const { units, selUnit } = arrangeUnits(D, new Set(ids));
      const k = units.indexOf(selUnit), j = k + dir;
      if (j < 0 || j >= units.length) { normGroups(D); return; }
      [units[k], units[j]] = [units[j], units[k]];
      D.layers = units.flatMap((u) => u.layers);
      commit(dir > 0 ? (ids.length > 1 ? "Move layers up" : "Move layer up") : (ids.length > 1 ? "Move layers down" : "Move layer down"));
    }
    /** ⌘G: put the selected layers in a new group (they leave any group they were in). */
    function groupSelected() {
      const D = S.doc, ids = selIds();
      if (!ids.length) { toast("Select the layers to group first.", "info"); return; }
      const n = groupsOf().length + 1;
      let name = `Group ${n}`;
      for (let k = n; groupsOf().some((g) => g.name === name); k++) name = `Group ${k + 1}`;
      const g = { id: uid(), name, open: true };
      if (!Array.isArray(D.groups)) D.groups = [];
      D.groups.push(g);
      // Gather them where the topmost one is.
      const sel = new Set(ids);
      const { units, selUnit } = arrangeUnits(D, sel);
      D.layers = units.flatMap((u) => u.layers);
      for (const L of selUnit.layers) L.group = g.id;
      setSels(ids, S.sel, true);
      commit("Group layers");
    }
    /** ⇧⌘G: dissolve the groups of the selected layers; their layers stay selected and in place. */
    function ungroupSelected() {
      const D = S.doc;
      const gids = new Set(selLayers().map((l) => l.group).filter(Boolean));
      if (!gids.size) { toast("The selection is not in a group.", "info"); return; }
      const ids = [];
      for (const L of D.layers) if (gids.has(L.group)) { delete L.group; ids.push(L.id); }
      D.groups = groupsOf().filter((g) => !gids.has(g.id));
      setSels(ids, S.sel, true);
      commit("Ungroup");
    }
    function addShapeCentred() {
      const D = S.doc, d = set.shape, k = docK(), m = Math.min(D.w, D.h);
      const sw = Math.max(1, Math.round(d.stroke.width * k));
      const L = mkLayer("shape", { kind: d.kind, fill: { ...d.fill }, stroke: { ...d.stroke, width: sw }, radius: d.kind === "rect" || d.kind === "bubble" ? Math.round(d.radius * k) : 0, sides: d.sides, points: d.points, inner: d.inner, x: D.w / 2, y: D.h / 2, w: m * 0.3, h: m * 0.2 });
      if (isLine(L)) { L.w = m * 0.36; L.h = Math.max(2, sw); }
      insertLayer(L);
      if (S.tool !== "shape" && S.tool !== "move") setTool("move");
      commit(`Add ${SHAPE_NAMES[L.kind].toLowerCase()}`);
    }
    function addDrawLayer() {
      const D = S.doc;
      const L = mkLayer("draw", { x: D.w / 2, y: D.h / 2, w: D.w, h: D.h, strokes: [] });
      insertLayer(L);
      commit("Add drawing layer");
      setTool("brush");
    }
    /** Rasterise `layers` into one photo layer that replaces them. withBg: flatten (replace everything, bake the background
     *  colour in); bakeBg: keep the other layers but bake the colour in (merging into the bottom layer); blend: the blend
     *  mode the merged layer gets. */
    async function rasterizeInto(layers, at, count, name, label, withBg, o = {}) {
      if (S.busy) return;
      setBusy("Merging layers…");
      try {
        const D = S.doc;
        const tmp = { ...D, bg: withBg || o.bakeBg ? D.bg : null, layers: layers.filter((l) => l.visible) };
        const c = await renderDocAt(tmp, D.w, D.h, null);
        const blob = await canvasBlob(c, "image/png");
        const src = await addSource(blob, `${name}.png`, true);
        const L = mkLayer("image", { src: src.id, name, x: D.w / 2, y: D.h / 2, w: D.w, h: D.h, adj: {}, filter: null, curves: null, mask: [], blend: o.blend || "source-over" });
        if (withBg) { D.layers = [L]; D.bg = null; } else D.layers.splice(at, count, L);
        S.sel = L.id;
        commit(label);
        if (o.note) toast(o.note);
      } catch (err) {
        toast(`Could not merge: ${err && err.message ? err.message : err}`, "err");
      } finally { setBusy(null); }
    }
    function mergeDown() {
      const i = idxOf(S.sel);
      if (i <= 0) { toast("There is no layer below to merge into."); return; }
      const A = S.doc.layers[i - 1], B = S.doc.layers[i];
      const normal = (l) => !l.blend || l.blend === "source-over";
      // Into the bottom layer nothing lies beneath that a blend mode could act on, so the result is exact. Elsewhere the
      // merged layer keeps the lower layer's blend mode (its opacity is baked in) and the upper layer is blended into it.
      const bottom = i - 1 === 0;
      const exact = bottom || (normal(A) && normal(B));
      rasterizeInto([A, B], i - 1, 2, A.name, "Merge down", false, {
        bakeBg: bottom, blend: bottom ? "source-over" : A.blend || "source-over",
        note: exact ? null : "Merged. A blend mode was involved, so the merged layer can look a little different.",
      });
    }
    function flattenDoc() {
      if (!S.doc || S.doc.layers.length < 1) return;
      rasterizeInto(S.doc.layers.slice(), 0, S.doc.layers.length, "Flattened", "Flatten image", true);
    }

    /* ---------------------------------------------------------- menus */
    let menuEl = null, menuOff = null;
    function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } if (menuOff) { menuOff(); menuOff = null; } }
    function openMenu(anchor, items) {
      const reopen = menuEl && menuEl.dataset.for === anchor.dataset.menuId;
      closeMenu();
      if (reopen) return;
      anchor.dataset.menuId = anchor.dataset.menuId || uid();
      const m = h("div", { class: "ed-image-menu", role: "menu", dataset: { for: anchor.dataset.menuId } });
      for (const it of items) {
        if (it.sep) { m.append(h("div", { class: "ed-image-menusep", role: "separator" })); continue; }
        m.append(h("button", {
          type: "button", role: "menuitem", class: "ed-image-menui", disabled: it.disabled ? true : null,
          onClick: () => { closeMenu(); it.onClick(); },
        }, it.icon ? icon(it.icon, 16) : h("span", { class: "ed-image-menuico" }), h("span", { text: it.label }), it.kbd ? h("kbd", { text: it.kbd }) : null));
      }
      root.append(m);
      const r = anchor.getBoundingClientRect(), rr = root.getBoundingClientRect();
      const mw = m.offsetWidth, mh = m.offsetHeight;
      let left = r.right - rr.left - mw;
      if (left < 8) left = Math.min(r.left - rr.left, rr.width - mw - 8);
      let topY = r.bottom - rr.top + 6;
      if (topY + mh > rr.height - 8) topY = Math.max(8, r.top - rr.top - mh - 6);
      m.style.left = `${Math.max(8, left)}px`;
      m.style.top = `${topY}px`;
      menuEl = m;
      const btns = [...m.querySelectorAll("button:not([disabled])")];
      if (btns[0]) btns[0].focus();
      const onDoc = (e) => { if (!m.contains(e.target) && !anchor.contains(e.target)) closeMenu(); };
      const onKey = (e) => {
        if (e.key === "Escape") { e.stopPropagation(); closeMenu(); anchor.focus(); }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const i = btns.indexOf(document.activeElement);
          const j = (i + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length;
          btns[j].focus();
        }
      };
      document.addEventListener("pointerdown", onDoc, true);
      m.addEventListener("keydown", onKey);
      menuOff = () => document.removeEventListener("pointerdown", onDoc, true);
    }
    function fileItems() {
      return [
        { label: "Add image as layer…", icon: "image", onClick: () => pick("layer"), disabled: !S.doc },
        { label: "New canvas…", icon: "newFile", onClick: () => openNewCanvas() },
        { label: "Start from a template…", icon: "template", onClick: () => openStudio("openTemplates") },
        { label: "Try a sample photo", icon: "sparkle", onClick: () => openSample() },
        { sep: true },
        { label: "Export several sizes…", icon: "sizes", onClick: () => openStudio("openSizes"), disabled: !S.doc },
        { label: "Batch edit pictures…", icon: "batch", onClick: () => openStudio("openBatch"), disabled: !S.doc },
        { label: "Copy image", icon: "copy", onClick: () => copyImage(), disabled: !S.doc },
        { label: "New (close this image)", icon: "trash", onClick: () => askNew(), disabled: !S.doc },
      ].map((it) => (it.sep ? it : { ...it, cls: "ed-image-menui" }));
    }
    function zoomItems() {
      return [
        { label: "Fit on screen", icon: "fit", kbd: `${MOD}0`, onClick: () => fitView() },
        { label: "50 %", onClick: () => zoomTo(0.5) },
        { label: "100 %", kbd: `${MOD}1`, onClick: () => zoomTo(1) },
        { label: "200 %", onClick: () => zoomTo(2) },
        { sep: true },
        { label: "Zoom in", icon: "zoom", kbd: `${MOD}+`, onClick: () => zoomBy(1.25) },
        { label: "Zoom out", icon: "zoomOut", kbd: `${MOD}−`, onClick: () => zoomBy(1 / 1.25) },
        { sep: true },
        { label: rulersOn() ? "Hide rulers" : "Show rulers", icon: "ruler", kbd: `${MOD}R`, onClick: () => toggleRulers() },
        { label: guidesOn() ? "Hide guides" : "Show guides", icon: "guides", kbd: `${MOD};`, onClick: () => toggleGuides() },
        { label: "Clear guides", icon: "trash", onClick: () => clearGuides(), disabled: !(docGuides().x.length || docGuides().y.length) },
      ];
    }

    /* ---------------------------------------------------------- dialogs */
    function dialog(title, body, foot, o = {}) {
      const tid = nid();
      const dlg = h("dialog", { class: `ed-image-dlg ${o.cls || ""}`, "aria-labelledby": tid },
        h("div", { class: "ed-image-dlghead" }, h("h2", { id: tid, text: title }), ibtn("close", "Close", () => dlg.close())),
        h("div", { class: "ed-image-dlgbody" }, body),
        foot ? h("div", { class: "ed-image-dlgfoot" }, foot) : null);
      dlg.addEventListener("close", () => { dlg.remove(); if (o.onClose) o.onClose(); });
      dlg.addEventListener("click", (e) => { if (e.target === dlg && !o.modalOnly) dlg.close(); });
      dlg.addEventListener("keydown", (e) => e.stopPropagation());
      root.append(dlg);
      dlg.showModal();
      return dlg;
    }
    function openHelp() {
      if (coarse) {
        const g = [
          ["Tap", "Select a layer, or place text or a shape with that tool"],
          ["Drag", "Move the layer, or draw with the brush, shape or crop tool"],
          ["Pinch", "Zoom in and out"],
          ["Two-finger drag", "Pan the picture"],
          ["Double-tap text", "Edit the text on the image"],
          ["Select tool", "Drag a rectangle, ellipse or lasso; tap with the wand"],
          ["Retouch, Set source", "Then tap the spot to copy from"],
          ["Move, Distort", "Drag corners freely for perspective"],
          ["Double-tap a slider name", "Reset the slider"],
          ["Corner handle", "Resize and keep the shape"],
          ["Round handle", "Rotate"],
        ];
        dialog("Touch gestures", h("div", { class: "ed-image-keys" }, h("section", {}, h("dl", {}, g.map(([k, d]) => [h("dt", {}, k), h("dd", { text: d })])))), null, { cls: "ed-image-dlg--wide" });
        return;
      }
      const rows = [
        ["Tools", [["V", "Move and transform"], ["M / L / W", "Select: rectangle, lasso, magic wand"], ["C", "Crop, rotate and straighten"], ["T", "Text"], ["U", "Shapes"], ["B", "Brush"], ["E", "Eraser"], ["G / K", "Gradient / paint bucket"], ["J / S / O", "Spot heal / clone / dodge"], ["R", "Redact"], ["I", "Eyedropper"], ["H", "Hand"], ["Z", "Zoom"]]],
        ["Edit", [[`${MOD}Z`, "Undo"], [`⇧${MOD}Z / Ctrl+Y`, "Redo"], [`${MOD}C`, "Copy the selection or the layer"], [`⇧${MOD}C`, "Copy merged"], [`${MOD}J`, "Duplicate layer (or copy the selection to one)"], ["Delete", "Delete layer (or the selected pixels)"], ["Alt+Delete", "Fill the selection with the brush colour"], ["Arrows", "Nudge 1 px (Shift: 10 px)"], ["[  ]", "Brush size"], ["Enter / Esc", "Apply / cancel crop"]]],
        ["Layers", [["1 … 9, 0", "Opacity 10 … 90 %, 100 % (brush opacity with the brush)"], ["Two digits", "Exact opacity, such as 4 5 for 45 %"], [`${MOD}]  /  ${MOD}[`, "Bring forward / send backward"], [`⇧${MOD}]  /  ⇧${MOD}[`, "Bring to front / send to back"]]],
        ["Select", [[`${MOD}A`, "Select all"], [`${MOD}D`, "Deselect"], [`⇧${MOD}I`, "Invert selection"], ["Shift / Alt + drag", "Add to / subtract from it"], ["Alt-click", "Set the clone or heal source"]]],
        ["View", [[`${MOD}0`, "Fit on screen"], [`${MOD}1`, "100 %"], [`${MOD}R`, "Rulers"], [`${MOD};`, "Show or hide guides"], [`${MOD}+ / ${MOD}−`, "Zoom in / out"], [`${MOD}-scroll, pinch`, "Zoom at the pointer"], ["Space-drag", "Pan"], ["Hold \\", "Show the original"]]],
        ["Transform", [["Shift + drag handle", "Keep proportions"], ["Alt + drag handle", "Scale from the centre"], ["Shift + rotate", "Snap to 15°"], [`${MOD} + drag`, "Move without snapping"], [`${MOD} + drag corner`, "Distort (perspective)"], [`${MOD} + drag top edge`, "Skew"]]],
        ["File", [[`${MOD}O`, "Open image"], [`${MOD}V`, "Paste an image (as a layer when one is open)"], [`${MOD}E / ${MOD}S`, "Export"], ["?", "This list"]]],
      ];
      dialog("Keyboard shortcuts", h("div", { class: "ed-image-keys" }, rows.map(([t, list]) => h("section", {}, h("h3", { text: t }), h("dl", {}, list.map(([k, d]) => [h("dt", {}, h("kbd", { text: k })), h("dd", { text: d })]))))), null, { cls: "ed-image-dlg--wide" });
    }
    function openNewCanvas(preset) {
      let w = 1080, hh = 1080, bgOn = true, bg = "#ffffff", name = "Canvas";
      const p0 = NEW_PRESETS.find((p) => p[0] === preset);
      if (p0) { [name, w, hh] = p0; }
      const wIn = numIn("Width", w, (v) => { w = Math.round(v); markPreset(); }, { min: 1, max: LIMIT_SIDE, unit: "px" });
      const hIn = numIn("Height", hh, (v) => { hh = Math.round(v); markPreset(); }, { min: 1, max: LIMIT_SIDE, unit: "px" });
      const list = h("div", { class: "ed-image-presets", role: "radiogroup", "aria-label": "Size presets" });
      const markPreset = () => { for (const b of list.children) b.setAttribute("aria-checked", String(Number(b.dataset.w) === w && Number(b.dataset.h) === hh)); };
      for (const [n, pw, ph] of NEW_PRESETS) {
        list.append(h("button", {
          type: "button", role: "radio", class: "ed-image-preset", dataset: { w: pw, h: ph }, "aria-checked": "false",
          onClick: () => { w = pw; hh = ph; name = n; wIn.input.value = String(pw); hIn.input.value = String(ph); markPreset(); },
        }, h("span", { class: "ed-image-presetbox", style: { aspectRatio: `${pw} / ${ph}` } }), h("b", { text: n }), h("small", { text: `${pw} × ${ph}` })));
      }
      markPreset();
      const colorWrap = h("div", {});
      const paintBg = () => { colorWrap.textContent = ""; if (bgOn) colorWrap.append(colorField({ label: "Background colour", value: bg, onInput: (c) => { bg = c; }, onCommit: (c) => { bg = c; } })); };
      paintBg();
      const err = h("p", { class: "ed-image-err", role: "alert", hidden: true });
      const body = [list, h("div", { class: "ed-image-sizerow" }, wIn, h("span", { class: "ed-image-x", text: "×" }), hIn),
        seg([["color", "Colour"], ["none", "Transparent"]], "color", (v) => { bgOn = v === "color"; paintBg(); }, "Background"), colorWrap, err];
      let dlg = null;
      const create = () => {
        const e = checkSize(w, hh);
        if (e) { err.hidden = false; err.textContent = e; return; }
        dlg.close();
        S.doc = { w, h: hh, bg: bgOn ? bg : null, name: `${name}.png`, size: 0, layers: [] };
        S.sel = null;
        afterOpen(`New canvas ${w} × ${hh}`);
      };
      dlg = dialog("New canvas", body, [tbtn("Templates…", () => { dlg.close(); openStudio("openTemplates"); }, { icon: "template" }), h("span", { class: "ed-image-sp" }), tbtn("Cancel", () => dlg.close()), tbtn("Create", create, { primary: true })]);
      void p0;
    }

    /* ---------------------------------------------------------- export */
    async function renderDocAt(doc, ow, oh, tok, onProg) {
      const sx = ow / doc.w, sy = oh / doc.h;
      const contents = new Map();
      const vis = doc.layers.filter((l) => l.visible && l.type !== "redact" && l.type !== "adjust");
      let i = 0;
      for (const L of vis) {
        if (tok && tok.cancelled) throw new Error("cancelled");
        if (onProg) onProg(i / Math.max(1, vis.length), `Rendering ${lname(L)}…`);
        i++;
        if (L.type === "image") contents.set(L.id, await fullImageContent(L, sx, sy));
        else if (L.type === "text") contents.set(L.id, renderText(L, Math.max(sx, sy)));
        else if (L.type === "shape") contents.set(L.id, renderShape(L, Math.max(sx, sy)));
        else if (L.type === "draw") {
          const c = newCanvas(L.w * sx, L.h * sy);
          const x = c.getContext("2d");
          for (const st of L.strokes) drawOp(x, st, c.width, c.height, getMask);
          contents.set(L.id, { img: c, mx: 0, my: 0 });
        }
        await new Promise((r) => setTimeout(r, 0));
      }
      const out = newCanvas(ow, oh), ox = out.getContext("2d");
      const get = (L) => contents.get(L.id);
      const fx = { mask: (L, r) => applyLayerMask(L, r, getMask) };
      // Adjustment layers act on everything composed below them, so the picture is built in runs between them.
      let from = 0;
      const n = doc.layers.length;
      for (let i = 0; i <= n; i++) {
        const L = doc.layers[i];
        if (i < n && !(L.visible && L.type === "adjust")) continue;
        compose(ox, doc, sx, sy, get, { fx, from, to: i, clear: from === 0 });
        if (i < n) {
          if (tok && tok.cancelled) throw new Error("cancelled");
          if (onProg) onProg(0.85, `Applying ${lname(L)}…`);
          const processed = await adjustFull(L, out);
          drawAdjusted(ox, L, processed, adjustMaskCanvas(L, ow, oh, sx, sy, 0, 0, getMask));
        }
        from = i + 1;
      }
      return out;
    }
    /** An adjustment layer's effect on a whole canvas, for export and merging (GPU, else the worker). */
    async function adjustFull(L, c) {
      const U = uniformsOf(effAdj(L)), lut = buildLut(L), pix = pixFrac((L.adj && L.adj.pixelate) || 0);
      if (isNeutral(U) && !lut && !pix) return null;
      let out = c;
      if (!(isNeutral(U) && !lut)) {
        const g = getGfx();
        let done = null;
        if (g && c.width <= g.maxTex && c.height <= g.maxTex) {
          try { done = g.process(`export:${uid()}`, c, c.width, c.height, U, lut, null); } catch { done = null; }
          try { g.dropSource("export"); } catch { /* lost context */ }
          if (done) { const t = newCanvas(c.width, c.height); t.getContext("2d").drawImage(done, 0, 0); done = t; }
        }
        out = done || (await cpuProcess(c, c.width, c.height, U, lut));
      }
      return pix ? pixelateCanvas(out, pix) : out;
    }
    async function fullImageContent(L, sx, sy) {
      const src = sources.get(L.src);
      if (!src) return null;
      const need = Math.min(1, Math.max((L.w * sx) / src.w, (L.h * sy) / src.h));
      const pw = Math.max(1, Math.round(src.w * need)), ph = Math.max(1, Math.round(src.h * need));
      const base = newCanvas(pw, ph);
      const bx = base.getContext("2d");
      bx.imageSmoothingQuality = "high";
      if (pw <= src.prev.width && ph <= src.prev.height) bx.drawImage(src.prev, 0, 0, pw, ph);
      else {
        const bmp = await createImageBitmap(src.blob);
        bx.drawImage(bmp, 0, 0, pw, ph);
        bmp.close();
      }
      for (const op of L.retouch || []) { try { applyRetouch(base, op, getMask); } catch { /* a bad operation leaves the pixels alone */ } }
      const U = uniformsOf(effAdj(L));
      const lut = buildLut(L);
      const pix = pixFrac((L.adj && L.adj.pixelate) || 0);
      let img = base;
      if (!(isNeutral(U) && !lut)) {
        const g = getGfx();
        let done = null;
        if (g && pw <= g.maxTex && ph <= g.maxTex) {
          try { done = g.process(`export:${uid()}`, base, pw, ph, U, lut, null); } catch { done = null; }
          try { g.dropSource("export"); } catch { /* lost context */ }
        }
        img = done || (await cpuProcess(base, pw, ph, U, lut));
      }
      if (pix) img = pixelateCanvas(img, pix);
      if (L.mask && L.mask.length) {
        const m = newCanvas(img.width, img.height);
        const x = m.getContext("2d");
        x.drawImage(img, 0, 0);
        for (const st of L.mask) drawOp(x, st, m.width, m.height, getMask);
        img = m;
      }
      return { img, mx: 0, my: 0 };
    }
    function exportSize(X) {
      const D = S.doc;
      let w, hh;
      if (X.mode === "exact") { w = Math.max(1, Math.round(X.w)); hh = Math.max(1, Math.round(X.h)); }
      else if (X.mode === "long") { const k = Math.max(1, Math.round(Number(X.long) || 0)) / Math.max(D.w, D.h); w = Math.max(1, Math.round(D.w * k)); hh = Math.max(1, Math.round(D.h * k)); }
      else { w = Math.max(1, Math.round((D.w * X.scale) / 100)); hh = Math.max(1, Math.round((D.h * X.scale) / 100)); }
      if (X.fmt === "ico" && (w > 256 || hh > 256)) { const s = 256 / Math.max(w, hh); w = Math.max(1, Math.round(w * s)); hh = Math.max(1, Math.round(hh * s)); }
      return [w, hh];
    }
    let exifCache = null;
    async function sourceExif() {
      if (exifCache) return exifCache.seg;
      const L = S.doc.layers.find((l) => l.type === "image");
      const src = L && sources.get(L.src);
      let seg = null;
      if (src && /jpe?g/i.test(src.type || src.name)) { try { seg = exifSegment(await src.blob.arrayBuffer()); } catch { seg = null; } }
      exifCache = { seg };
      return seg;
    }
    const ALPHA_FMTS = new Set(["png", "webp", "avif", "tiff", "gif", "ico", "qoi"]);
    /** The canvas cut down to its non-transparent pixels (unchanged when it is all opaque or all empty). */
    function trimCanvas(c) {
      const w = c.width, hh = c.height;
      const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, hh).data;
      let x0 = w, y0 = hh, x1 = -1, y1 = -1;
      for (let y = 0; y < hh; y++) {
        const row = y * w * 4;
        for (let x = 0; x < w; x++) if (d[row + x * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
      }
      if (x1 < 0 || (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === hh - 1)) return c;
      const t = newCanvas(x1 - x0 + 1, y1 - y0 + 1);
      t.getContext("2d").drawImage(c, -x0, -y0);
      return t;
    }
    /** Encode a rendered canvas in format X.fmt at quality q (1–100). */
    async function encodeCanvas(c, X, q, tok, onProg) {
      const F = EXPORT_BY_ID[X.fmt];
      if (onProg) onProg(0.9, `Encoding ${F.label}…`);
      if (F.via === "canvas") {
        const blob = await canvasBlob(c, F.mime, F.lossy ? q / 100 : undefined);
        if (blob.type === F.mime) {
          if (X.fmt === "jpeg" && !X.strip) { const seg = await sourceExif(); if (seg) return withExif(blob, seg); }
          return blob;
        }
        // This browser cannot encode the format: hand a PNG to the engine.
      }
      const png = await canvasBlob(c, "image/png");
      if (tok && tok.cancelled) throw new Error("cancelled");
      if (onProg) onProg(0.92, `Encoding ${F.label} with the Oxibench engine…`);
      const job = { format: X.fmt === "jpeg" ? "jpeg" : X.fmt, strip_metadata: Boolean(X.strip), convert_opts: F.lossy ? { quality: Math.round(q) } : {} };
      const out = await engineRun(job, [{ name: "image.png", blob: png }], F.module || "image", (hd) => { if (tok) tok.handle = hd; });
      return new Blob([out.data], { type: F.mime });
    }
    /** Export the document as X describes. With X.limit and a lossy format, the quality is lowered (never raised past X.q)
     *  until the file fits X.maxKB; the blob then carries .quality and, when even the lowest quality is too big, .over. */
    async function exportBlob(X, tok, onProg) {
      const F = EXPORT_BY_ID[X.fmt];
      const [ow, oh] = exportSize(X);
      const e = checkSize(ow, oh);
      if (e) throw new Error(e);
      let c = await renderDocAt(S.doc, ow, oh, tok, onProg);
      if (tok && tok.cancelled) throw new Error("cancelled");
      if (X.trim && ALPHA_FMTS.has(X.fmt) && !S.doc.bg) c = trimCanvas(c);
      if (X.fmt === "jpeg" || (X.fmt === "bmp" && !S.doc.bg)) {
        const f = newCanvas(c.width, c.height), x = f.getContext("2d");
        x.fillStyle = S.doc.bg || "#ffffff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(c, 0, 0);
        if (X.fmt === "jpeg") c = f;
      }
      const q0 = clamp(Math.round(Number(X.q) || 85), 1, 100);
      const target = X.limit && F.lossy ? Math.max(1, Number(X.maxKB) || 0) * 1024 : 0;
      if (!target) return encodeCanvas(c, X, q0, tok, onProg);
      // Highest quality that fits: binary search between 1 and the chosen quality.
      let best = await encodeCanvas(c, X, q0, tok, onProg);
      best.quality = q0;
      if (best.size <= target) return best;
      let lo = 1, hi = q0 - 1, smallest = best;
      best = null;
      const rounds = F.via === "canvas" ? 8 : 5;
      for (let i = 0; i < rounds && lo <= hi; i++) {
        if (tok && tok.cancelled) throw new Error("cancelled");
        const q = Math.round((lo + hi) / 2);
        if (onProg) onProg(0.9 + (0.08 * i) / rounds, `Finding the quality for ${fmtBytes(target)}… (${q} %)`);
        const bl = await encodeCanvas(c, X, q, tok, null);
        bl.quality = q;
        if (bl.size < smallest.size) smallest = bl;
        if (bl.size <= target) { best = bl; lo = q + 1; } else hi = q - 1;
      }
      if (best) return best;
      if (smallest.quality > 1) { const bl = await encodeCanvas(c, X, 1, tok, null); bl.quality = 1; if (bl.size < smallest.size) smallest = bl; }
      smallest.over = true;
      return smallest;
    }
    function openExport() {
      if (!S.doc) { toast("Open an image first."); return; }
      endTextEdit();
      const D = S.doc;
      const X = { ...set.exp, w: D.w, h: D.h, lock: true, name: stem(D.name) };
      // Default to the format the picture came in (a JPEG photo exports as JPEG), unless a format was picked for this document.
      const SRC_FMT = { jpg: "jpeg", jpeg: "jpeg", jfif: "jpeg", heic: "jpeg", heif: "jpeg", png: "png", webp: "webp", avif: "avif", gif: "gif", tif: "tiff", tiff: "tiff", bmp: "bmp" };
      X.fmt = D.expFmt || SRC_FMT[(/\.([a-z0-9]+)$/i.exec(D.name || "") || [])[1]?.toLowerCase()] || X.fmt;
      if (!EXPORT_BY_ID[X.fmt]) X.fmt = "png";
      if (X.mode === "exact") X.mode = "scale";
      const EXP_PRESETS = [
        ["web", "Web", "JPEG · 2048 px", { fmt: "jpeg", q: 82, mode: "long", long: 2048, limit: false, strip: true }],
        ["email", "Email", "JPEG · under 500 KB", { fmt: "jpeg", q: 85, mode: "long", long: 1600, limit: true, maxKB: 500, strip: true }],
        ["social", "Social", "JPEG · 1080 px", { fmt: "jpeg", q: 90, mode: "long", long: 1080, limit: false, strip: true }],
        ["print", "Print", "TIFF · full size", { fmt: "tiff", mode: "scale", scale: 100, limit: false, strip: false }],
        ["cutout", "Cut-out", "PNG · trimmed", { fmt: "png", mode: "scale", scale: 100, limit: false, trim: true, strip: true }],
      ];
      let stripBox = null;
      const presets = h("div", { class: "ed-image-expresets", role: "group", "aria-label": "Presets" }, EXP_PRESETS.map(([id, label, sub, o]) => h("button", {
        type: "button", class: "ed-image-exppre", dataset: { preset: id }, title: sub,
        onClick: () => { Object.assign(X, o); if (o.trim == null) X.trim = false; D.expFmt = X.fmt; for (const b of fmtGrid.children) b.setAttribute("aria-checked", String(b.dataset.f === X.fmt)); if (stripBox) stripBox.checked = X.strip; trimRow.querySelector("input").checked = Boolean(X.trim); paint(); },
      }, h("b", { text: label }), sub.split(" · ").map((t) => h("small", { text: t })))));
      const fmtGrid = h("div", { class: "ed-image-fmts", role: "radiogroup", "aria-label": "Format" });
      const noteEl = h("p", { class: "ed-image-fmtnote" });
      const qWrap = h("div", {});
      const sizeWrap = h("div", {});
      const est = h("p", { class: "ed-image-est", "aria-live": "polite" });
      const extEl = h("span", { class: "ed-image-ext" });
      const nameIn = h("input", { type: "text", class: "ed-image-in", value: X.name, "aria-label": "File name", spellcheck: "false" });
      nameIn.addEventListener("input", () => { X.name = nameIn.value; });
      const prog = h("div", { class: "ed-image-prog", hidden: true }, h("div", { class: "ed-image-progbar" }, h("span", {})), h("span", { class: "ed-image-progtext", text: "" }));
      const err = h("p", { class: "ed-image-err", role: "alert", hidden: true });
      const trimRow = check("Trim transparent edges", Boolean(X.trim), (v) => { X.trim = v; estimate(); });
      for (const F of EXPORTS) {
        fmtGrid.append(h("button", {
          type: "button", role: "radio", class: "ed-image-fmt", "aria-checked": String(F.id === X.fmt), dataset: { f: F.id },
          onClick: () => { X.fmt = F.id; D.expFmt = F.id; for (const b of fmtGrid.children) b.setAttribute("aria-checked", String(b.dataset.f === F.id)); paint(); },
        }, h("b", { text: F.label }), F.via === "engine" ? h("small", { text: "engine" }) : null));
      }
      const paint = () => {
        const F = EXPORT_BY_ID[X.fmt];
        extEl.textContent = `.${F.ext}`;
        noteEl.textContent = F.note + (X.fmt === "ico" ? " Larger images are scaled down to fit." : "") + (F.via === "engine" ? " Encoded by the Oxibench engine in your browser; it downloads once (about 2.6 MB)." : "") + (X.fmt === "jpeg" && !D.bg ? " Transparent areas become white." : "");
        qWrap.textContent = "";
        if (F.lossy) {
          qWrap.append(slider({ label: X.limit ? "Highest quality" : "Quality", min: 1, max: 100, value: X.q, def: 85, unit: "%", onInput: (v) => { X.q = v; estimate(); } }));
          const kb = numIn("Largest file", X.maxKB, (v) => { X.maxKB = Math.max(1, Math.round(v)); estimate(); }, { min: 1, unit: "KB" });
          kb.input.disabled = !X.limit;
          qWrap.append(h("div", { class: "ed-image-limitrow" }, check("Limit the file size", Boolean(X.limit), (v) => { X.limit = v; paint(); }), kb));
        }
        trimRow.hidden = !(ALPHA_FMTS.has(X.fmt) && !D.bg);
        paintSize();
        estimate();
      };
      const paintSize = () => {
        sizeWrap.textContent = "";
        sizeWrap.append(seg([["scale", "Scale"], ["long", "Long side"], ["exact", "Exact size"]], X.mode, (v) => { X.mode = v; paintSize(); estimate(); }, "Size"));
        if (X.mode === "long") {
          sizeWrap.append(h("div", { class: "ed-image-sizerow ed-image-sizerow--one" }, numIn("Longest side", X.long, (v) => { X.long = Math.max(1, Math.round(v)); estimate(); }, { min: 1, unit: "px" })));
        } else if (X.mode === "scale") {
          sizeWrap.append(slider({ label: "Scale", min: 25, max: 400, value: X.scale, def: 100, unit: "%", onInput: (v) => { X.scale = v; estimate(); } }));
        } else {
          const r = D.w / D.h;
          const wI = numIn("Width", X.w, (v) => { X.w = Math.max(1, Math.round(v)); if (X.lock) { X.h = Math.max(1, Math.round(X.w / r)); hI.input.value = String(X.h); } estimate(); }, { min: 1, unit: "px" });
          const hI = numIn("Height", X.h, (v) => { X.h = Math.max(1, Math.round(v)); if (X.lock) { X.w = Math.max(1, Math.round(X.h * r)); wI.input.value = String(X.w); } estimate(); }, { min: 1, unit: "px" });
          const lockB = ibtn(X.lock ? "link" : "unlink", "Keep proportions", () => { X.lock = !X.lock; lockB.setAttribute("aria-pressed", String(X.lock)); lockB.replaceChildren(icon(X.lock ? "link" : "unlink", 18)); }, { attrs: { "aria-pressed": String(X.lock) }, cls: "ed-image-lock" });
          sizeWrap.append(h("div", { class: "ed-image-sizerow" }, wI, lockB, hI));
        }
      };
      let estT = 0, estJob = 0;
      const estimate = () => {
        const [ow, oh] = exportSize(X);
        const e = checkSize(ow, oh);
        est.textContent = e || `${ow} × ${oh} px · estimating size…`;
        if (e) return;
        clearTimeout(estT);
        const job = ++estJob;
        estT = setTimeout(async () => {
          try {
            const F = EXPORT_BY_ID[X.fmt];
            const f = fitSize(docCanvas.width, docCanvas.height, 720, 720 * 720);
            const sc = newCanvas(f.w, f.h), x = sc.getContext("2d");
            if (X.fmt === "jpeg") { x.fillStyle = D.bg || "#ffffff"; x.fillRect(0, 0, f.w, f.h); }
            x.imageSmoothingQuality = "high";
            x.drawImage(docCanvas, 0, 0, f.w, f.h);
            let bytes;
            const ratio = (ow * oh) / (f.w * f.h);
            if (X.fmt === "bmp") bytes = 54 + ow * oh * 4;
            else if (F.via === "canvas") {
              const b = await canvasBlob(sc, F.mime, F.lossy ? X.q / 100 : undefined);
              bytes = b.size * Math.pow(ratio, F.lossy ? 0.82 : 0.9);
            } else if (X.fmt === "avif") {
              const png = await canvasBlob(sc, "image/png");
              const out = await engineRun({ format: "avif", convert_opts: { quality: Math.round(X.q) } }, [{ name: "e.png", blob: png }], "image-avif");
              bytes = out.data.byteLength * Math.pow(ratio, 0.8);
            } else {
              const b = await canvasBlob(sc, "image/png");
              const k = { tiff: 1.15, qoi: 1.5, gif: 0.55, ico: 1.1 }[X.fmt] || 1;
              bytes = b.size * Math.pow(ratio, 0.9) * k;
            }
            if (job === estJob) est.textContent = X.limit && F.lossy ? (bytes <= X.maxKB * 1024 ? `${ow} × ${oh} px · about ${fmtBytes(Math.round(bytes))}, within ${fmtBytes(X.maxKB * 1024)}` : `${ow} × ${oh} px · the quality is lowered on export to fit ${fmtBytes(X.maxKB * 1024)}`) : `${ow} × ${oh} px · about ${fmtBytes(Math.round(bytes))}`;
          } catch {
            if (job === estJob) est.textContent = `${ow} × ${oh} px`;
          }
        }, 260);
      };
      let tok = null;
      const setProg = (p, text) => { prog.hidden = false; prog.querySelector(".ed-image-progbar span").style.width = `${Math.round(clamp(p, 0, 1) * 100)}%`; prog.querySelector(".ed-image-progtext").textContent = text; };
      const goB = tbtn("Export", () => run(false), { primary: true, icon: "download" });
      const copyB = tbtn("Copy", () => run(true), { icon: "copy", title: "Copy to the clipboard as PNG" });
      const cancelB = tbtn("Cancel", () => { if (tok) { tok.cancelled = true; if (tok.handle && tok.handle.cancel) tok.handle.cancel(); } else dlg.close(); });
      const run = async (copy) => {
        err.hidden = true;
        X.name = (nameIn.value || "image").replace(/[\\/:*?"<>|]+/g, "-").trim() || "image";
        set.exp = { fmt: X.fmt, q: X.q, mode: X.mode === "exact" ? "scale" : X.mode, scale: X.scale, strip: X.strip, long: X.long, limit: Boolean(X.limit), maxKB: X.maxKB, trim: Boolean(X.trim) };
        saveSettings();
        tok = { cancelled: false, handle: null };
        goB.disabled = true; copyB.disabled = true;
        setProg(0, "Starting…");
        try {
          if (copy) {
            const p = exportBlob({ ...X, fmt: "png" }, tok, setProg);
            if (!navigator.clipboard || !window.ClipboardItem) throw new Error("This browser cannot copy images. Export instead.");
            await navigator.clipboard.write([new ClipboardItem({ "image/png": p })]);
            toast("Copied to the clipboard");
            dlg.close();
            return;
          }
          const blob = await exportBlob(X, tok, setProg);
          const F = EXPORT_BY_ID[X.fmt];
          const fname = `${X.name}.${F.ext}`;
          if (typeof ctx.download === "function") ctx.download(blob, fname, F.mime);
          if (blob.over) toast(`Exported ${fname} · ${fmtBytes(blob.size)}: even at the lowest quality it is over ${fmtBytes(X.maxKB * 1024)}. Try a smaller size.`, "warn");
          else toast(`Exported ${fname} · ${fmtBytes(blob.size)}${blob.quality != null && X.limit ? ` at quality ${blob.quality} %` : ""}`);
          dlg.close();
        } catch (e2) {
          const cancelled = tok && tok.cancelled || (e2 && (e2.code === "E-CANCELLED" || e2.message === "cancelled"));
          prog.hidden = true;
          err.hidden = false;
          err.textContent = cancelled ? "Export cancelled." : `Could not export: ${e2 && e2.message ? e2.message : e2}`;
          if (e2 && e2.code && !cancelled) err.append(h("code", { text: ` ${e2.code}` }));
        } finally {
          tok = null;
          goB.disabled = false; copyB.disabled = false;
        }
      };
      const stripRow = check("Remove metadata (camera, location)", X.strip, (v) => { X.strip = v; });
      stripBox = stripRow.querySelector("input");
      const body = [
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Presets" }), presets),
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Format" }), fmtGrid, noteEl),
        qWrap, sizeWrap,
        tbtn("Export several sizes at once…", () => { dlg.close(); openStudio("openSizes"); }, { icon: "sizes" }),
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "File name" }), h("div", { class: "ed-image-namerow" }, nameIn, extEl)),
        trimRow,
        stripRow,
        est, prog, err,
      ];
      const dlg = dialog("Export image", body, [copyB, h("span", { class: "ed-image-sp" }), cancelB, goB], { cls: "ed-image-dlg--export", modalOnly: true, onClose: () => { if (tok) { tok.cancelled = true; if (tok.handle && tok.handle.cancel) tok.handle.cancel(); } } });
      paint();
      goB.focus();
    }
    /** ⌘C: the selected pixels of the picture; else the selected layer on its own, trimmed; else the whole picture. ⇧⌘C always copies merged. */
    function copyPixels(merged) {
      if (!S.doc) return;
      const D = S.doc, L = selLayer();
      const sel = !selEmpty(D.selection);
      const layerOnly = !merged && !sel && L && L.visible && L.type !== "adjust" && L.type !== "redact";
      const what = sel ? "the selection" : layerOnly ? `“${lname(L)}”` : "the image";
      const make = async () => {
        let c;
        if (layerOnly) c = trimCanvas(await renderDocAt({ ...D, bg: null, layers: [L], selection: null }, D.w, D.h));
        else {
          c = await renderDocAt(D, D.w, D.h);
          if (sel) {
            const m = renderSel(D.selection, D.w, D.h, 1, 1, getMask), x = c.getContext("2d");
            x.globalCompositeOperation = "destination-in";
            x.drawImage(m, 0, 0);
            c = trimCanvas(c);
          }
        }
        return canvasBlob(c, "image/png");
      };
      if (!navigator.clipboard || !window.ClipboardItem) { toast("This browser cannot copy images. Use Export instead.", "warn"); return; }
      navigator.clipboard.write([new ClipboardItem({ "image/png": make() })]).then(() => toast(`Copied ${what}`), (e) => toast(`Could not copy: ${e && e.message ? e.message : e}`, "err"));
    }
    async function copyImage() {
      if (!S.doc) return;
      try {
        if (!navigator.clipboard || !window.ClipboardItem) throw new Error("This browser cannot copy images.");
        await navigator.clipboard.write([new ClipboardItem({ "image/png": exportBlob({ fmt: "png", mode: "scale", scale: 100, strip: true }, null, null) })]);
        toast("Copied to the clipboard");
      } catch (e) { toast(`Could not copy: ${e && e.message ? e.message : e}`, "err"); }
    }

    /* ---------------------------------------------------------- opening files */
    function pick(mode) {
      fileMode = mode;
      fileIn.multiple = true;
      fileIn.value = "";
      fileIn.click();
    }
    on(fileIn, "change", () => {
      const files = [...(fileIn.files || [])];
      fileIn.value = "";
      if (!files.length) return;
      if (fileMode === "slot") openFiles(files, Boolean(S.doc), slotPick);
      else openFiles(files, fileMode === "layer" && Boolean(S.doc));
    });
    async function decodeSource(id, blob, name) {
      const bmp = await createImageBitmap(blob);
      const w = bmp.width, hh = bmp.height;
      const err = checkSize(w, hh);
      if (err) { bmp.close(); throw new Error(`This image is ${w} × ${hh}. ${err}`); }
      const f = fitSize(w, hh, PREVIEW_LONG, PREVIEW_AREA);
      const prev = newCanvas(f.w, f.h);
      const x = prev.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(bmp, 0, 0, f.w, f.h);
      bmp.close();
      return { id, blob, name, type: blob.type || "", w, h: hh, prev };
    }
    async function addSource(file, name, already) {
      let blob = file, converted = null;
      if (!already) { const n = await normaliseBlob(file); blob = n.blob; converted = n.converted; }
      const src = await decodeSource(uid(), blob, name);
      sources.set(src.id, src);
      try { await idbPut("srcs", src.id, { blob: src.blob, name: src.name }); } catch { /* storage full or blocked */ }
      if (converted) toast(`Opened ${converted} with the Oxibench engine`);
      return src;
    }
    function imageLayerFor(src, fit) {
      const D = S.doc;
      let w = src.w, hh = src.h;
      if (fit) { const s = Math.min(1, (D.w * 0.8) / w, (D.h * 0.8) / hh); w *= s; hh *= s; }
      return mkLayer("image", { src: src.id, name: S.doc.layers.some((l) => l.type === "image") ? stem(src.name).slice(0, 40) : "Photo", x: D.w / 2, y: D.h / 2, w, h: hh, adj: {}, filter: null, curves: null, mask: [] });
    }
    /** into: fill template frames first. true takes the empty ones in order, a [x, y] drop point the frame under it,
     *  a layer id that frame. */
    async function openFiles(files, asLayers, into = false) {
      files = files.filter(Boolean);
      const fonts = files.filter(isFontFile);
      if (fonts.length) { files = files.filter((f) => !isFontFile(f)); await addFontFiles(fonts); }
      if (!files.length) return;
      setBusy(files.length > 1 ? `Opening ${files.length} images…` : `Opening ${files[0].name || "image"}…`);
      emptyErr.hidden = true;
      let added = 0, newDoc = false, framed = 0;
      try {
        for (const f of files) {
          const name = f.name || "pasted-image.png";
          const src = await addSource(f, name);
          let frame = null;
          if (asLayers && into && S.doc) {
            if (!framed && typeof into === "string") frame = layerById(into);
            else if (!framed && Array.isArray(into)) frame = hitLayer(into[0], into[1], (l) => Boolean(l.slot));
            frame = frame && frame.slot && !frame.locked ? frame : emptySlots()[0] || null;
          }
          if (frame) {
            await frameSlot(frame, src.id, { ox: 0.5, oy: 0.5, zoom: 1 });
            S.sel = frame.id;
            framed++;
          } else if (!asLayers && !newDoc) {
            sources.forEach((s, id) => { if (id !== src.id) sources.delete(id); });
            S.doc = { w: src.w, h: src.h, bg: null, name, size: f.size || src.blob.size, layers: [] };
            const L = imageLayerFor(src, false);
            S.doc.layers.push(L);
            S.sel = null;
            newDoc = true;
            exifCache = null;
          } else {
            insertLayer(imageLayerFor(src, true));
            added++;
          }
        }
        if (newDoc) afterOpen(`Open ${S.doc.name}`, added);
        else if (framed && !added) { commit(framed > 1 ? `Add ${framed} photos` : "Add your photo"); }
        else { commit(added > 1 ? `Add ${added} photos` : "Add photo"); toast(added > 1 ? `Added ${added} layers` : "Added as a new layer"); }
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        if (S.doc) toast(msg, "err"); else { emptyErr.hidden = false; emptyErr.textContent = msg; }
      } finally { setBusy(null); }
    }
    function afterOpen(label) {
      S.cloneSrc = null; S.cloneOff = null; S.pickSrc = false; S.distort = false;
      setMaskEdit(null, true);
      pruneSources();
      pcache.clear(); mcache.clear(); dcache.clear(); rcache.clear(); lmcache.clear(); acache.clear(); cache.clear(); tcache.clear(); thumbSrc.clear();
      emptyEl.hidden = true;
      root.classList.add("has-doc");
      S.crop = null;
      cropBar.hidden = true;
      if (S.tool === "crop") { S.tool = "move"; root.dataset.tool = "move"; for (const [k, b] of toolBtns) b.setAttribute("aria-pressed", String(k === "move")); }
      initHistory(label);
      updateMeta();
      fitView();
      requestDraw(true);
      renderTabs();
      renderPanel();
      saveSoon();
    }
    async function openSample() {
      setBusy("Painting a sample photo…");
      try {
        const blob = await makeSamplePhoto();
        setBusy(null);
        await openFiles([new File([blob], "sample-landscape.jpg", { type: "image/jpeg" })], false);
      } catch (e) { setBusy(null); toast(String(e && e.message || e), "err"); }
    }
    /** Show or clear the busy pill. o.cancel: a Cancel button that calls it. busyProgress(f) adds a percentage. */
    function setBusy(text, o = {}) {
      S.busy = Boolean(text);
      busyEl.hidden = !text;
      busyStop = (text && o.cancel) || null;
      busyCancel.hidden = !busyStop;
      busyBase = text || "";
      if (text) busyText.textContent = text;
      root.classList.toggle("is-busy", Boolean(text));
      fr.busy(text || null);
    }

    function busyProgress(f) { if (S.busy && busyBase) busyText.textContent = `${busyBase} ${Math.round(clamp(f, 0, 1) * 100)}%`; }

    /* ---------------------------------------------------------- session */
    let saveT = 0, setT = 0;
    function saveSoon() { clearTimeout(saveT); if (S.doc) fr.status("saving"); saveT = setTimeout(saveNow, 500); }
    async function saveNow() {
      clearTimeout(saveT);
      if (!S.doc) return true;
      try { await idbPut("kv", "session", { v: 1, doc: S.doc, sel: S.sel }); fr.status("saved"); return true; } catch { fr.status("error"); return false; /* storage blocked */ }
    }
    function saveSettings() { clearTimeout(setT); setT = setTimeout(() => { idbPut("kv", "settings", set).catch(() => {}); }, 400); }
    async function pruneSources() {
      try {
        const keep = new Set();
        if (S.doc) srcRefs(S.doc, keep);
        for (const e of S.hist) srcRefs(e.doc, keep);
        const keys = await idbKeys("srcs");
        for (const k of keys || []) if (!keep.has(k) && !sources.has(k)) await idbDel("srcs", k);
      } catch { /* ignore */ }
    }
    async function restore() {
      const sess = await idbGet("kv", "session");
      if (!sess || !sess.doc || !Array.isArray(sess.doc.layers)) return false;
      setBusy("Restoring your last session…");
      try {
        const ids = srcRefs(sess.doc);
        for (const id of ids) {
          const rec = await idbGet("srcs", id);
          if (!rec || !rec.blob) continue;
          try { sources.set(id, await decodeSource(id, rec.blob, rec.name || "image")); } catch { /* unreadable */ }
        }
        sess.doc.layers = sess.doc.layers.filter((l) => l.type !== "image" || sources.has(l.src));
        if (!sess.doc.w || !sess.doc.h) return false;
        S.doc = sess.doc;
        S.sel = layerById(sess.sel) ? sess.sel : null;
        afterOpen("Restored session");
        const keys = await idbKeys("srcs");
        for (const k of keys || []) if (!ids.has(k)) await idbDel("srcs", k);
        return true;
      } finally { setBusy(null); }
    }
    /* ---------------------------------------------------------- templates, several sizes, batch */
    const templateKit = { uid, fitText, measure: textMetrics, newCanvas, roundRect: roundRectPath, addPicture: addCanvasSource };
    const studioApi = {
      h, ibtn, tbtn, check, selectEl, seg, numIn, slider, dialog, toast, clamp, uid, stem, fmtBytes, newCanvas, sizeProblem,
      CROP_SIZES, EXPORTS, accept: ACCEPT, sources, renderDocAt, encodeCanvas, normaliseBlob, resizeLayers, lname, kit: templateKit,
      doc: () => S.doc,
      download: (blob, name, mime) => { if (typeof ctx.download === "function") ctx.download(blob, name, mime); },
      useTemplate,
    };
    async function openStudio(which) {
      try {
        await loadParts();
        if (!alive || root.querySelector("dialog[open]")) return;
        endTextEdit();
        window.OXI_IMAGE_STUDIO[which](studioApi);
      } catch (e) { toast(String((e && e.message) || e), "err"); }
    }
    /** Open a template as a new document, asking first when there are edits to lose. */
    function useTemplate(tpl, done) {
      const open = async () => {
        done();
        setBusy(`Opening ${tpl.name}…`);
        try {
          await boot;
          const doc = await window.OXI_IMAGE_TEMPLATES.build(tpl, templateKit);
          if (!alive) return;
          const used = srcRefs(doc);
          for (const id of [...sources.keys()]) if (!used.has(id)) sources.delete(id);
          S.doc = doc; S.sel = null; exifCache = null;
          setBusy(null);
          afterOpen(`Template: ${tpl.name}`);
          setTool("move");
        } catch (e) { toast(String((e && e.message) || e), "err"); } finally { setBusy(null); }
      };
      if (!S.doc || S.hist.length <= 1) { open(); return; }
      const keep = tbtn("Keep editing", () => dlg.close());
      const go = tbtn("Open template", () => { dlg.close(); open(); }, { primary: true });
      const dlg = dialog("Replace the open image?", h("p", { text: "Opening a template closes this image and clears your undo history. Export first if you want to keep your edits." }), [h("span", { class: "ed-image-sp" }), keep, go], { cls: "ed-image-dlg--sm" });
      go.focus();
    }

    /* ---------------------------------------------------------- your own fonts */
    const fontFaces = new Map(); // name → FontFace in document.fonts
    async function installFont(name, data) {
      const fam = `oxi-user-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${fontFaces.size + 1}`;
      const face = new FontFace(fam, data);
      await face.load(); // rejects when the browser's font checker refuses the file
      const old = fontFaces.get(name);
      if (old) { try { document.fonts.delete(old); } catch { /* gone */ } }
      document.fonts.add(face);
      fontFaces.set(name, face);
      const stack = `"${fam}", system-ui, sans-serif`;
      const i = userFonts.findIndex((f) => f[0] === name);
      if (i >= 0) userFonts[i] = [name, stack]; else userFonts.push([name, stack]);
      cache.clear(); // text drawn with an older face of this name
    }
    async function loadFonts() {
      let list = null;
      try { list = await idbGet("kv", "fonts"); } catch { return; }
      if (!Array.isArray(list)) return;
      for (const f of list) {
        if (!f || typeof f.name !== "string" || !(f.blob instanceof Blob) || f.blob.size > FONT_MAX) continue;
        try { await installFont(f.name.slice(0, 60), await f.blob.arrayBuffer()); } catch { /* unreadable now: skip it */ }
      }
    }
    function fontNameOf(file) {
      let n = String(file.name || "").replace(FONT_EXT, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "My font";
      if (FONTS.some((f) => f[0].toLowerCase() === n.toLowerCase())) n += " (yours)";
      return n;
    }
    /** Add font files: install them, keep them for next time, and use the last one on the selected text. */
    async function addFontFiles(files) {
      let last = null;
      for (const f of files) {
        if (f.size > FONT_MAX) { toast(`${f.name || "That font"} is over 20 MB, too large for a font file.`, "error"); continue; }
        const name = fontNameOf(f);
        let data;
        try { data = await f.arrayBuffer(); await installFont(name, data); } catch {
          toast(`${f.name || "That file"} could not be read as a font. Use a .ttf, .otf, .woff or .woff2 file.`, "error");
          continue;
        }
        last = name;
        try {
          const list = await idbGet("kv", "fonts");
          const next = (Array.isArray(list) ? list : []).filter((x) => x && x.name !== name);
          next.push({ name, blob: new Blob([data], { type: f.type || "font/ttf" }) });
          await idbPut("kv", "fonts", next.slice(-24));
        } catch { /* storage blocked: the font still works until the page closes */ }
      }
      if (!alive || !last) return;
      const L = selLayer();
      if (L && L.type === "text" && !L.locked) {
        L.font = last;
        fitText(L);
        if (S.editing === L.id) positionTextEd();
        commit(`Font: ${last}`);
      } else {
        set.text.font = last;
        saveSettings();
        toast(`Added the font ${last}. New text uses it.`, "info");
      }
      requestDraw(true);
      renderPanel();
    }

    /** New: close this image and return to "Open a photo". Asks first when there are edits to lose. */
    function askNew() {
      if (!S.doc) return;
      endTextEdit();
      if (S.hist.length <= 1) { newSession(); return; }
      const keep = tbtn("Keep editing", () => dlg.close());
      const go = tbtn("Start new", () => { dlg.close(); newSession(); }, { primary: true });
      const dlg = dialog("Start a new image?", h("p", { text: "This closes the open image and clears your undo history. Export first if you want to keep your edits." }), [h("span", { class: "ed-image-sp" }), keep, go], { cls: "ed-image-dlg--sm" });
      go.focus();
    }
    async function newSession() {
      endTextEdit();
      S.doc = null; S.sel = null; S.hist = []; S.hi = -1; S.crop = null;
      S.cloneSrc = null; S.cloneOff = null; S.pickSrc = false; S.distort = false;
      setMaskEdit(null, true);
      cropBar.hidden = true;
      sources.clear();
      pruneCaches();
      tcache.clear(); thumbSrc.clear();
      try { await idbDel("kv", "session"); await idbClear("srcs"); } catch { /* ignore */ }
      emptyEl.hidden = false;
      emptyErr.hidden = true;
      root.classList.remove("has-doc");
      updateUndo(); updateMeta();
      setTool("move");
      renderPanel();
      requestDraw();
    }
    function goBack() {
      saveNow();
      if (typeof ctx.close === "function") { ctx.close(); return; }
      if (typeof ctx.back === "function") { ctx.back(); return; }
      const b = document.querySelector(".sx-back");
      if (b && !root.contains(b)) { b.click(); return; }
      history.back();
    }

    /* ---------------------------------------------------------- keyboard, paste, drop */
    const typing = (t) => t && ((t.tagName === "INPUT" && !["range", "checkbox", "radio", "button", "color"].includes(t.type)) || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    const visible = () => alive && root.isConnected && root.offsetParent !== null;
    // On document, not window: the shell's own Esc ("leave the editor") listens on window and must see defaultPrevented.
    on(document, "keydown", (e) => {
      if (!visible() || root.querySelector("dialog[open]")) return;
      if (menuEl && e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      if (typing(e.target)) return;
      if (mod && (k === "z" || k === "Z")) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && (k === "y" || k === "Y")) { e.preventDefault(); redo(); return; }
      if (mod && (k === "o" || k === "O")) { e.preventDefault(); pick(S.doc ? "open" : "open"); return; }
      if (!S.doc) return;
      if (mod && (k === "=" || k === "+")) { e.preventDefault(); zoomBy(1.25); return; }
      if (mod && (k === "-" || k === "_")) { e.preventDefault(); zoomBy(1 / 1.25); return; }
      if (mod && k === "0") { e.preventDefault(); fitView(); return; }
      if (mod && k === "1") { e.preventDefault(); zoomTo(1); return; }
      if (mod && !e.shiftKey && (k === "r" || k === "R")) { e.preventDefault(); toggleRulers(); return; }
      if (mod && k === ";") { e.preventDefault(); toggleGuides(); return; }
      if (mod && (k === "e" || k === "E")) { e.preventDefault(); openExport(); return; }
      if (mod && (k === "s" || k === "S")) { e.preventDefault(); saveNow().then((ok) => toast(ok ? "Saved in this browser. Export to get a file." : FR.STATUS.error, ok ? "ok" : "warn")); openExport(); return; }
      if (mod && (k === "c" || k === "C")) { e.preventDefault(); copyPixels(e.shiftKey); return; }
      if (mod && (e.code === "BracketLeft" || e.code === "BracketRight" || k === "[" || k === "]" || k === "{" || k === "}")) {
        e.preventDefault();
        if (!S.sel) return;
        const up = e.code === "BracketRight" || k === "]" || k === "}";
        if (e.shiftKey) moveLayerToEnd(up); else moveLayer(up ? 1 : -1);
        return;
      }
      if (mod && (k === "j" || k === "J")) { e.preventDefault(); if (isMulti()) duplicateLayers(); else copySelToLayer(); return; }
      if (mod && e.altKey && e.code === "KeyA") { e.preventDefault(); selectAllLayers(); return; }
      if (mod && (e.code === "KeyG" || k === "g" || k === "G")) { e.preventDefault(); if (e.shiftKey) ungroupSelected(); else groupSelected(); return; }
      if (mod && (k === "a" || k === "A")) { e.preventDefault(); selectAll(); return; }
      if (mod && (k === "d" || k === "D")) { e.preventDefault(); deselect(); return; }
      if (mod && e.shiftKey && (k === "i" || k === "I")) { e.preventDefault(); invertSel(); return; }
      if (e.altKey && !mod && (k === "Delete" || k === "Backspace")) {
        e.preventDefault();
        if (selEmpty(S.doc.selection)) toast("Select an area first. Alt+Delete fills it with the brush colour.", "info"); else fillSel();
        return;
      }
      if (mod || e.altKey) return;
      if (/^[0-9]$/.test(k) && !e.repeat) {
        // Opacity in tens, as in other editors: 1 = 10 %, 0 = 100 %; two quick digits set it exactly (4 then 5 = 45 %).
        e.preventDefault();
        const now = performance.now();
        const two = numKey && now - numKey.t < 800 && numKey.first;
        const v = two ? Number(numKey.first + k) || 100 : k === "0" ? 100 : Number(k) * 10;
        numKey = { t: now, first: two ? null : k };
        if (S.tool === "brush") { set.brush.opacity = v / 100; saveSettings(); if (S.tab === "tool") renderPanel(); toast(`Brush opacity ${v} %`, "info"); return; }
        const Ls = selLayers().filter((l) => !l.locked);
        if (!selLayers().length) { toast("Select a layer to set its opacity.", "info"); return; }
        if (!Ls.length) return;
        for (const L of Ls) L.opacity = v / 100;
        commit("Layer opacity", { merge: two, panel: false });
        renderPanel();
        return;
      }
      if (k === " ") { if (!spaceDown) { spaceDown = true; setCursor("grab"); } e.preventDefault(); return; }
      if (k === "\\") { e.preventDefault(); if (!e.repeat) setCompare(true, true); return; }
      if (k === "?") { e.preventDefault(); openHelp(); return; }
      if (k === "Escape") {
        // Handled Esc must say so (preventDefault), otherwise the shell takes it as "leave the editor".
        if (act) { e.preventDefault(); cancelAct(); } else if (S.crop) { e.preventDefault(); cancelCrop(); } else if (S.cut) { e.preventDefault(); setCut(null); } else if (S.maskEdit) { e.preventDefault(); setMaskEdit(null); } else if (S.pickSrc) { e.preventDefault(); S.pickSrc = false; renderPanel(); } else if (S.doc.selection && (S.tool === "select" || !S.sel)) { e.preventDefault(); deselect(); } else if (S.sel) { e.preventDefault(); select(null); }
        return;
      }
      if (k === "Enter" && S.crop) { e.preventDefault(); applyCrop(); return; }
      if (k === "Enter" && S.sel && !isMulti() && selLayer().type === "text" && S.tool !== "crop") { e.preventDefault(); startTextEdit(selLayer(), true); return; }
      if ((k === "Delete" || k === "Backspace") && !S.crop && !selEmpty(S.doc.selection)) { e.preventDefault(); deleteInSel(); return; }
      if ((k === "Delete" || k === "Backspace") && S.sel && !S.crop) { e.preventDefault(); deleteLayer(); return; }
      if (k.startsWith("Arrow") && S.sel && !S.crop) {
        const Ls = selLayers().filter((l) => !l.locked);
        if (!Ls.length) return;
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        for (const L of Ls) { if (k === "ArrowLeft") L.x -= d; if (k === "ArrowRight") L.x += d; if (k === "ArrowUp") L.y -= d; if (k === "ArrowDown") L.y += d; }
        commit(Ls.length > 1 ? "Nudge layers" : "Nudge layer", { panel: false, merge: true });
        syncPanelSoft();
        return;
      }
      if (k === "[" || k === "]") {
        const b = S.tool === "eraser" ? set.eraser : S.tool === "retouch" ? set.retouch : set.brush;
        b.size = clamp(Math.round(b.size * (k === "]" ? 1.2 : 1 / 1.2)) + (k === "]" ? 1 : 0), 1, 600);
        saveSettings();
        if (S.tab === "tool" && (S.tool === "brush" || S.tool === "eraser" || S.tool === "retouch")) renderPanel();
        requestDraw();
        return;
      }
      const km = k.length === 1 && KEY_MODES[k.toUpperCase()];
      if (km) { e.preventDefault(); setTool(km[0], false, false, km[1]); return; }
      const t = TOOL_BY_KEY[k.toUpperCase()];
      if (t && k.length === 1) { e.preventDefault(); setTool(t.id); }
    });
    let numKey = null;
    on(window, "keyup", (e) => {
      if (e.key === " " && spaceDown) { spaceDown = false; setCursor(); }
      if (e.key === "\\" && S.compareHold) setCompare(false);
    });
    on(window, "blur", () => { spaceDown = false; if (S.compareHold) setCompare(false); });
    // With the shell, pasted images arrive through ctx.acceptFiles (below); without it (a bare page) this listener takes them.
    const viaShell = Boolean(ctx && typeof ctx.acceptFiles === "function");
    on(window, "paste", (e) => {
      if (viaShell || !visible() || typing(e.target) || root.querySelector("dialog[open]")) return;
      const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter((f) => /^image\//.test(f.type));
      if (!files.length) return;
      e.preventDefault();
      openFiles(files.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `pasted-image${i ? `-${i + 1}` : ""}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }))), Boolean(S.doc), true);
    });
    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
    on(stage, "dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; stage.classList.add("is-over"); dropHint.hidden = !S.doc; });
    on(stage, "dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    on(stage, "dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) { stage.classList.remove("is-over"); dropHint.hidden = true; } });
    on(stage, "drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      stage.classList.remove("is-over");
      dropHint.hidden = true;
      const files = [...e.dataTransfer.files];
      if (files.length) openFiles(files, Boolean(S.doc), S.doc ? toD(...stagePt(e)) : false);
    });
    on(window, "pagehide", () => { saveNow(); });
    on(document, "visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });

    /* ---------------------------------------------------------- start */
    // Images dropped or pasted anywhere on the page (the shell routes them here): open, or add as layers when a document is open.
    // Files wait for start-up: one that landed while the last session was still being read would be mixed into it or saved over it.
    let boot = Promise.resolve();
    if (viaShell) ctx.acceptFiles((files) => { const go = () => { if (alive) openFiles([...files].filter(Boolean), Boolean(S.doc), true); }; boot.then(go, go); });
    readTheme();
    renderTabs();
    setTool("move");
    updateUndo();
    updateMeta();
    resizeStage();
    boot = (async () => {
      try { set = mergeSettings(DEFAULTS, await idbGet("kv", "settings")); } catch { /* defaults */ }
      if (!alive) return;
      if (ctx.file) { await openFiles([ctx.file], false); return; }
      await loadFonts();
      if (!alive) return;
      let ok = false;
      try { ok = await restore(); } catch { ok = false; }
      if (!ok && alive) { emptyEl.hidden = false; renderPanel(); }
    })();
    boot.then(() => idle(() => { if (alive) loadParts().catch(() => {}); }));

    /* Test hook (dev scripts only read it). */
    root.__oxiImageEditor = { S, V, sources, get docCanvas() { return docCanvas; }, thumbStats, emptySlots: () => emptySlots().map((l) => l.id), openStudio, exportBlob: (X) => exportBlob({ fmt: "png", q: 85, mode: "scale", scale: 100, strip: true, ...X }, null, null), detailInfo: () => ({ ready: Boolean(detail.canvas && !detail.stale), stale: detail.stale, running: detail.running, s: detail.s, rect: [detail.x, detail.y, detail.w, detail.h], ps, wanted: detailEligible() }), fxState: () => ({ draft: fxDraft, cache: fxCache }), zoomTo, commit, setTool, selIds, setSels, groupSelected, ungroupSelected, alignLayers, distributeLayers, applyCrop, setStraighten, setAspect, fitView, renderPanel, toS, toD, undo, redo, goHist, set: () => set, renderDocAt, srcRefs: () => srcRefs(S.doc), docToLayer, layerToDoc };

    return () => {
      alive = false;
      saveNow();
      toolsFit.destroy();
      closeMenu();
      clearTimeout(sideT); clearTimeout(saveT); clearTimeout(detail.timer); clearTimeout(thumbT);
      stopAnts();
      if (rafId) cancelAnimationFrame(rafId);
      for (const f of offs.splice(0)) { try { f(); } catch { /* already gone */ } }
      try { if (gfx) gfx.dropSource(); } catch { /* lost */ }
      root.remove();
    };
  };
})();
