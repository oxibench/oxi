/* Oxibench Simple mode · tool catalog (data only, no DOM).
 * OXI_CATS: the 12 categories. icon = stroke path data on a 16×16 grid.
 * OXI_TOOLS: the tools that run in the browser (OXI_CLI_ONLY holds the command-line-only ones). kind = "<engine>:<mode>" picks the runner (OXI_ENGINES[engine]):
 *   most run in plain JS (simple-engines-*.js); "wasm:*" and "ml:*" run the Rust engine in a
 *   Web Worker (simple-engine-wasm.js); "apple:*" are macOS-only: they are left out of OXI_TOOLS.
 * slug = the tool's address on the website (last part of this file).
 * cli = the matching command of the real `oxi` binary (names from `oxi tools`).
 */
"use strict";

window.OXI_CATS = [
  { id: "studio", name: "Studio", cls: "c-studio", desc: "Full editors for photos, video, audio, PDFs, spreadsheets and documents, and a converter for any file",
    icon: ["M2.5 13.5 9 7l2 2-6.5 6.5h-2Z", "M10.5 3.5l2 2M9.2 4.8l1.8-1.8a1.4 1.4 0 0 1 2 2L11.2 6.8"] },
  { id: "pdf", name: "PDF", cls: "c-pdf", desc: "Merge, split, compress, protect and convert PDFs",
    icon: ["M4 1.5h5.5L13 5v9.5H4Z", "M9.5 1.5V5H13", "M6 9h5M6 11.5h3.5"] },
  { id: "image", name: "Images", cls: "c-image", desc: "Compress, convert, resize, crop and clean up photos",
    icon: ["M2 3.5h12v9H2Z", "M2 10.5l3.5-3.5 3 3 2-2 3.5 3.5", "M10.5 6.2a.7.7 0 1 0 0-.01"] },
  { id: "media", name: "Audio & Video", cls: "c-media", desc: "Trim, convert and clean up videos and audio, make GIFs, grab frames",
    icon: ["M2 3.5h12v9H2Z", "M6.5 6v4l3.5-2Z"] },
  { id: "docs", name: "Documents", cls: "c-docs", desc: "Word, Markdown and HTML conversions",
    icon: ["M3.5 1.5h9v13h-9Z", "M5.5 4.5h5M5.5 7h5M5.5 9.5h5M5.5 12h3"] },
  { id: "data", name: "Data & Sheets", cls: "c-data", desc: "JSON, CSV, YAML and TOML: format, convert, clean",
    icon: ["M2 2.5h12v11H2Z", "M2 6h12M2 9.5h12M6.5 2.5v11"] },
  { id: "archive", name: "Archives & Files", cls: "c-archive", desc: "Zip, unzip, inspect and compare any file",
    icon: ["M2 4.5h12v9.5H2Z", "M1.5 2h13v2.5h-13Z", "M6.5 7.5h3"] },
  { id: "privacy", name: "Privacy & Security", cls: "c-privacy", desc: "Passwords, encryption, checksums and redaction",
    icon: ["M8 1.5 13.5 3.5v4c0 3.3-2.3 5.8-5.5 7-3.2-1.2-5.5-3.7-5.5-7v-4Z", "M5.8 8l1.6 1.6L10.5 6.5"] },
  { id: "text", name: "Text & Writing", cls: "c-text", desc: "Count, clean, compare and restyle text",
    icon: ["M2.5 3.5h11M8 3.5v10M5.5 13.5h5"] },
  { id: "dev", name: "Developer", cls: "c-dev", desc: "Encoders, decoders, regex, cron and network helpers",
    icon: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 2.5 7 13.5"] },
  { id: "design", name: "Design & Color", cls: "c-design", desc: "Colors, contrast, gradients and CSS generators",
    icon: ["M8 1.5a6.5 6.5 0 1 0 0 13c1 0 1.5-.6 1.5-1.4 0-1-.9-1.3-.9-2.1 0-.8.6-1.3 1.4-1.3h1.6c1.6 0 2.9-1.3 2.9-2.9C14.5 4.2 11.6 1.5 8 1.5Z", "M4.8 7.2h.01M6.5 4.5h.01M9.8 4.5h.01"] },
  { id: "util", name: "QR & Utilities", cls: "c-util", desc: "QR codes, unit converters, timers and calculators",
    icon: ["M2 2h5v5H2ZM9 2h5v5H9ZM2 9h5v5H2Z", "M9.5 9.5h1.5v1.5M13.5 9.5v1M9.5 13.5h4M12 12v.01"] },
  { id: "apple", name: "AI, OCR & Vision", cls: "c-apple", desc: "Transcribe, split stems, upscale, OCR and remove backgrounds",
    icon: ["M8 1.5 9.4 5.6 13.5 7 9.4 8.4 8 12.5 6.6 8.4 2.5 7 6.6 5.6Z", "M12.5 11v3M11 12.5h3"] },
];

(function () {
  const T = [];
  // id, cat, name, desc, tags, kind, cli, extra
  const add = (id, cat, name, desc, tags, kind, cli, extra) => T.push(Object.assign({ id, cat, name, desc, tags, kind, cli }, extra || {}));
  const P = { popular: true };

  /* ---------------- Studio: editors and the universal converter (7) ---------------- */
  // "editor:*" kinds load site/editors/<name>.js on demand (editors/loader.js) and get a full-screen workspace.
  // No "New" badge on the Studio: seven badges in one group say nothing; Studio has its own home section.
  const ED = { layout: "editor", popular: true };
  add("convert-any", "studio", "Convert anything", "Turn any file into any format it can become, in one step or a chain.", "convert converter any format change file type x to y transform export pdf to png jpg image excel xlsx word docx powerpoint pptx csv json html markdown epub rtf", "convert:any", "oxi in.docx out.pdf", { popular: true });
  add("image-editor", "studio", "Image editor", "Layers, adjustments, crop, text and shapes. Export PNG, JPEG, WebP and more.", "photo picture edit crop filter adjust text layers draw annotate blur faces censor hide", "editor:image", "oxi image resize in.png --width 1200 -o out.png", ED);
  add("video-editor", "studio", "Video editor", "Cut and arrange clips, add titles, transitions and music. Export MP4, WebM or GIF.", "video edit timeline cut split trim merge join text music transitions crop rotate flip resize speed reverse", "editor:video", "oxi video trim in.mp4 --start 5 --end 20 -o clip.mp4", ED);
  add("pdf-editor", "studio", "PDF editor", "Edit text and pictures, rearrange pages, sign, fill forms and redact for real.", "pdf edit organize pages reorder sign signature annotate fill text", "editor:pdf", "oxi pdf merge a.pdf b.pdf -o merged.pdf", ED);
  add("audio-editor", "studio", "Audio editor", "Multitrack timeline: cut, fade, mix and add effects. Export MP3, WAV, FLAC and more.", "audio sound edit waveform cut trim fade volume join mp3 wav podcast", "editor:audio", "oxi audio trim in.wav --start 1 --end 9 -o clip.wav", ED);
  add("sheet-editor", "studio", "Spreadsheet editor", "Edit CSV, Excel and ODS sheets: formulas, sort, filter. Export XLSX, CSV and more.", "spreadsheet excel xlsx ods csv tsv table grid edit cells rows columns formula sort filter sheet", "editor:sheet", "oxi sheet sort data.csv --by price -o sorted.csv", ED);
  add("doc-editor", "studio", "Document editor", "Write Word, ODT, Markdown and HTML documents. Export DOCX, PDF, EPUB and more.", "document word docx odt rtf markdown md html write edit text rich text editor letter report", "editor:doc", "oxi report.md report.docx", ED);

  /* ---------------- PDF (16) ---------------- */
  // "pdf:*" kinds run in plain JS (simple-engines-pdf.js); "wasm:pdf" ones run the Rust engine in the browser (simple-engine-wasm.js).
  add("pdf-merge", "pdf", "Merge PDFs", "Combine several PDFs into one file, in the order you choose.", "combine join append pages", "pdf:merge", "oxi pdf merge a.pdf b.pdf -o merged.pdf", P);
  add("pdf-split", "pdf", "Split PDF", "Split a PDF into single pages or page ranges.", "pages separate extract range", "pdf:split", "oxi pdf split report.pdf -o pages/");
  add("pdf-compress", "pdf", "Compress PDF", "Shrink a PDF by recompressing its photos and data, with a choice of quality.", "smaller reduce size optimize", "wasm:pdf", "oxi pdf compress big.pdf -o small.pdf", P);
  add("pdf-rotate", "pdf", "Rotate PDF pages", "Turn every page, chosen pages, or each page its own way.", "turn orientation landscape", "pdf:rotate", "oxi pdf rotate scan.pdf --angle 90 -o rotated.pdf");
  add("pdf-watermark", "pdf", "Watermark PDF", "Stamp text such as CONFIDENTIAL, or a logo, across your pages.", "stamp draft confidential", "pdf:watermark", "oxi pdf watermark in.pdf --text CONFIDENTIAL -o marked.pdf");
  add("pdf-page-numbers", "pdf", "Add page numbers", "Number the pages of a PDF, at the top or bottom, in your format.", "paginate footer numbering", "pdf:numbers", "oxi pdf page-numbers in.pdf -o numbered.pdf");
  add("pdf-protect", "pdf", "Password-protect PDF", "Lock a PDF with a password using AES-256.", "lock encrypt password secure", "wasm:pdf", "oxi pdf protect in.pdf --password -o locked.pdf");
  add("pdf-unlock", "pdf", "Unlock PDF", "Remove the password from a PDF you can open.", "decrypt remove password", "wasm:pdf", "oxi pdf unlock locked.pdf --password -o open.pdf");
  add("pdf-extract-text", "pdf", "PDF to text", "Pull the plain text out of every page.", "extract copy words txt", "pdf:text", "oxi pdf extract-text report.pdf -o report.txt");
  add("pdf-images", "pdf", "Extract images from PDF", "Save every picture inside a PDF at its original size and quality.", "photos pictures jpg png save pull out export", "pdf:images", null);
  add("pdf-to-svg", "pdf", "PDF to SVG", "Turn PDF pages into crisp, scalable vector SVG files.", "vector convert svg", "wasm:pdf", "oxi pdf to-svg report.pdf -o pages/");
  add("pdf-to-word", "pdf", "PDF to Word", "Convert a PDF to an editable DOCX with headings, tables and images.", "docx convert editable", "wasm:pdf", "oxi report.pdf report.docx", P);
  add("images-to-pdf", "pdf", "Images to PDF", "Turn one or more PNG, JPG or WebP images into a clean multi-page PDF.", "jpg jpeg png webp photos scan combine album", "pdf:from-images", "oxi pdf merge a.png b.jpg -o album.pdf", { popular: true, badge: "NEW" });
  add("text-to-pdf", "pdf", "Text to PDF", "Turn plain text or Markdown notes into a clean, paginated PDF.", "txt markdown md notes print convert", "pdf:from-text", "oxi notes.txt notes.pdf");
  add("pdf-strip", "pdf", "Clean PDF metadata", "Remove author, XMP, JavaScript, attachments and thumbnails.", "privacy metadata author remove", "wasm:pdf", "oxi pdf strip in.pdf -o clean.pdf");
  add("pdf-info", "pdf", "PDF info & page count", "See a PDF's version, page count, title and encryption.", "inspect pages metadata check", "inspect:pdf", "oxi probe report.pdf");

  /* ---------------- Images (17) ---------------- */
  add("image-compress", "image", "Compress image", "Make photos smaller: set the quality or a target file size, and see the savings.", "smaller jpeg webp reduce optimize", "image:compress", "oxi image compress photo.jpg --quality 75 -o small.jpg", P);
  add("image-convert", "image", "Convert image", "Change between PNG, JPEG, WebP, BMP and ICO.", "png jpg webp bmp ico format", "image:convert", "oxi photo.png photo.webp", P);
  // The id keeps its old name (links, recents and favourites point at it); it now runs in the browser.
  add("apple-heic", "image", "HEIC to JPEG", "Turn iPhone photos (HEIC) into JPEG, PNG or WebP.", "heic heif iphone jpeg jpg convert photo apple", "image:heic", "oxi IMG_0001.heic IMG_0001.jpg", { popular: true, badge: "NEW" });
  add("image-resize", "image", "Resize image", "Resize by pixels, percent or a social media preset, with the aspect ratio locked.", "scale dimensions smaller bigger", "image:resize", "oxi image resize photo.jpg --width 1280 -o photo-1280.jpg", P);
  add("image-crop", "image", "Crop image", "Drag a crop box, free or locked to 1:1, 4:3, 16:9 and more.", "cut trim square aspect", "image:crop", "oxi image crop photo.jpg --x 0 --y 0 --width 1080 --height 1080 -o square.jpg");
  add("image-avatar", "image", "Circle avatar", "Cut a round profile picture with a transparent background.", "profile round circle crop", "image:circle", null);
  add("image-rounded", "image", "Rounded corners", "Give any image soft rounded corners on transparency.", "radius corners round", "image:rounded", null);
  add("image-rotate", "image", "Rotate & flip", "Rotate 90°, 180° or 270°, and mirror horizontally or vertically.", "turn mirror flip orientation", "image:rotate", "oxi image rotate photo.jpg --angle 90 -o rotated.jpg");
  add("image-filters", "image", "Photo filters", "Grayscale, sepia, invert, blur, brightness, contrast and duotone.", "effects black white sepia blur", "image:filters", "oxi image color-convert photo.jpg --space gray -o gray.jpg");
  add("img-to-svg", "image", "Image to SVG (Vectorize)", "Trace a PNG, JPG or logo into a crisp, editable SVG.", "vectorize trace vector svg logo png jpg potrace vtracer convert outline", "image:vectorize", "oxi logo.png logo.svg", { popular: true, badge: "NEW" });
  add("image-bg-remove", "image", "Remove solid background", "Make a white or one-colour background transparent. For people, use Lift Subject.", "transparent cutout white background windows linux u2netp", "image:bgremove", "oxi -X ml remove-background photo.jpg -o cutout.png --model u2netp", P);
  add("screenshot-studio", "image", "Screenshot Studio", "Frame a screenshot in a window with a gradient backdrop and shadow.", "mockup beautify frame window shadow", "image:screenshot", null, { popular: true, badge: "New" });
  add("image-watermark", "image", "Watermark image", "Stamp your name, a © line or a logo on photos, once or tiled.", "copyright stamp text overlay", "image:watermark", null);
  add("image-pixelate", "image", "Pixelate image", "Turn a whole picture into chunky pixels. To hide only part of it, use the Image editor.", "censor mosaic hide blur", "image:pixelate", null);
  add("image-palette", "image", "Extract color palette", "Find the dominant colors of a photo with HEX codes.", "colors dominant swatches hex", "image:palette", null);
  add("image-base64", "image", "Image to Base64", "Turn an image into a data URI you can paste into HTML or CSS.", "data uri embed inline", "image:base64", null);
  add("svg-to-png", "image", "SVG to PNG", "Render an SVG to a sharp PNG at 1×, 2× or 4×.", "vector raster export png", "image:svgpng", "oxi logo.svg logo.png");
  add("image-icon", "image", "Favicon & ICO maker", "Build a multi-size .ico favicon from any image.", "favicon ico icon 16 32 48", "image:ico", "oxi image icon-set logo.png --ico-sizes 16 --ico-sizes 32 --ico-sizes 48 -o icons/");

  /* ---------------- Audio & Video (20) ----------------
   * All "wasm:media": the Rust engine in the browser. Container tools (trim, convert, extract
   * audio, strip, info) copy the video without decoding it, so they work on HEVC too; the
   * frame tools decode H.264, VP8, VP9 and AV1 only. The engine reads MP3, M4A, AAC, WAV,
   * FLAC, Ogg and Opus, and writes WAV, MP3, FLAC, Ogg Vorbis and Opus. */
  const M = "wasm:media";
  add("video-trim", "media", "Trim video", "Cut a video to a start and end time without re-encoding.", "cut clip shorten mp4 mov webm mkv hevc iphone screen recording", M, "oxi video trim clip.mp4 --start 5 --end 20 -o short.mp4", { popular: true, badge: "NEW" });
  add("video-compress", "media", "Compress video", "Make a video smaller: pick 1080p, 720p or 480p.", "compress shrink reduce smaller size mb whatsapp email send share mp4 mov hevc iphone 720p 1080p resize video mute remove sound silent no audio", M, null, { popular: true, badge: "NEW" });
  add("video-convert", "media", "Convert video container", "Switch between MP4, MOV, MKV and WebM in seconds, without re-encoding.", "remux mp4 mov webm mkv convert container quicktime", M, "oxi video remux clip.mov --format mp4 -o clip.mp4");
  add("video-extract-audio", "media", "Extract audio from video", "Save the sound of a video as MP3, WAV or FLAC, or exactly as recorded.", "audio soundtrack mp3 wav flac mp4 mov m4a opus rip demux music song video to mp3 iphone", M, "oxi video extract-audio clip.mp4 -o clip.m4a", P);
  add("video-to-gif", "media", "Video to GIF", "Turn a few seconds of a video into an animated GIF, sized for sharing.", "gif animated meme clip convert", M, "oxi video to-gif clip.mp4 --start 0 --duration 3 -o clip.gif");
  add("video-thumbnail", "media", "Grab a frame", "Save one frame of a video as a PNG or JPEG thumbnail.", "thumbnail screenshot still poster frame png jpeg", M, "oxi video thumbnail clip.mp4 --time 3 -o frame.png");
  add("video-frames", "media", "Extract frames", "Save every Nth frame, or frames at chosen times, as images in a ZIP.", "frames images sequence png jpeg zip", M, "oxi video extract-frames clip.mp4 --step 30 -o frames/");
  add("video-strip", "media", "Remove video metadata", "Drop GPS location, device tags, chapters and cover art from a video.", "privacy gps location metadata clean iphone", M, "oxi video strip clip.mov -o clean.mov");
  add("video-info", "media", "Video info", "Duration, codecs, resolution, frame rate, audio and GPS of a video.", "metadata codec resolution fps duration probe inspect", M, "oxi video metadata clip.mp4");
  add("gif-to-video", "media", "GIF to MP4 / WebM", "Turn an animated GIF into a much smaller AV1 video.", "gif mp4 webm av1 convert animation", M, "oxi video from-gif anim.gif --format mp4 -o anim.mp4");
  add("audio-convert", "media", "Convert audio", "MP3, M4A, AAC, WAV, FLAC, Ogg or Opus to MP3, WAV, FLAC, Ogg Vorbis or Opus.", "mp3 m4a wav flac ogg opus convert voice memo", M, "oxi song.mp3 song.flac", P);
  add("audio-trim", "media", "Trim audio", "Keep the part of a song or recording between two times.", "cut clip shorten ringtone mp3 m4a wav", M, "oxi audio trim song.mp3 --start 0:30 --end 1:00 -o clip.wav");
  add("audio-fade", "media", "Fade in / fade out", "Fade the start and the end of a track, linear or equal-power.", "fade in out smooth ending", M, "oxi audio fade song.wav --fade-in 2 --fade-out 3 -o faded.wav");
  add("audio-volume", "media", "Change volume", "Make audio louder or quieter by a number of decibels.", "volume louder quieter gain boost db", M, "oxi audio gain song.wav --db 6 -o louder.wav");
  add("audio-normalize", "media", "Normalize loudness", "Set EBU R128 loudness for podcasts, streaming or broadcast.", "normalize loudness lufs podcast r128", M, "oxi audio normalize episode.wav --target -16 -o episode-16.wav");
  add("audio-silence", "media", "Cut silence", "Remove the silence at the start and end of a recording.", "silence trim quiet dead air", M, "oxi audio silence-trim memo.wav -o tight.wav");
  add("audio-resample", "media", "Sample rate & channels", "Change the sample rate, mix down to mono, or swap left and right.", "resample hz khz mono stereo channels downmix", M, "oxi audio resample song.wav --rate 48000 -o song-48k.wav");
  add("audio-tags", "media", "Edit audio tags", "Set title, artist, album, year and genre without re-encoding.", "id3 tags title artist album metadata mp3", M, "oxi audio set-tags song.mp3 --title 'My song' -o tagged.mp3");
  add("audio-strip", "media", "Remove audio metadata", "Remove every tag and the cover art, keeping the audio untouched.", "privacy tags id3 cover strip clean", M, "oxi audio strip song.mp3 -o clean.mp3");
  add("audio-info", "media", "Audio info & loudness", "Loudness (LUFS), true peak and tags of any audio file.", "loudness lufs peak tags metadata inspect", M, "oxi audio loudness song.mp3");
  add("audio-waveform", "media", "Audio waveform image", "Draw the waveform of a track as a PNG.", "waveform image png visual", M, "oxi audio waveform song.mp3 -o wave.png");

  /* ---------------- Documents (8) ---------------- */
  add("docx-to-pdf", "docs", "Word to PDF", "Convert a DOCX into a PDF that looks the same everywhere.", "docx word convert print", "wasm:docx", "oxi letter.docx letter.pdf", P);
  add("md-to-pdf", "docs", "Markdown to PDF", "Typeset a Markdown file as a clean PDF.", "markdown md print", "wasm:md", "oxi notes.md notes.pdf");
  add("docx-to-md", "docs", "Word to Markdown", "Turn a DOCX into Markdown with headings and lists kept.", "docx markdown convert", "wasm:docx", "oxi letter.docx letter.md");
  add("pptx-to-pdf", "docs", "PowerPoint to PDF", "Export the slides of a PPTX deck to PDF.", "slides pptx deck", "wasm:pptx", "oxi deck.pptx deck.pdf");
  add("md-preview", "docs", "Markdown to HTML", "Write Markdown, see the safe HTML preview and copy the code.", "markdown preview render html", "text:md", "oxi notes.md notes.html", P);
  add("html-to-md", "docs", "HTML to Markdown", "Paste a web page or HTML and get clean Markdown.", "convert markdown web", "text:htmlmd", "oxi page.html page.md");
  add("html-to-text", "docs", "HTML to plain text", "Strip every tag and keep only the readable text.", "strip tags plain clean", "text:htmltext", "oxi page.html page.txt");
  add("office-inspect", "docs", "Office file inspector", "Look inside a DOCX, XLSX or PPTX: parts, sizes and properties.", "docx xlsx pptx inspect zip parts", "inspect:office", "oxi office stats report.docx");

  /* ---------------- Data & Sheets (12) ---------------- */
  add("json-format", "data", "JSON formatter", "Pretty-print and validate JSON, with keys sorted if you like.", "pretty beautify validate lint indent", "data:json", "oxi data format in.json -o pretty.json", P);
  add("json-minify", "data", "JSON minifier", "Remove every space and newline from JSON.", "compact minify small", "data:jsonmin", "oxi data minify in.json -o min.json");
  add("json-flatten", "data", "Flatten / unflatten JSON", "Turn nested JSON into dotted keys and back.", "dot keys nested flat", "data:flatten", null);
  add("json-diff", "data", "Compare JSON", "See what was added, removed or changed between two JSON files.", "diff compare changes", "data:jsondiff", "oxi data diff a.json b.json");
  add("json-path", "data", "JSONPath query", "Pick values out of JSON with paths like $.items[*].name.", "query select filter jq", "data:jsonpath", "oxi data query in.json --path '$.items[*].name' -o -");
  add("csv-to-json", "data", "CSV to JSON", "Turn a spreadsheet export into a JSON array.", "convert csv json table", "data:csvjson", "oxi table.csv table.json", P);
  add("json-to-csv", "data", "JSON to CSV", "Turn a JSON array into a CSV you can open in Excel.", "convert excel table export", "data:jsoncsv", "oxi data.json data.csv");
  add("json-yaml", "data", "JSON ↔ YAML", "Convert between JSON and YAML both ways.", "yaml yml convert config", "data:yaml", "oxi config.json config.yaml");
  add("json-toml", "data", "JSON ↔ TOML", "Convert between JSON and TOML both ways.", "toml cargo config convert", "data:toml", "oxi config.json config.toml");
  add("csv-clean", "data", "Clean CSV", "Trim cells, drop empty rows, remove duplicates and sort.", "dedupe sort trim tidy", "data:csvclean", "oxi sheet clean messy.csv -o clean.csv");
  add("csv-stats", "data", "CSV column stats", "Count, unique, min, max, mean and type for every column.", "summary statistics profile", "data:csvstats", "oxi sheet stats data.csv");
  add("xlsx-to-csv", "data", "Excel to CSV", "Turn the first sheet of an Excel (XLSX) or ODS workbook into CSV.", "excel xlsx spreadsheet export", "wasm:xlsx", "oxi book.xlsx book.csv");

  /* ---------------- Archives & Files (8) ---------------- */
  add("zip-create", "archive", "Create ZIP", "Bundle files into a .zip that opens anywhere.", "compress bundle archive", "zip:create", "oxi archive create a.txt b.png -o bundle.zip", P);
  add("zip-extract", "archive", "Open ZIP", "See what is inside a .zip and save one file or all of them.", "unzip extract list browse", "zip:inspect", "oxi archive extract bundle.zip -o out/", P);
  add("file-inspect", "archive", "What is this file?", "Identify any file from its bytes, with size, type and SHA-256.", "identify magic type detect unknown", "inspect:file", "oxi probe mystery.bin");
  add("hex-viewer", "archive", "Hex viewer", "Look at the raw bytes of any file with ASCII, jump to an offset or search.", "bytes binary dump raw", "hex:view", null);
  add("file-compare", "archive", "Are these files identical?", "Compare two files byte for byte with SHA-256.", "duplicate same compare checksum", "crypto:compare", "oxi crypto hash a.pdf b.pdf --algorithm sha256");
  add("tar-create", "archive", "Create TAR / TAR.GZ", "Pack files into a .tar.gz, .tar.zst or .7z.", "tar gz tgz tarball", "wasm:archive", "oxi archive create src/* -o src.tar.gz");
  add("7z-extract", "archive", "Open 7z & TAR archives", "Unpack .7z, .zip and .tar.* archives, including .tar.gz and .tar.zst.", "7zip 7z unpack", "wasm:archive", "oxi archive extract pack.7z -o out/");
  add("zstd-compress", "archive", "Zstandard compress", "Compress a file with fast, modern Zstandard.", "zst zstd compress", "wasm:archive", "oxi archive create big.log -o big.log.tar.zst");

  /* ---------------- Privacy & Security (10) ---------------- */
  add("password-gen", "privacy", "Password generator", "Strong random passwords with real entropy bits.", "random secure strong generate", "crypto:password", null, P);
  add("passphrase-gen", "privacy", "Passphrase generator", "Memorable multi-word passphrases from a secure random source.", "diceware words memorable", "crypto:passphrase", null);
  add("uuid-gen", "privacy", "UUID generator", "Random UUID v4 and time-ordered UUID v7, in bulk.", "guid id unique v4 v7", "crypto:uuid", null);
  add("secret-key", "privacy", "Secret key generator", "Random API keys and secrets as hex or Base64.", "api token key hex base64", "crypto:key", null);
  add("checksum", "privacy", "Checksum (SHA-256)", "SHA-256, SHA-1, SHA-512, MD5 and CRC-32 of text or files, with verify.", "hash sha256 verify integrity", "crypto:hash", "oxi crypto hash file.zip --algorithm sha256", P);
  add("file-encrypt", "privacy", "Encrypt a file", "Lock any file with a password (AES-256-GCM). Unlock it here with the same password.", "lock password aes secure", "crypto:encrypt", "oxi crypto encrypt secret.pdf -o secret.pdf.age", P);
  add("file-decrypt", "privacy", "Decrypt a file", "Open a .oxenc file made here. For .age files, use age encryption.", "unlock open decrypt", "crypto:decrypt", "oxi crypto decrypt secret.pdf.age -o secret.pdf");
  add("redact-text", "privacy", "Redact personal info", "Hide emails, phone, card and social security numbers, IPs and your own words.", "pii privacy mask hide gdpr", "crypto:redact", "oxi pdf redact in.pdf --text 'jane@example.com' -o redacted.pdf");
  add("strip-exif", "privacy", "Remove photo metadata", "Strip EXIF, GPS location and camera data from photos.", "exif gps location privacy", "image:strip", "oxi image strip photo.jpg -o clean.jpg");
  add("age-encrypt", "privacy", "age encryption", "Encrypt or decrypt files with the open age standard (passphrase or X25519 key).", "age x25519 encrypt", "wasm:age", "oxi crypto encrypt in.txt -o out.age");

  /* ---------------- Text & Writing (12) ---------------- */
  add("word-count", "text", "Word counter", "Words, characters, sentences, reading and speaking time.", "count characters length reading", "text:count", "oxi text count essay.txt", P);
  add("case-convert", "text", "Case converter", "UPPER, lower, Title, Sentence, camelCase, snake_case and more.", "uppercase lowercase title camel snake kebab", "text:case", null);
  add("slugify", "text", "Slug generator", "Turn titles into clean URL slugs.", "url slug permalink", "text:slug", null);
  add("line-tools", "text", "Sort & dedupe lines", "Sort, dedupe, reverse, shuffle or drop empty lines.", "sort unique duplicate lines shuffle", "text:lines", "oxi sheet dedupe list.csv -o unique.csv");
  add("find-replace", "text", "Find & replace", "Replace words or regex patterns across text.", "search replace regex", "text:replace", "oxi office find-replace doc.docx --find old --replace new -o out.docx");
  add("text-diff", "text", "Compare text", "Compare two texts line by line or word by word.", "diff compare changes", "text:diff", "oxi text diff a.txt b.txt -o -", P);
  add("text-extract", "text", "Extract emails & links", "Pull every email, link, hashtag, mention, IP address or number out of text.", "emails urls numbers find", "text:extract", null);
  add("smart-quotes", "text", "Smart quotes", "Switch between “curly” and \"straight\" quotes and dashes.", "typography quotes apostrophe", "text:quotes", null);
  add("line-numbers", "text", "Add line numbers", "Number every line, or strip numbers back out.", "number lines prefix", "text:numbers", null);
  add("fancy-text", "text", "Fancy text styles", "𝐁𝐨𝐥𝐝, 𝘪𝘵𝘢𝘭𝘪𝘤, 𝒮𝒸𝓇𝒾𝓅𝓉 and more Unicode styles for bios.", "unicode font bold italic instagram", "text:fancy", null);
  add("lorem-ipsum", "text", "Lorem ipsum", "Placeholder paragraphs, sentences or words.", "placeholder dummy filler", "text:lorem", null);
  add("text-clean", "text", "Clean up text", "Trim spaces, fix line endings and remove invisible characters.", "whitespace trim tidy normalize", "text:clean", "oxi text line-endings in.txt --to lf -o out.txt");

  /* ---------------- Developer (14) ---------------- */
  add("base64", "dev", "Base64 encode / decode", "Encode text or files to Base64 and decode it back.", "b64 encode decode", "dev:base64", null, P);
  add("url-encode", "dev", "URL encode / decode", "Percent-encode text and read the parts of any URL.", "percent encode query params", "dev:url", null);
  add("link-cleaner", "dev", "Link cleaner", "Remove utm_, fbclid, gclid and other trackers from links.", "utm tracking clean share", "dev:utm", null);
  add("html-entities", "dev", "HTML entities", "Escape and unescape &amp;, &lt;, &#169; and friends.", "escape unescape entity", "dev:entities", null);
  add("text-encodings", "dev", "Hex, binary & Morse", "Convert text to hex, binary, decimal, octal or Morse and back.", "hex binary ascii morse", "dev:encodings", "oxi text encoding-detect in.txt");
  add("jwt-decode", "dev", "JWT decoder", "Read a JSON Web Token's header and payload, and verify its HMAC signature.", "jwt token auth decode", "dev:jwt", null);
  add("regex-tester", "dev", "Regex tester", "Test a regular expression with live highlighted matches.", "regexp pattern match test", "dev:regex", null);
  add("sql-format", "dev", "SQL formatter", "Format messy SQL into readable clauses, or minify it.", "sql pretty beautify query", "dev:sql", null);
  add("code-minify", "dev", "CSS & HTML minifier", "Format or minify CSS and HTML.", "css html minify beautify", "dev:minify", null);
  add("cron-explain", "dev", "Cron explainer", "Explain a cron schedule in plain English with the next runs.", "crontab schedule job", "dev:cron", null);
  add("chmod-calc", "dev", "chmod calculator", "Unix permissions as checkboxes, octal and rwx.", "permissions unix 755 644", "dev:chmod", "chmod 755 file");
  add("cidr-calc", "dev", "IP subnet calculator", "Network, broadcast, host range and mask of any IPv4 CIDR.", "ipv4 subnet netmask network", "dev:cidr", null);
  add("http-status", "dev", "HTTP status codes", "Look up what 404, 418, 503 and friends mean.", "http status code error", "dev:http", "curl -I https://example.com");
  add("number-base", "dev", "Number base converter", "Convert numbers between binary, octal, decimal, hex and base 36.", "binary hex octal radix", "dev:base", null);

  /* ---------------- Design & Color (10) ---------------- */
  add("color-picker", "design", "Color converter", "HEX, RGB, HSL and OKLCH for any color.", "hex rgb hsl oklch picker", "design:color", null, P);
  add("contrast-check", "design", "Contrast checker", "WCAG 2.1 AA and AAA contrast ratio for text and background.", "wcag accessibility a11y ratio", "design:contrast", null, P);
  add("color-harmony", "design", "Palette harmonies", "Complementary, analogous, triadic and tetradic palettes.", "palette scheme complementary", "design:harmony", null);
  add("color-shades", "design", "Tints & shades", "A 50–950 scale of any color, ready as CSS variables.", "scale tailwind shades tints", "design:shades", null);
  add("css-gradient", "design", "CSS gradient", "Build linear, radial and conic gradients visually.", "gradient background css", "design:gradient", null);
  add("box-shadow", "design", "Box shadow", "Design layered CSS shadows with a live preview.", "shadow css elevation", "design:shadow", null);
  add("glassmorphism", "design", "Glassmorphism", "Frosted glass CSS with blur, tint and border.", "glass blur frosted backdrop", "design:glass", null);
  add("css-clamp", "design", "Fluid type clamp()", "Responsive font sizes with CSS clamp().", "clamp fluid typography responsive", "design:clamp", null);
  add("px-rem", "design", "PX ↔ REM", "Convert pixels to rem and back for any root size.", "px rem em units", "design:pxrem", null);
  add("svg-optimize", "design", "SVG viewer & optimizer", "Preview an SVG safely and shrink it.", "svg minify optimize clean", "design:svg", null);

  /* ---------------- QR & Utilities (12) ---------------- */
  add("qr-code", "util", "QR code generator", "Scannable QR codes for links and text, as SVG and PNG.", "qr link url barcode", "qr:url", null, P);
  add("qr-wifi", "util", "Wi-Fi QR code", "Let guests join your Wi-Fi by scanning a code.", "wifi network password guest", "qr:wifi", null);
  add("qr-vcard", "util", "Contact QR (vCard)", "Share your name, phone and email as a QR code.", "vcard contact business card", "qr:vcard", null);
  add("unit-convert", "util", "Unit converter", "Length, weight, temperature, speed, area, volume, time, energy and more.", "convert metric imperial", "calc:units", null);
  add("byte-size", "util", "File size converter", "Bytes, KB, MB, GB and their KiB, MiB, GiB cousins.", "bytes kb mb gb mib", "calc:bytes", null);
  add("timestamp", "util", "Unix timestamp", "Convert Unix time to a date and back, live.", "epoch unix time date", "calc:timestamp", "date +%s");
  add("date-diff", "util", "Date calculator", "Days between dates, business days, and date + N days.", "days between age countdown", "calc:datediff", null);
  add("aspect-ratio", "util", "Aspect ratio", "Find the ratio of a size, or the matching side for a new width or height.", "ratio 16:9 4:3 width height print", "calc:aspect", "oxi image resize in.png --width 1920 --fit contain -o out.png");
  add("percent-calc", "util", "Percent, discount & tip", "Percent of a number, percent change, and adding or taking off a tip or discount.", "percentage discount tip margin", "calc:percent", null);
  add("loan-calc", "util", "Loan & compound interest", "Monthly payments, total interest and savings growth.", "mortgage interest savings", "calc:loan", null);
  add("timer", "util", "Stopwatch & Pomodoro", "A stopwatch with laps, a countdown and a 25/5 focus timer.", "timer stopwatch focus pomodoro", "calc:timer", null);
  add("random-picker", "util", "Random picker & dice", "Pick names from a list, roll dice or flip a coin.", "random dice coin raffle", "calc:random", null);

  /* ---------------- Local ML in the browser & Apple Vision (9) ---------------- */
  const A = { badge: "Mac" };
  const ML = (cmds) => ({ badge: window.OXI_NATIVE ? "On device" : "In browser", cmds });
  add("ai-transcribe", "apple", "Transcribe audio or video", "Speech to text, as plain text or SRT and VTT subtitles.", "transcribe transcription speech to text subtitles captions srt vtt voice recording interview lecture meeting notes video audio mp3 mp4 whisper dictation", "ml:transcribe", "oxi -X ml transcribe talk.mp3",
    ML([["Windows · Linux · macOS — local ML (Whisper)", "oxi -X ml transcribe talk.mp3"]]));
  add("ai-upscale", "apple", "Upscale image (AI)", "Enlarge a photo or drawing 2× or 4× with sharper edges.", "upscale upscaler enlarge enhance increase resolution bigger sharpen super resolution photo picture esrgan 4x 2x", "ml:upscale", "oxi -X ml upscale photo.jpg -o big.png --scale 4",
    ML([["Windows · Linux · macOS — local ML (Real-ESRGAN)", "oxi -X ml upscale photo.jpg -o big.png --scale 4"]]));
  add("ai-stems", "apple", "Split vocals and instruments", "Take a song apart into vocals, drums, bass and other, or make a karaoke track.", "stem stems splitter separate separation vocal remover karaoke instrumental acapella drums bass isolate voice music song unmix mp3 wav", "ml:stems", "oxi -X ml separate song.mp3 -o out/",
    ML([["Windows · Linux · macOS — local ML (Open-Unmix)", "oxi -X ml separate song.mp3 -o out/"]]));
  add("apple-ocr-pdf", "apple", "Scan to searchable PDF", "Make scanned PDFs searchable and selectable (English, Latin letters).", "ocr scan searchable text windows linux ml ocrs browser", "ml:ocr-pdf", "oxi -X pdf ocr scan.pdf -o out.pdf --engine ml",
    ML([["Windows · Linux · macOS — local ML OCR (ocrs models)", "oxi -X pdf ocr scan.pdf -o out.pdf --engine ml"], ["Any OS — plain-text OCR of an image", "oxi -X ml ocr page.png"], ["macOS only — Apple Vision", "oxi apple ocr-pdf scan.pdf -o searchable.pdf"]]));
  add("apple-ocr-doc", "apple", "Scan to Word or Markdown", "Turn a photo of an English page into editable text, Markdown or DOCX.", "ocr docx markdown photo windows linux ml browser", "ml:ocr-doc", "oxi -X ml ocr page.jpg",
    ML([["Windows · Linux · macOS — local ML OCR", "oxi -X ml ocr page.jpg"], ["macOS only — Apple Vision to DOCX", "oxi apple ocr-doc page.jpg -o page.docx"]]));
  add("apple-lift", "apple", "Lift Subject / remove background", "Cut out people, pets and objects from a photo.", "remove background cutout subject windows linux ml u2netp browser", "ml:lift", "oxi -X ml remove-background photo.jpg -o cutout.png --model u2netp",
    ML([["Windows · Linux · macOS — local ML (u2netp)", "oxi -X ml remove-background photo.jpg -o cutout.png --model u2netp"], ["macOS only — Apple Vision Lift Subject", "oxi apple remove-bg photo.heic -o cutout.png"]]));

  add("apple-deskew", "apple", "Auto-deskew scans", "Straighten tilted scans and photos of documents (macOS: oxi CLI or desktop app).", "straighten rotate scan", "apple:deskew", "oxi apple deskew scan.jpg --enhance -o straight.jpg", A);
  add("apple-barcode", "apple", "Barcode & QR scanner", "Read QR, EAN, Code 128 and more from images.", "scan read barcode qr", "apple:barcode", "oxi apple barcode photo.jpg --json", A);

  /* Command-line-only tools (kind "apple:*": the page can only show a Terminal command) are not tools of the web app:
   * they stay out of search, categories, Popular and the palette. They are kept in OXI_CLI_ONLY for developer listings. */
  const cliOnly = (t) => String(t.kind || "").startsWith("apple:");
  // The desktop app on a Mac runs these two itself (docs/desktop.md, desktop/native.js).
  if (window.OXI_NATIVE && window.OXI_NATIVE.vision) {
    for (const t of T) if (t.kind === "apple:deskew" || t.kind === "apple:barcode") { t.kind = t.kind.replace("apple:", "ml:"); t.desc = t.desc.replace(/ \(macOS:.*\)/, ""); }
  }
  window.OXI_CLI_ONLY = T.filter(cliOnly);
  window.OXI_TOOLS = T.filter((t) => !cliOnly(t));
})();

(function () {
  /* Per-tool glyphs: one picture per verb (merge, crop, lock…), tinted by the category colour, so a
   * grid of tools is scannable instead of 17 copies of the category icon. 16×16 stroke paths.
   * First matching rule wins; tools that match none keep their category icon. */
  const G = {
    convert: ["M2.5 5.5h10l-2.5-2.5", "M13.5 10.5h-10l2.5 2.5"],
    merge: ["M3 2.5v2.5a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3V2.5", "M8 8v5.5", "M5.8 11.3 8 13.5l2.2-2.2"],
    split: ["M8 2.5V8", "M8 8 4 12v1.5M8 8l4 4v1.5", "M5.8 4.7 8 2.5l2.2 2.2"],
    compress: ["M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5"],
    resize: ["M2.5 9.5v4h4M2.5 13.5l4.5-4.5", "M13.5 6.5v-4h-4M13.5 2.5 9 7"],
    crop: ["M4.5 1.5v10h10", "M1.5 4.5h10v10"],
    rotate: ["M13.2 8.5a5.2 5.2 0 1 1-1.6-4.3", "M13.2 2.5v3h-3"],
    stamp: ["M8 2c2.6 3 4 5.1 4 7.1a4 4 0 0 1-8 0C4 7.1 5.4 5 8 2Z"],
    hash: ["M6.2 2.5 5 13.5M11 2.5l-1.2 11M2.5 6h11M2 10h11"],
    lock: ["M3.5 7.5h9v6.5h-9Z", "M5.5 7.5V5.2a2.5 2.5 0 0 1 5 0v2.3", "M8 10v1.5"],
    unlock: ["M3.5 7.5h9v6.5h-9Z", "M5.5 7.5V5.2a2.5 2.5 0 0 1 4.8-1", "M8 10v1.5"],
    lines: ["M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6"],
    info: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 7.5v4", "M8 5h.01"],
    eraser: ["M9.5 2.8 13.2 6.5 7 12.7H3.6L2.8 11.9a1.2 1.2 0 0 1 0-1.7Z", "M6.2 6.2l3.6 3.6", "M7 12.7h6.5"],
    scissors: ["M4.5 6a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4ZM4.5 13.4a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z", "M5.9 5.2 14 12M5.9 10.8 14 4"],
    wave: ["M2 8h1.2M4.6 5.5v5M7 3v10M9.4 5v6M11.8 6.5v3M14 8h-.8"],
    volume: ["M2.5 6h2.5l3.5-3v10L5 10H2.5Z", "M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"],
    fade: ["M2 13.5h2.5l9-10.5", "M2 13.5h12"],
    note: ["M6 12.5V3.5l7-1.5v9", "M6 12.5a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 6 12.5ZM13 11a1.8 1.8 0 1 1-1.8-1.8A1.8 1.8 0 0 1 13 11Z"],
    film: ["M2 3h12v10H2Z", "M5 3v10M11 3v10M2 6h3M2 10h3M11 6h3M11 10h3"],
    camera: ["M2 5h2.5L6 3h4l1.5 2H14v8H2Z", "M8 11a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 8 11Z"],
    frames: ["M2 4h5v4H2ZM9 4h5v4H9ZM2 10h5v2.5H2ZM9 10h5v2.5H9Z"],
    key: ["M5.5 13.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M7.6 8.4 13 3M11 5l1.7 1.7"],
    asterisk: ["M8 2.5v11M3.2 5.2l9.6 5.6M12.8 5.2 3.2 10.8"],
    dice: ["M2.5 2.5h11v11h-11Z", "M5.5 5.5h.01M10.5 10.5h.01M8 8h.01M10.5 5.5h.01M5.5 10.5h.01"],
    clock: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 4.5V8l2.5 1.5"],
    calendar: ["M2.5 3.5h11v10h-11Z", "M2.5 6.5h11M5.5 2v3M10.5 2v3"],
    calc: ["M3.5 1.5h9v13h-9Z", "M5.5 4h5v2.5h-5Z", "M5.5 9h.01M8 9h.01M10.5 9h.01M5.5 11.5h.01M8 11.5h.01M10.5 11.5h.01"],
    ruler: ["M1.5 10.5 10.5 1.5l4 4-9 9Z", "M4 8l1.5 1.5M6 6l1.5 1.5M8 4l1.5 1.5"],
    braces: ["M5.5 2.5c-1.5 0-2 .7-2 2V6c0 1-.5 2-1.5 2 1 0 1.5 1 1.5 2v1.5c0 1.3.5 2 2 2", "M10.5 2.5c1.5 0 2 .7 2 2V6c0 1 .5 2 1.5 2-1 0-1.5 1-1.5 2v1.5c0 1.3-.5 2-2 2"],
    table: ["M2 2.5h12v11H2Z", "M2 6h12M2 9.5h12M6.5 2.5v11"],
    diff: ["M2.5 2.5h4.5v11H2.5ZM9 2.5h4.5v11H9Z", "M4.2 6h1.2M10.6 8h1.2M11.2 7.4v1.2"],
    search: ["M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z", "M10.6 10.6 14 14"],
    link: ["M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.7.7", "M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.7-.7"],
    unbox: ["M2 6.5h12v7.5H2Z", "M8 11V2M5.5 4.5 8 2l2.5 2.5"],
    box: ["M2 4.5h12v9.5H2Z", "M1.5 2h13v2.5h-13Z", "M6.5 7.5h3"],
    wifi: ["M1.8 6.2a8.8 8.8 0 0 1 12.4 0M3.9 8.7a5.8 5.8 0 0 1 8.2 0M6 11.2a2.8 2.8 0 0 1 4 0", "M8 13.5h.01"],
    person: ["M8 8a2.8 2.8 0 1 0 0-5.6A2.8 2.8 0 0 0 8 8Z", "M2.8 14c.6-2.6 2.7-4 5.2-4s4.6 1.4 5.2 4"],
    sparkle: ["M8 1.5c.4 3.2 1.3 4.1 4.5 4.5-3.2.4-4.1 1.3-4.5 4.5-.4-3.2-1.3-4.1-4.5-4.5 3.2-.4 4.1-1.3 4.5-4.5Z", "M12.5 10.5v3M11 12h3"],
    eye: ["M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z", "M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"],
    bars: ["M3 13.5V8.5M6.5 13.5v-9M10 13.5V7M13.5 13.5v-11"],
    scan: ["M2 5V2.5h2.5M11.5 2.5H14V5M14 11v2.5h-2.5M4.5 13.5H2V11", "M5 6h6M5 8h6M5 10h4"],
    pixel: ["M2.5 2.5h11v11h-11Z", "M2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11"],
    corner: ["M2.5 13.5V7.5a5 5 0 0 1 5-5h6", "M13.5 13.5h-4"],
    pen: ["M3.5 12.5C6 12 8.5 8.5 9 3.5", "M2.5 11.5h2v2h-2ZM8 1.5h2v2H8Z", "M10 2.5h3.5"],
    tiles: ["M2.5 2.5h5v5h-5ZM8.5 8.5h5v5h-5Z", "M8.5 2.5h5v5h-5"],
    gradient: ["M2.5 2.5h11v11h-11Z", "M2.5 13.5 13.5 2.5M2.5 8 8 2.5M8 13.5 13.5 8"],
    layers: ["M2.5 2.5h8v8h-8Z", "M5.5 13.5h8v-8"],
    contrast: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M8 1.5v13", "M8 4h4M8 7h6M8 10h5.5M8 13h2.5"],
    circles: ["M8 7.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM5 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM11 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
    dropper: ["M10.3 2.3a1.6 1.6 0 0 1 2.3 0l1.1 1.1a1.6 1.6 0 0 1 0 2.3L12 7.4 8.6 4Z", "M9.8 5.2 3.6 11.4l-.6 2.6 2.6-.6 6.2-6.2"],
    redact: ["M2.5 4h11M2.5 12h11M2.5 8h3", "M7.5 6.5h6v3h-6Z"],
    barcode: ["M2.5 3v10M4.5 3v10M7 3v10M9 3v10M11.5 3v10M13.5 3v10"],
    globe: ["M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "M1.5 8h13", "M8 1.5c1.9 2 2.8 4.2 2.8 6.5S9.9 12.5 8 14.5C6.1 12.5 5.2 10.3 5.2 8S6.1 3.5 8 1.5Z"],
    tag: ["M2.5 2.5h5.5l6 6-5.5 5.5-6-6Z", "M5.3 5.3h.01"],
    window: ["M2 3.5h12v9H2Z", "M2 6h12", "M4 4.8h.01M5.6 4.8h.01"],
    type: ["M2.5 3.5h11M8 3.5v10M5.5 13.5h5"],
    code: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"],
    quote: ["M3 9.5c0-3 1-5 3.5-6M3 9.5h3v3.5H3ZM9.5 9.5c0-3 1-5 3.5-6M9.5 9.5h3v3.5h-3Z"],
    qr: ["M2 2h5v5H2ZM9 2h5v5H9ZM2 9h5v5H2Z", "M9.5 9.5h1.5v1.5M13.5 9.5v1M9.5 13.5h4M12 12v.01"],
    sheet: ["M2 2.5h12v11H2Z", "M2 6h12M2 9.75h12M6 2.5v11M10 2.5v11"],
    doc: ["M3.5 1.5h6l3 3v10h-9Z", "M9.5 1.5v3h3", "M5.5 7.5h5M5.5 10h5M5.5 12.5h3"],
  };
  const TOOL_GLYPH = [
    [/img-to-svg/, "pen"], [/trim/, "scissors"], [/image-bg-remove/, "sparkle"],
    [/^convert-any$|heic|^image-convert$|-to-|^json-yaml$|^json-toml$|^html-to-|^gif-to|^xlsx-to|^svg-to-png$|^images-to-pdf$|^text-to-pdf$|^video-convert$|^audio-convert$|^case-convert$/, "convert"],
    [/^image-editor$/, "crop"], [/^video-editor$/, "film"], [/^pdf-editor$/, "pen"], [/^audio-editor$/, "wave"],
    [/^sheet-editor$/, "sheet"], [/^doc-editor$/, "doc"],
    [/merge|zip-create|tar-create/, "merge"], [/split|frames$/, "split"],
    [/compress|minify|zstd|svg-optimize/, "compress"], [/resize|aspect/, "resize"], [/crop/, "crop"],
    [/rotate|deskew/, "rotate"], [/watermark/, "stamp"], [/numbers|checksum|number-base|hex/, "hash"],
    [/unlock|decrypt/, "unlock"], [/protect|encrypt|chmod/, "lock"], [/strip|exif|clean|link-cleaner/, "eraser"],
    [/extract-text|^text-extract$|lorem|line-tools/, "lines"], [/ocr|barcode/, "scan"],
    [/info|inspect|-tags$|http-status/, "info"],
    [/fade/, "fade"], [/volume|normalize/, "volume"], [/waveform|silence|resample/, "wave"], [/extract-audio|^audio-/, "note"],
    [/thumbnail|screenshot/, "camera"], [/^video-/, "film"], [/password|passphrase|uuid/, "asterisk"],
    [/secret-key|jwt|^age-/, "key"], [/random/, "dice"], [/timer|timestamp|cron/, "clock"], [/date/, "calendar"],
    [/loan|percent/, "calc"], [/diff|compare/, "diff"], [/word-count|csv-stats/, "bars"], [/unit|byte-size|px-rem|clamp/, "ruler"], [/^json-|regex|base64|url-encode|entities|encodings|sql/, "braces"],
    [/^csv-/, "table"], [/diff|compare/, "diff"], [/find-replace/, "search"], [/^zip-extract$|7z-extract/, "unbox"],
    [/wifi/, "wifi"], [/vcard|avatar/, "person"], [/bg-remove|lift|filters|fancy/, "sparkle"], [/preview/, "eye"],
    [/word-count|csv-stats/, "bars"], [/pixelate/, "pixel"], [/rounded/, "corner"], [/img-to-svg/, "pen"],
    [/icon/, "tiles"], [/gradient|shades/, "gradient"], [/shadow|glass/, "layers"], [/contrast/, "contrast"],
    [/harmony/, "circles"], [/palette|color-picker/, "dropper"], [/redact/, "redact"], [/cidr/, "globe"],
    [/smart-quotes/, "quote"], [/slugify/, "link"], [/^qr-/, "qr"], [/pdf-to-word|to-md$/, "convert"],
  ];
  window.OXI_NAV_ICONS = {
    home: ["M2.5 7.5 8 2.5l5.5 5", "M4 6.5V13.5h8V6.5"],
    all: ["M2.5 2.5h4.5v4.5H2.5ZM9 2.5h4.5v4.5H9ZM2.5 9h4.5v4.5H2.5ZM9 9h4.5v4.5H9Z"],
    recent: ["M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z", "M8 4.5V8l2.5 1.5"],
    fav: ["M8 1.8l1.85 3.9 4.25.5-3.15 2.9.85 4.2L8 11.2l-3.8 2.1.85-4.2L1.9 6.2l4.25-.5Z"],
    batch: ["M2.5 4.5h7M2.5 8h7M2.5 11.5h4", "M10.5 11.2l1.6 1.6 2.6-3.4"],
    search: ["M7 2.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2Z", "M10.5 10.5 14 14"],
    theme: ["M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z"],
    keys: ["M1.5 4h13v8h-13Z", "M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6"],
    adv: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"],
    file: ["M4 1.5h5.5L13 5v9.5H4Z", "M9.5 1.5V5H13"],
  };
  window.OXI_GLYPHS = { G, TOOL_GLYPH };
})();

/* ---------------- addresses of the website's pages ----------------
 * On the website every tool, category and common conversion has a page of its own: /merge-pdf, /pdf-tools, /png-to-webp.
 * site/scripts/pages.mjs makes the pages at staging time from this file. A name here is a public address: people link to it
 * and search engines know it, so never change or reuse one. One segment only, so files next to index.html keep resolving.
 * A plain checkout and the desktop app do not use them; they keep #/t/pdf-merge. */
(function () {
  const TOOL = {
    "pdf-merge": "merge-pdf", "pdf-split": "split-pdf", "pdf-compress": "compress-pdf", "pdf-rotate": "rotate-pdf", "pdf-watermark": "watermark-pdf",
    "pdf-page-numbers": "add-page-numbers-to-pdf", "pdf-protect": "protect-pdf", "pdf-unlock": "unlock-pdf", "pdf-extract-text": "pdf-to-text", "pdf-images": "extract-images-from-pdf",
    "pdf-to-svg": "pdf-to-svg", "pdf-to-word": "pdf-to-word", "images-to-pdf": "jpg-to-pdf", "text-to-pdf": "text-to-pdf", "pdf-strip": "remove-pdf-metadata",
    "pdf-info": "pdf-info",
    "convert-any": "file-converter", "image-editor": "image-editor", "video-editor": "video-editor", "pdf-editor": "pdf-editor", "audio-editor": "audio-editor",
    "sheet-editor": "spreadsheet-editor", "doc-editor": "document-editor",
    "image-compress": "compress-image", "image-convert": "image-converter", "apple-heic": "heic-to-jpg", "image-resize": "resize-image", "image-crop": "crop-image",
    "image-avatar": "circle-crop", "image-rounded": "round-image-corners", "image-rotate": "rotate-image", "image-filters": "photo-filters", "img-to-svg": "image-to-svg",
    "image-bg-remove": "remove-white-background", "screenshot-studio": "screenshot-background", "image-watermark": "watermark-image", "image-pixelate": "pixelate-image", "image-palette": "color-palette-from-image",
    "image-base64": "image-to-base64", "svg-to-png": "svg-to-png", "image-icon": "favicon-generator",
    "video-trim": "trim-video", "video-compress": "compress-video", "video-convert": "video-converter", "video-extract-audio": "video-to-mp3", "video-to-gif": "video-to-gif",
    "video-thumbnail": "video-to-image", "video-frames": "extract-video-frames", "video-strip": "remove-video-metadata", "video-info": "video-info", "gif-to-video": "gif-to-mp4",
    "audio-convert": "audio-converter", "audio-trim": "trim-audio", "audio-fade": "fade-audio", "audio-volume": "change-audio-volume", "audio-normalize": "normalize-audio",
    "audio-silence": "remove-silence", "audio-resample": "change-sample-rate", "audio-tags": "mp3-tag-editor", "audio-strip": "remove-audio-metadata", "audio-info": "audio-loudness-meter",
    "audio-waveform": "audio-waveform",
    "docx-to-pdf": "word-to-pdf", "md-to-pdf": "markdown-to-pdf", "docx-to-md": "word-to-markdown", "pptx-to-pdf": "powerpoint-to-pdf", "md-preview": "markdown-to-html",
    "html-to-md": "html-to-markdown", "html-to-text": "html-to-text", "office-inspect": "office-file-inspector",
    "json-format": "json-formatter", "json-minify": "json-minifier", "json-flatten": "flatten-json", "json-diff": "json-diff", "json-path": "jsonpath-tester",
    "csv-to-json": "csv-to-json", "json-to-csv": "json-to-csv", "json-yaml": "json-to-yaml", "json-toml": "json-to-toml", "csv-clean": "clean-csv",
    "csv-stats": "csv-column-stats", "xlsx-to-csv": "excel-to-csv",
    "zip-create": "create-zip", "zip-extract": "open-zip", "file-inspect": "identify-file", "hex-viewer": "hex-viewer", "file-compare": "compare-files",
    "tar-create": "create-tar-gz", "7z-extract": "open-7z", "zstd-compress": "zstd-compress",
    "password-gen": "password-generator", "passphrase-gen": "passphrase-generator", "uuid-gen": "uuid-generator", "secret-key": "secret-key-generator", "checksum": "checksum-calculator",
    "file-encrypt": "encrypt-file", "file-decrypt": "decrypt-file", "redact-text": "redact-text", "strip-exif": "remove-photo-metadata", "age-encrypt": "age-encryption",
    "word-count": "word-counter", "case-convert": "case-converter", "slugify": "slug-generator", "line-tools": "sort-lines", "find-replace": "find-and-replace",
    "text-diff": "compare-text", "text-extract": "extract-emails", "smart-quotes": "smart-quotes", "line-numbers": "add-line-numbers", "fancy-text": "fancy-text",
    "lorem-ipsum": "lorem-ipsum", "text-clean": "clean-text",
    "base64": "base64", "url-encode": "url-encoder", "link-cleaner": "link-cleaner", "html-entities": "html-entities", "text-encodings": "text-to-binary",
    "jwt-decode": "jwt-decoder", "regex-tester": "regex-tester", "sql-format": "sql-formatter", "code-minify": "css-html-minifier", "cron-explain": "cron-explainer",
    "chmod-calc": "chmod-calculator", "cidr-calc": "subnet-calculator", "http-status": "http-status-codes", "number-base": "number-base-converter",
    "color-picker": "color-converter", "contrast-check": "contrast-checker", "color-harmony": "color-palette-generator", "color-shades": "tint-and-shade-generator", "css-gradient": "css-gradient-generator",
    "box-shadow": "box-shadow-generator", "glassmorphism": "glassmorphism-generator", "css-clamp": "css-clamp-calculator", "px-rem": "px-to-rem", "svg-optimize": "svg-optimizer",
    "qr-code": "qr-code-generator", "qr-wifi": "wifi-qr-code", "qr-vcard": "vcard-qr-code", "unit-convert": "unit-converter", "byte-size": "file-size-converter",
    "timestamp": "unix-timestamp-converter", "date-diff": "date-calculator", "aspect-ratio": "aspect-ratio-calculator", "percent-calc": "percentage-calculator", "loan-calc": "loan-calculator",
    "timer": "pomodoro-timer", "random-picker": "random-picker",
    "ai-transcribe": "transcribe-audio", "ai-upscale": "upscale-image", "ai-stems": "vocal-remover", "apple-ocr-pdf": "ocr-pdf", "apple-ocr-doc": "image-to-text",
    "apple-lift": "remove-background",
  };
  const CAT = {
    studio: "file-editors", pdf: "pdf-tools", image: "image-tools", media: "video-audio-tools", docs: "document-tools", data: "data-tools",
    archive: "archive-tools", privacy: "privacy-tools", text: "text-tools", dev: "developer-tools", design: "design-tools", util: "everyday-tools", apple: "ai-tools",
  };
  for (const t of window.OXI_TOOLS) t.slug = TOOL[t.id];
  for (const c of window.OXI_CATS) c.slug = CAT[c.id];
  /* The heading of a category's page; the sidebar has the short name. */
  const TITLE = {
    studio: "File editors", pdf: "PDF tools", image: "Image tools", media: "Audio and video tools", docs: "Document tools", data: "Data and spreadsheet tools",
    archive: "Archive and file tools", privacy: "Privacy and security tools", text: "Text and writing tools", dev: "Developer tools", design: "Design and color tools", util: "QR codes and utilities", apple: "AI, OCR and vision tools",
  };
  for (const c of window.OXI_CATS) c.title = TITLE[c.id];

  /* Conversions people look for by name. Each opens "Convert anything" with the target picked.
   * Pairs that a tool of its own does (HEIC to JPG, PDF to Word, SVG to PNG, …) are not repeated here. */
  window.OXI_PAIRS = [
    ["png-to-jpg", "PNG to JPG", "jpeg", "image", "Turn PNG images into JPG files that are smaller and open everywhere."],
    ["jpg-to-png", "JPG to PNG", "png", "image", "Turn JPG photos into PNG, ready for editing without further loss."],
    ["png-to-webp", "PNG to WebP", "webp", "image", "Make PNG images smaller for the web and keep their transparency."],
    ["jpg-to-webp", "JPG to WebP", "webp", "image", "Turn JPG photos into WebP files for faster web pages."],
    ["webp-to-jpg", "WebP to JPG", "jpeg", "image", "Turn WebP images into JPG for apps that do not open WebP."],
    ["webp-to-png", "WebP to PNG", "png", "image", "Turn WebP images into PNG without losing anything, transparency included."],
    ["avif-to-jpg", "AVIF to JPG", "jpeg", "image", "Turn AVIF images into JPG files that open everywhere."],
    ["avif-to-png", "AVIF to PNG", "png", "image", "Turn AVIF images into PNG, with transparency kept."],
    ["heic-to-png", "HEIC to PNG", "png", "image", "Turn iPhone photos (HEIC) into lossless PNG files."],
    ["tiff-to-jpg", "TIFF to JPG", "jpeg", "image", "Turn large TIFF scans and photos into JPG files you can send."],
    ["psd-to-png", "PSD to PNG", "png", "image", "Turn a Photoshop file into a PNG without Photoshop."],
    ["svg-to-pdf", "SVG to PDF", "pdf", "image", "Put an SVG drawing in a PDF that stays sharp at any size."],
    ["pdf-to-jpg", "PDF to JPG", "jpeg", "pdf", "Turn each page of a PDF into a JPG picture."],
    ["pdf-to-png", "PDF to PNG", "png", "pdf", "Turn each page of a PDF into a sharp PNG picture."],
    ["pdf-to-html", "PDF to HTML", "html", "pdf", "Turn a PDF into a web page with its headings, tables and text."],
    ["pdf-to-markdown", "PDF to Markdown", "markdown", "pdf", "Turn a PDF into Markdown for notes, wikis and AI tools."],
    ["pdf-to-epub", "PDF to EPUB", "epub", "pdf", "Turn a PDF into an e-book whose text fits the screen."],
    ["excel-to-pdf", "Excel to PDF", "pdf", "data", "Turn a spreadsheet into a PDF you can print or send."],
    ["csv-to-excel", "CSV to Excel", "xlsx", "data", "Turn a CSV file into an Excel workbook (XLSX)."],
    ["json-to-excel", "JSON to Excel", "xlsx", "data", "Turn JSON records into an Excel workbook (XLSX)."],
    ["xls-to-xlsx", "XLS to XLSX", "xlsx", "data", "Bring an old Excel workbook to the current format."],
    ["xml-to-json", "XML to JSON", "json", "data", "Turn an XML file into JSON."],
    ["doc-to-docx", "DOC to DOCX", "docx", "docs", "Bring an old Word document to the current format."],
    ["odt-to-docx", "ODT to DOCX", "docx", "docs", "Turn a LibreOffice document into a Word file."],
    ["markdown-to-word", "Markdown to Word", "docx", "docs", "Turn Markdown into a Word document with real headings, lists and tables."],
    ["epub-to-pdf", "EPUB to PDF", "pdf", "docs", "Turn an e-book into a PDF you can print."],
    ["mov-to-mp4", "MOV to MP4", "mp4", "media", "Put an iPhone or Mac video in an MP4, without re-encoding."],
    ["mkv-to-mp4", "MKV to MP4", "mp4", "media", "Put an MKV video in an MP4, without re-encoding."],
    ["m4a-to-mp3", "M4A to MP3", "mp3", "media", "Turn voice memos and iTunes songs into MP3."],
    ["wav-to-mp3", "WAV to MP3", "mp3", "media", "Turn large WAV recordings into small MP3 files."],
    ["flac-to-mp3", "FLAC to MP3", "mp3", "media", "Turn lossless FLAC music into MP3 files that play everywhere."],
    ["mp3-to-wav", "MP3 to WAV", "wav", "media", "Turn an MP3 into an uncompressed WAV for audio programs and devices."],
    ["7z-to-zip", "7Z to ZIP", "zip", "archive", "Turn a 7z archive into a ZIP that opens on any computer."],
    ["ttf-to-woff2", "TTF to WOFF2", "woff2", "design", "Turn a desktop font into the small format web pages use."],
    ["woff2-to-ttf", "WOFF2 to TTF", "ttf", "design", "Turn a web font into a TTF you can install."],
  ].map(([slug, name, format, cat, desc]) => ({ slug, name, format, cat, desc, tool: "convert-any" }));
})();
