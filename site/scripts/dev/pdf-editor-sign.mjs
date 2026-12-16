// Signatures and pictures: bundled handwriting fonts (FontFace, same origin) used for typed signatures, the signature in the exported PDF
// matching the preview, the Upload tab and the Image tool driven with real files (CDP DOM.setFileInputFiles), alpha and JPEG paths.
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import fs from 'node:fs';
import path from 'node:path';
const OUT = process.argv[2] || '/tmp/pdfed-sign';
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };
const b = await startEditor({ width: 1440, height: 900, clearDb: true });

// ---- test pictures, made in the page and written to disk so the file inputs get real files
const pics = JSON.parse(await b.ev(`(async()=>{
  const mk = async (w, h, draw, type) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); draw(x); const bl = await new Promise(r => c.toBlob(r, type, 0.92)); const u = new Uint8Array(await bl.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
  return JSON.stringify({
    // opaque scan of a signature on white paper: dark pen strokes, white background
    scan: await mk(360, 140, (x) => { x.fillStyle = '#fff'; x.fillRect(0, 0, 360, 140); x.strokeStyle = '#111'; x.lineWidth = 6; x.lineCap = 'round'; x.beginPath(); x.moveTo(20, 100); x.bezierCurveTo(60, 10, 90, 150, 140, 60); x.bezierCurveTo(180, 10, 200, 120, 330, 40); x.stroke(); }, 'image/png'),
    // a stamp with transparency: a red disc on a transparent background
    disc: await mk(200, 200, (x) => { x.fillStyle = '#dc2626'; x.beginPath(); x.arc(100, 100, 90, 0, Math.PI * 2); x.fill(); }, 'image/png'),
    // a JPEG stamp: solid blue
    jpg: await mk(240, 120, (x) => { x.fillStyle = '#2563eb'; x.fillRect(0, 0, 240, 120); x.fillStyle = '#fff'; x.fillRect(10, 10, 30, 30); }, 'image/jpeg'),
  });
})()`));
const files = {};
for (const [k, v] of Object.entries(pics)) { files[k] = path.join(OUT, `${k}.${k === 'jpg' ? 'jpg' : 'png'}`); fs.writeFileSync(files[k], Buffer.from(v, 'base64')); }

await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 40000);
// a blank page to work on (page 7): clean white background, so pixels are easy to judge
await b.ev(`[...document.querySelectorAll('.ed-pdf-tools .ed-pdf-tool')].find(x=>x.getAttribute('aria-label')==='Blank page').click()`);
await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===7`, 5000);
await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[6].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
await sleep(500);
const sheet = await rect(b, '.ed-pdf-sheet');
const at = (fx, fy) => [sheet.x + sheet.w * fx, sheet.y + sheet.h * fy];
const marks = (t) => b.ev(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an${t ? '-' + t : ''}').length`);
const imgMark = async (i) => JSON.parse(await b.ev(`(()=>{const g=document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image')[${i}];const m=/translate\\(([-\\d.]+) ([-\\d.]+)\\)/.exec(g.getAttribute('transform'));const im=g.querySelector('image');return JSON.stringify({cx:+m[1],cy:+m[2],w:+im.getAttribute('width'),h:+im.getAttribute('height')})})()`));
const dragMark = async (i, fx, fy) => { // move image mark i so that its centre is at page fraction (fx, fy)
  const m = await imgMark(i);
  const from = at(m.cx / 612, m.cy / 792), to = at(fx, fy);
  await b.key('v'); await b.drag(from[0], from[1], to[0], to[1], 10); await sleep(200);
};
const clickTab = (name) => b.ev(`[...document.querySelectorAll('.ed-pdf-dlg [role=tab]')].find(x=>x.textContent.trim()===${JSON.stringify(name)}).click()`);
const placeBtn = () => b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Place on page/.test(x.textContent)).click()`);

// ---- 2. bundled fonts via FontFace
await b.key('s');
await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
await clickTab('Type');
await b.until(`[...document.fonts].filter(f=>/Oxi (Great Vibes|Reenie Beanie)/.test(f.family)&&f.status==='loaded').length===2`, 8000, 'fonts loaded');
const ff = JSON.parse(await b.ev(`(async()=>{
  const faces = [...document.fonts].filter(f => /Oxi (Great Vibes|Reenie Beanie)/.test(f.family)).map(f => [f.family, f.status]);
  const res = performance.getEntriesByType('resource').filter(r => /\\/editors\\/fonts\\/.*\\.woff2$/.test(r.name)).map(r => [r.name.split('/').pop(), r.decodedBodySize, new URL(r.name).origin === location.origin]);
  const chips = [...document.querySelectorAll('.ed-pdf-sig-font')].map(c => [c.dataset.font, getComputedStyle(c.querySelector('.ed-pdf-sig-fonttxt')).fontFamily]);
  return JSON.stringify({ faces, res, chips });
})()`));
check('both signature fonts are FontFace objects in document.fonts, status loaded', ff.faces.length === 2 && ff.faces.every(([, st]) => st === 'loaded'), JSON.stringify(ff.faces));
check('fonts come from the same origin, as small woff2 files', ff.res.length === 2 && ff.res.every(([, n, same]) => same && n > 0 && n < 120000), JSON.stringify(ff.res));
check('the preview chips use those fonts', ff.chips.length === 2 && /Oxi Great Vibes/.test(ff.chips[0][1]) && /Oxi Reenie Beanie/.test(ff.chips[1][1]), JSON.stringify(ff.chips));
for (const f of fs.readdirSync('site/editors/fonts')) console.log(`  fonts/${f}  ${fs.statSync('site/editors/fonts/' + f).size} bytes`);
// unsupported letters are refused instead of silently falling back to another font
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');i.value='Жанна';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await sleep(200);
const warnTxt = await b.ev(`document.querySelector('.ed-pdf-dlg .ed-pdf-warn')?.hidden === false ? document.querySelector('.ed-pdf-dlg .ed-pdf-warn').textContent : ''`);
const placeDis = await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Place on page/.test(x.textContent)).disabled`);
check('letters outside the font are flagged and Place is disabled', /not in the formal handwriting font/.test(warnTxt) && placeDis === true, warnTxt);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');i.value='Ada Lovelace';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await sleep(300);
await b.shot(`${OUT}/sign-1-type.png`);
await placeBtn();
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image').length===1`, 5000, 'typed formal placed');
await dragMark(0, 0.5, 0.2);
// second typed signature: the casual font
await b.key('s'); await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000); await clickTab('Type');
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');i.value='Ada Lovelace';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await b.ev(`document.querySelector('.ed-pdf-sig-font[data-font=beanie]').click()`);
await sleep(200);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg .ed-pdf-sw')].find(x=>x.getAttribute('title')==='#1d4ed8').click()`); // blue ink
await sleep(300);
await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=text]');if(!i.value){i.value='Ada Lovelace';i.dispatchEvent(new Event('input',{bubbles:true}))}document.querySelector('.ed-pdf-sig-font[data-font=beanie]').click()})()`);
await sleep(200);
await placeBtn();
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image').length===2`, 5000, 'typed casual placed');
await dragMark(1, 0.5, 0.4);

// ---- 4a. Upload tab with a real file, white background made transparent, over a red rectangle
await b.key('u'); await b.drag(...at(0.15, 0.55), ...at(0.85, 0.7), 10);
await sleep(200);
await b.ev(`[...document.querySelectorAll('.ed-pdf-inspector .ed-pdf-fld')].find(f=>/^Fill/.test(f.textContent)).querySelector('button[title="#dc2626"]').click()`); // fill it red
await sleep(200);
const rcount = await marks('rect');
await b.key('s'); await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000); await clickTab('Upload');
await b.setFiles('.ed-pdf-dlg input[type=file]', [files.scan]);
await b.until(`document.querySelector('.ed-pdf-sig-up img')`, 5000, 'upload preview');
await b.ev(`document.querySelector('.ed-pdf-dlg .ed-pdf-check input[type=checkbox]:not(#ed-pdf-sig-save)').click()`);
await sleep(200);
await b.shot(`${OUT}/sign-2-upload.png`);
const useDis = await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/Place on page/.test(x.textContent)).disabled`);
check('uploaded picture enables Place on page', useDis === false);
await placeBtn();
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image').length===3`, 8000, 'uploaded signature placed');
await dragMark(2, 0.5, 0.625);
check('a rectangle sits under the uploaded signature', rcount === 1);

// ---- 4b. Image stamp: transparent PNG disc and a JPEG, via the Image tool and its hidden file input
await b.key('i');
await b.until(`document.querySelector('.ed-pdf > input[type=file]')`, 3000, 'image input');
await b.setFiles('.ed-pdf > input[type=file]', [files.disc]);
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image').length===4`, 8000, 'png stamp placed');
await dragMark(3, 0.2, 0.85);
await b.key('i');
await b.until(`document.querySelector('.ed-pdf > input[type=file]')`, 3000, 'image input 2');
await b.setFiles('.ed-pdf > input[type=file]', [files.jpg]);
await b.until(`document.querySelectorAll('.ed-pdf-sheet g.ed-pdf-an-image').length===5`, 8000, 'jpeg stamp placed');
await dragMark(4, 0.7, 0.85);
await b.key('Escape'); await sleep(300);
await b.shot(`${OUT}/sign-3-page.png`);
check('five picture marks on the page (2 typed, 1 upload, 2 stamps)', (await marks('image')) === 5);

// ---- export, render the page, compare with what the editor holds
await b.ev(`document.querySelector('.ed-pdf-seg button').click()`);
await sleep(200);
await b.key('e', { modifiers: 4 });
await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
await b.until(`window.__dl.length===1`, 60000, 'export');
const R = JSON.parse(await b.ev(`(async()=>{
  const L = OXI_PDF_LIB;
  const bytes = new Uint8Array(await window.__dl[0].blob.arrayBuffer());
  const latin = new TextDecoder('latin1').decode(bytes);
  const {client} = await OXI_WASM_BRIDGE.getClient();
  const k = 4; // pixels per point
  const r = await client.run({format:'png',pipeline:{steps:[{tool:'pdf.render',opts:{dpi:288,pages:'7'}}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf-render'}).result;
  const bmp = await createImageBitmap(new Blob([r.outputs[0].data],{type:'image/png'}));
  const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const c = cv.getContext('2d'); c.drawImage(bmp,0,0);
  window.__page = cv;
  let s=''; const u=new Uint8Array(r.outputs[0].data); for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192));
  return JSON.stringify({ w: bmp.width, h: bmp.height, smask: (latin.match(/\\/SMask/g)||[]).length, dct: (latin.match(/\\/DCTDecode/g)||[]).length, flate: (latin.match(/\\/Subtype \\/Image/g)||[]).length, png: btoa(s) });
})()`));
fs.writeFileSync(`${OUT}/sign-4-exported-page7.png`, Buffer.from(R.png, 'base64'));
check('export holds the pictures: images with alpha masks and one JPEG passed through as DCT', R.smask >= 3 && R.dct >= 1, JSON.stringify({ smask: R.smask, dct: R.dct, images: R.flate }));

// where did each mark go? (page view again, read the transform of every image mark)
await b.ev(`document.querySelectorAll('.ed-pdf-thumb')[6].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
await b.until(`document.querySelector('.ed-pdf')?.dataset.edView==='page'`, 5000);
await b.ev(`document.querySelector('.ed-pdf-dlg')?.close()`);
await sleep(600);
const M = [];
for (let i = 0; i < 5; i++) M.push(await imgMark(i));
const cmp = JSON.parse(await b.ev(`(async()=>{
  const k = 4, M = ${JSON.stringify(M)};
  const db = await new Promise(r => { const q = indexedDB.open('oxibench-pdf-editor'); q.onsuccess = () => r(q.result); });
  const sigs = await new Promise(r => { const q = db.transaction('kv').objectStore('kv').get('signatures'); q.onsuccess = () => r(q.result); });
  const page = window.__page, pc = page.getContext('2d');
  const lum = (d) => { const o = new Float32Array(d.length / 4); for (let i = 0; i < o.length; i++) o[i] = 0.299 * d[i*4] + 0.587 * d[i*4+1] + 0.114 * d[i*4+2]; return o; };
  const ncc = (a, b2) => { let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b2[i]; } ma /= a.length; mb /= a.length; let n = 0, da = 0, db2 = 0; for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b2[i] - mb; n += x * y; da += x * x; db2 += y * y; } return n / Math.sqrt(da * db2 || 1); };
  const crop = (m) => { const w = Math.round(m.w * k), h = Math.round(m.h * k); return { w, h, data: pc.getImageData(Math.round((m.cx - m.w / 2) * k), Math.round((m.cy - m.h / 2) * k), w, h).data }; };
  const expected = async (bytes, mime, w, h, bg) => { const e = document.createElement('canvas'); e.width = w; e.height = h; const x = e.getContext('2d'); x.fillStyle = bg || '#fff'; x.fillRect(0, 0, w, h); const bm = await createImageBitmap(new Blob([bytes], { type: mime })); x.imageSmoothingQuality = 'high'; x.drawImage(bm, 0, 0, w, h); return x.getImageData(0, 0, w, h).data; };
  const out = {};
  // sigs[] newest first: [upload scan, casual typed, formal typed]; typed ones are the ones we want
  out.n = sigs.length;
  const formal = sigs.find(g => g.typed && g.typed.font === 'vibes'), casual = sigs.find(g => g.typed && g.typed.font === 'beanie');
  for (const [name, g, m] of [['formal', formal, M[0]], ['casual', casual, M[1]]]) {
    const cr = crop(m);
    const ex = await expected(g.bytes, g.mime, cr.w, cr.h);
    out[name] = { ncc: ncc(lum(cr.data), lum(ex)), w: cr.w, h: cr.h, ar: +(m.w / m.h).toFixed(3), arPng: g.ar };
    // control: the same words in a fallback font (what a device without the bundled fonts would have shown)
    const e = document.createElement('canvas'); e.width = cr.w; e.height = cr.h; const x = e.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cr.w, cr.h); x.fillStyle = '#111'; x.font = (cr.h * 0.7) + 'px cursive'; x.textBaseline = 'middle'; x.fillText('Ada Lovelace', cr.w * 0.05, cr.h * 0.55, cr.w * 0.9);
    out[name].control = ncc(lum(cr.data), lum(x.getImageData(0, 0, cr.w, cr.h).data));
  }
  // transparency: the scan's white margin must show the red rectangle underneath, its pen strokes stay dark
  const m2 = M[2];
  const px = (x, y) => Array.from(pc.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data.slice(0, 3));
  out.scanMargin = px(m2.cx - m2.w / 2 + 2, m2.cy - m2.h / 2 + 2);
  out.scanBox = [m2.cx, m2.cy, m2.w, m2.h];
  const cr2 = crop(m2); let dark = 0; for (let i = 0; i < cr2.data.length; i += 4) if (cr2.data[i] < 60 && cr2.data[i+1] < 60) dark++; out.scanDark = dark / (cr2.data.length / 4);
  // PNG stamp: corner is transparent -> page colour (white), centre is the red disc
  const m3 = M[3]; out.discCorner = px(m3.cx - m3.w / 2 + 2, m3.cy - m3.h / 2 + 2); out.discCentre = px(m3.cx, m3.cy);
  // JPEG stamp: blue body, white square near the top-left
  const m4 = M[4]; out.jpgCentre = px(m4.cx + m4.w * 0.2, m4.cy); out.jpgSquare = px(m4.cx - m4.w / 2 + m4.w * (25 / 240), m4.cy - m4.h / 2 + m4.h * (25 / 120));
  return JSON.stringify(out);
})()`));
console.log(JSON.stringify(cmp));
check(`formal typed signature in the PDF matches the preview picture (correlation ${cmp.formal.ncc.toFixed(3)} >= 0.95)`, cmp.formal.ncc >= 0.95, JSON.stringify(cmp.formal));
check(`casual typed signature in the PDF matches the preview picture (correlation ${cmp.casual.ncc.toFixed(3)} >= 0.95)`, cmp.casual.ncc >= 0.95, JSON.stringify(cmp.casual));
check(`a fallback system font would NOT match (control ${cmp.formal.control.toFixed(2)} / ${cmp.casual.control.toFixed(2)} well below)`, cmp.formal.control < cmp.formal.ncc - 0.3 && cmp.casual.control < cmp.casual.ncc - 0.3);
check('uploaded signature: white background is transparent (red rectangle shows at the corner), pen strokes dark', cmp.scanMargin[0] > 180 && cmp.scanMargin[1] < 90 && cmp.scanMargin[2] < 90 && cmp.scanDark > 0.01, JSON.stringify([cmp.scanMargin, cmp.scanDark]));
check('PNG stamp: transparent corner shows the page, centre is the red disc', cmp.discCorner.every((v) => v > 235) && cmp.discCentre[0] > 180 && cmp.discCentre[1] < 80, JSON.stringify([cmp.discCorner, cmp.discCentre]));
check('JPEG stamp: blue body and white square survive the export', cmp.jpgCentre[2] > 180 && cmp.jpgCentre[0] < 80 && cmp.jpgSquare.every((v) => v > 220), JSON.stringify([cmp.jpgCentre, cmp.jpgSquare]));
// saved signatures come back after a reopen
await b.key('s'); await b.until(`document.querySelector('.ed-pdf-dlg')`, 3000);
const saved = await b.ev(`document.querySelectorAll('.ed-pdf-sig-card').length`);
check('typed and uploaded signatures were remembered (3 saved cards)', saved === 3, String(saved));
await b.key('Escape');
console.log('errors:', JSON.stringify(b.errors));
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
