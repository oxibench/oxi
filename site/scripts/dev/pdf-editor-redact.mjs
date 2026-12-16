// Real redaction: a sentence under a Redact box must be gone from the exported file (our own text extraction AND the engine's
// pdf.extract-text), the page is rebuilt as a >= 200 dpi picture with the box burned in, text on other pages still extracts,
// and a White-out over the same words (control) leaves the text in the file.  Also checks the Extract path and flatten mode.
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/pdfed-redact';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };
const b = await startEditor({ width: 1440, height: 900, clearDb: true });
await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 40000);
await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 30000);
await sleep(500);
let sheet = await rect(b, '.ed-pdf-sheet');
const at = (fx, fy) => [sheet.x + sheet.w * fx, sheet.y + sheet.h * fy];
const marks = (t) => b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an${t ? '-' + t : ''}').length`);
const typeText = async (fx, fy, text) => {
  await b.key('t'); await b.click(...at(fx, fy));
  await b.until(`document.querySelector('.ed-pdf-edit')`, 3000);
  await b.type(text); await b.key('Escape'); await sleep(200);
};
// sample page 1: "This is page 1 of 6 of the sample document." sits at y = 240 pt from the top (612 x 792 pt page)
const BOX = [[40 / 612, 222 / 792], [400 / 612, 250 / 792]];

// a mark UNDER the redaction, and one far away from it (must stay as real text)
await typeText(0.09, 0.298, 'Secret mark');
await typeText(0.09, 0.62, 'Visible note');
check('two text marks', (await marks('text')) === 2);
// Redact tool: inspector copy
await b.key('x'); await sleep(200);
const insp1 = await b.ev(`document.querySelector('.ed-pdf-inspector').textContent`);
check('inspector says what Redact does (removed for good on export, page becomes a picture)', /for good/.test(insp1) && /export/i.test(insp1) && /220 dpi picture/.test(insp1) && /no longer be selected or searched/.test(insp1), insp1.slice(0, 300));
const toolTitles = JSON.parse(await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-tool')].map(t=>t.title))`));
check('tool strip: Redact tool, White-out labelled as cosmetic', toolTitles.some((t) => /^Redact \(X\)/.test(t)) && toolTitles.some((t) => /^White-out \(W\).*cosmetic/.test(t)), JSON.stringify(toolTitles));
await b.drag(...at(...BOX[0]), ...at(...BOX[1]), 14);
await sleep(250);
check('redaction mark drawn (black box)', (await marks('redact')) === 1);
const fill = await b.ev(`document.querySelector('.ed-pdf-sheet g.ed-pdf-an-redact rect.ed-pdf-redact').getAttribute('fill')`);
check('the box is solid black', fill === '#000000', fill);
await b.shot(`${OUT}/redact-1-page.png`);
// select it: inspector
await b.key('v');
await b.click(...at(0.3, 0.298)); await sleep(250);
const insp2 = await b.ev(`document.querySelector('.ed-pdf-inspector').textContent`);
check('selected redaction: inspector copy', /Redaction/.test(insp2) && /gone from the file/.test(insp2), insp2.slice(0, 200));
await b.key('Escape');
// control: white-out over the same words on page 3
await b.key('PageDown'); await b.key('PageDown'); await sleep(900);
await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 20000);
sheet = await rect(b, '.ed-pdf-sheet');
await b.key('w');
const wi = await b.ev(`document.querySelector('.ed-pdf-inspector').textContent`);
await b.drag(...at(...BOX[0]), ...at(...BOX[1]), 14);
await sleep(250);
check('control: white-out on page 3', (await marks('whiteout')) === 1);
await b.key('v');
await b.click(...at(0.3, 0.298)); await sleep(250);
const insp3 = await b.ev(`document.querySelector('.ed-pdf-inspector').textContent`);
check('white-out inspector copy says it is cosmetic and the text stays', /Cosmetic only/.test(insp3) && /stays in the file/.test(insp3) && /Use Redact/.test(insp3), insp3.slice(0, 260));
void wi;
await b.key('Escape');

// ---- export (vector mode, the default)
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
const expText = await b.ev(`document.querySelector('.ed-pdf-dlg--export').textContent`);
check('export dialog explains the redaction', /1 page with a redaction will be rebuilt as 220 dpi pictures/.test(expText) && /removed from the file/.test(expText), expText.slice(0, 500));
await b.shot(`${OUT}/redact-2-export-dialog.png`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===1`, 60000, 'export');
const doneTxt = await b.ev(`document.querySelector('.ed-pdf-dlg--export .ed-pdf-done')?.textContent || ''`);
check('done line mentions the redacted page', /1 page redacted/.test(doneTxt), doneTxt);

const analyse = (idx) => `(async()=>{
  const L = OXI_PDF_LIB;
  const bytes = new Uint8Array(await window.__dl[${idx}].blob.arrayBuffer());
  const lib = (await L.extractText(bytes)).pages.map(t => t.replace(/\\s+/g,' '));
  const {client} = await OXI_WASM_BRIDGE.getClient();
  const ex = await client.run({pipeline:{steps:[{tool:'pdf.extract-text'}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;
  const eng = new TextDecoder().decode(ex.outputs[0].data).replace(/\\s+/g,' ');
  const latin = new TextDecoder('latin1').decode(bytes);
  const widths = [...latin.matchAll(/\\/Width (\\d+)/g)].map(m=>+m[1]);
  const heights = [...latin.matchAll(/\\/Height (\\d+)/g)].map(m=>+m[1]);
  const info = await L.pageInfo(bytes);
  const r = await client.run({format:'png',pipeline:{steps:[{tool:'pdf.render',opts:{dpi:72,pages:'1'}}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf-render'}).result;
  const bmp = await createImageBitmap(new Blob([r.outputs[0].data],{type:'image/png'}));
  const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const c = cv.getContext('2d'); c.drawImage(bmp,0,0);
  const px = (x,y) => Array.from(c.getImageData(Math.round(x),Math.round(y),1,1).data.slice(0,3));
  let s=''; const u=new Uint8Array(r.outputs[0].data); for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192));
  return JSON.stringify({ lib, eng, widths, heights, pages: info.map(p=>[Math.round(p.w),Math.round(p.h)]), inside: px(225,236), outside: px(520,236), cnt: (eng.match(/It was generated in your browser/g)||[]).length, size: bytes.length, hasFontP1: false, png: btoa(s) });
})()`;
const A = JSON.parse(await b.ev(analyse(0)));
fs.writeFileSync(`${OUT}/redact-3-exported-page1.png`, Buffer.from(A.png, 'base64'));
const libAll = A.lib.join(' | ');
check('export keeps 6 pages', A.pages.length === 6);
check('our extraction: the redacted sentence is gone from page 1', !/sample document/.test(A.lib[0]) && !/This is page 1/.test(A.lib[0]), A.lib[0]);
check('engine pdf.extract-text: the redacted sentence is gone', !/This is page 1 of 6/.test(A.eng), A.eng.slice(0, 200));
check('the mark that was under the box is gone too', !/Secret mark/.test(libAll) && !/Secret mark/.test(A.eng));
check('the mark far from the box is still real text (our extraction + engine)', /Visible note/.test(A.lib[0]) && /Visible note/.test(A.eng), A.lib[0]);
check('other pages keep their text (page 2, page 4, page 6)', /This is page 2 of 6/.test(A.lib[1]) && /This is page 4 of 6/.test(A.lib[3]) && /This is page 6 of 6/.test(A.lib[5]) && /This is page 2 of 6/.test(A.eng) && /This is page 6 of 6/.test(A.eng));
check('control: white-out page 3 still has the covered text in the file', /This is page 3 of 6/.test(A.lib[2]) && /This is page 3 of 6/.test(A.eng), A.lib[2]);
check('the rest of the redacted page is a picture, as the copy says (no "It was generated" on page 1)', !/It was generated in your browser/.test(A.lib[0]) && A.cnt === 5, `lib0=${A.lib[0]} cnt=${A.cnt}`);
const wmax = Math.max(...A.widths), hmax = Math.max(...A.heights);
const dpi = (wmax / 612) * 72;
check(`redacted page is a picture at >= 200 dpi (${wmax} x ${hmax} px = ${dpi.toFixed(1)} dpi)`, dpi >= 200 && dpi < 240 && Math.abs(hmax / 792 * 72 - dpi) < 1);
check('black box is burned in (pixel inside is black, pixel beside it is not)', A.inside.every((v) => v < 25) && A.outside.some((v) => v > 200), JSON.stringify([A.inside, A.outside]));
check('other pages stay small vectors (file well under a flattened export)', A.size < 900000, String(A.size));
console.log(`  export size ${(A.size / 1024).toFixed(0)} KB, redacted page image ${wmax}x${hmax}px`);

// ---- Extract path: select page 1 in Pages view, Extract -> same guarantee
await b.ev(`document.querySelector('.ed-pdf-dlg')?.close()`); await sleep(200);
await b.ev(`document.querySelector('.ed-pdf-seg button').click()`);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='organize'`, 4000);
await sleep(300);
await b.click((await rect(b, '.ed-pdf-thumb', 0)).cx, (await rect(b, '.ed-pdf-thumb', 0)).cy);
await b.ev(`[...document.querySelectorAll('.ed-pdf-tools .ed-pdf-tool')].find(x=>x.getAttribute('aria-label')==='Extract').click()`);
await b.until(`window.__dl.length===2`, 40000, 'extract');
const X = JSON.parse(await b.ev(analyse(1)));
check('Extract to new PDF also removes the redacted content', X.pages.length === 1 && !/sample document/.test(X.lib[0]) && !/This is page 1/.test(X.eng) && /Visible note/.test(X.lib[0]), X.lib[0]);

// ---- flatten mode
await b.ev(`document.querySelector('.ed-pdf-dlg')?.close()`); await sleep(200);
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Flatten to images/.test(x.textContent)).click()`);
await sleep(200);
const flatNote = await b.ev(`document.querySelector('.ed-pdf-dlg--export').textContent`);
check('flatten mode note mentions the burned-in boxes', /burned into the picture/.test(flatNote), flatNote.slice(0, 400));
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===3`, 90000, 'flatten export');
const F = JSON.parse(await b.ev(analyse(2)));
check('flattened export: no text at all, black box present', F.lib.join('').trim() === '' && F.eng.trim() === '' && F.inside.every((v) => v < 40), JSON.stringify([F.lib, F.eng.slice(0, 50), F.inside]));
console.log('errors:', JSON.stringify(b.errors));
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
