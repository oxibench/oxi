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

  async function toH264(file, opts = {}) {
    const { onProgress = () => {}, cancelled = () => false } = opts;
    const p = await probe(file);
    if (!p) return null;
    const { d, info } = p;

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
    // opts.bpp (bits per pixel per frame) sets the bitrate for a copy people keep (Compress
    // video); without it the copy is a near-lossless intermediate for the engine.
    const bpp = Number(opts.bpp) > 0 ? Number(opts.bpp) : 0;
    const vbps = bpp
      ? Math.min(40e6, Math.max(150e3, Math.round(W * H * fps * bpp)))
      : Math.min(40e6, Math.max(2e6, Math.round(W * H * fps * 0.2)));
    const picked = await NS.pickCodecs("mp4", W, H, fps, vbps, 128000);
    if (!picked || !picked.video) return null;

    const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
    const g = canvas.getContext("2d");
    const mux = new NS.Mp4Muxer({ video: { codec: picked.video.codec, width: W, height: H, timescale: 90000 }, audio: null });
    let err = null;
    const venc = new VideoEncoder({ output: (chunk, meta) => mux.addVideo(chunk, meta), error: (e) => { err = e; } });
    venc.configure(picked.video);
    const src = new NS.DecoderSource(file, { ...info, bytes: d.bytes });
    const n = Math.max(1, Math.round((b - a) * fps));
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
        g.save();
        g.translate(W / 2, H / 2);
        if (rot) g.rotate((rot * Math.PI) / 180);
        const dw = swap ? H : W, dh = swap ? W : H;
        g.drawImage(frame, -dw / 2, -dh / 2, dw, dh);
        g.restore();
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

  Object.assign(NS, { browserDecodes, toH264, framesAt });
})();
