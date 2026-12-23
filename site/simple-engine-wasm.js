/* Oxibench Simple mode · the Rust engine in this browser tab.
 *
 * E.wasm  runs the "wasm:*" tools (PDF, Office, archives, age, audio and video) through
 *         OxiClient (crates/oxi-wasm) in a Web Worker.
 * E.ml    runs the local-ML tools (OCR, background removal, speech to text, AI upscaling)
 *         through the engine's ML module, with model files the user adds once: one press
 *         downloads them from huggingface.co (resumable, SHA-256 checked), or the user picks
 *         the files. They are kept in OPFS (IndexedDB as a fallback).
 * Both draw the same workbench page from a declarative spec (SPECS, ML_SPECS): the drop
 * zone and file list in the main column, options and the engine note in the rail, one
 * primary action, the engine download in bytes and per-file progress in the status line,
 * Cancel, and the outputs through ctx.results (DESIGN.md §3).
 *
 * Nothing is downloaded until a tool is opened: then only engine/manifest.json
 * (a few KB). The engine module itself loads when the user presses Run, and the
 * tool says how big that download is first. Files never leave the tab.
 * Pure vanilla JS, no innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const ENGINE_DIR = "engine/";
  const NATIVE = window.OXI_NATIVE || null; // the desktop app runs its own engine (docs/desktop.md)
  const engineUrl = (p) => new URL(ENGINE_DIR + p, document.baseURI).href;

  /* ------------------------------------------------ manifest & module choice */
  let manifestP = null;
  function loadManifest() {
    if (!manifestP) {
      manifestP = fetch(engineUrl("manifest.json"), { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error(`engine/manifest.json: HTTP ${r.status}`);
          return r.json();
        })
        .then((m) => {
          if (!m || !Array.isArray(m.modules)) throw new Error("engine/manifest.json is not an engine manifest");
          return NATIVE ? NATIVE.manifest(m) : m;
        });
      manifestP.catch(() => { manifestP = null; });
    }
    return manifestP;
  }

  const MULTI_EXT = [[".tar.gz", "tgz"], [".tar.zst", "tzst"], [".tar.xz", "txz"], [".tar.bz2", "tbz2"]];
  function formatOf(manifest, name) {
    const n = String(name || "").toLowerCase();
    for (const [ext, fmt] of MULTI_EXT) if (n.endsWith(ext)) return fmt;
    const dot = n.lastIndexOf(".");
    if (dot < 0) return null;
    const ext = n.slice(dot + 1);
    for (const [fmt, exts] of Object.entries(manifest.formats || {})) if (exts.includes(ext)) return fmt;
    return null;
  }

  /** The module the worker will most likely pick, mirroring crates/oxi-wasm/js/src/select.ts:
   *  modules that have every named tool (or read every input format), write the target,
   *  base modules before secondary ones, smallest first, `all` last. */
  /** Compress PDF: [JPEG quality, highest DPI] for the chosen level. */
  const pdfLevel = (v) => ({ strong: [50, 96], recommended: [75, 150], light: [90, 300] }[v.level] || [Number(v.quality) || 75, Number(v.max_dpi) || 150]);
  function pickModule(manifest, { tools = [], inFmts = [], outFmt = null }) {
    const ok = manifest.modules.filter((m) =>
      tools.every((t) => (m.tools || []).includes(t)) &&
      (tools.length > 0 || inFmts.every((f) => f && (m.reads || []).includes(f))) &&
      (!outFmt || (m.writes || []).includes(outFmt)));
    ok.sort((a, b) => (a.name === "all") - (b.name === "all") || Boolean(a.secondary) - Boolean(b.secondary) || (a.gzip_bytes || a.bytes) - (b.gzip_bytes || b.bytes));
    return ok[0] || null;
  }

  const CACHED_KEY = "oxi-engine-fetched";
  function fetchedBefore() {
    try { return new Set(JSON.parse(localStorage.getItem(CACHED_KEY) || "[]")); } catch { return new Set(); }
  }
  function markFetched(name) {
    if (!name) return;
    try {
      const s = fetchedBefore();
      s.add(name);
      localStorage.setItem(CACHED_KEY, JSON.stringify([...s]));
    } catch { /* storage blocked */ }
  }
  const loadedThisSession = new Set();

  /* ------------------------------------------------ cross-origin isolation fallback
   * Hosts with _headers (Cloudflare Pages) send COOP/COEP themselves. Elsewhere (GitHub
   * Pages) coi-sw.js adds them from the next page load on. Until then the client cancels
   * by restarting its worker, which works the same, only slower. */
  function registerIsolation() {
    try {
      if (NATIVE || window.crossOriginIsolated || !window.isSecureContext || !("serviceWorker" in navigator)) return;
      navigator.serviceWorker.register(new URL("coi-sw.js", document.baseURI), { scope: "./" }).catch(() => {});
    } catch { /* not available */ }
  }

  /* ------------------------------------------------ the client (one per page) */
  let clientP = null, nativeP = null;
  const fetchListeners = new Set();
  function getClient() {
    if (!NATIVE) return wasmClient();
    if (!nativeP) { nativeP = NATIVE.client(wasmClient); nativeP.catch(() => { nativeP = null; }); }
    return nativeP;
  }
  function wasmClient() {
    if (!clientP) {
      clientP = (async () => {
        const mod = await import(engineUrl("js/client.js"));
        const client = new mod.OxiClient({
          baseUrl: engineUrl(""),
          createWorker: () => {
            const w = new Worker(new URL("engine-worker.js", document.baseURI), { type: "module", name: "oxi-engine" });
            w.addEventListener("message", (e) => {
              const d = e.data;
              if (d && d.oxi_fetch) for (const fn of fetchListeners) fn(d.oxi_fetch);
            });
            return w;
          },
        });
        const info = await client.init();
        return { client, info, OxiWasmError: mod.OxiWasmError };
      })();
      clientP.catch(() => { clientP = null; });
    }
    return clientP;
  }

  /* ------------------------------------------------ helpers */
  const MIME = {
    pdf: "application/pdf", svg: "image/svg+xml", png: "image/png", jpeg: "image/jpeg", webp: "image/webp",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    markdown: "text/markdown", csv: "text/csv", txt: "text/plain", json: "application/json",
    zip: "application/zip", tar: "application/x-tar", tgz: "application/gzip", gz: "application/gzip",
    zstd: "application/zstd", "7z": "application/x-7z-compressed", age: "application/octet-stream",
    gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
    wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac",
  };
  const stemOf = (name) => String(name || "file").replace(/\.(tar\.(gz|zst|xz|bz2)|[^.]+)$/i, "") || "file";
  // Engine hints are written for the CLI; say the same thing for this page.
  const webHint = (h) => {
    if (!h) return null;
    const t = String(h)
      .replace(/pass --password,? or set OXI_PASSWORD/i, "check the password field")
      .replace(/oxi models download ([\w-]+)(?: --accept-licence)?/i, "add the $1 model above");
    // Clauses that only make sense on the command line (`oxi probe`, --flags) are dropped.
    const kept = t.split(/(?<=[.;])\s+/).map((part) => {
      const clauses = part.split(/;\s*/).filter((c) => !/`?\boxi [a-z]|(^|\s)--[a-z]/.test(c));
      return clauses.join("; ").replace(/[;,]\s*$/, "");
    }).filter(Boolean).map((x) => (/[.!?]$/.test(x) ? x : `${x}.`));
    return kept.length ? kept.join(" ") : null;
  };
  // A file that cannot be parsed reads as damaged in plain words; the engine's own detail follows.
  const DAMAGED_CODE = /-(NOT-[A-Z]+|DECODE|CORRUPT|TRUNCATED|PARSE|MALFORMED|INVALID|BAD-[A-Z-]+|HEADER|ZIP|XML|EOF)$/;
  const DAMAGED_MSG = /invalid zip|EOCD|unexpected (end|eof)|truncated|malformed|not a valid|corrupt/i;
  const KIND_WORD = { PDF: "PDF", IMAGE: "image", AUDIO: "audio", VIDEO: "video", OFFICE: "document", ARCHIVE: "archive", FONT: "font", SHEET: "spreadsheet", SLIDES: "presentation", TEXT: "text", DATA: "data" };
  /** "a" or "an" as the word is said: abbreviations letter by letter (an MKV, an SVG, a PDF), words by their first sound (a FLAC, an image). */
  function article(w) {
    const first = String(w).split(/\s/)[0];
    if (/^[A-Z0-9.]{2,}$/.test(first) && !/^(FLAC|HEIC|RAR|WOFF2?|JSON|YAML|TOML|ZIP|GIF|WAV|OPUS|OGG)$/.test(first)) return /^[AEFHILMNORSX8]/.test(first) ? "an" : "a";
    return /^[aeiou]/i.test(first) && !/^(uni|use|one)/i.test(first) ? "an" : "a";
  }
  function damagedInfo(e, input) {
    const code = (e && e.code) || "";
    if (/^E-SITE-/.test(code)) return null; // the site's own messages are already plain
    // The engine says "corrupt" (exit code 4) for any input it cannot parse; errors without a kind are judged by their code and words.
    const corrupt = e && (e.kind === "corrupt" || e.exit_code === 4);
    const unknown = e && e.kind == null && e.exit_code == null;
    if (!corrupt && !(unknown && (DAMAGED_CODE.test(code) || DAMAGED_MSG.test(e.message || "")))) return null;
    const ext = String(input || (e && e.input) || "").split(".").pop();
    const fam = (/^E-([A-Z]+)-/.exec(code) || [])[1];
    const what = input && ext && ext !== input ? `${ext.toUpperCase()} file` : `${KIND_WORD[fam] || "file"}${KIND_WORD[fam] ? " file" : ""}`;
    const detail = String((e && e.message) || "").replace(/^\w/, (c) => c.toUpperCase());
    return {
      message: `This file could not be read: it looks damaged, or it is not really ${article(what)} ${what}.`,
      hint: `If it opens elsewhere, export it again and retry.${detail ? ` (Engine: ${detail.replace(/\s*\.$/, "")}.)` : ""}`,
    };
  }
  // A file whose name promises the format the tool needs but whose bytes are something else
  // ("No conversion route from txt to pdf" for a broken .pdf): say that plainly.
  const ALIAS = { jpg: "jpeg", tif: "tiff", htm: "html", md: "markdown", yml: "yaml", oga: "ogg" };
  function mismatchInfo(e, input) {
    if (!e || e.code !== "E-NO-ROUTE" || !input) return null;
    const m = /route from ([\w-]+) to ([\w-]+)/i.exec(e.message || "");
    if (!m) return null;
    const ext = String(input).toLowerCase().split(".").pop();
    const to = m[2].toLowerCase();
    if ((ALIAS[ext] || ext) !== to || m[1].toLowerCase() === to) return null;
    const got = { txt: "plain text", bin: "unknown data", unknown: "unknown data" }[m[1].toLowerCase()] || m[1].toUpperCase();
    return {
      message: `${input} is not really a${/^[aeiou]/i.test(ext) ? "n" : ""} ${ext.toUpperCase()} file: its contents read as ${got}. It may be damaged, or renamed from another kind of file.`,
      hint: "Open it in the app that made it, export it again and retry.",
    };
  }
  const errInfo = (e) => {
    const info = {
      code: (e && e.code) || "E-BROWSER",
      message: (e && e.message) || String(e),
      hint: webHint(e && e.hint),
    };
    return Object.assign(info, damagedInfo(e, e && e.input) || mismatchInfo(e, e && e.input) || {}, friendlyMedia(info));
  };
  /** Plain words for the video errors people meet most (iPhone HEVC). */
  function friendlyMedia({ code, message }) {
    if (code === "E-VIDEO-CODEC-UNSUPPORTED") {
      const c = ((/decode ([\w.-]+)/i.exec(message) || [])[1] || "").toLowerCase();
      const name = c === "hevc" ? "HEVC (H.265)" : c ? c.toUpperCase() : "a codec this engine cannot decode";
      return {
        message: `This video is ${name}${c === "hevc" ? ", the format iPhones record in by default" : ""}. The in-browser engine decodes only H.264, VP8, VP9 and AV1 pictures, so it cannot make a GIF, a thumbnail or frames from this file.`,
        hint: `${c === "hevc" ? "Open this page in Safari, or in Chrome or Edge on a Mac or Windows PC. " : ""}Trim, Convert container, Extract audio and Remove metadata still work on it. To record H.264 on an iPhone: Settings › Camera › Formats › Most Compatible.`,
      };
    }
    if (code === "E-VIDEO-REMUX-CODEC") {
      const m = /^(.+?) (video|audio) cannot go into (\w+)/i.exec(message) || [];
      const codec = m[1] || "This codec";
      const target = (m[3] || "this format").toUpperCase().replace("WEBM", "WebM");
      const holds = target === "WebM" ? "WebM holds only VP8, VP9 and AV1 video with Opus or Vorbis sound"
        : target === "MOV" ? "MOV holds H.264, HEVC and AV1 video with AAC or Opus sound"
        : "MP4 holds H.264, HEVC, AV1 and VP9 video with AAC or Opus sound";
      return {
        message: `This file's ${m[2] || "video"} is ${codec}, which ${target} cannot hold. Converting here copies the ${m[2] || "video"} as it is, without re-encoding.`,
        hint: `${holds}. Pick MKV instead: it holds every codec this page reads${target === "WebM" ? ", and MP4 also holds H.264 and HEVC" : ""}.`,
      };
    }
    if (code === "E-VIDEO-FORMAT") {
      return { message: "This file could not be read as a video: it is not an MP4, MOV, WebM or Matroska file, or it is damaged.", hint: "If it plays elsewhere, export it again as MP4 and retry." };
    }
    if (code === "E-VIDEO-REMUX-PAIR") {
      return { hint: "Pick MP4, MOV, MKV or WebM as the target." };
    }
    // Safety limits: the engine stops before it would use more memory than a tab can safely hold. The CLI hint
    // (a --limit-* flag) means nothing here; say what to change on this page instead.
    if (/^E-LIMIT-/.test(code)) {
      const what = {
        "E-LIMIT-PIXELS": "The picture data is too large to process safely in a browser tab.",
        "E-LIMIT-PAGES": "This document has more pages than a browser tab can safely process.",
        "E-LIMIT-ENTRIES": "This archive holds more files than a browser tab can safely process.",
        "E-LIMIT-DEPTH": "This file is nested too deeply to process safely.",
        "E-LIMIT-RATIO": "This file expands far more than real files do, which is how decompression bombs work, so it was stopped.",
        "E-LIMIT-DECOMPRESSED": "This file unpacks to more data than a browser tab can safely hold.",
        "E-LIMIT-INPUT": "This file is larger than a browser tab can safely process.",
      }[code] || "This file is too large to process safely in a browser tab.";
      const hint = code === "E-LIMIT-PIXELS"
        ? "For a video, use a shorter stretch, a lower frame rate or a smaller width. For an image, shrink it first."
        : "Split the file into smaller parts and run them one at a time.";
      return { message: what, hint };
    }
    return {};
  }

  async function sha256Hex(buf) {
    const h = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /* ------------------------------------------------ tool specs
   * Declarative: the shared runner below draws every spec the same way.
   *   accept, multiple, minFiles   what the drop zone takes
   *   tools                        engine tool ids (or fn(values)), to pick the module
   *   inFmt, outFmt                formats for module choice; outFmt is also "Makes" in About
   *   label                        the primary action (or fn(values))
   *   opts                         fields: { key, label, type: check|range|select|text|color, def,
   *                                choices, min, max, step, fmt, placeholder, inputmode, show(v), remember }
   *   password                     "new" | "open" | "age"
   *   job(values, files)           the job JSON (docs/engine-api.md §3); throw siteErr for bad input
   *   render                       "inspect" (key/value tables) | "ocr-text"; more: extra inspect jobs
   *   preview                      show the first result large (image, audio, video)
   *   scrub                        { field: label } buttons that copy the input player's time
   *   manual                       never run on its own when opened with a file
   *   sample                       our own "Try a sample" generator (see SAMPLES) */
  const PDF_IN = ".pdf,application/pdf";
  const VIDEO_IN = ".mp4,.m4v,.mov,.webm,.mkv,video/*";
  const AUDIO_IN = ".mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,audio/*";
  const DOC_IN = ".docx,.odt,.rtf,.epub,.html,.htm";
  const siteErr = (code, message, hint) => Object.assign(new Error(message), { code, hint: hint || null });
  /** "83.5", "1:23.5" or "1:02:03" to seconds as a string, or "" for blank. */
  function parseTime(s) {
    const t = String(s == null ? "" : s).trim();
    if (!t) return "";
    const parts = t.split(":");
    const ok = parts.length <= 3 && parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$|^\.\d+$/ : /^\d+$/).test(p))
      && parts.slice(1).every((p) => Number(p) < 60);
    if (!ok) throw siteErr("E-SITE-TIME", `“${t}” is not a time. Use seconds (83.5) or minutes:seconds (1:23.5).`);
    const sec = parts.reduce((acc, p) => acc * 60 + Number(p), 0);
    return String(Math.round(sec * 1000) / 1000);
  }
  /** Seconds to "m:ss.s" (the form parseTime reads back). */
  function fmtTime(sec) {
    const t = Math.max(0, Math.round(Number(sec) * 10) / 10);
    const m = Math.floor(t / 60);
    const s = (t - m * 60).toFixed(1).replace(/\.0$/, "");
    return m ? `${m}:${s.padStart(s.includes(".") ? 4 : 2, "0")}` : s;
  }
  /** The named time fields that are filled in, as engine options (seconds). */
  function timeOpts(v, keys) {
    const o = {};
    for (const k of keys) { const t = parseTime(v[k]); if (t !== "") o[k] = t; }
    return o;
  }
  /** Video to GIF: an exact start and length (no keyframe snap), frame rate and width. */
  function gifOpts(v, cut) {
    const o = { fps: Number(v.fps) || 15, width: Number(v.width) || 480 };
    if (!cut) return o;
    const t = timeOpts(v, ["start", "duration"]);
    if (!(Number(t.duration) > 0)) throw siteErr("E-SITE-TIME", "Enter how many seconds the GIF should last, for example 3.");
    if (Number(t.duration) > 60) throw siteErr("E-SITE-TIME", "Keep the GIF to 60 seconds or less: longer GIFs get very large. Use Trim video for long clips.");
    o.duration = String(t.duration);
    if (Number(t.start) > 0) o.start = String(t.start);
    return o;
  }
  /** A start/end pair: at least one cut, and the end after the start. */
  function cutOpts(v) {
    const o = timeOpts(v, ["start", "end"]);
    if (!(Number(o.start) > 0) && !o.end) throw siteErr("E-SITE-TIME", "Enter a start after 0 or an end time: as it is, nothing would be cut.");
    if (!(Number(o.start) > 0)) delete o.start;
    if (o.end && Number(o.end) <= Number(o.start || 0)) throw siteErr("E-SITE-TIME", "The end must come after the start.");
    return o;
  }
  /** Trim's start and end describe the whole file (start 0, no end): nothing to cut yet. Bad text is left to run(). */
  function noCut(v) {
    try {
      const st = parseTime(v.start), en = parseTime(v.end);
      return !(Number(st) > 0) && en === "" ? "Choose the part to keep" : null;
    } catch { return null; }
  }
  /** Compress video's size goal in bytes, or 0 for "set by quality". */
  function goalBytes(v) {
    if (!v.goal || v.goal === "0") return 0;
    const mb = v.goal === "custom" ? Number(v.goal_mb) : Number(v.goal);
    if (!(mb >= 0.1 && mb <= 4000)) throw siteErr("E-SITE-SIZE", "Largest file size: a number of megabytes from 0.1 to 4000.");
    return Math.round(mb * 1e6);
  }
  /** Convert audio's extra processing, from the fields under More options. */
  function audioSteps(v) {
    const steps = [];
    if (v.rate && v.rate !== "keep") steps.push({ tool: "audio.resample", opts: { rate: Number(v.rate) } });
    if (v.channels && v.channels !== "keep") steps.push({ tool: "audio.channels", opts: { mode: v.channels } });
    if (v.loudness && v.loudness !== "off") steps.push({ tool: "audio.normalize", opts: { target: Number(v.loudness), true_peak: -1 } });
    return steps;
  }
  /** Fade lengths typed under More options (Trim audio). */
  function trimFades(v) {
    const o = timeOpts(v, ["fade_in", "fade_out"]);
    for (const k of ["fade_in", "fade_out"]) if (!(Number(o[k]) > 0)) delete o[k];
    return o;
  }
  function csvJob(v, sheet) {
    const opts = {};
    if (sheet) opts.sheet = sheet;
    if (v.delimiter && v.delimiter !== ",") opts.delimiter = v.delimiter;
    if (v.bom) opts.bom = true;
    const job = { format: "csv" };
    if (Object.keys(opts).length) job.convert_opts = opts;
    return job;
  }
  const TIME = (key, label, def, extra) => Object.assign({ key, label, type: "text", def, placeholder: "e.g. 1:23.5", inputmode: "decimal", remember: false }, extra || {});
  const IMG_OUT = { key: "img", label: "Image format", type: "select", def: "png", choices: [["png", "PNG (sharp)"], ["jpeg", "JPEG (smaller)"]] };
  // The engine writes WAV, FLAC, Ogg Vorbis, Opus and MP3; M4A and AAC can be read but not written.
  const AUDIO_OUT = { key: "out", label: "Save as", type: "select", def: "auto", choices: [["auto", "Same as input (M4A → WAV)"], ["wav", "WAV"], ["mp3", "MP3"], ["flac", "FLAC"], ["ogg", "Ogg Vorbis"], ["opus", "Opus"]] };
  const AUDIO_WRITES = new Set(["wav", "flac", "ogg", "oga", "opus", "mp3"]);
  /** Encoder settings for the audio formats that have them (passed to the implicit encode step). */
  const AUDIO_QUALITY = [
    { key: "mp3_bitrate", label: "MP3 bitrate", type: "select", def: "192", choices: [["128", "128 kbit/s (small)"], ["192", "192 kbit/s (good)"], ["256", "256 kbit/s"], ["320", "320 kbit/s (best)"]], show: (v) => (v.to || v.out) === "mp3" },
    { key: "opus_bitrate", label: "Opus bitrate", type: "select", def: "96", choices: [["48", "48 kbit/s (speech)"], ["96", "96 kbit/s (music)"], ["128", "128 kbit/s"], ["192", "192 kbit/s (best)"]], show: (v) => (v.to || v.out) === "opus" },
    { key: "ogg_quality", label: "Ogg Vorbis quality", type: "select", def: "5", choices: [["3", "3 (small)"], ["5", "5 (good)"], ["7", "7"], ["9", "9 (best)"]], show: (v) => (v.to || v.out) === "ogg" },
  ];
  function audioConvertOpts(v, format) {
    if (format === "mp3") return { bitrate: Number(v.mp3_bitrate) };
    if (format === "opus") return { bitrate: Number(v.opus_bitrate) };
    if (format === "ogg") return { quality: Number(v.ogg_quality) };
    return null;
  }
  const extOf = (name) => { const n = String(name || "").toLowerCase(); const i = n.lastIndexOf("."); return i < 0 ? "" : n.slice(i + 1); };
  /** Suffix for an output that would otherwise carry its input's exact name. */
  const OUT_SUFFIX = {
    "pdf-compress": "-compressed", "pdf-protect": "-protected", "pdf-unlock": "-unlocked", "pdf-strip": "-clean",
    "video-trim": "-trimmed", "video-compress": "-compressed", "video-strip": "-clean",
    "audio-trim": "-trimmed", "audio-fade": "-faded", "audio-volume": "-volume", "audio-normalize": "-normalized",
    "audio-silence": "-no-silence", "audio-resample": "-resampled", "audio-tags": "-tagged", "audio-strip": "-clean",
    "audio-convert": "-converted", "video-convert": "-converted", "apple-ocr-pdf": "-searchable", "apple-lift": "-cutout",
  };
  /** "a.tar.gz" + "-x" → "a-x.tar.gz". */
  function withSuffix(name, suffix) {
    const m = /\.(tar\.(gz|zst|xz|bz2)|[^.]+)$/i.exec(name);
    return m ? `${name.slice(0, m.index)}${suffix}${m[0]}` : `${name}${suffix}`;
  }
  /** Keep names in one result list distinct: "a.webp", "a-2.webp". */
  function uniqueName(name, used) {
    let n = name, k = 2;
    while (used.has(n.toLowerCase())) n = withSuffix(name, `-${k++}`);
    used.add(n.toLowerCase());
    return n;
  }
  /** An audio edit. "Same as input" names the input's own format when every file has the
   *  same writable one, so the encoder settings apply (the engine takes convert_opts only
   *  with an explicit format); mixed inputs keep their formats with default settings. */
  function audioJob(v, files, steps) {
    let format = v.out;
    if (format === "auto") {
      const exts = [...new Set(files.map((f) => { const e = extOf(f.name); return e === "oga" ? "ogg" : e; }))];
      format = exts.every((e) => AUDIO_WRITES.has(e)) ? (exts.length === 1 ? exts[0] : null) : "wav";
    }
    const job = { pipeline: { steps } };
    if (format) job.format = format;
    const enc = format ? audioConvertOpts(v, format) : null;
    if (enc) job.convert_opts = enc;
    return job;
  }
  /** Archive outputs: the long extensions people know (.tar.gz, not .tgz), and "archive" for several files. */
  const LONG_EXT = { tgz: "tar.gz", tzst: "tar.zst", txz: "tar.xz", tbz2: "tar.bz2" };
  function archiveName(name, inputs) {
    const n = String(name);
    // The engine now names outputs archive.tar.gz etc.; older builds used .tgz. Handle both.
    const multi = MULTI_EXT.find(([e]) => n.toLowerCase().endsWith(e));
    const ext = multi ? multi[0].slice(1) : extOf(n);
    const stem = inputs.length > 1 ? "archive" : n.slice(0, -(ext.length + 1));
    return `${stem}.${multi ? ext : (LONG_EXT[ext] || ext)}`;
  }
  const PAGES_RE = /^\s*\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*\s*$/;
  const SPECS = {
    "pdf-compress": {
      accept: PDF_IN, multiple: true, tools: ["pdf.compress"], label: "Compress", keepSmaller: true,
      opts: [
        { key: "level", label: "Compression", type: "select", def: "recommended", choices: [["strong", "Strong (96 DPI, 50 %)"], ["recommended", "Recommended (150 DPI)"], ["light", "Light, for print (300 DPI)"], ["custom", "Custom…"]] },
        { key: "quality", label: "Image quality", type: "range", min: 10, max: 100, def: 75, fmt: (x) => `${x}%`, show: (v) => v.level === "custom" },
        { key: "max_dpi", label: "Downsample images above", type: "select", def: "150", choices: [["300", "300 DPI (print)"], ["150", "150 DPI (screen)"], ["96", "96 DPI (smallest)"]], show: (v) => v.level === "custom" },
      ],
      job: (v) => {
        const [quality, max_dpi] = pdfLevel(v);
        return { pipeline: { steps: [{ tool: "pdf.compress", opts: { quality, max_dpi } }] } };
      },
      // The browser's pdf module has no JPEG codec, so photos are re-encoded here, with the browser's own.
      post: async (outs, v, { setBusy, cancelled }) => {
        await window.OXI_TOOL_CODE("pdf");
        const C = window.OXI_PDF_CORE;
        if (!C || typeof C.recompressImages !== "function") return null;
        const [quality, maxDpi] = pdfLevel(v);
        let photos = 0;
        for (const o of outs) {
          setBusy("Re-encoding photos…", null);
          const r = await C.recompressImages(new Uint8Array(o.data), { quality, maxDpi, cancelled, progress: (d, t) => setBusy(`Photo ${d} of ${t}…`, d / t) });
          if (r) { o.data = r.bytes; photos += r.changed; }
        }
        return { handled: /no JPEG codec/i, note: photos ? ` ${photos} photo${photos === 1 ? "" : "s"} re-encoded at ${quality} % and up to ${maxDpi} DPI.` : "" };
      },
    },
    "pdf-protect": {
      accept: PDF_IN, multiple: true, tools: ["pdf.protect"], password: "new", label: "Protect", manual: true,
      help: "If you forbid printing, copying or editing, nobody can lift those limits later.",
      opts: [
        { key: "no_print", label: "Forbid printing", type: "check" },
        { key: "no_copy", label: "Forbid copying text", type: "check" },
        { key: "no_modify", label: "Forbid editing", type: "check" },
      ],
      job: (v) => {
        const opts = { user_password: v.password };
        for (const k of ["no_print", "no_copy", "no_modify"]) if (v[k]) opts[k] = true;
        return { pipeline: { steps: [{ tool: "pdf.protect", opts }] } };
      },
    },
    "pdf-unlock": {
      accept: PDF_IN, multiple: true, tools: ["pdf.unlock"], password: "open", label: "Unlock", manual: true,
      job: (v) => ({ password: v.password, pipeline: { steps: [{ tool: "pdf.unlock" }] } }),
    },
    "pdf-to-svg": {
      accept: PDF_IN, tools: ["pdf.to-svg"], fonts: true, label: "Convert to SVG",
      opts: [{ key: "pages", label: "Pages (blank = all)", type: "text", def: "", placeholder: "e.g. 1-3, 7", remember: false }],
      job: (v) => {
        const pages = String(v.pages || "").trim();
        if (pages && !PAGES_RE.test(pages)) throw siteErr("E-SITE-PAGES", `“${pages}” is not a page list. Use numbers and ranges such as 1-3, 7.`);
        return { pipeline: { steps: [{ tool: "pdf.to-svg", opts: pages ? { pages: pages.replace(/\s+/g, "") } : {} }] } };
      },
    },
    "pdf-to-word": {
      accept: PDF_IN, multiple: true, inFmt: "pdf", outFmt: "docx", label: "Convert to Word",
      job: () => ({ format: "docx" }),
    },
    "pdf-strip": {
      accept: PDF_IN, multiple: true, tools: ["pdf.strip"], label: "Clean",
      opts: [{ key: "keep_metadata", label: "Keep title and author (remove only scripts, attachments, thumbnails)", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.strip", opts: v.keep_metadata ? { keep_metadata: true } : {} }] } }),
    },
    "docx-to-pdf": {
      accept: DOC_IN, multiple: true, outFmt: "pdf", fonts: true, label: "Convert to PDF", sample: "docx",
      converter: "pdf", job: () => ({ format: "pdf" }),
    },
    "md-to-pdf": {
      accept: ".md,.markdown,.txt", multiple: true, outFmt: "pdf", fonts: true, label: "Convert to PDF",
      converter: "pdf", job: () => ({ format: "pdf" }),
    },
    "docx-to-md": {
      accept: DOC_IN, multiple: true, outFmt: "markdown", label: "Convert to Markdown", sample: "docx",
      job: () => ({ format: "markdown" }),
    },
    "pptx-to-pdf": {
      accept: ".pptx,.odp", multiple: true, outFmt: "pdf", fonts: true, label: "Convert to PDF", sample: "pptx",
      converter: "pdf", job: () => ({ format: "pdf" }),
    },
    "xlsx-to-csv": {
      accept: ".xlsx,.ods,.tsv", multiple: true, outFmt: "csv", label: "Convert to CSV", sample: "xlsx", sheets: true,
      opts: [
        { key: "sheet", label: "Sheet", type: "select", def: "", remember: false, choices: [["", "First sheet"]] },
        { key: "delimiter", label: "Delimiter", type: "select", def: ",", choices: [[",", "Comma"], [";", "Semicolon (Excel in much of Europe)"], ["tab", "Tab"], ["|", "Pipe"]] },
        { key: "bom", label: "Mark as UTF-8 so Excel shows accents right", type: "check", more: true },
      ],
      job: (v) => csvJob(v, v.sheet === "*" ? v.__sheets[0] : v.sheet),
      // "All sheets": one more run per further sheet, each file named after its sheet.
      rest: (v) => (v.sheet === "*" ? v.__sheets.slice(1).map((n) => ({ job: csvJob(v, n), label: n })) : []),
      firstLabel: (v) => (v.sheet === "*" ? v.__sheets[0] : null),
    },
    "tar-create": {
      multiple: true, tools: ["archive.create"], minFiles: 1, label: "Create archive", rename: archiveName,
      opts: [
        { key: "format", label: "Archive", type: "select", def: "tgz", choices: [["tgz", ".tar.gz (works everywhere)"], ["tar", ".tar (no compression)"], ["tzst", ".tar.zst (fast, small)"], ["txz", ".tar.xz (smallest, slow)"], ["tbz2", ".tar.bz2"], ["7z", ".7z"]] },
        { key: "level", label: "Compression", type: "range", min: 0, max: 9, def: 6, fmt: (x) => (Number(x) === 0 ? "0 (store)" : Number(x) === 9 ? "9 (smallest)" : String(x)), show: (v) => v.format !== "tar" },
      ],
      job: (v) => ({ pipeline: { steps: [{ tool: "archive.create", opts: v.format === "tar" ? { format: "tar" } : { format: v.format, level: Number(v.level) } }] } }),
    },
    "7z-extract": {
      accept: ".7z,.zip,.tar,.tgz,.gz,.zst,.tzst,.xz,.txz,.bz2,.tbz2,.tbz", tools: ["archive.extract"], label: "Extract", sample: "zip",
      opts: [{ key: "zpass", label: "Password (only if the archive has one)", type: "password" }],
      job: (v) => Object.assign({ pipeline: { steps: [{ tool: "archive.extract", opts: { skip_unsafe: true } }] } }, v.zpass ? { password: v.zpass } : {}),
    },
    "zstd-compress": {
      multiple: true, tools: ["archive.create"], label: "Compress", rename: archiveName,
      opts: [{ key: "level", label: "Level", type: "range", min: 0, max: 9, def: 6, fmt: (x) => (Number(x) === 0 ? "0 (fastest)" : Number(x) === 9 ? "9 (smallest)" : String(x)) }],
      // Several files go into one .tar.zst (a bare .zst holds a single file).
      job: (v, files) => ({ pipeline: { steps: [{ tool: "archive.create", opts: { format: files.length > 1 ? "tzst" : "zstd", level: Number(v.level) } }] } }),
    },
    "age-encrypt": {
      multiple: true, tools: (v) => [v.mode === "decrypt" ? "crypto.decrypt" : "crypto.encrypt"], password: "age", manual: true,
      label: (v) => (v.mode === "decrypt" ? "Decrypt" : "Encrypt"),
      job: (v, files) => {
        if (v.mode === "decrypt") {
          const plain = (files || []).find((f) => !/\.age$/i.test(f.name));
          if (plain) throw siteErr("E-SITE-NOT-AGE", `${plain.name} is not an .age file. Remove it, or switch to Encrypt.`);
          return { password: v.password, pipeline: { steps: [{ tool: "crypto.decrypt" }] } };
        }
        const recipients = String(v.recipients || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
        const bad = recipients.find((r) => !/^age1[02-9ac-hj-np-z]{58}$/.test(r));
        if (bad) throw siteErr("E-SITE-RECIPIENT", `“${bad.length > 24 ? `${bad.slice(0, 24)}…` : bad}” is not an age public key. Keys start with age1 and are 62 characters long.`);
        const opts = {};
        if (v.armor) opts.armor = true;
        if (recipients.length) opts.recipients = recipients;
        const job = { pipeline: { steps: [{ tool: "crypto.encrypt", opts }] } };
        if (!recipients.length) job.password = v.password;
        return job;
      },
    },
    /* ---------------- Audio & Video. Option names are the engine's (Engine.tools() schemas).
     * The `video` module has the containers and the picture codecs (trim, remux, GIF, frames);
     * audio edits run on `audio`; the waveform image needs PNG too, which `ml` has. */
    "video-trim": {
      accept: VIDEO_IN, tools: ["video.trim"], preview: true, label: "Trim", manual: true, sample: "video", sampleValues: { start: "1", end: "2.5" }, ready: noCut,
      help: "The cut can start a second or two early, at the nearest key frame.",
      scrub: { start: "Set start", end: "Set end" }, range: { start: "start", end: "end" },
      opts: [TIME("start", "Start (seconds or m:ss)", "0"), TIME("end", "End (blank = to the end)", "")],
      job: (v) => ({ pipeline: { steps: [{ tool: "video.trim", opts: cutOpts(v) }] } }),
    },
    "video-convert": {
      accept: VIDEO_IN, multiple: true, tools: ["video.remux"], preview: true, label: "Convert", sample: "video",
      opts: [{ key: "format", label: "Convert to", type: "select", def: "auto", choices: [["auto", "Swap (MP4 ↔ MOV, WebM ↔ MKV)"], ["mp4", "MP4"], ["mov", "MOV"], ["mkv", "MKV"], ["webm", "WebM"]] }],
      job: (v, files) => {
        // The engine copies the streams without re-encoding into any of the four
        // containers. When the target cannot hold a codec (H.264 or HEVC in WebM, VP9 in
        // MOV) it refuses, and friendlyMedia explains. Automatic picks the family partner.
        if (v.format === "auto") {
          const partner = (f) => {
            const ext = extOf(f && f.name);
            if (["mp4", "m4v", "mov", "qt"].includes(ext)) return ext === "mov" || ext === "qt" ? "mp4" : "mov";
            if (["webm", "mkv"].includes(ext)) return ext === "webm" ? "mkv" : "webm";
            return null;
          };
          const targets = (files || []).map(partner);
          if (!targets.length || targets.some((t) => !t)) throw siteErr("E-SITE-REMUX", "Automatic needs .mp4, .mov, .webm or .mkv files. Choose the target format instead.");
          if (new Set(targets).size > 1) throw siteErr("E-SITE-REMUX", "These files would go to different formats. Choose the target format instead.");
          return { pipeline: { steps: [{ tool: "video.remux", opts: { format: targets[0] } }] } };
        }
        const same = (files || []).find((f) => extOf(f.name) === v.format || (v.format === "mp4" && extOf(f.name) === "m4v"));
        if (same) throw siteErr("E-SITE-REMUX", `${same.name} is already ${v.format.toUpperCase()}. Choose another format.`);
        return { pipeline: { steps: [{ tool: "video.remux", opts: { format: v.format } }] } };
      },
    },
    "video-extract-audio": {
      accept: VIDEO_IN, multiple: true, tools: ["video.extract-audio"], preview: true, label: "Extract audio", sample: "video",
      opts: [
        { key: "to", label: "Save as", type: "select", def: "track", choices: [["track", "As recorded (no loss)"], ["mp3", "MP3 (plays everywhere)"], ["wav", "WAV (lossless, large)"], ["flac", "FLAC (lossless, smaller)"]] },
        ...AUDIO_QUALITY,
      ],
      job: () => ({ pipeline: { steps: [{ tool: "video.extract-audio" }] } }),
      // The sound track comes out as recorded (video module); MP3, WAV or FLAC is a second run on it
      // in the audio module.
      then: (v) => {
        if (!v.to || v.to === "track") return null;
        const job = { format: v.to };
        const enc = audioConvertOpts(v, v.to);
        if (enc) job.convert_opts = enc;
        return { tools: [`audio.encode.${v.to}`], outFmt: v.to, job };
      },
    },
    "video-strip": {
      accept: VIDEO_IN, multiple: true, tools: ["video.strip"], label: "Remove metadata", sample: "video",
      job: () => ({ pipeline: { steps: [{ tool: "video.strip" }] } }),
    },
    "video-info": {
      accept: VIDEO_IN, multiple: true, tools: ["video.metadata"], render: "inspect", label: "Read info", sample: "video",
      job: () => ({ pipeline: { steps: [{ tool: "video.metadata" }] } }),
    },
    "video-to-gif": {
      accept: VIDEO_IN, tools: ["video.to-gif"], outFmt: "gif", preview: true, label: "Make GIF", sample: "video",
      scrub: { start: "Set start" }, range: { start: "start", len: "duration", maxLen: 60 },
      opts: [
        TIME("start", "Start (seconds or m:ss)", "0"),
        TIME("duration", "Length in seconds", "3", { inputmode: "decimal", placeholder: "e.g. 3" }),
        { key: "fps", label: "Frame rate", type: "select", def: "15", choices: [["10", "10 fps (smallest)"], ["15", "15 fps (smooth)"], ["20", "20 fps"], ["25", "25 fps (smoothest)"]] },
        { key: "width", label: "Width", type: "select", def: "480", choices: [["320", "320 px (small)"], ["480", "480 px (good for chats)"], ["640", "640 px"], ["800", "800 px (large file)"]] },
        { key: "loop", label: "Repeat", type: "select", def: "forever", choices: [["forever", "Loop forever"], ["once", "Play once"]], more: true },
      ],
      post: async (outs, v) => {
        if (v.loop === "once") for (const o of outs) o.data = window.OXI_CONVERT.gifOnce(o.data).slice().buffer;
        return null;
      },
      job: (v) => ({ pipeline: { steps: [{ tool: "video.to-gif", opts: gifOpts(v, true) }] } }),
      // A video the engine cannot decode (iPhone HEVC): the browser decodes just this stretch.
      browserDecode: (v) => {
        const o = gifOpts(v, true);
        const start = Number(o.start) || 0;
        const g = gifOpts(v, false);
        // The browser decodes at the GIF's size and rate and hands the engine lossless frames
        // (APNG), so it never sees full-size 4K frames and colour edges stay sharp. A browser
        // without CompressionStream gets the H.264 copy and the engine's to-gif instead.
        return {
          start, end: start + Number(o.duration), maxWidth: g.width, fps: g.fps,
          apng: { tools: ["image.encode.gif"], outFmt: "gif", job: { format: "gif" } },
          job: { pipeline: { steps: [{ tool: "video.to-gif", opts: g }] } },
        };
      },
    },
    "video-compress": {
      accept: VIDEO_IN, tools: ["video.replace-audio"], outFmt: "mp4", preview: true, label: "Compress", sample: "video", compareSize: true,
      help: "Makes an H.264 MP4; the sound is not changed. iPhone (HEVC) videos need Safari, or Chrome or Edge on a Mac or Windows PC.",
      opts: [
        { key: "goal", label: "File size", type: "select", def: "0", choices: [["0", "Set by quality"], ["8", "Under 8 MB"], ["16", "Under 16 MB (WhatsApp)"], ["25", "Under 25 MB (email)"], ["50", "Under 50 MB"], ["100", "Under 100 MB"], ["custom", "Under a size I type…"]] },
        { key: "goal_mb", label: "Largest file size (MB)", type: "text", def: "20", inputmode: "decimal", remember: false, show: (v) => v.goal === "custom" },
        { key: "size", label: "Size", type: "select", def: "720", choices: [["0", "Same as the original"], ["1080", "1080p (Full HD)"], ["720", "720p (good for sharing)"], ["480", "480p (smallest)"]] },
        { key: "quality", label: "Quality", type: "select", def: "balanced", choices: [["small", "Smaller file"], ["balanced", "Balanced"], ["high", "High quality"]], show: (v) => v.goal === "0" },
        { key: "sound", label: "Sound", type: "select", def: "keep", choices: [["keep", "Keep the sound"], ["mute", "Remove the sound"]] },
        { key: "fps", label: "Frame rate", type: "select", def: "0", choices: [["0", "Same as the original"], ["30", "30 fps at most"], ["24", "24 fps at most"], ["15", "15 fps at most"]], more: true },
      ],
      job: () => ({ pipeline: { steps: [{ tool: "video.replace-audio" }] } }),
      // The browser always encodes (the engine has no video encoder for this); the engine then
      // puts the original's sound under the new picture without re-encoding it.
      browserFirst: (v) => ({
        start: 0, end: Infinity, maxSide: Number(v.size) || 0, fps: Number(v.fps) || 0,
        bpp: { small: 0.05, balanced: 0.08, high: 0.14 }[v.quality] || 0.08,
        sound: v.sound !== "mute",
        targetBytes: goalBytes(v),
      }),
    },
    "video-thumbnail": {
      accept: VIDEO_IN, tools: ["video.thumbnail"], outFmt: "png", preview: true, label: "Grab frame", sample: "video",
      scrub: { time: "Use current time" },
      range: { at: "time" },
      opts: [TIME("time", "Time (seconds or m:ss)", "0"), IMG_OUT],
      job: (v) => ({ pipeline: { steps: [{ tool: "video.thumbnail", opts: { time: Number(timeOpts(v, ["time"]).time || 0) } }] }, format: v.img }),
      // Stills come straight from the browser's decoder: one lossy step, as with any other video.
      browserDecode: (v) => ({ stills: [Number(timeOpts(v, ["time"]).time || 0)], format: v.img, single: true }),
    },
    "video-frames": {
      accept: VIDEO_IN, tools: ["video.extract-frames"], outFmt: "png", label: "Extract frames", sample: "video",
      opts: [
        { key: "times", label: "At these times (blank = use the step)", type: "text", def: "", placeholder: "0, 1.5, 0:03", remember: false },
        { key: "every", label: "Or one picture every (seconds)", type: "text", def: "", placeholder: "e.g. 2", inputmode: "decimal", remember: false, show: (v) => !String(v.times || "").trim() },
        { key: "step", label: "Or every Nth frame", type: "text", def: "30", inputmode: "numeric", show: (v) => !String(v.times || "").trim() && !String(v.every || "").trim() },
        IMG_OUT,
      ],
      job: (v) => {
        const times = String(v.times || "").split(/[,\s]+/).filter(Boolean).map((t) => Number(parseTime(t)));
        const step = Number(v.step);
        const every = !times.length && String(v.every || "").trim() ? Number(parseTime(v.every)) : 0;
        if (String(v.every || "").trim() && !times.length && !(every >= 0.04)) throw siteErr("E-SITE-STEP", "Seconds between pictures: a number such as 2.");
        if (!times.length && !every && !(Number.isInteger(step) && step >= 1)) throw siteErr("E-SITE-STEP", "Enter times, or a whole number of frames (1 or more) for the step.");
        if (times.length > 500) throw siteErr("E-SITE-STEP", "That is more than 500 times. Use the step instead.");
        // Every N seconds: the times are filled in once the video's length is known (prepare).
        const opts = times.length || every ? { timestamps: times.length ? times : [0] } : { step };
        return { pipeline: { steps: [{ tool: "video.extract-frames", opts }] }, format: v.img };
      },
      prepare: async (job, v, run) => {
        v.__times = null;
        if (String(v.times || "").trim() || !String(v.every || "").trim()) return;
        const every = Number(parseTime(v.every));
        const r = await run({ pipeline: { steps: [{ tool: "video.metadata" }] } });
        const info = ((r.summary && r.summary.inspect) || [])[0];
        const length = info && info.result && (info.result.duration_secs || info.result.duration);
        if (!(length > 0)) throw siteErr("E-SITE-TIME", "The video's length could not be read. Use every Nth frame instead.");
        const n = Math.ceil(length / every - 1e-6);
        if (n > 500) throw siteErr("E-SITE-STEP", `That would be ${n} pictures. Use a longer interval (at most 500).`);
        v.__times = Array.from({ length: Math.max(1, n) }, (_, i) => Math.round(i * every * 1000) / 1000);
        job.pipeline.steps[0].opts.timestamps = v.__times;
      },
      browserDecode: (v) => {
        const times = String(v.times || "").split(/[,\s]+/).filter(Boolean).map((t) => Number(parseTime(t)));
        // Every Nth frame: the browser's stills of those frames (no H.264 copy in between).
        if (!times.length && v.__times) return { stills: v.__times, format: v.img };
        if (!times.length) return { everyNth: Number(v.step), format: v.img };
        return { stills: times, format: v.img };
      },
    },
    "gif-to-video": {
      accept: ".gif,image/gif", multiple: true, tools: ["video.from-gif"], outFmt: "mp4", preview: true, label: "Convert", sample: "gif",
      opts: [{ key: "format", label: "Save as", type: "select", def: "mp4", choices: [["mp4", "MP4 (AV1)"], ["webm", "WebM (AV1)"], ["mov", "MOV (AV1)"], ["mkv", "MKV (AV1)"]] }],
      job: (v) => ({ pipeline: { steps: [{ tool: "video.from-gif", opts: { format: v.format } }] } }),
    },
    "audio-convert": {
      accept: AUDIO_IN, multiple: true, preview: true, tools: (v) => [`audio.encode.${v.to}`, ...audioSteps(v).map((x) => x.tool)], label: "Convert",
      opts: [{ key: "to", label: "Convert to", type: "select", def: "mp3", choices: [["mp3", "MP3 (plays everywhere)"], ["wav", "WAV (lossless, large)"], ["flac", "FLAC (lossless, smaller)"], ["ogg", "Ogg Vorbis"], ["opus", "Opus (smallest)"]] }, ...AUDIO_QUALITY,
        { key: "rate", label: "Sample rate", type: "select", def: "keep", choices: [["keep", "Keep"], ["48000", "48 kHz (video)"], ["44100", "44.1 kHz (CD)"], ["22050", "22.05 kHz"], ["16000", "16 kHz (speech)"]], more: true },
        { key: "channels", label: "Channels", type: "select", def: "keep", choices: [["keep", "Keep"], ["mono", "Mono (mix down)"], ["stereo", "Stereo"]], more: true },
        { key: "loudness", label: "Even out the volume", type: "select", def: "off", choices: [["off", "Off"], ["-14", "−14 LUFS (streaming)"], ["-16", "−16 LUFS (podcasts)"], ["-23", "−23 LUFS (broadcast)"]], more: true }],
      job: (v, files) => {
        const same = files.find((f) => extOf(f.name) === v.to || (v.to === "ogg" && extOf(f.name) === "oga"));
        if (same) throw siteErr("E-SITE-SAME", `${same.name} is already ${v.to === "ogg" ? "Ogg Vorbis" : v.to.toUpperCase()}. ${files.length > 1 ? "Remove it, or choose" : "Choose"} another format.`);
        const job = { format: v.to };
        const steps = audioSteps(v);
        if (steps.length) job.pipeline = { steps };
        const enc = audioConvertOpts(v, v.to);
        if (enc) job.convert_opts = enc;
        return job;
      },
    },
    "audio-trim": {
      accept: AUDIO_IN, tools: (v) => ["audio.trim", ...(String(v.fade_in || "") + String(v.fade_out || "") ? ["audio.fade"] : [])], preview: true, label: "Trim", manual: true,
      ready: (v) => (String(v.fade_in || "").trim() || String(v.fade_out || "").trim() ? null : noCut(v)),
      scrub: { start: "Set start", end: "Set end" }, range: { start: "start", end: "end" },
      opts: [TIME("start", "Start (seconds or m:ss)", "0"), TIME("end", "End (blank = to the end)", ""), AUDIO_OUT, ...AUDIO_QUALITY,
        TIME("fade_in", "Fade in (seconds)", "", { placeholder: "none", more: true }), TIME("fade_out", "Fade out (seconds)", "", { placeholder: "none", more: true })],
      job: (v, files) => {
        const fades = trimFades(v);
        const steps = [];
        if (!Object.keys(fades).length || !noCut(v)) steps.push({ tool: "audio.trim", opts: cutOpts(v) });
        if (Object.keys(fades).length) steps.push({ tool: "audio.fade", opts: fades });
        return audioJob(v, files, steps);
      },
    },
    "audio-fade": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.fade"], preview: true, label: "Apply fades",
      opts: [TIME("fade_in", "Fade in (seconds)", "2", { placeholder: "e.g. 2" }), TIME("fade_out", "Fade out (seconds)", "2", { placeholder: "e.g. 3" }),
        { key: "curve", label: "Curve", type: "select", def: "linear", choices: [["linear", "Linear"], ["equal-power", "Equal power (smoother)"]] }, AUDIO_OUT, ...AUDIO_QUALITY],
      job: (v, files) => {
        const opts = timeOpts(v, ["fade_in", "fade_out"]);
        for (const k of ["fade_in", "fade_out"]) if (!(Number(opts[k]) > 0)) delete opts[k];
        if (!opts.fade_in && !opts.fade_out) throw siteErr("E-SITE-TIME", "Enter a fade-in or a fade-out length.");
        opts.curve = v.curve;
        return audioJob(v, files, [{ tool: "audio.fade", opts }]);
      },
    },
    "audio-volume": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.gain"], preview: true, label: "Change volume",
      opts: [{ key: "db", label: "Change (6 dB is about twice as loud)", type: "range", min: -24, max: 24, def: 6, fmt: (x) => `${Number(x) > 0 ? "+" : Number(x) < 0 ? "−" : ""}${Math.abs(Number(x))} dB` }, AUDIO_OUT, ...AUDIO_QUALITY],
      job: (v, files) => {
        if (Number(v.db) === 0) throw siteErr("E-SITE-NOTHING", "0 dB leaves the volume as it is. Move the slider up or down.");
        return audioJob(v, files, [{ tool: "audio.gain", opts: { db: Number(v.db) } }]);
      },
    },
    "audio-normalize": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.normalize"], preview: true, label: "Normalize",
      opts: [{ key: "target", label: "Loudness target", type: "select", def: "-16", choices: [["-14", "−14 LUFS (Spotify, YouTube)"], ["-16", "−16 LUFS (podcasts, Apple Music)"], ["-23", "−23 LUFS (EBU R128 broadcast)"]] }, AUDIO_OUT, ...AUDIO_QUALITY],
      job: (v, files) => audioJob(v, files, [{ tool: "audio.normalize", opts: { target: Number(v.target), true_peak: -1 } }]),
    },
    "audio-silence": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.silence-trim"], preview: true, label: "Cut silence",
      opts: [{ key: "threshold", label: "Silence is quieter than", type: "range", min: -80, max: -20, def: -50, fmt: (x) => `${String(x).replace("-", "−")} dBFS` }, AUDIO_OUT, ...AUDIO_QUALITY],
      job: (v, files) => audioJob(v, files, [{ tool: "audio.silence-trim", opts: { threshold: Number(v.threshold) } }]),
    },
    "audio-resample": {
      accept: AUDIO_IN, multiple: true, preview: true, label: "Convert",
      tools: (v) => [...(v.rate !== "keep" ? ["audio.resample"] : []), ...(v.channels !== "keep" ? ["audio.channels"] : [])],
      opts: [
        { key: "rate", label: "Sample rate", type: "select", def: "44100", choices: [["keep", "Keep"], ["8000", "8 kHz (phone)"], ["16000", "16 kHz (speech)"], ["22050", "22.05 kHz"], ["44100", "44.1 kHz (CD)"], ["48000", "48 kHz (video)"], ["96000", "96 kHz"]] },
        { key: "channels", label: "Channels", type: "select", def: "keep", choices: [["keep", "Keep"], ["mono", "Mono (mix down)"], ["stereo", "Stereo"], ["swap", "Swap left and right"]] },
        AUDIO_OUT, ...AUDIO_QUALITY,
      ],
      job: (v, files) => {
        const steps = [];
        if (v.rate !== "keep") steps.push({ tool: "audio.resample", opts: { rate: Number(v.rate) } });
        if (v.channels !== "keep") steps.push({ tool: "audio.channels", opts: { mode: v.channels } });
        if (!steps.length) throw siteErr("E-SITE-NOTHING", "Choose a new sample rate or channel layout.");
        return audioJob(v, files, steps);
      },
    },
    "audio-tags": {
      accept: AUDIO_IN, tools: ["audio.set-tags"], label: "Save tags", manual: true,
      // The file's current tags fill the fields; clearing a filled field removes that tag.
      prefill: { tool: "audio.tags", keys: ["title", "artist", "album", "year", "track", "genre", "comment"] },
      opts: [["title", "Title"], ["artist", "Artist"], ["album", "Album"], ["year", "Year"], ["track", "Track number"], ["genre", "Genre"], ["comment", "Comment"]]
        .map(([key, label]) => ({ key, label, type: "text", def: "", remember: false, inputmode: key === "year" || key === "track" ? "numeric" : null }))
        .concat([{ key: "replace", label: "Remove every other tag first (cover art is kept)", type: "check", remember: false }]),
      job: (v) => {
        const opts = {};
        const had = v.__prefilled || {};
        for (const k of ["title", "artist", "album", "year", "track", "genre", "comment"]) {
          const now = String(v[k] || "").trim();
          if (now) { if (now !== had[k]) opts[k] = now; } else if (had[k]) opts[k] = "";
        }
        if (opts.year && !/^\d{4}$/.test(opts.year)) throw siteErr("E-SITE-TAG", "Year: use four digits, such as 2024.");
        if (opts.track && !/^\d{1,3}(\/\d{1,3})?$/.test(opts.track)) throw siteErr("E-SITE-TAG", "Track number: a number such as 3, or 3/12.");
        if (v.replace) opts.replace = true;
        if (!Object.keys(opts).length && !v.replace) throw siteErr("E-SITE-NOTHING", Object.keys(had).length ? "Nothing changed: edit a tag, or clear one to remove it." : "Fill in at least one tag.");
        return { pipeline: { steps: [{ tool: "audio.set-tags", opts }] } };
      },
    },
    "audio-strip": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.strip"], label: "Remove tags",
      job: () => ({ pipeline: { steps: [{ tool: "audio.strip" }] } }),
    },
    "audio-info": {
      accept: AUDIO_IN, tools: ["audio.loudness", "audio.tags"], render: "inspect", label: "Analyze",
      job: () => ({ pipeline: { steps: [{ tool: "audio.loudness" }] } }),
      // Inspect steps cannot be chained, so the tags are a second run.
      more: [{ pipeline: { steps: [{ tool: "audio.tags" }] } }],
    },
    "audio-waveform": {
      accept: AUDIO_IN, tools: ["audio.waveform"], outFmt: "png", preview: true, label: "Draw waveform",
      opts: [
        { key: "size", label: "Size", type: "select", def: "1200x300", choices: [["800x200", "800 × 200"], ["1200x300", "1200 × 300"], ["2000x400", "2000 × 400"], ["3000x600", "3000 × 600"]] },
        { key: "color", label: "Wave color", type: "color", def: "#2563eb" },
        { key: "background", label: "Background", type: "color", def: "#ffffff", show: (v) => !v.transparent },
        { key: "transparent", label: "Transparent background", type: "check" },
      ],
      job: (v) => {
        const [width, height] = v.size.split("x").map(Number);
        for (const k of ["color", "background"]) if (!/^#[0-9a-f]{6}$/i.test(String(v[k]).trim())) throw siteErr("E-SITE-COLOR", `${k === "color" ? "Wave color" : "Background"}: use #rrggbb.`);
        return { pipeline: { steps: [{ tool: "audio.waveform", opts: { width, height, color: v.color.trim(), background: v.transparent ? "#00000000" : v.background.trim() } }] } };
      },
    },
  };

  /* ------------------------------------------------ models (MODELS.md)
   * `url` is what the Download button fetches: the Hugging Face mirrors (MODELS.md, "Browser downloads"),
   * pinned to one commit, which send CORS headers. `also` lists other exports the file picker accepts
   * (the originals named in the manifest). */
  const HF = (repo, rev, file) => `https://huggingface.co/${repo}/resolve/${rev}/${file}`;
  const whisperModel = (size, rev, enc, dec) => ({
    title: `Whisper ${size} (speech to text)`, licence: "Apache-2.0", needsAccept: false,
    repo: `onnx-community/whisper-${size}`,
    files: [
      { path: `whisper/${size}/encoder_model.onnx`, bytes: enc[0], sha256: enc[1], url: HF(`onnx-community/whisper-${size}`, rev, "onnx/encoder_model.onnx") },
      { path: `whisper/${size}/decoder_model_merged.onnx`, bytes: dec[0], sha256: dec[1], url: HF(`onnx-community/whisper-${size}`, rev, "onnx/decoder_model_merged.onnx") },
      { path: `whisper/${size}/tokenizer.json`, bytes: 2480466, sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566", url: HF(`onnx-community/whisper-${size}`, rev, "tokenizer.json") },
    ],
  });
  const umxFile = (stem, rev, bytes, sha256) => ({ path: `separate/umxhq-${stem}.onnx`, bytes, sha256, url: HF(`MixDirective/open-unmix-umxhq-${stem}-onnx`, rev, "model.onnx") });
  const MODELS = {
    "u2netp": {
      title: "U²-Net small (u2netp)", licence: "Apache-2.0", needsAccept: false, repo: "BritishWerewolf/U-2-Netp",
      files: [{ path: "matting/u2netp.onnx", bytes: 4574861, sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8", url: HF("BritishWerewolf/U-2-Netp", "7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8", "onnx/model.onnx") }],
    },
    "ocrs-en": {
      title: "ocrs English OCR (detection + recognition)", licence: "CC-BY-SA-4.0", needsAccept: true, repo: "robertknight/ocrs",
      files: [
        { path: "ocr/text-detection.onnx", bytes: 2499479, sha256: "a917b23dbd9524b465df7e922641b3ff2981623df4ded5a0234004ef2fee7cfe", url: HF("Nicolassuez/ocrs-models", "6565f9134276e19cefcbadb094ee606cfe4c5360", "text-detection.onnx") },
        // The ocrs author's own ONNX export of the recognition checkpoint s52qdbqt.
        { path: "ocr/text-recognition.onnx", bytes: 9713787, sha256: "3774cdfe8ba082a17c181d5ab0698f3ff2fd0def07cd2b9134faec9b1a191919", url: HF("robertknight/ocrs", "df0edd170279ab971b53e094c627255a87e1a503", "text-rec-checkpoint-s52qdbqt.onnx"), also: [{ bytes: 9713177, sha256: "86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5" }] },
      ],
    },
    "whisper-tiny": whisperModel("tiny", "ff4177021cc41f7db950912b73ea4fdf7d01d8e7", [32904992, "6642befb640f950d4a8cbbd17834d59e7e75f575b81ccf213e06b050623ab1dd"], [118553827, "8d20f4157407006e871d63ca0a3c54dddd7db33dfc4ee076960f1f8b2763ce3e"]),
    "whisper-base": whisperModel("base", "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c", [82468078, "a9f3b752833b49e880dec91ee5b6d936112be7c3ea07c221024ba493439f46fe"], [208521528, "514903744bb1b45803ec571af99b31110491c6f77b0a154825866995fb124b73"]),
    "realesr-general": {
      title: "Real-ESRGAN general ×4", licence: "BSD-3-Clause", needsAccept: false, repo: "CoderViking/realesr-general-x4v3-onnx",
      files: [{ path: "upscale/realesr-general-x4v3.onnx", bytes: 4866417, sha256: "1940a93ee08283a0a7286183186357b1688fe9fa8ede74604b424586aaddf112", url: HF("CoderViking/realesr-general-x4v3-onnx", "c6a971706797c7502945a2b4c4274fce4900d4ab", "realesr-general-x4v3.onnx") }],
    },
    "umx-vocals": {
      title: "Open-Unmix vocals (UMX-HQ)", licence: "MIT", needsAccept: false, repo: "MixDirective/open-unmix-umxhq-vocals-onnx",
      files: [umxFile("vocals", "e06097d3193a4c3168b5ddd2a479a680b1176c16", 35623512, "f27742bb52b24cb039614dc76d0764e279df3eb2a9d6daa82c6daee3369ec747")],
    },
    "umx-backing": {
      title: "Open-Unmix drums, bass and other", licence: "MIT", needsAccept: false, repo: "MixDirective/open-unmix-umxhq-drums-onnx",
      files: [
        umxFile("drums", "47785d6b58acbda9a4db7f37f63703ac512e45aa", 35623507, "471628e1e48138a634f962a89f622929980cf5485ed0a4e6e648e9dfcd1145d9"),
        umxFile("bass", "1e980d2915fe2c822925b2608d6d8e815d8d90e2", 35623502, "8931033f04666fdcf300d610579351d74275a6c55dd4346009290c844033726f"),
        umxFile("other", "5b743f7c74e1949ab43ba12077b357850bc75754", 35623507, "fe62c1d8fb8326c7e68540a675dfa186a2b131f763fb41050ea5e9a9859eb76e"),
      ],
    },
  };
  const modelBytes = (id) => MODELS[id].files.reduce((n, f) => n + f.bytes, 0);
  const sizesOf = (f) => [f.bytes, ...(f.also || []).map((a) => a.bytes)];
  const hashesOf = (f) => [f.sha256, ...(f.also || []).map((a) => a.sha256)];

  /* Model bytes live in the Origin Private File System, or IndexedDB where OPFS
   * cannot be written from a page (no createWritable). Keys are the MODELS.md paths. */
  // Never awaited: Firefox answers only once its permission prompt is answered, and storing must not wait for that.
  function askPersist() {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch { /* best effort */ }
  }
  const modelStore = (() => {
    const flat = (p) => p.replace(/\//g, "__");
    let backend = null;
    async function opfsDir() {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle("oxi-models", { create: true });
    }
    let dbP = null;
    function db() {
      if (!dbP) {
        dbP = new Promise((resolve, reject) => {
          const req = indexedDB.open("oxi-models", 1);
          req.onupgradeneeded = () => req.result.createObjectStore("files");
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        dbP.catch(() => { dbP = null; });
      }
      return dbP;
    }
    async function idb(mode, fn) {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction("files", mode);
        const req = fn(tx.objectStore("files"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    async function pick() {
      if (backend) return backend;
      try {
        if (navigator.storage && navigator.storage.getDirectory && window.FileSystemFileHandle && "createWritable" in FileSystemFileHandle.prototype) {
          await opfsDir();
          backend = "opfs";
          return backend;
        }
      } catch { /* fall through */ }
      backend = "idb";
      return backend;
    }
    /* Partial downloads: "<name>.part" in OPFS, or chunks held in memory where OPFS cannot be written. */
    const memParts = new Map();
    const partName = (p) => `${flat(p)}.part`;
    return {
      async partSize(path) {
        if ((await pick()) !== "opfs") return (memParts.get(path) || []).reduce((n, c) => n + c.byteLength, 0);
        try { return (await (await (await opfsDir()).getFileHandle(partName(path))).getFile()).size; } catch { return 0; }
      },
      /** A writer that appends at `from`. What is written is kept when close() runs, also after a failure; it
       *  also commits every 32 MB, so a closed tab loses little. */
      async openPart(path, from) {
        if ((await pick()) !== "opfs") {
          const parts = from ? memParts.get(path) || [] : [];
          memParts.set(path, parts);
          return { async write(chunk) { parts.push(chunk); }, async close() {} };
        }
        const fh = await (await opfsDir()).getFileHandle(partName(path), { create: true });
        let pos = from, pending = 0, w = await fh.createWritable({ keepExistingData: from > 0 });
        return {
          async write(chunk) {
            await w.write({ type: "write", position: pos, data: chunk });
            pos += chunk.byteLength;
            pending += chunk.byteLength;
            if (pending >= 32e6) { pending = 0; await w.close(); w = await fh.createWritable({ keepExistingData: true }); }
          },
          async close() { await w.close(); },
        };
      },
      async partBytes(path) {
        if ((await pick()) !== "opfs") return new Blob(memParts.get(path) || []).arrayBuffer();
        return (await (await (await opfsDir()).getFileHandle(partName(path))).getFile()).arrayBuffer();
      },
      /** The verified partial file becomes the model file. */
      async commitPart(path, buf) {
        if ((await pick()) !== "opfs") {
          await idb("readwrite", (s) => s.put(buf, path));
          memParts.delete(path);
          return;
        }
        const dir = await opfsDir();
        const fh = await dir.getFileHandle(partName(path));
        if (typeof fh.move === "function") {
          await fh.move(flat(path));
          return;
        }
        const w = await (await dir.getFileHandle(flat(path), { create: true })).createWritable();
        await (await fh.getFile()).stream().pipeTo(w);
        await dir.removeEntry(partName(path));
      },
      async removePart(path) {
        memParts.delete(path);
        try { if ((await pick()) === "opfs") await (await opfsDir()).removeEntry(partName(path)); } catch { /* none */ }
      },
      async kind() { return pick(); },
      async size(path) {
        try {
          if ((await pick()) === "opfs") {
            const fh = await (await opfsDir()).getFileHandle(flat(path));
            return (await fh.getFile()).size;
          }
          const v = await idb("readonly", (s) => s.get(path));
          return v ? v.byteLength : -1;
        } catch { return -1; }
      },
      async get(path) {
        if ((await pick()) === "opfs") {
          const fh = await (await opfsDir()).getFileHandle(flat(path));
          return (await fh.getFile()).arrayBuffer();
        }
        const v = await idb("readonly", (s) => s.get(path));
        if (!v) throw new Error(`${path} is not stored`);
        return v;
      },
      async put(path, buf) {
        askPersist();
        if ((await pick()) === "opfs") {
          const fh = await (await opfsDir()).getFileHandle(flat(path), { create: true });
          const w = await fh.createWritable();
          await w.write(buf);
          await w.close();
          return;
        }
        await idb("readwrite", (s) => s.put(buf, path));
      },
      async remove(path) {
        try {
          if ((await pick()) === "opfs") await (await opfsDir()).removeEntry(flat(path));
          else await idb("readwrite", (s) => s.delete(path));
        } catch { /* already gone */ }
      },
    };
  })();

  async function fileInstalled(f) { return sizesOf(f).includes(await modelStore.size(f.path)); }
  async function modelInstalled(id) {
    if (!MODELS[id]) return false;
    if (NATIVE) return NATIVE.models.installed(MODELS[id]);
    for (const f of MODELS[id].files) if (!(await fileInstalled(f))) return false;
    return true;
  }
  /** Bytes of a model already on this device, finished files and partial ones. */
  async function modelHave(id) {
    if (NATIVE) return NATIVE.models.have(MODELS[id]);
    let n = 0;
    for (const f of MODELS[id].files) n += (await fileInstalled(f)) ? f.bytes : Math.min(f.bytes, await modelStore.partSize(f.path));
    return n;
  }

  /* ------------------------------------------------ model downloads
   * One download per model, shared by every open panel; it goes on if the user looks at another page.
   * Nothing here runs without a press. A dropped connection is retried from where it stopped (Range),
   * Cancel keeps what arrived, and a file is stored only when its SHA-256 matches. */
  const downloads = new Map(); // id -> { loaded, total, checking, error, ctl, done, listeners }
  const downloadState = (id) => downloads.get(id) || null;
  const downloadListeners = new Set();
  const tellDownloads = (id) => { for (const fn of downloadListeners) fn(id); };
  const pause = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
  const mlErr = (code, message, hint, fatal) => Object.assign(siteErr(code, message, hint), { fatal: Boolean(fatal) });
  const mbOf = (n) => `${(n / 1e6).toFixed(n < 2e7 ? 1 : 0)} MB`;

  async function checkSpace(need) {
    try {
      askPersist();
      const e = await navigator.storage.estimate();
      const free = (e.quota || 0) - (e.usage || 0);
      if (e.quota && free < need) throw mlErr("E-ML-SPACE", `There is not enough storage for this model: it needs ${mbOf(need)}, and this browser allows ${mbOf(Math.max(0, free))} more.`, "Free some disk space, remove a model you no longer use, or leave private browsing.");
    } catch (e) {
      if (e && e.code === "E-ML-SPACE") throw e; /* no estimate: the write itself will say */
    }
  }

  /** Fetch one model file into the store: resume, retry, verify. */
  async function fetchFile(f, signal, onBytes) {
    const resumable = f.bytes > 4e6; // small files may be sent compressed, which a Range request cannot continue
    let have = resumable ? await modelStore.partSize(f.path) : 0;
    if (have > f.bytes) have = 0;
    if (!have) await modelStore.removePart(f.path);
    for (let failures = 0; have < f.bytes; ) {
      const start = have;
      try {
        const res = await fetch(f.url, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", headers: have ? { Range: `bytes=${have}-` } : {}, signal });
        if (have && res.status === 416) { have = 0; await modelStore.removePart(f.path); continue; }
        if (!res.ok || !res.body) throw mlErr("E-ML-DOWNLOAD", `huggingface.co answered with HTTP ${res.status}.`, "Try again later, or choose the file yourself.", res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
        if (have && res.status !== 206) have = 0; // the server sent the whole file again
        const writer = await modelStore.openPart(f.path, have);
        const reader = res.body.getReader();
        try {
          let chunks = [], n = 0;
          const flush = async () => { if (!n) return; const all = new Uint8Array(n); let at = 0; for (const c of chunks) { all.set(c, at); at += c.length; } chunks = []; n = 0; await writer.write(all); };
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              if (have + value.length > f.bytes) throw mlErr("E-ML-MODEL-HASH", "The download is not the expected file, so it was not kept.", "Try again, or choose the file yourself.", true);
              chunks.push(value);
              n += value.length;
              have += value.length;
              onBytes(have);
              if (n >= 4e6) await flush();
            }
          } finally {
            await flush(); // keep what arrived, so the next try continues from here
          }
        } finally {
          await writer.close().catch(() => {});
          reader.cancel().catch(() => {});
        }
        if (have < f.bytes) throw new TypeError("the connection closed early");
      } catch (e) {
        if (signal.aborted) throw signal.reason;
        if (e && e.fatal) { await modelStore.removePart(f.path); throw e; }
        if (e && e.name === "QuotaExceededError") throw mlErr("E-ML-SPACE", "This device ran out of storage while saving the model.", "Free some disk space and press Resume.");
        have = resumable ? await modelStore.partSize(f.path) : 0;
        onBytes(have);
        failures = have > start ? 1 : failures + 1;
        if (failures > 3) throw e && e.code ? e : mlErr("E-ML-DOWNLOAD", "The download kept failing. Check the connection; what has arrived is kept.", "Press Resume to continue.");
        await pause(800 * 2 ** (failures - 1), signal);
      }
    }
    onBytes(f.bytes);
    let buf = await modelStore.partBytes(f.path);
    if ((await sha256Hex(buf)) !== f.sha256) {
      await modelStore.removePart(f.path);
      throw mlErr("E-ML-MODEL-HASH", "The downloaded file does not match the expected SHA-256, so it was not kept.", "Press Download to try again, or choose the file yourself.");
    }
    await modelStore.commitPart(f.path, buf);
    buf = null;
  }

  /** Download every missing file of model `id`. Resolves when it is installed. Call only from a press. */
  function ensureModel(id, { signal, onProgress } = {}) {
    let st = downloads.get(id);
    if (!st || !st.done) {
      st = { loaded: 0, total: modelBytes(id), checking: false, error: null, ctl: new AbortController(), done: null, listeners: new Set() };
      downloads.set(id, st);
      const run = async () => {
        const files = MODELS[id].files;
        let base = 0, last = 0, later = 0;
        const send = () => {
          clearTimeout(later);
          later = 0;
          last = Date.now();
          for (const fn of st.listeners) fn({ loaded: st.loaded, total: st.total, checking: st.checking });
          tellDownloads(id);
        };
        const report = (loaded, force) => {
          st.loaded = loaded;
          if (force || Date.now() - last >= 150) send();
          else if (!later) later = setTimeout(send, 150); // the last number is never left stale when the stream stalls
        };
        report(await modelHave(id), true);
        if (NATIVE) return NATIVE.models.download(MODELS[id], { signal: st.ctl.signal, report: (n, total) => { st.total = total; st.checking = n >= total; report(n); } });
        const missing = [];
        for (const f of files) if (!(await fileInstalled(f))) missing.push(f);
        const rest = st.total - st.loaded;
        if (missing.length) await checkSpace(rest + Math.max(...missing.map((f) => f.bytes)) * 0.1 + 2e7);
        for (const f of files) {
          if (await fileInstalled(f)) { base += f.bytes; continue; }
          await fetchFile(f, st.ctl.signal, (n) => { st.checking = n >= f.bytes; report(base + n, st.checking); });
          st.checking = false;
          base += f.bytes;
          report(base, true);
        }
      };
      st.done = run().then(
        () => { downloads.delete(id); tellDownloads(id); },
        (e) => {
          st.done = null;
          st.checking = false;
          st.error = st.ctl.signal.aborted ? null : errInfo(e && e.code ? e : mlErr("E-ML-DOWNLOAD", `The model could not be downloaded: ${(e && e.message) || e}.`, "Press Resume, or choose the file yourself."));
          tellDownloads(id);
          throw st.ctl.signal.aborted ? mlErr("E-CANCELLED", "Cancelled.") : e;
        });
      st.done.catch(() => {});
      tellDownloads(id);
    }
    if (onProgress) st.listeners.add(onProgress);
    if (signal) {
      const stop = () => st.ctl.abort();
      if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
    }
    return st.done;
  }
  const cancelDownload = (id) => { const st = downloads.get(id); if (st) st.ctl.abort(); };

  /** Hand stored model files to the engine worker (again after a worker restart). */
  async function installModels(client, ids) {
    let present = null;
    if (typeof client.listModels === "function") {
      try {
        const list = await client.listModels();
        present = new Set((Array.isArray(list) ? list : (list && list.models) || []).map((m) => (typeof m === "string" ? m : m.path)));
      } catch { present = null; }
    }
    for (const id of ids) {
      for (const f of MODELS[id].files) {
        if (present && present.has(f.path)) continue;
        const buf = await modelStore.get(f.path);
        await client.installModel(f.path, buf);
      }
    }
  }

  /* ------------------------------------------------ samples, made in this tab
   * For the kinds the shell has no sample for. Office files are stored ZIPs;
   * the GIF has its own LZW encoder; the video is H.264 + AAC from WebCodecs, muxed by the
   * video editor's OXI_VIDEO.Mp4Muxer (editors/video-mux.js, loaded on demand). */
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const RELS = (...r) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.map(([id, t, tg]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${t}" Target="${tg}"/>`).join("")}</Relationships>`;
  const CT = (over) => `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${over.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join("")}</Types>`;
  function sampleDocx() {
    const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const p = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    const doc = `${XML}<w:document xmlns:w="${W}"><w:body>${p("Quarterly report", "Heading1")}${p("This Word document was made in your browser by Oxibench.")}${p("Sales grew 12% and costs fell 3%.")}${p("Next steps", "Heading2")}${p("Ship the new tools, then measure.")}<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Quarter</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Sales</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>120</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`;
    const styles = `${XML}<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style></w:styles>`;
    const blob = window.OXI_ZIP.store([
      ["[Content_Types].xml", CT([["/word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"], ["/word/styles.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"]])],
      ["_rels/.rels", RELS(["rId1", "officeDocument", "word/document.xml"])],
      ["word/_rels/document.xml.rels", RELS(["rId1", "styles", "styles.xml"])],
      ["word/document.xml", doc],
      ["word/styles.xml", styles],
    ]);
    return new File([blob], "sample-report.docx", { type: MIME.docx });
  }
  function samplePptx() {
    const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
    const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="${P}"`;
    const tree = (inner = "") => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
    const box = (id, y, size, text) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="T${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="${y}"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${size}"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
    const ct = "application/vnd.openxmlformats-officedocument.presentationml.";
    const blob = window.OXI_ZIP.store([
      ["[Content_Types].xml", CT([["/ppt/presentation.xml", `${ct}presentation.main+xml`], ["/ppt/slides/slide1.xml", `${ct}slide+xml`], ["/ppt/slideLayouts/slideLayout1.xml", `${ct}slideLayout+xml`], ["/ppt/slideMasters/slideMaster1.xml", `${ct}slideMaster+xml`]])],
      ["_rels/.rels", RELS(["rId1", "officeDocument", "ppt/presentation.xml"])],
      ["ppt/presentation.xml", `${XML}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
      ["ppt/_rels/presentation.xml.rels", RELS(["rId1", "slideMaster", "slideMasters/slideMaster1.xml"], ["rId2", "slide", "slides/slide1.xml"])],
      ["ppt/slideMasters/slideMaster1.xml", `${XML}<p:sldMaster ${ns}>${tree()}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
      ["ppt/slideMasters/_rels/slideMaster1.xml.rels", RELS(["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"])],
      ["ppt/slideLayouts/slideLayout1.xml", `${XML}<p:sldLayout ${ns}>${tree()}</p:sldLayout>`],
      ["ppt/slideLayouts/_rels/slideLayout1.xml.rels", RELS(["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"])],
      ["ppt/slides/slide1.xml", `${XML}<p:sld ${ns}>${tree(box(2, 914400, 4400, "Hello from Oxibench") + box(3, 2743200, 2400, "A slide made in your browser"))}</p:sld>`],
      ["ppt/slides/_rels/slide1.xml.rels", RELS(["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"])],
    ]);
    return new File([blob], "sample-deck.pptx", { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
  }
  function sampleXlsx() {
    const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const rows = [["Fruit", "Qty", "Price"], ["apple", 3, 0.5], ["pear", 5, 0.75], ["plum", 12, 0.2]];
    const col = (i) => String.fromCharCode(65 + i);
    const cell = (v, r, c) => (typeof v === "number" ? `<c r="${col(c)}${r}"><v>${v}</v></c>` : `<c r="${col(c)}${r}" t="inlineStr"><is><t>${v}</t></is></c>`);
    const sheet = `${XML}<worksheet xmlns="${S}"><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(v, i + 1, c)).join("")}</row>`).join("")}</sheetData></worksheet>`;
    const ct = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
    const blob = window.OXI_ZIP.store([
      ["[Content_Types].xml", CT([["/xl/workbook.xml", `${ct}sheet.main+xml`], ["/xl/worksheets/sheet1.xml", `${ct}worksheet+xml`]])],
      ["_rels/.rels", RELS(["rId1", "officeDocument", "xl/workbook.xml"])],
      ["xl/workbook.xml", `${XML}<workbook xmlns="${S}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fruit" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", RELS(["rId1", "worksheet", "worksheets/sheet1.xml"])],
      ["xl/worksheets/sheet1.xml", sheet],
    ]);
    return new File([blob], "sample-book.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  function sampleZip() {
    return new File([window.OXI_ZIP.store([
      ["sample/readme.txt", "Made with Oxibench.\n"],
      ["sample/data/fruit.csv", "fruit,qty\napple,3\npear,5\n"],
      ["sample/notes.md", "# Notes\n\n- one\n- two\n"],
    ])], "sample-archive.zip", { type: "application/zip" });
  }
  /** GIF89a, palette images, LZW (as in omggif). frames: Uint8Array of palette indices. */
  function encodeGif(w, h, palette, frames, delayCs) {
    const out = [];
    const u16 = (n) => out.push(n & 255, (n >> 8) & 255);
    const bits = Math.max(1, Math.ceil(Math.log2(palette.length)));
    const size = 1 << bits;
    out.push(...[..."GIF89a"].map((c) => c.charCodeAt(0)));
    u16(w); u16(h); out.push(0x80 | 0x70 | (bits - 1), 0, 0);
    for (let i = 0; i < size; i++) { const c = palette[i] || [0, 0, 0]; out.push(c[0], c[1], c[2]); }
    out.push(0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0);
    const minCode = Math.max(2, bits);
    for (const px of frames) {
      out.push(0x21, 0xf9, 4, 0, delayCs & 255, (delayCs >> 8) & 255, 0, 0);
      out.push(0x2c); u16(0); u16(0); u16(w); u16(h); out.push(0);
      out.push(minCode);
      const data = [];
      let cur = 0, nbits = 0;
      const clear = 1 << minCode, eoi = clear + 1;
      let codeSize = minCode + 1, next = eoi + 1;
      let table = new Map();
      const emit = (code) => { cur |= code << nbits; nbits += codeSize; while (nbits >= 8) { data.push(cur & 255); cur >>>= 8; nbits -= 8; } };
      emit(clear);
      let prefix = px[0];
      for (let i = 1; i < px.length; i++) {
        const k = px[i];
        const key = (prefix << 8) | k;
        const hit = table.get(key);
        if (hit !== undefined) { prefix = hit; continue; }
        emit(prefix);
        if (next === 4096) { emit(clear); next = eoi + 1; codeSize = minCode + 1; table = new Map(); }
        else { if (next >= 1 << codeSize) codeSize++; table.set(key, next++); }
        prefix = k;
      }
      emit(prefix);
      emit(eoi);
      if (nbits > 0) data.push(cur & 255);
      for (let i = 0; i < data.length; i += 255) { const blk = data.slice(i, i + 255); out.push(blk.length, ...blk); }
      out.push(0);
    }
    out.push(0x3b);
    return new Uint8Array(out);
  }
  function sampleGif() {
    const w = 160, h = 120, n = 12;
    const palette = [[250, 250, 252], [37, 99, 235], [234, 88, 12], [22, 163, 74], [15, 23, 42], [250, 204, 21], [147, 51, 234], [226, 232, 240]];
    const frames = [];
    for (let f = 0; f < n; f++) {
      const px = new Uint8Array(w * h);
      const cx = 20 + (f * (w - 40)) / (n - 1), cy = h / 2 + Math.sin((f / n) * Math.PI * 2) * 30;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let c = y > h - 14 ? 7 : 0;
        if ((x - cx) ** 2 + (y - cy) ** 2 < 15 * 15) c = 1 + (f % 3);
        if (x > w - 30 && x < w - 12 && y > 12 && y < 30) c = 5;
        px[y * w + x] = c;
      }
      frames.push(px);
    }
    return new File([encodeGif(w, h, palette, frames, 8)], "sample-bounce.gif", { type: "image/gif" });
  }
  let muxP = null;
  function loadMuxer() {
    if (window.OXI_VIDEO && window.OXI_VIDEO.Mp4Muxer) return Promise.resolve(window.OXI_VIDEO);
    if (!muxP) {
      muxP = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = new URL("editors/video-mux.js", document.baseURI).href;
        s.onload = () => (window.OXI_VIDEO && window.OXI_VIDEO.Mp4Muxer ? resolve(window.OXI_VIDEO) : reject(new Error("no muxer")));
        s.onerror = () => reject(new Error("could not load the muxer"));
        document.head.append(s);
      });
      muxP.catch(() => { muxP = null; });
    }
    return muxP;
  }
  /** A 3-second 320×240 H.264 + AAC MP4 with a moving ball and a 440 Hz tone. */
  async function sampleVideo() {
    if (typeof VideoEncoder === "undefined" || typeof OffscreenCanvas === "undefined") return null;
    const W = 320, H = 240, fps = 25, secs = 3;
    let vcfg = null;
    for (const codec of ["avc1.42001e", "avc1.4d001e", "avc1.64001e"]) {
      const cfg = { codec, width: W, height: H, bitrate: 600000, framerate: fps, avc: { format: "avc" } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { vcfg = cfg; break; } } catch { /* next */ }
    }
    if (!vcfg) return null;
    let acfg = null;
    if (typeof AudioEncoder !== "undefined") {
      for (const codec of ["mp4a.40.2", "opus"]) {
        const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 96000 };
        try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) { acfg = cfg; break; } } catch { /* next */ }
      }
    }
    const NS = await loadMuxer();
    const mux = new NS.Mp4Muxer({ video: { codec: vcfg.codec, width: W, height: H }, audio: acfg ? { codec: acfg.codec, sampleRate: 48000, channels: 2, duration: secs } : null });
    let err = null;
    if (acfg) {
      const ae = new AudioEncoder({ output: (c, m) => mux.addAudio(c, m), error: (e) => { err = e; } });
      ae.configure(acfg);
      const total = 48000 * secs;
      for (let i = 0; i < total; i += 960) {
        const n = Math.min(960, total - i);
        const d = new Float32Array(n * 2);
        for (let k = 0; k < n; k++) d[k] = d[k + n] = 0.3 * Math.sin((2 * Math.PI * 440 * (i + k)) / 48000);
        const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data: d });
        ae.encode(ad);
        ad.close();
      }
      await ae.flush();
      ae.close();
    }
    const ve = new VideoEncoder({ output: (c, m) => mux.addVideo(c, m), error: (e) => { err = e; } });
    ve.configure(vcfg);
    const cv = new OffscreenCanvas(W, H);
    const g = cv.getContext("2d", { alpha: false });
    for (let i = 0; i < fps * secs; i++) {
      const t = i / fps;
      g.fillStyle = `hsl(${210 + t * 30},60%,${30 + t * 8}%)`; g.fillRect(0, 0, W, H);
      g.fillStyle = "#f8fafc"; g.beginPath(); g.arc(40 + (t / secs) * (W - 80), H / 2 + Math.sin(t * 4) * 50, 22, 0, Math.PI * 2); g.fill();
      g.font = "600 20px system-ui, sans-serif"; g.fillText(`Oxibench sample ${t.toFixed(1)} s`, 12, H - 14);
      const vf = new VideoFrame(cv, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      ve.encode(vf, { keyFrame: i % fps === 0 });
      vf.close();
    }
    await ve.flush();
    ve.close();
    if (err) throw err;
    return new File([mux.finish()], "sample-video.mp4", { type: "video/mp4" });
  }
  /** A white page with a line of black text, for OCR. */
  async function sampleTextPng() {
    const c = document.createElement("canvas");
    c.width = 900; c.height = 300;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 900, 300);
    g.fillStyle = "#000"; g.font = "72px Arial, Helvetica, sans-serif"; g.fillText("HELLO OXIBENCH", 40, 170);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    return blob ? new File([blob], "sample-text.png", { type: "image/png" }) : null;
  }
  const SAMPLES = { docx: sampleDocx, pptx: samplePptx, xlsx: sampleXlsx, zip: sampleZip, gif: sampleGif, video: sampleVideo, "text-png": sampleTextPng };

  /* ------------------------------------------------ the shared runner (DESIGN.md §3)
   * Input: one drop zone and the chosen files. Options in the rail, with the engine note.
   * The primary action runs the job; the status line shows the engine download in bytes,
   * then per-file progress; Cancel sits under it. Files come back through ctx.results. */
  const acceptWords = (accept) => [...new Set(String(accept || "").split(",").map((a) => a.trim()).filter((a) => a.startsWith(".")).map((a) => a.slice(1).toUpperCase()))].slice(0, 6).join(", ");
  const mbs = (n) => `${(n / 1e6).toFixed(1)} MB`;
  /** An error as plain sentences: "file.pdf: The password does not open this PDF. Check the password field." */
  function sentences(info, input) {
    // Capitalise engine phrases ("the password does not open…"), never a leading file name.
    const cap = (t) => {
      const x = String(t || "").trim();
      if (!x) return "";
      const first = x.split(/\s/)[0];
      return (/[./_@\d]/.test(first) ? x : x[0].toUpperCase() + x.slice(1)) + (/[.!?…)]$/.test(x) ? "" : ".");
    };
    const msg = cap(info.message || "Something went wrong");
    const who = input && !msg.includes(input) ? `${input}: ` : "";
    return `${who}${msg}${info.hint ? ` ${cap(info.hint)}` : ""}`;
  }
  const toolsOf = (spec, values) => (typeof spec.tools === "function" ? spec.tools(values) : spec.tools || []);
  const labelOf = (spec, values) => (typeof spec.label === "function" ? spec.label(values) : spec.label || "Run");

  function sizeNote(manifest, mod, { fonts }) {
    if (!mod || !mod.bytes) return ""; // the desktop app's own engine is already there
    const wire = mod.gzip_bytes || mod.bytes;
    if (loadedThisSession.has(mod.name)) return "";
    const seen = fetchedBefore().has(mod.name);
    const fontsNote = fonts && mod.fonts && mod.fonts.used && manifest.fonts ? ` Plus a ${mbs(manifest.fonts.bytes)} font pack.` : "";
    return seen
      ? ""
      : `Downloads ${mbs(wire)} on first use, then works offline.${fontsNote}`;
  }

  /** Inspect results (video.metadata, audio.loudness, audio.tags) as key/value rows. */
  const LABELS = {
    duration: "Duration", video_codec: "Video codec", audio_codec: "Audio codec", width: "Width", height: "Height",
    frame_rate: "Frame rate", frame_count: "Frames", sample_rate: "Sample rate", channels: "Channels", gps: "GPS location",
    integrated_lufs: "Integrated loudness", loudness_range_lu: "Loudness range", true_peak_dbtp: "True peak",
    sample_peak_dbfs: "Sample peak", duration_secs: "Duration", cover_art: "Cover art",
  };
  const UNITS = { _lufs: "LUFS", _lu: "LU", _dbtp: "dBTP", _dbfs: "dBFS" };
  function fmtSeconds(n) {
    const t = Number(n);
    if (!Number.isFinite(t)) return String(n);
    const m = Math.floor(t / 60);
    const sec = t - m * 60;
    return `${m}:${sec.toFixed(sec % 1 ? 1 : 0).padStart(sec % 1 ? 4 : 2, "0")} (${Math.round(t * 1000) / 1000} s)`;
  }
  function flatPairs(obj, prefix = "") {
    const rows = [];
    for (const [k, val] of Object.entries(obj || {})) {
      const key = prefix ? `${prefix} ${k}` : (LABELS[k] || k.replace(/_/g, " "));
      if (val && typeof val === "object" && !Array.isArray(val)) {
        if (!Object.keys(val).length) continue;
        rows.push(...flatPairs(val, key));
        continue;
      }
      if (val == null || val === "" || (Array.isArray(val) && !val.length)) continue;
      let text = Array.isArray(val) ? val.join(", ") : String(val);
      const unit = Object.entries(UNITS).find(([suf]) => k.endsWith(suf));
      if (k === "duration" || k === "duration_secs") text = fmtSeconds(val);
      else if (unit && typeof val === "number") text = Number.isFinite(val) ? `${val.toFixed(1)} ${unit[1]}` : "silent";
      else if (k === "sample_rate" && val) text = `${val} Hz`;
      else if (k === "frame_rate" && val) text = `${Math.round(val * 1000) / 1000} fps`;
      else if ((k === "width" || k === "height") && typeof val === "number") text = `${val} px`;
      else if (k === "gps") text = val ? "Yes (Remove video metadata drops it)" : "No";
      else if (/codec$/.test(k)) text = String(val).toUpperCase() === "HEVC" ? "HEVC (H.265)" : String(val).toUpperCase() === "H264" ? "H.264" : String(val).toUpperCase();
      else if (typeof val === "boolean") text = val ? "Yes" : "No";
      rows.push([key, text]);
    }
    return rows;
  }

  /** Per-tool styles that the field helpers do not cover (preview boxes, the model card). */
  function injectStyles() {
    if (document.getElementById("oxi-wasm-css")) return;
    const s = document.createElement("style");
    s.id = "oxi-wasm-css";
    s.textContent = [
      ".xw-note{margin:0;font-size:12.5px;line-height:18px;color:var(--text-tertiary)}",
      ".xw-more>summary{cursor:pointer;min-height:44px;display:flex;align-items:center;gap:6px;font-size:13px;font-weight:500;color:var(--text-secondary)}",
      ".xw-more>summary::before{content:'▸'}.xw-more[open]>summary::before{content:'▾'}",
      ".xw-more>:not(summary){margin-top:12px}",
      ".xw-more:not([open])>:not(summary){display:none}",
      ".xw-media{display:grid;gap:8px}",
      ".xw-media video,.xw-media audio{width:100%;max-height:320px;border-radius:var(--radius-md);background:var(--bg-sunken)}",
      ".xw-media audio{height:40px;background:transparent}",
      ".xw-rng{display:grid;gap:8px}",
      ".xw-rng__track{position:relative;height:56px;border-radius:var(--radius-md);background:var(--bg-sunken);border:1px solid var(--border-subtle);touch-action:none;user-select:none;-webkit-user-select:none;cursor:pointer;overflow:visible}",
      ".xw-rng__pic{position:absolute;inset:0;width:100%;height:100%;border-radius:calc(var(--radius-md) - 1px);opacity:.9}",
      ".xw-rng__shade{position:absolute;top:0;bottom:0;background:color-mix(in oklab,var(--bg-canvas) 68%,transparent)}",
      ".xw-rng__sel{position:absolute;top:0;bottom:0;border-top:2px solid var(--accent-primary);border-bottom:2px solid var(--accent-primary);cursor:grab}",
      ".xw-rng__track.is-drag .xw-rng__sel{cursor:grabbing}",
      ".xw-rng__head{position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;background:var(--text-primary);pointer-events:none}",
      ".xw-rng__h{position:absolute;top:-4px;bottom:-4px;width:14px;margin-left:-7px;padding:0;border:0;border-radius:var(--radius-sm);background:var(--accent-primary);cursor:ew-resize;box-shadow:0 1px 4px rgb(0 0 0/.3)}",
      ".xw-rng__h::after{content:'';position:absolute;left:5px;right:5px;top:35%;bottom:35%;border-left:1px solid var(--on-accent);border-right:1px solid var(--on-accent);opacity:.8}",
      ".xw-rng__h:focus-visible{outline:2px solid var(--text-primary);outline-offset:2px}",
      ".xw-rng [hidden]{display:none!important}",
      ".xw-rng--pt .xw-rng__h{width:6px;margin-left:-3px;border-radius:3px}.xw-rng--pt .xw-rng__h::after{display:none}.xw-rng--pt .xw-rng__head{display:none}",
      ".xw-rng__bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}",
      ".xw-rng__read{font:500 12.5px/18px var(--font-mono);color:var(--text-secondary)}",
      "@media (pointer: coarse){.xw-rng__track{height:64px}.xw-rng__h{width:28px;margin-left:-14px}.xw-rng__h::after{left:12px;right:12px}.xw-rng--pt .xw-rng__h{width:12px;margin-left:-6px}}",
      ".xw-prev{display:grid;place-items:center;border-radius:var(--radius-md);background:var(--bg-sunken);padding:8px;min-width:0}",
      ".xw-prev img,.xw-prev video{display:block;max-width:100%;max-height:420px;height:auto;border-radius:var(--radius-sm,6px)}",
      ".xw-prev audio{width:100%}",
      ".xw-prev--checker{background:repeating-conic-gradient(var(--bg-sunken) 0 25%, var(--bg-elevated) 0 50%) 0 0/20px 20px}",
      ".xw-cancel{display:flex;justify-content:flex-end}",
      ".xw-model{display:grid;gap:10px;padding:12px;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-canvas)}",
      ".xw-model__h{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline}",
      ".xw-model .sx-kv{display:flex;flex-wrap:wrap}.xw-model .sx-kv>div{flex:1 1 120px}",
      ".xw-dl{display:grid;gap:6px}",
      ".xw-dl__bar{height:6px;border-radius:999px;background:var(--bg-sunken);overflow:hidden}",
      ".xw-dl__bar i{display:block;height:100%;width:0;background:var(--accent-primary);transition:width .15s linear}",
      ".xw-dl__t{font:500 12.5px/18px var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums}",
      ".xw-nosample .sx-file__sample{display:none}",
      ".xw-segs{list-style:none;margin:0;padding:0;max-height:360px;overflow:auto;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-canvas)}",
      ".xw-segs li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px;padding:8px 12px;font-size:14px;line-height:21px}",
      ".xw-segs li+li{border-top:1px solid var(--border-subtle)}",
      ".xw-segs time{font:500 12px/21px var(--font-mono);color:var(--text-tertiary);font-variant-numeric:tabular-nums}",
      ".xw-cmp{position:relative;overflow:auto;max-height:520px;border-radius:var(--radius-md);background:repeating-conic-gradient(var(--bg-sunken) 0 25%, var(--bg-elevated) 0 50%) 0 0/20px 20px}",
      ".xw-cmp__in{position:relative;margin:0 auto}",
      ".xw-cmp__in img{display:block;width:100%;height:auto;user-select:none;-webkit-user-drag:none}",
      ".xw-cmp__in .xw-cmp__after{position:absolute;inset:0;height:100%}",
      ".xw-cmp__line{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--accent-primary);pointer-events:none}",
      ".xw-cmp__tag{position:absolute;top:8px;padding:2px 8px;border-radius:var(--radius-sm,6px);background:var(--bg-surface);border:1px solid var(--border-subtle);font-size:12px;line-height:18px;color:var(--text-primary);pointer-events:none}",
      ".xw-cmp__tag--l{left:8px}.xw-cmp__tag--r{right:8px}",
      ".xw-split{display:grid;gap:6px}.xw-split input{width:100%}",
      ".xw-text{width:100%;min-height:180px;resize:vertical;font:400 14px/21px var(--font-sans)}",
      ".xw-colors{display:flex;flex-wrap:wrap;gap:12px 16px;align-items:flex-end}",
      ".xw-field-color input[type=color]{width:56px;height:40px;padding:2px;border-radius:var(--radius-md);border:1px solid var(--border-control);background:var(--bg-elevated)}",
      ".xw-mix{display:grid;gap:12px;min-width:0}",
      ".xw-mix__bar{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:12px;align-items:center}",
      ".xw-mix__bar input,.xw-stem__vol input{width:100%;min-width:0;accent-color:var(--accent-primary)}",
      ".xw-mix__time{font:500 12.5px/18px var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}",
      ".xw-mix__play{min-width:76px}",
      ".xw-mix [aria-pressed=true]{background:var(--accent-surface);border-color:var(--accent-border);color:var(--accent-text)}",
      ".xw-stems{list-style:none;margin:0;padding:0;border:1px solid var(--border-subtle);border-radius:var(--radius-md);background:var(--bg-canvas)}",
      ".xw-stem{display:grid;gap:8px;padding:12px;min-width:0}",
      ".xw-stem+.xw-stem{border-top:1px solid var(--border-subtle)}",
      ".xw-stem__top{display:flex;flex-wrap:wrap;gap:8px;align-items:center}",
      ".xw-stem__top b{flex:1 1 90px;font-size:14px}",
      ".xw-stem__vol{display:flex;gap:8px;align-items:center;flex:1 1 120px;max-width:220px;font-size:12.5px;color:var(--text-tertiary)}",
      ".xw-stem__wave{position:relative;height:40px;cursor:pointer;color:var(--accent-primary);background:var(--bg-sunken);border-radius:var(--radius-sm);overflow:hidden}",
      ".xw-stem__wave svg{display:block;width:100%;height:100%}",
      ".xw-stem.is-off .xw-stem__wave{color:var(--text-tertiary);opacity:.55}",
      ".xw-stem__head{position:absolute;top:0;bottom:0;left:0;width:2px;margin-left:-1px;background:var(--text-primary);pointer-events:none}",
      "@media (pointer: coarse){.xw-tap{min-height:40px;min-width:40px}}",
    ].join("\n");
    document.head.append(s);
  }

  /* ------------------------------------------------ range strip (Trim audio, Trim video, Video to GIF)
   * A picture of the whole file (waveform for audio, a row of frames for video) with two handles for the
   * part to keep. Handles, typed times and the Set start / Set end buttons all stay in sync.
   * range: { start, end } (end blank = to the end) or { start, len, maxLen } (a length field). */
  const RANGE_MAX_DECODE = 160 * 1024 * 1024;
  function makeRangeStrip(ctx, { player, file, isVideo, range, values, setField }) {
    const { el } = ctx;
    let dur = 0, a = 0, b = 0, dead = false, raf = 0, stopAt = null;
    // One point instead of a range (Grab a frame): one handle, no shading, no "Play selection".
    const point = Boolean(range.at);
    const canvas = el("canvas", { class: "xw-rng__pic", "aria-hidden": "true" });
    const shadeL = el("div", { class: "xw-rng__shade" });
    const shadeR = el("div", { class: "xw-rng__shade" });
    const sel = el("div", { class: "xw-rng__sel" });
    const head = el("div", { class: "xw-rng__head" });
    const mkHandle = (which) => el("button", { type: "button", class: `xw-rng__h xw-rng__h--${which}${point ? " xw-rng__h--pt" : ""}`, role: "slider", "aria-label": point ? "Frame to grab" : which === "a" ? "Start of the part to keep" : "End of the part to keep", "data-h": which });
    const hA = mkHandle("a"), hB = mkHandle("b");
    const track = el("div", { class: "xw-rng__track" }, canvas, shadeL, shadeR, sel, head, hA, hB);
    const read = el("span", { class: "xw-rng__read", "aria-live": "polite" });
    const playSel = el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Play selection" });
    const node = el("div", { class: "xw-rng", hidden: true }, track, el("div", { class: "xw-rng__bar" }, read, playSel));
    if (point) { hB.hidden = shadeL.hidden = shadeR.hidden = sel.hidden = playSel.hidden = true; node.classList.add("xw-rng--pt"); }

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const clock = (t) => { const d = Math.round(t * 10) / 10; const m = Math.floor(d / 60); return `${m}:${(d - m * 60).toFixed(1).padStart(4, "0")}`; };
    const secs = (t) => (t < 60 ? `${(Math.round(t * 10) / 10).toFixed(1)} s` : clock(t));
    const pct = (t) => `${dur ? (t / dur) * 100 : 0}%`;
    function draw() {
      if (!dur) return;
      shadeL.style.left = "0"; shadeL.style.width = pct(a);
      shadeR.style.left = pct(b); shadeR.style.right = "0";
      sel.style.left = pct(a); sel.style.width = pct(b - a);
      hA.style.left = pct(a); hB.style.left = pct(b);
      for (const [h, t] of [[hA, a], [hB, b]]) {
        h.setAttribute("aria-valuemin", "0"); h.setAttribute("aria-valuemax", String(Math.round(dur * 10) / 10));
        h.setAttribute("aria-valuenow", String(Math.round(t * 10) / 10)); h.setAttribute("aria-valuetext", fmtTime(t));
      }
      const whole = a <= 0.05 && b >= dur - 0.05;
      if (point) { read.textContent = `Frame at ${clock(a)} of ${clock(dur)} · drag, click the strip or use the arrow keys`; return; }
      read.textContent = `${clock(a)} → ${clock(b)} · keeps ${secs(b - a)} of ${secs(dur)}${whole && range.end ? " (the whole file: drag a handle)" : ""}`;
    }
    /** Values typed in the fields → handles. */
    function fromFields() {
      if (!dur) return;
      let s = 0, e = dur;
      if (point) {
        try { s = Number(parseTime(values[range.at])) || 0; } catch { s = a; }
        a = b = clamp(s, 0, dur);
        draw();
        return;
      }
      try { s = Number(parseTime(values[range.start])) || 0; } catch { /* half-typed */ }
      if (range.end) { try { const t = parseTime(values[range.end]); e = t === "" ? dur : Number(t); } catch { e = b || dur; } }
      else if (range.len) { let l = NaN; try { l = Number(parseTime(values[range.len])); } catch { /* half-typed */ } e = s + (Number.isFinite(l) && l > 0 ? l : 3); }
      a = clamp(s, 0, dur); b = clamp(e, a, dur);
      draw();
    }
    /** Handles → fields. */
    function toFields(which) {
      if (point) { setField(range.at, a > 0.0005 ? fmtTime(a) : "0"); return; }
      if (which !== "b") setField(range.start, a > 0.0005 ? fmtTime(a) : "0");
      if (range.end && which !== "a") setField(range.end, b >= dur - 0.05 ? "" : fmtTime(b));
      if (range.len) setField(range.len, fmtTime(Math.max(0.1, b - a)).replace(/^0:/, ""));
    }
    function move(which, t) {
      const minGap = Math.min(0.1, dur / 20);
      const maxLen = range.maxLen || Infinity;
      // Tenths of a second, like the fields, so a dragged selection keeps its exact length.
      if (t < dur - 0.05) t = Math.round(t * 10) / 10;
      if (point) { a = b = clamp(t, 0, Math.max(0, dur - 0.04)); draw(); return; }
      if (which === "a") a = clamp(t, Math.max(0, b - maxLen), b - minGap);
      else if (which === "b") b = clamp(t, a + minGap, Math.min(dur, a + maxLen));
      else { const w = b - a; a = clamp(t, 0, dur - w); b = a + w; }
      draw();
    }
    const timeAt = (clientX) => { const r = track.getBoundingClientRect(); return r.width ? clamp(((clientX - r.left) / r.width) * dur, 0, dur) : 0; };
    let drag = null;
    track.addEventListener("pointerdown", (e) => {
      if (!dur || e.button > 0) return;
      const h = e.target.closest(".xw-rng__h");
      const t = timeAt(e.clientX);
      let which = h ? h.dataset.h : null;
      if (!which && e.target === sel) which = "both";
      if (!which && point) { move("a", t); toFields("a"); player.currentTime = a; moveHead(); which = "a"; }
      if (!which) { player.currentTime = t; moveHead(); return; }
      e.preventDefault();
      drag = { which, off: which === "both" ? t - a : 0, id: e.pointerId };
      track.setPointerCapture(e.pointerId);
      track.classList.add("is-drag");
      if (h) h.focus({ preventScroll: true });
    });
    track.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const t = timeAt(e.clientX);
      move(drag.which, drag.which === "both" ? t - drag.off : t);
      if (drag.which !== "both") { player.currentTime = drag.which === "a" ? a : b; moveHead(); }
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const w = drag.which; drag = null;
      track.classList.remove("is-drag");
      toFields(w === "both" ? null : w);
    };
    track.addEventListener("pointerup", endDrag);
    track.addEventListener("pointercancel", endDrag);
    for (const h of [hA, hB]) {
      h.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 1 : 0.1;
        const which = h.dataset.h;
        const cur = which === "a" ? a : b;
        let t = null;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") t = cur - step;
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") t = cur + step;
        else if (e.key === "Home") t = 0;
        else if (e.key === "End") t = dur;
        if (t === null) return;
        e.preventDefault();
        move(which, t);
        toFields(which);
        if (point) { player.currentTime = a; moveHead(); }
      });
    }
    function moveHead() {
      if (!dur) return;
      head.style.left = pct(clamp(player.currentTime || 0, 0, dur));
      if (stopAt !== null && player.currentTime >= stopAt) { player.pause(); stopAt = null; playSel.textContent = "Play selection"; }
    }
    const loop = () => { moveHead(); if (!player.paused) raf = requestAnimationFrame(loop); };
    player.addEventListener("play", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); });
    player.addEventListener("pause", () => { cancelAnimationFrame(raf); moveHead(); if (stopAt !== null) { stopAt = null; playSel.textContent = "Play selection"; } });
    player.addEventListener("seeked", moveHead);
    playSel.addEventListener("click", () => {
      if (stopAt !== null) { player.pause(); return; }
      player.currentTime = a;
      stopAt = b - 0.02;
      playSel.textContent = "Stop";
      player.play().catch(() => { stopAt = null; playSel.textContent = "Play selection"; });
    });

    /* the picture: waveform (audio) or frames (video) */
    async function paint() {
      const W = Math.max(300, Math.round((track.clientWidth || 600) * Math.min(2, window.devicePixelRatio || 1)));
      const H = Math.round(W * (56 / Math.max(300, track.clientWidth || 600)));
      canvas.width = W; canvas.height = H;
      const g = canvas.getContext("2d");
      if (!g) return;
      const css = getComputedStyle(node);
      if (!isVideo) {
        if (file.size > RANGE_MAX_DECODE || typeof OfflineAudioContext === "undefined") return;
        let buf;
        try {
          const ac = new OfflineAudioContext(1, 1, 22050);
          buf = await ac.decodeAudioData(await file.arrayBuffer());
        } catch { return; }
        if (dead) return;
        const ch = [];
        for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) ch.push(buf.getChannelData(c));
        const n = ch[0].length, per = Math.max(1, Math.floor(n / W));
        g.fillStyle = css.getPropertyValue("--accent-primary").trim() || "#c2410c";
        let peakAll = 0;
        const peaks = new Float32Array(W);
        for (let x = 0; x < W; x++) {
          let pk = 0;
          const from = x * per, to = Math.min(n, from + per);
          for (const d of ch) for (let i = from; i < to; i += 4) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > pk) pk = v; }
          peaks[x] = pk; if (pk > peakAll) peakAll = pk;
        }
        const k = peakAll > 0 ? (H / 2 - 2) / peakAll : 0;
        for (let x = 0; x < W; x++) { const h = Math.max(1, peaks[x] * k); g.fillRect(x, H / 2 - h, 1, h * 2); }
        node.dataset.pic = "wave";
        return;
      }
      // Frames: a second, muted element seeks to evenly spaced times and draws each frame.
      const v = document.createElement("video");
      v.muted = true; v.preload = "auto"; v.playsInline = true; v.src = player.currentSrc || player.src;
      try {
        await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(rej, 8000); });
        const ar = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
        const fw = Math.max(1, Math.round(H * ar));
        const count = Math.max(2, Math.min(16, Math.ceil(W / fw)));
        for (let i = 0; i < count && !dead; i++) {
          const t = Math.min(dur - 0.05, ((i + 0.5) / count) * dur);
          await new Promise((res) => { const done = () => { v.removeEventListener("seeked", done); res(); }; v.addEventListener("seeked", done); v.currentTime = Math.max(0, t); setTimeout(done, 3000); });
          g.drawImage(v, i * (W / count), 0, W / count, H);
        }
        node.dataset.pic = "frames";
      } catch { /* no picture: the handles still work */ }
      finally { v.removeAttribute("src"); v.load(); }
    }

    function ready() {
      const d = player.duration;
      if (!Number.isFinite(d) || d <= 0 || dead) return;
      dur = d;
      node.hidden = false;
      fromFields();
      moveHead();
      paint();
    }
    if (player.readyState >= 1) ready(); else player.addEventListener("loadedmetadata", ready, { once: true });
    const hook = (key) => { if (point ? key === range.at : key === range.start || key === range.end || key === range.len) fromFields(); };
    return { node, hook, destroy() { dead = true; cancelAnimationFrame(raf); } };
  }

  /** One option of a tool as a labelled control that keeps values[o.key] up to date (tool pages, Batch). */
  function optionField(o, { el, prefs, values, inputsByKey = {}, changed, typed = () => {}, enter = () => {} }) {
    const remember = o.remember !== false && ["select", "range", "check", "color"].includes(o.type);
    const pref = remember && prefs ? prefs(o.key, o.def) : null;
    let start = pref ? pref.get() : o.def;
    if (o.type === "select" && !o.choices.some(([v]) => v === String(start))) start = o.def;
    if (o.type === "range" && !(Number(start) >= o.min && Number(start) <= o.max)) start = o.def;
    const save = (v) => { if (pref) pref.set(v); };
    let node;
    if (o.type === "check") {
      const input = el("input", { type: "checkbox", name: o.key, checked: Boolean(start) });
      values[o.key] = Boolean(start);
      input.addEventListener("change", () => { values[o.key] = input.checked; save(input.checked); changed(); });
      node = el("label", { class: "sx-check" }, input, el("span", { text: o.label }));
    } else if (o.type === "range") {
      const fmt = o.fmt || String;
      const out = el("output", { text: fmt(start) });
      const input = el("input", { type: "range", name: o.key, min: String(o.min), max: String(o.max), step: String(o.step || 1), value: String(start), "aria-label": o.label });
      values[o.key] = String(start);
      input.addEventListener("input", () => { values[o.key] = input.value; out.textContent = fmt(input.value); save(input.value); changed(); });
      node = el("label", { class: "sx-field" }, el("span", {}, `${o.label} `, out), input);
    } else if (o.type === "select") {
      const sel = el("select", { name: o.key }, ...o.choices.map(([v, t]) => el("option", { value: v, text: t })));
      sel.value = String(start);
      values[o.key] = sel.value;
      sel.addEventListener("change", () => { values[o.key] = sel.value; save(sel.value); changed(); });
      node = el("label", { class: "sx-field" }, el("span", { text: o.label }), sel);
    } else if (o.type === "color") {
      const input = el("input", { type: "color", name: o.key, value: String(start) });
      values[o.key] = String(start);
      input.addEventListener("input", () => { values[o.key] = input.value; save(input.value); changed(); });
      node = el("label", { class: "sx-field xw-field-color" }, el("span", { text: o.label }), input);
    } else if (o.type === "password") {
      const input = el("input", { type: "password", name: o.key, autocomplete: "off" });
      values[o.key] = "";
      input.addEventListener("input", () => { values[o.key] = input.value; changed(); });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); enter(); } });
      node = el("label", { class: "sx-field" }, el("span", { text: o.label }), input);
    } else {
      const input = el("input", { type: "text", name: o.key, value: o.def || "", placeholder: o.placeholder || "", inputmode: o.inputmode || null, autocomplete: "off", spellcheck: "false" });
      values[o.key] = o.def || "";
      input.addEventListener("input", () => { values[o.key] = input.value; typed(o.key); changed(); });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); enter(); } });
      inputsByKey[o.key] = input;
      node = el("label", { class: "sx-field" }, el("span", { text: o.label }), input);
    }
    return node;
  }

  /** Build the tool page for one spec. models: MODELS ids the tool needs (E.ml). */
  function mountTool(mount, ctx, spec, { models: modelIds = null } = {}) {
    const { el } = ctx;
    injectStyles();
    registerIsolation();
    const values = {};
    const files = [];
    let manifest = null;
    let mod = null;
    let modelsReady = !modelIds;
    const idsNow = () => (typeof modelIds === "function" ? modelIds(values) : modelIds);
    let running = null; // { cancel(), cancelled }
    const objectUrls = new Set();
    const keepUrl = (blob) => { const u = URL.createObjectURL(blob); objectUrls.add(u); return u; };
    /** Stop media elements that play a blob URL before the URL goes (else they log load errors). */
    const unload = (root) => { for (const m of root.querySelectorAll("video, audio")) { m.pause(); m.removeAttribute("src"); m.load(); } };
    const dropUrls = () => { for (const u of objectUrls) URL.revokeObjectURL(u); objectUrls.clear(); };
    ctx.onCleanup(() => { unload(viewBody); dropUrls(); if (running) running.cancel(); });

    /* ---------------- options */
    const fieldNodes = [];
    const inputsByKey = {};
    const fieldHooks = new Set();
    const optField = (o) => {
      const node = optionField(o, { el, prefs: ctx.prefs, values, inputsByKey, changed: () => changed(), typed: (key) => { for (const h of fieldHooks) h(key); }, enter: () => act.run() });
      fieldNodes.push([o, node]);
      return node;
    };
    const setField = (key, v, from) => {
      values[key] = v;
      if (inputsByKey[key]) inputsByKey[key].value = v;
      for (const h of fieldHooks) if (h !== from) h(key);
      if (spec.ready) changed();
    };

    const pwd = el("input", { type: "password", name: "password", autocomplete: spec.password === "new" ? "new-password" : "current-password" });
    const pwd2 = el("input", { type: "password", name: "password2", autocomplete: "new-password" });
    const recip = el("textarea", { name: "recipients", rows: "2", placeholder: "age1… (one per line)", spellcheck: "false" });
    values.mode = "encrypt";
    const pwdNodes = [];
    let modeSeg = null;
    if (spec.password === "new") {
      pwdNodes.push(el("label", { class: "sx-field" }, el("span", { text: "Password" }), pwd), el("label", { class: "sx-field" }, el("span", { text: "Repeat password" }), pwd2));
    } else if (spec.password === "open") {
      pwdNodes.push(el("label", { class: "sx-field" }, el("span", { text: "Current password" }), pwd));
    } else if (spec.password === "age") {
      modeSeg = el("div", { class: "sx-seg", role: "group", "aria-label": "Mode" });
      for (const [v, t] of [["encrypt", "Encrypt"], ["decrypt", "Decrypt .age"]]) {
        modeSeg.append(el("button", { type: "button", dataset: { v }, "aria-pressed": String(v === "encrypt"), text: t, onClick: () => setMode(v) }));
      }
      const armorNode = optField({ key: "armor", label: "ASCII armor (text output)", type: "check" });
      fieldNodes.pop();
      const pwd2Wrap = el("label", { class: "sx-field" }, el("span", { text: "Repeat passphrase" }), pwd2);
      const recipWrap = el("label", { class: "sx-field" }, el("span", { text: "Or encrypt to age public keys" }), recip);
      const pwdLabel = el("span", { text: "Passphrase" });
      pwdNodes.push(el("div", { class: "sx-field" }, el("span", { text: "Mode" }), modeSeg),
        el("label", { class: "sx-field" }, pwdLabel, pwd), pwd2Wrap, recipWrap, armorNode);
      function setMode(m) {
        values.mode = m;
        for (const b of modeSeg.children) b.setAttribute("aria-pressed", String(b.dataset.v === m));
        pwd2Wrap.hidden = recipWrap.hidden = armorNode.hidden = m === "decrypt";
        pwdLabel.textContent = m === "decrypt" ? "Passphrase of the file" : "Passphrase";
        pwd.autocomplete = m === "decrypt" ? "current-password" : "new-password";
        ctx.results(null);
        ctx.status(null);
        changed();
      }
      recip.addEventListener("input", () => { pwd2Wrap.hidden = values.mode === "decrypt" || Boolean(recip.value.trim()); changed(); });
    }
    for (const n of [pwd, pwd2]) n.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); act.run(); } });
    const optNodes = (spec.opts || []).map(optField);
    const engineNote = el("p", { class: "xw-note", text: "Checking the in-browser engine…" });
    /* spec.converter: the target of a document tool whose options are the converter's own (convert.js), so both
     * offer the same choices. The controls follow the formats of the files; page choices are not remembered. */
    const convNode = spec.converter ? el("div", { class: "xw-conv" }) : null;
    const convPref = spec.converter && ctx.prefs ? ctx.prefs("documentOptions", {}) : null;
    const convOpts = Object.assign({}, convPref && convPref.get(), { pages: "" });
    const convMore = { open: false };
    let convShown = "";
    function drawConverter() {
      const conv = window.OXI_CONVERT;
      if (!convNode || !manifest || !conv || !conv.optionForm) return;
      const froms = [...new Set((files.length ? files : [{ name: `x${String(spec.accept).split(",")[0]}` }]).map((f) => formatOf(manifest, f.name)).filter(Boolean))];
      const keys = conv.optionKeys(spec.converter, froms, files.length || 1);
      if (keys.join() === convShown) return;
      convShown = keys.join();
      convNode.textContent = "";
      convNode.append(conv.optionForm(keys, convOpts, () => { if (convPref) convPref.set(Object.assign({}, convOpts, { pages: "" })); }, convMore));
    }
    /** The job for one file: the converter's settings for its format. */
    const converterJob = (f) => window.OXI_CONVERT.jobFor(formatOf(manifest, f.name), spec.converter, convOpts);
    const helpNote = spec.help ? el("p", { class: "xw-note", text: spec.help }) : null;

    /* The Sheet list of a spreadsheet tool: the names inside the one workbook chosen. */
    async function listSheets() {
      const sel = optNodes[(spec.opts || []).findIndex((o) => o.key === "sheet")].querySelector("select");
      const reset = () => { sel.replaceChildren(el("option", { value: "", text: "First sheet" })); values.sheet = ""; values.__sheets = []; };
      reset();
      if (files.length !== 1 || !manifest) return;
      const f = files[0];
      try {
        const { client } = await getClient();
        const pm = pickModule(manifest, { tools: ["sheet.split"] });
        const report = await client.probe({ name: f.name, data: await f.arrayBuffer() }, pm && pm.name);
        const info = report && (report.report || report);
        const sheets = ((info && info.sheet && info.sheet.sheets) || []).map((x) => x.name).filter(Boolean);
        if (files[0] !== f || sheets.length < 2) return;
        values.__sheets = sheets;
        sel.append(el("option", { value: "*", text: `All ${sheets.length} sheets, one CSV each` }), ...sheets.map((n) => el("option", { value: n, text: n })));
      } catch { /* the first sheet, as before */ }
    }

    /* ---------------- input */
    const listEl = el("ul", { class: "sx-files xw-files", hidden: true });
    const media = el("div", { class: "xw-media", hidden: true });
    const sameFile = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    function addFiles(incoming) {
      const fs = Array.from(incoming || []).filter(Boolean);
      if (!fs.length) return;
      if (running) { ctx.toast("Wait for this run to finish, or cancel it, before adding files.", "info"); return; }
      const ok = fs.filter((f) => window.OXI_FORMATS.acceptMatches(spec.accept, f));
      const wrong = fs.filter((f) => !ok.includes(f));
      const empty = ok.filter((f) => f.size === 0);
      const take = ok.filter((f) => f.size > 0);
      if (wrong.length) ctx.status("warn", `${wrong.map((f) => f.name).slice(0, 3).join(", ")}${wrong.length > 3 ? "…" : ""}: not a file this tool takes. It takes ${acceptWords(spec.accept)}.`, { code: "E-SITE-TYPE" });
      else if (empty.length) ctx.status("warn", `${empty[0].name} is empty (0 bytes).`, { code: "E-SITE-EMPTY" });
      else ctx.status(null);
      if (!take.length) return;
      if (!spec.multiple) files.length = 0;
      for (const f of spec.multiple ? take : take.slice(0, 1)) if (!files.some((g) => sameFile(f, g))) files.push(f);
      ctx.results(null);
      clearView();
      drawFiles();
      changed();
      if (spec.prefill) prefill();
      if (spec.sheets) listSheets();
    }
    /** Read something from the first file (its tags) into the fields, in the background. */
    let prefillSeq = 0;
    async function prefill() {
      const my = ++prefillSeq;
      const f = files[0];
      const keys = spec.prefill.keys;
      values.__prefilled = {};
      for (const k of keys) setField(k, "");
      for (const n of mount.querySelectorAll(".xw-prefill")) n.remove();
      if (!f) return;
      const note = el("p", { class: "muted xw-prefill", text: "Reading the tags in this file…" });
      listEl.after(note);
      try {
        const m = await loadManifest();
        const pm = pickModule(m, { tools: [spec.prefill.tool] });
        if (!pm) throw new Error("no module");
        const { client } = await getClient();
        const r = await client.run({ pipeline: { steps: [{ tool: spec.prefill.tool }] } }, [{ name: f.name, data: await f.arrayBuffer() }], { module: pm.name }).result;
        if (my !== prefillSeq || kitGone()) return;
        const res = (((r.summary && r.summary.inspect) || [])[0] || {}).result || {};
        const got = {};
        // A field typed into while the file was being read keeps what was typed.
        for (const k of keys) if (typeof res[k] === "string" && res[k].trim()) { got[k] = res[k].trim(); if (!String(values[k] || "").trim()) setField(k, got[k]); }
        values.__prefilled = got;
        const n = Object.keys(got).length;
        note.textContent = n ? `${n} tag${n === 1 ? "" : "s"} read from the file. Edit them, or clear a field to remove that tag.` : "This file has no tags yet.";
        changed();
      } catch {
        if (my === prefillSeq) note.textContent = "The current tags could not be read; fill in the ones to set.";
      }
    }
    const kitGone = () => !mount.isConnected;
    function drawFiles() {
      listEl.textContent = "";
      files.forEach((f, i) => listEl.append(el("li", {},
        el("span", { text: f.name, title: f.name }),
        el("span", { class: "muted", text: ctx.fmtBytes(f.size) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Remove", "aria-label": `Remove ${f.name}`, onClick: () => { files.splice(i, 1); drawFiles(); changed(); } }))));
      if (files.length > 1) listEl.append(el("li", { class: "xw-files__all" }, el("span", { class: "muted", text: `${files.length} files · ${ctx.fmtBytes(files.reduce((s, f) => s + f.size, 0))}` }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Remove all", onClick: () => { files.length = 0; drawFiles(); changed(); } })));
      listEl.hidden = files.length === 0;
      if (spec.prefill && !files.length && Object.keys(values.__prefilled || {}).length) prefill();
      drawMedia();
    }
    /** The input player for tools with time fields: play, then copy the time into a field. */
    let mediaUrl = null;
    let mediaFile = null;
    function drawMedia() {
      const f = files[0];
      if (f && f === mediaFile && !media.hidden) return;
      unload(media);
      media.textContent = "";
      if (mediaUrl) { URL.revokeObjectURL(mediaUrl); mediaUrl = null; }
      mediaFile = f || null;
      if (!spec.scrub || !f) { media.hidden = true; return; }
      const isVideo = /^video\//.test(f.type) || /\.(mp4|m4v|mov|webm|mkv)$/i.test(f.name);
      mediaUrl = URL.createObjectURL(f);
      const player = el(isVideo ? "video" : "audio", { src: mediaUrl, controls: true, playsinline: true, preload: "metadata", "aria-label": `Preview of ${f.name}` });
      const btns = el("div", { class: "sx-btns" }, ...Object.entries(spec.scrub).map(([key, label]) => el("button", {
        type: "button", class: "btn btn--ghost btn--sm xw-tap", text: label,
        onClick: () => { setField(key, fmtTime(player.currentTime)); changed(); ctx.toast(`${label.replace(/^Set |^Use /, "")}: ${fmtTime(player.currentTime)}`, "info"); },
      })));
      player.addEventListener("error", () => { media.hidden = true; }, { once: true });
      media.append(player);
      if (rangeStrip) { rangeStrip.destroy(); fieldHooks.delete(rangeStrip.hook); rangeStrip = null; }
      if (spec.range) {
        rangeStrip = makeRangeStrip(ctx, { player, file: f, isVideo, range: spec.range, values, setField: (k, v) => { setField(k, v, rangeStrip && rangeStrip.hook); changed(); } });
        fieldHooks.add(rangeStrip.hook);
        media.append(rangeStrip.node);
      }
      media.append(btns);
      media.hidden = false;
    }
    let rangeStrip = null;
    ctx.onCleanup(() => { if (rangeStrip) rangeStrip.destroy(); unload(media); if (mediaUrl) URL.revokeObjectURL(mediaUrl); });

    const drop = ctx.fileDrop({
      accept: spec.accept || "", multiple: Boolean(spec.multiple),
      label: spec.multiple ? "Drop files here or click to browse" : "Drop a file here or click to browse",

      onFiles: addFiles,
      // Our own sample for kinds the shell cannot make (video, GIF, Office files, archives).
      // spec.sampleValues fills options that make the sample do something (Trim gets a range).
      sample: spec.sample && SAMPLES[spec.sample] ? async () => {
        const got = await SAMPLES[spec.sample]();
        if (got && spec.sampleValues) { for (const [k, v] of Object.entries(spec.sampleValues)) setField(k, v); changed(); }
        return got;
      } : undefined,
    });
    if (spec.noSample) drop.classList.add("xw-nosample");
    ctx.input(spec.multiple ? "Files" : "File", drop, listEl, media);

    /* ---------------- models (E.ml) */
    let modelsUi = null;
    if (modelIds) {
      modelsUi = modelsPanel(ctx, idsNow(), async () => { await checkModels(); changed(); });
      ctx.input("Model (one-time setup)", modelsUi.node);
    }
    async function checkModels() {
      if (!modelIds) return;
      let ok = true;
      for (const id of idsNow()) if (!(await modelInstalled(id))) ok = false;
      modelsReady = ok;
    }

    const inFold = (i) => Boolean(spec.opts[i].more);
    const folded = optNodes.filter((_, i) => inFold(i));
    const fold = folded.length ? el("details", { class: "xw-more" }, el("summary", { text: "More options" }), ...folded) : null;
    ctx.options(optNodes.length || pwdNodes.length || convNode ? "Options" : "Engine", ...pwdNodes, ...optNodes.filter((_, i) => !inFold(i)), fold, convNode, helpNote, engineNote);

    /* ---------------- output */
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Cancel", onClick: () => { if (running) running.cancel(); } });
    const runSec = ctx.output(null);
    const runBody = runSec.querySelector(".sx-sec__b") || runSec;
    const viewSec = ctx.output("Preview");
    const viewBody = viewSec.querySelector(".sx-sec__b") || viewSec;
    const viewTitle = viewSec.querySelector(".sx-sec__h");
    const showCancel = (on) => {
      runBody.textContent = "";
      if (on) runBody.append(el("div", { class: "xw-cancel" }, cancelBtn));
      runSec.hidden = !on;
      cancelBtn.disabled = false;
      cancelBtn.textContent = "Cancel";
    };
    let viewStop = null; // stops what a custom result is playing
    const onClear = (fn) => { viewStop = fn; };
    const stopView = () => { if (viewStop) viewStop(); viewStop = null; };
    ctx.onCleanup(stopView);
    function clearView() { stopView(); unload(viewBody); viewBody.textContent = ""; viewSec.hidden = true; dropUrls(); }
    function showView(title, ...nodes) {
      unload(viewBody);
      viewBody.textContent = "";
      if (viewTitle) viewTitle.textContent = title;
      viewBody.append(...nodes.filter(Boolean));
      viewSec.hidden = false;
    }

    /* ---------------- the action */
    const act = ctx.action({ label: labelOf(spec, values), run: () => run() });
    function currentModule() {
      if (!manifest) return null;
      const inFmts = spec.inFmt ? [spec.inFmt] : files.map((f) => formatOf(manifest, f.name));
      const tools = toolsOf(spec, values);
      return pickModule(manifest, { tools, inFmts: inFmts.length ? inFmts : [spec.inFmt || null], outFmt: spec.outFmt || null });
    }
    function changed() {
      act.setLabel(labelOf(spec, values));
      if (modelsUi && modelsUi.setIds(idsNow())) { modelsReady = false; checkModels().then(changed); }
      for (const [o, node] of fieldNodes) if (o.show) node.hidden = !o.show(values);
      if (!manifest) { act.setDisabled(true); return; }
      drawConverter();
      mod = currentModule();
      const guess = mod || pickModule(manifest, { tools: toolsOf(spec, values), inFmts: [spec.inFmt || formatOf(manifest, `x${String(spec.accept || "").split(",")[0]}`)], outFmt: spec.outFmt || null });
      if (files.length && !mod && toolsOf(spec, values).length + (spec.outFmt ? 1 : 0) > 0) {
        engineNote.textContent = "These files and options do not work together here. Check the file types, or use the command line in About.";
      } else if (modelIds && !modelsReady) {
        engineNote.textContent = "Add the model first (above).";
      } else {
        engineNote.textContent = sizeNote(manifest, mod || guess, spec) || "";
      }
      act.setDisabled(running ? false : !files.length || files.length < (spec.minFiles || 1) || !mod || !modelsReady);
      // spec.ready(values): a reason the run would do nothing (a trim of the whole file). The button says what to do instead.
      const why = !running && files.length && spec.ready ? spec.ready(values) : null;
      if (why) { act.setLabel(why); act.setDisabled(true); }
    }

    function showErr(e) {
      const info = errInfo(e);
      ctx.status("err", sentences(info), { code: info.code });
      ctx.sound("error");
    }

    async function run() {
      if (running) return;
      if (!files.length) { showErr(siteErr("E-SITE-NOFILE", "Add a file first.")); return; }
      const encrypting = spec.password === "new" || (spec.password === "age" && values.mode === "encrypt" && !recip.value.trim());
      if (encrypting) {
        if (!pwd.value) { showErr(siteErr("E-SITE-PASSWORD", `Enter a ${spec.password === "age" ? "passphrase or an age public key" : "password"} first.`)); pwd.focus(); return; }
        if (pwd.value !== pwd2.value) { showErr(siteErr("E-SITE-PASSWORD", "The two passwords differ. Type the same one twice.")); pwd2.focus(); return; }
      }
      if ((spec.password === "open" || (spec.password === "age" && values.mode === "decrypt")) && !pwd.value) {
        showErr(siteErr("E-SITE-PASSWORD", "Enter the password of the file.")); pwd.focus(); return;
      }
      values.password = pwd.value;
      values.recipients = recip.value;
      let job;
      if (spec.custom) { await runCustom(); return; }
      try { job = spec.job(values, files.slice()); if (spec.converter) files.forEach(converterJob); } catch (e) { showErr(e); return; }
      // Model runs take as long as they take (the engine's 60 s per file would stop them); Cancel is always there.
      if (modelIds) job.timeout = 0;
      mod = currentModule();
      const tools = toolsOf(spec, values);
      if (!mod) { showErr(siteErr("E-SITE-MODULE", "These files and options do not work together here.", "Check the file types, or use the command line in About.")); return; }
      const extraJobs = spec.render === "inspect" ? spec.more || [] : [];
      await execute(job, extraJobs, tools.length ? mod.name : null);
    }

    /** An H.264 copy of plan.start..plan.end of `file` made by the browser's own decoder, or null
     *  when this browser cannot decode it (editors/video-transcode.js). */
    async function loadTranscoder() {
      if (!window.OXI_VIDEO || typeof window.OXI_VIDEO.toH264 !== "function") {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = new URL("editors/video-transcode.js", document.baseURI).href;
          s.onload = resolve;
          s.onerror = () => reject(siteErr("E-SITE-OFFLINE", navigator.onLine === false
            ? "The video decoder has not been downloaded on this device yet. Connect once to use it offline."
            : "Could not load the video decoder. Check your connection and try again."));
          document.head.append(s);
        });
      }
    }
    async function decodeInBrowser(file, plan, setBusy, cancelled) {
      await loadTranscoder();
      return window.OXI_VIDEO.toH264(file, {
        start: plan.start, end: plan.end, maxWidth: plan.maxWidth, fps: plan.fps, cancelled,
        onProgress: (i, n) => setBusy(`Decoding with your browser: frame ${i} of ${n}…`, i / n),
      });
    }

    /** The stretch as lossless APNG frames at GIF size (Make GIF), or null when this browser cannot. */
    async function apngInBrowser(file, plan, setBusy, cancelled) {
      await loadTranscoder();
      if (typeof window.OXI_VIDEO.toApng !== "function") return null;
      return window.OXI_VIDEO.toApng(file, {
        start: plan.start, end: plan.end, maxWidth: plan.maxWidth, fps: plan.fps, cancelled,
        // The engine's pixel limit (268 M pixels over all frames), said before any decoding.
        check: (w, h, n) => {
          if (w * h * n > 268e6) throw siteErr("E-VIDEO-GIF-TOO-BIG", `A GIF of ${n} frames at ${w}×${h} is too large to make here.`, "Use a shorter stretch of the video, a lower frame rate or a smaller width.");
        },
        onProgress: (i, n) => setBusy(`Decoding with your browser: frame ${i} of ${n}…`, i / n),
      });
    }

    /** A smaller H.264 copy made by the browser (Compress video), or null when it cannot. */
    async function encodeInBrowser(file, plan, setBusy, cancelled) {
      await loadTranscoder();
      return window.OXI_VIDEO.toH264(file, {
        start: plan.start, end: plan.end, maxSide: plan.maxSide, bpp: plan.bpp, fps: plan.fps || undefined, videoBytes: plan.videoBytes, cancelled,
        onProgress: (i, n) => setBusy(`Re-encoding: frame ${i} of ${n}…`, i / n),
      });
    }

    /** Stills at plan.stills (seconds), named like the engine's: "clip.png" for one, else "clip-001.png"…, or null
     *  when this browser cannot decode the video. */
    async function stillsInBrowser(file, plan, setBusy, cancelled) {
      await loadTranscoder();
      const jpeg = plan.format === "jpeg";
      const blobs = await window.OXI_VIDEO.framesAt(file, plan.stills, {
        type: jpeg ? "image/jpeg" : "image/png", cancelled,
        onProgress: (i, n) => setBusy(`Decoding with your browser: ${i} of ${n}…`, i / n),
      });
      if (!blobs) return null;
      const stem = stemOf(file.name);
      const ext = jpeg ? "jpg" : "png";
      const width = Math.max(3, String(blobs.length).length);
      return Promise.all(blobs.map(async (b, i) => ({
        name: plan.single ? `${stem}.${ext}` : `${stem}-${String(i + 1).padStart(width, "0")}.${ext}`,
        format: jpeg ? "jpeg" : "png", input: file.name, data: await b.arrayBuffer(),
      })));
    }

    /** A tool that runs its own way (speech to text, upscaling): spec.custom does the work and draws the result. */
    async function runCustom() {
      const stop = new AbortController();
      running = { cancel() { cancelBtn.disabled = true; cancelBtn.textContent = "Cancelling…"; stop.abort(); } };
      ctx.results(null);
      clearView();
      showCancel(true);
      act.setDisabled(false);
      const setBusy = (text, frac) => {
        ctx.status("busy", text, typeof frac === "number" ? { progress: frac } : undefined);
        act.setBusy(true, "Working…");
        act.setProgress(typeof frac === "number" ? frac : null);
      };
      setBusy("Starting the engine…");
      try {
        const done = await spec.custom(files[0], values, { ctx, setBusy, signal: stop.signal, showView, keepUrl, onClear });
        showCancel(false);
        ctx.status(done && done.warn ? "warn" : "ok", done.message, done.warn ? { code: done.warn } : { autoHide: 8000 });
      } catch (e) {
        showCancel(false);
        if (stop.signal.aborted || (e && e.code === "E-CANCELLED")) ctx.status("warn", "Cancelled. Nothing was saved.", { code: "E-CANCELLED" });
        else showErr(e);
      } finally {
        running = null;
        act.setProgress(null);
        changed();
      }
    }

    /** Run the job(s), with download progress in bytes, per-file progress and Cancel. */
    async function execute(job, extraJobs, moduleName) {
      const inputs = files.slice();
      const state = { cancelled: false, handle: null, cancel() { this.cancelled = true; cancelBtn.disabled = true; cancelBtn.textContent = "Cancelling…"; if (this.handle) this.handle.cancel(); this.abort?.(); } };
      running = state;
      const checkCancel = () => { if (state.cancelled) throw { code: "E-CANCELLED", message: "Cancelled." }; };
      ctx.results(null);
      clearView();
      showCancel(true);
      act.setDisabled(false);
      const setBusy = (text, frac) => {
        ctx.status("busy", text, typeof frac === "number" ? { progress: frac } : undefined);
        act.setProgress(typeof frac === "number" ? frac : null);
      };
      setBusy("Starting the engine…");
      // Engine and font downloads, in bytes.
      const sizes = new Map();
      for (const m of manifest.modules) sizes.set(new URL(m.wasm, engineUrl("")).pathname, { name: m.name, bytes: m.bytes });
      if (manifest.fonts) sizes.set(new URL(manifest.fonts.file, engineUrl("")).pathname, { name: "fonts", bytes: manifest.fonts.bytes });
      const onFetch = ({ path, loaded, done }) => {
        const info = sizes.get(path);
        if (!info || state.cancelled) return;
        const what = info.name === "fonts" ? "Downloading fonts" : "Downloading engine";
        if (done) { setBusy(info.name === "fonts" ? "Fonts ready. Working…" : "Engine ready. Working…"); return; }
        setBusy(`${what}: ${(loaded / 1e6).toFixed(1)} of ${mbs(info.bytes)}`, info.bytes ? Math.min(1, loaded / info.bytes) : null);
        act.setBusy(true, "Downloading…");
      };
      fetchListeners.add(onFetch);
      const warnings = [];
      let started = 0;
      const n = inputs.length;
      const onEvent = (ev) => {
        if (state.cancelled) return;
        if (ev.event === "started") {
          started = Math.min(n, started + 1);
          act.setBusy(true, "Working…");
          setBusy(`Working on ${ev.input || "your file"}${n > 1 ? ` (${started} of ${n})` : ""}…`, n > 1 ? (started - 1) / n : null);
        } else if (ev.event === "progress") {
          const total = Number(ev.total) || 0;
          const done = Number(ev.done) || 0;
          const inner = total ? Math.min(1, done / total) : null;
          const unit = ev.unit ? (total === 1 ? ev.unit : /[^aeiou]y$/.test(ev.unit) ? `${ev.unit.slice(0, -1)}ies` : /s$/.test(ev.unit) ? ev.unit : `${ev.unit}s`) : "";
          const file = n > 1 ? `File ${started} of ${n}: ` : "";
          setBusy(`${file}${total ? `${done} of ${total} ${unit}` : `${done} ${unit}`}`.trim() + "…", inner == null ? null : n > 1 ? (Math.max(0, started - 1) + inner) / n : inner);
        } else if (ev.event === "warning") {
          // A note for people, not a log line: no code, a capital and a full stop.
          const w = String(ev.message || ev.code || "").trim().replace(/^\w/, (c) => c.toUpperCase()).replace(/\s*;\s*/g, "; ");
          warnings.push(/[.!?]$/.test(w) ? w : `${w}.`);
        }
      };
      const t0 = performance.now();
      try {
        // Cancel answers at once, even while the engine is still on its way.
        const stopped = new Promise((_, no) => { state.abort = () => no({ code: "E-CANCELLED", message: "Cancelled." }); });
        stopped.catch(() => {});
        const { client } = await Promise.race([getClient(), stopped]);
        checkCancel();
        if (modelIds) {
          if (typeof client.installModel !== "function") throw siteErr("E-WASM-ML", "This build of the in-browser engine cannot load models.", "Use the command line in About.");
          setBusy("Loading the model into the engine…");
          await installModels(client, modelIds);
          checkCancel();
        }
        const total = inputs.reduce((s, f) => s + f.size, 0);
        const runJob = async (j, list, module) => {
          if (total > 8e6) setBusy(`Reading ${mbs(total)}…`);
          // Each input is read into one fresh ArrayBuffer that the client transfers (moves) to
          // the worker, so a 50 MB video is not copied again on this side.
          const data = await Promise.all(list.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
          checkCancel();
          state.handle = client.run(j, data, module ? { onEvent, module } : { onEvent });
          const r = await Promise.race([state.handle.result, stopped]);
          state.handle = null;
          if (r.module) { loadedThisSession.add(r.module); markFetched(r.module); }
          return r;
        };
        const runOne = async (j, module = moduleName) => {
          started = 0;
          if (!spec.converter) return runJob(j, inputs, module);
          // Files of different formats take different settings: one run for each set of settings.
          const groups = new Map();
          for (const f of inputs) {
            const own = converterJob(f);
            const key = JSON.stringify(own);
            if (!groups.has(key)) groups.set(key, { job: own, list: [] });
            groups.get(key).list.push(f);
          }
          const all = { outputs: [], summary: { failures: [], errors: [] } };
          for (const g of groups.values()) {
            let r;
            try { r = await runJob(g.job, g.list, module); }
            catch (e) { if (state.cancelled || groups.size === 1) throw e; all.summary.failures.push({ ...errInfo(e), input: g.list[0].name }); continue; }
            all.outputs.push(...(r.outputs || []));
            all.summary.failures.push(...((r.summary && r.summary.failures) || []));
            all.summary.errors.push(...((r.summary && r.summary.errors) || []));
            if (groups.size === 1) return r;
          }
          return all;
        };
        let res = null;
        let undecodable = null;
        let viaBrowser = false;
        const original = inputs[0];
        if (typeof spec.prepare === "function") { await spec.prepare(job, values, (j) => runOne(j)); checkCancel(); }
        if (typeof spec.browserFirst === "function") {
          const plan = spec.browserFirst(values);
          // Already under the size asked for: nothing to gain by re-encoding.
          if (plan.targetBytes && original.size <= plan.targetBytes && plan.sound && !plan.maxSide && !plan.fps) {
            showCancel(false);
            ctx.status("ok", `${original.name} is already ${mbs(original.size)}, under your limit. Nothing was changed.`);
            return;
          }
          if (plan.targetBytes) {
            // What the sound takes of the budget: the track itself, as it is copied over unchanged.
            let audioBytes = 0;
            if (plan.sound) {
              setBusy("Measuring the sound…");
              try {
                const a = await runOne({ pipeline: { steps: [{ tool: "video.extract-audio" }] } });
                audioBytes = (a.outputs || []).reduce((n2, o) => n2 + (o.data ? o.data.byteLength : 0), 0);
              } catch (e) { if (state.cancelled) throw e; }
              checkCancel();
            }
            plan.videoBytes = plan.targetBytes * 0.96 - audioBytes;
            if (plan.videoBytes < 20000) throw siteErr("E-SITE-SIZE", `The sound alone is ${mbs(audioBytes)}, which leaves no room for the picture.`, "Choose a larger size, or remove the sound.");
          }
          for (let attempt = 0; ; attempt++) {
          const copy = await encodeInBrowser(original, plan, setBusy, () => state.cancelled);
          checkCancel();
          if (!copy) {
            // Blame the browser only when the file really is a video: ask the engine to read it
            // first, so a damaged file says so instead of sending people to another browser.
            let readable = true;
            try {
              const r = await runOne({ pipeline: { steps: [{ tool: "video.metadata" }] } });
              if ((r.summary && r.summary.failures || []).length) throw r.summary.failures[0];
            } catch (e) {
              if (state.cancelled) throw e;
              readable = false;
            }
            checkCancel();
            if (!readable) throw siteErr("E-SITE-VIDEO-DAMAGED", `${original.name} could not be read as a video: it looks damaged, or it is not really a video file.`, "If it plays elsewhere, export it again and retry.");
            throw siteErr("E-SITE-VIDEO-ENCODE", "This browser cannot re-encode this video.", "Use Safari, or Chrome or Edge on a Mac or Windows PC. iPhone videos (HEVC) need one of those.");
          }
          const asOutput = async () => ({ outputs: [{ name: copy.name, format: "mp4", input: original.name, data: await copy.arrayBuffer() }], summary: {} });
          if (plan.sound) {
            setBusy("Adding the original sound…");
            inputs.splice(0, inputs.length, copy, original);
            const silent = (f) => f && f.code === "E-VIDEO-NO-AUDIO";
            try { res = await runOne(job); } catch (e) { if (!silent(e)) throw e; res = null; }
            const fails = (res && res.summary && res.summary.failures) || [];
            // A video with no sound: the new picture alone is the result.
            if (!res || (fails.length === 1 && silent(fails[0]) && !(res.outputs || []).some((o) => o.data))) res = await asOutput();
            else for (const o of res.outputs || []) o.input = original.name;
            inputs.splice(0, inputs.length, original);
          } else res = await asOutput();
          // Encoders only aim at a bitrate: when the result is over the goal, once more, lower.
          const made = (res.outputs || []).reduce((n2, o) => n2 + (o.data ? o.data.byteLength : 0), 0);
          if (!plan.targetBytes || made <= plan.targetBytes || attempt >= 2) break;
          plan.videoBytes *= (plan.targetBytes / made) * 0.92;
          }
        } else {
          const cannotDecode = (f) => f && f.code === "E-VIDEO-CODEC-UNSUPPORTED";
          const canFallBack = typeof spec.browserDecode === "function" && inputs.length === 1;
          try { res = await runOne(job); } catch (e) { if (!canFallBack || !cannotDecode(e)) throw e; undecodable = e; }
          if (res && canFallBack) {
            const fs = (res.summary && res.summary.failures) || [];
            if (fs.length === 1 && cannotDecode(fs[0]) && !(res.outputs || []).some((o) => o.data)) undecodable = fs[0];
          }
          if (undecodable) {
            // The engine cannot decode this codec (iPhone HEVC). If the browser can, it decodes the
            // stretch the tool needs into H.264 and the engine works on that.
            const plan = spec.browserDecode(values);
            setBusy("The engine cannot decode this video; trying your browser's decoder…");
            if (plan.everyNth) {
              await loadTranscoder();
              const ft = window.OXI_VIDEO.frameTimes ? await window.OXI_VIDEO.frameTimes(inputs[0]) : null;
              if (!ft) throw undecodable;
              // A hair past each frame's start, so rounding never lands on the frame before.
              plan.stills = ft.times.filter((_, i) => i % plan.everyNth === 0).map((t) => t + 1e-4);
              plan.single = false;
              if (ft.width * ft.height * plan.stills.length > 268e6) {
                throw siteErr("E-VIDEO-FRAMES-TOO-MANY", `${plan.stills.length} frames of ${ft.width}×${ft.height} are too many to keep at once.`, "Use a larger step or a shorter stretch of the video.");
              }
            }
            if (plan.stills) {
              const outs = await stillsInBrowser(inputs[0], plan, setBusy, () => state.cancelled);
              checkCancel();
              if (!outs) throw undecodable;
              res = { outputs: outs, summary: {} };
            } else {
              const frames = plan.apng ? await apngInBrowser(inputs[0], plan, setBusy, () => state.cancelled) : null;
              checkCancel();
              if (frames) {
                const m = pickModule(manifest, { tools: plan.apng.tools, inFmts: ["png"], outFmt: plan.apng.outFmt });
                if (!m) throw undecodable;
                inputs[0] = frames;
                res = await runOne(plan.apng.job, m.name);
              } else {
                const copy = await decodeInBrowser(inputs[0], plan, setBusy, () => state.cancelled);
                checkCancel();
                if (!copy) throw undecodable;
                inputs[0] = copy;
                res = await runOne(plan.job);
              }
            }
            viaBrowser = true;
          }
        }
        // A second stage on the outputs, in whichever module can (Extract audio → MP3).
        const second = typeof spec.then === "function" ? spec.then(values) : null;
        const firsts = (res.outputs || []).filter((o) => o.data);
        if (second && firsts.length) {
          checkCancel();
          const m2 = pickModule(manifest, { tools: second.tools, inFmts: firsts.map((o) => formatOf(manifest, o.name)), outFmt: second.outFmt || null });
          if (!m2) throw siteErr("E-SITE-MODULE", "This engine build has no module for the second step.", "Choose “As recorded”, or use the command line in About.");
          const earlier = (res.summary && res.summary.failures) || [];
          const kept = inputs.slice();
          inputs.splice(0, inputs.length, ...firsts.map((o) => new File([o.data], o.name)));
          try { res = await runOne(second.job, m2.name); } finally { inputs.splice(0, inputs.length, ...kept); }
          res.summary = { ...(res.summary || {}), failures: [...earlier, ...((res.summary && res.summary.failures) || [])] };
        }
        // Further runs whose files join the first run's (every sheet of a workbook).
        const rest = typeof spec.rest === "function" && inputs.length === 1 ? spec.rest(values) : [];
        if (rest.length) {
          const named = (list, label) => (list || []).map((o) => ({ ...o, name: withSuffix(o.name, `-${label.replace(/[\\/:*?"<>|]+/g, "_")}`) }));
          const all = named(res.outputs, spec.firstLabel(values));
          for (const x of rest) {
            checkCancel();
            const r = await runOne(x.job);
            all.push(...named(r.outputs, x.label));
            res.summary = { ...(res.summary || {}), failures: [...((res.summary && res.summary.failures) || []), ...((r.summary && r.summary.failures) || [])] };
          }
          res.outputs = all;
        }
        const failures = [...((res.summary && res.summary.failures) || [])];
        const inspect = [...((res.summary && res.summary.inspect) || [])];
        for (const j of extraJobs) {
          checkCancel();
          const r2 = await runOne(j);
          inspect.push(...((r2.summary && r2.summary.inspect) || []));
          failures.push(...((r2.summary && r2.summary.failures) || []));
        }
        const elapsed = Math.round(performance.now() - t0);
        showCancel(false);
        const outs = (res.outputs || []).filter((o) => o.data);
        let postNote = "";
        if (typeof spec.post === "function" && outs.length && !(NATIVE && mod.name === "native")) { // the app's engine does all of it
          const pr = await spec.post(outs, values, { setBusy, cancelled: () => state.cancelled });
          checkCancel();
          if (pr) {
            postNote = pr.note || "";
            if (pr.handled) for (let i = warnings.length - 1; i >= 0; i--) if (pr.handled.test(warnings[i])) warnings.splice(i, 1);
          }
        }
        // Compression that does not help hands the original back, never a bigger file.
        let keptOriginal = 0;
        if (spec.keepSmaller) {
          const byName = new Map(inputs.map((f) => [f.name, f]));
          for (const o of outs) {
            const src = o.input ? byName.get(o.input) : inputs.length === 1 && outs.length === 1 ? inputs[0] : null;
            if (src && src.size > 0 && o.data.byteLength >= src.size) { o.data = await src.arrayBuffer(); keptOriginal++; }
          }
        }
        if (spec.render === "inspect") showInspect(inspect);
        else if (spec.render === "ocr-text") showOcrText(res, inputs[0]);
        else if (outs.length) showFiles(outs, inputs);
        let note = viaBrowser ? " Decoded by your browser." : "";
        const goal = typeof spec.browserFirst === "function" ? spec.browserFirst(values).targetBytes : 0;
        if (goal && outs.length === 1 && outs[0].data.byteLength > goal) note += ` This is ${mbs(outs[0].data.byteLength)}: the encoder could not get under ${mbs(goal)}. Choose a smaller picture size or trim the video.`;
        if (spec.compareSize && outs.length === 1 && original && original.size > 0) {
          const after = outs[0].data.byteLength;
          note += after < original.size
            ? ` ${Math.max(1, Math.round((1 - after / original.size) * 100))}% smaller than the original.`
            : " Not smaller than the original. Choose a smaller size or Smaller file.";
        }
        if (postNote && keptOriginal < outs.length) note += postNote;
        if (keptOriginal) note += keptOriginal === outs.length && outs.length === 1
          ? " This setting cannot make it smaller, so you get the original back. Try Strong."
          : ` ${keptOriginal} of ${outs.length} PDFs could not be made smaller; those are the originals.`;
        finish(failures, warnings, elapsed, spec.render ? inspect.length : outs.length, note);
      } catch (e) {
        showCancel(false);
        const info = errInfo(e);
        if (info.code === "E-CANCELLED" || state.cancelled) ctx.status("warn", "Cancelled. Nothing was saved.", { code: "E-CANCELLED" });
        else showErr(e);
      } finally {
        fetchListeners.delete(onFetch);
        running = null;
        act.setProgress(null);
        changed();
      }
    }

    function finish(failures, warnings, elapsed, made, note = "") {
      const secs = elapsed < 1000 ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(1)} s`;
      if (failures.length) {
        const f = errInfo(failures[0]);
        const lead = made ? `${failures.length} of ${files.length} file${files.length === 1 ? "" : "s"} failed. ` : "";
        ctx.status(made ? "warn" : "err", `${lead}${sentences(f, failures[0].input)}`, { code: f.code });
        ctx.sound("error");
      } else if (!made) {
        ctx.status("warn", "The engine finished but made no file.", { code: "E-SITE-EMPTY" });
      } else {
        ctx.status("ok", `Done in ${secs}.${note}${warnings.length ? ` ${warnings.length} warning${warnings.length === 1 ? "" : "s"}: ${warnings[0]}${warnings.length > 1 ? " …" : ""}` : ""}`, { autoHide: warnings.length ? false : 8000 });
      }
    }

    function showFiles(outs, inputs) {
      const byName = new Map(inputs.map((f) => [f.name, f]));
      const inNames = new Set(inputs.map((f) => f.name.toLowerCase()));
      const suffix = OUT_SUFFIX[ctx.tool.id] || "";
      const used = new Set();
      const list = outs.map((o) => {
        const mime = MIME[o.format] || undefined;
        const src = o.input ? byName.get(o.input) : inputs.length === 1 && outs.length === 1 ? inputs[0] : null;
        const sameKind = src && (spec.compareSize || extOf(src.name) === extOf(o.name));
        let name = spec.rename ? spec.rename(o.name, inputs) : o.name;
        // An edited copy never carries the exact name of the file it came from: "talk.wav" → "talk-trimmed.wav".
        if (suffix && inNames.has(name.toLowerCase())) name = withSuffix(name, suffix);
        name = uniqueName(name, used);
        return { name, bytes: new Uint8Array(o.data), mime, before: sameKind ? src.size : undefined };
      });
      const stem = stemOf(inputs[0] && inputs[0].name);
      ctx.results(list, { zipName: `${stem}-${ctx.tool.id}.zip`, title: list.length > 1 ? `${list.length} files are ready` : undefined });
      if (spec.preview || modelIds) {
        const first = list[0];
        const mime = first.mime || "";
        const k = mime.split("/")[0];
        const playable = k === "image" || (["audio", "video"].includes(k) && document.createElement(k).canPlayType(first.name.endsWith(".opus") ? "audio/ogg; codecs=opus" : mime));
        if (playable) {
          const url = keepUrl(new Blob([first.bytes], { type: mime }));
          const node = k === "image"
            ? el("img", { src: url, alt: `Preview of ${first.name}` })
            : el(k, { src: url, controls: true, playsinline: true, preload: "metadata", "aria-label": `Preview of ${first.name}` });
          showView(`Preview · ${first.name}`, el("div", { class: `xw-prev${mime === "image/png" && modelIds ? " xw-prev--checker" : ""}` }, node));
        }
      }
    }

    function showInspect(items) {
      const byInput = new Map();
      for (const it of items) {
        const k = it.input || "file";
        if (!byInput.has(k)) byInput.set(k, []);
        byInput.get(k).push(...flatPairs(it.result));
      }
      if (!byInput.size) return;
      const json = JSON.stringify(items.map((i) => ({ input: i.input, tool: i.tool, result: i.result })), null, 2);
      const stem = stemOf(files[0] && files[0].name);
      showView(byInput.size > 1 ? `Details of ${byInput.size} files` : "Details",
        ...[...byInput].map(([name, rows]) => el("div", { class: "sx-field" },
          byInput.size > 1 ? el("span", { text: name }) : null,
          rows.length ? el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { class: v.length > 18 ? "is-small" : null, text: v }))))
            : el("p", { class: "muted", text: "Nothing to report." }))),
        el("div", { class: "sx-btns" },
          el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Copy as JSON", onClick: () => ctx.copy(json, "details") }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Download .json", onClick: () => ctx.download(new Blob([json], { type: MIME.json }), `${stem}-info.json`, MIME.json) })));
    }

    function showOcrText(res, file) {
      const item = ((res.summary && res.summary.inspect) || [])[0];
      let text = "";
      if (item && item.result) text = typeof item.result.text === "string" ? item.result.text : (item.result.words || []).map((w) => w.text).join(" ");
      if (!item) {
        const out = (res.outputs || []).find((o) => o.data);
        if (out) { try { text = JSON.parse(new TextDecoder().decode(out.data)).text || ""; } catch { text = new TextDecoder().decode(out.data); } }
      }
      const stem = stemOf(file.name);
      const ta = el("textarea", { class: "xw-text", rows: "8", "aria-label": "Recognised text", spellcheck: "false" });
      ta.value = text;
      const files2 = () => [
        { name: `${stem}.txt`, bytes: new TextEncoder().encode(ta.value), mime: "text/plain" },
        { name: `${stem}.md`, bytes: new TextEncoder().encode(ta.value), mime: "text/markdown" },
      ];
      const docxBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Make .docx" });
      docxBtn.addEventListener("click", async () => {
        docxBtn.disabled = true;
        docxBtn.textContent = "Making .docx…";
        try {
          const { client } = await getClient();
          const r = await client.run({ format: "docx" }, [{ name: `${stem}.md`, data: new TextEncoder().encode(ta.value).buffer }]).result;
          if (r.module) { loadedThisSession.add(r.module); markFetched(r.module); }
          const out = (r.outputs || []).find((o) => o.data);
          if (!out) throw (r.summary && r.summary.failures && r.summary.failures[0]) || siteErr("E-SITE-EMPTY", "No document was made.");
          ctx.results([...files2(), { name: `${stem}.docx`, bytes: new Uint8Array(out.data), mime: MIME.docx }], { zipName: `${stem}-text.zip` });
        } catch (e) { showErr(e); } finally { docxBtn.disabled = false; docxBtn.textContent = "Make .docx"; }
      });
      showView("Recognised text",
        text ? null : el("div", { class: "sx-msg sx-msg--warn", text: "No text was found on this image." }),
        ta,
        el("div", { class: "sx-btns" },
          el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Copy text", onClick: () => ctx.copy(ta.value, "text") }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Update files", onClick: () => ctx.results(files2(), { zipName: `${stem}-text.zip` }) }),
          docxBtn));
      if (text) ctx.results(files2(), { zipName: `${stem}-text.zip` });
    }

    /* ---------------- start */
    // Opened with files (home, "Use in…", a share): take them and start when nothing is missing.
    const autoRun = Boolean(ctx.files && ctx.files.length);
    act.setDisabled(true);
    viewSec.hidden = true;
    runSec.hidden = true;
    drawFiles();
    Promise.all([loadManifest(), checkModels()]).then(([m]) => {
      manifest = m;
      if (modelIds && !pickModule(manifest, { tools: toolsOf(spec, values), outFmt: spec.outFmt || null })) {
        engineNote.textContent = "";
        ctx.status("warn", `This engine build has no ML module (${toolsOf(spec, values).join(" + ")}). Add the model now; until then, use the command line in About.`, { code: "E-WASM-ML" });
      }
      changed();
      if (autoRun && files.length && !spec.manual && modelsReady && mod) {
        try { if (spec.job) spec.job(Object.assign({}, values, { password: "" }), files.slice()); } catch { return; }
        act.run();
      }
    }, (e) => {
      engineNote.textContent = "";
      ctx.status("warn", `The in-browser engine is not on this copy of the site (${e && e.message ? e.message : e}). Run the same tool on your computer: see Command line in About.`, { code: "E-SITE-ENGINE" });
    });
    if (autoRun) addFiles(ctx.files);
  }

  /* ------------------------------------------------ E.wasm */
  E.wasm = function runWasm(mount, ctx) {
    const spec = SPECS[ctx.tool.id];
    if (!spec) {
      ctx.status("err", `No in-browser recipe for ${ctx.tool.id}. Use the command line in About.`, { code: "E-SITE" });
      return;
    }
    mountTool(mount, ctx, spec);
  };

  /* ------------------------------------------------ Models panel */
  function modelsPanel(ctx, ids, onChange) {
    const { el } = ctx;
    injectStyles();
    let shown = ids.slice();
    const wrap = el("div", { class: "sx-sec__b" });
    const cards = el("div", { class: "sx-sec__b" });
    const msg = el("div", {});
    const foot = el("p", { class: "xw-note" });
    wrap.append(cards, foot, msg);
    const bars = new Map(); // id -> { bar, text }
    const accepted = new Set();
    const showErr = (code, message, hint) => { msg.textContent = ""; msg.append(el("div", { class: "sx-msg sx-msg--err", role: "alert" }, `${message}${hint ? ` ${hint}` : ""} `, el("code", { text: code }))); };
    const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener noreferrer", text });
    const button = (text, onClick, cls = "btn--ghost") => el("button", { type: "button", class: `btn btn--sm xw-tap ${cls}`, text, onClick });
    let seq = 0;
    async function draw() {
      const my = ++seq;
      const nodes = [];
      for (const id of shown) {
        const m = MODELS[id];
        const installed = await modelInstalled(id);
        const have = installed ? 0 : await modelHave(id);
        const st = downloadState(id);
        const busy = Boolean(st && st.done);
        const total = modelBytes(id);
        const many = m.files.length > 1;
        const input = NATIVE ? "" : el("input", { type: "file", accept: ".onnx,.json", multiple: many, hidden: true });
        if (input) input.addEventListener("change", async () => {
          const fs = Array.from(input.files || []);
          input.value = "";
          await addFiles(id, fs);
        });
        const accept = el("input", { type: "checkbox", checked: accepted.has(id) });
        const pickBtn = button(installed ? "Replace file…" : `Choose file${many ? "s" : ""}…`, () => input.click());
        const getBtn = installed || busy ? null : button(have ? `Resume download (${mbOf(total - have)} left)` : `Download model (${mbOf(total)})`, () => { msg.textContent = ""; ensureModel(id).then(() => ctx.toast("Model stored on this device"), () => {}); }, "btn--primary");
        const gate = () => { const ok = !m.needsAccept || installed || accepted.has(id); pickBtn.disabled = !ok || busy; if (getBtn) getBtn.disabled = !ok; };
        accept.addEventListener("change", () => { if (accept.checked) accepted.add(id); else accepted.delete(id); gate(); });
        gate();
        let progress = null;
        if (busy) {
          const bar = el("i", {});
          const text = el("span", { class: "xw-dl__t" });
          progress = el("div", { class: "xw-dl", role: "status" }, el("div", { class: "xw-dl__bar" }, bar), text);
          bars.set(id, { bar, text });
          paint(id);
        }
        const fail = !busy && !installed && st && st.error;
        nodes.push(el("div", { class: "xw-model", dataset: { model: id } },
          el("div", { class: "xw-model__h" },
            el("b", { text: m.title }),
            el("span", { class: installed ? "fmt fmt--sheets" : "fmt", text: installed ? "Installed" : busy ? "Downloading" : have ? "Partly downloaded" : "Not installed" })),
          installed ? el("p", { class: "xw-note" }, `${mbOf(total)} · ${m.licence} · `, link(`https://huggingface.co/${m.repo}`, "huggingface.co")) : el("dl", { class: "sx-kv" },
            el("div", {}, el("dt", { text: "Size" }), el("dd", { class: "is-small", text: mbOf(total) })),
            el("div", {}, el("dt", { text: "Licence" }), el("dd", { class: "is-small", text: m.licence })),
            el("div", {}, el("dt", { text: "From" }), el("dd", { class: "is-small" }, link(`https://huggingface.co/${m.repo}`, "huggingface.co")))),
          installed ? null : NATIVE ? el("p", { class: "xw-note", text: "Downloads from huggingface.co; your files are not sent." }) : el("p", { class: "xw-note" }, "Downloads from huggingface.co; your files are not sent. Or save the file", many ? "s" : "", " yourself (",
            ...m.files.flatMap((f, i) => [i ? ", " : "", link(f.url, f.path.split("/").pop())]), ") and choose ", many ? "them" : "it", " here."),
          m.needsAccept && !installed ? el("label", { class: "sx-check" }, accept,
            el("span", {}, "I accept the ", link("https://creativecommons.org/licenses/by-sa/4.0/", m.licence), " licence of these weights")) : null,
          fail ? el("div", { class: "sx-msg sx-msg--err", role: "alert" }, `${st.error.message}${st.error.hint ? ` ${st.error.hint}` : ""} `, el("code", { text: st.error.code })) : null,
          progress,
          el("div", { class: "sx-btns" }, getBtn, busy ? button("Cancel download", () => cancelDownload(id)) : null, busy || NATIVE ? null : pickBtn,
            installed || (have && !busy) ? button(installed ? "Remove" : "Discard partial file", () => remove(id)) : null),
          input));
      }
      if (my !== seq) return;
      cards.replaceChildren(...nodes);
      foot.textContent = NATIVE ? "Models are kept on this computer, work offline and are shared with the oxi command line." : "Models are kept on this device and work offline.";
    }
    function paint(id) {
      const st = downloadState(id), b = bars.get(id);
      if (!st || !b) return;
      b.bar.style.width = `${Math.min(100, (st.loaded / st.total) * 100)}%`;
      b.text.textContent = st.checking ? "Checking the SHA-256…" : `${(st.loaded / 1e6).toFixed(1)} of ${mbOf(st.total)}`;
    }
    async function remove(id) {
      const m = MODELS[id];
      downloads.delete(id);
      if (NATIVE) await NATIVE.models.remove(m).catch((e) => showErr(e.code, e.message, e.hint));
      else for (const f of m.files) { await modelStore.remove(f.path); await modelStore.removePart(f.path); }
      if (clientP) {
        try {
          const { client } = await clientP;
          if (typeof client.removeModel === "function") for (const f of m.files) await client.removeModel(f.path).catch(() => {});
        } catch { /* engine not running */ }
      }
      await draw();
      onChange();
    }
    async function addFiles(id, fs) {
      const m = MODELS[id];
      msg.textContent = "";
      let added = 0;
      for (const file of fs) {
        const buf = await file.arrayBuffer();
        const sized = m.files.filter((f) => sizesOf(f).includes(buf.byteLength));
        const hash = sized.length ? await sha256Hex(buf) : null;
        const target = sized.find((f) => hashesOf(f).includes(hash));
        if (!target) {
          showErr("E-ML-MODEL-HASH", `${file.name} is not one of the ${m.title} files (its size or SHA-256 differs).`, `Expected ${m.files.map((f) => `${f.path.split("/").pop()} (${f.bytes} bytes)`).join(" or ")}.`);
          continue;
        }
        try {
          await modelStore.put(target.path, buf);
          await modelStore.removePart(target.path);
          added++;
        } catch (e) {
          showErr("E-ML-STORE", `Could not store ${file.name}: ${e && e.message ? e.message : e}.`, "Private windows may block site storage.");
        }
      }
      if (added) ctx.toast(`Stored ${added} model file${added === 1 ? "" : "s"}`);
      await draw();
      onChange();
    }
    // Follow downloads started here or elsewhere; unhook when the panel has left the page.
    let wasBusy = new Set();
    let attached = false;
    const watch = (id) => {
      if (wrap.isConnected) attached = true;
      else if (attached) { downloadListeners.delete(watch); return; }
      if (!shown.includes(id)) return;
      const st = downloadState(id);
      const busy = Boolean(st && st.done);
      if (busy && wasBusy.has(id) && bars.get(id)) { paint(id); return; }
      if (busy) wasBusy.add(id); else wasBusy.delete(id);
      draw().then(onChange);
    };
    downloadListeners.add(watch);
    draw();
    return { node: wrap, refresh: draw, setIds(next) { if (next.join() === shown.join()) return false; shown = next.slice(); msg.textContent = ""; draw(); return true; } };
  }

  /* ------------------------------------------------ private ML workers
   * Speech and upscaling get their own workers: Cancel ends them at once (terminate), and ending them after a
   * run returns the hundreds of megabytes a model takes. */
  async function mlWorker(ids, signal) {
    if (NATIVE) {
      const client = (await getClient()).client.session();
      const stop = () => client.terminate();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) throw mlErr("E-CANCELLED", "Cancelled.");
      return { client, close() { signal.removeEventListener("abort", stop); stop(); } };
    }
    const mod = await import(engineUrl("js/client.js"));
    const client = new mod.OxiClient({
      baseUrl: engineUrl(""), keepModels: false, sharedCancel: false,
      createWorker: () => {
        const w = new Worker(new URL("engine-worker.js", document.baseURI), { type: "module", name: "oxi-ml" });
        w.addEventListener("message", (e) => { const d = e.data; if (d && d.oxi_fetch) for (const fn of fetchListeners) fn(d.oxi_fetch); });
        return w;
      },
    });
    const stop = () => client.terminate();
    signal.addEventListener("abort", stop, { once: true });
    const close = () => { signal.removeEventListener("abort", stop); client.terminate(); };
    try {
      await client.init();
      for (const id of ids) for (const f of MODELS[id].files) await client.installModel(f.path, await modelStore.get(f.path));
      if (signal.aborted) throw new Error("cancelled");
    } catch (e) { close(); throw signal.aborted ? mlErr("E-CANCELLED", "Cancelled.") : e; }
    return { client, close };
  }
  async function needModel(id) {
    if (!(await modelInstalled(id))) throw mlErr("E-ML-MODEL-MISSING", `The ${MODELS[id].title} model is not on this device yet.`, "Download it first.");
  }
  const failureOf = (r) => r && r.summary && (r.summary.failures || [])[0];
  function clock(sec) {
    const t = Math.max(0, Math.round(sec));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
    return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(t % 60).padStart(2, "0")}`;
  }
  const about = (sec) => (sec < 90 ? `about ${Math.max(1, Math.round(sec / 5) * 5)} seconds` : `about ${Math.round(sec / 60)} minutes`);

  /* ------------------------------------------------ speech to text */
  const LANGUAGES = [["auto", "Detect automatically"], ["en", "English"], ["ar", "Arabic"], ["bn", "Bengali"], ["zh", "Chinese"], ["cs", "Czech"], ["da", "Danish"], ["nl", "Dutch"], ["fi", "Finnish"], ["fr", "French"], ["de", "German"], ["el", "Greek"], ["he", "Hebrew"], ["hi", "Hindi"], ["hu", "Hungarian"], ["id", "Indonesian"], ["it", "Italian"], ["ja", "Japanese"], ["ko", "Korean"], ["ms", "Malay"], ["no", "Norwegian"], ["fa", "Persian"], ["pl", "Polish"], ["pt", "Portuguese"], ["ro", "Romanian"], ["ru", "Russian"], ["es", "Spanish"], ["sw", "Swahili"], ["sv", "Swedish"], ["ta", "Tamil"], ["th", "Thai"], ["tr", "Turkish"], ["uk", "Ukrainian"], ["ur", "Urdu"], ["vi", "Vietnamese"]];
  const SPEECH_MAX_SECONDS = 3600;
  const SPEECH_MAX_BYTES = 2e9;

  /** 16 kHz mono WAV, the input Whisper wants, decoded by the browser (audio and the sound of videos). Null when
   *  this browser cannot decode the file; the engine then reads it itself. */
  async function wav16k(blob) {
    if (typeof OfflineAudioContext === "undefined") return null;
    let audio;
    try { audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer()); } catch { return null; }
    const n = audio.length;
    const out = new ArrayBuffer(44 + n * 2);
    const v = new DataView(out);
    const tag = (at, t) => { for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i)); };
    tag(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); tag(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, n * 2, true);
    const pcm = new Int16Array(out, 44, n);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c);
      for (let i = 0; i < n; i++) pcm[i] += Math.max(-1, Math.min(1, ch[i])) * (32767 / audio.numberOfChannels);
    }
    return { data: out, duration: n / 16000 };
  }

  /** Speech to text on this device.
   *  blob: an audio or video File/Blob. model: "tiny" | "base" (must be installed, see ensureModel).
   *  language: "auto" or a code such as "en". onProgress({ stage: "decode" | "load" | "transcribe", done, total,
   *  duration, elapsed }). signal: AbortSignal.
   *  Resolves { segments: [{ start, end, text }], text, language, duration } (seconds; duration null if unknown). */
  async function transcribe(blob, { model = "tiny", language = "auto", onProgress = () => {}, signal = new AbortController().signal } = {}) {
    const id = `whisper-${model === "base" ? "base" : "tiny"}`;
    await needModel(id);
    const cancelled = () => mlErr("E-CANCELLED", "Cancelled.");
    if (signal.aborted) throw cancelled();
    if (blob.size > SPEECH_MAX_BYTES) throw mlErr("E-SITE-SIZE", "This file is too large to read in a browser tab (over 2 GB).", "Extract its sound first (Extract audio), then transcribe that.");
    onProgress({ stage: "decode" });
    const wav = await wav16k(blob);
    if (signal.aborted) throw cancelled();
    const tooLong = () => mlErr("E-SITE-DURATION", `This recording is longer than ${SPEECH_MAX_SECONDS / 60} minutes, more than a browser tab handles well.`, "Cut it into parts with Trim audio and transcribe each.");
    if (wav && wav.duration > SPEECH_MAX_SECONDS) throw tooLong();
    const duration = wav ? wav.duration : null;
    const data = wav ? wav.data : await blob.arrayBuffer();
    onProgress({ stage: "load", duration });
    const session = await mlWorker([id], signal);
    const t0 = performance.now();
    let done = 0, total = 0;
    const tell = () => onProgress({ stage: "transcribe", done, total, duration, elapsed: (performance.now() - t0) / 1000 });
    const ticker = setInterval(tell, 1000);
    try {
      tell();
      const name = wav ? "speech.wav" : blob.name || "speech";
      const r = await session.client.run(
        { timeout: 0, pipeline: { steps: [{ tool: "ml.transcribe", opts: { model: id.slice(8), lang: language, max_seconds: SPEECH_MAX_SECONDS } }] } },
        [{ name, data }],
        { module: "ml", onEvent: (ev) => { if (ev.event === "progress" && ev.unit === "window") { done = Number(ev.done) || 0; total = Number(ev.total) || 0; tell(); } } },
      ).result;
      const failed = failureOf(r);
      if (failed) throw failed.code === "E-LIMIT-DURATION" ? tooLong() : failed;
      const res = (((r.summary && r.summary.inspect) || [])[0] || {}).result;
      if (!res) throw mlErr("E-SITE-EMPTY", "The engine returned no transcript.");
      const segments = [];
      for (const g of res.segments || []) {
        const text = String(g.text || "").trim();
        if (!text) continue;
        const start = Math.max(0, Number(g.start) || 0);
        let end = Math.max(start + 0.2, Number(g.end) || 0);
        if (duration) end = Math.min(end, Math.max(duration, start + 0.2));
        segments.push({ start, end, text });
      }
      return { segments, text: segments.map((g) => g.text).join(" "), language: res.language || language, duration };
    } catch (e) {
      throw signal.aborted ? cancelled() : e;
    } finally {
      clearInterval(ticker);
      session.close();
    }
  }

  const stamp = (sec, sep) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${sep}${p(ms % 1000, 3)}`;
  };
  const toSrt = (segments) => segments.map((g, i) => `${i + 1}\n${stamp(g.start, ",")} --> ${stamp(g.end, ",")}\n${g.text.replace(/-->/g, "→")}\n`).join("\n");
  const toVtt = (segments) => `WEBVTT\n\n${segments.map((g) => `${stamp(g.start, ".")} --> ${stamp(g.end, ".")}\n${g.text.replace(/-->/g, "→").replace(/&/g, "&amp;").replace(/</g, "&lt;")}\n`).join("\n")}`;

  async function transcribeTool(file, values, { ctx, setBusy, signal, showView }) {
    const { el } = ctx;
    const t0 = performance.now();
    const r = await transcribe(file, {
      model: values.model, language: values.language, signal,
      onProgress: (p) => {
        if (p.stage === "decode") setBusy("Reading the sound…");
        else if (p.stage === "load") setBusy(`Loading the model${p.duration ? ` · ${clock(p.duration)} of sound` : ""}…`);
        else {
          const frac = p.total > 1 && p.done > 0 ? p.done / p.total : null;
          const left = frac ? (p.elapsed / frac) * (1 - frac) : null;
          setBusy(`Transcribing${p.duration ? ` ${clock(p.duration)} of sound` : ""}: ${clock(p.elapsed)} so far${left ? `, ${about(left)} left` : ""}…`, frac);
        }
      },
    });
    const took = (performance.now() - t0) / 1000;
    if (!r.segments.length) return { message: "No speech was found in this file.", warn: "E-ML-NO-SPEECH" };
    const stem = stemOf(file.name);
    const lang = (LANGUAGES.find(([c]) => c === r.language) || [null, r.language])[1];
    const plain = `${r.segments.map((g) => g.text).join("\n")}\n`;
    const srt = toSrt(r.segments), vtt = toVtt(r.segments);
    const bytes = (t) => new TextEncoder().encode(t);
    const list = el("ol", { class: "xw-segs", "aria-label": "Transcript" }, ...r.segments.map((g) => el("li", {}, el("time", { text: clock(g.start) }), el("span", { text: g.text }))));
    showView(`Transcript · ${lang}`,
      list,
      el("div", { class: "sx-btns" },
        ...[["Copy text", plain, "text"], ["Copy SRT", srt, "subtitles"], ["Copy VTT", vtt, "subtitles"]].map(([label, text, what]) =>
          el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: label, onClick: () => ctx.copy(text, what) }))));
    ctx.results([
      { name: `${stem}.txt`, bytes: bytes(plain), mime: "text/plain" },
      { name: `${stem}.srt`, bytes: bytes(srt), mime: "application/x-subrip" },
      { name: `${stem}.vtt`, bytes: bytes(vtt), mime: "text/vtt" },
    ], { zipName: `${stem}-transcript.zip`, title: "Transcript is ready" });
    return { message: `Done in ${clock(took)}${r.duration ? ` for ${clock(r.duration)} of sound` : ""}. Language: ${lang}.` };
  }

  /* ------------------------------------------------ AI upscaling
   * The image is cut into tiles that several workers upscale at once (each tile with a margin of context that is
   * cut off again, so no seams), which is what makes this usable in a browser. */
  const UPSCALE_MAX_IN = 2e6;
  const TILE_CORE = 192, TILE_PAD = 32;
  const upscaleWorkers = () => {
    const cores = navigator.hardwareConcurrency || 4;
    const small = matchMedia("(pointer: coarse)").matches || (navigator.deviceMemory || 8) < 4;
    return Math.max(1, Math.min(small ? 2 : 6, cores - 2));
  };
  const canvasBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(mlErr("E-ML-CANVAS", "This browser could not write an image that large.", "Use 2× or a smaller image."))), type, quality));
  function canvasOf(w, h) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    if (!g || c.width !== w) throw mlErr("E-ML-CANVAS", "This browser cannot hold an image that large.", "Use 2× or a smaller image.");
    return [c, g];
  }

  /** Upscale an image 2× or 4× with Real-ESRGAN on this device (model "realesr-general" must be installed).
   *  onProgress({ done, total, elapsed }) counts tiles. Resolves { blob, width, height, inWidth, inHeight, seconds }. */
  async function upscaleImage(blob, { scale = 4, type = "image/png", quality = 0.92, onProgress = () => {}, signal = new AbortController().signal } = {}) {
    await needModel("realesr-general");
    let bitmap;
    try { bitmap = await createImageBitmap(blob); } catch { throw mlErr("E-SITE-IMAGE", "This browser cannot read that file as an image: it looks damaged, or it is a format it does not know.", "Convert it to PNG or JPEG first."); }
    const w = bitmap.width, h = bitmap.height;
    try {
      if (w * h > UPSCALE_MAX_IN) throw mlErr("E-SITE-PIXELS", `This image is ${(w * h / 1e6).toFixed(1)} megapixels; the AI upscaler takes up to ${UPSCALE_MAX_IN / 1e6} megapixels.`, "Resize it smaller first, or crop the part you need.");
      const [out, og] = canvasOf(w * scale, h * scale);
      const tiles = [];
      for (let y = 0; y < h; y += TILE_CORE) for (let x = 0; x < w; x += TILE_CORE) tiles.push([x, y]);
      const sessions = [];
      let next = 0, done = 0, failed = null;
      const t0 = performance.now();
      const stopAll = new AbortController();
      signal.addEventListener("abort", () => stopAll.abort(), { once: true });
      if (signal.aborted) stopAll.abort();
      const worker = async () => {
        const session = await mlWorker(["realesr-general"], stopAll.signal);
        sessions.push(session);
        while (next < tiles.length && !stopAll.signal.aborted) {
          const [x, y] = tiles[next++];
          const x0 = Math.max(0, x - TILE_PAD), y0 = Math.max(0, y - TILE_PAD);
          const tw = Math.min(w, x + TILE_CORE + TILE_PAD) - x0, th = Math.min(h, y + TILE_CORE + TILE_PAD) - y0;
          const [tile, tg] = canvasOf(tw, th);
          tg.drawImage(bitmap, x0, y0, tw, th, 0, 0, tw, th);
          const png = await (await canvasBlob(tile, "image/png")).arrayBuffer();
          const r = await session.client.run({ format: "png", timeout: 0, pipeline: { steps: [{ tool: "ml.upscale", opts: { scale, tile: 256 } }] } }, [{ name: "tile.png", data: png }], { module: "ml" }).result;
          const bad = failureOf(r);
          if (bad) throw bad;
          const made = (r.outputs || []).find((o) => o.data);
          if (!made) throw mlErr("E-SITE-EMPTY", "The engine made no image.");
          const part = await createImageBitmap(new Blob([made.data], { type: "image/png" }));
          const cw = Math.min(TILE_CORE, w - x), ch = Math.min(TILE_CORE, h - y);
          og.drawImage(part, (x - x0) * scale, (y - y0) * scale, cw * scale, ch * scale, x * scale, y * scale, cw * scale, ch * scale);
          part.close();
          onProgress({ done: ++done, total: tiles.length, elapsed: (performance.now() - t0) / 1000 });
        }
      };
      onProgress({ done: 0, total: tiles.length, elapsed: 0 });
      // The first failure stops the others.
      await Promise.all(Array.from({ length: Math.min(upscaleWorkers(), tiles.length) }, () => worker().catch((e) => { failed = failed || e; stopAll.abort(); })));
      for (const s of sessions) s.close();
      if (signal.aborted) throw mlErr("E-CANCELLED", "Cancelled.");
      if (failed) throw failed;
      if (type === "image/jpeg") { og.globalCompositeOperation = "destination-over"; og.fillStyle = "#fff"; og.fillRect(0, 0, out.width, out.height); }
      const result = await canvasBlob(out, type, quality);
      return { blob: result, width: out.width, height: out.height, inWidth: w, inHeight: h, seconds: (performance.now() - t0) / 1000 };
    } finally {
      bitmap.close();
    }
  }

  /** Before and after, one over the other, with a divider the slider (or a drag on the picture) moves. */
  function compareView(ctx, beforeUrl, afterUrl, width, height) {
    const { el } = ctx;
    const line = el("div", { class: "xw-cmp__line" });
    const after = el("img", { class: "xw-cmp__after", src: afterUrl, alt: "Upscaled by AI" });
    const inner = el("div", { class: "xw-cmp__in" }, el("img", { src: beforeUrl, alt: "Original, enlarged by the browser" }), after, line);
    const box = el("div", { class: "xw-cmp" }, inner);
    const slider = el("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Compare: original on the left, upscaled on the right" });
    const set = (pc) => { after.style.clipPath = `inset(0 0 0 ${pc}%)`; line.style.left = `${pc}%`; };
    slider.addEventListener("input", () => set(Number(slider.value)));
    set(50);
    let full = false;
    const fit = () => { inner.style.width = full ? `${width}px` : `min(100%, ${width}px, ${Math.round((480 * width) / height)}px)`; };
    fit();
    const zoom = el("button", { type: "button", class: "btn btn--ghost btn--sm xw-tap", text: "Actual pixels", "aria-pressed": "false", onClick: () => {
      full = !full;
      zoom.setAttribute("aria-pressed", String(full));
      zoom.textContent = full ? "Fit to view" : "Actual pixels";
      fit();
      if (full) { box.scrollLeft = (width - box.clientWidth) / 2; box.scrollTop = (height - box.clientHeight) / 2; }
    } });
    return el("div", { class: "xw-split" }, box, slider, el("div", { class: "sx-btns" }, el("span", { class: "xw-note", text: "Left: original. Right: AI upscaled." }), zoom));
  }

  async function upscaleTool(file, values, { ctx, setBusy, signal, showView, keepUrl }) {
    const format = ["jpeg", "webp"].includes(values.format) ? values.format : "png";
    const rate = ctx.prefs("tile-seconds", 0);
    const r = await upscaleImage(file, {
      scale: Number(values.scale) === 2 ? 2 : 4, type: `image/${format}`, signal,
      onProgress: ({ done, total, elapsed }) => {
        const per = done ? elapsed / done : Number(rate.get()) || 0;
        const left = per ? per * (total - done) : 0;
        setBusy(`Upscaling: ${done} of ${total} tile${total === 1 ? "" : "s"}${left ? `, ${about(left)} left` : ""}…`, total > 1 ? done / total : null);
      },
    });
    rate.set(r.seconds / Math.max(1, Math.ceil(r.inWidth / TILE_CORE) * Math.ceil(r.inHeight / TILE_CORE)));
    const bytes = new Uint8Array(await r.blob.arrayBuffer());
    const name = `${stemOf(file.name)}-${values.scale === "2" ? 2 : 4}x.${format === "jpeg" ? "jpg" : format}`;
    showView(`Compare · ${r.inWidth} × ${r.inHeight} → ${r.width} × ${r.height}`, compareView(ctx, keepUrl(file), keepUrl(r.blob), r.width, r.height));
    ctx.results([{ name, bytes, mime: r.blob.type }]);
    return { message: `Done in ${clock(r.seconds)}: ${r.width} × ${r.height} pixels.` };
  }

  /* ------------------------------------------------ AI stem splitting
   * Open-Unmix through the engine's ml.separate in a private worker. The browser decodes the file to 44.1 kHz
   * first; the parts come back as 16-bit WAV files that add up to that sound. */
  const SEPARATE_MAX_SECONDS = 600;
  const STEM_TITLES = { vocals: "Vocals", drums: "Drums", bass: "Bass", other: "Other", instrumental: "Instrumental" };
  // The app's store has all four parts as one model.
  if (NATIVE) MODELS.umxhq = { ...MODELS["umx-vocals"], title: "Open-Unmix", files: [...MODELS["umx-vocals"].files, ...MODELS["umx-backing"].files] };
  const stemModels = (stems) => (NATIVE ? ["umxhq"] : stems === "vocals" ? ["umx-vocals"] : ["umx-vocals", "umx-backing"]);

  /** 16-bit WAV of float channels (all the same length). */
  function wav16(channels, rate) {
    const ch = channels.length, n = channels[0].length;
    const out = new ArrayBuffer(44 + n * ch * 2);
    const v = new DataView(out);
    const tag = (at, t) => { for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i)); };
    tag(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); tag(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, rate, true); v.setUint32(28, rate * ch * 2, true);
    v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, n * ch * 2, true);
    const pcm = new Int16Array(out, 44, n * ch);
    channels.forEach((data, c) => { for (let i = 0; i < n; i++) pcm[i * ch + c] = Math.max(-32768, Math.min(32767, Math.round(data[i] * 32768))); });
    return out;
  }
  const decode44k = async (buf) => new OfflineAudioContext(2, 1, 44100).decodeAudioData(buf);

  /** Split music into parts on this device (models of stemModels(stems) must be installed).
   *  blob: an audio or video File/Blob. stems: "all" (vocals, drums, bass, other) or "vocals" (vocals,
   *  instrumental). onProgress({ stage: "decode" | "load" | "separate", done, total, duration, elapsed }).
   *  Resolves { stems: [{ name, blob }], sampleRate: 44100, duration, seconds }; each blob is a WAV file. */
  async function separate(blob, { stems = "all", onProgress = () => {}, signal = new AbortController().signal } = {}) {
    const want = stems === "vocals" ? "vocals" : "all";
    const ids = stemModels(want);
    for (const id of ids) await needModel(id);
    const cancelled = () => mlErr("E-CANCELLED", "Cancelled.");
    if (signal.aborted) throw cancelled();
    const tooLong = () => mlErr("E-SITE-DURATION", `This recording is longer than ${SEPARATE_MAX_SECONDS / 60} minutes, more than a browser tab handles well.`, "Cut it into parts with Trim audio and split each.");
    if (blob.size > SPEECH_MAX_BYTES) throw mlErr("E-SITE-SIZE", "This file is too large to read in a browser tab (over 2 GB).", "Extract its sound first (Extract audio), then split that.");
    onProgress({ stage: "decode" });
    let data = null, duration = null;
    try {
      const audio = await decode44k(await blob.arrayBuffer());
      duration = audio.duration;
      if (duration > SEPARATE_MAX_SECONDS) throw tooLong();
      data = wav16(Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, c) => audio.getChannelData(c)), 44100);
    } catch (e) {
      if (e && e.code) throw e;
      data = await blob.arrayBuffer(); // this browser cannot decode it: the engine reads the file itself
    }
    if (signal.aborted) throw cancelled();
    onProgress({ stage: "load", duration });
    const session = await mlWorker(ids, signal);
    const t0 = performance.now();
    let done = 0, total = 0;
    const tell = () => onProgress({ stage: "separate", done, total, duration, elapsed: (performance.now() - t0) / 1000 });
    const ticker = setInterval(tell, 1000);
    try {
      tell();
      const name = duration ? "song.wav" : blob.name || "song";
      const r = await session.client.run(
        { timeout: 0, pipeline: { steps: [{ tool: "ml.separate", opts: { stems: want, max_seconds: SEPARATE_MAX_SECONDS } }] } },
        [{ name, data }],
        { module: "ml", onEvent: (ev) => { if (ev.event === "progress" && ev.unit === "chunk") { done = Number(ev.done) || 0; total = Number(ev.total) || 0; tell(); } } },
      ).result;
      const failed = failureOf(r);
      if (failed) throw failed.code === "E-LIMIT-DURATION" ? tooLong() : failed;
      const parts = (r.outputs || []).filter((o) => o.data).map((o) => ({ name: String(o.name).replace(/^.*\//, "").replace(/\.wav$/i, ""), blob: new Blob([o.data], { type: "audio/wav" }) }));
      if (!parts.length) throw mlErr("E-SITE-EMPTY", "The engine returned no parts.");
      return { stems: parts, sampleRate: 44100, duration, seconds: (performance.now() - t0) / 1000 };
    } catch (e) {
      throw signal.aborted ? cancelled() : e;
    } finally {
      clearInterval(ticker);
      session.close();
    }
  }

  /** An MP3 (192 kbit/s) of a WAV file, made by the engine. */
  async function mp3Of(wav) {
    const manifest = await loadManifest();
    const mod = pickModule(manifest, { tools: ["audio.encode.mp3"], inFmts: ["wav"], outFmt: "mp3" });
    if (!mod) throw mlErr("E-SITE-MODULE", "This build has no MP3 encoder.");
    const { client } = await getClient();
    const r = await client.run({ format: "mp3", timeout: 0, convert_opts: { bitrate: 192 } }, [{ name: "part.wav", data: wav }], { module: mod.name }).result;
    const bad = failureOf(r);
    if (bad) throw bad;
    const out = (r.outputs || []).find((o) => o.data);
    if (!out) throw mlErr("E-SITE-EMPTY", "The engine made no MP3.");
    return out.data;
  }

  /** Play the parts together: one transport, mute, solo and volume for each, and downloads of parts and mix.
   *  parts: [{ name, blob, buffer }]. Returns { node, stop }. */
  function stemMixer(ctx, parts, stem) {
    const { el } = ctx;
    const duration = Math.max(...parts.map((p) => p.buffer.duration));
    const tracks = parts.map((p) => ({ ...p, title: STEM_TITLES[p.name] || p.name, mute: false, solo: false, volume: 1, gain: null }));
    let audio = null, sources = [], playing = false, at = 0, startedAt = 0, raf = 0, dead = false;

    const level = (t) => (tracks.some((o) => o.solo) ? (t.solo ? t.volume : 0) : t.mute ? 0 : t.volume);
    const now = () => (playing ? Math.min(duration, at + Math.max(0, audio.currentTime - startedAt)) : at);
    const btn = (text, onClick, attrs = {}) => el("button", Object.assign({ type: "button", class: "btn btn--ghost btn--sm xw-tap", text, onClick }, attrs));

    const play = btn("Play", () => (playing ? pause() : start()), { class: "btn btn--primary btn--sm xw-tap xw-mix__play" });
    const seek = el("input", { type: "range", min: "0", max: String(duration), step: "0.1", value: "0", "aria-label": "Position" });
    const time = el("span", { class: "xw-mix__time" });
    seek.addEventListener("input", () => go(Number(seek.value)));

    function paint() {
      const t = now();
      seek.value = String(t);
      seek.setAttribute("aria-valuetext", `${clock(t)} of ${clock(duration)}`);
      time.textContent = `${clock(t)} / ${clock(duration)}`;
      for (const k of tracks) k.head.style.left = `${(t / duration) * 100}%`;
    }
    function tick() {
      if (!playing) return;
      if (now() >= duration) { halt(); at = 0; paint(); return; }
      paint();
      raf = requestAnimationFrame(tick);
    }
    function halt() {
      for (const s of sources) { try { s.stop(); } catch { /* already stopped */ } s.disconnect(); }
      sources = [];
      playing = false;
      cancelAnimationFrame(raf);
      play.textContent = "Play";
    }
    function start() {
      if (dead || playing) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!audio) {
        audio = new AC();
        for (const t of tracks) { t.gain = audio.createGain(); t.gain.connect(audio.destination); }
        apply();
      }
      audio.resume();
      if (at >= duration) at = 0;
      startedAt = audio.currentTime + 0.05; // one start time for every part keeps them in step
      sources = tracks.map((t) => {
        const s = audio.createBufferSource();
        s.buffer = t.buffer;
        s.connect(t.gain);
        s.start(startedAt, at);
        return s;
      });
      playing = true;
      play.textContent = "Pause";
      raf = requestAnimationFrame(tick);
    }
    function pause() { at = now(); halt(); paint(); }
    function go(t) {
      const was = playing;
      if (was) halt();
      at = Math.max(0, Math.min(duration, t));
      paint();
      if (was && at < duration) start();
    }
    function apply() {
      for (const t of tracks) {
        if (t.gain) t.gain.gain.value = level(t);
        t.muteBtn.setAttribute("aria-pressed", String(t.mute));
        t.soloBtn.setAttribute("aria-pressed", String(t.solo));
        t.row.classList.toggle("is-off", level(t) === 0);
      }
      const flat = tracks.every((t) => !t.solo && t.volume === 1);
      for (const p of presets) p.node.setAttribute("aria-pressed", String(flat && tracks.every((t) => t.mute === p.muted(t.name))));
    }
    const presets = [
      ["Original mix", () => false],
      ["Karaoke (no vocals)", (n) => n === "vocals"],
      ["Vocals only", (n) => n !== "vocals"],
    ].map(([label, muted]) => ({ muted, node: btn(label, () => { for (const t of tracks) { t.mute = muted(t.name); t.solo = false; t.volume = 1; t.slider.value = "100"; } apply(); }) }));

    const busy = async (button, label, work) => {
      button.disabled = true;
      button.textContent = "Working…";
      try { await work(); } catch (e) { const info = errInfo(e); ctx.status("err", sentences(info), { code: info.code }); } finally { button.disabled = false; button.textContent = label; }
    };
    const save = (bytes, name, type) => {
      if (NATIVE) return ctx.download(new Blob([bytes], { type }), name, type);
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      const a = el("a", { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
    const dl = (label, aria, work) => { const b = btn(label, () => busy(b, label, work), { "aria-label": aria }); return b; };

    /** The parts as they sound now, added up. */
    function mixdown() {
      const chans = Math.max(...tracks.map((t) => t.buffer.numberOfChannels));
      const n = Math.max(...tracks.map((t) => t.buffer.length));
      const out = Array.from({ length: chans }, () => new Float32Array(n));
      for (const t of tracks) {
        const g = level(t);
        if (!g) continue;
        out.forEach((o, c) => { const d = t.buffer.getChannelData(Math.min(c, t.buffer.numberOfChannels - 1)); for (let i = 0; i < d.length; i++) o[i] += d[i] * g; });
      }
      return wav16(out, tracks[0].buffer.sampleRate);
    }

    const rows = tracks.map((t) => {
      t.muteBtn = btn("Mute", () => { t.mute = !t.mute; apply(); }, { "aria-label": `Mute ${t.title}` });
      t.soloBtn = btn("Solo", () => { t.solo = !t.solo; apply(); }, { "aria-label": `Solo ${t.title}` });
      t.slider = el("input", { type: "range", min: "0", max: "100", value: "100", "aria-label": `${t.title} volume` });
      t.slider.addEventListener("input", () => { t.volume = Number(t.slider.value) / 100; apply(); });
      // The waveform: the loudest sample in each of 400 slices, mirrored about the middle.
      const d = t.buffer.getChannelData(0), per = Math.max(1, Math.floor(d.length / 400));
      let path = "";
      for (let x = 0; x < 400; x++) {
        let peak = 0;
        for (let i = x * per, end = Math.min(d.length, i + per); i < end; i += 4) peak = Math.max(peak, Math.abs(d[i]));
        const h = Math.max(0.3, Math.min(19, peak * 24));
        path += `M${x} ${(20 - h).toFixed(1)}h.8v${(2 * h).toFixed(1)}h-.8z`;
      }
      const NS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", "0 0 400 40");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");
      const shape = document.createElementNS(NS, "path");
      shape.setAttribute("d", path);
      shape.setAttribute("fill", "currentColor");
      svg.append(shape);
      t.head = el("div", { class: "xw-stem__head" });
      const wave = el("div", { class: "xw-stem__wave" }, svg, t.head);
      wave.addEventListener("click", (e) => { const r = wave.getBoundingClientRect(); go(((e.clientX - r.left) / r.width) * duration); });
      t.row = el("li", { class: "xw-stem", dataset: { stem: t.name } },
        el("div", { class: "xw-stem__top" }, el("b", { text: t.title }), t.muteBtn, t.soloBtn,
          el("label", { class: "xw-stem__vol" }, el("span", { text: "Vol" }), t.slider),
          dl("WAV", `Download ${t.title} as WAV`, async () => save(t.blob, `${stem}-${t.name}.wav`, "audio/wav")),
          dl("MP3", `Download ${t.title} as MP3`, async () => save(await mp3Of(await t.blob.arrayBuffer()), `${stem}-${t.name}.mp3`, "audio/mpeg"))),
        wave);
      return t.row;
    });

    const node = el("div", { class: "xw-mix" },
      el("div", { class: "xw-mix__bar" }, play, seek, time),
      el("div", { class: "sx-btns", role: "group", "aria-label": "Quick mixes" }, ...presets.map((p) => p.node)),
      el("ul", { class: "xw-stems" }, ...rows),
      el("div", { class: "sx-btns" }, el("span", { class: "xw-note", text: "Current mix (what you hear):" }),
        dl("Mix WAV", "Download the current mix as WAV", async () => save(mixdown(), `${stem}-mix.wav`, "audio/wav")),
        dl("Mix MP3", "Download the current mix as MP3", async () => save(await mp3Of(mixdown()), `${stem}-mix.mp3`, "audio/mpeg"))));
    // Listening is not an edit: keep the shell's "Download all" bar while the sliders move.
    for (const type of ["input", "change"]) node.addEventListener(type, (e) => e.stopPropagation());
    apply();
    paint();
    const stop = () => { dead = true; halt(); if (audio) audio.close().catch(() => {}); audio = null; };
    return { node, stop };
  }

  async function stemsTool(file, values, { ctx, setBusy, signal, showView, onClear }) {
    const rate = ctx.prefs(`seconds-per-second-${values.stems}`, 0);
    const r = await separate(file, {
      stems: values.stems, signal,
      onProgress: (p) => {
        if (p.stage === "decode") setBusy("Reading the sound…");
        else if (p.stage === "load") setBusy(`Loading the model${p.duration ? ` · ${clock(p.duration)} of sound` : ""}…`);
        else {
          const frac = p.total > 1 && p.done > 0 ? p.done / p.total : null;
          const left = frac ? (p.elapsed / frac) * (1 - frac) : (Number(rate.get()) || 0) * (p.duration || 0);
          setBusy(`Splitting${p.duration ? ` ${clock(p.duration)} of sound` : ""}: ${clock(p.elapsed)} so far${left ? `, ${about(left)} left` : ""}…`, frac);
        }
      },
    });
    setBusy("Preparing the player…");
    const parts = [];
    for (const p of r.stems) parts.push({ ...p, buffer: await decode44k(await p.blob.arrayBuffer()) });
    if (signal.aborted) throw mlErr("E-CANCELLED", "Cancelled.");
    const length = parts[0].buffer.duration;
    rate.set(r.seconds / Math.max(1, length));
    const stem = stemOf(file.name);
    const mixer = stemMixer(ctx, parts, stem);
    onClear(mixer.stop);
    showView("Stem mixer", mixer.node);
    const list = [];
    for (const p of parts) list.push({ name: `${stem}-${p.name}.wav`, bytes: new Uint8Array(await p.blob.arrayBuffer()), mime: "audio/wav" });
    ctx.results(list, { zipName: `${stem}-stems.zip`, title: "The parts are ready" });
    return { message: `Done in ${clock(r.seconds)} for ${clock(length)} of sound.` };
  }

  /* ------------------------------------------------ E.ml (local ML tools) */
  const OCR_LANG = "Reads plain Latin letters only. Accented letters and other scripts (Arabic, Bangla, Chinese…) come out wrong.";
  const ML_SPECS = {
    "transcribe": {
      accept: "audio/*,video/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.mp4,.m4v,.mov,.webm,.mkv",
      models: (v) => [`whisper-${v.model === "base" ? "base" : "tiny"}`], tools: ["ml.transcribe"], label: "Transcribe", noSample: true, manual: true,
      opts: [
        { key: "model", label: "Model", type: "select", def: "tiny", choices: [["tiny", "Tiny: faster (154 MB)"], ["base", "Base: more accurate (293 MB)"]] },
        { key: "language", label: "Spoken language", type: "select", def: "auto", choices: LANGUAGES },
      ],
      help: "A 1-minute clip takes about 30 seconds with tiny and 1 minute with base on a recent laptop. Up to 1 hour; needs about 2 GB of free memory. Check names and unclear speech.",
      custom: transcribeTool,
    },
    "stems": {
      accept: "audio/*,video/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.mp4,.m4v,.mov,.webm,.mkv",
      models: (v) => stemModels(v.stems), tools: ["ml.separate"], label: "Split", noSample: true, manual: true,
      opts: [{ key: "stems", label: "Split into", type: "select", def: "all", choices: [["all", "Vocals, drums, bass, other (143 MB)"], ["vocals", "Vocals + instrumental (36 MB)"]] }],
      help: `This is a basic-quality model (Open-Unmix): some of each part bleeds into the others, and it works best on ordinary pop and rock. The parts come out at 44.1 kHz and add up to your file. Up to ${SEPARATE_MAX_SECONDS / 60} minutes.`,
      custom: stemsTool,
    },
    "upscale": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.bmp,.gif,image/bmp,image/gif",
      models: () => ["realesr-general"], tools: ["ml.upscale"], label: "Upscale", sample: "text-png", manual: true,
      opts: [
        { key: "scale", label: "Enlarge", type: "select", def: "4", choices: [["2", "2× (width and height doubled)"], ["4", "4×"]] },
        { key: "format", label: "Save as", type: "select", def: "png", choices: [["png", "PNG (lossless)"], ["jpeg", "JPEG (smaller)"], ["webp", "WebP (smaller)"]] },
      ],
      help: `The added detail is invented, so do not rely on it for evidence or small text. Up to ${UPSCALE_MAX_IN / 1e6} megapixels, 2 to 3 minutes each on a recent laptop.`,
      custom: upscaleTool,
    },
    "ocr-pdf": {
      accept: PDF_IN, models: ["ocrs-en"], tools: ["pdf.ocr", "ml.ocr"], fonts: true, label: "Make searchable", outFmt: "pdf", help: OCR_LANG,
      opts: [{ key: "dpi", label: "Recognition resolution", type: "select", def: "300", choices: [["200", "200 DPI (faster)"], ["300", "300 DPI"], ["400", "400 DPI (small print)"]] },
        { key: "force", label: "Also re-read pages that already have text", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.ocr", opts: Object.assign({ engine: "ml", dpi: Number(v.dpi) }, v.force ? { force: true } : {}) }] } }),
    },
    "ocr-doc": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp", models: ["ocrs-en"], tools: ["ml.ocr"], label: "Recognize text", render: "ocr-text", sample: "text-png", help: OCR_LANG,
      job: () => ({ pipeline: { steps: [{ tool: "ml.ocr", opts: { lang: "eng" } }] } }),
    },
    "lift": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff", models: ["u2netp"], tools: ["ml.remove-background"], outFmt: "png", label: "Remove background", preview: true,
      opts: [{ key: "edge", label: "Edges", type: "select", def: "soft", choices: [["soft", "Soft (keeps hair and fur)"], ["hard", "Hard cut-out"]] },
        { key: "bg", label: "Background", type: "select", def: "none", choices: [["none", "Transparent"], ["#ffffff", "White"], ["#000000", "Black"], ["custom", "Another colour"]] },
        { key: "bgColor", label: "Colour", type: "color", def: "#2563eb", show: (v) => v.bg === "custom" }],
      // The model writes a transparent PNG; a background is painted behind it afterwards.
      post: async (outs, v) => {
        const fill = v.bg === "custom" ? v.bgColor : v.bg;
        if (!fill || fill === "none") return;
        for (const o of outs) {
          const bm = await createImageBitmap(new Blob([o.data], { type: "image/png" }));
          const c = document.createElement("canvas");
          c.width = bm.width; c.height = bm.height;
          const g = c.getContext("2d");
          g.fillStyle = fill; g.fillRect(0, 0, c.width, c.height);
          g.drawImage(bm, 0, 0);
          bm.close();
          const blob = await new Promise((r) => c.toBlob(r, "image/png"));
          if (!blob) throw siteErr("E-SITE-IMAGE", "The picture is too large to paint a background behind.", "Choose Transparent.");
          o.data = await blob.arrayBuffer();
        }
      },
      job: (v) => ({ format: "png", pipeline: { steps: [{ tool: "ml.remove-background", opts: v.edge === "hard" ? { threshold: 0.5 } : {} }] } }),
    },
  };

  if (NATIVE) ML_SPECS.stems.opts[0].choices = [["all", "Vocals, drums, bass, other"], ["vocals", "Vocals + instrumental"]];

  E.ml = function runMl(mount, ctx) {
    const mode = (ctx.tool.kind || "").split(":")[1];
    const vision = NATIVE && NATIVE.visionSpec(mode); // Apple Vision, on a Mac: no model to download
    if (vision) { mountTool(mount, ctx, vision); return; }
    const spec = ML_SPECS[mode];
    if (!spec) {
      ctx.status("err", `No in-browser recipe for ${ctx.tool.id}. Use the command line in About.`, { code: "E-SITE" });
      return;
    }
    mountTool(mount, ctx, spec, { models: spec.models });
  };

  /** Engine download progress for editors: cb({ name, kind: "module" | "fonts", loaded, total, done }) for every
   *  module or font-pack download (the same worker reports the tool pages use). Returns an unsubscribe function. */
  function onDownloadProgress(cb) {
    let off = null, dead = false;
    loadManifest().then((manifest) => {
      if (dead) return;
      const sizes = new Map();
      for (const m of manifest.modules) sizes.set(new URL(m.wasm, engineUrl("")).pathname, { name: m.name, kind: "module", bytes: m.bytes });
      if (manifest.fonts) sizes.set(new URL(manifest.fonts.file, engineUrl("")).pathname, { name: "fonts", kind: "fonts", bytes: manifest.fonts.bytes });
      const fn = ({ path, loaded, done }) => {
        const info = sizes.get(path);
        if (info) cb({ name: info.name, kind: info.kind, loaded, total: info.bytes, done: Boolean(done) });
      };
      fetchListeners.add(fn);
      off = () => fetchListeners.delete(fn);
    }, () => {});
    return () => { dead = true; if (off) off(); };
  }

  // For tests and the console: the pieces above, without the DOM.
  window.OXI_WASM_BRIDGE = { optionField, toolsOf, loadManifest, pickModule, formatOf, getClient, SPECS, ML_SPECS, MODELS, modelStore, onDownloadProgress, SAMPLES, encodeGif, webHint, damagedInfo,
    // Local AI for editors (docs/overhaul/ai-tools.md): check, download (only on a user's press), run.
    modelInstalled, ensureModel, cancelDownload, modelsPanel, transcribe, toSrt, toVtt, upscaleImage, separate };
})();
