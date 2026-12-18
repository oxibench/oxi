/* Oxibench · audio editor (site/editors/audio.js + audio.css).
 *
 * A multitrack editor that runs in this tab: tracks with clips, non-destructive effects, live
 * preview through Web Audio, offline render, undo/redo and a session kept in IndexedDB.
 * WAV is written here; FLAC, Opus and Ogg Vorbis go through the Rust engine (OXI_WASM_BRIDGE),
 * which also decodes the formats the browser cannot (M4A, AAC, …) to WAV first.
 * Pure vanilla JS, no innerHTML, nothing leaves the page. See DESIGN.md section 4.
 */
"use strict";

(function () {
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});

  /* ================================================================== utilities */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const dbToLin = (db) => Math.pow(10, db / 20);
  const linToDb = (l) => (l > 1e-7 ? 20 * Math.log10(l) : -140);
  let uidN = 0;
  const uid = (p) => `${p}${(Date.now() % 1e6).toString(36)}${(uidN++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const DEFAULT_SR = 48000; // the project rate unless the user picks 44.1 kHz
  const MIN_CLIP = 0.005;

  function fmtTime(t, frac = 2) {
    if (!isFinite(t)) t = 0;
    const neg = t < 0;
    t = Math.abs(t);
    let m = Math.floor(t / 60);
    let s = t - m * 60;
    const f = 10 ** frac;
    s = Math.round(s * f) / f;
    if (s >= 60) { s -= 60; m += 1; }
    const h = Math.floor(m / 60);
    m -= h * 60;
    const ss = s.toFixed(frac).padStart(frac ? 3 + frac : 2, "0");
    return `${neg ? "-" : ""}${h ? h + ":" + String(m).padStart(2, "0") : m}:${ss}`;
  }
  function fmtDur(t) {
    if (t < 10) return `${t.toFixed(2)} s`;
    if (t < 60) return `${t.toFixed(1)} s`;
    return fmtTime(t, 0);
  }
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  }
  function parseTime(str) {
    const s = String(str).trim();
    if (!s) return NaN;
    const parts = s.split(":");
    if (parts.length > 3 || parts.some((p) => p.trim() === "" || isNaN(Number(p)))) return NaN;
    return parts.reduce((a, p) => a * 60 + Number(p), 0);
  }
  const stem = (name) => String(name || "audio").replace(/\.[^.]+$/, "") || "audio";
  const extOf = (name) => (String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/) || [, ""])[1];

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
        else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) n.setAttribute(k, "");
        else n.setAttribute(k, String(v));
      }
    }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  }

  const SVGNS = "http://www.w3.org/2000/svg";
  const ICONS = {
    play: "M7 4.5v15l12-7.5z",
    pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
    stop: "M6.5 6.5h11v11h-11z",
    start: "M6 5v14M18 5.5v13L9 12z",
    end: "M18 5v14M6 5.5v13L15 12z",
    loop: "M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4",
    undo: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3",
    redo: "M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3",
    zoomIn: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M11 8v6M8 11h6",
    zoomOut: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M8 11h6",
    fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
    move: "M5 3l13 8-6 1.5L9 19z",
    range: "M9 4h6M12 4v16M9 20h6",
    split: "M12 3v18M7 7L3 12l4 5M17 7l4 5-4 5",
    trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
    copy: "M9 9h11v11H9zM5 15V4h11",
    paste: "M8 5H5v16h14V5h-3M9 3h6v4H9z",
    cut: "M6 9a3 3 0 100-6 3 3 0 000 6zM6 21a3 3 0 100-6 3 3 0 000 6zM20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12",
    dup: "M4 4h10v10H4zM10 10h10v10H10z",
    marker: "M6 3v18M6 4h12l-3 4 3 4H6",
    snap: "M6 3v8a6 6 0 0012 0V3M6 7h4M14 7h4",
    plus: "M12 5v14M5 12h14",
    open: "M4 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2z",
    download: "M12 4v12M7 11l5 5 5-5M5 20h14",
    help: "M12 3a9 9 0 100 18 9 9 0 000-18zM9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17v.5",
    sliders: "M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 8h4",
    close: "M6 6l12 12M18 6L6 18",
    volume: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 010 7",
    mute: "M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6",
    silence: "M3 12h3M9 12h.01M12 12h.01M15 12h.01M18 12h3M5 8v8M19 8v8",
    trim: "M8 3v18M16 3v18M3 8h5M16 8h5M3 16h5M16 16h5",
    newDoc: "M6 3h8l4 4v14H6zM14 3v4h4M12 11v6M9 14h6",
    sample: "M3 12h2l2-6 3 12 3-9 2 3h2M19 12h2",
    back: "M15 18l-6-6 6-6",
  };
  function icon(name) {
    const s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("class", "ed-audio-ico");
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", ICONS[name] || "");
    s.append(p);
    return s;
  }

  /* ================================================================== WAV and loudness */
  /** Interleave channels into a RIFF/WAVE file. bits: 16, 24 (PCM) or 32 (IEEE float). */
  function encodeWav(chans, sr, bits) {
    const ch = chans.length;
    const frames = chans[0] ? chans[0].length : 0;
    const bps = bits / 8;
    const dataLen = frames * ch * bps;
    const out = new ArrayBuffer(44 + dataLen);
    const v = new DataView(out);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + dataLen, true); str(8, "WAVE"); str(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * ch * bps, true); v.setUint16(32, ch * bps, true);
    v.setUint16(34, bits, true); str(36, "data"); v.setUint32(40, dataLen, true);
    let o = 44;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < ch; c++) {
        const x = chans[c][i];
        if (bits === 16) { const s = clamp(x, -1, 1); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); o += 2; }
        else if (bits === 24) {
          const s = clamp(x, -1, 1);
          const n = Math.round(s < 0 ? s * 8388608 : s * 8388607);
          v.setUint8(o, n & 255); v.setUint8(o + 1, (n >> 8) & 255); v.setUint8(o + 2, (n >> 16) & 255); o += 3;
        } else { v.setFloat32(o, x, true); o += 4; }
      }
    }
    return out;
  }

  /** Integrated loudness (ITU-R BS.1770-4, gated), in LUFS, of equal-weight channels. */
  function measureLufs(chans, sr) {
    const shelf = (() => {
      const G = 3.999843853973347, Q = 0.7071752369554196, fc = 1681.9744509555319;
      const K = Math.tan(Math.PI * fc / sr), Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
      const a0 = 1 + K / Q + K * K;
      return { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    })();
    const hp = (() => {
      const Q = 0.5003270373238773, fc = 38.13547087602444;
      const K = Math.tan(Math.PI * fc / sr);
      const a0 = 1 + K / Q + K * K;
      return { b: [1, -2, 1], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    })();
    const step = Math.max(1, Math.round(sr * 0.1));
    const frames = chans[0] ? chans[0].length : 0;
    const nSteps = Math.ceil(frames / step);
    if (frames < sr * 0.4) return -Infinity;
    const energy = new Float64Array(nSteps);
    for (const x of chans) {
      let s1x1 = 0, s1x2 = 0, s1y1 = 0, s1y2 = 0, s2x1 = 0, s2x2 = 0, s2y1 = 0, s2y2 = 0;
      for (let i = 0; i < frames; i++) {
        const xi = x[i];
        const y1 = shelf.b[0] * xi + shelf.b[1] * s1x1 + shelf.b[2] * s1x2 - shelf.a[0] * s1y1 - shelf.a[1] * s1y2;
        s1x2 = s1x1; s1x1 = xi; s1y2 = s1y1; s1y1 = y1;
        const y2 = hp.b[0] * y1 + hp.b[1] * s2x1 + hp.b[2] * s2x2 - hp.a[0] * s2y1 - hp.a[1] * s2y2;
        s2x2 = s2x1; s2x1 = y1; s2y2 = s2y1; s2y1 = y2;
        energy[(i / step) | 0] += y2 * y2;
      }
    }
    const blocks = [];
    for (let i = 0; i + 4 <= nSteps; i++) {
      const n = Math.min(step * 4, frames - i * step);
      const z = (energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]) / n;
      blocks.push(z);
    }
    const lk = (z) => -0.691 + 10 * Math.log10(z || 1e-12);
    const abs = blocks.filter((z) => lk(z) > -70);
    if (!abs.length) return -Infinity;
    const mean1 = abs.reduce((a, b) => a + b, 0) / abs.length;
    const rel = lk(mean1) - 10;
    const g = abs.filter((z) => lk(z) > rel);
    if (!g.length) return -Infinity;
    return lk(g.reduce((a, b) => a + b, 0) / g.length);
  }

  /* ================================================================== IndexedDB session store */
  const DB_NAME = "oxibench-audio-editor";
  const store = (() => {
    let dbP = null;
    const open = () => {
      if (!dbP) {
        dbP = new Promise((resolve, reject) => {
          try {
            const rq = indexedDB.open(DB_NAME, 1);
            rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
            rq.onsuccess = () => resolve(rq.result);
            rq.onerror = () => reject(rq.error);
            rq.onblocked = () => reject(new Error("blocked"));
          } catch (e) { reject(e); }
        });
        dbP.catch(() => { dbP = null; });
      }
      return dbP;
    };
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction("kv", mode);
        const r = fn(t.objectStore("kv"));
        t.oncomplete = () => resolve(r && "result" in r ? r.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    return {
      get: (k) => tx("readonly", (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx("readwrite", (s) => s.put(v, k)).then(() => true).catch(() => false),
      del: (k) => tx("readwrite", (s) => s.delete(k)).catch(() => {}),
      clear: () => tx("readwrite", (s) => s.clear()).catch(() => {}),
      keys: () => tx("readonly", (s) => s.getAllKeys()).catch(() => []),
    };
  })();

  /* ================================================================== peaks */
  const PEAK_BASE = 256;
  /** Min/max pyramid over all channels: level 0 covers PEAK_BASE frames per entry. */
  function buildPeaks(buf) {
    const n = buf.length;
    const chans = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
    const len0 = Math.ceil(n / PEAK_BASE);
    let cur = new Float32Array(len0 * 2);
    for (let b = 0; b < len0; b++) {
      let mn = 1, mx = -1;
      const a = b * PEAK_BASE, e = Math.min(n, a + PEAK_BASE);
      for (const d of chans) for (let i = a; i < e; i++) { const x = d[i]; if (x < mn) mn = x; if (x > mx) mx = x; }
      cur[b * 2] = mn; cur[b * 2 + 1] = mx;
    }
    const levels = [{ block: PEAK_BASE, data: cur }];
    while (cur.length / 2 > 8) {
      const m = Math.ceil(cur.length / 4);
      const nx = new Float32Array(m * 2);
      for (let i = 0; i < m; i++) {
        const a = i * 4, b = Math.min(cur.length - 2, a + 2);
        nx[i * 2] = Math.min(cur[a], cur[b]);
        nx[i * 2 + 1] = Math.max(cur[a + 1], cur[b + 1]);
      }
      levels.push({ block: levels[levels.length - 1].block * 2, data: nx });
      cur = nx;
    }
    return { levels, chans, frames: n };
  }
  /** Min and max of the source between frames f0 and f1 (f1 > f0); out = [min, max]. */
  function peakRange(pk, f0, f1, out) {
    const n = pk.frames;
    f0 = clamp(Math.floor(f0), 0, n);
    f1 = clamp(Math.ceil(f1), f0 + 1, n);
    if (f0 >= n) { out[0] = 0; out[1] = 0; return; }
    let mn = 1, mx = -1;
    const span = f1 - f0;
    if (span <= PEAK_BASE) {
      for (const d of pk.chans) for (let i = f0; i < f1; i++) { const x = d[i]; if (x < mn) mn = x; if (x > mx) mx = x; }
    } else {
      let L = 0;
      while (L + 1 < pk.levels.length && pk.levels[L + 1].block <= span) L++;
      const { block, data } = pk.levels[L];
      const a = Math.floor(f0 / block), b = Math.min(data.length / 2, Math.ceil(f1 / block));
      for (let i = a; i < b; i++) { const lo = data[i * 2], hi = data[i * 2 + 1]; if (lo < mn) mn = lo; if (hi > mx) mx = hi; }
    }
    out[0] = mn > mx ? 0 : mn; out[1] = mx < mn ? 0 : mx;
  }

  /* ================================================================== sample synthesis */
  /** A short stereo demo: a chord track and a beat track, so the timeline has something to edit. */
  function synthSample(kind, SR) {
    const len = SR * 16;
    const L = new Float32Array(len), R = new Float32Array(len);
    if (kind === "chords") {
      const chords = [[220, 277.18, 329.63], [196, 246.94, 293.66], [174.61, 220, 261.63], [196, 246.94, 293.66]];
      for (let i = 0; i < len; i++) {
        const t = i / SR, bar = Math.floor(t / 4) % 4, tb = t % 4;
        const env = Math.min(1, tb / 0.08) * Math.exp(-tb * 0.45) * (1 - Math.max(0, (tb - 3.7) / 0.3));
        let a = 0, b = 0;
        chords[bar].forEach((f, k) => {
          const w = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.sin(6 * Math.PI * f * t);
          a += w * (k === 2 ? 0.6 : 1); b += w * (k === 0 ? 0.6 : 1);
        });
        const vib = 1 + 0.15 * Math.sin(2 * Math.PI * 0.25 * t);
        L[i] = 0.16 * env * a * vib; R[i] = 0.16 * env * b * vib;
      }
    } else {
      const beat = 0.5;
      let seed = 12345;
      const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
      for (let i = 0; i < len; i++) {
        const t = i / SR, tb = t % beat, step = Math.floor(t / beat);
        let x = 0;
        if (step % 2 === 0) x += 0.9 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-tb * 30)) * tb) * Math.exp(-tb * 9); // kick
        else x += 0.3 * rnd() * Math.exp(-tb * 18); // snare-ish
        const th = t % (beat / 2);
        x += 0.12 * rnd() * Math.exp(-th * 60); // hat
        const pan = 0.5 + 0.25 * Math.sin(t * 1.3);
        L[i] = x * (1 - pan) * 1.4; R[i] = x * pan * 1.4;
      }
    }
    const buf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: SR });
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    return buf;
  }

  /* ================================================================== the editor */
  function create(mount, ctx) {
    let alive = true;
    const cleanups = [];
    const listen = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); cleanups.push(() => target.removeEventListener(ev, fn, opts)); };
    const toast = (text, kind) => { try { ctx.toast && ctx.toast(text, kind); } catch { /* shell without toasts */ } };
    const TOUCH = window.matchMedia("(pointer: coarse)").matches; // hints say "tap" and "double-tap", never Shift or Press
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

    /* ---------------------------------------------------------- project state */
    let SR = DEFAULT_SR; // project sample rate: every source is decoded to it
    const newState = () => ({ name: "Untitled project", sources: {}, tracks: [], markers: [], masterDb: 0, rate: SR });
    let S = newState();
    const buffers = new Map();   // source id -> AudioBuffer (48 kHz)
    const peaksOf = new Map();   // source id -> peak pyramid
    const srcBlobs = new Map();  // source id -> { name, type, bytes } kept for the session store
    const reversedCache = new Map();
    const gateCache = new Map();

    const clipDur = (c) => c.srcDur / c.speed;
    const clipEnd = (c) => c.start + clipDur(c);
    const srcLen = (c) => (buffers.has(c.src) ? buffers.get(c.src).duration : S.sources[c.src] ? S.sources[c.src].frames / SR : 0);
    const trackById = (id) => S.tracks.find((t) => t.id === id) || null;
    function findClip(id) {
      for (const t of S.tracks) { const c = t.clips.find((x) => x.id === id); if (c) return { clip: c, track: t }; }
      return null;
    }
    const projectDur = () => S.tracks.reduce((m, t) => t.clips.reduce((mm, c) => Math.max(mm, clipEnd(c)), m), 0);
    const hasClips = () => S.tracks.some((t) => t.clips.length > 0);
    const clone = (o) => JSON.parse(JSON.stringify(o));

    const view = { pps: 80, t0: 0, tool: "move", snap: true, loop: false, follow: true };
    const sel = { clips: new Set(), track: null, range: null, rangeAll: false, marker: null };
    let playPos = 0;
    let clipboard = null;

    /* ---------------------------------------------------------- history */
    const undoStack = [];
    const redoStack = [];
    let lastKey = null;
    let lastKeyAt = 0;
    const snap = () => JSON.stringify(S);
    function pushHistory(before, key) {
      const now = performance.now();
      if (key && key === lastKey && now - lastKeyAt < 1000) { lastKeyAt = now; return; }
      lastKey = key || null; lastKeyAt = now;
      undoStack.push(before);
      if (undoStack.length > 100) undoStack.shift();
      redoStack.length = 0;
    }
    /** Run a change to the project as one undo step. kind: "params" updates a running preview in
     *  place; "structure" rebuilds it. */
    function edit(label, fn, opts = {}) {
      const before = snap();
      fn();
      if (snap() === before) return false;
      pushHistory(before, opts.key);
      changed(opts.kind || "structure");
      return true;
    }
    function applySnapshot(str) {
      S = JSON.parse(str);
      S.rate = SR; // the project rate is a setting, not an edit: undo never changes it
      for (const id of [...sel.clips]) if (!findClip(id)) sel.clips.delete(id);
      if (sel.track && !trackById(sel.track)) sel.track = null;
      if (sel.marker && !S.markers.some((m) => m.id === sel.marker)) sel.marker = null;
      changed("structure");
    }
    function undo() {
      if (!undoStack.length) return;
      redoStack.push(snap());
      applySnapshot(undoStack.pop());
      lastKey = null;
      announce("Undo");
    }
    function redo() {
      if (!redoStack.length) return;
      undoStack.push(snap());
      applySnapshot(redoStack.pop());
      lastKey = null;
      announce("Redo");
    }

    /* ---------------------------------------------------------- model operations */
    const TRACK_COLORS = ["--accent-primary", "--info", "--success", "--warning", "--fmt-media-fg", "--fmt-image-fg"];
    function addTrack(name) {
      const n = S.tracks.length;
      const t = { id: uid("t"), name: name || `Track ${n + 1}`, vol: 0, pan: 0, mute: false, solo: false, color: n % TRACK_COLORS.length, clips: [] };
      S.tracks.push(t);
      return t;
    }
    function makeClip(srcId, start) {
      const src = S.sources[srcId];
      return {
        id: uid("c"), src: srcId, name: stem(src.name), start, srcIn: 0, srcDur: buffers.has(srcId) ? buffers.get(srcId).duration : src.frames / SR, speed: 1, keepPitch: true,
        gainDb: 0, fadeIn: 0, fadeOut: 0, reverse: false, norm: 0, eq: { low: 0, mid: 0, high: 0 }, gate: { on: false, thr: -45 },
      };
    }
    const f32b64 = (a) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let t = ""; for (let i = 0; i < u.length; i += 8192) t += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(t); };
    function fixFades(c) {
      const d = clipDur(c);
      c.fadeIn = clamp(c.fadeIn || 0, 0, d);
      c.fadeOut = clamp(c.fadeOut || 0, 0, Math.max(0, d - c.fadeIn));
    }
    /** Split clip c at timeline time t; returns the new right-hand clip, or null. */
    function splitClip(track, c, t) {
      const d = clipDur(c);
      const tau = t - c.start;
      if (tau <= MIN_CLIP || tau >= d - MIN_CLIP) return null;
      const right = clone(c);
      right.id = uid("c");
      right.start = t;
      const srcAt = tau * c.speed;
      const oldIn = c.srcIn, oldDur = c.srcDur;
      if (!c.reverse) {
        c.srcDur = srcAt;
        right.srcIn = oldIn + srcAt; right.srcDur = oldDur - srcAt;
      } else {
        c.srcIn = oldIn + oldDur - srcAt; c.srcDur = srcAt;
        right.srcIn = oldIn; right.srcDur = oldDur - srcAt;
      }
      c.fadeOut = 0; right.fadeIn = 0;
      fixFades(c); fixFades(right);
      track.clips.splice(track.clips.indexOf(c) + 1, 0, right);
      return right;
    }
    function splitTrackAt(track, t) {
      for (const c of [...track.clips]) if (t > c.start && t < clipEnd(c)) splitClip(track, c, t);
    }
    /** Move the edges of a clip to ns/ne (timeline seconds), limited by the source and a minimum size. */
    function setClipRange(c, ns, ne, drag) {
      const sp = c.speed, sl = srcLen(c);
      const oldS = c.start, oldE = clipEnd(c);
      let dl = ns - oldS, de = oldE - ne;
      const room = (c.reverse ? sl - (c.srcIn + c.srcDur) : c.srcIn) / sp;
      const roomR = (c.reverse ? c.srcIn : sl - (c.srcIn + c.srcDur)) / sp;
      dl = Math.max(dl, -room); de = Math.max(de, -roomR);
      const maxTotal = oldE - oldS - MIN_CLIP;
      if (dl + de > maxTotal) { if (drag === "left") dl = maxTotal - de; else de = maxTotal - dl; }
      c.start = oldS + dl;
      c.srcDur = Math.max(MIN_CLIP * c.speed, c.srcDur - (dl + de) * sp);
      if (c.reverse) c.srcIn = Math.max(0, c.srcIn + de * sp);
      else c.srcIn = Math.max(0, c.srcIn + dl * sp);
      c.srcDur = Math.min(c.srcDur, sl - c.srcIn);
      fixFades(c);
    }
    const EPS = 1e-6;
    /** Remove [a,b) from the tracks; with ripple, later clips move left. */
    function removeRange(trackIds, a, b, ripple) {
      for (const tid of trackIds) {
        const t = trackById(tid);
        if (!t) continue;
        splitTrackAt(t, a); splitTrackAt(t, b);
        t.clips = t.clips.filter((c) => !(c.start >= a - EPS && clipEnd(c) <= b + EPS));
        if (ripple) for (const c of t.clips) if (c.start >= b - EPS) c.start -= b - a;
      }
    }
    function insertGap(trackIds, at, len) {
      for (const tid of trackIds) {
        const t = trackById(tid);
        if (!t) continue;
        splitTrackAt(t, at);
        for (const c of t.clips) if (c.start >= at - EPS) c.start += len;
      }
    }
    /** Clone the part of each track inside [a,b), starting at 0. */
    function extractRange(trackIds, a, b) {
      return trackIds.map((tid) => {
        const t = trackById(tid);
        const tmp = { clips: clone(t.clips) };
        splitTrackAt(tmp, a); splitTrackAt(tmp, b);
        return tmp.clips.filter((c) => c.start >= a - EPS && clipEnd(c) <= b + EPS).map((c) => { c.id = uid("c"); c.start -= a; return c; });
      });
    }
    const affectedTracks = () => (!sel.track || sel.rangeAll ? S.tracks.map((t) => t.id) : [sel.track]);
    const rangeOk = () => sel.range && sel.range.b - sel.range.a > 0.002;

    /* ---------------------------------------------------------- audio graph */
    let ac = null, masterGain = null, anaL = null, anaR = null;
    function ensureAudio() {
      if (!ac) {
        ac = new AudioContext({ latencyHint: "interactive" });
        masterGain = ac.createGain();
        masterGain.gain.value = dbToLin(S.masterDb);
        const split = ac.createChannelSplitter(2);
        anaL = ac.createAnalyser(); anaR = ac.createAnalyser();
        anaL.fftSize = 1024; anaR.fftSize = 1024;
        masterGain.connect(ac.destination);
        masterGain.connect(split);
        split.connect(anaL, 0); split.connect(anaR, 1);
      }
      return ac;
    }

    function reversedFull(srcId) {
      let r = reversedCache.get(srcId);
      if (!r) {
        const b = buffers.get(srcId);
        r = new AudioBuffer({ length: b.length, numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
        for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch).slice(); d.reverse(); r.copyToChannel(d, ch); }
        reversedCache.set(srcId, r);
      }
      return r;
    }
    /** The audio a clip plays: the source (or its reverse) with an offset, or a gated copy. */
    function clipBuffer(c) {
      if (needsStretch(c)) {
        const st = stretchCache.get(stretchKey(c));
        if (!st) { requestStretch(c); return null; } // not ready: the clip stays silent rather than play at the wrong pitch
        return { buf: st, offset: 0, stretched: true };
      }
      return rawClipBuffer(c);
    }
    function rawClipBuffer(c) {
      const b = buffers.get(c.src);
      if (!c.gate || !c.gate.on) {
        if (c.reverse) return { buf: reversedFull(c.src), offset: b.duration - (c.srcIn + c.srcDur) };
        return { buf: b, offset: c.srcIn };
      }
      const key = `${c.src}|${c.srcIn.toFixed(5)}|${c.srcDur.toFixed(5)}|${c.reverse ? 1 : 0}|${c.gate.thr}`;
      let g = gateCache.get(key);
      if (!g) {
        g = applyGate(b, c.srcIn, c.srcDur, c.gate.thr, c.reverse);
        gateCache.set(key, g);
        if (gateCache.size > 10) gateCache.delete(gateCache.keys().next().value);
      }
      return { buf: g, offset: 0 };
    }
    /** Noise gate on a region of a buffer: envelope follower, 30 ms hold, 3 ms attack, 60 ms release. */
    function applyGate(b, srcIn, srcDur, thrDb, rev) {
      const f0 = clamp(Math.floor(srcIn * SR), 0, b.length);
      const n = clamp(Math.ceil(srcDur * SR), 1, b.length - f0);
      const out = new AudioBuffer({ length: n, numberOfChannels: b.numberOfChannels, sampleRate: SR });
      const thr = dbToLin(thrDb), thrClose = thr * 0.8;
      const hold = Math.round(0.03 * SR), aCoef = 1 - Math.exp(-1 / (0.003 * SR)), rCoef = 1 - Math.exp(-1 / (0.06 * SR));
      const dat = [];
      for (let ch = 0; ch < b.numberOfChannels; ch++) dat.push(b.getChannelData(ch));
      const o = dat.map(() => new Float32Array(n));
      let env = 0, open = false, held = 0, gain = 0;
      for (let i = 0; i < n; i++) {
        let pk = 0;
        for (const d of dat) { const v = Math.abs(d[f0 + i]); if (v > pk) pk = v; }
        env = pk > env ? pk : env + (pk - env) * 0.002;
        if (env > thr) { open = true; held = hold; } else if (open && env < thrClose) { if (held > 0) held--; else open = false; }
        gain += ((open ? 1 : 0) - gain) * (open ? aCoef : rCoef);
        for (let ch = 0; ch < dat.length; ch++) o[ch][i] = dat[ch][f0 + i] * gain;
      }
      o.forEach((d, ch) => { if (rev) d.reverse(); out.copyToChannel(d, ch); });
      return out;
    }

    /* ---------------------------------------------------------- pitch-preserving speed (WSOLA, off the main thread) */
    const needsStretch = (c) => Math.abs(c.speed - 1) > 1e-6 && c.keepPitch !== false;
    const stretchKey = (c) => `${c.src}|${c.srcIn.toFixed(5)}|${c.srcDur.toFixed(5)}|${c.reverse ? 1 : 0}|${c.gate && c.gate.on ? c.gate.thr : "-"}|${c.speed}|${SR}`;
    const stretchCache = new Map(); // key -> AudioBuffer
    const stretchJobs = new Map();  // key -> { clipId, job, promise, progress }
    let tsReady = null;
    function loadStretcher() {
      if (window.OXI_TIMESTRETCH) return Promise.resolve(window.OXI_TIMESTRETCH);
      if (!tsReady) {
        tsReady = new Promise((resolve, reject) => {
          const sc = document.createElement("script");
          sc.src = new URL("editors/timestretch.js", document.baseURI).href;
          sc.onload = () => (window.OXI_TIMESTRETCH ? resolve(window.OXI_TIMESTRETCH) : reject(new Error("timestretch.js did not load")));
          sc.onerror = () => reject(new Error("Could not load editors/timestretch.js. Check your connection and try again."));
          document.head.append(sc);
        });
        tsReady.catch(() => { tsReady = null; });
      }
      return tsReady;
    }
    function refreshPrep() {
      if (!prepEl) return;
      const n = stretchJobs.size;
      prepEl.hidden = n === 0;
      if (!n) return;
      let p = 0;
      for (const j of stretchJobs.values()) p += j.progress || 0;
      prepEl.lastChild.textContent = ` Preparing ${n > 1 ? n + " clips" : "speed change"}… ${Math.round((p / n) * 100)}%`;
    }
    /** Start (or join) the stretch of clip c; resolves with the stretched AudioBuffer. */
    function requestStretch(c) {
      const key = stretchKey(c);
      const have = stretchCache.get(key);
      if (have) return Promise.resolve(have);
      const running = stretchJobs.get(key);
      if (running) return running.promise;
      // A newer setting of the same clip replaces the older request.
      for (const [k, j] of stretchJobs) if (j.clipId === c.id && k !== key) { j.job && j.job.cancel(); stretchJobs.delete(k); }
      const entry = { clipId: c.id, job: null, promise: null, progress: 0 };
      stretchJobs.set(key, entry);
      const sp = c.speed, rate = SR, frames0 = Math.round(c.srcDur * SR);
      entry.promise = (async () => {
        const TS = await loadStretcher();
        const cb = rawClipBuffer(c);
        const chans = [];
        const f0 = clamp(Math.round(cb.offset * SR), 0, cb.buf.length);
        const f1 = clamp(f0 + frames0, f0, cb.buf.length);
        for (let ch = 0; ch < cb.buf.numberOfChannels; ch++) chans.push(cb.buf.getChannelData(ch).slice(f0, f1));
        if (!chans.length || !chans[0].length) throw new Error("empty");
        entry.job = TS.job(chans, rate, sp, { onProgress: (p) => { entry.progress = p; refreshPrep(); } });
        const out = await entry.job.promise;
        const ab = new AudioBuffer({ length: out[0].length, numberOfChannels: out.length, sampleRate: rate });
        out.forEach((d, i) => ab.copyToChannel(d, i));
        if (rate === SR) {
          stretchCache.set(key, ab);
          while (stretchCache.size > 16) stretchCache.delete(stretchCache.keys().next().value);
        }
        return ab;
      })();
      const done = () => { if (stretchJobs.get(key) === entry) stretchJobs.delete(key); refreshPrep(); };
      entry.promise.then(() => { done(); if (alive) { if (playing) restartSoon(); markDirty(); } }, (e) => { done(); if (alive && e && e.message !== "cancelled" && e.message !== "empty") toast("Could not change the speed without changing the pitch. Turn off Keep pitch to use tape-style speed."); });
      refreshPrep();
      return entry.promise;
    }
    /** Ask for every stretch the project needs (called after edits so Play does not wait). */
    let prefetchTimer = 0;
    function prefetchStretches() {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        if (!alive) return;
        for (const t of S.tracks) for (const c of t.clips) if (needsStretch(c) && buffers.has(c.src)) requestStretch(c).catch(() => {});
      }, 220);
    }
    /** Resolve once every stretched clip that overlaps [from, to) is ready. */
    async function ensureStretched(from, to) {
      const waits = [];
      for (const t of S.tracks) for (const c of t.clips) {
        if (!needsStretch(c) || !buffers.has(c.src) || clipEnd(c) <= from || c.start >= to) continue;
        if (!stretchCache.has(stretchKey(c))) waits.push(requestStretch(c).catch(() => null));
      }
      if (waits.length) await Promise.all(waits);
    }

    const panGains = (pan) => { const p = clamp(pan, -1, 1); return [p > 0 ? Math.cos(p * Math.PI / 2) : 1, p < 0 ? Math.cos(-p * Math.PI / 2) : 1]; };
    const trackLevel = (t, anySolo) => (anySolo ? (t.solo ? 1 : 0) : (t.mute ? 0 : 1)) * dbToLin(t.vol);

    /** Gain automation for one clip: its gain, normalisation and the two fades.
     *  `fromPos` (timeline seconds) happens at ctx time `baseT`. */
    function scheduleGain(param, c, fromPos, baseT) {
      const g = dbToLin(c.gainDb) * (c.norm || 1);
      const dur = clipDur(c);
      const fi = Math.min(c.fadeIn, dur), fo = Math.min(c.fadeOut, dur - fi);
      const tau0 = Math.max(fromPos, c.start) - c.start;
      const T = (tau) => baseT + (c.start + tau - fromPos);
      const env = (tau) => (fi > 0 && tau < fi ? tau / fi : fo > 0 && tau > dur - fo ? Math.max(0, (dur - tau) / fo) : 1);
      param.cancelScheduledValues(0);
      param.setValueAtTime(g * env(tau0), T(tau0));
      if (fi > 0 && tau0 < fi) param.linearRampToValueAtTime(g, T(fi));
      if (fo > 0) {
        const ts = Math.max(tau0, fi, dur - fo);
        if (ts > tau0) param.setValueAtTime(g, T(ts));
        param.linearRampToValueAtTime(0, T(dur));
      }
    }

    function buildClip(actx, out, c, o) {
      if (!buffers.has(c.src)) return null;
      const cb = clipBuffer(c);
      if (!cb) return null;
      const sp = cb.stretched ? 1 : clamp(c.speed, 0.05, 16);
      const end = Math.min(clipEnd(c), o.to);
      const startPos = Math.max(c.start, o.from);
      const dur = end - startPos;
      if (dur <= 1e-6) return null;
      const src = actx.createBufferSource();
      src.buffer = cb.buf;
      src.playbackRate.value = sp;
      const eq = [];
      let tail = src;
      if (c.eq && (c.eq.low || c.eq.mid || c.eq.high)) {
        const mk = (type, f, gdb, q) => { const n = actx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.gain.value = gdb; if (q) n.Q.value = q; return n; };
        eq.push(mk("lowshelf", 200, c.eq.low), mk("peaking", 1000, c.eq.mid, 0.8), mk("highshelf", 4000, c.eq.high));
        for (const n of eq) { tail.connect(n); tail = n; }
      }
      const gn = actx.createGain();
      tail.connect(gn); gn.connect(out);
      const when = o.base + (startPos - o.from);
      const skip = startPos - c.start;
      src.start(when, Math.min(cb.offset + skip * sp, Math.max(0, cb.buf.duration - 1e-4)));
      src.stop(when + dur);
      scheduleGain(gn.gain, c, o.from, o.base);
      return { src, gn, eq };
    }
    function buildGraph(actx, dest, o) {
      const g = { clipNodes: new Map(), trackNodes: new Map(), srcs: [], from: o.from, to: o.to, base: o.base };
      const anySolo = S.tracks.some((t) => t.solo);
      for (const t of S.tracks) {
        const lvl = trackLevel(t, anySolo);
        if (o.skipSilent && lvl === 0) continue;
        // Balance, not a summing panner: centre is unity and panning only turns the far side down.
        const gain = actx.createGain(), split = actx.createChannelSplitter(2), merge = actx.createChannelMerger(2);
        const gL = actx.createGain(), gR = actx.createGain();
        gain.channelCount = 2; gain.channelCountMode = "explicit"; gain.channelInterpretation = "speakers"; // mono clips play as L = R at full level
        gain.gain.value = lvl;
        const [pl, pr] = panGains(t.pan);
        gL.gain.value = pl; gR.gain.value = pr;
        gain.connect(split); split.connect(gL, 0); split.connect(gR, 1);
        gL.connect(merge, 0, 0); gR.connect(merge, 0, 1); merge.connect(dest);
        g.trackNodes.set(t.id, { gain, gL, gR, split, merge });
        for (const c of t.clips) {
          if (clipEnd(c) <= o.from || c.start >= o.to) continue;
          const n = buildClip(actx, gain, c, o);
          if (n) { g.clipNodes.set(c.id, n); g.srcs.push(n.src); }
        }
      }
      return g;
    }
    function killGraph(g) {
      for (const s of g.srcs) { try { s.stop(); } catch { /* not started */ } try { s.disconnect(); } catch { /* gone */ } }
      for (const tn of g.trackNodes.values()) { try { tn.gain.disconnect(); tn.merge.disconnect(); } catch { /* gone */ } }
    }

    /* ---------------------------------------------------------- playback */
    let playing = false;
    let starting = false;
    let iters = [];
    let playMode = { kind: "all", a: 0, b: 0 };
    let playStart = 0;
    let grain = null;
    const loopRegion = () => (rangeOk() ? { a: sel.range.a, b: sel.range.b } : { a: 0, b: Math.max(0.05, projectDur()) });
    function getPos() {
      if (!playing || !ac) return playPos;
      const now = ac.currentTime;
      if (shuttle) {
        const e = Math.max(0, now - shuttle.base) * Math.abs(shuttle.rate);
        return shuttle.rate > 0 ? Math.min(shuttle.b, shuttle.a + e) : Math.max(shuttle.a, shuttle.b - e);
      }
      const it = iters[0];
      if (!it) return playPos;
      return clamp(it.from + Math.max(0, now - it.base), it.from, it.to);
    }
    function mkIter(from, to, base) {
      const g = buildGraph(ac, masterGain, { from, to, base });
      return { g, from, to, base, end: base + (to - from) };
    }
    async function play(mode) {
      if (!hasClips()) { toast("Open or add some audio first."); return; }
      stopGrain();
      try { ensureAudio(); if (ac.state !== "running") await ac.resume(); } catch { toast("The browser would not start audio. Click the page and try again."); return; }
      if (playing) stopNodes();
      const total = projectDur();
      let from = playPos, to = total;
      playMode = { kind: "all", a: 0, b: 0 };
      if (mode === "selection" && rangeOk()) { from = sel.range.a; to = sel.range.b; playMode = { kind: "sel", a: from, b: to }; }
      else if (view.loop) {
        const r = loopRegion();
        playMode = { kind: "loop", a: r.a, b: r.b };
        from = playPos >= r.a && playPos < r.b - 0.01 ? playPos : r.a; to = r.b;
      } else if (from >= total - 0.01) from = 0;
      if (to - from < 0.005) return;
      if (S.tracks.some((t) => t.clips.some((c) => needsStretch(c) && clipEnd(c) > from && c.start < to && !stretchCache.has(stretchKey(c))))) {
        if (starting) return;
        starting = true;
        try { await ensureStretched(from, to); } finally { starting = false; }
        if (!alive || playing) return;
      }
      playStart = from;
      iters = [mkIter(from, to, ac.currentTime + 0.05)];
      playing = true;
      refreshTransport();
      kick();
    }
    function stopNodes() { for (const it of iters) killGraph(it.g); iters = []; killShuttle(); }

    /* ---- J / K / L shuttle: the mix of the next (or previous) 20 s is rendered, reversed for J, and played at 1×, 2× or 4× like a tape. */
    let shuttle = null, shuttleToken = 0, kHeld = false;
    function killShuttle() {
      shuttleToken++;
      if (shuttle) { try { shuttle.src.onended = null; shuttle.src.stop(); shuttle.src.disconnect(); } catch { /* done */ } shuttle = null; }
    }
    async function startShuttle(rate) {
      if (!hasClips()) { toast("Open or add some audio first."); return; }
      try { ensureAudio(); if (ac.state !== "running") await ac.resume(); } catch { toast("The browser would not start audio. Click the page and try again."); return; }
      const pos = getPos(), total = projectDur();
      if (playing) { stopNodes(); playing = false; } else killShuttle();
      playPos = pos;
      const token = shuttleToken;
      const span = 20;
      const a = rate > 0 ? pos : Math.max(0, pos - span), b = rate > 0 ? Math.min(total, pos + span) : pos;
      if (b - a < 0.02) { toast(rate > 0 ? "That is the end of the project." : "That is the start of the project."); refreshTransport(); markDirty(); return; }
      let buf;
      try {
        await ensureStretched(a, b);
        buf = await renderMix({ from: a, to: b, channels: 2, sr: SR, master: false });
      } catch { return; }
      if (!alive || token !== shuttleToken || playing) return;
      if (rate < 0) {
        const r = new AudioBuffer({ length: buf.length, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
        for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c).slice(); d.reverse(); r.copyToChannel(d, c); }
        buf = r;
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.abs(rate);
      src.connect(masterGain);
      const base = ac.currentTime + 0.03;
      src.start(base);
      shuttle = { rate, src, a, b, base };
      src.onended = () => {
        if (!shuttle || shuttle.src !== src) return;
        const edge = rate > 0 ? b : a;
        playPos = edge; shuttle = null; playing = false;
        if ((rate > 0 && edge < total - 0.01) || (rate < 0 && edge > 0.01)) { playing = false; startShuttle(rate); }
        else { refreshTransport(); markDirty(); }
      };
      playing = true;
      refreshTransport();
      announce(`${rate < 0 ? "Reverse" : "Forward"} ${Math.abs(rate)}×`);
      kick();
    }
    function shuttleKey(dir) {
      const cur = shuttle ? shuttle.rate : playing ? 1 : 0;
      if (kHeld) { seek(Math.max(0, getPos() + dir / 30), { audition: true }); ensureVisible(playPos); return; }
      let next;
      if (dir > 0) next = cur <= 0 ? 1 : Math.min(4, cur * 2);
      else next = cur >= 0 ? -1 : Math.max(-4, cur * 2);
      if (next === 1 && !shuttle) { if (!playing) play(); return; }
      if (next === 1) { const p = getPos(); stopNodes(); playing = false; playPos = p; play(); return; }
      startShuttle(next);
    }
    function pause() {
      if (!playing) return;
      playPos = getPos();
      stopNodes();
      playing = false;
      refreshTransport();
      markDirty();
    }
    function stop() {
      const wasPlaying = playing;
      if (playing) { stopNodes(); playing = false; }
      stopGrain();
      playPos = wasPlaying ? playStart : 0;
      if (!wasPlaying) playPos = 0;
      ensureVisible(playPos);
      refreshTransport();
      markDirty();
    }
    function seek(t, opts = {}) {
      t = Math.max(0, t);
      if (playing) {
        stopNodes();
        playPos = t;
        const to = playMode.kind === "all" ? projectDur() : playMode.b;
        const from = playMode.kind !== "all" && (t < playMode.a || t >= playMode.b) ? playMode.a : t;
        if (to - from > 0.005) { iters = [mkIter(from, to, ac.currentTime + 0.03)]; } else { playing = false; }
        refreshTransport();
      } else {
        playPos = t;
        if (opts.audition) grainAt(t);
      }
      markDirty();
    }
    let restartQueued = false;
    function restartSoon() {
      if (restartQueued || !playing) return;
      restartQueued = true;
      setTimeout(() => {
        restartQueued = false;
        if (!playing || !alive) return;
        const pos = getPos();
        stopNodes();
        const to = playMode.kind === "all" ? projectDur() : playMode.b;
        const from = playMode.kind === "all" ? Math.min(pos, to) : clamp(pos, playMode.a, playMode.b);
        if (to - from > 0.005) iters = [mkIter(from, to, ac.currentTime + 0.03)];
        else { playing = false; playPos = pos; refreshTransport(); }
      }, 30);
    }
    function stopGrain() { if (grain) { killGraph(grain); grain = null; } }
    let lastGrainAt = 0;
    function grainAt(t) {
      if (!ac || ac.state !== "running" || !hasClips()) return;
      const now = performance.now();
      if (now - lastGrainAt < 90) return;
      lastGrainAt = now;
      stopGrain();
      grain = buildGraph(ac, masterGain, { from: t, to: t + 0.14, base: ac.currentTime + 0.005 });
    }
    /** Push parameter changes (volume, pan, mute, solo, gain, fades, EQ) into the running preview. */
    function applyLive() {
      if (!playing || !ac) { if (ac && masterGain) masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), ac.currentTime, 0.01); return; }
      const now = ac.currentTime;
      masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), now, 0.01);
      const anySolo = S.tracks.some((t) => t.solo);
      for (const it of iters) {
        const pos = it.from + Math.max(0, now - it.base);
        for (const t of S.tracks) {
          const tn = it.g.trackNodes.get(t.id);
          if (!tn) { restartSoon(); return; }
          tn.gain.gain.setTargetAtTime(trackLevel(t, anySolo), now, 0.012);
          const [pl, pr] = panGains(t.pan);
          tn.gL.gain.setTargetAtTime(pl, now, 0.012); tn.gR.gain.setTargetAtTime(pr, now, 0.012);
          for (const c of t.clips) {
            const n = it.g.clipNodes.get(c.id);
            const active = clipEnd(c) > pos && c.start < it.to;
            if (!n) { if (active) { restartSoon(); return; } continue; }
            const wantEq = c.eq.low || c.eq.mid || c.eq.high;
            if (wantEq && !n.eq.length) { restartSoon(); return; }
            if (n.eq.length) { n.eq[0].gain.setTargetAtTime(c.eq.low, now, 0.012); n.eq[1].gain.setTargetAtTime(c.eq.mid, now, 0.012); n.eq[2].gain.setTargetAtTime(c.eq.high, now, 0.012); }
            scheduleGain(n.gn.gain, c, Math.max(pos, it.from), now + 0.004);
          }
        }
      }
    }

    /* ---------------------------------------------------------- view geometry and drawing */
    const phoneMQ = window.matchMedia("(max-width: 760px)");
    const coarseMQ = window.matchMedia("(pointer: coarse)");
    const geom = () => (phoneMQ.matches ? { head: 116, ruler: 32, track: 100 } : { head: 184, ruler: 30, track: 104 });
    /** Fade handles sit on the label strip with a mouse; with a finger they move to the lower edge (so they never cover the
     *  clip name) and disappear on clips too narrow to hold two 44 px targets. */
    const fadeHandleY = (coarse) => (coarse ? geom().track - 4 - 18 : 4 + 17);
    const fadeHandlesFit = (w, coarse) => (coarse ? w >= 110 : w >= 24);
    let laneW = 600;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    const xOf = (t) => (t - view.t0) * view.pps;
    const tOf = (x) => view.t0 + x / view.pps;
    const viewDur = () => laneW / view.pps;
    const MIN_PPS = 1.5, MAX_PPS = 6000;

    const COL = { track: [] };
    const TOKENS = ["--bg-surface", "--bg-sunken", "--bg-elevated", "--bg-canvas", "--border-subtle", "--border-strong", "--text-primary", "--text-secondary", "--text-tertiary", "--accent-primary", "--accent-text", "--danger", "--success", "--warning", "--selection"];
    function readColors() {
      const cs = getComputedStyle(root);
      for (const k of TOKENS) COL[k] = cs.getPropertyValue(k).trim() || "#888";
      COL.track = TRACK_COLORS.map((k) => cs.getPropertyValue(k).trim() || COL["--accent-primary"]);
    }

    let dirty = true;
    let rafId = 0;
    let zoomAnim = null;
    function markDirty() { dirty = true; kick(); }
    function kick() { if (!rafId && alive) rafId = requestAnimationFrame(frame); }

    const NICE_STEPS = [[0.001, 5], [0.002, 4], [0.005, 5], [0.01, 5], [0.02, 4], [0.05, 5], [0.1, 5], [0.2, 4], [0.5, 5], [1, 5], [2, 4], [5, 5], [10, 5], [15, 3], [30, 6], [60, 6], [120, 4], [300, 5], [600, 5], [1800, 6], [3600, 6]];
    function tickStep() {
      for (const [s, m] of NICE_STEPS) if (s * view.pps >= 84) return { step: s, minor: m };
      return { step: 3600, minor: 6 };
    }

    function drawRuler() {
      const { ruler } = geom();
      const g = rulerCtx;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = COL["--bg-surface"];
      g.fillRect(0, 0, laneW, ruler);
      const { step, minor } = tickStep();
      const t0 = view.t0, t1 = view.t0 + viewDur();
      const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
      g.font = "11px " + getComputedStyle(root).getPropertyValue("--font-mono");
      g.textBaseline = "middle";
      const sub = step / minor;
      g.strokeStyle = COL["--border-strong"];
      g.lineWidth = 1;
      g.beginPath();
      for (let k = Math.floor(t0 / sub); k * sub <= t1 + sub; k++) {
        const t = k * sub;
        const x = Math.round(xOf(t)) + 0.5;
        const major = k % minor === 0;
        g.moveTo(x, ruler - (major ? 12 : 5));
        g.lineTo(x, ruler);
      }
      g.stroke();
      g.fillStyle = COL["--text-tertiary"];
      for (let k = Math.floor(t0 / step); k * step <= t1 + step; k++) {
        const t = k * step;
        const x = xOf(t);
        if (x < -60 || x > laneW + 4) continue;
        g.fillText(fmtTime(t, dec), Math.round(x) + 4, 10);
      }
      // loop / selection band
      if (rangeOk()) {
        const a = xOf(sel.range.a), b = xOf(sel.range.b);
        g.globalAlpha = view.loop ? 0.55 : 0.32;
        g.fillStyle = COL["--accent-primary"];
        g.fillRect(a, ruler - 7, Math.max(2, b - a), 7);
        g.globalAlpha = 1;
      }
      // markers
      for (const m of S.markers) {
        const x = xOf(m.t);
        if (x < -80 || x > laneW + 8) continue;
        const on = sel.marker === m.id;
        g.fillStyle = on ? COL["--accent-primary"] : COL["--warning"];
        g.beginPath();
        g.moveTo(x, 0); g.lineTo(x + 9, 0); g.lineTo(x + 9, 6); g.lineTo(x, 12); g.closePath();
        g.fill();
        g.fillRect(x - 0.5, 0, 1.5, ruler);
        if (m.label) {
          const tw = Math.min(g.measureText(m.label).width, 120), lx = x + 12;
          g.fillStyle = COL["--bg-surface"];
          g.fillRect(lx - 3, 1, tw + 8, ruler - 14);
          g.fillStyle = on ? COL["--accent-text"] : COL["--text-primary"];
          g.fillText(m.label, lx + 1, 7, 120);
        }
      }
      g.fillStyle = COL["--border-subtle"];
      g.fillRect(0, ruler - 1, laneW, 1);
    }

    const tmpPk = [0, 0];
    function drawClip(g, c, ti, H, selected, dim) {
      const x0 = xOf(c.start), x1 = xOf(clipEnd(c));
      if (x1 < -2 || x0 > laneW + 2) return;
      const col = COL.track[S.tracks[ti].color % COL.track.length];
      const top = 4, bot = H - 4, lab = 17;
      const w = Math.max(1, x1 - x0);
      g.save();
      g.beginPath();
      g.roundRect(x0, top, w, bot - top, 5);
      g.clip();
      g.globalAlpha = selected ? 0.34 : 0.2;
      g.fillStyle = col;
      g.fillRect(x0, top, w, bot - top);
      g.globalAlpha = dim ? 0.35 : 1;
      // waveform
      const pk = peaksOf.get(c.src);
      const midY = (top + lab + bot) / 2, hh = (bot - top - lab) / 2 - 2;
      if (pk) {
        const amp = dbToLin(c.gainDb) * (c.norm || 1);
        const dur = clipDur(c);
        const fi = Math.min(c.fadeIn, dur), fo = Math.min(c.fadeOut, dur - fi);
        const step = 1 / dpr;
        const pxA = Math.max(0, Math.floor(x0)), pxB = Math.min(laneW, Math.ceil(x1));
        g.fillStyle = col;
        const sEnd = c.srcIn + c.srcDur, sp = c.speed;
        for (let px = pxA; px < pxB; px += step) {
          const tl0 = Math.max(0, (px - x0) / view.pps), tl1 = Math.min(dur, tl0 + step / view.pps);
          if (tl1 <= tl0) continue;
          let s0, s1;
          if (!c.reverse) { s0 = c.srcIn + tl0 * sp; s1 = c.srcIn + tl1 * sp; }
          else { s0 = sEnd - tl1 * sp; s1 = sEnd - tl0 * sp; }
          peakRange(pk, s0 * SR, Math.max(s0 * SR + 1, s1 * SR), tmpPk);
          const tm = (tl0 + tl1) / 2;
          const e = fi > 0 && tm < fi ? tm / fi : fo > 0 && tm > dur - fo ? (dur - tm) / fo : 1;
          const k = amp * e;
          const mx = clamp(tmpPk[1] * k, -1, 1), mn = clamp(tmpPk[0] * k, -1, 1);
          const y0 = midY - mx * hh, hgt = Math.max(1 / dpr + 0.4, (mx - mn) * hh);
          g.fillRect(px, y0, step + 0.3, hgt);
        }
      }
      g.globalAlpha = 1;
      // centre line
      g.fillStyle = col; g.globalAlpha = 0.25;
      g.fillRect(x0, midY, w, 1);
      g.globalAlpha = 1;
      // fades
      const dur = clipDur(c);
      if (c.fadeIn > 0) {
        const fx = x0 + c.fadeIn * view.pps;
        g.fillStyle = COL["--bg-surface"]; g.globalAlpha = 0.55;
        g.beginPath(); g.moveTo(x0, top + lab); g.lineTo(fx, top + lab); g.lineTo(x0, bot); g.closePath(); g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = COL["--text-primary"]; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(x0, bot); g.lineTo(fx, top + lab); g.stroke();
      }
      if (c.fadeOut > 0) {
        const fx = x1 - c.fadeOut * view.pps;
        g.fillStyle = COL["--bg-surface"]; g.globalAlpha = 0.55;
        g.beginPath(); g.moveTo(x1, top + lab); g.lineTo(fx, top + lab); g.lineTo(x1, bot); g.closePath(); g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = COL["--text-primary"]; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(fx, top + lab); g.lineTo(x1, bot); g.stroke();
      }
      // label strip
      g.fillStyle = col; g.globalAlpha = selected ? 0.9 : 0.55;
      g.fillRect(x0, top, w, lab);
      g.globalAlpha = 1;
      g.fillStyle = COL["--bg-canvas"];
      g.font = "600 11px " + getComputedStyle(root).getPropertyValue("--font-sans");
      g.textBaseline = "middle";
      const tags = [c.reverse ? "rev" : "", c.speed !== 1 ? `${+c.speed.toFixed(2)}×${c.keepPitch === false ? " tape" : ""}` : "", c.gate && c.gate.on ? "gate" : "", c.norm ? "norm" : "", c.gainDb ? `${c.gainDb > 0 ? "+" : ""}${c.gainDb.toFixed(1)} dB` : ""].filter(Boolean).join(" · ");
      if (w > 28) g.fillText(tags ? `${c.name}  ·  ${tags}` : c.name, Math.max(x0, 0) + 6, top + lab / 2 + 0.5);
      g.restore();
      // border + handles
      g.strokeStyle = selected ? COL["--accent-primary"] : col;
      g.globalAlpha = selected ? 1 : 0.6;
      g.lineWidth = selected ? 2 : 1;
      g.beginPath(); g.roundRect(x0 + 0.5, top + 0.5, w - 1, bot - top - 1, 5); g.stroke();
      g.globalAlpha = 1;
      if ((selected || c.fadeIn > 0 || c.fadeOut > 0) && fadeHandlesFit(w, coarseMQ.matches)) {
        const co = coarseMQ.matches;
        const hy = fadeHandleY(co);
        const r = co ? 8 : 4.5;
        g.fillStyle = COL["--text-primary"];
        g.strokeStyle = COL["--bg-canvas"]; g.lineWidth = 1.5;
        for (const hx of [x0 + c.fadeIn * view.pps, x1 - c.fadeOut * view.pps]) {
          if (hx < -r || hx > laneW + r) continue;
          if (co) { g.save(); g.globalAlpha = 0.5; g.strokeStyle = COL["--text-primary"]; g.beginPath(); g.moveTo(hx, top + lab); g.lineTo(hx, hy); g.stroke(); g.restore(); }
          g.beginPath(); g.arc(hx, hy, r, 0, 6.2832); g.fill(); g.stroke();
        }
      }
      if (selected) {
        g.fillStyle = COL["--accent-primary"];
        const bw = coarseMQ.matches ? 6 : 4;
        g.fillRect(x0 - 0.5, top + 4, bw, bot - top - 8);
        g.fillRect(x1 - bw + 0.5, top + 4, bw, bot - top - 8);
      }
    }

    function drawLane(row, ti) {
      const t = S.tracks[ti];
      const H = geom().track;
      const g = row.g;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = ti % 2 ? COL["--bg-canvas"] : COL["--bg-sunken"];
      g.fillRect(0, 0, laneW, H);
      // grid
      const { step } = tickStep();
      g.fillStyle = COL["--border-subtle"]; g.globalAlpha = 0.5;
      for (let k = Math.floor(view.t0 / step); k * step <= view.t0 + viewDur() + step; k++) g.fillRect(Math.round(xOf(k * step)), 0, 1, H);
      g.globalAlpha = 1;
      const anySolo = S.tracks.some((x) => x.solo);
      const dim = anySolo ? !t.solo : t.mute;
      for (const c of t.clips) drawClip(g, c, ti, H, sel.clips.has(c.id), dim);
      if (rangeOk() && (sel.rangeAll || !sel.track || sel.track === t.id)) {
        const a = xOf(sel.range.a), b = xOf(sel.range.b);
        g.fillStyle = COL["--accent-primary"]; g.globalAlpha = 0.16;
        g.fillRect(a, 0, b - a, H);
        g.globalAlpha = 0.9;
        g.fillRect(a - 0.5, 0, 1.5, H); g.fillRect(b - 0.5, 0, 1.5, H);
        g.globalAlpha = 1;
      }
      for (const m of S.markers) {
        const x = xOf(m.t);
        if (x < -2 || x > laneW + 2) continue;
        g.fillStyle = COL["--warning"]; g.globalAlpha = 0.45;
        g.fillRect(Math.round(x), 0, 1, H);
        g.globalAlpha = 1;
      }
      g.fillStyle = COL["--border-subtle"];
      g.fillRect(0, H - 1, laneW, 1);
      if (snapGuide != null) {
        const x = Math.round(xOf(snapGuide)) + 0.5;
        g.strokeStyle = COL["--accent-primary"]; g.lineWidth = 1; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.setLineDash([]);
      }
    }
    let snapGuide = null;

    function drawAll() {
      readColorsIfNeeded();
      drawRuler();
      const { track } = geom();
      const top = lanesEl.scrollTop, bot = top + lanesEl.clientHeight;
      rows.forEach((row, i) => {
        const y0 = i * track;
        if (y0 + track < top - 2 || y0 > bot + 2) return;
        drawLane(row, i);
      });
      updateHbar();
    }
    let colorsAt = 0;
    let themeKey = "";
    function readColorsIfNeeded() {
      const key = document.documentElement.getAttribute("data-theme") || (window.matchMedia("(prefers-color-scheme: light)").matches ? "l" : "d");
      if (key !== themeKey || !COL["--bg-surface"]) { themeKey = key; readColors(); }
    }

    function ensureVisible(t) {
      const vd = viewDur();
      if (t < view.t0 || t > view.t0 + vd * 0.96) view.t0 = Math.max(0, t - vd * 0.12);
    }
    function setView(t0, pps) {
      view.pps = clamp(pps, MIN_PPS, MAX_PPS);
      view.t0 = Math.max(0, t0);
      markDirty();
    }
    function zoomAt(px, factor) {
      const tA = tOf(px);
      const pps = clamp(view.pps * factor, MIN_PPS, MAX_PPS);
      setView(tA - px / pps, pps);
    }
    function animateZoom(targetPps, anchorPx, anchorT) {
      const start = performance.now(), p0 = view.pps;
      const tA = anchorT != null ? anchorT : tOf(anchorPx);
      const target = clamp(targetPps, MIN_PPS, MAX_PPS);
      const ms = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180;
      zoomAnim = { start, p0, target, tA, anchorPx, ms };
      kick();
    }
    function zoomStep(dir) { animateZoom(view.pps * (dir > 0 ? 1.6 : 1 / 1.6), laneW / 2); }
    function fitView() {
      const d = projectDur();
      if (d <= 0) { animateZoom(80, 20, 0); return; }
      animateZoom((laneW - 40) / (d * 1.04), 20, 0);
    }

    /* ---------------------------------------------------------- frame loop */
    let meterL = 0, meterR = 0, meterHold = 0, lastTimeText = "";
    const fData = new Float32Array(1024);
    function levelOf(an) { an.getFloatTimeDomainData(fData); let p = 0; for (let i = 0; i < fData.length; i++) { const a = Math.abs(fData[i]); if (a > p) p = a; } return p; }
    function frame() {
      rafId = 0;
      if (!alive) return;
      let again = false;
      if (zoomAnim) {
        const a = zoomAnim;
        const k = a.ms ? clamp((performance.now() - a.start) / a.ms, 0, 1) : 1;
        const e = 1 - Math.pow(1 - k, 3);
        const pps = a.p0 * Math.pow(a.target / a.p0, e);
        view.pps = pps;
        view.t0 = Math.max(0, a.tA - a.anchorPx / pps);
        dirty = true;
        if (k >= 1) zoomAnim = null; else again = true;
      }
      if (playing && shuttle) {
        playPos = getPos();
        if (view.follow && !drag) {
          const x = xOf(playPos);
          if (x > laneW * 0.94 || x < 0) { view.t0 = Math.max(0, playPos - viewDur() * (shuttle.rate < 0 ? 0.9 : 0.08)); dirty = true; }
        }
        again = true;
      } else if (playing) {
        const now = ac.currentTime;
        if (iters.length > 1 && now >= iters[1].base) { killGraph(iters[0].g); iters.shift(); }
        const it = iters[0];
        if (playMode.kind === "loop" || (view.loop && playMode.kind === "sel")) {
          if (iters.length === 1 && it.end - now < 0.35) iters.push(mkIter(playMode.a, playMode.b, it.end));
        } else if (now >= it.end + 0.02) {
          stopNodes(); playing = false;
          playPos = playMode.kind === "sel" ? playMode.a : it.to;
          refreshTransport();
        }
        if (playing) {
          playPos = getPos();
          if (view.follow && !drag) {
            const x = xOf(playPos);
            if (x > laneW * 0.94 || x < 0) { view.t0 = Math.max(0, playPos - viewDur() * 0.08); dirty = true; }
          }
        }
        again = true;
      }
      if (dirty) { dirty = false; drawAll(); }
      // playhead + clock
      const px = xOf(playPos);
      if (px < -2 || px > laneW + 2) playheadEl.style.display = "none";
      else { playheadEl.style.display = ""; playheadEl.style.transform = `translateX(${px.toFixed(2)}px)`; }
      const tt = fmtTime(playPos, 2);
      if (tt !== lastTimeText) { lastTimeText = tt; clockEl.textContent = tt; }
      // meter
      if (anaL && (playing || meterL > 0.002 || meterR > 0.002)) {
        const l = playing ? levelOf(anaL) : 0, r = playing ? levelOf(anaR) : 0;
        meterL = Math.max(l, meterL * 0.9); meterR = Math.max(r, meterR * 0.9);
        meterHold = Math.max(l, r) >= 0.999 ? performance.now() + 1500 : meterHold;
        drawMeter();
        again = again || meterL > 0.002 || meterR > 0.002;
      }
      if (again) kick();
    }
    function drawMeter() {
      const g = meterCtx, W = meterCv.width / dpr, H = meterCv.height / dpr;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const bar = (lvl, y, h) => {
        g.fillStyle = COL["--bg-sunken"]; g.fillRect(0, y, W, h);
        const db = linToDb(lvl);
        const frac = clamp((db + 60) / 60, 0, 1);
        g.fillStyle = db > -1 ? COL["--danger"] : db > -9 ? COL["--warning"] : COL["--success"];
        g.fillRect(0, y, W * frac, h);
      };
      bar(meterL, 0, H / 2 - 1); bar(meterR, H / 2 + 1, H / 2 - 1);
      if (performance.now() < meterHold) { g.fillStyle = COL["--danger"]; g.fillRect(W - 3, 0, 3, H); }
    }

    /* ---------------------------------------------------------- DOM skeleton */
    let drag = null;
    const root = el("div", { class: "ed-audio", tabindex: "-1", role: "application", "aria-label": "Audio editor" });
    const live = el("div", { class: "ed-audio-sr", role: "status", "aria-live": "polite" });
    const announce = (t) => { live.textContent = ""; setTimeout(() => { live.textContent = t; }, 20); };
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
    const btns = {};
    function btn(id, { ic, text, label, key, cls, onClick, toggle }) {
      const b = el("button", { type: "button", class: `ed-audio-btn ${cls || ""}`, "aria-label": label, title: key ? `${label} (${key})` : label, "data-id": id, onClick });
      if (ic) b.append(icon(ic));
      if (text) b.append(el("span", { text }));
      if (toggle) b.setAttribute("aria-pressed", "false");
      btns[id] = b;
      return b;
    }
    const sep = () => el("span", { class: "ed-audio-sep", "aria-hidden": "true" });

    // top bar
    const nameInput = el("input", { class: "ed-audio-name", type: "text", value: S.name, "aria-label": "Project name", maxlength: "80", spellcheck: "false" });
    const metaEl = el("span", { class: "ed-audio-meta" });
    const fileInput = el("input", { type: "file", class: "ed-audio-file", multiple: true, hidden: true, "aria-label": "Choose audio or video files", accept: "audio/*,video/*,.m4a,.aac,.opus,.flac,.ogg,.oga,.wav,.mp3,.mp4,.mov,.mkv,.webm" });
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · zoom, snap · add new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const back = ctx.close || ctx.back;
    const fr = FR.create({
      editor: "audio", root, ctx, title: "Audio editor", name: nameInput, meta: metaEl,
      back: { run: () => (back ? back() : history.back()), cls: "ed-audio-back", attrs: { "data-id": "back" } },
      undo: { run: () => undo(), attrs: { "data-id": "undo" } }, redo: { run: () => redo(), attrs: { "data-id": "redo" } },
      extra: [
        btn("zout", { ic: "zoomOut", label: "Zoom out", key: "-", cls: "ed-audio-hide-s", onClick: () => zoomStep(-1) }),
        btn("zin", { ic: "zoomIn", label: "Zoom in", key: "+", cls: "ed-audio-hide-s", onClick: () => zoomStep(1) }),
        btn("fit", { ic: "fit", label: "Fit project in view", key: "F", cls: "ed-audio-hide-s", onClick: fitView }),
        btn("snap", { ic: "snap", label: "Snap to edges, markers and playhead", key: "N", toggle: true, cls: "ed-audio-hide-s", onClick: () => { view.snap = !view.snap; refreshTransport(); } }),
      ],
      open: { run: () => fileInput.click(), text: "Add", label: "Add audio or video files", attrs: { "data-id": "add" } },
      newDoc: { run: () => newProject(true), label: "New project", title: "New project (clears this session)", attrs: { "data-id": "new" } },
      help: { run: () => openDlg(shortcutsDlg), attrs: { "data-id": "help" } },
      exportBtn: { run: () => openExport(), label: "Export audio", attrs: { "data-id": "export" } },
      save: () => { if (persistTimer) clearTimeout(persistTimer); return Promise.resolve(persistNow()).then((r) => r !== false); },
    });
    Object.assign(btns, { back: fr.back, undo: fr.undo, redo: fr.redo, add: fr.open, new: fr.newDoc, help: fr.help, export: fr.exportBtn });
    const topbar = fr.header;

    // tool strip
    const tools = el("nav", { class: "ed-audio-tools", "aria-label": "Tools" },
      btn("insp", { ic: "sliders", label: "Inspector", cls: "ed-audio-only-s", onClick: () => toggleSheet() }),
      btn("t-move", { ic: "move", label: "Select and move clips", key: "V", toggle: true, onClick: () => setTool("move") }),
      btn("t-range", { ic: "range", label: "Select a time range", key: "R", toggle: true, onClick: () => setTool("range") }),
      sep(),
      btn("split", { ic: "split", label: "Split at the playhead", key: "S", onClick: opSplit }),
      btn("delete", { ic: "trash", label: "Delete selection", key: "⌫", onClick: opDelete }),
      btn("dup", { ic: "dup", label: "Duplicate clip", key: `${MOD}D`, onClick: opDuplicate }),
      sep(),
      btn("cut", { ic: "cut", label: "Cut", key: `${MOD}X`, onClick: opCut }),
      btn("copy", { ic: "copy", label: "Copy", key: `${MOD}C`, onClick: opCopy }),
      btn("paste", { ic: "paste", label: "Paste at the playhead", key: `${MOD}V`, onClick: opPaste }),
      sep(),
      btn("silence", { ic: "silence", label: "Insert silence", onClick: openSilence }),
      btn("trimsel", { ic: "trim", label: "Trim project to the selection", onClick: opTrimToSelection }),
      btn("marker", { ic: "marker", label: "Add marker at the playhead", key: "M", onClick: opMarker }),
      sep(),
      btn("addtrack", { ic: "plus", label: "Add an empty track", onClick: () => { edit("Add track", () => { const t = addTrack(); sel.track = t.id; }); } }));

    // timeline
    const cornerEl = el("div", { class: "ed-audio-corner" },
      el("span", { class: "ed-audio-cap", text: "Tracks" }),
      btn("addtrack2", { ic: "plus", label: "Add an empty track", cls: "ed-audio-btn--sm", onClick: () => { edit("Add track", () => { const t = addTrack(); sel.track = t.id; }); } }));
    const rulerCv = el("canvas", { class: "ed-audio-ruler", "aria-label": "Time ruler. Click to move the playhead." });
    const rulerCtx = rulerCv.getContext("2d");
    const rulerWrap = el("div", { class: "ed-audio-rulerwrap" }, rulerCv);
    const lanesEl = el("div", { class: "ed-audio-lanes" });
    const hthumb = el("div", { class: "ed-audio-hthumb", role: "scrollbar", "aria-orientation": "horizontal", "aria-label": "Timeline position", tabindex: "-1" });
    const hbarEl = el("div", { class: "ed-audio-hbar" }, hthumb);
    const playheadEl = el("div", { class: "ed-audio-playhead" }, el("i"));
    const playClip = el("div", { class: "ed-audio-plclip" }, playheadEl);
    const emptyEl = el("div", { class: "ed-audio-empty" });
    const tlEl = el("div", { class: "ed-audio-tl" },
      el("div", { class: "ed-audio-tlhead" }, cornerEl, rulerWrap),
      lanesEl,
      el("div", { class: "ed-audio-hrow-bar" }, el("div", { class: "ed-audio-hpad" }), hbarEl),
      playClip, emptyEl);

    // inspector
    const inspEl = el("aside", { class: "ed-audio-insp", "aria-label": "Inspector" });
    const sheetBack = el("div", { class: "ed-audio-sheetback", onClick: () => toggleSheet(false) });

    // transport
    const clockEl = el("output", { class: "ed-audio-clock", "aria-label": "Playhead position", text: "0:00.00" });
    const selReadout = el("span", { class: "ed-audio-selro" });
    const prepEl = el("span", { class: "ed-audio-prep", role: "status", hidden: true }, el("span", { class: "ed-audio-spin", "aria-hidden": "true" }), " Preparing…");
    const meterCv = el("canvas", { class: "ed-audio-meter", width: 120, height: 14, "aria-label": "Output level" });
    const meterCtx = meterCv.getContext("2d");
    const masterRange = el("input", { type: "range", min: "-40", max: "12", step: "0.5", value: "0", class: "ed-audio-range", "aria-label": "Master volume", title: TOUCH ? "Master volume (double-tap the speaker to reset)" : "Master volume (double-click to reset)" });
    const masterOut = el("output", { class: "ed-audio-masterdb", text: "0 dB" });
    const transport = el("footer", { class: "ed-audio-transport" },
      el("div", { class: "ed-audio-tp__c" },
        btn("tostart", { ic: "start", label: "Go to start", key: "Home", onClick: () => { seek(0); ensureVisible(0); } }),
        btn("play", { ic: "play", label: "Play", key: "Space", cls: "ed-audio-play", onClick: togglePlay }),
        btn("stop", { ic: "stop", label: "Stop and return to where playing began", onClick: stop }),
        btn("toend", { ic: "end", label: "Go to end", key: "End", onClick: () => { seek(projectDur()); ensureVisible(projectDur()); } }),
        btn("loop", { ic: "loop", label: "Loop the selection (or the whole project)", key: "⇧L", toggle: true, onClick: toggleLoop }),
        btn("playsel", { text: "Play selection", label: "Play the selected range once", key: "⇧Space", cls: "ed-audio-btn--text ed-audio-hide-s", onClick: () => play("selection") })),
      el("div", { class: "ed-audio-tp__t" }, clockEl, selReadout, prepEl),
      el("div", { class: "ed-audio-tp__r" },
        el("label", { class: "ed-audio-vol" }, icon("volume"), masterRange, masterOut),
        meterCv));
    const liveWrap = root;
    const dlgHost = el("div", { class: "ed-audio-dlgs" });
    // The tool strip never scrolls: what does not fit (a phone's bottom bar, a short window) waits in its More menu.
    const toolsFit = FR.fit(tools, { label: "More tools", cls: "ed-audio-btn" });
    ctx.onCleanup?.(() => toolsFit.destroy());
    root.append(topbar,
      el("div", { class: "ed-audio-body" }, tools, tlEl, inspEl),
      transport, sheetBack, fileInput, live, dlgHost);
    mount.append(root);

    /* ---------------------------------------------------------- rows (track headers + lanes) */
    const rows = [];
    function makeRow(t) {
      const cv = el("canvas", { class: "ed-audio-lanecv", "aria-label": `Waveforms of ${t.name}` });
      const nameB = el("button", { type: "button", class: "ed-audio-tname", title: TOUCH ? "Select track. Double-tap to rename." : "Select track. Double-click to rename.", onClick: () => selectTrack(t.id) });
      onDouble(nameB, () => renameTrack(t.id));
      const mB = el("button", { type: "button", class: "ed-audio-ms", "aria-label": `Mute ${t.name}`, "aria-pressed": "false", title: "Mute", text: "M", onClick: () => edit("Mute", () => { const tt = trackById(t.id); tt.mute = !tt.mute; }, { kind: "params" }) });
      const sB = el("button", { type: "button", class: "ed-audio-ms ed-audio-ms--solo", "aria-label": `Solo ${t.name}`, "aria-pressed": "false", title: "Solo", text: "S", onClick: () => edit("Solo", () => { const tt = trackById(t.id); tt.solo = !tt.solo; }, { kind: "params" }) });
      const vol = el("input", { type: "range", min: "-40", max: "12", step: "0.5", value: "0", class: "ed-audio-range ed-audio-range--sm", "aria-label": `Volume of ${t.name}`, title: TOUCH ? "Track volume (double-tap the speaker to reset)" : "Track volume (double-click to reset)" });
      const pan = el("input", { type: "range", min: "-1", max: "1", step: "0.05", value: "0", class: "ed-audio-range ed-audio-range--sm ed-audio-range--pan", "aria-label": `Pan of ${t.name}`, title: TOUCH ? "Pan (double-tap L/R to center)" : "Pan (double-click to center)" });
      vol.addEventListener("input", () => edit("Track volume", () => { trackById(t.id).vol = Number(vol.value); }, { key: `vol:${t.id}`, kind: "params" }));
      pan.addEventListener("input", () => edit("Track pan", () => { trackById(t.id).pan = Number(pan.value); }, { key: `pan:${t.id}`, kind: "params" }));
      const resetVol = () => { vol.value = "0"; vol.dispatchEvent(new Event("input")); };
      const resetPan = () => { pan.value = "0"; pan.dispatchEvent(new Event("input")); };
      vol.addEventListener("dblclick", resetVol);
      pan.addEventListener("dblclick", resetPan);
      const dot = el("i", { class: "ed-audio-dot" });
      const head = el("div", { class: "ed-audio-head" },
        el("div", { class: "ed-audio-head__top" }, dot, nameB, mB, sB),
        el("div", { class: "ed-audio-head__ctl" }, el("span", { class: "ed-audio-ctl-ic", title: "Volume" }, icon("volume")), vol),
        el("div", { class: "ed-audio-head__ctl ed-audio-head__pan" }, el("span", { class: "ed-audio-ctl-ic", text: "L/R", title: "Pan" }), pan));
      for (const [icn, fn] of [[head.querySelector(".ed-audio-head__ctl .ed-audio-ctl-ic"), resetVol], [head.querySelector(".ed-audio-head__pan .ed-audio-ctl-ic"), resetPan]]) if (icn) onDouble(icn, fn);
      const lane = el("div", { class: "ed-audio-lane" }, cv);
      const rowEl = el("div", { class: "ed-audio-row", "data-track": t.id }, head, lane);
      const r = { id: t.id, el: rowEl, cv, g: cv.getContext("2d"), nameB, mB, sB, vol, pan, dot, lane };
      cv.addEventListener("pointerdown", (e) => laneDown(e, rows.indexOf(r)));
      cv.addEventListener("pointermove", (e) => laneMove(e, rows.indexOf(r)));
      cv.addEventListener("pointerup", (e) => laneUp(e));
      cv.addEventListener("pointercancel", (e) => laneUp(e, true));
      cv.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (performance.now() - menuAt < 900 || pinch) return; // the long-press timer already opened it
        const rect = cv.getBoundingClientRect();
        openContextMenu(e.clientX, e.clientY, rows.indexOf(r), tOf(e.clientX - rect.left));
      });
      lane.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); lane.classList.add("is-over"); } });
      lane.addEventListener("dragleave", () => lane.classList.remove("is-over"));
      lane.addEventListener("drop", (e) => {
        lane.classList.remove("is-over");
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        const x = e.clientX - cv.getBoundingClientRect().left;
        importFiles(Array.from(e.dataTransfer.files), { trackId: r.id, at: Math.max(0, tOf(x)) });
      });
      head.addEventListener("pointerdown", (e) => { if (e.target === head) selectTrack(t.id); });
      sizeCanvas(cv, geom().track);
      return r;
    }
    function sizeCanvas(cv, h) {
      cv.width = Math.max(1, Math.round(laneW * dpr)); cv.height = Math.round(h * dpr);
      cv.style.height = `${h}px`;
    }
    /** Make the row list match the project's tracks, and refresh header values. */
    function syncRows() {
      const want = S.tracks;
      for (let i = rows.length - 1; i >= 0; i--) if (!want.some((t) => t.id === rows[i].id)) { rows[i].el.remove(); rows.splice(i, 1); }
      want.forEach((t, i) => {
        let r = rows.find((x) => x.id === t.id);
        if (!r) { r = makeRow(t); rows.push(r); }
        const idx = rows.indexOf(r);
        if (idx !== i) { rows.splice(idx, 1); rows.splice(i, 0, r); }
        if (lanesEl.children[i] !== r.el) lanesEl.insertBefore(r.el, lanesEl.children[i] || null);
        r.nameB.textContent = t.name;
        r.nameB.setAttribute("aria-label", `Track ${t.name}`);
        r.el.classList.toggle("is-sel", sel.track === t.id);
        r.mB.setAttribute("aria-pressed", String(t.mute));
        r.sB.setAttribute("aria-pressed", String(t.solo));
        if (document.activeElement !== r.vol) r.vol.value = String(t.vol);
        if (document.activeElement !== r.pan) r.pan.value = String(t.pan);
        r.vol.title = `Track volume: ${t.vol > 0 ? "+" : ""}${t.vol} dB (double-click to reset)`;
        r.dot.style.background = `var(${TRACK_COLORS[t.color % TRACK_COLORS.length]})`;
      });
      lanesEl.classList.toggle("is-empty", rows.length === 0);
    }
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

    function selectTrack(id) {
      sel.track = id; sel.clips.clear(); sel.range = null; sel.marker = null;
      syncRows(); markDirty(); renderInspector(true);
    }
    function renameTrack(id) {
      const t = trackById(id);
      if (!t) return;
      askText("Rename track", "Track name", t.name).then((v) => { if (v != null && v.trim()) edit("Rename track", () => { t.name = v.trim().slice(0, 60); }, { kind: "params" }); });
    }

    /* ---------------------------------------------------------- selection helpers */
    function setTool(tool) { view.tool = tool; refreshTransport(); }
    function toggleLoop() { view.loop = !view.loop; refreshTransport(); markDirty(); if (playing) { const p = getPos(); stopNodes(); playing = false; playPos = p; play(); } }
    function togglePlay() { if (playing) pause(); else play(); }
    function clearSelection() { sel.clips.clear(); sel.range = null; sel.marker = null; renderInspector(true); markDirty(); }
    function selectClips(ids, additive) {
      if (!additive) sel.clips.clear();
      for (const id of ids) sel.clips.add(id);
      sel.range = null; sel.marker = null;
      const first = [...sel.clips][0];
      const f = first && findClip(first);
      if (f) sel.track = f.track.id;
      syncRows(); renderInspector(true); markDirty();
    }
    const selectedClips = () => [...sel.clips].map(findClip).filter(Boolean);

    /* ---------------------------------------------------------- snapping */
    function snapPoints(excludeIds) {
      const pts = [0, playPos];
      for (const m of S.markers) pts.push(m.t);
      if (rangeOk()) pts.push(sel.range.a, sel.range.b);
      for (const t of S.tracks) for (const c of t.clips) if (!excludeIds || !excludeIds.has(c.id)) pts.push(c.start, clipEnd(c));
      return pts;
    }
    /** Closest snap point to any of `ts`: returns the offset to add (0 when none is near). */
    function snapDelta(ts, excludeIds, off) {
      if (!view.snap || off) { snapGuide = null; return 0; }
      const thr = (coarseMQ.matches ? 14 : 9) / view.pps;
      let best = null, bestAbs = thr;
      const pts = snapPoints(excludeIds);
      for (const t of ts) for (const p of pts) { const d = p - t; if (Math.abs(d) < bestAbs) { bestAbs = Math.abs(d); best = { d, p }; } }
      snapGuide = best ? best.p : null;
      return best ? best.d : 0;
    }

    /* ---------------------------------------------------------- pointer interaction */
    const laneLeft = () => lanesEl.getBoundingClientRect().left + geom().head;
    function rowIndexAtY(clientY) {
      const r = lanesEl.getBoundingClientRect();
      return clamp(Math.floor((clientY - r.top + lanesEl.scrollTop) / geom().track), 0, Math.max(0, rows.length - 1));
    }
    function hitTest(ti, x, y, ptype) {
      const t = S.tracks[ti];
      if (!t) return null;
      const H = geom().track;
      const coarse = ptype === "touch" || ptype === "pen";
      const es = coarse ? 22 : 7, hr = coarse ? 22 : 9;
      for (let i = t.clips.length - 1; i >= 0; i--) {
        const c = t.clips[i];
        const x0 = xOf(c.start), x1 = xOf(clipEnd(c));
        if (x < x0 - 2 || x > x1 + 2 || y < 3 || y > H - 3) continue;
        const selected = sel.clips.has(c.id);
        const hy = fadeHandleY(coarse);
        if ((selected || c.fadeIn > 0 || c.fadeOut > 0) && fadeHandlesFit(x1 - x0, coarse)) {
          const hi = x0 + c.fadeIn * view.pps, ho = x1 - c.fadeOut * view.pps;
          if (Math.hypot(x - hi, y - hy) <= hr && (selected || c.fadeIn > 0)) return { clip: c, zone: "fadeIn" };
          if (Math.hypot(x - ho, y - hy) <= hr && (selected || c.fadeOut > 0)) return { clip: c, zone: "fadeOut" };
        }
        const e = Math.min(es, (x1 - x0) / 3);
        if (!coarse || selected) {
          if (x <= x0 + e) return { clip: c, zone: "left" };
          if (x >= x1 - e) return { clip: c, zone: "right" };
        }
        return { clip: c, zone: "body" };
      }
      return null;
    }
    function rangeEdgeAt(ti, x) {
      if (!rangeOk()) return null;
      const t = S.tracks[ti];
      if (!(sel.rangeAll || !sel.track || sel.track === t.id)) return null;
      const r = coarseMQ.matches ? 14 : 6;
      if (Math.abs(x - xOf(sel.range.a)) <= r) return "a";
      if (Math.abs(x - xOf(sel.range.b)) <= r) return "b";
      return null;
    }
    function laneMove(e, ti) {
      if (drag) return dragMove(e);
      if (e.pointerType === "touch") return;
      const cv = rows[ti].cv, rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      let cur = view.tool === "range" ? "text" : "default";
      if (rangeEdgeAt(ti, x)) cur = "ew-resize";
      else if (view.tool === "move") {
        const h = hitTest(ti, x, y, "mouse");
        if (h) cur = h.zone === "left" || h.zone === "right" ? "ew-resize" : h.zone === "body" ? "grab" : "pointer";
      }
      cv.style.cursor = cur;
    }
    const touches = new Map();
    let pinch = null;
    let longPress = 0;
    function cancelLongPress() { if (longPress) { clearTimeout(longPress); longPress = 0; } }

    /* ---- context menu: long-press with a finger, right-click with a mouse */
    let menuEl = null, menuAt = 0;
    function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
    function openContextMenu(clientX, clientY, ti, t) {
      closeMenu();
      const row = rows[ti];
      if (!row) return;
      const rect = row.cv.getBoundingClientRect();
      const hit = hitTest(ti, clientX - rect.left, clientY - rect.top, "touch");
      const items = [];
      const go = (fn) => () => { closeMenu(); fn(); };
      if (hit) {
        if (!sel.clips.has(hit.clip.id)) selectClips([hit.clip.id], false);
        items.push(["Split here", go(() => { seek(Math.max(0, t)); opSplit(); })],
          ["Duplicate", go(opDuplicate)], ["Copy", go(() => opCopy())], ["Cut", go(opCut)],
          [hit.clip.fadeIn > 0 || hit.clip.fadeOut > 0 ? "Remove fades" : "Fade in and out (0.5 s)", go(() => edit("Fades", () => { const c = hit.clip; const d = clipDur(c); if (c.fadeIn > 0 || c.fadeOut > 0) { c.fadeIn = 0; c.fadeOut = 0; } else { c.fadeIn = Math.min(0.5, d / 3); c.fadeOut = Math.min(0.5, d / 3); } }, { kind: "params" }))],
          ["Delete", go(opDelete)]);
      } else {
        selectTrack(S.tracks[ti].id);
        items.push(["Add marker here", go(() => { seek(Math.max(0, t)); opMarker(); })]);
        if (clipboard) items.unshift(["Paste here", go(() => { seek(Math.max(0, t)); opPaste(); })]);
        items.push(["Insert silence…", go(() => { seek(Math.max(0, t)); openSilence(); })]);
      }
      const m = el("div", { class: "ed-audio-menu", role: "menu", "aria-label": hit ? "Clip actions" : "Track actions" },
        items.map(([label, fn]) => el("button", { type: "button", role: "menuitem", class: "ed-audio-menu__i", text: label, onClick: fn })));
      root.append(m);
      const rr = root.getBoundingClientRect(), mw = m.offsetWidth || 180, mh = m.offsetHeight || items.length * 44;
      m.style.left = `${clamp(clientX - rr.left - mw / 2, 8, Math.max(8, rr.width - mw - 8))}px`;
      m.style.top = `${clamp(clientY - rr.top - mh - 12 < 8 ? clientY - rr.top + 12 : clientY - rr.top - mh - 12, 8, Math.max(8, rr.height - mh - 8))}px`;
      menuEl = m; menuAt = performance.now();
      const first = m.querySelector("button");
      if (first) first.focus({ preventScroll: true });
    }
    listen(window, "pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
    function laneDown(e, ti) {
      zoomAnim = null;
      if (pinch || ti < 0) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const cv = rows[ti].cv, rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top, t = tOf(x);
      const touch = e.pointerType === "touch";
      try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      root.focus({ preventScroll: true });
      const base = { pid: e.pointerId, ptype: e.pointerType, sx: e.clientX, sy: e.clientY, ti, moved: false, before: snap(), t0: view.t0, mod: e.shiftKey || e.metaKey || e.ctrlKey };
      closeMenu();
      cancelLongPress();
      if (touch) {
        const cx = e.clientX, cy = e.clientY;
        longPress = setTimeout(() => {
          longPress = 0;
          if (!drag || drag.pid !== e.pointerId || drag.moved || pinch) return;
          const d = drag; drag = null; snapGuide = null;
          if (d.before !== snap()) applySnapshot(d.before);
          try { navigator.vibrate && navigator.vibrate(12); } catch { /* no haptics */ }
          openContextMenu(cx, cy, ti, t);
        }, 480);
      }
      const edge = rangeEdgeAt(ti, x);
      if (edge) { drag = { ...base, type: "rangeEdge", which: edge }; return; }
      const hit = view.tool === "move" ? hitTest(ti, x, y, e.pointerType) : null;
      if (hit && hit.zone === "fadeIn" || hit && hit.zone === "fadeOut") { drag = { ...base, type: "fade", id: hit.clip.id, which: hit.zone }; return; }
      if (hit && (hit.zone === "left" || hit.zone === "right") && (!touch || sel.clips.has(hit.clip.id))) { drag = { ...base, type: "trim", id: hit.clip.id, which: hit.zone }; return; }
      if (hit) {
        const id = hit.clip.id;
        const wasSel = sel.clips.has(id);
        if (touch && !wasSel) { drag = { ...base, type: "tap", id, t, panOnly: true }; return; }
        if (!wasSel) selectClips([id], base.mod);
        else if (base.mod) { sel.clips.delete(id); selectClips([...sel.clips], false); drag = { ...base, type: "none" }; return; }
        const items = selectedClips().map(({ clip, track }) => ({ id: clip.id, ti0: S.tracks.indexOf(track), start0: clip.start, end0: clipEnd(clip) }));
        drag = { ...base, type: "move", id, t, items, wasSel, ti0: ti };
        cv.style.cursor = "grabbing";
        return;
      }
      if (touch && view.tool === "move") { drag = { ...base, type: "tap", id: null, t, panOnly: true }; return; }
      drag = { ...base, type: "range", anchor: t, shift: e.shiftKey };
    }
    function dragMove(e) {
      const d = drag;
      if (!d || e.pointerId !== d.pid || pinch) return;
      const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) < (d.ptype === "touch" ? 8 : 3)) return;
      d.moved = true;
      cancelLongPress();
      const t = tOf(e.clientX - laneLeft());
      d.lastEv = e;
      if (d.type === "tap") { drag = { ...d, type: "pan" }; return; }
      if (d.type === "pan") { view.t0 = Math.max(0, d.t0 - dx / view.pps); markDirty(); return; }
      autoScroll(e.clientX);
      if (d.type === "move") {
        let dt = t - d.t;
        const ids = new Set(d.items.map((i) => i.id));
        const minStart = Math.min(...d.items.map((i) => i.start0));
        dt = Math.max(dt, -minStart);
        const ts = [];
        for (const it of d.items) ts.push(it.start0 + dt, it.end0 + dt);
        const sd = snapDelta(ts, ids, e.altKey);
        dt = Math.max(dt + sd, -minStart);
        const tis = d.items.map((i) => i.ti0);
        const want = rowIndexAtY(e.clientY) - d.ti0;
        const dTr = clamp(want, -Math.min(...tis), rows.length - 1 - Math.max(...tis));
        for (const it of d.items) {
          const f = findClip(it.id);
          if (!f) continue;
          f.clip.start = it.start0 + dt;
          const dest = S.tracks[it.ti0 + dTr];
          if (dest && dest !== f.track) { f.track.clips.splice(f.track.clips.indexOf(f.clip), 1); dest.clips.push(f.clip); }
        }
        sel.track = S.tracks[d.ti0 + dTr] ? S.tracks[d.ti0 + dTr].id : sel.track;
        markDirty(); refreshInfo();
      } else if (d.type === "trim") {
        const f = findClip(d.id);
        if (!f) return;
        let tt = t;
        tt += snapDelta([tt], new Set([d.id]), e.altKey);
        if (d.which === "left") setClipRange(f.clip, Math.min(tt, clipEnd(f.clip) - MIN_CLIP), clipEnd(f.clip), "left");
        else setClipRange(f.clip, f.clip.start, Math.max(tt, f.clip.start + MIN_CLIP), "right");
        markDirty(); refreshInfo(); syncInspector();
      } else if (d.type === "fade") {
        const f = findClip(d.id);
        if (!f) return;
        const c = f.clip, dur = clipDur(c);
        if (d.which === "fadeIn") c.fadeIn = clamp(t - c.start, 0, dur - c.fadeOut);
        else c.fadeOut = clamp(clipEnd(c) - t, 0, dur - c.fadeIn);
        markDirty(); syncInspector();
        if (playing) applyLive();
      } else if (d.type === "range") {
        let a = d.anchor, b = t;
        b += snapDelta([b], null, e.altKey);
        if (!sel.range) { sel.clips.clear(); }
        sel.range = { a: Math.max(0, Math.min(a, b)), b: Math.max(0, Math.max(a, b)) };
        sel.track = S.tracks[d.ti] ? S.tracks[d.ti].id : null;
        sel.rangeAll = d.shift || e.shiftKey;
        sel.marker = null;
        markDirty(); refreshInfo();
      } else if (d.type === "rangeEdge") {
        let tt = Math.max(0, t);
        tt += snapDelta([tt], null, e.altKey);
        const r = sel.range;
        if (d.which === "a") r.a = Math.min(tt, r.b - 0.002); else r.b = Math.max(tt, r.a + 0.002);
        markDirty(); refreshInfo();
      }
    }
    let scrollRaf = 0;
    function autoScroll(clientX) {
      const r = lanesEl.getBoundingClientRect();
      const left = r.left + geom().head, right = r.right;
      const edge = 36;
      let v = 0;
      if (clientX > right - edge) v = (clientX - (right - edge)) / edge;
      else if (clientX < left + edge) v = -((left + edge) - clientX) / edge;
      drag && (drag.auto = v);
      if (v && !scrollRaf) {
        const step = () => {
          scrollRaf = 0;
          if (!drag || !drag.auto) return;
          view.t0 = Math.max(0, view.t0 + (drag.auto * 600) / view.pps / 60);
          if (drag.lastEv) dragMove(drag.lastEv); else markDirty();
        };
        scrollRaf = requestAnimationFrame(step);
      }
    }
    function laneUp(e, cancelled) {
      const d = drag;
      cancelLongPress();
      if (!d || e.pointerId !== d.pid) return;
      drag = null; snapGuide = null;
      const cv = e.target;
      if (cv && cv.style) cv.style.cursor = "";
      if (cancelled && !d.moved) { markDirty(); return; }
      const after = snap();
      const changedModel = after !== d.before;
      if (changedModel) {
        pushHistory(d.before);
        const kind = d.type === "fade" ? "params" : "structure";
        changed(kind);
        if (d.type === "move") announce("Moved clip");
      }
      if (!d.moved) {
        const t = tOf(e.clientX - laneLeft());
        if (d.type === "tap" || d.type === "move" || d.type === "range" || d.type === "none") {
          if (d.type === "tap") { if (d.id) selectClips([d.id], d.mod); else { clearSelection(); } }
          if (d.type === "move" && !d.mod && d.wasSel && sel.clips.size > 1) selectClips([d.id], false);
          if (d.type === "range") { sel.range = null; sel.clips.clear(); sel.marker = null; sel.track = S.tracks[d.ti] ? S.tracks[d.ti].id : null; sel.rangeAll = false; syncRows(); renderInspector(true); }
          seek(Math.max(0, t));
        }
      } else if (d.type === "range" && rangeOk()) { renderInspector(true); syncRows(); }
      else if (d.type === "rangeEdge") renderInspector(true);
      markDirty(); refreshInfo();
    }

    /* ruler: click to seek, drag to scrub, markers */
    rulerCv.addEventListener("pointerdown", (e) => {
      zoomAnim = null;
      if (pinch || (e.pointerType === "mouse" && e.button !== 0)) return;
      const rect = rulerCv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      try { rulerCv.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      root.focus({ preventScroll: true });
      const m = S.markers.find((mk) => { const mx = xOf(mk.t); return x >= mx - 3 && x <= mx + 14 && y < 16; });
      if (m) {
        sel.marker = m.id; sel.clips.clear(); sel.range = null;
        drag = { type: "marker", pid: e.pointerId, id: m.id, before: snap(), moved: false, sx: e.clientX, sy: e.clientY, ptype: e.pointerType };
        seek(m.t); renderInspector(true); markDirty();
        return;
      }
      drag = { type: "scrub", pid: e.pointerId, moved: false, sx: e.clientX, sy: e.clientY, ptype: e.pointerType };
      seek(Math.max(0, tOf(x)), { audition: true });
    });
    rulerCv.addEventListener("pointermove", (e) => {
      if (!drag || drag.pid !== e.pointerId || pinch) return;
      const x = e.clientX - rulerCv.getBoundingClientRect().left;
      if (drag.type === "scrub") { drag.moved = true; autoScroll(e.clientX); seek(Math.max(0, tOf(x)), { audition: true }); }
      else if (drag.type === "marker") {
        if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 3) return;
        drag.moved = true;
        const mk = S.markers.find((q) => q.id === drag.id);
        if (mk) { mk.t = Math.max(0, tOf(x) + snapDelta([tOf(x)], null, e.altKey)); markDirty(); }
      }
    });
    const rulerUp = (e) => {
      if (!drag || drag.pid !== e.pointerId || (drag.type !== "scrub" && drag.type !== "marker")) return;
      const d = drag; drag = null; snapGuide = null;
      if (d.type === "marker" && d.moved) { pushHistory(d.before); changed("params"); }
      markDirty();
    };
    rulerCv.addEventListener("pointerup", rulerUp);
    rulerCv.addEventListener("pointercancel", rulerUp);
    onDouble(rulerCv, (e) => {
      const x = e.clientX - rulerCv.getBoundingClientRect().left;
      const m = S.markers.find((mk) => { const mx = xOf(mk.t); return x >= mx - 3 && x <= mx + 14; });
      if (m) renameMarker(m.id);
    });

    /* pinch to zoom (touch) and wheel */
    listen(tlEl, "pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        cancelLongPress();
        if (drag && drag.before && drag.before !== snap() && (drag.type === "move" || drag.type === "trim" || drag.type === "fade")) applySnapshot(drag.before); // a second finger cancels the drag
        drag = null; snapGuide = null;
        const [a, b] = [...touches.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, pps: view.pps, tc: tOf((a.x + b.x) / 2 - laneLeft()), cy: (a.y + b.y) / 2, top: lanesEl.scrollTop };
      }
    }, true);
    listen(tlEl, "pointermove", (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const pps = clamp(pinch.pps * dist / pinch.d, MIN_PPS, MAX_PPS);
        const cx = (a.x + b.x) / 2 - laneLeft();
        setView(pinch.tc - cx / pps, pps);
        lanesEl.scrollTop = pinch.top - ((a.y + b.y) / 2 - pinch.cy); // two fingers also pan the tracks up and down
      }
    }, true);
    const endTouch = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
    listen(tlEl, "pointerup", endTouch, true);
    listen(tlEl, "pointercancel", endTouch, true);
    tlEl.addEventListener("wheel", (e) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dX = e.deltaX * unit, dY = e.deltaY * unit;
      const px = e.clientX - laneLeft();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(clamp(px, 0, laneW), Math.exp(-clamp(dY, -60, 60) * 0.012));
      } else if (e.shiftKey || Math.abs(dX) > Math.abs(dY)) {
        e.preventDefault();
        view.t0 = Math.max(0, view.t0 + (e.shiftKey && !dX ? dY : dX) / view.pps);
        markDirty();
      }
    }, { passive: false });
    lanesEl.addEventListener("scroll", () => markDirty(), { passive: true });

    /* horizontal scrollbar */
    const hTotal = () => Math.max(projectDur() * 1.15 + 10, viewDur() + view.t0);
    function updateHbar() {
      const total = hTotal(), vd = viewDur();
      hthumb.style.left = `${(view.t0 / total) * 100}%`;
      hthumb.style.width = `${Math.min(100, (vd / total) * 100)}%`;
    }
    hthumb.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      hthumb.setPointerCapture(e.pointerId);
      const w = hbarEl.getBoundingClientRect().width, total = hTotal(), sx = e.clientX, t0 = view.t0;
      const mv = (ev) => { view.t0 = Math.max(0, t0 + ((ev.clientX - sx) / w) * total); markDirty(); };
      const up = () => { hthumb.removeEventListener("pointermove", mv); hthumb.removeEventListener("pointerup", up); hthumb.removeEventListener("pointercancel", up); };
      hthumb.addEventListener("pointermove", mv); hthumb.addEventListener("pointerup", up); hthumb.addEventListener("pointercancel", up);
    });
    hbarEl.addEventListener("pointerdown", (e) => {
      if (e.target !== hbarEl) return;
      const r = hbarEl.getBoundingClientRect();
      view.t0 = Math.max(0, ((e.clientX - r.left) / r.width) * hTotal() - viewDur() / 2);
      markDirty();
    });

    /* resize */
    function onResize() {
      const g = geom();
      const w = Math.max(80, Math.floor(rulerWrap.getBoundingClientRect().width));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w !== laneW || rulerCv.width !== Math.round(w * dpr)) {
        laneW = w;
        rulerCv.width = Math.round(laneW * dpr); rulerCv.height = Math.round(g.ruler * dpr);
        rulerCv.style.height = `${g.ruler}px`;
        for (const r of rows) sizeCanvas(r.cv, g.track);
      }
      meterCv.width = Math.round(120 * dpr); meterCv.height = Math.round(14 * dpr);
      root.style.setProperty("--ed-head", `${g.head}px`);
      root.style.setProperty("--ed-ruler", `${g.ruler}px`);
      root.style.setProperty("--ed-track", `${g.track}px`);
      markDirty();
    }
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => onResize());
      ro.observe(rulerWrap); ro.observe(root);
      cleanups.push(() => ro.disconnect());
    }
    listen(window, "resize", onResize);
    for (const mq of [phoneMQ, coarseMQ]) { mq.addEventListener("change", onResize); cleanups.push(() => mq.removeEventListener("change", onResize)); }
    const themeObs = new MutationObserver(() => { themeKey = ""; markDirty(); });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    cleanups.push(() => themeObs.disconnect());
    const schemeMQ = window.matchMedia("(prefers-color-scheme: light)");
    const onScheme = () => { themeKey = ""; markDirty(); };
    schemeMQ.addEventListener("change", onScheme);
    cleanups.push(() => schemeMQ.removeEventListener("change", onScheme));

    /* ---------------------------------------------------------- change notifications */
    function changed(kind) {
      syncRows();
      refreshInfo();
      markDirty();
      syncInspector();
      persistSoon();
      prefetchStretches();
      if (playing) { if (kind === "params") applyLive(); else restartSoon(); }
      else if (ac && masterGain) masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), ac.currentTime, 0.01);
    }
    function refreshInfo() {
      const n = S.tracks.reduce((a, t) => a + t.clips.length, 0);
      metaEl.textContent = n ? `${S.tracks.length} track${S.tracks.length === 1 ? "" : "s"} · ${n} clip${n === 1 ? "" : "s"} · ${fmtDur(projectDur())}` : "Empty project";
      if (document.activeElement !== nameInput) nameInput.value = S.name;
      selReadout.textContent = rangeOk() ? `Selection ${fmtTime(sel.range.a)} – ${fmtTime(sel.range.b)} · ${fmtDur(sel.range.b - sel.range.a)}` : sel.clips.size ? `${sel.clips.size} clip${sel.clips.size === 1 ? "" : "s"} selected` : "";
      const has = hasClips();
      const hasRange = rangeOk();
      const hasClipSel = sel.clips.size > 0;
      const dis = (id, v) => { if (btns[id]) btns[id].disabled = v; };
      dis("undo", !undoStack.length); dis("redo", !redoStack.length);
      dis("split", !has); dis("delete", !(hasClipSel || hasRange || sel.marker)); dis("dup", !hasClipSel);
      dis("cut", !(hasClipSel || hasRange)); dis("copy", !(hasClipSel || hasRange)); dis("paste", !clipboard);
      dis("trimsel", !hasRange); dis("silence", !has); dis("export", !has); dis("playsel", !hasRange);
      dis("play", !has); dis("stop", !has); dis("tostart", !has); dis("toend", !has);
      emptyEl.hidden = has;
      root.classList.toggle("is-empty", !has);
      fr.empty(!has);
      masterRange.value = String(S.masterDb);
      masterOut.textContent = `${S.masterDb > 0 ? "+" : ""}${S.masterDb} dB`;
    }
    function refreshTransport() {
      const p = btns.play;
      p.replaceChildren(icon(playing ? "pause" : "play"));
      p.setAttribute("aria-label", playing ? "Pause" : "Play");
      p.title = `${playing ? "Pause" : "Play"} (Space)`;
      btns.loop.setAttribute("aria-pressed", String(view.loop));
      btns.snap.setAttribute("aria-pressed", String(view.snap));
      btns["t-move"].setAttribute("aria-pressed", String(view.tool === "move"));
      btns["t-range"].setAttribute("aria-pressed", String(view.tool === "range"));
      root.dataset.tool = view.tool;
      root.classList.toggle("is-playing", playing);
    }

    /* ---------------------------------------------------------- editing commands */
    function opSplit() {
      const t = playPos;
      let made = [];
      const done = edit("Split", () => {
        const picked = selectedClips();
        const tracks = picked.length ? [...new Set(picked.map((p) => p.track))] : sel.track && trackById(sel.track) ? [trackById(sel.track)] : S.tracks;
        for (const tr of tracks) {
          for (const c of [...tr.clips]) {
            if (picked.length && !sel.clips.has(c.id)) continue;
            if (t > c.start + MIN_CLIP && t < clipEnd(c) - MIN_CLIP) { const r = splitClip(tr, c, t); if (r) made.push(r.id); }
          }
        }
      });
      if (!done) { toast("Move the playhead onto a clip, then split."); return; }
      sel.clips = new Set(made); sel.range = null;
      changed("structure"); renderInspector(true);
      announce("Split");
    }
    function opDelete() {
      if (sel.marker) {
        const id = sel.marker;
        edit("Delete marker", () => { S.markers = S.markers.filter((m) => m.id !== id); });
        sel.marker = null; renderInspector(true);
        return;
      }
      if (sel.clips.size) {
        const ids = new Set(sel.clips);
        edit("Delete clips", () => { for (const t of S.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id)); });
        sel.clips.clear(); renderInspector(true); announce("Deleted");
      } else if (rangeOk()) {
        const { a, b } = sel.range, ids = affectedTracks();
        edit("Delete range", () => removeRange(ids, a, b, true));
        sel.range = null; playPos = Math.min(playPos, a); renderInspector(true); markDirty(); announce("Deleted selection");
      }
    }
    function opSilenceRange() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = affectedTracks();
      edit("Silence range", () => removeRange(ids, a, b, false));
    }
    function opCopy(cut) {
      if (sel.clips.size) {
        const picked = selectedClips();
        const t0 = Math.min(...picked.map((p) => p.clip.start));
        clipboard = { kind: "clips", items: picked.map((p) => ({ ti: S.tracks.indexOf(p.track), clip: Object.assign(clone(p.clip), { start: p.clip.start - t0 }) })) };
      } else if (rangeOk()) {
        const { a, b } = sel.range, ids = affectedTracks();
        clipboard = { kind: "range", len: b - a, tis: ids.map((id) => S.tracks.findIndex((t) => t.id === id)), tracks: extractRange(ids, a, b) };
      } else return false;
      refreshInfo();
      if (cut !== true) toast("Copied");
      return true;
    }
    function opCut() { if (opCopy(true)) opDelete(); }
    function opPaste() {
      if (!clipboard) return;
      const t = playPos;
      let made = [];
      edit("Paste", () => {
        const baseTi = sel.track ? Math.max(0, S.tracks.findIndex((x) => x.id === sel.track)) : null;
        const tiOf = (ti, first) => (baseTi == null ? ti : baseTi + (ti - first));
        const place = (clips, ti) => {
          while (S.tracks.length <= ti) addTrack();
          for (const c of clips) { const n = clone(c); n.id = uid("c"); n.start = t + c.start; S.tracks[ti].clips.push(n); made.push(n.id); }
        };
        if (clipboard.kind === "range") {
          const first = Math.min(...clipboard.tis);
          const ids = clipboard.tis.map((ti) => { const tt = tiOf(ti, first); while (S.tracks.length <= tt) addTrack(); return S.tracks[tt].id; });
          insertGap(ids, t, clipboard.len);
          clipboard.tracks.forEach((clips, i) => place(clips, tiOf(clipboard.tis[i], first)));
        } else {
          const first = Math.min(...clipboard.items.map((i) => i.ti));
          for (const it of clipboard.items) place([it.clip], tiOf(it.ti, first));
        }
      });
      sel.clips = new Set(made); sel.range = null;
      changed("structure"); renderInspector(true); announce("Pasted");
    }
    function opDuplicate() {
      const picked = selectedClips();
      if (!picked.length) return;
      const t0 = Math.min(...picked.map((p) => p.clip.start)), t1 = Math.max(...picked.map((p) => clipEnd(p.clip)));
      const made = [];
      edit("Duplicate", () => {
        for (const p of picked) { const n = clone(p.clip); n.id = uid("c"); n.start = p.clip.start + (t1 - t0); p.track.clips.push(n); made.push(n.id); }
      });
      sel.clips = new Set(made);
      changed("structure"); renderInspector(true);
    }
    function opTrimToSelection() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = S.tracks.map((t) => t.id);
      edit("Trim to selection", () => { removeRange(ids, b, 1e9, false); removeRange(ids, 0, a, true); });
      sel.range = null; playPos = 0; view.t0 = 0; renderInspector(true); markDirty();
    }
    function opMarker() {
      const id = uid("m");
      edit("Add marker", () => { S.markers.push({ id, t: playPos, label: `Marker ${S.markers.length + 1}` }); }, { kind: "params" });
      sel.marker = id; sel.clips.clear(); sel.range = null;
      renderInspector(true); markDirty();
      toast("Marker added. Double-click it on the ruler to rename.");
    }
    function renameMarker(id) {
      const m = S.markers.find((x) => x.id === id);
      if (!m) return;
      askText("Rename marker", "Marker label", m.label).then((v) => { if (v != null) edit("Rename marker", () => { m.label = v.trim().slice(0, 40); }, { kind: "params" }); });
    }
    function selectAll() {
      const ids = [];
      for (const t of S.tracks) for (const c of t.clips) ids.push(c.id);
      selectClips(ids, false);
    }

    /* ---------------------------------------------------------- keyboard */
    const inField = (t) => t && (t.tagName === "INPUT" && !["range", "checkbox", "button"].includes(t.type) || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    function onKey(e) {
      if (!alive || !root.isConnected || !root.offsetParent) return;
      if (document.querySelector("dialog[open].ed-audio-dlg")) return;
      if (inField(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const lk = k.length === 1 ? k.toLowerCase() : k;
      const stepT = (e.shiftKey ? 10 : 1) * (e.altKey ? 1 : 10) / view.pps;
      let handled = true;
      if (mod && lk === "z") { e.shiftKey ? redo() : undo(); }
      else if (mod && lk === "y") redo();
      else if (mod && lk === "a") selectAll();
      else if (mod && lk === "c") { if (!opCopy()) handled = false; }
      else if (mod && lk === "x") { if (!(sel.clips.size || rangeOk())) handled = false; else opCut(); }
      else if (mod && lk === "d") opDuplicate();
      else if (mod && lk === "e") openExport();
      else if (mod && lk === "o") fileInput.click();
      else if (mod && lk === "v") handled = false; // the paste event handles it
      else if (mod) handled = false;
      else if (k === " " ) { e.shiftKey ? play("selection") : togglePlay(); }
      else if (k === "Home") { seek(0); ensureVisible(0); }
      else if (k === "End") { seek(projectDur()); ensureVisible(projectDur()); }
      else if (lk === "j") { if (!e.repeat) shuttleKey(-1); }
      else if (lk === "k") { kHeld = true; if (playing) pause(); }
      else if (lk === "l" && e.shiftKey) toggleLoop();
      else if (lk === "l") { if (!e.repeat) shuttleKey(1); }
      else if (lk === "s") opSplit();
      else if (k === "Delete" || k === "Backspace") opDelete();
      else if (lk === "m") opMarker();
      else if (lk === "v") setTool("move");
      else if (lk === "r") setTool("range");
      else if (lk === "n") { view.snap = !view.snap; refreshTransport(); }
      else if (lk === "f") fitView();
      else if (k === "+" || k === "=") zoomStep(1);
      else if (k === "-" || k === "_") zoomStep(-1);
      else if (k === "[") { const b = rangeOk() ? sel.range.b : Math.max(playPos + 1, projectDur()); sel.range = { a: Math.min(playPos, b - 0.01), b }; sel.clips.clear(); renderInspector(true); markDirty(); refreshInfo(); }
      else if (k === "]") { const a = rangeOk() ? sel.range.a : 0; sel.range = { a: Math.min(a, playPos - 0.01), b: playPos }; sel.clips.clear(); renderInspector(true); markDirty(); refreshInfo(); }
      else if (k === "ArrowLeft") { seek(Math.max(0, getPos() - stepT)); ensureVisible(playPos); }
      else if (k === "ArrowRight") { seek(getPos() + stepT); ensureVisible(playPos); }
      else if (k === "?" || (k === "/" && e.shiftKey)) openDlg(shortcutsDlg);
      else if (k === "Escape") {
        if (menuEl) closeMenu();
        else if (sheetOpen) toggleSheet(false);
        else if (sel.clips.size || sel.range || sel.marker || drag) { if (drag) { drag = null; snapGuide = null; } clearSelection(); }
        else if (playing) pause();
        else handled = false; // nothing to dismiss: the shell leaves the editor
      }
      else handled = false;
      if (handled) e.preventDefault();
    }
    listen(window, "keydown", onKey, true); // capture: runs before the shell's Esc handler, which only leaves when Esc was not handled
    listen(window, "keyup", (e) => { if (e.key === "k" || e.key === "K") kHeld = false; });
    listen(window, "blur", () => { kHeld = false; });
    listen(window, "paste", (e) => {
      if (!root.isConnected || !root.offsetParent || inField(e.target)) return;
      const files = Array.from(e.clipboardData ? e.clipboardData.files : []);
      if (files.length) { if (shellFiles) return; e.preventDefault(); importFiles(files); return; }
      if (clipboard) { e.preventDefault(); opPaste(); }
    });
    const shellFiles = typeof ctx.acceptFiles === "function";
    if (shellFiles) { try { ctx.acceptFiles((files) => importFiles(Array.from(files || []))); } catch { /* old shell */ } }
    listen(window, "dragover", (e) => { if (!shellFiles && hasFiles(e) && root.offsetParent) { e.preventDefault(); root.classList.add("is-drop"); } });
    listen(window, "dragleave", (e) => { if (e.target === document.documentElement || !e.relatedTarget) root.classList.remove("is-drop"); });
    listen(window, "drop", (e) => {
      root.classList.remove("is-drop");
      if (shellFiles || !hasFiles(e) || !root.offsetParent) return;
      e.preventDefault();
      importFiles(Array.from(e.dataTransfer.files));
    });
    listen(window, "beforeunload", () => { if (persistTimer) { clearTimeout(persistTimer); persistNow(); } });
    nameInput.addEventListener("input", () => { S.name = nameInput.value.slice(0, 80); persistSoon(); });
    nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") nameInput.blur(); });
    nameInput.addEventListener("change", () => edit("Rename project", () => { S.name = nameInput.value.trim().slice(0, 80) || "Untitled project"; }, { kind: "params" }));
    masterRange.addEventListener("input", () => edit("Master volume", () => { S.masterDb = Number(masterRange.value); }, { key: "master", kind: "params" }));
    const resetMaster = () => { masterRange.value = "0"; masterRange.dispatchEvent(new Event("input")); };
    masterRange.addEventListener("dblclick", resetMaster);
    onDouble(masterRange.parentNode.querySelector("svg") || masterRange, resetMaster);
    fileInput.addEventListener("change", () => { const f = Array.from(fileInput.files || []); fileInput.value = ""; if (f.length) importFiles(f); });
    listen(document, "visibilitychange", () => { if (document.hidden && persistTimer) { clearTimeout(persistTimer); persistNow(); } });
    // Click on the empty area of the editor to give it keyboard focus without stealing from inputs.
    root.addEventListener("pointerdown", (e) => { if (!inField(e.target) && !e.target.closest("dialog")) { /* focus handled by lane handlers */ } });

    /* ---------------------------------------------------------- dialogs */
    let sheetOpen = false;
    function toggleSheet(force) {
      sheetOpen = force == null ? !sheetOpen : force;
      root.classList.toggle("is-sheet", sheetOpen);
      if (btns.insp) btns.insp.setAttribute("aria-pressed", String(sheetOpen));
    }
    function makeDlg(title, ...kids) {
      const closeB = el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": "Close", onClick: () => d.close() }, icon("close"));
      const d = el("dialog", { class: "ed-audio-dlg", "aria-label": title },
        el("div", { class: "ed-audio-dlg__h" }, el("h2", { text: title }), closeB), ...kids);
      d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
      dlgHost.append(d);
      return d;
    }
    function openDlg(d) { try { d.showModal(); } catch { d.setAttribute("open", ""); } }
    function askText(title, label, value) {
      return new Promise((resolve) => {
        const input = el("input", { type: "text", class: "ed-audio-in", value, maxlength: "60", "aria-label": label });
        const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "OK" });
        const cancel = el("button", { type: "button", class: "ed-audio-btn", text: "Cancel", onClick: () => d.close() });
        const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" }, el("label", { class: "ed-audio-fld" }, el("span", { text: label }), input), el("div", { class: "ed-audio-dlg__f" }, cancel, ok));
        const d = makeDlg(title, form);
        let result = null;
        form.addEventListener("submit", () => { result = input.value; });
        d.addEventListener("close", () => { d.remove(); resolve(result); });
        openDlg(d);
        input.select();
      });
    }
    function openSilence() {
      const def = rangeOk() ? sel.range.b - sel.range.a : 1;
      const at = rangeOk() ? sel.range.a : playPos;
      const input = el("input", { type: "number", class: "ed-audio-in", min: "0.01", max: "600", step: "0.01", value: def.toFixed(2), "aria-label": "Silence length in seconds" });
      const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "Insert silence" });
      const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" },
        el("p", { class: "ed-audio-note", text: `Opens a gap of silence at ${fmtTime(at)} on ${rangeOk() && sel.track && !sel.rangeAll ? "the selected track" : "every track"} and pushes what follows later.` }),
        el("label", { class: "ed-audio-fld" }, el("span", { text: "Length (seconds)" }), input),
        el("div", { class: "ed-audio-dlg__f" }, el("button", { type: "button", class: "ed-audio-btn", text: "Cancel", onClick: () => d.close() }), ok));
      const d = makeDlg("Insert silence", form);
      let go = false;
      form.addEventListener("submit", () => { go = true; });
      d.addEventListener("close", () => {
        const len = clamp(Number(input.value) || 0, 0, 600);
        if (go && len > 0) { const ids = affectedTracks(); edit("Insert silence", () => insertGap(ids, at, len)); }
        d.remove();
      });
      openDlg(d); input.select();
    }
    const SHORTCUTS = [
      ["Playback", [["Space", "Play / pause"], ["⇧ Space", "Play the selection"], ["K", "Pause"], ["L", "Play. Press again for 2×, then 4× (tape-style, the pitch follows)"], ["J", "Play backwards. Press again for 2×, then 4×"], ["K + J / K + L", "Step back / forward one frame (1/30 s)"], ["Home / End", "Go to start / end"], ["← / →", "Move the playhead (⇧ ×10, ⌥ fine)"], ["⇧ L", "Loop on / off"]]],
      ["Editing", [["S", "Split at the playhead"], ["⌫ / Delete", "Delete clip, range (closes the gap) or marker"], [`${MOD}D`, "Duplicate clip"], [`${MOD}X / C / V`, "Cut / copy / paste"], [`${MOD}A`, "Select all clips"], ["[ / ]", "Set range start / end at the playhead"], ["M", "Add a marker"], [`${MOD}Z / ⇧${MOD}Z / Ctrl+Y`, "Undo / redo"]]],
      ["View and tools", [["V / R", "Move tool / range tool"], ["N", "Snap on / off (hold ⌥ to skip once)"], ["+ / −", "Zoom in / out"], [`${MOD}scroll or pinch`, "Zoom at the pointer"], ["Shift+scroll", "Scroll sideways"], ["F", "Fit the project in view"], [`${MOD}E`, "Export"], [`${MOD}O`, "Add audio"], ["?", "This list"]]],
    ];
    const GESTURES = [
      ["Timeline", [["Tap", "Select a clip, or move the playhead on the ruler"], ["Drag a selected clip", "Move it. Drag its edges to trim and the dots to fade"], ["Drag on empty space", "Scroll the timeline (with the range tool, select a span)"], ["Pinch", "Zoom the timeline"], ["Long-press", "Open the menu for that spot"], ["Double-tap a track name", "Rename the track"]]],
      ["Sliders", [["Double-tap a slider's name or icon", "Reset it"]]],
    ];
    const HELP = TOUCH ? GESTURES : SHORTCUTS;
    const shortcutsDlg = makeDlg(TOUCH ? "Touch gestures" : "Keyboard shortcuts",
      el("div", { class: "ed-audio-dlg__b ed-audio-keys" }, HELP.map(([h, list]) => el("section", {}, el("h3", { text: h }), el("dl", {}, list.flatMap(([k, d]) => [el("dt", {}, TOUCH ? k : k.split(" / ").map((p, i) => [i ? " / " : "", el("kbd", { text: p })])), el("dd", { text: d })]))))));

    /* ---------------------------------------------------------- inspector */
    let inspSig = "";
    let inspCtl = [];
    const sign = (v, d = 1) => `${v > 0 ? "+" : ""}${v.toFixed(d)}`;
    const eachClip = (fn) => selectedClips().forEach(({ clip, track }) => fn(clip, track));
    const firstClip = () => (selectedClips()[0] || {}).clip;

    function sec(title, ...kids) { return el("section", { class: "ed-audio-sec" }, title ? el("h3", { text: title }) : null, ...kids); }
    function slider({ label, min, max, step, get, set, fmt, def, key, kind, hint, dyn }) {
      const out = el("output", { class: "ed-audio-out" });
      const inp = el("input", { type: "range", min: String(min), max: String(max), step: String(step), class: "ed-audio-range", "aria-label": label, title: TOUCH ? "Double-tap the name to reset" : "Double-click to reset" });
      const refresh = () => {
        const v = get();
        if (dyn) inp.max = String(dyn());
        if (document.activeElement !== inp) inp.value = String(v);
        out.textContent = fmt(v);
      };
      inp.addEventListener("input", () => edit(label, () => set(Number(inp.value)), { key: key || `insp:${label}:${inspSig}`, kind }));
      const reset = () => { inp.value = String(def); inp.dispatchEvent(new Event("input")); };
      inp.addEventListener("dblclick", reset);
      inspCtl.push({ refresh });
      refresh();
      const head = el("span", { class: "ed-audio-fld__h" }, el("span", { text: label }), out);
      onDouble(head, reset);
      return el("label", { class: "ed-audio-fld" }, head, inp, hint ? el("small", { text: hint }) : null);
    }
    function check(label, get, set, kind, hint) {
      const inp = el("input", { type: "checkbox", "aria-label": label });
      inp.addEventListener("change", () => edit(label, () => set(inp.checked), { kind: kind || "structure" }));
      const refresh = () => { inp.checked = !!get(); };
      inspCtl.push({ refresh }); refresh();
      return el("label", { class: "ed-audio-chk" }, inp, el("span", {}, label, hint ? el("small", { text: hint }) : null));
    }
    function timeField(label, get, set, kind) {
      const inp = el("input", { type: "text", class: "ed-audio-in", inputmode: "decimal", spellcheck: "false", "aria-label": label });
      const refresh = () => { if (document.activeElement !== inp) inp.value = fmtTime(get(), 3); };
      inp.addEventListener("change", () => {
        const v = parseTime(inp.value);
        if (isNaN(v) || v < 0) { toast("Use a time like 1:23.5 or 83.5"); refresh(); return; }
        if (kind === "sel") { set(v); markDirty(); refreshInfo(); renderInspector(false); }
        else edit(label, () => set(v), { kind: kind || "structure" });
        inp.value = fmtTime(get(), 3);
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
      inspCtl.push({ refresh }); refresh();
      return el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: label })), inp);
    }
    const act = (text, ic, fn, cls) => el("button", { type: "button", class: `ed-audio-btn ed-audio-btn--text ${cls || ""}`, onClick: fn }, ic ? icon(ic) : null, el("span", { text }));

    function rangePanel() {
      return sec("Selection",
        el("div", { class: "ed-audio-two" },
          timeField("Start", () => sel.range ? sel.range.a : 0, (v) => { sel.range.a = Math.min(v, sel.range.b - 0.002); }, "sel"),
          timeField("End", () => sel.range ? sel.range.b : 0, (v) => { sel.range.b = Math.max(v, sel.range.a + 0.002); }, "sel")),
        el("div", { class: "ed-audio-acts" },
          act("Play", "play", () => play("selection")), act("Loop", "loop", () => { if (!view.loop) toggleLoop(); else play(); }),
          act("Cut", "cut", opCut), act("Copy", "copy", opCopy), act("Delete", "trash", opDelete),
          act("Silence it", "silence", opSilenceRange), act("Trim to it", "trim", opTrimToSelection)),
        el("p", { class: "ed-audio-note", text: sel.track && !sel.rangeAll ? (TOUCH ? "Applies to the selected track." : "Applies to the selected track. Shift-drag selects every track.") : "Applies to every track." }));
    }
    function clipPanel() {
      const picked = selectedClips();
      const multi = picked.length > 1;
      const c0 = picked[0].clip;
      const src = S.sources[c0.src];
      const nodes = [];
      if (!multi) {
        const nm = el("input", { type: "text", class: "ed-audio-in", maxlength: "60", "aria-label": "Clip name" });
        nm.addEventListener("change", () => edit("Rename clip", () => { firstClip().name = nm.value.trim().slice(0, 60) || stem(src.name); }, { kind: "params" }));
        inspCtl.push({ refresh: () => { if (document.activeElement !== nm) nm.value = firstClip().name; } }); nm.value = c0.name;
        nodes.push(sec("Clip",
          el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Name" })), nm),
          el("div", { class: "ed-audio-two" },
            timeField("Start", () => firstClip().start, (v) => { firstClip().start = v; }),
            el("div", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Length" })), el("output", { class: "ed-audio-ro", text: fmtTime(clipDur(c0), 3) }))),
          el("p", { class: "ed-audio-note", text: `From ${src ? src.name : "source"}` })));
      } else nodes.push(sec("Clips", el("p", { class: "ed-audio-note", text: `${picked.length} clips selected. Changes apply to all of them.` })));
      nodes.push(sec("Level",
        slider({ label: "Gain", min: -36, max: 24, step: 0.1, def: 0, get: () => firstClip().gainDb, set: (v) => eachClip((c) => { c.gainDb = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params" }),
        slider({ label: "Fade in", min: 0, max: Math.max(0.01, clipDur(c0)), step: 0.01, def: 0, dyn: () => Math.max(0.01, clipDur(firstClip())), get: () => firstClip().fadeIn, set: (v) => eachClip((c) => { const d = clipDur(c); c.fadeIn = clamp(v, 0, d); if (c.fadeIn + c.fadeOut > d) c.fadeOut = d - c.fadeIn; }), fmt: (v) => `${v.toFixed(2)} s`, kind: "params", hint: "You can also drag the dot at the top-left of the clip." }),
        slider({ label: "Fade out", min: 0, max: Math.max(0.01, clipDur(c0)), step: 0.01, def: 0, dyn: () => Math.max(0.01, clipDur(firstClip())), get: () => firstClip().fadeOut, set: (v) => eachClip((c) => { const d = clipDur(c); c.fadeOut = clamp(v, 0, d); if (c.fadeIn + c.fadeOut > d) c.fadeIn = d - c.fadeOut; }), fmt: (v) => `${v.toFixed(2)} s`, kind: "params" }),
        check("Normalize to −1 dBFS", () => firstClip().norm > 0, (on) => eachClip((c) => { c.norm = on ? normFactor(c) : 0; }), "params", "Raises the clip so its loudest peak reaches −1 dBFS.")));
      nodes.push(sec("Tone",
        slider({ label: "Low (200 Hz)", min: -18, max: 18, step: 0.5, def: 0, get: () => firstClip().eq.low, set: (v) => eachClip((c) => { c.eq.low = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params" }),
        slider({ label: "Mid (1 kHz)", min: -18, max: 18, step: 0.5, def: 0, get: () => firstClip().eq.mid, set: (v) => eachClip((c) => { c.eq.mid = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params" }),
        slider({ label: "High (4 kHz)", min: -18, max: 18, step: 0.5, def: 0, get: () => firstClip().eq.high, set: (v) => eachClip((c) => { c.eq.high = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params" })));
      nodes.push(sec("Noise gate",
        check("Silence what is quieter than the threshold", () => firstClip().gate.on, (on) => eachClip((c) => { c.gate.on = on; })),
        slider({ label: "Threshold", min: -80, max: -10, step: 1, def: -45, get: () => firstClip().gate.thr, set: (v) => eachClip((c) => { c.gate.thr = v; }), fmt: (v) => `${v} dB`, key: `gate:${inspSig}` })));
      nodes.push(sec("Time",
        slider({ label: "Speed", min: 0.25, max: 4, step: 0.05, def: 1, get: () => firstClip().speed, set: (v) => eachClip((c) => { c.speed = v; fixFades(c); }), fmt: (v) => `${v.toFixed(2)}×` }),
        check("Keep pitch", () => firstClip().keepPitch !== false, (on) => eachClip((c) => { c.keepPitch = on; }), "structure", "On: faster or slower, same pitch. Off: like a tape, higher when faster."),
        check("Reverse", () => firstClip().reverse, (on) => eachClip((c) => { c.reverse = on; }))));
      nodes.push(sec("",
        el("div", { class: "ed-audio-acts" },
          act("Split at playhead", "split", opSplit), act("Duplicate", "dup", opDuplicate), act("Delete", "trash", opDelete),
          act("Reset effects", null, () => edit("Reset effects", () => eachClip((c) => { c.gainDb = 0; c.fadeIn = 0; c.fadeOut = 0; c.norm = 0; c.eq = { low: 0, mid: 0, high: 0 }; c.gate = { on: false, thr: -45 }; c.reverse = false; c.speed = 1; c.keepPitch = true; }))))));
      return nodes;
    }
    function normFactor(c) {
      const b = buffers.get(c.src);
      if (!b) return 1;
      const f0 = clamp(Math.floor(c.srcIn * SR), 0, b.length), f1 = clamp(Math.ceil((c.srcIn + c.srcDur) * SR), f0, b.length);
      let pk = 0;
      for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch); for (let i = f0; i < f1; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; } }
      return pk > 1e-5 ? dbToLin(-1) / pk : 1;
    }
    function trackPanel() {
      const t = trackById(sel.track);
      const nm = el("input", { type: "text", class: "ed-audio-in", maxlength: "60", "aria-label": "Track name" });
      nm.addEventListener("change", () => edit("Rename track", () => { const tt = trackById(sel.track); if (tt) tt.name = nm.value.trim().slice(0, 60) || "Track"; }, { kind: "params" }));
      inspCtl.push({ refresh: () => { const tt = trackById(sel.track); if (tt && document.activeElement !== nm) nm.value = tt.name; } }); nm.value = t.name;
      const tt = () => trackById(sel.track) || t;
      return [sec("Track",
        el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Name" })), nm),
        slider({ label: "Volume", min: -40, max: 12, step: 0.5, def: 0, get: () => tt().vol, set: (v) => { tt().vol = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: `tvol:${t.id}` }),
        slider({ label: "Pan", min: -1, max: 1, step: 0.05, def: 0, get: () => tt().pan, set: (v) => { tt().pan = v; }, fmt: (v) => (Math.abs(v) < 0.025 ? "Center" : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`), kind: "params", key: `tpan:${t.id}` }),
        el("div", { class: "ed-audio-two" },
          check("Mute", () => tt().mute, (on) => { tt().mute = on; }, "params"),
          check("Solo", () => tt().solo, (on) => { tt().solo = on; }, "params")),
        el("div", { class: "ed-audio-acts" },
          act("Delete track", "trash", () => { const id = t.id; edit("Delete track", () => { S.tracks = S.tracks.filter((x) => x.id !== id); }); sel.track = null; sel.clips.clear(); renderInspector(true); }, "ed-audio-danger"),
          act("Add track", "plus", () => edit("Add track", () => { sel.track = addTrack().id; })))),
        sec("Project", rateField())];
    }
    function rateField() {
      const rs = el("select", { class: "ed-audio-in", "aria-label": "Project sample rate" }, [48000, 44100].map((r) => el("option", { value: String(r), text: `${r / 1000} kHz` })));
      rs.value = String(SR);
      rs.addEventListener("change", () => setProjectRate(Number(rs.value)));
      return el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Project sample rate" })), rs, el("small", { text: "Sources are converted to this rate when you add them. Exports use it unless you pick another." }));
    }
    function projectPanel() {
      const list = el("ul", { class: "ed-audio-markers" });
      for (const m of [...S.markers].sort((a, b) => a.t - b.t)) {
        const lab = el("input", { type: "text", class: "ed-audio-in", value: m.label, maxlength: "40", "aria-label": `Label of the marker at ${fmtTime(m.t)}` });
        lab.addEventListener("change", () => edit("Rename marker", () => { m.label = lab.value.trim().slice(0, 40); }, { kind: "params" }));
        list.append(el("li", { class: sel.marker === m.id ? "is-sel" : "" },
          el("button", { type: "button", class: "ed-audio-mt", title: "Go to this marker", text: fmtTime(m.t), onClick: () => { sel.marker = m.id; seek(m.t); ensureVisible(m.t); renderInspector(true); } }),
          lab,
          el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": `Delete marker ${m.label}`, onClick: () => { edit("Delete marker", () => { S.markers = S.markers.filter((x) => x.id !== m.id); }); } }, icon("trash"))));
      }
      return [sec("Project",
        slider({ label: "Master volume", min: -40, max: 12, step: 0.5, def: 0, get: () => S.masterDb, set: (v) => { S.masterDb = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: "master" }),
        rateField()),
        sec("Markers", S.markers.length ? list : el("p", { class: "ed-audio-note", text: TOUCH ? "Tap the flag button to drop a marker at the playhead." : "Press M to drop a marker at the playhead." })),
        hasClips() ? sec("Tips", el("p", { class: "ed-audio-note", text: TOUCH ? "Tap a clip to select it, then drag to move it. Long-press for a menu. Switch to the range tool and drag to select a span to cut, copy or delete." : "Click a clip to edit its effects. Drag on empty space to select a range, then cut, copy or delete it." })) : null];
    }
    function renderInspector(force) {
      const sig = sel.clips.size ? `c:${[...sel.clips].join(",")}` : sel.track && trackById(sel.track) && S.tracks.length ? `t:${sel.track}` : `p:${S.markers.length}:${sel.marker || ""}`;
      const full = `${sig}|${rangeOk() ? "r" : ""}`;
      if (!force && full === inspSig) { for (const c of inspCtl) c.refresh(); return; }
      inspSig = full;
      inspCtl = [];
      const kids = [];
      kids.push(el("div", { class: "ed-audio-insp__h" }, el("span", { class: "ed-audio-cap", text: "Inspector" }), el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm ed-audio-only-s", "aria-label": "Close inspector", onClick: () => toggleSheet(false) }, icon("close"))));
      if (rangeOk()) kids.push(rangePanel());
      if (sel.clips.size && selectedClips().length) kids.push(...clipPanel());
      else if (sel.track && trackById(sel.track)) kids.push(...trackPanel());
      else kids.push(...projectPanel());
      const scrollTop = inspEl.scrollTop;
      inspEl.replaceChildren(...kids.filter(Boolean));
      inspEl.scrollTop = force ? scrollTop : scrollTop;
    }
    function syncInspector() {
      const f = findFirstSelectedMissing();
      renderInspector(f);
    }
    function findFirstSelectedMissing() {
      for (const id of [...sel.clips]) if (!findClip(id)) sel.clips.delete(id);
      return false;
    }

    /* ---------------------------------------------------------- engine bridge */
    const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "mkv", "webm", "avi", "mpg", "mpeg", "3gp", "ogv"]);
    let engineHandle = null;
    async function engineRun(job, name, data, { inFmt, outFmt, tools, onEvent } = {}) {
      const bridge = window.OXI_WASM_BRIDGE;
      if (!bridge) throw new Error("The in-browser engine is not available on this page.");
      const manifest = await bridge.loadManifest();
      const mod = bridge.pickModule(manifest, { tools: tools || [], inFmts: inFmt ? [inFmt] : [], outFmt: outFmt || null });
      if (!mod) throw new Error("This build of the engine has no module for that file type.");
      const { client } = await bridge.getClient();
      const h = client.run(job, [{ name, data }], { module: mod.name, onEvent });
      engineHandle = h;
      try {
        const res = await h.result;
        const out = (res.outputs || []).find((o) => o.data);
        if (!out) {
          const f = res.summary && res.summary.failures && res.summary.failures[0];
          throw new Error(f && f.message ? f.message : "The engine produced no output.");
        }
        return out;
      } finally { engineHandle = null; }
    }
    async function browserDecode(ab) {
      const oc = new OfflineAudioContext(2, 1, SR);
      const buf = await oc.decodeAudioData(ab.slice(0));
      if (!buf.length) throw new Error("empty");
      return buf;
    }
    /** Decode any audio or video file to a 48 kHz AudioBuffer; returns the bytes the browser could decode, for the session store. */
    async function decodeAny(name, ab) {
      try { return { buf: await browserDecode(ab), bytes: ab, name }; } catch { /* try the engine */ }
      const bridge = window.OXI_WASM_BRIDGE;
      if (!bridge) throw new Error("Your browser cannot decode this file, and the engine is not available on this page.");
      const manifest = await bridge.loadManifest();
      let cur = { name, data: ab.slice(0) };
      const ext = extOf(name);
      setBusy(`Loading the engine to read ${name}…`);
      if (VIDEO_EXT.has(ext) || bridge.formatOf(manifest, name) === null) {
        let out;
        try { out = await engineRun({ pipeline: { steps: [{ tool: "video.extract-audio" }] } }, name, cur.data, { tools: ["video.extract-audio"] }); }
        catch (e) { throw new Error(VIDEO_EXT.has(ext) ? `Could not take the audio from this video: ${e.message}` : `This file type is not supported (${ext || "no extension"}).`); }
        const ab2 = out.data;
        try { return { buf: await browserDecode(ab2.slice(0)), bytes: ab2, name: out.name || `${stem(name)}.m4a` }; } catch { /* needs the audio module */ }
        cur = { name: out.name || `${stem(name)}.m4a`, data: ab2 };
      }
      setBusy(`Converting ${cur.name} to WAV…`);
      const fmt = bridge.formatOf(manifest, cur.name);
      const wav = await engineRun({ format: "wav" }, cur.name, cur.data.slice(0), { inFmt: fmt, outFmt: "wav" });
      return { buf: await browserDecode(wav.data.slice(0)), bytes: wav.data, name: `${stem(name)}.wav` };
    }

    /* ---------------------------------------------------------- import */
    const busyEl = el("div", { class: "ed-audio-busy", role: "status", hidden: true });
    tlEl.append(busyEl);
    function setBusy(text) {
      fr.busy(text || null);
      busyEl.hidden = !text;
      busyEl.textContent = text || "";
      root.classList.toggle("is-busy", !!text);
    }
    let importing = Promise.resolve();
    function importFiles(files, opts) {
      const list = files.filter((f) => f && f.size > 0);
      if (!list.length) { toast("That file is empty."); return importing; }
      importing = importing.then(async () => {
        for (const f of list) {
          if (!alive) return;
          try { await importOne(f, opts); }
          catch (e) { toast(`Could not open ${f.name}: ${e && e.message ? e.message : e}`, "err"); }
        }
        setBusy(null);
      });
      return importing;
    }
    function registerSource(name, buf, bytes) {
      const id = uid("s");
      buffers.set(id, buf);
      peaksOf.set(id, buildPeaks(buf));
      srcBlobs.set(id, { name, bytes });
      store.set(`src:${id}`, { name, bytes }).then((ok) => { if (!ok && !storageWarned) { storageWarned = true; toast("The session could not be saved (storage is full or blocked). Your edits still work."); } });
      return { id, meta: { id, name, frames: buf.length, ch: buf.numberOfChannels } };
    }
    let storageWarned = false;
    async function importOne(file, opts = {}) {
      if (file.size > 600e6) throw new Error("this file is larger than 600 MB, which the browser cannot hold decoded");
      setBusy(`Reading ${file.name}…`);
      const ab = await file.arrayBuffer();
      setBusy(`Decoding ${file.name}…`);
      await new Promise((r) => setTimeout(r, 0));
      const dec = await decodeAny(file.name, ab);
      setBusy(`Drawing the waveform of ${file.name}…`);
      await new Promise((r) => setTimeout(r, 0));
      const wasEmpty = !hasClips();
      const { id, meta } = registerSource(file.name, dec.buf, dec.bytes);
      meta.name = file.name;
      let clipId = null;
      edit("Add audio", () => {
        S.sources[id] = meta;
        let tr = opts.trackId ? trackById(opts.trackId) : null;
        if (!tr) { tr = addTrack(stem(file.name).slice(0, 40)); }
        const c = makeClip(id, tr.clips.length || !opts.trackId ? (opts.at || 0) : 0);
        tr.clips.push(c);
        clipId = c.id;
        if (wasEmpty && S.name === "Untitled project") S.name = stem(file.name).slice(0, 80);
        sel.track = tr.id;
      });
      selectClips([clipId], false);
      if (wasEmpty || projectDur() * view.pps > laneW) fitView();
      setBusy(null);
      announce(`Added ${file.name}`);
    }
    function openSample() {
      const specs = [["Sample chords.wav", "chords"], ["Sample beat.wav", "beat"]];
      const made = specs.map(([name, kind]) => {
        const buf = synthSample(kind, SR);
        const bytes = encodeWav([buf.getChannelData(0), buf.getChannelData(1)], SR, 16);
        return { ...registerSource(name, buf, bytes), name };
      });
      edit("Open sample", () => {
        made.forEach((m, i) => {
          m.meta.name = m.name;
          S.sources[m.id] = m.meta;
          const t = addTrack(i ? "Beat" : "Chords");
          if (i) t.vol = -3;
          t.clips.push(makeClip(m.id, 0));
        });
        S.name = "Sample project";
      });
      sel.clips.clear(); sel.track = null;
      fitView(); renderInspector(true);
    }

    /* ---------------------------------------------------------- empty state */
    {
      const browse = el("button", { type: "button", class: "ed-audio-btn ed-audio-primary", onClick: () => fileInput.click() }, icon("open"), el("span", { text: "Choose files" }));
      const sample = el("button", { type: "button", class: "ed-audio-btn", onClick: openSample }, icon("sample"), el("span", { text: "Try a sample" }));
      const pasteB = el("button", { type: "button", class: "ed-audio-btn", onClick: async () => {
        try {
          const items = await navigator.clipboard.read();
          const files = [];
          for (const it of items) for (const type of it.types) if (/^(audio|video)\//.test(type)) { const b = await it.getType(type); files.push(new File([b], `pasted.${type.split("/")[1].replace("mpeg", "mp3")}`, { type })); }
          if (files.length) importFiles(files); else toast("The clipboard has no audio. Copy a file, then press Paste.");
        } catch { toast("The browser would not let this page read the clipboard. Press " + MOD + "V instead."); }
      } }, icon("paste"), el("span", { text: "Paste" }));
      emptyEl.append(el("div", { class: "ed-audio-drop" },
        el("div", { class: "ed-audio-drop__ic" }, icon("sample")),
        el("h2", { text: "Open audio" }),
        el("p", { text: `${TOUCH ? "Choose audio or video files." : "Drop audio or video here."} MP3, M4A, AAC, WAV, FLAC, Ogg, Opus, MP4, MOV, WebM and MKV work. Add more files to mix them on separate tracks.` }),
        el("div", { class: "ed-audio-drop__b" }, browse, pasteB, sample),
        el("small", { text: "Everything stays in this tab. Nothing is uploaded." })));
      emptyEl.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); emptyEl.classList.add("is-over"); } });
      emptyEl.addEventListener("dragleave", () => emptyEl.classList.remove("is-over"));
      emptyEl.addEventListener("drop", (e) => { emptyEl.classList.remove("is-over"); if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); importFiles(Array.from(e.dataTransfer.files)); } });
    }

    /** Switch the project between 44.1 and 48 kHz: every source is decoded again at the new rate. */
    async function setProjectRate(r) {
      if (r === SR || (r !== 44100 && r !== 48000)) return;
      const prev = SR;
      if (playing) pause();
      stopGrain();
      const ids = Object.keys(S.sources).filter((id) => srcBlobs.has(id));
      if (ids.length) setBusy(`Converting the project to ${r / 1000} kHz…`);
      try {
        SR = r;
        const fresh = [];
        for (const id of ids) fresh.push([id, await browserDecode(srcBlobs.get(id).bytes)]);
        for (const [id, buf] of fresh) { buffers.set(id, buf); peaksOf.set(id, buildPeaks(buf)); if (S.sources[id]) S.sources[id].frames = buf.length; }
        S.rate = r;
        reversedCache.clear(); gateCache.clear(); stretchCache.clear();
        for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } }
        stretchJobs.clear(); refreshPrep();
        changed("structure");
        toast(`The project now runs at ${r / 1000} kHz.`);
      } catch (e) {
        SR = prev;
        toast(`Could not change the rate: ${e && e.message ? e.message : e}`, "err");
      } finally { setBusy(null); renderInspector(true); }
    }

    /* ---------------------------------------------------------- session persistence */
    let persistTimer = null;
    function persistSoon() { if (persistTimer) clearTimeout(persistTimer); fr.status(Object.keys(S.sources || {}).length ? "saving" : ""); persistTimer = setTimeout(persistNow, 600); }
    function persistNow() {
      persistTimer = null;
      const has = Object.keys(S.sources || {}).length > 0;
      return Promise.resolve(store.set("session", { v: 1, state: S, view: { pps: view.pps, t0: view.t0 }, playPos })).then((r) => {
        if (alive) fr.status(!has ? "" : r === false ? "error" : "saved");
        return r;
      }, () => { if (alive) fr.status("error"); return false; });
    }
    async function restore() {
      const sess = await store.get("session");
      if (!sess || !sess.state || !alive) return false;
      const st = sess.state;
      const ids = Object.keys(st.sources || {});
      if (!ids.length) return false;
      SR = st.rate === 44100 ? 44100 : DEFAULT_SR;
      setBusy("Restoring your last session…");
      const lost = [];
      for (const id of ids) {
        const rec = await store.get(`src:${id}`);
        try {
          if (!rec || !rec.bytes) throw new Error("missing");
          const buf = await browserDecode(rec.bytes);
          buffers.set(id, buf); peaksOf.set(id, buildPeaks(buf)); srcBlobs.set(id, rec);
          st.sources[id].frames = buf.length; st.sources[id].ch = buf.numberOfChannels;
        } catch { lost.push(st.sources[id].name || id); delete st.sources[id]; }
      }
      for (const t of st.tracks) t.clips = t.clips.filter((c) => st.sources[c.src]);
      if (!alive) return false;
      S = st;
      S.rate = SR;
      if (!Array.isArray(S.markers)) S.markers = [];
      if (sess.view) { view.pps = clamp(sess.view.pps || 80, MIN_PPS, MAX_PPS); view.t0 = Math.max(0, sess.view.t0 || 0); }
      playPos = Math.max(0, sess.playPos || 0);
      setBusy(null);
      if (lost.length) toast(`Could not restore ${lost.join(", ")}. The rest is back.`);
      else if (hasClips()) toast("Restored your last session. Use New to start over.");
      return hasClips();
    }
    function newProject(ask) {
      const go = () => {
        stopNodes(); playing = false; stopGrain();
        S = newState();
        buffers.clear(); peaksOf.clear(); srcBlobs.clear(); reversedCache.clear(); gateCache.clear(); stretchCache.clear(); for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } } stretchJobs.clear(); refreshPrep();
        undoStack.length = 0; redoStack.length = 0; lastKey = null;
        sel.clips.clear(); sel.track = null; sel.range = null; sel.marker = null; clipboard = null;
        playPos = 0; view.t0 = 0; view.pps = 80;
        store.clear();
        changed("structure"); renderInspector(true); refreshTransport();
        toast("Started a new project.");
      };
      if (!ask || !hasClips()) { go(); return; }
      const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "Start new project" });
      const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" },
        el("p", { text: "This clears the project and the saved session in this browser. Export first if you want to keep the result." }),
        el("div", { class: "ed-audio-dlg__f" }, el("button", { type: "button", class: "ed-audio-btn", text: "Keep editing", onClick: () => d.close() }), ok));
      const d = makeDlg("Start a new project?", form);
      let yes = false;
      form.addEventListener("submit", () => { yes = true; });
      d.addEventListener("close", () => { d.remove(); if (yes) go(); });
      openDlg(d);
    }

    /* ---------------------------------------------------------- export */
    let mp3Ok = false; // set when the engine manifest lists audio.encode.mp3
    const FORMATS = [
      { id: "wav", label: "WAV", ext: "wav", mime: "audio/wav" },
      { id: "mp3", label: "MP3", ext: "mp3", mime: "audio/mpeg", needs: "mp3" },
      { id: "flac", label: "FLAC", ext: "flac", mime: "audio/flac" },
      { id: "opus", label: "Opus", ext: "opus", mime: "audio/ogg; codecs=opus" },
      { id: "ogg", label: "Ogg Vorbis", ext: "ogg", mime: "audio/ogg" },
    ];
    const RATES = { wav: [48000, 44100, 32000, 22050, 16000], mp3: [48000, 44100, 32000, 22050, 16000], flac: [48000, 44100, 32000, 22050, 16000], opus: [48000, 24000, 16000], ogg: [48000, 44100, 32000, 22050] };
    const EXP_KEY = "oxi-audio-export";
    const EXP = Object.assign({ fmt: "wav", scope: "all", ch: 0, rate: 0, bits: 16, bitrate: 128, mp3rate: 192, quality: 5, norm: false, target: -16 }, (() => { try { return JSON.parse(localStorage.getItem(EXP_KEY) || "{}"); } catch { return {}; } })());
    let exporting = null;
    const expUi = {};
    function buildExportDialog() {
      const segFmt = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "Format" },
        FORMATS.map((f) => el("button", { type: "button", "data-v": f.id, text: f.label, hidden: f.needs === "mp3" && !mp3Ok, onClick: () => { EXP.fmt = f.id; if (EXP.rate && !RATES[f.id].includes(EXP.rate)) EXP.rate = 0; expRefresh(); } })));
      const segScope = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "What to export" },
        el("button", { type: "button", "data-v": "all", onClick: () => { EXP.scope = "all"; expRefresh(); } }),
        el("button", { type: "button", "data-v": "sel", onClick: () => { EXP.scope = "sel"; expRefresh(); } }));
      const segCh = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "Channels" },
        el("button", { type: "button", "data-v": "0", text: "Auto", title: "Mono when every source is mono and nothing is panned, otherwise stereo", onClick: () => { EXP.ch = 0; expRefresh(); } }),
        el("button", { type: "button", "data-v": "2", text: "Stereo", onClick: () => { EXP.ch = 2; expRefresh(); } }),
        el("button", { type: "button", "data-v": "1", text: "Mono", onClick: () => { EXP.ch = 1; expRefresh(); } }));
      const sel2 = (label, id, onChange) => { const s = el("select", { class: "ed-audio-in", "aria-label": label, id: `ed-audio-${id}` }); s.addEventListener("change", () => onChange(s.value)); return s; };
      const rate = sel2("Sample rate", "rate", (v) => { EXP.rate = Number(v); expRefresh(); });
      const bits = sel2("Bit depth", "bits", (v) => { EXP.bits = Number(v); expRefresh(); });
      const br = sel2("Opus bitrate", "br", (v) => { EXP.bitrate = Number(v); expRefresh(); });
      const mbr = sel2("MP3 bitrate", "mbr", (v) => { EXP.mp3rate = Number(v); expRefresh(); });
      const ql = sel2("Vorbis quality", "ql", (v) => { EXP.quality = Number(v); expRefresh(); });
      const norm = el("input", { type: "checkbox", "aria-label": "Normalize loudness" });
      norm.addEventListener("change", () => { EXP.norm = norm.checked; expRefresh(); });
      const target = sel2("Loudness target", "tg", (v) => { EXP.target = Number(v); expRefresh(); });
      for (const [v, t] of [[-14, "−14 LUFS (streaming)"], [-16, "−16 LUFS (podcasts)"], [-18, "−18 LUFS"], [-23, "−23 LUFS (broadcast)"]]) target.append(el("option", { value: String(v), text: t }));
      const info = el("p", { class: "ed-audio-exp-info" });
      const note = el("p", { class: "ed-audio-note" });
      const msg = el("p", { class: "ed-audio-note ed-audio-exp-msg", role: "status", hidden: true });
      const bar = el("progress", { class: "ed-audio-prog", max: "100", "aria-label": "Export progress" });
      const status = el("p", { class: "ed-audio-exp-status", role: "status" });
      const cancelRun = el("button", { type: "button", class: "ed-audio-btn", text: "Cancel export", onClick: cancelExport });
      const progWrap = el("div", { class: "ed-audio-exp-prog", hidden: true }, bar, status, cancelRun);
      const go = el("button", { type: "button", class: "ed-audio-btn ed-audio-primary", onClick: runExport }, icon("download"), el("span", { text: "Export" }));
      const close = el("button", { type: "button", class: "ed-audio-btn", text: "Close", onClick: () => { if (exporting) cancelExport(); dlg.close(); } });
      const fld = (label, ...c) => el("div", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: label })), ...c);
      const form = el("div", { class: "ed-audio-dlg__b ed-audio-exp" },
        fld("Format", segFmt),
        (expUi.mp3Note = el("p", { class: "ed-audio-note ed-audio-mp3", text: "MP3 is not offered: the engine has no MP3 encoder yet. Use FLAC for lossless, Opus or Ogg Vorbis for small files, WAV for the widest support." })),
        fld("Export", segScope),
        el("div", { class: "ed-audio-two" }, fld("Channels", segCh), fld("Sample rate", rate)),
        el("div", { class: "ed-audio-two" },
          (expUi.bitsF = fld("Bit depth", bits)), (expUi.brF = fld("Bitrate", br)), (expUi.mbrF = fld("Bitrate", mbr)), (expUi.qlF = fld("Quality", ql))),
        el("label", { class: "ed-audio-chk" }, norm, el("span", {}, "Normalize loudness", el("small", { text: "Measures the mix (ITU-R BS.1770) and sets it to the target, keeping peaks under −1 dBFS." }))),
        (expUi.tgF = fld("Target", target)),
        info, note, msg, progWrap,
        el("div", { class: "ed-audio-dlg__f" }, close, go));
      const dlg = makeDlg("Export", form);
      Object.assign(expUi, { dlg, segFmt, segScope, segCh, rate, bits, br, mbr, ql, norm, target, info, note, msg, bar, status, progWrap, go, close, cancelRun });
      dlg.addEventListener("close", () => { if (exporting) cancelExport(); try { localStorage.setItem(EXP_KEY, JSON.stringify(EXP)); } catch { /* storage blocked */ } });
      return dlg;
    }
    /** True when every source is mono and no track is panned: the mix is then one channel wide. */
    const autoMono = () => {
      const used = new Set();
      for (const t of S.tracks) for (const c of t.clips) { used.add(c.src); if (t.pan) return false; }
      if (!used.size) return false;
      for (const id of used) { const b = buffers.get(id); if (!b || b.numberOfChannels !== 1) return false; }
      return true;
    };
    const outChannels = () => (EXP.ch === 1 || EXP.ch === 2 ? EXP.ch : autoMono() ? 1 : 2);
    const exportScope = () => (EXP.scope === "sel" && rangeOk() ? { from: sel.range.a, to: sel.range.b } : { from: 0, to: projectDur() });
    function expRefresh() {
      const u = expUi;
      if (!u.dlg) return;
      if (EXP.scope === "sel" && !rangeOk()) EXP.scope = "all";
      if (EXP.fmt === "mp3" && !mp3Ok) EXP.fmt = "wav";
      for (const b of u.segFmt.children) { b.setAttribute("aria-pressed", String(b.dataset.v === EXP.fmt)); if (b.dataset.v === "mp3") b.hidden = !mp3Ok; }
      u.mp3Note.hidden = mp3Ok;
      const [bAll, bSel] = u.segScope.children;
      bAll.textContent = `Whole project (${fmtDur(projectDur())})`;
      bSel.textContent = rangeOk() ? `Selection (${fmtDur(sel.range.b - sel.range.a)})` : "Selection (none)";
      bSel.disabled = !rangeOk();
      for (const b of u.segScope.children) b.setAttribute("aria-pressed", String(b.dataset.v === EXP.scope));
      for (const b of u.segCh.children) b.setAttribute("aria-pressed", String(b.dataset.v === String(EXP.ch)));
      u.segCh.firstChild.textContent = `Auto (${autoMono() ? "mono" : "stereo"})`;
      u.rate.replaceChildren(el("option", { value: "0", text: `Project (${SR / 1000} kHz)` }), ...RATES[EXP.fmt].map((r) => el("option", { value: String(r), text: `${r / 1000} kHz` })));
      if (EXP.rate && !RATES[EXP.fmt].includes(EXP.rate)) EXP.rate = 0;
      u.rate.value = String(EXP.rate);
      const isPcm = EXP.fmt === "wav" || EXP.fmt === "flac";
      u.bitsF.hidden = !isPcm;
      const bitChoices = EXP.fmt === "wav" ? [[16, "16-bit"], [24, "24-bit"], [32, "32-bit float"]] : [[16, "16-bit"], [24, "24-bit"]];
      if (!bitChoices.some(([v]) => v === EXP.bits)) EXP.bits = 16;
      u.bits.replaceChildren(...bitChoices.map(([v, t]) => el("option", { value: String(v), text: t })));
      u.bits.value = String(EXP.bits);
      u.brF.hidden = EXP.fmt !== "opus";
      u.br.replaceChildren(...[64, 96, 128, 160, 192, 256].map((v) => el("option", { value: String(v), text: `${v} kbps` })));
      u.br.value = String(EXP.bitrate);
      u.mbrF.hidden = EXP.fmt !== "mp3";
      u.mbr.replaceChildren(...[128, 192, 256, 320].map((v) => el("option", { value: String(v), text: `${v} kbps` })));
      u.mbr.value = String(EXP.mp3rate);
      u.qlF.hidden = EXP.fmt !== "ogg";
      u.ql.replaceChildren(...[[3, "3 (about 110 kbps)"], [4, "4 (about 130 kbps)"], [5, "5 (about 160 kbps)"], [6, "6 (about 190 kbps)"], [8, "8 (about 256 kbps)"]].map(([v, t]) => el("option", { value: String(v), text: t })));
      u.ql.value = String(EXP.quality);
      u.norm.checked = EXP.norm;
      u.tgF.hidden = !EXP.norm;
      u.target.value = String(EXP.target);
      const { from, to } = exportScope();
      const dur = Math.max(0, to - from);
      let bytes;
      const nch = outChannels(), orate = EXP.rate || SR;
      if (EXP.fmt === "wav") bytes = dur * orate * nch * (EXP.bits / 8);
      else if (EXP.fmt === "flac") bytes = dur * orate * nch * (EXP.bits / 8) * 0.55;
      else if (EXP.fmt === "mp3") bytes = (dur * EXP.mp3rate * 1000) / 8;
      else if (EXP.fmt === "opus") bytes = (dur * EXP.bitrate * 1000) / 8 * (nch === 1 ? 0.6 : 1);
      else bytes = (dur * ({ 3: 110, 4: 130, 5: 160, 6: 190, 8: 256 }[EXP.quality] || 160) * 1000) / 8 * (nch === 1 ? 0.6 : 1);
      u.info.textContent = `${fmtDur(dur)} · about ${fmtBytes(Math.round(bytes))}${EXP.fmt === "wav" ? "" : " (an estimate)"}`;
      u.note.textContent = EXP.fmt === "wav" ? "WAV is written in this tab." : `${FORMATS.find((f) => f.id === EXP.fmt).label} is encoded by the Rust engine${window.OXI_WASM_BRIDGE ? "" : " (not available on this page)"}. The first time loads the audio module (about 6 MB).`;
      u.go.disabled = !!exporting || dur < 0.01;
    }
    /** MP3 is offered only when the engine's manifest lists an encoder for it. */
    async function detectMp3() {
      try {
        const bridge = window.OXI_WASM_BRIDGE;
        if (!bridge) return;
        const man = await bridge.loadManifest();
        const ok = (man.modules || []).some((m) => (m.writes || []).includes("mp3") && (m.tools || []).includes("audio.encode.mp3"));
        if (ok !== mp3Ok) { mp3Ok = ok; if (expUi.dlg) expRefresh(); }
      } catch { /* manifest not reachable: no MP3 */ }
    }
    function openExport() {
      if (!hasClips()) { toast("Nothing to export yet. Add some audio first."); return; }
      if (exporting) { openDlg(expUi.dlg); return; }
      detectMp3();
      if (!expUi.dlg) buildExportDialog();
      if (rangeOk()) EXP.scope = "sel"; else EXP.scope = "all";
      expUi.progWrap.hidden = true; expUi.msg.hidden = true;
      expRefresh();
      openDlg(expUi.dlg);
    }
    let exportCancelled = false;
    function cancelExport() {
      if (!exporting) return;
      exportCancelled = true;
      for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } }
      stretchJobs.clear(); refreshPrep();
      if (engineHandle) { try { engineHandle.cancel(); } catch { /* done */ } }
      if (exporting.rejectRender) exporting.rejectRender(new Error("cancelled"));
    }
    /** Render the project (or the selection) with the same graph the preview uses. */
    async function renderMix({ from, to, channels, sr, onProgress, master = true }) {
      const frames = Math.max(1, Math.ceil((to - from) * sr));
      const oc = new OfflineAudioContext(channels, frames, sr);
      const mg = oc.createGain();
      mg.gain.value = master ? dbToLin(S.masterDb) : 1;
      mg.connect(oc.destination);
      buildGraph(oc, mg, { from, to, base: 0, skipSilent: true });
      let rej;
      const cancelP = new Promise((_, r) => { rej = r; });
      if (exporting) exporting.rejectRender = rej;
      const chunk = Math.max(128, Math.ceil((sr * 3) / 128) * 128);
      for (let f = chunk; onProgress && f < frames - 128; f += chunk) {
        oc.suspend(f / sr).then(() => { if (exportCancelled) return; onProgress(f / frames); oc.resume(); }).catch(() => {});
      }
      const out = await Promise.race([oc.startRendering(), cancelP]);
      return out;
    }
    async function runExport() {
      if (exporting) return;
      const u = expUi;
      const fmt = FORMATS.find((f) => f.id === EXP.fmt);
      const { from, to } = exportScope();
      if (to - from < 0.01) return;
      exportCancelled = false;
      exporting = {};
      pause();
      u.progWrap.hidden = false; u.go.disabled = true; u.msg.hidden = true; u.msg.classList.remove("is-err");
      u.cancelRun.disabled = false;
      const setProg = (pct, text) => { u.bar.value = pct; u.status.textContent = text; };
      const viaEngine = fmt.id !== "wav";
      const t0 = performance.now();
      try {
        const nch = outChannels(), orate = EXP.rate || SR;
        if (S.tracks.some((t) => t.clips.some((c) => needsStretch(c) && clipEnd(c) > from && c.start < to && !stretchCache.has(stretchKey(c))))) {
          setProg(0, "Preparing time-stretched clips…");
          await ensureStretched(from, to);
          if (exportCancelled) throw new Error("cancelled");
        }
        setProg(0, "Rendering the mix…");
        const rendered = await renderMix({ from, to, channels: nch, sr: orate, onProgress: (p) => setProg(Math.round(p * (viaEngine ? 55 : 80)), `Rendering the mix… ${Math.round(p * 100)}%`) });
        if (exportCancelled) throw new Error("cancelled");
        const chans = [];
        for (let c = 0; c < rendered.numberOfChannels; c++) chans.push(rendered.getChannelData(c));
        let loudNote = "";
        if (EXP.norm) {
          setProg(viaEngine ? 58 : 82, "Measuring loudness…");
          await new Promise((r) => setTimeout(r, 0));
          const lufs = measureLufs(chans, orate);
          if (!isFinite(lufs)) loudNote = "Too quiet or too short to measure, so the level was left as it is.";
          else {
            let pk = 0;
            for (const d of chans) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; }
            let gainDb = EXP.target - lufs;
            const maxDb = linToDb(dbToLin(-1) / Math.max(pk, 1e-9));
            let limited = false;
            if (gainDb > maxDb) { gainDb = maxDb; limited = true; }
            const k = dbToLin(gainDb);
            for (const d of chans) for (let i = 0; i < d.length; i++) d[i] *= k;
            loudNote = `Loudness ${lufs.toFixed(1)} → ${(lufs + gainDb).toFixed(1)} LUFS${limited ? " (limited by the −1 dBFS peak ceiling)" : ""}.`;
          }
        }
        if (exportCancelled) throw new Error("cancelled");
        const bits = fmt.id === "wav" || fmt.id === "flac" ? EXP.bits : 16;
        setProg(viaEngine ? 62 : 90, "Writing the file…");
        await new Promise((r) => setTimeout(r, 0));
        const wav = encodeWav(chans, orate, bits);
        let outBytes = wav, outName = `${(S.name || "audio").replace(/[\\/:*?"<>|]+/g, "-").trim() || "audio"}.${fmt.ext}`;
        if (viaEngine) {
          setProg(65, `Loading the engine to encode ${fmt.label}…`);
          const job = fmt.id === "flac" ? { format: "flac" }
            : fmt.id === "mp3" ? { pipeline: { steps: [{ tool: "audio.encode.mp3", opts: { bitrate: EXP.mp3rate } }] } }
              : fmt.id === "opus" ? { pipeline: { steps: [{ tool: "audio.encode.opus", opts: { bitrate: EXP.bitrate } }] } }
                : { pipeline: { steps: [{ tool: "audio.encode.ogg", opts: { quality: EXP.quality } }] } };
          const out = await engineRun(job, "mix.wav", wav, {
            inFmt: "wav", outFmt: fmt.id, tools: fmt.id === "mp3" ? ["audio.encode.mp3"] : undefined,
            onEvent: (ev) => { if (ev && ev.event === "progress" && Number(ev.total)) setProg(70 + Math.round((Number(ev.done) / Number(ev.total)) * 28), `Encoding ${fmt.label}…`); else if (ev && ev.event === "started") setProg(70, `Encoding ${fmt.label}…`); },
          });
          outBytes = out.data;
        }
        const blob = new Blob([outBytes], { type: fmt.mime });
        setProg(100, "Done.");
        u.progWrap.hidden = true;
        const meta = `${fmtDur(to - from)} · ${fmtBytes(blob.size)} · ${nch === 1 ? "mono" : "stereo"} · ${orate / 1000} kHz`;
        lastExport = { blob, name: outName, mime: fmt.mime, meta, note: loudNote };
        // One action: Export makes the file and saves it, like the image, video and PDF editors.
        ctx.download(blob, outName, fmt.mime);
        toast(`Exported ${outName} · ${fmtBytes(blob.size)}${loudNote ? `. ${loudNote}` : ""}`);
        announce("Export ready. The file was downloaded.");
        u.dlg.close();
      } catch (e) {
        u.progWrap.hidden = true;
        u.msg.hidden = false;
        if (exportCancelled || (e && (e.message === "cancelled" || e.code === "E-CANCELLED"))) { u.msg.textContent = "Export cancelled. Nothing was saved."; }
        else { u.msg.textContent = `The export failed: ${e && e.message ? e.message : e}`; u.msg.classList.add("is-err"); }
      } finally {
        exporting = null; exportCancelled = false; engineHandle = null;
        expRefresh();
      }
    }
    let lastExport = null;

    /* ---------------------------------------------------------- start */
    detectMp3();
    readColors();
    onResize();
    syncRows();
    refreshTransport();
    refreshInfo();
    renderInspector(true);
    (async () => {
      if (ctx.file) {
        await store.clear();
        await importFiles([ctx.file]);
      } else if (await restore()) {
        changed("structure");
        renderInspector(true);
        fitView();
      }
      setBusy(null);
      refreshInfo();
    })();
    // A small handle for tests and tools: reads only.
    mount.oxiAudio = {
      get state() { return JSON.parse(snap()); },
      get position() { return getPos(); },
      get playing() { return playing; },
      get selection() { return { clips: [...sel.clips], track: sel.track, range: sel.range && { ...sel.range } }; },
      get view() { return { ...view, laneW }; },
      get lastExport() { return lastExport; },
      get undoDepth() { return undoStack.length; },
      peak(srcId, t0, t1) { const o = [0, 0]; const pk = peaksOf.get(srcId); if (pk) peakRange(pk, t0 * SR, t1 * SR, o); return o; },
      importFiles,
      get rate() { return SR; },
      get shuttle() { return shuttle ? { rate: shuttle.rate, a: shuttle.a, b: shuttle.b } : null; },
      get mp3() { return mp3Ok; },
      /** The pitch-preserved buffer the preview plays for a clip (first channel), or null while it is being prepared. */
      stretched(clipId, full) {
        const f = findClip(clipId);
        if (!f) return null;
        const b = stretchCache.get(stretchKey(f.clip));
        return b ? { sr: b.sampleRate, ch: b.numberOfChannels, length: b.length, data: full ? f32b64(b.getChannelData(0)) : null } : null;
      },
    };

    return function cleanup() {
      alive = false;
      if (persistTimer) { clearTimeout(persistTimer); persistNow(); }
      try { stopNodes(); stopGrain(); } catch { /* closing */ }
      if (exporting) cancelExport();
      if (ac) { try { ac.close(); } catch { /* closed */ } }
      if (rafId) cancelAnimationFrame(rafId);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* gone */ } }
      try { delete mount.oxiAudio; } catch { /* readonly */ }
      root.remove();
    };
  }

  EDITORS.audio = (mount, ctx) => create(mount, ctx);
})();
