/* HEIC / HEIF photos (what iPhones save) decoded in the browser, without uploading anything.
 *
 * There is no permissively licensed pure-Rust HEVC decoder, so the engine cannot read HEIC. Browsers can:
 *   1. Safari decodes HEIC itself (createImageBitmap).
 *   2. Elsewhere, WebCodecs can decode HEVC where the device has a hardware decoder (Chrome and Edge on
 *      macOS and Windows, many Android phones). A HEIC is a set of HEVC-coded tiles in an ISO-BMFF
 *      container; this file reads the container (primary item, grid, rotation, mirror, crop) and
 *      decodes each tile as one key frame.
 *
 * window.OXI_HEIC.isHeic(bytes) -> boolean (ftyp brand check)
 * window.OXI_HEIC.decode(file) -> Promise<{ canvas, width, height }>; throws { code: "E-HEIC-*", message }
 *
 * Hostile input: every offset is bounds-checked, box nesting and counts are capped, and the output is
 * limited to MAX_PIXELS before any canvas is made. */
(() => {
  "use strict";
  if (window.OXI_HEIC) return;

  const MAX_PIXELS = 100e6; // a 48 MP iPhone photo is 48 M
  const MAX_TILES = 4096;
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const corrupt = (why) => fail("E-HEIC-CORRUPT", `This HEIC file could not be read (${why}).`);

  const BRANDS = /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/;
  function isHeic(b) {
    if (!b || b.length < 12) return false;
    const s4 = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    if (s4(4) !== "ftyp") return false;
    if (BRANDS.test(s4(8))) return true;
    const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    for (let o = 16; o + 4 <= Math.min(size, b.length, 64); o += 4) if (/^(heic|heix|mif1)$/.test(s4(o))) return true;
    return false;
  }

  /* ------------------------------------------------------------ ISO-BMFF reading */
  class Reader {
    constructor(b) { this.b = b; }
    need(o, n, end) { if (o < 0 || o + n > (end ?? this.b.length)) throw corrupt("a box runs past its end"); }
    u8(o) { this.need(o, 1); return this.b[o]; }
    u16(o) { this.need(o, 2); return (this.b[o] << 8) | this.b[o + 1]; }
    u32(o) { this.need(o, 4); return ((this.b[o] << 24) | (this.b[o + 1] << 16) | (this.b[o + 2] << 8) | this.b[o + 3]) >>> 0; }
    uN(o, n) { // 0, 4 or 8 bytes, as iloc sizes are
      if (n === 0) return 0;
      if (n === 4) return this.u32(o);
      if (n === 8) { const hi = this.u32(o); if (hi > 0x1fffff) throw corrupt("an offset is too large"); return hi * 2 ** 32 + this.u32(o + 4); }
      throw corrupt(`a field is ${n} bytes`);
    }
    s4(o) { this.need(o, 4); return String.fromCharCode(this.b[o], this.b[o + 1], this.b[o + 2], this.b[o + 3]); }
    /** Child boxes of [start, end): { type, start (payload), end }. */
    boxes(start, end) {
      const out = [];
      let p = start;
      while (p + 8 <= end) {
        let size = this.u32(p);
        const type = this.s4(p + 4);
        let head = 8;
        if (size === 1) { size = this.uN(p + 8, 8); head = 16; } else if (size === 0) size = end - p;
        if (size < head || p + size > end) throw corrupt(`box ${type} has a bad size`);
        out.push({ type, start: p + head, end: p + size });
        if (out.length > 100000) throw corrupt("too many boxes");
        p += size;
      }
      return out;
    }
  }

  function parse(b) {
    const r = new Reader(b);
    const top = r.boxes(0, b.length);
    const meta = top.find((x) => x.type === "meta");
    if (!meta) throw corrupt("no meta box");
    const mb = r.boxes(meta.start + 4, meta.end); // FullBox
    const get = (t) => mb.find((x) => x.type === t);

    const pitm = get("pitm");
    if (!pitm) throw corrupt("no primary item");
    const primary = r.u8(pitm.start) === 0 ? r.u16(pitm.start + 4) : r.u32(pitm.start + 4);

    // Item types.
    const types = new Map();
    const iinf = get("iinf");
    if (!iinf) throw corrupt("no item list");
    const iv = r.u8(iinf.start);
    for (const infe of r.boxes(iinf.start + 4 + (iv === 0 ? 2 : 4), iinf.end)) {
      if (infe.type !== "infe") continue;
      const v = r.u8(infe.start);
      if (v < 2) continue;
      const id = v === 2 ? r.u16(infe.start + 4) : r.u32(infe.start + 4);
      const at = infe.start + 4 + (v === 2 ? 2 : 4) + 2;
      types.set(id, r.s4(at));
    }

    // Where each item's bytes are.
    const iloc = get("iloc");
    if (!iloc) throw corrupt("no item locations");
    const idat = get("idat");
    const locs = new Map();
    {
      const v = r.u8(iloc.start);
      let p = iloc.start + 4;
      const a = r.u8(p), c = r.u8(p + 1);
      const offSize = a >> 4, lenSize = a & 15, baseSize = c >> 4, idxSize = v === 1 || v === 2 ? c & 15 : 0;
      p += 2;
      const count = v < 2 ? r.u16(p) : r.u32(p);
      p += v < 2 ? 2 : 4;
      if (count > 100000) throw corrupt("too many items");
      for (let i = 0; i < count; i++) {
        const id = v < 2 ? r.u16(p) : r.u32(p);
        p += v < 2 ? 2 : 4;
        let method = 0;
        if (v === 1 || v === 2) { method = r.u16(p) & 15; p += 2; }
        p += 2; // data_reference_index
        const base = r.uN(p, baseSize); p += baseSize;
        const n = r.u16(p); p += 2;
        if (n > 4096) throw corrupt("too many extents");
        const extents = [];
        for (let e = 0; e < n; e++) {
          if (idxSize) p += idxSize;
          const off = r.uN(p, offSize); p += offSize;
          const len = r.uN(p, lenSize); p += lenSize;
          extents.push([base + off, len]);
        }
        locs.set(id, { method, extents });
      }
    }
    const dataOf = (id) => {
      const loc = locs.get(id);
      if (!loc) throw corrupt(`item ${id} has no data`);
      const src = loc.method === 1 ? (idat ? b.subarray(idat.start, idat.end) : null) : b;
      if (!src || loc.method > 1) throw corrupt("item data is stored in an unsupported way");
      let total = 0;
      for (const [o, len] of loc.extents) {
        if (o < 0 || o + len > src.length) throw corrupt("item data runs past the end of the file");
        total += len;
      }
      if (loc.extents.length === 1) { const [o, len] = loc.extents[0]; return src.subarray(o, o + len); }
      const out = new Uint8Array(total);
      let at = 0;
      for (const [o, len] of loc.extents) { out.set(src.subarray(o, o + len), at); at += len; }
      return out;
    };

    // References: grid → tiles.
    const dimg = new Map();
    const iref = get("iref");
    if (iref) {
      const v = r.u8(iref.start);
      const w = v === 0 ? 2 : 4;
      for (const ref of r.boxes(iref.start + 4, iref.end)) {
        const from = w === 2 ? r.u16(ref.start) : r.u32(ref.start);
        const n = r.u16(ref.start + w);
        if (n > MAX_TILES) throw corrupt("too many tiles");
        const to = [];
        for (let i = 0; i < n; i++) to.push(w === 2 ? r.u16(ref.start + w + 2 + i * w) : r.u32(ref.start + w + 2 + i * w));
        if (ref.type === "dimg") dimg.set(from, to);
      }
    }

    // Properties and which item has which.
    const iprp = get("iprp");
    if (!iprp) throw corrupt("no item properties");
    const pb = r.boxes(iprp.start, iprp.end);
    const ipco = pb.find((x) => x.type === "ipco");
    if (!ipco) throw corrupt("no property container");
    const props = r.boxes(ipco.start, ipco.end);
    const assoc = new Map();
    for (const ipma of pb.filter((x) => x.type === "ipma")) {
      const v = r.u8(ipma.start), flags = r.u8(ipma.start + 3);
      let p = ipma.start + 4;
      const n = r.u32(p); p += 4;
      if (n > 100000) throw corrupt("too many property links");
      for (let i = 0; i < n; i++) {
        const id = v < 1 ? r.u16(p) : r.u32(p);
        p += v < 1 ? 2 : 4;
        const k = r.u8(p); p += 1;
        const list = assoc.get(id) || [];
        for (let j = 0; j < k; j++) {
          const idx = flags & 1 ? r.u16(p) & 0x7fff : r.u8(p) & 0x7f;
          p += flags & 1 ? 2 : 1;
          if (idx > 0 && props[idx - 1]) list.push(props[idx - 1]);
        }
        assoc.set(id, list);
      }
    }
    const prop = (id, t) => (assoc.get(id) || []).find((x) => x.type === t);
    const ispe = (id) => { const x = prop(id, "ispe"); return x ? { w: r.u32(x.start + 4), h: r.u32(x.start + 8) } : null; };

    // The picture: a grid of tiles, or one coded image.
    const ptype = types.get(primary);
    let tiles, cols = 1, rows = 1, outW, outH;
    if (ptype === "grid") {
      const g = dataOf(primary);
      if (g.length < 8) throw corrupt("grid is too short");
      const big = g[1] & 1;
      rows = g[2] + 1; cols = g[3] + 1;
      const gr = new Reader(g);
      outW = big ? gr.u32(4) : gr.u16(4);
      outH = big ? gr.u32(big ? 8 : 6) : gr.u16(6);
      tiles = dimg.get(primary) || [];
      if (tiles.length !== rows * cols) throw corrupt(`the grid wants ${rows * cols} tiles and has ${tiles.length}`);
    } else if (ptype === "hvc1") {
      tiles = [primary];
      const s = ispe(primary);
      if (!s) throw corrupt("the image has no size");
      outW = s.w; outH = s.h;
    } else if (ptype === "av01") {
      throw fail("E-HEIC-AVIF", "This file is AVIF in a HEIF container, not HEIC.");
    } else {
      throw fail("E-HEIC-UNSUPPORTED", `This HEIF file's main image is "${ptype || "missing"}", which this page cannot decode.`);
    }
    if (!(outW > 0 && outH > 0)) throw corrupt("the image has no size");
    if (outW * outH > MAX_PIXELS) throw fail("E-HEIC-TOO-BIG", `The photo is ${outW} × ${outH}, more than this page decodes (100 MP).`);
    const tileSize = ispe(tiles[0]);
    if (!tileSize || !(tileSize.w > 0 && tileSize.h > 0)) throw corrupt("a tile has no size");
    if (tileSize.w * cols < outW || tileSize.h * rows < outH) throw corrupt("the tiles do not cover the picture");
    const hvcC = prop(tiles[0], "hvcC");
    if (!hvcC || hvcC.end - hvcC.start < 23) throw corrupt("no HEVC configuration");

    // Orientation and crop belong to the primary item. irot is anticlockwise in 90° steps; imir axis 0 is
    // a vertical axis (left-right flip) in the current spec.
    const irot = prop(primary, "irot");
    const imir = prop(primary, "imir");
    const clap = prop(primary, "clap");
    let crop = null;
    if (clap && clap.end - clap.start >= 32) {
      const s32 = (o) => r.u32(o) | 0;
      const frac = (o) => { const d = s32(o + 4); return d ? s32(o) / d : 0; };
      const cw = frac(clap.start), ch = frac(clap.start + 8), hx = frac(clap.start + 16), vy = frac(clap.start + 24);
      const x = Math.round((outW - cw) / 2 + hx), y = Math.round((outH - ch) / 2 + vy);
      if (cw > 0 && ch > 0 && x >= 0 && y >= 0 && x + cw <= outW && y + ch <= outH) crop = { x, y, w: Math.round(cw), h: Math.round(ch) };
    }

    // Colour: HEIC states the YUV matrix and range in a colr nclx property (iPhones: BT.601, full range,
    // Display P3), not in the HEVC stream. Without it a decoder assumes BT.709 limited range and every
    // colour comes out wrong.
    const colr = [tiles[0], primary].map((id) => (assoc.get(id) || []).find((x) => x.type === "colr" && r.s4(x.start) === "nclx")).find(Boolean);
    let colorSpace = { matrix: "smpte170m", fullRange: true, primaries: "bt709", transfer: "iec61966-2-1" };
    if (colr && colr.end - colr.start >= 11) {
      const P = { 1: "bt709", 4: "bt470m", 5: "bt470bg", 6: "smpte170m", 7: "smpte240m", 8: "film", 9: "bt2020", 10: "smpte428", 11: "smpte431", 12: "smpte432", 22: "jedec" };
      const T = { 1: "bt709", 4: "gamma22curve", 5: "gamma28curve", 6: "smpte170m", 7: "smpte240m", 8: "linear", 13: "iec61966-2-1", 16: "pq", 18: "hlg" };
      const M = { 0: "rgb", 1: "bt709", 5: "bt470bg", 6: "smpte170m", 7: "smpte240m", 9: "bt2020-ncl" };
      const pr = r.u16(colr.start + 4), tr = r.u16(colr.start + 6), mx = r.u16(colr.start + 8);
      colorSpace = {
        primaries: P[pr] || "bt709",
        transfer: T[tr] || "iec61966-2-1",
        matrix: M[mx] || "smpte170m",
        fullRange: (r.u8(colr.start + 10) & 0x80) !== 0,
      };
    }

    return {
      colorSpace,
      outW, outH, cols, rows, tileW: tileSize.w, tileH: tileSize.h,
      tiles: tiles.map((id) => () => dataOf(id)),
      hvcC: b.subarray(hvcC.start, hvcC.end),
      rotate: irot ? (r.u8(irot.start) & 3) : 0,
      mirror: imir ? (r.u8(imir.start) & 1 ? "v" : "h") : null,
      crop,
    };
  }

  /** WebCodecs codec string from an hvcC record ("hvc1.1.6.L93.B0"). */
  function codecOf(h) {
    const space = ["", "A", "B", "C"][h[1] >> 6];
    const tier = (h[1] >> 5) & 1 ? "H" : "L";
    const profile = h[1] & 31;
    let compat = ((h[2] << 24) | (h[3] << 16) | (h[4] << 8) | h[5]) >>> 0;
    let rev = 0; // the flags are written bit-reversed
    for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
    const cons = [h[6], h[7], h[8], h[9], h[10], h[11]];
    while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    const c = cons.map((x) => x.toString(16).toUpperCase()).join(".");
    return `hvc1.${space}${profile}.${(rev >>> 0).toString(16).toUpperCase()}.${tier}${h[12]}${c ? `.${c}` : ""}`;
  }

  async function decodeTiles(info, onProgress) {
    if (typeof VideoDecoder !== "function") throw fail("E-HEIC-NO-DECODER", "This browser cannot decode HEIC photos.");
    const config = { codec: codecOf(info.hvcC), description: info.hvcC.slice(), codedWidth: info.tileW, codedHeight: info.tileH, optimizeForLatency: true, colorSpace: info.colorSpace };
    let ok = false;
    try { ok = (await VideoDecoder.isConfigSupported(config)).supported; } catch { ok = false; }
    if (!ok) throw fail("E-HEIC-NO-DECODER", "This browser cannot decode HEIC photos.");
    const canvas = new OffscreenCanvas(info.outW, info.outH);
    const g = canvas.getContext("2d");
    const n = info.tiles.length;
    let done = 0, err = null;
    const pending = new Map();
    const dec = new VideoDecoder({
      output: (frame) => {
        const i = Number(frame.timestamp);
        try { g.drawImage(frame, (i % info.cols) * info.tileW, Math.floor(i / info.cols) * info.tileH); } finally { frame.close(); }
        done++;
        if (onProgress) onProgress(done, n);
        const res = pending.get(i); if (res) { pending.delete(i); res(); }
      },
      error: (e) => { err = e; for (const res of pending.values()) res(); pending.clear(); },
    });
    try {
      dec.configure(config);
      for (let i = 0; i < n; i++) {
        if (err) break;
        dec.decode(new EncodedVideoChunk({ type: "key", timestamp: i, data: info.tiles[i]() }));
        // Keep a few tiles in flight; a 48 MP photo has 192.
        while (dec.decodeQueueSize > 8 && !err) await new Promise((r) => { dec.addEventListener("dequeue", r, { once: true }); setTimeout(r, 50); });
      }
      if (!err) await dec.flush();
    } catch (e) {
      err = err || e;
    } finally {
      try { dec.close(); } catch { /* closed by an error */ }
    }
    if (err || done < n) throw fail("E-HEIC-DECODE", `The photo could not be decoded${err && err.message ? ` (${err.message})` : ""}.`);
    return canvas;
  }

  /** Apply crop, then rotation and mirror, as HEIF orders them (clap, irot, imir). */
  function orient(src, info) {
    const c = info.crop || { x: 0, y: 0, w: info.outW, h: info.outH };
    const turn = info.rotate % 2 === 1;
    const W = turn ? c.h : c.w, H = turn ? c.w : c.h;
    if (!info.crop && !info.rotate && !info.mirror) return src;
    const out = new OffscreenCanvas(W, H);
    const g = out.getContext("2d");
    g.translate(W / 2, H / 2);
    if (info.mirror === "h") g.scale(-1, 1);
    else if (info.mirror === "v") g.scale(1, -1);
    g.rotate((-info.rotate * Math.PI) / 2); // anticlockwise
    g.drawImage(src, c.x, c.y, c.w, c.h, -c.w / 2, -c.h / 2, c.w, c.h);
    return out;
  }

  async function decode(file, opts = {}) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isHeic(bytes)) throw fail("E-HEIC-NOT-HEIC", `${file.name || "This file"} is not a HEIC photo.`);
    // Safari reads HEIC itself, with the colour profile and orientation applied.
    try {
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/heic" }), { imageOrientation: "from-image" });
      if (bmp.width * bmp.height > MAX_PIXELS) { bmp.close(); throw fail("E-HEIC-TOO-BIG", "The photo is more than this page decodes (100 MP)."); }
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      canvas.getContext("2d").drawImage(bmp, 0, 0);
      bmp.close();
      return { canvas, width: canvas.width, height: canvas.height, via: "browser" };
    } catch (e) {
      if (e && e.code === "E-HEIC-TOO-BIG") throw e;
    }
    const info = parse(bytes);
    const tiles = await decodeTiles(info, opts.onProgress);
    const canvas = orient(tiles, info);
    return { canvas, width: canvas.width, height: canvas.height, via: "webcodecs" };
  }

  window.OXI_HEIC = { isHeic, decode, parse, codecOf, _test: { decodeTiles, orient } };
})();
