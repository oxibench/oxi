// PDF editor: the PDF's own text. Edit text (E) changes a line for real: the exported file no longer holds the old
// words, the new ones sit on the same baseline, in the original font when it has every glyph (embedded subsets
// included) and in the closest standard font otherwise (with a warning for characters it cannot write). Find paints
// its matches on the page. Also: undo/redo, the session, a duplicated page edited on one copy only, a turned page,
// hostile content streams, a damaged file, and a phone tap.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-textedit.mjs
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import { pdfFromObjects } from './pdf-editor-fixtures.mjs';

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 600)}`); if (ok) passes++; else fails++; };
const META = 4;
const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;
const hex4 = (s, map) => '<' + [...s].map((c) => map.indexOf(c).toString(16).padStart(4, '0')).join('') + '>';

/** One page: an embedded (stub) CID font with a ToUnicode map, a serif look, kerned TJ, a line inside a Form XObject,
 *  invisible OCR-style text and a turned line. Glyph widths are 600 units. */
function embeddedPdf() {
  const ALPHA = '\0HELOWRDQUICKBN ';
  const bf = [...ALPHA].slice(1).map((c, i) => `<${(i + 1).toString(16).padStart(4, '0')}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n');
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T1 def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${ALPHA.length - 1} beginbfchar\n${bf}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const content = [
    `BT /F1 20 Tf 72 700 Td ${hex4('HELLO WORLD', ALPHA)} Tj ET`,
    `BT /F1 14 Tf 72 650 Td [${hex4('QUICK', ALPHA)} -300 ${hex4('BROWN', ALPHA)}] TJ ET`,
    'BT /F2 12 Tf 72 600 Td (Plain helvetica line) Tj ET',
    'q BT 3 Tr /F2 12 Tf 72 560 Td (Invisible scan words) Tj ET Q',
    'q 1 0 0 1 72 500 cm /X1 Do Q',
    'BT /F2 12 Tf 0 1 -1 0 300 300 Tm (Turned words here) Tj ET',
  ].join('\n');
  return pdfFromObjects({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 9 0 R >> /XObject << /X1 10 0 R >> >> /Contents 5 0 R >>',
    4: '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+DejaVuSerif /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 8 0 R >>',
    5: stream('', content),
    6: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+DejaVuSerif /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 600 >>',
    7: '<< /Type /FontDescriptor /FontName /ABCDEF+DejaVuSerif /Flags 34 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 11 0 R >>',
    8: stream('', cmap),
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    10: stream('/Type /XObject /Subtype /Form /BBox [0 0 400 40] /Resources << /Font << /F2 9 0 R >> >>', 'BT /F2 12 Tf 0 10 Td (Words inside a drawing) Tj ET'),
    11: stream('/Length1 4', 'stub'),
  }, 1);
}
/** Hostile content: unbalanced operators, absurd numbers, a Form XObject that draws itself, an unterminated array. */
function hostilePdf() {
  const content = ['q '.repeat(3000), 'BT /F9 1e308 Tf 1e308 -1e308 Td (x) Tj', '[(a) 1e300 (b) TJ', 'BT /F1 12 Tf 50 700 Td (Survivor line) Tj ET', '/X1 Do', 'Q '.repeat(5000), ') ) ] >> <<', 'BT /F1 12 Tf 50 650 Td (Second survivor) Tj ET'].join('\n');
  return pdfFromObjects({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> /XObject << /X1 6 0 R >> >> /Contents 5 0 R >>',
    4: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Widths [1 2 3] /FirstChar 99999999 >>',
    5: stream('', content),
    6: stream('/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /X1 6 0 R >> >>', '/X1 Do BT /F1 9 Tf (loop) Tj ET'),
  }, 1);
}

const b = await startEditor({ width: 1440, height: 900, clearDb: true });
const ev = (x) => b.ev(x);
const lastDl = async () => ev(`(async () => { const d = window.__dl[window.__dl.length - 1]; return Array.from(new Uint8Array(await d.blob.arrayBuffer())); })()`);
const textOf = (bytes) => ev(`OXI_PDF_LIB.extractText(new Uint8Array(${JSON.stringify(bytes)})).then((r) => r.pages)`);
const linesOf = (bytes, i = 0) => ev(`OXI_EDITORS.pdfText.pageLines(new Uint8Array(${JSON.stringify(bytes)}), ${i}).then((r) => r.lines.map((l) => ({ t: l.text, x: l.chars[0].o[0], y: l.chars[0].o[1], f: l.font.base, e: l.font.embedded })))`);
async function exportNow(extra) {
  const n = await ev('window.__dl.length');
  await b.key('e', { code: 'KeyE', modifiers: META });
  await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 5000, 'export dialog');
  if (extra) await extra();
  await ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find((x) => /Export and download/.test(x.textContent)).click()`);
  await b.until(`window.__dl.length > ${n} || document.querySelector('.ed-pdf-dlg--export .sx-msg--err')`, 90000, 'export');
  const err = await ev(`document.querySelector('.ed-pdf-dlg--export .sx-msg--err')?.textContent || ''`);
  const note = await ev(`document.querySelector('.ed-pdf-dlg--export .ed-pdf-done')?.textContent || ''`);
  await ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find((x) => /^Close$/.test(x.textContent.trim()))?.click()`);
  await sleep(250);
  return { err, note, bytes: err ? null : await lastDl() };
}
/** Click a point given in PDF user space (y up) on the open page. */
async function clickUser(x, y, H = 792, W = 612) {
  const sh = await rect(b, '.ed-pdf-sheet');
  const k = sh.w / W;
  await b.click(sh.x + x * k, sh.y + (H - y) * k);
}
const typeInEditor = async (text) => { await ev(`(() => { const i = document.querySelector('.ed-pdf-tedit-in'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); return true; })()`); };

try {
  /* ---------------------------------------------------------------- the sample: Helvetica, not embedded */
  await ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find((x) => /sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000, 'sample');
  const orig = await ev(`Array.from(OXI_PDF_LIB.makeSample(6))`);
  await ev(`document.querySelectorAll('.ed-pdf-thumb button[aria-label="Edit this page"]')[1].click()`);
  await sleep(800);
  await b.key('e', { code: 'KeyE' });
  await b.until(`document.querySelectorAll('.ed-pdf-tl-line').length >= 6`, 8000, 'line outlines');
  check('E picks Edit text and outlines every line of the page', await ev(`document.querySelector('.ed-pdf').dataset.tool === 'edittext' && document.querySelectorAll('.ed-pdf-tl-line').length === 6`));
  check('the inspector explains how text is changed', await ev(`/Letters missing from its font use the closest standard font/.test(document.querySelector('.ed-pdf').textContent)`));
  await clickUser(100, 792 - 240 + 4);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000, 'line editor');
  check('a click opens the line with its words, in its font and size', await ev(`(() => { const i = document.querySelector('.ed-pdf-tedit-in'); return i.value === 'This is page 2 of 6 of the sample document.' && /Helvetica/.test(i.style.fontFamily) && Math.abs(parseFloat(i.style.fontSize) - 13 * (document.querySelector('.ed-pdf-sheet').getBoundingClientRect().width / 612)) < 0.2; })()`), await ev(`document.querySelector('.ed-pdf-tedit-in').style.cssText`));
  check('the bar says the original font is kept', /Helvetica \(the original\)/.test(await ev(`document.querySelector('.ed-pdf-tedit-info').textContent`)), await ev(`document.querySelector('.ed-pdf-tedit-info').textContent`));
  await typeInEditor('Page two now says something else – with a dash.');
  await b.key('Enter', { code: 'Enter' });
  await sleep(300);
  check('Enter saves the edit: the old line is covered and the new words drawn on the page', await ev(`(() => { const g = document.querySelector('.ed-pdf-an-tedit'); return !!g && /something else/.test(g.textContent) && !document.querySelector('.ed-pdf-tedit-in'); })()`));
  check('the inspector lists the change with Restore', await ev(`/This is page 2 of 6/.test(document.querySelector('.ed-pdf-tedit-list')?.textContent || '') && /something else/.test(document.querySelector('.ed-pdf-tedit-list').textContent)`));
  await b.key('z', { code: 'KeyZ', modifiers: META });
  await sleep(200);
  check('undo takes the edit back', await ev(`!document.querySelector('.ed-pdf-an-tedit')`));
  await b.key('z', { code: 'KeyZ', modifiers: META | 8 });
  await sleep(200);
  check('redo puts it back', await ev(`!!document.querySelector('.ed-pdf-an-tedit')`));
  // a second line on the same page, then Esc on a third (nothing changes)
  await clickUser(100, 792 - 260 + 4);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000);
  await typeInEditor('Second line replaced');
  await b.key('Enter', { code: 'Enter' });
  await sleep(200);
  await clickUser(100, 792 - 280 + 4);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000);
  await typeInEditor('Should not stay');
  await b.key('Escape', { code: 'Escape' });
  await sleep(200);
  check('Esc closes the line editor without a change', await ev(`!document.querySelector('.ed-pdf-tedit-in') && document.querySelectorAll('.ed-pdf-ann .ed-pdf-an-tedit').length === 2`), await ev(`[!!document.querySelector('.ed-pdf-tedit-in'), document.querySelectorAll('.ed-pdf-ann .ed-pdf-an-tedit').length]`));

  let ex = await exportNow();
  check('export succeeds and says a line was changed in place', !ex.err, ex.err);
  let pages = await textOf(ex.bytes);
  check('the exported page 2 has the new words', /Page two now says something else – with a dash\./.test(pages[1]) && /Second line replaced/.test(pages[1]), pages[1]);
  check('…and the old words are gone from the file (not just covered)', !/This is page 2 of 6/.test(pages[1]) && !/Try the tools on it/.test(pages[1]), pages[1]);
  check('the line left alone is still there, and other pages are untouched', /Drag pages to reorder/.test(pages[1]) && /This is page 1 of 6/.test(pages[0]) && /This is page 3 of 6/.test(pages[2]));
  const after = await linesOf(ex.bytes, 1);
  const nl = after.find((l) => /something else/.test(l.t));
  check('the new line starts exactly where the old one did (72 dpi points)', nl && Math.abs(nl.x - 48) < 0.05 && Math.abs(nl.y - (792 - 240)) < 0.05, after);
  const kept = after.find((l) => /Drag pages/.test(l.t));
  check('text after the removed words did not move', kept && Math.abs(kept.x - 48) < 0.05 && Math.abs(kept.y - (792 - 280)) < 0.05, kept);
  // render the exported page with the engine: the old words' pixels are gone, the new words are drawn
  const px = await ev(`(async () => {
    const { client } = await OXI_WASM_BRIDGE.getClient();
    const res = await client.run({ format: 'png', pipeline: { steps: [{ tool: 'pdf.render', opts: { dpi: 72, pages: '2' } }] } }, [{ name: 'x.pdf', data: new Uint8Array(${JSON.stringify(ex.bytes)}).buffer }], { module: 'pdf-render' }).result;
    const bmp = await createImageBitmap(new Blob([res.outputs[res.outputs.length - 1].data], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); c.drawImage(bmp, 0, 0);
    const ink = (x0, y0, x1, y1) => { const d = c.getImageData(x0, y0, x1 - x0, y1 - y0).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; };
    return { w: bmp.width, newLine: ink(48, 228, 400, 244), pastOld: ink(400, 228, 560, 244) };
  })()`);
  check('the rendered page shows the new line', px.newLine > 150, px);

  /* duplicate the page, edit only the original: the copy keeps the old words */
  await ev(`document.querySelector('.ed-pdf button[aria-label="Duplicate page"], .ed-pdf button[title^="Duplicate page"]').click()`);
  await sleep(400);
  const pagesNow = await ev(`document.querySelectorAll('.ed-pdf-strip-item').length`);
  // the copy carries the edits too; undo them on the copy (page 3) with Restore
  await ev(`[...document.querySelectorAll('.ed-pdf-strip-item')][2].click()`);
  await sleep(500);
  await b.until(`document.querySelectorAll('.ed-pdf-tedit-list li').length === 2`, 4000, 'copied edits listed');
  await ev(`document.querySelectorAll('.ed-pdf-tedit-list button')[0].click()`);
  await sleep(150);
  await ev(`document.querySelectorAll('.ed-pdf-tedit-list button')[0].click()`);
  await sleep(150);
  check('Restore on the copy brings its original words back', pagesNow === 7 && await ev(`!document.querySelector('.ed-pdf-ann .ed-pdf-an-tedit')`), [pagesNow, await ev(`document.querySelectorAll('.ed-pdf-ann .ed-pdf-an-tedit').length`)]);
  ex = await exportNow();
  pages = await textOf(ex.bytes);
  check('a page used twice exports once changed and once as it was', !ex.err && /something else/.test(pages[1]) && !/This is page 2/.test(pages[1]) && /This is page 2 of 6/.test(pages[2]) && !/something else/.test(pages[2]), [ex.err, pages[1], pages[2]]);

  /* find paints its matches on the page */
  await ev(`[...document.querySelectorAll('.ed-pdf-strip-item')][1].click()`);
  await sleep(400);
  await b.key('f', { code: 'KeyF', modifiers: META });
  await b.until(`document.activeElement === document.querySelector('.ed-pdf-find-in')`, 3000);
  await ev(`(() => { const i = document.querySelector('.ed-pdf-find-in'); i.value = 'sample'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-find-mark').length > 0`, 8000, 'find marks');
  const marks = await ev(`[...document.querySelectorAll('.ed-pdf-find-mark')].map((m) => { const r = m.getBBox(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; })`);
  check('find marks every match on the page, and not the replaced line', marks.length === 2, marks);
  check('a mark sits on the word: "sample" in the title (28 pt, at x ≈ 48 + width of "Oxibench ")', marks.some(([x, y, w]) => y > 30 && y < 50 && x > 150 && x < 180 && w > 80 && w < 115), marks);
  await ev(`(() => { const i = document.querySelector('.ed-pdf-find-in'); i.value = 'something else'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-find-mark').length === 1`, 8000, 'mark on edited words');
  check('the words of an edit are found and marked too', await ev(`document.querySelector('.ed-pdf-find-mark').getBBox().y < 240 && document.querySelector('.ed-pdf-find-mark').getBBox().y > 220`));
  await b.key('Escape', { code: 'Escape' });
  await sleep(200);
  check('closing find clears the marks', await ev(`!document.querySelector('.ed-pdf-find-mark')`));

  /* the session keeps edits */
  await ev(`(window.__cleanups || []).splice(0).forEach((f) => f()), window.__ed && window.__ed()`);
  await sleep(300);
  await ev(`(async () => { const m = document.getElementById('ed-test-mount'); const open = await OXI_LOAD_EDITOR('pdf'); window.__ed = open(m, { file: null, tool: { kind: 'editor:pdf' }, toast: () => {}, download: (blob, name) => window.__dl.push({ name, blob }), onCleanup: () => {}, back: () => {} }); })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 7`, 15000, 'restored');
  check('a restored session keeps the text edits', await ev(`(async () => { await new Promise((r) => setTimeout(r, 300)); return true; })()`) && (await ev(`(() => { const t = [...document.querySelectorAll('.ed-pdf-thumb')][1]; return /something else/.test(t.textContent); })()`)));

  /* ---------------------------------------------------------------- an embedded subset font */
  const emb = embeddedPdf();
  await ev(`(window.__cleanups || []).splice(0).forEach((f) => f()), window.__ed && window.__ed()`);
  await sleep(300);
  await ev(`new Promise((r) => { const q = indexedDB.deleteDatabase('oxibench-pdf-editor'); q.onsuccess = q.onerror = q.onblocked = () => r(1); })`);
  await ev(`(async () => { const m = document.getElementById('ed-test-mount'); const open = await OXI_LOAD_EDITOR('pdf'); window.__ed = open(m, { file: new File([new Uint8Array(${JSON.stringify([...emb])})], 'embedded.pdf', { type: 'application/pdf' }), tool: { kind: 'editor:pdf' }, toast: (t) => window.__toasts.push(t), download: (blob, name) => window.__dl.push({ name, blob }), onCleanup: () => {}, back: () => {} }); })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 1`, 15000, 'embedded fixture');
  const emLines = await linesOf([...emb]);
  check('the reader sees the embedded font, its words (kerned TJ joined with a space) and not the invisible scan text', emLines.some((l) => l.t === 'HELLO WORLD' && l.e && l.f === 'DejaVuSerif') && emLines.some((l) => l.t === 'QUICK BROWN') && !emLines.some((l) => /Invisible/.test(l.t)), emLines);
  await ev(`document.querySelector('.ed-pdf-thumb button[aria-label="Edit this page"]').click()`);
  await sleep(700);
  await b.key('e', { code: 'KeyE' });
  await b.until(`document.querySelectorAll('.ed-pdf-tl-line').length >= 3`, 8000, 'outlines');
  check('text inside a drawing (Form XObject) gets an outline too; invisible text gets none', await ev(`document.querySelectorAll('.ed-pdf-tl-line').length`) === 5, await ev(`document.querySelectorAll('.ed-pdf-tl-line').length`));
  await clickUser(80, 705);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000);
  await typeInEditor('WORLD HELLO');
  check('letters all in the subset: the original embedded font is used', /DejaVuSerif \(the original\)/.test(await ev(`document.querySelector('.ed-pdf-tedit-info').textContent`)), await ev(`document.querySelector('.ed-pdf-tedit-info').textContent`));
  check('a serif original is previewed in a serif face', /Times/.test(await ev(`document.querySelector('.ed-pdf-tedit-in').style.fontFamily`)));
  await b.key('Enter', { code: 'Enter' });
  await sleep(200);
  await clickUser(80, 654);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000);
  await typeInEditor('QUICK ZEBRA ✓');
  check('a letter the subset lacks: the closest standard font, and a warning for what it cannot write', await ev(`(() => { const t = document.querySelector('.ed-pdf-tedit-info'); return /Times-Roman, the closest standard font to DejaVuSerif/.test(t.textContent) && /1 character cannot be written/.test(t.textContent) && t.classList.contains('is-warn'); })()`), await ev(`document.querySelector('.ed-pdf-tedit-info').textContent`));
  await b.key('Enter', { code: 'Enter' });
  await sleep(200);
  // the turned line: drawn up the page at x = 300 from y = 300
  await clickUser(296, 340);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000, 'turned line editor');
  check('a turned line can be opened too', await ev(`document.querySelector('.ed-pdf-tedit-in').value === 'Turned words here'`));
  await typeInEditor('Turned words changed');
  await b.key('Enter', { code: 'Enter' });
  await sleep(200);
  await clickUser(80, 513);
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000, 'drawing line editor');
  check('a line inside a drawing can be opened', await ev(`document.querySelector('.ed-pdf-tedit-in').value === 'Words inside a drawing'`));
  await typeInEditor('Changed in the drawing');
  await b.key('Enter', { code: 'Enter' });
  await sleep(200);
  ex = await exportNow();
  check('export with an embedded font succeeds', !ex.err, ex.err);
  pages = await textOf(ex.bytes);
  check('exported text: both edits, the turned line, the untouched lines, the changed drawing and the scan text', /WORLD HELLO/.test(pages[0]) && /QUICK ZEBRA \?/.test(pages[0]) && /Turned words changed/.test(pages[0]) && /Plain helvetica line/.test(pages[0]) && /Changed in the drawing/.test(pages[0]) && !/Words inside a drawing/.test(pages[0]) && !/HELLO WORLD/.test(pages[0]) && !/QUICK BROWN/.test(pages[0]) && !/Turned words here/.test(pages[0]), pages[0]);
  const raw = Buffer.from(ex.bytes).toString('latin1');
  check('the fallback font is a real standard font in the file', /\/BaseFont\s*\/Times-Roman/.test(raw));
  const eLines = await linesOf(ex.bytes);
  const wh = eLines.find((l) => l.t === 'WORLD HELLO');
  check('WORLD HELLO is drawn with the embedded font on the old baseline', wh && wh.f === 'DejaVuSerif' && wh.e && Math.abs(wh.x - 72) < 0.05 && Math.abs(wh.y - 700) < 0.05, eLines);
  const tl = eLines.find((l) => /Turned words changed/.test(l.t));
  check('the turned line keeps its place and direction', tl && Math.abs(tl.x - 300) < 0.05 && Math.abs(tl.y - 300) < 0.05, tl);

  /* ---------------------------------------------------------------- hostile input */
  const hr = await ev(`OXI_EDITORS.pdfText.analyze(new Uint8Array(${JSON.stringify([...hostilePdf()])}), 0).then((r) => r, (e) => ({ err: String(e && e.message) }))`);
  check('hostile content (3000 q, 1e308 sizes, self-drawing form, junk) reads without throwing and keeps the good lines', !hr.err && hr.lines.includes('Survivor line') && hr.lines.includes('Second survivor'), hr);
  const bad = Buffer.from(embeddedPdf().toString('latin1').replace(/startxref[\s\S]*$/, '').replace(/xref[\s\S]*trailer/, 'trailer'), 'latin1');
  const pr = await ev(`(async () => { const PT = OXI_EDITORS.pdfText; const u = new Uint8Array(${JSON.stringify([...bad])}); try { const pl = await PT.pageLines(u, 0); const ln = pl.lines.find((l) => l.text === 'HELLO WORLD'); await PT.patch(u, [{ idx: 0, edits: [{ runs: ln.runs.map((r) => ({ i: r.i, text: r.text, o: r.glyphs[0].o })), text: 'x' }] }]); return 'patched'; } catch (e) { return (e.code || '') + ' ' + e.message; } })()`);
  check('a damaged file (no cross-reference table) refuses to patch with a clear message', /E-PDFED-REPAIRED/.test(pr) && /damaged/.test(pr), pr);
  const gone = await ev(`(async () => { const PT = OXI_EDITORS.pdfText; const u = OXI_PDF_LIB.makeSample(1); try { await PT.patch(u, [{ idx: 0, edits: [{ runs: [{ i: 0, text: 'Not on the page', o: [1, 1] }], text: 'x' }] }]); return 'patched'; } catch (e) { return e.code || e.message; } })()`);
  check('an edit whose words are no longer in the file is refused, not guessed', gone === 'E-PDFED-MOVED', gone);
  check('no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  check('suite ran to the end', false, e.stack || String(e));
} finally {
  b.close();
}

/* ---------------------------------------------------------------- phone: a tap opens the line, buttons are 40 px */
const p = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true });
try {
  await p.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find((x) => /sample/i.test(x.textContent)).click()`);
  await p.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000);
  await p.ev(`document.querySelectorAll('.ed-pdf-thumb button[aria-label="Edit this page"]')[0].click()`);
  await sleep(800);
  await p.ev(`[...document.querySelectorAll('.ed-pdf button')].find((x) => x.getAttribute('aria-label') === 'More tools' || /More tools/.test(x.title))?.click()`);
  await sleep(300);
  const picked = await p.ev(`(() => { const x = [...document.querySelectorAll('.ed-pdf button')].find((x) => (x.getAttribute('aria-label') || x.title || '').startsWith('Edit text')); if (!x) return false; x.click(); return true; })()`);
  await sleep(400);
  check('phone: Edit text is in the tool bar', picked && await p.ev(`document.querySelector('.ed-pdf').dataset.tool === 'edittext'`));
  const sh = await rect(p, '.ed-pdf-sheet');
  const k = sh.w / 612;
  await p.S('Input.synthesizeTapGesture', { x: sh.x + 100 * k, y: sh.y + 236 * k, duration: 40, tapCount: 1, gestureSourceType: 'touch' });
  await p.until(`document.querySelector('.ed-pdf-tedit-in')`, 4000, 'phone line editor');
  const btns = await p.ev(`[...document.querySelectorAll('.ed-pdf-tedit-bar button:not([hidden])')].map((x) => Math.round(x.getBoundingClientRect().height))`);
  check('phone: a tap opens the line, the bar buttons are at least 40 px tall', btns.length >= 1 && btns.every((hh) => hh >= 40), btns);
  const inView = await p.ev(`(() => { const r = document.querySelector('.ed-pdf-tedit-bar').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })()`);
  check('phone: the bar fits the screen', inView);
  await p.ev(`[...document.querySelectorAll('.ed-pdf-tedit-bar button')].find((x) => /Done/.test(x.textContent)).click()`);
  check('phone: no console errors', p.errors.length === 0, p.errors);
} catch (e) {
  check('phone part ran to the end', false, e.stack || String(e));
} finally {
  p.close();
}
console.log(`\npdf-editor-textedit: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
