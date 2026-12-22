/* Oxibench video editor · the project model, the frame compositor and the audio mix.
 * Preview (live canvas + AudioContext) and export (OffscreenCanvas + OfflineAudioContext)
 * both call renderFrame() and scheduleAudio(), so what you see is what you export. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  /* ------------------------------------------------------------ model */
  const ASPECTS = { "16:9": [16, 9], "9:16": [9, 16], "1:1": [1, 1], "4:5": [4, 5], "4:3": [4, 3] };
  const RESOLUTIONS = [480, 720, 1080, 1440, 2160];
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  /** Output size: `res` is the short side. */
  function dims(settings, res) {
    const [a, b] = ASPECTS[settings.aspect] || ASPECTS["16:9"];
    const short = res || settings.res || 1080;
    return a >= b ? { W: even((short * a) / b), H: even(short) } : { W: even(short), H: even((short * b) / a) };
  }
  const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  function newProject() {
    return {
      v: 1,
      name: "Untitled project",
      settings: { aspect: "16:9", res: 1080, fps: 30, bg: "#000000" },
      media: [],
      tracks: [
        { id: "ov1", kind: "overlay", name: "Overlay 1", volume: 1, muted: false, hidden: false },
        { id: "main", kind: "main", name: "Main", volume: 1, muted: false, hidden: false },
        { id: "au1", kind: "audio", name: "Audio 1", volume: 1, muted: false, hidden: false },
      ],
      clips: [],
      markers: [],
      loop: null,
      duck: { on: false, level: 0.3 },
    };
  }
  const CLIP_DEFAULTS = {
    in: 0, out: 3, start: 0, speed: 1, keepPitch: true, volume: 1, muted: false, detached: false,
    afadeIn: 0, afadeOut: 0, vfadeIn: 0, vfadeOut: 0,
    fit: "fit", x: 0, y: 0, scale: 1, rotate: 0, flipH: false, flipV: false,
    crop: { l: 0, t: 0, r: 0, b: 0 }, brightness: 1, contrast: 1, saturation: 1, opacity: 1,
    trans: null, text: null,
    // Pro features. reverse: play the source backwards. ramp: a speed-ramp preset (RAMPS).
    // freeze: a still of the source at this time (in/out then only set the length).
    // kf: keyframes { x|y|scale|opacity|volume: [{ t (clip seconds), v, e (EASES key) }] }.
    // key: chroma key { on, color, sim, smooth, spill }. temp/tint: -1..1. look: LOOKS key.
    // role "voice": this sound ducks the music. caption: a subtitle cue (text clips).
    reverse: false, ramp: null, kf: null, key: null, temp: 0, tint: 0, look: "none", role: null,
    // bgBlur: a main-track clip that fits inside the frame fills the bars with a blurred copy of itself.
    bgBlur: false, motion: null,
    // box: split-screen cell { x, y, w, h, r } in frame fractions (LAYOUTS), or null for the whole frame.
    box: null,
    // curves: { m|r|g|b: [[x, y], …] } (video-grade.js). lut: { id (project.luts), mix 0..1 }.
    curves: null, lut: null,
    // stab: stabilise { on, strength 0..1 } (the motion is measured per media, stabTracks).
    stab: null,
  };
  const TEXT_DEFAULTS = {
    content: "Your title", font: "sans", size: 96, weight: 700, italic: false, color: "#ffffff",
    bg: false, bgColor: "#000000", bgOpacity: 0.6, outline: false, outlineColor: "#000000", outlineWidth: 4,
    shadow: true, align: "center", x: 0, y: 0, animIn: "fade", animOut: "fade", animDur: 0.4,
  };
  /**
   * Intro and outro title templates: several text layers that come in one after another (at = seconds after the
   * template starts). Intros go in at the playhead; outros end where the video ends.
   */
  const TITLE_TEMPLATES = {
    bigintro: { name: "Big intro", kind: "intro", len: 4, layers: [
      { at: 0, dur: 4, t: { content: "YOUR TITLE", font: "condensed", size: 170, weight: 800, y: -0.05, animIn: "zoom", animOut: "fade", animDur: 0.5 } },
      { at: 0.45, dur: 3.55, t: { content: "A short line about the video", size: 50, weight: 600, color: "#ffd60a", y: 0.13, animIn: "slide", animOut: "fade" } },
    ] },
    welcome: { name: "Welcome", kind: "intro", len: 3.5, layers: [
      { at: 0, dur: 3.5, t: { content: "WELCOME TO", size: 44, weight: 700, color: "#e5e7eb", y: -0.14, animIn: "fade", animOut: "fade" } },
      { at: 0.3, dur: 3.2, t: { content: "My Channel", font: "rounded", size: 140, weight: 800, y: 0.0, animIn: "pop", animOut: "fade" } },
      { at: 0.8, dur: 2.7, t: { content: "new videos every week", size: 42, weight: 700, color: "#111111", bg: true, bgColor: "#ffd60a", bgOpacity: 1, shadow: false, y: 0.16, animIn: "slide", animOut: "fade" } },
    ] },
    chapter: { name: "Chapter", kind: "intro", len: 3, layers: [
      { at: 0, dur: 3, t: { content: "CHAPTER 01", font: "condensed", size: 64, weight: 800, color: "#ffd60a", y: -0.09, animIn: "slide", animOut: "fade" } },
      { at: 0.35, dur: 2.65, t: { content: "The beginning", font: "serif", size: 110, weight: 700, y: 0.03, animIn: "type", animOut: "fade", animDur: 0.8 } },
    ] },
    thanks: { name: "Thanks for watching", kind: "outro", len: 4, layers: [
      { at: 0, dur: 4, t: { content: "Thanks for watching", size: 110, weight: 800, y: -0.12, animIn: "pop", animOut: "fade" } },
      { at: 0.6, dur: 3.4, t: { content: "SUBSCRIBE", size: 56, weight: 800, bg: true, bgColor: "#e11d2e", bgOpacity: 1, shadow: false, y: 0.05, animIn: "pop", animOut: "fade" } },
      { at: 1.1, dur: 2.9, t: { content: "@yourname", size: 46, weight: 600, color: "#d1d5db", y: 0.2, animIn: "fade", animOut: "fade" } },
    ] },
    credits: { name: "Credits", kind: "outro", len: 5, layers: [
      { at: 0, dur: 5, t: { content: "Made by", size: 40, weight: 500, color: "#cbd5e1", y: -0.18, animIn: "fade", animOut: "fade" } },
      { at: 0.25, dur: 4.75, t: { content: "Your Name", font: "serif", size: 96, weight: 700, y: -0.07, animIn: "fade", animOut: "fade" } },
      { at: 0.9, dur: 4.1, t: { content: "Music: Artist – Track\nFilmed on a phone", size: 38, weight: 500, color: "#cbd5e1", y: 0.13, animIn: "slide", animOut: "fade" } },
    ] },
  };
  const FONTS = {
    sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    serif: 'Georgia, "Times New Roman", Times, serif',
    mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    rounded: 'ui-rounded, "Arial Rounded MT Bold", "Nunito", system-ui, sans-serif',
    condensed: 'Impact, "Arial Narrow", "Helvetica Neue Condensed", sans-serif',
    hand: '"Marker Felt", "Comic Sans MS", "Segoe Print", cursive',
  };
  /* ------------------------------------------------------------ time mapping: speed, ramps, reverse, freeze */
  /** Speed-ramp shapes: speed multipliers over the clip's own (output) time u in [0, 1], piecewise linear. */
  const RAMPS = {
    montage: { name: "Montage", pts: [[0, 1], [0.2, 1], [0.32, 3], [0.5, 3], [0.62, 0.5], [0.85, 0.5], [1, 1]] },
    hero: { name: "Hero", pts: [[0, 2], [0.3, 2], [0.4, 0.3], [0.65, 0.3], [0.75, 2], [1, 2]] },
    bullet: { name: "Bullet", pts: [[0, 2.5], [0.3, 2.5], [0.38, 0.25], [0.7, 0.25], [0.78, 2.5], [1, 2.5]] },
    flashin: { name: "Flash in", pts: [[0, 3], [0.35, 3], [0.6, 1], [1, 1]] },
    flashout: { name: "Flash out", pts: [[0, 1], [0.4, 1], [0.65, 3], [1, 3]] },
    slowdown: { name: "Slow down", pts: [[0, 1.5], [1, 0.4]] },
  };
  const rampOf = (c) => (c && c.ramp && RAMPS[c.ramp] ? RAMPS[c.ramp].pts : null);
  /** Integral of a ramp shape from 0 to u. */
  function rampInt(pts, u) {
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const [u0, s0] = pts[i - 1], [u1, s1] = pts[i];
      if (u <= u0) break;
      const e = Math.min(u, u1), k = u1 > u0 ? (e - u0) / (u1 - u0) : 0;
      s += ((e - u0) * (s0 + (s0 + (s1 - s0) * k))) / 2;
    }
    return s;
  }
  function rampAt(pts, u) {
    if (u <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [u0, s0] = pts[i - 1], [u1, s1] = pts[i];
      if (u <= u1) return u1 > u0 ? s0 + ((s1 - s0) * (u - u0)) / (u1 - u0) : s1;
    }
    return pts[pts.length - 1][1];
  }
  const isFreeze = (c) => c && c.freeze !== undefined && c.freeze !== null;
  const clipDur = (c) => {
    if (isFreeze(c)) return Math.max(0, c.out - c.in);
    const pts = rampOf(c);
    return Math.max(0, (c.out - c.in) / ((c.speed || 1) * (pts ? rampInt(pts, 1) : 1)));
  };
  /** Source seconds played from the clip's start (forward distance into [in, out]) at clip time `local`. */
  function srcOffset(c, local) {
    const L = c.out - c.in;
    const pts = rampOf(c);
    if (!pts) return Math.max(0, Math.min(L, local * (c.speed || 1)));
    const d = clipDur(c) || 1;
    const u = Math.max(0, Math.min(1, local / d));
    return (L * rampInt(pts, u)) / rampInt(pts, 1);
  }
  /** Source time shown at clip time `local` (seconds into the clip). */
  function srcTime(c, local) {
    if (isFreeze(c)) return c.freeze;
    const off = srcOffset(c, local);
    return c.reverse ? c.out - off : c.in + off;
  }
  /** Source seconds per output second at clip time `local` (always positive). */
  function speedAt(c, local) {
    if (isFreeze(c)) return 0;
    const pts = rampOf(c);
    if (!pts) return c.speed || 1;
    const d = clipDur(c) || 1;
    return (c.speed || 1) * rampAt(pts, Math.max(0, Math.min(1, local / d)));
  }
  /** Average source seconds per output second (trimming). */
  const rateOf = (c) => { const d = clipDur(c); return isFreeze(c) || d <= 0 ? 1 : (c.out - c.in) / d; };

  /* ------------------------------------------------------------ keyframes */
  const KF_PROPS = ["x", "y", "scale", "opacity", "volume"];
  const EASES = {
    linear: (x) => x,
    in: (x) => x * x * x,
    out: (x) => 1 - (1 - x) ** 3,
    inout: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
    hold: () => 0,
    smooth: (x) => (1 - Math.cos(Math.PI * x)) / 2,
    // Overshoot: passes the target and settles back.
    back: (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; },
    elastic: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 2 ** (-10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
    bounce: (x) => {
      const n = 7.5625, d = 2.75;
      if (x < 1 / d) return n * x * x;
      if (x < 2 / d) { x -= 1.5 / d; return n * x * x + 0.75; }
      if (x < 2.5 / d) { x -= 2.25 / d; return n * x * x + 0.9375; }
      x -= 2.625 / d; return n * x * x + 0.984375;
    },
    // Custom: a CSS-style cubic Bézier kept on the keyframe (b: [x1, y1, x2, y2]); see easeOf.
    bez: (x) => x,
  };
  /** cubic-bezier(x1, y1, x2, y2) as a function of x in [0, 1] (Newton steps, then bisection). */
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = (t) => ((ax * t + bx) * t + cx) * t, Y = (t) => ((ay * t + by) * t + cy) * t, dX = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) {
        const e = X(t) - x;
        if (Math.abs(e) < 1e-7) return Y(t);
        const d = dX(t);
        if (Math.abs(d) < 1e-6) break;
        t -= e / d;
      }
      let lo = 0, hi = 1; t = x;
      for (let i = 0; i < 50; i++) { const v = X(t); if (Math.abs(v - x) < 1e-7) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
      return Y(t);
    };
  }
  /** The easing that leaves keyframe `k`. */
  const easeOf = (k) => (k && k.e === "bez" && Array.isArray(k.b) && k.b.length === 4 ? bezier(...k.b) : EASES[k && k.e] || EASES.linear);
  /** Bézier handles that look like each preset (a starting point for a custom curve). */
  const EASE_BEZ = { linear: [0, 0, 1, 1], in: [0.55, 0, 1, 0.45], out: [0, 0.55, 0.45, 1], inout: [0.65, 0, 0.35, 1], smooth: [0.37, 0, 0.63, 1], back: [0.34, 1.56, 0.64, 1] };
  const kfList = (c, prop) => (c && c.kf && Array.isArray(c.kf[prop]) && c.kf[prop].length ? c.kf[prop] : null);
  /** Value of a keyframed property at clip time `local`, or `base` when it has no keyframes. */
  function kfVal(c, prop, local, base) {
    const k = kfList(c, prop);
    if (!k) return base;
    if (local <= k[0].t) return k[0].v;
    const last = k[k.length - 1];
    if (local >= last.t) return last.v;
    for (let i = 0; i < k.length - 1; i++) {
      const a = k[i], b = k[i + 1];
      if (local >= a.t && local < b.t) {
        const f = easeOf(a);
        return a.v + (b.v - a.v) * f((local - a.t) / Math.max(1e-6, b.t - a.t));
      }
    }
    return last.v;
  }
  /** The static (unkeyed) value of a property. */
  function baseVal(c, prop) {
    if (c.type === "text" && c.text) {
      if (prop === "x") return c.text.x || 0;
      if (prop === "y") return c.text.y || 0;
    }
    if (prop === "scale") return c.type !== "text" && c.fit === "custom" ? c.scale || 1 : 1;
    if (prop === "opacity") return c.opacity ?? 1;
    if (prop === "volume") return c.volume ?? 1;
    return c[prop] || 0;
  }
  /** Effective value of a property at clip time `local`. */
  const animVal = (c, prop, local) => kfVal(c, prop, local, baseVal(c, prop));
  /** Every keyframe time of a clip (for the timeline diamonds). */
  function kfTimes(c) {
    const out = new Set();
    if (c && c.kf) for (const prop of KF_PROPS) for (const k of kfList(c, prop) || []) out.add(Math.round(k.t * 1000) / 1000);
    return [...out].sort((a, b) => a - b);
  }
  /** Set a keyframe of `prop` at clip time t (replace one within half a frame). */
  function setKf(c, prop, t, v, e) {
    c.kf = c.kf || {};
    const k = (c.kf[prop] = c.kf[prop] || []);
    const near = k.find((x) => Math.abs(x.t - t) < 1 / 120);
    if (near) { near.v = v; if (e) near.e = e; }
    else k.push({ t: Math.max(0, t), v, e: e || "linear" });
    k.sort((a, b) => a.t - b.t);
  }
  function delKf(c, prop, t) {
    const k = kfList(c, prop);
    if (!k) return;
    c.kf[prop] = k.filter((x) => Math.abs(x.t - t) >= 1 / 120);
    if (!c.kf[prop].length) delete c.kf[prop];
  }
  /** After splitting clip a at clip time `cut`: b gets the keyframes after the cut, both keep the value at the cut. */
  function splitKf(a, b, cut) {
    if (!a.kf) return;
    const kb = {};
    for (const prop of KF_PROPS) {
      const k = kfList(a, prop);
      if (!k) continue;
      const v = kfVal(a, prop, cut, 0);
      const left = k.filter((x) => x.t < cut - 1e-6);
      const right = k.filter((x) => x.t > cut + 1e-6).map((x) => ({ ...x, t: x.t - cut }));
      a.kf[prop] = [...left, { t: cut, v, e: "linear" }];
      const from = left.length ? left[left.length - 1] : k[0];
      kb[prop] = [{ t: 0, v, e: from.e || "linear", ...(from.b ? { b: from.b.slice() } : {}) }, ...right];
    }
    b.kf = kb;
  }
  const clipEnd = (c) => c.start + clipDur(c);
  const trackOf = (p, c) => p.tracks.find((t) => t.id === c.track);
  const mediaOf = (p, c) => (c.media ? p.media.find((m) => m.id === c.media) : null);

  /** Main track clips in order, packed end to end (transitions overlap). */
  function mainClips(p) {
    return p.clips.filter((c) => c.track === "main").sort((a, b) => a.start - b.start || a.order - b.order);
  }
  function transDur(prev, c) {
    if (!c.trans || !prev) return 0;
    return Math.max(0, Math.min(c.trans.dur || 0, clipDur(prev) / 2, clipDur(c) / 2));
  }
  function layout(p) {
    const main = mainClips(p);
    let t = 0;
    main.forEach((c, i) => {
      const prev = i ? main[i - 1] : null;
      c.order = i;
      c.start = Math.max(0, round6(t - transDur(prev, c)));
      t = clipEnd(c);
    });
    for (const c of p.clips) if (c.track !== "main" && c.start < 0) c.start = 0;
    return p;
  }
  const round6 = (n) => Math.round(n * 1e6) / 1e6;
  function duration(p) {
    let d = 0;
    for (const c of p.clips) d = Math.max(d, clipEnd(c));
    return d;
  }
  const isVisual = (c) => c.type === "video" || c.type === "image" || c.type === "text";

  /* ------------------------------------------------------------ easing */
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const easeOut = (x) => 1 - (1 - x) ** 3;
  const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; };

  /* ------------------------------------------------------------ colour looks and chroma key (processed in video-fx.js) */
  /** Looks: a 3×3 colour matrix (rows r, g, b), an offset and a lift (faded blacks), applied in linear 0..1 RGB. */
  const LOOKS = {
    none: { name: "None" },
    warm: { name: "Warm", m: [1.1, 0.02, 0, 0, 1.02, 0, 0, 0, 0.86], o: [0.02, 0.01, 0] },
    cool: { name: "Cool", m: [0.9, 0, 0, 0, 1, 0.02, 0, 0.02, 1.12], o: [0, 0.01, 0.03] },
    vintage: { name: "Vintage", m: [0.9, 0.12, 0.05, 0.07, 0.82, 0.08, 0.05, 0.1, 0.7], o: [0.04, 0.03, 0.02], lift: 0.06 },
    teal: { name: "Teal and orange", m: [1.15, -0.05, -0.05, -0.02, 1.05, 0.02, -0.12, 0.08, 1.1], o: [0, 0, 0] },
    vivid: { name: "Vivid", m: [1.35, -0.25, -0.1, -0.12, 1.3, -0.18, -0.1, -0.25, 1.35], o: [-0.01, -0.01, -0.01] },
    fade: { name: "Faded film", m: [0.86, 0.06, 0.04, 0.05, 0.88, 0.05, 0.04, 0.06, 0.86], o: [0, 0, 0], lift: 0.12 },
    bw: { name: "Black and white", m: [0.299, 0.587, 0.114, 0.299, 0.587, 0.114, 0.299, 0.587, 0.114], o: [0, 0, 0] },
    noir: { name: "Noir", m: [0.4, 0.75, 0.15, 0.4, 0.75, 0.15, 0.4, 0.75, 0.15], o: [-0.12, -0.12, -0.12] },
    sepia: { name: "Sepia", m: [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131], o: [0, 0, 0] },
  };
  /** Safari's canvas has no filters: there brightness, contrast and saturation go through video-fx.js instead of g.filter. */
  let ctxFilters = null;
  function canvasFilters(force) {
    if (force !== undefined) ctxFilters = force; // tests: false behaves like Safari, null asks the browser again
    if (ctxFilters === null) {
      try { ctxFilters = typeof (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas")).getContext("2d").filter === "string"; } catch { ctxFilters = false; }
    }
    return ctxFilters;
  }
  const needsFx = (c) => Boolean((c.key && c.key.on) || (c.temp || 0) !== 0 || (c.tint || 0) !== 0 || (c.look && c.look !== "none" && LOOKS[c.look])
    || (!canvasFilters() && filterOf(c) !== "none")
    || (c.curves && NS.hasCurves && NS.hasCurves(c.curves)) || (c.lut && c.lut.id && (c.lut.mix ?? 1) > 0));
  /** The full colour transform of a clip: matrix (row-major 3×3), offset, lift. Temperature and tint come first. */
  function gradeOf(c) {
    const look = LOOKS[c.look] || LOOKS.none;
    const T = clamp(c.temp || 0, -1, 1), N = clamp(c.tint || 0, -1, 1);
    const d = [1 + 0.22 * T, (1 + 0.04 * T) * (1 - 0.18 * N), 1 - 0.24 * T];
    const lm = look.m || [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const m = lm.map((v, i) => v * d[i % 3]);
    return { m, o: look.o || [0, 0, 0], lift: look.lift || 0 };
  }

  /* ------------------------------------------------------------ compositor */
  function filterOf(c) {
    const parts = [];
    if (c.brightness !== 1) parts.push(`brightness(${c.brightness})`);
    if (c.contrast !== 1) parts.push(`contrast(${c.contrast})`);
    if (c.saturation !== 1) parts.push(`saturate(${c.saturation})`);
    return parts.length ? parts.join(" ") : "none";
  }
  function fadeAlpha(c, local) {
    const d = clipDur(c);
    let a = 1;
    if (c.vfadeIn > 0) a = Math.min(a, clamp(local / c.vfadeIn, 0, 1));
    if (c.vfadeOut > 0) a = Math.min(a, clamp((d - local) / c.vfadeOut, 0, 1));
    return a;
  }

  /* ------------------------------------------------------------ stabilise */
  // Media id → { fps, x, y }: where the picture sits over time (video-transcode.js motionPath). Kept by the app.
  const stabTracks = new Map();
  const stabCache = new WeakMap();
  /** Least-squares line through a[i0..i1): [value at 0, slope]. */
  function lineFit(a, i0, i1) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let i = i0; i < i1; i++) { sx += i; sy += a[i]; sxx += i * i; sxy += i * a[i]; n++; }
    const den = n * sxx - sx * sx;
    const k = den > 1e-12 ? (n * sxy - sx * sy) / den : 0;
    return [(sy - k * sx) / Math.max(1, n), k];
  }
  /**
   * Gaussian smoothing. Past the ends the path goes on along a straight line fitted to the nearest 2 sigma, so a
   * steady pan stays a pan and the shake at the very first or last frame does not bend the path.
   */
  function gaussSmooth(a, sigma) {
    const n = a.length, r = Math.max(1, Math.ceil(sigma * 3)), wts = [];
    for (let k = -r; k <= r; k++) wts.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
    const m = Math.max(2, Math.min(n, Math.ceil(sigma * 2)));
    const [h0, k0] = lineFit(a, 0, m), [h1, k1] = lineFit(a, n - m, n);
    const at = (j) => (j < 0 ? h0 + k0 * j : j >= n ? h1 + k1 * j : a[j]);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, ws = 0;
      for (let k = -r; k <= r; k++) { const w = wts[k + r]; s += at(i + k) * w; ws += w; }
      out[i] = s / ws;
    }
    return out;
  }
  /** For a track and a smoothness 0..1: the shift that puts the picture on its smoothed path, and the zoom it needs. */
  function stabPlan(tr, strength) {
    let byS = stabCache.get(tr);
    if (!byS) stabCache.set(tr, (byS = new Map()));
    const key = Math.round(clamp(Number(strength) || 0, 0, 1) * 20);
    if (byS.has(key)) return byS.get(key);
    const n = tr.x.length, sigma = (0.2 + (key / 20) * 1.8) * tr.fps; // 0.2 s to 2 s
    const sx = gaussSmooth(tr.x, sigma), sy = gaussSmooth(tr.y, sigma);
    const cx = new Float64Array(n), cy = new Float64Array(n);
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { cx[i] = sx[i] - tr.x[i]; cy[i] = sy[i] - tr.y[i]; mx = Math.max(mx, Math.abs(cx[i])); my = Math.max(my, Math.abs(cy[i])); }
    // Zoom in just enough that the moved window stays inside the picture; at most 25 %.
    const z = Math.min(1.25, 1 / Math.max(0.6, 1 - 2 * Math.max(mx, my)));
    const lim = (1 - 1 / z) / 2;
    for (let i = 0; i < n; i++) { cx[i] = clamp(cx[i], -lim, lim); cy[i] = clamp(cy[i], -lim, lim); }
    const plan = { cx, cy, z, fps: tr.fps, n };
    byS.set(key, plan);
    return plan;
  }
  /** The stabilising shift (fractions of the picture) and zoom at source time ts, or null. */
  function stabAt(c, ts) {
    const tr = c.media ? stabTracks.get(c.media) : null;
    if (!tr || !tr.x || tr.x.length < 2) return null;
    const P = stabPlan(tr, c.stab.strength ?? 0.5);
    const u = clamp(ts * P.fps, 0, P.n - 1), i = Math.floor(u), f = u - i, j = Math.min(P.n - 1, i + 1);
    return { x: P.cx[i] + (P.cx[j] - P.cx[i]) * f, y: P.cy[i] + (P.cy[j] - P.cy[i]) * f, z: P.z };
  }

  /** Motion presets for pictures and clips: scale from s0 to s1 and offset (frame fractions) from x0,y0 to x1,y1. */
  const MOTIONS = {
    zoomin: { name: "Zoom in", s0: 1, s1: 1.18, x0: 0, x1: 0, y0: 0, y1: 0 },
    zoomout: { name: "Zoom out", s0: 1.18, s1: 1, x0: 0, x1: 0, y0: 0, y1: 0 },
    panleft: { name: "Pan left", s0: 1.16, s1: 1.16, x0: 0.06, x1: -0.06, y0: 0, y1: 0 },
    panright: { name: "Pan right", s0: 1.16, s1: 1.16, x0: -0.06, x1: 0.06, y0: 0, y1: 0 },
    panup: { name: "Pan up", s0: 1.16, s1: 1.16, x0: 0, x1: 0, y0: 0.06, y1: -0.06 },
    pandown: { name: "Pan down", s0: 1.16, s1: 1.16, x0: 0, x1: 0, y0: -0.06, y1: 0.06 },
  };
  /** Draw a picture clip. `src` = { img, w, h }; `local` = seconds into the clip (keyframes). Returns the drawn quad (for hit testing). */
  function drawVisual(g, c, src, W, H, alpha, xf, local = 0) {
    const crop = c.crop || CLIP_DEFAULTS.crop;
    let sx = clamp(crop.l, 0, 0.95) * src.w, sy = clamp(crop.t, 0, 0.95) * src.h;
    let sw = Math.max(1, src.w * (1 - clamp(crop.l, 0, 0.95) - clamp(crop.r, 0, 0.95)));
    let sh = Math.max(1, src.h * (1 - clamp(crop.t, 0, 0.95) - clamp(crop.b, 0, 0.95)));
    // Stabilise: a slightly smaller window of the picture that moves against the shake (same place on screen).
    const st = c.stab && c.stab.on && c.type === "video" ? stabAt(c, srcTime(c, local)) : null;
    if (st) {
      const nw = sw / st.z, nh = sh / st.z;
      sx = clamp(sx + (sw - nw) / 2 - st.x * src.w, sx, sx + sw - nw);
      sy = clamp(sy + (sh - nh) / 2 - st.y * src.h, sy, sy + sh - nh);
      sw = nw; sh = nh;
    }
    const rot = ((c.rotate || 0) * Math.PI) / 180;
    const quarter = Math.abs(Math.round((c.rotate || 0) / 90)) % 2 === 1;
    const bw = quarter ? sh : sw, bh = quarter ? sw : sh;
    // Split screen: the clip covers its cell (box, in frame fractions) and is cut to it; position keyframes
    // and motion move it inside the cell.
    const box = boxOf(c);
    const FW = box ? box.w * W : W, FH = box ? box.h * H : H;
    const ox = box ? box.x * W : 0, oy = box ? box.y * H : 0;
    let s;
    const kS = kfList(c, "scale") ? Math.max(0.01, kfVal(c, "scale", local, 1)) : null;
    if (box) s = Math.max(FW / bw, FH / bh) * (kS ?? (c.fit === "custom" ? Math.max(1, c.scale || 1) : 1));
    else if (c.fit === "fill") s = Math.max(W / bw, H / bh) * (kS ?? 1);
    else s = Math.min(W / bw, H / bh) * (kS ?? (c.fit === "custom" ? c.scale || 1 : 1));
    // Motion preset (Ken Burns): a slow zoom or pan over the clip's whole length, so it follows trims.
    let mx = 0, my = 0;
    const mo = c.motion && MOTIONS[c.motion];
    if (mo) {
      const d = clipDur(c) || 1, u = clamp(local / d, 0, 1), e = u * u * (3 - 2 * u);
      s *= mo.s0 + (mo.s1 - mo.s0) * e;
      mx = (mo.x0 + (mo.x1 - mo.x0) * e) * FW; my = (mo.y0 + (mo.y1 - mo.y0) * e) * FH;
    }
    const dw = sw * s, dh = sh * s;
    const cx = ox + FW / 2 + animVal(c, "x", local) * FW + mx + (xf ? xf.dx : 0), cy = oy + FH / 2 + animVal(c, "y", local) * FH + my + (xf ? xf.dy : 0);
    g.save();
    if (box) {
      g.beginPath();
      const r = Math.max(0, Math.min(FW, FH) * clamp(box.r || 0, 0, 0.5));
      if (r > 0 && g.roundRect) g.roundRect(ox + (xf ? xf.dx : 0), oy + (xf ? xf.dy : 0), FW, FH, r); else g.rect(ox + (xf ? xf.dx : 0), oy + (xf ? xf.dy : 0), FW, FH);
      g.clip();
    }
    g.globalAlpha = clamp(alpha * animVal(c, "opacity", local), 0, 1);
    g.translate(cx, cy);
    if (xf && xf.scale) g.scale(xf.scale, xf.scale);
    g.rotate(rot);
    g.scale(c.flipH ? -1 : 1, c.flipV ? -1 : 1);
    const f = filterOf(c);
    if (f !== "none" && canvasFilters()) g.filter = f;
    g.drawImage(src.img, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    g.restore();
    if (box) return quad(ox + FW / 2 + (xf ? xf.dx : 0), oy + FH / 2 + (xf ? xf.dy : 0), FW / 2, FH / 2, 0);
    const k = xf && xf.scale ? xf.scale : 1;
    return quad(cx, cy, (dw * k) / 2, (dh * k) / 2, rot);
  }
  /** A clip's split-screen cell { x, y, w, h, r } (fractions of the frame), or null for the whole frame. */
  function boxOf(c) {
    const b = c && c.box;
    if (!b || !(b.w > 0.01) || !(b.h > 0.01)) return null;
    return b;
  }
  /**
   * Split-screen layouts: cells in reading order. gap: space between cells (fraction of the short side).
   * Applied by app.applyLayout to the selected clips in track order (main first).
   */
  const LAYOUTS = {
    lr: { name: "Side by side", cells: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]] },
    tb: { name: "Top and bottom", cells: [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]] },
    three: { name: "Three across", cells: [[0, 0, 1 / 3, 1], [1 / 3, 0, 1 / 3, 1], [2 / 3, 0, 1 / 3, 1]] },
    big: { name: "One big, two small", cells: [[0, 0, 2 / 3, 1], [2 / 3, 0, 1 / 3, 0.5], [2 / 3, 0.5, 1 / 3, 0.5]] },
    grid: { name: "Grid of four", cells: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]] },
  };
  /** The cells of a layout for a W×H frame with a gap (fraction of the short side) and corner rounding r. */
  function layoutCells(key, W, H, gap = 0, r = 0) {
    const L = LAYOUTS[key];
    if (!L) return [];
    const gx = (gap * Math.min(W, H)) / W, gy = (gap * Math.min(W, H)) / H;
    return L.cells.map(([x, y, w, h]) => {
      const l = x > 1e-6 ? gx / 2 : gx, t = y > 1e-6 ? gy / 2 : gy, rr = x + w < 1 - 1e-6 ? gx / 2 : gx, bb = y + h < 1 - 1e-6 ? gy / 2 : gy;
      return gap > 0 ? { x: x + l, y: y + t, w: Math.max(0.02, w - l - rr), h: Math.max(0.02, h - t - bb), r } : { x, y, w, h, r };
    });
  }
  /** Blurred background fill (CapCut's "canvas blur"): the clip itself, cropped to fill the frame, softened and a
   *  little darker, under a clip that fits inside it. Drawn at 1/16 size with a small blur and scaled up, which is
   *  cheap enough for every preview frame and looks the same in the export. */
  let blurCv = null;
  function drawBlurBg(g, c, src, W, H, alpha) {
    const sw = Math.max(8, Math.round(W / 16)), sh = Math.max(8, Math.round(H / 16));
    if (!blurCv) blurCv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(sw, sh) : document.createElement("canvas");
    if (blurCv.width !== sw || blurCv.height !== sh) { blurCv.width = sw; blurCv.height = sh; }
    const bg = blurCv.getContext("2d");
    const crop = c.crop || CLIP_DEFAULTS.crop;
    const cx0 = clamp(crop.l, 0, 0.95) * src.w, cy0 = clamp(crop.t, 0, 0.95) * src.h;
    const cw = Math.max(1, src.w * (1 - clamp(crop.l, 0, 0.95) - clamp(crop.r, 0, 0.95))), ch = Math.max(1, src.h * (1 - clamp(crop.t, 0, 0.95) - clamp(crop.b, 0, 0.95)));
    const quarter = Math.abs(Math.round((c.rotate || 0) / 90)) % 2 === 1;
    const bw = quarter ? ch : cw, bh = quarter ? cw : ch;
    const s = Math.max(sw / bw, sh / bh) * 1.08;
    bg.setTransform(1, 0, 0, 1, 0, 0);
    bg.clearRect(0, 0, sw, sh);
    bg.filter = "blur(1.2px)";
    bg.translate(sw / 2, sh / 2);
    bg.rotate((Math.round((c.rotate || 0) / 90) * Math.PI) / 2);
    bg.scale(c.flipH ? -1 : 1, c.flipV ? -1 : 1);
    bg.imageSmoothingQuality = "high";
    bg.drawImage(src.img, cx0, cy0, cw, ch, (-cw * s) / 2, (-ch * s) / 2, cw * s, ch * s);
    bg.filter = "none";
    g.save();
    g.globalAlpha = clamp(alpha, 0, 1);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    const m = W / 40; // the soft edges of the small picture stay outside the frame
    g.drawImage(blurCv, -m, -m, W + 2 * m, H + 2 * m);
    g.fillStyle = "rgba(0,0,0,0.22)";
    g.fillRect(0, 0, W, H);
    g.restore();
  }
  function quad(cx, cy, hw, hh, rot) {
    const cos = Math.cos(rot), sin = Math.sin(rot);
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
  }

  function wrapLines(g, text, maxW) {
    const out = [];
    for (const para of String(text).split("\n")) {
      const words = para.split(/(\s+)/);
      let line = "";
      for (const w of words) {
        const test = line + w;
        if (line && g.measureText(test).width > maxW && w.trim()) { out.push(line.trimEnd()); line = w.trimStart(); }
        else line = test;
      }
      out.push(line);
    }
    return out;
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r);
    else g.rect(x, y, w, h);
  }
  function hexA(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    const n = m ? parseInt(m[1], 16) : 0;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function drawText(g, c, W, H, local, alphaIn) {
    const t = { ...TEXT_DEFAULTS, ...(c.text || {}) };
    const d = clipDur(c);
    const unit = Math.min(W, H) / 1080;
    const px = Math.max(4, t.size * unit);
    let alpha = alphaIn * clamp(animVal(c, "opacity", local), 0, 1);
    let dy = 0, scale = kfList(c, "scale") ? Math.max(0.01, kfVal(c, "scale", local, 1)) : 1;
    const ad = Math.max(0.01, t.animDur || 0.4);
    const pin = clamp(local / ad, 0, 1), pout = clamp((d - local) / ad, 0, 1);
    const apply = (kind, p, dir) => {
      if (kind === "fade") alpha *= easeOut(p);
      else if (kind === "slide") { alpha *= easeOut(p); dy += dir * (1 - easeOut(p)) * px * 0.9; }
      else if (kind === "pop") { scale *= p >= 1 ? 1 : Math.max(0.01, easeOutBack(p)); alpha *= clamp(p * 3, 0, 1); }
      else if (kind === "zoom") { scale *= 1 + (1 - easeOut(p)) * (dir > 0 ? 0.6 : -0.4); alpha *= easeOut(p); }
      else if (kind === "type") reveal = Math.min(reveal, p);
    };
    let reveal = 1;
    if (t.animIn !== "none") apply(t.animIn, pin, 1);
    if (t.animOut !== "none") apply(t.animOut, pout, -1);
    if (alpha <= 0.001) return null;
    g.save();
    g.font = `${t.italic ? "italic " : ""}${t.weight} ${px}px ${FONTS[t.font] || FONTS.sans}`;
    g.textBaseline = "middle";
    let lines = wrapLines(g, t.content || "", W * 0.9);
    if (reveal < 1) {
      // Typewriter: the box keeps its full size; characters appear one by one.
      let n = Math.floor(lines.reduce((k, l) => k + l.length, 0) * reveal);
      const full = lines;
      lines = full.map((l) => { const part = l.slice(0, Math.max(0, n)); n -= l.length; return part; });
      lines.full = full;
    }
    const lh = px * 1.2;
    const widths = (lines.full || lines).map((l) => g.measureText(l).width);
    const bw = Math.max(1, ...widths);
    const bh = lh * lines.length;
    const cx = W / 2 + animVal(c, "x", local) * W, cy = H / 2 + animVal(c, "y", local) * H + dy;
    g.translate(cx, cy);
    if (scale !== 1) g.scale(scale, scale);
    g.globalAlpha = clamp(alpha, 0, 1);
    const pad = px * 0.35;
    const left = t.align === "left" ? -bw / 2 : t.align === "right" ? bw / 2 : 0;
    g.textAlign = t.align === "left" ? "left" : t.align === "right" ? "right" : "center";
    if (t.bg) {
      g.fillStyle = hexA(t.bgColor, t.bgOpacity ?? 0.6);
      roundRect(g, -bw / 2 - pad, -bh / 2 - pad * 0.6, bw + pad * 2, bh + pad * 1.2, px * 0.18);
      g.fill();
    }
    if (t.shadow) { g.shadowColor = "rgba(0,0,0,0.55)"; g.shadowBlur = px * 0.12; g.shadowOffsetY = px * 0.05; }
    const wordMode = t.animIn === "words" || t.animIn === "karaoke";
    if (wordMode) {
      // Word by word: words appear in turn over the clip (by length), each with a small pop. Karaoke: every word
      // shows, and the one being said is in the highlight colour, a little larger.
      const outD = t.animOut !== "none" ? ad : 0;
      const span = Math.max(0.05, (d - outD) * (t.animIn === "words" ? 0.85 : 1));
      const p = clamp(local / span, 0, 1);
      const toks = lines.map((l) => l.split(/(\s+)/).filter((x) => x !== ""));
      const words = toks.flat().filter((x) => x.trim());
      const total = words.reduce((k, w) => k + w.length + 1, 0) || 1;
      let acc = 0, wi = 0;
      const starts = words.map((w) => { const a = acc / total; acc += w.length + 1; return a; });
      const ends = words.map((w, i) => (i + 1 < words.length ? starts[i + 1] : 1));
      const hl = /^#[0-9a-f]{6}$/i.test(t.highlight || "") ? t.highlight : "#ffd60a";
      g.textAlign = "left";
      toks.forEach((line, i) => {
        const y = -bh / 2 + lh * (i + 0.5);
        const lw = widths[i];
        let x = t.align === "left" ? -bw / 2 : t.align === "right" ? bw / 2 - lw : -lw / 2;
        for (const tok of line) {
          const ww = g.measureText(tok).width;
          if (!tok.trim()) { x += ww; continue; }
          const a0 = starts[wi], a1 = ends[wi];
          wi++;
          let k = 1, wa = 1, col = t.color;
          if (t.animIn === "words") {
            const q = clamp((p - a0) / Math.max(0.02, Math.min(0.12, a1 - a0)), 0, 1);
            if (q <= 0) { x += ww; continue; }
            k = q >= 1 ? 1 : Math.max(0.01, easeOutBack(q)); wa = clamp(q * 2.5, 0, 1);
          } else if (p >= a0 && p < a1 + (wi === words.length ? 1 : 0)) { col = hl; k = 1.08; }
          g.save();
          g.translate(x + ww / 2, y);
          if (k !== 1) g.scale(k, k);
          g.globalAlpha = clamp(alpha * wa, 0, 1);
          if (t.outline && t.outlineWidth > 0) {
            g.lineJoin = "round"; g.lineWidth = t.outlineWidth * unit * 2; g.strokeStyle = t.outlineColor;
            g.strokeText(tok, -ww / 2, 0);
            g.shadowColor = "transparent";
          }
          g.fillStyle = col;
          g.fillText(tok, -ww / 2, 0);
          g.restore();
          x += ww;
        }
      });
    } else lines.forEach((l, i) => {
      const y = -bh / 2 + lh * (i + 0.5);
      let x = left;
      if (lines.full && t.align !== "left") {
        // Typewriter: letters stay where the full line puts them.
        const fw = widths[i];
        x = t.align === "right" ? bw / 2 - fw : -fw / 2;
        g.textAlign = "left";
      }
      if (t.outline && t.outlineWidth > 0) {
        g.lineJoin = "round";
        g.lineWidth = t.outlineWidth * unit * 2;
        g.strokeStyle = t.outlineColor;
        g.strokeText(l, x, y);
        g.shadowColor = "transparent";
      }
      g.fillStyle = t.color;
      g.fillText(l, x, y);
    });
    g.restore();
    return quad(cx, cy, ((bw / 2 + pad) * scale), ((bh / 2 + pad * 0.6) * scale), 0);
  }

  /**
   * Draw the frame at time t into g (sized W×H in project pixels; the caller sets a
   * transform for previews). getSource(clip, srcTime) returns {img,w,h} or null.
   * Returns hit boxes for overlays: [{clip, quad}] top-most last.
   * opts.export: an output render (captions are left out when the project does not burn them in).
   */
  function renderFrame(g, p, t, W, H, getSource, opts = {}) {
    const hits = [];
    g.save();
    g.globalAlpha = 1;
    g.fillStyle = p.settings.bg || "#000";
    g.fillRect(0, 0, W, H);
    const main = mainClips(p);
    const mainTrack = p.tracks.find((x) => x.id === "main");
    const active = main.filter((c) => t >= c.start - 1e-9 && t < clipEnd(c) - 1e-9);
    const srcFor = (c) => getSource(c, srcTime(c, t - c.start));
    const skipCaptions = opts.export && p.captions && p.captions.burn === false;
    const drawPlain = (c, alpha, xf) => {
      const local = t - c.start;
      const a = alpha * fadeAlpha(c, local);
      if (c.type === "text") {
        if (c.caption && skipCaptions) return;
        const q = drawText(g, c, W, H, local, a);
        if (q) hits.push({ clip: c, quad: q });
        return;
      }
      let s = srcFor(c);
      if (s && a > 0 && needsFx(c) && NS.applyFx) s = NS.applyFx(c, s, p) || s;
      if (s && a > 0 && c.bgBlur && c.track === "main" && c.fit !== "fill" && !boxOf(c)) drawBlurBg(g, c, s, W, H, a);
      if (s && a > 0) hits.push({ clip: c, quad: drawVisual(g, c, s, W, H, a, xf, local), main: true });
    };
    if (!(mainTrack && mainTrack.hidden)) {
      if (active.length >= 2) {
        // The later clip is the incoming one; its transition decides how they mix.
        const [a, b] = active.slice(-2);
        const td = Math.max(1e-3, clipEnd(a) - b.start);
        const k = clamp((t - b.start) / td, 0, 1);
        const type = (b.trans && b.trans.type) || "crossfade";
        if (type === "crossfade") { drawPlain(a, 1); drawPlain(b, k); }
        else if (type === "black" || type === "white") {
          if (k < 0.5) drawPlain(a, 1); else drawPlain(b, 1);
          g.save(); g.globalAlpha = 1 - Math.abs(k * 2 - 1); g.fillStyle = type === "black" ? "#000" : "#fff"; g.fillRect(0, 0, W, H); g.restore();
        } else if (type === "slide") {
          const e = easeOut(k);
          drawPlain(a, 1, { dx: -e * W, dy: 0 });
          drawPlain(b, 1, { dx: (1 - e) * W, dy: 0 });
        } else if (type === "wipe") {
          drawPlain(a, 1);
          g.save(); g.beginPath(); g.rect(0, 0, W * k, H); g.clip(); g.fillStyle = p.settings.bg || "#000"; g.fillRect(0, 0, W, H); drawPlain(b, 1); g.restore();
        } else if (type === "zoom") {
          drawPlain(a, 1 - k, { dx: 0, dy: 0, scale: 1 + k * 0.6 });
          drawPlain(b, k, { dx: 0, dy: 0, scale: 0.6 + 0.4 * easeOut(k) });
        } else { drawPlain(a, 1); drawPlain(b, k); }
      } else if (active.length === 1) drawPlain(active[0], 1);
    }
    // Overlay tracks: bottom-most (closest to main) first.
    const tracks = p.tracks.filter((x) => x.kind === "overlay" && !x.hidden);
    const mainIdx = p.tracks.findIndex((x) => x.id === "main");
    tracks.sort((x, y) => Math.abs(p.tracks.indexOf(x) - mainIdx) < Math.abs(p.tracks.indexOf(y) - mainIdx) ? -1 : 1);
    for (const tr of tracks) {
      for (const c of p.clips) {
        if (c.track !== tr.id || t < c.start - 1e-9 || t >= clipEnd(c) - 1e-9) continue;
        drawPlain(c, 1);
      }
    }
    g.restore();
    return hits;
  }

  /* ------------------------------------------------------------ audio */
  /** Clips that make sound, with their track gain. */
  function audioClips(p, mediaInfo) {
    const out = [];
    for (const c of p.clips) {
      const tr = trackOf(p, c);
      if (!tr || tr.muted || c.muted || isFreeze(c)) continue;
      if (c.type === "audio" || (c.type === "video" && !c.detached)) {
        const m = mediaOf(p, c);
        if (!m || !mediaInfo(m.id)) continue;
        // Music on audio tracks ducks under clip sound and under clips marked as voice.
        const voice = c.role === "voice";
        out.push({ c, gain: (c.volume ?? 1) * (tr.volume ?? 1), trackGain: tr.volume ?? 1, duckable: tr.kind === "audio" && !voice });
      }
    }
    return out;
  }
  /** Gain of clip c at timeline time t (fades, main-track transitions, ducking). */
  function envelope(p, item, t, voiced) {
    const c = item.c;
    const local = t - c.start, d = clipDur(c);
    let g = kfList(c, "volume") ? Math.max(0, kfVal(c, "volume", local, 1)) * (item.trackGain ?? 1) : item.gain;
    if (c.afadeIn > 0) g *= clamp(local / c.afadeIn, 0, 1);
    if (c.afadeOut > 0) g *= clamp((d - local) / c.afadeOut, 0, 1);
    if (c.track === "main") {
      const main = mainClips(p);
      const i = main.indexOf(c);
      const next = main[i + 1], prev = main[i - 1];
      if (prev && c.start < clipEnd(prev) - 1e-6) g *= clamp((t - c.start) / (clipEnd(prev) - c.start), 0, 1);
      if (next && next.start < clipEnd(c) - 1e-6) g *= clamp((clipEnd(c) - t) / (clipEnd(c) - next.start), 0, 1);
    }
    if (item.duckable && p.duck && p.duck.on && voiced.length) {
      let f = 1;
      for (const [a, b] of voiced) {
        const ramp = 0.25;
        if (t > a - ramp && t < b + ramp) {
          const inside = t < a ? (t - (a - ramp)) / ramp : t > b ? 1 - (t - b) / ramp : 1;
          f = Math.min(f, 1 - (1 - (p.duck.level ?? 0.3)) * clamp(inside, 0, 1));
        }
      }
      g *= f;
    }
    return Math.max(0, g);
  }

  /**
   * Schedule the mix of [from, to) on an (Offline)AudioContext starting at context time `when`.
   * getBuffer(clip) -> { buffer, offset0 } where offset0 is the buffer time of c.in (speed already applied
   * by a stretched buffer when speed != 1). Returns the nodes so live playback can stop them.
   */
  function scheduleAudio(ac, dest, p, from, to, when, mediaInfo, getBuffer) {
    const nodes = [];
    const items = audioClips(p, mediaInfo);
    const voiced = items.filter((x) => !x.duckable).map((x) => [x.c.start, clipEnd(x.c)]);
    for (const item of items) {
      const c = item.c;
      const s0 = Math.max(from, c.start), s1 = Math.min(to, clipEnd(c));
      if (s1 - s0 < 1e-3) continue;
      const got = getBuffer(c);
      if (!got || !got.buffer) continue;
      const src = ac.createBufferSource();
      src.buffer = got.buffer;
      const rate = got.rate || 1;
      src.playbackRate.value = rate;
      if (got.rateAt) {
        // Speed ramp without Keep pitch: the playback rate follows the clip's speed curve (the pitch follows, like tape).
        const n = Math.max(2, Math.min(4000, Math.ceil((s1 - s0) * 100)));
        const curve = new Float32Array(n);
        for (let i = 0; i < n; i++) curve[i] = Math.max(0.01, got.rateAt(s0 - c.start + ((s1 - s0) * i) / (n - 1)));
        src.playbackRate.setValueCurveAtTime(curve, when + (s0 - from), Math.max(1e-3, s1 - s0));
      }
      const gain = ac.createGain();
      src.connect(gain).connect(dest);
      const at = (tl) => when + (tl - from);
      // Envelope points every 50 ms inside fades/transitions, plus corners.
      const pts = new Set([s0, s1]);
      const step = 0.05;
      for (let x = s0; x < s1; x += step) {
        const prevG = envelope(p, item, x, voiced), nextG = envelope(p, item, Math.min(s1, x + step), voiced);
        if (Math.abs(prevG - nextG) > 1e-4) { pts.add(x); pts.add(Math.min(s1, x + step)); }
      }
      const sorted = [...pts].sort((a, b) => a - b);
      gain.gain.setValueAtTime(envelope(p, item, s0, voiced), at(s0));
      for (const x of sorted) if (x > s0) gain.gain.linearRampToValueAtTime(envelope(p, item, x, voiced), at(x));
      const offset = got.map ? got.map(s0 - c.start) : got.offset0 + (s0 - c.start) * (got.timeScale || 1);
      const durBuf = (s1 - s0) * (got.timeScale || 1);
      if (offset >= got.buffer.duration) continue;
      if (got.map) { src.start(at(s0), Math.max(0, offset)); src.stop(at(s1)); }
      else src.start(at(s0), Math.max(0, offset), Math.max(0.001, durBuf));
      nodes.push(src, gain);
    }
    return nodes;
  }

  /**
   * How a clip's sound is stretched with its pitch kept: { speed, map, reverse }. speed sizes the WSOLA
   * grains (the fastest local speed); map (speed ramps) gives output → input sample positions along the
   * ramp curve, every 10 ms of output; reverse: the samples are reversed first, so the map reads forwards.
   */
  function stretchPlan(c, sr) {
    const pts = rampOf(c);
    if (!pts) return { speed: c.speed || 1, map: null, reverse: Boolean(c.reverse) };
    const d = clipDur(c);
    const n = Math.max(2, Math.min(200000, Math.ceil(d * 100) + 1));
    const o = new Float64Array(n), i = new Float64Array(n);
    for (let k = 0; k < n; k++) { const x = (d * k) / (n - 1); o[k] = x * sr; i[k] = srcOffset(c, x) * sr; }
    let top = 0;
    for (const [, s] of pts) top = Math.max(top, s);
    return { speed: (c.speed || 1) * top, map: { outLen: Math.max(1, Math.round(d * sr)), o, i }, reverse: Boolean(c.reverse) };
  }
  /** The source samples of buffer[a..b] seconds (at most 2 channels), reversed when asked. */
  function clipSamples(buffer, a, b, reverse) {
    const sr = buffer.sampleRate;
    const i0 = Math.max(0, Math.min(buffer.length, Math.floor(a * sr))), i1 = Math.max(i0, Math.min(buffer.length, Math.ceil(b * sr)));
    const chans = [];
    for (let k = 0; k < Math.min(2, buffer.numberOfChannels); k++) {
      const d = buffer.getChannelData(k).slice(i0, i1);
      if (reverse) d.reverse();
      chans.push(d);
    }
    return chans;
  }
  /** Pitch-keeping time stretch of buffer[a..b] seconds by `speed` (same WSOLA as the audio editor, editors/timestretch.js);
   *  opts { map, reverse } from stretchPlan for ramps and reversed clips. Synchronous: used by the exporter as a fallback. */
  function timeStretch(buffer, a, b, speed, opts = {}) {
    const TS = window.OXI_TIMESTRETCH;
    const sr = buffer.sampleRate;
    const chans = clipSamples(buffer, a, b, opts.reverse);
    if (chans.length && !chans[0].length) chans.forEach((x, k) => { chans[k] = new Float32Array(1); });
    const res = TS.stretch(chans, sr, speed, opts.map || undefined);
    const out = new AudioBuffer({ numberOfChannels: res.length, length: Math.max(1, res[0].length), sampleRate: sr });
    res.forEach((d, k) => out.copyToChannel(d, k));
    return out;
  }

  /** Peaks for waveforms: max(|x|) per bucket of 1/rate s, mono. */
  function peaks(buffer, rate = 100) {
    const sr = buffer.sampleRate, n = Math.max(1, Math.ceil((buffer.length / sr) * rate));
    const out = new Float32Array(n);
    const per = sr / rate;
    const chans = [];
    for (let k = 0; k < Math.min(2, buffer.numberOfChannels); k++) chans.push(buffer.getChannelData(k));
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * per), b = Math.min(buffer.length, Math.floor((i + 1) * per));
      let m = 0;
      for (const d of chans) for (let j = a; j < b; j += 4) { const v = d[j] < 0 ? -d[j] : d[j]; if (v > m) m = v; }
      out[i] = m;
    }
    return out;
  }

  /**
   * Integrated loudness of buffer[a..b] seconds in LUFS (ITU-R BS.1770-4: K-weighting, 400 ms blocks with 75 %
   * overlap, absolute gate at -70 LUFS, relative gate 10 LU below). -Infinity for silence.
   */
  /** BS.1770 K-weighting for a sample rate: a high shelf, then a high pass (as libebur128 derives them). */
  function kWeights(sr) {
    let K = Math.tan((Math.PI * 1681.974450955533) / sr);
    const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, Q1 = 0.7071752369554196;
    let a0 = 1 + K / Q1 + K * K;
    const shelf = { b: [(Vh + (Vb * K) / Q1 + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q1 + K * K) / a0], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0] };
    K = Math.tan((Math.PI * 38.13547087602444) / sr);
    const Q2 = 0.5003270373238773;
    a0 = 1 + K / Q2 + K * K;
    const pass = { b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0] };
    return { shelf, pass };
  }
  function loudness(buffer, a = 0, b = Infinity) {
    const sr = buffer.sampleRate;
    const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(buffer.length, Math.ceil(Math.min(b, buffer.length / sr) * sr));
    const n = i1 - i0;
    if (!(n > 0)) return -Infinity;
    const { shelf, pass } = kWeights(sr);
    const [b10, b11, b12] = shelf.b, [, a11, a12] = shelf.a, [, a21, a22] = pass.a;
    // Sum of squares per 100 ms step; a 400 ms block is four steps.
    const step = Math.max(1, Math.round(sr * 0.1));
    const nSteps = Math.ceil(n / step);
    const sums = new Float64Array(nSteps);
    const ch = Math.min(2, buffer.numberOfChannels);
    for (let k = 0; k < ch; k++) {
      const d = buffer.getChannelData(k);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
      for (let i = 0; i < n; i++) {
        const x = d[i0 + i];
        const y = b10 * x + b11 * x1 + b12 * x2 - a11 * y1 - a12 * y2;
        const z = y - 2 * y1 + y2 - a21 * z1 - a22 * z2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
        sums[(i / step) | 0] += z * z;
      }
    }
    const blocks = [];
    if (nSteps < 4) { blocks.push(sums.reduce((q, v) => q + v, 0) / n); }
    else for (let j = 0; j + 4 <= nSteps; j++) {
      const len = Math.min(n, (j + 4) * step) - j * step;
      blocks.push((sums[j] + sums[j + 1] + sums[j + 2] + sums[j + 3]) / Math.max(1, len));
    }
    const L = (z) => -0.691 + 10 * Math.log10(z);
    const abs = blocks.filter((z) => z > 0 && L(z) > -70);
    if (!abs.length) return -Infinity;
    const rel = L(abs.reduce((q, v) => q + v, 0) / abs.length) - 10;
    const gated = abs.filter((z) => L(z) > rel);
    return L(gated.reduce((q, v) => q + v, 0) / Math.max(1, gated.length));
  }

  /**
   * Beats of buffer[a..b] seconds: an onset curve (rises in loudness, with the low band weighted for kick drums),
   * the tempo from its autocorrelation (60-180 BPM, leaning towards 120), then the beat grid placed where the onsets
   * line up, each beat nudged onto its nearby onset peak. Returns { bpm, beats: [seconds from a], strength 0-1 }.
   */
  function beats(buffer, a = 0, b = Infinity) {
    const sr = buffer.sampleRate;
    const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(buffer.length, Math.ceil(Math.min(b, buffer.length / sr) * sr));
    const n = i1 - i0;
    const hop = Math.max(1, Math.round(sr / 100)); // 10 ms frames
    const frames = Math.floor(n / hop);
    if (frames < 300) return { bpm: 0, beats: [], strength: 0 };
    const ch = Math.min(2, buffer.numberOfChannels);
    const data = [];
    for (let k = 0; k < ch; k++) data.push(buffer.getChannelData(k));
    const lowE = new Float32Array(frames), allE = new Float32Array(frames);
    const al = 1 - Math.exp((-2 * Math.PI * 150) / sr);
    let lp = 0;
    for (let f = 0; f < frames; f++) {
      let el = 0, ea = 0;
      const base = i0 + f * hop;
      for (let i = 0; i < hop; i++) {
        let x = 0;
        for (let k = 0; k < ch; k++) x += data[k][base + i];
        x /= ch;
        lp += al * (x - lp);
        el += lp * lp; ea += x * x;
      }
      lowE[f] = Math.log1p(1000 * el / hop); allE[f] = Math.log1p(1000 * ea / hop);
    }
    const onset = new Float32Array(frames);
    for (let f = 1; f < frames; f++) onset[f] = Math.max(0, lowE[f] - lowE[f - 1]) * 1.5 + Math.max(0, allE[f] - allE[f - 1]);
    // Remove the slow trend so loud passages do not dominate.
    const win = 50; let acc = 0;
    const local = new Float32Array(frames);
    for (let f = 0; f < frames; f++) { acc += onset[f]; if (f >= win) acc -= onset[f - win]; local[f] = acc / Math.min(f + 1, win); }
    for (let f = 0; f < frames; f++) onset[f] = Math.max(0, onset[f] - local[f]);
    // Real hits jump in level; a held note only ripples. Too little jump anywhere: there is no beat to find.
    const top = Float32Array.from(onset).sort().subarray(Math.floor(frames * 0.98));
    const topMean = top.reduce((q, v) => q + v, 0) / Math.max(1, top.length);
    if (!(topMean > 0.12)) return { bpm: 0, beats: [], strength: 0 };
    // Tempo: autocorrelation over lags of 60-180 BPM with a broad preference for 120.
    const minLag = Math.round(6000 / 180), maxLag = Math.round(6000 / 60);
    let best = 0, bestLag = 50, sumAll = 0;
    const score = new Float32Array(maxLag + 2);
    for (let lag = minLag; lag <= maxLag + 1; lag++) {
      let s0 = 0;
      for (let f = lag; f < frames; f++) s0 += onset[f] * onset[f - lag];
      score[lag] = s0 / (frames - lag);
    }
    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = 6000 / lag;
      const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
      const v = (score[lag] + 0.5 * (score[lag * 2] || 0)) * prior;
      sumAll += score[lag];
      if (v > best) { best = v; bestLag = lag; }
    }
    // Sub-frame period from a parabola through the peak.
    const y0 = score[bestLag - 1] || 0, y1 = score[bestLag], y2 = score[bestLag + 1] || 0;
    const dd = y0 - 2 * y1 + y2;
    const period = bestLag + (dd < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / dd)) : 0);
    // Phase: the offset whose grid collects the most onset.
    let bestPh = 0, bestSum = -1;
    for (let ph = 0; ph < period; ph++) {
      let s0 = 0;
      for (let t = ph; t < frames; t += period) { const f = Math.round(t); s0 += Math.max(onset[f] || 0, onset[f - 1] || 0, onset[f + 1] || 0); }
      if (s0 > bestSum) { bestSum = s0; bestPh = ph; }
    }
    const out = [];
    const reach = Math.max(1, Math.round(period * 0.08));
    for (let t = bestPh; t < frames; t += period) {
      const c = Math.round(t);
      let bf = c, bv = onset[c] || 0;
      for (let f = c - reach; f <= c + reach; f++) if (f >= 0 && f < frames && onset[f] > bv * 1.3) { bv = onset[f]; bf = f; }
      out.push(Math.round(bf * hop) / sr);
    }
    const mean = sumAll / Math.max(1, maxLag - minLag + 1);
    const strength = Math.max(0, Math.min(1, mean > 1e-9 ? (score[bestLag] / mean - 1) / 3 : 0));
    // No clear pulse (silence, speech, a held note): no beats rather than a made-up grid.
    if (strength < 0.12) return { bpm: 0, beats: [], strength };
    return { bpm: Math.round((6000 / period) * 10) / 10, beats: out, strength };
  }

  /** A reversed copy of buffer[a..b] seconds (reverse clips). */
  function reverseBuffer(buffer, a, b) {
    const sr = buffer.sampleRate;
    const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.max(i0 + 1, Math.min(buffer.length, Math.ceil(b * sr)));
    const n = i1 - i0, ch = Math.min(2, buffer.numberOfChannels);
    const out = new AudioBuffer({ numberOfChannels: ch, length: n, sampleRate: sr });
    for (let k = 0; k < ch; k++) {
      const d = buffer.getChannelData(k), o = out.getChannelData(k);
      for (let i = 0; i < n; i++) o[i] = d[i1 - 1 - i];
    }
    return out;
  }

  /* ------------------------------------------------------------ captions (SRT / WebVTT) */
  const CAPTION_STYLE = { size: 54, weight: 600, bg: true, bgColor: "#000000", bgOpacity: 0.62, shadow: false, outline: false, y: 0.38, animIn: "none", animOut: "none" };
  const tc = (str) => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(String(str).trim());
    if (!m) return NaN;
    return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] || "0").padEnd(3, "0")) / 1000;
  };
  /** Parse SRT or WebVTT text into [{ a, b, text }]. Throws a plain Error on text that has no cues. */
  function parseCaptions(text, limit = 5000) {
    const src = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const cues = [];
    for (const block of src.split(/\n{2,}/)) {
      const lines = block.split("\n").filter((l) => l.trim() !== "");
      const i = lines.findIndex((l) => l.includes("-->"));
      if (i < 0) continue;
      const [l, r] = lines[i].split("-->");
      const a = tc(l), b = tc(String(r).trim().split(/\s+/)[0]);
      if (!isFinite(a) || !isFinite(b) || b <= a || a < 0 || b > 86400) continue;
      const body = lines.slice(i + 1).join("\n").replace(/<[^>]{0,200}>/g, "").replace(/\{\\[^}]{0,200}\}/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim();
      if (!body) continue;
      cues.push({ a, b, text: body.slice(0, 500) });
      if (cues.length >= limit) break;
    }
    if (!cues.length) throw Object.assign(new Error("No captions found. The file should be SRT or WebVTT, with lines like 00:00:01,000 --> 00:00:03,000."), { code: "E-VIDEO-CAPTIONS" });
    return cues.sort((x, y) => x.a - y.a);
  }
  const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, "0");
  function stamp(t, sep) {
    const ms = Math.round(Math.max(0, t) * 1000);
    return `${pad(ms / 3600000)}:${pad((ms / 60000) % 60)}:${pad((ms / 1000) % 60)}${sep}${pad(ms % 1000, 3)}`;
  }
  /** Caption clips of a project in time order: [{ a, b, text }]. */
  function captionCues(p) {
    return p.clips.filter((c) => c.type === "text" && c.caption).sort((x, y) => x.start - y.start)
      .map((c) => ({ a: c.start, b: clipEnd(c), text: (c.text && c.text.content) || "" }));
  }
  function toSrt(cues) { return cues.map((q, i) => `${i + 1}\n${stamp(q.a, ",")} --> ${stamp(q.b, ",")}\n${q.text}\n`).join("\n"); }
  function toVtt(cues) { return `WEBVTT\n\n${cues.map((q) => `${stamp(q.a, ".")} --> ${stamp(q.b, ".")}\n${q.text}\n`).join("\n")}`; }

  Object.assign(NS, {
    ASPECTS, RESOLUTIONS, FONTS, TITLE_TEMPLATES, MOTIONS, LAYOUTS, layoutCells, boxOf, TEXT_ANIM_KEYS: ["none", "fade", "slide", "pop", "zoom", "type", "words", "karaoke"], CLIP_DEFAULTS, TEXT_DEFAULTS, RAMPS, EASES, EASE_BEZ, easeOf, bezier, stabTracks, stabPlan, stabAt, KF_PROPS, LOOKS, CAPTION_STYLE,
    dims, uid, newProject, clipDur, clipEnd, mainClips, layout, transDur, duration, isVisual, trackOf, mediaOf,
    renderFrame, drawText, scheduleAudio, audioClips, timeStretch, stretchPlan, clipSamples, peaks, loudness, kWeights, beats, clamp,
    srcTime, srcOffset, speedAt, rateOf, isFreeze, rampOf, kfList, kfVal, baseVal, animVal, kfTimes, setKf, delKf, splitKf,
    needsFx, canvasFilters, gradeOf, reverseBuffer, parseCaptions, captionCues, toSrt, toVtt,
  });
})();
