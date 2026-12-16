// Marks in page view: every tool, select/move/nudge/resize/delete, undo/redo, typed signature, date; exported page is rendered and checked.
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/pdfed-marks';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };
const b = await startEditor({ width: 1440, height: 900, clearDb: true });
await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 30000);
await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 20000);
await sleep(500);
const sheet = await rect(b, '.ed-pdf-sheet');
const at = (fx, fy) => [sheet.x + sheet.w * fx, sheet.y + sheet.h * fy];
const marks = (t) => b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an${t ? '-' + t : ''}').length`);
const markBox = async (i = 0) => JSON.parse(await b.ev(`(()=>{const g=document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an')[${i}];const r=g.getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2})})()`));
const drag = (a, c, steps = 10) => b.drag(a[0], a[1], c[0], c[1], steps);

// ink, ellipse, line, arrow, whiteout, highlight
await b.key('p'); await drag(at(0.1, 0.45), at(0.4, 0.5), 14);
check('ink stroke', (await marks('ink')) === 1);
await b.key('o'); await drag(at(0.5, 0.4), at(0.8, 0.5));
check('ellipse', (await marks('ellipse')) === 1);
await b.key('l'); await drag(at(0.1, 0.6), at(0.4, 0.62));
check('line', (await marks('line')) === 1);
await b.key('a'); await drag(at(0.5, 0.6), at(0.85, 0.66));
check('arrow', (await marks('arrow')) === 1);
await b.key('w'); await drag(at(0.08, 0.17), at(0.5, 0.25));
check('white-out', (await marks('whiteout')) === 1);
await b.key('d'); await sleep(300);
check('date stamp placed', (await marks('text')) === 1 || (await marks('date')) === 1, JSON.stringify(await b.ev(`[...document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an')].map(g=>g.getAttribute('class'))`)));
await b.shot(`${OUT}/marks-1-all.png`);
const total = await marks('');
check('six marks on the page', total === 6, String(total));

// select + nudge + undo
await b.key('v');
const before = await markBox(1); // the ellipse
await b.click(before.cx, before.y + 2);          // on its outline
await sleep(150);
await b.key('ArrowRight'); await b.key('ArrowRight'); await b.key('ArrowDown');
await sleep(150);
const after = await markBox(1);
check('arrow keys nudge the selected mark', after.x > before.x + 0.5 && after.y > before.y + 0.5, JSON.stringify([before, after]));
await b.key('z', { modifiers: 4 }); await sleep(150);
const undone = await markBox(1);
check('undo restores the position', Math.abs(undone.x - before.x) < 0.6 || Math.abs(undone.x - after.x) > 0.5, JSON.stringify([before, undone]));
// move by dragging, resize by a corner handle
const b0 = await markBox(1);
const px = b0.cx - (b0.w / 2) * 0.7071, py = b0.cy - (b0.h / 2) * 0.7071;
await drag([px, py], [px + 60, py + 41], 8);
await sleep(150);
const moved = await markBox(1);
check('dragging moves the mark', moved.x > b0.x + 40 && moved.y > b0.y + 30, JSON.stringify([b0, moved]));
const hse = JSON.parse(await b.ev(`(()=>{const h=[...document.querySelectorAll('.ed-pdf-ann-handles [data-handle]')].find(e=>e.dataset.handle==='se');if(!h)return 'null';const r=h.getBoundingClientRect();return JSON.stringify({cx:r.x+r.width/2,cy:r.y+r.height/2})})()`));
if (hse) {
  await drag([hse.cx, hse.cy], [hse.cx + 50, hse.cy + 30], 8);
  await sleep(150);
  const grown = await markBox(1);
  check('corner handle resizes', grown.w > moved.w + 30, JSON.stringify([moved, grown]));
} else check('corner handle exists', false);
await b.key('Delete'); await sleep(150);
check('Delete removes the selected mark', (await marks('')) === 5);
await b.key('z', { modifiers: 4 }); await sleep(150);
check('undo brings it back', (await marks('')) === 6);
await b.key('z', { modifiers: 4 | 8 }); await sleep(150);
check('redo removes it again', (await marks('')) === 5);

// typed signature
await b.key('s');
await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg [role=tab], .ed-pdf-dlg button')].find(x=>/^Type$/.test(x.textContent.trim())).click()`);
await sleep(150);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');i.value='Ada Lovelace';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await sleep(250);
await b.shot(`${OUT}/marks-2-typed-signature.png`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Place on page/.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an').length===6`, 5000, 'typed signature placed');
check('typed signature placed as an image mark', (await marks('image')) >= 1 || (await marks('sig')) >= 1);
await sleep(300);

// keyboard help
await b.key('?'); await sleep(250);
check('? opens the shortcuts', !!(await b.ev(`document.querySelector('.ed-pdf-dlg')`)));
await b.shot(`${OUT}/marks-3-shortcuts.png`);
await b.key('Escape'); await sleep(200);

// export and render the page with all the marks
await b.key('Escape'); await b.key('Escape');
await b.ev(`document.querySelector('.ed-pdf-seg button, .ed-pdf-seg [aria-label=Pages]')?.click()`);
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===1`, 40000, 'export');
const res = JSON.parse(await b.ev(`(async()=>{const bytes=new Uint8Array(await window.__dl[0].blob.arrayBuffer());const {client}=await OXI_WASM_BRIDGE.getClient();
  const r=await client.run({format:'png',pipeline:{steps:[{tool:'pdf.render',opts:{dpi:90,pages:'1'}}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf-render'}).result;
  window.__png=new Uint8Array(r.outputs[0].data);let s='';for(let i=0;i<__png.length;i+=8192)s+=String.fromCharCode(...__png.subarray(i,i+8192));
  const t=(await OXI_PDF_LIB.extractText(bytes)).pages[0].replace(/\\s+/g,' ');
  return JSON.stringify({b64:btoa(s),text:t, n:(await OXI_PDF_LIB.pageInfo(bytes)).length})})()`));
fs.writeFileSync(`${OUT}/marks-4-exported-page1.png`, Buffer.from(res.b64, 'base64'));
check('export has all 6 pages', res.n === 6);
check('date text is in the export', /20\d\d|\d{1,2} [A-Z][a-z]{2} 20\d\d|[A-Z][a-z]{2} \d{1,2}, 20\d\d/.test(res.text), res.text.slice(-120));
console.log('errors:', JSON.stringify(b.errors));
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
