// Spreadsheet editor against hostile and broken input: malformed CSV, binary junk, an .xlsx that is not a zip, a zip that is
// not a workbook, a truncated workbook, a zip bomb, files over the size limits, .xls and .numbers, HTML and formula text in
// cells, invalid JSON, absurd formulas, and a corrupted saved session. Every case must give a plain sentence (or open safely),
// never a crash, a freeze or a console error. Also: an XLSX written by the editor opens again with its formulas and styles.
// Usage: PORT=8155 node site/scripts/dev/sheet-editor-hostile.mjs
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 1280, height: 860 });
const { X, XA } = t;

// collect every toast the shell shows
await t.b.ev(`(() => { window.__seen = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList && n.classList.contains('sx-toast')) window.__seen.push(n.textContent); }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
const toasts = () => t.b.ev(`window.__seen.splice(0)`);
/** Open a file made in the page by `make` (an expression giving a File) into an empty editor. */
async function openFresh(make) {
  await XA(`X.clearAll()`);
  await toasts();
  const t0 = Date.now();
  const res = await XA(`(async () => { const f = await (${make}); await X.openFile(f); const e = X.ui.emptyErr; return { sheets: X.book.sheets.length, err: e.hidden ? '' : e.textContent, empty: document.querySelector('.ed-sheet').dataset.empty === 'true', loading: !X.ui.loading.hidden }; })()`);
  res.ms = Date.now() - t0;
  await sleep(80);
  res.toasts = await toasts();
  return res;
}
const plain = (s) => typeof s === 'string' && s.length > 20 && /[.!]/.test(s) && !/undefined|\[object|TypeError|at \w+ \(|cargo|--limit|Limits field/.test(s);

try {
  /* ---------------- malformed CSV */
  let r = await openFresh(`new File(['a,b,c\\n1,"open quote,3\\n4,5,6\\n'], 'bad.csv', { type: 'text/csv' })`);
  R.check(r.sheets === 1 && r.toasts.some((x) => /never closed/.test(x)), 'CSV with an unclosed quote opens and says what happened', JSON.stringify(r.toasts));
  r = await openFresh(`new File(['a,b\\r\\n1,2\\r3,4\\n"x"y,5\\n,,,,\\n6'], 'mixed.csv')`);
  R.check(r.sheets === 1 && (await X(`[X.value('A2'), X.value('B2'), X.value('A3'), X.value('A4'), X.value('A6')].join('|')`)) === '1|2|3|xy|6', 'mixed line endings, stray text after a quote, ragged rows', await X(`[X.value('A2'), X.value('B2'), X.value('A3'), X.value('A4'), X.value('A6')].join('|')`));
  R.check(r.toasts.some((x) => /after the closing quote/.test(x)), 'stray text after a closing quote is reported');
  r = await openFresh(`new File([new Uint8Array(Array.from({ length: 4000 }, (_, i) => (i * 7919 + 13) % 256))], 'junk.csv')`);
  R.check(!r.loading && (r.sheets === 1 || plain(r.err)), 'binary junk named .csv: opens as text or says why, no crash', r.err || `${r.sheets} sheet`);
  r = await openFresh(`new File(['x'.repeat(40000) + ',b\\n1,2'], 'long.csv')`);
  R.check(r.sheets === 1 && (await X(`X.value('A1').length`)) === 32767 && r.toasts.some((x) => /32,767/.test(x)), 'a cell over 32,767 characters is cut there, with a note');
  r = await openFresh(`new File([Array.from({ length: 17000 }, (_, i) => i).join(',')], 'wide.csv')`);
  R.check(r.sheets === 0 && plain(r.err) && /16,384 columns/.test(r.err), 'more than 16,384 columns: a plain sentence', r.err);
  r = await openFresh(`new File(['\\uFEFFname;amount\\nZoë;1,5\\nÅsa;2'], 'semi.csv')`);
  R.check(r.sheets === 1 && (await X(`X.value('A2')`)) === 'Zoë' && (await X(`X.value('B1')`)) === 'amount', 'semicolon CSV with a BOM is detected', await X(`[X.value('A1'), X.value('B1'), X.value('A2')].join('|')`));
  r = await openFresh(`new File([new Uint8Array([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x43, 0x61, 0x66, 0xe9])], 'latin1.csv')`);
  R.check((await X(`X.value('A2')`)) === 'Café', 'a Windows-1252 CSV reads as Café, not mojibake', String(await X(`X.value('A2')`)));

  /* ---------------- HTML and formulas inside cells stay text */
  r = await openFresh(`new File(['a,b\\n"<img src=x onerror=""window.__pwned=1"">","<script>window.__pwned=2</script>"\\n=1+1,"=HYPERLINK(""http://evil"")"\\n@SUM(1),+cmd'], 'inject.csv')`);
  await X(`X.redrawNow()`); await X(`X.select('A2')`); await sleep(150);
  R.check(await X(`window.__pwned === undefined && !document.querySelector('.ed-sheet img, .ed-sheet script')`), 'HTML in a CSV cell is never injected into the page');
  R.check(await X(`X.value('A3') === '=1+1' && X.formula('A3') === null && X.value('B3').startsWith('=HYPERLINK')`), 'formulas in an imported CSV stay text (never run)', await X(`JSON.stringify([X.value('A3'), X.formula('A3')])`));
  R.check(await X(`X.ui.fbar.value === '<img src=x onerror="window.__pwned=1">'`), 'the formula bar shows the HTML as text');
  const out = await XA(`(async () => (await (await X.exportBlob('csv', { guard: true, bom: false })).text()))()`);
  R.check(out.includes("'=1+1") && out.includes(`"'=HYPERLINK(""http://evil"")"`) && out.includes("'@SUM(1)") && out.includes("'+cmd"), 'exporting it again guards every formula-like cell', JSON.stringify(out));

  /* ---------------- fake and broken workbooks */
  r = await openFresh(`new File(['Name,Amount\\nA,1\\n'], 'report.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })`);
  R.check(r.sheets === 0 && plain(r.err) && /not one/.test(r.err) && /rename it to \.csv/.test(r.err) && /E-SHEET-NOT-ZIP/.test(r.err), 'an .xlsx that is not a zip: a plain sentence and a code', r.err);
  r = await openFresh(`(async () => new File([await window.OXI_SHEET_CORE.buildZip([{ name: 'readme.txt', data: 'hello' }])], 'notabook.xlsx'))()`);
  R.check(r.sheets === 0 && plain(r.err), 'a zip that is not a workbook: a plain sentence', r.err);
  r = await openFresh(`(async () => { const X0 = document.querySelector('.sx-editor-mount').oxiSheet; X0.sample(); const b = await X0.exportBlob('xlsx', { verify: false }); await X0.clearAll(); const u = new Uint8Array(await b.arrayBuffer()); return new File([u.slice(0, Math.floor(u.length * 0.6))], 'cut.xlsx'); })()`);
  R.check(r.sheets === 0 && plain(r.err), 'a truncated workbook: a plain sentence', r.err);
  r = await openFresh(`(async () => { const X0 = document.querySelector('.sx-editor-mount').oxiSheet; X0.sample(); const b = await X0.exportBlob('xlsx', { verify: false }); await X0.clearAll(); const u = new Uint8Array(await b.arrayBuffer()); for (let i = 200; i < u.length - 200; i += 97) u[i] ^= 0x5a; return new File([u], 'corrupt.xlsx'); })()`);
  R.check(!r.loading && (r.sheets > 0 || plain(r.err)), 'a corrupted workbook: opens what it can or says why', r.err || `${r.sheets} sheets`);
  // zip bomb: 420 MB of one character inside a tiny file
  r = await openFresh(`(async () => {
    const C = window.OXI_SHEET_CORE;
    const N = 420 * 1048576; const chunk = new Uint8Array(4 * 1048576).fill(0x20);
    const cs = new CompressionStream('deflate-raw'); const w = cs.writable.getWriter();
    (async () => { for (let i = 0; i < N / chunk.length; i++) await w.write(chunk); await w.close(); })();
    const comp = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    const head = '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
    const enc = new TextEncoder();
    const files = [
      ['[Content_Types].xml', enc.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')],
      ['_rels/.rels', enc.encode('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')],
      ['xl/workbook.xml', enc.encode('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Bomb" sheetId="1" r:id="rId1"/></sheets></workbook>')],
      ['xl/_rels/workbook.xml.rels', enc.encode('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')],
    ];
    // hand-built zip so the bomb entry keeps its raw deflate stream
    const parts = [], central = []; let off = 0;
    const add = (name, data, method, usize, crc) => {
      const nb = enc.encode(name); const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, method, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, usize, true); lh.setUint16(26, nb.length, true);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(10, method, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, usize, true); ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true);
      parts.push(new Uint8Array(lh.buffer), nb, data); central.push(new Uint8Array(ch.buffer), nb); off += 30 + nb.length + data.length;
    };
    for (const [n, d] of files) add(n, d, 0, d.length, window.OXI_ZIP.crc32(d));
    add('xl/worksheets/sheet1.xml', comp, 8, N >>> 0, 0);
    const cdSize = central.reduce((s, x) => s + x.length, 0);
    const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length + 1, true); end.setUint16(10, files.length + 1, true); end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
    void head;
    return new File([...parts, ...central, new Uint8Array(end.buffer)], 'bomb.xlsx');
  })()`);
  R.check(r.sheets === 0 && plain(r.err) && r.ms < 30000, 'a zip bomb is stopped with a plain sentence, in time', `${r.err} (${r.ms} ms)`);

  /* ---------------- size limits, stated plainly, without reading the file */
  r = await openFresh(`(() => { const part = new Uint8Array(16 * 1048576).fill(0x41); return new File(Array(20).fill(part), 'huge.csv', { type: 'text/csv' }); })()`);
  R.check(r.sheets === 0 && /320 MB/.test(r.err) && /300 MB/.test(r.err) && r.ms < 5000, 'a 320 MB CSV: says the 300 MB limit at once', `${r.err} (${r.ms} ms)`);
  r = await openFresh(`(() => { const part = new Uint8Array(16 * 1048576); part.set([0x50, 0x4b, 0x03, 0x04]); return new File(Array(4).fill(part), 'huge.xlsx'); })()`);
  R.check(r.sheets === 0 && /64 MB/.test(r.err) && /60 MB/.test(r.err) && r.ms < 5000, 'a 64 MB workbook: says the 60 MB limit at once', `${r.err} (${r.ms} ms)`);

  /* ---------------- formats the editor does not open */
  r = await openFresh(`new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])], 'old.xls')`);
  R.check(r.sheets === 0 && /\.xls/.test(r.err) && /\.xlsx/.test(r.err), 'old .xls: tells how to convert it', r.err);
  r = await openFresh(`new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])], 'plan.numbers')`);
  R.check(r.sheets === 0 && /Numbers/.test(r.err) && /Export/.test(r.err), '.numbers: tells how to export from Numbers', r.err);
  r = await openFresh(`new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'photo.png', { type: 'image/png' })`);
  R.check(r.sheets === 0 && /not a spreadsheet/.test(r.err), 'a picture: not a spreadsheet', r.err);
  r = await openFresh(`new File(['{"rows": [1, 2,'], 'bad.json', { type: 'application/json' })`);
  R.check(r.sheets === 0 && /not valid JSON/.test(r.err), 'broken JSON: a plain sentence', r.err);
  r = await openFresh(`new File([JSON.stringify({ People: [{ name: 'Ann', age: 31, tags: ['a', 'b'] }, { name: '<b>Bo</b>', age: null }], Cities: [['Oslo', 709000]] })], 'two.json')`);
  R.check(r.sheets === 2 && (await X(`X.value('People!A2')`)) === 'Ann' && (await X(`X.value('People!C2')`)) === '["a","b"]' && (await X(`X.value('People!A3')`)) === '<b>Bo</b>' && (await X(`X.value('Cities!B1')`)) === 709000, 'JSON with two tables opens as two sheets; nested values as text', await X(`X.book.sheets.map(s => s.name).join()`));
  r = await openFresh(`new File(['['.repeat(100000) + ']'.repeat(100000)], 'deep.json')`);
  R.check(!r.loading && (r.sheets >= 0) && (r.sheets > 0 || plain(r.err)), 'very deeply nested JSON does not crash', r.err || `${r.sheets} sheet`);

  /* ---------------- absurd formulas */
  await XA(`X.clearAll()`); await X(`X.newBlank()`);
  await X(`X.setCell('A1', '=' + '('.repeat(5000) + '1' + ')'.repeat(5000))`);
  R.check(/^#|^1$/.test(String(await X(`X.value('A1')`))), 'a formula nested 5,000 deep gives a value or an error, no crash', String(await X(`X.value('A1')`)));
  await X(`X.setCell('A2', '=REPT("x",100000000)')`);
  R.check(/^#/.test(String(await X(`X.value('A2')`))), 'REPT past the cell limit gives an error instead of eating memory', String(await X(`X.value('A2')`)));
  const chain = await XA(`(async () => { X.setCell('B1', '1'); const sh = X.S.cur; const t0 = performance.now(); for (let r = 2; r <= 20000; r++) X.book.setFormula(sh, r - 1, 1, '=B' + (r - 1) + '+1'); X.book.reindex(); X.book.recalc(null); X.setCell('B1', '5'); return { v: X.value('B20000'), ms: performance.now() - t0 }; })()`);
  R.check(chain.v === 20004, 'a 20,000-cell dependency chain recalculates without overflowing the stack', JSON.stringify(chain));
  await X(`X.setCell('C1', '=COUNT(B:B)')`);
  R.check((await X(`X.value('C1')`)) === 20000, 'whole-column references work', String(await X(`X.value('C1')`)));
  await X(`X.setCell('C2', '=INDEX(A1:A3,99999999)')`);
  R.check((await X(`X.value('C2')`)) === '#REF!', 'INDEX out of range gives #REF!', String(await X(`X.value('C2')`)));
  await X(`X.setCell('C3', "=Nope!A1")`);
  R.check((await X(`X.value('C3')`)) === '#REF!', 'a reference to a missing sheet gives #REF!', String(await X(`X.value('C3')`)));

  /* ---------------- a paste that is far too big */
  await XA(`(async () => { X.select('A1'); const row = Array(1000).fill('x').join('\\t'); const dt = new DataTransfer(); dt.setData('text/plain', Array(2100).fill(row).join('\\n')); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(100);
  R.check((await toasts()).some((x) => /too much to paste/.test(x)), 'a 2.1-million-cell paste is refused with a plain sentence');

  /* ---------------- a broken saved session falls back to the empty editor */
  await t.b.ev(`new Promise((res) => { const q = indexedDB.open('oxibench-sheet-editor'); q.onsuccess = () => { const db = q.result; const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put({ v: 1, name: 5, sheets: [{ id: 'zz', name: { evil: 1 }, chunks: 3, colW: 'no', filter: [[0, 'x']] }] }, 'meta'); tx.objectStore('kv').put('not rows', 'rows:zz:0'); tx.objectStore('kv').put([[1, 2, '=(']], 'fx:zz'); tx.oncomplete = () => res(true); }; q.onerror = () => res(false); })`);
  const t2 = await openSheet({ b: t.b, fresh: false });
  await t2.b.ev(`(() => { window.__seen = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList && n.classList.contains('sx-toast')) window.__seen.push(n.textContent); }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
  const after = await t2.X(`({ ok: !!X, sheets: X.book.sheets.length, empty: document.querySelector('.ed-sheet').dataset.empty })`);
  R.check(after.ok && (after.sheets === 1 || after.empty === 'true'), 'a corrupted saved session opens safely', JSON.stringify(after));

  /* ---------------- round trip: the editor's own XLSX opens again with formulas and styles */
  await t2.XA(`X.clearAll()`);
  await t2.X(`X.sample()`);
  const want = await t2.X(`({ f: X.formula('Sales!H5'), v: X.value('Sales!H5'), sum: X.formula('Summary!B2'), bold: !!X.style('Sales!A1').b, fmt: X.style('Sales!A3').fmt, al: X.style('Sales!C27').al, usd: X.text('Sales!F27'), freeze: X.book.sheets[0].freeze, w: X.book.sheets[0].colW[0] })`);
  const got = await t2.XA(`(async () => { const b = await X.exportBlob('xlsx', { verify: false }); await X.clearAll(); await X.openFile(new File([b], 'again.xlsx')); return { f: X.formula('Sales!H5'), v: X.value('Sales!H5'), sum: X.formula('Summary!B2'), bold: !!X.style('Sales!A1').b, fmt: X.style('Sales!A3').fmt, al: X.style('Sales!C27').al, usd: X.text('Sales!F27'), freeze: X.book.sheets[0].freeze, w: X.book.sheets[0].colW[0] }; })()`);
  R.check(JSON.stringify(want) === JSON.stringify(got), 'XLSX round trip keeps formulas, values, bold, alignment, number formats, widths and freeze', JSON.stringify(got));
  const odsBack = await t2.XA(`(async () => { const b = await X.exportBlob('ods', { verify: false }); await X.clearAll(); window.__seen.length = 0; await X.openFile(new File([b], 'again.ods')); await new Promise(r => setTimeout(r, 100)); return { names: X.book.sheets.map(s => s.name).join(), v: X.value('Sales!F27'), d: X.value('Sales!D2'), note: window.__seen.join(' ') }; })()`);
  R.check(odsBack.names === 'Sales,Summary' && typeof odsBack.v === 'number' && typeof odsBack.d === 'number', 'ODS opens again with every sheet and numbers as numbers', JSON.stringify(odsBack));
  const odsF = await t2.X(`({ f: X.formula('Sales!F27'), h: X.formula('Sales!H5'), x: X.formula('Summary!B2'), v: X.value('Summary!B2'), d: X.formula('Summary!D2') })`);
  R.check(odsF.f === '=SUM(F2:F25)' && odsF.h === '=IF(F5>=500,"Large",IF(F5>=100,"Medium","Small"))' && odsF.x === '=SUMIF(Sales!B2:B25,A2,Sales!F2:F25)' && odsF.d === '=B2/Sales!$F$27' && typeof odsF.v === 'number', 'ODS opens again with its formulas, cross-sheet and absolute references included', JSON.stringify(odsF));
  const odsSt = await t2.X(`({ bold: !!(X.style('Sales!A1') || {}).b, fmt: (X.style('Sales!A3') || {}).fmt, al: (X.style('Sales!C27') || {}).al, usd: X.text('Sales!F27'), pct: X.text('Summary!D2'), freeze: X.book.sheets[0].freeze, w: X.book.sheets[0].colW[0] })`);
  R.check(odsSt.bold && odsSt.fmt === 'date' && odsSt.al === 'r' && odsSt.usd === '$13,573.56' && /%$/.test(odsSt.pct) && odsSt.freeze && Math.abs(odsSt.w - 110) <= 1, 'ODS opens again with bold, alignment, number formats, widths and freeze', JSON.stringify(odsSt));
  R.check(!/saved values|not read/.test(odsBack.note), 'ODS: no warning when everything was read', odsBack.note);
  const convIn = ["of:=SUM([.A1:.B2];[$'My sheet'.C3])", 'of:=IF([.A1]="a;[b]";1;2)', 'of:=[.#REF!]+1', 'plain'];
  const conv = await t2.X(`${JSON.stringify(convIn)}.map((f) => C.odsFormulaText(f))`);
  R.check(conv[0] === "=SUM(A1:B2,'My sheet'!C3)" && conv[1] === '=IF(A1="a;[b]",1,2)' && conv[2] === '=#REF!+1' && conv[3] === null, 'OpenFormula to formula: ranges, quoted sheets, strings, #REF!', JSON.stringify(conv));

  const errs = t.errors.filter((e) => !/Failed to load resource/.test(e));
  R.check(errs.length === 0, 'no console errors', errs.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
} finally {
  t.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
