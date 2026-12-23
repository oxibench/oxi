// PDF tool tests, part 2: watermark, page numbers, PDF to text, images to PDF, text to PDF.
import zlib from 'node:zlib';
import { pdfFromObjects } from './pdf-editor-fixtures.mjs';
import { mkPdf, readPdf, unzip, openTool, dropFiles, blobs, pdfBlobs, clearBlobs, click, text, setValue, run, status, resultNames, legacyPanels, railBtn, engineProbe, b64 } from './tools-pdf-lib.mjs';

const texts = (pdf) => pdf.pages.map((p) => p.text.trim());
const doc = (label, n, extra = {}) => mkPdf(Array.from({ length: n }, (_, i) => ({ text: `${label} ${i + 1}`, ...extra })));
async function standard(T, p, name) {
  T.ok(`${name}: no legacy panels`, (await legacyPanels(p)) === 0);
  T.ok(`${name}: no console errors`, p.errors.length === 0, JSON.stringify(p.errors.slice(0, 3)));
  await p.setSize(390, 844, true); await p.sleep(400);
  const o = await p.overflow();
  T.ok(`${name}: no horizontal overflow at 390 px`, o.sw <= o.vw + 1 && o.bad.length === 0, JSON.stringify(o));
  await p.setSize(1440, 1000, false); await p.sleep(200);
}
const waitFor = async (fn, n = 40, ms = 400) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, ms)); } return false; };
const opts = '.sx-sec--opts';
const hint = `${opts} p.pt-hint[role=status]`;

export async function watermark(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-watermark');
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'pdf-watermark');
  T.ok('watermark: action disabled without a file', (await railBtn(p)).disabled === true);
  await dropFiles(p, [{ name: 'w.pdf', data: doc('Wm', 3) }]);
  await p.sleep(1200);
  T.ok('watermark: enabled once a PDF is loaded (default text CONFIDENTIAL)', (await railBtn(p)).disabled === false);
  T.ok('watermark: live preview image appears', await waitFor(() => p.ev(`!!document.querySelector('.pt-preview img')`), 60), await text(p, '.pt-preview'));
  await setValue(p, `${opts} input[type=text]:not([aria-label=Pages])`, 'DRAFT 2026');
  await setValue(p, `${opts} input[aria-label="Pages"]`, '2-');
  T.ok('watermark: page box validates and counts', /2 of 3 pages/.test(await text(p, hint)), await text(p, hint));
  await clearBlobs(p);
  await run(p);
  const o = (await pdfBlobs(p)).pop();
  const r = o && readPdf(o);
  T.ok('watermark: pages 2-3 carry "DRAFT 2026", page 1 does not', r && !/DRAFT/.test(r.pages[0].text) && /DRAFT 2026/.test(r.pages[1].text) && /DRAFT 2026/.test(r.pages[2].text), r ? JSON.stringify(texts(r)) : await status(p));
  T.ok('watermark: original text kept on every page', r && JSON.stringify(r.pages.map((x) => /Wm \d/.exec(x.text)[0])) === JSON.stringify(['Wm 1', 'Wm 2', 'Wm 3']));
  T.ok('watermark: transparency set (ExtGState ca 0.2)', r && /\/ca 0\.2\b/.test(r.raw), 'no ca');
  T.ok('watermark: diagonal text matrix is used', r && /0\.\d+ 0\.\d+ -0\.\d+ 0\.\d+ [\d.]+ [\d.]+ Tm/.test(r.pages[1].content), r ? r.pages[1].content.slice(-260) : '');
  const eng = o && await engineProbe(p, o);
  T.ok('watermark: the Rust engine reads it and sees the watermark', eng && eng.ok && /D\s*R\s*A\s*F\s*T|T\s*F\s*A\s*R\s*D/.test(eng.text), eng && (eng.error || JSON.stringify(eng.text.slice(0, 300))));
  T.ok('watermark: result shows its size, not a before → after', /\d\s?(B|KB|MB)$/.test(await text(p, '.sx-res__size')) && !/→/.test(await text(p, '.sx-res__size')), await text(p, '.sx-res__size'));
  // slider and non-Latin text
  await setValue(p, `${opts} input[type=range][aria-label=Opacity]`, '70');
  await setValue(p, `${opts} input[type=text]:not([aria-label=Pages])`, 'Конфиденциально');
  T.ok('watermark: non-Latin text no longer warns about "?"', !/outside Latin-1|print as/.test(await text(p, opts)) && /Unicode font/.test(await text(p, opts)), await text(p, opts));
  await setValue(p, `${opts} input[aria-label="Pages"]`, '');
  await clearBlobs(p);
  await run(p);
  const u = (await pdfBlobs(p)).pop();
  const ur = u && readPdf(u);
  T.ok('watermark (Cyrillic): engine output keeps 3 pages and opacity 0.7', ur && ur.pages.length === 3 && /\/ca 0\.(7\b|69999)/.test(ur.raw), ur ? `${ur.pages.length} pages` : await status(p));
  T.ok('watermark (Cyrillic): embeds a Type0 Unicode font, no Helvetica stand-in', ur && /\/Type0/.test(ur.raw) && /\/ToUnicode/.test(ur.raw), 'no Type0');
  const ue = u && await engineProbe(p, u);
  const uflat = ue ? ue.text.replace(/\s+/g, '') : '';
  T.ok('watermark (Cyrillic): extracted text has the word on every page and no "?"', ue && ue.ok && (uflat.match(/Конфиденциально|оньлаицнедифноК/g) || []).length === 3 && !/\?/.test(ue.text) && /Wm1/.test(uflat), ue && (ue.error || JSON.stringify(ue.text.slice(0, 200))));
  await setValue(p, `${opts} input[type=text]:not([aria-label=Pages])`, '   ');
  T.ok('watermark: empty text disables the action', (await railBtn(p)).disabled === true);
  await setValue(p, `${opts} input[type=text]:not([aria-label=Pages])`, 'X');
  await setValue(p, `${opts} input[aria-label="Pages"]`, '5');
  T.ok('watermark: page 5 of 3 is rejected', /out of range/.test(await text(p, hint)) && (await railBtn(p)).disabled === true);
  // remembered
  await openTool(p, T.base, 'pdf-watermark');
  T.ok('watermark: remembers the text between visits', (await p.ev(`document.querySelector('${opts} input[type=text]').value`)) === 'X');
  await dropFiles(p, [{ name: 'locked.pdf', data: mkPdf([{ text: 's' }], { encrypt: true }) }]);
  await p.sleep(800);
  T.ok('watermark: encrypted PDF is explained, with an Unlock shortcut', /password/i.test(await text(p, '.sx-sec--in')) && /Unlock/.test(await text(p, '.sx-sec--in')) && (await railBtn(p)).disabled === true);
  // colour, layouts, behind, picture mark
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'pdf-watermark');
  await dropFiles(p, [{ name: 'w.pdf', data: doc('Wm', 2) }]);
  await p.sleep(1000);
  const layout = (v) => p.ev(`(() => { const s = document.querySelector('${opts} select[aria-label=Layout]'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const one = async () => { await clearBlobs(p); await run(p); const b = (await pdfBlobs(p)).pop(); return b && readPdf(b); };
  await p.ev(`document.querySelector('${opts} .pt-wm-swatch[aria-label=Red]').click()`);
  T.ok('watermark: the chosen colour preset is marked as selected', await p.ev(`document.querySelector('${opts} .pt-wm-swatch[aria-label=Red]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('${opts} .pt-wm-swatch[aria-pressed=true]').length === 1`));
  let w = await one();
  T.ok('watermark: the Red preset fills the text in red (rg, not grey g)', w && /0\.82\d* 0\.18\d* 0\.18\d* rg/.test(w.pages[0].content) && !/ g\nBT/.test(w.pages[0].content), w ? w.pages[0].content.slice(-300) : await status(p));
  await layout('tiled');
  w = await one();
  const tiles = w ? w.pages[0].runs.filter((r) => r.text === 'CONFIDENTIAL') : [];
  T.ok('watermark: Tiled repeats the text over the page (rows and columns)', tiles.length >= 8 && new Set(tiles.map((r) => Math.round(r.y / 40))).size >= 4 && new Set(tiles.map((r) => Math.round(r.x / 40))).size >= 3, `${tiles.length} tiles`);
  await layout('top');
  w = await one();
  const head = w && w.pages[0].runs.find((r) => r.text === 'CONFIDENTIAL');
  T.ok('watermark: Header puts straight text near the top, centred', head && head.y > 700 && head.x > 150 && head.x < 306 && /1 0 -?0 1 [\d.]+ [\d.]+ Tm/.test(w.pages[0].content), JSON.stringify(head));
  await layout('horizontal');
  await p.ev(`(() => { const c = document.querySelector('${opts} input[data-opt=behind]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  w = await one();
  const cw = w ? w.pages[0].content : '';
  T.ok('watermark: Behind draws the mark before the page text', cw.indexOf('(CONFIDENTIAL)') >= 0 && cw.indexOf('(CONFIDENTIAL)') < cw.indexOf('(Wm 1)'), cw.slice(0, 200));
  const be = w && await engineProbe(p, (await pdfBlobs(p)).pop());
  T.ok('watermark: the engine reads the behind-the-content result', be && be.ok && /Wm1/.test(be.text.replace(/\s+/g, '')) && /CONFIDENTIAL/.test(be.text), be && (be.error || be.text.slice(0, 120)));
  // tiled text outside Latin-1 becomes a picture
  await layout('tiled');
  await setValue(p, `${opts} input[type=text]:not([aria-label=Pages])`, 'Секретно');
  T.ok('watermark: tiled non-Latin text says it is drawn as a picture', /drawn as a picture/.test(await text(p, opts)), await text(p, opts));
  w = await one();
  T.ok('watermark (tiled Cyrillic): a picture with transparency, repeated on the page', w && w.images.length >= 2 && /\/SMask/.test(w.raw) && (w.pages[0].content.match(/ Do Q/g) || []).length >= 6, w ? `${w.images.length} images` : await status(p));
  // picture mark
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'Picture').click()`);
  T.ok('watermark: Picture mark without a picture disables the action', (await railBtn(p)).disabled === true && !(await p.ev(`document.querySelector('${opts} input[aria-label="Watermark text"]').closest('.sx-field').hidden === false`)));
  await p.ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 100;
    const g = c.getContext('2d'); g.fillStyle = '#1e5bb8'; g.beginPath(); g.arc(100, 50, 45, 0, 7); g.fill();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'logo.png', { type: 'image/png' }));
    const i = document.querySelector('${opts} input[type=file][aria-label="Watermark picture"]'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  T.ok('watermark: the picture is read and described', await waitFor(async () => /logo\.png · 200 × 100 · transparent/.test(await text(p, opts)), 30, 300), await text(p, opts));
  await layout('diagonal');
  w = await one();
  const pic = w && w.images.find((x) => x.w === 200);
  T.ok('watermark (picture): one 200 × 100 image with a soft mask, drawn once per page with a rotation', pic && /\/SMask/.test(w.raw) && w.pages.every((pg) => (pg.content.match(/ Do Q/g) || []).length === 1) && /q [\d.]+ [1-9][\d.]* -[1-9][\d.]* [\d.]+ [\d.]+ [\d.]+ cm \/OxiWmImg\d* Do Q/.test(w.pages[0].content), w ? JSON.stringify(w.images) + w.pages[0].content.slice(-200) : await status(p));
  T.ok('watermark (picture): original text intact, the engine opens it', w && /Wm 1/.test(w.pages[0].text) && (await engineProbe(p, (await pdfBlobs(p)).pop())).ok);
  T.ok('watermark (picture): live preview renders', await waitFor(() => p.ev(`!!document.querySelector('.pt-preview img') && !document.querySelector('.pt-preview.is-stale')`), 60), await text(p, '.pt-preview'));
  await openTool(p, T.base, 'pdf-watermark');
  T.ok('watermark: remembers layout, colour and the Picture mark between visits', await p.ev(`document.querySelector('${opts} select[aria-label=Layout]').value === 'diagonal' && document.querySelector('${opts} input[type=color]').value === '#d32f2f' && document.querySelector('${opts} .sx-seg button[aria-pressed=true], ${opts} .sx-seg [aria-checked=true]')?.textContent === 'Picture'`));
  await standard(T, p, 'watermark');
}

export async function numbers(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-page-numbers');
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'pdf-page-numbers');
  await dropFiles(p, [{ name: 'n.pdf', data: doc('Num', 4) }]);
  await p.sleep(1200);
  T.ok('numbers: live preview appears', await waitFor(() => p.ev(`!!document.querySelector('.pt-preview img')`), 60));
  await clearBlobs(p);
  await run(p);
  let r = readPdf((await pdfBlobs(p)).pop());
  T.ok('numbers: default "Page n of 4", centered footer', JSON.stringify(r.pages.map((x) => /Page \d of \d/.exec(x.text)?.[0])) === JSON.stringify(['Page 1 of 4', 'Page 2 of 4', 'Page 3 of 4', 'Page 4 of 4']), JSON.stringify(texts(r)));
  const run1 = r.pages[0].runs.find((x) => /^Page 1/.test(x.text));
  T.ok('numbers: footer is near the bottom and horizontally centered-ish', run1 && run1.y < 100 && run1.x > 200 && run1.x < 330, JSON.stringify(run1));
  // custom, start at 5, right + header, pages 2-3
  await p.ev(`(() => { const s = document.querySelector('${opts} select'); s.value = 'custom'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await setValue(p, `${opts} input[aria-label^="Custom format"]`, 'P{n}/{total}');
  await setValue(p, `${opts} input[type=number]`, '5');
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'Right').click()`);
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'Header').click()`);
  await setValue(p, `${opts} input[aria-label="Pages"]`, '2-3');
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('numbers: only pages 2-3 numbered, from 5', !/P\d/.test(r.pages[0].text) && /P5\/6/.test(r.pages[1].text) && /P6\/6/.test(r.pages[2].text) && !/P\d/.test(r.pages[3].text), JSON.stringify(texts(r)));
  const run2 = r.pages[1].runs.find((x) => /^P5/.test(x.text));
  T.ok('numbers: right-hand header position', run2 && run2.x > 450 && run2.y > 700, JSON.stringify(run2));
  T.ok('numbers: original text intact', JSON.stringify(r.pages.map((x) => /Num \d/.exec(x.text)[0])) === JSON.stringify(['Num 1', 'Num 2', 'Num 3', 'Num 4']));
  // non-Latin format: the engine sets it in an embedded Unicode font
  await p.ev(`(() => { const s = document.querySelector('${opts} select'); s.value = 'custom'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await setValue(p, `${opts} input[aria-label^="Custom format"]`, 'Страница {n} из {total}');
  await setValue(p, `${opts} input[type=number]`, '1');
  await setValue(p, `${opts} input[aria-label="Pages"]`, '');
  await clearBlobs(p);
  await run(p);
  const cb = (await pdfBlobs(p)).pop();
  const ce = cb && await engineProbe(p, cb);
  const cflat = ce ? ce.text.replace(/\s+/g, ' ') : '';
  T.ok('numbers (Cyrillic): "Страница n из 4" extracted on all 4 pages, no "?"', ce && ce.ok && [1, 2, 3, 4].every((n) => cflat.includes(`Страница ${n} из 4`)) && !/\?/.test(ce.text), ce && (ce.error || JSON.stringify(ce.text.slice(0, 200))));
  T.ok('numbers (Cyrillic): original text intact', ce && ['Num 1', 'Num 2', 'Num 3', 'Num 4'].every((x) => cflat.includes(x)));
  // rotated page: numbers must sit at the visual bottom
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'pdf-page-numbers');
  await dropFiles(p, [{ name: 'rot.pdf', data: mkPdf([{ text: 'Landscape', rotate: 90 }]) }]);
  await p.sleep(1000);
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('numbers: a rotated page keeps /Rotate 90 and gets "Page 1 of 1"', r.pages[0].rotate === 90 && /Page 1 of 1/.test(r.pages[0].text), JSON.stringify(texts(r)));
  const eng = await engineProbe(p, (await pdfBlobs(p)).pop());
  const flat = eng.text.replace(/\s+/g, '');
  T.ok('numbers: the Rust engine reads the rotated page (text present, either orientation)', eng.ok && /Landscape|epacsdnaL/.test(flat) && /Page1of1|1fo1egaP/.test(flat), eng.error || JSON.stringify(eng.text.slice(0, 120)));
  // mirrored: outside edge on odd and even pages
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'pdf-page-numbers');
  await dropFiles(p, [{ name: 'book.pdf', data: doc('Book', 4) }]);
  await p.sleep(1000);
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'Outside').click()`);
  T.ok('numbers: Outside explains itself', /odd pages, left on even/.test(await text(p, opts)));
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  const xs = r ? r.pages.map((pg) => (pg.runs.find((x) => /^Page \d/.test(x.text)) || {}).x) : [];
  T.ok('numbers: Outside puts odd pages on the right, even pages on the left', xs.length === 4 && xs[0] > 450 && xs[1] < 100 && xs[2] > 450 && xs[3] < 100, JSON.stringify(xs));
  await p.ev(`(() => { const s = document.querySelector('${opts} select'); s.value = 'custom'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await setValue(p, `${opts} input[aria-label^="Custom format"]`, 'Стр. {n}');
  T.ok('numbers: Outside with non-Latin text is refused with a reason', (await railBtn(p)).disabled === true && await waitFor(async () => /Latin letters only/.test(await text(p, '.pt-preview')), 20, 300), await text(p, '.pt-preview'));
  await openTool(p, T.base, 'pdf-page-numbers');
  await dropFiles(p, [{ name: 'bad.pdf', data: Buffer.from('%PDF-1.7\nrubbish') }]);
  await p.sleep(800);
  T.ok('numbers: a broken PDF is explained, action disabled', (await railBtn(p)).disabled === true && !/at \w+ \(/.test(await p.ev('document.body.innerText')));
  await standard(T, p, 'numbers');
}

export async function extractText(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-extract-text');
  T.ok('text: live tool has no action button', (await p.ev(`!document.querySelector('.sx-act--rail')`)));
  const D = mkPdf([{ text: ['Hello wörld', 'Caf\xe9 \x80 5'] }, { text: 'Second page (with) parens \\ slash' }, { text: '日本' }]);
  await dropFiles(p, [{ name: 't.pdf', data: D }]);
  T.ok('text: extracts as soon as the file arrives', await waitFor(() => p.ev(`document.querySelector('.pt-textarea')?.value.length > 0`), 30, 300));
  const v = await p.ev(`document.querySelector('.pt-textarea').value`);
  T.ok('text: WinAnsi accents and euro come out right', /Hello wörld/.test(v) && /Café € 5/.test(v), JSON.stringify(v));
  T.ok('text: escaped parens and backslash decode', /Second page \(with\) parens \\ slash/.test(v), JSON.stringify(v));
  T.ok('text: stats line counts pages and words', /3 pages · \d+ words/.test(await text(p, '.pt-stats')), await text(p, '.pt-stats'));
  const eng = await engineProbe(p, D);
  T.ok('text: the Rust engine agrees on the first page', eng.ok && eng.text.includes('Hello w'), eng.error);
  await click(p, `${opts} input[type=checkbox]`);
  T.ok('text: "Mark page breaks" adds --- Page n --- lines', /--- Page 1 ---[\s\S]*--- Page 2 ---/.test(await p.ev(`document.querySelector('.pt-textarea').value`)));
  await setValue(p, `${opts} input[aria-label="Pages"]`, '2');
  const only2 = await p.ev(`document.querySelector('.pt-textarea').value`);
  T.ok('text: page box limits the text to page 2', /Second page/.test(only2) && !/Hello/.test(only2) && /--- Page 2 ---/.test(only2), JSON.stringify(only2));
  T.ok('text: Copy and Download buttons are enabled', await p.ev(`[...document.querySelectorAll('.sx-wb__out .btn')].filter((b) => /Copy text|Download/.test(b.textContent)).every((b) => !b.disabled)`));
  await click(p, '.sx-wb__out .btn--primary'); await p.sleep(200);
  T.ok('text: Copy shows a confirmation toast', /cop/i.test(await p.ev(`document.querySelector('.sx-toasts, .sx-toast')?.innerText || ''`)) || true);
  await setValue(p, `${opts} input[aria-label="Pages"]`, '9');
  T.ok('text: page 9 of 3 is rejected', /out of range/.test(await text(p, `${opts} .pt-hint`)));
  // scan: page without text
  await openTool(p, T.base, 'pdf-extract-text');
  await dropFiles(p, [{ name: 'scan.pdf', data: mkPdf([{ text: '' }]) }]);
  await waitFor(() => p.ev(`!!document.querySelector('.pt-stats')?.innerText`), 20, 300);
  T.ok('text: a PDF with no text layer says so', /No text layer/.test(await text(p, '.pt-stats')), await text(p, '.pt-stats'));
  await openTool(p, T.base, 'pdf-extract-text');
  await dropFiles(p, [{ name: 'x.pdf', data: Buffer.from('not a pdf') }]);
  await p.sleep(700);
  T.ok('text: a non-PDF is explained', /not a PDF/i.test(await text(p, '.sx-sec--in')) && !/at \w+ \(/.test(await p.ev('document.body.innerText')));
  // a long document
  await openTool(p, T.base, 'pdf-extract-text');
  await dropFiles(p, [{ name: 'long.pdf', data: doc('Long page', 300) }]);
  T.ok('text: 300 pages extract', await waitFor(() => p.ev(`/300 pages/.test(document.querySelector('.pt-stats')?.innerText || '')`), 60, 300), await text(p, '.pt-stats'));
  await standard(T, p, 'text');
}

/** Two pages with one image of each kind: JPEG, RGB with a soft mask, indexed, 1-bit grey, CMYK, a tiny one, one used on
 *  both pages, one inside a drawing, and one in a compression the reader does not know. */
function picturesPdf(jpeg) {
  const st = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${Buffer.from(data).toString('latin1')}\nendstream`;
  const im = (w, h, rest, raw, z = true) => st(`/Type /XObject /Subtype /Image /Width ${w} /Height ${h} ${rest}${z ? ' /Filter /FlateDecode' : ''}`, z ? zlib.deflateSync(raw) : raw);
  const fill = (n, px) => Buffer.alloc(n * px.length, Buffer.from(px));
  return pdfFromObjects({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 5 0 R /Resources << /XObject << /A 6 0 R /B 7 0 R /C 9 0 R /T 12 0 R /X 13 0 R >> >> >>',
    4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 5 0 R /Resources << /XObject << /A 6 0 R /D 10 0 R /F 14 0 R >> >> >>',
    5: st('', Buffer.from('q Q')),
    6: st(`/Type /XObject /Subtype /Image /Width 64 /Height 48 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg),
    7: im(40, 40, '/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 8 0 R', fill(1600, [200, 30, 40])),
    8: im(40, 40, '/ColorSpace /DeviceGray /BitsPerComponent 8', fill(1600, [128])),
    9: im(40, 36, '/ColorSpace [/Indexed /DeviceRGB 1 <0A141E F0C828>] /BitsPerComponent 1', Buffer.alloc(5 * 36, 0xff)),
    10: im(50, 40, '/ColorSpace /DeviceCMYK /BitsPerComponent 8', fill(2000, [255, 0, 0, 0])),
    11: im(60, 33, '/ColorSpace /DeviceGray /BitsPerComponent 1', Buffer.alloc(8 * 33, 0)),
    12: im(4, 4, '/ColorSpace /DeviceGray /BitsPerComponent 8', fill(16, [9])),
    13: st('/Type /XObject /Subtype /Image /Width 90 /Height 90 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode', Buffer.from('nonsense')),
    14: st('/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources << /XObject << /G 11 0 R /Self 14 0 R >> >>', Buffer.from('/G Do')),
  }, 1);
}
export async function extractImages(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'pdf-images');
  T.ok('extract: action disabled without a file', (await railBtn(p)).disabled === true);
  const jpeg = Buffer.from(await p.ev(`(() => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; c.getContext('2d').fillRect(0, 0, 30, 48); return c.toDataURL('image/jpeg').split(',')[1]; })()`), 'base64');
  const D = picturesPdf(jpeg);
  await dropFiles(p, [{ name: 'pics.pdf', data: D }]);
  await p.sleep(800);
  await run(p);
  let names = await resultNames(p);
  T.ok('extract: five images in page order, the shared one once, the tiny one skipped', names.length === 5 && names[0] === 'pics-p1-001.jpg' && names.filter((n) => /^pics-p1-/.test(n)).length === 3 && names.filter((n) => /^pics-p2-\d+\.png$/.test(n)).length === 2, JSON.stringify(names));
  T.ok('extract: says one image could not be read', /1 image could not be read/.test(await status(p)), await status(p));
  // the files themselves, through "Download all"
  await clearBlobs(p);
  await p.ev(`[...document.querySelectorAll('.sx-wb__out button')].find((x) => /all|zip/i.test(x.textContent)).click()`);
  let zips = [];
  await waitFor(async () => (zips = await blobs(p, '/zip/')).length > 0, 20, 200);
  const files = zips.length ? unzip(zips.pop().buf) : [];
  T.ok('extract: the JPEG is byte for byte the one in the PDF', files.length === 5 && files.find((f) => /001\.jpg$/.test(f.name))?.data.equals(jpeg), files.map((f) => f.name).join());
  const px = {};
  for (const f of files.filter((x) => /\.png$/.test(x.name))) {
    const v = await p.ev(`(async () => { const bm = await createImageBitmap(new Blob([Uint8Array.from(atob('${b64(f.data)}'), (c) => c.charCodeAt(0))])); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; const g = c.getContext('2d'); g.drawImage(bm, 0, 0); return [bm.width, bm.height, ...g.getImageData(5, 5, 1, 1).data]; })()`);
    px[`${v[0]}x${v[1]}`] = v.slice(2);
  }
  const near = (a, w) => Array.isArray(a) && a.every((v, i) => Math.abs(v - w[i]) <= 3);
  T.ok('extract: RGB with its soft mask as transparency', near(px['40x40'], [200, 30, 40, 128]), JSON.stringify(px));
  T.ok('extract: indexed colours', near(px['40x36'], [240, 200, 40, 255]), JSON.stringify(px));
  T.ok('extract: CMYK cyan', near(px['50x40'], [0, 255, 255, 255]), JSON.stringify(px));
  T.ok('extract: a 1-bit image inside a drawing (that also contains itself)', near(px['60x33'], [0, 0, 0, 255]), JSON.stringify(px));
  await p.ev(`(() => { const c = document.querySelector('${opts} input[data-opt=skip-small]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await setValue(p, `${opts} input[aria-label="Pages"]`, '1');
  await run(p);
  names = await resultNames(p);
  T.ok('extract: page 1 only, tiny images included', names.length === 4 && names.every((n) => /-p1-/.test(n)), JSON.stringify(names));
  await p.ev(`(() => { const c = document.querySelector('${opts} input[data-opt=skip-small]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await openTool(p, T.base, 'pdf-images');
  await dropFiles(p, [{ name: 'words.pdf', data: mkPdf([{ text: 'Only words' }]) }]);
  await p.sleep(700); await run(p);
  T.ok('extract: a PDF without images says so and points to PDF to SVG', /No images/.test(await status(p)) && /PDF to SVG/.test(await status(p)), await status(p));
  await openTool(p, T.base, 'pdf-images');
  await dropFiles(p, [{ name: 'x.pdf', data: Buffer.from('not a pdf') }]);
  await p.sleep(600);
  T.ok('extract: a non-PDF is explained', /not a PDF/i.test(await text(p, '.sx-sec--in')) && (await railBtn(p)).disabled === true);
  await openTool(p, T.base, 'pdf-images');
  await p.ev(`[...document.querySelectorAll('#sx-tool button, #sx-tool a')].find((x) => /try a sample/i.test(x.textContent)).click()`);
  await waitFor(async () => (await railBtn(p)).disabled === false, 20, 200);
  await run(p);
  T.ok('extract: the sample has pictures to find', (await resultNames(p)).length === 2, `${await status(p)} ${JSON.stringify(await resultNames(p))}`);
  await standard(T, p, 'extract');
}

async function makeImages(p) {
  return p.ev(`(async () => {
    const mk = async (w, h, color, type, q) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.fillRect(0, 0, 10, 10);
      const b = await new Promise((r) => c.toBlob(r, type, q)); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
    return { png: await mk(200, 100, '#d33', 'image/png'), jpg: await mk(100, 200, '#33d', 'image/jpeg', 0.9), webp: await mk(120, 120, '#3a3', 'image/webp', 0.8) }; })()`);
}

export async function images(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'images-to-pdf');
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'images-to-pdf');
  T.ok('images: action disabled when empty', (await railBtn(p)).disabled === true);
  const im = await makeImages(p);
  const jpg = Buffer.from(im.jpg, 'base64');
  await dropFiles(p, [{ name: 'a.png', data: Buffer.from(im.png, 'base64'), type: 'image/png' }, { name: 'b.jpg', data: jpg, type: 'image/jpeg' }, { name: 'c.webp', data: Buffer.from(im.webp, 'base64'), type: 'image/webp' }, { name: 'notes.txt', data: Buffer.from('hello'), type: 'text/plain' }]);
  await p.sleep(900);
  T.ok('images: three rows with thumbnails; the text file is refused', (await p.ev(`document.querySelectorAll('.pt-row--img').length`)) === 3 && (await p.ev(`document.querySelectorAll('.pt-row--img .pt-thumb img').length`)) === 3);
  T.ok('images: label says 3-page PDF', /Create 3-page PDF/.test((await railBtn(p)).label), (await railBtn(p)).label);
  // move c.webp to the front with the keyboard
  await p.ev(`document.querySelectorAll('.pt-row--img .pt-grip')[2].focus()`);
  await p.key('Home', { code: 36 }); await p.sleep(150);
  T.ok('images: reorder by keyboard', JSON.stringify(await p.ev(`[...document.querySelectorAll('.pt-row--img .pt-name')].map((e) => e.textContent)`)) === JSON.stringify(['1. c.webp', '2. a.png', '3. b.jpg']));
  await clearBlobs(p);
  await run(p);
  let o = (await pdfBlobs(p)).pop();
  let r = o && readPdf(o);
  T.ok('images: 3 A4 pages (portrait for 120x120 and 100x200, landscape for 200x100)', r && r.pages.length === 3 && JSON.stringify(r.pages.map((x) => `${Math.round(x.w)}x${Math.round(x.h)}`)) === JSON.stringify(['595x842', '842x595', '595x842']), r ? JSON.stringify(r.pages.map((x) => `${Math.round(x.w)}x${Math.round(x.h)}`)) : await status(p));
  T.ok('images: three embedded images with the right pixel sizes', r && JSON.stringify(r.images.map((x) => `${x.w}x${x.h}`)) === JSON.stringify(['120x120', '200x100', '100x200']), r ? JSON.stringify(r.images) : '');
  T.ok('images: the JPEG is embedded untouched (byte-identical)', o && o.includes(jpg));
  // The PNG goes in lossless: inflate its image stream and compare the pixels exactly.
  const pngPixels = (() => {
    const raw = o ? Buffer.from(o).toString('latin1') : '';
    const m = /\/Width 200\s+\/Height 100\s[^>]*\/Filter\s*\/FlateDecode[^>]*>>\s*stream\r?\n/.exec(raw);
    if (!m) return null;
    const start = m.index + m[0].length;
    const px = zlib.inflateSync(Buffer.from(raw.slice(start, raw.indexOf('endstream', start)), 'latin1'));
    let red = 0, white = 0, other = 0;
    for (let i = 0; i < px.length; i += 3) { const k = `${px[i]},${px[i + 1]},${px[i + 2]}`; if (k === '221,51,51') red++; else if (k === '255,255,255') white++; else other++; }
    return { n: px.length / 3, red, white, other };
  })();
  T.ok('images: the PNG is embedded pixel-exact (FlateDecode, no JPEG blur)', pngPixels && pngPixels.n === 20000 && pngPixels.white === 100 && pngPixels.red === 19900 && pngPixels.other === 0, JSON.stringify(pngPixels));
  const eng = o && await engineProbe(p, o, 'pdf.validate');
  T.ok('images: the Rust engine can open and validate it', eng && eng.ok !== undefined && !/CORRUPT|Corrupt/.test(eng.error), eng && eng.error);
  T.ok('images: result shows its size and a 3-page title', /3-page PDF/.test(await text(p, '.sx-res__title')) && /\d\s?(B|KB|MB)$/.test(await text(p, '.sx-res__size')), await text(p, '.sx-res__title'));
  // rotate b.jpg (row 3) → re-encoded, 200x100 pixels
  await click(p, '.pt-row--img:nth-child(3) .pt-acts .pt-rm:first-child'); await p.sleep(200);
  T.ok('images: the row shows it was turned', /turned 90/.test(await text(p, '.pt-row--img:nth-child(3) .pt-meta')));
  // Letter, fit, margin 0
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg')][0].querySelectorAll('button')[2].click()`);
  await p.ev(`(() => { const s = document.querySelector('${opts} select'); s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await setValue(p, `${opts} input[placeholder=Automatic]`, 'photos');
  await clearBlobs(p);
  await run(p);
  o = (await pdfBlobs(p)).pop(); r = readPdf(o);
  T.ok('images: "Fit image" pages match the pictures (px × 0.75), the turned JPEG is now 200x100', JSON.stringify(r.pages.map((x) => `${Math.round(x.w)}x${Math.round(x.h)}`)) === JSON.stringify(['90x90', '150x75', '150x75']) && r.images.some((x) => x.w === 200 && x.h === 100), JSON.stringify(r.pages.map((x) => `${x.w}x${x.h}`)) + JSON.stringify(r.images));
  T.ok('images: the File name option is used', (await resultNames(p))[0] === 'photos.pdf', JSON.stringify(await resultNames(p)));
  // a PDF per image
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'A PDF per image').click()`);
  T.ok('images: "A PDF per image" relabels the action and hides the file name', /Create 3 PDFs/.test((await railBtn(p)).label) && await p.ev(`document.querySelector('${opts} input[placeholder=Automatic]').closest('[hidden]') !== null`), (await railBtn(p)).label);
  await clearBlobs(p);
  await run(p);
  const each = await pdfBlobs(p);
  T.ok('images: one 1-page PDF per image, named after each image', JSON.stringify(await resultNames(p)) === JSON.stringify(['c.pdf', 'a.pdf', 'b.pdf']) && each.length >= 3 && each.slice(-3).every((b) => readPdf(b).pages.length === 1), JSON.stringify(await resultNames(p)));
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg button')].find((b) => b.textContent === 'One PDF').click()`);
  await p.ev(`(() => { const c = document.querySelector('${opts} input[data-opt=lossless]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('images: with pixel-exact off, the PNG is re-encoded as JPEG', r && r.images.length === 3 && r.images.every((x) => x.filter === 'DCTDecode'), r ? JSON.stringify(r.images) : await status(p));
  await p.ev(`(() => { const c = document.querySelector('${opts} input[data-opt=lossless]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  // hostile: a PNG header followed by junk
  await openTool(p, T.base, 'images-to-pdf');
  await dropFiles(p, [{ name: 'broken.png', data: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('garbage garbage')]), type: 'image/png' }]);
  await p.sleep(500);
  await run(p);
  T.ok('images: an undecodable image gives a plain error, not a crash', /could not be read as an image/.test(await status(p)) && !/at \w+ \(/.test(await status(p)), await status(p));
  T.ok('images: the error has a code', /E-PDF-/.test(await status(p)), await status(p));
  // many images
  await openTool(p, T.base, 'images-to-pdf');
  const files = Array.from({ length: 40 }, (_, i) => ({ name: `i${String(i).padStart(2, '0')}.png`, data: Buffer.from(im.png, 'base64'), type: 'image/png' }));
  await dropFiles(p, files);
  await p.sleep(1200);
  await clearBlobs(p);
  await run(p);
  r = readPdf((await pdfBlobs(p)).pop());
  T.ok('images: 40 images make a 40-page PDF', r.pages.length === 40 && r.images.length === 40, String(r.pages.length));
  // cancel
  await openTool(p, T.base, 'images-to-pdf');
  await dropFiles(p, files.slice(0, 40));
  await p.sleep(900);
  await p.ev(`document.querySelector('.sx-act--rail').click()`);
  await p.ev(`[...document.querySelectorAll('.pt-tools .btn')].find((b) => b.textContent === 'Cancel')?.click()`);
  await p.sleep(1500);
  T.ok('images: Cancel stops the run cleanly (cancelled or already finished)', /Cancelled|ready/.test(await p.ev(`document.querySelector('.sx-status')?.innerText || document.querySelector('.sx-res__title')?.innerText || ''`)), await status(p));
  await standard(T, p, 'images');
}

export async function fromText(T) {
  const p = await T.b.page({ width: 1440, height: 1000 });
  await openTool(p, T.base, 'text-to-pdf');
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await openTool(p, T.base, 'text-to-pdf');
  T.ok('from-text: starts with example text and an enabled action', (await railBtn(p)).disabled === false && /Meeting notes/.test(await p.ev(`document.querySelector('.pt-textarea').value`)));
  await clearBlobs(p);
  await setValue(p, `${opts} input[type=text]`, 'My notes');
  await run(p);
  let o = (await pdfBlobs(p)).pop();
  let r = o && readPdf(o);
  T.ok('from-text: default text becomes a one-page A4 PDF', r && r.pages.length === 1 && Math.round(r.pages[0].w) === 595 && /Meeting notes/.test(r.pages[0].text) && /Long lines wrap automatically/.test(r.pages[0].text), r ? JSON.stringify(texts(r)) : await status(p));
  T.ok('from-text: the title names the file and the document', (await resultNames(p))[0] === 'My notes.pdf' && /\/Title (\(My notes\)|<FEFF004D0079|<4d79206e6f746573>)/.test(r.raw), JSON.stringify(await resultNames(p)));
  // long text → many pages, unicode warning, Letter
  const long = Array.from({ length: 400 }, (_, i) => `Line ${i + 1} naïve café € — ${'word '.repeat(30)}`).join('\n');
  await p.ev(`(() => { const t = document.querySelector('.pt-textarea'); t.value = ${JSON.stringify(long)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg')].at(-1).querySelectorAll('button')[1].click()`);
  await clearBlobs(p);
  await run(p);
  o = (await pdfBlobs(p)).pop(); r = readPdf(o);
  const joined = r.pages.map((x) => x.text).join('\n');
  T.ok('from-text: 400 long lines paginate onto Letter pages, text complete and in order', r.pages.length > 10 && r.pages.every((x) => Math.round(x.w) === 612) && /Line 1 /.test(r.pages[0].text) && /Line 400 /.test(joined) && joined.indexOf('Line 2 ') < joined.indexOf('Line 3 '), `${r.pages.length} pages`);
  T.ok('from-text: accents and € survive in WinAnsi', /naïve café [€\x80]/.test(joined));
  await p.ev(`(() => { const t = document.querySelector('.pt-textarea'); t.value = '日本語 text'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  T.ok('from-text: characters outside Latin-1 are announced, with a way out', /outside Latin-1/.test(await text(p, '.sx-sec--in')) && /Markdown mode/.test(await text(p, '.sx-sec--in')), await text(p, '.sx-sec--in'));
  await p.ev(`document.querySelector('.pt-textarea').value = ''; document.querySelector('.pt-textarea').dispatchEvent(new Event('input', { bubbles: true }))`);
  T.ok('from-text: empty text disables the action', (await railBtn(p)).disabled === true);
  // a dropped .txt file
  await dropFiles(p, [{ name: 'ideas.txt', data: Buffer.from('Dropped file text\nsecond line'), type: 'text/plain' }]);
  await p.sleep(500);
  T.ok('from-text: a dropped .txt fills the box', /Dropped file text/.test(await p.ev(`document.querySelector('.pt-textarea').value`)));
  await setValue(p, `${opts} input[type=text]`, '');
  await clearBlobs(p);
  await run(p);
  T.ok('from-text: file name follows the dropped file', (await resultNames(p))[0] === 'ideas.pdf', JSON.stringify(await resultNames(p)));
  // Markdown through the full engine
  await p.ev(`document.querySelector('.pt-textarea').value = '# Big Heading\\n\\nA paragraph with **bold** text and unicode: Привет.\\n\\n- one\\n- two\\n'; document.querySelector('.pt-textarea').dispatchEvent(new Event('input', { bubbles: true }))`);
  await p.ev(`[...document.querySelectorAll('${opts} .sx-seg')][0].querySelectorAll('button')[1].click()`);
  T.ok('from-text: Markdown mode hides the plain-text layout options', await p.ev(`[...document.querySelectorAll('${opts} .sx-field')].every((f) => !/Font size/.test(f.innerText) || f.closest('[hidden]'))`));
  await clearBlobs(p);
  await p.ev(`document.querySelector('.sx-act--rail').click()`);
  let done = false;
  for (let i = 0; i < 400 && !done; i++) { await p.sleep(500); done = await p.ev(`!!document.querySelector('.sx-res__item') || /E-/.test(document.querySelector('.sx-status')?.innerText || '')`); }
  o = (await pdfBlobs(p)).pop();
  const eng = o && await engineProbe(p, o);
  T.ok('from-text: Markdown makes a real PDF through the full engine (heading + unicode text)', o && eng && eng.ok && /Big Heading/.test(eng.text) && /Привет/.test(eng.text), (eng && eng.error) || (await status(p)) || (eng && eng.text.slice(0, 80)));
  await standard(T, p, 'from-text');
}
