// Large-photo checks for the image editor: a generated 6000 x 4000 JPEG.
//   PORT=8110 node site/scripts/serve.mjs &   BASE=http://localhost:8110/ node site/scripts/dev/image-editor-large.mjs
//   OXI_GPU=1 uses the real GPU instead of SwiftShader (software GL), which is what a user's browser has.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, makeRunner, sleep, start } from './image-editor-lib.mjs';

const W = 6000, H = 4000;
const GPU = process.env.OXI_GPU === '1';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-large-'));
const b = await launch({ width: 1440, height: 900, scheme: 'dark', profile });
const t = makeRunner(`large (${GPU ? 'GPU' : 'SwiftShader'})`);
const { check, note } = t;
const J = (s) => JSON.stringify(s);
// Software GL (SwiftShader) shades 7 megapixels on the CPU of a busy machine, so it gets a looser bound; a real GPU must meet 100 ms.
const LIMIT = GPU ? 100 : 200;
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify(${expr})`));
const med = (a) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
// A photo-like picture: smooth sky gradient, soft hills, 3000 small bright dots (stars/leaves) and fine noise that a soft preview would blur.
const PHOTO = `
  const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#1e3c72'); g.addColorStop(0.55, '#f6b26b'); g.addColorStop(1, '#2b5a2b');
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  let s = 99; const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = 0; i < 3000; i++) { x.fillStyle = 'hsl(' + Math.floor(r() * 360) + ',70%,' + (30 + Math.floor(r() * 50)) + '%)'; x.beginPath(); x.arc(r() * w, r() * h, 3 + r() * 28, 0, 7); x.fill(); }
  x.lineWidth = 1; for (let i = 0; i < 6000; i++) { x.strokeStyle = r() < 0.5 ? '#000' : '#fff'; x.beginPath(); const px = r() * w, py = r() * h; x.moveTo(px, py); x.lineTo(px + r() * 16 - 8, py + r() * 16 - 8); x.stroke(); }
  for (let yy = 0; yy < 800; yy += 2) for (let xx = 0; xx < 1600; xx += 2) { x.fillStyle = ((xx + yy) / 2) % 4 === 0 ? '#fff' : '#101010'; x.fillRect(w / 2 - 800 + xx, h / 2 - 400 + yy, 2, 2); }
`;

try {
  await start(b);
  await b.ev(`(async () => { window.__big = await __T.file('big.jpg', ${W}, ${H}, ${J(PHOTO)}, 'image/jpeg'); })()`);
  note(`generated ${W} x ${H} JPEG: ${(await b.ev('__big.size') / 1e6).toFixed(1)} MB`);
  const rss0 = await b.rss();

  /* ---- time to first render */
  const t0 = Date.now();
  await b.ev(`window.__t0 = performance.now(); __T.open(__big)`);
  await b.until(`${E}.S.doc && ${E}.S.doc.name === 'big.jpg' && !document.querySelector('.ed-image.is-busy')`, 120000);
  await b.ev('__T.frames(2)');
  const open = Date.now() - t0;
  const dims = await evj(`({ doc: [${E}.S.doc.w, ${E}.S.doc.h], prev: [${E}.docCanvas.width, ${E}.docCanvas.height] })`);
  note(`open → first render: ${open} ms; document ${dims.doc.join(' × ')}, preview ${dims.prev.join(' × ')}`);
  check('the 6000 × 4000 photo opens as a document at full size', dims.doc[0] === W && dims.doc[1] === H, J(dims));
  check(`time to first render is under 6 s (${open} ms)`, open < 6000, `${open} ms`);
  const rss1 = await b.rss();
  note(`memory after open: ${rss1.toFixed(0)} MB total (browser tree), +${(rss1 - rss0).toFixed(0)} MB`);
  check('the whole browser stays under 2.5 GB with the photo open', rss1 < 2500, `${rss1} MB`);
  const heap = await b.ev('Math.round(performance.memory.usedJSHeapSize / 1e6)');
  note(`JS heap ${heap} MB`);

  /* ---- slider adjustments: input event → the next painted frame */
  await b.ev(`__T.tab('Adjust')`); await sleep(300);
  const sliderFrames = (label, from, to, n = 24) => b.ev(`(async () => {
    const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('.ed-image-lbl').textContent === ${J(label)});
    const rg = row.querySelector('input[type=range]'); const out = [];
    for (let i = 0; i < ${n}; i++) {
      rg.value = String(${from} + (${to} - ${from}) * i / ${n - 1});
      const a = performance.now();
      rg.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      out.push(performance.now() - a);
    }
    rg.dispatchEvent(new Event('change', { bubbles: true }));
    return JSON.stringify(out);
  })()`).then(JSON.parse);
  for (const [label, from, to] of [['Exposure', 0, 60], ['Contrast', 0, 50], ['Saturation', 0, 70], ['Highlights', 0, -60], ['Vignette', 0, 50], ['Grain', 0, 40]]) {
    const f = await sliderFrames(label, from, to);
    const m = med(f), mx = Math.max(...f);
    note(`${label}: median ${m.toFixed(1)} ms per frame, worst ${mx.toFixed(1)} ms`);
    check(`${label} slider: median frame ${m.toFixed(0)} ms (< ${LIMIT} ms)`, m < LIMIT, `worst ${mx.toFixed(0)}`);
    await b.ev(`${E}.undo()`); await sleep(120);
  }
  // Curves and levels re-upload a LUT instead of a uniform.
  const lf = await sliderFrames('Input black', 0, 80);
  note(`Levels (input black): median ${med(lf).toFixed(1)} ms, worst ${Math.max(...lf).toFixed(1)} ms`);
  check(`Levels slider: median frame ${med(lf).toFixed(0)} ms (< ${LIMIT} ms)`, med(lf) < LIMIT);
  await b.ev(`${E}.undo()`); await sleep(120);

  /* ---- pan and zoom on the large photo */
  const zf = await b.ev(`(async () => { const E = __T.ed(); const out = []; for (let i = 0; i < 20; i++) { const a = performance.now(); E.V.z *= 1.06; E.V.x -= 8; E.V.y -= 5; E.renderPanel && 0; document.querySelector('.ed-image-canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -40, clientX: 600, clientY: 400, ctrlKey: true, bubbles: true, cancelable: true })); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); out.push(performance.now() - a); } return JSON.stringify(out); })()`).then(JSON.parse);
  note(`zoom/pan: median ${med(zf).toFixed(1)} ms per frame`);
  check(`zooming and panning the large photo: median frame ${med(zf).toFixed(0)} ms (< ${GPU ? 50 : 200} ms)`, med(zf) < (GPU ? 50 : 200));

  /* ---- a tight crop of the big photo must be sharp on screen */
  // At 100 % the screen shows document pixels 1:1 (device pixel ratio 1 here), so the stage canvas must match a full-resolution export.
  await b.ev(`${E}.fitView()`); await b.ev('__T.frames(3)'); await sleep(400);
  await b.ev(`__T.snap({}, 'full')`);
  const dprv = await b.ev('devicePixelRatio');
  const stageDiff = () => evj(`(() => {
    const E = __T.ed(); const c = document.querySelector('.ed-image-canvas'); const d = devicePixelRatio;
    const x = c.getContext('2d', { willReadFrequently: true });
    // Take a 400 x 300 window in the middle of the stage and compare it with the export pixels it shows.
    const sx = Math.round(c.width / 2 - 200 * d), sy = Math.round(c.height / 2 - 150 * d), sw = Math.round(400 * d), sh = Math.round(300 * d);
    const px = x.getImageData(sx, sy, sw, sh).data; const F = __T.full; let sum = 0, n = 0;
    for (let j = 0; j < sh; j += 2) for (let i = 0; i < sw; i += 2) {
      const dx = Math.round(((sx + i) / d - E.V.x) / E.V.z), dy = Math.round(((sy + j) / d - E.V.y) / E.V.z);
      if (dx < 0 || dy < 0 || dx >= F.width || dy >= F.height) continue;
      const a = (j * sw + i) * 4, f = (dy * F.width + dx) * 4;
      sum += Math.abs(px[a] - F.data[f]) + Math.abs(px[a + 1] - F.data[f + 1]) + Math.abs(px[a + 2] - F.data[f + 2]); n += 3;
    }
    return { mean: sum / n, n };
  })()`);
  const fitInfo = await evj(`${E}.detailInfo()`);
  check('at fit-to-screen no detail render is wanted (the preview is sharp enough)', fitInfo.wanted === false && !fitInfo.ready, J(fitInfo));
  await b.ev(`${E}.zoomTo(1)`);
  await b.ev('__T.frames(3)');
  const soft = await stageDiff();
  note(`100 % straight after zooming (preview only): mean error vs the real pixels ${soft.mean.toFixed(1)} / 255`);
  const z0 = Date.now();
  await b.until(`${E}.detailInfo().ready`, 20000);
  const sharpMs = Date.now() - z0;
  await b.ev('__T.frames(3)');
  const sharp = await stageDiff();
  const di = await evj(`${E}.detailInfo()`);
  note(`detail ready ${sharpMs} ms after zooming (scale ${di.s}, region ${di.rect.map((v) => Math.round(v)).join(' ')}); mean error now ${sharp.mean.toFixed(2)} / 255`);
  check('the stage shows the same pixels as the full-resolution export at 100 % (mean error < 2)', sharp.mean < 2, `${sharp.mean.toFixed(2)}`);
  check('the preview alone is visibly soft at 100 % (mean error > 6) - this is what the detail render fixes', soft.mean > 6, `${soft.mean.toFixed(2)}`);
  check(`the sharp detail arrives within 3 s of zooming (${sharpMs} ms)`, sharpMs < 3000);
  const rssD = await b.rss(); note(`memory with the detail render: ${rssD.toFixed(0)} MB`);
  // Pan inside the padded region: still sharp at once. Pan beyond it: refreshes by itself.
  await b.ev(`(() => { const E = __T.ed(); E.V.x -= 400; E.V.y -= 250; document.querySelector('.ed-image-canvas').dispatchEvent(new WheelEvent('wheel', { deltaX: 1, deltaY: 0, clientX: 600, clientY: 400, bubbles: true, cancelable: true })); })()`);
  await b.ev('__T.frames(3)');
  const p1 = await stageDiff();
  check('after a pan the picture is still sharp (inside the padded region, or refreshed)', p1.mean < 2 || await b.until(`${E}.detailInfo().ready`, 8000).then(() => true), `${p1.mean.toFixed(2)}`);
  await b.ev('__T.frames(3)'); await sleep(300);
  check('the sharp detail is drawn again after the pan settles', (await stageDiff()).mean < 2);
  // An adjustment: the live drag uses the fast preview, then the detail follows with the same adjustment.
  await b.ev(`__T.tab('Adjust')`); await sleep(250);
  const zf2 = await sliderFrames('Exposure', 0, 50, 16);
  note(`Exposure at 100 % zoom: median ${med(zf2).toFixed(1)} ms per frame`);
  check(`dragging a slider while zoomed in stays smooth (median ${med(zf2).toFixed(0)} ms, < ${LIMIT} ms)`, med(zf2) < LIMIT);
  await b.until(`${E}.detailInfo().ready`, 20000);
  await b.ev(`__T.snap({}, 'full')`); await b.ev('__T.frames(3)');
  const adj = await stageDiff();
  check('after the adjustment the detail shows the adjusted full-resolution pixels (mean error < 2)', adj.mean < 2, `${adj.mean.toFixed(2)}`);
  await b.ev(`${E}.undo()`); await sleep(200);
  await b.ev(`${E}.fitView()`); await b.ev('__T.frames(3)'); await sleep(300);
  const back = await evj(`${E}.detailInfo()`);
  check('zooming back out drops the detail render', !back.ready && !back.wanted, J(back));

  /* ---- layer effects on the large photo */
  // A big shape with Sticker (outline + drop shadow) and a heading with a glow: effect sliders must stay live, export must finish.
  await b.ev(`(() => { const E = __T.ed(); const D = E.S.doc;
    D.layers.push({ id: 'bigshape', type: 'shape', name: 'Star', kind: 'star', points: 5, inner: 45, visible: true, locked: false, opacity: 1, blend: 'source-over', x: D.w / 2, y: D.h / 2, w: D.w * 0.5, h: D.h * 0.6, rot: 0, fill: { on: true, color: '#ffcc00' }, stroke: { on: false, color: '#ffffff', width: 4 }, radius: 0 },
      { id: 'bigtext', type: 'text', name: 'Heading', text: 'Summer sale', font: 'System', size: 480, weight: 800, color: '#ffffff', align: 'center', lineHeight: 1.1, letterSpacing: 0, stroke: { on: false, color: '#000000', width: 2 }, shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0 }, bg: { on: false, color: '#000000' }, visible: true, locked: false, opacity: 1, blend: 'source-over', x: D.w / 2, y: D.h * 0.2, w: 3200, h: 600, rot: 0 });
    E.commit('Add effect layers'); E.S.sel = 'bigtext'; E.setTool('move'); E.S.tab = 'tool'; E.renderPanel();
    document.querySelector('.ed-image-look[data-look="glow"]').click();
    E.S.sel = 'bigshape'; E.renderPanel(); document.querySelector('.ed-image-look[data-look="sticker"]').click(); })()`);
  await b.ev('__T.frames(3)'); await sleep(300);
  check('the big shape and heading have their effects', await b.ev(`(() => { const L = __T.ed().S.doc.layers; const s = L.find((l) => l.id === 'bigshape'), t = L.find((l) => l.id === 'bigtext'); return Boolean(s.fx && s.fx.stroke.on && s.fx.shadow.on && t.fx && t.fx.glow.on); })()`));
  // A plain recompose of the same document (the photo's opacity nudged) is the yardstick: on a loaded machine every frame
  // is slower, and effects must not add more than one plain frame on top.
  const plainFrames = async () => med(await b.ev(`(async () => { const E = __T.ed(); const P = E.S.doc.layers[0]; const out = []; for (let i = 0; i < 12; i++) { P.opacity = 1 - (i % 2) * 0.001; const a = performance.now(); E.commit('Opacity', { merge: true, panel: false }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); out.push(performance.now() - a); } P.opacity = 1; return JSON.stringify(out); })()`).then(JSON.parse));
  const fxBound = (plain) => Math.max(LIMIT, 2 * plain);
  for (const [label, from, to] of [['Blur', 10, 80], ['Width', 10, 60]]) {
    const plain = await plainFrames();
    const f = await sliderFrames(label, from, to, 16);
    note(`effect ${label}: median ${med(f).toFixed(1)} ms per frame, worst ${Math.max(...f).toFixed(1)} ms (plain frame ${plain.toFixed(0)} ms)`);
    check(`effect ${label} slider on a 24 MP photo: median frame ${med(f).toFixed(0)} ms (< ${fxBound(plain).toFixed(0)} ms: ${LIMIT} ms or two plain frames)`, med(f) < fxBound(plain), `worst ${Math.max(...f).toFixed(0)}`);
  }
  const mf = await b.ev(`(async () => { const E = __T.ed(); const L = E.S.doc.layers.find((l) => l.id === 'bigshape'); const out = []; for (let i = 0; i < 16; i++) { const a = performance.now(); L.x += 20; E.commit('Move', { merge: true, panel: false }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); out.push(performance.now() - a); } return JSON.stringify(out); })()`).then(JSON.parse);
  const plainM = await plainFrames();
  note(`moving the stickered shape: median ${med(mf).toFixed(1)} ms per frame (plain frame ${plainM.toFixed(0)} ms)`);
  check(`moving a layer with effects: median frame ${med(mf).toFixed(0)} ms (< ${fxBound(plainM).toFixed(0)} ms: ${LIMIT} ms or two plain frames)`, med(mf) < fxBound(plainM));
  const fx0 = Date.now();
  const fxe = await b.ev(`(async () => { const bl = await __T.ed().exportBlob({ fmt: 'jpeg', q: 90 }); const bmp = await createImageBitmap(bl); const c = new OffscreenCanvas(1, 1); const x = c.getContext('2d'); x.drawImage(bmp, -3000, -2400 + 600); return JSON.stringify([bmp.width, bmp.height, bl.size]); })()`).then(JSON.parse);
  const fxMs = Date.now() - fx0;
  note(`export with effects: ${fxe[0]} × ${fxe[1]}, ${(fxe[2] / 1e6).toFixed(1)} MB, ${fxMs} ms`);
  check('export with effects is full size', fxe[0] === W && fxe[1] === H, J(fxe));
  check(`export with effects finishes in under 25 s (${fxMs} ms)`, fxMs < 25000);
  await b.ev(`(() => { const E = __T.ed(); E.S.doc.layers = E.S.doc.layers.filter((l) => l.id !== 'bigshape' && l.id !== 'bigtext'); E.S.sel = null; E.commit('Remove effect layers'); E.S.tab = 'adjust'; E.renderPanel(); })()`);
  await b.ev(`__T.tab('Adjust')`); await sleep(300);

  /* ---- export at full resolution */
  await b.ev(`${E}.fitView()`);
  await b.ev(`(() => { const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('.ed-image-lbl').textContent === 'Exposure'); const n = row.querySelector('.ed-image-num'); n.value = 20; n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(300);
  const e0 = Date.now();
  const ex = await b.ev(`(async () => { const bl = await __T.ed().exportBlob({ fmt: 'jpeg', q: 90 }); const bmp = await createImageBitmap(bl); return JSON.stringify([bmp.width, bmp.height, bl.size, bl.type]); })()`).then(JSON.parse);
  const eMs = Date.now() - e0;
  note(`export JPEG: ${ex[0]} × ${ex[1]}, ${(ex[2] / 1e6).toFixed(1)} MB, ${eMs} ms`);
  check('export at 100 % is 6000 × 4000', ex[0] === W && ex[1] === H, J(ex));
  check(`export finishes in under 20 s (${eMs} ms)`, eMs < 20000);
  const ex2 = await b.ev(`(async () => { const bl = await __T.ed().exportBlob({ fmt: 'png', scale: 50 }); const bmp = await createImageBitmap(bl); return JSON.stringify([bmp.width, bmp.height]); })()`).then(JSON.parse).catch((e) => [String(e)]);
  note(`export at 50 %: ${J(ex2)}`);
  const rss2 = await b.rss();
  note(`memory after export: ${rss2.toFixed(0)} MB`);
  check('the browser stays under 3 GB after a full-resolution export', rss2 < 3000, `${rss2} MB`);
} catch (e) {
  console.log('FAIL  large run crashed:', e && e.stack || e); process.exitCode = 1;
}
t.finish(b);
