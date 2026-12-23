// PDF editor: pictures that are part of the PDF. With Edit text, a click on a picture offers Replace, Remove and
// Restore. The export must really take the old picture off the page (its bytes are no longer drawn), put the new one in
// the same place with its own proportions, leave a second use of the same picture alone, and work inside a drawing.
// Also: undo, a page turned after an edit (text and picture), a missing picture, and a phone tap.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-pictures.mjs
import zlib from 'node:zlib';
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import { pdfFromObjects } from './pdf-editor-fixtures.mjs';

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x) || '').slice(0, 600)}`); if (ok) passes++; else fails++; };
const META = 4;
const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;
const flat = (w, h, rgb) => stream(`/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, zlib.deflateSync(Buffer.alloc(w * h * 3, Buffer.from(rgb))).toString('latin1'));

/** Red picture drawn twice (left and right), a blue one inside a drawing, and a line of text. */
const fixture = [...pdfFromObjects({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> /XObject << /Im1 5 0 R /Fm1 7 0 R >> >> /Contents 4 0 R >>',
  4: stream('', 'q 200 0 0 100 50 600 cm /Im1 Do Q\nq 200 0 0 100 350 600 cm /Im1 Do Q\nq 1 0 0 1 50 300 cm /Fm1 Do Q\nBT /F1 14 Tf 60 500 Td (A line of text) Tj ET'),
  5: flat(8, 4, [220, 20, 20]),
  6: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  7: stream('/Type /XObject /Subtype /Form /BBox [0 0 300 200] /Resources << /XObject << /Im2 8 0 R >> >>', 'q 200 0 0 150 0 0 cm /Im2 Do Q'),
  8: flat(8, 6, [20, 40, 220]),
}, 1)];

async function open(b, bytes, name) {
  await b.ev(`window.__ed && window.__ed()`);
  await sleep(300);
  await b.ev(`new Promise((r) => { const q = indexedDB.deleteDatabase('oxibench-pdf-editor'); q.onsuccess = q.onerror = q.onblocked = () => r(1); })`);
  await b.ev(`(async () => { const m = document.getElementById('ed-test-mount'); const o = await OXI_LOAD_EDITOR('pdf'); window.__ed = o(m, { file: new File([new Uint8Array(${JSON.stringify(bytes)})], '${name}', { type: 'application/pdf' }), tool: { id: 'pdf-editor', name: 'PDF editor' }, toast: (t) => window.__toasts.push(t), download: (blob, name) => { window.__dl.push({ name, blob }); } }); return true; })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 1`, 15000, name);
  await b.ev(`document.querySelector('.ed-pdf-thumb button[aria-label="Edit this page"]').click()`);
  await sleep(700);
}
const at = async (b, x, y) => { const sh = await rect(b, '.ed-pdf-sheet'); const k = sh.w / 612; return [sh.x + x * k, sh.y + (792 - y) * k]; };
const act = (b, a) => b.ev(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act="${a}"]').click()`);
/** Answer the next file chooser with a green picture (w x h) made in the page. */
const choose = async (b, w, h, act0 = 'replace') => {
  await b.until(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act="${act0}"]')`, 3000, 'picture bar');
  await b.ev(`(async () => {
    const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = '#10a040'; g.fillRect(0, 0, ${w}, ${h});
    const f = new File([await new Promise((r) => c.toBlob(r, 'image/png'))], 'green.png', { type: 'image/png' });
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return click.call(this); HTMLInputElement.prototype.click = click; const d = new DataTransfer(); d.items.add(f); this.files = d.files; this.dispatchEvent(new Event('change')); };
    document.querySelector('.ed-pdf-tedit-bar [data-pic-act="${act0}"]').click(); return true; })()`);
  await b.until(`!document.querySelector('.ed-pdf-tedit-bar')`, 8000, 'picture replaced');
  await sleep(200);
};
async function exportPdf(b) {
  const n = await b.ev('window.__dl.length');
  await b.key('e', { code: 'KeyE', modifiers: META });
  await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 5000, 'export dialog');
  const note = await b.ev(`document.querySelector('.ed-pdf-dlg--export').textContent`);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find((x) => /Export and download/.test(x.textContent)).click()`);
  await b.until(`window.__dl.length > ${n} || document.querySelector('.ed-pdf-dlg--export .sx-msg--err')`, 20000, 'export').catch(async (e) => { throw new Error(`${e.message}: ${await b.ev(`document.querySelector('dialog[open]')?.innerText || 'no dialog'`)}`); });
  const err = await b.ev(`document.querySelector('.ed-pdf-dlg--export .sx-msg--err')?.textContent || ''`);
  await b.ev(`document.querySelector('dialog[open]')?.close(), true`);
  if (err) return { err, note };
  // pictures as the page draws them, and the page as the engine paints it
  const r = await b.ev(`(async () => {
    const bytes = new Uint8Array(await window.__dl.at(-1).blob.arrayBuffer());
    const pl = await OXI_EDITORS.pdfText.pageLines(bytes, 0);
    const ims = (await OXI_PDF_CORE.extractPdfImages(bytes, {})).images.map((i) => ({ w: i.w, h: i.h, px: i.rgba ? Array.from(i.rgba.slice(0, 3)) : i.kind }));
    const B = window.OXI_WASM_BRIDGE; const { client } = await B.getClient(); const mod = B.pickModule(await B.loadManifest(), { tools: ['pdf.render'] });
    const res = await client.run({ pipeline: { steps: [{ tool: 'pdf.render', opts: { dpi: 72 } }] } }, [{ name: 'a.pdf', data: bytes.slice().buffer }], { module: mod.name }).result;
    const out = (res.outputs || []).find((o) => o.data);
    let px = null;
    if (out) { const bm = await createImageBitmap(new Blob([out.data])); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; const g = c.getContext('2d'); g.drawImage(bm, 0, 0);
      const s = bm.width / pl.geo.crop[2]; px = (x, y) => Array.from(g.getImageData(Math.round(x * s), Math.round((792 - y) * s), 1, 1).data.slice(0, 3)); }
    const f = (p) => px && px(p[0], p[1]);
    return { imgObjs: (new TextDecoder('latin1').decode(bytes).match(/\\/Subtype\\s*\\/Image/g) || []).length, drawn: pl.images.map((i) => ({ w: i.w, h: i.h, ctm: i.ctm.map((v) => Math.round(v * 10) / 10) })), ims, text: pl.lines.map((l) => l.text), rot: pl.geo.rotate,
      px: { left: f([150, 650]), leftEdge: f([60, 650]), right: f([450, 650]), form: f([150, 375]) } };
  })()`);
  return { err, note, ...r };
}
const is = (p, want) => Array.isArray(p) && p.every((v, i) => Math.abs(v - want[i]) <= 12);
const GREEN = [16, 160, 64], RED = [220, 20, 20], WHITE = [255, 255, 255], BLUE = [20, 40, 220];

const b = await startEditor({ width: 1440, height: 900, clearDb: true });
try {
  await open(b, fixture, 'pictures.pdf');
  await b.key('e', { code: 'KeyE' });
  await b.until(`document.querySelectorAll('.ed-pdf-tl-pic').length === 3`, 8000, 'picture outlines');
  check('Edit text outlines the three pictures, one of them inside a drawing', true);
  await b.click(...await at(b, 150, 650));
  await b.until(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act]')`, 3000, 'picture bar');
  check('a click names the picture and offers Replace and Remove, no Restore yet', await b.ev(`(() => { const t = document.querySelector('.ed-pdf-tedit-bar'); return /8 × 4 px/.test(t.textContent) && !!t.querySelector('[data-pic-act=remove]') && !t.querySelector('[data-pic-act=restore]'); })()`));
  check('the bar takes the focus', await b.ev(`document.activeElement.dataset.picAct === 'replace'`));
  await b.key('Escape', { code: 'Escape' });
  check('Esc closes it without a change', await b.ev(`!document.querySelector('.ed-pdf-tedit-bar') && !document.querySelector('.ed-pdf-an-tedit')`));
  await b.click(...await at(b, 150, 650));
  await choose(b, 40, 40);
  check('the page shows the new picture inside the old place', await b.ev(`(() => { const i = document.querySelector('.ed-pdf-an-tedit image'); return !!i && /^blob:/.test(i.getAttribute('href')); })()`));
  check('the panel lists the change', await b.ev(`/Replaced with green\\.png/.test(document.querySelector('.ed-pdf-tedit-list')?.textContent || '')`));
  await b.key('z', { code: 'KeyZ', modifiers: META }); await sleep(200);
  check('undo brings the old picture back', await b.ev(`!document.querySelector('.ed-pdf-an-tedit')`));
  await b.key('z', { code: 'KeyZ', modifiers: META | 8 }); await sleep(200);
  check('redo replaces it again', await b.ev(`!!document.querySelector('.ed-pdf-an-tedit image')`));
  await b.click(...await at(b, 150, 375));
  await b.until(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act=remove]')`, 3000, 'drawing picture bar');
  await act(b, 'remove'); await sleep(200);
  let r = await exportPdf(b);
  check('export succeeds and its note counts the pictures', !r.err && /2 pictures replaced or removed/.test(r.note), r.err || r.note);
  check('the file draws two pictures now: the new one on the left, the untouched red one on the right', r.drawn?.length === 2 && r.drawn.some((d) => d.w === 40) && r.drawn.some((d) => d.w === 8 && d.h === 4 && d.ctm[4] === 350), r.drawn);
  check('the new picture keeps its proportions, centred in the old place', r.drawn?.some((d) => d.w === 40 && d.ctm[0] === 100 && d.ctm[3] === 100 && d.ctm[4] === 100 && d.ctm[5] === 600), r.drawn);
  check('painted by the engine: green left, white beside it, red right, nothing where the drawing had its picture', is(r.px?.left, GREEN) && is(r.px?.leftEdge, WHITE) && is(r.px?.right, RED) && is(r.px?.form, WHITE), r.px);
  check('the page text is untouched', r.text?.includes('A line of text'), r.text);
  check('the removed picture is gone from the file, not only from the page', !r.ims?.some((i) => i.w === 8 && i.h === 6) && r.imgObjs === 2, { ims: r.ims, n: r.imgObjs });
  await b.click(...await at(b, 150, 375));
  await b.until(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act=restore]')`, 3000, 'restore');
  check('a removed picture offers Replace and Restore, not Remove', await b.ev(`!document.querySelector('.ed-pdf-tedit-bar [data-pic-act=remove]') && /removed/.test(document.querySelector('.ed-pdf-tedit-bar').textContent)`));
  await act(b, 'restore'); await sleep(200);
  // text on the same page, then turn the page
  await b.click(...await at(b, 80, 504));
  await b.until(`document.querySelector('.ed-pdf-tedit-in')`, 3000, 'line editor');
  await b.ev(`(() => { const i = document.querySelector('.ed-pdf-tedit-in'); i.value = 'Other words'; i.dispatchEvent(new Event('input')); return true; })()`);
  await b.key('Enter', { code: 'Enter' }); await sleep(200);
  const turned = await b.ev(`(() => { const x = [...document.querySelectorAll('.ed-pdf button')].find((n) => /rotate right|turn right/i.test(n.getAttribute('aria-label') || n.title || n.textContent)); if (!x) return 'no button'; x.click(); return 'ok'; })()`);
  await sleep(900);
  const box = await b.ev(`(() => { document.querySelectorAll('.is-baked').forEach((n) => n.classList.remove('is-baked')); const s = document.querySelector('.ed-pdf-sheet').getBoundingClientRect(); const i = document.querySelector('.ed-pdf-an-tedit image')?.getBoundingClientRect(); return i ? { x: (i.x + i.width / 2 - s.x) / s.width, y: (i.y + i.height / 2 - s.y) / s.height, wide: s.width > s.height } : null; })()`);
  // left picture centre (150, 650 up) on a 612 x 792 page, turned right: x = 650 / 792, y = 150 / 612
  check('turning the page keeps the edits on it and in place', turned === 'ok' && box && box.wide && Math.abs(box.x - 650 / 792) < 0.02 && Math.abs(box.y - 150 / 612) < 0.02 && await b.ev(`document.querySelectorAll('.ed-pdf-ann .ed-pdf-an-tedit').length === 2`), { turned, box, n: await b.ev(`document.querySelectorAll('.ed-pdf-ann .ed-pdf-an-tedit').length`) });
  r = await exportPdf(b);
  check('and the turned page exports with the picture, the new words and the restored picture', !r.err && r.rot === 90 && r.text.includes('Other words') && r.drawn.length === 3 && r.drawn.some((d) => d.w === 40) && r.drawn.some((d) => d.h === 6), r);
  const gone = await b.ev(`OXI_EDITORS.pdfText.patch(new Uint8Array(${JSON.stringify(fixture)}), [{ idx: 0, edits: [], images: [{ key: { i: 9, name: 'Nope', ctm: [1, 0, 0, 1, 0, 0] }, img: null }] }]).then(() => 'patched', (e) => e.code)`);
  check('a picture that is not in the file is refused, not guessed', gone === 'E-PDFED-MOVED', gone);
  check('no console errors', b.errors.length === 0, b.errors);
} catch (e) { check('suite ran to the end', false, e.stack || String(e)); } finally { b.close(); }

const p = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true });
try {
  await open(p, fixture, 'phone.pdf');
  await p.key('e', { code: 'KeyE' });
  await p.until(`document.querySelectorAll('.ed-pdf-tl-pic').length === 3`, 8000, 'outlines');
  await p.click(...await at(p, 450, 650));
  await p.until(`document.querySelector('.ed-pdf-tedit-bar [data-pic-act]')`, 3000, 'bar');
  await sleep(150);
  const m = await p.ev(`(() => { const r = document.querySelector('.ed-pdf-tedit-bar').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, h: Math.min(...[...document.querySelectorAll('.ed-pdf-tedit-bar button')].map((x) => x.getBoundingClientRect().height)) }; })()`);
  check('phone: the picture bar fits the screen with 40 px buttons', m.l >= 0 && m.r <= m.w && m.h >= 40, m);
  check('phone: no console errors', p.errors.length === 0, p.errors);
} catch (e) { check('phone part ran to the end', false, e.stack || String(e)); } finally { p.close(); }

console.log(`\npdf-editor pictures: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
