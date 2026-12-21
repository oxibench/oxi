// Shared by the audio editor checks: ffprobe/ffmpeg measurements and the export dialog driver.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './audio-editor-lib.mjs';

export const near = (a, b, tol) => Math.abs(a - b) <= tol;

export function makeReporter() {
  const r = { passes: 0, fails: 0 };
  r.check = (ok, what, extra = '') => { if (ok) r.passes++; else r.fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra ? '  ' + extra : ''}`); };
  return r;
}
export function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate,bits_per_sample,bits_per_raw_sample:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout || '{}');
  const s = (j.streams || [])[0] || {};
  return { codec: s.codec_name, channels: s.channels, rate: Number(s.sample_rate), bits: Number(s.bits_per_raw_sample || s.bits_per_sample || 0), duration: Number(j.format && j.format.duration) };
}
/** RMS of a window; `ch` picks 'mix' (L+R)/2, 'l' or 'r'. */
export function rms(file, t0, t1, ch = 'mix') {
  const pan = ch === 'l' ? 'pan=mono|c0=c0' : ch === 'r' ? 'pan=mono|c0=c1' : 'pan=mono|c0=0.5*c0+0.5*c1';
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t0), '-t', String(t1 - t0), '-i', file, '-af', pan, '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const f = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
  let s = 0;
  for (const v of f) s += v * v;
  return Math.sqrt(s / Math.max(1, f.length));
}
export function peakDb(file) {
  const r = spawnSync('ffmpeg', ['-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = r.match(/max_volume:\s+(-?[\d.]+) dB/);
  return m ? Number(m[1]) : NaN;
}

export function exporter(b, dl, work) {
  return async function exportAs(fmt, opts = {}) {
    const keep = path.join(work, `done-${Date.now()}`);
    fs.mkdirSync(keep, { recursive: true });
    for (const n of fs.existsSync(dl) ? fs.readdirSync(dl) : []) fs.renameSync(path.join(dl, n), path.join(keep, n));
    // opts.open === false: the dialog is already open (a quick job opened it with its preset); fmt null keeps the preset's format
    if (opts.open !== false) await b.ev(`document.querySelector('[data-id=export]').click(); true`);
    await b.waitFor('document.querySelector("dialog.ed-audio-dlg[open] .ed-audio-seg")', 5000, 'export dialog');
    if (fmt) await b.ev(`document.querySelector('dialog[open] .ed-audio-seg button[data-v=${fmt}]').click(); true`);
    if (opts.scope) await b.ev(`document.querySelector('dialog[open] [aria-label="What to export"] button[data-v=${opts.scope}]').click(); true`);
    if (opts.ch) await b.ev(`document.querySelector('dialog[open] [aria-label=Channels] button[data-v="${opts.ch}"]').click(); true`);
    for (const [label, v] of [['Sample rate', opts.rate], ['Bit depth', opts.bits], ['Opus bitrate', opts.bitrate], ['MP3 bitrate', opts.mp3rate], ['Vorbis quality', opts.quality]]) {
      if (v) await b.ev(`(() => { const s = document.querySelector('dialog[open] select[aria-label="${label}"]'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
    }
    if (opts.norm) await b.ev(`(() => { const c = document.querySelector('dialog[open] input[aria-label="Normalize loudness"]'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
    // false (not just missing) switches a setting off that an earlier preset may have left on
    for (const [k, label] of [['norm', 'Normalize loudness'], ['fade', 'Fade the edges']]) {
      if (opts[k] === false) await b.ev(`(() => { const c = document.querySelector('dialog[open] input[aria-label="${label}"]'); if (c && c.checked) { c.checked = false; c.dispatchEvent(new Event('change')); } return true; })()`);
    }
    await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-primary').click(); true`);
    if (opts.cancelAfterMs != null) {
      await b.waitFor('!document.querySelector("dialog[open] .ed-audio-exp-prog").hidden', 10000, 'progress');
      await sleep(opts.cancelAfterMs);
      const status = await b.ev(`document.querySelector('dialog[open] .ed-audio-exp-status').textContent`);
      await b.ev(`document.querySelector('dialog[open] .ed-audio-exp-prog .ed-audio-btn').click(); true`);
      await sleep(800);
      const note = await b.ev(`[...document.querySelectorAll('dialog[open] .ed-audio-note')].map((x) => x.textContent).join(' | ')`);
      const files = fs.readdirSync(dl);
      await b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)').click(); true`);
      return { cancelled: true, note, status, files };
    }
    // Export is one action now: it saves the file and closes the dialog (a failure leaves the dialog open with a note).
    await b.waitFor('!document.querySelector("dialog[open] .ed-audio-exp") || /failed/i.test([...document.querySelectorAll("dialog[open] .ed-audio-note")].map((x) => x.textContent).join(" "))', 120000, `${fmt} export`);
    const failed = await b.ev(`(() => { const n = [...document.querySelectorAll('dialog[open] .ed-audio-note')].map((x) => x.textContent).join(' | '); return /failed/i.test(n) ? n : ''; })()`);
    const closeDlg = () => b.ev(`document.querySelector('dialog[open] .ed-audio-dlg__f .ed-audio-btn:not(.ed-audio-primary)')?.click(); true`);
    if (failed) { await closeDlg(); return { failed }; }
    const meta = await b.ev(`(() => { const x = window.__edMount.oxiAudio.lastExport; return x ? x.meta + (x.note ? ' · ' + x.note : '') : ''; })()`);
    let file = null;
    for (let i = 0; i < 100 && !file; i++) {
      await sleep(100);
      const fresh = (fs.existsSync(dl) ? fs.readdirSync(dl) : []).filter((n) => !n.endsWith('.crdownload'));
      if (fresh.length) file = path.join(dl, fresh[0]);
    }
    await closeDlg();
    await sleep(150);
    return { file, meta };
  };
}
