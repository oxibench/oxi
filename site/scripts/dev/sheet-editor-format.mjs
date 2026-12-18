// Spreadsheet editor formatting: fill and text colour, italic, underline, strikethrough, font size, wrap, vertical alignment,
// borders, merged cells, and pasting them from Excel and Google Sheets (text/html). Each feature is applied through the toolbar and checked in the style model, in the canvas pixels
// (fill and border), in undo/redo, after a reload, after an XLSX and an ODS round trip (the bytes are also decoded by the
// engine in the page), and for files written by Excel and LibreOffice. Merged cells: selection, keys, editing, insert, delete,
// sort. The phone Format sheet at 390 × 844. A hostile XLSX with thousands of styles and overlapping merges.
// Usage: PORT=8155 node site/scripts/dev/sheet-editor-format.mjs   (serve the site first: PORT=8155 node site/scripts/serve.mjs)
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 1440, height: 900 });
const { XA, key, type, click, cellXY, MOD } = t;
// X takes an expression; several statements are wrapped so they can run in one call
const wrap = (tt) => (e) => tt.X(/;/.test(e) && !/^\s*\(/.test(e) ? `(() => { ${e}; return true; })()` : e);
const X = wrap(t);
const SHIFT = 8;
const j = JSON.stringify;
const st = (ref) => X(`X.style(${j(ref)})`);
const bd = async (ref) => ((await st(ref)) || {}).bd || '';
const sel = (a, b) => X(`X.select(${j(a)}${b ? ', ' + j(b) : ''})`);
const near = (c, want, tol = 6) => Array.isArray(c) && c.every((v, i) => Math.abs(v - want[i]) <= tol);
/** Canvas colour at (dx, dy) from the top-left of a cell, after a fresh draw. */
const px = (ref, dx, dy) => X(`(() => { X.redrawNow(); const b = X.cellBox(${j(ref)}); return X.pixel(b.x + ${dx}, b.y + ${dy}); })()`);
/** The darkest pixel within 2 px of an edge of a cell: 'top', 'bottom', 'left' or 'right'. */
const edge = (ref, side) => X(`(() => {
  X.redrawNow();
  const b = X.cellBox(${j(ref)});
  let min = 765;
  for (let k = -2; k <= 1; k++) {
    const [x, y] = ${j(side)} === 'top' ? [b.x + b.w / 2 + 3, b.y + k] : ${j(side)} === 'bottom' ? [b.x + b.w / 2 + 3, b.y + b.h + k] : ${j(side)} === 'left' ? [b.x + k, b.y + b.h / 2 + 3] : [b.x + b.w + k, b.y + b.h / 2 + 3];
    const p = X.pixel(x, y); min = Math.min(min, p[0] + p[1] + p[2]);
  }
  return min;
})()`);
// every toast the shell shows (watched in the DOM, as the hostile suite does)
const watch = () => t.b.ev(`(() => { window.__seen = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList && n.classList.contains('sx-toast')) window.__seen.push(n.textContent); }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
await watch();
const toasts = () => t.b.ev(`window.__seen.splice(0)`);
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

try {
  await X(`X.newBlank()`);
  await t.waitFor(`X.book.sheets.length === 1`);
  for (let r = 1; r <= 8; r++) for (let c = 0; c < 6; c++) await X(`X.setCell(${j('ABCDEFGH'[c] + r)}, ${j(c === 0 ? 'row ' + r : String(r * 10 + c))})`);

  /* ---------------- colours */
  await sel('C2', 'D3');
  await X(`X.cmd.fillColor('#ff0000')`);
  R.check((await st('C2')).bg === '#ff0000' && (await st('D3')).bg === '#ff0000' && !(await st('E2')), 'fill colour sets the whole selection', j(await st('C2')));
  // C2 holds text; sample its empty right-hand side, and a cell with a fill but no content
  await X(`X.select('J10'); X.cmd.fillColor('#00aa00')`);
  R.check(near(await px('J10', 20, 10), [0, 170, 0]), 'a filled cell is painted in that colour on the canvas', j(await px('J10', 20, 10)));
  R.check(near(await px('K10', 20, 10), await px('L10', 20, 10), 2), 'the cell next to it keeps the plain background');
  await X(`X.select('J11'); X.cmd.fillColor('#ffffff'); X.cmd.textColor('#0000ff'); X.setCell('J11', 'blue')`);
  R.check((await st('J11')).fg === '#0000ff', 'text colour is kept when the value changes');
  await X(`X.redrawNow()`);
  const ink = await X(`(() => { const b = X.cellBox('J11'); let best = [255, 255, 255]; for (let y = 2; y < b.h - 2; y++) for (let x = 2; x < 36; x++) { const p = X.pixel(b.x + x, b.y + y); if (p[2] - p[0] > best[2] - best[0]) best = p; } return best; })()`);
  R.check(ink[2] > 150 && ink[0] < 120, 'text is drawn in the text colour', j(ink));
  await sel('J10');
  await X(`X.cmd.fillColor('')`);
  R.check(!(await st('J10')), 'No fill removes the fill', j(await st('J10')));
  await X(`X.undo()`);
  R.check((await st('J10')).bg === '#00aa00', 'undo brings the fill back');
  await X(`X.redo()`);
  R.check(!(await st('J10')), 'redo removes it again');
  await X(`X.undo()`);

  /* ---------------- italic, underline, strikethrough, size, wrap, vertical alignment */
  await sel('A2');
  await key('i', MOD);
  R.check((await st('A2')).i === 1, 'Cmd+I makes italic');
  await key('u', MOD);
  R.check((await st('A2')).u === 1, 'Cmd+U underlines');
  await key('5', MOD);
  R.check((await st('A2')).sk === 1, 'Cmd+5 strikes through');
  await key('i', MOD);
  R.check((await st('A2')).i === 0 && (await st('A2')).u === 1, 'italic toggles off, underline stays');
  await X(`X.cmd.size(18)`);
  R.check((await st('A2')).sz === 18, 'font size');
  const h2 = await X(`X.cellBox('A2').h`);
  R.check(h2 > 28, 'a larger font makes the row taller', `${h2}px`);
  await X(`X.cmd.size(11)`);
  R.check(!(await st('A2')).sz && (await X(`X.cellBox('A2').h`)) === (await X(`X.cellBox('A3').h`)), 'the default size takes the row back to normal height');
  await sel('B4');
  await X(`X.setCell('B4', 'a long sentence that must wrap onto several lines inside this narrow cell')`);
  const h0 = await X(`X.cellBox('B4').h`);
  await X(`X.cmd.toggle('wr', 'Wrap text')`);
  const h1 = await X(`X.cellBox('B4').h`);
  R.check((await st('B4')).wr === 1 && h1 > h0 * 2, 'wrap text grows the row to fit', `${h0} → ${h1}`);
  await X(`X.undo()`);
  R.check((await X(`X.cellBox('B4').h`)) === h0, 'undo takes the height back too');
  await X(`X.redo()`);
  await X(`X.cmd.valign('m')`);
  R.check((await st('B4')).va === 'm', 'vertical alignment');
  await X(`X.cmd.valign('m')`);
  R.check(!(await st('B4')).va, 'the same vertical alignment again clears it');
  await X(`X.cmd.valign('b')`);
  await X(`X.cmd.clearFormat()`);
  R.check(!(await st('B4')), 'Clear formatting removes every look');
  await X(`X.undo()`);
  R.check((await st('B4')).wr === 1 && (await st('B4')).va === 'b', 'undo brings them all back');
  await X(`X.undo(); X.undo(); X.undo()`);

  /* ---------------- toolbar: dropdowns, palette, more panel */
  await sel('E6');
  await X(`document.querySelector('.ed-sheet-bar [data-cmd="fill-color"]').click()`);
  await sleep(150);
  const pal = await X(`(() => { const p = document.querySelector('.ed-sheet-pop--pal'); if (!p) return null; const sw = p.querySelectorAll('.ed-sheet-pal-grid .ed-sheet-sw').length; return { sw, none: !!p.querySelector('.ed-sheet-pal-none'), custom: !!p.querySelector('input[type=color]'), hex: !!p.querySelector('.ed-sheet-pal-hex'), r: p.getBoundingClientRect().toJSON() }; })()`);
  R.check(pal && pal.sw === 20 && pal.none && pal.custom && pal.hex, 'the fill palette: 20 swatches, none, custom colour', j(pal));
  await X(`document.querySelectorAll('.ed-sheet-pop--pal .ed-sheet-pal-grid .ed-sheet-sw')[3].click()`);
  await sleep(100);
  R.check(/^#[0-9a-f]{6}$/.test((await st('E6')).bg) && (await X(`!document.querySelector('.ed-sheet-pop')`)), 'a swatch fills the cell and closes the palette', j((await st('E6')).bg));
  R.check((await X(`getComputedStyle(document.querySelector('.ed-sheet-bar [data-cmd="fill-color"]')).getPropertyValue('--sw').trim()`)) === (await st('E6')).bg, 'the toolbar swatch shows the cell colour');
  await X(`document.querySelector('.ed-sheet-bar [data-cmd="text-color"]').click()`);
  await sleep(120);
  await X(`(() => { const i = document.querySelector('.ed-sheet-pop--pal .ed-sheet-pal-hex'); i.value = '#123456'; i.dispatchEvent(new Event('change', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await sleep(100);
  R.check((await st('E6')).fg === '#123456', 'a typed hex colour sets the text colour', j((await st('E6')).fg));
  await X(`document.querySelector('.ed-sheet-bar [data-cmd="format-panel"]').click()`);
  await sleep(150);
  R.check(await X(`!!document.querySelector('.ed-sheet-pop--fmt [data-cmd="strike"]') && !!document.querySelector('.ed-sheet-pop--fmt [data-cmd="wrap"]') && !!document.querySelector('.ed-sheet-pop--fmt [data-cmd="va-m"]') && !!document.querySelector('.ed-sheet-pop--fmt .ed-sheet-fp-size')`), 'the more-formatting panel has strikethrough, wrap, vertical alignment and size');
  await X(`document.querySelector('.ed-sheet-pop--fmt [data-cmd="strike"]').click()`);
  await sleep(80);
  R.check((await st('E6')).sk === 1, 'strikethrough from the panel');
  await key('Escape');
  const barFits = await X(`(() => { const b = document.querySelector('.ed-sheet-bar'); return { sw: b.scrollWidth, cw: b.clientWidth }; })()`);
  R.check(barFits.sw <= barFits.cw + 2, 'the whole toolbar fits at 1440 px without scrolling', j(barFits));
  await X(`X.undo(); X.undo(); X.undo()`);

  /* ---------------- borders */
  await sel('B3', 'D5');
  await X(`X.cmd.border('outer')`);
  await sel('K20');
  R.check((await bd('B3')).includes('t') && (await bd('B3')).includes('l') && !(await bd('C4')), 'outer border marks the edge cells only', `${(await bd('B3'))} / ${j(await st('C4'))}`);
  R.check((await edge('B3', 'top')) < 200 && (await edge('B3', 'left')) < 200 && (await edge('D5', 'bottom')) < 200 && (await edge('D5', 'right')) < 200, 'the border is drawn on the canvas at all four sides', j([await edge('B3', 'top'), await edge('B3', 'left'), await edge('D5', 'bottom'), await edge('D5', 'right')]));
  R.check((await edge('C4', 'top')) > 300 || (await edge('C4', 'top')) > (await edge('B3', 'top')) + 100, 'no line inside an outer border', String(await edge('C4', 'top')));
  await sel('B3', 'D5');
  await X(`X.cmd.border('inner')`);
  R.check((await bd('C4')).includes('t') && (await bd('C4')).includes('l'), 'inner border lines the cells inside');
  await X(`X.cmd.border('none')`);
  R.check(!(await st('B3')) && !(await st('C4')), 'no border clears the lot');
  await X(`X.cmd.border('all')`);
  R.check(['B3', 'C4', 'D5'].every(async () => true) && (await bd('C4')) === 'trbl' && (await bd('D5')) === 'trbl', 'all borders: every side of every cell');
  await X(`X.undo()`);
  R.check(!(await st('C4')), 'undo');
  await sel('F2');
  await X(`X.cmd.border('bottom')`);
  await sel('K20');
  R.check((await bd('F2')) === 'b' && !(await st('F3')), 'a bottom border does not style the empty cell below', `${await bd('F2')} ${j(await st('F3'))}`);
  R.check((await edge('F2', 'bottom')) < 200, 'bottom border visible');
  await X(`X.undo()`);
  await sel('F2'); await X(`X.cmd.fillColor('#33aa66')`); await sel('F2'); await X(`X.cmd.border('bottom')`);
  // the line on a styled neighbour is shared, so "No borders" on either cell clears it
  await sel('F1'); await X(`X.cmd.border('bottom')`); await sel('K20');
  R.check((await bd('F1')) === 'b' && (await bd('F2')).includes('t') && (await bd('F2')).includes('b'), 'a border shared with a styled cell is set on both', `${await bd('F1')} ${await bd('F2')}`);
  await sel('F2'); await X(`X.cmd.border('none')`); await sel('K20');
  R.check(!(await bd('F1')) && !(await bd('F2')), 'no border on one cell clears the shared line from both', `${await bd('F1')} ${await bd('F2')}`);
  await X(`X.undo(); X.undo(); X.undo(); X.undo()`);
  {
    const u0 = await X(`(() => { const u = X.S.cur.used(); return [u.rows, u.cols].join(); })()`);
    const [rows, cols] = u0.split(',').map(Number);
    const last = String.fromCharCode(64 + cols) + rows;
    await sel(last); await X(`X.cmd.border('outer')`); await sel('A1');
    const u1 = await X(`(() => { const u = X.S.cur.used(); return [u.rows, u.cols].join(); })()`);
    R.check(u1 === u0 && (await bd(last)) === 'trbl', 'a border on the last data cell does not grow the used range (or the export)', `${u0} -> ${u1} at ${last}`);
    await X(`X.undo()`);
  }
  await sel('B3', 'D5'); await X(`X.cmd.border('none')`);

  /* ---------------- merged cells */
  await sel('A1', 'A8');
  await X(`X.cmd.border('none')`);
  await sel('B2', 'C3');
  await X(`X.cmd.merge('all')`);
  const m1 = await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join())`);
  R.check(m1.length === 1 && m1[0] === '1,1,2,2', 'merge cells makes one merged range', j(m1));
  R.check((await X(`X.value('B2')`)) === 21 && (await X(`X.value('C2')`)) === null && (await X(`X.value('C3')`)) === null, 'only the top-left value is kept');
  R.check((await toasts()).some((x) => /top-left value/.test(x)), 'the toast says other values were removed, and that undo brings them back');
  const box = await X(`({ a: X.cellBox('B2'), c: X.cellBox('C3'), b3: X.cellBox('B3') })`);
  R.check(box.a.w >= 190 && box.a.h >= 44 && box.c.w === box.a.w && box.c.x === box.a.x && box.b3.y === box.a.y, 'the grid draws the merge as one cell', j(box.a));
  await X(`X.select('K20')`);
  const pt = await cellXY('C3');
  await click(pt.x, pt.y);
  R.check((await X(`[X.S.ar, X.S.ac].join()`)) === '1,1', 'clicking inside a merge makes its top-left the active cell', await X(`[X.S.ar, X.S.ac].join()`));
  await sel('B2');
  await key('ArrowRight');
  R.check((await X(`[X.S.ar, X.S.ac].join()`)) === '1,3', 'Right from a merged cell skips to the next cell beside it', await X(`[X.S.ar, X.S.ac].join()`));
  await key('ArrowLeft');
  R.check((await X(`[X.S.ar, X.S.ac].join()`)) === '1,1', 'Left comes back to the merge');
  await key('ArrowDown');
  R.check((await X(`[X.S.ar, X.S.ac].join()`)) === '3,1', 'Down from a merge skips the rows it covers', await X(`[X.S.ar, X.S.ac].join()`));
  await key('ArrowUp');
  R.check((await X(`[X.S.ar, X.S.ac].join()`)) === '1,1', 'Up lands on the merge');
  await type('merged!'); await key('Enter');
  R.check((await X(`X.value('B2')`)) === 'merged!' && (await X(`X.value('C2')`)) === null, 'typing into a merged cell writes the top-left cell', await X(`X.value('B2')`));
  await X(`X.setCell('F2', '=SUM(B2:C3)'); X.setCell('F3', '=C3')`);
  R.check((await X(`X.value('F2')`)) === 0 && (await X(`X.value('F3')`)) === null || (await X(`X.value('F3')`)) === 0, 'a formula over the merged area reads the top-left value (text counts as 0 in SUM)', j(await X(`[X.value('F2'), X.value('F3')]`)));
  await X(`X.setCell('B2', '7'); X.setCell('G2', '=B2+1')`);
  R.check((await X(`X.value('G2')`)) === 8, 'a reference to the top-left reads the value');
  await X(`X.cmd.fillColor('#ffcc00')`);
  await sel('B2');
  await X(`X.cmd.fillColor('#ffcc00')`);
  R.check(near(await px('B2', 10, 40), [255, 204, 0]) && near(await px('C3', 5, 5), [255, 204, 0]), 'the fill covers the whole merged cell on the canvas', j([await px('B2', 10, 40), await px('C3', 5, 5)]));
  await X(`X.undo()`);
  // merge across, unmerge, undo
  await sel('A6', 'C7');
  await X(`X.cmd.merge('across')`);
  R.check((await X(`X.S.cur.merges.length`)) === 3 && (await X(`X.S.cur.merges.some((m) => m.r0 === 5 && m.r1 === 5 && m.c0 === 0 && m.c1 === 2)`)), 'merge across makes one merge per row', j(await X(`X.S.cur.merges`)));
  await X(`X.undo()`);
  R.check((await X(`X.S.cur.merges.length`)) === 1, 'undo merge across');
  await X(`X.redo()`);
  await sel('A6', 'C7');
  await X(`X.cmd.merge('unmerge')`);
  R.check((await X(`X.S.cur.merges.length`)) === 1 && (await X(`X.S.cur.merges[0].r0`)) === 1, 'unmerge splits the merges in the selection only');
  await X(`X.undo()`);
  await X(`X.undo()`);
  R.check((await X(`X.S.cur.merges.length`)) === 1, 'undo / redo of merges and unmerges stays consistent', j(await X(`X.S.cur.merges.length`)));
  // insert and delete through a merge
  await X(`X.insertRows(2, 1)`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[1,1,3,2]]', 'inserting a row through a merge grows it', j(await X(`X.S.cur.merges`)));
  await X(`X.undo()`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[1,1,2,2]]', 'undo puts the merge back');
  await X(`X.insertRows(0, 2)`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[3,1,4,2]]', 'inserting above moves the merge down');
  await X(`X.undo()`);
  await X(`X.deleteRows(2, 1)`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[1,1,1,2]]', 'deleting one row of a 2 × 2 merge shrinks it to 1 × 2', j(await X(`X.S.cur.merges`)));
  await X(`X.undo()`);
  await X(`X.deleteCols(2, 1)`); await X(`X.deleteRows(2, 1)`);
  R.check((await X(`X.S.cur.merges.length`)) === 0, 'a merge left with a single cell is unmerged', j(await X(`X.S.cur.merges`)));
  await X(`X.undo()`); await X(`X.undo()`);
  await X(`X.deleteRows(1, 2)`);
  R.check((await X(`X.S.cur.merges.length`)) === 0, 'deleting every row of a merge removes it');
  await X(`X.undo()`);
  await X(`X.insertCols(2, 1)`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[1,1,2,3]]', 'inserting a column through a merge widens it');
  await X(`X.undo()`);
  await X(`X.deleteCols(0, 1)`);
  R.check(j(await X(`X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1])`)) === '[[1,0,2,1]]', 'deleting a column to its left moves the merge');
  await X(`X.undo()`);
  // sort refuses
  await X(`X.select('A1', 'F8')`);
  const before = await X(`X.value('A2') + '|' + X.value('A3')`);
  await toasts();
  await X(`X.sortBy(0, true, false)`);
  const sortToast = (await toasts()).join(' ');
  R.check(/merged/i.test(sortToast) && /Unmerge/i.test(sortToast), 'sort across a merge is refused with a plain sentence', sortToast);
  R.check((await X(`X.value('A2') + '|' + X.value('A3')`)) === before, 'nothing moved');
  await sel('B2');
  await X(`X.cmd.merge('unmerge')`);

  /* ---------------- copy and paste inside the editor keeps looks and merges */
  await sel('B2', 'C3');
  await X(`X.cmd.merge('all')`);
  await X(`X.cmd.fillColor('#99ccff'); X.cmd.toggle('i', 'Italic')`);
  await sel('B2', 'C3');
  await X(`X.cmd.copy(false)`);
  await sleep(150);
  await sel('E6');
  await XA(`(async () => { const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', X.S.clip.tsv); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(150);
  R.check((await st('E6')).bg === '#99ccff' && (await st('E6')).i === 1, 'paste keeps fill and italic', j(await st('E6')));
  R.check((await X(`X.S.cur.merges.some((m) => m.r0 === 5 && m.c0 === 4 && m.r1 === 6 && m.c1 === 5)`)), 'paste brings the merged cell along', j(await X(`X.S.cur.merges`)));
  await X(`X.undo()`);
  R.check(!(await st('E6')) && !(await X(`X.S.cur.merges.some((m) => m.r0 === 5)`)), 'undo takes the pasted looks and merge away');
  await X(`X.redo()`);
  const htmlOut = await XA(`(async () => { const d = new DataTransfer(); X.select('B2', 'C3'); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true })); return d.getData('text/html'); })()`);
  R.check(/colspan="2"/.test(htmlOut) && /rowspan="2"/.test(htmlOut) && /background:#99ccff/.test(htmlOut) && /font-style:italic/.test(htmlOut), 'the copied HTML has colspan, rowspan, fill and italic for other apps', htmlOut.slice(0, 220));
  await X(`X.undo()`); await X(`X.undo()`);

  /* ---------------- pasting formatted cells from other apps (text/html), written here to look like what they put on the clipboard */
  const pasteHtml = (ref, html, text = '') => XA(`(async () => { X.select(${j(ref)}); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${j(text)}); dt.setData('text/html', ${j(html)}); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 120)); return true; })()`);
  const mergesAt = (r0) => X(`X.S.cur.merges.filter((m) => m.r0 >= ${r0} && m.r0 < ${r0 + 8}).map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|')`);
  // Excel for Windows / Mac: a <style> block with element defaults (td {…}) and class rules (.xl65 {…}), classes and inline styles on cells
  const excelHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Excel.Sheet><meta name=Generator content="Microsoft Excel 15">
<style><!--table {mso-displayed-decimal-separator:"\\.";mso-displayed-thousand-separator:"\\,";}
@page {margin:.75in .7in .75in .7in;mso-header-margin:.3in;mso-footer-margin:.3in;}
tr {mso-height-source:auto;} col {mso-width-source:auto;} br {mso-data-placement:same-cell;}
td {padding-top:1px;padding-right:1px;padding-left:1px;mso-ignore:padding;color:black;font-size:11.0pt;font-weight:400;font-style:normal;text-decoration:none;font-family:"Aptos Narrow", sans-serif;mso-font-charset:0;mso-number-format:General;text-align:general;vertical-align:bottom;border:none;mso-background-source:auto;mso-pattern:auto;mso-protection:locked visible;white-space:nowrap;mso-rotate:0;}
.xl65 {mso-style-parent:style0;font-weight:700;}
.xl66 {mso-style-parent:style0;color:red;background:yellow;mso-pattern:black none;}
.xl67 {mso-style-parent:style0;border:.5pt solid windowtext;}
.xl68 {mso-style-parent:style0;text-align:center;vertical-align:middle;white-space:normal;}
.xl69 {mso-style-parent:style0;font-size:14.0pt;font-style:italic;text-decoration:underline;text-underline-style:single;}
.xl70 {mso-style-parent:style0;text-decoration:line-through;mso-number-format:"\\#\\,\\#\\#0\\.00\;\\[Red\\]\\#\\,\\#\\#0\\.00";}
--></style></head><body link="#467886" vlink="#96607D">
<table border=0 cellpadding=0 cellspacing=0 width=192 style='border-collapse:collapse;width:144pt'>
<!--StartFragment-->
 <col width=64 span=3 style='width:48pt'>
 <tr height=20 style='height:15.0pt'><td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Name</td><td class=xl66 align=right width=64 style='width:48pt'>12</td><td class=xl67 width=64 style='width:48pt'>boxed</td></tr>
 <tr height=40 style='height:30.0pt'><td colspan=2 height=40 class=xl68 style='height:30.0pt'>merged across</td><td class=xl69>big</td></tr>
 <tr height=20 style='height:15.0pt'><td rowspan=2 height=40 class=xl70 style='height:30.0pt'>tall</td><td style='border-top:.5pt solid windowtext;border-bottom:none'>top only</td><td>plain</td></tr>
 <tr height=20 style='height:15.0pt'><td height=20 style='height:15.0pt'>after</td><td class=xl65 style='font-weight:400'>inline wins</td></tr>
<!--EndFragment-->
</table></body></html>`;
  await pasteHtml('M20', excelHtml, 'Name\t12\tboxed\nmerged across\t\tbig\ntall\ttop only\tplain\n\tafter\tinline wins');
  const ex = await X(`({ m20: X.style('M20'), n20: X.style('N20'), o20: X.style('O20'), m21: X.style('M21'), o21: X.style('O21'), m22: X.style('M22'), n22: X.style('N22'), o22: X.style('O22'), n23: X.style('N23'), o23: X.style('O23'), v: [X.value('M20'), X.value('N20'), X.value('M21'), X.value('N23'), X.value('O23'), X.value('M23')] })`);
  R.check(ex.m20 && ex.m20.b === 1 && ex.o23 === null && ex.n23 === null, 'Excel paste: a bold class rule applies, and an inline font-weight overrides it', j([ex.m20, ex.o23]));
  R.check(ex.n20 && ex.n20.fg === '#ff0000' && ex.n20.bg === '#ffff00' && ex.n20.al === 'r' && ex.v[1] === 12, 'Excel paste: named text and fill colours, align=right, and the number stays a number', j([ex.n20, ex.v[1]]));
  R.check(ex.o20 && ex.o20.bd === 'trbl' && ex.n22 && ex.n22.bd === 't', 'Excel paste: a thin border on every side, and one on the top only ("border-bottom:none")', j([ex.o20, ex.n22]));
  R.check(ex.m21 && ex.m21.al === 'c' && ex.m21.va === 'm' && ex.m21.wr === 1, 'Excel paste: centred, middle and wrapped', j(ex.m21));
  R.check(ex.o21 && ex.o21.i === 1 && ex.o21.u === 1 && ex.o21.sz === 14 && ex.m22 && ex.m22.sk === 1, 'Excel paste: italic, underline, 14 pt and strikethrough', j([ex.o21, ex.m22]));
  R.check(ex.o22 === null && !(ex.m20 && ex.m20.bd), 'Excel paste: the td { … } defaults (black, 11 pt, bottom, no wrap) add nothing to plain cells', j([ex.o22, ex.m20]));
  R.check((await mergesAt(19)) === '20,12,20,13|21,12,22,12', 'Excel paste: colspan and rowspan become merged cells', await mergesAt(19));
  R.check(ex.v[0] === 'Name' && ex.v[2] === 'merged across' && ex.v[3] === 'after' && ex.v[4] === 'inline wins' && ex.v[5] == null, 'Excel paste: a row under a rowspan starts in the next free column', j(ex.v));
  await X(`X.undo()`);
  const exU = await X(`({ s: [X.style('M20'), X.style('N20'), X.style('O20'), X.style('M21')].filter(Boolean).length, v: X.value('M20') })`);
  R.check(exU.s === 0 && exU.v == null && (await mergesAt(19)) === '', 'Excel paste: one undo takes back the values, the looks and the merges', j(exU));
  await X(`X.redo()`);
  R.check(((await st('N20')) || {}).bg === '#ffff00' && (await mergesAt(19)) === '20,12,20,13|21,12,22,12', 'Excel paste: redo puts it all back');
  const n20px = await px('N20', 40, 6);
  R.check(near(n20px, [255, 255, 0], 12), 'Excel paste: the yellow fill is painted', j(n20px));

  // Google Sheets: gridlines as "td {border: 1px solid #cccccc}", every look inline, "vertical-align:bottom" on every cell
  const gs = '<meta charset="utf-8"><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style>'
    + '<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none" data-sheets-root="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody>'
    + '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Total</td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;background-color:#b6d7a8;color:#1155cc;text-align:right;" data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:42}">42</td></tr>'
    + '<tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;"><span style="font-style:italic;text-decoration:underline line-through;">both</span></td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:top;border-bottom:1px solid #000000;border-right:1px solid transparent;wrap-strategy:4;white-space:normal;word-wrap:break-word;">wrapped<br>two lines</td></tr>'
    + '<tr style="height:21px;"><td colspan="2" rowspan="1" style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:middle;text-align:center;font-size:18pt;color:rgb(204, 0, 0);">Title</td></tr></tbody></table>';
  await pasteHtml('M30', gs, 'Total\t42\nboth\t"wrapped\ntwo lines"\nTitle\t');
  const g = await X(`({ m30: X.style('M30'), n30: X.style('N30'), m31: X.style('M31'), n31: X.style('N31'), m32: X.style('M32'), v: [X.value('N30'), X.value('N31'), X.value('M32')] })`);
  R.check(g.m30 && g.m30.b === 1 && !g.m30.bd && g.n30 && !g.n30.bd, 'Sheets paste: bold, and the gridline rule (td { border }) does not become borders', j([g.m30, g.n30]));
  R.check(g.n30 && g.n30.bg === '#b6d7a8' && g.n30.fg === '#1155cc' && g.n30.al === 'r' && g.v[0] === 42, 'Sheets paste: fill, text colour and right alignment', j(g.n30));
  R.check(g.m31 && g.m31.i === 1 && g.m31.u === 1 && g.m31.sk === 1, 'Sheets paste: italic, underline and strikethrough from a <span> that holds the text', j(g.m31));
  R.check(g.n31 && g.n31.va === 't' && g.n31.wr === 1 && g.n31.bd === 'b' && g.v[1] === 'wrapped\ntwo lines', 'Sheets paste: top, wrapped, a bottom border (a transparent one is no line), <br> as a new line', j([g.n31, g.v[1]]));
  R.check(g.m32 && g.m32.al === 'c' && g.m32.va === 'm' && g.m32.sz === 18 && g.m32.fg === '#cc0000' && (await mergesAt(29)) === '31,12,31,13', 'Sheets paste: centred, middle, 18 pt, rgb() colour and colspan as a merge', j([g.m32, await mergesAt(29)]));

  // Hostile HTML: nothing runs, loads or lands in the page; huge spans and styles are capped
  const hostileHtml = '<style>@import url(http://127.0.0.1:9/x.css); .x { background: url(javascript:alert(1)); color: expression(alert(1)) }</style><table><tr>'
    + '<td class="x"><img src="http://127.0.0.1:9/p.png" onerror="window.__pwned = 1">pic</td><td><script>window.__pwned = 2<\/script>code</td>'
    + `<td style="${'color:red;'.repeat(60000)}font-weight:bold">long</td><td onclick="window.__pwned = 3"><a href="javascript:window.__pwned = 4">link</a></td></tr></table>`;
  const hT = Date.now();
  await pasteHtml('M40', hostileHtml, 'pic\tcode\tlong\tlink');
  const hx = await X(`({ pwned: window.__pwned || 0, imgs: document.querySelectorAll('img[src*="127.0.0.1"]').length, scripts: [...document.scripts].some((s) => /__pwned/.test(s.textContent)), v: [X.value('M40'), X.value('N40'), X.value('O40'), X.value('P40')], m40: X.style('M40'), o40: X.style('O40') })`);
  R.check(hx.pwned === 0 && hx.imgs === 0 && !hx.scripts && Date.now() - hT < 5000, 'hostile paste: no script, handler or image from the clipboard runs or enters the page', j(hx));
  R.check(j(hx.v) === j(['pic', 'window.__pwned = 2code', 'long', 'link']) || j(hx.v) === j(['pic', 'code', 'long', 'link']), 'hostile paste: only the text lands in the cells', j(hx.v));
  R.check(hx.m40 === null && hx.o40 && hx.o40.fg === '#ff0000' && hx.o40.b !== 1, 'hostile paste: url() and expression() give no colour; a style past the length cap is cut off', j([hx.m40, hx.o40]));
  const big = `<table><tr><td colspan="100000" rowspan="999999" style="background:#ff0000">huge</td></tr></table>`;
  await pasteHtml('M45', big, 'huge');
  const bx = await X(`({ v: X.value('M45'), m: X.S.cur.merges.filter((m) => m.r0 === 44).length, s: X.style('M45') })`);
  R.check(bx.v === 'huge' && bx.m === 0 && !bx.s, 'hostile paste: a span past the cell cap pastes the plain text, with no giant merge', j(bx));
  await X(`X.undo(); X.undo()`);

  // Copying out of the sheet puts the look on the clipboard as HTML too, and that HTML pastes back the same
  await sel('Q20'); await X(`X.setCell('Q20', 'out'); X.select('Q20'); X.cmd.toggle('b', 'Bold'); X.cmd.toggle('u', 'Underline'); X.cmd.toggle('wr', 'Wrap text'); X.cmd.size(14); X.cmd.textColor('#0000ff'); X.cmd.border('all'); X.cmd.valign('t'); X.cmd.align('c')`);
  const qs = await st('Q20');
  const outHtml = await XA(`(async () => { const d = new DataTransfer(); X.select('Q20'); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true })); return d.getData('text/html'); })()`);
  R.check(/font-weight:bold/.test(outHtml) && /text-decoration:underline/.test(outHtml) && /white-space:normal/.test(outHtml) && /font-size:14pt/.test(outHtml) && /color:#0000ff/.test(outHtml) && /border-top:1px solid/.test(outHtml) && /vertical-align:top/.test(outHtml) && /text-align:center/.test(outHtml), 'copy: the HTML on the clipboard has bold, underline, wrap, size, colour, borders and alignment', outHtml.slice(0, 300));
  await pasteHtml('S20', outHtml, 'other text, so the HTML is read');
  R.check(j(await st('S20')) === j(qs) && (await X(`X.value('S20')`)) === 'out', 'copy: that HTML pastes back as the same look', j([await st('S20'), qs]));
  // leave the sheet as it was for the round trips below: undo back past the Excel paste
  for (let k = 0; k < 30 && ((await X(`X.value('M20')`)) != null || (await X(`X.value('Q20')`)) != null); k++) await X(`X.undo()`);
  R.check((await X(`X.value('M20')`)) == null && (await mergesAt(19)) === '' && (await mergesAt(29)) === '' && !(await st('Q20')), 'the pasted and copied cells undo away step by step');

  /* ---------------- history, reload */
  await sel('H1'); await X(`X.cmd.fillColor('#ab1234'); X.cmd.toggle('u', 'Underline'); X.cmd.size(14)`);
  await sel('H3', 'I4'); await X(`X.cmd.merge('all')`);
  await sel('H3', 'I4'); await X(`X.cmd.border('outer'); X.cmd.fillColor('#33aa66')`);
  await X(`X.setCell('H7', 'tall'); X.select('H7'); X.cmd.toggle('wr', 'Wrap text')`);
  const snap = () => X(`({ h1: X.style('H1'), merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), bd: X.style('H3').bd, h4: X.style('I4').bd, bg: X.style('H3').bg, rowH: X.cellBox('H1').h })`);
  const s1 = await snap();
  await XA(`X.saveNow(true)`);
  await sleep(400);
  const t2 = await openSheet({ b: t.b, fresh: false });
  await watch();
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  const s2 = await t2.X(`({ h1: X.style('H1'), merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), bd: X.style('H3').bd, h4: X.style('I4').bd, bg: X.style('H3').bg, rowH: X.cellBox('H1').h })`);
  R.check(j(s1) === j(s2), 'reload restores fill, size, underline, borders and merges', j(s2));
  R.check(s2.merges.includes('2,7,3,8') && s2.h1.bg === '#ab1234' && s2.h1.sz === 14 && s2.h1.u === 1, 'the restored values are the ones set', j(s2));
  const same = (t2.X === X);
  void same;
  

  /* ---------------- XLSX round trip */
  const xl = await t2.XA(`(async () => {
    const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer());
    const back = await X.engineDecode(u, 'xlsx'); const z = C.openZip(u);
    const styles = new TextDecoder().decode(await z.read('xl/styles.xml')); const sheet = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml'));
    window.__xlsx = u;
    return { rows: back[0].rows.length, v: back[0].rows[0][7], fills: (styles.match(/<fill>/g) || []).length, fonts: (styles.match(/<font>/g) || []).length, borders: (styles.match(/<border>/g) || []).length, hasRGB: /FFAB1234/i.test(styles), merge: [...sheet.matchAll(/<mergeCell ref="([^"]+)"/g)].map((m) => m[1]).join(), cnt: /<mergeCells count="2">/.test(sheet), ul: /<u\\/>/.test(styles), sz: /<sz val="14"\\/>/.test(styles), thin: /style="thin"/.test(styles) };
  })()`);
  R.check(xl.rows >= 7 && xl.hasRGB && xl.merge === 'B2:C3,H3:I4' && xl.cnt && xl.ul && xl.sz && xl.thin && xl.fills >= 3, 'XLSX holds fills, fonts, borders and <mergeCells>; the engine decodes it', j(xl));
  await t2.XA(`(async () => { await X.clearAll(); await X.openFile(new File([window.__xlsx], 'fmt.xlsx')); return true; })()`);
  await t2.waitFor(`X.book.sheets.length === 1`);
  const x2 = await t2.X(`({ h1: X.style('H1'), merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), bd: X.style('H3').bd, bg: X.style('H3').bg, h7: X.style('H7') })`);
  R.check(x2.h1.bg === '#ab1234' && x2.h1.u === 1 && x2.h1.sz === 14 && x2.merges.includes('2,7,3,8') && x2.bd.includes('t') && x2.bg === '#33aa66' && x2.h7.wr === 1, 'reopening the XLSX shows the fill, size, underline, border, merge and wrap', j(x2));

  /* ---------------- ODS round trip */
  const od = await t2.XA(`(async () => {
    const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer());
    const back = await X.engineDecode(u, 'ods'); const z = C.openZip(u);
    const ct = new TextDecoder().decode(await z.read('content.xml'));
    window.__ods = u;
    return { rows: back[0].rows.length, span: /table:number-columns-spanned="2"/.test(ct) && /table:number-rows-spanned="2"/.test(ct), covered: /<table:covered-table-cell/.test(ct), bg: /fo:background-color="#ab1234"/i.test(ct), border: /fo:border-top="[^"]*solid/.test(ct), under: /style:text-underline-style="solid"/.test(ct), size: /fo:font-size="14pt"/.test(ct), wrap: /fo:wrap-option="wrap"/.test(ct) };
  })()`);
  R.check(od.span && od.covered && od.bg && od.border && od.under && od.size && od.wrap, 'ODS holds fills, borders, fonts, wrap and spanned/covered cells; the engine decodes it', j(od));
  await t2.XA(`(async () => { await X.clearAll(); await X.openFile(new File([window.__ods], 'fmt.ods')); return true; })()`);
  await t2.waitFor(`X.book.sheets.length === 1`);
  const o2 = await t2.X(`({ h1: X.style('H1'), merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), bd: X.style('H3').bd, bg: X.style('H3').bg, h7: X.style('H7') })`);
  R.check(o2.h1.bg === '#ab1234' && o2.h1.u === 1 && o2.h1.sz === 14 && o2.merges.includes('2,7,3,8') && o2.bd.includes('t') && o2.bg === '#33aa66' && o2.h7.wr === 1, 'reopening the ODS shows the fill, size, underline, border, merge and wrap', j(o2));

  /* ---------------- files from Excel and LibreOffice */
  const excel = await t2.XA(`(async () => {
    const enc = (s) => new TextEncoder().encode(s);
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ' + ns + '>'
      + '<fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font><font><b/><i/><u/><strike/><sz val="14"/><color rgb="FFC00000"/><name val="Calibri"/></font><font><sz val="9"/><color indexed="12"/><name val="Calibri"/></font></fonts>'
      + '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.39997558519241921"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor indexed="10"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="medium"><color auto="1"/></bottom><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
      + '<xf numFmtId="0" fontId="2" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/></cellXfs></styleSheet>';
    const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ' + ns + '><sheetData>'
      + '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>Title</t></is></c><c r="B1" s="1"/><c r="C1" s="1"/></row>'
      + '<row r="2" ht="60" customHeight="1"><c r="A2" s="2" t="inlineStr"><is><t>a long wrapped note in a tall merged cell</t></is></c><c r="B2" s="3"><v>5</v></c><c r="C2" s="4"><v>6</v></c></row>'
      + '<row r="3"><c r="A3" s="2"/></row></sheetData><mergeCells count="2"><mergeCell ref="A1:C1"/><mergeCell ref="A2:A3"/></mergeCells></worksheet>';
    const files = [
      { name: '[Content_Types].xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
      { name: '_rels/.rels', data: enc('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
      { name: 'xl/workbook.xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><workbook ' + ns + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: enc('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
      { name: 'xl/styles.xml', data: enc(styles) }, { name: 'xl/worksheets/sheet1.xml', data: enc(sheet) },
    ];
    const bytes = await C.buildZip(files);
    await X.clearAll();
    await X.openFile(new File([bytes], 'excel.xlsx'));
    const a1 = X.style('A1'), a2 = X.style('A2'), b2 = X.style('B2'), c2 = X.style('C2');
    return { a1, a2, b2, c2, merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), rowH: X.cellBox('A2').h, v: X.value('B2') };
  })()`);
  R.check(excel.a1 && excel.a1.bg === '#ffff00' && excel.a1.fg === '#c00000' && excel.a1.b === 1 && excel.a1.i === 1 && excel.a1.u === 1 && excel.a1.sk === 1 && excel.a1.sz === 14 && excel.a1.bd === 'trbl', 'an Excel file: fill, font colour, bold, italic, underline, strike, size and borders show', j(excel.a1));
  R.check(excel.a2 && excel.a2.wr === 1 && excel.a2.va === 'm' && excel.a2.al === 'c' && /^#[0-9a-f]{6}$/.test(excel.a2.bg) && hex(excel.a2.bg)[2] > hex(excel.a2.bg)[0], 'an Excel file: a theme colour with a tint becomes a real light blue; wrap and centring show', j(excel.a2));
  R.check(excel.b2 && /^#[0-9a-f]{6}$/.test(excel.b2.bg) && /^#[0-9a-f]{6}$/.test(excel.b2.fg), 'an Excel file: indexed colours are resolved', j(excel.b2));
  R.check(excel.merges === '0,0,0,2|1,0,2,0' && excel.rowH >= 78, 'an Excel file: merged cells and the 60 pt row height', j({ m: excel.merges, h: excel.rowH }));
  const lo = await t2.XA(`(async () => {
    const enc = (s) => new TextEncoder().encode(s);
    const content = '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" office:version="1.3">'
      + '<office:automatic-styles>'
      + '<style:style style:name="ro2" style:family="table-row"><style:table-row-properties style:row-height="1.2in" style:use-optimal-row-height="false"/></style:style>'
      + '<style:style style:name="ce1" style:family="table-cell"><style:table-cell-properties fo:background-color="#729fcf" fo:border="0.74pt solid #000000" style:vertical-align="middle" fo:wrap-option="wrap"/><style:text-properties fo:color="#ff0000" fo:font-style="italic" fo:font-weight="bold" style:text-underline-style="solid" style:text-line-through-style="solid" fo:font-size="16pt"/></style:style>'
      + '</office:automatic-styles><office:body><office:spreadsheet><table:table table:name="LO">'
      + '<table:table-column table:number-columns-repeated="4"/>'
      + '<table:table-row table:style-name="ro2"><table:table-cell table:style-name="ce1" table:number-columns-spanned="2" table:number-rows-spanned="2" office:value-type="string"><text:p>LibreOffice</text:p></table:table-cell><table:covered-table-cell table:style-name="ce1"/><table:table-cell office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell></table:table-row>'
      + '<table:table-row><table:covered-table-cell table:style-name="ce1"/><table:covered-table-cell table:style-name="ce1"/><table:table-cell office:value-type="float" office:value="4"><text:p>4</text:p></table:table-cell></table:table-row>'
      + '</table:table></office:spreadsheet></office:body></office:document-content>';
    const files = [
      { name: 'mimetype', data: enc('application/vnd.oasis.opendocument.spreadsheet') },
      { name: 'META-INF/manifest.xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>') },
      { name: 'content.xml', data: enc(content) },
    ];
    const bytes = await C.buildZip(files);
    await X.clearAll();
    await X.openFile(new File([bytes], 'lo.ods'));
    return { a1: X.style('A1'), merges: X.S.cur.merges.map((m) => [m.r0, m.c0, m.r1, m.c1].join()).join('|'), v: X.value('A1'), c1: X.value('C1'), h: X.cellBox('A1').h };
  })()`);
  R.check(lo.a1 && lo.a1.bg === '#729fcf' && lo.a1.fg === '#ff0000' && lo.a1.i === 1 && lo.a1.b === 1 && lo.a1.u === 1 && lo.a1.sk === 1 && lo.a1.sz === 16 && lo.a1.va === 'm' && lo.a1.wr === 1 && lo.a1.bd === 'trbl', 'a LibreOffice file: fill, font, border, wrap and vertical alignment show', j(lo.a1));
  R.check(lo.merges === '0,0,1,1' && lo.v === 'LibreOffice' && lo.c1 === 3 && lo.h >= 100, 'a LibreOffice file: the spanned cells are one merge; row height 1.2 in', j(lo));

  /* ---------------- hostile XLSX: thousands of styles, overlapping and absurd merges */
  const hostile = await t2.XA(`(async () => {
    const enc = (s) => new TextEncoder().encode(s);
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const N = 6000;
    let fonts = '', fills = '', xfs = '';
    for (let i = 0; i < N; i++) {
      fonts += '<font><sz val="' + (6 + (i % 60)) + '"/><color rgb="FF' + (i * 2654435 % 16777216).toString(16).padStart(6, '0') + '"/></font>';
      fills += '<fill><patternFill patternType="solid"><fgColor rgb="FF' + (i * 40503 % 16777216).toString(16).padStart(6, '0') + '"/></patternFill></fill>';
      xfs += '<xf fontId="' + i + '" fillId="' + (i + 2) + '" borderId="0" applyFont="1" applyFill="1"/>';
    }
    const styles = '<?xml version="1.0"?><styleSheet ' + ns + '><fonts count="' + N + '">' + fonts + '</fonts><fills count="' + (N + 2) + '"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + fills + '</fills><borders count="1"><border/></borders><cellXfs count="' + N + '">' + xfs + '</cellXfs></styleSheet>';
    let rows = '';
    for (let r = 1; r <= 3000; r++) rows += '<row r="' + r + '"><c r="A' + r + '" s="' + (r % N) + '"><v>' + r + '</v></c><c r="B' + r + '" s="99999"><v>1</v></c></row>';
    const merges = ['A1:B2', 'B2:C3', 'A1:A1', 'A2:A1048576', 'XFD1:XFE5', 'A1:B2', 'C1:D2', 'ZZ9:AAA12', 'bogus', 'A5:C7', 'B6:D8'];
    for (let i = 0; i < 4000; i++) merges.push('F' + (10 + i * 2) + ':G' + (11 + i * 2));
    const sheet = '<?xml version="1.0"?><worksheet ' + ns + '><sheetData>' + rows + '</sheetData><mergeCells count="' + merges.length + '">' + merges.map((m) => '<mergeCell ref="' + m + '"/>').join('') + '</mergeCells></worksheet>';
    const files = [
      { name: '[Content_Types].xml', data: enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>') },
      { name: '_rels/.rels', data: enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
      { name: 'xl/workbook.xml', data: enc('<?xml version="1.0"?><workbook ' + ns + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hostile" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
      { name: 'xl/styles.xml', data: enc(styles) }, { name: 'xl/worksheets/sheet1.xml', data: enc(sheet) },
    ];
    const bytes = await C.buildZip(files);
    await X.clearAll();
    const t0 = performance.now();
    await X.openFile(new File([bytes], 'hostile.xlsx'));
    const ms = performance.now() - t0;
    const ms1 = X.S.cur ? X.S.cur.merges : [];
    let overlap = false; const seen = new Set();
    for (const m of ms1) for (let r = m.r0; r <= m.r1 && !overlap; r++) for (let c = m.c0; c <= m.c1; c++) { const k = r * 16384 + c; if (seen.has(k)) { overlap = true; break; } seen.add(k); }
    return { ms, sheets: X.book.sheets.length, merges: ms1.length, overlap, a1: X.style('A1'), a3000: X.style('A3000'), distinct: new Set(Array.from({ length: 3000 }, (_, i) => X.style('A' + (i + 1)))).size, inRange: ms1.every((m) => m.r1 < 1048576 && m.c1 < 16384 && m.r0 >= 0 && m.c0 >= 0), v: X.value('A3000') };
  })()`);
  R.check(hostile.sheets === 1 && hostile.v === 3000 && hostile.ms < 15000, 'a hostile XLSX (6,000 styles, 4,000 merges) opens in time', `${hostile.ms.toFixed(0)} ms`);
  R.check(!hostile.overlap && hostile.inRange && hostile.merges > 1000 && hostile.merges <= 20000, 'overlapping, single-cell, out-of-range and malformed merges are dropped; the rest stay', j({ merges: hostile.merges, overlap: hostile.overlap }));
  R.check(hostile.distinct >= 1000 && hostile.a1 && hostile.a1.bg, 'thousands of styles are read and shared', j({ distinct: hostile.distinct }));
  R.check((await toasts()).some((x) => /left unmerged/.test(x)), 'the editor says some merged ranges were left unmerged');
  const t3 = await t2.XA(`(async () => { const b = await X.exportBlob('xlsx'); return b.size; })()`);
  R.check(t3 > 10000, 'the hostile workbook can be exported again', String(t3));

  R.check(t.errors.length === 0 && (await t2.errors.length) === 0, 'no console errors', t.errors.slice(0, 4).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
} finally {
  t.done();
}

/* ---------------- phone: the Format sheet at 390 × 844 */
const p = await openSheet({ width: 390, height: 844, mobile: true });
try {
  const PX = wrap(p);
  const rect = (sel) => PX(`(() => { const e = document.querySelector(${j(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom, vis: !!(r.width && r.height) }; })()`);
  await PX(`X.sample()`);
  await p.waitFor(`X.book.sheets.length === 2`);
  await PX(`X.select('B3', 'C4')`);
  R.check((await rect('.ed-sheet-mbtn[data-cmd="format"]')).vis, 'phone: the bottom bar has Format');
  await PX(`document.querySelector('.ed-sheet-mbtn[data-cmd="format"]').click()`);
  await sleep(250);
  const sheet = await PX(`(() => { const m = document.querySelector('.ed-sheet-pop.is-sheet'); if (!m) return null; const r = m.getBoundingClientRect(); const btns = [...m.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect(); return { h: q.height, w: q.width, cmd: b.dataset.cmd }; }); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height, vh: innerHeight, vw: innerWidth, btns, cmds: btns.map((b) => b.cmd).filter(Boolean), sw: m.scrollWidth, cw: m.clientWidth }; })()`);
  R.check(sheet && sheet.bottom <= sheet.vh + 1 && sheet.left >= 0 && sheet.right <= sheet.vw + 1 && sheet.sw <= sheet.cw + 1, 'phone: Format opens as a bottom sheet inside the screen', j(sheet && { top: sheet.top, bottom: sheet.bottom, left: sheet.left, right: sheet.right, vh: sheet.vh, vw: sheet.vw, sw: sheet.sw, cw: sheet.cw }));
  const need = ['bold', 'italic', 'underline', 'strike', 'al-l', 'al-c', 'al-r', 'va-t', 'va-m', 'va-b', 'wrap', 'border-all', 'border-outer', 'border-none', 'merge-all', 'merge-across', 'unmerge', 'clear-format'];
  R.check(sheet && need.every((c) => sheet.cmds.includes(c)), 'phone: the sheet holds every format control', j(need.filter((c) => !(sheet && sheet.cmds.includes(c)))));
  R.check(sheet && sheet.btns.filter((b) => b.cmd).every((b) => b.h >= 40), 'phone: every button is at least 40 px tall', j(sheet && sheet.btns.filter((b) => b.cmd && b.h < 40)));
  R.check((await PX(`document.querySelectorAll('.ed-sheet-pop .ed-sheet-pal-grid .ed-sheet-sw').length`)) === 40, 'phone: the sheet holds both colour palettes (fill and text, 20 swatches each)');
  await PX(`document.querySelectorAll('.ed-sheet-pop [data-kind="bg"] .ed-sheet-pal-grid .ed-sheet-sw')[12].click()`);
  await sleep(80);
  R.check(/^#[0-9a-f]{6}$/.test(((await PX(`X.style('B3')`)) || {}).bg || ''), 'phone: a swatch in the sheet fills the selection', j(await PX(`X.style('B3')`)));
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="italic"]').click()`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="wrap"]').click()`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="border-outer"]').click()`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="merge-all"]').click()`);
  await sleep(120);
  R.check(await PX(`(() => { const s = X.style('B3'); return !!s && s.i === 1 && s.wr === 1 && s.bd.includes('t') && X.S.cur.merges.some((m) => m.r0 === 2 && m.c0 === 1 && m.r1 === 3 && m.c1 === 2); })()`), 'phone: Italic, Wrap, Outer border and Merge from the sheet all apply', j(await PX(`[X.style('B3'), X.S.cur.merges]`)));
  await PX(`document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn') && document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn').click()`);
  await sleep(150);
  R.check(await PX(`!document.querySelector('.ed-sheet-pop')`), 'phone: Done closes the sheet');
  R.check((await PX(`X.undo(), X.undo(), X.undo(), X.undo(), X.undo(), X.S.cur.merges.length`)) === 0 && !(await PX(`X.style('B3')`)), 'phone: five changes undo in five steps');
  // the fill palette as a sheet from the Format panel's colour entry (the bottom bar offers it too)
  const pal = await PX(`(() => { const b = document.querySelector('.ed-sheet-pop [data-cmd="fill-color"]'); return !!b; })()`);
  void pal;
  R.check(p.errors.length === 0, 'phone: no console errors', p.errors.slice(0, 3).join(' | '));
} catch (e) {
  R.check(false, 'phone suite crashed', String((e && e.stack) || e));
} finally {
  p.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
