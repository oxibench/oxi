// End to end: open a generated PDF, reorder, rotate, delete, write text, sign, highlight, export, re-open the export.
import { startEditor, rect, clickSel, sleep } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); if (!ok) fails++; };
const b = await startEditor({ width: 1440, height: 900, clearDb: true });
const titles = async () => JSON.parse(await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-thumb')].map(t=>t.getAttribute('aria-label')))`));
const order = async () => JSON.parse(await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-thumb')].map(t=>t.dataset.id))`));

await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
await b.until(`[...document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img')].filter(i=>!i.hidden && i.getAttribute('src')).length===6`, 30000);
check('sample opened with 6 pages', (await titles()).length === 6);

// --- reorder: drag page 1 after page 6
const ids0 = await order();
const r1 = await rect(b, '.ed-pdf-thumb', 0), r6 = await rect(b, '.ed-pdf-thumb', 5), r5 = await rect(b, '.ed-pdf-thumb', 4);
await b.drag(r1.cx, r1.cy, r6.cx + 50, r6.cy, 24);
await sleep(500);
const ids1 = await order();
check('drag moved page 1 to the end', ids1[5] === ids0[0] && ids1[0] === ids0[1], JSON.stringify([ids0, ids1]));
await b.shot(`${OUT}/e2e-1-reordered.png`);

// --- rotate: select first page (sample page 2) and press R
await clickSel(b, '.ed-pdf-thumb', 0);
await b.key('r');
await sleep(300);
const rot = await b.ev(`document.querySelector('.ed-pdf-thumb .ed-pdf-paper-img').style.transform`);
check('R rotates the selected page 90deg', /rotate\(90deg\)/.test(rot), rot);

// --- delete: sample page 5 (index 3 now: order is 2,3,4,5,6,1)
await clickSel(b, '.ed-pdf-thumb', 3);
await b.key('Delete');
await sleep(400);
check('Delete removes the page', (await titles()).length === 5);

// undo / redo
await b.key('z', { modifiers: 4 });
await sleep(300);
check('Cmd+Z restores it', (await titles()).length === 6);
await b.key('z', { modifiers: 4 | 8 });
await sleep(300);
check('Shift+Cmd+Z redoes the delete', (await titles()).length === 5);

// --- open the second thumbnail (sample page 3) in page view
await b.dblclick((await rect(b, '.ed-pdf-thumb', 1)).cx, (await rect(b, '.ed-pdf-thumb', 1)).cy);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 20000);
await sleep(400);
await b.shot(`${OUT}/e2e-2-pageview.png`);
check('double-click opens page view', true);

// --- text
await b.key('t');
const sheet = await rect(b, '.ed-pdf-sheet');
await b.click(sheet.x + sheet.w * 0.15, sheet.y + sheet.h * 0.55);
await b.until(`document.querySelector('.ed-pdf-edit')`, 3000);
await b.type('Hello from the editor');
await sleep(100);
await b.key('Escape');
await sleep(300);
const n1 = await b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-text').length`);
check('text mark added', n1 === 1, 'count=' + n1 + ' aids=' + await b.ev(`JSON.stringify([...document.querySelectorAll('[data-aid]')].map(e=>e.getAttribute('class')))`));

// --- highlight over the text
await b.key('h');
await b.drag(sheet.x + sheet.w * 0.1, sheet.y + sheet.h * 0.54, sheet.x + sheet.w * 0.7, sheet.y + sheet.h * 0.585, 10);
await sleep(200);
check('highlight added', (await b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-highlight').length`)) === 1);

// --- rectangle then select/move it
await b.key('u');
await b.drag(sheet.x + sheet.w * 0.55, sheet.y + sheet.h * 0.7, sheet.x + sheet.w * 0.85, sheet.y + sheet.h * 0.8, 10);
await sleep(200);
check('rectangle added and selected', (await b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-rect').length`)) === 1 && (await b.ev(`document.querySelectorAll('.ed-pdf-ann-handles [data-handle]').length`)) >= 8);

// --- signature: draw
await b.key('s');
await b.until(`document.querySelector('.ed-pdf-sig-canvas')`, 3000);
await sleep(200);
const cv = await rect(b, '.ed-pdf-sig-canvas');
await b.mouse('mouseMoved', cv.x + 30, cv.y + 120);
await b.mouse('mousePressed', cv.x + 30, cv.y + 120);
for (let i = 0; i <= 30; i++) { const t = i / 30; await b.mouse('mouseMoved', cv.x + 30 + t * 220, cv.y + 120 - Math.sin(t * 9) * 40 - t * 30, { buttons: 1 }); }
await b.mouse('mouseReleased', cv.x + 250, cv.y + 60);
await sleep(150);
await b.shot(`${OUT}/e2e-3-signature-dialog.png`);
await b.ev(`document.querySelector('.ed-pdf-dlg [class*=ed-pdf-btn--primary]').click()`);
await b.until(`document.querySelector('.ed-pdf-sheet g.ed-pdf-an-sig')`, 3000);
check('signature placed', true);
await sleep(300);
await b.shot(`${OUT}/e2e-4-annotated.png`);

// --- back to organize, export
await b.key('Escape'); await b.key('Escape'); await b.key('Escape');
await sleep(200);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='organize'`, 3000);
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg--export input[type=text]'); i.value='e2e out'; i.dispatchEvent(new Event('input'))})()`);
await b.shot(`${OUT}/e2e-5-export-dialog.png`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===1`, 30000, 'download');
await b.shot(`${OUT}/e2e-6-exported.png`);
const info = JSON.parse(await b.ev(`(async()=>{
  const d = window.__dl[0]; const bytes = new Uint8Array(await d.blob.arrayBuffer());
  const L = OXI_PDF_LIB;
  const pi = await L.pageInfo(bytes);
  const tx = await L.extractText(bytes);
  const {client} = await OXI_WASM_BRIDGE.getClient();
  const res = await client.run({format:'png',pipeline:{steps:[{tool:'pdf.render',opts:{dpi:60}}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf-render'}).result;
  window.__pngs = res.outputs.map(o=>o.data);
  // second opinion from the engine's own text extractor
  const ex = await client.run({pipeline:{steps:[{tool:'pdf.extract-text'}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;
  const exText = ex.outputs.map(o=>new TextDecoder().decode(o.data)).join('\\n');
  return JSON.stringify({name:d.name, size:bytes.length, pages: pi.map(p=>[Math.round(p.w),Math.round(p.h),p.rotate]), text: tx.pages.map(t=>t.replace(/\\s+/g,' ')), rendered: res.outputs.length, exText});
})()`));
console.log(JSON.stringify({...info, exText: info.exText.length + ' chars'}));
check('downloaded e2e out.pdf', info.name === 'e2e out.pdf');
check('5 pages', info.pages.length === 5);
const nums = info.text.map((t) => (/sample page (\d)/.exec(t) || [])[1]);
check('order is 2,3,4,6,1 after drag + delete of page 5', nums.join(',') === '2,3,4,6,1', nums.join(','));
check('first page rotated 90', info.pages[0][2] === 90 && info.pages[0][0] === 792);
check('annotation text in the exported PDF', /Hello from the editor/.test(info.text[1]));
check('engine extracts the annotation text too', /Hello from the editor/.test(info.exText));
check('engine renders all 5 pages', info.rendered === 5);
// save the rendering of the annotated page to look at
const png = await b.ev(`(()=>{const u=window.__pngs[1]; let s=''; const a=new Uint8Array(u); for(let i=0;i<a.length;i+=8192) s+=String.fromCharCode(...a.subarray(i,i+8192)); return btoa(s)})()`);
fs.writeFileSync(`${OUT}/e2e-7-export-page2.png`, Buffer.from(png, 'base64'));
console.log('errors:', b.errors, 'toasts:', await b.ev('JSON.stringify(window.__toasts)'));
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
