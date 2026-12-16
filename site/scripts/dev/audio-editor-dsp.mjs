// Offline check of site/editors/timestretch.js: pitch, duration and clicks.
//   node site/scripts/dev/audio-editor-dsp.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const TS = createRequire(import.meta.url)(path.join(here, '../../editors/timestretch.js'));

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
/** Strongest frequency (Hz) in x[from..to), Hann window, zero padded to 2^18, parabolic peak. */
export function peakHz(x, sr, from = 0, to = x.length, minHz = 20) {
  const n = 1 << 18;
  const re = new Float64Array(n), im = new Float64Array(n);
  const len = Math.min(to - from, n);
  for (let i = 0; i < len; i++) re[i] = x[from + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
  fft(re, im);
  let best = 0, bi = 0;
  for (let i = Math.ceil(minHz * n / sr); i < n / 2; i++) { const m = Math.hypot(re[i], im[i]); if (m > best) { best = m; bi = i; } }
  const a = Math.hypot(re[bi - 1], im[bi - 1]), b = best, c = Math.hypot(re[bi + 1], im[bi + 1]);
  const d = (a - c) / (2 * (a - 2 * b + c) || 1);
  return (bi + d) * sr / n;
}
export function maxJump(x, from = 0, to = x.length) { let m = 0; for (let i = from + 1; i < to; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sr = 48000;
  let fails = 0;
  const check = (ok, what, extra = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${extra}`); };
  const sine = (f, secs, amp = 0.8) => { const x = new Float32Array(Math.round(secs * sr)); for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr); return x; };
  for (const speed of [0.5, 0.75, 1.25, 1.5, 2, 3]) {
    const x = sine(440, 5);
    const t0 = performance.now();
    const [y] = TS.stretch([x], sr, speed);
    const ms = performance.now() - t0;
    const f = peakHz(y, sr, Math.round(sr * 0.3), y.length - Math.round(sr * 0.3));
    const jump = maxJump(y);
    const natural = 0.8 * 2 * Math.PI * 440 / sr; // largest step of the pure sine
    check(Math.abs(f - 440) <= 2, `440 Hz sine at ${speed}x keeps its pitch`, `peak ${f.toFixed(2)} Hz`);
    check(Math.abs(y.length - x.length / speed) <= 1, `  duration is length/speed`, `${y.length} vs ${(x.length / speed).toFixed(1)} frames`);
    check(jump <= natural * 1.5 + 0.01, `  no clicks`, `max step ${jump.toFixed(4)} (pure sine ${natural.toFixed(4)})`);
    console.log(`        ${ms.toFixed(0)} ms for 5 s of audio`);
  }
  // Stereo with different content per channel keeps the channels apart.
  const L = sine(440, 3), R = sine(660, 3);
  const [yl, yr] = TS.stretch([L, R], sr, 1.5);
  const fl = peakHz(yl, sr), fr = peakHz(yr, sr);
  check(Math.abs(fl - 440) <= 2 && Math.abs(fr - 660) <= 2, 'stereo channels keep their own pitch', `L ${fl.toFixed(1)} R ${fr.toFixed(1)}`);
  // A chord and a decaying pluck (musical material).
  const chord = new Float32Array(sr * 4);
  for (let i = 0; i < chord.length; i++) chord[i] = 0.25 * (Math.sin(2 * Math.PI * 220 * i / sr) + Math.sin(2 * Math.PI * 277.18 * i / sr) + Math.sin(2 * Math.PI * 329.63 * i / sr));
  const [yc] = TS.stretch([chord], sr, 0.75);
  const fc = peakHz(yc, sr, 24000, yc.length - 24000);
  check([220, 277.18, 329.63].some((f) => Math.abs(fc - f) < 2), 'chord keeps its notes at 0.75x', `strongest ${fc.toFixed(1)} Hz`);
  check(maxJump(yc) < 0.3, '  chord has no clicks', `max step ${maxJump(yc).toFixed(3)}`);
  // Length 1 and silence.
  const [one] = TS.stretch([new Float32Array(1)], sr, 2);
  check(one.length === 1, 'a 1-frame input gives 1 frame');
  const [sil] = TS.stretch([new Float32Array(sr)], sr, 1.5);
  check(sil.every((v) => v === 0), 'silence stays silent');
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
}
