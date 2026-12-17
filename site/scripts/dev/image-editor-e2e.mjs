// End-to-end check of the image editor in headless Chrome. Serve the site first:
//   PORT=8102 node site/scripts/serve.mjs &
//   node site/scripts/dev/image-editor-e2e.mjs
// Opens a generated photo through the file input, crops to 16:9, straightens, adjusts, applies a filter,
// adds text, a shape and a brush stroke, undoes and redoes, exports every format, decodes each export
// (the browser for PNG/JPEG/WebP/AVIF/BMP/GIF/ICO, the engine for TIFF/QOI) and checks size and pixels,
// then reloads and checks the session comes back. Exit code 1 on any failure or console error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, mountEditor, rect } from './image-editor-cdp.mjs';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-e2e-'));
const b = await launch({ width: 1440, height: 900, scheme: 'dark', profile });
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${extra}`}`); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const E = `document.querySelector('.ed-image').__oxiImageEditor`;
const clickText = (sel, text) => b.ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true; })()`);
const docToScreen = async (dx, dy) => b.ev(`(() => { const r = document.querySelector('.ed-image-canvas').getBoundingClientRect(); const [x, y] = ${E}.toS(${dx}, ${dy}); return [r.x + x, r.y + y]; })()`);
const setSlider = (label, v, commit = true) => b.ev(`(() => { const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('label').textContent.trim() === ${JSON.stringify(label)}); if (!row) return false; const r = row.querySelector('input[type=range]'); r.value = ${JSON.stringify(String(v))}; r.dispatchEvent(new Event('input', { bubbles: true })); ${commit ? "r.dispatchEvent(new Event('change', { bubbles: true }));" : ''} return true; })()`);

try {
  await mountEditor(b);
  // 1. Open a generated photo through the real file input: left half red, right half blue.
  await b.ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 2000; c.height = 1300;
    const x = c.getContext('2d');
    x.fillStyle = 'rgb(190,60,50)'; x.fillRect(0, 0, 1000, 1300);
    x.fillStyle = 'rgb(40,80,190)'; x.fillRect(1000, 0, 1000, 1300);
    x.fillStyle = 'rgb(120,120,120)'; x.fillRect(0, 1100, 2000, 200);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'generated.jpg', { type: 'image/jpeg' }));
    const inp = document.querySelector('.ed-image input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
  })()`);
  await b.until(`document.querySelector('.ed-image.has-doc')`, 20000);
  await sleep(500);
  let st = JSON.parse(await b.ev(`JSON.stringify({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, n: ${E}.S.doc.layers.length, name: ${E}.S.doc.name })`));
  check('opens the generated photo', st.w === 2000 && st.h === 1300 && st.n === 1 && st.name === 'generated.jpg', JSON.stringify(st));

  // 2. Crop: tool C, aspect 16:9, drag the top-left corner in, straighten 4°, apply.
  await b.key('c', { text: 'c' });
  await sleep(150);
  check('crop tool active', await b.ev(`${E}.S.tool === 'crop' && !!${E}.S.crop`));
  await clickText('.ed-image-aspects .ed-image-segb', '16:9');
  await sleep(100);
  const r0 = JSON.parse(await b.ev(`JSON.stringify(${E}.S.crop.rect)`));
  check('16:9 preset sets the frame ratio', Math.abs(r0.w / r0.h - 16 / 9) < 0.01, JSON.stringify(r0));
  const [cx0, cy0] = await docToScreen(r0.x, r0.y);
  await b.drag(cx0, cy0, cx0 + 60, cy0 + 40, 10);
  const r1 = JSON.parse(await b.ev(`JSON.stringify(${E}.S.crop.rect)`));
  check('dragging a corner shrinks the frame and keeps 16:9', r1.w < r0.w - 50 && Math.abs(r1.w / r1.h - 16 / 9) < 0.02, JSON.stringify(r1));
  await setSlider('Straighten', 4);
  await sleep(100);
  const r2 = JSON.parse(await b.ev(`JSON.stringify({ a: ${E}.S.crop.angle, ...${E}.S.crop.rect })`));
  check('straighten rotates and auto-scales the frame', r2.a === 4 && r2.w < r1.w && Math.abs(r2.w / r2.h - 16 / 9) < 0.02, JSON.stringify(r2));
  await b.shot(path.join(os.tmpdir(), 'oxi-imged-crop.png'));
  await clickText('.ed-image-floatbar .ed-image-b', 'Apply crop');
  await sleep(300);
  st = JSON.parse(await b.ev(`JSON.stringify({ w: ${E}.S.doc.w, h: ${E}.S.doc.h, rot: ${E}.S.doc.layers[0].rot, tool: ${E}.S.tool })`));
  check('crop applied at 16:9 with the layer rotated 4°', Math.abs(st.w / st.h - 16 / 9) < 0.01 && st.rot === 4 && st.tool === 'move', JSON.stringify(st));
  const W = st.w, H = st.h;

  // 3. Adjust: exposure +40 and contrast +20 through the sliders.
  await clickText('.ed-image-tab', 'Adjust');
  await sleep(200);
  const before = JSON.parse(await b.ev(`JSON.stringify([...${E}.docCanvas.getContext('2d').getImageData(Math.round(${E}.docCanvas.width * 0.2), Math.round(${E}.docCanvas.height * 0.4), 1, 1).data])`));
  check('exposure slider found', await setSlider('Exposure', 40));
  await setSlider('Contrast', 20);
  await sleep(250);
  const after = JSON.parse(await b.ev(`JSON.stringify([...${E}.docCanvas.getContext('2d').getImageData(Math.round(${E}.docCanvas.width * 0.2), Math.round(${E}.docCanvas.height * 0.4), 1, 1).data])`));
  st = JSON.parse(await b.ev(`JSON.stringify(${E}.S.doc.layers[0].adj)`));
  check('adjustments stored on the photo layer', st.exposure === 40 && st.contrast === 20, JSON.stringify(st));
  check('exposure brightens the preview', after[0] > before[0] + 15, `${before} → ${after}`);
  // double-click resets
  await b.ev(`(() => { const row = [...document.querySelectorAll('.ed-image-slider')].find((r) => r.querySelector('label').textContent.trim() === 'Contrast'); row.querySelector('input[type=range]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); })()`);
  check('double-click resets a slider', await b.ev(`!${E}.S.doc.layers[0].adj.contrast`));

  // 4. Filter: Vivid at 80 %.
  await clickText('.ed-image-tab', 'Filters');
  const tT = Date.now();
  await b.until(`[...document.querySelectorAll('.ed-image-fcanvas')].filter((c) => c.width > 1).length >= 17`, 15000).catch(() => {});
  const thumbs = await b.ev(`[...document.querySelectorAll('.ed-image-fcanvas')].filter((c) => c.width > 1).length`);
  console.log(`      filter thumbnails took ${Date.now() - tT} ms`);
  check('filter thumbnails render', thumbs >= 17, `${thumbs}`);
  await b.ev(`[...document.querySelectorAll('.ed-image-fthumb')].find((x) => x.textContent.includes('Vivid')).click()`);
  await sleep(200);
  await setSlider('Intensity · Vivid', 80);
  st = JSON.parse(await b.ev(`JSON.stringify(${E}.S.doc.layers[0].filter)`));
  check('Vivid filter at 80 %', st && st.id === 'vivid' && st.amount === 80, JSON.stringify(st));

  // 5. Text: T, click, type, Escape.
  await b.key('t', { text: 't' });
  const [tx, ty] = await docToScreen(W * 0.3, H * 0.25);
  await b.click(tx, ty);
  await sleep(200);
  await b.type('Hello Oxi');
  await sleep(100);
  await b.key('Escape');
  await sleep(200);
  st = JSON.parse(await b.ev(`JSON.stringify(${E}.S.doc.layers.filter((l) => l.type === 'text').map((l) => ({ t: l.text, x: l.x, y: l.y, w: l.w, h: l.h, c: l.color })))`));
  check('text layer added by typing on the canvas', st.length === 1 && st[0].t === 'Hello Oxi', JSON.stringify(st));
  const textL = st[0];

  // 6. Shape: U, drag a rectangle in the lower right.
  await b.key('u', { text: 'u' });
  const [s1x, s1y] = await docToScreen(W * 0.6, H * 0.55);
  const [s2x, s2y] = await docToScreen(W * 0.85, H * 0.8);
  await b.drag(s1x, s1y, s2x, s2y, 10);
  await sleep(150);
  st = JSON.parse(await b.ev(`JSON.stringify(${E}.S.doc.layers.filter((l) => l.type === 'shape').map((l) => ({ k: l.kind, x: l.x, y: l.y, w: l.w, h: l.h, f: l.fill })))`));
  check('rectangle drawn by dragging', st.length === 1 && st[0].k === 'rect' && st[0].w > W * 0.2 && st[0].f.color === '#f27842', JSON.stringify(st));
  const shapeL = st[0];

  // 7. Brush: B, a horizontal stroke across the left.
  await b.key('b', { text: 'b' });
  await setSlider('Size', 30);
  const pts = [];
  for (let i = 0; i <= 20; i++) pts.push(await docToScreen(W * (0.1 + i * 0.015), H * 0.7));
  await b.path(pts);
  await sleep(200);
  st = JSON.parse(await b.ev(`JSON.stringify(${E}.S.doc.layers.filter((l) => l.type === 'draw').map((l) => ({ n: l.strokes.length, c: l.strokes[0] && l.strokes[0].color })))`));
  check('brush stroke on a new drawing layer', st.length === 1 && st[0].n === 1, JSON.stringify(st));
  const brushColor = st[0] && st[0].c;

  // 8. Undo / redo from the keyboard.
  const layersN = await b.ev(`${E}.S.doc.layers.length`);
  await b.key('z', { modifiers: 4 });
  await sleep(150);
  check('⌘Z undoes the stroke', await b.ev(`${E}.S.doc.layers.length`) === layersN - 1);
  await b.key('z', { modifiers: 4 | 8 });
  await sleep(150);
  check('⇧⌘Z redoes it', await b.ev(`${E}.S.doc.layers.length`) === layersN);
  await clickText('.ed-image-tab', 'Layers');
  await sleep(200);
  const histN = await b.ev(`document.querySelectorAll('.ed-image-histb').length`);
  check('history panel lists the steps', histN >= 8, `${histN}`);
  await b.shot(path.join(os.tmpdir(), 'oxi-imged-edited.png'));

  // 9. Export every format through the dialog and decode the result.
  const fmts = ['png', 'jpeg', 'webp', 'avif', 'tiff', 'bmp', 'gif', 'ico', 'qoi'];
  await b.key('e', { modifiers: 4 });
  await b.until(`document.querySelector('.ed-image-dlg[open]')`, 5000);
  const def = await b.ev(`document.querySelector('.ed-image-fmt[aria-checked=true]')?.dataset.f`);
  check('export of a JPEG photo starts on JPEG', def === 'jpeg', def);
  await b.key('Escape'); await b.until(`!document.querySelector('.ed-image-dlg[open]')`, 5000).catch(() => {});
  for (const f of fmts) {
    await b.key('e', { modifiers: 4 });
    await b.until(`document.querySelector('.ed-image-dlg[open]')`, 5000);
    await b.ev(`document.querySelector('.ed-image-fmt[data-f=${f}]').click()`);
    await b.until(`/about|px$/.test(document.querySelector('.ed-image-est').textContent)`, 20000).catch(() => {});
    const est = await b.ev(`document.querySelector('.ed-image-est').textContent`);
    const n0 = await b.ev('window.__dl.length');
    await b.ev(`[...document.querySelectorAll('.ed-image-dlgfoot .ed-image-b')].find((x) => x.textContent.trim() === 'Export').click()`);
    await b.until(`window.__dl.length > ${n0} || !document.querySelector('.ed-image-err[hidden]')`, 90000);
    const res = JSON.parse(await b.ev(`(async () => {
      const err = document.querySelector('.ed-image-dlg .ed-image-err:not([hidden])');
      if (err) return JSON.stringify({ err: err.textContent });
      const d = window.__dl[window.__dl.length - 1];
      const head = [...new Uint8Array(await d.blob.slice(0, 12).arrayBuffer())];
      let bmp;
      if (${JSON.stringify(f)} === 'tiff' || ${JSON.stringify(f)} === 'qoi') {
        const { client } = await OXI_WASM_BRIDGE.getClient();
        const out = await client.run({ format: 'png' }, [{ name: d.name, data: await d.blob.arrayBuffer() }], { module: 'image' }).result;
        bmp = await createImageBitmap(new Blob([out.outputs.find((o) => o.data).data], { type: 'image/png' }));
      } else bmp = await createImageBitmap(d.blob);
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
      const px = (u, v) => [...x.getImageData(Math.min(c.width - 1, Math.round(u * c.width)), Math.min(c.height - 1, Math.round(v * c.height)), 1, 1).data];
      // white text pixels inside the text box
      const tb = ${JSON.stringify(textL)};
      const sx = c.width / ${W}, sy = c.height / ${H};
      const td = x.getImageData(Math.round((tb.x - tb.w / 2) * sx), Math.round((tb.y - tb.h / 2) * sy), Math.max(1, Math.round(tb.w * sx)), Math.max(1, Math.round(tb.h * sy))).data;
      let white = 0; for (let i = 0; i < td.length; i += 4) if (td[i] > 225 && td[i + 1] > 225 && td[i + 2] > 225) white++;
      const sh = ${JSON.stringify(shapeL)};
      return JSON.stringify({ name: d.name, mime: d.mime, size: d.blob.size, head, w: bmp.width, h: bmp.height,
        shape: px(sh.x / ${W}, sh.y / ${H}), brush: px((0.1 + 10 * 0.015), 0.7), left: px(0.08, 0.15), right: px(0.92, 0.15), white });
    })()`));
    const near = (p, q, t) => p && q && Math.abs(p[0] - q[0]) <= t && Math.abs(p[1] - q[1]) <= t && Math.abs(p[2] - q[2]) <= t;
    if (res.err) { check(`export ${f}`, false, res.err); continue; }
    const small = f === 'ico';
    const expW = small ? Math.round(W * (256 / Math.max(W, H))) : W, expH = small ? Math.round(H * (256 / Math.max(W, H))) : H;
    const tol = f === 'gif' ? 40 : f === 'jpeg' || f === 'webp' || f === 'avif' ? 22 : 6;
    check(`export ${f}: ${res.name} decodes at ${res.w}×${res.h} (${(res.size / 1024).toFixed(0)} KB; estimate said "${est.split('·').pop().trim()}")`, Math.abs(res.w - expW) <= 1 && Math.abs(res.h - expH) <= 1, JSON.stringify(res));
    check(`export ${f}: shape pixel is the shape colour`, near(res.shape, [242, 120, 66], tol), JSON.stringify(res.shape));
    if (!small) {
      check(`export ${f}: brush pixel is the brush colour`, near(res.brush, [255, 90, 54], tol + 6), JSON.stringify(res.brush) + ' want ' + brushColor);
      check(`export ${f}: text pixels are white`, res.white > 30, `${res.white}`);
    }
    check(`export ${f}: photo keeps red left and blue right`, res.left[0] > res.left[2] + 40 && res.right[2] > res.right[0] + 40, `${res.left} / ${res.right}`);
  }

  // 10. Export at 50 % and at an exact size.
  await b.key('e', { modifiers: 4 });
  await b.until(`document.querySelector('.ed-image-dlg[open]')`, 5000);
  await b.ev(`document.querySelector('.ed-image-fmt[data-f=png]').click()`);
  await setSlider('Scale', 50);
  let n0 = await b.ev('window.__dl.length');
  await b.ev(`[...document.querySelectorAll('.ed-image-dlgfoot .ed-image-b')].find((x) => x.textContent.trim() === 'Export').click()`);
  await b.until(`window.__dl.length > ${n0}`, 30000);
  st = JSON.parse(await b.ev(`(async () => { const d = window.__dl[window.__dl.length - 1]; const bm = await createImageBitmap(d.blob); return JSON.stringify([bm.width, bm.height]); })()`));
  check('export at 50 %', Math.abs(st[0] - W / 2) <= 1 && Math.abs(st[1] - H / 2) <= 1, JSON.stringify(st));

  // 11. Reload: the session comes back.
  const snapshot = await b.ev(`JSON.stringify(${E}.S.doc.layers.map((l) => [l.type, Math.round(l.x), Math.round(l.y)]))`);
  await sleep(900);
  await mountEditor(b);
  await b.until(`document.querySelector('.ed-image.has-doc')`, 20000);
  await sleep(500);
  const restored = await b.ev(`JSON.stringify(${E}.S.doc.layers.map((l) => [l.type, Math.round(l.x), Math.round(l.y)]))`);
  check('session restores after reload', restored === snapshot, `${snapshot} vs ${restored}`);
  check('restored doc keeps its size', await b.ev(`${E}.S.doc.w === ${W} && ${E}.S.doc.h === ${H}`));
  check('restored photo keeps its adjustments', await b.ev(`${E}.S.doc.layers[0].adj.exposure === 40 && ${E}.S.doc.layers[0].filter.id === 'vivid'`));
  await b.shot(path.join(os.tmpdir(), 'oxi-imged-restored.png'));
} catch (e) {
  check('no exception in the test', false, e.stack || String(e));
}
check('no console errors', b.errors.length === 0, b.errors.join('\n'));
b.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
