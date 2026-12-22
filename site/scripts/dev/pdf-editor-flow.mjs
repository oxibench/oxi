// Through the real shell: drop a PDF on the home page, open it in the editor (ctx.file), come back with the Tools button, phone touch flow.
import { launch } from './pdf-editor-cdp.mjs';
import { BASE } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/pdfed-flow';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };

// 1. desktop: home -> drop -> editor -> back
{
  const b = await launch({ width: 1440, height: 900, scheme: 'dark' });
  await b.goto(BASE + '?mode=simple');
  await b.until('(window.OXI_TOOL_CODE && OXI_TOOL_CODE("pdf"), window.OXI_PDF_LIB) && window.OXI_LOAD_EDITOR', 20000);
  await b.ev(`(()=>{const bytes=OXI_PDF_LIB.makeSample(3);const f=new File([bytes],'contract.pdf',{type:'application/pdf'});const dt=new DataTransfer();dt.items.add(f);const ev=new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true});window.dispatchEvent(ev)})()`);
  await sleep(1500);
  await b.shot(`${OUT}/flow-1-after-drop.png`);
  const hasCard = await b.ev(`[...document.querySelectorAll('a,button')].some(e=>/PDF editor/i.test(e.textContent))`);
  check('dropping a PDF on home offers the PDF editor', hasCard);
  await b.ev(`[...document.querySelectorAll('a,button')].find(e=>/PDF editor/i.test(e.textContent)&&e.offsetParent)?.click()`);
  await b.until(`document.querySelector('.ed-pdf')`, 15000, 'editor opened from home');
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===3`, 15000, 'ctx.file pages');
  check('ctx.file: the dropped PDF is open with its 3 pages and its name', (await b.ev(`document.querySelector('.ed-pdf-title, .ed-pdf-name input, .ed-pdf-name')?.value || document.querySelector('.ed-pdf-name')?.textContent`)).includes('contract'), await b.ev(`document.querySelector('.ed-pdf-topbar, .ed-pdf-top')?.textContent`));
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===3`, 30000);
  await b.ev(`[...document.querySelectorAll('.ed-pdf button')].find(e=>/Tools/.test(e.textContent))?.click()`);
  await sleep(900);
  check('Tools button leaves the editor', !(await b.ev(`document.querySelector('.ed-pdf')`)) && (await b.ev('location.hash')) !== '#/t/pdf-editor', await b.ev('location.hash'));
  check('no console errors (desktop flow)', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}

// 2. phone: touch gestures
{
  const b = await launch({ width: 390, height: 844, mobile: true, scheme: 'light' });
  await b.goto(BASE + '?mode=simple#/t/pdf-editor');
  await b.until(`document.querySelector('.ed-pdf')`, 30000);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length>=4`, 30000);
  await sleep(400);
  const S = (m, pts) => b.S('Input.dispatchTouchEvent', { type: m, touchPoints: pts });
  const tap = async (x, y) => { await S('touchStart', [{ x, y }]); await S('touchEnd', []); };
  const th = JSON.parse(await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-thumb')].slice(0,3).map(t=>{const r=t.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}))`));
  await tap(th[0][0], th[0][1]); await sleep(300);
  check('tap selects a page on touch', (await b.ev(`document.querySelectorAll('.ed-pdf-thumb.is-sel').length`)) === 1);
  await tap(th[1][0], th[1][1]); await sleep(300);
  check('tapping a second page extends the selection on touch', (await b.ev(`document.querySelectorAll('.ed-pdf-thumb.is-sel').length`)) === 2);
  await b.shot(`${OUT}/flow-2-phone-selected.png`);
  // drag by the grip: page 1 after page 2
  const grip = JSON.parse(await b.ev(`(()=>{const g=document.querySelectorAll('.ed-pdf-thumb')[0].querySelector('.ed-pdf-thumb-grip').getBoundingClientRect();return JSON.stringify([g.x+g.width/2,g.y+g.height/2])})()`));
  const ids0 = await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-thumb')].map(t=>t.dataset.id))`);
  await S('touchStart', [{ x: grip[0], y: grip[1] }]);
  for (let i = 1; i <= 16; i++) { await S('touchMove', [{ x: grip[0] + ((th[2][0] + 60 - grip[0]) * i) / 16, y: grip[1] + ((th[2][1] - grip[1]) * i) / 16 }]); await sleep(16); }
  await S('touchEnd', []);
  await sleep(500);
  const ids1 = await b.ev(`JSON.stringify([...document.querySelectorAll('.ed-pdf-thumb')].map(t=>t.dataset.id))`);
  check('grip drag reorders on touch', ids0 !== ids1, ids0 + ' -> ' + ids1);
  // page view + bottom sheet
  await tap(th[2][0], th[2][1]);
  await b.ev(`document.querySelector('.ed-pdf-thumb-open')?.click()`);
  await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
  await sleep(600);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-tools button')].find(e=>/^Text$/.test(e.textContent.trim()))?.click()`);
  await sleep(300);
  const sh = JSON.parse(await b.ev(`(()=>{const r=document.querySelector('.ed-pdf-sheet').getBoundingClientRect();return JSON.stringify([r.x+r.width*0.3,r.y+r.height*0.5])})()`));
  await tap(sh[0], sh[1]);
  await sleep(500);
  await b.shot(`${OUT}/flow-3-phone-text.png`);
  check('tap with the text tool starts a text box on phone', !!(await b.ev(`document.querySelector('.ed-pdf-edit')`)) || (await b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-text').length`)) > 0);
  check('no console errors (phone flow)', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}
process.exit(fails ? 1 : 0);
