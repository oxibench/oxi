// Spreadsheet editor formatting: fill and text colour, italic, underline, strikethrough, font size, wrap, vertical alignment,
// borders, merged cells, and pasting them from Excel and Google Sheets (text/html). Each feature is applied through the toolbar and checked in the style model, in the canvas pixels
// (fill and border), in undo/redo, after a reload, after an XLSX and an ODS round trip (the bytes are also decoded by the
// engine in the page), and for files written by Excel and LibreOffice. Merged cells: selection, keys, editing, insert, delete,
// sort. The phone Format sheet at 390 × 844. A hostile XLSX with thousands of styles and overlapping merges.
// Number formats from Excel (mso-number-format, x:num) and Google Sheets (data-sheets-numberformat) on paste, in copied HTML and
// in XLSX/ODS; border line styles (thin, medium, thick, dashed, dotted, double) in the menu, on the canvas, in files, in pasted
// and copied HTML and in old and new sessions; whole-row and whole-column styles in XLSX and ODS, with hostile variants.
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
  R.check(excel.a1 && excel.a1.bg === '#ffff00' && excel.a1.fg === '#c00000' && excel.a1.b === 1 && excel.a1.i === 1 && excel.a1.u === 1 && excel.a1.sk === 1 && excel.a1.sz === 14 && excel.a1.bd === 'trb2l', 'an Excel file: fill, font colour, bold, italic, underline, strike, size and borders show (the medium bottom line as medium)', j(excel.a1));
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


  /* ================================================================ number formats, line styles, whole-row and whole-column styles */
  // A workbook builder in the page: buildXlsx(sheetXml, stylesXml) and buildOds(contentXml) give the bytes of a minimal file.
  const X2 = wrap(t2);
  const defineBuilders = () => t2.X(`(() => {
    const enc = (s) => new TextEncoder().encode(s);
    window.__ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    window.__buildXlsx = (sheet, styles) => C.buildZip([
      { name: '[Content_Types].xml', data: enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
      { name: '_rels/.rels', data: enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
      { name: 'xl/workbook.xml', data: enc('<?xml version="1.0"?><workbook ' + window.__ns + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Built" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: enc('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
      { name: 'xl/styles.xml', data: enc('<?xml version="1.0"?><styleSheet ' + window.__ns + '>' + styles + '</styleSheet>') },
      { name: 'xl/worksheets/sheet1.xml', data: enc('<?xml version="1.0"?><worksheet ' + window.__ns + '>' + sheet + '</worksheet>') },
    ]);
    window.__buildOds = (body, autoStyles) => C.buildZip([
      { name: 'mimetype', data: enc('application/vnd.oasis.opendocument.spreadsheet'), store: true },
      { name: 'META-INF/manifest.xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>') },
      { name: 'content.xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" office:version="1.3"><office:automatic-styles>' + autoStyles + '</office:automatic-styles><office:body><office:spreadsheet>' + body + '</office:spreadsheet></office:body></office:document-content>') },
    ]);
    return true;
  })()`);
  await defineBuilders();
  const fresh = async () => { await t2.XA(`(async () => { await X.clearAll(); X.newBlank(); return true; })()`); await t2.waitFor(`X.book.sheets.length === 1`); };
  const cell = (ref) => t2.X(`({ v: X.value(${j(ref)}), t: X.text(${j(ref)}), f: X.formula(${j(ref)}), s: X.style(${j(ref)}) })`);
  const fmtOf = async (ref) => (((await cell(ref)).s) || {}).fmt || '';

  /* ---------------- number format codes → the sheet's formats */
  const codes = await t2.X(`(() => { const f = C.fmtFromCode; return {
    general: f('General'), fixed: f('0.00'), fixed1: f('0.0'), thou: f('#,##0'), thou2: f('#,##0.00_);[Red](#,##0.00)'), pct: f('0.00%'), pctName: f('Percent'),
    usd: f('"$"#,##0.00'), usdBare: f('$#,##0'), eur: f('[$€-407] #,##0.00'), gbp: f('£#,##0.00'), yen: f('[$¥-411]#,##0'),
    date: f('m/d/yyyy'), date2: f('[$-409]mmmm d, yyyy;@'), short: f('Short Date'), time: f('h:mm:ss AM/PM'), time2: f('[h]:mm:ss'), mmss: f('mm:ss'),
    dt: f('yyyy-mm-dd hh:mm'), text: f('@'), sci: f('0.00E+00'), int: f('0'), frac: f('# ?/?'),
    long: f('0'.repeat(300)), garbage: f('\\u0000[[[;;;"'), empty: f(''), notString: f(42), huge: f('#,##0.00'.repeat(200000)),
    xl2: C.fmtFromXlsx(2), xl21: C.fmtFromXlsx(21), xl22: C.fmtFromXlsx(22), xl49: C.fmtFromXlsx(49), xl3: C.fmtFromXlsx(3), xl14: C.fmtFromXlsx(14), xlBad: C.fmtFromXlsx(999, 'zzz') }; })()`);
  const wantCodes = { general: 'gen', fixed: 'fix', fixed1: 'fix:1', thou: 'num:0', thou2: 'num', pct: 'pct', pctName: 'pct', usd: 'usd', usdBare: 'usd:0', eur: 'eur', gbp: 'gbp', yen: 'jpy', date: 'date:mdy', date2: 'date:mond', short: 'date:mdy', time: 'time:hmsp', time2: 'time', mmss: 'time', dt: 'datetime', text: 'text', sci: 'sci', int: 'fix:0', frac: 'frac', long: null, garbage: null, empty: null, notString: null, huge: null, xl2: 'fix', xl21: 'time', xl22: 'datetime:mdy', xl49: 'text', xl3: 'num:0', xl14: 'date:mdy', xlBad: 'gen' };
  const codeMiss = Object.keys(wantCodes).filter((k) => codes[k] !== wantCodes[k]);
  R.check(codeMiss.length === 0, 'format codes map to the sheet\'s formats: general, fixed, thousands, percent, currency (yen too), scientific, fraction, date, time, date-time, text; garbage and huge codes map to none', j(codeMiss.map((k) => [k, codes[k], wantCodes[k]])));

  /* ---------------- Excel paste: mso-number-format in class rules and inline styles, x:num */
  await fresh();
  const exNf = String.raw`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--
td {mso-number-format:General;}
.xl71 {mso-style-parent:style0;mso-number-format:"0\.00";}
.xl72 {mso-number-format:"\#\,\#\#0";}
.xl73 {mso-number-format:Percent;}
.xl74 {mso-number-format:"\0022$\0022\#\,\#\#0\.00";}
.xl75 {mso-number-format:"Short Date";}
.xl76 {mso-number-format:"h\:mm\:ss";}
.xl77 {mso-number-format:"yyyy\\-mm\\-dd\\ hh\:mm";}
.xl78 {mso-number-format:"\@";}
.xl79 {mso-number-format:"\[$€-407\]\\ \#\,\#\#0\.00";}
.xl80 {mso-number-format:"0\.00E\+00";}
.xl81 {mso-number-format:"\#\,\#\#0\.00_ \;\[Red\]\\-\#\,\#\#0\.00\ ";font-weight:700;}
--></style></head><body><table>
<tr><td class=xl71 x:num="3.14159">3.14</td><td class=xl72 x:num="1234567">1,234,567</td><td class=xl73 x:num="0.12345">12.35%</td><td class=xl74 x:num="1234.5">$1,234.50</td><td class=xl75 x:num="45322">1/31/2024</td></tr>
<tr><td class=xl76 x:num="0.58680555555555558">14:05:00</td><td class=xl77 x:num="45322.5">2024-01-31 12:00</td><td class=xl78>00123</td><td class=xl79 x:num="99.5">€ 99.50</td><td class=xl80 x:num="123000">1.23E+05</td></tr>
<tr><td style='mso-number-format:General' x:num>7</td><td style='mso-number-format:"\@"'>=1+2</td><td class=xl81 x:num="-5">-5.00</td><td style='mso-number-format:"m\/d\/yyyy"'>not a date</td><td>plain 3</td></tr>
</table></body></html>`;
  await pasteHtml('M60', exNf, '3.14\t1,234,567\t12.35%\t$1,234.50\t1/31/2024\n14:05:00\t2024-01-31 12:00\t00123\t€ 99.50\t1.23E+05\n7\t=1+2\t-5.00\tnot a date\tplain 3');
  const en = {};
  for (const ref of ['M60', 'N60', 'O60', 'P60', 'Q60', 'M61', 'N61', 'O61', 'P61', 'Q61', 'M62', 'N62', 'O62', 'P62', 'Q62']) en[ref] = await cell(ref);
  const ef = (ref) => (en[ref].s || {}).fmt || '';
  R.check(en.M60.v === 3.14159 && ef('M60') === 'fix' && en.M60.t === '3.14', 'Excel paste: "0.00" is Fixed, and x:num keeps the full number under the rounded text', j(en.M60));
  R.check(en.N60.v === 1234567 && ef('N60') === 'num:0' && en.O60.v === 0.12345 && ef('O60') === 'pct', 'Excel paste: "#,##0" is the thousands format; "Percent" keeps 0.12345, not the shown 12.35%', j([en.N60, en.O60]));
  R.check(en.P60.v === 1234.5 && ef('P60') === 'usd' && en.P60.t === '$1,234.50' && en.P61.v === 99.5 && ef('P61') === 'eur', 'Excel paste: "$" (written as \\0022$\\0022) and [$€-407] currencies', j([en.P60, en.P61]));
  R.check(en.Q60.v === 45322 && ef('Q60') === 'date:mdy' && en.Q60.t === '01/31/2024', 'Excel paste: a "Short Date" shown as 1/31/2024 becomes the date serial', j(en.Q60));
  R.check(Math.abs(en.M61.v - 0.5868055555555556) < 1e-9 && ef('M61') === 'time' && en.M61.t === '14:05:00' && en.N61.v === 45322.5 && ef('N61') === 'datetime', 'Excel paste: time and date-time formats', j([en.M61, en.N61]));
  R.check(en.O61.v === '00123' && ef('O61') === 'text' && en.N62.v === '=1+2' && en.N62.f === null && ef('N62') === 'text', 'Excel paste: "@" keeps the text as typed (leading zeros, and "=1+2" stays text, not a formula)', j([en.O61, en.N62]));
  R.check(en.Q61.v === 123000 && ef('Q61') === 'sci' && en.Q61.t === '1.23E+05' && en.M62.v === 7 && ef('M62') === '', 'Excel paste: scientific 0.00E+00 is kept (value 123000 shown 1.23E+05), and General keeps the sheet\'s own behaviour', j([en.Q61, en.M62]));
  R.check(en.O62.v === -5 && ef('O62') === 'num' && en.O62.s.b === 1, 'Excel paste: a format with an escaped ";" and [Red] is read, and the declaration after it still applies (bold)', j(en.O62));
  R.check(en.P62.v === 'not a date' && en.Q62.v === 'plain 3' && en.Q62.s === null, 'Excel paste: text under a date format stays text; a cell with no format gets none', j([en.P62, en.Q62]));
  await X2(`X.select('O61'); X.setCell('O61', '=SUM(1,2)')`);
  R.check((await t2.X(`X.value('O61')`)) === '=SUM(1,2)' && (await t2.X(`X.formula('O61')`)) === null, 'typing into a Text cell keeps the text; it is not run as a formula');
  await t2.X(`X.undo()`);
  await t2.X(`X.undo()`);
  R.check((await t2.X(`X.value('M60')`)) === null && !(await t2.X(`X.style('M60')`)) && !(await t2.X(`X.style('Q60')`)), 'Excel paste with number formats is one undo step');

  /* ---------------- Google Sheets paste: data-sheets-numberformat and data-sheets-value */
  const gsNf = '<meta charset="utf-8"><google-sheets-html-origin><table data-sheets-root="1"><tbody><tr>'
    + `<td data-sheets-value='{"1":3,"3":45322}' data-sheets-numberformat='{"1":5,"2":"yyyy-mm-dd","3":1}'>2024-01-31</td>`
    + `<td data-sheets-value='{"1":3,"3":1234.5}' data-sheets-numberformat='{"1":4,"2":"[$€]#,##0.00","3":1}'>€1,234.50</td>`
    + `<td data-sheets-value='{"1":3,"3":0.75}' data-sheets-numberformat='{"1":6,"2":"h:mm:ss am/pm","3":1}'>6:00:00 PM</td>`
    + `<td data-sheets-value='{"1":3,"3":0.5}' data-sheets-numberformat='{"1":3}'>50%</td>`
    + `<td data-sheets-value='{"1":2,"2":"007"}' data-sheets-numberformat='{"1":1}'>007</td>`
    + `<td data-sheets-value='{"1":3,"3":2}' data-sheets-numberformat='{{{not json'>2</td>`
    + `<td data-sheets-value='{"1":3,"3":1e400}' data-sheets-numberformat='${'x'.repeat(5000)}'>9</td>`
    + '</tr></tbody></table>';
  await pasteHtml('M70', gsNf, '2024-01-31\t€1,234.50\t6:00:00 PM\t50%\t007\t2\t9');
  const gn = {};
  for (const ref of ['M70', 'N70', 'O70', 'P70', 'Q70', 'R70', 'S70']) gn[ref] = await cell(ref);
  const gf = (ref) => (gn[ref].s || {}).fmt || '';
  R.check(gn.M70.v === 45322 && gf('M70') === 'date' && gn.N70.v === 1234.5 && gf('N70') === 'eur' && gn.O70.v === 0.75 && gf('O70') === 'time:hmsp' && gn.O70.t === '6:00:00 PM', 'Sheets paste: date, euro and 12-hour time patterns, with the number from data-sheets-value', j([gn.M70, gn.N70, gn.O70]));
  R.check(gn.P70.v === 0.5 && gf('P70') === 'pct' && gn.Q70.v === '007' && gf('Q70') === 'text', 'Sheets paste: a type with no pattern (percent, text)', j([gn.P70, gn.Q70]));
  R.check(gn.R70.v === 2 && gf('R70') === '' && gn.S70.v === 9 && gf('S70') === '', 'Sheets paste: broken JSON, an oversized attribute and an infinite number are ignored', j([gn.R70, gn.S70]));
  await t2.X(`X.undo()`);

  /* ---------------- hostile number formats on the clipboard */
  const hostNf = '<style>.h2 {mso-number-format:expression(alert(1));} .h3 {mso-number-format:"\\0000\\110000\\D800\\";} .h4{mso-number-format:"' + '[$€-407]'.repeat(500) + '#"} .h5 {mso-number-format:"' + '\\\\'.repeat(3000) + '";} .h1 {mso-number-format:"' + '0'.repeat(300000) + '";}</style><table><tr>'
    + '<td class="h1">1</td><td class="h2">2</td><td class="h3">3</td><td class="h4">4</td><td class="h5">5</td>'
    + `<td style='mso-number-format:"${'"'.repeat(2000)}"'>6</td><td style="mso-number-format:'${'#,##0;'.repeat(2000)}'">7</td></tr></table>`;
  const hT0 = Date.now();
  await pasteHtml('M80', hostNf, '1\t2\t3\t4\t5\t6\t7');
  const hn = await t2.X(`({ v: ['M80', 'N80', 'O80', 'P80', 'Q80', 'R80', 'S80'].map((r) => X.value(r)), f: ['M80', 'N80', 'O80', 'P80', 'Q80', 'R80', 'S80'].map((r) => (X.style(r) || {}).fmt || ''), pwned: window.__pwned || 0 })`);
  R.check(j(hn.v) === j([1, 2, 3, 4, 5, 6, 7]) && hn.f.slice(0, 6).every((f) => f === '') && hn.pwned === 0 && Date.now() - hT0 < 5000, 'hostile paste: huge, escaped-garbage, expression() and quote-flood number formats give no format, run nothing and stay fast', j({ ...hn, ms: Date.now() - hT0 }));
  R.check(hn.f[6] === '' || hn.f[6] === 'num', 'hostile paste: a format past the length cap is dropped or read only up to the cap', j(hn.f[6]));
  await t2.X(`X.undo()`);

  /* ---------------- copy out writes mso-number-format and x:num; that HTML pastes back the same */
  await X2(`X.select('A90'); X.cmd.format('fix'); X.setCell('A90', '3.14159'); X.select('B90'); X.cmd.format('time'); X.setCell('B90', '0.5868'); X.select('C90'); X.cmd.format('text'); X.setCell('C90', '=1+1'); X.select('D90'); X.cmd.format('usd'); X.setCell('D90', '1234.5'); X.select('E90'); X.cmd.format('pct'); X.setCell('E90', '0.12345'); X.select('F90'); X.cmd.format('date'); X.setCell('F90', '45322'); X.select('G90'); X.cmd.format('eur'); X.setCell('G90', '-2.5'); X.select('H90'); X.cmd.format('datetime'); X.setCell('H90', '45322.25')`);
  const outNf = await t2.XA(`(async () => { const d = new DataTransfer(); X.select('A90', 'H90'); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true })); return d.getData('text/html'); })()`);
  R.check(/mso-number-format:'0\\\.00'/.test(outNf) && /mso-number-format:'\\@'/.test(outNf) && /x:num="3\.14159"/.test(outNf) && /mso-number-format:'\\0022 \\\$\\0022 /.test(outNf), 'copy: the HTML carries Excel\'s mso-number-format (escaped as Excel writes it) and x:num', outNf.slice(0, 400));
  const before90 = [];
  for (const c of 'ABCDEFGH') before90.push(await cell(c + '90'));
  await pasteHtml('A92', outNf, 'other text, so the HTML is read');
  const after92 = [];
  for (const c of 'ABCDEFGH') after92.push(await cell(c + '92'));
  const rtBad = before90.map((b, i) => [b, after92[i]]).filter(([b, a]) => b.v !== a.v || ((b.s || {}).fmt || '') !== ((a.s || {}).fmt || '') || b.t !== a.t);
  R.check(rtBad.length === 0, 'copy → paste keeps every number format and value (fixed, time, text, $, %, date, €, date-time)', j(rtBad));

  /* ---------------- number formats in files: XLSX and ODS round trips */
  const nfFiles = await t2.XA(`(async () => {
    const out = {};
    for (const kind of ['xlsx', 'ods']) {
      const b = await X.exportBlob(kind); const u = new Uint8Array(await b.arrayBuffer());
      const back = await X.engineDecode(u, kind);
      await X.clearAll(); await X.openFile(new File([u], 'nf.' + kind));
      out[kind] = { rows: back[0].rows.length, cells: ['A90', 'B90', 'C90', 'D90', 'E90', 'F90', 'G90', 'H90'].map((r) => [X.value(r), (X.style(r) || {}).fmt || '', X.text(r)]) };
      if (kind === 'xlsx') { const z = C.openZip(u); out.styles = new TextDecoder().decode(await z.read('xl/styles.xml')); }
      else { const z = C.openZip(u); out.content = new TextDecoder().decode(await z.read('content.xml')); }
    }
    return out;
  })()`);
  const nfWant = before90.map((b) => [b.v, (b.s || {}).fmt || '', b.t]);
  R.check(j(nfFiles.xlsx.cells) === j(nfWant) && /numFmtId="\d+" formatCode="hh:mm:ss"/.test(nfFiles.styles) && /numFmtId="49"/.test(nfFiles.styles) && /numFmtId="2"/.test(nfFiles.styles), 'XLSX keeps fixed, time and text formats (2, hh:mm:ss, 49) and the engine decodes it', j({ got: nfFiles.xlsx.cells, want: nfWant }));
  R.check(j(nfFiles.ods.cells) === j(nfWant) && /number:time-style style:name="Ntime"/.test(nfFiles.content) && /number:text-style style:name="Ntext"/.test(nfFiles.content), 'ODS keeps fixed, time and text formats (time-style, text-style)', j({ got: nfFiles.ods.cells, want: nfWant }));

  /* ---------------- border line styles: menu, canvas, files, paste, copy, sessions */
  await fresh();
  await t2.X(`(() => { for (let r = 1; r <= 12; r++) X.setCell('A' + r, 'row ' + r); X.setCell('H14', 'end'); return true; })()`);
  await t2.X(`X.select('B2', 'C3')`);
  await t2.X(`document.querySelector('.ed-sheet-bar [data-cmd="borders"]').click()`);
  await sleep(120);
  const menu1 = await t2.X(`[...document.querySelectorAll('.ed-sheet-menu [role="menuitemradio"]')].map((b) => [b.dataset.line, b.textContent.trim(), b.getAttribute('aria-checked')])`);
  R.check(menu1.length === 13 && menu1[0][2] === 'true' && j(menu1.map((x) => x[1]).slice(0, 6)) === j(['Thin line', 'Medium line', 'Thick line', 'Dashed line', 'Dotted line', 'Double line']) && menu1.map((x) => x[1]).includes('Slant dash-dot line'), 'the Borders menu offers thirteen line styles (OOXML\'s), thin chosen', j(menu1));
  await t2.X(`document.querySelector('.ed-sheet-menu [data-line="6"]').click()`);
  await sleep(120);
  const menu2 = await t2.X(`({ open: !!document.querySelector('.ed-sheet-menu'), dbl: document.querySelector('.ed-sheet-menu [data-line="6"]') && document.querySelector('.ed-sheet-menu [data-line="6"]').getAttribute('aria-checked'), line: X.S.bdLine })`);
  R.check(menu2.open && menu2.dbl === 'true' && menu2.line === 6, 'choosing a line style keeps the menu open with it ticked', j(menu2));
  await t2.X(`[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-it')].find((b) => b.textContent.trim() === 'Outer borders').click()`);
  await sleep(80);
  R.check((await bd('B2')) === 't6l6' && (await bd('C3')) === 'r6b6' && (await bd('C2')) === 't6r6', 'Outer borders then draws double lines', j([await bd('B2'), await bd('C2'), await bd('C3')]));
  for (const [ref, n] of [['E2', 2], ['E4', 3], ['E6', 4], ['E8', 5], ['E10', 1], ['E12', 6]]) await X2(`X.select(${j(ref)}); X.cmd.border('bottom', ${n})`);
  R.check(j(await Promise.all(['E2', 'E4', 'E6', 'E8', 'E10', 'E12'].map((r) => bd(r)))) === j(['b2', 'b3', 'b4', 'b5', 'b', 'b6']) && !(await st('E3')) && !(await st('E13')), 'each line style is set per side, and the empty cell below is left alone', j(await Promise.all(['E2', 'E4', 'E6', 'E8', 'E10', 'E12', 'E3'].map((r) => bd(r)))));
  // the canvas: dark pixels across the bottom edge (thickness, double gap) and along it (dashes, dots)
  await t2.X(`X.select('J3')`);
  const across = (ref) => t2.X(`(() => { X.redrawNow(); const b = X.cellBox(${j(ref)}); let s = ''; for (let k = -4; k <= 3; k++) { const p = X.pixel(b.x + Math.round(b.w / 2), b.y + b.h + k); s += p[0] + p[1] + p[2] < 300 ? '1' : '0'; } return s; })()`);
  const along = (ref) => t2.X(`(() => { X.redrawNow(); const b = X.cellBox(${j(ref)}); let best = 0; for (let k = -4; k <= 3; k++) { let n = 0; for (let x = 10; x < 46; x++) { const p = X.pixel(b.x + x, b.y + b.h + k); if (p[0] + p[1] + p[2] < 300) n++; } best = Math.max(best, n); } return best; })()`);
  const ones = (s) => (s.match(/1/g) || []).length;
  const prof = { thin: await across('E10'), medium: await across('E2'), thick: await across('E4'), dbl: await across('E12') };
  const runs = { thin: await along('E10'), dashed: await along('E6'), dotted: await along('E8') };
  R.check(ones(prof.thin) === 1 && ones(prof.medium) === 2 && ones(prof.thick) === 3, 'canvas: thin, medium and thick are 1, 2 and 3 px', j(prof));
  R.check(/101/.test(prof.dbl) && ones(prof.dbl) === 2, 'canvas: double is two lines with a gap', j(prof));
  R.check(runs.thin === 36 && runs.dashed >= 20 && runs.dashed <= 28 && runs.dotted >= 14 && runs.dotted <= 22, 'canvas: dashed and dotted lines are broken, thin is solid', j(runs));
  const bdWant = { B2: 't6l6', C3: 'r6b6', E2: 'b2', E4: 'b3', E6: 'b4', E8: 'b5', E10: 'b', E12: 'b6' };
  const bdNow = async () => { const o = {}; for (const r of Object.keys(bdWant)) o[r] = ((await t2.X(`X.style(${j(r)})`)) || {}).bd || ''; return o; };
  const bdFiles = await t2.XA(`(async () => {
    const out = {};
    const keep = new Uint8Array(await (await X.exportBlob('xlsx')).arrayBuffer());
    for (const kind of ['xlsx', 'ods']) {
      const u = new Uint8Array(await (await X.exportBlob(kind)).arrayBuffer());
      const z = C.openZip(u);
      out[kind + 'Xml'] = new TextDecoder().decode(await z.read(kind === 'xlsx' ? 'xl/styles.xml' : 'content.xml'));
      await X.clearAll(); await X.openFile(new File([u], 'lines.' + kind));
      out[kind] = Object.fromEntries(${j(Object.keys(bdWant))}.map((r) => [r, (X.style(r) || {}).bd || '']));
      await X.clearAll(); await X.openFile(new File([keep], 'again.xlsx'));
    }
    return out;
  })()`);
  R.check(j(bdFiles.xlsx) === j(bdWant) && ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'].every((x) => bdFiles.xlsxXml.includes(`style="${x}"`)), 'XLSX writes and reads every line style (<border> style=)', j({ got: bdFiles.xlsx, want: bdWant }));
  R.check(j(bdFiles.ods) === j(bdWant) && ['0.74pt solid', '1.5pt solid', '2.25pt solid', '0.74pt dashed', '0.74pt dotted', '2.26pt double'].every((x) => bdFiles.odsXml.includes(x)), 'ODS writes and reads every line style (fo:border widths and styles)', j({ got: bdFiles.ods, want: bdWant }));
  // the Format panel's line choice
  await t2.X(`document.querySelector('.ed-sheet-bar [data-cmd="format-panel"]').click()`);
  await sleep(150);
  const fpLine = await t2.X(`(() => { const s = document.querySelector('.ed-sheet-pop--fmt [data-cmd="border-line"]'); if (!s) return null; const o = { n: s.options.length, v: s.value }; s.value = '3'; s.dispatchEvent(new Event('change', { bubbles: true })); o.after = X.S.bdLine; return o; })()`);
  R.check(fpLine && fpLine.n === 13 && fpLine.v === '6' && fpLine.after === 3, 'the Format panel has the line choice too, in step with the menu', j(fpLine));
  await key('Escape');
  await t2.X(`X.cmd.borderLine(1)`);

  // HTML paste: Excel's pt widths and Sheets' px widths, dashed, dotted, hairline and double; then copied out and back
  const bdHtml = String.raw`<style>.b1{border-top:1.0pt solid windowtext;} .b2{border-bottom:1.5pt solid windowtext;} .b3{border-left:.5pt dashed windowtext;} .b4{border-right:.5pt dotted windowtext;} .b5{border-top:2.0pt double windowtext;} .b6{border:.5pt hairline windowtext;}</style><table><tr><td class=b1>1</td><td class=b2>2</td><td class=b3>3</td><td class=b4>4</td><td class=b5>5</td><td class=b6>6</td></tr>
<tr><td style="border-top:2px solid #000000">a</td><td style="border-bottom:3px solid #000000">b</td><td style="border-left:1px dashed #000">c</td><td style="border-right:1px dotted #000">d</td><td style="border-top:3px double #000">e</td><td style="border:1px solid #000;border-bottom-style:double">f</td></tr></table>`;
  await pasteHtml('M20', bdHtml, '1\t2\t3\t4\t5\t6\na\tb\tc\td\te\tf');
  const pb = await t2.X(`['M20', 'N20', 'O20', 'P20', 'Q20', 'R20', 'M21', 'N21', 'O21', 'P21', 'Q21', 'R21'].map((r) => (X.style(r) || {}).bd || '')`);
  R.check(j(pb) === j(['t2', 'b3', 'l4', 'r5', 't6', 't5r5b5l5', 't2', 'b3', 'l4', 'r5', 't6', 'trb6l']), 'paste: Excel (.5/1/1.5 pt, dashed, dotted, double, hairline) and Sheets (1/2/3 px) borders keep their line styles', j(pb));
  const bdOut = await t2.XA(`(async () => { const d = new DataTransfer(); X.select('M21', 'R21'); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true })); return d.getData('text/html'); })()`);
  R.check(/border-top:2px solid/.test(bdOut) && /border-bottom:3px solid/.test(bdOut) && /border-left:1px dashed/.test(bdOut) && /border-right:1px dotted/.test(bdOut) && /border-top:3px double/.test(bdOut), 'copy: border CSS carries the width and the style', bdOut.slice(0, 300));
  await pasteHtml('M24', bdOut, 'other text, so the HTML is read');
  const pb2 = await t2.X(`['M24', 'N24', 'O24', 'P24', 'Q24', 'R24'].map((r) => (X.style(r) || {}).bd || '')`);
  R.check(j(pb2) === j(pb.slice(6)), 'copy → paste keeps every line style', j(pb2));
  for (let k = 0; k < 2; k++) await t2.X(`X.undo()`);

  // sessions: line styles survive a reload; sessions saved before line styles (plain "trbl") and garbage still load
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await t2.XA(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('oxibench-sheet-editor', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const keys = await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => res(r.result.map(String)); });
    const k = keys.find((x) => x.endsWith(':st2:' + X.S.cur.id));
    const v = await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); });
    const base = v.table.length;
    // the look tables of older sessions: [b, i, u, sk, wr, al, va, fmt, fg, bg, sz, bd]
    v.table.push([0, 0, 0, 0, 0, '', '', '', '', '', 0, 'tb'], [0, 0, 0, 0, 0, '', '', '', '', '', 0, 'trbl'], [1, 0, 0, 0, 0, '', '', 'zzz', '', '', 0, 'bZt!x' + 'r'.repeat(5000)], [0, 0, 0, 0, 0, '', '', 'time', '', '', 0, 'l6l']);
    const flat = new Int32Array(v.flat.length + 12); flat.set(v.flat);
    flat.set([99, 0, base, 99, 1, base + 1, 99, 2, base + 2, 99, 3, base + 3], v.flat.length);
    v.flat = flat;
    await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(true); });
    db.close();
    return true;
  })()`);
  const t4 = await openSheet({ b: t2.b, fresh: false });
  await t4.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  const ses = { now: await (async () => { const o = {}; for (const r of Object.keys(bdWant)) o[r] = ((await t4.X(`X.style(${j(r)})`)) || {}).bd || ''; return o; })(), old: await t4.X(`['A100', 'B100', 'C100', 'D100'].map((r) => X.style(r)).map((s) => s && [s.bd, s.fmt, s.b])`) };
  R.check(j(ses.now) === j(bdWant), 'reload restores every line style', j(ses.now));
  R.check(j(ses.old) === j([['tb', '', 0], ['trbl', '', 0], ['trb', '', 1], ['l6', 'time', 0]]), 'an older session (plain sides) loads as thin lines; garbage sides and an unknown format are cleaned', j(ses.old));
  void bdNow;
  await defineBuilders(); // the reload cleared the page's helpers

  /* ---------------- whole-row and whole-column styles in files */
  const rcStyles = '<numFmts count="0"/><fonts count="3"><font><sz val="11"/></font><font><b/><sz val="11"/></font><font><i/><sz val="11"/></font></fonts>'
    + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF99CCFF"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="medium"><color auto="1"/></bottom><diagonal/></border></borders>'
    + '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="3" borderId="0" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1"/></cellXfs>';
  const rcSheet = '<cols><col min="2" max="2" width="12" style="2" customWidth="1"/><col min="4" max="16384" style="2"/></cols><sheetData>'
    + '<row r="1" s="1" customFormat="1"><c r="A1" t="inlineStr"><is><t>head</t></is></c><c r="B1" t="inlineStr"><is><t>B</t></is></c><c r="C1" s="3" t="inlineStr"><is><t>own</t></is></c></row>'
    + '<row r="2"><c r="A2"><v>1</v></c><c r="B2"><v>2</v></c><c r="C2"><v>3</v></c><c r="E2"><v>5</v></c></row>'
    + '<row r="3"><c r="A3"><v>4</v></c></row>'
    + '<row r="1048576" s="1" customFormat="1"/></sheetData>';
  const rc = await t2.XA(`(async () => {
    const bytes = await window.__buildXlsx(${j(rcSheet)}, ${j(rcStyles)});
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'rowcol.xlsx')); const ms = performance.now() - t0;
    const s = (r) => { const x = X.style(r); return x ? [x.b, x.i, x.bg, x.bd].join('/') : null; };
    const u = X.S.cur.used();
    return { ms, A1: s('A1'), B1: s('B1'), C1: s('C1'), D1: s('D1'), E1: s('E1'), F1: s('F1'), A2: s('A2'), B2: s('B2'), D2: s('D2'), E2: s('E2'), B3: s('B3'), C3: s('C3'), D3: s('D3'), A4: s('A4'), last: s('A1048576'), used: [u.rows, u.cols], n: X.S.cur.st.size, colSt: X.S.cur.colSt.size, rowSt: X.S.cur.rowSt.size, w: X.S.cur.colW[1], v: X.value('E2') };
  })()`);
  R.check(rc.A1 === '1/0/#ffff00/b2' && rc.B1 === '1/0/#ffff00/b2' && rc.C1 === '0/1//' && rc.D1 === '1/0/#ffff00/b2', 'XLSX <row s customFormat="1">: the row style reaches its cells (over the column style); a cell with its own s keeps it', j(rc));
  R.check(rc.B2 === '0/0/#99ccff/' && rc.E2 === '0/0/#99ccff/' && rc.D2 === '0/0/#99ccff/' && rc.B3 === '0/0/#99ccff/' && rc.A2 === null && rc.C3 === null && rc.v === 5 && rc.w > 80, 'XLSX <col style>: the column style reaches the cells in use, filled or not; other columns stay plain', j(rc));
  R.check(j(rc.used) === j([3, 5]) && rc.F1 === '1/0/#ffff00/b2' && rc.A4 === null && rc.last === '1/0/#ffff00/b2' && rc.n <= 5 && rc.colSt === 16382 && rc.rowSt === 2, 'XLSX: a style on columns D:XFD and on row 1,048,576 stays a column and row style: it shows there, and no cell is made for it', j({ used: rc.used, n: rc.n, F1: rc.F1, last: rc.last, colSt: rc.colSt, rowSt: rc.rowSt }));
  const odsAuto = '<style:style style:name="ceRow" style:family="table-cell"><style:table-cell-properties fo:background-color="#ffff00" fo:border-bottom="1.5pt solid #000000"/><style:text-properties fo:font-weight="bold"/></style:style>'
    + '<style:style style:name="ceCol" style:family="table-cell"><style:table-cell-properties fo:background-color="#99ccff"/></style:style>'
    + '<style:style style:name="ceOwn" style:family="table-cell"><style:text-properties fo:font-style="italic"/></style:style>';
  const sCell = (t, sn) => `<table:table-cell${sn ? ` table:style-name="${sn}"` : ''} office:value-type="string"><text:p>${t}</text:p></table:table-cell>`;
  const fCell = (v) => `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>`;
  const odsBody = '<table:table table:name="Defaults"><table:table-column/><table:table-column table:default-cell-style-name="ceCol"/><table:table-column table:number-columns-repeated="1022"/>'
    + `<table:table-row table:default-cell-style-name="ceRow">${sCell('head')}${sCell('B')}${sCell('own', 'ceOwn')}<table:table-cell table:number-columns-repeated="1021"/></table:table-row>`
    + `<table:table-row>${fCell(1)}${fCell(2)}${fCell(3)}<table:table-cell table:number-columns-repeated="1021"/></table:table-row>`
    + `<table:table-row>${fCell(4)}<table:table-cell table:number-columns-repeated="1023"/></table:table-row>`
    + '<table:table-row table:number-rows-repeated="1048572" table:default-cell-style-name="ceRow"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>'
    + '<table:table-row table:default-cell-style-name="ceRow"><table:table-cell table:number-columns-repeated="1024"/></table:table-row></table:table>';
  const ro = await t2.XA(`(async () => {
    const bytes = await window.__buildOds(${j(odsBody)}, ${j(odsAuto)});
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'defaults.ods')); const ms = performance.now() - t0;
    const s = (r) => { const x = X.style(r); return x ? [x.b, x.i, x.bg, x.bd].join('/') : null; };
    const u = X.S.cur.used();
    return { ms, A1: s('A1'), B1: s('B1'), C1: s('C1'), A2: s('A2'), B2: s('B2'), B3: s('B3'), C3: s('C3'), D1: s('D1'), last: s('A1048576'), used: [u.rows, u.cols], n: X.S.cur.st.size, rowSt: X.S.cur.rowSt.size, v: [X.value('A1'), X.value('B2'), X.value('A3')] };
  })()`);
  R.check(ro.A1 === '1/0/#ffff00/b2' && ro.B1 === '1/0/#ffff00/b2' && ro.C1 === '0/1//', 'ODS default-cell-style-name on a row reaches its cells (over the column default); a cell with its own style keeps it', j(ro));
  R.check(ro.B2 === '0/0/#99ccff/' && ro.B3 === '0/0/#99ccff/' && ro.A2 === null && ro.C3 === null && j(ro.v) === j(['head', 2, 4]), 'ODS default-cell-style-name on a column reaches its cells in use, filled or empty', j(ro));
  R.check(j(ro.used) === j([3, 3]) && ro.D1 === '1/0/#ffff00/b2' && ro.n <= 9 && ro.ms < 8000 && ro.rowSt <= 100000, 'ODS: a row default on 1,048,573 empty rows and on row 1,048,576 stays a row style (at most 100,000 rows are kept) and adds no cell past the data', j({ used: ro.used, n: ro.n, ms: ro.ms, rowSt: ro.rowSt }));

  const offs = await t2.XA(`(async () => {
    const f = (v) => '<table:table-cell office:value-type="float" office:value="' + v + '"><text:p>' + v + '</text:p></table:table-cell>';
    const body = '<table:table table:name="Offset"><table:table-row table:number-rows-repeated="1"><table:table-cell table:number-columns-repeated="5"/></table:table-row>'
      + '<table:table-row><table:table-cell table:number-columns-repeated="2"/>' + f(11) + '<table:table-cell/>' + '<table:table-cell office:value-type="string"><text:p>x</text:p></table:table-cell></table:table-row>'
      + '<table:table-row><table:table-cell table:number-columns-repeated="3"/>' + f(22) + '</table:table-row></table:table>';
    const bytes = await window.__buildOds(body, '');
    await X.clearAll(); await X.openFile(new File([bytes], 'offset.ods'));
    return [X.value('C2'), X.value('E2'), X.value('D3'), X.value('A1'), X.value('B1')];
  })()`);
  R.check(j(offs) === j([11, 'x', 22, null, null]), 'ODS whose data starts at C2: values stay in their cells (the engine crops its table to the data; the editor moves it back)', j(offs));

  /* ---------------- hostile: 10,000 border styles; a row style on row 1,048,576 with data there; a style on every column */
  const hb = await t2.XA(`(async () => {
    const N = 10000, names = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair', 'mediumDashDot', 'slantDashDot', 'bogus', '', 'none', '"><x'];
    let borders = '', xfs = '';
    for (let i = 0; i < N; i++) {
      const side = (tag, k) => { const nm = names[Math.floor(i / [1, 13, 169, 2197][k]) % names.length]; return nm === '' ? '<' + tag + '/>' : '<' + tag + ' style="' + nm.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '"><color rgb="FF' + (i * 2654435 % 16777216).toString(16).padStart(6, '0') + '"/></' + tag + '>'; };
      borders += '<border>' + side('left', 0) + side('right', 1) + side('top', 2) + side('bottom', 3) + '<diagonal/></border>';
      xfs += '<xf numFmtId="0" fontId="0" fillId="0" borderId="' + i + '" applyBorder="1"/>';
    }
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="' + N + '">' + borders + '</borders><cellXfs count="' + N + '">' + xfs + '</cellXfs>';
    let rows = '';
    for (let r = 1; r <= N; r++) rows += '<row r="' + r + '"><c r="A' + r + '" s="' + (r - 1) + '"><v>' + r + '</v></c></row>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'borders.xlsx')); const ms = performance.now() - t0;
    const all = Array.from({ length: N }, (_, i) => (X.style('A' + (i + 1)) || {}).bd || '');
    const canon = all.every((b) => /^(t[2-9A-D]?)?(r[2-9A-D]?)?(b[2-9A-D]?)?(l[2-9A-D]?)?$/.test(b));
    const kinds = new Set(all.join('').replace(/[trbl]/g, '').split(''));
    X.redrawNow();
    const size = (await X.exportBlob('xlsx')).size;
    return { ms, canon, kinds: [...kinds].sort().join(''), distinct: new Set(all).size, v: X.value('A10000'), size, draw: X.lastDraw() };
  })()`);
  R.check(hb.v === 10000 && hb.ms < 15000 && hb.canon && hb.kinds === '23456ABD' && hb.distinct > 50 && hb.size > 10000 && hb.draw < 200, 'hostile XLSX: 10,000 border styles (unknown and escaped names among them) open, read as the thirteen OOXML lines (bogus names as thin), draw and export', j(hb));
  const hr = await t2.XA(`(async () => {
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></fills><borders count="1"><border/></borders><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" applyFill="1"/></cellXfs>';
    let rowsXml = '';
    for (let r = 1; r <= 30000; r += 2) rowsXml += '<row r="' + r + '" s="1" customFormat="1"/>';
    const sheet = '<cols><col min="1" max="16384" style="1"/><col min="0" max="-5" style="1"/><col min="99999" max="999999" style="1"/><col min="1" max="2" style="999"/></cols><sheetData>' + rowsXml
      + '<row r="30001"><c r="A30001"><v>1</v></c><c r="B30001"><v>2</v></c></row><row r="1048576" s="1" customFormat="1"><c r="A1048576"><v>9</v></c></row></sheetData>';
    const bytes = await window.__buildXlsx(sheet, styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'rowstyle.xlsx')); const ms = performance.now() - t0;
    const u = X.S.cur.used();
    return { ms, used: [u.rows, u.cols], n: X.S.cur.st.size, last: (X.style('A1048576') || {}).bg || '', v: X.value('A1048576'), b: (X.style('B30001') || {}).bg || '', c1: X.style('C1'), rows: X.S.cur.rowSt.size };
  })()`);
  R.check(hr.v === 9 && hr.last === '#ff0000' && hr.b === '#ff0000' && j(hr.used) === j([1048576, 2]) && hr.n <= 10 && hr.c1 && hr.c1.bg === '#ff0000' && hr.rows >= 15000 && hr.ms < 15000, 'hostile XLSX: a row style on row 1,048,576 styles the value there, a style on every column and 15,000 row styles over empty rows stay row and column styles and add no cells', j(hr));

  /* ================================================================ decimal places, date and time styles, more border lines, diagonals, row and column styles */
  /** Export as `kind`, return the XML (styles + sheet for XLSX, content for ODS), then reopen the written file so the next checks read what was written. */
  const roundTrip = (kind) => t2.XA(`(async () => {
    const b = await X.exportBlob(${j(kind)}); const u = new Uint8Array(await b.arrayBuffer());
    const z = C.openZip(u); const dec = (bytes) => new TextDecoder().decode(bytes);
    const xml = ${kind === 'xlsx' ? `dec(await z.read('xl/styles.xml')) + '\\n' + dec(await z.read('xl/worksheets/sheet1.xml'))` : `dec(await z.read('content.xml'))`};
    const back = await X.engineDecode(u, ${j(kind)});
    await X.clearAll(); await X.openFile(new File([u], 'rt.${kind}'));
    return { xml, engineRows: back[0].rows.length };
  })()`);
  const copyHtml = (a, b) => t2.XA(`(async () => { const d = new DataTransfer(); X.select(${j(a)}, ${j(b)}); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true })); return d.getData('text/html'); })()`);
  const barBtn = (c) => t2.X(`document.querySelector('.ed-sheet-bar [data-cmd="${c}"]').click()`);

  /* ---------------- decimal places */
  await fresh();
  await X2(`X.setCell('A1', '3.14159'); X.setCell('A2', '1234.5'); X.setCell('A3', '0.12345'); X.setCell('A4', '2')`);
  await X2(`X.select('A1')`);
  await barBtn('dec-more');
  let c1 = await cell('A1');
  R.check(((c1.s || {}).fmt) === 'fix:6' && c1.t === '3.141590', 'Increase decimals on a General number starts from the decimals it shows (3.14159 becomes 3.141590)', j(c1));
  await barBtn('dec-less'); await barBtn('dec-less');
  c1 = await cell('A1');
  R.check(((c1.s || {}).fmt) === 'fix:4' && c1.t === '3.1416', 'Decrease decimals twice gives 3.1416', j(c1));
  await X2(`X.select('A2'); X.cmd.format('usd'); X.cmd.setDecimals(3)`);
  await X2(`X.select('A3'); X.cmd.format('pct'); X.cmd.setDecimals(1)`);
  await X2(`X.select('A4'); X.cmd.format('num'); X.cmd.setDecimals(0)`);
  const dec1 = [await cell('A2'), await cell('A3'), await cell('A4')];
  R.check(dec1[0].t === '$1,234.500' && dec1[0].s.fmt === 'usd:3' && dec1[1].t === '12.3%' && dec1[1].s.fmt === 'pct:1' && dec1[2].t === '2' && dec1[2].s.fmt === 'num:0', 'decimals 0 to 10 apply to currency, percent and thousands formats', j(dec1));
  await X2(`X.select('A2'); X.cmd.format('fix')`);
  R.check((await fmtOf('A2')) === 'fix:3', 'switching to another number format keeps the decimals the cell shows', await fmtOf('A2'));
  const tenAll = await t2.X(`(() => { const o = []; X.select('A1'); for (let d = 0; d <= 10; d++) { X.cmd.setDecimals(d); o.push(X.text('A1')); } X.cmd.setDecimals(99); o.push(X.text('A1')); X.cmd.setDecimals(-4); o.push(X.text('A1')); return o; })()`);
  R.check(tenAll[0] === '3' && tenAll[1] === '3.1' && tenAll[10] === '3.1415900000' && tenAll[11] === '3.1415900000' && tenAll[12] === '3', 'zero to ten decimals; 99 is clamped to 10 and -4 to 0', j(tenAll));
  // the Format panel
  await X2(`X.select('A1'); X.cmd.setDecimals(2)`);
  await barBtn('format-panel');
  await sleep(200);
  const fpDec = await t2.X(`(() => { const p = document.querySelector('.ed-sheet-pop--fmt'); const s = p.querySelector('[data-cmd="decimals"]'); const o = { n: s.options.length, v: s.value, more: !!p.querySelector('[data-cmd="dec-more"]'), less: !!p.querySelector('[data-cmd="dec-less"]') }; s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); o.after = X.text('A1'); return o; })()`);
  R.check(fpDec.n === 11 && fpDec.v === '2' && fpDec.more && fpDec.less && fpDec.after === '3.14159', 'the Format panel has Decimal places (0 to 10) and More and Fewer decimals', j(fpDec));
  await t2.key('Escape');
  // files: XLSX numFmt codes and ODS number styles keep the decimals
  await fresh();
  await X2(`X.setCell('A1', '3.14159'); X.setCell('A2', '1234.5'); X.setCell('A3', '0.12345'); X.setCell('A4', '-1234.5678'); X.setCell('A5', '7.5')`);
  await X2(`X.select('A1'); X.cmd.format('fix'); X.cmd.setDecimals(3); X.select('A2'); X.cmd.format('num'); X.cmd.setDecimals(1); X.select('A3'); X.cmd.format('pct'); X.cmd.setDecimals(1); X.select('A4'); X.cmd.format('usd'); X.cmd.setDecimals(3); X.select('A5'); X.cmd.format('fix'); X.cmd.setDecimals(0)`);
  const decWant = [['fix:3', '3.142'], ['num:1', '1,234.5'], ['pct:1', '12.3%'], ['usd:3', '-$1,234.568'], ['fix:0', '8']];
  const decGot = async () => { const o = []; for (const r of ['A1', 'A2', 'A3', 'A4', 'A5']) { const c = await cell(r); o.push([(c.s || {}).fmt || '', c.t]); } return o; };
  R.check(j(await decGot()) === j(decWant), 'decimals set: fixed 3, thousands 1, percent 1, dollars 3, whole numbers', j(await decGot()));
  const decX = await roundTrip('xlsx');
  R.check(j(await decGot()) === j(decWant) && ['0.000', '#,##0.0', '0.0%'].every((c) => decX.xml.includes(`formatCode="${c}"`)) && /formatCode="[^"]*#,##0\.000"/.test(decX.xml) && decX.engineRows >= 5, 'XLSX keeps decimals as numFmt codes (0.000, #,##0.0, 0.0%, $#,##0.000) and reads them back', j({ got: await decGot(), codes: (decX.xml.match(/formatCode="[^"]*"/g) || []) }));
  const decO = await roundTrip('ods');
  R.check(j(await decGot()) === j(decWant) && (decO.xml.match(/number:decimal-places="3"/g) || []).length >= 2 && /number:percentage-style/.test(decO.xml) && /number:decimal-places="0"/.test(decO.xml), 'ODS keeps decimals in its number, percentage and currency styles and reads them back', j({ got: await decGot() }));
  // Excel and Google Sheets clipboard HTML
  const decHtml = String.raw`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--
.xl90 {mso-number-format:"0\.000";} .xl91 {mso-number-format:"\#\,\#\#0\.0";} .xl92 {mso-number-format:"0\.0%";} .xl93 {mso-number-format:"\0022$\0022\#\,\#\#0\.000";} .xl94 {mso-number-format:"0";}
--></style></head><body><table><tr><td class=xl90 x:num="3.14159">3.142</td><td class=xl91 x:num="1234.5">1,234.5</td><td class=xl92 x:num="0.1234">12.3%</td><td class=xl93 x:num="9.5">$9.500</td><td class=xl94 x:num="2.5">3</td></tr></table></body></html>`;
  await pasteHtml('C10', decHtml, '3.142\t1,234.5\t12.3%\t$9.500\t3');
  const dp = [];
  for (const r of ['C10', 'D10', 'E10', 'F10', 'G10']) dp.push(await fmtOf(r));
  R.check(j(dp) === j(['fix:3', 'num:1', 'pct:1', 'usd:3', 'fix:0']), 'Excel mso-number-format paste keeps decimals (0.000, #,##0.0, 0.0%, $#,##0.000, 0)', j(dp));
  const gsDec = '<meta charset="utf-8"><google-sheets-html-origin><table data-sheets-root="1"><tbody><tr>'
    + `<td data-sheets-value='{"1":3,"3":3.14159}' data-sheets-numberformat='{"1":2,"2":"0.0000","3":1}'>3.1416</td>`
    + `<td data-sheets-value='{"1":3,"3":0.5}' data-sheets-numberformat='{"1":3,"2":"0.0%","3":1}'>50.0%</td></tr></tbody></table>`;
  await pasteHtml('C12', gsDec, '3.1416\t50.0%');
  R.check((await fmtOf('C12')) === 'fix:4' && (await fmtOf('D12')) === 'pct:1', 'Google Sheets patterns keep decimals (0.0000, 0.0%)', j([await fmtOf('C12'), await fmtOf('D12')]));
  const copied = await copyHtml('C10', 'G10');
  R.check(/mso-number-format:[^;>]*0\\\.000/.test(copied) && /mso-number-format:[^;>]*\\#\\,\\#\\#0\\\.0/.test(copied) && /0\\\.0\\%/.test(copied), 'copy writes the decimals in mso-number-format (0\\.000, \\#\\,\\#\\#0\\.0, 0\\.0%)', copied.slice(0, 400));
  // sessions
  await X2(`X.select('A1'); X.cmd.setDecimals(6)`);
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await openSheet({ b: t2.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  await defineBuilders();
  R.check((await fmtOf('A1')) === 'fix:6' && (await fmtOf('A3')) === 'pct:1' && (await fmtOf('A4')) === 'usd:3', 'a reloaded session keeps the decimals', j([await fmtOf('A1'), await fmtOf('A3'), await fmtOf('A4')]));
  // hostile: decimals 99 and garbage in sessions or files
  const hd = await t2.X(`(() => { const s = (f) => (C.style({ b: 1, fmt: f }) || {}).fmt || ''; return { a: s('fix:99'), b: s('num:-3'), c: s('pct:1e9'), d: s('fix:abc'), e: s('usd:'), f: s('date:zzz'), g: s('time:__proto__'), h: s('constructor'), i: s('fix'), j: s('fix:2'), k: s('fix:' + '9'.repeat(5000)), l: s(42), m: s({}), n: s('date:dmy'), o: s('datetime:dmy.hmp') }; })()`);
  R.check(hd.a === 'fix:10' && hd.b === 'num' && hd.c === 'pct' && hd.d === 'fix' && hd.e === 'usd' && hd.f === 'date' && hd.g === 'time' && hd.h === '' && hd.i === 'fix' && hd.j === 'fix' && (hd.k === 'fix:10' || hd.k === 'fix') && hd.l === '' && hd.m === '' && hd.n === 'date:dmy' && hd.o === 'datetime:dmy.hmp', 'formats naming decimals 99, negative, huge or garbage read as the nearest real format; old names still load', j(hd));
  await fresh();
  const hxDec = await t2.XA(`(async () => {
    const codes = ['0.' + '0'.repeat(99), '#,##0.' + '#'.repeat(400), '0.000000000000', '"$"#,##0.' + '0'.repeat(30), '0.0%'.repeat(80)];
    let nf = '', xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>', rows = '';
    codes.forEach((c, i) => { nf += '<numFmt numFmtId="' + (170 + i) + '" formatCode="' + c.replace(/"/g, '&quot;') + '"/>'; xfs += '<xf numFmtId="' + (170 + i) + '" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>'; rows += '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>' + (i + 1.123456789) + '</v></c></row>'; });
    const styles = '<numFmts count="' + codes.length + '">' + nf + '</numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellXfs count="' + (codes.length + 1) + '">' + xfs + '</cellXfs>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); await X.openFile(new File([bytes], 'dec99.xlsx'));
    return Array.from({ length: codes.length }, (_, i) => [(X.style('A' + (i + 1)) || {}).fmt || '', X.text('A' + (i + 1)).length]);
  })()`);
  R.check(hxDec[0][0] === 'fix:10' && hxDec.every((x) => x[1] < 40), 'hostile XLSX: number codes with 99 and 400 decimals open as at most 10 decimals', j(hxDec));

  /* ---------------- date and time styles */
  await fresh();
  const dtv = 45322 + (14 * 3600 + 5 * 60 + 7) / 86400; // 2024-01-31 14:05:07
  const dstyles = [['date', '2024-01-31'], ['date:dmy', '31/01/2024'], ['date:mdy', '01/31/2024'], ['date:dmon', '31 Jan 2024'], ['date:mond', 'Jan 31, 2024'], ['time', '14:05:07'], ['time:hm', '14:05'], ['time:hmsp', '2:05:07 PM'], ['time:hmp', '2:05 PM'], ['datetime', '2024-01-31 14:05:07'], ['datetime:dmy', '31/01/2024 14:05:07'], ['datetime:mdy.hmp', '01/31/2024 2:05 PM']];
  const shown = await t2.X(`${j(dstyles.map((x) => x[0]))}.map((f) => C.fmtValue(${dtv}, f))`);
  R.check(j(shown) === j(dstyles.map((x) => x[1])), 'every date and time style shows as named: yyyy-mm-dd, dd/mm/yyyy, mm/dd/yyyy, d mmm yyyy, mmm d, yyyy; times with and without seconds, 12-hour and 24-hour', j(shown));
  for (let i = 0; i < dstyles.length; i++) await X2(`X.setCell('A${i + 1}', ${j(String(dtv))}); X.select('A${i + 1}'); X.cmd.format(${j(dstyles[i][0])})`);
  const dsGot = async () => { const o = []; for (let i = 0; i < dstyles.length; i++) { const c = await cell('A' + (i + 1)); o.push([(c.s || {}).fmt || '', c.t]); } return o; };
  const dsNow = await dsGot();
  R.check(j(dsNow.map((x) => x[1])) === j(dstyles.map((x) => x[1])) && j(dsNow.map((x) => x[0])) === j(dstyles.map((x) => x[0])), 'the number format control sets each date and time style', j(dsNow));
  await barBtn('format-panel');
  await sleep(200);
  const dopts = await t2.X(`[...document.querySelector('.ed-sheet-pop--fmt .ed-sheet-fp-fmt').options].map((o) => o.value)`);
  R.check(['date:dmy', 'date:mdy', 'date:dmon', 'date:mond', 'time:hm', 'time:hmsp', 'time:hmp', 'datetime:dmy'].every((f) => dopts.includes(f)), 'the Format panel lists the date and time styles', j(dopts));
  await t2.key('Escape');
  const dxl = await roundTrip('xlsx');
  R.check(j(await dsGot()) === j(dsNow) && ['dd/mm/yyyy', 'mm/dd/yyyy', 'hh:mm'].every((c) => dxl.xml.includes(`formatCode="${c}"`)) && /AM\/PM/.test(dxl.xml), 'XLSX writes every date and time style as a format code and reads each back as the same style', j({ got: await dsGot(), codes: dxl.xml.match(/formatCode="[^"]*"/g) }));
  const dod = await roundTrip('ods');
  R.check(j(await dsGot()) === j(dsNow) && /number:am-pm/.test(dod.xml) && /<number:date-style/.test(dod.xml) && /<number:time-style/.test(dod.xml), 'ODS writes every date and time style as a date or time style and reads each back as the same style', j(await dsGot()));
  // files from other programs: a d/m/y source keeps showing as d/m/y
  const xlStyles = '<numFmts count="4"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="[$-809]dd/mm/yyyy\\ hh:mm"/><numFmt numFmtId="166" formatCode="d\\ mmm\\ yyyy"/><numFmt numFmtId="167" formatCode="mmmm\\ d\\,\\ yyyy;@"/></numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>'
    + '<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="167" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="19" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="20" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs>';
  const xlSheet = '<sheetData><row r="1"><c r="A1" s="1"><v>45322</v></c><c r="B1" s="2"><v>45322.75</v></c><c r="C1" s="3"><v>45322</v></c><c r="D1" s="4"><v>45322</v></c><c r="E1" s="5"><v>45322</v></c><c r="F1" s="6"><v>0.75</v></c><c r="G1" s="7"><v>0.75</v></c></row></sheetData>';
  const dfile = await t2.XA(`(async () => {
    const bytes = await window.__buildXlsx(${j(xlSheet)}, ${j(xlStyles)});
    await X.clearAll(); await X.openFile(new File([bytes], 'dmy.xlsx'));
    return ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1'].map((r) => [(X.style(r) || {}).fmt || '', X.text(r)]);
  })()`);
  R.check(j(dfile) === j([['date:dmy', '31/01/2024'], ['datetime:dmy', '31/01/2024 18:00'], ['date:mdy', '01/31/2024'], ['date:dmon', '31 Jan 2024'], ['date:mond', 'Jan 31, 2024'], ['time:hmsp', '6:00:00 PM'], ['time:hm', '18:00']]), 'XLSX from other programs: a d/m/y source still shows as d/m/y; d mmm yyyy, mmmm d, yyyy and built-in 14, 19, 20 keep their look', j(dfile));
  // HTML paste and copy
  const dHtml = String.raw`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--
.xl60 {mso-number-format:"dd\/mm\/yyyy";} .xl61 {mso-number-format:"d\\ mmm\\ yyyy";} .xl62 {mso-number-format:"h\:mm\ AM\/PM";} .xl63 {mso-number-format:"hh\:mm";} .xl64 {mso-number-format:"mm\/dd\/yyyy\\ hh\:mm\:ss";}
--></style></head><body><table><tr><td class=xl60 x:num="45322">31/01/2024</td><td class=xl61 x:num="45322">31 Jan 2024</td><td class=xl62 x:num="0.75">6:00 PM</td><td class=xl63 x:num="0.75">18:00</td><td class=xl64 x:num="45322.75">01/31/2024 18:00:00</td></tr></table></body></html>`;
  await fresh();
  await pasteHtml('C20', dHtml, '31/01/2024\t31 Jan 2024\t6:00 PM\t18:00\t01/31/2024 18:00:00');
  const dp2 = [];
  for (const r of ['C20', 'D20', 'E20', 'F20', 'G20']) { const c = await cell(r); dp2.push([(c.s || {}).fmt || '', c.t]); }
  R.check(j(dp2) === j([['date:dmy', '31/01/2024'], ['date:dmon', '31 Jan 2024'], ['time:hmp', '6:00 PM'], ['time:hm', '18:00'], ['datetime:mdy.hms', '01/31/2024 18:00:00']]), 'Excel paste: dd/mm/yyyy, d mmm yyyy, h:mm AM/PM, hh:mm and a date with seconds keep their style', j(dp2));
  const gsDt = '<meta charset="utf-8"><google-sheets-html-origin><table data-sheets-root="1"><tbody><tr>'
    + `<td data-sheets-value='{"1":3,"3":45322}' data-sheets-numberformat='{"1":5,"2":"dd/mm/yyyy","3":1}'>31/01/2024</td>`
    + `<td data-sheets-value='{"1":3,"3":45322}' data-sheets-numberformat='{"1":5,"2":"mmm d, yyyy","3":1}'>Jan 31, 2024</td></tr></tbody></table>`;
  await pasteHtml('C22', gsDt, '31/01/2024\tJan 31, 2024');
  R.check((await fmtOf('C22')) === 'date:dmy' && (await fmtOf('D22')) === 'date:mond', 'Google Sheets date patterns dd/mm/yyyy and mmm d, yyyy keep their style', j([await fmtOf('C22'), await fmtOf('D22')]));
  const copyDt = await copyHtml('C20', 'G20');
  R.check(/mso-number-format:[^;>]*dd\\\/mm\\\/yyyy/.test(copyDt) && /AM\\\/PM/.test(copyDt), 'copy writes the date and time codes in mso-number-format', copyDt.slice(0, 400));
  // hostile: garbage date and time codes never throw, and give a real format or none
  const garb = await t2.X(`(() => { const codes = ['y'.repeat(300), 'yyyyyyyyyyyy-mmmmmm-dddddd', 'm/m/m/m', 'd/d/d/d hh:mm:ss.000 [Red] 0.0 0', '[h]:[m]:[s]', 'hh:mm:ss AM/PM/PM', 'a/p a/p', 'ddddd dddd mmmmm', 'mm:mm:mm', '"yyyy-mm-dd"', '\\\\y\\\\m\\\\d', 'yy-mm-dd;@;;"', 'hh:mm:ss;;;;;;;;', 'e/gg/bbbb', 'ss.000', 'yyyy/mm/dd hh:mm:ss.000;[Red]garbage', '\\u0000\\u0001yyyy', 'DD/MM/YYYY', 'Y-M-D']; const bad = []; for (const c of codes) { let f; try { f = C.fmtFromCode(c); } catch (e) { bad.push([c.slice(0, 20), 'threw']); continue; } if (f !== null && f !== 'gen' && (C.style({ fmt: f }) || {}).fmt !== f) bad.push([c.slice(0, 20), f]); try { if (typeof C.fmtValue(45322.5, f || 'gen') !== 'string') bad.push([c.slice(0, 20), 'no text']); } catch (e) { bad.push([c.slice(0, 20), 'fmtValue threw']); } } return bad; })()`);
  R.check(garb.length === 0, 'garbage date and time codes give a real style or none, and never throw', j(garb));
  const dgx = await t2.XA(`(async () => {
    const codes = ['y'.repeat(200), 'dd/mm/yy/mm/dd/yy hh:mm:ss.000000', '[[[;;;', 'm/d/yyyy;@;&quot;garbage', 'mmmm-mmmm-mmmm', '\\\\q\\\\r\\\\s'];
    let nf = '', xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>', rows = '';
    codes.forEach((c, i) => { nf += '<numFmt numFmtId="' + (170 + i) + '" formatCode="' + c + '"/>'; xfs += '<xf numFmtId="' + (170 + i) + '" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>'; rows += '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>45322.5</v></c></row>'; });
    const styles = '<numFmts count="' + codes.length + '">' + nf + '</numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellXfs count="' + (codes.length + 1) + '">' + xfs + '</cellXfs>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); await X.openFile(new File([bytes], 'garbage.xlsx'));
    const blob = await X.exportBlob('xlsx');
    return { fmts: codes.map((c, i) => (X.style('A' + (i + 1)) || {}).fmt || ''), v: X.value('A1'), size: blob.size };
  })()`);
  R.check(dgx.v === 45322.5 && dgx.fmts.every((f) => f === '' || /^(date|datetime|time|fix|num|pct|usd|eur|gbp|text)(:[a-z0-9.]+)?$/.test(f)) && dgx.size > 1000, 'a hostile XLSX with garbage date codes opens, keeps its values and exports', j(dgx));

  /* ---------------- more border lines */
  await fresh();
  const NAMES = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'dashDot', 'dashDotDot', 'mediumDashed', 'mediumDashDot', 'slantDashDot', 'mediumDashDotDot', 'hair'];
  const lineStyles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + `<borders count="${NAMES.length + 1}"><border/>${NAMES.map((n) => `<border><left/><right/><top/><bottom style="${n}"><color rgb="FF000000"/></bottom><diagonal/></border>`).join('')}</borders>`
    + `<cellXfs count="${NAMES.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>${NAMES.map((n, i) => `<xf numFmtId="0" fontId="0" fillId="0" borderId="${i + 1}" applyBorder="1"/>`).join('')}</cellXfs>`;
  const lineSheet = `<sheetData>${NAMES.map((n, i) => `<row r="${i * 2 + 2}"><c r="C${i * 2 + 2}" s="${i + 1}"><v>${i + 1}</v></c></row>`).join('')}</sheetData>`;
  const bdsOf = () => t2.X(`${j(NAMES)}.map((n, i) => (X.style('C' + (i * 2 + 2)) || {}).bd || '')`);
  await t2.XA(`(async () => { const bytes = await window.__buildXlsx(${j(lineSheet)}, ${j(lineStyles)}); await X.clearAll(); await X.openFile(new File([bytes], 'lines.xlsx')); return true; })()`);
  const lr = await bdsOf();
  R.check(new Set(lr).size === 13 && lr.every((b) => /^b[2-9A-D]?$/.test(b)), 'XLSX: all thirteen border names (thin to hair, dash-dot, dash-dot-dot, medium dashed, medium dash-dot, medium dash-dot-dot, slant dash-dot) read as thirteen distinct lines', j(lr));
  const sigs = await t2.X(`(() => { X.redrawNow(); const o = []; for (let i = 0; i < 13; i++) { const b = X.cellBox('C' + (i * 2 + 2)); let s = ''; for (let k = 0; k < 36; k++) { const y = Math.round(b.y + b.h); let dark = ''; for (let dy = -2; dy <= 1; dy++) { const p = X.pixel(b.x + 4 + k, y + dy); dark += (p[0] + p[1] + p[2] < 500) ? 'x' : '.'; } s += dark + '|'; } o.push(s); } return o; })()`);
  R.check(new Set(sigs).size === 13, 'canvas: each of the thirteen lines is drawn differently', j({ distinct: new Set(sigs).size }));
  const lx = await roundTrip('xlsx');
  const lback = await bdsOf();
  R.check(j(lback) === j(lr) && NAMES.every((n) => lx.xml.includes(`<bottom style="${n}">`)), 'XLSX writes every line under its own OOXML name and reads it back', j({ lback, lr }));
  await roundTrip('ods');
  const lbackO = await bdsOf();
  R.check(j(lbackO.slice(0, 6)) === j(lr.slice(0, 6)) && lbackO.slice(6).every((b) => /^b[2-9A-D]?$/.test(b) && b !== 'b'), 'ODS has no dash-dot lines: they are written as the nearest it has and read back as a drawn line', j(lbackO));
  // diagonals
  const diagStyles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="5"><border/><border diagonalUp="1"><left/><right/><top/><bottom/><diagonal style="thin"><color auto="1"/></diagonal></border><border diagonalDown="1"><left/><right/><top/><bottom/><diagonal style="medium"><color auto="1"/></diagonal></border>'
    + '<border diagonalUp="1" diagonalDown="1"><left style="thin"><color auto="1"/></left><right/><top/><bottom/><diagonal style="dashDot"><color auto="1"/></diagonal></border><border><left/><right/><top/><bottom/><diagonal style="thin"><color auto="1"/></diagonal></border></borders>'
    + '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="2" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="3" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="4" applyBorder="1"/></cellXfs>';
  const diagSheet = '<sheetData><row r="2"><c r="B2" s="1"><v>1</v></c><c r="D2" s="2"><v>2</v></c><c r="F2" s="3"><v>3</v></c><c r="H2" s="4"><v>4</v></c></row></sheetData>';
  const diagBds = () => t2.X(`['B2', 'D2', 'F2', 'H2'].map((r) => (X.style(r) || {}).bd || '')`);
  await t2.XA(`(async () => { const bytes = await window.__buildXlsx(${j(diagSheet)}, ${j(diagStyles)}); await X.clearAll(); await X.openFile(new File([bytes], 'diag.xlsx')); return true; })()`);
  const dr = await diagBds();
  R.check(/^u2?$|^u$/.test(dr[0]) && /^d2$/.test(dr[1]) && /u/.test(dr[2]) && /d/.test(dr[2]) && /l/.test(dr[2]) && dr[3] === '', 'XLSX: diagonalUp and diagonalDown (with their diagonal line) are read; a diagonal line with no flag is not drawn', j(dr));
  const dpx = await t2.X(`(() => { X.redrawNow(); const dark = (b, x, y) => { const p = X.pixel(b.x + x, b.y + y); return p[0] + p[1] + p[2] < 400; }; const f = (ref) => { const b = X.cellBox(ref); const hit = (fx, fy) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dark(b, Math.round(b.w * fx) + dx, Math.round(b.h * fy) + dy)) return true; return false; }; return { upMid: hit(0.5, 0.5), upNear: hit(0.25, 0.75) || hit(0.75, 0.25), downNear: hit(0.25, 0.25) || hit(0.75, 0.75) }; }; return { B2: f('B2'), D2: f('D2'), H2: f('H2') }; })()`);
  R.check(dpx.B2.upNear && dpx.D2.downNear && !dpx.B2.downNear && !dpx.D2.upNear && !dpx.H2.upNear && !dpx.H2.downNear, 'canvas: the up diagonal runs bottom-left to top-right, the down diagonal top-left to bottom-right, and none is drawn without a flag', j(dpx));
  const dxl2 = await roundTrip('xlsx');
  const dback = await diagBds();
  R.check(j(dback) === j(dr) && /diagonalUp="1"/.test(dxl2.xml) && /diagonalDown="1"/.test(dxl2.xml) && /<diagonal style="[a-zA-Z]+"/.test(dxl2.xml), 'XLSX writes diagonals back (diagonalUp, diagonalDown and the diagonal line) and reads them again', j({ dback, dr }));
  const dods = await roundTrip('ods');
  const dbackO = await diagBds();
  R.check(/style:diagonal-bl-tr="[^"]*solid/.test(dods.xml) && /style:diagonal-tl-br="[^"]*solid/.test(dods.xml) && /u/.test(dbackO[0]) && /d/.test(dbackO[1]) && /u/.test(dbackO[2]) && /d/.test(dbackO[2]), 'ODS writes diagonals (style:diagonal-bl-tr and -tl-br) and reads them again', j({ dbackO, ods: (dods.xml.match(/style:diagonal-[a-z-]+="[^"]*"/g) || []).slice(0, 4) }));
  // the Format panel has Diagonal up and down, and they toggle
  await fresh();
  await X2(`X.setCell('J2', 'x'); X.setCell('K3', 'y'); X.select('J2', 'K3')`);
  await barBtn('format-panel');
  await sleep(200);
  const dbtn = await t2.X(`['border-diagup', 'border-diagdown'].map((c) => !!document.querySelector('.ed-sheet-pop--fmt [data-cmd="' + c + '"]'))`);
  await t2.key('Escape');
  await X2(`X.cmd.border('diagup')`);
  const dset = await t2.X(`['J2', 'K2', 'J3', 'K3'].map((r) => (X.style(r) || {}).bd || '')`);
  await X2(`X.cmd.border('diagup')`);
  const dclr = await t2.X(`['J2', 'K2', 'J3', 'K3'].map((r) => (X.style(r) || {}).bd || '')`);
  R.check(dbtn[0] && dbtn[1] && dset.every((b) => /u/.test(b)) && dclr.every((b) => !/u/.test(b)), 'Diagonal up and Diagonal down: set on every selected cell, cleared when they all have it', j({ dbtn, dset, dclr }));
  // hostile: 10,000 diagonal borders
  const hdg = await t2.XA(`(async () => {
    const N = 10000, names = ['thin', 'dashDot', 'slantDashDot', 'hair', 'bogus', 'double', '', 'mediumDashDotDot'];
    let borders = '', xfs = '';
    for (let i = 0; i < N; i++) {
      const nm = names[i % names.length];
      const flags = [' diagonalUp="1"', ' diagonalDown="1"', ' diagonalUp="1" diagonalDown="1"', '', ' diagonalUp="true"', ' diagonalDown="zzz"'][i % 6];
      borders += '<border' + flags + '>' + (i % 7 === 0 ? '<left style="thin"><color rgb="FF' + (i * 2654435 % 16777216).toString(16).padStart(6, '0') + '"/></left>' : '') + (nm ? '<diagonal style="' + nm + '"><color rgb="FF' + (i * 40503 % 16777216).toString(16).padStart(6, '0') + '"/></diagonal>' : '<diagonal/>') + '</border>';
      xfs += '<xf numFmtId="0" fontId="0" fillId="0" borderId="' + i + '" applyBorder="1"/>';
    }
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="' + N + '">' + borders + '</borders><cellXfs count="' + N + '">' + xfs + '</cellXfs>';
    let rows = '';
    for (let r = 1; r <= N; r++) rows += '<row r="' + r + '"><c r="A' + r + '" s="' + (r - 1) + '"><v>' + r + '</v></c></row>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'diags.xlsx')); const ms = performance.now() - t0;
    const all = Array.from({ length: N }, (_, i) => (X.style('A' + (i + 1)) || {}).bd || '');
    const canon = all.every((b) => /^(t[2-9A-D]?)?(r[2-9A-D]?)?(b[2-9A-D]?)?(l[2-9A-D]?)?(u[2-9A-D]?)?(d[2-9A-D]?)?$/.test(b));
    X.redrawNow();
    const blob = await X.exportBlob('xlsx');
    const back = await X.engineDecode(new Uint8Array(await blob.arrayBuffer()), 'xlsx');
    return { ms, canon, withU: all.filter((b) => /u/.test(b)).length, withD: all.filter((b) => /d/.test(b)).length, v: X.value('A10000'), size: blob.size, rows: back[0].rows.length };
  })()`);
  R.check(hdg.v === 10000 && hdg.canon && hdg.withU > 3000 && hdg.withD > 2000 && hdg.ms < 20000 && hdg.size > 10000 && hdg.rows >= 10000, 'hostile XLSX: 10,000 diagonal borders (flags without lines, lines without flags, unknown names) open, draw and export', j(hdg));

  /* ---------------- whole-row and whole-column styles stay row and column styles */
  await fresh();
  await X2(`X.setCell('A1', 'head'); X.setCell('B1', 'x'); X.setCell('A2', '1'); X.setCell('B2', '2'); X.setCell('A3', '3')`);
  await X2(`X.select('D1', 'D1048576'); X.cmd.fillColor('#ffff00')`);
  await X2(`X.select('A6', 'XFD6'); X.cmd.fillColor('#99ccff'); X.cmd.toggle('b', 'Bold')`);
  const rcState = () => t2.X(`(() => { const sh = X.S.cur; const u = sh.used(); return { col: sh.colSt.size, row: sh.rowSt.size, cells: sh.st.size, used: [u.rows, u.cols], D2000: (X.style('D2000') || {}).bg || '', Z6: (X.style('Z6') || {}).bg || '', E7: (X.style('E7') || {}).bg || '', bold: (X.style('Z6') || {}).b, D2: X.style('D2') }; })()`);
  const rc0 = await rcState();
  R.check(rc0.col === 1 && rc0.row === 1 && rc0.cells === 0 && j(rc0.used) === j([3, 2]) && rc0.D2000 === '#ffff00' && rc0.Z6 === '#99ccff' && rc0.E7 === '' && rc0.bold === 1, 'formatting a whole column or row sets a column or row style: no cell is made, and empty cells below the data still show it', j(rc0));
  await X2(`X.select('D5')`);
  const rcPx = await px('D5', 20, 10);
  R.check(near(rcPx, [255, 255, 0], 4), 'canvas: the column style is painted down the whole column', j(rcPx));
  await X2(`X.setCell('D2', 'own'); X.select('D2'); X.cmd.clearFormat()`);
  const plainCell = await rcState();
  R.check(plainCell.D2 === null && plainCell.cells === 1, 'a cell cleared inside a styled column stays plain (it does not take the column look again)', j(plainCell));
  await X2(`X.select('A1'); X.setCell('C3', 'v')`);
  const rcX = await roundTrip('xlsx');
  R.check(/<col [^>]*style="\d+"/.test(rcX.xml) && /<row r="6"[^>]*s="\d+"[^>]*customFormat="1"/.test(rcX.xml) && /<c r="D2" s="0"/.test(rcX.xml), 'XLSX writes <col style> and <row s customFormat="1"> and an explicit s="0" for the plain cell', rcX.xml.replace(/<(fonts|fills|borders|cellStyleXfs)[\s\S]*?<\/\1>/g, '').slice(0, 900));
  const rcBack = await rcState();
  R.check(rcBack.col === 1 && rcBack.row === 1 && rcBack.D2000 === '#ffff00' && rcBack.Z6 === '#99ccff' && rcBack.D2 === null && rcBack.bold === 1, 'XLSX round trip: empty cells outside the used area keep the row and column styles; the plain cell stays plain', j(rcBack));
  const rcO = await roundTrip('ods');
  R.check(/<table:table-column [^>]*default-cell-style-name="[^"]+"/.test(rcO.xml) && /<table:table-row [^>]*default-cell-style-name="[^"]+"/.test(rcO.xml), 'ODS writes default-cell-style-name on the column and on the row', rcO.xml.slice(rcO.xml.indexOf('<table:table '), rcO.xml.indexOf('<table:table ') + 900));
  const rcBackO = await rcState();
  R.check(rcBackO.col === 1 && rcBackO.row === 1 && rcBackO.D2000 === '#ffff00' && rcBackO.Z6 === '#99ccff' && rcBackO.D2 === null, 'ODS round trip: the column and row styles come back as column and row styles, and the plain cell stays plain', j(rcBackO));
  // a session
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await openSheet({ b: t2.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  await defineBuilders();
  const rcSes = await rcState();
  R.check(rcSes.col === 1 && rcSes.row === 1 && rcSes.D2000 === '#ffff00' && rcSes.Z6 === '#99ccff' && rcSes.D2 === null, 'a reloaded session keeps the row and column styles (and the plain cell)', j(rcSes));
  // hostile: every column and 10,001 rows styled, written and read again, stay small
  const rcBig = await t2.XA(`(async () => {
    const sh = X.S.cur; sh.colSt = new Map(); sh.rowSt = new Map(); sh.st = new Map();
    const y = C.style({ bg: '#ffff00' });
    for (let c = 0; c < 16384; c++) sh.colSt.set(c, y);
    for (let r = 0; r < 20000; r += 2) sh.rowSt.set(r + 10, C.style({ b: 1 }));
    sh.rowSt.set(1048575, y);
    const t0 = performance.now();
    const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer());
    const xml = new TextDecoder().decode(await C.openZip(u).read('xl/worksheets/sheet1.xml'));
    await X.clearAll(); await X.openFile(new File([u], 'big.xlsx'));
    const s2 = X.S.cur;
    return { ms: performance.now() - t0, cols: (xml.match(/<col /g) || []).length, size: u.length, colSt: s2.colSt.size, rowSt: s2.rowSt.size, cells: s2.st.size, last: (X.style('Z1048576') || {}).bg || '' };
  })()`);
  R.check(rcBig.cols <= 2 && rcBig.colSt === 16384 && rcBig.rowSt >= 10000 && rcBig.cells === 0 && rcBig.last === '#ffff00' && rcBig.ms < 15000, 'every column and 10,001 rows styled (one of them row 1,048,576): the columns are one or two <col> elements, no cell is made, and it reads back', j(rcBig));

  /* ================================================================ scientific, fraction, more currencies, accounting */
  await fresh();
  const FV = (v, f) => t2.X(`C.fmtValue(${v}, ${j(f)})`);
  const showCases = [
    [12345.678, 'sci', '1.23E+04'], [12345.678, 'sci:0', '1E+04'], [0.000123, 'sci', '1.23E-04'], [0, 'sci', '0.00E+00'], [-1234, 'sci:1', '-1.2E+03'], [1e100, 'sci', '1.00E+100'],
    [3.5, 'frac', '3 1/2'], [0.25, 'frac', '1/4'], [2 / 3, 'frac', '2/3'], [2, 'frac', '2'], [-1.75, 'frac', '-1 3/4'], [3.14159, 'frac', '3 1/7'], [3.14159, 'frac:2', '3 14/99'], [0.999, 'frac', '1'], [0, 'frac', '0'],
    [1234.5, 'jpy', '¥1,235'], [1234.5, 'inr', '₹1,234.50'], [1234.5, 'krw', '₩1,235'], [1234.5, 'chf', 'CHF 1,234.50'], [1234.5, 'sek', '1,234.50 kr'], [-5, 'jpy', '-¥5'], [-5, 'sek', '-5.00 kr'], [1234.5, 'jpy:2', '¥1,234.50'],
    [1234.5, 'usd:a', '$ 1,234.50'], [-1234.5, 'usd:a', '$ (1,234.50)'], [0, 'usd:a', '$ -'], [1234.5, 'eur:0a', '€ 1,235'], [-7, 'jpy:a', '¥ (7)'], [1234.5, 'sek:a', '1,234.50 kr'], [-1234.5, 'sek:a', '(1,234.50) kr'], [1234.5, 'chf:a', 'CHF 1,234.50'],
  ];
  const showGot = [];
  for (const [v, f] of showCases) showGot.push(await FV(v, f));
  const showBad = showCases.map((c, i) => (showGot[i] === c[2] ? null : [c[1], c[0], showGot[i], c[2]])).filter(Boolean);
  R.check(showBad.length === 0, 'scientific (1.23E+04), fractions (3 1/2, 3 14/99), ¥ ₹ ₩ CHF kr (symbol before, kr after) and accounting (symbol, brackets, dash) show as they should', j(showBad));
  const codeCases = [['0.00E+00', 'sci'], ['0.000E+00', 'sci:3'], ['0.00E+00;[Red]-0.00E+00', 'sci'], ['# ?/?', 'frac'], ['# ??/??', 'frac:2'], ['# ?/4', null], ['[$¥-411]#,##0', 'jpy'], ['"¥"#,##0', 'jpy'], ['[$₹-4009] #,##0.00', 'inr'], ['"₩"#,##0', 'krw'],
    ['"CHF" #,##0.00', 'chf'], ['#,##0.00\\ "kr"', 'sek'], ['#,##0.00 [$kr-41D]', 'sek'], ['_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)', 'usd:a'], ['_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)', 'usd:0a'],
    ['_("€"* #,##0.00_);_("€"* \\(#,##0.00\\);_("€"* "-"??_);_(@_)', 'eur:a'], ['_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)', 'num'], ['#,##0.00_);(#,##0.00)', 'num'], ['"₽"#,##0', null]];
  const codeGot = await t2.X(`${j(codeCases.map((c) => c[0]))}.map((c) => C.fmtFromCode(c))`);
  const codeBad2 = codeCases.map((c, i) => (codeGot[i] === c[1] ? null : [c[0], codeGot[i], c[1]])).filter(Boolean);
  const bi = await t2.X(`[11, 12, 13, 41, 42, 43, 44, 48].map((i) => C.fmtFromXlsx(i))`);
  R.check(codeBad2.length === 0 && j(bi) === j(['sci', 'frac', 'frac:2', 'num:0', 'usd:0a', 'num', 'usd:a', 'sci:1']), 'format codes: 0.00E+00, # ?/?, # ??/??, [$¥-411], [$₹-4009], CHF, "kr", Excel\'s accounting codes and built-in ids 11, 12, 13, 41 to 44, 48 read as the right formats; a fixed denominator and ₽ are not kept', j({ codeBad2, bi }));
  const hostCodes = await t2.X(`(() => { const bad = []; const codes = ['?'.repeat(100000) + '/?', '#' + ' ?/?'.repeat(60), '0.00E+00'.repeat(25), '0E+', 'E+00', '0.E+0', '*'.repeat(200), '_(* ' + '"$"'.repeat(40), '"¥"'.repeat(60) + '0', '0/0', '?/?/?', '###\\\\/???', '0.00E+00E+00']; for (const c of codes) { let f; const t0 = performance.now(); try { f = C.fmtFromCode(c); } catch (e) { bad.push([c.slice(0, 16), 'threw']); continue; } if (performance.now() - t0 > 500) bad.push([c.slice(0, 16), 'slow']); if (f && f !== 'gen') { const s = C.style({ fmt: f }); if (!s || s.fmt !== f) bad.push([c.slice(0, 16), f]); } } for (const v of [1e300, -1e300, 1e-320, NaN, Infinity, 0.5, -0.5, 1e15 + 0.5]) for (const f of ['sci', 'sci:10', 'frac', 'frac:2', 'jpy:a', 'sek:a', 'chf:a']) { let s; try { s = C.fmtValue(v, f); } catch (e) { bad.push([String(v), f, 'threw']); continue; } if (typeof s !== 'string' || s.length > 60) bad.push([String(v), f, 'bad text']); } return bad; })()`);
  R.check(hostCodes.length === 0, 'hostile codes (a 100,000-character fraction, repeated sections and symbols, empty exponents) and extreme values (1e300, 1e-320, NaN, Infinity) never throw, hang or give a long text', j(hostCodes));
  const hostFmt = await t2.X(`(() => { const s = (f) => (C.style({ b: 1, fmt: f }) || {}).fmt || ''; return [s('sci:99'), s('sci:-1'), s('frac:9'), s('frac:2'), s('usd:aa'), s('num:a'), s('jpy:a'), s('jpy:2'), s('usd:2a'), s('sek:3a:b'), s('frac:' + '2'.repeat(5000)), s('kr'), s('acc')]; })()`);
  R.check(j(hostFmt) === j(['sci:10', 'sci', 'frac', 'frac:2', 'usd', 'num', 'jpy:a', 'jpy:2', 'usd:a', 'sek', 'frac', '', '']), 'garbage in format names (sci:99, frac:9, usd:aa, num:a, trailing junk, 5,000 digits, unknown bases) reads as the nearest real format', j(hostFmt));
  // the toolbar list and the Format panel offer them; the commands set them
  const FM = ['sci', 'sci:3', 'frac', 'frac:2', 'jpy', 'inr', 'krw', 'chf', 'sek', 'usd:a', 'eur:a', 'gbp:0a', 'jpy:a', 'krw:a', 'inr:a', 'chf:a', 'sek:a', 'inr:3', 'jpy:2'];
  const toolOpts = await t2.X(`[...document.querySelector('.ed-sheet-bar select[aria-label="Number format"]').options].map((o) => o.value)`);
  R.check(['sci', 'frac', 'frac:2', 'jpy', 'inr', 'krw', 'chf', 'sek', 'usd:a', 'eur:a', 'gbp:a', 'jpy:a', 'inr:a', 'krw:a', 'chf:a', 'sek:a'].every((f) => toolOpts.includes(f)), 'the toolbar Number format list has scientific, both fractions, ¥ ₹ ₩ CHF kr and accounting for every currency', j(toolOpts));
  await X2(`for (let i = 0; i < ${FM.length}; i++) X.setCell('A' + (i + 1), String(i % 2 ? -1234.5678 : 1234.5678))`);
  for (let i = 0; i < FM.length; i++) await X2(`X.select('A${i + 1}'); X.cmd.format(${j(FM[i])})`);
  const fmGot = async () => { const o = []; for (let i = 0; i < FM.length; i++) { const c = await cell('A' + (i + 1)); o.push([(c.s || {}).fmt || '', c.t]); } return o; };
  const fm0 = await fmGot();
  R.check(j(fm0.map((x) => x[0])) === j(FM) && fm0[0][1] === '1.23E+03' && fm0[2][1] === '1234 4/7' && fm0[4][1] === '¥1,235' && fm0[9][1] === '$ (1,234.57)' && fm0[10][1] === '€ 1,234.57', 'the number format control sets each of them on the sheet', j(fm0));
  await t2.X(`X.select('A3')`);
  await barBtn('format-panel');
  await sleep(200);
  const fpOpts = await t2.X(`[...document.querySelector('.ed-sheet-pop--fmt .ed-sheet-fp-fmt').options].map((o) => o.value)`);
  const fpFrac = await t2.X(`(() => { const p = document.querySelector('.ed-sheet-pop--fmt'); return { dec: p.querySelector('[data-cmd="decimals"]').disabled, fmt: p.querySelector('.ed-sheet-fp-fmt').value }; })()`);
  await t2.key('Escape');
  R.check(['sci', 'frac', 'frac:2', 'jpy', 'inr', 'krw', 'chf', 'sek', 'usd:a', 'sek:a'].every((f) => fpOpts.includes(f)) && fpFrac.dec === true && fpFrac.fmt === 'frac', 'the Format panel lists them too; a fraction has no decimal places to set', j({ fpOpts: fpOpts.length, fpFrac }));
  // decimals keep the kind: scientific, accounting and yen
  await X2(`X.select('A1'); X.cmd.setDecimals(4); X.select('A10'); X.cmd.setDecimals(0); X.select('A13'); X.cmd.setDecimals(2)`);
  const dk = [await cell('A1'), await cell('A10'), await cell('A13')];
  R.check(dk[0].s.fmt === 'sci:4' && dk[0].t === '1.2346E+03' && dk[1].s.fmt === 'usd:0a' && dk[1].t === '$ (1,235)' && dk[2].s.fmt === 'jpy:2a' && dk[2].t === '¥ 1,234.57', 'decimals keep the kind: scientific, accounting ($ (1,235)) and the other currencies (¥ with 2 decimals)', j(dk.map((c) => [c.s.fmt, c.t])));
  await X2(`X.select('A1'); X.cmd.setDecimals(2)`);
  // the accounting layout on the canvas: the symbol at the left edge, the figures at the right, bracket space on the right of a positive one
  await X2(`X.select('A25'); X.setCell('A25', '1234.5'); X.setCell('B25', '1234.5'); X.select('A25'); X.cmd.format('usd:a'); X.select('B25'); X.cmd.format('usd')`);
  const acc = await t2.X(`(() => { X.redrawNow(); const o = {}; for (const r of ['A25', 'B25']) { const b = X.cellBox(r); const dark = (x0, x1) => { let n = 0; for (let x = x0; x < x1; x++) for (let y = 3; y < b.h - 3; y++) { const p = X.pixel(b.x + x, b.y + y); if (p[0] + p[1] + p[2] < 380) n++; } return n; }; o[r] = { left: dark(2, 14), mid: dark(18, Math.floor(b.w / 2) - 10), right: dark(Math.floor(b.w / 2), b.w) }; } return o; })()`);
  R.check(acc.A25.left > 3 && acc.A25.right > 10 && acc.B25.left < 2 && acc.B25.right > 10, 'canvas: an accounting cell draws its symbol at the left edge and its figures at the right; plain currency leaves the left edge empty', j(acc));
  // underline and strikethrough are drawn under both parts of an accounting cell
  const inkRows = () => t2.X(`(() => { X.redrawNow(); const b = X.cellBox('A25'); const rows = (x0, x1) => { let n = 0; for (let y = 2; y < b.h - 2; y++) { let run = 0, best = 0; for (let x = x0; x < x1; x++) { const p = X.pixel(b.x + x, b.y + y); run = p[0] + p[1] + p[2] < 380 ? run + 1 : 0; if (run > best) best = run; } if (best >= 6) n++; } return n; }; return { sym: rows(3, 13), fig: rows(Math.floor(b.w / 2), b.w - 6) }; })()`);
  const plainRows = await inkRows();
  await X2(`X.select('A25'); X.cmd.toggle('u', 'Underline')`);
  const underRows = await inkRows();
  await X2(`X.select('A25'); X.cmd.toggle('u', 'Underline'); X.cmd.toggle('sk', 'Strikethrough')`);
  const strikeRows = await inkRows();
  await X2(`X.select('A25'); X.cmd.toggle('sk', 'Strikethrough')`);
  R.check(underRows.fig > plainRows.fig && underRows.sym >= plainRows.sym && strikeRows.fig > plainRows.fig, 'canvas: an accounting cell draws underline and strikethrough under its symbol and its figures', j({ plainRows, underRows, strikeRows }));
  // files: XLSX codes and ODS styles for all of them, read back as the same formats
  const fm1 = await fmGot();
  const sx = await roundTrip('xlsx');
  const sxml = sx.xml.replace(/&quot;/g, '"');
  const fmBack = await fmGot();
  R.check(j(fmBack) === j(fm1) && sx.engineRows >= FM.length, 'XLSX round trip: every one of them comes back as the same format with the same text, and the engine decodes the file', j(fmBack.map((x, i) => (x[0] === fm1[i][0] && x[1] === fm1[i][1] ? null : [x, fm1[i]])).filter(Boolean)));
  R.check(/numFmtId="11"/.test(sxml) && /numFmtId="12"/.test(sxml) && /numFmtId="13"/.test(sxml) && ['0.000E+00', '"¥"#,##0', '"₹"#,##0.00', '"₩"#,##0', '"CHF "#,##0.00', '#,##0.00\\ "kr"', '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', '_("€"* #,##0.00_);_("€"* \\(#,##0.00\\);_("€"* "-"??_);_(@_)'].every((c) => sxml.includes(`formatCode="${c}"`)), 'XLSX: scientific and fractions use built-in 11, 12 and 13; ¥ ₹ ₩ CHF kr and the accounting codes are written as numFmt codes', sxml.match(/formatCode="[^"]*"/g).join(' ').slice(0, 600));
  const so = await roundTrip('ods');
  const fmBackO = await fmGot();
  R.check(j(fmBackO) === j(fm1) && /<number:scientific-number-style/.test(so.xml) && /<number:fraction-style/.test(so.xml) && /<number:currency-style/.test(so.xml) && /<style:map style:condition="value\(\)&gt;=0"/.test(so.xml) && ['JPY', 'INR', 'KRW', 'CHF', 'SEK', 'USD', 'EUR', 'GBP'].every((c) => so.xml.includes(`office:currency="${c}"`)), 'ODS round trip: scientific-number-style, fraction-style, currency styles for ¥ ₹ ₩ CHF kr, and accounting as a currency style with a positive map; all read back as the same formats', j(fmBackO.map((x, i) => (x[0] === fm1[i][0] && x[1] === fm1[i][1] ? null : [x, fm1[i]])).filter(Boolean)));
  // Excel and Google Sheets clipboard HTML
  const nfHtml = String.raw`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--
.xl81 {mso-number-format:"0\.00E\+00";} .xl82 {mso-number-format:"\#\ \?\/\?";} .xl83 {mso-number-format:"\#\ \?\?\/\?\?";} .xl84 {mso-number-format:"\0022¥\0022\#\,\#\#0";} .xl85 {mso-number-format:"\0022₹\0022\#\,\#\#0\.00";}
.xl86 {mso-number-format:"_\(\0022$\0022* \#\,\#\#0\.00_\)\;_\(\0022$\0022* \\\(\#\,\#\#0\.00\\\)\;_\(\0022$\0022* \0022-\0022??_\)\;_\(\@_\)";} .xl87 {mso-number-format:"\#\,\#\#0\.00\\ \0022kr\0022";} .xl88 {mso-number-format:"\0022CHF\0022\\ \#\,\#\#0\.00";}
--></style></head><body><table>
<tr><td class=xl81 x:num="123000">1.23E+05</td><td class=xl82 x:num="3.5">3 1/2</td><td class=xl83 x:num="3.14159">3 14/99</td><td class=xl84 x:num="1234.5">¥1,235</td><td class=xl85 x:num="1234.5">₹1,234.50</td></tr>
<tr><td class=xl86 x:num="-1234.5">$ (1,234.50)</td><td class=xl87 x:num="1234.5">1,234.50 kr</td><td class=xl88 x:num="1234.5">CHF 1,234.50</td></tr></table></body></html>`;
  await pasteHtml('C30', nfHtml, '1.23E+05\t3 1/2\t3 14/99\t¥1,235\t₹1,234.50\n$ (1,234.50)\t1,234.50 kr\tCHF 1,234.50');
  const px1 = [];
  for (const r of ['C30', 'D30', 'E30', 'F30', 'G30', 'C31', 'D31', 'E31']) { const c = await cell(r); px1.push([(c.s || {}).fmt || '', c.v, c.t]); }
  R.check(j(px1.map((x) => x[0])) === j(['sci', 'frac', 'frac:2', 'jpy', 'inr', 'usd:a', 'sek', 'chf']) && px1[0][1] === 123000 && px1[2][1] === 3.14159 && px1[5][1] === -1234.5 && px1[5][2] === '$ (1,234.50)', 'Excel paste: scientific, both fractions, ¥, ₹, accounting, kr and CHF keep their format and the number under the shown text', j(px1));
  const gsSci = '<meta charset="utf-8"><google-sheets-html-origin><table data-sheets-root="1"><tbody><tr>'
    + `<td data-sheets-value='{"1":3,"3":123000}' data-sheets-numberformat='{"1":8,"3":1}'>1.23E+05</td>`
    + `<td data-sheets-value='{"1":3,"3":3.5}' data-sheets-numberformat='{"1":2,"2":"# ?/?","3":1}'>3 1/2</td>`
    + `<td data-sheets-value='{"1":3,"3":1234.5}' data-sheets-numberformat='{"1":4,"2":"[$CHF] #,##0.00","3":1}'>CHF 1,234.50</td>`
    + `<td data-sheets-value='{"1":3,"3":-5}' data-sheets-numberformat='{"1":4,"2":"_(\\"$\\"* #,##0.00_);_(\\"$\\"* \\\\(#,##0.00\\\\);_(\\"$\\"* \\"-\\"??_);_(@_)","3":1}'>$ (5.00)</td></tr></tbody></table>`;
  await pasteHtml('C33', gsSci, '1.23E+05\t3 1/2\tCHF 1,234.50\t$ (5.00)');
  const gs1 = [];
  for (const r of ['C33', 'D33', 'E33', 'F33']) gs1.push(await fmtOf(r));
  R.check(j(gs1) === j(['sci', 'frac', 'chf', 'usd:a']), 'Google Sheets: scientific (type 8), # ?/?, [$CHF] and the accounting pattern keep their format', j(gs1));
  // copy writes the codes, and pasting the copy back gives the same formats
  const nfCopy = await copyHtml('C30', 'G31');
  R.check(/mso-number-format:[^;>]*0\\\.00E\\\+00/.test(nfCopy) && /\\\?\\\/\\\?/.test(nfCopy) && /\\\*/.test(nfCopy) || /mso-number-format:[^;>]*\*/.test(nfCopy), 'copy writes scientific, fraction and accounting codes in mso-number-format', nfCopy.slice(0, 500));
  await pasteHtml('C36', nfCopy, 'text that is not the copy');
  const px2 = [];
  for (const r of ['C36', 'D36', 'E36', 'F36', 'G36', 'C37', 'D37', 'E37']) px2.push(await fmtOf(r));
  R.check(j(px2) === j(px1.map((x) => x[0])), 'copy → paste keeps every one of the new formats', j(px2));
  // a session
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await openSheet({ b: t2.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  await defineBuilders();
  const fmSes = await fmGot();
  R.check(j(fmSes.map((x) => x[0])) === j(fm1.map((x) => x[0])), 'a reloaded session keeps every one of the new formats', j(fmSes.map((x) => x[0])));
  // hostile XLSX: odd codes under the new formats, with values that are huge, tiny or text
  const hxNf = await t2.XA(`(async () => {
    const codes = ['0.000000000000E+00', '0.0E+0000000000', '#' + ' ?/?'.repeat(60), '_(* ' + '"¥" '.repeat(30) + '0', '[$¥-411]' + '#'.repeat(200), '0.00E+00;' + '[Red]0.00E+00;'.repeat(20), '"kr"'.repeat(100), '# ?/' + '?'.repeat(500)];
    let nf = '', xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>', rows = '';
    codes.forEach((c, i) => { nf += '<numFmt numFmtId="' + (170 + i) + '" formatCode="' + c.replace(/"/g, '&quot;') + '"/>'; xfs += '<xf numFmtId="' + (170 + i) + '" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>'; rows += '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>' + [1e300, -1e-300, 3.14159, 0, 1234.5, 99999999999, 7, 0.5][i] + '</v></c><c r="B' + (i + 1) + '" s="' + (i + 1) + '" t="inlineStr"><is><t>text</t></is></c></row>'; });
    const styles = '<numFmts count="' + codes.length + '">' + nf + '</numFmts><fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellXfs count="' + (codes.length + 1) + '">' + xfs + '</cellXfs>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'oddnf.xlsx')); const ms = performance.now() - t0;
    X.redrawNow();
    const blob = await X.exportBlob('xlsx');
    return { ms, texts: codes.map((c, i) => X.text('A' + (i + 1)).length), bt: X.text('B1'), fmts: codes.map((c, i) => (X.style('A' + (i + 1)) || {}).fmt || ''), size: blob.size };
  })()`);
  R.check(hxNf.ms < 8000 && hxNf.texts.every((n) => n < 60) && hxNf.bt === 'text' && hxNf.size > 1000, 'a hostile XLSX with odd scientific, fraction and currency codes opens, shows short texts, leaves text cells alone and exports', j(hxNf));

  /* ================================================================ border colours */
  await fresh();
  await t2.X(`(() => { for (let r = 1; r <= 12; r++) X.setCell('A' + r, 'row ' + r); X.setCell('H14', 'end'); return true; })()`);
  const bk = async (ref) => ((await st(ref)) || {}).bk || '';
  const stOf = async (ref) => { const s = (await st(ref)) || {}; return [s.bd || '', s.bk || '']; };
  /** The darkest pixel (as r, g, b) within 2 px of an edge of a cell, at two places along it, after a fresh draw. */
  const edgeRgb = (ref, side) => t2.X(`(() => { X.redrawNow(); const b = X.cellBox(${j(ref)}); let best = [255, 255, 255]; for (let k = -2; k <= 1; k++) { for (const o of [3, 8]) { const [x, y] = ${j(side)} === 'top' ? [b.x + b.w / 2 + o, b.y + k] : ${j(side)} === 'bottom' ? [b.x + b.w / 2 + o, b.y + b.h + k] : ${j(side)} === 'left' ? [b.x + k, b.y + b.h / 2 + o] : [b.x + b.w + k, b.y + b.h / 2 + o]; const p = X.pixel(x, y); if (p[0] + p[1] + p[2] < best[0] + best[1] + best[2]) best = p; } } return best; })()`);
  const bcItem = `[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-it')].find((b) => b.textContent.trim().startsWith('Border colour'))`;
  await t2.X(`X.select('B2', 'C3')`);
  await t2.X(`document.querySelector('.ed-sheet-bar [data-cmd="borders"]').click()`);
  await sleep(120);
  const bm = await t2.X(`(() => { const it = ${bcItem}; return it ? it.textContent.trim() : null; })()`);
  R.check(bm === 'Border colour: automatic…', 'the Borders menu has a Border colour entry, automatic until one is chosen', j(bm));
  await t2.X(`${bcItem}.click()`);
  await sleep(150);
  const bpal = await t2.X(`(() => { const p = document.querySelector('.ed-sheet-pop--pal [data-kind="bc"]'); return p ? { sw: p.querySelectorAll('.ed-sheet-pal-grid .ed-sheet-sw').length, none: p.querySelector('.ed-sheet-pal-none').textContent.trim(), custom: !!p.querySelector('input[type=color]'), hex: !!p.querySelector('.ed-sheet-pal-hex'), label: p.getAttribute('aria-label') } : null; })()`);
  R.check(bpal && bpal.sw === 20 && /^Automatic/.test(bpal.none) && bpal.custom && bpal.hex && bpal.label === 'Border colour', 'the Border colour palette: 20 swatches, automatic, a custom colour and a hex box', j(bpal));
  await t2.X(`document.querySelectorAll('.ed-sheet-pop--pal [data-kind="bc"] .ed-sheet-pal-grid .ed-sheet-sw')[3].click()`);
  await sleep(150);
  const bm2 = await t2.X(`({ colour: X.S.bdColor, menu: !!document.querySelector('.ed-sheet-menu'), label: (${bcItem} || { textContent: '' }).textContent.trim() })`);
  R.check(bm2.colour === '#c92f33' && bm2.menu && bm2.label === 'Border colour: red…', 'choosing a colour sets it and brings the Borders menu back with the colour named', j(bm2));
  await t2.X(`[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-it')].find((b) => b.textContent.trim() === 'Outer borders').click()`);
  await sleep(80);
  R.check((await bk('B2')) === 'tc92f33lc92f33' && (await bk('C3')) === 'rc92f33bc92f33' && (await bk('C2')) === 'tc92f33rc92f33' && (await bd('B2')) === 'tl', 'Outer borders now draws red lines: the colour is kept per side', j([await bk('B2'), await bk('C2'), await bk('C3')]));
  await X2(`X.select('M20')`);
  const redTop = await edgeRgb('B2', 'top'), redBot = await edgeRgb('C3', 'bottom');
  R.check(near(redTop, [201, 47, 51], 14) && near(redBot, [201, 47, 51], 14), 'canvas: the border is drawn in red, not the text colour', j([redTop, redBot]));
  // the next step takes the next colour; one given to the command wins; the earlier lines keep theirs
  await X2(`X.cmd.borderColor('#1f6cb0'); X.select('E2'); X.cmd.border('bottom')`);
  await X2(`X.select('E4'); X.cmd.border('all', 2, '#137d41')`);
  await X2(`X.cmd.borderColor(''); X.select('E6'); X.cmd.border('top')`);
  R.check((await bk('E2')) === 'b1f6cb0' && (await bk('E4')) === 't137d41r137d41b137d41l137d41', 'each border step has its own colour: blue for the bottom line, green given to the command', j([await bk('E2'), await bk('E4')]));
  R.check((await bk('E6')) === '' && (await bd('E6')) === 't' && (await bk('B2')) === 'tc92f33lc92f33' && (await t2.X(`X.S.bdColor`)) === '', 'automatic keeps no colour (the line follows the text), and earlier lines are not recoloured', j([await bk('E6'), await bk('B2'), await t2.X(`X.S.bdColor`)]));
  const blueBot = await edgeRgb('E2', 'bottom');
  R.check(near(blueBot, [31, 108, 176], 14), 'canvas: the blue line is blue', j(blueBot));
  // a line shared with a neighbour carries the colour on both cells; undo and redo
  await X2(`X.setCell('H3', 'x'); X.setCell('H2', 'y'); X.cmd.borderColor('#6b46c1'); X.select('H2', 'H3'); X.cmd.border('inner')`);
  R.check((await bk('H2')) === 'b6b46c1' && (await bk('H3')) === 't6b46c1', 'a shared line carries the colour on both cells', j([await bk('H2'), await bk('H3')]));
  await X2(`X.undo()`);
  R.check(!(await bk('H2')) && !(await bk('H3')), 'undo takes the coloured line away');
  await X2(`X.redo()`);
  R.check((await bk('H2')) === 'b6b46c1', 'redo brings it back');
  // diagonals have a colour too
  await X2(`X.setCell('J2', 'd'); X.setCell('K2', 'e'); X.cmd.borderColor('#c44400'); X.select('J2'); X.cmd.border('diagup'); X.select('K2'); X.cmd.border('diagdown', 3, '#0f8b8d')`);
  R.check((await bk('J2')) === 'u' + 'c44400' && (await bk('K2')) === 'd' + '0f8b8d', 'diagonals have a colour of their own', j([await bk('J2'), await bk('K2')]));
  const dg = await t2.X(`(() => { X.redrawNow(); const b = X.cellBox('J2'); let hit = null; for (let t = 0.2; t <= 0.8; t += 0.1) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) { const p = X.pixel(b.x + Math.round(b.w * t) + dx, b.y + Math.round(b.h * (1 - t)) + dy); if (p[0] > 150 && p[1] < 120 && p[2] < 60) hit = p; } return hit; })()`);
  R.check(dg && near(dg, [196, 68, 0], 60), 'canvas: the up diagonal is drawn in its colour', j(dg));
  // No borders removes the colours with the lines
  await X2(`X.cmd.borderColor(''); X.select('B2', 'C3'); X.cmd.border('none')`);
  R.check((await bk('B2')) === '' && (await bk('C3')) === '' && (await bd('B2')) === '', 'No borders clears the colours with the lines', j([await bk('B2'), await bd('B2')]));
  await X2(`X.undo()`);
  R.check((await bk('B2')) === 'tc92f33lc92f33', 'undo of No borders brings the coloured lines back');
  // the Format panel has the palette too
  await X2(`X.select('A8', 'B9')`);
  await barBtn('format-panel');
  await sleep(200);
  const fpb = await t2.X(`(() => { const p = document.querySelector('.ed-sheet-pop--fmt [data-kind="bc"]'); return p ? { sw: p.querySelectorAll('.ed-sheet-pal-grid .ed-sheet-sw').length, custom: !!p.querySelector('input[type=color]'), sec: !!p.closest('section') } : null; })()`);
  R.check(fpb && fpb.sw === 20 && fpb.custom, 'the Format panel\'s Borders section has the Border colour palette', j(fpb));
  await t2.X(`document.querySelectorAll('.ed-sheet-pop--fmt [data-kind="bc"] .ed-sheet-pal-grid .ed-sheet-sw')[7].click()`);
  const fpPressed = await t2.X(`(() => { const b = document.querySelector('.ed-sheet-pop--fmt [data-kind="bc"] .ed-sheet-sw[aria-pressed="true"]'); return b ? b.dataset.hex : null; })()`);
  await t2.X(`document.querySelector('.ed-sheet-pop--fmt [data-cmd="border-outer"]').click()`);
  await sleep(100);
  R.check((await bk('A8')) === 't1f6cb0l1f6cb0' && (await bk('B9')) === 'r1f6cb0b1f6cb0' && fpPressed === '#1f6cb0', 'the Format panel: a swatch then Outer borders draws in that colour, and the swatch shows pressed', j([await bk('A8'), await bk('B9'), fpPressed]));
  await t2.key('Escape');
  await sleep(100);
  await X2(`X.cmd.borderColor('')`);

  // files: XLSX <color rgb> inside the border sides, read back as the same colours
  await fresh();
  await X2(`X.setCell('B2', 'a'); X.setCell('D2', 'b'); X.setCell('F2', 'c'); X.setCell('H2', 'd'); X.setCell('J2', 'e')`);
  await X2(`X.cmd.borderColor('#c92f33'); X.select('B2'); X.cmd.border('outer')`);
  await X2(`X.cmd.borderColor('#1f6cb0'); X.select('D2'); X.cmd.border('bottom', 2); X.cmd.border('left', 5)`);
  await X2(`X.cmd.borderColor(''); X.select('F2'); X.cmd.textColor('#6b46c1'); X.cmd.border('all')`); // follows the text colour
  await X2(`X.cmd.borderColor('#000000'); X.select('H2'); X.cmd.textColor('#c92f33'); X.cmd.border('bottom')`); // an explicit black under red text
  await X2(`X.cmd.borderColor('#137d41'); X.select('J2'); X.cmd.border('diagup', 1); X.cmd.border('top', 6)`);
  await X2(`X.cmd.borderColor('')`);
  const bkRefs = ['B2', 'D2', 'F2', 'H2', 'J2'];
  const bkNow = async () => { const o = []; for (const r of bkRefs) o.push(await stOf(r)); return o; };
  const bk0 = await bkNow();
  R.check(j(bk0.map((x) => x[1])) === j(['tc92f33rc92f33bc92f33lc92f33', 'b1f6cb0l1f6cb0', '', 'b000000', 't137d41u137d41']), 'colours per side on five cells: all red, a mixed pair of blue lines, the text colour, black under red text, a diagonal and a double top', j(bk0));
  const xb = await roundTrip('xlsx');
  const bkX = await bkNow();
  R.check(j(bkX) === j(bk0), 'XLSX round trip: every border colour comes back unchanged (the text-colour and black-under-red cases too)', j({ bkX, bk0 }));
  R.check(/<top style="thin"><color rgb="FFC92F33"\/><\/top>/.test(xb.xml) && /<bottom style="medium"><color rgb="FF1F6CB0"\/><\/bottom>/.test(xb.xml) && /<left style="dotted"><color rgb="FF1F6CB0"\/><\/left>/.test(xb.xml) && /<bottom style="thin"><color rgb="FF000000"\/><\/bottom>/.test(xb.xml) && /<top style="thin"><color rgb="FF6B46C1"\/><\/top>/.test(xb.xml) && /<diagonal style="thin"><color rgb="FF137D41"\/><\/diagonal>/.test(xb.xml), 'XLSX writes <color rgb> inside each border side: red, blue, the text colour (purple) when none is chosen, explicit black, the diagonal', (xb.xml.match(/<borders.*<\/borders>/s) || [''])[0].slice(0, 900));
  const ob = await roundTrip('ods');
  const bkO = await bkNow();
  R.check(/fo:border-top="0\.74pt solid #c92f33"/.test(ob.xml) && /fo:border-bottom="1\.5pt solid #1f6cb0"/.test(ob.xml) && /style:diagonal-bl-tr="0\.74pt solid #137d41"/.test(ob.xml), 'ODS writes the colour in fo:border-* and style:diagonal-*', (ob.xml.match(/(?:fo:border|style:diagonal)-[a-z-]+="[^"]*"/g) || []).slice(0, 12).join(' '));
  R.check(j(bkO.map((x) => x[1])) === j(bk0.map((x) => x[1])) || j(bkO.map((x) => x[1])) === j(bk0.map((x) => (x[1] === 'b000000' ? '' : x[1]))), 'ODS round trip: every border colour comes back (black under coloured text may read as automatic)', j({ bkO, bk0 }));
  // files from Excel: rgb, theme, indexed and auto colours; diagonals
  const exStyles = '<fonts count="2"><font><sz val="11"/></font><font><sz val="11"/><color rgb="FFFF0000"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="7"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left/><right/><top/><bottom style="thin"><color rgb="FFFF0000"/></bottom><diagonal/></border>'
    + '<border><left style="medium"><color theme="4"/></left><right/><top/><bottom/><diagonal/></border>'
    + '<border><left/><right/><top style="dashed"><color indexed="12"/></top><bottom/><diagonal/></border>'
    + '<border><left/><right style="thin"><color auto="1"/></right><top/><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border>'
    + '<border><left/><right/><top/><bottom style="thin"><color rgb="FFFF0000"/></bottom><diagonal/></border>'
    + '<border diagonalDown="1"><left/><right/><top/><bottom/><diagonal style="thin"><color rgb="FF008000"/></diagonal></border></borders>'
    + '<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' + [1, 2, 3, 4].map((b) => `<xf numFmtId="0" fontId="0" fillId="0" borderId="${b}" applyBorder="1"/>`).join('') + '<xf numFmtId="0" fontId="1" fillId="0" borderId="5" applyFont="1" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="6" applyBorder="1"/></cellXfs>';
  const exSheet = '<sheetData><row r="2">' + ['B', 'D', 'F', 'H', 'J', 'L'].map((c, i) => `<c r="${c}2" s="${i + 1}"><v>${i + 1}</v></c>`).join('') + '</row></sheetData>';
  const exBk = await t2.XA(`(async () => { const bytes = await window.__buildXlsx(${j(exSheet)}, ${j(exStyles)}); await X.clearAll(); await X.openFile(new File([bytes], 'colours.xlsx')); return ['B2', 'D2', 'F2', 'H2', 'J2', 'L2'].map((r) => { const s = X.style(r) || {}; return [s.bd || '', s.bk || '']; }); })()`);
  R.check(exBk[0][1] === 'bff0000' && /^l[0-9a-f]{6}$/.test(exBk[1][1]) && exBk[1][1] !== 'l000000' && exBk[2][1] === 't0000ff' && exBk[3][1] === '' && exBk[4][1] === '' && exBk[5][1] === 'd008000', 'XLSX from Excel: rgb, theme (an accent colour), indexed (blue) and diagonal colours are read; auto and indexed 64 are automatic; red under red text follows the text', j(exBk));
  // files from LibreOffice
  const odsBd = '<style:style style:name="cb1" style:family="table-cell"><style:table-cell-properties fo:border-bottom="1.5pt solid #ff0000" fo:border-left="0.74pt solid #000000"/></style:style>'
    + '<style:style style:name="cb2" style:family="table-cell"><style:table-cell-properties fo:border="0.74pt solid #0000ff"/></style:style>'
    + '<style:style style:name="cb3" style:family="table-cell"><style:table-cell-properties fo:border-top="2.25pt solid #00ff00" style:diagonal-tl-br="0.74pt solid #ff00ff"/><style:text-properties fo:color="#00ff00"/></style:style>';
  const odsBody2 = '<table:table table:name="Colours"><table:table-row>' + [['cb1', 1], ['cb2', 2], ['cb3', 3]].map(([s, n]) => `<table:table-cell table:style-name="${s}" office:value-type="float" office:value="${n}"><text:p>${n}</text:p></table:table-cell>`).join('') + '</table:table-row></table:table>';
  const exO = await t2.XA(`(async () => { const bytes = await window.__buildOds(${j(odsBody2)}, ${j(odsBd)}); await X.clearAll(); await X.openFile(new File([bytes], 'colours.ods')); return ['A1', 'B1', 'C1'].map((r) => { const s = X.style(r) || {}; return [s.bd || '', s.bk || '']; }); })()`);
  R.check(exO[0][1] === 'bff0000' && exO[1][1] === 't0000ffr0000ffb0000ffl0000ff' && exO[2][1] === 'd' + 'ff00ff', 'ODS from LibreOffice: colours per side, as one border for all four, black as automatic, a line in the text colour follows it, diagonals', j(exO));
  // pasted HTML: Excel (windowtext, named colours), Google Sheets (hex), border-color and a later -color property
  await fresh();
  const bkHtml = String.raw`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!--
.xl70 {border-top:.5pt solid red; border-right:.5pt solid windowtext; border-bottom:1.5pt solid #0000FF; border-left:.5pt solid black;}
.xl71 {border:.5pt solid; border-color:#c92f33 #1f6cb0;}
.xl72 {border-top:2pt solid rgb(19,125,65);}
--></style></head><body><table><tr><td class=xl70>a</td><td class=xl71>b</td><td class=xl72>c</td><td style='border-bottom:1pt solid #6b46c1;border-bottom-color:#0f8b8d'>d</td><td style='border-left:1px solid #cccccc;color:#6b46c1;border-right:1px solid #6b46c1'>e</td></tr></table></body></html>`;
  await pasteHtml('B2', bkHtml, 'a\tb\tc\td\te');
  const pRefs = ['B2', 'C2', 'D2', 'E2', 'F2'];
  const pst = []; for (const r of pRefs) pst.push((await stOf(r))[1]);
  R.check(j(pst) === j(['tff0000b0000ff', 'tc92f33r1f6cb0bc92f33l1f6cb0', 't137d41', 'b0f8b8d', 'lcccccc']), 'Excel and Sheets paste: named, rgb() and hex colours, border-color with two values, a later -color property; windowtext, black and the text colour are automatic', j(pst));
  const ccopy = await copyHtml('B2', 'F2');
  R.check(/border-top:1px solid #ff0000/.test(ccopy) && /border-bottom:\dpx solid #0000ff/.test(ccopy) && /border-left:1px solid #cccccc/.test(ccopy), 'copy writes each side in its colour', ccopy.slice(0, 300));
  await pasteHtml('B6', ccopy, 'other text, so the HTML is read');
  const pst2 = []; for (const r of ['B6', 'C6', 'D6', 'E6', 'F6']) pst2.push((await stOf(r))[1]);
  R.check(j(pst2) === j(pst), 'copy → paste keeps every border colour', j(pst2));
  // sessions: colours survive a reload; a session saved before border colours loads as it was; garbage is cleaned
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await t2.XA(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('oxibench-sheet-editor', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const keys = await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => res(r.result.map(String)); });
    const k = keys.find((x) => x.endsWith(':st2:' + X.S.cur.id));
    const v = await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); });
    const base = v.table.length;
    // twelve-field looks (saved before border colours) and looks with garbage colours
    v.table.push([0, 0, 0, 0, 0, '', '', '', '#6b46c1', '', 0, 'trbl'], [0, 0, 0, 0, 0, '', '', '', '', '', 0, 'tb', 'tzzzzzz'], [0, 0, 0, 0, 0, '', '', '', '', '', 0, 'tb', 'tff0000' + 'r00ff00' + 'xzzzzzz' + 'Q'.repeat(5000)], [0, 0, 0, 0, 0, '', '', '', '', '', 0, 'l', 'lff0000lff00ff'], [0, 0, 0, 0, 0, '', '', '', '', '', 0, 'r', { t: 'r' }]);
    const flat = new Int32Array(v.flat.length + 15); flat.set(v.flat);
    flat.set([99, 0, base, 99, 1, base + 1, 99, 2, base + 2, 99, 3, base + 3, 99, 4, base + 4], v.flat.length);
    v.flat = flat;
    await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(true); });
    db.close();
    return true;
  })()`);
  await openSheet({ b: t2.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  await defineBuilders();
  const ses2 = { now: [], old: await t2.X(`['A100', 'B100', 'C100', 'D100', 'E100'].map((r) => X.style(r)).map((s) => s && [s.bd, s.fg, s.bk])`) };
  for (const r of pRefs) ses2.now.push((await stOf(r))[1]);
  R.check(j(ses2.now) === j(pst), 'a reloaded session keeps every border colour', j(ses2.now));
  R.check(j(ses2.old) === j([['trbl', '#6b46c1', ''], ['tb', '', ''], ['tb', '', 'tff0000'], ['l', '', 'lff0000'], ['r', '', '']]), 'a session saved before border colours loads with its lines as they were (following the text colour); garbage colours, colours for a side with no line and objects are cleaned', j(ses2.old));
  // hostile: garbage colours in a file and in pasted CSS
  const hbc = await t2.XA(`(async () => {
    const cols = ['<color rgb="ZZZZZZ"/>', '<color rgb="FF12"/>', '<color theme="9999"/>', '<color indexed="-5"/>', '<color indexed="99999"/>', '<color rgb="FF00FF00" tint="x"/>', '<color/>', '<color rgb="' + 'F'.repeat(5000) + '"/>', '<color theme="4" tint="9e99"/>', '<colour rgb="FFFF0000"/>'];
    let borders = '<border/>', xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>', rows = '';
    cols.forEach((c, i) => { borders += '<border><left style="thin">' + c + '</left><right style="thin">' + c + '</right><top/><bottom/><diagonal/></border>'; xfs += '<xf numFmtId="0" fontId="0" fillId="0" borderId="' + (i + 1) + '" applyBorder="1"/>'; rows += '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>' + (i + 1) + '</v></c></row>'; });
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="' + (cols.length + 1) + '">' + borders + '</borders><cellXfs count="' + (cols.length + 1) + '">' + xfs + '</cellXfs>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); await X.openFile(new File([bytes], 'garbage-colours.xlsx'));
    X.redrawNow();
    const out = cols.map((c, i) => { const s = X.style('A' + (i + 1)) || {}; return [s.bd || '', s.bk || '']; });
    const blob = await X.exportBlob('xlsx');
    const css = ['border-top:1px solid rgb(999,0,0)', 'border-color:' + 'red '.repeat(3000), 'border:1px solid expression(alert(1))', 'border-top-color:url(javascript:alert(1))', 'border:' + '#'.repeat(2000), 'border-left:1px solid #12345', 'border-color:' + '#c92f33,'.repeat(500), 'border:1px solid rgba(0,0,0,0)'];
    const t0 = performance.now();
    const html = '<table><tr>' + css.map((c, i) => '<td style="' + c.replace(/"/g, '&quot;') + '">v' + i + '</td>').join('') + '</tr></table>';
    X.select('A20'); const ta = document.querySelector('.ed-sheet-sink'); ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', 'x'); dt.setData('text/html', html); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 200));
    const pasted = css.map((c, i) => { const s = X.style('ABCDEFGH'[i] + '20') || {}; return [s.bd || '', s.bk || '']; });
    return { out, size: blob.size, ms: performance.now() - t0, pasted, v: X.value('A3') };
  })()`);
  const okCol = (x) => /^([trblud][0-9a-f]{6})*$/.test(x[1]) && x[1].length <= 42;
  R.check(hbc.v === 3 && hbc.out.every(okCol) && hbc.pasted.every(okCol) && hbc.size > 1000 && hbc.ms < 4000, 'hostile: garbage colours in a file (bad hex, theme 9999, indexed -5, a 5,000-character rgb, a misspelt tag) and in pasted CSS (rgb(999), url(), expression(), 3,000 colours) never throw and give no colour or a valid one', j(hbc));
  // hostile: 10,000 distinct border colours open, draw and export
  const hb2 = await t2.XA(`(async () => {
    const N = 10000;
    let borders = '<border/>', xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>', rows = '';
    for (let i = 0; i < N; i++) { const c = ((i * 2654435) % 16777216).toString(16).padStart(6, '0'); borders += '<border><left/><right/><top/><bottom style="thin"><color rgb="FF' + c + '"/></bottom><diagonal/></border>'; xfs += '<xf numFmtId="0" fontId="0" fillId="0" borderId="' + (i + 1) + '" applyBorder="1"/>'; if (i < 3000) rows += '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>' + i + '</v></c></row>'; }
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="' + (N + 1) + '">' + borders + '</borders><cellXfs count="' + (N + 1) + '">' + xfs + '</cellXfs>';
    const bytes = await window.__buildXlsx('<sheetData>' + rows + '</sheetData>', styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'colours10k.xlsx')); const ms = performance.now() - t0;
    X.redrawNow();
    const blob = await X.exportBlob('xlsx');
    const n = new Set(); for (let r = 1; r <= 3000; r += 7) n.add((X.style('A' + r) || {}).bk);
    return { ms, distinct: n.size, size: blob.size, draw: X.lastDraw(), v: X.value('A3000') };
  })()`);
  R.check(hb2.v === 2999 && hb2.distinct > 300 && hb2.ms < 15000 && hb2.size > 10000 && hb2.draw < 250, 'hostile XLSX: 10,000 border styles each with its own colour open, draw and export', j(hb2));


  /* ---------------- gradient and pattern fills */
  const gStyles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><gradientFill degree="0"><stop position="0"><color rgb="FFFF0000"/></stop><stop position="1"><color rgb="FF0000FF"/></stop></gradientFill></fill>'
    + '<fill><gradientFill degree="90"><stop position="0"><color theme="0"/></stop><stop position="0.5"><color rgb="FF00FF00"/></stop><stop position="1"><color theme="0"/></stop></gradientFill></fill>'
    + '<fill><gradientFill type="path" left="0.5" right="0.5" top="0.5" bottom="0.5"><stop position="0"><color rgb="FFFFFFFF"/></stop><stop position="1"><color rgb="FF000000"/></stop></gradientFill></fill>'
    + '<fill><patternFill patternType="darkGray"><fgColor rgb="FF000000"/><bgColor rgb="FFFFFFFF"/></patternFill></fill>'
    + '<fill><patternFill patternType="lightUp"><fgColor rgb="FFFF0000"/></patternFill></fill></fills>'
    + '<borders count="1"><border/></borders><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' + [2, 3, 4, 5, 6].map((f) => `<xf numFmtId="0" fontId="0" fillId="${f}" borderId="0" applyFill="1"/>`).join('') + '</cellXfs>';
  const gSheet = '<cols><col min="2" max="2" width="40" customWidth="1"/></cols><sheetData>' + [1, 2, 3, 4, 5].map((s) => `<row r="${s + 1}" ht="40" customHeight="1"><c r="B${s + 1}" s="${s}"><v>${s}</v></c></row>`).join('') + '</sheetData>';
  const gOpen = await t2.XA(`(async () => { const bytes = await window.__buildXlsx(${j(gSheet)}, ${j(gStyles)}); await X.clearAll(); await X.openFile(new File([bytes], 'gradients.xlsx')); return ['B2', 'B3', 'B4', 'B5', 'B6'].map((r) => { const s = X.style(r) || {}; return [s.bg || '', s.gd || '']; }); })()`);
  R.check(gOpen[0][1] === 'l0;#ff0000@0;#0000ff@1' && gOpen[1][1] === 'l90;#ffffff@0;#00ff00@0.5;#ffffff@1' && gOpen[2][1] === 'p0.5,0.5,0.5,0.5;#ffffff@0;#000000@1', 'XLSX gradient fills are read: linear at 0° and 90° (theme colours, three stops) and path', j(gOpen));
  R.check(gOpen[0][0] === '#800080' && gOpen[3][0] === '#404040' && gOpen[3][1] === '' && gOpen[4][0] === '#ffbfbf', 'a gradient also has a single stand-in colour (the stops\' average); dark grey and light-up patterns show their tone over the background', j(gOpen));
  const gx = async (ref, fx, fy) => X(`(() => { X.redrawNow(); const b = X.cellBox(${j(ref)}); return X.pixel(Math.round(b.x + b.w * ${fx}), Math.round(b.y + b.h * ${fy})); })()`);
  const gl = await gx('B2', 0.06, 0.5), gr = await gx('B2', 0.94, 0.5);
  R.check(gl[0] > 200 && gl[2] < 60 && gr[2] > 200 && gr[0] < 60, 'the canvas draws the 0° gradient red on the left, blue on the right', j([gl, gr]));
  const gt = await gx('B3', 0.5, 0.04), gm = await gx('B3', 0.5, 0.5);
  R.check(gt[0] > 200 && gt[1] > 200 && gm[1] > 200 && gm[0] < 60, 'the 90° gradient runs top to bottom: white at the top, green in the middle', j([gt, gm]));
  const pc = await gx('B4', 0.5, 0.5), pe = await gx('B4', 0.02, 0.06);
  R.check(pc[0] > 220 && pe[0] < 80, 'the path gradient is white in the centre and dark at the corners', j([pc, pe]));
  // XLSX round trip writes <gradientFill> back
  const grt = await roundTrip('xlsx');
  const gBack = await t2.X(`['B2', 'B3', 'B4'].map((r) => (X.style(r) || {}).gd || '')`);
  R.check(/<gradientFill degree="0"><stop position="0"><color rgb="FFFF0000"\/><\/stop><stop position="1"><color rgb="FF0000FF"\/><\/stop><\/gradientFill>/.test(grt.xml) && /<gradientFill type="path" left="0.5" right="0.5" top="0.5" bottom="0.5">/.test(grt.xml) && Number.isInteger(grt.engineRows), 'XLSX writes <gradientFill> (linear and path) and the engine decodes the file', (grt.xml.match(/<fills.*?<\/fills>/s) || [''])[0].slice(0, 700));
  R.check(j(gBack) === j(gOpen.slice(0, 3).map((x) => x[1])), 'XLSX round trip keeps every gradient', j(gBack));
  // copy writes a CSS gradient; paste reads it back
  const gHtml = await copyHtml('B2', 'B3');
  R.check(/background-image:linear-gradient\(90deg, #ff0000 0%, #0000ff 100%\)/.test(gHtml) && /background:#800080/.test(gHtml), 'copy writes the gradient as CSS, after a plain background for apps that cannot show it', gHtml.slice(0, 400));
  await pasteHtml('D2', gHtml, 'other text, so the HTML is read');
  R.check(((await st('D2')) || {}).gd === 'l0;#ff0000@0;#0000ff@1' && ((await st('D3')) || {}).gd === 'l90;#ffffff@0;#00ff00@0.5;#ffffff@1', 'copy → paste keeps the gradients', j([await st('D2'), await st('D3')]));
  await pasteHtml('F2', '<table><tr><td style="background: linear-gradient(to bottom, #ffffff, rgb(0, 128, 0) 75%, #000)">g</td><td style="background-image: linear-gradient(45deg, red, blue)">h</td></tr></table>', 'g\th');
  R.check(((await st('F2')) || {}).gd === 'l90;#ffffff@0;#008000@0.75;#000000@1' && ((await st('G2')) || {}).gd === 'l315;#ff0000@0;#0000ff@1', 'paste: CSS gradients with "to bottom", rgb(), short hex, missing positions and an angle are read', j([await st('F2'), await st('G2')]));
  // sessions keep gradients; picking a fill colour replaces the gradient, and undo brings it back
  await t2.XA(`X.saveNow(true)`);
  await sleep(300);
  await openSheet({ b: t2.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 1`, 8000, 'restored');
  await defineBuilders();
  R.check(((await st('B4')) || {}).gd === 'p0.5,0.5,0.5,0.5;#ffffff@0;#000000@1' && ((await st('D2')) || {}).gd === 'l0;#ff0000@0;#0000ff@1', 'a reloaded session keeps the gradients', j([await st('B4'), await st('D2')]));
  await sel('B2');
  await X(`X.cmd.fillColor('#00aa00')`);
  const gFill = (await st('B2')) || {};
  R.check(gFill.bg === '#00aa00' && !gFill.gd && near(await gx('B2', 0.06, 0.5), [0, 170, 0]) && near(await gx('B2', 0.94, 0.5), [0, 170, 0]), 'a fill colour replaces the gradient', j(gFill));
  await X(`X.undo()`);
  R.check(((await st('B2')) || {}).gd === 'l0;#ff0000@0;#0000ff@1', 'undo brings the gradient back', j(await st('B2')));
  // hostile gradients: too many stops, bad positions, bad angles, no stops, huge attributes
  const hgd = await t2.XA(`(async () => {
    const stops = (n) => Array.from({ length: n }, (_, i) => '<stop position="' + (i / Math.max(1, n - 1)) + '"><color rgb="FF' + ((i * 40503) % 16777216).toString(16).padStart(6, '0') + '"/></stop>').join('');
    const fills = ['<gradientFill degree="45">' + stops(5000) + '</gradientFill>', '<gradientFill degree="NaN"><stop position="x"><color rgb="ZZ"/></stop><stop position="9"><color/></stop></gradientFill>', '<gradientFill degree="1e308">' + stops(2) + '</gradientFill>', '<gradientFill type="path" left="-4" right="99" top="x">' + stops(3) + '</gradientFill>', '<gradientFill/>', '<gradientFill degree="' + '9'.repeat(5000) + '">' + stops(2) + '</gradientFill>', '<patternFill patternType="madeUp"><fgColor rgb="FFFF0000"/></patternFill>'];
    const styles = '<fonts count="1"><font><sz val="11"/></font></fonts><fills count="' + (fills.length + 2) + '"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + fills.map((f) => '<fill>' + f + '</fill>').join('') + '</fills><borders count="1"><border/></borders><cellXfs count="' + (fills.length + 1) + '"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' + fills.map((_, i) => '<xf numFmtId="0" fontId="0" fillId="' + (i + 2) + '" borderId="0" applyFill="1"/>').join('') + '</cellXfs>';
    const sheet = '<sheetData>' + fills.map((_, i) => '<row r="' + (i + 1) + '"><c r="A' + (i + 1) + '" s="' + (i + 1) + '"><v>' + i + '</v></c></row>').join('') + '</sheetData>';
    const bytes = await window.__buildXlsx(sheet, styles);
    await X.clearAll(); const t0 = performance.now(); await X.openFile(new File([bytes], 'hostile-gradients.xlsx')); X.redrawNow();
    const out = fills.map((_, i) => { const s = X.style('A' + (i + 1)) || {}; return [s.bg || '', s.gd || '']; });
    const b = await X.exportBlob('xlsx');
    return { out, ms: performance.now() - t0, size: b.size };
  })()`);
  R.check(hgd.out[0][1].split(';').length === 9 && hgd.out[1][1] === 'l0;#ffffff@0;#ffffff@1' && hgd.out[3][1] === 'p0,1,0,0;#000000@0;#009e37@0.5;#013c6e@1' && hgd.out[4][0] === '' && hgd.out[6][0] === '' && hgd.ms < 5000 && hgd.size > 1000, 'hostile gradients: 5,000 stops are capped at 8, bad positions and colours, huge angles, a clamped path box, an empty gradient and an unknown pattern open, draw and export', j(hgd).slice(0, 600));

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
  const need = ['bold', 'italic', 'underline', 'strike', 'al-l', 'al-c', 'al-r', 'va-t', 'va-m', 'va-b', 'wrap', 'border-all', 'border-outer', 'border-none', 'merge-all', 'merge-across', 'unmerge', 'clear-format', 'dec-less', 'dec-more', 'border-diagup', 'border-diagdown'];
  R.check(sheet && need.every((c) => sheet.cmds.includes(c)), 'phone: the sheet holds every format control', j(need.filter((c) => !(sheet && sheet.cmds.includes(c)))));
  R.check(sheet && sheet.btns.filter((b) => b.cmd).every((b) => b.h >= 40), 'phone: every button is at least 40 px tall', j(sheet && sheet.btns.filter((b) => b.cmd && b.h < 40)));
  R.check((await PX(`document.querySelectorAll('.ed-sheet-pop .ed-sheet-pal-grid .ed-sheet-sw').length`)) === 60, 'phone: the sheet holds the three colour palettes (fill, text and border, 20 swatches each)');
  await PX(`document.querySelectorAll('.ed-sheet-pop [data-kind="bg"] .ed-sheet-pal-grid .ed-sheet-sw')[12].click()`);
  await sleep(80);
  R.check(/^#[0-9a-f]{6}$/.test(((await PX(`X.style('B3')`)) || {}).bg || ''), 'phone: a swatch in the sheet fills the selection', j(await PX(`X.style('B3')`)));
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="italic"]').click()`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="wrap"]').click()`);
  await PX(`document.querySelectorAll('.ed-sheet-pop [data-kind="bc"] .ed-sheet-pal-grid .ed-sheet-sw')[3].click()`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="border-outer"]').click()`);
  const phBk = await PX(`X.style('B3') && X.style('B3').bk`);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="merge-all"]').click()`);
  await sleep(120);
  R.check(await PX(`(() => { const s = X.style('B3'); return !!s && s.i === 1 && s.wr === 1 && s.bd.includes('t') && X.S.cur.merges.some((m) => m.r0 === 2 && m.c0 === 1 && m.r1 === 3 && m.c1 === 2); })()`), 'phone: Italic, Wrap, Outer border and Merge from the sheet all apply', j(await PX(`[X.style('B3'), X.S.cur.merges]`)));
  R.check(phBk === 'tc92f33lc92f33' && (await PX(`X.S.bdColor`)) === '#c92f33', 'phone: a swatch in the Border colour palette of the sheet colours the lines drawn next', j(phBk));
  await PX(`X.cmd.borderColor('')`);
  await PX(`document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn') && document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn').click()`);
  await sleep(150);
  R.check(await PX(`!document.querySelector('.ed-sheet-pop')`), 'phone: Done closes the sheet');
  R.check((await PX(`X.undo(), X.undo(), X.undo(), X.undo(), X.undo(), X.S.cur.merges.length`)) === 0 && !(await PX(`X.style('B3')`)), 'phone: five changes undo in five steps');
  // decimal places in the phone Format sheet: the More and Fewer buttons and the Decimal places list
  await PX(`X.setCell('N40', '3.14159'); X.select('N40')`);
  await PX(`document.querySelector('.ed-sheet-mbtn[data-cmd="format"]').click()`);
  await sleep(250);
  await PX(`document.querySelector('.ed-sheet-pop [data-cmd="dec-more"]').click()`);
  const ph1 = await PX(`X.text('N40')`);
  await PX(`(() => { const s = document.querySelector('.ed-sheet-pop [data-cmd="decimals"]'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const ph2 = await PX(`X.text('N40')`);
  const phSel = await PX(`(() => { const s = document.querySelector('.ed-sheet-pop [data-cmd="decimals"]'); const r = s.getBoundingClientRect(); return { h: r.height, w: r.width, right: r.right, vw: innerWidth }; })()`);
  R.check(ph1 === '3.141590' && ph2 === '3.1' && phSel.h >= 40 && phSel.right <= phSel.vw, 'phone: the Format sheet has More decimals and a Decimal places list (touch-sized)', j({ ph1, ph2, phSel }));
  await PX(`document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn') && document.querySelector('.ed-sheet-pop .ed-sheet-fp-head .ed-sheet-btn').click()`);
  await sleep(150);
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
