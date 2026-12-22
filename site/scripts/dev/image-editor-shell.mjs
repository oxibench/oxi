// The image editor inside the real shell (?mode=simple#/t/image-editor): layout under the nav, light theme,
// the "← Tools" button, Esc rules, and images pasted or dropped anywhere on the page (ctx.acceptFiles).
//   PORT=8110 node site/scripts/serve.mjs &   BASE=http://localhost:8110/ node site/scripts/dev/image-editor-shell.mjs [shotDir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, installLib, makeRunner, sleep } from './image-editor-lib.mjs';

const BASE = process.env.BASE || 'http://localhost:8110/';
const shotDir = process.argv[2];
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-shell-'));
const b = await launch({ width: 1440, height: 900, scheme: 'dark', profile });
const t = makeRunner('shell');
const { check, note } = t;
const J = (s) => JSON.stringify(s);
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify(${expr})`));
const hash = () => b.ev('location.hash');

async function openEditor(from = '#/tools') {
  await b.goto(`${BASE}?mode=simple${from}`);
  await sleep(500);
  await b.ev(`document.querySelector('.ed-fr-dlg[open] [data-id=go]')?.click()`); // only the hash changed, so the editor asks first
  await sleep(300);
  await b.ev(`location.hash = '#/t/image-editor'`);
  await b.until(`!!document.querySelector('.ed-image')`, 30000);
  await sleep(500);
  await installLib(b);
}
/** WCAG contrast of every piece of visible text in the editor against the colour behind it. */
const CONTRAST = `(() => {
  const root = document.querySelector('.ed-image');
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const parse = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
  const over = (f, bg) => ({ r: f.r * f.a + bg.r * (1 - f.a), g: f.g * f.a + bg.g * (1 - f.a), b: f.b * f.a + bg.b * (1 - f.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const backdrop = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { chain.push(c); if (c.a >= 1) break; } } let bg = { r: 255, g: 255, b: 255, a: 1 }; for (const c of chain.reverse()) bg = over(c, bg); return bg; };
  const out = [], seen = new Set(); let n = 0;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let tn = w.nextNode(); tn; tn = w.nextNode()) {
    if (!tn.textContent.trim()) continue;
    const el = tn.parentElement; if (!el || el.closest('canvas, [hidden], script, style')) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || el.offsetParent === null && cs.position !== 'fixed') continue;
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    let fg = parse(cs.color); if (!fg) continue; fg = over({ ...fg, a: fg.a * (parseFloat(cs.opacity) || 1) }, backdrop(el));
    const bg = backdrop(el);
    const l1 = lum(fg), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    n++; const big = parseFloat(cs.fontSize) >= 18.66 || (parseFloat(cs.fontSize) >= 14 && Number(cs.fontWeight) >= 700);
    const need = el.disabled || el.closest('[disabled], [aria-disabled=true]') ? 3 : big ? 3 : 4.5;
    if (ratio < need) { const k = el.className + '|' + tn.textContent.trim().slice(0, 24); if (!seen.has(k)) { seen.add(k); out.push({ t: tn.textContent.trim().slice(0, 30), cls: String(el.className).slice(0, 40), ratio: Math.round(ratio * 100) / 100, need }); } }
  }
  return { checked: n, low: out, bg: (() => { const c = parse(getComputedStyle(root).backgroundColor); return [c.r, c.g, c.b]; })() };
})()`;

try {
  /* ---- layout under the nav, dark */
  await openEditor();
  const lay = await evj(`(() => {
    const m = document.querySelector('.sx-editor-mount'), e = document.querySelector('.ed-image');
    const nav = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h')) || 60;
    const r = m.getBoundingClientRect(), q = e.getBoundingClientRect();
    return { navH: nav, mountTop: r.top, mountH: r.height, edTop: q.top, edH: q.height, vh: innerHeight, scrollH: document.documentElement.scrollHeight };
  })()`);
  note(J(lay));
  check('the editor mount fills exactly the viewport under the 60 px nav', Math.abs(lay.mountH - (lay.vh - lay.navH)) <= 1 && Math.abs(lay.mountTop - lay.navH) <= 1, J(lay));
  check('the editor fills its mount', Math.abs(lay.edH - lay.mountH) <= 1 && Math.abs(lay.edTop - lay.mountTop) <= 1);
  check('the page itself does not scroll', lay.scrollH <= lay.vh + 1, `${lay.scrollH} > ${lay.vh}`);
  const lbl = await evj(`(() => { const b = document.querySelector('.ed-image-back'); const s = b.querySelector('span'); return { text: b.textContent.trim(), shown: s.offsetParent !== null, label: b.getAttribute('aria-label') }; })()`);
  check('the top bar shows "← Tools"', lbl.text === 'Tools' && lbl.shown, J(lbl));

  /* ---- ← Tools returns to the previous page; a deep link goes home */
  await b.ev(`document.querySelector('.ed-image-back').click()`); await sleep(700);
  await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
  check('"← Tools" goes back to the page the user came from (#/tools)', (await hash()) === '#/tools', await hash());
  await b.goto('about:blank'); await b.goto(`${BASE}?mode=simple#/t/image-editor`);
  await b.until(`!!document.querySelector('.ed-image')`, 30000); await sleep(500);
  await b.ev(`document.querySelector('.ed-image-back').click()`); await sleep(700);
  check('"← Tools" on a deep link (no history) goes home (#/)', (await hash()) === '#/', await hash());

  /* ---- Esc: a handled Esc stays in the editor, an unhandled Esc leaves it */
  await openEditor();
  await b.ev(`(async () => { __T.open(await __T.file('esc.png', 400, 300, 'x.fillStyle = "#468"; x.fillRect(0, 0, w, h);')); })()`);
  await b.until(`${E}.S.doc && ${E}.S.doc.name === 'esc.png' && !document.querySelector('.ed-image.is-busy')`, 60000);
  await sleep(300);
  await b.ev(`${E}.setTool('shape')`).catch(() => {});
  await b.ev(`(() => { const e = ${E}; e.setTool('shape'); })()`);
  await b.key('Escape'); await sleep(300);
  await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
  check('Esc with nothing to cancel leaves the editor (shell behaviour)', (await hash()) !== '#/t/image-editor', await hash());
  await openEditor();
  await b.ev(`(async () => { __T.open(await __T.file('esc2.png', 400, 300, 'x.fillStyle = "#468"; x.fillRect(0, 0, w, h);')); })()`);
  await b.until(`${E}.S.doc && ${E}.S.doc.name === 'esc2.png' && !document.querySelector('.ed-image.is-busy')`, 60000);
  await sleep(300);
  const sel = await b.ev(`(() => { const e = ${E}; e.S.sel = e.S.doc.layers[0].id; e.renderPanel(); return e.S.sel; })()`);
  await b.key('Escape'); await sleep(300);
  check('Esc with a layer selected deselects it and stays in the editor', (await hash()) === '#/t/image-editor' && (await b.ev(`${E}.S.sel == null`)), `${await hash()} sel=${await b.ev(`${E}.S.sel`)} (was ${sel})`);
  // An Esc that cancels a drag.
  const rc = await evj(`(() => { const r = document.querySelector('.ed-image-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  await b.ev(`${E}.setTool('move')`);
  await b.mouse('mouseMoved', rc[0] + rc[2] / 2, rc[1] + rc[3] / 2); await b.mouse('mousePressed', rc[0] + rc[2] / 2, rc[1] + rc[3] / 2);
  await b.mouse('mouseMoved', rc[0] + rc[2] / 2 + 60, rc[1] + rc[3] / 2 + 30);
  await b.key('Escape'); await sleep(200); await b.mouse('mouseReleased', rc[0] + rc[2] / 2 + 60, rc[1] + rc[3] / 2 + 30); await sleep(200);
  check('Esc in the middle of a drag cancels the drag and stays in the editor', (await hash()) === '#/t/image-editor', await hash());
  // The File menu: Esc closes the menu only.
  await b.ev(`document.querySelector('.ed-image-top .ed-image-ib[aria-label="File and more"]').click()`); await sleep(150);
  check('the File menu opens', await b.ev(`!!document.querySelector('.ed-image-menui')`));
  await b.key('Escape'); await sleep(250);
  check('Esc closes the File menu without leaving the editor', (await hash()) === '#/t/image-editor' && (await b.ev(`!document.querySelector('.ed-image-menui')`)), await hash());

  /* ---- paste and drop anywhere on the page (ctx.acceptFiles) */
  await openEditor();
  // The editor restores the last session; start from an empty editor.
  await b.ev(`(async () => { const E = __T.ed(); if (E.S.doc) { document.querySelector('.ed-image-newb').click(); for (let i = 0; i < 40 && E.S.doc; i++) { await new Promise((r) => setTimeout(r, 100)); document.querySelector('.ed-fr-dlg[open] [data-id=go]')?.click(); } } })()`);
  check('the editor starts empty', await b.ev(`!${E}.S.doc`));
  const fileExpr = (name, col) => `(async () => { const f = await __T.file(${J(name)}, 200, 120, 'x.fillStyle = ${col}; x.fillRect(0, 0, w, h);'); const dt = new DataTransfer(); dt.items.add(f); return dt; })()`;
  await b.ev(`(async () => { const dt = await ${fileExpr('pasted.png', '"#c33"')}; document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  await b.until(`${E}.S.doc && ${E}.S.doc.name === 'pasted.png'`, 30000).catch(() => {});
  check('pasting an image anywhere on the page opens it in the empty editor', await b.ev(`!!${E}.S.doc && ${E}.S.doc.name === 'pasted.png'`));
  await sleep(300);
  const n0 = await b.ev(`${E}.S.doc.layers.length`);
  await b.ev(`(async () => { const dt = await ${fileExpr('pasted2.png', '"#3c3"')}; document.querySelector('.sx-nav, nav, header').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  await b.until(`${E}.S.doc.layers.length > ${n0}`, 30000).catch(() => {});
  check('pasting with a document open adds a layer', (await b.ev(`${E}.S.doc.layers.length`)) === n0 + 1);
  check('and the shell did not leave the editor or open its own import', (await hash()) === '#/t/image-editor', await hash());
  await sleep(300);
  const n1 = await b.ev(`${E}.S.doc.layers.length`);
  await b.ev(`(async () => { const dt = await ${fileExpr('dropped.png', '"#33c"')}; const nav = document.querySelector('.sx-nav, nav, header'); nav.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); nav.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  await b.until(`${E}.S.doc.layers.length > ${n1}`, 30000).catch(() => {});
  check('dropping an image on the nav bar (outside the stage) adds a layer', (await b.ev(`${E}.S.doc.layers.length`)) === n1 + 1, `${await b.ev(`${E}.S.doc.layers.length`)} vs ${n1}`);
  check('the page did not navigate to the dropped file', (await hash()) === '#/t/image-editor');
  const n2 = await b.ev(`${E}.S.doc.layers.length`);
  await b.ev(`(async () => { const dt = new DataTransfer(); dt.setData('text/plain', 'hello'); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`); await sleep(300);
  check('pasting plain text outside an input does nothing', (await b.ev(`${E}.S.doc.layers.length`)) === n2);

  /* ---- an iPhone photo (HEIC) opens: decoded by the browser, 1200 × 800 */
  await openEditor();
  await b.ev(`(async () => { const r = await fetch('editors/sample-photo.heic'); __T.open(new File([await r.blob()], 'IMG_0001.heic', { type: 'image/heic' })); })()`);
  await sleep(600); await b.ev(`document.querySelector('.ed-fr-dlg[open] [data-id=go]')?.click()`); // the pasted picture is in no file: it asks first
  await b.until(`${E}.S.doc && ${E}.S.doc.name === 'IMG_0001.heic' && !document.querySelector('.ed-image.is-busy')`, 60000).catch(() => {});
  const heic = await b.ev(`(() => { const d = ${E}.S.doc; return d ? [d.w, d.h, d.layers.length] : null; })()`);
  check('a HEIC photo opens as a 1200 × 800 document', JSON.stringify(heic) === '[1200,800,1]', J(heic));

  /* ---- dark theme contrast (the default), then light */
  {
    let low = [], n = 0;
    for (const name of ['Move', 'Adjust', 'Filters', 'Layers']) {
      await b.ev(`__T.tab(${J(name)})`).catch(() => {}); await sleep(350);
      const c = await evj(CONTRAST); n += c.checked; low = low.concat(c.low.map((l) => ({ panel: name, ...l })));
    }
    check('dark theme: all text meets WCAG contrast', low.length === 0 && n > 60, `${n} items; ${J(low.slice(0, 8))}`);
  }

  /* ---- light theme inside the shell */
  await b.ev(`(async () => { const E = __T.ed(); const dt = await ${fileExpr('x', '"#c33"')}; })()`).catch(() => {});
  await b.ev(`document.querySelector('#theme-toggle').click()`);
  // The colours are read only after the cross-fade; on a busy machine it starts late.
  for (let i = 0; i < 60; i++) { await sleep(150); if (i > 2 && await b.ev(`document.documentElement.getAttribute('data-theme') === 'light' && !document.documentElement.classList.contains('theme-fading')`)) break; }
  await sleep(300);
  const theme = await b.ev(`document.documentElement.getAttribute('data-theme')`);
  check('the shell theme toggle switches to light', theme === 'light', String(theme));
  const tools = [['Move', 'Move'], ['Adjust', 'Adjust'], ['Filters', 'Filters'], ['Layers', 'Layers']];
  let all = [], checkedTotal = 0;
  for (const [id, name] of tools) {
    await b.ev(`__T.tab(${J(name)})`).catch(() => {}); await sleep(350);
    const c = await evj(CONTRAST);
    note(`${name} panel (light): ${c.checked} text items checked, ${c.low.length} below contrast`);
    checkedTotal += c.checked;
    all = all.concat(c.low.map((l) => ({ panel: name, ...l })));
  }
  check('light theme: all text meets WCAG contrast (4.5, large text 3)', all.length === 0 && checkedTotal > 60, `${checkedTotal} items; ${J(all.slice(0, 8))}`);
  const lightBg = (await evj(CONTRAST)).bg;
  note(`light editor background rgb(${lightBg.join(',')})`);
  check('light theme: the editor background is light', lightBg.every((v) => v > 200), J(lightBg));
  if (shotDir) await b.shot(`${shotDir}/light-1440-layers.png`);
  await b.ev(`__T.tab('Adjust')`); await sleep(300);
  if (shotDir) await b.shot(`${shotDir}/light-1440-adjust.png`);
  // The same at phone width.
  await b.size(390, 844, true); await sleep(700);
  await b.ev(`__T.tab('Adjust')`).catch(() => {}); await sleep(400);
  const cm = await evj(CONTRAST);
  note(`phone, light: ${cm.checked} text items, ${cm.low.length} low`);
  check('light theme at 390 px: all text meets contrast', cm.low.length === 0 && cm.checked > 15, J(cm.low.slice(0, 8)));
  const ov = await evj(`(() => { const e = document.querySelector('.ed-image'); const bad = [...e.querySelectorAll('*')].filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(n).position !== 'fixed' && !n.closest('.ed-image-tools, .ed-image-panel, .ed-image-insp, [class*=scroll]'); }).map((n) => n.className).slice(0, 5); return { sw: document.documentElement.scrollWidth, iw: innerWidth, bad }; })()`);
  check('at 390 px nothing pokes out of the screen sideways', ov.sw <= ov.iw + 1 && ov.bad.length === 0, J(ov));
  if (shotDir) await b.shot(`${shotDir}/light-390-adjust.png`);
  await b.ev(`__T.tab('Layers')`).catch(() => {}); await sleep(400);
  if (shotDir) await b.shot(`${shotDir}/light-390-layers.png`);
} catch (e) {
  check('the run finished', false, String((e && e.stack) || e));
}
t.finish(b);
