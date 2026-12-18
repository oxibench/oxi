// End-to-end check of the audio editor in headless Chrome: open two files, arrange them on two tracks,
// split, delete, fade, gain, undo/redo, range edits, playback, then export WAV, FLAC and Opus,
// decode every export again with ffprobe/ffmpeg and check duration, channels and the faded region.
//
//   node site/scripts/serve.mjs            (PORT=8105)
//   PORT=8105 node site/scripts/dev/audio-editor-e2e.mjs [fixtureDir] [workDir]
//
// Without arguments it makes its own fixtures (ffmpeg, editors-fixtures.mjs) and work folder in the OS
// temp folder and removes them at exit. Fixtures used: a.wav 440 Hz stereo 6 s, b.mp3 880 Hz mono 4 s.
import { launch, sleep } from './audio-editor-lib.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureDir, workDir } from './editors-fixtures.mjs';

const fix = fixtureDir(process.argv[2], 'audio-e2e', ['a.wav', 'b.mp3']);
const work = workDir(process.argv[3], 'audio-e2e');
fs.rmSync(path.join(work, 'dl'), { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
const dl = path.join(work, 'dl');
const base = `http://localhost:${process.env.PORT || 8105}/?mode=simple`;
let fails = 0, passes = 0;
const check = (ok, what, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra ? '  ' + extra : ''}`); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate,bits_per_sample,bits_per_raw_sample:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout || '{}');
  const s = (j.streams || [])[0] || {};
  return { codec: s.codec_name, channels: s.channels, rate: Number(s.sample_rate), bits: Number(s.bits_per_raw_sample || s.bits_per_sample || 0), duration: Number(j.format && j.format.duration) };
}
/** RMS of a window, mono-mixed, after decoding with ffmpeg. */
function rms(file, t0, t1) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t0), '-t', String(t1 - t0), '-i', file, '-af', 'pan=mono|c0=0.5*c0+0.5*c1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const f = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
  let s = 0;
  for (const v of f) s += v * v;
  return Math.sqrt(s / Math.max(1, f.length));
}

const b = await launch({ width: 1440, height: 900, downloads: dl });
const E = (expr) => b.editor(expr);
const laneRect = (i) => b.rect('.ed-audio-lanecv', i);
const xAt = async (t) => { const v = await E('E.view'); return v.pps * (t - v.t0); };
async function exportAs(fmt, opts = {}) {
  await b.ev(`document.querySelector('[data-id=export]').click(); true`);
  await b.waitFor('document.querySelector("dialog.ed-audio-dlg[open] .ed-audio-seg")', 5000, 'export dialog');
  await b.ev(`document.querySelector('dialog[open] .ed-audio-seg button[data-v=${fmt}]').click(); true`);
  if (opts.scope) await b.ev(`document.querySelector('dialog[open] [aria-label="What to export"] button[data-v=${opts.scope}]').click(); true`);
  if (opts.ch) await b.ev(`document.querySelector('dialog[open] [aria-label=Channels] button[data-v="${opts.ch}"]').click(); true`);
  if (opts.rate) await b.ev(`(() => { const s = document.querySelector('dialog[open] select[aria-label="Sample rate"]'); s.value = '${opts.rate}'; s.dispatchEvent(new Event('change')); })()`);
  if (opts.bits) await b.ev(`(() => { const s = document.querySelector('dialog[open] select[aria-label="Bit depth"]'); s.value = '${opts.bits}'; s.dispatchEvent(new Event('change')); })()`);
  if (opts.norm) await b.ev(`(() => { const c = document.querySelector('dialog[open] input[aria-label="Normalize loudness"]'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
  const info = await b.ev(`document.querySelector('dialog[open] .ed-audio-exp-info').textContent`);
  // Chrome overwrites a same-named download, so keep each export in its own folder.
  const keep = path.join(work, `done-${Date.now()}`);
  fs.mkdirSync(keep, { recursive: true });
  for (const n of fs.existsSync(dl) ? fs.readdirSync(dl) : []) fs.renameSync(path.join(dl, n), path.join(keep, n));
  const before = new Set();
  await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-primary').click(); true`);
  // Export is one action now: it saves the file and closes the dialog (a failure leaves the dialog open with a note).
  await b.waitFor('!document.querySelector("dialog[open] .ed-audio-exp") || /failed|cancel/i.test(document.querySelector("dialog[open] .ed-audio-note:last-of-type")?.textContent || "")', 90000, `${fmt} export`);
  const failed = await b.ev(`(() => { const n = [...document.querySelectorAll('dialog[open] .ed-audio-note')].map((x) => x.textContent).join(' | '); return /failed/i.test(n) ? n : ''; })()`);
  if (failed) { await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); true`); return { failed, info }; }
  const meta = await b.ev(`(() => { const x = window.__edMount.oxiAudio.lastExport; return x ? x.meta + (x.note ? ' · ' + x.note : '') : ''; })()`);
  let file = null;
  for (let i = 0; i < 100 && !file; i++) {
    await sleep(100);
    const fresh = (fs.existsSync(dl) ? fs.readdirSync(dl) : []).filter((n) => !before.has(n) && !n.endsWith('.crdownload'));
    if (fresh.length) file = path.join(dl, fresh[0]);
  }
  await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)')?.click(); true`);
  await sleep(150);
  return { file, meta, info };
}

try {
  await b.goto(base, 1500);
  await b.mountEditor();
  check(await b.ev('!!document.querySelector(".ed-audio-empty") && !document.querySelector(".ed-audio-empty").hidden'), 'empty state shows the drop zone');

  /* ---- 1. open two files */
  await b.setFiles([path.join(fix, 'a.wav'), path.join(fix, 'b.mp3')]);
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 30000, 'two tracks');
  for (let i = 0, last = -1; i < 40; i++) { const p = (await E('E.view')).pps; if (p === last) break; last = p; await sleep(120); }
  let st = await b.state();
  check(st.tracks.length === 2, 'two files open on two tracks');
  const ca = st.tracks[0].clips[0], cb = st.tracks[1].clips[0];
  check(near(ca.srcDur, 6, 0.01) && near(cb.srcDur, 4, 0.06), 'decoded durations', `a=${ca.srcDur.toFixed(3)} b=${cb.srcDur.toFixed(3)}`);

  /* ---- 2. drag clip b to start at 2 s (real mouse) */
  await b.ev('document.activeElement && document.activeElement.blur(); true');
  const r2 = await laneRect(1), v0 = await E('E.view');
  const y2 = r2.y + 60;
  await b.drag(r2.x + (await xAt(1)), y2, r2.x + (await xAt(3)), y2);
  st = await b.state();
  check(near(st.tracks[1].clips[0].start, 2, 0.1), 'drag moves clip to ~2 s', `start=${st.tracks[1].clips[0].start.toFixed(3)}`);
  const ids0 = st.tracks[1].clips[0].id;

  /* ---- 3. seek on the ruler, split with S */
  const rr = await b.rect('.ed-audio-ruler');
  await b.click(rr.x + (await xAt(3)), rr.y + 20);
  const pos = await E('E.position');
  check(near(pos, 3, 0.05), 'ruler click seeks', `pos=${pos.toFixed(3)}`);
  await b.key('s');
  st = await b.state();
  check(st.tracks[1].clips.length === 2 && st.tracks[0].clips.length === 1, 'S splits only the selected clip at the playhead', `t2 clips=${st.tracks[1].clips.length}`);
  const [left, right] = st.tracks[1].clips;
  check(near(left.start + left.srcDur, right.start, 0.001) && near(left.srcDur, 1, 0.1), 'split halves are contiguous', `left=${left.srcDur.toFixed(3)} right=${right.srcDur.toFixed(3)}`);

  /* ---- 4. delete the right part */
  await b.key('Delete');
  st = await b.state();
  check(st.tracks[1].clips.length === 1 && near(st.tracks[1].clips[0].start, left.start, 0.001), 'Delete removes the selected half');
  const depth = await E('E.undoDepth');

  /* ---- 5. fade-in by dragging the handle, fade-out and gain in the inspector */
  const r1 = await laneRect(0);
  await b.click(r1.x + (await xAt(4.5)), r1.y + 60); // select clip a (and move the playhead)
  st = await b.state();
  let selc = await E('E.selection');
  check(selc.clips.length === 1 && selc.clips[0] === st.tracks[0].clips[0].id, 'click selects clip a');
  const hx = r1.x + (await xAt(0)), hy = r1.y + 4 + 17;
  await b.drag(hx + 1, hy, r1.x + (await xAt(1.0)), hy, 10);
  st = await b.state();
  check(near(st.tracks[0].clips[0].fadeIn, 1.0, 0.08), 'dragging the fade handle sets the fade in', `fadeIn=${st.tracks[0].clips[0].fadeIn.toFixed(3)}`);
  const setSlider = (label, v) => b.ev(`(() => { const s = document.querySelector('.ed-audio-insp input[aria-label="${label}"]'); s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return s.value; })()`);
  await setSlider('Fade out', 2);
  await setSlider('Gain', -6);
  st = await b.state();
  check(near(st.tracks[0].clips[0].fadeOut, 2, 0.001) && near(st.tracks[0].clips[0].gainDb, -6, 0.001), 'inspector sets fade out and gain');

  /* ---- 6. undo / redo */
  await b.key('z', { mods: 2 });
  st = await b.state();
  const undoneGain = st.tracks[0].clips[0].gainDb;
  await b.key('z', { mods: 2 | 8 });
  st = await b.state();
  check(undoneGain === 0 && near(st.tracks[0].clips[0].gainDb, -6, 0.001), 'Ctrl+Z undoes the gain, Ctrl+Shift+Z redoes it');
  await b.key('y', { mods: 2 });
  st = await b.state();
  check(st.tracks[0].clips[0].gainDb === -6, 'Ctrl+Y with nothing to redo changes nothing');

  /* ---- 7. range selection: delete closes the gap, undo restores */
  await b.key('r');
  const durBefore = Math.max(...(await b.state()).tracks.map((t) => Math.max(...t.clips.map((c) => c.start + c.srcDur / c.speed))));
  await b.drag(r1.x + (await xAt(4.0)), r1.y + 70, r1.x + (await xAt(4.5)), r1.y + 70, 8);
  selc = await E('E.selection');
  check(selc.range && near(selc.range.b - selc.range.a, 0.5, 0.1), 'range tool drag selects ~0.5 s', JSON.stringify(selc.range));
  await b.key('Delete');
  st = await b.state();
  const durAfter = Math.max(...st.tracks.map((t) => Math.max(...t.clips.map((c) => c.start + c.srcDur / c.speed))));
  check(near(durBefore - durAfter, 0.5, 0.1) && st.tracks[0].clips.length === 2, 'Delete on a range removes it and closes the gap', `${durBefore.toFixed(2)} -> ${durAfter.toFixed(2)}`);
  await b.key('z', { mods: 2 });
  st = await b.state();
  check(st.tracks[0].clips.length === 1 && near(st.tracks[0].clips[0].srcDur, 6, 0.001), 'undo restores the range delete');
  await b.key('v');

  /* ---- 8. playback */
  await b.key('Home');
  await b.key(' ');
  await sleep(900);
  const p1 = await E('E.position');
  const playing = await E('E.playing');
  await b.key(' ');
  const p2 = await E('E.position');
  check(playing && p1 > 0.5 && p1 < 1.4 && !(await E('E.playing')) && near(p2, p1, 0.4), 'Space plays, the playhead moves in real time, Space pauses', `at 0.9s: ${p1.toFixed(2)}, paused at ${p2.toFixed(2)}`);

  /* ---- 9. export WAV (whole project, 16-bit stereo 48k) */
  const durProject = 6;
  const wav = await exportAs('wav');
  check(!!wav.file, 'WAV export downloads a file', wav.failed || wav.meta);
  let wp;
  if (wav.file) {
    wp = probe(wav.file);
    check(wp.codec === 'pcm_s16le' && wp.channels === 2 && wp.rate === 48000 && near(wp.duration, durProject, 0.02), 'WAV decodes: 16-bit, stereo, 48 kHz, duration', JSON.stringify(wp));
    const w1 = rms(wav.file, 0.0, 0.15), w2 = rms(wav.file, 3.5, 4.0), w3 = rms(wav.file, 5.85, 6.0), w4 = rms(wav.file, 2.2, 2.9);
    check(near(w2, 0.1768, 0.03), 'unfaded region is at the expected level (440 Hz, 0.5 peak, -6 dB)', `rms=${w2.toFixed(4)}`);
    check(w1 < w2 * 0.35, 'start of the fade-in is quieter than the steady part', `${w1.toFixed(4)} vs ${w2.toFixed(4)}`);
    check(w3 < w2 * 0.35, 'end of the fade-out is quieter than the steady part', `${w3.toFixed(4)} vs ${w2.toFixed(4)}`);
    check(w4 > w2 * 1.5, 'the second track (880 Hz, 2 to 3 s) is mixed in', `${w4.toFixed(4)} vs ${w2.toFixed(4)}`);
  }

  /* ---- 10. FLAC and Opus through the engine */
  for (const [fmt, codec] of [['flac', 'flac'], ['opus', 'opus']]) {
    const r = await exportAs(fmt);
    check(!!r.file, `${fmt.toUpperCase()} export downloads a file`, r.failed || (r.meta || '').replace(/\n/g, ' '));
    if (r.file) {
      const p = probe(r.file);
      check(p.codec === codec && p.channels === 2 && near(p.duration, durProject, 0.04), `${fmt.toUpperCase()} decodes: stereo, duration`, JSON.stringify(p));
      const q2 = rms(r.file, 3.5, 4.0), q1 = rms(r.file, 0.0, 0.15), q3 = rms(r.file, 5.85, 6.0);
      check(q1 < q2 * 0.4 && q3 < q2 * 0.4, `${fmt.toUpperCase()}: the faded regions are quieter`, `${q1.toFixed(3)} / ${q3.toFixed(3)} vs ${q2.toFixed(3)}`);
    }
  }

  /* ---- 11. mono, 44.1 kHz, 24-bit WAV of a selection, with loudness normalisation */
  await b.key('r');
  await b.drag(r1.x + (await xAt(1.0)), r1.y + 70, r1.x + (await xAt(3.0)), r1.y + 70, 8);
  const sel2 = await E('E.selection');
  const w24 = await exportAs('wav', { scope: 'sel', ch: 1, rate: 44100, bits: 24, norm: true });
  check(!!w24.file, 'selection export, mono, 44.1 kHz, 24-bit, normalized', w24.failed || (w24.meta || '').replace(/\n/g, ' '));
  if (w24.file) {
    const p = probe(w24.file);
    const want = sel2.range.b - sel2.range.a;
    check(p.channels === 1 && p.rate === 44100 && p.codec === 'pcm_s24le' && near(p.duration, want, 0.02), 'selection WAV: mono, 44.1 kHz, 24-bit, duration', `${JSON.stringify(p)} want=${want.toFixed(3)}`);
    const lu = spawnSync('ffmpeg', ['-nostats', '-i', w24.file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const m = lu.match(/I:\s+(-?[\d.]+) LUFS/g);
    const last = m ? Number(m[m.length - 1].match(/-?[\d.]+/)[0]) : NaN;
    check(Number.isFinite(last) && near(last, -16, 1.5) || /limited/.test(w24.meta), 'loudness normalisation reaches the target (or reports the peak limit)', `I=${last} meta=${(w24.meta || '').replace(/\n/g, ' ')}`);
  }

  /* ---- 12. session persists across a reload; New clears it */
  await sleep(900);
  await b.unmountEditor();
  await b.goto(base, 1500);
  await b.mountEditor();
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 20000, 'restored tracks');
  st = await b.state();
  check(st.tracks.length === 2 && near(st.tracks[0].clips[0].fadeIn, 1, 0.1) && st.tracks[1].clips.length === 1, 'session restored after reload with the edits intact');
  await b.ev(`document.querySelector('[data-id=new]').click(); true`);
  await b.waitFor('document.querySelector("dialog[open] .ed-audio-primary")', 3000, 'new dialog');
  await b.ev(`document.querySelector('dialog[open] .ed-audio-primary').click(); true`);
  await sleep(500);
  st = await b.state();
  check(st.tracks.length === 0, 'New clears the project');
  await b.unmountEditor();
  await b.goto(base, 1500);
  await b.mountEditor();
  await sleep(600);
  st = await b.state();
  check(st.tracks.length === 0, 'and the session is gone after a reload');

  console.log('console errors:', b.errors.length ? b.errors : 'none');
  check(b.errors.length === 0, 'no console errors');
} catch (e) {
  fails++;
  console.log('FAIL  script error:', e.stack || e);
  console.log('console errors:', b.errors);
} finally {
  await b.close();
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
