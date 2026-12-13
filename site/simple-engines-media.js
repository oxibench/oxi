/* Oxibench Simple mode · media, file inspection, QR, ZIP, Hex, WASM & Apple Vision engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const SVG_NS = "http://www.w3.org/2000/svg";

  /* ------------------------------------------------ SHA-256 & CRC32 */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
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
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    const minOff = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return [];
    const cdCount = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = [];
    for (let i = 0; i < cdCount && off + 46 <= u8.length; i++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const uncompSize = dv.getUint32(off + 24, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
      entries.push({ name, method, compSize, uncompSize, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function extractZipEntry(u8, entry) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const lo = entry.localOff;
    if (lo + 30 > u8.length || dv.getUint32(lo, true) !== 0x04034b50) {
      throw new Error("Invalid local ZIP header");
    }
    const nameLen = dv.getUint16(lo + 26, true);
    const extraLen = dv.getUint16(lo + 28, true);
    const start = lo + 30 + nameLen + extraLen;
    const slice = u8.subarray(start, start + entry.compSize);
    if (entry.method === 0) return slice;
    if (entry.method === 8 && typeof DecompressionStream === "function") {
      const ds = new DecompressionStream("deflate-raw");
      const out = await new Response(new Blob([slice]).stream().pipeThrough(ds)).arrayBuffer();
      return new Uint8Array(out);
    }
    throw new Error(`Compression method ${entry.method} requires desktop/CLI extraction`);
  }

  function buildZip(files) {
    const enc = new TextEncoder();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, bytes } of files) {
      const nameBytes = enc.encode(name);
      const crc = crc32(bytes);
      const lh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(8, 0, true); // STORE
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, bytes.length, true);
      ldv.setUint32(22, bytes.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      locals.push(lh, bytes);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, bytes.length, true);
      cdv.setUint32(24, bytes.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);
      offset += lh.length + bytes.length;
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

  window.OXI_INSPECT_FILE = async function inspectFile(file) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    const head = new TextDecoder("latin1").decode(u8.subarray(0, 512));
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const sha256 = await sha256Hex(buf);
    const details = [];
    let format = "BIN";
    let badgeClass = "fmt";
    let mime = file.type || "application/octet-stream";
    let suggestedIds = ["file-inspect", "hex-viewer", "checksum", "file-encrypt"];

    if (head.startsWith("%PDF-")) {
      format = "PDF"; badgeClass = "fmt fmt--pdf"; mime = "application/pdf";
      const ver = head.slice(5, 8);
      const textAll = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(u8.length, 2_000_000)));
      const pages = (textAll.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
      details.push(["PDF Version", ver]);
      if (pages > 0) details.push(["Pages (est.)", String(pages)]);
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
      suggestedIds = ["img-to-svg", "image-convert", "image-resize", "image-base64", "hex-viewer"];
    } else if (head.startsWith("BM")) {
      format = "BMP"; badgeClass = "fmt fmt--image"; mime = "image/bmp";
      suggestedIds = ["img-to-svg", "image-convert", "image-compress", "image-resize"];
    } else if (u8.length > 12 && head.slice(4, 8) === "ftyp" && /heic|heix|mif1|msf1/i.test(head.slice(8, 16))) {
      format = "HEIC"; badgeClass = "fmt fmt--image"; mime = "image/heic";
      details.push(["Container", "ISO BMFF / HEIF"]);
      suggestedIds = ["apple-heic", "apple-lift", "file-inspect", "hex-viewer", "checksum"];
    } else if (u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04) {
      const entries = parseZipEntries(u8);
      const names = new Set(entries.map((e) => e.name));
      details.push(["Entries", String(entries.length)]);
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

  /* ------------------------------------------------ BMP & ICO encoders */
  function canvasToBmpBlob(canvas) {
    const w = canvas.width, h = canvas.height;
    const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
    const rowSize = Math.ceil((w * 3) / 4) * 4;
    const imgSize = rowSize * h;
    const buf = new ArrayBuffer(54 + imgSize);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    dv.setUint8(0, 0x42); dv.setUint8(1, 0x4d);
    dv.setUint32(2, 54 + imgSize, true);
    dv.setUint32(10, 54, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 24, true);
    dv.setUint32(34, imgSize, true);
    for (let y = 0; y < h; y++) {
      const dstRow = 54 + (h - 1 - y) * rowSize;
      for (let x = 0; x < w; x++) {
        const si = (y * w + x) * 4;
        const di = dstRow + x * 3;
        u8[di] = data[si + 2]; u8[di + 1] = data[si + 1]; u8[di + 2] = data[si];
      }
    }
    return new Blob([buf], { type: "image/bmp" });
  }

  async function buildIcoBlob(img, sizes) {
    const frames = [];
    for (const s of sizes) {
      const c = document.createElement("canvas");
      c.width = s; c.height = s;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0, s, s);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      frames.push({ size: s, bytes: new Uint8Array(await blob.arrayBuffer()) });
    }
    const headerSize = 6 + frames.length * 16;
    const total = headerSize + frames.reduce((a, f) => a + f.bytes.length, 0);
    const out = new Uint8Array(total);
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

  function makeSampleImageFile() {
    const c = document.createElement("canvas");
    c.width = 720; c.height = 460;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 720, 460);
    const grad = g.createLinearGradient(60, 40, 660, 420);
    grad.addColorStop(0, "#1c2028");
    grad.addColorStop(0.55, "#2b3240");
    grad.addColorStop(1, "#e8622b");
    g.fillStyle = grad;
    g.beginPath(); g.roundRect(60, 50, 600, 360, 28); g.fill();
    g.fillStyle = "#f27842";
    g.beginPath(); g.arc(540, 175, 78, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#5ad4a5";
    g.beginPath(); g.arc(470, 295, 42, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#ffffff";
    g.font = "bold 46px -apple-system, BlinkMacSystemFont, sans-serif";
    g.fillText("Oxibench Studio", 105, 215);
    g.fillStyle = "#d0d4dc";
    g.font = "22px ui-monospace, monospace";
    g.fillText("720 × 460 · 100% local canvas", 105, 258);
    return new Promise((res) => c.toBlob((b) => res(new File([b], "sample-photo.png", { type: "image/png" })), "image/png"));
  }

  /* ------------------------------------------------ IMAGE STUDIO ENGINE */
  E.image = function runImage(mount, ctx) {
    const mode = (ctx.tool.kind.split(":")[1] || "compress");
    if (mode === "vectorize") return runVectorize(mount, ctx);
    const { el } = ctx;
    let srcFile = null;
    let srcImg = null;
    let outBlob = null;
    let outName = "output.png";
    let srcUrl = null;
    let outUrl = null;
    let disposed = false;

    const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };

    ctx.onCleanup(() => {
      disposed = true;
      beforeImg.removeAttribute("src");
      afterImg.removeAttribute("src");
      deferRevoke(srcUrl); srcUrl = null;
      deferRevoke(outUrl); outUrl = null;
    });

    const controls = el("div", { class: "sx-row" });
    const beforeImg = el("img", { alt: "Original preview" });
    const afterImg = el("img", { alt: "Output preview" });
    const beforeCap = el("div", { class: "sx-preview__cap" });
    const afterCap = el("div", { class: "sx-preview__cap" });
    const saveBadge = el("span", { class: "sx-save", hidden: true });
    const extraBox = el("div", {});
    const dlBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download result", disabled: true, onClick: () => { if (outBlob) ctx.download(outBlob, outName, outBlob.type); } });

    const fmtSel = el("select", {},
      el("option", { value: "image/webp", text: "WebP (.webp)" }),
      el("option", { value: "image/jpeg", text: "JPEG (.jpg)" }),
      el("option", { value: "image/png", text: "PNG (.png)" }),
      el("option", { value: "image/bmp", text: "BMP (.bmp)" }),
    );
    if (mode === "compress") fmtSel.value = "image/jpeg";
    if (["circle", "rounded", "bgremove", "screenshot", "svgpng", "strip"].includes(mode)) fmtSel.value = "image/png";

    const qIn = el("input", { type: "range", min: "10", max: "100", value: mode === "compress" ? "75" : "88" });
    const qOut = el("output", { text: `${qIn.value}%` });
    const wIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "8192", value: "800" });
    const hIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "8192", value: "600" });
    const lockCb = el("input", { type: "checkbox", checked: true });
    const ratioSel = el("select", {},
      el("option", { value: "1", text: "1:1 Square" }),
      el("option", { value: "1.3333", text: "4:3 Classic" }),
      el("option", { value: "1.7778", text: "16:9 Widescreen" }),
      el("option", { value: "0.8", text: "4:5 Portrait" }),
    );
    const radIn = el("input", { type: "range", min: "0", max: "160", value: "40" });
    const radOut = el("output", { text: "40px" });
    let rotDeg = 0, flipH = false, flipV = false;
    const filterSel = el("select", {},
      el("option", { value: "grayscale(100%)", text: "Grayscale (B&W)" }),
      el("option", { value: "sepia(90%)", text: "Sepia Vintage" }),
      el("option", { value: "invert(100%)", text: "Invert Colors" }),
      el("option", { value: "blur(4px)", text: "Soft Blur" }),
      el("option", { value: "contrast(135%) saturate(125%)", text: "Vivid Punch" }),
      el("option", { value: "brightness(115%) contrast(92%)", text: "Warm Matte" }),
      el("option", { value: "hue-rotate(180deg)", text: "Hue Shift 180°" }),
    );
    const tolIn = el("input", { type: "range", min: "5", max: "120", value: "42" });
    const tolOut = el("output", { text: "42" });
    const bgTargetSel = el("select", {},
      el("option", { value: "corner", text: "Auto (top-left corner)" }),
      el("option", { value: "white", text: "Pure white (#ffffff)" }),
    );
    const gradSel = el("select", {},
      el("option", { value: "#e8622b,#1b1f29", text: "Oxide Copper" }),
      el("option", { value: "#3b82f6,#1e1b4b", text: "Midnight Cobalt" }),
      el("option", { value: "#10b981,#0f172a", text: "Emerald Slate" }),
      el("option", { value: "#ec4899,#6366f1", text: "Sunset Pulse" }),
    );
    const padIn = el("input", { type: "range", min: "24", max: "110", value: "56" });
    const wmIn = el("input", { type: "text", value: "© Oxibench" });
    const pixIn = el("input", { type: "range", min: "4", max: "32", value: "12" });
    const scaleSel = el("select", {},
      el("option", { value: "1", text: "1× Native" }),
      el("option", { value: "2", text: "2× Retina" }),
      el("option", { value: "4", text: "4× Ultra" }),
    );

    const field = (label, input, out) => el("label", { class: "sx-field" },
      el("span", {}, label, out ? [" ", out] : null),
      input,
    );

    if (["compress", "convert", "strip"].includes(mode)) {
      controls.append(field("Format", fmtSel));
      if (mode !== "strip") controls.append(field("Quality", qIn, qOut));
    } else if (mode === "resize") {
      controls.append(field("Width (px)", wIn), field("Height (px)", hIn), el("label", { class: "sx-check" }, lockCb, "Lock ratio"), field("Format", fmtSel));
    } else if (mode === "crop") {
      controls.append(field("Aspect ratio", ratioSel), field("Format", fmtSel));
    } else if (mode === "rounded") {
      controls.append(field("Corner radius", radIn, radOut));
    } else if (mode === "rotate") {
      controls.append(
        el("button", { type: "button", class: "btn btn--ghost", text: "Rotate 90° ↻", onClick: () => { rotDeg = (rotDeg + 90) % 360; render(); } }),
        el("button", { type: "button", class: "btn btn--ghost", text: "Flip H ↔", onClick: () => { flipH = !flipH; render(); } }),
        el("button", { type: "button", class: "btn btn--ghost", text: "Flip V ↕", onClick: () => { flipV = !flipV; render(); } }),
        field("Format", fmtSel),
      );
    } else if (mode === "filters") {
      controls.append(field("Filter", filterSel), field("Format", fmtSel));
    } else if (mode === "bgremove") {
      controls.append(field("Background color", bgTargetSel), field("Tolerance", tolIn, tolOut));
    } else if (mode === "screenshot") {
      controls.append(field("Backdrop", gradSel), field("Padding", padIn));
    } else if (mode === "watermark") {
      controls.append(field("Watermark text", wmIn), field("Format", fmtSel));
    } else if (mode === "pixelate") {
      controls.append(field("Pixel block size", pixIn));
    } else if (mode === "svgpng") {
      controls.append(field("Export scale", scaleSel));
    }

    async function render() {
      if (!srcImg || !srcFile) return;
      extraBox.textContent = "";
      const stem = srcFile.name.replace(/\.[^.]+$/, "") || "image";
      if (mode === "ico") {
        outBlob = await buildIcoBlob(srcImg, [16, 32, 48]);
        outName = `${stem}.ico`;
        afterImg.src = srcUrl;
        afterCap.textContent = `ICO (16, 32, 48 px) · ${ctx.fmtBytes(outBlob.size)}`;
        dlBtn.disabled = false;
        return;
      }

      const c = document.createElement("canvas");
      const g = c.getContext("2d");
      let tw = srcImg.naturalWidth || 640;
      let th = srcImg.naturalHeight || 400;

      if (mode === "resize") {
        tw = Math.max(1, Number(wIn.value) || tw);
        th = Math.max(1, Number(hIn.value) || th);
        c.width = tw; c.height = th;
        g.drawImage(srcImg, 0, 0, tw, th);
      } else if (mode === "crop") {
        const target = Number(ratioSel.value) || 1;
        let sw = tw, sh = th;
        if (tw / th > target) sw = Math.round(th * target);
        else sh = Math.round(tw / target);
        c.width = sw; c.height = sh;
        g.drawImage(srcImg, Math.round((tw - sw) / 2), Math.round((th - sh) / 2), sw, sh, 0, 0, sw, sh);
      } else if (mode === "circle") {
        const s = Math.min(tw, th);
        c.width = s; c.height = s;
        g.beginPath(); g.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2); g.clip();
        g.drawImage(srcImg, (tw - s) / 2, (th - s) / 2, s, s, 0, 0, s, s);
      } else if (mode === "rounded") {
        const r = Number(radIn.value) || 0;
        c.width = tw; c.height = th;
        g.beginPath(); g.roundRect(0, 0, tw, th, r); g.clip();
        g.drawImage(srcImg, 0, 0);
      } else if (mode === "rotate") {
        const swap = rotDeg === 90 || rotDeg === 270;
        c.width = swap ? th : tw; c.height = swap ? tw : th;
        g.translate(c.width / 2, c.height / 2);
        g.rotate((rotDeg * Math.PI) / 180);
        g.scale(flipH ? -1 : 1, flipV ? -1 : 1);
        g.drawImage(srcImg, -tw / 2, -th / 2);
      } else if (mode === "filters") {
        c.width = tw; c.height = th;
        g.filter = filterSel.value;
        g.drawImage(srcImg, 0, 0);
      } else if (mode === "bgremove") {
        c.width = tw; c.height = th;
        g.drawImage(srcImg, 0, 0);
        const im = g.getImageData(0, 0, tw, th);
        const d = im.data;
        const tr = bgTargetSel.value === "white" ? 255 : d[0];
        const tg = bgTargetSel.value === "white" ? 255 : d[1];
        const tb = bgTargetSel.value === "white" ? 255 : d[2];
        const tol = Number(tolIn.value) || 40;
        for (let i = 0; i < d.length; i += 4) {
          const dist = Math.hypot(d[i] - tr, d[i + 1] - tg, d[i + 2] - tb);
          if (dist < tol) d[i + 3] = 0;
          else if (dist < tol + 18) d[i + 3] = Math.round(((dist - tol) / 18) * d[i + 3]);
        }
        g.putImageData(im, 0, 0);
      } else if (mode === "screenshot") {
        const pad = Number(padIn.value) || 56;
        const barH = 34;
        c.width = tw + pad * 2; c.height = th + barH + pad * 2;
        const [c1, c2] = gradSel.value.split(",");
        const bg = g.createLinearGradient(0, 0, c.width, c.height);
        bg.addColorStop(0, c1); bg.addColorStop(1, c2);
        g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
        g.save();
        g.shadowColor = "rgba(0,0,0,0.42)"; g.shadowBlur = 34; g.shadowOffsetY = 16;
        g.fillStyle = "#16181d";
        g.beginPath(); g.roundRect(pad, pad, tw, th + barH, 14); g.fill();
        g.restore();
        g.save();
        g.beginPath(); g.roundRect(pad, pad, tw, th + barH, 14); g.clip();
        g.fillStyle = "#1f232b"; g.fillRect(pad, pad, tw, barH);
        ["#ff5f57", "#febc2e", "#28c840"].forEach((col, i) => {
          g.fillStyle = col; g.beginPath(); g.arc(pad + 18 + i * 18, pad + barH / 2, 5.5, 0, Math.PI * 2); g.fill();
        });
        g.drawImage(srcImg, pad, pad + barH);
        g.restore();
      } else if (mode === "watermark") {
        c.width = tw; c.height = th;
        g.drawImage(srcImg, 0, 0);
        g.save();
        g.font = `600 ${Math.max(18, Math.round(tw / 18))}px -apple-system, sans-serif`;
        g.fillStyle = "rgba(255,255,255,0.42)";
        g.strokeStyle = "rgba(0,0,0,0.35)";
        g.lineWidth = 2;
        g.translate(tw / 2, th / 2);
        g.rotate(-0.35);
        g.textAlign = "center";
        g.strokeText(wmIn.value || "© Oxibench", 0, 0);
        g.fillText(wmIn.value || "© Oxibench", 0, 0);
        g.restore();
      } else if (mode === "pixelate") {
        const blk = Math.max(4, Number(pixIn.value) || 12);
        const sw = Math.max(1, Math.round(tw / blk));
        const sh = Math.max(1, Math.round(th / blk));
        const small = document.createElement("canvas");
        small.width = sw; small.height = sh;
        small.getContext("2d").drawImage(srcImg, 0, 0, sw, sh);
        c.width = tw; c.height = th;
        g.imageSmoothingEnabled = false;
        g.drawImage(small, 0, 0, sw, sh, 0, 0, tw, th);
      } else if (mode === "svgpng") {
        const sc = Number(scaleSel.value) || 2;
        c.width = Math.round(tw * sc); c.height = Math.round(th * sc);
        g.drawImage(srcImg, 0, 0, c.width, c.height);
      } else {
        c.width = tw; c.height = th;
        if (fmtSel.value === "image/jpeg") { g.fillStyle = "#ffffff"; g.fillRect(0, 0, tw, th); }
        g.drawImage(srcImg, 0, 0);
      }

      if (mode === "palette") {
        const p = document.createElement("canvas");
        p.width = 64; p.height = 64;
        const pg = p.getContext("2d");
        pg.drawImage(srcImg, 0, 0, 64, 64);
        const px = pg.getImageData(0, 0, 64, 64).data;
        const buckets = new Map();
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 128) continue;
          const r = px[i] & 0xe0, gg = px[i + 1] & 0xe0, b = px[i + 2] & 0xe0;
          const hex = `#${[r, gg, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
          buckets.set(hex, (buckets.get(hex) || 0) + 1);
        }
        const top = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
        const sw = el("div", { class: "sx-swatches" }, ...top.map(([hex]) =>
          el("button", { type: "button", class: "sx-swatch", onClick: () => ctx.copy(hex) },
            el("i", { style: { background: hex } }),
            el("span", { text: hex.toUpperCase() }),
          ),
        ));
        extraBox.append(ctx.panel("Dominant colors (click to copy)", sw));
      }

      const mime = fmtSel.value;
      const q = Number(qIn.value) / 100;
      const extMap = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/bmp": "bmp" };
      outBlob = mime === "image/bmp" ? canvasToBmpBlob(c) : await new Promise((res) => c.toBlob(res, mime, q));
      if (disposed || !outBlob) return;
      outName = `${stem}-${mode}.${extMap[mime] || "png"}`;

      deferRevoke(outUrl);
      outUrl = URL.createObjectURL(outBlob);
      afterImg.src = outUrl;
      afterCap.textContent = `${c.width} × ${c.height} · ${ctx.fmtBytes(outBlob.size)}`;

      const diffPct = srcFile.size ? Math.round(((outBlob.size - srcFile.size) / srcFile.size) * 100) : 0;
      saveBadge.hidden = false;
      saveBadge.className = `sx-save${diffPct > 0 ? " sx-save--up" : ""}`;
      saveBadge.textContent = `${ctx.fmtBytes(srcFile.size)} → ${ctx.fmtBytes(outBlob.size)} (${diffPct > 0 ? "+" : ""}${diffPct}%)`;
      dlBtn.disabled = false;

      if (mode === "base64") {
        const uri = c.toDataURL(mime, q);
        extraBox.append(ctx.panel("Base64 Data URI",
          el("textarea", { readonly: true, value: uri }),
          el("div", { class: "sx-btns", style: { marginTop: "8px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy Data URI", onClick: () => ctx.copy(uri) }),
          ),
        ));
      }
    }

    function loadFile(file) {
      if (disposed || !file) return;
      srcFile = file;
      deferRevoke(srcUrl);
      const url = URL.createObjectURL(file);
      srcUrl = url;
      const img = new Image();
      img.onload = () => {
        if (disposed || srcUrl !== url) return;
        srcImg = img;
        beforeImg.src = url;
        beforeCap.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${ctx.fmtBytes(file.size)}`;
        wIn.value = String(img.naturalWidth);
        hIn.value = String(img.naturalHeight);
        render();
      };
      img.src = url;
    }

    wIn.addEventListener("input", () => {
      if (lockCb.checked && srcImg && Number(wIn.value) > 0) {
        hIn.value = String(Math.max(1, Math.round((Number(wIn.value) * srcImg.naturalHeight) / srcImg.naturalWidth)));
      }
      render();
    });
    hIn.addEventListener("input", () => {
      if (lockCb.checked && srcImg && Number(hIn.value) > 0) {
        wIn.value = String(Math.max(1, Math.round((Number(hIn.value) * srcImg.naturalWidth) / srcImg.naturalHeight)));
      }
      render();
    });
    qIn.addEventListener("input", () => { qOut.textContent = `${qIn.value}%`; render(); });
    radIn.addEventListener("input", () => { radOut.textContent = `${radIn.value}px`; render(); });
    tolIn.addEventListener("input", () => { tolOut.textContent = tolIn.value; render(); });
    [fmtSel, ratioSel, filterSel, bgTargetSel, gradSel, padIn, wmIn, pixIn, scaleSel].forEach((n) => n.addEventListener("input", render));

    mount.append(
      ctx.panel("1. Choose an image",
        ctx.fileDrop({ accept: mode === "svgpng" ? ".svg,image/svg+xml" : "image/*", label: "Drop an image here or click to pick", hint: "PNG, JPEG, WebP, GIF, BMP or SVG — stays in your browser", onFiles: (fs) => loadFile(fs[0]) }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Load sample photo", onClick: async () => loadFile(await makeSampleImageFile()) }),
        ),
      ),
      controls.childNodes.length ? ctx.panel("2. Settings", controls) : null,
      ctx.panel("Result",
        el("div", { class: "sx-btns", style: { marginBottom: "10px" } }, dlBtn, saveBadge),
        el("div", { class: "sx-previews" },
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, beforeImg), beforeCap),
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, afterImg), afterCap),
        ),
      ),
      extraBox,
    );

    if (ctx.file) loadFile(ctx.file);
    else makeSampleImageFile().then(loadFile);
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
    return new Promise((res) => c.toBlob((b) => res(new File([b], "sample-logo.png", { type: "image/png" })), "image/png"));
  }

  function runVectorize(mount, ctx) {
    const { el } = ctx;
    let srcFile = null, srcImg = null, srcUrl = null, outUrl = null;
    let svgText = "";
    let disposed = false;
    let timer = 0;
    let grid = null; // cached trace-grid pixels { key, data, tw, th }

    const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };
    const beforeImg = el("img", { alt: "Original raster preview" });
    const afterImg = el("img", { alt: "Vector SVG preview" });
    const beforeCap = el("div", { class: "sx-preview__cap" });
    const afterCap = el("div", { class: "sx-preview__cap" });
    const statsEl = el("span", { class: "sx-save", hidden: true });

    ctx.onCleanup(() => {
      disposed = true;
      clearTimeout(timer);
      beforeImg.removeAttribute("src");
      afterImg.removeAttribute("src");
      deferRevoke(srcUrl); srcUrl = null;
      deferRevoke(outUrl); outUrl = null;
    });

    const stem = () => ((srcFile && srcFile.name.replace(/\.[^.]+$/, "")) || "image");
    const copyBtn = el("button", { type: "button", class: "btn btn--ghost", text: "Copy SVG", disabled: true, onClick: () => { if (svgText) ctx.copy(svgText); } });
    const dlBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download .svg", disabled: true, onClick: () => { if (svgText) ctx.download(new Blob([svgText], { type: "image/svg+xml" }), `${stem()}.svg`, "image/svg+xml"); } });

    const modeSel = el("select", {},
      el("option", { value: "bw", text: "B&W logo / line art" }),
      el("option", { value: "color", text: "Poster color (2–12 colors)" }),
    );
    const sizeSel = el("select", {},
      el("option", { value: "192", text: "192 px (fastest)" }),
      el("option", { value: "256", text: "256 px" }),
      el("option", { value: "384", text: "384 px (balanced)" }),
      el("option", { value: "512", text: "512 px (finest)" }),
    );
    sizeSel.value = "384";
    const thrIn = el("input", { type: "range", min: "0", max: "255", value: "128" });
    const thrOut = el("output", { text: "128" });
    const invCb = el("input", { type: "checkbox" });
    const specIn = el("input", { type: "range", min: "0", max: "100", value: "6" });
    const specOut = el("output", { text: "6 px" });
    const smoothIn = el("input", { type: "range", min: "0", max: "10", value: "5" });
    const smoothOut = el("output", { text: "5" });
    const curveCb = el("input", { type: "checkbox", checked: true });
    const fgIn = el("input", { type: "color", value: "#0b0c0f" });
    const transCb = el("input", { type: "checkbox", checked: true });
    const bgIn = el("input", { type: "color", value: "#ffffff" });
    const colorsIn = el("input", { type: "range", min: "2", max: "12", value: "6" });
    const colorsOut = el("output", { text: "6" });

    const field = (label, input, out) => el("label", { class: "sx-field" }, el("span", {}, label, out ? [" ", out] : null), input);
    const thrField = field("Threshold (0–255)", thrIn, thrOut);
    const invField = el("label", { class: "sx-check" }, invCb, "Invert");
    const fgField = field("Foreground color", fgIn);
    const transField = el("label", { class: "sx-check" }, transCb, "Transparent background");
    const bgField = field("Background color", bgIn);
    const colorsField = field("Colors", colorsIn, colorsOut);
    const bwOnly = [thrField, invField, fgField, transField];
    const syncVisibility = () => {
      const bw = modeSel.value === "bw";
      bwOnly.forEach((n) => { n.hidden = !bw; });
      bgField.hidden = !bw || transCb.checked;
      colorsField.hidden = bw;
    };

    const controls = el("div", { class: "sx-row" },
      field("Tracing mode", modeSel), thrField, invField, colorsField,
      field("Speckle filter", specIn, specOut), field("Smoothness", smoothIn, smoothOut),
      el("label", { class: "sx-check" }, curveCb, "Smooth curves"),
      fgField, transField, bgField, field("Trace size", sizeSel),
    );

    function prepareGrid() {
      const natW = srcImg.naturalWidth || 512, natH = srcImg.naturalHeight || 512;
      const maxDim = Number(sizeSel.value) || 384;
      const k = Math.min(1, maxDim / Math.max(natW, natH));
      const tw = Math.max(1, Math.round(natW * k)), th = Math.max(1, Math.round(natH * k));
      const key = `${srcUrl}|${tw}x${th}`;
      if (grid && grid.key === key) return grid;
      const c = document.createElement("canvas");
      c.width = tw; c.height = th;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.imageSmoothingQuality = "high";
      g.drawImage(srcImg, 0, 0, tw, th);
      grid = { key, data: g.getImageData(0, 0, tw, th).data, tw, th, natW, natH };
      return grid;
    }

    function render() {
      if (disposed || !srcImg || !srcFile) return;
      const t0 = performance.now();
      let res;
      let gr;
      try {
        gr = prepareGrid();
        res = VEC.vectorize(gr.data, gr.tw, gr.th, {
          width: gr.natW, height: gr.natH, mode: modeSel.value,
          threshold: Number(thrIn.value), invert: invCb.checked, speckle: Number(specIn.value),
          smooth: Number(smoothIn.value), curves: curveCb.checked, fg: fgIn.value, bg: bgIn.value,
          transparent: transCb.checked, colors: Number(colorsIn.value),
        });
      } catch (err) {
        statsEl.hidden = false;
        statsEl.textContent = `Could not trace this image: ${err && err.message ? err.message : err}`;
        return;
      }
      svgText = res.svg;
      const blob = new Blob([svgText], { type: "image/svg+xml" });
      deferRevoke(outUrl);
      outUrl = URL.createObjectURL(blob);
      afterImg.src = outUrl;
      const ms = Math.round(performance.now() - t0);
      afterCap.textContent = `viewBox 0 0 ${res.width} ${res.height} · trace grid ${gr.tw} × ${gr.th}`;
      statsEl.hidden = false;
      statsEl.textContent = `${res.pathCount} ${res.pathCount === 1 ? "path" : "paths"} · ${res.contours} contours · ${(blob.size / 1024).toFixed(1)} KB SVG · ${ms} ms`;
      copyBtn.disabled = false;
      dlBtn.disabled = false;
    }

    const schedule = () => { clearTimeout(timer); timer = setTimeout(render, 60); };

    function loadFile(file) {
      if (disposed || !file) return;
      srcFile = file;
      deferRevoke(srcUrl);
      const url = URL.createObjectURL(file);
      srcUrl = url;
      grid = null;
      const img = new Image();
      img.onload = () => {
        if (disposed || srcUrl !== url) return;
        srcImg = img;
        beforeImg.src = url;
        beforeCap.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${ctx.fmtBytes(file.size)}`;
        render();
      };
      img.onerror = () => {
        if (disposed || srcUrl !== url) return;
        statsEl.hidden = false;
        statsEl.textContent = "That file could not be decoded as an image.";
      };
      img.src = url;
    }

    thrIn.addEventListener("input", () => { thrOut.textContent = thrIn.value; schedule(); });
    specIn.addEventListener("input", () => { specOut.textContent = `${specIn.value} px`; schedule(); });
    smoothIn.addEventListener("input", () => { smoothOut.textContent = smoothIn.value; schedule(); });
    colorsIn.addEventListener("input", () => { colorsOut.textContent = colorsIn.value; schedule(); });
    modeSel.addEventListener("input", () => { syncVisibility(); schedule(); });
    transCb.addEventListener("input", () => { syncVisibility(); schedule(); });
    [invCb, curveCb, fgIn, bgIn, sizeSel].forEach((n) => n.addEventListener("input", schedule));
    syncVisibility();

    mount.append(
      ctx.panel("1. Choose an image",
        ctx.fileDrop({ accept: "image/*", label: "Drop a PNG, JPG or logo here, or click to pick", hint: "PNG, JPEG, WebP, GIF, BMP — traced in your browser, zero uploads", onFiles: (fs) => loadFile(fs[0]) }),
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Load sample logo", onClick: async () => loadFile(await makeLogoSampleFile()) }),
        ),
      ),
      ctx.panel("2. Tracing settings", controls),
      ctx.panel("Result",
        el("div", { class: "sx-btns", style: { marginBottom: "10px" } }, dlBtn, copyBtn, statsEl),
        el("div", { class: "sx-previews" },
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, beforeImg), beforeCap),
          el("div", { class: "sx-preview" }, el("div", { class: "sx-preview__box" }, afterImg), afterCap),
        ),
        el("p", { class: "muted", style: { marginTop: "12px", fontSize: "12.5px", lineHeight: "19px" } },
          "Need gigapixel / full spline VTracer 1.0 tracing on desktop? Run ",
          el("code", { text: "oxi logo.png logo.svg" }), " or ", el("code", { text: "oxi image trace" }), ".",
        ),
      ),
    );

    if (ctx.file) loadFile(ctx.file);
    else makeLogoSampleFile().then(loadFile);
  }

  /* ------------------------------------------------ PURE-JS QR CODE ENCODER (v1–v6 ECC-M) */
  const QR_SPEC = [
    null,
    { size: 21, dataBytes: 16, ecBytes: 10, align: [] },
    { size: 25, dataBytes: 28, ecBytes: 16, align: [6, 18] },
    { size: 29, dataBytes: 44, ecBytes: 26, align: [6, 22] },
    { size: 33, dataBytes: 64, ecBytes: 18, blocks: 2, align: [6, 26] },
    { size: 37, dataBytes: 86, ecBytes: 24, blocks: 2, align: [6, 30] },
    { size: 41, dataBytes: 108, ecBytes: 16, blocks: 4, align: [6, 34] },
  ];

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

  function buildQrMatrix(text) {
    const raw = new TextEncoder().encode(text || "https://oxibench.dev");
    let ver = 1;
    while (ver < QR_SPEC.length && raw.length + 2 > QR_SPEC[ver].dataBytes) ver++;
    if (ver >= QR_SPEC.length) ver = QR_SPEC.length - 1;
    const spec = QR_SPEC[ver];
    const payload = raw.subarray(0, Math.max(0, spec.dataBytes - 2));

    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    pushBits(0b0100, 4); // byte mode
    pushBits(payload.length, 8);
    for (const b of payload) pushBits(b, 8);
    pushBits(0, Math.min(4, spec.dataBytes * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const dataCW = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
      dataCW.push(v);
    }
    const padBytes = [0xec, 0x11];
    for (let p = 0; dataCW.length < spec.dataBytes; p++) dataCW.push(padBytes[p & 1]);

    const numBlocks = spec.blocks || 1;
    const blockLen = spec.dataBytes / numBlocks;
    const dataBlocks = [], ecBlocks = [];
    for (let b = 0; b < numBlocks; b++) {
      const slice = dataCW.slice(b * blockLen, (b + 1) * blockLen);
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecBytes));
    }
    const codewords = [];
    for (let i = 0; i < blockLen; i++) for (const blk of dataBlocks) codewords.push(blk[i]);
    for (let i = 0; i < spec.ecBytes; i++) for (const blk of ecBlocks) codewords.push(blk[i]);

    const N = spec.size;
    const mat = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
    const setFn = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) mat[r][c] = v ? 1 : 0; };
    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(r0 + r, c0 + c, dark);
      }
    };
    finder(0, 0); finder(0, N - 7); finder(N - 7, 0);
    for (let i = 8; i < N - 8; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    for (const r of spec.align) for (const c of spec.align) {
      if ((r === 6 && c === 6) || (r === 6 && c === N - 7) || (r === N - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
    setFn(4 * ver + 9, 8, true); // dark module

    // Reserve format areas
    for (let i = 0; i < 9; i++) {
      if (mat[8][i] === -1) mat[8][i] = 2;
      if (mat[i][8] === -1) mat[i][8] = 2;
    }
    for (let i = 0; i < 8; i++) {
      if (mat[8][N - 1 - i] === -1) mat[8][N - 1 - i] = 2;
      if (mat[N - 1 - i][8] === -1) mat[N - 1 - i][8] = 2;
    }

    // Place data bits with mask 0: (r + c) % 2 === 0
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let col = N - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      const up = ((col + (col < 6 ? 1 : 0)) % 4) === 0;
      for (let step = 0; step < N; step++) {
        const row = up ? N - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (mat[row][c] !== -1) continue;
          const bit = bitIdx < totalBits ? (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1 : 0;
          bitIdx++;
          mat[row][c] = bit ^ (((row + c) & 1) === 0 ? 1 : 0);
        }
      }
    }

    // ECC M (00) + mask 0 (000) => 5-bit data = 0b00000 => format bits with BCH + mask 0x5412 = 0x5412
    const fmt = 0x5412;
    const fbit = (i) => (fmt >> i) & 1;
    const c1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
    const c2 = [[N-1,8],[N-2,8],[N-3,8],[N-4,8],[N-5,8],[N-6,8],[N-7,8],[8,N-8],[8,N-7],[8,N-6],[8,N-5],[8,N-4],[8,N-3],[8,N-2],[8,N-1]];
    for (let i = 0; i < 15; i++) {
      const b = fbit(14 - i);
      mat[c1[i][0]][c1[i][1]] = b;
      mat[c2[i][0]][c2[i][1]] = b;
    }
    return mat;
  }

  E.qr = function runQr(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "url";
    const { el } = ctx;
    const fgIn = el("input", { type: "color", value: "#0b0c0f" });
    const bgIn = el("input", { type: "color", value: "#ffffff" });
    const qrBox = el("div", { class: "sx-qr" });
    let curSvg = "";
    let curMat = [];

    const inputs = el("div", { class: "sx-row" });
    let getPayload;
    if (mode === "wifi") {
      const ssid = el("input", { type: "text", value: "Oxibench-Guest" });
      const pass = el("input", { type: "text", value: "local-only-2026" });
      const sec = el("select", {}, el("option", { value: "WPA", text: "WPA/WPA2" }), el("option", { value: "nopass", text: "Open" }));
      inputs.append(
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Network name (SSID)" }), ssid),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Password" }), pass),
        el("label", { class: "sx-field" }, el("span", { text: "Security" }), sec),
      );
      getPayload = () => `WIFI:T:${sec.value};S:${ssid.value};P:${pass.value};;`;
    } else if (mode === "vcard") {
      const nm = el("input", { type: "text", value: "Alex Rivera" });
      const ph = el("input", { type: "tel", value: "+1-555-0199" });
      const em = el("input", { type: "email", value: "alex@oxibench.dev" });
      inputs.append(
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Full name" }), nm),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Phone" }), ph),
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Email" }), em),
      );
      getPayload = () => `BEGIN:VCARD\nVERSION:3.0\nFN:${nm.value}\nTEL:${ph.value}\nEMAIL:${em.value}\nEND:VCARD`;
    } else {
      const txt = el("input", { type: "url", value: "https://oxibench.dev" });
      inputs.append(el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "URL or text (up to 106 bytes)" }), txt));
      getPayload = () => txt.value || "https://oxibench.dev";
    }

    function render() {
      const payload = getPayload();
      curMat = buildQrMatrix(payload);
      const N = curMat.length;
      const qz = 4;
      const dim = N + qz * 2;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("xmlns", SVG_NS);
      svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
      svg.setAttribute("width", "280");
      svg.setAttribute("height", "280");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", `QR code for ${payload.slice(0, 40)}`);
      const bg = document.createElementNS(SVG_NS, "rect");
      bg.setAttribute("width", String(dim)); bg.setAttribute("height", String(dim)); bg.setAttribute("fill", bgIn.value);
      svg.appendChild(bg);
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (curMat[r][c] === 1) {
            const rect = document.createElementNS(SVG_NS, "rect");
            rect.setAttribute("x", String(c + qz));
            rect.setAttribute("y", String(r + qz));
            rect.setAttribute("width", "1");
            rect.setAttribute("height", "1");
            rect.setAttribute("fill", fgIn.value);
            svg.appendChild(rect);
          }
        }
      }
      qrBox.textContent = "";
      qrBox.appendChild(svg);
      curSvg = new XMLSerializer().serializeToString(svg);
    }

    function downloadPng() {
      const N = curMat.length, qz = 4, scale = 12, dim = (N + qz * 2) * scale;
      const c = document.createElement("canvas");
      c.width = dim; c.height = dim;
      const g = c.getContext("2d");
      g.fillStyle = bgIn.value; g.fillRect(0, 0, dim, dim);
      g.fillStyle = fgIn.value;
      for (let r = 0; r < N; r++) for (let col = 0; col < N; col++) {
        if (curMat[r][col] === 1) g.fillRect((col + qz) * scale, (r + qz) * scale, scale, scale);
      }
      c.toBlob((b) => ctx.download(b, `oxibench-qr-${mode}.png`, "image/png"), "image/png");
    }

    inputs.addEventListener("input", render);
    fgIn.addEventListener("input", render);
    bgIn.addEventListener("input", render);

    mount.append(
      ctx.panel("Content & colors",
        inputs,
        el("div", { class: "sx-row", style: { marginTop: "10px" } },
          el("label", { class: "sx-field" }, el("span", { text: "Foreground" }), fgIn),
          el("label", { class: "sx-field" }, el("span", { text: "Background" }), bgIn),
        ),
      ),
      ctx.panel("Live QR code",
        qrBox,
        el("div", { class: "sx-btns", style: { marginTop: "12px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Download SVG", onClick: () => ctx.download(curSvg, `oxibench-qr-${mode}.svg`, "image/svg+xml") }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Download PNG", onClick: downloadPng }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Copy SVG", onClick: () => ctx.copy(curSvg) }),
        ),
      ),
    );
    render();
  };

  /* ------------------------------------------------ ZIP ENGINE */
  E.zip = function runZip(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "create";
    const { el } = ctx;
    if (mode === "create") {
      const list = [];
      const ul = el("ul", { class: "sx-files" });
      const buildBtn = el("button", { type: "button", class: "btn btn--primary", text: "Download ZIP", disabled: true, onClick: async () => {
        const items = [];
        for (const f of list) items.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
        ctx.download(buildZip(items), "oxibench-bundle.zip", "application/zip");
      } });
      function draw() {
        ul.textContent = "";
        list.forEach((f, i) => ul.append(el("li", {},
          el("span", { text: f.name }),
          el("span", { class: "muted", text: ctx.fmtBytes(f.size) }),
          el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "×", onClick: () => { list.splice(i, 1); draw(); } }),
        )));
        buildBtn.disabled = list.length === 0;
      }
      mount.append(ctx.panel("Add files to bundle",
        ctx.fileDrop({ multiple: true, label: "Drop files here or click to add", hint: "Builds a standard .zip locally in memory", onFiles: (fs) => { list.push(...fs); draw(); } }),
        ul,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } }, buildBtn),
      ));
      if (ctx.file) { list.push(ctx.file); draw(); }
      return;
    }

    const outBox = el("div", {});
    async function loadZip(file) {
      const u8 = new Uint8Array(await file.arrayBuffer());
      const entries = parseZipEntries(u8);
      outBox.textContent = "";
      if (!entries.length) {
        outBox.append(el("div", { class: "sx-msg sx-msg--err", text: "No ZIP central directory found in this file." }));
        return;
      }
      const tbody = el("tbody");
      for (const entry of entries) {
        const btn = entry.name.endsWith("/") ? null : el("button", { type: "button", text: "Save", onClick: async () => {
          try {
            const bytes = await extractZipEntry(u8, entry);
            ctx.download(bytes, entry.name.split("/").pop() || "file.bin");
          } catch (err) { ctx.toast(err.message); }
        } });
        tbody.append(el("tr", {},
          el("td", { text: entry.name }),
          el("td", { class: "num", text: ctx.fmtBytes(entry.uncompSize) }),
          el("td", { class: "num", text: entry.method === 0 ? "Stored" : entry.method === 8 ? "Deflate" : `Method ${entry.method}` }),
          el("td", {}, btn),
        ));
      }
      outBox.append(el("div", { class: "sx-table-wrap" },
        el("table", { class: "sx-table" },
          el("thead", {}, el("tr", {}, el("th", { text: "Entry" }), el("th", { class: "num", text: "Size" }), el("th", { class: "num", text: "Method" }), el("th", { text: "Action" }))),
          tbody,
        ),
      ));
    }
    mount.append(
      ctx.panel("Open a ZIP, DOCX, XLSX or PPTX", ctx.fileDrop({ accept: ".zip,.docx,.xlsx,.pptx,.epub,.odt", label: "Drop archive here", onFiles: (fs) => loadZip(fs[0]) })),
      outBox,
    );
    if (ctx.file) loadZip(ctx.file);
  };

  /* ------------------------------------------------ HEX VIEWER */
  E.hex = function runHex(mount, ctx) {
    const { el } = ctx;
    const pre = el("pre", { class: "sx-out", text: "Drop any file to inspect its raw bytes." });
    async function load(file) {
      const u8 = new Uint8Array(await file.arrayBuffer());
      const limit = Math.min(u8.length, 4096);
      const lines = [];
      for (let i = 0; i < limit; i += 16) {
        const slice = u8.subarray(i, Math.min(i + 16, limit));
        const hex = Array.from(slice).map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
        const asc = Array.from(slice).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
        lines.push(`${i.toString(16).padStart(8, "0")}  ${hex}  |${asc}|`);
      }
      if (u8.length > limit) lines.push(`… showing first ${ctx.fmtBytes(limit)} of ${ctx.fmtBytes(u8.length)}`);
      pre.textContent = lines.join("\n");
    }
    mount.append(
      ctx.panel("Choose file", ctx.fileDrop({ label: "Drop any file for hex + ASCII dump", onFiles: (fs) => load(fs[0]) })),
      ctx.panel("Bytes", pre),
    );
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ INSPECT ENGINE */
  E.inspect = function runInspect(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "file";
    const { el } = ctx;
    const out = el("div", {});
    async function load(file) {
      const info = await window.OXI_INSPECT_FILE(file);
      out.textContent = "";
      const rows = [["File", file.name], ["Format", info.format], ["Size", ctx.fmtBytes(info.size)], ["MIME", info.mime], ...info.details];
      if (info.sha256) rows.push(["SHA-256", info.sha256]);
      out.append(ctx.panel("Inspection report",
        el("dl", { class: "sx-kv" }, ...rows.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { class: v.length > 24 ? "is-small" : null, text: v })))),
      ));
      if (mode === "office") {
        const u8 = new Uint8Array(await file.arrayBuffer());
        const entries = parseZipEntries(u8);
        if (entries.length) {
          out.append(ctx.panel(`OOXML package parts (${entries.length})`,
            el("div", { class: "sx-table-wrap" },
              el("table", { class: "sx-table" },
                el("thead", {}, el("tr", {}, el("th", { text: "Part path" }), el("th", { class: "num", text: "Size" }))),
                el("tbody", {}, ...entries.map((en) => el("tr", {}, el("td", { text: en.name }), el("td", { class: "num", text: ctx.fmtBytes(en.uncompSize) })))),
              ),
            ),
          ));
        }
      }
    }
    mount.append(
      ctx.panel("Inspect a file", ctx.fileDrop({ label: "Drop any file to identify & verify", onFiles: (fs) => load(fs[0]) })),
      out,
    );
    if (ctx.file) load(ctx.file);
  };

  /* ------------------------------------------------ WASM & APPLE PRO BRIDGES */
  E.wasm = function runWasm(mount, ctx) {
    const { el } = ctx;
    const statusBox = el("div", {});
    const cmdPre = el("pre", { class: "sx-out", text: ctx.tool.cli || "oxi --help" });
    let loadedFile = null;

    async function handleFiles(files) {
      loadedFile = files[0];
      const info = await window.OXI_INSPECT_FILE(loadedFile);
      const customCmd = (ctx.tool.cli || `oxi "${loadedFile.name}" out`).replace(/\b(?:a\.pdf|big\.pdf|report\.pdf|scan\.pdf|in\.pdf|locked\.pdf|letter\.docx|notes\.md|deck\.pptx|book\.xlsx|pack\.7z|big\.log|in\.txt)\b/, loadedFile.name);
      cmdPre.textContent = customCmd;
      statusBox.textContent = "";
      statusBox.append(ctx.panel("File ready",
        el("dl", { class: "sx-kv" },
          el("div", {}, el("dt", { text: "File" }), el("dd", { class: "is-small", text: loadedFile.name })),
          el("div", {}, el("dt", { text: "Format" }), el("dd", { text: info.format })),
          el("div", {}, el("dt", { text: "Size" }), el("dd", { text: ctx.fmtBytes(info.size) })),
          ...info.details.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { text: v }))),
        ),
        el("div", { class: "sx-msg", style: { marginTop: "12px" }, text: "Full pure-Rust PDF, Office, Typst, 7z and age codecs run via the free 30.1 MiB Oxibench Desktop App / CLI (or when hosted with @oxibench/wasm modules)." }),
      ));
    }

    mount.append(
      ctx.panel("Drop file to inspect & prepare command",
        ctx.fileDrop({ multiple: true, label: "Drop file(s) here", hint: "Inspected locally; zero uploads", onFiles: handleFiles }),
      ),
      statusBox,
      ctx.panel("Run locally with Oxibench CLI or Desktop App",
        cmdPre,
        el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy CLI command", onClick: () => ctx.copy(cmdPre.textContent) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Open Desktop App & Install →", onClick: () => ctx.gotoAdvanced("install") }),
        ),
        ctx.tool.cat === "pdf" ? el("p", { class: "muted", style: { marginTop: "12px", fontSize: "12.5px", lineHeight: "19px" } },
          "Scanned PDF? ", el("code", { text: "oxi pdf ocr scan.pdf -o out.pdf --engine ml" }),
          " adds a searchable text layer with local ML OCR on Windows, Linux and macOS (Apple Vision is the macOS alternative).") : null,
      ),
    );
    if (ctx.file) handleFiles([ctx.file]);
  };

  E.apple = function runApple(mount, ctx) {
    const { el } = ctx;
    const cmds = Array.isArray(ctx.tool.cmds) ? ctx.tool.cmds : [[ctx.tool.cat === "apple" && ctx.tool.badge === "Mac" ? "macOS only — Apple Vision / ImageIO" : "Run locally", ctx.tool.cli || "oxi apple --help"]];
    const crossPlatform = Array.isArray(ctx.tool.cmds);
    const blocks = cmds.map(([label, cmd]) => el("div", { class: "sx-cmd", style: { marginTop: "12px" } },
      el("span", { class: "label", text: label }),
      el("pre", { class: "sx-out", style: { marginTop: "6px" }, text: cmd }),
      el("div", { class: "sx-btns", style: { marginTop: "8px" } },
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy command", onClick: () => ctx.copy(cmd) }),
      ),
    ));
    mount.append(
      ctx.panel(crossPlatform ? "Local ML on Windows, Linux & Mac — plus Apple Vision on macOS" : "On-device macOS Apple Vision & ImageIO",
        el("div", { class: "sx-msg sx-msg--ok", text: crossPlatform
          ? "Runs 100% on your own machine — zero cloud uploads, zero watermarks. The cross-platform ML engine (OCRia-nano-1 OCR, u2netp background removal) works the same on Windows, Linux and macOS; Mac users can also pick Apple Vision."
          : "Runs 100% locally on your Mac's Apple Neural Engine & ImageIO hardware — zero cloud uploads, zero watermarks. On Windows and Linux use the ML tools (oxi ml ocr, oxi ml remove-background) instead." }),
        ...blocks,
        el("div", { class: "sx-btns", style: { marginTop: "14px" } },
          el("button", { type: "button", class: "btn btn--primary", text: crossPlatform ? "Copy cross-platform command" : "Copy Mac CLI command", onClick: () => ctx.copy(cmds[0][1]) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Install the CLI & Desktop App →", onClick: () => ctx.gotoAdvanced(crossPlatform ? "install" : "apple") }),
        ),
      ),
    );
  };
})();
