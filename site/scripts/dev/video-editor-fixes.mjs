// Checks for the video editor gap fixes: pitch-true speed (preview + export), MP3 export, J/K/L shuttle with reverse sound,
// paste/shell file import, unplayable files, back button and Esc.
//   PORT=8108 node site/scripts/dev/video-editor-fixes.mjs [workDir]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { open, sleep, reporter, FX, ff, probeDur, pcm, peakHz, maxStep, rms, saveExport } from './video-editor-helpers.mjs';

const work = process.argv[2] || path.join(os.homedir(), '.cache/oxi-ed-work-video-fixes');
fs.mkdirSync(work, { recursive: true });
const R = reporter(); const { check } = R;
const near = (a, b, t) => Math.abs(a - b) <= t;
const b = await open({ shellCtx: false });
const clickText = (sel, text) => b.ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!e) return false; e.click(); return true; })()`);
async function clearAll() { await b.ev(`window.__oxiVideoApp.newProject(true)`); await sleep(300); }
async function importAndWait(...files) {
  await b.pick(...files);
  await b.waitFor(`app.project.media.length >= ${files.length} && app.project.media.every((m) => ['ready','error'].includes(app.rt.get(m.id)?.status)) && app.project.media.every((m) => m.kind === 'image' || app.rt.get(m.id)?.audio !== null)`, 20000, 'import');
  await b.waitFor(`app.project.media.every((m) => m.kind === 'image' || app.rt.get(m.id)?.audio)`, 20000, 'audio decoded');
  await sleep(300);
}
async function openExport() {
  await b.ev(`window.__oxiVideoApp.lastExport = null; window.__oxiVideoApp.openExport(); 1`);
  await b.waitFor(`!!document.querySelector('.ed-video-export .ed-video-summary')`, 15000, 'export dialog');
}
async function runExport(fmt, opts = {}) {
  await openExport();
  await clickText('.ed-video-export .sx-seg button', fmt); await sleep(150);
  if (opts.bitrate) { await clickText('.ed-video-export .sx-seg button', `${opts.bitrate} kbps`); await sleep(100); }
  if (opts.quality) { await clickText('.ed-video-export .sx-seg button', opts.quality); await sleep(100); }
  await clickText('.ed-video-export .btn--primary', 'Export');
  const t0 = Date.now();
  for (;;) {
    if (await b.E(`!!app.lastExport`)) break;
    const err = await b.ev(`document.querySelector('.ed-video-exstatus .ed-video-err')?.innerText || ''`);
    if (err) throw new Error(err);
    if (Date.now() - t0 > 120000) throw new Error('export timed out');
    await sleep(150);
  }
  const file = path.join(work, `out-${Date.now()}.${opts.ext}`);
  await saveExport(b, file);
  await b.ev(`document.querySelector('.ed-video-export')?.close(); 1`);
  return file;
}
const clipInfo = () => b.E(`JSON.stringify(app.project.clips.filter((c) => c.type === 'video' || c.type === 'audio').map((c) => ({ id: c.id, speed: c.speed, in: c.in, out: c.out, dur: V.clipDur(c) })))`).then(JSON.parse);
const setSpeed = (v, keep) => b.E(`app.edit((p) => { for (const c of p.clips) if (c.type === 'video' || c.type === 'audio') { c.speed = ${v}; ${keep === undefined ? '' : `c.keepPitch = ${keep};`} } }), 1`);
const stretchedData = (id) => b.EA(`(() => { const c = app.project.clips.find((x) => x.id === ${JSON.stringify(id)}); const ab = app.player.cache.get(app.player.stretched(c)); if (!ab) return null; const d = ab.getChannelData(0); const u = new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return { sr: ab.sampleRate, length: ab.length, b64: btoa(s) }; })()`);
const f32 = (b64) => { const buf = Buffer.from(b64, 'base64'); return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4); };

try {
  /* ================= 1. pitch-true speed in the preview */
  await importAndWait('a.mp4');
  let [clip] = await clipInfo();
  check(!!clip, 'a.mp4 is on the timeline', `clip dur=${clip && clip.dur.toFixed(3)}`);
  const srcLen = await b.EA(`(() => { const c = app.project.clips[0]; const a = app.rt.get(c.media).audio; const sr = a.sampleRate; const f0 = Math.max(0, Math.floor(c.in * sr)), f1 = Math.min(a.length, Math.ceil(c.out * sr)); return { n: f1 - f0, sr }; })()`);
  for (const sp of [1.5, 0.75]) {
    await setSpeed(sp);
    const early = await b.E(`JSON.stringify(app.player.bufferFor(app.project.clips[0]))`);
    check(early === 'null', `${sp}×: the preview stays silent until the pitch-true buffer is ready (no wrong-pitch audio)`, `bufferFor right after the edit = ${early}`);
    const sawChip = await b.E(`!document.querySelector('.ed-video-prep').hidden`).catch(() => false);
    await b.waitFor(`!!app.player.cache.get(app.player.stretched(app.project.clips[0]))`, 15000, 'stretch');
    const d = await stretchedData(clip.id);
    const x = f32(d.b64);
    const want = Math.round(srcLen.n / sp);
    check(d.length === want, `${sp}×: stretched length is exactly input/speed`, `frames=${d.length} want=${want}`);
    const f = peakHz(x, d.sr, Math.floor(d.sr * 0.3), Math.floor(d.sr * 1.3));
    check(near(f, 440, 2), `${sp}×: preview buffer pitch is 440 ± 2 Hz`, `peak=${f.toFixed(2)} Hz`);
    const ms = maxStep(x, Math.floor(d.sr * 0.1), x.length - 1000), ideal = 2 * Math.PI * 440 / d.sr * 0.125;
    check(ms < ideal * 1.6, `${sp}×: no clicks (largest sample step ≈ the sine's own)`, `max step=${ms.toFixed(5)} ideal=${ideal.toFixed(5)}`);
    const got = await b.E(`JSON.stringify(app.player.bufferFor(app.project.clips[0]) && { off: app.player.bufferFor(app.project.clips[0]).offset0, rate: app.player.bufferFor(app.project.clips[0]).rate || 1 })`);
    check(JSON.parse(got).rate === 1 && JSON.parse(got).off === 0, `${sp}×: the player then schedules the stretched buffer at 1× (not a resampled one)`, got);
    void sawChip;
  }

  /* prep chip is real */
  await setSpeed(1.25);
  const chip = await b.waitFor(`!document.querySelector('.ed-video-prep').hidden || !!app.player.cache.get(app.player.stretched(app.project.clips[0]))`, 8000, 'chip or done');
  check(chip, 'a "Preparing speed change" chip shows while a stretch runs (or it finished instantly)');
  await b.waitFor(`document.querySelector('.ed-video-prep').hidden`, 15000, 'chip hidden');

  /* Keep pitch toggle in the inspector */
  await b.E(`app.select([app.project.clips[0].id]), 1`); await sleep(300);
  const hasToggle = await b.E(`[...document.querySelectorAll('.ed-video-right .ed-video-check')].some((l) => l.textContent.trim() === 'Keep pitch' && l.querySelector('input').checked)`);
  check(hasToggle, 'inspector has a "Keep pitch" toggle, on by default');
  await b.E(`[...document.querySelectorAll('.ed-video-right .ed-video-check')].find((l) => l.textContent.trim() === 'Keep pitch').querySelector('input').click(), 1`); await sleep(300);
  const kp = await b.E(`app.project.clips[0].keepPitch`);
  const tape = await b.E(`JSON.stringify((() => { const g = app.player.bufferFor(app.project.clips[0]); return g && { rate: g.rate, ts: g.timeScale }; })())`);
  check(kp === false && JSON.parse(tape).rate === 1.25, 'Keep pitch off: the clip is played tape-style (rate = speed)', tape);

  /* ================= 2. export keeps the pitch and the length (MP4) */
  for (const [sp, name] of [[1.5, 'fast'], [0.75, 'slow']]) {
    await setSpeed(sp, true);
    const file = await runExport('MP4', { ext: 'mp4' });
    const dur = probeDur(file);
    const want = 4 / sp;
    check(near(dur, want, 1 / 30 + 0.03), `MP4 at ${sp}×: duration = 4 s / speed (ffprobe)`, `${dur.toFixed(3)} s, want ${want.toFixed(3)}`);
    const x = pcm(file, { sr: 48000 });
    const f = peakHz(x, 48000, 48000 * 0.4, 48000 * Math.min(1.4, want - 0.3));
    check(near(f, 440, 2.5), `MP4 at ${sp}×: exported audio pitch is 440 ± 2.5 Hz (FFT)`, `peak=${f.toFixed(2)} Hz`);
    const vframes = Number(ff(['-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]));
    check(near(vframes, want * 30, 3), `MP4 at ${sp}×: video frame count matches (${name})`, `${vframes} frames`);
  }
  await setSpeed(1.5, false);
  {
    const file = await runExport('MP4', { ext: 'mp4' });
    const x = pcm(file, { sr: 48000 });
    const f = peakHz(x, 48000, 48000 * 0.4, 48000 * 1.8);
    check(near(f, 660, 4), 'Keep pitch off at 1.5×: the export plays tape-style (440 → 660 Hz)', `peak=${f.toFixed(1)} Hz`);
  }
  await setSpeed(1, true);

  /* ================= 3. MP3 export */
  await openExport();
  const hasMp3Btn = await b.E(`[...document.querySelectorAll('.ed-video-export .sx-seg button')].some((x) => x.textContent.startsWith('MP3'))`);
  const noteShown = await b.E(`!!document.querySelector('.ed-video-mp3note')`);
  check(hasMp3Btn && !noteShown, 'the manifest lists MP3: the MP3 button shows and the "no MP3 encoder" notice is gone');
  await b.ev(`document.querySelector('.ed-video-export')?.close(); 1`);
  for (const kbps of [128, 192, 256, 320]) {
    const file = await runExport('MP3 (sound only)', { bitrate: kbps, ext: 'mp3' });
    const codec = ff(['-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'csv=p=0', file]);
    const dur = probeDur(file);
    const br = Number(ff(['-show_entries', 'format=bit_rate', '-of', 'csv=p=0', file])) / 1000;
    check(codec.startsWith('mp3') && near(dur, 4, 0.12) && near(br, kbps, kbps * 0.12), `MP3 ${kbps} kbps decodes: codec/rate/channels ${codec}, ${dur.toFixed(2)} s, ${br.toFixed(0)} kbps`);
    if (kbps === 192) { const f = peakHz(pcm(file), 48000, 48000 * 0.5, 48000 * 3); check(near(f, 440, 2.5), 'MP3 audio is the 440 Hz tone', `peak=${f.toFixed(1)} Hz`); }
  }
  // Without an MP3 encoder in the manifest: no MP3 button, the notice is back.
  await b.ev(`window.__oxiMan = window.OXI_WASM_BRIDGE.loadManifest; window.OXI_WASM_BRIDGE.loadManifest = async () => ({ modules: [{ name: 'audio', writes: ['wav', 'flac'], tools: ['audio.encode.flac'] }] }); 1`);
  await openExport();
  const noBtn = await b.E(`![...document.querySelectorAll('.ed-video-export .sx-seg button')].some((x) => x.textContent.startsWith('MP3'))`);
  const noteBack = await b.E(`!!document.querySelector('.ed-video-mp3note')`);
  check(noBtn && noteBack, 'no MP3 in the manifest: the MP3 button is hidden and the notice is shown');
  await b.ev(`document.querySelector('.ed-video-export')?.close(); window.OXI_WASM_BRIDGE.loadManifest = window.__oxiMan; 1`);

  /* ================= 4. J K L shuttle */
  await clearAll();
  await importAndWait('long.mp4');
  await b.E(`app.seek(12), 1`); await sleep(500);
  const adv = async (ms) => { const t0 = await b.E(`app.t`); const w0 = Date.now(); await sleep(ms); const t1 = await b.E(`app.t`); return (t1 - t0) / ((Date.now() - w0) / 1000); };
  await b.key('l'); await sleep(250);
  let r1 = await adv(700);
  check(await b.E(`app.rate === 1 && app.playing`) && near(r1, 1, 0.25), 'L: plays forward at 1×', `${r1.toFixed(2)} s/s`);
  await b.key('l'); await sleep(250);
  let r2 = await adv(700);
  check(await b.E(`app.rate`) === 2 && near(r2, 2, 0.45), 'L again: 2×', `${r2.toFixed(2)} s/s`);
  await b.key('l'); await sleep(250);
  let r4 = await adv(700);
  check(await b.E(`app.rate`) === 4 && near(r4, 4, 0.9), 'L a third time: 4×', `${r4.toFixed(2)} s/s`);
  await b.key('l'); await sleep(250);
  check(await b.E(`app.rate`) === 4, 'L at 4× stays at 4×');
  await b.waitFor(`app.player.shuttleInfo() && app.player.shuttleInfo().rate === 4`, 8000, 'forward shuttle sound');
  check(true, 'forward 4× has sound (a pre-rendered mix plays at 4×)');
  await b.key('k'); await sleep(200);
  check(await b.E(`!app.playing`), 'K: pauses');
  await b.E(`app.seek(20), 1`); await sleep(500);
  await b.key('j'); await sleep(300);
  await b.waitFor(`app.player.shuttleInfo() && app.player.shuttleInfo().rate === -1`, 8000, 'reverse sound');
  let rr1 = await adv(900);
  check(await b.E(`app.rate`) === -1 && near(rr1, -1, 0.25), 'J: reverse at 1×, the playhead moves back in real time', `${rr1.toFixed(2)} s/s`);
  // reverse sound = the same mix, reversed (compare with a forward render of the same window)
  const cmp = await b.EA(`(async () => {
    const si = app.player.shuttleInfo();
    const env = { project: app.project, audioOf: (id) => app.rt.get(id)?.audio, bufferFor: (c) => app.player.exportBuffer(c) };
    const fwd = await V.renderMix(env, si.a, si.b, 48000);
    const rev = si.buffer.getChannelData(0), f = fwd.getChannelData(0);
    let dot = 0, na = 0, nb = 0; const n = Math.min(rev.length, f.length);
    for (let i = 0; i < n; i += 7) { const a = rev[i], c = f[n - 1 - i]; dot += a * c; na += a * a; nb += c * c; }
    return { corr: dot / Math.sqrt(na * nb + 1e-12), n, rate: si.rate, rms: Math.sqrt(na / (n / 7)) };
  })()`);
  check(cmp.corr > 0.99 && cmp.rms > 0.02, 'reverse sound is the forward mix reversed (correlation > 0.99) and audible', `corr=${cmp.corr.toFixed(4)} rms=${cmp.rms.toFixed(3)}`);
  await b.key('j'); await sleep(250);
  const rr2 = await adv(700);
  check(await b.E(`app.rate`) === -2 && near(rr2, -2, 0.5), 'J again: reverse 2×', `${rr2.toFixed(2)} s/s`);
  await b.key('k'); await sleep(300);
  // frames while reversing: coalesced seeks, no stall
  await b.E(`app.seek(25), 1`); await sleep(600);
  await b.key('j'); await sleep(150);
  const frames = await b.EA(`new Promise((res) => {
    // Reverse play draws decoded frames on the preview canvas (the <video> stays paused), so count distinct pictures there.
    const cv = document.querySelector('.ed-video-canvas'), sm = document.createElement('canvas'); sm.width = 64; sm.height = 36; const g = sm.getContext('2d', { willReadFrequently: true });
    const seen = new Set(); const ts = []; const t0 = performance.now(); let lastT = app.t, monotone = true;
    const sig = () => { g.drawImage(cv, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let a = 0, b2 = 0; for (let i = 0; i < d.length; i += 4) { a = (a + d[i] * 3 + d[i + 1] * 5 + d[i + 2] * 7) % 1000000007; b2 = (b2 * 31 + d[i + 1]) % 1000000007; } return a + ':' + b2; };
    (function f() { seen.add(sig()); if (app.t > lastT + 1e-6) monotone = false; lastT = app.t; ts.push(performance.now()); if (performance.now() - t0 < 1500) requestAnimationFrame(f); else res({ distinct: seen.size, monotone, end: app.t, n: ts.length }); })();
  })`);
  await b.key('k'); await sleep(200);
  const want = frames.end;
  check(frames.distinct >= 15 && frames.monotone, 'reverse play steps through frames smoothly (>= 10 distinct frames per second, time only moves back)', `distinct preview pictures=${frames.distinct} in 1.5 s, monotone=${frames.monotone}`);
  await sleep(500);
  const vend = await b.E(`(() => { const v = app.player.elFor(app.project.clips.find((c) => c.type === 'video')); return v ? v.currentTime : -1; })()`);
  check(near(vend, await b.E(`app.t`), 0.25), 'after reverse the shown frame matches the playhead', `video=${vend.toFixed(2)} playhead=${(await b.E('app.t')).toFixed(2)}`);
  void want;
  // K + L / K + J step one frame
  await b.E(`app.seek(10), 1`); await sleep(300);
  const t0 = await b.E(`app.t`);
  await b.keyDown('k'); await b.key('l'); await sleep(150); await b.key('l'); await sleep(150);
  const t1 = await b.E(`app.t`);
  await b.key('j'); await sleep(150);
  const t2 = await b.E(`app.t`);
  await b.keyUp('k'); await sleep(150);
  check(near(t1 - t0, 2 / 25 * 1, 0.002) || near(t1 - t0, 2 / 30, 0.002), 'K held + L twice: two single frame steps forward, still paused', `+${(t1 - t0).toFixed(4)} s playing=${await b.E('app.playing')}`);
  check(near(t1 - t2, 1 / 30, 0.002) || near(t1 - t2, 1 / 25, 0.002), 'K held + J: one frame back', `${(t1 - t2).toFixed(4)} s`);
  check(await b.E(`!app.playing`), 'frame stepping leaves playback paused');
  const overlayText = await b.E(`[...document.querySelectorAll('.ed-video-kbd dt, .ed-video-kbd dd, .ed-video-kbd p')].map((x) => x.textContent).join(' | ')`);
  check(/Press J or L again for 2× and 4×/.test(overlayText) && /pre-rendered backwards mix/.test(overlayText), 'the shortcut overlay explains J/K/L and the reverse sound');

  /* ================= 5. import: paste, shell hand-over, unplayable */
  await clearAll();
  const pasted = await b.EA(`(async () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.id = '__pasteSrc'; document.body.append(inp); return true; })()`);
  void pasted;
  const { root } = await b.send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__pasteSrc' });
  await b.send('DOM.setFileInputFiles', { nodeId, files: [path.join(FX, 'a.mp4')] });
  await b.ev(`(() => { const f = document.getElementById('__pasteSrc').files[0]; const dt = new DataTransfer(); dt.items.add(f); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); document.body.dispatchEvent(ev); window.__pasteDefault = ev.defaultPrevented; return 1; })()`);
  await b.waitFor(`app.project.media.length === 1 && app.rt.get(app.project.media[0].id)?.status === 'ready'`, 15000, 'pasted file');
  check(await b.ev('window.__pasteDefault') && (await b.E(`app.project.media[0].name`)) === 'a.mp4' && (await b.E(`app.project.clips.length`)) === 1, 'pasting a video file (ClipboardEvent) imports it into the project', await b.E(`app.project.media[0].name`));
  await clearAll();
  await b.pick('opus-only.webm');
  await b.waitFor(`app.project.media.length === 1 && app.rt.get(app.project.media[0].id)?.status === 'ready'`, 15000, 'opus-only');
  check(await b.E(`app.project.media[0].kind === 'audio' && app.project.media[0].hasAudio && app.project.clips.length === 1 && app.project.clips[0].type === 'audio'`), 'an Opus-only .webm is added as audio (not "cannot play")', JSON.stringify(await b.ev('window.__toasts.slice(-1)')));
  await clearAll();
  for (const f of ['corrupt.mp4', 'notmedia.mp4']) {
    await b.pick(f);
    await b.waitFor(`app.project.media.length === 1 && ['ready','error'].includes(app.rt.get(app.project.media[0].id)?.status)`, 15000, f);
    const e = await b.E(`app.rt.get(app.project.media[0].id).error`);
    check(/could not be read/.test(e) && /damaged|not really a video/.test(e) && /MP4 \(H\.264\)/.test(e), `${f}: a clear message that names the file, the cause and what to do`, e);
    check(await b.E(`app.project.clips.length === 0`), `${f}: nothing is added to the timeline`);
    await clearAll();
  }
  // The browser cannot play an MKV/MOV: the engine rewrites it to MP4 by itself.
  await b.ev(`(() => { window.__bad = new Set(); const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (o) => { const u = orig(o); if (o instanceof File && /^a\\.(mkv|mov)$/.test(o.name)) window.__bad.add(u); return u; }; const d = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth'); Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get() { return window.__bad.has(this.src) ? 0 : d.get.call(this); }, configurable: true }); return 1; })()`);
  for (const f of ['a.mkv', 'a.mov']) {
    await b.pick(f);
    await b.waitFor(`app.project.media.length === 1 && ['ready','error'].includes(app.rt.get(app.project.media[0].id)?.status)`, 30000, f);
    check(await b.E(`app.rt.get(app.project.media[0].id).status === 'ready' && app.project.media[0].converted === 'mp4' && app.project.media[0].width === 320 && app.project.clips.length === 1`), `${f}: when the browser cannot play it, the engine repacks it to MP4 automatically and it lands on the timeline`, JSON.stringify(await b.E(`({ conv: app.project.media[0].converted, dur: app.project.media[0].duration })`)));
    await clearAll();
  }
  /* ================= 6. back button and Esc */
  await importAndWait('a.mp4');
  await b.ev(`window.__esc = []; window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.__esc.push(e.defaultPrevented); }); 1`);
  await b.E(`app.select([app.project.clips[0].id]), 1`);
  await b.key('Escape'); await sleep(100);
  await b.key('Escape'); await sleep(100);
  const esc = await b.ev('window.__esc');
  check(esc[0] === true && esc[1] === false, 'Esc: first press deselects (handled), the next one with nothing to dismiss is left to the shell', JSON.stringify(esc));
  await b.ev(`window.__esc = []; 1`);
  await b.E(`app.openShortcuts(), 1`); await sleep(200);
  await b.key('Escape'); await sleep(150);
  check((await b.ev('window.__esc'))[0] === true && !(await b.E(`!!document.querySelector('.ed-video-dialog[open]')`)), 'Esc closes the shortcuts dialog and is marked handled');
  // New asks in an in-page dialog (not window.confirm): Esc keeps the project, "Start new project" clears it.
  const clips0 = await b.E(`app.project.clips.length`);
  await b.E(`app.newProject(), 1`); await sleep(200);
  const asked = await b.E(`(() => { const d = document.querySelector('.ed-video-confirm[open]'); return d ? d.textContent : null; })()`);
  check(clips0 > 0 && /Start a new project\?/.test(asked || ''), 'New with clips asks in an in-page dialog', asked);
  await b.key('Escape'); await sleep(200);
  check(!(await b.E(`!!document.querySelector('.ed-video-confirm')`)) && (await b.E(`app.project.clips.length`)) === clips0, 'Esc on that dialog keeps the project');
  await b.E(`app.newProject(), 1`); await sleep(200);
  await clickText('.ed-video-confirm button', 'Start new project'); await sleep(400);
  check((await b.E(`app.project.clips.length`)) === 0 && !(await b.E(`!!document.querySelector('.ed-video-confirm')`)), '"Start new project" clears it');
  // an empty project shows the editor's title instead of the name (editors/frame.js), so give it something first
  await b.E(`app.addText(), 1`); await sleep(200);
  await b.E(`document.querySelector('.ed-video-name').focus(), 1`);
  await b.ev(`window.__esc = []; 1`); await b.key('Escape'); await sleep(100);
  check((await b.ev('window.__esc'))[0] === true, 'Esc in the project-name field is handled (blurs the field)');
  await b.E(`document.querySelector('.ed-video-back')?.click(), 1`); await sleep(100);
  check(await b.ev('window.__closed') === 1, '"← Tools" back button calls ctx.close()');
  const errs = b.errors.filter((e) => !/favicon|Failed to load resource/.test(e));
  check(errs.length === 0, 'no console errors', errs.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'script error', String((e && e.stack) || e));
} finally { b.close(); }
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
