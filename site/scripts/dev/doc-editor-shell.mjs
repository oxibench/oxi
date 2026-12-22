// Document editor inside the real app shell (#/t/doc-editor), the same checks editors-shell-check.mjs makes for the
// audio and video editors: mounts in .sx-editor-mount and fills the viewport, back button, files dropped or pasted
// anywhere on the page land in the editor (ctx.acceptFiles), Esc, and no console errors. Desktop and phone, dark.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-shell.mjs
import { launch, reporter, BASE, H, sleep } from './doc-editor-lib.mjs';

const t = reporter('doc-editor in the shell');
const tool = 'doc-editor';
const MD = '# Dropped notes\n\nSome **bold** words.\n\n- one\n- two\n';

for (const [W, HH, mobile] of [[1440, 900, false], [390, 844, true]]) {
  const b = await launch({ width: W, height: HH, mobile, scheme: 'dark' });
  const tag = `@${W}`;
  try {
    // Come from the home page so "back" has somewhere to go.
    await b.goto(BASE + '?mode=simple#/');
    await sleep(1200);
    await b.ev(`indexedDB.deleteDatabase('oxibench-doc-editor'), true`);
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    await b.until(`document.querySelector('.ed-doc') && ${H}`, 20000, 'mount');
    await sleep(500);
    t.ok(`${tag}: the editor opens inside .sx-editor-mount`, await b.ev(`!!document.querySelector('.sx-editor-mount .ed-doc')`));
    const fit = await b.ev(`(() => { const m = document.querySelector('.sx-editor-mount'); const r = m.getBoundingClientRect(); const e = document.querySelector('.ed-doc').getBoundingClientRect(); return { top: r.top, h: r.height, eh: e.height, vh: innerHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
    t.ok(`${tag}: fills the viewport under the nav and does not scroll the page`, Math.abs(fit.top + fit.h - fit.vh) <= 1 && Math.abs(fit.eh - fit.h) <= 1 && fit.sw <= fit.cw, fit);
    t.ok(`${tag}: "‹ Tools" back button is shown`, await b.ev(`(() => { const e = document.querySelector('.ed-doc-back'); return !!e && e.getBoundingClientRect().width > 0; })()`));

    // Drop a document anywhere on the page (shell -> ctx.acceptFiles -> editor).
    await b.ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(MD)}], 'dropped.md', { type: 'text/markdown' })); for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); return 1; })()`);
    await b.until(`${H}.state.open && ${H}.state.name === 'dropped' && document.querySelector('.ed-doc-content h1')`, 60000, 'dropped document');
    t.ok(`${tag}: a document dropped anywhere on the page opens in the editor`, await b.ev(`/<h1 id="dropped-notes">Dropped notes<\\/h1><p>Some <strong>bold<\\/strong> words.<\\/p><ul><li>one<\\/li><li>two<\\/li><\\/ul>/.test(${H}.html())`), await b.ev(`${H}.html()`));

    // Paste a picture anywhere on the page: it goes into the document.
    const n0 = await b.ev(`document.querySelectorAll('.ed-doc-content img').length`);
    await b.ev(`(async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 40; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 64, 40); const blob = await new Promise(r => c.toBlob(r, 'image/png')); const dt = new DataTransfer(); dt.items.add(new File([blob], 'pasted.png', { type: 'image/png' })); document.activeElement && document.activeElement.blur && document.activeElement.blur(); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
    await b.until(`document.querySelectorAll('.ed-doc-content img').length > ${n0}`, 10000, 'pasted picture');
    t.ok(`${tag}: a picture pasted anywhere on the page goes into the document`, await b.ev(`(() => { const i = document.querySelector('.ed-doc-content img'); return !!i && i.src.startsWith('blob:'); })()`));
    await sleep(400);

    // Esc: a selected picture deselects and stays; with the caret in the page Esc leaves typing; then Esc leaves the editor.
    await b.ev(`(document.querySelectorAll('.sx-toast').forEach(x => x.remove()), true)`);
    const img = await b.center('.ed-doc-content img');
    if (mobile) await b.tap(img.x, img.y); else await b.click(img.x, img.y);
    await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000, 'picture selected');
    await b.key('Escape');
    await sleep(300);
    t.ok(`${tag}: Esc with a picture selected deselects it and stays in the editor`, await b.ev(`document.querySelector('.ed-doc-imgbar').hidden && location.hash.includes('${tool}')`));
    await b.key('Escape');
    await sleep(300);
    t.ok(`${tag}: Esc while typing in the page only leaves the text (the shell's rule for typing)`, await b.ev(`location.hash.includes('${tool}') && !document.querySelector('.ed-doc-content').contains(document.activeElement)`));
    await b.key('Escape');
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
    t.ok(`${tag}: Esc with nothing to dismiss leaves the editor`, !(await b.ev(`location.hash.includes('${tool}')`)), await b.ev('location.hash'));
    t.ok(`${tag}: leaving saved the document for next time`, await b.ev(`new Promise(res => { const q = indexedDB.open('oxibench-doc-editor'); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').getAll(); g.onsuccess = () => { res(g.result.some((x) => /Dropped notes/.test(x.html))); q.result.close(); }; g.onerror = () => res(false); }; q.onerror = () => res(false); })`));

    // Back button, after coming back (the document is restored).
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    await b.until(`document.querySelector('.ed-doc') && ${H} && ${H}.state.open`, 20000, 'remount with restore');
    t.ok(`${tag}: coming back restores the document`, await b.ev(`/Dropped notes/.test(${H}.html()) && document.querySelectorAll('.ed-doc-content img').length === 1`));
    await sleep(300);
    await b.ev(`(document.querySelector('.ed-doc-back').click(), 1)`);
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
    t.ok(`${tag}: the back button leaves the editor`, !(await b.ev(`location.hash.includes('${tool}')`)), await b.ev('location.hash'));
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
    t.ok(`${tag}: leaving removes the editor from the page`, !(await b.ev(`!!document.querySelector('.ed-doc')`)));
    const errs = b.errors.filter((e) => !/favicon/.test(e));
    t.ok(`${tag}: no console errors`, errs.length === 0, errs.slice(0, 3));
  } catch (e) {
    t.ok(`${tag}: script ran`, false, String((e && e.stack) || e).slice(0, 400));
  } finally {
    b.close();
  }
}
t.done();
