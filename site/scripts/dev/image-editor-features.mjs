// Feature checks for the image editor that the main e2e does not drive (headless Chrome, desktop viewport):
//   eyedropper, curves, redact, canvas size and resize, merge down and flatten, blend modes, clipboard.
//   PORT=8110 node site/scripts/serve.mjs &   BASE=http://localhost:8110/ node site/scripts/dev/image-editor-features.mjs [section...]
// Sections: eyedropper curves redact canvas merge blend clipboard. No argument runs all of them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, makeRunner, near, openImage, addImageLayer, sleep, start } from './image-editor-lib.mjs';

const only = process.argv.slice(2);
const want = (s) => !only.length || only.includes(s);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-feat-'));
const b = await launch({ width: 1440, height: 900, scheme: 'dark', profile });
const t = makeRunner('features');
const { check, note } = t;
const J = (s) => JSON.stringify(s);
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify(${expr})`));
const clickSel = (sel, text) => b.ev(`__T.click(${J(sel)}, ${text == null ? 'null' : J(text)})`);
const curveRect = async () => { await b.ev(`document.querySelector('.ed-image-curves').scrollIntoView({ block: 'center' })`); await sleep(120); return b.ev(`__T.rect('.ed-image-curves')`); };
const hexOf = (c) => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');

try {
  await start(b);

  /* ---------------------------------------------------------------- 3. eyedropper */
  if (want('eyedropper')) {
    console.log('-- eyedropper');
    const spots = [[30, 40, [12, 200, 99]], [130, 40, [210, 33, 150]], [60, 130, [1, 2, 254]]];
    await openImage(b, { w: 200, h: 160, name: 'picker.png', draw: 'x.fillStyle = "rgb(12,200,99)"; x.fillRect(0, 0, 100, 100); x.fillStyle = "rgb(210,33,150)"; x.fillRect(100, 0, 100, 100); x.fillStyle = "rgb(1,2,254)"; x.fillRect(0, 100, 200, 60);' });
    await b.key('i', { text: 'i' });
    check('I selects the eyedropper', await b.ev(`${E}.S.tool === 'picker'`));
    for (const [dx, dy, want] of spots) {
      const [sx, sy] = await b.ev(`__T.screen(${dx}, ${dy})`);
      await b.click(sx, sy);
      await sleep(150);
      const shown = await b.ev(`document.querySelector('.ed-image-pickedrow code').textContent`);
      check(`picks exactly ${hexOf(want)} at (${dx}, ${dy})`, shown === hexOf(want), shown);
      const first = await b.ev(`document.querySelector('.ed-image-recents .ed-image-sw').title`);
      check(`  recent colours list now starts with ${hexOf(want)}`, first === hexOf(want), first);
    }
    const recents = await evj(`[...document.querySelectorAll('.ed-image-recents .ed-image-sw')].map((x) => x.title)`);
    check('recent colours keep the three picks in order, newest first', recents[0] === '#0102fe' && recents[1] === '#d22196' && recents[2] === '#0cc863' && new Set(recents).size === recents.length, J(recents));
    // Picking the same colour again must not duplicate it.
    const [rx, ry] = await b.ev(`__T.screen(30, 40)`);
    await b.click(rx, ry); await sleep(100);
    const again = await evj(`[...document.querySelectorAll('.ed-image-recents .ed-image-sw')].map((x) => x.title)`);
    check('picking a colour twice moves it to the front without a duplicate', again[0] === '#0cc863' && again.filter((c) => c === '#0cc863').length === 1, J(again));
    // Outside the image: nothing is picked.
    const cvr = await b.ev(`__T.rect('.ed-image-canvas')`);
    await b.click(cvr.x + 20, cvr.y + 60);
    await sleep(100);
    check('clicking outside the image does not change the colour', await b.ev(`document.querySelector('.ed-image-pickedrow code').textContent`) === '#0cc863');
    // The brush now paints with the picked colour.
    await b.key('b', { text: 'b' }); await sleep(100);
    const [bx1, by1] = await b.ev(`__T.screen(20, 20)`), [bx2, by2] = await b.ev(`__T.screen(180, 20)`);
    await b.drag(bx1, by1, bx2, by2, 8);
    await sleep(200);
    const stroke = await evj(`${E}.S.doc.layers.filter((l) => l.type === 'draw').map((l) => l.strokes[0].color)`);
    check('the next brush stroke uses the picked colour', stroke.length === 1 && stroke[0] === '#0cc863', J(stroke));
    // Picking from a colour field in the panel returns to the previous tool.
    await b.key('t', { text: 't' }); await sleep(100);
    await clickSel('.ed-image-ib[aria-label="Pick a colour from the image"]');
    await sleep(100);
    check('the eyedropper button next to a colour field switches to the eyedropper', await b.ev(`${E}.S.tool === 'picker'`));
    const [px, py] = await b.ev(`__T.screen(130, 40)`);
    await b.click(px, py); await sleep(200);
    check('  and returns to the text tool after picking', await b.ev(`${E}.S.tool === 'text'`));
    check('  the field now holds the picked colour', await b.ev(`document.querySelector('.ed-image-hex').value`) === '#d22196');
  }

  /* ---------------------------------------------------------------- 4. curves and levels */
  if (want('curves')) {
    console.log('-- curves');
    await openImage(b, { w: 600, h: 400, name: 'grey.png', draw: 'x.fillStyle = "rgb(128,128,128)"; x.fillRect(0, 0, w, h);' });
    await b.ev(`__T.tab('Adjust')`);
    await sleep(250);
    await b.ev(`[...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.trim() === 'Curves').click()`);
    await sleep(100);
    let cr = await curveRect();
    check('curves editor is shown square in the panel', cr && Math.abs(cr.w - cr.h) < 2 && cr.w > 150, J(cr));
    const at = (u, v) => [cr.x + u * cr.w, cr.y + (1 - v) * cr.h];
    const centre = async (key = 'prev') => b.ev(`(() => { const c = ${E}.docCanvas; return [...c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data]; })()`);
    const mid0 = await centre();
    check('before any curve the mid grey is 128', mid0[0] === 128 && mid0[1] === 128 && mid0[2] === 128, J(mid0));
    // Lift the midpoint from 0.5 to 0.7.
    const [x0, y0] = at(0.5, 0.5), [x1, y1] = at(0.5, 0.7);
    await b.drag(x0, y0, x1, y1, 10);
    await sleep(300);
    const pts = await evj(`${E}.S.doc.layers[0].curves.rgb`);
    check('dragging the curve adds a third point near (0.5, 0.7)', pts.length === 3 && Math.abs(pts[1][0] - 0.5) < 0.03 && Math.abs(pts[1][1] - 0.7) < 0.03, J(pts));
    const mid1 = await centre();
    check('lifting the midpoint brightens mid grey 128 → above 150 (preview)', mid1[0] > 150 && mid1[0] === mid1[1] && mid1[1] === mid1[2], J(mid1));
    // What the curve should give, from the same maths as the editor's LUT: monotone cubic through (0,0) (0.5,0.7) (1,1) at 128/255.
    check('  and lands on the curve (≈ 0.70 × 255 = 178)', Math.abs(mid1[0] - 178.5) <= 8, J(mid1));
    await b.ev(`__T.snap({ fmt: 'png' })`);
    const ex = await evj(`__T.at(300, 200)`);
    check('the full-resolution export has the same lifted value as the preview', Math.abs(ex[0] - mid1[0]) <= 2, `${J(ex)} vs ${J(mid1)}`);
    check('  history gained a "Curves" step', (await evj(`[...document.querySelectorAll('.ed-image-histb')].length`)) >= 0 && await b.ev(`${E}.S.hist[${E}.S.hi].label === 'Curves'`));
    // Undo takes it back.
    await b.ev(`${E}.undo()`); await sleep(250);
    check('undo restores 128', (await centre())[0] === 128);
    await b.ev(`${E}.redo()`); await sleep(250);
    check('redo brings the lifted value back', (await centre())[0] > 150);
    // Remove the point by double-clicking it.
    cr = await curveRect();
    const [x0b, y0b] = [cr.x + 0.5 * cr.w, cr.y + 0.5 * cr.h], [x1b, y1b] = [cr.x + 0.5 * cr.w, cr.y + 0.3 * cr.h];
    await b.dblclick(x1b, y1b); await sleep(300);
    const pts2 = await evj(`${E}.S.doc.layers[0].curves ? ${E}.S.doc.layers[0].curves.rgb : null`);
    check('double-clicking the point removes it', pts2 && pts2.length === 2, J(pts2));
    check('  and mid grey is 128 again', (await centre())[0] === 128);
    // A single channel: the red curve only.
    await clickSel('.ed-image-curvewrap .ed-image-segb', 'Red');
    await sleep(100);
    cr = await curveRect();
    await b.drag(cr.x + 0.5 * cr.w, cr.y + 0.5 * cr.h, cr.x + 0.5 * cr.w, cr.y + 0.3 * cr.h, 8); await sleep(300);
    const mid2 = await centre();
    check('lifting only the red curve raises red and leaves green and blue at 128', mid2[0] > 150 && Math.abs(mid2[1] - 128) <= 1 && Math.abs(mid2[2] - 128) <= 1, J(mid2));
    // Reset curve.
    await curveRect();
    await clickSel('.ed-image-curvewrap .ed-image-b', 'Reset curve'); await sleep(300);
    check('"Reset curve" restores the identity', J(await centre()) === J([128, 128, 128, 255]));
    // Dragging the end points: black point up makes blacks lighter.
    await clickSel('.ed-image-curvewrap .ed-image-segb', 'RGB'); await sleep(100);
    await openImage(b, { w: 400, h: 300, name: 'black.png', draw: 'x.fillStyle = "#000"; x.fillRect(0, 0, w, h);' });
    await b.ev(`__T.tab('Adjust')`); await sleep(250);
    await b.ev(`[...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.trim() === 'Curves').click()`);
    await sleep(100);
    const cr2 = await curveRect();
    await b.drag(cr2.x + 3, cr2.y + cr2.h - 3, cr2.x + 3, cr2.y + cr2.h * 0.8, 6); await sleep(300);
    const bl = await b.ev(`(() => { const c = ${E}.docCanvas; return [...c.getContext('2d').getImageData(10, 10, 1, 1).data]; })()`);
    check('dragging the black end point up lifts pure black', bl[0] >= 30 && bl[0] <= 70, `${J(bl)} ${await b.ev(`JSON.stringify(${E}.S.doc.layers[0].curves)`)}`);

    // Levels, driven through the panel's own sliders (number boxes).
    await openImage(b, { w: 300, h: 200, name: 'grey2.png', draw: 'x.fillStyle = "rgb(128,128,128)"; x.fillRect(0, 0, w, h);' });
    await b.ev(`__T.tab('Adjust')`); await sleep(250);
    const hasLevels = await b.ev(`!![...document.querySelectorAll('.ed-image-sec > summary')].find((s) => s.textContent.trim() === 'Levels')`);
    check('the Adjust panel has a Levels section', hasLevels);
    const setLevel = (label, v) => b.ev(`(() => { const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('.ed-image-lbl').textContent === ${J(label)}); const n = row.querySelector('.ed-image-num'); n.value = ${v}; n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const px = () => b.ev(`(() => { const c = ${E}.docCanvas; return [...c.getContext('2d').getImageData(50, 50, 1, 1).data]; })()`);
    await setLevel('Input black', 64); await setLevel('Input white', 192); await sleep(300);
    const lv = await px();
    check('levels input 64..192 map grey 128 to the middle: 127–128', Math.abs(lv[0] - 127.5) <= 2, J(lv));
    check('the levels are stored on the layer', await b.ev(`${E}.S.doc.layers[0].levels.inBlack === 64 && ${E}.S.doc.layers[0].levels.inWhite === 192`));
    await setLevel('Input black', 100); await setLevel('Input white', 120); await sleep(200);
    check('output white 255 → pure white above the input white (128 > 120)', (await px())[0] === 255, J(await px()));
    await setLevel('Input black', 0); await setLevel('Input white', 255); await setLevel('Midtones', 2); await sleep(300);
    const gm = await px();
    check('midtone gamma 2 lifts 128 to ~181 (128/255)^(1/2)', Math.abs(gm[0] - 181) <= 2, J(gm));
    await setLevel('Midtones', 1); await setLevel('Output white', 100); await sleep(300);
    const ow = await px();
    check('output white 100 darkens 128 to ~50', Math.abs(ow[0] - 50) <= 2, J(ow));
    await b.ev(`[...document.querySelectorAll('.ed-image-b')].find((x) => x.textContent.trim() === 'Reset' && x.offsetParent).click()`); await sleep(300);
    check('Reset clears the levels and the pixel is 128 again', (await px())[0] === 128 && (await b.ev(`${E}.S.doc.layers[0].levels == null`)), J(await px()));
    await b.ev(`${E}.undo()`); await sleep(300);
    check('undo brings the levels back', (await b.ev(`${E}.S.doc.layers[0].levels != null`)));
  }

  /* ---------------------------------------------------------------- 5. redact */
  if (want('redact')) {
    console.log('-- redact');
    const W = 800, H = 600;
    await openImage(b, { w: W, h: H, name: 'noise.png', draw: 'const T = null;' + 'let s = 12345; const d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i] = (s >> 8) & 255; s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i + 1] = (s >> 8) & 255; s = (s * 1103515245 + 12345) & 0x7fffffff; d.data[i + 2] = (s >> 8) & 255; d.data[i + 3] = 255; } x.putImageData(d, 0, 0);' });
    await b.ev(`__T.snap({}, 'base')`);
    check('the noise photo is opened at 800 × 600 and exports back exactly', await b.ev(`__T.base.width === ${W} && __T.base.height === ${H}`));
    await b.key('r', { text: 'r' }); await sleep(150);
    check('R selects the redact tool', await b.ev(`${E}.S.tool === 'redact'`));
    const region = { x0: 200, y0: 150, x1: 500, y1: 400 };
    const inside = { x0: region.x0 + 3, y0: region.y0 + 3, x1: region.x1 - 3, y1: region.y1 - 3 };
    // The area just outside the region (a 40 px frame) must not change.
    const outsideOk = async (label) => {
      const parts = [[region.x0 - 40, region.y0 - 40, region.x1 + 40, region.y0 - 1], [region.x0 - 40, region.y1 + 2, region.x1 + 40, region.y1 + 40], [region.x0 - 40, region.y0 - 1, region.x0 - 1, region.y1 + 2], [region.x1 + 2, region.y0 - 1, region.x1 + 40, region.y1 + 2]];
      let max = 0;
      for (const [a, c, d, e] of parts) max = Math.max(max, (await evj(`__T.diff('base', 'img', ${a}, ${c}, ${d}, ${e}, 0)`)).max);
      check(`${label}: pixels outside the region are unchanged`, max === 0, `max diff ${max}`);
    };
    const drawRedact = async (mode) => {
      await clickSel('.ed-image-seg .ed-image-segb', mode);
      await sleep(100);
      const [ax, ay] = await b.ev(`__T.screen(${region.x0}, ${region.y0})`), [bx, by] = await b.ev(`__T.screen(${region.x1}, ${region.y1})`);
      await b.drag(ax, ay, bx, by, 10);
      await sleep(250);
      const L = await evj(`${E}.S.doc.layers[${E}.S.doc.layers.length - 1]`);
      return L;
    };
    const dropRedact = async () => { await b.ev(`${E}.undo()`); await sleep(150); };

    // Pixelate
    let L = await drawRedact('Pixelate');
    check('dragging with the redact tool adds a "redact" layer around the region', L.type === 'redact' && L.mode === 'pixelate' && Math.abs(L.x - 350) < 3 && Math.abs(L.w - 300) < 3, J(L));
    await b.ev(`__T.snap({}, 'img')`);
    const d1 = await evj(`__T.diff('base', 'img', ${inside.x0}, ${inside.y0}, ${inside.x1}, ${inside.y1}, 8)`);
    check('pixelate: pixels inside the region changed', d1.bad > 0.5, J(d1));
    const k = L.strength, bx0 = Math.floor(L.x - L.w / 2), by0 = Math.floor(L.y - L.h / 2);
    const blocks = await evj(`(() => { let bad = 0, n = 0; const k = ${k}, x0 = ${bx0}, y0 = ${by0};
      for (let by = 0; by < 10; by++) for (let bx = 0; bx < 10; bx++) {
        const ox = x0 + bx * k, oy = y0 + by * k; if (ox + k > ${inside.x1} || oy + k > ${inside.y1} || ox < ${inside.x0} || oy < ${inside.y0}) continue;
        const ref = __T.at(ox, oy);
        for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) { const p = __T.at(ox + x, oy + y); n++; if (Math.abs(p[0] - ref[0]) > 1 || Math.abs(p[1] - ref[1]) > 1 || Math.abs(p[2] - ref[2]) > 1) bad++; }
      } return { bad, n }; })()`);
    check(`pixelate: every ${k} × ${k} block is one flat colour`, blocks.n > 1000 && blocks.bad === 0, J(blocks));
    // And the block colour is the local average of the noise (near 127 on all channels), not a copy of one pixel.
    const avg = await evj(`__T.at(${bx0 + 3 * k}, ${by0 + 3 * k})`);
    check('  and each block holds an averaged colour (not noise)', avg.slice(0, 3).every((v) => v > 90 && v < 165), J(avg));
    await outsideOk('pixelate');
    // Export at half size: blocks scale with the export.
    await b.ev(`__T.snap({ mode: 'scale', scale: 50 }, 'half')`);
    const half = await evj(`(() => { const k = ${k} / 2; let bad = 0, n = 0; const x0 = ${bx0 / 2}, y0 = ${by0 / 2}; for (let by = 1; by < 6; by++) for (let bx = 1; bx < 6; bx++) { const ox = Math.round(x0 + bx * k), oy = Math.round(y0 + by * k); const ref = __T.at(ox + 1, oy + 1, 'half'); for (let y = 1; y < k - 1; y++) for (let x = 1; x < k - 1; x++) { const p = __T.at(ox + x, oy + y, 'half'); n++; if (Math.abs(p[0] - ref[0]) > 12) bad++; } } return { bad, n }; })()`);
    check('pixelate at a 50 % export keeps blocky (strength scales with the export size)', half.bad / half.n < 0.05, J(half));
    await dropRedact();

    // Blur
    L = await drawRedact('Blur');
    await b.ev(`__T.snap({}, 'img')`);
    const sd0 = await b.ev(`__T.sd('base', ${inside.x0}, ${inside.y0}, ${inside.x1}, ${inside.y1})`);
    const sd1 = await b.ev(`__T.sd('img', ${inside.x0}, ${inside.y0}, ${inside.x1}, ${inside.y1})`);
    check('blur: the noise inside is smoothed (luma spread drops to < 25 % of the original)', sd1 < sd0 * 0.25, `${sd0.toFixed(1)} → ${sd1.toFixed(1)}`);
    const d2 = await evj(`__T.diff('base', 'img', ${inside.x0}, ${inside.y0}, ${inside.x1}, ${inside.y1}, 8)`);
    check('  and most pixels inside changed', d2.bad > 0.8, J(d2));
    await outsideOk('blur');
    await dropRedact();

    // Black box
    L = await drawRedact('Black box');
    await b.ev(`__T.snap({}, 'img')`);
    const dark = await evj(`(() => { let max = 0; for (let y = ${inside.y0}; y < ${inside.y1}; y++) for (let x = ${inside.x0}; x < ${inside.x1}; x++) { const p = __T.at(x, y); max = Math.max(max, p[0], p[1], p[2]); } return max; })()`);
    check('black box: every pixel inside is black', dark <= 2, `max channel ${dark}`);
    await outsideOk('black box');
    const edge = await evj(`[__T.at(${region.x0 + 1}, ${region.y0 + 1}), __T.at(${region.x1 - 2}, ${region.y1 - 2})]`);
    check('  right up to the corners of the box', edge.every((p) => p[0] <= 2 && p[1] <= 2 && p[2] <= 2), J(edge));
    // Rotate the box 30° with the layer's angle field: the polygon rotates with it.
    await b.ev(`(() => { const L = ${E}.S.doc.layers[${E}.S.doc.layers.length - 1]; L.rot = 30; ${E}.commit('Rotate'); })()`);
    await sleep(200);
    await b.ev(`__T.snap({}, 'img')`);
    const rot = await evj(`(() => { const L = ${E}.S.doc.layers[${E}.S.doc.layers.length - 1]; const a = -30 * Math.PI / 180;
      const local = (px, py) => { const ox = px - L.x, oy = py - L.y; return [ox * Math.cos(a) - oy * Math.sin(a), ox * Math.sin(a) + oy * Math.cos(a)]; };
      let wrongIn = 0, wrongOut = 0, nIn = 0, nOut = 0;
      for (let y = ${region.y0 - 60}; y < ${region.y1 + 60}; y += 3) for (let x = ${region.x0 - 60}; x < ${region.x1 + 60}; x += 3) {
        const [lx, ly] = local(x, y); const p = __T.at(x, y), q = __T.at(x, y, 'base');
        const inPoly = Math.abs(lx) < L.w / 2 - 2 && Math.abs(ly) < L.h / 2 - 2, outPoly = Math.abs(lx) > L.w / 2 + 2 || Math.abs(ly) > L.h / 2 + 2;
        if (inPoly) { nIn++; if (p[0] > 2 || p[1] > 2 || p[2] > 2) wrongIn++; }
        if (outPoly) { nOut++; if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 0) wrongOut++; }
      } return { wrongIn, nIn, wrongOut, nOut }; })()`);
    check('a box rotated 30° blacks out exactly its rotated outline', rot.nIn > 500 && rot.wrongIn === 0 && rot.wrongOut === 0, J(rot));
    // History: undo brings the picture back.
    await b.ev(`${E}.undo()`); await b.ev(`${E}.undo()`); await sleep(200);
    await b.ev(`__T.snap({}, 'img')`);
    const back = await evj(`__T.diff('base', 'img', 0, 0, ${W}, ${H}, 0)`);
    check('undoing the redaction restores the original pixels exactly', back.max === 0, J(back));
  }

  /* ---------------------------------------------------------------- 6. canvas size and resize */
  if (want('canvas')) {
    console.log('-- canvas size, resize');
    await openImage(b, { w: 400, h: 300, name: 'red.png', draw: 'x.fillStyle = "rgb(255,0,0)"; x.fillRect(0, 0, w, h);' });
    await b.key('c', { text: 'c' }); await sleep(200);
    const openSection = async (name) => {
      await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === ${J(name)}); d.open = true; d.scrollIntoView({ block: 'center' }); })()`);
      await sleep(120);
    };
    const names = ['top left', 'top centre', 'top right', 'middle left', 'middle centre', 'middle right', 'bottom left', 'bottom centre', 'bottom right'];
    for (let i = 0; i < 9; i++) {
      const ax = (i % 3) / 2, ay = Math.floor(i / 3) / 2;
      await openSection('Canvas size');
      const label = `Anchor ${names[i].split(' ')[0]} ${names[i].split(' ')[1]}`;
      await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Canvas size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '600'; ins[0].dispatchEvent(new Event('change')); ins[1].value = '500'; ins[1].dispatchEvent(new Event('change')); d.querySelector('.ed-image-anchorb[aria-label=${J(label)}]').click(); [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Change canvas size').click(); })()`);
      await sleep(250);
      const st = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, x: ${E}.S.doc.layers[0].x, y: ${E}.S.doc.layers[0].y })`);
      const ex = { x: 200 + 200 * ax, y: 150 + 200 * ay };
      check(`canvas 600 × 500, anchor ${names[i]}: photo centre at (${ex.x}, ${ex.y})`, st.w === 600 && st.h === 500 && st.x === ex.x && st.y === ex.y, J(st));
      await b.ev(`__T.snap({}, 'img')`);
      const dx = 200 * ax, dy = 200 * ay;
      const px = await evj(`({ tl: __T.at(${dx}, ${dy}), br: __T.at(${dx + 399}, ${dy + 299}), before: ${dx > 0 ? `__T.at(${dx - 1}, ${dy})` : 'null'}, after: ${dx + 400 < 600 ? `__T.at(${dx + 400}, ${dy})` : 'null'}, above: ${dy > 0 ? `__T.at(${dx}, ${dy - 1})` : 'null'}, below: ${dy + 300 < 500 ? `__T.at(${dx}, ${dy + 300})` : 'null'} })`);
      const red = (p) => p && p[0] === 255 && p[1] === 0 && p[2] === 0 && p[3] === 255, empty = (p) => p === null || p[3] === 0;
      check(`  exported pixels: photo spans exactly ${dx},${dy} → ${dx + 399},${dy + 299}`, red(px.tl) && red(px.br) && empty(px.before) && empty(px.after) && empty(px.above) && empty(px.below), J(px));
      await b.ev(`${E}.undo()`); await sleep(200);
    }
    // Shrink the canvas anchored bottom right: the photo's top left goes off the canvas.
    await openSection('Canvas size');
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Canvas size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '100'; ins[0].dispatchEvent(new Event('change')); ins[1].value = '50'; ins[1].dispatchEvent(new Event('change')); d.querySelector('.ed-image-anchorb[aria-label="Anchor bottom right"]').click(); [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Change canvas size').click(); })()`);
    await sleep(250);
    const sh = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, x: ${E}.S.doc.layers[0].x, y: ${E}.S.doc.layers[0].y })`);
    check('shrinking to 100 × 50 anchored bottom right keeps the bottom-right of the photo', sh.w === 100 && sh.h === 50 && sh.x === 200 - 300 && sh.y === 150 - 250, J(sh));
    await b.ev(`${E}.undo()`); await sleep(200);
    // Too big: refused with a message, nothing changes.
    await openSection('Canvas size');
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Canvas size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '99999'; ins[0].dispatchEvent(new Event('change')); [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Change canvas size').click(); })()`);
    await sleep(200);
    check('a 99999 px canvas is refused with a toast and the document is untouched', await b.ev(`${E}.S.doc.w === 400 && window.__toasts.some((m) => /16384/.test(m))`), await b.ev(`JSON.stringify(window.__toasts)`));

    // Resize with the ratio lock.
    await b.ev(`${E}.undo && 0`);
    await openImage(b, { w: 400, h: 300, name: 'red2.png', draw: 'x.fillStyle = "rgb(255,0,0)"; x.fillRect(0, 0, w, h); x.fillStyle = "rgb(0,0,255)"; x.fillRect(w / 2, 0, w / 2, h);' });
    await b.key('c', { text: 'c' }); await sleep(200);
    await openSection('Image size');
    const sz = () => evj(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); const ins = d.querySelectorAll('input.ed-image-in'); return [ins[0].value, ins[1].value, d.querySelector('.ed-image-lock').getAttribute('aria-pressed')]; })()`);
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '800'; ins[0].dispatchEvent(new Event('change')); })()`);
    check('with the lock on, typing a width fills in the matching height (800 → 600)', J(await sz()) === J(['800', '600', 'true']), J(await sz()));
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[1].value = '150'; ins[1].dispatchEvent(new Event('change')); })()`);
    check('  and typing a height fills in the width (150 → 200)', J(await sz()) === J(['200', '150', 'true']), J(await sz()));
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '1000'; ins[0].dispatchEvent(new Event('change')); [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Resize image').click(); })()`);
    await sleep(300);
    let st = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, lw: ${E}.S.doc.layers[0].w, lh: ${E}.S.doc.layers[0].h })`);
    check('"Resize image" with the lock on gives 1000 × 750 and the photo layer follows', st.w === 1000 && st.h === 750 && st.lw === 1000 && st.lh === 750, J(st));
    await b.ev(`__T.snap({}, 'img')`);
    const rs = await evj(`({ size: [__T.img.width, __T.img.height], l: __T.at(10, 10), r: __T.at(990, 740) })`);
    check('  exported at 1000 × 750 with red left and blue right', rs.size[0] === 1000 && rs.size[1] === 750 && rs.l[0] > 240 && rs.r[2] > 240, J(rs));
    // Unlock: free width and height.
    await b.key('c', { text: 'c' }); await sleep(100);
    await openSection('Image size');
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); d.querySelector('.ed-image-lock').click(); const ins = d.querySelectorAll('input.ed-image-in'); ins[0].value = '500'; ins[0].dispatchEvent(new Event('change')); ins[1].value = '100'; ins[1].dispatchEvent(new Event('change')); })()`);
    check('with the lock off the other field is left alone', J(await sz()) === J(['500', '100', 'false']), J(await sz()));
    await b.ev(`[...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size').querySelectorAll('button')`);
    await b.ev(`(() => { const d = [...document.querySelectorAll('.ed-image-sec')].find((s) => s.querySelector('summary').textContent.trim() === 'Image size'); [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Resize image').click(); })()`);
    await sleep(300);
    st = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, lw: ${E}.S.doc.layers[0].w, lh: ${E}.S.doc.layers[0].h })`);
    check('  and the picture is stretched to 500 × 100', st.w === 500 && st.h === 100 && st.lw === 500 && st.lh === 100, J(st));
    await b.ev(`${E}.undo()`); await sleep(150);
    check('undo goes back to 1000 × 750', await b.ev(`${E}.S.doc.w === 1000 && ${E}.S.doc.h === 750`));
  }

  /* ---------------------------------------------------------------- 7. merge down and flatten */
  if (want('merge')) {
    console.log('-- merge down, flatten');
    const W = 600, H = 400;
    const photo = 'const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, "#d8603a"); g.addColorStop(0.5, "#3a9ad8"); g.addColorStop(1, "#6ad83a"); x.fillStyle = g; x.fillRect(0, 0, w, h); for (let i = 0; i < 40; i++) { x.fillStyle = `hsl(${i * 9} 70% 50%)`; x.fillRect((i * 53) % w, (i * 97) % h, 40, 30); }';
    const stack = async (label) => {
      await openImage(b, { w: W, h: H, name: `${label}.png`, draw: photo });
      // text through the real tool
      await b.key('t', { text: 't' });
      const [tx, ty] = await b.ev(`__T.screen(${W * 0.3}, ${H * 0.25})`);
      await b.click(tx, ty); await sleep(200); await b.type('MERGE ME'); await b.key('Escape'); await sleep(250);
      // a shape through the tool, then a blend mode and opacity from the layer panel
      await b.key('u', { text: 'u' });
      const [s1x, s1y] = await b.ev(`__T.screen(${W * 0.45}, ${H * 0.4})`), [s2x, s2y] = await b.ev(`__T.screen(${W * 0.9}, ${H * 0.85})`);
      await b.drag(s1x, s1y, s2x, s2y, 8); await sleep(200);
      // a brush stroke on a new drawing layer
      await b.key('b', { text: 'b' });
      const pts = []; for (let i = 0; i <= 14; i++) pts.push(await b.ev(`__T.screen(${W * (0.1 + i * 0.03)}, ${H * (0.6 + 0.1 * Math.sin(i / 2))})`));
      await b.path(pts); await sleep(250);
      await b.key('v', { text: 'v' }); await sleep(100);
    };
    await stack('stack-normal');
    check('the stack has photo, text, shape and drawing layers', await b.ev(`${E}.S.doc.layers.map((l) => l.type).join()`) === 'image,text,shape,draw', await b.ev(`${E}.S.doc.layers.map((l) => l.type).join()`));
    // Give the shape some opacity and the text a rotation: still normal blends, so merging must be exact.
    await b.ev(`(() => { const D = ${E}.S.doc; D.layers[2].opacity = 0.7; D.layers[2].rot = 12; D.layers[1].rot = -8; ${E}.commit('Tweak'); })()`);
    await sleep(250);
    await b.ev(`__T.snap({}, 'A')`);
    const compare = async (label, limit = 0.01) => {
      await b.ev(`__T.snap({}, 'B')`);
      const d = await evj(`__T.diff('A', 'B', 0, 0, ${W}, ${H}, 10)`);
      check(`${label}: ${(d.bad * 100).toFixed(3)} % of pixels differ visibly (mean diff ${d.mean.toFixed(3)}), limit ${limit * 100} %`, d.bad < limit, J(d));
      return d;
    };
    await b.ev(`__T.tab('Layers')`); await sleep(250);
    const layerCount = () => b.ev(`${E}.S.doc.layers.length`);
    const mergeBtn = () => b.ev(`document.querySelector('.ed-image-ib[aria-label="Merge down"]').click()`);
    // Select the top layer (the drawing) and merge it down.
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[3].id; ${E}.renderPanel()`); await sleep(150);
    await mergeBtn();
    await b.until(`${E}.S.doc.layers.length === 3 && !document.querySelector('.ed-image.is-busy')`, 20000);
    await sleep(300);
    check('merge down removes one layer (4 → 3)', (await layerCount()) === 3);
    check('  the merged layer is a photo layer named after the lower layer', await b.ev(`${E}.S.doc.layers[2].type === 'image' && ${E}.S.doc.layers[2].name === 'Rectangle' && ${E}.S.sel === ${E}.S.doc.layers[2].id`));
    await compare('merge down (drawing into the shape, normal blends)');
    // Merge the new top layer into the text.
    await mergeBtn();
    await b.until(`${E}.S.doc.layers.length === 2 && !document.querySelector('.ed-image.is-busy')`, 20000);
    await sleep(300);
    await compare('merge down again (shape + drawing into the text)');
    // Undo restores the layers and the exact pixels.
    await b.ev(`${E}.undo()`); await b.ev(`${E}.undo()`); await sleep(400);
    check('undo twice restores four layers', (await layerCount()) === 4);
    await b.ev(`__T.snap({}, 'B')`);
    const exact = await evj(`__T.diff('A', 'B', 0, 0, ${W}, ${H}, 0)`);
    check('  and the original pixels, bit for bit', exact.max === 0, J(exact));
    // Merging the bottom layer must be refused.
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[0].id; ${E}.renderPanel()`); await sleep(100);
    check('"Merge down" is disabled on the bottom layer', await b.ev(`document.querySelector('.ed-image-ib[aria-label="Merge down"]').disabled`));
    // Flatten.
    await b.ev(`document.querySelector('.ed-image-b span') && [...document.querySelectorAll('.ed-image-b')].find((x) => x.textContent.trim() === 'Flatten image').click()`);
    await b.until(`${E}.S.doc.layers.length === 1 && !document.querySelector('.ed-image.is-busy')`, 20000);
    await sleep(300);
    check('flatten leaves one layer', (await layerCount()) === 1);
    await compare('flatten');
    await b.ev(`${E}.undo()`); await sleep(400);
    check('undo flatten restores the four layers', (await layerCount()) === 4);

    // Flatten with a background colour and a hidden layer: the colour is baked in and the hidden layer stays hidden.
    await b.ev(`(() => { const D = ${E}.S.doc; D.bg = '#336699'; D.layers[3].visible = false; D.layers[0].opacity = 0.6; ${E}.commit('bg'); })()`);
    await sleep(250);
    await b.ev(`__T.snap({}, 'A')`);
    await b.ev(`[...document.querySelectorAll('.ed-image-b')].find((x) => x.textContent.trim() === 'Flatten image').click()`);
    await b.until(`${E}.S.doc.layers.length === 1 && !document.querySelector('.ed-image.is-busy')`, 20000);
    await sleep(300);
    await compare('flatten with a background colour, a hidden layer and a 60 % photo');
    check('  the background colour is part of the flattened picture', await b.ev(`${E}.S.doc.bg === null`));

    // Blend modes: a multiply shape on the photo merged into it. Exact when the photo is the bottom layer.
    await stack('stack-blend');
    await b.ev(`(() => { const D = ${E}.S.doc; D.layers[2].blend = 'multiply'; D.layers[2].opacity = 0.8; ${E}.commit('Blend'); })()`);
    await sleep(250);
    await b.ev(`__T.snap({}, 'A')`);
    await b.ev(`__T.tab('Layers')`); await sleep(200);
    // Merge the shape (multiply) + the drawing (normal) first: a blend mode is involved, so the merged layer keeps multiply
    // (the lower layer's mode) and says that it can look a little different.
    await b.ev(`window.__toasts.length = 0; ${E}.S.sel = ${E}.S.doc.layers[3].id; ${E}.renderPanel()`); await sleep(100);
    await mergeBtn(); await b.until(`${E}.S.doc.layers.length === 3 && !document.querySelector('.ed-image.is-busy')`, 20000); await sleep(300);
    check('merging into a multiply layer keeps the multiply mode on the merged layer', await b.ev(`${E}.S.doc.layers[2].blend === 'multiply'`));
    check('  and tells the user the result can differ', await b.ev(`window.__toasts.some((m) => /blend mode/.test(m))`), await b.ev(`JSON.stringify(window.__toasts)`));
    await b.ev(`__T.snap({}, 'B')`);
    const interior = await evj(`__T.diff('A', 'B', ${Math.round(W * 0.7)}, ${Math.round(H * 0.5)}, ${Math.round(W * 0.88)}, ${Math.round(H * 0.8)}, 4)`);
    check('  the multiplied shape itself still looks the same (away from the brush stroke)', interior.bad < 0.01, J(interior));
    await b.ev(`__T.snap({}, 'A')`);
    // Text into the photo, then the multiply layer into the photo: the bottom layer has nothing beneath, so both are exact.
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[1].id; ${E}.renderPanel()`); await sleep(100);
    await mergeBtn(); await b.until(`${E}.S.doc.layers.length === 2 && !document.querySelector('.ed-image.is-busy')`, 20000); await sleep(300);
    await compare('merge the text into the photo below (bottom layer)', 0.01);
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[1].id; ${E}.renderPanel()`); await sleep(100);
    await mergeBtn(); await b.until(`${E}.S.doc.layers.length === 1 && !document.querySelector('.ed-image.is-busy')`, 20000); await sleep(300);
    await compare('merge the multiply layer into the photo (bottom layer, any blend mode)', 0.01);
    // With a background colour the bottom-layer merge bakes the colour in so a multiply layer still multiplies against it.
    await stack('stack-bg');
    await b.ev(`(() => { const D = ${E}.S.doc; D.bg = '#c08040'; D.layers[0].opacity = 0.7; D.layers[2].blend = 'multiply'; ${E}.commit('Blend'); })()`);
    await sleep(250);
    await b.ev(`__T.snap({}, 'A')`);
    await b.ev(`__T.tab('Layers')`); await sleep(200);
    await b.ev(`${E}.S.sel = ${E}.S.doc.layers[1].id; ${E}.renderPanel()`); await sleep(100);
    await mergeBtn(); await b.until(`${E}.S.doc.layers.length === 3 && !document.querySelector('.ed-image.is-busy')`, 20000); await sleep(300);
    await compare('merge the text into a 70 % photo over a coloured background', 0.01);
  }

  /* ---------------------------------------------------------------- 8. blend modes */
  if (want('blend')) {
    console.log('-- blend modes');
    const A = [200, 100, 50], B = [100, 150, 200];
    await openImage(b, { w: 300, h: 300, name: 'base.png', draw: `x.fillStyle = "rgb(${A})"; x.fillRect(0, 0, w, h);` });
    await b.key('u', { text: 'u' });
    const [s1x, s1y] = await b.ev(`__T.screen(40, 40)`), [s2x, s2y] = await b.ev(`__T.screen(260, 260)`);
    await b.drag(s1x, s1y, s2x, s2y, 6); await sleep(200);
    await b.ev(`(() => { const L = ${E}.S.doc.layers[1]; L.x = 150; L.y = 150; L.w = 200; L.h = 200; L.radius = 0; L.fill = { on: true, color: '#${B.map((v) => v.toString(16).padStart(2, '0')).join('')}' }; L.stroke.on = false; ${E}.commit('Shape'); })()`);
    await b.ev(`__T.tab('Layers')`); await sleep(250);
    // The W3C compositing and blending formulas (opaque backdrop and source).
    const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    const clip = (c) => { const l = lum(c), n = Math.min(...c), x = Math.max(...c); let o = c.slice(); if (n < 0) o = o.map((v) => l + ((v - l) * l) / (l - n)); if (x > 1) o = o.map((v) => l + ((v - l) * (1 - l)) / (x - l)); return o; };
    const setLum = (c, l) => { const d = l - lum(c); return clip(c.map((v) => v + d)); };
    const sat = (c) => Math.max(...c) - Math.min(...c);
    const setSat = (c, s) => { const idx = [0, 1, 2].sort((i, j) => c[i] - c[j]); const [mn, md, mx] = idx; const o = [0, 0, 0]; if (c[mx] > c[mn]) { o[md] = ((c[md] - c[mn]) * s) / (c[mx] - c[mn]); o[mx] = s; } return o; };
    const sep = {
      multiply: (b, s) => b * s, screen: (b, s) => b + s - b * s, darken: Math.min, lighten: Math.max, difference: (b, s) => Math.abs(b - s), exclusion: (b, s) => b + s - 2 * b * s,
      'hard-light': (b, s) => (s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1)),
      overlay: (b, s) => (b <= 0.5 ? s * 2 * b : s + (2 * b - 1) - s * (2 * b - 1)),
      'color-dodge': (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
      'color-burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
      'soft-light': (b, s) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b)),
    };
    const expected = (mode, a, bb) => {
      const cb = a.map((v) => v / 255), cs = bb.map((v) => v / 255);
      let r;
      if (mode === 'source-over') r = cs;
      else if (sep[mode]) r = cb.map((v, i) => sep[mode](v, cs[i]));
      else if (mode === 'hue') r = setLum(setSat(cs, sat(cb)), lum(cb));
      else if (mode === 'saturation') r = setLum(setSat(cb, sat(cs)), lum(cb));
      else if (mode === 'color') r = setLum(cs, lum(cb));
      else if (mode === 'luminosity') r = setLum(cb, lum(cs));
      return r.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
    };
    const modes = await evj(`[...document.querySelectorAll('.ed-image-select')].find((s) => [...s.options].some((o) => o.value === 'multiply')).options.length`);
    check('the Blend mode menu lists 16 modes', modes === 16, String(modes));
    let prev = null;
    for (const mode of ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'soft-light', 'hard-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']) {
      await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-image-select')].find((x) => [...x.options].some((o) => o.value === 'multiply')); s.value = ${J(mode)}; s.dispatchEvent(new Event('change')); })()`);
      await sleep(150);
      await b.ev(`__T.snap({}, 'img')`);
      const got = await evj(`__T.at(150, 150)`), want2 = expected(mode, A, B);
      const outside = await evj(`__T.at(10, 10)`);
      check(`blend ${mode}: centre pixel ${J(got.slice(0, 3))}, expected ${J(want2)}; outside stays ${J(A)}`, near(got, want2, mode === 'color-dodge' || mode === 'color-burn' || mode === 'soft-light' ? 4 : 3) && near(outside, A, 0), J({ got, want2, outside }));
      const pv = await evj(`(() => { const c = ${E}.docCanvas; return [...c.getContext('2d').getImageData(150, 150, 1, 1).data]; })()`);
      if (!near(pv, got, 2)) check(`  blend ${mode}: preview equals export`, false, `${J(pv)} vs ${J(got)}`);
      if (prev && J(prev) === J(got) && mode !== 'luminosity') note(`${mode} gave the same colour as the previous mode`);
      prev = got;
    }
    // Opacity 50 % of Multiply is halfway between the base and the multiplied colour.
    await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-image-select')].find((x) => [...x.options].some((o) => o.value === 'multiply')); s.value = 'multiply'; s.dispatchEvent(new Event('change')); })()`);
    await b.ev(`__T.setRange('Opacity', 50)`); await sleep(200);
    await b.ev(`__T.snap({}, 'img')`);
    const half = await evj(`__T.at(150, 150)`), m = expected('multiply', A, B);
    check('multiply at 50 % opacity is halfway between base and multiplied', near(half, A.map((v, i) => (v + m[i]) / 2), 3), J({ half, m }));
  }

  /* ---------------------------------------------------------------- 2. clipboard */
  if (want('clipboard')) {
    console.log('-- clipboard');
    await b.S('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
    // Paste on the empty editor opens the image.
    await b.ev(`(async () => { const E = __T.ed(); if (E.S.doc) { document.querySelector('.ed-image-top .ed-image-ib[aria-label="File and more"]').click(); await new Promise((r) => setTimeout(r, 50)); [...document.querySelectorAll('.ed-image-menui')].find((x) => /^New \\(/.test(x.textContent.trim())).click(); await new Promise((r) => setTimeout(r, 120)); document.querySelector('dialog[open] .ed-image-b--primary')?.click(); await new Promise((r) => setTimeout(r, 300)); } })()`);
    check('the editor starts empty', await b.ev(`!${E}.S.doc`));
    const paste = (name, w, h, colour) => b.ev(`(async () => {
      const f = await __T.file(${J(name)}, ${w}, ${h}, 'x.fillStyle = ${colour}; x.fillRect(0, 0, w, h);');
      const dt = new DataTransfer(); dt.items.add(f);
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await paste('image.png', 320, 200, '"rgb(10,200,30)"');
    await b.until(`${E}.S.doc && ${E}.S.doc.layers.length === 1 && !document.querySelector('.ed-image.is-busy')`, 15000);
    let st = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, n: ${E}.S.doc.layers.length, name: ${E}.S.doc.name })`);
    check('pasting an image into the empty editor opens it as a document', st.w === 320 && st.h === 200 && st.n === 1 && /pasted-image/.test(st.name), J(st));
    await sleep(300);
    await paste('image.png', 100, 80, '"rgb(220,20,20)"');
    await b.until(`${E}.S.doc.layers.length === 2 && !document.querySelector('.ed-image.is-busy')`, 15000);
    st = await evj(`({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, n: ${E}.S.doc.layers.length, sel: ${E}.S.doc.layers[1].id === ${E}.S.sel, lw: ${E}.S.doc.layers[1].w })`);
    check('pasting again with a document open adds a layer (document stays 320 × 200)', st.w === 320 && st.h === 200 && st.n === 2 && st.sel && st.lw === 100, J(st));
    await b.ev(`__T.snap({}, 'img')`);
    const p = await evj(`[__T.at(160, 100), __T.at(10, 10)]`);
    check('  the pasted layer is drawn on top in the middle', near(p[0], [220, 20, 20]) && near(p[1], [10, 200, 30]), J(p));
    check('pasting plain text does nothing', await (async () => { const n = await b.ev(`${E}.S.doc.layers.length`); await b.ev(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'hello'); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`); await sleep(300); return (await b.ev(`${E}.S.doc.layers.length`)) === n; })());
    // Paste while typing in a text box must not steal the paste.
    await b.ev(`__T.tab('Layers')`); await sleep(150);
    // The real clipboard: write a PNG with the Clipboard API and paste it with the keyboard.
    await b.S('Page.bringToFront');
    const wrote = await b.ev(`(async () => { try { const blob = await __T.make(64, 48, 'x.fillStyle = "rgb(30,60,250)"; x.fillRect(0, 0, w, h);'); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); return 'ok'; } catch (e) { return String(e); } })()`);
    if (wrote === 'ok') {
      await b.S('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4, commands: ['paste'] });
      await b.S('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4 });
      await b.until(`${E}.S.doc.layers.length === 3`, 8000).catch(() => {});
      const real = await evj(`({ n: ${E}.S.doc.layers.length, w: ${E}.S.doc.layers[2] && ${E}.S.doc.layers[2].w })`);
      check('a PNG on the real clipboard pastes with ⌘V as a new 64 × 48 layer', real.n === 3 && real.w === 64, J(real));
    } else note(`real clipboard write refused here (${wrote}); skipped the ⌘V round trip`);

    // "Copy" in the export dialog and "Copy image" in the file menu write a PNG to the clipboard.
    await b.ev(`${E}.S.sel = null; ${E}.renderPanel()`);
    await b.key('e', { modifiers: 4 });
    await b.until(`document.querySelector('.ed-image-dlg[open]')`, 5000);
    await b.ev(`[...document.querySelectorAll('.ed-image-dlgfoot .ed-image-b')].find((x) => x.textContent.trim() === 'Copy').click()`);
    await b.until(`!document.querySelector('.ed-image-dlg[open]') || !document.querySelector('.ed-image-err[hidden]')`, 15000);
    const err = await b.ev(`(document.querySelector('.ed-image-dlg .ed-image-err:not([hidden])') || {}).textContent || ''`);
    check('export dialog "Copy" finishes without an error', !err, err);
    const clip = await b.ev(`(async () => { try {
      const items = await navigator.clipboard.read();
      const types = items.flatMap((i) => i.types);
      if (!types.includes('image/png')) return JSON.stringify({ types });
      const blob = await items.find((i) => i.types.includes('image/png')).getType('image/png');
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
      const head = [...new Uint8Array(await blob.slice(0, 8).arrayBuffer())];
      return JSON.stringify({ types, w: bmp.width, h: bmp.height, head, mid: [...x.getImageData(160, 100, 1, 1).data], red: [...x.getImageData(115, 100, 1, 1).data], corner: [...x.getImageData(5, 5, 1, 1).data] });
    } catch (e) { return JSON.stringify({ error: String(e) }); } })()`);
    const cj = JSON.parse(clip);
    if (cj.error) note(`reading the clipboard back failed: ${cj.error}`);
    check('the clipboard then holds a PNG of the document (320 × 200, signature 89 50 4E 47)', cj.w === 320 && cj.h === 200 && cj.head && cj.head[0] === 0x89 && cj.head[1] === 0x50 && cj.head[2] === 0x4e && cj.head[3] === 0x47, clip);
    check('  with all the pasted layers in it (blue in the middle, red around it, green in the corner)', cj.mid && near(cj.mid, [30, 60, 250]) && near(cj.red, [220, 20, 20]) && near(cj.corner, [10, 200, 30]), clip);
    // File menu → Copy image, after changing the picture.
    await b.ev(`(() => { const D = ${E}.S.doc; D.layers[1].visible = false; ${E}.commit('Hide'); })()`);
    await sleep(200);
    await b.ev(`document.querySelector('.ed-image-top .ed-image-ib[aria-label="File and more"]').click()`); await sleep(100);
    await b.ev(`[...document.querySelectorAll('.ed-image-menui')].find((x) => /Copy image/.test(x.textContent)).click()`);
    await sleep(800);
    const clip2 = JSON.parse(await b.ev(`(async () => { try { const items = await navigator.clipboard.read(); const blob = await items[0].getType('image/png'); const bmp = await createImageBitmap(blob); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d'); x.drawImage(bmp, 0, 0); return JSON.stringify({ w: bmp.width, mid: [...x.getImageData(160, 100, 1, 1).data], red: [...x.getImageData(115, 100, 1, 1).data] }); } catch (e) { return JSON.stringify({ error: String(e) }); } })()`));
    check('File → Copy image writes the current picture (red layer hidden → green where it was)', clip2.w === 320 && near(clip2.mid, [30, 60, 250]) && near(clip2.red, [10, 200, 30]), J(clip2));
  }
} catch (e) {
  check('no exception in the test', false, e.stack || String(e));
}
t.finish(b);
