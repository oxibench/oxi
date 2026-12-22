// Spreadsheet editor, end to end: sample, keyboard editing, formulas and errors, structure edits that move references,
// sort, filter, find and replace, clipboard (TSV and HTML in and out), fill, undo/redo, sheets, session restore,
// export to XLSX/ODS/CSV/JSON/PDF checked by decoding the bytes with the engine in the page.
// Usage: PORT=8155 node site/scripts/dev/sheet-editor-e2e.mjs   (serve the site first: PORT=8155 node site/scripts/serve.mjs)
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 1440, height: 900 });
const { X, XA, key, type, click, drag, cellXY, MOD } = t;
const SHIFT = 8;
const v = (ref) => X(`X.value(${JSON.stringify(ref)})`);
const f = (ref) => X(`X.formula(${JSON.stringify(ref)})`);
const txt = (ref) => X(`X.text(${JSON.stringify(ref)})`);
const sel = () => X(`[X.S.ar, X.S.ac, X.S.er, X.S.ec]`);
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-6;

try {
  /* ---------------- empty state and sample */
  R.check(await X(`document.querySelector('.ed-sheet').dataset.empty === 'true' && !!document.querySelector('.ed-sheet-sample') && !!document.querySelector('.ed-sheet-newblank')`), 'empty state shows open, new blank and sample');
  await X(`document.querySelector('.ed-sheet-sample').click()`);
  await t.waitFor(`X.book.sheets.length === 2`);
  R.check((await X(`X.book.sheets.map(s => s.name).join()`)) === 'Sales,Summary', 'sample opens with two sheets', await X(`X.book.sheets.map(s => s.name).join()`));
  R.check(await X(`typeof X.value('A2') === 'number' && X.style('A2').fmt === 'date' && /^2026-/.test(X.text('A2'))`), 'sample has dates', await txt('A2'));
  const sumD = await X(`(() => { let s = 0; for (let r = 2; r <= 25; r++) s += X.value('D' + r); return s; })()`);
  R.check((await v('D27')) === sumD && (await f('D27')) === '=SUM(D2:D25)', 'SUM over the sample', `${await v('D27')} vs ${sumD}`);
  R.check((await X(`X.text('Summary!B7')`)) !== '' && (await X(`X.value('Summary!B8')`)) === 24.99, 'INDEX/MATCH and VLOOKUP across sheets', `${await X(`X.text('Summary!B7')`)} ${await X(`X.value('Summary!B8')`)}`);

  /* ---------------- keyboard editing */
  await X(`X.select('D2')`);
  await type('40'); await key('Enter');
  R.check((await v('D2')) === 40, 'type to replace a cell, Enter commits', String(await v('D2')));
  R.check(near(await v('F2'), 40 * (await v('E2'))), 'dependent formula recalculates', String(await v('F2')));
  R.check(near(await v('F27'), await X(`(() => { let s = 0; for (let r = 2; r <= 25; r++) s += X.value('F' + r); return s; })()`)), 'total follows the change');
  R.check((await sel()).join() === '2,3,2,3', 'Enter moves down', (await sel()).join());
  await X(`X.select('J2')`);
  await type('=sum(1,2)*2^2'); await key('Enter');
  R.check((await v('J2')) === 12 && (await f('J2')) === '=SUM(1,2)*2^2', 'formula typed in a cell: function names upper-cased, ^ and *', `${await v('J2')} ${await f('J2')}`);
  await X(`X.select('J2')`); await key('F2'); await type('+1'); await key('Tab');
  R.check((await v('J2')) === 13 && (await sel()).join() === '1,10,1,10', 'F2 edits in place, Tab commits and moves right');
  // in-place edit by double-click
  const pJ2 = await cellXY('J2');
  await click(pJ2.x, pJ2.y, { count: 1 }); await click(pJ2.x, pJ2.y, { count: 2 });
  R.check(await X(`!!X.S.editing && document.activeElement === X.ui.cellIn`), 'double-click opens the in-cell editor');
  await key('Escape');
  R.check(await X(`!X.S.editing && (X.value('J2') === 13)`), 'Esc cancels the edit and keeps the value');
  // formula bar
  await X(`X.select('K2')`);
  await X(`(() => { X.ui.fbar.focus(); X.ui.fbar.value = '="a"&"b"&LEN("xyz")'; X.ui.fbar.dispatchEvent(new Event('input')); return true; })()`);
  await key('Enter');
  R.check((await v('K2')) === 'ab3', 'formula bar edits the cell (& joins text)', String(await v('K2')));
  // pointing: type =, click a cell, Enter
  await X(`X.select('K3')`); await type('=');
  const pD3 = await cellXY('D3'); await click(pD3.x, pD3.y);
  await type('*2'); await key('Enter');
  R.check((await f('K3')) === '=D3*2' && (await v('K3')) === 2 * (await v('D3')), 'clicking a cell while typing a formula inserts its reference', await f('K3'));

  /* ---------------- formulas and errors */
  const setF = (ref, s) => X(`X.setCell(${JSON.stringify(ref)}, ${JSON.stringify(s)})`);
  await X(`X.sheet('Sales')`);
  await setF('L1', '=1/0'); R.check((await v('L1')) === '#DIV/0!', '#DIV/0!');
  await setF('L2', '=NOSUCH(1)'); R.check((await v('L2')) === '#NAME?', '#NAME? for an unknown function');
  await setF('L3', '="x"+1'); R.check((await v('L3')) === '#VALUE!', '#VALUE! for text in arithmetic');
  await setF('L4', '=L5+1'); await setF('L5', '=L4+1');
  R.check((await v('L4')) === '#CIRC!' && (await v('L5')) === '#CIRC!', 'circular references show #CIRC!');
  await setF('L5', '5'); R.check((await v('L4')) === 6, 'breaking the cycle recalculates', String(await v('L4')));
  await setF('L6', '=IFERROR(1/0,"none")'); R.check((await v('L6')) === 'none', 'IFERROR');
  await setF('L7', '=IF(AND(1<2,OR(FALSE,NOT(FALSE))),UPPER(TRIM("  hi ")),"no")'); R.check((await v('L7')) === 'HI', 'IF/AND/OR/NOT/UPPER/TRIM');
  await setF('L8', '=ROUND(ABS(-2.345),2)&LOWER("X")'); R.check((await v('L8')) === '2.35x', 'ROUND/ABS/LOWER and &', String(await v('L8')));
  await setF('L9', '=COUNT(D2:D25)+COUNTA(B1:B25)/100'); R.check((await v('L9')) === 24.25, 'COUNT and COUNTA', String(await v('L9')));
  await setF('L10', '=MIN(D2:D25)<=MAX(D2:D25)'); R.check((await v('L10')) === true, 'MIN, MAX and comparisons');
  await setF('L11', '=$D$2+D$2+$D2'); R.check((await v('L11')) === 120, 'absolute and mixed references', String(await v('L11')));
  await setF('L12', '=Summary!C2+Summary!C3'); R.check((await v('L12')) === 12, 'cross-sheet reference', String(await v('L12')));
  await setF('L13', "=CONCAT('Summary'!A2,\"-\",Summary!A3)"); R.check((await v('L13')) === 'North-South', 'quoted sheet name and CONCAT', String(await v('L13')));
  await setF('L14', '=SUM(D2:D3'); R.check(typeof (await v('L14')) === 'string' && /^#/.test(await v('L14')), 'a broken formula shows an error, no crash', String(await v('L14')));
  await setF('L15', '<script>window.__pwned=1</script><img src=x onerror="window.__pwned=2">');
  await X(`X.select('L15')`); await sleep(100);
  R.check(await X(`window.__pwned === undefined && X.ui.fbar.value.startsWith('<script>')`), 'a cell holding HTML stays text (never injected)');

  /* ---------------- insert and delete rows and columns move references */
  await X(`X.select('A5')`);
  await X(`X.cmd.insertRows('above')`);
  R.check((await f('F28')) === '=SUM(F2:F26)' && (await f('F6')) === '=D6*E6' && (await v('C5')) === null && (await v('C6')) !== null, 'insert row: ranges grow and rows below shift', `${await f('F28')} ${await f('F6')}`);
  R.check((await X(`X.formula('Summary!D2')`)) === '=B2/Sales!$F$28', 'insert row: absolute cross-sheet reference follows', await X(`X.formula('Summary!D2')`));
  await X(`X.sheet('Sales')`);
  await X(`X.select('A5')`); await X(`X.cmd.deleteRows()`);
  R.check((await f('F27')) === '=SUM(F2:F25)' && (await X(`X.formula('Summary!D2')`)) === '=B2/Sales!$F$27', 'delete row: references shrink back');
  await X(`X.sheet('Sales')`);
  await setF('N1', '=D2'); await X(`X.select('D2')`); await X(`X.cmd.deleteRows()`);
  R.check((await v('N1')) === '#REF!' && /#REF!/.test(await f('N1')), 'deleting a referenced cell gives #REF!', await f('N1'));
  await key('z', MOD);
  R.check((await f('N1')) === '=D2' && (await v('N1')) === 40, 'undo restores the row and the reference', `${await f('N1')} ${await v('N1')}`);
  await X(`X.select('E1')`); await X(`X.cmd.insertCols('left')`);
  R.check((await f('G3')) === '=D3*F3' && (await f('O1')) === '=D2', 'insert column: references shift right', `${await f('G3')} ${await f('O1')}`);
  await X(`X.select('E1')`); await X(`X.cmd.deleteCols()`);
  R.check((await f('F3')) === '=D3*E3' && (await f('F27')) === '=SUM(F2:F25)', 'delete column: references shift back');

  /* ---------------- fill */
  await setF('P2', '1'); await setF('P3', '2');
  await X(`X.select('P2', 'P6')`);
  const s0 = await X(`X.hist.i`);
  await X(`(() => { const s = { r0: 1, r1: 2, c0: 15, c1: 15 }; return true; })()`);
  await X(`X.select('Q2')`); await setF('Q2', '=P2*10');
  await X(`X.select('Q2', 'Q6')`); await key('d', MOD);
  R.check((await f('Q6')) === '=P6*10', 'Ctrl+D fills a formula down and moves its references', await f('Q6'));
  // fill handle: drag from the corner of P2:P3 down to P6 continues the series
  await X(`X.select('P2', 'P3')`);
  const pP3 = await cellXY('P3'); const pP6 = await cellXY('P6');
  const hx = await X(`(() => { const sc = X.ui.scroll, r = sc.getBoundingClientRect(); const p = X.cellCenter('P3'); return p; })()`);
  void hx;
  const edge = await X(`(() => { const sc = X.ui.scroll; const rr = sc.getBoundingClientRect(); const g = X.geom(); const b = X.cellCenter('P3'); return { x: b.x, y: b.y + g.RH / 2 }; })()`);
  const colRight = await X(`(() => { const S = X.S; const sh = X.book.sheets[0]; const w = (sh.colW[15] || 100); const c = X.cellCenter('P3'); return c.x - Math.min(w, 60) / 2 + w; })()`);
  await drag(colRight, edge.y, pP6.x, pP6.y + 2, 10);
  R.check((await v('P6')) === 5 && (await v('P4')) === 3, 'fill handle drag continues a number series', `${await v('P4')} ${await v('P6')}`);
  void pP3; void s0;

  /* ---------------- clipboard */
  await X(`X.select('B2', 'C3')`);
  const copied = await X(`(() => { const dt = new DataTransfer(); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); return { t: dt.getData('text/plain'), h: dt.getData('text/html') }; })()`);
  R.check(copied.t.split('\n').length === 2 && copied.t.split('\n')[0].split('\t').length === 2 && /<table>/.test(copied.h), 'copy puts TSV and an HTML table on the clipboard', JSON.stringify(copied.t));
  const paste = (text, html) => X(`(() => { const dt = new DataTransfer(); if (${JSON.stringify(text)}) dt.setData('text/plain', ${JSON.stringify(text)}); if (${JSON.stringify(html || '')}) dt.setData('text/html', ${JSON.stringify(html || '')}); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await X(`X.select('S1')`);
  await paste('Name\tNote\tAmount\r\n"Smith, J"\t"said ""hi""\nthen left"\t1,234.50\r\nÅsa 😀\t=1+1\t12%\r\n');
  R.check((await v('S2')) === 'Smith, J' && (await v('T2')) === 'said "hi"\nthen left' && (await v('U2')) === 1234.5 && (await v('S3')) === 'Åsa 😀' && (await v('T3')) === 2 && near(await v('U3'), 0.12), 'paste TSV from Excel: quotes, newlines, numbers, percents, unicode, formulas', JSON.stringify([await v('T2'), await v('U2'), await v('U3')]));
  await X(`X.select('S6')`);
  await paste('a\tb', '<meta charset="utf-8"><table><tr><td><b>x &amp; y</b></td><td>3.5</td></tr><tr><td colspan="2">wide</td><td><img src=x onerror="window.__pwned=3">safe</td></tr><script>window.__pwned=4</script></table>');
  R.check((await v('S6')) === 'x & y' && (await v('T6')) === 3.5 && (await v('S7')) === 'wide' && (await v('U7')) === 'safe' && (await X(`window.__pwned === undefined`)), 'paste an HTML table (Google Sheets / Numbers): text, colspan kept, nothing runs');
  // formatted HTML brings its look: <b> is bold and colspan becomes a merged cell (sheet-editor-format checks the rest)
  R.check(((await X(`X.style('S6')`)) || {}).b === 1 && (await X(`X.S.cur.merges.some((m) => m.r0 === 6 && m.c0 === 18 && m.r1 === 6 && m.c1 === 19)`)), 'the HTML paste keeps bold and turns colspan into a merged cell', JSON.stringify(await X(`X.S.cur.merges`)));
  await X(`X.undo()`); // the merge would cross the rows the sort below works on
  // internal copy of a formula moves its references
  await X(`X.select('F2')`);
  await X(`(() => { const dt = new DataTransfer(); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); window.__cb = dt.getData('text/plain'); return true; })()`);
  await X(`X.select('W5')`);
  await X(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', window.__cb); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  R.check((await f('W5')) === '=U5*V5', 'copy and paste of a formula adjusts relative references', await f('W5'));
  // cut and paste moves
  await setF('Y1', 'move me');
  await X(`X.select('Y1')`);
  await X(`(() => { const dt = new DataTransfer(); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true })); window.__cb = dt.getData('text/plain'); return true; })()`);
  await X(`X.select('Y3')`);
  await X(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', window.__cb); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  R.check((await v('Y1')) === null && (await v('Y3')) === 'move me', 'cut and paste moves the cell');
  // cut and paste takes references along
  await setF('Z1', '10'); await setF('Z2', '=Z1*2'); await setF('Z3', '=SUM(Z1:Z1)');
  await X(`X.select('Z1')`);
  await X(`(() => { const dt = new DataTransfer(); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true })); window.__cb = dt.getData('text/plain'); return true; })()`);
  await X(`X.select('AA6')`);
  await X(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', window.__cb); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  R.check((await f('Z2')) === '=AA6*2' && (await v('Z2')) === 20 && (await f('Z3')) === '=SUM(AA6:AA6)', 'cut and paste: formulas that point at the moved cell follow it', `${await f('Z2')} ${await v('Z2')}`);
  await key('z', MOD);
  R.check((await f('Z2')) === '=Z1*2' && (await v('Z1')) === 10 && (await v('AA6')) === null && (await v('Z2')) === 20, 'undo puts the cell and the references back', `${await f('Z2')} ${await v('Z1')}`);

  /* ---------------- sort */
  await X(`X.sheet('Sales')`);
  const before = await X(`(() => { const out = []; for (let r = 2; r <= 25; r++) out.push([X.value('C' + r), X.value('D' + r), X.value('F' + r)]); return out; })()`);
  await X(`X.select('D1')`);
  await X(`X.sortBy(3, false, true)`);
  const after = await X(`(() => { const out = []; for (let r = 2; r <= 25; r++) out.push([X.value('C' + r), X.value('D' + r), X.value('F' + r), X.formula('F' + r)]); return out; })()`);
  const desc = after.every((x, i) => i === 0 || after[i - 1][1] >= x[1]);
  R.check(desc && (await v('A1')) === 'Date', 'sort Z to A by Units keeps the header row', after.slice(0, 3).map((x) => x[1]).join());
  R.check(after.every((x, i) => x[3] === `=D${i + 2}*E${i + 2}`) && (await X(`(() => { for (let r = 2; r <= 25; r++) if (Math.abs(X.value('F' + r) - X.value('D' + r) * X.value('E' + r)) > 1e-9) return false; return true; })()`)), 'sorted rows keep their own-row formulas');
  R.check((await f('F27')) === '=SUM(F2:F25)' && (await v('C27')) === 'Total', 'rows under a blank row (totals) are not sorted');
  R.check(near(await v('F27'), before.reduce((s, x) => s + x[2], 0)), 'totals are unchanged by sorting');
  await key('z', MOD);
  R.check(JSON.stringify(await X(`(() => { const out = []; for (let r = 2; r <= 25; r++) out.push([X.value('C' + r), X.value('D' + r), X.value('F' + r)]); return out; })()`)) === JSON.stringify(before), 'undo restores the order');

  /* ---------------- filter */
  await X(`X.cmd.toggleFilter()`);
  await X(`X.filter(1, ['South', 'East', 'West'])`);
  const shown = await X(`(() => { const sh = X.S.cur; return { n: sh.view ? sh.view.length : -1, vals: [...sh.view].slice(1, 30).filter(r => r <= 24).map(r => sh.get(r, 1)) }; })()`);
  R.check(shown.vals.length === 6 && shown.vals.every((x) => x === 'North'), 'filter by values shows only the chosen rows', JSON.stringify(shown));
  R.check(await X(`(() => { X.redrawNow(); return true; })()`), 'filtered grid draws');
  // clear with the filtered rows: Delete on a filtered range leaves hidden rows alone
  await X(`X.filter(1, null)`);
  R.check((await X(`X.S.cur.view ? X.S.cur.view.length : 1e9`)) > 24, 'clearing the column filter shows all rows');
  await X(`X.cmd.toggleFilter()`);
  R.check(await X(`!X.S.cur.filter && !X.S.cur.view`), 'filter removed');

  /* ---------------- find and replace */
  await X(`X.select('A1')`);
  await key('h', MOD);
  R.check(await X(`!!X.S.find && !!document.querySelector('.ed-sheet-find')`), 'Cmd+H opens find and replace');
  const fin = await X(`(() => { const [a, b] = document.querySelectorAll('.ed-sheet-find-in'); a.value = 'Lamp'; a.dispatchEvent(new Event('input')); b.value = 'Desk lamp'; b.dispatchEvent(new Event('input')); return true; })()`);
  void fin;
  await sleep(300);
  const nLamp = await X(`(() => { let n = 0; for (let r = 2; r <= 25; r++) if (X.value('C' + r) === 'Lamp') n++; return n; })()`);
  R.check((await X(`document.querySelector('.ed-sheet-find-count').textContent`)).includes(String(nLamp)), 'find counts matches', await X(`document.querySelector('.ed-sheet-find-count').textContent`));
  await X(`[...document.querySelectorAll('.ed-sheet-find button')].find(b => b.textContent === 'Replace all').click()`);
  await sleep(100);
  const nDesk = await X(`(() => { let n = 0; for (let r = 2; r <= 25; r++) if (X.value('C' + r) === 'Desk lamp') n++; return n; })()`);
  R.check(nLamp > 0 && nDesk === nLamp, 'replace all', `${nLamp} → ${nDesk}`);
  R.check((await X(`X.value('Summary!B8')`)) === '#N/A', 'a lookup that no longer matches shows #N/A', String(await X(`X.value('Summary!B8')`)));
  await X(`X.sheet('Sales')`);
  await key('z', MOD);
  R.check((await X(`X.value('Summary!B8')`)) === 24.99, 'undo of replace all restores the lookup');
  await X(`X.closeFind()`);

  /* ---------------- undo and redo */
  await X(`X.sheet('Sales')`);
  await X(`X.select('B30')`); await type('one'); await key('Enter'); await type('two'); await key('Enter');
  await key('z', MOD);
  R.check((await v('B31')) === null && (await v('B30')) === 'one', 'Cmd+Z undoes the last edit');
  await key('z', MOD | SHIFT);
  R.check((await v('B31')) === 'two', 'Shift+Cmd+Z redoes');
  await X(`X.select('B30', 'B31')`); await key('Delete');
  R.check((await v('B30')) === null && (await v('B31')) === null, 'Delete clears the selection');
  await key('z', MOD);
  R.check((await v('B30')) === 'one', 'undo the clear');
  await X(`X.select('B30')`); await key('b', MOD);
  R.check((await X(`!!(X.style('B30') || {}).b`)), 'Cmd+B makes bold');

  /* ---------------- selection keys */
  await X(`X.select('C5')`);
  await key('ArrowRight', SHIFT); await key('ArrowDown', SHIFT);
  R.check((await sel()).join() === '4,2,5,3', 'Shift+arrows extend the selection', (await sel()).join());
  await key('ArrowDown', MOD);
  R.check((await sel())[0] === 24 || (await sel())[0] === 25, 'Cmd+Down jumps to the edge of the data', (await sel()).join());
  await key('Home', MOD);
  R.check((await sel()).join() === '0,0,0,0', 'Cmd+Home goes to A1');
  await key('a', MOD);
  R.check(await X(`X.S.er >= 1048575 && X.S.ec >= 16383`), 'Cmd+A selects all');
  const pB = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); return { x: r.left + X.geom().RW + 150, y: r.top + 8 }; })()`);
  await click(pB.x, pB.y);
  R.check(await X(`X.S.ac === 1 && X.S.er >= 1048575`), 'click a column letter selects the column');
  const pR = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); return { x: r.left + 10, y: r.top + X.geom().HH + X.geom().RH * 4 + 5 }; })()`);
  await click(pR.x, pR.y);
  R.check(await X(`X.S.ar === 4 && X.S.ec >= 16383`), 'click a row number selects the row', (await sel()).join());
  await X(`X.select('B3')`); const p1 = await cellXY('B3'); const p2 = await cellXY('D6');
  await drag(p1.x, p1.y, p2.x, p2.y);
  R.check((await sel()).join() === '2,1,5,3', 'drag selects a range', (await sel()).join());
  await click(p1.x, p1.y); await click(p2.x, p2.y, { mods: SHIFT });
  R.check((await sel()).join() === '2,1,5,3', 'Shift+click extends', (await sel()).join());
  // column resize by drag on the header edge
  const w0 = await X(`X.S.cur.colW[1] || 100`);
  const edgeX = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); const c = X.cellCenter('B1'); const w = X.S.cur.colW[1] || 100; return { x: c.x - Math.min(w, 60) / 2 + w - 1, y: r.top + 10 }; })()`);
  await drag(edgeX.x, edgeX.y, edgeX.x + 60, edgeX.y, 6);
  R.check((await X(`X.S.cur.colW[1]`)) === w0 + 60, 'drag a column edge to resize', `${w0} → ${await X(`X.S.cur.colW[1]`)}`);
  await key('z', MOD);
  R.check((await X(`X.S.cur.colW[1] || 100`)) === w0, 'undo the resize');

  /* ---------------- sheets */
  await X(`X.cmd.addSheet()`);
  R.check((await X(`X.book.sheets.length`)) === 3 && (await X(`X.S.cur.name`)) === 'Sheet3', 'add a sheet');
  await X(`X.cmd.renameSheet(X.S.cur, 'My data')`);
  R.check((await X(`X.S.cur.name`)) === 'My data', 'rename a sheet');
  await setF('A1', "=Sales!D27*2");
  R.check((await X(`X.value("'My data'!A1")`)) === 2 * (await X(`X.value('Sales!D27')`)), 'formula on the new sheet reads another sheet');
  await X(`X.cmd.renameSheet(X.book.sheets[0], 'Orders 2026')`);
  R.check((await X(`X.formula("'My data'!A1")`)) === "='Orders 2026'!D27*2" && (await X(`X.formula('Summary!B2')`)).startsWith("=SUMIF('Orders 2026'!B2:B25"), 'renaming a sheet rewrites formulas that name it', await X(`X.formula("'My data'!A1")`));
  await X(`X.cmd.moveSheet(X.book.sheetByName('My data'), 0)`);
  R.check((await X(`X.book.sheets.map(s => s.name).join()`)) === 'My data,Orders 2026,Summary', 'reorder sheets');
  await X(`X.cmd.deleteSheet(X.book.sheetByName('Orders 2026'))`);
  R.check((await X(`X.value("'My data'!A1")`)) === '#REF!', 'deleting a sheet turns references to it into #REF!');
  await key('z', MOD);
  R.check((await X(`X.book.sheets.length`)) === 3 && (await X(`X.value("'My data'!A1")`)) === 2 * (await X(`X.value("'Orders 2026'!D27")`)), 'undo brings the sheet and its values back');
  const tabs = await X(`[...document.querySelectorAll('.ed-sheet-tab')].map(t => t.textContent).join()`);
  R.check(tabs === 'My data,Orders 2026,Summary', 'tabs show the sheets', tabs);
  await X(`document.querySelectorAll('.ed-sheet-tab')[2].click()`);
  R.check((await X(`X.S.cur.name`)) === 'Summary', 'click a tab to switch');
  // point at another sheet while typing a formula
  await X(`X.sheet('My data')`); await X(`X.select('B1')`);
  await type('=SUM(');
  const tabXY = await X(`(() => { const t = [...document.querySelectorAll('.ed-sheet-tab')].find((x) => x.textContent === 'Summary'); const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(tabXY.x, tabXY.y);
  R.check((await X(`X.S.cur.name`)) === 'Summary' && (await X(`!!X.S.editing && X.ui.fbar.value === '=SUM('`)), 'while typing a formula, a sheet tab opens that sheet and keeps the entry');
  const pB2 = await cellXY('Summary!B2'); const pB5 = await cellXY('Summary!B5');
  await drag(pB2.x, pB2.y, pB5.x, pB5.y, 4);
  await type(')'); await key('Enter');
  R.check((await X(`X.formula("'My data'!B1")`)) === '=SUM(Summary!B2:B5)' && (await X(`X.S.cur.name`)) === 'My data' && near(await X(`X.value("'My data'!B1")`), await X(`X.value('Summary!B2') + X.value('Summary!B3') + X.value('Summary!B4') + X.value('Summary!B5')`)), 'dragging over cells on another sheet puts Sheet!A1:B2 in the formula, Enter returns', await X(`X.formula("'My data'!B1")`));

  /* ---------------- export, checked by the engine */
  await X(`X.sheet('Orders 2026')`);
  const xlsx = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const back = await X.engineDecode(u, 'xlsx'); const det = await C.readXlsxDetails(u, 1e7); return { size: b.size, names: back.map(s => s.name), d2: back.find(s => s.name === 'Orders 2026').rows[1][3], f: det.find(d => d.name === 'Orders 2026').fx.find(x => x[0] === 1 && x[1] === 5), sumF: det.find(d => d.name === 'Summary').fx.find(x => x[0] === 1 && x[1] === 1) }; })()`);
  R.check(xlsx.names.join() === 'My data,Orders 2026,Summary' && Number(xlsx.d2) === 40, 'XLSX export: the engine reads every sheet and value back', JSON.stringify(xlsx).slice(0, 200));
  R.check(xlsx.f && xlsx.f[2] === '=D2*E2' && xlsx.sumF && /SUMIF\('Orders 2026'!B2:B25/.test(xlsx.sumF[2]), 'XLSX export keeps formulas', JSON.stringify([xlsx.f, xlsx.sumF]));
  const ods = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const back = await X.engineDecode(u, 'ods'); const z = C.openZip(u); const ct = new TextDecoder().decode(await z.read('content.xml')); return { names: back.map(s => s.name), d2: back.find(s => s.name === 'Orders 2026').rows[1][3], f: /table:formula="of:=\\[\\.D2\\]\\*\\[\\.E2\\]"/.test(ct), mime: new TextDecoder().decode((await z.read('mimetype'))) }; })()`);
  R.check(ods.names.join() === 'My data,Orders 2026,Summary' && Number(ods.d2) === 40 && ods.mime === 'application/vnd.oasis.opendocument.spreadsheet', 'ODS export: the engine reads every sheet back', JSON.stringify(ods));
  R.check(ods.f, 'ODS export keeps formulas (OpenFormula)');
  const json = await XA(`(async () => { const b = await X.exportBlob('json', { header: true, allSheets: true }); return JSON.parse(await b.text()); })()`);
  R.check(json && Array.isArray(json['Orders 2026']) && json['Orders 2026'][0].Units === 40 && json['Orders 2026'][0].Region !== undefined, 'JSON export: objects keyed by the header, one array per sheet', JSON.stringify(json['Orders 2026'] && json['Orders 2026'][0]));
  const jsonEng = await XA(`(async () => { const b = await X.exportBlob('json', { header: true, allSheets: false }); const u = new Uint8Array(await b.arrayBuffer()); const B = window.OXI_WASM_BRIDGE; const { client } = await B.getClient(); const m = B.pickModule(await B.loadManifest(), { tools: ['data.decode.json'] }); const res = await client.run({ pipeline: { steps: [{ tool: 'data.decode.json' }, { tool: 'data.encode.json' }] } }, [{ name: 'a.json', data: u.buffer }], { module: m.name }).result; return res.outputs && res.outputs[0] ? JSON.parse(new TextDecoder().decode(new Uint8Array(res.outputs[0].data))).length : -1; })()`);
  R.check(jsonEng >= 24, 'JSON export decodes with the engine', String(jsonEng));
  // CSV: quoting and the formula-injection guard
  await X(`X.cmd.addSheet()`);
  await X(`(() => { X.setCell('A1', 'name'); X.setCell('B1', 'note'); X.setCell('A2', "'=HYPERLINK(\\"http://x\\")"); X.setCell('B2', 'a, b'); X.setCell('A3', 'say "hi"'); X.setCell('B3', 'two\\nlines'); X.setCell('A4', 'Zoë ✓ 日本'); X.setCell('B4', '-5'); X.setCell('A5', "'+cmd"); X.setCell('B5', "'@SUM(1)"); return true; })()`);
  const csv = await XA(`(async () => { const b = await X.exportBlob('csv', { guard: true, bom: false }); return await b.text(); })()`);
  R.check(csv.includes(`"'=HYPERLINK(""http://x"")"`) && csv.includes('"a, b"') && csv.includes('"say ""hi"""') && csv.includes('"two\nlines"') && csv.includes('Zoë ✓ 日本') && csv.includes("'+cmd") && csv.includes("'@SUM(1)"), 'CSV quotes commas, quotes and newlines, keeps unicode, guards = + @', JSON.stringify(csv));
  R.check(/,-5\r?\n/.test(csv), 'CSV: a real negative number is not guarded', JSON.stringify(csv));
  const csvRaw = await XA(`(async () => (await (await X.exportBlob('csv', { guard: false, bom: false })).text()))()`);
  R.check(csvRaw.includes('"=HYPERLINK(""http://x"")"') && !csvRaw.includes("'+cmd"), 'CSV with the guard off writes the raw text');
  const csvBom = await XA(`(async () => { const u = new Uint8Array(await (await X.exportBlob('csv', { guard: true, bom: true })).arrayBuffer()); return [u[0], u[1], u[2]]; })()`);
  R.check(csvBom.join() === '239,187,191', 'CSV byte-order mark for Excel');
  const csvBack = await XA(`(async () => { const b = await X.exportBlob('csv', { guard: false, bom: false }); const back = await X.engineDecode(new Uint8Array(await b.arrayBuffer()), 'csv'); return back[0].rows; })()`);
  R.check(csvBack[2][1] === 'two\nlines' && csvBack[2][0] === 'say "hi"' && csvBack[3][0] === 'Zoë ✓ 日本' && csvBack[1][1] === 'a, b', 'CSV decodes with the engine to the same cells', JSON.stringify(csvBack).slice(0, 200));
  const tsv = await XA(`(async () => (await (await X.exportBlob('tsv', {})).text()))()`);
  R.check(tsv.split(/\r?\n/)[0] === 'name\tnote', 'TSV export');
  const pdf = await XA(`(async () => { try { const b = await X.exportBlob('pdf'); const u = new Uint8Array(await b.slice(0, 5).arrayBuffer()); return { size: b.size, head: String.fromCharCode(...u) }; } catch (e) { return { err: String(e.message || e) }; } })()`);
  R.check(pdf.head === '%PDF-' && pdf.size > 1000, 'PDF export through the engine', JSON.stringify(pdf));
  // export dialog
  await key('e', MOD);
  const dlg = await X(`(() => { const d = document.querySelector('dialog.ed-sheet-dlg--export[open]'); return d ? { fmts: [...d.querySelectorAll('.ed-sheet-fmt')].map(b => b.dataset.id).join(), note: d.querySelector('.ed-sheet-fmtnote').textContent } : null; })()`);
  R.check(dlg && dlg.fmts === 'xlsx,ods,csv,tsv,json,pdf', 'Cmd+E opens the export dialog with six formats', JSON.stringify(dlg));
  await X(`document.querySelector('dialog[open] .ed-sheet-fmt[data-id="csv"]').click()`);
  R.check(await X(`/formula injection/i.test(document.querySelector('dialog[open]').textContent) && /values/.test(document.querySelector('dialog[open] .ed-sheet-fmtnote').textContent)`), 'CSV option: injection guard, and the note says values only');
  await X(`localStorage.setItem('oxi-sheet-export', 'xlsx')`);
  await key('Escape');
  R.check(await X(`!document.querySelector('dialog[open]') && !!document.querySelector('.sx-editor-mount .ed-sheet')`), 'Esc closes the dialog, not the editor');

  /* ---------------- session restore */
  await X(`X.sheet('Summary')`);
  await X(`X.select('B3')`);
  const snap = await X(`({ names: X.book.sheets.map(s => s.name).join(), f: X.formula('Summary!B2'), v: X.value('Summary!B2'), bold: !!(X.style("'Orders 2026'!B30") || {}).b, w: X.book.sheets[1].colW[0], fr: X.book.sheets[1].freeze })`);
  await XA(`X.saveNow()`);
  await sleep(300);
  const t2 = await openSheet({ b: t.b, fresh: false });
  await t2.waitFor(`X.book.sheets.length === 4`, 8000, 'restored sheets');
  const snap2 = await t2.X(`({ names: X.book.sheets.map(s => s.name).join(), f: X.formula('Summary!B2'), v: X.value('Summary!B2'), bold: !!(X.style("'Orders 2026'!B30") || {}).b, w: X.book.sheets[1].colW[0], fr: X.book.sheets[1].freeze })`);
  R.check(JSON.stringify(snap) === JSON.stringify(snap2), 'reload restores sheets, formulas, values, bold, widths and freeze', JSON.stringify(snap2));
  R.check((await t2.X(`X.S.cur.name`)) === 'Summary' && (await t2.X(`[X.S.ar, X.S.ac].join()`)) === '2,1', 'reload restores the active sheet and cell');

  /* ---------------- New asks about unexported changes, then puts the workbook under Recent */
  await t2.X(`document.querySelector('.ed-sheet-newbtn').click()`);
  R.check(await t2.X(`!!document.querySelector('dialog[open]') && /haven’t exported/.test(document.querySelector('dialog[open]').textContent)`), 'New asks in a dialog (no window.confirm)');
  await t2.X(`document.querySelector('.ed-fr-dlg [data-id=go]').click()`);
  await t2.waitFor(`document.querySelector('.ed-sheet').dataset.empty === 'true'`, 4000, 'empty after New');
  const left = await t2.b.ev(`new Promise((res) => { const r = indexedDB.open('oxibench-sheet-editor'); r.onsuccess = () => { const db = r.result; const tx = db.transaction('kv'); const q = tx.objectStore('kv').count(); q.onsuccess = () => res(q.result); q.onerror = () => res(-1); }; r.onerror = () => res(-2); })`);
  R.check(left > 0 && await t2.X(`document.querySelectorAll('.ed-fr-ritem').length === 1`), 'New keeps the workbook under Recent', String(left));

  /* ---------------- Esc: collapse the selection, then leave */
  await t2.X(`X.newBlank()`);
  await t2.X(`X.select('A1', 'C3')`);
  await t2.key('Escape');
  R.check((await t2.X(`[X.S.ar, X.S.ac, X.S.er, X.S.ec].join()`)) === '0,0,0,0' && (await t2.X(`!!document.querySelector('.sx-editor-mount .ed-sheet')`)), 'Esc collapses a range first');
  await t2.key('Escape');
  await sleep(500);
  R.check(await t2.b.ev(`!document.querySelector('.sx-editor-mount .ed-sheet') || !location.hash.includes('sheet-editor')`), 'second Esc leaves the editor');

  const errs = t.errors.filter((e) => !/Failed to load resource.*favicon/.test(e));
  R.check(errs.length === 0, 'no console errors', errs.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String(e && e.stack || e));
  console.log(t.errors.slice(0, 10).join('\n'));
} finally {
  t.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
