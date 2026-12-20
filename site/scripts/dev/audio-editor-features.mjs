// Second audio editor check: every input format (including video through the engine), each effect
// measured on a real export, tracks (mute, solo, pan), clipboard and structure commands, markers,
// loop and selection playback, cancelling an export, and playhead smoothness on a long file.
//
//   PORT=8105 node site/scripts/dev/audio-editor-features.mjs [fixtureDir] [workDir]
// Without arguments it makes its own fixtures and work folder in the OS temp folder (removed at exit).
import { launch, sleep } from './audio-editor-lib.mjs';
import { exporter, makeReporter, near, peakDb, probe, rms } from './audio-editor-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureDir, workDir } from './editors-fixtures.mjs';

const fix = fixtureDir(process.argv[2], 'audio-feat', ['a.wav', 'b.mp3', 'c.m4a', 'd.flac', 'e.ogg', 'f.opus', 'g.mp4', 'ramp.wav', 'low.wav', 'gate.wav', 'quiet.wav', 'long.wav']);
const work = workDir(process.argv[3], 'audio-feat');
fs.rmSync(path.join(work, 'dl2'), { recursive: true, force: true });
const dl = path.join(work, 'dl2');
const base = `http://localhost:${process.env.PORT || 8105}/?mode=simple`;
const R = makeReporter();
const { check } = R;
const b = await launch({ width: 1440, height: 900, downloads: dl });
const E = (expr) => b.editor(expr);
const exportAs = exporter(b, dl, work);
const F = (n) => path.join(fix, n);
const ffdur = (n) => probe(F(n)).duration;

async function fresh() {
  const n = (await b.state()).tracks.length;
  if (n || (await b.state()).sources && Object.keys((await b.state()).sources).length) {
    await b.ev(`document.querySelector('[data-id=new]').click(); true`);
    await sleep(200);
    if (await b.ev('!!document.querySelector("dialog[open] .ed-audio-primary")')) await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
    await sleep(300);
  }
}
async function open(...names) {
  const before = (await b.state()).tracks.length;
  await b.setFiles(names.map(F));
  try { await b.waitFor(`window.__edMount.oxiAudio.state.tracks.length === ${before + names.length}`, 25000, `${names.join(',')} to open`); }
  catch (e) { console.log(`  (retrying ${names.join(',')}: first attempt did not open; busy="${await b.ev("document.querySelector('.ed-audio-busy').textContent")}" toasts=${JSON.stringify(await b.ev('window.__toasts'))})`); await b.setFiles(names.map(F)); await b.waitFor(`window.__edMount.oxiAudio.state.tracks.length === ${before + names.length}`, 90000, `${names.join(',')} to open (retry)`); }
  for (let i = 0, last = -1; i < 40; i++) { const p = (await E('E.view')).pps; if (p === last) break; last = p; await sleep(120); }
}
const setSlider = (label, v) => b.ev(`(() => { const s = document.querySelector('.ed-audio-insp input[aria-label="${label}"]'); s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return s.value; })()`);
const clickInsp = (label) => b.ev(`document.querySelector('.ed-audio-insp input[aria-label="${label}"]').click(); true`);
const selectAllClips = async () => { await b.key('a', { mods: 2 }); };
const clipAt = async (ti, ci = 0) => (await b.state()).tracks[ti].clips[ci];
const projDur = async () => { const s = await b.state(); return Math.max(0, ...s.tracks.flatMap((t) => t.clips.map((c) => c.start + c.srcDur / c.speed))); };
const resources = () => b.ev(`performance.getEntriesByType('resource').filter((r) => /oxi_(audio|video)/.test(r.name)).length`);

try {
  await b.goto(base, 1500);
  await b.mountEditor();

  /* ================= A. input formats */
  for (const name of ['c.m4a', 'd.flac', 'e.ogg', 'f.opus', 'g.mp4', 'b.mp3']) {
    await fresh();
    const r0 = await resources();
    const t0 = Date.now();
    try {
      await open(name);
      const c = await clipAt(0);
      const engine = (await resources()) > r0;
      check(near(c.srcDur, ffdur(name), 0.07), `${name} opens (${engine ? 'through the engine' : 'in the browser'}, ${Date.now() - t0} ms)`, `editor=${c.srcDur.toFixed(3)} ffprobe=${ffdur(name).toFixed(3)}`);
      const pk = await E(`E.peak(Object.keys(E.state.sources)[0], 0.5, 1.5)`);
      check(pk[1] > 0.3, `${name}: the waveform has signal`, `peak=${pk[1].toFixed(3)}`);
    } catch (e) {
      check(false, `${name} opens`, `${e.message} toasts=${JSON.stringify(await b.ev('window.__toasts'))}`);
    }
  }

  /* ================= A2. the engine path: make the browser refuse everything but WAV */
  await b.ev(`(() => { const o = OfflineAudioContext.prototype.decodeAudioData; window.__origDecode = o; OfflineAudioContext.prototype.decodeAudioData = function (ab) { const riff = String.fromCharCode(...new Uint8Array(ab, 0, 4)) === 'RIFF'; return riff ? o.call(this, ab) : Promise.reject(new DOMException('forced', 'EncodingError')); }; })()`);
  for (const name of ['c.m4a', 'e.ogg', 'g.mp4']) {
    await fresh();
    const r0 = await resources();
    const t0 = Date.now();
    try {
      await open(name);
      const c = await clipAt(0);
      check(near(c.srcDur, ffdur(name), 0.08) && (await resources()) >= r0, `${name} opens through the engine (${Date.now() - t0} ms)`, `editor=${c.srcDur.toFixed(3)} ffprobe=${ffdur(name).toFixed(3)} modules loaded=${await resources()}`);
      const pk = await E(`E.peak(Object.keys(E.state.sources)[0], 0.5, 1.5)`);
      check(pk[1] > 0.3, `${name} via the engine: the waveform has signal`, `peak=${pk[1].toFixed(3)}`);
    } catch (e) { check(false, `${name} opens through the engine`, `${e.message} toasts=${JSON.stringify(await b.ev('window.__toasts'))}`); }
  }
  await b.ev(`OfflineAudioContext.prototype.decodeAudioData = window.__origDecode; true`);

  /* ================= B. effects, measured on exports */
  async function effectCase(name, setup, verify, exportOpts = {}) {
    await fresh();
    await open(name);
    await setup();
    const r = await exportAs('wav', { ch: 2, ...exportOpts });
    if (!r.file) { check(false, `${name} export`, r.failed); return; }
    verify(r.file, probe(r.file));
  }
  await effectCase('ramp.wav', async () => { await clickInsp('Reverse'); }, (f) => {
    const a = rms(f, 0, 0.3), z = rms(f, 3.7, 4.0);
    check(a > z * 4, 'Reverse: a rising ramp now falls', `start=${a.toFixed(3)} end=${z.toFixed(3)}`);
  });
  await effectCase('ramp.wav', async () => { await setSlider('Speed', 2); }, (f, p) => {
    check(near(p.duration, 2.0, 0.03), 'Speed 2×: a 4 s clip becomes 2 s', `duration=${p.duration.toFixed(3)}`);
    check(near(rms(f, 1.5, 1.9), 0.7 * 0.354 * 0.96, 0.08) || rms(f, 1.5, 1.9) > 0.2, 'Speed 2×: still audible at the end of the ramp');
  });
  await effectCase('low.wav', async () => {
    await b.ev(`[...document.querySelectorAll('.ed-audio-insp .ed-audio-band')].find((x) => /Bass/.test(x.textContent)).click(); true`);
    await setSlider('Band frequency', Math.log2(200)); await setSlider('Band gain', -18);
  }, (f) => {
    const r = rms(f, 0.3, 2.5);
    check(r < 0.354 * 0.3, 'EQ: low shelf at −18 dB lowers a 100 Hz tone', `rms=${r.toFixed(4)} (was 0.354)`);
  });
  await effectCase('gate.wav', async () => { await clickInsp('Silence what is quieter than the threshold'); await setSlider('Threshold', -30); }, (f, p) => {
    const loud = rms(f, 0.2, 0.8), quiet = rms(f, 1.2, 1.9);
    check(near(loud, 0.354, 0.03) && quiet < 0.001 && near(p.duration, 2, 0.03), 'Noise gate: the loud half stays, the quiet half is silent', `loud=${loud.toFixed(3)} quiet=${quiet.toFixed(5)}`);
  });
  await effectCase('quiet.wav', async () => { await clickInsp('Normalize to −1 dBFS'); }, (f) => {
    const pk = peakDb(f);
    check(near(pk, -1, 0.3), 'Normalize: the peak reaches −1 dBFS', `peak=${pk} dB`);
  });

  /* ================= C. tracks: mute, solo, pan, volume */
  await fresh();
  await open('a.wav', 'b.mp3');
  const a_name = (await b.state()).tracks[0].name, b_name = (await b.state()).tracks[1].name;
  const mBtn = (i) => b.ev(`document.querySelectorAll('.ed-audio-ms:not(.ed-audio-ms--solo)')[${i}].click(); true`);
  const sBtn = (i) => b.ev(`document.querySelectorAll('.ed-audio-ms--solo')[${i}].click(); true`);
  await mBtn(1);
  let r = await exportAs('wav');
  check(r.file && near(rms(r.file, 1, 3), 0.354, 0.03) && near(probe(r.file).duration, 6, 0.03), 'Mute: a muted track is left out of the export', r.file ? `rms=${rms(r.file, 1, 3).toFixed(3)}` : r.failed);
  await mBtn(1); await sBtn(1);
  r = await exportAs('wav');
  check(r.file && near(probe(r.file).duration, 6, 0.03) && rms(r.file, 5, 5.9) < 0.001 && rms(r.file, 1, 3) > 0.2, 'Solo: only the soloed track is heard (the other is silent where only it plays)', r.file ? `end=${rms(r.file, 5, 5.9).toFixed(4)} mid=${rms(r.file, 1, 3).toFixed(3)}` : r.failed);
  await sBtn(1);
  await b.ev(`(() => { const s = document.querySelector('input[aria-label="Pan of ${a_name}"]'); s.value = '-1'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.ev(`(() => { const s = document.querySelector('input[aria-label="Volume of ${b_name}"]'); s.value = '-40'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  r = await exportAs('wav');
  if (r.file) {
    const l = rms(r.file, 4.5, 5.5, 'l'), rr = rms(r.file, 4.5, 5.5, 'r');
    check(rr < 0.002 && near(l, 0.354, 0.03), 'Pan hard left: the right channel is silent and the left keeps its level', `L=${l.toFixed(3)} R=${rr.toFixed(4)}`);
    const quietB = rms(r.file, 1, 2, 'l');
    check(quietB < 0.4 && quietB > 0.3, 'Track volume −40 dB: track b barely adds anything', `L(1–2 s)=${quietB.toFixed(3)}`);
  } else check(false, 'pan/volume export', r.failed);
  await b.ev(`(() => { for (const l of ['Pan of ${a_name}', 'Volume of ${b_name}']) { const s = document.querySelector('input[aria-label="' + l + '"]'); s.value = '0'; s.dispatchEvent(new Event('input', { bubbles: true })); } })()`);

  /* ================= D. clipboard and structure */
  await fresh();
  await open('a.wav');
  const rect = await b.rect('.ed-audio-lanecv', 0), vw = await E('E.view');
  const X = (t) => rect.x + vw.pps * (t - vw.t0);
  await b.key('r');
  await b.drag(X(1), rect.y + 70, X(2), rect.y + 70, 8);
  await b.key('c', { mods: 2 });
  let sel = await E('E.selection');
  check(!!sel.range, 'range selected (1 to 2 s) and copied');
  const ruler = await b.rect('.ed-audio-ruler');
  await b.click(ruler.x + (X(5) - rect.x), ruler.y + 18);
  await b.ev(`document.querySelector('[data-id=paste]').click(); true`);
  let s = await b.state();
  check(near(await projDur(), 7, 0.02) && s.tracks[0].clips.length === 3, 'Paste of a range inserts it at the playhead and pushes the rest later', `duration=${(await projDur()).toFixed(2)} clips=${s.tracks[0].clips.length}`);
  await b.key('z', { mods: 2 });
  check(near(await projDur(), 6, 0.02), 'undo takes the paste back');
  await b.key('v');
  await b.click(rect.x + (X(3) - rect.x), rect.y + 70);
  await b.key('d', { mods: 2 });
  s = await b.state();
  check(s.tracks[0].clips.length === 2 && near(await projDur(), 12, 0.02), 'Duplicate puts a copy right after the clip', `clips=${s.tracks[0].clips.length} duration=${(await projDur()).toFixed(2)}`);
  await b.key('z', { mods: 2 });
  await b.key('r');
  await b.drag(X(2), rect.y + 70, X(3), rect.y + 70, 8);
  await b.key('x', { mods: 2 });
  check(near(await projDur(), 5, 0.02), 'Cut removes the range and closes the gap', `duration=${(await projDur()).toFixed(2)}`);
  await b.key('z', { mods: 2 });
  await b.ev(`document.querySelector('[data-id=silence]').click(); true`);
  await b.waitFor('document.querySelector("dialog[open] input[type=number]")', 3000, 'silence dialog');
  await b.ev(`(() => { const i = document.querySelector('dialog[open] input[type=number]'); i.value = '2'; })()`);
  await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
  await sleep(300);
  check(near(await projDur(), 8, 0.02), 'Insert silence adds a 2 s gap', `duration=${(await projDur()).toFixed(2)}`);
  await b.key('z', { mods: 2 });
  await b.drag(X(1), rect.y + 70, X(3), rect.y + 70, 8);
  await b.ev(`document.querySelector('[data-id=trimsel]').click(); true`);
  s = await b.state();
  check(near(await projDur(), 2, 0.02) && near(s.tracks[0].clips[0].start, 0, 0.001), 'Trim to selection keeps only the range, starting at 0', `duration=${(await projDur()).toFixed(2)}`);
  await b.key('z', { mods: 2 });
  await b.key('v');

  /* ================= E. markers */
  await b.key('Home');
  await b.click(ruler.x + (X(1.5) - rect.x), ruler.y + 20);
  await b.key('m');
  s = await b.state();
  check(s.markers.length === 1 && near(s.markers[0].t, 1.5, 0.05), 'M adds a marker at the playhead', JSON.stringify(s.markers));
  await b.mouse('mouseMoved', ruler.x + (X(1.5) - rect.x) + 4, ruler.y + 6, { buttons: 0 });
  await b.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: ruler.x + (X(1.5) - rect.x) + 4, y: ruler.y + 6, button: 'left', clickCount: 2 });
  await b.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ruler.x + (X(1.5) - rect.x) + 4, y: ruler.y + 6, button: 'left', clickCount: 2 });
  await b.waitFor('document.querySelector("dialog[open] input[type=text]")', 3000, 'rename marker dialog');
  await b.ev(`(() => { const i = document.querySelector('dialog[open] input[type=text]'); i.value = 'Chorus'; })()`);
  await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
  await sleep(250);
  s = await b.state();
  check(s.markers[0] && s.markers[0].label === 'Chorus', 'a marker can be renamed (double-click on the ruler)', JSON.stringify(s.markers));
  await b.key('Delete');
  s = await b.state();
  check(s.markers.length === 0, 'Delete removes the selected marker');

  /* ================= F. loop and selection playback */
  await b.key('r');
  await b.drag(X(1), rect.y + 70, X(2), rect.y + 70, 8);
  await b.key(' ', { mods: 8 });
  await sleep(500);
  const play1 = await E('E.playing');
  await sleep(1300);
  check(play1 && !(await E('E.playing')) && near(await E('E.position'), 1, 0.05), 'Shift+Space plays the selection once and stops', `position=${(await E('E.position')).toFixed(2)}`);
  await b.key('l', { mods: 8, text: 'L' });
  await b.key(' ');
  await sleep(2600);
  const pos = await E('E.position');
  check((await E('E.playing')) && pos >= 0.95 && pos <= 2.05, 'Loop keeps playing inside the selection (2.6 s on a 1 s loop)', `position=${pos.toFixed(2)}`);
  await b.key(' ');
  await b.key('l', { mods: 8, text: 'L' });
  await b.key('v');

  /* ================= G. long file: decode, drawing, playhead smoothness, cancel */
  await fresh();
  const t0 = Date.now();
  await open('long.wav');
  const loadMs = Date.now() - t0;
  check(loadMs < 30000, `a 15 minute, 79 MB WAV opens (${loadMs} ms)`);
  await b.ev('window.__edMount.focus && 0; true');
  await b.key('Home');
  await b.key(' ');
  await sleep(300);
  const fps = await b.ev(`new Promise((res) => { const ts = []; let n = 0; const f = (t) => { ts.push(t); if (++n < 90) requestAnimationFrame(f); else { const d = ts.slice(1).map((x, i) => x - ts[i]).sort((a, c) => a - c); res({ avg: ts.length > 1 ? (ts[ts.length - 1] - ts[0]) / (ts.length - 1) : 0, p95: d[Math.floor(d.length * 0.95)], max: d[d.length - 1] }); } }; requestAnimationFrame(f); })`);
  const moved = await E('E.position');
  await b.key(' ');
  check(fps.avg < 20 && fps.p95 < 30, 'playhead runs smoothly while playing a long file', `avg=${fps.avg.toFixed(1)} ms p95=${fps.p95.toFixed(1)} ms max=${fps.max.toFixed(1)} ms; played to ${moved.toFixed(2)} s`);
  // zoom with ctrl+wheel: measure how long 40 wheel events take to settle
  const rl = await b.rect('.ed-audio-lanecv', 0);
  const pps0 = (await E('E.view')).pps;
  const tz = Date.now();
  for (let i = 0; i < 40; i++) await b.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rl.x + 400, y: rl.y + 50, deltaX: 0, deltaY: i < 20 ? -40 : 40, modifiers: 2 });
  await sleep(100);
  const zv = await E('E.view');
  check(Date.now() - tz < 4000 && zv.pps >= 0.08 && zv.pps < pps0 * 2, `ctrl+wheel zoom on a long file stays responsive (${Date.now() - tz} ms for 40 events, in and back out)`, `pps ${pps0.toFixed(2)} → ${zv.pps.toFixed(2)}`);
  await b.key('f');
  await sleep(400);
  r = await exportAs('flac', { cancelAfterMs: 600 });
  check(r.cancelled && /cancelled/i.test(r.note) && r.files.length === 0, 'Cancel stops an export and nothing is downloaded', `status="${r.status}" note="${r.note}" files=${r.files.length}`);

  await sleep(500);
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
