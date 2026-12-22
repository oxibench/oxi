// Checks for the image editor's design features, driven through the UI in headless Chrome:
//   layer effects (drop shadow, glow, outline, looks, effect reuse on moves), text (curve, caps, underline, strike, hollow,
//   text styles, wrapping at a set width), shapes (triangle, polygon, star, heart, speech bubble, rounded corners, dashed outlines), crop presets
//   for social sizes, rulers and guides, export presets and target file size, Photoshop-style shortcuts, your own fonts,
//   a scan for cut-off labels and unnamed controls, and a 390 × 844 touch pass.
// Each feature: the pixels of a real export (or the layer model) after using it, then undo / redo where it applies.
//   PORT=8331 node site/scripts/serve.mjs &   BASE=http://localhost:8331/ node site/scripts/dev/image-editor-design.mjs [section...]
// Sections: effects text wrap shapes crop guides export keys fonts layout hostile phone. No argument runs all.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, makeRunner, openImage, sleep, start } from './image-editor-lib.mjs';

const only = process.argv.slice(2);
const want = (s) => !only.length || only.includes(s);
const tmpDirs = [];
const mkProfile = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `oxi-imged-design-${tag}-`)); tmpDirs.push(d); return d; };
const cleanup = () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } } };
process.on('exit', cleanup);
const J = (s) => JSON.stringify(s);
const META = 4, SHIFT = 8, ALT = 1;

let b = await launch({ width: 1440, height: 900, scheme: 'dark', profile: mkProfile('desk') });
const t = makeRunner('design');
const { check, note } = t;
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify((${expr}) ?? null)`));
const idle = () => b.until(`!document.querySelector('.ed-image.is-busy')`, 30000);
const snap = async (key = 'img') => { await idle(); await b.ev('__T.frames(2)'); return b.ev(`__T.snap({}, ${J(key)})`); };
const px = (x, y, key = 'img') => evj(`__T.at(${x}, ${y}, ${J(key)})`);
const doc = (expr) => evj(`(() => { const D = ${E}.S.doc; return ${expr}; })()`);
const histLabel = () => b.ev(`${E}.S.hist[${E}.S.hi].label`);
const undo = async () => { await b.key('z', { modifiers: META }); await sleep(150); };
const redo = async () => { await b.key('z', { modifiers: META | SHIFT }); await sleep(150); };
const key = async (k, modifiers = 0) => { await b.key(k, modifiers ? { modifiers } : { text: k }); await sleep(120); };
const click = (sel) => b.ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`);
const near = (p, q, tol = 12) => p && q && [0, 1, 2].every((i) => Math.abs(p[i] - q[i]) <= tol);
const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
/** Put a layer straight into the document, select it and make one history step. */
const addLayer = (o, label = 'Add layer') => b.ev(`(() => { const E = ${E}, D = E.S.doc;
  const L = Object.assign({ id: 'L' + Math.random().toString(36).slice(2, 8), visible: true, locked: false, opacity: 1, blend: 'source-over', rot: 0, flipX: false, flipY: false }, ${J(o)});
  D.layers.push(L); E.S.sel = L.id; E.commit(${J(label)}); return L.id; })()`);
const rect = (x, y, w, h, color = '#e02020', extra = {}) => ({ type: 'shape', name: 'Rectangle', kind: 'rect', x, y, w, h, fill: { on: true, color }, stroke: { on: false, color: '#ffffff', width: 6 }, radius: 0, ...extra });
/** Pixels of the export whose colour is within tol of c, inside a rectangle. */
const countNear = (c, x0, y0, x1, y1, tol = 40) => evj(`(() => { const I = __T.img; let n = 0; for (let y = ${y0}; y < ${y1}; y++) for (let x = ${x0}; x < ${x1}; x++) { const i = (y * I.width + x) * 4; if (Math.abs(I.data[i] - ${c[0]}) <= ${tol} && Math.abs(I.data[i + 1] - ${c[1]}) <= ${tol} && Math.abs(I.data[i + 2] - ${c[2]}) <= ${tol}) n++; } return n; })()`);
/** Change the selected text layer: assign props, then type the text in the panel's text box (which refits the box). */
const editText = async (props, text) => {
  await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.type === 'text'); Object.assign(L, ${J(props)}); E.S.sel = L.id; E.renderPanel(); })()`);
  await b.ev(`(() => { const ta = document.querySelector('.ed-image-ta'); ta.value = ${J(text)}; ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new Event('change')); })()`);
  await sleep(150);
};
const OVERFLOW_SCAN = `(async () => { const E = ${E}; const out = [];
  const D = E.S.doc; D.layers.push({ id: 'shx', type: 'shape', name: 'Rectangle', kind: 'rect', visible: true, locked: false, opacity: 1, blend: 'source-over', x: D.w / 2, y: D.h / 2, w: D.w / 4, h: D.h / 4, rot: 0, fill: { on: true, color: '#ff0000' }, stroke: { on: false, color: '#ffffff', width: 4 }, radius: 0 },
    { id: 'txx', type: 'text', name: 'Text', text: 'Hi', font: 'System', size: 40, weight: 700, color: '#ffffff', align: 'center', lineHeight: 1.2, letterSpacing: 0, stroke: { on: false, color: '#000000', width: 2 }, shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0 }, bg: { on: false, color: '#000000' }, visible: true, locked: false, opacity: 1, blend: 'source-over', x: D.w / 3, y: D.h / 3, w: 60, h: 50, rot: 0 });
  E.commit('Layout check');
  const scan = (tag) => { for (const el of document.querySelectorAll('.ed-image-panel button, .ed-image-panel .ed-image-lbl, .ed-image-panel label, .ed-image-panel summary span')) { const t = el.matches('button') ? (el.querySelector('span:not(.ed-image-lookic):not(.ed-image-tlookic)') || el) : el; if (t.offsetParent && t.scrollWidth > t.clientWidth + 1 && t.clientWidth > 0) out.push(tag + ': ' + el.textContent.trim().slice(0, 40) + ' ' + t.scrollWidth + '>' + t.clientWidth); } };
  for (const [sel, tools] of [[null, ['move', 'select', 'crop', 'text', 'shape', 'brush', 'eraser', 'fill', 'retouch', 'redact', 'picker']], ['shx', ['move', 'shape']], ['txx', ['move', 'text']]]) {
    for (const tool of tools) { E.S.sel = sel || E.S.doc.layers[0].id; E.setTool(tool); E.S.tab = 'tool'; E.renderPanel(); for (const d of document.querySelectorAll('.ed-image-panel details')) d.open = true; await new Promise((r) => setTimeout(r, 30)); scan((sel || 'photo') + '/' + tool); if (tool === 'crop') { E.S.crop = null; } }
  }
  E.setTool('move');
  for (const tab of ['adjust', 'filters', 'layers']) { E.S.tab = tab; E.renderPanel(); for (const d of document.querySelectorAll('.ed-image-panel details')) d.open = true; await new Promise((r) => setTimeout(r, 30)); scan(tab); }
  E.S.tab = 'tool'; E.renderPanel();
  return out; })()`;
/** A tiny valid TrueType font made here: every printable ASCII character is one solid block 900 × 700 units. */
function blockFont(family = 'Blocky Test') {
  const be = (n, bytes) => { const a = []; for (let i = bytes - 1; i >= 0; i--) a.push((n >>> (i * 8)) & 255); return a; };
  const u16 = (n) => be(n & 0xffff, 2), i16 = (n) => be(n < 0 ? n + 65536 : n, 2), u32 = (n) => be(n >>> 0, 4);
  const pad4 = (a) => { while (a.length % 4) a.push(0); return a; };
  const glyph = [...i16(1), ...i16(50), ...i16(0), ...i16(950), ...i16(700), ...u16(3), ...u16(0), 1, 1, 1, 1, ...i16(50), ...i16(0), ...i16(900), ...i16(0), ...i16(0), ...i16(700), ...i16(0), ...i16(-700)];
  while (glyph.length % 4) glyph.push(0);
  const ids = []; for (let c = 0x20; c <= 0x7e; c++) ids.push(...u16(1));
  const sub = [...u16(4), ...u16(16 + 16 + ids.length - 2), ...u16(0), ...u16(4), ...u16(4), ...u16(1), ...u16(0), ...u16(0x7e), ...u16(0xffff), ...u16(0), ...u16(0x20), ...u16(0xffff), ...i16(0), ...i16(1), ...u16(4), ...u16(0), ...ids];
  sub.splice(2, 2, ...u16(sub.length));
  const cmap = [...u16(0), ...u16(1), ...u16(3), ...u16(1), ...u32(12), ...sub];
  const str = (t) => { const a = []; for (const ch of t) a.push(...u16(ch.charCodeAt(0))); return a; };
  const names = [[1, family], [2, 'Regular'], [4, family], [6, family.replace(/\s+/g, '')]];
  let off = 0; const recs = [], strs = [];
  for (const [id, t] of names) { const b = str(t); recs.push(...u16(3), ...u16(1), ...u16(0x409), ...u16(id), ...u16(b.length), ...u16(off)); strs.push(...b); off += b.length; }
  const name = [...u16(0), ...u16(names.length), ...u16(6 + recs.length), ...recs, ...strs];
  const os2 = [...u16(3), ...i16(900), ...u16(400), ...u16(5), ...u16(0), ...Array(20).fill(0), ...i16(0), ...Array(10).fill(0), ...u32(1), ...u32(0), ...u32(0), ...u32(0), 79, 88, 73, 66, ...u16(0x40), ...u16(0x20), ...u16(0x7e), ...i16(800), ...i16(-200), ...i16(0), ...u16(800), ...u16(200), ...u32(1), ...u32(0), ...i16(500), ...i16(700), ...u16(0), ...u16(32), ...u16(1)];
  const tables = {
    'OS/2': os2,
    cmap,
    glyf: glyph,
    head: [...u32(0x10000), ...u32(0x10000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(0x000b), ...u16(1000), ...Array(16).fill(0), ...i16(0), ...i16(0), ...i16(1000), ...i16(1000), ...u16(0), ...u16(8), ...i16(2), ...i16(0), ...i16(0)],
    hhea: [...u32(0x10000), ...i16(800), ...i16(-200), ...i16(0), ...u16(1000), ...i16(0), ...i16(0), ...i16(950), ...i16(1), ...i16(0), ...i16(0), ...Array(8).fill(0), ...i16(0), ...u16(2)],
    hmtx: [...u16(500), ...i16(0), ...u16(1000), ...i16(50)],
    loca: [...u16(0), ...u16(0), ...u16(glyph.length / 2)],
    maxp: [...u32(0x10000), ...u16(2), ...u16(4), ...u16(1), ...u16(0), ...u16(0), ...u16(2), ...Array(16).fill(0)],
    name,
    post: [...u32(0x30000), ...u32(0), ...i16(-100), ...i16(50), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0)],
  };
  const tags = Object.keys(tables).sort();
  const n = tags.length; let es = 0; while (2 ** (es + 1) <= n) es++;
  const head = [...u32(0x10000), ...u16(n), ...u16(16 * 2 ** es), ...u16(es), ...u16(n * 16 - 16 * 2 ** es)];
  let pos = 12 + 16 * n; const dir = [], body = [];
  for (const tg of tags) {
    const d = tables[tg]; let sum = 0; const p = pad4([...d]);
    for (let i = 0; i < p.length; i += 4) sum = (sum + ((p[i] << 24) | (p[i + 1] << 16) | (p[i + 2] << 8) | p[i + 3])) >>> 0;
    dir.push(...[...tg].map((c) => c.charCodeAt(0)), ...u32(sum), ...u32(pos), ...u32(d.length));
    body.push(...p); pos += p.length;
  }
  return Buffer.from([...head, ...dir, ...body]).toString('base64');
}
const GREY = 'x.fillStyle = "#808080"; x.fillRect(0, 0, w, h);';

try {
  await start(b);

  /* ---------------------------------------------------------------- layer effects */
  if (want('effects')) {
    console.log('-- layer effects');
    await openImage(b, { w: 400, h: 300, name: 'grey.png', draw: GREY });
    const id = await addLayer(rect(200, 150, 100, 60));
    await b.ev(`${E}.setTool('move')`); await sleep(150);
    check('the Move panel has an Effects section with looks', await b.ev(`document.querySelectorAll('.ed-image-look').length === 7`));
    const n0 = await b.ev(`${E}.S.hist.length`);
    await click('.ed-image-look[data-look="sticker"]'); await sleep(200);
    check('Sticker look turns on an outline and a shadow', await b.ev(`(() => { const L = ${E}.S.doc.layers.find((l) => l.id === ${J(id)}); return L.fx && L.fx.stroke.on && L.fx.shadow.on && !L.fx.glow.on; })()`));
    check('  as one history step', (await b.ev(`${E}.S.hist.length`)) === n0 + 1 && /Sticker/.test(await histLabel()), await histLabel());
    await snap();
    let p = await px(256, 150);
    check('  a white outline surrounds the shape in the export', p[0] > 235 && p[1] > 235 && p[2] > 235, J(p));
    p = await px(200, 150);
    check('  the shape itself is unchanged', near(p, [224, 32, 32], 6), J(p));
    p = await px(200, 200);
    check('  the shadow darkens the backdrop below it', lum(p) < 118, J(p));
    p = await px(40, 40);
    check('  far away the backdrop is untouched', near(p, [128, 128, 128], 2), J(p));
    await undo(); await snap();
    p = await px(256, 150);
    check('undo removes the effect', near(p, [128, 128, 128], 2), J(p));
    await redo(); await snap();
    check('redo brings it back', (await px(256, 150))[0] > 235);

    // Hard shadow: offset 12, 12, no blur.
    await click('.ed-image-look[data-look="hard"]'); await sleep(200); await snap();
    p = await px(255, 185);
    check('Hard shadow: a sharp dark copy offset down and right', lum(p) < 40, J(p));
    p = await px(145, 150);
    check('  nothing up and left of the shape', near(p, [128, 128, 128], 3), J(p));
    // Drop shadow controls: offset X slider moves the shadow.
    check('  the Drop shadow switch shows its controls', await b.ev(`[...document.querySelectorAll('.ed-image-fxbody .ed-image-lbl')].some((l) => l.textContent.trim() === 'Offset X')`));
    await b.ev(`__T.setRange('Offset X', -30)`); await sleep(200); await snap();
    p = await px(125, 185);
    check('  Offset X −30 moves the shadow to the left', lum(p) < 40, J(p));
    check('  slider edits are history steps', /Shadow offset/.test(await histLabel()), await histLabel());

    // Glow.
    await click('.ed-image-look[data-look="glow"]'); await sleep(200); await snap();
    p = await px(256, 150);
    check('Glow: warm light just outside the edge', p[0] > 150 && p[1] > 140 && p[2] < p[0], J(p));
    p = await px(330, 150);
    check('  fading out further away', near(p, [128, 128, 128], 12), J(p));

    // Layer opacity applies to the effects too.
    await click('.ed-image-look[data-look="outline"]'); await sleep(200);
    await b.ev(`(() => { const L = ${E}.S.doc.layers.find((l) => l.id === ${J(id)}); L.opacity = 0.5; ${E}.commit('Layer opacity'); })()`); await sleep(150);
    await snap();
    p = await px(253, 150);
    check('Outline look is dark and the layer opacity fades it too', p[0] > 50 && p[0] < 100, J(p));

    // None removes everything.
    await click('.ed-image-look[data-look="none"]'); await sleep(200); await snap();
    check('None removes the effects', (await doc(`D.layers.find((l) => l.id === ${J(id)}).fx`)) === null && near(await px(253, 150), [128, 128, 128], 2));

    // The outline follows the picture's shape, not its box: a transparent PNG with a disc.
    await openImage(b, { w: 400, h: 300, name: 'grey2.png', draw: GREY });
    await b.ev(`(async () => { const f = await __T.file('disc.png', 200, 200, 'x.fillStyle = "#2050e0"; x.beginPath(); x.arc(100, 100, 60, 0, 7); x.fill();'); __T.drop(f); })()`);
    await b.until(`${E}.S.doc.layers.length === 2 && !document.querySelector('.ed-image.is-busy')`, 30000); await sleep(200);
    const disc = await b.ev(`${E}.S.doc.layers[1].id`);
    const dl = await evj(`(() => { const L = ${E}.S.doc.layers[1]; return { x: L.x, y: L.y, w: L.w }; })()`);
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(disc)}; E.setTool('move'); E.renderPanel(); })()`); await sleep(150);
    await click('.ed-image-look[data-look="outline"]'); await sleep(200);
    // Make the outline white and wide enough to measure.
    await b.ev(`(() => { const L = ${E}.S.doc.layers[1]; L.fx.stroke.color = '#ffffff'; L.fx.stroke.width = 10; ${E}.commit('Outline colour'); })()`);
    await snap();
    const s = dl.w / 200, cx = Math.round(dl.x), cy = Math.round(dl.y), r = 60 * s;
    p = await px(Math.round(cx + r + 5), cy);
    check('an outline on a cut-out follows the disc (right edge)', p[0] > 220 && p[2] > 220, J(p));
    p = await px(Math.round(cx + 0.95 * 100 * s), Math.round(cy + 0.95 * 100 * s));
    check('  and does not draw the transparent corner of the picture', near(p, [128, 128, 128], 3), J(p));
    note(`disc layer ${J(dl)}`);

    // A wide outline is round at the corners (a distance, not a bigger box), as in other editors.
    const wide = await addLayer(rect(200, 150, 100, 60, '#e02020', { fx: { stroke: { on: true, color: '#ffffff', width: 30, opacity: 1 } } }), 'Wide outline');
    await snap();
    check('a 30 px outline reaches 28 px out at the corner diagonal', (await px(250 + 20, 180 + 20))[2] > 220, J(await px(270, 200)));
    check('  but not 34 px out (the corner is round, not square)', near(await px(250 + 24, 180 + 24), [128, 128, 128], 30), J(await px(274, 204)));
    check('  and is the full 30 px along an edge', (await px(250 + 28, 150))[2] > 220 && near(await px(250 + 33, 150), [128, 128, 128], 30), J([await px(278, 150), await px(283, 150)]));

    // Moving a layer with effects reuses the finished effect picture, and the result matches a fresh render.
    const prevPx = `(() => { const c = ${E}.docCanvas; return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; })()`;
    const fresh = `(async () => { const E = ${E}; E.fxState().cache.clear(); E.undo(); E.redo(); await __T.frames(2); })()`;
    await b.ev('__T.frames(2)');
    await b.ev(`void (window.__fxg = [...${E}.fxState().cache.entries()].find(([k]) => k.startsWith(${J(wide)}))?.[1].g || null)`);
    check('the live preview keeps the finished effects of a shape', await b.ev('Boolean(window.__fxg)'));
    await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(wide)}); L.x -= 13; L.y += 7; E.commit('Move'); })()`); await b.ev('__T.frames(2)');
    check('  moving the layer draws the same effect picture again instead of redoing it', await b.ev(`[...${E}.fxState().cache.entries()].find(([k]) => k.startsWith(${J(wide)}))?.[1].g === window.__fxg`));
    await b.ev(`void (window.__pa = ${prevPx})`); await b.ev(fresh); await b.ev(`void (window.__pb = ${prevPx})`);
    const moved = await b.ev(`(() => { let d = 0; for (let i = 0; i < __pa.length; i++) d = Math.max(d, Math.abs(__pa[i] - __pb[i])); return d; })()`);
    check('  and the moved picture is identical to a fresh render', moved <= 2, `max difference ${moved}`);
    // Dragging an effect slider draws a quick draft; letting go draws full quality.
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(wide)}; E.setTool('move'); E.renderPanel(); })()`); await sleep(150);
    const wsl = `[...document.querySelectorAll('.ed-image-fxbody .ed-image-slider')].find((r) => r.querySelector('.ed-image-lbl').textContent.trim() === 'Width').querySelector('input[type=range]')`;
    // (Read in the same step as the input: the draft ends by itself 400 ms after the last input.)
    check('while an effect slider is dragged the effects are drafted', await b.ev(`(() => { const r = ${wsl}; r.value = '24'; r.dispatchEvent(new Event('input', { bubbles: true })); return ${E}.fxState().draft === true; })()`));
    await b.ev(`(() => { const r = ${wsl}; r.dispatchEvent(new Event('change', { bubbles: true })); })()`); await b.ev('__T.frames(2)');
    check('  letting go returns to full quality', await b.ev(`${E}.fxState().draft === false`));
    await b.ev(`void (window.__pa = ${prevPx})`); await b.ev(fresh); await b.ev(`void (window.__pb = ${prevPx})`);
    const settled = await b.ev(`(() => { let d = 0; for (let i = 0; i < __pa.length; i++) d = Math.max(d, Math.abs(__pa[i] - __pb[i])); return d; })()`);
    check('  and the picture then matches a fresh full render', settled <= 2, `max difference ${settled}`);
    check('  the slider edit is one history step', /Outline width/.test(await histLabel()), await histLabel());
  }

  /* ---------------------------------------------------------------- text */
  if (want('text')) {
    console.log('-- text');
    await openImage(b, { w: 800, h: 400, name: 'text.png', draw: GREY });
    await b.ev(`${E}.setTool('text')`);
    const [tx, ty] = await b.ev(`__T.screen(400, 200)`);
    await b.click(tx, ty); await sleep(200); await b.type('Hello world'); await b.key('Escape'); await sleep(300);
    const tid = await b.ev(`${E}.S.sel`);
    const L0 = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('a text layer was added', L0 && L0.text === 'Hello world', J(L0 && L0.text));
    check('the text panel offers 8 text styles', await b.ev(`document.querySelectorAll('.ed-image-tlook').length === 8`));
    check('  exactly one style is marked as current', await b.ev(`document.querySelectorAll('.ed-image-tlook[aria-pressed="true"]').length === 1`));
    const flat = { w: L0.w, h: L0.h };
    await b.ev(`__T.setRange('Curve', 60)`); await sleep(200);
    const Lc = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('Curve 60 bends the text: the box gets taller', Lc.curve === 60 && Lc.h > flat.h * 1.4, J([flat, { w: Lc.w, h: Lc.h }]));
    check('  as a history step', /Curve/.test(await histLabel()), await histLabel());
    await editText({ color: '#ffffff', shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0 }, size: 60 }, 'ARCHED TEXT ON TOP');
    await snap();
    const box = await doc(`(() => { const L = D.layers.find((l) => l.type === 'text'); return { x0: Math.round(L.x - L.w / 2), y0: Math.round(L.y - L.h / 2), x1: Math.round(L.x + L.w / 2), y1: Math.round(L.y + L.h / 2) }; })()`);
    const w3 = Math.round((box.x1 - box.x0) / 3), h3 = Math.round((box.y1 - box.y0) / 3);
    const top = await countNear([255, 255, 255], box.x0 + w3, box.y0, box.x1 - w3, box.y0 + h3, 30);
    const midBottom = await countNear([255, 255, 255], box.x0 + w3, box.y1 - h3, box.x1 - w3, box.y1, 30);
    const corners = await countNear([255, 255, 255], box.x0, box.y1 - h3, box.x0 + w3, box.y1, 30);
    check('  an upward arc: letters across the top middle, none in the bottom middle, some in the lower corners', top > 100 && midBottom < 10 && corners > 50, J({ top, midBottom, corners, box }));
    await b.ev(`__T.setRange('Curve', -60)`); await sleep(200); await snap();
    const box2 = await doc(`(() => { const L = D.layers.find((l) => l.type === 'text'); return { x0: Math.round(L.x - L.w / 2), y0: Math.round(L.y - L.h / 2), x1: Math.round(L.x + L.w / 2), y1: Math.round(L.y + L.h / 2) }; })()`);
    const ww3 = Math.round((box2.x1 - box2.x0) / 3), hh3 = Math.round((box2.y1 - box2.y0) / 3);
    const top2 = await countNear([255, 255, 255], box2.x0 + ww3, box2.y0, box2.x1 - ww3, box2.y0 + hh3, 30);
    const bot2 = await countNear([255, 255, 255], box2.x0 + ww3, box2.y1 - hh3, box2.x1 - ww3, box2.y1, 30);
    check('Curve −60 bends it the other way (a smile)', bot2 > 100 && top2 < 10, J({ top2, bot2 }));
    await b.ev(`__T.setRange('Curve', 0)`); await sleep(200);
    const Lz = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('Curve 0 restores the straight box', Lz.curve === 0 && Lz.h < Lz.size * 1.5, J({ h: Lz.h, size: Lz.size }));

    // All capitals: the text model keeps the typed case; the box gets wider.
    await editText({}, 'hello');
    const wLower = await doc(`D.layers.find((l) => l.type === 'text').w`);
    check('the Style row has italic, underline, strike-through and capitals', await b.ev(`['Italic', 'Underline', 'Strike-through', 'All capitals'].every((n) => document.querySelector('.ed-image-ib[aria-label="' + n + '"]'))`));
    await click('.ed-image-ib[aria-label="All capitals"]'); await sleep(200);
    const Lcap = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('All capitals widens the text and keeps what was typed', Lcap.caps === true && Lcap.text === 'hello' && Lcap.w > wLower * 1.1, J([wLower, Lcap.w]));
    check('  and is pressed', await b.ev(`document.querySelector('.ed-image-ib[aria-label="All capitals"]').getAttribute('aria-pressed') === 'true'`));

    // Underline / strike: compare a band below the letters and through their middle.
    await editText({ size: 80, caps: false, color: '#ffffff', stroke: { on: false, color: '#000000', width: 2 } }, 'mmmm');
    const bx = await doc(`(() => { const L = D.layers.find((l) => l.type === 'text'); return { x: Math.round(L.x), y: Math.round(L.y), w: Math.round(L.w), size: L.size }; })()`);
    await snap('plain');
    await click('.ed-image-ib[aria-label="Underline"]'); await sleep(200); await snap('under');
    await click('.ed-image-ib[aria-label="Strike-through"]'); await sleep(200); await snap('strike');
    const band = (k, dy) => evj(`(() => { const I = __T[${J(k)}]; let n = 0; const y = ${bx.y} + Math.round(${dy}); for (let x = ${bx.x - Math.round(bx.w / 2) + 10}; x < ${bx.x + Math.round(bx.w / 2) - 10}; x++) { const i = (y * I.width + x) * 4; if (I.data[i] > 220 && I.data[i + 1] > 220) n++; } return n; })()`);
    const bandW = bx.w - 20;
    const u0 = await band('plain', bx.size * 0.36), u1 = await band('under', bx.size * 0.36);
    check('Underline draws a line below the letters', u0 < bandW * 0.3 && u1 > bandW * 0.9, J({ u0, u1, bandW }));
    const s0 = await band('under', bx.size * 0.04 - bx.size * 0.2), s1 = await band('strike', bx.size * 0.04);
    const g1 = await band('strike', bx.size * 0.36);
    check('Strike-through draws a line through them instead', s1 > bandW * 0.9 && g1 < bandW * 0.3, J({ s0, s1, g1 }));
    check('  Underline is no longer pressed', await b.ev(`document.querySelector('.ed-image-ib[aria-label="Underline"]').getAttribute('aria-pressed') === 'false'`));

    // Hollow letters: far fewer filled pixels, but an outline.
    await editText({ deco: 'none', weight: 900, size: 100 }, 'HOLLOW');
    await snap();
    const hb = await doc(`(() => { const L = D.layers.find((l) => l.type === 'text'); return [Math.round(L.x - L.w / 2), Math.round(L.y - L.h / 2), Math.round(L.x + L.w / 2), Math.round(L.y + L.h / 2)]; })()`);
    const filled = await countNear([255, 255, 255], ...hb, 30);
    await click('.ed-image-tlook[data-look="hollow"]'); await sleep(250); await snap();
    const hollow = await countNear([255, 255, 255], ...hb, 30);
    check('Hollow style keeps only the outline of the letters', hollow > 200 && hollow < filled * 0.6, J({ filled, hollow }));
    check('  and is marked as the current style', await b.ev(`document.querySelector('.ed-image-tlook[aria-pressed="true"]').dataset.look === 'hollow'`));
    await click('.ed-image-tlook[data-look="splice"]'); await sleep(250); await snap();
    const splice = await doc(`D.layers.find((l) => l.type === 'text')`);
    const orange = await countNear([242, 120, 66], ...hb, 40);
    check('Splice: hollow letters with a solid offset copy in a second colour', splice.hollow && splice.shadow.on && splice.shadow.blur === 0 && orange > 300, J({ orange }));
    await click('.ed-image-tlook[data-look="neon"]'); await sleep(250); await snap();
    const neon = await doc(`D.layers.find((l) => l.type === 'text')`);
    const pink = await evj(`__T.at(${hb[0] - 4}, ${Math.round((hb[1] + hb[3]) / 2)})`);
    check('Neon: a coloured glow and a light tint of the colour', neon.fx && neon.fx.glow.on && !neon.hollow && pink[0] > pink[1] + 20, J({ glow: neon.fx && neon.fx.glow, pink }));
    await click('.ed-image-tlook[data-look="pill"]'); await sleep(250);
    const pill = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('Pill: a background behind the text, the glow off', pill.bg.on && !(pill.fx && pill.fx.glow.on), J(pill.bg));
    await click('.ed-image-tlook[data-look="plain"]'); await sleep(250);
    const plain = await doc(`D.layers.find((l) => l.type === 'text')`);
    check('Plain turns every effect off', !plain.bg.on && !plain.shadow.on && !plain.stroke.on && !plain.hollow, J(plain));
    await undo();
    check('undo restores the pill', (await doc(`D.layers.find((l) => l.type === 'text').bg.on`)) === true);
    // A new text layer after the defaults
    note(`text layer ${tid}`);
  }

  /* ---------------------------------------------------------------- shapes */
  if (want('shapes')) {
    console.log('-- shapes');
    await openImage(b, { w: 600, h: 400, name: 'shapes.png', draw: GREY });
    await b.ev(`${E}.setTool('shape')`); await sleep(150);
    check('the shape tool offers 9 shapes', await b.ev(`document.querySelectorAll('.ed-image-seg--wrap .ed-image-segb').length === 9`));
    await b.ev(`__T.click('.ed-image-segb[aria-label="Star"]')`); await sleep(150);
    check('  picking Star shows Points and Inner size', await b.ev(`['Points', 'Inner size'].every((n) => [...document.querySelectorAll('.ed-image-slider label')].some((l) => l.textContent.trim() === n))`));
    // Draw a star by dragging.
    const [a1, a2] = await b.ev(`__T.screen(100, 100)`), [c1, c2] = await b.ev(`__T.screen(300, 300)`);
    await b.drag(a1, a2, c1, c2); await sleep(250);
    const st = await doc(`D.layers[D.layers.length - 1]`);
    check('dragging draws a star layer', st && st.type === 'shape' && st.kind === 'star' && st.name.startsWith('Star') && Math.abs(st.w - 200) < 4, J(st && { kind: st.kind, name: st.name, w: st.w }));
    await b.ev(`(() => { const L = ${E}.S.doc.layers[${E}.S.doc.layers.length - 1]; L.fill = { on: true, color: '#e02020' }; L.stroke.on = false; L.radius = 0; ${E}.commit('Fill colour'); })()`);
    await snap();
    check('  its centre is filled', near(await px(200, 205), [224, 32, 32], 6), J(await px(200, 205)));
    check('  the tip at the top is filled', near(await px(200, 112), [224, 32, 32], 6), J(await px(200, 112)));
    check('  between two points is empty', near(await px(140, 120), [128, 128, 128], 4), J(await px(140, 120)));
    await b.ev(`__T.setRange('Inner size', 90)`); await sleep(200); await snap();
    check('Inner size 90 % fills the gap between the points', near(await px(140, 140), [224, 32, 32], 8), J(await px(140, 140)));
    await b.ev(`__T.setRange('Points', 8)`); await sleep(200);
    check('  Points 8 is stored and a history step', (await doc(`D.layers[D.layers.length - 1].points`)) === 8 && /Star points/.test(await histLabel()));

    const kinds = await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers[E.S.doc.layers.length - 1]; E.S.sel = L.id; E.renderPanel(); return true; })()`);
    const shapeAt = async (kind, probes) => {
      await b.ev(`__T.click('.ed-image-segb[aria-label=${J({ triangle: 'Triangle', polygon: 'Polygon', heart: 'Heart', bubble: 'Speech bubble', ellipse: 'Ellipse', rect: 'Rectangle', star: 'Star' }[kind])}]')`); await sleep(200);
      await snap();
      const res = [];
      for (const [x, y, inside] of probes) { const p = await px(x, y); res.push(inside ? near(p, [224, 32, 32], 8) : near(p, [128, 128, 128], 4)); }
      return res;
    };
    let r = await shapeAt('triangle', [[200, 290, true], [110, 110, false], [290, 110, false], [200, 112, true]]);
    check('Triangle: point at the top, base at the bottom', r.every(Boolean), J(r));
    check('  the layer is renamed to match', (await doc(`D.layers[D.layers.length - 1].name`)) === 'Triangle');
    r = await shapeAt('polygon', [[200, 200, true], [104, 104, false], [296, 296, false], [102, 200, true]]);
    check('Polygon (6 sides): flat sides left and right, cut corners', r.every(Boolean), J(r));
    await b.ev(`__T.setRange('Sides', 4)`); await sleep(200); await snap();
    check('  Sides 4 makes a diamond', near(await px(200, 104), [224, 32, 32], 8) && near(await px(110, 110), [128, 128, 128], 4));
    r = await shapeAt('heart', [[200, 290, true], [200, 104, false], [140, 150, true], [260, 150, true], [110, 290, false]]);
    check('Heart: two lobes, a dip at the top, a point at the bottom', r.every(Boolean), J(r));
    r = await shapeAt('bubble', [[200, 150, true], [250, 280, false], [134, 285, true]]);
    check('Speech bubble: a body and a tail at the lower left', r.every(Boolean), J(r));
    // Rounded corners on a rectangle.
    r = await shapeAt('rect', [[102, 102, true]]);
    await b.ev(`__T.setRange('Corner radius', 60)`); await sleep(200); await snap();
    check('Corner radius rounds the rectangle', near(await px(104, 104), [128, 128, 128], 4) && near(await px(200, 104), [224, 32, 32], 8));
    // Dashed outline.
    await b.ev(`(() => { const L = ${E}.S.doc.layers[${E}.S.doc.layers.length - 1]; L.radius = 0; L.fill.on = false; L.stroke = { on: true, color: '#ffffff', width: 6, dash: 'solid' }; ${E}.commit('Outline'); ${E}.renderPanel(); })()`); await sleep(150);
    await snap('solid');
    const edge = (k) => evj(`(() => { const I = __T[${J(k)}]; let on = 0, n = 0; for (let x = 120; x < 280; x++) { const i = (100 * I.width + x) * 4; n++; if (I.data[i] > 200) on++; } return on / n; })()`);
    const solid = await edge('solid');
    await b.ev(`__T.click('.ed-image-segb', 'Dashed')`); await sleep(200); await snap('dash');
    const dash = await edge('dash');
    await b.ev(`__T.click('.ed-image-segb', 'Dotted')`); await sleep(200); await snap('dot');
    const dot = await edge('dot');
    check('Dashed and dotted outlines leave gaps along the edge', solid > 0.95 && dash > 0.4 && dash < 0.8 && dot > 0.15 && dot < 0.6, J({ solid, dash, dot }));
    check('  as a history step', /Line style/.test(await histLabel()), await histLabel());
    void kinds;
  }

  /* ---------------------------------------------------------------- crop presets */
  if (want('crop')) {
    console.log('-- crop to social and print sizes');
    await openImage(b, { w: 2000, h: 1500, name: 'wide.png', draw: 'x.fillStyle = "rgb(220,30,30)"; x.fillRect(0, 0, w / 2, h); x.fillStyle = "rgb(30,60,220)"; x.fillRect(w / 2, 0, w / 2, h);' });
    const sid = await addLayer(rect(1000, 750, 200, 200, '#20c020', { fx: { shadow: { on: true, color: '#000000', blur: 20, x: 0, y: 40, opacity: 0.5 } } }));
    await b.ev(`${E}.setTool('crop')`); await sleep(200);
    check('the crop panel lists social and print sizes', await b.ev(`(() => { const s = document.querySelector('select[aria-label="Crop to a size"]'); return Boolean(s) && s.querySelectorAll('option').length > 20 && [...s.querySelectorAll('optgroup')].map((g) => g.label).join() === 'Social,Print (300 dpi),Screens'; })()`));
    const pick = (name) => b.ev(`(() => { const s = document.querySelector('select[aria-label="Crop to a size"]'); s.value = ${J(name)}; s.dispatchEvent(new Event('change')); return s.value; })()`);
    await pick('Instagram portrait'); await sleep(200);
    const cr = await evj(`${E}.S.crop.rect`);
    check('Instagram portrait sets a 4:5 frame as large as fits', Math.abs(cr.w / cr.h - 0.8) < 0.01 && Math.abs(cr.h - 1500) < 1, J(cr));
    check('  the note says the exact output size', await b.ev(`/exactly 1080 × 1350 px/.test(document.querySelector('.ed-image-sizenote').textContent) && !document.querySelector('.ed-image-sizenote').classList.contains('is-warn')`));
    check('  and the select keeps the choice after the panel redraws', await b.ev(`document.querySelector('select[aria-label="Crop to a size"]').value === 'Instagram portrait'`));
    await b.key('Enter'); await sleep(300);
    const D = await doc(`({ w: D.w, h: D.h })`);
    check('Apply makes the document exactly 1080 × 1350', D.w === 1080 && D.h === 1350, J(D));
    check('  as one history step named for the size', (await histLabel()) === 'Crop to Instagram portrait', await histLabel());
    const S1 = await doc(`D.layers.find((l) => l.id === ${J(sid)})`);
    check('  layers are scaled with it, effects included', Math.abs(S1.w - 200 * 1080 / 1200) < 1 && Math.abs(S1.fx.shadow.y - 40 * 1080 / 1200) < 0.5, J({ w: S1.w, y: S1.fx.shadow.y }));
    const [ew, eh] = await snap();
    check('  the export is 1080 × 1350', ew === 1080 && eh === 1350, J([ew, eh]));
    check('  the centre crop keeps red on the left and blue on the right', near(await px(100, 100), [220, 30, 30], 6) && near(await px(1000, 100), [30, 60, 220], 6));
    await undo();
    check('undo restores 2000 × 1500', J(await doc(`[D.w, D.h]`)) === J([2000, 1500]));
    await b.ev(`${E}.setTool('crop')`); await sleep(200);
    await pick('4K UHD'); await sleep(200);
    check('a size larger than the photo warns that it will be enlarged', await b.ev(`(() => { const n = document.querySelector('.ed-image-sizenote'); return n.classList.contains('is-warn') && /enlarged/.test(n.textContent); })()`));
    await pick(''); await sleep(150);
    check('choosing nothing goes back to a free crop', (await b.ev(`${E}.S.crop.aspect`)) === 'free' && await b.ev(`document.querySelector('.ed-image-sizenote').hidden`));
    await b.key('Escape'); await sleep(150);
  }

  /* ---------------------------------------------------------------- rulers and guides */
  if (want('guides')) {
    console.log('-- rulers and guides');
    await openImage(b, { w: 400, h: 300, name: 'guides.png', draw: GREY });
    await b.ev(`${E}.setTool('move')`);
    const cv = await evj(`(() => { const r = document.querySelector('.ed-image-canvas').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
    const stagePx = (sx, sy) => evj(`(() => { const c = document.querySelector('.ed-image-canvas'); const d = window.devicePixelRatio || 1; return [...c.getContext('2d').getImageData(Math.round(${sx} * d), Math.round(${sy} * d), 1, 1).data]; })()`);
    const before = await stagePx(200, 10);
    await key('r', META); await sleep(200);
    check('⌘R shows the rulers', await b.ev(`${E}.set().view.rulers === true`));
    const after = await stagePx(200, 10);
    check('  a ruler is drawn along the top of the stage', J(before) !== J(after), J([before, after]));
    // Drag a horizontal guide out of the top ruler to document y = 100.
    const [gx, gy] = await b.ev(`__T.screen(150, 100)`);
    await b.drag(gx, cv.y + 10, gx, gy, 10); await sleep(200);
    check('dragging out of the top ruler adds a horizontal guide', J(await doc(`D.guides && D.guides.y`)) === J([100]), J(await doc(`D.guides`)));
    check('  as a history step', (await histLabel()) === 'Add guide', await histLabel());
    // A vertical guide near the canvas centre snaps to it (within 6 screen pixels); one at x 120 stays where it is put.
    const z = await b.ev(`${E}.V.z`);
    const [vx] = await b.ev(`__T.screen(${200 + 3 / z}, 100)`);
    await b.drag(cv.x + 10, gy, vx, gy, 10); await sleep(200);
    check('a vertical guide dragged near the centre snaps to x = 200', J(await doc(`D.guides.x`)) === J([200]), J(await doc(`D.guides`)));
    const [v2] = await b.ev(`__T.screen(120, 100)`);
    await b.drag(cv.x + 10, gy, v2, gy, 10); await sleep(200);
    check('  a second one lands at x = 120', J(await doc(`D.guides.x`)) === J([200, 120]), J(await doc(`D.guides`)));
    // A layer moved near the guide snaps its edge to it.
    const id = await addLayer(rect(100, 200, 60, 40));
    const [l1, l2] = await b.ev(`__T.screen(100, 200)`), [m1, m2] = await b.ev(`__T.screen(${150 + 3 / z}, 203)`);
    await b.drag(l1, l2, m1, m2, 12); await sleep(200);
    const Lm = await doc(`D.layers.find((l) => l.id === ${J(id)})`);
    check('a layer dragged near a guide snaps its edge to it', Math.abs(Lm.x - 30 - 120) < 0.01, J({ x: Lm.x, left: Lm.x - 30 }));
    // Move the horizontal guide with the Move tool.
    const [hx, hy] = await b.ev(`__T.screen(330, 100)`), [, hy2] = await b.ev(`__T.screen(330, 150)`);
    await b.drag(hx, hy, hx, hy2, 10); await sleep(200);
    check('the Move tool drags a guide to a new place', J(await doc(`D.guides.y`)) === J([150]), J(await doc(`D.guides`)));
    check('  as a history step', (await histLabel()) === 'Move guide', await histLabel());
    await undo();
    check('undo puts the guide back', J(await doc(`D.guides.y`)) === J([100]));
    await redo();
    // Drop it on the ruler to remove it.
    const [, hy3] = await b.ev(`__T.screen(330, 150)`);
    await b.drag(hx, hy3, hx, cv.y + 8, 10); await sleep(200);
    check('dropping a guide on the ruler removes it', J(await doc(`D.guides.y`)) === J([]) && (await histLabel()) === 'Remove guide', J(await doc(`D.guides`)));
    // Hide guides: no snapping.
    await key(';', META); await sleep(150);
    check('⌘; hides the guides', await b.ev(`${E}.set().view.guides === false`));
    const [n1, n2] = await b.ev(`__T.screen(150, 200)`), [o1, o2] = await b.ev(`__T.screen(${150 + 3 / z}, 220)`);
    await b.drag(n1, n2, o1, o2, 8); await sleep(200);
    const Ln = await doc(`D.layers.find((l) => l.id === ${J(id)})`);
    check('  hidden guides do not snap', Math.abs(Ln.x - 30 - 120) > 0.5, J({ left: Ln.x - 30 }));
    await key(';', META); await sleep(150);
    // Rotating the canvas carries the guides: a vertical guide becomes horizontal.
    await b.ev(`(() => { const E = ${E}; E.S.doc.guides = { x: [100], y: [] }; E.commit('Add guide'); })()`);
    await b.ev(`(() => { const E = ${E}; E.setTool('crop'); return true; })()`); await sleep(150);
    await b.ev(`document.querySelector('.ed-image-ib[aria-label="Rotate 90° right"]').click()`); await sleep(250);
    check('rotating the canvas 90° turns a vertical guide at x 100 into a horizontal one at y 100', J(await doc(`D.guides`)) === J({ x: [], y: [100] }), J(await doc(`D.guides`)));
    await b.key('Escape'); await sleep(150);
    // Crop moves them.
    await b.ev(`(() => { const E = ${E}; E.setTool('crop'); E.S.crop.rect = { x: 0, y: 50, w: 300, h: 200 }; E.S.crop.base = { ...E.S.crop.rect }; E.applyCrop(); })()`); await sleep(200);
    check('cropping moves the guides with the picture', J(await doc(`D.guides`)) === J({ x: [], y: [50] }), J(await doc(`D.guides`)));
    // Clear guides from the zoom menu.
    await b.ev(`document.querySelector('.ed-image-zoomlbl').click()`); await sleep(150);
    check('the zoom menu has Hide rulers, Hide guides and Clear guides', await b.ev(`['Hide rulers', 'Hide guides', 'Clear guides'].every((n) => [...document.querySelectorAll('.ed-image-menui')].some((m) => m.textContent.includes(n)))`));
    await b.ev(`[...document.querySelectorAll('.ed-image-menui')].find((m) => m.textContent.includes('Clear guides')).click()`); await sleep(150);
    check('Clear guides removes them all', J(await doc(`D.guides`)) === J({ x: [], y: [] }) && (await histLabel()) === 'Clear guides');
    await key('r', META); await sleep(100);
    check('⌘R again hides the rulers', await b.ev(`${E}.set().view.rulers === false`));
  }

  /* ---------------------------------------------------------------- export */
  if (want('export')) {
    console.log('-- export presets, long side, file size limit, trim');
    await openImage(b, { w: 1600, h: 1200, name: 'photo.png', draw: 'const d = x.createImageData(w, h); let s = 7; for (let i = 0; i < d.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; const v = (s >> 8) & 255; d.data[i] = v; d.data[i + 1] = (v * 3) & 255; d.data[i + 2] = 255 - v; d.data[i + 3] = 255; } x.putImageData(d, 0, 0);' });
    const ex = (o) => b.ev(`(async () => { const bl = await ${E}.exportBlob(${J(o)}); const bm = await createImageBitmap(bl); const r = { size: bl.size, type: bl.type, w: bm.width, h: bm.height, q: bl.quality ?? null, over: Boolean(bl.over) }; bm.close(); return r; })()`);
    let r = await ex({ fmt: 'jpeg', q: 90, mode: 'long', long: 800 });
    check('Long side 800 scales a 1600 × 1200 photo to 800 × 600', r.w === 800 && r.h === 600, J(r));
    const full = await ex({ fmt: 'jpeg', q: 90, mode: 'long', long: 800 });
    r = await ex({ fmt: 'jpeg', q: 90, mode: 'long', long: 800, limit: true, maxKB: Math.round(full.size / 1024 / 2) });
    check('a file size limit lowers the JPEG quality until it fits', r.size <= Math.round(full.size / 1024 / 2) * 1024 && r.q < 90 && r.q > 1 && !r.over, J({ full: full.size, r }));
    const r2 = await ex({ fmt: 'jpeg', q: 90, mode: 'long', long: 800, limit: true, maxKB: Math.round(full.size / 1024 / 2) + 40 });
    check('  and uses the highest quality that fits (a looser limit gives a higher quality)', r2.q >= r.q && r2.size <= (Math.round(full.size / 1024 / 2) + 40) * 1024, J([r.q, r2.q]));
    r = await ex({ fmt: 'webp', q: 90, mode: 'long', long: 800, limit: true, maxKB: 1 });
    check('an impossible limit returns the smallest file and says it is over', r.over && r.q === 1, J(r));
    r = await ex({ fmt: 'png', mode: 'long', long: 800, limit: true, maxKB: 1 });
    check('the limit is ignored for a lossless format', !r.over && r.q === null && r.w === 800, J(r));
    // Trim: a shape on a transparent canvas.
    await b.ev(`(() => { const E = ${E}; E.S.doc.layers[0].visible = false; E.commit('Hide'); })()`);
    await addLayer(rect(400, 300, 200, 100));
    r = await ex({ fmt: 'png', mode: 'scale', scale: 100, trim: true });
    check('Trim transparent edges cuts a PNG down to its content', r.w === 200 && r.h === 100, J(r));
    r = await ex({ fmt: 'png', mode: 'scale', scale: 100, trim: false });
    check('  without it the PNG keeps the canvas size', r.w === 1600 && r.h === 1200, J(r));
    await b.ev(`(() => { const E = ${E}; E.S.doc.layers[0].visible = true; E.commit('Show'); })()`);
    // The dialog: presets set the fields.
    await key('e', META); await sleep(500);
    check('the export dialog shows five presets', await b.ev(`document.querySelectorAll('.ed-image-exppre').length === 5`));
    await b.ev(`document.querySelector('.ed-image-exppre[data-preset="email"]').click()`); await sleep(300);
    check('Email picks JPEG, long side 1600 and a 500 KB limit', await b.ev(`(() => { const d = document.querySelector('dialog[open]'); const jpeg = d.querySelector('.ed-image-fmt[data-f="jpeg"]').getAttribute('aria-checked') === 'true'; const long = d.querySelector('.ed-image-segb[aria-checked="true"]')?.textContent.trim() === 'Long side'; const lim = [...d.querySelectorAll('.ed-image-check')].find((c) => c.textContent.includes('Limit the file size')).querySelector('input').checked; const kb = d.querySelector('.ed-image-limitrow input[type=number]').value === '500'; return jpeg && long && lim && kb; })()`));
    await b.until(`/1600 × 1200 px/.test(document.querySelector('dialog[open] .ed-image-est').textContent) && !/estimating/.test(document.querySelector('dialog[open] .ed-image-est').textContent)`, 20000).catch(() => {});
    check('  the estimate names the output size and the limit', await b.ev(`/1600 × 1200 px.*(within|lowered on export)/.test(document.querySelector('dialog[open] .ed-image-est').textContent)`), await b.ev(`document.querySelector('dialog[open] .ed-image-est').textContent`));
    await b.ev(`document.querySelector('.ed-image-exppre[data-preset="cutout"]').click()`); await sleep(200);
    check('Cut-out picks PNG and turns on trimming', await b.ev(`(() => { const d = document.querySelector('dialog[open]'); const t = [...d.querySelectorAll('.ed-image-check')].find((c) => c.textContent.includes('Trim transparent')); return d.querySelector('.ed-image-fmt[data-f="png"]').getAttribute('aria-checked') === 'true' && !t.hidden && t.querySelector('input').checked; })()`));
    await b.ev(`document.querySelector('.ed-image-exppre[data-preset="email"]').click()`); await sleep(200);
    check('  the trim switch is hidden for JPEG', await b.ev(`[...document.querySelector('dialog[open]').querySelectorAll('.ed-image-check')].find((c) => c.textContent.includes('Trim transparent')).hidden`));
    const n0 = await b.ev(`window.__dl.length`);
    await b.ev(`[...document.querySelectorAll('dialog[open] .ed-image-b')].find((x) => x.textContent.trim() === 'Export').click()`);
    await b.until(`window.__dl.length > ${n0}`, 60000);
    const dl = await b.ev(`(async () => { const d = window.__dl[window.__dl.length - 1]; const bm = await createImageBitmap(d.blob); const r = { name: d.name, size: d.blob.size, w: bm.width, h: bm.height }; bm.close(); return r; })()`);
    check('Exporting with the Email preset downloads a JPEG of 1600 px within 500 KB', dl.name.endsWith('.jpg') && dl.w === 1600 && dl.size <= 500 * 1024, J(dl));
    check('  the toast names the quality it used', await b.ev(`window.__toasts.some((t) => /at quality \\d+ %/.test(t) || /lowest quality/.test(t))`), J(await b.ev('window.__toasts.slice(-2)')));
    check('  and the choice is remembered', await b.ev(`(() => { const x = ${E}.set().exp; return x.fmt === 'jpeg' && x.mode === 'long' && x.long === 1600 && x.limit === true && x.maxKB === 500; })()`), J(await b.ev(`${E}.set().exp`)));
  }

  /* ---------------------------------------------------------------- shortcuts */
  if (want('keys')) {
    console.log('-- Photoshop-style shortcuts');
    await openImage(b, { w: 400, h: 300, name: 'keys.png', draw: GREY });
    const a = await addLayer(rect(100, 100, 80, 60, '#e02020'), 'Add A');
    const c = await addLayer(rect(300, 200, 80, 60, '#2050e0'), 'Add C');
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(a)}; E.setTool('move'); E.renderPanel(); })()`);
    await key('5');
    check('5 sets the selected layer to 50 % opacity', (await doc(`D.layers.find((l) => l.id === ${J(a)}).opacity`)) === 0.5);
    check('  as a history step', (await histLabel()) === 'Layer opacity');
    await sleep(900); await key('0');
    check('0 sets 100 %', (await doc(`D.layers.find((l) => l.id === ${J(a)}).opacity`)) === 1);
    await sleep(900);
    const n0 = await b.ev(`${E}.S.hist.length`);
    await b.key('4', { text: '4' }); await b.key('5', { text: '5' }); await sleep(150);
    check('typing 4 then 5 quickly sets 45 %', (await doc(`D.layers.find((l) => l.id === ${J(a)}).opacity`)) === 0.45);
    check('  in one history step', (await b.ev(`${E}.S.hist.length`)) === n0 + 1, String(await b.ev(`${E}.S.hist.length`) - n0));
    await sleep(900);
    await b.ev(`${E}.setTool('brush')`); await key('3');
    check('with the brush, 3 sets the brush opacity instead', (await b.ev(`${E}.set().brush.opacity`)) === 0.3 && (await doc(`D.layers.find((l) => l.id === ${J(a)}).opacity`)) === 0.45);
    await b.ev(`${E}.setTool('move')`);
    // Arrange.
    const order = () => doc(`D.layers.map((l) => l.id)`);
    let o = await order();
    check('start: A is below C', o.indexOf(a) < o.indexOf(c));
    await key(']', META); o = await order();
    check(`${'⌘]'} brings A forward above C`, o.indexOf(a) > o.indexOf(c) && (await histLabel()) === 'Move layer up', J(o));
    await key('[', META | SHIFT); o = await order();
    check('⇧⌘[ sends A to the back (under the photo)', o[0] === a && (await histLabel()) === 'Send to back', J(o));
    await key(']', META | SHIFT); o = await order();
    check('⇧⌘] brings it to the front', o[o.length - 1] === a && (await histLabel()) === 'Bring to front', J(o));
    // Alt+Delete fills the selection with the brush colour.
    await b.ev(`(() => { const E = ${E}; E.set().brush.color = '#20c020'; E.S.sel = E.S.doc.layers.find((l) => l.type === 'image').id; E.renderPanel(); })()`);
    await key('m'); await (async () => { const [x1, y1] = await b.ev(`__T.screen(20, 220)`), [x2, y2] = await b.ev(`__T.screen(80, 280)`); await b.drag(x1, y1, x2, y2); await sleep(150); })();
    await b.key('Backspace', { modifiers: ALT }); await sleep(250);
    await snap();
    check('Alt+Delete fills the selection with the brush colour', near(await px(50, 250), [32, 192, 32], 4) && near(await px(120, 250), [128, 128, 128], 2), J(await px(50, 250)));
    check('  as a history step', (await histLabel()) === 'Fill selection', await histLabel());
    await key('d', META);
    // Copy: the selected layer alone, trimmed.
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(c)}; E.setTool('move'); })()`);
    await key('c', META);
    await b.until(`window.__toasts.some((t) => /^Copied/.test(t))`, 20000).catch(() => {});
    const clip = await b.ev(`(async () => { const items = await navigator.clipboard.read(); const bl = await items[0].getType('image/png'); const bm = await createImageBitmap(bl); const r = [bm.width, bm.height]; bm.close(); return r; })()`).catch((e) => String(e));
    check('⌘C copies the selected layer on its own, trimmed to its pixels', J(clip) === J([80, 60]), J(clip));
    await key('c', META | SHIFT); await sleep(200);
    await b.until(`window.__toasts.filter((t) => /^Copied/.test(t)).length >= 2`, 20000).catch(() => {});
    const clip2 = await b.ev(`(async () => { const items = await navigator.clipboard.read(); const bl = await items[0].getType('image/png'); const bm = await createImageBitmap(bl); const r = [bm.width, bm.height]; bm.close(); return r; })()`).catch((e) => String(e));
    check('⇧⌘C copies the whole merged picture', J(clip2) === J([400, 300]), J(clip2));
    // ⌘S saves on this device instead of opening the browser's Save page; ⌘E opens Export.
    await key('s', META); await sleep(600);
    check('⌘S saves and says so, without a dialog', await b.ev(`document.querySelector('.ed-fr-status').dataset.state === 'saved' && !document.querySelector('dialog[open]')`));
    await key('e', META); await sleep(300);
    check('⌘E opens the export dialog', await b.ev(`Boolean(document.querySelector('dialog[open] .ed-image-fmts'))`));
    await b.key('Escape'); await sleep(200);
    await key('?'); await sleep(200);
    check('the shortcut list has a Layers group', await b.ev(`[...document.querySelectorAll('dialog[open] .ed-image-keys h3')].some((h) => h.textContent === 'Layers')`));
    await b.key('Escape'); await sleep(150);
  }

  /* ---------------------------------------------------------------- text that wraps at a set width */
  if (want('wrap')) {
    console.log('-- text wrapping');
    await openImage(b, { w: 900, h: 600, name: 'wrap.png', draw: GREY });
    const words = 'one two three four five six seven eight nine ten';
    const tid = await addLayer({ type: 'text', name: 'Text', text: words, font: 'System', size: 40, weight: 400, color: '#ffffff', align: 'left', lineHeight: 1.2, letterSpacing: 0, stroke: { on: false, color: '#000000', width: 2 }, shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0 }, bg: { on: false, color: '#000000' }, curve: 0, deco: 'none', caps: false, hollow: false, x: 450, y: 200, w: 100, h: 60 }, 'Add text');
    const T = () => doc(`(() => { const L = D.layers.find((l) => l.id === ${J(tid)}); return { w: L.w, h: L.h, x: L.x, y: L.y, size: L.size, wrap: L.wrap || 0 }; })()`);
    await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(tid)}); E.S.sel = L.id; E.setTool('text'); E.renderPanel(); })()`); await sleep(150);
    await b.ev(`(() => { const ta = document.querySelector('.ed-image-ta'); ta.value = ${J(words)}; ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new Event('change')); })()`); await sleep(150);
    const a0 = await T();
    check('without wrapping the text is one line', a0.h < a0.size * 1.6 && a0.w > 600, J(a0));
    const wrapBox = `[...document.querySelectorAll('.ed-image-panel label')].find((l) => /Wrap lines at a set width/.test(l.textContent))?.querySelector('input')`;
    check('the text panel offers "Wrap lines at a set width"', await b.ev(`Boolean(${wrapBox})`));
    await b.ev(`${wrapBox}.click()`); await sleep(200);
    const a1 = await T();
    check('turning it on keeps the box as it was', a1.wrap > 0 && Math.abs(a1.w - a0.w) < 3 && Math.abs(a1.h - a0.h) < 1, J([a0, a1]));
    check('  as a history step', /Wrap text/.test(await histLabel()), await histLabel());
    await b.ev(`__T.setRange('Box width', 220)`); await sleep(200);
    const a2 = await T();
    check('Box width 220 wraps the words onto several lines; the size stays', a2.wrap === 220 && a2.h > a0.h * 2.5 && a2.size === a0.size && a2.w < 260, J(a2));
    check('  as a history step', /Text box width/.test(await histLabel()), await histLabel());
    await snap();
    // White text rows in the export, and nothing to the right of the box.
    const bands = await evj(`(() => { const I = __T.img; const x0 = ${Math.round(a2.x - a2.w / 2)}, x1 = ${Math.round(a2.x + a2.w / 2)}, y0 = ${Math.round(a2.y - a2.h / 2)}, y1 = ${Math.round(a2.y + a2.h / 2)}; let rows = 0, on = false, right = 0;
      for (let y = y0; y < y1; y++) { let n = 0; for (let x = x0; x < x1; x++) { const i = (y * I.width + x) * 4; if (I.data[i] > 200) n++; } if (n > 2 && !on) rows++; on = n > 2; }
      for (let y = y0; y < y1; y++) for (let x = x1 + 2; x < Math.min(I.width, x1 + 200); x++) { const i = (y * I.width + x) * 4; if (I.data[i] > 200) right++; }
      return { rows, right }; })()`);
    check('  the export shows at least 3 lines and nothing past the box', bands.rows >= 3 && bands.right === 0, J(bands));
    // Editing on the canvas wraps the same way (no extra or missing lines in the editing box).
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(tid)}; E.setTool('move'); })()`); await sleep(100);
    await b.key('Enter'); await sleep(250);
    const ed = await evj(`(() => { const t = document.querySelector('.ed-image-textedit'); return { open: !t.hidden, sh: t.scrollHeight, ch: t.clientHeight, ws: getComputedStyle(t).whiteSpace }; })()`);
    check('editing wrapped text on the canvas wraps at the same width', ed.open && ed.ws === 'pre-wrap' && ed.sh <= ed.ch + 2, J(ed));
    await b.key('Escape'); await sleep(200);
    // Drag the right-hand side handle: the wrap width follows, the size does not, the top edge stays.
    await b.ev(`(() => { const E = ${E}; E.setTool('move'); })()`); await sleep(150);
    const [hx, hy] = await b.ev(`__T.screen(${a2.x + a2.w / 2}, ${a2.y})`);
    await b.drag(hx, hy, hx + 140, hy, 12); await sleep(250);
    const a3 = await T();
    const z = await b.ev(`${E}.V.z`);
    check('dragging the side handle widens the box and rewraps', a3.wrap > a2.wrap + 140 / z * 0.7 && a3.h < a2.h && a3.size === a2.size, J({ a2, a3, z }));
    check('  the top edge stays where it was', Math.abs((a3.y - a3.h / 2) - (a2.y - a2.h / 2)) < 1.5, J([a2.y - a2.h / 2, a3.y - a3.h / 2]));
    check('  as one history step', /Text box width/.test(await histLabel()), await histLabel());
    // A corner handle scales the text and its wrap width together (same line breaks).
    const [kx, ky] = await b.ev(`__T.screen(${a3.x + a3.w / 2}, ${a3.y + a3.h / 2})`);
    await b.drag(kx, ky, kx + 60, ky + 30, 12); await sleep(250);
    const a4 = await T();
    check('a corner handle scales size and wrap width together', a4.size > a3.size * 1.05 && Math.abs(a4.wrap / a4.size - a3.wrap / a3.size) < 0.01 * (a3.wrap / a3.size), J({ a3, a4 }));
    // A word longer than the box breaks inside it.
    await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(tid)}); L.text = 'Supercalifragilisticexpialidocious'; L.size = 40; L.wrap = 150; E.commit('Long word'); })()`);
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(tid)}; E.setTool('text'); E.renderPanel(); const ta = document.querySelector('.ed-image-ta'); ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new Event('change')); })()`); await sleep(150);
    const a5 = await T();
    check('a word longer than the box breaks inside the box', a5.h > 40 * 1.2 * 2.5 && a5.w < 150 + 40, J(a5));
    // Off again: one line.
    await b.ev(`${wrapBox}.click()`); await sleep(200);
    const a6 = await T();
    check('turning wrapping off fits the box to the text again', a6.wrap === 0 && a6.h < a6.size * 1.6, J(a6));
    check('  as a history step', /Fit the box to the text/.test(await histLabel()), await histLabel());
    await undo();
    check('undo brings the wrapping back', (await T()).wrap === 150);
    // A line that only overflows by its trailing space breaks cleanly: the next line starts flush left, not with a space.
    await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(tid)}); Object.assign(L, { text: 'nnnn nnnn', size: 80, wrap: 0, align: 'left', x: 450, y: 300 }); E.S.sel = L.id; E.setTool('text'); E.renderPanel(); const ta = document.querySelector('.ed-image-ta'); ta.value = L.text; ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new Event('change')); })()`); await sleep(150);
    const nat = await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(tid)}); return L.w - 2 * 0.08 * L.size; })()`);
    await b.ev(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(tid)}); L.wrap = ${nat} + 0.5; const ta = document.querySelector('.ed-image-ta'); ta.value = 'nnnn nnnn nnnn'; ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new Event('change')); })()`); await sleep(150);
    const fl = await doc(`(() => { const L = D.layers.find((l) => l.id === ${J(tid)}); return { x: L.x, y: L.y, w: L.w, h: L.h, size: L.size }; })()`);
    await snap();
    const lefts = await evj(`(() => { const I = __T.img; const x0 = ${Math.round(fl.x - fl.w / 2)}, x1 = ${Math.round(fl.x + fl.w / 2)}, y0 = ${Math.round(fl.y - fl.h / 2)}, y1 = ${Math.round(fl.y + fl.h / 2)}; const out = []; let cur = null;
      for (let y = y0; y < y1; y++) { let l = -1; for (let x = x0; x < x1; x++) { const i = (y * I.width + x) * 4; if (I.data[i] > 200) { l = x; break; } } if (l >= 0) { if (!cur) { cur = { l }; out.push(cur); } else cur.l = Math.min(cur.l, l); } else cur = null; }
      return out.map((o) => o.l); })()`);
    check('a line that overflows only by its trailing space wraps flush left', lefts.length === 2 && Math.abs(lefts[0] - lefts[1]) <= 2, J({ lefts, fl }));
    // Hostile wrap values never break the layout.
    const bad = await evj(`(() => { const E = ${E}; const L = E.S.doc.layers.find((l) => l.id === ${J(tid)}); const out = []; for (const v of [-5, NaN, 1e12, '12px', null, 0.0001]) { L.wrap = v; const m = E.S && (() => { try { E.commit('w'); return [L.w, L.h]; } catch (e) { return String(e); } })(); out.push(m); } return out; })()`);
    check('odd wrap values (negative, NaN, huge, text, tiny) keep a finite box', bad.every((m) => Array.isArray(m) && m.every((v) => Number.isFinite(v) && v > 0 && v < 1e6)), J(bad));
  }

  /* ---------------------------------------------------------------- your own fonts */
  if (want('fonts')) {
    console.log('-- your own fonts');
    await openImage(b, { w: 800, h: 300, name: 'fonts.png', draw: GREY });
    const tid = await addLayer({ type: 'text', name: 'Text', text: 'HI', font: 'System', size: 120, weight: 400, color: '#ffffff', align: 'center', lineHeight: 1.2, letterSpacing: 0, stroke: { on: false, color: '#000000', width: 2 }, shadow: { on: false, color: '#000000', blur: 0, x: 0, y: 0 }, bg: { on: false, color: '#000000' }, curve: 0, deco: 'none', caps: false, hollow: false, x: 400, y: 150, w: 200, h: 150 }, 'Add text');
    await b.ev(`(() => { const E = ${E}; E.S.sel = ${J(tid)}; E.setTool('text'); E.renderPanel(); })()`); await sleep(150);
    check('the text panel has "Add a font…"', await b.ev(`[...document.querySelectorAll('.ed-image-fontadd button')].some((x) => /Add a font/.test(x.textContent))`));
    const fontOpts = () => b.ev(`[...document.querySelector('.ed-image-panel select').options].map((o) => o.value).join('|')`);
    const opts0 = await fontOpts();
    const give = (name, b64) => b.ev(`(() => { const bytes = Uint8Array.from(atob(${J(b64)}), (c) => c.charCodeAt(0)); const f = new File([bytes], ${J(name)}, { type: '' }); const dt = new DataTransfer(); dt.items.add(f); const inp = document.querySelector('.ed-image-fontfile'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); })()`);
    // A broken file first: an error toast, nothing changes.
    const t0 = await b.ev('window.__toasts.length');
    await give('Broken.ttf', Buffer.from('not a font at all, just some words '.repeat(20)).toString('base64'));
    await b.until(`window.__toasts.length > ${t0}`, 15000).catch(() => {});
    check('a broken font file gives a clear error', /could not be read as a font/.test(await b.ev('window.__toasts.at(-1) || ""')), await b.ev('window.__toasts.at(-1) || ""'));
    check('  and changes nothing', (await fontOpts()) === opts0 && (await doc(`D.layers.find((l) => l.id === ${J(tid)}).font`)) === 'System');
    await snap('sys');
    const wSys = await doc(`D.layers.find((l) => l.id === ${J(tid)}).w`);
    // A real font: it is listed, used on the selected text, and the export draws with it.
    const n0 = await b.ev(`${E}.S.hist.length`);
    await give('Blocky_Test.ttf', blockFont());
    await b.until(`${E}.S.doc.layers.find((l) => l.id === ${J(tid)}).font !== 'System'`, 15000).catch(() => {});
    const Lf = await doc(`D.layers.find((l) => l.id === ${J(tid)})`);
    check('adding a font uses it on the selected text', Lf.font === 'Blocky Test', J(Lf.font));
    check('  as one history step', (await b.ev(`${E}.S.hist.length`)) === n0 + 1 && /Font: Blocky Test/.test(await histLabel()), await histLabel());
    check('  and the font list offers it', (await fontOpts()).split('|').includes('Blocky Test'));
    await snap('blk');
    // The block glyphs fill most of each letter cell; the system "HI" leaves big gaps.
    const solid = async (k, L) => evj(`(() => { const I = __T[${J(k)}]; let n = 0, all = 0; const x0 = Math.round(${L.x} - ${L.w} / 2) + 4, x1 = Math.round(${L.x} + ${L.w} / 2) - 4, y = Math.round(${L.y}); for (let yy = y - 20; yy <= y + 20; yy += 4) for (let x = x0; x < x1; x++) { const i = (yy * I.width + x) * 4; all++; if (I.data[i] > 230 && I.data[i + 1] > 230) n++; } return n / all; })()`);
    const fb = await solid('blk', Lf), fs0 = await solid('sys', { ...Lf, w: wSys });
    check('  the export draws the letters with the new font (solid blocks)', fb > 0.6 && fs0 < 0.5, J({ blocks: fb.toFixed(2), system: fs0.toFixed(2) }));
    check('  undo puts the old font back', await (async () => { await undo(); return (await doc(`D.layers.find((l) => l.id === ${J(tid)}).font`)) === 'System'; })());
    await redo();
    // Fonts stay in a small library for next time.
    const kept = await b.ev(`new Promise((res) => { const r = indexedDB.open('oxi-image-editor'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('fonts'); q.onsuccess = () => res(JSON.stringify((q.result || []).map((f) => [f.name, f.blob && f.blob.size]))); q.onerror = () => res('[]'); }; r.onerror = () => res('[]'); })`);
    check('the added font is kept for next time', JSON.parse(kept).some(([n, sz]) => n === 'Blocky Test' && sz > 200), kept);
    // An oversized file is refused before it is read.
    const t1 = await b.ev('window.__toasts.length');
    await b.ev(`(() => { const f = new File([new Uint8Array(21 * 1024 * 1024)], 'Huge.woff2'); const dt = new DataTransfer(); dt.items.add(f); const inp = document.querySelector('.ed-image-fontfile'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); })()`);
    await b.until(`window.__toasts.length > ${t1}`, 15000).catch(() => {});
    check('a font file over 20 MB is refused with a message', /over 20 MB/.test(await b.ev('window.__toasts.at(-1) || ""')), await b.ev('window.__toasts.at(-1) || ""'));
    // Dropping a font file on the picture adds it too (it is not opened as an image).
    const nl = await doc('D.layers.length');
    await b.ev(`(async () => { const bytes = Uint8Array.from(atob(${J(blockFont('Dropped Face'))}), (c) => c.charCodeAt(0)); __T.drop(new File([bytes], 'Dropped Face.otf')); })()`);
    await b.until(`[...document.querySelector('.ed-image-panel select')?.options || []].some((o) => o.value === 'Dropped Face') || ${E}.S.doc.layers.find((l) => l.id === ${J(tid)}).font === 'Dropped Face'`, 15000).catch(() => {});
    check('dropping a font file adds the font instead of opening it as a picture', (await doc('D.layers.length')) === nl && (await doc(`D.layers.find((l) => l.id === ${J(tid)}).font`)) === 'Dropped Face', J(await doc(`D.layers.map((l) => l.type + ':' + (l.font || ''))`)));
  }

  /* ---------------------------------------------------------------- layout */
  if (want('layout')) {
    console.log('-- layout and names (1440 px)');
    await openImage(b, { w: 1200, h: 800, name: 'layout.png', draw: GREY });
    const over = await b.ev(OVERFLOW_SCAN);
    check('no label or button text is cut off in any panel', over.length === 0, over.join('\n'));
    const unnamed = await b.ev(`(() => { const E = ${E}; E.S.sel = 'txx'; E.setTool('text'); E.renderPanel(); const out = []; for (const el of document.querySelectorAll('.ed-image-panel button, .ed-image-panel select, .ed-image-panel input')) { const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.title || '').trim(); if (!name) out.push(el.outerHTML.slice(0, 80)); } E.S.sel = 'shx'; E.setTool('shape'); E.renderPanel(); for (const el of document.querySelectorAll('.ed-image-panel button, .ed-image-panel select, .ed-image-panel input')) { const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.title || '').trim(); if (!name) out.push(el.outerHTML.slice(0, 80)); } return out; })()`);
    check('every control in the text and shape panels has a name', unnamed.length === 0, unnamed.join('\n'));
    check('style toggles say whether they are on', await b.ev(`(() => { const E = ${E}; E.S.sel = 'txx'; E.setTool('text'); E.renderPanel(); return ['Italic', 'Underline', 'Strike-through', 'All capitals'].every((n) => ['true', 'false'].includes(document.querySelector('.ed-image-ib[aria-label="' + n + '"]').getAttribute('aria-pressed'))); })()`));
  }

  /* ---------------------------------------------------------------- hostile values */
  if (want('hostile')) {
    console.log('-- hostile values');
    await openImage(b, { w: 300, h: 200, name: 'hostile.png', draw: GREY });
    await addLayer(rect(150, 100, 60, 40, '#e02020', { kind: 'star', points: 1e9, inner: -5, sides: NaN, radius: 1e12, stroke: { on: true, color: '#fff', width: 1e9, dash: 'zigzag' }, fx: { shadow: { on: true, color: 'not a colour', blur: 1e12, x: 'x', y: -1e15, opacity: 9 }, glow: { on: true, color: '#ff0', size: -4, opacity: NaN }, stroke: { on: true, color: '#fff', width: 1e9, opacity: 1 } } }));
    await addLayer({ type: 'text', name: 'T', text: 'x'.repeat(200), font: 'Nope', size: 40, weight: 700, color: '#fff', align: 'center', lineHeight: 1.1, letterSpacing: 0, curve: 1e9, deco: 'blink', caps: 'yes', hollow: 1, stroke: { on: true, color: '#000', width: 2 }, shadow: { on: false, color: '#000', blur: 0, x: 0, y: 0 }, bg: { on: false, color: '#000' }, x: 150, y: 100, w: 10, h: 10 });
    let ok = true;
    try { await snap(); } catch (e) { ok = false; note(String(e)); }
    check('absurd effect, shape and text values still export (clamped, no crash)', ok);
    check('  the page is still responsive', (await b.ev('1 + 1')) === 2);
  }
  /* ---------------------------------------------------------------- phone */
  if (want('phone')) {
    console.log('-- phone (390 × 844, touch)');
    const errs = b.errors.splice(0);
    if (errs.length) check('desktop: no console errors', false, errs.join('\n'));
    b.close();
    b = await launch({ width: 390, height: 844, mobile: true, scheme: 'light', profile: mkProfile('phone') });
    await start(b);
    await b.ev(`document.getElementById('edhost').style.zIndex = '1000'`);
    await openImage(b, { w: 400, h: 300, name: 'phone.png', draw: GREY });
    const over = await b.ev(OVERFLOW_SCAN);
    check('phone: no label or button text is cut off in any panel', over.length === 0, over.join('\n'));
    // Open the sheet on the Move tab with the shape selected and tap a look.
    await b.ev(`(() => { const E = ${E}; E.S.sel = 'shx'; E.setTool('move'); E.renderPanel(); })()`);
    await b.ev(`document.querySelector('.ed-image-tab[aria-selected="true"]').click()`); await sleep(300);
    check('phone: the sheet is open', await b.ev(`document.querySelector('.ed-image').classList.contains('is-sheet')`));
    const fxSum = () => evj(`(() => { const d = [...document.querySelectorAll('.ed-image-panel details.ed-image-sec')].find((x) => x.querySelector('.ed-image-look')); d.querySelector('summary').scrollIntoView({ block: 'center' }); const r = d.querySelector('summary').getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2, open: d.open }; })()`);
    let sm = await fxSum(); await sleep(150); sm = await fxSum();
    if (!sm.open) { await b.tap(sm.x, sm.y); await sleep(250); }
    check('phone: tapping the Effects heading opens it', (await fxSum()).open);
    await b.ev(`document.querySelector('.ed-image-look[data-look="sticker"]').scrollIntoView({ block: 'center' })`); await sleep(150);
    const lk = await evj(`(() => { const r = document.querySelector('.ed-image-look[data-look="sticker"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
    check('phone: effect looks are at least 40 px touch targets', lk.w >= 40 && lk.h >= 40, J(lk));
    await b.tap(lk.x, lk.y); await sleep(300);
    check('phone: tapping Sticker applies it', await b.ev(`(() => { const L = ${E}.S.doc.layers.find((l) => l.id === 'shx'); return Boolean(L.fx && L.fx.stroke.on && L.fx.shadow.on); })()`));
    const small = await b.ev(`(() => { const E = ${E}; const out = []; const look = (sel) => { for (const el of document.querySelectorAll(sel)) { const r = el.getBoundingClientRect(); if (r.width && (r.width < 40 || r.height < 40)) out.push(sel + ' ' + Math.round(r.width) + '×' + Math.round(r.height)); } };
      E.setTool('shape'); E.renderPanel(); look('.ed-image-seg--wrap .ed-image-segb');
      E.S.sel = 'txx'; E.setTool('text'); E.renderPanel(); look('.ed-image-tlook'); look('.ed-image-panel .ed-image-ib');
      return out; })()`);
    check('phone: shape kinds, text styles and style toggles are at least 40 px', small.length === 0, small.join(', '));
    // Export dialog fits.
    await b.ev(`(() => { const E = ${E}; E.setTool('move'); })()`);
    await b.ev(`document.querySelector('.ed-image-top .ed-image-b--primary, .ed-image-top [aria-label="Export"]')?.click()`); await sleep(500);
    if (!(await b.ev(`Boolean(document.querySelector('dialog[open]'))`))) { await b.key('e', { modifiers: META }); await sleep(500); }
    const dlg = await evj(`(() => { const d = document.querySelector('dialog[open]'); if (!d) return null; const body = d.querySelector('.ed-image-dlgbody'); const kb = d.querySelector('.ed-image-limitrow input[type=number]'); return { scrollW: body.scrollWidth, w: body.clientWidth, presets: [...d.querySelectorAll('.ed-image-exppre')].map((x) => Math.round(x.getBoundingClientRect().height)), kb: kb ? Math.round(kb.getBoundingClientRect().width) : null }; })()`);
    check('phone: the export dialog has no sideways scroll', dlg && dlg.scrollW <= dlg.w + 1, J(dlg));
    check('phone: presets are at least 40 px tall', dlg && dlg.presets.length === 5 && dlg.presets.every((v) => v >= 40), J(dlg && dlg.presets));
  }
} catch (e) {
  check('design suite ran without throwing', false, e.stack || String(e));
}
t.finish(b);
