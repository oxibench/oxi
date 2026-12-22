// The spreadsheet editor inside the real app shell (#/t/sheet-editor), desktop and phone: it fills the space under the nav,
// has the "‹ Tools" back button, takes files dropped or pasted anywhere on the page (shell → ctx.acceptFiles), Esc first
// collapses a range and then leaves, the back button leaves, and nothing logs an error. Fixtures are generated in the page.
//   PORT=8155 node site/scripts/dev/sheet-editor-shell.mjs [shotDir]
//   (also run by: node site/scripts/dev/editors-shell-check.mjs sheet-editor)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { launch } from './video-editor-cdp.mjs';
import { sleep, reporter } from './video-editor-helpers.mjs';
import { BASE } from './sheet-editor-lib.mjs';

const tool = 'sheet-editor', root = '.ed-sheet', backSel = '.ed-sheet-back';
const shotArg = process.argv[2] === tool ? process.argv[3] : process.argv[2];
const shots = shotArg || path.join(os.homedir(), '.cache/oxi-shots');
fs.mkdirSync(shots, { recursive: true });
const R = reporter(); const { check } = R;
const X = (b, expr) => b.ev(`(() => { const X = document.querySelector('.sx-editor-mount').oxiSheet; return (${expr}); })()`);

for (const [W, H, mobile] of [[1440, 900, false], [390, 844, true]]) {
  const b = await launch({ width: W, height: H, mobile, dark: true });
  const errors = [];
  b.logs.push = ((o) => function (...a) { for (const x of a) errors.push(typeof x === 'string' ? x : JSON.stringify(x).slice(0, 300)); return o.apply(this, a); })(b.logs.push);
  const tag = `${tool} @${W}`;
  const waitEditor = async () => { for (let i = 0; i < 120; i++) { if (await b.ev(`!!document.querySelector('.sx-editor-mount ${root}[data-ready="true"]')`)) return true; await sleep(150); } return false; };
  try {
    await b.send('Page.navigate', { url: BASE + '?mode=simple#/' }); await sleep(1500);
    await b.ev(`new Promise((res) => { const r = indexedDB.deleteDatabase('oxibench-sheet-editor'); r.onsuccess = r.onerror = r.onblocked = () => res(true); })`);
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    check(await waitEditor(), `${tag}: the editor opens inside .sx-editor-mount`);
    const fit = await b.ev(`(() => { const m = document.querySelector('.sx-editor-mount'); const r = m.getBoundingClientRect(); const e = document.querySelector('${root}').getBoundingClientRect(); return { top: r.top, h: r.height, eb: e.bottom, vh: innerHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
    check(Math.abs(fit.top + fit.h - fit.vh) <= 1 && Math.abs(fit.eb - fit.vh) <= 1 && fit.sw <= fit.cw, `${tag}: fills the viewport under the nav and does not scroll the page`, JSON.stringify(fit));
    await b.shot(path.join(shots, `shell-${tool}-${W}-empty.png`));
    check(await b.ev(`!!document.querySelector(${JSON.stringify(backSel)})`), `${tag}: "‹ Tools" back button is shown`);
    // drop a CSV anywhere on the page
    await b.ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File(['City,People\\nOslo,709000\\nBergen,291000\\n'], 'cities.csv', { type: 'text/csv' })); for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); return 1; })()`);
    let ok = false; for (let i = 0; i < 100 && !ok; i++) { ok = await X(b, `X.book.sheets.length === 1 && X.value('B2') === 709000`).catch(() => false); if (!ok) await sleep(150); }
    check(ok, `${tag}: a file dropped anywhere on the page lands in the editor`);
    // paste a second file anywhere: it arrives as a new sheet
    await b.ev(`(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); const dt = new DataTransfer(); dt.items.add(new File(['Name\\tScore\\nAnn\\t9\\n'], 'scores.tsv', { type: 'text/tab-separated-values' })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
    let n = 1; for (let i = 0; i < 100 && n === 1; i++) { await sleep(150); n = await X(b, `X.book.sheets.length`); }
    check(n === 2 && (await X(b, `X.S.cur.name`)) === 'scores', `${tag}: a file pasted anywhere on the page lands in the editor (as a new sheet)`, `${n} sheets`);
    await sleep(500);
    await b.shot(path.join(shots, `shell-${tool}-${W}-loaded.png`));
    // Esc: a range collapses first, then the editor leaves
    await X(b, `(X.select('A1', 'B2'), true)`);
    await sleep(150);
    const esc = async () => { await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(400); };
    await esc();
    const stayed = await b.ev(`location.hash.includes('${tool}') && !!document.querySelector('${root}')`);
    const sel = await X(b, `[X.S.ar, X.S.ac, X.S.er, X.S.ec].join()`).catch(() => '');
    check(stayed && sel === '0,0,0,0', `${tag}: Esc with a range selected collapses it and stays in the editor`, sel);
    await esc();
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
    check(!(await b.ev(`location.hash.includes('${tool}')`)), `${tag}: Esc with nothing to dismiss leaves the editor`, await b.ev('location.hash'));
    // coming back restores the session; the back button leaves
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    await waitEditor(); await sleep(500);
    check((await X(b, `X.book.sheets.length`).catch(() => 0)) === 2, `${tag}: coming back restores the workbook`);
    const clicked = await b.ev(`(() => { const e = document.querySelector(${JSON.stringify(backSel)}); if (!e) return false; e.click(); return true; })()`);
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
    check(clicked && !(await b.ev(`location.hash.includes('${tool}')`)), `${tag}: the back button leaves the editor`, await b.ev('location.hash'));
    const errs = errors.filter((e) => !/favicon|Failed to load resource|ERR_/.test(e));
    check(errs.length === 0, `${tag}: no console errors`, errs.slice(0, 3).join(' | '));
  } catch (e) { check(false, `${tag}: script error`, String((e && e.stack) || e).slice(0, 400)); }
  finally { b.close(); }
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exitCode = R.fails ? 1 : 0;
if (import.meta.url === `file://${process.argv[1]}`) process.exit(process.exitCode);
