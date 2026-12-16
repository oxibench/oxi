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
    in: 0, out: 3, start: 0, speed: 1, volume: 1, muted: false, detached: false,
    afadeIn: 0, afadeOut: 0, vfadeIn: 0, vfadeOut: 0,
    fit: "fit", x: 0, y: 0, scale: 1, rotate: 0, flipH: false, flipV: false,
    crop: { l: 0, t: 0, r: 0, b: 0 }, brightness: 1, contrast: 1, saturation: 1, opacity: 1,
    trans: null, text: null,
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
  const clipDur = (c) => Math.max(0, (c.out - c.in) / (c.speed || 1));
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

  /** Draw a picture clip. `src` = { img, w, h }. Returns the drawn quad (for hit testing). */
  function drawVisual(g, c, src, W, H, alpha, xf) {
    const crop = c.crop || CLIP_DEFAULTS.crop;
    const sx = clamp(crop.l, 0, 0.95) * src.w, sy = clamp(crop.t, 0, 0.95) * src.h;
    const sw = Math.max(1, src.w * (1 - clamp(crop.l, 0, 0.95) - clamp(crop.r, 0, 0.95)));
    const sh = Math.max(1, src.h * (1 - clamp(crop.t, 0, 0.95) - clamp(crop.b, 0, 0.95)));
    const rot = ((c.rotate || 0) * Math.PI) / 180;
    const quarter = Math.abs(Math.round((c.rotate || 0) / 90)) % 2 === 1;
    const bw = quarter ? sh : sw, bh = quarter ? sw : sh;
    let s;
    if (c.fit === "fill") s = Math.max(W / bw, H / bh);
    else s = Math.min(W / bw, H / bh) * (c.fit === "custom" ? c.scale || 1 : 1);
    const dw = sw * s, dh = sh * s;
    const cx = W / 2 + (c.x || 0) * W + (xf ? xf.dx : 0), cy = H / 2 + (c.y || 0) * H + (xf ? xf.dy : 0);
    g.save();
    g.globalAlpha = clamp(alpha * (c.opacity ?? 1), 0, 1);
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
    let alpha = alphaIn * (c.opacity ?? 1);
    let dy = 0, scale = 1;
    const ad = Math.max(0.01, t.animDur || 0.4);
    const pin = clamp(local / ad, 0, 1), pout = clamp((d - local) / ad, 0, 1);
    const apply = (kind, p, dir) => {
      if (kind === "fade") alpha *= easeOut(p);
      else if (kind === "slide") { alpha *= easeOut(p); dy += dir * (1 - easeOut(p)) * px * 0.9; }
      else if (kind === "pop") { scale *= p >= 1 ? 1 : Math.max(0.01, easeOutBack(p)); alpha *= clamp(p * 3, 0, 1); }
    };
    if (t.animIn !== "none") apply(t.animIn, pin, 1);
    if (t.animOut !== "none") apply(t.animOut, pout, -1);
    if (alpha <= 0.001) return null;
    g.save();
    g.font = `${t.italic ? "italic " : ""}${t.weight} ${px}px ${FONTS[t.font] || FONTS.sans}`;
    g.textBaseline = "middle";
    const lines = wrapLines(g, t.content || "", W * 0.9);
    const lh = px * 1.2;
    const widths = lines.map((l) => g.measureText(l).width);
    const bw = Math.max(1, ...widths);
    const bh = lh * lines.length;
    const cx = W / 2 + t.x * W, cy = H / 2 + t.y * H + dy;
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
      if (t.outline && t.outlineWidth > 0) {
        g.lineJoin = "round";
        g.lineWidth = t.outlineWidth * unit * 2;
        g.strokeStyle = t.outlineColor;
        g.strokeText(l, left, y);
        g.shadowColor = "transparent";
      }
      g.fillStyle = t.color;
      g.fillText(l, left, y);
    });
    g.restore();
    return quad(cx, cy, ((bw / 2 + pad) * scale), ((bh / 2 + pad * 0.6) * scale), 0);
  }

  /**
   * Draw the frame at time t into g (sized W×H in project pixels; the caller sets a
   * transform for previews). getSource(clip, srcTime) returns {img,w,h} or null.
   * Returns hit boxes for overlays: [{clip, quad}] top-most last.
   */
  function renderFrame(g, p, t, W, H, getSource) {
    const hits = [];
    g.save();
    g.globalAlpha = 1;
    g.fillStyle = p.settings.bg || "#000";
    g.fillRect(0, 0, W, H);
    const main = mainClips(p);
    const mainTrack = p.tracks.find((x) => x.id === "main");
    const active = main.filter((c) => t >= c.start - 1e-9 && t < clipEnd(c) - 1e-9);
    const srcFor = (c) => getSource(c, c.in + (t - c.start) * c.speed);
    const drawPlain = (c, alpha, xf) => {
      const local = t - c.start;
      const a = alpha * fadeAlpha(c, local);
      if (c.type === "text") { const q = drawText(g, c, W, H, local, a); if (q) hits.push({ clip: c, quad: q }); return; }
      const s = srcFor(c);
      if (s && a > 0) hits.push({ clip: c, quad: drawVisual(g, c, s, W, H, a, xf), main: true });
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
      if (!tr || tr.muted || c.muted) continue;
      if (c.type === "audio" || (c.type === "video" && !c.detached)) {
        const m = mediaOf(p, c);
        if (!m || !mediaInfo(m.id)) continue;
        out.push({ c, gain: (c.volume ?? 1) * (tr.volume ?? 1), duckable: tr.kind === "audio" });
      }
    }
    return out;
  }
  /** Gain of clip c at timeline time t (fades, main-track transitions, ducking). */
  function envelope(p, item, t, voiced) {
    const c = item.c;
    const local = t - c.start, d = clipDur(c);
    let g = item.gain;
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
      const offset = got.offset0 + (s0 - c.start) * (got.timeScale || 1);
      const durBuf = (s1 - s0) * (got.timeScale || 1);
      if (offset >= got.buffer.duration) continue;
      src.start(at(s0), Math.max(0, offset), Math.max(0.001, durBuf));
      nodes.push(src, gain);
    }
    return nodes;
  }

  /** WSOLA time stretch of buffer[a..b] seconds by `speed` (pitch kept). */
  function timeStretch(buffer, a, b, speed) {
    const sr = buffer.sampleRate, ch = buffer.numberOfChannels;
    const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(buffer.length, Math.ceil(b * sr));
    const inLen = Math.max(0, i1 - i0);
    const outLen = Math.max(1, Math.round(inLen / speed));
    const out = new AudioBuffer({ numberOfChannels: ch, length: outLen, sampleRate: sr });
    const N = 2048, Hs = N / 2, tol = 512;
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const ins = [], outs = [];
    for (let k = 0; k < ch; k++) { ins.push(buffer.getChannelData(k).subarray(i0, i1)); outs.push(out.getChannelData(k)); }
    const mono = ins[0];
    const norm = new Float32Array(outLen + N);
    let prevPos = 0;
    for (let o = 0; o < outLen; o += Hs) {
      const ideal = Math.round(o * speed);
      let best = ideal;
      if (o > 0) {
        // Match the continuation of the previous grain.
        const ref = prevPos + Hs;
        let bestScore = -Infinity;
        for (let d = -tol; d <= tol; d += 8) {
          const cand = ideal + d;
          if (cand < 0 || cand + N > inLen) continue;
          let s = 0;
          for (let i = 0; i < N; i += 16) { const r = ref + i < inLen ? mono[ref + i] : 0; s += r * mono[cand + i]; }
          if (s > bestScore) { bestScore = s; best = cand; }
        }
      }
      best = clamp(best, 0, Math.max(0, inLen - 1));
      for (let k = 0; k < ch; k++) {
        const src = ins[k], dst = outs[k];
        for (let i = 0; i < N && o + i < outLen; i++) {
          const si = best + i;
          if (si >= inLen) break;
          dst[o + i] += src[si] * win[i];
        }
      }
      for (let i = 0; i < N && o + i < outLen; i++) norm[o + i] += win[i];
      prevPos = best;
    }
    for (let k = 0; k < ch; k++) { const d = outs[k]; for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) d[i] /= norm[i]; }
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

  Object.assign(NS, {
    ASPECTS, RESOLUTIONS, FONTS, CLIP_DEFAULTS, TEXT_DEFAULTS,
    dims, uid, newProject, clipDur, clipEnd, mainClips, layout, duration, isVisual, trackOf, mediaOf,
    renderFrame, drawText, scheduleAudio, audioClips, timeStretch, peaks, clamp,
  });
})();
