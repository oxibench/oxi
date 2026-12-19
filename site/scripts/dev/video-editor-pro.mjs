// The video editor's pro features, driven through the UI and checked in the exported files:
// keyframes (position, scale, opacity, volume, easing), chroma key, colour (temperature, tint, looks),
// captions (SRT/VTT in and out, burn-in), speed ramps, reverse, freeze frame, voice-over recording
// (fake microphone) with ducking, export frame rate / aspect / fit-fill / cancel, hostile files,
// undo and redo, and the phone layout.
//   node site/scripts/dev/video-editor-pro.mjs [workDir]          (server on PORT, default 8103)
// Fixtures are made with ffmpeg in a throwaway folder. Exit code 1 if a check fails.
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { open, sleep, reporter, ff, probeDur, pcm, rms, saveExport } from './video-editor-helpers.mjs';
import { scratchDir, workDir } from './editors-fixtures.mjs';

process.env.BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8103}/`;
const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',')) : null;
const run = (name) => !only || only.has(name);
const work = workDir(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null, 'video-pro');
const fx = scratchDir('video-pro-fx');
const R = reporter(); const { check } = R;
const near = (a, b, t) => Math.abs(a - b) <= t;
const T0 = Date.now();

/* ---------------- fixtures */
const ffm = (args, out) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, path.join(fx, out)], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`fixture ${out}: ${r.stderr}`); return path.join(fx, out); };
const sine = (f, d) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=48000`];
const F = {
  // Brightness grows with time (0 → 240 over 4 s): reverse, freeze and ramps show in the level.
  ramp: ffm(['-f', 'lavfi', '-i', 'color=c=black:s=160x120:d=4:r=25', ...sine(440, 4), '-vf', "geq=r='min(255,T*60)':g='min(255,T*60)':b='min(255,T*60)'", '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'ramp.mp4'),
  green: ffm(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=320x240:d=3:r=25', '-vf', 'drawbox=x=110:y=70:w=100:h=100:color=red:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'green.mp4'),
  blue: ffm(['-f', 'lavfi', '-i', 'color=c=0x2040e0:s=320x240:d=3:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'blue.mp4'),
  gray: ffm(['-f', 'lavfi', '-i', 'color=c=0x808080:s=320x240:d=2:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'gray.mp4'),
  bars: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'bars.mp4'),
  dot: ffm(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1'], 'dot.png'),
  music: ffm([...sine(330, 8), '-af', 'volume=2'], 'music.wav'),
  tone: ffm([...sine(440, 4), '-af', 'volume=4'], 'tone.wav'),
  long: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=20:size=640x360:rate=30', ...sine(440, 20), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'long.mp4'),
  prores: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=1:size=160x120:rate=25', '-c:v', 'prores', '-pix_fmt', 'yuv422p10le'], 'prores.mov'),
  wide: ffm(['-f', 'lavfi', '-i', 'color=c=red:s=17000x64', '-frames:v', '1'], 'wide.png'),
};
F.srt = path.join(fx, 'subs.srt');
fs.writeFileSync(F.srt, '1\n00:00:00,500 --> 00:00:01,800\nHello <b>there</b>\n\n2\n00:00:02,000 --> 00:00:03,500\nSecond line\nwith two rows\n');
F.vtt = path.join(fx, 'subs.vtt');
fs.writeFileSync(F.vtt, 'WEBVTT\n\nNOTE a comment\n\n00:00.400 --> 00:01.200 align:start\nFrom VTT\n');
F.badSrt = path.join(fx, 'bad.srt');
fs.writeFileSync(F.badSrt, 'this is not a caption file\n\x00\x01garbage');
F.bigSrt = path.join(fx, 'big.srt');
fs.writeFileSync(F.bigSrt, Buffer.alloc(6 * 1024 * 1024, 65));
F.huge = path.join(fx, 'huge.mp4');
{ const fd = fs.openSync(F.huge, 'w'); fs.ftruncateSync(fd, 3 * 1024 * 1024 * 1024); fs.closeSync(fd); } // sparse 3 GB of zeros
F.corrupt = path.join(fx, 'corrupt.mp4');
{ const src = fs.readFileSync(F.bars); const out = Buffer.from(src.subarray(0, 4096)); for (let i = 1200; i < out.length; i++) out[i] = (i * 131) & 255; fs.writeFileSync(F.corrupt, out); }

/* ---------------- file checks */
const vinfo = (f) => {
  const j = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f], { encoding: 'utf8' }).stdout || '{}');
  const v = (j.streams || []).find((s) => s.codec_type === 'video'), a = (j.streams || []).find((s) => s.codec_type === 'audio');
  return { dur: Number(j.format && j.format.duration), w: v && v.width, h: v && v.height, vcodec: v && v.codec_name, acodec: a && a.codec_name, fps: v && v.r_frame_rate, frames: v && Number(v.nb_frames) };
};
/** RGB pixels of the frame at time t, scaled to w×h. */
const frame = (f, t, w = 64, h = 36) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  return r.stdout;
};
const mean = (buf) => { let s = 0; for (const v of buf) s += v; return buf.length ? s / buf.length : 0; };
const px = (buf, w, x, y) => { const i = (y * w + x) * 3; return [buf[i], buf[i + 1], buf[i + 2]]; };
/** Horizontal centre of the bright pixels of a frame (0..1), or null. */
const centroidX = (buf, w, h) => { let s = 0, n = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = px(buf, w, x, y); if (r + g + b > 200) { s += x; n++; } } return n ? (s / n + 0.5) / w : null; };
/** Amplitude of one frequency (Goertzel) in x[a..b). */
const tone = (x, sr, f, a, b) => { const k = 2 * Math.cos((2 * Math.PI * f) / sr); let s1 = 0, s2 = 0; for (let i = a; i < b; i++) { const s0 = x[i] + k * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / ((b - a) / 2); };

/* ---------------- browser */
// site/_headers sends "Permissions-Policy: microphone=(self)" so voice-over recording works on the deployed site.
// This browser also rewrites an old microphone=() header to microphone=(self); the phone check keeps the real
// header and expects the button to be enabled.
const allowMic = async (br) => {
  br.on('Fetch.requestPaused', (p) => {
    const headers = (p.responseHeaders || []).map((h) => (/^permissions-policy$/i.test(h.name) ? { name: h.name, value: h.value.replace(/microphone=\(\)/, 'microphone=(self)') } : h));
    br.send('Fetch.continueResponse', { requestId: p.requestId, responseCode: p.responseStatusCode, responseHeaders: headers }).catch(() => br.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}));
  });
  await br.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] });
  // Headless Chrome on macOS can leave getUserMedia({audio}) pending forever even with the fake-device flags (the OS
  // microphone check never answers). Try the fake device first; if it does not answer in 3 s, record a 440 Hz
  // oscillator instead. The editor's MediaRecorder, import and placement code runs the same either way.
  await br.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const md = navigator.mediaDevices; if (!md || !md.getUserMedia) return;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => {
      if (!c || !c.audio || c.video) return real(c);
      const ac = new AudioContext(); window.__micAc = ac; const o = ac.createOscillator(); o.frequency.value = 440; const d = ac.createMediaStreamDestination(); o.connect(d); o.start();
      // the first source to answer wins; the loser must not overwrite __micSource (the checks below depend on it)
      let won = null;
      return Promise.race([real(c).then((s) => { if (won) { s.getTracks().forEach((t) => t.stop()); return d.stream; } won = 'fake device'; window.__micSource = won; ac.close(); return s; }), new Promise((r) => setTimeout(() => { if (won) return; won = 'oscillator'; window.__micSource = won; r(d.stream); }, 3000))]);
    };
  })()` });
};
const b = await open({ extraArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], beforeNavigate: allowMic });
const E = b.E, EA = b.EA;
const click = (sel, text) => b.ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${text === undefined ? 'true' : `x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}`}); if (!e) return false; e.click(); return true; })()`);
/** Set a range/number/select/checkbox in the inspector found by its label text. */
const setField = (label, value, root = '.ed-video-right') => b.ev(`(() => {
  const lab = [...document.querySelectorAll(${JSON.stringify(root)} + ' label, ' + ${JSON.stringify(root)} + ' .ed-video-label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)});
  if (!lab) return 'no label';
  let el = lab.htmlFor ? document.getElementById(lab.htmlFor) : lab.querySelector('input');
  if (!el) return 'no control';
  if (el.type === 'checkbox') { if (el.checked !== ${JSON.stringify(Boolean(value))}) el.click(); return true; }
  el.value = ${JSON.stringify(String(value))};
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  return true; })()`);
const openSection = (title) => b.ev(`(() => { const d = [...document.querySelectorAll('.ed-video-right details')].find((x) => x.querySelector('summary').textContent.trim() === ${JSON.stringify(title)}); if (!d) return false; d.open = true; return true; })()`);
const tab = (name) => click('.ed-video-strip .ed-video-tab', name);
async function fresh(res = 480) {
  await b.ev(`window.__oxiVideoApp.newProject(true)`); await sleep(250);
  await b.E(`app.edit((p) => { p.settings.res = ${res}; }), 1`);
}
async function importWait(...files) {
  const n0 = await E(`app.project.media.length`);
  await b.pick(...files);
  await b.waitFor(`app.project.media.length >= ${n0 + files.length} && app.project.media.every((m) => ['ready','error'].includes(app.rt.get(m.id)?.status))`, 30000, 'import');
  await b.waitFor(`app.project.media.every((m) => m.kind !== 'video' || app.rt.get(m.id)?.status === 'error' || app.rt.get(m.id)?.audioDone)`, 20000, 'audio');
  // An empty timeline takes the first import on its own: start from an empty one so each check places its clips.
  if (n0 === 0) await E(`app.edit((p) => { p.clips = []; }), app.select([]), 1`);
  await sleep(300);
}
const mediaId = (name) => E(`app.project.media.find((m) => m.name === ${JSON.stringify(name)})?.id`);
const addToTrack = (name, track, at = null) => E(`(() => { const m = app.project.media.find((x) => x.name === ${JSON.stringify(name)}); const c = app.addMediaClip(m, ${JSON.stringify(track)}, ${at === null ? 'null' : at}); return c && c.id; })()`);
const selectClip = async (id) => { await b.ev(`document.querySelector('.ed-video-clip[data-clip="${id}"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`); await sleep(150); };
const seek = async (t) => { await E(`app.seek(${t}), 1`); await sleep(120); };
async function exportVia(fmt, { res = '480', fps = null, aspect = null, frame: fr = null, ext = fmt.toLowerCase() } = {}) {
  await b.ev(`window.__oxiVideoApp.lastExport = null; window.__oxiVideoApp.openExport(); 1`);
  await b.waitFor(`!!document.querySelector('.ed-video-export .ed-video-summary')`, 20000, 'export dialog');
  await click('.ed-video-export .sx-seg button', fmt); await sleep(150);
  if (aspect) { await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-video-export select')].find((x) => [...x.options].some((o) => o.value === 'project')); s.value = ${JSON.stringify(aspect)}; s.dispatchEvent(new Event('change')); })()`); await sleep(150); }
  if (fr) { await click('.ed-video-export .sx-seg button', fr); await sleep(100); }
  if (res && (fmt === 'MP4' || fmt === 'WebM')) { await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-video-export select')].find((x) => [...x.options].some((o) => o.value === '480')); if (s) { s.value = ${JSON.stringify(res)}; s.dispatchEvent(new Event('change')); } })()`); await sleep(150); }
  if (fps) { await click('.ed-video-export .sx-seg button', String(fps)); await sleep(100); }
  const summary = await b.ev(`document.querySelector('.ed-video-export .ed-video-summary').innerText`);
  await click('.ed-video-export .btn--primary', 'Export');
  const t0 = Date.now();
  for (;;) {
    if (await E(`!!app.lastExport`)) break;
    const err = await b.ev(`document.querySelector('.ed-video-exstatus .ed-video-err')?.innerText || ''`);
    if (err) throw new Error(err);
    if (Date.now() - t0 > 120000) throw new Error('export timed out');
    await sleep(150);
  }
  const file = path.join(work, `pro-${Date.now()}.${ext}`);
  await saveExport(b, file);
  await b.ev(`document.querySelector('.ed-video-export')?.close(); 1`);
  return { file, summary };
}
const undoRedo = async (expr, label) => {
  const before = await E(expr);
  await b.key('z', 4); await sleep(250); // ⌘Z
  const undone = await E(expr);
  await b.key('z', 4 | 8); await sleep(250); // ⇧⌘Z
  const redone = await E(expr);
  check(JSON.stringify(undone) !== JSON.stringify(before) && JSON.stringify(redone) === JSON.stringify(before), `${label}: undo and redo`, `before=${JSON.stringify(before)} undone=${JSON.stringify(undone)} redone=${JSON.stringify(redone)}`);
};

try {
  check(await E(`typeof V.applyFx === 'function' && typeof V.srcTime === 'function'`), 'pro modules loaded', `fx path: ${await E('V.fxPath()')}`);

  /* ================= 1. keyframes: position, opacity, scale, volume, easing */
  if (run('keyframes')) {
    await fresh();
    await importWait(F.dot, F.tone);
    const dot = await addToTrack('dot.png', 'main');
    await E(`app.edit((p) => { const c = p.clips.find((x) => x.id === ${JSON.stringify(dot)}); c.out = 3; }), 1`);
    await selectClip(dot);
    await click('.ed-video-right .sx-seg button', 'Custom'); await sleep(200);
    await setField('Scale', 0.15);
    await setField('Horizontal position', -0.4);
    await openSection('Keyframes');
    // Horizontal: keyframe at 0 (−40 %), then at 2.5 s (+40 %).
    await seek(0);
    check(await click('.ed-video-right .ed-video-kfrow[data-prop="x"] .ed-video-kf-btn'), 'keyframes: add a position keyframe at the playhead');
    await sleep(200);
    await seek(2.5);
    await setField('Horizontal position', 0.4);
    const kx = await E(`JSON.stringify(app.clip(${JSON.stringify(dot)}).kf.x.map((k) => [k.t, k.v]))`);
    check(kx === '[[0,-0.4],[2.5,0.4]]', 'keyframes: moving the slider with the playhead elsewhere adds a second keyframe', kx);
    // Opacity 0 → 1 over the first second.
    await openSection('Keyframes');
    await seek(0);
    await openSection('Opacity and fades');
    await setField('Opacity', 0);
    await click('.ed-video-right .ed-video-kfrow[data-prop="opacity"] .ed-video-kf-btn'); await sleep(150);
    await seek(1);
    await setField('Opacity', 1);
    // Easing on the first position keyframe.
    await seek(0);
    await b.ev(`(() => { const s = document.querySelector('.ed-video-right .ed-video-kfrow[data-prop="x"] .ed-video-kf-ease'); s.value = 'inout'; s.dispatchEvent(new Event('change')); })()`); await sleep(200);
    const eased = await E(`app.clip(${JSON.stringify(dot)}).kf.x[0].e`);
    check(eased === 'inout', 'keyframes: easing menu sets the keyframe easing', eased);
    const diamonds = await b.ev(`document.querySelectorAll('.ed-video-clip[data-clip="${dot}"] .ed-video-clip-kf').length`);
    check(diamonds >= 3, 'keyframes: the timeline clip shows keyframe diamonds', `${diamonds}`);
    // Volume keyframes on the tone: silent → full over 2 s.
    const tn = await addToTrack('tone.wav', null, 0);
    await E(`app.edit((p) => { p.clips.find((x) => x.id === ${JSON.stringify(tn)}).out = 3; }), 1`);
    await selectClip(tn);
    await seek(0);
    await openSection('Keyframes');
    await setField('Volume', 0);
    await click('.ed-video-right .ed-video-kfrow[data-prop="volume"] .ed-video-kf-btn'); await sleep(150);
    await seek(2);
    await setField('Volume', 1);
    const kv = await E(`JSON.stringify(app.clip(${JSON.stringify(tn)}).kf.volume.map((k) => [k.t, k.v]))`);
    check(kv === '[[0,0],[2,1]]', 'keyframes: volume keyframes', kv);
    await undoRedo(`JSON.stringify(app.clip(${JSON.stringify(tn)}).kf)`, 'keyframes');
    const want = await E(`[0.6, 1.25, 1.9, 2.8].map((t) => 0.5 + V.animVal(app.clip(${JSON.stringify(dot)}), 'x', t))`);
    const { file } = await exportVia('MP4');
    const info = vinfo(file);
    check(info.vcodec === 'h264' && info.acodec === 'aac' && near(info.dur, 3, 0.15) && info.h === 480, 'keyframes: export is H.264 + AAC, 3 s, 480p', JSON.stringify(info));
    const W = 96, H = 54;
    const xs = [0.6, 1.25, 1.9, 2.8].map((t) => centroidX(frame(file, t, W, H), W, H));
    const ok = xs.every((x, i) => x !== null && near(x, want[i], 0.035));
    check(ok, 'keyframes: the dot moves along the eased path in the exported frames', `got ${xs.map((x) => x && x.toFixed(3))} want ${want.map((x) => x.toFixed(3))}`);
    check(xs[0] - (0.5 - 0.4) < (0.6 / 2.5) * 0.8 * 0.9, 'keyframes: ease in-out starts slower than linear', `x(0.6)=${xs[0] && xs[0].toFixed(3)} linear=${(0.1 + 0.8 * 0.24).toFixed(3)}`);
    const early = mean(frame(file, 0.05, W, H)), later = mean(frame(file, 1.5, W, H));
    check(early < later * 0.25, 'keyframes: opacity keyframes fade the dot in', `mean@0.05=${early.toFixed(2)} @1.5=${later.toFixed(2)}`);
    const a = pcm(file);
    const r0 = rms(a, 0, 14400), r1 = rms(a, 105600, 134400);
    check(r0 < r1 * 0.2 && r1 > 0.05, 'keyframes: volume keyframes ramp the sound up', `rms0=${r0.toFixed(4)} rms2.5=${r1.toFixed(4)}`);
  }

  /* ================= 2. chroma key */
  if (run('key')) {
    await fresh();
    await importWait(F.blue, F.green);
    await addToTrack('blue.mp4', 'main');
    const g = await addToTrack('green.mp4', 'ov1', 0);
    await E(`app.edit((p) => { const c = p.clips.find((x) => x.id === ${JSON.stringify(g)}); c.fit = 'fit'; c.scale = 1; }), 1`);
    await selectClip(g);
    await openSection('Chroma key (green screen)');
    check(await setField('Remove a colour', true) === true, 'key: the chroma key switch is in the inspector');
    await sleep(300);
    const kOn = await E(`JSON.stringify(app.clip(${JSON.stringify(g)}).key)`);
    check(/"on":true/.test(kOn) && /#00ff00/.test(kOn), 'key: switching on keys out green', kOn);
    // The live preview shows the blue background through the keyed green.
    await seek(1); await sleep(600);
    const prev = await b.ev(`(() => { const c = document.querySelector('.ed-video-canvas'); const d = c.getContext('2d').getImageData(Math.round(c.width * 0.25), Math.round(c.height * 0.5), 1, 1).data; return [d[0], d[1], d[2]]; })()`);
    check(prev[2] > 150 && prev[1] < 120, 'key: preview shows the background where the green was', JSON.stringify(prev));
    await undoRedo(`app.clip(${JSON.stringify(g)}).key && app.clip(${JSON.stringify(g)}).key.on`, 'key');
    const { file } = await exportVia('MP4');
    const W = 160, H = 90;
    const fr = frame(file, 1.2, W, H);
    const bg = px(fr, W, 25, 45), box = px(fr, W, 80, 45);
    check(bg[2] > 150 && bg[1] < 110 && bg[0] < 90, 'key: exported frame shows the blue background where the green was', JSON.stringify(bg));
    check(box[0] > 170 && box[1] < 80 && box[2] < 90, 'key: the red subject stays', JSON.stringify(box));
  }

  /* ================= 3. colour: temperature, tint, looks */
  if (run('colour')) {
    await fresh();
    await importWait(F.gray, F.bars);
    const gc = await addToTrack('gray.mp4', 'main');
    const bc = await addToTrack('bars.mp4', 'main');
    await selectClip(gc);
    await openSection('Colour');
    await setField('Temperature', 1);
    await sleep(150);
    await selectClip(bc);
    await openSection('Colour');
    check(await click('.ed-video-right .ed-video-looks .ed-video-chip', 'Black and white'), 'colour: looks are offered as chips');
    await sleep(200);
    check(await E(`app.clip(${JSON.stringify(bc)}).look === 'bw' && app.clip(${JSON.stringify(gc)}).temp === 1`), 'colour: look and temperature are set');
    await undoRedo(`app.clip(${JSON.stringify(bc)}).look`, 'colour look');
    const { file } = await exportVia('MP4');
    const W = 64, H = 36;
    const warm = px(frame(file, 1.0, W, H), W, 32, 18);
    check(warm[0] - warm[2] > 40, 'colour: temperature +100 makes grey warm (red above blue)', JSON.stringify(warm));
    const bw = frame(file, 3.0, W, H);
    let maxSpread = 0, colourful = 0;
    for (let i = 0; i < bw.length; i += 3) { const s = Math.max(bw[i], bw[i + 1], bw[i + 2]) - Math.min(bw[i], bw[i + 1], bw[i + 2]); maxSpread = Math.max(maxSpread, s); }
    const src = frame(F.bars, 1.0, W, H);
    for (let i = 0; i < src.length; i += 3) colourful = Math.max(colourful, Math.max(src[i], src[i + 1], src[i + 2]) - Math.min(src[i], src[i + 1], src[i + 2]));
    check(maxSpread < 40 && colourful > 150, 'colour: the black-and-white look removes colour', `spread=${maxSpread} (source ${colourful})`);
  }

  /* ================= 4. captions */
  if (run('captions')) {
    await fresh();
    await importWait(F.gray);
    await addToTrack('gray.mp4', 'main');
    await E(`app.edit((p) => { p.clips[0].out = 2; }), 1`);
    await tab('Text'); await sleep(200);
    check(await click('.ed-video-left button', 'Import SRT or VTT'), 'captions: the Text panel has an import button');
    await sleep(100);
    await b.pick(F.srt);
    await b.waitFor(`app.project.clips.filter((c) => c.caption).length === 2`, 10000, 'srt import');
    const cues = await E(`JSON.stringify(V.captionCues(app.project).map((q) => [q.a, +q.b.toFixed(3), q.text]))`);
    check(cues === '[[0.5,1.8,"Hello there"],[2,3.5,"Second line\\nwith two rows"]]', 'captions: SRT cues become caption clips (tags removed)', cues);
    check(await E(`app.project.tracks[0].captions === true && app.project.tracks[0].name === 'Captions'`), 'captions: they go on a Captions track');
    await undoRedo(`app.project.clips.filter((c) => c.caption).length`, 'captions import');
    await b.pick(F.vtt);
    await b.waitFor(`app.project.clips.filter((c) => c.caption).length === 3`, 10000, 'vtt import');
    check(true, 'captions: WebVTT import adds its cue');
    // Export SRT through the dialog and read it back.
    const srt = await exportVia('Captions SRT', { ext: 'srt' });
    const st = fs.readFileSync(srt.file, 'utf8');
    check(/^1\n00:00:00,400 --> 00:00:01,200\nFrom VTT\n\n2\n00:00:00,500 --> 00:00:01,800\nHello there/.test(st) && /00:00:02,000 --> 00:00:03,500\nSecond line\nwith two rows/.test(st), 'captions: SRT export', JSON.stringify(st.slice(0, 160)));
    await tab('Text'); await sleep(150);
    await E(`app.lastExport = null, 1`);
    await click('.ed-video-left button', 'VTT');
    await b.waitFor(`!!app.lastExport`, 5000, 'vtt export');
    const vtt = await EA(`await app.lastExport.blob.text()`);
    check(/^WEBVTT\n\n00:00:00\.400 --> 00:00:01\.200\nFrom VTT/.test(vtt), 'captions: WebVTT export from the Text panel', JSON.stringify(vtt.slice(0, 60)));
    // Burned in: text pixels at 1.0 s near the bottom; with burn-in off, none.
    const W = 427, H = 240;
    const textPx = (f, t) => { const fr = frame(f, t, W, H); let n = 0; for (let y = 160; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, bb] = px(fr, W, x, y); if (r > 170 && g > 170 && bb > 170) n++; } return n; };
    const on = await exportVia('MP4');
    const withText = textPx(on.file, 1.0), noCue = textPx(on.file, 1.9);
    check(withText > 20 && noCue < 5, 'captions: burned into the exported video during a cue only', `white px at 1.0 s=${withText}, at 1.9 s=${noCue}`);
    await tab('Text'); await sleep(150);
    await setField('Burn captions into the exported video', false, '.ed-video-left');
    await sleep(200);
    check(await E(`app.project.captions.burn === false`), 'captions: burn-in switch');
    const off = await exportVia('MP4');
    check(textPx(off.file, 1.0) < 5, 'captions: not burned in when switched off', `white px=${textPx(off.file, 1.0)}`);
    // Hostile caption files.
    await E(`window.__toasts.length = 0, 1`);
    await b.pick(F.badSrt); await sleep(800);
    await b.pick(F.bigSrt); await sleep(800);
    const toasts = await b.ev(`window.__toasts.join(' | ')`);
    check(/No captions found/.test(toasts) && /too large for a caption file/.test(toasts) && await E(`app.project.clips.filter((c) => c.caption).length === 3`), 'captions: a broken or huge caption file gets a plain message and changes nothing', toasts.slice(0, 220));
  }

  /* ================= 5. speed ramp, reverse, freeze frame */
  if (run('time')) {
    await fresh();
    await importWait(F.ramp);
    const c = await addToTrack('ramp.mp4', 'main');
    await selectClip(c);
    // Reverse
    await setField('Reverse', true); await sleep(200);
    check(await E(`app.clip(${JSON.stringify(c)}).reverse === true`), 'reverse: the Reverse switch');
    await undoRedo(`app.clip(${JSON.stringify(c)}).reverse`, 'reverse');
    let ex = await exportVia('MP4');
    let info = vinfo(ex.file);
    const W = 32, H = 24;
    // Mean level of the middle of the picture (exports letterbox this 4:3 clip into 16:9).
    const lv = (f, t) => { const fr = frame(f, t, W, H); let s = 0, n = 0; for (let y = 8; y < 16; y++) for (let x = 12; x < 20; x++) { const [r, g, bb] = px(fr, W, x, y); s += (r + g + bb) / 3; n++; } return s / n; };
    const r0 = lv(ex.file, 0.1), r1 = lv(ex.file, 2.0), r2 = lv(ex.file, 3.85);
    check(near(info.dur, 4, 0.15) && r0 > r1 + 60 && r1 > r2 + 60, 'reverse: the export plays backwards (bright to dark)', `dur=${info.dur} levels ${r0.toFixed(0)} > ${r1.toFixed(0)} > ${r2.toFixed(0)}`);
    const s2 = lv(F.ramp, 2.0);
    check(near(r1, s2, 8), 'reverse: the middle frame is the source middle', `level@2.0=${r1.toFixed(1)} (source ${s2.toFixed(1)})`);
    const ra = pcm(ex.file);
    check(rms(ra, 24000, 168000) > 0.05, 'reverse: the sound plays too (reversed)', `rms=${rms(ra, 24000, 168000).toFixed(3)}`);
    await setField('Reverse', false); await sleep(200);
    // Freeze frame at 1 s for 2 s
    await seek(1.0);
    check(await click('.ed-video-right button', 'Freeze frame at playhead (2 s)'), 'freeze: the inspector button');
    await sleep(300);
    const clips = await E(`JSON.stringify(V.mainClips(app.project).map((x) => [x.freeze ?? null, +V.clipDur(x).toFixed(2)]))`);
    check(clips === '[[null,1],[1,2],[null,3]]', 'freeze: the clip is cut and a 2 s still sits between', clips);
    await undoRedo(`V.mainClips(app.project).length`, 'freeze');
    ex = await exportVia('MP4');
    info = vinfo(ex.file);
    const f1 = lv(ex.file, 1.3), f2 = lv(ex.file, 2.7), after = lv(ex.file, 3.5);
    const s1 = lv(F.ramp, 1.0), s15 = lv(F.ramp, 1.5);
    check(near(info.dur, 6, 0.15) && near(f1, f2, 3) && near(f1, s1, 8) && near(after, s15, 8), 'freeze: 6 s export, the still holds the 1 s frame, then the clip goes on', `dur=${info.dur} still ${f1.toFixed(1)}/${f2.toFixed(1)} (source@1 ${s1.toFixed(1)}) at 3.5 s ${after.toFixed(1)} (source@1.5 ${s15.toFixed(1)})`);
    const fa = pcm(ex.file);
    check(rms(fa, 62400, 129600) < 0.01 && rms(fa, 153600, 192000) > 0.05, 'freeze: the still is silent and the sound resumes after it', `still rms=${rms(fa, 62400, 129600).toFixed(4)}`);
    // Speed ramp
    await b.key('z', 4); await sleep(300);
    await selectClip(c);
    await b.ev(`(() => { const lab = [...document.querySelectorAll('.ed-video-right label')].find((l) => l.textContent.trim() === 'Speed ramp'); const s = document.getElementById(lab.htmlFor); s.value = 'montage'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(300);
    const rd = await E(`V.clipDur(app.clip(${JSON.stringify(c)}))`);
    check(await E(`app.clip(${JSON.stringify(c)}).ramp === 'montage'`) && rd < 3.5, 'ramp: the Montage ramp is set and changes the length', `dur=${rd.toFixed(3)}`);
    const wantSrc = await E(`[0.2, 0.45, 0.75].map((u) => V.srcTime(app.clip(${JSON.stringify(c)}), u * V.clipDur(app.clip(${JSON.stringify(c)}))))`);
    ex = await exportVia('MP4');
    info = vinfo(ex.file);
    const got = [0.2, 0.45, 0.75].map((u) => lv(ex.file, u * rd));
    const ref = wantSrc.map((t) => lv(F.ramp, t));
    const ok = got.every((g, i) => near(g, ref[i], 10));
    check(near(info.dur, rd, 0.12) && ok, 'ramp: export length and frames follow the ramp curve', `dur=${info.dur} want ${rd.toFixed(2)}; levels ${got.map((x) => x.toFixed(0))} want ${ref.map((x) => x.toFixed(0))} (source at ${wantSrc.map((x) => x.toFixed(2))} s)`);
    const ma = pcm(ex.file);
    check(rms(ma, 0, Math.floor(48000 * (rd - 0.2))) > 0.05, 'ramp: the sound follows the ramp', `rms=${rms(ma, 0, Math.floor(48000 * (rd - 0.2))).toFixed(3)}`);
  }

  /* ================= 6. voice-over (fake microphone) and ducking */
  if (run('voice')) {
    await fresh();
    await importWait(F.music);
    await addToTrack('music.wav', null, 0);
    await E(`app.edit((p) => { p.clips[0].out = 6; }), 1`);
    await seek(1.0);
    await tab('Audio'); await sleep(200);
    check(await click('.ed-video-left button', 'Record voice-over'), 'voice: Record voice-over button');
    try { await b.waitFor(`!!app.recording`, 8000, 'recording'); }
    catch (e) { throw new Error(`${e.message}; toasts: ${await b.ev('window.__toasts.join(" | ")')}`); }
    check(await b.ev(`document.querySelector('.ed-video').classList.contains('is-recording')`), 'voice: the editor shows it is recording');
    await sleep(2200);
    await click('.ed-video-left button', 'Stop recording');
    try { await b.waitFor(`app.project.clips.some((c) => c.role === 'voice')`, 15000, 'voice clip'); }
    catch (e) { throw new Error(`${e.message}; toasts: ${await b.ev('window.__toasts.join(" | ")')}; media: ${await E('JSON.stringify(app.project.media.map((m) => [m.name, m.kind, app.rt.get(m.id)?.status]))')}; rec: ${await E('String(!!app.recording)')}`); }
    const vc = await E(`JSON.stringify((({ start, track, role }) => ({ start: +start.toFixed(2), track, role }))(app.project.clips.find((c) => c.role === 'voice')))`);
    const vdur = await E(`V.clipDur(app.project.clips.find((c) => c.role === 'voice'))`);
    check(/"start":1,/.test(vc) && vdur > 1.2 && vdur < 3.5, 'voice: the recording lands at the playhead as a voice clip', `${vc} dur=${vdur.toFixed(2)} source=${await b.ev('window.__micSource')}`);
    await tab('Audio'); await sleep(150);
    await setField('Lower the music under voice and clip sound (ducking)', true, '.ed-video-left');
    await setField('Music level while ducked', 0.2, '.ed-video-left');
    await sleep(200);
    check(await E(`app.project.duck.on === true && app.project.duck.level === 0.2`), 'voice: ducking switched on at 20 %');
    await undoRedo(`app.project.duck.level`, 'ducking');
    const { file } = await exportVia('MP4');
    const a = pcm(file);
    const sr = 48000;
    const vEnd = 1 + vdur;
    const during = tone(a, sr, 330, Math.floor(sr * 1.5), Math.floor(sr * Math.min(vEnd - 0.3, 2.3)));
    const outside = tone(a, sr, 330, Math.floor(sr * (vEnd + 0.6)), Math.floor(sr * Math.min(5.5, vEnd + 1.6)));
    check(during < outside * 0.4 && outside > 0.05, 'voice: the music ducks under the voice-over', `330 Hz level during=${during.toFixed(4)} after=${outside.toFixed(4)}`);
    if (await b.ev('window.__micSource') === 'oscillator') {
      const v = tone(a, sr, 440, Math.floor(sr * 1.5), Math.floor(sr * Math.min(vEnd - 0.3, 2.3)));
      check(v > 0.02, 'voice: the recorded voice-over is in the exported sound', `440 Hz level=${v.toFixed(4)}`);
    }
  }

  /* ================= 7. export: frame rate, aspect with fit/fill, GIF, estimate, cancel */
  if (run('export')) {
    await fresh();
    await importWait(F.bars);
    await addToTrack('bars.mp4', 'main');
    const vert = await exportVia('MP4', { fps: 25, aspect: '9:16', frame: 'Fill (crop)' });
    let info = vinfo(vert.file);
    check(info.w === 480 && info.h === 854 && info.fps === '25/1' && near(info.dur, 2, 0.1), 'export: 9:16 at 25 fps', JSON.stringify(info));
    check(/about \d+(\.\d+)? (KB|MB)/.test(vert.summary), 'export: the dialog shows an estimated size', vert.summary.split('\n')[0]);
    const fr = frame(vert.file, 1.0, 27, 48);
    const top = px(fr, 27, 13, 1);
    check(top[0] + top[1] + top[2] > 60, 'export: Fill crops (no black bars at the top)', JSON.stringify(top));
    const fit = await exportVia('MP4', { aspect: '1:1', frame: 'Fit (bars)' });
    info = vinfo(fit.file);
    const ff2 = frame(fit.file, 1.0, 48, 48);
    const bar = px(ff2, 48, 24, 2);
    check(info.w === 480 && info.h === 480 && bar[0] + bar[1] + bar[2] < 30, 'export: 1:1 Fit keeps the picture whole with bars', `${info.w}×${info.h} top=${JSON.stringify(bar)}`);
    check(await E(`app.project.settings.aspect === '16:9' && app.project.clips[0].fit === 'fit'`), 'export: re-framing for export leaves the project unchanged');
    const gif = await exportVia('GIF', { ext: 'gif' });
    info = vinfo(gif.file);
    check(info.vcodec === 'gif' && near(info.dur, 2, 0.15), 'export: GIF', JSON.stringify(info));
    // Cancel a long export: the dialog says so and no file is made.
    await importWait(F.long);
    await addToTrack('long.mp4', 'main');
    await b.ev(`window.__oxiVideoApp.lastExport = null; window.__oxiVideoApp.openExport(); 1`);
    await b.waitFor(`!!document.querySelector('.ed-video-export .ed-video-summary')`, 20000, 'export dialog');
    await click('.ed-video-export .sx-seg button', 'MP4');
    await b.ev(`(() => { const s = [...document.querySelectorAll('.ed-video-export select')].find((x) => [...x.options].some((o) => o.value === '1080')); s.value = '1080'; s.dispatchEvent(new Event('change')); })()`); await sleep(150);
    await click('.ed-video-export .btn--primary', 'Export');
    await b.waitFor(`/Rendering frame/.test(document.querySelector('.ed-video-exstatus')?.innerText || '')`, 30000, 'export running');
    const pct = await b.ev(`document.querySelector('.ed-video-meter')?.getAttribute('aria-valuenow')`);
    await click('.ed-video-export .btn--ghost', 'Cancel export');
    await b.waitFor(`/Cancelled/.test(document.querySelector('.ed-video-exstatus')?.innerText || '')`, 15000, 'cancelled');
    check(await E(`!app.lastExport && !app.exporting()`), 'export: progress shows and Cancel stops the export without a file', `progress was ${pct}%`);
    await b.ev(`document.querySelector('.ed-video-export')?.close(); 1`);
  }

  /* ================= 8. hostile files */
  if (run('hostile')) {
    await fresh();
    const cases = [
      [F.huge, /could not be read|damaged/i, 'a 3 GB file of zeros'],
      [F.corrupt, /could not be read|damaged/i, 'a truncated MP4'],
      [F.prores, /ProRes video codec/i, 'a ProRes MOV'],
      [F.wide, /more than this editor can hold/i, 'a 17000-pixel-wide picture'],
    ];
    for (const [file, re, label] of cases) {
      await E(`window.__toasts.length = 0, 1`);
      const t0 = Date.now();
      const n0 = await E(`app.project.media.length`);
      await b.pick(file);
      let msg = '';
      try {
        await b.waitFor(`app.project.media.length > ${n0} && ['ready','error'].includes(app.rt.get(app.project.media[app.project.media.length - 1].id)?.status)`, 25000, label);
        msg = await E(`app.rt.get(app.project.media[app.project.media.length - 1].id).error || ''`);
      } catch (e) { msg = `timeout: ${e.message}`; }
      check(re.test(msg) && Date.now() - t0 < 25000, `hostile: ${label} gets a plain message, quickly`, `${((Date.now() - t0) / 1000).toFixed(1)} s: ${msg.slice(0, 140)}`);
    }
    check(await E(`app.project.clips.length === 0`), 'hostile: nothing broken lands on the timeline');
  }

  /* ================= 9. keyboard: split, frame step, J/K/L, I/O */
  if (run('keys')) {
    await fresh();
    await importWait(F.bars);
    await addToTrack('bars.mp4', 'main');
    await E(`app.select([]), 1`);
    await seek(1.0);
    await b.ev(`document.querySelector('.ed-video-tl-scroll').focus(); 1`);
    await b.key('ArrowRight'); await sleep(100);
    const t1 = await E(`app.t`);
    check(near(t1, 1 + 1 / 30, 1e-3), 'keys: → steps one frame', `t=${t1}`);
    await b.key('s'); await sleep(200);
    check(await E(`app.project.clips.length === 2`), 'keys: S splits at the playhead');
    await b.key('i'); await b.key('ArrowRight'); await b.key('ArrowRight'); await b.key('o'); await sleep(150);
    check(await E(`!!app.project.loop && app.project.loop.b > app.project.loop.a`), 'keys: I and O set the range');
    await b.key('l'); await sleep(500);
    const playing = await E(`app.playing && app.rate === 1`);
    await b.key('k'); await sleep(150);
    check(playing && await E(`!app.playing`), 'keys: L plays and K stops');
  }

  /* ================= 10. phone layout */
  if (run('phone')) {
    const p = await open({ width: 390, height: 844, mobile: true });
    try {
      await p.pick(F.bars, F.music);
      await p.waitFor(`app.project.clips.length >= 1 && app.project.media.every((m) => app.rt.get(m.id)?.status === 'ready')`, 30000, 'phone import');
      await p.E(`app.select([app.project.clips[0].id]), 1`);
      await p.ev(`[...document.querySelectorAll('.ed-video-phonebar button')].find((x) => x.getAttribute('aria-label') === 'Edit').click(); 1`);
      await sleep(400);
      const kf = await p.ev(`(() => { const s = [...document.querySelectorAll('.ed-video-right details')].find((d) => d.querySelector('summary').textContent === 'Keyframes'); if (!s) return null; s.open = true; const r = s.getBoundingClientRect(); const rows = [...s.querySelectorAll('.ed-video-kfrow')].map((x) => x.getBoundingClientRect()); return { w: r.width, rowsFit: rows.every((x) => x.right <= window.innerWidth + 0.5 && x.left >= -0.5), n: rows.length }; })()`);
      check(kf && kf.n >= 4 && kf.rowsFit, 'phone: the keyframe rows fit a 390 px screen', JSON.stringify(kf));
      const over = await p.ev(`document.documentElement.scrollWidth <= window.innerWidth + 1 && document.querySelector('.ed-video').scrollWidth <= window.innerWidth + 1`);
      check(over, 'phone: no sideways overflow');
      await p.ev(`[...document.querySelectorAll('.ed-video-phonebar button')].find((x) => x.getAttribute('aria-label') === 'Audio').click(); 1`);
      await sleep(400);
      const rec = await p.ev(`(() => { const b = [...document.querySelectorAll('.ed-video-left button')].find((x) => x.textContent.trim() === 'Record voice-over'); if (!b) return null; const r = b.getBoundingClientRect(); return { h: r.height, inView: r.bottom <= window.innerHeight && r.top >= 0 }; })()`);
      check(rec && rec.h >= 32, 'phone: Record voice-over is reachable in the Audio sheet', JSON.stringify(rec));
      const blocked = await p.ev(`(() => { const b = [...document.querySelectorAll('.ed-video-left button')].find((x) => x.textContent.trim() === 'Record voice-over'); return { disabled: b.disabled, hint: document.querySelector('.ed-video-rec-hint')?.textContent || '' }; })()`);
      check(!blocked.disabled, 'voice: with the real site Permissions-Policy (microphone=(self)) the Record voice-over button is enabled', JSON.stringify(blocked));
      const errs = p.errors.filter((e) => /exception|\[error\]/i.test(e) && !/favicon|ERR_FILE_NOT_FOUND|net::/i.test(e));
      check(errs.length === 0, 'phone: no console errors', errs.slice(0, 3).join(' | '));
    } finally { await p.close(); }
  }

  const errs = b.errors.filter((e) => /exception|\[error\]/i.test(e) && !/favicon|net::|Export failed|ERR_FILE_NOT_FOUND/i.test(e));
  check(errs.length === 0, 'no console errors or exceptions', errs.slice(0, 4).join(' | '));
} catch (e) {
  check(false, 'suite ran to the end', String(e && e.stack || e).slice(0, 600));
} finally {
  await b.close();
}
console.log(`\n${R.passes} passed, ${R.fails} failed in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
process.exit(R.fails ? 1 : 0);
