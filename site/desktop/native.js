/* Oxibench · the page side of the desktop app (docs/desktop.md).
 *
 * boot.js loads this file only when window.OXI_NATIVE exists, which only the app sets. The website never requests it.
 * It adds to that object:
 *
 *   call(cmd, args, body)   one bridge call. Resolves the JSON answer, or { meta, bytes } for raw bytes. Rejects with
 *                           an Error that has code, hint and exit_code.
 *   on(type, fn)            an app event ("open", "drop", "menu", "batch", …). Returns a function that stops it.
 *   info                    promise of app.info: { version, os, tools: Set, vision, ml }
 *   grantOf(file)           the grant of a File that came from the disk, or null
 *   fileFrom(grant)         a File with the bytes of a grant
 *   pick(opts)              the native file dialog, as grants
 *   saveAs(data, name)      the native Save dialog. Resolves true when written, false when the person cancelled
 *   saveCopy / saveTo       the same for the editors: they answer with the grant
 *   client(wasm)            stand-in for the web client that runs on the native engine
 *   models                  the model store of the `oxi` command line
 *
 * Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || N.call) return;
  const root = document.documentElement;
  root.classList.add("is-native");
  if (N.os === "macos" || /Mac/.test(navigator.platform)) root.classList.add("is-mac");
  // Full screen hides the window's three buttons, so the header needs no room for them.
  const full = () => root.classList.toggle("is-full", window.innerHeight >= screen.height);
  full(); window.addEventListener("resize", full);
  try { localStorage.setItem("oxi-mode", "simple"); } catch { /* storage blocked */ } // the website's developer page is not part of the app
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "desktop/native.css";
  document.head.append(css);

  const MAC = N.os === "macos" || /Mac/.test(navigator.platform);
  const FOLDER_APP = MAC ? "Finder" : N.os === "windows" ? "Explorer" : "Files";
  N.REVEAL = `Show in ${FOLDER_APP}`;
  const shell = () => window.OXI_SHELL || null;
  const say = (msg, kind) => { const S = shell(); if (S) S.toast(msg, kind); };

  /* ------------------------------------------------------------------ calls and events */
  class OxiError extends Error {}
  async function call(cmd, args = {}, body) {
    let data = body;
    if (data instanceof Blob) data = await data.arrayBuffer(); // a custom scheme gets no Blob bodies in WebKit
    const res = await fetch(`/__native/${cmd}`, { method: "POST", headers: { "x-oxi-args": encodeURIComponent(JSON.stringify(args)) }, body: data });
    if (!res.ok) {
      let e = null;
      try { e = await res.json(); } catch { /* not an answer of the bridge */ }
      throw Object.assign(new OxiError((e && e.message) || `The app did not answer (${cmd}, ${res.status}).`), { code: (e && e.code) || "E-DESKTOP", hint: (e && e.hint) || null, exit_code: (e && e.exit_code) || 1 });
    }
    if (/json/.test(res.headers.get("content-type") || "") && !res.headers.has("x-oxi-meta")) return res.json();
    const meta = res.headers.get("x-oxi-meta");
    return { meta: meta ? JSON.parse(decodeURIComponent(meta)) : {}, bytes: await res.arrayBuffer() };
  }
  const handlers = new Map(); // type -> Set
  function on(type, fn) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
    return () => handlers.get(type).delete(fn);
  }
  window.addEventListener("oxi:native", (e) => {
    const d = e.detail || {};
    for (const fn of [...(handlers.get(d.type) || [])]) { try { fn(d, e); } catch (err) { console.error(err); } }
  });
  N.call = call;
  N.on = on;
  N.vision = N.vision == null ? MAC : Boolean(N.vision); // app.info has the last word, long before a tool is opened
  N.info = call("app.info").then((i) => {
    N.vision = Boolean(i.vision);
    return { ...i, tools: new Set(i.tools || []) };
  });
  N.info.catch(() => {});

  /* ------------------------------------------------------------------ files and their grants */
  const grants = new WeakMap(); // File -> grant
  let dropped = []; // grants of the newest drops: the browser makes those Files itself
  const extOf = (name) => { const m = /\.([a-z0-9]+)$/i.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; };
  const TYPES = {
    pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", bmp: "image/bmp",
    avif: "image/avif", heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff", ico: "image/x-icon",
    mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
    mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
    txt: "text/plain", md: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", html: "text/html", htm: "text/html", json: "application/json", xml: "text/xml",
    zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", rtf: "application/rtf", epub: "application/epub+zip",
    ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  };
  const same = (g, f) => g.name === f.name && g.size === f.size && Math.abs(g.mtime - f.lastModified) < 2000;
  N.grantOf = (file) => {
    if (!file) return null;
    let g = grants.get(file);
    if (!g && file.name) { g = dropped.find((d) => !d.dir && same(d, file)) || null; if (g) grants.set(file, g); }
    return g || null;
  };
  N.fileFrom = async (grant) => {
    const r = await call("file.read", { id: grant.id });
    const f = new File([r.bytes], grant.name, { type: TYPES[extOf(grant.name)] || "", lastModified: grant.mtime });
    grants.set(f, grant);
    remember([grant]); // a copy of the File (an input's list) is still known
    return f;
  };
  const remember = (list) => { dropped = [...list, ...dropped.filter((d) => !list.some((g) => g.id === d.id))].slice(0, 500); };
  async function filesFrom(list) {
    const out = [];
    for (const g of list) {
      if (g.dir) continue;
      try { out.push(await N.fileFrom(g)); } catch (e) { say(`${g.name} could not be opened. ${e.message}`, "err"); }
    }
    return out;
  }

  /** What an input's accept list means to the native dialog: file extensions, or [] for any file. */
  function extensionsOf(accept) {
    const F = window.OXI_FORMATS;
    const groups = { "image/*": ["image", "svg", "heic", "gif"], "video/*": ["video"], "audio/*": ["audio"], "font/*": ["font"] };
    const out = new Set();
    for (const part of String(accept || "").split(",")) {
      const p = part.trim().toLowerCase();
      if (!p) continue;
      if (p.startsWith(".")) { out.add(p.slice(1)); continue; }
      if (groups[p]) {
        for (const g of groups[p]) for (const x of (F && F.GROUPS[g] && F.GROUPS[g].exts) || []) out.add(x);
        const kind = p.slice(0, -1);
        for (const [x, t] of Object.entries(TYPES)) if (t.startsWith(kind)) out.add(x);
        continue;
      }
      let known = false;
      for (const [x, t] of Object.entries(TYPES)) if (t === p) { out.add(x); known = true; }
      if (!known && /\*/.test(p)) return [];
    }
    return [...out];
  }
  /** The native dialog. { multiple, accept | extensions, folder } → grants ([] when cancelled). */
  N.pick = async (o = {}) => (await call("file.pick", { multiple: Boolean(o.multiple), extensions: o.extensions || extensionsOf(o.accept), folder: Boolean(o.folder) })) || [];

  // Every file input of the site opens the native dialog, so each File carries its grant.
  let picking = false;
  async function pickInto(input) {
    if (picking || input.disabled) return;
    picking = true;
    try {
      const list = await N.pick({ multiple: input.multiple, accept: input.accept });
      const files = await filesFrom(list);
      if (!files.length) { input.dispatchEvent(new Event("cancel", { bubbles: true })); return; }
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (e) { say(e.message, "err"); } finally { picking = false; }
  }
  const plainClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function click() {
    if (this.type === "file") pickInto(this); else plainClick.call(this);
  };
  HTMLInputElement.prototype.showPicker = ((orig) => function showPicker() {
    if (this.type === "file") pickInto(this); else if (orig) orig.call(this);
  })(HTMLInputElement.prototype.showPicker);
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.type === "file") { e.preventDefault(); pickInto(t); return; }
    // Other sites open in the browser, not in the app's window.
    const a = t instanceof Element && t.closest("a[href]");
    if (a && /^https:$/.test(a.protocol) && a.origin !== location.origin) { e.preventDefault(); call("app.external", { url: a.href }).catch((err) => say(err.message, "err")); }
  }, true);

  /* ------------------------------------------------------------------ dropped, opened */
  let folderDrop = null;
  const station = () => (N.wb && root.dataset.mode === "simple" ? N.wb.station() : null); // Studio, Batch, Watch or Models on screen
  on("drop", (d) => {
    remember(d.files || []);
    if (station()) { folderDrop = null; if ((d.files || []).length) station().take(d.files); return; }
    folderDrop = (d.files || []).filter((g) => g.dir);
    if (folderDrop.length) setTimeout(() => { if (folderDrop.length) { const f = folderDrop; folderDrop = []; openFolder(f[0]); } }, 400); // no DOM drop came
  });
  window.addEventListener("drop", (e) => {
    if (station()) { e.preventDefault(); return; } // taken above, with its grants
    if (!folderDrop || !folderDrop.length) return;
    // The browser cannot read a folder: it goes to Batch, which can. (The shell leaves a prevented drop alone.)
    e.preventDefault();
    const f = folderDrop;
    folderDrop = [];
    openFolder(f[0]);
  }, true);
  function openFolder(grant) {
    N.wb.goTo("batch");
    N.batch.takeFolder(grant);
  }
  on("open", async (d) => {
    const list = d.files || [];
    const dir = list.find((g) => g.dir);
    const files = list.filter((g) => !g.dir);
    remember(files);
    if (files.length) { N.wb.goTo("studio"); N.wb.stations.studio.take(files); } else if (dir) openFolder(dir);
  });

  /* ------------------------------------------------------------------ saving */
  const where = (g) => (g.folder ? ` in ${g.folder}` : "");
  const reveal = (g) => call("file.reveal", { id: g.id }).catch((e) => say(e.message, "err"));
  N.where = where;
  N.reveal = reveal;
  let told = null; // the save the next message is about: { asked, grant, timer }
  /** The shell's toast asks here: the message of a tool or editor that just saved gets the real name, the folder and
   *  a Show in Finder button, instead of a second message. */
  N.dress = (msg, o) => {
    if (!told || !String(msg).includes(told.asked)) return msg;
    const { asked, grant, timer, quick } = told;
    told = null;
    clearTimeout(timer);
    for (const t of document.querySelectorAll(".sx-toast")) if (t.textContent.includes(N.REVEAL)) { const x = t.querySelector("[aria-label^=Dismiss], .sx-toast__x"); if (x) x.click(); } // the newest save is enough
    if (!o.action) o.action = { label: N.REVEAL, run: () => reveal(grant) };
    o.duration = Math.max(o.duration || 0, quick ? 4000 : 9000);
    return String(msg).replace(asked, `${grant.name}${where(grant)}`);
  };
  /** A file was written: say where, once. */
  function announce(asked, grant, size) {
    if (told) clearTimeout(told.timer);
    const text = `Saved ${asked}${size ? ` · ${shell() ? shell().fmtBytes(size) : ""}` : ""}`;
    told = { asked, grant, quick: !size, timer: setTimeout(() => say(text, { kind: "ok" }), 120) };
  }
  /** The Save dialog, for the editors. Resolves the grant, or null when cancelled. */
  N.saveCopy = async (data, name, near) => {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const g = await call("file.save-as", near ? { name, near } : { name }, blob);
    if (!g) return null;
    remember([g]);
    announce(name, g, blob.size);
    return g;
  };
  /** Write back to the file a grant stands for. Rejects with E-DESKTOP-CHANGED when it is not the one that was opened. */
  N.saveTo = async (grant, data, force) => {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const g = await call("file.save", { id: grant.id, mtime: force ? null : grant.mtime }, blob);
    remember([g]);
    announce(g.name, g, 0);
    return g;
  };
  /** Every download of the site. */
  N.saveAs = async (data, name) => {
    try { return Boolean(await N.saveCopy(data, name)); } catch (e) {
      say(`${name} was not saved. ${e.message}${e.hint ? ` ${e.hint}` : ""}`, "err");
      return false;
    }
  };

  /* ------------------------------------------------------------------ words: the app saves, a website downloads */
  const BUTTONS = [[/^Download again$/, "Save again…"], [/^Export and download$/, "Export…"], [/^Split and download$/, "Split and save…"], [/^Download$/, "Save…"], [/^Download (?!model)(.+)$/, "Save $1…"]];
  const SENTENCES = [[/\bCopy and Download\b/, "Copy and Save"], [/ · downloaded$/, " · saved"], [/ ?(PDF downloads|The first use downloads|Downloads) (about [\d.]+ MB the first time|the engine)\./, ""], [/\bThe file was downloaded\./, "The file was saved."], [/Download it as a file\./, "Save it as a file."], [/Download all saves/, "Save all writes"], [/copy or download\./, "copy or save."], [/Works offline after first use\./, "Works offline."], [/ in this tab\b/, " in the app"], [/ by your browser\b/, " by the app"]];
  const HINT = /ownload|after first use|in this tab|your browser/;
  const OWN_TEXT = ".wk, [contenteditable], textarea, pre, code, svg, table, .ed-sheet, .sx-files, script, style"; // the person's words stay as they are
  function reword(node) {
    const t = node.nodeValue;
    if (!HINT.test(t)) return;
    const at = node.parentElement;
    if (!at || at.closest(OWN_TEXT)) return;
    let to = t;
    for (const [a, b] of at.closest("button") ? BUTTONS : SENTENCES) to = to.replace(a, b);
    if (to !== t) node.nodeValue = to;
  }
  function rewordIn(n) {
    if (n.nodeType === 3) { reword(n); return; }
    if (n.nodeType !== 1 || !HINT.test(n.textContent)) return;
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) reword(w.currentNode);
  }
  new MutationObserver((list) => {
    for (const m of list) { if (m.type === "characterData") reword(m.target); else for (const n of m.addedNodes) rewordIn(n); }
  }).observe(root, { subtree: true, childList: true, characterData: true });

  /* ------------------------------------------------------------------ what saving over a file would lose */
  /** The entries of a ZIP: { names, text(name) }. Null when it is not one. */
  function openZip(u8) {
    const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let e = u8.length - 22;
    while (e >= 0 && e > u8.length - 65558 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0 || v.getUint32(e, true) !== 0x06054b50) return null;
    const at = new Map();
    let p = v.getUint32(e + 16, true);
    for (let i = v.getUint16(e + 10, true); i > 0 && p + 46 <= u8.length && v.getUint32(p, true) === 0x02014b50; i--) {
      const n = v.getUint16(p + 28, true);
      at.set(new TextDecoder().decode(u8.subarray(p + 46, p + 46 + n)), { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), head: v.getUint32(p + 42, true) });
      p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    return {
      names: [...at.keys()].filter((n) => !n.endsWith("/")),
      async text(name) {
        const f = at.get(name);
        if (!f) return "";
        const s = f.head + 30 + v.getUint16(f.head + 26, true) + v.getUint16(f.head + 28, true);
        const raw = u8.subarray(s, s + f.size);
        if (!f.method) return new TextDecoder().decode(raw);
        return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      },
    };
  }
  const elsewhere = (name) => `${name} was made in another app and may hold more than this editor keeps, so this is saved as a new file.`;
  const drops = (name, what) => `${name} has ${what} that this editor does not keep, so this is saved as a new file.`;
  const only = (names, list) => names.every((n) => list.some((r) => (typeof r === "string" ? r === n : r.test(n))));
  const DOCX = ["[Content_Types].xml", "_rels/.rels", /^docProps\/(core|app)\.xml$/, /^word\/(document|styles|settings|numbering|footnotes|header\d*|footer\d*)\.xml$/, /^word\/_rels\//, /^word\/media\//];
  const XLSX = ["[Content_Types].xml", "_rels/.rels", /^docProps\//, /^xl\/(workbook|styles|sharedStrings|calcChain|metadata)\.xml$/, "xl/_rels/workbook.xml.rels", /^xl\/theme\//, /^xl\/worksheets\/(_rels\/)?[^/]+$/, /^xl\/(charts|drawings|pivotCache|pivotTables|threadedComments|persons)\//, /^xl\/comments[^/]*$/, /^xl\/printerSettings\//];
  const LOSS = {
    async docx(u8, name) {
      const z = openZip(u8);
      return z && only(z.names, DOCX) && /<Application>Oxibench</.test(await z.text("docProps/app.xml")) ? "" : elsewhere(name);
    },
    async odt(u8, name) {
      const z = openZip(u8);
      return z && only(z.names, ["mimetype", "content.xml", "styles.xml", "meta.xml", "META-INF/manifest.xml", /^Pictures\//]) && /<meta:generator>Oxibench/.test(await z.text("meta.xml")) ? "" : elsewhere(name);
    },
    async epub(u8, name) {
      const z = openZip(u8);
      return z && /urn:oxibench:/.test(await z.text("OEBPS/content.opf")) ? "" : elsewhere(name);
    },
    rtf: (u8, name) => (/^\{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1\s+\{\\fonttbl\{\\f0\\fnil Calibri;\}/.test(new TextDecoder("latin1").decode(u8.subarray(0, 200))) ? "" : elsewhere(name)),
    html: (u8, name) => (/header\.oxi-header, footer\.oxi-footer/.test(new TextDecoder().decode(u8.subarray(0, 20000))) ? "" : elsewhere(name)),
    async xlsx(u8, name) {
      const z = openZip(u8);
      if (!z) return elsewhere(name);
      if (z.names.some((n) => /vbaProject/.test(n))) return drops(name, "macros");
      if (z.names.some((n) => /^xl\/tables\//.test(n))) return drops(name, "Excel tables");
      if (z.names.some((n) => /^xl\/media\//.test(n))) return drops(name, "pictures");
      if (!only(z.names, XLSX)) return elsewhere(name);
      for (const n of z.names) {
        if (/^xl\/worksheets\/[^/]+\.xml$/.test(n)) {
          const x = (await z.text(n)).replace(/<sheetData>[\s\S]*<\/sheetData>/, "");
          const hit = [["<hyperlinks", "links"], ["<sheetProtection", "sheet protection"], ["<headerFooter", "page headers"], ["<pageSetup", "print settings"], ["<rowBreaks", "page breaks"], ["<colBreaks", "page breaks"], ["sparklineGroup", "sparklines"], ["<oleObjects", "embedded files"], ["<controls", "form controls"]].find(([t]) => x.includes(t));
          if (hit) return drops(name, hit[1]);
        } else if (/^xl\/drawings\/[^/]+\.xml$/.test(n)) {
          if (/<xdr:(sp|cxnSp|grpSp|pic)\b/.test(await z.text(n))) return drops(name, "shapes");
        } else if (n === "xl/sharedStrings.xml" && /<r>/.test(await z.text(n))) return drops(name, "cells with mixed formatting");
        else if (n === "xl/workbook.xml" && /<workbookProtection/.test(await z.text(n))) return drops(name, "workbook protection");
      }
      return "";
    },
    async ods(u8, name) {
      const z = openZip(u8);
      return z && /<meta:generator>Oxibench spreadsheet editor/.test(await z.text("meta.xml")) ? "" : elsewhere(name);
    },
    json: (u8, name) => `${name} may hold nested data that a sheet cannot, so this is saved as a new file.`,
    async pdf(u8, name) {
      const doc = await window.OXI_PDF_CORE._internal.openDoc(u8);
      const s = new TextDecoder("latin1").decode(u8);
      const root = doc.catalog();
      const form = root && doc.resolve ? doc.resolve(root.get("AcroForm")) : null;
      const flags = form && form.get ? doc.resolve(form.get("SigFlags")) : null;
      return /\/ByteRange\s*\[/.test(s) || (typeof flags === "number" && flags & 1) ? `${name} is signed and saving over it would break the signature, so this is saved as a new file.` : "";
    },
    png(u8, name) {
      if (u8[24] === 16) return drops(name, "16-bit colour");
      return /acTL/.test(new TextDecoder("latin1").decode(u8.subarray(0, 4096))) ? drops(name, "an animation") : "";
    },
  };
  LOSS.htm = LOSS.html;
  /** "" when an editor can write this file again without losing anything in it, else one sentence that says why not. */
  N.lossOf = async (file) => {
    const check = LOSS[extOf(file.name)];
    if (!check) return "";
    try { return await check(new Uint8Array(await file.arrayBuffer()), file.name); } catch { return elsewhere(file.name); }
  };

  /* ------------------------------------------------------------------ menus, unsaved work, closing */
  const frame = () => (window.OXI_EDFRAME && window.OXI_EDFRAME.current ? window.OXI_EDFRAME.current() : null);
  const saveResult = () => {
    const b = [...document.querySelectorAll(".sx-nextbtn--dl, .sx-res .btn--primary, .cv-res .btn--primary")].find((x) => x.getClientRects().length && !x.disabled);
    if (b) b.click(); else say("There is nothing to save yet.", "info");
  };
  const MENU = {
    ...Object.fromEntries(["studio", "batch", "watch", "models", "tools"].map((id) => [id, () => N.wb.goTo(id)])),
    dev: () => N.wb.toggleDev(),
    run: () => N.wb.run(),
    open: async () => {
      if (station()) { if (station().open) station().open(); return; }
      const f = frame();
      if (f && f.open) { f.open.click(); return; }
      const files = await filesFrom(await N.pick({ multiple: true }));
      if (files.length) { shell().setMode("simple", { silent: true }); shell().routeFiles(files); }
    },
    save: () => { const f = frame(), w = station(); if (w) { if (w.save) w.save(); } else if (f) f.saveNow(); else saveResult(); },
    "save-as": () => { const f = frame(); if (station()) MENU.save(); else if (f) f.saveAsNow(); else saveResult(); },
    export: () => { const f = frame(); if (station()) MENU.save(); else if (!f) saveResult(); else if (!f.exportBtn.disabled) f.exportBtn.click(); },
    new: () => { const f = frame(); if (f && f.newDoc && !f.newDoc.disabled) f.newDoc.click(); else if (!f) N.wb.goTo("studio"); },
    theme: () => shell().toggleTheme(),
    shortcuts: () => { const f = frame(); if (f && f.help) f.help.click(); else shell().showShortcuts(); },
    find: () => (frame() || root.dataset.mode !== "simple" ? false : (window.OXI_PALETTE && window.OXI_PALETTE.open(), true)), // an editor has its own Find: the app sends it the key
  };
  on("menu", (d, e) => {
    const run = MENU[d.id];
    if (!run || !shell()) return;
    if (document.querySelector("dialog[open]")) { if (d.id !== "find") e.preventDefault(); return; } // answer the question on screen first
    const r = run();
    if (r === false) return;
    e.preventDefault();
    if (r && r.catch) r.catch((err) => say(err.message, "err"));
  });
  let dirty = false;
  const isDirty = () => { const S = shell(); return Boolean((S && S.unsaved && S.unsaved()) || (N.batch && N.batch.running())); };
  function tellDirty() {
    const now = isDirty();
    if (now === dirty) return Promise.resolve();
    dirty = now;
    return call("app.dirty", { dirty: now }).catch(() => { dirty = !now; });
  }
  N.tellDirty = tellDirty;
  setInterval(tellDirty, 400);
  on("closing", async () => {
    const go = () => { dirty = false; call("app.close").catch((e) => say(e.message, "err")); };
    if (N.batch && N.batch.running() && !(await N.batch.askStop())) return;
    const S = shell();
    if (!S || !S.beforeLeaving(go)) go();
  });

  /* ------------------------------------------------------------------ the engine */
  const concat = (parts) => {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0;
    for (const p of parts) { all.set(p instanceof Uint8Array ? p : new Uint8Array(p), at); at += p.byteLength; }
    return all;
  };
  const runs = new Map(); // run id -> { seen, onEvent, over }
  on("engine", (d) => {
    const r = runs.get(d.run);
    if (!r || !r.onEvent) return;
    if (d.event.event !== "progress") r.seen++;
    r.onEvent(d.event);
  });
  const cancelled = () => Object.assign(new OxiError("the run was cancelled"), { code: "E-CANCELLED", hint: null, exit_code: 130 });
  /** The files of a job as the bridge takes them: a File from the disk by its grant, anything else by its bytes. */
  function pack(files) {
    const list = [], body = [];
    for (const f of files) {
      if (f.id) { list.push({ id: f.id }); continue; }
      list.push({ name: f.name, bytes: f.data.byteLength });
      body.push(f.data);
    }
    return { list, body };
  }
  function run(given, files, opts = {}) {
    const { timeout: _none, ...job } = given; // the app's engine has no time limit, and there is Cancel
    const id = crypto.randomUUID();
    const r = { seen: 0, onEvent: opts.onEvent || null };
    runs.set(id, r);
    let stop = false, giveUp;
    const left = new Promise((_, no) => { giveUp = no; });
    const work = (async () => {
      try {
        const { list, body } = pack(files);
        const args = { run: id, files: list };
        const text = JSON.stringify(job);
        if (text.length > 4000) { const b = new TextEncoder().encode(text); args.job_bytes = b.length; body.unshift(b); } else args.job = job; // headers have a size limit
        const { meta, bytes } = await call("engine.run", args, concat(body));
        if (stop) throw cancelled();
        const res = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 0, meta.json)));
        if (r.onEvent) for (const ev of (res.events || []).slice(r.seen)) r.onEvent(ev);
        let at = meta.json;
        for (const o of res.outputs || []) { o.data = bytes.slice(at, at + o.size); at += o.size; }
        return res;
      } catch (e) { throw stop ? cancelled() : e; } finally { runs.delete(id); }
    })();
    // A cancelled run answers at once; the engine stops behind it at its next step.
    const result = Promise.race([work, left]);
    left.catch(() => {});
    work.catch(() => {});
    return { id, result, cancel() { stop = true; r.onEvent = null; giveUp(cancelled()); call("engine.cancel", { run: id }).catch(() => {}); } };
  }
  N.run = run;
  N.explain = (job, files) => { const { list, body } = pack(files); return call("engine.explain", { job, files: list }, concat(body)); };
  const stepsOf = (job) => ((job && job.pipeline && job.pipeline.steps) || []).map((s) => s.tool);
  /** The web client's interface on the native engine. web(): the wasm client, for a tool the app does not have. */
  class NativeClient {
    constructor(info, web) { this.info = info; this.web = web; this.live = new Set(); }
    init() { return Promise.resolve(this.info); }
    has(job) { return stepsOf(job).every((t) => this.info.tools.has(t)); }
    run(job, files, opts = {}) {
      if (this.has(job) || !this.web) {
        const h = run(job, files, opts);
        this.live.add(h);
        const drop = () => this.live.delete(h);
        h.result.then(drop, drop);
        return h;
      }
      let handle = null, stop = false;
      const module = opts.module === "native" ? undefined : opts.module;
      return {
        id: 0,
        result: this.web().then(({ client }) => { if (stop) throw cancelled(); handle = client.run(job, files, { ...opts, module }); return handle.result; }),
        cancel() { stop = true; if (handle) handle.cancel(); },
      };
    }
    async probe(file) {
      const r = await call("engine.probe", { file: { name: file.name, bytes: file.data.byteLength } }, file.data);
      return { ...r, data: file.data };
    }
    tools() { return call("engine.tools"); }
    explain(job, files) { return N.explain(job, files); }
    // The engine finds the installed models by itself.
    async installModel(path) { return { path }; }
    async removeModel() { return { removed: false }; }
    async listModels() { return (await N.models.files()).filter((f) => good(f)).map((f) => ({ path: f.path, bytes: f.bytes })); }
    /** A client of its own: ending it cancels only its runs. */
    session() { return new NativeClient(this.info, this.web); }
    terminate() { for (const h of [...this.live]) h.cancel(); this.live.clear(); }
  }
  N.client = async (web) => {
    const info = await N.info;
    return { client: new NativeClient(info, web), info, OxiWasmError: OxiError };
  };
  /** The engine manifest as the tool pages read it, with the native engine as the first choice. */
  N.manifest = async (m) => {
    const info = await N.info;
    const reads = new Set(), writes = new Set(), routes = {};
    for (const mod of m.modules) {
      for (const f of mod.reads || []) reads.add(f);
      for (const f of mod.writes || []) writes.add(f);
      for (const [from, list] of Object.entries(mod.routes || {})) {
        const have = (routes[from] = routes[from] || new Map());
        for (const raw of list) { const to = raw.replace(/^~/, ""); if (!raw.startsWith("~") || !have.has(to)) have.set(to, raw); }
      }
    }
    const native = { name: "native", js: "", wasm: "native", bytes: 0, gzip_bytes: 0, tools: [...info.tools], reads: [...reads], writes: [...writes],
      routes: Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, [...v.values()]])) };
    return { ...m, modules: [native, ...m.modules] };
  };

  /* ------------------------------------------------------------------ models: the store of `oxi models` */
  let listed = null;
  const loading = new Map(); // native id -> { loaded, total }
  async function modelList() {
    if (!listed) { listed = call("models.list").then((r) => r.models || []); listed.catch(() => { listed = null; }); }
    return listed;
  }
  on("model", (d) => {
    listed = null;
    if (d.state === "downloading") loading.set(d.id, { loaded: d.loaded || 0, total: d.total || 0 }); else loading.delete(d.id);
  });
  window.addEventListener("focus", () => { listed = null; }); // `oxi models download` may have run meanwhile
  const good = (f) => f.state === "ok" || f.state === "installed"; // a model is "installed", its files are "ok"
  const pathsOf = (model) => model.files.map((f) => f.path);
  async function owner(model) {
    const want = pathsOf(model);
    return (await modelList()).find((m) => m.files.some((f) => want.includes(f.path))) || null;
  }
  const stopErr = () => Object.assign(new Error("Cancelled."), { code: "E-CANCELLED", hint: null });
  N.models = {
    list: modelList,
    refresh() { listed = null; return modelList(); },
    async files() { return (await modelList()).flatMap((m) => m.files); },
    async installed(model) {
      const m = await owner(model).catch(() => null);
      return Boolean(m) && pathsOf(model).every((p) => m.files.some((f) => f.path === p && good(f)));
    },
    async have(model) {
      const m = await owner(model).catch(() => null);
      return m ? m.files.filter((f) => good(f)).reduce((n, f) => n + f.bytes, 0) : 0;
    },
    /** Download the model these files belong to. report(loaded, total). */
    async download(model, { signal, report }) {
      const m = await owner(model);
      if (!m) throw Object.assign(new Error("The app does not know this model."), { code: "E-ML-MODEL-MISSING", hint: null });
      await new Promise((resolve, reject) => {
        const done = (fn, v) => { off(); signal.removeEventListener("abort", stop); fn(v); };
        const off = on("model", (d) => {
          if (d.id !== m.id) return;
          if (d.state === "downloading") report(d.loaded || 0, d.total || m.bytes);
          else if (d.state === "installed") done(resolve);
          else if (d.state === "cancelled") done(reject, stopErr());
          else if (d.state === "failed") done(reject, Object.assign(new Error((d.error && d.error.message) || "The download failed."), { code: (d.error && d.error.code) || "E-ML-DOWNLOAD", hint: (d.error && d.error.hint) || null }));
        });
        const stop = () => { call("models.cancel", { id: m.id }).catch(() => {}); done(reject, stopErr()); };
        if (signal.aborted) { stop(); return; }
        signal.addEventListener("abort", stop, { once: true });
        call("models.download", { id: m.id, accept: true }).catch((e) => done(reject, e));
      });
      listed = null;
    },
    async remove(model) { const m = await owner(model); if (m) await call("models.remove", { id: m.id }); listed = null; },
  };

  /* ------------------------------------------------------------------ Apple Vision (macOS): no model to download */
  const PHOTO = "image/*,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff,.heic";
  const LANGS = { key: "languages", label: "Language", type: "select", def: "", choices: [["", "Detect automatically"], ["en-US", "English"], ["ar-SA", "Arabic"], ["zh-Hans", "Chinese (simplified)"], ["zh-Hant", "Chinese (traditional)"], ["fr-FR", "French"], ["de-DE", "German"], ["it-IT", "Italian"], ["ja-JP", "Japanese"], ["ko-KR", "Korean"], ["pt-BR", "Portuguese"], ["ru-RU", "Russian"], ["es-ES", "Spanish"], ["th-TH", "Thai"], ["uk-UA", "Ukrainian"], ["vi-VN", "Vietnamese"]] };
  const lang = (v) => (v.languages ? { languages: v.languages } : {});
  const VISION = {
    "ocr-pdf": {
      accept: ".pdf,application/pdf", tools: ["apple.ocr-pdf"], label: "Make searchable", outFmt: "pdf", help: "Reads the text with Apple Vision, on this Mac.",
      opts: [LANGS, { key: "dpi", label: "Recognition resolution", type: "select", def: "200", choices: [["150", "150 DPI (faster)"], ["200", "200 DPI"], ["300", "300 DPI (small print)"]] }],
      job: (v) => ({ pipeline: { steps: [{ tool: "apple.ocr-pdf", opts: { ...lang(v), dpi: Number(v.dpi) } }] } }),
    },
    "ocr-doc": {
      accept: PHOTO, tools: ["apple.ocr"], label: "Recognize text", render: "ocr-text", sample: "text-png", help: "Reads the text with Apple Vision, on this Mac.",
      opts: [LANGS],
      job: (v) => ({ pipeline: { steps: [{ tool: "apple.ocr", opts: lang(v) }] } }),
    },
    lift: {
      accept: PHOTO, tools: ["apple.remove-bg"], outFmt: "png", label: "Remove background", preview: true, help: "Finds the subject with Apple Vision, on this Mac.",
      opts: [{ key: "edge", label: "Edges", type: "select", def: "soft", choices: [["soft", "Soft (keeps hair and fur)"], ["hard", "Hard cut-out"]] }],
      job: (v) => ({ format: "png", pipeline: { steps: [{ tool: "apple.remove-bg", opts: v.edge === "hard" ? { threshold: 0.5 } : {} }] } }),
    },
    deskew: {
      accept: PHOTO, tools: ["apple.deskew"], outFmt: "png", label: "Straighten", preview: true, sample: "text-png",
      opts: [{ key: "enhance", label: "Clean up contrast", type: "check", def: true }],
      job: (v) => ({ format: "png", pipeline: { steps: [{ tool: "apple.deskew", opts: v.enhance ? { enhance: true } : {} }] } }),
    },
    barcode: {
      accept: PHOTO, multiple: true, tools: ["apple.barcode"], render: "inspect", label: "Read codes",
      job: () => ({ pipeline: { steps: [{ tool: "apple.barcode" }] } }),
    },
  };
  N.visionSpec = (mode) => (N.vision && VISION[mode]) || null;
  N.VISION = VISION;

  /* ------------------------------------------------------------------ start */
  // The app opens on the station used last; the website's home page is its tool list.
  if (!location.hash) { let last = null; try { last = localStorage.getItem("oxi.station"); } catch { /* storage blocked */ } history.replaceState(null, "", last === "tools" ? "#/tools" : `#/${/^(batch|watch|models)$/.test(last) ? last : "studio"}`); }
  // The page is up when the shell is: files opened with the app follow as events.
  window.addEventListener("DOMContentLoaded", () => {
    const tab = document.querySelector(".nav-local");
    if (tab) tab.title = "Every tool runs on this computer. Nothing is uploaded.";
    N.wb.header();
    const ready = () => (shell() ? call("app.ready").catch(() => {}) : setTimeout(ready, 50));
    ready();
  });
})();
