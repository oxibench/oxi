// Audio editor, the everyday "pro" jobs: clean-up (noise reduction with a learned or automatic profile,
// de-click, de-ess), the EQ curve, fade shapes, pitch shift, the track compressor and its meter, the master
// limiter, loudness analysis and export presets (true-peak-limited normalisation), shortening pauses, regions
// and markers exported as a zip, ringtones and M4A, recording, the spectrogram, range operations and old
// sessions. Every effect is measured on a real export with ffmpeg.
//
//   PORT=8350 node site/scripts/dev/audio-editor-pro.mjs [workDir]
// Fixtures are generated in code into a throwaway folder (removed at exit).
import { launch, sleep } from './audio-editor-lib.mjs';
import { exporter, makeReporter, near, peakDb, probe, rms } from './audio-editor-helpers.mjs';
import { scratchDir, workDir } from './editors-fixtures.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const work = workDir(process.argv[2], 'audio-pro');
const fix = scratchDir('audio-pro-fx');
const dl = path.join(work, 'dl');
fs.rmSync(dl, { recursive: true, force: true });
const base = `http://localhost:${process.env.PORT || 8350}/?mode=simple`;
const R = makeReporter();
const { check } = R;

/* ---------------- fixtures, written here (mono 16-bit WAV, 48 kHz, a fixed random seed) */
const SR = 48000;
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
function wav(name, secs, fn, ch = 1) {
  const n = Math.round(secs * SR), buf = Buffer.alloc(44 + n * 2 * ch);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2 * ch, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2 * ch, 28); buf.writeUInt16LE(2 * ch, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2 * ch, 40);
  for (let i = 0; i < n; i++) { const v = fn(i / SR, i); for (let c = 0; c < ch; c++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((Array.isArray(v) ? v[c] : v) * 32767))), 44 + (i * ch + c) * 2); }
  fs.writeFileSync(path.join(fix, name), buf);
}
const TAU = 2 * Math.PI;
const noise = () => (rnd() * 2 - 1) * Math.sqrt(3); // unit RMS
// tone bursts (0.5 s on, 0.5 s off) after 1 s of pure noise; hiss at −40 dBFS RMS
wav('noisy.wav', 8, (t) => (t >= 1 && (t % 1) < 0.5 ? 0.3 * Math.sin(TAU * 440 * t) : 0) + 0.01 * noise());
// a 300 Hz tone with 20 scratches (random-signed pulses under a short Hann bump)
const clickAt = new Set(Array.from({ length: 20 }, (_, k) => Math.round((0.15 + k * 0.19) * SR)));
let clickLeft = 0, clickN = 0;
wav('clicks.wav', 4, (t, i) => {
  if (clickAt.has(i)) { clickLeft = 6; clickN = 6; }
  let v = 0.3 * Math.sin(TAU * 300 * t);
  if (clickLeft > 0) { const k = clickN - clickLeft; v += (rnd() < 0.5 ? -1 : 1) * 0.6 * Math.sin((Math.PI * (k + 0.5)) / clickN); clickLeft--; }
  return v;
});
// a 200 Hz "voice" with a 7 kHz "s" for 0.15 s every 0.5 s
wav('sibilant.wav', 3, (t) => 0.3 * Math.sin(TAU * 200 * t) + ((t % 0.5) < 0.15 ? 0.3 * Math.sin(TAU * 7000 * t) : 0));
// words with long pauses: 1 s on, then pauses of 2.0, 1.5, 0.5 (kept) and 3.0 s
const words = [[0, 1], [3, 4], [5.5, 6.5], [7, 8], [11, 12]];
wav('pauses.wav', 12.5, (t) => (words.some(([a, b]) => t >= a && t < b) ? 0.3 * Math.sin(TAU * 440 * t) : 0.0005 * noise()));
// quiet speech-like tone (−26 dBFS) with one loud transient: normalising must not be capped by that peak
wav('quiet.wav', 8, (t, i) => 0.07 * Math.sin(TAU * 440 * t) * (0.6 + 0.4 * Math.sin(TAU * 0.5 * t)) + (i >= 2 * SR && i < 2 * SR + 40 ? 0.9 * Math.sin(TAU * 1000 * t) : 0));
wav('tone1k.wav', 4, (t) => 0.25 * Math.sin(TAU * 1000 * t));
wav('tone440.wav', 4, (t) => 0.5 * Math.sin(TAU * 440 * t));
wav('low100.wav', 3, (t) => 0.5 * Math.sin(TAU * 100 * t));
// loud and quiet alternating every 2 s (0.8 and 0.08: 20 dB apart)
wav('dyn.wav', 8, (t) => (Math.floor(t / 2) % 2 ? 0.08 : 0.8) * Math.sin(TAU * 440 * t));
wav('song.wav', 45, (t) => 0.3 * Math.sin(TAU * 330 * t) + 0.2 * Math.sin(TAU * 495 * t));
const F = (n) => path.join(fix, n);

/* ---------------- measurements */
function pcm(file, t0 = 0, t1 = null, af = null) {
  const args = ['-v', 'error', '-ss', String(t0), ...(t1 != null ? ['-t', String(t1 - t0)] : []), '-i', file, '-af', `${af ? af + ',' : ''}pan=mono|c0=0.5*c0+0.5*c1`, '-ar', String(SR), '-f', 'f32le', '-'];
  const r = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
}
const rmsOf = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };
const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
const bandRms = (file, t0, t1, af) => rmsOf(pcm(file, t0, t1, af));
function freqOf(file, t0, t1) {
  const x = pcm(file, t0, t1);
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / ((x.length - 1) / SR);
}
function ebur(file, upmix = false) {
  const r = spawnSync('ffmpeg', ['-nostats', '-i', file, '-af', `${upmix ? 'pan=stereo|c0=c0|c1=c0,' : ''}ebur128=peak=true`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const sum = r.slice(r.lastIndexOf('Summary'));
  const I = sum.match(/I:\s+(-?[\d.]+) LUFS/), P = sum.match(/Peak:\s+(-?[\d.inf]+) dBFS/);
  return { I: I ? Number(I[1]) : NaN, TP: P ? Number(P[1]) : NaN };
}

const b = await launch({ width: 1440, height: 960, downloads: dl });
const E = (expr) => b.editor(expr);
const exportAs = exporter(b, dl, work);
const st = () => b.state();

async function fresh() {
  const s = await st();
  if (s.tracks.length || Object.keys(s.sources || {}).length) {
    await b.ev(`document.querySelector('[data-id=new]').click(); true`);
    await sleep(200);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click(); true`);
    await sleep(300);
  }
}
async function open(...names) {
  const before = (await st()).tracks.length;
  await b.setFiles(names.map(F));
  await b.waitFor(`window.__edMount.oxiAudio.state.tracks.length === ${before + names.length}`, 30000, `${names.join(',')} to open`);
  for (let i = 0, last = -1; i < 40; i++) { const p = (await E('E.view')).pps; if (p === last) break; last = p; await sleep(120); }
}
const settle = async (ms = 60000) => { await sleep(450); await b.waitFor('window.__edMount.oxiAudio.busy === 0', ms, 'clean-up and stretch jobs'); };
const insp = (sel) => `document.querySelector('.ed-audio-insp ${sel}')`;
const setSlider = (label, v) => b.ev(`(() => { const s = ${insp(`input[aria-label="${label}"]`)}; s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return s.value; })()`);
const tick = (label, on = true) => b.ev(`(() => { const c = ${insp(`input[aria-label="${label}"]`)}; if (c.checked !== ${on}) c.click(); return c.checked; })()`);
const choose = (label, v) => b.ev(`(() => { const s = ${insp(`select[aria-label="${label}"]`)}; s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
const inspBtn = (text) => b.ev(`(() => { const x = [...document.querySelectorAll('.ed-audio-insp button')].find((n) => n.textContent.trim() === ${JSON.stringify(text)}); if (!x) return false; x.click(); return true; })()`);
const selectFirstClip = () => b.ev(`(() => { const E = window.__edMount.oxiAudio; return true; })()`).then(async () => { const r = await b.rect('.ed-audio-lanecv', 0); const v = await E('E.view'); const c = (await st()).tracks[0].clips[0]; await b.click(r.x + (c.start + 0.3 - v.t0) * v.pps, r.y + 60); });
/** Untick normalisation and edge fades in the export dialog (presets leave them on, and the dialog remembers). */
async function plainExport() {
  await b.ev(`document.querySelector('[data-id=export]').click(); true`);
  await b.waitFor('document.querySelector("dialog.ed-audio-dlg[open] .ed-audio-presets")', 5000, 'export dialog');
  await b.ev(`(() => { for (const l of ['Normalize loudness', 'Fade the edges']) { const c = document.querySelector('dialog[open] input[aria-label="' + l + '"]'); if (c.checked) c.click(); } document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); return true; })()`);
  await sleep(150);
}
/** Drag a time range with the range tool on track `ti`. */
async function selectRange(a, z, ti = 0, steps = 16) {
  await b.key('r');
  const r = await b.rect('.ed-audio-lanecv', ti), v = await E('E.view');
  const x = (t) => r.x + (t - v.t0) * v.pps;
  await b.drag(x(a), r.y + 60, x(z), r.y + 60, steps);
  await b.key('v');
  return E('E.selection.range');
}

try {
  await b.goto(base, 1500);
  await b.mountEditor();

  /* ================= 1. noise reduction, automatic profile */
  await open('noisy.wav');
  await selectFirstClip();
  const rawGap = bandRms(F('noisy.wav'), 1.6, 1.95), rawTone = bandRms(F('noisy.wav'), 1.1, 1.4);
  await tick('Reduce noise');
  await settle();
  let r = await exportAs('wav', { ch: 1 });
  const nrGap = bandRms(r.file, 1.6, 1.95), nrTone = bandRms(r.file, 1.1, 1.4);
  check(db(rawGap) - db(nrGap) >= 10, 'Noise reduction (automatic profile) takes the hiss in the pauses down by 10 dB or more', `${db(rawGap).toFixed(1)} → ${db(nrGap).toFixed(1)} dBFS`);
  check(Math.abs(db(nrTone) - db(rawTone)) < 1, 'Noise reduction keeps the level of the tone (within 1 dB)', `${db(rawTone).toFixed(2)} → ${db(nrTone).toFixed(2)} dBFS`);

  /* ================= 2. noise reduction with a learned profile (range tool, Learn noise) */
  const rg = await selectRange(0.1, 0.9);
  check(rg && near(rg.a, 0.1, 0.05) && near(rg.b, 0.9, 0.05), 'the range tool selects 0.1–0.9 s of pure noise', JSON.stringify(rg));
  check(await inspBtn('Learn noise'), 'the selection panel offers Learn noise');
  await sleep(200);
  await b.key('Escape');
  let s = await st();
  const prof = s.tracks[0].clips[0].fx.nr;
  check(prof.on && prof.profile && s.noise[prof.profile] && s.noise[prof.profile].db.length > 500, 'Learn noise stores a profile and turns noise reduction on for the track', `bins=${prof.profile ? s.noise[prof.profile].db.length : 0}`);
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const lpGap = bandRms(r.file, 1.6, 1.95), lpTone = bandRms(r.file, 1.1, 1.4);
  check(db(rawGap) - db(lpGap) >= 12 && Math.abs(db(lpTone) - db(rawTone)) < 1, 'with the learned profile: hiss −12 dB or more, tone level kept', `gap ${db(lpGap).toFixed(1)} dBFS, tone ${db(lpTone).toFixed(2)} dBFS`);
  // undo goes back to the raw sound
  await b.key('z', { mods: 4 }); await b.key('z', { mods: 4 });
  await sleep(300);
  s = await st();
  check(!s.tracks[0].clips[0].fx.nr.on, 'undo turns noise reduction off again', JSON.stringify(s.tracks[0].clips[0].fx.nr));

  /* ================= 3. de-click */
  await fresh(); await open('clicks.wav'); await selectFirstClip();
  const pkRaw = peakDb(F('clicks.wav'));
  await tick('Remove clicks and pops');
  await settle();
  await sleep(300);
  const stat = await b.ev(`(document.querySelector('.ed-audio-fxstat') || {}).textContent || ''`);
  r = await exportAs('wav', { ch: 1 });
  const pkFix = peakDb(r.file);
  // the clean tone: the residual after removing a fitted 300 Hz sine
  const x = pcm(r.file, 0.1, 3.9);
  let sc = 0, cc = 0; for (let i = 0; i < x.length; i++) { const t = (i + 0.1 * SR) / SR; sc += x[i] * Math.sin(TAU * 300 * t); cc += x[i] * Math.cos(TAU * 300 * t); }
  const A = (2 * sc) / x.length, Bc = (2 * cc) / x.length;
  let worst = 0; for (let i = 0; i < x.length; i++) { const t = (i + 0.1 * SR) / SR; worst = Math.max(worst, Math.abs(x[i] - A * Math.sin(TAU * 300 * t) - Bc * Math.cos(TAU * 300 * t))); }
  check(pkRaw > -6 && pkFix < -9.5, 'De-click: the clicks are gone (peak back to the 0.3 tone)', `peak ${pkRaw} → ${pkFix} dBFS`);
  check(worst < 0.03, 'De-click: the repaired tone stays within 0.03 of a clean sine', `worst residual ${worst.toFixed(4)}`);
  check(/repaired (1[89]|2[0-2]) clicks/.test(stat), 'the inspector reports how many clicks were repaired', `"${stat}"`);

  /* ================= 4. de-ess */
  await fresh(); await open('sibilant.wav'); await selectFirstClip();
  await tick('Soften harsh “s” sounds (de-ess)');
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const sRaw = bandRms(F('sibilant.wav'), 0.02, 0.13, 'highpass=f=4000:p=2,highpass=f=4000:p=2'), sFix = bandRms(r.file, 0.02, 0.13, 'highpass=f=4000:p=2,highpass=f=4000:p=2');
  const vRaw = bandRms(F('sibilant.wav'), 0.2, 0.45, 'lowpass=f=1000'), vFix = bandRms(r.file, 0.2, 0.45, 'lowpass=f=1000');
  check(db(sRaw) - db(sFix) >= 6, 'De-ess: the 7 kHz "s" is 6 dB or more quieter', `${db(sRaw).toFixed(1)} → ${db(sFix).toFixed(1)} dBFS`);
  check(Math.abs(db(vFix) - db(vRaw)) < 0.5, 'De-ess: the 200 Hz voice is untouched', `${db(vRaw).toFixed(2)} → ${db(vFix).toFixed(2)} dBFS`);

  /* ================= 5. EQ: drag a dot on the curve; a preset */
  await fresh(); await open('tone1k.wav'); await selectFirstClip();
  await b.ev(`${insp('.ed-audio-eqcv')}.scrollIntoView({ block: 'center' }); true`);
  await sleep(150);
  const cv = await b.rect('.ed-audio-insp .ed-audio-eqcv');
  const fx = (f) => cv.x + (Math.log(f / 20) / Math.log(1000)) * cv.w, gy = (g) => cv.y + 75 - (g / 18) * 65;
  await b.drag(fx(400), gy(0), fx(1000), gy(12), 14);
  s = await st();
  const band = s.tracks[0].clips[0].eq.bands[2];
  check(near(Math.log2(band.f / 1000), 0, 0.15) && near(band.g, 12, 1), 'dragging EQ dot 3 moves it to 1 kHz, +12 dB', `f=${band.f} g=${band.g}`);
  await sleep(200);
  r = await exportAs('wav', { ch: 1 });
  const eqGain = db(rms(r.file, 0.5, 3.5)) - db(rms(F('tone1k.wav'), 0.5, 3.5));
  check(near(eqGain, band.g, 1), 'the exported 1 kHz tone is louder by the band gain', `+${eqGain.toFixed(2)} dB (band ${band.g} dB)`);
  const label = await b.ev(`${insp('.ed-audio-eqcv')}.getAttribute('aria-label')`);
  check(/Low mid \+1[12]\.\d dB at 1(\.0+)? kHz/.test(label), 'the EQ curve describes itself to screen readers', `"${label}"`);
  await fresh(); await open('low100.wav'); await selectFirstClip();
  await choose('EQ preset', 'phone');
  await sleep(200);
  r = await exportAs('wav', { ch: 1 });
  const ref100 = db(rms(F('low100.wav'), 0.5, 2.5));
  check(db(rms(r.file, 0.5, 2.5)) - ref100 < -15, 'EQ preset Telephone removes a 100 Hz tone (−15 dB or more)', `${(db(rms(r.file, 0.5, 2.5)) - ref100).toFixed(1)} dB`);

  /* ================= 6. fade shapes and pitch */
  await fresh(); await open('tone440.wav'); await selectFirstClip();
  await setSlider('Fade in', 2);
  await choose('Fade in shape', 'exp');
  r = await exportAs('wav', { ch: 1 });
  const ref440 = db(rms(F('tone440.wav'), 1, 3));
  const midExp = db(rms(r.file, 0.98, 1.02)) - ref440;
  await choose('Fade in shape', 'equal');
  r = await exportAs('wav', { ch: 1 });
  const midEq = db(rms(r.file, 0.98, 1.02)) - ref440;
  await choose('Fade in shape', 'linear');
  r = await exportAs('wav', { ch: 1 });
  const midLin = db(rms(r.file, 0.98, 1.02)) - ref440;
  check(near(midExp, -30.3, 2) && near(midEq, -3.0, 0.6) && near(midLin, -6.0, 0.6), 'fade shapes halfway through: exponential −30 dB, equal power −3 dB, linear −6 dB', `${midExp.toFixed(1)} / ${midEq.toFixed(1)} / ${midLin.toFixed(1)} dB`);
  await setSlider('Fade in', 0);
  await setSlider('Pitch', 12);
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const f2 = freqOf(r.file, 0.5, 3.5);
  check(near(f2, 880, 6) && near(probe(r.file).duration, 4, 0.03), 'Pitch +12 semitones: 440 Hz becomes 880 Hz and the length stays 4 s', `${f2.toFixed(1)} Hz, ${probe(r.file).duration.toFixed(3)} s`);
  await setSlider('Pitch', -5);
  await setSlider('Speed', 1.25);
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const f3 = freqOf(r.file, 0.4, 2.8), want3 = 440 * Math.pow(2, -5 / 12);
  check(near(f3, want3, 4) && near(probe(r.file).duration, 3.2, 0.03), 'Pitch −5 with Speed 1.25× (keep pitch): 329.6 Hz, 3.2 s', `${f3.toFixed(1)} Hz, ${probe(r.file).duration.toFixed(3)} s`);

  /* ================= 7. track compressor and its gain-reduction meter */
  await fresh(); await open('dyn.wav');
  await b.ev(`document.querySelector('.ed-audio-tname').click(); true`);
  await sleep(200);
  await tick('Compress');
  await setSlider('Compressor threshold', -30); await setSlider('Ratio', 8); await setSlider('Attack', 2);
  r = await exportAs('wav', { ch: 1 });
  const loud = db(rms(r.file, 0.6, 1.8)), quietL = db(rms(r.file, 2.6, 3.8));
  check(loud - quietL < 12 && loud - quietL > 2, 'Compressor: a 20 dB difference between loud and quiet shrinks below 12 dB', `${(loud - quietL).toFixed(1)} dB`);
  const onset = pcm(r.file, 0, 0.05);
  let first = -1; for (let i = 0; i < onset.length; i++) if (Math.abs(onset[i]) > 0.05) { first = i; break; }
  check(first >= 0 && first < 0.002 * SR, 'Compressor: a compressed track is not delayed (look-ahead compensated)', `first sound at ${(first / SR * 1000).toFixed(2)} ms`);
  await b.key(' ');
  let grMax = 0;
  for (let i = 0; i < 12; i++) { await sleep(100); grMax = Math.max(grMax, Number(await b.ev(`(document.querySelector('.ed-audio-gr') || {}).getAttribute?.('aria-valuenow') || 0`))); }
  await b.key(' ');
  check(grMax > 5, 'the gain-reduction meter moves while playing', `max ${grMax} dB`);

  /* ================= 8. master limiter, loudness analysis, presets */
  await fresh(); await open('tone440.wav');
  await b.key('Escape'); await b.key('Escape'); await sleep(200);
  await setSlider('Master volume', 10);
  await tick('Limit peaks');
  await setSlider('Ceiling', -1);
  r = await exportAs('wav', { ch: 1 });
  const lim = ebur(r.file);
  check(lim.TP <= -0.8 && lim.TP > -2, 'Master limiter: +10 dB on a −6 dBFS tone stays under the −1 dBTP ceiling', `true peak ${lim.TP} dBTP`);
  await setSlider('Master volume', 0);
  await tick('Limit peaks', false);
  await fresh(); await open('quiet.wav');
  await b.key('Escape'); await b.key('Escape'); await sleep(150);
  await inspBtn('Analyze loudness');
  await b.waitFor(`/LUFS/.test((document.querySelector('.ed-audio-loud') || {}).textContent || '')`, 30000, 'loudness readout');
  const shown = await b.ev(`document.querySelector('.ed-audio-loud').textContent`);
  const ref = ebur(F('quiet.wav'), true); // a mono file plays on both speakers
  const shownI = Number((shown.match(/(-?\d+\.\d) LUFS integrated/) || [])[1]);
  check(near(shownI, ref.I, 0.3), 'Analyze loudness matches ffmpeg ebur128', `editor ${shownI} LUFS, ffmpeg ${ref.I} LUFS`);
  // preset: music streaming (−14 LUFS, WAV); the transient would cap a plain peak normaliser near −23 LUFS
  async function exportPreset(id, extra = {}) {
    const keep = path.join(work, `k-${Date.now()}`); fs.mkdirSync(keep, { recursive: true });
    for (const n of fs.existsSync(dl) ? fs.readdirSync(dl) : []) fs.renameSync(path.join(dl, n), path.join(keep, n));
    await b.ev(`document.querySelector('[data-id=export]').click(); true`);
    await b.waitFor('document.querySelector("dialog.ed-audio-dlg[open] .ed-audio-presets")', 5000, 'export dialog');
    await b.ev(`document.querySelector('dialog[open] .ed-audio-preset[data-p=${id}]').click(); true`);
    if (extra.scope) await b.ev(`document.querySelector('dialog[open] [aria-label="What to export"] button[data-v=${extra.scope}]').click(); true`);
    const fmt = await b.ev(`document.querySelector('dialog[open] [aria-label=Format] button[aria-pressed=true]').dataset.v`);
    await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-primary').click(); true`);
    await b.waitFor('!document.querySelector("dialog[open] .ed-audio-exp") || /failed/i.test(document.querySelector("dialog[open] .ed-audio-exp").textContent)', 120000, `${id} export`);
    const failed = await b.ev(`(() => { const n = document.querySelector('dialog[open] .ed-audio-exp'); return n && /failed/i.test(n.textContent) ? n.textContent : ''; })()`);
    if (failed) { await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); true`); return { failed, fmt }; }
    let file = null;
    for (let i = 0; i < 100 && !file; i++) { await sleep(100); const f = (fs.existsSync(dl) ? fs.readdirSync(dl) : []).filter((n) => !n.endsWith('.crdownload')); if (f.length) file = path.join(dl, f[0]); }
    return { file, fmt, last: await E('E.lastExport && { name: E.lastExport.name, note: E.lastExport.note, files: E.lastExport.files }') };
  }
  r = await exportPreset('stream');
  const st14 = r.file ? ebur(r.file) : {};
  check(r.file && /\.wav$/.test(r.file) && near(st14.I, -14, 0.5) && st14.TP <= -0.8, 'Preset Music streaming: −14 LUFS integrated, true peak under −1 dBTP (limited, not capped by the transient)', `${st14.I} LUFS, ${st14.TP} dBTP; ${r.last && r.last.note}`);
  r = await exportPreset('podcast');
  const pc = r.file ? ebur(r.file) : {};
  check(r.file && near(pc.I, -16, 0.7) && pc.TP <= -0.3, `Preset Podcast (${r.fmt}): −16 LUFS`, `${pc.I} LUFS, ${pc.TP} dBTP, ${r.file ? path.basename(r.file) : r.failed}`);

  await plainExport();

  /* ================= 9. shorten pauses */
  await fresh(); await open('pauses.wav');
  await b.key('Escape'); await b.key('Escape'); await sleep(150);
  await inspBtn('Shorten pauses…');
  await b.waitFor('document.querySelector("dialog[open] input[aria-label=\'Pauses longer than (seconds)\']")', 5000, 'pause dialog');
  await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
  await b.waitFor(`window.__toasts.some((t) => /Shortened/.test(t))`, 30000, 'pauses shortened');
  s = await st();
  const newDur = Math.max(...s.tracks.flatMap((t) => t.clips.map((c) => c.start + c.srcDur / c.speed)));
  // pauses 2.0, 1.5, 3.0 s become 0.4 s; the 0.5 s pause and the 0.5 s tail stay (−40 dB, longer than 0.8 s)
  const want = 12.5 - (2.0 - 0.4) - (1.5 - 0.4) - (3.0 - 0.4);
  check(near(newDur, want, 0.08), 'Shorten pauses: 2.0, 1.5 and 3.0 s pauses become 0.4 s; the 0.5 s one stays', `${newDur.toFixed(3)} s (want ${want.toFixed(2)})`);
  r = await exportAs('wav', { ch: 1 });
  const wordsOk = [[0.2, 0.8], [1.6, 2.2], [3.1, 3.7]].every(([a, z]) => rms(r.file, a, z) > 0.08) && rms(r.file, 1.1, 1.3) < 0.01;
  check(wordsOk, 'after shortening, the words are intact and in order');

  /* ================= 10. regions and markers: batch export as a zip */
  await fresh(); await open('tone440.wav');
  await selectRange(0.5, 1.5);
  await b.key('M', { mods: 8, text: 'M' });
  await selectRange(2.0, 3.5);
  await b.key('M', { mods: 8, text: 'M' });
  s = await st();
  check(s.markers.filter((m) => m.end != null).length === 2, '⇧M adds the range as a region', JSON.stringify(s.markers.map((m) => [m.t.toFixed(2), m.end && m.end.toFixed(2)])));
  r = await exportAs('wav', { scope: 'regions', ch: 1 });
  const unz = path.join(work, 'unz'); fs.rmSync(unz, { recursive: true, force: true }); fs.mkdirSync(unz);
  const zr = r.file ? spawnSync('unzip', ['-o', '-q', r.file, '-d', unz]) : { status: 1 };
  const parts = zr.status === 0 ? fs.readdirSync(unz).sort() : [];
  const durs = parts.map((n) => probe(path.join(unz, n)).duration);
  check(/\.zip$/.test(r.file || '') && parts.length === 2 && near(durs[0], 1, 0.02) && near(durs[1], 1.5, 0.02), 'Export each region: a zip with one WAV per region, the right lengths', `${parts.join(', ')} → ${durs.map((d) => d.toFixed(3)).join(', ')}`);
  await b.key('Escape'); await b.key('Escape');
  await b.key('Home');
  for (let i = 0; i < 2; i++) { await b.ev(`(() => { const E = window.__edMount.oxiAudio; return true; })()`); }
  // markers at 1 s and 2.5 s (Home, then the ruler)
  const rr = await b.rect('.ed-audio-ruler'), vv = await E('E.view');
  await b.click(rr.x + (1 - vv.t0) * vv.pps, rr.y + 20); await b.key('m');
  await b.click(rr.x + (2.5 - vv.t0) * vv.pps, rr.y + 20); await b.key('m');
  r = await exportAs('wav', { scope: 'markers', ch: 1 });
  fs.rmSync(unz, { recursive: true, force: true }); fs.mkdirSync(unz);
  const zr2 = r.file ? spawnSync('unzip', ['-o', '-q', r.file, '-d', unz]) : { status: 1 };
  const parts2 = zr2.status === 0 ? fs.readdirSync(unz).sort() : [];
  const durs2 = parts2.map((n) => probe(path.join(unz, n)).duration);
  check(parts2.length === 3 && near(durs2.reduce((a, c) => a + c, 0), 4, 0.03), 'Split at markers: three files that add up to the project', `${parts2.join(', ')} → ${durs2.map((d) => d.toFixed(3)).join(', ')}`);

  /* ================= 11. ringtone preset and M4A */
  await fresh(); await open('song.wav');
  r = await exportPreset('ring');
  const rp = r.file ? probe(r.file) : {};
  const aac = await E('E.aac');
  const head = r.file ? rms(r.file, 0, 0.02) : 1, mid = r.file ? rms(r.file, 10, 12) : 0;
  check(r.file && near(rp.duration, 30, 0.06) && (aac ? /\.m4r$/.test(r.file) && rp.codec === 'aac' : true) && head < mid * 0.2, `Ringtone preset: 30 s, faded in, ${aac ? 'M4R (AAC)' : r.fmt}`, `${r.file ? path.basename(r.file) : r.failed} ${rp.codec} ${rp.duration} s, start ${head.toFixed(3)} vs ${mid.toFixed(3)}`);
  await plainExport();
  if (aac) {
    await fresh(); await open('tone440.wav');
    r = await exportAs('m4a', { ch: 1 });
    const mp = r.file ? probe(r.file) : {};
    const lvl = r.file ? db(rms(r.file, 1, 3)) - ref440 : -99;
    const on = r.file ? pcm(r.file, 0, 0.05) : [];
    let k0 = -1; for (let i = 0; i < on.length; i++) if (Math.abs(on[i]) > 0.1) { k0 = i; break; }
    check(mp.codec === 'aac' && near(mp.duration, 4, 0.03) && near(lvl, 0, 0.5) && k0 >= 0 && k0 < 0.003 * SR, 'M4A (AAC): right codec, length, level, and no encoder delay at the start', `${mp.codec} ${mp.duration} s, ${lvl.toFixed(2)} dB, first sound ${(k0 / SR * 1000).toFixed(2)} ms`);
  } else check(true, 'M4A: this browser has no AAC encoder, so the format is hidden');

  /* ================= 12. range operations: split into clips, fade in over a range */
  await fresh(); await open('tone440.wav');
  await selectRange(1, 2);
  await b.key('i');
  s = await st();
  const sel = await E('E.selection');
  check(s.tracks[0].clips.length === 3 && sel.clips.length === 1, 'I splits the range into its own clip and selects it', `${s.tracks[0].clips.length} clips, ${sel.clips.length} selected`);
  await setSlider('Gain', -12);
  r = await exportAs('wav', { ch: 1 });
  check(near(db(rms(r.file, 1.2, 1.8)) - ref440, -12, 0.3) && near(db(rms(r.file, 2.3, 3.5)) - ref440, 0, 0.3), 'an effect on the split-off clip changes only the range', `${(db(rms(r.file, 1.2, 1.8)) - ref440).toFixed(2)} dB inside, ${(db(rms(r.file, 2.3, 3.5)) - ref440).toFixed(2)} dB after`);
  await fresh(); await open('tone440.wav');
  const fadeRg = await selectRange(0, 2);
  await inspBtn('Fade in');
  await b.key('Escape'); // the range stays selected after a fade; export the whole project
  r = await exportAs('wav', { ch: 1 });
  const fq = db(rms(r.file, 0.95, 1.05)) - ref440;
  check(near(fq, -6, 0.7) && near(db(rms(r.file, 2.5, 3.5)) - ref440, 0, 0.3), 'Fade in over a selection: half level halfway, full level after', `${fq.toFixed(2)} dB at 1 s, ${(db(rms(r.file, 2.5, 3.5)) - ref440).toFixed(2)} dB after; range ${JSON.stringify(fadeRg)} clips ${JSON.stringify((await st()).tracks[0].clips.map((c) => [+c.start.toFixed(3), +c.srcDur.toFixed(3), c.fadeIn, c.fadeOut]))}`);

  /* ================= 13. spectrogram */
  await fresh(); await open('tone440.wav');
  await b.key('g');
  await b.waitFor('window.__edMount.oxiAudio.specReady()', 30000, 'spectrogram');
  await sleep(300);
  const spec = await b.ev(`(() => {
    const cv = document.querySelector('.ed-audio-lanecv'), g = cv.getContext('2d'), d = window.devicePixelRatio || 1;
    const yT = 4 + 17, yB = cv.height / d - 4, rows = 96, nyq = 24000;
    const yOf = (f) => yB - ((Math.log(f / 40) / Math.log(nyq / 40)) * rows + 0.5) / rows * (yB - yT);
    const lum = (y) => { const p = g.getImageData(Math.round(200 * d), Math.round(y * d), 1, 1).data; return 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]; };
    return { at440: lum(yOf(440)), at5k: lum(yOf(5000)), pressed: document.querySelector('[data-id=spec]').getAttribute('aria-pressed') };
  })()`);
  check(spec.pressed === 'true' && spec.at440 > spec.at5k + 60, 'G shows the spectrogram: the 440 Hz row is bright, 5 kHz is dark', JSON.stringify(spec));
  await b.key('g');

  /* ================= 14. recording (a test tone stands in for the microphone) */
  await fresh();
  await b.ev(`(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 440; const g = ac.createGain(); g.gain.value = 0.5;
      const d = ac.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); window.__recAc = ac; return d.stream;
    }; return true; })()`);
  await b.key('R', { mods: 8, text: 'R' });
  await b.waitFor('window.__edMount.oxiAudio.recording && window.__edMount.oxiAudio.recording.seconds > 0.3', 10000, 'recording to start');
  await sleep(1300);
  const lvlRec = Number(await b.ev(`document.querySelector('.ed-audio-rec__lvl').getAttribute('aria-valuenow')`));
  await b.key('R', { mods: 8, text: 'R' });
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 10000, 'recorded track');
  s = await st();
  const rc = s.tracks[0].clips[0];
  check(/Recording 1/.test(s.tracks[0].name) && rc.srcDur > 1.2 && rc.srcDur < 3, 'Recording adds a track with the take at the playhead', `${s.tracks[0].name}: ${rc.srcDur.toFixed(2)} s`);
  check(lvlRec > -12 && lvlRec <= 0, 'the input meter shows the level while recording', `${lvlRec} dB`);
  r = await exportAs('wav', { ch: 1 });
  const rf = freqOf(r.file, 0.2, Math.min(1.1, rc.srcDur - 0.1));
  check(near(rf, 440, 3) && rms(r.file, 0.2, 1) > 0.05, 'the recorded take holds the 440 Hz input', `${rf.toFixed(1)} Hz, rms ${rms(r.file, 0.2, 1).toFixed(3)}`);
  await b.ev(`window.__recAc && window.__recAc.close(); true`);

  /* ================= 15. a session saved before these features opens and plays */
  await fresh();
  await sleep(1200); // the empty project's own save lands first
  await b.ev(`new Promise((res, rej) => {
    const n = 48000, h = 44, buf = new ArrayBuffer(h + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(h + i * 2, Math.round(16000 * Math.sin(2 * Math.PI * 100 * i / 48000)), true);
    const state = { name: 'Old project', rate: 48000, masterDb: 0, markers: [], sources: { s1: { id: 's1', name: 'old.wav', frames: n, ch: 1 } },
      tracks: [{ id: 't1', name: 'Old', vol: 0, pan: 0, mute: false, solo: false, color: 0, clips: [{ id: 'c1', src: 's1', name: 'old', start: 0, srcIn: 0, srcDur: 1, speed: 1, keepPitch: true, gainDb: 0, fadeIn: 0, fadeOut: 0, reverse: false, norm: 0, eq: { low: -18, mid: 0, high: 0 }, gate: { on: false, thr: -45 } }] }] };
    const rq = indexedDB.open('oxibench-audio-editor', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
    rq.onsuccess = () => { const tx = rq.result.transaction('kv', 'readwrite'); const kv = tx.objectStore('kv'); kv.clear(); kv.put({ v: 1, state, view: { pps: 80, t0: 0 }, playPos: 0 }, 'session'); kv.put({ name: 'old.wav', bytes: buf }, 'src:s1'); tx.oncomplete = () => { rq.result.close(); res(true); }; tx.onerror = () => rej(tx.error); };
    rq.onerror = () => rej(rq.error);
  })`);
  await b.unmountEditor();
  await b.ev(`for (const s of [sessionStorage, localStorage]) s.removeItem('oxi.last.audio'); true`); // as before the update: nothing says what was open
  await b.mountEditor();
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 15000, 'old session');
  s = await st();
  const oc = s.tracks[0].clips[0];
  check(Array.isArray(oc.eq.bands) && oc.eq.bands[1].t === 'lowshelf' && oc.eq.bands[1].g === -18 && oc.fx && oc.fx.nr && s.tracks[0].comp && s.limiter, 'an old session is upgraded: its 3-band EQ becomes the low shelf of the new EQ', JSON.stringify(oc.eq.bands[1]));
  r = await exportAs('wav', { ch: 1 });
  check(r.file && rms(r.file, 0.2, 0.8) < rms(F('tone440.wav'), 1, 3) * 0.3, 'the upgraded EQ still sounds the same (100 Hz cut)', r.file ? `rms ${rms(r.file, 0.2, 0.8).toFixed(4)}` : r.failed);

  /* ================= 16. a slow drag selects the whole range: its end must not snap to its own last position */
  await fresh(); await open('tone440.wav');
  const slow = await selectRange(0.5, 2.5, 0, 160);
  const spp = (await E('E.view')).pps; // within 1.5 px of where the pointer let go
  check(slow && Math.abs(slow.a - 0.5) * spp < 1.5 && Math.abs(slow.b - 2.5) * spp < 1.5, 'a slow, fine-stepped range drag ends where the pointer lets go (no sticky snap to itself)', `${JSON.stringify(slow)} at ${spp.toFixed(1)} px/s`);
  await b.key('Escape');

  /* ================= 17. phone: hold, then drag selects a range (no tool switch); the EQ dots work by touch */
  const p = await launch({ width: 390, height: 844, mobile: true });
  try {
    const T = (type, pts) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
    await p.goto(base, 1500);
    await p.mountEditor();
    await p.setFiles([F('tone440.wav')]);
    await p.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 20000, 'phone open');
    await sleep(800);
    const L = await p.rect('.ed-audio-lanecv'), pv = await p.editor('E.view');
    const px = (t) => L.x + (t - pv.t0) * pv.pps;
    await T('touchStart', [[px(0.5), L.y + 70]]);
    await sleep(650);
    const menu = await p.ev(`!!document.querySelector('.ed-audio-menu')`);
    for (let i = 1; i <= 12; i++) { await sleep(16); await T('touchMove', [[px(0.5) + ((px(1.5) - px(0.5)) * i) / 12, L.y + 70]]); }
    await T('touchEnd', []); await sleep(300);
    const prg = await p.editor('E.selection.range');
    const menuAfter = await p.ev(`!!document.querySelector('.ed-audio-menu')`);
    check(menu && !menuAfter && prg && near(prg.a, 0.5, 0.06) && near(prg.b, 1.5, 0.06), 'phone: hold, then drag selects 0.5–1.5 s (the menu closes as the finger moves)', JSON.stringify(prg));
    // a plain long-press still leaves its menu open
    await T('touchStart', [[px(2.5), L.y + 70]]); await sleep(650); await T('touchEnd', []); await sleep(200);
    check(await p.ev(`!!document.querySelector('.ed-audio-menu')`), 'phone: a long-press without moving keeps its menu');
    // EQ by touch: tap the clip, open the sheet, drag dot 4 up
    await p.ev(`document.querySelector('.ed-audio-menu') && document.querySelector('.ed-audio-menu').remove(); true`);
    await T('touchStart', [[px(1), L.y + 60]]); await sleep(40); await T('touchEnd', []); await sleep(300);
    await p.ev(`document.querySelector('[data-id=insp]').click(); true`); await sleep(500);
    await p.ev(`document.querySelector('.ed-audio-insp .ed-audio-eqcv').scrollIntoView({ block: 'center' }); true`); await sleep(300);
    const cr = await p.rect('.ed-audio-insp .ed-audio-eqcv');
    const fx4 = cr.x + (Math.log(2500 / 20) / Math.log(1000)) * cr.w, y0 = cr.y + 75, y1 = cr.y + 75 - (9 / 18) * 65;
    await T('touchStart', [[fx4, y0]]);
    for (let i = 1; i <= 8; i++) { await sleep(16); await T('touchMove', [[fx4, y0 + ((y1 - y0) * i) / 8]]); }
    await T('touchEnd', []); await sleep(300);
    const g4 = (await p.state()).tracks[0].clips[0].eq.bands[3].g;
    check(near(g4, 9, 1), 'phone: dragging EQ dot 4 up by touch raises the high mid', `${g4} dB`);
    check(p.errors.length === 0, 'phone: no console errors', p.errors.join(' | '));
  } finally { await p.close(); }

  await sleep(300);
  console.log('console errors:', b.errors.length ? b.errors : 'none');
  check(b.errors.length === 0, 'no console errors');
} catch (e) {
  R.fails++;
  console.log('FAIL  script error:', e.stack || e);
  console.log('console errors:', b.errors);
} finally {
  await b.close();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
