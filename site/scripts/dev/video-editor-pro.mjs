// The video editor's pro features, driven through the UI and checked in the exported files:
// keyframes (position, scale, opacity, volume, easing), chroma key, colour (temperature, tint, looks),
// captions (SRT/VTT in and out, burn-in), speed ramps, reverse (smooth in the live preview), keep pitch on
// ramps and in reverse (measured in Hz), freeze frame, voice-over recording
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
  // The same rising brightness as camera-like footage (720p, 30 fps, grain, a key frame every 2 s) for reverse playback.
  rampHd: ffm(['-f', 'lavfi', '-i', 'color=c=black:s=1280x720:d=4:r=30', '-vf', "geq=lum='min(255,T*55)':cb=128:cr=128,noise=alls=10:allf=t", '-c:v', 'libx264', '-preset', 'veryfast', '-g', '60', '-pix_fmt', 'yuv420p'], 'ramphd.mp4'),
  green: ffm(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=320x240:d=3:r=25', '-vf', 'drawbox=x=110:y=70:w=100:h=100:color=red:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'green.mp4'),
  blue: ffm(['-f', 'lavfi', '-i', 'color=c=0x2040e0:s=320x240:d=3:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'blue.mp4'),
  gray: ffm(['-f', 'lavfi', '-i', 'color=c=0x808080:s=320x240:d=2:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'gray.mp4'),
  bars: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'bars.mp4'),
  dot: ffm(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1'], 'dot.png'),
  music: ffm([...sine(330, 8), '-af', 'volume=2'], 'music.wav'),
  tone: ffm([...sine(440, 4), '-af', 'volume=4'], 'tone.wav'),
  // 440 Hz for the first 2 s, then 660 Hz: shows where in the source the stretched sound is.
  twotone: ffm(['-f', 'lavfi', '-i', "aevalsrc=0.5*sin(2*PI*if(lt(t\\,2)\\,440\\,660)*t):s=48000:d=4"], 'twotone.wav'),
  long: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=20:size=640x360:rate=30', ...sine(440, 20), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'long.mp4'),
  // A phone-style portrait clip: stored 320×180 with a 90° display rotation, a red box near one corner.
  rot: (() => { const flat = ffm(['-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=3:r=30', '-vf', 'drawbox=x=20:y=20:w=60:h=40:color=red:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], 'rot-flat.mp4'); return ffm(['-display_rotation', '90', '-i', flat, '-c', 'copy'], 'rot90.mp4'); })(),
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

  /* ================= 0. Safari has no canvas filters: brightness, contrast and saturation must look the same there */
  if (run('nofilter')) {
    const r = await E(`(() => {
      const src = document.createElement('canvas'); src.width = 320; src.height = 180; const sg = src.getContext('2d');
      const cols = ['#c81e28', '#28a03c', '#2846c8', '#d0b080', '#404040', '#a0a0a0', '#f0f0f0', '#101820']; cols.forEach((c, i) => { sg.fillStyle = c; sg.fillRect(i * 40, 0, 40, 180); });
      const out = document.createElement('canvas'); out.width = 320; out.height = 180; const g = out.getContext('2d', { willReadFrequently: true });
      const shot = (o) => { const c = { ...V.CLIP_DEFAULTS, id: 'x', type: 'image', track: 'main', in: 0, out: 4, start: 0, fit: 'fill', ...o }; const p = { settings: { aspect: '16:9', res: 1080, fps: 30, bg: '#000000' }, tracks: [{ id: 'main', kind: 'main' }], clips: [c], markers: [] }; V.layout(p);
        g.setTransform(320 / 1920, 0, 0, 180 / 1080, 0, 0); V.renderFrame(g, p, 1, 1920, 1080, () => ({ img: src, w: 320, h: 180 })); g.setTransform(1, 0, 0, 1, 0, 0);
        return cols.map((_, i) => [...g.getImageData(i * 40 + 20, 90, 1, 1).data.slice(0, 3)]); };
      const cases = { bright: { brightness: 1.3 }, contrast: { contrast: 1.4 }, sat: { saturation: 0.4 }, all: { brightness: 0.8, contrast: 1.2, saturation: 1.5 }, warm: { brightness: 1.1, temp: 0.5 } };
      const diff = (a, b) => Math.max(...a.map((q, i) => Math.max(...q.map((v, k) => Math.abs(v - b[i][k])))));
      const res = { native: V.canvasFilters(null) }; const plain = shot({});
      for (const [n, o] of Object.entries(cases)) {
        V.canvasFilters(null); const want = shot(o);
        V.canvasFilters(false); const gl = shot(o); V.fxForceCpu(true); const cpu = shot(o); V.fxForceCpu(false);
        res[n] = { gl: diff(want, gl), cpu: diff(want, cpu), effect: diff(want, plain) };
      }
      V.canvasFilters(null); return res;
    })()`);
    for (const n of ['bright', 'contrast', 'sat', 'all', 'warm']) check(r.native === true && r[n].effect > 20 && r[n].gl <= 4 && r[n].cpu <= 4, `without canvas filters: ${n} looks the same on the GPU and the CPU path`, JSON.stringify(r[n]));
  }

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

  /* ================= 5b. reverse in the live preview: smooth, frames in order */
  if (run('reverse-preview')) {
    await fresh();
    await importWait(F.rampHd);
    const c = await addToTrack('ramphd.mp4', 'main');
    await selectClip(c);
    await setField('Reverse', true); await sleep(300);
    // Play 2.2 s from 0.4 s and read the middle of the preview canvas on every animation frame.
    const play = () => EA(`await (async () => {
      app.seek(0.4); await new Promise((r) => setTimeout(r, 600));
      const cv = document.querySelector('.ed-video-canvas'), g = cv.getContext('2d');
      const out = []; let t0 = 0;
      app.player.play(1);
      await new Promise((res) => { const f = (now) => { if (!t0) t0 = now; const w = cv.width, h = cv.height; const d = g.getImageData(Math.round(w * 0.4), Math.round(h * 0.4), Math.round(w * 0.2), Math.round(h * 0.2)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; out.push([now - t0, s / (d.length / 4)]); if (now - t0 < 2200) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      app.player.pause();
      return out;
    })()`);
    const stats = (smp) => {
      const win = smp.filter(([t]) => t >= 300 && t <= 2200);
      let changes = 0, ups = 0, upMax = 0;
      for (let i = 1; i < win.length; i++) { const d = win[i][1] - win[i - 1][1]; if (Math.abs(d) > 0.35) { changes++; if (d > 0) { ups++; upMax = Math.max(upMax, d); } } }
      const span = (win[win.length - 1][0] - win[0][0]) / 1000;
      return { fps: changes / span, ups, upMax, raf: (win.length - 1) / span, first: win[0][1], last: win[win.length - 1][1] };
    };
    await play(); // warm up the decoders once
    const s = stats(await play());
    const detail = `${s.fps.toFixed(1)} distinct frames/s (source 30, ${s.raf.toFixed(0)} paints/s), level ${s.first.toFixed(0)} → ${s.last.toFixed(0)}, ${s.ups} steps up (max ${s.upMax.toFixed(1)})`;
    check(s.fps >= 24, 'reverse preview: plays at close to the source frame rate', detail);
    check(s.ups === 0 && s.first > s.last + 60, 'reverse preview: frames come in reverse order (brightness only falls)', detail);
    // At 2× the source runs backwards at 60 frames a second: still smooth, still in order.
    await E(`app.edit((p) => { p.clips.find((x) => x.id === ${JSON.stringify(c)}).speed = 2; }), 1`); await sleep(300);
    const play2 = () => EA(`await (async () => {
      app.seek(0.1); await new Promise((r) => setTimeout(r, 600));
      const cv = document.querySelector('.ed-video-canvas'), g = cv.getContext('2d');
      const out = []; let t0 = 0;
      app.player.play(1);
      await new Promise((res) => { const f = (now) => { if (!t0) t0 = now; const w = cv.width, h = cv.height; const d = g.getImageData(Math.round(w * 0.4), Math.round(h * 0.4), Math.round(w * 0.2), Math.round(h * 0.2)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; out.push([now - t0, s / (d.length / 4)]); if (now - t0 < 1700) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      app.player.pause();
      return out;
    })()`);
    const s2 = stats((await play2()).map(([t, v]) => [t + 500, v]).filter(([t]) => t <= 2200));
    check(s2.fps >= 24 && s2.ups === 0, 'reverse preview: smooth and in order at 2× too', `${s2.fps.toFixed(1)} distinct frames/s, level ${s2.first.toFixed(0)} → ${s2.last.toFixed(0)}, ${s2.ups} steps up`);
    await E(`app.edit((p) => { p.clips.find((x) => x.id === ${JSON.stringify(c)}).speed = 1; }), 1`); await sleep(300);
    // J on a forward clip plays it backwards through the same decoder.
    await E(`app.edit((p) => { p.clips.find((x) => x.id === ${JSON.stringify(c)}).reverse = false; }), 1`); await sleep(300);
    const shuttle = await EA(`await (async () => {
      app.seek(3.6); await new Promise((r) => setTimeout(r, 600));
      const cv = document.querySelector('.ed-video-canvas'), g = cv.getContext('2d');
      const out = []; let t0 = 0;
      app.shuttle(-1);
      await new Promise((res) => { const f = (now) => { if (!t0) t0 = now; const w = cv.width, h = cv.height; const d = g.getImageData(Math.round(w * 0.4), Math.round(h * 0.4), Math.round(w * 0.2), Math.round(h * 0.2)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; out.push([now - t0, s / (d.length / 4)]); if (now - t0 < 2200) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      app.player.pause();
      return out;
    })()`);
    const s3 = stats(shuttle);
    check(s3.fps >= 24 && s3.ups === 0 && s3.first > s3.last + 60, 'reverse preview: J plays a forward clip backwards smoothly', `${s3.fps.toFixed(1)} distinct frames/s, level ${s3.first.toFixed(0)} → ${s3.last.toFixed(0)}, ${s3.ups} steps up`);
    await E(`app.edit((p) => { p.clips.find((x) => x.id === ${JSON.stringify(c)}).reverse = true; }), 1`); await sleep(300);
    // Paused, the reversed clip still shows the right frame at the playhead.
    await seek(1.0); await sleep(700);
    const still = await b.ev(`(() => { const cv = document.querySelector('.ed-video-canvas'); const d = cv.getContext('2d').getImageData(Math.round(cv.width * 0.4), Math.round(cv.height * 0.4), Math.round(cv.width * 0.2), Math.round(cv.height * 0.2)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / (d.length / 4); })()`);
    const want3 = ((3 * 55 - 16) * 255) / 219; // video range: luma 16..235 shows as 0..255
    check(near(still, want3, 10), 'reverse preview: paused at 1 s it shows the source frame at 3 s', `level ${still.toFixed(1)} (want about ${want3.toFixed(0)})`);
  }

  /* ================= 5b1. reverse preview when WebCodecs cannot decode the file (the seeking fallback) */
  if (run('reverse-fallback')) {
    await fresh();
    await E(`(() => { window.__origSupported = V.DecoderSource.supported; V.DecoderSource.supported = async () => false; return 1; })()`);
    await importWait(F.rampHd);
    const c = await addToTrack('ramphd.mp4', 'main');
    await selectClip(c);
    await setField('Reverse', true); await sleep(300);
    const smp = await EA(`await (async () => {
      app.seek(0.4); await new Promise((r) => setTimeout(r, 600));
      const cv = document.querySelector('.ed-video-canvas'), sm = document.createElement('canvas'); sm.width = 32; sm.height = 18; const g = sm.getContext('2d', { willReadFrequently: true });
      const out = []; let t0 = 0;
      app.player.play(1);
      await new Promise((res) => { const f = (now) => { if (!t0) t0 = now; g.drawImage(cv, 0, 0, 32, 18); const d = g.getImageData(8, 4, 16, 10).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; out.push([now - t0, s / (d.length / 4)]); if (now - t0 < 2200) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      const fd = app.player.feeds.get(${JSON.stringify(c)});
      app.player.pause();
      return { out, kind: fd && fd.src && fd.src.kind, failed: fd && fd.failed, items: fd && fd.items.map((x) => +x.ts.toFixed(2)), cw: cv.width };
    })()`);
    await E(`(() => { V.DecoderSource.supported = window.__origSupported; return 1; })()`);
    const win = smp.out.filter(([t]) => t >= 300 && t <= 2200);
    let changes = 0, ups = 0, black = 0;
    for (let i = 1; i < win.length; i++) { const d = win[i][1] - win[i - 1][1]; if (Math.abs(d) > 0.35) { changes++; if (d > 2) ups++; } if (win[i][1] < 3 && win[0][1] > 40) black++; }
    const fps = changes / ((win[win.length - 1][0] - win[0][0]) / 1000);
    check(smp.failed && smp.items.length === 0 && fps >= 10 && ups === 0 && black === 0, 'reverse preview without WebCodecs: the preview element seeks, holds its last frame between seeks, and plays in order without black frames', JSON.stringify({ kind: smp.kind, fps: +fps.toFixed(1), ups, black, first: win[0] && +win[0][1].toFixed(0), last: win.length && +win[win.length - 1][1].toFixed(0), items: smp.items, cw: smp.cw, series: smp.out.filter((_, i) => i % 6 === 0).map(([t, v]) => Math.round(t) + ':' + Math.round(v)).join(' ') }));
  }

  /* ================= 5b2. reverse preview of a rotated (portrait phone) clip */
  if (run('reverse-rotated')) {
    await fresh();
    await importWait(F.rot);
    const c = await addToTrack('rot90.mp4', 'main');
    // Where the red box is on the preview canvas, as fractions of the canvas (centre of the red pixels).
    const red = `(() => { const cv = document.querySelector('.ed-video-canvas'), sm = document.createElement('canvas'); sm.width = 96; sm.height = 96; const g = sm.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, 0, 0, 96, 96); const d = g.getImageData(0, 0, 96, 96).data; let sx = 0, sy = 0, n = 0; for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) { const i = (y * 96 + x) * 4; if (d[i] > 160 && d[i + 2] < 90) { sx += x; sy += y; n++; } } return n ? [sx / n / 96, sy / n / 96, n] : null; })()`;
    await seek(1.5); await sleep(800);
    const fwd = await b.ev(red);
    await selectClip(c);
    await setField('Reverse', true); await sleep(300);
    const rev = await EA(`await (async () => {
      app.seek(0.3); await new Promise((r) => setTimeout(r, 600));
      app.player.play(1);
      const seen = [];
      await new Promise((res) => { const t0 = performance.now(); const f = () => { if (performance.now() - t0 > 400) seen.push(${red}); if (performance.now() - t0 < 1400) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      const fd = app.player.feeds.get(${JSON.stringify(c)});
      seen.feed = fd ? { kind: fd.src && fd.src.kind, rot: fd.rot, items: fd.items.length, failed: fd.failed } : null;
      app.player.pause();
      return { seen, feed: seen.feed };
    })()`).then((x) => Object.assign(x.seen, { feed: x.feed }));
    check(rev.feed && rev.feed.kind === 'decoder' && rev.feed.rot && rev.feed.items > 0 && !rev.feed.failed, 'reverse preview of a rotated clip runs on the frame decoder (not the seeking fallback)', JSON.stringify(rev.feed));
    const ok = fwd && rev.length > 10 && rev.every((p) => p && Math.abs(p[0] - fwd[0]) < 0.06 && Math.abs(p[1] - fwd[1]) < 0.06);
    check(ok, 'reverse preview of a rotated phone clip: the picture keeps the same orientation as forward play', JSON.stringify({ fwd, rev: rev.slice(0, 3), bad: rev.filter((p) => !p || Math.abs(p[0] - fwd[0]) >= 0.06 || Math.abs(p[1] - fwd[1]) >= 0.06).length, n: rev.length }));
  }

  /* ================= 5c. keep pitch on speed ramps and in reverse */
  if (run('pitch')) {
    // Frequency of the sine in x[a..b) from its rising zero crossings (sub-sample).
    const zcf = (x, sr, a, b) => { let n = 0, first = -1, last = -1; for (let i = Math.max(1, a); i < Math.min(b, x.length); i++) if (x[i - 1] < 0 && x[i] >= 0) { const p = i - 1 + x[i - 1] / (x[i - 1] - x[i]); if (first < 0) first = p; last = p; n++; } return n > 1 ? ((n - 1) * sr) / (last - first) : 0; };
    const within = (f, want, tol) => Math.abs(f - want) <= want * tol;
    await fresh();
    await importWait(F.ramp);
    const c = await addToTrack('ramp.mp4', 'main');
    const cid = JSON.stringify(c);
    await selectClip(c);
    await b.ev(`(() => { const lab = [...document.querySelectorAll('.ed-video-right label')].find((l) => l.textContent.trim() === 'Speed ramp'); const s = document.getElementById(lab.htmlFor); s.value = 'montage'; s.dispatchEvent(new Event('change')); })()`);
    await sleep(300);
    const keepShown = await b.ev(`[...document.querySelectorAll('.ed-video-right label')].some((l) => l.textContent.trim() === 'Keep pitch')`);
    const hint = await b.ev(`[...document.querySelectorAll('.ed-video-right .ed-video-hint')].map((x) => x.textContent).join(' | ')`);
    check(keepShown && /keeps its pitch/i.test(hint) && !/like tape/i.test(hint), 'pitch: a ramp clip shows Keep pitch and says the pitch is kept', hint);
    const rd = await E(`V.clipDur(app.clip(${cid}))`);
    // Windows (fractions of the clip) inside the Montage ramp's 1×, 3× and 0.5× stretches.
    const wins = [[0.03, 0.17, 1], [0.35, 0.48, 3], [0.65, 0.83, 0.5]];
    const sr = 48000;
    const measure = (x) => wins.map(([u0, u1]) => zcf(x, sr, Math.floor(u0 * rd * sr), Math.floor(u1 * rd * sr)));
    // Live preview: the buffer the player schedules for this clip.
    await b.waitFor(`(() => { const g = app.player.bufferFor(app.clip(${cid})); return !!(g && g.buffer) && !g.rateAt; })()`, 20000, 'pitch-kept ramp buffer').catch(() => {});
    const live = await E(`(() => { const g = app.player.bufferFor(app.clip(${cid})); const d = g.buffer.getChannelData(0), sr = g.buffer.sampleRate, rd = V.clipDur(app.clip(${cid})); const zc = (a, b) => { let n = 0, f = -1, l = -1; for (let i = Math.max(1, a); i < Math.min(b, d.length); i++) if (d[i - 1] < 0 && d[i] >= 0) { const p = i - 1 + d[i - 1] / (d[i - 1] - d[i]); if (f < 0) f = p; l = p; n++; } return n > 1 ? ((n - 1) * sr) / (l - f) : 0; }; return { f: ${JSON.stringify(wins)}.map(([u0, u1]) => zc(Math.floor((g.offset0 || 0) * sr + u0 * rd * sr), Math.floor((g.offset0 || 0) * sr + u1 * rd * sr))), dur: g.buffer.duration, rd, rate: g.rate || 1 }; })()`);
    check(live.f.every((f) => within(f, 440, 0.03)) && live.rate === 1 && near(live.dur, rd, 0.05), 'pitch: live preview of a ramp keeps 440 Hz', `Hz ${live.f.map((f) => f.toFixed(1))}, buffer ${live.dur.toFixed(2)} s for a ${rd.toFixed(2)} s clip`);
    let ex = await exportVia('MP4');
    let f = measure(pcm(ex.file));
    check(f.every((x) => within(x, 440, 0.03)), 'pitch: exported ramp with Keep pitch stays at 440 Hz (1×, 3×, 0.5× parts)', `Hz ${f.map((x) => x.toFixed(1))}`);
    await setField('Keep pitch', false); await sleep(300);
    ex = await exportVia('MP4');
    f = measure(pcm(ex.file));
    check(within(f[0], 440, 0.03) && within(f[1], 1320, 0.05) && within(f[2], 220, 0.05), 'pitch: exported ramp without Keep pitch changes pitch like tape', `Hz ${f.map((x) => x.toFixed(1))} (want 440, 1320, 220)`);
    // Reversed at 2×.
    await E(`app.edit((p) => { const x = p.clips.find((y) => y.id === ${cid}); x.ramp = null; x.reverse = true; x.speed = 2; x.keepPitch = true; }), 1`);
    await sleep(300);
    const d2 = await E(`V.clipDur(app.clip(${cid}))`);
    const mid = (x) => zcf(x, sr, Math.floor(0.15 * d2 * sr), Math.floor(0.85 * d2 * sr));
    await b.waitFor(`(() => { const g = app.player.bufferFor(app.clip(${cid})); return !!(g && g.buffer) && !g.rate; })()`, 20000, 'pitch-kept reverse buffer').catch(() => {});
    ex = await exportVia('MP4');
    const on = mid(pcm(ex.file));
    check(near(probeDur(ex.file), d2, 0.15) && within(on, 440, 0.03), 'pitch: reversed 2× with Keep pitch stays at 440 Hz', `${on.toFixed(1)} Hz, ${d2.toFixed(2)} s`);
    await E(`app.edit((p) => { p.clips.find((y) => y.id === ${cid}).keepPitch = false; }), 1`);
    await sleep(200);
    ex = await exportVia('MP4');
    const off = mid(pcm(ex.file));
    check(within(off, 880, 0.05), 'pitch: reversed 2× without Keep pitch plays an octave up', `${off.toFixed(1)} Hz (want 880)`);
    // The stretched sound stays in step with the picture: the tone changes where the source reaches 2 s.
    await fresh();
    await importWait(F.twotone);
    const tt = JSON.stringify(await addToTrack('twotone.wav', null, 0));
    for (const [label, edit, before, after] of [
      ['Montage ramp', `x.ramp = 'montage';`, 440, 660],
      ['reversed 2×', `x.reverse = true; x.speed = 2;`, 660, 440],
    ]) {
      await E(`app.edit((p) => { const x = p.clips.find((y) => y.id === ${tt}); x.ramp = null; x.reverse = false; x.speed = 1; x.keepPitch = true; ${edit} }), 1`);
      await sleep(200);
      // Output time where the source passes 2 s.
      const at = await E(`(() => { const c = app.clip(${tt}); let lo = 0, hi = V.clipDur(c); for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if ((V.srcTime(c, m) - 2) * (c.reverse ? -1 : 1) < 0) lo = m; else hi = m; } return lo; })()`);
      const { file } = await exportVia('MP4');
      const x = pcm(file);
      const fa = zcf(x, sr, Math.floor((at - 0.3) * sr), Math.floor((at - 0.06) * sr)), fb = zcf(x, sr, Math.floor((at + 0.06) * sr), Math.floor((at + 0.3) * sr));
      check(within(fa, before, 0.03) && within(fb, after, 0.03), `pitch: ${label} with Keep pitch stays in step with the source`, `${fa.toFixed(1)} Hz → ${fb.toFixed(1)} Hz around ${at.toFixed(2)} s (want ${before} → ${after})`);
    }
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
