// Offline checks of the audio editor's DSP library (site/editors/audio.js → DSP): noise reduction, de-click,
// de-ess, gate, limiter, true peak, loudness, silence finding, EQ biquads; round 2: tempo detection, adaptive
// noise reduction, the reverb impulse response. Every check measures a number.
//   node site/scripts/dev/audio-editor-fx.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeReporter } from './audio-editor-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { DSP } = createRequire(import.meta.url)(path.join(here, '../../editors/audio.js'));
const R = makeReporter();
const { check } = R;
const sr = 48000;
const dB = (x) => 20 * Math.log10(Math.max(1e-12, x));
const rmsOf = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
const S = (t) => Math.round(t * sr);
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
/** Amplitude of the f Hz component in x[a..b) (correlation with sin and cos). */
const toneAmp = (x, f, a, b) => { let s = 0, c = 0; for (let i = a; i < b; i++) { const w = (2 * Math.PI * f * i) / sr; s += x[i] * Math.sin(w); c += x[i] * Math.cos(w); } return (2 * Math.hypot(s, c)) / (b - a); };

/* ---------------- noise reduction */
{
  const len = S(4);
  const clean = new Float32Array(len), noisy = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const on = (t >= 0.5 && t < 1.5) || (t >= 2 && t < 3);
    clean[i] = on ? 0.3 * Math.sin(2 * Math.PI * 1000 * t) : 0;
    noisy[i] = clean[i] + 0.01 * gauss(); // −40 dBFS white noise
  }
  const [same] = DSP.denoise([noisy], sr, { amount: 0, sens: 6 });
  let maxd = 0;
  for (let i = 0; i < len; i++) maxd = Math.max(maxd, Math.abs(same[i] - noisy[i]));
  check(maxd < 1e-5, 'noise reduction with 0 dB reduction gives the input back exactly', `max difference ${maxd.toExponential(2)}`);

  const prof = DSP.profileOf([noisy], sr, 0, S(0.45));
  check(prof && prof.db.length === 1025, 'a noise profile is learned from 0.45 s of room tone', `${prof && prof.db.length} bins`);
  const t0 = performance.now();
  const [y] = DSP.denoise([noisy], sr, { amount: 18, sens: 6, profile: prof });
  const ms = performance.now() - t0;
  const gapBefore = rmsOf(noisy, S(1.65), S(1.9)), gapAfter = rmsOf(y, S(1.65), S(1.9));
  check(dB(gapBefore) - dB(gapAfter) >= 15, 'learned profile: hiss between the notes drops by at least 15 dB (18 dB asked)', `${dB(gapBefore).toFixed(1)} → ${dB(gapAfter).toFixed(1)} dBFS`);
  const tb = toneAmp(noisy, 1000, S(0.8), S(1.2)), ta = toneAmp(y, 1000, S(0.8), S(1.2));
  check(Math.abs(dB(ta) - dB(tb)) < 0.5, '  the 1 kHz note keeps its level (within 0.5 dB)', `${dB(tb).toFixed(2)} → ${dB(ta).toFixed(2)} dB`);
  let err = 0;
  for (let i = S(0.8); i < S(1.2); i++) err += (y[i] - clean[i]) ** 2;
  const snrB = dB(rmsOf(clean, S(0.8), S(1.2)) / rmsOf(noisy.map((v, i) => v - clean[i]), S(0.8), S(1.2))), snrA = dB(rmsOf(clean, S(0.8), S(1.2)) / Math.sqrt(err / (S(1.2) - S(0.8))));
  check(snrA > snrB + 3, '  signal-to-noise inside the note improves', `${snrB.toFixed(1)} → ${snrA.toFixed(1)} dB`);
  console.log(`        ${ms.toFixed(0)} ms for 4 s mono`);

  const [ya] = DSP.denoise([noisy], sr, { amount: 18, sens: 6 });
  const autoAfter = rmsOf(ya, S(1.65), S(1.9));
  check(dB(gapBefore) - dB(autoAfter) >= 12, 'automatic profile (quietest tenth): hiss drops by at least 12 dB', `${dB(gapBefore).toFixed(1)} → ${dB(autoAfter).toFixed(1)} dBFS`);
  check(Math.abs(dB(toneAmp(ya, 1000, S(0.8), S(1.2))) - dB(tb)) < 0.5, '  the note keeps its level');

  // stereo: a tone only on the left stays only on the left
  const L = new Float32Array(len), Rt = new Float32Array(len);
  for (let i = 0; i < len; i++) { L[i] = clean[i] + 0.01 * gauss(); Rt[i] = 0.01 * gauss(); }
  const [yl, yr] = DSP.denoise([L, Rt], sr, { amount: 18, sens: 6, profile: DSP.profileOf([L, Rt], sr, 0, S(0.45)) });
  check(dB(rmsOf(Rt, S(1.65), S(1.9))) - dB(rmsOf(yr, S(1.65), S(1.9))) >= 15 && dB(rmsOf(L, S(1.65), S(1.9))) - dB(rmsOf(yl, S(1.65), S(1.9))) >= 15, 'stereo: both channels lose their hiss', `R ${dB(rmsOf(yr, S(1.65), S(1.9))).toFixed(1)} dBFS`);
  check(toneAmp(yr, 1000, S(0.8), S(1.2)) < 0.003 && Math.abs(dB(toneAmp(yl, 1000, S(0.8), S(1.2))) - dB(0.3)) < 0.6, '  the left-only note stays on the left', `R 1 kHz ${toneAmp(yr, 1000, S(0.8), S(1.2)).toFixed(4)}`);

  // speed: one minute of stereo
  const big = [new Float32Array(sr * 60), new Float32Array(sr * 60)];
  for (const c of big) for (let i = 0; i < c.length; i++) c[i] = 0.05 * gauss();
  const tb0 = performance.now();
  DSP.denoise(big, sr, { amount: 12, sens: 6 });
  const bigMs = performance.now() - tb0;
  check(bigMs < 20000, 'one minute of stereo is denoised in under 20 s', `${(bigMs / 1000).toFixed(2)} s`);
}

/* ---------------- de-click */
{
  const len = S(2);
  const clean = new Float32Array(len);
  for (let i = 0; i < len; i++) { const t = i / sr; clean[i] = 0.35 * Math.sin(2 * Math.PI * 440 * t) + 0.15 * Math.sin(2 * Math.PI * 1320 * t + 1) + 0.05 * Math.sin(2 * Math.PI * 2900 * t); }
  const [same] = DSP.declick([clean], sr, { strength: 5 });
  let falseFix = 0;
  for (let i = 0; i < len; i++) falseFix = Math.max(falseFix, Math.abs(same[i] - clean[i]));
  check(falseFix < 1e-6, 'de-click leaves a clean recording untouched', `max change ${falseFix.toExponential(2)}`);
  const dirty = Float32Array.from(clean);
  const clicks = [];
  for (let k = 0; k < 30; k++) {
    const at = S(0.05) + k * S(0.062) + Math.floor(rnd() * S(0.04)), w = 1 + Math.floor(rnd() * 24), amp = (0.3 + 0.6 * rnd()) * (rnd() < 0.5 ? -1 : 1);
    // a scratch: w samples of random content under a Hann bump (vinyl clicks, mouth clicks, digital dropouts)
    for (let j = 0; j < w; j++) dirty[at + j] += amp * (0.4 + 0.6 * rnd()) * (rnd() < 0.5 ? -1 : 1) * Math.sin((Math.PI * (j + 0.5)) / w);
    clicks.push(at);
  }
  let before = 0;
  for (let i = 0; i < len; i++) before = Math.max(before, Math.abs(dirty[i] - clean[i]));
  const out = DSP.declick([dirty], sr, { strength: 5 });
  let after = 0, worstAt = 0;
  for (let i = 0; i < len; i++) { const e = Math.abs(out[0][i] - clean[i]); if (e > after) { after = e; worstAt = i; } }
  check(after < 0.05 && before > 0.3, '30 clicks and scratches of 1–24 samples are repaired to within 0.05 of the clean signal', `worst error ${before.toFixed(3)} → ${after.toFixed(4)} (at ${(worstAt / sr).toFixed(4)} s), ${out.fixed} gaps rebuilt`);
  const noise = new Float32Array(len).map(() => 0.1 * gauss());
  const [nOut] = DSP.declick([noise], sr, { strength: 5 });
  let changed = 0;
  for (let i = 0; i < len; i++) if (nOut[i] !== noise[i]) changed++;
  check(changed / len < 0.001, 'de-click leaves broadband noise (not clicks) alone', `${changed} of ${len} samples changed`);
}

/* ---------------- de-ess */
{
  const len = S(3);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const ess = (t > 1 && t < 1.4) || (t > 2 && t < 2.3);
    x[i] = 0.3 * Math.sin(2 * Math.PI * 200 * t) + (ess ? 0.3 * Math.sin(2 * Math.PI * 7000 * t) : 0);
  }
  const [y] = DSP.deess([x], sr, { thr: -30, amount: 10 });
  const essB = toneAmp(x, 7000, S(1.1), S(1.35)), essA = toneAmp(y, 7000, S(1.1), S(1.35));
  check(dB(essB) - dB(essA) >= 7, 'de-ess: a loud 7 kHz "s" drops by at least 7 dB (10 dB allowed)', `${dB(essB).toFixed(1)} → ${dB(essA).toFixed(1)} dB`);
  const lowB = toneAmp(x, 200, S(1.1), S(1.35)), lowA = toneAmp(y, 200, S(1.1), S(1.35));
  check(Math.abs(dB(lowA) - dB(lowB)) < 0.5, '  the 200 Hz voice under it stays within 0.5 dB', `${dB(lowB).toFixed(2)} → ${dB(lowA).toFixed(2)} dB`);
  const calmB = rmsOf(x, S(0.3), S(0.8)), calmA = rmsOf(y, S(0.3), S(0.8));
  check(Math.abs(dB(calmA) - dB(calmB)) < 0.05, '  without sibilance nothing changes', `${(dB(calmA) - dB(calmB)).toFixed(3)} dB`);
}

/* ---------------- gate */
{
  const len = S(2);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) { const t = i / sr; x[i] = t < 1 ? 0.5 * Math.sin(2 * Math.PI * 440 * t) : 0.002 * gauss(); }
  const [y] = DSP.gate([x], sr, { thr: -40 });
  check(dB(rmsOf(y, S(1.3), S(1.9))) < -90 && Math.abs(dB(rmsOf(y, S(0.2), S(0.8))) - dB(rmsOf(x, S(0.2), S(0.8)))) < 0.1, 'gate: −54 dBFS hiss after the note is silenced, the note is untouched', `${dB(rmsOf(y, S(1.3), S(1.9))).toFixed(0)} dBFS`);
}

/* ---------------- true peak and limiter */
{
  const len = S(1);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = 0.9 * Math.sin(2 * Math.PI * (sr / 4) * (i / sr) + Math.PI / 4); // samples at ±0.636, true peak 0.9
  const tp = DSP.truePeak([x]), sp = DSP.samplePeak([x]);
  check(Math.abs(dB(tp) - dB(0.9)) < 0.15 && dB(tp) - dB(sp) > 2.5, 'true peak finds the peak between samples (fs/4 sine at 45°)', `sample ${dB(sp).toFixed(2)} dB, true ${dB(tp).toFixed(2)} dB (exact ${dB(0.9).toFixed(2)})`);

  const y = new Float32Array(S(3));
  for (let i = 0; i < y.length; i++) { const t = i / sr; y[i] = (t > 1 && t < 1.5 ? 1.6 : 0.2) * Math.sin(2 * Math.PI * 1000 * t + 0.3); }
  const orig = Float32Array.from(y);
  const res = DSP.limit([y], sr, { ceiling: -1 });
  const tpo = dB(DSP.truePeak([y]));
  check(tpo <= -0.99, 'limiter: a +4 dB burst comes out at or under −1 dBTP', `true peak ${tpo.toFixed(2)} dBTP, most reduction ${res.maxReductionDb.toFixed(1)} dB`);
  const q1 = dB(rmsOf(y, S(0.2), S(0.9))) - dB(rmsOf(orig, S(0.2), S(0.9))), q2 = dB(rmsOf(y, S(2), S(2.9))) - dB(rmsOf(orig, S(2), S(2.9)));
  check(Math.abs(q1) < 0.05 && Math.abs(q2) < 0.05, '  quiet parts before and after the burst are untouched', `${q1.toFixed(3)} / ${q2.toFixed(3)} dB`);
  check(dB(rmsOf(y, S(1.1), S(1.4))) > dB(0.9 / Math.SQRT2) - 1.3, '  the burst is held near the ceiling, not crushed', `${dB(rmsOf(y, S(1.1), S(1.4))).toFixed(2)} dBFS RMS`);
}

/* ---------------- loudness */
{
  const len = S(5);
  const a = new Float32Array(len);
  for (let i = 0; i < len; i++) a[i] = 0.1 * Math.sin(2 * Math.PI * 997 * (i / sr));
  const l = DSP.lufs([a, a], sr);
  check(Math.abs(l - -20) < 0.15, 'loudness: a −20 dBFS 997 Hz sine on both channels reads −20 LUFS', `${l.toFixed(2)} LUFS`);
  const st = DSP.loudness([a], sr);
  check(Math.abs(st.integrated - -23.01) < 0.15 && Math.abs(st.truePeakDb - -20) < 0.1, '  one channel reads −23 LUFS, true peak −20 dB', `${st.integrated.toFixed(2)} LUFS, ${st.truePeakDb.toFixed(2)} dBTP`);
  check(DSP.lufs([new Float32Array(S(0.2))], sr) === -Infinity, '  shorter than 0.4 s: not measured');
}

/* ---------------- silences */
{
  const segs = [[1, 1], [2, 0], [1, 1], [0.3, 0], [1, 1]];
  const len = S(segs.reduce((a, [d]) => a + d, 0));
  const x = new Float32Array(len);
  let p = 0;
  for (const [d, on] of segs) { for (let i = 0; i < S(d); i++) x[p + i] = on ? 0.4 * Math.sin(2 * Math.PI * 330 * (i / sr)) : 0.0005 * gauss(); p += S(d); }
  const sil = DSP.silences([x], sr, -45, 0.6);
  check(sil.length === 1 && Math.abs(sil[0][0] - 1) < 0.02 && Math.abs(sil[0][1] - 3) < 0.02, 'silences: the one 2 s pause is found, the 0.3 s one is not', JSON.stringify(sil.map(([a, b]) => [a.toFixed(2), b.toFixed(2)])));
}

/* ---------------- EQ biquads match their response */
{
  const c = DSP.biquad('peaking', 1000, 1, 6, sr);
  check(Math.abs(DSP.biquadDb(c, 1000, sr) - 6) < 0.01, 'EQ: a +6 dB peak at 1 kHz reads +6 dB at 1 kHz', `${DSP.biquadDb(c, 1000, sr).toFixed(3)} dB`);
  const hp = DSP.biquad('highpass', 100, 0.7071, 0, sr);
  const x = new Float32Array(S(1)).map((v, i) => Math.sin(2 * Math.PI * 50 * (i / sr)));
  const y = DSP.runBiquad(hp, x, new Float32Array(x.length));
  const meas = dB(toneAmp(y, 50, S(0.5), S(1))), pred = DSP.biquadDb(hp, 50, sr);
  check(Math.abs(meas - pred) < 0.1 && pred < -11, '  a 100 Hz high-pass takes 50 Hz down by its curve (about −12 dB)', `measured ${meas.toFixed(2)}, curve ${pred.toFixed(2)} dB`);
}

/* ---------------- spectrogram column */
{
  const N = 2048, x = new Float32Array(S(0.2)).map((v, i) => 0.5 * Math.sin(2 * Math.PI * 3000 * (i / sr)));
  const col = DSP.specColumn([x], S(0.1), N, new Float32Array(N / 2));
  let bi = 0;
  for (let b = 1; b < N / 2; b++) if (col[b] > col[bi]) bi = b;
  check(Math.abs((bi * sr) / N - 3000) < sr / N, 'spectrogram: a 3 kHz tone peaks in the 3 kHz bin at about −6 dB', `${((bi * sr) / N).toFixed(0)} Hz, ${col[bi].toFixed(1)} dB`);
}

/* ---------------- automatic noise profile on audio with no quiet moments (fails before the fix: the tone was wiped) */
{
  const x = new Float32Array(S(4)).map((v, i) => 0.5 * Math.sin(2 * Math.PI * 220 * (i / sr)) + 0.25 * Math.sin(2 * Math.PI * 330 * (i / sr)));
  const [y] = DSP.denoise([x], sr, { amount: 20, sens: 6 });
  const d = dB(rmsOf(y, S(0.5), S(3.5))) - dB(rmsOf(x, S(0.5), S(3.5)));
  check(Math.abs(d) < 1 && DSP.denoise.weak === true, 'automatic profile on a held chord (no pauses): the chord keeps its level and the run says so', `${d.toFixed(2)} dB, weak=${DSP.denoise.weak}`);
  // speech with long pauses (sound 30 % of the time): the quiet frames are noise, so the hiss must still go (fails with a median test)
  const z = new Float32Array(S(8)).map((v, i) => { const t = i / sr; return ((t % 1) < 0.3 ? 0.3 * Math.sin(2 * Math.PI * 440 * t) : 0) + 0.01 * gauss(); });
  const [w] = DSP.denoise([z], sr, { amount: 20, sens: 6 });
  const gapIn = dB(rmsOf(z, S(2.5), S(2.9))), gapOut = dB(rmsOf(w, S(2.5), S(2.9)));
  check(gapIn - gapOut >= 10 && DSP.denoise.weak === false, 'automatic profile on speech with long pauses: hiss in the pauses −10 dB or more, not flagged as pause-free', `${gapIn.toFixed(1)} → ${gapOut.toFixed(1)} dBFS, weak=${DSP.denoise.weak}`);
  // and a spectrogram image: one column per hop, 96 bands, the 440 Hz band brightest
  const t = new Float32Array(S(1)).map((v, i) => 0.5 * Math.sin(2 * Math.PI * 440 * (i / sr)));
  const sp = DSP.spectrogram([t], sr, { N: 1024, hop: 512, rows: 96 });
  const c = 40, rowOf = (f) => Math.floor((Math.log(f / 40) / Math.log(sr / 2 / 40)) * 96);
  let best = 0; for (let r = 0; r < 96; r++) if (sp.data[c * 96 + r] > sp.data[c * 96 + best]) best = r;
  check(sp.cols === Math.ceil(S(1) / 512) && Math.abs(best - rowOf(440)) <= 1 && sp.data[c * 96 + rowOf(5000)] < 40, 'spectrogram image: 440 Hz lands in its band, 5 kHz is dark', `cols ${sp.cols}, brightest band ${best} (440 Hz = ${rowOf(440)})`);
}

/* ---------------- round 2: tempo detection */
{
  function clicks(bpm, off, secs, kind) {
    const x = new Float32Array(secs * sr), per = 60 / bpm;
    for (let b = off; b < secs; b += per) { const s = Math.round(b * sr); for (let i = 0; i < 2400 && s + i < x.length; i++) { const t = i / sr; x[s + i] += kind === 'kick' ? 0.8 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-t * 30)) * t) * Math.exp(-t * 9) : 0.6 * gauss() * Math.exp(-t * 60); } }
    for (let i = 0; i < x.length; i++) x[i] += 0.1 * Math.sin(2 * Math.PI * 220 * i / sr) + 0.01 * gauss();
    return x;
  }
  const rows = [];
  let ok = true;
  for (const [bpm, off, kind] of [[75, 0.5, 'click'], [90, 0.1, 'click'], [100, 0.25, 'click'], [120, 0, 'kick'], [128, 0.2, 'kick'], [140, 0.33, 'kick']]) {
    const r = DSP.tempo([clicks(bpm, off, 20, kind)], sr);
    const per = 60 / bpm; let d = Math.abs(r.offset - (off % per)); d = Math.min(d, per - d);
    rows.push(`${bpm}→${r.bpm} (${(d * 1000).toFixed(0)} ms)`);
    if (Math.abs(r.bpm - bpm) > 0.5 || d > 0.012) ok = false;
  }
  check(ok, 'tempo: 75–140 BPM clicks and kicks within 0.5 BPM, first beat within 12 ms', rows.join(', '));
  const flat = new Float32Array(S(10)).map(() => 0.05 * gauss());
  const rf = DSP.tempo([flat], sr);
  const rt = DSP.tempo([new Float32Array(S(10)).map((v, i) => 0.3 * Math.sin(2 * Math.PI * 440 * i / sr))], sr);
  check(rf.bpm === 0 && rt.bpm === 0, 'tempo: steady noise and a held tone report no beat instead of a made-up tempo', `${JSON.stringify(rf)} ${JSON.stringify(rt)}`);
  const kn = clicks(110, 0.1, 20, 'kick'); for (let i = 0; i < kn.length; i++) kn[i] += 0.15 * gauss();
  const rk = DSP.tempo([kn], sr);
  check(Math.abs(rk.bpm - 110) <= 0.5 && rk.confidence > 0.1 && rk.confidence < 0.5, 'tempo: kicks under loud noise still give 110 BPM, with a lower confidence than clean clicks', JSON.stringify(rk));
  const tiny = DSP.tempo([new Float32Array(100)], sr);
  check(tiny && tiny.bpm === 0, 'tempo: a clip far too short gives 0 BPM, no throw', JSON.stringify(tiny));

  /* round 3: half or double, and songs longer than 150 s */
  const hit = (x, t, kind, g = 1) => { const s0 = Math.round(t * sr); for (let i = 0; i < 4800 && s0 + i < x.length; i++) { const u = i / sr; x[s0 + i] += g * (kind === 'kick' ? 0.8 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-u * 30)) * u) * Math.exp(-u * 9) : kind === 'snare' ? 0.5 * gauss() * Math.exp(-u * 25) + 0.3 * Math.sin(2 * Math.PI * 200 * u) * Math.exp(-u * 20) : 0.15 * gauss() * Math.exp(-u * 120)); } };
  const groove = (bpm, secs, hats, from = 0.1) => {
    const x = new Float32Array(secs * sr), per = 60 / bpm;
    for (let t = from, n = 0; t < secs; t += per, n++) { hit(x, t, n % 2 ? 'snare' : 'kick'); if (hats) { hit(x, t, 'hat'); hit(x, t + per / 2, 'hat'); } }
    for (let i = 0; i < x.length; i++) x[i] += 0.05 * Math.sin(2 * Math.PI * 220 * i / sr);
    return x;
  };
  const dRows = [];
  let dOk = true;
  for (const [bpm, hats] of [[174, false], [174, true], [160, false], [180, true], [87, true], [90, true], [120, true]]) {
    const r = DSP.tempo([groove(bpm, 30, hats)], sr);
    const per = 60 / bpm; let d = Math.abs(r.offset - (0.1 % per)); d = Math.min(d, per - d);
    dRows.push(`${bpm}${hats ? '+hats' : ''}→${r.bpm} (${(d * 1000).toFixed(0)} ms)`);
    if (Math.abs(r.bpm - bpm) > 0.5 || d > 0.012) dOk = false;
  }
  check(dOk, 'tempo: kick and snare on every beat at 160–180 BPM are not halved; 87–120 BPM with hi-hats between are not doubled', dRows.join(', '));
  // a 200 s song whose beat starts at 155 s (an intro longer than the old 150 s window)
  const longSong = groove(100, 200, false, 155.25);
  const rShort = DSP.tempo([longSong], sr), rLong = DSP.tempo([longSong], sr, { maxSec: 600 });
  { const per = 0.6; let d = Math.abs(rLong.offset - (155.25 % per)); d = Math.min(d, per - d);
    check(rShort.bpm === 0 && Math.abs(rLong.bpm - 100) <= 0.3 && d <= 0.012, 'tempo: with maxSec 600 a beat that starts after 150 s is found (100 BPM, grid within 12 ms); the old 150 s window saw none', `${JSON.stringify(rShort)} / ${JSON.stringify(rLong)}, ${(d * 1000).toFixed(1)} ms`); }
  // the editor analyses long mixes at 22.05 kHz: same answer
  const ds = new Float32Array(Math.floor(longSong.length / 2)); for (let i = 0; i < ds.length; i++) ds[i] = 0.5 * (longSong[2 * i] + longSong[2 * i + 1]);
  const r22 = DSP.tempo([ds], sr / 2, { maxSec: 600 });
  check(Math.abs(r22.bpm - 100) <= 0.3, 'tempo at 24 kHz (how long mixes are analysed) gives the same 100 BPM', JSON.stringify(r22));
}

/* ---------------- round 2: noise reduction that follows changing noise */
{
  const len = S(10), x = new Float32Array(len);
  for (let i = 0; i < len; i++) { const t = i / sr; x[i] = Math.pow(10, (-50 + 2.4 * t) / 20) * gauss() + ((t % 1) < 0.5 ? 0.3 * Math.sin(2 * Math.PI * 440 * t) : 0); }
  const [yf] = DSP.denoise([x], sr, { amount: 20, sens: 6 });
  const [ya] = DSP.denoise([x], sr, { amount: 20, sens: 6, adaptive: true });
  const g = (y) => dB(rmsOf(y, S(8.6), S(8.9))), tn = (y) => dB(toneAmp(y, 440, S(8.1), S(8.4)));
  check(g(ya) < g(yf) - 5 && Math.abs(tn(ya) - tn(x)) < 0.6, 'adaptive noise reduction: rising noise at 8.6 s drops 5 dB more than with a fixed profile, the tone keeps its level', `fixed ${g(yf).toFixed(1)}, adaptive ${g(ya).toFixed(1)} dBFS; tone ${tn(x).toFixed(2)} → ${tn(ya).toFixed(2)} dB`);
  const z = new Float32Array(S(8)).map((v, i) => { const t = i / sr; return 0.01 * gauss() + (t > 1 && t < 7 ? 0.2 * Math.sin(2 * Math.PI * 440 * t) : 0); });
  const [za] = DSP.denoise([z], sr, { amount: 20, sens: 6, adaptive: true });
  const loss = dB(toneAmp(za, 440, S(6), S(6.5))) - dB(toneAmp(z, 440, S(6), S(6.5)));
  check(Math.abs(loss) < 0.6 && dB(rmsOf(za, S(7.4), S(7.9))) < dB(rmsOf(z, S(7.4), S(7.9))) - 10, 'adaptive noise reduction on a held tone over steady hiss: the tone keeps its level after 5 s, the hiss still goes', `${loss.toFixed(2)} dB`);
}

/* ---------------- round 2: reverb impulse response */
{
  for (const decay of [0.8, 2.6]) {
    const ir = DSP.reverbIR(sr, { decay, damp: 0.5, pre: 20 });
    const L = ir[0], Rr = ir[1];
    const e = (a, b) => dB(rmsOf(L, S(a), S(b)));
    const slope = (e(0.1, 0.2) - e(0.1 + decay / 3, 0.2 + decay / 3)) / (decay / 3);
    let pre = 0; for (let i = 0; i < S(0.019); i++) pre = Math.max(pre, Math.abs(L[i]));
    let dot = 0, nl = 0, nr = 0; for (let i = 0; i < L.length; i++) { dot += L[i] * Rr[i]; nl += L[i] * L[i]; nr += Rr[i] * Rr[i]; }
    const corr = dot / Math.sqrt(nl * nr);
    check(ir.length === 2 && Math.abs(L.length / sr - (decay + 0.02)) < 0.05 && Math.abs(slope - 60 / decay) < 60 / decay * 0.3 && pre === 0 && Math.abs(corr) < 0.3,
      `reverb IR (${decay} s): silent for the pre-delay, falls 60 dB over the decay, left and right decorrelated`, `length ${(L.length / sr).toFixed(2)} s, ${slope.toFixed(1)} dB/s (want ${(60 / decay).toFixed(1)}), corr ${corr.toFixed(2)}`);
  }
  const a = DSP.reverbIR(sr, { decay: 1, damp: 0.3, pre: 0 }), b2 = DSP.reverbIR(sr, { decay: 1, damp: 0.3, pre: 0 });
  check(a[0].every((v, i) => v === b2[0][i]), 'reverb IR is the same every time (seeded): exports are repeatable');
  const bad = DSP.reverbIR(sr, { decay: NaN, damp: -3, pre: 1e9 });
  check(bad[0].length > 0 && bad[0].every(Number.isFinite), 'reverb IR with nonsense settings is clamped, finite', `${(bad[0].length / sr).toFixed(2)} s`);
}

console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
