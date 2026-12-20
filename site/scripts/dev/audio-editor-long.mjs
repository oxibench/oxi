// Audio editor on a 60-minute file: how long it takes to open, how long each redraw takes while scrolling at the
// whole-file view and zoomed in, how many frames run long, and a 10 s export from 59:00 that must hold the beep
// placed there. Limits are generous (a busy CI machine must pass); the measured numbers are printed.
//
//   PORT=8380 node site/scripts/dev/audio-editor-long.mjs [workDir]
// The fixture is made with ffmpeg (60 min mono MP3, 64 kb/s, about 29 MB) in a throwaway folder.
import { launch, sleep } from './audio-editor-lib.mjs';
import { exporter, makeReporter, near, probe } from './audio-editor-helpers.mjs';
import { scratchDir, workDir } from './editors-fixtures.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const work = workDir(process.argv[2], 'audio-long');
const fix = scratchDir('audio-long-fx');
const dl = path.join(work, 'dl');
fs.rmSync(dl, { recursive: true, force: true });
const base = `http://localhost:${process.env.PORT || 8380}/?mode=simple`;
const R = makeReporter();
const { check } = R;
const SR = 48000;

const long = path.join(fix, 'hour.mp3');
const g = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.3*t))+0.4*sin(2*PI*1000*t)*between(t\\,3540\\,3541):s=22050:d=3600', '-ac', '1', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '64k', long]);
if (g.status !== 0 || !fs.existsSync(long)) { console.log('FAIL  could not make the 60-minute fixture', String(g.stderr)); process.exit(1); }
console.log(`fixture: ${(fs.statSync(long).size / 1e6).toFixed(1)} MB, ${probe(long).duration.toFixed(0)} s`);

function pcm(file, t0, t1) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t0), '-t', String(t1 - t0), '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
}
function amp(file, f, t0, t1) {
  const x = pcm(file, t0, t1);
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) { const a = (2 * Math.PI * f * i) / SR; re += x[i] * Math.cos(a); im -= x[i] * Math.sin(a); }
  return (2 * Math.hypot(re, im)) / Math.max(1, x.length);
}

const b = await launch({ width: 1440, height: 900, downloads: dl });
const E = (expr) => b.editor(expr);
const exportAs = exporter(b, dl, work);
/** Scroll the timeline with `n` wheel events, one per frame, and return the redraw times and the frame gaps. */
async function scroll(n, dx) {
  const lr = await b.rect('.ed-audio-lanes');
  await E('E.perf.reset()');
  await b.ev(`(() => { window.__gaps = []; let last = performance.now(); window.__rafOn = true; const f = (t) => { window.__gaps.push(t - last); last = t; if (window.__rafOn) requestAnimationFrame(f); }; requestAnimationFrame(f); return true; })()`);
  for (let i = 0; i < n; i++) { await b.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: lr.x + 500, y: lr.y + 60, deltaX: dx, deltaY: 0 }); await sleep(16); }
  await sleep(200);
  const gaps = await b.ev(`(() => { window.__rafOn = false; return window.__gaps.slice(2); })()`);
  const d = await E('E.perf.draws');
  const sorted = [...gaps].sort((x, y) => x - y);
  return { draws: d, frames: gaps.length, gapP95: sorted[Math.floor(sorted.length * 0.95)] || 0, long: gaps.filter((x) => x > 50).length };
}
const fmt = (r) => `${r.draws.n} redraws, mean ${r.draws.mean.toFixed(2)} ms, p95 ${r.draws.p95.toFixed(2)} ms, worst ${r.draws.max.toFixed(1)} ms; frames p95 ${r.gapP95.toFixed(1)} ms, ${r.long} over 50 ms of ${r.frames}`;

try {
  await b.goto(base, 1500);
  await b.mountEditor();
  const t0 = Date.now();
  await b.setFiles([long]);
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 1', 240000, 'the hour to open');
  await b.waitFor('!document.querySelector(".ed-audio").classList.contains("is-busy")', 240000, 'decoding to finish');
  const openS = (Date.now() - t0) / 1000;
  const s = await b.state();
  const c = s.tracks[0].clips[0];
  check(near(c.srcDur, 3600, 0.5) && openS < 180, 'a 60-minute MP3 opens (decode and waveform) in under 3 minutes', `${openS.toFixed(1)} s, ${c.srcDur.toFixed(1)} s long`);
  await sleep(500);

  // the whole hour in view: sideways scrolling at fit
  await b.key('f'); await sleep(600);
  const fv = await E('E.view');
  check(fv.pps * 3600 <= fv.laneW && fv.pps * 3600 > fv.laneW * 0.8, 'F fits the whole hour on one screen', `${fv.pps.toFixed(3)} px/s × 3600 s = ${(fv.pps * 3600).toFixed(0)} of ${fv.laneW} px`);
  await b.key('+', { text: '+' }); await sleep(300); // a little in, so there is room to scroll
  let r = await scroll(60, 120);
  console.log(`   fit view: ${fmt(r)}`);
  check(r.draws.n >= 10 && r.draws.p95 < 25 && r.draws.max < 120, 'near the whole-hour view: each redraw while scrolling stays under 25 ms (95th percentile)', fmt(r));
  // zoomed in to the waveform's finest level, then scrolled
  for (let i = 0; i < 40 && (await E('E.view')).pps < 3000; i++) await b.key('+', { text: '+' });
  await sleep(300);
  const pps = (await E('E.view')).pps;
  r = await scroll(80, 200);
  console.log(`   zoomed (${pps.toFixed(0)} px/s): ${fmt(r)}`);
  check(r.draws.n >= 10 && r.draws.p95 < 25 && r.draws.max < 120, `zoomed in (${pps.toFixed(0)} px/s): each redraw stays under 25 ms`, fmt(r));
  check(r.long <= Math.max(3, r.frames * 0.05), 'zoomed scrolling: at most 5 % of frames run over 50 ms', `${r.long} of ${r.frames}`);
  // the far end of the file, zoomed
  await b.key('End'); await sleep(400);
  r = await scroll(40, -200);
  console.log(`   zoomed at the end: ${fmt(r)}`);
  check(r.draws.p95 < 25, 'zoomed at 59:59: redraws stay under 25 ms', fmt(r));

  // a 10 s selection at 58:55–59:05 exports with the beep at 59:00–59:01 in it
  await b.key('End'); await sleep(200);
  await b.key(']', { code: 'BracketRight' }); await sleep(200);
  await b.ev(`(() => { const f = (l) => document.querySelector('.ed-audio-insp input[aria-label="' + l + '"]'); const set = (l, v) => { const i = f(l); i.focus(); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); }; set('End', '3545'); set('Start', '3535'); return true; })()`);
  await sleep(300);
  const rg = await E('E.selection.range');
  check(rg && near(rg.a, 3535, 0.01) && near(rg.b, 3545, 0.01), 'a range typed at 58:55–59:05', JSON.stringify(rg));
  const te = Date.now();
  const ex = await exportAs('wav', { scope: 'sel', ch: '1' });
  const exS = (Date.now() - te) / 1000;
  const pr = probe(ex.file);
  const beep = amp(ex.file, 1000, 5.2, 5.8), before = amp(ex.file, 1000, 2, 4), bed = amp(ex.file, 220, 2, 4);
  check(near(pr.duration, 10, 0.02) && beep > 0.3 && before < 0.01 && bed > 0.05, 'the 10 s export from 58:55 holds the beep at 59:00 and the 220 Hz bed', `${pr.duration.toFixed(3)} s in ${exS.toFixed(1)} s, beep ${beep.toFixed(3)}, before ${before.toFixed(4)}, bed ${bed.toFixed(3)}`);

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
