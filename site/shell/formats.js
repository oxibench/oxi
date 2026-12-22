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
    ods: { label: "OpenDocument sheet", exts: ["ods"], cls: "fmt--sheets" },
    odt: { label: "OpenDocument text", exts: ["odt", "rtf"], cls: "fmt--docs" },
    epub: { label: "EPUB", exts: ["epub"], cls: "fmt--docs" },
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
    "ai-transcribe": ["audio", "video"], "ai-upscale": ["image"], "ai-stems": ["audio", "video"],
    "convert-any": ["any"], "image-editor": ["image"], "video-editor": ["video"], "pdf-editor": ["pdf"], "audio-editor": ["audio"], "sheet-editor": ["xlsx", "ods", "csv"], "doc-editor": ["docx", "odt", "epub", "md", "html"],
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
    // Inside a word ("lock" in "Unlock PDF") is a weaker hint than the start of one.
    else if (e.name.includes(t)) s = 4;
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
    edit: ["image-editor", "video-editor", "pdf-editor", "audio-editor", "sheet-editor", "doc-editor"], editor: ["image-editor", "video-editor", "pdf-editor", "audio-editor", "sheet-editor", "doc-editor"],
  };


  /* ---------------------------------------------------------- direction ("X to Y") */
  /* Format words people type, mapped to one canonical name. Groups (image, video, audio) stand for their members. */
  const FMT_ALIAS = {
    pdf: "pdf", png: "png", jpg: "jpg", jpeg: "jpg", jpe: "jpg", webp: "webp", gif: "gif", bmp: "bmp", ico: "ico", icon: "ico", svg: "svg",
    avif: "avif", tif: "tiff", tiff: "tiff", heic: "heic", heif: "heic",
    doc: "docx", docx: "docx", word: "docx", ppt: "pptx", pptx: "pptx", powerpoint: "pptx", xls: "xlsx", xlsx: "xlsx", excel: "xlsx",
    md: "md", markdown: "md", html: "html", htm: "html", txt: "txt", text: "txt", rtf: "rtf", epub: "epub", odt: "odt",
    csv: "csv", tsv: "tsv", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml",
    mp4: "mp4", mov: "mov", webm: "webm", mkv: "mkv", m4v: "mp4",
    mp3: "mp3", wav: "wav", flac: "flac", ogg: "ogg", m4a: "m4a", aac: "aac", opus: "opus",
    image: "image", images: "image", photo: "image", photos: "image", picture: "image", pictures: "image", pic: "image", pics: "image",
    video: "video", videos: "video", movie: "video", audio: "audio", music: "audio", song: "audio", sound: "audio",
  };
  const GROUP_OF = {
    image: ["image", "png", "jpg", "webp", "gif", "bmp", "ico", "avif", "tiff", "heic"],
    video: ["video", "mp4", "mov", "webm", "mkv"],
    audio: ["audio", "mp3", "wav", "flac", "ogg", "m4a", "aac", "opus"],
  };
  const KIND = {
    pdf: "pdf", docx: "doc", odt: "doc", rtf: "doc", html: "doc", md: "doc", txt: "doc", epub: "doc", pptx: "slides",
    xlsx: "sheet", csv: "sheet", tsv: "sheet", json: "data", yaml: "data", toml: "data", xml: "data",
    png: "image", jpg: "image", webp: "image", avif: "image", gif: "image", svg: "image", tiff: "image", bmp: "image", ico: "image", heic: "image", image: "image",
    mp3: "audio", wav: "audio", flac: "audio", ogg: "audio", m4a: "audio", aac: "audio", opus: "audio", audio: "audio",
    mp4: "video", mov: "video", webm: "video", mkv: "video", video: "video",
  };
  const RASTER_OUT = ["png", "jpg", "webp", "svg"];
  /* Can "Convert anything" go from a to b? Mirrors POLICY in site/convert.js. */
  function convertAnyCan(a, b) {
    const ka = KIND[a];
    const kb = KIND[b];
    if (!ka || !kb || a === b) return false;
    if (ka === "pdf") return kb === "doc" || RASTER_OUT.includes(b);
    if (ka === "doc") return kb === "doc" || b === "pdf" || RASTER_OUT.includes(b);
    if (ka === "slides") return b === "pdf" || b === "svg" || b === "png" || b === "jpg";
    if (ka === "sheet") return kb === "sheet" || kb === "data" || b === "pdf" || b === "html" || b === "md";
    if (ka === "data") return kb === "sheet" || kb === "data";
    if (ka === "image") return kb === "image" || b === "pdf" || (a === "gif" && kb === "video");
    if (ka === "audio") return kb === "audio";
    if (ka === "video") return kb === "video" || b === "gif" || b === "png" || b === "jpg" || kb === "audio";
    return false;
  }
  const VIDEO_FMT = ["mp4", "mov", "webm", "mkv", "video"];
  const AUDIO_FMT = ["mp3", "wav", "flac", "ogg", "m4a", "aac", "opus", "audio"];
  const RASTER_FMT = ["png", "jpg", "webp", "bmp", "ico", "image"];
  /* What each tool turns into what: [from list, to list, weight]. A group word on the query side matches any member. */
  const ROUTES = {
    "image-convert": [[RASTER_FMT.concat(["gif"]), RASTER_FMT, 280]],
    "apple-heic": [[["heic"], ["jpg", "png", "webp"], 300]],
    "images-to-pdf": [[["png", "jpg", "webp", "image", "bmp"], ["pdf"], 300]],
    "pdf-to-word": [[["pdf"], ["docx"], 300]],
    "pdf-extract-text": [[["pdf"], ["txt"], 300]],
    "pdf-to-svg": [[["pdf"], ["svg"], 300]],
    "text-to-pdf": [[["txt", "md"], ["pdf"], 280]],
    "md-to-pdf": [[["md"], ["pdf"], 300]],
    "docx-to-pdf": [[["docx"], ["pdf"], 300]],
    "docx-to-md": [[["docx"], ["md"], 300]],
    "pptx-to-pdf": [[["pptx"], ["pdf"], 300]],
    "md-preview": [[["md"], ["html"], 300]],
    "html-to-md": [[["html"], ["md"], 300]],
    "html-to-text": [[["html"], ["txt"], 300]],
    "csv-to-json": [[["csv"], ["json"], 300]],
    "json-to-csv": [[["json"], ["csv"], 300]],
    "json-yaml": [[["json"], ["yaml"], 300], [["yaml"], ["json"], 300]],
    "json-toml": [[["json"], ["toml"], 300], [["toml"], ["json"], 300]],
    "xlsx-to-csv": [[["xlsx"], ["csv"], 300]],
    "svg-to-png": [[["svg"], ["png"], 300]],
    "img-to-svg": [[["png", "jpg", "webp", "image", "bmp"], ["svg"], 300]],
    "video-to-gif": [[VIDEO_FMT, ["gif"], 300]],
    "gif-to-video": [[["gif"], ["mp4", "webm", "video"], 300]],
    "video-convert": [[["mp4", "mov", "webm", "mkv", "video"], ["mp4", "mov", "webm", "mkv", "video"], 280]],
    "video-extract-audio": [[VIDEO_FMT, AUDIO_FMT, 290]],
    "audio-convert": [[AUDIO_FMT, AUDIO_FMT, 280]],
    "video-thumbnail": [[VIDEO_FMT, ["png", "jpg"], 150]],
    "apple-ocr-doc": [[["png", "jpg", "image"], ["docx", "md", "txt"], 200]],
    "apple-ocr-pdf": [[["pdf"], ["pdf"], 0]],
  };
  const expand = (f) => GROUP_OF[f] || [f];
  const overlap = (list, f) => expand(f).some((x) => list.includes(x)) || list.includes(f);

  const dist1 = (a, b) => {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    if (a.length === b.length) {
      let d = [];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i);
      if (d.length === 1) return true;
      return d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]];
    }
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
    return false;
  };
  const fmtOf = (t, fuzzy) => {
    if (FMT_ALIAS[t]) return FMT_ALIAS[t];
    if (!fuzzy || t.length < 3 || t.length > 5) return null;
    const hit = new Set();
    for (const k of Object.keys(FMT_ALIAS)) if (k.length >= 3 && k.length <= 5 && dist1(t, k)) hit.add(FMT_ALIAS[k]);
    return hit.size === 1 ? [...hit][0] : null;
  };

  /* Words that only say "convert" (any language people type) or are filler around a conversion request. */
  const CONVERT_WORDS = new Set(["convert", "converter", "converting", "conversion", "convertir", "convertire", "konvertieren", "umwandeln", "converti", "change", "turn", "make", "save", "export", "transform", "can", "you", "please", "online", "free", "file", "files", "my", "the", "a", "an", "how", "do", "i", "want", "need", "this", "format", "into", "as", "para", "de", "en", "zu", "nach"]);
  const TO_WORDS = new Set(["to", "2", "into", "a", "en", "zu", "nach", "para", "as"]);
  /* Parse "jpg to png", "convert pdf to word online", "png2jpg", "mp4 → gif": [from, to] or null. */
  function parseDirection(q) {
    const s = q.replace(/(?:→|->|=>|>)+/g, " to ").replace(/\b([a-z0-9]{2,5})2([a-z0-9]{2,5})\b/g, (m, a, b) => (FMT_ALIAS[a] && FMT_ALIAS[b] ? `${a} to ${b}` : m));
    const w = words(s);
    const i = w.findIndex((t, k) => k > 0 && TO_WORDS.has(t) && w.slice(0, k).some((x) => !CONVERT_WORDS.has(x) || x === "a"));
    if (i < 0) return null;
    const left = w.slice(0, i).filter((t) => !CONVERT_WORDS.has(t));
    const right = w.slice(i + 1).filter((t) => !CONVERT_WORDS.has(t) || FMT_ALIAS[t]);
    if (left.length !== 1 || right.length !== 1) return null;
    const a = fmtOf(left[0], false) || fmtOf(left[0], true);
    const b = fmtOf(right[0], false) || fmtOf(right[0], true);
    if (!a || !b || (a === b && !GROUP_OF[a])) return null;
    return [a, b];
  }

  function directionSearch(from, to, tools) {
    const byId = new Map(tools.map((t) => [t.id, t]));
    const out = [];
    const put = (id, score) => { const tool = byId.get(id); if (tool && !out.some((r) => r.tool === tool)) out.push({ tool, score, matched: 1, hits: [] }); };
    let direct = 0;
    for (const [id, routes] of Object.entries(ROUTES)) {
      let best = 0;
      for (const [f, t, w] of routes) if (w && overlap(f, from) && overlap(t, to)) best = Math.max(best, w);
      if (best && byId.has(id)) { put(id, best); direct++; }
    }
    // The converter that does any pair: first when nothing is made for this pair, a fallback otherwise.
    const any = expand(from).some((a) => expand(to).some((b) => convertAnyCan(a, b)));
    if (any) put("convert-any", direct ? 60 : 200);
    // The reverse tool is related, but only after the right direction.
    for (const [id, routes] of Object.entries(ROUTES)) {
      if (out.some((r) => r.tool.id === id)) continue;
      for (const [f, t, w] of routes) if (w >= 280 && overlap(f, to) && overlap(t, from) && !(from === to)) { put(id, 40); break; }
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }

  /* Intent phrases: what people type that names a job, not a format. Matched on the normalised query; ids are best first.
   * strict: show only these (and tools that score at least as well on plain matching), no filler. */
  const PHRASES = [
    [/\b(crop|rotate|flip|mirror|resize|reverse|zoom|speed up|slow down|add text|add music|caption|subtitle|stabili[sz]e)\b.*\bvideos?\b|\bvideos?\b.*\b(crop|rotate|flip|resize|reverse|speed)\b/, ["video-editor", "video-trim"], true],
    [/\b(reduce|shrink|decrease|lower|make|cut|compress)\b.*\b(file )?size\b|\bmake (it |this )?smaller\b|\bcompress (a |my )?files?\b/, ["pdf-compress", "image-compress", "video-compress", "zip-create"], true],
    [/\b(scan|read|decode)\b.*\b(qr|barcode)\b|\bqr (code )?(scanner|reader)\b/, ["qr-code"], true],
    [/\b(blur|hide|censor|pixelate|anonymi[sz]e)\b.*\b(face|faces|plate|license|licence)\b|\bblur\b.*\b(image|photo|picture)\b/, ["image-editor", "image-pixelate"], true],
    [/\bremove\b.*\b(pdf )?password\b.*\bpdf\b|\bremove\b.*\bpdf\b.*\bpassword\b|\bunlock\b.*\bpdf\b|\bpdf\b.*\b(unlock|decrypt)\b|\bremove (the )?(pdf )?password\b/, ["pdf-unlock"], true],
    [/\b(password|lock|encrypt|secure)\b.*\bpdf\b|\bpdf\b.*\b(password|lock|encrypt)\b/, ["pdf-protect", "pdf-unlock"], true],
    [/\b(remove|delete|erase|cut out|transparent)\b.*\b(background|bg)\b|\b(background|bg)\b.*\b(remover|removal|remove)\b/, ["apple-lift", "image-bg-remove"], true],
    [/\b(sign|signature|esign|e sign|fill)\b.*\b(pdf|document|form)\b|\bpdf\b.*\b(sign|signature)\b/, ["pdf-editor"], true],
    [/\b(merge|combine|join|append|unite)\b.*\bpdfs?\b|\bpdfs?\b.*\b(merge|combine|join)\b/, ["pdf-merge", "pdf-editor"], true],
    [/\b(delete|remove|reorder|rearrange|organi[sz]e|move)\b.*\bpages?\b/, ["pdf-editor", "pdf-split"], true],
    [/\b(extract|save|get|pull)\b.*\b(images?|photos?|pictures?)\b.*\bpdfs?\b|\b(images?|photos?|pictures?) (inside|in|out of) (a |my )?pdfs?\b/, ["pdf-images", "convert-any"], true],
    [/\b(split|separate|extract pages|divide)\b.*\bpdfs?\b|\bpdfs?\b.*\b(split|separate)\b|\bextract pages\b/, ["pdf-split", "pdf-editor"], true],
    [/\b(merge|combine|join)\b.*\b(videos?|clips)\b/, ["video-editor"], true],
    [/\b(merge|combine|join)\b.*\b(audio|songs?|mp3s?)\b/, ["audio-editor"], true],
    [/\b(remove|delete|strip|clean)\b.*\b(exif|gps|metadata)\b.*\b(photos?|images?|pictures?|jpe?g)\b|\b(photos?|images?|pictures?)\b.*\b(exif|metadata)\b|\bexif\b/, ["strip-exif"], true],
    [/^ocr$|\bscan(ned)?\b.*\bpdf\b.*\b(searchable|ocr)\b|\bsearchable pdf\b/, ["apple-ocr-pdf", "apple-ocr-doc"], false],
    [/\b(image|photo|picture|screenshot|scan|jpg|png)\b.*\b(text|ocr)\b|\bocr\b|\b(extract|read|get) text from (an? )?(image|photo|picture|screenshot|scan)\b/, ["apple-ocr-doc", "apple-ocr-pdf"], false],
    [/\b(video|mp4|mov)\b.*\bmp3\b|\bextract audio\b|\baudio from (a )?video\b/, ["video-extract-audio"], true],
    [/\b(cut|trim|clip|shorten)\b.*\b(mp3|audio|song|music|ringtone|wav|m4a)\b|\b(mp3|audio) (cutter|trimmer)\b/, ["audio-trim", "audio-editor"], true],
    [/\b(cut|trim|clip|shorten)\b.*\b(videos?|mp4|mov|clips?)\b|\bvideo (cutter|trimmer)\b/, ["video-trim", "video-editor"], true],
    [/\bmake (a )?gif\b|\bgif (maker|creator)\b|\bcreate (a )?gif\b/, ["video-to-gif", "gif-to-video"], true],
    [/\b(zip|compress|archive)\b.*\b(folder|files)\b|\bcreate (a )?zip\b/, ["zip-create"], false],
    [/\b(unzip|extract|open|unpack)\b.*\b(zip|rar|archive)\b|\bunzip\b/, ["zip-extract", "7z-extract"], true],
  ];

  /* Typos and other words for what people mean; applied to each query word. */
  const WORD_FIX = {
    comprimir: "compress", komprimieren: "compress", comprimere: "compress", compres: "compress", compresss: "compress", compressor: "compress", compressing: "compress",
    unir: "merge", fusionner: "merge", zusammenfuegen: "merge", dividir: "split", teilen: "split", girar: "rotate", rotar: "rotate",
    resise: "resize", rezise: "resize", reszie: "resize", resizing: "resize", cropping: "crop", merging: "merge", splitting: "split", rotating: "rotate",
    unzip: "unzip", mergr: "merge", splt: "split",
  };

  /* Verbs people use for the same job. A synonym scores like a tag prefix (5), below any direct hit, so
   * "merge" still puts Merge PDFs first but also finds Images to PDF ("combine") and the editors ("join"). */
  const ALIKE = {
    merge: ["combine", "join", "concat", "append"], combine: ["merge", "join"], join: ["merge", "combine", "concat"],
    concat: ["merge", "join"], concatenate: ["merge", "join"], append: ["merge", "join"], glue: ["merge", "join"], stitch: ["merge", "join"],
    shrink: ["compress", "reduce"], reduce: ["compress"], smaller: ["compress"], squeeze: ["compress"],
    delete: ["remove", "strip"], erase: ["remove", "strip"], remove: ["strip", "delete"],
    mirror: ["flip"], flip: ["mirror"], turn: ["rotate"], cut: ["trim", "crop", "split"], separate: ["split"],
    enlarge: ["resize", "upscale"], scale: ["resize"], shorten: ["trim"], lock: ["protect", "password", "encrypt"],
  };

  /* "pdfs" -> "pdf", "images" -> "image": drop a plural s when the singular is a word we know or the word is long. */
  const singular = (t) => (t.length > 3 && t.endsWith("s") && !/(ss|us|is)$/.test(t) && !BEST[t] ? t.slice(0, -1) : t);

  function search(query, opts) {
    const o = opts || {};
    const tools = o.tools || window.OXI_TOOLS || [];
    const q = norm(query).trim();
    if (!q) return [];
    // "mp4 to gif": the tool that converts X to Y wins; the reverse follows; nothing unrelated pads the list.
    const dir = parseDirection(q);
    if (dir) {
      const hit = directionSearch(dir[0], dir[1], tools);
      if (hit.length) return hit.map((r) => Object.assign(r, { hits: hitsIn(r.tool.name, words(q)) }));
    }
    const fixed = words(q).map((t) => WORD_FIX[t] || singular(t));
    const qn = fixed.join(" ");
    const all = fixed;
    const tokens = all.filter((t) => !STOP.has(t));
    const req = tokens.length ? tokens : all;
    const recent = o.recent || [];
    // Named jobs ("crop video", "reduce file size", "remove pdf password").
    let phrase = null;
    for (const [re, ids, strict] of PHRASES) if (re.test(qn)) { phrase = { ids, strict }; break; }
    // Broad words ("pdf", "jpg to png"): lift their best answers when every word has a list.
    const lifts = phrase ? [phrase.ids] : req.every((t) => BEST[t]) ? req.map((t) => BEST[t]) : null;
    const out = [];
    for (const tool of tools) {
      const e = entry(tool);
      let matched = 0;
      let inName = 0;
      let score = 0;
      let maxS = 0;
      for (const t of req) {
        let s = scoreToken(e, t);
        if (s < 5 && ALIKE[t]) for (const a of ALIKE[t]) s = Math.max(s, Math.min(5, scoreToken(e, a)));
        if (s) { matched++; score += s; maxS = Math.max(maxS, s); }
        if (s >= 8) inName++;
      }
      const lifted = lifts ? Math.max(0, ...lifts.map((list) => { const i = list.indexOf(tool.id); return i >= 0 ? (phrase ? 120 : 60) - i * 6 : 0; })) : 0;
      if (!matched && !(phrase && lifted)) continue;
      if (phrase && lifted && !matched) matched = req.length;
      // "pdf to word" should favour "PDF to Word", but the "to" alone must not lift every
      // "X to Y" tool over a better match for "jpg to png" (Convert image).
      if (inName === req.length) for (const t of all) if (STOP.has(t) && e.nameWords.includes(t)) score += 2;
      if (e.name === qn) score += 40;
      else if (e.name.startsWith(qn)) score += 24;
      else if (e.name.includes(` ${qn}`)) score += 16; // at a word start: "lock pdf" is not in "Unlock PDF"
      if (tool.popular) score += 1.5;
      // The best rank across the words, not the sum: "heic to jpg" must not prefer Convert image (on both lists)
      // over HEIC to JPEG (first on one).
      score += lifted;
      const r = recent.indexOf(tool.id);
      if (r >= 0) score += 3 - r * 0.2;
      out.push({ tool, score, matched, lifted, weak: maxS <= 3 && !lifted, hits: hitsIn(tool.name, req) });
    }
    out.sort((a, b) => (b.matched - a.matched) || (b.score - a.score) || a.tool.name.localeCompare(b.tool.name));
    // A word found only in a description, or as scattered letters, is filler when anything matches by name or tag.
    if (out.some((r) => !r.weak)) for (let i = out.length - 1; i >= 0; i--) if (out[i].weak) out.splice(i, 1);
    if (phrase && phrase.strict) {
      const keep = out.filter((r) => r.lifted);
      if (keep.length) return keep.sort((a, b) => b.score - a.score);
    }
    // When some tools match every word, drop the ones that match only a few; keep a short, related tail.
    if (out.length && out[0].matched === req.length && req.length > 1) {
      const full = out.filter((r) => r.matched === req.length);
      const top = full[0].score;
      const tail = out.filter((r) => r.matched < req.length && r.score >= top * 0.5).slice(0, full.length >= 3 ? 0 : 3 - full.length);
      return full.concat(tail);
    }
    return out;
  }

  /* For a search with no match: the tools whose name or tags look most like what was typed (letter pairs shared),
   * so a garbled word still leads somewhere. close is false when nothing is alike; the popular tools come then. */
  const pairs = (w) => { const s = ` ${w} `; const out = new Set(); for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2)); return out; };
  const alike = (a, b) => { let n = 0; for (const p of a) if (b.has(p)) n++; return (2 * n) / (a.size + b.size); };
  function nearest(query, n = 4, tools = window.OXI_TOOLS || []) {
    const qs = words(norm(query)).filter((t) => t.length > 2).map(pairs);
    const scored = tools.map((tool) => {
      const ws = words(norm(`${tool.name} ${tool.tags || ""}`)).filter((w) => w.length > 2).map(pairs);
      return { tool, score: Math.max(0, ...qs.map((q) => Math.max(0, ...ws.map((w) => alike(q, w))))) };
    }).filter((r) => r.score >= 0.5).sort((a, b) => b.score - a.score || Number(Boolean(b.tool.popular)) - Number(Boolean(a.tool.popular)));
    if (scored.length) return { close: true, tools: scored.slice(0, n).map((r) => r.tool) };
    return { close: false, tools: tools.filter((t) => t.popular).slice(0, n) };
  }

  /* The target of a conversion query as Convert anything names formats (site/convert.js: "pdf to jpg" → "jpeg",
   * "to md" → "markdown"); null when there is none or it is a group word ("to image"). */
  const targetOf = (q) => {
    const d = parseDirection(String(q || ""));
    if (!d || GROUP_OF[d[1]]) return null;
    return { jpg: "jpeg", md: "markdown" }[d[1]] || d[1];
  };
  /** Does a file fit an input's accept list (".pdf,image/*")? */
  function acceptMatches(accept, file) {
    if (!accept) return true;
    const name = String(file.name || "").toLowerCase(), type = String(file.type || "").toLowerCase();
    return accept.toLowerCase().split(",").map((s) => s.trim()).filter(Boolean)
      .some((a) => (a.startsWith(".") ? name.endsWith(a) : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : type === a));
  }
  window.OXI_FORMATS = { GROUPS, SYNONYMS, extOf, groupsOfName, inputsOf, acceptsFile, acceptMatches, toolsForFile, search, hitsIn, words, norm, targetOf, nearest };
})();
