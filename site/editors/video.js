/* Oxibench · video editor (editor:video). See DESIGN.md section 4.
 *
 * Files: video.js (this: state, history, autosave, import, live player, keyboard, layout),
 * video-timeline.js, video-panels.js (media bin, text, transitions, audio, project, inspector,
 * export dialog), video-core.js (model, compositor, audio mix), video-media.js (demux,
 * frame sources), video-mux.js (MP4/WebM muxers), video-export.js (WebCodecs export, GIF),
 * video-sample.js (generated sample media), video-captions.js (automatic captions).
 *
 * Preview: <video> elements (hardware decode) composited on a canvas every frame; sound from
 * Web Audio (AudioBufferSourceNodes scheduled from decoded audio), the same graph the exporter
 * renders offline. Nothing leaves the tab. No innerHTML. */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});
  const HELPERS = ["timestretch", "video-core", "video-grade", "video-fx", "video-media", "video-mux", "video-export", "video-sample", "video-project", "video-timeline", "video-captions", "video-panels"];
  let helpersP = null;
  function loadHelpers() {
    if (!helpersP) {
      helpersP = HELPERS.reduce((p, name) => p.then(() => new Promise((res, rej) => {
        if (document.querySelector(`script[data-ed-video="${name}"]`)) return res();
        const s = document.createElement("script");
        s.src = new URL(`editors/${name}.js`, document.baseURI).href;
        s.dataset.edVideo = name;
        s.onload = () => res();
        s.onerror = () => rej(new Error(`Could not load editors/${name}.js. Check your connection and try again.`));
        document.head.append(s);
      })), Promise.resolve());
      helpersP.catch(() => { helpersP = null; });
    }
    return helpersP;
  }

  /* ------------------------------------------------------------ DOM helpers (shared) */
  const SVGNS = "http://www.w3.org/2000/svg";
  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k === "dataset") Object.assign(node.dataset, v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) node.append(k instanceof Node ? k : String(k));
    return node;
  }
  const ICONS = {
    back: "M15 18l-6-6 6-6", undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3", redo: "M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3",
    play: "M7 4.5v15l12.5-7.5z", pause: "M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z", start: "M6 5v14M18 5l-9 7 9 7z", end: "M18 5v14M6 5l9 7-9 7z",
    prev: "M15 6l-6 6 6 6", next: "M9 6l6 6-6 6", loop: "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3",
    full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", split: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12",
    trash: "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5", copy: "M9 9h11v11H9zM5 15H4V4h11v1", marker: "M6 3h12v18l-6-4-6 4z",
    magnet: "M6 3v8a6 6 0 0 0 12 0V3M6 8h4M14 8h4", zin: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6M11 8v6", zout: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6",
    fit: "M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4", media: "M3 5h18v14H3zM3 9h18M7 5v4M12 5v4M17 5v4M10 12.5v4l3.5-2z",
    text: "M5 7V5h14v2M12 5v14M9 19h6", trans: "M3 5h8v14H3zM13 5h8v14h-8zM9 9l6 6M15 9l-6 6",
    audio: "M9 18V5l12-2v13M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    settings: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6", plus: "M12 5v14M5 12h14",
    upload: "M12 16V4M7 9l5-5 5 5M4 20h16", eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    eyeoff: "M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2",
    vol: "M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.4 5.6a9 9 0 0 1 0 12.8", mute: "M11 5L6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6",
    help: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01", download: "M12 4v12M7 11l5 5 5-5M4 20h16",
    guides: "M3 3h18v18H3zM7 7h10v10H7z", link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
    close: "M18 6L6 18M6 6l12 12", edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z", file: "M14 3H6v18h12V7zM14 3v4h4",
    image: "M3 5h18v14H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 19", video: "M3 6h13v12H3zM16 10l5-3v10l-5-3z",
    sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z", rotl: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5", rotr: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5",
    fliph: "M12 3v18M8 7l-5 5 5 5zM16 7l5 5-5 5z", flipv: "M3 12h18M7 8l5-5 5 5zM7 16l5 5 5-5z",
  };
  const FILLED = new Set(["play", "pause"]);
  function icon(name, size = 18) {
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", size); svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ed-video-ic");
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("d", ICONS[name] || "");
    if (FILLED.has(name)) { path.setAttribute("fill", "currentColor"); }
    else { path.setAttribute("fill", "none"); path.setAttribute("stroke", "currentColor"); path.setAttribute("stroke-width", "1.8"); path.setAttribute("stroke-linecap", "round"); path.setAttribute("stroke-linejoin", "round"); }
    svg.append(path);
    return svg;
  }
  function iconBtn(name, label, onClick, extra = {}) {
    const kbd = extra.kbd ? ` (${extra.kbd})` : "";
    const b = h("button", { type: "button", class: `ed-video-ib ${extra.class || ""}`, "aria-label": label, title: label + kbd, onClick, ...(extra.attrs || {}) }, icon(name, extra.size || 18));
    if (extra.text) b.append(h("span", { text: extra.text }));
    return b;
  }
  const fmtTime = (t, fps) => {
    t = Math.max(0, t || 0) + 1e-6; // 1.9999999 is 0:02
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    const base = `${m}:${String(s).padStart(2, "0")}`;
    if (!fps) return base;
    const f = Math.floor((t - Math.floor(t)) * fps + 1e-6);
    return `${base}.${String(f).padStart(2, "0")}`;
  };
  const fmtDur = (t) => (t < 60 ? `${(Math.round(t * 10) / 10).toFixed(1)} s` : fmtTime(t));
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
  const hasTextSelection = () => { try { const s = window.getSelection(); return Boolean(s && !s.isCollapsed && String(s).trim()); } catch { return false; } };
  const isTyping = (e) => { const t = e.target; return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && !(t.type === "range" || t.type === "checkbox" || t.type === "button"); };

  /* ------------------------------------------------------------ IndexedDB autosave */
  const kv = window.OXI_EDSTORE.database("oxi-video-editor", ["blobs", "kv"]).scope("");
  const DB = {
    get: (store, key) => kv.get(key, store),
    keys: (store) => kv.keys(store),
    put: (store, key, val) => kv.set(key, val, store),
    del: (store, key) => kv.del(key, store),
    clear: async (store) => kv.del(await kv.keys(store), store),
  };

  /* ------------------------------------------------------------ the editor */
  EDITORS.video = function openVideoEditor(mount, ctx) {
    const root = h("div", { class: "ed-video", tabindex: "-1" }, h("div", { class: "ed-video-boot", role: "status", text: "Opening the video editor…" }));
    mount.append(root);
    let alive = true;
    const cleanups = [];
    const cleanup = () => {
      if (!alive) return;
      alive = false;
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
      root.remove();
    };
    loadHelpers().then(() => { if (alive) start(root, ctx, cleanups, () => alive); }).catch((err) => {
      if (!alive) return;
      console.error(err);
      root.textContent = "";
      root.append(h("div", { class: "sx-msg sx-msg--err ed-video-boot", text: err.message || String(err) }));
    });
    return cleanup;
  };

  function start(root, ctx, cleanups, isAlive) {
    const V = window.OXI_VIDEO;
    const onWin = (type, fn, opts) => { window.addEventListener(type, fn, opts); cleanups.push(() => window.removeEventListener(type, fn, opts)); };
    const toast = (text, kind) => { try { ctx.toast ? ctx.toast(text, kind) : console.info(text); } catch { /* shell gone */ } };

    /* ---------------- state */
    const app = {
      V, h, icon, iconBtn, fmtTime, fmtDur, fmtBytes, ctx, toast,
      project: V.newProject(),
      rt: new Map(),           // media id -> runtime {blob,url,info,bitmap,thumbs,peaks,audio,status,demux}
      sel: new Set(),          // selected clip ids
      t: 0,
      playing: false,
      rate: 1,
      pps: 60,                 // timeline pixels per second
      snap: true,
      guides: false,
      listeners: {},
      on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); return () => { this.listeners[ev] = this.listeners[ev].filter((x) => x !== fn); }; },
      generation: 0,           // goes up when another project takes this one's place
      emit(ev, arg) { for (const fn of this.listeners[ev] || []) { try { fn(arg); } catch (e) { console.error(e); } } },
    };
    window.__oxiVideoApp = app; // for the dev test scripts in site/scripts/dev
    cleanups.push(() => { if (window.__oxiVideoApp === app) window.__oxiVideoApp = null; });

    cleanups.push(() => app.emit("dispose"));
    const replaced = () => { app.generation++; app.emit("replaced"); };

    const removedMedia = new Set(); // removed from the bin (undo can bring them back)

    /* ---------------- history */
    const past = [], future = [];
    const LIMIT = 150;
    const snap = () => JSON.stringify(app.project);
    let pending = null;
    app.begin = () => { if (pending === null) pending = snap(); };
    app.commit = (opts = {}) => {
      V.layout(app.project);
      const before = pending;
      pending = null;
      if (before !== null && before !== snap()) { past.push(before); if (past.length > LIMIT) past.shift(); future.length = 0; }
      changed(opts);
    };
    /** Apply an edit with one undo step. */
    app.edit = (fn, opts = {}) => {
      const before = pending !== null ? pending : snap();
      pending = null;
      fn(app.project);
      V.layout(app.project);
      if (before !== snap()) { past.push(before); if (past.length > LIMIT) past.shift(); future.length = 0; }
      changed(opts);
    };
    /** Live change without a history step (slider drag); call app.commit() at the end. */
    app.live = (fn, opts = {}) => { app.begin(); fn(app.project); V.layout(app.project); changed({ ...opts, live: true }); };
    const restore = (json) => {
      const keep = app.project.media, keepQueue = app.project.exportQueue;
      app.project = JSON.parse(json);
      // The export queue is not part of undo either: it stays as it is.
      if (keepQueue) app.project.exportQueue = keepQueue; else delete app.project.exportQueue;
      // Imported media is not part of undo: keep items imported after that snapshot.
      for (const m of app.project.media) removedMedia.delete(m.id);
      for (const m of keep) if (!app.project.media.some((x) => x.id === m.id) && app.rt.has(m.id) && !removedMedia.has(m.id)) app.project.media.push(m);
      for (const id of [...app.sel]) if (!app.project.clips.some((c) => c.id === id)) app.sel.delete(id);
      changed({ structural: true });
      app.emit("select");
    };
    app.undo = () => { if (!past.length) return; pending = null; future.push(snap()); restore(past.pop()); toast("Undone"); };
    app.redo = () => { if (!future.length) return; past.push(snap()); restore(future.pop()); toast("Redone"); };
    app.canUndo = () => past.length > 0;
    app.canRedo = () => future.length > 0;
    function changed(opts = {}) {
      app.dirty = true;
      app.emit("change", opts);
      touch(!opts.quiet);
      if (app.playing && !opts.live) player.reschedule();
      updateTop();
    }

    /* ---------------- selection */
    app.select = (ids, mode = "set") => {
      if (mode === "set") app.sel = new Set(ids);
      else if (mode === "toggle") for (const id of ids) app.sel.has(id) ? app.sel.delete(id) : app.sel.add(id);
      else if (mode === "add") for (const id of ids) app.sel.add(id);
      app.emit("select");
      app.dirty = true;
    };
    app.selected = () => app.project.clips.filter((c) => app.sel.has(c.id));
    app.clip = (id) => app.project.clips.find((c) => c.id === id);
    app.media = (id) => app.project.media.find((m) => m.id === id);
    app.duration = () => V.duration(app.project);
    /** The moment to show: resting at the very end of the project shows its last frame, not the black after it. */
    app.showT = () => {
      const d = app.duration();
      return !app.playing && d > 0 && app.t >= d - 1e-6 ? Math.max(0, d - 0.5 / (app.project.settings.fps || 30)) : app.t;
    };

    /* ---------------- autosave */
    const hasWork = () => app.project.clips.length > 0 || app.project.media.length > 0;
    const touch = (edited) => { if (app.frame) app.frame.touch(edited); };
    /** Save soon without an undo step (for things that are not edits, such as the export queue). */
    app.saveSoon = () => touch(false);
    /** The files of the project, stored as soon as they open: media id -> { p: the write, ok, write() }. */
    const kept = new Map();
    function keepMedia(m, blob) {
      const e = { ok: false, err: null, p: null };
      e.write = () => (e.p = DB.put("blobs", m.id, { blob, name: m.name, type: blob.type }).then(() => { e.ok = true; e.write = null; }, (x) => { e.err = x; }));
      kept.set(m.id, e);
      e.write();
    }
    /** Saved means the project and every file it uses are stored. */
    async function saveProject() {
      const files = app.project.media.map((m) => kept.get(m.id)).filter((e) => e && !e.ok);
      const name = (nameEl.value.trim() || app.project.name).slice(0, 200); // what is being typed counts
      await DB.put("kv", "project", { json: JSON.stringify({ ...app.project, name }), saved: Date.now() });
      for (const e of files) {
        await e.p;
        if (!e.ok) await e.write();
        if (!e.ok) throw e.err;
      }
    }

    /* ---------------- audio context */
    let ac = null;
    app.audioCtx = () => {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        ac = new AC({ latencyHint: "interactive" });
        app.master = ac.createGain();
        app.master.connect(ac.destination);
      }
      return ac;
    };
    cleanups.push(() => { if (ac) ac.close().catch(() => {}); });

    /* ---------------- media import */
    const KIND = (f) => {
      const t = (f.type || "").toLowerCase(), n = (f.name || "").toLowerCase();
      if (t.startsWith("video/") || /\.(mp4|m4v|mov|qt|webm|mkv|avi|ogv|3gp)$/.test(n)) return "video";
      if (t.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/.test(n)) return "image";
      if (t.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/.test(n)) return "audio";
      if (/\.(srt|vtt)$/.test(n) || t === "text/vtt" || t === "application/x-subrip") return "subs";
      if (/\.oxivideo(\.json)?$/.test(n)) return "project";
      if (/\.cube$/.test(n)) return "lut";
      return null;
    };
    // Hostile-input limits: beyond these a file gets a plain message instead of exhausting the tab.
    const LIMITS = { decodeBytes: 1024 * 1024 * 1024, audioBytes: 1024 * 1024 * 1024, imageBytes: 200 * 1024 * 1024, imagePixels: 100e6, imageSide: 16384, captionBytes: 5 * 1024 * 1024, videoSeconds: 6 * 3600 };
    app.LIMITS = LIMITS;
    app.rtOf = (id) => app.rt.get(id);
    const loadVideoEl = (url) => new Promise((res, rej) => {
      const v = document.createElement("video");
      v.muted = true; v.preload = "metadata"; v.playsInline = true;
      const timer = setTimeout(() => rej(new Error("timeout")), 15000);
      v.addEventListener("loadedmetadata", async () => {
        clearTimeout(timer);
        if (!isFinite(v.duration)) {
          // MediaRecorder WebM has no duration: seek far to learn it.
          await new Promise((r) => { v.addEventListener("durationchange", r, { once: true }); v.currentTime = 1e9; setTimeout(r, 3000); });
          v.currentTime = 0;
        }
        res(v);
      }, { once: true });
      v.addEventListener("error", () => { clearTimeout(timer); rej(new Error("cannot play")); }, { once: true });
      v.src = url;
    });

    async function engineRemux(file, format) {
      const B = window.OXI_WASM_BRIDGE;
      if (!B) throw new Error("The engine is not available on this page.");
      const manifest = await B.loadManifest();
      const mod = B.pickModule(manifest, { tools: ["video.remux"] });
      const { client } = await B.getClient();
      const r = await client.run({ pipeline: { steps: [{ tool: "video.remux", opts: { format } }] } }, [{ name: file.name, data: await file.arrayBuffer() }], mod ? { module: mod.name } : {}).result;
      const out = (r.outputs || []).find((o) => o.data);
      if (!out) throw new Error("The engine could not convert this file.");
      return new File([out.data], file.name.replace(/\.[^.]+$/, "") + "." + format, { type: format === "mp4" ? "video/mp4" : "video/webm" });
    }

    app.engineRemux = engineRemux;
    /** Run one engine job on a single input; returns the first output {name, data}. `handle.cancel()` is exposed through opts.onHandle. */
    app.engineRun = async (job, name, data, { inFmt, outFmt, tools, onEvent, onHandle } = {}) => {
      const B = window.OXI_WASM_BRIDGE;
      if (!B) throw new Error("The in-browser engine is not available on this page.");
      const manifest = await B.loadManifest();
      const mod = B.pickModule(manifest, { tools: tools || [], inFmts: inFmt ? [inFmt] : [], outFmt: outFmt || null });
      if (!mod) throw new Error("This build of the engine has no module for that file type.");
      const { client } = await B.getClient();
      const hnd = client.run(job, [{ name, data }], { module: mod.name, onEvent });
      if (onHandle) onHandle(hnd);
      const res = await hnd.result;
      const out = (res.outputs || []).find((o) => o.data);
      if (!out) { const f = res.summary && res.summary.failures && res.summary.failures[0]; throw new Error(f && f.message ? f.message : "The engine produced no output."); }
      return out;
    };
    /** True when the engine manifest lists an MP3 encoder (the export dialog offers MP3 only then). */
    app.engineHasMp3 = async () => {
      try {
        const B = window.OXI_WASM_BRIDGE;
        if (!B) return false;
        const man = await B.loadManifest();
        return (man.modules || []).some((m) => (m.writes || []).includes("mp3") && (m.tools || []).includes("audio.encode.mp3"));
      } catch { return false; }
    };
    async function decodeAudio(blob) {
      if (blob.size > LIMITS.decodeBytes) return null; // decoding reads the whole file into memory
      try {
        const buf = await blob.arrayBuffer();
        return await app.audioCtx().decodeAudioData(buf);
      } catch { return null; }
    }

    /** Media metadata lives in the project; undo can swap the object, so update both. */
    const setMeta = (m, fields) => { Object.assign(m, fields); const cur = app.media(m.id); if (cur && cur !== m) Object.assign(cur, fields); };
    /** Fill the runtime entry of a media item: playable URL, size, thumbnails, audio. */
    /* ---------------- preview copies (proxies) */
    // A clip bigger than 1080p seeks about ten times faster in the preview from a 720p copy (measured in Chrome on
    // a 12 s 4K H.264 clip: 113 ms median seek on the original, 11 ms on the copy; the copy took 1.4 s to make).
    // Copies are made one at a time in the background, kept for this session, and never used for the export.
    const PROXY_PREF = "oxi-video-proxies";
    let closed = false;
    cleanups.push(() => { closed = true; });
    app.proxiesOn = () => { try { return localStorage.getItem(PROXY_PREF) !== "off"; } catch { return true; } };
    app.setProxies = (on) => {
      try { localStorage.setItem(PROXY_PREF, on ? "on" : "off"); } catch { /* private mode */ }
      for (const m of app.project.media) { const r = app.rt.get(m.id); if (!r) continue; if (on) queueProxy(m); else if (r.proxyUrl) { URL.revokeObjectURL(r.proxyUrl); r.proxyUrl = null; r.proxyFile = null; r.proxyState = null; } }
      app.dirty = true; app.emit("media");
    };
    const needsProxy = (m) => m.kind === "video" && (m.width || 0) * (m.height || 0) > 1920 * 1088 * 1.05;
    // Copies are also kept in the browser's private file storage (OPFS), so the next visit does not make them
    // again. Up to PROXY_CAP in all; the least recently used go first. The Project panel can clear them.
    const PROXY_DIR = "oxi-video-proxies", PROXY_CAP = 2 * 1024 ** 3;
    const proxyKey = (m, blob) => `v1-${String(m.id).replace(/[^a-z0-9_-]/gi, "")}-${blob.size}.mp4`;
    async function proxyDir() {
      try { return await (await navigator.storage.getDirectory()).getDirectoryHandle(PROXY_DIR, { create: true }); } catch { return null; }
    }
    async function proxyUsed(upd) {
      let used = {};
      try { used = (await DB.get("kv", "proxyUsed")) || {}; } catch { /* storage blocked */ }
      if (upd) { upd(used); try { await DB.put("kv", "proxyUsed", used); } catch { /* storage blocked */ } }
      return used;
    }
    async function savedProxy(key) {
      const dir = await proxyDir();
      if (!dir) return null;
      try { const f = await (await dir.getFileHandle(key)).getFile(); if (!f.size) return null; await proxyUsed((u) => { u[key] = Date.now(); }); return f; } catch { return null; }
    }
    /** Keep a copy; then drop the least recently used ones until the total fits the cap. */
    async function keepProxy(key, blob) {
      const dir = await proxyDir();
      if (!dir) return false;
      try {
        const w = await (await dir.getFileHandle(key, { create: true })).createWritable();
        await w.write(blob); await w.close();
      } catch { try { await dir.removeEntry(key); } catch { /* not there */ } return false; }
      const used = await proxyUsed((u) => { u[key] = Date.now(); });
      const list = await app.proxyStore.list();
      let total = list.reduce((a, x) => a + x.size, 0);
      list.sort((a, b) => (used[a.name] || a.modified) - (used[b.name] || b.modified));
      const gone = new Set();
      for (const x of list) {
        if (total <= app.proxyStore.cap) break;
        if (x.name === key) continue;
        try { await dir.removeEntry(x.name); total -= x.size; gone.add(x.name); } catch { /* in use */ }
      }
      await proxyUsed((u) => { for (const k of Object.keys(u)) if (gone.has(k) || !list.some((x) => x.name === k)) delete u[k]; });
      app.emit("proxystore");
      return true;
    }
    app.proxyStore = {
      cap: PROXY_CAP,
      async list() {
        const dir = await proxyDir();
        const out = [];
        if (!dir) return out;
        try { for await (const [name, hd] of dir.entries()) { if (hd.kind !== "file") continue; try { const f = await hd.getFile(); out.push({ name, size: f.size, modified: f.lastModified }); } catch { /* gone */ } } } catch { /* not allowed */ }
        return out;
      },
      async usage() { const l = await this.list(); return { count: l.length, bytes: l.reduce((a, x) => a + x.size, 0) }; },
      /** Delete every kept copy (the ones in use this session stay until the page closes). */
      async clear() {
        const dir = await proxyDir();
        let n = 0;
        if (dir) for (const x of await this.list()) { try { await dir.removeEntry(x.name); n++; } catch { /* in use */ } }
        try { await DB.del("kv", "proxyUsed"); } catch { /* storage blocked */ }
        app.emit("proxystore");
        return n;
      },
    };
    let proxyQ = Promise.resolve();
    function loadTranscode() {
      if (V.toH264) return Promise.resolve();
      return new Promise((ok, fail) => {
        const sc = document.createElement("script");
        sc.src = new URL("editors/video-transcode.js", document.baseURI).href;
        sc.onload = () => ok(); sc.onerror = () => fail(new Error("transcode"));
        document.head.append(sc);
      });
    }
    function queueProxy(m) {
      const r = app.rt.get(m.id);
      if (!r || r.status !== "ready" || r.proxyUrl || r.proxyState || !needsProxy(m) || !app.proxiesOn()) return;
      r.proxyState = "queued"; r.proxyP = 0;
      const live = () => !closed && app.rt.get(m.id) === r && app.proxiesOn();
      proxyQ = proxyQ.then(async () => {
        if (!live()) { r.proxyState = null; return; }
        const key = proxyKey(m, r.blob);
        const kept = await savedProxy(key);
        if (kept && live()) {
          r.proxyUrl = URL.createObjectURL(kept);
          r.proxyFile = kept; r.proxyKept = true;
          const u = r.proxyUrl;
          cleanups.push(() => URL.revokeObjectURL(u));
          r.proxyState = "ready";
          app.dirty = true; app.emit("media");
          return;
        }
        r.proxyState = "making"; app.emit("media");
        let last = 0;
        try {
          await loadTranscode();
          const f = await V.toH264(r.blob, { maxSide: 720, bpp: 0.1, cancelled: () => !live(), onProgress: (i, n) => {
            r.proxyP = n ? i / n : 0;
            const now = performance.now();
            if (now - last > 400) { last = now; app.emit("media"); }
          } });
          if (!f || !live()) { r.proxyState = live() ? "failed" : null; return; }
          r.proxyUrl = URL.createObjectURL(f);
          r.proxyFile = f;
          const u = r.proxyUrl;
          cleanups.push(() => URL.revokeObjectURL(u));
          r.proxyState = "ready";
          app.dirty = true;
          r.proxyKept = await keepProxy(key, f);
        } catch { r.proxyState = live() ? "failed" : null; }
        app.emit("media");
      });
    }
    app.queueProxy = queueProxy;

    /* ---------------- stabilise: measure the camera shake once per video, kept in this browser */
    let stabQ = Promise.resolve();
    app.analyseStab = (mid) => {
      const r = app.rt.get(mid), m = app.media(mid);
      if (!r || !m || m.kind !== "video" || r.status !== "ready" || V.stabTracks.has(mid) || r.stabState === "making" || r.stabState === "queued") return stabQ;
      r.stabState = "queued"; r.stabP = 0;
      const live = () => !closed && app.rt.get(mid) === r;
      const key = `stab:${mid}:${r.blob.size}`;
      stabQ = stabQ.then(async () => {
        if (!live()) return;
        let kept = null;
        try { kept = await DB.get("kv", key); } catch { /* storage blocked */ }
        if (kept && Array.isArray(kept.x) && kept.x.length === (kept.y || []).length && kept.fps > 0) {
          V.stabTracks.set(mid, kept); r.stabState = "ready"; app.dirty = true; app.emit("media"); return;
        }
        r.stabState = "making"; app.emit("media");
        let last = 0, tr = null;
        try {
          await loadTranscode();
          tr = await V.motionPath(r.blob, { fps: 30, cancelled: () => !live(), onProgress: (i, n) => {
            r.stabP = n ? i / n : 0;
            const now = performance.now();
            if (now - last > 300) { last = now; app.emit("media"); }
          } });
        } catch { tr = null; }
        if (!live()) return;
        if (!tr) { r.stabState = "failed"; toast(`${m.name}: this browser cannot read the frames to stabilise it.`, "warn"); app.emit("media"); return; }
        V.stabTracks.set(mid, tr);
        r.stabState = "ready";
        DB.put("kv", key, tr).catch(() => {});
        app.dirty = true;
        app.emit("media");
      });
      return stabQ;
    };

    async function prepareMedia(m, blob) {
      const r = { blob, url: URL.createObjectURL(blob), status: "loading", thumbs: [], peaks: null, audio: null, bitmap: null, info: m };
      app.rt.set(m.id, r);
      cleanups.push(() => URL.revokeObjectURL(r.url));
      app.emit("media");
      try {
        if (m.kind === "image") {
          if (blob.size > LIMITS.imageBytes) throw Object.assign(new Error(`${m.name} is ${fmtBytes(blob.size)}, too large for a picture here. Pictures up to ${fmtBytes(LIMITS.imageBytes)} work.`), { code: "E-VIDEO-TOO-LARGE" });
          const img = new Image();
          img.src = r.url;
          try { await img.decode(); }
          catch { throw Object.assign(new Error(`${m.name} could not be read as a picture. It may be damaged or not an image.`), { code: "E-VIDEO-CORRUPT" }); }
          const iw = img.naturalWidth, ih = img.naturalHeight;
          if (iw > LIMITS.imageSide || ih > LIMITS.imageSide || iw * ih > LIMITS.imagePixels) throw Object.assign(new Error(`${m.name} is ${iw}×${ih} pixels, more than this editor can hold (100 megapixels). Make it smaller and try again.`), { code: "E-VIDEO-TOO-LARGE" });
          r.bitmap = await createImageBitmap(img);
          setMeta(m, { width: r.bitmap.width, height: r.bitmap.height });
          r.thumbs = [{ t: 0, bmp: await createImageBitmap(r.bitmap, { resizeHeight: 54, resizeQuality: "medium" }) }];
          r.status = "ready";
        } else if (m.kind === "audio") {
          if (blob.size > LIMITS.audioBytes) throw Object.assign(new Error(`${m.name} is ${fmtBytes(blob.size)}. Sound files up to ${fmtBytes(LIMITS.audioBytes)} can be edited here; cut it into parts first.`), { code: "E-VIDEO-TOO-LARGE" });
          r.audio = await decodeAudio(blob);
          if (!r.audio) throw Object.assign(new Error("This browser cannot decode this audio file. Try MP3, WAV, M4A, OGG or FLAC."), { code: "E-VIDEO-AUDIO-DECODE" });
          setMeta(m, { duration: r.audio.duration, hasAudio: true });
          r.peaks = V.peaks(r.audio);
          r.status = "ready";
        } else {
          let v;
          try { v = await loadVideoEl(r.url); }
          catch {
            v = null;
          }
          if (!v || !v.videoWidth) {
            // Not playable as is. Find the codec and, when the container is the problem, let
            // the engine rewrite it (MKV -> MP4/WebM) without re-encoding.
            let d = null;
            try { d = await V.demux(blob); } catch { d = null; }
            if (!(d && d.video) && d && d.videoCodecName) {
              const raw = String(d.videoCodecName);
              const named = { apch: "ProRes", apcn: "ProRes", apcs: "ProRes", apco: "ProRes", ap4h: "ProRes 4444", ap4x: "ProRes 4444 XQ", mp4v: "MPEG-4 Part 2", "V_MPEG4/ISO/ASP": "MPEG-4 Part 2", V_MPEG2: "MPEG-2", "V_MS/VFW/FOURCC": "a Windows (VfW)", s263: "H.263", jpeg: "Motion JPEG", mjpa: "Motion JPEG", V_MJPEG: "Motion JPEG", dvh1: "Dolby Vision", hevc: "HEVC (H.265)", V_THEORA: "Theora" }[raw] || raw.replace(/[^\w./ -]/g, "").slice(0, 24).toUpperCase();
              throw Object.assign(new Error(`${m.name} uses the ${named} video codec, which this browser cannot play. Convert it to MP4 (H.264) and try again.`), { code: "E-VIDEO-CODEC" });
            }
            if (!(d && d.video)) {
              // No picture track. Sound only (for example an Opus-only .webm)? Then it is an audio file.
              const buf = await decodeAudio(blob);
              if (buf) {
                setMeta(m, { kind: "audio", duration: buf.duration, hasAudio: true, width: 0, height: 0 });
                r.audio = buf; r.peaks = V.peaks(buf); r.status = "ready";
                toast(`${m.name} has sound but no picture, so it was added as audio.`);
                app.emit("media"); app.emit("change", { media: true });
                return r;
              }
              throw Object.assign(new Error(`${m.name} could not be read. It may be damaged or not a video. If it plays elsewhere, export it again as MP4 (H.264).`), { code: "E-VIDEO-CORRUPT" });
            }
            const codec = d && d.videoCodecName;
            if (codec === "hevc" && !(d.video && (await V.DecoderSource.supported(d.video)))) {
              throw Object.assign(new Error("This browser cannot play HEVC (H.265). Use Safari or Chrome, or convert it to H.264 first."), { code: "E-VIDEO-HEVC" });
            }
            const target = codec === "h264" || codec === "hevc" ? "mp4" : codec ? "webm" : null;
            if (!target) throw Object.assign(new Error(`This browser cannot play ${m.name}, and the engine does not know its video format. Convert it to MP4 (H.264) and try again.`), { code: "E-VIDEO-UNPLAYABLE" });
            r.status = "converting"; app.emit("media");
            let conv;
            try { conv = await engineRemux(blob instanceof File ? blob : new File([blob], m.name), target); }
            catch (e) { throw Object.assign(new Error(`This browser cannot play ${m.name}, and converting it did not work (${(e && e.message) || "engine error"}). The file may be damaged. Convert it to MP4 (H.264) and try again.`), { code: "E-VIDEO-REMUX" }); }
            URL.revokeObjectURL(r.url);
            r.blob = conv; r.url = URL.createObjectURL(conv);
            cleanups.push(() => URL.revokeObjectURL(r.url));
            setMeta(m, { size: conv.size, converted: target });
            v = await loadVideoEl(r.url).catch(() => null);
            if (!v || !v.videoWidth) throw Object.assign(new Error(`${m.name} uses ${codec ? codec.toUpperCase() : "a codec"} that this browser cannot play, even after the engine repacked it. Convert it to MP4 (H.264) and try again.`), { code: "E-VIDEO-UNPLAYABLE" });
            keepMedia(m, conv);
          }
          if (!(v.duration > 0) || v.duration > LIMITS.videoSeconds) throw Object.assign(new Error(`${m.name} reports a length of ${isFinite(v.duration) ? fmtDur(v.duration) : "unknown"}, which this editor cannot use. The file may be damaged.`), { code: "E-VIDEO-CORRUPT" });
          setMeta(m, { duration: v.duration, width: v.videoWidth, height: v.videoHeight });
          r.status = "ready";
          app.emit("media");
          makeThumbs(m, r, v);
          queueProxy(m);
          if (app.project.clips.some((c) => c.media === m.id && c.stab && c.stab.on)) app.analyseStab(m.id);
          if (r.blob.size > LIMITS.decodeBytes) toast(`${m.name} is ${fmtBytes(r.blob.size)}: its sound is too large to load in the browser, so the clip is silent here.`, "warn");
          decodeAudio(r.blob).then((buf) => {
            r.audio = buf; r.audioDone = true; setMeta(m, { hasAudio: Boolean(buf) });
            if (buf) r.peaks = V.peaks(buf);
            app.emit("media"); app.dirty = true; app.emit("change", { media: true });
          });
        }
      } catch (e) {
        r.status = "error"; r.error = e.message || String(e); r.code = e.code || "E-VIDEO-IMPORT";
      }
      app.emit("media");
      app.emit("change", { media: true });
      return r;
    }
    const thumbQueue = [];
    let thumbBusy = false;
    function makeThumbs(m, r, v) {
      thumbQueue.push([m, r, v]);
      if (!thumbBusy) runThumbs();
    }
    async function runThumbs() {
      thumbBusy = true;
      while (thumbQueue.length && isAlive()) {
        const [m, r, v] = thumbQueue.shift();
        const d = m.duration || 0;
        const step = Math.max(0.5, d / 90);
        const H = 54, W = Math.max(8, Math.round((H * (m.width || 16)) / (m.height || 9)));
        for (let t = 0; t < d && isAlive(); t += step) {
          await new Promise((res) => {
            const done = () => { clearTimeout(tm); res(); };
            const tm = setTimeout(done, 1500);
            v.addEventListener("seeked", done, { once: true });
            v.currentTime = Math.min(d - 0.01, t + 0.01);
          });
          try { r.thumbs.push({ t, bmp: await createImageBitmap(v, { resizeWidth: W, resizeHeight: H, resizeQuality: "low" }) }); } catch { /* frame not ready */ }
          if (r.thumbs.length === 1 || r.thumbs.length % 8 === 0) app.emit("media");
        }
        app.emit("media");
        v.removeAttribute("src"); v.load();
      }
      thumbBusy = false;
    }

    /** Import files into the media bin. Returns the new media items. */
    app.importFiles = async (files, opts = {}) => {
      const added = [], relinked = [];
      for (const f of files) {
        const kind = KIND(f);
        if (kind === "subs") { await app.importCaptions(f); continue; }
        if (kind === "project") { await app.openProjectFile(f); continue; }
        if (kind === "lut") { await app.importLut(f); continue; }
        if (!kind) { toast(`${f.name}: not a video, image, audio or caption file.`, "warn"); continue; }
        // A file the project is missing (a project saved without media, or storage cleared): link it again.
        const lost = app.project.media.find((m) => app.rt.get(m.id)?.missing && m.name === f.name && (!m.size || m.size === f.size || m.converted));
        if (lost) { relinked.push([lost, prepareMedia(lost, f)]); continue; }
        const m = { id: V.uid("m"), name: f.name || `${kind}`, kind, size: f.size, mime: f.type, duration: kind === "image" ? 0 : 0, width: 0, height: 0, hasAudio: kind === "audio" };
        app.project.media.push(m);
        added.push([m, prepareMedia(m, f)]);
      }
      app.emit("media");
      const ready = [];
      for (const [m, p] of added) {
        const r = await p;
        if (r.status === "error") toast(`${m.name}: ${r.error}`, "err");
        else {
          ready.push(m);
          // Only files that opened are kept for session restore (a broken 3 GB file is not copied into storage).
          if (!m.converted) keepMedia(m, r.blob);
        }
      }
      for (const [m, p] of relinked) {
        const r = await p;
        if (r.status === "error") toast(`${m.name}: ${r.error}`, "err");
        else { keepMedia(m, r.blob); toast(`Linked ${m.name} again.`); }
      }
      if (relinked.length) { app.dirty = true; app.emit("change", { media: true }); }
      touch();
      const autoAdd = opts.addToTimeline ?? app.project.clips.length === 0;
      if (autoAdd && ready.length) app.edit(() => { for (const m of ready) addMediaClip(m, null, null); });
      else if (ready.length && !opts.quiet) toast(ready.length === 1 ? `Added ${ready[0].name} to your media.` : `Added ${ready.length} files to your media.`);
      return ready;
    };

    /* ---------------- clip creation helpers (used by the panels and the timeline) */
    function trackFree(p, trackId, a, b, except) {
      return !p.clips.some((c) => c.track === trackId && c !== except && !(except && except.length && except.includes(c)) && c.start < b - 1e-6 && V.clipEnd(c) > a + 1e-6);
    }
    /** A track of `kind` free over [a,b), preferring `prefer`; adds one when none is. */
    function freeTrack(p, kind, a, b, prefer, except) {
      if (prefer) { const t = p.tracks.find((x) => x.id === prefer && x.kind === kind); if (t && trackFree(p, t.id, a, b, except)) return t.id; }
      const list = p.tracks.filter((x) => x.kind === kind);
      if (kind === "overlay") list.reverse(); // nearest to main first
      for (const t of list) if (trackFree(p, t.id, a, b, except)) return t.id;
      return addTrack(p, kind);
    }
    function addTrack(p, kind) {
      const n = p.tracks.filter((x) => x.kind === kind).length + 1;
      const t = { id: V.uid(kind === "audio" ? "au" : "ov"), kind, name: `${kind === "audio" ? "Audio" : "Overlay"} ${n}`, volume: 1, muted: false, hidden: false };
      if (kind === "overlay") p.tracks.unshift(t); else p.tracks.push(t);
      return t.id;
    }
    app.freeTrack = freeTrack;
    app.addTrack = (kind) => app.edit((p) => addTrack(p, kind));
    function newClip(fields) {
      return JSON.parse(JSON.stringify({ ...V.CLIP_DEFAULTS, id: V.uid("c"), ...fields }));
    }
    app.newClip = newClip;
    /** Put a media item on the timeline. track null = automatic; at null = end of main / playhead. */
    function addMediaClip(m, trackId, at) {
      const p = app.project;
      const r = app.rt.get(m.id);
      if (!r || r.status === "error") return null;
      let kind = m.kind;
      let track = trackId ? p.tracks.find((t) => t.id === trackId) : null;
      if (kind === "audio" && track && track.kind !== "audio") track = null;
      if (track && track.kind === "audio" && kind !== "audio") {
        if (kind === "video" && m.hasAudio) kind = "audio"; else track = null;
      }
      const dur = kind === "image" ? 4 : m.duration || 1;
      const c = newClip({ type: kind, media: m.id, in: 0, out: dur });
      if (!track) track = p.tracks.find((t) => t.id === (kind === "audio" ? null : "main")) || null;
      if (kind === "audio") {
        const start = at ?? 0;
        c.start = start;
        c.track = freeTrack(p, "audio", start, start + dur, trackId);
      } else if (!track || track.kind === "main") {
        c.track = "main";
        const main = V.mainClips(p);
        if (at === null || at === undefined) c.start = main.length ? V.clipEnd(main[main.length - 1]) + 1e-3 : 0;
        else c.start = at - 1e-4;
      } else {
        c.track = track.id;
        c.fit = "custom"; c.scale = 0.5;
        const start = at ?? app.t;
        c.start = start;
        c.track = freeTrack(p, "overlay", start, start + V.clipDur(c), track.id);
      }
      p.clips.push(c);
      V.layout(p);
      return c;
    }
    app.addMediaClip = (m, trackId, at) => { let c = null; app.edit(() => { c = addMediaClip(m, trackId, at); }); if (c) app.select([c.id]); return c; };
    app.addText = (preset) => {
      let c = null;
      app.edit((p) => {
        const start = app.t;
        c = newClip({ type: "text", in: 0, out: 3, start, text: { ...V.TEXT_DEFAULTS, ...(preset || {}) } });
        c.track = freeTrack(p, "overlay", start, start + 3, null);
        p.clips.push(c);
      });
      app.select([c.id]);
      return c;
    };
    /**
     * Add an intro / outro template: one text clip per layer, each on a free overlay track, all selected so they
     * move together. Intros start at `at` (default the playhead); outros end where the main track ends.
     */
    app.addTitleTemplate = (key, at) => {
      const T = V.TITLE_TEMPLATES[key];
      if (!T) return [];
      const ids = [];
      app.edit((p) => {
        const mains = V.mainClips(p);
        const end = mains.length ? V.clipEnd(mains[mains.length - 1]) : V.duration(p);
        const base = at ?? (T.kind === "outro" ? Math.max(0, end - T.len) : app.t);
        for (const L of T.layers) {
          const start = Math.round((base + L.at) * 1000) / 1000;
          const c = newClip({ type: "text", in: 0, out: L.dur, start, text: { ...V.TEXT_DEFAULTS, ...L.t } });
          c.track = freeTrack(p, "overlay", start, start + L.dur, null);
          p.clips.push(c);
          ids.push(c.id);
        }
      });
      app.select(ids);
      toast(`${T.name}: ${ids.length} text layers added. Select one to change its words.`);
      return ids;
    };
    app.removeMedia = (id) => {
      removedMedia.add(id);
      app.edit((p) => {
        p.clips = p.clips.filter((c) => c.media !== id);
        p.media = p.media.filter((m) => m.id !== id);
      });
      app.emit("media");
    };

    /* ---------------- captions */
    function captionTrack(p) {
      let t = p.tracks.find((x) => x.captions);
      if (!t) { t = { id: V.uid("cc"), kind: "overlay", name: "Captions", captions: true, volume: 1, muted: false, hidden: false }; p.tracks.unshift(t); }
      return t.id;
    }
    /** Read an SRT or WebVTT file into caption clips on the Captions track. Returns the number of cues. */
    app.importCaptions = async (file) => {
      if (file.size > LIMITS.captionBytes) { toast(`${file.name} is ${fmtBytes(file.size)}: too large for a caption file (up to ${fmtBytes(LIMITS.captionBytes)}).`, "err"); return 0; }
      let cues;
      try { cues = V.parseCaptions(await file.text()); }
      catch (e) { toast(`${file.name}: ${e.message}`, "err"); return 0; }
      app.edit((p) => {
        p.captions = p.captions || { burn: true };
        const tr = captionTrack(p);
        for (const q of cues) p.clips.push(newClip({ type: "text", caption: true, in: 0, out: Math.max(0.05, q.b - q.a), start: q.a, track: tr, text: { ...V.TEXT_DEFAULTS, ...V.CAPTION_STYLE, content: q.text } }));
      });
      toast(`Added ${cues.length} caption${cues.length === 1 ? "" : "s"} from ${file.name}.`);
      return cues.length;
    };
    /** Put cues [{ a, b, text }] on the Captions track in one undo step; replace drops the captions already there. */
    app.addCaptionCues = (cues, { replace = false } = {}) => app.edit((p) => {
      p.captions = p.captions || { burn: true };
      if (replace) p.clips = p.clips.filter((c) => !(c.type === "text" && c.caption));
      const tr = captionTrack(p);
      for (const q of cues) p.clips.push(newClip({ type: "text", caption: true, in: 0, out: Math.max(0.05, q.b - q.a), start: q.a, track: tr, text: { ...V.TEXT_DEFAULTS, ...V.CAPTION_STYLE, content: q.text } }));
      for (const id of [...app.sel]) if (!p.clips.some((c) => c.id === id)) app.sel.delete(id);
    }, { structural: true });
    /* ---------------- LUTs (.cube) */
    /**
     * Read a .cube file into project.luts (the same table twice is kept once) and put it on the selected picture
     * clips, or on every main-track clip when none is selected. Returns the LUT id, or null with a message.
     */
    app.importLut = async (file, { apply = true } = {}) => {
      if (file.size > 16 * 1024 * 1024) { toast(`${file.name} is ${fmtBytes(file.size)}: too large for a LUT (up to 16 MB).`, "err"); return null; }
      let L;
      try { L = V.parseCube(await file.text(), String(file.name || "LUT").replace(/\.cube$/i, "")); }
      catch (e) { toast(`${file.name}: ${e.message}`, "err"); return null; }
      const data = V.lutToString(L.data);
      let id = null;
      app.edit((p) => {
        p.luts = p.luts || [];
        const same = p.luts.find((x) => x.size === L.size && x.data === data);
        if (same) id = same.id;
        else {
          if (p.luts.length >= 32) return;
          id = V.uid("lut");
          p.luts.push({ id, name: L.name, size: L.size, data });
        }
        if (!apply) return;
        const vis = (c) => c.type === "video" || c.type === "image";
        const targets = p.clips.filter((c) => vis(c) && app.sel.has(c.id));
        for (const c of targets.length ? targets : p.clips.filter((c) => vis(c) && c.track === "main")) c.lut = { id, mix: 1 };
      });
      if (!id) { toast("This project already has 32 LUTs. Remove one first.", "warn"); return null; }
      toast(`LUT “${L.name}” (${L.size}³) added.`);
      return id;
    };
    /** LUTs no clip uses any more are dropped (one undo step). */
    app.removeLut = (id) => app.edit((p) => {
      p.luts = (p.luts || []).filter((x) => x.id !== id);
      for (const c of p.clips) if (c.lut && c.lut.id === id) c.lut = null;
    });
    app.addCaption = (content = "Caption") => {
      let c = null;
      app.edit((p) => {
        p.captions = p.captions || { burn: true };
        const tr = captionTrack(p);
        let start = app.t;
        // After the cue under the playhead, if any.
        for (const x of p.clips) if (x.track === tr && start >= x.start - 1e-6 && start < V.clipEnd(x) - 1e-6) start = V.clipEnd(x);
        c = newClip({ type: "text", caption: true, in: 0, out: 2.5, start, track: tr, text: { ...V.TEXT_DEFAULTS, ...V.CAPTION_STYLE, content } });
        p.clips.push(c);
      });
      app.select([c.id]);
      return c;
    };

    /* ---------------- voice-over (microphone) */
    app.recording = null;
    /** Why recording cannot work on this page, or "" when it can. */
    app.micBlocked = () => {
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || typeof MediaRecorder === "undefined") return "This browser cannot record sound here.";
      try {
        const pp = document.permissionsPolicy || document.featurePolicy;
        if (pp && typeof pp.allowsFeature === "function" && !pp.allowsFeature("microphone")) return "Recording is turned off on this site: its permissions policy does not allow the microphone.";
      } catch { /* no policy API: try */ }
      return "";
    };
    app.recordVoice = async () => {
      if (app.recording) return Boolean(await app.stopVoice());
      const blocked = app.micBlocked();
      if (blocked) { toast(blocked, "err"); return false; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) {
        toast(e && e.name === "NotAllowedError" ? "Microphone access is blocked. Allow it in the browser's site settings to record a voice-over." : "No microphone was found.", "err");
        return false;
      }
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
      let rec;
      try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
      catch { for (const t of stream.getTracks()) t.stop(); toast("This browser cannot record sound here.", "err"); return false; }
      const st = { rec, stream, at: app.t, t0: performance.now(), chunks: [], done: null };
      rec.ondataavailable = (e) => { if (e.data && e.data.size) st.chunks.push(e.data); };
      st.done = new Promise((res) => { rec.onstop = res; });
      app.recording = st;
      rec.start(250);
      if (app.duration() > st.at + 0.05) player.play(1); // narrate over the picture (headphones avoid an echo)
      app.emit("recording");
      return true;
    };
    app.stopVoice = async () => {
      const st = app.recording;
      if (!st) return null;
      app.recording = null;
      const len = (performance.now() - st.t0) / 1000;
      if (app.playing) player.pause();
      try { st.rec.stop(); } catch { /* already stopped */ }
      await Promise.race([st.done, new Promise((r) => setTimeout(r, 3000))]);
      for (const t of st.stream.getTracks()) t.stop();
      app.emit("recording");
      if (!isAlive()) return null;
      const type = (st.rec.mimeType || "audio/webm").split(";")[0];
      const blob = new Blob(st.chunks, { type });
      if (blob.size < 200) { toast("Nothing was recorded.", "warn"); return null; }
      const n = app.project.media.filter((m) => /^Voice-over/.test(m.name)).length + 1;
      const file = new File([blob], `Voice-over ${n}.${type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm"}`, { type });
      const [m] = await app.importFiles([file], { addToTimeline: false, quiet: true });
      if (!m) return null;
      let c = null;
      app.edit(() => { c = addMediaClip(m, null, st.at); if (c) c.role = "voice"; });
      if (c) app.select([c.id]);
      toast(`Voice-over added at ${fmtTime(st.at)} (${fmtDur(len)}). Music ducks under it when ducking is on.`);
      return c;
    };
    cleanups.push(() => { const st = app.recording; if (st) { try { st.rec.stop(); } catch { /* done */ } for (const t of st.stream.getTracks()) t.stop(); } });

    /* ---------------- edit operations */
    app.splitAt = (t = app.t) => {
      const p = app.project;
      const under = (c) => t > c.start + 0.02 && t < V.clipEnd(c) - 0.02;
      let targets = app.selected().filter(under);
      if (!targets.length) targets = V.mainClips(p).filter(under);
      if (!targets.length) targets = p.clips.filter(under).slice(-1);
      if (!targets.length) { toast("Move the playhead over a clip to split it."); return; }
      const newIds = [];
      let ramped = false;
      app.edit(() => {
        for (const c of targets) {
          const r = splitClip(p, c, t);
          ramped = ramped || r.ramped;
          newIds.push(r.b.id);
        }
      });
      app.select(newIds);
      if (ramped) toast("Split. The speed ramp became a steady speed in each part.");
    };
    /** Cut clip c (inside an edit) at timeline time t: c keeps the left part, the new clip b (returned) the right. */
    function splitClip(p, c, t) {
      const local = t - c.start;
      const b = JSON.parse(JSON.stringify(c));
      let ramped = false;
      b.id = V.uid("c");
      b.start = t; b.trans = null; b.vfadeIn = 0; b.afadeIn = 0;
      if (c.type === "image" || c.type === "text" || V.isFreeze(c)) {
        // No source range: each part keeps its share of the length.
        b.in = 0; b.out = Math.max(0.01, V.clipDur(c) - local);
        c.in = 0; c.out = local;
      } else {
        const cut = V.srcTime(c, local);
        if (c.ramp) {
          // A speed ramp does not survive a cut: each part keeps its own average speed.
          ramped = true;
          const d = V.clipDur(c);
          const sa = Math.abs(cut - (c.reverse ? c.out : c.in)), sb = Math.abs((c.reverse ? c.in : c.out) - cut);
          c.ramp = null; b.ramp = null;
          c.speed = Math.max(0.05, sa / Math.max(1e-3, local));
          b.speed = Math.max(0.05, sb / Math.max(1e-3, d - local));
        }
        if (c.reverse) { b.out = cut; c.in = cut; } else { b.in = cut; c.out = cut; }
      }
      V.splitKf(c, b, local);
      c.vfadeOut = 0; c.afadeOut = 0;
      if (c.track === "main") b.start = t + 1e-4;
      p.clips.push(b);
      return { b, ramped };
    }
    /** Trim the start ("start", Q) or the end ("end", W) of the clip under the playhead to the playhead.
     *  Main-track clips close the gap on their own; on other tracks the clip keeps its place. */
    app.trimTo = (side, t = app.t) => {
      const p = app.project;
      const under = (c) => t > c.start + 0.02 && t < V.clipEnd(c) - 0.02;
      let targets = app.selected().filter(under);
      if (!targets.length) targets = V.mainClips(p).filter(under);
      if (!targets.length) targets = p.clips.filter(under).slice(-1);
      if (!targets.length) { toast(`Move the playhead over a clip to trim its ${side === "start" ? "start" : "end"} there.`); return; }
      const keep = [];
      app.edit(() => {
        for (const c of targets) {
          const wasMain = c.track === "main", start0 = c.start, trans = c.trans, fadeIn = [c.vfadeIn, c.afadeIn];
          const { b } = splitClip(p, c, t);
          if (side === "start") {
            p.clips = p.clips.filter((x) => x !== c);
            b.trans = trans; b.vfadeIn = Math.min(fadeIn[0], V.clipDur(b)); b.afadeIn = Math.min(fadeIn[1], V.clipDur(b));
            // On the main track the rest moves up into the gap; the playhead follows the new start.
            if (wasMain) b.start = start0 - 1e-4;
            keep.push(b.id);
          } else {
            p.clips = p.clips.filter((x) => x !== b);
            keep.push(c.id);
          }
        }
      });
      app.select(keep);
      if (side === "start" && keep.length) { const c = app.clip(keep[0]); if (c) app.seek(c.start); }
      toast(side === "start" ? "Trimmed the start to the playhead." : "Trimmed the end to the playhead.");
    };

    /* ---------------- clipboard: copy, cut, paste clips; paste attributes */
    // Within this tab only; pasted clips point at the same media (removed media is skipped).
    app.clipboard = null;
    app.copySelected = (cut = false) => {
      const sel = app.selected();
      if (!sel.length) { toast("Select clips to copy."); return false; }
      const t0 = Math.min(...sel.map((c) => c.start));
      app.clipboard = { t0, clips: JSON.parse(JSON.stringify(sel)).sort((a, b) => a.start - b.start) };
      if (cut) app.deleteSelected();
      toast(`${cut ? "Cut" : "Copied"} ${sel.length} clip${sel.length === 1 ? "" : "s"}.`);
      return true;
    };
    app.paste = (t = app.t) => {
      const cb = app.clipboard;
      if (!cb || !cb.clips.length) { toast("Nothing to paste. Copy clips first (⌘C)."); return []; }
      const ids = [];
      let skipped = 0;
      app.edit((p) => {
        const main = V.mainClips(p);
        // Main-track clips go in after the clip under the playhead (or before the first one after it), in their copied order.
        const host = main.find((c) => t >= c.start - 1e-6 && t < V.clipEnd(c) - 1e-6);
        const at = host ? main.indexOf(host) + 1 : (() => { const i = main.findIndex((c) => c.start >= t - 1e-6); return i < 0 ? main.length : i; })();
        const pastedMain = [];
        for (const src of cb.clips) {
          if (src.media && !p.media.some((m) => m.id === src.media)) { skipped++; continue; }
          const c = JSON.parse(JSON.stringify(src));
          c.id = V.uid("c");
          if (src.track === "main") { pastedMain.push(c); p.clips.push(c); ids.push(c.id); continue; }
          const tr = p.tracks.find((x) => x.id === src.track);
          const kind = tr ? tr.kind : src.type === "audio" ? "audio" : "overlay";
          c.start = Math.max(0, t + (src.start - cb.t0));
          c.track = freeTrack(p, kind, c.start, c.start + V.clipDur(c), tr ? src.track : null);
          p.clips.push(c); ids.push(c.id);
        }
        if (pastedMain.length) {
          // The magnetic main track orders by start: renumber, and layout packs them end to end.
          const order = [...main.slice(0, at), ...pastedMain, ...main.slice(at)];
          order.forEach((x, i) => { x.start = i; });
        }
      });
      app.select(ids);
      if (skipped) toast(`${skipped} copied clip${skipped === 1 ? " uses" : "s use"} media that was removed, so ${skipped === 1 ? "it was" : "they were"} left out.`, "warn");
      else if (ids.length) toast(`Pasted ${ids.length} clip${ids.length === 1 ? "" : "s"}.`);
      return ids;
    };
    /** Paste attributes (⌥⌘V): the copied clip's look, colour, key, framing, opacity, fades, volume and text style. */
    const ATTRS_VISUAL = ["look", "temp", "tint", "brightness", "contrast", "saturation", "key", "opacity", "vfadeIn", "vfadeOut", "bgBlur", "curves", "lut"];
    const ATTRS_FRAME = ["fit", "x", "y", "scale", "rotate", "flipH", "flipV", "crop", "box"];
    const ATTRS_AUDIO = ["volume", "afadeIn", "afadeOut", "role", "keepPitch"];
    app.pasteAttributes = () => {
      const cb = app.clipboard;
      const src = cb && cb.clips[0];
      const sel = app.selected();
      if (!src) { toast("Copy a clip first (⌘C), then select clips and paste its attributes."); return 0; }
      if (!sel.length) { toast("Select the clips to paste attributes onto."); return 0; }
      let n = 0;
      app.edit((p) => {
        for (const s of sel) {
          const c = p.clips.find((x) => x.id === s.id);
          if (!c) continue;
          const vis = (x) => x.type === "video" || x.type === "image";
          const snd = (x) => x.type === "audio" || x.type === "video";
          let did = false;
          const take = (keys) => { for (const k of keys) if (k in src) { c[k] = JSON.parse(JSON.stringify(src[k] ?? null)); did = true; } };
          if (vis(c) && vis(src)) { take(ATTRS_VISUAL); if (c.track !== "main" || src.fit !== "custom") take(ATTRS_FRAME); }
          if (c.type === "text" && src.type === "text") { const content = c.text.content; c.text = { ...JSON.parse(JSON.stringify(src.text)), content }; take(["opacity", "vfadeIn", "vfadeOut"]); did = true; }
          if (snd(c) && snd(src)) take(ATTRS_AUDIO);
          if (did) {
            const d = V.clipDur(c);
            for (const k of ["vfadeIn", "vfadeOut", "afadeIn", "afadeOut"]) c[k] = Math.min(c[k] || 0, d);
            n++;
          }
        }
      });
      toast(n ? `Pasted attributes onto ${n} clip${n === 1 ? "" : "s"}.` : "Those clips cannot take that clip's attributes (picture onto sound, for example).", n ? undefined : "warn");
      return n;
    };
    /** Nudge selected clips by `frames` (⌥← →). Main-track clips swap places with their neighbour instead. */
    /* ---------------- loudness */
    // Targets: clip sound and voice at -16 LUFS (what phones and YouTube play back at, with headroom for a mix);
    // music under clips that have sound sits 8 LU lower.
    const LOUD_TARGET = -16, MUSIC_UNDER = -24;
    /** A clip's own sound as it plays (stereo), measured at full volume (LUFS); null when it has none or is not decoded yet. */
    app.loudnessOf = (c) => {
      if (!c || !(c.type === "audio" || (c.type === "video" && !c.detached))) return null;
      const r = c.media ? app.rtOf(c.media) : null;
      if (!r || !r.audio) return null;
      const key = `${c.media}:${c.in.toFixed(3)}:${c.out.toFixed(3)}`;
      r.loudCache = r.loudCache || new Map();
      // A mono file plays on both speakers, which BS.1770 counts as 3 dB louder than the mono file on its own.
      if (!r.loudCache.has(key)) r.loudCache.set(key, V.loudness(r.audio, c.in, c.out) + (r.audio.numberOfChannels === 1 ? 10 * Math.log10(2) : 0));
      return r.loudCache.get(key);
    };
    const isMusic = (c) => c.type === "audio" && c.role !== "voice";
    /**
     * Set the volume of the given clips (all clips with sound when none are given) so they play equally loud.
     * Volume keyframes are scaled along. Returns what happened, for the message.
     */
    app.evenLoudness = (ids = null) => {
      const pool = app.project.clips.filter((c) => (ids ? ids.includes(c.id) : true) && app.loudnessOf(c) !== null);
      const hasSound = app.project.clips.some((c) => !isMusic(c) && app.loudnessOf(c) !== null && Number.isFinite(app.loudnessOf(c)) && !c.muted);
      const out = { changed: 0, capped: [], silent: [], notReady: 0 };
      if (ids) out.notReady = ids.filter((id) => { const c = app.clip(id); return c && (c.type === "audio" || c.type === "video") && app.loudnessOf(c) === null && !(c.type === "video" && app.media(c.media)?.hasAudio === false); }).length;
      const plan = [];
      for (const c of pool) {
        const L = app.loudnessOf(c);
        if (!Number.isFinite(L)) { out.silent.push(c.id); continue; }
        const target = isMusic(c) && hasSound && !ids ? MUSIC_UNDER : LOUD_TARGET;
        let vol = 10 ** ((target - L) / 20);
        if (vol > 2) { vol = 2; out.capped.push(c.id); }
        plan.push([c.id, Math.max(0.01, Math.round(vol * 1000) / 1000)]);
      }
      if (plan.length) app.edit((p) => {
        for (const [id, vol] of plan) {
          const c = p.clips.find((x) => x.id === id);
          if (!c) continue;
          const old = c.volume > 0 ? c.volume : 1;
          if (c.kf && Array.isArray(c.kf.volume)) for (const k of c.kf.volume) k.v = Math.max(0, Math.min(2, k.v * (vol / old)));
          c.volume = vol;
          out.changed++;
        }
      });
      return out;
    };

    /* ---------------- beats */
    /** Find the beat of a clip's sound and put beat markers on the timeline (every `every` beats). */
    app.markBeats = (id, every = 1) => {
      const c = app.clip(id);
      const r = c && c.media ? app.rtOf(c.media) : null;
      if (!c || !r || !r.audio) { toast("The sound of this clip is still being read: try again in a moment."); return null; }
      if (c.reverse || c.ramp || V.isFreeze(c)) { toast("Beat markers need a clip played forwards at a steady speed."); return null; }
      const res = V.beats(r.audio, c.in, c.out);
      if (!res.beats.length) { toast("No clear beat in this clip."); return res; }
      const sp = c.speed || 1, end = V.clipEnd(c);
      const ts = res.beats.filter((_, i) => i % Math.max(1, every) === 0).map((bt) => c.start + bt / sp).filter((t) => t <= end + 1e-6);
      app.edit((p) => {
        p.markers = p.markers.filter((m) => !m.beat);
        ts.forEach((t, i) => p.markers.push({ id: V.uid("k"), t: Math.round(t * 1000) / 1000, label: `Beat ${i + 1}`, beat: true }));
        p.markers.sort((a, b) => a.t - b.t);
      });
      toast(`${Math.round(res.bpm / sp)} BPM: ${ts.length} beat markers. “Cut to the beat” fits the main-track clips to them.`);
      return { ...res, count: ts.length };
    };
    app.clearBeats = () => app.edit((p) => { p.markers = p.markers.filter((m) => !m.beat); });
    /**
     * Cut to the beat: each cut between main-track clips lands on a beat marker (the first one at least half a
     * second into the clip). With a transition the beat is its middle, where the two pictures mix half and half,
     * so the clip runs on for half the transition. Pictures take any length; videos end on the last beat their
     * footage reaches.
     */
    app.cutToBeats = () => {
      const beats = app.project.markers.filter((m) => m.beat).map((m) => m.t);
      if (beats.length < 2) { toast("Mark the beats of a music clip first."); return 0; }
      let n = 0;
      app.edit((p) => {
        const mains = V.mainClips(p);
        for (let i = 0; i < mains.length; i++) {
          V.layout(p);
          const c = mains[i], nx = mains[i + 1] || null;
          if (c.ramp || c.reverse) continue;
          const sp = c.speed || 1;
          const m = c.media ? p.media.find((x) => x.id === c.media) : null;
          const still = c.type === "image" || V.isFreeze(c);
          const room = still ? Infinity : m && m.duration ? (m.duration - c.in) / sp : V.clipDur(c);
          // The transition in must still fit after the cut (it takes at most half of each clip).
          const tdIn = i ? V.transDur(mains[i - 1], c) : 0;
          const T = nx && nx.trans ? Math.max(0, Math.min(nx.trans.dur || 0, V.clipDur(nx) / 2)) : 0;
          // Half the transition out runs past the beat; it is at most a third of the time from start to beat.
          const half = (beat) => Math.min(T, (2 * (beat - c.start)) / 3) / 2;
          const ok = beats.filter((t) => t >= c.start + Math.max(0.5, 2 * tdIn) - 1e-6 && t + half(t) <= c.start + room + 1e-6);
          if (!ok.length) continue;
          const cutNow = V.clipEnd(c) - half(V.clipEnd(c));
          const want = still ? ok[0] : (ok.find((t) => t >= cutNow - 1e-6) ?? ok[ok.length - 1]);
          const d = want + half(want) - c.start;
          c.out = c.in + (V.isFreeze(c) ? d : d * sp);
          n++;
        }
        V.layout(p);
      });
      toast(n ? `${n} clip${n === 1 ? "" : "s"} now cut on the beat.` : "No main-track clip could reach a beat marker.");
      return n;
    };

    app.nudge = (frames) => {
      const sel = app.selected();
      if (!sel.length) return false;
      const fps = app.project.settings.fps || 30;
      app.edit((p) => {
        const free = sel.filter((c) => c.track !== "main");
        if (free.length) {
          const dt = Math.max(-Math.min(...free.map((c) => c.start)), frames / fps);
          for (const s of free) { const c = p.clips.find((x) => x.id === s.id); if (c) c.start = Math.max(0, c.start + dt); }
        }
        const mains = sel.filter((c) => c.track === "main");
        if (mains.length === 1) {
          const order = V.mainClips(p);
          const i = order.findIndex((x) => x.id === mains[0].id), j = i + Math.sign(frames);
          if (i >= 0 && j >= 0 && j < order.length) { [order[i], order[j]] = [order[j], order[i]]; order.forEach((x, k) => { x.start = k; }); }
        }
      });
      return true;
    };
    /** Freeze frame: hold the picture at the playhead for `hold` seconds, pushing the rest of the clip later. */
    app.freezeFrame = (hold = 2, t = app.t) => {
      const p = app.project;
      const under = (c) => c.type === "video" && !V.isFreeze(c) && t >= c.start - 1e-6 && t < V.clipEnd(c) - 1e-6;
      const c = app.selected().find(under) || V.mainClips(p).find(under) || p.clips.filter(under).slice(-1)[0];
      if (!c) { toast("Move the playhead over a video clip to freeze a frame."); return null; }
      const local = Math.max(0, t - c.start);
      const at = V.srcTime(c, local);
      let fid = null;
      app.edit(() => {
        const clip = p.clips.find((x) => x.id === c.id);
        const fr = newClip({ type: "video", media: clip.media, in: 0, out: hold, speed: 1, freeze: at, track: clip.track, muted: true,
          fit: clip.fit, x: clip.x, y: clip.y, scale: clip.scale, rotate: clip.rotate, flipH: clip.flipH, flipV: clip.flipV,
          crop: { ...clip.crop }, brightness: clip.brightness, contrast: clip.contrast, saturation: clip.saturation, opacity: clip.opacity,
          key: clip.key ? { ...clip.key } : null, temp: clip.temp || 0, tint: clip.tint || 0, look: clip.look || "none" });
        fid = fr.id;
        const near = local < 0.02, far = local > V.clipDur(clip) - 0.02;
        if (!near && !far) {
          // Cut the clip at the frame; the second part follows the still.
          const b = JSON.parse(JSON.stringify(clip));
          b.id = V.uid("c"); b.trans = null; b.vfadeIn = 0; b.afadeIn = 0; b.ramp = null; clip.ramp = null;
          if (clip.reverse) { b.out = at; clip.in = at; } else { b.in = at; clip.out = at; }
          V.splitKf(clip, b, local);
          clip.vfadeOut = 0; clip.afadeOut = 0;
          b.start = t + hold + 2e-4;
          if (clip.track !== "main") for (const x of p.clips) if (x.track === clip.track && x.start >= t - 1e-6 && x !== clip) x.start += hold;
          p.clips.push(b);
          fr.start = clip.track === "main" ? t + 1e-4 : t;
        } else {
          if (clip.track === "main") {
            // The magnetic main track orders by start: put the still just before or after the clip.
            fr.start = near ? clip.start - 1e-4 : V.clipEnd(clip) + 1e-4;
            if (near) clip.start += 1e-4;
          } else {
            const from = near ? clip.start : V.clipEnd(clip);
            for (const x of p.clips) if (x.track === clip.track && x.start >= from - 1e-6) x.start += hold;
            fr.start = from;
          }
        }
        p.clips.push(fr);
      });
      app.select([fid]);
      toast(`Froze the frame at ${fmtTime(at, p.settings.fps)} for ${hold} s.`);
      return fid;
    };
    /** Set an animatable property: a keyframe at the playhead when it is keyframed, else the static value. */
    app.setAnim = (clip, prop, v) => {
      const local = app.t - clip.start;
      if (V.kfList(clip, prop) && local >= -1e-6 && local <= V.clipDur(clip) + 1e-6) { V.setKf(clip, prop, Math.max(0, local), v); return; }
      if (clip.type === "text" && (prop === "x" || prop === "y")) clip.text[prop] = v;
      else if (prop === "scale") { if (clip.type !== "text") { if (clip.fit !== "custom") clip.fit = "custom"; clip.scale = v; } }
      else clip[prop] = v;
    };
    app.deleteSelected = (ripple = false) => {
      const sel = app.selected();
      if (!sel.length) return;
      app.edit((p) => {
        for (const c of sel) {
          const d = V.clipDur(c), end = V.clipEnd(c);
          p.clips = p.clips.filter((x) => x !== c);
          if (ripple && c.track !== "main") for (const x of p.clips) if (x.track === c.track && x.start >= end - 1e-6) x.start = Math.max(0, x.start - d);
        }
      });
      app.select([]);
    };
    app.duplicateSelected = () => {
      const sel = app.selected();
      if (!sel.length) return;
      const ids = [];
      app.edit((p) => {
        for (const c of sel) {
          const d = JSON.parse(JSON.stringify(c));
          d.id = V.uid("c");
          d.start = V.clipEnd(c) + (c.track === "main" ? 1e-4 : 0);
          if (c.track !== "main") {
            const kind = p.tracks.find((t) => t.id === c.track).kind;
            d.track = freeTrack(p, kind, d.start, d.start + V.clipDur(d), c.track);
          } else {
            for (const x of p.clips) if (x.track === "main" && x.start > c.start + 1e-6) x.start += V.clipDur(c) + 1;
          }
          p.clips.push(d);
          ids.push(d.id);
        }
      });
      app.select(ids);
    };
    /* ---------------- split screen */
    /**
     * Lay clips out in a split-screen layout (V.LAYOUTS). One clip selected: it and the pictures that play at the
     * same time on other tracks. Clips that do not play alongside the first are moved onto overlay tracks at its
     * start, so they share the screen. Cells go in track order: main track first, then overlays from the bottom up.
     * Returns { placed, empty, extra }.
     */
    app.lastLayout = null;
    app.applyLayout = (key, { ids = null, gap = 0, r = 0 } = {}) => {
      const vis = (c) => c.type === "video" || c.type === "image";
      let pick = (ids ? app.project.clips.filter((c) => ids.includes(c.id)) : app.selected()).filter(vis);
      if (!pick.length) { toast("Select the clips to put side by side."); return null; }
      if (!V.LAYOUTS[key]) return null;
      const p0 = app.project;
      const rank = (c) => {
        const ti = p0.tracks.findIndex((t) => t.id === c.track), mi = p0.tracks.findIndex((t) => t.id === "main");
        return c.track === "main" ? -1 : Math.abs(ti - mi);
      };
      if (pick.length === 1) {
        const a = pick[0];
        const with_ = p0.clips.filter((c) => c !== a && vis(c) && c.start < V.clipEnd(a) - 1e-6 && V.clipEnd(c) > a.start + 1e-6 && c.track !== a.track);
        pick = [a, ...with_];
      }
      pick.sort((x, y) => rank(x) - rank(y) || x.start - y.start);
      const n = V.LAYOUTS[key].cells.length;
      const use = pick.slice(0, n);
      const idsUsed = use.map((c) => c.id);
      const { W, H } = V.dims(p0.settings);
      const cells = V.layoutCells(key, W, H, gap, r);
      app.edit((p) => {
        const clips = idsUsed.map((id) => p.clips.find((c) => c.id === id));
        const first = clips[0];
        const on = (c) => c.start < V.clipEnd(first) - 1e-6 && V.clipEnd(c) > first.start + 1e-6;
        // Clips not on screen with the first one move onto overlay tracks at its start (after the main track closes up).
        const movers = clips.slice(1).filter((c) => !on(c));
        for (const c of movers) { if (c.track === "main") c.trans = null; c.track = "__moving"; }
        V.layout(p);
        for (const c of movers) { c.start = first.start; c.track = freeTrack(p, "overlay", c.start, c.start + V.clipDur(c), null, [c]); }
        clips.forEach((c, i) => {
          c.box = { ...cells[i] };
          c.x = 0; c.y = 0;
          if (c.fit === "custom" && (c.scale || 1) < 1) c.scale = 1;
          if (c.kf) { delete c.kf.x; delete c.kf.y; }
        });
      });
      app.lastLayout = { key, ids: idsUsed, gap, r };
      app.select(idsUsed);
      const empty = Math.max(0, n - use.length), extra = Math.max(0, pick.length - n);
      toast(`${V.LAYOUTS[key].name}: ${use.length} clip${use.length === 1 ? "" : "s"} placed.${empty ? ` ${empty} cell${empty === 1 ? " is" : "s are"} empty: put ${empty === 1 ? "a clip" : "clips"} on an overlay track above to fill ${empty === 1 ? "it" : "them"}.` : ""}${extra ? ` ${extra} more selected clip${extra === 1 ? " was" : "s were"} left as ${extra === 1 ? "it was" : "they were"}.` : ""}`);
      return { placed: use.length, empty, extra };
    };
    /** Back to the whole frame. */
    app.clearLayout = (ids = [...app.sel]) => app.edit((p) => { for (const c of p.clips) if (ids.includes(c.id)) c.box = null; });

    app.detachAudio = (c) => {
      const m = app.media(c.media);
      if (!m || !m.hasAudio || c.type !== "video") return;
      let a = null;
      app.edit((p) => {
        const clip = p.clips.find((x) => x.id === c.id);
        clip.detached = true;
        a = newClip({ type: "audio", media: m.id, in: clip.in, out: clip.out, speed: clip.speed, volume: clip.volume, start: clip.start, afadeIn: clip.afadeIn, afadeOut: clip.afadeOut,
          keepPitch: clip.keepPitch, reverse: clip.reverse, ramp: clip.ramp, role: clip.role, kf: clip.kf && clip.kf.volume ? { volume: JSON.parse(JSON.stringify(clip.kf.volume)) } : null });
        a.track = freeTrack(p, "audio", a.start, V.clipEnd(a), null);
        p.clips.push(a);
      });
      app.select([a.id]);
      toast("Audio detached to its own track.");
    };
    app.addMarker = (t = app.t) => app.edit((p) => { if (!p.markers.some((m) => Math.abs(m.t - t) < 1e-3)) p.markers.push({ id: V.uid("k"), t, label: `Marker ${p.markers.length + 1}` }); p.markers.sort((a, b) => a.t - b.t); });
    app.setLoop = (which) => app.edit((p) => {
      const d = V.duration(p);
      const L = p.loop || { a: 0, b: d, on: true };
      if (which === "in") L.a = Math.min(app.t, L.b - 0.1);
      if (which === "out") L.b = Math.max(app.t, L.a + 0.1);
      if (which === "clear") { p.loop = null; return; }
      if (which === "toggle") L.on = !L.on;
      else L.on = true;
      p.loop = L;
    });
    /** Snap points for drags: playhead, clip edges, markers, loop edges. */
    app.snapPoints = (exceptIds) => {
      const pts = [0, app.t];
      for (const c of app.project.clips) if (!exceptIds || !exceptIds.has(c.id)) pts.push(c.start, V.clipEnd(c));
      for (const m of app.project.markers) pts.push(m.t);
      if (app.project.loop) pts.push(app.project.loop.a, app.project.loop.b);
      return pts;
    };

    /* ---------------- live player */
    const prepEl = h("div", { class: "ed-video-prep", role: "status", "aria-live": "polite", hidden: true }, h("i", { class: "ed-video-prep__spin", "aria-hidden": "true" }), h("span", { text: " Preparing…" }));
    const player = createPlayer();
    app.player = player;
    function createPlayer() {
      const els = new Map(); // clip id -> {v, media}
      let nodes = [];
      let clock = null; // {t0, ac0 | p0}
      const stretched = new Map();
      function elFor(c) {
        let e = els.get(c.id);
        const r = app.rt.get(c.media);
        if (!r || r.status !== "ready") return null;
        const url = r.proxyUrl || r.url;
        if (e && e.url !== url) { dropEl(c.id); e = null; }
        if (!e) {
          const v = document.createElement("video");
          v.muted = true; v.playsInline = true; v.preload = "auto"; v.disableRemotePlayback = true;
          v.src = url;
          v.addEventListener("seeked", () => {
            if (v._pending !== undefined && v._pending !== null) { const p = v._pending; v._pending = null; v.currentTime = p; }
            else snapshot(e2);
            app.dirty = true;
          });
          v.addEventListener("loadeddata", () => { app.dirty = true; });
          e = { v, url, used: performance.now(), snap: null, snapping: false };
          const e2 = e;
          els.set(c.id, e);
        }
        e.used = performance.now();
        return e.v;
      }
      /** A copy of the element's frame after each seek. While the next seek is in flight the element has no
       *  picture, so the preview shows this instead of going black (scrubbing, backwards play without WebCodecs). */
      function snapshot(e) {
        const v = e.v;
        if (e.snapping || v.readyState < 2 || !v.videoWidth || typeof createImageBitmap !== "function") return;
        const s = Math.min(1, FEED_SIDE / Math.max(v.videoWidth, v.videoHeight));
        e.snapping = true;
        const t = v.currentTime;
        createImageBitmap(v, s < 1 ? { resizeWidth: Math.max(1, Math.round(v.videoWidth * s)), resizeHeight: Math.max(1, Math.round(v.videoHeight * s)), resizeQuality: "medium" } : {})
          .then((img) => { if (e.gone) { img.close(); return; } if (e.snap) e.snap.img.close(); e.snap = { img, t }; })
          .catch(() => {})
          .finally(() => { e.snapping = false; });
      }
      function dropEl(id) {
        dropFeed(id);
        const e = els.get(id);
        if (!e) return;
        e.gone = true;
        if (e.snap) { e.snap.img.close(); e.snap = null; }
        try { e.v.pause(); e.v.removeAttribute("src"); e.v.load(); } catch { /* gone */ }
        els.delete(id);
      }
      function seek(v, target) {
        if (v.seeking) { v._pending = target; return; }
        v.currentTime = target;
      }
      /* ---- backwards playback (reversed clips, J shuttle): a <video> only plays forwards and seeking it
       * every frame stutters, so a decoder runs ahead of the playhead, backwards in short forward-decoded
       * chunks, into a bounded ring of bitmaps (BackFeed). The element is the fallback. */
      const feeds = new Map(); // clip id -> BackFeed
      const FEED_BYTES = 192 * 1024 * 1024, FEED_SIDE = 1280;
      class BackFeed {
        constructor(r, fps) {
          this.r = r; this.items = []; this.lo = Infinity; this.hi = -Infinity; this.src = null; this.times = null;
          this.fd = 1 / fps; this.st = 0; this.speed = 1; this.low = 0; this.busy = false; this.dead = false; this.failed = false;
          this.used = performance.now(); this.cap = 24; this.first = true; this.keys = null;
        }
        async open() {
          const src = await V.openSource(this.r);
          if (this.dead) { src.close(); return; }
          this.src = src;
          if (src.kind === "decoder") {
            const pts = [...new Set(src.samples.map((s) => s.pts))].sort((a, b) => a - b);
            this.times = Float64Array.from(pts);
            this.keys = src.samples.filter((s) => s.key).map((s) => s.pts).sort((a, b) => a - b);
            if (pts.length > 1) this.fd = Math.max(1 / 240, Math.min(0.5, (pts[pts.length - 1] - pts[0]) / (pts.length - 1)));
            this.rot = (this.r.demux && this.r.demux.video && this.r.demux.video.rotation) || 0;
          } else {
            // Without WebCodecs a second <video> seeking frame by frame cannot keep up and competes with the
            // preview element: the element seeks instead and the preview holds its last frame between seeks.
            this.rot = 0; this.failed = true; this.dead = true; src.close(); this.src = null;
          }
        }
        /** Index of the first frame time >= x. */
        idx(x) { const T = this.times; let a = 0, b = T.length; while (a < b) { const m = (a + b) >> 1; if (T[m] < x) a = m + 1; else b = m; } return a; }
        /** The decoded frame shown at source time st, or null. */
        get(st) {
          let best = null;
          for (const it of this.items) { if (it.ts <= st + 5e-4) best = it; else break; }
          return best && st - best.ts <= this.fd * 1.5 ? best : null;
        }
        /** The decoded frame nearest to st (a stand-in while nothing better is ready). */
        near(st) {
          let best = null;
          for (const it of this.items) if (!best || Math.abs(it.ts - st) < Math.abs(best.ts - st)) best = it;
          return best && Math.abs(best.ts - st) < 0.5 ? best : null;
        }
        /** Keep frames from st down to st - (lookahead) decoded. */
        want(st, speed, low) {
          this.st = st; this.speed = speed; this.low = low; this.used = performance.now();
          if (!this.busy && !this.dead && !this.failed) this.run();
        }
        prune() {
          // Frames well above the playhead have been shown already.
          let n = this.items.length;
          while (n && this.items[n - 1].ts > this.st + 2 * this.fd) { n--; this.items[n].img.close(); }
          this.items.length = n;
          this.hi = n ? this.items[n - 1].ts : -Infinity;
          if (!n) this.lo = Infinity;
        }
        async run() {
          this.busy = true;
          try {
            if (!this.src) await this.open();
            while (!this.dead && this.src) {
              this.prune();
              const st = this.st, fd = this.fd;
              const covered = this.items.length > 0 && st >= this.lo - fd * 0.5 && st <= this.hi + fd * 1.5;
              if (!covered) this.clear();
              const top = covered ? this.lo : st + fd * 0.5;
              const ahead = Math.min(this.cap * 0.6 * fd, Math.max(0.4, this.speed * 0.9));
              const goal = Math.max(this.low, st - ahead);
              if (covered && this.lo <= goal + fd * 0.5) break;
              if (top <= this.low + 1e-4) break;
              if (this.items.length >= this.cap - 2) break;
              // A short first chunk shows something quickly; later chunks start on a key frame when it fits the budget.
              const room = Math.max(2, Math.min(this.cap - this.items.length, this.first ? 4 : Math.round(this.cap * 0.45)));
              let a = Math.max(this.low - fd * 0.5, top - room * fd);
              if (this.keys && !this.first) {
                let k = -Infinity;
                for (const x of this.keys) { if (x <= a + 1e-6) k = x; else break; }
                if (k > -Infinity && top - k <= (this.cap - this.items.length) * fd && k < top - fd * 0.5) a = Math.max(this.low - fd * 0.5, k - 1e-4);
              }
              this.first = false;
              const n0 = this.items.length;
              await this.fill(a, top);
              if (!covered && this.items.length === n0) break; // no frames there (before the first one): try again next tick
            }
          } catch { this.failed = true; } finally { this.busy = false; }
        }
        async fill(a, top) {
          const got = [];
          const times = this.times;
          const list = [];
          if (times) for (let i = this.idx(a); i < times.length && times[i] < top - 1e-6; i++) list.push(times[i]);
          else for (let x = Math.ceil(a / this.fd - 1e-6) * this.fd; x < top - 1e-6; x += this.fd) list.push(x);
          for (const x of list) {
            // The playhead ran below this chunk (or the feed closed): stop, a new chunk starts where it is.
            if (this.dead || this.st < a - this.fd) break;
            const f = await this.src.frameAt(x + 1e-4);
            if (!f || this.dead) continue;
            const ts = this.src.kind === "decoder" && typeof f.timestamp === "number" ? f.timestamp / 1e6 : x;
            if (got.length && Math.abs(got[got.length - 1].ts - ts) < 1e-6) continue;
            got.push({ ts, img: await this.bitmap(f) });
          }
          if (this.dead || this.st < a - this.fd) { for (const it of got) it.img.close(); return; }
          if (!got.length) { this.lo = Math.min(this.lo, a); if (!this.items.length) this.hi = a; return; }
          const all = got.concat(this.items).sort((x, y) => x.ts - y.ts);
          this.items = all.filter((it, i) => { if (i && Math.abs(all[i - 1].ts - it.ts) < 1e-6) { it.img.close(); return false; } return true; });
          this.lo = Math.min(a, this.items[0].ts);
          this.hi = this.items[this.items.length - 1].ts;
        }
        async bitmap(f) {
          const fw = f.displayWidth || f.videoWidth || f.width, fh = f.displayHeight || f.videoHeight || f.height;
          const s = Math.min(1, FEED_SIDE / Math.max(fw, fh));
          const w = Math.max(1, Math.round(fw * s)), hh = Math.max(1, Math.round(fh * s));
          this.cap = Math.max(12, Math.min(150, Math.floor(FEED_BYTES / (w * hh * 4))));
          if (!this.rot) return createImageBitmap(f, s < 1 ? { resizeWidth: w, resizeHeight: hh, resizeQuality: "medium" } : {});
          const q = this.rot === 90 || this.rot === 270;
          const oc = new OffscreenCanvas(q ? hh : w, q ? w : hh);
          const og = oc.getContext("2d");
          og.translate(oc.width / 2, oc.height / 2);
          og.rotate((this.rot * Math.PI) / 180);
          og.drawImage(f, -w / 2, -hh / 2, w, hh);
          return oc.transferToImageBitmap();
        }
        clear() { for (const it of this.items) it.img.close(); this.items = []; this.lo = Infinity; this.hi = -Infinity; this.first = true; }
        close() { this.dead = true; this.clear(); if (this.src) { try { this.src.close(); } catch { /* closed */ } } this.src = null; }
      }
      function dropFeed(id) { const f = feeds.get(id); if (f) { f.close(); feeds.delete(id); } }
      /** Source time shown for clip c at timeline time t (clamped to the media). */
      function desiredOf(c, t, v) {
        const md = (v && v.duration) || app.media(c.media)?.duration || 0;
        return Math.max(0, Math.min(md - 0.02, V.srcTime(c, Math.max(t, c.start) - c.start)));
      }
      let movedAt = 0, lastSyncT = -1;
      function syncVideos(t, playing, rate) {
        if (t !== lastSyncT || playing) { lastSyncT = t; movedAt = performance.now(); }
        const p = app.project;
        const fps = p.settings.fps || 30;
        const keep = new Set();
        const back = new Set();
        for (const c of p.clips) {
          if (c.type !== "video") continue;
          const tr = V.trackOf(p, c);
          if (tr && tr.hidden) continue;
          const end = V.clipEnd(c);
          if (!(t >= c.start - 1.5 && t < end + 0.25)) continue;
          const v = elFor(c);
          if (!v) continue;
          keep.add(c.id);
          if (v.readyState < 1) continue;
          const active = t >= c.start && t < end;
          const local = Math.max(t, c.start) - c.start;
          const desired = desiredOf(c, t, v);
          // Source time running backwards (a reversed clip, or J on a forward clip): decoded ahead by a BackFeed.
          // Paused on a reversed clip, the feed warms up once the playhead rests, so Play starts smoothly.
          const resting = !playing && c.reverse && active && performance.now() - movedAt > 250;
          if (!V.isFreeze(c) && ((playing && (rate > 0 ? c.reverse : !c.reverse) && t < end + 0.1) || resting)) {
            let feed = feeds.get(c.id);
            if (!feed) { feed = new BackFeed(app.rt.get(c.media), fps); feeds.set(c.id, feed); }
            back.add(c.id);
            feed.want(desired, Math.abs(V.speedAt(c, local) * (playing ? rate : 1)), c.in);
            // Until the feed has the frame, the element seeks as before.
            if (playing && !feed.failed && feed.get(desired)) { if (!v.paused) v.pause(); continue; }
          }
          // Stills, and backwards playback without a decoder, follow the clock by seeking.
          const seekOnly = c.reverse || V.isFreeze(c);
          if (playing && active && rate > 0 && !seekOnly) {
            const pr = Math.min(16, V.speedAt(c, local) * rate);
            if (Math.abs(v.playbackRate - pr) > 1e-3) v.playbackRate = pr;
            if (v.paused) {
              if (Math.abs(v.currentTime - desired) > 0.04) v.currentTime = desired;
              v.play().catch(() => {});
            } else {
              const drift = v.currentTime - desired;
              if (Math.abs(drift) > 0.3) v.currentTime = desired;
              else if (Math.abs(drift) > 0.04) v.playbackRate = Math.max(0.0625, pr * (1 - Math.max(-0.1, Math.min(0.1, drift))));
            }
          } else {
            if (!v.paused) v.pause();
            if (Math.abs(v.currentTime - desired) > 0.5 / fps && !(V.isFreeze(c) && v.seeking)) seek(v, desired);
          }
        }
        // Feeds no longer playing backwards close after a second (the element takes over once it has seeked).
        const nowMs = performance.now();
        for (const [id, f] of feeds) if (!back.has(id) && (nowMs - f.used > 1000 || !keep.has(id))) dropFeed(id);
        // Release elements far from the playhead (keep a few recently used ones).
        const extra = [...els.entries()].filter(([id]) => !keep.has(id)).sort((a, b) => a[1].used - b[1].used);
        for (const [, e] of extra) { if (!e.v.paused) e.v.pause(); }
        while (extra.length > 4) dropEl(extra.shift()[0]);
      }
      function stopAudio() {
        for (const n of nodes) { try { if (n.stop) n.stop(); n.disconnect(); } catch { /* done */ } }
        nodes = [];
      }
      /* ---- pitch-preserving speed, ramps and reverse (WSOLA in a worker; see timestretch.js).
       * Keep pitch (the default) stretches the clip's samples (reversed first for a reversed clip) along
       * its speed or ramp curve; with Keep pitch off the sound plays like tape (see special below). */
      const needsStretch = (c) => (c.type === "video" || c.type === "audio") && c.keepPitch !== false && !V.isFreeze(c) && (Math.abs(c.speed - 1) > 1e-6 || Boolean(V.rampOf(c)));
      const stretchKey = (c) => `${c.media}|${c.speed}|${c.in}|${c.out}|${c.reverse ? "r" : ""}|${V.rampOf(c) ? c.ramp : ""}`;
      const stretchJobs = new Map(); // key -> { clipId, job, promise, progress }
      let exportHold = new Map();    // key -> AudioBuffer, kept for the export that is running
      function refreshPrep() {
        const n = stretchJobs.size;
        prepEl.hidden = n === 0;
        if (!n) return;
        let pr = 0;
        for (const j of stretchJobs.values()) pr += j.progress || 0;
        prepEl.lastChild.textContent = ` Preparing ${n > 1 ? `${n} clips` : "speed change"}… ${Math.round((pr / n) * 100)}%`;
      }
      /** Start (or join) the pitch-true stretch of clip c; resolves with its AudioBuffer (null: nothing to stretch). */
      function requestStretch(c) {
        const key = stretchKey(c);
        const have = stretched.get(key);
        if (have) return Promise.resolve(have);
        const running = stretchJobs.get(key);
        if (running) return running.promise;
        const r = app.rt.get(c.media);
        const TS = window.OXI_TIMESTRETCH;
        if (!r || !r.audio || !TS) return Promise.resolve(null);
        for (const [k, j] of stretchJobs) if (j.clipId === c.id && k !== key) { j.job && j.job.cancel(); stretchJobs.delete(k); }
        const buf = r.audio, sr = buf.sampleRate;
        const plan = V.stretchPlan(c, sr);
        const chans = V.clipSamples(buf, c.in, c.out, plan.reverse);
        if (!chans.length || !chans[0].length) return Promise.resolve(null);
        const entry = { clipId: c.id, job: null, promise: null, progress: 0 };
        stretchJobs.set(key, entry);
        entry.job = TS.job(chans, sr, plan.speed, { map: plan.map, onProgress: (x) => { entry.progress = x; refreshPrep(); } });
        entry.promise = entry.job.promise.then((out) => {
          const ab = new AudioBuffer({ length: out[0].length, numberOfChannels: out.length, sampleRate: sr });
          out.forEach((d, i) => ab.copyToChannel(d, i));
          stretched.set(key, ab);
          while (stretched.size > 24) stretched.delete(stretched.keys().next().value);
          return ab;
        });
        const done = () => { if (stretchJobs.get(key) === entry) stretchJobs.delete(key); refreshPrep(); };
        entry.promise.then(() => { done(); if (app.playing && app.rate === 1) reschedule(); app.dirty = true; }, (e) => { done(); if (e && e.message !== "cancelled") toast("Could not change the speed while keeping the pitch. The clip plays at its original speed.", "warn"); });
        refreshPrep();
        return entry.promise.catch(() => null);
      }
      /** Ask for every stretch the project needs, soon after an edit, so Play does not wait. */
      let prefetchTimer = 0;
      function prefetch() {
        clearTimeout(prefetchTimer);
        prefetchTimer = setTimeout(() => {
          for (const c of app.project.clips) if (needsStretch(c) && app.rt.get(c.media)?.audio) requestStretch(c);
        }, 200);
      }
      /** Resolve once every stretched clip that overlaps [a, b) is ready; keeps them for exportBuffer. */
      async function prepareAudio(a, b) {
        const hold = new Map();
        const waits = [];
        for (const c of app.project.clips) {
          if (!needsStretch(c) || c.start >= b || V.clipEnd(c) <= a || !app.rt.get(c.media)?.audio) continue;
          waits.push(requestStretch(c).then((ab) => { if (ab) hold.set(stretchKey(c), ab); }));
        }
        if (waits.length) await Promise.all(waits);
        exportHold = hold;
      }
      /* ---- reversed sound at 1× (just the samples backwards), and Keep pitch off on ramps and in reverse:
       * tape style (the pitch follows the speed) */
      const reversed = new Map();
      function special(c, r) {
        if (V.isFreeze(c)) return { none: true };
        if (!c.reverse && !V.rampOf(c)) return null;
        if (needsStretch(c)) return null; // pitch kept: the stretched buffer
        let buf = r.audio;
        if (c.reverse) {
          const key = `${c.media}|${c.in}|${c.out}`;
          buf = reversed.get(key);
          if (!buf) { buf = V.reverseBuffer(r.audio, c.in, c.out); reversed.set(key, buf); while (reversed.size > 8) reversed.delete(reversed.keys().next().value); }
        }
        // Buffer position at clip time `local`: forward distance into the (possibly reversed) range.
        const map = (local) => (c.reverse ? 0 : c.in) + V.srcOffset(c, local);
        return { buffer: buf, offset0: 0, map, rate: c.speed, rateAt: (local) => V.speedAt(c, local) };
      }
      function bufferFor(c) {
        const r = app.rt.get(c.media);
        if (!r || !r.audio) return null;
        const sp = special(c, r);
        if (sp) return sp.none ? null : sp;
        if (c.keepPitch === false && Math.abs(c.speed - 1) > 1e-6) return { buffer: r.audio, offset0: c.in, rate: c.speed, timeScale: c.speed };
        if (!needsStretch(c)) return { buffer: r.audio, offset0: c.in };
        const st = stretched.get(stretchKey(c));
        if (st) return { buffer: st, offset0: 0 };
        requestStretch(c); // silent until the pitch-true buffer is ready: never the wrong pitch
        return null;
      }
      /** For the exporter and the shuttle: the stretched buffer (await prepareAudio first). */
      function exportBuffer(c) {
        const r = app.rt.get(c.media);
        if (!r || !r.audio) return null;
        const sp = special(c, r);
        if (sp) return sp.none ? null : sp;
        if (c.keepPitch === false && Math.abs(c.speed - 1) > 1e-6) return { buffer: r.audio, offset0: c.in, rate: c.speed, timeScale: c.speed };
        if (!needsStretch(c)) return { buffer: r.audio, offset0: c.in };
        const key = stretchKey(c);
        let st = exportHold.get(key) || stretched.get(key);
        if (!st && window.OXI_TIMESTRETCH) {
          const plan = V.stretchPlan(c, r.audio.sampleRate);
          st = V.timeStretch(r.audio, c.in, c.out, plan.speed, plan);
          stretched.set(key, st);
        }
        return st ? { buffer: st, offset0: 0 } : null;
      }
      /* ---- shuttle sound: a pre-rendered mix of the next ~20 s, reversed for J, played at |rate| (tape style) */
      let shTok = 0, shSrc = null, shLast = null;
      function stopShuttleAudio() {
        shTok++;
        if (shSrc) { try { shSrc.onended = null; shSrc.stop(); shSrc.disconnect(); } catch { /* done */ } shSrc = null; }
      }
      async function startShuttleAudio(rate) {
        const tok = ++shTok;
        const fwd = rate > 0;
        const t0 = now();
        const span = Math.min(80, 20 * Math.abs(rate));
        const a = fwd ? t0 : Math.max(0, t0 - span), b = fwd ? Math.min(endTime(), t0 + span) : t0;
        if (b - a < 0.05 || !app.project.clips.some((c) => c.type !== "image" && c.type !== "text")) return;
        const env = { project: app.project, audioOf: (id) => app.rt.get(id)?.audio, bufferFor: exportBuffer };
        try {
          await prepareAudio(a, b);
          if (tok !== shTok) return;
          const mix = await V.renderMix(env, a, b, 48000);
          if (tok !== shTok || !app.playing || app.rate !== rate) return;
          const ac = app.audioCtx();
          const out = ac.createBuffer(2, mix.length, 48000);
          for (let k = 0; k < 2; k++) {
            const d = mix.getChannelData(Math.min(k, mix.numberOfChannels - 1));
            const o = out.getChannelData(k);
            if (fwd) o.set(d); else for (let i = 0, n = d.length; i < n; i++) o[i] = d[n - 1 - i];
          }
          const t1 = now();
          const off = fwd ? t1 - a : b - t1;
          if (off < 0 || off >= out.duration - 0.02) { if (tok === shTok && app.playing && app.rate === rate) startShuttleAudio(rate); return; }
          const src = ac.createBufferSource();
          src.buffer = out;
          src.playbackRate.value = Math.abs(rate);
          src.connect(app.master);
          src.onended = () => { if (tok === shTok && app.playing && app.rate === rate) startShuttleAudio(rate); };
          if (ac.state !== "running") ac.resume().catch(() => {});
          src.start(0, off);
          shSrc = src;
          shLast = { rate, a, b, t1, off, buffer: out };
        } catch { /* the shuttle just stays silent */ }
      }
      function endTime() {
        const L = app.project.loop;
        return L && L.on ? L.b : app.duration();
      }
      function scheduleFrom(t) {
        stopAudio();
        if (app.rate !== 1) return;
        const a = app.audioCtx();
        const when = a.currentTime + 0.06;
        nodes = V.scheduleAudio(a, app.master, app.project, t, endTime(), when, (id) => app.rt.get(id)?.audio, bufferFor);
        clock = { t0: t, ac0: when };
      }
      function reschedule() { if (app.playing) { const t = now(); clock = null; scheduleFrom(t); if (!clock) clock = { t0: t, p0: performance.now() }; } }
      function now() {
        if (!app.playing || !clock) return app.t;
        if (clock.ac0 !== undefined && ac) return clock.t0 + Math.max(0, ac.currentTime - clock.ac0);
        return clock.t0 + ((performance.now() - clock.p0) / 1000) * app.rate;
      }
      function play(rate = 1) {
        const d = app.duration();
        if (d <= 0) return;
        const L = app.project.loop;
        if (rate > 0 && app.t >= (L && L.on ? L.b : d) - 1e-3) app.t = L && L.on ? L.a : 0;
        app.rate = rate;
        app.playing = true;
        clock = null;
        stopShuttleAudio();
        if (rate === 1) {
          const a = app.audioCtx();
          if (a.state !== "running") a.resume().catch(() => {});
          scheduleFrom(app.t);
        }
        if (!clock) clock = { t0: app.t, p0: performance.now() };
        if (rate !== 1) startShuttleAudio(rate);
        app.emit("time");
      }
      function pause() {
        if (!app.playing) return;
        app.t = now();
        app.playing = false;
        app.rate = 1;
        stopAudio();
        stopShuttleAudio();
        for (const e of els.values()) if (!e.v.paused) e.v.pause();
        app.dirty = true;
        app.emit("time");
      }
      function tick() {
        if (app.playing) {
          let t = now();
          const L = app.project.loop;
          const end = L && L.on ? L.b : app.duration();
          const startT = L && L.on ? L.a : 0;
          if (app.rate > 0 && t >= end) {
            if (L && L.on) { app.t = startT; clock = null; scheduleFrom(startT); if (!clock) clock = { t0: startT, p0: performance.now() }; t = startT; }
            else { app.t = end; pause(); t = end; }
          } else if (app.rate < 0 && t <= 0) { app.t = 0; pause(); t = 0; }
          app.t = Math.max(0, t);
        }
        syncVideos(app.showT(), app.playing, app.rate);
      }
      function frameSource(c) {
        if (c.type === "image") { const r = app.rt.get(c.media); return r && r.bitmap ? { img: r.bitmap, w: r.bitmap.width, h: r.bitmap.height } : null; }
        const e = els.get(c.id);
        const feed = feeds.get(c.id);
        if (feed && feed.items.length) {
          // The decoded frame, unless the element already shows the right one (it has full resolution).
          const desired = desiredOf(c, app.showT(), e && e.v);
          const v = e && e.v;
          const elOk = v && v.readyState >= 2 && v.videoWidth && !v.seeking && Math.abs(v.currentTime - desired) <= feed.fd * 0.75;
          const it = elOk ? null : feed.get(desired);
          if (it) return { img: it.img, w: it.img.width, h: it.img.height };
          if (!e || e.v.readyState < 2 || !e.v.videoWidth) { const n = feed.near(desired); return n ? { img: n.img, w: n.img.width, h: n.img.height } : null; }
        }
        if (!e || e.v.readyState < 2 || !e.v.videoWidth || e.v.seeking) return e && e.snap ? { img: e.snap.img, w: e.snap.img.width, h: e.snap.img.height } : null;
        return { img: e.v, w: e.v.videoWidth, h: e.v.videoHeight };
      }
      function destroy() { for (const id of [...feeds.keys()]) dropFeed(id); stopAudio(); stopShuttleAudio(); for (const j of stretchJobs.values()) j.job && j.job.cancel(); for (const id of [...els.keys()]) dropEl(id); }
      return { play, pause, tick, frameSource, reschedule, destroy, feeds, exportBuffer, bufferFor, elFor, syncVideos, now, prepareAudio, prefetch, stretched: stretchKey, cache: stretched, shuttleInfo: () => (shSrc ? { ...shLast } : null) };
    }
    cleanups.push(() => player.destroy());

    app.togglePlay = () => (app.playing ? player.pause() : player.play(1));
    app.seek = (t, opts = {}) => {
      const was = app.playing && app.rate === 1;
      if (app.playing) player.pause();
      app.t = Math.max(0, Math.min(t, Math.max(app.duration(), 0)));
      app.dirty = true;
      app.emit("time", opts);
      if (was && opts.resume) player.play(1);
    };
    let kHeld = false;
    app.shuttle = (dir) => {
      if (dir === 0) { player.pause(); return; }
      if (kHeld) { app.seek(app.t + dir / (app.project.settings.fps || 30)); return; } // K held: frame step
      const cur = app.playing ? app.rate : 0;
      let next;
      if (dir > 0) next = cur <= 0 ? 1 : Math.min(4, cur * 2);
      else next = cur >= 0 ? -1 : Math.max(-4, cur * 2);
      if (app.playing) player.pause();
      player.play(next);
      if (next !== 1) toast(`${next > 0 ? "Forward" : "Reverse"} ${Math.abs(next)}×`);
    };
    app.isKHeld = () => kHeld;

    /* ---------------- layout */
    root.textContent = "";
    root.classList.add("ed-video--ready");
    let top = h("header", { class: "ed-video-top" });
    const body = h("div", { class: "ed-video-body" });
    const strip = h("nav", { class: "ed-video-strip", "aria-label": "Editor panels" });
    const left = h("aside", { class: "ed-video-left", "aria-label": "Panel" });
    const center = h("section", { class: "ed-video-center", "aria-label": "Preview" });
    const right = h("aside", { class: "ed-video-right", "aria-label": "Inspector" });
    const tl = h("section", { class: "ed-video-tl", "aria-label": "Timeline" });
    const phoneBar = h("nav", { class: "ed-video-phonebar", "aria-label": "Tools" });
    body.append(strip, left, center, right);
    root.append(top, body, tl, phoneBar);
    app.root = root;

    // Top bar
    const back = ctx.close || ctx.back || null;
    const nameEl = h("input", { class: "ed-video-name", "aria-label": "Project name", value: app.project.name, spellcheck: "false", onInput: () => touch(),
      onChange: () => app.edit((p) => { p.name = nameEl.value.trim() || "Untitled project"; }), onKeydown: (e) => { if (e.key === "Enter") nameEl.blur(); } });
    const metaEl = h("span", { class: "ed-video-meta" });
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · add new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const fr = FR.create({
      editor: "video", root, ctx, title: "Video editor", name: nameEl, meta: metaEl,
      back: { run: () => (back ? back() : history.back()), cls: "ed-video-back" },
      undo: { run: () => app.undo() }, redo: { run: () => app.redo() },
      open: { run: () => app.pickFiles(), text: "Add", label: "Add videos, pictures or sound" },
      newDoc: { run: () => app.newProject(), label: "New project", title: "New project (deletes this one)", cls: "ed-video-new" },
      help: { run: () => app.openShortcuts() },
      exportBtn: { run: () => app.openExport(), cls: "ed-video-export-btn" },
      doc: { name: () => (hasWork() ? app.project.name : null), save: saveProject, live: () => Boolean(app.recording), finish: () => app.stopVoice(),
        file: { best: () => "oxivideo", why: (ext) => (ext === "oxivideo" ? "" : "This file type cannot hold the project’s media, so it is saved as a new project file."), write: () => app.packProject() } },
      moreLabel: "Project and more",
      menu: () => [
        { label: "Open project file…", run: () => app.pickProject() },
        { label: "Save project file (with media)", run: () => app.saveProjectFile(true), disabled: () => !hasWork() },
        { label: "Save project without media", run: () => app.saveProjectFile(false), disabled: () => !hasWork() },
        { sep: true },
        { label: "Keyboard shortcuts", kbd: "?", run: () => app.openShortcuts() },
      ],
    });
    app.frame = fr;
    top.replaceWith(fr.header);
    top = fr.header;
    const undoBtn = fr.undo, redoBtn = fr.redo, exportBtn = fr.exportBtn;
    function updateTop() {
      if (document.activeElement !== nameEl) nameEl.value = app.project.name;
      const d = app.duration();
      const { W, H } = V.dims(app.project.settings);
      metaEl.textContent = `${fmtTime(d)} · ${W}×${H} · ${app.project.settings.fps} fps`;
      undoBtn.disabled = !app.canUndo();
      redoBtn.disabled = !app.canRedo();
      const has = app.project.clips.length > 0 || app.project.media.length > 0;
      fr.empty(!has);
      exportBtn.disabled = d <= 0;
    }

    // Preview stage
    const stage = h("div", { class: "ed-video-stage" });
    const canvas = h("canvas", { class: "ed-video-canvas", "aria-label": "Video preview", role: "img" });
    const guides = h("canvas", { class: "ed-video-guides", "aria-hidden": "true" });
    const selBox = h("div", { class: "ed-video-selbox", hidden: true }, h("span", { class: "ed-video-selbox-h", "aria-hidden": "true" }));
    const empty = h("div", { class: "ed-video-empty" });
    const frame = h("div", { class: "ed-video-frame" }, canvas, guides, selBox);
    stage.append(frame, empty, prepEl);
    const timeEl = h("span", { class: "ed-video-time", "aria-live": "off" });
    // Level meter while playing: the mix's peak (bar), a peak hold, and red when it gets near clipping.
    const levelEl = h("div", { class: "ed-video-level", title: "Sound level while playing (red: too loud, it may distort)", "aria-hidden": "true" }, h("i"), h("b"));
    // Short-term loudness (BS.1770, the last 3 seconds), what platforms normalise to.
    const lufsEl = h("span", { class: "ed-video-lufs", title: "Loudness of the last 3 seconds (LUFS). Streaming platforms play at about −14.", text: "" });
    const st = { tap: null, win: [], last: 0, bufs: null, was: false, shown: -Infinity };
    function loudTap() {
      if (st.tap || st.failed || !ac || !app.master) return st.tap;
      try {
        const kw = V.kWeights(ac.sampleRate);
        const f1 = ac.createIIRFilter(kw.shelf.b, kw.shelf.a), f2 = ac.createIIRFilter(kw.pass.b, kw.pass.a);
        const sp = ac.createChannelSplitter(2);
        const an = [ac.createAnalyser(), ac.createAnalyser()];
        for (const a of an) a.fftSize = 8192;
        app.master.connect(f1); f1.connect(f2); f2.connect(sp); sp.connect(an[0], 0); sp.connect(an[1], 1);
        st.tap = an;
        st.bufs = an.map((a) => new Float32Array(a.fftSize));
      } catch { st.tap = null; st.failed = true; }
      return st.tap;
    }
    /** Read what played since the last frame into the 3-second window; returns LUFS or -Infinity. */
    function shortTerm() {
      const an = loudTap();
      if (!an) return -Infinity;
      const now = ac.currentTime, sr = ac.sampleRate;
      if (!st.was) { st.win = []; st.last = now; st.was = true; return -Infinity; }
      const n = Math.min(st.bufs[0].length, Math.round((now - st.last) * sr));
      if (n <= 0) return st.shown;
      st.last = now;
      let e = 0;
      for (let k = 0; k < 2; k++) {
        const d = st.bufs[k];
        an[k].getFloatTimeDomainData(d);
        for (let i = d.length - n; i < d.length; i++) e += d[i] * d[i];
      }
      st.win.push([now, e, n]);
      while (st.win.length && st.win[0][0] < now - 3) st.win.shift();
      let E = 0, N = 0;
      for (const [, ee, nn] of st.win) { E += ee; N += nn; }
      return N && E > 0 ? -0.691 + 10 * Math.log10(E / N) : -Infinity;
    }
    app.shortTermLoudness = () => st.shown;
    const level = { v: 0, hold: 0, holdT: 0, clipT: 0, buf: null };
    function updateLevel(now) {
      if (!app.playing && st.was) { st.was = false; lufsEl.classList.add("is-idle"); }
      let peak = 0;
      if (app.playing && ac && app.master) {
        if (!app.analyser) { app.analyser = ac.createAnalyser(); app.analyser.fftSize = 2048; }
        try { app.master.connect(app.analyser); } catch { /* connected */ }
        if (!level.buf) level.buf = new Float32Array(app.analyser.fftSize);
        app.analyser.getFloatTimeDomainData(level.buf);
        for (let i = 0; i < level.buf.length; i++) { const x = level.buf[i] < 0 ? -level.buf[i] : level.buf[i]; if (x > peak) peak = x; }
      } else if (level.v <= 0.001 && level.hold <= 0.001) return;
      const db = peak > 1e-5 ? 20 * Math.log10(peak) : -60;
      const pos = Math.max(0, Math.min(1, (db + 48) / 48));
      level.v = pos >= level.v ? pos : Math.max(pos, level.v - 0.025);
      if (pos >= level.hold || now - level.holdT > 1200) { level.hold = pos >= level.hold ? pos : Math.max(0, level.hold - 0.02); if (pos >= level.hold) level.holdT = now; }
      if (db > -1) level.clipT = now;
      levelEl.firstChild.style.transform = `scaleX(${level.v.toFixed(3)})`;
      levelEl.lastChild.style.left = `${(level.hold * 100).toFixed(1)}%`;
      levelEl.classList.toggle("is-hot", now - level.clipT < 1500);
      levelEl.dataset.db = db.toFixed(1);
      if (app.playing && ac) {
        const L = shortTerm();
        st.shown = L;
        const txt = L > -70 ? `${L.toFixed(0).replace("-", "−")} LUFS` : "";
        if (lufsEl.textContent !== txt) lufsEl.textContent = txt;
        lufsEl.dataset.lufs = isFinite(L) ? L.toFixed(2) : "";
        lufsEl.classList.toggle("is-loud", L > -9);
        lufsEl.classList.remove("is-idle");
      }
    }
    const playBtn = iconBtn("play", "Play", () => app.togglePlay(), { kbd: "Space", class: "ed-video-play", size: 20 });
    const loopBtn = iconBtn("loop", "Loop range", () => app.setLoop("toggle"), { kbd: "I / O to set" });
    const guideBtn = iconBtn("guides", "Safe-area guides", () => { app.guides = !app.guides; guideBtn.setAttribute("aria-pressed", String(app.guides)); drawGuides(); }, { attrs: { "aria-pressed": "false" }, class: "ed-video-hide-phone" });
    const transport = h("div", { class: "ed-video-transport" },
      h("div", { class: "ed-video-tgroup" },
        iconBtn("start", "Go to start", () => app.seek(0), { kbd: "Home", class: "ed-video-hide-phone" }),
        iconBtn("prev", "Previous frame", () => app.seek(app.t - 1 / app.project.settings.fps), { kbd: "←" }),
        playBtn,
        iconBtn("next", "Next frame", () => app.seek(app.t + 1 / app.project.settings.fps), { kbd: "→" }),
        iconBtn("end", "Go to end", () => app.seek(app.duration()), { kbd: "End", class: "ed-video-hide-phone" })),
      h("div", { class: "ed-video-tmid" }, timeEl, h("div", { class: "ed-video-meterrow" }, levelEl, lufsEl)),
      h("div", { class: "ed-video-tgroup" }, loopBtn, guideBtn, iconBtn("full", "Full-screen preview", () => toggleFull(), { kbd: "F" })),
    );
    center.append(stage, transport);
    function toggleFull() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (stage.requestFullscreen) stage.requestFullscreen().catch(() => toast("Full screen is not available here."));
    }

    // Empty state
    const fileInput = h("input", { type: "file", multiple: true, accept: "video/*,image/*,audio/*,.mkv,.mov,.m4v,.webm,.mp3,.wav,.m4a,.flac,.ogg,.opus,.srt,.vtt", hidden: true });
    fileInput.addEventListener("change", () => { const f = [...(fileInput.files || [])]; fileInput.value = ""; if (f.length) app.importFiles(f); });
    app.pickFiles = (accept) => { fileInput.accept = accept || "video/*,image/*,audio/*,.mkv,.mov,.m4v,.webm,.mp3,.wav,.m4a,.flac,.ogg,.opus,.srt,.vtt"; fileInput.click(); };
    const sampleBtn = h("button", { type: "button", class: "btn btn--ghost", onClick: () => app.loadSample() }, icon("sparkle", 16), h("span", { text: "Try a sample" }));
    empty.append(
      h("div", { class: "ed-video-drop", role: "button", tabindex: "0", onClick: () => app.pickFiles(), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); app.pickFiles(); } } },
        icon("upload", 28),
        h("b", { text: "Open videos, photos and music" }),
        h("span", { text: `${matchMedia("(pointer: coarse)").matches ? "Tap to choose files, or paste." : "Drop files here, paste, or click to browse."} MP4, MOV, WebM, MKV, images, MP3, WAV and more.` }),
      ),
      h("div", { class: "ed-video-empty-actions" }, sampleBtn, h("button", { type: "button", class: "btn btn--ghost", onClick: () => app.pickProject() }, icon("file", 16), h("span", { text: "Open a project file" }))),
      h("p", { class: "ed-video-private", text: "Files stay on this device." }),
      fileInput,
    );

    /* ---------------- preview drawing */
    const g = canvas.getContext("2d", { alpha: false });
    let hits = [];
    let viewScale = 1;
    function sizeCanvas() {
      const { W, H } = V.dims(app.project.settings);
      const r = stage.getBoundingClientRect();
      const pad = 12;
      const aw = Math.max(40, r.width - pad * 2), ah = Math.max(40, r.height - pad * 2);
      const s = Math.min(aw / W, ah / H);
      const cw = Math.max(1, Math.floor(W * s)), ch = Math.max(1, Math.floor(H * s));
      frame.style.width = `${cw}px`; frame.style.height = `${ch}px`;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bw = Math.min(W, Math.round(cw * dpr)), bh = Math.min(H, Math.round(ch * dpr));
      if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
      if (guides.width !== bw || guides.height !== bh) { guides.width = bw; guides.height = bh; drawGuides(); }
      viewScale = cw / W;
      app.dirty = true;
    }
    function drawGuides() {
      const gg = guides.getContext("2d");
      gg.clearRect(0, 0, guides.width, guides.height);
      guides.hidden = !app.guides;
      if (!app.guides) return;
      const w = guides.width, hh = guides.height;
      gg.setLineDash([6, 5]); gg.lineWidth = 1;
      gg.strokeStyle = "rgba(255,255,255,0.75)";
      gg.strokeRect(w * 0.05 + 0.5, hh * 0.05 + 0.5, w * 0.9, hh * 0.9);
      gg.strokeStyle = "rgba(255,214,10,0.85)";
      gg.strokeRect(w * 0.1 + 0.5, hh * 0.1 + 0.5, w * 0.8, hh * 0.8);
      gg.setLineDash([]);
      gg.strokeStyle = "rgba(255,255,255,0.5)";
      gg.beginPath(); gg.moveTo(w / 2 - 10, hh / 2); gg.lineTo(w / 2 + 10, hh / 2); gg.moveTo(w / 2, hh / 2 - 10); gg.lineTo(w / 2, hh / 2 + 10); gg.stroke();
      if (hh > w) {
        // Vertical video: platform buttons and captions cover the bottom and the right edge.
        gg.fillStyle = "rgba(255,59,48,0.16)";
        gg.fillRect(0, hh * 0.8, w, hh * 0.2);
        gg.fillRect(w * 0.86, hh * 0.35, w * 0.14, hh * 0.45);
      }
    }
    function drawPreview() {
      const { W, H } = V.dims(app.project.settings);
      g.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
      hits = V.renderFrame(g, app.project, app.showT(), W, H, (c) => player.frameSource(c));
      updateSelBox();
    }
    function updateSelBox() {
      const one = app.sel.size === 1 ? app.clip([...app.sel][0]) : null;
      const hit = one && hits.find((x) => x.clip.id === one.id);
      if (!hit || app.playing) { selBox.hidden = true; return; }
      const xs = hit.quad.map((q) => q[0] * viewScale), ys = hit.quad.map((q) => q[1] * viewScale);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      Object.assign(selBox.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      selBox.hidden = false;
    }
    const pointIn = (q, x, y) => {
      let inside = false;
      for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
        const [xi, yi] = q[i], [xj, yj] = q[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    /* ---------------- colour picker (chroma key): click the preview to take the colour under the pointer */
    let picking = null;
    /** The clip's own colour at (px, py) in project pixels: drawn alone, before its key and grading, 5×5 average. */
    app.sampleClipColour = (id, px, py) => {
      const c = app.clip(id);
      if (!c || c.type === "text") return null;
      const { W, H } = V.dims(app.project.settings);
      const k = Math.min(1, 960 / Math.max(W, H));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(W * k)); cv.height = Math.max(1, Math.round(H * k));
      const g2 = cv.getContext("2d", { willReadFrequently: true });
      g2.setTransform(k, 0, 0, k, 0, 0);
      const raw = { ...c, track: "main", key: null, temp: 0, tint: 0, look: "none", curves: null, lut: null, brightness: 1, contrast: 1, saturation: 1, opacity: 1, vfadeIn: 0, vfadeOut: 0, bgBlur: false, trans: null };
      if (raw.kf && raw.kf.opacity) { raw.kf = { ...raw.kf }; delete raw.kf.opacity; }
      const p = { ...app.project, settings: { ...app.project.settings, bg: "#000000" }, clips: [raw], tracks: app.project.tracks.map((t) => (t.id === "main" ? { ...t, hidden: false } : t)) };
      let hit = null;
      try { hit = V.renderFrame(g2, p, app.showT(), W, H, (cc) => player.frameSource(cc)).find((x) => x.clip.id === id); } catch { return null; }
      if (!hit || !pointIn(hit.quad, px, py)) return null;
      const x0 = Math.max(0, Math.min(cv.width - 5, Math.round(px * k) - 2)), y0 = Math.max(0, Math.min(cv.height - 5, Math.round(py * k) - 2));
      let d;
      try { d = g2.getImageData(x0, y0, Math.min(5, cv.width), Math.min(5, cv.height)).data; } catch { return null; } // a cross-origin source
      let r = 0, gg = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
      const hx = (v) => Math.round(v / n).toString(16).padStart(2, "0");
      return n ? `#${hx(r)}${hx(gg)}${hx(b)}` : null;
    };
    const stopPick = () => { picking = null; frame.classList.remove("is-picking"); app.emit("picking", null); };
    app.keyPicking = () => picking;
    /** Wait for a click on the preview and make the colour there the clip's key colour (Esc cancels). */
    app.startKeyPick = (id) => {
      if (!app.clip(id)) return;
      if (app.playing) player.pause();
      picking = id;
      frame.classList.add("is-picking");
      app.emit("picking", id);
      toast("Click the colour to remove in the preview. Esc cancels.");
    };
    app.stopKeyPick = stopPick;
    frame.addEventListener("pointerdown", (e) => {
      if (!picking) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const id = picking;
      stopPick();
      const rect = frame.getBoundingClientRect();
      const hex = app.sampleClipColour(id, (e.clientX - rect.left) / viewScale, (e.clientY - rect.top) / viewScale);
      if (!hex) { toast("That point is outside the clip. Click on the clip's picture.", "error"); return; }
      app.edit((p) => { const x = p.clips.find((cc) => cc.id === id); if (x) x.key = { sim: 0.4, smooth: 0.08, spill: 0.5, ...(x.key || {}), on: true, color: hex }; });
      toast(`Key colour ${hex}`);
    }, true);

    // Drag overlays (and custom-placed clips) on the preview; the corner handle scales.
    frame.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const rect = frame.getBoundingClientRect();
      const { W, H } = V.dims(app.project.settings);
      const px = (e.clientX - rect.left) / viewScale, py = (e.clientY - rect.top) / viewScale;
      const scaling = e.target.classList.contains("ed-video-selbox-h");
      let hit = null;
      if (scaling) hit = hits.find((x) => app.sel.has(x.clip.id));
      else for (let i = hits.length - 1; i >= 0; i--) if (pointIn(hits[i].quad, px, py)) { hit = hits[i]; break; }
      if (!hit) { if (!e.shiftKey) app.select([]); return; }
      const c = hit.clip;
      if (!app.sel.has(c.id)) app.select([c.id]);
      if (app.playing) player.pause();
      e.preventDefault();
      frame.setPointerCapture(e.pointerId);
      const isText = c.type === "text";
      const local0 = app.t - c.start;
      const x0 = V.animVal(c, "x", local0), y0 = V.animVal(c, "y", local0);
      const kfScale = Boolean(V.kfList(c, "scale"));
      const s0 = kfScale ? V.animVal(c, "scale", local0) : isText ? c.text.size : (c.fit === "custom" ? c.scale : 1);
      const cx = W / 2 + x0 * W, cy = H / 2 + y0 * H;
      const d0 = Math.hypot(px - cx, py - cy) || 1;
      app.begin();
      let moved = false;
      const move = (ev) => {
        const qx = (ev.clientX - rect.left) / viewScale, qy = (ev.clientY - rect.top) / viewScale;
        moved = true;
        const clip = app.clip(c.id);
        if (!clip) return;
        if (scaling) {
          const k = Math.max(0.05, Math.hypot(qx - cx, qy - cy) / d0);
          if (kfScale) app.setAnim(clip, "scale", Math.max(0.05, Math.min(8, s0 * k)));
          else if (isText) clip.text.size = Math.round(Math.max(8, Math.min(600, s0 * k)));
          else { if (clip.fit !== "custom") clip.fit = "custom"; clip.scale = Math.max(0.05, Math.min(8, s0 * k)); }
        } else {
          let nx = x0 + (qx - px) / W, ny = y0 + (qy - py) / H;
          // Snap to the centre lines.
          if (Math.abs(nx) < 0.012) nx = 0;
          if (Math.abs(ny) < 0.012) ny = 0;
          const lim = isText ? 0.6 : 1;
          if (!isText && clip.fit !== "custom" && clip.track !== "main" && !V.kfList(clip, "x")) clip.fit = "custom";
          app.setAnim(clip, "x", Math.max(-lim, Math.min(lim, nx)));
          app.setAnim(clip, "y", Math.max(-lim, Math.min(lim, ny)));
        }
        app.dirty = true;
        app.emit("change", { live: true, preview: true });
      };
      const up = () => {
        frame.removeEventListener("pointermove", move);
        frame.removeEventListener("pointerup", up);
        frame.removeEventListener("pointercancel", up);
        if (moved) app.commit({ preview: true }); else app.commit();
      };
      frame.addEventListener("pointermove", move);
      frame.addEventListener("pointerup", up);
      frame.addEventListener("pointercancel", up);
    });

    /* ---------------- panels, timeline */
    app.layout = { top, body, strip, left, center, right, tl, phoneBar, stage };
    const timeline = V.Timeline(app);
    tl.append(timeline.el);
    V.Panels(app);
    app.timeline = timeline;

    /* ---------------- main loop */
    let raf = 0, lastT = -1, lastD = -1, lastPlaying = null;
    function loop() {
      if (!isAlive()) return;
      raf = requestAnimationFrame(loop);
      player.tick();
      const hasClips = app.project.clips.length > 0;
      empty.hidden = hasClips || app.project.media.length > 0;
      frame.hidden = !hasClips && app.project.media.length === 0 ? true : false;
      if (app.dirty || app.playing) { app.dirty = false; drawPreview(); }
      updateLevel(performance.now());
      const durNow = app.duration();
      if (app.t !== lastT || lastPlaying !== app.playing || durNow !== lastD) {
        lastT = app.t; lastD = durNow;
        timeEl.textContent = `${fmtTime(app.t, app.project.settings.fps)} / ${fmtTime(app.duration(), app.project.settings.fps)}`;
        timeline.updatePlayhead(app.playing);
        if (lastPlaying !== app.playing) {
          lastPlaying = app.playing;
          playBtn.replaceChildren(icon(app.playing ? "pause" : "play", 20));
          playBtn.setAttribute("aria-label", app.playing ? "Pause" : "Play");
          playBtn.title = `${app.playing ? "Pause" : "Play"} (Space)`;
        }
      }
    }
    raf = requestAnimationFrame(loop);
    cleanups.push(() => cancelAnimationFrame(raf));
    const ro = new ResizeObserver(() => { sizeCanvas(); timeline.resize(); });
    ro.observe(stage); ro.observe(root);
    cleanups.push(() => ro.disconnect());
    app.on("change", (o) => {
      if (o && o.structural) sizeCanvas();
      loopBtn.setAttribute("aria-pressed", String(Boolean(app.project.loop && app.project.loop.on)));
    });
    app.on("select", () => { app.dirty = true; });
    app.on("change", () => player.prefetch());
    app.on("media", () => player.prefetch());
    app.resizePreview = sizeCanvas;

    /* ---------------- drop / paste anywhere in the editor */
    const shellFiles = typeof ctx.acceptFiles === "function";
    // Files wait for start-up: one that landed while the last session was still being read would be mixed into it or saved over it.
    let boot = Promise.resolve();
    if (shellFiles) { try { ctx.acceptFiles((files) => { const go = () => { if (isAlive()) app.importFiles(Array.from(files || []), { quiet: true }); }; boot.then(go, go); }); /* the shell already toasts what it received */ } catch { /* old shell */ } }
    root.addEventListener("dragover", (e) => {
      if (shellFiles) return;
      if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); root.classList.add("is-over"); }
    });
    root.addEventListener("dragleave", (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove("is-over"); });
    root.addEventListener("drop", (e) => {
      root.classList.remove("is-over");
      if (shellFiles) return;
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
      if (!files.length || e.defaultPrevented) return;
      e.preventDefault();
      app.importFiles(files);
    });
    onWin("paste", (e) => {
      if (isTyping(e) || shellFiles) return;
      const files = [...((e.clipboardData && e.clipboardData.files) || [])];
      if (files.length) { e.preventDefault(); app.importFiles(files); }
    });

    /* ---------------- keyboard */
    onWin("keydown", (e) => {
      if (!root.isConnected) return;
      const openDlg = document.querySelector(".ed-video-dialog[open]");
      if (openDlg && e.key !== "Escape") return;
      if (openDlg) { // Esc closes the dialog (not while an export runs) and is ours, so the shell stays
        e.preventDefault();
        if (!(app.exporting && app.exporting()) && !(app.captioning && app.captioning())) openDlg.close();
        return;
      }
      if (picking && e.key === "Escape") { e.preventDefault(); stopPick(); toast("Colour pick cancelled"); return; }
      if (isTyping(e)) { if (e.key === "Escape") { e.target.blur(); e.preventDefault(); } return; }
      if ((e.key === " " || e.key === "Enter") && e.target && e.target.closest && e.target.closest("button, summary, a, [role=button]:not(.ed-video-clip)")) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const fps = app.project.settings.fps;
      let handled = true;
      if (mod && (k === "z" || k === "Z")) { if (e.shiftKey) app.redo(); else app.undo(); }
      else if (mod && (k === "y" || k === "Y")) app.redo();
      else if (mod && (k === "d" || k === "D")) app.duplicateSelected();
      else if (mod && (k === "c" || k === "C") && !e.shiftKey && !e.altKey) { if (!app.sel.size || hasTextSelection()) handled = false; else app.copySelected(false); }
      else if (mod && (k === "x" || k === "X") && !e.shiftKey && !e.altKey) { if (!app.sel.size || hasTextSelection()) handled = false; else app.copySelected(true); }
      else if (mod && (k === "v" || k === "V" || e.code === "KeyV") && e.altKey) app.pasteAttributes();
      else if (mod && (k === "v" || k === "V") && !e.shiftKey) { if (app.clipboard) app.paste(); else handled = false; /* files on the clipboard: the paste event */ }
      else if (mod && (k === "b" || k === "B") && !e.shiftKey) app.splitAt();
      else if (mod && (k === "a" || k === "A")) app.select(app.project.clips.map((c) => c.id));
      else if (mod && (k === "e" || k === "E")) app.openExport();
      else if (mod && (k === "=" || k === "+")) timeline.zoom(1.25);
      else if (mod && k === "-") timeline.zoom(0.8);
      else if (mod) handled = false;
      else if (k === " ") app.togglePlay();
      else if (k === "k" || k === "K") { kHeld = true; app.shuttle(0); }
      else if (k === "l" || k === "L") app.shuttle(1);
      else if (k === "j" || k === "J") app.shuttle(-1);
      else if ((k === "ArrowLeft" || k === "ArrowRight") && e.altKey) { if (!app.nudge((k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1))) handled = false; }
      else if (k === "ArrowLeft") app.seek(app.t - (e.shiftKey ? 1 : 1 / fps));
      else if (k === "ArrowRight") app.seek(app.t + (e.shiftKey ? 1 : 1 / fps));
      else if (k === "q" || k === "Q") app.trimTo("start");
      else if (k === "w" || k === "W") app.trimTo("end");
      else if (k === "\\" || ((k === "z" || k === "Z") && e.shiftKey)) timeline.fit();
      else if (k === "ArrowUp" || k === "ArrowDown") {
        const pts = [...new Set(app.snapPoints().map((x) => Math.round(x * 1000) / 1000))].sort((a, b) => a - b);
        const t = k === "ArrowUp" ? [...pts].reverse().find((x) => x < app.t - 1e-3) : pts.find((x) => x > app.t + 1e-3);
        if (t !== undefined) app.seek(t);
      }
      else if (k === "Home") app.seek(0);
      else if (k === "End") app.seek(app.duration());
      else if (k === "s" || k === "S") app.splitAt();
      else if (k === "Delete" || k === "Backspace") app.deleteSelected(e.shiftKey);
      else if (k === "m" || k === "M") app.addMarker();
      else if (k === "i" || k === "I") app.setLoop("in");
      else if (k === "o" || k === "O") app.setLoop("out");
      else if (k === "f" || k === "F") toggleFull();
      else if (k === "t" || k === "T") app.addText();
      else if (k === "?" || (k === "/" && e.shiftKey)) app.openShortcuts();
      else if (k === "=" || k === "+") timeline.zoom(1.25);
      else if (k === "-") timeline.zoom(0.8);
      else if (k === "Escape") {
        if (timeline.closeMenu && timeline.closeMenu()) { /* clip menu closed */ }
        else if (app.closeSheets()) { /* phone panel closed */ }
        else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else if (app.sel.size) app.select([]);
        else if (app.playing) player.pause();
        else handled = false; // nothing to dismiss: the shell leaves the editor
      }
      else handled = false;
      if (handled) e.preventDefault();
    }, true); // capture: runs before the shell's Esc handler, which only leaves when Esc was not handled

    onWin("keyup", (e) => { if (e.key === "k" || e.key === "K") kHeld = false; });
    onWin("blur", () => { kHeld = false; });

    /* ---------------- new project / restore / sample */
    /** An in-page yes/no dialog (window.confirm is blocked in some embeds and looks out of place). */
    function askConfirm(title, text, okLabel) {
      return new Promise((resolve) => {
        let answer = false;
        const dlg = h("dialog", { class: "ed-video-dialog ed-video-confirm", "aria-label": title });
        const ok = h("button", { type: "button", class: "btn btn--primary", text: okLabel, onClick: () => { answer = true; dlg.close(); } });
        const no = h("button", { type: "button", class: "btn btn--ghost", text: "Cancel", onClick: () => dlg.close() });
        dlg.append(
          h("div", { class: "ed-video-dlg-head" }, h("h2", { text: title })),
          h("div", { class: "ed-video-dlg-body" }, h("p", { class: "ed-video-hint", text })),
          h("div", { class: "ed-video-dlg-foot" }, h("div", { class: "ed-video-btnrow ed-video-dlg-btns" }, no, ok)));
        dlg.addEventListener("close", () => { dlg.remove(); resolve(answer); }, { once: true });
        app.root.append(dlg);
        dlg.showModal();
        no.focus();
      });
    }
    app.askConfirm = askConfirm;

    app.newProject = async (force) => {
      if (!force && (app.project.clips.length || app.project.media.length)
        && !(await askConfirm("Start a new project?", "This deletes the current project from this device. Undo cannot bring it back. Save a project file first to keep it.", "Start new project"))) return;
      replaced();
      player.pause();
      player.destroy();
      for (const r of app.rt.values()) URL.revokeObjectURL(r.url);
      app.rt.clear();
      app.project = V.newProject();
      if (fr.forgetFile) fr.forgetFile();
      past.length = 0; future.length = 0;
      app.sel.clear(); app.t = 0;
      try { await DB.clear("blobs"); await DB.clear("kv"); } catch { /* storage blocked */ }
      await app.proxyStore.clear(); // the preview copies are copies of the project's media
      kept.clear();
      changed({ structural: true, quiet: true });
      app.emit("media"); app.emit("select");
    };
    /* ---------------- project files (.oxivideo: a ZIP of project.json and the media; or the JSON alone) */
    function missingRt(m, why) {
      return { status: "error", missing: true, error: `${why} Import ${m.name} again to link it.`, code: "E-VIDEO-MISSING", thumbs: [], info: m, url: "" };
    }
    const projectStem = () => (app.project.name || "video").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "video";
    /** Save the project as a file. withMedia: a ZIP with every file the timeline uses; else project JSON only. */
    app.packProject = (opts = {}) => {
      const p = JSON.parse(snap()), blobs = new Map();
      for (const m of p.media) { const r = app.rt.get(m.id); if (r && r.blob && r.status !== "error") blobs.set(m.id, r.blob); }
      return V.packProject(p, blobs, { onProgress: opts.onProgress, signal: opts.signal });
    };
    app.saveProjectFile = async (withMedia = true, opts = {}) => {
      const p = JSON.parse(snap());
      if (!withMedia) {
        const blob = new Blob([JSON.stringify({ ...p, app: "oxibench-video", saved: Date.now(), files: {} }, null, 1)], { type: "application/json" });
        const name = `${projectStem()}.oxivideo.json`;
        app.lastProjectFile = { blob, name };
        if ((await ctx.download(blob, name, blob.type)) === false) return null;
        toast("Saved the project without media. To open it later, also import the same media files.");
        return blob;
      }
      const blobs = new Map();
      for (const m of p.media) { const r = app.rt.get(m.id); if (r && r.blob && r.status !== "error") blobs.set(m.id, r.blob); }
      const missing = p.media.filter((m) => !blobs.has(m.id) && p.clips.some((c) => c.media === m.id));
      if (fr.busy) fr.busy("Packing the project…");
      try {
        const blob = await V.packProject(p, blobs, { onProgress: opts.onProgress, signal: opts.signal });
        const name = `${projectStem()}.oxivideo`;
        app.lastProjectFile = { blob, name };
        if ((await ctx.download(blob, name, "application/zip")) === false) return null;
        if (!missing.length) fr.exported();
        toast(missing.length ? `Saved ${name} (${fmtBytes(blob.size)}). ${missing.length} missing file${missing.length === 1 ? " is" : "s are"} not in it.` : `Saved ${name} (${fmtBytes(blob.size)}). Open it here on any device to keep editing.`, missing.length ? "warn" : undefined);
        return blob;
      } catch (e) {
        if (e && e.code !== "E-CANCELLED") toast(e.message || String(e), "err");
        return null;
      } finally { if (fr.busy) fr.busy(""); }
    };
    /** Open a project file: replaces the current project (asks first when there is work). */
    app.openProjectFile = async (file, { force = false } = {}) => {
      let got;
      try { got = await V.readProjectFile(file, { limits: LIMITS }); }
      catch (e) { toast(`${file.name}: ${e.message || e}`, "err"); return false; }
      if (!force && hasWork() && !(await askConfirm("Open this project?", `${file.name} replaces the project you have open. Export or save it first to keep it.`, "Open project"))) return false;
      replaced();
      player.pause(); player.destroy();
      for (const r of app.rt.values()) if (r.url) URL.revokeObjectURL(r.url);
      app.rt.clear();
      past.length = 0; future.length = 0;
      app.sel.clear(); app.t = 0;
      try { await DB.clear("blobs"); } catch { /* storage blocked */ }
      app.project = got.project;
      V.layout(app.project);
      for (const m of got.missing) app.rt.set(m.id, missingRt(m, "This file was not saved in the project."));
      kept.clear();
      changed({ structural: true, quiet: true });
      app.emit("media"); app.emit("select");
      const loads = [];
      for (const m of app.project.media) {
        const b = got.blobs.get(m.id);
        if (!b) continue;
        const f = new File([b], m.name, { type: m.mime || "" });
        loads.push(prepareMedia(m, f).then((r) => { if (r.status !== "error") keepMedia(m, f); return r; }));
      }
      await Promise.all(loads);
      past.length = 0; future.length = 0; updateTop();
      fr.pristine(file);
      toast(got.missing.length ? `Opened ${app.project.name}. ${got.missing.length} file${got.missing.length === 1 ? " is" : "s are"} missing: import ${got.missing.length === 1 ? "it" : "them"} to link ${got.missing.length === 1 ? "it" : "them"} again.` : `Opened ${app.project.name}.`, got.missing.length ? "warn" : undefined);
      timeline.fit();
      return true;
    };
    const projInput = h("input", { type: "file", accept: ".oxivideo,.json,application/zip,application/json", hidden: true });
    projInput.addEventListener("change", () => { const f = projInput.files && projInput.files[0]; projInput.value = ""; if (f) app.openProjectFile(f); });
    root.append(projInput);
    app.pickProject = () => projInput.click();

    app.loadSample = async () => {
      sampleBtn.disabled = true;
      const label = sampleBtn.querySelector("span");
      label.textContent = "Making a sample…";
      try {
        const files = await V.makeSamples();
        await app.importFiles(files, { addToTimeline: false, quiet: true });
        const byName = (n) => app.project.media.find((m) => m.name === n);
        app.edit((p) => {
          const a = byName("sample-city.mp4") || byName("sample-city.webm");
          const b = byName("sample-waves.mp4") || byName("sample-waves.webm");
          const img = byName("sample-sunset.png");
          const music = byName("sample-music.wav");
          if (a) addMediaClip(a, "main", null);
          if (img) addMediaClip(img, "main", null);
          if (b) addMediaClip(b, "main", null);
          const main = V.mainClips(p);
          if (main[1]) main[1].trans = { type: "crossfade", dur: 0.6 };
          if (main[2]) main[2].trans = { type: "slide", dur: 0.5 };
          V.layout(p);
          const len = V.duration(p); // of the pictures, before the music is added
          if (music) { const c = addMediaClip(music, null, 0); if (c) { c.out = Math.min(c.out, len); c.volume = 0.6; c.afadeOut = 1; } }
          const title = newClip({ type: "text", in: 0, out: 2.5, start: 0.3, text: { ...V.TEXT_DEFAULTS, content: "Weekend in the city", animIn: "pop", size: 110, weight: 800 } });
          title.track = freeTrack(p, "overlay", title.start, title.start + 2.5, null);
          p.clips.push(title);
          p.name = "Sample project";
        });
        fr.pristine();
        app.seek(0.8);
      } catch (e) {
        toast(`Could not make the sample: ${e.message || e}`, "err");
      } finally {
        sampleBtn.disabled = false;
        label.textContent = "Try a sample";
      }
    };

    async function restoreSaved() {
      let saved = null;
      try { saved = await DB.get("kv", "project"); } catch { saved = null; }
      if (saved && saved.json) {
        try {
          const p = JSON.parse(saved.json);
          if (p && p.v === 1 && Array.isArray(p.clips)) {
            app.project = p;
            V.layout(p);
            const loads = [];
            for (const m of p.media) {
              let rec = null;
              try { rec = await DB.get("blobs", m.id); } catch { rec = null; }
              if (rec && rec.blob) loads.push(prepareMedia(m, rec.blob));
              else app.rt.set(m.id, missingRt(m, "This file is missing from browser storage."));
            }
            changed({ structural: true, quiet: true });
            app.emit("media"); app.emit("select");
            // Drop stored files that the project no longer uses (removed from the bin earlier).
            DB.keys("blobs").then((keys) => {
              for (const k of keys || []) if (!p.media.some((m) => m.id === k)) DB.del("blobs", k).catch(() => {});
            }).catch(() => {});
            await Promise.all(loads);
            // restoring does not count as an edit
            past.length = 0; future.length = 0; updateTop();
          }
        } catch { /* corrupt save: start fresh */ }
      }
      if (ctx.file) await app.importFiles([ctx.file], { addToTimeline: app.project.clips.length === 0 || undefined });
    }

    sizeCanvas();
    updateTop();
    app.emit("media");
    app.emit("select");
    boot = restoreSaved();
    // One project per browser: say so when a second tab has it open too.
    const oneTab = (again) => navigator.locks.request("oxi-video-project", { ifAvailable: true }, (got) => {
      if (got) return new Promise((done) => { if (isAlive()) cleanups.push(done); else done(); });
      if (again) setTimeout(() => { if (isAlive()) oneTab(false); }, 1000); // a reloaded page may not have let go yet
      else toast("This project is also open in another tab. Close one of them: the last one to save wins.", "warn");
    }).catch(() => {});
    if (navigator.locks) oneTab(true);
    setTimeout(() => { if (isAlive()) { sizeCanvas(); timeline.resize(); } }, 50);
  }

  window.OXI_VIDEO = window.OXI_VIDEO || {};
  Object.assign(window.OXI_VIDEO, { ui: { h, icon, iconBtn, fmtTime, fmtDur, fmtBytes } });
})();
