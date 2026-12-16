// Checks for the audio editor fixes: pitch-preserving speed (preview buffer and export), mono through the
// mix, project sample rate, J/K/L shuttle, MP3 (when the engine lists it).
//   PORT=8108 node site/scripts/dev/audio-editor-fixes.mjs [fixtureDir] [workDir]
import { launch, sleep } from './audio-editor-lib.mjs';
import { exporter, makeReporter, probe, near } from './audio-editor-helpers.mjs';
import { makeFixtures } from './editors-fixtures.mjs';
import { peakHz, maxJump } from './audio-editor-dsp.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fix = makeFixtures(process.argv[2] || path.join(os.homedir(), '.cache/oxi-editors-fx'));
const work = process.argv[3] || path.join(os.homedir(), '.cache/oxi-ed-work-fixes');
fs.rmSync(work, { recursive: true, force: true });
const dl = path.join(work, 'dl');
fs.mkdirSync(dl, { recursive: true });
const R = makeReporter();
const { check } = R;
const base = `http://localhost:${process.env.PORT || 8108}/?mode=simple`;

function decodeMono(file, sr = 48000) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
}

const b = await launch({ width: 1440, height: 900, downloads: dl });
if (process.env.TRACE) { const ev0 = b.ev; b.ev = async (x) => { console.error('ev>', String(x).slice(0, 110).replace(/\s+/g, ' ')); return ev0(x); }; }
if (process.env.TRACE) setInterval(async () => { const r = await Promise.race([b.cdp('Runtime.evaluate', { expression: '1+1', returnByValue: true }).then(() => 'alive'), sleep(3000).then(() => 'PAGE BLOCKED')]); console.error('watchdog:', r); if (r !== 'alive' && !globalThis.__paused) { globalThis.__paused = true; const shot = await Promise.race([b.cdp('Page.captureScreenshot', { format: 'png' }).then((x) => { fs.writeFileSync(path.join(os.homedir(), '.cache/blocked.png'), Buffer.from(x.data, 'base64')); return 'shot saved'; }), sleep(5000).then(() => 'shot hung')]); console.error(shot); b.cdp('Debugger.pause'); } }, 10000).unref();
if (process.env.TRACE) { await b.cdp('Debugger.enable'); b.on((m) => { if (m.method === 'Debugger.paused') console.error('PAUSED AT', m.params.callFrames.slice(0, 8).map((f) => `${f.functionName}@${f.url.split('/').pop()}:${f.location.lineNumber + 1}`).join(' < ')); }); }
const ping = async (tag) => { if (process.env.TRACE) console.error('ping', tag, await Promise.race([b.cdp('Runtime.evaluate', { expression: '1' }).then(() => 'alive'), sleep(3000).then(() => 'BLOCKED')])); };
const E = (expr) => b.editor(expr);
const exportAs = exporter(b, dl, work);
const setSlider = (label, v) => b.ev(`(() => { const s = document.querySelector('.ed-audio-insp input[aria-label="${label}"]'); s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); return s.value; })()`);
const setCheck = (label, on) => b.ev(`(() => { const c = document.querySelector('.ed-audio-insp input[aria-label="${label}"]'); if (c.checked !== ${on}) { c.checked = ${on}; c.dispatchEvent(new Event('change', { bubbles: true })); } return c.checked; })()`);
const newProject = async () => {
  await b.ev(`document.querySelector('[data-id=new]').click(); true`);
  await sleep(200);
  await b.ev(`(() => { const d = document.querySelector('dialog[open]'); if (d) d.querySelector('.ed-audio-primary').click(); return true; })()`);
  await sleep(300);
};
const open = async (...names) => {
  await b.setFiles(names.map((n) => path.join(fix, n)));
  await b.waitFor(`window.__edMount.oxiAudio.state.tracks.length >= ${names.length}`, 30000, 'tracks');
  await sleep(500);
};
const clipOf = async (i = 0) => (await b.state()).tracks[i].clips[0];
const selectClip = async (i = 0) => {
  const st = await b.state();
  await b.ev(`(() => { const c = [...document.querySelectorAll('.ed-audio-lanecv')][${i}]; return !!c; })()`);
  const id = st.tracks[i].clips[0].id;
  // Click the clip body with a real mouse press so the inspector shows it.
  const r = await b.rect('.ed-audio-lanecv', i);
  await b.click(r.x + 200, r.y + 60);
  const sel = await E('E.selection');
  if (!sel.clips.includes(id)) throw new Error('clip not selected');
  return id;
};

try {
  await b.goto(base, 1500);
  await b.mountEditor();

  /* ---------------- 1. speed without changing pitch */
  await open('a.wav');
  let id = await selectClip(0);
  for (const speed of [1.5, 0.75]) {
    await ping('iter start ' + speed);
    await setCheck('Keep pitch', true);
    await ping('after setCheck');
    await setSlider('Speed', speed);
    await ping('after setSlider');
    const early = await E(`E.stretched(${JSON.stringify(id)})`);
    await b.waitFor(`window.__edMount.oxiAudio.stretched(${JSON.stringify(id)})`, 20000, 'stretched buffer');
    const st = await E(`E.stretched(${JSON.stringify(id)}, true)`);
    const x = new Float32Array(Uint8Array.from(Buffer.from(st.data, 'base64')).buffer);
    const f = peakHz(x, st.sr, Math.round(st.sr * 0.3), x.length - Math.round(st.sr * 0.3));
    check(early === null, `${speed}×: the preview does not play until the pitch-true buffer is ready`);
    check(Math.abs(f - 440) <= 2, `${speed}×: preview buffer keeps 440 Hz (±2)`, `peak ${f.toFixed(2)} Hz`);
    check(Math.abs(x.length - 6 * st.sr / speed) <= 1, `${speed}×: preview buffer length = length/speed (±1 frame)`, `${x.length} vs ${(6 * st.sr / speed).toFixed(1)}`);
    const jump = maxJump(x), nat = 0.5 * 2 * Math.PI * 440 / st.sr;
    check(jump <= nat * 1.5 + 0.01, `${speed}×: no clicks in the preview buffer`, `max step ${jump.toFixed(4)} (sine itself ${nat.toFixed(4)})`);
    await ping('before export');
    if (process.env.SKIPEXP) continue;
    const ex = await exportAs('wav', {});
    await ping('after export');
    const p = probe(ex.file);
    const y = decodeMono(ex.file);
    const fe = peakHz(y, 48000, 14400, y.length - 14400);
    check(Math.abs(fe - 440) <= 2, `${speed}×: exported WAV is 440 Hz (FFT)`, `peak ${fe.toFixed(2)} Hz`);
    check(Math.abs(p.duration - 6 / speed) <= 1 / 48000 + 0.002, `${speed}×: exported duration = 6/${speed} s (ffprobe)`, `${p.duration.toFixed(4)} vs ${(6 / speed).toFixed(4)}`);
    check(maxJump(y) <= nat * 1.5 + 0.01 + 0.0001, `${speed}×: exported WAV has no clicks`, `max step ${maxJump(y).toFixed(4)}`);
  }
  // Keep pitch off: tape-style, the pitch follows the speed.
  await setSlider('Speed', 1.5);
  await setCheck('Keep pitch', false);
  {
    const ex = await exportAs('wav', {});
    const y = decodeMono(ex.file);
    const fe = peakHz(y, 48000, 14400, y.length - 14400);
    check(Math.abs(fe - 660) <= 3 && near(probe(ex.file).duration, 4, 0.01), 'Keep pitch off: 1.5× gives 660 Hz and 4 s (tape)', `peak ${fe.toFixed(1)} Hz`);
  }
  await setCheck('Keep pitch', true);

  /* ---------------- 2. preview plays the stretched clip (not the raw one) */
  {
    const st = await b.state();
    check(st.tracks[0].clips[0].keepPitch !== false, 'Keep pitch is on by default for a new clip');
  }

  /* ---------------- 3. mono stays mono */
  await newProject();
  await open('mono440.wav');
  let ex = await exportAs('wav', {});
  let p = probe(ex.file);
  check(p.channels === 1, 'all-mono project exports a mono file on Auto', JSON.stringify(p));
  const ym = decodeMono(ex.file);
  let pk = 0; for (let i = 0; i < ym.length; i++) pk = Math.max(pk, Math.abs(ym[i]));
  check(near(pk, 0.5, 0.02), 'mono file keeps the level (0.5 peak)', `peak ${pk.toFixed(3)}`);
  ex = await exportAs('wav', { ch: 2 });
  check(probe(ex.file).channels === 2, 'choosing Stereo still gives stereo');
  await open('a.wav');
  ex = await exportAs('wav', {});
  check(probe(ex.file).channels === 2, 'a stereo source in the mix makes Auto stereo');

  /* ---------------- 4. project sample rate */
  await newProject();
  await open('a.wav');
  await b.ev(`document.querySelector('.ed-audio-tname').click(); true`); await sleep(200);
  const hasSel = await b.ev(`!!document.querySelector('.ed-audio-insp select[aria-label="Project sample rate"]')`);
  check(hasSel, 'project panel has a sample-rate choice');
  await b.ev(`(() => { const s = document.querySelector('.ed-audio-insp select[aria-label="Project sample rate"]'); s.value = '44100'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await b.waitFor('window.__edMount.oxiAudio.rate === 44100', 20000, 'rate switch');
  await sleep(500);
  check((await b.state()).rate === 44100 && near((await clipOf()).srcDur, 6, 0.01), 'project runs at 44.1 kHz and the clip is still 6 s', `rate=${(await b.state()).rate} dur=${(await clipOf()).srcDur.toFixed(3)}`);
  ex = await exportAs('wav', {});
  p = probe(ex.file);
  check(p.rate === 44100 && near(p.duration, 6, 0.01), 'export follows the project rate (44.1 kHz, 6 s)', JSON.stringify(p));
  ex = await exportAs('wav', { rate: 48000 });
  check(probe(ex.file).rate === 48000, 'the export dialog can still pick 48 kHz');
  await b.ev(`(() => { const s = document.querySelector('.ed-audio-insp select[aria-label="Project sample rate"]'); if (s) { s.value = '48000'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
  await b.waitFor('window.__edMount.oxiAudio.rate === 48000', 20000, 'rate back');

  /* ---------------- 5. J / K / L shuttle */
  await newProject();
  await open('a.wav');
  await b.ev(`document.activeElement && document.activeElement.blur(); true`);
  await b.click(...(await (async () => { const r = await b.rect('.ed-audio-ruler'); return [r.x + 400, r.y + 15]; })()));
  const p0 = await E('E.position');
  await b.key('l');
  await sleep(500);
  check((await E('E.playing')) && (await E('E.shuttle')) === null, 'L plays forward at 1×');
  await b.key('l');
  await b.waitFor('window.__edMount.oxiAudio.shuttle', 8000, 'shuttle 2x');
  check((await E('E.shuttle')).rate === 2, 'L again shuttles at 2×');
  await b.key('l');
  await b.waitFor('window.__edMount.oxiAudio.shuttle && window.__edMount.oxiAudio.shuttle.rate === 4', 8000, 'shuttle 4x');
  const q1 = await E('E.position'); await sleep(400); const q2 = await E('E.position');
  check(q2 - q1 > 1.2 && q2 - q1 < 2.2, 'at 4× the position advances ~4 s per second', `${(q2 - q1).toFixed(2)} s in 0.4 s`);
  await b.key('j');
  await b.waitFor('window.__edMount.oxiAudio.shuttle && window.__edMount.oxiAudio.shuttle.rate === -1', 8000, 'reverse');
  const r1 = await E('E.position'); await sleep(500); const r2 = await E('E.position');
  check(r2 < r1 - 0.3, 'J plays backwards (the position falls)', `${r1.toFixed(2)} -> ${r2.toFixed(2)}`);
  await b.key('j');
  await b.waitFor('window.__edMount.oxiAudio.shuttle && window.__edMount.oxiAudio.shuttle.rate === -2', 8000, 'reverse 2x');
  check(true, 'J again goes backwards at 2×');
  await b.key('k');
  await sleep(200);
  check(!(await E('E.playing')), 'K pauses');
  const k0 = await E('E.position');
  await b.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', text: 'k', windowsVirtualKeyCode: 75 });
  await b.key('l');
  await b.key('l');
  await b.key('j');
  await b.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75 });
  const k1 = await E('E.position');
  check(near(k1 - k0, 1 / 30, 0.004) && !(await E('E.playing')), 'K held + L, L, J steps one frame net (1/30 s) and stays paused', `${((k1 - k0) * 30).toFixed(2)} frames`);

  /* ---------------- 6. MP3 */
  const mp3 = await E('E.mp3');
  const notice = await b.ev(`(() => { document.querySelector('[data-id=export]').click(); const n = document.querySelector('dialog[open] .ed-audio-mp3'); const btn = document.querySelector('dialog[open] .ed-audio-seg button[data-v=mp3]'); const r = { noticeShown: n && !n.hidden, btnShown: btn && !btn.hidden }; document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); return r; })()`);
  await sleep(300);
  if (!mp3) {
    check(notice.noticeShown && !notice.btnShown, 'manifest has no MP3: notice shown, MP3 hidden (feature detection in place, not testable yet)');
  } else {
    check(!notice.noticeShown && notice.btnShown, 'manifest lists MP3: button shown, notice gone');
    for (const br of [128, 192, 256, 320]) {
      await b.ev(`document.querySelector('[data-id=export]').click(); true`);
      await sleep(200);
      await b.ev(`(() => { document.querySelector('dialog[open] .ed-audio-seg button[data-v=mp3]').click(); const s = document.querySelector('dialog[open] select[aria-label="MP3 bitrate"]'); s.value = '${br}'; s.dispatchEvent(new Event('change')); })()`);
      await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); true`);
      await sleep(200);
      const e = await exportAs('mp3', { mp3rate: br });
      if (e.failed) { check(false, `MP3 ${br}`, e.failed); continue; }
      const pr = probe(e.file);
      check(pr.codec === 'mp3' && near(pr.duration, 6, 0.1), `MP3 ${br} kbps decodes (ffprobe)`, JSON.stringify(pr));
    }
  }

  const errs = b.errors.filter((e) => !/favicon/.test(e));
  check(errs.length === 0, 'no console errors', errs.join(' | '));
} catch (e) {
  check(false, 'script error', String(e && e.stack || e));
} finally {
  await b.close();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
