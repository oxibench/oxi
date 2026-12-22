/* Oxibench · Batch and Watch folder, in the desktop app only (docs/desktop.md).
 *
 * OXI_NATIVE.batch = { page(host), takeFolder(grant), takeFiles(grants), running(), askStop() }
 *
 * One chain of steps, used by both: run it on the chosen files once, or on every file that lands in a folder. Steps are
 * the site's own tools with the controls their pages use, or any engine tool with a form made from its option list. The
 * work runs in the app (batch.* and watch.*), so it goes on while other pages are open. Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || N.batch) return;
  const S = () => window.OXI_SHELL;
  const W = () => window.OXI_WASM_BRIDGE;
  const el = (...a) => S().el(...a);
  const say = (m, k) => S().toast(m, k);
  const MAX_ROWS = 400;

  /* ------------------------------------------------------------------ what a step can be */
  /** Tools of the site that make sense file by file: [catalog id, label, options to leave out]. */
  const PICKS = [
    ["pdf-compress", "Compress PDF"], ["pdf-protect", "Protect PDF with a password"], ["pdf-unlock", "Remove a PDF password"], ["pdf-strip", "Remove PDF metadata"], ["pdf-to-svg", "PDF pages to SVG"],
    ["audio-convert", "Convert audio"], ["audio-normalize", "Normalize loudness"], ["audio-volume", "Change volume"], ["audio-silence", "Trim silence"], ["audio-fade", "Fade in and out"], ["audio-resample", "Change sample rate"], ["audio-strip", "Remove audio tags"],
    ["video-to-gif", "Video to GIF"], ["video-thumbnail", "Video frame as an image"], ["video-strip", "Remove video metadata"],
    ["zstd-compress", "Compress each file (Zstandard)"], ["7z-extract", "Extract archives"], ["age-encrypt", "Encrypt or decrypt (age)"],
  ];
  const VISION_PICKS = [["ocr-pdf", "Make scans searchable (PDF)"], ["ocr-doc", "Read the text in images"], ["lift", "Remove background"], ["deskew", "Straighten document photos"], ["barcode", "Read QR codes and barcodes"]];
  const FAMILIES = { pdf: "PDF", office: "Documents", sheet: "Spreadsheets", slides: "Slides", image: "Images", audio: "Audio", video: "Video", archive: "Archives", crypto: "Encryption and checksums", data: "Data files", text: "Text files", font: "Fonts", render: "Pages to images", ml: "Local AI", apple: "Apple Vision" };
  // Tools that join or compare several files have nothing to do on one file at a time.
  const NEEDS_MANY = /\.(merge|concat|contact-sheet|montage|frames-join|from-frames|replace-audio|compare|compare-markup|diff|diff-report|keygen|template-fill)$/;
  const LOCKED = /^(archive\.(unlock|protect)|crypto\.(encrypt|decrypt)|pdf\.unlock)$/;
  const UPPER = { pdf: "PDF", pdfa: "PDF/A", svg: "SVG", gif: "GIF", exif: "EXIF", ocr: "OCR", bg: "background", dpi: "DPI", icc: "ICC", db: "dB", fps: "FPS", id: "ID", bom: "BOM", doc: "document" };
  const words = (id) => { const t = String(id).split(/[-_]/).map((w) => UPPER[w] || w).join(" "); return t[0].toUpperCase() + t.slice(1); };
  const NAMES = { "crypto.hash": "Checksum", "image.trace": "Trace to SVG", "ml.separate": "Split a song into parts", "ml.upscale": "Upscale images", "render.rasterize": "Pages to images", "image.icon-set": "Make favicons and app icons" };
  const nameOf = (id) => NAMES[id] || words(id.slice(id.indexOf(".") + 1));

  let tools = null; // Map id -> engine tool
  let manifest = null;
  const ready = () => Promise.all([N.call("engine.tools"), W().loadManifest()]).then(([t, m]) => { tools = new Map(t.tools.map((x) => [x.id, x])); manifest = m; });

  const specOf = (key) => (key.startsWith("site:") ? W().SPECS[key.slice(5)] : key.startsWith("vision:") ? N.VISION[key.slice(7)] : null);
  const toolOf = (key) => (key.startsWith("tool:") ? tools.get(key.slice(5)) : null);

  /** One option of the engine's schema as the option the tool pages draw. */
  function fieldOf(name, p, required) {
    const label = words(name) + (required ? " (required)" : "");
    const def = p.default;
    if (p.type === "boolean") return { key: name, label, type: "check", def: def === true };
    if (p.enum) return { key: name, label, type: "select", def: def == null ? "" : String(def), choices: [...(def == null ? [["", required ? "Choose…" : "Automatic"]] : []), ...p.enum.map((v) => [String(v), words(String(v))])] };
    const range = p.minimum != null && p.maximum != null && p.maximum < 1000 ? `${p.minimum} to ${p.maximum}` : "";
    return { key: name, label, type: "text", def: def == null ? "" : String(def), placeholder: p.type === "array" ? "one, two, three" : range, inputmode: p.type === "integer" ? "numeric" : p.type === "number" ? "decimal" : null };
  }
  const problem = (message) => Object.assign(new Error(message), { code: "E-SITE" });
  /** What was typed into a schema form, as options: only what differs from the default. */
  function optsOf(schema, values, title) {
    const out = {};
    for (const [k, p] of Object.entries((schema && schema.properties) || {})) {
      let v = values[k];
      if (typeof v === "string") v = v.trim();
      if (v == null || v === "") {
        if (((schema && schema.required) || []).includes(k)) throw problem(`${title}: fill in “${words(k)}”.`);
        continue;
      }
      if (v === false && p.default == null) continue;
      if (p.default != null && String(v) === String(p.default)) continue;
      if (p.type === "integer" || p.type === "number") {
        const n = Number(String(v).replace(",", "."));
        if (!Number.isFinite(n) || (p.type === "integer" && !Number.isInteger(n))) throw problem(`${title}: “${words(k)}” must be a ${p.type === "integer" ? "whole " : ""}number.`);
        if (p.minimum != null && n < p.minimum) throw problem(`${title}: “${words(k)}” must be ${p.minimum} or more.`);
        if (p.maximum != null && n > p.maximum) throw problem(`${title}: “${words(k)}” must be ${p.maximum} or less.`);
        v = n;
      } else if (p.type === "array") {
        const num = p.items && /number|integer/.test(p.items.type);
        v = String(v).split(",").map((x) => x.trim()).filter(Boolean).map((x) => (num ? Number(x) : x));
        if (num && v.some((x) => !Number.isFinite(x))) throw problem(`${title}: “${words(k)}” must be numbers separated by commas.`);
      }
      out[k] = v;
    }
    return out;
  }
  const encoderOf = (fmt) => [...tools.values()].find((t) => t.role === "encode" && t.id.endsWith(`.encode.${fmt}`)) || null;

  /* ------------------------------------------------------------------ state: it outlives the page */
  const KEEP = "oxi.batch";
  const kept = (() => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch { return {}; } })();
  const st = {
    mode: "files",
    files: [], // grants
    folder: null, // the folder they came from
    rows: [], // { name, state, note, out, el }
    steps: [], // { key, values }
    to: "", toValues: {},
    out: kept.out || null,
    watchFolder: null, watchOut: kept.watchOut || null, watches: null, news: new Map(), // watch id -> last event
    run: null, // { id, done, failed, cancelled, over }
    ui: null,
  };
  const keep = () => { try { localStorage.setItem(KEEP, JSON.stringify({ out: st.out, watchOut: st.watchOut })); } catch { /* private mode */ } };
  const running = () => Boolean(st.run && !st.run.over);

  /** The job the engine runs, or an error that says what is missing. */
  function buildJob(names) {
    const files = names.map((name) => ({ name }));
    const steps = [];
    const job = {};
    for (const s of st.steps) {
      if (!s.key) continue;
      const spec = specOf(s.key);
      if (spec) {
        const v = s.values;
        if (spec.password && !v.password && !(spec.password === "age" && v.recipients)) throw problem("Enter the password.");
        if (spec.ready && spec.ready(v)) throw problem(`${spec.ready(v)}.`);
        const j = spec.job(v, files);
        steps.push(...((j.pipeline && j.pipeline.steps) || []));
        if (j.format) { job.format = j.format; delete job.convert_opts; }
        if (j.convert_opts) job.convert_opts = j.convert_opts;
        if (j.password) job.password = j.password;
        continue;
      }
      const t = toolOf(s.key);
      if (LOCKED.test(t.id)) { if (!s.values.password) throw problem("Enter the password."); job.password = s.values.password; }
      const opts = optsOf(t.options, s.values, nameOf(t.id));
      steps.push(Object.keys(opts).length ? { tool: t.id, opts } : { tool: t.id });
    }
    if (st.to) {
      job.format = st.to;
      delete job.convert_opts;
      const enc = encoderOf(st.to);
      const opts = enc ? optsOf(enc.options, st.toValues, "Save as") : {};
      if (Object.keys(opts).length) job.convert_opts = opts;
    }
    if (!steps.length && !job.format) throw problem("Choose what to do.");
    if (steps.length) job.pipeline = { steps };
    return job;
  }

  /* ------------------------------------------------------------------ the same job as text, for the command line */
  const SECRET = /password/;
  const quoted = (s) => (/^[A-Za-z0-9./_+-]+$/.test(s) ? s : !s.includes("'") && /[$`\\!]/.test(s) ? `'${s}'` : `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  const inFilter = (s) => (s === "" || /[|,=: '"]/.test(s) ? (s.includes("'") ? `"${s}"` : `'${s}'`) : s);
  const textOf = (v) => (Array.isArray(v) ? v.join(";") : String(v));
  const extFor = (fmt) => { const C = window.OXI_CONVERT && window.OXI_CONVERT._names; return (C && C.EXT[fmt]) || fmt; };
  function commandLine(job, name) {
    const steps = ((job.pipeline && job.pipeline.steps) || []).map((s) => ({ ...s }));
    const enc = job.format && job.convert_opts ? encoderOf(job.format) : null;
    if (enc) steps.push({ tool: enc.id, opts: job.convert_opts });
    const filter = steps.map((s) => {
      const o = Object.entries(s.opts || {});
      return s.tool + (o.length ? `:${o.map(([k, v]) => `${k}=${SECRET.test(k) ? "PASSWORD" : inFilter(textOf(v))}`).join(",")}` : "");
    }).join(" | ");
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const last = steps.length ? tools.get(steps[steps.length - 1].tool) : null;
    const one = last && tools.has(last.id) && /^[a-z0-9]+$/.test(last.output || "") ? last.output : null;
    const ext = job.format ? extFor(job.format) : one ? extFor(one) : dot > 0 ? name.slice(dot + 1) : "bin";
    const out = `${stem}.${ext}` === name ? `${stem}-out.${ext}` : `${stem}.${ext}`;
    return ["oxi", quoted(name), ...(filter ? ["-f", quoted(filter)] : []), quoted(out), ...(job.password ? ["--password"] : [])].join(" ");
  }
  const yamlOf = (v) => (typeof v === "string" ? (/^[A-Za-z][A-Za-z0-9 ._/-]*$/.test(v) && !/^(true|false|yes|no|on|off|null)$/i.test(v) && !/\s$/.test(v) ? v : JSON.stringify(v)) : Array.isArray(v) ? `[${v.map(yamlOf).join(", ")}]` : String(v));
  function recipe(job) {
    const steps = ((job.pipeline && job.pipeline.steps) || []).slice();
    const enc = job.format && job.convert_opts ? encoderOf(job.format) : null;
    if (enc) steps.push({ tool: enc.id, opts: job.convert_opts });
    const out = ["version: 1"];
    if (!steps.length) out.push("steps: []"); else out.push("steps:");
    for (const s of steps) {
      out.push(`  - tool: ${s.tool}`);
      const o = Object.entries(s.opts || {});
      if (o.length) out.push("    opts:", ...o.map(([k, v]) => `      ${k}: ${SECRET.test(k) ? "PASSWORD" : yamlOf(v)}`));
    }
    if (job.format) out.push(`output: ${job.format}`);
    return `${out.join("\n")}\n`;
  }

  /* ------------------------------------------------------------------ choosing files, starting, stopping */
  const newRow = (name, size) => ({ name, size, state: "", note: "", out: null });
  function setFiles(list, folder) {
    if (running()) { say("Wait for the batch to finish, or cancel it first.", "info"); return; }
    st.run = null;
    if (folder && folder !== st.folder) st.listed = list.length;
    st.folder = folder || null;
    st.files = list;
    st.rows = list.map((g) => newRow(g.name, g.size));
    draw();
  }
  async function takeFolder(grant) {
    if (st.mode === "watch") { st.watchFolder = grant; draw(); return; }
    try {
      const list = (await N.call("file.list", { id: grant.id })).filter((g) => !g.dir);
      if (!list.length) { say(`${grant.name} has no files in it.`, "info"); return; }
      setFiles(list, grant);
    } catch (e) { fail(e); }
  }
  function takeFiles(grants) {
    const dir = grants.find((g) => g.dir);
    if (dir) { takeFolder(dir); return; }
    if (st.mode === "watch") st.mode = "files";
    const have = st.folder || (st.run && st.run.over) ? [] : st.files;
    setFiles([...have, ...grants.filter((g) => !have.some((h) => h.id === g.id))], null);
  }
  /** An engine error in the page's words: a hint with command-line syntax in it is left out. */
  const plain = (e) => {
    const m = `${e.message}`.replace(/^[a-z]/, (c) => c.toUpperCase());
    return e.hint && !e.hint.includes("`") ? `${m.replace(/([^.!?])$/, "$1.")} ${e.hint}` : m.replace(/([^.!?])$/, "$1.");
  };
  const fail = (e) => say(plain(e), "err");
  async function pickFolder(set) {
    try { const [g] = await N.pick({ folder: true }); if (g) { set(g); keep(); draw(); } } catch (e) { fail(e); }
  }
  async function start() {
    let job;
    const names = st.files.map((f) => f.name);
    try { job = buildJob(names); } catch (e) { problemNow(e); return; }
    const id = crypto.randomUUID();
    st.rows = st.files.map((g) => newRow(g.name, g.size));
    for (const r of st.rows) r.state = "waiting";
    st.run = { id, done: 0, failed: 0, cancelled: 0, over: false };
    problemNow(null);
    draw();
    N.tellDirty();
    try {
      // The names as the app reads them now: a folder may have changed since it was listed.
      const src = st.folder && st.files.length === st.listed ? { folder: st.folder.id } : { files: st.files.map((f) => f.id) };
      const r = await N.call("batch.start", { run: id, job, out: st.out.id, ...src });
      if (r.files.length !== st.rows.length || r.files.some((n, i) => n !== st.rows[i].name)) {
        const old = new Map(st.rows.map((x) => [x.name, x]));
        st.rows = r.files.map((n) => old.get(n) || Object.assign(newRow(n, null), { state: "waiting" }));
        draw();
      }
    } catch (e) {
      st.run = null;
      for (const r of st.rows) r.state = "";
      draw();
      problemNow(e);
      N.tellDirty();
    }
  }
  const cancel = () => { if (running()) { st.run.stopping = true; drawRun(); N.call("batch.cancel", { run: st.run.id }).catch(fail); } };
  N.on("batch", (d) => {
    if (!st.run || d.run !== st.run.id) return;
    if (d.state === "finished") {
      Object.assign(st.run, { over: true, done: d.done, failed: d.failed, cancelled: d.cancelled });
      for (const r of st.rows) if (r.state === "waiting" || r.state === "running") r.state = "cancelled";
      N.tellDirty();
      draw();
      if (!onScreen()) say(summary(), { kind: d.failed ? "info" : "ok", action: { label: "Show", run: () => S().go("#/batch") } });
      if (S().playSound) S().playSound(d.failed ? "error" : "success");
      return;
    }
    const r = st.rows[d.file];
    if (!r) return;
    if (d.state === "progress") r.part = d.total ? d.done / d.total : 0;
    else {
      r.state = d.state;
      if (d.state === "done") { st.run.done++; r.out = d.out || []; r.note = (d.warnings || []).map((w) => w.message).join(" "); }
      if (d.state === "failed") { st.run.failed++; r.note = plain(d.error); }
    }
    drawRow(r);
    drawRun();
  });
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  function summary() {
    const r = st.run;
    const parts = [`${plural(r.done, "file")} done`];
    if (r.failed) parts.push(`${r.failed} failed`);
    if (r.cancelled) parts.push(`${r.cancelled} cancelled`);
    return parts.join(", ");
  }
  /** Asked before the app closes while files are being worked on. */
  function askStop() {
    return new Promise((resolve) => {
      const done = (yes) => { dlg.close(); dlg.remove(); if (yes) cancel(); resolve(yes); };
      const stay = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Keep running", onClick: () => done(false) });
      const dlg = el("dialog", { class: "sx-dialog nb-ask", "aria-labelledby": "nb-ask-h" },
        el("h2", { id: "nb-ask-h", text: "Stop the batch?" }),
        el("p", { text: "Some files are not done yet. Finished files stay in the output folder." }),
        el("div", { class: "sx-btns" }, stay, el("button", { type: "button", class: "btn btn--primary btn--sm", text: "Stop and close", onClick: () => done(true) })));
      dlg.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
      document.body.append(dlg);
      dlg.showModal();
      stay.focus();
    });
  }

  /* ------------------------------------------------------------------ watching */
  const loadWatches = () => N.call("watch.list").then((r) => { st.watches = r.watches; if (st.mode === "watch") drawWatches(); }).catch(fail);
  N.on("watch", (d) => {
    st.news.set(d.id, d);
    if (st.mode === "watch") drawWatches();
  });
  async function startWatch() {
    let job;
    try { job = buildJob([]); } catch (e) { problemNow(e); return; }
    problemNow(null);
    try {
      const w = await N.call("watch.start", { folder: st.watchFolder.id, out: st.watchOut.id, job });
      say(`Watching ${w.folder.name}`, "ok");
      st.watchFolder = null;
      await loadWatches();
      draw();
    } catch (e) { problemNow(e); }
  }
  async function stopWatch(w) {
    try { await N.call("watch.stop", { id: w.id }); st.news.delete(w.id); await loadWatches(); say(`Stopped watching ${w.folder.name}`, "ok"); } catch (e) { fail(e); }
  }
  /** "PDF: Compress, then save as DOCX", for the list of watches. */
  function sayJob(job) {
    const names = ((job.pipeline && job.pipeline.steps) || []).map((s) => `${FAMILIES[s.tool.split(".")[0]] || ""}: ${nameOf(s.tool)}`);
    if (job.format) names.push(`Save as ${formatName(job.format)}`);
    return names.join(", then ");
  }

  /* ------------------------------------------------------------------ the page */
  const onScreen = () => Boolean(st.ui && st.ui.root.isConnected);
  const formatName = (f) => { const C = window.OXI_CONVERT && window.OXI_CONVERT._names; return (C && C.F[f] && C.F[f][0]) || f.toUpperCase(); };
  const btn = (text, onClick, cls = "btn btn--ghost btn--sm", more = {}) => el("button", { type: "button", class: cls, text, onClick, ...more });
  const panel = (title, ...nodes) => el("section", { class: "sx-panel sx-sec" }, title ? el("h2", { class: "sx-sec__h", text: title }) : null, el("div", { class: "sx-sec__b" }, ...nodes));

  function problemNow(e) {
    const m = st.ui && st.ui.msg;
    if (!m) return;
    m.hidden = !e;
    m.textContent = e ? plain(e) : "";
  }

  /** The formats the chosen files can become: all of them while a step comes first, else what the engine has a route to. */
  function targets() {
    const all = [...new Set([...tools.values()].filter((t) => t.role === "encode" && t.id !== "pdf.encode.raster").map((t) => t.id.split(".").pop()))];
    if (st.mode === "watch" || st.steps.some((s) => s.key) || !st.files.length) return all;
    const from = [...new Set(st.files.map((f) => W().formatOf(manifest, f.name)).filter(Boolean))];
    if (!from.length) return all;
    const native = manifest.modules[0];
    const reach = from.map((f) => new Set([f, ...((native.routes[f] || []).map((r) => r.replace(/^~/, "")))]));
    return all.filter((f) => reach.every((r) => r.has(f)));
  }
  function formatSelect() {
    const C = (window.OXI_CONVERT && window.OXI_CONVERT._names) || { F: {}, GROUPS: [] };
    const can = targets();
    if (st.to && !can.includes(st.to)) { st.to = ""; st.toValues = {}; }
    const groups = C.GROUPS.map((g) => [g, can.filter((f) => C.F[f] && C.F[f][1] === g)]).filter(([, l]) => l.length);
    const sel = el("select", { name: "to" },
      el("option", { value: "", text: st.steps.some((s) => s.key) ? "The format the step gives" : "Choose a format…" }),
      ...groups.map(([g, l]) => el("optgroup", { label: g }, ...l.map((f) => el("option", { value: f, text: formatName(f) })))));
    sel.value = st.to;
    sel.addEventListener("change", () => { st.to = sel.value; st.toValues = {}; drawSteps(); drawRun(); });
    const enc = st.to && encoderOf(st.to);
    return [el("label", { class: "sx-field" }, el("span", { text: st.steps.some((s) => s.key) ? "Save as" : "Convert to" }), sel), ...(enc ? fieldsOf(enc.options, st.toValues) : [])];
  }
  const changed = () => { problemNow(null); drawText(); };
  function fieldsOf(schema, values) {
    const req = (schema && schema.required) || [];
    return Object.entries((schema && schema.properties) || {}).filter(([k]) => k !== "model_dir").map(([k, p]) => {
      const f = fieldOf(k, p, req.includes(k));
      if (values[k] != null) f.def = values[k];
      const node = W().optionField(f, { el, values, changed, enter: act });
      if (p.description) node.title = p.description.replace(/`/g, "");
      return node;
    });
  }
  function passwordField(values, label) {
    const input = el("input", { type: "password", name: "password", value: values.password || "", autocomplete: "off", spellcheck: "false" });
    input.addEventListener("input", () => { values.password = input.value; changed(); });
    return el("label", { class: "sx-field" }, el("span", { text: label || "Password" }), input);
  }
  function specFields(spec, values) {
    const nodes = [];
    const show = () => { for (const [o, n] of nodes) if (o.show) n.hidden = !o.show(values); };
    if (spec.password) nodes.push([{}, passwordField(values)]);
    for (const o of spec.opts || []) {
      const mine = { ...o, remember: false, def: values[o.key] != null ? values[o.key] : o.def };
      nodes.push([o, W().optionField(mine, { el, values, changed: () => { show(); changed(); }, enter: act })]);
    }
    show();
    return nodes.map(([, n]) => n);
  }
  function stepSelect(step) {
    const opt = (value, text) => el("option", { value, text });
    const families = new Map();
    for (const t of tools.values()) {
      if (!["transform", "inspect"].includes(t.role) || NEEDS_MANY.test(t.id)) continue;
      const f = t.id.split(".")[0];
      if (!families.has(f)) families.set(f, []);
      families.get(f).push(t);
    }
    const sel = el("select", { "aria-label": "Tool" },
      opt("", "Choose a tool…"),
      el("optgroup", { label: "Often used" },
        ...(N.vision ? VISION_PICKS.map(([k, t]) => opt(`vision:${k}`, t)) : []),
        ...PICKS.filter(([k]) => W().SPECS[k]).map(([k, t]) => opt(`site:${k}`, t))),
      ...Object.entries(FAMILIES).filter(([f]) => families.has(f)).map(([f, label]) => el("optgroup", { label },
        ...families.get(f).map((t) => opt(`tool:${t.id}`, nameOf(t.id))).sort((a, b) => a.text.localeCompare(b.text)))));
    sel.value = step.key;
    sel.addEventListener("change", () => { step.key = sel.value; step.values = {}; drawSteps(); drawRun(); problemNow(null); });
    return sel;
  }
  function drawSteps() {
    const host = st.ui && st.ui.steps;
    if (!host || !tools) return;
    const list = st.steps.map((s, i) => {
      const spec = s.key && specOf(s.key), t = s.key && toolOf(s.key);
      const help = spec ? spec.help : t ? t.summary : "";
      const fields = spec ? specFields(spec, s.values) : t ? [...(LOCKED.test(t.id) ? [passwordField(s.values)] : []), ...fieldsOf(t.options, s.values)] : [];
      const move = (by) => { const [x] = st.steps.splice(i, 1); st.steps.splice(i + by, 0, x); drawSteps(); drawText(); };
      return el("div", { class: "nb-step" },
        el("div", { class: "nb-step__h" },
          el("span", { text: st.steps.length > 1 ? `Step ${i + 1}` : "Tool" }),
          i ? btn("Up", () => move(-1), "sx-link", { "aria-label": `Move step ${i + 1} up` }) : null,
          btn("Remove", () => { st.steps.splice(i, 1); drawSteps(); drawRun(); }, "sx-link", { "aria-label": `Remove step ${i + 1}` })),
        stepSelect(s),
        help ? el("p", { class: "nb-note", text: /[.!?]$/.test(help) ? help : `${help}.` }) : null,
        ...fields);
    });
    host.replaceChildren(...list, ...formatSelect(),
      btn(st.steps.length ? "Add another tool" : "Use a tool", () => { st.steps.push({ key: "", values: {} }); drawSteps(); const all = host.querySelectorAll(".nb-step select[aria-label]"); if (all.length) all[all.length - 1].focus(); }));
    host.inert = running();
    drawText();
  }
  /** The command line and the recipe, kept up to date while the details are open. */
  function drawText() {
    const u = st.ui;
    if (!u || !tools || !u.details.open) return;
    try {
      const job = buildJob(st.mode === "files" ? st.files.map((f) => f.name) : []);
      const name = (st.mode === "files" && st.files[0] && st.files[0].name) || "input.pdf";
      u.cli.textContent = commandLine(job, name);
      u.yaml.textContent = recipe(job);
      u.copies.hidden = false;
    } catch (e) {
      u.cli.textContent = e.message;
      u.yaml.textContent = "";
      u.copies.hidden = true;
    }
  }
  const folderRow = (label, grant, choose, note) => el("div", { class: "nb-folder" },
    el("span", { class: "nb-folder__t" }, el("b", { text: grant ? grant.name : label }), el("small", { text: grant ? (grant.folder ? `in ${grant.folder}` : "") : note })),
    btn(grant ? "Change…" : "Choose…", choose, "btn btn--ghost btn--sm", { "aria-label": `${label}: choose a folder` }));

  const STATE = { waiting: "Waiting", running: "Working…", done: "Done", failed: "Failed", cancelled: "Cancelled" };
  function drawRow(r) {
    if (!r.el || !r.el.isConnected) return;
    const part = r.state === "running" && r.part ? ` ${Math.round(r.part * 100)} %` : "";
    const first = r.out && r.out[0];
    const more = r.out && r.out.length > 1 ? ` (${r.out.length} files)` : "";
    r.el.dataset.state = r.state;
    r.el.replaceChildren(
      el("span", { title: r.name }, r.name),
      ...(r.state ? [el("small", { class: "nb-state", text: `${STATE[r.state]}${part}${more}` })] : r.size != null ? [el("small", { class: "sx-files__size", text: S().fmtBytes(r.size) })] : []),
      ...(first ? [btn("Open", () => openResult(first), "btn btn--ghost btn--sm", { "aria-label": `Open ${first.name}` }), btn(N.REVEAL, () => N.reveal(first), "btn btn--ghost btn--sm", { "aria-label": `Show ${first.name} in its folder` })] : []),
      ...(!r.state ? [btn("Remove", () => { const i = st.rows.indexOf(r); setFiles(st.files.filter((_, k) => k !== i), st.folder); }, "btn btn--ghost btn--sm", { "aria-label": `Remove ${r.name}` })] : []),
      ...(r.note ? [el("p", { class: r.state === "failed" ? "nb-err" : "nb-note", text: r.note })] : []));
  }
  async function openResult(g) {
    try { S().openFiles([await N.fileFrom(g)]); } catch (e) { fail(e); }
  }
  function drawFiles() {
    const host = st.ui.main;
    const n = st.files.length;
    if (!n) {
      host.replaceChildren(el("div", { class: "sx-drop" },
        el("h2", { class: "sx-drop__title", text: "Drop files or a folder" }),
        el("div", { class: "sx-drop__actions" },
          btn("Choose files…", chooseFiles, "btn btn--primary"),
          btn("Choose a folder…", () => pickFolderFiles(), "btn btn--ghost"))));
      return;
    }
    const list = el("ul", { class: "sx-files nb-files" });
    for (const r of st.rows.slice(0, MAX_ROWS)) { r.el = el("li"); list.append(r.el); }
    if (st.rows.length > MAX_ROWS) list.append(el("li", {}, el("span", { text: `and ${st.rows.length - MAX_ROWS} more` })));
    const busy = running();
    host.replaceChildren(panel(null,
      el("div", { class: "nb-head" },
        el("h2", { class: "sx-sec__h", text: `${plural(st.rows.length, "file")}${st.folder ? ` in ${st.folder.name}` : ""}` }),
        busy ? null : el("div", { class: "sx-btns" },
          btn("Add files…", chooseFiles), btn("Choose a folder…", () => pickFolderFiles()), btn("Remove all", () => setFiles([], null)))),
      list));
    for (const r of st.rows.slice(0, MAX_ROWS)) drawRow(r);
  }
  async function chooseFiles() {
    try { const l = await N.pick({ multiple: true }); if (l.length) takeFiles(l); } catch (e) { fail(e); }
  }
  async function pickFolderFiles() {
    try { const [g] = await N.pick({ folder: true }); if (g) await takeFolder(g); } catch (e) { fail(e); }
  }
  function drawWatches() {
    const u = st.ui;
    if (!u || !u.watches) return;
    const list = st.watches || [];
    u.watches.replaceChildren(panel("Watched folders", list.length ? el("ul", { class: "sx-files nb-files" }, ...list.map((w) => {
      const d = st.news.get(w.id);
      const err = (d && d.error) || (!d && w.error) || null;
      const last = d && d.file ? `${d.file}: ${d.state === "done" ? "done" : d.state === "failed" ? "failed" : "working…"}` : "";
      return el("li", { dataset: { state: err ? "failed" : "running" } },
        el("span", {}, el("b", { text: w.folder.name }), ` → ${w.out.name}`),
        btn("Open results", () => N.reveal(w.out)),
        btn("Stop", () => stopWatch(w), "btn btn--ghost btn--sm", { "aria-label": `Stop watching ${w.folder.name}` }),
        el("p", { class: "nb-note", text: [sayJob(w.job), last].filter(Boolean).join(" · ") }),
        w.kept === false ? el("p", { class: "nb-note", text: "Uses a password, so it stops when you quit." }) : null,
        err ? el("p", { class: "nb-err", text: typeof err === "string" ? err : plain(err) }) : null);
    })) : el("p", { class: "nb-note", text: st.watches ? "None yet." : "Loading…" })));
  }
  function act() {
    if (st.ui && !st.ui.act.disabled) st.ui.act.click();
  }
  /** The main button, the progress line and the output folder. */
  function drawRun() {
    const u = st.ui;
    if (!u || !tools) return;
    const watch = st.mode === "watch";
    const busy = !watch && running();
    const chosen = st.to || st.steps.some((s) => s.key);
    const why = watch
      ? (!st.watchFolder ? "Choose a folder to watch" : !chosen ? "Choose what to do" : !st.watchOut ? "Choose an output folder" : "")
      : (!st.files.length ? "Choose files first" : !chosen ? "Choose what to do" : !st.out ? "Choose an output folder" : "");
    u.act.disabled = Boolean(why) || busy;
    u.act.classList.toggle("is-busy", busy);
    u.actText.textContent = busy ? (st.run.stopping ? "Stopping…" : `${Math.min(st.run.done + st.run.failed + 1, st.rows.length)} of ${st.rows.length}`) : why || (watch ? "Start watching" : `Run on ${plural(st.files.length, "file")}`);
    u.act.classList.toggle("has-progress", busy);
    const part = st.rows.reduce((n, r) => n + (r.state === "running" ? r.part || 0 : 0), 0);
    u.bar.style.width = busy ? `${Math.round(100 * (st.run.done + st.run.failed + part) / st.rows.length)}%` : "0";
    u.cancel.hidden = !busy;
    u.cancel.disabled = Boolean(busy && st.run.stopping);
    const over = !watch && st.run && st.run.over;
    u.result.hidden = !over;
    if (over) u.result.replaceChildren(el("p", { class: `sx-msg ${st.run.failed ? "sx-msg--warn" : "sx-msg--ok"}`, text: `${summary()}.` }), ...(st.run.done ? [btn("Open output folder", () => N.reveal(st.out))] : []));
  }
  function draw() {
    const u = st.ui;
    if (!onScreen() || !tools) return;
    const watch = st.mode === "watch";
    for (const b of u.modes) b.setAttribute("aria-pressed", String(b.dataset.mode === st.mode));
    if (watch) {
      u.watches = el("div");
      u.main.replaceChildren(
        panel("Folder to watch", folderRow("No folder chosen", st.watchFolder, () => pickFolder((g) => { st.watchFolder = g; }), "New files in it are processed as they arrive."),
          el("p", { class: "nb-note", text: "Files already in the folder are left alone. Watching goes on when you open the app again." })),
        u.watches);
      drawWatches();
    } else { u.watches = null; drawFiles(); }
    u.out.replaceChildren(watch
      ? folderRow("No folder chosen", st.watchOut, () => pickFolder((g) => { st.watchOut = g; }), "Files are never replaced.")
      : folderRow("No folder chosen", st.out, () => pickFolder((g) => { st.out = g; }), "Files are never replaced."));
    u.out.inert = !watch && running();
    drawSteps();
    drawRun();
  }

  function page(host) {
    const seg = (mode, text) => el("button", { type: "button", dataset: { mode }, "aria-pressed": "false", text, onClick: () => { if (st.mode === mode) return; st.mode = mode; problemNow(null); draw(); if (mode === "watch") loadWatches(); } });
    const u = { modes: [seg("files", "Files"), seg("watch", "Watch a folder")] };
    u.main = el("div", { class: "sx-wb__main" });
    u.steps = el("div", { class: "sx-sec__b" });
    u.out = el("div");
    u.msg = el("p", { class: "sx-msg sx-msg--err", role: "alert", hidden: true });
    u.actText = el("span");
    u.bar = el("i");
    u.act = el("button", { type: "button", class: "btn btn--primary sx-act", onClick: () => (st.mode === "watch" ? startWatch() : start()) }, el("span", { class: "sx-act__spin", "aria-hidden": "true" }), u.actText, el("span", { class: "sx-act__bar", "aria-hidden": "true" }, u.bar));
    u.cancel = btn("Cancel", cancel, "btn btn--ghost nb-cancel");
    u.result = el("div", { class: "nb-result", role: "status", hidden: true });
    u.cli = el("code");
    u.yaml = el("code");
    const copy = (text, what) => btn(text, () => S().copyText((what === "recipe" ? u.yaml : u.cli).textContent, what));
    u.copies = el("div", { class: "sx-btns" }, copy("Copy command", "command"), copy("Copy recipe", "recipe"));
    u.details = el("details", { class: "nb-cli" }, el("summary", { text: "For the command line" }), el("pre", {}, u.cli), el("pre", {}, u.yaml), u.copies);
    u.details.addEventListener("toggle", drawText);
    u.wb = el("div", { class: "sx-wb is-tallrail nb-wb" }, u.main,
      el("aside", { class: "sx-wb__rail", "aria-label": "What to do" },
        el("section", { class: "sx-panel sx-sec" }, el("h2", { class: "sx-sec__h", text: "What to do" }), u.steps),
        panel("Output folder", u.out),
        el("div", { class: "nb-act" }, u.msg, u.act, u.cancel, u.result), u.details));
    u.root = el("div", { class: "sx-tool nb" },
      el("header", { class: "sx-th" }, el("div", { class: "sx-th__head" }, el("div", { class: "sx-th__txt" },
        el("h1", { tabindex: "-1", text: "Batch" }), el("p", { text: "Do the same to many files, or to every file that lands in a folder." })))),
      el("div", { class: "sx-seg nb-mode", role: "group", "aria-label": "Work on" }, ...u.modes),
      u.wb);
    host.textContent = "";
    host.append(u.root);
    st.ui = u;
    u.wb.classList.toggle("is-rail", u.wb.clientWidth >= 860);
    const ro = new ResizeObserver(() => { if (!u.root.isConnected) { ro.disconnect(); return; } requestAnimationFrame(() => u.wb.classList.toggle("is-rail", u.wb.clientWidth >= 860)); });
    ro.observe(u.wb);
    if (tools) draw(); else {
      u.main.append(el("p", { class: "nb-note", text: "Loading…" }));
      ready().then(draw, (e) => { u.main.replaceChildren(el("p", { class: "sx-msg sx-msg--err", text: e.message })); });
    }
    if (st.mode === "watch") loadWatches();
  }

  N.batch = { page, takeFolder, takeFiles, running, askStop };
})();
