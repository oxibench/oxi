/* Oxibench · an H.264 copy of a stretch of video, made by the browser.
 *
 * The Rust engine decodes H.264, VP8, VP9 and AV1 pictures. iPhones record HEVC (H.265), which has
 * no pure-Rust decoder, but Safari and Chrome/Edge on macOS and Windows decode it with WebCodecs.
 * The frame tools (Grab frame, Extract frames, Make GIF) use this to turn the part of the clip they
 * need into H.264 and give that to the engine, so the result is the same as for any other video.
 *
 *   OXI_VIDEO.browserDecodes(file)                        -> Promise<boolean>
 *   OXI_VIDEO.toH264(file, { start, end, maxWidth, maxSide, fps, bpp, onProgress, cancelled }) -> Promise<File | null>
 *     start/end in seconds of the clip; null when this browser cannot decode the video.
 *     maxWidth / maxSide (short side) scale down, fps caps the rate, bpp sets the bitrate
 *     (Compress video); without bpp the copy is a high-bitrate intermediate for the engine.
 *     Frames are drawn upright (the track's display rotation is applied). No sound: the frame
 *     tools do not use it.
 *   OXI_VIDEO.toApng(file, { start, end, maxWidth, fps, check, onProgress, cancelled }) -> Promise<File | null>
 *     The same stretch as lossless animated PNG frames (Make GIF: no H.264 step that halves colour
 *     resolution). check(W, H, frames) may throw before any frame is decoded.
 *   OXI_VIDEO.frameTimes(file) -> Promise<{ times, width, height } | null>
 *     Every frame's time (seconds from the clip's start), for "every Nth frame" as stills.
 *   OXI_VIDEO.framesAt(file, times, { type, onProgress, cancelled }) -> Promise<Blob[] | null>
 *     Upright stills at those clip times, straight from the decoder (no second lossy encode);
 *     type "image/png" or "image/jpeg". null when this browser cannot decode the video.
 * Reuses the video editor's demuxer, decoder source, encoder choice and MP4 muxer. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const HELPERS = ["video-media", "video-mux", "video-export"];
  const loading = new Map();

  function load(name) {
    if (loading.has(name)) return loading.get(name);
    const p = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = new URL(`editors/${name}.js`, document.baseURI).href;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(navigator.onLine === false
        ? "The video decoder has not been downloaded on this device yet. Connect once to use it offline."
        : `Could not load editors/${name}.js. Check your connection and try again.`));
      document.head.append(s);
    });
    loading.set(name, p);
    p.catch(() => loading.delete(name));
    return p;
  }
  async function ready() {
    if (NS.demux && NS.DecoderSource && NS.Mp4Muxer && NS.pickCodecs) return;
    for (const n of HELPERS) await load(n);
  }

  /** The demuxed video track when WebCodecs here can decode it, else null. */
  async function probe(file) {
    if (typeof VideoDecoder === "undefined" || typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
    await ready();
    let d = null;
    try { d = await NS.demux(file); } catch { return null; }
    const info = d && d.video;
    if (!info || !info.samples || !info.samples.length) return null;
    if (!(await NS.DecoderSource.supported(info))) return null;
    return { d, info };
  }

  async function browserDecodes(file) {
    try { return Boolean(await probe(file)); } catch { return false; }
  }

  const cancelledError = () => Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" });

  /** The stretch to make: start/end, frame rate and upright output size (null if unknown size). */
  function stretch(info, opts) {
    // Clip timing from the samples: first presentation time, length and frame rate.
    const pts = info.samples.map((s) => s.pts).filter(Number.isFinite).sort((x, y) => x - y);
    const lastSample = info.samples.reduce((m, s) => (s.pts > m.pts ? s : m), info.samples[0]);
    const t0 = pts[0] || 0;
    const length = Math.max(0, lastSample.pts + (lastSample.dur || 0) - t0);
    const rate = length > 0 ? pts.length / length : 30;
    // opts.fps caps the rate (a GIF needs no more than it shows).
    const cap = Number(opts.fps) > 0 ? Number(opts.fps) : 60;
    const fps = Math.min(60, cap, Math.max(1, Math.round(rate * 1000) / 1000));
    const a = Math.max(0, Math.min(Number(opts.start) || 0, length));
    const b = Math.min(length, Number.isFinite(Number(opts.end)) ? Number(opts.end) : length);
    if (!(b > a)) {
      throw Object.assign(new Error(`The video is ${length.toFixed(2)} s long; that time is past its end.`), { code: "E-VIDEO-TIME" });
    }

    // Upright output size, even for the encoder.
    const rot = info.rotation || 0;
    const swap = rot === 90 || rot === 270;
    const srcW = info.width || 0, srcH = info.height || 0;
    if (!(srcW > 0 && srcH > 0)) return null;
    let W = (swap ? srcH : srcW) & ~1, H = (swap ? srcW : srcH) & ~1;
    if (W < 2 || H < 2 || W * H > 8192 * 8192) {
      throw Object.assign(new Error(`The video is ${srcW} × ${srcH}, which this browser decoder cannot handle.`), { code: "E-VIDEO-SIZE" });
    }
    // opts.maxWidth scales down (never up): a GIF of a 4K phone clip needs only GIF-sized frames.
    const maxW = Number(opts.maxWidth) || 0;
    if (maxW >= 2 && W > maxW) {
      H = Math.max(2, Math.round((H * maxW) / W) & ~1);
      W = maxW & ~1;
    }
    // opts.maxSide caps the short side (720 = 720p, portrait or landscape), never scaling up.
    const maxSide = Number(opts.maxSide) || 0;
    if (maxSide >= 2 && Math.min(W, H) > maxSide) {
      const k = maxSide / Math.min(W, H);
      W = Math.max(2, Math.round(W * k) & ~1);
      H = Math.max(2, Math.round(H * k) & ~1);
    }
    const n = Math.max(1, Math.round((b - a) * fps));
    // Draws a decoded frame upright, scaled to W × H.
    const draw = (g, frame) => {
      g.save();
      g.translate(W / 2, H / 2);
      if (rot) g.rotate((rot * Math.PI) / 180);
      const dw = swap ? H : W, dh = swap ? W : H;
      g.drawImage(frame, -dw / 2, -dh / 2, dw, dh);
      g.restore();
    };
    return { t0, a, b, fps, W, H, n, draw };
  }

  const canvasOf = (W, H) => (typeof OffscreenCanvas === "function" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H }));

  async function toH264(file, opts = {}) {
    const { onProgress = () => {}, cancelled = () => false } = opts;
    const p = await probe(file);
    if (!p) return null;
    const { d, info } = p;
    let st = stretch(info, opts);
    if (!st) return null;
    // opts.videoBytes (a file size goal) sets the bitrate; a picture too big for it is made smaller, since a
    // sharp small frame looks better than a blocky large one.
    const goalRate = (s) => (Number(opts.videoBytes) * 8) / (s.n / s.fps);
    if (opts.videoBytes > 0) {
      for (const side of [1080, 720, 480, 360, 240]) {
        if (goalRate(st) >= st.W * st.H * st.fps * 0.03) break;
        if (Math.min(st.W, st.H) <= side) continue;
        st = stretch(info, { ...opts, maxSide: side });
      }
    }
    const { t0, a, fps, W, H, n, draw } = st;
    // opts.bpp (bits per pixel per frame) sets the bitrate for a copy people keep (Compress
    // video); without it the copy is a near-lossless intermediate for the engine.
    const bpp = Number(opts.bpp) > 0 ? Number(opts.bpp) : 0;
    const vbps = opts.videoBytes > 0
      ? Math.min(40e6, Math.max(40e3, Math.round(goalRate(st))))
      : bpp
      ? Math.min(40e6, Math.max(150e3, Math.round(W * H * fps * bpp)))
      : Math.min(40e6, Math.max(2e6, Math.round(W * H * fps * 0.2)));
    const picked = await NS.pickCodecs("mp4", W, H, fps, vbps, 128000);
    if (!picked || !picked.video) return null;

    const canvas = canvasOf(W, H);
    const g = canvas.getContext("2d");
    const mux = new NS.Mp4Muxer({ video: { codec: picked.video.codec, width: W, height: H, timescale: 90000 }, audio: null });
    let err = null;
    const venc = new VideoEncoder({ output: (chunk, meta) => mux.addVideo(chunk, meta), error: (e) => { err = e; } });
    venc.configure(picked.video);
    const src = new NS.DecoderSource(file, { ...info, bytes: d.bytes });
    const frameUs = 1e6 / fps;
    // A keyframe every 2 s, but never a group the engine cannot decode under its 268 M pixel limit
    // (2 s of 4K60 would be 1 G pixels): the engine decodes one keyframe group at a time.
    const gop = Math.max(1, Math.min(Math.round(fps * 2), Math.floor(200e6 / (W * H))));
    try {
      for (let i = 0; i < n; i++) {
        if (cancelled()) throw cancelledError();
        if (err) throw err;
        const frame = await src.frameAt(t0 + a + i / fps);
        if (!frame) break;
        draw(g, frame);
        const vf = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
        venc.encode(vf, { keyFrame: i % gop === 0 });
        vf.close();
        while (venc.encodeQueueSize > 4) await new Promise((r) => { venc.addEventListener("dequeue", r, { once: true }); setTimeout(r, 100); });
        onProgress(i + 1, n);
      }
      await venc.flush();
      if (err) throw err;
    } finally {
      src.close();
      if (venc.state !== "closed") { try { venc.close(); } catch { /* closed */ } }
    }
    if (!mux.v.samples.length) return null;
    const stem = file.name.replace(/\.[^.]+$/, "") || "video";
    return new File([mux.finish()], `${stem}.mp4`, { type: "video/mp4" });
  }

  /* ---- APNG: lossless frames for the engine (Make GIF), no second lossy encode */
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(parts) {
    let c = 0xffffffff;
    for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, body) {
    const head = new Uint8Array(8);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
    const tail = new Uint8Array(4);
    new DataView(tail.buffer).setUint32(0, crc32([head.subarray(4), body]));
    return [head, body, tail];
  }
  const u32s = (...v) => { const b = new Uint8Array(v.length * 4); const dv = new DataView(b.buffer); v.forEach((x, i) => dv.setUint32(i * 4, x)); return b; };
  async function deflate(bytes) {
    const cs = new CompressionStream("deflate");
    const out = new Response(cs.readable).arrayBuffer();
    const w = cs.writable.getWriter();
    w.write(bytes); w.close();
    return new Uint8Array(await out);
  }

  /** The stretch as an animated PNG (RGB, every frame whole), or null when this browser cannot
   *  decode the video. Options as toH264 (start, end, maxWidth, fps). */
  async function toApng(file, opts = {}) {
    const { onProgress = () => {}, cancelled = () => false } = opts;
    if (typeof CompressionStream !== "function") return null;
    const p = await probe(file);
    if (!p) return null;
    const { d, info } = p;
    const st = stretch(info, opts);
    if (!st) return null;
    const { t0, a, fps, W, H, n, draw } = st;
    if (typeof opts.check === "function") opts.check(W, H, n);
    const canvas = canvasOf(W, H);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    const src = new NS.DecoderSource(file, { ...info, bytes: d.bytes });
    const parts = [];
    const row = W * 3 + 1;
    const raw = new Uint8Array(row * H);
    // Frame delay as a fraction of a second: 1000 / (fps × 1000).
    const den = Math.max(1, Math.min(65535, Math.round(fps * 1000)));
    let seq = 0, frames = 0;
    try {
      for (let i = 0; i < n; i++) {
        if (cancelled()) throw cancelledError();
        const frame = await src.frameAt(t0 + a + i / fps);
        if (!frame) break;
        g.fillStyle = "#000";
        g.fillRect(0, 0, W, H);
        draw(g, frame);
        const px = g.getImageData(0, 0, W, H).data;
        for (let y = 0, o = 0, q = 0; y < H; y++) {
          raw[o++] = 0; // filter: none
          for (let x = 0; x < W; x++, q += 4) { raw[o++] = px[q]; raw[o++] = px[q + 1]; raw[o++] = px[q + 2]; }
        }
        const z = await deflate(raw);
        const fc = new Uint8Array(26);
        const dv = new DataView(fc.buffer);
        dv.setUint32(0, seq++); dv.setUint32(4, W); dv.setUint32(8, H); // x, y offsets stay 0
        dv.setUint16(20, 1000); dv.setUint16(22, den); // dispose none, blend source: bytes 24, 25 = 0
        parts.push(...chunk("fcTL", fc));
        if (frames === 0) parts.push(...chunk("IDAT", z));
        else {
          const body = new Uint8Array(4 + z.length);
          new DataView(body.buffer).setUint32(0, seq++);
          body.set(z, 4);
          parts.push(...chunk("fdAT", body));
        }
        frames++;
        onProgress(i + 1, n);
      }
    } finally {
      src.close();
    }
    if (!frames) return null;
    const ihdr = new Uint8Array(13);
    const dv = new DataView(ihdr.buffer);
    dv.setUint32(0, W); dv.setUint32(4, H);
    ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const stem = file.name.replace(/\.[^.]+$/, "") || "video";
    return new File([sig, ...chunk("IHDR", ihdr), ...chunk("acTL", u32s(frames, 0)), ...parts, ...chunk("IEND", new Uint8Array(0))], `${stem}.png`, { type: "image/apng" });
  }

  /** Clip start, length, upright size and a drawing function shared by both paths. */
  function geometry(info) {
    const pts = info.samples.map((s) => s.pts).filter(Number.isFinite).sort((x, y) => x - y);
    const lastSample = info.samples.reduce((m, s) => (s.pts > m.pts ? s : m), info.samples[0]);
    const t0 = pts[0] || 0;
    const length = Math.max(0, lastSample.pts + (lastSample.dur || 0) - t0);
    const rot = info.rotation || 0;
    const swap = rot === 90 || rot === 270;
    const W = swap ? info.height : info.width, H = swap ? info.width : info.height;
    const draw = (g, frame, w, h) => {
      g.save();
      g.translate(w / 2, h / 2);
      if (rot) g.rotate((rot * Math.PI) / 180);
      const dw = swap ? h : w, dh = swap ? w : h;
      g.drawImage(frame, -dw / 2, -dh / 2, dw, dh);
      g.restore();
    };
    return { t0, length, W, H, draw, count: pts.length };
  }

  async function framesAt(file, times, opts = {}) {
    const { type = "image/png", onProgress = () => {}, cancelled = () => false } = opts;
    const p = await probe(file);
    if (!p) return null;
    const { d, info } = p;
    const geo = geometry(info);
    if (!(geo.W > 0 && geo.H > 0) || geo.W * geo.H > 8192 * 8192) return null;
    for (const t of times) {
      if (!(t >= 0) || t > geo.length + 1e-3) {
        throw Object.assign(new Error(`The video is ${geo.length.toFixed(2)} s long; ${t} s is past its end.`), { code: "E-VIDEO-TIME" });
      }
    }
    const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(geo.W, geo.H) : Object.assign(document.createElement("canvas"), { width: geo.W, height: geo.H });
    const g = canvas.getContext("2d");
    const src = new NS.DecoderSource(file, { ...info, bytes: d.bytes });
    const out = [];
    try {
      // The decoder reads forward; visit the times in order and put the stills back in the asked order.
      const order = times.map((t, i) => [t, i]).sort((x, y) => x[0] - y[0]);
      const stills = new Array(times.length);
      for (const [k, [t, i]] of order.entries()) {
        if (cancelled()) throw cancelledError();
        // The last frame can end a hair before the clip's length.
        const frame = await src.frameAt(geo.t0 + Math.min(t, Math.max(0, geo.length - 1e-3)));
        if (!frame) throw Object.assign(new Error(`No picture at ${t} s.`), { code: "E-VIDEO-TIME" });
        g.clearRect(0, 0, geo.W, geo.H);
        geo.draw(g, frame, geo.W, geo.H);
        stills[i] = canvas.convertToBlob
          ? await canvas.convertToBlob(type === "image/jpeg" ? { type, quality: 0.92 } : { type })
          : await new Promise((r) => canvas.toBlob(r, type, 0.92));
        onProgress(k + 1, times.length);
      }
      out.push(...stills);
    } finally {
      src.close();
    }
    return out;
  }

  /** Presentation times of every frame (seconds from the clip's start, in order) and the upright
   *  size, or null when this browser cannot decode the video. */
  async function frameTimes(file) {
    const p = await probe(file);
    if (!p) return null;
    const geo = geometry(p.info);
    const times = p.info.samples.map((s) => s.pts).filter(Number.isFinite).sort((x, y) => x - y).map((t) => t - geo.t0);
    return { times, width: geo.W, height: geo.H };
  }

  /* ---- camera shake: the picture's movement from frame to frame (for Stabilise) */
  /** Grey copy of a frame at w×h, as floats. */
  function greyOf(g, w, h) {
    const d = g.getImageData(0, 0, w, h).data, out = new Float32Array(w * h);
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return out;
  }
  /** Half-size copy (2×2 average). */
  function half(a, w, h) {
    const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) { const i = 2 * y * w + 2 * x; out[y * w2 + x] = (a[i] + a[i + 1] + a[i + w] + a[i + w + 1]) / 4; }
    return out;
  }
  /** Mean absolute difference of b shifted by (dx, dy) against a, over the middle of the picture. */
  function sad(a, b, w, h, dx, dy, m, step) {
    let s = 0, n = 0;
    for (let y = m; y < h - m; y += step) {
      const yb = y + dy, ra = y * w, rb = yb * w;
      for (let x = m; x < w - m; x += step) { const v = a[ra + x] - b[rb + x + dx]; s += v < 0 ? -v : v; n++; }
    }
    return n ? s / n : Infinity;
  }
  /** The (dx, dy) that best lines b up with a, searching ±r around (cx, cy); with a sub-pixel fit. */
  function bestShift(a, b, w, h, cx, cy, r, m, step) {
    let best = Infinity, bx = cx, by = cy;
    const cost = new Map();
    for (let dy = cy - r; dy <= cy + r; dy++) for (let dx = cx - r; dx <= cx + r; dx++) {
      if (Math.abs(dx) >= m || Math.abs(dy) >= m) continue;
      const v = sad(a, b, w, h, dx, dy, m, step);
      cost.set(`${dx},${dy}`, v);
      if (v < best) { best = v; bx = dx; by = dy; }
    }
    const at = (x, y) => cost.get(`${x},${y}`) ?? sad(a, b, w, h, x, y, m, step);
    const sub = (l, c, r2) => { const den = l - 2 * c + r2; return den > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r2)) / den)) : 0; };
    const fx = Math.abs(bx) + 1 < m ? sub(at(bx - 1, by), best, at(bx + 1, by)) : 0;
    const fy = Math.abs(by) + 1 < m ? sub(at(bx, by - 1), best, at(bx, by + 1)) : 0;
    return [bx, by, bx + fx, by + fy];
  }
  /**
   * Where the picture sits in each frame, relative to the first, sampled `fps` times a second:
   * { fps, x: number[], y: number[] } in fractions of the frame width and height (x grows when the scene moves
   * right). Global shift only (no rotation), found by block matching on a small grey copy, coarse to fine.
   * null when this browser cannot decode the video.
   */
  async function motionPath(file, opts = {}) {
    const { onProgress = () => {}, cancelled = () => false } = opts;
    const p = await probe(file);
    if (!p) return null;
    const { d, info } = p;
    const geo = geometry(info);
    if (!(geo.W > 0 && geo.H > 0)) return null;
    const rate = geo.length > 0 ? geo.count / geo.length : 30;
    const fps = Math.max(2, Math.min(30, Number(opts.fps) || 30, Math.round(rate)));
    // One sample per frame time i / fps that the clip covers (up to 30 minutes).
    const n = Math.max(1, Math.min(Math.round(geo.length * fps), 30 * 60 * fps));
    const w = 256, hh = Math.max(32, Math.round((w * geo.H) / geo.W / 4) * 4);
    const canvas = canvasOf(w, hh);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    const src = new NS.DecoderSource(file, { ...info, bytes: d.bytes });
    const x = [0], y = [0];
    let prev = null, prev2 = null, cx = 0, cy = 0;
    try {
      for (let i = 0; i < n; i++) {
        if (cancelled()) throw cancelledError();
        // Half a frame in, so rounding never lands on the frame before.
        const frame = await src.frameAt(geo.t0 + Math.min((i + 0.5) / fps, Math.max(0, geo.length - 1e-3)));
        if (!frame) break;
        g.clearRect(0, 0, w, hh);
        geo.draw(g, frame, w, hh);
        const cur = greyOf(g, w, hh), cur2 = half(cur, w, hh);
        if (prev) {
          // Coarse: half size, within a fifth of the short side of where the last movement points.
          const m2 = Math.round((Math.min(w, hh) / 2) * 0.2);
          const c0 = bestShift(prev2, cur2, w >> 1, hh >> 1, Math.round(cx / 2), Math.round(cy / 2), m2 - 1, m2, 2);
          // Fine: full size, ±2 around twice the coarse answer.
          const m1 = Math.round(Math.min(w, hh) * 0.2) + 4;
          const c1 = bestShift(prev, cur, w, hh, c0[0] * 2, c0[1] * 2, 2, m1, 1);
          cx = c1[2]; cy = c1[3];
          // What was at x in the last frame is at x + shift in this one: the scene moved by +shift.
          x.push(x[x.length - 1] + c1[2] / w);
          y.push(y[y.length - 1] + c1[3] / hh);
        }
        prev = cur; prev2 = cur2;
        onProgress(i + 1, n);
      }
    } finally {
      src.close();
    }
    const r5 = (v) => Math.round(v * 1e5) / 1e5;
    return { fps, x: x.map(r5), y: y.map(r5) };
  }

  Object.assign(NS, { browserDecodes, toH264, toApng, framesAt, frameTimes, motionPath });
})();
