/* Oxibench · the chain of steps shared by Studio, Batch and Watch, in the desktop app only (docs/desktop.md).
 *
 * OXI_NATIVE.chain: what each kind of file can become or go through (curated first, everything else under "More"),
 * the controls of a step, and the same chain as an engine job, a command line and a recipe. No screens here except the
 * step controls. Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || N.chain) return;
  const el = (...a) => window.OXI_SHELL.el(...a);
  const W = () => window.OXI_WASM_BRIDGE;
  const names = () => window.OXI_CONVERT._names; // { F: fmt -> [label, group, class], GROUPS, EXT }

  /* ------------------------------------------------------------------ kinds of files */
  const TABLE = new Set(["xlsx", "xls", "ods", "csv", "tsv", "parquet"]);
  const SLIDES = new Set(["pptx", "odp"]);
  const TEXT = new Set(["txt", "markdown", "html", "typst", "json", "ndjson", "yaml", "toml", "xml", "csv", "tsv", "srt", "vtt"]);
  const GROUP_KIND = { Images: "image", Audio: "audio", Video: "video", Archives: "archive", Fonts: "font", Documents: "doc", "Spreadsheets & data": "data" };
  function kindOf(fmt) {
    if (!fmt) return "other";
    if (fmt === "pdf") return "pdf";
    if (fmt === "svg") return "svg";
    if (TABLE.has(fmt)) return "table";
    if (SLIDES.has(fmt)) return "slides";
    const f = names().F[fmt];
    return (f && GROUP_KIND[f[1]]) || (/^text/.test(fmt) ? "doc" : "other");
  }
  const isText = (fmt) => TEXT.has(fmt);
  const KINDS = [["pdf", "PDFs"], ["image", "Images"], ["doc", "Documents"], ["table", "Spreadsheets"], ["slides", "Slides"], ["audio", "Audio"], ["video", "Video"], ["data", "Data files"], ["archive", "Archives"], ["font", "Fonts"]];
  const KIND_FORMAT = { pdf: "pdf", image: "png", svg: "svg", doc: "docx", table: "xlsx", slides: "pptx", audio: "wav", video: "mp4", data: "json", archive: "zip", font: "ttf" };

  /* ------------------------------------------------------------------ the curated set
   * kind -> { to: formats in the order people want them, edit, combine, protect, inspect: tool ids } */
  const VISION = N.vision !== false;
  const SET = {
    pdf: { to: ["docx", "png", "jpeg", "svg", "markdown", "txt", "html", "xlsx"], edit: ["pdf.compress", VISION ? "apple.ocr-pdf" : "pdf.ocr", "pdf.rotate", "pdf.crop", "pdf.watermark", "pdf.page-numbers", "pdf.flatten", "pdf.to-pdfa"], combine: ["pdf.merge", "pdf.split", "pdf.extract-pages", "pdf.reorder"], protect: ["pdf.protect", "pdf.unlock", "pdf.redact", "pdf.strip"], inspect: ["pdf.extract-text", "pdf.extract-tables", "pdf.extract-images", "pdf.metadata", "pdf.validate"] },
    image: { to: ["jpeg", "png", "webp", "avif", "pdf", "svg", "gif", "tiff", "heic"], edit: ["image.resize", "image.compress", ...(VISION ? ["apple.remove-bg"] : ["ml.remove-bg"]), "image.crop", "image.rotate", "image.flip", "image.color-convert", ...(VISION ? ["apple.deskew"] : []), "ml.upscale", "image.trace"], combine: ["pdf.from-images", "image.contact-sheet", "image.montage", "image.frames-join"], protect: ["image.strip", "crypto.encrypt"], inspect: [...(VISION ? ["apple.ocr", "apple.barcode"] : ["ml.ocr"]), "crypto.hash"] },
    svg: { to: ["png", "pdf", "jpeg", "webp"], edit: [], combine: [], protect: ["crypto.encrypt"], inspect: ["crypto.hash"] },
    doc: { to: ["pdf", "docx", "markdown", "html", "odt", "txt", "epub", "rtf"], edit: ["office.find-replace", "text.normalize", "text.line-endings"], combine: ["office.merge", "office.compare-markup"], protect: ["office.strip", "crypto.encrypt"], inspect: ["office.stats", "office.extract-text", "office.extract-images"] },
    slides: { to: ["pdf", "png", "odp", "pptx"], edit: [], combine: ["slides.merge"], protect: ["slides.strip", "crypto.encrypt"], inspect: ["slides.outline", "slides.extract-notes", "slides.extract-text", "slides.extract-images", "slides.stats"] },
    table: { to: ["xlsx", "csv", "json", "parquet", "ods", "pdf", "html"], edit: ["sheet.clean", "sheet.dedupe", "sheet.sort", "sheet.filter", "sheet.select", "sheet.head"], combine: ["sheet.merge", "sheet.split"], protect: ["sheet.strip", "crypto.encrypt"], inspect: ["sheet.stats", "sheet.schema"] },
    data: { to: ["json", "yaml", "toml", "csv", "xlsx", "xml"], edit: ["data.format", "data.minify", "data.sort-keys", "data.query"], combine: ["data.merge", "data.diff"], protect: ["crypto.encrypt"], inspect: ["data.validate", "crypto.hash"] },
    audio: { to: ["mp3", "wav", "flac", "ogg", "opus"], edit: ["audio.normalize", "audio.trim", "audio.gain", "audio.fade", "audio.silence-trim", "audio.resample", "audio.channels"], combine: ["audio.concat"], protect: ["audio.strip", "crypto.encrypt"], inspect: ["ml.transcribe", "audio.loudness", "audio.tags", "audio.waveform"] },
    video: { to: [], edit: ["video.trim", "video.to-gif", "video.extract-audio", "video.thumbnail", "video.remux"], combine: ["video.concat", "video.replace-audio"], protect: ["video.strip", "crypto.encrypt"], inspect: ["ml.transcribe", "video.metadata"] },
    archive: { to: ["zip", "tgz", "7z", "tzst"], edit: ["archive.extract"], combine: [], protect: ["archive.protect", "archive.unlock", "archive.strip"], inspect: ["archive.list", "archive.test", "crypto.hash"] },
    font: { to: ["woff2", "woff", "ttf", "otf"], edit: ["font.subset", "font.rename", "font.split"], combine: [], protect: [], inspect: ["font.inspect", "font.validate", "font.coverage"] },
    other: { to: [], edit: ["archive.create"], combine: [], protect: ["crypto.encrypt", "crypto.decrypt"], inspect: ["crypto.hash", "text.encoding-detect"] },
  };
  const TABS = [["convert", "Convert"], ["edit", "Edit"], ["combine", "Combine"], ["protect", "Protect"], ["inspect", "Inspect"]];
  const tabName = (tab, kind) => (tab === "combine" && kind === "pdf" ? "Pages" : TABS.find(([t]) => t === tab)[1]);
  /** The families whose other tools show under "More" for a kind. */
  const MORE = { pdf: ["pdf", "render"], image: ["image", "ml", "apple"], doc: ["office", "text"], slides: ["slides"], table: ["sheet"], data: ["data", "text"], audio: ["audio"], video: ["video"], archive: ["archive"], font: ["font"], svg: ["render"], other: [] };
  const HIDDEN = /^(crypto\.keygen|crypto\.strip|pdf\.ocr|pdf\.linearize|render\.|ml\.(ocr|remove-bg)$)/; // doubles of a curated tool, or not a step
  const HIDDEN_OPTS = new Set(["model_dir", "schema_version", "page_separator"]);

  /* ------------------------------------------------------------------ words: [name, what it does] */
  const WORD = {
    "pdf.compress": ["Compress", "Smaller file, same pages"], "apple.ocr-pdf": ["Make searchable", "Adds a text layer to scans"], "pdf.ocr": ["Make searchable", "Adds a text layer to scans"],
    "pdf.rotate": ["Rotate pages", "By 90, 180 or 270 degrees"], "pdf.crop": ["Crop pages", "Trim the margins"], "pdf.watermark": ["Watermark", "Stamp text across pages"], "pdf.page-numbers": ["Page numbers", "Number every page"],
    "pdf.flatten": ["Flatten form", "Turn form fields into page content"], "pdf.to-pdfa": ["PDF/A", "For long-term archives"], "pdf.merge": ["Merge", "Join files in the order listed"], "pdf.split": ["Split", "One file per page or range"],
    "pdf.extract-pages": ["Keep pages", "Only the pages you list"], "pdf.reorder": ["Reorder pages", "Give the new order"], "pdf.protect": ["Add a password", "AES-256 encryption"], "pdf.unlock": ["Remove the password", "You need to know it"],
    "pdf.redact": ["Redact", "Removes the text itself, for good"], "pdf.strip": ["Remove metadata", "Author, dates, scripts, attachments"], "pdf.extract-text": ["Extract text", "In reading order"], "pdf.extract-tables": ["Extract tables", "As sheets"],
    "pdf.extract-images": ["Extract images", "As stored in the file"], "pdf.metadata": ["Metadata", "Title, author, dates"], "pdf.validate": ["Check structure", "Finds damage and PDF/A problems"],
    "image.resize": ["Resize", "By size or scale"], "image.compress": ["Compress", "To a quality or a file size"], "apple.remove-bg": ["Remove background", "Finds the subject on this Mac"], "ml.remove-bg": ["Remove background", "Local AI model"],
    "image.crop": ["Crop", "To a rectangle in pixels"], "image.rotate": ["Rotate", "Any angle"], "image.flip": ["Flip", "Mirror the picture"], "image.color-convert": ["Colour", "sRGB, greyscale, bit depth"], "apple.deskew": ["Straighten document", "Flattens a photographed page"],
    "ml.upscale": ["Upscale", "2× or 4× with a local AI model"], "image.trace": ["Trace to SVG", "Vector shapes from pixels"], "pdf.from-images": ["Make a PDF", "One picture per page"], "image.contact-sheet": ["Contact sheet", "Thumbnails in a grid"],
    "image.montage": ["Montage", "Full-size grid, row or column"], "image.frames-join": ["Animate", "One frame per picture"], "image.strip": ["Remove metadata", "EXIF, GPS, content credentials"],
    "apple.ocr": ["Read text", "Apple Vision, on this Mac"], "ml.ocr": ["Read text", "Local AI model"], "apple.barcode": ["Read QR and barcodes", "Apple Vision, on this Mac"], "crypto.hash": ["Checksum", "BLAKE3, SHA-256 and more"], "crypto.encrypt": ["Encrypt", "age, with a passphrase"], "crypto.decrypt": ["Decrypt", "An age file"],
    "office.find-replace": ["Find and replace", "Keeps the formatting"], "office.merge": ["Join documents", "In the order listed"], "office.compare-markup": ["Compare", "Marks what changed between two"], "office.strip": ["Remove metadata", "Author, revisions, thumbnail"], "office.stats": ["Count words", "Words, characters, paragraphs"], "office.extract-text": ["Extract text", "With footnotes"], "office.extract-images": ["Extract images", "Every embedded picture"],
    "text.normalize": ["Clean up text", "Unicode, spaces, final newline"], "text.line-endings": ["Line endings", "LF, CRLF or CR"], "text.encoding-detect": ["Detect encoding", "BOM, UTF-8, legacy"],
    "slides.merge": ["Join decks", "Keeps each layout"], "slides.strip": ["Remove metadata", "Author, revisions, thumbnail"], "slides.outline": ["Outline", "Titles and bullets as Markdown"], "slides.extract-notes": ["Speaker notes", "As plain text"], "slides.extract-text": ["Extract text", "Slide by slide"], "slides.extract-images": ["Extract images", "Original files"], "slides.stats": ["Count slides and words", ""],
    "sheet.clean": ["Clean up", "Spaces, empty cells, encodings"], "sheet.dedupe": ["Remove duplicates", "By all or chosen columns"], "sheet.sort": ["Sort", "By one or more columns"], "sheet.filter": ["Filter rows", "Keep rows that match"], "sheet.select": ["Choose columns", "Pick, reorder, rename"], "sheet.head": ["First rows", "Keep the top of each sheet"], "sheet.merge": ["Join tables", "By column name or as sheets"], "sheet.split": ["Split sheets", "One file per sheet"], "sheet.strip": ["Remove metadata", "Author, comments, thumbnail"], "sheet.stats": ["Statistics", "Min, max, mean per column"], "sheet.schema": ["Columns", "Names, types, empty cells"],
    "data.format": ["Pretty-print", "Indent and line breaks"], "data.minify": ["Minify", "Remove white space"], "data.sort-keys": ["Sort keys", "Alphabetically"], "data.query": ["Query", "Select with JSONPath"], "data.merge": ["Merge", "Later files win"], "data.diff": ["Compare", "What changed between two"], "data.validate": ["Validate", "Syntax or JSON Schema"],
    "audio.normalize": ["Normalize loudness", "To a LUFS target"], "audio.trim": ["Trim", "Keep one part"], "audio.gain": ["Volume", "Louder or quieter"], "audio.fade": ["Fade", "In and out"], "audio.silence-trim": ["Trim silence", "At both ends"], "audio.resample": ["Sample rate", "44.1, 48 kHz and others"], "audio.channels": ["Channels", "Mono, stereo, swap"], "audio.concat": ["Join", "End to end"], "audio.strip": ["Remove tags", "And cover art"], "audio.loudness": ["Measure loudness", "EBU R128"], "audio.tags": ["Tags", "Title, artist, album"], "audio.waveform": ["Waveform", "As a picture"],
    "ml.transcribe": ["Transcribe", "Text or subtitles, local AI model"], "ml.separate": ["Split a song", "Vocals, drums, bass, other"],
    "video.trim": ["Trim", "Cuts at keyframes, no re-encoding"], "video.to-gif": ["Make a GIF", "Scaled to GIF size"], "video.extract-audio": ["Extract audio", "Without re-encoding"], "video.thumbnail": ["Grab a frame", "As a picture"], "video.remux": ["Change container", "MP4, MOV, MKV, WebM"], "video.concat": ["Join", "Same codec, no re-encoding"], "video.replace-audio": ["Replace the sound", "Video first, then audio"], "video.strip": ["Remove metadata", "GPS, chapters, cover"], "video.metadata": ["Details", "Codecs, size, frame rate"],
    "archive.create": ["Pack", "ZIP, TAR, 7z and more"], "archive.extract": ["Extract", "Unsafe paths are refused"], "archive.protect": ["Add a password", "AES-256"], "archive.unlock": ["Remove the password", "You need to know it"], "archive.strip": ["Remove metadata", "Comments and times"], "archive.list": ["List files", "Sizes, times, encryption"], "archive.test": ["Test", "Checks every entry"],
    "font.subset": ["Subset", "Keep only the glyphs you need"], "font.rename": ["Rename", "In every name table"], "font.split": ["Split collection", "One file per face"], "font.inspect": ["Details", "Names, metrics, coverage"], "font.validate": ["Check", "Tables and checksums"], "font.coverage": ["Missing characters", "For a text you give"],
  };
  const UPPER = { pdf: "PDF", pdfa: "PDF/A", svg: "SVG", gif: "GIF", exif: "EXIF", ocr: "OCR", bg: "background", dpi: "DPI", icc: "ICC", db: "dB", fps: "FPS", id: "ID", bom: "BOM", crlf: "CRLF", lf: "LF", cr: "CR", srgb: "sRGB", rgb: "RGB", x: "X", y: "Y" };
  const words = (id) => { const t = String(id).split(/[-_ ]/).map((w) => UPPER[w] || w).join(" "); return t[0].toUpperCase() + t.slice(1); };
  const nameOf = (id) => (WORD[id] ? WORD[id][0] : words(id.slice(id.indexOf(".") + 1)));
  const aboutOf = (id) => (WORD[id] ? WORD[id][1] : ((tools.get(id) || {}).summary || "").replace(/\s*[(:;].*$/, ""));
  const formatName = (f) => { const x = names().F[f]; return x ? x[0] : String(f).toUpperCase(); };
  const extOf = (f) => names().EXT[f] || f;

  /* ------------------------------------------------------------------ controls that read better than the raw schema
   * tool -> option -> { label, choices | slider: [min, max, unit] | unit | hint | placeholder | def | secret } ; $first: shown before "More options" */
  const PAGES = { label: "Pages", placeholder: "All, or 1-3, 7" };
  const FORM = {
    "*": { pages: PAGES, dpi: { label: "Resolution", choices: [["72", "72"], ["150", "150"], ["300", "300 DPI"]] }, orient: { label: "Follow camera rotation" }, background: { label: "Background" }, bom: { label: "Write a byte-order mark" } },
    "pdf.compress": { quality: { label: "Image quality", slider: [10, 100, "%"] }, max_dpi: { label: "Downsample images above", choices: [["96", "96"], ["150", "150"], ["300", "300 DPI"]] } },
    "pdf.rotate": { angle: { label: "Turn clockwise", choices: [["90", "90°"], ["180", "180°"], ["270", "270°"]] } },
    "pdf.watermark": { $first: ["text", "opacity", "size", "position"], opacity: { slider: [0.05, 1, "", 0.05] }, size: { slider: [12, 144, " pt"] }, scale: { label: "Logo scale", slider: [0.1, 1, "", 0.05] }, angle: { slider: [0, 90, "°"] }, behind: { label: "Behind the page content" } },
    "pdf.page-numbers": { $first: ["format", "position", "size"], format: { label: "Text", hint: "{n} is the page, {total} the count" }, size: { slider: [6, 24, " pt"] }, start: { label: "Start at" } },
    "pdf.crop": { $first: ["margin", "pages"], margin: { label: "Trim from each side", placeholder: "e.g. 20 or 10mm" }, rect: { label: "Or an exact rectangle" } },
    "pdf.split": { $first: ["every", "ranges"], every: { label: "Pages per file", placeholder: "1" }, ranges: { label: "Or ranges", placeholder: "1-3, 4-8" } },
    "pdf.extract-pages": { pages: { label: "Pages to keep", placeholder: "1-3, 7" } },
    "pdf.reorder": { order: { label: "New order", placeholder: "3,1,2 or reverse" } },
    "pdf.protect": { $first: ["user_password", "no_print", "no_copy", "no_modify"], user_password: { label: "Password", secret: true, need: true }, owner_password: { label: "Owner password", secret: true }, no_print: { label: "Forbid printing" }, no_copy: { label: "Forbid copying text" }, no_modify: { label: "Forbid editing" } },
    "pdf.redact": { $first: ["text", "ignore_case"], text: { label: "Remove this text", placeholder: "A name, a number…" }, ignore_case: { label: "Ignore upper and lower case" }, rect: { label: "Or areas" } },
    "pdf.to-pdfa": { strict: { label: "Stop if anything cannot be converted" } },
    "pdf.from-images": { page_size: { label: "Page size", choices: [["fit", "Picture"], ["a4", "A4"], ["letter", "Letter"]] } },
    "image.resize": { $first: ["width", "height", "fit", "no_upscale"], width: { unit: "px" }, height: { unit: "px" }, scale: { label: "Or scale", placeholder: "0.5 is half" }, fit: { choices: [["contain", "Fit"], ["cover", "Fill"], ["stretch", "Stretch"]] }, no_upscale: { label: "Never enlarge", def: true }, filter: { label: "Resampling" }, $need: ["width", "height", "scale"], $needText: "Enter a width, a height or a scale." },
    "image.compress": { $first: ["quality", "target_size"], quality: { slider: [10, 100, "%"], def: 80 }, target_size: { label: "Or a file size", placeholder: "e.g. 500KB" } },
    "image.rotate": { angle: { label: "Clockwise", choices: [["90", "90°"], ["180", "180°"], ["270", "270°"]], def: "90" }, expand: { label: "Grow the canvas to fit" } },
    "image.flip": { direction: { choices: [["horizontal", "Left–right"], ["vertical", "Up–down"], ["both", "Both"]] } },
    "image.color-convert": { space: { label: "Colour space", choices: [["keep", "Keep"], ["srgb", "sRGB"], ["gray", "Grey"], ["rgb", "RGB"]] }, depth: { label: "Bit depth", choices: [["keep", "Keep"], ["8", "8"], ["16", "16"]] }, alpha: { label: "Transparency", choices: [["keep", "Keep"], ["add", "Add"], ["remove", "Remove"]] } },
    "image.crop": { width: { unit: "px" }, height: { unit: "px" }, x: { label: "From the left", unit: "px" }, y: { label: "From the top", unit: "px" } },
    "image.trace": { $first: ["preset", "max_colors"], preset: { label: "Style", choices: [["poster", "Poster"], ["bw", "Black & white"], ["photo", "Photo"]] }, max_colors: { label: "Colours" } },
    "image.strip": { keep_icc: { label: "Keep the colour profile" }, keep_orientation: { label: "Keep the rotation" }, reencode: { label: "Re-encode the pixels" } },
    "image.contact-sheet": { columns: { slider: [1, 12, ""] }, cell: { label: "Thumbnail size", unit: "px" }, spacing: { unit: "px" } },
    "apple.remove-bg": { threshold: { label: "Hard edge above", placeholder: "Soft edges" }, background: { label: "Fill behind", placeholder: "Transparent" } },
    "apple.deskew": { enhance: { label: "Clean up contrast", def: true } },
    "apple.ocr": { $first: ["languages", "level"], level: { choices: [["accurate", "Accurate"], ["fast", "Fast"]] }, languages: { placeholder: "Automatic, or en-US, ar-SA" }, correction: { label: "Correct spelling" } },
    "apple.ocr-pdf": { $first: ["languages", "level"], level: { choices: [["accurate", "Accurate"], ["fast", "Fast"]] }, languages: { placeholder: "Automatic, or en-US, ar-SA" }, correction: { label: "Correct spelling" } },
    "audio.normalize": { target: { label: "Target", choices: [["-14", "−14 streaming"], ["-16", "−16 podcast"], ["-23", "−23 broadcast"]] }, true_peak: { label: "True-peak ceiling", unit: "dBTP" } },
    "audio.gain": { db: { label: "Change", slider: [-24, 24, " dB"], def: 3 } },
    "audio.trim": { start: { placeholder: "0:00" }, end: { placeholder: "End of file" }, duration: { label: "Or length", placeholder: "e.g. 30" }, $need: ["start", "end", "duration"], $needText: "Enter a start, an end or a length." },
    "audio.fade": { fade_in: { label: "Fade in", placeholder: "Seconds" }, fade_out: { label: "Fade out", placeholder: "Seconds" }, curve: { choices: [["linear", "Linear"], ["equal-power", "Equal power"]] }, $need: ["fade_in", "fade_out"], $needText: "Enter a fade-in or a fade-out." },
    "audio.silence-trim": { threshold: { label: "Silence is below", slider: [-80, -20, " dB"] } },
    "audio.resample": { rate: { label: "Rate", choices: [["44100", "44.1"], ["48000", "48"], ["96000", "96 kHz"]], def: "48000" } },
    "audio.channels": { mode: { choices: [["mono", "Mono"], ["stereo", "Stereo"], ["swap", "Swap L/R"], ["select", "Pick"]], def: "mono" } },
    "video.trim": { start: { placeholder: "0:00" }, end: { placeholder: "End of file" }, duration: { label: "Or length", placeholder: "e.g. 30" }, $need: ["start", "end", "duration"], $needText: "Enter a start, an end or a length." },
    "video.to-gif": { start: { placeholder: "0:00" }, duration: { label: "Length", placeholder: "Whole video" }, fps: { label: "Frames per second", choices: [["10", "10"], ["15", "15"], ["25", "25"]] }, width: { choices: [["320", "320"], ["480", "480"], ["640", "640 px"]] } },
    "video.thumbnail": { time: { label: "At second" } },
    "video.remux": { format: { choices: [["mp4", "MP4"], ["mov", "MOV"], ["mkv", "MKV"], ["webm", "WebM"]], def: "mp4" } },
    "sheet.sort": { by: { label: "Columns", placeholder: "name, -date", hint: "A minus sorts from high to low" } }, "sheet.filter": { expr: { label: "Keep rows where", placeholder: "price > 10 and city = 'Rome'" } }, "sheet.select": { columns: { placeholder: "name, price" } }, "sheet.head": { rows: { label: "Rows" } }, "sheet.dedupe": { columns: { placeholder: "All columns" }, keep: { choices: [["first", "First"], ["last", "Last"]] } }, "sheet.merge": { mode: { choices: [["append", "One table"], ["sheets", "Separate sheets"]] } },
    "data.query": { path: { label: "JSONPath", placeholder: "$.items[*].name" } }, "data.format": { indent: { slider: [0, 8, " spaces"] } },
    "office.find-replace": { $first: ["find", "replace", "ignore_case"], replace: { label: "Replace with" }, ignore_case: { label: "Ignore upper and lower case" }, whole_word: { label: "Whole words only" }, regex: { label: "Regular expression" } },
    "text.line-endings": { to: { label: "Use", choices: [["lf", "LF"], ["crlf", "CRLF"], ["cr", "CR"]] } },
    "crypto.hash": { algorithm: { label: "Algorithms", placeholder: "blake3, sha256" } },
    "archive.create": { $first: ["format", "level"] }, "archive.extract": { $first: ["include", "on_collision"] },
    "font.subset": { $first: ["preset", "text"], text: { label: "Characters" } },
    quality: { slider: [1, 100, "%"] }, // an encoder's
  };
  const formOf = (id, key) => ({ ...(id.includes(".encode.") && key === "quality" ? FORM.quality : null), ...(FORM["*"][key] || null), ...((FORM[id] || {})[key] || null) });

  /* ------------------------------------------------------------------ the engine's own list */
  let tools = new Map(), manifest = null, loading = null;
  const ready = () => (loading = loading || Promise.all([N.call("engine.tools"), W().loadManifest()]).then(([t, m]) => { tools = new Map(t.tools.map((x) => [x.id, x])); manifest = m; }));
  const encoderOf = (fmt) => [...tools.values()].find((t) => t.role === "encode" && t.id.endsWith(`.encode.${fmt}`)) || null;
  const many = (id) => { const t = tools.get(id); return Boolean(t) && t.input_arity === "many" && !/^(archive\.create|crypto\.(decrypt|verify)|pdf\.(from-images|watermark|sign-visual)|data\.validate)$/.test(id); };

  /** What a kind of file can go through: { convert: { top, rest }, edit, combine, protect, inspect: { top, rest } }. */
  function offer(kind, fmt) {
    const set = SET[kind] || SET.other, have = (id) => tools.has(id);
    const listed = new Set(Object.values(set).flat());
    const out = { convert: targets(set.to, fmt || KIND_FORMAT[kind]) };
    for (const t of ["edit", "combine", "protect", "inspect"]) out[t] = { top: set[t].filter(have), rest: [] };
    const fam = MORE[kind] || [];
    for (const t of tools.values()) {
      if (!["transform", "inspect"].includes(t.role) || !fam.includes(t.id.split(".")[0]) || listed.has(t.id) || HIDDEN.test(t.id)) continue;
      const verb = t.id.slice(t.id.indexOf(".") + 1);
      const tab = t.role === "inspect" || /^extract/.test(verb) ? "inspect" : t.input_arity === "many" || /split|join|merge/.test(verb) ? "combine" : /strip|protect|sign/.test(verb) ? "protect" : "edit";
      out[tab].rest.push(t.id);
    }
    return out;
  }
  function targets(order, fmt) {
    const native = manifest.modules[0];
    const can = new Set((native.routes[fmt] || []).map((r) => r.replace(/^~/, "")));
    can.add(fmt);
    const all = [...can].filter((f) => names().F[f] && encoderOf(f) || (can.has(f) && order.includes(f)));
    const top = order.filter((f) => can.has(f) && f !== fmt);
    const rest = all.filter((f) => !top.includes(f) && f !== fmt).sort((a, b) => names().GROUPS.indexOf((names().F[a] || [])[1]) - names().GROUPS.indexOf((names().F[b] || [])[1]));
    return { top, rest };
  }

  /* ------------------------------------------------------------------ the chain itself: one, for every station */
  const st = { steps: [], to: "", toValues: {}, name: "", from: "" }; // steps: [{ id, values, password }]; from: the format of the files, when they share one
  const listeners = new Set();
  const changed = (what) => { for (const f of [...listeners]) f(what); };
  const problem = (message) => Object.assign(new Error(message), { code: "E-CHAIN" });

  /* ------------------------------------------------------------------ the converter's own options (convert.js) */
  /** The format they can go by: the one the files share, still the same after the steps. "" when unknown. */
  const sharedFrom = () => {
    const from = st.source ? st.source() : "";
    if (!from || !st.to || from === st.to) return "";
    return st.steps.every((s) => { const t = tools.get(s.id); return t && t.input === t.output; }) ? from : "";
  };
  const sharedKeys = (from) => (from ? window.OXI_CONVERT.optionKeys(st.to, [from]) : []);
  const sharedValues = () => (st.toValues.shared = st.toValues.shared || {});
  /** The settings shown for the chosen target: the converter's controls, then what only the encoder has. */
  function settings(onChange) {
    const from = sharedFrom(), keys = sharedKeys(from), enc = encoderOf(st.to);
    const form = keys.length ? window.OXI_CONVERT.optionForm(keys, sharedValues(), onChange) : null;
    // With the converter's controls up, a document option they leave out has no use here (a text size for a workbook).
    const taken = new Set(keys.length ? [...window.OXI_CONVERT.engineNames(keys), ...window.OXI_CONVERT.docNames()] : []);
    const own = enc && enc.options ? { ...enc.options, properties: Object.fromEntries(Object.entries(enc.options.properties || {}).filter(([k]) => !taken.has(k))) } : null;
    const rest = own ? fields(enc.id, own, st.toValues, onChange) : [];
    return form && form.childElementCount ? [form, ...rest] : rest;
  }

  function optsOf(id, schema, values) {
    const out = {}, title = id.includes(".encode.") ? formatName(id.split(".").pop()) : nameOf(id);
    const form = FORM[id] || {};
    for (const [k, p] of Object.entries((schema && schema.properties) || {})) {
      let v = values[k];
      if (typeof v === "string") v = v.trim();
      if (v == null || v === "") {
        if ((schema.required || []).includes(k) || (form[k] && form[k].need)) throw problem(`${title}: fill in “${labelOf(id, k)}”.`);
        continue;
      }
      if (v === false && p.default == null) continue;
      if (p.default != null && String(v) === String(p.default)) continue;
      if (p.type === "integer" || p.type === "number") {
        const n = Number(String(v).replace(",", "."));
        const l = labelOf(id, k);
        if (!Number.isFinite(n) || (p.type === "integer" && !Number.isInteger(n))) throw problem(`${title}: “${l}” must be a ${p.type === "integer" ? "whole " : ""}number.`);
        if (p.minimum != null && n < p.minimum) throw problem(`${title}: “${l}” must be ${p.minimum} or more.`);
        if (p.maximum != null && n > p.maximum) throw problem(`${title}: “${l}” must be ${p.maximum} or less.`);
        v = n;
      } else if (p.type === "array") {
        const num = p.items && /number|integer/.test(p.items.type);
        v = String(v).split(",").map((x) => x.trim()).filter(Boolean).map((x) => (num ? Number(x) : x));
        if (num && v.some((x) => !Number.isFinite(x))) throw problem(`${title}: “${labelOf(id, k)}” must be numbers separated by commas.`);
      }
      out[k] = v;
    }
    if (form.$need && !form.$need.some((k) => out[k] != null)) throw problem(form.$needText);
    return out;
  }
  const NEEDS_PASSWORD = /^(archive\.(unlock|protect)|crypto\.(encrypt|decrypt)|pdf\.unlock)$/;
  const labelOf = (id, k) => formOf(id, k).label || words(k);

  /** A tool that works on a file's bytes cannot follow one that hands on pixels, samples or cells: they are written
   *  as a file in between. In the format of the source, or without loss when the chain ends in another format. */
  const LOSSLESS = { "<raster>": "png", "<audio>": "wav", "<doc>": "docx", "<table>": "xlsx", "<data>": "json" };
  function bridge(from, to) {
    if (!LOSSLESS[from] || !to || to.startsWith("<")) return null;
    const enc = (f) => { const e = f && encoderOf(f); return e && e.input === from ? { tool: e.id } : null; };
    return to === "*" ? (st.to ? null : enc(st.from)) || enc(LOSSLESS[from]) : enc(to);
  }

  /** The job the engine runs. Throws a sentence that says what is missing. */
  function job() {
    const out = {}, steps = [];
    for (const s of st.steps) {
      const t = tools.get(s.id);
      if (!t) throw problem(`${s.id} is not in this version.`);
      if (NEEDS_PASSWORD.test(s.id)) {
        if (!s.password && !(s.id === "crypto.encrypt" && s.values.recipients) && s.id !== "crypto.decrypt") throw problem(`${nameOf(s.id)}: enter the password.`);
        if (s.password) out.password = s.password;
      }
      const opts = optsOf(s.id, t.options, s.values), before = steps.length && tools.get(steps[steps.length - 1].tool);
      const between = before && before.role === "transform" && bridge(before.output, t.input);
      if (between) steps.push(between);
      steps.push(Object.keys(opts).length ? { tool: s.id, opts } : { tool: s.id });
    }
    if (st.to) {
      out.format = st.to;
      const enc = encoderOf(st.to);
      let opts = enc ? optsOf(enc.id, enc.options, st.toValues) : {};
      const from = sharedFrom();
      if (sharedKeys(from).length) {
        let made;
        try { made = window.OXI_CONVERT.jobFor(from, st.to, sharedValues()); } catch (e) { throw problem(e.message); }
        opts = { ...made.convert_opts, ...opts };
        if (made.pipeline) steps.push(...made.pipeline.steps);
      }
      if (Object.keys(opts).length) out.convert_opts = opts;
    }
    if (!steps.length && !out.format) throw problem("");
    if (steps.length) out.pipeline = { steps };
    return out;
  }
  const empty = () => !st.steps.length && !st.to;
  /** "Resize, then WebP": the chain in words. */
  const say = (j) => {
    const list = j ? ((j.pipeline && j.pipeline.steps) || []).filter((s) => !s.tool.includes(".encode.")).map((s) => nameOf(s.tool)) : st.steps.map((s) => nameOf(s.id));
    const to = j ? j.format : st.to;
    if (to) list.push(formatName(to));
    return list.map((x, i) => (i ? x[0].toLowerCase() === x[0] || /^[A-Z]{2}|[a-z][A-Z]/.test(x) ? x : x[0].toLowerCase() + x.slice(1) : x)).join(", then ");
  };
  const secret = (s) => /password/.test(s);
  function masked(j) { return JSON.parse(JSON.stringify(j, (k, v) => (secret(k) && typeof v === "string" ? "•••" : v))); }

  /* ------------------------------------------------------------------ the same chain for the terminal */
  const quoted = (s) => (/^[A-Za-z0-9./_+-]+$/.test(s) ? s : !s.includes("'") && /[$`\\!]/.test(s) ? `'${s}'` : `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  const inFilter = (s) => (s === "" || /[|,=: '"]/.test(s) ? (s.includes("'") ? `"${s}"` : `'${s}'`) : s);
  const textOf = (v) => (Array.isArray(v) ? v.join(";") : String(v));
  /** The job's options the target's encoder has, as a step; the rest belong to the steps on the way (--opt). */
  const split = (j) => {
    const enc = j.format && j.convert_opts ? encoderOf(j.format) : null, own = {}, other = {};
    for (const [k, v] of Object.entries(j.convert_opts || {})) (enc && ((enc.options || {}).properties || {})[k] ? own : other)[k] = v;
    return { enc, own, other };
  };
  const withEncoder = (j) => { const steps = ((j.pipeline && j.pipeline.steps) || []).slice(), { enc, own } = split(j); if (enc && Object.keys(own).length) steps.push({ tool: enc.id, opts: own }); return steps; };
  function command(j, inputs) {
    const steps = withEncoder(j), list = inputs.length ? inputs : ["input.pdf"], name = list[0];
    const filter = steps.map((s) => { const o = Object.entries(s.opts || {}); return s.tool + (o.length ? `:${o.map(([k, v]) => `${k}=${secret(k) ? "PASSWORD" : inFilter(textOf(v))}`).join(",")}` : ""); }).join(" | ");
    const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name;
    const last = steps.length ? tools.get(steps[steps.length - 1].tool) : null;
    const one = last && /^[a-z0-9]+$/.test(last.output || "") ? last.output : null;
    const ext = j.format ? extOf(j.format) : one ? extOf(one) : dot > 0 ? name.slice(dot + 1) : "bin";
    const out = `${stem}.${ext}` === name ? `${stem}-out.${ext}` : `${stem}.${ext}`;
    const reads = last && last.role === "inspect";
    return ["oxi", ...list.map(quoted), ...(filter ? ["-f", quoted(filter)] : []), ...Object.entries(split(j).other).flatMap(([k, v]) => ["--opt", quoted(`${k}=${textOf(v)}`)]), ...(reads ? ["--json"] : [quoted(out)]), ...(j.password ? ["--password"] : [])].join(" ");
  }
  const yamlOf = (v) => (typeof v === "string" ? (/^[A-Za-z][A-Za-z0-9 ._/-]*$/.test(v) && !/^(true|false|yes|no|on|off|null)$/i.test(v) && !/\s$/.test(v) ? v : JSON.stringify(v)) : Array.isArray(v) ? `[${v.map(yamlOf).join(", ")}]` : String(v));
  function recipe(j) {
    const steps = withEncoder(j), out = ["version: 1", steps.length ? "steps:" : "steps: []"];
    for (const s of steps) {
      out.push(`  - tool: ${s.tool}`);
      const o = Object.entries(s.opts || {});
      if (o.length) out.push("    opts:", ...o.map(([k, v]) => `      ${k}: ${secret(k) ? "PASSWORD" : yamlOf(v)}`));
    }
    if (j.format) out.push(`output: ${j.format}`);
    const other = Object.entries(split(j).other);
    // A recipe holds steps only: the other conversion options go on the command line.
    if (other.length) out.push(`# run with: ${other.map(([k, v]) => `--opt ${quoted(`${k}=${textOf(v)}`)}`).join(" ")}`);
    return `${out.join("\n")}\n`;
  }

  /* ------------------------------------------------------------------ recipes: chains kept under a name */
  const KEEP = "oxi.recipes";
  const START = [
    { name: "Smaller PDFs", about: "Compress for sharing", kind: "pdf", steps: [["pdf.compress", {}]] },
    { name: "Photos for the web", about: "2000 px, WebP, no location", kind: "image", steps: [["image.resize", { width: "2000", height: "2000", no_upscale: true }], ["image.strip", {}]], to: "webp" },
    ...(VISION ? [{ name: "Scans to searchable PDF", about: "Straighten and read the text", kind: "image", steps: [["apple.deskew", { enhance: true }], ["apple.ocr-pdf", {}]] }] : []),
    { name: "Documents to PDF", about: "Word, Markdown, slides", kind: "doc", steps: [], to: "pdf" },
    { name: "Podcast audio", about: "−16 LUFS, trimmed, MP3", kind: "audio", steps: [["audio.silence-trim", {}], ["audio.normalize", { target: "-16" }]], to: "mp3" },
    { name: "Clean for sharing", about: "Remove hidden data from PDFs", kind: "pdf", steps: [["pdf.strip", {}]] },
  ];
  const mine = () => { try { return JSON.parse(localStorage.getItem(KEEP)) || []; } catch { return []; } };
  const keepMine = (l) => { try { localStorage.setItem(KEEP, JSON.stringify(l)); } catch { /* storage blocked */ } };
  const SECRET_OPTS = (id) => Object.keys(FORM[id] || {}).filter((k) => FORM[id][k] && FORM[id][k].secret);
  const recipes = {
    start: START, mine,
    use(r) {
      st.steps = r.steps.filter(([id]) => tools.has(id)).map(([id, values]) => ({ id, values: { ...values } }));
      st.to = r.to || ""; st.toValues = { ...(r.toValues || {}) }; st.name = r.name;
      changed("recipe");
    },
    /** Keeps the chain under a name. Passwords are never kept. */
    save(name, kind) {
      const steps = st.steps.map((s) => { const v = { ...s.values }; for (const k of SECRET_OPTS(s.id)) delete v[k]; return [s.id, v]; });
      keepMine([{ name, kind, steps, to: st.to, toValues: st.toValues }, ...mine().filter((r) => r.name !== name)]);
      st.name = name;
    },
    remove(name) { keepMine(mine().filter((r) => r.name !== name)); },
  };

  /* ------------------------------------------------------------------ controls */
  const seg = (label, choices, value, set) => {
    const box = el("div", { class: "sx-seg wk-segf", role: "group", "aria-label": label });
    const paint = () => { for (const b of box.children) b.setAttribute("aria-pressed", String(b.dataset.v === value)); };
    for (const [v, text] of choices) box.append(el("button", { type: "button", dataset: { v }, text, onClick: () => { value = v; paint(); set(v); } }));
    paint();
    return box;
  };
  /** The controls of a tool or an encoder. values is written as the person types; onChange after every change. */
  function fields(id, schema, values, onChange) {
    const props = Object.entries((schema && schema.properties) || {}).filter(([k]) => !HIDDEN_OPTS.has(k));
    const form = FORM[id] || {}, first = form.$first, required = (schema && schema.required) || [];
    const top = [], rest = [];
    for (const [k, p] of props) {
      const f = formOf(id, k), label = labelOf(id, k), def = f.def != null ? f.def : p.default;
      if (values[k] == null && f.def != null) values[k] = f.def; // our default, not the engine's: it must reach the job
      const now = values[k] != null ? values[k] : def;
      const set = (v) => { values[k] = v; onChange(); };
      const unit = f.unit ? el("i", { text: f.unit }) : null;
      let node;
      if (p.type === "boolean") {
        const input = el("input", { type: "checkbox", name: k, class: "wk-switch", role: "switch", checked: now === true });
        input.addEventListener("change", () => set(input.checked));
        node = el("label", { class: "wk-row" }, el("span", { text: label }), input);
      } else {
        let choices = f.choices || (p.enum ? p.enum.map((v) => [String(v), words(String(v))]) : null);
        // A value from a recipe that the short list does not have stays visible.
        if (choices && now != null && now !== "" && !choices.some(([v]) => v === String(now))) choices = [...choices, [String(now), String(now)]];
        if (choices && choices.length <= 4 && choices.reduce((n, c) => n + c[1].length, 0) <= 34) node = el("div", { class: "wk-f" }, el("span", { text: label }), seg(label, choices, now == null ? "" : String(now), set));
        else if (choices) {
          const sel = el("select", { name: k }, ...(now == null ? [el("option", { value: "", text: required.includes(k) ? "Choose…" : "Automatic" })] : []), ...choices.map(([v, t]) => el("option", { value: v, text: t })));
          sel.value = now == null ? "" : String(now);
          sel.addEventListener("change", () => set(sel.value));
          node = el("label", { class: "wk-f" }, el("span", { text: label }), sel);
        } else if (f.slider) {
          const [min, max, u, step] = f.slider, show = (v) => `${String(v).replace("-", "−")}${u}`;
          const at = now == null || now === "" ? null : Number(now);
          const out = el("output", { text: at == null ? "Automatic" : show(at) });
          const input = el("input", { type: "range", name: k, min: String(min), max: String(max), step: String(step || 1), value: String(at == null ? Math.round((min + max) * 0.8) : at), "aria-label": label });
          input.addEventListener("input", () => { out.textContent = show(input.value); set(input.value); });
          node = el("label", { class: "wk-f" }, el("span", {}, label, out), input);
        } else {
          const num = p.type === "integer" || p.type === "number";
          const input = el("input", { type: f.secret ? "password" : "text", name: k, value: Array.isArray(now) ? now.join(", ") : now == null ? "" : String(now), placeholder: f.placeholder || (required.includes(k) ? "Required" : ""), inputmode: num ? "decimal" : null, autocomplete: "off", spellcheck: "false" });
          input.addEventListener("input", () => set(input.value));
          node = el("label", { class: "wk-f" }, el("span", { text: label }), unit ? el("span", { class: "wk-unit" }, input, unit) : input);
        }
        if (f.hint) node.append(el("small", { text: f.hint }));
      }
      if (p.description) node.title = p.description.replace(/`/g, "");
      (required.includes(k) || (first ? first.includes(k) : top.length < 5) ? top : rest).push([k, node]);
    }
    if (first) top.sort((a, b) => (first.indexOf(a[0]) + 99) % 99 - (first.indexOf(b[0]) + 99) % 99);
    const out = top.map(([, n]) => n);
    if (rest.length) out.push(el("details", { class: "wk-more" }, el("summary", { text: "More options" }), ...rest.map(([, n]) => n)));
    return out;
  }
  function passwordField(step, onChange) {
    if (!NEEDS_PASSWORD.test(step.id)) return null;
    const input = el("input", { type: "password", name: "password", value: step.password || "", autocomplete: "off", spellcheck: "false" });
    input.addEventListener("input", () => { step.password = input.value; onChange(); });
    return el("label", { class: "wk-f" }, el("span", { text: "Password" }), input);
  }
  /** An engine error in the page's words. A hint in command-line syntax is left out: the panel has the raw one. */
  const plain = (e) => {
    const m = String((e && e.message) || e).replace(/`/g, "").replace(/^[a-z]/, (c) => c.toUpperCase()).replace(/([^.!?])$/, "$1.");
    return e && e.hint && !e.hint.includes("`") && !/--/.test(e.hint) ? `${m} ${e.hint.replace(/^[a-z]/, (c) => c.toUpperCase()).replace(/([^.!?])$/, "$1.")}` : m;
  };

  N.chain = { st, ready, listeners, changed, offer, kindOf, isText, KINDS, TABS, tabName, nameOf, aboutOf, formatName, extOf, many, job, empty, say, masked, command, recipe, recipes, fields, passwordField, encoderOf, plain, problem,
    settings, tool: (id) => tools.get(id), get tools() { return tools; }, formatOfName: (name) => W().formatOf(manifest, name) };
})();
