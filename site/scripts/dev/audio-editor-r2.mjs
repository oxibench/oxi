// Audio editor, round 2: the volume line (drawn and typed), auto-duck, automatic crossfades, echo and reverb with
// their tails, stereo width and karaoke, the effect chain (order, on/off, bypass), the history list, ripple delete,
// tempo detection with the beat grid and snapping, tempo change that keeps the pitch, AudioWorklet recording from
// the empty screen, adaptive noise reduction and the shortcut sheet. Every effect is measured on a real export
// with ffmpeg; the last part runs on a 390×844 touch screen.
//
//   PORT=8380 node site/scripts/dev/audio-editor-r2.mjs [workDir]
// Fixtures are generated in code into a throwaway folder (removed at exit).
import { launch, sleep } from './audio-editor-lib.mjs';
import { exporter, makeReporter, near, probe } from './audio-editor-helpers.mjs';
import { scratchDir, workDir } from './editors-fixtures.mjs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { DSP } = createRequire(import.meta.url)(path.join(here, '../../editors/audio.js'));
const work = workDir(process.argv[2], 'audio-r2');
const fix = scratchDir('audio-r2-fx');
const dl = path.join(work, 'dl');
fs.rmSync(dl, { recursive: true, force: true });
const base = `http://localhost:${process.env.PORT || 8380}/?mode=simple`;
const R = makeReporter();
const { check } = R;

/* ---------------- fixtures (16-bit WAV, 48 kHz, fixed random seed) */
const SR = 48000;
let seed = 777;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
function wav(name, secs, fn, ch = 1) {
  const n = Math.round(secs * SR), buf = Buffer.alloc(44 + n * 2 * ch);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2 * ch, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2 * ch, 28); buf.writeUInt16LE(2 * ch, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2 * ch, 40);
  for (let i = 0; i < n; i++) { const v = fn(i / SR, i); for (let c = 0; c < ch; c++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((Array.isArray(v) ? v[c] : v) * 32767))), 44 + (i * ch + c) * 2); }
  fs.writeFileSync(path.join(fix, name), buf);
}
const TAU = 2 * Math.PI;
const S = (f, t) => Math.sin(TAU * f * t);
wav('tone6.wav', 6, (t) => 0.5 * S(440, t));
wav('music.wav', 12, (t) => 0.3 * S(220, t));
wav('voice.wav', 12, (t) => ((t >= 3 && t < 5) || (t >= 7 && t < 9) ? 0.3 * S(1000, t) : 0));
wav('ab.wav', 8, (t) => (t < 4 ? 0.4 * S(440, t) : 0.4 * S(660, t)));
wav('abc.wav', 8, (t) => 0.4 * S(t < 2 ? 440 : t < 4 ? 550 : 660, t));
// a 20 ms 1 kHz burst at 0.5 s, then silence
wav('burst.wav', 3, (t) => (t >= 0.5 && t < 0.52 ? 0.5 * S(1000, t) : 0));
// stereo: a centred 440 Hz "voice" and 80 Hz bass, 660 Hz only on the left, 880 Hz only on the right
wav('stereo.wav', 5, (t) => { const c = 0.3 * S(440, t) + 0.3 * S(80, t); return [c + 0.2 * S(660, t), c + 0.2 * S(880, t)]; }, 2);
// tone bursts (0.5 s on, 0.5 s off) after 1 s of pure hiss at −40 dBFS RMS
wav('noisy.wav', 8, (t) => (t >= 1 && (t % 1) < 0.5 ? 0.3 * S(440, t) : 0) + 0.01 * gauss());
// noise that rises from −50 to −26 dBFS over 10 s under the same bursts
wav('rising.wav', 10, (t) => Math.pow(10, (-50 + 2.4 * t) / 20) * gauss() + ((t % 1) < 0.5 ? 0.3 * S(440, t) : 0));
// 100 BPM clicks from 0.25 s over a quiet 220 Hz pad, 20 s
const beat = new Float32Array(20 * SR);
for (let b0 = 0.25; b0 < 20; b0 += 0.6) { const s = Math.round(b0 * SR); for (let i = 0; i < 2400 && s + i < beat.length; i++) beat[s + i] += 0.6 * gauss() * Math.exp(-(i / SR) * 60); }
wav('beat100.wav', 20, (t, i) => beat[i] + 0.1 * S(220, t));
wav('hit.wav', 1, (t) => (t < 0.05 ? 0.5 * S(3000, t) : 0));
const F = (n) => path.join(fix, n);

/* ---------------- measurements */
const chCache = {};
function pcm(file, t0 = 0, t1 = null, { ch = 'mix', af = null } = {}) {
  const mono = (chCache[file] ??= probe(file).channels) === 1;
  const pan = mono ? 'anull' : ch === 'l' ? 'pan=mono|c0=c0' : ch === 'r' ? 'pan=mono|c0=c1' : ch === 'side' ? 'pan=mono|c0=0.5*c0-0.5*c1' : 'pan=mono|c0=0.5*c0+0.5*c1';
  const args = ['-v', 'error', '-ss', String(t0), ...(t1 != null ? ['-t', String(t1 - t0)] : []), '-i', file, '-af', `${af ? af + ',' : ''}${pan}`, '-ar', String(SR), '-f', 'f32le', '-'];
  const r = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
}
const rmsOf = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };
const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
const lvl = (file, t0, t1, o) => db(rmsOf(pcm(file, t0, t1, o)));
/** Amplitude of one frequency in a window (a single-bin DFT). */
function amp(file, f, t0, t1, o) {
  const x = pcm(file, t0, t1, o);
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) { const a = (TAU * f * i) / SR; re += x[i] * Math.cos(a); im -= x[i] * Math.sin(a); }
  return (2 * Math.hypot(re, im)) / Math.max(1, x.length);
}
const ampDb = (...a) => db(amp(...a));
const peakIn = (file, t0, t1, o) => { let m = 0; for (const v of pcm(file, t0, t1, o)) m = Math.max(m, Math.abs(v)); return m; };
function freqOf(file, t0, t1, af) {
  const x = pcm(file, t0, t1, { af });
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / ((x.length - 1) / SR);
}
const onset = (file, thr = 0.05) => { const x = pcm(file); for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > thr) return i / SR; return -1; };

const b = await launch({ width: 1440, height: 960, downloads: dl });
const E = (expr) => b.editor(expr);
const exportAs = exporter(b, dl, work);
const st = () => b.state();

async function fresh() {
  const s = await st();
  if (s.tracks.length || Object.keys(s.sources || {}).length) {
    await b.ev(`document.querySelector('[data-id=new]').click(); true`);
    await sleep(200);
    if (await b.ev('!!document.querySelector("dialog[open] .ed-audio-primary")')) await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
    await sleep(300);
  }
}
async function open(...names) {
  const before = (await st()).tracks.length;
  await b.setFiles(names.map(F));
  await b.waitFor(`window.__edMount.oxiAudio.state.tracks.length === ${before + names.length}`, 30000, `${names.join(',')} to open`);
  for (let i = 0, last = -1; i < 40; i++) { const p = (await E('E.view')).pps; if (p === last) break; last = p; await sleep(120); }
}
const settle = async (ms = 90000) => { await sleep(450); await b.waitFor('window.__edMount.oxiAudio.busy === 0', ms, 'clean-up and stretch jobs'); };
const insp = (sel) => `document.querySelector('.ed-audio-insp ${sel}')`;
const setSlider = (label, v) => b.ev(`(() => { const s = ${insp(`input[aria-label="${label}"]`)}; s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return s.value; })()`);
const tick = (label, on = true) => b.ev(`(() => { const c = ${insp(`input[aria-label="${label}"]`)}; if (c.checked !== ${on}) c.click(); return c.checked; })()`);
const choose = (label, v) => b.ev(`(() => { const s = ${insp(`select[aria-label="${label}"]`)}; s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
const inspBtn = (text) => b.ev(`(() => { const x = [...document.querySelectorAll('.ed-audio-insp button')].find((n) => n.textContent.trim() === ${JSON.stringify(text)} || n.getAttribute('aria-label') === ${JSON.stringify(text)}); if (!x) return false; x.click(); return true; })()`);
const lane = async (ti = 0) => { const r = await b.rect('.ed-audio-lanecv', ti), v = await E('E.view'); return { r, x: (t) => r.x + (t - v.t0) * v.pps }; };
async function clickClip(t, ti = 0) { const { r, x } = await lane(ti); await b.click(x(t), r.y + 60); await sleep(150); }
async function seekTo(t) { const { r, x } = await lane(0); const ru = await b.rect('.ed-audio-ruler'); await b.click(ru.x + (x(t) - r.x), ru.y + 18); await sleep(120); }
async function projectPanel() {
  for (let i = 0; i < 3 && !(await b.ev(`!!${insp('input[aria-label="Crossfade overlapping clips"]')}`)); i++) {
    await b.key('Escape'); await sleep(150);
    await inspBtn('Loudness, limiter and regions'); await sleep(200);
  }
  return b.ev(`!!${insp('input[aria-label="Crossfade overlapping clips"]')}`);
}
const typeField = (label, v) => b.ev(`(() => { const s = ${insp(`input[aria-label="${label}"]`)}; s.focus(); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); s.blur(); return true; })()`);

try {
  await b.goto(base, 1500);
  await b.mountEditor();

  /* ================= 1. volume line: a point typed at the playhead, then the volume tool, then the history list */
  await open('tone6.wav');
  await clickClip(1);
  await seekTo(3);
  await setSlider('Level at the playhead', -12);
  let s = await st();
  let env = s.tracks[0].clips[0].env;
  check(env.length === 3 && env.some((p) => near(p.s, 3, 0.05) && p.db === -12), 'Level at the playhead −12 dB adds a point at 3 s between two 0 dB ends', JSON.stringify(env));
  let r = await exportAs('wav', { ch: 1 });
  const ref = db(0.5 / Math.SQRT2);
  let m3 = lvl(r.file, 2.97, 3.03) - ref, m15 = lvl(r.file, 1.47, 1.53) - ref, m59 = lvl(r.file, 5.85, 5.9) - ref;
  check(near(m3, -12, 0.7) && near(m15, -6, 0.7) && m59 > -1, 'Volume line: −12 dB at 3 s, −6 dB halfway (even in dB), back to 0 at the end', `${m3.toFixed(2)} / ${m15.toFixed(2)} / ${m59.toFixed(2)} dB`);
  // the volume tool: drag a new point down, then ⌥-click it away
  await b.key('e');
  check(await b.ev(`document.querySelector('[data-id="t-env"]').getAttribute('aria-pressed') === 'true'`), 'E picks the volume tool (its button shows pressed)');
  {
    const { r: L, x } = await lane(0);
    await b.drag(x(4.5), L.y + 50, x(4.5), L.y + 70, 8);
    await sleep(200);
    env = (await st()).tracks[0].clips[0].env;
    const p45 = env.find((p) => near(p.s, 4.5, 0.08));
    check(env.length === 4 && p45 && p45.db < -5, 'Volume tool: clicking the clip adds a point and dragging moves it down', p45 ? `${env.length} points, ${p45.db} dB at ${p45.s.toFixed(2)} s` : JSON.stringify(env));
    const yP = await b.ev(`(() => { return ${L.y} + (104 - 4) - ((${p45 ? p45.db : 0} + 60) / 72) * (104 - 4 - 21); })()`);
    await b.mouse('mouseMoved', x(4.5), yP, { buttons: 0 });
    await b.mouse('mousePressed', x(4.5), yP, { modifiers: 1 });
    await b.mouse('mouseReleased', x(4.5), yP, { modifiers: 1 });
    await sleep(200);
    check((await st()).tracks[0].clips[0].env.length === 3, '⌥-click on a point removes it');
  }
  await b.key('v');
  // History: ⇧H lists the steps; going back to "Add audio" removes the line; the last step brings it back
  await b.key('H', { mods: 8, text: 'H' });
  await sleep(250);
  const hist = await b.ev(`[...document.querySelectorAll('dialog[open] .ed-audio-hist__b')].map((x) => ({ t: x.textContent, cur: x.getAttribute('aria-current') }))`);
  check(hist.length >= 4 && /Start/.test(hist[0].t) && hist.some((h) => /Add audio/.test(h.t)) && hist.some((h) => /Level at the playhead/.test(h.t)) && hist[hist.length - 1].cur === 'step', '⇧H opens History: Start, Add audio, the volume steps, the last one current', hist.map((h) => h.t + (h.cur ? '*' : '')).join(' | '));
  await b.ev(`[...document.querySelectorAll('dialog[open] .ed-audio-hist__b')].find((x) => /Add audio/.test(x.textContent)).click(); true`);
  await sleep(300);
  check(!(await st()).tracks[0].clips[0].env.length, 'clicking “Add audio” in History goes back to before the volume line');
  await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__h button').click(); true`);
  r = await exportAs('wav', { ch: 1 });
  m3 = lvl(r.file, 2.97, 3.03) - ref;
  check(near(m3, 0, 0.3), 'export after going back in History: 3 s is at full level again', `${m3.toFixed(2)} dB`);
  await b.key('H', { mods: 8, text: 'H' });
  await sleep(250);
  await b.ev(`(() => { const l = [...document.querySelectorAll('dialog[open] .ed-audio-hist__b')]; l[l.length - 1].click(); return true; })()`);
  await sleep(300);
  await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__h button').click(); true`);
  r = await exportAs('wav', { ch: 1 });
  m3 = lvl(r.file, 2.97, 3.03) - ref;
  check(near(m3, -12, 0.7), 'jumping to the last step in History brings the −12 dB dip back', `${m3.toFixed(2)} dB`);
  await clickClip(1);
  check(await inspBtn('Clear the line'), 'the clip panel has Clear the line');
  await sleep(200);
  r = await exportAs('wav', { ch: 1 });
  m3 = lvl(r.file, 2.97, 3.03) - ref;
  check(!(await st()).tracks[0].clips[0].env.length && near(m3, 0, 0.3), 'Clear the line: no points left and 3 s is at full level', `${m3.toFixed(2)} dB`);

  /* ================= 2. auto-duck: music goes down 12 dB under the voice and back up in the gap */
  await fresh(); await open('music.wav', 'voice.wav');
  await b.ev(`document.querySelectorAll('.ed-audio-tname')[1].click(); true`);
  await sleep(200);
  check(await inspBtn('Duck the other tracks'), 'the voice track has Duck the other tracks');
  await b.waitFor(`window.__edMount.oxiAudio.state.tracks[0].clips[0].env.length > 2`, 20000, 'duck points');
  r = await exportAs('wav', { ch: 1 });
  const mFull = ampDb(r.file, 220, 1, 1.5), mUnder = ampDb(r.file, 220, 3.8, 4.3), mGap = ampDb(r.file, 220, 5.9, 6.2), mUnder2 = ampDb(r.file, 220, 8, 8.5), vKeep = ampDb(r.file, 1000, 3.8, 4.3);
  check(near(mUnder - mFull, -12, 1) && near(mUnder2 - mFull, -12, 1), 'Duck: the music is 12 dB lower under both voice parts', `${(mUnder - mFull).toFixed(2)} / ${(mUnder2 - mFull).toFixed(2)} dB`);
  check(near(mGap - mFull, 0, 1), 'Duck: the music comes back up in the 2 s gap between them', `${(mGap - mFull).toFixed(2)} dB`);
  check(near(vKeep, db(0.3), 0.3), 'Duck: the voice itself is untouched', `${vKeep.toFixed(2)} dB (want ${db(0.3).toFixed(2)})`);

  /* ================= 3. automatic crossfade where two clips overlap */
  await fresh(); await open('ab.wav');
  await clickClip(1); await seekTo(4); await b.key('s'); await sleep(200);
  await clickClip(6);
  await typeField('Start', '3');
  await sleep(200);
  s = await st();
  check(s.tracks[0].clips.length === 2 && s.tracks[0].clips.some((c) => near(c.start, 3, 0.001)), 'split at 4 s and the right clip moved to 3 s (1 s overlap)', s.tracks[0].clips.map((c) => c.start).join(', '));
  r = await exportAs('wav', { ch: 1 });
  const a440 = db(0.4), xa = ampDb(r.file, 440, 3.45, 3.55) - a440, xb = ampDb(r.file, 660, 3.45, 3.55) - a440;
  const xa0 = ampDb(r.file, 440, 2, 2.5) - a440, xb1 = ampDb(r.file, 660, 5, 5.5) - a440;
  check(near(xa, -3, 0.8) && near(xb, -3, 0.8), 'Crossfade: halfway through the overlap both clips sit at −3 dB (equal power)', `${xa.toFixed(2)} / ${xb.toFixed(2)} dB`);
  check(near(xa0, 0, 0.3) && near(xb1, 0, 0.3) && near(probe(r.file).duration, 7, 0.02), 'Crossfade: full level outside the overlap, 7 s long', `${xa0.toFixed(2)} / ${xb1.toFixed(2)} dB, ${probe(r.file).duration.toFixed(3)} s`);
  const xq = ampDb(r.file, 440, 3.9, 3.98) - a440, xq2 = ampDb(r.file, 660, 3.02, 3.1) - a440;
  check(xq < -12 && xq2 < -12, 'Crossfade: the outgoing clip is nearly gone at the end of the overlap, the incoming one at its start', `${xq.toFixed(1)} / ${xq2.toFixed(1)} dB`);
  check(await projectPanel(), 'the project panel has Crossfade overlapping clips');
  await tick('Crossfade overlapping clips', false);
  r = await exportAs('wav', { ch: 1 });
  const ya = ampDb(r.file, 440, 3.45, 3.55) - a440;
  check(near(ya, 0, 0.4), 'with Crossfade off both clips play at full level in the overlap', `${ya.toFixed(2)} dB`);

  /* ================= 4. echo: repeats at the delay, each one feedback × the last, and the project grows for them */
  await fresh(); await open('burst.wav');
  await clickClip(1.5);
  await tick('Echo');
  await setSlider('Delay', 400); await setSlider('Feedback', 50); await setSlider('Echo tone', 16000); await setSlider('Echo mix', 50);
  r = await exportAs('wav', { ch: 1 });
  const pd = peakIn(r.file, 0.49, 0.53), p1 = peakIn(r.file, 0.89, 0.93), p2 = peakIn(r.file, 1.29, 1.33), pGap = peakIn(r.file, 0.6, 0.85);
  check(near(db(p1) - db(pd), 0, 1.5) && near(db(p2) - db(p1), -6, 1.5) && pGap < 0.005, 'Echo 400 ms, 50 % feedback: first repeat at 0.9 s at the dry level, the second 6 dB lower at 1.3 s', `${(db(p1) - db(pd)).toFixed(2)} / ${(db(p2) - db(p1)).toFixed(2)} dB, gap peak ${pGap.toFixed(4)}`);
  check(near(probe(r.file).duration, 7, 0.06), 'Echo: the export runs on until the repeats die away (3 s clip → 7 s)', `${probe(r.file).duration.toFixed(3)} s`);
  await choose('Echo preset', 'slap');
  r = await exportAs('wav', { ch: 1 });
  const ps = peakIn(r.file, 0.585, 0.615), pz = peakIn(r.file, 0.53, 0.58);
  check(ps > 0.08 && pz < 0.01, 'Echo preset Slapback: one quick repeat 90 ms after the hit', `repeat ${ps.toFixed(3)}, between ${pz.toFixed(4)}`);

  /* ================= 5. reverb: a tail that decays at the room's rate, in stereo, and a longer export */
  await fresh(); await open('burst.wav');
  await clickClip(1.5);
  await choose('Reverb preset', 'hall');
  s = await st();
  check(s.tracks[0].clips[0].verb.on && s.tracks[0].clips[0].verb.decay === 2.6, 'Reverb preset Concert hall turns reverb on with a 2.6 s decay');
  r = await exportAs('wav', { ch: '0' });
  const pr = probe(r.file);
  const t1 = lvl(r.file, 0.7, 0.9), t2 = lvl(r.file, 1.7, 1.9), slope = t1 - t2, dryHit = peakIn(r.file, 0.49, 0.53);
  check(t1 > -45 && near(slope, 60 / 2.6, 7), 'Reverb: a tail after the hit that falls about 23 dB a second (60 dB in 2.6 s)', `${t1.toFixed(1)} dBFS at 0.8 s, ${slope.toFixed(1)} dB/s`);
  check(pr.channels === 2 && near(pr.duration, 3 + 2.6 + 0.025, 0.06) && dryHit > 0.3, 'Reverb: Auto export is stereo and runs on for the decay; the dry hit is still there', `${pr.channels} ch, ${pr.duration.toFixed(3)} s, dry peak ${dryHit.toFixed(2)}`);
  const lr = rmsOf(pcm(r.file, 0.7, 1.2, { ch: 'side' })) / rmsOf(pcm(r.file, 0.7, 1.2));
  check(lr > 0.3, 'Reverb: the two sides of the tail differ (a real stereo room)', `side/mid ${lr.toFixed(2)}`);

  /* ================= 6. stereo: karaoke takes out the middle and keeps the sides and the bass; width 0 is mono */
  await fresh(); await open('stereo.wav');
  await clickClip(1);
  await tick('Remove vocals (karaoke)');
  r = await exportAs('wav', { ch: 2 });
  const kc = ampDb(r.file, 440, 1, 3, { ch: 'l' }) - db(0.3), k660 = ampDb(r.file, 660, 1, 3, { ch: 'l' }) - db(0.2), k880 = ampDb(r.file, 880, 1, 3, { ch: 'r' }) - db(0.2), kb = ampDb(r.file, 80, 1, 3, { ch: 'l' }) - db(0.3);
  check(kc < -30 && near(k660, -3, 0.6) && near(k880, -3, 0.6), 'Karaoke: the centred 440 Hz drops more than 30 dB, the side-only 660/880 Hz stay (−3 dB)', `${kc.toFixed(1)} / ${k660.toFixed(2)} / ${k880.toFixed(2)} dB`);
  check(kb > -1.5, 'Karaoke with Keep the bass: the centred 80 Hz bass stays', `${kb.toFixed(2)} dB`);
  await tick('Keep the bass and kick', false);
  r = await exportAs('wav', { ch: 2 });
  const kb2 = ampDb(r.file, 80, 1, 3, { ch: 'l' }) - db(0.3);
  check(kb2 < -30, 'Karaoke without Keep the bass removes the centred bass too', `${kb2.toFixed(1)} dB`);
  await tick('Remove vocals (karaoke)', false);
  await setSlider('Width', 0);
  r = await exportAs('wav', { ch: 2 });
  const side0 = db(rmsOf(pcm(r.file, 1, 3, { ch: 'side' }))), mid0 = db(rmsOf(pcm(r.file, 1, 3)));
  check(side0 < mid0 - 60, 'Width 0 % folds to mono: left minus right is silent', `side ${side0.toFixed(1)} dB vs ${mid0.toFixed(1)} dB`);
  await setSlider('Width', 200);
  r = await exportAs('wav', { ch: 2 });
  const w660 = ampDb(r.file, 660, 1, 3, { ch: 'l' }) - db(0.2), w440 = ampDb(r.file, 440, 1, 3, { ch: 'l' }) - db(0.3);
  check(near(w660, 20 * Math.log10(1.5), 0.5) && near(w440, 0, 0.3), 'Width 200 %: the sides grow (+3.5 dB), the middle stays', `${w660.toFixed(2)} / ${w440.toFixed(2)} dB`);

  /* ================= 7. effect chain: the order of the gate and noise reduction changes the result; bypass */
  await fresh(); await open('noisy.wav');
  await clickClip(2);
  await tick('Reduce noise'); await tick('Silence what is quieter than the threshold');
  await setSlider('Threshold', -36); // between the hiss's peaks (about −31 dBFS) and the peaks left after noise reduction
  await settle();
  const order0 = (await st()).tracks[0].clips[0].cleanOrder.join(',');
  r = await exportAs('wav', { ch: 1 });
  const gapNrFirst = lvl(r.file, 1.6, 1.95);
  await inspBtn('Move Noise gate earlier'); await inspBtn('Move Noise gate earlier');
  await settle();
  const order1 = (await st()).tracks[0].clips[0].cleanOrder.join(',');
  r = await exportAs('wav', { ch: 1 });
  const gapGateFirst = lvl(r.file, 1.6, 1.95), toneGF = lvl(r.file, 2.1, 2.4);
  check(order0 === 'lowcut,declick,nr,deess,gate' && order1 === 'lowcut,declick,gate,nr,deess', /* round 3 put the low cut first */ 'Moving Noise gate earlier twice puts it before noise reduction', `${order0} → ${order1}`);
  check(gapNrFirst < gapGateFirst - 10 && gapGateFirst < -45, 'Chain order matters: noise reduction then gate silences the pauses; gate first leaves the reduced hiss', `${gapNrFirst.toFixed(1)} vs ${gapGateFirst.toFixed(1)} dBFS`);
  await tick('Bypass all effects (hear the original)');
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const gapBy = lvl(r.file, 1.6, 1.95), toneBy = lvl(r.file, 2.1, 2.4);
  check(near(gapBy, -40, 1.5) && near(toneBy, toneGF, 1), 'Bypass all: the export is the untouched source (hiss back at −40 dBFS)', `${gapBy.toFixed(1)} dBFS`);
  await b.key('b');
  await settle();
  r = await exportAs('wav', { ch: 1 });
  check(lvl(r.file, 1.6, 1.95) < -45 && !(await st()).tracks[0].clips[0].bypass, 'B turns the effects back on', `${lvl(r.file, 1.6, 1.95).toFixed(1)} dBFS`);
  await b.ev(`${insp('input[data-fx="nr"]')}.click(); true`);
  await settle();
  check(!(await st()).tracks[0].clips[0].fx.nr.on, 'the chain’s own switch turns noise reduction off');

  /* ================= 8. adaptive noise reduction follows rising noise */
  await fresh(); await open('rising.wav');
  await clickClip(2);
  await tick('Reduce noise'); await setSlider('Noise reduction', 20);
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const fixedGap = lvl(r.file, 8.6, 8.9), fixedTone = lvl(r.file, 8.1, 8.4);
  await choose('Noise profile', 'adaptive');
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const adGap = lvl(r.file, 8.6, 8.9), adTone = lvl(r.file, 8.1, 8.4);
  check(adGap < fixedGap - 5 && near(adTone, fixedTone, 1), 'Follow changing noise: the late, louder noise drops 5 dB+ more than with the automatic profile; the tone stays', `gap ${fixedGap.toFixed(1)} → ${adGap.toFixed(1)} dBFS, tone ${fixedTone.toFixed(1)} → ${adTone.toFixed(1)}`);

  /* ================= 9. ripple delete closes the gap */
  await fresh(); await open('abc.wav');
  await clickClip(1); await seekTo(2); await b.key('s'); await sleep(150);
  await clickClip(3); await seekTo(4); await b.key('s'); await sleep(150);
  await clickClip(3);
  await b.key('Backspace', { mods: 8 });
  await sleep(250);
  s = await st();
  check(s.tracks[0].clips.length === 2 && s.tracks[0].clips.some((c) => near(c.start, 2, 0.001) && near(c.srcIn, 4, 0.001)), '⇧⌫ deletes the middle clip and pulls the last one back to 2 s', s.tracks[0].clips.map((c) => `${c.start}@${c.srcIn}`).join(', '));
  r = await exportAs('wav', { ch: 1 });
  check(near(probe(r.file).duration, 6, 0.02) && near(freqOf(r.file, 2.3, 2.8), 660, 3) && near(freqOf(r.file, 0.5, 1.5), 440, 3), 'ripple delete export: 6 s, 440 Hz then 660 Hz with no gap', `${probe(r.file).duration.toFixed(3)} s, ${freqOf(r.file, 2.3, 2.8).toFixed(1)} Hz`);
  check(lvl(r.file, 1.95, 2.05) > -12, 'no silence where the clip was taken out', `${lvl(r.file, 1.95, 2.05).toFixed(1)} dBFS`);
  // the same from the clip's menu (right-click), after an undo; and "Select this and everything after"
  await b.key('z', { mods: 2 }); await sleep(250);
  check((await st()).tracks[0].clips.length === 3, '⌘Z brings the middle clip back');
  const rclick = async (t) => { const { r: L, x } = await lane(0); await b.mouse('mouseMoved', x(t), L.y + 60, { buttons: 0 }); await b.mouse('mousePressed', x(t), L.y + 60, { button: 'right', buttons: 2 }); await b.mouse('mouseReleased', x(t), L.y + 60, { button: 'right', buttons: 0 }); await sleep(250); };
  const menuPick = (label) => b.ev(`(() => { const x = [...document.querySelectorAll('.ed-audio-menu__i')].find((n) => n.textContent === ${JSON.stringify(label)}); if (!x) return false; x.click(); return true; })()`);
  await rclick(3);
  check(await menuPick('Select this and everything after') && (await E('E.selection.clips')).length === 2, 'clip menu: Select this and everything after picks the middle and last clips');
  await rclick(3);
  check(await menuPick('Delete and close gap'), 'the clip menu offers Delete and close gap');
  await sleep(250);
  s = await st();
  check(s.tracks[0].clips.length === 1 && near(s.tracks[0].clips[0].start, 0, 0.001), 'with two clips selected it deletes both and leaves the first clip alone at 0', s.tracks[0].clips.map((c) => `${c.start}@${c.srcIn}`).join(', '));
  await b.key('z', { mods: 2 }); await sleep(250);
  await clickClip(3); await rclick(3);
  await menuPick('Delete and close gap'); await sleep(250);
  r = await exportAs('wav', { ch: 1 });
  check(near(probe(r.file).duration, 6, 0.02) && near(freqOf(r.file, 2.3, 2.8), 660, 3), 'clip menu Delete and close gap: the same 6 s export', `${probe(r.file).duration.toFixed(3)} s`);

  /* ================= 10. tempo: detect it, show the grid, snap a clip onto a beat */
  await fresh(); await open('beat100.wav');
  check(await projectPanel(), 'project panel open');
  await inspBtn('Detect tempo');
  await b.waitFor(`window.__edMount.oxiAudio.state.tempo.bpm > 0`, 30000, 'tempo');
  s = await st();
  check(near(s.tempo.bpm, 100, 0.5) && near(s.tempo.offset, 0.25, 0.02) && s.tempo.grid, 'Detect tempo finds 100 BPM, first beat at 0.25 s, and shows the grid', JSON.stringify(s.tempo));
  await inspBtn('×2');
  check(near((await st()).tempo.bpm, 200, 1), '×2 doubles the tempo');
  await inspBtn('÷2');
  await open('hit.wav');
  {
    const { r: L1, x } = await lane(1);
    await b.drag(x(0.5), L1.y + 60, x(3.72), L1.y + 60, 16); // the clip's start goes to 3.22 s
    await sleep(200);
  }
  s = await st();
  const hitC = s.tracks[1].clips[0];
  check(near(hitC.start, 3.25, 0.002), 'Snap to beats: a clip dropped at 3.22 s lands on the beat at 3.25 s', `${hitC.start.toFixed(4)} s`);
  await b.ev(`document.querySelectorAll('.ed-audio-head')[1].querySelector('[aria-label^="Solo"]').click(); true`);
  await sleep(150);
  r = await exportAs('wav', { ch: 1 });
  const on1 = onset(r.file, 0.05);
  check(near(on1, 3.25, 0.01), 'the snapped hit sounds on the beat in the export', `${on1.toFixed(4)} s`);
  await b.ev(`document.querySelectorAll('.ed-audio-head')[1].querySelector('[aria-label^="Solo"]').click(); true`);

  /* ================= 11. a clip's tempo: detect, then change to 120 BPM keeping the pitch */
  await fresh(); await open('beat100.wav');
  await clickClip(5);
  await inspBtn('Detect tempo');
  await b.waitFor(`(window.__edMount.oxiAudio.state.tracks[0].clips[0].bpm || 0) > 0`, 30000, 'clip tempo');
  check(near((await st()).tracks[0].clips[0].bpm, 100, 0.5), 'clip Detect tempo: 100 BPM');
  await typeField('New tempo in BPM', '120');
  await inspBtn('Change tempo');
  await settle();
  s = await st();
  r = await exportAs('wav', { ch: 1 });
  const dur120 = probe(r.file).duration, f220 = freqOf(r.file, 2, 8, 'lowpass=f=400,lowpass=f=400');
  const x120 = pcm(r.file), t120 = DSP.tempo([x120], SR);
  check(near(s.tracks[0].clips[0].speed, 1.2, 0.001) && s.tracks[0].clips[0].keepPitch && near(dur120, 20 / 1.2, 0.05), 'Change tempo to 120: speed 1.2×, keep pitch, 16.67 s', `${dur120.toFixed(3)} s`);
  check(near(t120.bpm, 120, 0.6) && near(f220, 220, 3), 'the export measures 120 BPM and its 220 Hz pad is still 220 Hz', `${t120.bpm} BPM, ${f220.toFixed(1)} Hz`);

  /* ================= 12. recording through an AudioWorklet, started from the empty screen */
  await fresh();
  await b.ev(`(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 440; const g = ac.createGain(); g.gain.value = 0.5;
      const d = ac.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); window.__recAc = ac; return d.stream;
    }; return true; })()`);
  check(await b.ev(`!!document.querySelector('.ed-audio-drop__rec') && !document.querySelector('.ed-audio-empty').hidden`), 'the empty screen offers Record');
  await b.ev(`document.querySelector('.ed-audio-drop__rec').click(); true`);
  await b.waitFor('window.__edMount.oxiAudio.recording && window.__edMount.oxiAudio.recording.seconds > 0.3', 10000, 'recording to start');
  const engine = await E('E.recording.engine');
  const emptyHidden = await b.ev(`document.querySelector('.ed-audio-empty').hidden`);
  await sleep(1500);
  await b.key('R', { mods: 8, text: 'R' });
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 10000, 'recorded track');
  s = await st();
  const rc = s.tracks[0].clips[0];
  check(engine === 'worklet' && emptyHidden, 'recording runs in an AudioWorklet and the empty screen gets out of the way', `${engine}, hidden ${emptyHidden}`);
  r = await exportAs('wav', { ch: 1 });
  const rf = freqOf(r.file, 0.2, Math.min(1.4, rc.srcDur - 0.1));
  const dropouts = (() => { const x = pcm(r.file, 0.1, rc.srcDur - 0.1); let run = 0, worst = 0; for (const v of x) { if (Math.abs(v) < 1e-4) { run++; worst = Math.max(worst, run); } else run = 0; } return worst; })();
  check(near(rf, 440, 3) && rc.srcDur > 1.5 && rc.srcDur < 3.5 && dropouts < 8, 'the worklet take holds the 440 Hz input with no dropouts', `${rf.toFixed(1)} Hz, ${rc.srcDur.toFixed(2)} s, longest zero run ${dropouts}`);
  await b.ev(`window.__recAc && window.__recAc.close(); true`);

  /* ================= 13. the shortcut sheet: one column of keys, aligned across sections */
  await b.key('?', { text: '?' });
  await sleep(250);
  const keys = await b.ev(`(() => { const d = document.querySelector('dialog[open] .ed-audio-keys'); if (!d) return null; const xs = [...d.querySelectorAll('dd')].map((x) => Math.round(x.getBoundingClientRect().left)); const t = d.textContent; return { xs: [...new Set(xs)], over: d.scrollWidth > d.clientWidth + 1, t: /volume-line/.test(t) && /History/.test(t) && /ripple/.test(t) && /Bypass/.test(t) }; })()`);
  check(keys && keys.xs.length === 1 && !keys.over && keys.t, 'shortcut sheet: descriptions line up in one column across sections and list the new keys', JSON.stringify(keys));
  await b.key('Escape');

  await sleep(300);
  console.log('console errors:', b.errors.length ? b.errors : 'none');
  check(b.errors.length === 0, 'desktop: no console errors');

  /* ================= 14. phone: the effect chain, the volume tool by touch, the history list */
  const p = await launch({ width: 390, height: 844, mobile: true, downloads: dl });
  try {
    const T = (type, pts) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
    const tap = async (x, y) => { await T('touchStart', [[x, y]]); await sleep(40); await T('touchEnd', []); await sleep(250); };
    await p.goto(base, 1500);
    await p.mountEditor();
    await p.setFiles([F('tone6.wav')]);
    await p.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 20000, 'phone open');
    await sleep(800);
    const L = await p.rect('.ed-audio-lanecv'), pv = await p.editor('E.view');
    const px = (t) => L.x + (t - pv.t0) * pv.pps;
    await tap(px(1), L.y + 60);
    await p.ev(`document.querySelector('[data-id=insp]').click(); true`); await sleep(500);
    const chain = await p.ev(`(() => { const rows = [...document.querySelectorAll('.ed-audio-insp .ed-audio-chain li')]; const bs = [...document.querySelectorAll('.ed-audio-insp .ed-audio-chain button')].map((x) => x.getBoundingClientRect()); const ins = document.querySelector('.ed-audio-insp'); return { rows: rows.length, minH: Math.min(...bs.map((r) => r.height)), minW: Math.min(...bs.map((r) => r.width)), over: ins.scrollWidth > ins.clientWidth + 1 }; })()`);
    check(chain.rows === 9 && chain.minH >= 40 && chain.minW >= 40 && !chain.over, 'phone: the effect chain lists 9 effects (the low cut joined in round 3) with 40 px reorder buttons and no sideways scroll', JSON.stringify(chain));
    await p.ev(`document.querySelector('.ed-audio-insp input[data-fx="echo"]').click(); true`);
    await sleep(200);
    check((await p.state()).tracks[0].clips[0].echo.on, 'phone: the chain switch turns Echo on');
    await p.ev(`document.querySelector('.ed-audio-insp input[data-fx="echo"]').click(); true`);
    await p.ev(`document.querySelector('[data-id=insp]').click(); true`); await sleep(400);
    await p.ev(`(() => { const s = document.querySelector('.ed-audio-sheet[open], .ed-audio-insp'); return true; })()`);
    await p.ev(`document.querySelector('[data-id="t-env"]').click(); true`); await sleep(150);
    const L2 = await p.rect('.ed-audio-lanecv');
    const yHalf = L2.y + 21 + ((12 - -18) / 72) * (100 - 4 - 21); // where −18 dB sits on a 100 px phone lane
    await tap(px(3), yHalf);
    const penv = (await p.state()).tracks[0].clips[0].env;
    const pt = penv.find((q) => near(q.s, 3, 0.1));
    check(penv.length === 3 && pt && pt.db < -6, 'phone: a tap with the volume tool adds a point where the finger is', JSON.stringify(penv));
    const pexp = exporter(p, dl, work);
    const pr2 = await pexp('wav', { ch: 1 });
    const pl = lvl(pr2.file, pt.s - 0.02, pt.s + 0.02) - db(0.5 / Math.SQRT2);
    check(near(pl, pt.db, 1), 'phone: the export dips to the tapped point’s level', `${pl.toFixed(2)} dB vs point ${pt.db} dB`);
    await p.ev(`document.querySelector('[data-id=history]').click(); true`); await sleep(300);
    const ph = await p.ev(`(() => { const l = [...document.querySelectorAll('dialog[open] .ed-audio-hist__b')]; return { n: l.length, minH: Math.min(...l.map((x) => x.getBoundingClientRect().height)), cur: l.findIndex((x) => x.getAttribute('aria-current') === 'step') }; })()`);
    check(ph.n >= 3 && ph.minH >= 44 && ph.cur === ph.n - 1, 'phone: History lists the steps with 44 px rows, the last one current', JSON.stringify(ph));
    check(p.errors.length === 0, 'phone: no console errors', p.errors.join(' | '));
  } finally { await p.close(); }
} catch (e) {
  R.fails++;
  console.log('FAIL  script error:', e.stack || e);
  console.log('console errors:', b.errors);
} finally {
  await b.close();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
