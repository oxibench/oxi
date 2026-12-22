// Document editor, tables beyond rows and columns: choose a block of cells by dragging or Shift+click, merge it,
// merge with the next cell, split a merged cell, colour cells, clear chosen cells, and drag column edges to set
// widths (kept in <colgroup>, and kept in step when columns are added or deleted). Then DOCX (gridSpan, vMerge,
// shading, grid widths), ODT and HTML exports, the DOCX read back, session restore, and the same on a phone.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-tables.mjs
import fs from 'node:fs';
import path from 'node:path';
import { openEditor, reporter, H, MOD, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';
import { unzip } from './doc-editor-fixtures.mjs';

const t = reporter('doc-editor tables');
const b = await openEditor({ width: 1400, height: 900 });
const ev = (x) => b.ev(x);
const html = () => ev('T.html()');

async function exportVia(fmt, ext) {
  await b.key('e', MOD);
  await b.until(`document.querySelector('dialog.ed-doc-dlg--export[open] .ed-doc-fmt')`, 5000, 'export dialog');
  await ev(`document.querySelector('.ed-doc-fmt[data-fmt="${fmt}"]').click()`);
  const note = await ev(`document.querySelector('dialog[open] .ed-doc-note').innerText`);
  const name = await ev(`document.querySelector('dialog[open] .ed-doc-namerow input').value`);
  for (const f of fs.readdirSync(b.downloadDir)) fs.rmSync(path.join(b.downloadDir, f), { force: true });
  await ev(`T.dialogButton('Export and download').click()`);
  await b.until(`document.querySelector('dialog[open] .ed-doc-done') || document.querySelector('dialog[open] .ed-doc-errbox')`, 180000, 'export ' + fmt);
  const err = await ev(`(document.querySelector('dialog[open] .ed-doc-errbox') || {}).textContent || ''`);
  const file = path.join(b.downloadDir, `${name}.${ext}`);
  const t0 = Date.now();
  while (!err && !fs.existsSync(file) && Date.now() - t0 < 15000) await sleep(100);
  await sleep(150);
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  await ev(`[...document.querySelectorAll('dialog[open] button')].find(x => x.textContent.trim() === 'Close').click()`);
  await b.until(`!document.querySelector('dialog[open]')`, 3000);
  return { bytes, note, err };
}
const readBack = (bytes, ext, fmt) => ev(`T.toHtml(${JSON.stringify(bytes.toString('base64'))}, '${ext}', '${fmt}')`);
const parse = (src, fn) => ev(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(src)}, 'text/html'); return (${fn})(d); })()`);
/** The centre of cell (r, c) of the first table, in the window. */
const cellXY = (r, c, ti = 0) => ev(`(() => { const x = T.ed().querySelectorAll('table')[${ti}].rows[${r}].cells[${c}].getBoundingClientRect(); return { x: x.left + x.width / 2, y: x.top + x.height / 2, w: x.width }; })()`);
const caretIn = (r, c, ti = 0) => ev(`(() => { const cell = T.ed().querySelectorAll('table')[${ti}].rows[${r}].cells[${c}]; T.ed().focus(); const g = getSelection(); const rg = document.createRange(); rg.selectNodeContents(cell); rg.collapse(false); g.removeAllRanges(); g.addRange(rg); return true; })()`);
const tableMenu = async (label) => {
  await b.clickSel('.ed-doc-tb[data-cmd="tableops"]');
  await b.until(`T.pop()`, 3000, 'table menu');
  const has = await ev(`Boolean(T.popButton(${JSON.stringify(label)}))`);
  if (!has) { const items = await ev(`[...T.pop().querySelectorAll('button')].map(x => x.textContent.trim()).join(' | ')`); await b.key('Escape'); throw new Error(`no "${label}" in the table menu: ${items}`); }
  await ev(`T.popButton(${JSON.stringify(label)}).click()`);
  await sleep(120);
};
const menuItems = async () => { await b.clickSel('.ed-doc-tb[data-cmd="tableops"]'); await b.until(`T.pop()`, 3000, 'table menu'); const r = await ev(`[...T.pop().querySelectorAll('button')].map(x => x.textContent.trim())`); await b.key('Escape'); await sleep(60); return r; };
const shape = () => ev(`(() => { const tb = T.ed().querySelector('table'); return [...tb.rows].map((r) => [...r.cells].map((c) => (c.colSpan > 1 ? 'c' + c.colSpan : '') + (c.rowSpan > 1 ? 'r' + c.rowSpan : '') + (c.textContent || '·')).join(',')).join(' / '); })()`);

try {
  await ev(PAGE_HELPERS);
  await ev(`[...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/blank/i.test(x.textContent)).click()`);
  await b.until(`${H}.state.open`);
  await b.typeKeys('Stock list');
  await b.clickSel('.ed-doc-tb[data-cmd="table"]');
  await b.until(`document.querySelector('.ed-doc-gridcell')`, 3000, 'table picker');
  await b.clickSel('.ed-doc-gridcell[data-r="3"][data-c="3"]');
  await sleep(100);
  for (const [i, w] of ['Item', 'Qty', 'Note', 'Pens', '12', 'blue', 'Ink', '3', 'black'].entries()) { if (i) await b.key('Tab'); await b.typeKeys(w); }
  await sleep(200);
  t.ok('a 3 × 3 table to work on', (await shape()) === 'Item,Qty,Note / Pens,12,blue / Ink,3,black', await shape());

  /* ---------------------------------------------------------------- choose cells by dragging */
  let a = await cellXY(1, 0), z = await cellXY(2, 1);
  await b.drag(a.x, a.y, z.x, z.y, 12);
  await sleep(150);
  t.ok('dragging from one cell into another chooses the block between them', await ev(`T.ed().querySelectorAll('.is-csel').length === 4 && T.ed().classList.contains('is-csel-on')`), await ev(`T.ed().querySelectorAll('.is-csel').length`));
  const items = await menuItems();
  t.ok('the table menu offers to merge the 4 chosen cells and to colour them', items.includes('Merge 4 cells') && items.includes('Colour of 4 cells…'), items);
  await tableMenu('Merge 4 cells');
  t.ok('merging makes one cell 2 wide and 2 high, with all the words in it', (await shape()) === 'Item,Qty,Note / c2r2Pens12Ink3,blue / black', await shape());
  t.ok('the merged words are on their own lines', /<td colspan="2" rowspan="2">Pens<br>12<br>Ink<br>3<\/td>/.test(await html()), await html());
  t.ok('the highlight is gone after the merge, and never reaches the document', await ev(`!T.ed().querySelector('.is-csel') && !T.ed().classList.contains('is-csel-on')`) && !/is-csel/.test(await html()));
  await b.key('z', MOD); await sleep(120);
  t.ok('undo brings the 9 cells back, without any highlight', (await shape()) === 'Item,Qty,Note / Pens,12,blue / Ink,3,black' && !(await ev(`T.ed().innerHTML`)).includes('is-csel'), await shape());
  await b.key('z', MOD | 8); await sleep(120);
  t.ok('redo merges again', (await shape()) === 'Item,Qty,Note / c2r2Pens12Ink3,blue / black', await shape());

  /* ---------------------------------------------------------------- split */
  await caretIn(1, 0);
  t.ok('a merged cell offers Split cell', (await menuItems()).includes('Split cell'));
  await tableMenu('Split cell');
  t.ok('Split cell gives back the grid, the words staying in the first cell', (await shape()) === 'Item,Qty,Note / Pens12Ink3,·,blue / ·,·,black', await shape());

  /* ---------------------------------------------------------------- merge with the next cell, header cells */
  await caretIn(0, 1);
  await tableMenu('Merge with the cell on the right');
  t.ok('Merge with the cell on the right joins two header cells', (await shape()).startsWith('Item,c2QtyNote /') && /<th colspan="2">Qty<br>Note<\/th>/.test(await html()), await shape());
  await b.key('z', MOD); await sleep(100);
  await caretIn(1, 2);
  await tableMenu('Merge with the cell below');
  t.ok('Merge with the cell below joins down a column', (await shape()) === 'Item,Qty,Note / Pens12Ink3,·,r2blueblack / ·,·', await shape());
  await b.key('z', MOD); await sleep(100);
  // header and body together: refused
  await caretIn(0, 0);
  a = await cellXY(1, 0);
  await b.click(a.x, a.y, { modifiers: 8 });
  await sleep(120);
  t.ok('Shift+click chooses from the caret\'s cell to the clicked one', await ev(`T.ed().querySelectorAll('.is-csel').length === 2`));
  const before = await shape();
  await tableMenu('Merge 2 cells');
  t.ok('a header cell and a body cell are not merged together', (await shape()) === before, await shape());

  /* ---------------------------------------------------------------- whole rows: a row left with no cells goes */
  a = await cellXY(1, 0); z = await cellXY(2, 2);
  await b.drag(a.x, a.y, z.x, z.y, 12);
  await sleep(120);
  await tableMenu('Merge 6 cells');
  t.ok('merging two whole rows leaves one row, not a row of nothing', (await shape()) === 'Item,Qty,Note / c3Pens12Ink3blueblack' && !/rowspan/.test(await html()), await shape());
  await b.key('z', MOD); await sleep(120);

  /* ---------------------------------------------------------------- colour and clear */
  a = await cellXY(1, 1); z = await cellXY(2, 2);
  await b.drag(a.x, a.y, z.x, z.y, 10);
  await sleep(120);
  await tableMenu('Colour of 4 cells…');
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-sw[data-color="#fff2cc"]')`, 3000, 'cell colours');
  await ev(`document.querySelector('.ed-doc-pop .ed-doc-sw[data-color="#fff2cc"]').click()`);
  await sleep(120);
  t.ok('a cell colour fills the 4 chosen cells', await ev(`[...T.ed().querySelector('table').rows].slice(1).every((r) => [...r.cells].slice(1).every((c) => c.style.backgroundColor === 'rgb(255, 242, 204)')) && T.ed().querySelector('table').rows[1].cells[0].style.backgroundColor === ''`), await html());
  await caretIn(2, 0);
  await tableMenu('Cell colour…');
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-sw[data-color="#cfe2f3"]')`, 3000, 'cell colours 2');
  await ev(`document.querySelector('.ed-doc-pop .ed-doc-sw[data-color="#cfe2f3"]').click()`);
  await sleep(100);
  t.ok('with no cells chosen, the colour goes to the caret\'s cell', await ev(`T.ed().querySelector('table').rows[2].cells[0].style.backgroundColor === 'rgb(207, 226, 243)'`));
  a = await cellXY(1, 1); z = await cellXY(1, 2);
  await b.drag(a.x, a.y, z.x, z.y, 8);
  await sleep(100);
  await b.key('Delete');
  await sleep(120);
  t.ok('Delete empties the chosen cells and keeps their colour', (await shape()) === 'Item,Qty,Note / Pens12Ink3,·,· / ·,·,black' && await ev(`T.ed().querySelector('table').rows[1].cells[1].style.backgroundColor === 'rgb(255, 242, 204)'`), await shape());
  await b.key('z', MOD); await sleep(120);
  t.ok('undo puts the words back', (await shape()) === 'Item,Qty,Note / Pens12Ink3,·,blue / ·,·,black', await shape());

  /* ---------------------------------------------------------------- column widths */
  await caretIn(1, 0);
  await sleep(150);
  t.ok('a table with the caret gets one width handle per column', await ev(`document.querySelectorAll('.ed-doc-collayer .ed-doc-colres').length === 3`), await ev(`document.querySelectorAll('.ed-doc-colres').length`));
  const w0 = await cellXY(1, 0), w1 = await cellXY(1, 1);
  const hd = await b.center('.ed-doc-colres[data-col="0"]');
  await b.drag(hd.x, hd.y, hd.x + 90, hd.y, 10);
  await sleep(150);
  const w0b = await cellXY(1, 0), w1b = await cellXY(1, 1);
  t.ok('dragging the first column\'s edge widens it and narrows the next one', Math.abs(w0b.w - w0.w - 90) < 4 && Math.abs(w1.w - w1b.w - 90) < 4, { w0, w0b, w1, w1b });
  const cols = await ev(`[...T.ed().querySelectorAll('table > colgroup > col')].map((c) => parseFloat(c.style.width))`);
  t.ok('the widths are kept in points in a <colgroup>', cols.length === 3 && Math.abs(cols[0] - w0b.w * 0.75) < 2, { cols, w: w0b.w });
  t.ok('the handle line follows the new edge', Math.abs((await b.center('.ed-doc-colres[data-col="0"]')).x - (w0b.x + w0b.w / 2)) < 3);
  await b.key('z', MOD); await sleep(120);
  t.ok('undo takes the widths away again', await ev(`!T.ed().querySelector('colgroup')`));
  await b.key('z', MOD | 8); await sleep(120);
  t.ok('redo brings them back', await ev(`T.ed().querySelectorAll('colgroup col').length === 3`));
  const sum = (xs) => xs.reduce((p, q) => p + q, 0);
  await caretIn(1, 1);
  await tableMenu('Insert column right');
  const cols4 = await ev(`[...T.ed().querySelectorAll('table > colgroup > col')].map((c) => parseFloat(c.style.width))`);
  t.ok('a new column shares the width of the one it was added next to', cols4.length === 4 && Math.abs(sum(cols4) - sum(cols)) < 1 && Math.abs(cols4[1] - cols4[2]) < 0.2, { cols, cols4 });
  await tableMenu('Delete column');
  t.ok('deleting a column drops its width', (await ev(`T.ed().querySelectorAll('table > colgroup > col').length`)) === 3);
  await caretIn(1, 0);
  t.ok('a table with set widths offers Even column widths', (await menuItems()).includes('Even column widths'));
  await sleep(100);
  const hd2 = await b.center('.ed-doc-colres[data-col="1"]');
  await b.mouse('mouseMoved', hd2.x, hd2.y);
  await b.click(hd2.x, hd2.y, { clickCount: 1 });
  await b.mouse('mousePressed', hd2.x, hd2.y, { clickCount: 2 }); await b.mouse('mouseReleased', hd2.x, hd2.y, { clickCount: 2 });
  await sleep(150);
  t.ok('double-clicking a handle evens the columns out', await ev(`!T.ed().querySelector('colgroup')`));
  await b.key('z', MOD); await sleep(120);
  // final state for the exports: widths, one merge across, one merge down, colours
  await caretIn(0, 1);
  await tableMenu('Merge with the cell on the right');
  await caretIn(1, 2);
  await tableMenu('Merge with the cell below');
  await sleep(200);
  const finalHtml = await html();
  t.ok('ready for export: widths, two merges and colours', /<colgroup>/.test(finalHtml) && /colspan="2"/.test(finalHtml) && /rowspan="2"/.test(finalHtml) && /background-color/.test(finalHtml), finalHtml);

  /* ---------------------------------------------------------------- exports */
  {
    const r = await exportVia('docx', 'docx');
    t.ok('DOCX: exported', r.bytes && !r.err, r.err);
    if (r.bytes) {
      const doc = (unzip(r.bytes)['word/document.xml'] || '').toString('utf8');
      t.ok('DOCX: the header merge is a gridSpan of 2', /<w:gridSpan w:val="2"\/>/.test(doc), doc.slice(doc.indexOf('<w:tbl>'), doc.indexOf('<w:tbl>') + 1500));
      t.ok('DOCX: the merge down is a vMerge pair', /<w:vMerge w:val="restart"\/>/.test(doc) && /<w:vMerge\/>/.test(doc));
      t.ok('DOCX: the cell colours are shading fills', /<w:shd [^>]*w:fill="FFF2CC"/i.test(doc) && /<w:shd [^>]*w:fill="CFE2F3"/i.test(doc));
      const grid = [...doc.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
      const pt = await ev(`[...T.ed().querySelectorAll('table > colgroup > col')].map((c) => parseFloat(c.style.width))`);
      t.ok('DOCX: the column widths are the ones set (twips = points × 20)', grid.length === 3 && grid.every((g, i) => Math.abs(g - pt[i] * 20) <= 20), { grid, pt });
      const back = await readBack(r.bytes, 'docx', 'docx');
      const s = await parse(back, `(d) => { const tb = d.querySelector('table'); return tb ? { cs: tb.querySelector('[colspan="2"]') ? 1 : 0, rs: tb.querySelector('[rowspan="2"]') ? 1 : 0, fill: [...tb.querySelectorAll('td,th')].some((c) => /fff2cc|255, 242, 204/i.test(c.getAttribute('style') || '') || /fff2cc/i.test(c.getAttribute('bgcolor') || '')), cols: tb.querySelectorAll('col').length } : null; }`);
      t.ok('DOCX read back keeps both merges, the colours and the widths', s && s.cs && s.rs && s.fill && s.cols === 3, s);
    }
  }
  {
    const r = await exportVia('odt', 'odt');
    t.ok('ODT: exported', r.bytes && !r.err, r.err);
    if (r.bytes) {
      const back = await readBack(r.bytes, 'odt', 'odt');
      const s = await parse(back, `(d) => { const tb = d.querySelector('table'); return tb ? { cs: Boolean(tb.querySelector('[colspan="2"]')), rs: Boolean(tb.querySelector('[rowspan="2"]')), text: tb.textContent.replace(/\\s+/g, ' ') } : null; }`);
      t.ok('ODT read back keeps both merges and the words', s && s.cs && s.rs && /Qty\s*Note/.test(s.text) && /blue\s*black/.test(s.text), s);
    }
  }
  {
    const r = await exportVia('html', 'html');
    const src = r.bytes ? r.bytes.toString('utf8') : '';
    t.ok('HTML: the table keeps <colgroup>, both merges and the colours, and no editor classes', /<colgroup>\s*<col style="width: [\d.]+pt;?">/.test(src) && /colspan="2"/.test(src) && /rowspan="2"/.test(src) && /background-color/.test(src) && !/is-csel|ed-doc-colres/.test(src), src.slice(src.indexOf('<table'), src.indexOf('<table') + 600));
  }

  /* ---------------------------------------------------------------- picture placement: left, centre, right */
  await ev(`T.caretEnd('p:last-of-type')`);
  await b.key('Enter');
  await ev(`T.pickImage(160, 90, '#2f9e44')`);
  await b.until(`T.ed().querySelector('img')`, 8000, 'picture');
  await sleep(300);
  await b.clickSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000, 'picture bar');
  t.ok('the picture bar has left, centre and right, with left pressed', await ev(`(() => { const p = [...document.querySelectorAll('.ed-doc-imgbar [data-align]')].map((x) => x.dataset.align + '=' + x.getAttribute('aria-pressed')); return p.join(' '); })()`) === 'left=true center=false right=false');
  const x0 = await ev(`T.ed().querySelector('img').getBoundingClientRect().left`);
  await b.clickSel('.ed-doc-imgbar [data-align="center"]');
  await sleep(150);
  const pc = await ev(`(() => { const img = T.ed().querySelector('img'); const r = img.getBoundingClientRect(), e = T.ed().getBoundingClientRect(), cs = getComputedStyle(T.ed()); const mid = (e.left + parseFloat(cs.paddingLeft) + e.right - parseFloat(cs.paddingRight)) / 2; return { al: img.parentElement.style.textAlign, off: Math.abs(r.left + r.width / 2 - mid), pressed: document.querySelector('.ed-doc-imgbar [data-align="center"]').getAttribute('aria-pressed'), still: !document.querySelector('.ed-doc-imgbar').hidden }; })()`);
  t.ok('Centre puts the picture in the middle of the line and keeps it chosen', pc.al === 'center' && pc.off < 3 && pc.pressed === 'true' && pc.still, { pc, x0 });
  await b.clickSel('.ed-doc-imgbar [data-align="right"]');
  await sleep(150);
  t.ok('Right moves it to the right edge', /<p style="text-align: right;?"><img /.test(await html()), await html());
  await b.key('z', MOD); await sleep(120);
  t.ok('undo goes back to centred', /<p style="text-align: center;?"><img /.test(await html()), await html());
  {
    const r = await exportVia('docx', 'docx');
    const doc = r.bytes ? (unzip(r.bytes)['word/document.xml'] || '').toString('utf8') : '';
    t.ok('DOCX: the centred picture\'s paragraph is centred', /<w:jc w:val="center"\/>(?:(?!<\/w:p>)[\s\S])*<w:drawing>/.test(doc), (doc.match(/<w:p>(?:(?!<\/w:p>)[\s\S])*<w:drawing>/) || [''])[0].slice(0, 300));
  }

  /* ---------------------------------------------------------------- reload */
  await sleep(1200);
  await b.reload();
  await b.until(`${H} && ${H}.state.open && document.querySelector('.ed-doc-content table')`, 20000, 'restore');
  await ev(PAGE_HELPERS);
  const restored = await html();
  t.ok('after a reload the table comes back with its widths, merges and colours', /<colgroup>/.test(restored) && /colspan="2"/.test(restored) && /rowspan="2"/.test(restored) && /background-color/.test(restored), restored);
  t.ok('no page errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, String(e && e.stack || e));
} finally {
  b.close();
}

/* ---------------------------------------------------------------- phone */
const p = await openEditor({ width: 390, height: 844, mobile: true });
try {
  await p.ev(PAGE_HELPERS);
  await p.ev(`[...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/blank/i.test(x.textContent)).click()`);
  await p.until(`${H}.state.open`);
  await p.ev(`(() => { T.ed().innerHTML = '<p>Phone table</p><table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table><p>After</p>'; return true; })()`);
  await p.ev(`(() => { const cell = T.ed().querySelector('td'); T.ed().focus(); const g = getSelection(); const rg = document.createRange(); rg.selectNodeContents(cell); rg.collapse(false); g.removeAllRanges(); g.addRange(rg); return true; })()`);
  await sleep(300);
  const hs = await p.ev(`[...document.querySelectorAll('.ed-doc-colres')].map((x) => { const r = x.getBoundingClientRect(); return Math.round(r.width); })`);
  t.ok('phone: the caret\'s table shows width handles wide enough for a finger', hs.length === 3 && hs.every((w) => w >= 20), hs);
  // the formatting bar is narrow: Table options sits in its More menu when it does not fit
  if (!(await p.center('.ed-doc-tb[data-cmd="tableops"]'))) {
    await p.tapSel('.ed-doc-bar .ed-fr-tmore');
    await p.until(`document.querySelector('.ed-fr-menu')`, 3000, 'More menu');
    const at = await p.ev(`(() => { const x = [...document.querySelectorAll('.ed-fr-menu [role^=menuitem]')].find((m) => /table/i.test(m.textContent)); if (!x) return null; x.scrollIntoView({ block: 'nearest' }); const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!at) throw new Error('no Table options in the More menu');
    await p.tap(at.x, at.y);
  } else await p.tapSel('.ed-doc-tb[data-cmd="tableops"]');
  await p.until(`T.pop()`, 3000, 'phone table menu');
  const popBox = await p.ev(`(() => { const r = T.pop().getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; })()`);
  t.ok('phone: the table menu fits on the screen', popBox.l >= 0 && popBox.r <= 390 && popBox.t >= 0 && popBox.b <= 844, popBox);
  const mi = await p.ev(`[...T.pop().querySelectorAll('button')].map(x => x.textContent.trim())`);
  t.ok('phone: the table menu offers merging with the next cell (no dragging needed)', mi.includes('Merge with the cell on the right') && mi.includes('Cell colour…'), mi);
  await p.tapSel('.ed-doc-pop .ed-doc-menuitem:first-child');
  await sleep(200);
  t.ok('phone: a tap merges the two cells', /<td colspan="2">1<br>2<\/td>/.test(await p.ev('T.html()')), await p.ev('T.html()'));
  await p.ev(`T.caretEnd('p:last-of-type')`);
  await p.ev(`T.pickImage(300, 160, '#1971c2')`);
  await p.until(`T.ed().querySelector('img')`, 8000, 'phone picture');
  await sleep(300);
  await p.tapSel('.ed-doc-content img');
  await p.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000, 'phone picture bar');
  const bar = await p.ev(`(() => { const r = document.querySelector('.ed-doc-imgbar').getBoundingClientRect(); const small = [...document.querySelectorAll('.ed-doc-imgbar button')].filter((x) => { const q = x.getBoundingClientRect(); return q.width < 39.5 || q.height < 39.5; }).length; return { l: r.left, r: r.right, small }; })()`);
  t.ok('phone: the picture bar, with its placing buttons, fits the screen and every button is finger-sized', bar.l >= 0 && bar.r <= 390 && bar.small === 0, bar);
  await p.tapSel('.ed-doc-imgbar [data-align="center"]');
  await sleep(150);
  t.ok('phone: tapping Centre centres the picture', /<p style="text-align: center;?">(?:After)?<img /.test(await p.ev('T.html()')), await p.ev('T.html()'));
  t.ok('phone: no sideways scroll, no page errors', (await p.ev(`document.documentElement.scrollWidth`)) <= 390 && p.errors.length === 0, p.errors);
} catch (e) {
  t.ok('phone part ran to the end', false, String(e && e.stack || e));
} finally {
  p.close();
  t.done();
}
