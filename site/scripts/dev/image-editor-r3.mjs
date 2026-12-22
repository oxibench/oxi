// Round-3 checks for the image editor, driven through the UI in headless Chrome and proven on exported pixels and on
// the files inside the downloaded ZIPs (unpacked with the system unzip):
//   ready-made templates and their photo frames, history thumbnails, export to several sizes, batch edits, ⌘S wording.
//   PORT=8320 node site/scripts/serve.mjs &   BASE=http://localhost:8320/ node site/scripts/dev/image-editor-r3.mjs [section...]
// Sections: templates frames history sizes batch phone. No argument runs all. SHOTS=<dir> also saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch, mountEditor } from './image-editor-cdp.mjs';
import { E, installLib, makeRunner, openImage, sleep, start } from './image-editor-lib.mjs';

const only = process.argv.slice(2);
const want = (s) => !only.length || only.includes(s);
const SHOTS = process.env.SHOTS;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-r3-'));
let b = null;
const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ } };
const bail = (code) => { try { if (b) b.close(); } catch { /* gone */ } setTimeout(() => { cleanup(); process.exit(code); }, 300); };
process.on('exit', () => { try { if (b) b.close(); } catch { /* gone */ } cleanup(); });
process.on('SIGINT', () => bail(130));
process.on('SIGTERM', () => bail(143));
process.on('uncaughtException', (e) => { console.log(`FAIL  the suite stopped: ${e.message}`); bail(1); });
process.on('unhandledRejection', (e) => { console.log(`FAIL  the suite stopped: ${e && e.message}`); bail(1); });
const J = (s) => JSON.stringify(s);
const META = 4;

b = await launch({ width: 1440, height: 900, scheme: 'dark', profile: path.join(tmp, 'profile') });
const t = makeRunner('round 3');
const { check, note } = t;
const evj = async (expr) => JSON.parse(await b.ev(`(async () => JSON.stringify((await (${expr})) ?? null))()`));
const shot = async (name) => { if (SHOTS) { await sleep(300); await b.shot(path.join(SHOTS, `${name}.png`)); } };
const idle = () => b.until(`!document.querySelector('.ed-image.is-busy')`, 90000);
/** The editor on a clean slate; its menus (appended to <body>) must be above the test's host. */
const fresh = async () => { await start(b); await b.ev(`document.querySelector('dialog[open]')?.close()`); await sleep(150); await b.ev(`document.getElementById('edhost').style.zIndex = '1100'`); };
/** Real click (or tap) on the middle of the element an expression finds. */
let touch = false;
async function press(expr, what) {
  const p = await evj(`(() => { const e = ${expr}; if (!e) return null; if (!e.closest('[data-fr-menu]')) e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, on: Boolean(hit && (e === hit || e.contains(hit))), hit: hit && (hit.className.baseVal ?? hit.className) }; })()`);
  if (!p) throw new Error(`nothing to press: ${what || expr}`);
  if (!p.on) throw new Error(`${what || expr} is covered by ${p.hit}`);
  if (touch) await b.tap(p.x, p.y); else await b.click(p.x, p.y);
  await sleep(150);
}
const q = (sel) => `document.querySelector(${J(sel)})`;
const byText = (sel, text) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.textContent.trim().startsWith(${J(text)}))`;
const btn = (text) => byText('.ed-image-dlg[open] .ed-image-b', text);
const menu = async (label) => { await press(q('.ed-fr-more'), 'the More button'); await press(byText('.ed-fr-mi', label), label); };
const histLabel = () => b.ev(`${E}.S.hist[${E}.S.hi].label`);
const undo = async () => { await b.key('z', { modifiers: META }); await sleep(200); };
const near = (p, c, tol = 24) => Boolean(p) && [0, 1, 2].every((i) => Math.abs(p[i] - c[i]) <= tol);
/** Give the editor's file input (or the batch dialog's) pictures made in the page. spec: [name, w, h, drawing code]. */
const choose = (specs, sel = '.ed-image input[type=file]') => b.ev(`(async () => { const dt = new DataTransfer();
  // Every file is started before the first await: the page's policy only lets the devtools evaluation itself build code from text.
  for (const f of await Promise.all(${J(specs)}.map(([n, w, h, draw]) => draw === null ? new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], n, { type: 'image/png' }) : __T.file(n, w, h, draw, n.endsWith('png') ? 'image/png' : 'image/jpeg')))) dt.items.add(f);
  const i = document.querySelector(${J(sel)}); i.files = dt.files; i.dispatchEvent(new Event('change')); })()`);
const fill = (c) => `x.fillStyle = "${c}"; x.fillRect(0, 0, w, h);`;
const bands = 'x.fillStyle = "#e02020"; x.fillRect(0, 0, w / 3, h); x.fillStyle = "#20c040"; x.fillRect(w / 3, 0, w / 3, h); x.fillStyle = "#2040e0"; x.fillRect(w * 2 / 3, 0, w / 3, h);';
const RED = [224, 32, 32], GREEN = [32, 192, 64], BLUE = [32, 64, 224];
/** The pixel of the current picture at document position (x, y). */
const docPx = async (x, y) => { await idle(); await b.ev(`__T.snap({}, 'now')`); return evj(`__T.at(${Math.round(x)}, ${Math.round(y)}, 'now')`); };
const slotLayers = () => evj(`${E}.S.doc.layers.filter((l) => l.slot).map((l) => ({ id: l.id, x: l.x, y: l.y, w: l.w, h: l.h, orig: l.slot.orig, src: l.src, name: l.name }))`);
const openTemplate = async (id) => {
  await b.ev(`(async () => { document.querySelector('dialog[open]')?.close(); await ${E}.openStudio('openTemplates'); })()`);
  await b.until(q(`dialog[open] .ed-image-tpl[data-tpl="${id}"]`), 20000);
  await press(q(`dialog[open] .ed-image-tpl[data-tpl="${id}"]`), id);
  if (await b.ev(`Boolean(${btn('Open template')})`)) await press(btn('Open template'), 'Open template');
  await b.until(`${E}.S.doc && ${E}.S.hist.length === 1 && ${E}.S.hist[0].label.startsWith('Template:') && !document.querySelector('.ed-image.is-busy') && ${E}.S.doc.name === window.OXI_IMAGE_TEMPLATES.byId[${J(id)}].name + '.png'`, 60000);
  await b.ev('__T.frames(3)');
};
/** Unpack the last download with unzip into a new folder; returns the files with their decoded sizes. */
let zipN = 0;
async function unzipLast() {
  const b64 = await b.ev(`new Promise((r) => { const d = window.__dl.at(-1); const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(d.blob); })`);
  const zip = path.join(tmp, `z${++zipN}.zip`), dir = path.join(tmp, `z${zipN}`);
  fs.writeFileSync(zip, Buffer.from(b64, 'base64'));
  fs.mkdirSync(dir);
  execFileSync('unzip', ['-tqq', zip]); // throws when an entry or its CRC is wrong
  execFileSync('unzip', ['-qq', zip, '-d', dir]);
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const data = fs.readFileSync(path.join(dir, name)).toString('base64');
    const [w, h] = await evj(`(async () => { const bin = atob(${J(data)}); const u = Uint8Array.from(bin, (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([u])); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0); __T[${J(name)}] = x.getImageData(0, 0, c.width, c.height); return [bmp.width, bmp.height]; })()`);
    const head = fs.readFileSync(path.join(dir, name)).subarray(0, 4).toString('hex');
    out.push({ name, w, h, kind: head.startsWith('ffd8') ? 'jpeg' : head === '89504e47' ? 'png' : head === '52494646' ? 'webp' : head });
  }
  return out;
}
const at = (name, x, y) => evj(`__T.at(${Math.round(x)}, ${Math.round(y)}, ${J(name)})`);
const downloads = () => b.ev('window.__dl.length');
/** Buttons and labels whose words are cut off, and anything that pokes out of the open dialog sideways. */
const clipped = () => evj(`(() => { const d = document.querySelector('dialog[open]') || document.querySelector('.ed-image');
  const bad = [...d.querySelectorAll('button, button span, button b, label, label span, .ed-image-lbl')].filter((e) => e.offsetParent && !e.closest('.ed-image-blist, .ed-image-chosen, .ed-image-tpls') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').map((e) => e.textContent.trim());
  const r = d.getBoundingClientRect(); const wide = [...d.querySelectorAll('*')].filter((e) => e.offsetParent && !e.closest('[hidden]') && (e.getBoundingClientRect().right > r.right + 1 || e.getBoundingClientRect().left < r.left - 1) && !e.closest('.ed-image-tools')).map((e) => e.className);
  const body = d.querySelector('.ed-image-dlgbody');
  return { bad, wide: wide.slice(0, 5), scrolls: body ? body.scrollWidth - body.clientWidth : 0 }; })()`);
const layoutOk = async (name) => { const c = await clipped(); check(`${name}: nothing cut off or poking out`, !c.bad.length && !c.wide.length && c.scrolls <= 1, J(c)); };

await fresh();

/* ---------------------------------------------------------------- templates */
if (want('templates')) {
  console.log('-- templates');
  await press(q('.ed-image-tplopen'), 'Browse templates');
  await b.until(`document.querySelector('.ed-image-tpls[data-ready]')`, 120000);
  await shot('gallery');
  const list = await evj(`window.OXI_IMAGE_TEMPLATES.list.map((t) => [t.id, t.w, t.h, t.cat])`);
  check('the gallery, opened from the empty screen, holds at least 16 designs', list.length >= 16 && (await b.ev(`document.querySelectorAll('.ed-image-tpl').length`)) === list.length, String(list.length));
  const sizes = new Set(list.map(([, w, h]) => `${w}x${h}`));
  const needed = ['1080x1080', '1080x1350', '1080x1920', '1280x720', '1500x500', '1584x396', '1640x624', '1240x1754', '1050x600', '1500x2100'];
  check('they cover posts, portrait, story, thumbnail, banners, A4, business card and invitation sizes', needed.every((s) => sizes.has(s)), needed.filter((s) => !sizes.has(s)).join(' '));
  const flat = await evj(`[...document.querySelectorAll('.ed-image-tpl')].filter((c) => { const k = c.querySelector('canvas'); if (!k) return true; const d = k.getContext('2d').getImageData(0, 0, k.width, k.height).data; const seen = new Set(); for (let i = 0; i < d.length; i += 4 * 37) seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | (d[i + 2] >> 4)); return seen.size < 3; }).map((c) => c.dataset.tpl)`);
  check('every card has a rendered preview', flat.length === 0, flat.join(' '));
  await layoutOk('gallery');
  await press(byText('.ed-image-tplcat', 'Print'), 'Print');
  const shown = await evj(`[...document.querySelectorAll('.ed-image-tpl')].filter((c) => c.offsetParent).map((c) => c.dataset.tpl)`);
  check('a category chip shows only its designs', shown.length === list.filter((l) => l[3] === 'Print').length && shown.length > 0, shown.join(' '));
  await press(byText('.ed-image-tplcat', 'All'), 'All');
  await b.ev(`document.querySelector('dialog[open]').close()`);

  // Every design through the real path: layers, named groups, text inside the canvas, frames, and the preview tells the truth.
  const problems = [], lies = [];
  for (const [id, w, h] of list) {
    await openTemplate(id);
    const info = await evj(`(() => { const D = ${E}.S.doc; const out = [];
      if (D.w !== ${w} || D.h !== ${h}) out.push('size ' + D.w + 'x' + D.h);
      if (!(D.groups || []).length || D.groups.some((g) => !g.name)) out.push('no named groups');
      if (D.layers.some((l) => !l.name || ![l.x, l.y, l.w, l.h].every(Number.isFinite) || l.w <= 0 || l.h <= 0)) out.push('a bad layer');
      for (const l of D.layers) if (l.type === 'text' && !l.rot && (l.x - l.w / 2 < -l.size * 0.6 || l.x + l.w / 2 > D.w + l.size * 0.6 || l.y - l.h / 2 < -l.size * 0.6 || l.y + l.h / 2 > D.h + l.size * 0.6)) out.push('text outside: ' + l.name);
      return { out, frames: D.layers.filter((l) => l.slot).length, texts: D.layers.filter((l) => l.type === 'text').length }; })()`);
    if (info.out.length || !info.texts) problems.push(`${id}: ${info.out.join(', ')}`);
    // The preview card was rendered from the same data: draw the opened document at the card's size and compare.
    await b.ev(`(async () => { await ${E}.openStudio('openTemplates'); })()`);
    await b.until(`document.querySelector('dialog[open] .ed-image-tpl[data-tpl="${id}"] canvas')`, 60000);
    const diff = await evj(`(async () => { const card = document.querySelector('dialog[open] .ed-image-tpl[data-tpl="${id}"] canvas'); const mine = await ${E}.renderDocAt(${E}.S.doc, card.width, card.height);
      const p = card.getContext('2d').getImageData(0, 0, card.width, card.height).data, m = mine.getContext('2d').getImageData(0, 0, card.width, card.height).data;
      let s = 0; for (let i = 0; i < p.length; i++) s += Math.abs(p[i] - m[i]); return s / p.length; })()`);
    if (!(diff < 2)) lies.push(`${id}: ${diff.toFixed(2)}`);
    await b.ev(`document.querySelector('dialog[open]').close()`);
  }
  check('every design opens with its size, named groups, sound layers and text inside the canvas', !problems.length, problems.join(' | '));
  check('every preview matches the design that opens', !lies.length, lies.join(' | '));

  // Its layers are ordinary layers: edit a heading, undo it.
  await openTemplate('sale-post');
  await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.name === 'Sale'); E.setSels([L.id], L.id); })()`);
  await b.key('ArrowDown', { code: 'ArrowDown' });
  const moved = await histLabel();
  await undo();
  check('a template layer can be selected, nudged and undone like any layer', /Nudge/.test(moved) && (await histLabel()).startsWith('Template:'), moved);
  // Opening another one over edits asks first.
  await b.key('ArrowDown', { code: 'ArrowDown' });
  await menu('Start from a template');
  await b.until(q('dialog[open] .ed-image-tpl[data-tpl="quote-post"]'), 20000);
  await press(q('dialog[open] .ed-image-tpl[data-tpl="quote-post"]'), 'quote-post');
  await shot('replace-confirm');
  check('opening a template over edits asks first', await b.ev(`Boolean(${btn('Open template')}) && Boolean(${btn('Keep editing')})`));
  await press(btn('Keep editing'), 'Keep editing');
  check('"Keep editing" keeps the picture and its history', (await b.ev(`${E}.S.doc.name`)) === 'Weekend sale.png' && /Nudge/.test(await histLabel()));
  await b.ev(`document.querySelector('dialog[open]')?.close()`);
  await menu('New canvas');
  await shot('new-canvas');
  await press(btn('Templates'), 'Templates in New canvas');
  await b.until(q('.ed-image-tpl'), 10000);
  check('the New canvas dialog leads to the gallery', true);
  await b.ev(`document.querySelector('dialog[open]').close()`);
}

/* ---------------------------------------------------------------- photo frames */
if (want('frames')) {
  console.log('-- frames');
  await openTemplate('product-portrait'); // one round frame
  let [f] = await slotLayers();
  check('an empty frame offers "Add your photo"', await b.ev(`!document.querySelector('.ed-image-slotbar').hidden`));
  await press(q('.ed-image-slotbar .ed-image-b'), 'Add your photo');
  await choose([['bands.png', 1800, 600, bands]]); // what the file chooser would hand over
  await b.until(`${E}.S.hist[${E}.S.hi].label === 'Add your photo'`, 30000);
  await idle(); await b.ev('__T.frames(3)');
  [f] = await slotLayers();
  check('the picked picture fills the frame, keeping its original', Boolean(f.orig) && f.orig !== f.src);
  const mid = await docPx(f.x, f.y), inside = await docPx(f.x - f.w * 0.42, f.y), corner = await docPx(f.x - f.w * 0.48, f.y - f.h * 0.48);
  check('cropped to fit: the middle third of a wide picture fills a square frame', near(mid, GREEN) && near(inside, GREEN), J([mid, inside]));
  check('and the round frame stays round', !near(corner, GREEN) && !near(corner, RED), J(corner));
  check('the float button goes once the frame is filled', await b.ev(`document.querySelector('.ed-image-slotbar').hidden`));
  await b.ev(`${E}.setSels([${J(f.id)}], ${J(f.id)})`);
  await shot('frame-panel');
  await b.ev(`__T.setRange('Move left and right', 0)`);
  await b.until(`${E}.S.hist[${E}.S.hi].label === 'Reframe photo'`, 20000);
  await b.ev('__T.frames(3)');
  check('"Move left and right" brings the left of the picture into the frame', near(await docPx(f.x, f.y), RED));
  await b.ev(`__T.setRange('Zoom in the frame', 300)`);
  await sleep(600); await idle();
  const zoomed = await evj(`(() => { const L = ${E}.S.doc.layers.find((l) => l.slot); const s = ${E}.sources.get(L.src); return [s.w, s.h, L.slot.zoom]; })()`);
  check('zoom cuts a smaller part of the same original', zoomed[0] === 200 && zoomed[1] === 200 && zoomed[2] === 3, J(zoomed));
  await undo(); await undo();
  check('undo puts the empty frame back', (await slotLayers())[0].orig === null && !near(await docPx(f.x, f.y), GREEN) && (await b.ev(`!document.querySelector('.ed-image-slotbar').hidden`)));
  await b.key('z', { modifiers: META | 8 }); await sleep(200);
  check('and redo fills it again', near(await docPx(f.x, f.y), GREEN));

  // A broken file leaves the frame alone and says so.
  const before = (await slotLayers())[0].src, toasts = await b.ev('window.__toasts.length');
  await b.ev(`${E}.setSels([${J(f.id)}], ${J(f.id)})`);
  await press(byText('.ed-image-panel .ed-image-b', 'Replace photo'), 'Replace photo');
  await choose([['broken.png', 1, 1, null]]);
  await b.until(`window.__toasts.length > ${toasts} && !document.querySelector('.ed-image.is-busy')`, 30000);
  check('a broken file is refused with a message and the frame keeps its picture', (await slotLayers())[0].src === before);

  // A real drag and drop from the file system onto one of two frames.
  await openTemplate('versus-thumb');
  const two = await slotLayers();
  const png = path.join(tmp, 'drop.png');
  fs.writeFileSync(png, Buffer.from(await b.ev(`(async () => { const blob = await __T.make(400, 400, ${J(fill('#e02020'))}); const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const c of u) s += String.fromCharCode(c); return btoa(s); })()`), 'base64'));
  const right = two[1];
  const [sx, sy] = await evj(`__T.screen(${right.x}, ${right.y - 100})`);
  const data = { items: [], files: [png], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await b.S('Input.dispatchDragEvent', { type, x: sx, y: sy, data });
  await b.until(`${E}.S.hist.length === 2 && !document.querySelector('.ed-image.is-busy')`, 30000);
  const after = await slotLayers();
  check('a picture dragged in from the file system fills the frame it is dropped on', after[1].orig !== null && after[0].orig === null, J(after.map((s) => Boolean(s.orig))));
  check('and only that half of the design changes', near(await docPx(right.x, 200), RED));
  await b.ev(`(async () => __T.drop(await __T.file('blue.png', 300, 900, ${J(fill('#2040e0'))})))()`);
  await b.until(`${E}.S.hist.length === 3 && !document.querySelector('.ed-image.is-busy')`, 30000);
  check('the next picture goes to the empty frame', (await slotLayers()).every((s) => s.orig) && near(await docPx(two[0].x, 200), BLUE));
  const n = await b.ev(`${E}.S.doc.layers.length`);
  await b.ev(`(async () => __T.drop(await __T.file('extra.png', 300, 300, ${J(fill('#20c040'))})))()`);
  await b.until(`${E}.S.doc.layers.length === ${n + 1} && !document.querySelector('.ed-image.is-busy')`, 30000);
  check('with every frame full, a picture is added as its own layer', true);

  // Restored after a reload, still framed and still re-framable.
  await openTemplate('gig-portrait');
  await press(q('.ed-image-slotbar .ed-image-b'), 'Add your photo');
  await choose([['bands.png', 1800, 600, bands]]);
  await b.until(`${E}.S.hist.length === 2 && !document.querySelector('.ed-image.is-busy')`, 30000);
  const was = (await slotLayers())[0];
  await sleep(1800); // autosave
  await mountEditor(b); await installLib(b);
  await b.ev(`document.getElementById('edhost').style.zIndex = '1100'`);
  await b.until(`${E}.S.doc && ${E}.S.doc.layers.some((l) => l.slot) && !document.querySelector('.ed-image.is-busy')`, 30000);
  const [back] = await slotLayers();
  await b.ev('__T.frames(3)');
  check('after a reload the session comes back with the frame, its photo and its original', back.orig === was.orig && await b.ev(`${E}.sources.has(${J(back.orig)}) && ${E}.sources.has(${J(back.src)})`), J([was, back]));
  await b.ev(`${E}.setSels([${J(back.id)}], ${J(back.id)})`);
  await b.ev(`__T.setRange('Move left and right', 100)`);
  await b.until(`${E}.S.hist[${E}.S.hi].label === 'Reframe photo'`, 20000);
  await b.ev('__T.frames(3)');
  check('and the restored photo can still be moved in its frame', near(await docPx(back.x, back.y), BLUE));
}

/* ---------------------------------------------------------------- history thumbnails */
if (want('history')) {
  console.log('-- history');
  await fresh();
  await openImage(b, { w: 800, h: 600, name: 'grey.png', draw: fill('#808080') });
  await b.ev(`(() => { __T.addShape({ x: 400, y: 300, w: 800, h: 600, color: '#e02020' }); })()`);
  await b.ev(`${E}.setTool('move')`);
  await press(byText('.ed-image-tab', 'Layers'), 'Layers tab');
  const thumb = (i) => evj(`(() => { const c = document.querySelector('.ed-image-histb[data-i="${i}"] canvas'); if (!c) return null; return { w: c.width, h: c.height, px: [...c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data] }; })()`);
  await b.until(`document.querySelector('.ed-image-histb[data-i="1"] canvas')`, 15000);
  const a = await thumb(0), c = await thumb(1);
  check('each step in the history shows the picture as it was then', a && c && near(a.px, [128, 128, 128]) && near(c.px, RED), J([a, c]));
  check('thumbnails are small (at most 96 px)', a && Math.max(a.w, a.h) <= 96, J(a));
  await b.ev(`document.querySelector('.ed-image-hist').scrollIntoView({ block: 'center' })`);
  await shot('history');
  await undo();
  check('they stay after undo', Boolean(await thumb(1)) && near((await thumb(0)).px, [128, 128, 128]));
  await press(q('.ed-image-histb[data-i="1"]'), 'the second step');
  check('clicking a step with its picture goes there', (await b.ev(`${E}.S.hi`)) === 1);

  // 24 MP: a thumbnail costs a few milliseconds, and none is made while a slider is being dragged.
  await openImage(b, { w: 6000, h: 4000, name: 'big.jpg', type: 'image/jpeg', draw: 'x.fillStyle = "#468"; x.fillRect(0, 0, w, h); for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${i * 7} 70% 50%)`; x.fillRect((i * 397) % w, (i * 251) % h, 300, 200); }' });
  await press(byText('.ed-image-tab', 'Adjust'), 'Adjust tab');
  await b.until(`${E}.S.hist[0].thumb`, 30000);
  const made0 = await b.ev(`${E}.thumbStats.made`);
  for (let v = 2; v <= 60; v += 4) { await b.ev(`__T.setRange('Exposure', ${v}, false)`); await sleep(40); }
  await sleep(700);
  check('no thumbnail is made while a slider is still being dragged', (await b.ev(`${E}.thumbStats.made`)) === made0);
  await b.ev(`__T.setRange('Exposure', 60, true)`);
  await b.until(`${E}.S.hist[${E}.S.hi].thumb`, 30000);
  for (const [name, v] of [['Contrast', 30], ['Saturation', 40], ['Shadows', 25]]) { await b.ev(`__T.setRange(${J(name)}, ${v})`); await b.until(`${E}.S.hist[${E}.S.hi].thumb`, 30000); }
  const st = await evj(`${E}.thumbStats`);
  // thumbStats times the calls; this also waits for the pixels, so deferred drawing is counted.
  const flushed = await evj(`(() => { const src = ${E}.docCanvas; src.getContext('2d').getImageData(0, 0, 1, 1); let worst = 0, sum = 0; for (let i = 0; i < 8; i++) { const t0 = performance.now(); const c = document.createElement('canvas'); c.width = 96; c.height = 64; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, 96, 64); x.getImageData(0, 0, 1, 1); const ms = performance.now() - t0; sum += ms; worst = Math.max(worst, ms); } return { src: [src.width, src.height], avg: sum / 8, worst }; })()`);
  note(`with the pixels read back: ${flushed.avg.toFixed(1)} ms average, ${flushed.worst.toFixed(1)} ms worst, from a ${flushed.src.join(' × ')} preview`);
  check('even counting the drawing itself it stays under 60 ms', flushed.avg < 60, J(flushed));
  note(`24 MP: ${st.made} thumbnails, ${(st.ms / st.made).toFixed(1)} ms each, worst ${st.worst.toFixed(1)} ms`);
  check('on a 24 MP photo a thumbnail costs little (average under 60 ms, software GPU)', st.ms / st.made < 60, J(st));
}

/* ---------------------------------------------------------------- several sizes */
if (want('sizes')) {
  console.log('-- sizes');
  await fresh();
  await openImage(b, { w: 1200, h: 800, name: 'Holiday photo.png', draw: bands });
  await menu('Export several sizes');
  await b.until(q('.ed-image-sz'), 10000);
  check('"Export ZIP" waits for a size to be chosen', await b.ev(`${btn('Export ZIP')}.disabled`));
  for (const name of ['Instagram post', 'Story, Reel', 'X header']) await press(`${byText('.ed-image-sz b', name)}.closest('label').querySelector('input')`, name);
  const setSize = async (w, h) => { await b.ev(`(() => { const [a, c] = document.querySelectorAll('.ed-image-addsize input'); a.value = '${w}'; c.value = '${h}'; })()`); await press(btn('Add size'), 'Add size'); };
  await setSize(333, 777);
  await setSize(0, 5);
  check('an impossible size is refused with a message', await b.ev(`!document.querySelector('dialog[open] .ed-image-err').hidden && document.querySelectorAll('.ed-image-chosen li').length === 4`));
  await press(byText('.ed-image-fitb', 'Fit'), 'fit toggle');
  await press(byText('.ed-image-dlg[open] .ed-image-segb', 'PNG'), 'PNG');
  await b.ev(`(() => { const i = document.querySelector('.ed-image-padcolor'); i.value = '#ffff00'; i.dispatchEvent(new Event('input')); })()`);
  await shot('sizes');
  await layoutOk('sizes dialog');
  const n0 = await downloads();
  await press(btn('Export ZIP'), 'Export ZIP');
  await b.until(`window.__dl.length > ${n0}`, 60000);
  check('the ZIP is named after the picture', (await b.ev('window.__dl.at(-1).name')) === 'Holiday photo-sizes.zip');
  const files = await unzipLast();
  const got = Object.fromEntries(files.map((f) => [f.name, `${f.w}x${f.h} ${f.kind}`]));
  const exp = { 'Holiday photo-instagram-post-1080x1080.png': '1080x1080 png', 'Holiday photo-story-reel-tiktok-1080x1920.png': '1080x1920 png', 'Holiday photo-x-header-1500x500.png': '1500x500 png', 'Holiday photo-custom-333x777.png': '333x777 png' };
  check('it unpacks to exactly the chosen sizes, with those pixel sizes', J(Object.entries(got).sort()) === J(Object.entries(exp).sort()), J(got));
  const YELLOW = [255, 255, 0];
  const post = 'Holiday photo-instagram-post-1080x1080.png', story = 'Holiday photo-story-reel-tiktok-1080x1920.png', header = 'Holiday photo-x-header-1500x500.png';
  // The first chosen size (Instagram post) was switched to Fill; the others fit.
  check('"Fill": the picture covers the square, its sides cropped', near(await at(post, 20, 20), RED) && near(await at(post, 540, 20), GREEN) && near(await at(post, 1060, 1060), BLUE), J(await at(post, 20, 20)));
  check('"Fit": the whole picture with the chosen colour above and below', near(await at(story, 540, 200), YELLOW) && near(await at(story, 540, 960), GREEN) && near(await at(story, 30, 960), RED) && near(await at(story, 1050, 960), BLUE) && near(await at(story, 540, 1700), YELLOW));
  check('"Fit" in a wide header: colour left and right', near(await at(header, 100, 250), YELLOW) && near(await at(header, 750, 250), GREEN) && near(await at(header, 1400, 250), YELLOW));
  check('the dialog closed after saving', await b.ev(`!document.querySelector('.ed-image dialog[open]')`));

  // Cancel part way through.
  await openImage(b, { w: 4000, h: 3000, name: 'big.jpg', type: 'image/jpeg', draw: bands });
  await menu('Export several sizes');
  await b.until(q('.ed-image-sz'), 10000);
  await b.ev(`for (const s of document.querySelectorAll('.ed-image-szgroup')) s.open = true`);
  await b.ev(`for (const i of document.querySelectorAll('.ed-image-sz input')) i.click()`);
  const n1 = await downloads();
  await press(btn('Export ZIP'), 'Export ZIP');
  await b.until(`document.querySelector('.ed-image-progtext') && / of /.test(document.querySelector('.ed-image-progtext').textContent)`, 10000);
  await press(btn('Cancel'), 'Cancel');
  await b.until(`/cancelled/i.test(document.querySelector('dialog[open] .ed-image-err').textContent)`, 30000);
  await sleep(800);
  check('Cancel stops the export and saves nothing; the dialog stays for another go', (await downloads()) === n1 && !(await b.ev(`${btn('Export ZIP')}.disabled`)));
  await b.ev(`document.querySelector('dialog[open]').close()`);
  await press(q('.ed-image-exportb'), 'Export');
  await press(btn('Export several sizes'), 'the link in Export');
  await b.until(q('.ed-image-sz'), 10000);
  check('the Export dialog leads to several sizes', true);
  await b.ev(`document.querySelector('dialog[open]').close()`);
  await b.key('s', { modifiers: META });
  await b.until(`window.__toasts.includes('Saved in this browser. Export to get a file.')`, 10000);
  check('⌘S saves, says the same words as the other editors, and opens Export', await b.ev(`Boolean(document.querySelector('.ed-image-dlg--export[open]'))`));
  await b.ev(`document.querySelector('dialog[open]').close()`);
}

/* ---------------------------------------------------------------- batch */
if (want('batch')) {
  console.log('-- batch');
  await fresh();
  await openImage(b, { w: 800, h: 600, name: 'master.png', draw: bands });
  await b.ev(`(async () => __T.drop(await __T.file('logo.png', 80, 80, ${J(fill('#ff00ff'))})))()`);
  await b.until(`${E}.S.doc.layers.length === 2 && !document.querySelector('.ed-image.is-busy')`, 30000);
  // A greyscale photo, the logo 20 px in from the bottom right, and a brush line that must stay behind.
  await b.ev(`(() => { const E = ${E}, D = E.S.doc; D.layers[0].adj = { saturation: -100 }; const L = D.layers[1]; L.name = 'Logo'; L.w = 80; L.h = 80; L.x = 740; L.y = 540;
    D.layers.push({ id: 'ink', type: 'draw', name: 'Drawing', visible: true, locked: false, opacity: 1, blend: 'source-over', x: 400, y: 300, w: 800, h: 600, rot: 0, flipX: false, flipY: false, strokes: [{ id: 's1', tool: 'brush', color: '#00ffff', size: 0.05, hard: 1, opacity: 1, pts: [0.1, 0.1, 0.5, 0.9, 0.1, 0.5] }] }); E.commit('Set up'); })()`);
  await menu('Batch edit');
  await b.until(q('.ed-image-bdrop'), 10000);
  check('it says what is carried over and what is not', await b.ev(`/Picture: Logo/.test(document.querySelector('dialog[open]').textContent) && /Not carried over: brush strokes/.test(document.querySelector('.ed-image-notcarried').textContent)`));
  check('the default keeps each picture\'s shape', (await b.ev(`document.querySelector('dialog[open] select').value`)) === 'keep');
  await choose([['wide.jpg', 1600, 800, fill('#e02020')], ['tall.png', 600, 1200, fill('#20c040')], ['broken.png', 1, 1, null], ['wide.jpg', 400, 300, fill('#2040e0')]], 'dialog input[type=file]');
  const n0 = await downloads();
  await press(btn('Edit all'), 'Edit all');
  await b.until(`window.__dl.length > ${n0}`, 60000);
  const states = await evj(`[...document.querySelectorAll('.ed-image-blist li')].map((l) => [l.className, l.querySelector('.ed-image-bstate').textContent])`);
  check('each file has its own result, and the broken one does not stop the others', states.map((s) => s[0]).join(' ') === 'is-ok is-ok is-bad is-ok', J(states));
  await shot('batch-done');
  await layoutOk('batch dialog');
  let files = await unzipLast();
  check('the ZIP holds the edited pictures, names kept apart, same kinds as the originals', J(files.map((f) => `${f.name} ${f.w}x${f.h} ${f.kind}`)) === J(['tall.png 600x1200 png', 'wide-2.jpg 400x300 jpeg', 'wide.jpg 1600x800 jpeg']), J(files));
  const grey = (p) => Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]) <= 6;
  check('the adjustment is applied to every one', grey(await at('wide.jpg', 200, 200)) && grey(await at('tall.png', 100, 100)) && grey(await at('wide-2.jpg', 100, 100)));
  // Logo: 80 px and 20 px in, on a short side of 600. On 1600 × 800 that is 800/600 = 1.333 times as much.
  const MAG = [255, 0, 255], k = 800 / 600;
  check('the logo sits in the same corner, scaled to the picture', near(await at('wide.jpg', 1600 - 60 * k, 800 - 60 * k), MAG) && !near(await at('wide.jpg', 1600 - 10, 800 - 10), MAG) && !near(await at('wide.jpg', 1600 - 110 * k, 800 - 60 * k), MAG)
    && near(await at('tall.png', 600 - 60, 1200 - 60), MAG) && near(await at('wide-2.jpg', 400 - 30, 300 - 30), MAG));
  check('the brush line is not carried over', !near(await at('wide.jpg', 160, 80), [0, 255, 255], 60) && grey(await at('wide.jpg', 800, 720)));
  check('the open picture is untouched', (await b.ev(`${E}.S.doc.name + ' ' + ${E}.S.doc.layers.length`)) === 'master.png 3' && (await b.ev(`${E}.sources.size`)) === 2);

  // Crop to a square and resize.
  await b.ev(`(() => { const s = document.querySelector('dialog[open] select'); s.value = '1:1'; s.dispatchEvent(new Event('change')); })()`);
  await press(byText('.ed-image-dlg[open] .ed-image-segb', 'Resize'), 'Resize');
  await b.ev(`(() => { const i = document.querySelector('dialog[open] input[type=number]'); i.value = '500'; i.dispatchEvent(new Event('change')); })()`);
  await press(byText('.ed-image-dlg[open] .ed-image-segb', 'WebP'), 'WebP');
  const n1 = await downloads();
  await press(btn('Edit all'), 'Edit all again');
  await b.until(`window.__dl.length > ${n1}`, 60000);
  files = await unzipLast();
  check('cropped to a square from the middle, resized to 500 px and written as WebP', files.length === 3 && files.every((f) => f.w === 500 && f.h === 500 && f.kind === 'webp'), J(files));

  // Cancel, then fifty pictures.
  await b.ev(`document.querySelector('dialog[open]').close()`);
  await menu('Batch edit');
  await b.until(q('.ed-image-bdrop'), 10000);
  const many = Array.from({ length: 50 }, (_, i) => [`p${String(i).padStart(2, '0')}.jpg`, 3000, 2000, fill(`hsl(${i * 7} 60% 50%)`)]);
  await choose(many, 'dialog input[type=file]');
  await b.until(`document.querySelectorAll('.ed-image-blist li').length === 50`, 60000);
  const n2 = await downloads();
  await press(btn('Edit all'), 'Edit all');
  await b.until(`document.querySelectorAll('.ed-image-blist li.is-ok').length >= 3`, 60000);
  await press(btn('Cancel'), 'Cancel');
  await b.until(`/Cancelled after \\d+ of 50/.test(document.querySelector('dialog[open] .ed-image-err').textContent)`, 30000);
  const done = await b.ev(`document.querySelectorAll('.ed-image-blist li.is-ok').length`);
  check('Cancel stops after the picture in hand and saves nothing', done < 50 && (await downloads()) === n2, `done ${done}`);
  const rss0 = b.rss();
  let peak = rss0;
  const watch = setInterval(() => { peak = Math.max(peak, b.rss()); }, 500);
  await press(btn('Edit all'), 'Edit all');
  await b.until(`window.__dl.length > ${n2}`, 400000);
  clearInterval(watch);
  files = await unzipLast();
  check('fifty 6 MP pictures all come out', files.length === 50 && files.every((f) => f.w === 3000 && f.h === 2000), `${files.length}`);
  note(`browser memory: ${rss0} MB before, ${peak} MB at most while editing`);
  check('memory stays bounded (under 1.5 GB more while editing)', rss0 < 0 || peak - rss0 < 1500, `${rss0} → ${peak}`);
  check('no pictures stay held by the editor', (await b.ev(`${E}.sources.size`)) === 2);
  await b.ev(`document.querySelector('dialog[open]').close()`);
}

/* ---------------------------------------------------------------- phone */
if (want('phone')) {
  console.log('-- phone');
  await b.size(390, 844, true);
  touch = true;
  await fresh();
  // Run after the other sections, a session is restored instead of the empty screen: the menu leads to the same gallery.
  if (await b.ev(`Boolean(${E}.S.doc)`)) await menu('Start from a template'); else await press(q('.ed-image-tplopen'), 'Browse templates');
  await b.until(`document.querySelector('.ed-image-tpls[data-ready]')`, 120000);
  await shot('phone-gallery');
  await layoutOk('phone gallery');
  await press(q('dialog[open] .ed-image-tpl[data-tpl="travel-story"]'), 'travel-story');
  await sleep(200);
  if (await b.ev(`Boolean(${btn('Open template')})`)) await press(btn('Open template'), 'Open template');
  await b.until(`${E}.S.doc && ${E}.S.hist[0].label.startsWith('Template:') && ${E}.S.hist.length === 1 && !document.querySelector('.ed-image.is-busy')`, 60000);
  await b.ev('__T.frames(3)');
  await shot('phone-template');
  await press(q('.ed-image-slotbar .ed-image-b'), 'Add your photo');
  await choose([['bands.png', 1800, 600, bands]]);
  await b.until(`${E}.S.hist.length === 2 && !document.querySelector('.ed-image.is-busy')`, 30000);
  check('phone: a template opens and its frame takes a photo', (await slotLayers())[0].orig !== null);
  await shot('phone-filled');
  await menu('Export several sizes');
  await b.until(q('.ed-image-sz'), 10000);
  await press(`${byText('.ed-image-sz b', 'Instagram post')}.closest('label').querySelector('input')`, 'Instagram post');
  await shot('phone-sizes');
  await layoutOk('phone sizes dialog');
  await b.ev(`document.querySelector('dialog[open]').close()`);
  await menu('Batch edit');
  await b.until(q('.ed-image-bdrop'), 10000);
  await choose([['a-rather-long-file-name-from-a-camera-roll-2026.jpg', 600, 400, fill('#888')], ['broken.png', 1, 1, null]], 'dialog input[type=file]');
  const n0 = await downloads();
  await press(btn('Edit all'), 'Edit all');
  await b.until(`window.__dl.length > ${n0}`, 60000);
  await layoutOk('phone batch dialog');
  await b.ev(`document.querySelector('.ed-image-dlgbody').scrollTop = 1e6`);
  await shot('phone-batch');
}

t.finish(b);
