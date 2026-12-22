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
// ---- the editor's side of the shell contract: ctx.close, ctx.acceptFiles (drop + paste), Esc, redaction and signature screens at both widths
async function contract(tag, { width, height, mobile, scheme }) {
  const b = await launch({ width, height, mobile, scheme });
  await b.goto(BASE + '?mode=simple#/t/pdf-editor');
  await b.until(`document.querySelector('.ed-pdf')`, 30000, 'editor mounted in shell');
  await b.ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(scheme)})`).catch(() => {});
  const hash = () => b.ev(`location.hash`);
  const thumbs = () => b.ev(`document.querySelectorAll('.ed-pdf-thumb').length`);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 60000);
  // drop a PDF anywhere on the window: the shell hands it to the handler the editor registered through ctx.acceptFiles
  await b.ev(`(()=>{const dt=new DataTransfer();dt.items.add(new File([OXI_PDF_LIB.makeSample(3)],'extra.pdf',{type:'application/pdf'}));window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))})()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===9`, 15000, 'dropped pdf pages');
  check(`${tag}: a PDF dropped on the window adds its 3 pages (acceptFiles)`, (await thumbs()) === 9 && (await hash()).includes('pdf-editor'));
  // paste a picture
  await b.ev(`(async()=>{const c=document.createElement('canvas');c.width=40;c.height=30;const x=c.getContext('2d');x.fillStyle='#16a34a';x.fillRect(0,0,40,30);const bl=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([bl],'pasted.png',{type:'image/png'}));document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===10`, 15000, 'pasted picture page');
  check(`${tag}: a picture pasted anywhere becomes a page (and is added once)`, (await thumbs()) === 10);
  await sleep(500);
  check(`${tag}: no second add after the paste settles`, (await thumbs()) === 10);
  // Esc: page view -> pages view (stays in the editor) -> clears the selection (stays) -> leaves
  await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[1].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
  await sleep(300);
  await b.key('Escape'); await sleep(250);
  check(`${tag}: Esc in page view returns to the pages (editor stays open)`, (await b.ev(`document.querySelector('.ed-pdf')?.dataset.edView`)) === 'organize' && (await hash()).includes('pdf-editor'), await hash());
  await b.key('Escape'); await sleep(250);
  check(`${tag}: Esc clears the page selection (editor stays open)`, (await b.ev(`document.querySelectorAll('.ed-pdf-thumb.is-sel').length`)) === 0 && (await hash()).includes('pdf-editor'), await hash());
  await b.key('Escape');
  for (let i = 0; i < 30 && !(await b.ev(`Boolean(document.querySelector('.ed-fr-dlg [data-id=go]'))`)); i++) await sleep(100);
  await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(900); // changes in no file: it asks first
  check(`${tag}: Esc with nothing left to close leaves the editor (shell goes back)`, !(await hash()).includes('pdf-editor'), await hash());
  // reopen: "← Tools" calls ctx.close
  await b.ev(`location.hash='#/t/pdf-editor'`);
  await b.until(`document.querySelector('.ed-pdf')`, 15000, 'editor reopened');
  await sleep(600);
  await b.ev(`document.querySelector('.ed-pdf-back').click()`); await sleep(500);
  await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
  check(`${tag}: the "← Tools" button leaves the editor (ctx.close)`, !(await hash()).includes('pdf-editor') && !(await b.ev(`!!document.querySelector('.ed-pdf')`)), await hash());
  // screens: redaction, typed signature, export with the redaction note
  await b.ev(`location.hash='#/t/pdf-editor'`);
  await b.until(`document.querySelector('.ed-pdf')`, 15000);
  await sleep(500);
  const hasPages = await thumbs();
  if (!hasPages) { await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`); await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length>=6`, 60000); }
  await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
  await b.until(`document.querySelector('.ed-pdf-sheet .ed-pdf-paper-img')?.getAttribute('src')`, 30000);
  await sleep(500);
  const sh = JSON.parse(await b.ev(`(()=>{const r=document.querySelector('.ed-pdf-sheet').getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height})})()`));
  const at = (fx, fy) => [sh.x + sh.w * fx, sh.y + sh.h * fy];
  await b.key('x'); await sleep(150);
  await b.drag(...at(40 / 612, 222 / 792), ...at(400 / 612, 250 / 792), 12); await sleep(250);
  check(`${tag}: Redact tool draws a black box`, (await b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-redact').length`)) === 1);
  check(`${tag}: Redact is in the tool strip`, await b.ev(`!![...document.querySelectorAll('.ed-pdf-tool')].find(t=>t.getAttribute('aria-label')==='Redact')`));
  if (mobile) { await b.ev(`document.querySelector('.ed-pdf-tool--sheet').click()`); await sleep(350); }
  await b.shot(`${OUT}/shell-${tag}-3-redact.png`);
  if (mobile) { await b.ev(`document.querySelector('.ed-pdf-sheethandle')?.click()`); await sleep(250); }
  await b.key('v'); await b.key('s'); await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg [role=tab]')].find(x=>x.textContent.trim()==='Type').click()`);
  await b.until(`[...document.fonts].filter(f=>/Oxi (Great Vibes|Reenie Beanie)/.test(f.family)&&f.status==='loaded').length===2`, 8000);
  await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');i.value='Grace Hopper';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(400);
  await b.shot(`${OUT}/shell-${tag}-4-signature.png`);
  await b.key('Escape'); await sleep(250);
  if (mobile) await b.ev(`document.querySelector('.ed-pdf-dlg')?.close()`);
  await b.ev(`document.querySelector('.ed-pdf-dlg')?.close()`);
  await b.ev(`document.querySelector('.ed-pdf-top .ed-hd-btn--primary').click()`);
  await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
  await sleep(300);
  await b.shot(`${OUT}/shell-${tag}-5-export.png`);
  const og = JSON.parse(await b.ev(`(()=>{const d=document.querySelector('.ed-pdf-dlg--export').getBoundingClientRect();return JSON.stringify({l:d.left,r:d.right,t:d.top,b:d.bottom,w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth,txt:document.querySelector('.ed-pdf-dlg--export').textContent})})()`));
  check(`${tag}: export dialog fits the screen and mentions the redaction`, og.l >= 0 && og.r <= og.w && og.sw <= og.w && /redaction/.test(og.txt), JSON.stringify({ ...og, txt: undefined }));
  check(`${tag}: no console errors (contract run)`, b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}
await contract('d1440', { width: 1440, height: 900, scheme: 'dark' });
await contract('l390', { width: 390, height: 844, mobile: true, scheme: 'light' });
await run('d1440', { width: 1440, height: 900, scheme: 'dark' });
await run('l1440', { width: 1440, height: 900, scheme: 'light' });
await run('d390', { width: 390, height: 844, mobile: true, scheme: 'dark' });
await run('l390', { width: 390, height: 844, mobile: true, scheme: 'light' });
process.exit(fails ? 1 : 0);
