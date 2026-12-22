#!/usr/bin/env node
// Automatic captions in the video editor (site/editors/video-captions.js), in headless Chrome with real mouse and
// keyboard input and the headers of site/_headers:
//   node site/scripts/dev/video-editor-autocaptions.mjs [--only pure,ui] [--shots dir]     (PORT, default 8330)
// pure: splitCaptions and friends, in Node. ui: model card and download (from this script's server, no network),
// real Whisper tiny runs on speech made with macOS `say`, undo, replace / add, cancel, no sound, no speech,
// project replaced or editor closed during a run, SRT export. Needs `say`, ffmpeg and whisper-tiny in
// OXI_MODEL_DIR (default: the oxi CLI's folder, read only).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';
import { scratchDir } from './editors-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const shots = arg('--shots');
const port = Number(process.env.PORT || 8330);
const base = `http://localhost:${port}/`;
setTimeout(() => { console.log('FAIL  the whole run timed out'); process.exit(1); }, 12 * 60e3).unref();
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => process.exit(1));

let passes = 0, fails = 0;
const check = (ok, name, info = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  ${info}` : ''}`); };
const done = () => { console.log(`\n${passes}/${passes + fails} passed`); process.exit(fails ? 1 : 0); };

/* ================================================================ pure functions */
if (!only || only.has('pure')) {
  const ctx = { window: {}, Intl, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(site, 'editors/video-captions.js'), 'utf8'), ctx);
  const C = ctx.window.OXI_VIDEO.captions;
  const split = (segs, o) => JSON.parse(JSON.stringify(C.splitCaptions(segs, o)));
  const lines = (cues) => cues.flatMap((q) => q.text.split('\n'));
  const ordered = (cues) => cues.every((q, i) => q.b > q.a && (!i || q.a >= cues[i - 1].b - 1e-9));
  const squash = (s) => s.replace(/\s+/g, '');

  const long = 'Welcome back to the channel, everyone. Today we are going to repot a very large monstera plant, which has outgrown its pot and needs fresh soil. First, gather your tools: a trowel, gloves, and a bigger pot!';
  const en = split([{ start: 0, end: 14, text: long }]);
  check(lines(en).every((l) => C.units(l) <= 42) && en.every((q) => q.text.split('\n').length <= 2), 'English: at most 42 characters on a line and 2 lines', JSON.stringify(lines(en).map((l) => l.length)));
  check(en.map((q) => q.text.replace(/\n/g, ' ')).join(' ') === long, 'English: every word, once, in order');
  check(en[0].text.replace(/\n/g, ' ') === 'Welcome back to the channel, everyone.' && en.some((q) => /pot!$/.test(q.text)), 'English: a sentence that fits is one caption', JSON.stringify(en.map((q) => q.text)));
  check(ordered(en) && en[0].a === 0 && en.at(-1).b === 14 && en.every((q) => q.b - q.a >= 0.8), 'English: times in order, inside the segment, 0.8 s or more', JSON.stringify(en.map((q) => [q.a, q.b])));
  const r = en.map((q) => (q.b - q.a) / q.text.length);
  check(Math.max(...r) / Math.min(...r) < 1.15, 'English: time shared in proportion to length', JSON.stringify(r.map((x) => x.toFixed(3))));

  const zh = '今天我们要给一盆很大的龟背竹换盆，它的根已经长满了原来的花盆。首先，请准备好铲子、手套和一个更大的花盆。然后把植物小心地取出来，轻轻抖掉旧土，再放进新的花盆里。';
  const zc = split([{ start: 1, end: 13, text: zh }]);
  check(zc.length > 2 && lines(zc).every((l) => C.units(l) <= 42) && zc.every((q) => q.text.split('\n').length <= 2) && squash(zc.map((q) => q.text).join('')) === zh, 'Chinese (no spaces): split into lines of 21 full-width characters, nothing lost or added', JSON.stringify(zc.map((q) => q.text)));
  check(lines(zc).every((l) => !/^[，。、！？]/.test(l)), 'Chinese: no line starts with punctuation');
  const ja = '今日は大きなモンステラの植え替えをします。根が鉢いっぱいになったので、新しい土と大きな鉢を用意してください。';
  const jc = split([{ start: 0, end: 9, text: ja }]);
  check(jc.length >= 2 && lines(jc).every((l) => C.units(l) <= 42 && !/^[、。っゃゅょー]/.test(l)) && squash(jc.map((q) => q.text).join('')) === ja, 'Japanese: split, nothing lost', JSON.stringify(jc.map((q) => q.text)));
  const bn = 'আজ আমরা একটি বড় গাছের টব বদলাব। প্রথমে আপনার সরঞ্জামগুলো গুছিয়ে নিন, তারপর সাবধানে গাছটি তুলে নতুন মাটিতে বসিয়ে দিন।';
  const bc = split([{ start: 0, end: 10, text: bn }]);
  check(bc.length >= 2 && /।$/.test(bc[0].text) && lines(bc).every((l) => C.units(l) <= 42) && bc.map((q) => q.text.replace(/\n/g, ' ')).join(' ') === bn, 'Bangla: breaks at the dari, counts letters (not code points), keeps words whole', JSON.stringify(bc.map((q) => q.text)));
  check(C.units('বসিয়ে') <= 4, 'Bangla vowel signs do not count as characters', String(C.units('বসিয়ে')));
  const url = split([{ start: 0, end: 6, text: `see https://example.com/${'a'.repeat(120)} now` }]);
  check(lines(url).every((l) => l.length <= 42), 'a word longer than a line is cut');

  const short = split([{ start: 0, end: 0.2, text: 'Yes.' }, { start: 3, end: 3.1, text: 'No.' }, { start: 6, end: 8, text: 'Maybe later.' }]);
  check(short.length === 3 && short.every((q) => q.b - q.a >= 0.8 - 1e-9) && ordered(short), 'short captions are held for 0.8 s in the silence after them', JSON.stringify(short));
  const tight = split([{ start: 0, end: 0.3, text: 'One.' }, { start: 0.3, end: 0.6, text: 'Two.' }, { start: 0.6, end: 3, text: 'Three is longer than the others.' }]);
  check(ordered(tight) && tight.every((q) => q.b - q.a >= 0.8 - 1e-9), 'short captions back to back are joined or given time, never overlapping', JSON.stringify(tight));
  const clash = split([{ start: 0, end: 4, text: 'The first thing said.' }, { start: 3, end: 6, text: 'The second thing said.' }, { start: 5.9, end: 20, text: 'The last one runs past the end.' }], { to: 9 });
  check(ordered(clash) && clash.at(-1).b <= 9, 'overlapping segments do not overlap, and nothing passes the end of the project', JSON.stringify(clash));
  const edge = split([{ start: 9.9, end: 10, text: 'Bye.' }], { to: 10 });
  check(edge.length === 1 && edge[0].b === 10 && Math.abs(edge[0].b - edge[0].a - 0.8) < 1e-6, 'a short caption at the very end starts earlier', JSON.stringify(edge));
  check(split([{ start: 0, end: 2, text: ' [Music] ' }, { start: 2, end: 4, text: '(applause) ♪♪' }, { start: 4, end: 5, text: '...' }]).length === 0, 'sound notes and empty text are not captions');
  const fit = C.fitAround([{ a: 0, b: 2, text: 'x' }, { a: 2, b: 5, text: 'y' }, { a: 6, b: 7, text: 'z' }], [{ a: 0, b: 3 }, { a: 5.9, b: 7 }]);
  check(JSON.stringify(fit) === '[{"a":3,"b":5,"text":"y"}]', '"add" keeps clear of the captions already there', JSON.stringify(fit));
  const pcm = new Int16Array(16000 * 6);
  for (let i = 16000 * 2; i < 16000 * 3; i++) pcm[i] = Math.round(8000 * Math.sin(i / 5));
  const t = C.trimToSound({ start: 0, end: 5, text: 'a' }, pcm);
  check(Math.abs(t.start - 1.92) < 0.05 && Math.abs(t.end - 3.15) < 0.06 && C.trimToSound({ start: 4, end: 5, text: 'b' }, pcm) === null, 'a segment is tightened to where there is sound; a silent one is dropped', JSON.stringify(t));
}
if (only && !only.has('ui')) done();

/* ================================================================ fixtures */
const modelSrc = process.env.OXI_MODEL_DIR || path.join(os.homedir(), 'Library/Application Support/oxibench/models');
if (!fs.existsSync(path.join(modelSrc, 'whisper/tiny'))) { console.log(`SKIP  ui: no whisper-tiny in ${modelSrc}`); done(); }
const fx = scratchDir('video-autocap');
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const say = (name, text) => {
  execFileSync('say', ['-v', 'Samantha', '-o', path.join(fx, `${name}.aiff`), text]); // to a file: nothing is played
  const out = path.join(fx, `${name}.wav`);
  // Cut the silence `say` puts around the words, so the fixture's timing is known.
  ff(['-i', path.join(fx, `${name}.aiff`), '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse', '-ar', '48000', '-ac', '1', out]);
  return out;
};
const dur = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
const junk = say('junk', 'Bananas are purple elephants.');
const one = say('one', 'The quick brown fox jumps over the lazy dog.');
const two = say('two', 'Please remember to water the garden tomorrow morning.');
// The source: junk (trimmed away in the editor), 1 s quiet, sentence one, 2.5 s quiet, sentence two, 0.5 s quiet.
const J = dur(junk), ONE = dur(one), TWO = dur(two);
const srcAt = { one: J + 1, two: J + 1 + ONE + 2.5 };
const talk = path.join(fx, 'talk.mp4');
ff(['-i', junk, '-i', one, '-i', two, '-f', 'lavfi', '-t', '8', '-i', 'color=c=gray:s=320x180:r=15', '-filter_complex',
  `[0]apad=pad_dur=1[a];[1]apad=pad_dur=2.5[b];[2]apad=pad_dur=0.5[c];[a][b][c]concat=n=3:v=0:a=1[s];[3]tpad=stop_mode=clone:stop_duration=${Math.ceil(J + ONE + TWO)}[v]`,
  '-map', '[v]', '-map', '[s]', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', talk]);
const still = path.join(fx, 'still.png');
ff(['-f', 'lavfi', '-i', 'color=c=navy:s=320x180', '-frames:v', '1', still]);
const long = path.join(fx, 'long.wav');
ff(['-stream_loop', '-1', '-i', one, '-t', '150', long]);
const tone = path.join(fx, 'tone.wav');
ff(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', tone]);
const quiet = path.join(fx, 'quiet.wav');
ff(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '4', quiet]);

/* ================================================================ server */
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
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml', '.png': 'image/png' };
const hits = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, base);
  const headers = {};
  for (const r of rules) if (r.re.test(url.pathname)) Object.assign(headers, r.headers);
  const model = url.pathname.startsWith('/__models/');
  if (model) hits.push(url.pathname);
  const root = model ? modelSrc : site;
  let file = path.join(root, decodeURIComponent(model ? url.pathname.slice(10) : url.pathname));
  if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, headers); res.end('not found'); return; }
  res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r, j) => { server.once('error', j); server.listen(port, r); });

/* ================================================================ browser */
const b = await launch();
const p = await b.page({ width: 1440, height: 900, theme: 'dark' });
await b.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, p.sessionId);
await b.send('Network.enable', {}, p.sessionId);
await p.go(`${base}#/t/video-editor`, 1500);
const E = (expr) => p.ev(`(()=>{const app=window.__oxiVideoApp,V=window.OXI_VIDEO; return (${expr}) })()`);
const EA = (expr) => p.ev(`(async()=>{const app=window.__oxiVideoApp,V=window.OXI_VIDEO; return (${expr}) })()`);
const waitFor = async (expr, ms = 20000, label = expr) => {
  const t0 = Date.now();
  for (;;) {
    let v = null;
    try { v = await E(expr); } catch { /* page busy */ }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${label} | dialog: ${await E(`(document.querySelector('.ed-video-captions')||{}).innerText||''`)}`);
    await p.sleep(100);
  }
};
/** A real press in the middle of the visible element (not element.click()). */
async function press(sel, text = '') {
  const pt = await waitFor(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find((x)=>x.getClientRects().length && !x.disabled && getComputedStyle(x).visibility!=='hidden' && (!${JSON.stringify(text)} || x.textContent.includes(${JSON.stringify(text)})));
    if(!e) return null; if (document.documentElement.classList.contains('theme-fading')) return null; e.scrollIntoView({block:'nearest'}); const r=e.getBoundingClientRect(); const x=r.left+r.width/2,y=r.top+r.height/2; const top=document.elementFromPoint(x,y);
    return (top && (e===top||e.contains(top))) ? {x,y} : null })()`, 20000, `a visible, uncovered ${sel} ${text}`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, ...pt, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, p.sessionId);
  await p.sleep(120);
}
async function addFiles(...files) {
  const { result } = await b.send('Runtime.evaluate', { expression: `document.querySelector('.ed-video input[type=file]')` }, p.sessionId);
  await b.send('DOM.setFileInputFiles', { files, objectId: result.objectId }, p.sessionId);
}
const captions = () => E(`app.project.clips.filter((c)=>c.caption).sort((a,b)=>a.start-b.start).map((c)=>({a:c.start,b:V.clipEnd(c),text:c.text.content}))`);
const projectJson = () => E(`JSON.stringify(app.project)`);
const dialogText = () => E(`(document.querySelector('.ed-video-captions')||{}).innerText||''`);
const isOpen = () => E(`!!document.querySelector('.ed-video-captions[open]')`);
const workers = async () => (await b.send('Target.getTargets', {})).targetInfos.filter((t) => t.type === 'worker' && t.title === 'oxi-ml').length;
const openPanel = async () => { if (!(await E(`!!document.querySelector('.ed-video-autocap')?.getClientRects().length`))) await press('.ed-video-tab', 'Text'); };
const openDialog = async () => { await openPanel(); await press('.ed-video-autocap'); await waitFor(`!!document.querySelector('.ed-video-captions[open]')`); };
const escape = () => p.key('Escape', { code: 27, codeName: 'Escape' });
const closeDialog = async () => { if (await isOpen()) { await escape(); await waitFor(`!document.querySelector('.ed-video-captions')`); } };
const idle = () => waitFor(`!document.querySelector('.ed-video-captions [data-capcancel]') || !(app.captioning && app.captioning())`, 180000, 'the run to end');
const errorCode = () => waitFor(`(()=>{const m=document.querySelector('.ed-video-capmsg'); return m && !m.hidden ? m.querySelector('code')?.textContent || m.textContent : null})()`, 120000, 'an error message');
const newProject = () => EA(`(await app.newProject(true), true)`);
const import1 = async (file, ready = `app.project.media.length && app.project.media.every((m)=>{const r=app.rt.get(m.id); return r && r.status==='ready' && (m.kind!=='video' || r.audioDone)}) && app.project.clips.length`) => { await addFiles(file); await waitFor(ready, 30000); };

let shotN = 0;
async function shot(name) {
  if (!shots) return;
  shotN++;
  for (const [w, h, mob, theme, tag] of [[1440, 900, false, 'light', 'desk-light'], [1440, 900, false, 'dark', 'desk-dark'], [390, 844, true, 'light', 'phone-light'], [390, 844, true, 'dark', 'phone-dark']]) {
    await p.setSize(w, h, mob);
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, p.sessionId);
    await p.sleep(900); // the theme cross-fade covers the page while it runs
    await p.shot(path.join(shots, `${String(shotN).padStart(2, '0')}-${name}-${tag}.png`), false);
    const bad = await E(`(()=>{const d=document.querySelector('.ed-video-captions[open]'); if(!d) return ''; const r=d.getBoundingClientRect(); const over=[...d.querySelectorAll('*')].filter((e)=>{if(e.closest('.ed-video-meter')) return false; const x=e.getBoundingClientRect(); return x.width && (x.right>r.right+1||x.left<r.left-1)}).map((e)=>e.className); return (r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight||over.length) ? JSON.stringify([r.left,r.top,r.right,r.bottom,over.slice(0,4)]) : ''})()`);
    if (await isOpen()) check(!bad, `${name} ${tag}: the dialog fits the screen and nothing sticks out`, bad);
  }
  await p.setSize(1440, 900, false);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, p.sessionId);
  await p.sleep(900);
}

try {
  await waitFor(`!!app && !!V.captions`, 30000);
  // A clean profile: no model yet. Its files come from this server, so nothing leaves the machine.
  await p.ev(`(async()=>{const B=window.OXI_WASM_BRIDGE; for (const f of B.MODELS['whisper-tiny'].files) { f.url = location.origin + '/__models/' + f.path; await B.modelStore.remove(f.path); await B.modelStore.removePart(f.path); }})()`);

  /* ---------- what the captions listen to: the timeline as it is heard (no model needed) */
  const burst = path.join(fx, 'burst.wav');
  ff(['-f', 'lavfi', '-i', "aevalsrc='if(between(t,2,3),0.5*sin(2*PI*440*t),0)':s=48000:d=8", burst]);
  await waitFor(`!!V.captions`);
  await import1(burst);
  /** Where the 16 kHz mix that is sent to the model has sound: [[from, to], …] in seconds. */
  const heard = () => EA(`(await app.player.prepareAudio(0, app.duration()), await (async()=>{ const pcm = await V.captions.renderSpeech({ project: app.project, audioOf: (id) => app.rt.get(id)?.audio, bufferFor: (c) => app.player.exportBuffer(c) }, 0, app.duration()); const out = []; for (let i = 0; i < pcm.length; i += 160) { let m = 0; for (let k = i; k < i + 160 && k < pcm.length; k++) m = Math.max(m, Math.abs(pcm[k])); if (m > 1000) { const t = i / 16000; if (out.length && t - out.at(-1)[1] < 0.05) out.at(-1)[1] = t + 0.01; else out.push([t, t + 0.01]); } } return out.map((x) => x.map((v) => Math.round(v * 10) / 10)); })())`);
  const is = async (want, name) => { const got = await heard(); check(JSON.stringify(got) === JSON.stringify(want), name, JSON.stringify(got)); };
  await is([[2, 3]], 'the mix: a tone at 2–3 s is heard at 2–3 s');
  await E(`app.edit((pr)=>{ pr.clips[0].start = 3; })`);
  await is([[5, 6]], 'the mix: a clip moved 3 s later is heard 3 s later');
  await E(`app.edit((pr)=>{ const c = pr.clips[0]; c.start = 0; c.speed = 2; })`);
  await is([[1, 1.5]], 'the mix: at 2× speed it is heard at 1–1.5 s');
  await E(`app.edit((pr)=>{ const c = pr.clips[0]; c.speed = 1; c.in = 1; })`);
  await is([[1, 2]], 'the mix: with its first second trimmed it is heard at 1–2 s');
  await E(`app.edit((pr)=>{ const c = pr.clips[0]; c.in = 0; c.out = 2.5; pr.clips.push({ ...JSON.parse(JSON.stringify(c)), id: V.uid('c'), in: 2.5, out: 8, start: 4, muted: false }); })`);
  await is([[2, 2.5], [4, 4.5]], 'the mix: split in two and pulled apart, each half is heard where it sits');
  await E(`app.edit((pr)=>{ pr.clips[1].muted = true; })`);
  await is([[2, 2.5]], 'the mix: a muted clip is not heard');
  await E(`app.edit((pr)=>{ pr.clips[0].volume = 0; })`);
  await is([], 'the mix: a clip at volume 0 is not heard');
  await newProject();

  /* ---------- the model is missing: the card, and nothing on the network before a press */
  await openDialog();
  await waitFor(`!!document.querySelector('.ed-video-captions .xw-model')`);
  const card = await E(`document.querySelector('.ed-video-captions .xw-model').textContent`);
  check(/Size.*MB/.test(card) && /Licence.*(MIT|Apache)/.test(card) && /huggingface\.co/.test(card) && /Download model/.test(card), 'model missing: the card says size, licence and host', card.slice(0, 160));
  check(/names and unclear passages/.test(await dialogText()) && /times can be a little off/.test(await dialogText()), 'the dialog says to check names and that times are approximate');
  check(await E(`[...document.querySelectorAll('.ed-video-captions [data-capgo]')].every((x)=>x.disabled)`), 'model missing: Make captions is off');
  await shot('model-missing');
  const external = await p.ev(`performance.getEntriesByType('resource').map((e)=>e.name).filter((n)=>!n.startsWith(location.origin) && !n.startsWith('blob:'))`);
  check(!hits.length && !external.length, 'nothing was downloaded without a press', [...hits, ...external].join(' '));
  await press('.ed-video-captions .xw-model button', 'Download model');
  await waitFor(`!document.querySelector('.ed-video-captions [data-capgo]')?.disabled`, 180000, 'the model to install');
  check(hits.length >= 2 && await EA(`await window.OXI_WASM_BRIDGE.modelInstalled('whisper-tiny')`) && /model is on this device/.test(await dialogText()), 'one press downloads the model and turns Make captions on', hits.join(' '));
  await shot('ready');

  /* ---------- no sound */
  await press('.ed-video-captions [data-capgo]');
  check(await errorCode() === 'E-VIDEO-NO-SOUND' && !(await captions()).length, 'an empty project: “no sound”, nothing changed', await dialogText());
  await shot('error-no-sound');
  await escape();
  await waitFor(`!document.querySelector('.ed-video-captions')`);
  check(true, 'Esc closes the dialog');
  await import1(quiet);
  await openDialog();
  await press('.ed-video-captions [data-capgo]');
  check(await errorCode() === 'E-VIDEO-NO-SOUND', 'a silent recording: “no sound”', await dialogText());
  await closeDialog();
  await newProject();

  /* ---------- the real run: a picture first (offset), then the talking clip with its start trimmed away (trim) */
  await import1(still);
  await addFiles(talk);
  await waitFor(`app.project.media.length === 2 && app.project.media.every((m)=>app.rt.get(m.id)?.status==='ready') && app.project.clips.length`, 30000);
  await E(`(app.project.clips.some((c)=>c.type==='video') || app.addMediaClip(app.project.media.find((m)=>m.kind==='video'), 'main', null), 1)`);
  const IN = J + 0.5;
  await E(`app.edit((pr)=>{ const im=pr.clips.find((c)=>c.type==='image'); im.in=0; im.out=4; const v=pr.clips.find((c)=>c.type==='video'); v.in=${IN}; })`);
  const clipStart = await E(`app.project.clips.find((c)=>c.type==='video').start`);
  const truth = { one: clipStart + srcAt.one - IN, two: clipStart + srcAt.two - IN };
  check(Math.abs(clipStart - 4) < 0.01, 'fixture: the talking clip starts at 4 s, its first words cut off', `${clipStart}`);
  const before = await projectJson();
  await openDialog();
  const t0 = Date.now();
  await press('.ed-video-captions [data-capgo]');
  await waitFor(`!document.querySelector('.ed-video-captions')`, 180000, 'captions to appear');
  const took = (Date.now() - t0) / 1000;
  const got = await captions();
  const all = got.map((q) => q.text).join(' ').replace(/\n/g, ' ').toLowerCase();
  check(['quick', 'brown', 'fox', 'lazy', 'dog', 'water', 'garden', 'tomorrow'].every((w) => all.includes(w)), 'the words are found', JSON.stringify(got));
  check(!/banana|elephant/.test(all), 'trimmed-away speech is not captioned', all);
  const first = got[0], second = got.find((q) => /please|remember|water/i.test(q.text));
  check(first && Math.abs(first.a - truth.one) <= 1 && second && Math.abs(second.a - truth.two) <= 1, 'caption times match the timeline within 1 s',
    `said at ${truth.one.toFixed(2)} and ${truth.two.toFixed(2)}, captioned at ${first?.a.toFixed(2)} and ${second?.a.toFixed(2)} (run took ${took.toFixed(1)} s)`);
  const end = await E(`app.duration()`);
  check(got.every((q, i) => q.b <= end + 1e-6 && q.b - q.a >= 0.79 && (!i || q.a >= got[i - 1].b - 1e-6) && q.text.split('\n').length <= 2), 'captions: in order, 0.8 s or more, inside the project', JSON.stringify(got.map((q) => [q.a, q.b])));
  check(await E(`app.project.tracks.filter((t)=>t.captions).length === 1 && app.project.captions.burn !== false`), 'they are on the Captions track, set to burn into the export');
  check(await workers() === 0, 'the speech worker is gone after the run');

  /* ---------- the caption model: SRT, undo, redo */
  await openPanel();
  check(!/\bnull\b|undefined/.test(await E(`document.querySelector('.ed-video-panel-body').innerText`)), 'the Captions panel shows no stray “null”');
  await E(`(app.seek(${got[0].a + 0.5}), 1)`);
  await p.sleep(600);
  await shot('captions-in-preview');
  await E(`([...document.querySelectorAll('.ed-video-panel-body button')].find((x)=>x.textContent==='SRT').dataset.t='srt', 1)`);
  await press('[data-t="srt"]');
  const srt = await EA(`app.lastExport && await app.lastExport.blob.text()`);
  check(/-->/.test(srt) && /fox/i.test(srt) && /garden/i.test(srt), 'SRT export has the captions', String(srt).slice(0, 120).replace(/\n/g, ' '));
  await shot('panel-with-captions');
  await press('.ed-video [aria-label^="Undo"]');
  check(await projectJson() === before, 'one undo removes all of it');
  await press('.ed-video [aria-label^="Redo"]');
  check((await captions()).length === got.length, 'redo brings them back');

  /* ---------- the picture shows them in the export */
  const burnt = await EA(`(async()=>{ const probe = async (burn) => { const pr = JSON.parse(JSON.stringify(app.project)); pr.captions = { burn }; const c = new OffscreenCanvas(640, 360); const g = c.getContext('2d'); V.renderFrame(g, pr, ${got[0].a + 0.4}, 640, 360, () => null, { export: true }); const d = g.getImageData(0, 0, 640, 360).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i+1] > 180 && d[i+2] > 180) n++; return n; }; return [await probe(true), await probe(false)] })()`);
  check(burnt[0] > 300 && burnt[1] === 0, 'the export renderer draws them into the picture (and not with burn-in off)', `${burnt}`);

  /* ---------- captions exist: replace or add */
  await openDialog();
  await waitFor(`!document.querySelector('.ed-video-captions [data-capgo="add"]')?.disabled`);
  check(/already|This project has \d+ caption/.test(await dialogText()) && await E(`[...document.querySelectorAll('.ed-video-captions [data-capgo]')].map((x)=>x.dataset.capgo).join()`) === 'add,replace', 'with captions there it asks: replace or add');
  await shot('replace-or-add');
  await closeDialog();
  await E(`app.edit((pr)=>{ const cc=pr.clips.filter((c)=>c.caption).sort((a,b)=>a.start-b.start); cc[0].text.content='kept by hand'; pr.clips=pr.clips.filter((c)=>c!==cc.at(-1)); })`);
  await openDialog();
  await press('.ed-video-captions [data-capgo="add"]');
  await waitFor(`!document.querySelector('.ed-video-captions')`, 180000, 'add to finish');
  const added = await captions();
  check(added.some((q) => q.text === 'kept by hand') && added.length === got.length && /garden|tomorrow|morning/i.test(added.at(-1).text) && added.every((q, i) => !i || q.a >= added[i - 1].b - 1e-6),
    'add: the captions there stay, the missing one is filled in, nothing overlaps', JSON.stringify(added.map((q) => q.text)));
  await openDialog();
  await press('.ed-video-captions [data-capgo="replace"]');
  await waitFor(`!document.querySelector('.ed-video-captions')`, 180000, 'replace to finish');
  const rep = await captions();
  check(rep.length === got.length && !rep.some((q) => q.text === 'kept by hand'), 'replace: the old ones are gone', JSON.stringify(rep.map((q) => q.text)));

  /* ---------- only the selected clip */
  await E(`(app.select([app.project.clips.find((c)=>c.type==='video').id]), app.edit((pr)=>{ pr.clips = pr.clips.filter((c)=>!c.caption) }), 1)`);
  await openDialog();
  await E(`(()=>{const s=document.querySelector('.ed-video-captions [data-cap="source"]'); s.value='clip'; s.dispatchEvent(new Event('change')); return 1})()`);
  await press('.ed-video-captions [data-capgo]');
  await waitFor(`!document.querySelector('.ed-video-captions')`, 180000, 'the clip run');
  const clipOnly = await captions();
  check(clipOnly.length && Math.abs(clipOnly[0].a - truth.one) <= 1, 'selected clip only: times are still timeline times', JSON.stringify(clipOnly.map((q) => q.a)));

  /* ---------- cancel, during listening, and again by keyboard */
  await newProject();
  await import1(long);
  const untouched = await projectJson();
  await openDialog();
  check(!/Without music/.test(await E(`document.querySelector('.ed-video-captions [data-cap="source"]').textContent`)), '“Without music” is not offered when there is nothing else');
  await press('.ed-video-captions [data-capgo]');
  await waitFor(`/Listening to 2:30 of sound/.test(document.querySelector('.ed-video-capstage')?.textContent)`, 120000, 'listening');
  await p.sleep(3000);
  check(/0:0[3-9]|0:1/.test(await E(`document.querySelector('.ed-video-captime').textContent`)), 'while it listens: how much sound, and the time so far', await E(`document.querySelector('.ed-video-capline').textContent`));
  await escape();
  await p.sleep(200);
  check(await isOpen() && await workers() === 1, 'Esc does not throw a running job away');
  await shot('running');
  await press('.ed-video-captions [data-capcancel]');
  await waitFor(`!(app.captioning && app.captioning())`);
  await p.sleep(2500);
  check(await workers() === 0 && await projectJson() === untouched && await isOpen() && await E(`document.querySelector('.ed-video-capprog').hidden`), 'Cancel stops the engine and leaves the project as it was', `workers ${await workers()}`);

  /* ---------- another project takes its place during a run; then the editor is closed during one */
  await press('.ed-video-captions [data-capgo]');
  await waitFor(`/Listening|Loading/.test(document.querySelector('.ed-video-capstage')?.textContent)`, 120000, 'running');
  await newProject();
  await p.sleep(4000);
  check(!(await captions()).length && !(await isOpen()) && await workers() === 0, 'a new project during a run stops it: no captions in the new project');
  await import1(long);
  await openDialog();
  await press('.ed-video-captions [data-capgo]');
  await waitFor(`/Listening|Loading/.test(document.querySelector('.ed-video-capstage')?.textContent)`, 120000, 'running');
  await p.ev(`(window.__old = window.__oxiVideoApp, location.hash = '#/', 1)`);
  await waitFor(`!!document.querySelector('.ed-fr-dlg[open] [data-id=go]')`, 5000, 'the leave question');
  await p.ev(`(document.querySelector('.ed-fr-dlg[open] [data-id=go]').click(), 1)`);
  await p.sleep(4000);
  check(await p.ev(`!window.__oxiVideoApp && !window.__old.project.clips.some((c)=>c.caption) && !document.querySelector('.ed-video-captions')`) && await workers() === 0, 'closing the editor during a run stops it');
  await p.ev(`(location.hash = '#/t/video-editor', 1)`);
  await waitFor(`!!app && !!V.captions && app.project.media.length === 1 && app.rt.get(app.project.media[0].id)?.status === 'ready'`, 30000, 'the editor again');

  /* ---------- no speech, without music, the model card for base, keyboard only */
  await newProject();
  await import1(tone);
  await openDialog();
  await press('.ed-video-captions [data-capgo]');
  const code = await errorCode();
  check(code === 'E-VIDEO-NO-SPEECH' && !(await captions()).length, 'a plain tone: “no speech”, nothing added', `${code} ${JSON.stringify(await captions())}`);
  await shot('error-no-speech');
  await closeDialog();
  await import1(talk);
  await E(`app.addMediaClip(app.project.media.find((m)=>m.kind==='video'), 'main', null)`);
  await waitFor(`app.project.clips.some((c)=>c.type==='video')`);
  await openDialog();
  check(/Without music/.test(await E(`document.querySelector('.ed-video-captions [data-cap="source"]').textContent`)), '“Without music” is offered when there are audio tracks and other sound');
  const nBefore = hits.length;
  await E(`(()=>{const s=document.querySelector('.ed-video-captions [data-cap="model"]'); s.value='base'; s.dispatchEvent(new Event('change')); return 1})()`);
  await waitFor(`/Download model/.test(document.querySelector('.ed-video-captions .xw-model')?.textContent)`);
  check(hits.length === nBefore && await E(`document.querySelector('.ed-video-captions [data-capgo]').disabled`), 'choosing base shows its card and downloads nothing');
  await E(`(()=>{const s=document.querySelector('.ed-video-captions [data-cap="model"]'); s.value='tiny'; s.dispatchEvent(new Event('change')); return 1})()`);
  await closeDialog();
  await openPanel();
  await E(`(document.querySelector('.ed-video-autocap').focus(), 1)`);
  await p.key('Enter', { code: 13, codeName: 'Enter', text: '\r' });
  await waitFor(`!!document.querySelector('.ed-video-captions[open]') && !document.querySelector('.ed-video-captions [data-capgo]').disabled`);
  let focused = '';
  for (let i = 0; i < 12 && focused !== 'replace'; i++) { await p.key('Tab', { code: 9, codeName: 'Tab' }); focused = await E(`document.activeElement?.dataset?.capgo || ''`); }
  check(focused === 'replace', 'by keyboard: Enter opens it and Tab reaches Make captions');
  await closeDialog();

  /* ---------- phone: the Text sheet, the button, the dialog */
  await p.setSize(390, 844, true);
  await p.sleep(500);
  await press('.ed-video-pbtn', 'Text');
  await p.sleep(500);
  await press('.ed-video-autocap');
  await waitFor(`!!document.querySelector('.ed-video-captions[open]')`);
  check(true, 'on a phone the Text sheet opens it');
  await shot('phone-entry');
  await p.setSize(390, 844, true);
  await p.sleep(300);
  await press('.ed-video-captions [aria-label="Close"]');
  check(!(await isOpen()), 'the close button closes it');
  await press('.ed-video-pbtn', 'Text');
  await p.sleep(400);
  check(!/\bnull\b/.test(await E(`document.querySelector('.ed-video-panel-body').innerText`)), 'no stray “null” without captions either');
  if (shots) {
    await E(`(document.querySelector('.ed-video-autocap').scrollIntoView({block:'center'}), 1)`);
    await p.sleep(300);
    await p.shot(path.join(shots, 'phone-sheet-panel.png'), false);
  }
  const errs = p.errors.filter((x) => !/favicon/.test(x));
  check(!errs.length, 'no page errors', errs.slice(0, 3).join(' | ').slice(0, 400));
} catch (e) {
  check(false, 'the run finished', String(e.stack || e).slice(0, 900));
} finally {
  b.close();
  server.close();
  server.closeAllConnections();
}
done();
