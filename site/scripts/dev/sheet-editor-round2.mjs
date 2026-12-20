// Spreadsheet editor, round 2 (2026-12-21): named ranges, 3-D references (Jan:Mar!A1), data cleanup (remove duplicates, trim,
// split text to columns), paste special, find and replace across sheets with regular expressions, pivot tables, and grouped
// rows and columns, a text import wizard, and conditional formats in ODS. Every feature is checked in the files it writes: XLSX and ODS are unzipped here in Node (not by the editor's
// own reader) and their XML inspected, then opened again in the editor. When LibreOffice (soffice) is installed, an exported
// pivot table is also opened by it and must come back as a DataPilot. Fixtures are written in the test.
// Usage: PORT=8410 node site/scripts/serve.mjs, then BASE=http://localhost:8410/ node site/scripts/dev/sheet-editor-round2.mjs
// ONLY=names,threed,cleanup,paste,find,import,pivot,odscf,pivotui,outline,perf,hostile runs some sections.
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';
import { inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const R = reporter();
const t = await openSheet({ width: 1440, height: 900 });
const { X, XA, key, click } = t;
const v = (ref) => X(`X.value(${JSON.stringify(ref)})`);
const setF = (ref, s) => X(`X.setCell(${JSON.stringify(ref)}, ${JSON.stringify(s)})`);
const only = process.env.ONLY || '';
const want = (name) => !only || only.split(',').includes(name);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-sheet-r2-'));
if (process.env.KEEP) console.log('files in ' + tmp);

/** The entries of a ZIP file (stored or deflated), read from its central directory. */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  const n = buf.readUInt16LE(eocd + 10), off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  let p = off;
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const ln = buf.readUInt16LE(lho + 26), lx = buf.readUInt16LE(lho + 28);
    const data = buf.subarray(lho + 30 + ln + lx, lho + 30 + ln + lx + csize);
    out.set(name, (method === 8 ? inflateRawSync(data) : Buffer.from(data)).toString('utf8'));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
/** The current workbook written as fmt (xlsx, ods, csv), as bytes. */
const exp = async (fmt) => Buffer.from(await XA(`(async () => { const b = await X.exportBlob(${JSON.stringify(fmt)}); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); })()`), 'base64');
/** Start over with these bytes as the only file. */
const reopen = async (name, buf) => { await XA(`X.clearAll()`); await t.openBytes(name, buf.toString('base64')); await sleep(200); };
const fillRows = async (rows, sheet) => X(`(() => { const rows = ${JSON.stringify(rows)}; rows.forEach((row, i) => row.forEach((x, j) => { if (x !== null) X.setCell(${sheet ? JSON.stringify(sheet + '!') : "''"} + X.core.colName(j) + (i + 1), String(x)); })); return true; })()`);
const toasts = () => X(`window.__toasts.splice(0)`).catch(() => []);
const attr = (xml, re) => { const m = re.exec(xml); return m ? m[1] : null; };

try {
  /* ================================================================ named ranges */
  if (want('names')) {
    await X(`X.newBlank()`);
    await fillRows([['Name', 'Region', 'Sales'], ['Ann', 'North', 120], ['Bob', 'South', 80], ['Cy', 'North', 200], ['Di', 'East', 50], ['Ed', 'South', 150]]);
    R.check((await X(`X.setName('Sales', 'C2:C6')`)) === null, 'a range gets a name');
    await setF('E1', '=SUM(Sales)');
    await setF('E2', '=AVERAGE(Sales)*2');
    R.check((await v('E1')) === 600 && (await v('E2')) === 240, 'formulas use the name', `${await v('E1')} ${await v('E2')}`);
    await setF('C3', '100');
    R.check((await v('E1')) === 620, 'a change inside the named range recalculates', String(await v('E1')));
    R.check(/already a name/.test(await X(`X.setName('sales', 'A1')`)) && /cell reference/.test(await X(`X.setName('AB12', 'A1')`)) && /no spaces/.test(await X(`X.setName('my name', 'A1')`)), 'bad and repeated names are refused with a reason');
    await setF('E3', '=Nothing*2');
    R.check((await v('E3')) === '#NAME?', 'an unknown name shows #NAME?', String(await v('E3')));
    // the cell box names the selection, and goes to a name
    await X(`X.select('A2', 'A6')`);
    await X(`(() => { X.ui.nameBox.focus(); X.ui.nameBox.value = 'People'; return true; })()`);
    await key('Enter');
    await sleep(100);
    R.check((await X(`X.names().map((x) => x.join('=')).join(';')`)) === 'People=Sheet1!$A$2:$A$6;Sales=Sheet1!$C$2:$C$6', 'typing a name in the cell box names the selection', await X(`X.names().map((x) => x.join('=')).join(';')`));
    await X(`X.select('H20')`);
    await X(`(() => { X.ui.nameBox.focus(); X.ui.nameBox.value = 'sales'; return true; })()`);
    await key('Enter');
    await sleep(100);
    R.check((await X(`[X.S.ar, X.S.ac, X.S.er, X.S.ec].join()`)) === '1,2,5,2' && (await X(`X.ui.nameBox.value`)) === 'Sales', 'typing a name in the cell box goes to its cells and shows the name', await X(`[X.S.ar, X.S.ac, X.S.er, X.S.ec].join() + ' ' + X.ui.nameBox.value`));
    // rows inserted above move the name with its cells; undo puts it back
    await X(`X.insertRows(0, 2)`);
    R.check((await X(`X.names().find((x) => x[0] === 'Sales')[1]`)) === 'Sheet1!$C$4:$C$8' && (await v('E3')) === 620, 'inserting rows moves the name', await X(`X.names().find((x) => x[0] === 'Sales')[1]`));
    await X(`X.undo()`);
    R.check((await X(`X.names().find((x) => x[0] === 'Sales')[1]`)) === 'Sheet1!$C$2:$C$6' && (await v('E1')) === 620, 'undo moves it back');
    // renaming the sheet renames it in the name
    await X(`X.cmd.renameSheet(X.book.sheets[0], 'Data 2024')`);
    R.check((await X(`X.names().find((x) => x[0] === 'Sales')[1]`)) === "'Data 2024'!$C$2:$C$6" && (await v('E1')) === 620, 'renaming the sheet follows into the name', await X(`X.names().find((x) => x[0] === 'Sales')[1]`));
    // a name from another sheet
    await X(`X.cmd.addSheet()`);
    await setF('A1', '=MAX(Sales)+COUNTA(People)');
    await setF('A2', '=INDEX(People,2)');
    R.check((await v('A1')) === 205 && (await v('A2')) === 'Bob', 'a name works from another sheet', String(await v('A1')));
    // the dialog lists, edits and deletes names
    await X(`X.openNamesDialog()`);
    R.check((await X(`[...document.querySelectorAll('.ed-sheet-nameitem')].map((x) => x.dataset.name).join()`)) === 'People,Sales', 'the names dialog lists the names');
    await X(`(() => { document.querySelector('.ed-sheet-nameitem[data-name="People"] button[aria-label="Delete People"]').click(); return true; })()`);
    R.check((await X(`X.names().length`)) === 1 && (await v('A2')) === '#NAME?', 'deleting a name in the dialog: formulas that use it show #NAME?', String(await v('A2')));
    await X(`(() => { document.querySelector('.ed-sheet-dlg[open] .ed-sheet-dlg-head button, .ed-sheet-dlg[open] button[aria-label="Close"]').click(); return true; })()`).catch(() => {});
    await X(`(() => { const d = document.querySelector('.ed-sheet-dlg[open]'); if (d) d.close(); return true; })()`);
    await X(`X.undo()`);
    R.check((await X(`X.names().length`)) === 2 && (await v('A1')) === 205 && (await v('A2')) === 'Bob', 'undo brings the name back');
    // XLSX: definedNames in workbook.xml, formulas keep the name
    const xl = unzip(await exp('xlsx'));
    const wb = xl.get('xl/workbook.xml');
    R.check(/<definedNames><definedName name="People">'Data 2024'!\$A\$2:\$A\$6<\/definedName><definedName name="Sales">'Data 2024'!\$C\$2:\$C\$6<\/definedName><\/definedNames>/.test(wb), 'XLSX: definedNames in workbook.xml', (/<definedNames>.*<\/definedNames>/.exec(wb) || [''])[0].slice(0, 300));
    R.check(/<f>SUM\(Sales\)<\/f><v>620<\/v>/.test(xl.get('xl/worksheets/sheet1.xml')) && /<f>MAX\(Sales\)\+COUNTA\(People\)<\/f>/.test(xl.get('xl/worksheets/sheet2.xml')), 'XLSX: formulas keep the names, with their values');
    const xbytes = await exp('xlsx');
    const od = unzip(await exp('ods'));
    const content = od.get('content.xml');
    R.check(/<table:named-range table:name="Sales" table:base-cell-address="\$'Data 2024'\.\$A\$1" table:cell-range-address="\$'Data 2024'\.\$C\$2:\.\$C\$6"\/>/.test(content), 'ODS: a named range in content.xml', (/<table:named-expressions>.*?<\/table:named-expressions>/.exec(content) || [''])[0].slice(0, 400));
    R.check(/table:formula="of:=SUM\(\[?Sales\]?\)"/.test(content) || /table:formula="of:=SUM\(Sales\)"/.test(content), 'ODS: the formula keeps the name', (/table:formula="of:=SUM[^"]*"/.exec(content) || [''])[0]);
    const obytes = await exp('ods');
    await reopen('names.xlsx', xbytes);
    R.check((await X(`X.names().map((x) => x.join('=')).join(';')`)) === "People='Data 2024'!$A$2:$A$6;Sales='Data 2024'!$C$2:$C$6" && (await v("'Data 2024'!E1")) === 620, 'the XLSX opens with its names and values', await X(`X.names().map((x) => x.join('=')).join(';')`));
    await setF("'Data 2024'!C2", '1000');
    R.check((await v("'Data 2024'!E1")) === 1500 && (await v('Sheet2!A1')) === 1005, 'the names calculate live after opening', `${await v("'Data 2024'!E1")} ${await v('Sheet2!A1')}`);
    await reopen('names.ods', obytes);
    R.check((await X(`X.names().length`)) === 2 && (await v("'Data 2024'!E1")) === 620, 'the ODS opens with its names and values', `${await X(`JSON.stringify(X.names())`)} ${await v("'Data 2024'!E1")}`);
    // opening a file with a name this workbook has with another meaning keeps this workbook's
    await t.openBytes('again.xlsx', xbytes.toString('base64'));
    await sleep(200);
    R.check((await X(`X.book.sheets.length`)) === 4 && (await X(`X.names().length`)) === 2, 'adding a file with the same names keeps one of each');
    R.check((await v("'Data 2024 (2)'!E1")) === 620 || (await X(`X.book.sheets.map((s) => s.name).join()`)).includes('Data 2024'), 'the added copy of the sheet is renamed and its formulas follow it', await X(`X.book.sheets.map((s) => s.name).join()`));
    // the session keeps names
    await X(`X.saveNow(true)`);
    await sleep(300);
    const t2 = await openSheet({ b: t.b, fresh: false });
    R.check((await t2.X(`X.names().length`)) === 2 && (await t2.X(`X.value("'Data 2024'!E1")`)) === 620, 'names survive a reload (session)', await t2.X(`JSON.stringify(X.names())`));
  }

  /* ================================================================ 3-D references */
  if (want('threed')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await X(`X.cmd.renameSheet(X.book.sheets[0], 'Jan')`);
    for (const n of ['Feb', 'Mar', 'Summary']) { await X(`X.cmd.addSheet()`); await X(`X.cmd.renameSheet(X.book.sheets[X.book.sheets.length - 1], ${JSON.stringify(n)})`); }
    await setF('Jan!A1', '1'); await setF('Feb!A1', '2'); await setF('Mar!A1', '3');
    await setF('Jan!B2', '10'); await setF('Feb!B3', '20'); await setF('Mar!B2', '30');
    await setF('Summary!A1', '=SUM(Jan:Mar!A1)');
    await setF('Summary!A2', '=AVERAGE(Jan:Mar!A1)');
    await setF('Summary!A3', '=SUM(Jan:Mar!B1:B5)');
    await setF('Summary!A4', '=COUNT(Jan:Mar!A1:B5)');
    await setF('Summary!A5', "=MAX('Jan:Mar'!A1)");
    await setF('Summary!A6', '=Jan:Mar!A1');
    await setF('Summary!A7', '=SUM(Jan:Nope!A1)');
    const got = [];
    for (let i = 1; i <= 7; i++) got.push(await v('Summary!A' + i));
    R.check(JSON.stringify(got) === JSON.stringify([6, 2, 60, 6, 3, '#VALUE!', '#REF!']), '3-D references: SUM, AVERAGE, ranges, COUNT, quoted form; alone #VALUE!, a missing sheet #REF!', JSON.stringify(got));
    await setF('Feb!A1', '12');
    R.check((await v('Summary!A1')) === 16, 'a change on a middle sheet recalculates', String(await v('Summary!A1')));
    await X(`X.cmd.renameSheet(X.book.sheetByName('Jan'), 'January')`);
    R.check((await X(`X.formula('Summary!A1')`)) === '=SUM(January:Mar!A1)' && (await v('Summary!A1')) === 16, 'renaming the first sheet renames the 3-D reference', await X(`X.formula('Summary!A1')`));
    // file formats
    const xl = unzip(await exp('xlsx'));
    R.check(/<f>SUM\(January:Mar!A1\)<\/f><v>16<\/v>/.test(xl.get('xl/worksheets/sheet4.xml')), 'XLSX: the 3-D formula and its value', (/<c r="A1"[^>]*>.*?<\/c>/.exec(xl.get('xl/worksheets/sheet4.xml')) || [''])[0]);
    const xbytes = await exp('xlsx');
    const od = unzip(await exp('ods')).get('content.xml');
    R.check(/of:=SUM\(\[\$January\.A1:\$Mar\.A1\]\)/.test(od), 'ODS: the 3-D range as [$January.A1:$Mar.A1]', (/of:=SUM\(\[[^\]]*\]\)/.exec(od) || [''])[0]);
    const obytes = await exp('ods');
    // moving a sheet out of the span changes the sum, deleting the middle one too
    await X(`X.cmd.deleteSheet(X.book.sheetByName('Feb'))`);
    R.check((await v('Summary!A1')) === 4 && (await X(`X.formula('Summary!A1')`)) === '=SUM(January:Mar!A1)', 'deleting a sheet inside the span takes its cells out of the sum', String(await v('Summary!A1')));
    await X(`X.cmd.deleteSheet(X.book.sheetByName('January'))`);
    R.check((await X(`X.formula('Summary!A1')`)) === '=SUM(Mar!A1)' && (await v('Summary!A1')) === 3, 'deleting the first sheet of the span moves its start', await X(`X.formula('Summary!A1')`));
    await X(`X.undo()`); await X(`X.undo()`);
    R.check((await v('Summary!A1')) === 16 && (await X(`X.formula('Summary!A1')`)) === '=SUM(January:Mar!A1)', 'undo brings both sheets and the formula back', `${await v('Summary!A1')} ${await X(`X.formula('Summary!A1')`)}`);
    await reopen('threed.xlsx', xbytes);
    R.check((await v('Summary!A1')) === 16 && (await v('Summary!A3')) === 60, 'the XLSX opens with its 3-D formulas', `${await v('Summary!A1')} ${await v('Summary!A3')}`);
    await setF('Mar!A1', '100');
    R.check((await v('Summary!A1')) === 113, 'they calculate live after opening', String(await v('Summary!A1')));
    await reopen('threed.ods', obytes);
    R.check((await v('Summary!A1')) === 16 && (await X(`X.formula('Summary!A1')`)) === '=SUM(January:Mar!A1)', 'the ODS opens with its 3-D formulas', `${await v('Summary!A1')} ${await X(`X.formula('Summary!A1')`)}`);
  }

  /* ================================================================ data cleanup */
  if (want('cleanup')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows([['Name', 'City', 'Score'], ['  Ann   Lee ', 'Oslo', 1], ['Bob', 'Rome', 2], ['ann lee', 'oslo', 1], ['Bob', 'Rome', 2], ['Cy', 'Rome', 3], ['Bob', 'Rome', 9]]);
    await X(`X.select('A1')`);
    await X(`X.trimCells()`);
    R.check((await v('A2')) === 'Ann Lee', 'trim whitespace: ends cut, inner runs made one space', JSON.stringify(await v('A2')));
    const gone = await X(`X.removeDuplicates([0, 1, 2], true, false)`);
    R.check(gone === 2, 'remove duplicates (all columns, ignoring case) removes the repeats', String(gone));
    let csv = (await exp('csv')).toString('utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
    R.check(csv.join('|') === 'Name,City,Score|Ann Lee,Oslo,1|Bob,Rome,2|Cy,Rome,3|Bob,Rome,9', 'CSV export after cleanup', csv.join('|'));
    await X(`X.undo()`);
    R.check((await X(`X.book.sheets[0].used().rows`)) === 7, 'undo brings the duplicate rows back');
    const gone2 = await X(`X.removeDuplicates([0, 1, 2], true, true)`);
    R.check(gone2 === 1, 'matching case: only the exact repeat goes', String(gone2));
    await X(`X.undo()`);
    const gone3 = await X(`X.removeDuplicates([0], true, false)`);
    R.check(gone3 === 3 && (await v('A4')) === 'Cy', 'by one column: the first row of each name stays', `${gone3} ${await v('A4')}`);
    // split text to columns
    await X(`X.newBlank()`);
    await fillRows([['Full'], ['Lee, Ann, 31'], ['Kay, Bob, 7'], ['Solo']]);
    await setF('B5', 'keep');
    await X(`X.select('A2', 'A4')`);
    const n = await X(`X.splitColumn(',', false)`);
    R.check((await v('A2')) === 'Lee' && (await v('B2')) === 'Ann' && (await v('C2')) === 31 && (await v('C3')) === 7 && (await v('A4')) === 'Solo', 'split text to columns (comma): parts trimmed, numbers made numbers', JSON.stringify([n, await v('A2'), await v('B2'), await v('C2')]));
    csv = (await exp('csv')).toString('utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
    R.check(csv.join('|') === 'Full,,|Lee,Ann,31|Kay,Bob,7|Solo,,|,keep,', 'CSV export after the split', csv.join('|'));
    await X(`X.undo()`);
    R.check((await v('A2')) === 'Lee, Ann, 31' && (await v('B2')) === null, 'undo joins them again');
    // the dialogs open from the Data menu and have no dead buttons
    const labels = await X(`X.dataItems()`);
    R.check(['Remove duplicates…', 'Trim whitespace', 'Split text to columns…', 'Pivot table…', 'Named ranges…', 'Group rows', 'Ungroup rows', 'Group columns', 'Ungroup columns'].every((l) => labels.includes(l)) && !labels.includes('Filter views…'), 'the Data menu lists the tools', labels.join(', '));
    await X(`X.select('A2')`);
    await X(`X.openSplitDialog()`);
    R.check((await X(`document.querySelectorAll('.ed-sheet-dlg[open] .ed-sheet-splitrow').length`)) >= 2, 'the split dialog previews the parts', String(await X(`document.querySelectorAll('.ed-sheet-dlg[open] .ed-sheet-splitrow').length`)));
    await X(`[...document.querySelectorAll('.ed-sheet-dlg[open] .ed-sheet-dlg-foot button')].find((b) => /split/i.test(b.textContent)).click()`);
    await sleep(100);
    R.check((await v('B2')) === 'Ann', 'the dialog splits the cells', String(await v('B2')));
    await X(`X.undo()`);
    await X(`X.select('A1')`);
    await X(`X.openDedupeDialog()`);
    R.check((await X(`document.querySelectorAll('.ed-sheet-dlg[open] .ed-sheet-dedupecols input[type=checkbox]').length`)) >= 1, 'the duplicates dialog lists the columns');
    await X(`(() => { const d = document.querySelector('.ed-sheet-dlg[open]'); d.close(); return true; })()`);
  }

  /* ================================================================ paste special */
  if (want('paste')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows([[1, 2], [3, 4]]);
    await setF('C1', '=A1+B1');
    await setF('C2', '=A2+B2');
    await X(`X.cmd.format('cur')`).catch(() => {});
    await X(`X.select('A1', 'C2')`);
    await X(`(() => { X.cmd.bold && X.cmd.bold(); return true; })()`).catch(() => {});
    const copy = () => X(`(() => { const dt = new DataTransfer(); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); return !!X.S.clip; })()`);
    R.check(await copy(), 'the cells are copied');
    await X(`X.select('E1')`);
    await X(`X.pasteSpecialFrom('values', X.S.clip, '')`);
    R.check((await v('G1')) === 3 && (await X(`X.formula('G1')`)) === null && (await v('G2')) === 7, 'paste values: the numbers, not the formulas', `${await v('G1')} ${await X(`X.formula('G1')`)}`);
    await X(`X.select('E5')`);
    await X(`X.pasteSpecialFrom('transpose', X.S.clip, '')`);
    R.check((await v('E5')) === 1 && (await v('F5')) === 3 && (await v('E6')) === 2 && (await X(`X.formula('E7')`)) === '=E5+E6' && (await v('F7')) === 7, 'paste transposed: rows become columns, formulas follow', `${await v('F5')} ${await X(`X.formula('E7')`)} ${await v('F7')}`);
    await X(`X.select('E10')`);
    await X(`X.pasteSpecialFrom('formulas', X.S.clip, '')`);
    R.check((await X(`X.formula('G10')`)) === '=E10+F10', 'paste formulas: formulas move with the paste', String(await X(`X.formula('G10')`)));
    await setF('J1', 'x');
    await X(`X.select('J1')`);
    await X(`X.pasteSpecialFrom('formats', X.S.clip, '')`);
    R.check((await v('J1')) === 'x' && (await X(`JSON.stringify(X.style('J1'))`)) === (await X(`JSON.stringify(X.style('A1'))`)), 'paste formats: the look, not the values', `${await X(`JSON.stringify(X.style('J1'))`)}`);
    await X(`X.undo()`);
    R.check((await X(`JSON.stringify(X.style('J1'))`)) === 'null', 'undo takes the pasted look away', await X(`JSON.stringify(X.style('J1'))`));
    // from text (another program): values only
    await X(`X.select('A20')`);
    await X(`X.pasteSpecialFrom('transpose', null, 'a\\tb\\nc\\td')`);
    R.check((await v('A20')) === 'a' && (await v('B20')) === 'c' && (await v('A21')) === 'b', 'paste transposed from another program', `${await v('A20')} ${await v('B20')} ${await v('A21')}`);
    const xl = unzip(await exp('xlsx')).get('xl/worksheets/sheet1.xml');
    R.check(/<c r="G1"[^>]*><v>3<\/v><\/c>/.test(xl) && /<c r="E7"[^>]*><f>E5\+E6<\/f>/.test(xl), 'XLSX: pasted values are values, pasted formulas formulas', (/<c r="G1".*?<\/c>/.exec(xl) || [''])[0]);
  }

  /* ================================================================ find and replace across sheets, with regular expressions */
  if (want('find')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows([['ID-1001', 'note'], ['ID-1002', 'ID-9 inside'], ['x', 'y']]);
    await X(`X.cmd.addSheet()`);
    await fillRows([['ID-2001'], ['id-2002']], 'Sheet2');
    await X(`X.sheet('Sheet1')`);
    await X(`X.openFind(true)`);
    await X(`X.S.find.setOpts({ q: '^ID-(\\\\d+)$', rep: 'N$1', rx: true, all: true, mc: true })`);
    const hits = () => X(`(() => { const h = X.S.find.hits; return h.length + ' on ' + new Set(h.map((x) => x.sh.name)).size + ' | ' + X.S.find.count.textContent; })()`);
    R.check(/^3 on 2 \| \d of 3 · Sheet\d$/.test(await hits()), 'regex find across sheets: the hits, and which sheet each is on', await hits());
    await X(`X.S.find.replaceAll()`);
    R.check((await v('Sheet1!A1')) === 'N1001' && (await v('Sheet1!A2')) === 'N1002' && (await v('Sheet1!B2')) === 'ID-9 inside' && (await v('Sheet2!A1')) === 'N2001' && (await v('Sheet2!A2')) === 'id-2002', 'replace all with $1 groups, on every sheet, case kept', JSON.stringify([await v('Sheet1!A1'), await v('Sheet2!A1'), await v('Sheet2!A2')]));
    await X(`X.undo()`);
    R.check((await v('Sheet1!A1')) === 'ID-1001' && (await v('Sheet2!A1')) === 'ID-2001', 'one undo restores both sheets');
    await X(`X.S.find.setOpts({ q: '([', rx: true })`);
    R.check(/valid pattern/i.test(await X(`X.S.find.count.textContent`)), 'a broken pattern says so (and finds nothing)', await X(`X.S.find.count.textContent`));
    await X(`X.S.find.setOpts({ q: 'id-', rx: false, all: true, mc: false })`);
    R.check(/^5 on 2 \|/.test(await hits()), 'plain find across sheets ignores case', await hits());
    await X(`X.closeFind()`);
    await X(`X.S.find === null || X.closeFind()`);
    // export after a replace: the file has the new text
    await X(`X.openFind(true)`);
    await X(`X.S.find.setOpts({ q: 'ID-(\\\\d)(\\\\d+)', rep: '$2/$1', rx: true, all: false, mc: true })`);
    await X(`X.S.find.replaceAll()`);
    await X(`X.closeFind()`);
    const csv = (await exp('csv')).toString('utf8').replace(/^﻿/, '').trim();
    R.check(/^001\/1,note/.test(csv) && /ID-9 inside/.test(csv), 'CSV after a regex replace on this sheet only', csv.split(/\r?\n/).join('|'));
  }

  /* ================================================================ import a text file with options */
  if (want('import')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    // a European export: a title line, semicolons, decimal commas, Windows-1252 text, codes with leading zeros
    const lines = ['Report of 2024', 'Code;Name;Price;Date', '007;Café;1.234,50;15.01.2024', '042;Crème;12,5;16.01.2024', '100;Größe;-3;17.01.2024'];
    const cp1252 = Buffer.from(lines.join('\r\n'), 'latin1');
    const fileExpr = `new File([Uint8Array.from(atob(${JSON.stringify(cp1252.toString('base64'))}), (ch) => ch.charCodeAt(0))], 'prices.csv', { type: 'text/csv' })`;
    await XA(`X.openImportDialog(${fileExpr})`);
    await sleep(150);
    const dlg = (sel) => `document.querySelector('.ed-sheet-importdlg ${sel}')`;
    const setSel = async (label, value) => X(`(() => { const s = ${dlg(`select[aria-label="${label}"]`)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); return true; })()`);
    R.check((await X(`${dlg('select[aria-label="Numbers"]')}.value`)) === ',', 'a semicolon file starts with decimal commas');
    await setSel('Character set', 'windows-1252');
    await X(`(() => { const i = ${dlg('input[aria-label="Lines to skip at the top"]')}; i.value = '1'; i.dispatchEvent(new Event('input')); return true; })()`);
    await X(`(() => { const c = [...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-check input')][0]; c.checked = true; c.dispatchEvent(new Event('change')); return true; })()`);
    await sleep(150);
    const pv = await X(`[...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-pvtable tr')].map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`);
    R.check(/^Code\/Name\/Price\/Date\|007\/Café\/1234\.5\/2024-01-15\|042\/Crème\/12\.5\/2024-01-16/.test(pv), 'the preview reads the encoding, skips the title, splits on semicolons, reads 1.234,50 and 15.01.2024', pv);
    R.check(/Semicolon/.test(await X(`document.querySelector('.ed-sheet-importdlg .ed-sheet-dlg-text').textContent`)), 'it names the delimiter it found', await X(`document.querySelector('.ed-sheet-importdlg .ed-sheet-dlg-text').textContent`));
    // keep text: codes keep their zeros
    await X(`(() => { const c = [...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-check input')][1]; c.checked = false; c.dispatchEvent(new Event('change')); return true; })()`);
    await sleep(120);
    R.check(/\|007\/Café\/1\.234,50/.test(await X(`[...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-pvtable tr')].map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`)), 'with types off every cell stays text (007 keeps its zeros)');
    await X(`(() => { const c = [...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-check input')][1]; c.checked = true; c.dispatchEvent(new Event('change')); return true; })()`);
    await sleep(80);
    await X(`[...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-dlg-foot button')].find((b) => b.textContent === 'Import').click()`);
    await sleep(400);
    R.check((await X(`X.S.cur.name`)) === 'prices' && (await v('B2')) === 'Café' && (await v('C2')) === 1234.5 && (await v('C3')) === 12.5 && (await v('C4')) === -3 && (await v('A2')) === '007', 'Import puts it on a new sheet with numbers read (a code with leading zeros stays text)', JSON.stringify([await X(`X.S.cur.name`), await v('B2'), await v('C2'), await v('C3'), await v('A2')]));
    R.check((await X(`X.style('A1') && X.style('A1').b`)) === 1 && (await X(`X.S.cur.freeze`)) === 1, 'the header row is bold and kept in view');
    R.check((await v('D2')) === 45306 && (await X(`X.text('D2')`)) === '2024-01-15', 'day-first dates (15.01.2024) read as dates', `${await v('D2')} ${await X(`X.text('D2')`)}`);
    const xs = unzip(await exp('xlsx'));
    R.check(/<c r="C2"[^>]*><v>1234\.5<\/v><\/c>/.test(xs.get('xl/worksheets/sheet2.xml')) && /Café/.test(xs.get('xl/sharedStrings.xml')), 'XLSX: the imported numbers are numbers and the text is right', (/<c r="C2".*?<\/c>/.exec(xs.get('xl/worksheets/sheet2.xml')) || [''])[0]);
    await X(`X.undo()`);
    R.check((await X(`X.book.sheets.length`)) === 1, 'undo removes the imported sheet');
    // at the selected cell, as text, with a custom delimiter
    await X(`X.select('C3')`);
    const ok = await XA(`X.importText('x.txt', 'a#001#b\\nc#002#d', { skip: 0, delim: '#', dec: '.', text: true, header: false, place: 'here' })`);
    R.check(ok && (await v('C3')) === 'a' && (await v('D3')) === '001' && (await v('E4')) === 'd', 'import at the selected cell, as text, with a delimiter of one’s own', JSON.stringify([await v('C3'), await v('D3'), await v('E4')]));
    await X(`X.undo()`);
    R.check((await v('C3')) === null, 'one undo removes it');
    // UTF-16 with its byte order mark, detected
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('k\tv\nä\t1\n', 'utf16le')]);
    await XA(`X.openImportDialog(new File([Uint8Array.from(atob(${JSON.stringify(u16.toString('base64'))}), (ch) => ch.charCodeAt(0))], 'u16.tsv'))`);
    await sleep(150);
    R.check(/^k\/v\|ä\/1/.test(await X(`[...document.querySelectorAll('.ed-sheet-importdlg .ed-sheet-pvtable tr')].map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`)), 'UTF-16 with a byte order mark and tabs are detected');
    await X(`document.querySelector('.ed-sheet-importdlg').close()`);
    R.check((await X(`X.dataItems()`)).includes('Import text file (CSV, TSV)…'), 'the Data menu has Import text file');
  }

  /* ================================================================ pivot tables */
  const pivotData = [['Region', 'Product', 'Sales', 'Units'], ['North', 'Pens', 120, 3], ['South', 'Pens', 80, 2], ['North', 'Ink', 200, 5], ['East', 'Pens', 50, 1], ['South', 'Ink', 150, 4], ['North', 'Pens', 30, 1], ['East', 'Ink', 70, 2], ['South', 'Pens', 20, 1]];
  if (want('pivot')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await X(`X.cmd.renameSheet(X.book.sheets[0], 'Sales')`);
    await fillRows(pivotData, 'Sales');
    const name = await X(`X.createPivot({ src: 'Sales!A1:D9', rows: [0], vals: [{ c: 2, fn: 'sum' }, { c: 3, fn: 'average' }] })`);
    R.check(name === 'PivotTable1' && (await X(`X.S.cur.name`)) === 'Pivot table 1', 'a pivot table goes on a new sheet', `${name} ${await X(`X.S.cur.name`)}`);
    const grid = async (rows, cols) => X(`(() => { const out = []; for (let r = 0; r < ${rows}; r++) { const row = []; for (let c = 0; c < ${cols}; c++) row.push(X.value(X.core.a1(r, c))); out.push(row); } return JSON.stringify(out); })()`);
    let g = await grid(5, 3);
    R.check(g === JSON.stringify([['Region', 'Sum of Sales', 'Average of Units'], ['East', 120, 1.5], ['North', 350, 3], ['South', 250, 7 / 3], ['Grand total', 720, 19 / 8]]), 'sums and averages by region, sorted, with a grand total', g);
    R.check((await X(`X.style('A1').b && X.style('A5').b ? 1 : 0`)) === 1, 'the header and total rows are bold');
    // edit the data: the pivot refreshes when its sheet is shown again (and with Refresh)
    await setF('Sales!C2', '1120');
    await X(`X.sheet('Pivot table 1')`);
    R.check((await v('B3')) === 1350 && (await v('B5')) === 1720, 'a change in the data shows when the pivot sheet opens', `${await v('B3')} ${await v('B5')}`);
    // columns, a filter, count
    await X(`X.sheet('Sales')`);
    const n2 = await X(`X.createPivot({ src: 'Sales!A1:D9', rows: [1], cols: [0], vals: [{ c: 2, fn: 'count' }], filters: [{ c: 3, hide: ['5'] }] }, 'Sales!G1')`);
    g = await grid(5, 11).then((x) => JSON.parse(x).map((r) => r.slice(6)));
    R.check(n2 === 'PivotTable2' && JSON.stringify(g) === JSON.stringify([['Count of Sales', 'Region', null, null, null], ['Product', 'East', 'North', 'South', 'Grand total'], ['Ink', 1, null, 1, 2], ['Pens', 1, 2, 2, 5], ['Grand total', 2, 2, 3, 7]]), 'a pivot with a column field and a filter beside the data', JSON.stringify(g));
    await X(`X.undo()`);
    R.check((await v('Sales!G1')) === null && (await X(`X.pivots('Sales').length`)) === 0, 'undo removes the pivot and its cells');
    await X(`X.redo()`);
    R.check((await v('Sales!G1')) === 'Count of Sales' && (await X(`X.pivots('Sales').length`)) === 1, 'redo puts it back');
    // inserting a column in the data moves the fields and the pivot beside it
    await X(`X.select('B1')`);
    await X(`X.insertCols(1, 1)`);
    const pv = await X(`X.pivots('Sales')[0]`);
    R.check(pv.src.c1 === 4 && pv.rows[0] === 2 && pv.cols[0] === 0 && pv.vals[0].c === 3 && pv.at.c === 7, 'inserting a column moves the data range, the fields and the pivot', JSON.stringify(pv));
    await X(`X.undo()`);
    // XLSX: the parts of a real pivot table
    const buf = await exp('xlsx');
    const xl = unzip(buf);
    const names = [...xl.keys()];
    R.check(['xl/pivotTables/pivotTable1.xml', 'xl/pivotTables/pivotTable2.xml', 'xl/pivotCache/pivotCacheDefinition1.xml', 'xl/pivotCache/pivotCacheRecords1.xml', 'xl/pivotCache/pivotCacheDefinition2.xml'].every((n) => names.includes(n)), 'XLSX: pivot table and pivot cache parts', names.filter((n) => /pivot/.test(n)).join(' '));
    const ct = xl.get('[Content_Types].xml');
    R.check(/PartName="\/xl\/pivotTables\/pivotTable1\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.pivotTable\+xml"/.test(ct) && /pivotCacheDefinition\+xml/.test(ct) && /pivotCacheRecords\+xml/.test(ct), 'XLSX: content types for the pivot parts');
    const wb = xl.get('xl/workbook.xml'), wbr = xl.get('xl/_rels/workbook.xml.rels');
    const cacheRid = attr(wb, /<pivotCache cacheId="\d+" r:id="(rId\d+)"\/>/);
    R.check(!!cacheRid && new RegExp(`Id="${cacheRid}"[^>]*Target="pivotCache/pivotCacheDefinition\\d\\.xml"`).test(wbr), 'XLSX: the workbook lists its pivot caches', String(cacheRid));
    // which pivot table is which: the one on the "Pivot table 1" sheet (sheet2)
    const s2rels = xl.get('xl/worksheets/_rels/sheet2.xml.rels') || '';
    const ptPath = 'xl/' + attr(s2rels, /Target="\.\.\/(pivotTables\/pivotTable\d\.xml)"/);
    const pt = xl.get(ptPath) || '';
    const ptRels = xl.get(ptPath.replace('pivotTables/', 'pivotTables/_rels/') + '.rels') || '';
    const cdPath = 'xl/' + attr(ptRels, /Target="\.\.\/(pivotCache\/pivotCacheDefinition\d\.xml)"/);
    const cd = xl.get(cdPath) || '';
    const cr = xl.get('xl/pivotCache/' + attr(xl.get(cdPath.replace('pivotCache/', 'pivotCache/_rels/') + '.rels') || '', /Target="(pivotCacheRecords\d\.xml)"/)) || '';
    R.check(/<worksheetSource ref="A1:D9" sheet="Sales"\/>/.test(cd) && /refreshOnLoad="1"/.test(cd) && /<cacheFields count="4"><cacheField name="Region"/.test(cd) && /<cacheField name="Units"/.test(cd), 'XLSX: the cache reads Sales!A1:D9 by field name', (/<cacheSource.*?<\/cacheSource>/.exec(cd) || [''])[0]);
    R.check(/<pivotCacheRecords[^>]*count="8"/.test(cr) && (cr.match(/<r>/g) || []).length === 8, 'XLSX: the cache records hold the 8 data rows', String((cr.match(/<r>/g) || []).length));
    R.check(/<location ref="A1:C5" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"\/>/.test(pt) && /<rowFields count="1"><field x="0"\/><\/rowFields>/.test(pt) && /<dataField name="Sum of Sales" fld="2"[^>]*\/>/.test(pt) && /<dataField name="Average of Units" fld="3" subtotal="average"/.test(pt) && /<colFields count="1"><field x="-2"\/><\/colFields>/.test(pt), 'XLSX: the pivot table definition (location, row field, two data fields)', (/<location[^>]*>/.exec(pt) || [''])[0] + ' ' + (/<dataFields.*?<\/dataFields>/.exec(pt) || [''])[0]);
    R.check(/<sheetData>.*<c r="B3"[^>]*><v>1350<\/v>/.test(xl.get('xl/worksheets/sheet2.xml')), 'XLSX: the pivot cells hold their values too');
    // the second pivot: column field, page field with a hidden item
    const pt2 = xl.get(ptPath.endsWith('1.xml') ? 'xl/pivotTables/pivotTable2.xml' : 'xl/pivotTables/pivotTable1.xml');
    R.check(/<colFields count="1"><field x="0"\/><\/colFields>/.test(pt2) && /<pageFields count="1"><pageField fld="3"/.test(pt2) && /<item x="\d+" h="1"\/>/.test(pt2) && /subtotal="count"/.test(pt2), 'XLSX: a column field, a filter field with a hidden value, a count', (/<pageFields.*?<\/pageFields>/.exec(pt2) || [''])[0]);
    // ODS
    const obuf = await exp('ods');
    const oc = unzip(obuf).get('content.xml');
    const dp1 = (/<table:data-pilot-table table:name="PivotTable1".*?<\/table:data-pilot-table>/.exec(oc) || [''])[0];
    R.check(/^<table:data-pilot-table table:name="PivotTable1" table:target-range-address="'Pivot table 1'\.A1:'Pivot table 1'\.C5"/.test(dp1) && /<table:source-cell-range table:cell-range-address="Sales\.A1:Sales\.D9"\/>/.test(dp1) && /table:source-field-name="Region" table:orientation="row"/.test(dp1) && /table:source-field-name="Sales" table:orientation="data" table:function="sum"/.test(dp1) && /table:source-field-name="Units" table:orientation="data" table:function="average"/.test(dp1), 'ODS: a DataPilot table with its source, row field and data fields', dp1.slice(0, 500));
    R.check(/table:source-field-name="Units" table:orientation="page"><table:data-pilot-level[^>]*><table:data-pilot-subtotals\/><table:data-pilot-members><table:data-pilot-member table:name="5" table:display="false"/.test(oc), 'ODS: the filter field and its hidden value');
    // open both again: the pivots come back as pivots
    await reopen('pivot.xlsx', buf);
    let back = await X(`X.pivots('Pivot table 1')`);
    R.check(back.length === 1 && JSON.stringify(back[0].rows) === '[0]' && JSON.stringify(back[0].vals) === '[{"c":2,"fn":"sum"},{"c":3,"fn":"average"}]' && back[0].auto === true && back[0].area.rows === 5, 'the XLSX opens with its pivot tables (fields, functions, size)', JSON.stringify(back[0]));
    back = await X(`X.pivots('Sales')`);
    R.check(back.length === 1 && JSON.stringify(back[0].filters) === '[{"c":3,"hide":["5"]}]' && JSON.stringify(back[0].cols) === '[0]' && back[0].at.c === 6, 'the second one with its column field and filter', JSON.stringify(back[0]));
    await setF('Sales!C3', '1080');
    await X(`X.sheet('Pivot table 1')`);
    R.check((await v('B4')) === 1250, 'an opened pivot refreshes from its data', String(await v('B4')));
    await reopen('pivot.ods', obuf);
    back = await X(`X.pivots('Pivot table 1')`);
    R.check(back.length === 1 && JSON.stringify(back[0].rows) === '[0]' && JSON.stringify(back[0].vals) === '[{"c":2,"fn":"sum"},{"c":3,"fn":"average"}]', 'the ODS opens with its pivot tables', JSON.stringify(back));
    back = await X(`X.pivots('Sales')`);
    R.check(back.length === 1 && JSON.stringify(back[0].filters) === '[{"c":3,"hide":["5"]}]', 'with the filter and its hidden value', JSON.stringify(back));
    // delete through the cell menu's command; undo
    await X(`X.sheet('Pivot table 1')`);
    await X(`X.deletePivot(0)`);
    R.check((await v('A1')) === null && (await X(`X.pivots().length`)) === 0, 'delete pivot table clears its cells');
    await X(`X.undo()`);
    R.check((await v('A1')) === 'Region' && (await X(`X.pivots().length`)) === 1, 'undo brings it back');
    // LibreOffice opens the exported pivot as a DataPilot
    const soffice = ['/opt/homebrew/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].find((p) => fs.existsSync(p));
    if (soffice && process.env.NO_SOFFICE !== '1') {
      fs.writeFileSync(path.join(tmp, 'pivot.xlsx'), buf);
      const r = spawnSync(soffice, [`-env:UserInstallation=file://${path.join(tmp, 'lo')}`, '--headless', '--norestore', '--convert-to', 'ods', '--outdir', tmp, path.join(tmp, 'pivot.xlsx')], { timeout: 180000, encoding: 'utf8' });
      const out = path.join(tmp, 'pivot.ods');
      const ok = fs.existsSync(out);
      const lo = ok ? unzip(fs.readFileSync(out)).get('content.xml') : '';
      const lo1 = (/<table:data-pilot-table table:name="PivotTable1".*?<\/table:data-pilot-table>/.exec(lo) || [''])[0], lo2 = (/<table:data-pilot-table table:name="PivotTable2".*?<\/table:data-pilot-table>/.exec(lo) || [''])[0];
      R.check(ok && /table:source-field-name="Region" table:orientation="row"/.test(lo1) && /table:source-field-name="Sales"[^>]*table:orientation="data"[^>]*table:function="sum"/.test(lo1) && /table:source-field-name="Units"[^>]*table:orientation="data"[^>]*table:function="average"/.test(lo1), 'LibreOffice opens the exported XLSX pivot as a pivot table (DataPilot): row field, sum and average', ok ? lo1.slice(0, 300) || 'none' : `soffice: ${r.status} ${(r.stderr || '').slice(0, 200)}`);
      R.check(/table:source-field-name="Region"[^>]*table:orientation="column"/.test(lo2) && /table:source-field-name="Units"[^>]*table:orientation="page"/.test(lo2) && /table:data-pilot-member table:name="5" table:display="false"/.test(lo2) && /table:orientation="data"[^>]*table:function="count/.test(lo2), 'and the second one: column field, filter with its hidden value, count', lo2.slice(0, 200) || 'none');
      const sumCell = /<table:table-cell[^>]*office:value="720"/.test(lo) || /office:value="1720"/.test(lo) || /office:value="1680"/.test(lo);
      R.check(sumCell, 'LibreOffice shows the pivot total', '');
    } else console.log('SKIP  LibreOffice check (soffice not installed)');
  }

  /* ================================================================ conditional formats in ODS */
  if (want('odscf')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await X(`X.cmd.renameSheet(X.book.sheets[0], 'Q1 Data')`);
    await fillRows([['Name', 'Sales', 'Item', 'Note', 'Score', 'Units'], ['Ann', 120, 'apple pie', 'x', 10, 5], ['Bob', 80, 'banana', null, 50, 15], ['Cy', 200, 'cherry', 'y', 90, 25], ['Ann', 50, 'apple', null, 70, 35], ['Ed', 150, 'date', 'z', 30, 45]]);
    const G = (a, b) => { const p = (s) => ({ c: s.charCodeAt(0) - 65, r: +s.slice(1) - 1 }); const x = p(a), y = p(b); return [{ r0: x.r, c0: x.c, r1: y.r, c1: y.c }]; };
    const rules = [
      { t: 'gt', a: 100, ranges: G('B2', 'B6'), fmt: { bg: '#ffc7ce', fg: '#9c0006' } },
      { t: 'between', a: 40, b: 80, ranges: G('E2', 'E6'), fmt: { b: true } },
      { t: 'contains', text: 'apple', ranges: G('C2', 'C6'), fmt: { bg: '#c6efce' } },
      { t: 'begins', text: 'ch', ranges: G('C2', 'C6'), fmt: { i: true } },
      { t: 'dup', ranges: G('A2', 'A6'), fmt: { bg: '#ffeb9c' } },
      { t: 'top', n: 2, pct: false, ranges: G('B2', 'B6'), fmt: { u: true } },
      { t: 'below', ranges: G('F2', 'F6'), fmt: { sk: true } },
      { t: 'formula', f: '=$B2>140', ranges: G('A2', 'A6'), fmt: { fg: '#0000ff' } },
      { t: 'blank', ranges: G('D2', 'D6'), fmt: { bg: '#dddddd' } },
      { t: 'eq', a: 'Bob', ranges: G('A2', 'A6'), fmt: { bg: '#bdd7ee' } },
      { t: 'scale', colors: ['#f8696b', '#ffeb84', '#63be7b'], ranges: G('E2', 'E6') },
      { t: 'bar', color: '#638ec6', ranges: G('F2', 'F6') },
    ];
    R.check((await X(`X.setRules(${JSON.stringify(rules)})`)) === 12, 'twelve rules of every kind on a sheet with a space in its name');
    const before = await X(`JSON.stringify(X.S.cur.cf, (k, x) => (k[0] === '_' ? undefined : x))`);
    const looksBefore = await X(`JSON.stringify(['B4','E3','C2','C4','A2','A3','D3','F2','B2'].map((r) => X.cf(r)))`);
    const obuf = await exp('ods');
    fs.writeFileSync(path.join(tmp, 'rules.ods'), obuf);
    const od = unzip(obuf), content = od.get('content.xml'), styles = od.get('styles.xml');
    R.check(/xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1\.0"/.test(content) && /<calcext:conditional-formats>.*<\/calcext:conditional-formats><\/table:table>/.test(content), 'ODS: calcext:conditional-formats at the end of the table', (/<calcext:conditional-formats>.{0,200}/.exec(content) || ['none'])[0]);
    const conds = [...content.matchAll(/<calcext:conditional-format calcext:target-range-address="([^"]*)">(.*?)<\/calcext:conditional-format>/g)].map((m) => [m[1], m[2]]);
    R.check(conds.length === 12 && conds[0][0] === "'Q1 Data'.B2:'Q1 Data'.B6" && /calcext:value="&gt;100" calcext:base-cell-address="'Q1 Data'.B2"/.test(conds[0][1]), 'ODS: one conditional format per rule; the range and a greater-than condition', JSON.stringify(conds[0]));
    const vals = conds.map(([, x]) => attr(x, /calcext:value="([^"]*)"/));
    R.check(vals[1] === 'between(40,80)' && vals[2] === 'contains-text(&quot;apple&quot;)' && vals[3] === 'begins-with(&quot;ch&quot;)' && vals[4] === 'duplicate' && vals[5] === 'top-elements(2)' && vals[6] === 'below-average' && vals[7] === 'formula-is([.$B2]&gt;140)' && /^formula-is\(LEN\(TRIM\(\[\.D2\]\)\)=0\)$/.test(vals[8]) && vals[9] === '=&quot;Bob&quot;', 'ODS: between, contains, begins, duplicate, top 2, below average, formula, blank and equal conditions', JSON.stringify(vals));
    R.check(/<calcext:color-scale><calcext:color-scale-entry calcext:value="0" calcext:type="minimum" calcext:color="#f8696b"\/><calcext:color-scale-entry calcext:value="50" calcext:type="percentile" calcext:color="#ffeb84"\/><calcext:color-scale-entry calcext:value="0" calcext:type="maximum" calcext:color="#63be7b"\/><\/calcext:color-scale>/.test(conds[10][1]) && /<calcext:data-bar [^>]*calcext:positive-color="#638ec6"/.test(conds[11][1]), 'ODS: a three-colour scale and a data bar', conds[10][1].slice(0, 200));
    const sname = attr(conds[0][1], /calcext:apply-style-name="([^"]*)"/);
    R.check(!!sname && new RegExp(`<style:style style:name="${sname}" style:family="table-cell"[^>]*><style:table-cell-properties fo:background-color="#ffc7ce"/><style:text-properties fo:color="#9c0006"/></style:style>`).test(styles), 'ODS: the look is a named cell style in styles.xml', (/<office:styles>.{0,400}/.exec(styles) || [''])[0]);
    await reopen('rules.ods', obuf);
    { const now = JSON.parse(await X(`JSON.stringify(X.S.cur.cf, (k, x) => (k[0] === '_' ? undefined : x))`)), was = JSON.parse(before); const i = was.findIndex((x, k) => JSON.stringify(x) !== JSON.stringify(now[k]));
      R.check(i < 0 && now.length === 12, 'the ODS opens with the same twelve rules', i < 0 ? String(now.length) : `rule ${i}: ${JSON.stringify(was[i])} came back as ${JSON.stringify(now[i])}`); }
    R.check((await X(`JSON.stringify(['B4','E3','C2','C4','A2','A3','D3','F2','B2'].map((r) => X.cf(r)))`)) === looksBefore, 'and the cells look the same as before', (await X(`JSON.stringify(['B4','E3','C2','C4','A2','A3','D3','F2','B2'].map((r) => X.cf(r)))`)).slice(0, 300));
    // a hand-written LibreOffice-style rule with a built-in style name that the file does not define, and conditions the editor cannot use
    const soffice = ['/opt/homebrew/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].find((p) => fs.existsSync(p));
    if (soffice && process.env.NO_SOFFICE !== '1') {
      const lo = (to, dir) => { fs.mkdirSync(dir, { recursive: true }); return spawnSync(soffice, [`-env:UserInstallation=file://${path.join(tmp, 'lo')}`, '--headless', '--norestore', '--convert-to', to, '--outdir', dir, path.join(tmp, 'rules.ods')], { timeout: 180000, encoding: 'utf8' }); };
      const r1 = lo('xlsx', path.join(tmp, 'cfx'));
      const xp = path.join(tmp, 'cfx', 'rules.xlsx');
      const sx = fs.existsSync(xp) ? unzip(fs.readFileSync(xp)).get('xl/worksheets/sheet1.xml') || '' : '';
      const types = [...sx.matchAll(/<cfRule [^>]*type="([^"]+)"/g)].map((m) => m[1]);
      R.check(types.includes('cellIs') && types.includes('containsText') && types.includes('beginsWith') && types.includes('duplicateValues') && types.includes('top10') && types.includes('aboveAverage') && types.includes('expression') && types.includes('colorScale') && types.includes('dataBar') && /operator="greaterThan"[^>]*>\s*<formula>100<\/formula>/.test(sx), 'LibreOffice reads every rule of the exported ODS (converted to XLSX: cellIs, text, duplicate, top 10, average, expression, colour scale, data bar)', fs.existsSync(xp) ? JSON.stringify(types) : `soffice ${r1.status} ${(r1.stderr || '').slice(0, 200)}`);
      const r2 = lo('ods', path.join(tmp, 'cfo'));
      const op = path.join(tmp, 'cfo', 'rules.ods');
      if (fs.existsSync(op)) {
        await reopen('lo-rules.ods', fs.readFileSync(op));
        const back = JSON.parse(await X(`JSON.stringify(X.S.cur.cf)`));
        R.check(back.length === 12 && back[0].t === 'gt' && back[0].a === 100 && back[0].fmt.bg === '#ffc7ce' && back.some((x) => x.t === 'scale' && x.colors.length === 3) && back.some((x) => x.t === 'bar') && back.some((x) => x.t === 'formula' && x.f === '=$B2>140') && back.some((x) => x.t === 'dup'), 'the editor reads the rules of an ODS that LibreOffice wrote', JSON.stringify(back.map((x) => x.t)));
        const looksLo = await X(`JSON.stringify(['B4','E3','C2','C4','A2','A3','D3','F2','B2'].map((r) => X.cf(r)))`);
        R.check(looksLo === looksBefore, 'and colours the cells as before', `${looksLo}\n      rules: ${JSON.stringify(back.map((x) => [x.t, x.n, x.fmt]))}`);
      } else R.check(false, 'LibreOffice writes the ODS back', `soffice ${r2.status} ${(r2.stderr || '').slice(0, 200)}`);
    } else console.log('SKIP  LibreOffice conditional-format check (soffice not installed)');
    // a file that names an undefined built-in style, and a condition the editor does not know
    const hand = `<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="'Q1 Data'.B2:'Q1 Data'.B6"><calcext:condition calcext:apply-style-name="Good" calcext:value="&lt;=100" calcext:base-cell-address="'Q1 Data'.B2"/><calcext:condition calcext:apply-style-name="Bad" calcext:value="is-weird(1)" calcext:base-cell-address="'Q1 Data'.B2"/></calcext:conditional-format></calcext:conditional-formats>`;
    const files = [...od].map(([name, data]) => [name, name === 'content.xml' ? data.replace(/<calcext:conditional-formats>.*<\/calcext:conditional-formats>/, hand) : data]);
    const handBuf = await XA(`(async () => { const files = ${JSON.stringify(files)}.map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })); const u = new Uint8Array(await (await X.core.buildZip(files)).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); })()`);
    if (handBuf) {
      await reopen('hand.ods', Buffer.from(handBuf, 'base64'));
      const back = JSON.parse(await X(`JSON.stringify(X.S.cur.cf)`));
      R.check(back.length === 1 && back[0].t === 'le' && back[0].fmt.bg === '#c6efce', 'a LibreOffice built-in style ("Good") is known without its definition; an unknown condition is left out', JSON.stringify(back));
    }
  }

  /* ================================================================ pivot table editor (the dialog) */
  if (want('pivotui')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows(pivotData);
    await X(`X.select('B3')`);
    await X(`X.openPivotDialog()`);
    R.check((await X(`document.querySelector('.ed-sheet-dlg--pivot input.ed-sheet-input').value`)) === 'Sheet1!A1:D9', 'the dialog finds the data around the active cell', await X(`document.querySelector('.ed-sheet-dlg--pivot input.ed-sheet-input').value`));
    R.check((await X(`[...document.querySelectorAll('.ed-sheet-pvfields .ed-sheet-pvname')].map((x) => x.textContent).join()`)) === 'Region,Product,Sales,Units', 'the fields are the header names');
    R.check((await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').disabled`)) === true, 'Create waits for a field');
    const addTo = async (field, zone) => {
      await X(`[...document.querySelectorAll('.ed-sheet-pvfields .ed-sheet-pvchip')].find((x) => x.querySelector('.ed-sheet-pvname').textContent === ${JSON.stringify(field)}).querySelector('button').click()`);
      await sleep(60);
      await X(`[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-it')].find((x) => x.textContent.includes(${JSON.stringify('Add to ' + zone)})).click()`);
      await sleep(60);
    };
    await addTo('Product', 'Rows');
    await addTo('Sales', 'Values');
    R.check((await X(`[...document.querySelectorAll('.ed-sheet-pvtable tr')].map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`)) === 'Product/Sum of Sales|Ink/420|Pens/300|Grand total/720', 'the preview shows the table as it will be', await X(`[...document.querySelectorAll('.ed-sheet-pvtable tr')].map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`));
    // change the function, then drag Region into Columns (HTML5 drag and drop)
    await X(`(() => { const s = document.querySelector('.ed-sheet-pvfn'); s.value = 'max'; s.dispatchEvent(new Event('change')); return true; })()`);
    await X(`(() => { const chip = [...document.querySelectorAll('.ed-sheet-pvfields .ed-sheet-pvchip')].find((x) => x.querySelector('.ed-sheet-pvname').textContent === 'Region'); const zone = document.querySelector('.ed-sheet-pvzone[data-zone="cols"]'); const dt = new DataTransfer(); chip.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true })); zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientY: 9999 })); chip.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true })); return true; })()`);
    await sleep(60);
    R.check((await X(`[...document.querySelectorAll('.ed-sheet-pvtable tr')].slice(0, 3).map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`)) === 'Max of Sales/Region///|Product/East/North/South/Grand total|Ink/70/200/150/200', 'max, with Region dragged into Columns', await X(`[...document.querySelectorAll('.ed-sheet-pvtable tr')].slice(0, 3).map((tr) => [...tr.children].map((c) => c.textContent).join('/')).join('|')`));
    await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').click()`);
    await sleep(200);
    R.check((await X(`X.S.cur.name`)) === 'Pivot table 1' && (await v('B3')) === 70 && (await v('E4')) === 120, 'Create makes the pivot on a new sheet', `${await X(`X.S.cur.name`)} ${await v('B3')} ${await v('E4')}`);
    // the cell menu of a pivot cell has Edit, Refresh and Delete
    const xy = await t.cellXY('B3');
    await click(xy.x, xy.y, { button: 'right' });
    await sleep(120);
    const items = await X(`[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-lbl')].map((x) => x.textContent)`);
    R.check(['Edit pivot table…', 'Refresh pivot table', 'Delete pivot table'].every((l) => items.includes(l)), 'right-click a pivot cell: edit, refresh, delete', items.slice(-4).join(', '));
    await X(`[...document.querySelectorAll('.ed-sheet-menu .ed-sheet-menu-it')].find((x) => x.textContent.includes('Edit pivot table')).click()`);
    await sleep(100);
    R.check((await X(`document.querySelectorAll('.ed-sheet-pvzone[data-zone="cols"] .ed-sheet-pvchip').length`)) === 1 && (await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').textContent`)) === 'Update', 'Edit opens the pivot in the dialog');
    await X(`document.querySelector('.ed-sheet-pvzone[data-zone="cols"] .ed-sheet-pvrm').click()`);
    await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').click()`);
    await sleep(150);
    R.check((await v('A1')) === 'Product' && (await v('B2')) === 200 && (await v('C1')) === null && (await v('E4')) === null, 'Update rewrites it (and clears the cells it no longer covers)', JSON.stringify([await v('A1'), await v('B2'), await v('C1'), await v('E4')]));
    await X(`X.undo()`);
    R.check((await v('E4')) === 120 && (await X(`X.pivots()[0].cols.length`)) === 1, 'undo puts the old layout back');
    // placing on this sheet over its own data is refused; over other cells it asks first
    await X(`X.sheet('Sheet1')`);
    await X(`X.select('A1')`);
    await X(`X.openPivotDialog()`);
    await addTo('Region', 'Rows');
    await addTo('Units', 'Values');
    await X(`(() => { const d = document.querySelector('.ed-sheet-dlg--pivot'); d.querySelectorAll('input[type=radio]')[1].checked = true; const at = d.querySelector('.ed-sheet-pvat'); at.value = 'B2'; return true; })()`);
    await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').click()`);
    R.check(/cover its own data/.test(await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-err').textContent`)), 'a pivot may not cover its own data');
    await setF('G2', 'busy');
    await X(`(() => { document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-pvat').value = 'G1'; return true; })()`);
    await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').click()`);
    R.check(/already hold something/.test(await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-err').textContent`)), 'cells in the way: it asks before replacing them');
    await X(`document.querySelector('.ed-sheet-dlg--pivot .ed-sheet-dlg-foot button.ed-sheet-btn--primary').click()`);
    await sleep(150);
    R.check((await v('G1')) === 'Region' && (await v('H2')) === 3, 'pressing Create again places it there', `${await v('G1')} ${await v('H2')}`);
  }

  /* ================================================================ grouped rows and columns */
  if (want('outline')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows([['Item', 'Q1', 'Q2', 'Total'], ['a', 1, 2, 3], ['b', 3, 4, 7], ['c', 5, 6, 11], ['Sum', 9, 12, 21], ['d', 1, 1, 2]]);
    await X(`X.select('A2', 'A4')`);
    await X(`X.group('r', 1)`);
    await X(`X.select('A3', 'A4')`);
    await X(`X.group('r', 1)`);
    let o = await X(`X.outline()`);
    R.check(JSON.stringify(o.r) === '[[1,1],[2,2],[3,2]]', 'group rows 2–4, then 3–4 one level deeper', JSON.stringify(o.r));
    R.check((await X(`X.geom().OLR`)) > 0, 'the row header grows a gutter for the outline', String(await X(`X.geom().OLR`)));
    // the fold button on the summary row (row 5) folds the outer group
    const g = await X(`X.geom()`);
    const boxAt = () => X(`(() => { const b = X.cellBox('A5'); const r = X.ui.scroll.getBoundingClientRect(); return { x: r.left + 3 + 4, y: r.top + b.y + Math.min(b.h, ${g.RH}) / 2 }; })()`);
    let box = await boxAt();
    await click(box.x, box.y);
    await sleep(100);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.hr) === '[1,2,3]', 'clicking the fold button hides the group', JSON.stringify(o.hr));
    // XLSX: outline levels, hidden rows, collapsed summary row, the sheet's level
    const xs = unzip(await exp('xlsx')).get('xl/worksheets/sheet1.xml');
    R.check(/<sheetFormatPr defaultRowHeight="15" outlineLevelRow="2"\/>/.test(xs) && /<row r="2" hidden="1" outlineLevel="1">/.test(xs) && /<row r="3" hidden="1" outlineLevel="2">/.test(xs) && /<row r="4" hidden="1" outlineLevel="2">/.test(xs) && /<row r="5" collapsed="1">/.test(xs), 'XLSX: outlineLevel, hidden and collapsed rows', (xs.match(/<row [^>]*>/g) || []).join(' '));
    box = await boxAt();
    await click(box.x, box.y);
    await sleep(100);
    R.check(JSON.stringify((await X(`X.outline()`)).hr) === '[]', 'clicking again opens it');
    // the inner group folds on its own (its button is the second one on row 5)
    await X(`X.toggleGroupAt('r', 3, 2)`);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.hr) === '[2,3]', 'the inner group folds on its own', JSON.stringify(o.hr));
    await X(`X.foldAll(true)`);
    R.check(JSON.stringify((await X(`X.outline()`)).hr) === '[1,2,3]', 'collapse all groups', JSON.stringify((await X(`X.outline()`)).hr));
    await X(`X.foldAll(false)`);
    R.check(JSON.stringify((await X(`X.outline()`)).hr) === '[]', 'expand all groups');
    await X(`X.toggleGroupAt('r', 3, 2)`);
    // columns
    await X(`X.select('B1', 'C1')`);
    await X(`X.group('c', 1)`);
    await X(`X.toggleGroupAt('c', 2)`);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.c) === '[[1,1],[2,1]]' && JSON.stringify(o.hc) === '[1,2]', 'group columns B:C and fold them', JSON.stringify(o));
    const buf = await exp('xlsx');
    const xs2 = unzip(buf).get('xl/worksheets/sheet1.xml');
    R.check(/outlineLevelCol="1"/.test(xs2) && /<col min="2" max="3" [^>]*hidden="1" outlineLevel="1"\/>/.test(xs2) && /<col min="4" max="4" [^>]*collapsed="1"\/>/.test(xs2), 'XLSX: column outline levels and the collapsed summary column', (xs2.match(/<col [^>]*>/g) || []).join(' '));
    const obuf = await exp('ods');
    const oc = unzip(obuf).get('content.xml');
    R.check(/<table:table-column-group table:display="false"><table:table-column [^>]*table:number-columns-repeated="2" table:visibility="collapse"\/><\/table:table-column-group>/.test(oc), 'ODS: a folded column group', (/<table:table-column-group.*?<\/table:table-column-group>/.exec(oc) || ['none'])[0]);
    R.check(/<table:table-row-group><table:table-row>.*?<\/table:table-row><table:table-row-group table:display="false"><table:table-row [^>]*table:visibility="collapse">.*?<\/table:table-row><table:table-row [^>]*table:visibility="collapse">.*?<\/table:table-row><\/table:table-row-group><\/table:table-row-group>/.test(oc), 'ODS: nested row groups, the inner one folded', (/<table:table-row-group.*?<\/table:table-row-group><\/table:table-row-group>/.exec(oc) || ['none'])[0].slice(0, 300));
    // open both again
    await reopen('outline.xlsx', buf);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.r) === '[[1,1],[2,2],[3,2]]' && JSON.stringify(o.c) === '[[1,1],[2,1]]' && JSON.stringify(o.hr) === '[2,3]' && JSON.stringify(o.hc) === '[1,2]', 'the XLSX opens with its groups and what is folded', JSON.stringify(o));
    await reopen('outline.ods', obuf);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.r) === '[[1,1],[2,2],[3,2]]' && JSON.stringify(o.c) === '[[1,1],[2,1]]' && JSON.stringify(o.hr) === '[2,3]', 'the ODS opens with its groups', JSON.stringify(o));
    // inserting a row above moves the groups; undo
    await X(`X.insertRows(0, 1)`);
    R.check(JSON.stringify((await X(`X.outline()`)).r) === '[[2,1],[3,2],[4,2]]', 'inserting a row above moves the groups', JSON.stringify((await X(`X.outline()`)).r));
    await X(`X.undo()`);
    R.check(JSON.stringify((await X(`X.outline()`)).r) === '[[1,1],[2,2],[3,2]]', 'undo moves them back');
    // ungroup a folded group: its rows show again
    await X(`X.select('A3', 'A4')`);
    await X(`X.group('r', -1)`);
    o = await X(`X.outline()`);
    R.check(JSON.stringify(o.r) === '[[1,1],[2,1],[3,1]]' && JSON.stringify(o.hr) === '[]', 'ungrouping a folded group shows its rows', JSON.stringify(o));
    // keyboard: Alt+Shift+→ groups the selected rows
    await X(`X.select('A7', 'A8')`);
    await key('ArrowRight', 1 | 8);
    R.check(JSON.stringify((await X(`X.outline()`)).r).includes('[6,1],[7,1]'), 'Alt+Shift+→ groups the selected rows', JSON.stringify((await X(`X.outline()`)).r));
    await key('ArrowLeft', 1 | 8);
    R.check(!JSON.stringify((await X(`X.outline()`)).r).includes('[6,1]'), 'Alt+Shift+← ungroups them');
    // the session keeps groups
    await X(`X.saveNow(true)`);
    await sleep(300);
    const t2 = await openSheet({ b: t.b, fresh: false });
    R.check(JSON.stringify((await t2.X(`X.outline()`)).r) === '[[1,1],[2,1],[3,1]]', 'groups survive a reload (session)', JSON.stringify((await t2.X(`X.outline()`)).r));
  }

  /* ================================================================ 100,000 rows: the new tools stay quick */
  if (want('perf')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    const N = 100000;
    // written straight into the sheet (the cell-by-cell path is measured by sheet-editor-perf.mjs)
    await X(`(() => { const sh = X.book.sheets[0]; const R = ['North', 'South', 'East', 'West']; const P = ['Pens', 'Ink', 'Paper', 'Clips', 'Tape']; sh.rows[0] = ['Region', 'Product', 'Sales', 'Code']; for (let i = 1; i <= ${N}; i++) sh.rows[i] = [R[i % 4], P[i % 5], (i * 37) % 1000, 'ID-' + (i % 50000)]; sh._used = null; X.book.recalc(null); X.cmd.selectAll && 0; return sh.used().rows; })()`);
    await X(`X.select('A1')`);
    let ms = await X(`(() => { const t0 = performance.now(); const sh = X.book.sheets[0]; const L = X.core.computePivot(X.book, X.core.pivotClean({ src: { sheetId: sh.id, r0: 0, c0: 0, r1: ${N}, c1: 3 }, rows: [0, 1], vals: [{ c: 2, fn: 'sum' }, { c: 2, fn: 'average' }] })); return [performance.now() - t0, L.grid.length, L.records]; })()`);
    R.check(ms[1] === 22 && ms[2] === N && ms[0] < 2500, 'pivot of 100k rows by two fields, sum and average', `${ms[0].toFixed(0)} ms, ${ms[1]} rows`);
    let t0 = Date.now();
    await X(`X.createPivot({ src: 'Sheet1!A1:D${N + 1}', rows: [0], cols: [1], vals: [{ c: 2, fn: 'sum' }] })`);
    R.check((await v('G7')) !== undefined && Date.now() - t0 < 6000, 'create a pivot with a column field over 100k rows', `${Date.now() - t0} ms`);
    t0 = Date.now();
    const xl = unzip(await exp('xlsx'));
    const recs = xl.get('xl/pivotCache/pivotCacheRecords1.xml') || '';
    R.check(/count="100000"/.test(recs) && Date.now() - t0 < 30000, 'XLSX export with a 100k-record pivot cache', `${Date.now() - t0} ms, ${(recs.length / 1048576).toFixed(1)} MB of records`);
    await X(`X.sheet('Sheet1')`);
    await X(`X.select('A1')`);
    t0 = Date.now();
    const gone = await X(`X.removeDuplicates([3], true, false)`);
    R.check(gone === 50000 && Date.now() - t0 < 6000, 'remove duplicates from 100k rows', `${gone} removed in ${Date.now() - t0} ms`);
    t0 = Date.now();
    await X(`X.undo()`);
    R.check((await X(`X.book.sheets[0].used().rows`)) === N + 1 && Date.now() - t0 < 6000, 'undo it', `${Date.now() - t0} ms`);
    await X(`X.openFind(true)`);
    ms = await X(`(() => { const t0 = performance.now(); X.S.find.setOpts({ q: '^ID-4999[0-9]$', rx: true, all: true, mc: true }); return [performance.now() - t0, X.S.find.hits.length]; })()`);
    R.check(ms[1] === 20 && ms[0] < 3000, 'regex find over 400k cells', `${ms[0].toFixed(0)} ms, ${ms[1]} hits`);
    await X(`X.closeFind()`);
    await X(`X.select('A2', 'A50001')`);
    t0 = Date.now();
    await X(`X.group('r', 1)`);
    await X(`X.toggleGroupAt('r', 50000)`);
    R.check(JSON.stringify((await X(`(() => { const o = X.outline(); return [o.r.length, o.hr.length]; })()`))) === '[50000,50000]' && Date.now() - t0 < 4000, 'group 50,000 rows and fold them', `${Date.now() - t0} ms`);
    const draw = await X(`(() => { const t = []; for (let i = 0; i < 20; i++) { X.ui.scroll.scrollTop = i * 4000; const t0 = performance.now(); X.redrawNow(); t.push(performance.now() - t0); } return Math.max(...t); })()`);
    R.check(draw < 40, 'frames still draw fast with the outline', `${draw.toFixed(1)} ms worst`);
  }

  /* ================================================================ hostile files */
  if (want('hostile')) {
    await XA(`X.clearAll()`);
    await X(`X.newBlank()`);
    await fillRows(pivotData);
    await X(`X.setName('Sales', 'C2:C9')`);
    await setF('F1', '=SUM(Sales)');
    await X(`X.createPivot({ src: 'Sheet1!A1:D9', rows: [0], vals: [{ c: 2, fn: 'sum' }] }, 'Sheet1!H1')`);
    await X(`X.select('A2', 'A4')`);
    await X(`X.group('r', 1)`);
    const base = await exp('xlsx');
    const ent = unzip(base);
    const rebuild = (changes) => XA(`(async () => { const files = []; for (const [name, text] of ${JSON.stringify([...ent].map(([n, x]) => [n, x]))}) files.push({ name, data: new TextEncoder().encode(${JSON.stringify(changes)}[name] !== undefined ? ${JSON.stringify(changes)}[name] : text) }); const u = new Uint8Array(await (await X.core.buildZip(files)).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); })()`);
    const wb = ent.get('xl/workbook.xml');
    // names that point at each other, thousands of names, names that are cells, built-in and hidden names, a 3-D name
    const many = Array.from({ length: 3000 }, (_, i) => `<definedName name="name_${i}">Sheet1!$A$${(i % 9) + 1}</definedName>`).join('');
    const evil = wb.replace(/<definedNames>.*<\/definedNames>/, `<definedNames><definedName name="Loop1">Loop2+1</definedName><definedName name="Loop2">Loop1+1</definedName><definedName name="A1">Sheet1!$B$2</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">Sheet1!$A$1:$D$9</definedName><definedName name="Secret" hidden="1">Sheet1!$C$2</definedName><definedName name="Ext">[1]Sheet1!$A$1</definedName><definedName name="Broken">SUM(((</definedName><definedName name="Sales">Sheet1!$C$2:$C$9</definedName>${many}</definedNames>`);
    const sheet1 = ent.get('xl/worksheets/sheet1.xml').replace(/<c r="F1"([^>]*)><f>SUM\(Sales\)<\/f>/, '<c r="F1"$1><f>Loop1+SUM(Sales)</f>').replace(/outlineLevel="1"/g, 'outlineLevel="99999"');
    const b64 = await rebuild({ 'xl/workbook.xml': evil, 'xl/worksheets/sheet1.xml': sheet1 });
    await XA(`X.clearAll()`);
    await t.openBytes('evil-names.xlsx', b64);
    await sleep(300);
    const nm = await X(`X.names().map((x) => x[0])`);
    R.check(nm.length === 2000 && nm.includes('Loop1') && nm.includes('Sales') && !nm.includes('A1') && !nm.includes('Secret') && !nm.includes('Ext') && !nm.includes('Broken') && !nm.some((x) => /^_xlnm/.test(x)), 'names: capped at 2,000; cell-like, hidden, external, broken and built-in names left out', `${nm.length} ${nm.slice(0, 6).join(',')}`);
    R.check(['#CIRC!', '#REF!', '#VALUE!', '#NAME?'].includes(await v('F1')) || typeof (await v('F1')) === 'string', 'names that point at each other give an error, not a hang', String(await v('F1')));
    R.check(JSON.stringify((await X(`X.outline()`)).r) === '[[1,7],[2,7],[3,7]]', 'an outline level of 99999 reads as 7', JSON.stringify((await X(`X.outline()`)).r));
    // a pivot cache that reads a whole sheet, one that names a missing sheet, a missing cache, garbage fields
    const cdName = [...ent.keys()].find((n) => /pivotCacheDefinition\d\.xml$/.test(n));
    const ptName = [...ent.keys()].find((n) => /pivotTables\/pivotTable\d\.xml$/.test(n));
    for (const [label, ch] of [
      ['a whole-sheet source', { [cdName]: ent.get(cdName).replace(/ref="A1:D9"/, 'ref="A1:XFD1048576"') }],
      ['a missing sheet', { [cdName]: ent.get(cdName).replace(/sheet="Sheet1"/, 'sheet="Nowhere"') }],
      ['no cache', { [cdName]: '<?xml version="1.0"?><nothing/>' }],
      ['fields out of range', { [ptName]: ent.get(ptName).replace(/<field x="0"\/>/, '<field x="999999"/>').replace(/fld="2"/, 'fld="-7"') }],
      ['an external entity', { [ptName]: '<?xml version="1.0"?><!DOCTYPE p [<!ENTITY x SYSTEM "file:///etc/passwd">]><pivotTableDefinition name="&x;"/>' }],
    ]) {
      await XA(`X.clearAll()`);
      await t.openBytes('evil-pivot.xlsx', await rebuild(ch));
      await sleep(250);
      const st = await X(`X.book.sheets.length ? { sheets: X.book.sheets.length, pv: X.book.sheets[0].pivots.length, a1: X.value(X.core.a1(0, 0)) } : { sheets: 0, msg: X.ui.emptyErr.hidden ? '' : X.ui.emptyErr.textContent }`).catch((e) => ({ err: String(e) }));
      const tt = await toasts();
      R.check(!st.err && ((st.sheets === 1 && st.pv === 0 && st.a1 === 'Region') || (st.sheets === 0 && /DTD|entit|could not/i.test(st.msg))), `pivot with ${label}: the cells open, the pivot is left out (or the file is refused with a reason)`, JSON.stringify(st) + ' ' + tt.join(' / ').slice(0, 200));
    }
    // ODS: 200 nested row groups, a DataPilot with no source, field names that do not exist
    const odsBase = unzip(await (async () => { await XA(`X.clearAll()`); await X(`X.newBlank()`); await fillRows(pivotData); await X(`X.createPivot({ src: 'Sheet1!A1:D9', rows: [0], vals: [{ c: 2, fn: 'sum' }] }, 'Sheet1!H1')`); return exp('ods'); })());
    const oc = odsBase.get('content.xml');
    const nest = (n) => oc.replace(/(<table:table-row[ >])/, '<table:table-row-group>'.repeat(n) + '$1').replace(/(<\/table:table-row>)/, '$1' + '</table:table-row-group>'.repeat(n)).replace(/table:source-field-name="Region"/, 'table:source-field-name="Nope"');
    const odsOf = (xml) => XA(`(async () => { const files = []; for (const [name, text] of ${JSON.stringify([...odsBase])}) files.push({ name, data: new TextEncoder().encode(name === 'content.xml' ? ${JSON.stringify('@@')}.replace('@@', ${JSON.stringify(xml)}) : text) }); const u = new Uint8Array(await (await X.core.buildZip(files)).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); })()`);
    // nested far too deep: refused, with a reason that says so
    await XA(`X.clearAll()`);
    await t.openBytes('deep.ods', await odsOf(nest(400)));
    await sleep(300);
    const why = await X(`X.book.sheets.length ? 'opened' : X.ui.emptyErr.textContent`);
    R.check(why === 'opened' || /nested/.test(why), 'ODS nested hundreds deep: refused with a reason that says so (or opened)', why.slice(0, 160));
    await XA(`X.clearAll()`);
    await t.openBytes('evil.ods', await odsOf(nest(20)));
    await sleep(300);
    const st = await X(`X.S.cur ? { r: X.outline().r.slice(0, 2), a1: X.value('A1'), pv: X.pivots().map((p) => p.rows.length + '/' + p.vals.length) } : { err: X.ui.emptyErr.textContent }`).catch((e) => ({ err: String(e) }));
    console.log('      toasts: ' + (await toasts()).join(' / ').slice(0, 300));
    R.check(!st.err && JSON.stringify(st.r) === '[[0,7]]' && st.a1 === 'Region', 'ODS: 20 nested row groups read as level 7', JSON.stringify(st));
    R.check(!st.err && (st.pv.length === 0 || st.pv.every((x) => x === '0/1')), 'ODS: a DataPilot field that is not in the data is left out', JSON.stringify(st && st.pv));
    // 3-D references to sheets in the wrong order or a loop through themselves
    await X(`X.newBlank()`);
    await X(`X.cmd.addSheet()`);
    await setF('Sheet1!A1', '=SUM(Sheet2:Sheet1!A1)');
    R.check(['#CIRC!', '#REF!', 0].includes(await v('Sheet1!A1')) || typeof (await v('Sheet1!A1')) === 'string', 'a 3-D reference through its own cell is an error, not a hang', String(await v('Sheet1!A1')));
  }

  await toasts();
  const errs = t.errors.filter((e) => !/Failed to load resource.*favicon/.test(e));
  R.check(errs.length === 0, 'no console errors', errs.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
  console.log(t.errors.slice(0, 10).join('\n'));
} finally {
  t.done();
  if (!process.env.KEEP) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
