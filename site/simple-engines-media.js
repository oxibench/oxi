/* Oxibench Simple mode · media, file inspection, QR, ZIP, Hex & Apple Vision engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const SVG_NS = "http://www.w3.org/2000/svg";

  /* ------------------------------------------------ SHA-256 & CRC32 */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function sha256Hex(buf) {
    try {
      if (!crypto || !crypto.subtle) return "";
      const hash = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch { return ""; }
  }

  /* ------------------------------------------------ ZIP parser & writer */
  function parseZipEntries(u8) {
    if (u8.length < 22) return [];
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    const minOff = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return [];
    let cdCount = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    // ZIP64: the real counts live in the ZIP64 end record.
    if ((cdCount === 0xffff || off === 0xffffffff) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
      const z64 = Number(dv.getBigUint64(eocd - 12, true));
      if (z64 + 56 <= u8.length && dv.getUint32(z64, true) === 0x06064b50) {
        cdCount = Number(dv.getBigUint64(z64 + 32, true));
        off = Number(dv.getBigUint64(z64 + 48, true));
      }
    }
    const dec = new TextDecoder();
    const entries = [];
    for (let i = 0; i < cdCount && off + 46 <= u8.length && i < 200000; i++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const flags = dv.getUint16(off + 8, true);
      const method = dv.getUint16(off + 10, true);
      const crc = dv.getUint32(off + 16, true);
      let compSize = dv.getUint32(off + 20, true);
      let uncompSize = dv.getUint32(off + 24, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      let localOff = dv.getUint32(off + 42, true);
      if (off + 46 + nameLen + extraLen > u8.length) break;
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
      // ZIP64 extended sizes.
      for (let e = off + 46 + nameLen; e + 4 <= off + 46 + nameLen + extraLen;) {
        const id = dv.getUint16(e, true), sz = dv.getUint16(e + 2, true);
        // A field size past the extra block (or the buffer) is clamped.
        const fieldEnd = Math.min(e + 4 + sz, off + 46 + nameLen + extraLen);
        if (id === 0x0001) {
          let q = e + 4;
          if (uncompSize === 0xffffffff && q + 8 <= fieldEnd) { uncompSize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (compSize === 0xffffffff && q + 8 <= fieldEnd) { compSize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (localOff === 0xffffffff && q + 8 <= fieldEnd) { localOff = Number(dv.getBigUint64(q, true)); }
        }
        e += 4 + sz;
      }
      entries.push({ name, method, compSize, uncompSize, localOff, crc, encrypted: Boolean(flags & 1) });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  const ZIP_MAX_ENTRY = 512 * 1024 * 1024;
  async function extractZipEntry(u8, entry) {
    if (entry.encrypted) throw new Error(`${entry.name} is password-protected; extract it with the oxi CLI (oxi archive unlock)`);
    if (entry.uncompSize > ZIP_MAX_ENTRY) throw new Error(`${entry.name} is ${Math.round(entry.uncompSize / 1048576)} MiB unpacked, too large for the browser; use oxi archive extract`);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const lo = entry.localOff;
    if (lo + 30 > u8.length || dv.getUint32(lo, true) !== 0x04034b50) {
      throw new Error("Invalid local ZIP header");
    }
    const nameLen = dv.getUint16(lo + 26, true);
    const extraLen = dv.getUint16(lo + 28, true);
    const start = lo + 30 + nameLen + extraLen;
    if (start + entry.compSize > u8.length) throw new Error(`${entry.name} is cut off: the archive is truncated`);
    const slice = u8.subarray(start, start + entry.compSize);
    let out;
    if (entry.method === 0) out = slice;
    else if (entry.method === 8 && typeof DecompressionStream === "function") {
      // Stream with a hard cap so a zip bomb cannot exhaust memory.
      const reader = new Blob([slice]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        let r;
        try { r = await reader.read(); } catch { throw new Error(`${entry.name}: the compressed data is damaged`); }
        if (r.done) break;
        total += r.value.length;
        if (total > entry.uncompSize || total > ZIP_MAX_ENTRY) { reader.cancel().catch(() => {}); throw new Error(`${entry.name} unpacks to more bytes than its header says; refusing (possible zip bomb)`); }
        chunks.push(r.value);
      }
      out = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
    } else throw new Error(`Compression method ${entry.method} is not supported in the browser; use oxi archive extract`);
    if (out.length !== entry.uncompSize || crc32(out) !== entry.crc) throw new Error(`${entry.name} failed its CRC check: the archive is damaged`);
    return out;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== "function") return null;
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function buildZip(files, when = new Date()) {
    const enc = new TextEncoder();
    if (files.length > 65535) throw new Error("More than 65,535 files: use the oxi CLI (ZIP64)");
    const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
    const dosDate = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, bytes } of files) {
      if (bytes.length >= 0xffffffff) throw new Error(`${name} is 4 GiB or larger: use the oxi CLI (ZIP64)`);
      const nameBytes = enc.encode(name);
      const crc = crc32(bytes);
      const packed = bytes.length > 64 ? await deflateRaw(bytes) : null;
      const useDeflate = packed && packed.length < bytes.length;
      const data = useDeflate ? packed : bytes;
      const method = useDeflate ? 8 : 0;
      const utf8 = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0;
      const lh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, utf8, true);
      ldv.setUint16(8, method, true);
      ldv.setUint16(10, dosTime, true);
      ldv.setUint16(12, dosDate, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, data.length, true);
      ldv.setUint32(22, bytes.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      locals.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 0x0314, true); // made by: Unix, spec 2.0
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, utf8, true);
      cdv.setUint16(10, method, true);
      cdv.setUint16(12, dosTime, true);
      cdv.setUint16(14, dosDate, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, bytes.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint32(38, (0o100644 << 16) >>> 0, true); // regular file, rw-r--r--
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);
      offset += lh.length + data.length;
      if (offset >= 0xffffffff) throw new Error("The ZIP would exceed 4 GiB: use the oxi CLI (ZIP64)");
    }
    const cdSize = centrals.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, files.length, true);
    edv.setUint16(10, files.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    return new Blob([...locals, ...centrals, eocd], { type: "application/zip" });
  }

  /* ------------------------------------------------ Universal File Inspector */
  function readImageSize(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve({ w: img.naturalWidth, h: img.naturalHeight }); };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  /* ------------------------------------------------ audio & video headers
   * Reads only what the container states up front: no decoding. Every read is bounds-checked;
   * a malformed file gives fewer details, never an exception. */
  const VIDEO_TOOLS = ["video-trim", "video-extract-audio", "video-convert", "video-to-gif", "video-thumbnail", "video-strip", "video-info", "video-frames"];
  const VIDEO_CONTAINER_TOOLS = ["video-trim", "video-extract-audio", "video-convert", "video-strip", "video-info"];
  const AUDIO_TOOLS = ["audio-convert", "audio-trim", "audio-volume", "audio-normalize", "audio-fade", "audio-silence", "audio-info", "audio-tags", "audio-strip", "audio-waveform"];
  const CODEC_NAMES = {
    avc1: "H.264", avc3: "H.264", hvc1: "HEVC (H.265)", hev1: "HEVC (H.265)", dvh1: "HEVC (Dolby Vision)", dvhe: "HEVC (Dolby Vision)",
    av01: "AV1", vp08: "VP8", vp09: "VP9", mp4v: "MPEG-4 Part 2", apcn: "ProRes", apch: "ProRes", apcs: "ProRes", apco: "ProRes", ap4h: "ProRes 4444",
    mp4a: "AAC", alac: "ALAC", Opus: "Opus", "ac-3": "AC-3", "ec-3": "E-AC-3", fLaC: "FLAC", ".mp3": "MP3", lpcm: "PCM", sowt: "PCM", twos: "PCM",
  };
  const DECODABLE = new Set(["H.264", "AV1", "VP8", "VP9"]);
  function fmtDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return null;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const tenths = h === 0 && m === 0 && s < 10;
    const ss = s.toFixed(tenths ? 1 : 0).padStart(tenths ? 4 : 2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }
  /** Index of a byte sequence in u8[from, to), or -1. */
  function findBytes(u8, seq, from = 0, to = u8.length) {
    const end = Math.min(to, u8.length) - seq.length;
    outer: for (let i = Math.max(0, from); i <= end; i++) {
      for (let j = 0; j < seq.length; j++) if (u8[i + j] !== seq[j]) continue outer;
      return i;
    }
    return -1;
  }
  const str4 = (u8, o) => (o + 4 <= u8.length ? String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]) : "");
  /** ISO BMFF boxes in [start, end): {type, start (content), end}. */
  function boxes(u8, dv, start, end) {
    const out = [];
    let o = start;
    while (o + 8 <= end && out.length < 4096) {
      let size = dv.getUint32(o);
      const type = str4(u8, o + 4);
      let head = 8;
      if (size === 1) {
        if (o + 16 > end) break;
        size = dv.getUint32(o + 8) * 2 ** 32 + dv.getUint32(o + 12);
        head = 16;
      } else if (size === 0) size = end - o;
      if (size < head || o + size > end) { out.push({ type, start: o + head, end }); break; }
      out.push({ type, start: o + head, end: o + size });
      o += size;
    }
    return out;
  }
  const child = (u8, dv, box, type) => (box ? boxes(u8, dv, box.start, box.end).find((b) => b.type === type) : null);
  function sniffIsoBmff(u8, ext) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const brand = str4(u8, 8);
    const top = boxes(u8, dv, 0, u8.length);
    const moov = top.find((b) => b.type === "moov");
    let format = "MP4";
    let mime = "video/mp4";
    if (brand === "qt  " || ext === "mov") { format = "MOV"; mime = "video/quicktime"; }
    else if (/^M4[AB] /.test(brand) || ext === "m4a") { format = "M4A"; mime = "audio/mp4"; }
    else if (/^3g/.test(brand)) { format = "3GP"; mime = "video/3gpp"; }
    const details = [["Container", `ISO BMFF, brand “${brand.trim()}”`]];
    let video = null;
    let audio = null;
    let duration = 0;
    if (moov) {
      const mvhd = child(u8, dv, moov, "mvhd");
      if (mvhd && mvhd.start + 32 <= mvhd.end) {
        const v1 = u8[mvhd.start] === 1;
        const scale = dv.getUint32(mvhd.start + (v1 ? 20 : 12));
        const dur = v1 ? dv.getUint32(mvhd.start + 24) * 2 ** 32 + dv.getUint32(mvhd.start + 28) : dv.getUint32(mvhd.start + 16);
        if (scale) duration = dur / scale;
      }
      for (const trak of boxes(u8, dv, moov.start, moov.end).filter((b) => b.type === "trak")) {
        const mdia = child(u8, dv, trak, "mdia");
        const hdlr = child(u8, dv, mdia, "hdlr");
        const kind = hdlr ? str4(u8, hdlr.start + 8) : "";
        const stsd = child(u8, dv, child(u8, dv, child(u8, dv, mdia, "minf"), "stbl"), "stsd");
        const fourcc = stsd && stsd.start + 16 <= stsd.end ? str4(u8, stsd.start + 12) : "";
        const codec = CODEC_NAMES[fourcc] || fourcc.trim() || "unknown";
        if (kind === "vide" && !video) {
          video = { codec };
          const tkhd = child(u8, dv, trak, "tkhd");
          if (tkhd) {
            const at = tkhd.start + (u8[tkhd.start] === 1 ? 88 : 76);
            if (at + 8 <= tkhd.end) { video.w = dv.getUint32(at) >>> 16; video.h = dv.getUint32(at + 4) >>> 16; }
          }
        } else if (kind === "soun" && !audio) audio = { codec };
      }
      if (video && format === "M4A") { format = "MP4"; mime = "video/mp4"; }
      if (!video && audio && format === "MP4") { format = "M4A"; mime = "audio/mp4"; }
    } else {
      details.push(["Note", "No movie header (moov) found: the file may be cut off."]);
    }
    const d = fmtDuration(duration);
    if (d) details.push(["Duration", d]);
    if (video) details.push(["Video", `${video.codec}${video.w ? `, ${video.w} × ${video.h}` : ""}`]);
    if (audio) details.push(["Audio", audio.codec]);
    if (moov) {
      const text = new TextDecoder("latin1").decode(u8.subarray(moov.start, Math.min(moov.end, moov.start + 4_000_000)));
      if (/ISO6709|\xa9xyz/.test(text)) details.push(["Location", "GPS coordinates inside (Remove video metadata drops them)"]);
    }
    let suggestedIds;
    if (video) {
      suggestedIds = DECODABLE.has(video.codec) ? VIDEO_TOOLS : VIDEO_CONTAINER_TOOLS;
      if (!DECODABLE.has(video.codec)) details.push(["Frames", `${video.codec} cannot be decoded in the browser engine: GIF, thumbnail and frame tools need H.264, VP8, VP9 or AV1`]);
    } else {
      suggestedIds = AUDIO_TOOLS;
    }
    return { format, mime, details, suggestedIds };
  }
  function sniffMatroska(u8, ext) {
    const head = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(u8.length, 65536)));
    const webm = /webm/.test(head.slice(0, 64)) || ext === "webm";
    const details = [["Container", webm ? "WebM (Matroska)" : "Matroska"]];
    const v = /V_(VP9|VP8|AV1|MPEG4\/ISO\/AVC|MPEGH\/ISO\/HEVC)/.exec(head);
    const a = /A_(OPUS|VORBIS|AAC|FLAC|MPEG\/L3|AC3|PCM)/.exec(head);
    const vname = v ? ({ "MPEG4/ISO/AVC": "H.264", "MPEGH/ISO/HEVC": "HEVC (H.265)" }[v[1]] || v[1]) : null;
    // Segment Info: TimecodeScale (2AD7B1, default 1 ms) and Duration (4489, a float in those units).
    let scale = 1e6;
    const ts = findBytes(u8, [0x2a, 0xd7, 0xb1], 0, 65536);
    if (ts >= 0 && ts + 4 < u8.length) {
      const len = u8[ts + 3] & 0x7f;
      if (u8[ts + 3] & 0x80 && len >= 1 && len <= 8 && ts + 4 + len <= u8.length) { let n = 0; for (let i = 0; i < len; i++) n = n * 256 + u8[ts + 4 + i]; if (n) scale = n; }
    }
    const di = findBytes(u8, [0x44, 0x89], 0, 65536);
    if (di >= 0 && di + 3 < u8.length) {
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const sz = u8[di + 2];
      let dur = null;
      if (sz === 0x84 && di + 7 <= u8.length) dur = dv.getFloat32(di + 3);
      else if (sz === 0x88 && di + 11 <= u8.length) dur = dv.getFloat64(di + 3);
      const d = dur != null ? fmtDuration((dur * scale) / 1e9) : null;
      if (d) details.push(["Duration", d]);
    }
    if (vname) details.push(["Video", vname]);
    if (a) details.push(["Audio", { "MPEG/L3": "MP3", OPUS: "Opus", VORBIS: "Vorbis" }[a[1]] || a[1]]);
    const isVideo = Boolean(v) || !a;
    return {
      format: webm ? "WEBM" : "MKV",
      mime: webm ? (isVideo ? "video/webm" : "audio/webm") : "video/x-matroska",
      details,
      suggestedIds: isVideo ? (!vname || DECODABLE.has(vname) ? VIDEO_TOOLS : VIDEO_CONTAINER_TOOLS) : ["video-extract-audio", "video-info", "video-convert", "video-strip"],
    };
  }
  const MP3_RATES = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]];
  const MP3_KBPS_L3 = { 3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
  function sniffAudio(u8) {
    const n = u8.length;
    const latin = (a, b) => new TextDecoder("latin1").decode(u8.subarray(a, Math.min(n, b)));
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const ch = (c) => (c === 1 ? "mono" : c === 2 ? "stereo" : `${c} channels`);
    // WAV
    if (latin(0, 4) === "RIFF" && latin(8, 12) === "WAVE") {
      const details = [];
      let o = 12;
      let rate = 0;
      let byteRate = 0;
      for (let i = 0; i < 64 && o + 8 <= n; i++) {
        const id = latin(o, o + 4);
        const size = dv.getUint32(o + 4, true);
        if (id === "fmt " && o + 24 <= n) {
          const fmt = dv.getUint16(o + 8, true);
          const chans = dv.getUint16(o + 10, true);
          rate = dv.getUint32(o + 12, true);
          byteRate = dv.getUint32(o + 16, true);
          const bits = dv.getUint16(o + 22, true);
          details.push(["Audio", `${fmt === 3 ? "float" : "PCM"} ${bits}-bit, ${rate} Hz, ${ch(chans)}`]);
        } else if (id === "data") {
          const d = byteRate ? fmtDuration(Math.min(size, n - o - 8) / byteRate) : null;
          if (d) details.push(["Duration", d]);
          break;
        }
        o += 8 + size + (size & 1);
      }
      return { format: "WAV", mime: "audio/wav", details };
    }
    // FLAC: STREAMINFO is the first metadata block.
    if (latin(0, 4) === "fLaC" && n >= 42) {
      const rate = (u8[18] << 12) | (u8[19] << 4) | (u8[20] >> 4);
      const chans = ((u8[20] >> 1) & 7) + 1;
      const bits = (((u8[20] & 1) << 4) | (u8[21] >> 4)) + 1;
      const samples = (u8[21] & 15) * 2 ** 32 + dv.getUint32(22);
      const details = [["Audio", `FLAC ${bits}-bit, ${rate} Hz, ${ch(chans)}`]];
      const d = rate ? fmtDuration(samples / rate) : null;
      if (d) details.push(["Duration", d]);
      return { format: "FLAC", mime: "audio/flac", details };
    }
    // Ogg: the first packet names the codec; the last page's granule position gives the length.
    if (latin(0, 4) === "OggS" && n > 64) {
      const segs = u8[26];
      const p = 27 + segs;
      const first = latin(p, p + 8);
      let format = "OGG";
      let codec = "Ogg";
      let rate = 0;
      let preskip = 0;
      let mime = "audio/ogg";
      if (first === "OpusHead" && p + 16 <= n) { format = "OPUS"; codec = "Opus"; rate = 48000; preskip = dv.getUint16(p + 10, true); }
      else if (first.slice(1, 7) === "vorbis" && p + 16 <= n) { codec = "Vorbis"; rate = dv.getUint32(p + 12, true); }
      else if (first.slice(1, 5) === "FLAC") codec = "FLAC";
      else if (u8[p] === 0x80 && first.slice(1, 7) === "theora") { codec = "Theora video"; mime = "video/ogg"; }
      const details = [["Audio", rate ? `${codec}, ${codec === "Opus" ? "48000 Hz (Opus)" : `${rate} Hz`}` : codec]];
      const tail = latin(Math.max(0, n - 65536), n);
      const last = tail.lastIndexOf("OggS");
      if (rate && last >= 0) {
        const at = Math.max(0, n - 65536) + last + 6;
        if (at + 8 <= n) {
          const g = dv.getUint32(at, true) + dv.getUint32(at + 4, true) * 2 ** 32;
          const d = fmtDuration((g - preskip) / rate);
          if (d) details.push(["Duration", d]);
        }
      }
      return { format, mime, details };
    }
    // MP3 (optionally after an ID3v2 tag) and ADTS AAC.
    let o = 0;
    const details = [];
    if (latin(0, 3) === "ID3" && n > 10) {
      o = 10 + ((u8[6] & 0x7f) << 21 | (u8[7] & 0x7f) << 14 | (u8[8] & 0x7f) << 7 | (u8[9] & 0x7f));
      details.push(["Tags", `ID3v2.${u8[3]}`]);
    }
    // Skip zero padding after the tag.
    for (let i = 0; i < 4096 && o < n && u8[o] === 0; i++) o++;
    if (o + 4 <= n && u8[o] === 0xff && (u8[o + 1] & 0xf6) === 0xf0) {
      const sr = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350][(u8[o + 2] >> 2) & 15];
      const chans = ((u8[o + 2] & 1) << 2) | (u8[o + 3] >> 6);
      details.push(["Audio", `AAC (ADTS)${sr ? `, ${sr} Hz` : ""}${chans ? `, ${ch(chans)}` : ""}`]);
      return { format: "AAC", mime: "audio/aac", details };
    }
    if (o + 4 <= n && u8[o] === 0xff && (u8[o + 1] & 0xe0) === 0xe0 && ((u8[o + 1] >> 1) & 3) === 1) {
      const ver = (u8[o + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
      const rates = MP3_RATES[ver];
      const rate = rates ? rates[(u8[o + 2] >> 2) & 3] : 0;
      const kbps = (MP3_KBPS_L3[ver === 3 ? 3 : 2] || [])[u8[o + 2] >> 4] || 0;
      const chans = (u8[o + 3] >> 6) === 3 ? 1 : 2;
      // A Xing ("Info" when CBR) header in the first frame may count the frames.
      const win = latin(o, o + 200);
      const xi = Math.max(win.indexOf("Xing"), win.indexOf("Info"));
      const vbr = /Xing|VBRI/.test(win);
      let dur = 0;
      if (xi >= 0 && o + xi + 12 <= n && dv.getUint32(o + xi + 4) & 1 && rate) dur = (dv.getUint32(o + xi + 8) * (ver === 3 ? 1152 : 576)) / rate;
      else if (kbps && !vbr) dur = ((n - o) * 8) / (kbps * 1000);
      details.push(["Audio", `MP3${kbps && !vbr ? `, ${kbps} kbps` : vbr ? ", variable bitrate" : ""}${rate ? `, ${rate} Hz` : ""}, ${ch(chans)}`]);
      const d = fmtDuration(dur);
      if (d) details.push(["Duration", d]);
      return { format: "MP3", mime: "audio/mpeg", details };
    }
    if (details.length) return { format: "MP3", mime: "audio/mpeg", details }; // ID3 tag, frames further on
    return null;
  }
  /** Audio or video by its header, or null. */
  function sniffMedia(u8, ext) {
    try {
      if (u8.length > 12 && str4(u8, 4) === "ftyp") return sniffIsoBmff(u8, ext);
      if (u8.length > 4 && u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return sniffMatroska(u8, ext);
      const a = sniffAudio(u8);
      if (a) return Object.assign(a, { suggestedIds: AUDIO_TOOLS });
    } catch { /* malformed: fall through to the generic answer */ }
    return null;
  }
  window.OXI_SNIFF_MEDIA = sniffMedia;

  window.OXI_INSPECT_FILE = async function inspectFile(file) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    const head = new TextDecoder("latin1").decode(u8.subarray(0, 512));
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const sha256 = await sha256Hex(buf);
    const details = [];
    let format = "BIN";
    let badgeClass = "fmt";
    let mime = file.type || "application/octet-stream";
    let suggestedIds = ["file-inspect", "hex-viewer", "checksum", "file-encrypt"];
    let media = null;
    let mediaDetails = [];

    if (u8.length === 0) {
      format = "EMPTY";
      details.push(["Note", "The file is empty (0 bytes): there is nothing to convert."]);
      suggestedIds = ["file-inspect"];
    } else if (head.startsWith("%PDF-")) {
      format = "PDF"; badgeClass = "fmt fmt--pdf"; mime = "application/pdf";
      const ver = head.slice(5, 8);
      const textAll = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(u8.length, 2_000_000)));
      let pages = (textAll.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
      // Page objects inside compressed object streams are invisible here: fall back to the largest /Count.
      if (!pages) for (const m of textAll.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) pages = Math.max(pages, Number(m[1] || m[2]));
      details.push(["PDF Version", ver]);
      details.push(["Pages (est.)", pages > 0 ? String(pages) : "unknown (compressed; use pdf.info in the CLI)"]);
      if (textAll.includes("/Encrypt")) details.push(["Security", "Encrypted"]);
      suggestedIds = ["pdf-merge", "pdf-split", "pdf-rotate", "pdf-extract-text", "pdf-page-numbers", "pdf-watermark", "pdf-compress", "pdf-info"];
    } else if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
      format = "PNG"; badgeClass = "fmt fmt--image"; mime = "image/png";
      const dim = await readImageSize(file);
      if (dim) details.push(["Dimensions", `${dim.w} × ${dim.h}`]);
      suggestedIds = ["img-to-svg", "image-compress", "image-convert", "image-resize", "image-bg-remove", "screenshot-studio", "strip-exif", "image-palette"];
    } else if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) {
      format = "JPEG"; badgeClass = "fmt fmt--image"; mime = "image/jpeg";
      const dim = await readImageSize(file);
      if (dim) details.push(["Dimensions", `${dim.w} × ${dim.h}`]);
      suggestedIds = ["img-to-svg", "image-compress", "image-convert", "image-resize", "image-crop", "strip-exif", "image-filters", "image-palette"];
    } else if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") {
      format = "WEBP"; badgeClass = "fmt fmt--image"; mime = "image/webp";
      const dim = await readImageSize(file);
      if (dim) details.push(["Dimensions", `${dim.w} × ${dim.h}`]);
      suggestedIds = ["img-to-svg", "image-convert", "image-compress", "image-resize", "strip-exif", "image-palette"];
    } else if (head.startsWith("GIF8")) {
      format = "GIF"; badgeClass = "fmt fmt--image"; mime = "image/gif";
      suggestedIds = ["gif-to-video", "img-to-svg", "image-convert", "image-resize", "image-base64", "hex-viewer"];
    } else if (head.startsWith("BM")) {
      format = "BMP"; badgeClass = "fmt fmt--image"; mime = "image/bmp";
      suggestedIds = ["img-to-svg", "image-convert", "image-compress", "image-resize"];
    } else if (u8.length > 12 && head.slice(4, 8) === "ftyp" && /heic|heix|mif1|msf1/i.test(head.slice(8, 16))) {
      format = "HEIC"; badgeClass = "fmt fmt--image"; mime = "image/heic";
      details.push(["Container", "ISO BMFF / HEIF"]);
      suggestedIds = ["apple-heic", "apple-lift", "file-inspect", "hex-viewer", "checksum"];
    } else if ((media = sniffMedia(u8, ext))) {
      ({ format, mime, details: mediaDetails, suggestedIds } = media);
      details.push(...mediaDetails);
      badgeClass = "fmt fmt--media";
    } else if (u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04) {
      const entries = parseZipEntries(u8);
      const names = new Set(entries.map((e) => e.name));
      details.push(["Entries", String(entries.length)]);
      if (names.has("word/document.xml") || ext === "docx") {
        format = "DOCX"; badgeClass = "fmt fmt--docs"; mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        suggestedIds = ["docx-to-pdf", "docx-to-md", "office-inspect", "zip-extract", "file-encrypt"];
      } else if (names.has("xl/workbook.xml") || ext === "xlsx") {
        format = "XLSX"; badgeClass = "fmt fmt--sheets"; mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        suggestedIds = ["xlsx-to-csv", "office-inspect", "zip-extract", "checksum"];
      } else if (names.has("ppt/presentation.xml") || ext === "pptx") {
        format = "PPTX"; badgeClass = "fmt fmt--docs"; mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        suggestedIds = ["pptx-to-pdf", "office-inspect", "zip-extract", "checksum"];
      } else {
        format = "ZIP"; badgeClass = "fmt fmt--archive"; mime = "application/zip";
        suggestedIds = ["zip-extract", "file-inspect", "checksum", "hex-viewer"];
      }
    } else if (u8[0] === 0x1f && u8[1] === 0x8b) {
      format = "GZIP"; badgeClass = "fmt fmt--archive"; mime = "application/gzip";
      suggestedIds = ["tar-create", "file-inspect", "checksum", "hex-viewer"];
    } else if (u8[0] === 0x28 && u8[1] === 0xb5 && u8[2] === 0x2f && u8[3] === 0xfd) {
      format = "ZSTD"; badgeClass = "fmt fmt--archive"; mime = "application/zstd";
      suggestedIds = ["zstd-compress", "file-inspect", "checksum", "hex-viewer"];
    } else if (head.startsWith("7z\xbc\xaf")) {
      format = "7Z"; badgeClass = "fmt fmt--archive"; mime = "application/x-7z-compressed";
      suggestedIds = ["7z-extract", "file-inspect", "checksum", "hex-viewer"];
    } else if (head.startsWith("OXI1")) {
      format = "OXENC"; badgeClass = "fmt fmt--security"; mime = "application/octet-stream";
      details.push(["Cipher", "AES-256-GCM (PBKDF2)"]);
      suggestedIds = ["file-decrypt", "checksum", "hex-viewer"];
    } else {
      const txt = new TextDecoder("utf-8", { fatal: false }).decode(u8.subarray(0, 65536)).trim();
      if (/<svg[\s>]/i.test(txt)) {
        format = "SVG"; badgeClass = "fmt fmt--media"; mime = "image/svg+xml";
        suggestedIds = ["svg-to-png", "svg-optimize", "image-base64", "checksum"];
      } else if ((txt.startsWith("{") || txt.startsWith("[")) && (() => { try { JSON.parse(txt); return true; } catch { return false; } })()) {
        format = "JSON"; badgeClass = "fmt fmt--security"; mime = "application/json";
        suggestedIds = ["json-format", "json-minify", "json-yaml", "json-to-csv", "json-flatten", "json-path"];
      } else if (ext === "csv" || (txt.includes(",") && txt.split("\n").length > 1 && txt.split("\n")[0].split(",").length >= 2)) {
        format = "CSV"; badgeClass = "fmt fmt--sheets"; mime = "text/csv";
        details.push(["Rows", String(txt.split(/\r?\n/).filter(Boolean).length)]);
        suggestedIds = ["csv-to-json", "csv-clean", "csv-stats", "checksum"];
      } else if (/^<!doctype html|^<html/i.test(txt)) {
        format = "HTML"; badgeClass = "fmt fmt--docs"; mime = "text/html";
        suggestedIds = ["html-to-md", "html-to-text", "code-minify", "word-count"];
      } else if (ext === "md" || ext === "markdown") {
        format = "MD"; badgeClass = "fmt fmt--docs"; mime = "text/markdown";
        suggestedIds = ["md-preview", "md-to-pdf", "word-count", "text-clean"];
      } else if (/^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]*$/.test(txt.slice(0, 512))) {
        format = "TEXT"; badgeClass = "fmt"; mime = "text/plain";
        details.push(["Lines", String(txt.split(/\r?\n/).length)]);
        suggestedIds = ["word-count", "case-convert", "line-tools", "redact-text", "base64", "checksum"];
      }
    }
    return { format, badgeClass, mime, size: file.size, sha256, details, suggestedIds };
  };

  /* ------------------------------------------------ BMP & ICO encoders */
  function canvasToBmpBlob(canvas) {
    const w = canvas.width, h = canvas.height;
    const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
    const rowSize = Math.ceil((w * 3) / 4) * 4;
    const imgSize = rowSize * h;
    const buf = new ArrayBuffer(54 + imgSize);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    dv.setUint8(0, 0x42); dv.setUint8(1, 0x4d);
    dv.setUint32(2, 54 + imgSize, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    dv.setUint32(34, imgSize, true);
    for (let y = 0; y < h; y++) {
      const dstRow = 54 + (h - 1 - y) * rowSize;
      for (let x = 0; x < w; x++) {
        const si = (y * w + x) * 4;
        const di = dstRow + x * 3;
        u8[di] = data[si + 2]; u8[di + 1] = data[si + 1]; u8[di + 2] = data[si];
      }
    }
    return new Blob([buf], { type: "image/bmp" });
  }

  async function buildIcoBlob(img, sizes) {
    const frames = [];
    for (const s of sizes) {
      const c = document.createElement("canvas");
      c.width = s; c.height = s;
      const g = c.getContext("2d");
      const iw = img.naturalWidth || img.width || s, ih = img.naturalHeight || img.height || s;
      const k = Math.min(s / iw, s / ih);
      const dw = Math.max(1, Math.round(iw * k)), dh = Math.max(1, Math.round(ih * k));
      g.imageSmoothingQuality = "high";
      g.drawImage(img, Math.floor((s - dw) / 2), Math.floor((s - dh) / 2), dw, dh);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      if (!blob) throw new Error("The browser could not encode the icon");
      frames.push({ size: s, bytes: new Uint8Array(await blob.arrayBuffer()) });
    }
    const headerSize = 6 + frames.length * 16;
    const total = headerSize + frames.reduce((a, f) => a + f.bytes.length, 0);
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, 0, true); dv.setUint16(2, 1, true); dv.setUint16(4, frames.length, true);
    let off = headerSize;
    frames.forEach((f, i) => {
      const e = 6 + i * 16;
      out[e] = f.size >= 256 ? 0 : f.size;
      out[e + 1] = f.size >= 256 ? 0 : f.size;
      dv.setUint16(e + 4, 1, true);
      dv.setUint16(e + 6, 32, true);
      dv.setUint32(e + 8, f.bytes.length, true);
      dv.setUint32(e + 12, off, true);
      out.set(f.bytes, off);
      off += f.bytes.length;
    });
    return new Blob([out], { type: "image/x-icon" });
  }

  function makeSampleImageFile() {
    const c = document.createElement("canvas");
    c.width = 720; c.height = 460;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 720, 460);
    const grad = g.createLinearGradient(60, 40, 660, 420);
    grad.addColorStop(0, "#1c2028");
    grad.addColorStop(0.55, "#2b3240");
    grad.addColorStop(1, "#e8622b");
    g.fillStyle = grad;
    g.beginPath(); g.roundRect(60, 50, 600, 360, 28); g.fill();
    g.fillStyle = "#f27842";
    g.beginPath(); g.arc(540, 175, 78, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#5ad4a5";
    g.beginPath(); g.arc(470, 295, 42, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#ffffff";
    g.font = "bold 46px -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText("Oxibench Studio", 105, 215);
    g.fillStyle = "#d0d4dc";
    g.font = "22px ui-monospace, monospace";
    g.fillText("720 × 460 · 100% local canvas", 105, 258);
    return new Promise((res) => c.toBlob((b) => res(new File([b], "sample-photo.png", { type: "image/png" })), "image/png"));
  }

  /* ------------------------------------------------ IMAGE STUDIO ENGINE */
  E.image = function runImage(mount, ctx) {
    const mode = (ctx.tool.kind.split(":")[1] || "compress");
    if (mode === "vectorize") return runVectorize(mount, ctx);
    const { el } = ctx;
    let srcFile = null;
    let srcImg = null;
    let outBlob = null;
    let outName = "output.png";
    let srcUrl = null;
    let outUrl = null;
    let disposed = false;

    const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };

    ctx.onCleanup(() => {
      disposed = true;
      beforeImg.removeAttribute("src");
      afterImg.removeAttribute("src");
      deferRevoke(srcUrl); srcUrl = null;
      deferRevoke(outUrl); outUrl = null;
    });

    const controls = el("div", { class: "sx-row" });
    const beforeImg = el("img", { alt: "Original preview" });
    const afterImg = el("img", { alt: "Output preview" });
    const beforeCap = el("div", { class: "sx-preview__cap" });
    const afterCap = el("div", { class: "sx-preview__cap" });
    const saveBadge = el("span", { class: "sx-save", hidden: true });
    const extraBox = el("div", {});
    const dlBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download result", disabled: true, onClick: () => { if (outBlob) ctx.download(outBlob, outName, outBlob.type); } });

    const fmtSel = el("select", {},
      el("option", { value: "image/webp", text: "WebP (.webp)" }),
      el("option", { value: "image/jpeg", text: "JPEG (.jpg)" }),
      el("option", { value: "image/png", text: "PNG (.png)" }),
      el("option", { value: "image/bmp", text: "BMP (.bmp)" }),
      mode === "convert" ? el("option", { value: "image/x-icon", text: "ICO (.ico, up to 256 px)" }) : null,
    );
    if (mode === "compress") fmtSel.value = "image/jpeg";
    if (["circle", "rounded", "bgremove", "screenshot", "svgpng", "strip"].includes(mode)) fmtSel.value = "image/png";

    const qIn = el("input", { type: "range", min: "10", max: "100", value: mode === "compress" ? "75" : "88" });
    const qOut = el("output", { text: `${qIn.value}%` });
    const wIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "8192", value: "800" });
    const hIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "8192", value: "600" });
    const lockCb = el("input", { type: "checkbox", checked: true });
    const ratioSel = el("select", {},
      el("option", { value: "1", text: "1:1 Square" }),
      el("option", { value: "1.3333", text: "4:3 Classic" }),
      el("option", { value: "1.7778", text: "16:9 Widescreen" }),
      el("option", { value: "0.8", text: "4:5 Portrait" }),
      el("option", { value: "1.5", text: "3:2 Photo" }),
      el("option", { value: "0.5625", text: "9:16 Story" }),
      el("option", { value: "0.75", text: "3:4 Portrait" }),
    );
    const zoomIn = el("input", { type: "range", min: "100", max: "400", value: "100" });
    const posXIn = el("input", { type: "range", min: "0", max: "100", value: "50" });
    const posYIn = el("input", { type: "range", min: "0", max: "100", value: "50" });
    const tileCb = el("input", { type: "checkbox" });
    const radIn = el("input", { type: "range", min: "0", max: "160", value: "40" });
    const radOut = el("output", { text: "40px" });
    let rotDeg = 0, flipH = false, flipV = false;
    const filterSel = el("select", {},
      el("option", { value: "grayscale(100%)", text: "Grayscale (B&W)" }),
      el("option", { value: "sepia(90%)", text: "Sepia Vintage" }),
      el("option", { value: "invert(100%)", text: "Invert Colors" }),
      el("option", { value: "blur(4px)", text: "Soft Blur" }),
      el("option", { value: "contrast(135%) saturate(125%)", text: "Vivid Punch" }),
      el("option", { value: "brightness(115%) contrast(92%)", text: "Warm Matte" }),
      el("option", { value: "hue-rotate(180deg)", text: "Hue Shift 180°" }),
      el("option", { value: "duotone", text: "Duotone (navy → copper)" }),
    );
    const tolIn = el("input", { type: "range", min: "5", max: "120", value: "42" });
    const tolOut = el("output", { text: "42" });
    const bgTargetSel = el("select", {},
      el("option", { value: "corner", text: "Auto (top-left corner)" }),
      el("option", { value: "white", text: "Pure white (#ffffff)" }),
    );
    const gradSel = el("select", {},
      el("option", { value: "#e8622b,#1b1f29", text: "Oxide Copper" }),
      el("option", { value: "#3b82f6,#1e1b4b", text: "Midnight Cobalt" }),
      el("option", { value: "#10b981,#0f172a", text: "Emerald Slate" }),
      el("option", { value: "#ec4899,#6366f1", text: "Sunset Pulse" }),
    );
    const padIn = el("input", { type: "range", min: "24", max: "110", value: "56" });
    const wmIn = el("input", { type: "text", value: "© Oxibench" });
    const pixIn = el("input", { type: "range", min: "4", max: "32", value: "12" });
    const scaleSel = el("select", {},
      el("option", { value: "1", text: "1× Native" }),
      el("option", { value: "2", text: "2× Retina" }),
      el("option", { value: "4", text: "4× Ultra" }),
    );

    const field = (label, input, out) => el("label", { class: "sx-field" },
      el("span", {}, label, out ? [" ", out] : null),
      input,
    );

    if (["compress", "convert", "strip"].includes(mode)) {
      controls.append(field("Format", fmtSel));
      if (mode !== "strip") controls.append(field("Quality", qIn, qOut));
    } else if (mode === "resize") {
      controls.append(field("Width (px)", wIn), field("Height (px)", hIn), el("label", { class: "sx-check" }, lockCb, "Lock ratio"), field("Format", fmtSel));
    } else if (mode === "crop") {
      controls.append(field("Aspect ratio", ratioSel), field("Zoom %", zoomIn), field("Horizontal position", posXIn), field("Vertical position", posYIn), field("Format", fmtSel));
    } else if (mode === "rounded") {
      controls.append(field("Corner radius", radIn, radOut));
    } else if (mode === "rotate") {
      controls.append(
        el("button", { type: "button", class: "btn btn--ghost", text: "Rotate 90° ↻", onClick: () => { rotDeg = (rotDeg + 90) % 360; render(); } }),
        el("button", { type: "button", class: "btn btn--ghost", text: "Flip H ↔", onClick: () => { flipH = !flipH; render(); } }),
        el("button", { type: "button", class: "btn btn--ghost", text: "Flip V ↕", onClick: () => { flipV = !flipV; render(); } }),
        field("Format", fmtSel),
      );
    } else if (mode === "filters") {
      controls.append(field("Filter", filterSel), field("Format", fmtSel));
    } else if (mode === "bgremove") {
      controls.append(field("Background color", bgTargetSel), field("Tolerance", tolIn, tolOut));
    } else if (mode === "screenshot") {
      controls.append(field("Backdrop", gradSel), field("Padding", padIn));
    } else if (mode === "watermark") {
      controls.append(field("Watermark text", wmIn), el("label", { class: "sx-check" }, tileCb, "Tile across the image"), field("Format", fmtSel));
    } else if (mode === "pixelate") {
      controls.append(field("Pixel block size", pixIn), field("Format", fmtSel));
    } else if (mode === "svgpng") {
      controls.append(field("Export scale", scaleSel));
    }

    const MAX_PIXELS = 50 * 1000 * 1000; // browsers refuse canvases much larger than this
    const errBox = el("div", { class: "sx-msg sx-msg--err", hidden: true });
    const showErr = (t) => { errBox.hidden = !t; errBox.textContent = t || ""; if (t) { dlBtn.disabled = true; outBlob = null; afterImg.removeAttribute("src"); afterCap.textContent = ""; saveBadge.hidden = true; } };
    let renderGen = 0;

    function makeCanvas(w, h) {
      if (!(w >= 1 && h >= 1) || w * h > MAX_PIXELS || w > 32767 || h > 32767) {
        throw new Error(`The output would be ${Math.round(w)} × ${Math.round(h)} px, larger than this browser can handle (about ${MAX_PIXELS / 1e6} MP). Use the CLI for huge images.`);
      }
      const c = document.createElement("canvas");
      c.width = Math.round(w); c.height = Math.round(h);
      return c;
    }

    // Pixel-level filters, so they also work where canvas `filter` is unsupported (Safari).
    function applyPixelFilter(c, name) {
      const g = c.getContext("2d");
      const im = g.getImageData(0, 0, c.width, c.height);
      const d = im.data;
      const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gg = d[i + 1], b = d[i + 2];
        if (name.startsWith("grayscale")) { const y = 0.2126 * r + 0.7152 * gg + 0.0722 * b; d[i] = d[i + 1] = d[i + 2] = y; }
        else if (name.startsWith("sepia")) {
          const k = 0.9;
          d[i] = clamp(r * (1 - 0.607 * k) + gg * 0.769 * k + b * 0.189 * k);
          d[i + 1] = clamp(r * 0.349 * k + gg * (1 - 0.314 * k) + b * 0.168 * k);
          d[i + 2] = clamp(r * 0.272 * k + gg * 0.534 * k + b * (1 - 0.869 * k));
        } else if (name.startsWith("invert")) { d[i] = 255 - r; d[i + 1] = 255 - gg; d[i + 2] = 255 - b; }
        else if (name === "duotone") {
          const t = (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255;
          d[i] = 27 + (242 - 27) * t; d[i + 1] = 31 + (120 - 31) * t; d[i + 2] = 61 + (66 - 61) * t;
        } else if (name.startsWith("contrast")) {
          const ct = (v) => clamp((v - 128) * 1.35 + 128);
          let nr = ct(r), ng = ct(gg), nb = ct(b);
          const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
          nr = clamp(y + (nr - y) * 1.25); ng = clamp(y + (ng - y) * 1.25); nb = clamp(y + (nb - y) * 1.25);
          d[i] = nr; d[i + 1] = ng; d[i + 2] = nb;
        } else if (name.startsWith("brightness")) {
          const f = (v) => clamp((v * 1.15 - 128) * 0.92 + 128);
          d[i] = f(r); d[i + 1] = f(gg); d[i + 2] = f(b);
        }
      }
      g.putImageData(im, 0, 0);
    }
    const ctxFilterWorks = (() => { try { const g = document.createElement("canvas").getContext("2d"); g.filter = "blur(1px)"; return g.filter === "blur(1px)"; } catch { return false; } })();

    async function render() {
      if (!srcImg || !srcFile) return;
      const my = ++renderGen;
      extraBox.textContent = "";
      const stem = srcFile.name.replace(/\.[^.]+$/, "") || "image";
      try {
        showErr("");
        let tw = srcImg.naturalWidth || 0;
        let th = srcImg.naturalHeight || 0;
        if (!tw || !th) {
          if (mode !== "svgpng") throw new Error("This image has no size the browser can read.");
          tw = 300; th = 150;
        }
        if (mode === "base64") {
          // Encode the original bytes untouched (no re-encoding, so nothing is lost).
          const uri = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(new Error("Could not read the file")); fr.readAsDataURL(srcFile); });
          if (my !== renderGen || disposed) return;
          const fixed = uri.replace(/^data:(?:application\/octet-stream)?;/, `data:${srcFile.type || "application/octet-stream"};`);
          outBlob = srcFile; outName = srcFile.name;
          afterImg.src = srcUrl;
          afterCap.textContent = `${tw} × ${th} · data URI ${ctx.fmtBytes(fixed.length)}`;
          saveBadge.hidden = false; saveBadge.className = "sx-save sx-save--up";
          saveBadge.textContent = `${ctx.fmtBytes(srcFile.size)} → ${ctx.fmtBytes(fixed.length)} as text (+${srcFile.size ? Math.round(((fixed.length - srcFile.size) / srcFile.size) * 100) : 0}%)`;
          dlBtn.disabled = true;
          extraBox.append(ctx.panel("Base64 Data URI",
            el("textarea", { readonly: true, value: fixed }),
            el("div", { class: "sx-btns", style: { marginTop: "8px" } },
              el("button", { type: "button", class: "btn btn--primary", text: "Copy Data URI", onClick: () => ctx.copy(fixed) }),
              el("button", { type: "button", class: "btn btn--ghost", text: "Copy as CSS", onClick: () => ctx.copy(`background-image: url("${fixed}");`) }),
              el("button", { type: "button", class: "btn btn--ghost", text: "Copy <img> tag", onClick: () => ctx.copy(`<img src="${fixed}" alt="" width="${tw}" height="${th}">`) }),
            ),
          ));
          return;
        }
        if (mode === "ico" || fmtSel.value === "image/x-icon") {
          const maxSide = Math.max(tw, th);
          const sizes = mode === "ico" ? [16, 32, 48, 64, 128, 256].filter((s) => s <= Math.max(48, maxSide)) : [Math.min(256, maxSide)];
          outBlob = await buildIcoBlob(srcImg, sizes);
          if (my !== renderGen || disposed) return;
          outName = `${stem}.ico`;
          afterImg.src = srcUrl;
          afterCap.textContent = `ICO (${sizes.join(", ")} px) · ${ctx.fmtBytes(outBlob.size)}`;
          dlBtn.disabled = false;
          return;
        }

        let c;
        let g;
        if (mode === "resize") {
          const rw = Math.round(Number(wIn.value)), rh = Math.round(Number(hIn.value));
          if (!(rw >= 1) || !(rh >= 1)) throw new Error("Width and height must be at least 1 px.");
          c = makeCanvas(rw, rh); g = c.getContext("2d");
          g.imageSmoothingQuality = "high";
          g.drawImage(srcImg, 0, 0, c.width, c.height);
        } else if (mode === "crop") {
          const target = Number(ratioSel.value) || 1;
          const zoom = Math.max(1, Number(zoomIn.value) / 100 || 1);
          let sw = tw, sh = th;
          if (tw / th > target) sw = th * target;
          else sh = tw / target;
          sw /= zoom; sh /= zoom;
          const sx = (tw - sw) * (Number(posXIn.value) / 100), sy = (th - sh) * (Number(posYIn.value) / 100);
          c = makeCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh))); g = c.getContext("2d");
          g.imageSmoothingQuality = "high";
          g.drawImage(srcImg, sx, sy, sw, sh, 0, 0, c.width, c.height);
        } else if (mode === "circle") {
          const s = Math.min(tw, th);
          c = makeCanvas(s, s); g = c.getContext("2d");
          g.beginPath(); g.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2); g.clip();
          g.drawImage(srcImg, (tw - s) / 2, (th - s) / 2, s, s, 0, 0, s, s);
        } else if (mode === "rounded") {
          const r = Math.min(Number(radIn.value) || 0, tw / 2, th / 2);
          c = makeCanvas(tw, th); g = c.getContext("2d");
          g.beginPath(); g.roundRect(0, 0, tw, th, r); g.clip();
          g.drawImage(srcImg, 0, 0);
        } else if (mode === "rotate") {
          const swap = rotDeg === 90 || rotDeg === 270;
          c = makeCanvas(swap ? th : tw, swap ? tw : th); g = c.getContext("2d");
          g.translate(c.width / 2, c.height / 2);
          g.scale(flipH ? -1 : 1, flipV ? -1 : 1); // flips act on the output, after rotating
          g.rotate((rotDeg * Math.PI) / 180);
          g.drawImage(srcImg, -tw / 2, -th / 2);
        } else if (mode === "filters") {
          c = makeCanvas(tw, th); g = c.getContext("2d");
          const f = filterSel.value;
          const pixel = /^(grayscale|sepia|invert|duotone|contrast|brightness)/.test(f);
          if (!pixel && !ctxFilterWorks) throw new Error("This browser cannot blur or hue-shift on a canvas; try Chrome, Edge or Firefox.");
          if (!pixel) g.filter = f;
          g.drawImage(srcImg, 0, 0);
          g.filter = "none";
          if (pixel) applyPixelFilter(c, f);
        } else if (mode === "bgremove") {
          c = makeCanvas(tw, th); g = c.getContext("2d", { willReadFrequently: true });
          g.drawImage(srcImg, 0, 0);
          const im = g.getImageData(0, 0, tw, th);
          const d = im.data;
          const tr = bgTargetSel.value === "white" ? 255 : d[0];
          const tg = bgTargetSel.value === "white" ? 255 : d[1];
          const tb = bgTargetSel.value === "white" ? 255 : d[2];
          const tol = Number(tolIn.value) || 40;
          for (let i = 0; i < d.length; i += 4) {
            const dist = Math.hypot(d[i] - tr, d[i + 1] - tg, d[i + 2] - tb);
            if (dist < tol) d[i + 3] = 0;
            else if (dist < tol + 18) d[i + 3] = Math.round(((dist - tol) / 18) * d[i + 3]);
          }
          g.putImageData(im, 0, 0);
        } else if (mode === "screenshot") {
          const pad = Number(padIn.value) || 56;
          const barH = 34;
          c = makeCanvas(tw + pad * 2, th + barH + pad * 2); g = c.getContext("2d");
          const [c1, c2] = gradSel.value.split(",");
          const bg = g.createLinearGradient(0, 0, c.width, c.height);
          bg.addColorStop(0, c1); bg.addColorStop(1, c2);
          g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
          g.save();
          g.shadowColor = "rgba(0,0,0,0.42)"; g.shadowBlur = 34; g.shadowOffsetY = 16;
          g.fillStyle = "#16181d";
          g.beginPath(); g.roundRect(pad, pad, tw, th + barH, 14); g.fill();
          g.restore();
          g.save();
          g.beginPath(); g.roundRect(pad, pad, tw, th + barH, 14); g.clip();
          g.fillStyle = "#1f232b"; g.fillRect(pad, pad, tw, barH);
          ["#ff5f57", "#febc2e", "#28c840"].forEach((col, i) => {
            g.fillStyle = col; g.beginPath(); g.arc(pad + 18 + i * 18, pad + barH / 2, 5.5, 0, Math.PI * 2); g.fill();
          });
          g.drawImage(srcImg, pad, pad + barH);
          g.restore();
        } else if (mode === "watermark") {
          c = makeCanvas(tw, th); g = c.getContext("2d");
          g.drawImage(srcImg, 0, 0);
          const text = wmIn.value || "© Oxibench";
          const size = Math.max(12, Math.round(Math.min(tw, th * 1.6) / (tileCb.checked ? 14 : 9)));
          g.font = `600 ${size}px -apple-system, "Segoe UI", Roboto, sans-serif`;
          g.fillStyle = "rgba(255,255,255,0.42)";
          g.strokeStyle = "rgba(0,0,0,0.35)";
          g.lineWidth = Math.max(1, size / 22);
          g.textAlign = "center"; g.textBaseline = "middle";
          const stamp = (x, y) => { g.save(); g.translate(x, y); g.rotate(-0.35); g.strokeText(text, 0, 0); g.fillText(text, 0, 0); g.restore(); };
          if (tileCb.checked) {
            const stepX = Math.max(g.measureText(text).width * 1.6, size * 4), stepY = size * 4;
            let row = 0;
            for (let y = stepY / 2; y < th + stepY; y += stepY, row++) for (let x = (row % 2) * stepX / 2; x < tw + stepX; x += stepX) stamp(x, y);
          } else {
            const fit = Math.min(1, (tw * 0.85) / Math.max(1, g.measureText(text).width));
            if (fit < 1) g.font = `600 ${Math.max(10, Math.floor(size * fit))}px -apple-system, "Segoe UI", Roboto, sans-serif`;
            stamp(tw / 2, th / 2);
          }
        } else if (mode === "pixelate") {
          const blk = Math.max(4, Number(pixIn.value) || 12);
          const sw = Math.max(1, Math.round(tw / blk));
          const sh = Math.max(1, Math.round(th / blk));
          const small = makeCanvas(sw, sh);
          small.getContext("2d").drawImage(srcImg, 0, 0, sw, sh);
          c = makeCanvas(tw, th); g = c.getContext("2d");
          g.imageSmoothingEnabled = false;
          g.drawImage(small, 0, 0, sw, sh, 0, 0, tw, th);
        } else if (mode === "svgpng") {
          const sc = Number(scaleSel.value) || 2;
          c = makeCanvas(tw * sc, th * sc); g = c.getContext("2d");
          g.drawImage(srcImg, 0, 0, c.width, c.height);
        } else {
          c = makeCanvas(tw, th); g = c.getContext("2d");
          g.drawImage(srcImg, 0, 0);
        }

        if (mode === "palette") {
          const p = document.createElement("canvas");
          p.width = 64; p.height = 64;
          const pg = p.getContext("2d", { willReadFrequently: true });
          pg.drawImage(srcImg, 0, 0, 64, 64);
          const px = pg.getImageData(0, 0, 64, 64).data;
          const buckets = new Map();
          for (let i = 0; i < px.length; i += 4) {
            if (px[i + 3] < 128) continue;
            const key = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
            const b = buckets.get(key) || [0, 0, 0, 0];
            b[0] += px[i]; b[1] += px[i + 1]; b[2] += px[i + 2]; b[3]++;
            buckets.set(key, b);
          }
          const toHex = (b) => `#${[b[0], b[1], b[2]].map((v) => Math.round(v / b[3]).toString(16).padStart(2, "0")).join("")}`;
          const picked = [];
          for (const b of [...buckets.values()].sort((x, y) => y[3] - x[3])) {
            const rgb = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
            if (picked.some((q) => Math.hypot(q.rgb[0] - rgb[0], q.rgb[1] - rgb[1], q.rgb[2] - rgb[2]) < 28)) continue;
            picked.push({ rgb, hex: toHex(b), share: b[3] });
            if (picked.length === 8) break;
          }
          const total = [...buckets.values()].reduce((a, b) => a + b[3], 0) || 1;
          const sw = el("div", { class: "sx-swatches" }, ...picked.map(({ hex, share }) =>
            el("button", { type: "button", class: "sx-swatch", onClick: () => ctx.copy(hex) },
              el("i", { style: { background: hex } }),
              el("span", { text: `${hex.toUpperCase()} · ${Math.round((share / total) * 100)}%` }),
            ),
          ));
          extraBox.append(ctx.panel("Dominant colors (click to copy)", picked.length ? sw : el("p", { class: "muted", text: "The image is fully transparent." })));
        }

        const mime = fmtSel.value;
        // JPEG and BMP have no alpha channel: flatten onto white instead of black.
        if (mime === "image/jpeg" || mime === "image/bmp") {
          const flat = makeCanvas(c.width, c.height);
          const fg = flat.getContext("2d");
          fg.fillStyle = "#ffffff"; fg.fillRect(0, 0, flat.width, flat.height);
          fg.drawImage(c, 0, 0);
          c = flat;
        }
        const q = Number(qIn.value) / 100;
        const extMap = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/bmp": "bmp" };
        const blob = mime === "image/bmp" ? canvasToBmpBlob(c) : await new Promise((res) => c.toBlob(res, mime, q));
        if (disposed || my !== renderGen) return;
        if (!blob) throw new Error("The browser could not encode this image (it may be too large).");
        if (mime === "image/webp" && blob.type !== "image/webp") throw new Error("This browser cannot write WebP; pick PNG or JPEG.");
        outBlob = blob;
        outName = `${stem}-${mode}.${extMap[mime] || "png"}`;

        deferRevoke(outUrl);
        outUrl = URL.createObjectURL(outBlob);
        afterImg.src = outUrl;
        afterCap.textContent = `${c.width} × ${c.height} · ${ctx.fmtBytes(outBlob.size)}`;

        const diffPct = srcFile.size ? Math.round(((outBlob.size - srcFile.size) / srcFile.size) * 100) : 0;
        saveBadge.hidden = false;
        saveBadge.className = `sx-save${diffPct > 0 ? " sx-save--up" : ""}`;
        saveBadge.textContent = `${ctx.fmtBytes(srcFile.size)} → ${ctx.fmtBytes(outBlob.size)} (${diffPct > 0 ? "+" : ""}${diffPct}%)`;
        dlBtn.disabled = false;
      } catch (err) {
        if (my === renderGen && !disposed) showErr(err && err.message ? err.message : String(err));
      }
    }

    function loadFile(file) {
      if (disposed || !file) return;
      srcFile = file;
      srcImg = null;
      renderGen++;
      outBlob = null;
      dlBtn.disabled = true;
      deferRevoke(srcUrl);
      if (!file.size) { showErr(`${file.name || "This file"} is empty (0 bytes).`); return; }
      const url = URL.createObjectURL(file);
      srcUrl = url;
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        if (disposed || srcUrl !== url) return;
        const w = img.naturalWidth, h = img.naturalHeight;
        if (w * h > MAX_PIXELS) { showErr(`This image is ${w} × ${h} px (${Math.round((w * h) / 1e6)} MP), too large to edit in the browser. Use the oxi CLI.`); return; }
        srcImg = img;
        beforeImg.src = url;
        beforeCap.textContent = `${w || "?"} × ${h || "?"} · ${ctx.fmtBytes(file.size)}`;
        wIn.value = String(w || 300);
        hIn.value = String(h || 150);
        if (!["compress", "convert", "circle", "rounded", "bgremove", "screenshot", "svgpng"].includes(mode)) {
          const t = (file.type || "").toLowerCase();
          fmtSel.value = t === "image/jpeg" || t === "image/webp" || t === "image/bmp" ? t : "image/png";
        }
        render();
      };
      img.onerror = () => {
        if (disposed || srcUrl !== url) return;
        beforeImg.removeAttribute("src");
        beforeCap.textContent = "";
        showErr(`${file.name || "This file"} could not be decoded as an image. It may be damaged, too large, or in a format this browser cannot read (try the oxi CLI).`);
      };
      img.src = url;
    }

    wIn.addEventListener("input", () => {
      if (lockCb.checked && srcImg && Number(wIn.value) > 0) {
        hIn.value = String(Math.max(1, Math.round((Number(wIn.value) * srcImg.naturalHeight) / srcImg.naturalWidth)));
      }
      render();
    });
    hIn.addEventListener("input", () => {
      if (lockCb.checked && srcImg && Number(hIn.value) > 0) {
        wIn.value = String(Math.max(1, Math.round((Number(hIn.value) * srcImg.naturalWidth) / srcImg.naturalHeight)));
      }
      render();
    });
    qIn.addEventListener("input", () => { qOut.textContent = `${qIn.value}%`; render(); });
    radIn.addEventListener("input", () => { radOut.textContent = `${radIn.value}px`; render(); });
    tolIn.addEventListener("input", () => { tolOut.textContent = tolIn.value; render(); });
    [fmtSel, ratioSel, filterSel, bgTargetSel, gradSel, padIn, wmIn, pixIn, scaleSel, zoomIn, posXIn, posYIn, tileCb].forEach((n) => n.addEventListener("input", render));

    mount.append(
      ctx.panel("1. Choose an image",
        ctx.fileDrop({ accept: mode === "svgpng" ? ".svg,image/svg+xml" : "image/*", label: "Drop an image here or click to pick", hint: "PNG, JPEG, WebP, GIF, BMP or SVG — stays in your browser", onFiles: (fs) => loadFile(fs[0]) }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Load sample photo", onClick: async () => loadFile(await makeSampleImageFile()) }),
        ),
      ),
      controls.childNodes.length ? ctx.panel("2. Settings", controls) : null,
      ctx.panel("Result",
        el("div", { class: "sx-btns", style: { marginBottom: "10px" } }, dlBtn, saveBadge),
        errBox,
        el("div", { class: "sx-previews" },
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, beforeImg), beforeCap),
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, afterImg), afterCap),
        ),
      ),
      extraBox,
    );

    if (ctx.file) loadFile(ctx.file);
    else makeSampleImageFile().then((f) => { if (!srcFile) loadFile(f); });
  };

  /* ------------------------------------------------ PURE-JS RASTER → SVG VECTORIZER
   * Boundary-contour tracing on a downscaled grid (never one rect per pixel):
   *   mask → directed pixel-edge loops → Ramer–Douglas–Peucker → optional quadratic Bézier corners.
   * Colour mode = median-cut + k-means palette, then one stacked, traced layer per colour.
   * Pure functions only (no DOM) so it can be unit-tested in Node. Only validated numbers and
   * #rrggbb colours are ever interpolated into the SVG text.
   */
  const VEC = (() => {
    const DX = [1, 0, -1, 0];
    const DY = [0, 1, 0, -1];
    const HEX = /^#[0-9a-fA-F]{6}$/;
    const safeHex = (v, fb) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : fb);
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const num = (v) => { const r = Math.round(v * 10) / 10; return Object.is(r, -0) ? "0" : String(r); };
    const toHex = (r, g, b) => `#${[r, g, b].map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0")).join("")}`;

    /** Flip 4-connected runs of `val` smaller than minArea to the opposite value. */
    function despeckle(mask, w, h, minArea, val, skipBorder) {
      if (minArea <= 1) return;
      const seen = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      for (let s = 0; s < mask.length; s++) {
        if (seen[s] || mask[s] !== val) continue;
        let head = 0, tail = 0, touches = false;
        queue[tail++] = s; seen[s] = 1;
        while (head < tail) {
          const p = queue[head++];
          const x = p % w, y = (p - x) / w;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
          if (x > 0 && !seen[p - 1] && mask[p - 1] === val) { seen[p - 1] = 1; queue[tail++] = p - 1; }
          if (x < w - 1 && !seen[p + 1] && mask[p + 1] === val) { seen[p + 1] = 1; queue[tail++] = p + 1; }
          if (y > 0 && !seen[p - w] && mask[p - w] === val) { seen[p - w] = 1; queue[tail++] = p - w; }
          if (y < h - 1 && !seen[p + w] && mask[p + w] === val) { seen[p + w] = 1; queue[tail++] = p + w; }
        }
        if (tail < minArea && !(skipBorder && touches)) {
          const flip = val ? 0 : 1;
          for (let i = 0; i < tail; i++) mask[queue[i]] = flip;
        }
      }
    }

    /** Boundary loops of a binary mask. Fill stays on the right of every directed edge. */
    function traceMask(mask, w, h) {
      const W1 = w + 1;
      const out = new Uint8Array(W1 * (h + 1)); // bit d = an edge leaves this vertex heading DX/DY[d]
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          if (!mask[row + x]) continue;
          if (y === 0 || !mask[row - w + x]) out[y * W1 + x] |= 1;
          if (x === w - 1 || !mask[row + x + 1]) out[y * W1 + x + 1] |= 2;
          if (y === h - 1 || !mask[row + w + x]) out[(y + 1) * W1 + x + 1] |= 4;
          if (x === 0 || !mask[row + x - 1]) out[(y + 1) * W1 + x] |= 8;
        }
      }
      const loops = [];
      for (let sv = 0; sv < out.length; sv++) {
        while (out[sv] !== 0) {
          const m = out[sv];
          const d0 = (m & 1) ? 0 : (m & 2) ? 1 : (m & 4) ? 2 : 3;
          const pts = [];
          let v = sv, dir = d0, prev = -1, ok = true;
          for (;;) {
            out[v] &= ~(1 << dir);
            const x = v % W1;
            const y = (v - x) / W1;
            if (dir !== prev) pts.push(x, y); // keep corners only
            prev = dir;
            v = (y + DY[dir]) * W1 + x + DX[dir];
            if (v === sv) break;
            const o = out[v];
            const r = (dir + 1) & 3, l = (dir + 3) & 3;
            let nd = -1;
            if (o & (1 << r)) nd = r; // prefer the right turn: diagonal pixels stay separate
            else if (o & (1 << dir)) nd = dir;
            else if (o & (1 << l)) nd = l;
            if (nd < 0) { ok = false; break; }
            dir = nd;
          }
          if (ok) {
            if (prev === d0 && pts.length >= 2) pts.splice(0, 2); // start vertex was collinear
            if (pts.length >= 6) loops.push(pts);
          }
        }
      }
      return loops;
    }

    /** Ramer–Douglas–Peucker on a closed loop (iterative, no recursion limit). */
    function simplifyLoop(p, eps) {
      const n = p.length >> 1;
      if (n <= 4 || eps <= 0) return p;
      let far = 0, best = -1;
      for (let i = 1; i < n; i++) {
        const dx = p[2 * i] - p[0], dy = p[2 * i + 1] - p[1];
        const d = dx * dx + dy * dy;
        if (d > best) { best = d; far = i; }
      }
      const keep = new Uint8Array(n);
      keep[0] = 1; keep[far] = 1;
      const stack = [0, far, far, n];
      const e2 = eps * eps;
      while (stack.length) {
        const b = stack.pop(), a = stack.pop();
        if (b - a < 2) continue;
        const ax = p[2 * a], ay = p[2 * a + 1];
        const bi = b % n;
        const vx = p[2 * bi] - ax, vy = p[2 * bi + 1] - ay;
        const len2 = vx * vx + vy * vy;
        let maxD = -1, maxK = -1;
        for (let k = a + 1; k < b; k++) {
          const px = p[2 * k], py = p[2 * k + 1];
          let t = len2 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = px - (ax + t * vx), dy = py - (ay + t * vy);
          const d = dx * dx + dy * dy;
          if (d > maxD) { maxD = d; maxK = k; }
        }
        if (maxD > e2) { keep[maxK] = 1; stack.push(a, maxK, maxK, b); }
      }
      const res = [];
      for (let i = 0; i < n; i++) if (keep[i]) res.push(p[2 * i], p[2 * i + 1]);
      return res;
    }

    /** SVG sub-path for one loop. Gentle corners become quadratic Béziers, sharp corners stay sharp. */
    function loopToPath(p, sx, sy, curves, cap) {
      const n = p.length >> 1;
      if (n < 3) return "";
      const q = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) { q[2 * i] = p[2 * i] * sx; q[2 * i + 1] = p[2 * i + 1] * sy; }
      const s = [];
      let cx = 0, cy = 0;
      const moveTo = (x, y) => { s.push(`M${num(x)} ${num(y)}`); cx = x; cy = y; };
      const lineTo = (x, y) => {
        const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
        if (dx < 0.05 && dy < 0.05) return;
        if (dy < 0.05) s.push(`H${num(x)}`);
        else if (dx < 0.05) s.push(`V${num(y)}`);
        else s.push(`L${num(x)} ${num(y)}`);
        cx = x; cy = y;
      };
      for (let i = 0; i < n; i++) {
        const bx = q[2 * i], by = q[2 * i + 1];
        let smooth = false, ex = bx, ey = by, nx = bx, ny = by;
        if (curves) {
          const a = (i + n - 1) % n, c = (i + 1) % n;
          const ax = q[2 * a] - bx, ay = q[2 * a + 1] - by;
          const cxv = q[2 * c] - bx, cyv = q[2 * c + 1] - by;
          const la = Math.hypot(ax, ay), lc = Math.hypot(cxv, cyv);
          if (la > 0 && lc > 0 && (-ax * cxv - ay * cyv) / (la * lc) > 0.35) { // turn < ~70°
            smooth = true;
            const ta = Math.min(0.5, cap / la), tc = Math.min(0.5, cap / lc);
            ex = bx + ax * ta; ey = by + ay * ta;
            nx = bx + cxv * tc; ny = by + cyv * tc;
          }
        }
        if (i === 0) moveTo(smooth ? ex : bx, smooth ? ey : by);
        else lineTo(smooth ? ex : bx, smooth ? ey : by);
        if (smooth) { s.push(`Q${num(bx)} ${num(by)} ${num(nx)} ${num(ny)}`); cx = nx; cy = ny; }
      }
      s.push("Z");
      return s.join("");
    }

    function layerPath(mask, w, h, sx, sy, eps, curves, cap) {
      const loops = traceMask(mask, w, h);
      const parts = [];
      let contours = 0;
      for (const loop of loops) {
        const d = loopToPath(simplifyLoop(loop, eps), sx, sy, curves, cap);
        if (d) { parts.push(d); contours++; }
      }
      return { d: parts.join(""), contours };
    }

    /** Median-cut seeded k-means palette from opaque pixels. Returns [[r,g,b], …]. */
    function buildPalette(rgba, npx, k) {
      const stride = Math.max(1, Math.floor(npx / 20000));
      const buf = new Uint8Array(Math.ceil(npx / stride) * 3);
      let n = 0;
      for (let i = 0; i < npx; i += stride) {
        const o = i * 4;
        if (rgba[o + 3] >= 128) { buf[n * 3] = rgba[o]; buf[n * 3 + 1] = rgba[o + 1]; buf[n * 3 + 2] = rgba[o + 2]; n++; }
      }
      if (!n) return [];
      const perm = new Int32Array(n);
      for (let i = 0; i < n; i++) perm[i] = i;
      const info = (lo, hi) => {
        const mn = [255, 255, 255], mx = [0, 0, 0];
        for (let i = lo; i < hi; i++) {
          const o = perm[i] * 3;
          for (let c = 0; c < 3; c++) { const v = buf[o + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
        }
        let ch = 0, range = 0;
        for (let c = 0; c < 3; c++) if (mx[c] - mn[c] > range) { range = mx[c] - mn[c]; ch = c; }
        return { lo, hi, ch, score: range * Math.sqrt(hi - lo) };
      };
      const boxes = [info(0, n)];
      while (boxes.length < k) {
        let bi = -1, bs = 0;
        boxes.forEach((b, i) => { if (b.hi - b.lo > 1 && b.score > bs) { bs = b.score; bi = i; } });
        if (bi < 0) break;
        const b = boxes[bi];
        const ch = b.ch;
        perm.subarray(b.lo, b.hi).sort((x, y) => buf[x * 3 + ch] - buf[y * 3 + ch]);
        const mid = b.lo + ((b.hi - b.lo) >> 1);
        boxes.splice(bi, 1, info(b.lo, mid), info(mid, b.hi));
      }
      let pal = boxes.map((b) => {
        let r = 0, g = 0, bl = 0;
        for (let i = b.lo; i < b.hi; i++) { const o = perm[i] * 3; r += buf[o]; g += buf[o + 1]; bl += buf[o + 2]; }
        const c = b.hi - b.lo;
        return [r / c, g / c, bl / c];
      });
      for (let iter = 0; iter < 4; iter++) {
        const sum = pal.map(() => [0, 0, 0, 0]);
        for (let i = 0; i < n; i++) {
          const r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2];
          let bj = 0, bd = Infinity;
          for (let j = 0; j < pal.length; j++) {
            const dr = r - pal[j][0], dg = g - pal[j][1], db = b - pal[j][2];
            const d = dr * dr + dg * dg + db * db;
            if (d < bd) { bd = d; bj = j; }
          }
          const sj = sum[bj]; sj[0] += r; sj[1] += g; sj[2] += b; sj[3]++;
        }
        pal = pal.map((c, j) => (sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]] : c));
      }
      return pal.map((c) => c.map((v) => Math.round(v)));
    }

    /** Nearest-palette label per pixel; 255 = transparent. Cached on a 5-bit RGB grid. */
    function labelPixels(rgba, npx, pal) {
      const labels = new Uint8Array(npx);
      const cache = new Int16Array(32768).fill(-1);
      for (let i = 0; i < npx; i++) {
        const o = i * 4;
        if (rgba[o + 3] < 128) { labels[i] = 255; continue; }
        const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let j = cache[key];
        if (j < 0) {
          let bd = Infinity;
          j = 0;
          for (let t = 0; t < pal.length; t++) {
            const dr = r - pal[t][0], dg = g - pal[t][1], db = b - pal[t][2];
            const d = dr * dr + dg * dg + db * db;
            if (d < bd) { bd = d; j = t; }
          }
          cache[key] = j;
        }
        labels[i] = j;
      }
      return labels;
    }

    /** Re-label tiny same-colour islands with their most common neighbouring colour. */
    function mergeSmallLabels(labels, w, h, minArea) {
      if (minArea <= 1) return;
      const seen = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      const tally = new Int32Array(16);
      for (let s = 0; s < labels.length; s++) {
        if (seen[s] || labels[s] === 255) continue;
        const lab = labels[s];
        let head = 0, tail = 0;
        queue[tail++] = s; seen[s] = 1;
        tally.fill(0);
        while (head < tail) {
          const p = queue[head++];
          const x = p % w, y = (p - x) / w;
          const visit = (np) => {
            const nl = labels[np];
            if (nl === lab) { if (!seen[np]) { seen[np] = 1; queue[tail++] = np; } }
            else if (nl !== 255 && nl < 16) tally[nl]++;
          };
          if (x > 0) visit(p - 1);
          if (x < w - 1) visit(p + 1);
          if (y > 0) visit(p - w);
          if (y < h - 1) visit(p + w);
        }
        if (tail < minArea) {
          let bj = -1, bc = 0;
          for (let j = 0; j < 16; j++) if (tally[j] > bc) { bc = tally[j]; bj = j; }
          if (bj >= 0) for (let i = 0; i < tail; i++) labels[queue[i]] = bj;
        }
      }
    }

    /**
     * rgba: RGBA bytes of the (downscaled) trace grid, tw × th.
     * o: { width, height (viewBox), mode:"bw"|"color", threshold, invert, speckle, smooth(0-10), curves,
     *      fg, bg, transparent, colors }
     */
    function vectorize(rgba, tw, th, o) {
      const W = Math.max(1, Math.round(Number(o.width) || tw));
      const H = Math.max(1, Math.round(Number(o.height) || th));
      const sx = W / tw, sy = H / th;
      const smooth = clamp(Number(o.smooth) || 0, 0, 10);
      const eps = 0.35 + 0.12 * smooth;
      const curves = o.curves !== false;
      const cap = (1.5 + smooth * 0.5) * Math.min(sx, sy);
      const speckle = clamp(Math.round(Number(o.speckle) || 0), 0, 400);
      const npx = tw * th;
      const layers = [];
      let contours = 0;
      const bw = o.mode !== "color";

      if (bw) {
        const thr = clamp(Number(o.threshold) || 128, 0, 255);
        const mask = new Uint8Array(npx);
        for (let i = 0; i < npx; i++) {
          const k = i * 4, a = rgba[k + 3];
          const lum = (0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2]) * a / 255 + 255 - a;
          mask[i] = o.invert ? (a >= 128 && lum >= thr ? 1 : 0) : (lum < thr ? 1 : 0);
        }
        despeckle(mask, tw, th, speckle, 1, false); // drop stray dots
        despeckle(mask, tw, th, speckle, 0, true); // fill tiny pinholes (not open background)
        const lp = layerPath(mask, tw, th, sx, sy, eps, curves, cap);
        if (lp.d) { layers.push({ fill: safeHex(o.fg, "#000000"), d: lp.d }); contours += lp.contours; }
      } else {
        const k = clamp(Math.round(Number(o.colors) || 6), 2, 12);
        const pal = buildPalette(rgba, npx, k);
        if (pal.length) {
          const labels = labelPixels(rgba, npx, pal);
          mergeSmallLabels(labels, tw, th, speckle);
          const counts = new Array(pal.length).fill(0);
          for (let i = 0; i < npx; i++) if (labels[i] !== 255) counts[labels[i]]++;
          const order = counts.map((c, j) => j).filter((j) => counts[j] > 0).sort((a, b) => counts[b] - counts[a]);
          const rank = new Int16Array(256).fill(-1);
          order.forEach((j, r) => { rank[j] = r; });
          // Stacked layers: layer r covers every colour of rank >= r, so there are no seams between shapes.
          order.forEach((j, r) => {
            const mask = new Uint8Array(npx);
            for (let i = 0; i < npx; i++) { const rk = rank[labels[i]]; mask[i] = rk >= r ? 1 : 0; }
            const lp = layerPath(mask, tw, th, sx, sy, eps, curves, cap);
            if (lp.d) { layers.push({ fill: toHex(pal[j][0], pal[j][1], pal[j][2]), d: lp.d }); contours += lp.contours; }
          });
        }
      }

      const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`];
      if (bw && !o.transparent) parts.push(`<rect width="${W}" height="${H}" fill="${safeHex(o.bg, "#ffffff")}"/>`);
      for (const l of layers) parts.push(`<path fill="${l.fill}" fill-rule="evenodd" d="${l.d}"/>`);
      parts.push("</svg>");
      return { svg: parts.join("\n"), pathCount: layers.length, contours, width: W, height: H };
    }

    return { vectorize, traceMask, simplifyLoop, buildPalette, despeckle };
  })();
  window.OXI_VECTORIZE = VEC;

  function makeLogoSampleFile() {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 400;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 640, 400);
    g.fillStyle = "#1b1f29";
    g.beginPath(); g.roundRect(40, 60, 280, 280, 48); g.fill();
    g.fillStyle = "#e8622b";
    g.beginPath(); g.arc(180, 200, 84, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#ffffff";
    g.beginPath(); g.arc(180, 200, 36, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#1b1f29";
    g.beginPath(); g.moveTo(360, 320); g.lineTo(440, 120); g.lineTo(520, 320); g.closePath(); g.fill();
    g.fillStyle = "#5ad4a5";
    g.beginPath(); g.arc(560, 150, 40, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#1b1f29";
    g.font = "bold 54px -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText("OXI", 380, 370);
    return new Promise((res) => c.toBlob((b) => res(new File([b], "sample-logo.png", { type: "image/png" })), "image/png"));
  }

  function runVectorize(mount, ctx) {
    const { el } = ctx;
    let srcFile = null, srcImg = null, srcUrl = null, outUrl = null;
    let svgText = "";
    let disposed = false;
    let timer = 0;
    let grid = null; // cached trace-grid pixels { key, data, tw, th }

    const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };
    const beforeImg = el("img", { alt: "Original raster preview" });
    const afterImg = el("img", { alt: "Vector SVG preview" });
    const beforeCap = el("div", { class: "sx-preview__cap" });
    const afterCap = el("div", { class: "sx-preview__cap" });
    const statsEl = el("span", { class: "sx-save", hidden: true });

    ctx.onCleanup(() => {
      disposed = true;
      clearTimeout(timer);
      beforeImg.removeAttribute("src");
      afterImg.removeAttribute("src");
      deferRevoke(srcUrl); srcUrl = null;
      deferRevoke(outUrl); outUrl = null;
    });

    const stem = () => ((srcFile && srcFile.name.replace(/\.[^.]+$/, "")) || "image");
    const copyBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Copy SVG", disabled: true, onClick: () => { if (svgText) ctx.copy(svgText); } });
    const dlBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download .svg", disabled: true, onClick: () => { if (svgText) ctx.download(new Blob([svgText], { type: "image/svg+xml" }), `${stem()}.svg`, "image/svg+xml"); } });

    const modeSel = el("select", {},
      el("option", { value: "bw", text: "B&W logo / line art" }),
      el("option", { value: "color", text: "Poster color (2–12 colors)" }),
    );
    const sizeSel = el("select", {},
      el("option", { value: "192", text: "192 px (fastest)" }),
      el("option", { value: "256", text: "256 px" }),
      el("option", { value: "384", text: "384 px (balanced)" }),
      el("option", { value: "512", text: "512 px (finest)" }),
    );
    sizeSel.value = "384";
    const thrIn = el("input", { type: "range", min: "0", max: "255", value: "128" });
    const thrOut = el("output", { text: "128" });
    const invCb = el("input", { type: "checkbox" });
    const specIn = el("input", { type: "range", min: "0", max: "100", value: "6" });
    const specOut = el("output", { text: "6 px" });
    const smoothIn = el("input", { type: "range", min: "0", max: "10", value: "5" });
    const smoothOut = el("output", { text: "5" });
    const curveCb = el("input", { type: "checkbox", checked: true });
    const fgIn = el("input", { type: "color", value: "#0b0c0f" });
    const transCb = el("input", { type: "checkbox", checked: true });
    const bgIn = el("input", { type: "color", value: "#ffffff" });
    const colorsIn = el("input", { type: "range", min: "2", max: "12", value: "6" });
    const colorsOut = el("output", { text: "6" });

    const field = (label, input, out) => el("label", { class: "sx-field" }, el("span", {}, label, out ? [" ", out] : null), input);
    const thrField = field("Threshold (0–255)", thrIn, thrOut);
    const invField = el("label", { class: "sx-check" }, invCb, "Invert");
    const fgField = field("Foreground color", fgIn);
    const transField = el("label", { class: "sx-check" }, transCb, "Transparent background");
    const bgField = field("Background color", bgIn);
    const colorsField = field("Colors", colorsIn, colorsOut);
    const bwOnly = [thrField, invField, fgField, transField];
    const syncVisibility = () => {
      const bw = modeSel.value === "bw";
      bwOnly.forEach((n) => { n.hidden = !bw; });
      bgField.hidden = !bw || transCb.checked;
      colorsField.hidden = bw;
    };

    const controls = el("div", { class: "sx-row" },
      field("Tracing mode", modeSel), thrField, invField, colorsField,
      field("Speckle filter", specIn, specOut), field("Smoothness", smoothIn, smoothOut),
      el("label", { class: "sx-check" }, curveCb, "Smooth curves"),
      fgField, transField, bgField, field("Trace size", sizeSel),
    );

    function prepareGrid() {
      const natW = srcImg.naturalWidth || 512, natH = srcImg.naturalHeight || 512;
      const maxDim = Number(sizeSel.value) || 384;
      const k = Math.min(1, maxDim / Math.max(natW, natH));
      const tw = Math.max(1, Math.round(natW * k)), th = Math.max(1, Math.round(natH * k));
      const key = `${srcUrl}|${tw}x${th}`;
      if (grid && grid.key === key) return grid;
      const c = document.createElement("canvas");
      c.width = tw; c.height = th;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.imageSmoothingQuality = "high";
      g.drawImage(srcImg, 0, 0, tw, th);
      grid = { key, data: g.getImageData(0, 0, tw, th).data, tw, th, natW, natH };
      return grid;
    }

    function render() {
      if (disposed || !srcImg || !srcFile) return;
      const t0 = performance.now();
      let res;
      let gr;
      try {
        gr = prepareGrid();
        res = VEC.vectorize(gr.data, gr.tw, gr.th, {
          width: gr.natW, height: gr.natH, mode: modeSel.value,
          threshold: Number(thrIn.value), invert: invCb.checked, speckle: Number(specIn.value),
          smooth: Number(smoothIn.value), curves: curveCb.checked, fg: fgIn.value, bg: bgIn.value,
          transparent: transCb.checked, colors: Number(colorsIn.value),
        });
      } catch (err) {
        fail(`Could not trace this image: ${err && err.message ? err.message : err}`);
        return;
      }
      svgText = res.svg;
      const blob = new Blob([svgText], { type: "image/svg+xml" });
      deferRevoke(outUrl);
      outUrl = URL.createObjectURL(blob);
      afterImg.src = outUrl;
      const ms = Math.round(performance.now() - t0);
      afterCap.textContent = `viewBox 0 0 ${res.width} ${res.height} · trace grid ${gr.tw} × ${gr.th}`;
      statsEl.hidden = false;
      statsEl.textContent = `${res.pathCount} ${res.pathCount === 1 ? "path" : "paths"} · ${res.contours} contours · ${(blob.size / 1024).toFixed(1)} KB SVG · ${ms} ms`;
      copyBtn.disabled = false;
      dlBtn.disabled = false;
    }

    const schedule = () => { clearTimeout(timer); timer = setTimeout(render, 60); };

    // Clear the previous result so a bad file never leaves a stale SVG to download.
    function fail(msg) {
      svgText = "";
      copyBtn.disabled = true;
      dlBtn.disabled = true;
      afterImg.removeAttribute("src");
      afterCap.textContent = "";
      statsEl.hidden = false;
      statsEl.textContent = msg;
    }
    function loadFile(file) {
      if (disposed || !file) return;
      srcFile = file;
      srcImg = null;
      deferRevoke(srcUrl);
      grid = null;
      if (!file.size) { srcUrl = null; fail(`${file.name || "This file"} is empty (0 bytes).`); return; }
      const url = URL.createObjectURL(file);
      srcUrl = url;
      const img = new Image();
      img.onload = () => {
        if (disposed || srcUrl !== url) return;
        if (img.naturalWidth * img.naturalHeight > 50e6) { fail(`This image is ${img.naturalWidth} × ${img.naturalHeight} px, too large to trace in the browser. Use oxi image trace.`); return; }
        srcImg = img;
        beforeImg.src = url;
        beforeCap.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${ctx.fmtBytes(file.size)}`;
        render();
      };
      img.onerror = () => {
        if (disposed || srcUrl !== url) return;
        beforeImg.removeAttribute("src");
        beforeCap.textContent = "";
        fail(`${file.name || "That file"} could not be decoded as an image.`);
      };
      img.src = url;
    }

    thrIn.addEventListener("input", () => { thrOut.textContent = thrIn.value; schedule(); });
    specIn.addEventListener("input", () => { specOut.textContent = `${specIn.value} px`; schedule(); });
    smoothIn.addEventListener("input", () => { smoothOut.textContent = smoothIn.value; schedule(); });
    colorsIn.addEventListener("input", () => { colorsOut.textContent = colorsIn.value; schedule(); });
    modeSel.addEventListener("input", () => { syncVisibility(); schedule(); });
    transCb.addEventListener("input", () => { syncVisibility(); schedule(); });
    [invCb, curveCb, fgIn, bgIn, sizeSel].forEach((n) => n.addEventListener("input", schedule));
    syncVisibility();

    mount.append(
      ctx.panel("1. Choose an image",
        ctx.fileDrop({ accept: "image/*", label: "Drop a PNG, JPG or logo here, or click to pick", hint: "PNG, JPEG, WebP, GIF, BMP — traced in your browser, zero uploads", onFiles: (fs) => loadFile(fs[0]) }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Load sample logo", onClick: async () => loadFile(await makeLogoSampleFile()) }),
        ),
      ),
      ctx.panel("2. Tracing settings", controls),
      ctx.panel("Result",
        el("div", { class: "sx-btns", style: { marginBottom: "10px" } }, dlBtn, copyBtn, statsEl),
        el("div", { class: "sx-previews" },
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, beforeImg), beforeCap),
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, afterImg), afterCap),
        ),
        el("p", { class: "muted", style: { marginTop: "12px", fontSize: "12.5px", lineHeight: "19px" } },
          "Need gigapixel / full spline VTracer 1.0 tracing on desktop? Run ",
          el("code", { text: "oxi logo.png logo.svg" }), " or ", el("code", { text: "oxi image trace" }), ".",
        ),
      ),
    );

    if (ctx.file) loadFile(ctx.file);
    else makeLogoSampleFile().then((f) => { if (!srcFile) loadFile(f); });
  }

  /* ------------------------------------------------ PURE-JS QR CODE ENCODER (versions 1–40, byte mode)
   * ISO/IEC 18004 model 2. Error-correction level is selectable (L, M, Q, H); the smallest
   * version that fits is chosen and all eight masks are scored with the standard penalty rules. */
  const QR_EC = {
    // [ec codewords per block, number of blocks] for versions 1..40
    L: { ec: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], blocks: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25], bits: 1 },
    M: { ec: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28], blocks: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49], bits: 0 },
    Q: { ec: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], blocks: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68], bits: 3 },
    H: { ec: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], blocks: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81], bits: 2 },
  };
  function qrRawModules(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const na = Math.floor(ver / 7) + 2;
      r -= (25 * na - 10) * na - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }
  const qrDataCodewords = (ver, lvl) => Math.floor(qrRawModules(ver) / 8) - QR_EC[lvl].ec[ver - 1] * QR_EC[lvl].blocks[ver - 1];
  function qrAlign(ver) {
    if (ver === 1) return [];
    const n = Math.floor(ver / 7) + 2;
    const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    const out = [6];
    for (let pos = ver * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos);
    return out;
  }
  /** Largest UTF-8 payload (in bytes) one QR symbol can carry at this level. */
  const qrCapacity = (lvl) => Math.floor((qrDataCodewords(40, lvl) * 8 - 4 - 16) / 8);

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x; GF_LOG[x] = i;
      x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);

  function rsEncode(data, ecCount) {
    let gen = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gfMul(gen[j], GF_EXP[i]);
      }
      gen = next;
    }
    const rem = new Uint8Array(ecCount);
    for (const byte of data) {
      const factor = byte ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecCount - 1] = 0;
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
    return rem;
  }

  function buildQrMatrix(text, lvl = "M") {
    const raw = new TextEncoder().encode(text);
    let ver = 1;
    for (; ver <= 40; ver++) {
      const cap = qrDataCodewords(ver, lvl) * 8;
      if (4 + (ver < 10 ? 8 : 16) + raw.length * 8 <= cap) break;
    }
    if (ver > 40) {
      const e = new Error(`Too long for one QR code: ${raw.length} bytes, but level ${lvl} holds at most ${qrCapacity(lvl)} bytes. Shorten the text or lower the error correction.`);
      e.code = "QR_TOO_LONG";
      throw e;
    }
    const dataLen = qrDataCodewords(ver, lvl);
    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(raw.length, ver < 10 ? 8 : 16);
    for (const b of raw) pushBits(b, 8);
    pushBits(0, Math.min(4, dataLen * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
      data.push(v);
    }
    for (let p = 0; data.length < dataLen; p++) data.push(p & 1 ? 0x11 : 0xec);

    // Split into blocks (short blocks first), add RS codewords, interleave.
    const numBlocks = QR_EC[lvl].blocks[ver - 1], ecLen = QR_EC[lvl].ec[ver - 1];
    const rawCw = Math.floor(qrRawModules(ver) / 8);
    const numShort = numBlocks - (rawCw % numBlocks);
    const shortLen = Math.floor(rawCw / numBlocks);
    const blocks = [];
    for (let b = 0, k = 0; b < numBlocks; b++) {
      const len = shortLen - ecLen + (b < numShort ? 0 : 1);
      const dat = data.slice(k, k + len);
      k += len;
      blocks.push({ dat, ec: rsEncode(dat, ecLen) });
    }
    const codewords = [];
    for (let i = 0; i <= shortLen - ecLen; i++) for (const blk of blocks) if (i < blk.dat.length) codewords.push(blk.dat[i]);
    for (let i = 0; i < ecLen; i++) for (const blk of blocks) codewords.push(blk.ec[i]);

    const N = ver * 4 + 17;
    const mat = Array.from({ length: N }, () => new Int8Array(N));
    const fn = Array.from({ length: N }, () => new Uint8Array(N));
    const setF = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) { mat[r][c] = v ? 1 : 0; fn[r][c] = 1; } };
    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        setF(r0 + r, c0 + c, inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)));
      }
    };
    finder(0, 0); finder(0, N - 7); finder(N - 7, 0);
    for (let i = 0; i < N; i++) { if (!fn[6][i]) setF(6, i, i % 2 === 0); if (!fn[i][6]) setF(i, 6, i % 2 === 0); }
    const al = qrAlign(ver);
    for (const r of al) for (const c of al) {
      if ((r === 6 && c === 6) || (r === 6 && c === N - 7) || (r === N - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setF(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
    // Reserve format areas (written after masking) and the dark module.
    for (let i = 0; i < 9; i++) if (i !== 6) { setF(8, i, 0); setF(i, 8, 0); }
    for (let i = 0; i < 8; i++) { setF(8, N - 1 - i, 0); setF(N - 1 - i, 8, 0); }
    setF(N - 8, 8, 1);
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const vbits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (vbits >>> i) & 1;
        const a = N - 11 + (i % 3), b = Math.floor(i / 3);
        setF(a, b, bit); setF(b, a, bit);
      }
    }

    // Zig-zag data placement.
    let bitIdx = 0;
    const total = codewords.length * 8;
    for (let right = N - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < N; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? N - 1 - vert : vert;
          if (fn[y][x]) continue;
          mat[y][x] = bitIdx < total ? (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
          bitIdx++;
        }
      }
    }

    const maskFns = [
      (y, x) => (x + y) % 2 === 0, (y) => y % 2 === 0, (y, x) => x % 3 === 0, (y, x) => (x + y) % 3 === 0,
      (y, x) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (y, x) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (y, x) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (y, x) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ];
    const applyMask = (m) => { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!fn[y][x] && maskFns[m](y, x)) mat[y][x] ^= 1; };
    const drawFormat = (m) => {
      const dataBits = (QR_EC[lvl].bits << 3) | m;
      let rem = dataBits;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const f = ((dataBits << 10) | rem) ^ 0x5412;
      const b = (i) => (f >>> i) & 1;
      for (let i = 0; i <= 5; i++) mat[i][8] = b(i);
      mat[7][8] = b(6); mat[8][8] = b(7); mat[8][7] = b(8);
      for (let i = 9; i < 15; i++) mat[8][14 - i] = b(i);
      for (let i = 0; i < 8; i++) mat[8][N - 1 - i] = b(i);
      for (let i = 8; i < 15; i++) mat[N - 15 + i][8] = b(i);
      mat[N - 8][8] = 1;
    };
    const penalty = () => {
      let p = 0;
      const runs = (get) => {
        for (let a = 0; a < N; a++) {
          let run = 1;
          for (let b = 1; b <= N; b++) {
            if (b < N && get(a, b) === get(a, b - 1)) run++;
            else { if (run >= 5) p += run - 2; run = 1; }
          }
          for (let b = 0; b + 10 < N + 1; b++) {
            const s = [];
            for (let k = 0; k < 11 && b + k < N; k++) s.push(get(a, b + k));
            if (s.length === 11 && (s.join("") === "10111010000" || s.join("") === "00001011101")) p += 40;
          }
        }
      };
      runs((a, b) => mat[a][b]);
      runs((a, b) => mat[b][a]);
      for (let y = 0; y < N - 1; y++) for (let x = 0; x < N - 1; x++) { const c = mat[y][x]; if (c === mat[y][x + 1] && c === mat[y + 1][x] && c === mat[y + 1][x + 1]) p += 3; }
      let dark = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) dark += mat[y][x];
      p += Math.floor(Math.abs(dark * 20 - N * N * 10) / (N * N)) * 10;
      return p;
    };
    let best = 0, bestP = Infinity;
    for (let m = 0; m < 8; m++) {
      applyMask(m); drawFormat(m);
      const p = penalty();
      if (p < bestP) { bestP = p; best = m; }
      applyMask(m);
    }
    applyMask(best); drawFormat(best);
    const out = mat.map((r) => Array.from(r));
    out.version = ver;
    out.level = lvl;
    return out;
  }

  E.qr = function runQr(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "url";
    const { el } = ctx;
    const fgIn = el("input", { type: "color", value: "#0b0c0f" });
    const bgIn = el("input", { type: "color", value: "#ffffff" });
    const qrBox = el("div", { class: "sx-qr" });
    let curSvg = "";
    let curMat = [];
    const lvlSel = el("select", {},
      el("option", { value: "L", text: "L — 7% (most data)" }),
      el("option", { value: "M", text: "M — 15% (default)" }),
      el("option", { value: "Q", text: "Q — 25%" }),
      el("option", { value: "H", text: "H — 30% (logos, wear)" }),
    );
    lvlSel.value = "M";
    const qrMsg = el("div", { class: "sx-msg sx-msg--ok" });
    const dlBtns = [];
    // WIFI: and vCard fields need their special characters escaped.
    const wifiEsc = (v) => v.replace(/([\\;,:"])/g, "\\$1");
    const vcEsc = (v) => v.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");

    const inputs = el("div", { class: "sx-row" });
    let getPayload;
    if (mode === "wifi") {
      const ssid = el("input", { type: "text", value: "Oxibench-Guest" });
      const pass = el("input", { type: "text", value: "local-only-2026" });
      const sec = el("select", {}, el("option", { value: "WPA", text: "WPA/WPA2/WPA3" }), el("option", { value: "WEP", text: "WEP" }), el("option", { value: "nopass", text: "Open (no password)" }));
      const hidden = el("input", { type: "checkbox" });
      inputs.append(
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Network name (SSID)" }), ssid),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Password" }), pass),
        el("label", { class: "sx-field" }, el("span", { text: "Security" }), sec),
        el("label", { class: "sx-check" }, hidden, "Hidden network"),
      );
      getPayload = () => {
        if (!ssid.value) throw new Error("Enter the network name (SSID).");
        if (sec.value !== "nopass" && !pass.value) throw new Error("Enter the Wi-Fi password, or choose Open.");
        return `WIFI:T:${sec.value};S:${wifiEsc(ssid.value)};${sec.value === "nopass" ? "" : `P:${wifiEsc(pass.value)};`}${hidden.checked ? "H:true;" : ""};`;
      };
    } else if (mode === "vcard") {
      const nm = el("input", { type: "text", value: "Alex Rivera" });
      const ph = el("input", { type: "tel", value: "+1-555-0199" });
      const em = el("input", { type: "email", value: "alex@oxibench.dev" });
      inputs.append(
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Full name" }), nm),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Phone" }), ph),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Email" }), em),
      );
      getPayload = () => {
        const full = nm.value.trim();
        if (!full) throw new Error("Enter a name.");
        const parts = full.split(/\s+/);
        const last = parts.length > 1 ? parts.pop() : "";
        const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:${vcEsc(last)};${vcEsc(parts.join(" "))};;;`, `FN:${vcEsc(full)}`];
        if (ph.value.trim()) lines.push(`TEL;TYPE=CELL:${vcEsc(ph.value.trim())}`);
        if (em.value.trim()) lines.push(`EMAIL:${vcEsc(em.value.trim())}`);
        lines.push("END:VCARD");
        return lines.join("\r\n");
      };
    } else {
      const txt = el("textarea", { rows: "2", value: "https://oxibench.dev" });
      inputs.append(el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "URL or any text" }), txt));
      getPayload = () => { if (!txt.value) throw new Error("Type a URL or some text."); return txt.value; };
    }

    function render() {
      let payload;
      try {
        payload = getPayload();
        curMat = buildQrMatrix(payload, lvlSel.value);
      } catch (err) {
        curMat = [];
        curSvg = "";
        qrBox.textContent = "";
        qrMsg.className = "sx-msg sx-msg--err";
        qrMsg.textContent = err.message;
        dlBtns.forEach((b) => { b.disabled = true; });
        return;
      }
      dlBtns.forEach((b) => { b.disabled = false; });
      qrMsg.className = "sx-msg sx-msg--ok";
      qrMsg.textContent = `Version ${curMat.version} (${curMat.length} × ${curMat.length} modules), level ${curMat.level}, ${new TextEncoder().encode(payload).length} bytes`;
      const N = curMat.length;
      const qz = 4;
      const dim = N + qz * 2;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("xmlns", SVG_NS);
      svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
      svg.setAttribute("width", "280");
      svg.setAttribute("height", "280");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", `QR code for ${payload.slice(0, 40)}`);
      const bg = document.createElementNS(SVG_NS, "rect");
      bg.setAttribute("width", String(dim)); bg.setAttribute("height", String(dim)); bg.setAttribute("fill", bgIn.value);
      svg.appendChild(bg);
      // One path for all dark modules (row runs), so large codes stay small and fast.
      let d = "";
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (curMat[r][c] !== 1) continue;
          let e = c;
          while (e + 1 < N && curMat[r][e + 1] === 1) e++;
          d += `M${c + qz} ${r + qz}h${e - c + 1}v1h-${e - c + 1}z`;
          c = e;
        }
      }
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", fgIn.value);
      path.setAttribute("shape-rendering", "crispEdges");
      svg.appendChild(path);
      qrBox.textContent = "";
      qrBox.appendChild(svg);
      curSvg = new XMLSerializer().serializeToString(svg);
    }

    dlBtns.push(
      el("button", { type: "button", class: "btn btn--primary", text: "Download SVG", onClick: () => { if (curSvg) ctx.download(curSvg, `oxibench-qr-${mode}.svg`, "image/svg+xml"); } }),
      el("button", { type: "button", class: "btn btn--ghost", text: "Download PNG", onClick: () => downloadPng() }),
      el("button", { type: "button", class: "btn btn--ghost", text: "Copy SVG", onClick: () => { if (curSvg) ctx.copy(curSvg); } }),
    );
    function downloadPng() {
      if (!curMat.length) return;
      const N = curMat.length, qz = 4, scale = Math.max(4, Math.min(12, Math.floor(1200 / (N + 8)))), dim = (N + qz * 2) * scale;
      const c = document.createElement("canvas");
      c.width = dim; c.height = dim;
      const g = c.getContext("2d");
      g.fillStyle = bgIn.value; g.fillRect(0, 0, dim, dim);
      g.fillStyle = fgIn.value;
      for (let r = 0; r < N; r++) for (let col = 0; col < N; col++) {
        if (curMat[r][col] === 1) g.fillRect((col + qz) * scale, (r + qz) * scale, scale, scale);
      }
      c.toBlob((b) => ctx.download(b, `oxibench-qr-${mode}.png`, "image/png"), "image/png");
    }

    inputs.addEventListener("input", render);
    inputs.addEventListener("change", render);
    fgIn.addEventListener("input", render);
    bgIn.addEventListener("input", render);
    lvlSel.addEventListener("input", render);

    mount.append(
      ctx.panel("Content & colors",
        inputs,
        el("div", { class: "sx-row", style: { marginTop: "10px" } },
          el("label", { class: "sx-field" }, el("span", { text: "Foreground" }), fgIn),
          el("label", { class: "sx-field" }, el("span", { text: "Background" }), bgIn),
          el("label", { class: "sx-field" }, el("span", { text: "Error correction" }), lvlSel),
        ),
      ),
      qrMsg,
      ctx.panel("Live QR code",
        qrBox,
        el("div", { class: "sx-btns", style: { marginTop: "12px" } },
          ...dlBtns,
        ),
      ),
    );
    render();
  };

  /* ------------------------------------------------ ZIP ENGINE */
  E.zip = function runZip(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "create";
    const { el } = ctx;
    if (mode === "create") {
      const list = [];
      const ul = el("ul", { class: "sx-files" });
      const buildBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download ZIP", disabled: true, onClick: async () => {
        try {
          buildBtn.disabled = true;
          const items = [];
          const used = new Map();
          for (const f of list) {
            // Keep names unique and free of path separators.
            let name = (f.name || "file").replace(/[\\/]+/g, "_").replace(/^\.+$/, "file") || "file";
            const n = used.get(name.toLowerCase()) || 0;
            used.set(name.toLowerCase(), n + 1);
            if (n) { const dot = name.lastIndexOf("."); name = dot > 0 ? `${name.slice(0, dot)} (${n + 1})${name.slice(dot)}` : `${name} (${n + 1})`; }
            items.push({ name, bytes: new Uint8Array(await f.arrayBuffer()) });
          }
          ctx.download(await buildZip(items), "oxibench-bundle.zip", "application/zip");
        } catch (err) {
          ctx.toast(err.message || String(err));
        } finally {
          buildBtn.disabled = list.length === 0;
        }
      } });
      function draw() {
        ul.textContent = "";
        list.forEach((f, i) => ul.append(el("li", {},
          el("span", { text: f.name }),
          el("span", { class: "muted", text: ctx.fmtBytes(f.size) }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "×", onClick: () => { list.splice(i, 1); draw(); } }),
        )));
        buildBtn.disabled = list.length === 0;
      }
      mount.append(ctx.panel("Add files to bundle",
        ctx.fileDrop({ multiple: true, label: "Drop files here or click to add", hint: "Builds a standard .zip locally in memory", onFiles: (fs) => { list.push(...fs); draw(); } }),
        ul,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, buildBtn),
      ));
      if (ctx.file) { list.push(ctx.file); draw(); }
      return;
    }

    const outBox = el("div", {});
    async function loadZip(file) {
      const u8 = new Uint8Array(await file.arrayBuffer());
      const entries = parseZipEntries(u8);
      outBox.textContent = "";
      if (!entries.length) {
        const empty = u8.length >= 22 && new DataView(u8.buffer).getUint32(u8.length - 22, true) === 0x06054b50;
        outBox.append(el("div", { class: `sx-msg ${empty ? "sx-msg--warn" : "sx-msg--err"}`, text: empty ? "This ZIP archive is empty." : u8.length ? "This is not a ZIP file (no central directory found). It may be damaged, or another archive type: try 7z-extract or the oxi CLI." : "The file is empty (0 bytes)." }));
        return;
      }
      outBox.append(el("p", { class: "muted", text: `${entries.length} entr${entries.length === 1 ? "y" : "ies"}, ${ctx.fmtBytes(entries.reduce((a, e) => a + e.uncompSize, 0))} unpacked` }));
      const tbody = el("tbody");
      for (const entry of entries) {
        const btn = entry.name.endsWith("/") ? null : el("button", { type: "button", text: "Save", onClick: async () => {
          try {
            const bytes = await extractZipEntry(u8, entry);
            ctx.download(bytes, entry.name.split("/").pop() || "file.bin");
          } catch (err) { ctx.toast(err.message); }
        } });
        tbody.append(el("tr", {},
          el("td", { text: entry.name }),
          el("td", { class: "num", text: ctx.fmtBytes(entry.uncompSize) }),
          el("td", { class: "num", text: `${entry.method === 0 ? "Stored" : entry.method === 8 ? "Deflate" : `Method ${entry.method}`}${entry.encrypted ? " · encrypted" : ""}` }),
          el("td", {}, btn),
        ));
      }
      outBox.append(el("div", { class: "sx-table-wrap" },
        el("table", { class: "sx-table" },
          el("thead", {}, el("tr", {}, el("th", { text: "Entry" }), el("th", { class: "num", text: "Size" }), el("th", { class: "num", text: "Method" }), el("th", { text: "Action" }))),
          tbody,
        ),
      ));
    }
    mount.append(
      ctx.panel("Open a ZIP, DOCX, XLSX or PPTX", ctx.fileDrop({ accept: ".zip,.docx,.xlsx,.pptx,.epub,.odt", label: "Drop archive here", onFiles: (fs) => loadZip(fs[0]) })),
      outBox,
    );
    if (ctx.file) loadZip(ctx.file);
  };

  /* ------------------------------------------------ HEX VIEWER */
  E.hex = function runHex(mount, ctx) {
    const { el } = ctx;
    const pre = el("pre", { class: "sx-out", text: "Drop any file to inspect its raw bytes." });
    const PAGE = 16384;
    let cur = null;
    let gen = 0;
    const info = el("span", { class: "muted" });
    const offIn = el("input", { type: "text", placeholder: "Go to offset (hex 0x… or decimal)", style: { maxWidth: "220px" } });
    const prevBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "← Previous", disabled: true, onClick: () => show(cur.start - PAGE) });
    const nextBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Next →", disabled: true, onClick: () => show(cur.start + PAGE) });
    const goBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Go", disabled: true, onClick: () => {
      const v = offIn.value.trim();
      const n = /^0x[0-9a-f]+$/i.test(v) ? parseInt(v, 16) : /^\d+$/.test(v) ? Number(v) : NaN;
      if (!Number.isFinite(n) || n < 0 || n >= cur.file.size) { ctx.toast(`Offset must be between 0 and ${cur.file.size - 1}`); return; }
      show(n - (n % 16));
    } });
    async function show(start) {
      if (!cur) return;
      const my = ++gen;
      start = Math.max(0, Math.min(start, Math.max(0, cur.file.size - 1)));
      // Read only the visible window, so multi-GB files work.
      const u8 = new Uint8Array(await cur.file.slice(start, start + PAGE).arrayBuffer());
      if (my !== gen) return;
      cur.start = start;
      const lines = [];
      for (let i = 0; i < u8.length; i += 16) {
        const slice = u8.subarray(i, Math.min(i + 16, u8.length));
        const hex = Array.from(slice).map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
        const asc = Array.from(slice).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
        lines.push(`${(start + i).toString(16).padStart(8, "0")}  ${hex}  |${asc}|`);
      }
      pre.textContent = cur.file.size ? lines.join("\n") : "The file is empty (0 bytes).";
      info.textContent = cur.file.size ? `Bytes ${start.toLocaleString()}–${(start + u8.length - 1).toLocaleString()} of ${cur.file.size.toLocaleString()} (${ctx.fmtBytes(cur.file.size)})` : "";
      prevBtn.disabled = start === 0;
      nextBtn.disabled = start + PAGE >= cur.file.size;
      goBtn.disabled = !cur.file.size;
    }
    function load(file) {
      cur = { file, start: 0 };
      show(0).catch((err) => { pre.textContent = `Could not read the file: ${err.message || err}`; });
    }
    mount.append(
      ctx.panel("Choose file", ctx.fileDrop({ label: "Drop any file for hex + ASCII dump", onFiles: (fs) => load(fs[0]) })),
      ctx.panel("Bytes", el("div", { class: "sx-btns", style: { marginBottom: "8px", alignItems: "center" } }, prevBtn, nextBtn, offIn, goBtn, info), pre),
    );
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ INSPECT ENGINE */
  E.inspect = function runInspect(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "file";
    const { el } = ctx;
    const out = el("div", {});
    async function load(file) {
      const info = await window.OXI_INSPECT_FILE(file);
      out.textContent = "";
      const rows = [["File", file.name], ["Format", info.format], ["Size", ctx.fmtBytes(info.size)], ["MIME", info.mime], ...info.details];
      if (info.sha256) rows.push(["SHA-256", info.sha256]);
      out.append(ctx.panel("Inspection report",
        el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { class: v.length > 24 ? "is-small" : null, text: v })))),
      ));
      if (mode === "office") {
        const u8 = new Uint8Array(await file.arrayBuffer());
        const entries = parseZipEntries(u8);
        if (entries.length) {
          out.append(ctx.panel(`OOXML package parts (${entries.length})`,
            el("div", { class: "sx-table-wrap" },
              el("table", { class: "sx-table" },
                el("thead", {}, el("tr", {}, el("th", { text: "Part path" }), el("th", { class: "num", text: "Size" }))),
                el("tbody", {}, ...entries.map((en) => el("tr", {}, el("td", { text: en.name }), el("td", { class: "num", text: ctx.fmtBytes(en.uncompSize) })))),
              ),
            ),
          ));
        }
      }
    }
    mount.append(
      ctx.panel("Inspect a file", ctx.fileDrop({ label: "Drop any file to identify & verify", onFiles: (fs) => load(fs[0]) })),
      out,
    );
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ APPLE (macOS-only) BRIDGE
   * The "wasm:*" tools run in the browser through simple-engine-wasm.js (E.wasm),
   * as do the local-ML tools (E.ml). Only the Apple Vision / ImageIO tools stay here. */
  window.OXI_BUILD_ZIP = buildZip;

  E.apple = function runApple(mount, ctx) {
    const { el } = ctx;
    const cmds = Array.isArray(ctx.tool.cmds) ? ctx.tool.cmds : [[ctx.tool.cat === "apple" && ctx.tool.badge === "Mac" ? "macOS only — Apple Vision / ImageIO" : "Run locally", ctx.tool.cli || "oxi apple --help"]];
    const crossPlatform = Array.isArray(ctx.tool.cmds);
    const blocks = cmds.map(([label, cmd]) => el("div", { class: "sx-cmd", style: { marginTop: "12px" } },
      el("span", { class: "label", text: label }),
      el("pre", { class: "sx-out", style: { marginTop: "6px" }, text: cmd }),
      el("div", { class: "sx-btns", style: { marginTop: "8px" } },
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy command", onClick: () => ctx.copy(cmd) }),
      ),
    ));
    mount.append(
      ctx.panel(crossPlatform ? "Local ML on Windows, Linux & Mac — plus Apple Vision on macOS" : "On-device macOS Apple Vision & ImageIO",
        el("div", { class: "sx-msg sx-msg--ok", text: crossPlatform
          ? "Runs 100% on your own machine — zero cloud uploads, zero watermarks. The cross-platform ML engine (ocrs OCR, u2netp background removal, Whisper transcription) works the same on Windows, Linux and macOS; Mac users can also pick Apple Vision."
          : "Runs 100% locally on your Mac's Apple Neural Engine & ImageIO hardware — zero cloud uploads, zero watermarks. This one needs macOS (the oxi CLI or the desktop app). OCR and background removal run on any system: the Scan and Lift Subject tools in this category work right in your browser." }),
        ...blocks,
        el("div", { class: "sx-btns", style: { marginTop: "14px" } },
          el("button", { type: "button", class: "btn btn--primary", text: crossPlatform ? "Copy cross-platform command" : "Copy Mac CLI command", onClick: () => ctx.copy(cmds[0][1]) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Install the CLI & Desktop App →", onClick: () => ctx.gotoAdvanced(crossPlatform ? "install" : "apple") }),
        ),
      ),
    );
  };
})();
