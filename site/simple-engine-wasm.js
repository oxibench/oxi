/* Oxibench Simple mode · the Rust engine in this browser tab.
 *
 * E.wasm  runs the "wasm:*" tools (PDF compress / protect / unlock / to SVG / to Word /
 *         strip, Office to PDF and Markdown, Excel to CSV, tar, 7z, Zstandard, age)
 *         through OxiClient (crates/oxi-wasm) in a Web Worker.
 * E.ml    runs the local-ML tools (OCR, background removal) through the engine's ML
 *         module, with model files the user adds once (kept in OPFS or IndexedDB).
 *
 * Nothing is downloaded until a tool is opened: then only engine/manifest.json
 * (a few KB). The engine module itself loads when the user presses Run, and the
 * tool says how big that download is first. Files never leave the tab.
 * Pure vanilla JS, no innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const ENGINE_DIR = "engine/";
  const engineUrl = (p) => new URL(ENGINE_DIR + p, document.baseURI).href;

  /* ------------------------------------------------ manifest & module choice */
  let manifestP = null;
  function loadManifest() {
    if (!manifestP) {
      manifestP = fetch(engineUrl("manifest.json"), { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error(`engine/manifest.json: HTTP ${r.status}`);
          return r.json();
        })
        .then((m) => {
          if (!m || !Array.isArray(m.modules)) throw new Error("engine/manifest.json is not an engine manifest");
          return m;
        });
      manifestP.catch(() => { manifestP = null; });
    }
    return manifestP;
  }

  const MULTI_EXT = [[".tar.gz", "tgz"], [".tar.zst", "tzst"], [".tar.xz", "txz"], [".tar.bz2", "tbz2"]];
  function formatOf(manifest, name) {
    const n = String(name || "").toLowerCase();
    for (const [ext, fmt] of MULTI_EXT) if (n.endsWith(ext)) return fmt;
    const dot = n.lastIndexOf(".");
    if (dot < 0) return null;
    const ext = n.slice(dot + 1);
    for (const [fmt, exts] of Object.entries(manifest.formats || {})) if (exts.includes(ext)) return fmt;
    return null;
  }

  /** The module the worker will most likely pick, mirroring crates/oxi-wasm/js/src/select.ts:
   *  modules that have every named tool (or read every input format), write the target,
   *  base modules before secondary ones, smallest first, `all` last. */
  function pickModule(manifest, { tools = [], inFmts = [], outFmt = null }) {
    const ok = manifest.modules.filter((m) =>
      tools.every((t) => (m.tools || []).includes(t)) &&
      (tools.length > 0 || inFmts.every((f) => f && (m.reads || []).includes(f))) &&
      (!outFmt || (m.writes || []).includes(outFmt)));
    ok.sort((a, b) => (a.name === "all") - (b.name === "all") || Boolean(a.secondary) - Boolean(b.secondary) || (a.gzip_bytes || a.bytes) - (b.gzip_bytes || b.bytes));
    return ok[0] || null;
  }

  const CACHED_KEY = "oxi-engine-fetched";
  function fetchedBefore() {
    try { return new Set(JSON.parse(localStorage.getItem(CACHED_KEY) || "[]")); } catch { return new Set(); }
  }
  function markFetched(name) {
    if (!name) return;
    try {
      const s = fetchedBefore();
      s.add(name);
      localStorage.setItem(CACHED_KEY, JSON.stringify([...s]));
    } catch { /* storage blocked */ }
  }
  const loadedThisSession = new Set();

  /* ------------------------------------------------ cross-origin isolation fallback
   * Hosts with _headers (Cloudflare Pages) send COOP/COEP themselves. Elsewhere (GitHub
   * Pages) coi-sw.js adds them from the next page load on. Until then the client cancels
   * by restarting its worker, which works the same, only slower. */
  function registerIsolation() {
    try {
      if (window.crossOriginIsolated || !window.isSecureContext || !("serviceWorker" in navigator)) return;
      navigator.serviceWorker.register(new URL("coi-sw.js", document.baseURI), { scope: "./" }).catch(() => {});
    } catch { /* not available */ }
  }

  /* ------------------------------------------------ the client (one per page) */
  let clientP = null;
  const fetchListeners = new Set();
  function getClient() {
    if (!clientP) {
      clientP = (async () => {
        const mod = await import(engineUrl("js/client.js"));
        const client = new mod.OxiClient({
          baseUrl: engineUrl(""),
          createWorker: () => {
            const w = new Worker(new URL("engine-worker.js", document.baseURI), { type: "module", name: "oxi-engine" });
            w.addEventListener("message", (e) => {
              const d = e.data;
              if (d && d.oxi_fetch) for (const fn of fetchListeners) fn(d.oxi_fetch);
            });
            return w;
          },
        });
        const info = await client.init();
        return { client, info, OxiWasmError: mod.OxiWasmError };
      })();
      clientP.catch(() => { clientP = null; });
    }
    return clientP;
  }

  /* ------------------------------------------------ helpers */
  const MIME = {
    pdf: "application/pdf", svg: "image/svg+xml", png: "image/png", jpeg: "image/jpeg", webp: "image/webp",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    markdown: "text/markdown", csv: "text/csv", txt: "text/plain", json: "application/json",
    zip: "application/zip", tar: "application/x-tar", tgz: "application/gzip", gz: "application/gzip",
    zstd: "application/zstd", "7z": "application/x-7z-compressed", age: "application/octet-stream",
  };
  const stemOf = (name) => String(name || "file").replace(/\.(tar\.(gz|zst|xz|bz2)|[^.]+)$/i, "") || "file";
  // Engine hints are written for the CLI; say the same thing for this page.
  const webHint = (h) => (h ? String(h)
    .replace(/pass --password,? or set OXI_PASSWORD/i, "check the password field above")
    .replace(/oxi models download ([\w-]+)(?: --accept-licence)?/i, "add the $1 model above") : null);
  const errInfo = (e) => ({
    code: (e && e.code) || "E-BROWSER",
    message: (e && e.message) || String(e),
    hint: webHint(e && e.hint),
  });
  function shellQuote(s) {
    return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`;
  }

  async function sha256Hex(buf) {
    const h = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /* ------------------------------------------------ tool specs
   * job(v, files) returns the job JSON (docs/engine-api.md §3); tools/outFmt describe it
   * for the size estimate. opts: UI fields. password: "new" | "open" | "age". */
  const PDF_IN = ".pdf,application/pdf";
  const SPECS = {
    "pdf-compress": {
      accept: PDF_IN, multiple: true, tools: ["pdf.compress"],
      opts: [
        { key: "quality", label: "Image quality", type: "range", min: 10, max: 100, def: 75 },
        { key: "max_dpi", label: "Downsample images above (DPI)", type: "select", def: "150", choices: [["300", "300 (print)"], ["150", "150 (screen)"], ["96", "96 (smallest)"]] },
      ],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.compress", opts: { quality: Number(v.quality), max_dpi: Number(v.max_dpi) } }] } }),
    },
    "pdf-protect": {
      accept: PDF_IN, multiple: true, tools: ["pdf.protect"], password: "new",
      opts: [
        { key: "no_print", label: "Forbid printing", type: "check" },
        { key: "no_copy", label: "Forbid copying text", type: "check" },
        { key: "no_modify", label: "Forbid editing", type: "check" },
      ],
      job: (v) => {
        const opts = { user_password: v.password };
        for (const k of ["no_print", "no_copy", "no_modify"]) if (v[k]) opts[k] = true;
        return { pipeline: { steps: [{ tool: "pdf.protect", opts }] } };
      },
    },
    "pdf-unlock": {
      accept: PDF_IN, multiple: true, tools: ["pdf.unlock"], password: "open",
      job: (v) => ({ password: v.password, pipeline: { steps: [{ tool: "pdf.unlock" }] } }),
    },
    "pdf-to-svg": {
      accept: PDF_IN, tools: ["pdf.to-svg"], fonts: true,
      opts: [{ key: "pages", label: "Pages (blank = all, e.g. 1-3,7)", type: "text", def: "" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.to-svg", opts: v.pages.trim() ? { pages: v.pages.trim() } : {} }] } }),
    },
    "pdf-to-word": {
      accept: PDF_IN, multiple: true, inFmt: "pdf", outFmt: "docx",
      job: () => ({ format: "docx" }),
    },
    "pdf-strip": {
      accept: PDF_IN, multiple: true, tools: ["pdf.strip"],
      opts: [{ key: "keep_metadata", label: "Keep title and author (only remove scripts, attachments, thumbnails)", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.strip", opts: v.keep_metadata ? { keep_metadata: true } : {} }] } }),
    },
    "docx-to-pdf": {
      accept: ".docx,.odt,.rtf,.epub,.html,.htm", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "md-to-pdf": {
      accept: ".md,.markdown,.txt", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "docx-to-md": {
      accept: ".docx,.odt,.rtf,.epub,.html,.htm", multiple: true, outFmt: "markdown",
      job: () => ({ format: "markdown" }),
    },
    "pptx-to-pdf": {
      accept: ".pptx,.odp", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "xlsx-to-csv": {
      accept: ".xlsx,.ods,.tsv", multiple: true, outFmt: "csv",
      job: () => ({ format: "csv" }),
    },
    "tar-create": {
      multiple: true, tools: ["archive.create"], minFiles: 1,
      opts: [{ key: "format", label: "Archive", type: "select", def: "tgz", choices: [["tgz", ".tar.gz"], ["tar", ".tar"], ["tzst", ".tar.zst"], ["txz", ".tar.xz"], ["tbz2", ".tar.bz2"], ["7z", ".7z"]] }],
      job: (v) => ({ pipeline: { steps: [{ tool: "archive.create", opts: { format: v.format } }] } }),
    },
    "7z-extract": {
      accept: ".7z,.zip,.tar,.tgz,.gz,.zst,.tzst,.xz,.txz,.bz2,.tbz2,.tbz", tools: ["archive.extract"],
      job: () => ({ pipeline: { steps: [{ tool: "archive.extract", opts: { skip_unsafe: true } }] } }),
    },
    "zstd-compress": {
      multiple: true, tools: ["archive.create"],
      opts: [{ key: "level", label: "Level (0 fastest, 9 smallest)", type: "range", min: 0, max: 9, def: 6 }],
      job: (v) => ({ pipeline: { steps: [{ tool: "archive.create", opts: { format: "zstd", level: Number(v.level) } }] } }),
    },
    "age-encrypt": {
      multiple: true, tools: ["crypto.encrypt"], password: "age",
      job: (v) => {
        if (v.mode === "decrypt") return { password: v.password, pipeline: { steps: [{ tool: "crypto.decrypt" }] } };
        const recipients = v.recipients.split(/\s+/).map((s) => s.trim()).filter(Boolean);
        const opts = {};
        if (v.armor) opts.armor = true;
        if (recipients.length) opts.recipients = recipients;
        const job = { pipeline: { steps: [{ tool: "crypto.encrypt", opts }] } };
        if (!recipients.length) job.password = v.password;
        return job;
      },
    },
  };

  /* ------------------------------------------------ models (MODELS.md) */
  const MODELS = {
    "u2netp": {
      title: "U²-Net small (u2netp)", licence: "Apache-2.0", needsAccept: false,
      // Checked 2026-12-14: GitHub release downloads send no Access-Control-Allow-Origin.
      cors: false,
      files: [{ path: "matting/u2netp.onnx", bytes: 4574861, sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8", url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx" }],
    },
    "ocrs-en": {
      title: "ocrs English OCR (detection + recognition)", licence: "CC-BY-SA-4.0", needsAccept: true,
      // Checked 2026-12-14: the S3 bucket sends no Access-Control-Allow-Origin.
      cors: false,
      files: [
        { path: "ocr/text-detection.onnx", bytes: 2499479, sha256: "a917b23dbd9524b465df7e922641b3ff2981623df4ded5a0234004ef2fee7cfe", url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx" },
        { path: "ocr/text-recognition.onnx", bytes: 9713177, sha256: "86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5", url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx" },
      ],
    },
  };

  /* Model bytes live in the Origin Private File System, or IndexedDB where OPFS
   * cannot be written from a page (no createWritable). Keys are the MODELS.md paths. */
  const modelStore = (() => {
    const flat = (p) => p.replace(/\//g, "__");
    let backend = null;
    async function opfsDir() {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle("oxi-models", { create: true });
    }
    let dbP = null;
    function db() {
      if (!dbP) {
        dbP = new Promise((resolve, reject) => {
          const req = indexedDB.open("oxi-models", 1);
          req.onupgradeneeded = () => req.result.createObjectStore("files");
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        dbP.catch(() => { dbP = null; });
      }
      return dbP;
    }
    async function idb(mode, fn) {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction("files", mode);
        const req = fn(tx.objectStore("files"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    async function pick() {
      if (backend) return backend;
      try {
        if (navigator.storage && navigator.storage.getDirectory && window.FileSystemFileHandle && "createWritable" in FileSystemFileHandle.prototype) {
          await opfsDir();
          backend = "opfs";
          return backend;
        }
      } catch { /* fall through */ }
      backend = "idb";
      return backend;
    }
    return {
      async kind() { return pick(); },
      async size(path) {
        try {
          if ((await pick()) === "opfs") {
            const fh = await (await opfsDir()).getFileHandle(flat(path));
            return (await fh.getFile()).size;
          }
          const v = await idb("readonly", (s) => s.get(path));
          return v ? v.byteLength : -1;
        } catch { return -1; }
      },
      async get(path) {
        if ((await pick()) === "opfs") {
          const fh = await (await opfsDir()).getFileHandle(flat(path));
          return (await fh.getFile()).arrayBuffer();
        }
        const v = await idb("readonly", (s) => s.get(path));
        if (!v) throw new Error(`${path} is not stored`);
        return v;
      },
      async put(path, buf) {
        try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* best effort */ }
        if ((await pick()) === "opfs") {
          const fh = await (await opfsDir()).getFileHandle(flat(path), { create: true });
          const w = await fh.createWritable();
          await w.write(buf);
          await w.close();
          return;
        }
        await idb("readwrite", (s) => s.put(buf, path));
      },
      async remove(path) {
        try {
          if ((await pick()) === "opfs") await (await opfsDir()).removeEntry(flat(path));
          else await idb("readwrite", (s) => s.delete(path));
        } catch { /* already gone */ }
      },
    };
  })();

  async function modelInstalled(id) {
    for (const f of MODELS[id].files) if ((await modelStore.size(f.path)) !== f.bytes) return false;
    return true;
  }

  /** Hand stored model files to the engine worker (again after a worker restart). */
  async function installModels(client, ids) {
    let present = null;
    if (typeof client.listModels === "function") {
      try {
        const list = await client.listModels();
        present = new Set((Array.isArray(list) ? list : (list && list.models) || []).map((m) => (typeof m === "string" ? m : m.path)));
      } catch { present = null; }
    }
    for (const id of ids) {
      for (const f of MODELS[id].files) {
        if (present && present.has(f.path)) continue;
        const buf = await modelStore.get(f.path);
        await client.installModel(f.path, buf);
      }
    }
  }

  /* ------------------------------------------------ shared UI pieces */
  function makeUi(ctx) {
    const { el } = ctx;
    const errBox = (info) => el("div", { class: "sx-msg sx-msg--err", role: "alert" },
      el("b", { text: info.code }), " ", info.message,
      info.hint ? el("div", { style: { marginTop: "4px", color: "var(--text-secondary)" } }, "Hint: ", info.hint) : null);
    function field(o, values) {
      if (o.type === "check") {
        const input = el("input", { type: "checkbox", checked: Boolean(o.def), onChange: () => { values[o.key] = input.checked; } });
        values[o.key] = Boolean(o.def);
        return el("label", { class: "sx-check" }, input, o.label);
      }
      if (o.type === "range") {
        const out = el("output", { text: String(o.def) });
        const input = el("input", { type: "range", min: String(o.min), max: String(o.max), value: String(o.def), onInput: () => { values[o.key] = input.value; out.textContent = input.value; } });
        values[o.key] = String(o.def);
        return el("label", { class: "sx-field sx-field--grow" }, el("span", {}, `${o.label} `, out), input);
      }
      if (o.type === "select") {
        const sel = el("select", { onChange: () => { values[o.key] = sel.value; } }, ...o.choices.map(([v, t]) => el("option", { value: v, text: t })));
        sel.value = o.def;
        values[o.key] = o.def;
        return el("label", { class: "sx-field" }, el("span", { text: o.label }), sel);
      }
      const input = el("input", { type: "text", value: o.def || "", placeholder: o.placeholder || "", onInput: () => { values[o.key] = input.value; } });
      values[o.key] = o.def || "";
      return el("label", { class: "sx-field sx-field--grow" }, el("span", { text: o.label }), input);
    }
    return { errBox, field };
  }

  /** The run box: size note, Run / Cancel, progress, status. Shared by E.wasm and E.ml. */
  function runBox(ctx, { describe, start }) {
    const { el } = ctx;
    const note = el("p", { class: "muted", style: { fontSize: "13px", lineHeight: "19px", margin: "0 0 10px" } });
    const runBtn = el("button", { type: "button", class: "btn btn--primary", text: "Run in this browser" });
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Cancel", hidden: true });
    const bar = el("i", {});
    const meter = el("div", { class: "sx-meter", hidden: true, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, bar);
    const status = el("p", { class: "muted", "aria-live": "polite", style: { fontSize: "13px", margin: "8px 0 0" } });
    bar.style.background = "var(--accent-primary)";
    let handle = null;
    let busy = false;
    const setPct = (pct) => {
      meter.hidden = false;
      if (pct == null) { bar.style.width = "100%"; bar.style.opacity = "0.35"; meter.removeAttribute("aria-valuenow"); return; }
      bar.style.opacity = "1";
      bar.style.width = `${Math.max(2, Math.min(100, pct))}%`;
      meter.setAttribute("aria-valuenow", String(Math.round(pct)));
    };
    const api = {
      note, runBtn, status, setPct,
      setStatus(t) { status.textContent = t; },
      setHandle(h) { handle = h; cancelBtn.hidden = !h; },
      get busy() { return busy; },
      setEnabled(on) { runBtn.disabled = !on || busy; },
      async refresh() { try { await describe(api); } catch { /* note stays */ } },
    };
    runBtn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      runBtn.disabled = true;
      status.textContent = "";
      setPct(null);
      try { await start(api); } finally {
        busy = false;
        handle = null;
        cancelBtn.hidden = true;
        runBtn.disabled = false;
        meter.hidden = true;
        api.refresh();
      }
    });
    cancelBtn.addEventListener("click", () => {
      if (handle) { handle.cancel(); status.textContent = "Cancelling…"; }
    });
    const box = el("div", {}, note, el("div", { class: "sx-btns" }, runBtn, cancelBtn), el("div", { style: { marginTop: "10px" } }, meter), status);
    return { box, api };
  }

  /** Watch module and font downloads while a run starts. */
  function trackDownloads(manifest, api) {
    const sizes = new Map();
    for (const m of manifest.modules) sizes.set(new URL(m.wasm, engineUrl("")).pathname, { name: m.name, bytes: m.bytes });
    if (manifest.fonts) sizes.set(new URL(manifest.fonts.file, engineUrl("")).pathname, { name: "fonts", bytes: manifest.fonts.bytes });
    const fn = ({ path, loaded, done }) => {
      const info = sizes.get(path);
      if (!info) return;
      const what = info.name === "fonts" ? "font pack" : `engine module “${info.name}”`;
      if (done) { api.setStatus(`Loaded ${what}. Starting…`); api.setPct(null); return; }
      api.setStatus(`Downloading ${what}: ${mb(loaded)} of ${mb(info.bytes)}`);
      api.setPct((loaded / info.bytes) * 100);
    };
    const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
    fetchListeners.add(fn);
    return () => fetchListeners.delete(fn);
  }

  function onEngineEvent(api) {
    return (ev) => {
      if (ev.event === "started") { api.setStatus(`Working on ${ev.input || "your file"}…`); api.setPct(null); }
      else if (ev.event === "progress") {
        const total = Number(ev.total) || 0;
        const done = Number(ev.done) || 0;
        api.setStatus(total ? `${done} of ${total} ${ev.unit || ""}${total === 1 ? "" : "s"}` : `${done} ${ev.unit || ""}…`);
        api.setPct(total ? (done / total) * 100 : null);
      } else if (ev.event === "warning") {
        api.warnings.push(`${ev.code}: ${ev.message}`);
      }
    };
  }

  function sizeNote(ctx, manifest, mod, { fonts }) {
    if (!mod) return null;
    const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
    const wire = mod.gzip_bytes || mod.bytes;
    if (loadedThisSession.has(mod.name)) return `Engine module “${mod.name}” is loaded. Files stay in this tab.`;
    const seen = fetchedBefore().has(mod.name);
    const fontsNote = fonts && mod.fonts && mod.fonts.used && manifest.fonts ? ` Text rendering adds the ${mb(manifest.fonts.bytes)} font pack once.` : "";
    return seen
      ? `Uses engine module “${mod.name}” (${mb(wire)}, downloaded before, usually from your browser cache).${fontsNote} Files stay in this tab.`
      : `First run downloads the Rust engine module “${mod.name}”: about ${mb(wire)} (${mb(mod.bytes)} unpacked), once.${fontsNote} Your files are processed in this tab and never uploaded.`;
  }

  async function showOutputs(ctx, results, outputs, extra) {
    const { el } = ctx;
    results.textContent = "";
    const files = outputs.filter((o) => o.data);
    const items = files.map((o) => {
      const mime = MIME[o.format] || "application/octet-stream";
      return el("li", {},
        el("span", { text: o.name }),
        el("span", { class: "muted", text: ctx.fmtBytes(o.size || o.data.byteLength) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download", onClick: () => ctx.download(new Blob([o.data], { type: mime }), o.name, mime) }));
    });
    const btns = [];
    if (files.length > 1 && typeof window.OXI_BUILD_ZIP === "function") {
      btns.push(el("button", {
        type: "button", class: "btn btn--primary", text: `Download all ${files.length} as .zip`,
        onClick: async () => {
          const zip = await window.OXI_BUILD_ZIP(files.map((o) => ({ name: o.name, bytes: new Uint8Array(o.data) })));
          ctx.download(zip, `${extra.zipName || "oxibench-output"}.zip`, "application/zip");
        },
      }));
    } else if (files.length === 1) {
      const o = files[0];
      const mime = MIME[o.format] || "application/octet-stream";
      btns.push(el("button", { type: "button", class: "btn btn--primary", text: `Download ${o.name}`, onClick: () => ctx.download(new Blob([o.data], { type: mime }), o.name, mime) }));
    }
    results.append(ctx.panel(files.length ? `Result${files.length > 1 ? `s (${files.length})` : ""}` : "Result",
      files.length ? el("div", { class: "sx-msg sx-msg--ok", text: `Done in ${extra.elapsed} ms. ${files.length} file${files.length === 1 ? "" : "s"} ready.` }) : null,
      btns.length ? el("div", { class: "sx-btns" }, ...btns) : null,
      files.length > 1 || extra.alwaysList ? el("ul", { class: "sx-files" }, ...items) : null,
      ...(extra.after || []),
      ...(extra.failures || []).map((f) => makeUi(ctx).errBox(errInfo(f))),
      extra.warnings && extra.warnings.length ? el("details", { class: "sx-cli" }, el("summary", { text: `${extra.warnings.length} warning${extra.warnings.length === 1 ? "" : "s"}` }), el("pre", { class: "sx-out", text: extra.warnings.join("\n") })) : null,
    ));
  }

  /** Run one job: load the client, install models, run, show outputs or the engine's error. */
  async function runJob(ctx, api, { manifest, module, job, files, models, results, zipName, onResult }) {
    const { errBox } = makeUi(ctx);
    results.textContent = "";
    api.warnings = [];
    const stopTracking = trackDownloads(manifest, api);
    try {
      api.setStatus("Starting the engine…");
      const { client } = await getClient();
      if (models && models.length) {
        if (typeof client.installModel !== "function") {
          throw { code: "E-WASM-ML", message: "This build of the in-browser engine cannot load models yet.", hint: "Model support is coming; until then use the CLI command below." };
        }
        api.setStatus("Loading models into the engine…");
        await installModels(client, models);
      }
      const inputs = await Promise.all(files.map(async (f) => ({ name: f.name, data: f.data ? f.data.slice(0) : await f.arrayBuffer() })));
      // Tool jobs name their module (the tool lists in manifest.json are exact); plain
      // conversions let the worker choose from the input and target formats.
      const handle = client.run(job, inputs, module ? { onEvent: onEngineEvent(api), module } : { onEvent: onEngineEvent(api) });
      api.setHandle(handle);
      const res = await handle.result;
      api.setHandle(null);
      if (res.module) { loadedThisSession.add(res.module); markFetched(res.module); }
      const failures = (res.summary && res.summary.failures) || [];
      if (onResult) {
        await onResult(res, { failures, warnings: api.warnings });
      } else {
        await showOutputs(ctx, results, res.outputs || [], { elapsed: res.summary ? res.summary.elapsed_ms : 0, failures, warnings: api.warnings, zipName });
      }
      api.setStatus(failures.length ? `${failures.length} file${failures.length === 1 ? "" : "s"} failed.` : "Done.");
      ctx.sound(failures.length ? "error" : "success");
    } catch (e) {
      api.setHandle(null);
      const info = errInfo(e);
      if (info.code === "E-CANCELLED") {
        api.setStatus("Cancelled.");
        results.append(ctx.el("div", { class: "sx-msg sx-msg--warn", text: "Cancelled. Nothing was saved." }));
      } else {
        api.setStatus("Failed.");
        results.append(errBox(info));
        ctx.sound("error");
      }
    } finally {
      stopTracking();
    }
  }

  function engineMissing(ctx, why) {
    return ctx.el("div", { class: "sx-msg sx-msg--warn" },
      "The in-browser engine is not deployed on this copy of the site (", why, "). Run the same tool on your computer with the command below.");
  }

  function cliHint(ctx, files) {
    const { el } = ctx;
    let cmd = ctx.tool.cli || "oxi --help";
    if (files && files.length) {
      const q = shellQuote(files[0].name);
      cmd = cmd.replace(/\b(?:a\.pdf|big\.pdf|report\.pdf|scan\.pdf|in\.pdf|locked\.pdf|letter\.docx|notes\.md|deck\.pptx|book\.xlsx|pack\.7z|big\.log|in\.txt|page\.jpg|photo\.jpg)\b/, () => q);
    }
    const cmds = Array.isArray(ctx.tool.cmds) && ctx.tool.cmds.length ? ctx.tool.cmds.map(([label, c], i) => [label, i === 0 ? cmd : c]) : [["", cmd]];
    return el("details", { class: "sx-cli" },
      el("summary", { text: "Do it on your computer instead" }),
      el("div", { class: "sx-cli__body" },
        el("p", { class: "muted", text: "Same engine, as a single binary: no download per tool, no size limits, multi-core." }),
        ...cmds.map(([label, c]) => el("div", { style: { marginTop: "8px" } },
          label ? el("span", { class: "label", text: label }) : null,
          el("pre", { class: "sx-out", style: { marginTop: "4px" }, text: c }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy command", onClick: () => ctx.copy(c) }))),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Install the CLI →", onClick: () => ctx.gotoAdvanced("install") }))));
  }

  /* ------------------------------------------------ file list */
  function fileList(ctx, { accept, multiple, onChange, label }) {
    const { el } = ctx;
    const files = [];
    const ul = el("ul", { class: "sx-files" });
    const draw = () => {
      ul.textContent = "";
      files.forEach((f, i) => ul.append(el("li", {},
        el("span", { text: f.name }),
        el("span", { class: "muted", text: ctx.fmtBytes(f.size) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", "aria-label": `Remove ${f.name}`, onClick: () => { files.splice(i, 1); draw(); onChange(files); } }))));
      ul.hidden = files.length === 0;
    };
    const add = (fs) => {
      if (!multiple) files.length = 0;
      files.push(...(multiple ? fs : fs.slice(0, 1)));
      draw();
      onChange(files);
    };
    draw();
    const drop = ctx.fileDrop({ accept, multiple, label: label || (multiple ? "Drop files here or click to browse" : "Drop a file here or click to browse"), hint: "Processed in this tab by the Rust engine. Nothing is uploaded.", onFiles: add });
    return { node: el("div", {}, drop, ul), files, add };
  }

  /* ------------------------------------------------ E.wasm */
  E.wasm = function runWasm(mount, ctx) {
    const { el } = ctx;
    registerIsolation();
    const spec = SPECS[ctx.tool.id];
    const { field, errBox } = makeUi(ctx);
    if (!spec) {
      mount.append(errBox({ code: "E-SITE", message: `No in-browser recipe for ${ctx.tool.id}.` }), cliHint(ctx));
      return;
    }
    const values = {};
    const results = el("div", {});
    let manifest = null;
    let mod = null;
    const pwd = el("input", { type: "password", autocomplete: spec.password === "new" ? "new-password" : "current-password" });
    const pwd2 = el("input", { type: "password", autocomplete: "new-password" });
    const recip = el("textarea", { rows: "2", placeholder: "age1… (one per line; leave empty to use the passphrase)", style: { minHeight: "60px" } });
    values.mode = "encrypt";

    const optFields = (spec.opts || []).map((o) => field(o, values));
    const pwdFields = [];
    if (spec.password === "new") {
      pwdFields.push(el("div", { class: "sx-row" },
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Password" }), pwd),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Repeat password" }), pwd2)));
    } else if (spec.password === "open") {
      pwdFields.push(el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Current password" }), pwd));
    } else if (spec.password === "age") {
      const recipWrap = el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Or encrypt to age public keys" }), recip);
      const armor = field({ key: "armor", label: "ASCII armor (text output)", type: "check" }, values);
      const seg = el("div", { class: "sx-seg", role: "group", "aria-label": "Mode" });
      const pwdWrap2 = el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Repeat passphrase" }), pwd2);
      const setMode = (m) => {
        values.mode = m;
        for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.v === m));
        recipWrap.hidden = m === "decrypt";
        armor.hidden = m === "decrypt";
        pwdWrap2.hidden = m === "decrypt";
        box.api.refresh();
      };
      for (const [v, t] of [["encrypt", "Encrypt"], ["decrypt", "Decrypt .age"]]) seg.append(el("button", { type: "button", dataset: { v }, "aria-pressed": String(v === "encrypt"), text: t, onClick: () => setMode(v) }));
      pwdFields.push(el("div", { class: "sx-field" }, el("span", { text: "Mode" }), seg),
        el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Passphrase" }), pwd),
          pwdWrap2),
        recipWrap, armor);
    }

    const picker = fileList(ctx, {
      accept: spec.accept, multiple: Boolean(spec.multiple),
      onChange: () => { box.api.refresh(); },
    });

    function currentModule() {
      if (!manifest) return null;
      const names = picker.files.map((f) => f.name);
      const inFmts = spec.inFmt ? [spec.inFmt] : names.map((n) => formatOf(manifest, n));
      let tools = spec.tools || [];
      if (ctx.tool.id === "age-encrypt" && values.mode === "decrypt") tools = ["crypto.decrypt"];
      return pickModule(manifest, { tools, inFmts: inFmts.length ? inFmts : [spec.inFmt || null], outFmt: spec.outFmt || null });
    }

    const box = runBox(ctx, {
      async describe(api) {
        if (!manifest) { api.setEnabled(false); return; }
        mod = currentModule();
        if (!picker.files.length) {
          const guess = mod || pickModule(manifest, { tools: spec.tools || [], inFmts: [spec.inFmt || formatOf(manifest, `x${(spec.accept || "").split(",")[0]}`)], outFmt: spec.outFmt || null });
          api.note.textContent = guess ? sizeNote(ctx, manifest, guess, spec) : "Add a file to start.";
          api.setEnabled(false);
          return;
        }
        if (!mod) {
          api.note.textContent = "This engine build has no module for these files. Check the file types, or use the CLI below.";
          api.setEnabled(false);
          return;
        }
        api.note.textContent = sizeNote(ctx, manifest, mod, spec);
        api.setEnabled(true);
      },
      async start(api) {
        if (spec.password === "new" || (spec.password === "age" && values.mode === "encrypt" && !recip.value.trim())) {
          if (!pwd.value) { results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "Enter a password first." })); return; }
          if (pwd.value !== pwd2.value) { results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "The two passwords differ." })); return; }
        }
        if ((spec.password === "open" || (spec.password === "age" && values.mode === "decrypt")) && !pwd.value) {
          results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "Enter the password of the file." })); return;
        }
        values.password = pwd.value;
        values.recipients = recip.value;
        const job = spec.job(values, picker.files);
        await runJob(ctx, api, { manifest, module: spec.tools && mod ? mod.name : null, job, files: picker.files, results, zipName: `${stemOf(picker.files[0] && picker.files[0].name)}-${ctx.tool.id}` });
      },
    });

    const optsPanel = optFields.length || pwdFields.length
      ? ctx.panel("Options", ...pwdFields, optFields.length ? el("div", { class: "sx-row", style: { marginTop: pwdFields.length ? "12px" : null } }, ...optFields) : null)
      : null;
    const engineMsg = el("div", {});
    // The page's own "CLI equivalent" disclosure (simple.js) is the do-it-on-your-computer hint.
    mount.append(...[
      ctx.panel(spec.multiple ? "Choose files" : "Choose a file", picker.node),
      optsPanel,
      ctx.panel("Run", engineMsg, box.box),
      results,
    ].filter(Boolean));
    box.api.setEnabled(false);
    box.api.note.textContent = "Checking the in-browser engine…";
    loadManifest().then((m) => { manifest = m; box.api.refresh(); }, (e) => {
      box.api.note.textContent = "";
      engineMsg.append(engineMissing(ctx, e.message));
    });
    if (ctx.file) picker.add([ctx.file]);
  };

  /* ------------------------------------------------ Models panel */
  function modelsPanel(ctx, ids, onChange) {
    const { el } = ctx;
    const { errBox } = makeUi(ctx);
    const wrap = el("div", { class: "sx-engine" });
    const msg = el("div", {});
    async function draw() {
      wrap.textContent = "";
      const kind = await modelStore.kind();
      for (const id of ids) {
        const m = MODELS[id];
        const installed = await modelInstalled(id);
        const total = m.files.reduce((s, f) => s + f.bytes, 0);
        const accept = el("input", { type: "checkbox" });
        const input = el("input", { type: "file", accept: ".onnx", multiple: m.files.length > 1, hidden: true });
        const pickBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: installed ? "Replace file…" : `Choose file${m.files.length > 1 ? "s" : ""}…`, onClick: () => input.click() });
        const dlBtn = m.cors ? el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download in browser", onClick: () => download(id) }) : null;
        const gate = () => { const ok = !m.needsAccept || accept.checked; pickBtn.disabled = !ok; if (dlBtn) dlBtn.disabled = !ok; };
        accept.addEventListener("change", gate);
        gate();
        input.addEventListener("change", async () => {
          const fs = Array.from(input.files || []);
          input.value = "";
          await addFiles(id, fs);
        });
        wrap.append(el("div", { class: "sx-panel", style: { padding: "12px", margin: "0" } },
          el("div", { style: { display: "flex", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", alignItems: "baseline" } },
            el("b", { text: m.title }),
            el("span", { class: installed ? "fmt fmt--sheets" : "fmt", text: installed ? "Installed" : "Not installed" })),
          el("dl", { class: "sx-kv", style: { marginTop: "8px" } },
            el("div", {}, el("dt", { text: "Size" }), el("dd", { text: ctx.fmtBytes(total) })),
            el("div", {}, el("dt", { text: "Licence" }), el("dd", { text: m.licence })),
            ...m.files.map((f) => el("div", {}, el("dt", { text: "File" }), el("dd", { class: "is-small" }, el("a", { href: f.url, target: "_blank", rel: "noopener noreferrer", text: f.path.split("/").pop() }), ` → ${f.path}`)))),
          m.cors ? null : el("p", { class: "muted", style: { fontSize: "12.5px", lineHeight: "18px", margin: "8px 0" } },
            "The host of this model does not allow downloads from web pages (no CORS headers), so: click the file link", m.files.length > 1 ? "s" : "", " above to save ", m.files.length > 1 ? "them" : "it", ", then choose ", m.files.length > 1 ? "them" : "it", " here. Each file is checked against its SHA-256 from MODELS.md."),
          m.needsAccept ? el("label", { class: "sx-check", style: { height: "auto", alignItems: "flex-start" } }, accept,
            el("span", {}, "I accept the ", el("a", { href: "https://creativecommons.org/licenses/by-sa/4.0/", target: "_blank", rel: "noopener noreferrer", text: "CC-BY-SA-4.0" }), " licence of these weights (like the CLI's ", el("code", { text: "--accept-licence" }), ").")) : null,
          el("div", { class: "sx-btns", style: { marginTop: "8px" } }, pickBtn, dlBtn,
            installed ? el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", onClick: async () => {
              for (const f of m.files) await modelStore.remove(f.path);
              if (clientP) {
                try {
                  const { client } = await clientP;
                  if (typeof client.removeModel === "function") for (const f of m.files) await client.removeModel(f.path).catch(() => {});
                } catch { /* engine not running */ }
              }
              await draw();
              onChange();
            } }) : null),
          input));
      }
      wrap.append(el("p", { class: "muted", style: { fontSize: "12.5px", margin: "0" }, text: `Models are stored on this device only (${kind === "opfs" ? "Origin Private File System" : "IndexedDB"}) and survive reloads.` }), msg);
    }
    async function addFiles(id, fs) {
      const m = MODELS[id];
      msg.textContent = "";
      let added = 0;
      for (const file of fs) {
        const buf = await file.arrayBuffer();
        const target = m.files.find((f) => f.bytes === buf.byteLength);
        const hash = target ? await sha256Hex(buf) : null;
        if (!target || hash !== target.sha256) {
          msg.append(errBox({ code: "E-ML-MODEL-HASH", message: `${file.name} is not one of the ${m.title} files (size or SHA-256 differs).`, hint: `Expected ${m.files.map((f) => `${f.path.split("/").pop()} (${f.bytes} bytes)`).join(" or ")}.` }));
          continue;
        }
        try {
          await modelStore.put(target.path, buf);
          added++;
        } catch (e) {
          msg.append(errBox({ code: "E-ML-STORE", message: `Could not store ${file.name}: ${e && e.message ? e.message : e}`, hint: "Private windows may block site storage." }));
        }
      }
      if (added) ctx.toast(`Stored ${added} model file${added === 1 ? "" : "s"}`);
      await draw();
      onChange();
    }
    async function download(id) {
      const m = MODELS[id];
      msg.textContent = "Downloading…";
      try {
        const fs = [];
        for (const f of m.files) {
          const r = await fetch(f.url, { mode: "cors", credentials: "omit" });
          if (!r.ok) throw new Error(`${f.url}: HTTP ${r.status}`);
          fs.push(new File([await r.arrayBuffer()], f.path.split("/").pop()));
        }
        await addFiles(id, fs);
      } catch (e) {
        msg.textContent = "";
        msg.append(errBox({ code: "E-ML-DOWNLOAD", message: `The browser could not download it: ${e && e.message ? e.message : e}`, hint: "The host may not allow web-page downloads. Save the file with the link and choose it here." }));
      }
    }
    draw();
    return { node: wrap, refresh: draw };
  }

  /* ------------------------------------------------ E.ml (local ML tools) */
  const ML_SPECS = {
    "ocr-pdf": {
      accept: PDF_IN, models: ["ocrs-en"], tools: ["pdf.ocr", "ml.ocr"], fonts: true,
      opts: [{ key: "dpi", label: "Recognition resolution (DPI)", type: "select", def: "300", choices: [["200", "200 (faster)"], ["300", "300"], ["400", "400 (small print)"]] },
        { key: "force", label: "Also re-read pages that already have text", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.ocr", opts: Object.assign({ engine: "ml", dpi: Number(v.dpi) }, v.force ? { force: true } : {}) }] } }),
    },
    "ocr-doc": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp", models: ["ocrs-en"], tools: ["ml.ocr"],
      job: () => ({ pipeline: { steps: [{ tool: "ml.ocr", opts: { lang: "eng" } }] } }),
    },
    "lift": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff", models: ["u2netp"], tools: ["ml.remove-background"], outFmt: "png",
      opts: [{ key: "edge", label: "Edges", type: "select", def: "soft", choices: [["soft", "Soft (keeps hair and fur)"], ["hard", "Hard cut-out"]] }],
      job: (v) => ({ format: "png", pipeline: { steps: [{ tool: "ml.remove-background", opts: v.edge === "hard" ? { threshold: 0.5 } : {} }] } }),
    },
  };

  E.ml = function runMl(mount, ctx) {
    const { el } = ctx;
    registerIsolation();
    const mode = (ctx.tool.kind || "").split(":")[1];
    const spec = ML_SPECS[mode];
    const { field, errBox } = makeUi(ctx);
    const values = {};
    const results = el("div", {});
    const engineMsg = el("div", {});
    const cliSlot = el("div", {});
    let manifest = null;
    let mod = null;
    let modelsReady = false;

    const picker = fileList(ctx, { accept: spec.accept, multiple: false, onChange: (fs) => { box.api.refresh(); cliSlot.textContent = ""; cliSlot.append(cliHint(ctx, fs)); } });
    const models = modelsPanel(ctx, spec.models, async () => { await checkModels(); box.api.refresh(); });
    async function checkModels() {
      modelsReady = true;
      for (const id of spec.models) if (!(await modelInstalled(id))) modelsReady = false;
    }

    const box = runBox(ctx, {
      async describe(api) {
        if (!manifest) { api.setEnabled(false); return; }
        if (!mod) {
          api.note.textContent = "";
          api.setEnabled(false);
          return;
        }
        if (!modelsReady) { api.note.textContent = "Add the model above first. It is stored on this device and reused."; api.setEnabled(false); return; }
        api.note.textContent = sizeNote(ctx, manifest, mod, spec);
        api.setEnabled(picker.files.length > 0);
      },
      async start(api) {
        const file = picker.files[0];
        if (mode === "ocr-doc") {
          await runJob(ctx, api, {
            manifest, module: mod.name, job: spec.job(values), files: [file], models: spec.models, results,
            onResult: async (res, { failures, warnings }) => showOcrText(res, file, failures, warnings),
          });
          return;
        }
        await runJob(ctx, api, {
          manifest, module: mod.name, job: spec.job(values), files: [file], models: spec.models, results, zipName: stemOf(file.name),
          onResult: async (res, extra) => {
            const after = [];
            if (mode === "lift") {
              const png = (res.outputs || []).find((o) => o.data);
              if (png) {
                const url = URL.createObjectURL(new Blob([png.data], { type: "image/png" }));
                ctx.onCleanup(() => URL.revokeObjectURL(url));
                after.push(el("div", { class: "sx-preview__box", style: { marginTop: "12px", background: "repeating-conic-gradient(var(--bg-sunken) 0 25%, var(--bg-elevated) 0 50%) 0 0 / 20px 20px", borderRadius: "var(--radius-md)", padding: "8px", textAlign: "center" } },
                  el("img", { src: url, alt: "Cut-out preview", style: { maxWidth: "100%", maxHeight: "360px" } })));
              }
            }
            await showOutputs(ctx, results, res.outputs || [], { elapsed: res.summary ? res.summary.elapsed_ms : 0, failures: extra.failures, warnings: extra.warnings, after });
          },
        });
      },
    });

    function showOcrText(res, file, failures, warnings) {
      results.textContent = "";
      const item = ((res.summary && res.summary.inspect) || [])[0];
      let text = "";
      if (item && item.result) text = typeof item.result.text === "string" ? item.result.text : (item.result.words || []).map((w) => w.text).join(" ");
      if (!item) {
        const out = (res.outputs || []).find((o) => o.data);
        if (out) { try { const j = JSON.parse(new TextDecoder().decode(out.data)); text = j.text || ""; } catch { text = new TextDecoder().decode(out.data); } }
      }
      const stem = stemOf(file.name);
      const ta = el("textarea", { value: text, rows: "10", "aria-label": "Recognised text" });
      const docxBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Download .docx" });
      docxBtn.addEventListener("click", () => toDocx(ta.value, stem, docxBtn));
      results.append(ctx.panel("Recognised text",
        failures.length ? failures.map((f) => errBox(errInfo(f))) : null,
        text ? null : el("div", { class: "sx-msg sx-msg--warn", text: "No text was found on this image." }),
        ta,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Download .md", onClick: () => ctx.download(new Blob([ta.value], { type: "text/markdown" }), `${stem}.md`, "text/markdown") }),
          docxBtn,
          el("button", { type: "button", class: "btn btn--ghost", text: "Download .txt", onClick: () => ctx.download(new Blob([ta.value], { type: "text/plain" }), `${stem}.txt`, "text/plain") }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Copy", onClick: () => ctx.copy(ta.value) })),
        warnings.length ? el("details", { class: "sx-cli" }, el("summary", { text: `${warnings.length} warning(s)` }), el("pre", { class: "sx-out", text: warnings.join("\n") })) : null));
    }

    async function toDocx(text, stem, btn) {
      btn.disabled = true;
      const old = btn.textContent;
      btn.textContent = "Building .docx…";
      try {
        const { client } = await getClient();
        const data = new TextEncoder().encode(text).buffer;
        const res = await client.run({ format: "docx" }, [{ name: `${stem}.md`, data }]).result;
        if (res.module) { loadedThisSession.add(res.module); markFetched(res.module); }
        const out = (res.outputs || []).find((o) => o.data);
        if (!out) throw (res.summary && res.summary.failures && res.summary.failures[0]) || new Error("no output");
        ctx.download(new Blob([out.data], { type: MIME.docx }), `${stem}.docx`, MIME.docx);
      } catch (e) {
        results.append(errBox(errInfo(e)));
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    }

    const optFields = (spec.opts || []).map((o) => field(o, values));
    mount.append(...[
      ctx.panel(mode === "ocr-pdf" ? "Choose a scanned PDF" : "Choose an image", picker.node),
      ctx.panel(`Model${spec.models.length > 1 || MODELS[spec.models[0]].files.length > 1 ? "s" : ""} (one-time setup)`, models.node),
      optFields.length ? ctx.panel("Options", el("div", { class: "sx-row" }, ...optFields)) : null,
      ctx.panel("Run", engineMsg, box.box),
      results,
      cliSlot,
    ].filter(Boolean));
    cliSlot.append(cliHint(ctx));
    box.api.setEnabled(false);
    box.api.note.textContent = "Checking the in-browser engine…";
    Promise.all([loadManifest(), checkModels()]).then(([m]) => {
      manifest = m;
      mod = pickModule(manifest, { tools: spec.tools, outFmt: spec.outFmt || null });
      if (!mod) {
        engineMsg.append(el("div", { class: "sx-msg sx-msg--warn" },
          "Model support is coming to the in-browser engine: this build has no ML module yet (", el("code", { text: spec.tools.join(" + ") }), "). You can add the model now; until then, run it on your computer with the command below."));
      }
      box.api.refresh();
    }, (e) => {
      box.api.note.textContent = "";
      engineMsg.append(engineMissing(ctx, e.message));
    });
    if (ctx.file) picker.add([ctx.file]);
  };

  // For tests and the console: the pieces above, without the DOM.
  window.OXI_WASM_BRIDGE = { loadManifest, pickModule, formatOf, getClient, SPECS, ML_SPECS, MODELS, modelStore };
})();
