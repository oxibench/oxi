// PDF tool tests, part 1: merge, split, rotate. Each opens the tool at #/t/<id>, feeds generated PDFs the way a user
// does (drop), runs the action, and checks the produced PDF with an independent reader (tools-pdf-lib.mjs) and,
// where it helps, with the Rust engine in the page.
import { mkPdf, readPdf, unzip, openTool, dropFiles, pdfBlobs, blobs, clearBlobs, click, text, setValue, run, status, resultNames, legacyPanels, railBtn, engineProbe } from './tools-pdf-lib.mjs';

const texts = (pdf) => pdf.pages.map((p) => p.text.trim());
const doc = (label, n, extra = {}) => mkPdf(Array.from({ length: n }, (_, i) => ({ text: `${label} ${i + 1}`, ...(typeof extra === 'function' ? extra(i) : extra) })));

async function standardChecks(T, p, name, id) {
  T.ok(`${name}: no legacy panels`, (await legacyPanels(p)) === 0);
  T.ok(`${name}: no console errors`, p.errors.length === 0, JSON.stringify(p.errors.slice(0, 3)));
  const q = await p.ev(`!!document.querySelector('.sx-wb__rail .sx-act--rail') || !!document.querySelector('.sx-actionbar')`);
  T.ok(`${name}: primary action present`, q === true);
}

async function narrow(T, p, name) {
  await p.setSize(390, 844, true);
  await p.sleep(400);
  const o = await p.overflow();
  T.ok(`${name}: no horizontal overflow at 390 px`, o.sw <= o.vw + 1 && o.bad.length === 0, JSON.stringify(o));
  await p.setSize(1440, 1000, false);
  await p.sleep(300);
}

export async function merge(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-merge');
  T.ok('merge: empty state has a drop zone with a sample button', await p.ev(`!!document.querySelector('.sx-file') && /Try a sample/.test(document.querySelector('.sx-file').innerText)`));
  T.ok('merge: action disabled when empty', (await railBtn(p)).disabled === true);
  const A = doc('Alpha', 3), B = doc('Bravo', 2, { w: 792, h: 612 }), C = doc('Charlie', 1);
  await dropFiles(p, [{ name: 'a.pdf', data: A }, { name: 'b.pdf', data: B }, { name: 'c.pdf', data: C }]);
  await p.sleep(1500);
  const rows = await p.ev(`[...document.querySelectorAll('.pt-row')].map((r) => r.querySelector('.pt-name').textContent + ' | ' + r.querySelector('.pt-meta').textContent)`);
  T.ok('merge: three rows with page counts and sizes', rows.length === 3 && /3 pages/.test(rows[0]) && /2 pages/.test(rows[1]) && /1 page ·/.test(rows[2]), JSON.stringify(rows));
  T.ok('merge: primary label counts files and pages', /Merge 3 PDFs · 6 pages/.test((await railBtn(p)).label), JSON.stringify(await railBtn(p)));
  T.ok('merge: first-page thumbnails render', await (async () => { for (let i = 0; i < 20; i++) { if (await p.ev(`document.querySelectorAll('.pt-row .pt-thumb img').length === 3`)) return true; await p.sleep(400); } return false; })());

  // reorder with the keyboard: move Charlie (row 3) to the top
  await p.ev(`document.querySelectorAll('.pt-row .pt-grip')[2].focus()`);
  await p.key('ArrowUp', { code: 38 }); await p.sleep(80);
  await p.key('ArrowUp', { code: 38 }); await p.sleep(150);
  const order1 = await p.ev(`[...document.querySelectorAll('.pt-row .pt-name')].map((e) => e.textContent)`);
  T.ok('merge: keyboard reorder (Arrow keys on the handle)', JSON.stringify(order1) === JSON.stringify(['1. c.pdf', '2. a.pdf', '3. b.pdf']), JSON.stringify(order1));
  T.ok('merge: handle keeps focus after a move', await p.ev(`document.activeElement?.classList.contains('pt-grip')`));

  // reorder by dragging (pointer events): move b.pdf (row 3) above a.pdf
  await p.ev(`(() => { const rows = [...document.querySelectorAll('.pt-row')]; const g = rows[2].querySelector('.pt-grip'); const r1 = rows[1].getBoundingClientRect();
    const ev = (t, y) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, clientX: 100, clientY: y, button: 0, isPrimary: true }));
    const g0 = g.getBoundingClientRect(); ev('pointerdown', g0.top + 10); ev('pointermove', r1.top + 4); ev('pointerup', r1.top + 4); })()`);
  await p.sleep(200);
  const order2 = await p.ev(`[...document.querySelectorAll('.pt-row .pt-name')].map((e) => e.textContent)`);
  T.ok('merge: drag the handle to reorder', JSON.stringify(order2) === JSON.stringify(['1. c.pdf', '2. b.pdf', '3. a.pdf']), JSON.stringify(order2));
  await click(p, '.pt-tools .btn:nth-child(2)'); // Reverse
  await p.sleep(150);
  const order3 = await p.ev(`[...document.querySelectorAll('.pt-row .pt-name')].map((e) => e.textContent)`);
  T.ok('merge: Reverse button', JSON.stringify(order3) === JSON.stringify(['1. a.pdf', '2. b.pdf', '3. c.pdf']), JSON.stringify(order3));
  await click(p, '.pt-tools .btn:nth-child(1)'); // Sort A-Z: already sorted
  await p.ev(`document.querySelectorAll('.pt-row .pt-grip')[2].focus()`);
  await p.key('Home', { code: 36 }); await p.sleep(150);
  T.ok('merge: Home moves a row to the top', (await p.ev(`document.querySelector('.pt-row .pt-name').textContent`)) === '1. c.pdf');

  // per-file page range: a.pdf (now row 2) uses pages 2-3 only
  await setValue(p, '.pt-row:nth-child(2) .pt-range', '9');
  T.ok('merge: out-of-range page shows an error and disables the action', /out of range/.test(await text(p, '.pt-row:nth-child(2) .pt-err')) && (await railBtn(p)).disabled === true);
  await setValue(p, '.pt-row:nth-child(2) .pt-range', '2-3');
  T.ok('merge: valid range clears the error and counts pages', (await railBtn(p)).disabled === false && /Merge 3 PDFs · 5 pages/.test((await railBtn(p)).label) && /2 selected/.test(await text(p, '.pt-row:nth-child(2) .pt-meta')), JSON.stringify(await railBtn(p)));
  await setValue(p, '.sx-sec--opts input[type=text]', 'my book.pdf');
  await clearBlobs(p);
  await run(p);
  const outs = await pdfBlobs(p);
  const out = outs.length ? readPdf(outs[outs.length - 1]) : null;
  T.ok('merge: produced one PDF', Boolean(out) && out.header.startsWith('%PDF-'), `blobs=${outs.length}`);
  if (out) {
    const marks = [...out.raw.matchAll(/\/Title <([0-9A-Fa-f]*)>\s*\/Parent \d+ 0 R\s*\/Dest \[(\d+) 0 R \/Fit\]/g)].map((m) => {
      const h = Buffer.from(m[1], 'hex');
      return [h[0] === 0xfe && h[1] === 0xff ? h.subarray(2).swap16().toString('utf16le') : h.toString('latin1'), out.pages.findIndex((pg) => pg.id === Number(m[2])) + 1];
    });
    T.ok('merge: one bookmark per file, named after it, pointing at its first page', /\/Type \/Outlines/.test(out.raw) && /\/PageMode \/UseOutlines/.test(out.raw) && JSON.stringify(marks) === JSON.stringify([['c', 1], ['a', 2], ['b', 4]]), JSON.stringify(marks));
    T.ok('merge: 5 pages in the chosen order (Charlie 1, Alpha 2, Alpha 3, Bravo 1, Bravo 2)', JSON.stringify(texts(out)) === JSON.stringify(['Charlie 1', 'Alpha 2', 'Alpha 3', 'Bravo 1', 'Bravo 2']), JSON.stringify(texts(out)));
    T.ok('merge: landscape page sizes kept (612x792 ×3, 792x612 ×2)', JSON.stringify(out.pages.map((x) => `${x.w}x${x.h}`)) === JSON.stringify(['612x792', '612x792', '612x792', '792x612', '792x612']), JSON.stringify(out.pages.map((x) => `${x.w}x${x.h}`)));
    const eng = await engineProbe(p, outs[outs.length - 1]);
    T.ok('merge: the Rust engine reads the result and finds the same text', eng.ok && ['Charlie 1', 'Alpha 2', 'Alpha 3', 'Bravo 1', 'Bravo 2'].every((t) => eng.text.includes(t)) && !eng.text.includes('Alpha 1'), eng.error || eng.text.slice(0, 120));
  }
  const names = await resultNames(p);
  T.ok('merge: result list names the file from the File name option', names.length === 1 && names[0] === 'my book.pdf', JSON.stringify(names));
  T.ok('merge: result shows the page count title', /Merged 3 PDFs into 5 pages/.test(await text(p, '.sx-res__title')), await text(p, '.sx-res__title'));
  await p.ev(`(() => { const c = document.querySelector('.sx-sec--opts input[data-opt=bookmarks]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await clearBlobs(p);
  await run(p);
  const plain = (await pdfBlobs(p)).pop();
  T.ok('merge: with bookmarks off there is no outline', plain && !/\/Outlines/.test(Buffer.from(plain).toString('latin1')) && readPdf(plain).pages.length === 5);
  await p.ev(`(() => { const c = document.querySelector('.sx-sec--opts input[data-opt=bookmarks]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  T.ok('merge: result has Download and Use in…', await p.ev(`/Download/.test(document.querySelector('.sx-res')?.innerText) && /Use in/.test(document.querySelector('.sx-res')?.innerText)`));
  await standardChecks(T, p, 'merge');

  // problem files
  await click(p, '.pt-tools .btn:nth-child(3)'); // Clear all
  T.ok('merge: Clear all empties the list and disables the action', (await p.ev(`document.querySelectorAll('.pt-row').length`)) === 0 && (await railBtn(p)).disabled === true);
  const enc = mkPdf([{ text: 'secret' }], { encrypt: true });
  await dropFiles(p, [{ name: 'locked.pdf', data: enc }, { name: 'fake.pdf', data: Buffer.from('this is not a pdf at all') }, { name: 'empty.pdf', data: Buffer.alloc(0) }, { name: 'cut.pdf', data: A.subarray(0, Math.floor(A.length / 2)) }, { name: 'ok.pdf', data: C }]);
  await p.sleep(1500);
  const bad = await p.ev(`[...document.querySelectorAll('.pt-row')].map((r) => (r.classList.contains('is-bad') ? 'BAD ' : 'ok ') + r.querySelector('.pt-err')?.innerText)`);
  T.ok('merge: encrypted, fake and empty files are flagged, not crashed', bad.length === 5 && [0, 1, 2].every((i) => bad[i].startsWith('BAD ')) && bad[4].startsWith('ok'), JSON.stringify(bad));
  const cutMeta = await p.ev(`document.querySelectorAll('.pt-row')[3].querySelector('.pt-meta').textContent + '|' + document.querySelectorAll('.pt-row')[3].classList.contains('is-bad')`);
  T.ok('merge: a truncated PDF is either refused or marked "damaged, repaired"', /repaired/.test(cutMeta) || /true$/.test(cutMeta), cutMeta);
  T.ok('merge: encrypted row offers Unlock PDF', /Password-protected/.test(bad[0]) && /Open Unlock PDF/.test(bad[0]), bad[0]);
  T.ok('merge: with a bad file the action stays disabled', (await railBtn(p)).disabled === true);
  T.ok('merge: no raw stack trace on screen', !/at \w+ \(|TypeError|undefined/.test(await p.ev('document.body.innerText')));
  await narrow(T, p, 'merge');

  // sample button + mobile bottom bar
  await openTool(p, T.base, 'pdf-merge');
  await click(p, '.sx-file__sample'); await p.sleep(900);
  T.ok('merge: "Try a sample" gives a pair of PDFs to merge', (await p.ev(`document.querySelectorAll('.pt-row').length`)) === 2 && (await railBtn(p)).disabled === false);
  await clearBlobs(p);
  await p.key('Enter', { meta: true, code: 13 });
  await p.sleep(1500);
  const out2 = (await pdfBlobs(p)).pop();
  T.ok('merge: ⌘↵ runs it; the 3-page and 2-page samples merge to 5 pages', out2 && readPdf(out2).pages.length === 5, out2 ? String(readPdf(out2).pages.length) : 'no output');

  // big input: 400 pages + 400 pages
  await openTool(p, T.base, 'pdf-merge');
  const big = doc('Big', 400);
  await dropFiles(p, [{ name: 'big1.pdf', data: big }, { name: 'big2.pdf', data: big }]);
  await p.sleep(2500);
  await clearBlobs(p);
  const t0 = Date.now();
  await run(p);
  const bigOut = (await pdfBlobs(p)).pop();
  const bo = bigOut ? readPdf(bigOut) : null;
  T.ok(`merge: 400 + 400 pages merge correctly (${Date.now() - t0} ms)`, bo && bo.pages.length === 800 && bo.pages[0].text.trim() === 'Big 1' && bo.pages[799].text.trim() === 'Big 400', bo ? String(bo.pages.length) : await status(p));
  await p.close?.();
}

export async function split(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-split');
  const S = doc('Split', 6);
  T.ok('split: empty state shows a drop zone', await p.ev(`!!document.querySelector('.sx-file')`));
  T.ok('split: action disabled without a file', (await railBtn(p)).disabled === true);
  await dropFiles(p, [{ name: 'six.pdf', data: S }]);
  await p.sleep(1500);
  T.ok('split: file card shows pages and size', /six\.pdf/.test(await text(p, '.pt-card')) && /6 pages/.test(await text(p, '.pt-card')), await text(p, '.pt-card'));
  T.ok('split: a page grid with one cell per page', (await p.ev(`document.querySelectorAll('.pt-grid .pt-page').length`)) === 6);
  T.ok('split: page pictures arrive from the engine', await (async () => { for (let i = 0; i < 40; i++) { if (await p.ev(`document.querySelectorAll('.pt-grid .pt-sheet img[src]').length === 6`)) return true; await p.sleep(500); } return false; })());
  T.ok('split: nothing selected → the action splits every page', (await railBtn(p)).disabled === false && /Split into 6 PDFs/.test((await railBtn(p)).label) && /every page becomes its own PDF/.test(await text(p, '.sx-sec--opts')), JSON.stringify(await railBtn(p)));
  await clearBlobs(p);
  await run(p);
  {
    const names = await resultNames(p);
    const all = (await pdfBlobs(p)).map(readPdf);
    T.ok('split: with nothing picked, 6 one-page PDFs named -page-1 … -page-6', names.length === 6 && names[0] === 'six-page-1.pdf' && names[5] === 'six-page-6.pdf' && all.length === 6 && all.every((d, i) => JSON.stringify(texts(d)) === JSON.stringify([`Split ${i + 1}`])), JSON.stringify(names));
  }

  // click-select with shift range, text in sync
  await click(p, '.pt-grid .pt-page:nth-child(2)');
  await p.ev(`(() => { const c = document.querySelector('.pt-grid .pt-page:nth-child(4)'); c.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); })()`);
  await p.sleep(100);
  T.ok('split: click + shift-click select 2-4 and fill the box', (await p.ev(`document.querySelector('.sx-sec--opts input[type=text]').value`)) === '2-4' && /Extract 3 pages/.test((await railBtn(p)).label), await p.ev(`document.querySelector('.sx-sec--opts input[type=text]').value`));
  T.ok('split: selected cells are marked', (await p.ev(`[...document.querySelectorAll('.pt-grid .pt-page')].map((c) => c.getAttribute('aria-pressed')).join()`)) === 'false,true,true,true,false,false');
  // "each selected page as its own PDF"
  await p.ev(`document.querySelector('[data-opt=separate]').click()`);
  await p.sleep(80);
  T.ok('split: "each selected page as its own PDF" turns 2-4 into 3 files', /Split into 3 PDFs/.test((await railBtn(p)).label), (await railBtn(p)).label);
  await clearBlobs(p);
  await run(p);
  {
    const all = (await pdfBlobs(p)).map(readPdf);
    T.ok('split: separate files hold pages 2, 3 and 4', all.length === 3 && JSON.stringify(all.map(texts)) === JSON.stringify([['Split 2'], ['Split 3'], ['Split 4']]), JSON.stringify(all.map(texts)));
  }
  await p.ev(`document.querySelector('[data-opt=separate]').click()`);
  await p.sleep(80);

  // typed range, reversed, with a repeat-free order
  await setValue(p, '.sx-sec--opts input[type=text]', '5-3, 1');
  await clearBlobs(p);
  await run(p);
  let o = (await pdfBlobs(p)).pop();
  let r = o && readPdf(o);
  T.ok('split: "5-3, 1" gives Split 5, 4, 3, 1 in that order', r && JSON.stringify(texts(r)) === JSON.stringify(['Split 5', 'Split 4', 'Split 3', 'Split 1']), r ? JSON.stringify(texts(r)) : await status(p));
  T.ok('split: single result has a good name', /six-pages-5-3_1\.pdf|six-pages-5-3_1/.test((await resultNames(p))[0] || '') || /six-pages/.test((await resultNames(p))[0] || ''), JSON.stringify(await resultNames(p)));
  T.ok('split: result row shows its size, not a before → after (splitting is not about size)', /\d\s?(B|KB|MB)$/.test(await text(p, '.sx-res__size')) && !/→/.test(await text(p, '.sx-res__size')), await text(p, '.sx-res__size'));
  const eng = await engineProbe(p, o);
  T.ok('split: the Rust engine reads the result', eng.ok && eng.text.includes('Split 5') && !eng.text.includes('Split 2'), eng.error);

  // invalid input
  await setValue(p, '.sx-sec--opts input[type=text]', '0');
  T.ok('split: page 0 is rejected with a sentence', /out of range|not a page/.test(await text(p, '.sx-sec--opts .pt-hint')) && (await railBtn(p)).disabled === true, await text(p, '.sx-sec--opts .pt-hint'));
  await setValue(p, '.sx-sec--opts input[type=text]', '7');
  T.ok('split: page 7 of 6 is rejected', /out of range/.test(await text(p, '.sx-sec--opts .pt-hint')) && (await railBtn(p)).disabled === true);
  await setValue(p, '.sx-sec--opts input[type=text]', 'banana');
  T.ok('split: nonsense is rejected with an example', /Use forms like/.test(await text(p, '.sx-sec--opts .pt-hint')));
  await setValue(p, '.sx-sec--opts input[type=text]', 'even');
  await run(p);
  o = (await pdfBlobs(p)).pop(); r = readPdf(o);
  T.ok('split: "even" keeps pages 2, 4, 6', JSON.stringify(texts(r)) === JSON.stringify(['Split 2', 'Split 4', 'Split 6']), JSON.stringify(texts(r)));

  // every N pages
  await click(p, '.sx-seg button:nth-child(2)');
  await p.sleep(150);
  await setValue(p, '.sx-sec--opts input[type=number]', '4');
  T.ok('split: every 4 pages announces 2 files', /2 files/.test(await text(p, '.sx-sec--opts')) && /Split into 2 PDFs/.test((await railBtn(p)).label), (await railBtn(p)).label);
  T.ok('split: badges show which file each page lands in', (await p.ev(`[...document.querySelectorAll('.pt-badge:not([hidden])')].map((b) => b.textContent).join()`)) === 'file 1,file 1,file 1,file 1,file 2,file 2');
  await clearBlobs(p);
  await run(p);
  T.ok('split: two result rows and Download all (.zip)', (await resultNames(p)).length === 2 && /Download all/.test(await text(p, '.sx-res__head')), JSON.stringify(await resultNames(p)));
  const parts = await pdfBlobs(p);
  const pr = parts.map(readPdf);
  T.ok('split: part 1 has pages 1-4 and part 2 has pages 5-6', pr.length === 2 && JSON.stringify(texts(pr[0])) === JSON.stringify(['Split 1', 'Split 2', 'Split 3', 'Split 4']) && JSON.stringify(texts(pr[1])) === JSON.stringify(['Split 5', 'Split 6']), JSON.stringify(pr.map(texts)));
  await clearBlobs(p);
  await p.ev(`[...document.querySelectorAll('.sx-res__head .btn')].find((b) => /Download all/.test(b.textContent)).click()`);
  await p.sleep(1200);
  const zips = await blobs(p, '/zip/');
  let entries = [];
  try { entries = zips.length ? unzip(zips[0].buf) : []; } catch { entries = []; }
  T.ok('split: Download all gives a zip with both PDFs', entries.length === 2 && entries.every((e) => readPdf(e.data).pages.length > 0) && entries[0].name.endsWith('.pdf'), JSON.stringify(entries.map((e) => e.name)));

  // by ranges
  await click(p, '.sx-seg button:nth-child(3)');
  await p.sleep(150);
  await setValue(p, '.sx-sec--opts input[placeholder^="e.g. 1-3, 4"]', '1-2, 4, 6-');
  T.ok('split: "1-2, 4, 6-" makes 3 files', /3 files/.test(await text(p, '.sx-sec--opts')) && /Split into 3 PDFs/.test((await railBtn(p)).label), await text(p, '.sx-sec--opts'));
  await clearBlobs(p);
  await run(p);
  const rp = (await pdfBlobs(p)).map(readPdf);
  T.ok('split: ranges give [1,2], [4], [6]', rp.length === 3 && JSON.stringify(rp.map(texts)) === JSON.stringify([['Split 1', 'Split 2'], ['Split 4'], ['Split 6']]), JSON.stringify(rp.map(texts)));
  await setValue(p, '.sx-sec--opts input[placeholder^="e.g. 1-3, 4"]', '1-2, 9');
  T.ok('split: a bad range names the offending part', /“9”/.test(await text(p, '.sx-sec--opts')) && (await railBtn(p)).disabled === true, await text(p, '.sx-sec--opts'));

  // every page of a doc that is too big
  await openTool(p, T.base, 'pdf-split');
  await dropFiles(p, [{ name: 'many.pdf', data: doc('M', 320) }]);
  await p.sleep(2000);
  await click(p, '.sx-seg button:nth-child(2)'); await p.sleep(150);
  await setValue(p, '.sx-sec--opts input[type=number]', '1');
  T.ok('split: 320 files is refused up front with the limit', /the most is 300/.test(await text(p, '.sx-sec--opts')) && (await railBtn(p)).disabled === true, await text(p, '.sx-sec--opts'));
  await setValue(p, '.sx-sec--opts input[type=number]', '2');
  await clearBlobs(p);
  await run(p);
  T.ok('split: every 2 pages of 320 gives 160 files', (await p.ev(`document.querySelectorAll('.sx-wb__res .sx-res__item').length`)) === 160, String(await p.ev(`document.querySelectorAll('.sx-wb__res .sx-res__item').length`)));

  // hostile files
  for (const [name, data, re] of [['fake.pdf', Buffer.from('nope, not a pdf'), /not a PDF|header/i], ['empty.pdf', Buffer.alloc(0), /PDF/i], ['locked.pdf', mkPdf([{ text: 'x' }], { encrypt: true }), /password/i], ['cut.pdf', S.subarray(0, 400), /repaired|damaged|read/i]]) {
    await openTool(p, T.base, 'pdf-split');
    await dropFiles(p, [{ name, data }]);
    await p.sleep(900);
    const shown = await p.ev(`(document.querySelector('.sx-sec--in')?.innerText || '') + ' ' + (document.querySelector('.sx-status')?.innerText || '')`);
    const repaired = /repaired/.test(shown);
    T.ok(`split: ${name} is explained${repaired ? ' (damaged, repaired)' : ', action stays disabled'}`, re.test(shown) && (repaired || (await railBtn(p)).disabled === true) && !/at \w+ \(/.test(shown), shown.slice(0, 200));
  }
  await standardChecks(T, p, 'split');
  await narrow(T, p, 'split');
}

export async function rotate(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-rotate');
  const R = mkPdf([{ text: 'Rot 1' }, { text: 'Rot 2', rotate: 90 }, { text: 'Rot 3', w: 792, h: 612 }, { text: 'Rot 4' }]);
  T.ok('rotate: action disabled without a file', (await railBtn(p)).disabled === true);
  await dropFiles(p, [{ name: 'r.pdf', data: R }]);
  await p.sleep(1500);
  T.ok('rotate: page grid with four cells, all selected by default', (await p.ev(`[...document.querySelectorAll('.pt-grid .pt-page')].map((c) => c.getAttribute('aria-pressed')).join()`)) === 'true,true,true,true');
  T.ok('rotate: label says Rotate 4 pages', /Rotate 4 pages/.test((await railBtn(p)).label), (await railBtn(p)).label);
  T.ok('rotate: grid previews the turn (90° right)', (await p.ev(`[...document.querySelectorAll('.pt-grid .pt-sheet img')].map((i) => i.style.getPropertyValue('--rot')).join()`)) === '90deg,90deg,90deg,90deg');
  await click(p, '.sx-seg button:nth-child(2)'); // 180
  await p.sleep(100);
  T.ok('rotate: grid preview follows the angle choice (180°)', (await p.ev(`document.querySelector('.pt-grid .pt-sheet img').style.getPropertyValue('--rot')`)) === '180deg');
  await click(p, '.sx-seg button:nth-child(1)'); // 90
  // Odd pages only
  await p.ev(`[...document.querySelectorAll('.pt-gridhead .btn')].find((b) => b.textContent === 'Odd').click()`);
  await p.sleep(120);
  T.ok('rotate: Odd selects pages 1 and 3 and fills the box', (await p.ev(`document.querySelector('.sx-sec--opts input[type=text]').value`)) === '1, 3' || (await p.ev(`document.querySelector('.sx-sec--opts input[type=text]').value`)) === '1,3', await p.ev(`document.querySelector('.sx-sec--opts input[type=text]').value`));
  T.ok('rotate: unselected pages show no turn', (await p.ev(`[...document.querySelectorAll('.pt-grid .pt-sheet img')].map((i) => i.style.getPropertyValue('--rot')).join()`)) === '90deg,0deg,90deg,0deg');
  await clearBlobs(p);
  await run(p);
  let o = (await pdfBlobs(p)).pop();
  let r = o && readPdf(o);
  T.ok('rotate: pages 1 and 3 turned 90°, 2 keeps its 90°, 4 untouched', r && JSON.stringify(r.pages.map((x) => x.rotate)) === JSON.stringify([90, 90, 90, 0]), r ? JSON.stringify(r.pages.map((x) => x.rotate)) : await status(p));
  T.ok('rotate: text and page sizes unchanged', r && JSON.stringify(texts(r)) === JSON.stringify(['Rot 1', 'Rot 2', 'Rot 3', 'Rot 4']) && r.pages[2].w === 792, r ? JSON.stringify(r.pages.map((x) => `${x.w}x${x.h}`)) : '');
  const eng = await engineProbe(p, o, 'pdf.extract-text');
  T.ok('rotate: the Rust engine opens the result', eng.ok && /Rot 3/.test(eng.text), eng.error);
  T.ok('rotate: result row shows the angle and pages', /90° right/.test(await text(p, '.sx-res')) && /Rotated 2 pages/.test(await text(p, '.sx-res__title')), await text(p, '.sx-res__title'));

  // 90° left on page 2 only (typed), cancelling its own 90°
  await click(p, '.sx-seg button:nth-child(3)');
  await setValue(p, '.sx-sec--opts input[type=text]', '2');
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('rotate: 90° left on a page already turned 90° right brings it back to 0', JSON.stringify(r.pages.map((x) => x.rotate)) === JSON.stringify([0, 0, 0, 0]), JSON.stringify(r.pages.map((x) => x.rotate)));
  // 180 on everything
  await click(p, '.sx-seg button:nth-child(2)');
  await setValue(p, '.sx-sec--opts input[type=text]', '');
  T.ok('rotate: empty box means all pages', /All 4 pages/.test(await text(p, '.sx-sec--opts .pt-hint')));
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('rotate: 180° on all pages', JSON.stringify(r.pages.map((x) => x.rotate)) === JSON.stringify([180, 270, 180, 180]), JSON.stringify(r.pages.map((x) => x.rotate)));
  // invalid
  await setValue(p, '.sx-sec--opts input[type=text]', '12');
  T.ok('rotate: bad page number disables the action with a sentence', /out of range/.test(await text(p, '.sx-sec--opts .pt-hint')) && (await railBtn(p)).disabled === true);
  await p.ev(`[...document.querySelectorAll('.pt-gridhead .btn')].find((b) => b.textContent === 'None').click()`);
  T.ok('rotate: selecting no page asks for one', /Select at least one page/.test(await text(p, '.sx-sec--opts .pt-hint')) && (await railBtn(p)).disabled === true, await text(p, '.sx-sec--opts .pt-hint'));
  // sample + hostile
  await openTool(p, T.base, 'pdf-rotate');
  await click(p, '.sx-file__sample'); await p.sleep(1200);
  T.ok('rotate: "Try a sample" loads a six-page PDF', (await p.ev(`document.querySelectorAll('.pt-grid .pt-page').length`)) === 6);
  await openTool(p, T.base, 'pdf-rotate');
  await dropFiles(p, [{ name: 'junk.pdf', data: Buffer.from('%PDF-1.4\nthis is junk\n') }]);
  await p.sleep(800);
  T.ok('rotate: a damaged PDF is explained', /PDF|damaged|read/i.test(await text(p, '.sx-sec--in')) && (await railBtn(p)).disabled === true && !/at \w+ \(/.test(await p.ev('document.body.innerText')), await text(p, '.pt-card'));
  await standardChecks(T, p, 'rotate');
  await narrow(T, p, 'rotate');
}
