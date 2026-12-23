/* Oxibench Simple mode · media, file inspection, QR, ZIP, Hex & Apple Vision engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const SVG_NS = "http://www.w3.org/2000/svg";

  /* ------------------------------------------------ SHA-256 & CRC32 */
  const CRC_TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });

  /** The CRC-32 of bytes; pass the last result as `crc` to go on with the next part of a stream. */
  function crc32(bytes, crc = 0) {
    let c = crc ^ 0xffffffff;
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

  async function buildZip(files, when = new Date(), opts = {}) {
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
      const packed = !opts.store && bytes.length > 64 ? await deflateRaw(bytes) : null;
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
  const AUDIO_TOOLS = ["audio-convert", "audio-trim", "audio-volume", "audio-normalize", "audio-fade", "audio-silence", "audio-info", "audio-tags", "audio-strip", "audio-waveform", "ai-stems", "ai-transcribe"];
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

  /** The part of a big file that says what it is: the start, or for MP4 and MOV the index, which can sit at the end. */
  async function headOf(file) {
    const read = async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer());
    const start = await read(0, 4e6);
    if (str4(start, 4) !== "ftyp") return start;
    for (let at = 0, n = 0; at + 16 <= file.size && n < 64; n++) {
      const b = await read(at, at + 16), dv = new DataView(b.buffer);
      const size = dv.getUint32(0) === 1 ? Number(dv.getBigUint64(8)) : dv.getUint32(0) || file.size - at;
      if (str4(b, 4) === "moov" && size < 64e6) return new Uint8Array(await new Blob([file.slice(0, firstBox(start)), file.slice(at, at + size)]).arrayBuffer());
      if (size < 8) break;
      at += size;
    }
    return start;
  }
  const firstBox = (u8) => new DataView(u8.buffer).getUint32(0); // its length

  /** What a file is. quick: a file over 64 MB is not read whole, so it comes without a checksum or a ZIP's entry count. */
  window.OXI_INSPECT_FILE = async function inspectFile(file, { quick = false } = {}) {
    const part = quick && file.size > 64e6;
    const u8 = part ? await headOf(file) : new Uint8Array(await file.arrayBuffer());
    const head = new TextDecoder("latin1").decode(u8.subarray(0, 512));
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const sha256 = part ? "" : await sha256Hex(u8);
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
      if (!part) details.push(["Entries", String(entries.length)]);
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

  /* ------------------------------------------------ shared workbench helpers (ctx API)
   * Every runner below uses ctx.input / ctx.options / ctx.output / ctx.action / ctx.results.
   * Own classes are prefixed mx- and live in one injected style sheet. */
  const MX_CSS = `
.mx-files li { padding: 2px 2px 2px 10px; }
.mx-files li.is-on { border-color: var(--accent-border); background: var(--accent-surface); }
.mx-files__pick { flex: 1; min-width: 0; display: flex; gap: 10px; align-items: center; min-height: 36px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.mx-files__pick > span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mx-files__pick > span + span { color: var(--text-tertiary); font: 500 12px/1 var(--font-mono); }
.mx-files__x { flex: none; }
.mx-head { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; margin-top: 12px; font-size: 13px; color: var(--text-secondary); }
.mx-sub { margin: 0; font-size: 12.5px; color: var(--text-tertiary); line-height: 18px; }
.mx-stack { display: grid; gap: 12px; min-width: 0; }
.mx-hex { white-space: pre; overflow: auto; overflow-wrap: normal; font-size: 12px; line-height: 18px; max-height: 560px; }
.mx-hex mark { background: var(--accent-surface); color: var(--accent-text); outline: 1px solid var(--accent-border); border-radius: 2px; }
.mx-cmd { display: flex; gap: 8px; align-items: flex-start; }
.mx-cmd code { flex: 1; min-width: 0; display: block; padding: 9px 12px; border: 1px solid var(--border-subtle); border-radius: var(--radius-md); background: var(--bg-canvas); font: 500 13px/20px var(--font-mono); overflow-wrap: anywhere; white-space: pre-wrap; }
.mx-cmd + .mx-cmd { margin-top: 8px; }
.mx-ta { width: 100%; min-height: 132px; font: 400 12px/18px var(--font-mono); resize: vertical; box-sizing: border-box; }
.mx-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.mx-num { width: 104px; }
.mx-color { display: flex; gap: 8px; align-items: center; }
.mx-crophost { position: relative; }
.mx-crop { position: absolute; box-sizing: border-box; border: 2px solid #fff; outline: 1px solid rgb(0 0 0 / .55); box-shadow: 0 0 0 9999px rgb(0 0 0 / .5); cursor: move; touch-action: none; }
.mx-crop:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.mx-crop::before, .mx-crop::after { content: ""; position: absolute; pointer-events: none; border: 0 solid rgb(255 255 255 / .45); }
.mx-crop::before { left: 33.33%; right: 33.33%; top: 0; bottom: 0; border-left-width: 1px; border-right-width: 1px; }
.mx-crop::after { top: 33.33%; bottom: 33.33%; left: 0; right: 0; border-top-width: 1px; border-bottom-width: 1px; }
.mx-crop__h { position: absolute; width: 16px; height: 16px; background: #fff; border: 1px solid rgb(0 0 0 / .5); border-radius: 3px; z-index: 1; }
.mx-crop__h--nw { left: -8px; top: -8px; cursor: nwse-resize; } .mx-crop__h--se { right: -8px; bottom: -8px; cursor: nwse-resize; }
.mx-crop__h--ne { right: -8px; top: -8px; cursor: nesw-resize; } .mx-crop__h--sw { left: -8px; bottom: -8px; cursor: nesw-resize; }
@media (pointer: coarse) { .mx-crop__h { width: 26px; height: 26px; } .mx-crop__h--nw, .mx-crop__h--sw { left: -13px; } .mx-crop__h--ne, .mx-crop__h--se { right: -13px; } .mx-crop__h--nw, .mx-crop__h--ne { top: -13px; } .mx-crop__h--sw, .mx-crop__h--se { bottom: -13px; } }
.mx-grid9 { display: grid; grid-template-columns: repeat(3, 36px); gap: 4px; }
.mx-grid9 button { width: 36px; height: 30px; padding: 0; border: 1px solid var(--border-control); border-radius: var(--radius-sm); background: var(--bg-sunken); cursor: pointer; display: grid; place-items: center; }
.mx-grid9 button::after { content: ""; width: 8px; height: 8px; border-radius: 2px; background: var(--text-tertiary); }
.mx-grid9 button[aria-pressed="true"] { border-color: var(--accent-primary); background: var(--accent-surface); }
.mx-grid9 button[aria-pressed="true"]::after { background: var(--accent-primary); }
.mx-grid9 button:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 1px; }
@media (pointer: coarse) { .mx-grid9 { grid-template-columns: repeat(3, 44px); } .mx-grid9 button { width: 44px; height: 40px; } }
.mx-logo { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 13px; color: var(--text-secondary); }
.mx-color input[type="color"] { width: 44px; height: 36px; padding: 2px; }
.mx-pad { padding-top: 4px; }
.sx-preview__box.mx-qrbox { background: #ffffff; }
@media (pointer: coarse) {
  .sx-wb .mx-files__x, .sx-wb .mx-files__pick, .sx-wb .btn.mx-touch, .sx-wb .mx-stack .sx-table button { min-height: 40px; min-width: 40px; }
  .sx-wb .mx-stack select, .sx-wb .mx-stack input[type="text"], .sx-wb .mx-stack input[type="number"], .sx-wb .mx-stack input[type="search"], .sx-wb .mx-stack input[type="email"], .sx-wb .mx-stack input[type="tel"], .sx-wb .mx-stack input[type="url"], .sx-wb .mx-stack input[type="color"] { min-height: 40px; }
}
@media (max-width: 560px) { .mx-previews { grid-template-columns: 1fr; } }
`;
  function injectStyles() {
    if (document.getElementById("mx-media-css")) return;
    const s = document.createElement("style");
    s.id = "mx-media-css";
    s.textContent = MX_CSS;
    document.head.append(s);
  }

  /** An Error with a stable code the shell shows next to the message. */
  const fail = (message, code) => Object.assign(new Error(message), { code });
  const CANCELLED = "E-CANCELLED";
  const isCancel = (e) => e && e.code === CANCELLED;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const stemOf = (name) => String(name || "file").replace(/\.[^.]+$/, "") || "file";
  const errText = (e) => (e && e.message ? e.message : String(e));

  /** ctx.results that revokes the thumbnails of the list it replaces (live tools re-render often). */
  function resultsHost(ctx) {
    let box = null;
    const revoke = () => {
      if (box) for (const n of box.querySelectorAll("img[src^='blob:'], video[src^='blob:']")) URL.revokeObjectURL(n.src);
      box = null;
    };
    ctx.onCleanup(revoke);
    return {
      show(list, opts) { revoke(); box = ctx.results(list, opts) || null; return box; },
      clear() { if (box) { revoke(); ctx.results([]); } },
      get shown() { return Boolean(box && box.isConnected); },
    };
  }

  let fieldSeq = 0;
  function fieldOf(el, label, control, out) {
    // An <output> in the label is itself labelable, so without "for" the label would name the
    // output and leave the slider nameless.
    if (out && control && !control.id) control.id = `mx-f${++fieldSeq}`;
    return el("label", { class: "sx-field", for: out && control ? control.id : null }, el("span", {}, label, out ? " " : null, out || null), control);
  }
  function groupOf(el, label, control) {
    return el("div", { class: "sx-field", role: "group", "aria-label": label }, el("span", { text: label }), control);
  }
  /** Bind a control's value (or checked state) to a per-tool preference. */
  function remember(ctx, key, node, def) {
    const p = ctx.prefs(key, def);
    const v = p.get();
    const isCheck = node.type === "checkbox";
    if (v !== undefined && v !== null) {
      if (isCheck) node.checked = Boolean(v);
      else if (node.tagName !== "SELECT" || [...node.options].some((o) => o.value === String(v))) node.value = String(v);
    }
    node.addEventListener("change", () => p.set(isCheck ? node.checked : node.value));
    return node;
  }
  /** A segmented control (.sx-seg) whose value is remembered. */
  function segOf(ctx, key, options, def, onChange) {
    const p = key ? ctx.prefs(key, def) : null;
    let value = p ? p.get() : def;
    if (!options.some(([v]) => v === value)) value = def;
    const btns = options.map(([v, label]) => ctx.el("button", {
      type: "button", class: "mx-touch", "aria-pressed": String(v === value), text: label,
      onClick: () => { if (value !== v) api.set(v, true); },
    }));
    const api = {
      node: ctx.el("div", { class: "sx-seg", role: "group" }, ...btns),
      get: () => value,
      set(v, user) {
        value = v;
        btns.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === v)));
        if (p && user) p.set(v);
        if (onChange) onChange(v);
      },
    };
    return api;
  }

  /** A file list with a "previewed" row, remove buttons and Clear all. */
  function fileList(ctx, { onPick, onRemove, onClear, min = 1 }) {
    const { el } = ctx;
    const ul = el("ul", { class: "sx-files mx-files", hidden: true });
    const sum = el("span", {});
    const head = el("div", { class: "mx-head", hidden: true }, sum,
      el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Clear all", onClick: () => onClear() }));
    return {
      nodes: [head, ul],
      draw(files, sel, showPick) {
        ul.textContent = "";
        // One file: its row (name, size, Remove). Two or more: also the count and Clear all.
        head.hidden = files.length < Math.max(2, min);
        ul.hidden = files.length < min;
        sum.textContent = `${files.length} files · ${ctx.fmtBytes(files.reduce((a, f) => a + f.size, 0))}`;
        // The previewed row is marked only when there is a choice (two or more files); one file is a plain row.
        const marked = showPick && files.length > 1;
        files.forEach((f, i) => ul.append(el("li", { class: i === sel && marked ? "is-on" : null },
          el("button", { type: "button", class: "mx-files__pick", title: showPick ? `Preview ${f.name}` : f.name, "aria-current": i === sel && marked ? "true" : null, onClick: () => onPick(i) },
            el("span", { text: f.name }), el("span", { text: ctx.fmtBytes(f.size) })),
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-files__x", "aria-label": `Remove ${f.name}`, title: `Remove ${f.name}`, text: "Remove", onClick: () => onRemove(i) }),
        )));
      },
    };
  }

  /* ------------------------------------------------ image decoding, limits and pixel helpers */
  const MAX_PIXELS = 50 * 1000 * 1000; // browsers refuse canvases much larger than this
  const ascii = (u8, a, b) => String.fromCharCode(...u8.subarray(a, Math.min(b, u8.length)));
  const startsWith = (u8, s) => u8.length >= s.length && ascii(u8, 0, s.length) === s;

  /** Width, height and type from the header alone (no decode), or null. */
  function imageHeaderSize(u8) {
    const n = u8.length;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (n >= 24 && u8[0] === 0x89 && ascii(u8, 1, 4) === "PNG") return { w: dv.getUint32(16), h: dv.getUint32(20), type: "image/png" };
    if (n >= 10 && ascii(u8, 0, 3) === "GIF") return { w: dv.getUint16(6, true), h: dv.getUint16(8, true), type: "image/gif" };
    if (n >= 26 && u8[0] === 0x42 && u8[1] === 0x4d) return { w: Math.abs(dv.getInt32(18, true)), h: Math.abs(dv.getInt32(22, true)), type: "image/bmp" };
    if (n >= 30 && ascii(u8, 0, 4) === "RIFF" && ascii(u8, 8, 12) === "WEBP") {
      const cc = ascii(u8, 12, 16);
      if (cc === "VP8X") return { w: 1 + (u8[24] | (u8[25] << 8) | (u8[26] << 16)), h: 1 + (u8[27] | (u8[28] << 8) | (u8[29] << 16)), type: "image/webp" };
      if (cc === "VP8 ") return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff, type: "image/webp" };
      if (cc === "VP8L") { const b = dv.getUint32(21, true); return { w: (b & 0x3fff) + 1, h: ((b >>> 14) & 0x3fff) + 1, type: "image/webp" }; }
      return { w: 0, h: 0, type: "image/webp" };
    }
    if (n >= 4 && u8[0] === 0xff && u8[1] === 0xd8) {
      let i = 2;
      while (i + 9 < n) {
        if (u8[i] !== 0xff) { i++; continue; }
        const m = u8[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        const len = dv.getUint16(i + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: dv.getUint16(i + 5), w: dv.getUint16(i + 7), type: "image/jpeg" };
        if (len < 2) break;
        i += 2 + len;
      }
      return { w: 0, h: 0, type: "image/jpeg" };
    }
    return null;
  }

  const isSvgFile = (f) => /svg/i.test(f.type || "") || /\.svg$/i.test(f.name || "");

  /* HEIC (iPhone photos): no engine decoder exists, so the browser decodes them: Safari itself, elsewhere WebCodecs
   * HEVC where the device has a hardware decoder. Loaded on first use. */
  const isHeicHead = (b) => b.length > 12 && String.fromCharCode(b[4], b[5], b[6], b[7]) === "ftyp"
    && /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(String.fromCharCode(b[8], b[9], b[10], b[11]));
  let heicLoad = null;
  function loadHeic() {
    if (window.OXI_HEIC) return Promise.resolve();
    heicLoad = heicLoad || new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = new URL("editors/heic-decode.js", document.baseURI).href;
      s.onload = resolve;
      s.onerror = () => { heicLoad = null; reject(fail(navigator.onLine === false ? "The HEIC decoder has not been downloaded on this device yet. Connect once to use it offline." : "Could not load the HEIC decoder. Check your connection and try again.", "E-SITE-OFFLINE")); };
      document.head.append(s);
    });
    return heicLoad;
  }
  async function decodeHeicFile(file) {
    await loadHeic();
    let r;
    try { r = await window.OXI_HEIC.decode(file); } catch (e) {
      if (e && e.code === "E-HEIC-NO-DECODER") {
        throw fail(`This browser cannot open ${file.name} (HEIC). Use Safari, or Chrome or Edge on a Mac or Windows PC. To take JPEGs on an iPhone: Settings › Camera › Formats › Most Compatible.`, "E-HEIC-NO-DECODER");
      }
      throw fail(`${file.name}: ${(e && e.message) || "the HEIC photo could not be decoded."}`, (e && e.code) || "E-HEIC-DECODE");
    }
    if (r.width * r.height > MAX_PIXELS) throw fail(`${file.name} is too large to edit in a browser tab (over 50 MP).`, "E-IMAGE-TOO-BIG");
    return { draw: r.canvas, w: r.width, h: r.height, type: "image/heic", close() { r.canvas.width = 0; } };
  }

  /** Decode a file into something drawImage takes: { draw, w, h, type, close() }.
   *  Raster images decode off the main thread (createImageBitmap, EXIF rotation applied);
   *  SVG stays an <img> so it rasterises sharply at any output size. */
  async function decodeImage(file) {
    if (!file || !file.size) throw fail(`${(file && file.name) || "This file"} is empty (0 bytes).`, "E-IMAGE-EMPTY");
    if (isSvgFile(file)) {
      let text = await file.text();
      if (!/<svg[\s>]/i.test(text)) throw fail(`${file.name} is not an SVG image.`, "E-IMAGE-DECODE");
      // Give size-less SVGs (viewBox only) a real size, or browsers draw them at 0 × 0 or 300 × 150.
      const tag = /<svg\b[^>]*>/i.exec(text);
      let w = 0, h = 0;
      if (tag) {
        const attr = (n) => { const m = new RegExp(`\\s${n}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, "i").exec(tag[0]); return m ? Number(m[1]) : 0; };
        const vb = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag[0]);
        w = attr("width"); h = attr("height");
        if ((!w || !h) && vb) {
          const vw = Number(vb[1]), vh = Number(vb[2]);
          if (vw > 0 && vh > 0) { if (!w && !h) { w = vw; h = vh; } else if (!w) w = (h * vw) / vh; else h = (w * vh) / vw; }
        }
        if (w > 0 && h > 0) {
          const open = tag[0].replace(/\s(width|height)\s*=\s*(["'])[^"']*\2/gi, "").replace(/^<svg\b/i, `<svg width="${w}" height="${h}"`);
          text = text.slice(0, tag.index) + open + text.slice(tag.index + tag[0].length);
        }
      }
      const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
      try {
        const img = new Image();
        img.decoding = "async";
        img.src = url;
        await img.decode().catch(() => { throw fail(`${file.name} could not be drawn. The SVG may be damaged.`, "E-IMAGE-DECODE"); });
        const W = img.naturalWidth || w || 300, H = img.naturalHeight || h || 150;
        return { draw: img, w: W, h: H, type: "image/svg+xml", close() { URL.revokeObjectURL(url); } };
      } catch (e) { URL.revokeObjectURL(url); throw e; }
    }
    const head = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer());
    const dim = imageHeaderSize(head);
    if (dim && dim.w * dim.h > MAX_PIXELS) {
      throw fail(`${file.name} is ${dim.w} × ${dim.h} px (${Math.round((dim.w * dim.h) / 1e6)} MP), more than a browser tab can edit safely (about 50 MP).`, "E-IMAGE-TOO-BIG");
    }
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch {
      // iPhone photos: decoded by this browser's HEVC decoder (editors/heic-decode.js).
      if (isHeicHead(head)) return decodeHeicFile(file);
      const t = dim ? dim.type : file.type;
      // Formats every browser reads: failing on one of those means the file itself is broken.
      const webFmt = /\.(jpe?g|png|webp|gif|bmp|ico|svg)$/i.test(file.name) || /^image\/(jpeg|png|webp|gif|bmp)/.test(t || "");
      const hint = !webFmt && (/tiff|heic|heif|avif|jxl|psd|raw/i.test(`${file.type} ${file.name}`) || !t)
        ? " This browser cannot read this format: try Convert anything, which uses the Rust engine."
        : " It looks damaged, or it is not an image. If it opens elsewhere, export it again and retry.";
      throw fail(`${file.name} could not be decoded as an image.${hint}`, "E-IMAGE-DECODE");
    }
    if (bmp.width * bmp.height > MAX_PIXELS) { bmp.close(); throw fail(`${file.name} is too large to edit in a browser tab (over 50 MP).`, "E-IMAGE-TOO-BIG"); }
    return { draw: bmp, w: bmp.width, h: bmp.height, type: (dim && dim.type) || file.type || "", close() { bmp.close(); } };
  }

  function makeCanvas(w, h) {
    w = Math.round(w); h = Math.round(h);
    if (!(w >= 1 && h >= 1) || w * h > MAX_PIXELS || w > 32767 || h > 32767) {
      throw fail(`The output would be ${w} × ${h} px, larger than this browser can handle (about 50 MP). Use the CLI for huge images.`, "E-IMAGE-TOO-BIG");
    }
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    return c;
  }
  const freeCanvas = (c) => { if (c) { c.width = 0; c.height = 0; } };

  /** Run fn over the pixels in horizontal strips of about 1 MP, yielding between strips so a
   *  24 MP photo never blocks the page for long. */
  async function eachStrip(c, fn, cancelled) {
    const g = c.getContext("2d");
    const rows = Math.max(1, Math.floor(1_000_000 / c.width));
    for (let y = 0; y < c.height; y += rows) {
      const h = Math.min(rows, c.height - y);
      const im = g.getImageData(0, y, c.width, h);
      if (fn(im.data, y, h) !== false) g.putImageData(im, 0, y);
      if (cancelled && cancelled()) throw fail("Stopped.", CANCELLED);
      await tick();
    }
  }

  async function canvasToBmpBlob(c, cancelled) {
    const w = c.width, h = c.height;
    const rowSize = Math.ceil((w * 3) / 4) * 4;
    const imgSize = rowSize * h;
    const u8 = new Uint8Array(54 + imgSize);
    const dv = new DataView(u8.buffer);
    u8[0] = 0x42; u8[1] = 0x4d;
    dv.setUint32(2, 54 + imgSize, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    dv.setUint32(34, imgSize, true);
    dv.setInt32(38, 2835, true); dv.setInt32(42, 2835, true); // 72 dpi
    await eachStrip(c, (d, y0, rows) => {
      for (let r = 0; r < rows; r++) {
        const dst = 54 + (h - 1 - (y0 + r)) * rowSize;
        for (let x = 0, si = r * w * 4; x < w; x++, si += 4) {
          const di = dst + x * 3;
          u8[di] = d[si + 2]; u8[di + 1] = d[si + 1]; u8[di + 2] = d[si];
        }
      }
      return false; // read only
    }, cancelled);
    return new Blob([u8], { type: "image/bmp" });
  }

  /** A multi-size .ico (PNG frames) from anything drawImage takes. */
  async function buildIcoBlob(draw, iw, ih, sizes) {
    const frames = [];
    for (const s of sizes) {
      const c = makeCanvas(s, s);
      const g = c.getContext("2d");
      const k = Math.min(s / iw, s / ih);
      const dw = Math.max(1, Math.round(iw * k)), dh = Math.max(1, Math.round(ih * k));
      g.imageSmoothingQuality = "high";
      g.drawImage(draw, Math.floor((s - dw) / 2), Math.floor((s - dh) / 2), dw, dh);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      if (!blob) throw fail("The browser could not encode the icon.", "E-IMAGE-ENCODE");
      frames.push({ size: s, bytes: new Uint8Array(await blob.arrayBuffer()) });
    }
    const headerSize = 6 + frames.length * 16;
    const out = new Uint8Array(headerSize + frames.reduce((a, f) => a + f.bytes.length, 0));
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

  const FMT_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/bmp": "bmp", "image/x-icon": "ico", "image/svg+xml": "svg", "image/gif": "gif" };
  const FMT_NAME = { "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP", "image/bmp": "BMP", "image/x-icon": "ICO" };
  async function encodeCanvas(c, mime, quality, cancelled) {
    if (mime === "image/bmp") return canvasToBmpBlob(c, cancelled);
    const blob = await new Promise((res) => c.toBlob(res, mime, quality));
    if (!blob) throw fail("The browser could not encode this image (it may be too large).", "E-IMAGE-ENCODE");
    if (blob.type !== mime) throw fail(`This browser cannot write ${FMT_NAME[mime] || mime}. Pick PNG or JPEG.`, "E-IMAGE-FORMAT");
    return blob;
  }
  /** JPEG and BMP have no alpha: put the picture on white (or a chosen colour) instead of black. */
  function flatten(c, fill) {
    const flat = makeCanvas(c.width, c.height);
    const g = flat.getContext("2d");
    g.fillStyle = fill || "#ffffff";
    g.fillRect(0, 0, flat.width, flat.height);
    g.drawImage(c, 0, 0);
    return flat;
  }

  /* ------------------------------------------------ metadata: EXIF reader and lossless strippers */
  function readExif(tiff) {
    const out = { orientation: 1, rows: [], gps: null };
    if (tiff.length < 8) return out;
    const le = tiff[0] === 0x49 && tiff[1] === 0x49;
    if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return out;
    const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const u16 = (o) => (o >= 0 && o + 2 <= tiff.length ? dv.getUint16(o, le) : 0);
    const u32 = (o) => (o >= 0 && o + 4 <= tiff.length ? dv.getUint32(o, le) : 0);
    const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const readIfd = (off) => {
      const res = new Map();
      if (!off || off + 2 > tiff.length) return res;
      const count = Math.min(u16(off), 400);
      for (let i = 0; i < count; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > tiff.length) break;
        const type = u16(e + 2), cnt = u32(e + 4);
        const sz = (SIZE[type] || 0) * cnt;
        if (!sz || sz > 65536) continue;
        const vo = sz <= 4 ? e + 8 : u32(e + 8);
        if (vo + sz > tiff.length) continue;
        res.set(u16(e), { type, cnt, vo });
      }
      return res;
    };
    const str = (v) => (v && v.type === 2 ? new TextDecoder("latin1").decode(tiff.subarray(v.vo, v.vo + v.cnt)).replace(/\0+$/, "").trim() : "");
    const rat = (v, k) => { const o = v.vo + k * 8; const d = u32(o + 4); return d ? u32(o) / d : 0; };
    const ifd0 = readIfd(u32(4));
    const o = ifd0.get(0x112);
    if (o && o.type === 3) out.orientation = u16(o.vo);
    const exif = ifd0.has(0x8769) ? readIfd(u32(ifd0.get(0x8769).vo)) : new Map();
    const camera = [str(ifd0.get(0x10f)), str(ifd0.get(0x110))].filter(Boolean).join(" ");
    const add = (k, v) => { if (v) out.rows.push([k, v]); };
    add("Camera", camera);
    add("Lens", str(exif.get(0xa434)));
    add("Serial number", str(exif.get(0xa431)));
    add("Taken", str(exif.get(0x9003)) || str(ifd0.get(0x132)));
    add("Software", str(ifd0.get(0x131)));
    add("Artist", str(ifd0.get(0x13b)));
    add("Copyright", str(ifd0.get(0x8298)));
    if (ifd0.has(0x8825)) {
      const g = readIfd(u32(ifd0.get(0x8825).vo));
      const la = g.get(2), lo = g.get(4);
      if (la && lo && la.type === 5 && lo.type === 5 && la.cnt >= 3 && lo.cnt >= 3) {
        const dms = (v) => rat(v, 0) + rat(v, 1) / 60 + rat(v, 2) / 3600;
        const lat = dms(la) * (str(g.get(1)) === "S" ? -1 : 1);
        const lon = dms(lo) * (str(g.get(3)) === "W" ? -1 : 1);
        if (Number.isFinite(lat) && Number.isFinite(lon)) { out.gps = [lat, lon]; add("GPS location", `${lat.toFixed(5)}, ${lon.toFixed(5)}`); }
      } else if (g.size) add("GPS", "present");
    }
    return out;
  }

  /** JPEG: drop APP1 (EXIF, XMP), APP13 (IPTC), COM, MPF and other APPn blocks, plus data after the
   *  image, without touching the compressed pixels. Keeps JFIF, Adobe and (optionally) the ICC profile. */
  function stripJpeg(u8, keepIcc) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const bad = () => fail("This JPEG is damaged: its segments do not line up.", "E-IMAGE-CORRUPT");
    const parts = [u8.subarray(0, 2)];
    const found = [];
    let exif = null;
    let i = 2;
    let ended = false;
    while (i + 2 <= u8.length) {
      if (u8[i] !== 0xff) throw bad();
      const m = u8[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd9) { parts.push(u8.subarray(i, i + 2)); i += 2; ended = true; break; }
      if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { parts.push(u8.subarray(i, i + 2)); i += 2; continue; }
      if (i + 4 > u8.length) throw bad();
      const len = dv.getUint16(i + 2);
      if (len < 2 || i + 2 + len > u8.length) throw bad();
      const seg = u8.subarray(i, i + 2 + len);
      const body = u8.subarray(i + 4, i + 2 + len);
      if (m === 0xda) {
        // Scan data: copy verbatim up to the next real marker (FF00 and RSTn are data).
        let j = i + 2 + len;
        while (j + 1 < u8.length && !(u8[j] === 0xff && u8[j + 1] !== 0 && !(u8[j + 1] >= 0xd0 && u8[j + 1] <= 0xd7) && u8[j + 1] !== 0xff)) j++;
        if (j + 1 >= u8.length) j = u8.length;
        parts.push(u8.subarray(i, j));
        i = j;
        continue;
      }
      let drop = null;
      if (m === 0xe1) {
        if (startsWith(body, "Exif\0")) { drop = "EXIF"; exif = readExif(body.subarray(6)); }
        else if (startsWith(body, "http://ns.adobe.com/xap/1.0/")) drop = "XMP";
        else drop = "APP1 data";
      } else if (m === 0xed) drop = "IPTC";
      else if (m === 0xfe) drop = "Comment";
      else if (m === 0xe2 && startsWith(body, "ICC_PROFILE")) drop = keepIcc ? null : "Colour profile";
      else if (m === 0xe2 && startsWith(body, "MPF")) drop = "Multi-picture index";
      else if (m === 0xeb) drop = "Content credentials";
      else if (m >= 0xe2 && m <= 0xef && m !== 0xee) drop = `APP${m - 0xe0} data`;
      if (drop) { if (!found.includes(drop)) found.push(drop); } else parts.push(seg);
      i += 2 + len;
    }
    if (!ended) throw fail("This JPEG is cut off (no end-of-image marker).", "E-IMAGE-CORRUPT");
    if (i < u8.length) found.push(`${(u8.length - i).toLocaleString()} bytes after the image`);
    return { bytes: concatBytes(parts), found, exif };
  }

  function stripPng(u8, keepIcc) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const parts = [u8.subarray(0, 8)];
    const found = [];
    const keys = [];
    let exif = null;
    let i = 8;
    let ended = false;
    while (i + 12 <= u8.length) {
      const len = dv.getUint32(i);
      const type = ascii(u8, i + 4, i + 8);
      const end = i + 12 + len;
      if (end > u8.length || !/^[A-Za-z]{4}$/.test(type)) throw fail("This PNG is damaged: a chunk runs past the end of the file.", "E-IMAGE-CORRUPT");
      let drop = null;
      if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
        drop = "Text";
        const data = u8.subarray(i + 8, end);
        const z = data.indexOf(0);
        const key = ascii(data, 0, z < 0 ? Math.min(79, data.length) : z);
        if (key && !keys.includes(key)) keys.push(key);
      } else if (type === "eXIf") { drop = "EXIF"; exif = readExif(u8.subarray(i + 8, end)); }
      else if (type === "tIME") drop = "Modified time";
      else if (type === "caBX") drop = "Content credentials";
      else if (type === "iCCP" && !keepIcc) drop = "Colour profile";
      if (drop) { if (!found.includes(drop)) found.push(drop); } else parts.push(u8.subarray(i, end));
      i = end;
      if (type === "IEND") { ended = true; break; }
    }
    if (!ended) throw fail("This PNG is cut off (no IEND chunk).", "E-IMAGE-CORRUPT");
    if (i < u8.length) found.push(`${(u8.length - i).toLocaleString()} bytes after the image`);
    const t = found.indexOf("Text");
    if (t >= 0 && keys.length) found[t] = `Text (${keys.slice(0, 4).join(", ")})`;
    return { bytes: concatBytes(parts), found, exif };
  }

  function stripWebp(u8, keepIcc) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const chunks = [];
    const found = [];
    let exif = null;
    let i = 12;
    const end = Math.min(u8.length, 8 + dv.getUint32(4, true));
    while (i + 8 <= end) {
      const cc = ascii(u8, i, i + 4);
      const size = dv.getUint32(i + 4, true);
      const next = i + 8 + size + (size & 1);
      if (i + 8 + size > u8.length) throw fail("This WebP is damaged: a chunk runs past the end of the file.", "E-IMAGE-CORRUPT");
      let drop = null;
      if (cc === "EXIF") { drop = "EXIF"; const body = u8.subarray(i + 8, i + 8 + size); exif = readExif(startsWith(body, "Exif\0") ? body.subarray(6) : body); }
      else if (cc === "XMP ") drop = "XMP";
      else if (cc === "C2PA") drop = "Content credentials";
      else if (cc === "ICCP" && !keepIcc) drop = "Colour profile";
      if (drop) found.push(drop); else chunks.push(u8.slice(i, Math.min(next, u8.length)));
      i = next;
    }
    const vp8x = chunks.find((c) => ascii(c, 0, 4) === "VP8X");
    if (vp8x) {
      if (found.includes("EXIF")) vp8x[8] &= ~0x08;
      if (found.includes("XMP")) vp8x[8] &= ~0x04;
      if (found.includes("Colour profile")) vp8x[8] &= ~0x20;
    }
    const body = concatBytes(chunks);
    const out = new Uint8Array(12 + body.length);
    out.set(u8.subarray(0, 12));
    new DataView(out.buffer).setUint32(4, 4 + body.length, true);
    out.set(body, 12);
    return { bytes: out, found, exif };
  }

  function concatBytes(parts) {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  /* ------------------------------------------------ generated samples (never the user's files) */
  const canvasFile = (c, name, mime, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(new File([b], name, { type: mime })) : rej(new Error("encode failed"))), mime, q));
  function drawSamplePhoto(g, W, H) {
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#2a5b8c"); sky.addColorStop(0.55, "#f0b27a"); sky.addColorStop(1, "#5d4037");
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = "#fbe7a1"; g.beginPath(); g.arc(W * 0.72, H * 0.42, H * 0.12, 0, Math.PI * 2); g.fill();
    const hill = (y, col, amp, f) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= W; x += W / 60) g.lineTo(x, y + Math.sin(x * f) * amp); g.lineTo(W, H); g.fill(); };
    hill(H * 0.62, "#3e5641", H * 0.05, 0.011);
    hill(H * 0.74, "#26372a", H * 0.04, 0.017);
    // Fine texture so lossy encoders have something real to compress.
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let k = 0; k < 1400; k++) { g.fillStyle = `rgba(255,255,255,${rnd() * 0.08})`; g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 3, 2 + rnd() * 3); }
    g.fillStyle = "#ffffff"; g.font = `600 ${Math.round(H * 0.07)}px -apple-system, "Segoe UI", sans-serif`;
    g.fillText("Oxibench sample", W * 0.06, H * 0.16);
  }
  function makeSampleImageFile(type = "image/jpeg") {
    const c = document.createElement("canvas");
    c.width = 1200; c.height = 800;
    drawSamplePhoto(c.getContext("2d"), 1200, 800);
    return canvasFile(c, type === "image/png" ? "sample-photo.png" : "sample-photo.jpg", type, 0.95);
  }
  /** A small HEIC made with Apple's encoder (browsers cannot write HEIC), shipped beside the decoder. */
  async function makeHeicSampleFile() {
    const r = await fetch(new URL("editors/sample-photo.heic", document.baseURI));
    if (!r.ok) throw fail("The sample photo could not be loaded.", "E-SITE-OFFLINE");
    return new File([await r.blob()], "IMG_0001.heic", { type: "image/heic" });
  }
  /** A JPEG with real EXIF (camera, date, GPS) so the metadata stripper has something to find. */
  async function makeExifSampleFile() {
    const base = new Uint8Array(await (await makeSampleImageFile("image/jpeg")).arrayBuffer());
    const enc = (s) => [...new TextEncoder().encode(`${s}\0`)];
    const entries0 = [[0x10f, 2, enc("Oxibench")], [0x110, 2, enc("Sample Cam 1")], [0x112, 3, [1, 0]], [0x131, 2, enc("oxibench sample")]];
    const gpsEntries = [[1, 2, enc("N")], [2, 5, rationals([37, 46, 29.64])], [3, 2, enc("W")], [4, 5, rationals([122, 25, 9.84])]];
    function rationals(vals) { const out = []; for (const v of vals) { const n = Math.round(v * 100); out.push(...u32le(n), ...u32le(100)); } return out; }
    function u32le(n) { return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }
    // Little-endian TIFF: header(8) | IFD0 | GPS IFD | data
    const ifdLen = (n) => 2 + n * 12 + 4;
    const ifd0Off = 8, gpsOff = ifd0Off + ifdLen(entries0.length + 1);
    let dataOff = gpsOff + ifdLen(gpsEntries.length);
    const data = [];
    const writeIfd = (list, extra) => {
      const all = list.concat(extra || []).sort((a, b) => a[0] - b[0]);
      const b = [all.length & 255, all.length >> 8];
      for (const [tag, type, val] of all) {
        const unit = { 2: 1, 3: 2, 4: 4, 5: 8 }[type];
        const cnt = val.length / unit;
        b.push(tag & 255, tag >> 8, type, 0, ...u32le(cnt));
        if (val.length <= 4) { const v = val.slice(); while (v.length < 4) v.push(0); b.push(...v); }
        else { b.push(...u32le(dataOff)); data.push(...val); dataOff += val.length; if (val.length & 1) { data.push(0); dataOff++; } }
      }
      b.push(0, 0, 0, 0);
      return b;
    };
    const ifd0 = writeIfd(entries0, [[0x8825, 4, u32le(gpsOff)]]);
    const gps = writeIfd(gpsEntries);
    const tiff = [0x49, 0x49, 42, 0, ...u32le(ifd0Off), ...ifd0, ...gps, ...data];
    const payload = [...new TextEncoder().encode("Exif"), 0, 0, ...tiff];
    const app1 = [0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
    const com = [0xff, 0xfe, 0, 2 + 17, ...new TextEncoder().encode("private comment!!")];
    const out = concatBytes([base.subarray(0, 2), new Uint8Array(app1), new Uint8Array(com), base.subarray(2)]);
    return new File([out], "sample-with-gps.jpg", { type: "image/jpeg" });
  }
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
    return canvasFile(c, "sample-logo.png", "image/png");
  }
  function makeSampleSvgFile() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160"><rect width="240" height="160" rx="18" fill="#1b1f29"/><circle cx="80" cy="80" r="44" fill="#e8622b"/><circle cx="80" cy="80" r="18" fill="#fff"/><path d="M140 118 170 42 200 118Z" fill="#5ad4a5"/><text x="120" y="148" font-family="sans-serif" font-size="14" fill="#fff" text-anchor="middle">oxibench</text></svg>`;
    return new File([svg], "sample-logo.svg", { type: "image/svg+xml" });
  }
  function makeScreenshotSampleFile() {
    const c = document.createElement("canvas");
    c.width = 960; c.height = 600;
    const g = c.getContext("2d");
    g.fillStyle = "#f6f7f9"; g.fillRect(0, 0, 960, 600);
    g.fillStyle = "#1b1f29"; g.fillRect(0, 0, 220, 600);
    g.fillStyle = "#e8622b"; g.fillRect(24, 28, 120, 14);
    for (let i = 0; i < 6; i++) { g.fillStyle = "#3a4050"; g.fillRect(24, 80 + i * 36, 150, 10); }
    g.fillStyle = "#1b1f29"; g.font = "600 30px -apple-system, sans-serif"; g.fillText("Dashboard", 260, 70);
    for (let i = 0; i < 3; i++) { g.fillStyle = "#ffffff"; g.fillRect(260 + i * 225, 100, 205, 120); g.fillStyle = "#5ad4a5"; g.fillRect(280 + i * 225, 180, 60 + i * 40, 12); }
    g.strokeStyle = "#e8622b"; g.lineWidth = 4; g.beginPath(); g.moveTo(270, 520);
    for (let x = 0; x <= 640; x += 40) g.lineTo(270 + x, 520 - Math.abs(Math.sin(x / 90)) * 200 - x / 8);
    g.stroke();
    return canvasFile(c, "sample-screenshot.png", "image/png");
  }

  /* ------------------------------------------------ image workbench: files → live preview → batch
   * One shape for every image tool: a drop box (several files where it makes sense), a live
   * before/after preview of the selected file with its exact output size, and one primary action
   * that runs the same settings over every file (progress, Cancel, Download all). */
  function imageBench(ctx, cfg) {
    const { el } = ctx;
    injectStyles();
    const rh = resultsHost(ctx);
    let files = [];
    let sel = 0;
    let src = null, srcFile = null;
    let beforeUrl = null, afterUrl = null;
    let disposed = false, running = false, dirty = false, timer = 0, stopBatch = false;
    let last = null;

    const beforeImg = el("img", { alt: "Original", decoding: "async" });
    const afterImg = el("img", { alt: "Result", decoding: "async" });
    const beforeCap = el("div", { class: "sx-preview__cap" });
    const afterCap = el("div", { class: "sx-preview__cap" });
    const badge = el("span", { class: "sx-save", hidden: true });
    const stopBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Cancel", hidden: true, onClick: () => { stopBatch = true; stopBtn.disabled = true; } });
    const afterCol = el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, afterImg), afterCap);
    const extra = el("div", { class: "mx-stack" });
    const outSec = ctx.output(cfg.outTitle || "Preview",
      el("div", { class: "sx-btns" }, badge, stopBtn),
      el("div", { class: "sx-previews mx-previews" },
        el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, beforeImg), beforeCap),
        afterCol),
      extra);
    outSec.hidden = true;
    const revoke = (u) => { if (u) URL.revokeObjectURL(u); };
    const closeSrc = () => { if (src) src.close(); src = null; srcFile = null; };
    ctx.onCleanup(() => {
      disposed = true;
      clearTimeout(timer);
      closeSrc();
      beforeImg.removeAttribute("src"); afterImg.removeAttribute("src");
      revoke(beforeUrl); revoke(afterUrl);
    });

    const take = (fs, replace) => {
      fs = (fs || []).filter(Boolean);
      if (!fs.length || disposed) return;
      if (cfg.multiple && !replace) { sel = files.length; files = files.concat(fs); } else { files = fs.slice(0, cfg.multiple ? fs.length : 1); sel = 0; }
      filesChanged();
    };
    const drop = ctx.fileDrop({ sample: cfg.sample, accept: cfg.accept || "image/*", multiple: Boolean(cfg.multiple), label: cfg.label, hint: cfg.hint, onFiles: (fs) => take(fs) });
    const list = fileList(ctx, {
      onPick: (i) => { if (i === sel) return; sel = i; list.draw(files, sel, true); loadSelected(); },
      onRemove: (i) => { files.splice(i, 1); if (sel >= files.length) sel = Math.max(0, files.length - 1); filesChanged(); },
      onClear: () => { files = []; sel = 0; filesChanged(); },
    });
    ctx.input(cfg.title || (cfg.multiple ? "Images" : "Image"), drop, ...list.nodes);

    const act = cfg.noAction ? null : ctx.action({ label: cfg.verb, run: runAll });
    const syncAct = () => {
      if (!act) return;
      act.setDisabled(!files.length);
      act.setLabel(files.length > 1 ? `${cfg.verb} ${files.length} images` : cfg.verb);
    };

    function filesChanged() {
      rh.clear();
      drop.classList.toggle("is-loaded", files.length > 0);
      list.draw(files, sel, true);
      syncAct();
      loadSelected();
    }

    function clearAfter() {
      afterImg.removeAttribute("src");
      revoke(afterUrl); afterUrl = null;
      afterCap.textContent = "";
      badge.hidden = true;
      extra.textContent = "";
    }

    function loadSelected() {
      const file = files[sel];
      ctx.status(null);
      last = null;
      clearAfter();
      revoke(beforeUrl); beforeUrl = null;
      if (!file) { closeSrc(); outSec.hidden = true; beforeImg.removeAttribute("src"); return; }
      outSec.hidden = false;
      beforeUrl = URL.createObjectURL(file);
      beforeImg.src = beforeUrl;
      beforeCap.textContent = `${file.name} · ${ctx.fmtBytes(file.size)}`;
      schedule(0);
    }

    async function getSrc(file) {
      if (srcFile === file && src) return src;
      closeSrc();
      const s = await decodeImage(file);
      if (disposed || files[sel] !== file) { s.close(); throw fail("Stopped.", CANCELLED); }
      src = s; srcFile = file;
      beforeCap.textContent = `${s.w} × ${s.h} · ${ctx.fmtBytes(file.size)}`;
      if (cfg.onSource) cfg.onSource(s, file);
      return s;
    }

    function schedule(delay = 140) { clearTimeout(timer); timer = setTimeout(pump, delay); }
    async function pump() {
      if (running) { dirty = true; return; }
      running = true;
      try { do { dirty = false; await renderPreview(); } while (dirty && !disposed); } finally { running = false; }
    }
    async function renderPreview() {
      const file = files[sel];
      if (!file || disposed) return;
      const key = cfg.key ? cfg.key() : "";
      if (last && last.file === file && last.key === key) return;
      try {
        const s = await getSrc(file);
        const out = await cfg.render(file, s, () => dirty || disposed);
        if (disposed || dirty || files[sel] !== file) return;
        last = { file, key, out };
        showOut(file, out);
      } catch (e) {
        if (isCancel(e) || disposed) return;
        last = null;
        clearAfter();
        afterCol.hidden = false;
        outSec.hidden = !src; // not an image at all: no empty Original and Result boxes
        ctx.status("err", errText(e), { code: e.code || "E-IMAGE" });
      }
    }

    function showOut(file, out) {
      ctx.status(null);
      outSec.hidden = false;
      extra.textContent = "";
      if (out.extra) extra.append(out.extra);
      if (out.note) extra.append(el("p", { class: "mx-sub", text: out.note }));
      if (!out.blob) { afterCol.hidden = true; badge.hidden = true; return; }
      afterCol.hidden = false;
      revoke(afterUrl);
      afterUrl = URL.createObjectURL(out.blob);
      afterImg.src = afterUrl;
      const size = out.blob.size;
      afterCap.textContent = out.cap || `${out.w} × ${out.h} · ${ctx.fmtBytes(size)}`;
      afterCap.title = `${size.toLocaleString()} bytes`;
      const pct = file.size ? Math.round(((size - file.size) / file.size) * 100) : 0;
      // Only tools whose job is a smaller file show the before → after badge (a framed screenshot is meant to grow).
      badge.hidden = !cfg.sizeGoal;
      badge.className = `sx-save${size > file.size ? " sx-save--up" : ""}`;
      const diff = size - file.size;
      badge.textContent = `${ctx.fmtBytes(file.size)} → ${ctx.fmtBytes(size)} (${diff < 0 ? `${Math.abs(pct)}% smaller` : diff > 0 ? `${pct}% larger` : "same size"})`;
      badge.title = diff < 0 ? `Saves ${(-diff).toLocaleString()} bytes` : diff > 0 ? `${diff.toLocaleString()} bytes larger` : "Same size";
      badge.dataset.before = String(file.size);
      badge.dataset.after = String(size);
    }

    async function runAll() {
      if (!files.length) throw fail("Add an image first.", "E-IMAGE-NONE");
      const key = cfg.key ? cfg.key() : "";
      const queue = files.slice();
      const outs = [];
      const errs = [];
      stopBatch = false;
      stopBtn.hidden = queue.length < 2;
      stopBtn.disabled = false;
      try {
        for (let i = 0; i < queue.length; i++) {
          if (stopBatch || disposed) break;
          const f = queue[i];
          act.setProgress(i / queue.length);
          if (queue.length > 1) ctx.status("busy", `${cfg.ing || "Working on"} ${i + 1} of ${queue.length}: ${f.name}`, { progress: i / queue.length });
          try {
            let out;
            if (last && last.file === f && last.key === key) out = last.out;
            else {
              const s = await decodeImage(f);
              try { out = await cfg.render(f, s, () => stopBatch || disposed); } finally { s.close(); }
            }
            if (out.blob) outs.push({ name: out.name, blob: out.blob, before: f.size, note: out.note || null });
          } catch (e) {
            if (isCancel(e)) break;
            errs.push({ f, e });
          }
          await tick();
        }
      } finally {
        stopBtn.hidden = true;
        act.setProgress(null);
      }
      if (disposed) return;
      if (!outs.length) {
        if (stopBatch) { ctx.status("warn", "Stopped. Nothing was processed."); return; }
        const first = errs[0];
        if (first && queue.length > 1) throw fail(`${first.f.name}: ${errText(first.e)}`, first.e.code);
        throw first ? first.e : fail("Nothing to process.", "E-IMAGE-NONE");
      }
      const seen = new Map();
      for (const o of outs) {
        const k = o.name.toLowerCase();
        const n = seen.get(k) || 0;
        seen.set(k, n + 1);
        if (n) o.name = o.name.replace(/(\.[^.]+)?$/, (ext) => ` (${n + 1})${ext}`);
      }
      rh.show(outs, { zipName: `${cfg.zipName || "images"}.zip`, sizeGoal: Boolean(cfg.sizeGoal) });
      if (stopBatch) ctx.status("warn", `Stopped after ${outs.length} of ${queue.length} images.`);
      else if (errs.length) ctx.status("warn", `${errs.length} of ${queue.length} could not be processed. ${errs[0].f.name}: ${errText(errs[0].e)}`, { code: errs[0].e.code });
      else if (queue.length > 1) ctx.status("ok", `${outs.length} images ready. Download all saves them as one ZIP.`);
    }

    syncAct();
    return {
      refresh() { rh.clear(); last = null; schedule(); },
      take,
      autoRun() { if (act) setTimeout(() => { if (!disposed && files.length) act.run(); }, 0); },
      get files() { return files; },
      get source() { return src; },
      beforeImg,
    };
  }

  /* ------------------------------------------------ IMAGE TOOLS */
  const IMAGE_MODES = {
    compress: { verb: "Compress", ing: "Compressing", multi: true, sizeGoal: true, zip: "compressed-images" },
    convert: { verb: "Convert", ing: "Converting", multi: true, sizeGoal: true, zip: "converted-images" },
    heic: { verb: "Convert", ing: "Converting", multi: true, zip: "converted-photos", accept: ".heic,.heif,image/heic,image/heif", label: "Drop iPhone photos (HEIC) here or click to pick",
      hint: "Needs Safari, or Chrome or Edge on a Mac or Windows PC.", sample: makeHeicSampleFile },
    resize: { verb: "Resize", ing: "Resizing", multi: true, zip: "resized-images" },
    crop: { verb: "Crop", ing: "Cropping", multi: true, zip: "cropped-images" },
    circle: { verb: "Make avatar", ing: "Cutting", multi: true, zip: "avatars" },
    rounded: { verb: "Round corners", ing: "Rounding", multi: true, zip: "rounded-images" },
    rotate: { verb: "Rotate", ing: "Rotating", multi: true, zip: "rotated-images" },
    filters: { verb: "Apply filter", ing: "Filtering", multi: true, zip: "filtered-images" },
    bgremove: { verb: "Remove background", ing: "Cutting out", multi: true, zip: "cutouts", sample: makeLogoSampleFile },
    screenshot: { verb: "Frame screenshot", ing: "Framing", multi: true, zip: "framed-screenshots", sample: makeScreenshotSampleFile },
    watermark: { verb: "Watermark", ing: "Watermarking", multi: true, zip: "watermarked-images" },
    pixelate: { verb: "Pixelate", ing: "Pixelating", multi: true, zip: "pixelated-images" },
    svgpng: { verb: "Render PNG", ing: "Rendering", multi: true, zip: "rendered-svgs", accept: ".svg,image/svg+xml", sample: makeSampleSvgFile, label: "Drop SVG files here or click to pick", hint: "Scripts and external links in the SVG never run." },
    ico: { verb: "Make icon", ing: "Building", multi: true, zip: "icons", sample: makeLogoSampleFile },
    strip: { verb: "Remove metadata", ing: "Cleaning", multi: true, sizeGoal: true, zip: "clean-images", sample: makeExifSampleFile, accept: "image/*", hint: "JPEG, PNG and WebP are cleaned without re-encoding." },
    palette: { live: true, outTitle: "Colours" },
    base64: { live: true, outTitle: "Data URI" },
  };

  E.image = function runImage(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "compress";
    if (mode === "vectorize") return runVectorize(mount, ctx);
    const M = IMAGE_MODES[mode] || IMAGE_MODES.compress;
    const { el } = ctx;
    injectStyles();
    let bench = null;
    const changed = () => { if (bench) bench.refresh(); };
    const P = (key, node, def) => remember(ctx, key, node, def);
    const sel = (opts) => el("select", {}, ...opts.map(([v, t]) => el("option", { value: v, text: t })));
    const range = (min, max, value, step) => el("input", { type: "range", min: String(min), max: String(max), value: String(value), step: step ? String(step) : null });
    const num = (min, max) => el("input", { type: "number", class: "mx-num", min: String(min), max: String(max), inputmode: "numeric" });
    const check = (key, text, def) => { const cb = P(key, el("input", { type: "checkbox", checked: def }), def); return { cb, node: el("label", { class: "sx-check" }, cb, text) }; };
    const outOf = (input, fmt) => { const o = el("output", { text: fmt(input.value) }); input.addEventListener("input", () => { o.textContent = fmt(input.value); }); return o; };
    const optsBox = el("div", { class: "mx-stack" });
    const add = (...nodes) => optsBox.append(...nodes.filter(Boolean));

    /* --- output format & quality (most modes) */
    const FMT_LISTS = {
      compress: [["smart", "Auto (best for each file)"], ["image/jpeg", "JPEG (.jpg)"], ["image/webp", "WebP (.webp)"], ["image/png", "PNG (lossless)"]],
      convert: [["image/jpeg", "JPEG (.jpg)"], ["image/png", "PNG (.png)"], ["image/webp", "WebP (.webp)"], ["image/bmp", "BMP (.bmp)"], ["image/x-icon", "ICO (.ico, up to 256 px)"]],
      alpha: [["image/png", "PNG (keeps transparency)"], ["image/webp", "WebP (keeps transparency)"]],
      opaque: [["image/png", "PNG"], ["image/jpeg", "JPEG"], ["image/webp", "WebP"]],
      opaque3: [["image/jpeg", "JPEG (.jpg, works everywhere)"], ["image/png", "PNG (lossless, larger)"], ["image/webp", "WebP (smallest)"]],
      keep: [["keep", "Same as the original"], ["image/jpeg", "JPEG"], ["image/png", "PNG"], ["image/webp", "WebP"]],
    };
    const fmtList = mode === "compress" ? "compress" : mode === "convert" ? "convert" : mode === "heic" ? "opaque3" : ["circle", "rounded", "bgremove"].includes(mode) ? "alpha"
      : ["screenshot", "svgpng"].includes(mode) ? "opaque" : ["strip", "ico", "palette", "base64"].includes(mode) ? null : "keep";
    const fmtSel = fmtList ? P("format", sel(FMT_LISTS[fmtList]), FMT_LISTS[fmtList][0][0]) : null;
    const qIn = P("quality", range(10, 100, mode === "compress" ? 75 : 90), mode === "compress" ? 75 : 90);
    const qField = fieldOf(el, "Quality", qIn, outOf(qIn, (v) => `${v}%`));
    const resolveMime = (srcType) => {
      const v = fmtSel ? fmtSel.value : "image/png";
      if (v === "smart") return srcType === "image/jpeg" ? "image/jpeg" : "image/webp";
      if (v === "keep") return ["image/jpeg", "image/png", "image/webp", "image/bmp"].includes(srcType) ? srcType : "image/png";
      return v;
    };
    let fillIn = null, fillField = null, icoSel = null, icoField = null, svgW = null;
    const syncQuality = () => {
      qField.hidden = !fmtSel || ["image/png", "image/bmp", "image/x-icon"].includes(fmtSel.value);
      if (fillField) fillField.hidden = !["image/jpeg", "image/bmp", "smart"].includes(fmtSel.value);
      if (icoField) icoField.hidden = fmtSel.value !== "image/x-icon";
    };
    if (mode === "convert" || mode === "compress" || mode === "heic") {
      if (mode !== "heic") {
        fillIn = P("fill", el("input", { type: "color", value: "#ffffff", "data-opt": "fill" }), "#ffffff");
        fillField = fieldOf(el, "Colour behind transparent areas", el("span", { class: "mx-color" }, fillIn));
      }
      if (mode === "convert") {
        icoSel = P("icoSize", sel([["0", "Original, up to 256 px"], ["256", "256 px"], ["128", "128 px"], ["64", "64 px"], ["48", "48 px"], ["32", "32 px"], ["16", "16 px"]]), "0");
        icoSel.dataset.opt = "icoSize";
        icoField = fieldOf(el, "Icon size", icoSel);
      }
    }

    /* --- per-mode controls */
    let maxSel, keepCb, byPx, wIn, hIn, lockCb, pctIn, anchor = ctx.prefs("anchor", "w");
    let ratioSel, zoomIn, posX, posY, sizeSel, radIn, angle, flipH, flipV, filterSel, target, pickIn, tolIn, softIn, edgeCb;
    let bgSel, padIn, barCb, wmText, wmPlace, wmOpacity, pixIn, scaleSeg, svgBg, icoBoxes, keepIcc, palCount;
    let goalSel = null, goalKb = null, syncGoal = () => {};
    let presetSel, fitSel, padSel, noUpCb;
    let cropRead = null, syncCrop = () => {}, cropBox = null, freeRect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    let wmColor, wmKind, wmPos = "br", wmSize, wmAngle, wmLogo = null, wmLogoSrc = null, wmLogoSize = null, wmLogoSeq = 0, syncWm = () => {};

    if (mode === "compress") {
      maxSel = P("max", sel([["0", "Keep the size"], ["3840", "Fit in 3840 px (4K)"], ["2560", "Fit in 2560 px"], ["1920", "Fit in 1920 px (Full HD)"], ["1280", "Fit in 1280 px"], ["1024", "Fit in 1024 px"]]), "0");
      keepCb = check("keepSmaller", "Keep the original when it is already smaller", true);
      goalSel = P("goal", sel([["", "Off: I pick the quality"], ["50", "Under 50 KB"], ["100", "Under 100 KB"], ["200", "Under 200 KB"], ["500", "Under 500 KB"], ["1000", "Under 1 MB"], ["2000", "Under 2 MB"], ["custom", "Custom size…"]]), "");
      goalSel.dataset.opt = "goal";
      goalKb = P("goalKb", el("input", { type: "number", class: "mx-num", min: "5", max: "100000", step: "1", inputmode: "numeric", value: "300", "data-opt": "goalKb" }), "300");
      const goalKbField = fieldOf(el, "Largest file size (KB)", goalKb);
      syncGoal = () => { goalKbField.hidden = goalSel.value !== "custom"; if (goalSel.value) qField.hidden = true; };
      goalSel.addEventListener("change", () => { syncQuality(); syncGoal(); });
      const fmtHint = el("p", { class: "mx-sub mx-hint", text: "" });
      const syncFmtHint = () => { fmtHint.textContent = fmtSel.value === "smart" ? "JPEG photos stay JPEG; PNG and other images become WebP, which keeps transparency." : ""; fmtHint.hidden = !fmtHint.textContent; };
      fmtSel.addEventListener("change", syncFmtHint); syncFmtHint();
      add(fieldOf(el, "Format", fmtSel), fmtHint, fieldOf(el, "File size goal", goalSel), goalKbField, qField, fillField, fieldOf(el, "Largest side", maxSel), keepCb.node);
    } else if (mode === "heic") {
      add(fieldOf(el, "Convert to", fmtSel), qField);
    } else if (mode === "convert") {
      add(fieldOf(el, "Convert to", fmtSel), qField, fillField, icoField,
        el("p", { class: "mx-sub" }, "Need TIFF, GIF, QOI or AVIF? ",
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Convert anything", onClick: () => ctx.openTool("convert-any", bench && bench.files.length ? bench.files : null) })));
    } else if (mode === "resize") {
      byPx = segOf(ctx, "by", [["px", "Pixels"], ["pct", "Percent"]], "px", () => { syncResize(); changed(); });
      wIn = P("w", num(1, 32767), ""); hIn = P("h", num(1, 32767), "");
      wIn.placeholder = "Width"; hIn.placeholder = "Height";
      lockCb = check("lock", "Keep the aspect ratio", true);
      pctIn = P("pct", range(5, 400, 50, 5), 50);
      presetSel = sel([["", "Custom size"], ["1080x1080", "Instagram post · 1080 × 1080"], ["1080x1350", "Instagram portrait · 1080 × 1350"], ["1080x1920", "Story, Reel, TikTok · 1080 × 1920"],
        ["1280x720", "YouTube thumbnail · 1280 × 720"], ["1600x900", "X post · 1600 × 900"], ["1200x630", "Link preview · 1200 × 630"], ["1584x396", "LinkedIn banner · 1584 × 396"],
        ["1920x1080", "Full HD · 1920 × 1080"], ["3840x2160", "4K UHD · 3840 × 2160"], ["512x512", "App icon · 512 × 512"]]);
      presetSel.dataset.opt = "preset";
      fitSel = P("fit", sel([["cover", "Fill the box (crop the edges)"], ["contain", "Fit inside (add a border)"], ["stretch", "Stretch to the box"]]), "cover");
      fitSel.dataset.opt = "fit";
      padSel = P("pad", sel([["blur", "Blurred copy of the photo"], ["#ffffff", "White"], ["#000000", "Black"], ["none", "Transparent (PNG, WebP)"]]), "blur");
      padSel.dataset.opt = "pad";
      noUpCb = check("noUp", "Never make an image larger", false);
      const pxRow = el("div", { class: "sx-row" }, fieldOf(el, "Width (px)", wIn), fieldOf(el, "Height (px)", hIn));
      const pctField = fieldOf(el, "Scale", pctIn, outOf(pctIn, (v) => `${v}%`));
      const presetField = fieldOf(el, "Size preset", presetSel);
      const fitField = fieldOf(el, "Fit to the box", fitSel);
      const padField = fieldOf(el, "Border", padSel);
      var syncResize = () => { // eslint-disable-line no-var
        const px = byPx.get() === "px";
        pxRow.hidden = !px; lockCb.node.hidden = !px; pctField.hidden = px; presetField.hidden = !px;
        fitField.hidden = !px || lockCb.cb.checked; padField.hidden = fitField.hidden || fitSel.value !== "contain";
      };
      const ratioOf = () => { const s = bench && bench.source; return s ? s.w / s.h : 0; };
      wIn.addEventListener("input", () => { presetSel.value = ""; anchor.set("w"); const r = ratioOf(); if (lockCb.cb.checked && r && Number(wIn.value) > 0) hIn.value = String(Math.max(1, Math.round(Number(wIn.value) / r))); });
      hIn.addEventListener("input", () => { presetSel.value = ""; anchor.set("h"); const r = ratioOf(); if (lockCb.cb.checked && r && Number(hIn.value) > 0) wIn.value = String(Math.max(1, Math.round(Number(hIn.value) * r))); });
      // A preset is an exact box: the ratio unlocks so the picture fills (or fits) it.
      presetSel.addEventListener("change", () => {
        const m = /^(\d+)x(\d+)$/.exec(presetSel.value);
        if (!m) return;
        wIn.value = m[1]; hIn.value = m[2];
        if (lockCb.cb.checked) { lockCb.cb.checked = false; lockCb.cb.dispatchEvent(new Event("change", { bubbles: true })); }
        syncResize();
      });
      lockCb.cb.addEventListener("change", syncResize);
      fitSel.addEventListener("change", syncResize);
      syncResize();
      add(groupOf(el, "Resize by", byPx.node), presetField, pxRow, lockCb.node, fitField, padField, pctField, noUpCb.node, fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "crop") {
      ratioSel = P("ratio", sel([["1", "1:1 Square"], ["free", "Free (drag any shape)"], ["1.3333", "4:3"], ["1.5", "3:2"], ["1.7778", "16:9"], ["0.8", "4:5 Portrait"], ["0.75", "3:4 Portrait"], ["0.5625", "9:16 Story"], ["2", "2:1 Banner"], ["orig", "Original ratio"]]), "1");
      ratioSel.dataset.opt = "ratio";
      zoomIn = P("zoom", range(100, 800, 100, 0.1), 100);
      posX = P("x", range(0, 100, 50, 0.1), 50);
      posY = P("y", range(0, 100, 50, 0.1), 50);
      cropRead = el("output", { class: "mx-sub", "data-opt": "cropRead" });
      const sliders = [fieldOf(el, "Zoom", zoomIn, outOf(zoomIn, (v) => `${Math.round(v)}%`)),
        fieldOf(el, "Horizontal position", posX, outOf(posX, (v) => `${Math.round(v)}%`)), fieldOf(el, "Vertical position", posY, outOf(posY, (v) => `${Math.round(v)}%`))];
      syncCrop = () => { for (const f of sliders) f.hidden = ratioSel.value === "free"; };
      ratioSel.addEventListener("change", () => { syncCrop(); if (cropBox) cropBox.draw(); });
      syncCrop();
      add(fieldOf(el, "Aspect ratio", ratioSel), ...sliders,
        el("p", { class: "mx-sub", text: "Drag the box on the picture to move it, or its corners to resize it. Arrow keys nudge it." }), cropRead,
        fieldOf(el, "Format", fmtSel), qField,
        el("p", { class: "mx-sub" }, "Straighten, rotate or edit more? ",
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Open the image editor", onClick: () => ctx.openTool("image-editor", bench && bench.files.length ? [bench.files[0]] : null) })));
    } else if (mode === "circle") {
      sizeSel = P("size", sel([["0", "Original size"], ["1024", "1024 × 1024"], ["512", "512 × 512"], ["256", "256 × 256"], ["128", "128 × 128"]]), "512");
      add(fieldOf(el, "Size", sizeSel), fieldOf(el, "Format", fmtSel));
    } else if (mode === "rounded") {
      radIn = P("radius", range(0, 50, 8), 8);
      add(fieldOf(el, "Corner radius", radIn, outOf(radIn, (v) => `${v}% of the short side`)), fieldOf(el, "Format", fmtSel));
    } else if (mode === "rotate") {
      angle = segOf(ctx, "angle", [["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]], "90", changed);
      flipH = check("flipH", "Mirror left to right", false);
      flipV = check("flipV", "Flip upside down", false);
      add(groupOf(el, "Rotate clockwise", angle.node), flipH.node, flipV.node, fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "filters") {
      filterSel = P("filter", sel([["grayscale(100%)", "Black and white"], ["sepia(90%)", "Sepia"], ["invert(100%)", "Invert colours"], ["blur(4px)", "Soft blur"], ["brightness(125%)", "Brighter"], ["brightness(78%)", "Darker"], ["contrast(140%)", "More contrast"], ["contrast(135%) saturate(125%)", "Vivid"], ["brightness(115%) contrast(92%)", "Warm matte"], ["hue-rotate(180deg)", "Hue shift 180°"], ["duotone", "Duotone (navy to copper)"]]), "grayscale(100%)");
      add(fieldOf(el, "Filter", filterSel), fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "bgremove") {
      pickIn = P("pick", el("input", { type: "color", value: "#ffffff" }), "#ffffff");
      const pickField = fieldOf(el, "Background colour", el("span", { class: "mx-color" }, pickIn));
      target = segOf(ctx, "target", [["corner", "Auto"], ["white", "White"], ["pick", "Pick"]], "corner", (v) => { pickField.hidden = v !== "pick"; changed(); });
      pickField.hidden = target.get() !== "pick";
      tolIn = P("tol", range(5, 120, 42), 42);
      softIn = P("soft", range(0, 40, 16), 16);
      edgeCb = check("edge", "Only the background touching the edges", true);
      add(groupOf(el, "Colour to remove", target.node), pickField, fieldOf(el, "Tolerance", tolIn, outOf(tolIn, String)), fieldOf(el, "Soft edge", softIn, outOf(softIn, String)), edgeCb.node, fieldOf(el, "Format", fmtSel),
        el("p", { class: "mx-sub", text: "Removes one solid colour. For people, pets and objects, use Lift Subject." }));
    } else if (mode === "screenshot") {
      bgSel = P("backdrop", sel([["#e8622b,#1b1f29", "Copper"], ["#3b82f6,#1e1b4b", "Midnight"], ["#10b981,#0f172a", "Emerald"], ["#ec4899,#6366f1", "Sunset"], ["#f4f4f5,#d4d4d8", "Light grey"]]), "#e8622b,#1b1f29");
      padIn = P("pad", range(16, 160, 56, 4), 56);
      barCb = check("bar", "Window title bar", true);
      add(fieldOf(el, "Backdrop", bgSel), fieldOf(el, "Padding", padIn, outOf(padIn, (v) => `${v}\u202Fpx`)), barCb.node, fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "watermark") {
      wmText = P("text", el("input", { type: "text", value: "© Oxibench", maxlength: "120", "data-opt": "wmText" }), "© Oxibench");
      const textField = fieldOf(el, "Text", wmText);
      wmColor = P("color", el("input", { type: "color", value: "#ffffff", "data-opt": "wmColor" }), "#ffffff");
      const colorField = fieldOf(el, "Colour", el("span", { class: "mx-color" }, wmColor));
      // A picture mark (a logo): read once, kept as a bitmap for the preview and every file.
      const logoIn = el("input", { type: "file", accept: "image/png,image/webp,image/jpeg,image/svg+xml,image/gif", hidden: true, "data-opt": "wmLogo" });
      const logoName = el("span", { text: "No picture yet" });
      logoIn.addEventListener("change", async () => {
        const f = logoIn.files && logoIn.files[0];
        logoIn.value = "";
        if (!f) return;
        try {
          const src = await decodeImage(f);
          if (wmLogoSrc) wmLogoSrc.close();
          wmLogoSrc = src; wmLogo = src.draw; wmLogoSize = [src.w, src.h]; wmLogoSeq++;
          logoName.textContent = `${f.name} · ${src.w} × ${src.h}`;
          changed();
        } catch (e) { ctx.toast(e && e.message ? e.message : "That picture could not be read.", "err"); }
      });
      ctx.onCleanup(() => { if (wmLogoSrc) wmLogoSrc.close(); });
      const logoField = el("div", { class: "sx-field" }, el("span", { text: "Picture" }),
        el("div", { class: "mx-logo" }, el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Choose picture…", onClick: () => logoIn.click() }), logoName, logoIn),
        el("p", { class: "mx-sub", text: "A PNG or SVG logo with a transparent background works best." }));
      wmKind = segOf(ctx, "kind", [["text", "Text"], ["logo", "Picture"]], "text", () => { syncWm(); changed(); });
      // "corner" was the old third choice: it is the bottom-right position now.
      if (ctx.prefs("place", "center").get() === "corner") { ctx.prefs("place", "center").set("pos"); ctx.prefs("pos", "br").set("br"); }
      wmPlace = segOf(ctx, "place", [["center", "Centre"], ["tile", "Tiled"], ["pos", "Position"]], "center", () => { syncWm(); changed(); });
      const posPref = ctx.prefs("pos", "br");
      const POS = ["tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"];
      const POS_NAME = { tl: "Top left", tc: "Top", tr: "Top right", ml: "Left", mc: "Middle", mr: "Right", bl: "Bottom left", bc: "Bottom", br: "Bottom right" };
      wmPos = POS.includes(posPref.get()) ? posPref.get() : "br";
      const posBtns = POS.map((k) => el("button", { type: "button", "aria-label": POS_NAME[k], title: POS_NAME[k], "aria-pressed": String(k === wmPos), "data-pos": k,
        onClick: () => { wmPos = k; posPref.set(k); posBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pos === k))); changed(); } }));
      const posField = groupOf(el, "Position", el("div", { class: "mx-grid9" }, ...posBtns));
      wmSize = P("size", range(0, 40, 0, 1), 0);
      wmSize.dataset.opt = "wmSize";
      wmAngle = P("angle", sel([["auto", "Auto"], ["0", "Level (0°)"], ["-30", "Rising 30°"], ["-45", "Rising 45°"], ["30", "Falling 30°"], ["45", "Falling 45°"], ["-90", "Upright (90°)"]]), "auto");
      wmOpacity = P("opacity", range(10, 100, 45, 5), 45);
      syncWm = () => {
        const logo = wmKind.get() === "logo";
        textField.hidden = logo; colorField.hidden = logo; logoField.hidden = !logo;
        posField.hidden = wmPlace.get() !== "pos";
      };
      syncWm();
      add(groupOf(el, "Mark", wmKind.node), textField, colorField, logoField, groupOf(el, "Placement", wmPlace.node), posField,
        fieldOf(el, "Size", wmSize, outOf(wmSize, (v) => (Number(v) ? `${v}%` : "Auto"))), fieldOf(el, "Angle", wmAngle),
        fieldOf(el, "Opacity", wmOpacity, outOf(wmOpacity, (v) => `${v}%`)), fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "pixelate") {
      pixIn = P("block", range(4, 64, 12), 12);
      add(fieldOf(el, "Block size", pixIn, outOf(pixIn, (v) => `${v}\u202Fpx`)), fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "svgpng") {
      scaleSeg = segOf(ctx, "scale", [["1", "1×"], ["2", "2×"], ["4", "4×"]], "2", changed);
      svgBg = segOf(ctx, "bg", [["none", "Transparent"], ["#ffffff", "White"]], "none", changed);
      svgW = el("input", { type: "number", class: "mx-num", min: "1", max: "16000", inputmode: "numeric", placeholder: "Auto", "data-opt": "svgWidth" });
      add(groupOf(el, "Scale", scaleSeg.node), fieldOf(el, "Or exact width (px)", svgW), groupOf(el, "Background", svgBg.node), fieldOf(el, "Format", fmtSel), qField);
    } else if (mode === "ico") {
      const saved = ctx.prefs("sizes", [16, 32, 48]);
      const chosen = new Set(Array.isArray(saved.get()) ? saved.get() : [16, 32, 48]);
      icoBoxes = [16, 24, 32, 48, 64, 128, 256].map((s) => {
        const cb = el("input", { type: "checkbox", checked: chosen.has(s), value: String(s) });
        cb.addEventListener("change", () => saved.set(icoBoxes.filter((b) => b.checked).map((b) => Number(b.value))));
        return cb;
      });
      add(groupOf(el, "Sizes in the icon", el("div", { class: "sx-row" }, ...icoBoxes.map((cb) => el("label", { class: "sx-check" }, cb, `${cb.value} px`)))));
    } else if (mode === "strip") {
      keepIcc = check("keepIcc", "Keep the colour profile (recommended)", true);
      add(keepIcc.node, el("p", { class: "mx-sub", text: "Removes camera, date, GPS location, captions, comments and hidden data. Pixels stay the same in JPEG, PNG and WebP." }));
    } else if (mode === "palette") {
      palCount = segOf(ctx, "count", [["5", "5"], ["8", "8"], ["12", "12"]], "8", changed);
      add(groupOf(el, "Colours", palCount.node));
    } else if (mode === "base64") {
      add(el("p", { class: "mx-sub", text: "Best for images under a few hundred KB: larger ones make very long strings." }));
    }
    if (fmtSel) fmtSel.addEventListener("change", () => { syncQuality(); syncGoal(); });
    syncQuality();
    syncGoal();
    optsBox.addEventListener("input", changed);
    optsBox.addEventListener("change", changed);
    ctx.options("Options", optsBox);

    /* --- rendering */
    async function drawScaled(s, tw, th) {
      const c = makeCanvas(tw, th);
      const g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      if (typeof ImageBitmap !== "undefined" && s.draw instanceof ImageBitmap && (tw < s.w || th < s.h)) {
        // Off-thread, high-quality downscale; fall back to drawImage where unsupported.
        try {
          const b = await createImageBitmap(s.draw, { resizeWidth: tw, resizeHeight: th, resizeQuality: "high" });
          g.drawImage(b, 0, 0);
          b.close();
          return c;
        } catch { /* fall through */ }
      }
      g.drawImage(s.draw, 0, 0, tw, th);
      return c;
    }

    function resizeTarget(s) {
      if (byPx.get() === "pct") {
        const k = Math.max(1, Number(pctIn.value) || 100) / 100;
        return [Math.max(1, Math.round(s.w * k)), Math.max(1, Math.round(s.h * k))];
      }
      const w = Math.round(Number(wIn.value)), h = Math.round(Number(hIn.value));
      if (lockCb.cb.checked) {
        if (anchor.get() === "h" && h > 0) return [Math.max(1, Math.round((h * s.w) / s.h)), h];
        if (w > 0) return [w, Math.max(1, Math.round((w * s.h) / s.w))];
        if (h > 0) return [Math.max(1, Math.round((h * s.w) / s.h)), h];
        return [s.w, s.h];
      }
      if (!(w > 0) && !(h > 0)) return [s.w, s.h];
      return [w > 0 ? w : s.w, h > 0 ? h : s.h];
    }

    /** The crop in source pixels: a ratio box (zoom and position sliders) or a free box. */
    function cropRect(s) {
      const W = s.w, H = s.h;
      if (ratioSel.value === "free") {
        const f = freeRect;
        const sw = Math.max(1, Math.round(f.w * W)), sh = Math.max(1, Math.round(f.h * H));
        return { sx: Math.min(W - sw, Math.round(f.x * W)), sy: Math.min(H - sh, Math.round(f.y * H)), sw, sh };
      }
      const target = ratioSel.value === "orig" ? W / H : Number(ratioSel.value) || 1;
      const zoom = Math.max(1, Number(zoomIn.value) / 100 || 1);
      let sw = W, sh = H;
      if (W / H > target) sw = H * target; else sh = W / target;
      sw /= zoom; sh /= zoom;
      return { sx: (W - sw) * (Number(posX.value) / 100), sy: (H - sh) * (Number(posY.value) / 100), sw, sh };
    }
    /** The crop box drawn over the original: drag to move, corners to resize, arrows to nudge.
     *  It writes back into the sliders (or the free box), so the preview and every file use it. */
    function makeCropBox(img) {
      const host = img.parentElement;
      host.classList.add("mx-crophost");
      const rect = el("div", { class: "mx-crop", tabindex: "0", role: "group", "aria-label": "Crop box. Drag to move; arrow keys nudge it, Shift for bigger steps." },
        ...["nw", "ne", "sw", "se"].map((k) => el("span", { class: `mx-crop__h mx-crop__h--${k}`, "data-h": k })));
      host.append(rect);
      let drag = null;
      const src = () => bench && bench.source;
      const scale = () => { const s0 = src(); return s0 && img.offsetWidth ? s0.w / img.offsetWidth : 0; };
      function draw() {
        const s0 = src();
        if (!s0 || !img.offsetWidth || !img.getAttribute("src")) { rect.hidden = true; return; }
        const r = cropRect(s0), k = 1 / scale();
        rect.hidden = false;
        Object.assign(rect.style, { left: `${img.offsetLeft + r.sx * k}px`, top: `${img.offsetTop + r.sy * k}px`, width: `${r.sw * k}px`, height: `${r.sh * k}px` });
        if (cropRead) cropRead.textContent = `Crop: ${Math.round(r.sw)} × ${Math.round(r.sh)} px, from ${Math.round(r.sx)}, ${Math.round(r.sy)}`;
      }
      const setSlider = (input, v) => { input.value = String(Math.round(v * 10) / 10); input.dispatchEvent(new Event("input", { bubbles: false })); };
      /** Store a source-pixel box back into the controls. */
      function store(b, s0) {
        if (ratioSel.value === "free") {
          freeRect = { x: b.sx / s0.w, y: b.sy / s0.h, w: b.sw / s0.w, h: b.sh / s0.h };
        } else {
          const base = (() => { const target = ratioSel.value === "orig" ? s0.w / s0.h : Number(ratioSel.value) || 1; return s0.w / s0.h > target ? s0.h * target : s0.w; })();
          setSlider(zoomIn, Math.min(800, Math.max(100, (base / b.sw) * 100)));
          const r = cropRect(s0);
          setSlider(posX, s0.w - r.sw > 0.5 ? (Math.min(Math.max(0, b.sx), s0.w - r.sw) / (s0.w - r.sw)) * 100 : 50);
          setSlider(posY, s0.h - r.sh > 0.5 ? (Math.min(Math.max(0, b.sy), s0.h - r.sh) / (s0.h - r.sh)) * 100 : 50);
        }
        draw();
      }
      rect.addEventListener("pointerdown", (e) => {
        const s0 = src();
        if (!s0 || e.button > 0) return;
        e.preventDefault();
        rect.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, h: e.target.dataset.h || null, x: e.clientX, y: e.clientY, r: cropRect(s0), s0, k: scale() };
        rect.classList.add("is-drag");
      });
      rect.addEventListener("pointermove", (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const { r, s0, k } = drag;
        const dx = (e.clientX - drag.x) * k, dy = (e.clientY - drag.y) * k;
        const W = s0.w, H = s0.h, min = Math.max(8, Math.min(W, H) / 50);
        if (!drag.h) { store({ sx: Math.min(W - r.sw, Math.max(0, r.sx + dx)), sy: Math.min(H - r.sh, Math.max(0, r.sy + dy)), sw: r.sw, sh: r.sh }, s0); return; }
        // Resize from a corner: the opposite corner stays put.
        const west = drag.h.includes("w"), north = drag.h.includes("n");
        const ax = west ? r.sx + r.sw : r.sx, ay = north ? r.sy + r.sh : r.sy;
        let px = Math.min(W, Math.max(0, (west ? r.sx : r.sx + r.sw) + dx)), py = Math.min(H, Math.max(0, (north ? r.sy : r.sy + r.sh) + dy));
        let w = Math.max(min, Math.abs(px - ax)), h = Math.max(min, Math.abs(py - ay));
        if (ratioSel.value !== "free") {
          const ratio = r.sw / r.sh;
          if (w / h > ratio) w = h * ratio; else h = w / ratio;
          const maxW = west ? ax : W - ax, maxH = north ? ay : H - ay;
          const f = Math.min(1, maxW / w, maxH / h); w *= f; h *= f;
        }
        store({ sx: west ? ax - w : ax, sy: north ? ay - h : ay, sw: w, sh: h }, s0);
      });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        drag = null; rect.classList.remove("is-drag");
        for (const i of [zoomIn, posX, posY]) i.dispatchEvent(new Event("change", { bubbles: false })); // remembered
        changed();
      };
      rect.addEventListener("pointerup", end);
      rect.addEventListener("pointercancel", end);
      rect.addEventListener("keydown", (e) => {
        const s0 = src();
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!s0 || !d) return;
        e.preventDefault();
        const r = cropRect(s0), step = Math.max(1, Math.round(Math.min(s0.w, s0.h) * (e.shiftKey ? 0.1 : 0.01)));
        store({ sx: Math.min(s0.w - r.sw, Math.max(0, r.sx + d[0] * step)), sy: Math.min(s0.h - r.sh, Math.max(0, r.sy + d[1] * step)), sw: r.sw, sh: r.sh }, s0);
        changed();
      });
      img.addEventListener("load", () => requestAnimationFrame(draw));
      const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw()) : null;
      if (ro) ro.observe(host);
      ctx.onCleanup(() => { if (ro) ro.disconnect(); });
      return { draw };
    }

    /** Resize: proportional, stretched, or into an exact box (fill = crop, fit = border). */
    async function drawResize(s) {
      let [tw, th] = resizeTarget(s);
      const box = byPx.get() === "px" && !lockCb.cb.checked && Number(wIn.value) > 0 && Number(hIn.value) > 0 && fitSel.value !== "stretch";
      const noUp = noUpCb.cb.checked;
      if (!box) {
        if (noUp && (tw > s.w || th > s.h)) { const k = Math.min(s.w / tw, s.h / th); tw = Math.max(1, Math.round(tw * k)); th = Math.max(1, Math.round(th * k)); }
        return drawScaled(s, tw, th);
      }
      let k = fitSel.value === "cover" ? Math.max(tw / s.w, th / s.h) : Math.min(tw / s.w, th / s.h);
      if (noUp) k = Math.min(1, k);
      const dw = Math.max(1, Math.round(s.w * k)), dh = Math.max(1, Math.round(s.h * k));
      const pic = await drawScaled(s, dw, dh);
      const c = makeCanvas(tw, th);
      const g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      if (dw < tw || dh < th) {
        const pad = padSel.value;
        if (pad === "blur") {
          // The same photo, filling the box, blurred and a little darker, behind the sharp copy.
          const kk = Math.max(tw / s.w, th / s.h);
          const bw = s.w * kk, bh = s.h * kk;
          const blurPx = Math.max(8, Math.round(Math.max(tw, th) / 40));
          const box = [(tw - bw) / 2 - blurPx, (th - bh) / 2 - blurPx, bw + blurPx * 2, bh + blurPx * 2];
          if (ctxFilterWorks) {
            g.filter = `blur(${blurPx}px) brightness(85%)`;
            g.drawImage(s.draw, ...box);
            g.filter = "none";
          } else {
            // No canvas filters (Safari): halve the photo until a pixel is about as wide as the blur, then double it back up.
            // Doubling step by step with smoothing gives a soft blur; one big jump would show squares.
            const steps = [];
            const mk = (w, h, src) => { const k = document.createElement("canvas"); k.width = Math.max(1, Math.round(w)); k.height = Math.max(1, Math.round(h)); const x = k.getContext("2d"); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, k.width, k.height); return k; };
            let q = mk(Math.min(box[2], 1024), Math.min(box[2], 1024) * box[3] / box[2], s.draw);
            const small = Math.max(4, Math.min(box[2], box[3]) / blurPx);
            while (Math.min(q.width, q.height) > small * 0.75) { steps.push([q.width, q.height]); const n = mk(q.width / 2, q.height / 2, q); freeCanvas(q); q = n; }
            while (steps.length) { const [w, h] = steps.pop(); const n = mk(w, h, q); freeCanvas(q); q = n; }
            g.drawImage(q, ...box);
            freeCanvas(q);
            g.fillStyle = "rgba(0,0,0,0.15)"; // the same 85 % brightness
            g.fillRect(0, 0, tw, th);
          }
        } else if (pad !== "none") { g.fillStyle = pad; g.fillRect(0, 0, tw, th); }
      }
      g.drawImage(pic, Math.round((tw - dw) / 2), Math.round((th - dh) / 2));
      freeCanvas(pic);
      return c;
    }

    // Asked of a fresh context, not by setting it: a browser without canvas filters (Safari) keeps any property it is given.
    const ctxFilterWorks = (() => { try { return typeof document.createElement("canvas").getContext("2d").filter === "string"; } catch { return false; } })();
    const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
    function pixelFilter(name) {
      const steps = [...name.matchAll(/(brightness|contrast|saturate)\((\d+)%\)/g)].map((m) => [m[1], Number(m[2]) / 100]);
      return (d) => {
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], gg = d[i + 1], b = d[i + 2];
          if (name.startsWith("grayscale")) { const y = 0.2126 * r + 0.7152 * gg + 0.0722 * b; d[i] = d[i + 1] = d[i + 2] = y; }
          else if (name.startsWith("sepia")) {
            const k = 0.9;
            d[i] = clamp8(r * (1 - 0.607 * k) + gg * 0.769 * k + b * 0.189 * k);
            d[i + 1] = clamp8(r * 0.349 * k + gg * (1 - 0.314 * k) + b * 0.168 * k);
            d[i + 2] = clamp8(r * 0.272 * k + gg * 0.534 * k + b * (1 - 0.869 * k));
          } else if (name.startsWith("invert")) { d[i] = 255 - r; d[i + 1] = 255 - gg; d[i + 2] = 255 - b; }
          else if (name === "duotone") {
            const t = (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255;
            d[i] = 27 + (242 - 27) * t; d[i + 1] = 31 + (120 - 31) * t; d[i + 2] = 61 + (66 - 61) * t;
          } else {
            // brightness, contrast and saturate, in the order the filter names them (as the CSS filters define them)
            let nr = r, ng = gg, nb = b;
            for (const [fn, k] of steps) {
              if (fn === "saturate") { const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb; nr = clamp8(y + (nr - y) * k); ng = clamp8(y + (ng - y) * k); nb = clamp8(y + (nb - y) * k); continue; }
              const add = fn === "contrast" ? 127.5 * (1 - k) : 0;
              nr = clamp8(nr * k + add); ng = clamp8(ng * k + add); nb = clamp8(nb * k + add);
            }
            d[i] = nr; d[i + 1] = ng; d[i + 2] = nb;
          }
        }
      };
    }

    async function removeBackground(c, cancelled) {
      const W = c.width, H = c.height;
      const g = c.getContext("2d");
      let tr = 255, tg = 255, tb = 255;
      const t = target.get();
      if (t === "corner") { const p = g.getImageData(0, 0, 1, 1).data; tr = p[0]; tg = p[1]; tb = p[2]; }
      else if (t === "pick") { const hx = /^#([0-9a-f]{6})$/i.exec(pickIn.value); if (hx) { const n = parseInt(hx[1], 16); tr = n >> 16; tg = (n >> 8) & 255; tb = n & 255; } }
      const tol = Number(tolIn.value) || 42, soft = Math.max(1, Number(softIn.value) || 1);
      const lim = Math.min(255, tol + soft);
      // 1. distance to the colour, one byte per pixel (255 = far).
      const dist = new Uint8Array(W * H);
      await eachStrip(c, (d, y0) => {
        for (let i = 0, p = y0 * W; i < d.length; i += 4, p++) dist[p] = Math.min(255, Math.round(Math.hypot(d[i] - tr, d[i + 1] - tg, d[i + 2] - tb)));
        return false;
      }, cancelled);
      // 2. with "edges only", keep just the near pixels connected to the border (scanline fill).
      let reach = null;
      if (edgeCb.cb.checked) {
        reach = new Uint8Array(W * H);
        const stack = [];
        const seed = (x, y) => { const p = y * W + x; if (dist[p] < lim && !reach[p]) stack.push(p); };
        for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
        for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
        let work = 0;
        while (stack.length) {
          const p = stack.pop();
          if (reach[p]) continue;
          const y = (p / W) | 0;
          let l = p, r = p;
          const rowStart = y * W, rowEnd = rowStart + W - 1;
          while (l > rowStart && dist[l - 1] < lim && !reach[l - 1]) l--;
          while (r < rowEnd && dist[r + 1] < lim && !reach[r + 1]) r++;
          for (let q = l; q <= r; q++) {
            reach[q] = 1;
            if (y > 0) { const u = q - W; if (dist[u] < lim && !reach[u]) stack.push(u); }
            if (y < H - 1) { const v = q + W; if (dist[v] < lim && !reach[v]) stack.push(v); }
          }
          work += r - l + 1;
          if (work > 2_000_000) { work = 0; if (cancelled()) throw fail("Stopped.", CANCELLED); await tick(); }
        }
      }
      // 3. alpha from the distance, with a soft edge.
      await eachStrip(c, (d, y0) => {
        for (let i = 0, p = y0 * W; i < d.length; i += 4, p++) {
          const dv = dist[p];
          if (dv >= lim || (reach && !reach[p])) continue;
          d[i + 3] = dv < tol ? 0 : Math.round(((dv - tol) / soft) * d[i + 3]);
        }
      }, cancelled);
    }

    async function drawMode(s, cancelled) {
      const W = s.w, H = s.h;
      let c, g;
      if (mode === "compress") {
        const max = Number(maxSel.value) || 0;
        const k = max && Math.max(W, H) > max ? max / Math.max(W, H) : 1;
        return drawScaled(s, Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k)));
      }
      if (mode === "resize") return drawResize(s);
      if (mode === "crop") {
        const { sx, sy, sw, sh } = cropRect(s);
        c = makeCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh))); g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(s.draw, sx, sy, sw, sh, 0, 0, c.width, c.height);
        return c;
      }
      if (mode === "circle") {
        const side = Math.min(W, H);
        const out = Number(sizeSel.value) || side;
        c = makeCanvas(out, out); g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.beginPath(); g.arc(out / 2, out / 2, out / 2, 0, Math.PI * 2); g.clip();
        g.drawImage(s.draw, (W - side) / 2, (H - side) / 2, side, side, 0, 0, out, out);
        return c;
      }
      if (mode === "rounded") {
        const r = (Math.min(W, H) * (Number(radIn.value) || 0)) / 100;
        c = makeCanvas(W, H); g = c.getContext("2d");
        g.beginPath(); g.roundRect(0, 0, W, H, r); g.clip();
        g.drawImage(s.draw, 0, 0, W, H);
        return c;
      }
      if (mode === "rotate") {
        const deg = Number(angle.get()) || 0;
        const swap = deg === 90 || deg === 270;
        c = makeCanvas(swap ? H : W, swap ? W : H); g = c.getContext("2d");
        g.translate(c.width / 2, c.height / 2);
        g.scale(flipH.cb.checked ? -1 : 1, flipV.cb.checked ? -1 : 1);
        g.rotate((deg * Math.PI) / 180);
        g.drawImage(s.draw, -W / 2, -H / 2, W, H);
        return c;
      }
      if (mode === "filters") {
        c = makeCanvas(W, H); g = c.getContext("2d");
        const f = filterSel.value;
        if (f !== "duotone" && ctxFilterWorks) { g.filter = f; g.drawImage(s.draw, 0, 0, W, H); g.filter = "none"; return c; }
        if (!/^(grayscale|sepia|invert|duotone|contrast|brightness)/.test(f)) throw fail("This browser cannot blur or shift hues on a canvas. Try Chrome, Edge or Firefox.", "E-IMAGE-UNSUPPORTED");
        g.drawImage(s.draw, 0, 0, W, H);
        await eachStrip(c, pixelFilter(f), cancelled);
        return c;
      }
      if (mode === "bgremove") {
        // Read back strip by strip below: a CPU-backed canvas avoids Chrome's slow-readback path (and its warning).
        c = makeCanvas(W, H); g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(s.draw, 0, 0, W, H);
        await removeBackground(c, cancelled);
        return c;
      }
      if (mode === "screenshot") {
        const pad = Number(padIn.value) || 56;
        const barH = barCb.cb.checked ? 34 : 0;
        const rad = 12;
        c = makeCanvas(W + pad * 2, H + barH + pad * 2); g = c.getContext("2d");
        const [c1, c2] = bgSel.value.split(",");
        const bg = g.createLinearGradient(0, 0, c.width, c.height);
        bg.addColorStop(0, c1); bg.addColorStop(1, c2);
        g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
        g.save();
        g.shadowColor = "rgba(0,0,0,0.40)"; g.shadowBlur = Math.min(48, pad * 0.6); g.shadowOffsetY = Math.min(18, pad * 0.25);
        g.fillStyle = "#16181d";
        g.beginPath(); g.roundRect(pad, pad, W, H + barH, rad); g.fill();
        g.restore();
        g.save();
        g.beginPath(); g.roundRect(pad, pad, W, H + barH, rad); g.clip();
        if (barH) {
          g.fillStyle = "#1f232b"; g.fillRect(pad, pad, W, barH);
          ["#ff5f57", "#febc2e", "#28c840"].forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.arc(pad + 18 + i * 18, pad + barH / 2, 5.5, 0, Math.PI * 2); g.fill(); });
        }
        g.drawImage(s.draw, pad, pad + barH, W, H);
        g.restore();
        return c;
      }
      if (mode === "watermark") {
        c = makeCanvas(W, H); g = c.getContext("2d");
        g.drawImage(s.draw, 0, 0, W, H);
        const logo = wmKind.get() === "logo";
        if (logo && !wmLogo) throw fail("Choose a picture for the watermark first (Options → Picture).", "E-IMAGE-OPTIONS");
        const place = wmPlace.get();
        const alpha = (Number(wmOpacity.value) || 45) / 100;
        const sizePct = Number(wmSize.value) || 0;
        const angSel = wmAngle.value;
        const rot = ((angSel === "auto" ? (place === "pos" ? 0 : -20) : Number(angSel) || 0) * Math.PI) / 180;
        const short = Math.min(W, H);
        // The mark's own size before rotation: text height or picture width follow "Size" (Auto keeps the old look).
        let mw, mh, drawMark;
        if (logo) {
          const [lw, lh] = wmLogoSize;
          const frac = sizePct ? sizePct / 100 : place === "tile" ? 0.12 : place === "pos" ? 0.16 : 0.3;
          mw = Math.max(4, W * frac); mh = (mw * lh) / lw;
          if (mh > H * 0.9) { mh = H * 0.9; mw = (mh * lw) / lh; }
          drawMark = () => { g.drawImage(wmLogo, -mw / 2, -mh / 2, mw, mh); };
        } else {
          const text = wmText.value.trim() || "©";
          let size = sizePct ? Math.max(6, Math.round((short * sizePct) / 100)) : Math.max(12, Math.round(Math.min(W, H * 1.6) / (place === "tile" ? 14 : place === "pos" ? 22 : 9)));
          const font = (px) => `600 ${px}px -apple-system, "Segoe UI", Roboto, sans-serif`;
          g.font = font(size);
          if (place === "center" && !sizePct) { const fit = Math.min(1, (W * 0.85) / Math.max(1, g.measureText(text).width)); if (fit < 1) { size = Math.max(10, Math.floor(size * fit)); g.font = font(size); } }
          mw = g.measureText(text).width; mh = size;
          const hex = /^#([0-9a-f]{6})$/i.exec(wmColor.value) ? wmColor.value : "#ffffff";
          const n = parseInt(hex.slice(1), 16), r = n >> 16, gg = (n >> 8) & 255, bb = n & 255;
          const dark = 0.2126 * r + 0.7152 * gg + 0.0722 * bb < 110;
          g.textAlign = "center"; g.textBaseline = "middle";
          g.lineWidth = Math.max(1, size / 22);
          g.fillStyle = `rgba(${r},${gg},${bb},1)`;
          // A thin outline in the opposite tone keeps the mark readable on any part of the photo.
          g.strokeStyle = dark ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.8)";
          drawMark = () => { g.strokeText(text, 0, 0); g.fillText(text, 0, 0); };
        }
        const bw = Math.abs(mw * Math.cos(rot)) + Math.abs(mh * Math.sin(rot));
        const bh = Math.abs(mw * Math.sin(rot)) + Math.abs(mh * Math.cos(rot));
        g.globalAlpha = alpha;
        const stamp = (x, y) => { g.save(); g.translate(x, y); g.rotate(rot); drawMark(); g.restore(); };
        if (place === "tile") {
          const stepX = Math.max(bw * 1.5, mh * 4), stepY = Math.max(bh * 1.6, mh * 3);
          let row = 0;
          for (let y = stepY / 2; y < H + stepY; y += stepY, row++) for (let x = ((row % 2) * stepX) / 2; x < W + stepX; x += stepX) stamp(x, y);
        } else if (place === "pos") {
          const m = Math.round(short * 0.04);
          const col = wmPos[1], rowK = wmPos[0];
          const x = col === "l" ? m + bw / 2 : col === "r" ? W - m - bw / 2 : W / 2;
          const y = rowK === "t" ? m + bh / 2 : rowK === "b" ? H - m - bh / 2 : H / 2;
          stamp(x, y);
        } else stamp(W / 2, H / 2);
        g.globalAlpha = 1;
        return c;
      }
      if (mode === "pixelate") {
        const blk = Math.max(2, Number(pixIn.value) || 12);
        const sw = Math.max(1, Math.round(W / blk)), sh = Math.max(1, Math.round(H / blk));
        const small = makeCanvas(sw, sh);
        small.getContext("2d").drawImage(s.draw, 0, 0, sw, sh);
        c = makeCanvas(W, H); g = c.getContext("2d");
        g.imageSmoothingEnabled = false;
        g.drawImage(small, 0, 0, sw, sh, 0, 0, W, H);
        freeCanvas(small);
        return c;
      }
      if (mode === "svgpng") {
        let k = Number(scaleSeg.get()) || 2;
        if (svgW.value !== "") {
          const want = Number(svgW.value);
          if (!Number.isInteger(want) || want < 1 || want > 16000) throw fail("Enter a width from 1 to 16000 px.", "E-IMAGE-OPTIONS");
          k = want / W;
        }
        c = makeCanvas(Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k))); g = c.getContext("2d");
        if (svgBg.get() !== "none") { g.fillStyle = svgBg.get(); g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(s.draw, 0, 0, c.width, c.height);
        return c;
      }
      // convert (and anything else): the picture as it is
      c = makeCanvas(W, H); g = c.getContext("2d");
      g.drawImage(s.draw, 0, 0, W, H);
      return c;
    }

    const SUFFIX = { compress: "-small", resize: null, crop: "-crop", circle: "-avatar", rounded: "-rounded", rotate: "-rotated", filters: "-filtered", bgremove: "-cutout", screenshot: "-framed", watermark: "-watermarked", pixelate: "-pixelated" };

    async function renderStrip(file, s, cancelled) {
      const u8 = new Uint8Array(await file.arrayBuffer());
      const t = (imageHeaderSize(u8) || {}).type;
      const stem = stemOf(file.name);
      let r = null;
      if (t === "image/jpeg") r = stripJpeg(u8, keepIcc.cb.checked);
      else if (t === "image/png") r = stripPng(u8, keepIcc.cb.checked);
      else if (t === "image/webp" && ascii(u8, 0, 4) === "RIFF") r = stripWebp(u8, keepIcc.cb.checked);
      const rotated = r && r.exif && r.exif.orientation > 1 && r.exif.orientation <= 8;
      let blob, note;
      if (r && !rotated) {
        blob = new Blob([r.bytes], { type: t });
        note = r.found.length ? `Removed: ${r.found.join(", ")}. The pixels are untouched.` : "No metadata found. The file is unchanged.";
      } else {
        const mime = t === "image/jpeg" || t === "image/webp" ? t : "image/png";
        let c = makeCanvas(s.w, s.h);
        c.getContext("2d").drawImage(s.draw, 0, 0, s.w, s.h);
        if (mime === "image/jpeg") { const f = flatten(c); freeCanvas(c); c = f; }
        blob = await encodeCanvas(c, mime, 0.92, cancelled);
        freeCanvas(c);
        note = rotated
          ? `Removed: ${r.found.join(", ")}. The photo was stored sideways, so it was re-encoded upright at 92% quality.`
          : `Re-encoded as ${FMT_NAME[mime]} without metadata.`;
      }
      const rows = r && r.exif ? r.exif.rows.slice() : [];
      const box = el("div", { class: "mx-stack" });
      if (r && r.exif && r.exif.gps) box.append(el("div", { class: "sx-msg sx-msg--warn", text: `This photo reveals where it was taken (${r.exif.gps[0].toFixed(4)}, ${r.exif.gps[1].toFixed(4)}). The cleaned copy does not.` }));
      if (rows.length) {
        box.append(el("p", { class: "mx-sub", text: "Found in the original" }),
          el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { class: "is-small", text: v })))));
      }
      return { blob, name: `${stem}-clean.${FMT_EXT[blob.type] || "png"}`, w: s.w, h: s.h, note, extra: box };
    }

    async function renderBase64(file, s) {
      const uri = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fail("Could not read the file.", "E-IMAGE-READ")); fr.readAsDataURL(file); });
      const type = file.type || (imageHeaderSize(new Uint8Array(await file.slice(0, 64).arrayBuffer())) || {}).type || "application/octet-stream";
      const full = uri.replace(/^data:[^;,]*;/, `data:${type};`);
      const SHOW = 200_000;
      const ta = el("textarea", { class: "mx-ta", readonly: true, rows: "6", "aria-label": "Data URI", value: full.length > SHOW ? `${full.slice(0, SHOW)}…` : full });
      const pct = file.size ? Math.round(((full.length - file.size) / file.size) * 100) : 0;
      const box = el("div", { class: "mx-stack" },
        el("dl", { class: "sx-kv" },
          el("div", {}, el("dt", { text: "Image" }), el("dd", { class: "is-small", text: `${s.w} × ${s.h} · ${type}` })),
          el("div", {}, el("dt", { text: "As text" }), el("dd", { class: "is-small", text: `${full.length.toLocaleString()} characters (+${pct}%)` }))),
        ta,
        full.length > SHOW ? el("p", { class: "mx-sub", text: `Showing the first ${SHOW.toLocaleString()} characters. Copy takes all ${full.length.toLocaleString()}.` }) : null,
        el("div", { class: "sx-btns" },
          el("button", { type: "button", class: "btn btn--primary btn--sm mx-touch", text: "Copy data URI", onClick: () => ctx.copy(full, "data URI") }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy as CSS", onClick: () => ctx.copy(`background-image: url("${full}");`, "CSS") }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy <img> tag", onClick: () => ctx.copy(`<img src="${full}" alt="" width="${s.w}" height="${s.h}">`, "<img> tag") }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy Base64 only", onClick: () => ctx.copy(full.slice(full.indexOf(",") + 1), "Base64") })));
      box.dataset.uri = full.length > 2_000_000 ? "" : full;
      return { extra: box };
    }

    function renderPalette(file, s) {
      const want = Number(palCount.get()) || 8;
      const p = makeCanvas(96, 96);
      const pg = p.getContext("2d", { willReadFrequently: true });
      pg.drawImage(s.draw, 0, 0, 96, 96);
      const px = pg.getImageData(0, 0, 96, 96).data;
      const buckets = new Map();
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 128) continue;
        const key = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
        const b = buckets.get(key) || [0, 0, 0, 0];
        b[0] += px[i]; b[1] += px[i + 1]; b[2] += px[i + 2]; b[3]++;
        buckets.set(key, b);
      }
      const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
      const picked = [];
      for (const b of [...buckets.values()].sort((x, y) => y[3] - x[3])) {
        const rgb = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
        const near = picked.find((q) => Math.hypot(q.rgb[0] - rgb[0], q.rgb[1] - rgb[1], q.rgb[2] - rgb[2]) < 28);
        if (near) { near.share += b[3]; continue; }
        picked.push({ rgb, share: b[3] });
      }
      const top = picked.sort((a, b) => b.share - a.share).slice(0, want).map((q) => ({ hex: toHex(q.rgb), share: q.share }));
      const total = top.reduce((a, q) => a + q.share, 0) || 1;
      freeCanvas(p);
      if (!top.length) return { extra: el("div", { class: "sx-msg sx-msg--warn", text: "The image is fully transparent, so it has no colours to pick." }) };
      const css = `:root {\n${top.map((q, i) => `  --color-${i + 1}: ${q.hex};`).join("\n")}\n}`;
      const json = JSON.stringify(top.map((q) => ({ hex: q.hex, share: Math.round((q.share / total) * 1000) / 10 })), null, 2);
      return {
        extra: el("div", { class: "mx-stack" },
          el("div", { class: "sx-swatches" }, ...top.map(({ hex, share }) => el("button", { type: "button", class: "sx-swatch", title: `Copy ${hex}`, "aria-label": `Copy ${hex}`, onClick: () => ctx.copy(hex.toUpperCase(), hex.toUpperCase()) },
            el("i", { style: { background: hex } }),
            el("span", { text: `${hex.toUpperCase()} · ${Math.round((share / total) * 100)}%` })))),
          el("div", { class: "sx-btns" },
            el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy as CSS variables", onClick: () => ctx.copy(css, "CSS variables") }),
            el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy as JSON", onClick: () => ctx.copy(json, "JSON") }))),
      };
    }

    async function render(file, s, cancelled) {
      if (mode === "strip") return renderStrip(file, s, cancelled);
      if (mode === "base64") return renderBase64(file, s);
      if (mode === "palette") return renderPalette(file, s);
      const stem = stemOf(file.name);
      if (mode === "ico") {
        const sizes = icoBoxes.filter((b) => b.checked).map((b) => Number(b.value));
        if (!sizes.length) throw fail("Pick at least one icon size.", "E-IMAGE-OPTIONS");
        const blob = await buildIcoBlob(s.draw, s.w, s.h, sizes);
        const big = Math.max(...sizes);
        return { blob, name: `${stem}.ico`, w: big, h: big, cap: `ICO · ${sizes.join(", ")} px · ${ctx.fmtBytes(blob.size)}` };
      }
      let c = await drawMode(s, cancelled);
      if (cancelled()) { freeCanvas(c); throw fail("Stopped.", CANCELLED); }
      const mime = resolveMime(s.type);
      const ext = FMT_EXT[mime] || "png";
      let name;
      if (mode === "convert" || mode === "heic") name = `${stem}${ext === (FMT_EXT[s.type] || "") ? "-converted" : ""}.${ext}`;
      else if (mode === "resize") name = `${stem}-${c.width}x${c.height}.${ext}`;
      else if (mode === "svgpng") name = svgW.value !== "" ? `${stem}-${c.width}px.${ext}` : `${stem}${scaleSeg.get() === "1" ? "" : `@${scaleSeg.get()}x`}.${ext}`;
      else name = `${stem}${SUFFIX[mode] || ""}.${ext}`;
      const w = c.width, h = c.height;
      let blob;
      if (mime === "image/x-icon") {
        const side = (icoSel && Number(icoSel.value)) || Math.min(256, Math.max(w, h));
        blob = await buildIcoBlob(c, w, h, [side]);
        freeCanvas(c);
        return { blob, name, w: side, h: side, cap: `ICO · ${side} px · ${ctx.fmtBytes(blob.size)}` };
      }
      const goal = mode === "compress" ? goalBytes() : 0;
      if (goal) return compressToGoal(file, s, c, goal, cancelled, stem);
      if (mime === "image/jpeg" || mime === "image/bmp") { const f = flatten(c, fillIn && fillIn.value); freeCanvas(c); c = f; }
      try { blob = await encodeCanvas(c, mime, Number(qIn.value) / 100, cancelled); } finally { freeCanvas(c); }
      if (mode === "compress" && keepCb.cb.checked && s.type !== "image/heic" && blob.size >= file.size && w === s.w && h === s.h) {
        return { blob: file.slice(0, file.size, file.type || mime), name: file.name, w, h, note: "Kept the original: these settings would not make it smaller. Try a lower quality or size." };
      }
      return { blob, name, w, h };
    }

    /** The size goal in bytes, or 0 when off. */
    function goalBytes() {
      if (!goalSel || !goalSel.value) return 0;
      const kb = goalSel.value === "custom" ? Number(goalKb.value) : Number(goalSel.value);
      if (!Number.isFinite(kb) || kb < 5) throw fail("Enter a file size goal of at least 5 KB.", "E-IMAGE-OPTIONS");
      return Math.round(kb * 1000);
    }
    const kbText = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)} MB` : `${Math.round(n / 1000)} KB`);
    /** Smallest change that meets a size goal: first the highest quality that fits (binary search),
     *  then, only if even low quality is too big, a smaller picture. PNG and BMP have no quality, so
     *  a goal writes WebP (keeps transparency) or keeps JPEG. */
    async function compressToGoal(file, s, c0, goal, cancelled, stem) {
      if (keepCb.cb.checked && file.size <= goal && c0.width === s.w && c0.height === s.h && s.type !== "image/heic") {
        freeCanvas(c0);
        return { blob: file.slice(0, file.size, file.type), name: file.name, w: s.w, h: s.h, note: `Already under ${kbText(goal)}: kept the original.` };
      }
      let mime = resolveMime(s.type);
      if (!["image/jpeg", "image/webp"].includes(mime)) mime = "image/webp";
      const ext = FMT_EXT[mime];
      let c = c0, scale = 1, best = null;
      for (let round = 0; round < 10 && !best; round++) {
        if (round) {
          const w = Math.max(16, Math.round(c0.width * scale)), h = Math.max(16, Math.round(c0.height * scale));
          if (c !== c0) freeCanvas(c);
          c = makeCanvas(w, h);
          const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(c0, 0, 0, w, h);
        }
        const src = mime === "image/jpeg" ? flatten(c, fillIn && fillIn.value) : c;
        let lo = 0.05, hi = 0.95, smallest = null;
        // Try the top first: a picture that fits at 95% needs no search.
        const top = await encodeCanvas(src, mime, hi, cancelled);
        if (top.size <= goal) best = { blob: top, q: hi };
        else {
          for (let i = 0; i < 7; i++) {
            if (cancelled()) throw fail("Stopped.", CANCELLED);
            const q = (lo + hi) / 2;
            const b = await encodeCanvas(src, mime, q, cancelled);
            if (b.size <= goal) { best = { blob: b, q }; lo = q; } else { hi = q; smallest = b; }
          }
          if (!best) {
            const b = await encodeCanvas(src, mime, 0.05, cancelled);
            if (b.size <= goal) best = { blob: b, q: 0.05 }; else smallest = b;
          }
        }
        if (src !== c) freeCanvas(src);
        if (!best) {
          if (c.width <= 16 || c.height <= 16) break;
          // Bytes scale roughly with the pixel count: aim a little under.
          scale *= Math.min(0.85, Math.max(0.3, Math.sqrt(goal / Math.max(1, smallest.size)) * 0.92));
        }
      }
      const w = c.width, h = c.height;
      if (c !== c0) freeCanvas(c);
      freeCanvas(c0);
      if (!best) throw fail(`This picture cannot get under ${kbText(goal)}, even very small. Choose a larger goal.`, "E-IMAGE-GOAL");
      const q = Math.round(best.q * 100);
      const note = w === s.w && h === s.h ? `Under ${kbText(goal)} at ${q}% quality.` : `Under ${kbText(goal)}: ${q}% quality and scaled to ${w} × ${h} (low quality alone was not enough).`;
      return { blob: best.blob, name: `${stem}-small.${ext}`, w, h, note };
    }

    const key = () => [...optsBox.querySelectorAll("input, select")].map((n) => (n.type === "checkbox" ? n.checked : n.value)).join("|")
      + [byPx, angle, target, wmPlace, scaleSeg, svgBg, palCount, wmKind].map((x) => (x ? x.get() : "")).join("|") + (anchor ? anchor.get() : "") + `|${wmPos}|${wmLogoSeq}`;

    bench = imageBench(ctx, {
      multiple: !M.live,
      noAction: Boolean(M.live),
      verb: M.verb, ing: M.ing, zipName: M.zip, outTitle: M.outTitle, sizeGoal: Boolean(M.sizeGoal),
      accept: M.accept, label: M.label || (M.live ? "Drop an image here or click to pick" : "Drop images here or click to pick"), hint: M.hint,
      sample: M.sample || (() => makeSampleImageFile(mode === "bgremove" ? "image/png" : "image/jpeg")),
      key, render,
      onSource(s) {
        if (cropBox) requestAnimationFrame(() => cropBox.draw());
        if (mode === "resize" && !wIn.value && !hIn.value) { wIn.value = String(s.w); hIn.value = String(s.h); }
        else if (mode === "resize" && lockCb.cb.checked) {
          if (anchor.get() === "h" && Number(hIn.value) > 0) wIn.value = String(Math.max(1, Math.round((Number(hIn.value) * s.w) / s.h)));
          else if (Number(wIn.value) > 0) hIn.value = String(Math.max(1, Math.round((Number(wIn.value) * s.h) / s.w)));
        }
      },
    });
    if (mode === "crop") {
      cropBox = makeCropBox(bench.beforeImg);
      optsBox.addEventListener("input", () => cropBox.draw());
    }
    if (ctx.files && ctx.files.length) {
      bench.take(M.live ? [ctx.files[0]] : ctx.files, true);
      if (!M.live) bench.autoRun();
    }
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

  function runVectorize(mount, ctx) {
    const { el } = ctx;
    injectStyles();
    let bench = null;
    let grid = null; // cached trace grid { file, key, data, tw, th }
    const changed = () => { if (bench) bench.refresh(); };
    const P = (key, node, def) => remember(ctx, key, node, def);
    const range = (min, max, value) => el("input", { type: "range", min: String(min), max: String(max), value: String(value) });
    const outOf = (input, fmt) => { const o = el("output", { text: fmt(input.value) }); input.addEventListener("input", () => { o.textContent = fmt(input.value); }); return o; };
    const check = (key, text, def) => { const cb = P(key, el("input", { type: "checkbox", checked: def }), def); return { cb, node: el("label", { class: "sx-check" }, cb, text) }; };

    const modeSel = P("mode", el("select", {},
      el("option", { value: "auto", text: "Automatic" }),
      el("option", { value: "bw", text: "Black and white (logos, line art)" }),
      el("option", { value: "color", text: "Colour poster (2 to 12 colours)" })), "auto");
    // Automatic: colour when more than 2% of the visible pixels are clearly coloured.
    const colourful = (d) => {
      let seen = 0, coloured = 0;
      for (let i = 0; i < d.length; i += 16) {
        if (d[i + 3] < 128) continue;
        seen++;
        if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 48) coloured++;
      }
      return seen > 0 && coloured / seen > 0.02;
    };
    const modeFor = (gr) => (modeSel.value === "auto" ? (colourful(gr.data) ? "color" : "bw") : modeSel.value);
    const sizeSel = P("grid", el("select", {}, el("option", { value: "192", text: "192 px (fastest)" }), el("option", { value: "256", text: "256 px" }), el("option", { value: "384", text: "384 px (balanced)" }), el("option", { value: "512", text: "512 px (finest)" })), "384");
    const thrIn = P("threshold", range(0, 255, 128), 128);
    const inv = check("invert", "Invert", false);
    const specIn = P("speckle", range(0, 100, 6), 6);
    const smoothIn = P("smooth", range(0, 10, 5), 5);
    const curves = check("curves", "Smooth curves", true);
    const fgIn = P("fg", el("input", { type: "color", value: "#0b0c0f" }), "#0b0c0f");
    const trans = check("transparent", "Transparent background", true);
    const bgIn = P("bg", el("input", { type: "color", value: "#ffffff" }), "#ffffff");
    const colorsIn = P("colors", range(2, 12, 6), 6);
    const thrField = fieldOf(el, "Threshold", thrIn, outOf(thrIn, String));
    const fgField = fieldOf(el, "Ink colour", el("span", { class: "mx-color" }, fgIn));
    const bgField = fieldOf(el, "Background colour", el("span", { class: "mx-color" }, bgIn));
    const colorsField = fieldOf(el, "Colours", colorsIn, outOf(colorsIn, String));
    const sync = () => {
      // Automatic shows only the settings both modes share; pick a mode to fine-tune it.
      const bw = modeSel.value === "bw", colour = modeSel.value === "color";
      [thrField, inv.node, fgField, trans.node].forEach((n) => { n.hidden = !bw; });
      bgField.hidden = !bw || trans.cb.checked;
      colorsField.hidden = !colour;
    };
    const box = el("div", { class: "mx-stack" },
      fieldOf(el, "Tracing mode", modeSel), thrField, inv.node, colorsField,
      fieldOf(el, "Speckle filter", specIn, outOf(specIn, (v) => `${v}\u202Fpx`)), fieldOf(el, "Smoothness", smoothIn, outOf(smoothIn, String)),
      curves.node, fgField, trans.node, bgField, fieldOf(el, "Trace size", sizeSel));
    box.addEventListener("input", () => { sync(); changed(); });
    box.addEventListener("change", () => { sync(); changed(); });
    sync();
    ctx.options("Tracing", box);

    function prepareGrid(file, s) {
      const maxDim = Number(sizeSel.value) || 384;
      const k = Math.min(1, maxDim / Math.max(s.w, s.h));
      const tw = Math.max(1, Math.round(s.w * k)), th = Math.max(1, Math.round(s.h * k));
      if (grid && grid.file === file && grid.tw === tw && grid.th === th) return grid;
      const c = makeCanvas(tw, th);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.imageSmoothingQuality = "high";
      g.drawImage(s.draw, 0, 0, tw, th);
      grid = { file, data: g.getImageData(0, 0, tw, th).data, tw, th };
      freeCanvas(c);
      return grid;
    }

    async function render(file, s) {
      const t0 = performance.now();
      const gr = prepareGrid(file, s);
      let res;
      try {
        res = VEC.vectorize(gr.data, gr.tw, gr.th, {
          width: s.w, height: s.h, mode: modeFor(gr),
          threshold: Number(thrIn.value), invert: inv.cb.checked, speckle: Number(specIn.value),
          smooth: Number(smoothIn.value), curves: curves.cb.checked, fg: fgIn.value, bg: bgIn.value,
          transparent: trans.cb.checked, colors: Number(colorsIn.value),
        });
      } catch (e) { throw fail(`Could not trace this image: ${errText(e)}`, "E-IMAGE-TRACE"); }
      const blob = new Blob([res.svg], { type: "image/svg+xml" });
      const ms = Math.round(performance.now() - t0);
      return {
        blob, name: `${stemOf(file.name)}.svg`, w: res.width, h: res.height,
        cap: `${res.pathCount} ${res.pathCount === 1 ? "path" : "paths"} · ${res.contours} contours · ${ctx.fmtBytes(blob.size)} · ${ms} ms`,
      };
    }

    bench = imageBench(ctx, {
      multiple: true, verb: "Vectorize", ing: "Tracing", zipName: "vectorized", outTitle: "Preview",
      label: "Drop a PNG, JPEG or logo here, or click to pick",
      sample: makeLogoSampleFile,
      key: () => [...box.querySelectorAll("input, select")].map((n) => (n.type === "checkbox" ? n.checked : n.value)).join("|"),
      render,
    });
    if (ctx.files && ctx.files.length) { bench.take(ctx.files, true); bench.autoRun(); }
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
    injectStyles();
    const rh = resultsHost(ctx);
    let disposed = false, timer = 0, gen = 0;
    ctx.onCleanup(() => { disposed = true; clearTimeout(timer); });
    // WIFI: and vCard fields need their special characters escaped.
    const wifiEsc = (v) => v.replace(/([\\;,:"])/g, "\\$1");
    const vcEsc = (v) => v.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
    const input = (value, extra) => el("input", Object.assign({ type: "text", value, autocomplete: "off", spellcheck: "false" }, extra || {}));
    const content = el("div", { class: "mx-stack" });
    let getPayload, stem, title;
    if (mode === "wifi") {
      title = "Network";
      stem = "wifi-qr";
      const ssid = input("Oxibench-Guest", { maxlength: "64" });
      const pass = input("local-only-2026", { maxlength: "128" });
      const passField = fieldOf(el, "Password", pass);
      const sec = segOf(ctx, null, [["WPA", "WPA/WPA2/WPA3"], ["WEP", "WEP"], ["nopass", "No password"]], "WPA", (v) => { passField.hidden = v === "nopass"; update(); });
      const hidden = el("input", { type: "checkbox" });
      content.append(fieldOf(el, "Network name (SSID)", ssid), groupOf(el, "Security", sec.node), passField, el("label", { class: "sx-check" }, hidden, "Hidden network"));
      getPayload = () => {
        if (!ssid.value) throw fail("Enter the network name (SSID).", "E-QR-INPUT");
        if (sec.get() !== "nopass" && !pass.value) throw fail("Enter the Wi-Fi password, or choose No password.", "E-QR-INPUT");
        return `WIFI:T:${sec.get()};S:${wifiEsc(ssid.value)};${sec.get() === "nopass" ? "" : `P:${wifiEsc(pass.value)};`}${hidden.checked ? "H:true;" : ""};`;
      };
    } else if (mode === "vcard") {
      title = "Contact";
      stem = "contact-qr";
      const nm = input("Alex Rivera", { autocomplete: "name" });
      const org = input("", { placeholder: "Optional" });
      const ph = input("+1-555-0199", { type: "tel" });
      const em = input("alex@example.com", { type: "email" });
      const web = input("", { type: "url", placeholder: "https://… (optional)" });
      content.append(fieldOf(el, "Full name", nm), fieldOf(el, "Company", org), fieldOf(el, "Phone", ph), fieldOf(el, "Email", em), fieldOf(el, "Website", web));
      getPayload = () => {
        const full = nm.value.trim();
        if (!full) throw fail("Enter a name.", "E-QR-INPUT");
        const parts = full.split(/\s+/);
        const lastName = parts.length > 1 ? parts.pop() : "";
        const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:${vcEsc(lastName)};${vcEsc(parts.join(" "))};;;`, `FN:${vcEsc(full)}`];
        if (org.value.trim()) lines.push(`ORG:${vcEsc(org.value.trim())}`);
        if (ph.value.trim()) lines.push(`TEL;TYPE=CELL:${vcEsc(ph.value.trim())}`);
        if (em.value.trim()) lines.push(`EMAIL:${vcEsc(em.value.trim())}`);
        if (web.value.trim()) lines.push(`URL:${vcEsc(web.value.trim())}`);
        lines.push("END:VCARD");
        return lines.join("\r\n");
      };
    } else {
      title = "Content";
      stem = "qr-code";
      const txt = el("textarea", { rows: "3", value: "https://oxibench.foysalplanck.workers.dev", spellcheck: "false", "aria-label": "URL or text" });
      content.append(fieldOf(el, "URL or any text", txt));
      getPayload = () => { if (!txt.value) throw fail("Type a URL or some text.", "E-QR-INPUT"); return txt.value; };
    }
    content.addEventListener("input", () => update());
    content.addEventListener("change", () => update());
    ctx.input(title, content);

    const fgIn = remember(ctx, "fg", el("input", { type: "color", value: "#0b0c0f" }), "#0b0c0f");
    const bgIn = remember(ctx, "bg", el("input", { type: "color", value: "#ffffff" }), "#ffffff");
    const lvlSel = remember(ctx, "level", el("select", {},
      el("option", { value: "L", text: "L: 7% (holds the most)" }),
      el("option", { value: "M", text: "M: 15% (default)" }),
      el("option", { value: "Q", text: "Q: 25%" }),
      el("option", { value: "H", text: "H: 30% (logos, wear)" })), "M");
    if (!lvlSel.value) lvlSel.value = "M";
    const size = segOf(ctx, "png", [["512", "512"], ["1024", "1024"], ["2048", "2048"]], "1024", () => update());
    const marginSel = remember(ctx, "margin", el("select", { "data-opt": "margin" },
      el("option", { value: "4", text: "Standard (scans best)" }), el("option", { value: "2", text: "Narrow" }), el("option", { value: "0", text: "None" })), "4");
    if (!marginSel.value) marginSel.value = "4";
    const quiet = () => Number(marginSel.value) || 0;
    const opts = el("div", { class: "mx-stack" },
      el("div", { class: "sx-row" }, fieldOf(el, "Ink", el("span", { class: "mx-color" }, fgIn)), fieldOf(el, "Background", el("span", { class: "mx-color" }, bgIn))),
      fieldOf(el, "Error correction", lvlSel),
      fieldOf(el, "Margin", marginSel),
      groupOf(el, "PNG size (px)", size.node));
    opts.addEventListener("input", () => update());
    opts.addEventListener("change", () => update());
    ctx.options("Style", opts);

    const qrBox = el("div", { class: "sx-qr" });
    const meta = el("p", { class: "mx-sub" });
    const warnBox = el("div", { class: "sx-msg sx-msg--warn", hidden: true });
    const scan = el("div", { class: "sx-msg", hidden: true });
    ctx.output("QR code", qrBox, meta, warnBox, scan);

    const lum = (hex) => {
      const n = parseInt(String(hex).slice(1), 16) || 0;
      const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * ch(n >> 16) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
    };

    function drawPng(mat) {
      const N = mat.length, qz = quiet();
      const px = Number(size.get()) || 1024;
      const scale = Math.max(1, Math.floor(px / (N + qz * 2)));
      const off = Math.floor((px - (N + qz * 2) * scale) / 2);
      const c = makeCanvas(px, px);
      const g = c.getContext("2d");
      g.fillStyle = bgIn.value; g.fillRect(0, 0, px, px);
      g.fillStyle = fgIn.value;
      for (let r = 0; r < N; r++) for (let col = 0; col < N; col++) if (mat[r][col] === 1) g.fillRect(off + (col + qz) * scale, off + (r + qz) * scale, scale, scale);
      return c;
    }

    function update() {
      if (disposed) return;
      let payload, mat;
      try {
        payload = getPayload();
        mat = buildQrMatrix(payload, lvlSel.value || "M");
      } catch (err) {
        clearTimeout(timer);
        gen++;
        qrBox.textContent = ""; meta.textContent = ""; warnBox.hidden = true; scan.hidden = true;
        rh.clear();
        ctx.status("err", err.message, { code: err.code === "QR_TOO_LONG" ? "E-QR-TOO-LONG" : err.code || "E-QR" });
        return;
      }
      ctx.status(null);
      const N = mat.length, qz = quiet(), dim = N + qz * 2;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("xmlns", SVG_NS);
      svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
      svg.setAttribute("width", String(dim * 8));
      svg.setAttribute("height", String(dim * 8));
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", `QR code for ${payload.slice(0, 60)}`);
      const bg = document.createElementNS(SVG_NS, "rect");
      bg.setAttribute("width", String(dim)); bg.setAttribute("height", String(dim)); bg.setAttribute("fill", bgIn.value);
      svg.appendChild(bg);
      // One path for all dark modules (row runs), so large codes stay small.
      let d = "";
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (mat[r][c] !== 1) continue;
          let e = c;
          while (e + 1 < N && mat[r][e + 1] === 1) e++;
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
      const svgText = new XMLSerializer().serializeToString(svg);
      meta.textContent = `Version ${mat.version} · ${N} × ${N} modules · level ${mat.level} · ${new TextEncoder().encode(payload).length} bytes`;
      const lf = lum(fgIn.value), lb = lum(bgIn.value);
      const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
      warnBox.hidden = !(lf > lb || ratio < 4);
      warnBox.textContent = lf > lb ? "Light ink on a dark background: many phone cameras will not read this. Swap the colours." : "Low contrast between ink and background: some scanners will fail. Pick colours further apart.";
      scan.hidden = true;
      clearTimeout(timer);
      const my = ++gen;
      timer = setTimeout(() => publish(my, payload, mat, svgText), 260);
    }

    async function publish(my, payload, mat, svgText) {
      const c = drawPng(mat);
      const png = await new Promise((r) => c.toBlob(r, "image/png"));
      if (disposed || my !== gen) return;
      if (!png) { ctx.status("err", "The browser could not make the PNG.", { code: "E-QR-ENCODE" }); return; }
      rh.show([{ name: `${stem}.svg`, blob: new Blob([svgText], { type: "image/svg+xml" }) }, { name: `${stem}.png`, blob: png }], { title: "Your QR code is ready", zipName: `${stem}.zip` });
      if (typeof window.BarcodeDetector !== "function") return;
      try {
        const found = await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(c);
        if (disposed || my !== gen) return;
        const okRead = found.some((f) => f.rawValue === payload);
        scan.hidden = false;
        scan.dataset.ok = String(okRead);
        scan.className = `sx-msg ${okRead ? "sx-msg--ok" : "sx-msg--warn"}`;
        scan.textContent = okRead ? "Checked: a scanner reads this code back as exactly what you entered."
          : found.length ? "A scanner read different text from this code. Try a higher error-correction level." : "A scanner could not read this code. Use dark ink on a light background.";
      } catch { scan.hidden = true; }
      freeCanvas(c);
    }
    update();
  };

  /* ------------------------------------------------ ZIP */
  function makeSampleFiles() {
    const enc = (s) => new TextEncoder().encode(s);
    return Promise.all([
      Promise.resolve(new File([enc("Oxibench sample notes\n")], "notes.txt", { type: "text/plain" })),
      Promise.resolve(new File([enc(JSON.stringify({ name: "oxibench", local: true, items: [1, 2, 3] }, null, 2))], "data.json", { type: "application/json" })),
      makeLogoSampleFile(),
    ]);
  }
  async function makeSampleZipFile() {
    const files = await makeSampleFiles();
    const items = await Promise.all(files.map(async (f, i) => ({ name: i === 2 ? `images/${f.name}` : f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    items.splice(2, 0, { name: "images/", bytes: new Uint8Array(0) });
    return new File([await buildZip(items)], "sample-archive.zip", { type: "application/zip" });
  }

  /** Run one engine tool over several files: for what the page's own ZIP code cannot do (passwords). */
  async function engineArchive(ctx, tool, opts, inputs, password) {
    const B = window.OXI_WASM_BRIDGE;
    if (!B) throw fail("The engine did not load.", "E-SITE-ENGINE");
    const manifest = await B.loadManifest();
    const mod = B.pickModule(manifest, { tools: [tool] });
    if (!mod) throw fail("This build of the engine cannot do that.", "E-SITE-ENGINE");
    const stop = B.onDownloadProgress(({ loaded, total, done }) => { if (!done) ctx.status("busy", `Downloading engine: ${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`, { progress: total ? loaded / total : 0 }); });
    try {
      const { client } = await B.getClient();
      ctx.status("busy", "Working…");
      const res = await client.run({ pipeline: { steps: [{ tool, opts }] }, password }, inputs, { module: mod.name }).result;
      const outs = (res.outputs || []).filter((o) => o.data);
      const bad = res.summary && ((res.summary.failures || [])[0] || (res.summary.errors || [])[0]);
      if (bad || !outs.length) throw fail((bad && bad.message) || "The engine produced no output.", (bad && bad.code) || "E-SITE-EMPTY");
      return outs;
    } finally { stop(); }
  }

  E.zip = function runZip(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "create";
    injectStyles();
    const rh = resultsHost(ctx);
    if (mode === "create") zipCreate(ctx, rh); else zipOpen(ctx, rh);
  };

  function zipCreate(ctx, rh) {
    const { el } = ctx;
    let files = [];
    const drop = ctx.fileDrop({ sample: makeSampleFiles, multiple: true, label: "Drop files here or click to add", onFiles: (fs) => { files = files.concat(fs); draw(); } });
    const list = fileList(ctx, { min: 1, onPick: () => {}, onRemove: (i) => { files.splice(i, 1); draw(); }, onClear: () => { files = []; draw(); } });
    ctx.input("Files", drop, ...list.nodes);
    const nameIn = remember(ctx, "name", el("input", { type: "text", value: "bundle", maxlength: "120", spellcheck: "false", "aria-label": "ZIP file name" }), "bundle");
    const method = segOf(ctx, "method", [["deflate", "Compress"], ["store", "Store only"]], "deflate", () => rh.clear());
    nameIn.addEventListener("input", () => rh.clear());
    // Never remembered: a password belongs to the archive in front of you.
    const pass = el("input", { type: "password", autocomplete: "new-password", name: "zipPassword" });
    pass.addEventListener("input", () => rh.clear());
    ctx.options("Archive", el("div", { class: "mx-stack" },
      fieldOf(el, "File name", el("span", { class: "mx-color" }, nameIn, el("span", { class: "mx-sub", text: ".zip" }))),
      groupOf(el, "Compression", method.node),
      el("p", { class: "mx-sub", text: "Store only is faster for photos, videos and archives." }),
      fieldOf(el, "Password (optional)", pass),
      el("p", { class: "mx-sub", text: "Locks the files with AES-256. File names stay readable." })));
    const act = ctx.action({ label: "Create ZIP", run: build });
    function draw() {
      list.draw(files, -1, false);
      act.setDisabled(!files.length);
      act.setLabel(files.length > 1 ? `Create ZIP (${files.length} files)` : "Create ZIP");
      rh.clear();
      ctx.status(null);
    }
    async function build() {
      if (!files.length) throw fail("Add at least one file.", "E-ZIP-EMPTY");
      const items = [];
      const used = new Map();
      let total = 0;
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        act.setProgress(i / files.length);
        if (files.length > 3) ctx.status("busy", `Reading ${i + 1} of ${files.length}: ${f.name}`, { progress: i / files.length });
        // Keep names unique and free of path separators.
        let name = (f.name || "file").replace(/[\\/]+/g, "_").replace(/^\.+$/, "file") || "file";
        const n = used.get(name.toLowerCase()) || 0;
        used.set(name.toLowerCase(), n + 1);
        if (n) { const dot = name.lastIndexOf("."); name = dot > 0 ? `${name.slice(0, dot)} (${n + 1})${name.slice(dot)}` : `${name} (${n + 1})`; }
        let bytes;
        try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { throw fail(`${f.name} could not be read. It may have been moved or deleted.`, "E-ZIP-READ"); }
        items.push({ name, bytes });
        total += bytes.length;
      }
      ctx.status("busy", "Packing…");
      let blob;
      if (pass.value) {
        const inputs = items.map((i) => ({ name: i.name, data: i.bytes.slice().buffer }));
        const opts = { format: "zip", encrypt: true };
        if (method.get() === "store") opts.level = 0;
        const [o] = await engineArchive(ctx, "archive.create", opts, inputs, pass.value);
        blob = new Blob([o.data], { type: "application/zip" });
      } else blob = await buildZip(items, new Date(), { store: method.get() === "store" });
      const zipName = `${(nameIn.value || "bundle").trim().replace(/[\\/:*?"<>|]+/g, "_").replace(/\.zip$/i, "") || "bundle"}.zip`;
      rh.show([{ name: zipName, blob, before: total, note: `${items.length} ${items.length === 1 ? "file" : "files"}` }]);
      ctx.status("ok", `${items.length} ${items.length === 1 ? "file" : "files"} packed into ${zipName}.`);
    }
    draw();
    if (ctx.files && ctx.files.length) { files = ctx.files.slice(); draw(); }
  }

  function zipOpen(ctx, rh) {
    const { el } = ctx;
    let cur = null;
    let gen = 0;
    const out = el("div", { class: "mx-stack" });
    const drop = ctx.fileDrop({ sample: makeSampleZipFile, accept: ".zip,.docx,.xlsx,.pptx,.odt,.ods,.odp,.epub,.jar,.apk,.cbz,.whl,.xpi", label: "Drop a ZIP here or click to pick", hint: "Also opens DOCX, XLSX, PPTX, ODT and EPUB.", onFiles: (fs) => load(fs[0]) });
    ctx.input("Archive", drop);
    const keepPaths = remember(ctx, "paths", el("input", { type: "checkbox", checked: true }), true);
    keepPaths.addEventListener("change", () => rh.clear());
    const pass = el("input", { type: "password", autocomplete: "off", name: "zipPassword" });
    const passField = fieldOf(el, "Password", pass);
    passField.hidden = true;
    pass.addEventListener("input", () => { rh.clear(); ctx.status(null); });
    ctx.options("Extract", el("div", { class: "mx-stack" },
      passField,
      el("label", { class: "sx-check" }, keepPaths, "Keep folder paths in the names"),
      el("p", { class: "mx-sub", text: "Archives over 1 GB need the oxi CLI." })));
    ctx.output("Contents", out);
    const act = ctx.action({ label: "Extract all", run: extractAll });
    act.setDisabled(true);

    async function load(file) {
      const my = ++gen;
      cur = null;
      rh.clear();
      out.textContent = "";
      pass.value = "";
      passField.hidden = true;
      act.setDisabled(true);
      ctx.status(null);
      if (!file) return;
      if (file.size > 1024 * 1024 * 1024) { ctx.status("err", `${file.name} is larger than 1 GB, too big to open in the browser. Use oxi archive extract.`, { code: "E-ZIP-TOO-BIG" }); return; }
      const u8 = new Uint8Array(await file.arrayBuffer());
      if (my !== gen) return;
      const entries = parseZipEntries(u8);
      if (!entries.length) {
        const empty = u8.length >= 22 && new DataView(u8.buffer).getUint32(u8.length - 22, true) === 0x06054b50;
        if (empty) ctx.status("warn", "This ZIP archive is empty.");
        else ctx.status("err", u8.length ? `${file.name} is not a ZIP file (no central directory). It may be damaged, or another kind of archive: try Open 7z.` : `${file.name} is empty (0 bytes).`, { code: u8.length ? "E-ZIP-CORRUPT" : "E-ZIP-EMPTY" });
        return;
      }
      cur = { file, u8, entries };
      const filesOnly = entries.filter((e) => !e.name.endsWith("/"));
      const unpacked = filesOnly.reduce((a, e) => a + e.uncompSize, 0);
      const packed = filesOnly.reduce((a, e) => a + e.compSize, 0);
      const locked = filesOnly.filter((e) => e.encrypted).length;
      out.append(el("dl", { class: "sx-kv" },
        el("div", {}, el("dt", { text: "Files" }), el("dd", { text: filesOnly.length.toLocaleString() })),
        el("div", {}, el("dt", { text: "Folders" }), el("dd", { text: String(entries.length - filesOnly.length) })),
        el("div", {}, el("dt", { text: "Unpacked" }), el("dd", { text: ctx.fmtBytes(unpacked) })),
        el("div", {}, el("dt", { text: "Packed" }), el("dd", { text: unpacked ? `${ctx.fmtBytes(packed)} (${Math.round((packed / unpacked) * 100)}%)` : ctx.fmtBytes(packed) }))));
      passField.hidden = !locked;
      if (locked) out.append(el("div", { class: "sx-msg sx-msg--warn", text: `${locked} ${locked === 1 ? "entry is" : "entries are"} password-protected. Type the password, then choose Extract.` }));
      const filter = el("input", { type: "search", placeholder: "Filter by name", "aria-label": "Filter entries", spellcheck: "false" });
      const tbody = el("tbody");
      const LIMIT = 500;
      const note = el("p", { class: "mx-sub" });
      const drawRows = () => {
        const q = filter.value.trim().toLowerCase();
        const shown = (q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries);
        tbody.textContent = "";
        for (const entry of shown.slice(0, LIMIT)) {
          const isDir = entry.name.endsWith("/");
          tbody.append(el("tr", {},
            el("td", { text: entry.name }),
            el("td", { class: "num", text: isDir ? "" : ctx.fmtBytes(entry.uncompSize) }),
            el("td", { class: "num", text: isDir ? "Folder" : `${entry.method === 0 ? "Stored" : entry.method === 8 ? "Deflate" : `Method ${entry.method}`}${entry.encrypted ? " · locked" : ""}` }),
            el("td", {}, isDir || entry.encrypted ? null : el("button", { type: "button", text: "Save", "aria-label": `Save ${entry.name}`, onClick: async () => {
              try { ctx.download(await extractZipEntry(u8, entry), entry.name.split("/").pop() || "file.bin"); } catch (err) { ctx.status("err", errText(err), { code: "E-ZIP-ENTRY" }); }
            } }))));
        }
        note.textContent = shown.length > LIMIT ? `Showing ${LIMIT} of ${shown.length.toLocaleString()} entries. Filter to find the rest.` : q ? `${shown.length} of ${entries.length} entries match.` : "";
      };
      filter.addEventListener("input", drawRows);
      out.append(entries.length > 12 ? filter : el("span", { hidden: true }),
        el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" },
          el("thead", {}, el("tr", {}, el("th", { text: "Entry" }), el("th", { class: "num", text: "Size" }), el("th", { class: "num", text: "Method" }), el("th", { text: "" }))),
          tbody)), note);
      drawRows();
      act.setDisabled(!filesOnly.length);
      act.setLabel(filesOnly.length > 1 ? `Extract all ${filesOnly.length} files` : "Extract");
    }

    async function extractAll() {
      if (!cur) throw fail("Open a ZIP first.", "E-ZIP-NONE");
      const { u8, entries } = cur;
      const locked = entries.some((e) => !e.name.endsWith("/") && e.encrypted);
      if (locked && !pass.value) { pass.focus(); throw fail("Type the password for this archive.", "E-ZIP-PASSWORD"); }
      const todo = entries.filter((e) => !e.name.endsWith("/"));
      if (todo.length > 2000) throw fail(`This archive has ${todo.length.toLocaleString()} files. The browser lists at most 2,000: use oxi archive extract.`, "E-ZIP-TOO-MANY");
      const total = todo.reduce((a, e) => a + e.uncompSize, 0);
      if (total > 1024 * 1024 * 1024) throw fail("These files unpack to more than 1 GB, too much for the browser. Use oxi archive extract.", "E-ZIP-TOO-BIG");
      const outs = [];
      const errs = [];
      const used = new Set();
      // Locked archives are opened by the engine, which checks the password and every entry.
      if (locked) {
        const files = await engineArchive(ctx, "archive.extract", {}, [{ name: cur.file.name, data: u8.slice().buffer }], pass.value);
        for (const o of files) outs.push({ name: keepPaths.checked ? o.name : o.name.split("/").pop(), bytes: new Uint8Array(o.data) });
        for (const o of outs) { while (used.has(o.name.toLowerCase())) o.name = o.name.replace(/(\.[^./]+)?$/, (x) => ` (2)${x}`); used.add(o.name.toLowerCase()); }
      }
      for (let i = 0; !locked && i < todo.length; i++) {
        const e = todo[i];
        act.setProgress(i / todo.length);
        if (i % 8 === 0) ctx.status("busy", `Extracting ${i + 1} of ${todo.length}…`, { progress: i / todo.length });
        try {
          const bytes = await extractZipEntry(u8, e);
          let name = keepPaths.checked ? e.name.replace(/^\/+/, "").replace(/(^|\/)\.\.(?=\/|$)/g, "$1_") : e.name.split("/").pop();
          while (used.has(name.toLowerCase())) name = name.replace(/(\.[^./]+)?$/, (x) => ` (2)${x}`);
          used.add(name.toLowerCase());
          outs.push({ name, bytes });
        } catch (err) { errs.push(`${e.name}: ${errText(err)}`); }
      }
      if (!outs.length) throw fail(errs[0] || "Nothing could be extracted.", "E-ZIP-ENTRY");
      rh.show(outs, { title: `${outs.length} ${outs.length === 1 ? "file" : "files"} extracted`, zipName: `${stemOf(cur.file.name)}-files.zip` });
      if (errs.length) ctx.status("warn", `${errs.length} ${errs.length === 1 ? "entry" : "entries"} could not be extracted. ${errs[0]}`, { code: "E-ZIP-ENTRY" });
      else ctx.status("ok", `${outs.length} ${outs.length === 1 ? "file" : "files"} extracted and checked (CRC-32).`);
    }
    if (ctx.file) load(ctx.file);
  }

  /* ------------------------------------------------ HEX VIEWER */
  E.hex = function runHex(mount, ctx) {
    const { el } = ctx;
    injectStyles();
    let cur = null; // { file, start }
    let gen = 0;
    let hit = null; // { at, len }
    const ROWS = 64;
    const width = segOf(ctx, "width", [["8", "8"], ["16", "16"], ["32", "32"]], "16", () => { if (cur) show(cur.start - (cur.start % per())); });
    const per = () => Number(width.get()) || 16;
    const page = () => per() * ROWS;
    ctx.options("View", el("div", { class: "mx-stack" }, groupOf(el, "Bytes per row", width.node),
      el("p", { class: "mx-sub", text: "Only the visible bytes are read, so files of any size open instantly." })));
    const drop = ctx.fileDrop({ sample: () => makeLogoSampleFile(), label: "Drop any file to see its bytes", onFiles: (fs) => load(fs[0]) });
    ctx.input("File", drop);
    const pre = el("pre", { class: "sx-out mx-hex", tabindex: "0", "aria-label": "Hex dump" });
    const info = el("span", { class: "mx-sub" });
    const prevBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "← Previous", onClick: () => show(cur.start - page()) });
    const nextBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Next →", onClick: () => show(cur.start + page()) });
    const offIn = el("input", { type: "text", class: "mx-num", placeholder: "0x1F0 or 496", "aria-label": "Go to offset", spellcheck: "false", onKeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); goTo(); } } });
    const goBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Go", onClick: () => goTo() });
    const findIn = el("input", { type: "search", placeholder: "Text or hex (ff d8)", "aria-label": "Find bytes", spellcheck: "false", onKeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); find(); } } });
    const findBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Find next", onClick: () => find() });
    const out = ctx.output("Bytes", el("div", { class: "mx-stack" },
      el("div", { class: "sx-row" },
        el("div", { class: "sx-btns" }, prevBtn, nextBtn),
        el("div", { class: "sx-btns" }, offIn, goBtn),
        el("div", { class: "sx-btns" }, findIn, findBtn)),
      info, pre));
    out.hidden = true;

    function goTo() {
      if (!cur) return;
      const v = offIn.value.trim();
      const n = /^0x[0-9a-f]+$/i.test(v) ? parseInt(v, 16) : /^\d+$/.test(v) ? Number(v) : NaN;
      if (!Number.isFinite(n) || n < 0 || n >= cur.file.size) { ctx.status("warn", `The offset must be between 0 and ${(cur.file.size - 1).toLocaleString()} (0x${Math.max(0, cur.file.size - 1).toString(16)}).`); return; }
      ctx.status(null);
      hit = { at: n, len: 1 };
      show(n - (n % per()));
    }

    async function find() {
      if (!cur) return;
      const q = findIn.value;
      if (!q) return;
      let needle;
      if (/^\s*(?:0x)?[0-9a-f]{2}(?:[\s,]+(?:0x)?[0-9a-f]{2})+\s*$/i.test(q) || /^\s*0x(?:[0-9a-f]{2})+\s*$/i.test(q)) {
        needle = new Uint8Array(q.replace(/0x/gi, "").replace(/[\s,]+/g, "").match(/../g).map((h) => parseInt(h, 16)));
      } else needle = new TextEncoder().encode(q);
      const from = hit ? hit.at + 1 : cur.start;
      const f = cur.file;
      const CH = 4 << 20;
      ctx.status("busy", "Searching…");
      for (let pass = 0; pass < 2; pass++) {
        const begin = pass === 0 ? from : 0, end = pass === 0 ? f.size : Math.min(f.size, from + needle.length);
        for (let off = begin; off < end; off += CH) {
          const buf = new Uint8Array(await f.slice(off, Math.min(f.size, off + CH + needle.length - 1)).arrayBuffer());
          const at = findBytes(buf, needle, 0, buf.length);
          if (at >= 0) {
            hit = { at: off + at, len: needle.length };
            ctx.status(pass ? "info" : null, pass ? "Wrapped to the start of the file." : null);
            show(hit.at - (hit.at % per()));
            return;
          }
        }
      }
      ctx.status("warn", `Not found: ${needle.length} ${needle.length === 1 ? "byte" : "bytes"} (${[...needle.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join(" ")}${needle.length > 8 ? " …" : ""}).`);
    }

    async function show(start) {
      if (!cur) return;
      const my = ++gen;
      const f = cur.file;
      start = Math.max(0, Math.min(start, Math.max(0, f.size - 1)));
      start -= start % per();
      const u8 = new Uint8Array(await f.slice(start, start + page()).arrayBuffer());
      if (my !== gen) return;
      cur.start = start;
      pre.textContent = "";
      if (!f.size) { pre.textContent = "The file is empty (0 bytes)."; info.textContent = ""; prevBtn.disabled = nextBtn.disabled = goBtn.disabled = findBtn.disabled = true; return; }
      const w = per();
      const hexW = w * 3 - 1;
      const inHit = (abs) => hit && abs >= hit.at && abs < hit.at + hit.len;
      const frag = document.createDocumentFragment();
      let text = "";
      const flush = () => { if (text) { frag.append(text); text = ""; } };
      for (let i = 0; i < u8.length; i += w) {
        const row = u8.subarray(i, Math.min(i + w, u8.length));
        text += `${(start + i).toString(16).padStart(8, "0")}  `;
        for (const kind of ["hex", "asc"]) {
          if (kind === "asc") text += `${" ".repeat(Math.max(0, hexW - (row.length * 3 - 1)))}  |`;
          for (let k = 0; k < row.length; k++) {
            const b = row[k];
            const s = kind === "hex" ? `${b.toString(16).padStart(2, "0")}${k < row.length - 1 ? " " : ""}` : b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
            if (inHit(start + i + k)) {
              flush();
              const core = kind === "hex" ? s.trimEnd() : s;
              frag.append(el("mark", { text: core }));
              text += s.slice(core.length);
            } else text += s;
          }
          if (kind === "asc") text += "|\n";
        }
      }
      flush();
      pre.append(frag);
      info.textContent = `Bytes ${start.toLocaleString()} to ${(start + u8.length - 1).toLocaleString()} of ${f.size.toLocaleString()} (${ctx.fmtBytes(f.size)})`;
      prevBtn.disabled = start === 0;
      nextBtn.disabled = start + page() >= f.size;
      goBtn.disabled = findBtn.disabled = false;
    }
    function load(file) {
      if (!file) return;
      cur = { file, start: 0 };
      hit = null;
      ctx.status(null);
      out.hidden = false;
      show(0).catch((err) => ctx.status("err", `Could not read the file: ${errText(err)}`, { code: "E-HEX-READ" }));
    }
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ INSPECT (file, office, pdf) */
  function makeSampleDocx() {
    const enc = (s) => new TextEncoder().encode(s);
    const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Oxibench sample document.</w:t></w:r></w:p></w:body></w:document>`;
    const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Sample report</dc:title><dc:creator>Ada Lovelace</dc:creator><cp:lastModifiedBy>Grace Hopper</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">2026-01-02T03:04:05Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-02-03T04:05:06Z</dcterms:modified></cp:coreProperties>`;
    const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Oxibench</Application><Pages>1</Pages><Words>3</Words></Properties>`;
    return buildZip([["[Content_Types].xml", ct], ["_rels/.rels", rels], ["word/document.xml", doc], ["docProps/core.xml", core], ["docProps/app.xml", app]].map(([name, s]) => ({ name, bytes: enc(s) })))
      .then((b) => new File([b], "sample-report.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
  }
  function makeSamplePdf() {
    const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 6 0 R>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>",
      "<</Title(Oxibench sample)/Author(Ada Lovelace)/Producer(Oxibench)/CreationDate(D:20260102030405Z)>>",
      "<</Length 44>>\nstream\nBT /F1 24 Tf 72 760 Td (Sample page) Tj ET\nendstream"];
    let s = "%PDF-1.7\n";
    const offs = [];
    objs.forEach((o, i) => { offs.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const x = s.length;
    s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    s += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R/Info 5 0 R>>\nstartxref\n${x}\n%%EOF\n`;
    return new File([s], "sample.pdf", { type: "application/pdf" });
  }
  const PAPER = [["A4", 595, 842], ["Letter", 612, 792], ["Legal", 612, 1008], ["A3", 842, 1191], ["A5", 420, 595]];
  const paperName = (w, h) => {
    const [a, b] = [Math.min(w, h), Math.max(w, h)];
    const p = PAPER.find(([, pw, ph]) => Math.abs(pw - a) <= 2 && Math.abs(ph - b) <= 2);
    return `${p ? `${p[0]} ` : ""}${Math.round((w / 72) * 25.4)} × ${Math.round((h / 72) * 25.4)} mm${w > h ? " (landscape)" : ""}`;
  };

  E.inspect = function runInspect(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "file";
    const { el } = ctx;
    injectStyles();
    let gen = 0;
    const accept = mode === "pdf" ? ".pdf,application/pdf" : mode === "office" ? ".docx,.xlsx,.pptx,.docm,.xlsm,.pptm" : "";
    const sample = mode === "pdf" ? makeSamplePdf : mode === "office" ? makeSampleDocx : () => makeSampleImageFile("image/png");
    const drop = ctx.fileDrop({ sample,
      accept: accept || null,
      label: mode === "pdf" ? "Drop a PDF here or click to pick" : mode === "office" ? "Drop a DOCX, XLSX or PPTX here" : "Drop any file to identify it",

      onFiles: (fs) => load(fs[0]),
    });
    ctx.input("File", drop);
    ctx.options("Report", el("div", { class: "mx-stack" }, el("p", { class: "mx-sub", text: mode === "pdf"
      ? "Version, pages, title, fonts, forms, signatures and scripts."
      : mode === "office" ? "Shows properties, contents and risks: macros, embedded files and links to the internet."
        : "The type comes from the file's contents, not its name." })));
    const out = el("div", { class: "mx-stack" });
    ctx.output("Report", out);

    const kv = (rows) => el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { class: String(v).length > 22 ? "is-small" : null, text: String(v) }))));

    async function load(file) {
      if (!file) return;
      const my = ++gen;
      out.textContent = "";
      ctx.status("busy", `Reading ${file.name}…`);
      let info;
      try { info = await window.OXI_INSPECT_FILE(file); } catch (err) { if (my === gen) ctx.status("err", `Could not read ${file.name}: ${errText(err)}`, { code: "E-INSPECT-READ" }); return; }
      if (my !== gen) return;
      ctx.status(null);
      if (mode === "pdf" && info.format !== "PDF") { ctx.status("err", `${file.name} is not a PDF (it looks like ${info.format}). Try What is this file?`, { code: "E-INSPECT-NOT-PDF" }); }
      if (mode === "office" && !["DOCX", "XLSX", "PPTX"].includes(info.format)) { ctx.status("err", `${file.name} is not a Word, Excel or PowerPoint file (it looks like ${info.format}).`, { code: "E-INSPECT-NOT-OFFICE" }); }
      const report = { file: file.name, format: info.format, mime: info.mime, size: info.size };
      const rows = [["Format", info.format], ["Size", `${ctx.fmtBytes(info.size)} (${info.size.toLocaleString()} bytes)`], ["MIME type", info.mime], ...info.details];
      for (const [k, v] of info.details) report[k] = v;
      out.append(kv(rows));
      if (info.sha256) {
        report.sha256 = info.sha256;
        out.append(el("div", { class: "mx-cmd" }, el("code", { text: `SHA-256  ${info.sha256}` }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy", "aria-label": "Copy SHA-256", onClick: () => ctx.copy(info.sha256, "SHA-256") })));
      }
      const extraBox = el("div", { class: "mx-stack" });
      out.append(extraBox);
      if (mode === "office" && ["DOCX", "XLSX", "PPTX"].includes(info.format)) await officeReport(file, extraBox, report);
      if (mode === "pdf" && info.format === "PDF") await pdfReport(file, extraBox, report, my);
      if (my !== gen) return;
      const ids = (info.suggestedIds || []).filter((id) => id !== ctx.tool.id && window.OXI_SHELL && window.OXI_SHELL.byId && window.OXI_SHELL.byId.get(id)).slice(0, 6);
      out.append(el("div", { class: "sx-btns" },
        el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "Copy report (JSON)", onClick: () => ctx.copy(JSON.stringify(report, null, 2), "report") }),
        ...ids.map((id) => el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: window.OXI_SHELL.byId.get(id).name, onClick: () => ctx.openTool(id, [file]) }))));
      out.dataset.report = JSON.stringify(report);
    }

    async function officeReport(file, box, report) {
      const u8 = new Uint8Array(await file.arrayBuffer());
      const entries = parseZipEntries(u8);
      const byName = new Map(entries.map((e) => [e.name, e]));
      const xml = async (name) => {
        const e = byName.get(name);
        if (!e || e.uncompSize > 4 << 20) return null;
        try { return new DOMParser().parseFromString(new TextDecoder().decode(await extractZipEntry(u8, e)), "application/xml"); } catch { return null; }
      };
      const text = (doc, local) => { if (!doc) return ""; const n = [...doc.getElementsByTagName("*")].find((x) => x.localName === local); return n ? n.textContent.trim() : ""; };
      const core = await xml("docProps/core.xml");
      const app = await xml("docProps/app.xml");
      const props = [["Title", text(core, "title")], ["Author", text(core, "creator")], ["Last saved by", text(core, "lastModifiedBy")], ["Created", text(core, "created")], ["Modified", text(core, "modified")],
        ["App", text(app, "Application")], ["Pages", text(app, "Pages")], ["Words", text(app, "Words")], ["Slides", text(app, "Slides")]].filter(([, v]) => v);
      for (const [k, v] of props) report[k] = v;
      const risks = [];
      if (entries.some((e) => /vbaProject\.bin$/i.test(e.name))) risks.push("Contains macros (VBA). Oxibench never runs them, but Office might.");
      const embeds = entries.filter((e) => /\/embeddings\//i.test(e.name)).length;
      if (embeds) risks.push(`${embeds} embedded ${embeds === 1 ? "file" : "files"} (OLE objects).`);
      let external = 0;
      for (const e of entries.filter((x) => /\.rels$/i.test(x.name)).slice(0, 200)) {
        try { const t = new TextDecoder().decode(await extractZipEntry(u8, e)); external += (t.match(/TargetMode\s*=\s*"External"/g) || []).length; } catch { /* damaged part */ }
      }
      if (external) risks.push(`${external} external ${external === 1 ? "link" : "links"} (images or templates that may load from the internet when opened in Office).`);
      report.risks = risks;
      if (props.length) box.append(el("p", { class: "mx-sub", text: "Document properties" }), kv(props));
      box.append(risks.length ? el("div", { class: "sx-msg sx-msg--warn" }, ...risks.map((r, i) => [i ? el("br") : null, r]).flat().filter(Boolean)) : el("div", { class: "sx-msg sx-msg--ok", text: "No macros, embedded files or external links." }));
      box.append(el("p", { class: "mx-sub", text: `Package parts (${entries.length})` }),
        el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" },
          el("thead", {}, el("tr", {}, el("th", { text: "Part" }), el("th", { class: "num", text: "Size" }))),
          el("tbody", {}, ...entries.slice(0, 400).map((en) => el("tr", {}, el("td", { text: en.name }), el("td", { class: "num", text: ctx.fmtBytes(en.uncompSize) })))))));
    }

    async function pdfReport(file, box, report, my) {
      const B = window.OXI_WASM_BRIDGE;
      if (!B || typeof B.getClient !== "function") return;
      const stop = typeof B.onDownloadProgress === "function" ? B.onDownloadProgress(({ loaded, total, done }) => {
        if (my !== gen) return;
        if (done) ctx.status("busy", "Reading the PDF with the engine…");
        else ctx.status("busy", `Downloading engine: ${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`, { progress: total ? loaded / total : 0 });
      }) : () => {};
      ctx.status("busy", "Reading the PDF with the engine…");
      try {
        const { client } = await B.getClient();
        const res = await client.probe({ name: file.name, data: await file.arrayBuffer() });
        if (my !== gen) return;
        const p = (res && res.report && res.report.pdf) || null;
        ctx.status(null);
        if (!p) return;
        const sizes = (p.page_sizes || []).map((s) => paperName(s.width, s.height));
        const rows = [["Pages", String(p.pages)], ["Page size", sizes.length ? sizes[0] + (sizes.length > 1 ? ` (+${sizes.length - 1} other)` : "") : "unknown"],
          ["Title", p.title || "none"], ["Encrypted", p.encrypted ? "yes" : "no"], ["Form fields", String((p.forms && p.forms.fields) || 0)],
          ["Signatures", String(p.signatures || 0)], ["Attachments", String(p.attachments || 0)], ["Embedded fonts", `${p.embedded_fonts || 0} of ${(p.fonts || []).length}`],
          ["PDF/A", p.pdfa || "no"], ["Tagged", p.tagged ? "yes" : "no"], ["Linearized", p.linearized ? "yes (fast web view)" : "no"]];
        for (const [k, v] of rows) report[k] = v;
        const flags = [];
        if (p.javascript) flags.push("Contains JavaScript. Oxibench never runs it.");
        if (p.forms && p.forms.xfa) flags.push("Uses XFA forms, which most viewers other than Acrobat cannot show.");
        if (p.xref_recovered) flags.push("The cross-reference table was damaged and had to be rebuilt.");
        box.append(el("p", { class: "mx-sub", text: "From the Rust engine" }), kv(rows),
          ...(flags.length ? [el("div", { class: "sx-msg sx-msg--warn", text: flags.join(" ") })] : []));
        if (p.fonts && p.fonts.length) box.append(el("p", { class: "mx-sub", text: `Fonts: ${p.fonts.slice(0, 12).map((f) => (typeof f === "string" ? f : f.name || "")).filter(Boolean).join(", ")}${p.fonts.length > 12 ? " …" : ""}` }));
      } catch (err) {
        if (my !== gen) return;
        const msg = (err && err.message) || String(err);
        ctx.status(/password|encrypt/i.test(msg) ? "warn" : "err", `The engine could not read this PDF: ${msg}`, { code: (err && err.code) || "E-PDF-PROBE" });
      } finally { stop(); }
    }
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ APPLE (macOS-only) tools
   * Apple Vision and ImageIO exist only on macOS, so these run from the oxi CLI. The page builds
   * the exact command for the user's file and options; there is no run button. */
  /** A ZIP of stored entries, [[name, bytes or text]]: for what is packed already. Fixed dates, so equal input gives an equal file. */
  function storeZip(entries) {
    const enc = new TextEncoder(), parts = [], central = [];
    let off = 0;
    for (const [name, content] of entries) {
      const n = enc.encode(name), d = typeof content === "string" ? enc.encode(content) : content;
      const h = new DataView(new ArrayBuffer(46)); // the central record; from byte 6 on it holds the local header's fields
      h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x0800, true); h.setUint16(14, 0x21, true);
      h.setUint32(16, crc32(d), true); h.setUint32(20, d.length, true); h.setUint32(24, d.length, true); h.setUint16(28, n.length, true); h.setUint32(42, off, true);
      parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), h.buffer.slice(6, 32), n, d);
      central.push(h.buffer, n);
      off += 30 + n.length + d.length;
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
    e.setUint32(12, central.reduce((s, p) => s + p.byteLength, 0), true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, e.buffer], { type: "application/zip" });
  }
  window.OXI_BUILD_ZIP = buildZip;
  window.OXI_ZIP = { crc32, store: storeZip };

  E.apple = function runApple(mount, ctx) {
    const { el } = ctx;
    injectStyles();
    const kind = ctx.tool.kind.split(":")[1] || "";
    const isMac = /Mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "") && !/iPhone|iPad/.test(navigator.userAgent);
    const defName = { heic: "IMG_0001.heic", deskew: "scan.jpg", barcode: "photo.jpg" }[kind] || "input.jpg";
    const nameIn = el("input", { type: "text", value: (ctx.file && ctx.file.name) || defName, spellcheck: "false", autocomplete: "off", "aria-label": "Your file name" });
    const q = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
    const stem = () => stemOf(nameIn.value.trim() || defName);
    const optsBox = el("div", { class: "mx-stack" });
    let build;
    if (kind === "heic") {
      const fmt = segOf(ctx, "fmt", [["jpg", "JPEG"], ["png", "PNG"]], "jpg", () => update());
      optsBox.append(groupOf(el, "Convert to", fmt.node));
      build = (n) => `oxi ${q(n)} ${q(`${stem()}.${fmt.get()}`)}`;
    } else if (kind === "deskew") {
      const enhance = remember(ctx, "enhance", el("input", { type: "checkbox", checked: true }), true);
      optsBox.append(el("label", { class: "sx-check" }, enhance, "Also clean up contrast (--enhance)"));
      build = (n) => `oxi apple deskew ${q(n)}${enhance.checked ? " --enhance" : ""} -o ${q(`${stem()}-straight.jpg`)}`;
    } else if (kind === "barcode") {
      const json = remember(ctx, "json", el("input", { type: "checkbox", checked: true }), true);
      optsBox.append(el("label", { class: "sx-check" }, json, "JSON output (--json)"));
      build = (n) => `oxi apple barcode ${q(n)}${json.checked ? " --json" : ""}`;
    } else {
      build = () => ctx.tool.cli || "oxi apple --help";
    }
    optsBox.addEventListener("change", () => update());
    ctx.input("Your file", el("div", { class: "mx-stack" }, fieldOf(el, "File name", nameIn),
      el("p", { class: "mx-sub", text: "Type your file's name or drop it here. Only the name is used." })));
    ctx.options("Options", optsBox.childNodes.length ? optsBox : el("p", { class: "mx-sub", text: "No options." }));
    const cmdCode = el("code", { class: "mx-cmdtext" });
    const copyBtn = el("button", { type: "button", class: "btn btn--primary btn--sm mx-touch", text: "Copy", "aria-label": "Copy command", onClick: () => ctx.copy(cmdCode.textContent, "command") });
    ctx.output("Run it on your Mac",
      el("div", { class: `sx-msg ${isMac ? "sx-msg--ok" : "sx-msg--warn"}`, text: isMac
        ? "This tool runs in the oxi command line or desktop app. Paste this into Terminal:"
        : "This tool needs a Mac with the oxi CLI installed:" }),
      el("div", { class: "mx-cmd" }, cmdCode, copyBtn),

      el("div", { class: "sx-btns" },
        el("button", { type: "button", class: "btn btn--ghost btn--sm mx-touch", text: "How to install oxi", onClick: () => ctx.gotoAdvanced("apple") })));
    function update() { cmdCode.textContent = build(nameIn.value.trim() || defName); }
    nameIn.addEventListener("input", update);
    ctx.acceptFiles((fs) => { if (fs && fs[0]) { nameIn.value = fs[0].name; update(); ctx.toast(`Using the name ${fs[0].name}`, "info"); } });
    update();
  };
})();
