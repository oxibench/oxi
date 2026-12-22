// Checks for the image editor's pro features, driven through the UI in headless Chrome:
//   selections (rectangle, ellipse, lasso, magic wand, add/subtract/intersect, invert, feather) and what they constrain,
//   layer masks, adjustment layers, colour balance / invert / posterize / threshold / pixelate, retouching (spot heal,
//   clone, dodge, burn, blur, sharpen), gradient and paint bucket, skew and perspective, background removal, session
//   restore of colour-range masks, hostile files, and the same tools on a 390 × 844 touch screen.
// Each feature: the pixels (from a real export) or the layer model after using it, then undo and redo.
//   PORT=8201 node site/scripts/serve.mjs &   BASE=http://localhost:8201/ node site/scripts/dev/image-editor-pro.mjs [section...]
// Sections: select mask adjust retouch fill transform background restore hostile phone. No argument runs all.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, mountEditor } from './image-editor-cdp.mjs';
import { E, makeRunner, near, openImage, addImageLayer, sleep, start, installLib } from './image-editor-lib.mjs';

const only = process.argv.slice(2);
const want = (s) => !only.length || only.includes(s);
const tmpDirs = [];
const mkProfile = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `oxi-imged-pro-${tag}-`)); tmpDirs.push(d); return d; };
const cleanup = () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } } };
const t0 = Date.now();
const J = (s) => JSON.stringify(s);
const META = 4, SHIFT = 8, ALT = 1;

let b = await launch({ width: 1440, height: 900, scheme: 'dark', profile: mkProfile('desk') });
const t = makeRunner('pro');
const { check, note } = t;
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify((${expr}) ?? null)`));
const btn = (text) => b.ev(`__T.click('.ed-image-b, .ed-image-segb, .ed-fr-mi', ${J(text)})`);
const segL = (label) => b.ev(`(() => { const e = document.querySelector('.ed-image-segb[aria-label=${J(label)}]'); if (!e) return false; e.click(); return true; })()`);
const scr = (x, y) => b.ev(`__T.screen(${x}, ${y})`);
const dragDoc = async (x1, y1, x2, y2, extra = {}, steps = 12) => { const [a, c] = await scr(x1, y1), [d, e] = await scr(x2, y2); await b.drag(a, c, d, e, steps, extra); await sleep(120); };
const clickDoc = async (x, y, extra = {}) => { const [a, c] = await scr(x, y); await b.click(a, c, extra); await sleep(120); };
const idle = () => b.until(`!document.querySelector('.ed-image.is-busy')`, 30000);
const snap = async (key = 'img') => { await idle(); await b.ev('__T.frames(2)'); return b.ev(`__T.snap({}, ${J(key)})`); };
const px = (x, y, key = 'img') => evj(`__T.at(${x}, ${y}, ${J(key)})`);
const doc = (expr) => evj(`(() => { const D = ${E}.S.doc; return ${expr}; })()`);
const histLabel = () => b.ev(`${E}.S.hist[${E}.S.hi].label`);
const undo = async () => { await b.key('z', { modifiers: META }); await sleep(150); };
const redo = async () => { await b.key('z', { modifiers: META | SHIFT }); await sleep(150); };
const key = async (k, modifiers = 0) => { await b.key(k, modifiers ? { modifiers } : { text: k }); await sleep(120); };
const iou = (shape) => evj(iouExpr(shape));
const setBrush = (o) => b.ev(`Object.assign(${E}.set().brush, ${J(o)}), true`);
let c = null;
// Background-removal fixtures (drawn in the page; x, w, h are the canvas context and size).
const NOISE = (seed, amp) => `{ const d = x.getImageData(0, 0, w, h); let s = ${seed}; for (let i = 0; i < d.data.length; i++) { if ((i & 3) === 3) continue; s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i] += ((s >> 16) % ${2 * amp + 1}) - ${amp}; } x.putImageData(d, 0, 0); }`;
const BUSY_BG = `{ const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, 'rgb(30,160,150)'); g.addColorStop(0.5, 'rgb(235,205,70)'); g.addColorStop(1, 'rgb(225,95,45)'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  const t = Math.round(w / 16); x.fillStyle = 'rgba(255,255,255,0.28)'; for (let j = 0; j * t < h; j++) for (let i = 0; i * t < w; i++) if ((i + j) % 2) x.fillRect(i * t, j * t, t, t);
  let r = 3; const rnd = () => { r = (r * 16807) % 2147483647; return r / 2147483647; };
  for (let i = 0; i < 60; i++) { x.fillStyle = 'hsl(' + Math.floor(rnd() * 360) + ',70%,55%)'; x.beginPath(); x.arc(rnd() * w, rnd() * h, (0.01 + rnd() * 0.03) * w, 0, 7); x.fill(); } }`;
const SUBJ_A = `x.beginPath(); x.ellipse(w * 0.5, h * 0.56, w * 0.17, h * 0.3, 0, 0, Math.PI * 2); x.rect(w * 0.36, h * 0.17, w * 0.28, h * 0.14);`;
const SUBJ_A_DRAW = `{ x.save(); ${SUBJ_A} x.fillStyle = 'rgb(35,40,110)'; x.fill(); x.clip(); x.fillStyle = 'rgb(70,80,160)'; for (let i = 0; i < 40; i++) x.fillRect(w * (0.3 + i * 0.03), 0, w * 0.012, h); x.restore(); }`;
const SHARED_BG = `{ const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgb(95,60,150)'); g.addColorStop(1, 'rgb(60,150,95)'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  const red = [[0.08, 0.15], [0.9, 0.2], [0.1, 0.86], [0.86, 0.84], [0.5, 0.05], [0.97, 0.52], [0.03, 0.5], [0.16, 0.5], [0.84, 0.5]];
  x.fillStyle = 'rgb(205,35,35)'; for (const [u, v] of red) { x.beginPath(); x.arc(u * w, v * h, 0.045 * w, 0, 7); x.fill(); }
  x.fillStyle = 'rgb(240,210,60)'; for (const [u, v] of [[0.3, 0.1], [0.7, 0.92], [0.94, 0.05], [0.05, 0.95]]) { x.beginPath(); x.arc(u * w, v * h, 0.05 * w, 0, 7); x.fill(); } }`;
const SUBJ_B = `x.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = (i % 2 ? 0.2 : 0.42) * h; x.lineTo(w * 0.5 + Math.cos(a) * rr, h * 0.53 + Math.sin(a) * rr); } x.closePath();`;
const SUBJ_B_DRAW = `{ ${SUBJ_B} x.fillStyle = 'rgb(205,35,35)'; x.fill(); }`;
const ARM_BG = `{ x.fillStyle = 'rgb(30,150,150)'; x.fillRect(0, 0, w / 2, h); x.fillStyle = 'rgb(230,120,50)'; x.fillRect(w / 2, 0, w / 2, h);
  const t = Math.round(w / 20); x.fillStyle = 'rgba(255,255,255,0.18)'; for (let j = 0; j * t < h; j++) for (let i = 0; i * t < w; i++) if ((i + j) % 2) x.fillRect(i * t, j * t, t, t); }`;
const SUBJ_D = `x.beginPath(); x.arc(w * 0.3, h * 0.5, w * 0.2, 0, Math.PI * 2); x.rect(w * 0.48, h * 0.44, w * 0.42, h * 0.12);`;
const SUBJ_D_DRAW = `{ x.fillStyle = 'rgb(30,150,150)'; x.fillRect(w * 0.48, h * 0.44, w * 0.42, h * 0.12); x.fillStyle = 'rgb(35,40,110)'; x.beginPath(); x.arc(w * 0.3, h * 0.5, w * 0.2, 0, Math.PI * 2); x.fill(); }`;
const SUBJ_E = `x.beginPath(); x.arc(w * 0.5, h * 0.4, h * 0.2, 0, Math.PI * 2); x.rect(w * 0.3, h * 0.62, w * 0.4, h * 0.4);`;
const SUBJ_E_DRAW = `{ x.save(); ${SUBJ_E} x.fillStyle = 'rgb(120,40,60)'; x.fill(); x.clip(); x.fillStyle = 'rgb(160,70,90)'; for (let i = 0; i < 30; i++) x.fillRect(0, h * i * 0.04, w, h * 0.015); x.restore(); }`;
/** Intersection over union of the snapshot's alpha (≥ 128) and the subject path drawn alone. */
const iouExpr = (shape) => `(() => { const I = __T.img, w = I.width, h = I.height; const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#fff'; ${shape} x.fill(); const g = x.getImageData(0, 0, w, h).data; let a = 0, u = 0; for (let i = 3; i < g.length; i += 4) { const p = I.data[i] >= 128, q = g[i] >= 128; if (p && q) a++; if (p || q) u++; } return +(a / Math.max(1, u)).toFixed(4); })()`;
const RED = 'x.fillStyle = "rgb(220,30,30)"; x.fillRect(0, 0, w / 2, h); x.fillStyle = "rgb(30,60,220)"; x.fillRect(w / 2, 0, w / 2, h);';

try {
  await start(b);

  /* ---------------------------------------------------------------- selections */
  if (want('select')) {
    console.log('-- selections');
    await openImage(b, { w: 400, h: 300, name: 'halves.png', draw: RED });
    await key('m');
    check('M picks the rectangle selection tool', await b.ev(`${E}.S.tool === 'select' && ${E}.set().select.mode === 'rect'`));
    await dragDoc(60, 60, 160, 160);
    let sel = await doc('D.selection');
    check('dragging makes a rectangle selection', sel && sel.ops.length === 1 && sel.ops[0].kind === 'poly' && sel.ops[0].pts.length === 8, J(sel));
    check('  marching ants are drawn', await b.ev(`(() => { const c = document.querySelector('.ed-image-canvas'); return c.width > 0; })()`));
    // A brush stroke right across the image only lands inside the selection.
    await key('b');
    await setBrush({ color: '#00ff00', size: 24, hard: 1, opacity: 1 });
    await dragDoc(10, 110, 390, 110);
    await snap();
    check('a brush stroke paints inside the selection', near(await px(110, 110), [0, 255, 0], 6), J(await px(110, 110)));
    check('  but not left of it', near(await px(30, 110), [220, 30, 30], 4), J(await px(30, 110)));
    check('  nor right of it (other half)', near(await px(300, 110), [30, 60, 220], 4), J(await px(300, 110)));
    check('  the stroke keeps the selection as its clip', await doc(`Boolean(D.layers.find((l) => l.type === 'draw').strokes[0].clip)`));
    await undo();
    await snap();
    check('undo removes the clipped stroke', near(await px(110, 110), [220, 30, 30], 4));
    await redo();
    await snap();
    check('redo brings it back', near(await px(110, 110), [0, 255, 0], 6));
    await b.ev(`${E}.S.sel = null; ${E}.S.doc.layers = ${E}.S.doc.layers.filter((l) => l.type !== 'draw'); ${E}.commit('Drop drawing'); true`);
    // Shift adds, Alt subtracts, Shift+Alt intersects.
    await key('m');
    await dragDoc(250, 60, 330, 140, { modifiers: SHIFT });
    sel = await doc('D.selection');
    check('Shift-drag adds a second rectangle', sel && sel.ops.length === 2 && sel.ops[1].mode === 'add', J(sel && sel.ops.map((o) => o.mode)));
    await dragDoc(80, 80, 120, 120, { modifiers: ALT });
    sel = await doc('D.selection');
    check('Alt-drag subtracts', sel.ops.length === 3 && sel.ops[2].mode === 'sub');
    await dragDoc(0, 0, 140, 300, { modifiers: SHIFT | ALT });
    sel = await doc('D.selection');
    check('Shift+Alt-drag intersects', sel.ops.length === 4 && sel.ops[3].mode === 'int');
    // Fill the selection: the intersection keeps only x 60–140 of the first square, minus the hole.
    await b.ev(`${E}.set().brush.color = '#ffff00'`);
    await btn('Fill');
    await sleep(200);
    await snap();
    check('Fill paints the combined selection', near(await px(70, 70), [255, 255, 0], 6) && near(await px(100, 100), [220, 30, 30], 4) && near(await px(150, 70), [220, 30, 30], 4) && near(await px(290, 100), [30, 60, 220], 4), J([await px(70, 70), await px(100, 100), await px(150, 70), await px(290, 100)]));
    await undo();
    // Ellipse and lasso.
    await segL('Ellipse');
    await dragDoc(200, 50, 360, 250);
    sel = await doc('D.selection');
    check('ellipse mode makes a new elliptical selection', sel.ops.length === 1 && sel.ops[0].pts.length > 40, J(sel.ops[0].pts.length));
    await key('l');
    check('L picks the lasso', await b.ev(`${E}.set().select.mode === 'lasso'`));
    const tri = [[50, 250], [150, 40], [250, 250], [60, 255]];
    const pts = [];
    for (const [x, y] of tri) pts.push(await scr(x, y));
    await b.path(pts);
    await sleep(150);
    sel = await doc('D.selection');
    check('a lasso path becomes a polygon selection', sel.ops.length === 1 && sel.ops[0].pts.length >= 6);
    // Invert and feather.
    await key('i', META | SHIFT);
    check('⇧⌘I inverts the selection', await doc('D.selection.inv === true'));
    await undo();
    check('  undo puts it back', await doc('!D.selection.inv'));
    await b.ev(`__T.setRange('Feather', 12)`);
    await sleep(150);
    check('the Feather slider softens the selection', await doc('D.selection.feather === 12'));
    // Select all and deselect.
    await key('a', META);
    sel = await doc('D.selection');
    check('⌘A selects everything', sel && sel.ops[0].pts.join() === [0, 0, 400, 0, 400, 300, 0, 300].join());
    await key('d', META);
    check('⌘D deselects', await doc('D.selection == null'));
    await undo();
    check('  undo restores the selection', await doc('D.selection != null'));
    // Magic wand + Delete removes exactly the red half of the photo layer.
    await key('w');
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id`);
    await clickDoc(100, 150);
    await idle();
    sel = await doc('D.selection');
    check('the magic wand selects by colour (a mask source)', sel && sel.ops[0].kind === 'mask' && (await b.ev(`${E}.sources.has(${E}.S.doc.selection.ops[0].src)`)), J(sel));
    await b.key('Delete');
    await sleep(200);
    await snap();
    check('Delete clears the selected pixels of the layer', (await px(100, 150))[3] === 0 && (await px(300, 150))[3] === 255, J([await px(100, 150), await px(300, 150)]));
    check('  the history says so', (await histLabel()) === 'Delete selected pixels');
    await undo();
    await snap();
    check('  undo brings the pixels back', (await px(100, 150))[3] === 255);
    // ⌘J copies the selection to a new layer that holds only that part.
    await b.key('j', { modifiers: META });
    await sleep(200);
    const copy = await doc(`D.layers.map((l) => ({ name: l.name, mask: Boolean(l.lmask) }))`);
    check('⌘J with a selection copies it to a new layer with a mask', copy.length === 2 && copy[1].mask && /copy/.test(copy[1].name), J(copy));
    await b.ev(`${E}.S.doc.layers[0].visible = false; ${E}.commit('Hide'); true`);
    await snap();
    check('  the copy holds the red half only', near(await px(100, 150), [220, 30, 30], 4) && (await px(300, 150))[3] === 0, J([await px(100, 150), await px(300, 150)]));
    await undo(); await undo();
    check('  undo removes the copy', (await doc('D.layers.length')) === 1);
    // Crop to selection.
    await key('m');
    await segL('Rectangle');
    await dragDoc(100, 50, 300, 250);
    await btn('Crop to it');
    await sleep(200);
    check('Crop to it opens the crop tool on the selection box', await b.ev(`${E}.S.tool === 'crop' && Math.abs(${E}.S.crop.rect.w - 200) < 2 && Math.abs(${E}.S.crop.rect.h - 200) < 2`), J(await evj(`${E}.S.crop && ${E}.S.crop.rect`)));
    await b.key('Enter');
    await sleep(250);
    check('  applying it crops the canvas to 200 × 200', await doc('D.w === 200 && D.h === 200'));
    check('  and the selection moves with the canvas', await doc('Math.abs(D.selection.ops[0].pts[0]) < 1 && Math.abs(D.selection.ops[0].pts[1]) < 1'), J(await doc('D.selection.ops[0].pts')));
    await undo();
    check('  undo restores the canvas', await doc('D.w === 400 && D.h === 300'));
  }

  /* ---------------------------------------------------------------- layer masks */
  if (want('mask')) {
    console.log('-- layer masks');
    await openImage(b, { w: 400, h: 300, name: 'mask.png', draw: RED });
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; true`);
    await b.ev(`__T.tab('Layers')`);
    await sleep(150);
    await btn('Add mask');
    await sleep(150);
    check('Add mask gives the layer a mask and starts painting it', await b.ev(`Boolean(${E}.S.doc.layers[0].lmask) && ${E}.S.maskEdit === ${E}.S.doc.layers[0].id && ${E}.S.tool === 'brush'`));
    check('  a mask bar says what is being edited', await b.ev(`!document.querySelector('.ed-image-maskbar').hidden && /mask/.test(document.querySelector('.ed-image-maskbar').textContent)`));
    check('  the layer row shows a mask thumbnail', await b.ev(`Boolean(document.querySelector('.ed-image-mthumb'))`) || (await b.ev(`__T.tab('Layers'), true`), await sleep(100), await b.ev(`Boolean(document.querySelector('.ed-image-mthumb'))`)));
    await b.ev(`${E}.set().brush.size = 30; ${E}.set().brush.hard = 1; true`);
    await dragDoc(20, 150, 380, 150);
    await snap();
    check('painting the mask hides the layer there', (await px(100, 150))[3] < 10 && (await px(100, 40))[3] === 255, J([await px(100, 150), await px(100, 40)]));
    check('  the original pixels are untouched (no eraser ops on the photo)', await doc('!(D.layers[0].mask || []).length'));
    check('  history names it', (await histLabel()) === 'Hide on mask');
    // Show paints it back.
    await b.ev(`__T.tab('Brush')`);
    await sleep(100);
    await btn('Show');
    await dragDoc(60, 150, 140, 150);
    await snap();
    check('Show paints the layer back', (await px(100, 150))[3] === 255 && (await px(300, 150))[3] < 10, J([await px(100, 150), await px(300, 150)]));
    await undo();
    await snap();
    check('  undo hides it again', (await px(100, 150))[3] < 10);
    await redo();
    // Invert, turn off, delete.
    await b.ev(`__T.tab('Layers')`); await sleep(100);
    await btn('Invert mask'); await sleep(150);
    await snap();
    check('Invert mask swaps shown and hidden', (await px(100, 40))[3] < 10 && (await px(300, 150))[3] === 255, J([await px(100, 40), await px(300, 150)]));
    await btn('Turn off'); await sleep(150);
    await snap();
    check('turning the mask off shows the whole layer', (await px(100, 40))[3] === 255 && (await px(300, 150))[3] === 255);
    await undo();
    await btn('Done'); await sleep(100);
    check('Done ends mask editing', await b.ev(`${E}.S.maskEdit === null && document.querySelector('.ed-image-maskbar').hidden`));
    await btn('Delete mask'); await sleep(150);
    check('Delete mask removes it', await doc('!D.layers[0].lmask'));
    await undo();
    check('  undo restores it', await doc('Boolean(D.layers[0].lmask)'));
    // Mask from selection.
    await b.ev(`${E}.S.doc.layers[0].lmask = undefined; delete ${E}.S.doc.layers[0].lmask; ${E}.commit('drop mask'); true`);
    await key('m');
    await dragDoc(150, 100, 250, 200);
    await btn('Layer mask');
    await sleep(150);
    await snap();
    check('a mask from the selection shows only the selected part', (await px(200, 150))[3] === 255 && (await px(50, 50))[3] === 0, J([await px(200, 150), await px(50, 50)]));
    check('  and uses up the selection', await doc('D.selection == null'));
    // The eraser on a text layer erases through a new mask (the text stays editable).
    await b.ev(`(() => { const E = ${E}; const D = E.S.doc; D.layers.push({ id: 'tx1', type: 'text', name: 'Text', visible: true, locked: false, opacity: 1, blend: 'source-over', x: 200, y: 150, w: 10, h: 10, rot: 0, flipX: false, flipY: false, text: 'MMMM', font: 'System', size: 80, weight: 900, italic: false, color: '#ffffff', align: 'center', lineHeight: 1.1, letterSpacing: 0, stroke: { on: false, color: '#000000', width: 0 }, shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0, opacity: 0.5 }, bg: { on: false, color: '#000000', radius: 40, opacity: 1 } }); E.S.sel = 'tx1'; E.commit('Add text'); return true; })()`);
    await key('e');
    await b.ev(`${E}.set().eraser.size = 400; true`);
    await dragDoc(100, 150, 300, 150);
    check('the eraser on text adds a layer mask instead of failing', await doc(`(() => { const L = D.layers.find((l) => l.id === 'tx1'); return Boolean(L.lmask && L.lmask.ops.length === 1 && L.text === 'MMMM'); })()`));
    await undo();
    check('  undo removes that mask', await doc(`!D.layers.find((l) => l.id === 'tx1').lmask`));
  }

  /* ---------------------------------------------------------------- adjustment layers and colour tools */
  if (want('adjust')) {
    console.log('-- adjustment layers');
    await openImage(b, { w: 400, h: 300, name: 'grey.png', draw: 'x.fillStyle = "rgb(100,100,100)"; x.fillRect(0, 0, w, h);' });
    await b.ev(`__T.addShape({ x: 100, y: 150, w: 120, h: 120, color: '#ff0000' })`);
    await b.ev(`__T.tab('Adjust')`); await sleep(150);
    await btn('New adjustment layer');
    await sleep(200);
    check('New adjustment layer adds one above the selected layer', await doc(`D.layers.length === 3 && D.layers[2].type === 'adjust'`), J(await doc('D.layers.map((l) => l.type)')));
    // Invert colours through it: both layers below change.
    await b.ev(`[...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.includes('Invert, posterize')).click()`);
    await sleep(80);
    await b.ev(`[...document.querySelectorAll('.ed-image-check')].find((l) => l.textContent.includes('Invert colours')).querySelector('input').click()`);
    await sleep(200);
    await snap();
    check('an inverting adjustment layer inverts the photo below', near(await px(300, 150), [155, 155, 155], 3), J(await px(300, 150)));
    check('  and the shape below', near(await px(100, 150), [0, 255, 255], 3), J(await px(100, 150)));
    check('  the photo itself is not changed', await doc(`!D.layers[0].post`));
    // A layer above it is not affected.
    await b.ev(`__T.addShape({ x: 330, y: 60, w: 60, h: 60, color: '#ff0000' })`);
    await snap();
    check('a layer above the adjustment layer is not inverted', near(await px(330, 60), [255, 0, 0], 3));
    await undo(); await undo();
    await snap();
    check('undo removes the inversion', near(await px(300, 150), [100, 100, 100], 3));
    await redo();
    // Limited to a selection.
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.S.doc.layers.splice(2, 1); ${E}.commit('drop'); true`);
    await key('m');
    await dragDoc(200, 0, 400, 300);
    await btn('Adjust only this');
    await sleep(200);
    check('Adjust only this makes a masked adjustment layer', await doc(`D.layers.filter((l) => l.type === 'adjust').length === 1 && Boolean(D.layers.find((l) => l.type === 'adjust').lmask)`), J(await doc('D.layers.map((l) => [l.type, Boolean(l.lmask)])')));
    await b.ev(`__T.setRange('Exposure', 100)`);
    await sleep(200);
    await snap();
    const inside = await px(300, 150), outside = await px(100, 50);
    check('  it brightens inside the selection only', inside[0] > 140 && near(outside, [100, 100, 100], 3), J([inside, outside]));
    // Colour balance, threshold and posterize on the photo layer itself.
    await b.ev(`${E}.S.doc.layers.splice(1); ${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.S.doc.selection = null; ${E}.commit('reset'); true`);
    await b.ev(`__T.tab('Adjust')`); await sleep(150);
    await b.ev(`[...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.includes('Colour balance')).click()`);
    await b.ev(`__T.setRange('Cyan – Red', 100)`);
    await sleep(200);
    await snap();
    c = await px(200, 150);
    check('colour balance toward red warms the midtones', c[0] > 125 && c[1] <= 101 && c[2] <= 101, J(c));
    await undo();
    await b.ev(`__T.tab('Adjust')`); await sleep(150);
    await b.ev(`[...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.includes('Invert, posterize')).click()`);
    await b.ev(`__T.setRange('Threshold', 90)`);
    await sleep(200);
    await snap();
    check('threshold turns grey 100 white at 90', near(await px(200, 150), [255, 255, 255], 2), J(await px(200, 150)));
    await b.ev(`__T.setRange('Threshold', 120)`);
    await sleep(200);
    await snap();
    check('  and black at 120', near(await px(200, 150), [0, 0, 0], 2), J(await px(200, 150)));
    await b.ev(`__T.setRange('Threshold', 0)`);
    await b.ev(`__T.setRange('Posterize (levels)', 2)`);
    await sleep(200);
    await snap();
    c = await px(200, 150);
    check('posterize to 2 levels snaps grey 100 to 0', near(c, [0, 0, 0], 2), J(c));
    await b.ev(`__T.setRange('Posterize (levels)', 0)`);
    // Pixelate.
    await openImage(b, { w: 300, h: 200, name: 'noise.png', draw: 'const d = x.createImageData(w, h); let s = 7; for (let i = 0; i < d.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i] = s & 255; d.data[i + 1] = (s >> 8) & 255; d.data[i + 2] = (s >> 16) & 255; d.data[i + 3] = 255; } x.putImageData(d, 0, 0);' });
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; __T.tab('Adjust')`); await sleep(150);
    await b.ev(`__T.setRange('Pixelate', 100)`);
    await sleep(250);
    await snap();
    check('pixelate makes blocks of one colour', J(await px(1, 1)) === J(await px(5, 6)) && J(await px(40, 40)) !== J(await px(1, 1)), J([await px(1, 1), await px(5, 6)]));
    await undo();
    await snap();
    check('  undo restores the detail', J(await px(1, 1)) !== J(await px(5, 6)));
  }

  /* ---------------------------------------------------------------- retouching */
  if (want('retouch')) {
    console.log('-- retouching');
    const SPOT = 'x.fillStyle = "rgb(130,130,130)"; x.fillRect(0, 0, w, h); x.fillStyle = "rgb(10,10,10)"; x.beginPath(); x.arc(200, 150, 7, 0, 7); x.fill(); x.fillStyle = "rgb(220,40,40)"; x.fillRect(0, 250, 80, 50);';
    await openImage(b, { w: 400, h: 300, name: 'spot.png', draw: SPOT });
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; true`);
    await key('j');
    check('J picks spot healing', await b.ev(`${E}.S.tool === 'retouch' && ${E}.set().retouch.mode === 'spot'`));
    await b.ev(`Object.assign(${E}.set().retouch, { size: 30, hard: 0.6, amt: 0.5 }); true`);
    await dragDoc(196, 150, 204, 150, {}, 4);
    await idle();
    await snap();
    c = await px(200, 150);
    check('spot healing removes the dark spot', near(c, [130, 130, 130], 14), J(c));
    check('  the photo source is untouched (an operation on the layer)', await doc(`D.layers[0].retouch.length === 1 && D.layers[0].retouch[0].tool === 'spot' && Array.isArray(D.layers[0].retouch[0].off)`));
    await undo();
    await snap();
    check('  undo brings the spot back', (await px(200, 150))[0] < 40);
    await redo();
    // Clone: Alt-click the red patch, paint elsewhere.
    await b.ev(`__T.click('.ed-image-rgrid .ed-image-segb', 'Clone')`);
    await sleep(80);
    await clickDoc(40, 275, { modifiers: ALT });
    check('Alt-click sets the clone source', await b.ev(`Array.isArray(${E}.S.cloneSrc)`));
    await b.ev(`Object.assign(${E}.set().retouch, { size: 20, hard: 1, amt: 1 }); true`);
    await dragDoc(300, 80, 330, 80, {}, 6);
    await snap();
    c = await px(315, 80);
    check('cloning copies the source pixels', near(c, [220, 40, 40], 10), J(c));
    await undo();
    // Touch-style "Set source" button.
    await btn('Set a new source');
    check('Set source waits for a tap', await b.ev(`${E}.S.pickSrc === true`));
    await clickDoc(40, 275);
    check('  the next tap sets it', await b.ev(`${E}.S.pickSrc === false && Array.isArray(${E}.S.cloneSrc)`));
    // Dodge, burn, blur, sharpen.
    const tone = async (mode, x, y) => {
      await b.ev(`__T.click('.ed-image-rgrid .ed-image-segb', ${J(mode)})`);
      await sleep(60);
      await b.ev(`Object.assign(${E}.set().retouch, { size: 50, hard: 1, amt: 0.8 }); true`);
      await dragDoc(x - 10, y, x + 10, y, {}, 4);
    };
    await tone('Dodge', 80, 60);
    await snap();
    check('dodge lightens', (await px(80, 60))[0] > 150, J(await px(80, 60)));
    await tone('Burn', 320, 220);
    await snap();
    check('burn darkens', (await px(320, 220))[0] < 110, J(await px(320, 220)));
    await openImage(b, { w: 200, h: 200, name: 'checks.png', draw: 'for (let y = 0; y < h; y += 4) for (let x2 = 0; x2 < w; x2 += 4) { x.fillStyle = ((x2 + y) / 4) % 2 ? "#202020" : "#e0e0e0"; x.fillRect(x2, y, 4, 4); }' });
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; true`);
    await snap('before');
    const sd0 = await b.ev(`__T.sd('before', 40, 90, 70, 110)`);
    await tone('Blur', 55, 100);
    await snap();
    const sd1 = await b.ev(`__T.sd('img', 40, 90, 70, 110)`);
    check('the blur brush softens detail', sd1 < sd0 * 0.6, `${sd0.toFixed(1)} → ${sd1.toFixed(1)}`);
    await tone('Sharpen', 145, 100);
    await snap();
    const sd2 = await b.ev(`__T.sd('img', 135, 92, 155, 108)`), sd2b = await b.ev(`__T.sd('before', 135, 92, 155, 108)`);
    check('the sharpen brush adds contrast', sd2 > sd2b * 1.02, `${sd2b.toFixed(1)} → ${sd2.toFixed(1)}`);
    check('every retouch is one history step', (await doc('D.layers[0].retouch.length')) === 2);
  }

  /* ---------------------------------------------------------------- gradient and paint bucket */
  if (want('fill')) {
    console.log('-- gradient and paint bucket');
    await openImage(b, { w: 400, h: 300, name: 'white.png', draw: 'x.fillStyle = "#ffffff"; x.fillRect(0, 0, w, h); x.fillStyle = "rgb(200,0,0)"; x.fillRect(250, 100, 100, 100);' });
    await key('g');
    check('G picks the gradient', await b.ev(`${E}.S.tool === 'fill' && ${E}.set().fill.mode === 'gradient'`));
    await b.ev(`${E}.set().brush.color = '#000000'; ${E}.set().fill.to = 'transparent'; ${E}.set().fill.kind = 'linear'; ${E}.set().fill.opacity = 1; true`);
    await dragDoc(0, 50, 200, 50);
    await snap();
    const g0 = await px(2, 20), g1 = await px(100, 20), g2 = await px(198, 20), g3 = await px(240, 20);
    check('a linear gradient runs dark to light along the drag', g0[0] < 20 && g1[0] > 100 && g1[0] < 160 && g2[0] > 235 && g3[0] > 250, J([g0, g1, g2, g3]));
    check('  on a new drawing layer', await doc(`D.layers.at(-1).type === 'draw' && D.layers.at(-1).strokes[0].tool === 'gradient'`));
    await undo();
    await snap();
    check('  undo removes it', (await px(2, 20))[0] > 250);
    // Radial, to a colour.
    await b.ev(`__T.click('.ed-image-segb', 'Radial')`);
    await b.ev(`${E}.set().fill.to = 'color'; ${E}.set().fill.c2 = '#0000ff'; true`);
    await dragDoc(100, 150, 180, 150);
    await snap();
    check('a radial gradient: start colour at the centre, end colour outside', near(await px(100, 150), [0, 0, 0], 8) && near(await px(20, 20), [0, 0, 255], 8), J([await px(100, 150), await px(20, 20)]));
    await undo();
    // Paint bucket fills the red square only.
    await key('k');
    check('K picks the paint bucket', await b.ev(`${E}.set().fill.mode === 'bucket'`));
    await b.ev(`${E}.set().brush.color = '#00c000'; ${E}.set().fill.tol = 20; true`);
    await clickDoc(300, 150);
    await idle();
    await snap();
    check('the bucket fills the clicked colour area', near(await px(300, 150), [0, 192, 0], 4) && near(await px(260, 110), [0, 192, 0], 4), J(await px(300, 150)));
    check('  and nothing else', near(await px(50, 50), [255, 255, 255], 2) && near(await px(245, 150), [255, 255, 255], 2));
    await undo();
    await snap();
    check('  undo removes the fill', near(await px(300, 150), [200, 0, 0], 3));
    // Bucket limited by a selection.
    await key('m');
    await dragDoc(0, 0, 300, 300);
    await key('k');
    await clickDoc(300, 150);
    await idle();
    await snap();
    check('with a selection the bucket stays inside it', near(await px(280, 150), [0, 192, 0], 4) && near(await px(320, 150), [200, 0, 0], 3), J([await px(280, 150), await px(320, 150)]));
  }

  /* ---------------------------------------------------------------- skew and perspective */
  if (want('transform')) {
    console.log('-- skew and perspective');
    await openImage(b, { w: 400, h: 300, name: 'bg.png', draw: 'x.fillStyle = "#ffffff"; x.fillRect(0, 0, w, h);' });
    const id = await b.ev(`__T.addShape({ x: 200, y: 150, w: 160, h: 100, color: '#000000' })`);
    await key('v');
    // ⌘-drag the top-right corner outward.
    await dragDoc(280, 100, 340, 40, { modifiers: META });
    const P = await doc(`D.layers.find((l) => l.id === ${J(id)}).persp`);
    check('⌘-dragging a corner distorts the layer (perspective)', Array.isArray(P) && P.length === 8 && Math.abs(P[2] - 60 / 160) < 0.05 && Math.abs(P[3] + 60 / 100) < 0.05, J(P));
    await snap();
    check('  the corner moves in the export', (await px(330, 50))[0] < 40 && (await px(130, 106))[0] < 40, J([await px(330, 50), await px(130, 106)]));
    check('  history says Distort layer', (await histLabel()) === 'Distort layer');
    await undo();
    check('  undo flattens it again', await doc(`!D.layers.find((l) => l.id === ${J(id)}).persp`));
    // ⌘-drag the top edge sideways: skew.
    await dragDoc(200, 100, 250, 100, { modifiers: META });
    const sk = await doc(`D.layers.find((l) => l.id === ${J(id)}).skx`);
    check('⌘-dragging the top edge skews', Math.abs(sk + 45) < 2, J(sk));
    await snap();
    check('  the export is skewed', (await px(155, 105))[0] > 200 && (await px(245, 105))[0] < 40 && (await px(165, 195))[0] < 40 && (await px(250, 195))[0] > 200, J([await px(155, 105), await px(245, 105), await px(165, 195), await px(250, 195)]));
    check('  the Skew field shows it', await b.ev(`__T.tab('Move & rotate') || true`) && Math.abs(Number(await b.ev(`[...document.querySelectorAll('.ed-image-mini')].find((m) => m.textContent.includes('Skew')).querySelector('input').value`)) - sk) < 0.2);
    check('  clicking the skewed shape still selects it', await (async () => { await b.ev(`${E}.S.sel = null; true`); await clickDoc(245, 110); return b.ev(`${E}.S.sel === ${J(id)}`); })());
    // The Distort toggle shows corner handles that move freely.
    await b.ev(`${E}.S.sel = ${J(id)}; ${E}.renderPanel(); true`);
    await b.ev(`document.querySelector('.ed-image-ib[aria-label="Distort: drag the corners freely"]').click()`);
    await sleep(80);
    await dragDoc(230, 200, 230, 235); // the bottom-right corner of the skewed box
    check('Distort mode: a plain corner drag moves just that corner', await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return Array.isArray(L.persp) && L.persp.some((v) => Math.abs(v) > 0.1); })()`), J(await doc(`D.layers.find((l) => l.id === ${J(id)}).persp`)));
    await btn('Reset distortion');
    check('Reset distortion clears skew and perspective', await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return !L.persp && !L.skx; })()`));
    await b.ev(`document.querySelector('.ed-image-ib[aria-label="Distort: drag the corners freely"]').click()`);
    // ⌘-drag the right edge down: vertical skew (the right side moves down 40 px, the left side up 40 px).
    await snap();
    await dragDoc(280, 150, 280, 190, { modifiers: META });
    const sv = await doc(`D.layers.find((l) => l.id === ${J(id)}).sky`);
    check('⌘-dragging the right edge skews vertically', Math.abs(sv - 26.57) < 1.5 && !(await doc(`D.layers.find((l) => l.id === ${J(id)}).skx`)), J(sv));
    check('  history says Skew layer', (await histLabel()) === 'Skew layer');
    await snap();
    const vs = [await px(270, 110), await px(270, 230), await px(130, 70), await px(130, 190)];
    check('  the export is skewed vertically', vs[0][0] > 200 && vs[1][0] < 40 && vs[2][0] < 40 && vs[3][0] > 200, J(vs));
    const field = (name) => `[...document.querySelectorAll('.ed-image-mini')].find((m) => m.textContent.trim().startsWith(${J(name)})).querySelector('input')`;
    await b.ev(`__T.tab('Move & rotate') || true`);
    check('  the Skew V field shows it', Math.abs(Number(await b.ev(`${field('Skew V')}.value`)) - sv) < 0.2);
    check('  clicking the skewed shape still selects it', await (async () => { await b.ev(`${E}.S.sel = null; true`); await clickDoc(270, 230); return b.ev(`${E}.S.sel === ${J(id)}`); })());
    // Both skews at once are capped so the shape never folds flat: with 26.57° vertical (tan 0.5), horizontal stops at atan(1.6) = 58°.
    await b.ev(`${E}.S.sel = ${J(id)}; ${E}.renderPanel(); true`);
    await b.ev(`__T.tab('Move & rotate') || true`);
    await b.ev(`(() => { const i = ${field('Skew H')}; i.value = '70'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(100);
    const both = await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return [L.skx, L.sky]; })()`);
    check('  typing 70° horizontal with a vertical skew is capped at 58° (the shape stays solid)', Math.abs(both[0] - 57.99) < 0.2 && Math.abs(both[1] - sv) < 0.01, J(both));
    await snap();
    const cxy = await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return [L.x, L.y]; })()`);
    check('  the doubly skewed layer still draws at its centre', (await px(Math.round(cxy[0]), Math.round(cxy[1])))[0] < 40, J(await px(Math.round(cxy[0]), Math.round(cxy[1]))));
    await undo();
    check('  undo takes the horizontal skew back off', !(await doc(`D.layers.find((l) => l.id === ${J(id)}).skx`)) && Math.abs((await doc(`D.layers.find((l) => l.id === ${J(id)}).sky`)) - sv) < 0.01);
    await b.ev(`${E}.S.sel = ${J(id)}; ${E}.renderPanel(); true`);
    await btn('Reset distortion');
    check('  Reset distortion clears the vertical skew too', await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return !L.sky && !L.skx; })()`));
  }

  /* ---------------------------------------------------------------- background removal */
  if (want('background')) {
    console.log('-- background removal');
    const PROD = 'x.fillStyle = "rgb(245,245,245)"; x.fillRect(0, 0, w, h); x.fillStyle = "rgb(30,120,200)"; x.beginPath(); x.arc(200, 150, 80, 0, 7); x.fill(); x.fillStyle = "rgb(250,250,250)"; x.fillRect(180, 130, 40, 40);';
    await openImage(b, { w: 400, h: 300, name: 'product.png', draw: PROD });
    await key('v');
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.renderPanel(); true`);
    await btn('Remove background');
    await idle();
    await sleep(150);
    await snap();
    check('Remove background hides the plain backdrop', (await px(10, 10))[3] === 0 && (await px(390, 290))[3] === 0, J(await px(10, 10)));
    check('  keeps the subject', near(await px(150, 150), [30, 120, 200], 3) && (await px(150, 150))[3] === 255);
    check('  and keeps light areas inside it that do not touch the edge', (await px(200, 150))[3] === 255, J(await px(200, 150)));
    check('  as a layer mask that can be painted', await doc(`Boolean(D.layers[0].lmask) && D.layers[0].lmask.ops.length === 1`));
    await undo();
    await snap();
    check('  undo brings the background back', (await px(10, 10))[3] === 255);
    // The select tool's Background button selects the same area.
    await key('m');
    await btn('Background');
    await idle();
    check('Select ▸ Background makes a colour-range selection', await doc(`D.selection && D.selection.ops[0].kind === 'mask'`));
    await b.key('Delete');
    await sleep(150);
    await snap();
    check('  deleting it removes the background too', (await px(10, 10))[3] === 0 && (await px(150, 150))[3] === 255, J([await px(10, 10), await px(150, 150), await histLabel(), await b.ev(`${E}.S.sel`), await doc('D.layers[0].mask')]));

    // Busy backgrounds: a graph cut (colour models + min cut) finds the subject. Fixtures are drawn here; the subject's
    // path is drawn again on its own as the ground truth, and the exported alpha is compared with it (IoU).
    const cut = async (name, w, hh, draw, shape, o = {}) => {
      await openImage(b, { w, h: hh, name, draw });
      await key('v');
      await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.renderPanel(); true`);
      const t1 = Date.now();
      await btn('Remove background');
      await sleep(30);
      await idle();
      const ms = Date.now() - t1;
      await snap();
      const score = await iou(shape);
      note(`${name}: IoU ${score}, ${ms} ms`);
      return { ms, score };
    };
    let r = await cut('busy.png', 400, 300, BUSY_BG + SUBJ_A_DRAW + NOISE(11, 24), SUBJ_A);
    check(`busy gradient + checker + dots: the subject's mask has IoU ≥ 0.9 (${r.score})`, r.score >= 0.9, J(r));
    check('  it is a layer mask with one cut operation', await doc(`(() => { const m = D.layers[0].lmask; return Boolean(m) && m.ops.length === 1 && m.ops[0].clip.ops[0].kind === 'mask' && Boolean(m.ops[0].cut); })()`), J(await doc('D.layers[0].lmask')));
    check('  the photo itself is untouched', await doc(`!(D.layers[0].mask || []).length`));
    check('  edges are soft (some alpha between 0 and 255)', await b.ev(`(() => { const d = __T.img.data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 10 && d[i] < 245) n++; return n > 50; })()`));
    await undo();
    await snap();
    check('  undo brings the busy background back', (await px(10, 10))[3] === 255 && (await doc('!D.layers[0].lmask || !D.layers[0].lmask.ops.length')));
    await redo();
    await snap();
    check('  redo removes it again', (await px(10, 10))[3] === 0 && (await iou(SUBJ_A)) >= 0.9);

    r = await cut('shared.png', 400, 300, SHARED_BG + SUBJ_B_DRAW + NOISE(5, 20), SUBJ_B);
    check(`subject colour also in the background: IoU ≥ 0.9 (${r.score})`, r.score >= 0.9, J(r));
    check('  a red disc of the background is removed', (await px(Math.round(400 * 0.9), Math.round(300 * 0.2)))[3] < 128, J(await px(360, 60)));
    // A box around the subject: everything outside it is background.
    await btn('Refine');
    check('Refine shows the refine bar', await b.ev(`!document.querySelector('.ed-image-cutbar').hidden`));
    await b.ev(`__T.click('.ed-image-cutbar .ed-image-segb', 'Box')`);
    await dragDoc(70, 20, 330, 285);
    await idle();
    await snap();
    const boxScore = await iou(SUBJ_B);
    check(`  a box around the subject re-runs the cut (IoU ${boxScore})`, boxScore >= 0.9 && (await doc(`Array.isArray(D.layers[0].lmask.ops[0].cut.rect)`)) && (await histLabel()) === 'Refine background: box', J([boxScore, await histLabel()]));
    await b.ev(`__T.click('.ed-image-cutbar .ed-image-b', 'Done')`);
    check('  Done closes the refine bar', await b.ev(`document.querySelector('.ed-image-cutbar').hidden && !${E}.S.cut`));

    // A part of the subject coloured like the background is missed; a Keep stroke over it brings it back.
    r = await cut('arm.png', 400, 300, ARM_BG + SUBJ_D_DRAW + NOISE(3, 16), SUBJ_D);
    check(`the automatic cut misses the background-coloured arm (IoU ${r.score} < 0.9)`, r.score < 0.9 && (await px(300, 150))[3] < 128, J([r, await px(300, 150)]));
    await btn('Refine');
    await b.ev(`__T.click('.ed-image-cutbar .ed-image-segb', 'Keep')`);
    await b.ev(`${E}.set().cut.size = 24; true`);
    await dragDoc(215, 150, 345, 150, {}, 16);
    await idle();
    await snap();
    const armScore = await iou(SUBJ_D);
    check(`  a Keep stroke along it fixes the arm (IoU ${armScore} ≥ 0.9)`, armScore >= 0.9 && (await px(300, 150))[3] === 255 && (await px(352, 142))[3] > 200, J([armScore, await px(300, 150), await px(352, 142)]));
    check('  as one history step', (await histLabel()) === 'Refine background: keep' && (await doc('D.layers[0].lmask.ops.length')) === 1);
    await undo();
    await snap();
    check('  undo puts the arm back to removed', (await px(300, 150))[3] < 128);
    await redo();
    await snap();
    check('  redo keeps it', (await px(300, 150))[3] === 255);
    await b.ev(`__T.click('.ed-image-cutbar .ed-image-segb', 'Remove')`);
    await dragDoc(120, 70, 160, 70, {}, 8);
    await idle();
    await snap();
    check('  a Remove stroke takes part of the subject away', (await px(140, 70))[3] < 64 && (await px(120, 150))[3] === 255, J([await px(140, 70), await px(120, 150)]));
    await b.ev(`__T.click('.ed-image-cutbar .ed-image-b', 'Done')`);

    // A portrait: the subject runs off the bottom edge, which must not be cut away with the border.
    r = await cut('portrait.png', 400, 300, BUSY_BG + SUBJ_E_DRAW + NOISE(9, 20), SUBJ_E);
    check(`a subject that runs off the bottom edge keeps it (IoU ${r.score})`, r.score >= 0.9 && (await px(200, 299))[3] === 255 && (await px(10, 299))[3] === 0, J([r, await px(200, 299), await px(10, 299)]));

    // A 2000 × 1500 photo of the busy fixture: the cut stays quick, and Cancel stops it.
    r = await cut('busy-big.png', 2000, 1500, BUSY_BG + SUBJ_A_DRAW + NOISE(11, 24), SUBJ_A);
    check(`2000 × 1500 busy photo: IoU ≥ 0.9 (${r.score}) in under 4 s (${r.ms} ms)`, r.score >= 0.9 && r.ms < 4000, J(r));
    await undo();
    await btn('Remove background');
    await sleep(60);
    const cancelled = await b.ev(`__T.click('.ed-image-busy .ed-image-b', 'Cancel')`);
    await idle();
    check('  Cancel stops a running cut and changes nothing', cancelled && (await doc('!D.layers[0].lmask || !D.layers[0].lmask.ops.length')) && (await histLabel()) !== 'Remove background', J([cancelled, await histLabel()]));
  }

  /* ---------------------------------------------------------------- session restore */
  if (want('restore')) {
    console.log('-- session restore');
    await openImage(b, { w: 300, h: 200, name: 'restore.png', draw: RED });
    await key('w');
    await clickDoc(60, 100);
    await idle();
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; true`);
    await b.ev(`__T.tab('Layers')`); await sleep(100);
    await btn('From selection');
    await sleep(200);
    await snap('before');
    const spots = [[10, 10], [60, 100], [150, 30], [250, 150], [290, 190]];
    const pick = async () => { const out = []; for (const [x, y] of spots) out.push(await px(x, y, 'before')); return out; };
    const before = await pick();
    await sleep(900); // the session saves 0.5 s after an edit
    await mountEditor(b);
    await installLib(b);
    await b.until(`${E}.S.doc && ${E}.S.doc.name === 'restore.png' && !document.querySelector('.ed-image.is-busy')`, 20000);
    const refs = await evj(`[...${E}.srcRefs()]`);
    check('a restored session reloads mask sources too', refs.length === 2 && (await b.ev(`${J(refs)}.every((id) => ${E}.sources.has(id))`)), J(refs));
    await snap('before');
    const after = await pick();
    check('  and renders the same picture', after.every((p, i) => near(p, before[i], 2, 4)), J([before, after]));
    check('  the masked half is transparent, the rest shows', before[1][3] === 255 && before[3][3] === 0, J(before));
  }

  /* ---------------------------------------------------------------- hostile files */
  if (want('hostile')) {
    console.log('-- hostile files');
    // Close the open image (closing it when asked), so the files below land on the empty screen.
    const hadDoc = await b.ev(`Boolean(${E}.S.doc)`);
    await b.ev(`document.querySelector('.ed-image-newb').click()`); await sleep(150);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(300);
    check(`New closes the image${hadDoc ? '' : ' (none was open)'}`, await b.ev(`!${E}.S.doc`));
    const before = b.errors.length;
    // A PNG whose header claims 30000 × 30000.
    await b.ev(`(async () => {
      const crc = (bytes) => { let c = -1; for (const v of bytes) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return (c ^ -1) >>> 0; };
      const be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
      const chunk = (type, data) => { const t = [...type].map((ch) => ch.charCodeAt(0)); return [...be(data.length), ...t, ...data, ...be(crc([...t, ...data]))]; };
      const ihdr = [...be(30000), ...be(30000), 8, 6, 0, 0, 0];
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', ihdr), ...chunk('IDAT', [120, 156, 3, 0, 0, 0, 0, 1]), ...chunk('IEND', [])]);
      __T.open(new File([bytes], 'huge.png', { type: 'image/png' }));
      return true;
    })()`);
    await b.until(`!document.querySelector('.ed-image-err').hidden`, 20000);
    const msg = await b.ev(`document.querySelector('.ed-image-err').textContent`);
    check('a 30000 × 30000 header is refused before decoding, with a plain message', /30000 × 30000/.test(msg) && /smaller/i.test(msg), msg);
    check('  no document was opened', await b.ev(`!${E}.S.doc`));
    // Random bytes called .png.
    await b.ev(`(async () => { const a = new Uint8Array(4096); let s = 99; for (let i = 0; i < a.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; a[i] = s >> 16; } __T.open(new File([a], 'broken.png', { type: 'image/png' })); return true; })()`);
    await b.until(`/broken|could not|not|unsupported|read/i.test(document.querySelector('.ed-image-err').textContent) && !document.querySelector('.ed-image.is-busy')`, 30000);
    await sleep(300);
    const msg2 = await b.ev(`document.querySelector('.ed-image-err').textContent`);
    check('a corrupt file fails cleanly with a message', !(await b.ev(`${E}.S.doc`)) && msg2.length > 5 && msg2 !== msg, msg2);
    // As a layer on an open document: a toast, and the document is unchanged.
    await openImage(b, { w: 200, h: 100, name: 'ok.png' });
    const n0 = await b.ev(`window.__toasts.length`);
    await b.ev(`(async () => { const a = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 255, 255, 255, 255, 255, 255, 255, 255, 8, 6, 0, 0, 0]); __T.drop(new File([a], 'bad-layer.png', { type: 'image/png' })); return true; })()`);
    await b.until(`window.__toasts.length > ${n0} && !document.querySelector('.ed-image.is-busy')`, 20000);
    check('a bad file dropped as a layer gives a toast and changes nothing', (await doc('D.layers.length')) === 1 && (await b.ev(`window.__toasts.at(-1)`)).length > 5, await b.ev(`window.__toasts.at(-1)`));
    check('  no console errors from the hostile files', b.errors.length === before, b.errors.slice(before).join('\n'));
  }

  t.check(`desktop sections finish in time (${Math.round((Date.now() - t0) / 1000)} s)`, Date.now() - t0 < 240000);

  /* ---------------------------------------------------------------- phone */
  if (want('phone')) {
    console.log('-- phone (390 × 844, touch)');
    const errs = b.errors.splice(0);
    if (errs.length) { check('desktop: no console errors', false, errs.join('\n')); }
    b.close();
    b = await launch({ width: 390, height: 844, mobile: true, scheme: 'light', profile: mkProfile('phone') });
    await start(b);
    // The dev mount sits at z-index 9999, above the frame's menus (1200, on <body>); the real shell mount has no z-index.
    await b.ev(`document.getElementById('edhost').style.zIndex = '1000'`);
    await openImage(b, { w: 400, h: 300, name: 'phone.png', draw: RED });
    const sheet = async (open) => {
      const cur = await b.ev(`document.querySelector('.ed-image').classList.contains('is-sheet')`);
      if (cur !== open) { await b.ev(`document.querySelector('.ed-image-tab[aria-selected="true"]').click()`); await sleep(200); }
    };
    const tool = async (label) => {
      const vis = await b.ev(`(() => { const e = document.querySelector('.ed-image-tool[aria-label^=${J(label)}]'); if (!e) return null; const r = e.getBoundingClientRect(); return e.hidden || !r.width ? null : [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (vis) { await b.tap(vis[0], vis[1]); await sleep(150); return true; }
      const more = await b.ev(`(() => { const e = document.querySelector('.ed-image-tools .ed-fr-tmore'); if (!e || e.hidden) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (!more) return false;
      await b.tap(more[0], more[1]); await sleep(200);
      const it = await b.ev(`(() => { const e = [...document.querySelectorAll('.ed-fr-mi')].find((m) => m.textContent.trim().startsWith(${J(label)})); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (!it) { note(`no menu item for ${label}; more at ${J(more)}; menu: ${await b.ev(`[...document.querySelectorAll('.ed-fr-mi')].map((m) => m.textContent.trim()).join('|')`)}`); return false; }
      await b.tap(it[0], it[1]); await sleep(150);
      return true;
    };
    check('the select tool is reachable by touch', await tool('Select') && (await b.ev(`${E}.S.tool === 'select'`)));
    const [a1, a2] = await scr(40, 40), [c1, c2] = await scr(160, 160);
    await b.touchDrag(a1, a2, c1, c2);
    await sleep(150);
    check('a finger drag makes a selection', await doc(`D.selection && D.selection.ops.length === 1`));
    const tapBtn = async (text) => {
      const r = await b.ev(`(() => { const e = [...document.querySelectorAll('.ed-image-b')].find((x) => x.textContent.trim() === ${J(text)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width, r.height]; })()`);
      if (!r) return null;
      await b.tap(r[0], r[1]); await sleep(150);
      return r;
    };
    await sheet(true); // the panel buttons live in the bottom sheet
    const inv = await tapBtn('Invert');
    check('the Invert button is a 40 px or larger touch target and works', inv && inv[3] >= 40 && (await doc('D.selection.inv === true')), J(inv));
    await tapBtn('Deselect');
    check('  Deselect clears it', await doc('D.selection == null'));
    const over = await b.ev(`document.querySelector('.ed-image-panel').scrollWidth - document.querySelector('.ed-image-panel').clientWidth`);
    check('the select panel fits the phone width', over <= 1, String(over));
    // Retouch: Set source by tap, then paint with a finger.
    await sheet(false);
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; true`);
    const okR = await tool('Retouch');
    check('the retouch tool is reachable by touch', okR && (await b.ev(`${E}.S.tool === 'retouch'`)), J([okR, await b.ev(`${E}.S.tool`), await b.ev(`[...document.querySelectorAll('.ed-fr-mi')].length`), await b.ev(`document.querySelector('.ed-image').className`)]));
    await sheet(true);
    await b.ev(`__T.click('.ed-image-rgrid .ed-image-segb', 'Clone')`); await sleep(100);
    const sb = await tapBtn('Set source');
    check('Set source is offered for touch', Boolean(sb) && sb[3] >= 40 && (await b.ev(`${E}.S.pickSrc === true`)), J(sb));
    await sheet(false);
    const [s1, s2] = await scr(100, 150);
    await b.tap(s1, s2); await sleep(150);
    check('  a tap sets the source', await b.ev(`Array.isArray(${E}.S.cloneSrc) && !${E}.S.pickSrc`));
    await b.ev(`Object.assign(${E}.set().retouch, { size: 30, hard: 1, amt: 1 }); true`);
    const [d1, d2] = await scr(280, 60), [e1, e2] = await scr(320, 60);
    await b.touchDrag(d1, d2, e1, e2, 6);
    await sleep(200);
    await snap();
    check('  a finger stroke clones red onto the blue half', near(await px(300, 60), [220, 30, 30], 12), J(await px(300, 60)));
    // Mask editing bar on the phone.
    await b.ev(`__T.tab('Layers')`); await sleep(150);
    await sheet(true);
    const am = await tapBtn('Add mask');
    check('Add mask is a touch-sized button in the Layers sheet', am && am[3] >= 40 && (await b.ev(`${E}.S.maskEdit === ${E}.S.doc.layers[0].id`)), J(am));
    await sheet(false);
    const bar = await b.ev(`__T.rect('.ed-image-maskbar')`);
    check('the mask bar shows on the phone and fits', bar && bar.w > 0 && bar.x >= 0 && bar.x + bar.w <= 390, J(bar));
    const done = await b.ev(`(() => { const e = document.querySelector('.ed-image-maskbar .ed-image-b'); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.height]; })()`);
    await b.tap(done[0], done[1]); await sleep(150);
    check('  its Done button ends mask editing', await b.ev(`${E}.S.maskEdit === null`));
    // Remove background and refine it with a finger.
    await openImage(b, { w: 400, h: 300, name: 'arm-phone.png', draw: ARM_BG + SUBJ_D_DRAW + NOISE(3, 16) });
    await key('v');
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.renderPanel(); true`); await sleep(150);
    await sheet(true);
    const sum = await b.ev(`(() => { const e = [...document.querySelectorAll('.ed-image-sec > summary')].find((x) => x.textContent.trim() === 'Remove background'); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    if (sum) { await b.tap(sum[0], sum[1]); await sleep(150); }
    const rb = await tapBtn('Remove background');
    await idle();
    check('Remove background is a touch-sized button on the phone and works', rb && rb[3] >= 40 && (await doc('Boolean(D.layers[0].lmask && D.layers[0].lmask.ops[0].cut)')), J(rb));
    const rf = await tapBtn('Refine');
    const cb = await b.ev(`__T.rect('.ed-image-cutbar')`);
    check('  Refine is touch-sized, closes the sheet and shows the refine bar over the photo', rf && rf[3] >= 40 && (await b.ev(`${E}.S.cut === ${E}.S.doc.layers[0].id && !document.querySelector('.ed-image').classList.contains('is-sheet')`)) && cb && cb.w > 0 && cb.x >= 0 && cb.x + cb.w <= 390, J([rf, cb]));
    const segH = await b.ev(`Math.min(...[...document.querySelectorAll('.ed-image-cutbar .ed-image-segb, .ed-image-cutbar .ed-image-b')].map((e) => e.getBoundingClientRect().height))`);
    check('  its buttons are touch-sized', segH >= 40, String(segH));
    await sheet(true);
    check('  the sheet offers Keep, Remove and Box too', await b.ev(`[...document.querySelectorAll('.ed-image-panel .ed-image-segb')].filter((e) => ['Keep', 'Remove', 'Box'].includes(e.textContent.trim()) && e.getBoundingClientRect().width > 0).length === 3`));
    const overR = await b.ev(`document.querySelector('.ed-image-panel').scrollWidth - document.querySelector('.ed-image-panel').clientWidth`);
    check('  the refine controls fit the phone width', overR <= 1, String(overR));
    await sheet(false);
    await b.ev(`${E}.set().cut.size = 24; true`);
    const [k1, k2] = await scr(215, 150), [k3, k4] = await scr(345, 150);
    await b.touchDrag(k1, k2, k3, k4, 12);
    await sleep(100);
    await idle();
    await snap();
    check('  a finger Keep stroke brings back the missed arm', (await px(300, 150))[3] === 255 && (await histLabel()) === 'Refine background: keep', J([await px(300, 150), await histLabel()]));
  }
} catch (err) {
  check('the run finished without an exception', false, err && err.stack ? err.stack : String(err));
} finally {
  t.check(`whole run under 5 minutes (${Math.round((Date.now() - t0) / 1000)} s)`, Date.now() - t0 < 300000);
  process.on('exit', cleanup);
  t.finish(b);
}
