/* Oxibench video editor · project files.
 *
 * A project file (.oxivideo) is a plain ZIP: project.json plus the media files under media/, stored
 * without recompression (video and sound are already compressed). Any unzip tool can open it. A
 * project can also be saved as project JSON alone (small; the media is linked again by importing the
 * same files, matched by name and size).
 *
 *   OXI_VIDEO.packProject(project, mediaBlobs: Map<id, Blob>, { onProgress, signal }) -> Promise<Blob>
 *   OXI_VIDEO.readProjectFile(file, { limits }) -> Promise<{ project, blobs: Map<id, Blob>, missing: [] }>
 *   OXI_VIDEO.sanitizeProject(obj) -> a clean project, or throws E-VIDEO-PROJECT
 *
 * Hostile input: sizes, entry counts and name lengths are checked before anything is read; the JSON
 * is rebuilt field by field from known keys with finite numbers, so a crafted file cannot inject
 * unknown structure. Only stored and deflated entries are read (deflate through DecompressionStream,
 * with the inflated size capped). */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const fail = (msg, code = "E-VIDEO-PROJECT") => Object.assign(new Error(msg), { code });

  /* ------------------------------------------------------------ CRC-32 */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crcUpdate(crc, u8) { let c = crc ^ 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  async function crcOfBlob(blob, onBytes, signal) {
    let crc = 0;
    const reader = blob.stream().getReader();
    for (;;) {
      if (signal && signal.aborted) { reader.cancel().catch(() => {}); throw Object.assign(new Error("Cancelled."), { code: "E-CANCELLED" }); }
      const { done, value } = await reader.read();
      if (done) break;
      crc = crcUpdate(crc, value);
      if (onBytes) onBytes(value.length);
    }
    return crc;
  }

  /* ------------------------------------------------------------ ZIP writer (stored entries, no ZIP64) */
  const enc = new TextEncoder();
  const LIMIT_ZIP = 0xfffffff0; // 4 GB: plain ZIP offsets are 32-bit
  function dosTime(ms) {
    const d = new Date(ms);
    return { time: ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff, date: ((Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff };
  }
  /** files: [{ name, blob }] -> a ZIP Blob. */
  async function zip(files, { onProgress, signal, stamp = Date.now() } = {}) {
    const total = files.reduce((s, f) => s + f.blob.size, 0);
    if (total > LIMIT_ZIP - 1e6) throw fail("This project's media adds up to more than 4 GB, too much for one project file. Save it without media instead, and keep the media files beside it.", "E-VIDEO-PROJECT-TOO-LARGE");
    const { time, date } = dosTime(stamp);
    const parts = [], central = [];
    let offset = 0, done = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = await crcOfBlob(f.blob, (n) => { done += n; if (onProgress) onProgress(done / Math.max(1, total)); }, signal);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, f.blob.size, true); lh.setUint32(22, f.blob.size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, name, f.blob);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, f.blob.size, true); ch.setUint32(24, f.blob.size, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch.buffer, name);
      offset += 30 + name.length + f.blob.size;
    }
    const cdSize = central.reduce((s, x) => s + x.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
  }

  /* ------------------------------------------------------------ ZIP reader */
  const u8 = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
  /** The entries of a ZIP: [{ name, method, csize, size, dataStart }] (data located lazily). */
  async function unzipIndex(file, { maxEntries = 2000 } = {}) {
    const tailLen = Math.min(file.size, 65557);
    const tail = await u8(file, file.size - tailLen, file.size);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6) { eocd = i; break; }
    if (eocd < 0) throw fail("This is not a project file: it is not a ZIP archive.");
    const dv = new DataView(tail.buffer, tail.byteOffset + eocd, 22);
    const count = dv.getUint16(10, true), cdSize = dv.getUint32(12, true), cdOff = dv.getUint32(16, true);
    if (count > maxEntries) throw fail(`This project file has ${count} entries; at most ${maxEntries} are read.`);
    if (cdOff + cdSize > file.size || cdSize > 8 * 1024 * 1024) throw fail("This project file is damaged (its index points outside the file).");
    const cd = await u8(file, cdOff, cdOff + cdSize);
    const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const out = [];
    const dec = new TextDecoder();
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || view.getUint32(p, true) !== 0x02014b50) throw fail("This project file is damaged (bad index entry).");
      const method = view.getUint16(p + 10, true), csize = view.getUint32(p + 20, true), size = view.getUint32(p + 24, true);
      const nl = view.getUint16(p + 28, true), xl = view.getUint16(p + 30, true), cl = view.getUint16(p + 32, true), lho = view.getUint32(p + 42, true);
      if (p + 46 + nl > cd.length || nl > 1024) throw fail("This project file is damaged (bad file name).");
      const name = dec.decode(cd.subarray(p + 46, p + 46 + nl));
      if (lho + 30 > file.size || lho + csize > file.size) throw fail("This project file is damaged or cut short.");
      out.push({ name, method, csize, size, lho });
      p += 46 + nl + xl + cl;
    }
    return out;
  }
  /** The data of one entry as a Blob (stored: a zero-copy slice; deflate: inflated, at most maxBytes). */
  async function entryBlob(file, e, maxBytes) {
    const lh = new DataView((await u8(file, e.lho, e.lho + 30)).buffer);
    if (lh.getUint32(0, true) !== 0x04034b50) throw fail("This project file is damaged (bad entry header).");
    const start = e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    if (start + e.csize > file.size) throw fail("This project file is cut short.");
    const raw = file.slice(start, start + e.csize);
    if (e.method === 0) return raw;
    if (e.method !== 8) throw fail(`${e.name} in this project file uses a compression this editor cannot read.`);
    if (typeof DecompressionStream !== "function") throw fail("This browser cannot unpack compressed project files. Save the project again from this editor (it stores files uncompressed).");
    if (e.size > maxBytes) throw fail(`${e.name} unpacks to more than this editor can hold.`, "E-VIDEO-TOO-LARGE");
    const reader = raw.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > e.size + 65536) { reader.cancel().catch(() => {}); throw fail(`${e.name} in this project file is damaged (it unpacks to more than its stated size).`); }
      if (n > maxBytes) { reader.cancel().catch(() => {}); throw fail(`${e.name} unpacks to more than this editor can hold.`, "E-VIDEO-TOO-LARGE"); }
      chunks.push(value);
    }
    return new Blob(chunks);
  }

  /* ------------------------------------------------------------ project JSON: rebuilt from known fields */
  const num = (v, def, lo = -1e9, hi = 1e9) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  const str = (v, def, max = 200) => (typeof v === "string" ? v.slice(0, max) : def);
  const bool = (v, def = false) => (typeof v === "boolean" ? v : def);
  const id = (v) => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null);
  const hex = (v, def) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : def);
  const oneOf = (v, list, def) => (list.includes(v) ? v : def);
  function sanitizeProject(o) {
    if (!o || typeof o !== "object" || o.v !== 1 || !Array.isArray(o.clips) || !Array.isArray(o.tracks)) throw fail("This is not an Oxibench video project (project.json is missing or from another program).");
    if (o.clips.length > 20000 || o.tracks.length > 200 || (o.media || []).length > 2000) throw fail("This project is larger than this editor can open.");
    const base = NS.newProject();
    const s = o.settings || {};
    const p = {
      v: 1, name: str(o.name, "Untitled project", 120),
      settings: {
        aspect: oneOf(s.aspect, Object.keys(NS.ASPECTS), "16:9"), res: oneOf(s.res, NS.RESOLUTIONS, 1080),
        fps: oneOf(s.fps, [24, 25, 30, 60], 30), bg: hex(s.bg, "#000000"),
      },
      media: [], tracks: [], clips: [], markers: [], loop: null,
      duck: { on: bool(o.duck && o.duck.on), level: num(o.duck && o.duck.level, 0.3, 0, 1) },
    };
    if (o.captions && typeof o.captions === "object") p.captions = { burn: bool(o.captions.burn, true) };
    // The export queue: at most 12 jobs, each rebuilt from the dialog's known settings.
    const Q = [];
    for (const j of (Array.isArray(o.exportQueue) ? o.exportQueue : []).slice(0, 12)) {
      const q = j && typeof j === "object" && j.opts && typeof j.opts === "object" ? j.opts : null;
      if (!q) continue;
      const format = oneOf(q.format, ["mp4", "webm", "gif", "png", "mp3", "srt", "vtt"], null);
      if (!format) continue;
      Q.push({
        opts: {
          format, res: oneOf(q.res, NS.RESOLUTIONS, null), quality: oneOf(q.quality, ["low", "standard", "high", "max"], "standard"),
          range: oneOf(q.range, ["all", "loop"], "all"), mp3rate: oneOf(q.mp3rate, [128, 192, 256, 320], 192), gifW: oneOf(q.gifW, [320, 480, 640, 800], 480),
          gifFps: oneOf(q.gifFps, [8, 12, 15, 20], 12), fps: oneOf(q.fps, [24, 25, 30, 60], null), aspect: oneOf(q.aspect, ["project", ...Object.keys(NS.ASPECTS)], "project"),
          frame: oneOf(q.frame, ["blur", "fit", "fill"], "fit"), preset: typeof q.preset === "string" && /^[a-z]{1,20}$/.test(q.preset) ? q.preset : null,
          limitMB: num(q.limitMB, 0, -1, 100000), customMB: num(q.customMB, 50, 1, 100000),
        },
        tag: typeof j.tag === "string" && /^[\w-]{0,40}$/.test(j.tag) ? j.tag : "", label: str(j.label, format.toUpperCase(), 120),
      });
    }
    if (Q.length) p.exportQueue = Q;
    // LUTs: at most 32, each a base64 table whose length matches its size exactly (video-grade.js).
    const lutIds = new Set();
    for (const L of (Array.isArray(o.luts) ? o.luts : []).slice(0, 32)) {
      if (!L || !id(L.id) || lutIds.has(L.id) || !Number.isInteger(L.size) || !NS.lutFromString || !NS.lutFromString(L.data, L.size)) continue;
      (p.luts = p.luts || []).push({ id: L.id, name: str(L.name, "LUT", 80), size: L.size, data: L.data });
      lutIds.add(L.id);
    }
    for (const m of o.media || []) {
      if (!m || !id(m.id)) continue;
      p.media.push({ id: m.id, name: str(m.name, "media", 255), kind: oneOf(m.kind, ["video", "image", "audio"], "video"), size: num(m.size, 0, 0, 1e13), mime: str(m.mime, "", 100),
        duration: num(m.duration, 0, 0, 86400), width: num(m.width, 0, 0, 1e5), height: num(m.height, 0, 0, 1e5), hasAudio: bool(m.hasAudio) });
    }
    const trackIds = new Set();
    for (const t of o.tracks) {
      if (!t || !id(t.id) || trackIds.has(t.id)) continue;
      const kind = oneOf(t.kind, ["overlay", "main", "audio"], null);
      if (!kind || (kind === "main") !== (t.id === "main")) continue;
      trackIds.add(t.id);
      p.tracks.push({ id: t.id, kind, name: str(t.name, kind, 60), volume: num(t.volume, 1, 0, 4), muted: bool(t.muted), hidden: bool(t.hidden), ...(t.captions ? { captions: true } : {}), ...(t.locked ? { locked: true } : {}) });
    }
    if (!trackIds.has("main")) p.tracks.splice(Math.min(p.tracks.length, p.tracks.filter((t) => t.kind === "overlay").length), 0, base.tracks.find((t) => t.id === "main"));
    const D = NS.CLIP_DEFAULTS, TD = NS.TEXT_DEFAULTS;
    const mediaIds = new Set(p.media.map((m) => m.id));
    const kfOf = (k) => {
      if (!k || typeof k !== "object") return null;
      const out = {};
      for (const prop of NS.KF_PROPS) {
        if (!Array.isArray(k[prop])) continue;
        const list = k[prop].slice(0, 500).filter((x) => x && typeof x === "object").map((x) => {
          const q = { t: num(x.t, 0, 0, 86400), v: num(x.v, 0, -100, 100), e: oneOf(x.e, Object.keys(NS.EASES), "linear") };
          if (q.e === "bez") {
            if (Array.isArray(x.b) && x.b.length === 4) q.b = [num(x.b[0], 0.25, 0, 1), num(x.b[1], 0.1, -1, 2), num(x.b[2], 0.25, 0, 1), num(x.b[3], 1, -1, 2)];
            else q.e = "linear";
          }
          return q;
        });
        if (list.length) out[prop] = list.sort((a, b) => a.t - b.t);
      }
      return Object.keys(out).length ? out : null;
    };
    for (const c of o.clips) {
      if (!c || !id(c.id)) continue;
      const type = oneOf(c.type, ["video", "image", "audio", "text"], null);
      if (!type || !trackIds.has(c.track) && c.track !== "main") continue;
      if (type !== "text" && !mediaIds.has(c.media)) continue;
      const x = {
        id: c.id, type, track: c.track, ...(type === "text" ? {} : { media: c.media }),
        in: num(c.in, 0, 0, 86400), out: num(c.out, 3, 0.01, 86400), start: num(c.start, 0, 0, 86400), speed: num(c.speed, 1, 0.05, 16),
        keepPitch: bool(c.keepPitch, true), volume: num(c.volume, 1, 0, 4), muted: bool(c.muted), detached: bool(c.detached),
        afadeIn: num(c.afadeIn, 0, 0, 600), afadeOut: num(c.afadeOut, 0, 0, 600), vfadeIn: num(c.vfadeIn, 0, 0, 600), vfadeOut: num(c.vfadeOut, 0, 0, 600),
        fit: oneOf(c.fit, ["fit", "fill", "custom"], "fit"), x: num(c.x, 0, -5, 5), y: num(c.y, 0, -5, 5), scale: num(c.scale, 1, 0.01, 20), rotate: num(c.rotate, 0, -360, 360),
        flipH: bool(c.flipH), flipV: bool(c.flipV),
        crop: { l: num(c.crop && c.crop.l, 0, 0, 0.95), t: num(c.crop && c.crop.t, 0, 0, 0.95), r: num(c.crop && c.crop.r, 0, 0, 0.95), b: num(c.crop && c.crop.b, 0, 0, 0.95) },
        brightness: num(c.brightness, 1, 0, 4), contrast: num(c.contrast, 1, 0, 4), saturation: num(c.saturation, 1, 0, 4), opacity: num(c.opacity, 1, 0, 1),
        trans: c.trans && typeof c.trans === "object" ? { type: oneOf(c.trans.type, ["crossfade", "black", "white", "slide", "wipe", "zoom", ...(NS.TRANS_EXTRA || [])], "crossfade"), dur: num(c.trans.dur, 0.5, 0.05, 5) } : null,
        text: null, reverse: bool(c.reverse), ramp: c.ramp && NS.RAMPS[c.ramp] ? c.ramp : null, kf: kfOf(c.kf),
        key: c.key && typeof c.key === "object" ? { on: bool(c.key.on), color: hex(c.key.color, "#00ff00"), sim: num(c.key.sim, 0.4, 0, 2), smooth: num(c.key.smooth, 0.08, 0, 1), spill: num(c.key.spill, 0.5, 0, 1) } : null,
        temp: num(c.temp, 0, -1, 1), tint: num(c.tint, 0, -1, 1), look: c.look && NS.LOOKS[c.look] ? c.look : "none", role: c.role === "voice" ? "voice" : null,
      };
      if (c.bgBlur === true) x.bgBlur = true;
      if (c.stab && typeof c.stab === "object" && type === "video") x.stab = { on: bool(c.stab.on), strength: num(c.stab.strength, 0.5, 0, 1) };
      if (c.box && typeof c.box === "object") {
        const bx = { x: num(c.box.x, 0, 0, 1), y: num(c.box.y, 0, 0, 1), w: num(c.box.w, 1, 0.02, 1), h: num(c.box.h, 1, 0.02, 1), r: num(c.box.r, 0, 0, 0.5) };
        bx.w = Math.min(bx.w, 1 - bx.x); bx.h = Math.min(bx.h, 1 - bx.y);
        if (bx.w >= 0.02 && bx.h >= 0.02) x.box = bx;
      }
      if (NS.cleanCurves) { const cv = NS.cleanCurves(c.curves); if (cv) x.curves = cv; }
      if (c.lut && typeof c.lut === "object" && lutIds.has(c.lut.id)) x.lut = { id: c.lut.id, mix: num(c.lut.mix, 1, 0, 1) };
      if (typeof c.motion === "string" && NS.MOTIONS && NS.MOTIONS[c.motion]) x.motion = c.motion;
      if (c.freeze !== undefined && c.freeze !== null) x.freeze = num(c.freeze, 0, 0, 86400);
      if (c.caption) x.caption = true;
      if (x.out <= x.in) x.out = x.in + 0.1;
      if (type === "text") {
        const t = c.text && typeof c.text === "object" ? c.text : {};
        x.text = {
          content: str(t.content, "Text", 5000), font: oneOf(t.font, Object.keys(NS.FONTS), "sans"), size: num(t.size, TD.size, 4, 1000), weight: oneOf(t.weight, [400, 500, 600, 700, 800], 700),
          italic: bool(t.italic), color: hex(t.color, "#ffffff"), bg: bool(t.bg), bgColor: hex(t.bgColor, "#000000"), bgOpacity: num(t.bgOpacity, 0.6, 0, 1),
          outline: bool(t.outline), outlineColor: hex(t.outlineColor, "#000000"), outlineWidth: num(t.outlineWidth, 4, 0, 40), shadow: bool(t.shadow, true),
          align: oneOf(t.align, ["left", "center", "right"], "center"), x: num(t.x, 0, -2, 2), y: num(t.y, 0, -2, 2),
          animIn: oneOf(t.animIn, NS.TEXT_ANIM_KEYS || ["none", "fade", "slide", "pop", "zoom", "type"], "fade"), animOut: oneOf(t.animOut, NS.TEXT_ANIM_KEYS || ["none", "fade", "slide", "pop", "zoom", "type"], "fade"),
          animDur: num(t.animDur, 0.4, 0.05, 5), ...(t.highlight ? { highlight: hex(t.highlight, "#ffd60a") } : {}),
        };
      }
      p.clips.push({ ...D, ...x, crop: x.crop });
    }
    for (const m of (Array.isArray(o.markers) ? o.markers : []).slice(0, 2000)) if (m && id(m.id) && typeof m.t === "number" && isFinite(m.t)) p.markers.push({ id: m.id, t: num(m.t, 0, 0, 86400), label: str(m.label, "Marker", 120), ...(m.beat === true ? { beat: true } : {}) });
    p.markers.sort((a, b) => a.t - b.t);
    if (o.loop && typeof o.loop === "object") { const a = num(o.loop.a, 0, 0, 86400), b = num(o.loop.b, 0, 0, 86400); if (b > a) p.loop = { a, b, on: bool(o.loop.on, true) }; }
    NS.layout(p);
    return p;
  }

  /* ------------------------------------------------------------ pack and read */
  const safeName = (n) => String(n || "file").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 120);
  async function packProject(project, blobs, opts = {}) {
    const files = [];
    const json = JSON.stringify({ ...project, app: "oxibench-video", saved: opts.stamp || Date.now(), files: {} });
    const manifest = JSON.parse(json);
    const used = new Set(project.clips.map((c) => c.media).filter(Boolean));
    for (const m of project.media) {
      const b = blobs.get(m.id);
      if (!b || !used.has(m.id) && !opts.keepUnused) continue;
      const path = `media/${m.id}-${safeName(m.name)}`;
      manifest.files[m.id] = path;
      files.push({ name: path, blob: b });
    }
    // Media nothing uses is left out (the bin keeps only what the timeline needs).
    manifest.media = manifest.media.filter((m) => manifest.files[m.id] || used.has(m.id));
    files.unshift({ name: "project.json", blob: new Blob([JSON.stringify(manifest, null, 1)], { type: "application/json" }) });
    return zip(files, opts);
  }
  async function readProjectFile(file, { limits = {} } = {}) {
    const maxJson = 32 * 1024 * 1024;
    let obj, entries = null;
    const head = await u8(file, 0, Math.min(file.size, 4));
    if (head[0] === 0x50 && head[1] === 0x4b) {
      entries = await unzipIndex(file);
      const pj = entries.find((e) => e.name === "project.json");
      if (!pj) throw fail("This ZIP has no project.json, so it is not an Oxibench video project.");
      if (pj.size > maxJson) throw fail("project.json in this file is too large.");
      const text = await (await entryBlob(file, pj, maxJson)).text();
      try { obj = JSON.parse(text); } catch { throw fail("project.json in this file is damaged."); }
    } else {
      if (file.size > maxJson) throw fail("This project file is too large to be project JSON.");
      try { obj = JSON.parse(await file.text()); } catch { throw fail("This file is not a video project: it is neither a project ZIP nor project JSON."); }
    }
    const files = (obj && obj.files && typeof obj.files === "object") ? obj.files : {};
    const project = sanitizeProject(obj);
    const blobs = new Map(), missing = [];
    for (const m of project.media) {
      const path = typeof files[m.id] === "string" ? files[m.id] : null;
      const e = entries && path ? entries.find((x) => x.name === path) : null;
      if (!e) { missing.push(m); continue; }
      const cap = limits.decodeBytes || 4 * 1024 * 1024 * 1024;
      if (e.size > cap) throw fail(`${m.name} in this project is larger than this editor can hold.`, "E-VIDEO-TOO-LARGE");
      blobs.set(m.id, await entryBlob(file, e, cap));
    }
    return { project, blobs, missing };
  }

  Object.assign(NS, { packProject, readProjectFile, sanitizeProject, zipFiles: zip, unzipIndex });
})();
