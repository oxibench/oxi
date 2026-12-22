/* In-page half of the conversion matrix (convert-matrix.mjs). Injected into the app page; defines window.__cm.
 *
 * Everything a user's conversion goes through is OXI_CONVERT.convert (the Convert anything tool). The checks then
 * look inside each output with means that do not share the converter's code path where possible: the browser's own
 * decoders (createImageBitmap, decodeAudioData, SVG <img>), and the engine's probe and extract tools for the rest.
 *
 *   facts = await __cm.inspect(file, format)       what is in a file: text, pixels, sound, entries, metadata
 *   exp   = __cm.expect(facts, format)              what a conversion of it must keep
 *   probs = __cm.check(exp, facts, to)              what it lost
 *   exp2  = __cm.carry(exp, from, to)               what the next step of a chain must still keep
 */
"use strict";
window.__cm = (() => {
  const files = new Map(); // name -> File
  const facts = new Map(); // name -> facts (sources and chain middles)
  const outs = new Map(); // "src>to" -> File (first output), for chains
  const exps = new Map(); // "src>to" -> carried expectation

  const KIND = {};
  for (const [k, list] of Object.entries({
    doc: ["docx", "odt", "rtf", "html", "markdown", "txt", "epub", "typst", "doc"], pdf: ["pdf"], slides: ["pptx", "odp"],
    raster: ["png", "jpeg", "webp", "avif", "gif", "tiff", "bmp", "ico", "qoi", "heic", "psd", "tga", "pnm"], svg: ["svg"],
    audio: ["wav", "flac", "ogg", "opus", "mp3", "aac", "m4a", "audio-track"], video: ["mp4", "mov", "mkv", "webm"],
    sheet: ["csv", "tsv", "xlsx", "ods", "parquet", "xls"], data: ["json", "ndjson", "yaml", "toml", "xml"],
    archive: ["zip", "7z", "tar", "tgz", "tbz2", "txz", "tzst"], compressed: ["gz", "bz2", "xz", "zstd"], font: ["ttf", "otf", "woff", "woff2"],
  })) for (const f of list) KIND[f] = k;
  const kind = (f) => KIND[f] || "other";
  const TEXTUAL = new Set(["txt", "markdown", "html", "csv", "tsv", "json", "ndjson", "yaml", "toml", "xml", "svg", "typst", "rtf"]);
  const BROWSER_IMG = new Set(["png", "jpeg", "webp", "avif", "gif", "bmp", "ico"]);
  /** Formats whose probe reports a document title and author. */
  const META_HOLDS = new Set(["doc", "docx", "odt", "epub", "pdf", "html", "markdown", "rtf", "xlsx", "ods", "pptx", "odp"]);
  /** Audio containers that carry title/artist tags. */
  const TAG_HOLDS = new Set(["wav", "flac", "ogg", "opus", "mp3", "m4a"]);
  const WORDS = ["Harbour", "Survey", "quokka", "4417", "apple", "pear", "plum"];
  const ROWS = [["apple", 3], ["pear", 5], ["plum", 7]];
  const MAX_BYTES = 3 * 1024 * 1024;

  /* ---------------------------------------------------------------- engine access */
  let clientP = null;
  const client = async () => (await (clientP = clientP || OXI_WASM_BRIDGE.getClient())).client;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function timed(p, ms, what, onTimeout) {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => { try { if (onTimeout) onTimeout(); } catch { /* */ } rej(Object.assign(new Error(`${what} did not finish in ${ms / 1000} s`), { code: "HANG" })); }, ms); })]).finally(() => clearTimeout(t));
  }
  /** Run an engine job on a file in the `all` module; resolves the output Files. */
  async function engine(job, file, ms = 60000) {
    const c = await client();
    const h = c.run(job, [{ name: file.name, data: await file.arrayBuffer() }], { module: "all" });
    const r = await timed(h.result, ms, "engine check", () => h.cancel());
    const got = (r.outputs || []).filter((o) => o.data && o.data.byteLength);
    if (!got.length) {
      const f = ((r.summary && r.summary.failures) || [])[0];
      throw Object.assign(new Error(f ? f.message : "no output"), { code: (f && f.code) || "E-NONE" });
    }
    return got.map((o) => new File([o.data], o.name));
  }
  const tool = (t, opts = {}) => ({ pipeline: { steps: [{ tool: t, opts }] } });
  async function probe(file) {
    const c = await client();
    return (await timed(c.probe({ name: file.name, data: await file.arrayBuffer() }, "all"), 30000, "probe")).report;
  }

  /* ---------------------------------------------------------------- decoders */
  async function pixelsOf(file, fmt) {
    let bmp;
    if (fmt === "svg") {
      const url = URL.createObjectURL(new Blob([await file.text()], { type: "image/svg+xml" }));
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const w = img.naturalWidth || 160, h = img.naturalHeight || 120;
        const cv = new OffscreenCanvas(w, h);
        const g = cv.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
        g.drawImage(img, 0, 0, w, h);
        return measure(g.getImageData(0, 0, w, h));
      } finally { URL.revokeObjectURL(url); }
    }
    if (BROWSER_IMG.has(fmt)) { try { bmp = await createImageBitmap(file); } catch { bmp = null; } }
    if (!bmp) bmp = await createImageBitmap((await engine({ format: "png" }, file))[0]);
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    const g = cv.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, bmp.width, bmp.height);
    g.drawImage(bmp, 0, 0);
    bmp.close();
    return measure(g.getImageData(0, 0, cv.width, cv.height));
  }
  /** Size, the four quadrant colours (5 x 5 average around each quadrant's centre), ink coverage and colour presence. */
  function measure(img) {
    const { width: w, height: h, data } = img;
    const at = (cx, cy) => {
      const s = [0, 0, 0]; let n = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = Math.min(w - 1, Math.max(0, Math.round(cx) + dx)), y = Math.min(h - 1, Math.max(0, Math.round(cy) + dy));
        const i = (y * w + x) * 4;
        s[0] += data[i]; s[1] += data[i + 1]; s[2] += data[i + 2]; n++;
      }
      return s.map((v) => Math.round(v / n));
    };
    const quads = [at(w / 4, h / 4), at(3 * w / 4, h / 4), at(w / 4, 3 * h / 4), at(3 * w / 4, 3 * h / 4)];
    let ink = 0;
    const step = Math.max(1, Math.floor((w * h) / 200000));
    let seen = 0;
    const hist = new Map();
    for (let p = 0; p < w * h; p += step) {
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r + g + b < 600) ink++;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      hist.set(key, (hist.get(key) || 0) + 1);
      seen++;
    }
    const colours = [...hist.entries()].filter(([, n]) => n / seen > 0.01).map(([k]) => [((k >> 6) & 7) * 32 + 16, ((k >> 3) & 7) * 32 + 16, (k & 7) * 32 + 16]);
    return { w, h, quads, ink: ink / Math.max(1, seen), colours };
  }
  async function wavPcm(file) {
    // Minimal RIFF reader for the engine's WAV (PCM 16/24/32 or float), channel 0 only.
    const b = new DataView(await file.arrayBuffer());
    let p = 12, fmt = null;
    while (p + 8 <= b.byteLength) {
      const id = String.fromCharCode(b.getUint8(p), b.getUint8(p + 1), b.getUint8(p + 2), b.getUint8(p + 3));
      const len = b.getUint32(p + 4, true);
      if (id === "fmt ") fmt = { tag: b.getUint16(p + 8, true), ch: b.getUint16(p + 10, true), rate: b.getUint32(p + 12, true), bits: b.getUint16(p + 22, true) };
      if (id === "data" && fmt) {
        const bps = fmt.bits / 8, frames = Math.floor(Math.min(len, b.byteLength - p - 8) / (bps * fmt.ch));
        const s = new Float32Array(frames);
        for (let i = 0; i < frames; i++) {
          const o = p + 8 + i * bps * fmt.ch;
          s[i] = fmt.tag === 3 ? b.getFloat32(o, true) : bps === 2 ? b.getInt16(o, true) / 32768 : bps === 3 ? ((b.getUint8(o) | (b.getUint8(o + 1) << 8) | (b.getInt8(o + 2) << 16)) / 8388608) : b.getInt32(o, true) / 2147483648;
        }
        return { duration: frames / fmt.rate, channels: fmt.ch, rate: fmt.rate, ch0: s };
      }
      p += 8 + len + (len & 1);
    }
    throw new Error("no PCM in WAV");
  }
  async function soundOf(file, fmt) {
    let s;
    try {
      const ctx = new OfflineAudioContext(1, 1, 44100);
      const buf = await ctx.decodeAudioData(await file.arrayBuffer());
      s = { duration: buf.duration, channels: buf.numberOfChannels, rate: buf.sampleRate, ch0: buf.getChannelData(0), by: "browser" };
    } catch {
      s = { ...(await wavPcm(fmt === "wav" ? file : (await engine({ format: "wav" }, file))[0])), by: "engine" };
    }
    // Frequency from zero crossings in the middle, away from encoder padding at the ends.
    const a = Math.floor(s.rate * 0.4), z = Math.max(a + 1, s.ch0.length - Math.floor(s.rate * 0.4));
    let cross = 0, peak = 0;
    for (let i = a + 1; i < z; i++) { if ((s.ch0[i - 1] < 0) !== (s.ch0[i] < 0)) cross++; peak = Math.max(peak, Math.abs(s.ch0[i])); }
    const freq = cross / 2 / ((z - a) / s.rate);
    return { duration: +s.duration.toFixed(3), channels: s.channels, freq: +freq.toFixed(1), peak: +peak.toFixed(3), by: s.by };
  }
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  /** Markup out of the way so words and table rows read as text. */
  function plain(t, fmt) {
    // Typst output keeps all document text in string literals: #"apple";
    if (fmt === "typst") t = (t.match(/#"((?:[^"\\]|\\.)*)"/g) || []).map((x) => x.slice(2, -1)).join("\n");
    if (["html", "xml", "svg"].includes(fmt)) t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, g) => (g[0] === "#" ? String.fromCodePoint(parseInt(g.slice(1).replace(/^x/i, ""), /^#x/i.test(g) ? 16 : 10)) : ENT[g] || m));
    return t.replace(/[ \t]+/g, " ");
  }
  async function textOf(file, fmt) {
    if (TEXTUAL.has(fmt)) return plain(await file.text(), fmt);
    if (fmt === "pdf") return (await (await engine(tool("pdf.extract-text"), file))[0].text());
    if (fmt === "pptx" || fmt === "odp") return (await (await engine(tool("slides.extract-text"), file))[0].text());
    if (["docx", "odt", "epub", "doc"].includes(fmt)) return (await (await engine({ format: "txt" }, file))[0].text());
    if (["xlsx", "ods", "parquet", "xls"].includes(fmt)) return (await (await engine({ format: "csv" }, file))[0].text());
    return null;
  }
  const fam = (rep) => Object.assign({}, ...Object.entries(rep || {}).filter(([k, v]) => v && typeof v === "object" && !Array.isArray(v) && k !== "flags").map(([, v]) => v));

  /** Everything the checks look at, for one file of format `fmt`. Errors become `errors` entries, never throws. */
  async function inspect(file, fmt) {
    const f = { size: file.size, errors: [] };
    const k = kind(fmt);
    const tryDo = async (what, fn) => { try { return await fn(); } catch (e) { f.errors.push(`${what}: ${e.code || ""} ${e.message}`.trim()); return null; } };
    const rep = await tryDo("probe", () => probe(file));
    if (rep) {
      const d = fam(rep);
      f.format = rep.format;
      f.meta = { title: d.title || null, author: d.author || null };
      f.pages = d.pages ?? d.slides ?? null;
      f.width = d.width ?? null; f.height = d.height ?? null;
      f.duration = d.duration ?? null; f.frames = d.frames ?? null;
      f.tags = d.tags || null; f.orientation = d.orientation ?? null; f.exif = d.exif ?? null;
      f.vcodec = d.video_codec || null; f.acodec = d.audio_codec || null;
      f.family = d.family || null; f.glyphs = d.glyph_count ?? null;
      f.entries = d.entries ?? null;
    }
    if (k === "doc" || k === "pdf" || k === "slides" || k === "sheet" || k === "data" || fmt === "svg") f.text = await tryDo("text", () => textOf(file, fmt));
    if (k === "raster" || k === "svg") f.px = await tryDo("pixels", () => pixelsOf(file, fmt));
    if (k === "audio") f.sound = await tryDo("sound", () => soundOf(file, fmt));
    if (k === "video") {
      f.px = await tryDo("frame", async () => pixelsOf((await engine({ format: "png", pipeline: { steps: [{ tool: "video.thumbnail", opts: { time: 0.5 } }] } }, file))[0], "png"));
    }
    if (k === "archive" || k === "compressed") {
      const got = await tryDo("extract", () => engine(tool("archive.extract"), file));
      if (got) f.files = await Promise.all(got.map(async (g) => ({ name: g.name, size: g.size, text: g.size < 20000 ? await g.text() : "" })));
    }
    return f;
  }

  /* ---------------------------------------------------------------- expectations */
  const rowRe = (n, q) => new RegExp(`${n}[\\s\\S]{0,60}?(^|[^0-9.])${q}(\\.0+)?([^0-9]|$)`, "m");
  const hasRows = (t) => !!t && ROWS.every(([n, q]) => rowRe(n, q).test(t));
  /** What a conversion of this source must keep, from what the source itself holds. */
  function expect(src, fmt) {
    const e = { from: fmt };
    if (src.text && fmt !== "svg") {
      const words = WORDS.filter((w) => src.text.toLowerCase().includes(w.toLowerCase()));
      if (words.length) e.words = words;
      if (hasRows(src.text)) e.rows = true;
    }
    if (src.meta && (src.meta.title || src.meta.author) && META_HOLDS.has(fmt)) e.meta = { ...src.meta };
    if (src.px && kind(fmt) !== "video") e.image = { quads: src.px.quads, aspect: src.px.w / src.px.h };
    if (kind(fmt) === "video") e.video = { w: src.width, h: src.height, duration: src.duration, quads: src.px && src.px.quads, title: src.tags && src.tags.title };
    if (src.sound) e.sound = { duration: src.sound.duration, freq: src.sound.freq, channels: src.sound.channels, tags: src.tags && src.tags.title ? { title: src.tags.title, artist: src.tags.artist } : null };
    if (src.files) e.files = src.files.map((x) => ({ name: x.name, text: x.text && x.text.includes("quokka") ? "quokka" : null }));
    if (src.family) e.font = { family: src.family, glyphs: src.glyphs };
    if ((fmt === "pdf" || kind(fmt) === "slides") && src.pages) e.pages = src.pages;
    return e;
  }
  /** What the next step of a chain must still keep after converting `from` to `to`. */
  function carry(e, from, to) {
    const n = { from: to };
    const kt = kind(to);
    const textual = ["doc", "pdf", "sheet", "data"].includes(kt);
    if (e.words && textual) n.words = e.words;
    if (e.rows && textual) n.rows = true;
    if (e.meta && META_HOLDS.has(to)) n.meta = e.meta;
    if ((e.words || e.rows || e.rendered) && (kt === "raster" || kt === "svg")) n.rendered = true;
    if (e.rendered && (kt === "raster" || kt === "svg" || to === "pdf")) n.rendered = true;
    if (e.image) {
      if (kt === "raster" || kt === "svg") n.image = e.image;
      else if (to === "pdf") n.colours = e.image.quads;
      else if (kt === "video") n.video = { quads: e.image.quads };
    }
    if (e.colours && (kt === "raster" || kt === "svg" || to === "pdf")) n.colours = e.colours;
    if (e.video) {
      if (kt === "video") n.video = e.video;
      else if (kt === "raster") n.image = { quads: e.video.quads, aspect: e.video.w / e.video.h };
      else if (kt === "audio") n.sound = { duration: e.video.duration, freq: 440, channels: null, tags: null };
    }
    if (e.sound && kt === "audio") n.sound = { ...e.sound, tags: e.sound.tags && TAG_HOLDS.has(to) ? e.sound.tags : null };
    if (e.files && (kt === "archive" || kt === "compressed")) n.files = e.files;
    if (e.font && kt === "font") n.font = e.font;
    if (e.pages && ["pdf", "doc", "slides"].includes(kind(e.from)) && (to === "pdf" || kt === "raster" || kt === "svg")) n.pages = e.pages;
    return n;
  }
  const near = (a, b, tol) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= tol);
  /** Problems with output facts `f` (format `to`) against expectation `e`. */
  function check(e, f, to, many) {
    const p = [];
    if (f.errors.length) p.push(...f.errors.map((x) => `cannot inspect: ${x}`));
    if (!f.size) p.push("empty file");
    // Uncompressed pictures and sound are as large as their pixels and samples; anything else stays small.
    const cap = f.px && ["bmp", "tiff", "qoi", "ico"].includes(to) ? f.px.w * f.px.h * 4 * 1.1 + 65536 : f.sound && to === "wav" ? 48000 * 8 * (f.sound.duration + 1) : MAX_BYTES;
    if (f.size > Math.max(MAX_BYTES, cap)) p.push(`${(f.size / 1048576).toFixed(1)} MB is too large for this input`);
    const kt = kind(to);
    if (e.words) {
      if (f.text == null) p.push("no text could be read");
      else {
        const lost = e.words.filter((w) => !f.text.toLowerCase().includes(w.toLowerCase()));
        if (lost.length) p.push(`text lost: ${lost.join(", ")}`);
      }
    }
    if (e.rows && f.text != null && !hasRows(f.text)) p.push("table rows lost (name → qty)");
    if (e.meta && META_HOLDS.has(to) && f.meta) {
      if (e.meta.title && f.meta.title !== e.meta.title) p.push(`title “${e.meta.title}” became “${f.meta.title}”`);
      if (e.meta.author && f.meta.author !== e.meta.author && to !== "pdf") p.push(`author “${e.meta.author}” became “${f.meta.author}”`);
    }
    if (e.image && f.px) {
      const a = f.px.w / f.px.h;
      if (Math.abs(a - e.image.aspect) / e.image.aspect > 0.04) p.push(`shape ${f.px.w}x${f.px.h}, expected aspect ${e.image.aspect.toFixed(3)}`);
      else if (!f.px.quads.every((q, i) => near(q, e.image.quads[i], 56))) p.push(`colours ${JSON.stringify(f.px.quads)} expected ${JSON.stringify(e.image.quads)}`);
    }
    if ((e.image || e.rendered || e.colours) && (kt === "raster" || kt === "svg") && !f.px) p.push("picture not decodable");
    if (e.rendered && f.px && !(f.px.ink > 0.0002)) p.push("blank page image");
    if (e.colours && f.px && !e.colours.every((c) => f.px.colours.some((h) => near(h, c, 60)))) p.push(`picture colours missing: has ${JSON.stringify(f.px.colours.slice(0, 8))}`);
    if (e.colours && to === "pdf" && !(f.pages >= 1)) p.push("PDF has no pages");
    if (e.video && kt === "video") {
      if (e.video.w && (f.width !== e.video.w || f.height !== e.video.h)) p.push(`video ${f.width}x${f.height}, source ${e.video.w}x${e.video.h}`);
      if (e.video.duration && !(Math.abs(f.duration - e.video.duration) <= Math.max(0.3, e.video.duration * 0.06))) p.push(`video lasts ${f.duration} s, source ${e.video.duration} s`);
      if (e.video.quads && !(f.px && f.px.quads.every((q, i) => near(q, e.video.quads[i], 56)))) p.push(`frame colours ${f.px ? JSON.stringify(f.px.quads) : "unreadable"}`);
      if (e.video.title && !(f.tags && f.tags.title === e.video.title)) p.push(`title tag “${e.video.title}” lost`);
    }
    if (e.sound && kt === "audio") {
      const s = f.sound;
      if (!s) p.push("sound not decodable");
      else {
        if (e.sound.duration && !(Math.abs(s.duration - e.sound.duration) <= Math.max(0.25, e.sound.duration * 0.05))) p.push(`lasts ${s.duration} s, source ${e.sound.duration} s`);
        if (!(Math.abs(s.freq - e.sound.freq) <= e.sound.freq * 0.03)) p.push(`tone ${s.freq} Hz, expected ${e.sound.freq} Hz`);
        if (!(s.peak > 0.05)) p.push(`silent (peak ${s.peak})`);
        if (e.sound.channels && s.channels !== e.sound.channels) p.push(`${s.channels} channels, source ${e.sound.channels}`);
        if (e.sound.tags && TAG_HOLDS.has(to)) {
          const t = f.tags || {};
          if (t.title !== e.sound.tags.title || t.artist !== e.sound.tags.artist) p.push(`tags ${JSON.stringify({ title: t.title, artist: t.artist })}, source ${JSON.stringify(e.sound.tags)}`);
        }
      }
    }
    if (e.files && (kt === "archive" || kt === "compressed")) {
      if (!f.files) p.push("archive not readable");
      else for (const x of e.files) {
        const got = f.files.find((y) => y.name === x.name || y.name.endsWith(`/${x.name}`));
        if (!got) p.push(`entry ${x.name} missing (has ${f.files.map((y) => y.name).join(", ")})`);
        else if (x.text && !got.text.includes(x.text)) p.push(`entry ${x.name} content changed`);
      }
    }
    if (e.font && kt === "font" && (f.family !== e.font.family || f.glyphs !== e.font.glyphs)) p.push(`font ${f.family}/${f.glyphs} glyphs, source ${e.font.family}/${e.font.glyphs}`);
    if (e.pages && to === "pdf" && f.pages !== e.pages) p.push(`${f.pages} pages, source ${e.pages}`);
    if (e.pages && (kt === "raster" || kt === "svg") && many != null && many !== e.pages) p.push(`${many} page images, source ${e.pages} pages`);
    return p;
  }

  /* ---------------------------------------------------------------- conversions */
  // A plain-text file that holds only a table (a sheet through HTML or Markdown to text) is tab-separated, and a sniff cannot tell it from a TSV; its rows are still checked.
  const SAME = { tgz: ["gz"], tbz2: ["bz2"], txz: ["xz"], tzst: ["zstd"], "audio-track": ["m4a", "opus", "ogg", "mp4"], ogg: ["opus"], m4a: ["mp4"], txt: ["markdown", "tsv"], markdown: ["txt"], mov: ["mp4"], webm: ["mkv"], mkv: ["webm"], ndjson: ["json"] };
  const same = (want, got) => want === got || (SAME[want] || []).includes(got);
  function put(name, b64) {
    const bin = atob(b64); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    files.set(name, new File([u], name));
  }
  async function detect(name) { return OXI_CONVERT.detect(files.get(name)); }
  async function sourceFacts(name) {
    if (!facts.has(name)) {
      const f = files.get(name);
      const fmt = await OXI_CONVERT.detect(f);
      // HEIC is decoded by the browser into a PNG first; its picture is the PNG fixture's.
      const fa = fmt === "heic" ? { ...(await inspect(files.get("photo.png"), "png")), size: f.size, meta: null } : await inspect(f, fmt);
      facts.set(name, { fmt, facts: fa, exp: expect(fa, fmt) });
    }
    return facts.get(name);
  }
  async function targets(name) {
    const t0 = performance.now();
    const list = await OXI_CONVERT.targets(files.get(name));
    return { ms: Math.round(performance.now() - t0), from: await detect(name), list: list.map((t) => t.format) };
  }
  /** Convert through the user's path, then check every output (first 3). `exp` defaults to the source's own. */
  async function convertChecked(file, to, exp, key) {
    const t0 = performance.now();
    let r;
    const job = OXI_CONVERT.convert(file, to, {});
    try { r = await timed(job, 120000, "conversion", () => job.cancel && job.cancel()); } catch (e) {
      return { ok: false, code: e.code || "E-?", message: e.message, hint: e.hint || null, ms: Math.round(performance.now() - t0) };
    }
    const ms = Math.round(performance.now() - t0);
    const problems = [];
    const info = [];
    const many = r.files.length;
    for (const o of r.files.slice(0, 3)) {
      const fmt = same(to, o.format) ? to : o.format;
      const file2 = new File([o.blob], o.name);
      const fa = await inspect(file2, to === "audio-track" ? fmt : to);
      if (fa.format && !same(to, fa.format)) problems.push(`${o.name} probes as ${fa.format}`);
      for (const x of check(carry(exp, exp.from, to), fa, to === "audio-track" ? fmt : to, many)) problems.push(`${r.files.length > 1 ? `${o.name}: ` : ""}${x}`);
      info.push({ name: o.name, size: o.blob.size, format: fa.format, px: fa.px ? `${fa.px.w}x${fa.px.h}` : null, sound: fa.sound ? `${fa.sound.duration}s ${fa.sound.freq}Hz` : null, pages: fa.pages, meta: fa.meta });
    }
    if (key && r.files[0]) {
      outs.set(key, new File([r.files[0].blob], r.files[0].name));
      exps.set(key, carry(exp, exp.from, to));
    }
    return { ok: problems.length === 0, problems, ms, module: r.module, count: many, info, warnings: (r.warnings || []).slice(0, 3) };
  }
  async function pair(name, to) {
    const s = await sourceFacts(name);
    const r = await convertChecked(files.get(name), to, s.exp, `${name}>${to}`);
    return r;
  }
  /** The output of pair name>mid, its format, and the targets it offers. */
  async function middle(name, mid) {
    const f = outs.get(`${name}>${mid}`);
    if (!f) return null;
    return { name: f.name, from: await OXI_CONVERT.detect(f), list: (await OXI_CONVERT.targets(f)).map((t) => t.format) };
  }
  async function chain(name, mid, to) {
    const f = outs.get(`${name}>${mid}`);
    if (!f) return { ok: false, code: "NO-MIDDLE", message: `${name} → ${mid} has no output` };
    return convertChecked(f, to, exps.get(`${name}>${mid}`));
  }

  /* ---------------------------------------------------------------- hostile input */
  const PLAIN_BAD = /\bat [\w.$<>]+ \(|panicked|unreachable|RuntimeError|\[object |undefined|NaN|TypeError|ReferenceError|wasm-function|stack backtrace/;
  /** A damaged or mislabelled file: it must be refused in a plain sentence with a code, or converted into a valid file. */
  async function hostile(label, file, to) {
    const t0 = performance.now();
    let list = [];
    try { list = (await timed(OXI_CONVERT.targets(file), 20000, "targets")).map((t) => t.format); } catch (e) { return { ok: false, label, problems: [`targets() threw ${e.code || ""} ${e.message}`] }; }
    const want = to && list.includes(to) ? to : list[0];
    if (!want) return { ok: true, label, outcome: "no targets offered", ms: Math.round(performance.now() - t0) };
    let r;
    const job = OXI_CONVERT.convert(file, want, {});
    try { r = await timed(job, 60000, "conversion", () => job.cancel && job.cancel()); } catch (e) {
      const problems = [];
      if (e.code === "HANG") problems.push("hung for 60 s");
      if (!/^E-[A-Z0-9-]+$/.test(String(e.code || ""))) problems.push(`no stable code (${e.code})`);
      const msg = String(e.message || "");
      if (!/^([A-Z“"]|[\w.-]+\.\w+ )/.test(msg) || msg.length < 12 || msg.length > 400 || PLAIN_BAD.test(msg) || PLAIN_BAD.test(String(e.hint || ""))) problems.push(`not a plain sentence: ${msg.slice(0, 160)}`);
      return { ok: problems.length === 0, label, to: want, outcome: "refused", code: e.code, message: msg, hint: e.hint || null, problems, ms: Math.round(performance.now() - t0) };
    }
    // It converted: the download must be a real file of the target format.
    const problems = [];
    for (const o of r.files.slice(0, 2)) {
      const fa = await inspect(new File([o.blob], o.name), want);
      if (!o.blob.size) problems.push("empty download");
      if (!fa.format) problems.push(`download does not probe: ${fa.errors.join("; ")}`);
      else if (!same(want, fa.format)) problems.push(`download probes as ${fa.format}`);
      if (fa.errors.length && fa.format) problems.push(...fa.errors.map((x) => `download unreadable: ${x}`));
    }
    return { ok: problems.length === 0, label, to: want, outcome: "converted", problems, ms: Math.round(performance.now() - t0) };
  }

  /* ---------------------------------------------------------------- the screen a user sees */
  const downloads = [];
  let hooked = false;
  function hookDownloads() {
    if (hooked) return;
    hooked = true;
    const blobs = new Map();
    const mk = URL.createObjectURL;
    URL.createObjectURL = function (b) { const u = mk.call(URL, b); blobs.set(u, b); return u; };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith("blob:")) { downloads.push({ name: this.download, blob: blobs.get(this.href) }); return; }
      return click.call(this);
    };
  }
  async function waitFor(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw Object.assign(new Error(`timed out waiting for ${what}`), { code: "HANG" });
      await sleep(50);
    }
  }
  /** Open Convert anything, add the file, pick `to`, press Convert, then Download; check what was downloaded. */
  async function ui(name, to) {
    hookDownloads();
    const t0 = performance.now();
    try {
      const s = await sourceFacts(name);
      location.hash = "#/";
      await sleep(60);
      location.hash = "#/t/convert-any";
      const root = () => document.querySelector("#sx-tool");
      await waitFor(() => root() && root().querySelector(".cv-targets") && root().querySelector("input[type=file]"), 20000, "the tool");
      const input = root().querySelector("input[type=file]");
      const dt = new DataTransfer();
      dt.items.add(files.get(name));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      const tile = await waitFor(() => root().querySelector(`.cv-target[data-format="${to}"]`), 20000, `the ${to} tile`);
      tile.click();
      await sleep(80);
      const go = await waitFor(() => [...root().querySelectorAll("button")].find((b) => /^Convert( \d+ files)? to /.test(b.textContent.trim()) && !b.disabled) || null, 10000, "the Convert button");
      go.click();
      const res = await waitFor(() => root().querySelector(".cv-res"), 120000, "the result");
      if (res.classList.contains("cv-res--err")) return { ok: false, code: "UI-ERROR", message: res.textContent.trim().slice(0, 300), ms: Math.round(performance.now() - t0) };
      const before = downloads.length;
      const btn = [...res.querySelectorAll("button")].find((b) => /^Download/.test(b.textContent.trim()));
      if (!btn) return { ok: false, code: "UI-NO-DOWNLOAD", message: "no Download button", ms: Math.round(performance.now() - t0) };
      btn.click();
      const got = await waitFor(() => downloads[before], 10000, "the download");
      if (!got.blob) return { ok: false, code: "UI-NO-BLOB", message: "the download has no data" };
      const file = new File([got.blob], got.name);
      const zipped = /\.zip$/i.test(got.name) && to !== "zip";
      const problems = [];
      if (zipped) {
        // Several outputs arrive as one .zip: open it and check each page.
        const inner = await engine(tool("archive.extract"), file);
        for (const f of inner.slice(0, 3)) problems.push(...check(carry(s.exp, s.exp.from, to), await inspect(f, to), to, inner.length).map((x) => `${f.name}: ${x}`));
      } else {
        const fa = await inspect(file, to === "audio-track" ? (await OXI_CONVERT.detect(file)) : to);
        if (fa.format && !same(to, fa.format)) problems.push(`${got.name} probes as ${fa.format}`);
        problems.push(...check(carry(s.exp, s.exp.from, to), fa, to, 1));
      }
      return { ok: problems.length === 0, problems, name: got.name, size: got.blob.size, ms: Math.round(performance.now() - t0) };
    } catch (e) {
      return { ok: false, code: e.code || "E-?", message: e.message, ms: Math.round(performance.now() - t0) };
    }
  }

  return { files, facts, outs, put, ui, detect, targets, sourceFacts, pair, middle, chain, hostile, inspect, expect, carry, check, kind, engine };
})();
