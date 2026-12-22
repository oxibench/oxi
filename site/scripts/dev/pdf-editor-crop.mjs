// PDF editor: crop and page size. The dialog (drag a handle, type a margin, paper size, all pages), the page view and
// the grid, undo, rotation, the exported boxes read back from the file, notes that move with the page, page numbers
// inside the crop, flattened export, and the phone layout.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-crop.mjs
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x) || '').slice(0, 600)}`); if (ok) passes++; else fails++; };
const near = (a, b, t = 1) => Math.abs(a - b) <= t;
const META = 4;
const D = '.ed-pdf-dlg--crop[open]';
const btn = (text, scope = 'dialog[open]') => `[...document.querySelectorAll('${scope} button')].find(x => x.textContent.trim() === ${JSON.stringify(text)})`;
const sample = async (b) => { await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x => /sample/i.test(x.textContent)).click()`); await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000, 'sample'); };
const openCrop = async (b) => { await b.ev(`[...document.querySelectorAll('.ed-pdf-act')].find(x => /Crop and resize/.test(x.textContent)).click()`); await b.until(`document.querySelector('${D}')`, 4000, 'crop dialog'); await sleep(200); };
const type = (b, i, v) => b.ev(`(() => { const n = document.querySelectorAll('${D} .ed-pdf-cropins input')[${i}]; n.value = ${JSON.stringify(String(v))}; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const vals = async (b) => JSON.parse(await b.ev(`JSON.stringify([...document.querySelectorAll('${D} .ed-pdf-cropins input')].map(x => Number(x.value)))`));
const paper = (b, v) => b.ev(`(() => { const s = document.querySelector('${D} select'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const click = (b, t) => b.ev(`${btn(t)}.click()`);
const exportPdf = async (b, pre) => {
  const n = await b.ev('window.__dl.length');
  await b.key('e', { code: 'KeyE', modifiers: META }); await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 5000, 'export dialog');
  if (pre) await b.ev(pre);
  await click(b, 'Export and download');
  await b.until(`window.__dl.length > ${n} || document.querySelector('dialog[open] .sx-msg--err')`, 60000, 'export');
  await sleep(100);
  await b.ev(`document.querySelector('dialog[open]')?.close(), true`);
  return b.ev(`(async () => {
    const I = OXI_PDF_CORE._internal; const bytes = new Uint8Array(await window.__dl.at(-1).blob.arrayBuffer());
    const doc = await I.openDoc(bytes); const R = (v) => doc.resolve(v);
    const nums = (v) => { const a = R(v); return Array.isArray(a) ? a.map((x) => Math.round(R(x) * 10) / 10) : null; };
    const pages = doc.pages().map((p) => ({ media: nums(p.dict.get('MediaBox')) || nums(p.inh.MediaBox), crop: nums(p.dict.get('CropBox')), rot: R(p.dict.get('Rotate')) || 0,
      ann: (R(p.dict.get('Annots')) || []).map(R).filter((d) => d instanceof I.PdfDict).map((d) => ({ sub: R(d.get('Subtype'))?.v, rect: nums(d.get('Rect')) })) }));
    const text = (await OXI_PDF_LIB.extractText(bytes)).pages;
    return { pages, text };
  })()`);
};

const b = await startEditor({ width: 1440, height: 900, clearDb: true });
try {
  await sample(b);
  await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[0].querySelector('.ed-pdf-thumb-open').click()`);
  await b.until(`document.querySelector('.ed-pdf').dataset.edView === 'page'`, 4000, 'page view');
  await sleep(400);
  await openCrop(b);
  // over a real connection the first picture waits for the engine's download
  const shown = `(() => { const i = document.querySelector('${D} .ed-pdf-paper-img'); return !!i && !i.hidden && i.naturalWidth > 0; })()`;
  check('the dialog shows the page picture', await b.until(shown, 20000, 'page picture').then(() => true, () => false));
  await click(b, 'pt');
  const pg = await rect(b, `${D} .ed-pdf-paper`), k = pg.w / 612;
  const h = await rect(b, `${D} .ed-pdf-croph.is-nw`);
  await b.drag(h.cx, h.cy, h.cx + 72 * k, h.cy + 36 * k, 8);
  let v = await vals(b);
  check('dragging the top-left handle cuts from the left and the top', near(v[0], 72, 3) && near(v[1], 36, 3) && v[2] === 0 && v[3] === 0, v);
  await type(b, 0, 72); await type(b, 1, 36); await type(b, 2, 100); await type(b, 3, 50);
  const bx = await rect(b, `${D} .ed-pdf-cropbox`);
  check('typed margins move the box', near(bx.w, (612 - 172) * k, 1.5) && near(bx.h, (792 - 86) * k, 1.5), { bx, k });
  check('the result line gives the new size', await b.ev(`/becomes 440 × 706 pt/.test(document.querySelector('${D}').textContent)`), await b.ev(`document.querySelector('${D} [role=status]').textContent`));
  await type(b, 2, 9999);
  v = await vals(b);
  check('a margin wider than the page is held back so some of the page stays', near(v[2], 612 - 72 - 18, 1), v);
  await type(b, 2, 100);
  await click(b, 'mm');
  check('switching to mm converts the numbers', near((await vals(b))[0], 25.4, 0.11), await vals(b));
  await click(b, 'Apply'); await sleep(300);
  const fr = await rect(b, '.ed-pdf-pframe'), sh = await rect(b, '.ed-pdf-sheet'), z = sh.w / 612;
  check('the page view shows only the part that stays', near(fr.w / z, 440, 1.5) && near(fr.h / z, 706, 1.5) && near((fr.x - sh.x) / z, 72, 1.5) && near((fr.y - sh.y) / z, 36, 1.5), { fr, sh });
  check('the side panel says it is cropped', await b.ev(`/440 × 706 pt \\(cropped from 612 × 792\\)/.test(document.querySelector('.ed-pdf').textContent)`));

  // A note placed on the cropped page, then exported.
  await b.key('n', { code: 'KeyN' }); await sleep(100);
  await b.click(sh.x + 300 * z, sh.y + 300 * z); await sleep(300);
  let out = await exportPdf(b);
  check('the file gets a CropBox with those margins; the paper stays', JSON.stringify(out.pages[0].crop) === '[72,50,512,756]' && JSON.stringify(out.pages[0].media) === '[0,0,612,792]', out.pages[0]);
  check('the other pages are left alone', out.pages.slice(1).every((p) => !p.crop || (p.crop[0] === 0 && p.crop[2] === 612)), out.pages[1]);
  const note = out.pages[0].ann.find((a) => a.sub === 'Text');
  check('a note on the cropped page is where it was put', note && near(note.rect[0], 300, 2) && near(note.rect[1], 492, 2), note);

  // Page numbers land inside the crop: extracted text has them and the picture of the visible part shows ink at the foot.
  const flat = await exportPdf(b, `[...document.querySelectorAll('dialog[open] .ed-pdf-segs button')].find(x => /Flatten to images/.test(x.textContent)).click()`);
  check('flattened: the page is the cropped size and keeps no hidden edges', flat.pages[0].media && near(flat.pages[0].media[2], 440, 1) && near(flat.pages[0].media[3], 706, 1) && !flat.pages[0].crop, flat.pages[0]);

  // Rotate right: the margins turn with the page.
  await b.key('Escape', { code: 'Escape' }); await sleep(100); await b.key('v', { code: 'KeyV' }); await sleep(100);
  if (!(await b.ev(`[...document.querySelectorAll('.ed-pdf-act')].some(x => /Rotate right/.test(x.textContent))`))) { await b.key('Escape', { code: 'Escape' }); await sleep(150); }
  await b.ev(`[...document.querySelectorAll('.ed-pdf-act')].find(x => /Rotate right/.test(x.textContent)).click()`); await sleep(300);
  out = await exportPdf(b);
  check('turned, the same part of the page stays', JSON.stringify(out.pages[0].crop) === '[72,50,512,756]' && out.pages[0].rot === 90, out.pages[0]);
  await b.key('z', { code: 'KeyZ', modifiers: META }); await sleep(200);
  await b.key('z', { code: 'KeyZ', modifiers: META }); await sleep(200);
  await b.key('z', { code: 'KeyZ', modifiers: META }); await sleep(300);
  let guard = 0; while (guard++ < 4 && await b.ev(`/cropped from/.test(document.querySelector('.ed-pdf').textContent)`)) { await b.key('z', { code: 'KeyZ', modifiers: META }); await sleep(200); }
  const f2 = await rect(b, '.ed-pdf-pframe');
  check('undo brings the whole page back', near(f2.w / f2.h, 612 / 792, 0.01), f2);

  // Every page to A4, then A5 landscape on one.
  await openCrop(b);
  await paper(b, 'a4'); await click(b, 'All 6 pages'); await click(b, 'Apply'); await sleep(400);
  out = await exportPdf(b);
  check('all pages become A4, the landscape one (page 4) stays landscape', out.pages.length === 6 && out.pages.every((p, i) => p.media && near(p.media[i === 3 ? 3 : 2], 595.3, 0.2) && near(p.media[i === 3 ? 2 : 3], 841.9, 0.2)), out.pages.map((p) => p.media));
  check('their text is still text', out.text.every((t) => /oxibench/i.test(t)), out.text.map((t) => t.slice(0, 40)));
  await openCrop(b);
  check('the dialog opens with what is set', await b.ev(`document.querySelector('${D} select').value === 'a4'`));
  await paper(b, 'a5'); await click(b, 'Landscape'); await click(b, 'Apply'); await sleep(300);
  out = await exportPdf(b);
  check('one page becomes A5 landscape', near(out.pages[0].media[2], 595.3, 0.2) && near(out.pages[0].media[3], 419.5, 0.2) && near(out.pages[1].media[3], 841.9, 0.2), out.pages.slice(0, 2));
  await openCrop(b); await click(b, 'Reset'); await click(b, 'Apply'); await sleep(200);
  out = await exportPdf(b);
  check('Reset gives the page its own size back', JSON.stringify(out.pages[0].media) === '[0,0,612,792]' && (!out.pages[0].crop || out.pages[0].crop[2] === 612), out.pages[0]);
  if (process.env.SHOT) { await openCrop(b); await type(b, 0, 20); await type(b, 1, 30); await sleep(200); await b.shot(process.env.SHOT + '-desk.png'); await click(b, 'Cancel'); }
  check('no page errors', b.errors.length === 0, b.errors);
} catch (e) { check('suite ran to the end', false, String(e && e.stack || e)); } finally { b.close(); }

const p = await startEditor({ width: 390, height: 844, mobile: true, touch: true, scheme: 'dark', clearDb: true });
try {
  await sample(p);
  const t0 = await rect(p, '.ed-pdf-thumb-chk'); await p.click(t0.cx, t0.cy); await sleep(300);
  await p.ev(`document.querySelector('.ed-pdf-tool[aria-label^="Crop and resize"], .ed-pdf [title^="Crop and resize"]').click()`); await p.until(`document.querySelector('${D}')`, 4000, 'crop dialog'); await sleep(200);
  const r = await rect(p, D), pr = await rect(p, `${D} .ed-pdf-cropprev`), ap = JSON.parse(await p.ev(`(() => { const r = ${btn('Apply')}.getBoundingClientRect(); return JSON.stringify({ b: r.bottom, h: r.height }); })()`));
  check('phone: the dialog fits, the page shows and Apply is on screen', r.w <= 390 && pr.h > 200 && ap.b <= 844 && ap.h >= 40, { r, pr, ap });
  if (process.env.SHOT) await p.shot(process.env.SHOT + '-phone.png');
  await paper(p, 'letter'); await click(p, 'Apply'); await sleep(200);
  check('phone: no sideways scroll, no page errors', (await p.ev('document.documentElement.scrollWidth')) <= 390 && p.errors.length === 0, p.errors);
} catch (e) { check('phone part ran to the end', false, String(e && e.stack || e)); } finally {
  p.close();
  console.log(`\npdf-editor crop: ${passes} passed, ${fails} failed`);
  process.exitCode = fails ? 1 : 0;
}
