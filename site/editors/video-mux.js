/* Oxibench video editor · muxers for the WebCodecs exporter.
 *
 *   new OXI_VIDEO.Mp4Muxer({ video:{codec, width, height, description, timescale}, audio:{codec, sampleRate, channels, description} })
 *   new OXI_VIDEO.WebmMuxer({ video:{codec, width, height}, audio:{codec, sampleRate, channels, description} })
 *   muxer.addVideo(chunk: EncodedVideoChunk, meta) / muxer.addAudio(chunk: EncodedAudioChunk, meta)
 *   muxer.finish() -> Blob
 *
 * MP4: ISO BMFF with the moov box first ("fast start"), samples interleaved in time order,
 *      H.264 (avcC), VP9 (vpcC) or AV1 (av1C) video, AAC (esds) or Opus (dOps) audio.
 * WebM: Matroska v4 with known sizes, SeekHead, Cues and clusters that start on key frames.
 * Chunks stay as separate Uint8Arrays and the Blob is assembled from them: no big copy. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const enc = new TextEncoder();

  /* ------------------------------------------------------------ small writers */
  function u32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
  function u16(n) { return [(n >> 8) & 255, n & 255]; }
  function u64(n) { const hi = Math.floor(n / 4294967296); return [...u32(hi), ...u32(n >>> 0)]; }
  function i32(n) { return u32(n >>> 0); }
  function fourcc(s) { return [...s].map((c) => c.charCodeAt(0)); }
  const cat = (...parts) => {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const bytes = (x) => (x instanceof Uint8Array ? x : x instanceof ArrayBuffer ? new Uint8Array(x) : ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x));
  function box(type, ...content) {
    const body = cat(...content.map(bytes));
    return cat(new Uint8Array([...u32(body.length + 8), ...fourcc(type)]), body);
  }
  const full = (type, version, flags, ...content) => box(type, new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...content);
  const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

  /* ------------------------------------------------------------ MP4 */
  class Mp4Muxer {
    constructor({ video, audio }) {
      this.v = video ? { ...video, timescale: video.timescale || 90000, samples: [], description: video.description ? bytes(video.description).slice() : null } : null;
      // audio.duration (s) and audio.priming (samples) write an edit list that trims the
      // encoder delay and padding, so the audio lines up with the video and ends with it.
      this.a = audio ? { ...audio, editDur: audio.duration || 0, timescale: audio.sampleRate, samples: [], description: audio.description ? bytes(audio.description).slice() : null } : null;
    }
    addVideo(chunk, meta) {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.v.description) this.v.description = bytes(meta.decoderConfig.description).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      this.v.samples.push({ data, ts: chunk.timestamp, dur: chunk.duration || 0, key: chunk.type === "key" });
    }
    addAudio(chunk, meta) {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.a.description) this.a.description = bytes(meta.decoderConfig.description).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      this.a.samples.push({ data, ts: chunk.timestamp, dur: chunk.duration || 0, key: true });
    }
    /** Fill dts/pts/durations in track timescale units. */
    timing(t) {
      const s = t.samples;
      const ts = t.timescale;
      const toT = (us) => Math.round((us * ts) / 1e6);
      const pts = s.map((x) => toT(x.ts));
      const sorted = [...pts].sort((a, b) => a - b);
      const base = sorted[0] || 0;
      const reordered = pts.some((p, i) => i > 0 && p < pts[i - 1]);
      for (let i = 0; i < s.length; i++) {
        s[i].pts = pts[i] - base;
        s[i].dts = reordered ? sorted[i] - base : s[i].pts;
      }
      for (let i = 0; i < s.length; i++) {
        const next = i + 1 < s.length ? s[i + 1].dts : null;
        s[i].duration = next !== null ? Math.max(0, next - s[i].dts) : (s[i].dur ? toT(s[i].dur) : (i > 0 ? s[i - 1].duration : 0));
      }
      t.reordered = reordered;
      t.duration = s.length ? s[s.length - 1].dts + s[s.length - 1].duration : 0;
    }
    finish() {
      // Drop encoder padding past the intended audio end (priming + duration, plus one frame).
      if (this.a && this.a.editDur) {
        const endUs = ((this.a.priming || 0) / this.a.sampleRate + this.a.editDur) * 1e6;
        const s = this.a.samples;
        let n = s.length;
        while (n > 1 && s[n - 2].ts >= endUs) n--;
        s.length = n;
      }
      const tracks = [this.v, this.a].filter((t) => t && t.samples.length);
      tracks.forEach((t) => this.timing(t));
      // Interleave by decode time into chunks of up to ~0.5 s per track.
      const order = [];
      for (const t of tracks) t.samples.forEach((s, i) => order.push({ t, i, time: s.dts / t.timescale }));
      order.sort((a, b) => a.time - b.time || (a.t === this.v ? -1 : 1));
      const chunks = [];
      let curr = null;
      for (const o of order) {
        if (!curr || curr.t !== o.t || curr.samples.length >= 64) { curr = { t: o.t, samples: [] }; chunks.push(curr); }
        curr.samples.push(o.i);
      }
      let mdatSize = 0;
      for (const t of tracks) for (const s of t.samples) mdatSize += s.data.length;
      const big = mdatSize + 16 > 0xffffffff - 1e7;
      const build = (mdatStart) => {
        let off = mdatStart;
        for (const c of chunks) { c.offset = off; for (const i of c.samples) off += c.t.samples[i].data.length; }
        return this.moov(tracks, chunks, big);
      };
      const ftyp = box("ftyp", fourcc("isom"), u32(512), fourcc("isom"), fourcc("iso2"), fourcc(this.v && /^avc/.test(this.v.codec) ? "avc1" : "iso6"), fourcc("mp41"));
      const mdatHeader = big ? new Uint8Array([0, 0, 0, 1, ...fourcc("mdat"), ...u64(mdatSize + 16)]) : new Uint8Array([...u32(mdatSize + 8), ...fourcc("mdat")]);
      let moov = build(0);
      moov = build(ftyp.length + moov.length + mdatHeader.length);
      const parts = [ftyp, moov, mdatHeader];
      for (const c of chunks) for (const i of c.samples) parts.push(c.t.samples[i].data);
      return new Blob(parts, { type: "video/mp4" });
    }
    moov(tracks, chunks, big) {
      const movieTs = 1000;
      const durMs = Math.max(...tracks.map((t) => (t === this.a && this.a.editDur ? Math.round(this.a.editDur * movieTs) : Math.round((t.duration / t.timescale) * movieTs))), 0);
      const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(movieTs), u32(durMs), u32(0x00010000), u16(0x0100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(tracks.length + 1));
      const traks = tracks.map((t, n) => this.trak(t, n + 1, chunks.filter((c) => c.t === t), durMs, big));
      return box("moov", mvhd, ...traks);
    }
    trak(t, id, chunks, durMs, big) {
      const isV = t === this.v;
      const editMs = !isV && this.a.editDur ? Math.round(this.a.editDur * 1000) : Math.round((t.duration / t.timescale) * 1000);
      const tkhd = full("tkhd", 0, 3, u32(0), u32(0), u32(id), u32(0), u32(editMs), new Uint8Array(8), u16(0), u16(isV ? 0 : 1), u16(isV ? 0 : 0x0100), u16(0), MATRIX, u32(isV ? t.width * 65536 : 0), u32(isV ? t.height * 65536 : 0));
      const mdhd = full("mdhd", 0, 0, u32(0), u32(0), u32(t.timescale), u32(t.duration), u16(0x55c4), u16(0));
      const hdlr = full("hdlr", 0, 0, u32(0), fourcc(isV ? "vide" : "soun"), new Uint8Array(12), enc.encode(isV ? "VideoHandler\0" : "SoundHandler\0"));
      const xmhd = isV ? full("vmhd", 0, 1, new Uint8Array(8)) : full("smhd", 0, 0, new Uint8Array(4));
      const dinf = box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1)));
      const stbl = box("stbl", this.stsd(t), this.stts(t), ...(t.reordered ? [this.ctts(t)] : []), ...(isV ? [this.stss(t)] : []), this.stsc(chunks), this.stsz(t), this.stco(chunks, big));
      // Audio: an edit list skips the encoder's priming samples and trims the padding.
      const edts = !isV && this.a.editDur
        ? [box("edts", full("elst", 0, 0, u32(1), u32(Math.round(this.a.editDur * 1000)), u32(t.priming || 0), u32(0x00010000)))]
        : [];
      return box("trak", tkhd, ...edts, box("mdia", mdhd, hdlr, box("minf", xmhd, dinf, stbl)));
    }
    stsd(t) {
      let entry;
      if (t === this.v) {
        const visual = (type, ...children) => box(type, new Uint8Array(6), u16(1), new Uint8Array(16), u16(t.width), u16(t.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), new Uint8Array(32), u16(0x18), u16(0xffff), ...children);
        const pasp = box("pasp", u32(1), u32(1));
        if (/^avc/.test(t.codec)) entry = visual("avc1", box("avcC", t.description || new Uint8Array(0)), pasp);
        else if (/^vp09/.test(t.codec)) {
          const [, prof, lvl, depth] = t.codec.split(".").map(Number);
          entry = visual("vp09", full("vpcC", 1, 0, new Uint8Array([prof || 0, lvl || 10, ((depth || 8) << 4) | (1 << 1) | 0, 1, 1, 1]), u16(0)), pasp);
        } else if (/^av01/.test(t.codec)) {
          entry = visual("av01", box("av1C", t.description || av1C(t.codec)), pasp);
        } else throw new Error(`MP4 cannot hold ${t.codec}`);
      } else {
        const audio = (type, ...children) => box(type, new Uint8Array(6), u16(1), new Uint8Array(8), u16(t.channels), u16(16), u16(0), u16(0), u32(t.sampleRate * 65536 >>> 0), ...children);
        if (/^mp4a/.test(t.codec)) {
          const asc = t.description || aacASC(t.sampleRate, t.channels);
          const desc = (tag, body) => new Uint8Array([tag, 0x80, 0x80, 0x80, body.length, ...body]);
          const dsi = desc(5, [...asc]);
          const dcd = desc(4, [0x40, 0x15, 0, 0, 0, ...u32(128000), ...u32(128000), ...dsi]);
          const es = desc(3, [...u16(2), 0, ...dcd, ...desc(6, [2])]);
          entry = audio("mp4a", full("esds", 0, 0, es));
        } else if (t.codec === "opus") {
          entry = audio("Opus", box("dOps", new Uint8Array([0, t.channels, ...u16(312), ...u32(t.sampleRate), 0, 0, 0])));
        } else throw new Error(`MP4 cannot hold ${t.codec}`);
      }
      return full("stsd", 0, 0, u32(1), entry);
    }
    stts(t) {
      const runs = [];
      for (const s of t.samples) {
        const last = runs[runs.length - 1];
        if (last && last[1] === s.duration) last[0]++;
        else runs.push([1, s.duration]);
      }
      return full("stts", 0, 0, u32(runs.length), new Uint8Array(runs.flatMap(([c, d]) => [...u32(c), ...u32(d)])));
    }
    ctts(t) {
      const runs = [];
      for (const s of t.samples) {
        const off = s.pts - s.dts;
        const last = runs[runs.length - 1];
        if (last && last[1] === off) last[0]++;
        else runs.push([1, off]);
      }
      return full("ctts", 1, 0, u32(runs.length), new Uint8Array(runs.flatMap(([c, o]) => [...u32(c), ...i32(o)])));
    }
    stss(t) {
      const keys = [];
      t.samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
      return full("stss", 0, 0, u32(keys.length), new Uint8Array(keys.flatMap(u32)));
    }
    stsc(chunks) {
      const runs = [];
      chunks.forEach((c, i) => {
        const last = runs[runs.length - 1];
        if (!last || last[1] !== c.samples.length) runs.push([i + 1, c.samples.length]);
      });
      return full("stsc", 0, 0, u32(runs.length), new Uint8Array(runs.flatMap(([f, n]) => [...u32(f), ...u32(n), ...u32(1)])));
    }
    stsz(t) {
      return full("stsz", 0, 0, u32(0), u32(t.samples.length), new Uint8Array(t.samples.flatMap((s) => u32(s.data.length))));
    }
    stco(chunks, big) {
      return big
        ? full("co64", 0, 0, u32(chunks.length), new Uint8Array(chunks.flatMap((c) => u64(c.offset))))
        : full("stco", 0, 0, u32(chunks.length), new Uint8Array(chunks.flatMap((c) => u32(c.offset))));
    }
  }

  const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function aacASC(rate, ch) {
    const idx = Math.max(0, AAC_RATES.indexOf(rate));
    return new Uint8Array([(2 << 3) | (idx >> 1), ((idx & 1) << 7) | (ch << 3)]);
  }
  function av1C(codec) {
    const [, p, lt, d] = String(codec).split(".");
    const profile = Number(p) || 0, level = parseInt(lt, 10) || 8, tier = /H$/.test(lt || "") ? 1 : 0, depth = Number(d) || 8;
    return new Uint8Array([0x81, (profile << 5) | level, (tier << 7) | ((depth > 8 ? 1 : 0) << 6) | ((depth === 12 ? 1 : 0) << 5) | (0 << 4) | (1 << 3) | (1 << 2), 0]);
  }

  /* ------------------------------------------------------------ WebM */
  function ebmlId(id) { const out = []; let n = id; while (n > 0) { out.unshift(n & 255); n = Math.floor(n / 256); } return out; }
  function ebmlSize(n) {
    for (let len = 1; len <= 8; len++) {
      if (n < 2 ** (7 * len) - 1) {
        const out = new Array(len);
        let v = n;
        for (let i = len - 1; i >= 0; i--) { out[i] = v & 255; v = Math.floor(v / 256); }
        out[0] |= 1 << (8 - len);
        return out;
      }
    }
    throw new Error("EBML size too large");
  }
  const el = (id, body) => { const b = bytes(body); return cat(new Uint8Array([...ebmlId(id), ...ebmlSize(b.length)]), b); };
  const uint = (id, n) => { const out = []; let v = n; do { out.unshift(v & 255); v = Math.floor(v / 256); } while (v > 0); return el(id, out); };
  const flt = (id, x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return el(id, b); };
  const txt = (id, s) => el(id, enc.encode(s));
  const master = (id, ...children) => el(id, cat(...children.map(bytes)));

  class WebmMuxer {
    constructor({ video, audio, duration }) {
      this.v = video || null; this.a = audio || null;
      this.vs = []; this.as = [];
      this.duration = duration || 0; // seconds; trims trailing audio padding and sets Info/Duration
    }
    addVideo(chunk) { const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); this.vs.push({ data: d, ts: chunk.timestamp, key: chunk.type === "key" }); }
    addAudio(chunk, meta) {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.a.description) this.a.description = bytes(meta.decoderConfig.description).slice();
      const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); this.as.push({ data: d, ts: chunk.timestamp, key: true });
    }
    finish() {
      const VNUM = 1, ANUM = this.v ? 2 : 1;
      const header = master(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), txt(0x4282, "webm"), uint(0x4287, 4), uint(0x4285, 2));
      const all = [];
      const limitUs = this.duration ? this.duration * 1e6 : Infinity;
      for (const s of this.vs) all.push({ ...s, track: VNUM });
      for (const s of this.as) if (s.ts < limitUs - 1000) all.push({ ...s, track: ANUM });
      all.sort((x, y) => x.ts - y.ts || (x.track === VNUM ? -1 : 1));
      const base = all.length ? all[0].ts : 0;
      const end = all.length ? Math.max(...all.map((s) => s.ts)) - base : 0;
      const lastV = this.vs.length > 1 ? this.vs[this.vs.length - 1].ts - this.vs[this.vs.length - 2].ts : 0;
      const durationMs = this.duration ? this.duration * 1000 : (end + lastV) / 1000;

      const trackEntries = [];
      if (this.v) {
        const vcodec = /^vp09/.test(this.v.codec) ? "V_VP9" : /^av01/.test(this.v.codec) ? "V_AV1" : "V_VP8";
        trackEntries.push(master(0xae, uint(0xd7, VNUM), uint(0x73c5, 1), uint(0x83, 1), txt(0x86, vcodec),
          ...(vcodec === "V_AV1" ? [el(0x63a2, this.v.description || av1C(this.v.codec))] : []),
          master(0xe0, uint(0xb0, this.v.width), uint(0xba, this.v.height))));
      }
      if (this.a) {
        const head = this.a.description && this.a.description.length >= 19 ? this.a.description : opusHead(this.a.channels, this.a.sampleRate);
        trackEntries.push(master(0xae, uint(0xd7, ANUM), uint(0x73c5, 2), uint(0x83, 2), txt(0x86, "A_OPUS"), el(0x63a2, head),
          uint(0x56aa, 6500000), uint(0x56bb, 80000000),
          master(0xe1, flt(0xb5, this.a.sampleRate), uint(0x9f, this.a.channels))));
      }
      const info = master(0x1549a966, uint(0x2ad7b1, 1000000), txt(0x4d80, "Oxibench"), txt(0x5741, "Oxibench video editor"), flt(0x4489, durationMs));
      const tracks = master(0x1654ae6b, ...trackEntries);

      // Clusters: start a new one at each video key frame, or every 5 s.
      const clusters = [];
      let cur = null;
      for (const s of all) {
        const ms = Math.round((s.ts - base) / 1000);
        const newCluster = !cur || (s.track === VNUM && s.key && ms !== cur.tc) || ms - cur.tc > 5000;
        if (newCluster) { cur = { tc: ms, blocks: [], key: s.track === VNUM && s.key }; clusters.push(cur); }
        const rel = ms - cur.tc;
        cur.blocks.push(el(0xa3, cat(new Uint8Array([0x80 | s.track, (rel >> 8) & 255, rel & 255, s.key ? 0x80 : 0]), s.data)));
      }
      const clusterBytes = clusters.map((c) => master(0x1f43b675, uint(0xe7, c.tc), ...c.blocks));

      // Segment layout: SeekHead, Info, Tracks, Clusters, Cues. SeekHead has fixed-size
      // positions (8-byte uints) so its length does not depend on the values.
      const pos8 = (id, n) => el(id, new Uint8Array(u64(n)));
      const seekEntry = (id, pos) => master(0x4dbb, el(0x53ab, ebmlId(id)), pos8(0x53ac, pos));
      const seekHeadLen = master(0x114d9b74, seekEntry(0x1549a966, 0), seekEntry(0x1654ae6b, 0), seekEntry(0x1c53bb6b, 0)).length;
      const infoPos = seekHeadLen, tracksPos = infoPos + info.length, clustersPos = tracksPos + tracks.length;
      const cuePoints = [];
      let p = clustersPos;
      clusters.forEach((c, i) => {
        if (c.key || i === 0) cuePoints.push(master(0xbb, uint(0xb3, c.tc), master(0xb7, uint(0xf7, this.v ? VNUM : ANUM), pos8(0xf1, p))));
        p += clusterBytes[i].length;
      });
      const cues = master(0x1c53bb6b, ...cuePoints);
      const seekHead = master(0x114d9b74, seekEntry(0x1549a966, infoPos), seekEntry(0x1654ae6b, tracksPos), seekEntry(0x1c53bb6b, p));
      const bodyLen = seekHead.length + info.length + tracks.length + clusterBytes.reduce((n, c) => n + c.length, 0) + cues.length;
      const segHead = new Uint8Array([...ebmlId(0x18538067), ...ebmlSize(bodyLen)]);
      return new Blob([header, segHead, seekHead, info, tracks, ...clusterBytes, cues], { type: "video/webm" });
    }
  }
  function opusHead(ch, rate) {
    return new Uint8Array([...fourcc("OpusHead"), 1, ch, 0x38, 0x01, rate & 255, (rate >> 8) & 255, (rate >> 16) & 255, (rate >>> 24) & 255, 0, 0, 0]);
  }

  /** MediaRecorder writes WebM without a duration (players then cannot seek). Add Info/Duration. */
  async function fixWebmDuration(blob, ms) {
    const head = new Uint8Array(await blob.slice(0, Math.min(blob.size, 65536)).arrayBuffer());
    const readVint = (p, marker) => {
      const first = head[p];
      let len = 1, mask = 0x80;
      while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
      if (len > 8 || p + len > head.length) return null;
      let v = marker ? first : first & (mask - 1), ones = (first & (mask - 1)) === mask - 1;
      for (let i = 1; i < len; i++) { v = v * 256 + head[p + i]; if (head[p + i] !== 255) ones = false; }
      return { v, len, unknown: !marker && ones };
    };
    let p = 0;
    const ebml = readVint(p, true), ebmlSize = ebml && readVint(p + ebml.len, false);
    if (!ebml || ebml.v !== 0x1a45dfa3 || !ebmlSize) return blob;
    p += ebml.len + ebmlSize.len + ebmlSize.v;
    const seg = readVint(p, true), segSize = seg && readVint(p + seg.len, false);
    if (!seg || seg.v !== 0x18538067 || !segSize) return blob;
    p += seg.len + segSize.len;
    for (let guard = 0; guard < 16 && p < head.length; guard++) {
      const id = readVint(p, true), size = id && readVint(p + id.len, false);
      if (!id || !size || size.unknown) return blob;
      const bodyStart = p + id.len + size.len, bodyEnd = bodyStart + size.v;
      if (id.v === 0x1549a966) {
        if (bodyEnd > head.length) return blob;
        const body = head.subarray(bodyStart, bodyEnd);
        const info = master(0x1549a966, body, flt(0x4489, ms));
        // Segment size: keep "unknown" when it was, otherwise grow it.
        const parts = [blob.slice(0, p), info, blob.slice(bodyEnd)];
        if (!segSize.unknown) return blob; // known-size segments come from muxers that write a duration
        return new Blob(parts, { type: blob.type });
      }
      if (id.v === 0x1f43b675) return blob; // reached the clusters without an Info
      p = bodyEnd;
    }
    return blob;
  }

  Object.assign(NS, { Mp4Muxer, WebmMuxer, fixWebmDuration });
})();
