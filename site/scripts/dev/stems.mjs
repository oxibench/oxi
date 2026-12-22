#!/usr/bin/env node
// Check of "Split vocals and instruments" (ai-stems) in headless Chrome (muted), with real mouse and keyboard input:
//   node site/scripts/dev/stems.mjs [--shots dir] [--time 60,240]
// Needs the staged engine (node site/scripts/stage-engine.mjs), the four Open-Unmix models under
// OXI_MODEL_DIR/separate/ (default: the oxi CLI's model folder), macOS `say` and ffmpeg.
// The test song is built here: speech written to a file as the "vocal" over synthesised drums, bass and chords,
// so each part is known and the script reports how well every stem isolates its own (SDR, higher is better).
// --time also measures a clip of each given length: wall time and peak memory of the whole browser.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const shots = arg('--shots');
const times = (arg('--time') || '').split(',').filter(Boolean).map(Number);
const port = Number(process.env.PORT || 8340);
const base = `http://localhost:${port}/`;
const modelDir = process.env.OXI_MODEL_DIR || path.join(os.homedir(), 'Library/Application Support/oxibench/models');
const STEMS = ['vocals', 'drums', 'bass', 'other'];
if (!STEMS.every((s) => fs.existsSync(path.join(modelDir, `separate/umxhq-${s}.onnx`)))) {
  console.log(`SKIP stems: the Open-Unmix models are not in ${modelDir}/separate`);
  process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-stems-'));
process.once('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ } });
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => process.exit(1));
const watchdog = setTimeout(() => { console.log('FAIL the whole run timed out'); process.exit(1); }, 40 * 60e3);
watchdog.unref();

let passes = 0, fails = 0;
const ok = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`); if (cond) passes++; else fails++; };

/* ---------------- the test song: parts that are known */
const R = 44100, N = R * 30;
function testSong() {
  const text = 'I was walking by the river when the morning light came down. Every little window in the city turned to gold. Somebody was singing on the corner of the street, and I stopped a while to listen to the story that they told. Carry me home, carry me home, over the water and under the sky. '.repeat(2);
  execFileSync('say', ['-v', 'Samantha', '-r', '150', '-o', path.join(tmp, 'say.aiff'), text]); // to a file: nothing is played
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(tmp, 'say.aiff'), '-f', 'f32le', '-ac', '1', '-ar', String(R), '-'], { maxBuffer: 1 << 27 });
  const parts = Object.fromEntries(STEMS.map((s) => [s, new Float64Array(N)]));
  for (let i = 0; i < Math.min(N, raw.length / 4); i++) parts.vocals[i] = raw.readFloatLE(i * 4);
  let seed = 1;
  const rnd = () => { seed = (Math.imul(seed, 48271) >>> 0) % 2147483647; return (seed / 2147483647) * 2 - 1; };
  const { sin, exp, min, PI } = Math;
  const beat = R / 2, { drums, bass, other } = parts;
  const hit = (at, secs, f) => { let last = 0; for (let i = 0; i < secs * R && at + i < N; i++) { const v = rnd(); drums[at + i] += f(i / R, v, v - last); last = v; } };
  for (let b = 0; b < N / beat; b++) {
    hit(b * beat, 0.25, (t) => 0.8 * exp(-t * 18) * sin(2 * PI * (50 * t + 4 * (1 - exp(-t * 30))))); // kick
    if (b % 2) hit(b * beat, 0.2, (t, v) => exp(-t * 22) * (0.45 * v + 0.2 * sin(2 * PI * 190 * t))); // snare
    for (const h of [0, beat / 2]) hit(b * beat + h, 0.06, (t, v, d) => 0.25 * exp(-t * 70) * d); // hats
  }
  const roots = [110, 87.31, 130.81, 98], thirds = [3, 4, 4, 4];
  for (let i = 0; i < N; i++) {
    const t = i / R, c = Math.floor(t / 2) % 4, r = roots[c], bt = t % 0.5, ct = t % 2;
    const f = r / 2, env = min(1, bt * 200) * exp(-bt * 3);
    bass[i] = 0.5 * env * (sin(2 * PI * f * t) + 0.4 * sin(4 * PI * f * t) + 0.15 * sin(6 * PI * f * t));
    let s = 0;
    for (const m of [1, 2 ** (thirds[c] / 12), 2 ** (7 / 12)]) for (let k = 1; k < 6; k++) s += sin(2 * PI * r * 2 * m * k * t) / (k * k);
    other[i] = 0.09 * min(1, ct * 20) * min(1, (2 - ct) * 20) * s;
  }
  const target = { vocals: 0.11, drums: 0.09, bass: 0.09, other: 0.08 };
  for (const [k, x] of Object.entries(parts)) {
    const g = target[k] / Math.sqrt(x.reduce((n, v) => n + v * v, 0) / N);
    for (let i = 0; i < N; i++) x[i] *= g;
  }
  const mix = Float64Array.from({ length: N }, (_, i) => STEMS.reduce((n, s) => n + parts[s][i], 0));
  const peak = mix.reduce((n, v) => Math.max(n, Math.abs(v)), 0);
  const gain = Math.min(1, 0.98 / peak);
  for (const x of [mix, ...Object.values(parts)]) for (let i = 0; i < N; i++) x[i] *= gain;
  return { mix, parts };
}
function wavFile(file, mono) {
  const b = Buffer.alloc(44 + mono.length * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + mono.length * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 4, 28);
  b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(mono.length * 4, 40);
  mono.forEach((v, i) => { const s = Math.max(-32768, Math.min(32767, Math.round(v * 32768))); b.writeInt16LE(s, 44 + i * 4); b.writeInt16LE(s, 46 + i * 4); });
  fs.writeFileSync(file, b);
}
/** The left channel of a 16-bit stereo WAV as floats. */
function left(buf) {
  let at = 12;
  while (buf.toString('ascii', at, at + 4) !== 'data') at += 8 + buf.readUInt32LE(at + 4);
  const n = buf.readUInt32LE(at + 4) / 4;
  return Float64Array.from({ length: n }, (_, i) => buf.readInt16LE(at + 8 + i * 4) / 32768);
}
const sdr = (ref, est) => {
  let s = 0, e = 0;
  for (let i = 0; i < ref.length; i++) { s += ref[i] ** 2; e += (ref[i] - (est[i] || 0)) ** 2; }
  return 10 * Math.log10(s / Math.max(e, 1e-12));
};

const song = testSong();
const mixFile = path.join(tmp, 'song.wav');
wavFile(mixFile, song.mix);

/* ---------------- server: site/ plus /__files/ (models and clips) */
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  // Result files come back as uploads: several megabytes of base64 through the DevTools socket stalls it.
  if (req.method === 'POST' && /^\/__out\/\d+$/.test(req.url)) { const to = fs.createWriteStream(path.join(tmp, `out-${path.basename(req.url)}`)); req.pipe(to); to.on('finish', () => res.end()); return; }
  const url = decodeURIComponent(new URL(req.url, base).pathname);
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
  const file = url.startsWith('/__files/separate/') ? path.join(modelDir, url.slice(9)) : url.startsWith('/__files/') ? path.join(tmp, url.slice(9)) : path.join(site, url.endsWith('/') ? `${url}index.html` : url);
  if (url.includes('..') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); res.end('not found'); return; }
  res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r, j) => { server.once('error', j); server.listen(port, r); });

/* ---------------- browser */
const b = await launch();
const p = await b.page({ width: 1440, height: 900, theme: 'light' });

const PAGE = `
window.__s = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = () => document.querySelector('#sx-tool');
  const waitFor = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn.toString().slice(0, 120) + ' | ' + (root() && root().innerText.slice(0, 500))); await sleep(50); } };
  const contexts = [];
  const AC = window.AudioContext;
  window.AudioContext = class extends AC { constructor(...a) { super(...a); contexts.push(this); } };
  const downloads = [];
  const blobs = new Map();
  const mk = URL.createObjectURL;
  URL.createObjectURL = function (x) { const u = mk.call(URL, x); blobs.set(u, x); return u; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith('blob:')) { downloads.push({ name: this.download, blob: blobs.get(this.href) }); return; } return click.call(this); };
  const act = () => root().querySelector('.sx-act--rail');
  const status = () => { const s = root().querySelector('.sx-status'); if (s && !s.hidden) return { kind: (/sx-status--(\\w+)/.exec(s.className) || [])[1], text: s.textContent }; const d = root().querySelector('.sx-res__done'); return d && d.textContent ? { kind: 'ok', text: d.textContent } : { kind: null, text: '' }; };
  const find = (sel, text) => [...root().querySelectorAll(sel)].find((e) => (!text || new RegExp(text).test(e.getAttribute('aria-label') || e.textContent)) && e.getClientRects().length);
  async function point(sel, text, at = 0.5) {
    const e = await waitFor(() => { const x = find(sel, text); return x && !x.disabled ? x : null; }, 20000);
    await waitFor(() => !document.documentElement.classList.contains('theme-fading'), 5000);
    // The page scrolls smoothly; a click measured mid-scroll would land elsewhere.
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(200);
    let r = e.getBoundingClientRect();
    for (let y = NaN, i = 0; y !== r.top && i < 20; i++) { y = r.top; await sleep(250); r = e.getBoundingClientRect(); } // and the layout may still move
    const x = r.left + r.width * at, y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!(e === top || e.contains(top))) throw new Error(sel + ' is covered by ' + (top && top.className));
    return { x, y };
  }
  async function open(id) {
    location.hash = '#/'; await sleep(80);
    location.hash = '#/t/' + id;
    await waitFor(() => root() && act() && window.OXI_SHELL.current().tool && window.OXI_SHELL.current().tool.id === id, 20000);
    await waitFor(() => !/Checking the in-browser engine/.test(document.body.textContent), 20000);
    await sleep(200);
  }
  let sent = 0;
  const upload = async (blob) => { const id = ++sent; const r = await fetch('/__out/' + id, { method: 'POST', body: blob }); if (!r.ok) throw new Error('upload failed'); return id; };
  const pressed = () => [...root().querySelectorAll('.xw-mix [aria-pressed=true]')].map((e) => e.getAttribute('aria-label') || e.textContent);
  const pos = () => Number(root().querySelector('.xw-mix__bar input').value);
  return { sleep, waitFor, root, act, status, point, open, upload, pressed, pos, contexts, downloads };
})();
`;
await p.go(base, 1500);
await p.ev(PAGE);

async function press(sel, text, at) {
  const { x, y } = await p.ev(`__s.point(${JSON.stringify(sel)}, ${JSON.stringify(text || '')}, ${at ?? 0.5})`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) { await b.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, p.sessionId); }
}
const addFile = async (file) => {
  const { result } = await b.send('Runtime.evaluate', { expression: `document.querySelector('#sx-tool .sx-file input[type=file]')` }, p.sessionId);
  await b.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId }, p.sessionId);
};
const waitDone = (ms = 900000) => p.ev(`__s.waitFor(() => !__s.act().classList.contains('is-busy') && __s.status().kind && __s.status().kind !== 'busy', ${ms}).then(() => __s.status())`);
const fetched = (id) => fs.readFileSync(path.join(tmp, `out-${id}`));
const workers = async () => (await b.send('Target.getTargets', {})).targetInfos.filter((t) => t.type === 'worker').length;
let shotN = 0;
async function shot(name, target = '.sx-res, .xw-model') {
  if (!shots) return;
  shotN++;
  for (const [w, h, mobile, theme, tag] of [[1440, 900, false, 'light', 'desk-light'], [1440, 900, false, 'dark', 'desk-dark'], [390, 844, true, 'light', 'phone-light'], [390, 844, true, 'dark', 'phone-dark']]) {
    await p.setSize(w, h, mobile);
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, p.sessionId);
    await p.sleep(900); // the theme cross-fade
    await p.ev(`document.querySelector('#sx-tool ' + ${JSON.stringify(target)}.split(', ')[0])?.scrollIntoView({ block: ${JSON.stringify(target === '.xw-mix' ? 'start' : 'center')} }) ?? document.querySelector(${JSON.stringify(target.split(', ')[1] || 'body')})?.scrollIntoView({ block: 'center' }); 1`);
    await p.sleep(250);
    await p.shot(path.join(shots, `${String(shotN).padStart(2, '0')}-${name}-${tag}.png`), false);
  }
  const o = await p.overflow();
  ok(`${name}: no sideways scrolling at 390 px`, o.sw <= o.vw + 1, JSON.stringify(o.bad));
  await p.setSize(1440, 900, false);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, p.sessionId);
  await p.sleep(900);
}

try {
  /* ---------------- the card, before anything is installed */
  await p.ev(`__s.open('ai-stems')`);
  const card = await p.ev(`__s.waitFor(() => /Not installed/.test(__s.root().textContent) && [...__s.root().querySelectorAll('.xw-model')].map((c) => c.textContent).join(' | '))`);
  ok('the cards say size, licence and source before any press', /36 MB/.test(card) && /107 MB/.test(card) && /MIT/.test(card) && /huggingface\.co/.test(card), card.slice(0, 160));
  ok('Split waits for the models', await p.ev(`__s.act().disabled`));
  ok('the help says it is a basic model with bleed', /basic-quality/.test(await p.ev(`__s.root().textContent`)));
  await shot('not-installed', '.xw-model');

  // Store the local model files as a download would (the download itself is the shared code of ai-tools.mjs).
  await p.ev(`(async () => { const B = OXI_WASM_BRIDGE; for (const id of ['umx-vocals', 'umx-backing']) for (const f of B.MODELS[id].files) await B.modelStore.put(f.path, await (await fetch('/__files/' + f.path)).arrayBuffer()); })()`);
  await p.ev(`__s.open('ai-stems')`);
  await addFile(mixFile);

  /* ---------------- a run, by mouse */
  await press('.sx-act--rail');
  await p.ev(`__s.waitFor(() => /Splitting/.test(__s.status().text), 120000)`);
  await shot('running', '.sx-status');
  const st = await waitDone();
  ok('a 30 s song is split', st.kind === 'ok', st.text);
  const rows = await p.ev(`[...__s.root().querySelectorAll('.xw-stem b')].map((e) => e.textContent).join()`);
  ok('the mixer has four parts', rows === 'Vocals,Drums,Bass,Other', rows);
  const names = await p.ev(`[...__s.root().querySelectorAll('.sx-res__name')].map((e) => e.textContent).join()`);
  ok('each part is a WAV result', names === STEMS.map((s) => `song-${s}.wav`).join(), names);
  await shot('mixer', '.xw-mix');

  /* ---------------- transport */
  await press('.xw-mix__play');
  await p.sleep(1500);
  const t1 = await p.ev('__s.pos()');
  ok('Play starts and the position moves', t1 > 0.5 && (await p.ev(`__s.contexts.length === 1 && __s.contexts[0].state`)) === 'running', `${t1} s`);
  await press('.xw-mix__play');
  const t2 = await p.ev('__s.pos()');
  await p.sleep(500);
  ok('Pause holds the position', t2 >= t1 && (await p.ev('__s.pos()')) === t2);
  await press('.xw-stem__wave', '', 0.5);
  const mid = await p.ev('__s.pos()');
  ok('a click on a waveform seeks', Math.abs(mid - 15) < 1, `${mid} s`);
  await p.ev(`__s.root().querySelector('.xw-mix__bar input').focus(); 1`);
  await p.key('ArrowRight', { code: 39, codeName: 'ArrowRight' });
  ok('the arrow keys seek', (await p.ev('__s.pos()')) > mid, `${await p.ev('__s.pos()')} s`);
  await p.ev(`__s.root().querySelector('.xw-mix__play').focus(); 1`);
  await p.key(' ', { code: 32, codeName: 'Space', text: ' ' });
  ok('the space bar presses Play', (await p.ev(`__s.root().querySelector('.xw-mix__play').textContent`)) === 'Pause');

  /* ---------------- mute, solo, volume, quick mixes */
  ok('Original mix is on at first', (await p.ev('__s.pressed().join()')) === 'Original mix');
  await press('.xw-mix button', '^Karaoke');
  ok('Karaoke mutes the vocals', (await p.ev('__s.pressed().join()')) === 'Karaoke (no vocals),Mute Vocals', await p.ev('__s.pressed().join()'));
  await press('.xw-mix button', '^Vocals only');
  ok('Vocals only mutes the rest', (await p.ev('__s.pressed().join()')) === 'Vocals only,Mute Drums,Mute Bass,Mute Other', await p.ev('__s.pressed().join()'));
  await press('.xw-mix button', '^Solo Bass');
  ok('Solo dims the other parts', (await p.ev(`[...__s.root().querySelectorAll('.xw-stem.is-off')].map((e) => e.dataset.stem).join()`)) === 'vocals,drums,other');
  await press('.xw-mix button', '^Original mix');
  await press('.xw-mix input', '^Drums volume', 0.02);
  const vol = await p.ev(`Number(__s.root().querySelector('[aria-label="Drums volume"]').value)`);
  ok('a volume slider moves, and the mix is no longer the original', vol < 15 && (await p.ev('__s.pressed().join()')) === '', `${vol}`);
  await press('.xw-mix button', '^Karaoke');
  await shot('karaoke', '.xw-mix');
  ok('moving a mixer slider keeps the Download all bar', await p.ev(`!!document.querySelector('.sx-actionbar.is-next, .is-next')`));

  /* ---------------- downloads */
  const grab = async (label) => {
    await p.ev(`__s.downloads.length = 0; 1`);
    await press('.xw-mix button', label);
    const d = await p.ev(`__s.waitFor(() => __s.downloads[0], 120000).then(async (d) => ({ name: d.name, id: await __s.upload(d.blob) }))`);
    return { name: d.name, data: fetched(d.id) };
  };
  const dv = await grab('^Download Vocals as WAV');
  ok('a part downloads as WAV', dv.name === 'song-vocals.wav' && dv.data.toString('ascii', 0, 4) === 'RIFF', `${dv.name} ${dv.data.length}`);
  const dm = await grab('^Download Bass as MP3');
  ok('a part downloads as MP3', dm.name === 'song-bass.mp3' && (dm.data.toString('ascii', 0, 3) === 'ID3' || dm.data[0] === 0xff) && dm.data.length > 100000, `${dm.name} ${dm.data.length}`);
  const karaoke = await grab('^Download the current mix as WAV');
  const km = left(karaoke.data);
  const backing = Float64Array.from({ length: N }, (_, i) => song.parts.drums[i] + song.parts.bass[i] + song.parts.other[i]);
  ok('the karaoke mix is closer to the backing than the song is', sdr(backing, km) > sdr(backing, song.mix) + 3, `${sdr(backing, km).toFixed(1)} dB against ${sdr(backing, song.mix).toFixed(1)} dB`);
  const mm = await grab('^Download the current mix as MP3');
  ok('the current mix downloads as MP3', mm.name === 'song-mix.mp3' && mm.data.length > 100000, `${mm.data.length}`);
  await p.ev(`__s.downloads.length = 0; 1`);
  await press('.sx-res__head button', 'Download all');
  const zip = await p.ev(`__s.waitFor(() => __s.downloads[0], 60000).then(async (d) => ({ name: d.name, id: await __s.upload(d.blob) }))`);
  const zipFile = path.join(tmp, `out-${zip.id}`);
  const listed = execFileSync('unzip', ['-Z1', zipFile]).toString().trim().split('\n').sort().join();
  execFileSync('unzip', ['-tqq', zipFile]);
  ok('everything downloads as a ZIP', zip.name === 'song-stems.zip' && listed === STEMS.map((s) => `song-${s}.wav`).sort().join(), `${zip.name}: ${listed}`);

  /* ---------------- leaving the page */
  await press('.xw-mix__play');
  if ((await p.ev(`__s.root().querySelector('.xw-mix__play').textContent`)) !== 'Pause') await press('.xw-mix__play');
  await p.ev(`location.hash = '#/'; 1`);
  await p.sleep(400);
  ok('leaving the page closes the audio', (await p.ev(`__s.contexts.every((c) => c.state === 'closed')`)), await p.ev(`__s.contexts.map((c) => c.state).join()`));

  /* ---------------- the editors' API, and how well each part is isolated */
  const run = async (stems) => {
    const r = await p.ev(`(async () => { const f = new File([await (await fetch('/__files/song.wav')).arrayBuffer()], 'song.wav'); const stages = new Set(); const r = await OXI_WASM_BRIDGE.separate(f, { stems: '${stems}', onProgress: (x) => stages.add(x.stage) }); return { seconds: r.seconds, duration: r.duration, stages: [...stages].join(), stems: await Promise.all(r.stems.map(async (s) => [s.name, await __s.upload(s.blob)])) }; })()`);
    return { ...r, stems: Object.fromEntries(r.stems.map(([n, d]) => [n, left(fetched(d))])) };
  };
  const all = await run('all');
  const two = await run('vocals');
  ok('OXI_WASM_BRIDGE.separate returns the parts', Object.keys(all.stems).join() === STEMS.join() && Object.keys(two.stems).join() === 'vocals,instrumental' && all.stages === 'decode,load,separate' && Math.abs(all.duration - 30) < 0.01, `${all.stages}; ${all.seconds.toFixed(0)} s and ${two.seconds.toFixed(0)} s`);
  for (const [label, r] of [['four parts', all], ['vocals only', two]]) {
    const parts = Object.values(r.stems);
    let worst = 0;
    for (let i = 0; i < N; i++) worst = Math.max(worst, Math.abs(parts.reduce((n, x) => n + x[i], 0) - song.mix[i]));
    ok(`${label}: the parts add up to the song`, worst < 4 / 32768, `largest difference ${(worst * 32768).toFixed(1)} steps of 16 bit`);
  }
  const refs = { ...song.parts, instrumental: backing };
  console.log('isolation (SDR in dB; "as it is" is the untouched song against that part):');
  for (const [label, r] of [['four models', all], ['vocals model alone', two]]) {
    for (const [name, x] of Object.entries(r.stems)) {
      const got = sdr(refs[name], x), was = sdr(refs[name], song.mix);
      ok(`${label}: ${name} is isolated better than by doing nothing`, got > was + 3, `${got.toFixed(1)} dB, as it is ${was.toFixed(1)} dB`);
    }
  }

  /* ---------------- cancel and errors */
  await p.ev(`__s.open('ai-stems')`);
  await addFile(mixFile);
  await press('.sx-act--rail');
  await p.ev(`__s.waitFor(() => /Splitting/.test(__s.status().text), 120000)`);
  await press('.xw-cancel button');
  const c = await waitDone(20000);
  for (let i = 0; i < 100 && (await workers()) > 1; i++) await p.sleep(100);
  ok('Cancel stops the split', c.kind === 'warn' && /Cancelled/.test(c.text) && !(await p.ev(`__s.root().querySelector('.xw-mix')`)), c.text);
  fs.writeFileSync(path.join(tmp, 'broken.mp3'), Buffer.alloc(5000, 7));
  await p.ev(`__s.open('ai-stems')`);
  await addFile(path.join(tmp, 'broken.mp3'));
  await press('.sx-act--rail');
  const e = await waitDone(120000);
  ok('a broken file gives an error with a code', e.kind === 'err' && /E-[A-Z]+-/.test(e.text), e.text.slice(0, 160));
  await shot('error', '.sx-status');

  /* ---------------- time and memory */
  for (const secs of times) {
    const clip = `clip-${secs}.wav`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '-1', '-i', mixFile, '-t', String(secs), path.join(tmp, clip)]);
    await p.go(`${base}?t${secs}`, 1200);
    await p.ev(PAGE);
    await p.ev(`__s.open('ai-stems')`);
    await addFile(path.join(tmp, clip));
    let peak = 0;
    const sample = async () => {
      const { processInfo } = await b.send('SystemInfo.getProcessInfo', {});
      const rss = execFileSync('ps', ['-o', 'rss=', '-p', processInfo.map((x) => x.id).join(',')]).toString().trim().split(/\s+/);
      peak = Math.max(peak, rss.reduce((n, v) => n + Number(v) * 1024, 0));
    };
    const timer = setInterval(() => sample().catch(() => {}), 500);
    const t0 = Date.now();
    await press('.sx-act--rail');
    const r = await waitDone(1800000);
    clearInterval(timer);
    ok(`${secs} s clip`, r.kind === 'ok', `${((Date.now() - t0) / 1000).toFixed(0)} s wall, peak ${(peak / 1e9).toFixed(2)} GB for the whole browser, load ${os.loadavg()[0].toFixed(0)} | ${r.text}`);
  }
  ok('no script errors', !p.errors.filter((x) => !/E-[A-Z]+-/.test(x)).length, p.errors.slice(0, 3).join(' | '));
} catch (e) {
  ok('the script ran to the end', false, String(e.message || e).slice(0, 900));
} finally {
  b.close();
  server.close();
  server.closeAllConnections();
}
console.log(`${passes}/${passes + fails} checks passed`);
process.exit(fails ? 1 : 0);
