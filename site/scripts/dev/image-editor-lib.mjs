// Shared helpers for the image editor feature checks (image-editor-features / -touch / -large / -shell).
//   const t = makeRunner('name');  t.check('does a thing', ok, 'detail');  t.finish(b);
import { mountEditor } from './image-editor-cdp.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const E = `document.querySelector('.ed-image').__oxiImageEditor`;

export function makeRunner(title) {
  let fails = 0, total = 0;
  const check = (name, ok, extra = '') => { total++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${extra}`}`); if (!ok) fails++; return ok; };
  const note = (s) => console.log(`      ${s}`);
  const finish = (b) => {
    check(`${title}: no console errors`, b.errors.length === 0, b.errors.join('\n'));
    b.close();
    console.log(fails ? `${fails} of ${total} failed` : `all ${total} passed`);
    process.exit(fails ? 1 : 0);
  };
  return { check, note, finish, get fails() { return fails; } };
}

/** Helpers that live in the page: make images, read back exports. Installed once per page load. */
const PAGE_LIB = `(() => {
  if (window.__T) return true;
  const T = window.__T = {};
  T.make = async (w, h, body, type = 'image/png', q = 0.95) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    new Function('x', 'w', 'h', body)(x, w, h);
    return new Promise((r) => c.toBlob(r, type, q));
  };
  T.file = async (name, w, h, body, type = 'image/png') => new File([await T.make(w, h, body, type)], name, { type });
  /** A deterministic noise picture: every pixel a hash of its position. */
  T.noise = 'const d = x.createImageData(w, h); let s = 12345; for (let i = 0; i < d.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i] = (s >> 8) & 255; s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i + 1] = (s >> 8) & 255; s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i + 2] = (s >> 8) & 255; d.data[i + 3] = 255; } x.putImageData(d, 0, 0);';
  T.ed = () => document.querySelector('.ed-image').__oxiImageEditor;
  T.open = async (file) => {
    const dt = new DataTransfer(); dt.items.add(file);
    const inp = document.querySelector('.ed-image input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
  };
  T.drop = async (file) => {
    const dt = new DataTransfer(); dt.items.add(file);
    document.querySelector('.ed-image-stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  };
  // A throttled or busy headless tab can hold animation frames back: each frame waits at most 100 ms.
  T.frames = (n = 2) => new Promise((r) => { const f = () => { if (n-- <= 0) return r(); let done = false; const go = () => { if (!done) { done = true; f(); } }; requestAnimationFrame(go); setTimeout(go, 100); }; f(); });
  /** Export through the editor at 100 % (or opts) and keep the decoded pixels for T.at / T.stat. */
  T.snap = async (opts = {}, key = 'img') => {
    const blob = await T.ed().exportBlob(opts);
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0);
    T[key] = x.getImageData(0, 0, c.width, c.height);
    return [c.width, c.height, blob.size];
  };
  T.at = (px, py, key = 'img') => { const I = T[key]; const i = (py * I.width + px) * 4; return [I.data[i], I.data[i + 1], I.data[i + 2], I.data[i + 3]]; };
  /** Compare two snapshots over a rectangle: mean absolute channel difference, fraction of pixels that differ by more than tol, max difference. */
  T.diff = (a, b, x0, y0, x1, y1, tol = 6) => {
    const A = T[a], B = T[b]; let sum = 0, n = 0, bad = 0, max = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * A.width + x) * 4, j = (y * B.width + x) * 4; let m = 0;
      for (let k = 0; k < 4; k++) { const d = Math.abs(A.data[i + k] - B.data[j + k]); sum += d; if (d > m) m = d; }
      n++; if (m > tol) bad++; if (m > max) max = m;
    }
    return { mean: sum / (n * 4), bad: bad / n, max };
  };
  /** Standard deviation of the luma over a rectangle of a snapshot. */
  T.sd = (key, x0, y0, x1, y1) => {
    const I = T[key]; let s = 0, s2 = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * I.width + x) * 4; const l = 0.299 * I.data[i] + 0.587 * I.data[i + 1] + 0.114 * I.data[i + 2]; s += l; s2 += l * l; n++; }
    const m = s / n; return Math.sqrt(Math.max(0, s2 / n - m * m));
  };
  T.click = (sel, text) => { const el = [...document.querySelectorAll(sel)].find((e) => !text || e.textContent.trim() === text); if (!el) return false; el.click(); return true; };
  T.rect = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  /** Screen position of a document point. */
  T.screen = (dx, dy) => { const r = document.querySelector('.ed-image-canvas').getBoundingClientRect(); const [x, y] = T.ed().toS(dx, dy); return [r.x + x, r.y + y]; };
  T.setRange = (label, v, commit = true) => {
    const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('label').textContent.trim() === label);
    if (!row) return false;
    const r = row.querySelector('input[type=range]'); r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true }));
    if (commit) r.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  T.tab = (name) => T.click('.ed-image-tab', name);
  /** Add a rectangle layer straight into the document (and select it). */
  T.addShape = (o) => {
    const E = T.ed(), D = E.S.doc;
    const L = { id: 'sh' + Math.random().toString(36).slice(2, 7), type: 'shape', name: 'Rectangle', visible: true, locked: false, opacity: 1, blend: 'source-over', x: o.x, y: o.y, w: o.w, h: o.h, rot: o.rot || 0, flipX: false, flipY: false, kind: 'rect', fill: { on: true, color: o.color || '#f27842' }, stroke: { on: false, color: '#ffffff', width: 6 }, radius: 0 };
    D.layers.push(L); E.S.sel = L.id; E.commit('Add shape'); return L.id;
  };
  T.layer = (id) => { const L = T.ed().S.doc.layers.find((l) => l.id === id); return L ? { x: L.x, y: L.y, w: L.w, h: L.h, rot: L.rot || 0 } : null; };
  T.layers = () => T.ed().S.doc.layers.map((l) => ({ id: l.id, type: l.type, name: l.name, x: l.x, y: l.y, w: l.w, h: l.h, rot: l.rot, blend: l.blend, opacity: l.opacity }));
  return true;
})()`;

export async function installLib(b) { await b.ev(PAGE_LIB); }

/** Mount the editor on a fresh profile (no restored session) and install the page helpers. */
export async function start(b, opts = {}) {
  await mountEditor(b, opts);
  await installLib(b);
  await b.ev(`(async () => { const E = __T.ed(); if (E.S.doc) { document.querySelector('.ed-image-top .ed-image-ib[aria-label="File and more"]').click(); await new Promise((r) => setTimeout(r, 50)); [...document.querySelectorAll('.ed-image-menui')].find((x) => /^New/.test(x.textContent.trim())).click(); await new Promise((r) => setTimeout(r, 300)); } })()`);
}

/** Open a generated image as a new document (through the real file input). */
export async function openImage(b, { w, h, draw = 'x.fillStyle = "#808080"; x.fillRect(0, 0, w, h);', name = 'test.png', type = 'image/png' }) {
  await b.ev(`(async () => { __T.open(await __T.file(${JSON.stringify(name)}, ${w}, ${h}, ${JSON.stringify(draw)}, ${JSON.stringify(type)})); })()`);
  // The open picture may have changes in no file: answer the leave question.
  await b.until(`(document.querySelector('.ed-fr-dlg [data-id=go]')?.click(), true) && ${E}.S.doc && ${E}.S.doc.name === ${JSON.stringify(name)} && !document.querySelector('.ed-image.is-busy')`, 90000);
  await b.ev('__T.frames(3)');
  await sleep(150);
}

/** Add a generated image as a layer by dropping it on the stage. */
export async function addImageLayer(b, { w, h, draw, name = 'layer.png', type = 'image/png' }) {
  const n = await b.ev(`${E}.S.doc.layers.length`);
  await b.ev(`(async () => { __T.drop(await __T.file(${JSON.stringify(name)}, ${w}, ${h}, ${JSON.stringify(draw)}, ${JSON.stringify(type)})); })()`);
  await b.until(`${E}.S.doc.layers.length > ${n} && !document.querySelector('.ed-image.is-busy')`, 60000);
  await b.ev('__T.frames(3)');
  await sleep(150);
}

export const near = (p, q, t = 3, n = 3) => p && q && [...Array(n).keys()].every((i) => Math.abs(p[i] - q[i]) <= t);
