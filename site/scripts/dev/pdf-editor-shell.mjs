// Drives the PDF editor inside the real Oxibench shell (#/t/pdf-editor): layout, themes, phone, back button, screenshots.
import { launch } from './pdf-editor-cdp.mjs';
import { BASE } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/pdfed-shots';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };

async function run(tag, { width, height, mobile, scheme }) {
  const b = await launch({ width, height, mobile, scheme });
  await b.goto(BASE + '?mode=simple#/t/pdf-editor');
  await b.until(`document.querySelector('.ed-pdf')`, 30000, 'editor mounted in shell');
  await b.ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(scheme)})`).catch(() => {});
  await sleep(500);
  await b.shot(`${OUT}/shell-${tag}-0-empty.png`);
  const geo = JSON.parse(await b.ev(`(()=>{const r=document.querySelector('.ed-pdf').getBoundingClientRect();const n=document.querySelector('.nav')?.getBoundingClientRect();return JSON.stringify({top:r.top,h:r.height,vh:innerHeight,nav:n&&n.height,sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sh:document.documentElement.scrollHeight})})()`));
  check(`${tag}: editor fills the viewport under the nav`, Math.abs(geo.top + geo.h - geo.vh) < 2, JSON.stringify(geo));
  check(`${tag}: no horizontal overflow`, geo.sw <= geo.cw, JSON.stringify(geo));
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 20000);
  await b.until(`[...document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img')].filter(i=>i.getAttribute('src')).length===6`, 30000);
  await sleep(400);
  await b.shot(`${OUT}/shell-${tag}-1-organize.png`);
  // open page 2 and annotate
  await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[1].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
  await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 20000);
  await sleep(500);
  await b.shot(`${OUT}/shell-${tag}-2-page.png`);
  check(`${tag}: no console errors`, b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}
await run('d1440', { width: 1440, height: 900, scheme: 'dark' });
await run('l1440', { width: 1440, height: 900, scheme: 'light' });
await run('d390', { width: 390, height: 844, mobile: true, scheme: 'dark' });
await run('l390', { width: 390, height: 844, mobile: true, scheme: 'light' });
process.exit(fails ? 1 : 0);
