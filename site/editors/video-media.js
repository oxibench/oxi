/* Oxibench video editor · media helpers: MP4/MOV and WebM/MKV demuxers that list the
 * coded video samples of a file, and frame sources the exporter reads frames from.
 *
 *   OXI_VIDEO.demux(blob)            -> { kind:"mp4"|"webm", video:{codec, description?,
 *                                         width, height, samples:[{pts,dur,key,offset,size}]} | null,
 *                                         videoCodecName }
 *   OXI_VIDEO.DecoderSource          WebCodecs VideoDecoder fed from the demuxed samples; reads
 *                                    frames in presentation order, faster than real time.
 *   OXI_VIDEO.SeekSource             seeks a <video> element and waits for the frame; works for
 *                                    anything the browser plays, at the cost of speed.
 * Pure vanilla JS. Every parser bounds-checks: input files are untrusted. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  class DemuxError extends Error {}
  const fail = (m) => { throw new DemuxError(m); };

  /* ------------------------------------------------------------ byte helpers */
  const u8 = (b, o) => b[o];
  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u24 = (b, o) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const i32 = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const hex2 = (n) => n.toString(16).padStart(2, "0");
  const readRange = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());

  /* ------------------------------------------------------------ MP4 / MOV */
  /** Child boxes of b[start..end): [{type, start (payload), end}]. */
  function boxes(b, start, end) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
      let size = u32(b, p);
      const type = str4(b, p + 4);
      let hdr = 8;
      if (size === 1) { if (p + 16 > end) break; size = u64(b, p + 8); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break;
      out.push({ type, start: p + hdr, end: p + size });
      p += size;
    }
    return out;
  }
  const child = (b, box, type) => box && boxes(b, box.start, box.end).find((x) => x.type === type);
  const path = (b, box, ...types) => { let x = box; for (const t of types) { x = child(b, x, t); if (!x) return null; } return x; };

  async function findMoov(blob) {
    let p = 0;
    const n = blob.size;
    for (let guard = 0; p + 8 <= n && guard < 4096; guard++) {
      const h = await readRange(blob, p, Math.min(n, p + 16));
      let size = u32(h, 0);
      const type = str4(h, 4);
      if (size === 1) size = u64(h, 8);
      else if (size === 0) size = n - p;
      if (size < 8) fail("bad box size");
      if (type === "moov") {
        if (size > 256 * 1024 * 1024) fail("moov too large");
        return { bytes: await readRange(blob, p, p + size), fragmented: false };
      }
      if (type === "moof") return null;
      p += size;
    }
    return null;
  }

  function avcCodec(b, box) {
    const p = box.start;
    if (box.end - p < 4) fail("short avcC");
    return `avc1.${hex2(b[p + 1])}${hex2(b[p + 2])}${hex2(b[p + 3])}`;
  }
  function av1Codec(b, box) {
    const p = box.start;
    if (box.end - p < 4) fail("short av1C");
    const profile = b[p + 1] >> 5, level = b[p + 1] & 31, tier = b[p + 2] >> 7;
    const high = (b[p + 2] >> 6) & 1, twelve = (b[p + 2] >> 5) & 1;
    const depth = high ? (twelve ? 12 : 10) : 8;
    return `av01.${profile}.${String(level).padStart(2, "0")}${tier ? "H" : "M"}.${String(depth).padStart(2, "0")}`;
  }
  function vp9Codec(b, box) {
    const p = box.start + 4; // version + flags
    if (box.end - p < 3) return "vp09.00.10.08";
    const d2 = (n) => String(n).padStart(2, "0");
    return `vp09.${d2(b[p])}.${d2(b[p + 1] || 10)}.${d2(b[p + 2] >> 4 || 8)}`;
  }

  async function demuxMp4(blob) {
    const moov = await findMoov(blob);
    if (!moov) return null;
    const b = moov.bytes;
    const root = { start: 8, end: b.length };
    for (const trak of boxes(b, root.start, root.end).filter((x) => x.type === "trak")) {
      const mdia = child(b, trak, "mdia");
      const hdlr = child(b, mdia, "hdlr");
      if (!hdlr || hdlr.end - hdlr.start < 12 || str4(b, hdlr.start + 8) !== "vide") continue;
      const mdhd = child(b, mdia, "mdhd");
      if (!mdhd) fail("no mdhd");
      const v = u8(b, mdhd.start);
      const timescale = v === 1 ? u32(b, mdhd.start + 20) : u32(b, mdhd.start + 12);
      if (!timescale) fail("zero timescale");
      const stbl = path(b, mdia, "minf", "stbl");
      if (!stbl) fail("no stbl");
      const stsd = child(b, stbl, "stsd");
      if (!stsd) fail("no stsd");
      const entry = boxes(b, stsd.start + 8, stsd.end)[0];
      if (!entry) fail("no sample entry");
      const fmt = entry.type;
      const width = u16(b, entry.start + 24), height = u16(b, entry.start + 26);
      const inner = { start: entry.start + 78, end: entry.end };
      let codec = null, description, codecName = fmt;
      if (fmt === "avc1" || fmt === "avc3") {
        const c = child(b, inner, "avcC");
        if (!c) fail("no avcC");
        codec = avcCodec(b, c); description = b.slice(c.start, c.end); codecName = "h264";
      } else if (fmt === "hvc1" || fmt === "hev1") {
        codecName = "hevc";
        const c = child(b, inner, "hvcC");
        if (c && c.end - c.start > 13) {
          const p = c.start;
          const prof = b[p + 1] & 31, tier = (b[p + 1] >> 5) & 1, level = b[p + 12];
          codec = `${fmt}.${prof}.4.${tier ? "H" : "L"}${level}.B0`;
          description = b.slice(c.start, c.end);
        }
      } else if (fmt === "av01") {
        const c = child(b, inner, "av1C");
        if (c) { codec = av1Codec(b, c); description = b.slice(c.start, c.end); }
        codecName = "av1";
      } else if (fmt === "vp09") {
        const c = child(b, inner, "vpcC");
        codec = c ? vp9Codec(b, c) : "vp09.00.10.08"; codecName = "vp9";
      } else if (fmt === "vp08") { codec = "vp8"; codecName = "vp8"; }

      // Sample tables.
      const get = (t) => child(b, stbl, t);
      const stts = get("stts"), ctts = get("ctts"), stss = get("stss"), stsc = get("stsc"), stsz = get("stsz"), stco = get("stco"), co64 = get("co64");
      if (!stts || !stsc || !stsz || !(stco || co64)) fail("missing sample tables");
      const count = u32(b, stsz.start + 8);
      if (count > 2e6) fail("too many samples");
      const fixed = u32(b, stsz.start + 4);
      const sizes = new Array(count);
      for (let i = 0; i < count; i++) {
        if (fixed) sizes[i] = fixed;
        else { const o = stsz.start + 12 + i * 4; if (o + 4 > stsz.end) fail("stsz"); sizes[i] = u32(b, o); }
      }
      const dts = new Float64Array(count), durs = new Float64Array(count);
      { let n = u32(b, stts.start + 4), o = stts.start + 8, i = 0, t = 0;
        for (let e = 0; e < n && i < count; e++, o += 8) {
          if (o + 8 > stts.end) fail("stts");
          const c = u32(b, o), d = u32(b, o + 4);
          for (let k = 0; k < c && i < count; k++, i++) { dts[i] = t; durs[i] = d; t += d; }
        }
      }
      const cto = new Float64Array(count);
      if (ctts) {
        const ver = b[ctts.start];
        let n = u32(b, ctts.start + 4), o = ctts.start + 8, i = 0;
        for (let e = 0; e < n && i < count; e++, o += 8) {
          if (o + 8 > ctts.end) fail("ctts");
          const c = u32(b, o), off = ver === 1 ? i32(b, o + 4) : u32(b, o + 4);
          for (let k = 0; k < c && i < count; k++, i++) cto[i] = off;
        }
      }
      let keys = null;
      if (stss) {
        keys = new Set();
        const n = u32(b, stss.start + 4);
        for (let e = 0; e < n; e++) { const o = stss.start + 8 + e * 4; if (o + 4 > stss.end) break; keys.add(u32(b, o) - 1); }
      }
      const chunkOffsets = [];
      if (stco) { const n = u32(b, stco.start + 4); for (let e = 0; e < n; e++) { const o = stco.start + 8 + e * 4; if (o + 4 > stco.end) fail("stco"); chunkOffsets.push(u32(b, o)); } }
      else { const n = u32(b, co64.start + 4); for (let e = 0; e < n; e++) { const o = co64.start + 8 + e * 8; if (o + 8 > co64.end) fail("co64"); chunkOffsets.push(u64(b, o)); } }
      const offsets = new Float64Array(count);
      { const n = u32(b, stsc.start + 4); const ents = [];
        for (let e = 0; e < n; e++) { const o = stsc.start + 8 + e * 12; if (o + 12 > stsc.end) fail("stsc"); ents.push([u32(b, o), u32(b, o + 4)]); }
        let s = 0;
        for (let e = 0; e < ents.length && s < count; e++) {
          const first = ents[e][0], per = ents[e][1];
          const last = e + 1 < ents.length ? ents[e + 1][0] : chunkOffsets.length + 1;
          if (!per || per > 1e6) fail("stsc entry");
          for (let c = first; c < last && s < count; c++) {
            let off = chunkOffsets[c - 1];
            if (off === undefined) fail("chunk index");
            for (let k = 0; k < per && s < count; k++, s++) { offsets[s] = off; off += sizes[s]; }
          }
        }
      }
      // Edit list: the first edit's media_time shifts presentation (B-frame delay).
      let shift = 0;
      const elst = path(b, trak, "edts", "elst");
      if (elst) {
        const ver = b[elst.start];
        const n = u32(b, elst.start + 4);
        let o = elst.start + 8;
        for (let e = 0; e < n; e++) {
          const mt = ver === 1 ? (i32(b, o + 8) * 4294967296 + u32(b, o + 12)) : i32(b, o + 4);
          o += ver === 1 ? 20 : 12;
          if (mt >= 0) { shift = mt; break; }
        }
      }
      const samples = new Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = { pts: (dts[i] + cto[i] - shift) / timescale, dur: durs[i] / timescale, key: keys ? keys.has(i) : true, offset: offsets[i], size: sizes[i] };
      }
      // Display rotation from the track matrix (phones store portrait video this way).
      let rotation = 0;
      const tkhd = child(b, trak, "tkhd");
      if (tkhd) {
        const m = tkhd.start + (b[tkhd.start] === 1 ? 52 : 40);
        if (m + 20 <= tkhd.end) {
          const deg = Math.round((Math.atan2(i32(b, m + 4), i32(b, m)) * 180) / Math.PI);
          rotation = ((deg % 360) + 360) % 360;
          if (rotation % 90) rotation = 0;
        }
      }
      return { kind: "mp4", videoCodecName: codecName, video: codec ? { codec, description, width, height, samples, rotation } : null };
    }
    return { kind: "mp4", videoCodecName: null, video: null };
  }

  /* ------------------------------------------------------------ WebM / Matroska */
  function vint(b, p, keepMarker) {
    const first = b[p];
    if (first === undefined) fail("eof");
    let len = 1, mask = 0x80;
    while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
    if (len > 8) fail("bad vint");
    if (p + len > b.length) fail("eof");
    let v = keepMarker ? first : first & (mask - 1);
    let allOnes = (first & (mask - 1)) === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 255) allOnes = false; }
    return { v, len, unknown: !keepMarker && allOnes };
  }
  const uintBE = (b, p, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p + i]; return v; };
  const floatBE = (b, p, n) => { const dv = new DataView(b.buffer, b.byteOffset + p, n); return n === 4 ? dv.getFloat32(0) : dv.getFloat64(0); };

  const ID = { EBML: 0x1a45dfa3, Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63a2, Video: 0xe0, PixelWidth: 0xb0, PixelHeight: 0xba, Cluster: 0x1f43b675, Timecode: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, ReferenceBlock: 0xfb, BlockDuration: 0x9b };
  const MASTER = new Set([ID.Segment, ID.Info, ID.Tracks, ID.TrackEntry, ID.Video, ID.Cluster, ID.BlockGroup]);

  async function demuxWebm(blob) {
    if (blob.size > 2 * 1024 * 1024 * 1024) fail("file too large to read");
    const b = new Uint8Array(await blob.arrayBuffer());
    if (u32(b, 0) !== ID.EBML) return null;
    let scale = 1e6;
    const tracks = [];
    const blocks = [];
    let cur = null, clusterTc = 0, bgroup = null;
    const walk = (start, end, depth) => {
      let p = start;
      while (p < end) {
        const id = vint(b, p, true); p += id.len;
        const sz = vint(b, p, false); p += sz.len;
        const dataEnd = sz.unknown ? end : Math.min(end, p + sz.v);
        if (depth > 8) fail("too deep");
        if (MASTER.has(id.v)) {
          if (id.v === ID.TrackEntry) { cur = { num: 0, type: 0, codec: "", priv: null, w: 0, h: 0 }; tracks.push(cur); }
          if (id.v === ID.BlockGroup) bgroup = { ref: false, block: null };
          walk(p, dataEnd, depth + 1);
          if (id.v === ID.BlockGroup && bgroup && bgroup.block) { bgroup.block.key = !bgroup.ref; bgroup = null; }
          p = dataEnd;
          continue;
        }
        switch (id.v) {
          case ID.TimecodeScale: scale = uintBE(b, p, dataEnd - p) || 1e6; break;
          case ID.TrackNumber: if (cur) cur.num = uintBE(b, p, dataEnd - p); break;
          case ID.TrackType: if (cur) cur.type = uintBE(b, p, dataEnd - p); break;
          case ID.CodecID: if (cur) cur.codec = String.fromCharCode(...b.subarray(p, dataEnd)); break;
          case ID.CodecPrivate: if (cur) cur.priv = b.slice(p, dataEnd); break;
          case ID.PixelWidth: if (cur) cur.w = uintBE(b, p, dataEnd - p); break;
          case ID.PixelHeight: if (cur) cur.h = uintBE(b, p, dataEnd - p); break;
          case ID.Timecode: clusterTc = uintBE(b, p, dataEnd - p); break;
          case ID.ReferenceBlock: if (bgroup) bgroup.ref = true; break;
          case ID.SimpleBlock:
          case ID.Block: {
            const tn = vint(b, p, false);
            const q = p + tn.len;
            if (q + 3 > dataEnd) break;
            const rel = (b[q] << 24 >> 16) | b[q + 1];
            const flags = b[q + 2];
            const lacing = (flags >> 1) & 3;
            const blk = { track: tn.v, tc: clusterTc + rel, key: id.v === ID.SimpleBlock ? Boolean(flags & 0x80) : true, offset: q + 3, size: dataEnd - (q + 3), laced: lacing !== 0 };
            blocks.push(blk);
            if (id.v === ID.Block && bgroup) bgroup.block = blk;
            break;
          }
          default: break;
        }
        p = dataEnd;
      }
    };
    walk(0, b.length, 0);
    const vt = tracks.find((t) => t.type === 1);
    if (!vt) return { kind: "webm", videoCodecName: null, video: null, bytes: b };
    const map = { V_VP8: ["vp8", "vp8"], V_VP9: ["vp09.00.10.08", "vp9"], V_AV1: [null, "av1"], "V_MPEG4/ISO/AVC": [null, "h264"], "V_MPEGH/ISO/HEVC": [null, "hevc"] };
    const m = map[vt.codec];
    if (!m) return { kind: "webm", videoCodecName: vt.codec, video: null };
    let codec = m[0], description;
    if (vt.codec === "V_AV1" && vt.priv && vt.priv.length >= 4) { codec = av1Codec(vt.priv, { start: 0, end: vt.priv.length }); description = vt.priv; }
    if (vt.codec === "V_MPEG4/ISO/AVC" && vt.priv) { codec = avcCodec(vt.priv, { start: 0, end: vt.priv.length }); description = vt.priv; }
    if (vt.codec === "V_AV1" && !codec) codec = "av01.0.08M.08";
    if (!codec) return { kind: "webm", videoCodecName: m[1], video: null };
    const samples = blocks.filter((x) => x.track === vt.num && !x.laced).map((x) => ({ pts: (x.tc * scale) / 1e9, dur: 0, key: x.key, offset: x.offset, size: x.size }));
    // WebM stores blocks in decode order; durations from the next presentation time.
    const sorted = samples.map((s) => s.pts).sort((a, c) => a - c);
    const nextOf = new Map();
    for (let i = 0; i < sorted.length; i++) nextOf.set(sorted[i], i + 1 < sorted.length ? sorted[i + 1] - sorted[i] : 1 / 30);
    for (const s of samples) s.dur = nextOf.get(s.pts) || 1 / 30;
    return { kind: "webm", videoCodecName: m[1], video: { codec, description, width: vt.w, height: vt.h, samples }, bytes: b };
  }

  async function demux(blob) {
    const head = await readRange(blob, 0, Math.min(blob.size, 12));
    if (head.length >= 8 && ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(str4(head, 4))) return demuxMp4(blob);
    if (head.length >= 4 && u32(head, 0) === ID.EBML) return demuxWebm(blob);
    return null;
  }

  /* ------------------------------------------------------------ frame sources */
  /** Frames of one clip through WebCodecs. frameAt(t) returns a VideoFrame owned by the source
   *  (valid until the next frameAt/close). Times are in source seconds, ascending. */
  class DecoderSource {
    constructor(blob, info) {
      this.blob = blob; this.info = info;
      this.samples = info.samples;
      this.cache = info.bytes ? { a: 0, b: info.bytes.length, bytes: info.bytes } : null;
      this.out = []; this.cur = null; this.next = null; this.err = null;
      this.idx = 0; this.flushed = false; this.waiter = null;
    }
    static async supported(info) {
      if (!info || typeof VideoDecoder === "undefined") return false;
      try { return (await VideoDecoder.isConfigSupported(DecoderSource.config(info))).supported; } catch { return false; }
    }
    static config(info) {
      const c = { codec: info.codec, codedWidth: info.width || undefined, codedHeight: info.height || undefined, optimizeForLatency: false };
      if (info.description) c.description = info.description;
      return c;
    }
    async bytes(s) {
      const c = this.cache;
      if (c && s.offset >= c.a && s.offset + s.size <= c.b) return c.bytes.subarray(s.offset - c.a, s.offset - c.a + s.size);
      const a = s.offset, b = Math.min(this.blob.size, Math.max(s.offset + s.size, s.offset + 8 * 1024 * 1024));
      this.cache = { a, b, bytes: await readRange(this.blob, a, b) };
      return this.cache.bytes.subarray(0, s.size);
    }
    open(t) {
      this.reset();
      this.decoder = new VideoDecoder({
        output: (f) => { this.out.push(f); this.wake(); },
        error: (e) => { this.err = e; this.wake(); },
      });
      this.decoder.configure(DecoderSource.config(this.info));
      // Start at the last key frame (decode order) whose time is <= t.
      let k = 0;
      for (let i = 0; i < this.samples.length; i++) if (this.samples[i].key && this.samples[i].pts <= t + 1e-6) k = i;
      while (k > 0 && !this.samples[k].key) k--;
      this.idx = k; this.flushed = false; this.openedAt = t;
    }
    wake() { const w = this.waiter; this.waiter = null; if (w) w(); }
    async pull() {
      for (;;) {
        if (this.err) throw this.err;
        if (this.out.length) return this.out.shift();
        if (this.idx < this.samples.length) {
          // Feed a few samples, then wait for output or queue space.
          for (let n = 0; n < 8 && this.idx < this.samples.length; n++) {
            const s = this.samples[this.idx++];
            const data = await this.bytes(s);
            this.decoder.decode(new EncodedVideoChunk({ type: s.key ? "key" : "delta", timestamp: Math.round(s.pts * 1e6), duration: Math.round(s.dur * 1e6), data }));
          }
          if (!this.out.length && this.decoder.decodeQueueSize > 2) {
            await new Promise((r) => { this.waiter = r; setTimeout(r, 50); });
          }
          continue;
        }
        if (!this.flushed) { this.flushed = true; await this.decoder.flush(); continue; }
        return null;
      }
    }
    /** The frame shown at source time t (the last frame with timestamp <= t). */
    keyBetween(a, b) {
      for (const s of this.samples) if (s.key && s.pts > a + 1e-6 && s.pts <= b + 1e-6) return true;
      return false;
    }
    async frameAt(t) {
      const us = t * 1e6 + 500;
      const curTs = this.cur ? this.cur.timestamp : null;
      const back = !this.decoder || (curTs !== null && curTs > us) || (curTs === null && t < this.openedAt - 1e-3);
      const farAhead = !back && curTs !== null && us - curTs > 4e6 && this.keyBetween(curTs / 1e6, t);
      if (back || farAhead) this.open(t);
      for (;;) {
        if (this.next && this.next.timestamp > us) break;
        if (this.next) { if (this.cur) this.cur.close(); this.cur = this.next; this.next = null; }
        const f = await this.pull();
        if (!f) break;
        if (f.timestamp <= us) { if (this.cur) this.cur.close(); this.cur = f; }
        else this.next = f;
      }
      return this.cur || this.next;
    }
    reset() {
      for (const f of this.out) f.close();
      this.out = [];
      if (this.cur) this.cur.close();
      if (this.next) this.next.close();
      this.cur = this.next = null;
      if (this.decoder && this.decoder.state !== "closed") { try { this.decoder.close(); } catch { /* closed */ } }
      this.decoder = null;
    }
    close() { this.reset(); this.cache = null; }
  }

  /** Frames from a <video> element by seeking: exact, slower. */
  class SeekSource {
    constructor(url) {
      this.url = url;
      this.v = document.createElement("video");
      this.v.muted = true; this.v.playsInline = true; this.v.preload = "auto"; this.v.crossOrigin = "anonymous";
      this.v.src = url;
      this.ready = new Promise((res, rej) => {
        this.v.addEventListener("loadeddata", () => res(), { once: true });
        this.v.addEventListener("error", () => rej(new Error("The browser cannot play this video.")), { once: true });
      });
      this.last = -1;
    }
    async frameAt(t) {
      await this.ready;
      const v = this.v;
      const d = v.duration || 0;
      const target = Math.max(0, Math.min(t, d > 0.02 ? d - 0.01 : 0));
      if (Math.abs(target - this.last) < 1e-4) return v;
      await new Promise((res) => {
        let done = false;
        const finish = () => { if (!done) { done = true; res(); } };
        const timer = setTimeout(finish, 3000);
        const onSeeked = () => {
          if (typeof v.requestVideoFrameCallback === "function") v.requestVideoFrameCallback(() => { clearTimeout(timer); finish(); });
          setTimeout(() => { clearTimeout(timer); finish(); }, 120);
        };
        v.addEventListener("seeked", onSeeked, { once: true });
        v.currentTime = target + 1e-3;
      });
      this.last = target;
      return v;
    }
    close() { try { this.v.removeAttribute("src"); this.v.load(); } catch { /* gone */ } }
  }

  /** The best source for a media item: WebCodecs when its codec decodes, else seeking. */
  async function openSource(media) {
    if (media.demux === undefined) {
      try { media.demux = await demux(media.blob); } catch { media.demux = null; }
    }
    const info = media.demux && media.demux.video;
    if (info && info.samples.length && (await DecoderSource.supported(info))) {
      const s = new DecoderSource(media.blob, { ...info, bytes: media.demux.bytes });
      s.kind = "decoder";
      return s;
    }
    const s = new SeekSource(media.url);
    s.kind = "seek";
    return s;
  }

  Object.assign(NS, { demux, DecoderSource, SeekSource, openSource, DemuxError });
})();
