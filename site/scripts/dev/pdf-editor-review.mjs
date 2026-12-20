// PDF editor: review tools. Find text (⌘F, results by page with snippets, next/previous, badges on pages, your own
// notes found too), sticky notes (placed with a click, written in the side panel, exported as real /Text comments
// at the right spot), underline and strike-out (exported as lines), and page numbers on export.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-review.mjs
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 500)}`); if (ok) passes++; else fails++; };
const META = 4, SHIFT = 8;

const b = await startEditor({ width: 1440, height: 900, clearDb: true });
const ev = (x) => b.ev(x);
const setFind = async (q) => { await ev(`(() => { const i = document.querySelector('.ed-pdf-find-in'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(260); await b.until(`!/Searching/.test(document.querySelector('.ed-pdf-find-count').textContent)`, 20000, 'search'); };
const curPage = () => ev(`(() => { const s = document.querySelector('.ed-pdf-strip-item.is-cur .ed-pdf-strip-num'); return s ? Number(s.textContent) : 0; })()`);
const openExport = async () => { await b.key('e', { code: 'KeyE', modifiers: META }); await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 5000, 'export dialog'); };

try {
  await ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x => /sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000, 'sample');

  /* ---------------------------------------------------------------- find */
  await b.key('f', { code: 'KeyF', modifiers: META });
  await b.until(`document.querySelector('.ed-pdf-find:not([hidden])') && document.activeElement === document.querySelector('.ed-pdf-find-in')`, 3000, 'find bar');
  check('⌘F opens the find bar with its box focused', true);
  await setFind('sample page 4');
  check('one page matches "sample page 4", with a snippet that marks the words', await ev(`document.querySelectorAll('.ed-pdf-find-hit').length === 1 && /Page 4/.test(document.querySelector('.ed-pdf-find-hit').textContent) && /sample page 4/i.test(document.querySelector('.ed-pdf-find-hit mark').textContent)`), await ev(`document.querySelector('.ed-pdf-find').textContent`));
  check('the matching page gets a badge in the page grid', await ev(`[...document.querySelectorAll('.ed-pdf-thumb-card.has-hit')].length === 1 && document.querySelectorAll('.ed-pdf-thumb')[3].querySelector('.ed-pdf-thumb-card').dataset.hits === '1'`));
  await setFind('OXIBENCH');
  check('search ignores case: all 6 pages match, and the count says so', await ev(`document.querySelectorAll('.ed-pdf-find-hit').length === 6 && /of 6 pages/.test(document.querySelector('.ed-pdf-find-count').textContent)`), await ev(`document.querySelector('.ed-pdf-find-count').textContent`));
  await b.key('Enter', { code: 'Enter' });
  await sleep(300);
  check('Enter opens the first page with a match', await ev(`document.querySelector('.ed-pdf').dataset.edView`) === 'page' && (await curPage()) === 1, await curPage());
  await b.key('Enter', { code: 'Enter' });
  await sleep(250);
  check('Enter again goes to the next page with a match', (await curPage()) === 2);
  await b.key('Enter', { code: 'Enter', modifiers: SHIFT });
  await sleep(250);
  check('Shift+Enter goes back', (await curPage()) === 1);
  await ev(`document.querySelectorAll('.ed-pdf-find-hit')[4].click()`);
  await sleep(250);
  check('clicking a result opens that page', (await curPage()) === 5);
  check('the page strip shows badges too', await ev(`document.querySelectorAll('.ed-pdf-strip-item.has-hit').length === 6`));
  await setFind('zzzz-not-there');
  check('no match says so', await ev(`/No matches/.test(document.querySelector('.ed-pdf-find-count').textContent) && /Nothing matches/.test(document.querySelector('.ed-pdf-find-list').textContent)`));
  await b.key('Escape', { code: 'Escape' });
  await sleep(150);
  check('Esc closes the find bar and clears the badges, staying on the page', await ev(`document.querySelector('.ed-pdf-find').hidden && !document.querySelector('.has-hit') && document.querySelector('.ed-pdf').dataset.edView === 'page'`));

  /* ---------------------------------------------------------------- notes */
  await ev(`[...document.querySelectorAll('.ed-pdf-strip-item')][0].click()`);
  await sleep(300);
  await b.key('n', { code: 'KeyN' });
  await sleep(100);
  check('N picks the Note tool', await ev(`document.querySelector('.ed-pdf').dataset.tool === 'note'`));
  const sheet = await rect(b, '.ed-pdf-sheet');
  const k = sheet.w / 612;
  const px = 400, py = 300; // points from the top-left
  await b.click(sheet.x + px * k, sheet.y + py * k);
  await b.until(`document.activeElement && document.activeElement.classList.contains('ed-pdf-notein')`, 3000, 'note text box');
  check('a click places a note and puts the caret in its text box', true);
  await b.type('Check this figure');
  await sleep(200);
  const notes = await ev(`(() => { const t = [...document.querySelectorAll('.ed-pdf-ann-layer .ed-pdf-an-note')]; return t.length; })()`);
  check('the note shows on the page as an icon', notes === 1);
  check('the note is selected with a box, without resize or rotate handles', await ev(`document.querySelectorAll('.ed-pdf-ann-handles [data-handle]').length === 0 && document.querySelectorAll('.ed-pdf-ann-handles rect').length === 1`));
  await b.key('z', { code: 'KeyZ', modifiers: META });
  await sleep(150);
  await b.key('z', { code: 'KeyZ', modifiers: META | SHIFT });
  await sleep(150);
  check('typing in a note undoes as one step, and redo brings the text back', await ev(`document.querySelector('.ed-pdf-an-note title') && document.querySelector('.ed-pdf-an-note title').textContent === 'Check this figure'`), await ev(`(document.querySelector('.ed-pdf-an-note title') || {}).textContent`));
  await b.key('f', { code: 'KeyF', modifiers: META });
  await setFind('this figure');
  check('find also searches your notes', await ev(`document.querySelectorAll('.ed-pdf-find-hit').length === 1 && /Your text/.test(document.querySelector('.ed-pdf-find-hit').textContent)`), await ev(`document.querySelector('.ed-pdf-find-list').textContent`));
  await b.key('Escape', { code: 'Escape' });

  /* ---------------------------------------------------------------- underline and strike-out */
  await ev(`document.activeElement.blur(), true`);
  await b.key('Escape', { code: 'Escape' });
  await b.key('y', { code: 'KeyY' });
  await b.drag(sheet.x + 48 * k, sheet.y + 40 * k, sheet.x + 330 * k, sheet.y + 66 * k);
  await sleep(150);
  await b.key('k', { code: 'KeyK' });
  await b.drag(sheet.x + 48 * k, sheet.y + 210 * k, sheet.x + 120 * k, sheet.y + 270 * k);
  await sleep(150);
  check('Y draws an underline and K a strike-out over a dragged box', await ev(`document.querySelectorAll('.ed-pdf-ann-layer .ed-pdf-an-underline line').length === 1 && document.querySelectorAll('.ed-pdf-ann-layer .ed-pdf-an-strike line').length === 1`));
  check('the underline sits at the bottom of its box, the strike-out in the middle', await ev(`(() => { const u = document.querySelector('.ed-pdf-ann-layer .ed-pdf-an-underline line'), s = document.querySelector('.ed-pdf-ann-layer .ed-pdf-an-strike line'); return Number(u.getAttribute('y1')) > 10 && Math.abs(Number(s.getAttribute('y1'))) < 0.01; })()`));

  /* ---------------------------------------------------------------- export: notes, lines, page numbers */
  await b.key('v', { code: 'KeyV' });
  await openExport();
  check('the export dialog says the note becomes a comment', await ev(`/1 note become comments/.test(document.querySelector('dialog[open]').textContent)`), await ev(`document.querySelector('dialog[open]').textContent`));
  await ev(`document.querySelector('#ed-pdf-num').click()`);
  await sleep(50);
  await ev(`[...document.querySelectorAll('dialog[open] .ed-pdf-numopts button')].find(x => x.dataset.v === 'bottom-right').click()`);
  await ev(`[...document.querySelectorAll('dialog[open] .ed-pdf-numopts button')].find(x => x.dataset.v === 'Page {n} of {total}').click()`);
  await ev(`[...document.querySelectorAll('dialog[open] button')].find(x => x.textContent.trim() === 'Export and download').click()`);
  await b.until(`window.__dl.length === 1 || document.querySelector('dialog[open] .sx-msg--err')`, 60000, 'export done');
  check('export finishes and says the pages are numbered', await ev(`/numbered/.test((document.querySelector('dialog[open] .ed-pdf-done') || {}).textContent || '')`), await ev(`document.querySelector('dialog[open]').textContent`));
  const out = await ev(`(async () => {
    const I = OXI_PDF_CORE._internal; const bytes = new Uint8Array(await window.__dl[0].blob.arrayBuffer());
    const doc = await I.openDoc(bytes); const R = (v) => doc.resolve(v); const pages = doc.pages();
    const str = (v) => v instanceof I.PdfString ? Array.from(v.bytes).map((c) => String.fromCharCode(c)).join('') : null;
    const ann = (R(pages[0].dict.get('Annots')) || []).map(R).filter((d) => d instanceof I.PdfDict).map((d) => ({ sub: R(d.get('Subtype')) && R(d.get('Subtype')).v, text: str(R(d.get('Contents'))), rect: (R(d.get('Rect')) || []).map((x) => Math.round(R(x))) }));
    let content = '';
    const cv = R(pages[0].dict.get('Contents')); for (const c of (Array.isArray(cv) ? cv : [cv])) { const st = R(c); if (st && st.dict) content += new TextDecoder('latin1').decode(await I.decodeStream(doc, st, { left: 5e7 })) + '\\n'; }
    const text = (await OXI_PDF_LIB.extractText(bytes)).pages;
    const rg = [...content.matchAll(/([\\d.]+) ([\\d.]+) ([\\d.]+) RG/g)].map((m) => [+m[1], +m[2], +m[3]]);
    const near = (c) => rg.some((x) => x.every((v, i) => Math.abs(v - c[i] / 255) < 0.01));
    return { ann, text, rg, blue: near([29, 78, 216]), red: near([220, 38, 38]) };
  })()`);
  const note = out.ann.find((a) => a.sub === 'Text');
  check('the note is a real /Text comment with its words', note && note.text === 'Check this figure', out.ann);
  // the icon's tail (its bottom-left corner) is where the click was: x 400, 300 pt from the top
  check('the comment sits where it was put (its tail on the click point)', note && Math.abs(note.rect[0] - 400) <= 1 && Math.abs(note.rect[1] - (792 - 300)) <= 1 && Math.abs(note.rect[2] - 422) <= 1 && Math.abs(note.rect[3] - (792 - 278)) <= 1, note);
  check('underline and strike-out are drawn as blue and red lines in the page', out.blue && out.red, out);
  check('every page carries "Page n of 6"', out.text.every((t, i) => t.includes(`Page ${i + 1} of 6`)), out.text.map((t) => t.slice(-30)));
  await ev(`document.querySelector('dialog[open]').close(), true`);

  /* ---------------------------------------------------------------- flatten: notes are left out, with a warning */
  await openExport();
  await ev(`[...document.querySelectorAll('dialog[open] .ed-pdf-segs button')].find(x => /Flatten to images/.test(x.textContent)).click()`);
  check('flattening to pictures warns that notes are left out', await ev(`/1 note will be left out/.test(document.querySelector('dialog[open]').textContent)`));
  await ev(`document.querySelector('dialog[open]').close(), true`);
  check('no page errors', b.errors.length === 0, b.errors);
} catch (e) {
  check('suite ran to the end', false, String(e && e.stack || e));
} finally {
  b.close();
}

/* ---------------------------------------------------------------- phone: find from the top bar, the list folds away */
const p = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true });
try {
  await p.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x => /sample/i.test(x.textContent)).click()`);
  await p.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000, 'sample (phone)');
  const fb = await rect(p, '.ed-pdf-findbtn');
  check('phone: the find button stays in the top bar', fb && fb.w >= 36 && fb.x + fb.w <= 390, fb);
  await p.click(fb.cx, fb.cy);
  await p.until(`document.querySelector('.ed-pdf-find:not([hidden])')`, 3000, 'phone find');
  await p.ev(`(() => { const i = document.querySelector('.ed-pdf-find-in'); i.value = 'sample page'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await p.until(`document.querySelectorAll('.ed-pdf-find-hit').length === 6`, 20000, 'phone results');
  const box = await rect(p, '.ed-pdf-find-in');
  check('phone: the search box gets most of the width (the count goes under it)', box.w >= 200, box);
  await p.ev(`document.querySelectorAll('.ed-pdf-find-hit')[2].click()`);
  await sleep(400);
  check('phone: picking a result opens the page and folds the list away so the page shows', await p.ev(`document.querySelector('.ed-pdf').dataset.edView === 'page' && document.querySelector('.ed-pdf-find-list').getBoundingClientRect().height === 0 && document.activeElement !== document.querySelector('.ed-pdf-find-in')`));
  await p.ev(`[...document.querySelectorAll('.ed-pdf-find-bar button')].find(x => /Next page/.test(x.getAttribute('aria-label'))).click()`);
  await sleep(300);
  check('phone: the arrow steps to the next page with a match', await p.ev(`document.querySelector('.ed-pdf-strip-item.is-cur .ed-pdf-strip-num').textContent === '4'`));
  check('phone: no sideways scroll, no page errors', (await p.ev(`document.documentElement.scrollWidth`)) <= 390 && p.errors.length === 0, p.errors);
} catch (e) {
  check('phone part ran to the end', false, String(e && e.stack || e));
} finally {
  p.close();
  console.log(`\npdf-editor review: ${passes} passed, ${fails} failed`);
  process.exitCode = fails ? 1 : 0;
}
