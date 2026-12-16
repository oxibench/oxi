// Touch checks for the image editor: a 390 × 844 phone with touch emulation (CDP Input.dispatchTouchEvent).
// Pinch zoom, two-finger pan, one-finger move, transform handles (hit area), brush strokes, double-tap text, no page scroll or zoom, 40 px targets.
//   BASE=http://localhost:8110/ node site/scripts/dev/image-editor-touch.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, makeRunner, openImage, sleep, start } from './image-editor-lib.mjs';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-touch-'));
const b = await launch({ width: 390, height: 844, mobile: true, scheme: 'dark', profile });
const t = makeRunner('touch');
const { check, note } = t;
const J = (s) => JSON.stringify(s);
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify(${expr})`));
const V = () => evj(`({ z: ${E}.V.z, x: ${E}.V.x, y: ${E}.V.y })`);

try {
  await start(b);
  check('the emulated phone reports a coarse pointer and touch points', await b.ev(`matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0`));
  await openImage(b, { w: 1200, h: 800, name: 'phone.png', draw: 'x.fillStyle = "rgb(190,60,50)"; x.fillRect(0, 0, w / 2, h); x.fillStyle = "rgb(40,80,190)"; x.fillRect(w / 2, 0, w / 2, h); x.fillStyle = "#fff"; for (let i = 0; i < 12; i++) x.fillRect(i * 100, 0, 3, h);' });
  const cv = await b.ev(`__T.rect('.ed-image-canvas')`);
  note(`stage ${Math.round(cv.w)} × ${Math.round(cv.h)} at (${Math.round(cv.x)}, ${Math.round(cv.y)})`);
  const cx = cv.x + cv.w / 2, cy = cv.y + cv.h / 2;
  const page0 = await evj(`({ sy: document.scrollingElement.scrollTop, sx: document.scrollingElement.scrollLeft, vv: visualViewport.scale, sh: document.scrollingElement.scrollHeight, ih: innerHeight })`);
  check('the page has not been scrolled or zoomed by the editor', page0.sy === 0 && page0.sx === 0 && page0.vv === 1, J(page0));

  /* -------------------------------------------------- pinch zoom */
  let v0 = await V();
  const midDoc = async (px, py) => evj(`(() => { const [x, y] = ${E}.toD(${px} - ${cv.x}, ${py} - ${cv.y}); return [x, y]; })()`);
  const before = await midDoc(cx, cy);
  await b.twoFinger([cx - 40, cy], [cx + 40, cy], [cx - 100, cy], [cx + 100, cy], 14);
  await sleep(150);
  let v1 = await V();
  check(`pinching out (80 → 200 px apart) zooms by 2.5×: ${v0.z.toFixed(3)} → ${v1.z.toFixed(3)}`, Math.abs(v1.z / v0.z - 2.5) < 0.1, J({ v0, v1 }));
  const after = await midDoc(cx, cy);
  check('  the picture point between the fingers stays between them (within 2 px)', Math.hypot((after[0] - before[0]) * v1.z, (after[1] - before[1]) * v1.z) < 2, J({ before, after }));
  check('  the zoom label follows', (await b.ev(`document.querySelector('.ed-image-zoomlbl').textContent`)) === `${Math.round(v1.z * 100)}%`);
  v0 = v1;
  await b.twoFinger([cx - 100, cy], [cx + 100, cy], [cx - 25, cy], [cx + 25, cy], 14);
  await sleep(150);
  v1 = await V();
  check(`pinching in (200 → 50 px) zooms by 0.25×: ${v0.z.toFixed(3)} → ${v1.z.toFixed(3)}`, Math.abs(v1.z / v0.z - 0.25) < 0.02, J({ v0, v1 }));
  const pg = await evj(`({ vv: visualViewport.scale, sy: document.scrollingElement.scrollTop, sx: document.scrollingElement.scrollLeft })`);
  check('the browser page did not zoom or scroll during the pinches (visualViewport.scale 1, scroll 0)', pg.vv === 1 && pg.sy === 0 && pg.sx === 0, J(pg));

  /* -------------------------------------------------- two-finger pan */
  await b.ev(`${E}.fitView()`); await sleep(100);
  await b.twoFinger([cx - 30, cy], [cx + 30, cy], [cx - 30, cy], [cx + 30, cy], 2); // settle (no movement)
  await b.ev(`${E}.zoomTo ? 0 : 0`);
  // zoom in first so panning is visible
  await b.twoFinger([cx - 30, cy], [cx + 30, cy], [cx - 60, cy], [cx + 60, cy], 8); await sleep(100);
  v0 = await V();
  await b.twoFinger([cx - 50, cy], [cx + 50, cy], [cx - 50 + 70, cy + 45], [cx + 50 + 70, cy + 45], 12);
  await sleep(150);
  v1 = await V();
  check(`two fingers moving together pan the picture by (+70, +45): moved (${(v1.x - v0.x).toFixed(1)}, ${(v1.y - v0.y).toFixed(1)})`, Math.abs(v1.x - v0.x - 70) < 2 && Math.abs(v1.y - v0.y - 45) < 2, J({ v0, v1 }));
  check('  without changing the zoom', Math.abs(v1.z - v0.z) / v0.z < 0.002, J({ v0, v1 }));

  /* -------------------------------------------------- one finger: layer move, empty space, selection */
  await b.ev(`${E}.fitView()`); await sleep(150);
  const shapeId = await b.ev(`__T.addShape({ x: 400, y: 300, w: 300, h: 200 })`);
  await sleep(150);
  const sp = async (dx, dy) => b.ev(`__T.screen(${dx}, ${dy})`);
  const [sx0, sy0] = await sp(400, 300);
  v0 = await V();
  const L0 = await evj(`__T.layer(${J(shapeId)})`);
  await b.touchDrag(sx0, sy0, sx0 + 37, sy0 + 23, 10);
  await sleep(200);
  let L1 = await evj(`__T.layer(${J(shapeId)})`);
  const exX = L0.x + 37 / v0.z, exY = L0.y + 23 / v0.z, tolMove = 6 / v0.z + 1.5;
  check(`one finger drags a layer: moved (${(L1.x - L0.x).toFixed(1)}, ${(L1.y - L0.y).toFixed(1)}) doc px for a (37, 23) screen drag at ${v0.z.toFixed(2)}×`, Math.abs(L1.x - exX) <= tolMove && Math.abs(L1.y - exY) <= tolMove, J({ L0, L1, exX, exY }));
  check('  it is one undo step', await b.ev(`${E}.S.hist[${E}.S.hi].label === 'Move layer'`));
  const vAfterMove = await V();
  check('  and the view did not pan', Math.abs(vAfterMove.x - v0.x) < 0.5 && Math.abs(vAfterMove.y - v0.y) < 0.5);
  // One finger on empty canvas (outside the picture) deselects and does not pan.
  await b.touchDrag(cv.x + 12, cv.y + 12, cv.x + 60, cv.y + 80, 8); await sleep(150);
  const vEmpty = await V();
  check('one finger dragging over empty space neither pans nor moves anything', Math.abs(vEmpty.x - v0.x) < 0.5 && J(await evj(`__T.layer(${J(shapeId)})`)) === J(L1));
  check('  and deselects the layer', await b.ev(`${E}.S.sel === null`));
  // A tap selects.
  const [tx, ty] = await sp(L1.x, L1.y);
  await b.tap(tx, ty); await sleep(150);
  check('tapping a layer selects it', await b.ev(`${E}.S.sel === ${J(shapeId)}`));
  // A second finger during a drag cancels the move: the layer snaps back and the pinch takes over.
  const Lb = await evj(`__T.layer(${J(shapeId)})`);
  await b.touch('touchStart', [[tx, ty]]);
  for (let i = 1; i <= 6; i++) { await b.touch('touchMove', [[tx + i * 6, ty + i * 4]]); await sleep(16); }
  const moving = await evj(`__T.layer(${J(shapeId)})`);
  await b.touch('touchStart', [[tx + 36, ty + 24], [tx - 80, ty + 100]]);
  await sleep(80);
  const restored = await evj(`__T.layer(${J(shapeId)})`);
  await b.touch('touchEnd'); await sleep(150);
  check('putting a second finger down mid-drag cancels the move and restores the layer', moving.x > Lb.x + 5 && Math.abs(restored.x - Lb.x) < 0.01 && Math.abs(restored.y - Lb.y) < 0.01, J({ Lb, moving, restored }));
  await b.ev(`${E}.fitView()`); await sleep(150);

  /* -------------------------------------------------- transform handles */
  const Ls = await evj(`__T.layer(${J(shapeId)})`);
  await b.ev(`${E}.S.sel = ${J(shapeId)}; ${E}.fitView()`); await sleep(150);
  v0 = await V();
  const corner = async (hx, hy) => sp(Ls.x + hx * Ls.w / 2, Ls.y + hy * Ls.h / 2);
  // 40 px hit area = within 20 px of the handle's centre. Touch 19 px away diagonally-outside the bottom-right corner.
  const [brx, bry] = await corner(1, 1);
  const off = 19 / Math.SQRT2;
  const w0 = Ls.w;
  await b.touchDrag(brx + off, bry + off, brx + off + 40, bry + off + 25, 10); await sleep(200);
  let Lh = await evj(`__T.layer(${J(shapeId)})`);
  check(`a touch 19 px from a corner handle grabs it (40 px hit area): width ${w0} → ${Lh.w.toFixed(0)}`, Lh.w > w0 + 20 / v0.z, J({ Ls, Lh }));
  await b.ev(`${E}.undo()`); await sleep(150);
  // Edge handle (right middle) and rotation handle.
  const [rx, ry] = await sp(Ls.x + Ls.w / 2, Ls.y);
  await b.touchDrag(rx + 12, ry, rx + 12 + 45, ry, 8); await sleep(200);
  Lh = await evj(`__T.layer(${J(shapeId)})`);
  check(`an edge handle stretches the layer horizontally only: ${Ls.w} × ${Ls.h} → ${Lh.w.toFixed(0)} × ${Lh.h.toFixed(0)}`, Lh.w > Ls.w + 20 / v0.z && Math.abs(Lh.h - Ls.h) < 1, J(Lh));
  await b.ev(`${E}.undo()`); await sleep(150);
  const rotHandle = await evj(`(() => { const L = ${E}.S.doc.layers.find((l) => l.id === ${J(shapeId)}); return ${E}.toS(L.x, L.y - L.h / 2 - 26 / ${E}.V.z); })()`);
  const [rotx, roty] = [cv.x + rotHandle[0], cv.y + rotHandle[1]];
  const [ccx, ccy] = await sp(Ls.x, Ls.y);
  // swing the handle a quarter turn clockwise around the centre
  const rad = Math.hypot(rotx - ccx, roty - ccy);
  await b.touch('touchStart', [[rotx + 14, roty]]);
  for (let i = 1; i <= 12; i++) { const a = (i / 12) * (Math.PI / 2); await b.touch('touchMove', [[ccx + rad * Math.sin(a) + 14 * Math.cos(a), ccy - rad * Math.cos(a) + 14 * Math.sin(a)]]); await sleep(16); }
  await b.touch('touchEnd'); await sleep(200);
  Lh = await evj(`__T.layer(${J(shapeId)})`);
  check(`the rotation handle turns the layer by a quarter turn: ${Lh.rot.toFixed(1)}°`, Math.abs(Lh.rot - 90) < 6, J(Lh));
  await b.ev(`${E}.undo()`); await sleep(150);

  /* -------------------------------------------------- brush by touch */
  await b.ev(`${E}.setTool('brush'); ${E}.S.sel = null`); await sleep(150);
  const n0 = await b.ev(`${E}.S.doc.layers.length`);
  const stroke = [];
  for (let i = 0; i <= 20; i++) stroke.push(await sp(100 + i * 40, 600 + 80 * Math.sin(i / 3)));
  await b.touch('touchStart', [stroke[0]]);
  for (const p of stroke.slice(1)) { await b.touch('touchMove', [p]); await sleep(10); }
  await b.touch('touchEnd'); await sleep(250);
  const dr = await evj(`(() => { const D = ${E}.S.doc; const L = D.layers[D.layers.length - 1]; return { n: D.layers.length, type: L.type, strokes: L.strokes && L.strokes.length, pts: L.strokes && L.strokes[0] ? L.strokes[0].pts.length / 2 : 0 }; })()`);
  check(`a finger draws a brush stroke on a new drawing layer (${dr.pts} points)`, dr.n === n0 + 1 && dr.type === 'draw' && dr.strokes === 1 && dr.pts >= 15, J(dr));
  await b.ev(`__T.snap({}, 'img')`);
  const ink = await evj(`(() => { let n = 0; for (let x = 120; x < 880; x += 10) { const y = Math.round(600 + 80 * Math.sin(((x - 100) / 40) / 3)); const p = __T.at(x, y); if (p[0] > 200 && p[1] < 130 && p[2] < 100) n++; } return n; })()`);
  check('  and the exported picture carries the ink along the path', ink >= 55, `${ink} of 77 samples`);
  // A second finger landing mid-stroke abandons it without leaving a stroke behind.
  await b.ev(`${E}.undo()`); await sleep(150);
  const n1 = await b.ev(`${E}.S.doc.layers.length`);
  const [s0x, s0y] = await sp(300, 200);
  await b.touch('touchStart', [[s0x, s0y]]);
  for (let i = 1; i <= 5; i++) { await b.touch('touchMove', [[s0x + i * 8, s0y + i * 3]]); await sleep(16); }
  await b.touch('touchStart', [[s0x + 40, s0y + 15], [s0x - 90, s0y + 120]]);
  await sleep(80); await b.touch('touchEnd'); await sleep(200);
  check('a second finger during a stroke cancels it (no stray drawing layer)', (await b.ev(`${E}.S.doc.layers.length`)) === n1 && await b.ev(`!${E}.S.live`), `${await b.ev(`${E}.S.doc.layers.length`)} vs ${n1}`);

  /* -------------------------------------------------- text by touch: tap to add, double-tap to edit */
  await b.ev(`${E}.setTool('text')`); await sleep(100);
  const [txx, txy] = await sp(400, 150);
  await b.tap(txx, txy); await sleep(300);
  await b.type('Tap me'); await sleep(100); await b.key('Escape'); await sleep(250);
  const txt = await evj(`(() => { const L = ${E}.S.doc.layers.find((l) => l.type === 'text'); return L && { id: L.id, t: L.text, x: L.x, y: L.y }; })()`);
  check('tapping with the text tool adds a text layer and the on-screen keyboard text goes in', txt && txt.t === 'Tap me', J(txt));
  await b.ev(`${E}.setTool('move'); ${E}.S.sel = null`); await sleep(150);
  const [dtx, dty] = await sp(txt.x, txt.y);
  await b.tap(dtx, dty); await sleep(120);
  check('one tap on the text layer only selects it', await b.ev(`${E}.S.sel === ${J(txt.id)} && !${E}.S.editing`));
  await b.tap(dtx, dty); await sleep(250);
  check('a second quick tap (double-tap) on a text layer starts editing it', await b.ev(`${E}.S.editing === ${J(txt.id)}`));
  await b.key('Escape'); await sleep(150);

  /* -------------------------------------------------- touch-action and page scroll */
  const ta = await evj(`({ canvas: getComputedStyle(document.querySelector('.ed-image-canvas')).touchAction, root: getComputedStyle(document.querySelector('.ed-image')).touchAction, top: getComputedStyle(document.querySelector('.ed-image-top')).touchAction, tools: getComputedStyle(document.querySelector('.ed-image-tools')).touchAction })`);
  check('the canvas has touch-action: none (the editor gets every gesture)', ta.canvas === 'none', J(ta));
  check('the rest of the editor keeps the browser from page-zooming (touch-action excludes pinch-zoom)', !/auto|manipulation|pinch-zoom/.test(ta.root) && ta.root !== '', J(ta));
  // A swipe and a pinch on the bars must not scroll or zoom the page either.
  await b.touchDrag(cx, cv.y - 20, cx, cv.y + 200, 8);
  await b.twoFinger([cx - 20, cv.y - 24], [cx + 20, cv.y - 24], [cx - 80, cv.y - 24], [cx + 80, cv.y - 24], 8);
  await sleep(200);
  const pg2 = await evj(`({ vv: visualViewport.scale, sy: document.scrollingElement.scrollTop, sx: document.scrollingElement.scrollLeft })`);
  check('swipes and pinches on the top bar do not scroll or zoom the page', pg2.vv === 1 && pg2.sy === 0 && pg2.sx === 0, J(pg2));

  /* -------------------------------------------------- touch targets */
  await b.ev(`${E}.setTool('move')`);
  const small = async (label) => {
    const list = await evj(`(() => [...document.querySelectorAll('.ed-image button, .ed-image input:not([type=file]), .ed-image select, .ed-image summary, .ed-image [role=button]')].filter((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.disabled && e.closest('[hidden]') === null && !e.closest('.ed-image-menu') ; }).map((e) => { const r = e.getBoundingClientRect(); const lab = e.closest('label'); const lr = lab ? lab.getBoundingClientRect() : r; return { c: (e.className && e.className.baseVal === undefined ? e.className : '').split(' ')[0] || e.tagName, w: Math.round(Math.max(r.width, lab && e.type === 'checkbox' ? lr.width : 0)), h: Math.round(Math.max(r.height, lab && e.type === 'checkbox' ? lr.height : 0)), t: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24) }; }).filter((e) => e.w < 40 || e.h < 40))()`);
    const byClass = {};
    for (const e of list) (byClass[e.c] = byClass[e.c] || []).push(`${e.w}×${e.h} ${e.t}`);
    check(`${label}: every control is at least 40 × 40 px`, list.length === 0, J(Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, v.slice(0, 2)]))));
  };
  await small('top bar and tool strip');
  for (const tab of ['Move', 'Adjust', 'Filters', 'Layers']) {
    await b.ev(`(() => { const t = [...document.querySelectorAll('.ed-image-tab')].find((x) => /${tab}|Move/.test(x.textContent.trim()) && ${J(tab)} === 'Move' ? true : x.textContent.trim() === ${J(tab)}); if (t) t.click(); })()`);
    await sleep(350);
    if (tab === 'Move') await b.ev(`${E}.S.sel = ${E}.S.doc.layers[${E}.S.doc.layers.length - 1].id; ${E}.renderPanel()`);
    await small(`${tab} panel`);
  }
} catch (e) {
  check('no exception in the test', false, e.stack || String(e));
}
t.finish(b);
