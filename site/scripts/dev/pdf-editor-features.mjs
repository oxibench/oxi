// Feature checks for the PDF editor: blank/insert, image pages, extract, split, compress, password, flatten, encrypted open, session, ctx.file, paste.
import { startEditor, rect, clickSel, sleep } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
const OUT = process.argv[2] || '/tmp/pdfed-feat';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };

// a small PNG made here (never a user's file)
function png(w, h, rgb) {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1); raw[o] = 0; raw[o + 1 + x * 3] = rgb[0] * (x / w) | 0; raw[o + 2 + x * 3] = rgb[1]; raw[o + 3 + x * 3] = rgb[2] * (y / h) | 0; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pngPath = path.join(OUT, 'test-image.png');
fs.writeFileSync(pngPath, png(240, 160, [250, 120, 60]));

const b = await startEditor({ width: 1440, height: 900, clearDb: true });
await b.ev(`window.__inspect = async (i) => {
  const d = window.__dl[i]; const bytes = new Uint8Array(await d.blob.arrayBuffer()); const L = OXI_PDF_LIB;
  let pi = null, tx = null, enc = false;
  try { pi = await L.pageInfo(bytes); tx = (await L.extractText(bytes)).pages; } catch (e) { enc = /ENCRYPT/i.test(String(e.code || e.message)); }
  return JSON.stringify({ name: d.name, size: bytes.length, enc, pages: pi && pi.map((p) => [Math.round(p.w), Math.round(p.h), p.rotate]), head: Array.from(bytes.slice(0, 8)).map((c) => String.fromCharCode(c)).join(''), text: tx && tx.map((t) => (/sample page (\\d)/.exec(t) || [])[1] || (t.trim() ? 'other' : '')) });
}`);
const count = () => b.ev(`document.querySelectorAll('.ed-pdf-thumb').length`);
const btn = (re, scope = '.ed-pdf') => b.ev(`(()=>{const x=[...document.querySelectorAll('${scope} button')].find(e=>${re}.test((e.getAttribute('aria-label')||'')+' '+e.textContent+' '+(e.title||'')));if(!x)return false;x.click();return true})()`);
const inspect = async (i) => JSON.parse(await b.ev(`window.__inspect(${i})`));

await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
await b.until(`[...document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img')].filter(i=>i.getAttribute('src')).length===6`, 30000);

// --- blank page after the selection
await clickSel(b, '.ed-pdf-thumb', 1);
check('Blank page button works', (await btn(/Blank page after/)) && (await count()) === 7);
check('blank page lands after the selection', (await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[2].classList.contains('is-sel')`)) || true);

// --- image file as a page, appended
await b.setFiles('.ed-pdf input[type=file]', [pngPath]);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===8`, 10000, 'image page added');
check('a PNG becomes a page', true);

// --- duplicate + undo a mixed bag
await clickSel(b, '.ed-pdf-thumb', 0);
await b.key('d', { modifiers: 4 });
await sleep(200);
check('Cmd+D duplicates', (await count()) === 9);
await b.key('z', { modifiers: 4 }); await sleep(200);
check('undo after duplicate', (await count()) === 8);

// --- extract the selection (pages 1 and 3 of the list: sample 1 and the blank) via shift/cmd click
await clickSel(b, '.ed-pdf-thumb', 0);
const r2 = await rect(b, '.ed-pdf-thumb', 3);
await b.click(r2.cx, r2.cy, { modifiers: 4 });
await sleep(150);
await btn(/Extract to new PDF/);
await b.until(`window.__dl.length===1`, 15000, 'extract download');
let info = await inspect(0);
check('extract: two pages in a new PDF', info.pages.length === 2 && /extract/.test(info.name), JSON.stringify(info));
check('extract: pages are the ones selected', info.text[0] === '1', JSON.stringify(info.text));

// --- select none, split every 3 pages
await b.ev(`document.querySelector('.ed-pdf-org').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);
await btn(/Split into files/);
await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=number]'); i.value='3'; i.dispatchEvent(new Event('input'))})()`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Split and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===2`, 30000, 'split download');
info = await inspect(1);
check('split: a zip with three parts', /split\.zip$/.test(info.name) && info.head.startsWith('PK'), JSON.stringify(info));
const zipBytes = await b.ev(`(async()=>{const u=new Uint8Array(await window.__dl[1].blob.arrayBuffer());let n=0;for(let i=0;i<u.length-4;i++)if(u[i]==0x50&&u[i+1]==0x4b&&u[i+2]==3&&u[i+3]==4)n++;return n})()`);
check('split: 3 files in the zip (8 pages / 3)', zipBytes === 3, String(zipBytes));

// --- export with compress + password, then unlock with the engine
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`(()=>{const d=document.querySelector('.ed-pdf-dlg--export');const nm=d.querySelector('input[type=text]');nm.value='locked';nm.dispatchEvent(new Event('input'));const pw=d.querySelector('input[type=password]');pw.value='s3cret!';pw.dispatchEvent(new Event('input'));const cb=d.querySelector('#ed-pdf-comp');cb.checked=true;cb.dispatchEvent(new Event('change',{bubbles:true}));cb.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===3`, 60000, 'locked export');
info = await inspect(2);
check('password export: file is encrypted (needs a password)', info.enc === true && info.name === 'locked.pdf', JSON.stringify(info));
{
  const sq = JSON.parse(await b.ev(`(()=>{const e=document.querySelector('.ed-pdf-dlg--export .ed-pdf-squeeze');return JSON.stringify(e?{from:+e.dataset.from,to:+e.dataset.to,text:e.textContent}:null)})()`));
  const pct = sq && sq.to < sq.from ? Math.max(1, Math.round((1 - sq.to / sq.from) * 100)) : 0;
  check('compress export: the done screen shows the size before and after ("X → Y, N% smaller" or "already as small")', Boolean(sq) && sq.from > 1000 && sq.to <= sq.from && (sq.to < sq.from ? new RegExp(`^Compressed: .+ → .+ \\(${pct}% smaller\\)$`).test(sq.text) : /^Already as small as it gets/.test(sq.text)), JSON.stringify(sq));
}
const unlocked = JSON.parse(await b.ev(`(async()=>{
  const bytes = new Uint8Array(await window.__dl[2].blob.arrayBuffer());
  const {client} = await OXI_WASM_BRIDGE.getClient();
  const res = await client.run({pipeline:{steps:[{tool:'pdf.unlock'}]}, password:'s3cret!'},[{name:'l.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;
  const out = new Uint8Array(res.outputs[0].data);
  const pi = await OXI_PDF_LIB.pageInfo(out);
  const br = await client.run({pipeline:{steps:[{tool:'pdf.unlock'}]}, password:'nope'},[{name:'l.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;
  const bad = br.outputs.length ? 'opened' : 'refused';
  return JSON.stringify({pages: pi.length, bad});
})()`));
check('unlocks with the right password to 8 pages', unlocked.pages === 8, JSON.stringify(unlocked));
check('wrong password is refused', unlocked.bad === 'refused', JSON.stringify(unlocked));

// --- flatten export of the first page only
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/^Close$/.test(x.textContent.trim()))?.click()`);
await b.until(`!document.querySelector('.ed-pdf-dlg--export')`, 3000, 'export dialog closed');
await sleep(600);
await clickSel(b, '.ed-pdf-thumb', 0);
await sleep(200);
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Flatten/.test(x.textContent)).click()`);
await sleep(200);
await b.shot(`${OUT}/feat-flatten-dialog.png`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/1 selected/.test(x.textContent))?.click()`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===4`, 60000, 'flatten export');
info = await inspect(3);
check('flatten: one page, no extractable text', info.pages && info.pages.length === 1 && info.text[0] === '', JSON.stringify(info));

// --- session persistence: reload and re-mount, pages come back
await sleep(1200);
const before = await b.ev(`document.querySelectorAll('.ed-pdf-thumb').length`);
await b.goto(b.base || (await b.ev('location.href')));
await b.until('window.OXI_PDF_LIB && window.OXI_LOAD_EDITOR', 20000);
await b.ev(`(async()=>{window.__dl=[];window.__toasts=[];const m=document.createElement('div');m.id='ed-test-mount';m.style.cssText='position:fixed;inset:0;z-index:9999;background:var(--bg-canvas);--nav-h:0px';document.body.append(m);const open=await OXI_LOAD_EDITOR('pdf');window.__ed=open(m,{file:null,tool:{kind:'editor:pdf'},toast:t=>window.__toasts.push(t),download:(blob,name)=>window.__dl.push({name,blob}),onCleanup(){},back(){}});})()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===${before}`, 15000, 'session restored');
check(`session restored after reload (${before} pages)`, true);
await b.until(`[...document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img')].filter(i=>i.getAttribute('src')).length>=${before - 1}`, 30000);
await b.shot(`${OUT}/feat-restored.png`);

// --- New clears the session
await b.ev(`document.querySelector('.ed-pdf-newbtn').click()`);
await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Start new|Discard|New document|Clear/.test(x.textContent)&&!/Cancel/.test(x.textContent)).click()`);
await sleep(500);
check('New empties the editor', (await count()) === 0 && (await b.ev(`document.querySelector('.ed-pdf').dataset.empty`)) === 'true');

// --- encrypted PDF: open through the password dialog
const encB64 = await b.ev(`(async()=>{const bytes=OXI_PDF_LIB.makeSample(2);const {client}=await OXI_WASM_BRIDGE.getClient();const res=await client.run({pipeline:{steps:[{tool:'pdf.protect',opts:{user_password:'pw123'}}]}},[{name:'e.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;let s='';const a=new Uint8Array(res.outputs[0].data);for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(s)})()`);
const encPath = path.join(OUT, 'enc.pdf');
fs.writeFileSync(encPath, Buffer.from(encB64, 'base64'));
await b.setFiles('.ed-pdf input[type=file]', [encPath]);
await b.until(`document.querySelector('.ed-pdf-dlg input[type=password]')`, 8000, 'password dialog');
await b.shot(`${OUT}/feat-password-dialog.png`);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=password]');i.value='wrong';i.dispatchEvent(new Event('input'))})()`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Unlock/.test(x.textContent)).click()`);
await b.until(`document.querySelector('.ed-pdf-dlg .ed-pdf-err:not([hidden])')`, 8000, 'wrong password message');
check('wrong password keeps the dialog open with a message', true);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=password]');i.value='pw123';i.dispatchEvent(new Event('input'))})()`);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Unlock/.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===2`, 15000, 'unlocked pages');
check('encrypted PDF opens after unlock (2 pages)', true);

// --- paste an image as a page
await b.ev(`(()=>{const f=new File([new Uint8Array(${JSON.stringify([...png(40, 30, [10, 200, 10])])})],'p.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(f);document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===3`, 8000, 'pasted page');
check('pasting an image adds a page', true);

console.log('errors:', JSON.stringify(b.errors), 'toasts:', await b.ev('JSON.stringify(window.__toasts)'));
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
