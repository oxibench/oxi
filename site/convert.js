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
    data: (t) => ["sheet", "data"].includes(kindOf(t)) || t === "pdf",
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
  /** A PDF's tables as a spreadsheet: the PDF module reads them out as JSON, the sheet module writes the workbook. */
  const TABLE_OUT = ["xlsx", "ods", "csv", "tsv"];
  const pdfTables = (from, to) => from === "pdf" && TABLE_OUT.includes(to);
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
    if (from === "pdf") {
      for (const to of TABLE_OUT) {
        const read = m.get("json"), write = t.routes.get("json") && t.routes.get("json").get(to);
        if (!read || !write || out.some((x) => x.format === to) || !F[to]) continue;
        const mods = [...new Set([read.modules[0], write.modules[0]])];
        out.push({ format: to, ext: EXT[to] || to, label: labelOf(to), group: F[to][1], lossy: true, module: mods[0].name, sizeMB: Math.round(mods.reduce((n, x) => n + wire(x), 0) / 1e5) / 10, note: "the tables in the PDF" });
      }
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
  const DEFAULTS = {
    quality: 85, maxSide: "", pages: "", dpi: 150, bitrate: 128, vorbisQ: 5, rate: "", bits: "", delimiter: ",", start: "0", seconds: "5", time: "0",
    // Documents, sheets, slides and data. "auto" or blank means the engine decides (the file's own setup first).
    scaling: "auto", scale: 100, orientation: "auto", paper: "auto", margins: "auto", sheets: "", gridlines: "auto", headings: "auto", repeatHeader: "auto", columnWidths: "auto", pageNumbers: false,
    textSize: "", perPage: "1", notes: false, slidePaper: "auto", hiddenSlides: false, images: true, fragment: false,
    inDelimiter: "auto", inHeader: true, inText: false, sheet: "", bom: false, indent: "2", sortKeys: false, xmlRoot: "", xmlItem: "",
    // Images, video, audio, archives, fonts.
    pdfSize: "fit", pdfOrient: "auto", pdfMargin: "0", pdfFit: "contain", pdfEach: "one", pdfQuality: 90, pdfExact: true,
    width: "", height: "", resizeBy: "", boxFit: "contain", iconSize: "256", background: "#ffffff", lossless: false, stripMeta: false, traceStyle: "poster",
    fps: "15", gifWidth: "480", loop: "forever", every: "", clipStart: "", clipEnd: "", channels: "", loudness: "",
    level: "", password: "", srcPassword: "", subset: "", subsetText: "", videoSize: "", sound: "keep",
  };
  /** Never remembered: page and sheet choices, a cut, a password or a character list belong to the files in the list. */
  const PER_FILE = ["pages", "sheets", "sheet", "clipStart", "clipEnd", "password", "srcPassword", "subsetText", "every"];

  function seconds(s, field) {
    const v = String(s == null ? "" : s).trim();
    if (!v) return null;
    const parts = v.split(":");
    if (parts.length > 3 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p))) throw codeErr("E-SITE-TIME", `“${v}” is not a time for ${field}. Use seconds (83.5) or minutes:seconds (1:23.5).`);
    return parts.reduce((a, p) => a * 60 + Number(p), 0);
  }

  /* ------------------------------------------------------------ which document options apply */
  const paged = (to) => ["pdf", "png", "jpeg", "svg", "webp"].includes(to);
  const sheetFile = (from) => kindOf(from) === "sheet";
  const printed = (from, to) => sheetFile(from) && paged(to);
  const textual = (to) => ["csv", "tsv"].includes(to);
  const tree = (to) => ["json", "ndjson", "yaml", "toml", "xml"].includes(to);
  const rows = (from, to) => ["sheet", "data"].includes(kindOf(to)) && sheetFile(from);
  const laidOut = (from, to) => (kindOf(from) === "doc" || kindOf(from) === "data" || printed(from, to)) && paged(to);
  const manySheets = (from) => ["xlsx", "ods", "xls"].includes(from);

  /** key: [applies(from, to), engine option, value to send or undefined]. Sent only when it differs from the default. */
  const word = (v) => (v && v !== "auto" ? String(v) : undefined);
  const on = (v) => (v ? true : undefined);
  const DOC_OPTIONS = {
    scaling: [printed, "scaling", word],
    scale: [printed, "scale", (v, o) => (o.scaling === "percent" ? Math.max(10, Math.min(400, Math.round(Number(v)) || 100)) : undefined)],
    paper: [laidOut, "paper", word],
    orientation: [laidOut, "orientation", word],
    margins: [laidOut, "margins", word],
    sheets: [(from, to) => manySheets(from) && (paged(to) || to === "html" || to === "markdown"), "sheets", word],
    gridlines: [printed, "gridlines", word],
    headings: [printed, "headings", word],
    repeatHeader: [printed, "repeat_header", word],
    // Only XLSX stores widths; the other sheet formats are always fitted.
    columnWidths: [(from, to) => from === "xlsx" && paged(to), "column_widths", word],
    pageNumbers: [laidOut, "page_numbers", on],
    // Only where the source has no text size of its own.
    textSize: [(from, to) => ["markdown", "html", "txt", "epub"].includes(from) && paged(to), "text_size", (v) => Number(v) || undefined],
    perPage: [(from, to) => kindOf(from) === "slides" && to === "pdf", "per_page", (v) => (v && v !== "1" ? String(v) : undefined)],
    notes: [(from, to) => kindOf(from) === "slides" && to === "pdf", "notes", on],
    slidePaper: [(from, to) => kindOf(from) === "slides" && to === "pdf", "paper", word],
    hiddenSlides: [(from) => kindOf(from) === "slides", "hidden", on],
    images: [(from, to) => (to === "html" || to === "markdown") && ["doc", "pdf", "sheet"].includes(kindOf(from)), "images", (v) => (v === false ? false : undefined)],
    fragment: [(from, to) => to === "html" && ["doc", "pdf", "sheet"].includes(kindOf(from)), "fragment", on],
    inDelimiter: [(from, to) => from === "csv" && to !== "csv", "delimiter", (v) => (v === "\t" ? "tab" : word(v))],
    inHeader: [(from, to) => (from === "csv" || from === "tsv") || ((from === "xlsx" || from === "ods") && rows(from, to)), "header", (v) => (v === false ? false : undefined)],
    inText: [(from) => from === "csv" || from === "tsv", "infer", (v) => (v ? false : undefined)],
    sheet: [(from, to) => manySheets(from) && textual(to), "sheet", word],
    delimiter: [(from, to) => to === "csv" && ["sheet", "data", "pdf"].includes(kindOf(from)), "delimiter", (v) => (v === "\t" ? "tab" : v && v !== "," ? String(v) : undefined)],
    bom: [(from, to) => textual(to), "bom", on],
    indent: [(from, to) => to === "json" || to === "xml", "indent", (v) => (String(v) === "2" || v === "" ? undefined : Number(v))],
    sortKeys: [(from, to) => tree(to), "sort_keys", on],
    xmlRoot: [(from, to) => to === "xml", "root", (v) => String(v || "").trim() || undefined],
    xmlItem: [(from, to) => to === "xml", "item", (v) => String(v || "").trim() || undefined],
  };
  /** `pages` for the engine's readers and the slide writer (pictures take it on their render step). */
  const readsPages = (from, to) => (kindOf(from) === "pdf" && kindOf(to) === "doc") || pdfTables(from, to) || (kindOf(from) === "slides" && to === "pdf");
  function pageSpec(value) {
    const pages = String(value || "").trim();
    if (!pages) return "";
    if (!/^\s*\d+(\s*-\s*\d*)?(\s*,\s*\d+(\s*-\s*\d*)?)*\s*$/.test(pages)) throw codeErr("E-SITE-PAGES", `“${pages}” is not a page range. Use numbers and ranges such as 1-3, 7.`);
    return pages.replace(/\s+/g, "");
  }

  /** {job, tools, many} for one file. `tools` must all be in the module that runs it. */
  function buildJob(from, to, o) {
    o = Object.assign({}, DEFAULTS, o || {});
    if (pdfTables(from, to)) {
      const pages = pageSpec(o.pages);
      return { job: pages ? { format: "json", convert_opts: { pages } } : { format: "json" }, tools: ["pdf.decode.table"], many: false, next: "json" };
    }
    const steps = [];
    const tools = [];
    const convertOpts = {};
    let format = to;
    // Video: tools, not the planner.
    if (kindOf(from) === "video") {
      if (VIDEO.includes(to)) {
        const cut = clipRange(o);
        if (cut) steps.push({ tool: "video.trim", opts: cut });
        steps.push({ tool: "video.remux", opts: o.sound === "mute" ? { format: to, mute: true } : { format: to } });
      } else if (to === "gif") {
        const start = seconds(o.start, "start") || 0;
        const dur = seconds(o.seconds, "length");
        // to-gif cuts exactly and scales to a GIF-sized width and rate itself; no keyframe-snapped trim.
        const gif = {};
        if (Number(o.fps) && Number(o.fps) !== 15) gif.fps = Number(o.fps);
        if (String(o.gifWidth) !== "480") gif.width = Number(o.gifWidth) || 0;
        if (start) gif.start = String(start);
        if (dur) gif.duration = String(dur);
        steps.push({ tool: "video.to-gif", opts: gif });
      } else if (to === "png" || to === "jpeg") {
        // o.times: the moments an "every N seconds" run asked for (convert() works them out from the length).
        if (o.times) steps.push({ tool: "video.extract-frames", opts: { timestamps: o.times } });
        else steps.push({ tool: "video.thumbnail", opts: { time: seconds(o.time, "time") || 0 } });
        const side = Number(o.maxSide) || 0;
        if (side) steps.push({ tool: "image.resize", opts: { width: side, height: side, fit: "contain", no_upscale: true } });
        tools.push(`image.encode.${to}`);
        if (to === "jpeg") convertOpts.quality = Math.max(1, Math.min(100, Number(o.quality) || 85));
      } else if (to === "audio-track") { steps.push({ tool: "video.extract-audio" }); format = null; }
      tools.push(...steps.map((s) => s.tool));
      const job = format ? { format, pipeline: { steps } } : { pipeline: { steps } };
      if (Object.keys(convertOpts).length) job.convert_opts = convertOpts;
      if (o.stripMeta && VIDEO.includes(to)) job.strip_metadata = true;
      return { job, tools, many: Boolean(o.times) };
    }
    if (from === "gif" && (to === "mov" || to === "mkv")) {
      return { job: { pipeline: { steps: [{ tool: "video.from-gif", opts: { format: to } }] } }, tools: ["video.from-gif"], many: false };
    }
    let many = false;
    // Pages to images: every page (or the chosen ones), not only the first.
    if (PAGED.has(kindOf(from)) && RASTER.has(to)) {
      const ro = { dpi: Number(o.dpi) || 150 };
      const pages = pageSpec(o.pages);
      if (pages) ro.pages = pages;
      // Slides render from their own vector pages (the slides module has no PDF renderer); documents
      // and PDFs through PDF pages.
      const tool = kindOf(from) === "slides" ? "render.rasterize" : "pdf.render";
      steps.push({ tool, opts: ro });
      tools.push(tool);
      many = true;
    }
    // Pages to SVG: one file per page (or the chosen ones). The planner's own route keeps only page 1.
    if (PAGED.has(kindOf(from)) && to === "svg") {
      const pages = pageSpec(o.pages);
      // Slides keep their own vector pages; documents are laid out as PDF first (office-pdf has pdf.to-svg).
      const tool = kindOf(from) === "slides" ? "render.to-svg" : "pdf.to-svg";
      steps.push({ tool, opts: pages ? { pages } : {} });
      tools.push(tool);
      many = true;
    }
    if (RASTER.has(to) && kindOf(from) === "image") {
      const resize = imageResize(to, o);
      if (resize) {
        steps.push({ tool: "image.resize", opts: resize });
        tools.push("image.resize");
      }
      // Transparent areas take this colour in a format that cannot keep them.
      const bg = String(o.background || "").toLowerCase();
      if ((to === "jpeg" || to === "bmp") && /^#[0-9a-f]{6}$/.test(bg) && bg !== "#ffffff") {
        steps.push({ tool: "image.color-convert", opts: { alpha: "remove", background: bg } });
        tools.push("image.color-convert");
      }
    }
    if (kindOf(from) === "audio") {
      const cut = clipRange(o);
      if (cut) { steps.push({ tool: "audio.trim", opts: cut }); tools.push("audio.trim"); }
      if (o.channels) { steps.push({ tool: "audio.channels", opts: { mode: o.channels } }); tools.push("audio.channels"); }
      if (o.loudness) { steps.push({ tool: "audio.normalize", opts: { target: Number(o.loudness), true_peak: -1 } }); tools.push("audio.normalize"); }
    }
    if (kindOf(from) === "font" && o.subset) {
      const text = String(o.subsetText || "");
      if (o.subset === "text" && !text) throw codeErr("E-SITE-SUBSET", "Type the characters the font should keep.");
      steps.push({ tool: "font.subset", opts: o.subset === "text" ? { text } : { preset: o.subset } });
      tools.push("font.subset");
    }
    if (["jpeg", "webp", "avif"].includes(to)) convertOpts.quality = Math.max(1, Math.min(100, Number(o.quality) || 85));
    if (to === "webp" && o.lossless) delete convertOpts.quality; // the engine writes lossless WebP when no quality is given
    if (to === "svg" && kindOf(from) === "image" && o.traceStyle && o.traceStyle !== "poster") convertOpts.preset = o.traceStyle;
    if (to === "opus") convertOpts.bitrate = Math.max(6, Math.min(510, Number(o.bitrate) || 128));
    if (to === "mp3") convertOpts.bitrate = Math.max(32, Math.min(320, Number(o.bitrate) || 192));
    if (to === "ogg") convertOpts.quality = Math.max(-1, Math.min(10, Number(o.vorbisQ)));
    if (to === "wav" && o.bits) convertOpts.bits = String(o.bits);
    if (kindOf(to) === "audio" && o.rate) {
      steps.push({ tool: "audio.resample", opts: { rate: Number(o.rate) } });
      tools.push("audio.resample");
    }
    if (to === "toml") convertOpts.wrap_key = "rows"; // rows from a sheet go under [[rows]]
    for (const [key, [applies, name, value]] of Object.entries(DOC_OPTIONS)) {
      if (!applies(from, to)) continue;
      const v = value(o[key], o);
      if (v !== undefined) convertOpts[name] = v;
    }
    if (readsPages(from, to) && pageSpec(o.pages)) convertOpts.pages = pageSpec(o.pages);
    const archive = kindOf(to) === "archive" || kindOf(to) === "compressed";
    if (archive && o.level !== "" && o.level != null && to !== "tar") convertOpts.level = Math.max(0, Math.min(9, Number(o.level)));
    const locked = to === "zip" && String(o.password || "") !== "";
    if (locked) convertOpts.encrypt = true;
    const job = { format };
    if (steps.length) job.pipeline = { steps };
    if (Object.keys(convertOpts).length) job.convert_opts = convertOpts;
    // One password per job: the new archive's, else the one that opens the old one.
    if (locked) job.password = String(o.password);
    else if ((kindOf(from) === "archive" || kindOf(from) === "compressed") && o.srcPassword) job.password = String(o.srcPassword);
    if (o.stripMeta && ["image", "audio"].includes(kindOf(from))) job.strip_metadata = true;
    return { job, tools, many };
  }

  /* For other screens (the desktop app's Studio and Batch): the job the converter's options make, and the engine
   * option names those controls set. */
  function jobFor(from, to, o) {
    const plan = buildJob(from, to, o);
    if (!plan.next) return plan.job;
    // A PDF to a spreadsheet is two jobs in the browser; the desktop engine does it in one.
    const then = buildJob(plan.next, to, o).job;
    return { format: to, convert_opts: Object.assign({}, then.convert_opts, plan.job.convert_opts) };
  }
  const engineNames = (keys) => keys.map((k) => (DOC_OPTIONS[k] ? DOC_OPTIONS[k][1] : k === "vorbisQ" ? "quality" : k));
  /** audio.trim / video.trim options from the two time fields, or null when nothing is cut. */
  function clipRange(o) {
    const a = seconds(o.clipStart, "start");
    const b = seconds(o.clipEnd, "end");
    if (b != null && b <= (a || 0)) throw codeErr("E-SITE-TIME", "The end must be later than the start.");
    const out = {};
    if (a) out.start = String(a);
    if (b != null) out.end = String(b);
    return Object.keys(out).length ? out : null;
  }

  /** image.resize options: an exact width or height wins, then a percentage, then the largest side. */
  function imageResize(to, o) {
    const px = (v, label) => {
      const t = String(v == null ? "" : v).trim();
      if (!t) return 0;
      const n = Number(t);
      if (!Number.isInteger(n) || n < 1 || n > 16384) throw codeErr("E-SITE-SIZE", `${label}: use a whole number of pixels from 1 to 16384.`);
      return n;
    };
    if (to === "ico") {
      const side = Number(o.iconSize) || 256;
      return { width: side, height: side, fit: "contain", no_upscale: true };
    }
    const width = px(o.width, "Width");
    const height = px(o.height, "Height");
    if (width || height) {
      const r = { fit: width && height ? o.boxFit || "contain" : "contain" };
      if (width) r.width = width;
      if (height) r.height = height;
      return r;
    }
    const scale = String(o.resizeBy || "").trim();
    if (scale) {
      const n = Number(scale);
      if (!(n >= 1 && n <= 1000)) throw codeErr("E-SITE-SIZE", "Scale: use a percentage from 1 to 1000.");
      return n === 100 ? null : { scale: n / 100 };
    }
    const side = px(o.maxSide, "Largest side");
    return side ? { width: side, height: side, fit: "contain", no_upscale: true } : null;
  }

  /* ------------------------------------------------------------ images to PDF
   * The page's own PDF writer (the Images to PDF tool), so page size, orientation, margin and fit work. The
   * browser decodes the picture; what it cannot read (TIFF, PSD, QOI, TGA, PNM) goes through the engine first.
   * SVG is left to the engine, which keeps it vector. */
  const PDF_BY_PAGE = new Set(["png", "jpeg", "gif", "webp", "bmp", "avif", "ico", "tiff", "qoi", "psd", "tga", "pnm"]);
  const BROWSER_PICTURE = new Set(["png", "jpeg", "gif", "webp", "bmp", "avif", "ico"]);
  const pagePdf = () => typeof window.OXI_TOOL_CODE === "function";
  async function pdfCore() {
    await window.OXI_TOOL_CODE("pdf");
    const C = window.OXI_PDF_CORE;
    if (!C || typeof C.imageForPdf !== "function") throw codeErr("E-SITE-OFFLINE", "Could not load the PDF writer. Check your connection and try again.");
    return C;
  }
  /** One picture ready for the PDF writer; a picture that cannot be read gets the converter's own kind of code. */
  async function pictureForPdf(C, file, o) {
    try {
      return await C.imageForPdf(file, { quality: (Number(o.pdfQuality) || 90) / 100, lossless: o.pdfExact });
    } catch (e) {
      if (e && e.code === "BAD_INPUT") e.code = "E-SITE-IMAGE";
      throw e;
    }
  }
  function pdfLayout(o) {
    return { pageSize: o.pdfSize, orientation: o.pdfOrient, margin: Number(o.pdfMargin) || 0, fit: o.pdfFit };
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
      const mod = moduleFor(t, from, p.next || to, p.tools);
      if (mod) mods.set(mod.name, mod);
      const then = p.next && moduleFor(t, p.next, to, []);
      if (then) mods.set(then.name, then);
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
        throw codeErr("E-HEIC-NO-DECODER", `This browser cannot open ${file.name} (HEIC).`, "Use Safari, or Chrome or Edge on a Mac or Windows PC. To take JPEGs on an iPhone: Settings › Camera › Formats › Most Compatible.");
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
    const inner = (f, fmt) => (handle = convert(f, fmt, opts, onProgress)); // Cancel reaches the step that is running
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
        if (to === "png") return { name: png.name, blob: png, mime: "image/png", format: "png", from, to, files: [{ name: png.name, blob: png, mime: "image/png", format: "png" }], module: null, warnings: [] };
        return { ...await inner(png, to), from };
      }
      if (kindOf(from) === "video" && kindOf(to) === "audio" && to !== "audio-track") {
        const got = await inner(file, "audio-track");
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        if (got.format === to) return { ...got, to };
        const track = new File([got.blob], got.name, { type: got.mime });
        const res = await inner(track, to);
        return { ...res, from, warnings: [...(got.warnings || []), ...(res.warnings || [])] };
      }
      if (to === "pdf" && PDF_BY_PAGE.has(from) && pagePdf()) {
        const o = Object.assign({}, DEFAULTS, opts || {});
        const C = await pdfCore();
        let source = file;
        if (!BROWSER_PICTURE.has(from)) source = (await inner(file, "png")).files[0];
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        report({ phase: "work", done: 0, total: 0, text: `Making a PDF from ${file.name}…` });
        const image = await pictureForPdf(C, source instanceof File ? source : new File([source.blob], source.name, { type: source.mime }), o);
        const out = { name: `${stemOf(file.name)}.pdf`, blob: new Blob([C.buildPdfFromJpegs([image], pdfLayout(o))], { type: MIME.pdf }), mime: MIME.pdf, format: "pdf" };
        return { ...out, files: [out], module: null, from, to, warnings: [] };
      }
      let use = opts;
      if (kindOf(from) === "video" && (to === "png" || to === "jpeg") && opts && String(opts.every || "").trim()) {
        use = { ...opts, times: await frameTimes(file, opts.every) };
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
      }
      // An encrypted archive that gets a different new password: unpack to TAR first, then lock.
      if (opts && opts.srcPassword && opts.password && opts.srcPassword !== opts.password && to === "zip") {
        const step = await (handle = convert(file, "tar", { ...opts, password: "" }, onProgress)).then((r) => r);
        if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
        const res = await (handle = convert(new File([step.blob], step.name, { type: step.mime }), to, { ...opts, srcPassword: "" }, onProgress));
        return { ...res, from };
      }
      const plan = buildJob(from, to, use);
      const mod = moduleFor(t, from, plan.next || to, plan.tools);
      const writer = plan.next ? moduleFor(t, plan.next, to, []) : null;
      if (!mod || (plan.next && !writer)) throw codeErr("E-NO-ROUTE", `No engine module converts ${labelOf(from)} to ${labelOf(to)}.`);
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
        const run = async (job, input, module) => {
          if (cancelled) throw codeErr("E-CANCELLED", "Cancelled.");
          handle = client.run(job, [].concat(input), {
            module,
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
          return outs;
        };
        const input = { name: file.name || `file.${EXT[from] || from}`, data };
        const resize = kindOf(from) === "video" && VIDEO.includes(to) && to !== "webm" && Number(opts && opts.videoSize) > 0;
        let outs = await (resize ? resizeVideo(input, plan.job, opts, (job, i) => run(job, i, mod.name), report, () => cancelled) : run(plan.job, input, mod.name));
        if (plan.next) {
          // The tables came out as JSON, keyed by table; a CSV or TSV file holds one of them each.
          const json = new Uint8Array(outs[0].data);
          const parsed = JSON.parse(new TextDecoder().decode(json));
          const names = textual(to) && !Array.isArray(parsed) ? Object.keys(parsed) : [null];
          const written = [];
          for (const [i, sheet] of names.entries()) {
            const job = buildJob(plan.next, to, opts).job;
            if (names.length > 1) job.convert_opts = Object.assign({}, job.convert_opts, { sheet });
            const stem = names.length > 1 ? `${stemOf(file.name)}-table-${i + 1}` : stemOf(file.name);
            const [out] = await run(job, { name: `${stem}.${plan.next}`, data: json.slice().buffer }, writer.name);
            written.push({ ...out, name: `${stem}.${EXT[to] || to}` });
          }
          outs = written;
        }
        if (to === "gif" && kindOf(from) === "video" && opts && opts.loop === "once") for (const o of outs) o.data = gifOnce(o.data);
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

  /** The browser's own encoder (editors/video-transcode.js), loaded on first use. */
  async function transcoder() {
    if (!window.OXI_VIDEO || typeof window.OXI_VIDEO.toH264 !== "function") {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = new URL("editors/video-transcode.js", document.baseURI).href;
        s.onload = resolve;
        s.onerror = () => reject(codeErr("E-SITE-OFFLINE", navigator.onLine === false
          ? "The video encoder has not been downloaded on this device yet. Connect once to use it offline."
          : "Could not load the video encoder. Check your connection and try again."));
        document.head.append(s);
      });
    }
    return window.OXI_VIDEO;
  }

  /** A video at a smaller size: the engine cuts it, the browser encodes the picture, the engine puts the
   *  original sound back and writes the container. */
  async function resizeVideo(input, job, opts, run, report, cancelled) {
    const steps = job.pipeline.steps;
    let bytes = input.data;
    if (steps.length > 1) bytes = (await run({ pipeline: { steps: steps.slice(0, -1) } }, { ...input, data: bytes }))[0].data;
    const source = new File([bytes], input.name); // a copy: the buffers below go to the worker
    const small = await (await transcoder()).toH264(source, {
      start: 0, end: Infinity, maxSide: Number(opts.videoSize), bpp: 0.08, cancelled,
      onProgress: (i, n) => report({ phase: "work", done: i, total: n, text: `Re-encoding: frame ${i} of ${n}` }),
    });
    if (cancelled()) throw codeErr("E-CANCELLED", "Cancelled.");
    if (!small) {
      await run({ pipeline: { steps: steps.slice(-1) } }, { name: input.name, data: await source.arrayBuffer() }); // a damaged file says so itself
      throw codeErr("E-SITE-VIDEO-ENCODE", "This browser cannot re-encode this video.", "Use Safari, or Chrome or Edge on a Mac or Windows PC, or keep the original size.");
    }
    const last = steps[steps.length - 1];
    const write = { ...job, pipeline: { steps: [last] } };
    const picture = async () => ({ name: input.name, data: await small.arrayBuffer() });
    if (!last.opts.mute) {
      try {
        return await run({ ...job, pipeline: { steps: [{ tool: "video.replace-audio" }, last] } }, [await picture(), { name: "sound", data: await source.arrayBuffer() }]);
      } catch (e) { if (!e || e.code !== "E-VIDEO-NO-AUDIO") throw e; } // a silent video
    }
    return run(write, await picture());
  }

  /** Moments `every` seconds apart over the whole video (at most 300 pictures). */
  async function frameTimes(file, every) {
    const step = seconds(every, "the interval");
    if (!(step >= 0.04)) throw codeErr("E-SITE-TIME", "Enter the seconds between pictures, for example 1.");
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const length = await new Promise((resolve) => {
      v.onloadedmetadata = () => resolve(v.duration);
      v.onerror = () => resolve(NaN);
      setTimeout(() => resolve(NaN), 15000);
      v.src = url;
    });
    v.removeAttribute("src");
    URL.revokeObjectURL(url);
    if (!(length > 0 && Number.isFinite(length))) throw codeErr("E-SITE-TIME", "This browser cannot read the video's length, so pictures at an interval are not possible. Use the Extract frames tool.");
    const n = Math.ceil(length / step - 1e-6);
    if (n > 300) throw codeErr("E-SITE-TIME", `That would be ${n} pictures. Use a longer interval (at most 300 pictures).`);
    return Array.from({ length: Math.max(1, n) }, (_, i) => Math.round(i * step * 1000) / 1000);
  }

  /** A GIF without its NETSCAPE loop block plays once. */
  function gifOnce(data) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    const mark = "NETSCAPE2.0";
    for (let i = 0; i + 19 <= b.length && i < 2000; i++) {
      if (b[i] === 0x21 && b[i + 1] === 0xff && b[i + 2] === 11 && ascii(b, i + 3, mark)) {
        const out = new Uint8Array(b.length - 19);
        out.set(b.subarray(0, i));
        out.set(b.subarray(i + 19), i);
        return out;
      }
    }
    return b;
  }

  /** A sentence: capital first letter, closing full stop. Engine messages are written as lower-case clauses. */
  const sentence = (m) => {
    const t = String(m || "").trim().replace(/^[a-z]/, (c) => c.toUpperCase());
    return !t || /[.!?…)]$/.test(t) ? t : `${t}.`;
  };

  /** Engine errors in plain words; the code stays for the small mono line. `at`: {from, name} of the input. */
  function normalizeError(e, at) {
    const code = e && typeof e.code === "string" && e.code ? e.code : "E-BROWSER";
    let message = (e && e.message) || String(e);
    let hint = bridge().webHint(e && e.hint);
    const dmg = bridge().damagedInfo(e, (e && e.input) || (at && at.name));
    // The name says one format and the contents another (a text file renamed to .wav): the engine
    // finds no route from what the bytes really are.
    const real = code === "E-NO-ROUTE" && at && at.from ? (/no conversion route from ([\w-]+) to/.exec(message) || [])[1] : null;
    if (real && real !== at.from && real !== "bytes") {
      message = `The name of ${at.name || "this file"} says ${labelOf(at.from)}, but its contents are ${real === "txt" ? "plain text" : labelOf(real)}.`;
      hint = "Check that it is the file you meant. If only its extension is wrong, rename it and add it again.";
    } else if (code === "E-PDF-NO-TABLES") {
      message = "This PDF has no table to put in a spreadsheet. Tables are found from ruled lines or columns that line up.";
      hint = "For the text, convert it to Word or plain text instead. A scanned page needs OCR first.";
    } else if (dmg) ({ message, hint } = dmg);
    else if (code === "E-VIDEO-REMUX-CODEC") {
      const m = /^(.+?) (video|audio) cannot go into (\w+)/i.exec(message) || [];
      message = `This file's ${m[2] || "video"} is ${m[1] || "a codec"} that ${(m[3] || "this container").toUpperCase()} cannot hold. Converting copies the streams without re-encoding.`;
      hint = "Pick MKV: it holds every codec. WebM holds only VP8, VP9 and AV1 with Opus or Vorbis.";
    } else if (code === "E-VIDEO-CODEC-UNSUPPORTED") {
      message = "This video's codec cannot become a GIF or a picture here. H.264, VP8, VP9 and AV1 can.";
      hint = "For iPhone (HEVC) videos try the Video to GIF or Grab frame tool.";
    } else if (/^E-LIMIT-/.test(code)) {
      // The engine's hint names a CLI flag; on this page, say what to change instead.
      message = code === "E-LIMIT-PIXELS" ? "The picture data is too large to process safely in a browser tab."
        : code === "E-LIMIT-RATIO" ? "This file expands far more than real files do, so it was stopped."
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

  window.OXI_CONVERT = { gifOnce, targets, convert, open, detect: async (file) => detect(file, (await table()).manifest), _table: table, _buildJob: buildJob, _names: { F, GROUPS, EXT }, jobFor, engineNames,
    /** Every engine option the document controls manage, whether or not the chosen files have a use for it. */
    docNames: () => Object.values(DOC_OPTIONS).map((v) => v[1]),
    /** The same option controls for other tools: optionForm(optionKeys(to, [from]), values, changed). */
    optionKeys, optionForm: (keys, values, changed) => { injectCss(); return optionForm(keys, values, changed, null); } };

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
    scaling: { label: "Scaling", type: "select", choices: [["auto", "Automatic"], ["actual", "Actual size"], ["fit-width", "All columns on one page"], ["fit-page", "Each sheet on one page"], ["percent", "Custom percent"]], hint: "Automatic keeps the file's page setup. Without one, wide sheets are fitted to the page." },
    scale: { label: "Percent", type: "number", min: 10, max: 400, placeholder: "100", showIf: (o) => o.scaling === "percent" },
    paper: { label: "Paper size", type: "select", choices: [["auto", "Automatic"], ["a4", "A4"], ["letter", "Letter"], ["legal", "Legal"], ["a3", "A3"], ["a5", "A5"], ["tabloid", "Tabloid"]] },
    orientation: { label: "Orientation", type: "select", choices: [["auto", "Automatic"], ["portrait", "Portrait"], ["landscape", "Landscape"]] },
    margins: { label: "Margins", type: "select", choices: [["auto", "Automatic"], ["normal", "Normal"], ["narrow", "Narrow"], ["wide", "Wide"], ["none", "None"]] },
    sheets: { label: "Sheets (blank = all)", type: "sheets", placeholder: "Names or numbers, e.g. Sales, 3" },
    sheet: { label: "Sheet", type: "sheet", placeholder: "Name or number; blank = first" },
    gridlines: { label: "Gridlines", type: "select", choices: [["auto", "Automatic"], ["on", "Show"], ["off", "Hide"]] },
    headings: { label: "Row and column headings", type: "select", choices: [["auto", "Automatic"], ["on", "Show"], ["off", "Hide"]] },
    repeatHeader: { label: "Repeat header row on each page", type: "select", choices: [["auto", "Automatic"], ["on", "Yes"], ["off", "No"]] },
    pageNumbers: { label: "Page numbers", type: "check" },
    textSize: { label: "Text size", type: "select", choices: [["", "Automatic"], ["9", "9 pt"], ["10", "10 pt"], ["11", "11 pt"], ["12", "12 pt"], ["14", "14 pt"], ["18", "18 pt"]] },
    columnWidths: { label: "Column widths", type: "select", choices: [["auto", "Automatic"], ["file", "As in the file"], ["fit", "Fit to contents"]], hint: "Automatic fits the columns the file gives no width." },
    perPage: { label: "Slides per page", type: "select", choices: [["1", "1"], ["2", "2"], ["4", "4"], ["6", "6"]] },
    notes: { label: "Include speaker notes", type: "check", hint: "One slide per page with its notes below." },
    slidePaper: { label: "Paper size", type: "select", choices: [["auto", "Automatic"], ["a4", "A4"], ["letter", "Letter"]] },
    hiddenSlides: { label: "Include hidden slides", type: "check" },
    images: { label: "Include pictures", type: "check" },
    fragment: { label: "Body only, to paste into a page", type: "check" },
    inDelimiter: { label: "Delimiter in the CSV file", type: "select", choices: [["auto", "Detect"], [",", "Comma ,"], [";", "Semicolon ;"], ["\t", "Tab"], ["|", "Pipe |"]] },
    inHeader: { label: "First row is a header", type: "check" },
    inText: { label: "Keep every value as text", type: "check", hint: "Keeps leading zeros and long numbers as written." },
    bom: { label: "Mark as UTF-8 for Excel (BOM)", type: "check" },
    indent: { label: "Indentation", type: "select", choices: [["2", "2 spaces"], ["4", "4 spaces"], ["0", "None (compact)"]] },
    sortKeys: { label: "Sort keys A to Z", type: "check" },
    xmlRoot: { label: "Root element name", type: "text", placeholder: "root" },
    xmlItem: { label: "List item element name", type: "text", placeholder: "item" },
    dpi: { label: "Resolution", type: "select", choices: [["72", "72 DPI (screen, small)"], ["150", "150 DPI"], ["300", "300 DPI (print)"]] },
    bitrate: { label: "Bitrate", type: "select", choices: [["64", "64 kbit/s (speech)"], ["96", "96 kbit/s"], ["128", "128 kbit/s"], ["192", "192 kbit/s"], ["256", "256 kbit/s"], ["320", "320 kbit/s (best)"]] },
    vorbisQ: { label: "Quality (−1 smallest, 10 best)", type: "range", min: -1, max: 10, step: 1 },
    rate: { label: "Sample rate", type: "select", choices: [["", "Keep"], ["48000", "48 kHz"], ["44100", "44.1 kHz"], ["22050", "22.05 kHz"], ["16000", "16 kHz (speech)"]] },
    bits: { label: "Sample format", type: "select", choices: [["", "Keep"], ["16", "16-bit"], ["24", "24-bit"], ["float", "32-bit float"]] },
    delimiter: { label: "Delimiter", type: "select", choices: [[",", "Comma ,"], [";", "Semicolon ;"], ["\t", "Tab"], ["|", "Pipe |"]] },
    start: { label: "Start (seconds or m:ss)", type: "text", placeholder: "0" },
    seconds: { label: "Length in seconds (blank = whole video)", type: "text", placeholder: "5" },
    time: { label: "Frame at (seconds or m:ss)", type: "text", placeholder: "0", showIf: (o) => !String(o.every || "").trim() },
    every: { label: "Or one picture every (seconds)", type: "text", placeholder: "blank = one picture" },
    pdfSize: { label: "Page size", type: "select", choices: [["fit", "Same as the image"], ["a4", "A4"], ["letter", "Letter"], ["legal", "Legal"], ["a3", "A3"], ["a5", "A5"]] },
    pdfOrient: { label: "Orientation", type: "select", choices: [["auto", "Auto (follows the image)"], ["portrait", "Portrait"], ["landscape", "Landscape"]], showIf: (o) => o.pdfSize !== "fit" },
    pdfMargin: { label: "Margin", type: "select", choices: [["0", "None"], ["18", "Small (¼ in)"], ["36", "Normal (½ in)"], ["72", "Wide (1 in)"]] },
    pdfEach: { label: "Save as", type: "select", choices: [["one", "One PDF, a page per image"], ["each", "A PDF per image"]] },
    pdfFit: { label: "Image on the page", type: "select", choices: [["contain", "Whole image"], ["cover", "Fill the page (crops the edges)"]], showIf: (o) => o.pdfSize !== "fit", more: true },
    pdfQuality: { label: "JPEG quality when re-encoding", type: "range", min: 50, max: 100, step: 1, hint: "JPEG files go in unchanged", more: true },
    pdfExact: { label: "Keep PNG, GIF and BMP pixel-exact", type: "check", more: true },
    iconSize: { label: "Icon size", type: "select", choices: [["16", "16 px"], ["32", "32 px"], ["48", "48 px"], ["64", "64 px"], ["128", "128 px"], ["256", "256 px"]] },
    traceStyle: { label: "Tracing style", type: "select", choices: [["poster", "Colour poster"], ["bw", "Black and white"], ["photo", "Photo (more detail)"]] },
    lossless: { label: "Lossless (exact pixels, larger file)", type: "check" },
    width: { label: "Width (px)", type: "number", min: 1, max: 16384, placeholder: "keep", more: true },
    height: { label: "Height (px)", type: "number", min: 1, max: 16384, placeholder: "keep", more: true },
    boxFit: { label: "When width and height are both set", type: "select", choices: [["contain", "Fit inside (keep shape)"], ["cover", "Crop to fill"], ["stretch", "Stretch"]], showIf: (o) => o.width && o.height, more: true },
    resizeBy: { label: "Or scale (%)", type: "number", min: 1, max: 1000, placeholder: "100", showIf: (o) => !o.width && !o.height, more: true },
    background: { label: "Colour behind transparent areas", type: "color", more: true },
    stripMeta: { label: "Remove metadata (location, camera, author)", type: "check", more: true },
    videoSize: { label: "Size", type: "select", choices: [["", "Same as the original"], ["1080", "1080p (Full HD)"], ["720", "720p (good for sharing)"], ["480", "480p (smallest)"]], hint: "Changing the size re-encodes the picture as H.264, which takes longer" },
    sound: { label: "Sound", type: "select", choices: [["keep", "Keep the sound"], ["mute", "Remove the sound"]] },
    fps: { label: "Frame rate", type: "select", choices: [["10", "10 fps (smallest)"], ["15", "15 fps"], ["20", "20 fps"], ["25", "25 fps (smoothest)"]] },
    gifWidth: { label: "Width", type: "select", choices: [["320", "320 px"], ["480", "480 px"], ["640", "640 px"], ["800", "800 px (large file)"], ["0", "Same as the video"]] },
    loop: { label: "Repeat", type: "select", choices: [["forever", "Loop forever"], ["once", "Play once"]], more: true },
    clipStart: { label: "Keep from (seconds or m:ss)", type: "text", placeholder: "start", more: true },
    clipEnd: { label: "Keep until (seconds or m:ss)", type: "text", placeholder: "end", hint: "Video is cut at key frames, so it can differ a little", hintFor: "video", more: true },
    channels: { label: "Channels", type: "select", choices: [["", "Keep"], ["mono", "Mono"], ["stereo", "Stereo"]], more: true },
    loudness: { label: "Even out the volume", type: "select", choices: [["", "Off"], ["-14", "−14 LUFS (streaming)"], ["-16", "−16 LUFS (podcasts)"], ["-23", "−23 LUFS (broadcast)"]], more: true },
    level: { label: "Compression", type: "select", choices: [["", "Normal"], ["0", "None (store)"], ["1", "Fast"], ["9", "Smallest (slower)"]] },
    password: { label: "Password (optional)", type: "password", hint: "Locks the archive with AES-256" },
    srcPassword: { label: "Password of the original (if it has one)", type: "password", more: true },
    subset: { label: "Characters to keep", type: "select", choices: [["", "All"], ["latin", "Latin"], ["latin-ext", "Latin extended"], ["text", "Only the ones I type"]] },
    subsetText: { label: "Characters", type: "text", placeholder: "e.g. Oxibench 0123456789", showIf: (o) => o.subset === "text" },
  };
  /** Which options matter for a target, given the source formats in the list and how many files there are. */
  function optionKeys(to, froms, count = 1) {
    const list = [...froms];
    const kinds = new Set(list.map(kindOf));
    const keys = [];
    const fromPaged = [...kinds].some((k) => PAGED.has(k));
    const fromVideo = kinds.has("video");
    const fromImage = kinds.has("image");
    const doc = (k) => { if (list.some((f) => DOC_OPTIONS[k][0](f, to))) keys.push(k); };
    const fromAudio = kinds.has("audio");
    const fromArchive = kinds.has("archive") || kinds.has("compressed");
    if (fromVideo && to === "gif") keys.push("start", "seconds", "fps", "gifWidth", "loop");
    if (fromVideo && (to === "png" || to === "jpeg")) keys.push("time", "every", "maxSide");
    if (fromVideo && to === "jpeg") keys.push("quality");
    if (fromVideo && VIDEO.includes(to)) keys.push(...(to === "webm" ? [] : ["videoSize"]), "sound", "clipStart", "clipEnd", "stripMeta");
    ["sheet", "scaling", "scale"].forEach(doc);
    if ((fromPaged && RASTER.has(to)) || (fromPaged && to === "svg") || list.some((f) => readsPages(f, to))) keys.push("pages");
    if (fromPaged && RASTER.has(to)) keys.push("dpi");
    ["perPage", "notes", "paper", "slidePaper", "orientation", "sheets", "margins", "delimiter", "bom", "indent", "sortKeys"].forEach(doc);
    if (["jpeg", "webp", "avif"].includes(to) && !(fromVideo && !fromImage && !fromPaged)) keys.push("quality");
    if (fromImage && to === "pdf" && pagePdf() && !list.every((f) => f === "svg")) {
      keys.push("pdfSize", "pdfOrient", "pdfMargin");
      if (count > 1) keys.push("pdfEach");
      keys.push("pdfFit", "pdfQuality", "pdfExact");
    }
    if (fromImage && RASTER.has(to)) {
      if (to === "ico") keys.push("iconSize", "stripMeta");
      else {
        if (to === "webp") keys.push("lossless");
        keys.push("maxSide", "width", "height", "boxFit", "resizeBy");
        if (to === "jpeg" || to === "bmp") keys.push("background");
        keys.push("stripMeta");
      }
    }
    if (fromImage && to === "svg") keys.push("traceStyle");
    if (to === "opus" || to === "mp3") keys.push("bitrate");
    if (to === "ogg") keys.push("vorbisQ");
    if (to === "wav") keys.push("bits");
    if (kindOf(to) === "audio" && to !== "audio-track" && (fromAudio || fromVideo)) keys.push("rate", "channels", "loudness", "clipStart", "clipEnd", "stripMeta");
    if ((kindOf(to) === "archive" || kindOf(to) === "compressed") && to !== "tar") keys.push("level");
    if (to === "zip") keys.push("password");
    if (fromArchive) keys.push("srcPassword");
    if (kinds.has("font")) keys.push("subset", "subsetText");
    ["columnWidths", "gridlines", "headings", "repeatHeader", "pageNumbers", "textSize", "hiddenSlides", "images", "fragment", "inDelimiter", "inHeader", "inText", "xmlRoot", "xmlItem"].forEach(doc);
    return [...new Set(keys)];
  }
  /** Shown only after opening "More options". */
  const MORE = new Set(["margins", "columnWidths", "gridlines", "headings", "repeatHeader", "pageNumbers", "textSize", "slidePaper", "hiddenSlides", "inDelimiter", "inHeader", "inText", "xmlRoot", "xmlItem"]);
  /** Margins stay in view for a plain document, where there is little else to choose. */
  const folded = (key, keys) => (MORE.has(key) || OPTION_FIELDS[key].more) && !(key === "margins" && !keys.includes("scaling"));

  /* ------------------------------------------------------------ option controls (also used by other tools) */
  let fieldSeq = 0;
  /** The form for `keys`. `values` is edited in place; `changed(key)` follows each edit.
   *  `sheets`: the sheet names of the one workbook in the list, when known. */
  function optionForm(keys, values, changed, sheets, more) {
    const made = [];
    const set = (key, v) => {
      values[key] = v;
      for (const [f, node] of made) if (f.showIf) node.hidden = !f.showIf(values);
      changed(key);
    };
    const make = (key) => {
      const f = OPTION_FIELDS[key];
      const id = `cv-${key}-${++fieldSeq}`;
      const hint = f.hint && (!f.hintFor || !(more && more.kinds) || more.kinds.has(f.hintFor)) ? h("small", { class: "cv-muted", id: `${id}-h`, text: f.hint }) : null;
      const described = hint ? `${id}-h` : null;
      const value = values[key] ?? DEFAULTS[key] ?? "";
      let type = f.type;
      const names = sheets && sheets.length > 1 ? sheets : null;
      if ((type === "sheets" || type === "sheet") && !names) type = "text";
      // One sheet in the only workbook: nothing to choose.
      if ((f.type === "sheets" || f.type === "sheet") && sheets && sheets.length === 1) return null;
      let node;
      if (type === "check") {
        const box = h("input", { id, type: "checkbox", "aria-describedby": described });
        box.checked = Boolean(value);
        box.addEventListener("change", () => set(key, box.checked));
        node = h("div", { class: "sx-field cv-field" }, h("label", { class: "sx-check cv-check", for: id }, box, h("span", { text: f.label })), hint);
      } else if (type === "sheets") {
        const picked = new Set(String(value).split(",").filter(Boolean));
        const boxes = names.map((name, i) => {
          const box = h("input", { type: "checkbox", value: String(i + 1) });
          box.checked = !picked.size || picked.has(String(i + 1));
          return h("label", { class: "sx-check cv-check" }, box, h("span", { text: name }));
        });
        node = h("fieldset", { class: "cv-field cv-sheets" }, h("legend", { text: "Sheets" }), h("div", { class: "cv-sheets__list" }, ...boxes));
        node.addEventListener("change", () => {
          const all = [...node.querySelectorAll("input")];
          const chosen = all.filter((b) => b.checked);
          // Nothing ticked would print nothing: keep the last tick.
          if (!chosen.length) { const t = document.activeElement; if (all.includes(t)) t.checked = true; }
          const now = all.filter((b) => b.checked);
          set(key, now.length === all.length ? "" : now.map((b) => b.value).join(","));
        });
      } else {
        let ctl;
        if (type === "select" || type === "sheet") {
          const choices = type === "sheet" ? names.map((n, i) => [i ? String(i + 1) : "", n]) : f.choices;
          ctl = h("select", { id, class: "cv-ctl", "aria-describedby": described }, ...choices.map(([v, l]) => h("option", { value: v, text: l })));
          ctl.value = String(value);
          if (ctl.value !== String(value) || ctl.selectedIndex < 0) ctl.value = choices[0][0];
          ctl.addEventListener("change", () => set(key, ctl.value));
        } else if (type === "range") {
          const out = h("output", { for: id, class: "cv-range__v", text: String(value) });
          const r = h("input", { id, type: "range", min: f.min, max: f.max, step: f.step || 1, value });
          r.addEventListener("input", () => { out.textContent = r.value; set(key, Number(r.value)); });
          ctl = h("div", { class: "cv-range" }, r, out);
        } else {
          ctl = h("input", { id, class: "cv-ctl", type: ["number", "password", "color"].includes(type) ? type : "text", autocomplete: type === "password" ? "new-password" : null, min: f.min, max: f.max, placeholder: f.placeholder || null, value, inputmode: type === "number" ? "numeric" : null, "aria-describedby": described });
          ctl.addEventListener("input", () => set(key, ctl.value));
        }
        node = h("div", { class: "sx-field cv-field" }, h("label", { for: id, text: f.label }), ctl, hint);
      }
      if (f.showIf) node.hidden = !f.showIf(values);
      made.push([f, node]);
      return node;
    };
    const form = h("div", { class: "cv-opts" });
    for (const key of keys.filter((k) => !folded(k, keys))) form.append(...[make(key)].filter(Boolean));
    const rest = keys.filter((k) => folded(k, keys)).map(make).filter(Boolean);
    if (rest.length) {
      const fold = h("details", { class: "cv-more" }, h("summary", { text: "More options" }), h("div", { class: "cv-opts" }, ...rest));
      fold.open = Boolean(more && more.open);
      fold.addEventListener("toggle", () => { if (more) more.open = fold.open; });
      form.append(fold);
    }
    return form;
  }

  /* ------------------------------------------------------------ sheet names, for the picker */
  /** The text of one entry of a ZIP, or null. */
  async function zipText(file, name) {
    const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
    let end = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) return null;
    const size = tail.getUint32(end + 12, true), at = tail.getUint32(end + 16, true);
    if (size > 4e6 || at + size > file.size) return null;
    const dir = new DataView(await file.slice(at, at + size).arrayBuffer());
    for (let p = 0; p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50;) {
      const method = dir.getUint16(p + 10, true), packed = dir.getUint32(p + 20, true), n = dir.getUint16(p + 28, true);
      const offset = dir.getUint32(p + 42, true);
      const entry = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, Math.min(n, dir.byteLength - p - 46)));
      if (entry === name) {
        if (packed > 8e6) return null;
        const head = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
        const data = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const body = file.slice(data, data + packed);
        if (method === 0) return body.text();
        if (method !== 8 || typeof DecompressionStream !== "function") return null;
        // Read no more than 32 MB, however far the entry claims to expand.
        const reader = body.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const parts = [];
        for (let total = 0; ;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > 32e6) { reader.cancel(); return null; }
          parts.push(value);
        }
        return new Blob(parts).text();
      }
      p += 46 + n + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
    }
    return null;
  }
  /** Sheet names of an XLSX or ODS workbook in order, or null when they cannot be told. */
  async function sheetNames(file, from) {
    try {
      const [part, tag, attr] = from === "xlsx" ? ["xl/workbook.xml", "sheet", "name"] : from === "ods" ? ["content.xml", "table", "table:name"] : [];
      const xml = part && await zipText(file, part);
      if (!xml) return null;
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      const names = [...doc.getElementsByTagNameNS("*", tag)].filter((e) => from === "xlsx" || e.parentNode.localName === "spreadsheet").map((e) => e.getAttribute(attr)).filter(Boolean);
      return names.length && names.length <= 40 ? names : null;
    } catch { return null; }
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
    for (const key of PER_FILE) state.opts[key] = DEFAULTS[key];
    const save = () => {
      try { if (prefs) prefs.set({ target: state.target, opts: Object.fromEntries(Object.entries(state.opts).filter(([k]) => !PER_FILE.includes(k))) }); } catch { /* storage blocked */ }
    };

    /* ---- sections */
    const listEl = h("ul", { class: "cv-files", "aria-label": "Files to convert" });
    // "Add more files" is the drop box itself, which shrinks to one line once files are in.
    const clearBtn = h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear all" });
    clearBtn.addEventListener("click", () => { if (!state.running) { state.items = []; renderAll(); } });
    const listBar = h("div", { class: "sx-btns cv-listbar" }, clearBtn);
    const drop = typeof ctx.fileDrop === "function"
      ? ctx.fileDrop({ multiple: true, label: "Drop files here or click to browse", hint: "Documents, images, audio, video, data, archives and fonts, in any mix.", onFiles: addFiles })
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

    /* ---- first page, as the chosen options would print it */
    const preview1 = (() => {
      const box = h("div", { class: "cv-first" });
      let item = null, list = [], wanted = false, seq = 0, timer = 0, running = null, url = null;
      const drop1 = () => { if (url) URL.revokeObjectURL(url); url = null; };
      const button = h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Preview first page" });
      const which = h("select", { class: "cv-ctl" });
      const pick = h("label", { class: "cv-first__pick", hidden: true }, h("span", { text: "Preview of" }), which);
      const note = h("p", { class: "cv-muted", role: "status" });
      const img = h("img", { class: "cv-first__img", alt: "First page preview", hidden: true });
      box.append(pick, button, note, img);
      // The PDF the options give, then its first page as a picture, so the preview is the result itself.
      async function draw() {
        const mine = ++seq;
        if (running) running.cancel();
        if (!wanted || !item || state.running) return;
        note.textContent = "Drawing the first page…";
        try {
          running = convert(item.file, "pdf", Object.assign({}, state.opts));
          const made = await running;
          if (mine !== seq) return;
          running = convert(new File([made.blob], made.name, { type: made.mime }), "png", { pages: "1", dpi: 60 });
          const res = await running;
          if (mine !== seq) return;
          drop1();
          url = URL.createObjectURL(res.files[0].blob);
          img.src = url;
          img.hidden = false;
          note.textContent = "";
        } catch (e) {
          if (mine !== seq) return;
          img.hidden = true;
          note.textContent = (e && e.message) || "The page could not be drawn.";
        }
      }
      const choose = (next) => { item = next; img.hidden = true; img.alt = `First page preview of ${next.file.name}`; if (wanted) draw(); };
      which.addEventListener("change", () => choose(list[which.selectedIndex]));
      button.addEventListener("click", () => { wanted = true; button.hidden = true; draw(); });
      if (typeof ctx.onCleanup === "function") ctx.onCleanup(() => { seq++; drop1(); });
      return {
        node: box,
        /** `next`: the files whose PDF can be previewed. */
        show(next) {
          list = next;
          box.hidden = !list.length;
          pick.hidden = list.length < 2;
          which.textContent = "";
          which.append(...list.map((i) => h("option", { text: i.file.name })));
          if (!list.length) { item = null; seq++; return; }
          if (list.includes(item)) which.selectedIndex = list.indexOf(item);
          else choose(list[0]);
        },
        follow() { clearTimeout(timer); if (wanted) timer = setTimeout(draw, 400); },
      };
    })();

    if (shell) {
      ctx.input("Files", inputBody);
      ctx.input("Convert to", targetBody);
      ctx.options("Options", optsEl, preview1.node, noteEl, h("div", { class: "cv-runbox" }, cancelBtn, meter, statusEl));
      action = ctx.action({ label: "Convert", run: () => runAll(), kbd: true });
      ctx.output("Results", outBody);
    } else {
      runBtn = h("button", { type: "button", class: "btn btn--primary cv-run", text: "Convert", onClick: () => runAll() });
      const panel = (title, ...kids) => (typeof ctx.panel === "function" ? ctx.panel(title, ...kids) : h("section", { class: "sx-panel" }, h("span", { class: "label", text: title }), ...kids));
      mount.append(
        h("div", { class: "cv-layout" },
          h("div", { class: "cv-main" }, panel("Files", inputBody), panel("Convert to", targetBody), outBody),
          h("div", { class: "cv-rail" }, panel("Options", optsEl, preview1.node, noteEl, h("div", { class: "sx-btns" }, runBtn, cancelBtn), meter, statusEl)),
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
        h("small", { text: "Documents, images, audio, video, data, archives and fonts, in any mix." }), input);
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
        item.sheets = manySheets(item.from) ? await sheetNames(file, item.from) : null;
        // A choice made for another workbook does not carry over.
        state.opts.sheets = state.opts.sheet = "";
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

    const fold = { open: false };
    function renderOptions() {
      optsEl.textContent = "";
      if (!state.target) { preview1.show([]); optsEl.append(h("p", { class: "cv-muted", text: "Choose a format to see its options." })); return; }
      const items = state.items.filter((i) => i.targets.some((x) => x.format === state.target));
      const froms = new Set(items.map((i) => i.from));
      fold.kinds = new Set([...froms].map(kindOf));
      let keys = optionKeys(state.target, froms, items.length);
      if (state.target === "webp" && state.opts.lossless && fold.kinds.has("image")) keys = keys.filter((k) => k !== "quality");
      const books = items.filter((i) => manySheets(i.from));
      const changed = (key) => {
        save(); updateNote(); preview1.follow();
        if (key !== "lossless") return; // the quality slider comes and goes with it
        renderOptions();
        const again = optsEl.querySelector('[id^="cv-lossless-"]');
        if (again) again.focus();
      };
      const form = optionForm(keys, state.opts, changed, books.length === 1 && items.length === 1 ? books[0].sheets : null, fold);
      if (!form.childElementCount) optsEl.append(h("p", { class: "cv-muted", text: `No options for ${labelOf(state.target)}.` }));
      else optsEl.append(...form.childNodes);
      preview1.show(state.target === "pdf" ? items.filter((i) => ["sheet", "doc", "slides", "data"].includes(kindOf(i.from))) : []);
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
      if (!items.length) { noteEl.textContent = ""; return; }
      // Images to PDF is written by the page itself: nothing to download.
      const viaEngine = items.filter((i) => !(state.target === "pdf" && PDF_BY_PAGE.has(i.from) && pagePdf()));
      const mods = await planFor(viaEngine.map((i) => i.from), state.target, state.opts).catch(() => []);
      if (seq !== noteSeq) return;
      const loaded = window.__oxiConvertLoaded || new Set();
      const fresh = mods.filter((m) => !loaded.has(m.name) && wire(m)); // the desktop app's own engine has no size
      noteEl.textContent = "";
      if (!mods.length) return;
      if (fresh.length) noteEl.textContent = `Downloads ${(fresh.reduce((n, m) => n + wire(m), 0) / 1e6).toFixed(1)} MB on first use, then works offline.`;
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
      const together = to === "pdf" && state.opts.pdfEach !== "each" && items.length > 1 && items.every((i) => PDF_BY_PAGE.has(i.from)) && pagePdf();
      if (together) done = await imagesAsOnePdf(items);
      for (const it of together ? [] : items) {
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
          if (it.result.module) (window.__oxiConvertLoaded = window.__oxiConvertLoaded || new Set()).add(it.result.module);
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
    /** All the pictures as pages of one PDF, in list order. */
    async function imagesAsOnePdf(items) {
      const o = state.opts;
      let step = null;
      let stopped = false;
      state.cancelers.push(() => { stopped = true; if (step) step.cancel(); });
      let current = items[0];
      try {
        const C = await pdfCore();
        const images = [];
        for (const it of items) {
          current = it;
          it.status = "busy";
          renderFiles();
          setProgress(images.length / items.length, `Image ${images.length + 1} of ${items.length}: ${it.file.name}`);
          let source = it.file;
          if (!BROWSER_PICTURE.has(it.from)) {
            const got = await (step = convert(it.file, "png", {}));
            source = new File([got.files[0].blob], got.files[0].name, { type: "image/png" });
          }
          if (stopped) throw codeErr("E-CANCELLED", "Cancelled.");
          images.push(await pictureForPdf(C, source, o));
          it.status = "done";
        }
        const blob = new Blob([C.buildPdfFromJpegs(images, pdfLayout(o))], { type: MIME.pdf });
        const out = { name: "images.pdf", blob, mime: MIME.pdf, format: "pdf" };
        items[0].result = { ...out, files: [out], module: null, from: items[0].from, to: "pdf", warnings: [], pages: images.length, inSize: items.reduce((n, i) => n + i.file.size, 0) };
        return items.length;
      } catch (e) {
        current.error = e;
        for (const it of items) if (it !== current) it.status = "ready";
        current.status = e && e.code === "E-CANCELLED" ? "ready" : "error";
        return 0;
      }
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
      window.dispatchEvent(new CustomEvent("oxi-problem", { detail: { code: (e && e.code) || "E-BROWSER" } }));
      return h("div", { class: "sx-msg sx-msg--err cv-err", role: "alert" },
        h("span", { text: (e && e.message) || String(e) }),
        e && e.hint ? h("span", { class: "cv-err__hint", text: e.hint }) : null,
        h("code", { class: "cv-err__code", text: (e && e.code) || "E-BROWSER" }),
        window.OXI_CONNECT ? window.OXI_CONNECT.reportButton((e && e.code) || "E-BROWSER", e && e.message) : null);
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
              `${r.pages ? `${r.pages} images` : labelOf(r.from)} → ${r.files.length > 1 ? `${r.files.length} × ` : ""}${labelOf(r.files[0].format || r.to)} · ${fmtBytes(r.inSize || it.file.size)} → ${fmtBytes(outSize)}`,
              r.module ? h("span", { class: "cv-muted", text: ` · engine ${r.module}` }) : null),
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
