/* Oxibench video editor · export.
 *
 * WebCodecs path (faster than real time): every output frame is composed by renderFrame()
 * from frames decoded at exact source times (DecoderSource, or SeekSource for files WebCodecs
 * cannot demux), encoded with VideoEncoder, the mix rendered by OfflineAudioContext and
 * encoded with AudioEncoder, then muxed by Mp4Muxer / WebmMuxer.
 * GIF: the same frame loop at a small size into our own GIF encoder (median-cut palette, LZW).
 * The real-time MediaRecorder fallback lives in video.js (it reuses the live player). */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  class Cancelled extends Error { constructor() { super("Export cancelled."); this.code = "E-CANCELLED"; } }

  /* ------------------------------------------------------------ codec choice */
  function avcLevel(W, H, fps) {
    const mbs = Math.ceil(W / 16) * Math.ceil(H / 16), rate = mbs * fps;
    const L = [[0x1f, 3600, 108000], [0x20, 5120, 216000], [0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600]];
    for (const [lvl, f, r] of L) if (mbs <= f && rate <= r) return lvl;
    return 0x34;
  }
  const hex = (n) => n.toString(16).padStart(2, "0");
  async function firstSupported(list, check) {
    for (const c of list) {
      try { const r = await check(c); if (r && r.supported) return r.config; } catch { /* next */ }
    }
    return null;
  }
  /** Encoder configs for a container, or null when this browser cannot encode it. */
  async function pickCodecs(format, W, H, fps, vbps, abps, bitrateMode) {
    if (typeof VideoEncoder === "undefined") return null;
    const lvl = avcLevel(W, H, fps);
    const vlist = format === "mp4"
      ? [`avc1.6400${hex(lvl)}`, `avc1.4d00${hex(lvl)}`, `avc1.4200${hex(lvl)}`, "vp09.00.40.08", "av01.0.08M.08"]
      : ["vp09.00.40.08", "av01.0.08M.08", "vp8"];
    const video = await firstSupported(vlist, (codec) => VideoEncoder.isConfigSupported({
      codec, width: W, height: H, bitrate: vbps, framerate: fps, latencyMode: "quality", ...(bitrateMode ? { bitrateMode } : {}),
      ...(codec.startsWith("avc1") ? { avc: { format: "avc" } } : {}),
    }));
    if (!video) return null;
    let audio = null;
    if (typeof AudioEncoder !== "undefined") {
      const alist = format === "mp4" ? ["mp4a.40.2", "opus"] : ["opus"];
      audio = await firstSupported(alist, (codec) => AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: abps }));
    }
    return { video, audio };
  }
  /** Is 4K possible here (for the resolution menu)? */
  async function canEncode(format, W, H, fps) { return Boolean(await pickCodecs(format, W, H, fps, 8e6, 128000)); }

  /** Encoder delay (priming samples) of an AAC encoder: encode a tone, decode it, find its start. */
  const delayCache = new Map();
  async function measureDelay(cfg) {
    if (delayCache.has(cfg.codec)) return delayCache.get(cfg.codec);
    let delay = 0;
    try {
      const chunks = [];
      let meta = null;
      const enc = new AudioEncoder({ output: (c, m) => { chunks.push(c); if (m && m.decoderConfig) meta = m.decoderConfig; }, error: () => {} });
      enc.configure(cfg);
      const n = 48000 / 5;
      const d = new Float32Array(n * 2);
      for (let k = 0; k < n; k++) d[k] = d[k + n] = 0.5 * Math.sin((2 * Math.PI * 1000 * k) / 48000);
      const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: 0, data: d });
      enc.encode(ad); ad.close();
      await enc.flush(); enc.close();
      const pcm = [];
      const dec = new AudioDecoder({ output: (a) => { const x = new Float32Array(a.numberOfFrames); a.copyTo(x, { planeIndex: 0, format: "f32-planar" }); pcm.push(x); a.close(); }, error: () => {} });
      dec.configure({ codec: cfg.codec, sampleRate: 48000, numberOfChannels: 2, ...(meta && meta.description ? { description: meta.description } : {}) });
      for (const c of chunks) dec.decode(c);
      await dec.flush(); dec.close();
      let i = 0;
      outer: for (const x of pcm) { for (let k = 0; k < x.length; k++, i++) if (Math.abs(x[k]) > 0.05) break outer; }
      delay = i < 48000 / 5 ? Math.max(0, i - 1) : 0; // the test tone first passes 0.05 at sample 1
    } catch { delay = 0; }
    delayCache.set(cfg.codec, delay);
    return delay;
  }

  /* ------------------------------------------------------------ reversed clips */
  /** Frames for a clip that plays backwards. Decoders only run forwards, so each refill decodes
   *  a short stretch ending at the requested time and keeps it as bitmaps (bounded memory). */
  class BackwardCache {
    constructor(step, W, H) { this.step = Math.max(1e-3, step); this.W = W; this.H = H; this.items = []; this.lo = Infinity; this.hi = -Infinity; }
    find(t) {
      if (t < this.lo - 1e-4 || t > this.hi + 1e-4) return null;
      let best = null;
      for (const it of this.items) if (it.ts <= t + 5e-4 && (!best || it.ts > best.ts)) best = it;
      return best || this.items[0] || null;
    }
    async get(src, t, signal) {
      const hit = this.find(t);
      if (hit) return hit.img;
      this.clear();
      const one = Math.max(1, this.W * this.H * 4);
      const K = Math.max(4, Math.min(30, Math.floor((256 * 1024 * 1024) / one)));
      const lo = Math.max(0, t - this.step * (K - 1));
      for (let k = 0; k < K; k++) {
        if (signal && signal.aborted) throw new Cancelled();
        const x = Math.min(t, lo + k * this.step);
        const f = await src.frameAt(x);
        if (!f) continue;
        const ts = typeof f.timestamp === "number" && src.kind === "decoder" ? f.timestamp / 1e6 : x;
        if (this.items.length && Math.abs(this.items[this.items.length - 1].ts - ts) < 1e-6) continue;
        const fw = f.displayWidth || f.videoWidth || f.width, fh = f.displayHeight || f.videoHeight || f.height;
        const s = Math.min(1, Math.max(this.W / fw, this.H / fh));
        const img = await createImageBitmap(f, s < 1 ? { resizeWidth: Math.max(1, Math.round(fw * s)), resizeHeight: Math.max(1, Math.round(fh * s)), resizeQuality: "high" } : {});
        this.items.push({ ts, img, w: fw, h: fh });
        if (x >= t) break;
      }
      this.lo = lo; this.hi = t;
      const hit2 = this.find(t);
      return hit2 ? hit2.img : null;
    }
    clear() { for (const it of this.items) { try { it.img.close(); } catch { /* closed */ } } this.items = []; this.lo = Infinity; this.hi = -Infinity; }
  }

  /* ------------------------------------------------------------ frame loop */
  /**
   * Calls onFrame(canvas, index, time) for each frame of [a, b) at fps, size W×H.
   * env: { project, media(id) -> {blob,url,bitmap,...}, signal }.
   */
  async function renderFrames(env, opts, onFrame) {
    const { W, H, fps, a, b } = opts;
    const p = env.project;
    const { W: PW, H: PH } = NS.dims(p.settings);
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
    const g = canvas.getContext("2d", { alpha: false, willReadFrequently: Boolean(opts.readback) });
    g.imageSmoothingQuality = "high";
    const sources = new Map();
    const backward = new Map();
    const n = Math.max(1, Math.round((b - a) * fps));
    const rotCanvas = new Map();
    try {
      for (let i = 0; i < n; i++) {
        if (env.signal && env.signal.aborted) throw new Cancelled();
        const t = a + i / fps;
        // Fetch frames for every visible video clip first (async), then draw synchronously.
        const frames = new Map();
        for (const c of p.clips) {
          if (c.type !== "video" || t < c.start - 1e-9 || t >= NS.clipEnd(c) - 1e-9) continue;
          const tr = NS.trackOf(p, c);
          if (tr && tr.hidden) continue;
          const m = env.media(c.media);
          if (!m || !m.blob) continue;
          let src = sources.get(c.id);
          if (!src) { src = await NS.openSource(m); sources.set(c.id, src); }
          const st = Math.max(0, Math.min(NS.srcTime(c, t - c.start), Math.max(0, ((m.info && m.info.duration) || 1e9) - 1e-3)));
          let img;
          const read = (s) => {
            if (!c.reverse) return s.frameAt(st);
            let bc = backward.get(c.id);
            if (!bc) { bc = new BackwardCache(NS.speedAt(c, t - c.start) / fps, W, H); backward.set(c.id, bc); }
            return bc.get(s, st, env.signal);
          };
          try { img = await read(src); }
          catch (e) {
            if (src.kind !== "decoder") throw e;
            // The hardware decoder gave up on this file: fall back to seeking the element.
            src.close();
            src = new NS.SeekSource(m.url); src.kind = "seek";
            sources.set(c.id, src);
            if (backward.has(c.id)) backward.get(c.id).clear();
            img = await read(src);
          }
          if (!img) continue;
          const rot = src.kind === "decoder" && m.demux && m.demux.video ? m.demux.video.rotation || 0 : 0;
          let w = img.displayWidth || img.videoWidth || img.width, h = img.displayHeight || img.videoHeight || img.height;
          if (rot) {
            const q = rot === 90 || rot === 270;
            let rc = rotCanvas.get(c.id);
            if (!rc) { rc = new OffscreenCanvas(q ? h : w, q ? w : h); rotCanvas.set(c.id, rc); }
            const rg = rc.getContext("2d");
            rg.setTransform(1, 0, 0, 1, rc.width / 2, rc.height / 2);
            rg.rotate((rot * Math.PI) / 180);
            rg.drawImage(img, -w / 2, -h / 2, w, h);
            img = rc; w = rc.width; h = rc.height;
          }
          frames.set(c.id, { img, w, h });
        }
        // Close sources of clips that are over.
        for (const [id, src] of sources) {
          const c = p.clips.find((x) => x.id === id);
          if (!c || NS.clipEnd(c) < t - 1e-6) { src.close(); sources.delete(id); if (backward.has(id)) { backward.get(id).clear(); backward.delete(id); } }
        }
        g.setTransform(W / PW, 0, 0, H / PH, 0, 0);
        NS.renderFrame(g, p, t, PW, PH, (c) => {
          if (c.type === "video") return frames.get(c.id) || null;
          if (c.type === "image") { const m = env.media(c.media); return m && m.bitmap ? { img: m.bitmap, w: m.bitmap.width, h: m.bitmap.height } : null; }
          return null;
        }, { export: true });
        await onFrame(canvas, i, t, n);
      }
    } finally {
      for (const s of sources.values()) s.close();
      for (const bc of backward.values()) bc.clear();
    }
  }

  /* ------------------------------------------------------------ audio mix */
  async function renderMix(env, a, b, sampleRate = 48000) {
    if (env.prepareAudio) await env.prepareAudio(a, b); // pitch-true speed changes are rendered first
    const len = Math.max(1, Math.ceil((b - a) * sampleRate));
    const oac = new OfflineAudioContext(2, len, sampleRate);
    NS.scheduleAudio(oac, oac.destination, env.project, a, b, 0, (id) => env.audioOf(id), (c) => env.bufferFor(c, oac));
    return oac.startRendering();
  }

  /* ------------------------------------------------------------ WebCodecs export */
  async function exportWebCodecs(env, opts) {
    const { format, W, H, fps, vbps, abps, a, b, onProgress } = opts;
    // A size limit asks for a constant bitrate, so busy footage cannot overshoot it (variable when unsupported).
    const picked = (opts.constant && await pickCodecs(format, W, H, fps, vbps, abps, "constant")) || await pickCodecs(format, W, H, fps, vbps, abps);
    if (!picked) { const e = new Error("This browser cannot encode video with WebCodecs."); e.code = "E-VIDEO-NO-ENCODER"; throw e; }
    const vcfg = picked.video, acfg = picked.audio;
    const Mux = format === "mp4" ? NS.Mp4Muxer : NS.WebmMuxer;
    const mux = new Mux({
      video: { codec: vcfg.codec, width: W, height: H, timescale: 90000 },
      duration: b - a,
      audio: acfg ? { codec: acfg.codec, sampleRate: 48000, channels: 2, duration: b - a, priming: format === "mp4" && acfg.codec.startsWith("mp4a") ? await measureDelay(acfg) : 0 } : null,
    });
    const started = performance.now();
    let err = null;

    // Audio first: render the mix, then encode it in 20 ms pieces.
    if (acfg) {
      onProgress({ phase: "audio", done: 0, total: 1 });
      const mix = await renderMix(env, a, b, 48000);
      if (env.signal && env.signal.aborted) throw new Cancelled();
      const aenc = new AudioEncoder({ output: (chunk, meta) => mux.addAudio(chunk, meta), error: (e) => { err = e; } });
      aenc.configure(acfg);
      const L = mix.getChannelData(0), R = mix.getChannelData(1);
      const step = 960;
      for (let i = 0; i < mix.length; i += step) {
        const n = Math.min(step, mix.length - i);
        const data = new Float32Array(n * 2);
        data.set(L.subarray(i, i + n), 0);
        data.set(R.subarray(i, i + n), n);
        const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
        aenc.encode(ad);
        ad.close();
        if (aenc.encodeQueueSize > 64) await new Promise((r) => setTimeout(r, 0));
      }
      await aenc.flush();
      aenc.close();
      if (err) throw err;
    }

    const venc = new VideoEncoder({ output: (chunk, meta) => mux.addVideo(chunk, meta), error: (e) => { err = e; } });
    venc.configure(vcfg);
    const gop = Math.max(1, Math.round(fps * 2));
    const frameUs = 1e6 / fps;
    await renderFrames(env, { W, H, fps, a, b }, async (canvas, i, t, n) => {
      if (err) throw err;
      const vf = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      venc.encode(vf, { keyFrame: i % gop === 0 });
      vf.close();
      while (venc.encodeQueueSize > 4) await new Promise((r) => { venc.addEventListener("dequeue", r, { once: true }); setTimeout(r, 100); });
      const el = (performance.now() - started) / 1000;
      onProgress({ phase: "video", done: i + 1, total: n, elapsed: el });
    });
    await venc.flush();
    venc.close();
    if (err) throw err;
    const blob = mux.finish();
    return { blob, codecs: { video: vcfg.codec, audio: acfg ? acfg.codec : null }, seconds: (performance.now() - started) / 1000 };
  }

  /* ------------------------------------------------------------ PNG frame */
  async function exportFrame(env, t, W, H) {
    let out = null;
    const fps = 1000;
    await renderFrames(env, { W, H, fps, a: t, b: t + 1 / fps }, async (canvas) => {
      out = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/png" }) : await new Promise((r) => canvas.toBlob(r, "image/png"));
    });
    return out;
  }

  /* ------------------------------------------------------------ GIF */
  async function exportGif(env, { W, H, fps, a, b, onProgress }) {
    const frames = [];
    await renderFrames(env, { W, H, fps, a, b, readback: true }, async (canvas, i, t, n) => {
      const g = canvas.getContext("2d");
      frames.push(g.getImageData(0, 0, W, H).data.slice());
      onProgress({ phase: "video", done: i + 1, total: n });
      if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    });
    onProgress({ phase: "gif", done: 0, total: 1 });
    await new Promise((r) => setTimeout(r, 0));
    return encodeGif(frames, W, H, fps, env.signal);
  }

  /** Median-cut palette over samples of all frames. */
  function palette(frames, maxColors = 256) {
    const samples = [];
    const per = Math.max(1, Math.floor((frames.length * frames[0].length) / 4 / 60000));
    for (const f of frames) for (let i = 0; i < f.length; i += 4 * per) samples.push((f[i] << 16) | (f[i + 1] << 8) | f[i + 2]);
    let boxes = [samples];
    while (boxes.length < maxColors) {
      let bi = -1, bestRange = 0, bestCh = 0;
      boxes.forEach((bx, i) => {
        if (bx.length < 2) return;
        for (let ch = 0; ch < 3; ch++) {
          const sh = 16 - ch * 8;
          let lo = 255, hi = 0;
          for (const c of bx) { const v = (c >> sh) & 255; if (v < lo) lo = v; if (v > hi) hi = v; }
          if (hi - lo > bestRange) { bestRange = hi - lo; bi = i; bestCh = ch; }
        }
      });
      if (bi < 0 || bestRange < 2) break;
      const bx = boxes[bi];
      const sh = 16 - bestCh * 8;
      bx.sort((x, y) => ((x >> sh) & 255) - ((y >> sh) & 255));
      const mid = bx.length >> 1;
      boxes.splice(bi, 1, bx.slice(0, mid), bx.slice(mid));
    }
    const pal = boxes.map((bx) => {
      let r = 0, g = 0, b = 0;
      for (const c of bx) { r += (c >> 16) & 255; g += (c >> 8) & 255; b += c & 255; }
      const n = bx.length || 1;
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    });
    while (pal.length < 2) pal.push([0, 0, 0]);
    return pal;
  }
  function lzw(indices, minCode) {
    const out = [];
    let cur = 0, bits = 0;
    const emit = (code, size) => { cur |= code << bits; bits += size; while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; } };
    const clear = 1 << minCode, eoi = clear + 1;
    let size = minCode + 1, next = eoi + 1;
    let dict = new Map();
    emit(clear, size);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = prefix * 4096 + k;
      const hit = dict.get(key);
      if (hit !== undefined) { prefix = hit; continue; }
      emit(prefix, size);
      if (next < 4096) {
        dict.set(key, next++);
        if (next > 1 << size && size < 12) size++;
      } else {
        emit(clear, size);
        dict = new Map(); size = minCode + 1; next = eoi + 1;
      }
      prefix = k;
    }
    emit(prefix, size);
    emit(eoi, size);
    if (bits > 0) out.push(cur & 255);
    return out;
  }
  async function encodeGif(frames, W, H, fps, signal) {
    const pal = palette(frames);
    const bitsPer = Math.max(1, Math.ceil(Math.log2(pal.length)));
    const size = 1 << bitsPer;
    const cache = new Int16Array(32768).fill(-1);
    const nearest = (r, g, b) => {
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let v = cache[key];
      if (v >= 0) return v;
      let best = 0, bd = Infinity;
      for (let i = 0; i < pal.length; i++) { const p = pal[i]; const d = (p[0] - r) ** 2 * 2 + (p[1] - g) ** 2 * 4 + (p[2] - b) ** 2 * 3; if (d < bd) { bd = d; best = i; } }
      cache[key] = best;
      return best;
    };
    const parts = [];
    const head = [...new TextEncoder().encode("GIF89a"), W & 255, W >> 8, H & 255, H >> 8, 0xf0 | (bitsPer - 1), 0, 0];
    parts.push(new Uint8Array(head));
    const ct = new Uint8Array(size * 3);
    pal.forEach((p, i) => ct.set(p, i * 3));
    parts.push(ct);
    parts.push(new Uint8Array([0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0]));
    const minCode = Math.max(2, bitsPer);
    const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    for (let f = 0; f < frames.length; f++) {
      if (signal && signal.aborted) throw new Cancelled();
      const px = frames[f];
      const idx = new Uint8Array(W * H);
      for (let y = 0, i = 0; y < H; y++) {
        for (let x = 0; x < W; x++, i++) {
          const d = (BAYER[((y & 3) << 2) | (x & 3)] - 7.5) * 1.6;
          const r = Math.max(0, Math.min(255, px[i * 4] + d)), g = Math.max(0, Math.min(255, px[i * 4 + 1] + d)), b = Math.max(0, Math.min(255, px[i * 4 + 2] + d));
          idx[i] = nearest(r | 0, g | 0, b | 0);
        }
      }
      // Delays are whole centiseconds: spread the rounding so the total length is exact.
      const delayCs = Math.round((100 * (f + 1)) / fps) - Math.round((100 * f) / fps);
      parts.push(new Uint8Array([0x21, 0xf9, 4, 0, delayCs & 255, delayCs >> 8, 0, 0]));
      parts.push(new Uint8Array([0x2c, 0, 0, 0, 0, W & 255, W >> 8, H & 255, H >> 8, 0]));
      const data = lzw(idx, minCode);
      const sub = [minCode];
      for (let i = 0; i < data.length; i += 255) { const n = Math.min(255, data.length - i); sub.push(n); for (let k = 0; k < n; k++) sub.push(data[i + k]); }
      sub.push(0);
      parts.push(new Uint8Array(sub));
      if (f % 3 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    parts.push(new Uint8Array([0x3b]));
    return new Blob(parts, { type: "image/gif" });
  }

  Object.assign(NS, { measureDelay, pickCodecs, canEncode, renderFrames, renderMix, exportWebCodecs, exportFrame, exportGif, encodeGif, Cancelled });
})();
