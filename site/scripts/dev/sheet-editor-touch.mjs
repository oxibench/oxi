// Spreadsheet editor on a phone (390 × 844, touch): icon-only header, formula bar on top, bottom toolbar, tap to select,
// double-tap to edit, long-press menus as bottom sheets, the selection handle, touch scrolling and "tap" wording.
// Usage: PORT=8155 node site/scripts/dev/sheet-editor-touch.mjs
import fs from 'node:fs';
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 390, height: 844, mobile: true });
const { X, tap, cellXY, b } = t;
const SHOT = process.env.SHOT || '';
const sel = () => X(`[X.S.ar, X.S.ac, X.S.er, X.S.ec].join()`);
const touch = (type, x, y) => b.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
// Close a dialog the way a phone user does: tap its close button. (Escape sent over CDP to a modal dialog under touch
// emulation stalls Chrome's later touch input, and phones have no Escape key anyway.)
const closeDlg = async () => { const c = await rect('dialog[open] .ed-sheet-dlg-head button'); if (c) await tap(c.x, c.y); await sleep(150); };
const rect = (q) => X(`(() => { const e = document.querySelector(${JSON.stringify(q)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, top: r.top, bottom: r.bottom, vis: getComputedStyle(e).display !== 'none' && r.width > 0 }; })()`);

try {
  R.check(await X(`matchMedia('(pointer: coarse)').matches`), 'the phone reports a coarse pointer');
  R.check(/Excel, OpenDocument, CSV, TSV or JSON/.test(await X(`document.querySelector('.ed-sheet-drop').textContent`)) && !/Drop a/.test(await X(`document.querySelector('.ed-sheet-drop').textContent`)), 'empty state wording fits touch (no "drop")');
  const btns = await X(`[...document.querySelectorAll('.ed-sheet-empty-actions button')].map(b => b.getBoundingClientRect().height)`);
  R.check(btns.every((h) => h >= 40), 'empty-state buttons are at least 40 px tall', btns.join());
  const smp = await rect('.ed-sheet-sample');
  await tap(smp.x, smp.y);
  await t.waitFor(`X.book.sheets.length === 2`, 5000, 'sample');
  await sleep(300);
  // layout
  const hd = await X(`[...document.querySelectorAll('.ed-sheet-top .ed-hd-lbl')].map(l => getComputedStyle(l).display).join()`);
  R.check(hd.split(',').every((d) => d === 'none'), 'header buttons are icons only on a phone', hd);
  const hb = await X(`[...document.querySelectorAll('.ed-sheet-top button')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().height))`);
  R.check(hb.every((h) => h >= 40), 'header buttons are 40 px touch targets', hb.join());
  const bar = await rect('.ed-sheet-bar'), mbar = await rect('.ed-sheet-mbar'), fx = await rect('.ed-sheet-fbar'), grid = await rect('.ed-sheet-gridwrap');
  R.check(!bar.vis && mbar.vis && mbar.top >= grid.bottom - 1, 'the toolbar moves to a bottom bar', JSON.stringify({ bar: bar.vis, mbar: mbar.top, grid: grid.bottom }));
  R.check(fx.vis && fx.bottom <= grid.top + 1, 'the formula bar sits on top of the grid');
  R.check((await X(`document.documentElement.scrollWidth`)) <= 390, 'no sideways page overflow', String(await X(`document.documentElement.scrollWidth`)));
  R.check((await X(`X.ui.sink.getAttribute('inputmode')`)) === 'none', 'selecting a cell does not pop up the keyboard');
  const mbtns = await X(`[...document.querySelectorAll('.ed-sheet-mbtn')].map(b => b.dataset.cmd).join()`);
  R.check(['edit', 'copy', 'paste', 'bold', 'insert', 'delete', 'sort', 'filter', 'find'].every((c) => mbtns.includes(c)), 'bottom bar has edit, clipboard, format, insert, delete, sort, filter and find', mbtns);

  // tap to select, double-tap to edit
  let p = await cellXY('B3');
  await tap(p.x, p.y);
  R.check((await sel()) === '2,1,2,1', 'tap selects a cell', await sel());
  R.check(await X(`!X.ui.handle.hidden`), 'the selection handle shows');
  await sleep(450);
  await tap(p.x, p.y); await sleep(60); await tap(p.x, p.y);
  R.check(await X(`!!X.S.editing && document.activeElement === X.ui.cellIn`), 'double-tap edits the cell in place');
  const was = await X(`X.value('B3')`);
  await b.send('Input.insertText', { text: ' Coast' });
  await t.key('Enter');
  R.check((await X(`X.value('B3')`)) === was + ' Coast' && (await sel()) === '3,1,3,1', 'the edit adds to the text and Enter saves it', await X(`X.value('B3')`));
  // the Edit button
  const editBtn = await rect('.ed-sheet-mbtn[data-cmd="edit"]');
  await tap(editBtn.x, editBtn.y);
  R.check(await X(`!!X.S.editing`), 'the Edit button opens the editor');
  await t.key('Escape');
  R.check(await X(`!X.S.editing && !!document.querySelector('.sx-editor-mount .ed-sheet')`), 'Esc cancels editing and stays in the editor');
  // formula bar: tap it to edit there
  const fb = await rect('.ed-sheet-fbar-in');
  await X(`X.select('J2')`);
  await tap(fb.x, fb.y);
  await sleep(100);
  R.check(await X(`!!X.S.editing && X.S.editing.via === 'bar'`), 'tapping the formula bar edits the cell there');
  await b.send('Input.insertText', { text: '=1+2' });
  await t.key('Enter');
  R.check((await X(`X.value('J2')`)) === 3, 'formula entered in the formula bar', String(await X(`X.value('J2')`)));
  // headers
  await X(`X.select('A1')`);
  const colB = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); const c = X.cellCenter('B1'); return { x: c.x, y: r.top + X.geom().HH / 2 }; })()`);
  await tap(colB.x, colB.y);
  R.check(await X(`X.S.ac === 1 && X.S.er >= 1048575`), 'tap a column letter selects the column');
  const row4 = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); const c = X.cellCenter('A4'); return { x: r.left + X.geom().RW / 2, y: c.y }; })()`);
  await tap(row4.x, row4.y);
  R.check(await X(`X.S.ar === 3 && X.S.ec >= 16383`), 'tap a row number selects the row', await sel());
  // drag the handle to extend the selection
  p = await cellXY('B3');
  await tap(p.x, p.y);
  await sleep(100);
  const hdl = await rect('.ed-sheet-handle');
  const to = await cellXY('C6');
  await touch('touchStart', hdl.x, hdl.y);
  for (let i = 1; i <= 6; i++) await touch('touchMove', hdl.x + ((to.x - hdl.x) * i) / 6, hdl.y + ((to.y + 10 - hdl.y) * i) / 6);
  await touch('touchEnd');
  R.check((await sel()) === '2,1,5,2', 'drag the round handle to select a range', await sel());
  // long-press: a bottom-sheet menu
  p = await cellXY('C4');
  await X(`X.select('C4')`);
  await touch('touchStart', p.x, p.y); await sleep(700); await touch('touchEnd');
  await sleep(100);
  const menu = await X(`(() => { const m = document.querySelector('.ed-sheet-menu'); if (!m) return null; const r = m.getBoundingClientRect(); return { sheet: m.classList.contains('is-sheet'), bottom: Math.round(r.bottom), w: Math.round(r.width), items: [...m.querySelectorAll('.ed-sheet-menu-lbl')].map(x => x.textContent) }; })()`);
  R.check(menu && menu.sheet && menu.w >= 389 && menu.bottom >= 843 && menu.items.includes('Row above') && menu.items.includes('Copy'), 'long-press opens a bottom-sheet menu', JSON.stringify(menu));
  const ra = await X(`(() => { const b = [...document.querySelectorAll('.ed-sheet-menu-it')].find(x => x.textContent.includes('Row above')); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
  R.check(ra.h >= 40, 'menu items are 40 px or taller', String(ra.h));
  const fBefore = await X(`X.formula('Sales!F27')`);
  await tap(ra.x, ra.y);
  R.check((await X(`X.formula('Sales!F28')`)) === '=SUM(F2:F26)' && fBefore === '=SUM(F2:F25)', 'insert a row from the menu', await X(`X.formula('Sales!F28')`));
  // bottom bar: bold, filter
  await X(`X.select('C5')`);
  const boldBtn = await rect('.ed-sheet-mbtn[data-cmd="bold"]');
  await tap(boldBtn.x, boldBtn.y);
  R.check(await X(`!!(X.style('C5') || {}).b && document.querySelector('.ed-sheet-mbtn[data-cmd="bold"]').getAttribute('aria-pressed') === 'true'`), 'Bold from the bottom bar');
  const undoBtn = await rect('.ed-sheet-top .ed-sheet-histgroup button');
  await tap(undoBtn.x, undoBtn.y);
  R.check(await X(`!(X.style('C5') || {}).b`), 'undo from the header');
  // touch scrolling of the grid
  const g = await rect('.ed-sheet-scroll');
  await X(`X.ui.scroll.scrollTop = 0`);
  await b.send('Input.synthesizeScrollGesture', { x: Math.round(g.x), y: Math.round(g.y + 100), yDistance: -400, gestureSourceType: 'touch', speed: 1200 });
  await sleep(300);
  const st = await X(`X.ui.scroll.scrollTop`);
  R.check(st > 150, 'a swipe scrolls the grid', String(st));
  R.check((await sel()) === '4,2,4,2', 'a swipe does not change the selection', await sel());
  await X(`X.redrawNow()`);
  // after scrolling, a tap still lands on the right cell
  const tgt = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); return { x: r.left + X.geom().RW + 20, y: r.top + 300 }; })()`);
  await tap(tgt.x, tgt.y);
  const expectRow = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); return Math.floor((300 - X.geom().HH + X.ui.scroll.scrollTop) / X.geom().RH); })()`);
  R.check((await X(`X.S.ar`)) === expectRow, 'tap after scrolling selects the cell under the finger', `${await X(`X.S.ar`)} vs ${expectRow}`);
  // filter panel as a bottom sheet
  await X(`X.ui.scroll.scrollTop = 0`); await X(`X.redrawNow()`);
  await X(`X.cmd.toggleFilter()`);
  await X(`X.redrawNow()`);
  const fbtn = await X(`(() => { const c = X.cellCenter('B1'); const w = X.S.cur.colW[1] || 96; return { x: c.x - Math.min(w, 60) / 2 + w - 9, y: c.y }; })()`);
  await tap(fbtn.x, fbtn.y);
  await sleep(150);
  const fd = await X(`(() => { const d = document.querySelector('dialog[open]'); if (!d) return null; const r = d.getBoundingClientRect(); return { title: d.querySelector('h2').textContent, w: Math.round(r.width), bottom: Math.round(r.bottom), n: d.querySelectorAll('.ed-sheet-fitem').length }; })()`);
  R.check(fd && /Filter Region/.test(fd.title) && fd.w >= 389 && fd.bottom >= 843 && fd.n >= 5, 'tap a header arrow: the filter opens as a bottom sheet', JSON.stringify(fd));
  await closeDlg();
  await X(`X.cmd.toggleFilter()`);
  // help speaks of taps. On a phone the header's Help sits in its More menu (editors/frame.js); tap More, then the entry.
  const directHelp = await rect('.ed-sheet-top button[aria-label="Touch gestures"]');
  if (directHelp && directHelp.w) await tap(directHelp.x, directHelp.y);
  else {
    const more = await rect('.ed-sheet-top .ed-fr-more');
    await tap(more.x, more.y);
    await sleep(150);
    const item = await X(`(() => { const b = [...document.querySelectorAll('.ed-fr-menu [role^=menuitem]')].find((x) => /Touch gestures/.test(x.textContent)); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await tap(item.x, item.y);
  }
  const ht = await X(`document.querySelector('dialog[open]') ? document.querySelector('dialog[open]').textContent : ''`);
  R.check(/Touch gestures/.test(ht) && /Double-tap/.test(ht) && /Long-press/.test(ht) && !/click/i.test(ht), 'help lists touch gestures with "tap" wording');
  await closeDlg();
  // export dialog on a phone
  const ex = await rect('.ed-sheet-exportbtn');
  await tap(ex.x, ex.y);
  const ed = await X(`(() => { const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect(); return { w: Math.round(r.width), fit: r.top >= 0, cols: getComputedStyle(d.querySelector('.ed-sheet-fmts')).gridTemplateColumns.split(' ').length }; })()`);
  R.check(ed.w >= 389 && ed.fit && ed.cols === 2, 'export opens as a full-width sheet with two format columns', JSON.stringify(ed));
  if (SHOT) await t.shot(SHOT.replace(/\.png$/, '') + '-export.png');
  await closeDlg();
  // tabs: tap to switch
  const tab = await X(`(() => { const b = document.querySelectorAll('.ed-sheet-tab')[1]; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
  await tap(tab.x, tab.y);
  R.check((await X(`X.S.cur.name`)) === 'Summary' && tab.h >= 40, 'tap a sheet tab to switch (40 px tall)');
  if (SHOT) await t.shot(SHOT);
  R.check(t.errors.length === 0, 'no console errors', t.errors.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
} finally {
  t.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
void fs;
