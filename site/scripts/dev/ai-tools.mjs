#!/usr/bin/env node
// Check of the local AI tools (speech to text, AI upscaling, OCR, background removal) and their model downloads,
// in headless Chrome, with real mouse input and the headers (CSP included) of site/_headers:
//   node site/scripts/dev/ai-tools.mjs [--only speech,upscale] [--offline-models] [--shots dir]
// Groups: download, speech, upscale, vision, offline.
//
// The page is served by this script (port PORT, default 8310), which also serves model files at /__models/ with
// Range support and faults on demand. The model files come from OXI_MODEL_DIR (default: the oxi CLI's folder,
// read-only, copied to a temp dir); a missing one skips the checks that need it. The `download` group also fetches
// each small model and whisper-tiny once from huggingface.co (--offline-models skips that).
// Needs macOS `say` for the speech clip and ffmpeg for the video case.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const want = (g) => !only || only.has(g);
const shots = arg('--shots');
const realHub = !argv.includes('--offline-models');
const port = Number(process.env.PORT || 8310);
const base = `http://localhost:${port}/`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-ai-'));
process.once('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ } });
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => process.exit(1));
const watchdog = setTimeout(() => { console.log('FAIL the whole run timed out'); process.exit(1); }, 30 * 60e3);
watchdog.unref();

let passes = 0, fails = 0;
const ok = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`); if (cond) passes++; else fails++; };

/* ---------------- fixtures */
const modelSrc = process.env.OXI_MODEL_DIR || path.join(os.homedir(), 'Library/Application Support/oxibench/models');
const models = path.join(tmp, 'models');
fs.mkdirSync(models);
if (fs.existsSync(modelSrc)) fs.cpSync(modelSrc, models, { recursive: true });
const have = (p) => fs.existsSync(path.join(models, p));
const SENTENCE = 'The quick brown fox jumps over the lazy dog. This sentence is transcribed on your own computer.';
const speech = path.join(tmp, 'speech.wav');
execFileSync('say', ['-v', 'Samantha', '-o', path.join(tmp, 'speech.aiff'), SENTENCE]); // to a file: nothing is played
execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@22050', '-c', '1', path.join(tmp, 'speech.aiff'), speech]);
fs.copyFileSync(speech, path.join(models, 'speech.wav'));
const clip = path.join(tmp, 'clip.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x120:r=10', '-i', speech, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
// 100 s of speech, long enough to cancel.
const longSpeech = path.join(tmp, 'long.wav');
execFileSync('ffmpeg', ['-v', 'error', '-stream_loop', '-1', '-i', speech, '-t', '100', longSpeech]);

/* ---------------- server: site/ with _headers, plus /__models/ */
function readHeaders() {
  const rules = [];
  let cur = null;
  for (const line of fs.readFileSync(path.join(site, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push((cur = { re: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`), headers: {} }));
    else if (cur) { const i = line.indexOf(':'); cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  }
  return rules;
}
const rules = readHeaders();
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml', '.png': 'image/png' };
const fault = { mode: null, ranges: [], hits: [] };
const serve = (dir) => http.createServer((req, res) => {
  const url = new URL(req.url, base);
  const headers = {};
  for (const r of rules) if (r.re.test(url.pathname)) Object.assign(headers, r.headers);
  if (url.pathname.startsWith('/__models/')) {
    const file = path.join(models, decodeURIComponent(url.pathname.slice(10)));
    fault.hits.push(url.pathname);
    if (fault.mode === '404' || !fs.existsSync(file)) { res.writeHead(404, headers); res.end('no'); return; }
    let data = fs.readFileSync(file);
    const m = /^bytes=(\d+)-$/.exec(req.headers.range || '');
    const from = m ? Number(m[1]) : 0;
    fault.ranges.push(from);
    if (fault.mode === 'corrupt') { data = Buffer.from(data); data[data.length >> 1] ^= 0xff; }
    const body = data.subarray(from);
    res.writeHead(m ? 206 : 200, { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': 'no-store', ...(m ? { 'Content-Range': `bytes ${from}-${data.length - 1}/${data.length}` } : {}) });
    if (fault.mode === 'drop') { fault.mode = null; res.write(body.subarray(0, Math.floor(body.length / 2)), () => setTimeout(() => res.destroy(), 200)); return; }
    if (fault.mode === 'slow') { res.write(body.subarray(0, Math.floor(body.length / 2))); return; } // the rest never comes
    res.end(body);
    return;
  }
  let file = path.join(dir, decodeURIComponent(url.pathname));
  if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
  if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); res.end('not found'); return; }
  res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const listen = (s, at) => new Promise((r, j) => { s.once('error', j); s.listen(at, r); });
const stopServer = (s) => new Promise((r) => { s.close(r); s.closeAllConnections(); });
const server = serve(site);
await listen(server, port);

/* ---------------- browser */
const b = await launch();
const p = await b.page({ width: 1440, height: 900, theme: 'light' });
await p.go(base, 1500);
await p.go(`${base}?again`, 1500); // the service worker controls the page from here on (offline case)
// Without auto-attach, CDP does not say a worker's name (workers() counts the ones named oxi-ml).
await b.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, p.sessionId);

const PAGE = `
window.__a = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = () => document.querySelector('#sx-tool');
  const waitFor = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn.toString().slice(0, 120) + ' | ' + (root() && root().innerText.slice(0, 600))); await sleep(50); } };
  const blobs = new Map();
  const mk = URL.createObjectURL;
  URL.createObjectURL = function (x) { const u = mk.call(URL, x); blobs.set(u, x); return u; };
  const downloads = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith('blob:')) { downloads.push({ name: this.download, blob: blobs.get(this.href) }); return; } return click.call(this); };
  const act = () => root().querySelector('.sx-act--rail');
  const status = () => { const s = root().querySelector('.sx-status'); if (s && !s.hidden) return { kind: (/sx-status--(\\w+)/.exec(s.className) || [])[1], text: s.textContent }; const d = root().querySelector('.sx-res__done'); return d && d.textContent ? { kind: 'ok', text: d.textContent } : { kind: null, text: '' }; };
  const find = (sel, text) => [...root().querySelectorAll(sel)].find((e) => (!text || new RegExp(text).test(e.textContent)) && e.getClientRects().length);
  /** Centre of an element, scrolled into view, for a trusted click. */
  async function point(sel, text) {
    const e = await waitFor(() => { const x = find(sel, text); return x && !x.disabled ? x : null; }, 20000).catch((err) => { throw new Error('no usable ' + sel + ' ' + text + ': ' + [...root().querySelectorAll(sel)].map((x) => x.textContent + ' disabled=' + x.disabled + ' shown=' + x.getClientRects().length).slice(0, 4).join('; ') + ' status=' + JSON.stringify(status()) + ' ' + err.message.slice(0, 20)); });
    await waitFor(() => !document.documentElement.classList.contains('theme-fading'), 5000); // a theme change after a screenshot
    e.scrollIntoView({ block: 'center' });
    await sleep(200);
    const r = e.getBoundingClientRect();
    const x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!(e === top || e.contains(top) || (top && top.closest('label') && top.closest('label').contains(e)))) throw new Error(sel + ' is covered by ' + (top && top.className));
    return { x, y };
  }
  async function open(id) {
    location.hash = '#/'; await sleep(80);
    location.hash = '#/t/' + id;
    await waitFor(() => root() && act() && window.OXI_SHELL.current().tool && window.OXI_SHELL.current().tool.id === id, 20000);
    await waitFor(() => !/Checking the in-browser engine/.test(document.body.textContent), 20000);
    await sleep(200);
  }
  const card = () => { const c = root().querySelector('.xw-model'); if (!c) return ''; const out = []; const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n.textContent.trim()); return out.filter(Boolean).join(' | '); }; // as written (CSS upper-cases some labels)
  async function result(name) {
    downloads.length = 0;
    const item = await waitFor(() => [...root().querySelectorAll('.sx-res__item')].find((li) => name.test(li.querySelector('.sx-res__name').textContent)), 10000);
    item.querySelector('.sx-res__acts button').click();
    await waitFor(() => downloads.length, 10000);
    return downloads[0];
  }
  return { sleep, waitFor, root, act, status, point, open, card, result };
})();
`;
async function boot() { await p.ev(PAGE); }
await boot();

async function press(sel, text) {
  const { x, y } = await p.ev(`__a.point(${JSON.stringify(sel)}, ${JSON.stringify(text || '')})`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, p.sessionId);
}
async function setFiles(selector, files) {
  const { result } = await b.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` }, p.sessionId);
  await b.send('DOM.setFileInputFiles', { files, objectId: result.objectId }, p.sessionId);
}
const addFile = (f) => setFiles('#sx-tool .sx-file input[type=file]', [f]);
const open = (id) => p.ev(`__a.open('${id}')`);
const waitCard = (re, ms = 120000) => p.ev(`__a.waitFor(() => ${re}.test(__a.card()), ${ms}).then(() => __a.card())`);
const waitDone = (ms = 600000) => p.ev(`__a.waitFor(() => !__a.act().classList.contains('is-busy') && __a.status().kind && __a.status().kind !== 'busy', ${ms}).then(() => __a.status())`);
const workers = async () => (await b.send('Target.getTargets', {})).targetInfos.filter((t) => t.type === 'worker' && t.title === 'oxi-ml').length;
/** Point a model's files at this script's server (same origin, so the real CSP still applies). */
const useLocal = (id) => p.ev(`for (const f of OXI_WASM_BRIDGE.MODELS['${id}'].files) f.url = location.origin + '/__models/' + f.path; 1`);
const forget = (id) => p.ev(`(async () => { const B = OXI_WASM_BRIDGE; for (const f of B.MODELS['${id}'].files) { await B.modelStore.remove(f.path); await B.modelStore.removePart(f.path); } })()`);
const installed = (id) => p.ev(`OXI_WASM_BRIDGE.modelInstalled('${id}')`);
/** Store a model straight from the server (setup for a group run on its own). */
async function ensureLocal(id) {
  if (await installed(id)) return true;
  const files = await p.ev(`OXI_WASM_BRIDGE.MODELS['${id}'].files.map((f) => f.path)`);
  if (!files.every(have)) return false;
  await p.ev(`(async () => { const B = OXI_WASM_BRIDGE; for (const f of B.MODELS['${id}'].files) await B.modelStore.put(f.path, await (await fetch('/__models/' + f.path)).arrayBuffer()); })()`);
  return installed(id);
}
let shotN = 0;
async function shot(name) {
  if (!shots) return;
  const view = async (w, h, mobile, theme, tag) => {
    await p.setSize(w, h, mobile);
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, p.sessionId);
    await p.sleep(350);
    await p.ev(`(document.querySelector('#sx-tool [data-shot]') || document.querySelector('#sx-tool .sx-res, #sx-tool .xw-model'))?.scrollIntoView({ block: 'center' }); 1`);
    await p.sleep(250);
    await p.shot(path.join(shots, `${String(shotN).padStart(2, '0')}-${name}-${tag}.png`), false);
  };
  shotN++;
  await view(1440, 900, false, 'light', 'desk-light');
  await view(1440, 900, false, 'dark', 'desk-dark');
  await view(390, 844, true, 'light', 'phone-light');
  await view(390, 844, true, 'dark', 'phone-dark');
  const o = await p.overflow();
  ok(`${name}: no sideways scrolling at 390 px`, o.sw <= o.vw + 1, JSON.stringify(o.bad));
  await p.setSize(1440, 900, false);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, p.sessionId);
  await p.sleep(900); // the theme cross-fade covers the page while it runs
}

const group = async (name, fn) => {
  if (!want(name)) return;
  await p.setSize(1440, 900, false); // whatever the group before left
  try { await fn(); } catch (e) { ok(`${name}: ran to the end`, false, String(e.message || e).slice(0, 900)); }
};

/* ================================================================ downloads */
await group('download', async () => {
  const csp = (await fetch(base, { method: 'HEAD' })).headers.get('content-security-policy') || '';
  ok('CSP allows huggingface.co and its CDN, and nothing else outside this origin', /connect-src 'self' https:\/\/huggingface\.co https:\/\/\*\.hf\.co;/.test(csp), /connect-src[^;]*/.exec(csp)?.[0]);

  const external = [];
  await b.send('Network.enable', {}, p.sessionId);
  for (const id of ['apple-lift', 'ai-transcribe', 'ai-upscale', 'apple-ocr-doc']) await open(id);
  external.push(...(await p.ev(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => !n.startsWith(location.origin))`)));
  ok('opening the tools downloads nothing', !external.length && !fault.hits.length, external.concat(fault.hits).join(' '));

  await open('apple-lift');
  await forget('u2netp');
  await open('apple-lift');
  await waitCard(/Not installed/);
  const before = await p.ev('__a.card()');
  ok('the card says size, licence and source before the press', /4\.6 MB/.test(before) && /Apache-2\.0/.test(before) && /huggingface\.co/.test(before) && /Download model \(4\.6 MB\)/.test(before) && /files are not sent/.test(before), before.slice(0, 240));
  await shot('lift-not-installed');

  if (have('matting/u2netp.onnx')) {
    await useLocal('u2netp');
    // A dropped connection: retried from where it stopped.
    fault.mode = 'drop'; fault.ranges = [];
    await press('.xw-model button', 'Download model');
    await waitCard(/\bInstalled\b/);
    ok('a dropped connection resumes with a Range request', fault.ranges.length >= 2 && fault.ranges[0] === 0 && fault.ranges.at(-1) > 1e6, `starts ${fault.ranges.join(', ')}`);

    // Cancel keeps what arrived; Resume continues from there.
    await press('.xw-model button', '^Remove$');
    await waitCard(/Not installed/);
    fault.mode = 'slow'; fault.ranges = [];
    await press('.xw-model button', 'Download model');
    await p.ev(`__a.waitFor(() => /2\\.[0-9] of 4\\.6 MB/.test(__a.card()), 20000)`);
    await shot('lift-downloading');
    await press('.xw-model button', 'Cancel download');
    const card = await waitCard(/Partly downloaded/);
    ok('Cancel stops the download and keeps the part', /Resume download/.test(card) && !(await installed('u2netp')), card.match(/Resume[^|]*/)?.[0]);
    await shot('lift-partial');
    fault.mode = null;
    await press('.xw-model button', 'Resume download');
    await waitCard(/\bInstalled\b/);
    ok('Resume asks only for the rest', fault.ranges.at(-1) > 1e6, `starts ${fault.ranges.join(', ')}`);

    // A corrupted file is refused.
    await forget('u2netp');
    await open('apple-lift'); await useLocal('u2netp');
    fault.mode = 'corrupt';
    await press('.xw-model button', 'Download model');
    const bad = await waitCard(/E-ML-MODEL-HASH/);
    ok('a corrupted download is refused and not kept', /SHA-256/.test(bad) && !(await installed('u2netp')) && (await p.ev(`OXI_WASM_BRIDGE.modelStore.partSize('matting/u2netp.onnx')`)) === 0, bad.match(/The downloaded[^|]*/)?.[0]);
    await shot('lift-bad-hash');
    fault.mode = '404';
    await press('.xw-model button', 'Download model');
    const gone = await waitCard(/E-ML-DOWNLOAD/);
    ok('a server error is said plainly', /HTTP 404/.test(gone), gone.match(/[^|]*HTTP 404[^|]*/)?.[0]);
    fault.mode = null;

    // No room.
    await p.ev(`window.__est = navigator.storage.estimate.bind(navigator.storage); navigator.storage.estimate = async () => ({ quota: 1e6, usage: 0 }); 1`);
    fault.hits = [];
    await press('.xw-model button', 'Download model');
    const full = await waitCard(/E-ML-SPACE/);
    ok('too little storage is refused before anything is fetched', !fault.hits.length && /not enough storage/.test(full));
    await p.ev(`navigator.storage.estimate = window.__est; 1`);

    // The file picker still works, and refuses other files.
    fs.writeFileSync(path.join(tmp, 'wrong.onnx'), 'not a model');
    await setFiles('#sx-tool .xw-model input[type=file]', [path.join(tmp, 'wrong.onnx')]);
    ok('the picker refuses a wrong file', /E-ML-MODEL-HASH/.test(await p.ev(`__a.waitFor(() => /E-ML-MODEL-HASH/.test(__a.root().innerText) && __a.root().innerText)`)));
    await setFiles('#sx-tool .xw-model input[type=file]', [path.join(models, 'matting/u2netp.onnx')]);
    await waitCard(/\bInstalled\b/);
    ok('the picker stores the right file', await installed('u2netp'));
  }

  if (have('ocr/text-recognition.onnx')) {
    await open('apple-ocr-doc'); await forget('ocrs-en'); await open('apple-ocr-doc');
    await press('.xw-model label');
    await setFiles('#sx-tool .xw-model input[type=file]', [path.join(models, 'ocr/text-detection.onnx'), path.join(models, 'ocr/text-recognition.onnx')]);
    await waitCard(/\bInstalled\b/);
    ok('the picker also takes the original ocrs files of MODELS.md', await installed('ocrs-en'));
  }

  if (realHub) {
    const real = [['apple-lift', 'u2netp'], ['apple-ocr-doc', 'ocrs-en'], ['ai-upscale', 'realesr-general'], ['ai-transcribe', 'whisper-tiny']];
    await p.go(`${base}?hub`, 1500); await boot(); // fresh URLs again
    for (const [tool, id] of real) {
      await open(tool); await forget(id); await open(tool);
      await waitCard(/Not installed/);
      if (id === 'ocrs-en') {
        const off = await p.ev(`[...__a.root().querySelectorAll('.xw-model button')].find((x) => /Download model/.test(x.textContent)).disabled`);
        ok('OCR weights (CC-BY-SA) need the licence box first', off === true);
        await shot('ocr-licence');
        await press('.xw-model label');
      }
      const errs = p.errors.length;
      const t0 = Date.now();
      await press('.xw-model button', 'Download model');
      await waitCard(/\bInstalled\b|E-ML-|E-CANCELLED/, 600000);
      const card = await p.ev('__a.card()');
      // The store keeps a file only when its SHA-256 matches, so "installed" is the hash check.
      ok(`${id}: downloads from huggingface.co with one press and passes SHA-256`, await installed(id), `${((Date.now() - t0) / 1000).toFixed(0)} s ${p.errors.slice(errs).join(' ').slice(0, 200)}${/E-ML/.test(card) ? card : ''}`);
    }
    // A Range request across huggingface.co's redirect, which Resume depends on.
    const range = await p.ev(`(async () => { const u = OXI_WASM_BRIDGE.MODELS['u2netp'].files[0].url; const r = await fetch(u, { headers: { Range: 'bytes=4000000-' } }); return [r.status, (await r.arrayBuffer()).byteLength, new URL(r.url).host]; })()`);
    ok('huggingface.co answers a Range request (Resume works there)', range[0] === 206 && range[1] === 574861, JSON.stringify(range));
  }
});

/* ================================================================ speech */
const words = (t) => t.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);
const hit = (text) => { const got = new Set(words(text)); const need = words(SENTENCE); return need.filter((w) => got.has(w)).length / need.length; };
const srtTimes = (srt) => [...srt.matchAll(/(\d\d):(\d\d):(\d\d),(\d{3}) --> (\d\d):(\d\d):(\d\d),(\d{3})/g)].map((m) => [1, 5].map((i) => +m[i] * 3600 + +m[i + 1] * 60 + +m[i + 2] + +m[i + 3] / 1000));

await group('speech', async () => {
  await open('ai-transcribe');
  await p.ev(`localStorage.clear(); 1`);
  await open('ai-transcribe');
  if (!(await ensureLocal('whisper-tiny'))) { ok('speech (skipped: whisper-tiny files are not on this machine)', true); return; }
  await open('ai-transcribe');
  await waitCard(/\bInstalled\b/);
  await addFile(speech);
  await shot('speech-ready');
  await press('.sx-act--rail');
  const st = await waitDone();
  const txt = await p.ev(`__a.result(/\\.txt$/).then((r) => r.blob.text())`);
  ok('the spoken sentence comes out as text', st.kind === 'ok' && hit(txt) >= 0.85, `${(hit(txt) * 100).toFixed(0)}% of words: ${txt.trim().replace(/\n/g, ' ')} | ${st.text}`);
  const srt = await p.ev(`__a.result(/\\.srt$/).then((r) => r.blob.text())`);
  const t = srtTimes(srt);
  const dur = (fs.statSync(speech).size - 44) / 44100;
  ok('SRT timings are valid and in order', t.length >= 1 && /^1\n/.test(srt) && t.every(([a, z], i) => a >= 0 && z > a && z <= dur + 1 && (!i || a >= t[i - 1][0])), `${t.length} cues, ${t.map((x) => x.join('-')).join(' ')} of ${dur.toFixed(1)} s`);
  const vtt = await p.ev(`__a.result(/\\.vtt$/).then((r) => r.blob.text())`);
  ok('VTT is a WebVTT file with the same cues', vtt.startsWith('WEBVTT\n\n') && (vtt.match(/\d\d:\d\d:\d\d\.\d{3} --> /g) || []).length === t.length);
  ok('the detected language is shown', /English/.test(await p.ev('__a.root().innerText')));
  ok('the private worker is gone after the run (memory is returned)', (await workers()) === 0);
  await p.ev(`__a.root().querySelector('.xw-segs').setAttribute('data-shot', ''); 1`);
  await shot('speech-result');

  // A video: its sound is decoded and transcribed.
  await open('ai-transcribe');
  await addFile(clip);
  await press('.sx-act--rail');
  const v = await waitDone();
  const vt = v.kind === 'ok' ? await p.ev(`__a.result(/\\.txt$/).then((r) => r.blob.text())`) : '';
  ok('speech in an MP4 video is transcribed', hit(vt) >= 0.85, `${v.text} ${vt.slice(0, 120)}`);

  // The bridge an editor calls.
  const api = await p.ev(`(async () => { const B = OXI_WASM_BRIDGE; const c = new File([await (await fetch('/__models/speech.wav')).arrayBuffer()], 'speech.wav'); const stages = []; const r = await B.transcribe(c, { language: 'en', onProgress: (x) => stages.push(x.stage) }); let missing = ''; try { await B.transcribe(c, { model: 'base' }); } catch (e) { missing = e.code; } return { n: r.segments.length, text: r.text, lang: r.language, dur: r.duration, stages: [...new Set(stages)], missing: (await B.modelInstalled('whisper-base')) ? 'E-ML-MODEL-MISSING' : missing }; })()`);
  ok('OXI_WASM_BRIDGE.transcribe returns segments, and says when a model is missing', api.n >= 1 && api.lang === 'en' && api.dur > 3 && hit(api.text) >= 0.85 && api.stages.join() === 'decode,load,transcribe' && api.missing === 'E-ML-MODEL-MISSING', JSON.stringify({ ...api, text: undefined }));

  // Cancel really stops: the worker is terminated, at once.
  await open('ai-transcribe');
  await addFile(longSpeech);
  await press('.sx-act--rail');
  await p.ev(`__a.waitFor(() => /Transcribing/.test(__a.status().text), 120000)`);
  await p.sleep(1500);
  const running = await workers();
  await p.ev(`__a.root().querySelector('.xw-cancel').setAttribute('data-shot', ''); 1`);
  await shot('speech-running');
  const t0 = Date.now();
  await press('.xw-cancel button');
  const c = await waitDone(20000);
  for (let i = 0; i < 100 && (await workers()); i++) await p.sleep(100);
  const gone = Date.now() - t0; // Chrome needs a moment to tear down a worker that is busy in wasm
  ok('Cancel stops the transcription and ends its worker', c.kind === 'warn' && /Cancelled/.test(c.text) && running === 1 && (await workers()) === 0 && gone < 10000, `${c.text}; workers ${running} → ${await workers()}, gone ${gone} ms after the press`);
  // Not audio at all.
  fs.writeFileSync(path.join(tmp, 'broken.mp3'), Buffer.alloc(5000, 7));
  await open('ai-transcribe');
  await addFile(path.join(tmp, 'broken.mp3'));
  await press('.sx-act--rail');
  const e = await waitDone(120000);
  ok('a broken audio file gives an error, not a crash', e.kind === 'err' && /E-[A-Z]+-/.test(e.text), e.text.slice(0, 160));
  await shot('speech-error');
  // On a phone the banner sits far below the button: a failed run must bring it on screen.
  await p.setSize(390, 844, true);
  await p.sleep(700); // the side menu slides away when the window becomes narrow
  await p.ev(`scrollTo(0, 0); 1`);
  await press('button', '^Transcribe');
  await waitDone(120000);
  await p.sleep(900);
  const at = await p.ev(`(() => { const r = __a.root().querySelector('.sx-status--err').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), scroll: Math.round(scrollY) }; })()`);
  ok('phone: the error of a failed run is on screen', at.top >= 50 && at.bottom <= 760, JSON.stringify(at));
  await p.setSize(1440, 900, false);
});

/* ================================================================ upscale */
// A drawing with hard edges and text, with a transparent corner.
const DRAW = (w, h) => `(async () => { const c = new OffscreenCanvas(${w}, ${h}), g = c.getContext('2d'); g.fillStyle = '#e8e4da'; g.fillRect(0, 0, ${w}, ${h}); g.strokeStyle = '#17202a'; g.lineWidth = 3; for (let x = 20; x < ${w}; x += 46) { g.beginPath(); g.arc(x, ${h} / 3, 18, 0, 7); g.stroke(); } g.fillStyle = '#7a1f1f'; g.font = 'bold 34px Helvetica'; g.fillText('Sharp edges 4821', 20, ${h} * 0.75); g.clearRect(0, 0, 30, 30); const u = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`;
await group('upscale', async () => {
  await open('ai-upscale');
  await p.ev(`localStorage.clear(); 1`);
  await open('ai-upscale');
  if (!(await ensureLocal('realesr-general'))) { ok('upscale (skipped: the model file is not on this machine)', true); return; }
  const img = path.join(tmp, 'drawing.png');
  fs.writeFileSync(img, Buffer.from(await p.ev(DRAW(300, 220)), 'base64')); // two tiles wide, two high
  fs.copyFileSync(img, path.join(models, 'drawing.png'));
  await open('ai-upscale');
  await addFile(img);
  await press('.sx-act--rail');
  const st = await waitDone();
  const m = await p.ev(`(async () => {
    const r = await __a.result(/-4x\\.png$/);
    const out = await createImageBitmap(r.blob), src = await createImageBitmap(await (await fetch('/__models/drawing.png')).blob());
    const px = (draw) => { const c = new OffscreenCanvas(1200, 880), g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; draw(g); return g.getImageData(0, 0, 1200, 880).data; };
    const a = px((g) => g.drawImage(out, 0, 0)), bi = px((g) => g.drawImage(src, 0, 0, 1200, 880));
    const lum = (d, x, y) => { const i = (y * 1200 + x) * 4; return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; };
    // Edge sharpness: the mean of the steepest 1% of horizontal steps.
    const sharp = (d) => { const s = []; for (let y = 140; y < 880; y += 1) for (let x = 1; x < 1200; x += 1) s.push(Math.abs(lum(d, x, y) - lum(d, x - 1, y))); s.sort((p, q) => q - p); const top = s.slice(0, s.length / 100 | 0); return top.reduce((n, v) => n + v, 0) / top.length; };
    // Far from the drawing, pixels must stay close to the plain colour; a seam would show as a step on the tile line x=768.
    let seam = 0, n = 0; for (let y = 440; y < 500; y++) { seam += Math.abs(lum(a, 768, y) - lum(a, 767, y)) - Math.abs(lum(bi, 768, y) - lum(bi, 767, y)); n++; }
    return { w: out.width, h: out.height, ai: sharp(a), bicubic: sharp(bi), seam: seam / n, corner: a[(10 * 1200 + 10) * 4 + 3], solid: a[(600 * 1200 + 600) * 4 + 3] };
  })()`);
  ok('4× gives the right size', st.kind === 'ok' && m.w === 1200 && m.h === 880, `${m.w}×${m.h} | ${st.text}`);
  ok('edges are sharper than a bicubic enlargement', m.ai > m.bicubic * 1.25, `edge step ${m.ai.toFixed(1)} vs ${m.bicubic.toFixed(1)}`);
  ok('no seam between tiles', m.seam < 4, m.seam.toFixed(2));
  ok('transparency survives', m.corner === 0 && m.solid === 255, `alpha ${m.corner}, ${m.solid}`);
  ok('the upscaling workers are gone after the run', (await workers()) === 0);
  await p.ev(`__a.root().querySelector('.xw-cmp').setAttribute('data-shot', ''); 1`);
  await shot('upscale-compare');
  await press('.xw-split button', 'Actual pixels');
  ok('Actual pixels shows the full size', await p.ev(`__a.root().querySelector('.xw-cmp__in').getBoundingClientRect().width === 1200`));
  await shot('upscale-actual');

  await open('ai-upscale');
  await addFile(img);
  await p.ev(`(() => { const s = __a.root().querySelector('[name=scale]'); s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await press('.sx-act--rail');
  await waitDone();
  const two = await p.ev(`(async () => { const r = await __a.result(/-2x\\.png$/); const i = await createImageBitmap(r.blob); return [i.width, i.height]; })()`);
  ok('2× gives the right size', two[0] === 600 && two[1] === 440, two.join('×'));

  const big = path.join(tmp, 'big.png');
  fs.writeFileSync(big, Buffer.from(await p.ev(DRAW(1200, 900)), 'base64'));
  await open('ai-upscale');
  await addFile(big);
  await press('.sx-act--rail');
  await p.ev(`__a.waitFor(() => /Upscaling: [0-9]+ of/.test(__a.status().text), 120000)`);
  const running = await workers();
  await p.ev(`__a.root().querySelector('.xw-cancel').setAttribute('data-shot', ''); 1`);
  await shot('upscale-running');
  await press('.xw-cancel button');
  const c = await waitDone(20000);
  for (let i = 0; i < 100 && (await workers()); i++) await p.sleep(100);
  ok('Cancel stops upscaling and ends every worker', /Cancelled/.test(c.text) && running >= 1 && (await workers()) === 0 && !(await p.ev(`__a.root().querySelector('.sx-res__item')`)), `workers ${running} → ${await workers()}`);

  fs.writeFileSync(path.join(tmp, 'huge.png'), Buffer.from(await p.ev(DRAW(1600, 1400)), 'base64'));
  await open('ai-upscale');
  await addFile(path.join(tmp, 'huge.png'));
  await press('.sx-act--rail');
  const l = await waitDone(60000);
  ok('an image over the pixel limit is refused with the reason', l.kind === 'err' && /E-SITE-PIXELS/.test(l.text) && /2\.2 megapixels/.test(l.text), l.text.slice(0, 140));
  fs.writeFileSync(path.join(tmp, 'broken.png'), 'not an image at all');
  await open('ai-upscale');
  await addFile(path.join(tmp, 'broken.png'));
  await press('.sx-act--rail');
  const br = await waitDone(60000);
  ok('a broken image gives an error', br.kind === 'err' && /E-SITE-IMAGE/.test(br.text), br.text.slice(0, 120));
});

/* ================================================================ OCR and background removal */
await group('vision', async () => {
  const png = async (code) => Buffer.from(await p.ev(`(async () => { ${code}; const u = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })()`), 'base64');
  const page = path.join(tmp, 'page.png');
  fs.writeFileSync(page, await png(`const c = new OffscreenCanvas(900, 300), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 300); g.fillStyle = '#111'; g.font = '34px Helvetica'; ['Invoice 4821 is due on 15 March 2027.', 'The quick brown fox jumps over the lazy dog.', 'Total amount: 1,249.50 paid by card'].forEach((l, i) => g.fillText(l, 30, 70 + i * 80))`));
  await open('apple-ocr-doc');
  if (!(await installed('ocrs-en')) && !(await ensureLocal('ocrs-en'))) ok('OCR (skipped: model files are not on this machine)', true);
  else {
    await open('apple-ocr-doc');
    await addFile(page);
    await p.ev(`__a.waitFor(() => !__a.act().disabled)`);
    if ((await p.ev('__a.status().kind')) !== 'ok') await press('.sx-act--rail');
    await p.ev(`__a.waitFor(() => __a.root().querySelector('textarea[aria-label="Recognised text"]'), 120000)`);
    const t = await p.ev(`__a.root().querySelector('textarea[aria-label="Recognised text"]').value`);
    ok('OCR reads the page', /Invoice 4821 is due on 15 March 2027/.test(t) && /quick brown fox jumps over the lazy dog/.test(t) && /1,249\.50/.test(t), t.replace(/\n/g, ' '));
    ok('the OCR tool says which text it reads', /plain Latin letters/.test(await p.ev('__a.root().innerText')));
    await p.ev(`__a.root().querySelector('textarea[aria-label="Recognised text"]').setAttribute('data-shot', ''); 1`);
    await shot('ocr-result');
  }
  if (!(await installed('u2netp')) && !(await ensureLocal('u2netp'))) { ok('background removal (skipped: no model file)', true); return; }
  const photo = path.join(tmp, 'subject.png');
  fs.writeFileSync(photo, await png(`const c = new OffscreenCanvas(480, 360), g = c.getContext('2d'); const bg = g.createLinearGradient(0, 0, 0, 360); bg.addColorStop(0, '#cfe3f5'); bg.addColorStop(1, '#9dbfdd'); g.fillStyle = bg; g.fillRect(0, 0, 480, 360); g.fillStyle = '#8a3b12'; g.beginPath(); g.ellipse(240, 200, 90, 110, 0, 0, 7); g.fill(); g.fillStyle = '#d9a066'; g.beginPath(); g.arc(240, 95, 55, 0, 7); g.fill()`));
  await open('apple-lift');
  await addFile(photo);
  await p.ev(`__a.waitFor(() => !__a.act().disabled)`);
  if (!(await p.ev(`Boolean(__a.root().querySelector('.sx-res__item'))`))) await press('.sx-act--rail');
  const st = await waitDone(180000);
  const a = await p.ev(`(async () => { const r = await __a.result(/\\.png$/); const i = await createImageBitmap(r.blob); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); const at = (x, y) => g.getImageData(x, y, 1, 1).data[3]; return [i.width, i.height, at(10, 10), at(470, 10), at(240, 200)]; })()`);
  ok('background removal gives a cut-out with real alpha', st.kind === 'ok' && a[0] === 480 && a[2] < 30 && a[3] < 30 && a[4] > 220, `size ${a[0]}×${a[1]}, alpha corners ${a[2]},${a[3]} subject ${a[4]}`);
  await p.ev(`__a.root().querySelector('.xw-prev')?.setAttribute('data-shot', ''); 1`);
  await shot('lift-result');
});

/* ================================================================ offline second run (server gone) */
// A plain checkout keeps no engine module offline, so this runs on a staged build, as deployed, on the next port.
await group('offline', async () => {
  if (!fs.existsSync(path.join(models, 'whisper/tiny'))) { ok('offline (skipped: no whisper files)', true); return; }
  const stage = path.join(tmp, 'stage');
  fs.cpSync(site, stage, { recursive: true, filter: (f) => !/^(scripts|engine|\.gitignore|[^/]*\.md)$/.test(path.relative(site, f)) });
  execFileSync(process.execPath, [path.join(here, '../stage-engine.mjs'), '--out', path.join(stage, 'engine')], { stdio: 'ignore' });
  const staged = serve(stage);
  await listen(staged, port + 1);
  const at = `http://localhost:${port + 1}/`;
  const visit = async (url) => { await p.go(url, 2000); await boot(); };
  await visit(at);
  await p.ev(`navigator.serviceWorker.ready.then(() => 1)`);
  await visit(`${at}?again`);
  await open('ai-transcribe');
  await ensureLocal('whisper-tiny');
  await open('ai-transcribe');
  await addFile(speech);
  await press('.sx-act--rail');
  const on = await waitDone();
  await stopServer(staged);
  await visit(`${at}?offline`);
  await open('ai-transcribe');
  await addFile(speech);
  await press('.sx-act--rail');
  const off = await waitDone();
  const txt = off.kind === 'ok' ? await p.ev(`__a.result(/\\.txt$/).then((r) => r.blob.text())`) : '';
  ok('a second run works with the server gone (app, engine and model are on the device)', on.kind === 'ok' && hit(txt) >= 0.85, `online ${on.kind}, offline ${off.text.slice(0, 160)}`);
});

const noise = p.errors.filter((e) => !/Failed to load resource|ERR_|favicon/.test(e));
ok('no script errors or CSP violations', !noise.length, noise.slice(0, 4).join(' | '));
b.close();
if (server.listening) await stopServer(server);
console.log(`\n${passes}/${passes + fails} passed`);
process.exit(fails ? 1 : 0);
