/* Oxibench shell · file formats and search (data and pure functions, no DOM).
 *
 * window.OXI_FORMATS:
 *   groupsOfName(name)        → format groups a file name belongs to ("pdf", "image", "text", …, "any")
 *   inputsOf(tool)            → format groups a tool takes as a file ([] for tools you type into)
 *   acceptsFile(tool, file)   → true when the tool can be opened with this file (ctx.file)
 *   toolsForFile(file, ids?)  → tools that take this file, best first (ids = extra suggestions to rank first)
 *   search(query, opts)       → [{ tool, score, hits }] ranked; hits = name ranges to highlight
 *   GROUPS                    → { key: { label, exts, cls } }
 *
 * Tool inputs are inferred from the tool id, its category and the engine's accept lists
 * (OXI_WASM_BRIDGE.SPECS). The catalog carries no format fields; see DESIGN.md section 7.
 */
"use strict";

(function () {
  const GROUPS = {
    pdf: { label: "PDF", exts: ["pdf"], cls: "fmt--pdf" },
    image: { label: "Image", exts: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "avif", "tif", "tiff"], cls: "fmt--image" },
    gif: { label: "GIF", exts: ["gif"], cls: "fmt--image" },
    svg: { label: "SVG", exts: ["svg"], cls: "fmt--media" },
    heic: { label: "HEIC", exts: ["heic", "heif"], cls: "fmt--image" },
    video: { label: "Video", exts: ["mp4", "m4v", "mov", "webm", "mkv"], cls: "fmt--media" },
    audio: { label: "Audio", exts: ["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus"], cls: "fmt--media" },
    docx: { label: "Word", exts: ["docx"], cls: "fmt--docs" },
    pptx: { label: "PowerPoint", exts: ["pptx"], cls: "fmt--slides" },
    xlsx: { label: "Excel", exts: ["xlsx"], cls: "fmt--sheets" },
    md: { label: "Markdown", exts: ["md", "markdown"], cls: "fmt--docs" },
    html: { label: "HTML", exts: ["html", "htm"], cls: "fmt--docs" },
    json: { label: "JSON", exts: ["json"], cls: "fmt--security" },
    csv: { label: "CSV", exts: ["csv", "tsv"], cls: "fmt--sheets" },
    yaml: { label: "YAML", exts: ["yaml", "yml"], cls: "fmt--security" },
    toml: { label: "TOML", exts: ["toml"], cls: "fmt--security" },
    text: { label: "Text", exts: ["txt", "text", "log", "md", "markdown", "html", "htm", "json", "csv", "tsv", "yaml", "yml", "toml", "xml", "css", "js", "ts", "sql", "ini", "srt", "vtt"], cls: "" },
    zip: { label: "ZIP", exts: ["zip"], cls: "fmt--archive" },
    "7z": { label: "7z", exts: ["7z"], cls: "fmt--archive" },
    oxenc: { label: "Encrypted", exts: ["oxenc", "enc"], cls: "fmt--security" },
    any: { label: "Any file", exts: [], cls: "" },
  };

  /* Words people type for a format, used by search. */
  const SYNONYMS = {
    pdf: "pdf acrobat",
    image: "image photo picture pic png jpg jpeg webp bmp gif",
    gif: "gif animation",
    svg: "svg vector",
    heic: "heic heif iphone photo",
    video: "video movie clip mp4 mov webm mkv",
    audio: "audio sound music mp3 m4a wav flac ogg opus podcast",
    docx: "word docx doc document",
    pptx: "powerpoint pptx slides deck presentation",
    xlsx: "excel xlsx spreadsheet sheet",
    md: "markdown md",
    html: "html web page",
    json: "json",
    csv: "csv table spreadsheet",
    yaml: "yaml yml",
    toml: "toml",
    text: "text txt",
    zip: "zip archive",
    "7z": "7z 7zip archive",
    oxenc: "encrypted",
    any: "file",
  };

  const extOf = (name) => {
    const m = /\.([a-z0-9]+)$/i.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  };

  function groupsOfName(name, mime) {
    const ext = extOf(name);
    const out = new Set(["any"]);
    for (const [k, g] of Object.entries(GROUPS)) if (g.exts.includes(ext)) out.add(k);
    const m = String(mime || "");
    if (m.startsWith("image/")) out.add(m === "image/svg+xml" ? "svg" : m === "image/heic" || m === "image/heif" ? "heic" : "image");
    if (m.startsWith("video/")) out.add("video");
    if (m.startsWith("audio/")) out.add("audio");
    if (m === "application/pdf") out.add("pdf");
    if (m.startsWith("text/") || m === "application/json") out.add("text");
    return out;
  }

  const ACCEPT_TO_GROUPS = (accept) => {
    const out = new Set();
    for (const part of String(accept || "").split(",")) {
      const p = part.trim().toLowerCase();
      if (!p) continue;
      if (p === "image/*") out.add("image");
      else if (p === "video/*") out.add("video");
      else if (p === "audio/*") out.add("audio");
      else if (p.startsWith(".")) {
        for (const g of groupsOfName(`x${p}`)) if (g !== "any") out.add(g);
      }
    }
    return [...out];
  };

  const BY_ID = {
    "convert-any": ["any"], "image-editor": ["image"], "video-editor": ["video"], "pdf-editor": ["pdf"], "audio-editor": ["audio"],
    "images-to-pdf": ["image"], "text-to-pdf": ["text", "md"], "svg-to-png": ["svg"], "gif-to-video": ["gif"],
    "office-inspect": ["docx", "xlsx", "pptx"], "md-preview": ["md", "text"], "html-to-md": ["html"], "html-to-text": ["html"],
    "json-yaml": ["json", "yaml"], "json-toml": ["json", "toml"], "zip-extract": ["zip", "docx", "xlsx", "pptx"], "7z-extract": ["7z"],
    "zip-create": ["any"], "tar-create": ["any"], "zstd-compress": ["any"], "file-inspect": ["any"], "hex-viewer": ["any"],
    "file-compare": ["any"], "checksum": ["any"], "file-encrypt": ["any"], "file-decrypt": ["oxenc"], "age-encrypt": ["any"],
    "redact-text": ["text"], "strip-exif": ["image"], "svg-optimize": ["svg"], "apple-ocr-pdf": ["pdf"], "apple-ocr-doc": ["image"],
    "apple-lift": ["image"], "apple-heic": ["heic"], "apple-deskew": ["image"], "apple-barcode": ["image"], "lorem-ipsum": [],
    "json-diff": ["json"], "text-diff": ["text"],
  };

  const memo = new Map();
  function inputsOf(tool) {
    if (!tool) return [];
    if (memo.has(tool.id)) return memo.get(tool.id);
    let out = BY_ID[tool.id];
    if (!out) {
      const spec = window.OXI_WASM_BRIDGE && window.OXI_WASM_BRIDGE.SPECS && window.OXI_WASM_BRIDGE.SPECS[tool.id];
      if (spec && spec.accept) out = ACCEPT_TO_GROUPS(spec.accept);
      else {
        const id = tool.id;
        const pre = id.split("-")[0];
        if (tool.cat === "pdf") out = ["pdf"];
        else if (tool.cat === "image") out = ["image"];
        else if (pre === "video") out = ["video"];
        else if (pre === "audio") out = ["audio"];
        else if (pre === "docx") out = ["docx"];
        else if (pre === "pptx") out = ["pptx"];
        else if (pre === "xlsx") out = ["xlsx"];
        else if (pre === "md") out = ["md"];
        else if (pre === "json") out = ["json"];
        else if (pre === "csv") out = ["csv"];
        else if (tool.cat === "text") out = ["text"];
        else out = [];
      }
    }
    memo.set(tool.id, out);
    return out;
  }

  function acceptsFile(tool, file) {
    const ins = inputsOf(tool);
    if (!ins.length || !file) return false;
    if (ins.includes("any")) return true;
    const gs = groupsOfName(file.name, file.type);
    return ins.some((g) => gs.has(g));
  }

  /* Tools that take this file, best first. Generic "any file" tools go last. */
  function toolsForFile(file, preferIds) {
    const tools = window.OXI_TOOLS || [];
    const byId = new Map(tools.map((t) => [t.id, t]));
    const seen = new Set();
    const out = [];
    for (const id of preferIds || []) {
      const t = byId.get(id);
      if (t && !seen.has(id)) { seen.add(id); out.push(t); }
    }
    const specific = [];
    const generic = [];
    for (const t of tools) {
      if (seen.has(t.id) || String(t.kind || "").startsWith("apple:") || t.layout === "editor") continue;
      if (!acceptsFile(t, file)) continue;
      (inputsOf(t).includes("any") ? generic : specific).push(t);
    }
    specific.sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular)));
    return out.concat(specific, generic);
  }

  /* ---------------------------------------------------------------- search */
  const STOP = new Set(["to", "a", "an", "the", "and", "or", "for", "my", "into", "from", "in", "of", "with", "as", "on", "how", "i", "me", "file", "files", "online", "free"]);
  const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const words = (s) => norm(s).split(/[^a-z0-9#+]+/).filter(Boolean);

  const index = new Map();
  function entry(tool) {
    let e = index.get(tool.id);
    if (e) return e;
    const cats = window.OXI_CATS || [];
    const cat = cats.find((c) => c.id === tool.cat);
    const fmt = inputsOf(tool).map((g) => SYNONYMS[g] || g).join(" ");
    e = {
      name: norm(tool.name),
      nameWords: words(tool.name),
      tagWords: words(`${tool.tags || ""} ${tool.id.replace(/-/g, " ")} ${fmt} ${tool.badge || ""}`),
      desc: norm(tool.desc),
      cat: norm(cat ? cat.name : ""),
    };
    index.set(tool.id, e);
    return e;
  }

  function subseq(needle, hay) {
    let i = 0;
    for (const ch of hay) if (ch === needle[i]) i++;
    return i === needle.length;
  }

  function scoreToken(e, t) {
    let s = 0;
    if (e.nameWords.some((w) => w === t)) s = 14;
    else if (e.nameWords.some((w) => w.startsWith(t))) s = 12;
    else if (e.name.includes(t)) s = 8;
    if (s < 6 && e.tagWords.some((w) => w === t)) s = 6;
    else if (s < 5 && e.tagWords.some((w) => w.startsWith(t))) s = 5;
    if (s < 3 && e.cat.split(/\W+/).some((w) => w.startsWith(t))) s = 3;
    if (s < 2 && t.length >= 3 && e.desc.includes(t)) s = 2;
    if (!s && t.length >= 4 && subseq(t, e.name.replace(/\s+/g, ""))) s = 1;
    return s;
  }

  function hitsIn(name, tokens) {
    const n = norm(name);
    const ranges = [];
    for (const t of tokens) {
      if (!t) continue;
      let from = 0;
      for (;;) {
        const i = n.indexOf(t, from);
        if (i < 0) break;
        // Prefer word starts: skip matches in the middle of a word for one-letter tokens.
        if (t.length > 1 || i === 0 || /[^a-z0-9]/.test(n[i - 1])) ranges.push([i, i + t.length]);
        from = i + t.length;
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push(r.slice());
    }
    return merged;
  }

  /* One broad word ("pdf", "jpg", "video") matches dozens of tools about equally well; these are what people
   * typing it most likely want, best first. Only a query made of such words (stop words aside) gets the lift. */
  const IMG_FMT = ["image-convert", "image-compress", "image-resize", "image-editor"];
  const AUD_FMT = ["audio-convert", "video-extract-audio", "audio-trim", "audio-editor", "audio-normalize"];
  const VID_FMT = ["video-convert", "video-compress", "video-trim", "video-to-gif", "video-editor", "video-extract-audio"];
  const BEST = {
    pdf: ["pdf-merge", "pdf-compress", "pdf-editor", "pdf-to-word", "pdf-split", "images-to-pdf"],
    image: ["image-editor", "image-compress", "image-convert", "image-resize", "image-crop"],
    photo: ["image-editor", "image-compress", "image-convert", "image-resize", "strip-exif"],
    picture: ["image-editor", "image-compress", "image-convert", "image-resize"],
    video: ["video-editor", "video-compress", "video-trim", "video-to-gif", "video-convert", "video-extract-audio"],
    audio: ["audio-editor", "audio-convert", "audio-trim", "audio-normalize"],
    music: ["audio-editor", "audio-convert", "audio-trim", "audio-normalize"],
    sound: ["audio-editor", "audio-convert", "audio-volume", "audio-normalize"],
    jpg: IMG_FMT, jpeg: IMG_FMT, png: ["image-convert", "image-compress", "svg-to-png", "image-resize"], webp: IMG_FMT, avif: IMG_FMT,
    bmp: IMG_FMT, tiff: IMG_FMT, heic: ["apple-heic", "image-convert"],
    mp3: AUD_FMT, wav: AUD_FMT, flac: AUD_FMT, ogg: AUD_FMT, m4a: AUD_FMT, opus: AUD_FMT, aac: AUD_FMT,
    mp4: VID_FMT, mov: VID_FMT, webm: VID_FMT, mkv: VID_FMT,
    gif: ["video-to-gif", "gif-to-video", "image-convert"],
    sign: ["pdf-editor"], signature: ["pdf-editor"],
    zip: ["zip-extract", "zip-create"],
    compress: ["image-compress", "pdf-compress", "video-compress"], shrink: ["image-compress", "pdf-compress", "video-compress"],
    word: ["docx-to-pdf", "pdf-to-word", "word-count", "docx-to-md"], docx: ["docx-to-pdf", "docx-to-md", "office-inspect"],
    convert: ["convert-any", "image-convert", "audio-convert", "video-convert"],
    edit: ["image-editor", "video-editor", "pdf-editor", "audio-editor"], editor: ["image-editor", "video-editor", "pdf-editor", "audio-editor"],
  };

  function search(query, opts) {
    const o = opts || {};
    const tools = o.tools || window.OXI_TOOLS || [];
    const q = norm(query).trim();
    if (!q) return [];
    const all = words(q);
    const tokens = all.filter((t) => !STOP.has(t));
    const req = tokens.length ? tokens : all;
    const recent = o.recent || [];
    // Broad words ("pdf", "jpg to png"): lift their best answers when every word has a list.
    const lifts = req.every((t) => BEST[t]) ? req.map((t) => BEST[t]) : null;
    const out = [];
    for (const tool of tools) {
      const e = entry(tool);
      let matched = 0;
      let inName = 0;
      let score = 0;
      for (const t of req) {
        const s = scoreToken(e, t);
        if (s) { matched++; score += s; }
        if (s >= 8) inName++;
      }
      if (!matched) continue;
      // "pdf to word" should favour "PDF to Word", but the "to" alone must not lift every
      // "X to Y" tool over a better match for "jpg to png" (Convert image).
      if (inName === req.length) for (const t of all) if (STOP.has(t) && e.nameWords.includes(t)) score += 2;
      if (e.name === q) score += 40;
      else if (e.name.startsWith(q)) score += 24;
      else if (e.name.includes(q)) score += 16;
      if (tool.popular) score += 1.5;
      // The best rank across the words, not the sum: "heic to jpg" must not prefer Convert image (on both lists)
      // over HEIC to JPEG (first on one).
      if (lifts) score += Math.max(0, ...lifts.map((list) => { const i = list.indexOf(tool.id); return i >= 0 ? 60 - i * 6 : 0; }));
      const r = recent.indexOf(tool.id);
      if (r >= 0) score += 3 - r * 0.2;
      out.push({ tool, score, matched, hits: hitsIn(tool.name, req) });
    }
    out.sort((a, b) => (b.matched - a.matched) || (b.score - a.score) || a.tool.name.localeCompare(b.tool.name));
    // When some tools match every word, drop the ones that match only a few.
    if (out.length && out[0].matched === req.length && req.length > 1) {
      const full = out.filter((r) => r.matched === req.length);
      if (full.length >= 1) return full.concat(out.filter((r) => r.matched < req.length).slice(0, Math.max(0, 8 - full.length)));
    }
    return out;
  }

  window.OXI_FORMATS = { GROUPS, SYNONYMS, extOf, groupsOfName, inputsOf, acceptsFile, toolsForFile, search, hitsIn, words, norm };
})();
