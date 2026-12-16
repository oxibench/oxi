/* Oxibench Simple mode · the Rust engine in this browser tab.
 *
 * E.wasm  runs the "wasm:*" tools (PDF compress / protect / unlock / to SVG / to Word /
 *         strip, Office to PDF and Markdown, Excel to CSV, tar, 7z, Zstandard, age)
 *         through OxiClient (crates/oxi-wasm) in a Web Worker.
 * E.ml    runs the local-ML tools (OCR, background removal) through the engine's ML
 *         module, with model files the user adds once (kept in OPFS or IndexedDB).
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
          return m;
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
      if (window.crossOriginIsolated || !window.isSecureContext || !("serviceWorker" in navigator)) return;
      navigator.serviceWorker.register(new URL("coi-sw.js", document.baseURI), { scope: "./" }).catch(() => {});
    } catch { /* not available */ }
  }

  /* ------------------------------------------------ the client (one per page) */
  let clientP = null;
  const fetchListeners = new Set();
  function getClient() {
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
  const webHint = (h) => (h ? String(h)
    .replace(/pass --password,? or set OXI_PASSWORD/i, "check the password field above")
    .replace(/oxi models download ([\w-]+)(?: --accept-licence)?/i, "add the $1 model above") : null);
  const errInfo = (e) => {
    const info = {
      code: (e && e.code) || "E-BROWSER",
      message: (e && e.message) || String(e),
      hint: webHint(e && e.hint),
    };
    return Object.assign(info, friendlyMedia(info));
  };
  /** Plain words for the video errors people meet most (iPhone HEVC). */
  function friendlyMedia({ code, message }) {
    if (code === "E-VIDEO-CODEC-UNSUPPORTED") {
      const c = ((/decode ([\w.-]+)/i.exec(message) || [])[1] || "").toLowerCase();
      const name = c === "hevc" ? "HEVC (H.265)" : c ? c.toUpperCase() : "a codec this engine cannot decode";
      return {
        message: `This video is ${name}${c === "hevc" ? ", the format iPhones record in by default" : ""}. The in-browser engine decodes only H.264, VP8, VP9 and AV1 pictures, so it cannot make a GIF, a thumbnail or frames from this file.`,
        hint: "Trim video, Convert video container, Extract audio, Remove video metadata and Video info still work on it: they copy the video without decoding it. To record H.264 on an iPhone: Settings › Camera › Formats › Most Compatible.",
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
    if (code === "E-VIDEO-REMUX-PAIR") {
      return { hint: "Pick MP4, MOV, MKV or WebM as the target." };
    }
    return {};
  }
  function shellQuote(s) {
    return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`;
  }

  async function sha256Hex(buf) {
    const h = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /* ------------------------------------------------ tool specs
   * job(v, files) returns the job JSON (docs/engine-api.md §3); tools/outFmt describe it
   * for the size estimate. opts: UI fields. password: "new" | "open" | "age". */
  const PDF_IN = ".pdf,application/pdf";
  const VIDEO_IN = ".mp4,.m4v,.mov,.webm,.mkv,video/*";
  const AUDIO_IN = ".mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,audio/*";
  const siteErr = (code, message) => Object.assign(new Error(message), { code });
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
  /** The named time fields that are filled in, as engine options (seconds). */
  function timeOpts(v, keys) {
    const o = {};
    for (const k of keys) { const t = parseTime(v[k]); if (t !== "") o[k] = t; }
    return o;
  }
  const TIME = (key, label, def) => ({ key, label, type: "text", def, placeholder: "e.g. 1:23.5", inputmode: "decimal" });
  const IMG_OUT = { key: "img", label: "Image format", type: "select", def: "png", choices: [["png", "PNG (sharp)"], ["jpeg", "JPEG (smaller)"]] };
  // The engine writes WAV, FLAC, Ogg Vorbis, Opus and MP3; M4A and AAC can be read but not written.
  const AUDIO_OUT = { key: "out", label: "Save as", type: "select", def: "auto", choices: [["auto", "Same as input (WAV for M4A, AAC)"], ["wav", "WAV"], ["mp3", "MP3"], ["flac", "FLAC"], ["ogg", "Ogg Vorbis"], ["opus", "Opus"]] };
  const AUDIO_WRITES = new Set(["wav", "flac", "ogg", "oga", "opus", "mp3"]);
  function audioJob(v, files, steps) {
    let format = v.out;
    if (format === "auto") format = files.every((f) => AUDIO_WRITES.has(String(f.name).toLowerCase().split(".").pop())) ? null : "wav";
    const job = { pipeline: { steps } };
    if (format) job.format = format;
    return job;
  }
  const SPECS = {
    "pdf-compress": {
      accept: PDF_IN, multiple: true, tools: ["pdf.compress"],
      opts: [
        { key: "quality", label: "Image quality", type: "range", min: 10, max: 100, def: 75 },
        { key: "max_dpi", label: "Downsample images above (DPI)", type: "select", def: "150", choices: [["300", "300 (print)"], ["150", "150 (screen)"], ["96", "96 (smallest)"]] },
      ],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.compress", opts: { quality: Number(v.quality), max_dpi: Number(v.max_dpi) } }] } }),
    },
    "pdf-protect": {
      accept: PDF_IN, multiple: true, tools: ["pdf.protect"], password: "new",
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
      accept: PDF_IN, multiple: true, tools: ["pdf.unlock"], password: "open",
      job: (v) => ({ password: v.password, pipeline: { steps: [{ tool: "pdf.unlock" }] } }),
    },
    "pdf-to-svg": {
      accept: PDF_IN, tools: ["pdf.to-svg"], fonts: true,
      opts: [{ key: "pages", label: "Pages (blank = all, e.g. 1-3,7)", type: "text", def: "" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.to-svg", opts: v.pages.trim() ? { pages: v.pages.trim() } : {} }] } }),
    },
    "pdf-to-word": {
      accept: PDF_IN, multiple: true, inFmt: "pdf", outFmt: "docx",
      job: () => ({ format: "docx" }),
    },
    "pdf-strip": {
      accept: PDF_IN, multiple: true, tools: ["pdf.strip"],
      opts: [{ key: "keep_metadata", label: "Keep title and author (only remove scripts, attachments, thumbnails)", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.strip", opts: v.keep_metadata ? { keep_metadata: true } : {} }] } }),
    },
    "docx-to-pdf": {
      accept: ".docx,.odt,.rtf,.epub,.html,.htm", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "md-to-pdf": {
      accept: ".md,.markdown,.txt", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "docx-to-md": {
      accept: ".docx,.odt,.rtf,.epub,.html,.htm", multiple: true, outFmt: "markdown",
      job: () => ({ format: "markdown" }),
    },
    "pptx-to-pdf": {
      accept: ".pptx,.odp", multiple: true, outFmt: "pdf", fonts: true,
      job: () => ({ format: "pdf" }),
    },
    "xlsx-to-csv": {
      accept: ".xlsx,.ods,.tsv", multiple: true, outFmt: "csv",
      job: () => ({ format: "csv" }),
    },
    "tar-create": {
      multiple: true, tools: ["archive.create"], minFiles: 1,
      opts: [{ key: "format", label: "Archive", type: "select", def: "tgz", choices: [["tgz", ".tar.gz"], ["tar", ".tar"], ["tzst", ".tar.zst"], ["txz", ".tar.xz"], ["tbz2", ".tar.bz2"], ["7z", ".7z"]] }],
      job: (v) => ({ pipeline: { steps: [{ tool: "archive.create", opts: { format: v.format } }] } }),
    },
    "7z-extract": {
      accept: ".7z,.zip,.tar,.tgz,.gz,.zst,.tzst,.xz,.txz,.bz2,.tbz2,.tbz", tools: ["archive.extract"],
      job: () => ({ pipeline: { steps: [{ tool: "archive.extract", opts: { skip_unsafe: true } }] } }),
    },
    "zstd-compress": {
      multiple: true, tools: ["archive.create"],
      opts: [{ key: "level", label: "Level (0 fastest, 9 smallest)", type: "range", min: 0, max: 9, def: 6 }],
      job: (v) => ({ pipeline: { steps: [{ tool: "archive.create", opts: { format: "zstd", level: Number(v.level) } }] } }),
    },
    "age-encrypt": {
      multiple: true, tools: ["crypto.encrypt"], password: "age",
      job: (v) => {
        if (v.mode === "decrypt") return { password: v.password, pipeline: { steps: [{ tool: "crypto.decrypt" }] } };
        const recipients = v.recipients.split(/\s+/).map((s) => s.trim()).filter(Boolean);
        const opts = {};
        if (v.armor) opts.armor = true;
        if (recipients.length) opts.recipients = recipients;
        const job = { pipeline: { steps: [{ tool: "crypto.encrypt", opts }] } };
        if (!recipients.length) job.password = v.password;
        return job;
      },
    },
    /* ---------------- Audio & Video. Option names are the engine's (Engine.tools() schemas).
     * The `video` module rewrites containers only (trim, remux, extract-audio, strip,
     * metadata): it has no image codecs, so every tool that decodes or encodes pictures
     * (to-gif, thumbnail, extract-frames, from-gif) declares outFmt "png" and runs on a
     * module that also has the image family (today `all`). Audio edits run on `audio`;
     * the waveform image needs PNG too (the `ml` module has audio + PNG). */
    "video-trim": {
      accept: VIDEO_IN, tools: ["video.trim"], preview: true,
      opts: [TIME("start", "Start (seconds or m:ss)", "0"), TIME("end", "End (blank = to the end)", "")],
      job: (v) => {
        const opts = timeOpts(v, ["start", "end"]);
        if (!opts.start && !opts.end) throw siteErr("E-SITE-TIME", "Enter a start or an end time.");
        return { pipeline: { steps: [{ tool: "video.trim", opts }] } };
      },
    },
    "video-convert": {
      accept: VIDEO_IN, multiple: true, tools: ["video.remux"], preview: true,
      opts: [{ key: "format", label: "Convert to", type: "select", def: "auto", choices: [["auto", "Automatic: MP4 \u2194 MOV, WebM \u2194 MKV"], ["mp4", "MP4"], ["mov", "MOV"], ["mkv", "MKV"], ["webm", "WebM"]] }],
      job: (v, files) => {
        // The engine copies the streams without re-encoding into any of the four
        // containers. When the target cannot hold a codec (H.264 or HEVC in WebM, VP9 in
        // MOV) it refuses, and friendlyMedia explains. Automatic picks the family partner.
        if (v.format === "auto") {
          const partner = (f) => {
            const ext = String((f && f.name) || "").toLowerCase().split(".").pop();
            if (["mp4", "m4v", "mov", "qt"].includes(ext)) return ext === "mov" || ext === "qt" ? "mp4" : "mov";
            if (["webm", "mkv"].includes(ext)) return ext === "webm" ? "mkv" : "webm";
            return null;
          };
          const targets = (files || []).map(partner);
          if (!targets.length || targets.some((t) => !t)) throw siteErr("E-SITE-REMUX", "Automatic needs .mp4, .mov, .webm or .mkv files. Choose the target format instead.");
          if (new Set(targets).size > 1) throw siteErr("E-SITE-REMUX", "These files would go to different formats. Choose the target format instead.");
          return { pipeline: { steps: [{ tool: "video.remux", opts: { format: targets[0] } }] } };
        }
        return { pipeline: { steps: [{ tool: "video.remux", opts: { format: v.format } }] } };
      },
    },
    "video-extract-audio": {
      accept: VIDEO_IN, multiple: true, tools: ["video.extract-audio"], preview: true,
      job: () => ({ pipeline: { steps: [{ tool: "video.extract-audio" }] } }),
    },
    "video-strip": {
      accept: VIDEO_IN, multiple: true, tools: ["video.strip"],
      job: () => ({ pipeline: { steps: [{ tool: "video.strip" }] } }),
    },
    "video-info": {
      accept: VIDEO_IN, multiple: true, tools: ["video.metadata"], render: "inspect",
      job: () => ({ pipeline: { steps: [{ tool: "video.metadata" }] } }),
    },
    "video-to-gif": {
      accept: VIDEO_IN, tools: ["video.trim", "video.to-gif"], outFmt: "png", preview: true,
      opts: [TIME("start", "Start (seconds or m:ss)", "0"), TIME("duration", "Length in seconds", "3")],
      job: (v) => {
        const opts = timeOpts(v, ["start", "duration"]);
        if (!opts.duration) throw siteErr("E-SITE-TIME", "Enter a length: the GIF keeps every frame at full size, so keep it short.");
        return { pipeline: { steps: [{ tool: "video.trim", opts }, { tool: "video.to-gif" }] } };
      },
    },
    "video-thumbnail": {
      accept: VIDEO_IN, tools: ["video.thumbnail"], outFmt: "png", preview: true,
      opts: [TIME("time", "Time (seconds or m:ss)", "0"), IMG_OUT],
      job: (v) => ({ pipeline: { steps: [{ tool: "video.thumbnail", opts: { time: Number(timeOpts(v, ["time"]).time || 0) } }] }, format: v.img }),
    },
    "video-frames": {
      accept: VIDEO_IN, tools: ["video.extract-frames"], outFmt: "png",
      opts: [
        { key: "times", label: "At these times (blank = use the step)", type: "text", def: "", placeholder: "0, 1.5, 0:03" },
        { key: "step", label: "Or every Nth frame", type: "text", def: "30", inputmode: "numeric" },
        IMG_OUT,
      ],
      job: (v) => {
        const times = String(v.times || "").split(/[,\s]+/).filter(Boolean).map((t) => Number(parseTime(t)));
        const step = Number(v.step);
        if (!times.length && !(Number.isInteger(step) && step >= 1)) throw siteErr("E-SITE-STEP", "Enter times, or a whole number of frames for the step.");
        const opts = times.length ? { timestamps: times } : { step };
        return { pipeline: { steps: [{ tool: "video.extract-frames", opts }] }, format: v.img };
      },
    },
    "gif-to-video": {
      accept: ".gif,image/gif", multiple: true, tools: ["video.from-gif"], outFmt: "png", preview: true,
      opts: [{ key: "format", label: "Save as", type: "select", def: "mp4", choices: [["mp4", "MP4 (AV1)"], ["webm", "WebM (AV1)"], ["mov", "MOV (AV1)"], ["mkv", "MKV (AV1)"]] }],
      job: (v) => ({ pipeline: { steps: [{ tool: "video.from-gif", opts: { format: v.format } }] } }),
    },
    "audio-convert": {
      accept: AUDIO_IN, multiple: true, preview: true, tools: (v) => [`audio.encode.${v.to}`],
      opts: [{ key: "to", label: "Convert to", type: "select", def: "wav", choices: [["wav", "WAV (lossless, plays everywhere)"], ["flac", "FLAC (lossless, smaller)"], ["ogg", "Ogg Vorbis"], ["opus", "Opus (smallest)"]] }],
      job: (v) => ({ format: v.to }),
    },
    "audio-trim": {
      accept: AUDIO_IN, tools: ["audio.trim"], preview: true,
      opts: [TIME("start", "Start (seconds or m:ss)", "0"), TIME("end", "End (blank = to the end)", ""), AUDIO_OUT],
      job: (v, files) => {
        const opts = timeOpts(v, ["start", "end"]);
        if (!opts.start && !opts.end) throw siteErr("E-SITE-TIME", "Enter a start or an end time.");
        return audioJob(v, files, [{ tool: "audio.trim", opts }]);
      },
    },
    "audio-fade": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.fade"], preview: true,
      opts: [TIME("fade_in", "Fade in (seconds)", "2"), TIME("fade_out", "Fade out (seconds)", "2"),
        { key: "curve", label: "Curve", type: "select", def: "linear", choices: [["linear", "Linear"], ["equal-power", "Equal power (smoother)"]] }, AUDIO_OUT],
      job: (v, files) => {
        const opts = timeOpts(v, ["fade_in", "fade_out"]);
        if (!opts.fade_in && !opts.fade_out) throw siteErr("E-SITE-TIME", "Enter a fade-in or a fade-out length.");
        opts.curve = v.curve;
        return audioJob(v, files, [{ tool: "audio.fade", opts }]);
      },
    },
    "audio-volume": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.gain"], preview: true,
      opts: [{ key: "db", label: "Change (dB; 6 dB is about twice as loud)", type: "range", min: -24, max: 24, def: 6 }, AUDIO_OUT],
      job: (v, files) => audioJob(v, files, [{ tool: "audio.gain", opts: { db: Number(v.db) } }]),
    },
    "audio-normalize": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.normalize"], preview: true,
      opts: [{ key: "target", label: "Loudness target", type: "select", def: "-16", choices: [["-14", "−14 LUFS (Spotify, YouTube)"], ["-16", "−16 LUFS (podcasts, Apple Music)"], ["-23", "−23 LUFS (EBU R128 broadcast)"]] }, AUDIO_OUT],
      job: (v, files) => audioJob(v, files, [{ tool: "audio.normalize", opts: { target: Number(v.target), true_peak: -1 } }]),
    },
    "audio-silence": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.silence-trim"], preview: true,
      opts: [{ key: "threshold", label: "Silence is quieter than (dBFS)", type: "range", min: -80, max: -20, def: -50 }, AUDIO_OUT],
      job: (v, files) => audioJob(v, files, [{ tool: "audio.silence-trim", opts: { threshold: Number(v.threshold) } }]),
    },
    "audio-resample": {
      accept: AUDIO_IN, multiple: true, preview: true,
      tools: (v) => [...(v.rate !== "keep" ? ["audio.resample"] : []), ...(v.channels !== "keep" ? ["audio.channels"] : [])],
      opts: [
        { key: "rate", label: "Sample rate", type: "select", def: "44100", choices: [["keep", "Keep"], ["8000", "8 kHz (phone)"], ["16000", "16 kHz (speech)"], ["22050", "22.05 kHz"], ["44100", "44.1 kHz (CD)"], ["48000", "48 kHz (video)"], ["96000", "96 kHz"]] },
        { key: "channels", label: "Channels", type: "select", def: "keep", choices: [["keep", "Keep"], ["mono", "Mono (mix down)"], ["stereo", "Stereo"], ["swap", "Swap left and right"]] },
        AUDIO_OUT,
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
      accept: AUDIO_IN, tools: ["audio.set-tags"],
      opts: ["title", "artist", "album", "year", "track", "genre", "comment"].map((k) => ({ key: k, label: k[0].toUpperCase() + k.slice(1), type: "text", def: "" }))
        .concat([{ key: "replace", label: "Remove every other tag first (cover art is kept)", type: "check" }]),
      job: (v) => {
        const opts = {};
        for (const k of ["title", "artist", "album", "year", "track", "genre", "comment"]) if (String(v[k] || "").trim()) opts[k] = String(v[k]).trim();
        if (v.replace) opts.replace = true;
        if (!Object.keys(opts).length) throw siteErr("E-SITE-NOTHING", "Fill in at least one tag.");
        return { pipeline: { steps: [{ tool: "audio.set-tags", opts }] } };
      },
    },
    "audio-strip": {
      accept: AUDIO_IN, multiple: true, tools: ["audio.strip"],
      job: () => ({ pipeline: { steps: [{ tool: "audio.strip" }] } }),
    },
    "audio-info": {
      accept: AUDIO_IN, tools: ["audio.loudness", "audio.tags"], render: "inspect",
      job: () => ({ pipeline: { steps: [{ tool: "audio.loudness" }] } }),
      // Inspect steps cannot be chained, so the tags are a second run.
      more: [{ pipeline: { steps: [{ tool: "audio.tags" }] } }],
    },
    "audio-waveform": {
      accept: AUDIO_IN, tools: ["audio.waveform"], outFmt: "png", preview: true,
      opts: [
        { key: "size", label: "Size", type: "select", def: "1200x300", choices: [["800x200", "800 × 200"], ["1200x300", "1200 × 300"], ["2000x400", "2000 × 400"], ["3000x600", "3000 × 600"]] },
        { key: "color", label: "Wave color", type: "text", def: "#2563eb" },
        { key: "background", label: "Background (#00000000 = transparent)", type: "text", def: "#ffffff" },
      ],
      job: (v) => {
        const [width, height] = v.size.split("x").map(Number);
        for (const k of ["color", "background"]) if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(String(v[k]).trim())) throw siteErr("E-SITE-COLOR", `${k === "color" ? "Wave color" : "Background"}: use #rrggbb or #rrggbbaa.`);
        return { pipeline: { steps: [{ tool: "audio.waveform", opts: { width, height, color: v.color.trim(), background: v.background.trim() } }] } };
      },
    },
  };

  /* ------------------------------------------------ models (MODELS.md) */
  const MODELS = {
    "u2netp": {
      title: "U²-Net small (u2netp)", licence: "Apache-2.0", needsAccept: false,
      // Checked 2026-12-14: GitHub release downloads send no Access-Control-Allow-Origin.
      cors: false,
      files: [{ path: "matting/u2netp.onnx", bytes: 4574861, sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8", url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx" }],
    },
    "ocrs-en": {
      title: "ocrs English OCR (detection + recognition)", licence: "CC-BY-SA-4.0", needsAccept: true,
      // Checked 2026-12-14: the S3 bucket sends no Access-Control-Allow-Origin.
      cors: false,
      files: [
        { path: "ocr/text-detection.onnx", bytes: 2499479, sha256: "a917b23dbd9524b465df7e922641b3ff2981623df4ded5a0234004ef2fee7cfe", url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx" },
        { path: "ocr/text-recognition.onnx", bytes: 9713177, sha256: "86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5", url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx" },
      ],
    },
  };

  /* Model bytes live in the Origin Private File System, or IndexedDB where OPFS
   * cannot be written from a page (no createWritable). Keys are the MODELS.md paths. */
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
    return {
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
        try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* best effort */ }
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

  async function modelInstalled(id) {
    for (const f of MODELS[id].files) if ((await modelStore.size(f.path)) !== f.bytes) return false;
    return true;
  }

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

  /* ------------------------------------------------ shared UI pieces */
  function makeUi(ctx) {
    const { el } = ctx;
    const errBox = (info) => el("div", { class: "sx-msg sx-msg--err", role: "alert" },
      el("b", { text: info.code }), " ", info.message,
      info.hint ? el("div", { style: { marginTop: "4px", color: "var(--text-secondary)" } }, "Hint: ", info.hint) : null);
    function field(o, values) {
      if (o.type === "check") {
        const input = el("input", { type: "checkbox", name: o.key, checked: Boolean(o.def), onChange: () => { values[o.key] = input.checked; } });
        values[o.key] = Boolean(o.def);
        return el("label", { class: "sx-check" }, input, o.label);
      }
      if (o.type === "range") {
        const out = el("output", { text: String(o.def) });
        const input = el("input", { type: "range", name: o.key, min: String(o.min), max: String(o.max), value: String(o.def), onInput: () => { values[o.key] = input.value; out.textContent = input.value; } });
        values[o.key] = String(o.def);
        return el("label", { class: "sx-field sx-field--grow" }, el("span", {}, `${o.label} `, out), input);
      }
      if (o.type === "select") {
        const sel = el("select", { name: o.key, onChange: () => { values[o.key] = sel.value; } }, ...o.choices.map(([v, t]) => el("option", { value: v, text: t })));
        sel.value = o.def;
        values[o.key] = o.def;
        return el("label", { class: "sx-field" }, el("span", { text: o.label }), sel);
      }
      const input = el("input", { type: "text", name: o.key, value: o.def || "", placeholder: o.placeholder || "", inputmode: o.inputmode || null, onInput: () => { values[o.key] = input.value; } });
      values[o.key] = o.def || "";
      return el("label", { class: "sx-field sx-field--grow" }, el("span", { text: o.label }), input);
    }
    return { errBox, field };
  }

  /** The run box: size note, Run / Cancel, progress, status. Shared by E.wasm and E.ml. */
  function runBox(ctx, { describe, start }) {
    const { el } = ctx;
    const note = el("p", { class: "muted", style: { fontSize: "13px", lineHeight: "19px", margin: "0 0 10px" } });
    const runBtn = el("button", { type: "button", class: "btn btn--primary", text: "Run in this browser" });
    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Cancel", hidden: true });
    const bar = el("i", {});
    const meter = el("div", { class: "sx-meter", hidden: true, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, bar);
    const status = el("p", { class: "muted", "aria-live": "polite", style: { fontSize: "13px", margin: "8px 0 0" } });
    bar.style.background = "var(--accent-primary)";
    let handle = null;
    let busy = false;
    const setPct = (pct) => {
      meter.hidden = false;
      if (pct == null) { bar.style.width = "100%"; bar.style.opacity = "0.35"; meter.removeAttribute("aria-valuenow"); return; }
      bar.style.opacity = "1";
      bar.style.width = `${Math.max(2, Math.min(100, pct))}%`;
      meter.setAttribute("aria-valuenow", String(Math.round(pct)));
    };
    const api = {
      note, runBtn, status, setPct,
      setStatus(t) { status.textContent = t; },
      setHandle(h) { handle = h; cancelBtn.hidden = !h; },
      get busy() { return busy; },
      setEnabled(on) { runBtn.disabled = !on || busy; },
      async refresh() { try { await describe(api); } catch { /* note stays */ } },
    };
    runBtn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      runBtn.disabled = true;
      status.textContent = "";
      setPct(null);
      try { await start(api); } finally {
        busy = false;
        handle = null;
        cancelBtn.hidden = true;
        runBtn.disabled = false;
        meter.hidden = true;
        api.refresh();
      }
    });
    cancelBtn.addEventListener("click", () => {
      if (handle) { handle.cancel(); status.textContent = "Cancelling…"; }
    });
    const box = el("div", {}, note, el("div", { class: "sx-btns" }, runBtn, cancelBtn), el("div", { style: { marginTop: "10px" } }, meter), status);
    return { box, api };
  }

  /** Watch module and font downloads while a run starts. */
  function trackDownloads(manifest, api) {
    const sizes = new Map();
    for (const m of manifest.modules) sizes.set(new URL(m.wasm, engineUrl("")).pathname, { name: m.name, bytes: m.bytes });
    if (manifest.fonts) sizes.set(new URL(manifest.fonts.file, engineUrl("")).pathname, { name: "fonts", bytes: manifest.fonts.bytes });
    const fn = ({ path, loaded, done }) => {
      const info = sizes.get(path);
      if (!info) return;
      const what = info.name === "fonts" ? "font pack" : `engine module “${info.name}”`;
      if (done) { api.setStatus(`Loaded ${what}. Starting…`); api.setPct(null); return; }
      api.setStatus(`Downloading ${what}: ${mb(loaded)} of ${mb(info.bytes)}`);
      api.setPct((loaded / info.bytes) * 100);
    };
    const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
    fetchListeners.add(fn);
    return () => fetchListeners.delete(fn);
  }

  function onEngineEvent(api) {
    return (ev) => {
      if (ev.event === "started") { api.setStatus(`Working on ${ev.input || "your file"}…`); api.setPct(null); }
      else if (ev.event === "progress") {
        const total = Number(ev.total) || 0;
        const done = Number(ev.done) || 0;
        api.setStatus(total ? `${done} of ${total} ${ev.unit || ""}${total === 1 ? "" : "s"}` : `${done} ${ev.unit || ""}…`);
        api.setPct(total ? (done / total) * 100 : null);
      } else if (ev.event === "warning") {
        api.warnings.push(`${ev.code}: ${ev.message}`);
      }
    };
  }

  function sizeNote(ctx, manifest, mod, { fonts }) {
    if (!mod) return null;
    const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
    const wire = mod.gzip_bytes || mod.bytes;
    if (loadedThisSession.has(mod.name)) return `Engine module “${mod.name}” is loaded. Files stay in this tab.`;
    const seen = fetchedBefore().has(mod.name);
    const fontsNote = fonts && mod.fonts && mod.fonts.used && manifest.fonts ? ` Text rendering adds the ${mb(manifest.fonts.bytes)} font pack once.` : "";
    return seen
      ? `Uses engine module “${mod.name}” (${mb(wire)}, downloaded before, usually from your browser cache).${fontsNote} Files stay in this tab.`
      : `First run downloads the Rust engine module “${mod.name}”: about ${mb(wire)} (${mb(mod.bytes)} unpacked), once.${fontsNote} Your files are processed in this tab and never uploaded.`;
  }

  async function showOutputs(ctx, results, outputs, extra) {
    const { el } = ctx;
    results.textContent = "";
    const files = outputs.filter((o) => o.data);
    const items = files.map((o) => {
      const mime = MIME[o.format] || "application/octet-stream";
      return el("li", {},
        el("span", { text: o.name }),
        el("span", { class: "muted", text: ctx.fmtBytes(o.size || o.data.byteLength) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download", onClick: () => ctx.download(new Blob([o.data], { type: mime }), o.name, mime) }));
    });
    const btns = [];
    if (files.length > 1 && typeof window.OXI_BUILD_ZIP === "function") {
      btns.push(el("button", {
        type: "button", class: "btn btn--primary", text: `Download all ${files.length} as .zip`,
        onClick: async () => {
          const zip = await window.OXI_BUILD_ZIP(files.map((o) => ({ name: o.name, bytes: new Uint8Array(o.data) })));
          ctx.download(zip, `${extra.zipName || "oxibench-output"}.zip`, "application/zip");
        },
      }));
    } else if (files.length === 1) {
      const o = files[0];
      const mime = MIME[o.format] || "application/octet-stream";
      btns.push(el("button", { type: "button", class: "btn btn--primary", text: `Download ${o.name}`, onClick: () => ctx.download(new Blob([o.data], { type: mime }), o.name, mime) }));
    }
    results.append(ctx.panel(files.length ? `Result${files.length > 1 ? `s (${files.length})` : ""}` : "Result",
      files.length ? el("div", { class: "sx-msg sx-msg--ok", text: `Done in ${extra.elapsed} ms. ${files.length} file${files.length === 1 ? "" : "s"} ready.` }) : null,
      btns.length ? el("div", { class: "sx-btns" }, ...btns) : null,
      files.length > 1 || extra.alwaysList ? el("ul", { class: "sx-files" }, ...items) : null,
      ...(extra.preview ? previews(ctx, files) : []),
      ...(extra.after || []),
      ...(extra.failures || []).map((f) => makeUi(ctx).errBox(errInfo(f))),
      extra.warnings && extra.warnings.length ? el("details", { class: "sx-cli" }, el("summary", { text: `${extra.warnings.length} warning${extra.warnings.length === 1 ? "" : "s"}` }), el("pre", { class: "sx-out", text: extra.warnings.join("\n") })) : null,
    ));
  }

  /** Inline players for the first few results the browser can show (cheap: object URLs). */
  function previews(ctx, files) {
    const { el } = ctx;
    const out = [];
    for (const o of files.slice(0, 3)) {
      const mime = MIME[o.format] || "";
      const kind = mime.split("/")[0];
      if (!["video", "audio", "image"].includes(kind)) continue;
      if (kind !== "image" && !document.createElement(kind).canPlayType(o.format === "opus" ? "audio/ogg; codecs=opus" : mime)) continue;
      const url = URL.createObjectURL(new Blob([o.data], { type: mime }));
      const style = { display: "block", maxWidth: "100%", marginTop: "10px", borderRadius: "var(--radius-md)" };
      out.push(kind === "image"
        ? el("img", { src: url, alt: `Preview of ${o.name}`, style: Object.assign({ height: "auto", maxHeight: "360px", background: "var(--bg-sunken)" }, style) })
        : el(kind, { src: url, controls: true, playsinline: true, preload: "metadata", "aria-label": `Preview of ${o.name}`, style: Object.assign({ width: kind === "audio" ? "100%" : null, maxHeight: "360px" }, style) }));
    }
    return out;
  }

  /** Inspect results (video.metadata, audio.loudness, audio.tags) as key/value tables. */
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
      if (val == null || val === "" || (k.endsWith("codec") && !val)) continue;
      let text = Array.isArray(val) ? val.join(", ") : String(val);
      const unit = Object.entries(UNITS).find(([suf]) => k.endsWith(suf));
      if (k === "duration" || k === "duration_secs") text = fmtSeconds(val);
      else if (unit && typeof val === "number") text = `${val.toFixed(1)} ${unit[1]}`;
      else if (k === "sample_rate" && val) text = `${val} Hz`;
      else if (k === "frame_rate" && val) text = `${Math.round(val * 1000) / 1000} fps`;
      else if (k === "gps") text = val ? "Yes (Remove video metadata drops it)" : "No";
      else if (/codec$/.test(k)) text = String(val).toUpperCase() === "HEVC" ? "HEVC (H.265)" : String(val).toUpperCase() === "H264" ? "H.264" : String(val).toUpperCase();
      else if (typeof val === "boolean") text = val ? "Yes" : "No";
      rows.push([key, text]);
    }
    return rows;
  }
  function showInspect(ctx, results, items, extra) {
    const { el } = ctx;
    results.textContent = "";
    const byInput = new Map();
    for (const it of items) {
      const k = it.input || "file";
      if (!byInput.has(k)) byInput.set(k, []);
      byInput.get(k).push(...flatPairs(it.result));
    }
    const json = JSON.stringify(items.map((i) => ({ input: i.input, tool: i.tool, result: i.result })), null, 2);
    results.append(ctx.panel("Result",
      ...[...byInput].map(([name, rows]) => el("div", { style: { marginBottom: "12px" } },
        byInput.size > 1 ? el("p", { class: "label", text: name }) : null,
        rows.length ? el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { text: v }))))
          : el("p", { class: "muted", text: "Nothing to report." }))),
      ...(extra.failures || []).map((f) => makeUi(ctx).errBox(errInfo(f))),
      items.length ? el("div", { class: "sx-btns" },
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy as JSON", onClick: () => ctx.copy(json) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download .json", onClick: () => ctx.download(new Blob([json], { type: MIME.json }), `${extra.zipName || "info"}.json`, MIME.json) })) : null,
      extra.warnings && extra.warnings.length ? el("details", { class: "sx-cli" }, el("summary", { text: `${extra.warnings.length} warning${extra.warnings.length === 1 ? "" : "s"}` }), el("pre", { class: "sx-out", text: extra.warnings.join("\n") })) : null));
  }

  /** Run one job: load the client, install models, run, show outputs or the engine's error. */
  async function runJob(ctx, api, { manifest, module, job, files, models, results, zipName, onResult, preview, inspect, more }) {
    const { errBox } = makeUi(ctx);
    results.textContent = "";
    api.warnings = [];
    const stopTracking = trackDownloads(manifest, api);
    try {
      api.setStatus("Starting the engine…");
      const { client } = await getClient();
      if (models && models.length) {
        if (typeof client.installModel !== "function") {
          throw { code: "E-WASM-ML", message: "This build of the in-browser engine cannot load models yet.", hint: "Model support is coming; until then use the CLI command below." };
        }
        api.setStatus("Loading models into the engine…");
        await installModels(client, models);
      }
      // Each input is read into one fresh ArrayBuffer that the client transfers (moves) to
      // the worker, so a 50 MB video is not copied again on this side.
      const total = files.reduce((n, f) => n + (f.size || (f.data && f.data.byteLength) || 0), 0);
      const readInputs = () => {
        if (total > 8e6) api.setStatus(`Reading ${(total / 1e6).toFixed(1)} MB…`);
        return Promise.all(files.map(async (f) => ({ name: f.name, data: f.data ? f.data.slice(0) : await f.arrayBuffer() })));
      };
      const runOne = async (j) => {
        // Tool jobs name their module (the tool lists in manifest.json are exact); plain
        // conversions let the worker choose from the input and target formats.
        const inputs = await readInputs();
        const handle = client.run(j, inputs, module ? { onEvent: onEngineEvent(api), module } : { onEvent: onEngineEvent(api) });
        api.setHandle(handle);
        const r = await handle.result;
        api.setHandle(null);
        if (r.module) { loadedThisSession.add(r.module); markFetched(r.module); }
        return r;
      };
      const res = await runOne(job);
      const failures = (res.summary && res.summary.failures) || [];
      if (inspect) {
        const items = [...((res.summary && res.summary.inspect) || [])];
        for (const j of more || []) {
          const r2 = await runOne(j);
          items.push(...((r2.summary && r2.summary.inspect) || []));
          failures.push(...((r2.summary && r2.summary.failures) || []));
        }
        showInspect(ctx, results, items, { failures, warnings: api.warnings, zipName });
      } else if (onResult) {
        await onResult(res, { failures, warnings: api.warnings });
      } else {
        await showOutputs(ctx, results, res.outputs || [], { elapsed: res.summary ? res.summary.elapsed_ms : 0, failures, warnings: api.warnings, zipName, preview });
      }
      api.setStatus(failures.length ? `${failures.length} file${failures.length === 1 ? "" : "s"} failed.` : "Done.");
      ctx.sound(failures.length ? "error" : "success");
    } catch (e) {
      api.setHandle(null);
      const info = errInfo(e);
      if (info.code === "E-CANCELLED") {
        api.setStatus("Cancelled.");
        results.append(ctx.el("div", { class: "sx-msg sx-msg--warn", text: "Cancelled. Nothing was saved." }));
      } else {
        api.setStatus("Failed.");
        results.append(errBox(info));
        ctx.sound("error");
      }
    } finally {
      stopTracking();
    }
  }

  function engineMissing(ctx, why) {
    return ctx.el("div", { class: "sx-msg sx-msg--warn" },
      "The in-browser engine is not deployed on this copy of the site (", why, "). Run the same tool on your computer with the command below.");
  }

  function cliHint(ctx, files) {
    const { el } = ctx;
    let cmd = ctx.tool.cli || "oxi --help";
    if (files && files.length) {
      const q = shellQuote(files[0].name);
      cmd = cmd.replace(/\b(?:a\.pdf|big\.pdf|report\.pdf|scan\.pdf|in\.pdf|locked\.pdf|letter\.docx|notes\.md|deck\.pptx|book\.xlsx|pack\.7z|big\.log|in\.txt|page\.jpg|photo\.jpg)\b/, () => q);
    }
    const cmds = Array.isArray(ctx.tool.cmds) && ctx.tool.cmds.length ? ctx.tool.cmds.map(([label, c], i) => [label, i === 0 ? cmd : c]) : [["", cmd]];
    return el("details", { class: "sx-cli" },
      el("summary", { text: "Do it on your computer instead" }),
      el("div", { class: "sx-cli__body" },
        el("p", { class: "muted", text: "Same engine, as a single binary: no download per tool, no size limits, multi-core." }),
        ...cmds.map(([label, c]) => el("div", { style: { marginTop: "8px" } },
          label ? el("span", { class: "label", text: label }) : null,
          el("pre", { class: "sx-out", style: { marginTop: "4px" }, text: c }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy command", onClick: () => ctx.copy(c) }))),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Install the CLI →", onClick: () => ctx.gotoAdvanced("install") }))));
  }

  /* ------------------------------------------------ file list */
  function fileList(ctx, { accept, multiple, onChange, label }) {
    const { el } = ctx;
    const files = [];
    const ul = el("ul", { class: "sx-files" });
    const draw = () => {
      ul.textContent = "";
      files.forEach((f, i) => ul.append(el("li", {},
        el("span", { text: f.name }),
        el("span", { class: "muted", text: ctx.fmtBytes(f.size) }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", "aria-label": `Remove ${f.name}`, onClick: () => { files.splice(i, 1); draw(); onChange(files); } }))));
      ul.hidden = files.length === 0;
    };
    const add = (fs) => {
      if (!multiple) files.length = 0;
      files.push(...(multiple ? fs : fs.slice(0, 1)));
      draw();
      onChange(files);
    };
    draw();
    const drop = ctx.fileDrop({ accept, multiple, label: label || (multiple ? "Drop files here or click to browse" : "Drop a file here or click to browse"), hint: "Processed in this tab by the Rust engine. Nothing is uploaded.", onFiles: add });
    return { node: el("div", {}, drop, ul), files, add };
  }

  const toolsOf = (spec, values) => (typeof spec.tools === "function" ? spec.tools(values) : spec.tools || []);

  /* ------------------------------------------------ E.wasm */
  E.wasm = function runWasm(mount, ctx) {
    const { el } = ctx;
    registerIsolation();
    const spec = SPECS[ctx.tool.id];
    const { field, errBox } = makeUi(ctx);
    if (!spec) {
      mount.append(errBox({ code: "E-SITE", message: `No in-browser recipe for ${ctx.tool.id}.` }), cliHint(ctx));
      return;
    }
    const values = {};
    const results = el("div", {});
    let manifest = null;
    let mod = null;
    const pwd = el("input", { type: "password", autocomplete: spec.password === "new" ? "new-password" : "current-password" });
    const pwd2 = el("input", { type: "password", autocomplete: "new-password" });
    const recip = el("textarea", { rows: "2", placeholder: "age1… (one per line; leave empty to use the passphrase)", style: { minHeight: "60px" } });
    values.mode = "encrypt";

    const optFields = (spec.opts || []).map((o) => field(o, values));
    const pwdFields = [];
    if (spec.password === "new") {
      pwdFields.push(el("div", { class: "sx-row" },
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Password" }), pwd),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Repeat password" }), pwd2)));
    } else if (spec.password === "open") {
      pwdFields.push(el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Current password" }), pwd));
    } else if (spec.password === "age") {
      const recipWrap = el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Or encrypt to age public keys" }), recip);
      const armor = field({ key: "armor", label: "ASCII armor (text output)", type: "check" }, values);
      const seg = el("div", { class: "sx-seg", role: "group", "aria-label": "Mode" });
      const pwdWrap2 = el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Repeat passphrase" }), pwd2);
      const setMode = (m) => {
        values.mode = m;
        for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.v === m));
        recipWrap.hidden = m === "decrypt";
        armor.hidden = m === "decrypt";
        pwdWrap2.hidden = m === "decrypt";
        box.api.refresh();
      };
      for (const [v, t] of [["encrypt", "Encrypt"], ["decrypt", "Decrypt .age"]]) seg.append(el("button", { type: "button", dataset: { v }, "aria-pressed": String(v === "encrypt"), text: t, onClick: () => setMode(v) }));
      pwdFields.push(el("div", { class: "sx-field" }, el("span", { text: "Mode" }), seg),
        el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Passphrase" }), pwd),
          pwdWrap2),
        recipWrap, armor);
    }

    const picker = fileList(ctx, {
      accept: spec.accept, multiple: Boolean(spec.multiple),
      onChange: () => { box.api.refresh(); },
    });

    function currentModule() {
      if (!manifest) return null;
      const names = picker.files.map((f) => f.name);
      const inFmts = spec.inFmt ? [spec.inFmt] : names.map((n) => formatOf(manifest, n));
      let tools = toolsOf(spec, values);
      if (ctx.tool.id === "age-encrypt" && values.mode === "decrypt") tools = ["crypto.decrypt"];
      return pickModule(manifest, { tools, inFmts: inFmts.length ? inFmts : [spec.inFmt || null], outFmt: spec.outFmt || null });
    }

    const box = runBox(ctx, {
      async describe(api) {
        if (!manifest) { api.setEnabled(false); return; }
        mod = currentModule();
        if (!picker.files.length) {
          const guess = mod || pickModule(manifest, { tools: toolsOf(spec, values), inFmts: [spec.inFmt || formatOf(manifest, `x${(spec.accept || "").split(",")[0]}`)], outFmt: spec.outFmt || null });
          api.note.textContent = guess ? sizeNote(ctx, manifest, guess, spec) : "Add a file to start.";
          api.setEnabled(false);
          return;
        }
        if (!mod) {
          api.note.textContent = "This engine build has no module for these files. Check the file types, or use the CLI below.";
          api.setEnabled(false);
          return;
        }
        api.note.textContent = sizeNote(ctx, manifest, mod, spec);
        api.setEnabled(true);
      },
      async start(api) {
        if (spec.password === "new" || (spec.password === "age" && values.mode === "encrypt" && !recip.value.trim())) {
          if (!pwd.value) { results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "Enter a password first." })); return; }
          if (pwd.value !== pwd2.value) { results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "The two passwords differ." })); return; }
        }
        if ((spec.password === "open" || (spec.password === "age" && values.mode === "decrypt")) && !pwd.value) {
          results.textContent = ""; results.append(errBox({ code: "E-SITE-PASSWORD", message: "Enter the password of the file." })); return;
        }
        values.password = pwd.value;
        values.recipients = recip.value;
        let job;
        try { job = spec.job(values, picker.files); } catch (e) {
          results.textContent = "";
          results.append(errBox(errInfo(e)));
          api.setStatus("Failed.");
          return;
        }
        const tools = toolsOf(spec, values);
        mod = currentModule(); // options such as "Convert to" can change the module
        if (tools.length && !mod) {
          results.textContent = "";
          results.append(errBox({ code: "E-SITE-MODULE", message: "This engine build has no module for these options." }));
          return;
        }
        await runJob(ctx, api, {
          manifest, module: tools.length && mod ? mod.name : null, job, files: picker.files, results,
          zipName: `${stemOf(picker.files[0] && picker.files[0].name)}-${ctx.tool.id}`,
          preview: Boolean(spec.preview), inspect: spec.render === "inspect", more: spec.more,
        });
      },
    });

    const optsPanel = optFields.length || pwdFields.length
      ? ctx.panel("Options", ...pwdFields, optFields.length ? el("div", { class: "sx-row", style: { marginTop: pwdFields.length ? "12px" : null } }, ...optFields) : null)
      : null;
    const engineMsg = el("div", {});
    // The page's own "CLI equivalent" disclosure (simple.js) is the do-it-on-your-computer hint.
    mount.append(...[
      ctx.panel(spec.multiple ? "Choose files" : "Choose a file", picker.node),
      optsPanel,
      ctx.panel("Run", engineMsg, box.box),
      results,
    ].filter(Boolean));
    box.api.setEnabled(false);
    box.api.note.textContent = "Checking the in-browser engine…";
    loadManifest().then((m) => { manifest = m; box.api.refresh(); }, (e) => {
      box.api.note.textContent = "";
      engineMsg.append(engineMissing(ctx, e.message));
    });
    if (ctx.file) picker.add([ctx.file]);
  };

  /* ------------------------------------------------ Models panel */
  function modelsPanel(ctx, ids, onChange) {
    const { el } = ctx;
    const { errBox } = makeUi(ctx);
    const wrap = el("div", { class: "sx-engine" });
    const msg = el("div", {});
    async function draw() {
      wrap.textContent = "";
      const kind = await modelStore.kind();
      for (const id of ids) {
        const m = MODELS[id];
        const installed = await modelInstalled(id);
        const total = m.files.reduce((s, f) => s + f.bytes, 0);
        const accept = el("input", { type: "checkbox" });
        const input = el("input", { type: "file", accept: ".onnx", multiple: m.files.length > 1, hidden: true });
        const pickBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm", text: installed ? "Replace file…" : `Choose file${m.files.length > 1 ? "s" : ""}…`, onClick: () => input.click() });
        const dlBtn = m.cors ? el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Download in browser", onClick: () => download(id) }) : null;
        const gate = () => { const ok = !m.needsAccept || accept.checked; pickBtn.disabled = !ok; if (dlBtn) dlBtn.disabled = !ok; };
        accept.addEventListener("change", gate);
        gate();
        input.addEventListener("change", async () => {
          const fs = Array.from(input.files || []);
          input.value = "";
          await addFiles(id, fs);
        });
        wrap.append(el("div", { class: "sx-panel", style: { padding: "12px", margin: "0" } },
          el("div", { style: { display: "flex", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", alignItems: "baseline" } },
            el("b", { text: m.title }),
            el("span", { class: installed ? "fmt fmt--sheets" : "fmt", text: installed ? "Installed" : "Not installed" })),
          el("dl", { class: "sx-kv", style: { marginTop: "8px" } },
            el("div", {}, el("dt", { text: "Size" }), el("dd", { text: ctx.fmtBytes(total) })),
            el("div", {}, el("dt", { text: "Licence" }), el("dd", { text: m.licence })),
            ...m.files.map((f) => el("div", {}, el("dt", { text: "File" }), el("dd", { class: "is-small" }, el("a", { href: f.url, target: "_blank", rel: "noopener noreferrer", text: f.path.split("/").pop() }), ` → ${f.path}`)))),
          m.cors ? null : el("p", { class: "muted", style: { fontSize: "12.5px", lineHeight: "18px", margin: "8px 0" } },
            "The host of this model does not allow downloads from web pages (no CORS headers), so: click the file link", m.files.length > 1 ? "s" : "", " above to save ", m.files.length > 1 ? "them" : "it", ", then choose ", m.files.length > 1 ? "them" : "it", " here. Each file is checked against its SHA-256 from MODELS.md."),
          m.needsAccept ? el("label", { class: "sx-check", style: { height: "auto", alignItems: "flex-start" } }, accept,
            el("span", {}, "I accept the ", el("a", { href: "https://creativecommons.org/licenses/by-sa/4.0/", target: "_blank", rel: "noopener noreferrer", text: "CC-BY-SA-4.0" }), " licence of these weights (like the CLI's ", el("code", { text: "--accept-licence" }), ").")) : null,
          el("div", { class: "sx-btns", style: { marginTop: "8px" } }, pickBtn, dlBtn,
            installed ? el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Remove", onClick: async () => {
              for (const f of m.files) await modelStore.remove(f.path);
              if (clientP) {
                try {
                  const { client } = await clientP;
                  if (typeof client.removeModel === "function") for (const f of m.files) await client.removeModel(f.path).catch(() => {});
                } catch { /* engine not running */ }
              }
              await draw();
              onChange();
            } }) : null),
          input));
      }
      wrap.append(el("p", { class: "muted", style: { fontSize: "12.5px", margin: "0" }, text: `Models are stored on this device only (${kind === "opfs" ? "Origin Private File System" : "IndexedDB"}) and survive reloads.` }), msg);
    }
    async function addFiles(id, fs) {
      const m = MODELS[id];
      msg.textContent = "";
      let added = 0;
      for (const file of fs) {
        const buf = await file.arrayBuffer();
        const target = m.files.find((f) => f.bytes === buf.byteLength);
        const hash = target ? await sha256Hex(buf) : null;
        if (!target || hash !== target.sha256) {
          msg.append(errBox({ code: "E-ML-MODEL-HASH", message: `${file.name} is not one of the ${m.title} files (size or SHA-256 differs).`, hint: `Expected ${m.files.map((f) => `${f.path.split("/").pop()} (${f.bytes} bytes)`).join(" or ")}.` }));
          continue;
        }
        try {
          await modelStore.put(target.path, buf);
          added++;
        } catch (e) {
          msg.append(errBox({ code: "E-ML-STORE", message: `Could not store ${file.name}: ${e && e.message ? e.message : e}`, hint: "Private windows may block site storage." }));
        }
      }
      if (added) ctx.toast(`Stored ${added} model file${added === 1 ? "" : "s"}`);
      await draw();
      onChange();
    }
    async function download(id) {
      const m = MODELS[id];
      msg.textContent = "Downloading…";
      try {
        const fs = [];
        for (const f of m.files) {
          const r = await fetch(f.url, { mode: "cors", credentials: "omit" });
          if (!r.ok) throw new Error(`${f.url}: HTTP ${r.status}`);
          fs.push(new File([await r.arrayBuffer()], f.path.split("/").pop()));
        }
        await addFiles(id, fs);
      } catch (e) {
        msg.textContent = "";
        msg.append(errBox({ code: "E-ML-DOWNLOAD", message: `The browser could not download it: ${e && e.message ? e.message : e}`, hint: "The host may not allow web-page downloads. Save the file with the link and choose it here." }));
      }
    }
    draw();
    return { node: wrap, refresh: draw };
  }

  /* ------------------------------------------------ E.ml (local ML tools) */
  const ML_SPECS = {
    "ocr-pdf": {
      accept: PDF_IN, models: ["ocrs-en"], tools: ["pdf.ocr", "ml.ocr"], fonts: true,
      opts: [{ key: "dpi", label: "Recognition resolution (DPI)", type: "select", def: "300", choices: [["200", "200 (faster)"], ["300", "300"], ["400", "400 (small print)"]] },
        { key: "force", label: "Also re-read pages that already have text", type: "check" }],
      job: (v) => ({ pipeline: { steps: [{ tool: "pdf.ocr", opts: Object.assign({ engine: "ml", dpi: Number(v.dpi) }, v.force ? { force: true } : {}) }] } }),
    },
    "ocr-doc": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp", models: ["ocrs-en"], tools: ["ml.ocr"],
      job: () => ({ pipeline: { steps: [{ tool: "ml.ocr", opts: { lang: "eng" } }] } }),
    },
    "lift": {
      accept: "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff", models: ["u2netp"], tools: ["ml.remove-background"], outFmt: "png",
      opts: [{ key: "edge", label: "Edges", type: "select", def: "soft", choices: [["soft", "Soft (keeps hair and fur)"], ["hard", "Hard cut-out"]] }],
      job: (v) => ({ format: "png", pipeline: { steps: [{ tool: "ml.remove-background", opts: v.edge === "hard" ? { threshold: 0.5 } : {} }] } }),
    },
  };

  E.ml = function runMl(mount, ctx) {
    const { el } = ctx;
    registerIsolation();
    const mode = (ctx.tool.kind || "").split(":")[1];
    const spec = ML_SPECS[mode];
    const { field, errBox } = makeUi(ctx);
    const values = {};
    const results = el("div", {});
    const engineMsg = el("div", {});
    const cliSlot = el("div", {});
    let manifest = null;
    let mod = null;
    let modelsReady = false;

    const picker = fileList(ctx, { accept: spec.accept, multiple: false, onChange: (fs) => { box.api.refresh(); cliSlot.textContent = ""; cliSlot.append(cliHint(ctx, fs)); } });
    const models = modelsPanel(ctx, spec.models, async () => { await checkModels(); box.api.refresh(); });
    async function checkModels() {
      modelsReady = true;
      for (const id of spec.models) if (!(await modelInstalled(id))) modelsReady = false;
    }

    const box = runBox(ctx, {
      async describe(api) {
        if (!manifest) { api.setEnabled(false); return; }
        if (!mod) {
          api.note.textContent = "";
          api.setEnabled(false);
          return;
        }
        if (!modelsReady) { api.note.textContent = "Add the model above first. It is stored on this device and reused."; api.setEnabled(false); return; }
        api.note.textContent = sizeNote(ctx, manifest, mod, spec);
        api.setEnabled(picker.files.length > 0);
      },
      async start(api) {
        const file = picker.files[0];
        if (mode === "ocr-doc") {
          await runJob(ctx, api, {
            manifest, module: mod.name, job: spec.job(values), files: [file], models: spec.models, results,
            onResult: async (res, { failures, warnings }) => showOcrText(res, file, failures, warnings),
          });
          return;
        }
        await runJob(ctx, api, {
          manifest, module: mod.name, job: spec.job(values), files: [file], models: spec.models, results, zipName: stemOf(file.name),
          onResult: async (res, extra) => {
            const after = [];
            if (mode === "lift") {
              const png = (res.outputs || []).find((o) => o.data);
              if (png) {
                const url = URL.createObjectURL(new Blob([png.data], { type: "image/png" }));
                ctx.onCleanup(() => URL.revokeObjectURL(url));
                after.push(el("div", { class: "sx-preview__box", style: { marginTop: "12px", background: "repeating-conic-gradient(var(--bg-sunken) 0 25%, var(--bg-elevated) 0 50%) 0 0 / 20px 20px", borderRadius: "var(--radius-md)", padding: "8px", textAlign: "center" } },
                  el("img", { src: url, alt: "Cut-out preview", style: { maxWidth: "100%", maxHeight: "360px" } })));
              }
            }
            await showOutputs(ctx, results, res.outputs || [], { elapsed: res.summary ? res.summary.elapsed_ms : 0, failures: extra.failures, warnings: extra.warnings, after });
          },
        });
      },
    });

    function showOcrText(res, file, failures, warnings) {
      results.textContent = "";
      const item = ((res.summary && res.summary.inspect) || [])[0];
      let text = "";
      if (item && item.result) text = typeof item.result.text === "string" ? item.result.text : (item.result.words || []).map((w) => w.text).join(" ");
      if (!item) {
        const out = (res.outputs || []).find((o) => o.data);
        if (out) { try { const j = JSON.parse(new TextDecoder().decode(out.data)); text = j.text || ""; } catch { text = new TextDecoder().decode(out.data); } }
      }
      const stem = stemOf(file.name);
      const ta = el("textarea", { value: text, rows: "10", "aria-label": "Recognised text" });
      const docxBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Download .docx" });
      docxBtn.addEventListener("click", () => toDocx(ta.value, stem, docxBtn));
      results.append(ctx.panel("Recognised text",
        failures.length ? failures.map((f) => errBox(errInfo(f))) : null,
        text ? null : el("div", { class: "sx-msg sx-msg--warn", text: "No text was found on this image." }),
        ta,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Download .md", onClick: () => ctx.download(new Blob([ta.value], { type: "text/markdown" }), `${stem}.md`, "text/markdown") }),
          docxBtn,
          el("button", { type: "button", class: "btn btn--ghost", text: "Download .txt", onClick: () => ctx.download(new Blob([ta.value], { type: "text/plain" }), `${stem}.txt`, "text/plain") }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Copy", onClick: () => ctx.copy(ta.value) })),
        warnings.length ? el("details", { class: "sx-cli" }, el("summary", { text: `${warnings.length} warning(s)` }), el("pre", { class: "sx-out", text: warnings.join("\n") })) : null));
    }

    async function toDocx(text, stem, btn) {
      btn.disabled = true;
      const old = btn.textContent;
      btn.textContent = "Building .docx…";
      try {
        const { client } = await getClient();
        const data = new TextEncoder().encode(text).buffer;
        const res = await client.run({ format: "docx" }, [{ name: `${stem}.md`, data }]).result;
        if (res.module) { loadedThisSession.add(res.module); markFetched(res.module); }
        const out = (res.outputs || []).find((o) => o.data);
        if (!out) throw (res.summary && res.summary.failures && res.summary.failures[0]) || new Error("no output");
        ctx.download(new Blob([out.data], { type: MIME.docx }), `${stem}.docx`, MIME.docx);
      } catch (e) {
        results.append(errBox(errInfo(e)));
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    }

    const optFields = (spec.opts || []).map((o) => field(o, values));
    mount.append(...[
      ctx.panel(mode === "ocr-pdf" ? "Choose a scanned PDF" : "Choose an image", picker.node),
      ctx.panel(`Model${spec.models.length > 1 || MODELS[spec.models[0]].files.length > 1 ? "s" : ""} (one-time setup)`, models.node),
      optFields.length ? ctx.panel("Options", el("div", { class: "sx-row" }, ...optFields)) : null,
      ctx.panel("Run", engineMsg, box.box),
      results,
      cliSlot,
    ].filter(Boolean));
    cliSlot.append(cliHint(ctx));
    box.api.setEnabled(false);
    box.api.note.textContent = "Checking the in-browser engine…";
    Promise.all([loadManifest(), checkModels()]).then(([m]) => {
      manifest = m;
      mod = pickModule(manifest, { tools: spec.tools, outFmt: spec.outFmt || null });
      if (!mod) {
        engineMsg.append(el("div", { class: "sx-msg sx-msg--warn" },
          "Model support is coming to the in-browser engine: this build has no ML module yet (", el("code", { text: spec.tools.join(" + ") }), "). You can add the model now; until then, run it on your computer with the command below."));
      }
      box.api.refresh();
    }, (e) => {
      box.api.note.textContent = "";
      engineMsg.append(engineMissing(ctx, e.message));
    });
    if (ctx.file) picker.add([ctx.file]);
  };

  /** Engine download progress for editors: cb({ name, kind: "module" | "fonts", loaded, total, done }) for every
   *  module or font-pack download (the same worker reports trackDownloads uses). Returns an unsubscribe function. */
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
  window.OXI_WASM_BRIDGE = { loadManifest, pickModule, formatOf, getClient, SPECS, ML_SPECS, MODELS, modelStore, onDownloadProgress };
})();
