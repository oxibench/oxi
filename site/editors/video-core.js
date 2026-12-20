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
  };
  const TEXT_DEFAULTS = {
    content: "Your title", font: "sans", size: 96, weight: 700, italic: false, color: "#ffffff",
    bg: false, bgColor: "#000000", bgOpacity: 0.6, outline: false, outlineColor: "#000000", outlineWidth: 4,
    shadow: true, align: "center", x: 0, y: 0, animIn: "fade", animOut: "fade", animDur: 0.4,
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
  };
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
        const f = EASES[a.e] || EASES.linear;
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
      kb[prop] = [{ t: 0, v, e: (left.length ? left[left.length - 1].e : k[0].e) || "linear" }, ...right];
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
  const needsFx = (c) => Boolean((c.key && c.key.on) || (c.temp || 0) !== 0 || (c.tint || 0) !== 0 || (c.look && c.look !== "none" && LOOKS[c.look]));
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

  /** Draw a picture clip. `src` = { img, w, h }; `local` = seconds into the clip (keyframes). Returns the drawn quad (for hit testing). */
  function drawVisual(g, c, src, W, H, alpha, xf, local = 0) {
    const crop = c.crop || CLIP_DEFAULTS.crop;
    const sx = clamp(crop.l, 0, 0.95) * src.w, sy = clamp(crop.t, 0, 0.95) * src.h;
    const sw = Math.max(1, src.w * (1 - clamp(crop.l, 0, 0.95) - clamp(crop.r, 0, 0.95)));
    const sh = Math.max(1, src.h * (1 - clamp(crop.t, 0, 0.95) - clamp(crop.b, 0, 0.95)));
    const rot = ((c.rotate || 0) * Math.PI) / 180;
    const quarter = Math.abs(Math.round((c.rotate || 0) / 90)) % 2 === 1;
    const bw = quarter ? sh : sw, bh = quarter ? sw : sh;
    let s;
    const kS = kfList(c, "scale") ? Math.max(0.01, kfVal(c, "scale", local, 1)) : null;
    if (c.fit === "fill") s = Math.max(W / bw, H / bh) * (kS ?? 1);
    else s = Math.min(W / bw, H / bh) * (kS ?? (c.fit === "custom" ? c.scale || 1 : 1));
    const dw = sw * s, dh = sh * s;
    const cx = W / 2 + animVal(c, "x", local) * W + (xf ? xf.dx : 0), cy = H / 2 + animVal(c, "y", local) * H + (xf ? xf.dy : 0);
    g.save();
    g.globalAlpha = clamp(alpha * animVal(c, "opacity", local), 0, 1);
    g.translate(cx, cy);
    if (xf && xf.scale) g.scale(xf.scale, xf.scale);
    g.rotate(rot);
    g.scale(c.flipH ? -1 : 1, c.flipV ? -1 : 1);
    const f = filterOf(c);
    if (f !== "none") g.filter = f;
    g.drawImage(src.img, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    g.restore();
    const k = xf && xf.scale ? xf.scale : 1;
    return quad(cx, cy, (dw * k) / 2, (dh * k) / 2, rot);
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
    lines.forEach((l, i) => {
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
      if (s && a > 0 && needsFx(c) && NS.applyFx) s = NS.applyFx(c, s) || s;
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
    ASPECTS, RESOLUTIONS, FONTS, CLIP_DEFAULTS, TEXT_DEFAULTS, RAMPS, EASES, KF_PROPS, LOOKS, CAPTION_STYLE,
    dims, uid, newProject, clipDur, clipEnd, mainClips, layout, duration, isVisual, trackOf, mediaOf,
    renderFrame, drawText, scheduleAudio, audioClips, timeStretch, stretchPlan, clipSamples, peaks, clamp,
    srcTime, srcOffset, speedAt, rateOf, isFreeze, rampOf, kfList, kfVal, baseVal, animVal, kfTimes, setKf, delKf, splitKf,
    needsFx, gradeOf, reverseBuffer, parseCaptions, captionCues, toSrt, toVtt,
  });
})();
