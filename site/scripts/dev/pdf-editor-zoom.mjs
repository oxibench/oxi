// PDF editor: zoom. Real input (trackpad pinch, Ctrl and the wheel, buttons, keys, two fingers) on a short and a 120-page
// PDF: the point under the cursor stays put, sizes change a little every frame, the page never goes blank, nothing is laid
// out or rendered on the way, and only the open page is drawn sharper at the end. Then: a PDF dropped on the start page
// opens in the same editor, with the same tools, as one dropped on the editor itself.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-zoom.mjs
import { startEditor, rect, sleep, BASE } from './pdf-editor-harness.mjs';
import { pdfFromObjects } from './pdf-editor-fixtures.mjs';

const pdfOf = (n) => {
  const o = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`, 3: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' };
  for (let i = 0; i < n; i++) {
    const t = Array.from({ length: 40 }, (_, k) => `BT /F1 12 Tf 60 ${730 - k * 16} Td (Page ${i + 1}, line ${k + 1} of the zoom test, long enough to look like a page) Tj ET`).join('\n');
    o[4 + 2 * i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`;
    o[5 + 2 * i] = `<< /Length ${t.length} >>\nstream\n${t}\nendstream`;
  }
  return pdfFromObjects(o, 1);
};

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + JSON.stringify(x).slice(0, 1500)}`); if (ok) passes++; else fails++; };
const WATCH = `(() => { window.M = { on: false, f: [], src: new Set(), top: 0 }; const q = (s) => document.querySelector(s);
  const tick = () => { if (M.on) { const r = q('.ed-pdf-pframe').getBoundingClientRect(), im = q('.ed-pdf-pv .ed-pdf-paper-img'); M.f.push({ w: r.width, l: r.left, t: r.top, ok: !!im && !im.hidden && im.complete && im.naturalWidth > 0 }); } requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  new MutationObserver((l) => { if (M.on) M.top += l.filter((m) => m.target.closest && m.target.closest('.ed-pdf-strip, .ed-fr-top')).length; }).observe(q('.ed-pdf'), { subtree: true, childList: true });
  new MutationObserver((l) => { for (const m of l) if (M.on && m.target.closest('.ed-pdf-strip')) M.src.add(m.target); }).observe(q('.ed-pdf'), { subtree: true, attributes: true, attributeFilter: ['src'] }); return 1; })()`;

for (const n of [2, 120]) {
  const b = await startEditor({ width: 1440, height: 900, clearDb: true });
  try {
    await b.ev(`(async () => { const f = new File([new Uint8Array(${JSON.stringify([...pdfOf(n)])})], 'z.pdf', { type: 'application/pdf' }); const dt = new DataTransfer(); dt.items.add(f); const t = document.querySelector('.ed-pdf'); for (const k of ['dragenter', 'dragover', 'drop']) t.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()`);
    await b.until(`document.querySelectorAll('.ed-pdf-thumb').length === ${n}`, 60000, `${n} pages`);
    await b.ev(`document.querySelectorAll('.ed-pdf-thumb button[aria-label="Edit this page"]')[0].click()`);
    await b.until(`document.querySelector('.ed-pdf-pv .ed-pdf-paper-img')?.naturalWidth > 0`, 30000, 'page picture');
    await sleep(1500);
    await b.ev(WATCH);
    const pv = await rect(b, '.ed-pdf-pv');
    const c = [Math.round(pv.cx + 60), Math.round(pv.cy - 40)];
    const run = async (name, go, at, maxStep) => {
      await b.ev('M.f = []; M.src.clear(); M.top = 0; M.on = true; 1');
      await sleep(60);
      await go();
      await sleep(120);
      const mid = await b.ev('M.top');
      await sleep(900);
      const r = JSON.parse(await b.ev(`(() => { M.on = false; const f = M.f, at = ${JSON.stringify(at)}; let drift = 0, step = 0; const u = (x) => [(at[0] - x.l) / x.w, (at[1] - x.t) / x.w], a = u(f[0]); f.forEach((x, i) => { const v = u(x); drift = Math.max(drift, Math.hypot(v[0] - a[0], v[1] - a[1]) * x.w); if (i) step = Math.max(step, Math.abs(Math.log(x.w / f[i - 1].w))); }); return JSON.stringify({ from: f[0].w, to: f[f.length - 1].w, drift, step, sizes: new Set(f.map((x) => x.w.toFixed(1))).size, blank: f.filter((x) => !x.ok).length, strip: M.src.size }); })()`));
      check(`${n} pages, ${name}: glides, stays on its point, never blank`, Math.abs(r.to - r.from) > 20 && r.sizes >= 5 && r.step < maxStep && r.drift < 2 && !r.blank, r);
      check(`${n} pages, ${name}: header and page strip are left alone while it moves, no other page is drawn`, mid <= 2 && r.strip === 0, { mid, ...r });
    };
    const wheel = (d) => b.S('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c[0], y: c[1], deltaX: 0, deltaY: d, modifiers: 2 });
    const pinch = async (d, k) => { for (let i = 0; i < k; i++) await wheel(d); };
    await pinch(-8, 9); await sleep(900); // past the size of the view: below it the page sits in the middle
    const mid = [pv.x + (await b.ev(`document.querySelector('.ed-pdf-pv').clientWidth`)) / 2, pv.y + (await b.ev(`document.querySelector('.ed-pdf-pv').clientHeight`)) / 2];
    await run('trackpad pinch', () => pinch(-3, 15), c, 0.25);
    await run('Ctrl and the wheel', async () => { for (let i = 0; i < 3; i++) { await wheel(-100); await sleep(90); } }, c, 0.25);
    const out = await rect(b, '.ed-pdf-zoomgroup [aria-label^="Zoom out"]');
    await run('zoom button', () => b.click(out.cx, out.cy), mid, 0.18);
    await b.ev(`document.querySelector('.ed-pdf-pv').focus()`);
    await run('⌘ and minus', () => b.key('-', { code: 'Minus', modifiers: 4 }), mid, 0.18);
    await b.key('0', { code: 'Digit0', modifiers: 4 });
    await sleep(900);
    check(`${n} pages, ⌘0 fits the page in the view again`, await b.ev(`(() => { const r = document.querySelector('.ed-pdf-pframe').getBoundingClientRect(), v = document.querySelector('.ed-pdf-pv').getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom && r.left >= v.left && r.right <= v.right; })()`));
    check(`${n} pages: no console errors`, b.errors.length === 0, b.errors);
  } catch (e) { check(`${n} pages: ran to the end`, false, e.stack || String(e)); } finally { b.close(); }
}

/* ---------------------------------------------------------------- two fingers */
const p = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true });
try {
  await p.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find((x) => /sample/i.test(x.textContent)).click()`);
  await p.until(`document.querySelectorAll('.ed-pdf-thumb').length === 6`, 20000);
  await p.ev(`document.querySelectorAll('.ed-pdf-thumb button[aria-label="Edit this page"]')[0].click()`);
  await sleep(1000);
  const a = await rect(p, '.ed-pdf-pframe');
  const touch = (type, d) => p.S('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: a.cx - d, y: a.cy, id: 1 }, { x: a.cx + d, y: a.cy, id: 2 }] });
  await touch('touchStart', 40);
  for (let d = 44; d <= 80; d += 4) { await touch('touchMove', d); await sleep(16); }
  await touch('touchEnd');
  await sleep(600);
  const z = await rect(p, '.ed-pdf-pframe');
  check('two fingers twice as far apart: the page is twice as large, the web page is not zoomed', Math.abs(z.w / a.w - 2) < 0.1 && await p.ev('visualViewport.scale === 1'), [a.w, z.w]);
  check('phone: no console errors', p.errors.length === 0, p.errors);
} catch (e) { check('phone part ran to the end', false, e.stack || String(e)); } finally { p.close(); }

/* ---------------------------------------------------------------- dropped on the start page, or on the editor */
const tools = [];
for (const how of ['start page', 'editor']) {
  const d = await startEditor({ width: 1440, height: 900, clearDb: true });
  try {
    await d.ev(`(window.__cleanups || []).splice(0).forEach((f) => f()); window.__ed && window.__ed(); document.getElementById('ed-test-mount').remove(); 1`);
    if (how === 'editor') { await d.ev(`location.hash = '#/t/pdf-editor'; 1`); await d.until(`document.querySelector('.ed-pdf-empty')`, 15000, 'empty editor'); }
    await d.ev(`(() => { const f = new File([OXI_PDF_LIB.makeSample(3)], 'way.pdf', { type: 'application/pdf' }); const dt = new DataTransfer(); dt.items.add(f); const t = ${how === 'editor' ? `document.querySelector('.ed-pdf')` : 'document.body'}; for (const k of ['dragenter', 'dragover', 'drop']) t.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()`);
    if (how === 'start page') { await d.until(`[...document.querySelectorAll('button, a')].some((x) => /Open in PDF editor/.test(x.textContent))`, 15000, 'Open in PDF editor'); await d.ev(`[...document.querySelectorAll('button, a')].find((x) => /Open in PDF editor/.test(x.textContent)).click()`); }
    await d.until(`document.querySelectorAll('.ed-pdf-thumb').length === 3`, 20000, 'pages');
    const names = `[...document.querySelectorAll('.ed-pdf-tools button:not(.ed-fr-tmore), .ed-pdf-edittext')].map((x) => x.getAttribute('aria-label') || x.title).join('|')`;
    const grid = await d.ev(names);
    await sleep(500);
    const e = await rect(d, '.ed-pdf-edittext');
    await d.click(e.cx, e.cy);
    await d.until(`document.querySelectorAll('.ed-pdf-tl-line').length > 0`, 8000, 'editable lines');
    tools.push([grid, await d.ev(names)]);
    check(`dropped on the ${how}: Edit text is there and works`, true);
  } catch (e) { check(`dropped on the ${how}: ran to the end`, false, e.stack || String(e)); } finally { d.close(); }
}
check('both ways give the same tools', tools.length === 2 && JSON.stringify(tools[0]) === JSON.stringify(tools[1]) && tools[0][0].includes('Edit text'), tools);
console.log(`\npdf-editor-zoom: ${passes} passed, ${fails} failed (${BASE})`);
process.exit(fails ? 1 : 0);
