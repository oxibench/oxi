// Round-2 checks for the image editor, driven through the UI in headless Chrome and proven on exported pixels:
//   several layers at once (Shift-click, ⌘-click, marquee, ⌥⌘A), moving, nudging, resizing and turning them together,
//   align and distribute, layer groups (click picks the group, ⌘-click a member, collapse, hide, arrange, drag in and
//   out, export a group).
//   PORT=8450 node site/scripts/serve.mjs &   BASE=http://localhost:8450/ node site/scripts/dev/image-editor-r2.mjs [section...]
// Sections: multi align groups. No argument runs all.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './image-editor-cdp.mjs';
import { E, makeRunner, openImage, sleep, start } from './image-editor-lib.mjs';

const only = process.argv.slice(2);
const want = (s) => !only.length || only.includes(s);
const tmpDirs = [];
const mkProfile = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `oxi-imged-r2-${tag}-`)); tmpDirs.push(d); return d; };
const cleanup = () => { for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } } };
let b = null;
const bail = (code) => { try { if (b) b.close(); } catch { /* gone */ } setTimeout(() => { cleanup(); process.exit(code); }, 300); };
process.on('exit', cleanup);
process.on('SIGINT', () => bail(130));
process.on('SIGTERM', () => bail(143));
const J = (s) => JSON.stringify(s);
const META = 4, SHIFT = 8, ALT = 1;

b = await launch({ width: 1440, height: 900, scheme: 'dark', profile: mkProfile('desk') });
const t = makeRunner('round 2');
const { check, note } = t;
const evj = async (expr) => JSON.parse(await b.ev(`JSON.stringify((${expr}) ?? null)`));
const idle = () => b.until(`!document.querySelector('.ed-image.is-busy')`, 60000);
const snap = async (key = 'img', opts = {}) => { await idle(); await b.ev('__T.frames(2)'); return b.ev(`__T.snap(${J(opts)}, ${J(key)})`); };
const px = (x, y, key = 'img') => evj(`__T.at(${x}, ${y}, ${J(key)})`);
const doc = (expr) => evj(`(() => { const D = ${E}.S.doc; return ${expr}; })()`);
const histLabel = () => b.ev(`${E}.S.hist[${E}.S.hi].label`);
const histLen = () => b.ev(`${E}.S.hist.length`);
const sel = () => evj(`${E}.selIds()`);
const undo = async () => { await b.key('z', { modifiers: META }); await sleep(150); };
const redo = async () => { await b.key('z', { modifiers: META | SHIFT }); await sleep(150); };
const near = (p, q, tol = 12) => p && q && [0, 1, 2].every((i) => Math.abs(p[i] - q[i]) <= tol);
const scr = (x, y) => evj(`__T.screen(${x}, ${y})`);
const clickAt = async (x, y, modifiers = 0) => { const [sx, sy] = await scr(x, y); await b.click(sx, sy, modifiers ? { modifiers } : {}); await sleep(120); };
const dragDoc = async (x1, y1, x2, y2, modifiers = 0) => { const [a, c] = await scr(x1, y1); const [d, e] = await scr(x2, y2); await b.drag(a, c, d, e, 14, modifiers ? { modifiers } : {}); await sleep(150); };
/** Put a layer straight into the document, select it and make one history step. */
const addLayer = (o, label = 'Add layer') => b.ev(`(() => { const E = ${E}, D = E.S.doc;
  const L = Object.assign({ id: 'L' + Math.random().toString(36).slice(2, 8), visible: true, locked: false, opacity: 1, blend: 'source-over', rot: 0, flipX: false, flipY: false }, ${J(o)});
  D.layers.push(L); E.S.sel = L.id; E.commit(${J(label)}); return L.id; })()`);
const rect = (x, y, w, h, color, extra = {}) => ({ type: 'shape', name: 'Rectangle', kind: 'rect', x, y, w, h, fill: { on: true, color }, stroke: { on: false, color: '#ffffff', width: 6 }, radius: 0, ...extra });
const L = (id) => doc(`(() => { const L = D.layers.find((l) => l.id === ${J(id)}); return L && { x: L.x, y: L.y, w: L.w, h: L.h, rot: L.rot || 0, group: L.group || null, visible: L.visible }; })()`);
/** Bounding box of the pixels near colour c in the last export. */
const boxOf = (c, key = 'img', tol = 40) => evj(`(() => { const I = __T[${J(key)}]; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0; for (let y = 0; y < I.height; y++) for (let x = 0; x < I.width; x++) { const i = (y * I.width + x) * 4; if (I.data[i + 3] > 128 && Math.abs(I.data[i] - ${c[0]}) <= ${tol} && Math.abs(I.data[i + 1] - ${c[1]}) <= ${tol} && Math.abs(I.data[i + 2] - ${c[2]}) <= ${tol}) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } } return n ? { x0, y0, x1, y1, n } : null; })()`);
const RED = [224, 32, 32], GREEN = [32, 192, 64], BLUE = [32, 64, 224];
const GREY = 'x.fillStyle = "#808080"; x.fillRect(0, 0, w, h);';
/** A grey 600 × 400 photo (locked, so drags on it start a marquee) with three rectangles. */
const threeRects = async (name) => {
  await openImage(b, { w: 600, h: 400, name, draw: GREY });
  await b.ev(`(() => { const E = ${E}; E.S.doc.layers[0].locked = true; E.commit('Lock photo'); E.setTool('move'); })()`);
  const r = await addLayer(rect(100, 100, 80, 60, '#e02040'.replace('40', '20')));
  const g = await addLayer(rect(300, 200, 60, 80, '#20c040'));
  const bl = await addLayer(rect(480, 300, 100, 40, '#2040e0'));
  await b.ev(`${E}.setSels([])`); await sleep(100);
  return { r, g, bl };
};

try {
  await start(b);

  /* ---------------------------------------------------------------- several layers at once */
  if (want('multi')) {
    console.log('-- several layers at once');
    const { r, g, bl } = await threeRects('multi.png');
    await clickAt(100, 100);
    check('a click selects one layer', J(await sel()) === J([r]), J(await sel()));
    await clickAt(300, 200, SHIFT);
    check('Shift-click adds a second layer', J((await sel()).sort()) === J([r, g].sort()), J(await sel()));
    check('  the Move panel says how many are selected', /2 layers selected/.test(await b.ev(`document.querySelector('.ed-image-panel .ed-image-head')?.textContent || ''`)));
    await clickAt(300, 200, SHIFT);
    check('Shift-click on a selected layer takes it out again', J(await sel()) === J([r]), J(await sel()));
    await clickAt(300, 200, SHIFT);
    const h0 = await histLen();
    await dragDoc(100, 100, 150, 130);
    const a1 = await L(r), b1 = await L(g), c1 = await L(bl);
    check('dragging one of them moves both by the same amount', Math.abs(a1.x - 150) < 2 && Math.abs(a1.y - 130) < 2 && Math.abs(b1.x - 350) < 2 && Math.abs(b1.y - 230) < 2, J([a1, b1]));
    check('  the third layer stays put', c1.x === 480 && c1.y === 300, J(c1));
    check('  as one history step "Move layers"', (await histLen()) === h0 + 1 && (await histLabel()) === 'Move layers', await histLabel());
    await snap();
    let bx = await boxOf(RED), gx = await boxOf(GREEN);
    check('  the export shows both at their new places', bx && Math.abs(bx.x0 - 110) <= 1 && Math.abs(bx.y0 - 100) <= 1 && gx && Math.abs(gx.x0 - 320) <= 1 && Math.abs(gx.y0 - 190) <= 1, J([bx, gx]));
    await undo();
    check('undo puts both back', (await L(r)).x === 100 && (await L(g)).x === 300);
    await redo();
    // Arrow keys nudge every selected layer.
    await b.key('ArrowRight'); await b.key('ArrowRight', { modifiers: SHIFT }); await sleep(150);
    check('arrow keys nudge every selected layer (1 px, Shift 10 px)', Math.abs((await L(r)).x - 161) < 0.01 && Math.abs((await L(g)).x - 361) < 0.01, J([await L(r), await L(g)]));
    // Marquee: a drag on the (locked) photo selects every layer it touches.
    await b.ev(`${E}.setSels([])`);
    await dragDoc(20, 20, 420, 240);
    check('a drag on an empty spot selects the layers it touches', J((await sel()).sort()) === J([r, g].sort()), J(await sel()));
    await dragDoc(590, 390, 450, 290, SHIFT);
    check('  Shift-drag adds to the selection', (await sel()).length === 3, J(await sel()));
    await b.ev(`${E}.setSels([])`);
    await b.key('a', { modifiers: META | ALT, code: 'KeyA' }); await sleep(150);
    check('⌥⌘A selects every unlocked layer (not the locked photo)', (await sel()).length === 3, J(await sel()));
    // Resize them together from the box's corner.
    const box0 = await evj(`(() => { const E = ${E}; const ids = E.selIds(); let l = 1e9, t = 1e9, r = -1e9, b = -1e9; for (const id of ids) { const L = E.S.doc.layers.find((x) => x.id === id); l = Math.min(l, L.x - L.w / 2); t = Math.min(t, L.y - L.h / 2); r = Math.max(r, L.x + L.w / 2); b = Math.max(b, L.y + L.h / 2); } return { l, t, r, b }; })()`);
    const w0 = (await L(bl)).w;
    const hs = await sel();
    await dragDoc(box0.r, box0.b, box0.l + (box0.r - box0.l) * 0.5, box0.t + (box0.b - box0.t) * 0.5);
    const w1 = (await L(bl)).w, rr = await L(r);
    check('dragging the box corner resizes all of them together (keeping shapes)', Math.abs(w1 / w0 - 0.5) < 0.03 && Math.abs(rr.w / 80 - 0.5) < 0.03 && Math.abs(rr.h / 60 - 0.5) < 0.03, J({ w0, w1, rr }));
    check('  the far corner stays put', Math.abs(rr.x - rr.w / 2 - box0.l) < 1.5 && Math.abs(rr.y - rr.h / 2 - box0.t) < 1.5, J(rr));
    check('  "Resize layers", and the selection is kept', (await histLabel()) === 'Resize layers' && (await sel()).length === hs.length);
    await undo();
    // Turn them together with the round handle: 90° about the box centre.
    const cx = (box0.l + box0.r) / 2, cy = (box0.t + box0.b) / 2;
    const [hx, hy] = await scr(cx, box0.t); const hy2 = hy - 26;
    const [ccx, ccy] = await scr(cx, cy);
    const rad = Math.hypot(hx - ccx, hy2 - ccy);
    await b.mouse('mouseMoved', hx, hy2); await b.mouse('mousePressed', hx, hy2);
    for (let i = 1; i <= 12; i++) { const a = -Math.PI / 2 + (Math.PI / 2) * (i / 12); await b.mouse('mouseMoved', ccx + rad * Math.cos(a), ccy + rad * Math.sin(a), { buttons: 1, modifiers: SHIFT }); await sleep(16); }
    await b.mouse('mouseReleased', ccx + rad, ccy, { modifiers: SHIFT }); await sleep(150);
    const rot = await L(r);
    const exp = [cx - (rot.y - cy), cy + (rot.x - cx)]; void exp;
    const r0 = { x: 161, y: 130 };
    const want0 = [cx - (r0.y - cy), cy + (r0.x - cx)];
    check('the round handle turns them all about the box centre (Shift: 15° steps)', Math.abs(rot.rot - 90) < 0.5 && Math.abs(rot.x - want0[0]) < 1.5 && Math.abs(rot.y - want0[1]) < 1.5, J({ rot, want0 }));
    await undo();
    // Delete and duplicate.
    const n0 = await doc('D.layers.length');
    await b.key('Delete'); await sleep(150);
    check('Delete removes every selected layer in one step', (await doc('D.layers.length')) === n0 - 3 && /Delete 3 layers/.test(await histLabel()), await histLabel());
    await undo();
    check('  undo brings them back', (await doc('D.layers.length')) === n0);
    await b.ev(`${E}.setSels(${J([r, g])})`);
    await b.key('j', { modifiers: META }); await sleep(150);
    check('⌘J duplicates both, and selects the copies', (await doc('D.layers.length')) === n0 + 2 && (await sel()).length === 2 && !(await sel()).includes(r), J(await sel()));
    await undo();
    // Number keys set the opacity of all of them.
    await b.ev(`${E}.setSels(${J([r, g])})`);
    await b.key('5', { text: '5' }); await sleep(150);
    check('a number key sets the opacity of every selected layer', J(await doc(`D.layers.filter((l) => ${J([r, g])}.includes(l.id)).map((l) => l.opacity)`)) === '[0.5,0.5]');
    await undo();
    // Esc clears it.
    await b.key('Escape'); await sleep(100);
    check('Esc clears the selection', (await sel()).length === 0);
  }

  /* ---------------------------------------------------------------- align and distribute */
  if (want('align')) {
    console.log('-- align and distribute');
    const { r, g, bl } = await threeRects('align.png');
    await b.ev(`${E}.setSels(${J([r, g, bl])})`); await sleep(150);
    check('the Move panel offers align to the selection or the canvas', await b.ev(`Boolean(document.querySelector('.ed-image-panel [aria-label="Align left edges"]')) && /To selection/.test(document.querySelector('.ed-image-panel').textContent)`));
    await b.ev(`document.querySelector('.ed-image-panel [aria-label="Align left edges"]').click()`); await sleep(150);
    await snap();
    const [br, bg, bb] = [await boxOf(RED), await boxOf(GREEN), await boxOf(BLUE)];
    check('Align left edges lines up the left edges at the leftmost one (in the export)', br && bg && bb && br.x0 === 60 && bg.x0 === 60 && bb.x0 === 60, J([br, bg, bb]));
    check('  one history step "Align layers"', (await histLabel()) === 'Align layers');
    await undo();
    await b.ev(`document.querySelector('.ed-image-panel [aria-label="Align vertical centres"]').click()`); await sleep(150);
    await snap();
    const cys = [await boxOf(RED), await boxOf(GREEN), await boxOf(BLUE)].map((q) => (q.y0 + q.y1 + 1) / 2);
    check('Align vertical centres puts their middles on one line', Math.max(...cys) - Math.min(...cys) <= 1, J(cys));
    await undo();
    // Space them evenly: rectangles 80, 60 and 100 wide from x 60 to 530.
    await b.ev(`document.querySelector('.ed-image-panel button[title="Even gaps from left to right"]').click()`); await sleep(150);
    await snap();
    const bs = [await boxOf(RED), await boxOf(GREEN), await boxOf(BLUE)].sort((p, q) => p.x0 - q.x0);
    const gaps = [bs[1].x0 - bs[0].x1, bs[2].x0 - bs[1].x1];
    check('Space horizontally makes the gaps equal and keeps the ends', Math.abs(gaps[0] - gaps[1]) <= 1 && bs[0].x0 === 60 && bs[2].x1 === 529, J({ gaps, bs }));
    await undo();
    // To the canvas.
    await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-image-panel .ed-image-segb')].find((x) => x.textContent.trim() === 'To canvas'); s.click(); })()`);
    await b.ev(`document.querySelector('.ed-image-panel [aria-label="Align right edges"]').click()`); await sleep(150);
    await snap();
    check('Align right edges to the canvas puts each against the right edge', [await boxOf(RED), await boxOf(GREEN), await boxOf(BLUE)].every((q) => q.x1 === 599));
    await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-image-panel .ed-image-segb')].find((x) => x.textContent.trim() === 'To selection'); s.click(); })()`);
    // Two layers: spacing needs three.
    await b.ev(`${E}.setSels(${J([r, g])})`); await sleep(150);
    check('with two layers, the spacing buttons are off and say why', await b.ev(`document.querySelector('.ed-image-panel button[title="Even gaps from left to right"]').disabled && /three or more/.test(document.querySelector('.ed-image-panel').textContent)`));
  }

  /* ---------------------------------------------------------------- groups */
  if (want('groups')) {
    console.log('-- groups');
    const { r, g, bl } = await threeRects('groups.png');
    await b.ev(`${E}.setSels(${J([r, bl])})`); await sleep(100);
    await b.key('g', { modifiers: META }); await sleep(200);
    const grp = await doc('D.groups');
    check('⌘G puts the selected layers in a group', grp && grp.length === 1 && (await L(r)).group === grp[0].id && (await L(bl)).group === grp[0].id && !(await L(g)).group, J(grp));
    check('  its members are next to each other in the stack', J(await doc('D.layers.map((l) => l.id)')).indexOf(r) >= 0 && await doc(`(() => { const i = D.layers.findIndex((l) => l.id === ${J(r)}), j = D.layers.findIndex((l) => l.id === ${J(bl)}); return Math.abs(i - j) === 1; })()`));
    check('  "Group layers" in the history', (await histLabel()) === 'Group layers');
    await b.ev(`(() => { const t = [...document.querySelectorAll('.ed-image-tab')].find((x) => x.textContent.trim() === 'Layers'); t.click(); })()`); await sleep(200);
    const rows = await evj(`[...document.querySelectorAll('.ed-image-layers .ed-image-lrow')].map((r) => (r.dataset.gid ? 'G:' : '') + (r.classList.contains('is-child') ? 'c:' : '') + r.querySelector('.ed-image-lname').textContent)`);
    check('the Layers panel shows the group with its two layers indented under it', rows.length === 5 && rows[0].startsWith('G:Group 1') && rows[1].startsWith('c:') && rows[2].startsWith('c:'), J(rows));
    // A click on a member on the canvas picks the whole group; ⌘-click picks the one layer.
    await b.ev(`${E}.setSels([])`); await b.ev(`${E}.setTool('move')`);
    await clickAt(100, 100);
    check('a click on a grouped layer picks the whole group', J((await sel()).sort()) === J([r, bl].sort()), J(await sel()));
    check('  the panel shows the group by name', /Group 1/.test(await b.ev(`document.querySelector('.ed-image-panel').textContent`)));
    await dragDoc(100, 100, 120, 110);
    check('  and a drag moves the group together', Math.abs((await L(r)).x - 120) < 0.01 && Math.abs((await L(bl)).x - 500) < 0.01 && (await L(g)).x === 300, J([await L(r), await L(bl)]));
    await clickAt(480 + 20, 300 + 10, META);
    check('⌘-click picks one layer inside the group', J(await sel()) === J([bl]), J(await sel()));
    // Collapse: the rows go, the group stays.
    await b.ev(`(() => { const t = [...document.querySelectorAll('.ed-image-tab')].find((x) => x.textContent.trim() === 'Layers'); t.click(); })()`); await sleep(150);
    await b.ev(`document.querySelector('.ed-image-grow .ed-image-caret').click()`); await sleep(150);
    check('collapsing the group hides its rows in the panel', (await b.ev(`document.querySelectorAll('.ed-image-layers .ed-image-lrow').length`)) === 3 && (await b.ev(`document.querySelector('.ed-image-grow').getAttribute('aria-expanded')`)) === 'false');
    await b.ev(`document.querySelector('.ed-image-grow .ed-image-caret').click()`); await sleep(150);
    // Hide the group: its layers vanish from the export.
    await b.ev(`document.querySelector('.ed-image-grow [aria-label^="Hide Group 1"]').click()`); await sleep(150);
    await snap();
    check('hiding the group hides all its layers in the export', !(await boxOf(RED)) && !(await boxOf(BLUE)) && Boolean(await boxOf(GREEN)));
    await undo();
    // Export the group on its own.
    const dl0 = await b.ev('window.__dl.length');
    await b.ev(`document.querySelector('.ed-image-grow [aria-label^="More for"]').click()`); await sleep(100);
    await b.ev(`[...document.querySelectorAll('.ed-image-menui')].find((x) => /Export group/.test(x.textContent)).click()`);
    await b.until(`window.__dl.length > ${dl0}`, 30000).catch(() => {});
    const gexp = JSON.parse(await b.ev(`(async () => { const d = window.__dl.at(-1); const bmp = await createImageBitmap(d.blob); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d'); x.drawImage(bmp, 0, 0); const at = (px, py) => [...x.getImageData(px, py, 1, 1).data]; return JSON.stringify({ name: d.name, w: bmp.width, h: bmp.height, tl: at(2, 2), br: at(bmp.width - 3, bmp.height - 3), mid: at(Math.round(bmp.width / 2), Math.round(bmp.height / 2)) }); })()`));
    // Red 80 × 60 at (120, 110), blue 100 × 40 at (500, 310): union 80..550, 80..330.
    check('Export group as PNG saves just the group, cut to its edges', gexp && gexp.name === 'Group 1.png' && gexp.w === 470 && gexp.h === 250, J(gexp));
    check('  red at one corner, blue at the other, clear between', gexp && near(gexp.tl, RED, 10) && near(gexp.br, BLUE, 10) && gexp.mid[3] === 0, J(gexp));
    // Arrange: grouping put both above the green layer; the group moves as a block under it.
    await b.ev(`${E}.setSels(${J([r, bl])})`);
    const order0 = await doc('D.layers.map((l) => l.id)');
    await b.key('[', { modifiers: META, code: 'BracketLeft' }); await sleep(150);
    const order1 = await doc('D.layers.map((l) => l.id)');
    check('⌘[ moves the whole group down past the next layer', order0.indexOf(g) < Math.min(order0.indexOf(r), order0.indexOf(bl)) && order1.indexOf(g) > Math.max(order1.indexOf(r), order1.indexOf(bl)) && Math.abs(order1.indexOf(r) - order1.indexOf(bl)) === 1, J({ order0, order1 }));
    await undo();
    // A grouped layer moved past the edge of its group leaves it.
    await b.ev(`${E}.setSels(${J([r])})`);
    const top = await doc(`(() => { const i = D.layers.findIndex((l) => l.id === ${J(r)}), j = D.layers.findIndex((l) => l.id === ${J(bl)}); return i > j; })()`);
    await b.key(top ? ']' : '[', { modifiers: META, code: top ? 'BracketRight' : 'BracketLeft' }); await sleep(150);
    check('arranging one member past the edge of its group takes it out', !(await L(r)).group && (await histLabel()) === 'Move out of group', await histLabel());
    await undo();
    // Drag the green layer's row onto a member: it joins the group.
    await b.ev(`(() => { const t = [...document.querySelectorAll('.ed-image-tab')].find((x) => x.textContent.trim() === 'Layers'); t.click(); })()`); await sleep(150);
    const rowAt = (id) => evj(`(() => { const r = document.querySelector('.ed-image-lrow[data-id="' + ${J(id)} + '"] .ed-image-lgrip').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const [gx0, gy0] = await rowAt(g); const [, my] = await rowAt(r);
    await b.drag(gx0, gy0, gx0, my, 10); await sleep(200);
    check('dragging a layer row onto a group member puts it in the group', (await L(g)).group === (await L(r)).group && Boolean((await L(g)).group), J(await L(g)));
    check('  the group still holds together', await doc(`(() => { const ids = D.layers.map((l) => l.group || '-'); const gid = D.groups[0].id; const f = ids.indexOf(gid), l = ids.lastIndexOf(gid); return ids.slice(f, l + 1).every((x) => x === gid); })()`));
    await undo();
    // Ungroup.
    await b.ev(`${E}.setSels(${J([r, bl])})`);
    await b.key('g', { modifiers: META | SHIFT }); await sleep(150);
    check('⇧⌘G ungroups; the layers stay selected', !(await doc('D.groups')) && !(await L(r)).group && (await sel()).length === 2, J(await doc('D.groups')));
    await undo();
    check('undo brings the group back', (await doc('D.groups.length')) === 1);
    // The group survives the session store and a reload of the history.
    check('groups are in the saved document', await b.ev(`new Promise((res) => setTimeout(() => { const r = indexedDB.open('oxi-image-editor'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('session'); q.onsuccess = () => res(Boolean(q.result && q.result.doc && q.result.doc.groups && q.result.doc.groups.length === 1)); q.onerror = () => res(false); }; r.onerror = () => res(false); }, 900))`));
  }
} catch (e) {
  check('round-2 suite ran without throwing', false, e.stack || String(e));
}
t.finish(b);
