// Audio editor, round 3: live ducking that follows later edits, the track volume line, track effects (EQ, echo,
// reverb after the clips), reverb from an impulse-response file, stems export, the mixer, box selection, clip gain
// handles, keyboard access to clips, quick jobs (ringtone, voice clean-up, voice over music), EQ before clean-up,
// tempo past 150 s and at double speed, punch-in recording with pre-roll, the metronome and count-in. Every feature is
// measured on a real export with ffmpeg; the last part runs on a 390×844 touch screen.
//
//   PORT=8380 node site/scripts/dev/audio-editor-r3.mjs [workDir]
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
const work = workDir(process.argv[2], 'audio-r3');
const fix = scratchDir('audio-r3-fx');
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
wav('voice2.wav', 2, (t) => (t >= 0.5 && t < 1.5 ? 0.3 * S(1000, t) : 0));
wav('tone440.wav', 6, (t) => 0.4 * S(440, t));
wav('tone660.wav', 6, (t) => 0.4 * S(660, t));
// a two-tap "room": the direct sound and one reflection 250 ms later at half the level
wav('ir2.wav', 0.5, (t, i) => (i === 0 ? 0.8 : i === 12000 ? 0.4 : 0));
// a 60 s "song": a quiet 220 Hz pad, and the loud part (440 Hz) from 20 to 50 s
wav('song60.wav', 60, (t) => 0.05 * S(220, t) + (t >= 20 && t < 50 ? 0.4 * S(440, t) : 0));
// a voice memo: 440 Hz "words" (0.6 s on, 0.4 s off) over hiss and 40 Hz rumble
wav('memo.wav', 10, (t) => ((t % 1) < 0.6 ? 0.25 * S(440, t) : 0) + 0.006 * gauss() + 0.08 * S(40, t));
// drums: kick and snare alternating on the beat (optionally hi-hats on eighths) over a quiet pad
function groove(name, bpm, secs, from) {
  const x = new Float32Array(Math.round(secs * SR)), per = 60 / bpm;
  const hit = (t, kind) => { const s0 = Math.round(t * SR); for (let i = 0; i < 4800 && s0 + i < x.length; i++) { const u = i / SR; x[s0 + i] += kind === 'kick' ? 0.8 * Math.sin(TAU * (55 + 90 * Math.exp(-u * 30)) * u) * Math.exp(-u * 9) : 0.5 * gauss() * Math.exp(-u * 25) + 0.3 * Math.sin(TAU * 200 * u) * Math.exp(-u * 20); } };
  for (let t = from, n = 0; t < secs; t += per, n++) hit(t, n % 2 ? 'snare' : 'kick');
  wav(name, secs, (t, i) => 0.5 * x[i] + 0.04 * S(220, t));
}
groove('dnb174.wav', 174, 30, 0.1);
groove('late100.wav', 100, 200, 155.25); // a 155 s intro, then the beat
// a 10 ms 5 kHz mark at 0.25 s (between the 120 BPM beats at 0 and 0.5 s), then silence
wav('mark.wav', 3, (t) => (t >= 0.25 && t < 0.26 ? 0.5 * S(5000, t) : 0));
// not audio at all
fs.writeFileSync(path.join(fix, 'bad.wav'), Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) & 255)));
const F = (n) => path.join(fix, n);

/* ---------------- measurements */
const chCache = {};
function pcm(file, t0 = 0, t1 = null, { ch = 'mix', af = null } = {}) {
  // keyed by size and time too: exports reuse names (tone440.wav), and a stale stereo entry would halve a mono file
  const st0 = fs.statSync(file), ck = `${file}|${st0.size}|${st0.mtimeMs}`;
  const mono = (chCache[ck] ??= probe(file).channels) === 1;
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
/** Integrated loudness (LUFS) from ffmpeg's EBU R128 meter. */
function lufs(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/.exec(r.stderr || '');
  return m ? Number(m[1]) : NaN;
}
const onset = (file, thr = 0.05) => { const x = pcm(file); for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > thr) return i / SR; return -1; };

const b = await launch({ width: 1440, height: 960, downloads: dl });
const E = (expr) => b.editor(expr);
const exportRaw = exporter(b, dl, work);
// plain exports switch off loudness matching and edge fades (a quick job's preset leaves them on); a quick job's own export
// (open: false) keeps its preset
const exportAs = (fmt, o = {}) => exportRaw(fmt, o.open === false ? o : { norm: false, fade: false, ...o });
const st = () => b.state();

async function fresh() {
  // close whatever is open (a menu, a dialog, the sheet), then New project and confirm; retry until it is really empty
  for (let i = 0; i < 4; i++) {
    const s = await st();
    if (!s.tracks.length && !Object.keys(s.sources || {}).length) return;
    await b.ev(`(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return true; })()`);
    await b.ev(`document.querySelector('[data-id=new]').click(); true`);
    await sleep(250);
    if (await b.ev('!!document.querySelector("dialog[open] .ed-audio-primary")')) await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
    await sleep(350);
  }
  const s = await st();
  check(!s.tracks.length, 'fresh(): a new, empty project', `${s.tracks.length} tracks left: ${s.tracks.map((t) => t.name).join(', ')}`);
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

/** Files in a stored (uncompressed) zip: [{ name, data }]. */
function unzip(file) {
  const z = fs.readFileSync(file), out = [];
  for (let o = 0; o + 30 <= z.length && z.readUInt32LE(o) === 0x04034b50;) {
    const size = z.readUInt32LE(o + 18), nl = z.readUInt16LE(o + 26), xl = z.readUInt16LE(o + 28);
    const name = z.slice(o + 30, o + 30 + nl).toString('utf8');
    out.push({ name, data: z.slice(o + 30 + nl + xl, o + 30 + nl + xl + size) });
    o += 30 + nl + xl + size;
  }
  return out;
}
const selTrack = async (i) => { await b.ev(`document.querySelectorAll('.ed-audio-tname')[${i}].click(); true`); await sleep(200); };

/** Sections to run: ONLY=7,8 or FROM=7 (all by default). */
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean).map(Number), FROM = Number(process.env.FROM || 0);
const run = (n) => (ONLY.length ? ONLY.includes(n) : n >= FROM);
let r, s;

try {
  await b.goto(base, 1500);
  await b.mountEditor();

  if (run(1)) {
  /* ================= 1. live ducking: the music track ducks under any other track, and under clips added later */
  await open('music.wav', 'voice.wav');
  await selTrack(0);
  check(await tick('Duck under the other tracks'), 'the music track has Duck under the other tracks');
  r = await exportAs('wav', { ch: 1 });
  let mFull = ampDb(r.file, 220, 1, 1.5), mUnder = ampDb(r.file, 220, 3.8, 4.3), mGap = ampDb(r.file, 220, 5.9, 6.2), mUnder2 = ampDb(r.file, 220, 8, 8.5);
  check(near(mUnder - mFull, -12, 1) && near(mUnder2 - mFull, -12, 1), 'Live duck: the music is 12 dB lower under both voice parts', `${(mUnder - mFull).toFixed(2)} / ${(mUnder2 - mFull).toFixed(2)} dB`);
  check(near(mGap - mFull, 0, 1), 'Live duck: back up in the gap', `${(mGap - mFull).toFixed(2)} dB`);
  check(!(await st()).tracks[0].clips[0].env.length, 'Live duck writes no points: the clip volume line stays empty');
  await open('voice2.wav');
  r = await exportAs('wav', { ch: 1 });
  const mNew = ampDb(r.file, 220, 0.75, 1.25) - ampDb(r.file, 220, 1.95, 2.4);
  check(near(mNew, -12, 1), 'Live duck follows edits: a voice added afterwards (0.5–1.5 s) ducks the music too', `${mNew.toFixed(2)} dB`);
  await selTrack(0);
  await setSlider('Duck by', 20);
  r = await exportAs('wav', { ch: 1 });
  mUnder = ampDb(r.file, 220, 3.8, 4.3) - ampDb(r.file, 220, 1.95, 2.4);
  check(near(mUnder, -20, 1.2), 'Duck by 20 dB: the music is 20 dB lower under the voice', `${mUnder.toFixed(2)} dB`);
  await tick('Duck under the other tracks', false);
  r = await exportAs('wav', { ch: 1 });
  mUnder = ampDb(r.file, 220, 3.8, 4.3) - ampDb(r.file, 220, 1.95, 2.4);
  check(near(mUnder, 0, 0.5), 'Ducking off: the music stays level', `${mUnder.toFixed(2)} dB`);

  }
  if (run(2)) {
  /* ================= 2. the track volume line: across clips, in timeline time, typed at the playhead */
  await fresh(); await open('music.wav');
  await clickClip(5); await seekTo(6); await b.key('s'); await sleep(200);
  await selTrack(0);
  await seekTo(2);
  await setSlider('Track level at the playhead', -12);
  await seekTo(10);
  await setSlider('Track level at the playhead', 0);
  s = await st();
  check(s.tracks[0].clips.length === 2 && s.tracks[0].env.length === 3, 'two clips; the track line has 3 points (0 dB at 0, −12 at 2 s, 0 at 10 s)', JSON.stringify(s.tracks[0].env));
  r = await exportAs('wav', { ch: 1 });
  const m0 = db(0.3);
  const l2 = ampDb(r.file, 220, 1.95, 2.05) - m0, l6 = ampDb(r.file, 220, 5.95, 6.05) - m0, l1 = ampDb(r.file, 220, 0.95, 1.05) - m0, l11 = ampDb(r.file, 220, 11, 11.5) - m0;
  check(near(l2, -12, 0.8) && near(l1, -6, 0.8), 'Track line: −6 dB at 1 s, −12 dB at 2 s (even in dB)', `${l1.toFixed(2)} / ${l2.toFixed(2)} dB`);
  check(near(l6, -6, 0.8) && near(l11, 0, 0.5), 'Track line: −6 dB at 6 s, right at the cut between the two clips, and 0 dB after 10 s', `${l6.toFixed(2)} / ${l11.toFixed(2)} dB`);
  // moving a clip does not move the track line
  await clickClip(8);
  await typeField('Start', '7');
  r = await exportAs('wav', { ch: 1 });
  check(near(ampDb(r.file, 220, 1.95, 2.05) - m0, -12, 0.8), 'Track line stays in timeline time when a clip moves');
  await selTrack(0);
  check(await inspBtn('Clear the track line'), 'Clear the track line');
  r = await exportAs('wav', { ch: 1 });
  check(near(ampDb(r.file, 220, 1.95, 2.05) - m0, 0, 0.5) && !(await st()).tracks[0].env.length, 'after Clear the track line: full level at 2 s');

  }
  if (run(3)) {
  /* ================= 3. track effects: EQ, echo and reverb on the whole track, after the clips */
  await fresh(); await open('music.wav');
  await selTrack(0);
  await choose('EQ preset', 'phone');
  r = await exportAs('wav', { ch: 1 });
  const eqCut = ampDb(r.file, 220, 2, 3) - db(0.3);
  check(eqCut < -6, 'Track EQ “Telephone” cuts the 220 Hz tone of the whole track', `${eqCut.toFixed(2)} dB`);
  check(!(await st()).tracks[0].clips[0].eq.bands[0].on, 'the clip EQ is untouched (the effect is on the track)');
  await fresh(); await open('burst.wav');
  await selTrack(0);
  await tick('Echo');
  await setSlider('Delay', 400); await setSlider('Feedback', 0); await setSlider('Echo tone', 16000); await setSlider('Echo mix', 50);
  r = await exportAs('wav', { ch: 1 });
  let pd = peakIn(r.file, 0.49, 0.53), p1 = peakIn(r.file, 0.89, 0.93);
  check(near(db(p1) - db(pd), 0, 1.5), 'Track echo 400 ms: a repeat at 0.9 s at the dry level', `${(db(p1) - db(pd)).toFixed(2)} dB`);
  await tick('Echo', false);
  await tick('Reverb');
  await setSlider('Room size (decay)', 2); await setSlider('Reverb mix', 50);
  r = await exportAs('wav', { ch: 1 });
  const tail = lvl(r.file, 1, 1.5);
  check(tail > -60 && probe(r.file).duration > 4.5, 'Track reverb: a tail after the burst and a longer export', `tail ${tail.toFixed(1)} dBFS, ${probe(r.file).duration.toFixed(2)} s`);

  }
  if (run(4)) {
  /* ================= 4. reverb from an impulse-response file */
  await fresh(); await open('burst.wav');
  await clickClip(1.5);
  await tick('Reverb');
  await setSlider('Reverb mix', 100); await setSlider('Pre-delay', 0);
  await b.setFiles([F('ir2.wav')], '.ed-audio-irfile');
  await b.waitFor(`(window.__edMount.oxiAudio.state.tracks[0].clips[0].verb || {}).ir`, 15000, 'the IR to load');
  s = await st();
  const irId = s.tracks[0].clips[0].verb.ir;
  check(s.sources[irId] && s.sources[irId].ir && s.tracks.length === 1, 'the impulse response is a project source, not a new track', JSON.stringify(s.sources[irId]));
  check(/Recorded room: ir2\.wav/.test(await b.ev(`document.querySelector('.ed-audio-insp').textContent`)), 'the reverb section names the loaded room');
  r = await exportAs('wav', { ch: 1 });
  const d0 = peakIn(r.file, 0.49, 0.53), d1 = peakIn(r.file, 0.74, 0.78), dz = peakIn(r.file, 0.56, 0.72);
  check(d0 > 0.05 && near(db(d1) - db(d0), -6, 1) && dz < d0 * 0.05, 'IR reverb (100 % wet): the burst, then its reflection 250 ms later 6 dB down, nothing between', `${(db(d1) - db(d0)).toFixed(2)} dB, between ${dz.toFixed(4)}`);
  await b.ev(`window.__toasts.length = 0; true`);
  await b.setFiles([F('bad.wav')], '.ed-audio-irfile');
  await b.waitFor(`window.__toasts.some((t) => /as a room/.test(t))`, 30000, 'the error toast');
  check((await st()).tracks[0].clips[0].verb.ir === irId && !b.errors.length, 'a file that is not audio is refused with a message, the room stays', (await b.ev('window.__toasts.join(" | ")')).slice(0, 160));
  await inspBtn('Use a generated room');
  check(!(await st()).tracks[0].clips[0].verb.ir, 'Use a generated room goes back to the built-in rooms');

  }
  if (run(5)) {
  /* ================= 5. stems: one file per track, each as long as the project */
  await fresh(); await open('tone440.wav', 'tone660.wav');
  await selTrack(1); await setSlider('Volume', -6);
  r = await exportAs('wav', { scope: 'tracks', ch: 2 });
  const parts = r.file && r.file.endsWith('.zip') ? unzip(r.file) : [];
  check(parts.length === 2 && /^01 tone440\.wav$/.test(parts[0].name) && /^02 tone660\.wav$/.test(parts[1].name), 'Each track: a zip with one WAV per track', parts.map((p) => p.name).join(', '));
  if (parts.length === 2) {
    const p0 = path.join(work, 's0.wav'), p1f = path.join(work, 's1.wav');
    fs.writeFileSync(p0, parts[0].data); fs.writeFileSync(p1f, parts[1].data);
    const a440 = ampDb(p0, 440, 1, 2), x660 = ampDb(p0, 660, 1, 2), b660 = ampDb(p1f, 660, 1, 2), y440 = ampDb(p1f, 440, 1, 2);
    check(near(a440, db(0.4), 0.3) && x660 < -60, 'stem 1 holds only the 440 Hz track', `${a440.toFixed(2)} / ${x660.toFixed(1)} dB`);
    check(near(b660, db(0.4) - 6, 0.3) && y440 < -60, 'stem 2 holds only the 660 Hz track, at its −6 dB fader', `${b660.toFixed(2)} / ${y440.toFixed(1)} dB`);
    check(near(probe(p0).duration, 6, 0.01) && near(probe(p1f).duration, 6, 0.01), 'both stems are as long as the project');
  }

  }
  if (run(6)) {
  /* ================= 6. the mixer: faders, pan, mute, master and moving meters */
  await fresh(); await open('tone440.wav', 'tone660.wav');
  await b.key('x'); await sleep(300);
  check(await b.ev(`!!document.querySelector('.ed-audio-mixer:not([hidden])') && document.querySelectorAll('.ed-audio-strip').length === 3`), 'X opens the mixer: two track strips and the master');
  const mixSet = (label, v) => b.ev(`(() => { const s = document.querySelector('.ed-audio-mixer input[aria-label="${label}"]'); if (!s) return false; s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const mixBtn = (label) => b.ev(`(() => { const x = document.querySelector('.ed-audio-mixer button[aria-label="${label}"]'); if (!x) return false; x.click(); return true; })()`);
  check(await mixSet('Fader of tone660', -10), 'fader of tone660 set to −10 dB');
  check(await mixSet('Pan of tone440 (mixer)', -1), 'pan of tone440 set hard left');
  r = await exportAs('wav', { ch: 2 });
  let a440L = ampDb(r.file, 440, 1, 2, { ch: 'l' }), a440R = ampDb(r.file, 440, 1, 2, { ch: 'r' }), a660L = ampDb(r.file, 660, 1, 2, { ch: 'l' });
  check(a440R < -60 && a440L > db(0.4) - 1, 'Mixer pan hard left: tone440 only in the left channel', `L ${a440L.toFixed(1)} / R ${a440R.toFixed(1)} dB`);
  const a660ref = ampDb(r.file, 660, 1, 2, { ch: 'r' });
  check(near(a660L, a660ref, 0.3) && a660L < db(0.4) - 9 - 3 + 3.5 && a660L > db(0.4) - 10 - 3 - 1.5, 'Mixer fader −10 dB: tone660 is 10 dB down (centred)', `${a660L.toFixed(2)} dB`);
  const vt = await b.ev(`[document.querySelector('.ed-audio-mixer input[aria-label="Fader of tone660"]').getAttribute('aria-valuetext'), document.querySelector('input[aria-label="Volume of tone660"]').getAttribute('aria-valuetext'), document.querySelector('input[aria-label="Pan of tone440"]').getAttribute('aria-valuetext')]`);
  check(vt[0] === '-10.0 dB' && vt[1] === '-10 dB' && vt[2] === '100 % left', 'screen readers hear the fader in dB and the pan as left/right (mixer and track header)', JSON.stringify(vt));
  check(await mixBtn('Mute tone660'), 'M on tone660');
  check(await mixSet('Fader of Master', -6), 'master fader −6 dB');
  r = await exportAs('wav', { ch: 2 });
  const m660 = ampDb(r.file, 660, 1, 2, { ch: 'r' }), m440 = ampDb(r.file, 440, 1, 2, { ch: 'l' });
  check(m660 < -60, 'Mixer mute: tone660 is gone from the export', `${m660.toFixed(1)} dB`);
  check(near(m440 - a440L, -6, 0.5), 'Master fader −6 dB lowers the whole mix by 6 dB', `${(m440 - a440L).toFixed(2)} dB`);
  await mixBtn('Mute tone660');
  await mixSet('Fader of Master', 0);
  await b.ev(`document.querySelector('[data-id=play]').click(); true`);
  await sleep(900);
  const meters = await b.ev(`[...document.querySelectorAll('.ed-audio-strip__meter')].map((m) => Number(m.getAttribute('aria-valuenow')))`);
  await b.ev(`document.querySelector('[data-id=play]').click(); true`);
  check(meters.length === 3 && meters.every((v) => v > -30), 'Mixer meters move while playing (tracks and master)', JSON.stringify(meters));
  await b.key('x'); await sleep(200);
  check(await b.ev(`!document.querySelector('.ed-audio-mixer') || document.querySelector('.ed-audio-mixer').hidden`), 'X closes the mixer');

  }
  if (run(7)) {
  /* ================= 7. drawing the track volume line with the volume tool */
  await fresh(); await open('music.wav');
  await selTrack(0);
  await tick('Show and edit the track line');
  check((await E('E.view')).tool === 'env', 'showing the track line switches to the volume tool');
  {
    const { r: lr, x } = await lane(0);
    const H = lr.h;
    // a point at 4 s dragged from the 0 dB line down to the lower part of the lane
    await b.drag(x(4), lr.y + H * 0.3, x(4), lr.y + H * 0.7, 10);
    await sleep(250);
    s = await st();
    const pts = s.tracks[0].env;
    const p4 = pts.find((p) => near(p.t, 4, 0.3));
    check(pts.length >= 2 && p4 && p4.db < -3, 'a drag on the lane adds a track point and pulls it down', JSON.stringify(pts));
    if (p4) {
      r = await exportAs('wav', { ch: 1 });
      const got = ampDb(r.file, 220, p4.t - 0.03, p4.t + 0.03) - db(0.3);
      check(near(got, p4.db, 0.8), 'the drawn point sets the export level at that time', `${got.toFixed(2)} vs ${p4.db.toFixed(2)} dB`);
      // Alt-click on the point removes it (the track line spans 8 px to H − 8 px, ENV_MIN…ENV_MAX dB)
      const [emin, emax] = [-60, 12];
      const yp = lr.y + (H - 8) - ((p4.db - emin) / (emax - emin)) * (H - 16);
      const n0 = (await st()).tracks[0].env.length;
      await b.mouse('mouseMoved', x(p4.t), yp, { buttons: 0 });
      await b.mouse('mousePressed', x(p4.t), yp, { modifiers: 1 });
      await b.mouse('mouseReleased', x(p4.t), yp, { modifiers: 1 });
      await sleep(250);
      check((await st()).tracks[0].env.length === n0 - 1, 'Alt-click on a track point removes it', `${n0} → ${(await st()).tracks[0].env.length}`);
      await b.key('z', { mods: 4 }); await sleep(200);
      check((await st()).tracks[0].env.length === n0, '⌘Z brings the point back');
    }
  }
  await b.ev(`(() => { const c = document.querySelector('.ed-audio-insp input[aria-label="Show and edit the track line"]'); if (c && c.checked) c.click(); return true; })()`);
  await b.key('v'); await sleep(100);

  }
  if (run(8)) {
  /* ================= 8. box selection, then delete */
  await fresh(); await open('tone440.wav', 'tone660.wav', 'music.wav');
  {
    const r0 = await b.rect('.ed-audio-lanecv', 0), r1 = await b.rect('.ed-audio-lanecv', 1), r2 = await b.rect('.ed-audio-lanecv', 2), ls = await b.rect('.ed-audio-lanes');
    const v = await E('E.view'), x = (t) => r0.x + (t - v.t0) * v.pps;
    const yBelow = r2.y + r2.h + 30;
    check(yBelow < ls.y + ls.h - 4, 'there is empty space under the tracks to start a box', `${yBelow} < ${ls.y + ls.h}`);
    await b.drag(x(1), yBelow, x(2), r1.y + r1.h / 2, 14);
    await sleep(250);
    const selIds = await E('E.selection.clips');
    s = await st();
    const want = [s.tracks[1].clips[0].id, s.tracks[2].clips[0].id];
    check(selIds.length === 2 && want.every((id) => selIds.includes(id)), 'Box selection: a drag over the empty area picks the clips it touches (tracks 2 and 3), not track 1', JSON.stringify(selIds));
    await b.key('Delete'); await sleep(250);
    r = await exportAs('wav', { ch: 1 });
    const k440 = ampDb(r.file, 440, 1, 2), k660 = ampDb(r.file, 660, 1, 2), k220 = ampDb(r.file, 220, 1, 2);
    check(k440 > db(0.4) - 1 && k660 < -60 && k220 < -60, 'after Delete only the 440 Hz track is left in the export', `${k440.toFixed(1)} / ${k660.toFixed(1)} / ${k220.toFixed(1)} dB`);
  }

  }
  if (run(9)) {
  /* ================= 9. clip gain handle: drag the pill up and down, measured */
  await fresh(); await open('tone440.wav');
  await clickClip(3);
  {
    const { r: lr, x } = await lane(0);
    const cx = (x(0) + x(6)) / 2, cy = lr.y + 4 + 17 + 10;
    check(x(6) - x(0) >= 90, 'the clip is wide enough to show the gain handle');
    await b.drag(cx, cy, cx, cy - 30, 10);
    await sleep(250);
    let g = (await st()).tracks[0].clips[0].gainDb || 0;
    check(near(g, 6, 0.6), 'Gain handle: dragging up 30 px adds about +6 dB', `${g} dB`);
    r = await exportAs('wav', { ch: 1 });
    let got = ampDb(r.file, 440, 1, 2) - db(0.4);
    check(near(got, g, 0.4) || (g > 0 && got > -1.2 && got <= 0.1), 'the export follows the clip gain (or the safety limit keeps it under 0 dBFS)', `${got.toFixed(2)} dB for ${g} dB`);
    await b.drag(cx, cy, cx, cy + 90, 14);
    await sleep(250);
    g = (await st()).tracks[0].clips[0].gainDb || 0;
    check(g < -10, 'dragging down lowers it', `${g} dB`);
    r = await exportAs('wav', { ch: 1 });
    got = ampDb(r.file, 440, 1, 2) - db(0.4);
    check(near(got, g, 0.4), 'Gain handle down: the export is that many dB lower', `${got.toFixed(2)} vs ${g.toFixed(2)} dB`);
    const v9 = await E('E.view');
    await b.drag(cx, cy, cx + 0.5 * v9.pps, cy + 2, 12);
    await sleep(250);
    const c9 = (await st()).tracks[0].clips[0];
    check(near(c9.start, 0.5, 0.1) && near(c9.gainDb || 0, g, 0.01), 'a sideways drag that starts on the pill moves the clip instead (gain unchanged)', `start ${c9.start.toFixed(3)}, ${c9.gainDb} dB`);
  }

  }
  if (run(10)) {
  /* ================= 10. keyboard access to clips */
  await fresh(); await open('tone440.wav', 'tone660.wav');
  await clickClip(3, 0); await seekTo(3); await b.key('s'); await sleep(250);
  {
    const navs = await b.ev(`[...document.querySelectorAll('.ed-audio-cnav')].map((n) => [n.getAttribute('aria-label'), n.tabIndex])`);
    check(navs.length === 3 && navs.every(([l]) => /tone(440|660).*\d.*to.*on tone/.test(l)), 'each clip has a labelled button for keyboard and screen-reader users', JSON.stringify(navs).slice(0, 220));
    check(navs.filter(([, t]) => t === 0).length === 2, 'one tab stop per track (roving)', JSON.stringify(navs.map(([, t]) => t)));
    s = await st();
    const [cA, cB] = s.tracks[0].clips.slice().sort((p, q) => p.start - q.start);
    await b.ev(`document.querySelector('.ed-audio-cnav[data-clip="${cA.id}"]').focus(); true`);
    await b.key('ArrowRight'); await sleep(150);
    check(await b.ev(`document.activeElement.dataset.clip`) === cB.id, '→ moves to the next clip on the track');
    await b.key('Enter'); await sleep(150);
    check(JSON.stringify(await E('E.selection.clips')) === JSON.stringify([cB.id]), 'Enter selects it');
    await b.key('ArrowRight', { mods: 1 }); await b.key('ArrowRight', { mods: 1 }); await b.key('ArrowRight', { mods: 9 }); await sleep(200);
    s = await st();
    const nb = s.tracks[0].clips.find((c) => c.id === cB.id);
    check(nb && near(nb.start, 3 + 1.2, 0.01), '⌥→ nudges by 0.1 s, ⌥⇧→ by 1 s', nb && nb.start.toFixed(3));
    await b.key('ArrowDown', { mods: 1 }); await sleep(250);
    s = await st();
    check(s.tracks[1].clips.some((c) => c.id === cB.id) && s.tracks[0].clips.length === 1, '⌥↓ moves the clip to the track below');
    check(await b.ev(`document.activeElement.dataset.clip`) === cB.id, 'focus stays on the moved clip');
    await b.key('ArrowUp'); await sleep(150);
    check(await b.ev(`document.activeElement.dataset.clip`) === cA.id, '↑ jumps to the nearest clip on the track above');
    r = await exportAs('wav', { ch: 1 });
    // track 1: 440 Hz 0–3 s only; track 2: 660 Hz 0–6 s and the moved 440 Hz part from 4.2 s
    const gap440 = ampDb(r.file, 440, 3.3, 4.0), late440 = ampDb(r.file, 440, 6.2, 7.0);
    check(gap440 < -50 && late440 > db(0.4) - 1.5, 'the export has the nudged clip: silence at 3.3–4 s, the 440 Hz part plays on to 7.2 s (it crossfades with the 660 Hz clip where they overlap)', `${gap440.toFixed(1)} / ${late440.toFixed(1)} dB`);
    await b.key('Enter'); await b.key('Delete'); await sleep(200);
    check(!(await st()).tracks.some((t) => t.clips.some((c) => c.id === cA.id)), 'Enter then Delete on a focused clip removes it');
  }
  }
  if (run(11)) {
  /* ================= 11. quick jobs: ringtone, voice clean-up, voice over music */
  await fresh(); await open('song60.wav');
  await b.ev(`document.querySelector('[data-id=jobs], .ed-audio [aria-label^="Quick jobs"]').click(); true`); await sleep(250);
  check(await b.ev(`document.activeElement && document.activeElement.dataset.job === 'ring'`), 'the Quick jobs button in the header shows the jobs and focuses the first one');
  check(await b.ev(`!!document.querySelector('.ed-audio-insp [data-job=ring]') && !!document.querySelector('.ed-audio-insp [data-job=voice]') && !document.querySelector('.ed-audio-insp [data-job=duck]')`), 'Quick jobs show with nothing selected (Voice over music waits for a second track)');
  await b.ev(`document.querySelector('.ed-audio-insp [data-job=ring]').click(); true`);
  await sleep(300);
  const rg = (await E('E.selection')).range;
  check(rg && near(rg.a, 20, 0.3) && near(rg.b - rg.a, 30, 0.01), 'Make a ringtone picks the loudest 30 s (20–50 s)', JSON.stringify(rg));
  check(await b.ev(`(() => { const p = document.querySelector('dialog[open] .ed-audio-preset[data-p=ring]'); return !!p && p.getAttribute('aria-pressed') === 'true'; })()`), 'and opens Export with the Ringtone preset picked');
  r = await exportAs(null, { open: false });
  if (r.file) {
    const d = probe(r.file).duration;
    check(near(d, 30, 0.15), 'the ringtone file is 30 s', `${d.toFixed(3)} s`);
    const mid440 = ampDb(r.file, 440, 10, 11), mid220 = ampDb(r.file, 220, 10, 11), head = lvl(r.file, 0, 0.04), body = lvl(r.file, 5, 6), tailL = lvl(r.file, d - 0.08, d - 0.01);
    check(mid440 - mid220 > 15, 'it holds the loud part (440 Hz well above the pad)', `${(mid440 - mid220).toFixed(1)} dB`);
    check(head < body - 10 && tailL < body - 10, 'it fades in and out', `head ${(head - body).toFixed(1)} / tail ${(tailL - body).toFixed(1)} dB`);
    check(near(lufs(r.file), -14, 1.5), 'and is loudness-matched to −14 LUFS', `${lufs(r.file)} LUFS`);
  } else check(false, 'the ringtone exported', JSON.stringify(r));

  await fresh(); await open('memo.wav');
  await b.ev(`document.querySelector('[data-id=jobs], .ed-audio [aria-label^="Quick jobs"]').click(); true`); await sleep(250);
  await b.ev(`document.querySelector('.ed-audio-insp [data-job=voice]').click(); true`);
  await sleep(300);
  s = await st();
  const mc = s.tracks[0].clips[0];
  check(mc.fx.lowcut.on && mc.fx.nr.on && mc.fx.deess.on && mc.eq.bands[3].g > 0 && s.tracks[0].comp.on && s.limiter.on, 'Clean up a voice turns on the low cut, noise reduction, de-ess, voice EQ, the podcast compressor and the limiter');
  check(await b.ev(`document.querySelector('dialog[open] .ed-audio-preset[data-p=podcast]')?.getAttribute('aria-pressed') === 'true'`), 'and opens Export with the Podcast preset');
  await settle();
  r = await exportAs(null, { open: false });
  if (r.file) {
    const rumbleBefore = ampDb(F('memo.wav'), 40, 1, 1.5) - ampDb(F('memo.wav'), 440, 1, 1.5);
    const rumbleAfter = ampDb(r.file, 40, 1, 1.5) - ampDb(r.file, 440, 1, 1.5);
    check(rumbleAfter < rumbleBefore - 20, 'the 40 Hz rumble is cut by more than 15 dB next to the voice', `${rumbleBefore.toFixed(1)} → ${rumbleAfter.toFixed(1)} dB`);
    const hissBefore = lvl(F('memo.wav'), 2.7, 2.95, { af: 'highpass=f=1000' }) - lvl(F('memo.wav'), 2.1, 2.5);
    const hissAfter = lvl(r.file, 2.7, 2.95, { af: 'highpass=f=1000' }) - lvl(r.file, 2.1, 2.5);
    check(hissAfter < hissBefore - 3, 'the hiss in the pauses is lower next to the voice', `${hissBefore.toFixed(1)} → ${hissAfter.toFixed(1)} dB`);
    check(near(lufs(r.file), -16, 1.5), 'the export is at podcast loudness (−16 LUFS)', `${lufs(r.file)} LUFS`);
  } else check(false, 'the cleaned voice exported', JSON.stringify(r));

  await fresh(); await open('voice.wav', 'music.wav');
  await b.ev(`document.querySelector('[data-id=jobs], .ed-audio [aria-label^="Quick jobs"]').click(); true`); await sleep(250);
  check(await b.ev(`document.querySelector('.ed-audio-insp select[aria-label="Music track"]')?.selectedOptions[0]?.textContent`) === 'music', 'Voice over music guesses the music track (the one that never pauses)');
  await b.ev(`document.querySelector('.ed-audio-insp [data-job=duck]').click(); true`);
  await sleep(300);
  s = await st();
  check(s.tracks[1].duck.live && !s.tracks[0].duck.live && s.tracks[0].comp.on, 'it ducks the music track and cleans up the voice track');
  await settle();
  r = await exportAs(null, { open: false });
  if (r.file) {
    const du = ampDb(r.file, 220, 3.8, 4.3) - ampDb(r.file, 220, 1, 1.5), up = ampDb(r.file, 220, 5.9, 6.2) - ampDb(r.file, 220, 1, 1.5);
    check(near(du, -12, 1.5) && near(up, 0, 1.2), 'in the export the music is 12 dB down under the voice and back up in the gap', `${du.toFixed(2)} / ${up.toFixed(2)} dB`);
  } else check(false, 'voice over music exported', JSON.stringify(r));
  }
  if (run(12)) {
  /* ================= 12. the low cut runs in the clean-up chain: before noise reduction it lets it find the pauses */
  await fresh(); await open('memo.wav');
  await clickClip(2);
  // levels relative to the 440 Hz voice in the same file (an earlier preset may leave loudness matching on)
  const hiss = (f) => lvl(f, 2.7, 2.95, { af: 'highpass=f=1000' }) - ampDb(f, 440, 1.1, 1.5);
  const raw = hiss(F('memo.wav'));
  await tick('Reduce noise'); await settle();
  r = await exportAs('wav', { ch: 1 });
  const nrOnly = hiss(r.file);
  check(nrOnly > raw - 4, 'noise reduction alone: the 40 Hz rumble fills the pauses, so the hiss stays', `${(nrOnly - raw).toFixed(1)} dB`);
  check(/No quiet moments/.test(await b.ev(`document.querySelector('.ed-audio-insp').textContent`)), 'and the inspector says it found no quiet moments');
  await tick('Cut rumble (low cut)'); await settle();
  r = await exportAs('wav', { ch: 1 });
  const lcFirst = hiss(r.file), rum = (ampDb(r.file, 40, 1, 1.5) - ampDb(r.file, 440, 1, 1.5)) - (ampDb(F('memo.wav'), 40, 1, 1.5) - ampDb(F('memo.wav'), 440, 1, 1.5));
  check(rum < -20, 'Low cut at 80 Hz: the 40 Hz rumble is >20 dB lower next to the 440 Hz voice', `${rum.toFixed(1)} dB`);
  check(lcFirst < raw - 10, 'low cut first, then noise reduction: the hiss in the pauses drops by more than 10 dB', `${(lcFirst - raw).toFixed(1)} dB`);
  const order0 = await b.ev(`[...document.querySelectorAll('.ed-audio-chain')[0].querySelectorAll('li')].map((li) => li.querySelector('input').dataset.fx).join(',')`);
  check(order0.startsWith('lowcut,declick,nr'), 'the clean-up chain lists the low cut first', order0);
  await inspBtn('Move Low cut (rumble) later'); await sleep(150); await inspBtn('Move Low cut (rumble) later'); await sleep(150);
  check((await st()).tracks[0].clips[0].cleanOrder.join(',') === 'declick,nr,lowcut,deess,gate', 'moved after noise reduction', (await st()).tracks[0].clips[0].cleanOrder.join(','));
  await settle();
  r = await exportAs('wav', { ch: 1 });
  const lcAfter = hiss(r.file);
  check(lcAfter > lcFirst + 6, 'the order is real: with the low cut after noise reduction the hiss comes back', `${(lcAfter - raw).toFixed(1)} dB vs ${(lcFirst - raw).toFixed(1)} dB`);
  }
  if (run(13)) {
  /* ================= 13. tempo of the mix: past 150 s, and fast music not halved */
  const detectMix = async () => {
    await projectPanel();
    const before = JSON.stringify((await st()).tempo);
    check(await inspBtn('Detect tempo'), 'Detect tempo (project)');
    await b.waitFor(`JSON.stringify(window.__edMount.oxiAudio.state.tempo) !== ${JSON.stringify(before)} || /No steady beat|Could not/.test(document.querySelector('.ed-audio-insp').textContent)`, 120000, 'tempo detection');
    return (await st()).tempo;
  };
  await fresh(); await open('dnb174.wav');
  let tp = await detectMix();
  let dOff = Math.abs(tp.offset - (0.1 % (60 / 174))); dOff = Math.min(dOff, 60 / 174 - dOff);
  check(near(tp.bpm, 174, 0.5) && dOff <= 0.015, 'Kick and snare at 174 BPM read as 174 (not 87), first beat within 15 ms', `${tp.bpm} BPM, ${(dOff * 1000).toFixed(1)} ms`);
  await fresh(); await open('late100.wav');
  const t0 = Date.now();
  tp = await detectMix();
  const per = 0.6; let d2 = Math.abs(tp.offset - (155.25 % per)); d2 = Math.min(d2, per - d2);
  check(near(tp.bpm, 100, 0.3) && d2 <= 0.015, 'A beat that starts at 155 s is found (the mix is analysed up to 10 min): 100 BPM, grid within 15 ms', `${tp.bpm} BPM, ${(d2 * 1000).toFixed(1)} ms, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // the detected grid lines up with the hits far into the song: the grid line nearest 170 s sits on a kick or snare
  r = await exportAs('wav', { ch: 1 });
  const gp = 60 / tp.bpm, beatT = tp.offset + Math.round((170 - tp.offset) / gp) * gp;
  const pre = lvl(r.file, beatT - 0.03, beatT - 0.005), post = lvl(r.file, beatT + 0.001, beatT + 0.03);
  check(post > pre + 10, 'the detected grid line nearest 170 s sits on a hit in the export', `${(post - pre).toFixed(1)} dB jump at ${beatT.toFixed(2)} s`);
  }
  if (run(14)) {
  /* ================= 14. metronome, count-in, click track and punch-in recording */
  const fakeMic = (f) => b.ev(`(() => { navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = ${f}; const g = ac.createGain(); g.gain.value = 0.5; const d = ac.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); (window.__recAcs ||= []).push(ac); return d.stream; }; return true; })()`);
  const closeMics = () => b.ev(`(window.__recAcs || []).forEach((a) => a.close()); window.__recAcs = []; true`);
  const startCap = (sec) => b.ev(`window.__cap = window.__edMount.oxiAudio.captureOutput(${sec}); true`);
  const endCap = async () => { const c = await b.ev(`window.__cap`); const f = path.join(work, `cap-${Date.now()}.wav`); fs.writeFileSync(f, Buffer.from(c.wav, 'base64')); return { ...c, file: f }; };
  /** Onsets (s) where the filtered signal first passes `thr`, at least 0.2 s apart. */
  const onsets = (file, af, thr = 0.05) => { const x = pcm(file, 0, null, { af }); const out = []; let last = -1e9; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > thr) { if (i - last > SR * 0.2) out.push(i / SR); last = i; } return out; };
  const LP = 'lowpass=f=2000,lowpass=f=2000,lowpass=f=2000'; // keeps the 1–1.5 kHz clicks, drops the 5 kHz mark
  const gaps = (o) => o.slice(1).map((t, i) => t - o[i]);
  const setTempo = async (v) => { await projectPanel(); await typeField('Project tempo in BPM', String(v)); await sleep(150); };

  // a click track: a real clip, accented on each bar
  await fresh();
  await open('mark.wav');
  await setTempo(120);
  check(await inspBtn('Make a click track'), 'Make a click track');
  s = await st();
  check(s.tracks.length === 2 && /^Click 120/.test(s.tracks[1].name), 'it adds a track named after the tempo', s.tracks.map((t) => t.name).join(', '));
  r = await exportAs('wav', { ch: 1 });
  const ct = onsets(r.file, LP, 0.15); // (the 5 kHz mark filtered out)
  check(ct.length === 32 && gaps(ct).every((g) => near(g, 0.5, 0.002)) && near(ct[0], 0, 0.002), 'the click track has 32 clicks (8 bars, the project is shorter) every 0.5 s from 0', `${ct.length} clicks, gaps ${Math.min(...gaps(ct)).toFixed(4)}–${Math.max(...gaps(ct)).toFixed(4)} s`);
  const acc = (t) => ampDb(r.file, 1500, t, t + 0.025) - ampDb(r.file, 1000, t, t + 0.025);
  check(acc(0) > 10 && acc(2) > 10 && acc(0.5) < -10 && acc(1.5) < -10, 'the first beat of each bar is the high (1.5 kHz) click, the others 1 kHz', [0, 0.5, 1.5, 2].map((t) => acc(t).toFixed(1)).join(' / '));

  // the metronome while playing: on the timeline's beats (the 5 kHz mark at 0.25 s sits halfway between two clicks)
  await fresh(); await open('mark.wav');
  await setTempo(120);
  check(await tick('Click (metronome) while playing and recording'), 'Click (metronome) on');
  await seekTo(0);
  await startCap(1.6);
  await b.ev(`document.querySelector('[data-id=play]').click(); true`);
  let cap = await endCap();
  await b.ev(`window.__edMount.oxiAudio.playing && document.querySelector('[data-id=play]').click(); true`);
  const clk = onsets(cap.file, LP, 0.1), mk = onsets(cap.file, 'highpass=f=4000,highpass=f=4000', 0.05);
  const after = clk.find((t) => mk.length && t > mk[0]);
  check(clk.length >= 2 && gaps(clk).every((g) => near(g, 0.5, 0.004)), 'Metronome: clicks every 0.5 s while playing', clk.map((t) => t.toFixed(3)).join(', '));
  check(mk.length === 1 && after != null && near(after - mk[0], 0.25, 0.006), 'and on the beat grid: the click after the 5 kHz mark at 0.25 s comes 0.25 s later', `${mk.map((t) => t.toFixed(3))} → ${after && after.toFixed(3)}`);
  r = await exportAs('wav', { ch: 1 });
  check(onsets(r.file, LP, 0.1).length === 0, 'the metronome is not in the export');
  await projectPanel(); await tick('Click (metronome) while playing and recording', false);

  // count-in: one bar of clicks, then the take starts at the playhead without them
  await fresh(); await open('mark.wav');
  await setTempo(120);
  await choose('Count-in before recording', '1');
  await fakeMic(440);
  await seekTo(2); // a bar line at 120 BPM
  await startCap(3.2);
  await b.key('R', { mods: 8, text: 'R' });
  await b.waitFor('window.__edMount.oxiAudio.recording && window.__edMount.oxiAudio.recording.counting', 8000, 'count-in');
  await b.waitFor('window.__edMount.oxiAudio.recording && !window.__edMount.oxiAudio.recording.counting && window.__edMount.oxiAudio.recording.pos > 2.6', 15000, 'take after the count-in');
  cap = await endCap();
  const posAtStop = await E('E.recording.pos');
  await b.key('R', { mods: 8, text: 'R' });
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 10000, 'recorded track');
  await closeMics();
  const cin = onsets(cap.file, LP, 0.1);
  check(cin.length === 4 && gaps(cin).every((g) => near(g, 0.5, 0.004)), 'Count-in: four clicks, 0.5 s apart (one bar at 120 BPM), then none while recording (the click is off)', cin.map((t) => t.toFixed(3)).join(', '));
  check(cin.length >= 2 && ampDb(cap.file, 1500, cin[0], cin[0] + 0.025) > ampDb(cap.file, 1500, cin[1], cin[1] + 0.025) + 10, 'the count-in starts on an accented click (the bar before the take)');
  s = await st();
  const tk = s.tracks[1].clips[0];
  check(near(tk.start, 2, 0.001) && near(tk.srcDur, posAtStop - 2, 0.2), 'the take starts at the playhead (2 s) and holds only the time after the count-in', `start ${tk.start}, ${tk.srcDur.toFixed(2)} s for ${(posAtStop - 2).toFixed(2)} s recorded`);

  // punch-in: replace 2–4 s of a 660 Hz track with a 440 Hz take, with 1 s of pre-roll; it stops by itself at 4 s
  await fresh(); await open('tone660.wav');
  await projectPanel();
  await choose('Pre-roll before a punch-in', '1');
  await fakeMic(440);
  await b.key('r');
  {
    const r0 = await b.rect('.ed-audio-lanecv', 0), v = await E('E.view'), x = (t) => r0.x + (t - v.t0) * v.pps;
    await b.drag(x(2), r0.y + 60, x(4), r0.y + 60, 16);
  }
  await b.key('v');
  const pr = await E('E.selection.range');
  if (pr) { await typeField('Start', '0:02.00'); await typeField('End', '0:04.00'); }
  check(await inspBtn('Punch in (record over it)'), 'Punch in (record over it)');
  await b.waitFor('window.__edMount.oxiAudio.recording && window.__edMount.oxiAudio.recording.punch', 8000, 'punch-in to start');
  const p0 = await E('E.recording.pos');
  check(p0 != null && p0 > 0.9 && p0 < 1.6 && await E('E.playing'), 'the project plays from the pre-roll (1 s) while recording', `${p0 && p0.toFixed(2)} s`);
  await b.waitFor('!window.__edMount.oxiAudio.recording', 15000, 'punch-in to stop by itself');
  await b.waitFor('window.__edMount.oxiAudio.state.tracks[0].clips.length === 3', 10000, 'the take in place');
  await closeMics();
  s = await st();
  check(s.tracks.length === 1, 'the take goes on the same track (no new track)');
  r = await exportAs('wav', { ch: 1 });
  const before660 = ampDb(r.file, 660, 1, 1.8), in440 = ampDb(r.file, 440, 2.2, 3.8), in660 = ampDb(r.file, 660, 2.2, 3.8), after660 = ampDb(r.file, 660, 4.2, 5.8);
  check(before660 > db(0.4) - 1 && after660 > db(0.4) - 1, 'Punch-in: the 660 Hz track is kept before 2 s and after 4 s', `${before660.toFixed(1)} / ${after660.toFixed(1)} dB`);
  check(in440 > db(0.5) - 2 && in660 < -60, 'and 2–4 s is the new 440 Hz take only', `${in440.toFixed(1)} / ${in660.toFixed(1)} dB`);
  const edgeA = onsets(r.file, 'bandpass=f=440:width_type=q:w=8', 0.1)[0];
  check(edgeA != null && near(edgeA, 2, 0.03), 'the take starts at the range start (2 s)', edgeA && edgeA.toFixed(3));
  }
  if (run(15)) {
  /* ================= 15. markers: rename and jump from the list */
  await fresh(); await open('tone6.wav');
  await seekTo(1.5); await b.key('m'); await seekTo(4); await b.key('m'); await sleep(150);
  await projectPanel();
  const lab = await b.ev(`[...document.querySelectorAll('.ed-audio-insp .ed-audio-markers input')].map((x) => x.getAttribute('aria-label'))`);
  check(lab.length === 2 && /0:01\.50/.test(lab[0]), 'the markers list has both markers, labelled by time', JSON.stringify(lab));
  await typeField(lab[0], 'Verse');
  check((await st()).markers.some((m) => m.label === 'Verse' && near(m.t, 1.5, 0.01)), 'renaming in the list renames the marker');
  await seekTo(0);
  await b.ev(`document.querySelectorAll('.ed-audio-insp .ed-audio-markers .ed-audio-mt')[1].click(); true`); await sleep(150);
  check(near(await E('E.position'), 4, 0.01), 'its time button jumps the playhead to the marker', String(await E('E.position')));
  }
  /* @@MORE@@ */
  check(!b.errors.length, 'no console errors', b.errors.slice(0, 3).join(' | '));
} finally {
  await b.close();
}

/* ================= 16. phone (390×844, touch): header, quick jobs, the mixer, the gain handle by touch, no overflow */
if (run(16)) {
  const p = await launch({ width: 390, height: 844, mobile: true, downloads: dl, scheme: 'light' });
  const pExport = exporter(p, dl, work);
  try {
    const T = (type, pts) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
    const tap = async (x, y) => { await T('touchStart', [[x, y]]); await sleep(40); await T('touchEnd', []); await sleep(300); };
    const tdrag = async (x0, y0, x1, y1, n = 12) => { await T('touchStart', [[x0, y0]]); for (let i = 1; i <= n; i++) { await T('touchMove', [[x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]]); await sleep(16); } await T('touchEnd', []); await sleep(300); };
    await p.goto(base, 1500);
    await p.mountEditor();
    await p.setFiles([F('tone440.wav'), F('tone660.wav')]);
    await p.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 20000, 'phone open');
    await sleep(800);
    const over = () => p.ev(`(() => { const r = document.querySelector('.ed-audio'); return r.scrollWidth > r.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1; })()`);
    check(!(await over()), 'phone: no sideways scroll with the new header buttons');
    // the header may fold extra buttons into its More menu: find Quick jobs either way
    const clickHeader = async (id) => {
      const vis = await p.ev(`(() => { const x = document.querySelector('[data-id=${id}]'); return !!x && x.offsetParent !== null && x.getBoundingClientRect().width > 0; })()`);
      if (vis) { await p.ev(`document.querySelector('[data-id=${id}]').click(); true`); return 'header'; }
      const more = await p.ev(`(() => { const m = [...document.querySelectorAll('.ed-audio button')].find((x) => /^More/.test(x.getAttribute('aria-label') || '') && x.offsetParent); if (!m) return false; m.click(); return true; })()`);
      await sleep(250);
      const ok = await p.ev(`(() => { const x = [...document.querySelectorAll('[role=menu] [role=menuitem], [role=menu] button')].find((n) => n.dataset.id === '${id}' || /${id === 'jobs' ? 'Quick jobs' : 'Mixer'}/.test(n.textContent + (n.getAttribute('aria-label') || ''))); if (!x) return false; x.click(); return true; })()`);
      return more && ok ? 'more' : null;
    };
    const via = await clickHeader('jobs');
    await sleep(400);
    const jobs = await p.ev(`(() => { const j = [...document.querySelectorAll('.ed-audio-insp .ed-audio-job')]; const ins = document.querySelector('.ed-audio-insp'); return { n: j.length, minH: Math.min(...j.map((x) => x.getBoundingClientRect().height)), shown: j.length && j[0].getBoundingClientRect().bottom > 0 && j[0].getBoundingClientRect().top < innerHeight, sheet: document.querySelector('.ed-audio').classList.contains('is-sheet') }; })()`);
    check(via && jobs.n === 3 && jobs.minH >= 48 && jobs.shown && jobs.sheet, 'phone: Quick jobs opens the sheet with three 48 px job buttons', `${via} ${JSON.stringify(jobs)}`);
    await p.ev(`document.querySelector('.ed-audio-insp [aria-label="Close inspector"]').click(); true`); await sleep(300);
    // the mixer: strips side by side, 40 px controls
    await clickHeader('mixer'); await sleep(400);
    const mx = await p.ev(`(() => { const m = document.querySelector('.ed-audio-mixer'); if (!m) return null; const bs = [...m.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => x.getBoundingClientRect()); const f = m.querySelector('.ed-audio-fader').getBoundingClientRect(); return { strips: m.querySelectorAll('.ed-audio-strip').length, minB: Math.min(...bs.map((r) => Math.min(r.width, r.height))), faderH: f.height, faderW: f.width }; })()`);
    check(mx && mx.strips === 3 && mx.minB >= 40 && mx.faderH >= 100, 'phone: the mixer shows three strips with 40 px buttons and a tall fader', JSON.stringify(mx));
    check(!(await over()), 'phone: the mixer does not make the page scroll sideways');
    await p.ev(`document.querySelector('.ed-audio-mixer [aria-label="Mute tone660"]').click(); true`); await sleep(200);
    await clickHeader('mixer'); await sleep(300);
    // the clip gain handle by touch on the 440 Hz clip
    const L = await p.rect('.ed-audio-lanecv', 0), pv = await p.editor('E.view');
    const px = (t) => L.x + (t - pv.t0) * pv.pps;
    await tap(px(3), L.y + 70);
    const cx = (px(0) + px(6)) / 2, cy = L.y + 4 + 17 + 16;
    await tdrag(cx, cy, cx, cy + 40);
    const g = (await p.state()).tracks[0].clips[0].gainDb || 0;
    check(near(g, -10, 1.5), 'phone: dragging the gain handle down 40 px by touch lowers the clip about 10 dB', `${g} dB`);
    const rr = await pExport('wav', { ch: 1 });
    const got = ampDb(rr.file, 440, 1, 2) - db(0.4), m660 = ampDb(rr.file, 660, 1, 2);
    check(near(got, g, 0.5) && m660 < -60, 'phone export: the clip is that much lower and the track muted in the mixer is silent', `${got.toFixed(2)} dB for ${g} dB, 660 Hz ${m660.toFixed(1)} dB`);
    check(!p.errors.length, 'phone: no console errors', p.errors.slice(0, 3).join(' | '));
  } finally { await p.close(); }
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
