/* Oxibench · "Convert anything" (tool convert-any, kind convert:any).
 *
 * window.OXI_CONVERT = { targets(file), convert(file, format, opts?, onProgress?), open(file, format?) }
 *
 * targets() answers from the route table the engine build bakes into engine/manifest.json
 * (`modules[].routes`: for each format a module reads, the formats its planner reaches;
 * `~` marks a lossy route). No engine module is downloaded to answer. A few routes are not
 * planner conversions but tools (video containers, video to GIF or a still, GIF to MOV/MKV):
 * they are listed in SPECIAL below. POLICY keeps the planner's odd-but-reachable routes
 * (a spreadsheet to MP4 through a rendered page) out of the list, and DROPPED lists the
 * pairs the matrix test (scripts/test-convert.mjs) found broken, with the reason.
 *
 * The UI follows DESIGN.md section 3. It uses ctx.input / options / output / action when
 * the shell provides them and falls back to ctx.panel plus its own elements otherwise.
 * Vanilla JS, no innerHTML.
 */
"use strict";

(function () {
  const SCRIPT_SRC = document.currentScript ? document.currentScript.src : null;
  /* ------------------------------------------------------------ formats */
  // id: [label, display group, kind (decides which targets make sense)]
  const F = {
    pdf: ["PDF", "Documents", "pdf"],
    docx: ["Word (DOCX)", "Documents", "doc"],
    odt: ["OpenDocument text (ODT)", "Documents", "doc"],
    rtf: ["Rich text (RTF)", "Documents", "doc"],
    html: ["Web page (HTML)", "Documents", "doc"],
    markdown: ["Markdown", "Documents", "doc"],
    txt: ["Plain text", "Documents", "doc"],
    epub: ["E-book (EPUB)", "Documents", "doc"],
    doc: ["Word 97-2003 (DOC)", "Documents", "doc"],
    typst: ["Typst source", "Documents", "doc"],
    pptx: ["PowerPoint (PPTX)", "Documents", "slides"],
    odp: ["OpenDocument slides (ODP)", "Documents", "slides"],
    png: ["PNG", "Images", "image"],
    jpeg: ["JPEG", "Images", "image"],
    webp: ["WebP", "Images", "image"],
    avif: ["AVIF", "Images", "image"],
    gif: ["GIF", "Images", "image"],
    svg: ["SVG (vector)", "Images", "image"],
    tiff: ["TIFF", "Images", "image"],
    bmp: ["BMP", "Images", "image"],
    ico: ["Icon (ICO)", "Images", "image"],
    qoi: ["QOI", "Images", "image"],
    heic: ["HEIC", "Images", "image"],
    psd: ["Photoshop (PSD)", "Images", "image"],
    tga: ["TGA (Targa)", "Images", "image"],
    pnm: ["Netpbm (PPM, PGM, PBM)", "Images", "image"],
    wav: ["WAV", "Audio", "audio"],
    flac: ["FLAC", "Audio", "audio"],
    ogg: ["Ogg Vorbis", "Audio", "audio"],
    opus: ["Opus", "Audio", "audio"],
    mp3: ["MP3", "Audio", "audio"],
    aac: ["AAC", "Audio", "audio"],
    m4a: ["M4A", "Audio", "audio"],
    "audio-track": ["Audio track", "Audio", "audio"],
    mp4: ["MP4", "Video", "video"],
    mov: ["MOV", "Video", "video"],
    mkv: ["MKV", "Video", "video"],
    webm: ["WebM", "Video", "video"],
    csv: ["CSV", "Spreadsheets & data", "sheet"],
    tsv: ["TSV", "Spreadsheets & data", "sheet"],
    xlsx: ["Excel (XLSX)", "Spreadsheets & data", "sheet"],
    ods: ["OpenDocument sheet (ODS)", "Spreadsheets & data", "sheet"],
    xls: ["Excel 97-2003 (XLS)", "Spreadsheets & data", "sheet"],
    parquet: ["Parquet", "Spreadsheets & data", "sheet"],
    json: ["JSON", "Spreadsheets & data", "data"],
    ndjson: ["NDJSON (JSON lines)", "Spreadsheets & data", "data"],
    yaml: ["YAML", "Spreadsheets & data", "data"],
    toml: ["TOML", "Spreadsheets & data", "data"],
    xml: ["XML", "Spreadsheets & data", "data"],
    zip: ["ZIP", "Archives", "archive"],
    "7z": ["7z", "Archives", "archive"],
    tar: ["TAR", "Archives", "archive"],
    tgz: ["TAR.GZ", "Archives", "archive"],
    tbz2: ["TAR.BZ2", "Archives", "archive"],
    txz: ["TAR.XZ", "Archives", "archive"],
    tzst: ["TAR.ZST", "Archives", "archive"],
    gz: ["GZIP (one file)", "Archives", "compressed"],
    bz2: ["BZIP2 (one file)", "Archives", "compressed"],
    xz: ["XZ (one file)", "Archives", "compressed"],
    zstd: ["Zstandard (one file)", "Archives", "compressed"],
    ttf: ["TrueType (TTF)", "Fonts", "font"],
    otf: ["OpenType (OTF)", "Fonts", "font"],
    woff: ["WOFF", "Fonts", "font"],
    woff2: ["WOFF2", "Fonts", "font"],
  };
  const GROUPS = ["Documents", "Images", "Audio", "Video", "Spreadsheets & data", "Archives", "Fonts"];
  const EXT = { jpeg: "jpg", markdown: "md", typst: "typ", tgz: "tar.gz", tbz2: "tar.bz2", txz: "tar.xz", tzst: "tar.zst", zstd: "zst", "audio-track": "m4a" };
  const MIME = {
    pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    odt: "application/vnd.oasis.opendocument.text", rtf: "application/rtf", html: "text/html", markdown: "text/markdown",
    txt: "text/plain", epub: "application/epub+zip", typst: "text/plain", doc: "application/msword",
    psd: "image/vnd.adobe.photoshop", tga: "image/x-tga", pnm: "image/x-portable-anymap", xls: "application/vnd.ms-excel",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", odp: "application/vnd.oasis.opendocument.presentation",
    png: "image/png", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", gif: "image/gif", svg: "image/svg+xml",
    tiff: "image/tiff", bmp: "image/bmp", ico: "image/x-icon", qoi: "image/qoi", heic: "image/heic",
    wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", aac: "audio/aac", m4a: "audio/mp4",
    mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm",
    csv: "text/csv", tsv: "text/tab-separated-values", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ods: "application/vnd.oasis.opendocument.spreadsheet", parquet: "application/vnd.apache.parquet",
    json: "application/json", ndjson: "application/x-ndjson", yaml: "application/yaml", toml: "application/toml", xml: "application/xml",
    zip: "application/zip", "7z": "application/x-7z-compressed", tar: "application/x-tar", tgz: "application/gzip",
    tbz2: "application/x-bzip2", txz: "application/x-xz", tzst: "application/zstd", gz: "application/gzip",
    bz2: "application/x-bzip2", xz: "application/x-xz", zstd: "application/zstd",
    ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  };
  const RASTER = new Set(["png", "jpeg", "webp", "avif", "gif", "tiff", "bmp", "ico", "qoi"]);
  const PAGED = new Set(["pdf", "doc", "slides", "sheet"]);
  const VIDEO = ["mp4", "mov", "mkv", "webm"];

  /** Which target kinds make sense for a source kind. The planner reaches more (a CSV to
   *  MP4 through a rendered page); those are not useful and are not offered. */
  const POLICY = {
    pdf: (t) => ["doc"].includes(kindOf(t)) || ["png", "jpeg", "webp", "svg"].includes(t),
    doc: (t) => ["doc", "pdf"].includes(kindOf(t)) || ["png", "jpeg", "webp", "svg"].includes(t),
    slides: (t) => ["pdf", "svg", "png", "jpeg", "webp"].includes(t),
    // A workbook as pictures of its printed pages (PNG, JPEG, SVG), like a document; not Parquet (data, not a sheet to look at).
    sheet: (t, from) => ["sheet", "data"].includes(kindOf(t)) || ["pdf", "html", "markdown"].includes(t) || (from !== "parquet" && ["png", "jpeg", "svg"].includes(t)),
    data: (t) => ["sheet", "data"].includes(kindOf(t)),
    image: (t, from) => kindOf(t) === "image" || t === "pdf" || (from === "gif" && kindOf(t) === "video"),
    audio: (t) => kindOf(t) === "audio",
    archive: (t) => kindOf(t) === "archive",
    compressed: (t) => kindOf(t) === "archive" || kindOf(t) === "compressed",
    font: (t) => kindOf(t) === "font",
    video: () => false, // SPECIAL only
  };
  /** Pairs the matrix test found broken, with why. Keyed "from>to"; "*>to" or "from>*" match any. */
  const DROPPED = {
    "*>age": "encryption needs a password: use the Encrypt tool",
  };
  const dropReason = (from, to) => DROPPED[`${from}>${to}`] || DROPPED[`*>${to}`] || DROPPED[`${from}>*`] || null;
  function kindOf(id) { return (F[id] || [])[2] || "other"; }
  function labelOf(id) { return (F[id] || [id.toUpperCase()])[0]; }

  /* Routes that are tools, not planner conversions. */
  const SPECIAL = [];
  for (const from of VIDEO) {
    for (const to of VIDEO) if (to !== from) SPECIAL.push({ from, to, lossy: false, tools: ["video.remux"], note: "copies the streams, no re-encoding" });
    SPECIAL.push({ from, to: "gif", lossy: true, tools: ["video.to-gif"], note: "480 px wide, 15 fps" });
    SPECIAL.push({ from, to: "png", lossy: true, tools: ["video.thumbnail", "image.encode.png"], note: "one frame" });
    SPECIAL.push({ from, to: "jpeg", lossy: true, tools: ["video.thumbnail", "image.encode.jpeg"], note: "one frame" });
    SPECIAL.push({ from, to: "audio-track", lossy: false, tools: ["video.extract-audio"], note: "M4A or Opus, as recorded" });
  }
  for (const to of ["mov", "mkv"]) SPECIAL.push({ from: "gif", to, lossy: true, tools: ["video.from-gif"] });

  /* ------------------------------------------------------------ engine access */
  const bridge = () => window.OXI_WASM_BRIDGE || null;
  let tableP = null;
  /** {manifest, routes: Map(from -> Map(to -> {lossy, modules: [module...]})) } */
  function table() {
    if (!tableP) {
      tableP = (async () => {
        const b = bridge();
        if (!b) throw codeErr("E-SITE-ENGINE", "The engine bridge did not load.");
        const manifest = await b.loadManifest();
        const routes = new Map();
        const ranked = [...manifest.modules].sort((a, c) => rank(a) - rank(c) || wire(a) - wire(c));
        const put = (from, to, lossy, mod) => {
          if (!routes.has(from)) routes.set(from, new Map());
          const m = routes.get(from);
          if (!m.has(to)) m.set(to, { lossy, modules: [] });
          const r = m.get(to);
          r.lossy = r.lossy && lossy; // lossy only if every module's route is
          if (mod && !r.modules.includes(mod)) r.modules.push(mod);
        };
        for (const mod of ranked) {
          for (const [from, list] of Object.entries(mod.routes || {})) {
            for (const raw of list) {
              const to = raw.replace(/^~/, "");
              put(from, to, raw.startsWith("~"), mod);
            }
          }
        }
        for (const s of SPECIAL) {
          for (const mod of ranked) if (s.tools.every((t) => (mod.tools || []).includes(t))) put(s.from, s.to, s.lossy, mod);
        }
        return { manifest, routes, ranked };
      })();
      tableP.catch(() => { tableP = null; });
    }
    return tableP;
  }
  function rank(m) { return m.name === "all" ? 2 : m.secondary ? 1 : 0; }
  function wire(m) { return m.gzip_bytes || m.bytes || 0; }
  function codeErr(code, message, hint) { return Object.assign(new Error(message), { code, hint: hint || null }); }

  /* ------------------------------------------------------------ format detection */
  const MULTI = [[".tar.gz", "tgz"], [".tar.zst", "tzst"], [".tar.xz", "txz"], [".tar.bz2", "tbz2"]];
  function formatFromName(manifest, name) {
    const n = String(name || "").toLowerCase();
    for (const [ext, f] of MULTI) if (n.endsWith(ext)) return f;
    const dot = n.lastIndexOf(".");
    if (dot < 0) return null;
    const ext = n.slice(dot + 1);
    for (const [f, exts] of Object.entries(manifest.formats || {})) if (exts.includes(ext)) return f;
    return null;
  }
  const ascii = (b, at, s) => s.split("").every((c, i) => b[at + i] === c.charCodeAt(0));
  /** Magic bytes for files whose name says nothing (or lies about a common type). */
  function sniff(b) {
    if (b.length < 4) return null;
    if (ascii(b, 0, "%PDF")) return "pdf";
    if (b[0] === 0x89 && ascii(b, 1, "PNG")) return "png";
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
    if (ascii(b, 0, "GIF8")) return "gif";
    if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "webp";
    if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "wav";
    if (ascii(b, 0, "fLaC")) return "flac";
    if (ascii(b, 0, "OggS")) return ascii(b, 28, "OpusHead") ? "opus" : "ogg";
    if (ascii(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return "mp3";
    if (ascii(b, 4, "ftyp")) {
      const brand = String.fromCharCode(...b.subarray(8, 12));
      if (/^avi[fs]/.test(brand)) return "avif";
      if (/^(heic|heix|mif1|msf1)/.test(brand)) return "heic";
      if (/^qt/.test(brand)) return "mov";
      if (/^M4A/.test(brand)) return "m4a";
      return "mp4";
    }
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "mkv";
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return "7z";
    if (b[0] === 0x1f && b[1] === 0x8b) return "gz";
    if (ascii(b, 0, "BZh")) return "bz2";
    if (b[0] === 0xfd && ascii(b, 1, "7zXZ")) return "xz";
    if (b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd) return "zstd";
    if (ascii(b, 0, "PK")) return "zip";
    if (ascii(b, 0, "wOFF")) return "woff";
    if (ascii(b, 0, "wOF2")) return "woff2";
    if (ascii(b, 0, "OTTO")) return "otf";
    if (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) return "ttf";
    if (ascii(b, 0, "{\\rtf")) return "rtf";
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "ole2"; // Word, Excel, PowerPoint 97-2003
    if (ascii(b, 0, "8BPS") && b[4] === 0 && (b[5] === 1 || b[5] === 2)) return "psd";
    // Binary Netpbm (P4-P7) only: the text forms start like ordinary text ("P1 ...").
    if (b[0] === 0x50 && b[1] >= 0x34 && b[1] <= 0x37 && (b[2] === 0x0a || b[2] === 0x20 || b[2] === 0x0d || b[2] === 0x09)) return "pnm";
    if (b.length > 262 && ascii(b, 257, "ustar")) return "tar";
    return null;
  }
  /** Containers whose name is the only way to tell them apart (a DOCX is a ZIP). */
  const NAME_WINS = { ole2: ["doc", "xls", "ppt"], zip: ["docx", "pptx", "xlsx", "odt", "odp", "ods", "epub", "zip"], mp4: ["m4a", "mov", "mp4", "aac"], mkv: ["mkv", "webm"], gz: ["tgz", "gz"], bz2: ["tbz2", "bz2"], xz: ["txz", "xz"], zstd: ["tzst", "zstd"], ogg: ["ogg", "opus"], opus: ["ogg", "opus"] };
  /** Which Office 97-2003 program wrote a compound file: the stream names in its first directory sector. */
  async function ole2Kind(file, head) {
    try {
      if (head.length < 0x34) return null;
      const shift = head[0x1e] | (head[0x1f] << 8);
      if (shift !== 9 && shift !== 12) return null;
      const size = 1 << shift;
      const dir = (head[0x30] | (head[0x31] << 8) | (head[0x32] << 16) | (head[0x33] << 24)) >>> 0;
      if (dir >= 0xfffffffa) return null;
      const at = (dir + 1) * size;
      const sec = new Uint8Array(await file.slice(at, at + size).arrayBuffer());
      const names = [];
      for (let e = 0; e + 128 <= sec.length; e += 128) {
        const len = Math.min(64, sec[e + 64] | (sec[e + 65] << 8));
        let n = "";
        for (let i = 0; i + 1 < len - 1; i += 2) n += String.fromCharCode(sec[e + i] | (sec[e + i + 1] << 8));
        names.push(n);
      }
      if (names.includes("WordDocument")) return "doc";
      if (names.includes("Workbook") || names.includes("Book")) return "xls";
      if (names.includes("PowerPoint Document")) return "ppt";
    } catch { /* unreadable: the name decides */ }
    return null;
  }
  async function detect(file, manifest) {
    const byName = formatFromName(manifest, file && file.name);
    let head = null;
    try { head = new Uint8Array(await file.slice(0, 300).arrayBuffer()); } catch { /* unreadable */ }
    let byBytes = head ? sniff(head) : null;
    if (byBytes === "ole2") byBytes = (await ole2Kind(file, head)) || (["doc", "xls", "ppt"].includes(byName) ? byName : null);
    if (!byBytes) return byName;
    if (!byName) return byBytes;
    if (byName === byBytes) return byName;
    if ((NAME_WINS[byBytes] || []).includes(byName)) return byName;
    // Text formats have no magic; a binary signature beats a wrong extension.
    return byBytes;
  }

  /* ------------------------------------------------------------ content facts
   * What decides whether a target works for this particular file, found cheaply in its
   * bytes: the video and audio codecs (a container change copies them, so WebM cannot take
   * H.264, MOV cannot take VP9, and HEVC cannot be decoded into a GIF or a still) and a
   * font's outlines (TrueType outlines cannot become OTF/CFF, nor CFF become TTF). */
  const CODEC_MARKS = [
    ["v", "h264", ["avc1", "avc3", "V_MPEG4/ISO/AVC"]], ["v", "hevc", ["hvc1", "hev1", "V_MPEGH/ISO/HEVC"]],
    ["v", "vp9", ["vp09", "V_VP9"]], ["v", "vp8", ["vp08", "V_VP8"]], ["v", "av1", ["av01", "V_AV1"]],
    ["a", "aac", ["mp4a", "A_AAC"]], ["a", "opus", ["Opus", "A_OPUS"]], ["a", "vorbis", ["A_VORBIS"]],
    ["a", "mp3", ["A_MPEG/L3"]], ["a", "pcm", ["lpcm", "sowt", "twos", "A_PCM"]], ["a", "flac", ["fLaC", "A_FLAC"]],
  ];
  function findAscii(b, s) {
    const c0 = s.charCodeAt(0);
    outer: for (let i = b.indexOf(c0); i >= 0 && i <= b.length - s.length; i = b.indexOf(c0, i + 1)) {
      for (let j = 1; j < s.length; j++) if (b[i + j] !== s.charCodeAt(j)) continue outer;
      return true;
    }
    return false;
  }
  async function facts(file, from) {
    const out = {};
    try {
      if (kindOf(from) === "video") {
        // Sample descriptions sit in the moov box (start or end of an MP4) or the
        // Tracks element near the start of a Matroska file.
        const n = 1 << 20;
        const parts = [file.slice(0, n)];
        if (file.size > n) parts.push(file.slice(Math.max(n, file.size - n)));
        const bufs = await Promise.all(parts.map(async (p) => new Uint8Array(await p.arrayBuffer())));
        for (const [kind, codec, marks] of CODEC_MARKS) {
          const key = kind === "v" ? "vcodec" : "acodec";
          if (out[key]) continue;
          if (marks.some((m) => bufs.some((b) => findAscii(b, m)))) out[key] = codec;
        }
      } else if (kindOf(from) === "font") {
        const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
        // sfnt version at 0; WOFF and WOFF2 keep the flavor at 4.
        const at = from === "woff" || from === "woff2" ? 4 : 0;
        out.cff = b[at] === 0x4f && b[at + 1] === 0x54 && b[at + 2] === 0x54 && b[at + 3] === 0x4f; // "OTTO"
      }
    } catch { /* unreadable: no filtering */ }
    return out;
  }
  const DECODABLE = new Set(["h264", "vp8", "vp9", "av1"]);
  const HOLDS = {
    webm: { v: ["vp8", "vp9", "av1"], a: ["opus", "vorbis"] },
    mov: { v: ["h264", "hevc", "av1"], a: ["aac", "opus", "pcm", "mp3"] },
    mp4: { v: ["h264", "hevc", "av1", "vp9"], a: ["aac", "opus", "mp3", "flac"] },
  };
  /** Why this file cannot become `to`, or null. */
  function factReason(from, to, f) {
    if (!f) return null;
    if (kindOf(from) === "font") {
      if (to === "otf" && f.cff === false) return "the font has TrueType outlines; OTF needs CFF outlines";
      if (to === "ttf" && f.cff === true) return "the font has CFF outlines; TTF needs TrueType outlines";
    }
    if (kindOf(from) === "video") {
      const h = HOLDS[to];
      if (h && f.vcodec && !h.v.includes(f.vcodec)) return `${to.toUpperCase()} cannot hold ${f.vcodec.toUpperCase()} video (no re-encoding here)`;
      if (h && f.acodec && !h.a.includes(f.acodec)) return `${to.toUpperCase()} cannot hold ${f.acodec.toUpperCase()} audio (no re-encoding here)`;
      if (["gif", "png", "jpeg"].includes(to) && f.vcodec && !DECODABLE.has(f.vcodec)) return `${f.vcodec.toUpperCase()} video cannot be decoded in the browser`;
      if (to === "audio-track" && !f.acodec) return "no audio track found";
    }
    return null;
  }

  /* ------------------------------------------------------------ public: targets */
  /** Targets for a source format: [{format, ext, label, group, lossy, module, sizeMB, note}]. */
  function targetsFor(t, from, f, baseOnly) {
    // HEIC has no engine decoder: the browser decodes it to PNG first (editors/heic-decode.js), so it can
    // become whatever a PNG can.
    if (from === "heic") {
      return targetsFor(t, "png", f).concat(F.png && t.routes.get("png") ? [{ format: "png", ext: "png", label: labelOf("png"), group: F.png[1], lossy: false, module: null, sizeMB: 0, note: null }] : [])
        .filter((x) => x.format !== "heic")
        .map((x) => ({ ...x, lossy: true, note: x.note || "decoded by this browser" }))
        .sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || order(a.format) - order(b.format));
    }
    const m = t.routes.get(from);
    if (!m) return [];
    // A video's sound as MP3, WAV, FLAC, Ogg or Opus: the sound track is extracted as it is
    // (video module), then converted like any audio file (audio module).
    if (kindOf(from) === "video" && !baseOnly) {
      const base = targetsFor(t, from, f, true);
      const track = f && f.acodec === "opus" ? "opus" : f && f.acodec === "vorbis" ? "ogg" : "m4a";
      // No sound track found (factReason drops "audio-track"): nothing to offer.
      if (!base.some((x) => x.format === "audio-track")) return base;
      const audio = targetsFor(t, track, null)
        .filter((x) => kindOf(x.format) === "audio" && x.format !== "audio-track" && !base.some((b) => b.format === x.format))
        .map((x) => ({ ...x, note: "the sound only" }));
      if (track !== "m4a" && !audio.some((x) => x.format === track) && F[track]) {
        audio.push({ format: track, ext: EXT[track] || track, label: labelOf(track), group: F[track][1], lossy: false, module: null, sizeMB: 0, note: "the sound only, as recorded" });
      }
      return base.concat(audio).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || order(a.format) - order(b.format));
    }
    const policy = POLICY[kindOf(from)];
    const out = [];
    for (const [to, r] of m) {
      if (to === from || !F[to] || dropReason(from, to) || factReason(from, to, f)) continue;
      if (!(SPECIAL.some((s) => s.from === from && s.to === to) || (policy && policy(to, from)))) continue;
      const mod = r.modules[0];
      if (!mod) continue;
      const special = SPECIAL.find((s) => s.from === from && s.to === to);
      out.push({
        format: to, ext: EXT[to] || to, label: labelOf(to), group: F[to][1], lossy: Boolean(r.lossy),
        module: mod.name, sizeMB: Math.round(wire(mod) / 1e5) / 10, note: special ? special.note || null : null,
      });
    }
    out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || order(a.format) - order(b.format));
    return out;
  }
  const ORDER = Object.keys(F);
  const order = (f) => ORDER.indexOf(f);

  async function targets(file) {
    const t = await table();
    const from = await detect(file, t.manifest);
    if (!from) return [];
    return targetsFor(t, from, await facts(file, from));
  }

  /* ------------------------------------------------------------ jobs */
  /** Defaults for every option the UI offers. */
  const DEFAULTS = { quality: 85, maxSide: "", pages: "", dpi: 150, bitrate: 128, vorbisQ: 5, rate: "", bits: "", delimiter: ",", start: "0", seconds: "5", time: "0" };

  function seconds(s, field) {
    const v = String(s == null ? "" : s).trim();
    if (!v) return null;
    const parts = v.split(":");
    if (parts.length > 3 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p))) throw codeErr("E-SITE-TIME", `“${v}” is not a time for ${field}. Use seconds (83.5) or minutes:seconds (1:23.5).`);
    return parts.reduce((a, p) => a * 60 + Number(p), 0);
  }

  /** {job, tools, many} for one file. `tools` must all be in the module that runs it. */
  function buildJob(from, to, o) {
    o = Object.assign({}, DEFAULTS, o || {});
    const steps = [];
    const tools = [];
    const convertOpts = {};
    let format = to;
    // Video: tools, not the planner.
    if (kindOf(from) === "video") {
      if (VIDEO.includes(to)) steps.push({ tool: "video.remux", opts: { format: to } });
      else if (to === "gif") {
        const start = seconds(o.start, "start") || 0;
        const dur = seconds(o.seconds, "length");
        // to-gif cuts exactly and scales to a GIF-sized width and rate itself; no keyframe-snapped trim.
        const gif = {};
        if (start) gif.start = String(start);
        if (dur) gif.duration = String(dur);
        steps.push({ tool: "video.to-gif", opts: gif });
      } else if (to === "png" || to === "jpeg") {
        steps.push({ tool: "video.thumbnail", opts: { time: seconds(o.time, "time") || 0 } });
        tools.push(`image.encode.${to}`);
      } else if (to === "audio-track") { steps.push({ tool: "video.extract-audio" }); format = null; }
      tools.push(...steps.map((s) => s.tool));
      return { job: format ? { format, pipeline: { steps } } : { pipeline: { steps } }, tools, many: false };
    }
    if (from === "gif" && (to === "mov" || to === "mkv")) {
      return { job: { pipeline: { steps: [{ tool: "video.from-gif", opts: { format: to } }] } }, tools: ["video.from-gif"], many: false };
    }
    let many = false;
    // Pages to images: every page (or the chosen ones), not only the first.
    if (PAGED.has(kindOf(from)) && RASTER.has(to)) {
      const ro = { dpi: Number(o.dpi) || 150 };
      const pages = String(o.pages || "").trim();
      if (pages) {
        if (!/^\s*\d+(\s*-\s*\d*)?(\s*,\s*\d+(\s*-\s*\d*)?)*\s*$/.test(pages)) throw codeErr("E-SITE-PAGES", `“${pages}” is not a page range. Use numbers and ranges such as 1-3, 7.`);
        ro.pages = pages.replace(/\s+/g, "");
      }
      // Slides render from their own vector pages (the slides module has no PDF renderer); documents
      // and PDFs through PDF pages.
      const tool = kindOf(from) === "slides" ? "render.rasterize" : "pdf.render";
      steps.push({ tool, opts: ro });
      tools.push(tool);
      many = true;
    }
    // Pages to SVG: one file per page (or the chosen ones). The planner's own route keeps only page 1.
    if (PAGED.has(kindOf(from)) && to === "svg") {
      const pages = String(o.pages || "").trim();
      if (pages && !/^\s*\d+(\s*-\s*\d*)?(\s*,\s*\d+(\s*-\s*\d*)?)*\s*$/.test(pages)) throw codeErr("E-SITE-PAGES", `“${pages}” is not a page range. Use numbers and ranges such as 1-3, 7.`);
      // Slides keep their own vector pages; documents are laid out as PDF first (office-pdf has pdf.to-svg).
      const tool = kindOf(from) === "slides" ? "render.to-svg" : "pdf.to-svg";
      steps.push({ tool, opts: pages ? { pages: pages.replace(/\s+/g, "") } : {} });
      tools.push(tool);
      many = true;
    }
    if (RASTER.has(to) && kindOf(from) === "image") {
      const side = Number(o.maxSide) || (to === "ico" ? 256 : 0);
      if (side) {
        steps.push({ tool: "image.resize", opts: { width: side, height: side, fit: "contain", no_upscale: true } });
        tools.push("image.resize");
      }
    }
    if (["jpeg", "webp", "avif"].includes(to)) convertOpts.quality = Math.max(1, Math.min(100, Number(o.quality) || 85));
    if (to === "opus") convertOpts.bitrate = Math.max(6, Math.min(510, Number(o.bitrate) || 128));
    if (to === "mp3") convertOpts.bitrate = Math.max(32, Math.min(320, Number(o.bitrate) || 192));
    if (to === "ogg") convertOpts.quality = Math.max(-1, Math.min(10, Number(o.vorbisQ)));
    if (to === "wav" && o.bits) convertOpts.bits = String(o.bits);
    if (kindOf(to) === "audio" && o.rate) {
      steps.push({ tool: "audio.resample", opts: { rate: Number(o.rate) } });
      tools.push("audio.resample");
    }
    if (to === "toml") convertOpts.wrap_key = "rows"; // rows from a sheet go under [[rows]]
    if (to === "csv" && o.delimiter && o.delimiter !== ",") convertOpts.delimiter = o.delimiter === "\t" ? "tab" : String(o.delimiter);
    const job = { format };
    if (steps.length) job.pipeline = { steps };
    if (Object.keys(convertOpts).length) job.convert_opts = convertOpts;
    return { job, tools, many };
  }

  /** The module for a job: the first (smallest) one whose routes reach `to` and that has every tool. */
  function moduleFor(t, from, to, tools) {
    const r = t.routes.get(from) && t.routes.get(from).get(to);
    const has = (m) => tools.every((id) => (m.tools || []).includes(id));
    const fromRoutes = r ? r.modules.filter(has) : [];
    if (fromRoutes.length) return fromRoutes[0];
    // A tool step changed what the module must hold (resize before AVIF): any module with the tools that writes `to`.
    return t.ranked.find((m) => has(m) && (kindOf(from) === "video" || (m.reads || []).includes(from)) && (!F[to] || to === "audio-track" || (m.writes || []).includes(to) || tools.length)) || null;
  }

  /** What converting `files` to `to` will use: [{name, sizeMB, cached}] distinct modules. */
  async function planFor(fmts, to, opts) {
    const t = await table();
    const mods = new Map();
    for (const from of fmts) {
      if (!from) continue;
      let p;
      try { p = buildJob(from, to, opts); } catch { continue; }
      const mod = moduleFor(t, from, to, p.tools);
      if (mod) mods.set(mod.name, mod);
    }
    return [...mods.values()];
  }

  /* ------------------------------------------------------------ download progress
   * engine-fetch.js posts {oxi_fetch: {path, loaded, done}} from the worker while a module
   * or the font pack downloads. The bridge does not expose its listener set, so the
   * converter listens on the client's worker itself (re-attached after a restart). */
  const fetchFns = new Set();
  function watchWorker(client) {
    try {
      const w = client.worker;
      if (!w || w.__oxiConvertWatch) return;
      w.__oxiConvertWatch = true;
      w.addEventListener("message", (e) => { const d = e.data; if (d && d.oxi_fetch) for (const fn of fetchFns) fn(d.oxi_fetch); });
    } catch { /* private field changed: no byte progress, still works */ }
  }

  /* ------------------------------------------------------------ public: convert */
  const stemOf = (name) => String(name || "file").replace(/\.(tar\.(gz|zst|xz|bz2)|[^.]+)$/i, "") || "file";
  function outName(o, file, to) {
    if (o.name && /\.[a-z0-9]+$/i.test(o.name)) {
      // The engine names some tar outputs with short aliases (x.tgz); use the long form people expect.
      const m = o.name.match(/\.(tgz|tbz2|tbz|txz|tzst)$/i);
      return m ? `${o.name.slice(0, -m[0].length)}.${EXT[m[1].toLowerCase() === "tbz" ? "tbz2" : m[1].toLowerCase()]}` : o.name;
    }
    const f = o.format || to;
    return `${stemOf(file.name)}.${EXT[f] || f}`;
  }
  let active = null;

  /** A HEIC photo as a PNG File with the same stem, decoded by this browser (Safari, or WebCodecs HEVC). */
  let heicLoad = null;
  async function heicToPng(file, onProgress) {
    if (!window.OXI_HEIC) {
      heicLoad = heicLoad || new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = new URL("editors/heic-decode.js", document.baseURI).href;
        s.onload = resolve;
        s.onerror = () => { heicLoad = null; reject(codeErr("E-SITE-OFFLINE", "Could not load the HEIC decoder. Check your connection and try again.")); };
        document.head.append(s);
      });
      await heicLoad;
    }
    let r;
    try { r = await window.OXI_HEIC.decode(file, { onProgress }); } catch (e) {
      if (e && e.code === "E-HEIC-NO-DECODER") {
        throw codeErr("E-HEIC-NO-DECODER", `${file.name} is a HEIC photo, and this browser cannot decode HEIC.`, "Safari can, and so can Chrome or Edge on a Mac or Windows PC. To save JPEG on an iPhone: Settings › Camera › Formats › Most Compatible.");
      }
      throw codeErr((e && e.code) || "E-HEIC-DECODE", (e && e.message) || "The HEIC photo could not be decoded.");
    }
    const blob = await r.canvas.convertToBlob({ type: "image/png" });
    r.canvas.width = 0;
    return new File([blob], `${stemOf(file.name)}.png`, { type: "image/png" });
  }

  /**
   * Convert one file. Resolves {name, blob, mime, format, files: [{name, blob, mime}], module, warnings}.
   * Several outputs (pages to PNG) come back zipped in `blob` when OXI_BUILD_ZIP exists, and
   * one by one in `files`. onProgress({phase: "download"|"work", done, total, text}).
   * The promise has .cancel().
   */
  function convert(file, format, opts, onProgress) {
    let handle = null;
    let cancelled = false;
    const report = (p) => { try { if (onProgress) onProgress(p); } catch { /* caller's problem */ } };
    const p = (async () => {
      const t = await table();
      const to = String(format || "").toLowerCase();
      const from = await detect(file, t.manifest);
      if (!from) throw codeErr("E-SITE-FORMAT", `The format of ${file.name || "this file"} is not one the engine reads.`);
      if (from === to) throw codeErr("E-SITE-SAME", `${file.name} is already ${labelOf(to)}.`);
      // An empty file is never what anyone meant to convert (an interrupted download, a placeholder):
      // say so instead of writing an empty PDF or archive.
      if (!file.size) throw codeErr("E-SITE-EMPTY-FILE", `${file.name || "This file"} is empty (0 bytes), so there is nothing to convert.`, "Choose the file again. If it came from a download, it may not have finished.");
      const f = await facts(file, from);
      const offered = targetsFor(t, from, f).some((x) => x.format === to);
      if (!offered) {
        const why = dropReason(from, to) || factReason(from, to, f);
        throw codeErr("E-NO-ROUTE", `${labelOf(from)} cannot be converted to ${labelOf(to)} here${why ? `: ${why}` : "."}`);
      }
      if (from === "heic") {
        report({ phase: "work", done: 0, total: 0, text: `Decoding ${file.name} with this browser…` });
        const png = await heicToPng(file, (d, n) => report({ phase: "work", done: d, total: n, text: `Decoding ${file.name}: tile ${d} of ${n}` }));
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        if (to === "png") return { name: png.name, blob: png, mime: "image/png", format: "png", files: [{ name: png.name, blob: png, mime: "image/png" }], module: null, warnings: [] };
        return convert(png, to, opts, onProgress);
      }
      if (kindOf(from) === "video" && kindOf(to) === "audio" && to !== "audio-track") {
        const got = await convert(file, "audio-track", opts, onProgress);
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        if (got.format === to) return { ...got, to };
        const track = new File([got.blob], got.name, { type: got.mime });
        const res = await convert(track, to, opts, onProgress);
        return { ...res, from, warnings: [...(got.warnings || []), ...(res.warnings || [])] };
      }
      const plan = buildJob(from, to, opts);
      const mod = moduleFor(t, from, to, plan.tools);
      if (!mod) throw codeErr("E-NO-ROUTE", `No engine module converts ${labelOf(from)} to ${labelOf(to)}.`);
      const { client } = await bridge().getClient();
      const hook = typeof bridge().onDownloadProgress === "function";
      if (!hook) watchWorker(client);
      const sizes = new Map(t.manifest.modules.map((m) => [new URL(m.wasm, new URL("engine/", document.baseURI)).pathname, { name: m.name, bytes: m.bytes }]));
      if (t.manifest.fonts) sizes.set(new URL(t.manifest.fonts.file, new URL("engine/", document.baseURI)).pathname, { name: "font pack", bytes: t.manifest.fonts.bytes });
      const onFetch = ({ path, loaded, done }) => {
        const info = sizes.get(path);
        if (!info) return;
        report({ phase: "download", done: done ? info.bytes : loaded, total: info.bytes, text: done ? `Loaded ${info.name}. Starting…` : `Downloading engine ${info.name === "font pack" ? "fonts" : `module “${info.name}”`}: ${(loaded / 1e6).toFixed(1)} of ${(info.bytes / 1e6).toFixed(1)} MB` });
      };
      // Prefer the bridge's public hook; fall back to listening on the worker directly.
      const unhook = hook
        ? bridge().onDownloadProgress(({ name, kind, loaded, total, done }) => {
          const label = kind === "fonts" ? "font pack" : name;
          report({ phase: "download", done: done ? total : loaded, total, text: done ? `Loaded ${label}. Starting…` : `Downloading engine ${kind === "fonts" ? "fonts" : `module “${name}”`}: ${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB` });
        })
        : (fetchFns.add(onFetch), () => fetchFns.delete(onFetch));
      const warnings = [];
      try {
        const data = await file.arrayBuffer(); // transferred to the worker
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        report({ phase: "work", done: 0, total: 0, text: `Converting ${file.name}…` });
        handle = client.run(plan.job, [{ name: file.name || `file.${EXT[from] || from}`, data }], {
          module: mod.name,
          onEvent: (ev) => {
            if (ev.event === "progress") report({ phase: "work", done: Number(ev.done) || 0, total: Number(ev.total) || 0, text: ev.total ? `${ev.done} of ${ev.total} ${ev.unit || ""}${Number(ev.total) === 1 ? "" : "s"}` : `Working…` });
            else if (ev.event === "warning") warnings.push(`${ev.code}: ${ev.message}`);
          },
        });
        if (cancelled) handle.cancel();
        const res = await handle.result;
        const failed = (res.summary && res.summary.failures) || [];
        const outs = (res.outputs || []).filter((o) => o.data && (o.data.byteLength || o.data.length));
        if (!outs.length) {
          const f = failed[0] || (res.summary && res.summary.errors && res.summary.errors[0]);
          throw Object.assign(codeErr((f && f.code) || "E-SITE-EMPTY", (f && f.message) || "The engine produced no output.", f && f.hint), { exit_code: f && f.exit_code, kind: f && f.kind, input: file.name });
        }
        const files = outs.map((o) => {
          const fmt = o.format || (to === "audio-track" ? null : to);
          const name = outName(o, file, fmt || to);
          const ext = name.toLowerCase().split(".").pop();
          const mime = MIME[fmt] || MIME[formatFromName(t.manifest, name)] || "application/octet-stream";
          return { name, blob: new Blob([o.data], { type: mime }), mime, format: fmt || formatFromName(t.manifest, name) || ext };
        });
        let main = files[0];
        if (files.length > 1 && typeof window.OXI_BUILD_ZIP === "function") {
          const zip = await window.OXI_BUILD_ZIP(await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.blob.arrayBuffer()) }))));
          main = { name: `${stemOf(file.name)}-${EXT[to] || to}.zip`, blob: zip instanceof Blob ? zip : new Blob([zip], { type: "application/zip" }), mime: "application/zip", format: "zip" };
        }
        return { name: main.name, blob: main.blob, mime: main.mime, format: main.format, files, module: mod.name, from, to, warnings };
      } catch (e) {
        if (cancelled || (e && e.code === "E-CANCELLED")) throw codeErr("E-CANCELLED", "Cancelled.");
        throw normalizeError(e, { from, name: file.name });
      } finally {
        unhook();
      }
    })();
    p.cancel = () => { cancelled = true; if (handle) handle.cancel(); };
    return p;
  }

  // Same rule as simple-engine-wasm.js: a file that cannot be parsed reads as damaged in plain words; the engine's own detail follows.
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
    if (!corrupt && !(unknown && (DAMAGED_CODE.test(code) || DAMAGED_MSG.test((e && e.message) || "")))) return null;
    const ext = String(input || (e && e.input) || "").split(".").pop();
    const fam = (/^E-([A-Z]+)-/.exec(code) || [])[1];
    const what = input && ext && ext !== input ? `${ext.toUpperCase()} file` : `${KIND_WORD[fam] || "file"}${KIND_WORD[fam] ? " file" : ""}`;
    const detail = String((e && e.message) || "").replace(/^\w/, (c) => c.toUpperCase());
    return {
      message: `This file could not be read: it looks damaged, or it is not really ${article(what)} ${what}.`,
      hint: `If it opens elsewhere, save or export it again from the app that made it, then try once more.${detail ? ` (Engine: ${detail.replace(/\s*\.$/, "")}.)` : ""}`,
    };
  }
  // Engine hints are written for the CLI; drop the clauses that only make sense there.
  const webHint = (h) => {
    if (!h) return null;
    const kept = String(h).split(/(?<=[.;])\s+/).map((part) => part.split(/;\s*/).filter((c) => !/`?\boxi [a-z]|(^|\s)--[a-z]/.test(c)).join("; ").replace(/[;,]\s*$/, ""))
      .filter(Boolean).map((x) => (/[.!?]$/.test(x) ? x : `${x}.`));
    return kept.length ? kept.join(" ") : null;
  };

  /** A sentence: capital first letter, closing full stop. Engine messages are written as lower-case clauses. */
  const sentence = (m) => {
    const t = String(m || "").trim().replace(/^[a-z]/, (c) => c.toUpperCase());
    return !t || /[.!?…)]$/.test(t) ? t : `${t}.`;
  };

  /** Engine errors in plain words; the code stays for the small mono line. `at`: {from, name} of the input. */
  function normalizeError(e, at) {
    const code = e && typeof e.code === "string" && e.code ? e.code : "E-BROWSER";
    let message = (e && e.message) || String(e);
    let hint = webHint(e && e.hint);
    const dmg = damagedInfo(e, (e && e.input) || (at && at.name));
    // The name says one format and the contents another (a text file renamed to .wav): the engine
    // finds no route from what the bytes really are.
    const real = code === "E-NO-ROUTE" && at && at.from ? (/no conversion route from ([\w-]+) to/.exec(message) || [])[1] : null;
    if (real && real !== at.from && real !== "bytes") {
      message = `The name of ${at.name || "this file"} says ${labelOf(at.from)}, but its contents are ${real === "txt" ? "plain text" : labelOf(real)}.`;
      hint = "Check that it is the file you meant. If only its extension is wrong, rename it and add it again.";
    } else if (dmg) ({ message, hint } = dmg);
    else if (code === "E-VIDEO-REMUX-CODEC") {
      const m = /^(.+?) (video|audio) cannot go into (\w+)/i.exec(message) || [];
      message = `This file's ${m[2] || "video"} is ${m[1] || "a codec"} that ${(m[3] || "this container").toUpperCase()} cannot hold. Converting copies the streams without re-encoding.`;
      hint = "Pick MKV: it holds every codec. WebM holds only VP8, VP9 and AV1 with Opus or Vorbis.";
    } else if (code === "E-VIDEO-CODEC-UNSUPPORTED") {
      message = "This video's codec cannot be decoded in the browser engine (it decodes H.264, VP8, VP9 and AV1), so it cannot become a GIF or a picture here.";
      hint = "Video to GIF and Grab frame can use this browser's own decoder for iPhone (HEVC) videos where the browser supports it. Changing the container (MP4, MOV, MKV) and extracting the audio work here: they copy without decoding.";
    } else if (/^E-LIMIT-/.test(code)) {
      // The engine's hint names a CLI flag; on this page, say what to change instead.
      message = code === "E-LIMIT-PIXELS" ? "The picture data is too large to process safely in a browser tab."
        : code === "E-LIMIT-RATIO" ? "This file expands far more than real files do, which is how decompression bombs work, so it was stopped."
        : "This file is too large to process safely in a browser tab.";
      hint = code === "E-LIMIT-PIXELS" ? "For a video to GIF, give a shorter length. For an image, shrink it first (Resize image)." : "Split the file into smaller parts and convert them one at a time.";
    } else if (/password|encrypted/i.test(message) && !hint) {
      hint = "Unlock the file first (PDF unlock tool), then convert it.";
    }
    return Object.assign(new Error(sentence(message)), { code, hint: hint ? sentence(hint) : hint });
  }

  /* ------------------------------------------------------------ public: open */
  function open(file, format) {
    if (format) pendingTarget = String(format).toLowerCase();
    const files = file ? (Array.isArray(file) ? file : [file]) : null;
    const s = window.OXI_SHELL || window.OXI_SIMPLE;
    if (s && typeof s.openTool === "function") { s.openTool("convert-any", files, format ? { format: pendingTarget } : undefined); return; }
    window.dispatchEvent(new CustomEvent("oxi:open-tool", { detail: { id: "convert-any", file, format: format || null } }));
  }
  let pendingTarget = null;

  window.OXI_CONVERT = { targets, convert, open, detect: async (file) => detect(file, (await table()).manifest), _table: table, _buildJob: buildJob };

  /* ============================================================ UI */
  function injectCss() {
    if (document.querySelector("link[data-oxi-convert]")) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = new URL("convert.css", SCRIPT_SRC || document.baseURI).href;
    l.dataset.oxiConvert = "";
    document.head.append(l);
  }

  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : String(c));
    return n;
  }
  const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 2 : 1)} MB`);

  const OPTION_FIELDS = {
    quality: { label: "Quality", type: "range", min: 10, max: 100, step: 1, hint: "Lower is smaller" },
    maxSide: { label: "Largest side (px, blank = keep size)", type: "number", min: 1, max: 16384, placeholder: "e.g. 1920" },
    pages: { label: "Pages (blank = all)", type: "text", placeholder: "e.g. 1-3, 7" },
    dpi: { label: "Resolution", type: "select", choices: [["72", "72 DPI (screen, small)"], ["150", "150 DPI"], ["300", "300 DPI (print)"]] },
    bitrate: { label: "Bitrate", type: "select", choices: [["64", "64 kbit/s (speech)"], ["96", "96 kbit/s"], ["128", "128 kbit/s"], ["192", "192 kbit/s"], ["256", "256 kbit/s"], ["320", "320 kbit/s (best)"]] },
    vorbisQ: { label: "Quality (−1 smallest, 10 best)", type: "range", min: -1, max: 10, step: 1 },
    rate: { label: "Sample rate", type: "select", choices: [["", "Keep"], ["48000", "48 kHz"], ["44100", "44.1 kHz"], ["22050", "22.05 kHz"], ["16000", "16 kHz (speech)"]] },
    bits: { label: "Sample format", type: "select", choices: [["", "Keep"], ["16", "16-bit"], ["24", "24-bit"], ["float", "32-bit float"]] },
    delimiter: { label: "Delimiter", type: "select", choices: [[",", "Comma ,"], [";", "Semicolon ;"], ["\t", "Tab"], ["|", "Pipe |"]] },
    start: { label: "Start (seconds or m:ss)", type: "text", placeholder: "0" },
    seconds: { label: "Length in seconds (blank = whole video)", type: "text", placeholder: "5" },
    time: { label: "Frame at (seconds or m:ss)", type: "text", placeholder: "0" },
  };
  /** Which options matter for a target, given the source kinds in the list. */
  function optionKeys(to, kinds) {
    const keys = [];
    const fromPaged = [...kinds].some((k) => PAGED.has(k));
    const fromVideo = kinds.has("video");
    const fromImage = kinds.has("image");
    if (fromVideo && to === "gif") keys.push("start", "seconds");
    if (fromVideo && (to === "png" || to === "jpeg")) keys.push("time");
    if (fromPaged && RASTER.has(to)) keys.push("pages", "dpi");
    if (fromPaged && to === "svg") keys.push("pages");
    if (["jpeg", "webp", "avif"].includes(to) && !(fromVideo && !fromImage && !fromPaged)) keys.push("quality");
    if (fromImage && RASTER.has(to)) keys.push("maxSide");
    if (to === "opus" || to === "mp3") keys.push("bitrate");
    if (to === "ogg") keys.push("vorbisQ");
    if (to === "wav") keys.push("bits");
    if (kindOf(to) === "audio" && to !== "audio-track" && kinds.has("audio")) keys.push("rate");
    if (to === "csv") keys.push("delimiter");
    return [...new Set(keys)];
  }

  let uid = 0;
  function runConvert(mount, ctx) {
    injectCss();
    const shell = typeof ctx.input === "function" && typeof ctx.options === "function" && typeof ctx.output === "function";
    const prefs = typeof ctx.prefs === "function" ? ctx.prefs("convert", {}) : null;
    const remembered = (() => { try { return (prefs && prefs.get()) || {}; } catch { return {}; } })();
    const asked = ctx.params && ctx.params.format ? String(ctx.params.format).toLowerCase() : null;
    const state = { items: [], target: asked || pendingTarget || remembered.target || null, opts: Object.assign({}, DEFAULTS, remembered.opts || {}), running: false, cancelers: [] };
    pendingTarget = null;
    const save = () => { try { if (prefs) prefs.set({ target: state.target, opts: state.opts }); } catch { /* storage blocked */ } };

    /* ---- sections */
    const listEl = h("ul", { class: "cv-files", "aria-label": "Files to convert" });
    // "Add more files" is the drop box itself, which shrinks to one line once files are in.
    const clearBtn = h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear all" });
    clearBtn.addEventListener("click", () => { if (!state.running) { state.items = []; renderAll(); } });
    const listBar = h("div", { class: "sx-btns cv-listbar" }, clearBtn);
    const drop = typeof ctx.fileDrop === "function"
      ? ctx.fileDrop({ multiple: true, label: "Drop files here or click to browse", hint: "Any mix of documents, images, audio, video, data, archives and fonts. Nothing is uploaded.", onFiles: addFiles })
      : ownDrop(addFiles);
    const inputBody = h("div", { class: "cv-input" }, drop, listEl, listBar);

    const gridEl = h("div", { class: "cv-targets", role: "radiogroup", "aria-label": "Convert to" });
    const targetBody = h("div", { class: "cv-targetwrap" }, gridEl);
    const optsEl = h("div", { class: "cv-opts" });
    const noteEl = h("p", { class: "cv-note", "aria-live": "polite" });
    const outBody = h("div", { class: "cv-out" });

    let action = null;
    let runBtn = null;
    let cancelBtn = h("button", { type: "button", class: "btn btn--ghost", text: "Cancel", hidden: true, onClick: cancelAll });
    const meterBar = h("span", {});
    const meter = h("div", { class: "sx-meter cv-meter", hidden: true, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, meterBar);
    const statusEl = h("p", { class: "cv-status", "aria-live": "polite" });

    if (shell) {
      ctx.input("Files", inputBody);
      ctx.input("Convert to", targetBody);
      ctx.options("Options", optsEl, noteEl, h("div", { class: "cv-runbox" }, cancelBtn, meter, statusEl));
      action = ctx.action({ label: "Convert", run: () => runAll(), kbd: true });
      ctx.output("Results", outBody);
    } else {
      runBtn = h("button", { type: "button", class: "btn btn--primary cv-run", text: "Convert", onClick: () => runAll() });
      const panel = (title, ...kids) => (typeof ctx.panel === "function" ? ctx.panel(title, ...kids) : h("section", { class: "sx-panel" }, h("span", { class: "label", text: title }), ...kids));
      mount.append(
        h("div", { class: "cv-layout" },
          h("div", { class: "cv-main" }, panel("Files", inputBody), panel("Convert to", targetBody), outBody),
          h("div", { class: "cv-rail" }, panel("Options", optsEl, noteEl, h("div", { class: "sx-btns" }, runBtn, cancelBtn), meter, statusEl)),
        ),
      );
      const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && mount.isConnected) { e.preventDefault(); runAll(); } };
      window.addEventListener("keydown", onKey);
      if (typeof ctx.onCleanup === "function") ctx.onCleanup(() => window.removeEventListener("keydown", onKey));
    }
    const setBusy = (busy, text) => {
      if (action) { action.setBusy(busy, text); }
      if (runBtn) { runBtn.disabled = busy; runBtn.textContent = busy ? text || "Converting…" : runLabel(); }
      cancelBtn.hidden = !busy;
    };
    const setProgress = (frac, text) => {
      if (action && typeof action.setProgress === "function") action.setProgress(frac);
      meter.hidden = frac == null && !state.running;
      meterBar.style.width = frac == null ? "100%" : `${Math.round(frac * 100)}%`;
      meter.classList.toggle("is-indeterminate", frac == null);
      if (frac != null) meter.setAttribute("aria-valuenow", String(Math.round(frac * 100))); else meter.removeAttribute("aria-valuenow");
      if (text != null) statusEl.textContent = text;
    };

    function ownDrop(onFiles) {
      const input = h("input", { type: "file", multiple: true, hidden: true });
      const box = h("div", { class: "sx-file cv-drop", role: "button", tabindex: "0" },
        h("b", { text: "Drop files here or click to browse" }),
        h("small", { text: "Any mix of documents, images, audio, video, data, archives and fonts. Nothing is uploaded." }), input);
      box.addEventListener("click", () => input.click());
      box.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
      box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("is-over"); });
      box.addEventListener("dragleave", () => box.classList.remove("is-over"));
      box.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("is-over"); onFiles([...(e.dataTransfer && e.dataTransfer.files || [])]); });
      input.addEventListener("change", () => { onFiles([...(input.files || [])]); input.value = ""; });
      return box;
    }

    /* ---- files */
    async function addFiles(files) {
      if (state.running || !files || !files.length) return;
      let t;
      try { t = await table(); } catch (e) { statusEl.textContent = `The engine manifest did not load: ${e.message}`; return; }
      for (const file of files) {
        const item = { id: ++uid, file, from: null, targets: [], status: "ready", result: null, error: null };
        item.from = await detect(file, t.manifest);
        item.targets = item.from ? targetsFor(t, item.from, await facts(file, item.from)) : [];
        state.items.push(item);
      }
      renderAll();
    }

    function renderFiles() {
      listEl.textContent = "";
      listBar.hidden = state.items.length < 2; // one file: its own Remove is enough (shared file-row pattern)
      drop.classList.toggle("cv-drop--compact", state.items.length > 0);
      for (const it of state.items) {
        const can = state.target ? it.targets.some((x) => x.format === state.target) : true;
        const badge = h("span", { class: `cv-badge${it.from ? "" : " cv-badge--bad"}`, text: it.from ? labelOf(it.from) : "Unknown" });
        const why = !it.from ? "The engine does not read this format."
          : !it.targets.length ? `No conversions for ${labelOf(it.from)} yet.`
          : state.target && !can ? `Cannot become ${labelOf(state.target)}: skipped.` : null;
        const st = it.status === "done" ? "Done" : it.status === "error" ? "Failed" : it.status === "busy" ? "Converting…" : it.status === "queued" ? "Waiting" : "";
        listEl.append(h("li", { class: `cv-file${why ? " is-skipped" : ""}` },
          badge,
          h("span", { class: "cv-file__name", text: it.file.name, title: it.file.name }),
          h("span", { class: "cv-file__size", text: fmtBytes(it.file.size) }),
          why ? h("span", { class: "cv-file__why", text: why }) : st ? h("span", { class: `cv-file__st cv-st--${it.status}`, text: st }) : null,
          h("button", { type: "button", class: "btn btn--ghost btn--sm cv-file__x", "aria-label": `Remove ${it.file.name}`, text: "Remove", disabled: state.running, onClick: () => { state.items = state.items.filter((x) => x !== it); renderAll(); } }),
        ));
      }
    }

    /** Union of targets over the files; each with how many files can go there. */
    function unionTargets() {
      const map = new Map();
      for (const it of state.items) for (const t of it.targets) {
        const have = map.get(t.format);
        if (!have) map.set(t.format, Object.assign({}, t, { count: 1, lossyAny: t.lossy }));
        else { have.count++; have.lossyAny = have.lossyAny || t.lossy; if (t.sizeMB > have.sizeMB) { have.sizeMB = t.sizeMB; have.module = t.module; } }
      }
      return [...map.values()].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || order(a.format) - order(b.format));
    }

    function renderTargets() {
      gridEl.textContent = "";
      const list = unionTargets();
      const known = state.items.filter((i) => i.from).length;
      if (!state.items.length) { gridEl.append(h("p", { class: "cv-empty", text: "Add files to see what they can become." })); return; }
      if (!list.length) { gridEl.append(h("p", { class: "cv-empty", text: "None of these files has a conversion here yet." })); return; }
      if (state.target && !list.some((t) => t.format === state.target)) state.target = null;
      for (const g of GROUPS) {
        const items = list.filter((t) => t.group === g);
        if (!items.length) continue;
        const row = h("div", { class: "cv-group__grid" });
        for (const t of items) {
          const on = state.target === t.format;
          const sub = [
            `.${t.ext}`,
            t.lossyAny ? "lossy" : null,
            known > 1 && t.count < known ? `${t.count} of ${known} files` : null,
          ].filter(Boolean).join(" · ");
          row.append(h("button", {
            type: "button", role: "radio", "aria-checked": String(on), class: `cv-target${on ? " is-on" : ""}${t.lossyAny ? " is-lossy" : ""}`,
            title: t.lossyAny ? "Lossy: some detail, layout or quality is lost on the way" : t.note || "Lossless",
            "data-format": t.format,
            onClick: () => { state.target = t.format; save(); renderAll(); },
          }, h("span", { class: "cv-target__name", text: t.label }), h("span", { class: "cv-target__sub", text: sub })));
        }
        gridEl.append(h("div", { class: "cv-group" }, h("span", { class: "cv-group__t", text: g }), row));
      }
    }

    function renderOptions() {
      optsEl.textContent = "";
      if (!state.target) { optsEl.append(h("p", { class: "cv-muted", text: "Choose a format to see its options." })); return; }
      const kinds = new Set(state.items.filter((i) => i.targets.some((x) => x.format === state.target)).map((i) => kindOf(i.from)));
      const keys = optionKeys(state.target, kinds);
      if (!keys.length) optsEl.append(h("p", { class: "cv-muted", text: `No options for ${labelOf(state.target)}.` }));
      for (const key of keys) optsEl.append(field(key));
    }
    function field(key) {
      const f = OPTION_FIELDS[key];
      const id = `cv-${key}-${uid}`;
      let ctl;
      const set = (v) => { state.opts[key] = v; save(); updateNote(); };
      if (f.type === "select") {
        ctl = h("select", { id, class: "cv-ctl" }, ...f.choices.map(([v, l]) => h("option", { value: v, text: l })));
        ctl.value = String(state.opts[key] ?? "");
        if (ctl.value !== String(state.opts[key] ?? "")) ctl.value = f.choices[0][0];
        ctl.addEventListener("change", () => set(ctl.value));
      } else if (f.type === "range") {
        const out = h("output", { for: id, class: "cv-range__v", text: String(state.opts[key]) });
        const r = h("input", { id, type: "range", min: f.min, max: f.max, step: f.step || 1, value: state.opts[key] });
        r.addEventListener("input", () => { out.textContent = r.value; set(Number(r.value)); });
        ctl = h("div", { class: "cv-range" }, r, out);
      } else {
        ctl = h("input", { id, class: "cv-ctl", type: f.type === "number" ? "number" : "text", min: f.min, max: f.max, placeholder: f.placeholder || null, value: state.opts[key] ?? "", inputmode: f.type === "number" ? "numeric" : null });
        ctl.addEventListener("input", () => set(ctl.value));
      }
      return h("div", { class: "sx-field cv-field" }, h("label", { for: id, text: f.label }), ctl, f.hint ? h("small", { class: "cv-muted", text: f.hint }) : null);
    }

    const runnable = () => state.target ? state.items.filter((i) => i.targets.some((x) => x.format === state.target)) : [];
    const runLabel = () => {
      const n = runnable().length;
      return state.target ? `Convert ${n > 1 ? `${n} files ` : ""}to ${labelOf(state.target)}` : "Convert";
    };
    let noteSeq = 0;
    async function updateNote() {
      const seq = ++noteSeq;
      const items = runnable();
      if (action) { action.setLabel(runLabel()); action.setDisabled(!items.length || state.running); }
      if (runBtn && !state.running) { runBtn.textContent = runLabel(); runBtn.disabled = !items.length; }
      if (!items.length) { noteEl.textContent = state.items.length && state.target ? "" : "Files stay in this tab and are never uploaded."; return; }
      const mods = await planFor(items.map((i) => i.from), state.target, state.opts).catch(() => []);
      if (seq !== noteSeq) return;
      const loaded = window.__oxiConvertLoaded || new Set();
      const fresh = mods.filter((m) => !loaded.has(m.name));
      noteEl.textContent = "";
      if (!mods.length) return;
      const mb = (m) => `${(wire(m) / 1e6).toFixed(1)} MB`;
      const what = mods.map((m) => `“${m.name}” (${mb(m)})`).join(" and ");
      noteEl.append(
        fresh.length
          ? `First run downloads engine module${mods.length > 1 ? "s" : ""} ${what}, once; later runs use your browser cache.`
          : `Uses engine module${mods.length > 1 ? "s" : ""} ${what}, already loaded.`,
        " Files are converted in this tab and never uploaded.",
      );
      if (mods.some((m) => m.name === "all")) noteEl.append(h("span", { class: "cv-muted", text: " This conversion spans several engine families, so it needs the full engine." }));
    }

    /* ---- run */
    async function runAll() {
      if (state.running) return;
      const items = runnable();
      if (!items.length) { statusEl.textContent = state.target ? "None of the files can become this format." : "Choose a format first."; return; }
      // Validate options once before starting.
      try { buildJob(items[0].from, state.target, state.opts); } catch (e) { showError(statusEl, e); return; }
      state.running = true;
      state.cancelers = [];
      for (const it of items) { it.status = "queued"; it.result = null; it.error = null; }
      renderFiles();
      setBusy(true, "Converting…");
      setProgress(null, "Starting the engine…");
      outBody.textContent = "";
      const t0 = performance.now();
      let done = 0;
      const to = state.target;
      for (const it of items) {
        if (!state.running) break;
        it.status = "busy";
        renderFiles();
        const p = convert(it.file, to, state.opts, (pr) => {
          const base = done / items.length;
          const frac = pr.total ? pr.done / pr.total : null;
          const pre = items.length > 1 ? `File ${done + 1} of ${items.length}: ` : "";
          setProgress(pr.phase === "download" ? frac : frac == null ? null : base + frac / items.length, pre + pr.text);
        });
        state.cancelers.push(p.cancel);
        try {
          it.result = await p;
          it.status = "done";
          (window.__oxiConvertLoaded = window.__oxiConvertLoaded || new Set()).add(it.result.module);
        } catch (e) {
          it.error = e;
          it.status = e && e.code === "E-CANCELLED" ? "ready" : "error";
        }
        done++;
        setProgress(done / items.length, null);
      }
      const cancelled = !state.running;
      state.running = false;
      setBusy(false);
      setProgress(null, "");
      meter.hidden = true;
      const ok = items.filter((i) => i.status === "done").length;
      const failed = items.filter((i) => i.status === "error").length;
      statusEl.textContent = cancelled ? "Cancelled." : `${ok} of ${items.length} converted in ${((performance.now() - t0) / 1000).toFixed(1)} s${failed ? `, ${failed} failed` : ""}.`;
      if (ctx.sound) try { ctx.sound(ok ? "done" : "error"); } catch { /* no sound */ }
      renderAll();
      renderResults(items);
      if (shell && typeof ctx.status === "function") { ctx.status(failed || cancelled ? "warn" : "ok", statusEl.textContent); statusEl.textContent = ""; }
    }
    function cancelAll() {
      if (!state.running) return;
      state.running = false;
      for (const c of state.cancelers) try { c(); } catch { /* already done */ }
      statusEl.textContent = "Cancelling…";
    }

    function showError(where, e) {
      where.textContent = "";
      where.append(errBox(e));
    }
    function errBox(e) {
      return h("div", { class: "sx-msg sx-msg--err cv-err", role: "alert" },
        h("span", { text: (e && e.message) || String(e) }),
        e && e.hint ? h("span", { class: "cv-err__hint", text: e.hint }) : null,
        h("code", { class: "cv-err__code", text: (e && e.code) || "E-BROWSER" }));
    }

    /* ---- results */
    const urls = [];
    if (typeof ctx.onCleanup === "function") ctx.onCleanup(() => { for (const u of urls) URL.revokeObjectURL(u); });
    function download(f) {
      if (typeof ctx.download === "function") return ctx.download(f.blob, f.name, f.mime);
      const u = URL.createObjectURL(f.blob);
      const a = h("a", { href: u, download: f.name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 30000);
    }
    function preview(f) {
      const kind = (f.mime || "").split("/")[0];
      if (kind === "image" && !["image/tiff", "image/qoi", "image/x-icon", "image/heic"].includes(f.mime) || f.mime === "image/x-icon") {
        const u = URL.createObjectURL(f.blob); urls.push(u);
        return h("img", { class: "cv-prev cv-prev--img", src: u, alt: `Preview of ${f.name}`, loading: "lazy" });
      }
      if (kind === "audio" || kind === "video") {
        const probe = document.createElement(kind);
        const type = f.format === "opus" ? "audio/ogg; codecs=opus" : f.mime;
        if (!probe.canPlayType(type)) return null;
        const u = URL.createObjectURL(f.blob); urls.push(u);
        return h(kind, { class: `cv-prev cv-prev--${kind}`, src: u, controls: true, preload: "metadata", playsinline: true, "aria-label": `Preview of ${f.name}` });
      }
      if (/^text\/|json|yaml|toml|xml|svg|ndjson/.test(f.mime) && f.blob.size < 2e6 && f.format !== "svg") {
        const pre = h("pre", { class: "cv-prev cv-prev--text", text: "…" });
        f.blob.slice(0, 1600).text().then((s) => { pre.textContent = s + (f.blob.size > 1600 ? "\n…" : ""); }).catch(() => pre.remove());
        return pre;
      }
      return null;
    }
    function renderResults(items) {
      outBody.textContent = "";
      const okItems = items.filter((i) => i.result);
      const errs = items.filter((i) => i.status === "error");
      if (!okItems.length && !errs.length) return;
      const allFiles = okItems.flatMap((i) => i.result.files);
      const head = h("div", { class: "cv-res__head" });
      if (allFiles.length > 1 && typeof window.OXI_BUILD_ZIP === "function") {
        head.append(h("button", {
          type: "button", class: "btn btn--primary", text: `Download all (${allFiles.length}) as .zip`,
          onClick: async () => {
            const seen = new Map();
            const entries = await Promise.all(allFiles.map(async (f) => {
              let name = f.name; const n = seen.get(name) || 0; seen.set(name, n + 1);
              if (n) name = name.replace(/(\.[^.]+)?$/, `-${n + 1}$1`);
              return { name, bytes: new Uint8Array(await f.blob.arrayBuffer()) };
            }));
            const zip = await window.OXI_BUILD_ZIP(entries);
            download({ blob: zip instanceof Blob ? zip : new Blob([zip], { type: "application/zip" }), name: `converted-${state.target || "files"}.zip`, mime: "application/zip" });
          },
        }));
      }
      const list = h("ul", { class: "cv-results" });
      for (const it of okItems) {
        const r = it.result;
        const outSize = r.files.reduce((a, f) => a + f.blob.size, 0);
        const pv = r.files.slice(0, 1).map(preview).filter(Boolean);
        const again = h("button", {
          type: "button", class: "btn btn--ghost btn--sm", text: "Convert again",
          title: "Use this result as the input of another conversion",
          onClick: () => chain(r.files.map((f) => new File([f.blob], f.name, { type: f.mime }))),
        });
        list.append(h("li", { class: "cv-res" },
          pv.length ? h("div", { class: "cv-res__prev" }, ...pv) : null,
          h("div", { class: "cv-res__body" },
            h("span", { class: "cv-res__name", text: r.files.length > 1 ? `${r.files.length} files (${r.files[0].name} …)` : r.name, title: r.name }),
            h("span", { class: "cv-res__meta" },
              `${labelOf(r.from)} → ${r.files.length > 1 ? `${r.files.length} × ` : ""}${labelOf(r.files[0].format || r.to)} · ${fmtBytes(it.file.size)} → ${fmtBytes(outSize)}`,
              h("span", { class: "cv-muted", text: ` · engine ${r.module}` })),
            r.warnings && r.warnings.length ? h("details", { class: "cv-warn" }, h("summary", { text: `${r.warnings.length} note${r.warnings.length === 1 ? "" : "s"} from the engine` }), h("pre", { text: r.warnings.join("\n") })) : null,
            h("div", { class: "sx-btns" },
              h("button", { type: "button", class: "btn btn--primary btn--sm", text: r.files.length > 1 && r.format === "zip" ? "Download .zip" : "Download", onClick: () => download(r) }),
              r.files.length > 1 ? h("details", { class: "cv-each" }, h("summary", { text: "Each file" }), h("ul", {}, ...r.files.map((f) => h("li", {}, h("button", { type: "button", class: "btn btn--ghost btn--sm", text: `${f.name} (${fmtBytes(f.blob.size)})`, onClick: () => download(f) }))))) : null,
              again,
              // "Use in…": hand the result to another tool or an editor (the shell's menu).
              r.files.length === 1 && window.OXI_SHELL && typeof window.OXI_SHELL.useIn === "function"
                ? h("button", {
                  type: "button", class: "btn btn--ghost btn--sm sx-usein", text: "Use in…", "aria-haspopup": "menu", "aria-expanded": "false",
                  onClick: (e) => { const f = r.files[0]; window.OXI_SHELL.useIn(e.currentTarget, new File([f.blob], f.name, { type: f.mime }), "convert-any"); },
                }) : null),
          )));
      }
      for (const it of errs) {
        list.append(h("li", { class: "cv-res cv-res--err" },
          h("div", { class: "cv-res__body" }, h("span", { class: "cv-res__name", text: it.file.name }), errBox(it.error))));
      }
      outBody.append(h("section", { class: "cv-results-wrap" }, head.childNodes.length ? head : null, list));
      if (!shell) outBody.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    async function chain(files) {
      if (state.running) return;
      state.items = [];
      state.target = null;
      outBody.textContent = "";
      await addFiles(files);
      statusEl.textContent = `Now converting ${files.length === 1 ? files[0].name : `${files.length} files`}. Pick the next format.`;
      (gridEl.querySelector(".cv-target") || gridEl).focus();
      gridEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    function renderAll() { renderFiles(); renderTargets(); renderOptions(); updateNote(); }

    // Start: the file the tool was opened with, then the manifest.
    renderAll();
    table().catch((e) => showError(statusEl, codeErr(e.code || "E-SITE-ENGINE", `The engine manifest did not load: ${e.message}`)));
    if (typeof ctx.acceptFiles === "function") ctx.acceptFiles((f) => addFiles(f instanceof Blob ? [f] : [...(f || [])]));
    if (Array.isArray(ctx.files) && ctx.files.length) addFiles(ctx.files);
    else if (ctx.file) addFiles([ctx.file]);
    if (shell && typeof ctx.output === "function") { /* output section appears when it has content */ }
  }

  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  E.convert = runConvert;
})();
