// End-to-end checks for every tool in simple-engines-media.js (image, QR, ZIP, hex, inspect, Apple).
// Feeds each tool generated input, runs it, and verifies the real output: decodes images again
// (dimensions, magic bytes, pixels, EXIF gone), unpacks ZIPs, scans QR codes back with
// BarcodeDetector, checks a 6000 × 4000 photo does not freeze the page, and checks layout
// (no legacy panels, no console errors, no horizontal overflow at 390 px in both themes).
//
//   cd /Users/foysalplanck/.t3/projects/oxibench && PORT=8123 node site/scripts/serve.mjs &
//   node site/scripts/dev/tools-media.mjs [only-id ...]
import { launch } from './shell-cdp.mjs';

const BASE = process.env.BASE || 'http://localhost:8123/';
const only = process.argv.slice(2);
const ALL = ['image-compress', 'image-convert', 'image-resize', 'image-crop', 'image-avatar', 'image-rounded', 'image-rotate', 'image-filters',
  'img-to-svg', 'image-bg-remove', 'screenshot-studio', 'image-watermark', 'image-pixelate', 'image-palette', 'image-base64', 'svg-to-png',
  'image-icon', 'strip-exif', 'qr-code', 'qr-wifi', 'qr-vcard', 'zip-create', 'zip-extract', 'hex-viewer', 'file-inspect', 'office-inspect',
  'pdf-info', 'apple-heic'];
const want = (id) => !only.length || only.includes(id);

let fails = 0, passes = 0;
const ok = (name, cond, extra = '') => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra && !cond ? `  ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
};

// Page-side helpers: fixture makers, download capture, decoders.
const HELPERS = `(() => {
  if (window.__T) return;
  const blobs = new Map();
  const oc = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { const u = oc(b); if (b instanceof Blob) blobs.set(u, b); return u; };
  window.__dl = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__dl.push({ name: this.download, blob: blobs.get(this.href) }); return; } return click.call(this); };
  const canvas = (w, h, draw) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); draw(g, w, h); return c; };
  const toFile = (c, name, type, q) => new Promise((r) => c.toBlob((b) => r(new File([b], name, { type })), type, q));
  const quad = (g, w, h) => { g.fillStyle = "#ff0000"; g.fillRect(0, 0, w / 2, h / 2); g.fillStyle = "#00ff00"; g.fillRect(w / 2, 0, w / 2, h / 2); g.fillStyle = "#0000ff"; g.fillRect(0, h / 2, w / 2, h / 2); g.fillStyle = "#ffffff"; g.fillRect(w / 2, h / 2, w / 2, h / 2); };
  const noisy = (g, w, h) => { const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, "#335"); gr.addColorStop(1, "#e94"); g.fillStyle = gr; g.fillRect(0, 0, w, h); let s = 7; for (let i = 0; i < 4000; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; g.fillStyle = "hsl(" + (s % 360) + ",70%,60%)"; g.fillRect(s % w, (s >> 8) % h, 6, 6); } };
  window.__T = {
    quadPng: (w, h, name = "quad.png") => toFile(canvas(w, h, quad), name, "image/png"),
    quadJpg: (w, h, name = "quad.jpg") => toFile(canvas(w, h, quad), name, "image/jpeg", 0.95),
    photo: (w, h, name = "photo.jpg", q = 0.98) => toFile(canvas(w, h, noisy), name, "image/jpeg", q),
    photoPng: (w, h, name = "photo.png") => toFile(canvas(w, h, noisy), name, "image/png"),
    logo: () => toFile(canvas(400, 300, (g) => { g.fillStyle = "#fff"; g.fillRect(0, 0, 400, 300); g.fillStyle = "#000"; g.fillRect(100, 75, 200, 150); }), "logo.png", "image/png"),
    halves: () => toFile(canvas(200, 100, (g) => { g.fillStyle = "#ff0000"; g.fillRect(0, 0, 100, 100); g.fillStyle = "#0000ff"; g.fillRect(100, 0, 100, 100); }), "halves.png", "image/png"),
    file: (bytes, name, type) => new File([bytes], name, { type: type || "" }),
    drop(files) {
      const box = document.querySelector(".sx-wb .sx-file");
      const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f));
      box.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    act() { const b = [...document.querySelectorAll(".sx-act")].find((x) => x.offsetParent); if (!b) return "none"; if (b.disabled) return "disabled"; b.click(); return "ok"; },
    busy: () => Boolean(document.querySelector(".sx-act.is-busy")),
    status: () => { const s = document.querySelector(".sx-status"); return s && !s.hidden ? s.innerText : ""; },
    resNames: () => [...document.querySelectorAll(".sx-wb__res .sx-res__name")].map((n) => n.textContent),
    async downloads() {
      window.__dl = [];
      for (const b of [...document.querySelectorAll(".sx-wb__res .sx-res__item button")].filter((x) => /Download/.test(x.textContent))) b.click();
      return window.__dl;
    },
    async downloadAll() { window.__dl = []; const b = [...document.querySelectorAll(".sx-wb__res .sx-res__head button")].find((x) => /Download all/.test(x.textContent)); if (!b) return null; b.click(); for (let i = 0; i < 100 && !window.__dl.length; i++) await new Promise((r) => setTimeout(r, 50)); return window.__dl[0] || null; },
    async bytes(blob) { return new Uint8Array(await blob.arrayBuffer()); },
    hex: (u8, n = 12) => [...u8.slice(0, n)].map((b) => b.toString(16).padStart(2, "0")).join(" "),
    async info(blob, points = []) {
      const u8 = new Uint8Array(await blob.arrayBuffer());
      const out = { size: blob.size, type: blob.type, magic: __T.hex(u8) };
      try {
        let bmp;
        if (/svg/.test(blob.type)) { const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode(); bmp = img; bmp.width = img.naturalWidth; }
        else bmp = await createImageBitmap(blob);
        out.w = bmp.width; out.h = bmp.height;
        const c = canvas(bmp.width, bmp.height, (g) => g.drawImage(bmp, 0, 0));
        const g = c.getContext("2d");
        out.px = points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
      } catch (e) { out.decodeErr = String(e); }
      return out;
    },
    async unzip(blob) {
      const u8 = new Uint8Array(await blob.arrayBuffer()); const dv = new DataView(u8.buffer);
      let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
      if (e < 0) return null;
      const n = dv.getUint16(e + 10, true); let off = dv.getUint32(e + 16, true); const out = [];
      for (let i = 0; i < n; i++) {
        const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true), usize = dv.getUint32(off + 24, true);
        const nl = dv.getUint16(off + 28, true), xl = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true), lo = dv.getUint32(off + 42, true);
        const name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nl));
        const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
        let data = u8.subarray(start, start + csize);
        if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
        out.push({ name, method, usize, len: data.length, text: data.length < 4000 ? new TextDecoder().decode(data) : null, sha: [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("") });
        off += 46 + nl + xl + cl;
      }
      return out;
    },
    async scan(blob) { let bmp; if (/svg/.test(blob.type)) { const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode(); bmp = canvas(600, 600, (g) => g.drawImage(img, 0, 0, 600, 600)); } else bmp = await createImageBitmap(blob); const r = await new BarcodeDetector({ formats: ["qr_code"] }).detect(bmp); return r.map((x) => x.rawValue); },
    sha: async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join(""),
    setVal(sel, v, root = document) { const n = root.querySelector(sel); n.value = v; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); return true; },
    opts: () => document.querySelector(".sx-sec--opts"),
    seg(label) { const b = [...document.querySelectorAll(".sx-sec--opts .sx-seg button")].find((x) => x.textContent.trim() === label); if (!b) return false; b.click(); return true; },
    selectByText(labelText, optionValue) { const f = [...document.querySelectorAll(".sx-sec--opts .sx-field")].find((x) => x.firstElementChild && x.firstElementChild.textContent.trim().startsWith(labelText)); const s = f && f.querySelector("select, input"); if (!s) return false; s.value = optionValue; s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); return true; },
  };
})()`;

const b = await launch();
const p = await b.page({ width: 1440, height: 900, theme: 'dark' });
await p.go(`${BASE}?mode=simple#/`, 1500);
await p.ev('localStorage.removeItem("oxi-prefs")');
await p.ev(HELPERS);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(expr, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const v = await p.ev(expr).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) return v;
    await sleep(80);
  }
}
async function open(id) {
  await p.ev(`location.hash = "#/t/${id}"`);
  await waitFor(`document.querySelector(".sx-wb") && document.title.includes(${JSON.stringify('')}) && true`);
  await sleep(250);
  p.errors.length = 0;
}
const T = (code) => p.ev(`(async () => { ${code} })()`);
async function runAction() {
  const r = await p.ev('__T.act()');
  if (r !== 'ok') return r;
  await sleep(60);
  await waitFor('!__T.busy()', 60000);
  await sleep(150);
  return 'ok';
}
const previewReady = () => waitFor('(() => { const b = document.querySelector(".sx-wb .sx-save"); return b && b.dataset.after ? Object.assign({}, b.dataset) : null; })()', 20000);
const layoutChecks = async (id) => {
  const r = await p.ev(`({ legacy: document.querySelector(".sx-ws__body")?.childElementCount ?? -1, panels: document.querySelectorAll(".sx-wb .sx-panel:not(.sx-sec)").length, opts: !!document.querySelector(".sx-wb__rail .sx-sec--opts") })`);
  ok(`${id}: on the ctx API (no legacy panels, options in the rail)`, r.legacy === 0 && r.panels === 0 && r.opts, r);
  ok(`${id}: no console errors`, p.errors.length === 0, p.errors.slice(0, 3));
};

/* ------------------------------------------------ image tools */
if (want('image-compress')) {
  await open('image-compress');
  await T(`__T.drop([await __T.photo(1600, 1000, "big-photo.jpg", 0.98)])`);
  const badge = await previewReady();
  ok('compress: live preview with exact before/after sizes', badge && Number(badge.after) < Number(badge.before), badge);
  ok('compress: run', (await runAction()) === 'ok');
  const dl = await T(`const d = await __T.downloads(); return Promise.all(d.map(async (x) => ({ name: x.name, ...(await __T.info(x.blob)) })))`);
  ok('compress: output is a smaller JPEG of the same size', dl.length === 1 && dl[0].magic.startsWith('ff d8 ff') && dl[0].w === 1600 && dl[0].h === 1000 && dl[0].size < Number(badge.before), dl);
  ok('compress: preview size equals the downloaded size (exact savings)', dl[0] && dl[0].size === Number(badge.after), { dl: dl[0] && dl[0].size, badge: badge && badge.after });
  // Batch: three files, Download all.
  await T(`__T.drop([await __T.photo(800, 600, "a.jpg"), await __T.photoPng(640, 480, "b.png"), await __T.photo(900, 700, "c.jpg")])`);
  const label = await p.ev('[...document.querySelectorAll(".sx-act")][0].textContent');
  ok('compress: batch label counts files', /Compress 4 images/.test(label), label);
  ok('compress: batch run', (await runAction()) === 'ok');
  const names = await p.ev('__T.resNames()');
  ok('compress: 4 results (PNG became WebP)', names.length === 4 && names.includes('b-small.webp'), names);
  const zip = await T(`const z = await __T.downloadAll(); return z ? { name: z.name, entries: await __T.unzip(z.blob) } : null`);
  ok('compress: Download all gives a ZIP with every file', zip && zip.entries && zip.entries.length === 4, zip && { name: zip.name, n: zip.entries && zip.entries.length });
  // Hostile input.
  await T(`__T.drop([__T.file(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]), "broken.jpg", "image/jpeg")])`);
  await T(`document.querySelector(".mx-files li:last-child .mx-files__pick").click()`);
  const err = await waitFor('/E-IMAGE/.test(__T.status()) && __T.status()');
  ok('compress: damaged JPEG gives a plain error with a code', /could not be decoded/.test(err || '') && /E-IMAGE-DECODE/.test(err || ''), err);
  await T(`__T.drop([__T.file(new Uint8Array(0), "empty.png", "image/png")])`);
  await T(`document.querySelector(".mx-files li:last-child .mx-files__pick").click()`);
  const err2 = await waitFor('/EMPTY/.test(__T.status()) && __T.status()');
  ok('compress: empty file gives E-IMAGE-EMPTY', /0 bytes/.test(err2 || ''), err2);
  // Removing the bad files lets the batch run clean.
  await T(`for (let i = 0; i < 2; i++) document.querySelector(".mx-files li:last-child .mx-files__x").click()`);
  ok('compress: Clear all empties the list', await T(`[...document.querySelectorAll(".mx-head button")].find((b) => /Clear all/.test(b.textContent)).click(); await new Promise((r) => setTimeout(r, 100)); return document.querySelector(".sx-act").disabled`));
  await layoutChecks('compress');

  // A 6000 × 4000 photo must not freeze the page.
  await T(`window.__big = await __T.photo(6000, 4000, "huge-6000x4000.jpg", 0.9)`);
  await T(`window.__lt = []; window.__po = new PerformanceObserver((l) => { for (const e of l.getEntries()) __lt.push(Math.round(e.duration)); }); __po.observe({ entryTypes: ["longtask"] }); __T.drop([__big])`);
  const big = await previewReady();
  ok('compress 6000×4000: preview finishes', Boolean(big), big);
  ok('compress 6000×4000: run', (await runAction()) === 'ok');
  const bigOut = await T(`const d = await __T.downloads(); __po.disconnect(); const i = await __T.info(d[0].blob); return { w: i.w, h: i.h, size: i.size, longest: Math.max(0, ...__lt), tasks: __lt.length }`);
  ok('compress 6000×4000: output decodes at 6000 × 4000', bigOut.w === 6000 && bigOut.h === 4000, bigOut);
  ok('compress 6000×4000: no main-thread task over 400 ms', bigOut.longest < 400, bigOut);
  await T(`window.__big = null`);

  // File size goal: the highest quality under the goal, then a smaller picture only when needed.
  await T(`[...document.querySelectorAll(".mx-head button")].find((b) => /Clear all/.test(b.textContent))?.click()`);
  await sleep(100);
  await T(`__T.drop([await __T.photo(1600, 1000, "goal.jpg", 0.98), await __T.photoPng(1200, 900, "goal.png")])`);
  await previewReady();
  ok('compress goal: the quality slider hides once a size goal is chosen', await T(`__T.setVal("[data-opt=goal]", "100"); await new Promise((r) => setTimeout(r, 300)); const q = [...document.querySelectorAll(".sx-sec--opts .sx-field")].find((f) => /^Quality/.test(f.textContent)); return q && q.hidden`));
  ok('compress goal: run under 100 KB', (await runAction()) === 'ok');
  let g = await T(`const d = await __T.downloads(); return Promise.all(d.map(async (x) => ({ name: x.name, ...(await __T.info(x.blob)) })))`);
  let notes = await p.ev('[...document.querySelectorAll(".sx-wb__res .sx-res__note")].map((n) => n.textContent)');
  ok('compress goal: both files are at most 100 KB, at full size, JPEG stays JPEG and PNG becomes WebP', g.length === 2 && g.every((x) => x.size <= 100000 && x.size > 40000 && !x.decodeErr) && g[0].w === 1600 && g[1].w === 1200 && g[0].name === 'goal-small.jpg' && g[1].name === 'goal-small.webp', g.map((x) => [x.name, x.size, x.w]));
  ok('compress goal: each result says the quality it used', notes.length === 2 && notes.every((n) => /^Under 100 KB at \d+% quality\.$/.test(n)), notes);
  await T(`__T.setVal("[data-opt=goal]", "custom"); __T.setVal("[data-opt=goalKb]", "8")`);
  await sleep(300);
  ok('compress goal: run under a custom 8 KB', (await runAction()) === 'ok');
  g = await T(`const d = await __T.downloads(); return Promise.all(d.map(async (x) => ({ name: x.name, ...(await __T.info(x.blob)) })))`);
  notes = await p.ev('[...document.querySelectorAll(".sx-wb__res .sx-res__note")].map((n) => n.textContent)');
  ok('compress goal: 8 KB needs a smaller picture, and the note says so', g.length === 2 && g.every((x) => x.size <= 8000 && x.w < 1600 && !x.decodeErr) && notes.every((n) => /Under 8 KB: \d+% quality and scaled to \d+ × \d+/.test(n)), { g: g.map((x) => [x.name, x.size, x.w, x.h]), notes });
  await T(`__T.setVal("[data-opt=goalKb]", "1")`);
  await sleep(300);
  await runAction();
  const gErr = await waitFor('/E-IMAGE-OPTIONS/.test(__T.status()) && __T.status()');
  ok('compress goal: a goal under 5 KB is refused with a code', /at least 5 KB/.test(gErr || ''), gErr);
  await T(`__T.setVal("[data-opt=goal]", "")`);
}

if (want('image-convert')) {
  await open('image-convert');
  await T(`__T.drop([await __T.quadPng(300, 200)])`);
  await previewReady();
  await p.ev('__T.selectByText("Convert to", "image/webp")');
  await sleep(500);
  ok('convert: run', (await runAction()) === 'ok');
  let o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[10, 10], [290, 190]])) }`);
  ok('convert: PNG → WebP (RIFF…WEBP, 300 × 200, colours kept)', /^52 49 46 46 .. .. .. .. 57 45 42 50/.test(o.magic) && o.w === 300 && o.h === 200 && o.px[0][0] > 240 && o.px[1][0] > 240 && o.px[1][2] > 240 && o.name === 'quad.webp', o);
  await p.ev('__T.selectByText("Convert to", "image/x-icon")'); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); const u = await __T.bytes(d[0].blob); return { name: d[0].name, magic: __T.hex(u, 8) }`);
  ok('convert: ICO header (00 00 01 00, 1 image)', o.magic.startsWith('00 00 01 00 01 00') && o.name === 'quad.ico', o);
  await p.ev('__T.selectByText("Convert to", "image/bmp")'); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[10, 10], [10, 190]])) }`);
  ok('convert: BMP decodes with the right pixels', o.magic.startsWith('42 4d') && o.w === 300 && o.px[0][0] > 240 && o.px[1][2] > 240, o);
  await layoutChecks('convert');
}

if (want('image-resize')) {
  await open('image-resize');
  await T(`__T.drop([await __T.quadJpg(1600, 1000)])`);
  await previewReady();
  await p.ev('__T.setVal(".sx-sec--opts input.mx-num", "400")');
  const h = await p.ev('document.querySelectorAll(".sx-sec--opts input.mx-num")[1].value');
  ok('resize: locked ratio fills in the height', h === '250', h);
  await sleep(500);
  await runAction();
  let o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob)) }`);
  ok('resize: 1600 × 1000 → 400 × 250 JPEG', o.w === 400 && o.h === 250 && o.magic.startsWith('ff d8') && o.name === 'quad-400x250.jpg', o);
  await p.ev('__T.seg("Percent")');
  await p.ev('__T.setVal(".sx-sec--opts input[type=range]", "25")'); await sleep(500);
  await T(`__T.drop([await __T.quadPng(200, 100, "small.png")])`);
  await runAction();
  o = await T(`const d = await __T.downloads(); return Promise.all(d.map(async (x) => ({ name: x.name, ...(await __T.info(x.blob)) })))`);
  ok('resize: 25% applies to each file of a batch', o.length === 2 && o.some((x) => x.w === 400 && x.h === 250) && o.some((x) => x.w === 50 && x.h === 25), o.map((x) => [x.name, x.w, x.h]));
  // Presets, fill / fit, border and "never larger".
  await T(`[...document.querySelectorAll(".mx-head button")].find((b) => /Clear all/.test(b.textContent))?.click()`);
  await p.ev('__T.seg("Pixels")'); await sleep(100);
  await T(`__T.drop([await __T.quadJpg(1600, 1000)])`);
  await previewReady();
  await T(`__T.setVal("[data-opt=preset]", "1080x1080")`); await sleep(500);
  const rz = await p.ev('({ w: document.querySelectorAll(".sx-sec--opts input.mx-num")[0].value, h: document.querySelectorAll(".sx-sec--opts input.mx-num")[1].value, fit: !document.querySelector("[data-opt=fit]").closest(".sx-field").hidden })');
  ok('resize: a preset fills in 1080 × 1080, unlocks the ratio and shows Fit to the box', rz.w === '1080' && rz.h === '1080' && rz.fit, rz);
  await runAction();
  o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[20, 20], [1060, 20], [540, 540]])) }`);
  ok('resize: Fill crops a 1600 × 1000 photo to a full 1080 × 1080 square (red and green corners, no border)', o.w === 1080 && o.h === 1080 && o.name === 'quad-1080x1080.jpg' && o.px[0][0] > 230 && o.px[0][1] < 30 && o.px[1][1] > 230 && o.px[1][0] < 30, o);
  await T(`__T.setVal("[data-opt=fit]", "contain"); __T.setVal("[data-opt=pad]", "#ffffff")`); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[540, 50], [20, 300], [1060, 1000]])`);
  ok('resize: Fit inside keeps the whole photo with a white border above and below', o.w === 1080 && o.h === 1080 && o.px[0].slice(0, 3).every((v) => v > 245) && o.px[1][0] > 230 && o.px[1][1] < 30 && o.px[2].slice(0, 3).every((v) => v > 245), o);
  await T(`__T.setVal("[data-opt=pad]", "blur")`); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[200, 40], [540, 1040]])`);
  ok('resize: Blurred border is the photo, not a flat colour', o.px[0][0] > 120 && o.px[0][2] < 120 && !(o.px[0][0] > 245 && o.px[0][1] > 245), o);
  await T(`[...document.querySelectorAll(".mx-head button")].find((b) => /Clear all/.test(b.textContent))?.click()`); await sleep(100);
  await T(`__T.drop([await __T.quadPng(200, 100, "tiny.png")])`);
  await previewReady();
  await T(`__T.setVal("[data-opt=pad]", "none"); const c = document.querySelectorAll(".sx-sec--opts .sx-check input"); const n = [...c].find((x) => /Never make/.test(x.parentElement.textContent)); if (!n.checked) n.click();`); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[540, 540], [540, 300], [460, 500]])) }`);
  ok('resize: Never larger keeps a 200 × 100 picture at its size, centred in a transparent 1080 box', o.w === 1080 && o.h === 1080 && o.px[1][3] === 0 && o.px[0][3] === 255 && o.px[2][3] === 255 && o.px[2][0] > 230 && o.px[2][1] < 30, o);
  await T(`const n = [...document.querySelectorAll(".sx-sec--opts .sx-check input")].find((x) => /Never make/.test(x.parentElement.textContent)); if (n.checked) n.click(); __T.setVal("[data-opt=preset]", "");`);
  await layoutChecks('resize');
  // The blurred border must be blurred in Safari too, which has no canvas filters.
  for (const off of [false, true]) {
    if (off) await p.ev(`window.__fd = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'filter'); delete CanvasRenderingContext2D.prototype.filter; true`);
    await p.ev('location.hash = "#/"'); await sleep(300); // leave first, so the tool is mounted afresh
    await open('image-resize');
    await T(`__T.drop([await __T.quadJpg(1600, 1000)])`);
    await previewReady();
    await T(`__T.setVal("[data-opt=preset]", "1080x1080"); __T.setVal("[data-opt=fit]", "contain"); __T.setVal("[data-opt=pad]", "blur")`); await sleep(500);
    await runAction();
    o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[532, 40], [548, 40], [100, 40], [980, 40]])`);
    const [l, r, far, farR] = o.px;
    ok(`resize: the border is really blurred ${off ? 'without' : 'with'} canvas filters`, l[0] > 60 && l[1] > 60 && r[0] > 60 && r[1] > 60 && Math.abs(l[0] - r[0]) < 90 && far[0] > 170 && far[1] < 60 && farR[1] > 170 && farR[0] < 60, o.px);
    if (off) await p.ev(`Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', window.__fd); true`);
  }
}

if (want('image-crop')) {
  await open('image-crop');
  await T(`__T.drop([await __T.quadPng(400, 200)])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[5, 5], [195, 195]])`);
  ok('crop: 1:1 centre crop of 400 × 200 is 200 × 200 (red top-left, white bottom-right)', o.w === 200 && o.h === 200 && o.px[0][0] > 240 && o.px[0][1] < 20 && o.px[1].slice(0, 3).every((v) => v > 240), o);
  // The crop box on the picture: drag to move, a corner to resize, arrows to nudge, Free for any shape.
  const box = () => p.ev(`(() => { const r = document.querySelector(".mx-crop"); const i = r && r.parentElement.querySelector("img"); if (!r || r.hidden) return null; const a = r.getBoundingClientRect(), b = i.getBoundingClientRect(); return { x: a.x, y: a.y, w: a.width, h: a.height, ix: b.x, iy: b.y, iw: b.width, ih: b.height }; })()`);
  const B = await box();
  ok('crop: a crop box sits on the original, matching the 1:1 centre crop', B && Math.abs(B.w - B.h) < 2 && Math.abs(B.w - B.iw / 2) < 2 && Math.abs((B.x - B.ix) - B.iw / 4) < 2, B);
  const drag = (sel, dx, dy) => T(`const t = document.querySelector(${JSON.stringify(sel)}); const r = document.querySelector(".mx-crop"); r.setPointerCapture = () => {}; const b = t.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
    const pe = (type, X, Y) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: X, clientY: Y, pointerId: 7, button: 0, isPrimary: true }));
    pe("pointerdown", x, y); pe("pointermove", x + ${dx}, y + ${dy}); pe("pointerup", x + ${dx}, y + ${dy}); return true;`);
  await drag('.mx-crop', -1000, 0); await sleep(500);
  await runAction();
  let co = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[5, 5], [195, 195]])`);
  ok('crop: dragging the box to the left edge crops the left half (red top, blue bottom)', co.w === 200 && co.h === 200 && co.px[0][0] > 240 && co.px[0][1] < 20 && co.px[1][2] > 240 && co.px[1][0] < 20, co);
  const B1 = await box();
  await drag('.mx-crop__h--se', -B1.w / 2, -B1.h / 2); await sleep(500);
  await runAction();
  co = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[5, 5]])`);
  ok('crop: pulling a corner in halves the crop to 100 × 100 (top-left red)', co.w === 100 && co.h === 100 && co.px[0][0] > 240 && co.px[0][1] < 20, co);
  await T(`const r = document.querySelector(".mx-crop"); r.focus(); for (let i = 0; i < 3; i++) r.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));`); await sleep(400);
  const read = await p.ev('document.querySelector("[data-opt=cropRead]").textContent');
  ok('crop: Shift+arrows move the box 10% of the short side per press', /100 × 100 px, from 60, 0/.test(read), read);
  await T(`__T.setVal("[data-opt=ratio]", "free")`); await sleep(400);
  const zoomHidden = await p.ev('[...document.querySelectorAll(".sx-sec--opts .sx-field")].find((f) => /^Zoom/.test(f.textContent)).hidden');
  await drag('.mx-crop__h--se', 1000, -30); await sleep(500);
  await runAction();
  co = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob)`);
  const read2 = await p.ev('document.querySelector("[data-opt=cropRead]").textContent');
  ok('crop: Free hides the sliders and a corner drag makes any shape (wider than tall)', zoomHidden && co.w > co.h * 1.5 && co.w <= 400 && /Crop: \d+ × \d+ px/.test(read2), { zoomHidden, w: co.w, h: co.h, read2 });
  await T(`__T.setVal("[data-opt=ratio]", "1")`);
  await layoutChecks('crop');
}

if (want('image-avatar')) {
  await open('image-avatar');
  await T(`__T.drop([await __T.quadPng(300, 300)])`);
  await previewReady();
  await p.ev('__T.selectByText("Size", "256")'); await sleep(500);
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[1, 1], [128, 128]])`);
  ok('avatar: 256 × 256 PNG, transparent corners, opaque centre', o.magic.startsWith('89 50 4e 47') && o.w === 256 && o.px[0][3] === 0 && o.px[1][3] === 255, o);
  await layoutChecks('avatar');
}

if (want('image-rounded')) {
  await open('image-rounded');
  await T(`__T.drop([await __T.quadJpg(400, 300)])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[0, 0], [200, 150]])`);
  ok('rounded: corner transparent, middle opaque, size kept', o.w === 400 && o.h === 300 && o.px[0][3] === 0 && o.px[1][3] === 255, o);
  await layoutChecks('rounded');
}

if (want('image-rotate')) {
  await open('image-rotate');
  await T(`__T.drop([await __T.quadPng(300, 200)])`);
  await previewReady();
  await runAction();
  let o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[190, 10], [10, 290]])`);
  ok('rotate: 90° clockwise swaps the size and moves red to the top right', o.w === 200 && o.h === 300 && o.px[0][0] > 240 && o.px[0][1] < 20 && o.px[1].slice(0, 3).every((v) => v > 240), o);
  await T(`document.querySelectorAll(".sx-sec--opts input[type=checkbox]")[0].click()`); await p.ev('__T.seg("0°")'); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[290, 10]])`);
  ok('rotate: mirror puts red at the top right', o.w === 300 && o.px[0][0] > 240 && o.px[0][1] < 20, o);
  await layoutChecks('rotate');
}

if (want('image-filters')) {
  await open('image-filters');
  await T(`__T.drop([await __T.quadPng(200, 200)])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[10, 10], [190, 10], [10, 190]])`);
  ok('filters: black and white gives grey pixels (r = g = b)', o.px.every((q) => Math.abs(q[0] - q[1]) <= 2 && Math.abs(q[1] - q[2]) <= 2) && o.px[0][0] > 30, o);
  await p.ev('__T.selectByText("Filter", "duotone")'); await sleep(600);
  await runAction();
  const d2 = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[150, 150]])`);
  ok('filters: duotone maps white to copper', d2.px[0][0] > 230 && d2.px[0][1] > 105 && d2.px[0][1] < 135 && d2.px[0][2] < 80, d2);
  await p.ev('__T.selectByText("Filter", "brightness(78%)")'); await sleep(600);
  await runAction();
  const d3 = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[150, 150]])`);
  ok('filters: Darker turns white to 78 % grey', d3.px[0].slice(0, 3).every((v) => Math.abs(v - 199) <= 4), d3);
  // Safari has no canvas filters: the pixel fallback must give the same picture
  const pts = '[[10, 10], [190, 10], [10, 190], [150, 150]]';
  for (const [name, value] of [['Darker', 'brightness(78%)'], ['More contrast', 'contrast(140%)'], ['Vivid', 'contrast(135%) saturate(125%)'], ['Warm matte', 'brightness(115%) contrast(92%)']]) {
    const both = [];
    for (const off of [false, true]) {
      if (off) await p.ev(`window.__fd = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'filter'); delete CanvasRenderingContext2D.prototype.filter; true`);
      await p.ev('location.hash = "#/"'); await sleep(300); // leave first, so the tool is mounted afresh
      await open('image-filters');
      await T(`__T.drop([await __T.quadPng(200, 200)])`);
      await previewReady();
      await p.ev(`__T.selectByText("Filter", ${JSON.stringify(value)})`); await sleep(400);
      await runAction();
      both.push((await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, ${pts})`)).px);
      if (off) await p.ev(`Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', window.__fd); true`);
    }
    ok(`filters: ${name} looks the same without canvas filters`, both[0].every((q, i) => q.every((v, c) => Math.abs(v - both[1][i][c]) <= 3)), both);
  }
  await layoutChecks('filters');
}

if (want('img-to-svg')) {
  await open('img-to-svg');
  await T(`__T.drop([await __T.logo()])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); const t = await d[0].blob.text(); const i = await __T.info(new Blob([t], { type: "image/svg+xml" }), [[200, 150], [20, 20]]); return { name: d[0].name, svg: t.startsWith("<svg") || t.startsWith("<?xml"), paths: (t.match(/<path/g) || []).length, w: i.w, h: i.h, px: i.px }`);
  ok('vectorize: SVG with paths, 400 × 300, black square traced', o.svg && o.paths >= 1 && o.w === 400 && o.h === 300 && o.px[0][3] === 255 && o.px[0][0] < 40 && o.px[1][3] === 0 && o.name === 'logo.svg', o);
  await layoutChecks('vectorize');
}

if (want('image-bg-remove')) {
  await open('image-bg-remove');
  await T(`__T.drop([await __T.logo()])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[5, 5], [200, 150]])`);
  ok('bg remove: white background transparent, black square kept', o.magic.startsWith('89 50') && o.px[0][3] === 0 && o.px[1][3] === 255 && o.px[1][0] < 20, o);
  await layoutChecks('bgremove');
}

if (want('screenshot-studio')) {
  await open('screenshot-studio');
  await T(`__T.drop([await __T.quadPng(300, 200)])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return await __T.info(d[0].blob, [[2, 2], [56 + 10, 56 + 34 + 10]])`);
  ok('screenshot: framed size = image + padding + title bar, image inside', o.w === 300 + 112 && o.h === 200 + 34 + 112 && o.px[1][0] > 240 && o.px[1][1] < 20, o);
  await layoutChecks('screenshot');
}

if (want('image-watermark')) {
  await open('image-watermark');
  await T(`__T.drop([await __T.quadPng(400, 300)])`);
  await previewReady();
  await p.ev('__T.seg("Tiled")'); await sleep(500);
  await runAction();
  const o = await T(`const d = await __T.downloads(); const a = await __T.info(d[0].blob); const c = document.createElement("canvas"); c.width = 400; c.height = 300; const g = c.getContext("2d"); g.drawImage(await createImageBitmap(d[0].blob), 0, 0); const px = g.getImageData(0, 0, 400, 300).data; let changed = 0; for (let i = 0; i < px.length; i += 4) { const x = (i / 4) % 400, y = Math.floor(i / 1600); const exp = y < 150 ? (x < 200 ? [255, 0, 0] : [0, 255, 0]) : (x < 200 ? [0, 0, 255] : [255, 255, 255]); if (Math.abs(px[i] - exp[0]) + Math.abs(px[i + 1] - exp[1]) + Math.abs(px[i + 2] - exp[2]) > 60) changed++; } return { w: a.w, h: a.h, changed }`);
  ok('watermark: same size, text drawn across the picture', o.w === 400 && o.h === 300 && o.changed > 2000, o);
  // Position grid, colour and size: a red mark only in the bottom-right corner (white there in the fixture).
  const region = `async (blob, x0, y0, x1, y1) => { const c = document.createElement("canvas"); c.width = 400; c.height = 300; const g = c.getContext("2d"); g.drawImage(await createImageBitmap(blob), 0, 0); const px = g.getImageData(x0, y0, x1 - x0, y1 - y0).data; let red = 0, black = 0, n = 0; for (let i = 0; i < px.length; i += 4) { n++; if (px[i] > 200 && px[i + 1] < 90 && px[i + 2] < 90) red++; if (px[i] < 40 && px[i + 1] < 40 && px[i + 2] < 40) black++; } return { red, black, n }; }`;
  await p.ev('__T.seg("Position")'); await sleep(150);
  await T(`document.querySelector('.mx-grid9 [data-pos=br]').click(); __T.setVal("[data-opt=wmColor]", "#ff0000"); __T.setVal("[data-opt=wmSize]", "10"); __T.setVal("[data-opt=wmText]", "MARK");
    const o = [...document.querySelectorAll(".sx-sec--opts .sx-field")].find((f) => /^Opacity/.test(f.textContent)).querySelector("input"); o.value = "100"; o.dispatchEvent(new Event("input", { bubbles: true })); o.dispatchEvent(new Event("change", { bubbles: true }));`);
  await sleep(500);
  await runAction();
  let wm = await T(`const d = await __T.downloads(); const R = ${region}; return { br: await R(d[0].blob, 250, 220, 400, 300), tl: await R(d[0].blob, 0, 0, 150, 100), name: d[0].name }`);
  ok('watermark: Position → bottom right, red text of the chosen size there and nowhere else', wm.br.red > 150 && wm.tl.red > 14000 && wm.name === 'quad-watermarked.png', wm);
  // Picture mark without a picture: a clear error.
  await p.ev('__T.seg("Picture")'); await sleep(400);
  const wmErr = await waitFor('/E-IMAGE-OPTIONS/.test(__T.status()) && __T.status()');
  ok('watermark: Picture without a picture asks for one (with a code)', /Choose a picture/.test(wmErr || ''), wmErr);
  // A black logo, top left, 25 % wide, fully opaque.
  await T(`const lc = document.createElement("canvas"); lc.width = 100; lc.height = 50; const lg = lc.getContext("2d"); lg.fillStyle = "#000"; lg.fillRect(0, 0, 100, 50);
    const f = await new Promise((r) => lc.toBlob((b) => r(new File([b], "logo.png", { type: "image/png" })), "image/png"));
    const inp = document.querySelector("[data-opt=wmLogo]"); const dt = new DataTransfer(); dt.items.add(f); inp.files = dt.files; inp.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 300));
    document.querySelector('.mx-grid9 [data-pos=tl]').click(); __T.setVal("[data-opt=wmSize]", "25"); __T.selectByText("Opacity", "100");`);
  await T(`const o = [...document.querySelectorAll(".sx-sec--opts .sx-field")].find((f) => /^Opacity/.test(f.textContent)).querySelector("input"); o.value = "100"; o.dispatchEvent(new Event("input", { bubbles: true })); o.dispatchEvent(new Event("change", { bubbles: true }));`);
  await sleep(600);
  ok('watermark: picture mark run', (await runAction()) === 'ok');
  wm = await T(`const d = await __T.downloads(); const R = ${region}; return { tl: await R(d[0].blob, 16, 16, 110, 58), br: await R(d[0].blob, 250, 220, 400, 300), shown: document.querySelector(".mx-logo")?.textContent }`);
  ok('watermark: the logo sits top left at 25 % width (100 × 50 px) and nothing is drawn bottom right', wm.tl.black / wm.tl.n > 0.95 && wm.br.black === 0 && /logo\.png · 100 × 50/.test(wm.shown || ''), wm);
  await p.ev('__T.seg("Text")'); await p.ev('__T.seg("Centre")'); await sleep(200);
  await layoutChecks('watermark');
}

if (want('image-pixelate')) {
  await open('image-pixelate');
  await T(`__T.drop([await __T.photoPng(320, 320)])`);
  await previewReady();
  await p.ev('__T.setVal(".sx-sec--opts input[type=range]", "16")'); await sleep(500);
  await runAction();
  const o = await T(`const d = await __T.downloads(); const i = await __T.info(d[0].blob, [[17, 17], [30, 30], [17, 30]]); return i`);
  ok('pixelate: pixels inside one 16 px block are equal', o.w === 320 && o.px.every((q) => q.join() === o.px[0].join()), o);
  await layoutChecks('pixelate');
}

if (want('image-palette')) {
  await open('image-palette');
  await T(`__T.drop([await __T.halves()])`);
  const sw = await waitFor('(() => { const s = [...document.querySelectorAll(".sx-swatch span")].map((x) => x.textContent); return s.length ? s : null; })()');
  ok('palette: finds red and blue at about 50% each', sw && sw.some((s) => /^#FF0000 · 50%/.test(s)) && sw.some((s) => /^#0000FF · 50%/.test(s)), sw);
  ok('palette: live tool has no primary action', await p.ev('!document.querySelector(".sx-act")'));
  await layoutChecks('palette');
}

if (want('image-base64')) {
  await open('image-base64');
  await T(`window.__b64 = await __T.quadPng(64, 64); __T.drop([__b64])`);
  const uri = await waitFor('document.querySelector(".mx-stack[data-uri]")?.dataset.uri');
  const same = await T(`const u = document.querySelector(".mx-stack[data-uri]").dataset.uri; const bin = atob(u.split(",")[1]); const a = new Uint8Array(await __b64.arrayBuffer()); return u.startsWith("data:image/png;base64,") && bin.length === a.length && [...a].every((v, i) => bin.charCodeAt(i) === v)`);
  ok('base64: data URI decodes to the original bytes', uri && same);
  await layoutChecks('base64');
}

if (want('svg-to-png')) {
  await open('svg-to-png');
  await T(`__T.drop([__T.file('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="50" height="50" fill="#f00"/><rect x="50" width="50" height="50" fill="#00f"/></svg>', "no-size.svg", "image/svg+xml")])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[20, 50], [180, 50]])) }`);
  ok('svg → png: viewBox-only SVG renders at 2× (200 × 100), colours right', o.magic.startsWith('89 50') && o.w === 200 && o.h === 100 && o.px[0][0] > 240 && o.px[1][2] > 240 && o.name === 'no-size@2x.png', o);
  await T(`__T.drop([__T.file("<html>not svg</html>", "fake.svg", "image/svg+xml")])`);
  await T(`document.querySelector(".mx-files li:last-child .mx-files__pick").click()`);
  const e = await waitFor('/E-IMAGE/.test(__T.status()) && __T.status()');
  ok('svg → png: a fake SVG gives an error', /not an SVG/.test(e || ''), e);
  await layoutChecks('svgpng');
}

if (want('image-icon')) {
  await open('image-icon');
  await T(`__T.drop([await __T.quadPng(512, 512)])`);
  await previewReady();
  await runAction();
  const o = await T(`const d = await __T.downloads(); const u = await __T.bytes(d[0].blob); const dv = new DataView(u.buffer); const n = dv.getUint16(4, true); const sizes = []; for (let i = 0; i < n; i++) { const e = 6 + i * 16; const len = dv.getUint32(e + 8, true), off = dv.getUint32(e + 12, true); const png = new Blob([u.slice(off, off + len)], { type: "image/png" }); const b = await createImageBitmap(png); sizes.push([u[e], b.width]); } return { name: d[0].name, head: __T.hex(u, 4), n, sizes }`);
  ok('icon: ICO with 16, 32 and 48 px PNG frames that decode', o.head === '00 00 01 00' && o.n === 3 && o.sizes.map((s) => s.join()).join(' ') === '16,16 32,32 48,48', o);
  await layoutChecks('icon');
}

if (want('strip-exif')) {
  await open('strip-exif');
  await T(`document.querySelector(".sx-wb .sx-file__sample").click()`);
  await previewReady();
  const warn = await p.ev('document.querySelector(".sx-sec--out .sx-msg--warn")?.textContent || ""');
  ok('strip: shows the GPS location it found', /37\.77\d+, -122\.41\d+/.test(warn), warn);
  await runAction();
  const o = await T(`const d = await __T.downloads(); const u = await __T.bytes(d[0].blob); const s = new TextDecoder("latin1").decode(u); const i = await __T.info(d[0].blob); return { name: d[0].name, exif: s.includes("Exif\\0\\0"), gpsCam: s.includes("Sample Cam"), comment: s.includes("private comment"), w: i.w, h: i.h, magic: i.magic }`);
  ok('strip: EXIF, camera and comment gone; still a 1200 × 800 JPEG', !o.exif && !o.gpsCam && !o.comment && o.w === 1200 && o.h === 800 && o.magic.startsWith('ff d8') && o.name === 'sample-with-gps-clean.jpg', o);
  // PNG with tEXt + eXIf chunks.
  const png = await T(`const base = await __T.bytes(await __T.quadPng(40, 40)); const crc = (b) => { let c = -1; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (c ^ -1) >>> 0; }; const chunk = (type, data) => { const t = new TextEncoder().encode(type); const out = new Uint8Array(12 + data.length); const dv = new DataView(out.buffer); dv.setUint32(0, data.length); out.set(t, 4); out.set(data, 8); dv.setUint32(8 + data.length, crc(new Uint8Array([...t, ...data]))); return out; }; const txt = chunk("tEXt", new TextEncoder().encode("Author\\0Secret Person")); const ihdrEnd = 8 + 25; const u = new Uint8Array(base.length + txt.length); u.set(base.subarray(0, ihdrEnd)); u.set(txt, ihdrEnd); u.set(base.subarray(ihdrEnd), ihdrEnd + txt.length); window.__tp = new File([u], "tagged.png", { type: "image/png" }); __T.drop([__tp]); return u.length`);
  void png;
  await T(`document.querySelector(".mx-files li:last-child .mx-files__pick").click()`);
  await sleep(600);
  await runAction();
  const o2 = await T(`const d = await __T.downloads(); const p = d.find((x) => x.name === "tagged-clean.png"); const u = await __T.bytes(p.blob); const s = new TextDecoder("latin1").decode(u); const a = await __T.info(p.blob, [[5, 5]]); return { secret: s.includes("Secret Person"), text: s.includes("tEXt"), len: u.length, orig: __tp.size, w: a.w, px: a.px[0], n: d.length }`);
  ok('strip: PNG text chunk removed losslessly (same pixels, smaller by the chunk)', o2.n === 2 && !o2.secret && !o2.text && o2.orig - o2.len === 12 + 'Author\0Secret Person'.length && o2.w === 40 && o2.px[0] > 240, o2);
  await T(`__T.drop([__T.file(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0, 0]), "trunc.jpg", "image/jpeg")])`);
  await T(`document.querySelector(".mx-files li:last-child .mx-files__pick").click()`);
  const e = await waitFor('/E-IMAGE/.test(__T.status()) && __T.status()');
  ok('strip: truncated JPEG gives a plain error', /E-IMAGE-(DECODE|CORRUPT)/.test(e || ''), e);
  await layoutChecks('strip');
}

/* ------------------------------------------------ QR */
if (want('qr-code')) {
  await open('qr-code');
  const text = 'Grüße 👋 https://example.com/ü?q=1&r=2';
  await p.ev(`__T.setVal(".sx-sec--in textarea", ${JSON.stringify(text)})`);
  await waitFor('document.querySelector(".sx-wb .sx-msg[data-ok]")?.dataset.ok === "true"', 8000);
  const o = await T(`const d = await __T.downloads(); const png = d.find((x) => x.name.endsWith(".png")); const svg = d.find((x) => x.name.endsWith(".svg")); return { names: d.map((x) => x.name), png: await __T.scan(png.blob), svg: await __T.scan(svg.blob), size: (await __T.info(png.blob)).w, inPage: document.querySelector(".sx-wb .sx-msg[data-ok]")?.dataset.ok }`);
  ok('qr: unicode text scans back from the PNG and the SVG (BarcodeDetector)', o.png[0] === text && o.svg[0] === text && o.inPage === 'true', o);
  ok('qr: PNG is exactly 1024 px', o.size === 1024, o.size);
  for (const lvl of ['L', 'H']) {
    await p.ev(`__T.selectByText("Error correction", "${lvl}")`);
    await waitFor('document.querySelector(".sx-wb .sx-msg[data-ok]")?.dataset.ok === "true"', 8000);
    const meta = await p.ev('document.querySelector(".sx-sec--out .mx-sub").textContent');
    ok(`qr: level ${lvl} reads back`, meta.includes(`level ${lvl}`), meta);
  }
  await p.ev(`__T.selectByText("Error correction", "H")`);
  await p.ev(`__T.setVal(".sx-sec--in textarea", "x".repeat(3000))`);
  const tl = await waitFor('/E-QR-TOO-LONG/.test(__T.status()) && __T.status()', 4000);
  ok('qr: too long gives E-QR-TOO-LONG and no downloads', /Too long/.test(tl || '') && (await p.ev('__T.resNames().length')) === 0, tl);
  await p.ev(`__T.setVal(".sx-sec--in textarea", "")`);
  ok('qr: empty input asks for text', /Type a URL/.test(await waitFor('__T.status()', 3000) || ''));
  await p.ev(`__T.setVal(".sx-sec--in textarea", "https://oxibench.dev")`);
  await p.ev('__T.setVal(".sx-sec--opts input[type=color]", "#ffffff")');
  await waitFor('!document.querySelector(".sx-sec--out .sx-msg--warn").hidden', 3000);
  ok('qr: light ink on white warns about contrast', /contrast|Light ink/.test(await p.ev('document.querySelector(".sx-sec--out .sx-msg--warn").textContent')));
  await p.ev('__T.setVal(".sx-sec--opts input[type=color]", "#0b0c0f")');
  await layoutChecks('qr-code');
}
if (want('qr-wifi')) {
  await open('qr-wifi');
  await p.ev('__T.setVal(".sx-sec--in input[type=text]", "Café;Net")');
  await waitFor('document.querySelector(".sx-wb .sx-msg[data-ok]")?.dataset.ok === "true"', 8000);
  const o = await T(`const d = await __T.downloads(); return await __T.scan(d.find((x) => x.name.endsWith(".png")).blob)`);
  ok('qr wifi: payload escapes ; and scans back', o[0] === 'WIFI:T:WPA;S:Café\\;Net;P:local-only-2026;;', o);
  await layoutChecks('qr-wifi');
}
if (want('qr-vcard')) {
  await open('qr-vcard');
  await waitFor('document.querySelector(".sx-wb .sx-msg[data-ok]")?.dataset.ok === "true"', 8000);
  const o = await T(`const d = await __T.downloads(); return await __T.scan(d.find((x) => x.name.endsWith(".png")).blob)`);
  ok('qr vcard: vCard 3.0 scans back', /^BEGIN:VCARD\r\nVERSION:3\.0\r\nN:Rivera;Alex;;;\r\nFN:Alex Rivera\r\nTEL;TYPE=CELL:\+1-555-0199\r\nEMAIL:alex@example\.com\r\nEND:VCARD$/.test(o[0] || ''), o);
  await layoutChecks('qr-vcard');
}

/* ------------------------------------------------ ZIP */
if (want('zip-create')) {
  await open('zip-create');
  await T(`__T.drop([__T.file("hello\\n", "a.txt", "text/plain"), __T.file("second\\n", "a.txt", "text/plain"), __T.file("ünïcode ✓", "résumé ✓.txt", "text/plain"), await __T.photoPng(300, 200, "pic.png")])`);
  ok('zip create: run', (await runAction()) === 'ok');
  const o = await T(`const d = await __T.downloads(); return { name: d[0].name, entries: await __T.unzip(d[0].blob) }`);
  const names = o.entries.map((e) => e.name);
  ok('zip create: unique names, unicode kept, contents round-trip', o.name === 'bundle.zip' && names.join('|') === 'a.txt|a (2).txt|résumé ✓.txt|pic.png' && o.entries[0].text === 'hello\n' && o.entries[1].text === 'second\n' && o.entries[2].text === 'ünïcode ✓', o.entries.map((e) => [e.name, e.text && e.text.slice(0, 10)]));
  await p.ev('__T.seg("Store only")');
  await runAction();
  const s = await T(`const d = await __T.downloads(); return (await __T.unzip(d[0].blob)).map((e) => e.method)`);
  ok('zip create: Store only writes method 0', s.every((m) => m === 0), s);
  await layoutChecks('zip-create');
}
if (want('zip-extract')) {
  await open('zip-extract');
  await T(`const z = await window.OXI_BUILD_ZIP([{ name: "docs/readme.txt", bytes: new TextEncoder().encode("read me") }, { name: "docs/", bytes: new Uint8Array(0) }, { name: "data.json", bytes: new TextEncoder().encode('{"a":1}') }]); __T.drop([new File([z], "test.zip", { type: "application/zip" })])`);
  const rows = await waitFor('document.querySelectorAll(".sx-sec--out tbody tr").length');
  ok('zip open: lists every entry', rows === 3, rows);
  ok('zip open: run Extract all', (await runAction()) === 'ok');
  const o = await T(`const d = await __T.downloads(); return Promise.all(d.map(async (x) => [x.name, await x.blob.text()]))`);
  ok('zip open: files extracted with the right contents', JSON.stringify(o.map((x) => x[1])) === JSON.stringify(['read me', '{"a":1}']), o);
  ok('zip open: result names keep folders', JSON.stringify(await p.ev('__T.resNames()')) === JSON.stringify(['docs/readme.txt', 'data.json']));
  await T(`__T.drop([__T.file(new Uint8Array(500).map((_, i) => (i * 37) & 255), "random.zip", "application/zip")])`);
  const e = await waitFor('/E-ZIP/.test(__T.status()) && __T.status()');
  ok('zip open: random bytes give E-ZIP-CORRUPT', /not a ZIP/.test(e || '') && /E-ZIP-CORRUPT/.test(e || ''), e);
  // CRC mismatch is caught.
  await T(`const z = new Uint8Array(await (await window.OXI_BUILD_ZIP([{ name: "x.txt", bytes: new TextEncoder().encode("abcdefgh") }])).arrayBuffer()); z[30 + 5] ^= 1; __T.drop([new File([z], "crc.zip")])`);
  await waitFor('document.querySelectorAll(".sx-sec--out tbody tr").length === 1');
  await runAction();
  const c = await p.ev('__T.status()');
  ok('zip open: damaged entry fails its CRC check', /CRC/.test(c), c);
  await layoutChecks('zip-extract');
}

/* ------------------------------------------------ hex, inspect, apple */
if (want('hex-viewer')) {
  await open('hex-viewer');
  await T(`const u = new Uint8Array(5000); for (let i = 0; i < u.length; i++) u[i] = i & 255; u.set([0x89, 0x50, 0x4e, 0x47], 0); u.set(new TextEncoder().encode("needle"), 3000); __T.drop([new File([u], "bytes.bin")])`);
  const first = await waitFor('document.querySelector(".mx-hex")?.textContent.split("\\n")[0]');
  ok('hex: first row shows offset, bytes and ASCII', first === '00000000  89 50 4e 47 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f  |.PNG............|', first);
  await p.ev('__T.setVal(".sx-sec--out input[type=search]", "needle")');
  await T(`[...document.querySelectorAll(".sx-sec--out button")].find((b) => b.textContent === "Find next").click()`);
  const m = await waitFor('document.querySelector(".mx-hex mark") && [...document.querySelectorAll(".mx-hex mark")].map((x) => x.textContent).join("")');
  ok('hex: Find jumps to the match and highlights it (hex + ASCII)', m === '6e6565646c65needle', m);
  const info = await p.ev('document.querySelector(".sx-sec--out .mx-sub").textContent');
  ok('hex: the view starts at the row holding offset 3000', /^Bytes 2,992 to /.test(info), info);
  await p.ev('__T.setVal(".sx-sec--out input.mx-num", "0x20")');
  await T(`[...document.querySelectorAll(".sx-sec--out button")].find((b) => b.textContent === "Go").click()`);
  const go = await waitFor('(() => { const t = document.querySelector(".mx-hex").textContent; return /^00000020  20 21/.test(t) && document.querySelector(".mx-hex mark")?.textContent === "20" && t; })()', 5000);
  ok('hex: Go to 0x20', Boolean(go), (go || '').slice(0, 40));
  await p.ev('__T.seg("32")'); await sleep(300);
  ok('hex: 32 bytes per row', /^[0-9a-f]{8}  (\S\S ){31}\S\S  \|/.test(await p.ev('document.querySelector(".mx-hex").textContent')));
  await T(`__T.drop([new File([], "empty.bin")])`);
  ok('hex: empty file says so', /empty/.test(await waitFor('/empty/.test(document.querySelector(".mx-hex").textContent) && document.querySelector(".mx-hex").textContent', 5000) || ''));
  await layoutChecks('hex');
}
if (want('file-inspect')) {
  await open('file-inspect');
  await T(`window.__f = await __T.quadPng(123, 45); __T.drop([__f])`);
  const r = await waitFor('document.querySelector(".sx-sec--out [data-report]")?.dataset.report');
  const sha = await T(`return __T.sha(__f)`);
  const rep = JSON.parse(r || '{}');
  ok('inspect: PNG identified with dimensions and a correct SHA-256', rep.format === 'PNG' && rep.Dimensions === '123 × 45' && rep.sha256 === sha, rep);
  await T(`__T.drop([new File([new TextEncoder().encode('{"a": [1, 2]}')], "data.bin")])`);
  const r2 = JSON.parse(await waitFor('document.querySelector(".sx-sec--out [data-report]") && JSON.parse(document.querySelector(".sx-sec--out [data-report]").dataset.report).format !== "PNG" && document.querySelector(".sx-sec--out [data-report]").dataset.report') || '{}');
  ok('inspect: JSON found by content despite a .bin name', r2.format === 'JSON', r2);
  await layoutChecks('file-inspect');
}
if (want('office-inspect')) {
  await open('office-inspect');
  await T(`document.querySelector(".sx-wb .sx-file__sample").click()`);
  const r = JSON.parse(await waitFor('document.querySelector(".sx-sec--out [data-report]")?.dataset.report') || '{}');
  ok('office: DOCX properties read (title, author, pages)', r.format === 'DOCX' && r.Title === 'Sample report' && r.Author === 'Ada Lovelace' && r.Pages === '1' && r.risks.length === 0, r);
  await T(`const z = await window.OXI_BUILD_ZIP([{ name: "word/document.xml", bytes: new TextEncoder().encode("<w:document/>") }, { name: "word/vbaProject.bin", bytes: new Uint8Array(10) }, { name: "word/_rels/document.xml.rels", bytes: new TextEncoder().encode('<Relationships><Relationship Id="r1" Target="http://x.example/a.png" TargetMode="External"/></Relationships>') }]); __T.drop([new File([z], "macro.docm")])`);
  const r2 = JSON.parse(await waitFor('(() => { const n = document.querySelector(".sx-sec--out [data-report]"); return n && JSON.parse(n.dataset.report).file === "macro.docm" && n.dataset.report; })()') || '{}');
  ok('office: macros and external links flagged', r2.risks && r2.risks.some((x) => /macros/.test(x)) && r2.risks.some((x) => /external link/.test(x)), r2.risks);
  await T(`__T.drop([new File(["not office"], "fake.docx")])`);
  const e = await waitFor('/E-INSPECT/.test(__T.status()) && __T.status()');
  ok('office: a text file named .docx is called out', /not a Word/.test(e || ''), e);
  await layoutChecks('office-inspect');
}
if (want('pdf-info')) {
  await open('pdf-info');
  await T(`document.querySelector(".sx-wb .sx-file__sample").click()`);
  const r = JSON.parse(await waitFor('(() => { const n = document.querySelector(".sx-sec--out [data-report]"); return n && JSON.parse(n.dataset.report).Pages && n.dataset.report; })()', 30000) || '{}');
  ok('pdf info: engine reports 2 A4 pages and the title', r.Pages === '2' && /^A4 210 × 297 mm/.test(r['Page size'] || '') && r.Title === 'Oxibench sample' && r.Encrypted === 'no', r);
  await T(`__T.drop([new File(["%PDF-1.7\\n garbage"], "broken.pdf", { type: "application/pdf" })])`);
  const e = await waitFor('/E-/.test(__T.status()) && __T.status()', 20000);
  ok('pdf info: a broken PDF gives an engine error with a code', /engine could not read/.test(e || ''), e);
  await layoutChecks('pdf-info');
}
if (want('apple-heic')) {
  // iPhone photos, decoded by the browser (editors/heic-decode.js); the sample is Apple-encoded, 1200 × 800.
  await open('apple-heic');
  await T(`document.querySelector(".sx-wb .sx-file__sample").click()`);
  await previewReady();
  ok('heic: run', (await runAction()) === 'ok');
  let o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob, [[600, 360], [40, 40]])) }`);
  // The teal box in the middle of the sample is #2a9d8f.
  const teal = o.px && o.px[0] && Math.abs(o.px[0][0] - 0x2a) < 12 && Math.abs(o.px[0][1] - 0x9d) < 12 && Math.abs(o.px[0][2] - 0x8f) < 12;
  ok('heic: HEIC → JPEG (FF D8, 1200 × 800, IMG_0001.jpg, colours right)', o.magic.startsWith('ff d8') && o.w === 1200 && o.h === 800 && o.name === 'IMG_0001.jpg' && teal, o);
  await p.ev('__T.selectByText("Convert to", "image/png")'); await sleep(500);
  await runAction();
  o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob)) }`);
  ok('heic: HEIC → PNG', o.magic.startsWith('89 50 4e 47') && o.name === 'IMG_0001.png' && o.w === 1200, o);
  await T(`__T.drop([new File([new Uint8Array([0,0,0,24,102,116,121,112,104,101,105,99,0,0,0,0,109,105,102,49,104,101,105,99, 0,0,0,9,109,101,116,97,0])], "broken.heic", { type: "image/heic" })])`);
  const e = await waitFor('/E-HEIC|E-IMAGE/.test(__T.status()) && __T.status()', 20000);
  ok('heic: a broken HEIC fails with a code, not a hang', /E-HEIC-CORRUPT/.test(e || ''), e);
  // Any image tool takes an iPhone photo now.
  await open('image-compress');
  await T(`const r = await fetch("editors/sample-photo.heic"); __T.drop([new File([await r.blob()], "IMG_0002.heic", { type: "image/heic" })])`);
  await previewReady();
  ok('heic: Compress image takes a HEIC', (await runAction()) === 'ok');
  o = await T(`const d = await __T.downloads(); return { name: d[0].name, ...(await __T.info(d[0].blob)) }`);
  ok('heic: …and writes WebP 1200 × 800', o.w === 1200 && o.h === 800 && /\.webp$/.test(o.name), o);
  await layoutChecks('apple-heic');
}
// Auto-deskew and the barcode scanner need macOS and the oxi CLI, so the web app does not list them.
if (!only.length) {
  const cli = await p.ev('(window.OXI_TOOLS || []).filter((t) => /^apple-(deskew|barcode)$/.test(t.id)).map((t) => t.id)');
  ok('CLI-only tools (apple-deskew, apple-barcode) are not in the web catalog', Array.isArray(cli) && cli.length === 0, cli);
}

/* ------------------------------------------------ 390 px, both themes: overflow, bottom bar */
for (const theme of ['light', 'dark']) {
  const m = await b.page({ width: 390, height: 844, mobile: true, theme });
  await m.go(`${BASE}?mode=simple#/`, 1500);
  await m.ev(HELPERS);
  for (const id of ALL.filter(want)) {
    m.errors.length = 0;
    await m.ev(`location.hash = "#/t/${id}"`); await m.sleep(450);
    await m.ev(`(() => { const s = document.querySelector(".sx-wb .sx-file__sample"); if (s) s.click(); })()`);
    await m.sleep(id === 'pdf-info' ? 2500 : 1200);
    const r = await m.overflow();
    const bar = await m.ev('(() => { const a = document.querySelector(".sx-actionbar"); return { has: !!document.querySelector(".sx-act"), shown: a && !a.hidden }; })()');
    const small = await m.ev(`[...document.querySelectorAll(".sx-wb__main button, .sx-wb__main input, .sx-wb__main select, .sx-wb__rail .sx-sec--opts button, .sx-wb__rail .sx-sec--opts select")].filter((n) => n.offsetParent && n.type !== "checkbox" && n.type !== "range" && n.type !== "color" && n.getBoundingClientRect().height < 40).map((n) => (n.className || n.tagName) + ":" + Math.round(n.getBoundingClientRect().height)).slice(0, 4)`);
    ok(`390 ${theme} ${id}: no horizontal overflow`, r.sw <= r.vw && r.bad.length === 0, r);
    ok(`390 ${theme} ${id}: action in the bottom bar when there is one`, !bar.has || bar.shown, bar);
    ok(`390 ${theme} ${id}: touch targets at least 40 px`, small.length === 0, small);
    ok(`390 ${theme} ${id}: no console errors`, m.errors.length === 0, m.errors.slice(0, 2));
  }
}

b.close();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
