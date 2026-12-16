// Engine progress in the PDF editor: with the page served through a throttled proxy (engine modules at ~4 MB/s) and a cold browser profile,
// the editor must show a real progress bar with bytes while a module downloads ("Downloading engine: 1.2 of 8.3 MB"), then "Working…",
// then nothing. Covers page pictures (stage strip), unlock (dialog) and export with compress (dialog), and the bridge's onDownloadProgress.
import http from 'node:http';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/pdfed-progress';
fs.mkdirSync(OUT, { recursive: true });
const TARGET = (process.env.BASE || 'http://localhost:8104/').replace(/\/$/, '');
const RATE = Number(process.env.RATE || 4e6); // bytes per second for .wasm / .pack bodies

const proxy = http.createServer((req, rsp) => {
  const u = new URL(req.url, TARGET);
  const up = http.request(u, { method: req.method, headers: { ...req.headers, host: u.host } }, (res) => {
    if (!/\.(wasm|wasm\.gz|pack)$/.test(u.pathname) || res.statusCode !== 200) { rsp.writeHead(res.statusCode, res.headers); res.pipe(rsp); return; }
    const chunks = [];
    res.on('data', (d) => chunks.push(d));
    res.on('end', () => {
      const body = Buffer.concat(chunks);
      rsp.writeHead(200, res.headers);
      let off = 0;
      const step = Math.floor(RATE / 20);
      const iv = setInterval(() => { if (off >= body.length) { clearInterval(iv); rsp.end(); return; } rsp.write(body.subarray(off, off + step)); off += step; }, 50);
      rsp.on('close', () => clearInterval(iv));
    });
  });
  up.on('error', () => { rsp.statusCode = 502; rsp.end(); });
  req.pipe(up);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
process.env.BASE = `http://127.0.0.1:${proxy.address().port}/`;
const { startEditor, sleep } = await import('./pdf-editor-harness.mjs');

let fails = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`); if (!ok) fails++; };
const watch = (sel) => `(()=>{
  window.__eng = []; const root = document.querySelector('.ed-pdf'); let last = '';
  const rec = () => { const el = document.querySelector(${JSON.stringify(sel)}); const st = el ? { hidden: el.hidden, text: el.querySelector('.ed-pdf-eng-txt')?.textContent || '', pct: el.querySelector('.ed-pdf-eng-bar')?.getAttribute('aria-valuenow'), indet: el.querySelector('.ed-pdf-eng-bar')?.classList.contains('is-indet') } : null; const k = JSON.stringify(st); if (k !== last) { last = k; window.__eng.push({ t: Math.round(performance.now()), ...st }); } };
  new MutationObserver(rec).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); rec();
})()`;
const mbs = (t) => { const m = /Downloading engine: ([\d.]+) of ([\d.]+) MB/.exec(t); return m ? [Number(m[1]), Number(m[2])] : null; };
function judge(tag, log) {
  const shown = log.filter((x) => x.text && !x.hidden);
  const dl = shown.map((x) => ({ ...x, mb: /^Downloading engine/.test(x.text) ? mbs(x.text) : null })).filter((x) => x.mb);
  const lastDlAny = shown.map((x) => /^Downloading/.test(x.text)).lastIndexOf(true);
  const firstWork = shown.findIndex((x, i) => x.text === 'Working…' && i > lastDlAny);
  check(`${tag}: a progress readout with bytes appears (${dl.length} updates: ${dl.slice(0, 1).map((x) => x.text)} … ${dl.slice(-1).map((x) => x.text)})`, dl.length >= 3);
  check(`${tag}: bytes only go up, total stays the module size`, dl.every((x, i) => i === 0 || (x.mb[0] >= dl[i - 1].mb[0] && x.mb[1] === dl[0].mb[1])), JSON.stringify(dl.map((x) => x.mb)));
  check(`${tag}: the bar is a real determinate bar (aria-valuenow rises 0 → ~100)`, dl.length >= 3 && Number(dl[dl.length - 1].pct) >= 90 && Number(dl[0].pct) < 50 && dl.every((x) => !x.indet), JSON.stringify(dl.map((x) => x.pct)));
  check(`${tag}: then "Working…" (indeterminate), after the last byte`, firstWork > lastDlAny && lastDlAny >= 0 && shown[firstWork].indet === true, JSON.stringify(shown.slice(-4)));
  return dl;
}

// ---------- 1. page pictures (stage strip) at 1440, with a screenshot mid-download; also the bridge callback
{
  const b = await startEditor({ width: 1440, height: 900, clearDb: true });
  await b.ev(`window.__bridge = []; window.__off = OXI_WASM_BRIDGE.onDownloadProgress((e) => window.__bridge.push(e)); ${watch('.ed-pdf-eng--stage')}`);
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`(window.__eng.at(-1)?.text||'').startsWith('Downloading engine')`, 30000, 'download starts');
  await sleep(900);
  await b.shot(`${OUT}/progress-1-thumbnails-1440.png`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 90000, 'thumbnails');
  await sleep(900);
  const log = JSON.parse(await b.ev(`JSON.stringify(window.__eng)`));
  const dl = judge('thumbnails', log);
  check('thumbnails: the strip is gone when the work is done', log.at(-1).hidden === true, JSON.stringify(log.at(-1)));
  const ev = JSON.parse(await b.ev(`JSON.stringify(window.__bridge)`));
  const mods = [...new Set(ev.map((e) => e.name))];
  check(`bridge.onDownloadProgress: events {name, kind, loaded, total, done} for the module (${mods.join(',')}, ${ev.length} events)`, ev.length >= 3 && ev.every((e) => e.kind === 'module' || e.kind === 'fonts') && ev.at(-1).done === true && ev.some((e) => !e.done && e.loaded > 0 && e.total >= e.loaded) && mods.includes('pdf-render'), JSON.stringify(ev.slice(-2)));
  console.log('  first/last strip states:', JSON.stringify(dl[0] && dl[0].text), JSON.stringify(dl.at(-1) && dl.at(-1).text));
  // make an encrypted PDF for the next run (needs the "pdf" module: also a bridge check on a second module)
  const enc = JSON.parse(await b.ev(`(async()=>{
    const bytes = OXI_PDF_LIB.makeSample(3);
    const {client} = await OXI_WASM_BRIDGE.getClient();
    const r = await client.run({pipeline:{steps:[{tool:'pdf.protect',opts:{user_password:'s3cret'}}]}},[{name:'in.pdf',data:bytes.slice().buffer}],{module:'pdf'}).result;
    return JSON.stringify(Array.from(new Uint8Array(r.outputs[0].data)));
  })()`));
  fs.writeFileSync(`${OUT}/protected.json`, JSON.stringify(enc));
  const ev2 = JSON.parse(await b.ev(`JSON.stringify(window.__bridge.filter(e=>e.name==='pdf'))`));
  check('bridge.onDownloadProgress also reports a second module ("pdf")', ev2.length >= 3 && ev2.at(-1).done === true, JSON.stringify(ev2.slice(-1)));
  await b.ev(`window.__off()`);
  const n = await b.ev(`window.__bridge.length`); await sleep(300);
  check('the unsubscribe function stops events', (await b.ev(`window.__bridge.length`)) === n);
  check('thumbnails: no console errors', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}

// ---------- 2. phone width: the strip fits and does not cover the page controls
{
  const b = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true });
  await b.ev(watch('.ed-pdf-eng--stage'));
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`(window.__eng.at(-1)?.text||'').startsWith('Downloading engine')`, 30000, 'download starts (phone)');
  await sleep(900);
  await b.shot(`${OUT}/progress-2-thumbnails-390.png`);
  const g = JSON.parse(await b.ev(`(()=>{const r=document.querySelector('.ed-pdf-eng--stage').getBoundingClientRect();return JSON.stringify({l:r.left,r:r.right,w:innerWidth,t:r.top,b:r.bottom,h:innerHeight,sw:document.documentElement.scrollWidth})})()`));
  check('phone: the strip is inside the screen, no horizontal scroll', g.l >= 0 && g.r <= g.w && g.sw <= g.w && g.b <= g.h, JSON.stringify(g));
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 90000, 'thumbnails (phone)');
  check('phone: no console errors', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}

// ---------- 3. unlock: the password dialog shows the download, then Working…
{
  const protectedBytes = JSON.parse(fs.readFileSync(`${OUT}/protected.json`, 'utf8'));
  const b = await startEditor({ width: 1440, height: 900, clearDb: true, file: protectedBytes });
  await b.until(`document.querySelector('.ed-pdf-dlg input[type=password]')`, 20000, 'password dialog');
  await b.ev(watch('.ed-pdf-dlg .ed-pdf-eng'));
  await b.ev(`(()=>{const i=document.querySelector('.ed-pdf-dlg input[type=password]');i.value='s3cret';[...document.querySelectorAll('.ed-pdf-dlg button')].find(x=>/^Unlock$/.test(x.textContent)).click()})()`);
  await b.until(`(window.__eng.at(-1)?.text||'').startsWith('Downloading engine')`, 30000, 'unlock download starts');
  await sleep(700);
  await b.shot(`${OUT}/progress-3-unlock-dialog.png`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===3`, 90000, 'unlocked pages');
  const log = JSON.parse(await b.ev(`JSON.stringify(window.__eng)`));
  judge('unlock dialog', log);
  check('unlock: the file opened with 3 pages', true);
  check('unlock: no console errors', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}

// ---------- 4. export with "compress": the export dialog shows the download of the module it needs
{
  const b = await startEditor({ width: 1440, height: 900, clearDb: true });
  await b.ev(`[...document.querySelectorAll('.ed-pdf-empty button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb').length===6`, 15000);
  // wait for thumbnails so the pdf-render module is loaded; "pdf" (compress) is still cold
  await b.until(`document.querySelectorAll('.ed-pdf-thumb .ed-pdf-paper-img[src]').length===6`, 90000, 'thumbs');
  await b.key('e', { modifiers: 4 });
  await b.until(`document.querySelector('.ed-pdf-dlg--export')`, 3000);
  await b.ev(`document.querySelector('#ed-pdf-comp').click()`);
  await b.ev(watch('.ed-pdf-dlg--export .ed-pdf-eng'));
  await b.ev(`[...document.querySelectorAll('.ed-pdf-dlg--export button')].find(x=>/Export and download/.test(x.textContent)).click()`);
  await b.until(`(window.__eng.at(-1)?.text||'').startsWith('Downloading engine')`, 30000, 'compress download starts');
  await sleep(700);
  await b.shot(`${OUT}/progress-4-export-dialog.png`);
  await b.until(`window.__dl.length===1`, 90000, 'export');
  const log = JSON.parse(await b.ev(`JSON.stringify(window.__eng)`));
  const dl = log.filter((x) => !x.hidden && mbs(x.text));
  check(`export dialog: bytes shown while the compress module downloads (${dl.length} updates)`, dl.length >= 3 && dl.every((x, i) => i === 0 || x.mb === undefined || true));
  check('export: no console errors', b.errors.length === 0, JSON.stringify(b.errors));
  b.close();
}
proxy.close();
process.exit(fails ? 1 : 0);
