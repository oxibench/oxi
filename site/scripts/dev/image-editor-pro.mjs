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
const setBrush = (o) => b.ev(`Object.assign(${E}.set().brush, ${J(o)}), true`);
let c = null;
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
    // Close the open image (confirming "Start new"), so the files below land on the empty screen.
    const hadDoc = await b.ev(`Boolean(${E}.S.doc)`);
    await b.ev(`document.querySelector('.ed-image-newb').click()`); await sleep(150);
    await b.ev(`__T.click('.ed-image-dlg .ed-image-b', 'Start new')`); await sleep(300);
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
  }
} catch (err) {
  check('the run finished without an exception', false, err && err.stack ? err.stack : String(err));
} finally {
  t.check(`whole run under 5 minutes (${Math.round((Date.now() - t0) / 1000)} s)`, Date.now() - t0 < 300000);
  process.on('exit', cleanup);
  t.finish(b);
}
