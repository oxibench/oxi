/* Oxibench · audio editor (site/editors/audio.js + audio.css).
 *
 * A multitrack editor that runs in this tab: tracks with clips, non-destructive effects, live
 * preview through Web Audio, offline render, undo/redo and a session kept in IndexedDB.
 * WAV is written here; FLAC, Opus and Ogg Vorbis go through the Rust engine (OXI_WASM_BRIDGE),
 * which also decodes the formats the browser cannot (M4A, AAC, …) to WAV first.
 * Pure vanilla JS, no innerHTML, nothing leaves the page. See DESIGN.md section 4.
 */
"use strict";

(function () {
  /* ================================================================== recording worklet
   * The page's CSP allows scripts from this origin only (no blob: modules), so the recorder's AudioWorklet module is
   * this file: loaded with audioWorklet.addModule, it registers the processor and stops here. */
  if (typeof registerProcessor === "function" && typeof AudioWorkletProcessor === "function") {
    registerProcessor("oxi-audio-rec", class extends AudioWorkletProcessor {
      constructor() { super(); this.n = 0; this.size = 2048; this.l = new Float32Array(this.size); this.r = new Float32Array(this.size); this.on = true; this.port.onmessage = (e) => { if (e.data === "stop") { this.flush(); this.on = false; this.port.postMessage({ last: true }); } }; }
      flush() { if (!this.n) return; const l = this.l.slice(0, this.n), r = this.r.slice(0, this.n); this.port.postMessage({ l, r, f: this.f }, [l.buffer, r.buffer]); this.n = 0; }
      process(inputs) {
        const inp = inputs[0];
        if (!this.on) return false;
        if (!inp || !inp.length) return true;
        const a = inp[0], b = inp[1] || inp[0];
        // f: the audio frame of the chunk's first sample (currentFrame is the worklet scope's clock)
        for (let i = 0; i < a.length; i++) { if (this.n === 0) this.f = typeof currentFrame === "number" ? currentFrame + i : null; this.l[this.n] = a[i]; this.r[this.n] = b[i]; if (++this.n === this.size) this.flush(); }
        return true;
      }
    });
    return;
  }
  /** Where this script was loaded from: the recorder loads it again as its AudioWorklet module. */
  const SELF_URL = typeof document !== "undefined" && document.currentScript && document.currentScript.src ? document.currentScript.src : null;
  /* ================================================================== DSP library
   * Pure functions on Float32Array channels, no DOM. The editor runs them in a Blob worker (the worker's
   * source is this function's text), on the main thread when workers are blocked, and the offline checks
   * load them in Node (module.exports.DSP, see scripts/dev/audio-editor-fx.mjs). */
  function DSP_LIB() {
    "use strict";
    const dbToLin = (db) => Math.pow(10, db / 20);
    const linToDb = (l) => (l > 1e-10 ? 20 * Math.log10(l) : -200);
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const NOOP = () => {};
    const NEVER = () => false;

    /* ---------------- FFT (radix 2, in place, Float64Array re/im) */
    const plans = new Map();
    function plan(n) {
      let p = plans.get(n);
      if (p) return p;
      let bits = 0;
      while ((1 << bits) < n) bits++;
      const rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
      const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1);
      for (let i = 0; i < n >> 1; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
      const win = new Float64Array(n); // periodic Hann
      let w2 = 0;
      for (let i = 0; i < n; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); w2 += win[i] * win[i]; }
      p = { n, rev, cos, sin, win, w2 };
      plans.set(n, p);
      return p;
    }
    function fft(re, im, p, inverse) {
      const n = p.n, rev = p.rev, C = p.cos, Sn = p.sin;
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      const sg = inverse ? -1 : 1;
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let k = 0, t = 0; k < half; k++, t += step) {
            const wr = C[t], wi = sg * Sn[t];
            const a = i + k, b = a + half;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
    }
    /** Power per bin (0..n/2) of a packed spectrum X = FFT(a + i·b), summed over the pair: |A|² + |B|². */
    function pairPower(re, im, n, out, add) {
      for (let k = 0; k <= n >> 1; k++) {
        const j = (n - k) & (n - 1);
        const ar = (re[k] + re[j]) * 0.5, ai = (im[k] - im[j]) * 0.5;
        const br = (im[k] + im[j]) * 0.5, bi = (re[j] - re[k]) * 0.5;
        const v = ar * ar + ai * ai + br * br + bi * bi;
        out[k] = add ? out[k] + v : v;
      }
    }
    const fftSizeFor = (sr) => (sr >= 32000 ? 2048 : 1024);
    /** Windowed spectra of frame s for every channel pair; power (summed over channels) into `power`. */
    function frameSpectrum(chans, s, N, P, re, im, power) {
      const len = chans[0].length, w = P.win;
      power.fill(0);
      for (let c = 0; c < chans.length; c += 2) {
        const a = chans[c], b = chans[c + 1];
        for (let i = 0; i < N; i++) { const j = s + i; const inside = j >= 0 && j < len; re[i] = inside ? a[j] * w[i] : 0; im[i] = inside && b ? b[j] * w[i] : 0; }
        fft(re, im, P, false);
        pairPower(re, im, N, power, true);
      }
    }

    /* ---------------- noise profile: noise power per bin and per sample, in dB (so the FFT size cancels out) */
    function finishProfile(acc, frames, ch, sr, N, P) {
      const db = new Array(acc.length);
      for (let k = 0; k < acc.length; k++) db[k] = Math.round(10 * Math.log10(acc[k] / frames / ch / P.w2 + 1e-20) * 100) / 100;
      return { sr, n: N, db };
    }
    /** Average power spectrum of the frames that lie in [f0, f1). */
    function profileOf(chans, sr, f0, f1) {
      const N = fftSizeFor(sr), P = plan(N), hop = N >> 2, B = (N >> 1) + 1;
      const len = chans[0].length;
      f0 = clamp(Math.floor(f0), 0, len); f1 = clamp(Math.ceil(f1), f0, len);
      const re = new Float64Array(N), im = new Float64Array(N), acc = new Float64Array(B), tmp = new Float64Array(B);
      let frames = 0;
      for (let s = f0; s + N <= f1; s += hop) {
        frameSpectrum(chans, s, N, P, re, im, tmp);
        for (let k = 0; k < B; k++) acc[k] += tmp[k];
        frames++;
      }
      if (!frames) return null;
      return finishProfile(acc, frames, chans.length, sr, N, P);
    }
    /** No noise sample given: the quietest tenth of the frames (by broadband energy) is taken as the noise. */
    function autoProfile(chans, sr) {
      const N = fftSizeFor(sr), P = plan(N), B = (N >> 1) + 1;
      const len = chans[0].length;
      const count = Math.max(1, Math.min(1500, Math.floor((len - N) / (N >> 2)) + 1));
      const step = count > 1 ? (len - N) / (count - 1) : 0;
      const re = new Float64Array(N), im = new Float64Array(N), tmp = new Float64Array(B);
      const specs = [], energy = [];
      for (let f = 0; f < count; f++) {
        const s = Math.max(0, Math.round(f * step));
        frameSpectrum(chans, s, N, P, re, im, tmp);
        let e = 0;
        for (let k = 1; k < B; k++) e += tmp[k];
        specs.push(Float32Array.from(tmp)); energy.push(e);
      }
      const order = energy.map((e, i) => i).sort((a, b) => energy[a] - energy[b]);
      const take = Math.max(Math.min(5, order.length), Math.ceil(order.length * 0.1));
      const acc = new Float64Array(B);
      for (let i = 0; i < take; i++) { const sp = specs[order[i]]; for (let k = 0; k < B; k++) acc[k] += sp[k]; }
      // Audio with no quiet moments (a held note, continuous music): its quietest frames are not noise. The closer
      // they are to the typical level, the further below each bin's median the estimate is held, so the sound stays.
      let quiet = 0;
      for (let i = 0; i < take; i++) quiet += energy[order[i]];
      quiet /= take;
      // compare with the loud frames (90th percentile), not the median: speech with long pauses has a quiet median
      const loud = energy[order[Math.min(order.length - 1, Math.floor(order.length * 0.9))]];
      const gapDb = 10 * Math.log10((loud + 1e-30) / (quiet + 1e-30));
      const weak = gapDb < AUTO_GAP_DB;
      if (weak) {
        const capK = Math.pow(10, -(AUTO_GAP_DB + (AUTO_GAP_DB - Math.max(0, gapDb))) / 10);
        const col = new Float64Array(specs.length);
        for (let k = 0; k < B; k++) {
          for (let f = 0; f < specs.length; f++) col[f] = specs[f][k];
          col.sort();
          const cap = col[col.length >> 1] * capK * take;
          if (acc[k] > cap) acc[k] = cap;
        }
      }
      const pr = finishProfile(acc, take, chans.length, sr, N, P);
      if (pr) pr.weak = weak;
      return pr;
    }
    const AUTO_GAP_DB = 15;
    /** Noise power per bin for an FFT of size N at rate sr (one channel), from a stored profile. */
    function profileBins(prof, sr, N, P) {
      const B = (N >> 1) + 1, out = new Float64Array(B);
      const pb = prof.db.length, pHz = prof.sr / prof.n;
      for (let k = 0; k < B; k++) {
        const x = (k * sr) / N / pHz;
        const i = Math.min(pb - 1, Math.floor(x)), f = Math.min(1, x - i);
        const d = i + 1 < pb ? prof.db[i] * (1 - f) + prof.db[i + 1] * f : prof.db[pb - 1];
        out[k] = Math.pow(10, d / 10) * P.w2;
      }
      return out;
    }

    /* ---------------- STFT gain processor: Hann analysis and synthesis at hop N/4 (perfect reconstruction when every
     *                  gain is 1). maskFor(get, f, mask) sets gains (bins 0..N/2) for frame f; get(j) gives the slot of
     *                  frame j for j in [f − 1, f + LA] (its `pw` holds the power per bin summed over channels). */
    function stftProcess(chans, sr, N, LA, maskFor, onProgress = NOOP, stop = NEVER) {
      const len = chans[0].length, ch = chans.length;
      const outs = chans.map(() => new Float32Array(len));
      if (!len) return outs;
      const P = plan(N), hop = N >> 2, B = (N >> 1) + 1, G = Math.ceil(ch / 2), w = P.win;
      const s0 = -(N - hop);
      const F = Math.floor((len - 1 - s0) / hop) + 1;
      const RS = LA + 2;
      const ring = Array.from({ length: RS }, () => ({ re: Array.from({ length: G }, () => new Float64Array(N)), im: Array.from({ length: G }, () => new Float64Array(N)), pw: new Float64Array(B), mask: new Float64Array(B), f: -9, s: 0, raw: new Float64Array(B), rawFor: -9 }));
      const get = (j) => { const sl = ring[((j % RS) + RS) % RS]; return j >= 0 && j < F && sl.f === j ? sl : null; };
      const scale = 1 / (N * 1.5); // inverse FFT 1/N; Hann² at hop N/4 sums to 1.5
      for (let a = 0; a < F + LA; a++) {
        if (a < F) {
          const sl = ring[a % RS], s = s0 + a * hop;
          sl.f = a; sl.s = s; sl.rawFor = -9;
          sl.pw.fill(0);
          for (let g = 0; g < G; g++) {
            const xa = chans[2 * g], xb = chans[2 * g + 1], re = sl.re[g], im = sl.im[g];
            for (let i = 0; i < N; i++) { const j = s + i; const inside = j >= 0 && j < len; re[i] = inside ? xa[j] * w[i] : 0; im[i] = inside && xb ? xb[j] * w[i] : 0; }
            fft(re, im, P, false);
            pairPower(re, im, N, sl.pw, true);
          }
        }
        const f = a - LA;
        if (f < 0) continue;
        const sl = get(f);
        maskFor(get, f, sl.mask, F);
        const m = sl.mask;
        for (let g = 0; g < G; g++) {
          const re = sl.re[g], im = sl.im[g];
          let unity = true;
          for (let k = 0; k < B; k++) if (m[k] !== 1) { unity = false; break; }
          if (!unity) {
            for (let k = 0; k < B; k++) {
              const mk = m[k];
              re[k] *= mk; im[k] *= mk;
              if (k > 0 && k < N >> 1) { re[N - k] *= mk; im[N - k] *= mk; }
            }
          }
          fft(re, im, P, true);
          const oa = outs[2 * g], ob = outs[2 * g + 1];
          for (let i = 0; i < N; i++) {
            const j = sl.s + i;
            if (j < 0 || j >= len) continue;
            const wi = w[i] * scale;
            oa[j] += re[i] * wi;
            if (ob) ob[j] += im[i] * wi;
          }
        }
        if ((f & 255) === 0) { onProgress(f / F); if (stop()) throw new Error("cancelled"); }
      }
      return outs;
    }

    /* ---------------- noise reduction: spectral gating against a noise profile.
     *   A bin opens when its power stays above the noise (+ sensitivity) in three frames running, so random noise
     *   peaks do not; 2 frames (~20 ms) of look-ahead open it before an onset, it falls back by the full amount in
     *   ~120 ms, and the gains are smoothed over 5 bins (no "musical noise"). */
    /* Adaptive noise floor for noise that changes (traffic, a fan speeding up, a room filling up): minimum statistics.
     * Each bin's power is smoothed over ~50 ms and the noise is the smallest smoothed value of the last ~1.5 s (8
     * sub-windows), times a bias factor. A steady tone or a held voice harmonic would become "noise" after 1.5 s, so
     * each bin is capped at 6 dB over the geometric mean of its ±8 neighbours: broadband noise is smooth across bins,
     * tones are not. The first 1.5 s start from the automatic profile. */
    function noiseTracker(B, sr, hop, seed) {
      const alpha = 0.8, U = 8, V = Math.max(3, Math.round((1.5 * sr) / hop / U)), BIAS = 2.2, CAP = 3, R = 16;
      const ps = new Float64Array(B), sub = new Float64Array(B).fill(Infinity), est = new Float64Array(B), lg = new Float64Array(B + 1);
      const mins = Array.from({ length: U }, () => Float64Array.from(seed, (v) => v / BIAS));
      let first = true, vi = 0, ui = 0;
      return function track(pw, out) {
        for (let k = 0; k < B; k++) { ps[k] = first ? pw[k] : alpha * ps[k] + (1 - alpha) * pw[k]; if (ps[k] < sub[k]) sub[k] = ps[k]; }
        first = false;
        if (++vi >= V) { mins[ui].set(sub); ui = (ui + 1) % U; sub.fill(Infinity); vi = 0; }
        for (let k = 0; k < B; k++) { let m = sub[k]; for (let u = 0; u < U; u++) if (mins[u][k] < m) m = mins[u][k]; est[k] = m * BIAS + 1e-30; }
        lg[0] = 0;
        for (let k = 0; k < B; k++) lg[k + 1] = lg[k] + Math.log(est[k]);
        for (let k = 0; k < B; k++) {
          const a = Math.max(0, k - R), b = Math.min(B, k + R + 1);
          const cap = CAP * Math.exp((lg[b] - lg[a]) / (b - a));
          out[k] = est[k] < cap ? est[k] : cap;
        }
        return out;
      };
    }
    function denoise(chans, sr, o, onProgress = NOOP, stop = NEVER) {
      const ch = chans.length;
      if (!chans[0].length) return chans.map(() => new Float32Array(0));
      const N = fftSizeFor(sr), P = plan(N), hop = N >> 2, B = (N >> 1) + 1;
      const adaptive = !!o.adaptive;
      const prof = !adaptive && o.profile && o.profile.db ? o.profile : autoProfile(chans, sr);
      denoise.weak = !adaptive && !!(prof && prof.weak);
      const floor = dbToLin(-clamp(Number(o.amount) || 0, 0, 60));
      const noise = profileBins(prof, sr, N, P);
      const sens = Math.pow(10, clamp(Number(o.sens == null ? 6 : o.sens), -6, 30) / 10);
      const thr = noise.map((v) => v * sens * ch);
      const track = adaptive ? noiseTracker(B, sr, hop, noise.map((v) => v * ch)) : null;
      let tracked = -1;
      const ATT = 2, atk = Math.pow(floor, 1 / (ATT + 1)), relStep = Math.pow(floor, hop / (sr * 0.12));
      const prevM = new Float64Array(B).fill(1), mask = new Float64Array(B);
      const decide = (get, j) => {
        const sl = get(j);
        if (!sl) return null;
        if (sl.rawFor === j) return sl.raw;
        let th = thr;
        if (track) {
          // frames are tracked in order, each once; the slot keeps its threshold (noise estimate × sensitivity)
          while (tracked < j) { tracked++; const s = get(tracked); if (s) { if (!s.thr) s.thr = new Float64Array(B); track(s.pw, s.thr); for (let k = 0; k < B; k++) s.thr[k] *= sens; } }
          th = sl.thr || thr;
        }
        const a = get(j - 1) || sl, c = get(j + 1) || sl;
        for (let k = 0; k < B; k++) {
          const q = Math.min(a.pw[k], sl.pw[k], c.pw[k]) / (th[k] || 1e-30);
          let gk;
          if (q >= 1) gk = 1;
          else if (q <= 0.5) gk = floor;
          else { const x = (10 * Math.log10(q) + 3) / 3; gk = floor + (1 - floor) * x * x * (3 - 2 * x); }
          sl.raw[k] = gk;
        }
        sl.rawFor = j;
        return sl.raw;
      };
      return stftProcess(chans, sr, N, ATT + 1, (get, f, out) => {
        mask.fill(0);
        for (let d = 0; d <= ATT; d++) {
          const r = decide(get, f + d);
          if (!r) break;
          const k0 = Math.pow(atk, d);
          for (let k = 0; k < B; k++) { const v = r[k] * k0; if (v > mask[k]) mask[k] = v; }
        }
        for (let k = 0; k < B; k++) {
          const held = Math.max(floor, prevM[k] * relStep);
          const v = Math.max(mask[k], held, floor);
          prevM[k] = v;
          mask[k] = v;
        }
        for (let k = 0; k < B; k++) {
          let a = 0, n = 0;
          for (let dd = -2; dd <= 2; dd++) { const kk = k + dd; if (kk < 0 || kk >= B) continue; const wt = 3 - Math.abs(dd); a += mask[kk] * wt; n += wt; }
          out[k] = a / n;
        }
        if (floor === 1) out.fill(1);
      }, onProgress, stop);
    }

    /* ---------------- de-click: AR(24) prediction residual forward and backward; flagged gaps are rebuilt by AR extrapolation */
    function levinson(r, p) {
      const a = new Float64Array(p + 1), tmp = new Float64Array(p + 1);
      a[0] = 1;
      let e = r[0];
      if (!(e > 0)) return null;
      for (let i = 1; i <= p; i++) {
        let acc = r[i];
        for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
        const k = -acc / e;
        tmp.set(a);
        for (let j = 1; j < i; j++) a[j] = tmp[j] + k * tmp[i - j];
        a[i] = k;
        e *= 1 - k * k;
        if (!(e > 0)) break;
      }
      return a; // x[n] + Σ a_k x[n−k] = residual
    }
    function quickMedian(arr, n) {
      let lo = 0, hi = n - 1;
      const k = n >> 1;
      while (hi > lo) {
        const pivot = arr[(lo + hi) >> 1];
        let i = lo, j = hi;
        while (i <= j) {
          while (arr[i] < pivot) i++;
          while (arr[j] > pivot) j--;
          if (i <= j) { const t = arr[i]; arr[i] = arr[j]; arr[j] = t; i++; j--; }
        }
        if (k <= j) hi = j; else if (k >= i) lo = i; else break;
      }
      return arr[k];
    }
    /** Least-squares (covariance method) AR(p) model of x[a0..a1): x[n] + Σ a_k x[n−k] is minimal. */
    function arCov(x, a0, a1, p) {
      const n0 = a0 + p;
      if (a1 - n0 < 2 * p) return null;
      const Phi = new Float64Array(p * p), phi = new Float64Array(p);
      for (let j = 1; j <= p; j++) {
        let s = 0, t = 0;
        for (let n = n0; n < a1; n++) { s += x[n - j] * x[n - 1]; t += x[n] * x[n - j]; }
        Phi[(j - 1) * p] = s; Phi[j - 1] = s; phi[j - 1] = t;
      }
      for (let j = 1; j < p; j++) for (let k = j; k < p; k++) {
        // Φ[j][k] = Φ[j−1][k−1] + x[n0−1−j]·x[n0−1−k] − x[a1−1−j]·x[a1−1−k]
        Phi[j * p + k] = Phi[(j - 1) * p + (k - 1)] + x[n0 - 1 - j] * x[n0 - 1 - k] - x[a1 - 1 - j] * x[a1 - 1 - k];
      }
      for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) Phi[j * p + k] = Phi[k * p + j];
      let tr = 0;
      for (let j = 0; j < p; j++) tr += Phi[j * p + j];
      for (let j = 0; j < p; j++) Phi[j * p + j] += (1e-7 * tr) / p + 1e-20; // pure tones make Φ singular: a little loading
      // Cholesky: Phi = L Lᵀ, solve L Lᵀ c = −phi
      const L = new Float64Array(p * p);
      for (let i = 0; i < p; i++) {
        for (let j = 0; j <= i; j++) {
          let v = Phi[i * p + j];
          for (let k = 0; k < j; k++) v -= L[i * p + k] * L[j * p + k];
          if (i === j) { if (!(v > 0)) return null; L[i * p + i] = Math.sqrt(v); } else L[i * p + j] = v / L[j * p + j];
        }
      }
      const z = new Float64Array(p), c = new Float64Array(p);
      for (let i = 0; i < p; i++) { let v = -phi[i]; for (let k = 0; k < i; k++) v -= L[i * p + k] * z[k]; z[i] = v / L[i * p + i]; }
      for (let i = p - 1; i >= 0; i--) { let v = z[i]; for (let k = i + 1; k < p; k++) v -= L[k * p + i] * c[k]; c[i] = v / L[i * p + i]; }
      const a = new Float64Array(p + 1);
      a[0] = 1;
      for (let k = 1; k <= p; k++) a[k] = c[k - 1];
      return a;
    }
    function repairWith(y, s, e, fa, ba, p) {
      const L = e - s, fw = new Float64Array(p + L), bw = new Float64Array(p + L);
      for (let i = 0; i < p; i++) { fw[i] = y[s - p + i]; bw[L + i] = y[e + i]; }
      for (let i = 0; i < L; i++) { let v = 0; for (let k = 1; k <= p; k++) v -= fa[k] * fw[p + i - k]; fw[p + i] = v; }
      for (let i = L - 1; i >= 0; i--) { let v = 0; for (let k = 1; k <= p; k++) v -= ba[k] * bw[i + k]; bw[i] = v; }
      for (let i = 0; i < L; i++) { const t = 0.5 - 0.5 * Math.cos((Math.PI * (i + 1)) / (L + 1)); y[s + i] = (1 - t) * fw[p + i] + t * bw[i]; }
      return true;
    }
    /** Rebuild y[s..e): a model of the clean stretch before the gap predicts forwards, one of the stretch after it
     *  predicts backwards, and the two are cross-faded. Context stops at other flagged samples. */
    function repairGap(y, s, e, flag, fallback, p) {
      const L = e - s, len = y.length, W = 1024;
      let l0 = s;
      while (l0 > 0 && s - l0 < W && flag[l0 - 1] !== 2) l0--;
      let r1 = e;
      while (r1 < len && r1 - e < W && flag[r1] !== 2) r1++;
      const fa = arCov(y, l0, s, p) || fallback;
      const right = new Float64Array(r1 - e);
      for (let i = 0; i < right.length; i++) right[i] = y[r1 - 1 - i]; // reversed: predicting backwards is predicting forwards in it
      const ba = arCov(right, 0, right.length, p) || fallback;
      if (s - l0 < p || r1 - e < p) return false;
      const fw = new Float64Array(p + L), bw = new Float64Array(p + L);
      for (let i = 0; i < p; i++) fw[i] = y[s - p + i];
      for (let i = 0; i < L; i++) { let v = 0; for (let k = 1; k <= p; k++) v -= fa[k] * fw[p + i - k]; fw[p + i] = v; }
      for (let i = 0; i < p; i++) bw[L + i] = y[e + i];
      for (let i = L - 1; i >= 0; i--) { let v = 0; for (let k = 1; k <= p; k++) v -= ba[k] * bw[i + k]; bw[i] = v; }
      // a least-squares model is not always stable: if a prediction runs away, use the block's (stable) model
      let lim = 0;
      for (let i = l0; i < s; i++) lim = Math.max(lim, Math.abs(y[i]));
      for (let i = e; i < r1; i++) lim = Math.max(lim, Math.abs(y[i]));
      lim = 2 * lim + 1e-6;
      const wild = (arr, from, to) => { for (let i = from; i < to; i++) if (!(Math.abs(arr[i]) <= lim)) return true; return false; };
      if ((fa !== fallback || ba !== fallback) && (wild(fw, p, p + L) || wild(bw, 0, L))) return fallback && (fa !== fallback || ba !== fallback) ? repairWith(y, s, e, fallback, fallback, p) : false;
      for (let i = 0; i < L; i++) { const t = 0.5 - 0.5 * Math.cos((Math.PI * (i + 1)) / (L + 1)); y[s + i] = (1 - t) * fw[p + i] + t * bw[i]; }
      return true;
    }
    function declick(chans, sr, o, onProgress = NOOP, stop = NEVER) {
      const strength = clamp(Number(o.strength) || 5, 1, 10);
      const K = 10.5 - 0.7 * strength; // threshold in robust standard deviations (strength 5: 7σ)
      const p = 24, Bk = 4096, maxGap = Math.max(8, Math.round(0.003 * sr));
      const len = chans[0].length;
      const nB = Math.ceil(len / Bk);
      const outs = [];
      let fixed = 0;
      const ef = new Float64Array(Bk), eb = new Float64Array(Bk), abs = new Float64Array(Bk), r = new Float64Array(p + 1);
      const seg = new Float64Array(Bk + 2 * p);
      const total = chans.length * nB * 2;
      let done = 0;
      for (const x of chans) {
        const y = Float32Array.from(x);
        // two passes: the second models the signal again once the big clicks are gone
        for (let pass = 0; pass < 2; pass++) {
          const flag = new Uint8Array(len);
          const coefs = new Array(nB).fill(null);
          let any = false;
          for (let bi = 0; bi < nB; bi++) {
            const b0 = bi * Bk, n = Math.min(Bk, len - b0);
            done++;
            if ((done & 63) === 0) { onProgress(done / total); if (stop()) throw new Error("cancelled"); }
            if (n < 4 * p) continue;
            const a0 = Math.max(0, b0 - p), a1 = Math.min(len, b0 + n + p), an = a1 - a0;
            let ms = 0;
            for (let i = 0; i < an; i++) { const v = y[a0 + i]; ms += v * v; seg[i] = v * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / an)); }
            if (ms / an < 1e-12) continue;
            for (let lag = 0; lag <= p; lag++) { let acc = 0; for (let i = lag; i < an; i++) acc += seg[i] * seg[i - lag]; r[lag] = acc; }
            r[0] *= 1.000001; // a touch of white noise keeps the model stable
            const a = levinson(r, p);
            if (!a) continue;
            coefs[bi] = a;
            for (let i = 0; i < n; i++) {
              const t = b0 + i;
              let sf = y[t], sb = y[t];
              for (let k = 1; k <= p; k++) { sf += a[k] * (t - k >= 0 ? y[t - k] : 0); sb += a[k] * (t + k < len ? y[t + k] : 0); }
              ef[i] = sf; eb[i] = sb;
            }
            for (let i = 0; i < n; i++) abs[i] = Math.abs(ef[i]);
            const sigF = quickMedian(abs, n) / 0.6745;
            for (let i = 0; i < n; i++) abs[i] = Math.abs(eb[i]);
            const sigB = quickMedian(abs, n) / 0.6745;
            const floorS = Math.max(2e-4, 0.004 * Math.sqrt(ms / an));
            const tf = K * Math.max(sigF, floorS), tb = K * Math.max(sigB, floorS);
            for (let i = 0; i < n; i++) if (Math.abs(ef[i]) > tf || Math.abs(eb[i]) > tb) {
              // a click is where the forward and the backward prediction both fail, give or take p samples
              flag[b0 + i] = Math.abs(ef[i]) > tf && Math.abs(eb[i]) > tb ? 2 : 1;
              any = true;
            }
          }
          if (!any) break;
          // gaps: runs of "both fail" samples (closer than 6 merge), widened by up to 3 one-sided failures on each side
          for (let i = 0; i < len;) {
            if (flag[i] !== 2) { i++; continue; }
            let s = i, e = i + 1;
            for (let j = e; j < len && j < e + 6; j++) if (flag[j] === 2) { e = j + 1; j = e - 1; }
            i = e;
            for (let k = 0; k < 3 && s > 0 && flag[s - 1]; k++) s--;
            for (let k = 0; k < 3 && e < len && flag[e]; k++) e++;
            const mg = 2 + Math.ceil((e - s) / 4); // a scratch fades in and out below the detector: widen long gaps more
            const gs = s - mg, ge = e + mg;
            const a = coefs[Math.floor(Math.max(0, gs) / Bk)];
            if (!a || ge - gs > maxGap || gs < p || ge + p > len) continue;
            for (let k = gs; k < ge; k++) flag[k] = 2;
            if (repairGap(y, gs, ge, flag, a, p) && pass === 0) fixed++;
            for (let k = gs; k < ge; k++) flag[k] = 0; // rebuilt: clean context for the next gap
            i = ge;
          }
        }
        outs.push(y);
      }
      outs.fixed = fixed;
      return outs;
    }

    /* ---------------- biquads (RBJ cookbook, the formulas Web Audio uses) */
    function biquad(type, f, q, gainDb, sr) {
      const w0 = (2 * Math.PI * clamp(f, 1, sr * 0.499)) / sr, cw = Math.cos(w0), sw = Math.sin(w0);
      const A = Math.pow(10, (gainDb || 0) / 40), Q = Math.max(1e-4, q || 0.7071), al = sw / (2 * Q);
      let b0, b1, b2, a0, a1, a2;
      if (type === "highpass") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
      else if (type === "lowpass") { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
      else if (type === "peaking") { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
      else {
        // shelves with Web Audio's fixed slope S = 1
        const sq = 2 * Math.sqrt(A) * (sw / 2) * Math.SQRT2;
        if (type === "lowshelf") { b0 = A * ((A + 1) - (A - 1) * cw + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sq); a0 = (A + 1) + (A - 1) * cw + sq; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sq; }
        else { b0 = A * ((A + 1) + (A - 1) * cw + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sq); a0 = (A + 1) - (A - 1) * cw + sq; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sq; }
      }
      return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
    }
    /** Magnitude in dB of a biquad at frequency f. */
    function biquadDb(c, f, sr) {
      const w = (2 * Math.PI * f) / sr, cw = Math.cos(w), sw = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
      const nr = c.b0 + c.b1 * cw + c.b2 * c2, ni = -(c.b1 * sw + c.b2 * s2);
      const dr = 1 + c.a1 * cw + c.a2 * c2, di = -(c.a1 * sw + c.a2 * s2);
      return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
    }
    function runBiquad(c, x, y) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < x.length; i++) {
        const v = x[i], o = c.b0 * v + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o;
      }
      return y;
    }

    /* ---------------- de-esser: STFT (1024 at 48 kHz, ~5 ms hop). When the band above `freq` is louder than the threshold
     *                  it is turned down by the excess (at most `amount` dB); below the threshold nothing changes. */
    function deess(chans, sr, o, onProgress = NOOP, stop = NEVER) {
      const thr = clamp(Number(o.thr == null ? -30 : o.thr), -60, 0), maxCut = clamp(Number(o.amount == null ? 8 : o.amount), 0, 30);
      const f = clamp(Number(o.freq) || 5000, 2000, sr * 0.45);
      const N = sr >= 32000 ? 1024 : 512, P = plan(N), B = (N >> 1) + 1, hop = N >> 2, ch = chans.length;
      const k0 = Math.round((f * N) / sr);
      const toMs = 2 / (N * P.w2 * ch); // band power → mean square of the band signal
      const rel = hop / (sr * 0.06);
      let cut = 0;
      return stftProcess(chans, sr, N, 1, (get, fr, out) => {
        let want = 0;
        for (let d = 0; d <= 1; d++) {
          const sl = get(fr + d);
          if (!sl) continue;
          let e = 0;
          for (let k = k0; k < B; k++) e += sl.pw[k];
          const over = 10 * Math.log10(e * toMs + 1e-20) - thr;
          if (over > want) want = over;
        }
        want = Math.min(maxCut, want);
        cut = want > cut ? want : Math.max(want, cut - maxCut * rel);
        out.fill(1);
        if (cut > 0.01) {
          const g = dbToLin(-cut);
          for (let k = Math.max(0, k0 - 2); k < B; k++) { const t = clamp((k - (k0 - 2)) / 3, 0, 1); out[k] = 1 + (g - 1) * t; }
        }
      }, onProgress, stop);
    }

    /* ---------------- noise gate: envelope follower, 30 ms hold, 3 ms attack, 60 ms release */
    function gate(chans, sr, o) {
      const n = chans[0].length;
      const thr = dbToLin(Number(o.thr == null ? -45 : o.thr)), thrClose = thr * 0.8;
      const hold = Math.round(0.03 * sr), aCoef = 1 - Math.exp(-1 / (0.003 * sr)), rCoef = 1 - Math.exp(-1 / (0.06 * sr));
      const outs = chans.map(() => new Float32Array(n));
      let env = 0, open = false, held = 0, g = 0;
      for (let i = 0; i < n; i++) {
        let pk = 0;
        for (const d of chans) { const v = Math.abs(d[i]); if (v > pk) pk = v; }
        env = pk > env ? pk : env + (pk - env) * 0.002;
        if (env > thr) { open = true; held = hold; } else if (open && env < thrClose) { if (held > 0) held--; else open = false; }
        g += ((open ? 1 : 0) - g) * (open ? aCoef : rCoef);
        for (let ch = 0; ch < chans.length; ch++) outs[ch][i] = chans[ch][i] * g;
      }
      return outs;
    }

    /* ---------------- true peak: 4× oversampling with a windowed sinc (BS.1770 annex 2 style) */
    const TP_TAPS = 12;
    const tpPhases = [0.25, 0.5, 0.75].map((fr) => {
      const h = new Float64Array(2 * TP_TAPS);
      let s = 0;
      for (let k = 0; k < 2 * TP_TAPS; k++) {
        const t = k - TP_TAPS + 1 - fr; // tap k multiplies x[n + k − TP_TAPS + 1]
        const sinc = Math.abs(t) < 1e-9 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        h[k] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / (TP_TAPS + 0.5)));
        s += h[k];
      }
      for (let k = 0; k < h.length; k++) h[k] /= s;
      return h;
    });
    /** Largest of |x[n]| and the three 4× points after it. */
    function peakAround(x, n, len) {
      let m = Math.abs(x[n]);
      for (const h of tpPhases) {
        let v = 0;
        for (let k = 0; k < h.length; k++) { const j = n + k - TP_TAPS + 1; if (j >= 0 && j < len) v += h[k] * x[j]; }
        v = Math.abs(v);
        if (v > m) m = v;
      }
      return m;
    }
    function truePeak(chans) {
      let m = 0;
      for (const x of chans) {
        const len = x.length;
        for (let i = 0; i < len; i++) {
          // an inter-sample peak is at most ~4 dB above its neighbours: only look near loud samples
          if (Math.abs(x[i]) * 1.7 > m || (i + 1 < len && Math.abs(x[i + 1]) * 1.7 > m)) { const v = peakAround(x, i, len); if (v > m) m = v; }
        }
      }
      return m;
    }
    function samplePeak(chans) { let m = 0; for (const x of chans) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > m) m = a; } return m; }

    /* ---------------- limiter: look-ahead brick wall on the true peak. Gain = sliding minimum of the needed gain,
     *                  box-smoothed over the look-ahead (so it is at or under the need at every sample), then a release. In place. */
    function limit(chans, sr, o = {}, onProgress = NOOP) {
      const ceil = dbToLin(Number(o.ceiling == null ? -1 : o.ceiling) - 0.05);
      const L = Math.max(16, Math.round(((o.lookahead || 5) * sr) / 1000));
      const W = L + 1, R = W + 1;
      const relCoef = 1 - Math.exp(-1 / (((o.release || 80) * sr) / 1000));
      const len = chans[0].length;
      const dqI = new Float64Array(R), dqV = new Float64Array(R);
      let dh = 0, dt = 0;
      const hb = new Float64Array(W).fill(1);
      let hsum = W, G = 1, reduced = 0, minG = 1;
      for (let m = 0; m < len + L; m++) {
        let req = 1;
        if (m < len) {
          let pk = 0;
          for (const x of chans) { if (Math.abs(x[m]) * 1.7 > ceil || (m + 1 < len && Math.abs(x[m + 1]) * 1.7 > ceil)) { const v = peakAround(x, m, len); if (v > pk) pk = v; } }
          req = pk > ceil ? ceil / pk : 1;
        }
        while (dt !== dh && dqV[(dt - 1 + R) % R] >= req) dt = (dt - 1 + R) % R;
        dqI[dt] = m; dqV[dt] = req; dt = (dt + 1) % R;
        while (dqI[dh] <= m - W) dh = (dh + 1) % R;
        const h = dqV[dh];
        const slot = m % W;
        hsum += h - hb[slot]; hb[slot] = h;
        const s = Math.min(1, hsum / W);
        G = s < G ? s : G + (s - G) * relCoef;
        const j = m - L;
        if (j >= 0) {
          for (const x of chans) x[j] *= G;
          if (G < 0.9886) reduced++; // more than 0.1 dB
          if (G < minG) minG = G;
        }
        if ((m & 262143) === 0) onProgress(m / (len + L));
      }
      return { chans, reducedFrac: len ? reduced / len : 0, maxReductionDb: -linToDb(minG) };
    }

    /* ---------------- loudness (ITU-R BS.1770-4, gated), in LUFS */
    function kSteps(chans, sr) {
      const G = 3.999843853973347, Q = 0.7071752369554196, fc = 1681.9744509555319;
      let K = Math.tan((Math.PI * fc) / sr);
      const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
      let a0 = 1 + K / Q + K * K;
      const sb = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], sa = [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
      const Q2 = 0.5003270373238773, fc2 = 38.13547087602444;
      K = Math.tan((Math.PI * fc2) / sr);
      a0 = 1 + K / Q2 + K * K;
      const ha = [(2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0];
      const step = Math.max(1, Math.round(sr * 0.1));
      const frames = chans[0] ? chans[0].length : 0;
      const energy = new Float64Array(Math.ceil(frames / step));
      for (const x of chans) {
        let s1x1 = 0, s1x2 = 0, s1y1 = 0, s1y2 = 0, s2x1 = 0, s2x2 = 0, s2y1 = 0, s2y2 = 0;
        for (let i = 0; i < frames; i++) {
          const xi = x[i];
          const y1 = sb[0] * xi + sb[1] * s1x1 + sb[2] * s1x2 - sa[0] * s1y1 - sa[1] * s1y2;
          s1x2 = s1x1; s1x1 = xi; s1y2 = s1y1; s1y1 = y1;
          const y2 = y1 - 2 * s2x1 + s2x2 - ha[0] * s2y1 - ha[1] * s2y2;
          s2x2 = s2x1; s2x1 = y1; s2y2 = s2y1; s2y1 = y2;
          energy[(i / step) | 0] += y2 * y2;
        }
      }
      return { energy, step, frames };
    }
    const lk = (z) => -0.691 + 10 * Math.log10(z || 1e-12);
    function gatedMean(blocks) {
      const abs = blocks.filter((z) => lk(z) > -70);
      if (!abs.length) return -Infinity;
      const rel = lk(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
      const g = abs.filter((z) => lk(z) > rel);
      return g.length ? lk(g.reduce((a, b) => a + b, 0) / g.length) : -Infinity;
    }
    function blocksOf({ energy, step, frames }) {
      const blocks = [];
      for (let i = 0; i + 4 <= energy.length; i++) blocks.push((energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]) / Math.min(step * 4, frames - i * step));
      return blocks;
    }
    function lufs(chans, sr) {
      const frames = chans[0] ? chans[0].length : 0;
      if (frames < sr * 0.4) return -Infinity;
      return gatedMean(blocksOf(kSteps(chans, sr)));
    }
    /** Integrated loudness, the loudest 3 s (short-term max), true and sample peak in dB. */
    function loudness(chans, sr) {
      const ks = kSteps(chans, sr);
      const { energy, step, frames } = ks;
      let st = -Infinity;
      for (let i = 0; i + 30 <= energy.length; i++) { let s = 0; for (let k = 0; k < 30; k++) s += energy[i + k]; st = Math.max(st, lk(s / (step * 30))); }
      return { integrated: frames < sr * 0.4 ? -Infinity : gatedMean(blocksOf(ks)), shortTermMax: st, truePeakDb: linToDb(truePeak(chans)), samplePeakDb: linToDb(samplePeak(chans)), seconds: frames / sr };
    }

    /* ---------------- silences: 10 ms windows quieter than thrDb (loudest channel), at least minDur long, in seconds */
    function silences(chans, sr, thrDb, minDur) {
      const win = Math.max(1, Math.round(sr * 0.01));
      const len = chans[0] ? chans[0].length : 0;
      const thr = dbToLin(thrDb);
      const out = [];
      let start = -1;
      const nW = Math.ceil(len / win);
      for (let wI = 0; wI <= nW; wI++) {
        let quiet = false;
        if (wI < nW) {
          let m = 0;
          const a = wI * win, b = Math.min(len, a + win);
          for (const x of chans) { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; m = Math.max(m, Math.sqrt(s / Math.max(1, b - a))); }
          quiet = m < thr;
        }
        if (quiet && start < 0) start = wI;
        if (!quiet && start >= 0) {
          const a = (start * win) / sr, b = Math.min(len, wI * win) / sr;
          if (b - a >= minDur) out.push([a, b]);
          start = -1;
        }
      }
      return out;
    }

    /* ---------------- spectrogram column: power in dB of bins 0..N/2−1 around `center` (mean of the channels) */
    let colRe = null, colIm = null;
    function specColumn(chans, center, N, outDb) {
      const P = plan(N);
      if (!colRe || colRe.length !== N) { colRe = new Float64Array(N); colIm = new Float64Array(N); }
      const len = chans[0].length, s = Math.round(center - N / 2), k = 1 / chans.length;
      for (let i = 0; i < N; i++) { const j = s + i; let v = 0; if (j >= 0 && j < len) for (const x of chans) v += x[j]; colRe[i] = v * k * P.win[i]; colIm[i] = 0; }
      fft(colRe, colIm, P, false);
      const norm = 4 / (N * N * 0.25); // a full-scale sine reads 0 dB (Hann coherent gain 0.5)
      for (let b = 0; b < N >> 1; b++) outDb[b] = 10 * Math.log10((colRe[b] * colRe[b] + colIm[b] * colIm[b]) * norm + 1e-20);
      return outDb;
    }

    /* ---------------- spectrogram: a column every `hop` samples, `rows` log-spaced bands from fLo to sr/2 (row 0 lowest),
     *                   bytes 0..255 for −96..0 dB (the loudest bin of each band) */
    function spectrogram(chans, sr, opts = {}, onProgress = NOOP) {
      const N = opts.N || 1024, hop = opts.hop || 512, rows = opts.rows || 96, fLo = opts.fLo || 40;
      const len = chans[0] ? chans[0].length : 0, half = N >> 1, nyq = sr / 2;
      const cols = Math.max(1, Math.ceil(len / hop));
      const data = new Uint8Array(cols * rows);
      const db = new Float64Array(half), lo = new Int32Array(rows), hi = new Int32Array(rows);
      for (let r = 0; r < rows; r++) {
        const f0 = fLo * Math.pow(nyq / fLo, r / rows), f1 = fLo * Math.pow(nyq / fLo, (r + 1) / rows);
        lo[r] = clamp(Math.floor((f0 / sr) * N), 0, half - 1);
        hi[r] = clamp(Math.ceil((f1 / sr) * N), lo[r] + 1, half);
      }
      for (let c = 0; c < cols; c++) {
        specColumn(chans, c * hop + hop / 2, N, db);
        for (let r = 0; r < rows; r++) {
          let m = -200;
          for (let b = lo[r]; b < hi[r]; b++) if (db[b] > m) m = db[b];
          data[c * rows + r] = clamp(Math.round(((m + 96) / 96) * 255), 0, 255);
        }
        if ((c & 511) === 0) onProgress(c / cols);
      }
      return { cols, rows, hop, sr, data };
    }

    /* ---------------- tempo: spectral-flux onsets at 200 frames/s (at most the first 150 s), autocorrelation, and a comb
     *                  over 1–4 beats with a broad preference around 120 BPM (so 60 vs 120 vs 240 is settled by the
     *                  music, not by luck). Then the beat phase that lines up the most onsets. */
    function tempo(chans, sr, o = {}, onProgress = NOOP) {
      const len0 = chans[0] ? chans[0].length : 0;
      const len = Math.min(len0, Math.round(sr * (o.maxSec || 150)));
      const fps = 200, hop = sr / fps, N = 1024, P = plan(N), B = N >> 1;
      const frames = Math.floor(len / hop);
      if (frames < fps * 3) return { bpm: 0, offset: 0, confidence: 0 };
      const re = new Float64Array(N), im = new Float64Array(N), prev = new Float64Array(B), mag = new Float64Array(B);
      const onset = new Float64Array(frames), en = new Float64Array(frames);
      const kLo = Math.max(1, Math.floor((30 * N) / sr)), kHi = Math.min(B, Math.ceil((10000 * N) / sr));
      const k1 = 1 / chans.length;
      for (let f = 0; f < frames; f++) {
        const c = Math.round(f * hop);
        let e = 0;
        for (let i = 0; i < N; i++) { const j = c - N / 2 + i; let v = 0; if (j >= 0 && j < len) for (const x of chans) v += x[j]; v *= k1; re[i] = v * P.win[i]; im[i] = 0; if (i >= N / 2 - hop / 2 && i < N / 2 + hop / 2) e += v * v; }
        en[f] = e;
        fft(re, im, P, false);
        let flux = 0;
        for (let k = kLo; k < kHi; k++) { const m = Math.log(1 + 1000 * Math.hypot(re[k], im[k]) / N); const d = m - prev[k]; if (d > 0) flux += d; mag[k] = m; }
        prev.set(mag);
        onset[f] = f ? flux : 0;
        if ((f & 1023) === 0) onProgress((0.8 * f) / frames);
      }
      // remove the slow trend (0.4 s moving average) and keep what sticks out
      const W = Math.round(fps * 0.2);
      const cs = new Float64Array(frames + 1);
      for (let f = 0; f < frames; f++) cs[f + 1] = cs[f] + onset[f];
      const on = new Float64Array(frames);
      for (let f = 0; f < frames; f++) { const a = Math.max(0, f - W), b = Math.min(frames, f + W + 1); const v = onset[f] - (cs[b] - cs[a]) / (b - a); on[f] = v > 0 ? v : 0; }
      const minBpm = o.minBpm || 50, maxBpm = o.maxBpm || 220;
      const lagLo = Math.floor((60 * fps) / maxBpm), lagHi = Math.ceil((60 * fps * 4) / minBpm) + 2;
      const acf = new Float64Array(lagHi + 1);
      for (let L = lagLo; L <= lagHi && L < frames; L++) { let s = 0; for (let f = L; f < frames; f++) s += on[f] * on[f - L]; acf[L] = s / (frames - L); }
      const at = (x) => { const i = Math.floor(x), t = x - i; return i + 1 < acf.length ? acf[i] * (1 - t) + acf[i + 1] * t : 0; };
      let best = 0, bestP = 0, sum = 0, cnt = 0;
      for (let p = (60 * fps) / maxBpm; p <= (60 * fps) / minBpm; p += 0.02) {
        const bpm = (60 * fps) / p;
        const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
        let s = 0;
        for (let m = 1; m <= 4; m++) { if (m * p + 1 >= acf.length) break; s += at(m * p) / m; }
        s *= prior;
        sum += s; cnt++;
        if (s > best) { best = s; bestP = p; }
      }
      onProgress(0.9);
      if (!bestP || !(best > 0)) return { bpm: 0, offset: 0, confidence: 0 };
      // phase: the offset whose beat grid collects the most onset strength
      const phaseOf = (P) => {
        let bp = 0, bs = -1;
        for (let ph = 0; ph < P; ph += 0.25) {
          let s = 0;
          for (let x = ph; x < frames; x += P) { const i = Math.round(x); s += on[i] + 0.5 * ((on[i - 1] || 0) + (on[i + 1] || 0)); }
          if (s > bs) { bs = s; bp = ph; }
        }
        return bp;
      };
      // how hard the grid lines hit: the biggest rise of the plain energy (over 15 ms) from 40 ms before to 20 ms after
      // each line, averaged. Unlike the spectral flux this weighs a kick as much as a snare, and a hi-hat far less.
      const gridStrength = (P, ph) => {
        let s = 0, n = 0;
        for (let x = ph; x < frames; x += P) {
          const i = Math.round(x);
          let m = 0;
          for (let k = i - 8; k <= i + 4; k++) if (k >= 3 && k < frames) { const r = en[k] - en[k - 3]; if (r > m) m = r; }
          s += m; n++;
        }
        return n ? s / n : 0;
      };
      let bestPh = phaseOf(bestP);
      // half or double: fast music with a hit on every beat (drum and bass at 174, kick and snare alternating) also fits
      // a comb at half the tempo, and the prior pulls towards 120. When the hits halfway between the found beats are
      // about as strong (a kick between snares, not a hi-hat between kicks and snares), the tempo is the double.
      const bpm0 = (60 * fps) / bestP;
      let offRatio = 0, doubled = false;
      if (!o.noDouble && bpm0 * 2 <= Math.min(maxBpm, 200)) {
        const onS = gridStrength(bestP, bestPh), offS = gridStrength(bestP, bestPh + bestP / 2);
        offRatio = onS > 0 ? offS / onS : 0;
        if (offRatio >= (o.doubleRatio || 0.5)) { bestP /= 2; bestPh = phaseOf(bestP); doubled = true; }
      }
      // fine phase: spectral flux peaks late on soft attacks (a kick's sweep reaches the low bins after ~40 ms), so each
      // grid line is moved to the steepest rise of the plain energy (5 ms frames) within 80 ms before to 30 ms after it
      const cand = [];
      for (let x = bestPh, j = 0; x < frames; x += bestP, j++) {
        const i = Math.round(x);
        let bi = i, bv = 0;
        for (let k = i - 16; k <= i + 6; k++) if (k >= 1 && k < frames) { const r = en[k] - en[k - 1]; if (r > bv) { bv = r; bi = k; } }
        if (bv > 0) cand.push([j, bi, bv, x]);
      }
      // only clear hits count: a quiet intro or a held chord gives tiny rises anywhere, which would pull the grid
      const rises = cand.map((h) => h[2]).sort((a, b) => a - b);
      const floor = rises.length ? 0.25 * rises[Math.floor(rises.length * 0.9)] : 0;
      const strong = cand.filter((h) => h[2] >= floor);
      const dev = strong.map((h) => h[1] - h[3]).sort((a, b) => a - b), hits = strong.map((h) => [h[0], h[1]]);
      let ph = bestPh + (dev.length ? dev[dev.length >> 1] : 0);
      // then a straight line through the refined beats (least squares, twice: the second without the beats more than
      // 15 ms off the first line) sets the period and the phase, so a tempo 0.2 BPM off no longer drifts 30 ms by the end
      const fit = (pts) => {
        const n = pts.length;
        if (n < 8) return null;
        let sj = 0, sy = 0, sjj = 0, sjy = 0;
        for (const [j, y] of pts) { sj += j; sy += y; sjj += j * j; sjy += j * y; }
        const d = n * sjj - sj * sj;
        if (!(d > 0)) return null;
        const P = (n * sjy - sj * sy) / d;
        return { P, a: (sy - P * sj) / n };
      };
      let line = fit(hits);
      if (line) line = fit(hits.filter(([j, y]) => Math.abs(y - (line.a + line.P * j)) <= 3)) || line;
      if (line && Math.abs(line.P - bestP) <= bestP * 0.01) { bestP = line.P; ph = line.a; }
      const period = bestP / fps;
      let offset = (((ph / fps) % period) + period) % period;
      if (offset > period - 0.002) offset = 0; // a beat right at the start, not one period later
      onProgress(1);
      // confidence: the onset curve's autocorrelation at the beat, with its mean taken out (0 for noise, near 1 for a metronome)
      let mu = 0, m2 = 0;
      for (let f = 0; f < frames; f++) { mu += on[f]; m2 += on[f] * on[f]; }
      mu /= frames; m2 /= frames;
      // (after doubling, the two-beat period counts too: kick and snare alternate, so the comb repeats every two beats)
      const pk = (P) => Math.max(at(P), at(P - 1), at(P + 1));
      const conf = m2 - mu * mu > 1e-12 ? clamp((Math.max(pk(bestP), doubled ? pk(bestP * 2) : 0) - mu * mu) / (m2 - mu * mu), 0, 1) : 0;
      if (conf < 0.08) return { bpm: 0, offset: 0, confidence: Math.round(conf * 1000) / 1000 }; // noise, a held note: no beat
      return { bpm: Math.round(((60 * fps) / bestP) * 10) / 10, offset: Math.round(offset * 10000) / 10000, confidence: Math.round(conf * 1000) / 1000, offRatio: Math.round(offRatio * 1000) / 1000 };
    }

    /* ---------------- reverb impulse response: early reflections, then decorrelated noise that decays by 60 dB in `decay`
     *                  seconds and gets darker as it fades (damping); energy normalised so a full-wet signal keeps its level. */
    function reverbIR(sr, o = {}) {
      const decay = clamp(Number(o.decay) || 1.8, 0.1, 12), damp = clamp(o.damp == null ? 0.5 : Number(o.damp), 0, 1), pre = clamp((Number(o.pre) || 0) / 1000, 0, 0.25);
      const n0 = Math.round(pre * sr), n = n0 + Math.ceil(decay * sr);
      const out = [];
      for (let ch = 0; ch < 2; ch++) {
        let s = 9001 + ch * 7919;
        const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; };
        const h = new Float32Array(n);
        let y = 0, e = 0;
        const fHi = 16000, fLo = 600 + 9000 * (1 - damp);
        for (let i = 0; i < n - n0; i++) {
          const t = i / sr, k = t / decay;
          const fc = fHi * Math.pow(fLo / fHi, Math.min(1, k * 1.5));
          const a = Math.exp((-2 * Math.PI * fc) / sr);
          y = (1 - a) * rnd() + a * y;
          h[n0 + i] = y * Math.exp((-6.9078 * t) / decay);
        }
        // a few early reflections (left and right differ), scaled with the room size
        const size = Math.min(1, decay / 3);
        for (let r = 0; r < 6; r++) { const at = n0 + Math.round((0.007 + 0.011 * r + 0.004 * ((r + ch) % 3)) * sr * (0.5 + size)); if (at < n) h[at] += (0.6 - 0.08 * r) * (r % 2 ? -1 : 1) * 0.2; }
        for (let i = 0; i < n; i++) e += h[i] * h[i];
        const k = Math.sqrt(0.5 / (e || 1));
        for (let i = 0; i < n; i++) h[i] *= k;
        out.push(h);
      }
      return out;
    }

    /** A 4th-order Butterworth high-pass (two biquads, −24 dB/octave): takes out rumble, wind and handling noise. */
    function lowcut(chans, sr, o) {
      const f = clamp(Number(o.f) || 80, 20, 400);
      const c1 = biquad("highpass", f, 0.5412, 0, sr), c2 = biquad("highpass", f, 1.3066, 0, sr);
      return chans.map((x) => { const y = runBiquad(c1, x, new Float32Array(x.length)); return runBiquad(c2, y, y); });
    }
    /** Steps on one set of channels, in order: [{ type: 'lowcut'|'declick'|'denoise'|'deess'|'gate', ...options }]. Returns new arrays. */
    function chain(chans, sr, steps, onProgress = NOOP, stop = NEVER) {
      let cur = chans;
      const info = {};
      steps.forEach((st, i) => {
        const prog = (p) => onProgress((i + clamp(p, 0, 1)) / steps.length);
        if (stop()) throw new Error("cancelled");
        if (st.type === "declick") { cur = declick(cur, sr, st, prog, stop); info.clicks = cur.fixed; }
        else if (st.type === "denoise") { cur = denoise(cur, sr, st, prog, stop); if (denoise.weak) info.noPauses = true; }
        else if (st.type === "deess") cur = deess(cur, sr, st, prog, stop);
        else if (st.type === "gate") cur = gate(cur, sr, st);
        else if (st.type === "lowcut") cur = lowcut(cur, sr, st);
        prog(1);
      });
      return { chans: cur === chans ? chans.map((c) => Float32Array.from(c)) : Array.from(cur), info };
    }

    return { plan, fft, profileOf, autoProfile, denoise, declick, deess, gate, lowcut, biquad, biquadDb, runBiquad, truePeak, samplePeak, limit, lufs, loudness, silences, specColumn, spectrogram, tempo, reverbIR, chain, dbToLin, linToDb };
  }
  const DSP = DSP_LIB();
  if (typeof window === "undefined") { if (typeof module !== "undefined" && module.exports) module.exports = { DSP, DSP_LIB }; return; }

  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});

  /* ================================================================== utilities */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const dbToLin = (db) => Math.pow(10, db / 20);
  const linToDb = (l) => (l > 1e-7 ? 20 * Math.log10(l) : -140);
  let uidN = 0;
  const uid = (p) => `${p}${(Date.now() % 1e6).toString(36)}${(uidN++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const DEFAULT_SR = 48000; // the project rate unless the user picks 44.1 kHz
  const MIN_CLIP = 0.005;

  function fmtTime(t, frac = 2) {
    if (!isFinite(t)) t = 0;
    const neg = t < 0;
    t = Math.abs(t);
    let m = Math.floor(t / 60);
    let s = t - m * 60;
    const f = 10 ** frac;
    s = Math.round(s * f) / f;
    if (s >= 60) { s -= 60; m += 1; }
    const h = Math.floor(m / 60);
    m -= h * 60;
    const ss = s.toFixed(frac).padStart(frac ? 3 + frac : 2, "0");
    return `${neg ? "-" : ""}${h ? h + ":" + String(m).padStart(2, "0") : m}:${ss}`;
  }
  function fmtDur(t) {
    if (t < 10) return `${t.toFixed(2)} s`;
    if (t < 60) return `${t.toFixed(1)} s`;
    return fmtTime(t, 0);
  }
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  }
  function parseTime(str) {
    const s = String(str).trim();
    if (!s) return NaN;
    const parts = s.split(":");
    if (parts.length > 3 || parts.some((p) => p.trim() === "" || isNaN(Number(p)))) return NaN;
    return parts.reduce((a, p) => a * 60 + Number(p), 0);
  }
  const stem = (name) => String(name || "audio").replace(/\.[^.]+$/, "") || "audio";
  const extOf = (name) => (String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/) || [, ""])[1];

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
        else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) n.setAttribute(k, "");
        else n.setAttribute(k, String(v));
      }
    }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  }

  const SVGNS = "http://www.w3.org/2000/svg";
  const ICONS = {
    play: "M7 4.5v15l12-7.5z",
    pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
    stop: "M6.5 6.5h11v11h-11z",
    start: "M6 5v14M18 5.5v13L9 12z",
    end: "M18 5v14M6 5.5v13L15 12z",
    loop: "M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4",
    undo: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3",
    redo: "M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3",
    zoomIn: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M11 8v6M8 11h6",
    zoomOut: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M8 11h6",
    fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
    move: "M5 3l13 8-6 1.5L9 19z",
    range: "M9 4h6M12 4v16M9 20h6",
    split: "M12 3v18M7 7L3 12l4 5M17 7l4 5-4 5",
    trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
    copy: "M9 9h11v11H9zM5 15V4h11",
    paste: "M8 5H5v16h14V5h-3M9 3h6v4H9z",
    cut: "M6 9a3 3 0 100-6 3 3 0 000 6zM6 21a3 3 0 100-6 3 3 0 000 6zM20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12",
    dup: "M4 4h10v10H4zM10 10h10v10H10z",
    marker: "M6 3v18M6 4h12l-3 4 3 4H6",
    snap: "M6 3v8a6 6 0 0012 0V3M6 7h4M14 7h4",
    plus: "M12 5v14M5 12h14",
    open: "M4 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2z",
    download: "M12 4v12M7 11l5 5 5-5M5 20h14",
    help: "M12 3a9 9 0 100 18 9 9 0 000-18zM9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17v.5",
    sliders: "M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 8h4",
    close: "M6 6l12 12M18 6L6 18",
    volume: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 010 7",
    mute: "M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6",
    silence: "M3 12h3M9 12h.01M12 12h.01M15 12h.01M18 12h3M5 8v8M19 8v8",
    trim: "M8 3v18M16 3v18M3 8h5M16 8h5M3 16h5M16 16h5",
    newDoc: "M6 3h8l4 4v14H6zM14 3v4h4M12 11v6M9 14h6",
    sample: "M3 12h2l2-6 3 12 3-9 2 3h2M19 12h2",
    back: "M15 18l-6-6 6-6",
    spectrum: "M4 20V10M8 20V5M12 20v-8M16 20V8M20 20v-5",
    record: "M12 7a5 5 0 100 10 5 5 0 000-10z",
    mic: "M9 5a3 3 0 016 0v6a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3",
    wand: "M4 20L15 9M14 4v3M19 9h-3M18 5l-2 2M17 13v2M9 4H7",
    env: "M3 17l5-7 4 3 4-6 5 5M8 10h.01M12 13h.01M16 7h.01",
    up: "M6 15l6-6 6 6",
    down: "M6 9l6 6 6-6",
    history: "M3.5 12a8.5 8.5 0 102.6-6.1M3 4.5V9h4.5M12 8v4.5l3 2",
    duck: "M3 7h6l3 6h9M3 17h18",
    beat: "M5 20V8M10 20V4M15 20V8M20 20V4M3 20h18",
    region: "M4 5h16v14H4zM4 9h16",
    mixer: "M6 4v16M12 4v16M18 4v16M4 14h4M10 8h4M16 12h4",
    metro: "M9 3h6l4 18H5zM12 17l5-9M8 14h8",
    punch: "M4 12h4M16 12h4M8 7v10M16 7v10M12 9a3 3 0 100 6 3 3 0 000-6z",
    gainh: "M7 14l5-5 5 5",
  };
  function icon(name) {
    const s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("class", "ed-audio-ico");
    const p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", ICONS[name] || "");
    s.append(p);
    return s;
  }

  /* ================================================================== WAV and loudness */
  /** Interleave channels into a RIFF/WAVE file. bits: 16, 24 (PCM) or 32 (IEEE float). */
  function encodeWav(chans, sr, bits) {
    const ch = chans.length;
    const frames = chans[0] ? chans[0].length : 0;
    const bps = bits / 8;
    const dataLen = frames * ch * bps;
    const out = new ArrayBuffer(44 + dataLen);
    const v = new DataView(out);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + dataLen, true); str(8, "WAVE"); str(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * ch * bps, true); v.setUint16(32, ch * bps, true);
    v.setUint16(34, bits, true); str(36, "data"); v.setUint32(40, dataLen, true);
    let o = 44;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < ch; c++) {
        const x = chans[c][i];
        if (bits === 16) { const s = clamp(x, -1, 1); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); o += 2; }
        else if (bits === 24) {
          const s = clamp(x, -1, 1);
          const n = Math.round(s < 0 ? s * 8388608 : s * 8388607);
          v.setUint8(o, n & 255); v.setUint8(o + 1, (n >> 8) & 255); v.setUint8(o + 2, (n >> 16) & 255); o += 3;
        } else { v.setFloat32(o, x, true); o += 4; }
      }
    }
    return out;
  }

  /* ================================================================== IndexedDB session store */
  const DB_NAME = "oxibench-audio-editor";
  const store = (() => {
    let dbP = null;
    const open = () => {
      if (!dbP) {
        dbP = new Promise((resolve, reject) => {
          try {
            const rq = indexedDB.open(DB_NAME, 1);
            rq.onupgradeneeded = () => rq.result.createObjectStore("kv");
            rq.onsuccess = () => resolve(rq.result);
            rq.onerror = () => reject(rq.error);
            rq.onblocked = () => reject(new Error("blocked"));
          } catch (e) { reject(e); }
        });
        dbP.catch(() => { dbP = null; });
      }
      return dbP;
    };
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction("kv", mode);
        const r = fn(t.objectStore("kv"));
        t.oncomplete = () => resolve(r && "result" in r ? r.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    return {
      get: (k) => tx("readonly", (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx("readwrite", (s) => s.put(v, k)).then(() => true).catch(() => false),
      del: (k) => tx("readwrite", (s) => s.delete(k)).catch(() => {}),
      clear: () => tx("readwrite", (s) => s.clear()).catch(() => {}),
      keys: () => tx("readonly", (s) => s.getAllKeys()).catch(() => []),
    };
  })();

  /* ================================================================== peaks */
  const PEAK_BASE = 256;
  /** Min/max pyramid over all channels: level 0 covers PEAK_BASE frames per entry. */
  function buildPeaks(buf) {
    const n = buf.length;
    const chans = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
    const len0 = Math.ceil(n / PEAK_BASE);
    let cur = new Float32Array(len0 * 2);
    for (let b = 0; b < len0; b++) {
      let mn = 1, mx = -1;
      const a = b * PEAK_BASE, e = Math.min(n, a + PEAK_BASE);
      for (const d of chans) for (let i = a; i < e; i++) { const x = d[i]; if (x < mn) mn = x; if (x > mx) mx = x; }
      cur[b * 2] = mn; cur[b * 2 + 1] = mx;
    }
    const levels = [{ block: PEAK_BASE, data: cur }];
    while (cur.length / 2 > 8) {
      const m = Math.ceil(cur.length / 4);
      const nx = new Float32Array(m * 2);
      for (let i = 0; i < m; i++) {
        const a = i * 4, b = Math.min(cur.length - 2, a + 2);
        nx[i * 2] = Math.min(cur[a], cur[b]);
        nx[i * 2 + 1] = Math.max(cur[a + 1], cur[b + 1]);
      }
      levels.push({ block: levels[levels.length - 1].block * 2, data: nx });
      cur = nx;
    }
    return { levels, chans, frames: n };
  }
  /** Min and max of the source between frames f0 and f1 (f1 > f0); out = [min, max]. */
  function peakRange(pk, f0, f1, out) {
    const n = pk.frames;
    f0 = clamp(Math.floor(f0), 0, n);
    f1 = clamp(Math.ceil(f1), f0 + 1, n);
    if (f0 >= n) { out[0] = 0; out[1] = 0; return; }
    let mn = 1, mx = -1;
    const span = f1 - f0;
    if (span <= PEAK_BASE) {
      for (const d of pk.chans) for (let i = f0; i < f1; i++) { const x = d[i]; if (x < mn) mn = x; if (x > mx) mx = x; }
    } else {
      let L = 0;
      while (L + 1 < pk.levels.length && pk.levels[L + 1].block <= span) L++;
      const { block, data } = pk.levels[L];
      const a = Math.floor(f0 / block), b = Math.min(data.length / 2, Math.ceil(f1 / block));
      for (let i = a; i < b; i++) { const lo = data[i * 2], hi = data[i * 2 + 1]; if (lo < mn) mn = lo; if (hi > mx) mx = hi; }
    }
    out[0] = mn > mx ? 0 : mn; out[1] = mx < mn ? 0 : mx;
  }

  /* ================================================================== sample synthesis */
  /** A short stereo demo: a chord track and a beat track, so the timeline has something to edit. */
  function synthSample(kind, SR) {
    const len = SR * 16;
    const L = new Float32Array(len), R = new Float32Array(len);
    if (kind === "chords") {
      const chords = [[220, 277.18, 329.63], [196, 246.94, 293.66], [174.61, 220, 261.63], [196, 246.94, 293.66]];
      for (let i = 0; i < len; i++) {
        const t = i / SR, bar = Math.floor(t / 4) % 4, tb = t % 4;
        const env = Math.min(1, tb / 0.08) * Math.exp(-tb * 0.45) * (1 - Math.max(0, (tb - 3.7) / 0.3));
        let a = 0, b = 0;
        chords[bar].forEach((f, k) => {
          const w = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.sin(6 * Math.PI * f * t);
          a += w * (k === 2 ? 0.6 : 1); b += w * (k === 0 ? 0.6 : 1);
        });
        const vib = 1 + 0.15 * Math.sin(2 * Math.PI * 0.25 * t);
        L[i] = 0.16 * env * a * vib; R[i] = 0.16 * env * b * vib;
      }
    } else {
      const beat = 0.5;
      let seed = 12345;
      const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
      for (let i = 0; i < len; i++) {
        const t = i / SR, tb = t % beat, step = Math.floor(t / beat);
        let x = 0;
        if (step % 2 === 0) x += 0.9 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-tb * 30)) * tb) * Math.exp(-tb * 9); // kick
        else x += 0.3 * rnd() * Math.exp(-tb * 18); // snare-ish
        const th = t % (beat / 2);
        x += 0.12 * rnd() * Math.exp(-th * 60); // hat
        const pan = 0.5 + 0.25 * Math.sin(t * 1.3);
        L[i] = x * (1 - pan) * 1.4; R[i] = x * pan * 1.4;
      }
    }
    const buf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: SR });
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    return buf;
  }

  /* ================================================================== the editor */
  function create(mount, ctx) {
    let alive = true;
    const cleanups = [];
    const listen = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); cleanups.push(() => target.removeEventListener(ev, fn, opts)); };
    const toast = (text, kind) => { try { ctx.toast && ctx.toast(text, kind); } catch { /* shell without toasts */ } };
    const TOUCH = window.matchMedia("(pointer: coarse)").matches; // hints say "tap" and "double-tap", never Shift or Press
    /** dblclick for the mouse, a second tap within 400 ms for touch (phones send dblclick unreliably). */
    const onDouble = (node, fn) => {
      let fired = 0, t = 0, px = 0, py = 0;
      node.addEventListener("dblclick", (e) => { if (performance.now() - fired < 700) return; fired = performance.now(); fn(e); });
      node.addEventListener("pointerup", (e) => {
        if (e.pointerType === "mouse") return;
        const n = performance.now();
        if (n - t < 400 && Math.hypot(e.clientX - px, e.clientY - py) < 28) { t = 0; if (n - fired < 700) return; fired = n; fn(e); } else { t = n; px = e.clientX; py = e.clientY; }
      });
    };

    /* ---------------------------------------------------------- project state */
    let SR = DEFAULT_SR; // project sample rate: every source is decoded to it
    const newState = () => ({ name: "Untitled project", sources: {}, tracks: [], markers: [], masterDb: 0, rate: SR, noise: {}, limiter: { on: false, ceiling: -1 }, xfade: true, tempo: defaultTempo() });
    const defaultTempo = () => ({ bpm: 0, offset: 0, grid: false, snap: true, click: false, clickDb: -6, countIn: 0, preroll: 2 });
    let S = newState();
    const buffers = new Map();   // source id -> AudioBuffer (48 kHz)
    const peaksOf = new Map();   // source id -> peak pyramid
    const srcBlobs = new Map();  // source id -> { name, type, bytes } kept for the session store

    const clipDur = (c) => c.srcDur / c.speed;
    const clipEnd = (c) => c.start + clipDur(c);
    const srcLen = (c) => (buffers.has(c.src) ? buffers.get(c.src).duration : S.sources[c.src] ? S.sources[c.src].frames / SR : 0);
    const trackById = (id) => S.tracks.find((t) => t.id === id) || null;
    function findClip(id) {
      for (const t of S.tracks) { const c = t.clips.find((x) => x.id === id); if (c) return { clip: c, track: t }; }
      return null;
    }
    /** How long a clip keeps sounding after its end: the echo repeats until they are 60 dB down, then the reverb's decay. */
    function tailOf(c) { return !c || c.bypass ? 0 : fxTail(c); }
    /** Echo and reverb tail of a clip or a track (their echo and verb settings). */
    function fxTail(o) {
      let t = 0;
      const e = o.echo, v = o.verb;
      if (e && e.on && e.mix > 0) { const fb = clamp(Number(e.fb) || 0, 0, 0.9); t += clamp(Number(e.time) || 0.3, 0.02, 2) * (fb > 0.01 ? Math.min(40, Math.ceil(Math.log(0.001) / Math.log(fb))) : 1); }
      if (v && v.on && v.mix > 0) t += (v.ir && buffers.has(v.ir) ? buffers.get(v.ir).duration : clamp(Number(v.decay) || 1.8, 0.1, 12)) + clamp(Number(v.pre) || 0, 0, 250) / 1000;
      return Math.min(t, 30);
    }
    /** The project ends where the last sound ends, echo and reverb tails included (the clips' and then the track's). */
    const projectDur = () => S.tracks.reduce((m, t) => (t.clips.length ? Math.max(m, t.clips.reduce((mm, c) => Math.max(mm, clipEnd(c) + tailOf(c)), 0) + fxTail(t)) : m), 0);
    const hasClips = () => S.tracks.some((t) => t.clips.length > 0);
    const clone = (o) => JSON.parse(JSON.stringify(o));

    const view = { pps: 80, t0: 0, tool: "move", snap: true, loop: false, follow: true, spec: false };
    const sel = { clips: new Set(), track: null, range: null, rangeAll: false, marker: null };
    let playPos = 0;
    let clipboard = null;

    /* ---------------------------------------------------------- history */
    const undoStack = [];
    const redoStack = [];
    let lastKey = null;
    let lastKeyAt = 0;
    const snap = () => JSON.stringify(S);
    /** Each step keeps the project as it was before the step and the step's name (for the History list). */
    let histBase = 0; // steps dropped off the bottom of the stack (it keeps 100)
    function pushHistory(before, key, label) {
      const now = performance.now();
      if (key && key === lastKey && now - lastKeyAt < 1000) { lastKeyAt = now; return; }
      lastKey = key || null; lastKeyAt = now;
      undoStack.push({ s: before, label: label || "Edit" });
      if (undoStack.length > 100) { undoStack.shift(); histBase++; }
      redoStack.length = 0;
      refreshHistory();
    }
    /** Run a change to the project as one undo step. kind: "params" updates a running preview in
     *  place; "structure" rebuilds it. */
    function edit(label, fn, opts = {}) {
      const before = snap();
      fn();
      if (snap() === before) return false;
      pushHistory(before, opts.key, label);
      changed(opts.kind || "structure");
      return true;
    }
    function applySnapshot(str) {
      S = upgradeState(JSON.parse(str));
      S.rate = SR; // the project rate is a setting, not an edit: undo never changes it
      for (const id of [...sel.clips]) if (!findClip(id)) sel.clips.delete(id);
      if (sel.track && !trackById(sel.track)) sel.track = null;
      if (sel.marker && !S.markers.some((m) => m.id === sel.marker)) sel.marker = null;
      changed("structure");
    }
    function undo(quiet) {
      if (!undoStack.length) return;
      const it = undoStack.pop();
      redoStack.push({ s: snap(), label: it.label });
      applySnapshot(it.s);
      lastKey = null;
      if (!quiet) announce(`Undo ${it.label}`);
      refreshHistory();
    }
    function redo(quiet) {
      if (!redoStack.length) return;
      const it = redoStack.pop();
      undoStack.push({ s: snap(), label: it.label });
      applySnapshot(it.s);
      lastKey = null;
      if (!quiet) announce(`Redo ${it.label}`);
      refreshHistory();
    }
    /** Go to step n of the history (0 = before the first step still kept). */
    function historyGo(n) {
      while (undoStack.length > n && undoStack.length) undo(true);
      while (undoStack.length < n && redoStack.length) redo(true);
      const it = undoStack[undoStack.length - 1];
      announce(it ? `After ${it.label}` : "Before the first step");
    }

    /* ---------------------------------------------------------- model operations */
    const TRACK_COLORS = ["--accent-primary", "--info", "--success", "--warning", "--fmt-media-fg", "--fmt-image-fg"];
    function addTrack(name) {
      const n = S.tracks.length;
      const t = { id: uid("t"), name: name || `Track ${n + 1}`, vol: 0, pan: 0, mute: false, solo: false, color: n % TRACK_COLORS.length, comp: defaultComp(), duck: defaultDuck(), clips: [] };
      upgradeTrack(t);
      S.tracks.push(t);
      return t;
    }
    function makeClip(srcId, start) {
      const src = S.sources[srcId];
      return {
        id: uid("c"), src: srcId, name: stem(src.name), start, srcIn: 0, srcDur: buffers.has(srcId) ? buffers.get(srcId).duration : src.frames / SR, speed: 1, keepPitch: true,
        gainDb: 0, fadeIn: 0, fadeOut: 0, fadeInShape: "linear", fadeOutShape: "linear", reverse: false, norm: 0, pitch: 0,
        eq: { bands: defaultEq() }, eqOn: true, gate: { on: false, thr: -45 }, fx: defaultFx(),
        env: [], echo: defaultEcho(), verb: defaultVerb(), stereo: defaultStereo(), cleanOrder: [...CLEAN_ORDER], liveOrder: [...LIVE_ORDER], bypass: false,
      };
    }
    const defaultEcho = () => ({ on: false, time: 0.3, fb: 0.4, tone: 6000, mix: 0.3 });
    const defaultVerb = () => ({ on: false, decay: 1.8, damp: 0.5, pre: 20, mix: 0.25, ir: null });
    const defaultStereo = () => ({ on: false, width: 100, karaoke: false, bass: true });
    /** The clean-up steps run first (offline, in a worker), in this order; the live effects follow, in theirs. */
    const CLEAN_ORDER = ["lowcut", "declick", "nr", "deess", "gate"];
    const CLEAN_ORDER_V1 = ["declick", "nr", "deess", "gate"]; // before the low cut joined (round 3)
    const LIVE_ORDER = ["stereo", "eq", "echo", "verb"];
    const isOrder = (a, ref) => Array.isArray(a) && a.length === ref.length && ref.every((k) => a.includes(k));
    /* ---- clip and track settings added after the first release; old projects and sessions are upgraded on load */
    const defaultEq = () => [
      { t: "highpass", f: 80, q: 0.7071, g: 0, on: false },
      { t: "lowshelf", f: 120, q: 0.7071, g: 0 },
      { t: "peaking", f: 400, q: 1, g: 0 },
      { t: "peaking", f: 2500, q: 1, g: 0 },
      { t: "highshelf", f: 8000, q: 0.7071, g: 0 },
      { t: "lowpass", f: 16000, q: 0.7071, g: 0, on: false },
    ];
    const defaultFx = () => ({ nr: { on: false, amount: 15, sens: 6, profile: null }, declick: { on: false, strength: 5 }, deess: { on: false, thr: -30, amount: 8 }, lowcut: { on: false, f: 80 } });
    const defaultDuck = () => ({ amt: 12, thr: -40, live: false });
    const defaultComp = () => ({ on: false, thr: -24, ratio: 3, attack: 10, release: 150, knee: 6, makeup: 0 });
    const isPass = (b) => b.t === "highpass" || b.t === "lowpass";
    const bandActive = (b) => (isPass(b) ? !!b.on : Math.abs(b.g) > 0.01);
    const eqBands = (c) => (c.eq && Array.isArray(c.eq.bands) ? c.eq.bands : []);
    function upgradeClip(c) {
      if (!c.eq || !Array.isArray(c.eq.bands)) {
        const o = c.eq || {}, b = defaultEq();
        if (o.low || o.mid || o.high) { b[1] = { t: "lowshelf", f: 200, q: 0.7071, g: o.low || 0 }; b[2] = { t: "peaking", f: 1000, q: 0.8, g: o.mid || 0 }; b[4] = { t: "highshelf", f: 4000, q: 0.7071, g: o.high || 0 }; }
        c.eq = { bands: b };
      }
      const fx = defaultFx();
      c.fx = c.fx && typeof c.fx === "object" ? { nr: { ...fx.nr, ...c.fx.nr }, declick: { ...fx.declick, ...c.fx.declick }, deess: { ...fx.deess, ...c.fx.deess }, lowcut: { ...fx.lowcut, ...c.fx.lowcut } } : fx;
      if (!c.gate) c.gate = { on: false, thr: -45 };
      if (!FADE_SHAPES.some((x) => x[0] === c.fadeInShape)) c.fadeInShape = "linear";
      if (!FADE_SHAPES.some((x) => x[0] === c.fadeOutShape)) c.fadeOutShape = "linear";
      if (!Number.isFinite(c.pitch)) c.pitch = 0;
      if (!c.fx.nr.mode) c.fx.nr.mode = "auto";
      if (c.eqOn == null) c.eqOn = true;
      c.env = Array.isArray(c.env) ? c.env.filter((p) => p && Number.isFinite(p.s) && Number.isFinite(p.db)) : [];
      c.echo = { ...defaultEcho(), ...(c.echo || {}) };
      c.verb = { ...defaultVerb(), ...(c.verb || {}) };
      c.stereo = { ...defaultStereo(), ...(c.stereo || {}) };
      if (isOrder(c.cleanOrder, CLEAN_ORDER_V1)) c.cleanOrder = ["lowcut", ...c.cleanOrder];
      if (!isOrder(c.cleanOrder, CLEAN_ORDER)) c.cleanOrder = [...CLEAN_ORDER];
      if (!isOrder(c.liveOrder, LIVE_ORDER)) c.liveOrder = [...LIVE_ORDER];
      c.bypass = !!c.bypass;
      return c;
    }
    function upgradeState(s) {
      if (!s.noise || typeof s.noise !== "object") s.noise = {};
      if (!s.limiter || typeof s.limiter !== "object") s.limiter = { on: false, ceiling: -1 };
      if (s.xfade == null) s.xfade = true;
      s.tempo = { ...defaultTempo(), ...(s.tempo || {}) };
      if (!Array.isArray(s.markers)) s.markers = [];
      for (const t of s.tracks || []) {
        upgradeTrack(t);
        for (const c of t.clips) upgradeClip(c);
      }
      return s;
    }
    /** Track settings added in round 3: track effects (EQ, echo, reverb after the clips), the track volume line (points in
     *  timeline seconds) and live ducking. */
    function upgradeTrack(t) {
      t.comp = { ...defaultComp(), ...(t.comp || {}) };
      t.duck = { ...defaultDuck(), ...(t.duck || {}) };
      if (!t.eq || !Array.isArray(t.eq.bands)) t.eq = { bands: defaultEq() };
      if (t.eqOn == null) t.eqOn = true;
      t.echo = { ...defaultEcho(), ...(t.echo || {}) };
      t.verb = { ...defaultVerb(), ...(t.verb || {}) };
      t.env = Array.isArray(t.env) ? t.env.filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.db)) : [];
      t.showEnv = !!t.showEnv;
      return t;
    }
    const FADE_SHAPES = [["linear", "Linear"], ["equal", "Equal power"], ["exp", "Exponential"], ["scurve", "S-curve"]];
    /** Fade shapes, k from 0 (silent) to 1 (full): equal power keeps crossfades level, exponential is even in dB (−60 dB start). */
    function fadeCurve(shape, k) {
      k = k <= 0 ? 0 : k >= 1 ? 1 : k;
      if (shape === "equal") return Math.sin((k * Math.PI) / 2);
      if (shape === "exp") return k <= 0 ? 0 : (Math.pow(10, -3 * (1 - k)) - 0.001) / 0.999;
      if (shape === "scurve") return 0.5 - 0.5 * Math.cos(k * Math.PI);
      return k;
    }
    const f32b64 = (a) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let t = ""; for (let i = 0; i < u.length; i += 8192) t += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(t); };
    function fixFades(c) {
      const d = clipDur(c);
      c.fadeIn = clamp(c.fadeIn || 0, 0, d);
      c.fadeOut = clamp(c.fadeOut || 0, 0, Math.max(0, d - c.fadeIn));
    }
    /** Split clip c at timeline time t; returns the new right-hand clip, or null. */
    function splitClip(track, c, t) {
      const d = clipDur(c);
      const tau = t - c.start;
      if (tau <= MIN_CLIP || tau >= d - MIN_CLIP) return null;
      const right = clone(c);
      right.id = uid("c");
      right.start = t;
      const srcAt = tau * c.speed;
      const oldIn = c.srcIn, oldDur = c.srcDur;
      if (!c.reverse) {
        c.srcDur = srcAt;
        right.srcIn = oldIn + srcAt; right.srcDur = oldDur - srcAt;
      } else {
        c.srcIn = oldIn + oldDur - srcAt; c.srcDur = srcAt;
        right.srcIn = oldIn; right.srcDur = oldDur - srcAt;
      }
      c.fadeOut = 0; right.fadeIn = 0;
      fixFades(c); fixFades(right);
      track.clips.splice(track.clips.indexOf(c) + 1, 0, right);
      return right;
    }
    function splitTrackAt(track, t) {
      for (const c of [...track.clips]) if (t > c.start && t < clipEnd(c)) splitClip(track, c, t);
    }
    /** Move the edges of a clip to ns/ne (timeline seconds), limited by the source and a minimum size. */
    function setClipRange(c, ns, ne, drag) {
      const sp = c.speed, sl = srcLen(c);
      const oldS = c.start, oldE = clipEnd(c);
      let dl = ns - oldS, de = oldE - ne;
      const room = (c.reverse ? sl - (c.srcIn + c.srcDur) : c.srcIn) / sp;
      const roomR = (c.reverse ? c.srcIn : sl - (c.srcIn + c.srcDur)) / sp;
      dl = Math.max(dl, -room); de = Math.max(de, -roomR);
      const maxTotal = oldE - oldS - MIN_CLIP;
      if (dl + de > maxTotal) { if (drag === "left") dl = maxTotal - de; else de = maxTotal - dl; }
      c.start = oldS + dl;
      c.srcDur = Math.max(MIN_CLIP * c.speed, c.srcDur - (dl + de) * sp);
      if (c.reverse) c.srcIn = Math.max(0, c.srcIn + de * sp);
      else c.srcIn = Math.max(0, c.srcIn + dl * sp);
      c.srcDur = Math.min(c.srcDur, sl - c.srcIn);
      fixFades(c);
    }
    const EPS = 1e-6;
    /** Remove [a,b) from the tracks; with ripple, later clips move left. */
    function removeRange(trackIds, a, b, ripple) {
      for (const tid of trackIds) {
        const t = trackById(tid);
        if (!t) continue;
        splitTrackAt(t, a); splitTrackAt(t, b);
        t.clips = t.clips.filter((c) => !(c.start >= a - EPS && clipEnd(c) <= b + EPS));
        if (ripple) {
          for (const c of t.clips) if (c.start >= b - EPS) c.start -= b - a;
          // the track volume line closes up with the audio: points inside the gap go, later ones move left
          if (Array.isArray(t.env) && t.env.length) t.env = t.env.filter((p) => p.t <= a + EPS || p.t >= b - EPS).map((p) => (p.t >= b - EPS ? { ...p, t: p.t - (b - a) } : p));
        }
      }
    }
    function insertGap(trackIds, at, len) {
      for (const tid of trackIds) {
        const t = trackById(tid);
        if (!t) continue;
        splitTrackAt(t, at);
        for (const c of t.clips) if (c.start >= at - EPS) c.start += len;
        if (Array.isArray(t.env)) for (const p of t.env) if (p.t >= at - EPS) p.t += len;
      }
    }
    /** Clone the part of each track inside [a,b), starting at 0. */
    function extractRange(trackIds, a, b) {
      return trackIds.map((tid) => {
        const t = trackById(tid);
        const tmp = { clips: clone(t.clips) };
        splitTrackAt(tmp, a); splitTrackAt(tmp, b);
        return tmp.clips.filter((c) => c.start >= a - EPS && clipEnd(c) <= b + EPS).map((c) => { c.id = uid("c"); c.start -= a; return c; });
      });
    }
    const affectedTracks = () => (!sel.track || sel.rangeAll ? S.tracks.map((t) => t.id) : [sel.track]);
    const rangeOk = () => sel.range && sel.range.b - sel.range.a > 0.002;

    /* ---------------------------------------------------------- audio graph */
    let ac = null, masterGain = null, masterBus = null, limiterNode = null, anaL = null, anaR = null;
    function ensureAudio() {
      if (!ac) {
        ac = new AudioContext({ latencyHint: "interactive" });
        masterGain = ac.createGain();
        masterGain.gain.value = dbToLin(S.masterDb);
        masterBus = ac.createGain(); // after the optional limiter: what the speakers and the meter get
        const split = ac.createChannelSplitter(2);
        anaL = ac.createAnalyser(); anaR = ac.createAnalyser();
        anaL.fftSize = 1024; anaR.fftSize = 1024;
        masterBus.connect(ac.destination);
        masterBus.connect(split);
        split.connect(anaL, 0); split.connect(anaR, 1);
        wireLimiter();
      }
      return ac;
    }
    /** The master limiter in the live preview: a fast compressor at the ceiling. The export uses the exact
     *  look-ahead limiter of the DSP library instead (true peak, brick wall). */
    function wireLimiter() {
      if (!ac) return;
      try { masterGain.disconnect(); } catch { /* not connected */ }
      if (limiterNode) { try { limiterNode.disconnect(); } catch { /* gone */ } limiterNode = null; }
      const lim = S.limiter || {};
      if (lim.on) {
        limiterNode = ac.createDynamicsCompressor();
        limiterNode.threshold.value = clamp(lim.ceiling == null ? -1 : lim.ceiling, -12, 0) - 1;
        limiterNode.knee.value = 0; limiterNode.ratio.value = 20; limiterNode.attack.value = 0.001; limiterNode.release.value = 0.08;
        masterGain.connect(limiterNode); limiterNode.connect(masterBus);
      } else masterGain.connect(masterBus);
    }

    /* ---- the offline clean-up chain of a clip (de-click → noise reduction → de-ess → gate), run in a worker.
     *      Results are keyed by source, window and settings, so trimming, moving or splitting a clip reuses them. */
    const fxCache = new Map();   // key -> { buf, off0, peaks, src, info }
    const fxJobs = new Map();    // key -> { promise, progress, cancel, src }
    const fxLast = new Map();    // clip id -> the last view it played (kept while a new setting is prepared)
    function fxSteps(c) {
      const fx = c.fx || {}, st = [];
      if (c.bypass) return st;
      for (const k of isOrder(c.cleanOrder, CLEAN_ORDER) ? c.cleanOrder : CLEAN_ORDER) {
        if (k === "lowcut" && fx.lowcut && fx.lowcut.on) st.push({ type: "lowcut", f: fx.lowcut.f });
        else if (k === "declick" && fx.declick && fx.declick.on) st.push({ type: "declick", strength: fx.declick.strength });
        else if (k === "nr" && fx.nr && fx.nr.on) {
          const adaptive = fx.nr.mode === "adaptive";
          st.push({ type: "denoise", amount: fx.nr.amount, sens: fx.nr.sens, ...(adaptive ? { adaptive: true } : {}), profileId: !adaptive && fx.nr.profile && S.noise && S.noise[fx.nr.profile] ? fx.nr.profile : null });
        } else if (k === "deess" && fx.deess && fx.deess.on) st.push({ type: "deess", thr: fx.deess.thr, amount: fx.deess.amount });
        else if (k === "gate" && c.gate && c.gate.on) st.push({ type: "gate", thr: c.gate.thr });
      }
      return st;
    }
    /** The part of the source the chain runs on: all of it up to 10 minutes, otherwise the clip ±1 s. */
    function fxWindow(c) {
      const sl = srcLen(c);
      if (sl <= 600) return [0, sl];
      return [Math.max(0, Math.floor(c.srcIn) - 1), Math.min(sl, Math.ceil(c.srcIn + c.srcDur) + 1)];
    }
    function fxKey(c) {
      const st = fxSteps(c);
      if (!st.length || !buffers.has(c.src)) return "";
      const [a, b] = fxWindow(c);
      return `${c.src}|${a}|${b}|${SR}|${JSON.stringify(st)}`;
    }
    /** Where a clip reads its samples: { buf, off0 (source seconds at buf[0]), peaks }; null while the chain runs. */
    function srcView(c, stale) {
      const key = fxKey(c);
      if (!key) return buffers.has(c.src) ? { buf: buffers.get(c.src), off0: 0, peaks: peaksOf.get(c.src), src: c.src } : null;
      const v = fxCache.get(key);
      if (v) { fxCache.delete(key); fxCache.set(key, v); fxLast.set(c.id, v); return v; }
      requestFx(c).catch(() => {});
      if (stale) {
        const l = fxLast.get(c.id);
        if (l && l.src === c.src && c.srcIn >= l.off0 - 1e-6 && c.srcIn + c.srcDur <= l.off0 + l.buf.duration + 1e-6) return l;
      }
      return null;
    }
    let fxRunning = 0;
    const fxQueue = [];
    function requestFx(c) {
      const key = fxKey(c);
      if (!key) return Promise.resolve(null);
      if (fxCache.has(key)) return Promise.resolve(fxCache.get(key));
      const running = fxJobs.get(key);
      if (running) return running.promise;
      const b = buffers.get(c.src);
      const [w0, w1] = fxWindow(c);
      const f0 = clamp(Math.floor(w0 * SR), 0, b.length), f1 = clamp(Math.ceil(w1 * SR), f0, b.length);
      const steps = fxSteps(c).map((s) => (s.type === "denoise" ? { ...s, profile: s.profileId ? S.noise[s.profileId] : null } : s));
      const entry = { progress: 0, src: c.src, name: c.name, cancel: () => {}, promise: null };
      const make = () => { const out = []; for (let ch = 0; ch < b.numberOfChannels; ch++) out.push(b.getChannelData(ch).slice(f0, f1)); return out; };
      entry.promise = new Promise((resolve, reject) => {
        const start = () => {
          if (entry.dead) { reject(new Error("cancelled")); return; }
          fxRunning++;
          const job = runDsp("chain", make, SR, steps, (p) => { entry.progress = p; refreshPrep(); });
          entry.cancel = job.cancel;
          job.promise.then(resolve, reject).finally(() => { fxRunning--; const nx = fxQueue.shift(); if (nx) nx(); });
        };
        entry.cancel = () => { entry.dead = true; const i = fxQueue.indexOf(start); if (i >= 0) fxQueue.splice(i, 1); reject(new Error("cancelled")); };
        if (fxRunning < 2) start(); else fxQueue.push(start);
      }).then((res) => {
        const ab = new AudioBuffer({ length: Math.max(1, res.chans[0].length), numberOfChannels: res.chans.length, sampleRate: SR });
        res.chans.forEach((d, i) => ab.copyToChannel(d, i));
        const v = { buf: ab, off0: f0 / SR, key, src: c.src, peaks: buildPeaks(ab), info: res.info || {} };
        fxCache.set(key, v);
        let bytes = 0;
        for (const x of fxCache.values()) bytes += x.buf.length * x.buf.numberOfChannels * 4;
        for (const [k, x] of fxCache) { if (bytes < 700e6 || fxCache.size <= 2) break; if (k !== key) { fxCache.delete(k); bytes -= x.buf.length * x.buf.numberOfChannels * 4; } }
        return v;
      });
      fxJobs.set(key, entry);
      if (alive) setTimeout(() => { if (alive) renderInspector(false); }, 0);
      const done = () => { if (fxJobs.get(key) === entry) fxJobs.delete(key); refreshPrep(); };
      entry.promise.then((v) => {
        done();
        if (!alive) return;
        if (v.info && v.info.clicks != null) announce(`De-click repaired ${v.info.clicks} click${v.info.clicks === 1 ? "" : "s"}`);
        if (playing) restartSoon();
        markDirty(); renderInspector(false);
      }, (e) => { done(); if (alive && e && e.message !== "cancelled") toast(`Could not clean up ${c.name}: ${e.message || e}`, "err"); });
      refreshPrep();
      return entry.promise;
    }
    /** Cancel chain runs that no clip needs any more (a slider moved on). */
    function pruneFx() {
      const want = new Set();
      for (const t of S.tracks) for (const c of t.clips) { const k = fxKey(c); if (k) want.add(k); }
      for (const [k, j] of fxJobs) if (!want.has(k)) { try { j.cancel(); } catch { /* done */ } fxJobs.delete(k); }
      refreshPrep();
    }

    function clearFx() {
      for (const j of fxJobs.values()) { try { j.cancel(); } catch { /* done */ } }
      fxJobs.clear(); fxCache.clear(); fxLast.clear(); refreshPrep();
    }

    /* ---- DSP jobs in a Blob worker built from DSP_LIB (CSP: worker-src blob:); the main thread when workers are blocked. */
    let dspUrl = null, dspBroken = false;
    function runDsp(op, makeChans, sr, opts, onProgress) {
      let worker = null, settled = false, rejectFn = null;
      const promise = new Promise((resolve, reject) => {
        rejectFn = reject;
        const here = () => setTimeout(() => {
          if (settled) return;
          try { const r = op === "chain" ? DSP.chain(makeChans(), sr, opts, onProgress) : DSP[op](makeChans(), sr, opts, onProgress); settled = true; resolve(r); }
          catch (e) { settled = true; reject(e); }
        }, 16);
        if (!dspBroken) {
          try {
            if (!dspUrl) dspUrl = URL.createObjectURL(new Blob([`"use strict";const DSP=(${DSP_LIB.toString()})();self.onmessage=(e)=>{const d=e.data;try{const p=(v)=>self.postMessage({progress:v});const r=d.op==="chain"?DSP.chain(d.chans,d.sr,d.opts,p):DSP[d.op](d.chans,d.sr,d.opts,p);const out=r.chans||(Array.isArray(r)?r:null);if(out)self.postMessage({result:{chans:out,info:r.info||null}},out.map((x)=>x.buffer));else self.postMessage({result:r},r&&r.data?[r.data.buffer]:[]);}catch(err){self.postMessage({error:String(err&&err.message||err)});}};`], { type: "text/javascript" }));
            worker = new Worker(dspUrl);
          } catch { dspBroken = true; worker = null; }
        }
        if (!worker) { here(); return; }
        worker.onmessage = (e) => {
          const d = e.data || {};
          if (d.progress != null) { if (onProgress) onProgress(d.progress); return; }
          settled = true;
          worker.terminate(); worker = null;
          if (d.error) reject(new Error(d.error)); else resolve(d.result);
        };
        worker.onerror = (e) => {
          if (e && e.preventDefault) e.preventDefault();
          if (worker) { worker.terminate(); worker = null; }
          if (settled) return;
          dspBroken = true; // a worker that cannot even start (blocked): do the work here
          here();
        };
        const chans = makeChans();
        worker.postMessage({ op, chans, sr, opts }, chans.map((x) => x.buffer));
      });
      return { promise, cancel() { if (settled) return; settled = true; if (worker) { worker.terminate(); worker = null; } rejectFn(new Error("cancelled")); } };
    }

    const reversedOf = new WeakMap();
    function reversedBuf(b) {
      let r = reversedOf.get(b);
      if (!r) {
        r = new AudioBuffer({ length: b.length, numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
        for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch).slice(); d.reverse(); r.copyToChannel(d, ch); }
        reversedOf.set(b, r);
      }
      return r;
    }
    /** The audio a clip plays: its stretched copy, or the (cleaned) source with an offset. */
    function clipBuffer(c, stale) {
      if (needsStretch(c)) {
        const st = stretchCache.get(stretchKey(c));
        if (!st) { requestStretch(c).catch(() => {}); return null; } // not ready: silent rather than at the wrong pitch
        return { buf: st, offset: 0, rate: stretchPlan(c).play };
      }
      return rawClipBuffer(c, stale);
    }
    function rawClipBuffer(c, stale) {
      const v = srcView(c, stale);
      if (!v) return null;
      const rel = c.srcIn - v.off0;
      if (c.reverse) { const r = reversedBuf(v.buf); return { buf: r, offset: Math.max(0, v.buf.duration - (rel + c.srcDur)), rate: null }; }
      return { buf: v.buf, offset: Math.max(0, rel), rate: null };
    }

    /* ---------------------------------------------------------- speed and pitch (WSOLA, off the main thread)
     *   A clip plays at `play` (its tape rate: the speed when Keep pitch is off, times the pitch shift) after a
     *   stretch by `ts` = speed / play, so its length is srcDur / speed and its pitch is play × the original. */
    const pitchRatio = (c) => Math.pow(2, clamp(Number(c.pitch) || 0, -24, 24) / 12);
    function stretchPlan(c) {
      const play = (c.keepPitch === false ? c.speed : 1) * pitchRatio(c);
      return { play, ts: c.speed / play };
    }
    const needsStretch = (c) => Math.abs(stretchPlan(c).ts - 1) > 1e-6;
    const stretchKey = (c) => `${fxKey(c) || c.src}|${c.srcIn.toFixed(5)}|${c.srcDur.toFixed(5)}|${c.reverse ? 1 : 0}|${c.speed}|${c.keepPitch === false ? 0 : 1}|${c.pitch || 0}|${SR}`;

    const stretchCache = new Map(); // key -> AudioBuffer
    const stretchJobs = new Map();  // key -> { clipId, job, promise, progress }
    let tsReady = null;
    function loadStretcher() {
      if (window.OXI_TIMESTRETCH) return Promise.resolve(window.OXI_TIMESTRETCH);
      if (!tsReady) {
        tsReady = new Promise((resolve, reject) => {
          const sc = document.createElement("script");
          sc.src = new URL("editors/timestretch.js", document.baseURI).href;
          sc.onload = () => (window.OXI_TIMESTRETCH ? resolve(window.OXI_TIMESTRETCH) : reject(new Error("timestretch.js did not load")));
          sc.onerror = () => reject(new Error("Could not load editors/timestretch.js. Check your connection and try again."));
          document.head.append(sc);
        });
        tsReady.catch(() => { tsReady = null; });
      }
      return tsReady;
    }
    function refreshPrep() {
      if (!prepEl) return;
      const n = stretchJobs.size + fxJobs.size;
      prepEl.hidden = n === 0;
      if (!n) return;
      let p = 0;
      for (const j of stretchJobs.values()) p += j.progress || 0;
      for (const j of fxJobs.values()) p += j.progress || 0;
      const what = fxJobs.size && !stretchJobs.size ? (fxJobs.size > 1 ? `Cleaning up ${fxJobs.size} clips` : "Cleaning up") : n > 1 ? `Preparing ${n} clips` : "Preparing speed change";
      prepEl.lastChild.textContent = ` ${what}… ${Math.round((p / n) * 100)}%`;
    }
    /** Start (or join) the stretch of clip c; resolves with the stretched AudioBuffer. */
    function requestStretch(c) {
      const key = stretchKey(c);
      const have = stretchCache.get(key);
      if (have) return Promise.resolve(have);
      const running = stretchJobs.get(key);
      if (running) return running.promise;
      // A newer setting of the same clip replaces the older request.
      for (const [k, j] of stretchJobs) if (j.clipId === c.id && k !== key) { j.job && j.job.cancel(); stretchJobs.delete(k); }
      const entry = { clipId: c.id, job: null, promise: null, progress: 0 };
      stretchJobs.set(key, entry);
      const rate = SR, frames0 = Math.round(c.srcDur * SR), plan = stretchPlan(c);
      const snapC = clone(c);
      entry.promise = (async () => {
        const TS = await loadStretcher();
        if (fxKey(snapC)) await requestFx(snapC);
        const cb = rawClipBuffer(snapC);
        if (!cb) throw new Error("empty");
        const chans = [];
        const f0 = clamp(Math.round(cb.offset * SR), 0, cb.buf.length);
        const f1 = clamp(f0 + frames0, f0, cb.buf.length);
        for (let ch = 0; ch < cb.buf.numberOfChannels; ch++) chans.push(cb.buf.getChannelData(ch).slice(f0, f1));
        if (!chans.length || !chans[0].length) throw new Error("empty");
        entry.job = TS.job(chans, rate, plan.ts, { onProgress: (p) => { entry.progress = p; refreshPrep(); } });
        const out = await entry.job.promise;
        const ab = new AudioBuffer({ length: out[0].length, numberOfChannels: out.length, sampleRate: rate });
        out.forEach((d, i) => ab.copyToChannel(d, i));
        if (rate === SR) {
          stretchCache.set(key, ab);
          while (stretchCache.size > 16) stretchCache.delete(stretchCache.keys().next().value);
        }
        return ab;
      })();
      const done = () => { if (stretchJobs.get(key) === entry) stretchJobs.delete(key); refreshPrep(); };
      entry.promise.then(() => { done(); if (alive) { if (playing) restartSoon(); markDirty(); } }, (e) => { done(); if (alive && e && e.message !== "cancelled" && e.message !== "empty") toast("Could not change the speed or pitch here. Turn off Keep pitch and set the pitch to 0 to use tape-style speed."); });
      refreshPrep();
      return entry.promise;
    }
    /** Ask for every clean-up and stretch the project needs (after edits, so Play does not wait). */
    let prefetchTimer = 0;
    function prefetchStretches() {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        if (!alive) return;
        pruneFx();
        for (const t of S.tracks) for (const c of t.clips) {
          if (!buffers.has(c.src)) continue;
          if (fxKey(c)) requestFx(c).catch(() => {});
          if (needsStretch(c)) requestStretch(c).catch(() => {});
        }
      }, 220);
    }
    const clipReady = (c) => (!fxKey(c) || fxCache.has(fxKey(c))) && (!needsStretch(c) || stretchCache.has(stretchKey(c)));
    /** Resolve once every clip that overlaps [from, to) is cleaned up and stretched. */
    async function ensureStretched(from, to) {
      const waits = [];
      for (const t of S.tracks) for (const c of t.clips) {
        if (!buffers.has(c.src) || clipEnd(c) <= from || c.start >= to || clipReady(c)) continue;
        waits.push((needsStretch(c) ? requestStretch(c) : requestFx(c)).catch(() => null));
      }
      if (waits.length) await Promise.all(waits);
    }
    const anyUnready = (from, to) => S.tracks.some((t) => t.clips.some((c) => buffers.has(c.src) && clipEnd(c) > from && c.start < to && !clipReady(c)));

    const panGains = (pan) => { const p = clamp(pan, -1, 1); return [p > 0 ? Math.cos(p * Math.PI / 2) : 1, p < 0 ? Math.cos(-p * Math.PI / 2) : 1]; };
    const trackLevel = (t, anySolo) => (anySolo ? (t.solo ? 1 : 0) : (t.mute ? 0 : 1)) * dbToLin(t.vol);

    /* ---- automatic crossfades: where a clip starts inside the one before it on the same track (and runs past its end),
     *      the first fades out and the second fades in over the overlap, equal power. Clips inside others are layers. */
    let xfMap = new Map();
    function refreshXf() {
      const m = new Map();
      if (S.xfade !== false) for (const t of S.tracks) {
        const cs = t.clips.slice().sort((a, b) => a.start - b.start);
        for (let i = 0; i < cs.length; i++) {
          const a = cs[i], ae = clipEnd(a);
          for (let j = i + 1; j < cs.length && cs[j].start < ae - 1e-4; j++) {
            const b = cs[j];
            if (clipEnd(b) <= ae + 1e-4 || b.start <= a.start + 1e-4) continue;
            const o = ae - b.start;
            if (o < 0.002) continue;
            const ea = m.get(a.id) || { in: 0, out: 0 }, eb = m.get(b.id) || { in: 0, out: 0 };
            ea.out = Math.max(ea.out, Math.min(o, clipDur(a))); eb.in = Math.max(eb.in, Math.min(o, clipDur(b)));
            m.set(a.id, ea); m.set(b.id, eb);
          }
        }
      }
      xfMap = m;
    }
    const xfOf = (c) => xfMap.get(c.id) || null;
    /** Where the gain stops rising (fade in, crossfade in) and starts falling (fade out, crossfade out), in clip seconds. */
    function envEdges(c) {
      const dur = clipDur(c), fi = Math.min(c.fadeIn, dur), fo = Math.min(c.fadeOut, dur - fi), x = xfOf(c);
      return [Math.max(fi, x ? x.in : 0), dur - Math.max(fo, x ? x.out : 0)];
    }
    /** Gain automation for one clip: its gain, normalisation, the two fades (with their shapes) and crossfades.
     *  `fromPos` (timeline seconds) happens at ctx time `baseT`. */
    function scheduleGain(param, c, fromPos, baseT) {
      const g = dbToLin(c.gainDb) * (c.norm || 1);
      const dur = clipDur(c);
      const tau0 = Math.max(fromPos, c.start) - c.start;
      const T = (tau) => baseT + (c.start + tau - fromPos);
      const f = (tau) => g * clipEnv(c, tau);
      param.cancelScheduledValues(0);
      param.setValueAtTime(f(tau0), T(tau0));
      const curve = (a, b) => {
        // a ramp drawn from 2 points per 10 ms (Web Audio interpolates linearly between them)
        if (b - a < 1e-4) return;
        const n = clamp(Math.ceil((b - a) * 200), 2, 2048);
        const v = new Float32Array(n);
        for (let i = 0; i < n; i++) v[i] = f(a + ((b - a) * i) / (n - 1));
        try { param.setValueCurveAtTime(v, T(a), b - a); } catch { try { param.linearRampToValueAtTime(v[n - 1], T(b)); } catch { /* past */ } }
      };
      const [A, B] = envEdges(c);
      if (A >= B - 1e-6) { curve(tau0, dur); return; }
      if (tau0 < A) curve(tau0, A);
      const s = Math.max(tau0, B);
      if (s < dur) {
        if (s > Math.max(tau0, A) + 1e-6) { try { param.setValueAtTime(f(s), T(s)); } catch { /* at the curve's end */ } }
        curve(s, dur);
      }
    }
    /** The fade envelope (0..1) of a clip at tau seconds into it: fades and crossfades. */
    function clipEnv(c, tau) {
      const dur = clipDur(c), fi = Math.min(c.fadeIn, dur), fo = Math.min(c.fadeOut, dur - fi);
      let e = 1;
      if (fi > 0 && tau < fi) e *= fadeCurve(c.fadeInShape, tau / fi);
      if (fo > 0 && tau > dur - fo) e *= fadeCurve(c.fadeOutShape, (dur - tau) / fo);
      const x = xfOf(c);
      if (x) {
        if (x.in > 0 && tau < x.in) e *= Math.sin((Math.PI / 2) * clamp(tau / x.in, 0, 1));
        if (x.out > 0 && tau > dur - x.out) e *= Math.sin((Math.PI / 2) * clamp((dur - tau) / x.out, 0, 1));
      }
      return e;
    }

    /* ---- volume line (envelope): points in source seconds, so they stay with the sound when the clip is trimmed, split,
     *      moved or sped up. Between points the level changes evenly in dB (exponential ramps in Web Audio). */
    const ENV_MIN = -60, ENV_MAX = 12;
    const hasEnv = (c) => Array.isArray(c.env) && c.env.length > 0;
    const srcAtTau = (c, tau) => (c.reverse ? c.srcIn + c.srcDur - tau * c.speed : c.srcIn + tau * c.speed);
    const tauAtSrc = (c, s) => (c.reverse ? c.srcIn + c.srcDur - s : s - c.srcIn) / c.speed;
    const envPts = (c) => (hasEnv(c) ? c.env.map((p) => ({ tau: tauAtSrc(c, p.s), db: p.db, p })).sort((a, b) => a.tau - b.tau) : []);
    function envDbAt(c, tau, pts) {
      pts = pts || envPts(c);
      if (!pts.length) return 0;
      if (tau <= pts[0].tau) return pts[0].db;
      for (let i = 1; i < pts.length; i++) if (tau <= pts[i].tau) { const a = pts[i - 1], b = pts[i]; return a.db + (b.db - a.db) * ((tau - a.tau) / (b.tau - a.tau || 1)); }
      return pts[pts.length - 1].db;
    }
    function scheduleEnv(param, c, fromPos, baseT) {
      const pts = envPts(c), dur = clipDur(c);
      const tau0 = Math.max(fromPos, c.start) - c.start;
      const T = (tau) => baseT + (c.start + tau - fromPos);
      param.cancelScheduledValues(0);
      param.setValueAtTime(dbToLin(envDbAt(c, tau0, pts)), T(tau0));
      for (const p of pts) if (p.tau > tau0 + 1e-6 && p.tau < dur + 1e-6) { try { param.exponentialRampToValueAtTime(Math.max(1e-4, dbToLin(p.db)), T(p.tau)); } catch { /* past */ } }
    }
    /** Put the volume line at clip time tau to `db`: move a point that is within `near` seconds, or add one. A clip with no
     *  line gets 0 dB points at both ends first, so one new point makes a dip or a bump, not a level for the whole clip. */
    function setEnvAt(c, tau, db, near = 0.005) {
      db = clamp(Math.round(db * 10) / 10, ENV_MIN, ENV_MAX);
      const dur = clipDur(c);
      tau = clamp(tau, 0, dur);
      if (!hasEnv(c)) c.env = [{ s: srcAtTau(c, 0), db: 0 }, { s: srcAtTau(c, dur), db: 0 }];
      const pts = envPts(c);
      const hit = pts.find((p) => Math.abs(p.tau - tau) <= near);
      if (hit) { hit.p.db = db; return hit.p; }
      const p = { s: srcAtTau(c, tau), db };
      c.env.push(p);
      return p;
    }

    const activeBands = (c) => (c.bypass || c.eqOn === false ? [] : eqBands(c).filter(bandActive));
    const bandSig = (c) => activeBands(c).map((b) => b.t).join(",");
    /** Band settings onto a BiquadFilterNode. Web Audio reads the Q of low/high-pass filters in dB (resonance), so a
     *  linear Q (0.7071 = Butterworth) is converted; shelves ignore Q (fixed slope), as in DSP.biquad. */
    function setBand(node, b, now) {
      const q = isPass(b) ? 20 * Math.log10(Math.max(0.1, b.q || 0.7071)) : b.q || 1;
      const f = clamp(b.f, 10, SR * 0.49);
      if (now == null) { node.frequency.value = f; node.Q.value = q; node.gain.value = b.g || 0; return; }
      node.frequency.setTargetAtTime(f, now, 0.012);
      node.Q.setTargetAtTime(q, now, 0.012);
      node.gain.setTargetAtTime(b.g || 0, now, 0.012);
    }
    function buildClip(actx, out, c, o) {
      if (!buffers.has(c.src)) return null;
      const cb = clipBuffer(c, o.stale);
      if (!cb) return null;
      const sp = cb.rate != null ? cb.rate : clamp(c.speed, 0.05, 16);
      const end = Math.min(clipEnd(c), o.to);
      const startPos = Math.max(c.start, o.from);
      const dur = end - startPos;
      if (dur <= 1e-6) return null;
      const src = actx.createBufferSource();
      src.buffer = cb.buf;
      src.playbackRate.value = sp;
      // source → gain, fades and crossfades → volume line → the live effects in the clip's order → the track
      const gn = actx.createGain();
      src.connect(gn);
      let tail = gn, en = null;
      if (hasEnv(c)) { en = actx.createGain(); tail.connect(en); tail = en; }
      const eq = [], live = {};
      for (const k of liveChain(c)) {
        if (k === "eq") { for (const b of activeBands(c)) { const n = actx.createBiquadFilter(); n.type = b.t; setBand(n, b); tail.connect(n); tail = n; eq.push(n); } }
        else if (k === "stereo") { live.stereo = stereoStage(actx, tail, c.stereo); tail = live.stereo.out; }
        else if (k === "echo") { live.echo = echoStage(actx, tail, c.echo); tail = live.echo.out; }
        else if (k === "verb") { live.verb = verbStage(actx, tail, c.verb); tail = live.verb.out; }
      }
      tail.connect(out);
      const lead = o.lead || 0; // a compressed track starts early by the compressor's look-ahead
      let when = o.base + (startPos - o.from) - lead;
      let skip = startPos - c.start;
      if (when < o.floor) { skip += o.floor - when; when = o.floor; }
      src.start(when, Math.min(cb.offset + skip * sp, Math.max(0, cb.buf.duration - 1e-4)));
      src.stop(o.base + (end - o.from) - lead);
      scheduleGain(gn.gain, c, o.from, o.base - lead);
      if (en) scheduleEnv(en.gain, c, o.from, o.base - lead);
      return { src, gn, en, eq, live, sig: liveSig(c), fk: fxKey(c) };
    }

    /* ---- live effects (Web Audio nodes, the same graph in the preview and the export) */
    const stereoOn = (c) => !!(c.stereo && c.stereo.on && (c.stereo.karaoke || Math.abs((c.stereo.width == null ? 100 : c.stereo.width) - 100) > 0.5));
    const echoOn = (c) => !!(c.echo && c.echo.on && c.echo.mix > 0);
    const verbOn = (c) => !!(c.verb && c.verb.on && c.verb.mix > 0);
    /** The live effects a clip runs, in its order (bypassed clips run none). */
    function liveChain(c) {
      if (c.bypass) return [];
      const on = { stereo: stereoOn(c), eq: activeBands(c).length > 0, echo: echoOn(c), verb: verbOn(c) };
      return (isOrder(c.liveOrder, LIVE_ORDER) ? c.liveOrder : LIVE_ORDER).filter((k) => on[k]);
    }
    const userIr = (v) => (v && v.ir && buffers.has(v.ir) && S.sources[v.ir] ? v.ir : null);
    const irKey = (v) => (userIr(v) ? `ir:${v.ir}|${clamp(Number(v.pre) || 0, 0, 250).toFixed(0)}` : `${clamp(Number(v.decay) || 1.8, 0.1, 12).toFixed(2)}|${clamp(Number(v.damp), 0, 1).toFixed(2)}|${clamp(Number(v.pre) || 0, 0, 250).toFixed(0)}`);
    /** What a running preview cannot change in place: a different set or order of nodes, another impulse response. */
    const liveSig = (c) => `${liveChain(c).join(",")}|${bandSig(c)}|${verbOn(c) ? irKey(c.verb) : ""}|${stereoOn(c) ? `${c.stereo.karaoke ? "k" : "w"}${c.stereo.bass ? "b" : ""}` : ""}|${hasEnv(c) ? "e" : ""}`;
    /** Dry and wet levels for a mix of 0..1: the dry signal stays at full level up to 50 %, then gives way. */
    const mixGains = (m) => { m = clamp(Number(m) || 0, 0, 1); return m <= 0.5 ? [1, 2 * m] : [2 * (1 - m), 1]; };
    const setP = (p, v, now) => { if (now == null) p.value = v; else p.setTargetAtTime(v, now, 0.015); };
    function echoStage(actx, input, e) {
      const out = actx.createGain(), dry = actx.createGain(), wet = actx.createGain();
      const dl = actx.createDelay(2.5), fb = actx.createGain(), lp = actx.createBiquadFilter();
      lp.type = "lowpass"; lp.Q.value = 0;
      input.connect(dry); dry.connect(out);
      input.connect(dl); dl.connect(wet); wet.connect(out);
      dl.connect(lp); lp.connect(fb); fb.connect(dl); // each repeat is fed back through the tone filter
      const n = { out, dry, wet, dl, fb, lp };
      setEcho(n, e);
      return n;
    }
    function setEcho(n, e, now) {
      const [d, w] = mixGains(e.mix);
      setP(n.dry.gain, d, now); setP(n.wet.gain, w, now);
      setP(n.dl.delayTime, clamp(Number(e.time) || 0.3, 0.02, 2), now);
      setP(n.fb.gain, clamp(Number(e.fb) || 0, 0, 0.9), now);
      setP(n.lp.frequency, clamp(Number(e.tone) || 6000, 500, Math.min(20000, SR * 0.49)), now);
    }
    const irCache = new Map();
    function irBuffer(sr, v) {
      const key = `${sr}|${irKey(v)}`;
      let b = irCache.get(key);
      if (!b) {
        const [L, R] = userIr(v) ? userIrChans(buffers.get(v.ir), sr, v.pre) : DSP.reverbIR(sr, v);
        b = new AudioBuffer({ length: L.length, numberOfChannels: 2, sampleRate: sr });
        b.copyToChannel(L, 0); b.copyToChannel(R, 1);
        irCache.set(key, b);
        while (irCache.size > 8) irCache.delete(irCache.keys().next().value);
      }
      return b;
    }
    /** A room recorded by the user (an impulse response file): resampled to the context rate (linear), at most 2 channels,
     *  a pre-delay in front, and scaled to the same energy as the generated rooms so the mix slider means the same. */
    function userIrChans(buf, sr, preMs) {
      const n0 = buf.length, ratio = buf.sampleRate / sr, n = Math.max(1, Math.floor(n0 / ratio));
      const pre = Math.round((clamp(Number(preMs) || 0, 0, 250) / 1000) * sr);
      const out = [];
      for (let ch = 0; ch < 2; ch++) {
        const src = buf.getChannelData(Math.min(ch, buf.numberOfChannels - 1));
        const h = new Float32Array(pre + n);
        let e = 0;
        for (let i = 0; i < n; i++) {
          const x = i * ratio, k = Math.floor(x), f = x - k;
          let v = (src[k] || 0) * (1 - f) + (src[k + 1] || 0) * f;
          if (!Number.isFinite(v)) v = 0;
          h[pre + i] = v; e += v * v;
        }
        out.push({ h, e });
      }
      const e = (out[0].e + out[1].e) / 2;
      const k = e > 1e-12 ? Math.sqrt(0.5 / e) : 0;
      return out.map(({ h }) => { for (let i = 0; i < h.length; i++) h[i] *= k; return h; });
    }
    function verbStage(actx, input, v) {
      const out = actx.createGain(), dry = actx.createGain(), wet = actx.createGain(), conv = actx.createConvolver();
      conv.normalize = false;
      conv.buffer = irBuffer(actx.sampleRate, v);
      input.connect(dry); dry.connect(out);
      input.connect(conv); conv.connect(wet); wet.connect(out);
      const n = { out, dry, wet, conv };
      setVerb(n, v);
      return n;
    }
    function setVerb(n, v, now) { const [d, w] = mixGains(v.mix); setP(n.dry.gain, d, now); setP(n.wet.gain, w, now); }
    /** Stereo: width by mid/side (0 % mono, 100 % as is, 200 % twice the side), or the centre removed (karaoke):
     *  both channels get (L − R)/√2, and with "keep the bass" the mid below 150 Hz is added back. */
    function stereoMatrix(st) {
      if (st.karaoke) { const k = Math.SQRT1_2; return [k, -k, k, -k]; }
      const w = clamp(Number(st.width == null ? 100 : st.width), 0, 200) / 100;
      const a = (1 + w) / 2, b = (1 - w) / 2;
      return [a, b, b, a];
    }
    function stereoStage(actx, input, st) {
      const up = actx.createGain();
      up.channelCount = 2; up.channelCountMode = "explicit"; up.channelInterpretation = "speakers"; // mono sources: L = R
      input.connect(up);
      const sp = actx.createChannelSplitter(2), mg = actx.createChannelMerger(2);
      up.connect(sp);
      const g = [0, 1, 2, 3].map(() => actx.createGain());
      sp.connect(g[0], 0); sp.connect(g[1], 1); sp.connect(g[2], 0); sp.connect(g[3], 1);
      g[0].connect(mg, 0, 0); g[1].connect(mg, 0, 0); g[2].connect(mg, 0, 1); g[3].connect(mg, 0, 1);
      if (st.karaoke && st.bass) {
        const m = actx.createGain();
        m.channelCount = 1; m.channelCountMode = "explicit"; m.channelInterpretation = "speakers"; // (L + R) / 2
        up.connect(m);
        let t = m;
        for (let i = 0; i < 2; i++) { const lp = actx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 150; lp.Q.value = -3.01; t.connect(lp); t = lp; }
        t.connect(mg, 0, 0); t.connect(mg, 0, 1);
      }
      const n = { out: mg, g };
      setStereo(n, st);
      return n;
    }
    function setStereo(n, st, now) { stereoMatrix(st).forEach((v, i) => setP(n.g[i].gain, v, now)); }
    /** Track compressor (Web Audio's): settings onto a DynamicsCompressorNode. */
    function setComp(node, cp, now) {
      const set = (p, v) => (now == null ? (p.value = v) : p.setTargetAtTime(v, now, 0.02));
      set(node.threshold, clamp(cp.thr, -60, 0)); set(node.ratio, clamp(cp.ratio, 1, 20)); set(node.knee, clamp(cp.knee == null ? 6 : cp.knee, 0, 40));
      set(node.attack, clamp(cp.attack / 1000, 0.0005, 1)); set(node.release, clamp(cp.release / 1000, 0.01, 1));
    }
    const compOn = (t) => !!(t.comp && t.comp.on);
    /* ---- the track bus: clips → track EQ → compressor → track echo → track reverb → volume line → ducking → fader → pan */
    const trackBands = (t) => (t.eqOn === false || !t.eq || !Array.isArray(t.eq.bands) ? [] : t.eq.bands.filter(bandActive));
    const tEchoOn = (t) => !!(t.echo && t.echo.on && t.echo.mix > 0);
    const tVerbOn = (t) => !!(t.verb && t.verb.on && t.verb.mix > 0);
    /** What a running preview cannot change in place on a track. */
    const trackSig = (t) => `${trackBands(t).map((b) => b.t).join(",")}|${compOn(t) ? "c" : ""}|${tEchoOn(t) ? "e" : ""}|${tVerbOn(t) ? irKey(t.verb) : ""}`;
    const tEnvPts = (t) => (Array.isArray(t.env) && t.env.length ? t.env.slice().sort((a, b) => a.t - b.t) : []);
    function tEnvDbAt(t, x, pts) {
      pts = pts || tEnvPts(t);
      if (!pts.length) return 0;
      if (x <= pts[0].t) return pts[0].db;
      for (let i = 1; i < pts.length; i++) if (x <= pts[i].t) { const a = pts[i - 1], b = pts[i]; return a.db + (b.db - a.db) * ((x - a.t) / (b.t - a.t || 1)); }
      return pts[pts.length - 1].db;
    }
    /** The track volume line on a gain param: even in dB between points (exponential ramps), as on clips. */
    function scheduleTrackEnv(param, t, fromPos, baseT) {
      const pts = tEnvPts(t);
      param.cancelScheduledValues(0);
      param.setValueAtTime(dbToLin(tEnvDbAt(t, fromPos, pts)), baseT);
      for (const p of pts) if (p.t > fromPos + 1e-6) { try { param.exponentialRampToValueAtTime(Math.max(1e-4, dbToLin(p.db)), baseT + (p.t - fromPos)); } catch { /* past */ } }
    }
    /** Put the track line at timeline time x to `db`: move a point within `near` seconds, or add one. */
    function setTrackEnvAt(t, x, db, near = 0.005) {
      db = clamp(Math.round(db * 10) / 10, ENV_MIN, ENV_MAX);
      x = Math.max(0, x);
      if (!Array.isArray(t.env)) t.env = [];
      const hit = t.env.find((p) => Math.abs(p.t - x) <= near);
      if (hit) { hit.db = db; return hit; }
      const p = { t: x, db };
      t.env.push(p);
      return p;
    }

    /* ---- live ducking: a track set to "duck under the other tracks" is turned down wherever another audible track plays.
     *      Where they play is read from the clips themselves (peaks × clip gain, fades and volume line), so it follows every
     *      edit: clips added, moved or trimmed later are ducked too. The plan is a list of [time, dB] points per track. */
    const DUCK_FRAME = 0.02;
    const actCache = new Map();
    function clipActivity(c, thr) {
      const pk = peaksOf.get(c.src);
      if (!pk) return [];
      const key = `${c.src}|${c.srcIn}|${c.srcDur}|${c.speed}|${c.reverse ? 1 : 0}|${c.gainDb}|${c.norm}|${c.fadeIn}|${c.fadeOut}|${c.fadeInShape}|${c.fadeOutShape}|${JSON.stringify(c.env || [])}|${thr}|${SR}`;
      let spans = actCache.get(key);
      if (spans) return spans;
      spans = [];
      const dur = clipDur(c), lim = dbToLin(thr), g = dbToLin(c.gainDb) * (c.norm || 1), pts = envPts(c), o = [0, 0];
      let on = -1;
      for (let tau = 0; tau < dur; tau += DUCK_FRAME) {
        const t1 = Math.min(dur, tau + DUCK_FRAME);
        const s0 = srcAtTau(c, c.reverse ? t1 : tau), s1 = srcAtTau(c, c.reverse ? tau : t1);
        peakRange(pk, s0 * SR, Math.max(s0 * SR + 1, s1 * SR), o);
        const tm = (tau + t1) / 2;
        const lvl = Math.max(-o[0], o[1]) * g * clipEnv(c, tm) * (pts.length ? dbToLin(envDbAt(c, tm, pts)) : 1);
        if (lvl > lim) { if (on < 0) on = tau; }
        else if (on >= 0) { spans.push([on, tau]); on = -1; }
      }
      if (on >= 0) spans.push([on, dur]);
      actCache.set(key, spans);
      if (actCache.size > 400) actCache.delete(actCache.keys().next().value);
      return spans;
    }
    /** Map track id → ducking points [[t, dB], …] (only tracks that duck and have something to duck under). */
    function duckPlan() {
      const plan = new Map();
      const targets = S.tracks.filter((t) => t.duck && t.duck.live && t.clips.length);
      if (!targets.length) return plan;
      refreshXf();
      const anySolo = S.tracks.some((t) => t.solo);
      const keys = S.tracks.filter((t) => !(t.duck && t.duck.live) && t.clips.length && trackLevel(t, anySolo) > 0);
      for (const tg of targets) {
        const thr = clamp(Number(tg.duck.thr) || -40, -80, 0), amt = clamp(Number(tg.duck.amt) || 12, 0, 60);
        const raw = [];
        for (const k of keys) for (const c of k.clips) if (buffers.has(c.src)) for (const [a, b] of clipActivity(c, thr)) raw.push([c.start + a, c.start + b]);
        raw.sort((x, y) => x[0] - y[0]);
        const spans = [];
        for (const [x, y] of raw) {
          const l = spans[spans.length - 1];
          if (l && x - l[1] < DUCK_ATT + DUCK_REL + 0.1) l[1] = Math.max(l[1], y); else spans.push([x, y]);
        }
        const kept = spans.filter(([x, y]) => y - x >= 0.08);
        if (!kept.length) continue;
        const pts = [];
        for (const [x, y] of kept) pts.push([Math.max(0, x - DUCK_ATT), 0], [x, -amt], [y, -amt], [y + DUCK_REL, 0]);
        plan.set(tg.id, pts);
      }
      return plan;
    }
    const duckLinAt = (pts, x) => {
      if (!pts || !pts.length || x <= pts[0][0]) return 1;
      for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [ta, da] = pts[i - 1], [tb, db] = pts[i]; const a = dbToLin(da), b = dbToLin(db); return a + (b - a) * ((x - ta) / (tb - ta || 1)); }
      return 1;
    };
    function scheduleDuck(param, pts, fromPos, baseT) {
      param.cancelScheduledValues(0);
      param.setValueAtTime(duckLinAt(pts, fromPos), baseT);
      if (!pts) return;
      for (const [x, d] of pts) if (x > fromPos + 1e-6) { try { param.linearRampToValueAtTime(dbToLin(d), baseT + (x - fromPos)); } catch { /* past */ } }
    }

    function buildGraph(actx, dest, o) {
      const g = { clipNodes: new Map(), trackNodes: new Map(), srcs: [], from: o.from, to: o.to, base: o.base };
      const anySolo = S.tracks.some((t) => t.solo);
      const offline = actx instanceof OfflineAudioContext;
      const floorT = offline ? 0 : actx.currentTime;
      refreshXf();
      const ducks = duckPlan();
      const st2 = (n) => { n.channelCount = 2; n.channelCountMode = "explicit"; n.channelInterpretation = "speakers"; return n; };
      for (const t of S.tracks) {
        if (o.only && t.id !== o.only) continue;
        const lvl = o.only ? dbToLin(t.vol) : trackLevel(t, anySolo);
        if (o.skipSilent && lvl === 0) continue;
        // Balance, not a summing panner: centre is unity and panning only turns the far side down.
        const gain = st2(actx.createGain()), split = actx.createChannelSplitter(2), merge = actx.createChannelMerger(2);
        const gL = actx.createGain(), gR = actx.createGain();
        gain.gain.value = lvl; // mono clips play as L = R at full level
        const [pl, pr] = panGains(t.pan);
        gL.gain.value = pl; gR.gain.value = pr;
        gain.connect(split); split.connect(gL, 0); split.connect(gR, 1);
        gL.connect(merge, 0, 0); gR.connect(merge, 0, 1); merge.connect(dest);
        const input = st2(actx.createGain());
        let tail = input, comp = null, makeup = null;
        const teq = [], tfx = {};
        for (const b of trackBands(t)) { const n = actx.createBiquadFilter(); n.type = b.t; setBand(n, b); tail.connect(n); tail = n; teq.push(n); }
        if (compOn(t)) {
          comp = actx.createDynamicsCompressor();
          setComp(comp, t.comp);
          makeup = actx.createGain();
          makeup.gain.value = dbToLin(clamp(t.comp.makeup || 0, -12, 24));
          tail.connect(comp); comp.connect(makeup); tail = makeup;
        }
        if (tEchoOn(t)) { tfx.echo = echoStage(actx, tail, t.echo); tail = tfx.echo.out; }
        if (tVerbOn(t)) { tfx.verb = verbStage(actx, tail, t.verb); tail = tfx.verb.out; }
        const auto = actx.createGain(), duck = actx.createGain();
        tail.connect(auto); auto.connect(duck); duck.connect(gain);
        scheduleTrackEnv(auto.gain, t, o.from, o.base);
        const dp = ducks.get(t.id) || null;
        scheduleDuck(duck.gain, dp, o.from, o.base);
        let anL = null, anR = null;
        if (!offline && o.meters) {
          const ms = actx.createChannelSplitter(2);
          anL = actx.createAnalyser(); anR = actx.createAnalyser();
          anL.fftSize = 1024; anR.fftSize = 1024;
          merge.connect(ms); ms.connect(anL, 0); ms.connect(anR, 1);
        }
        g.trackNodes.set(t.id, { gain, gL, gR, split, merge, input, comp, makeup, teq, tfx, auto, duck, anL, anR, sig: trackSig(t), duckSig: JSON.stringify(dp) });
        const lead = comp ? compLatency : 0;
        for (const c of t.clips) {
          if (clipEnd(c) <= o.from || c.start >= o.to) continue;
          const n = buildClip(actx, input, c, { ...o, lead, floor: floorT });
          if (n) { g.clipNodes.set(c.id, n); g.srcs.push(n.src); }
        }
      }
      return g;
    }
    function killGraph(g) {
      for (const s of g.srcs) { try { s.stop(); } catch { /* not started */ } try { s.disconnect(); } catch { /* gone */ } }
      for (const tn of g.trackNodes.values()) { try { tn.gain.disconnect(); tn.merge.disconnect(); tn.input.disconnect(); tn.duck.disconnect(); } catch { /* gone */ } }
    }
    /** How late a DynamicsCompressorNode's output is (its look-ahead), measured once: compressed tracks start that much earlier. */
    let compLatency = 0.006;
    (async () => {
      try {
        const oc = new OfflineAudioContext(1, 2048, 48000);
        const b = new AudioBuffer({ length: 64, numberOfChannels: 1, sampleRate: 48000 });
        b.getChannelData(0)[0] = 0.5;
        const s = oc.createBufferSource(); s.buffer = b;
        const cp = oc.createDynamicsCompressor(); cp.threshold.value = 0; cp.ratio.value = 1;
        s.connect(cp); cp.connect(oc.destination); s.start(0);
        const out = (await oc.startRendering()).getChannelData(0);
        let bi = 0;
        for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[bi])) bi = i;
        if (Math.abs(out[bi]) > 0.01) compLatency = bi / 48000;
      } catch { /* keep the default */ }
    })();

    /* ---------------------------------------------------------- playback */
    let playing = false;
    let starting = false;
    let iters = [];
    let playMode = { kind: "all", a: 0, b: 0 };
    let playStart = 0;
    let grain = null;
    const loopRegion = () => (rangeOk() ? { a: sel.range.a, b: sel.range.b } : { a: 0, b: Math.max(0.05, projectDur()) });
    function getPos() {
      if (!playing || !ac) return playPos;
      const now = ac.currentTime;
      if (shuttle) {
        const e = Math.max(0, now - shuttle.base) * Math.abs(shuttle.rate);
        return shuttle.rate > 0 ? Math.min(shuttle.b, shuttle.a + e) : Math.max(shuttle.a, shuttle.b - e);
      }
      const it = iters[0];
      if (!it) return playPos;
      return clamp(it.from + Math.max(0, now - it.base), it.from, it.to);
    }
    function mkIter(from, to, base) {
      const g = buildGraph(ac, masterGain, { from, to, base, stale: true, meters: true });
      return { g, from, to, base, end: base + (to - from) };
    }
    async function play(mode) {
      if (!hasClips()) { toast("Open or add some audio first."); return; }
      stopGrain();
      try { ensureAudio(); if (ac.state !== "running") await ac.resume(); } catch { toast("The browser would not start audio. Click the page and try again."); return; }
      if (playing) stopNodes();
      const total = projectDur();
      let from = playPos, to = total;
      playMode = { kind: "all", a: 0, b: 0 };
      if (mode === "selection" && rangeOk()) { from = sel.range.a; to = sel.range.b; playMode = { kind: "sel", a: from, b: to }; }
      else if (view.loop) {
        const r = loopRegion();
        playMode = { kind: "loop", a: r.a, b: r.b };
        from = playPos >= r.a && playPos < r.b - 0.01 ? playPos : r.a; to = r.b;
      } else if (from >= total - 0.01) from = 0;
      if (to - from < 0.005) return;
      if (anyUnready(from, to)) {
        if (starting) return;
        starting = true;
        try { await ensureStretched(from, to); } finally { starting = false; }
        if (!alive || playing) return;
      }
      playStart = from;
      iters = [mkIter(from, to, ac.currentTime + 0.05)];
      playing = true;
      refreshTransport();
      kick();
      startMetro();
    }
    function stopNodes() { for (const it of iters) killGraph(it.g); iters = []; killShuttle(); }

    /* ---- J / K / L shuttle: the mix of the next (or previous) 20 s is rendered, reversed for J, and played at 1×, 2× or 4× like a tape. */
    let shuttle = null, shuttleToken = 0, kHeld = false;
    function killShuttle() {
      shuttleToken++;
      if (shuttle) { try { shuttle.src.onended = null; shuttle.src.stop(); shuttle.src.disconnect(); } catch { /* done */ } shuttle = null; }
    }
    async function startShuttle(rate) {
      if (!hasClips()) { toast("Open or add some audio first."); return; }
      try { ensureAudio(); if (ac.state !== "running") await ac.resume(); } catch { toast("The browser would not start audio. Click the page and try again."); return; }
      const pos = getPos(), total = projectDur();
      if (playing) { stopNodes(); playing = false; } else killShuttle();
      playPos = pos;
      const token = shuttleToken;
      const span = 20;
      const a = rate > 0 ? pos : Math.max(0, pos - span), b = rate > 0 ? Math.min(total, pos + span) : pos;
      if (b - a < 0.02) { toast(rate > 0 ? "That is the end of the project." : "That is the start of the project."); refreshTransport(); markDirty(); return; }
      let buf;
      try {
        await ensureStretched(a, b);
        buf = await renderMix({ from: a, to: b, channels: 2, sr: SR, master: false });
      } catch { return; }
      if (!alive || token !== shuttleToken || playing) return;
      if (rate < 0) {
        const r = new AudioBuffer({ length: buf.length, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
        for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c).slice(); d.reverse(); r.copyToChannel(d, c); }
        buf = r;
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.abs(rate);
      src.connect(masterGain);
      const base = ac.currentTime + 0.03;
      src.start(base);
      shuttle = { rate, src, a, b, base };
      src.onended = () => {
        if (!shuttle || shuttle.src !== src) return;
        const edge = rate > 0 ? b : a;
        playPos = edge; shuttle = null; playing = false;
        if ((rate > 0 && edge < total - 0.01) || (rate < 0 && edge > 0.01)) { playing = false; startShuttle(rate); }
        else { refreshTransport(); markDirty(); }
      };
      playing = true;
      refreshTransport();
      announce(`${rate < 0 ? "Reverse" : "Forward"} ${Math.abs(rate)}×`);
      kick();
    }
    function shuttleKey(dir) {
      const cur = shuttle ? shuttle.rate : playing ? 1 : 0;
      if (kHeld) { seek(Math.max(0, getPos() + dir / 30), { audition: true }); ensureVisible(playPos); return; }
      let next;
      if (dir > 0) next = cur <= 0 ? 1 : Math.min(4, cur * 2);
      else next = cur >= 0 ? -1 : Math.max(-4, cur * 2);
      if (next === 1 && !shuttle) { if (!playing) play(); return; }
      if (next === 1) { const p = getPos(); stopNodes(); playing = false; playPos = p; play(); return; }
      startShuttle(next);
    }
    function pause() {
      if (!playing) return;
      playPos = getPos();
      stopNodes();
      playing = false;
      refreshTransport();
      markDirty();
    }
    function stop() {
      const wasPlaying = playing;
      if (playing) { stopNodes(); playing = false; }
      stopGrain();
      playPos = wasPlaying ? playStart : 0;
      if (!wasPlaying) playPos = 0;
      ensureVisible(playPos);
      refreshTransport();
      markDirty();
    }
    function seek(t, opts = {}) {
      t = Math.max(0, t);
      if (playing) {
        stopNodes();
        playPos = t;
        const to = playMode.kind === "all" ? projectDur() : playMode.b;
        const from = playMode.kind !== "all" && (t < playMode.a || t >= playMode.b) ? playMode.a : t;
        if (to - from > 0.005) { iters = [mkIter(from, to, ac.currentTime + 0.03)]; } else { playing = false; }
        refreshTransport();
      } else {
        playPos = t;
        if (opts.audition) grainAt(t);
      }
      markDirty();
    }
    let restartQueued = false;
    function restartSoon() {
      if (restartQueued || !playing) return;
      restartQueued = true;
      setTimeout(() => {
        restartQueued = false;
        if (!playing || !alive) return;
        const pos = getPos();
        stopNodes();
        const to = playMode.kind === "all" ? projectDur() : playMode.b;
        const from = playMode.kind === "all" ? Math.min(pos, to) : clamp(pos, playMode.a, playMode.b);
        if (to - from > 0.005) iters = [mkIter(from, to, ac.currentTime + 0.03)];
        else { playing = false; playPos = pos; refreshTransport(); }
      }, 30);
    }
    function stopGrain() { if (grain) { killGraph(grain); grain = null; } }
    let lastGrainAt = 0;
    function grainAt(t) {
      if (!ac || ac.state !== "running" || !hasClips()) return;
      const now = performance.now();
      if (now - lastGrainAt < 90) return;
      lastGrainAt = now;
      stopGrain();
      grain = buildGraph(ac, masterGain, { from: t, to: t + 0.14, base: ac.currentTime + 0.005, stale: true });
    }
    /** Push parameter changes (volume, pan, mute, solo, gain, fades, EQ) into the running preview. */
    let limSig = "";
    function applyLive() {
      if (ac) { const ls = JSON.stringify(S.limiter || {}); if (ls !== limSig) { limSig = ls; wireLimiter(); } }
      if (!playing || !ac) { if (ac && masterGain) masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), ac.currentTime, 0.01); return; }
      const now = ac.currentTime;
      masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), now, 0.01);
      const anySolo = S.tracks.some((t) => t.solo);
      refreshXf();
      const ducks = duckPlan();
      for (const it of iters) {
        const pos = it.from + Math.max(0, now - it.base);
        for (const t of S.tracks) {
          const tn = it.g.trackNodes.get(t.id);
          if (!tn) { restartSoon(); return; }
          tn.gain.gain.setTargetAtTime(trackLevel(t, anySolo), now, 0.012);
          if (tn.sig !== trackSig(t)) { restartSoon(); return; }
          trackBands(t).forEach((b, i) => setBand(tn.teq[i], b, now));
          if (tn.tfx.echo) setEcho(tn.tfx.echo, t.echo, now);
          if (tn.tfx.verb) setVerb(tn.tfx.verb, t.verb, now);
          scheduleTrackEnv(tn.auto.gain, t, Math.max(pos, it.from), now + 0.004);
          const dp = ducks.get(t.id) || null, ds = JSON.stringify(dp);
          if (ds !== tn.duckSig) { tn.duckSig = ds; scheduleDuck(tn.duck.gain, dp, Math.max(pos, it.from), now + 0.004); }
          if (tn.comp) { setComp(tn.comp, t.comp, now); tn.makeup.gain.setTargetAtTime(dbToLin(clamp(t.comp.makeup || 0, -12, 24)), now, 0.02); }
          const [pl, pr] = panGains(t.pan);
          tn.gL.gain.setTargetAtTime(pl, now, 0.012); tn.gR.gain.setTargetAtTime(pr, now, 0.012);
          for (const c of t.clips) {
            const n = it.g.clipNodes.get(c.id);
            const active = clipEnd(c) > pos && c.start < it.to;
            if (!n) { if (active) { restartSoon(); return; } continue; }
            if (n.sig !== liveSig(c)) { restartSoon(); return; }
            const fk = fxKey(c);
            if (n.fk !== fk && (!fk || fxCache.has(fk))) { restartSoon(); return; }
            activeBands(c).forEach((b, i) => setBand(n.eq[i], b, now));
            if (n.live.echo) setEcho(n.live.echo, c.echo, now);
            if (n.live.verb) setVerb(n.live.verb, c.verb, now);
            if (n.live.stereo) setStereo(n.live.stereo, c.stereo, now);
            scheduleGain(n.gn.gain, c, Math.max(pos, it.from), now + 0.004);
            if (n.en) scheduleEnv(n.en.gain, c, Math.max(pos, it.from), now + 0.004);
          }
        }
      }
    }

    /* ---------------------------------------------------------- view geometry and drawing */
    const phoneMQ = window.matchMedia("(max-width: 760px)");
    const coarseMQ = window.matchMedia("(pointer: coarse)");
    const geom = () => (phoneMQ.matches ? { head: 116, ruler: 32, track: 100 } : { head: 184, ruler: 30, track: 104 });
    /** Fade handles sit on the label strip with a mouse; with a finger they move to the lower edge (so they never cover the
     *  clip name) and disappear on clips too narrow to hold two 44 px targets. */
    const fadeHandleY = (coarse) => (coarse ? geom().track - 4 - 18 : 4 + 17);
    const fadeHandlesFit = (w, coarse) => (coarse ? w >= 110 : w >= 24);
    /** The clip gain handle: a pill at the top middle of a selected clip's waveform, dragged up or down. */
    const gainPill = (x0, x1, coarse) => ({ x: (x0 + x1) / 2, y: 4 + 17 + (coarse ? 16 : 10), w: coarse ? 64 : 52, h: coarse ? 26 : 16 });
    const gainFits = (w, coarse) => w >= (coarse ? 150 : 90);
    let laneW = 600;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    const xOf = (t) => (t - view.t0) * view.pps;
    const tOf = (x) => view.t0 + x / view.pps;
    const viewDur = () => laneW / view.pps;
    const MIN_PPS = 0.08, MAX_PPS = 6000; // 0.08 px/s: a 3½-hour recording still fits on one screen

    const COL = { track: [] };
    const TOKENS = ["--bg-surface", "--bg-sunken", "--bg-elevated", "--bg-canvas", "--border-subtle", "--border-strong", "--text-primary", "--text-secondary", "--text-tertiary", "--accent-primary", "--accent-text", "--danger", "--success", "--warning", "--selection"];
    function readColors() {
      const cs = getComputedStyle(root);
      for (const k of TOKENS) COL[k] = cs.getPropertyValue(k).trim() || "#888";
      COL.track = TRACK_COLORS.map((k) => cs.getPropertyValue(k).trim() || COL["--accent-primary"]);
    }

    let dirty = true;
    let rafId = 0;
    let zoomAnim = null;
    function markDirty() { dirty = true; kick(); }
    function kick() { if (!rafId && alive) rafId = requestAnimationFrame(frame); }

    const NICE_STEPS = [[0.001, 5], [0.002, 4], [0.005, 5], [0.01, 5], [0.02, 4], [0.05, 5], [0.1, 5], [0.2, 4], [0.5, 5], [1, 5], [2, 4], [5, 5], [10, 5], [15, 3], [30, 6], [60, 6], [120, 4], [300, 5], [600, 5], [1800, 6], [3600, 6]];
    function tickStep() {
      for (const [s, m] of NICE_STEPS) if (s * view.pps >= 84) return { step: s, minor: m };
      return { step: 3600, minor: 6 };
    }

    function drawRuler() {
      const { ruler } = geom();
      const g = rulerCtx;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = COL["--bg-surface"];
      g.fillRect(0, 0, laneW, ruler);
      const { step, minor } = tickStep();
      const t0 = view.t0, t1 = view.t0 + viewDur();
      const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
      g.font = "11px " + getComputedStyle(root).getPropertyValue("--font-mono");
      g.textBaseline = "middle";
      const sub = step / minor;
      g.strokeStyle = COL["--border-strong"];
      g.lineWidth = 1;
      g.beginPath();
      for (let k = Math.floor(t0 / sub); k * sub <= t1 + sub; k++) {
        const t = k * sub;
        const x = Math.round(xOf(t)) + 0.5;
        const major = k % minor === 0;
        g.moveTo(x, ruler - (major ? 12 : 5));
        g.lineTo(x, ruler);
      }
      g.stroke();
      g.fillStyle = COL["--text-tertiary"];
      for (let k = Math.floor(t0 / step); k * step <= t1 + step; k++) {
        const t = k * step;
        const x = xOf(t);
        if (x < -60 || x > laneW + 4) continue;
        g.fillText(fmtTime(t, dec), Math.round(x) + 4, 10);
      }
      // bars of the beat grid
      if (gridOn() && (240 / S.tempo.bpm) * view.pps >= 18) {
        const wide = (240 / S.tempo.bpm) * view.pps >= 34;
        g.fillStyle = COL["--accent-text"];
        for (const [t, bar, n] of beatsIn(t0, t1)) {
          if (!bar) continue;
          const x = Math.round(xOf(t)) + 0.5;
          g.fillRect(x - 0.5, ruler - 9, 1.5, 9);
          if (wide) g.fillText(String(n), x + 3, ruler - 6);
        }
      }
      // loop / selection band
      if (rangeOk()) {
        const a = xOf(sel.range.a), b = xOf(sel.range.b);
        g.globalAlpha = view.loop ? 0.55 : 0.32;
        g.fillStyle = COL["--accent-primary"];
        g.fillRect(a, ruler - 7, Math.max(2, b - a), 7);
        g.globalAlpha = 1;
      }
      // markers
      for (const m of S.markers) {
        const x = xOf(m.t);
        if (m.end != null) {
          const xe = xOf(m.end);
          if (xe >= 0 && x <= laneW) {
            g.fillStyle = sel.marker === m.id ? COL["--accent-primary"] : COL["--warning"];
            g.globalAlpha = 0.22; g.fillRect(x, 0, xe - x, ruler - 8); g.globalAlpha = 0.8; g.fillRect(xe - 0.5, 0, 1.5, ruler); g.globalAlpha = 1;
          }
        }
        if (x < -80 || x > laneW + 8) continue;
        const on = sel.marker === m.id;
        g.fillStyle = on ? COL["--accent-primary"] : COL["--warning"];
        g.beginPath();
        g.moveTo(x, 0); g.lineTo(x + 9, 0); g.lineTo(x + 9, 6); g.lineTo(x, 12); g.closePath();
        g.fill();
        g.fillRect(x - 0.5, 0, 1.5, ruler);
        if (m.label) {
          const tw = Math.min(g.measureText(m.label).width, 120), lx = x + 12;
          g.fillStyle = COL["--bg-surface"];
          g.fillRect(lx - 3, 1, tw + 8, ruler - 14);
          g.fillStyle = on ? COL["--accent-text"] : COL["--text-primary"];
          g.fillText(m.label, lx + 1, 7, 120);
        }
      }
      g.fillStyle = COL["--border-subtle"];
      g.fillRect(0, ruler - 1, laneW, 1);
    }

    const tmpPk = [0, 0];
    /* ---- spectrogram view: computed once per (cleaned) source in the DSP worker, kept as 2048-column image tiles */
    const specOf = new WeakMap();
    const SPEC_STOPS = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
    function specFor(buf) {
      let s = specOf.get(buf);
      if (s) return s.tiles ? s : null;
      s = { tiles: null };
      specOf.set(buf, s);
      const job = runDsp("spectrogram", () => { const out = []; for (let ch = 0; ch < buf.numberOfChannels; ch++) out.push(buf.getChannelData(ch).slice()); return out; }, buf.sampleRate, { N: 1024, hop: 512, rows: 96 });
      job.promise.then((r) => {
        const TW = 2048, tiles = [];
        const lut = new Uint8ClampedArray(256 * 3);
        for (let v = 0; v < 256; v++) {
          const p = (v / 255) * (SPEC_STOPS.length - 1), i = Math.min(SPEC_STOPS.length - 2, Math.floor(p)), f = p - i;
          for (let k = 0; k < 3; k++) lut[v * 3 + k] = SPEC_STOPS[i][k] + (SPEC_STOPS[i + 1][k] - SPEC_STOPS[i][k]) * f;
        }
        for (let c0 = 0; c0 < r.cols; c0 += TW) {
          const w = Math.min(TW, r.cols - c0);
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = r.rows;
          const cx = cv.getContext("2d"), img = cx.createImageData(w, r.rows);
          for (let x = 0; x < w; x++) for (let y = 0; y < r.rows; y++) {
            const v = r.data[(c0 + x) * r.rows + (r.rows - 1 - y)], o = (y * w + x) * 4;
            img.data[o] = lut[v * 3]; img.data[o + 1] = lut[v * 3 + 1]; img.data[o + 2] = lut[v * 3 + 2]; img.data[o + 3] = 255;
          }
          cx.putImageData(img, 0, 0);
          tiles.push({ cv, c0, w });
        }
        s.cols = r.cols; s.rows = r.rows; s.hop = r.hop; s.sr = r.sr; s.tiles = tiles;
        if (alive) markDirty();
      }, () => { specOf.delete(buf); });
      return null;
    }
    function drawSpec(g, c, sp, off0, x0, yT, yB) {
      const k = sp.hop / sp.sr; // seconds per column
      const sEnd = c.srcIn + c.srcDur;
      // timeline x of a column edge
      const xAt = (col) => x0 + ((c.reverse ? sEnd - (col * k + off0) : col * k + off0 - c.srcIn) / c.speed) * view.pps;
      g.imageSmoothingEnabled = true;
      for (const t of sp.tiles) {
        const xa = xAt(t.c0), xb = xAt(t.c0 + t.w);
        const l = Math.min(xa, xb), r = Math.max(xa, xb);
        if (r < -2 || l > laneW + 2) continue;
        if (!c.reverse) g.drawImage(t.cv, 0, 0, t.w, sp.rows, xa, yT, xb - xa, yB - yT);
        else { g.save(); g.translate(xa, 0); g.scale(-1, 1); g.drawImage(t.cv, 0, 0, t.w, sp.rows, 0, yT, xa - xb, yB - yT); g.restore(); }
      }
    }
    function drawClip(g, c, ti, H, selected, dim) {
      const x0 = xOf(c.start), x1 = xOf(clipEnd(c));
      if (x1 < -2 || x0 > laneW + 2) return;
      const col = COL.track[S.tracks[ti].color % COL.track.length];
      const top = 4, bot = H - 4, lab = 17;
      const w = Math.max(1, x1 - x0);
      g.save();
      g.beginPath();
      g.roundRect(x0, top, w, bot - top, 5);
      g.clip();
      g.globalAlpha = selected ? 0.34 : 0.2;
      g.fillStyle = col;
      g.fillRect(x0, top, w, bot - top);
      g.globalAlpha = dim ? 0.35 : 1;
      // waveform (of the cleaned audio once it is ready), or the spectrogram
      const vw = srcView(c, true) || { peaks: peaksOf.get(c.src), off0: 0, buf: buffers.get(c.src) };
      const pk = vw.peaks, off0 = vw.off0 || 0;
      const midY = (top + lab + bot) / 2, hh = (bot - top - lab) / 2 - 2;
      const spec = view.spec && vw.buf ? specFor(vw.buf) : null;
      if (spec) drawSpec(g, c, spec, off0, x0, top + lab, bot);
      else if (pk) {
        const amp = dbToLin(c.gainDb) * (c.norm || 1);
        const dur = clipDur(c);
        const fi = Math.min(c.fadeIn, dur), fo = Math.min(c.fadeOut, dur - fi);
        const step = 1 / dpr;
        const pxA = Math.max(0, Math.floor(x0)), pxB = Math.min(laneW, Math.ceil(x1));
        g.fillStyle = col;
        const sEnd = c.srcIn + c.srcDur, sp = c.speed;
        const ePts = envPts(c), xfc = xfOf(c), shaped = fi > 0 || fo > 0 || !!xfc;
        for (let px = pxA; px < pxB; px += step) {
          const tl0 = Math.max(0, (px - x0) / view.pps), tl1 = Math.min(dur, tl0 + step / view.pps);
          if (tl1 <= tl0) continue;
          let s0, s1;
          if (!c.reverse) { s0 = c.srcIn + tl0 * sp; s1 = c.srcIn + tl1 * sp; }
          else { s0 = sEnd - tl1 * sp; s1 = sEnd - tl0 * sp; }
          s0 -= off0; s1 -= off0;
          peakRange(pk, s0 * SR, Math.max(s0 * SR + 1, s1 * SR), tmpPk);
          const tm = (tl0 + tl1) / 2;
          const k = amp * (shaped ? clipEnv(c, tm) : 1) * (ePts.length ? dbToLin(envDbAt(c, tm, ePts)) : 1);
          const mx = clamp(tmpPk[1] * k, -1, 1), mn = clamp(tmpPk[0] * k, -1, 1);
          const y0 = midY - mx * hh, hgt = Math.max(1 / dpr + 0.4, (mx - mn) * hh);
          g.fillRect(px, y0, step + 0.3, hgt);
        }
      }
      g.globalAlpha = 1;
      // centre line
      g.fillStyle = col; g.globalAlpha = 0.25;
      g.fillRect(x0, midY, w, 1);
      g.globalAlpha = 1;
      // fades
      const dur = clipDur(c);
      // fades: the shaded part is what the fade takes away, the line is its shape
      const fadeShape = (xa, xb, shape, rising) => {
        const n = clamp(Math.ceil(Math.abs(xb - xa) / 3), 2, 200), yT = top + lab, yB = bot;
        const pts = [];
        for (let i = 0; i <= n; i++) { const k = i / n; const x = xa + (xb - xa) * k; pts.push([x, yB - (yB - yT) * fadeCurve(shape, rising ? k : 1 - k)]); }
        g.fillStyle = COL["--bg-surface"]; g.globalAlpha = 0.55;
        g.beginPath(); g.moveTo(xa, yT); g.lineTo(xb, yT); for (let i = n; i >= 0; i--) g.lineTo(pts[i][0], pts[i][1]); g.closePath(); g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = COL["--text-primary"]; g.lineWidth = 1.2;
        g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      };
      if (c.fadeIn > 0) fadeShape(x0, x0 + Math.min(c.fadeIn, dur) * view.pps, c.fadeInShape, true);
      if (c.fadeOut > 0) fadeShape(x1 - Math.min(c.fadeOut, dur) * view.pps, x1, c.fadeOutShape, false);
      const xf = xfOf(c);
      if (xf && xf.in > 0) fadeShape(x0, x0 + xf.in * view.pps, "equal", true);
      if (xf && xf.out > 0) fadeShape(x1 - xf.out * view.pps, x1, "equal", false);
      // volume line: shown when the clip has one, and on every clip with the volume tool
      if ((hasEnv(c) || view.tool === "env") && !S.tracks[ti].showEnv) drawEnv(g, c, x0, top + lab, bot, selected);
      // label strip
      g.fillStyle = col; g.globalAlpha = selected ? 0.9 : 0.55;
      g.fillRect(x0, top, w, lab);
      g.globalAlpha = 1;
      g.fillStyle = COL["--bg-canvas"];
      g.font = "600 11px " + getComputedStyle(root).getPropertyValue("--font-sans");
      g.textBaseline = "middle";
      const fxOn = !c.bypass && c.fx && ((c.fx.lowcut && c.fx.lowcut.on) || (c.fx.nr && c.fx.nr.on) || (c.fx.declick && c.fx.declick.on) || (c.fx.deess && c.fx.deess.on));
      const tags = [c.bypass ? "bypassed" : "", c.reverse ? "rev" : "", hasEnv(c) ? "vol" : "", stereoOn(c) && !c.bypass ? (c.stereo.karaoke ? "karaoke" : `width ${Math.round(c.stereo.width)}%`) : "", echoOn(c) && !c.bypass ? "echo" : "", verbOn(c) && !c.bypass ? "reverb" : "", c.speed !== 1 ? `${+c.speed.toFixed(2)}×${c.keepPitch === false ? " tape" : ""}` : "", c.pitch ? `${c.pitch > 0 ? "+" : ""}${c.pitch} st` : "", fxOn ? "clean" : "", activeBands(c).length ? "EQ" : "", c.gate && c.gate.on && !c.bypass ? "gate" : "", c.norm ? "norm" : "", c.gainDb ? `${c.gainDb > 0 ? "+" : ""}${c.gainDb.toFixed(1)} dB` : ""].filter(Boolean).join(" · ");
      if (w > 28) g.fillText(tags ? `${c.name}  ·  ${tags}` : c.name, Math.max(x0, 0) + 6, top + lab / 2 + 0.5);
      g.restore();
      // border + handles
      g.strokeStyle = selected ? COL["--accent-primary"] : col;
      g.globalAlpha = selected ? 1 : 0.6;
      g.lineWidth = selected ? 2 : 1;
      g.beginPath(); g.roundRect(x0 + 0.5, top + 0.5, w - 1, bot - top - 1, 5); g.stroke();
      g.globalAlpha = 1;
      if ((selected || c.fadeIn > 0 || c.fadeOut > 0) && fadeHandlesFit(w, coarseMQ.matches)) {
        const co = coarseMQ.matches;
        const hy = fadeHandleY(co);
        const r = co ? 8 : 4.5;
        g.fillStyle = COL["--text-primary"];
        g.strokeStyle = COL["--bg-canvas"]; g.lineWidth = 1.5;
        for (const hx of [x0 + c.fadeIn * view.pps, x1 - c.fadeOut * view.pps]) {
          if (hx < -r || hx > laneW + r) continue;
          if (co) { g.save(); g.globalAlpha = 0.5; g.strokeStyle = COL["--text-primary"]; g.beginPath(); g.moveTo(hx, top + lab); g.lineTo(hx, hy); g.stroke(); g.restore(); }
          g.beginPath(); g.arc(hx, hy, r, 0, 6.2832); g.fill(); g.stroke();
        }
      }
      if (selected) {
        g.fillStyle = COL["--accent-primary"];
        const bw = coarseMQ.matches ? 6 : 4;
        g.fillRect(x0 - 0.5, top + 4, bw, bot - top - 8);
        g.fillRect(x1 - bw + 0.5, top + 4, bw, bot - top - 8);
        if (gainFits(w, coarseMQ.matches)) {
          const gp = gainPill(clamp(x0, 0, laneW), clamp(x1, 0, laneW), coarseMQ.matches), gd = c.gainDb || 0, act = gainDrag === c.id;
          g.save();
          g.fillStyle = act ? COL["--accent-primary"] : COL["--bg-elevated"]; g.strokeStyle = COL["--accent-primary"]; g.lineWidth = 1;
          g.beginPath(); g.roundRect(gp.x - gp.w / 2, gp.y - gp.h / 2, gp.w, gp.h, gp.h / 2); g.fill(); g.stroke();
          g.fillStyle = act ? COL["--bg-canvas"] : COL["--text-primary"];
          g.font = `600 ${coarseMQ.matches ? 12 : 10.5}px ` + getComputedStyle(root).getPropertyValue("--font-mono");
          g.textAlign = "center"; g.textBaseline = "middle";
          g.fillText(`${gd > 0 ? "+" : ""}${Math.abs(gd) < 0.05 ? "0" : gd.toFixed(1)} dB`, gp.x, gp.y + 0.5);
          g.restore();
        }
      }
    }

    /** Volume line geometry: dB from ENV_MIN (the bottom of the waveform area) to ENV_MAX (the top). */
    const envY = (db, yT, yB) => yB - ((clamp(db, ENV_MIN, ENV_MAX) - ENV_MIN) / (ENV_MAX - ENV_MIN)) * (yB - yT);
    const envDbOfY = (y, yT, yB) => ENV_MIN + clamp((yB - y) / Math.max(1, yB - yT), 0, 1) * (ENV_MAX - ENV_MIN);
    const envRect = () => { const H = geom().track; return [4 + 17, H - 4]; }; // waveform area under the label strip
    function drawEnv(g, c, x0, yT, yB, selected) {
      const pts = envPts(c), dur = clipDur(c);
      const x1 = x0 + dur * view.pps;
      g.save();
      g.strokeStyle = COL["--warning"]; g.lineWidth = selected ? 2 : 1.5; g.globalAlpha = hasEnv(c) ? 0.95 : 0.5;
      g.beginPath();
      if (!pts.length) { const y = envY(0, yT, yB); g.moveTo(x0, y); g.lineTo(x1, y); }
      else {
        g.moveTo(x0, envY(envDbAt(c, 0, pts), yT, yB));
        for (const p of pts) if (p.tau > 0 && p.tau < dur) g.lineTo(x0 + p.tau * view.pps, envY(p.db, yT, yB));
        g.lineTo(x1, envY(envDbAt(c, dur, pts), yT, yB));
      }
      g.stroke();
      const r = coarseMQ.matches ? 6 : 4;
      g.globalAlpha = 1; g.fillStyle = COL["--warning"]; g.strokeStyle = COL["--bg-canvas"]; g.lineWidth = 1.5;
      for (const p of pts) {
        if (p.tau < -1e-6 || p.tau > dur + 1e-6) continue;
        const x = x0 + p.tau * view.pps;
        if (x < -r || x > laneW + r) continue;
        g.beginPath(); g.arc(x, envY(p.db, yT, yB), envDrag && envDrag.p === p.p ? r + 2 : r, 0, 6.2832); g.fill(); g.stroke();
      }
      if (envDrag && envDrag.id === c.id) {
        const x = x0 + tauAtSrc(c, envDrag.p.s) * view.pps, y = envY(envDrag.p.db, yT, yB);
        const t = `${envDrag.p.db > 0 ? "+" : ""}${envDrag.p.db.toFixed(1)} dB`;
        g.font = "600 11px " + getComputedStyle(root).getPropertyValue("--font-mono");
        const tw = g.measureText(t).width + 10, lx = clamp(x + 10, 2, laneW - tw - 2), ly = clamp(y - 22, yT, yB - 18);
        g.fillStyle = COL["--bg-elevated"]; g.globalAlpha = 0.95; g.fillRect(lx, ly, tw, 18); g.globalAlpha = 1;
        g.fillStyle = COL["--text-primary"]; g.textBaseline = "middle"; g.fillText(t, lx + 5, ly + 9.5);
      }
      g.restore();
    }
    let envDrag = null;
    /** The track volume line across the whole lane (blue, so it never reads as a clip's line). Thin and dashed while hidden
     *  from editing; with "Show and edit" it is full strength with its points. */
    const tEnvRect = () => { const H = geom().track; return [8, H - 8]; };
    function drawTrackEnv(g, t, H) {
      const pts = tEnvPts(t), [yT, yB] = tEnvRect(), edit = !!t.showEnv;
      g.save();
      g.strokeStyle = COL["--info"] || COL["--accent-primary"]; g.lineWidth = edit ? 2 : 1.2; g.globalAlpha = edit ? 0.95 : 0.6;
      if (!edit) g.setLineDash([5, 4]);
      g.beginPath();
      const xA = Math.max(0, xOf(0)), xB = laneW;
      g.moveTo(xA, envY(tEnvDbAt(t, tOf(xA), pts), yT, yB));
      for (const p of pts) { const x = xOf(p.t); if (x > xA && x < xB) g.lineTo(x, envY(p.db, yT, yB)); }
      g.lineTo(xB, envY(tEnvDbAt(t, tOf(xB), pts), yT, yB));
      g.stroke();
      g.setLineDash([]);
      if (edit) {
        const r = coarseMQ.matches ? 6 : 4;
        g.globalAlpha = 1; g.fillStyle = COL["--info"] || COL["--accent-primary"]; g.strokeStyle = COL["--bg-canvas"]; g.lineWidth = 1.5;
        for (const p of pts) {
          const x = xOf(p.t);
          if (x < -r || x > laneW + r) continue;
          g.beginPath(); g.arc(x, envY(p.db, yT, yB), tEnvDrag && tEnvDrag.p === p ? r + 2 : r, 0, 6.2832); g.fill(); g.stroke();
        }
        if (tEnvDrag && tEnvDrag.id === t.id) {
          const x = xOf(tEnvDrag.p.t), y = envY(tEnvDrag.p.db, yT, yB);
          const tx = `${tEnvDrag.p.db > 0 ? "+" : ""}${tEnvDrag.p.db.toFixed(1)} dB`;
          g.font = "600 11px " + getComputedStyle(root).getPropertyValue("--font-mono");
          const tw = g.measureText(tx).width + 10, lx = clamp(x + 10, 2, laneW - tw - 2), ly = clamp(y - 22, yT, yB - 18);
          g.fillStyle = COL["--bg-elevated"]; g.globalAlpha = 0.95; g.fillRect(lx, ly, tw, 18); g.globalAlpha = 1;
          g.fillStyle = COL["--text-primary"]; g.textBaseline = "middle"; g.fillText(tx, lx + 5, ly + 9.5);
        }
      }
      g.restore();
    }
    let tEnvDrag = null, gainDrag = null, lastGainTap = null;
    /** Beat grid times (seconds) from t0 to t1, with whether each is the first beat of a 4/4 bar. */
    function beatsIn(t0, t1, max = 4000) {
      const tp = S.tempo || {};
      if (!(tp.bpm > 0)) return [];
      const beat = 60 / tp.bpm, out = [];
      let k = Math.ceil((t0 - (tp.offset || 0)) / beat);
      for (let t = (tp.offset || 0) + k * beat; t <= t1 && out.length < max; k++, t = (tp.offset || 0) + k * beat) if (t >= 0) out.push([t, ((k % 4) + 4) % 4 === 0, Math.floor(k / 4) + 1]);
      return out;
    }
    const gridOn = () => !!(S.tempo && S.tempo.grid && S.tempo.bpm > 0);

    function drawLane(row, ti) {
      const t = S.tracks[ti];
      const H = geom().track;
      const g = row.g;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = ti % 2 ? COL["--bg-canvas"] : COL["--bg-sunken"];
      g.fillRect(0, 0, laneW, H);
      // grid
      const { step } = tickStep();
      if (gridOn() && (60 / S.tempo.bpm) * view.pps >= 5) {
        for (const [t, bar] of beatsIn(view.t0, view.t0 + viewDur())) { g.fillStyle = bar ? COL["--accent-primary"] : COL["--border-subtle"]; g.globalAlpha = bar ? 0.35 : 0.6; g.fillRect(Math.round(xOf(t)), 0, 1, H); }
      } else {
        g.fillStyle = COL["--border-subtle"]; g.globalAlpha = 0.5;
        for (let k = Math.floor(view.t0 / step); k * step <= view.t0 + viewDur() + step; k++) g.fillRect(Math.round(xOf(k * step)), 0, 1, H);
      }
      g.globalAlpha = 1;
      const anySolo = S.tracks.some((x) => x.solo);
      const dim = anySolo ? !t.solo : t.mute;
      for (const c of t.clips) drawClip(g, c, ti, H, sel.clips.has(c.id), dim);
      if (t.showEnv || (t.env && t.env.length)) drawTrackEnv(g, t, H);
      if (boxSel && ti >= Math.min(boxSel.ti0, boxSel.ti1) && ti <= Math.max(boxSel.ti0, boxSel.ti1)) {
        const a = xOf(Math.min(boxSel.t0, boxSel.t1)), z = xOf(Math.max(boxSel.t0, boxSel.t1));
        g.fillStyle = COL["--accent-primary"]; g.globalAlpha = 0.12; g.fillRect(a, 0, z - a, H);
        g.globalAlpha = 0.9; g.strokeStyle = COL["--accent-primary"]; g.lineWidth = 1; g.setLineDash([4, 3]);
        g.strokeRect(a + 0.5, 0.5, Math.max(0, z - a - 1), H - 1); g.setLineDash([]); g.globalAlpha = 1;
      }
      if (rangeOk() && (sel.rangeAll || !sel.track || sel.track === t.id)) {
        const a = xOf(sel.range.a), b = xOf(sel.range.b);
        g.fillStyle = COL["--accent-primary"]; g.globalAlpha = 0.16;
        g.fillRect(a, 0, b - a, H);
        g.globalAlpha = 0.9;
        g.fillRect(a - 0.5, 0, 1.5, H); g.fillRect(b - 0.5, 0, 1.5, H);
        g.globalAlpha = 1;
      }
      for (const m of S.markers) {
        const x = xOf(m.t);
        if (x < -2 || x > laneW + 2) continue;
        g.fillStyle = COL["--warning"]; g.globalAlpha = 0.45;
        g.fillRect(Math.round(x), 0, 1, H);
        g.globalAlpha = 1;
      }
      g.fillStyle = COL["--border-subtle"];
      g.fillRect(0, H - 1, laneW, 1);
      if (snapGuide != null) {
        const x = Math.round(xOf(snapGuide)) + 0.5;
        g.strokeStyle = COL["--accent-primary"]; g.lineWidth = 1; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.setLineDash([]);
      }
      syncClipNav(row, t);
    }
    /* ---- keyboard and screen-reader access to clips: one button per clip laid over the lane (the canvas keeps the mouse
     *      and touch). Tab reaches one clip per track; the arrows move between clips and tracks, Enter selects, ⌥ + arrows
     *      nudge the selected clips (⇧ for 1 s steps) or move them to the track above or below. */
    let navFocus = null; // clip id that keeps the roving tab stop
    function syncClipNav(row, t) {
      const H = geom().track, keep = new Set();
      const gl = `Clips on ${t.name}`;
      if (row.nav.getAttribute("aria-label") !== gl) row.nav.setAttribute("aria-label", gl);
      const sorted = t.clips.slice().sort((a, b) => a.start - b.start);
      const tabId = sorted.some((c) => c.id === navFocus) ? navFocus : (sorted.find((c) => sel.clips.has(c.id)) || sorted[0] || {}).id;
      for (const c of sorted) {
        keep.add(c.id);
        let b = row.navBtns.get(c.id);
        if (!b) {
          b = el("button", { type: "button", class: "ed-audio-cnav", "data-clip": c.id, tabindex: "-1" });
          b.addEventListener("focus", () => { navFocus = c.id; const v0 = view.t0; ensureVisible(c.start); if (view.t0 !== v0) markDirty(); });
          b.addEventListener("click", () => { selectClips([c.id], false); announce(`Selected ${c.name}`); });
          row.navBtns.set(c.id, b); row.nav.append(b);
        }
        const x0 = xOf(c.start), x1 = xOf(clipEnd(c));
        const a = clamp(x0, -2, laneW + 2), z = clamp(x1, -2, laneW + 2);
        b.style.left = `${a}px`; b.style.width = `${Math.max(2, z - a)}px`; b.style.height = `${H - 8}px`;
        b.classList.toggle("is-off", x1 < 0 || x0 > laneW);
        const on = sel.clips.has(c.id);
        const label = `${c.name}, ${fmtTime(c.start)} to ${fmtTime(clipEnd(c))} on ${t.name}${on ? ", selected" : ""}`;
        if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);
        b.setAttribute("aria-pressed", String(on));
        b.tabIndex = c.id === tabId ? 0 : -1;
      }
      for (const [id, b] of row.navBtns) if (!keep.has(id)) { b.remove(); row.navBtns.delete(id); }
    }
    function focusClipBtn(id) {
      const f = findClip(id);
      if (!f) return false;
      const row = rows[S.tracks.indexOf(f.track)];
      if (!row) return false;
      // a track scrolled out of the lanes is not drawn, so bring it in and lay out its buttons first
      row.el.scrollIntoView({ block: "nearest" });
      syncClipNav(row, f.track);
      markDirty(); drawAll();
      const b = row.navBtns.get(id);
      if (!b) return false;
      navFocus = id; b.tabIndex = 0; b.focus({ preventScroll: true });
      return true;
    }
    function clipNavKey(e) {
      const id = e.target.dataset.clip, f = findClip(id);
      if (!f) return false;
      const ti = S.tracks.indexOf(f.track), k = e.key;
      const sorted = f.track.clips.slice().sort((a, b) => a.start - b.start), i = sorted.indexOf(f.clip);
      if (k === "Enter") { selectClips([id], e.shiftKey || e.metaKey || e.ctrlKey); announce(`Selected ${f.clip.name}`); focusClipBtn(id); return true; }
      if (e.altKey && (k === "ArrowLeft" || k === "ArrowRight")) {
        if (!sel.clips.has(id)) selectClips([id], false);
        const step = (e.shiftKey ? 1 : 0.1) * (k === "ArrowLeft" ? -1 : 1);
        const items = selectedClips();
        const lim = Math.min(...items.map(({ clip }) => clip.start));
        const dt = Math.max(step, -lim);
        edit("Nudge clip", () => { for (const { clip } of items) clip.start = Math.max(0, clip.start + dt); }, { key: "nudge" });
        announce(`${f.clip.name} at ${fmtTime(f.clip.start)}`);
        focusClipBtn(id);
        return true;
      }
      if (e.altKey && (k === "ArrowUp" || k === "ArrowDown")) {
        if (!sel.clips.has(id)) selectClips([id], false);
        const d = k === "ArrowUp" ? -1 : 1;
        const items = selectedClips(), tis = items.map(({ track }) => S.tracks.indexOf(track));
        if (Math.min(...tis) + d < 0 || Math.max(...tis) + d >= S.tracks.length) { announce(d < 0 ? "Already on the top track" : "Already on the bottom track"); return true; }
        edit("Move clip to another track", () => { for (const { clip, track } of items) { const dest = S.tracks[S.tracks.indexOf(track) + d]; track.clips.splice(track.clips.indexOf(clip), 1); dest.clips.push(clip); } });
        const nf = findClip(id);
        if (nf) { sel.track = nf.track.id; announce(`${f.clip.name} moved to ${nf.track.name}`); }
        focusClipBtn(id);
        return true;
      }
      let to = null;
      if (k === "ArrowLeft" && i > 0) to = sorted[i - 1];
      else if (k === "ArrowRight" && i < sorted.length - 1) to = sorted[i + 1];
      else if (k === "Home") to = sorted[0];
      else if (k === "End") to = sorted[sorted.length - 1];
      else if (k === "ArrowUp" || k === "ArrowDown") {
        for (let j = ti + (k === "ArrowUp" ? -1 : 1); j >= 0 && j < S.tracks.length; j += k === "ArrowUp" ? -1 : 1) {
          const cs = S.tracks[j].clips;
          if (!cs.length) continue;
          to = cs.reduce((best, c) => (Math.abs(c.start - f.clip.start) < Math.abs(best.start - f.clip.start) ? c : best), cs[0]);
          break;
        }
      } else return false;
      if (to) { focusClipBtn(to.id); } else announce("No more clips that way");
      return true;
    }
    let snapGuide = null;

    const drawTimes = new Float32Array(240);
    let drawN = 0;
    function drawAll() {
      const t0 = performance.now();
      readColorsIfNeeded();
      refreshXf();
      drawRuler();
      const { track } = geom();
      const top = lanesEl.scrollTop, bot = top + lanesEl.clientHeight;
      rows.forEach((row, i) => {
        const y0 = i * track;
        if (y0 + track < top - 2 || y0 > bot + 2) return;
        drawLane(row, i);
      });
      updateHbar();
      drawTimes[drawN++ % drawTimes.length] = performance.now() - t0;
    }
    let colorsAt = 0;
    let themeKey = "";
    function readColorsIfNeeded() {
      const key = document.documentElement.getAttribute("data-theme") || (window.matchMedia("(prefers-color-scheme: light)").matches ? "l" : "d");
      if (key !== themeKey || !COL["--bg-surface"]) { themeKey = key; readColors(); }
    }

    function ensureVisible(t) {
      const vd = viewDur();
      if (t < view.t0 || t > view.t0 + vd * 0.96) view.t0 = Math.max(0, t - vd * 0.12);
    }
    function setView(t0, pps) {
      view.pps = clamp(pps, MIN_PPS, MAX_PPS);
      view.t0 = Math.max(0, t0);
      markDirty();
    }
    function zoomAt(px, factor) {
      const tA = tOf(px);
      const pps = clamp(view.pps * factor, MIN_PPS, MAX_PPS);
      setView(tA - px / pps, pps);
    }
    function animateZoom(targetPps, anchorPx, anchorT) {
      const start = performance.now(), p0 = view.pps;
      const tA = anchorT != null ? anchorT : tOf(anchorPx);
      const target = clamp(targetPps, MIN_PPS, MAX_PPS);
      const ms = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180;
      zoomAnim = { start, p0, target, tA, anchorPx, ms };
      kick();
    }
    function zoomStep(dir) { animateZoom(view.pps * (dir > 0 ? 1.6 : 1 / 1.6), laneW / 2); }
    function fitView() {
      const d = projectDur();
      if (d <= 0) { animateZoom(80, 20, 0); return; }
      animateZoom((laneW - 40) / (d * 1.04), 20, 0);
    }

    /* ---------------------------------------------------------- frame loop */
    let meterL = 0, meterR = 0, meterHold = 0, lastTimeText = "";
    const fData = new Float32Array(1024);
    function levelOf(an) { an.getFloatTimeDomainData(fData); let p = 0; for (let i = 0; i < fData.length; i++) { const a = Math.abs(fData[i]); if (a > p) p = a; } return p; }
    function frame() {
      rafId = 0;
      if (!alive) return;
      let again = false;
      if (zoomAnim) {
        const a = zoomAnim;
        const k = a.ms ? clamp((performance.now() - a.start) / a.ms, 0, 1) : 1;
        const e = 1 - Math.pow(1 - k, 3);
        const pps = a.p0 * Math.pow(a.target / a.p0, e);
        view.pps = pps;
        view.t0 = Math.max(0, a.tA - a.anchorPx / pps);
        dirty = true;
        if (k >= 1) zoomAnim = null; else again = true;
      }
      if (playing && shuttle) {
        playPos = getPos();
        if (view.follow && !drag) {
          const x = xOf(playPos);
          if (x > laneW * 0.94 || x < 0) { view.t0 = Math.max(0, playPos - viewDur() * (shuttle.rate < 0 ? 0.9 : 0.08)); dirty = true; }
        }
        again = true;
      } else if (playing) {
        const now = ac.currentTime;
        if (iters.length > 1 && now >= iters[1].base) { killGraph(iters[0].g); iters.shift(); }
        const it = iters[0];
        if (playMode.kind === "loop" || (view.loop && playMode.kind === "sel")) {
          if (iters.length === 1 && it.end - now < 0.35) iters.push(mkIter(playMode.a, playMode.b, it.end));
        } else if (now >= it.end + 0.02) {
          stopNodes(); playing = false;
          playPos = playMode.kind === "sel" ? playMode.a : it.to;
          refreshTransport();
        }
        if (playing) {
          playPos = getPos();
          if (view.follow && !drag) {
            const x = xOf(playPos);
            if (x > laneW * 0.94 || x < 0) { view.t0 = Math.max(0, playPos - viewDur() * 0.08); dirty = true; }
          }
        }
        again = true;
      }
      if (dirty) { dirty = false; drawAll(); }
      // playhead + clock
      const px = xOf(playPos);
      if (px < -2 || px > laneW + 2) playheadEl.style.display = "none";
      else { playheadEl.style.display = ""; playheadEl.style.transform = `translateX(${px.toFixed(2)}px)`; }
      const tt = fmtTime(playPos, 2);
      if (tt !== lastTimeText) { lastTimeText = tt; clockEl.textContent = tt; }
      // meter
      if (anaL && (playing || meterL > 0.002 || meterR > 0.002)) {
        const l = playing ? levelOf(anaL) : 0, r = playing ? levelOf(anaR) : 0;
        meterL = Math.max(l, meterL * 0.9); meterR = Math.max(r, meterR * 0.9);
        meterHold = Math.max(l, r) >= 0.999 ? performance.now() + 1500 : meterHold;
        drawMeter();
        again = again || meterL > 0.002 || meterR > 0.002;
      }
      if (grEl) { updateGr(); if (playing) again = true; }
      if (mixOpen && drawMixMeters()) again = true;
      if (rec) { drawRec(); again = true; }
      if (again) kick();
    }
    function drawMeter() {
      const g = meterCtx, W = meterCv.width / dpr, H = meterCv.height / dpr;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const bar = (lvl, y, h) => {
        g.fillStyle = COL["--bg-sunken"]; g.fillRect(0, y, W, h);
        const db = linToDb(lvl);
        const frac = clamp((db + 60) / 60, 0, 1);
        g.fillStyle = db > -1 ? COL["--danger"] : db > -9 ? COL["--warning"] : COL["--success"];
        g.fillRect(0, y, W * frac, h);
      };
      bar(meterL, 0, H / 2 - 1); bar(meterR, H / 2 + 1, H / 2 - 1);
      if (performance.now() < meterHold) { g.fillStyle = COL["--danger"]; g.fillRect(W - 3, 0, 3, H); }
    }

    /* ---------------------------------------------------------- DOM skeleton */
    let drag = null;
    const root = el("div", { class: "ed-audio", tabindex: "-1", role: "application", "aria-label": "Audio editor" });
    const live = el("div", { class: "ed-audio-sr", role: "status", "aria-live": "polite" });
    const announce = (t) => { live.textContent = ""; setTimeout(() => { live.textContent = t; }, 20); };
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
    const btns = {};
    function btn(id, { ic, text, label, key, cls, onClick, toggle }) {
      const b = el("button", { type: "button", class: `ed-audio-btn ${cls || ""}`, "aria-label": label, title: key ? `${label} (${key})` : label, "data-id": id, onClick });
      if (ic) b.append(icon(ic));
      if (text) b.append(el("span", { text }));
      if (toggle) b.setAttribute("aria-pressed", "false");
      btns[id] = b;
      return b;
    }
    const sep = () => el("span", { class: "ed-audio-sep", "aria-hidden": "true" });

    // top bar
    const nameInput = el("input", { class: "ed-audio-name", type: "text", value: S.name, "aria-label": "Project name", maxlength: "80", spellcheck: "false" });
    const metaEl = el("span", { class: "ed-audio-meta" });
    const fileInput = el("input", { type: "file", class: "ed-audio-file", multiple: true, hidden: true, "aria-label": "Choose audio or video files", accept: "audio/*,video/*,.m4a,.aac,.opus,.flac,.ogg,.oga,.wav,.mp3,.mp4,.mov,.mkv,.webm" });
    // The shared editor header (editors/frame.js, DESIGN.md §4.1): back · name · status · undo redo · zoom, snap · add new · help · more · export.
    const FR = window.OXI_EDFRAME;
    const back = ctx.close || ctx.back;
    const fr = FR.create({
      editor: "audio", root, ctx, title: "Audio editor", name: nameInput, meta: metaEl,
      back: { run: () => (back ? back() : history.back()), cls: "ed-audio-back", attrs: { "data-id": "back" } },
      undo: { run: () => undo(), attrs: { "data-id": "undo" } }, redo: { run: () => redo(), attrs: { "data-id": "redo" } },
      extra: [
        btn("zout", { ic: "zoomOut", label: "Zoom out", key: "-", cls: "ed-audio-hide-s", onClick: () => zoomStep(-1) }),
        btn("zin", { ic: "zoomIn", label: "Zoom in", key: "+", cls: "ed-audio-hide-s", onClick: () => zoomStep(1) }),
        btn("fit", { ic: "fit", label: "Fit project in view", key: "F", cls: "ed-audio-hide-s", onClick: fitView }),
        btn("snap", { ic: "snap", label: "Snap to edges, markers and playhead", key: "N", toggle: true, cls: "ed-audio-hide-s", onClick: () => { view.snap = !view.snap; refreshTransport(); } }),
        btn("spec", { ic: "spectrum", label: "Spectrogram view", key: "G", toggle: true, onClick: () => toggleSpec() }),
        btn("mixer", { ic: "mixer", label: "Mixer: faders, pan, meters for every track", key: "X", toggle: true, onClick: () => toggleMixer() }),
        btn("jobs", { ic: "wand", label: "Quick jobs: make a ringtone, clean up a voice, voice over music", onClick: () => showJobs() }),
      ],
      open: { run: () => fileInput.click(), text: "Add", label: "Add audio or video files", attrs: { "data-id": "add" } },
      newDoc: { run: () => newProject(true), label: "New project", title: "New project (clears this session)", attrs: { "data-id": "new" } },
      help: { run: () => openDlg(shortcutsDlg), attrs: { "data-id": "help" } },
      exportBtn: { run: () => openExport(), label: "Export audio", attrs: { "data-id": "export" } },
      save: () => { if (persistTimer) clearTimeout(persistTimer); return Promise.resolve(persistNow()).then((r) => r !== false); },
    });
    Object.assign(btns, { back: fr.back, undo: fr.undo, redo: fr.redo, add: fr.open, new: fr.newDoc, help: fr.help, export: fr.exportBtn });
    const topbar = fr.header;

    // tool strip
    const tools = el("nav", { class: "ed-audio-tools", "aria-label": "Tools" },
      btn("insp", { ic: "sliders", label: "Inspector", cls: "ed-audio-only-s", onClick: () => toggleSheet() }),
      btn("t-move", { ic: "move", label: "Select and move clips", key: "V", toggle: true, onClick: () => setTool("move") }),
      btn("t-range", { ic: "range", label: "Select a time range", key: "R", toggle: true, onClick: () => setTool("range") }),
      btn("t-env", { ic: "env", label: "Draw the volume line: click a clip to add a point, drag to move it, double-click to remove it", key: "E", toggle: true, onClick: () => setTool("env") }),
      sep(),
      btn("split", { ic: "split", label: "Split at the playhead", key: "S", onClick: opSplit }),
      btn("delete", { ic: "trash", label: "Delete selection", key: "⌫", onClick: opDelete }),
      btn("dup", { ic: "dup", label: "Duplicate clip", key: `${MOD}D`, onClick: opDuplicate }),
      sep(),
      btn("cut", { ic: "cut", label: "Cut", key: `${MOD}X`, onClick: opCut }),
      btn("copy", { ic: "copy", label: "Copy", key: `${MOD}C`, onClick: opCopy }),
      btn("paste", { ic: "paste", label: "Paste at the playhead", key: `${MOD}V`, onClick: opPaste }),
      sep(),
      btn("silence", { ic: "silence", label: "Insert silence", onClick: openSilence }),
      btn("trimsel", { ic: "trim", label: "Trim project to the selection", onClick: opTrimToSelection }),
      btn("marker", { ic: "marker", label: "Add marker at the playhead", key: "M", onClick: opMarker }),
      sep(),
      btn("addtrack", { ic: "plus", label: "Add an empty track", onClick: () => { edit("Add track", () => { const t = addTrack(); sel.track = t.id; }); } }),
      btn("history", { ic: "history", label: "History: every step, click one to go back to it", key: "⇧H", onClick: () => openHistory() }));

    // timeline
    const cornerEl = el("div", { class: "ed-audio-corner" },
      el("span", { class: "ed-audio-cap", text: "Tracks" }),
      btn("addtrack2", { ic: "plus", label: "Add an empty track", cls: "ed-audio-btn--sm", onClick: () => { edit("Add track", () => { const t = addTrack(); sel.track = t.id; }); } }));
    const rulerCv = el("canvas", { class: "ed-audio-ruler", "aria-label": "Time ruler. Click to move the playhead." });
    const rulerCtx = rulerCv.getContext("2d");
    const rulerWrap = el("div", { class: "ed-audio-rulerwrap" }, rulerCv);
    const lanesEl = el("div", { class: "ed-audio-lanes" });
    const hthumb = el("div", { class: "ed-audio-hthumb", role: "scrollbar", "aria-orientation": "horizontal", "aria-label": "Timeline position", tabindex: "-1" });
    const hbarEl = el("div", { class: "ed-audio-hbar" }, hthumb);
    const playheadEl = el("div", { class: "ed-audio-playhead" }, el("i"));
    const playClip = el("div", { class: "ed-audio-plclip" }, playheadEl);
    const emptyEl = el("div", { class: "ed-audio-empty" });
    const tlEl = el("div", { class: "ed-audio-tl" },
      el("div", { class: "ed-audio-tlhead" }, cornerEl, rulerWrap),
      lanesEl,
      el("div", { class: "ed-audio-hrow-bar" }, el("div", { class: "ed-audio-hpad" }), hbarEl),
      playClip, emptyEl);

    // inspector
    const inspEl = el("aside", { class: "ed-audio-insp", "aria-label": "Inspector" });
    const sheetBack = el("div", { class: "ed-audio-sheetback", onClick: () => toggleSheet(false) });

    // transport
    const clockEl = el("output", { class: "ed-audio-clock", "aria-label": "Playhead position", text: "0:00.00" });
    const selReadout = el("span", { class: "ed-audio-selro" });
    const prepEl = el("span", { class: "ed-audio-prep", role: "status", hidden: true }, el("span", { class: "ed-audio-spin", "aria-hidden": "true" }), " Preparing…");
    const recTime = el("output", { class: "ed-audio-rec__t", text: "0:00.0" });
    const recBar = el("i");
    const recLvl = el("span", { class: "ed-audio-rec__lvl", role: "meter", "aria-label": "Input level", "aria-valuemin": "-60", "aria-valuemax": "0", "aria-valuenow": "-60" }, recBar);
    const recEl = el("span", { class: "ed-audio-rec", hidden: true, role: "status" }, el("span", { class: "ed-audio-rec__dot", "aria-hidden": "true" }), el("span", { text: "Recording" }), recTime, recLvl);
    const meterCv = el("canvas", { class: "ed-audio-meter", width: 120, height: 14, "aria-label": "Output level" });
    const meterCtx = meterCv.getContext("2d");
    const masterRange = el("input", { type: "range", min: "-40", max: "12", step: "0.5", value: "0", class: "ed-audio-range", "aria-label": "Master volume", title: TOUCH ? "Master volume (double-tap the speaker to reset)" : "Master volume (double-click to reset)" });
    const masterOut = el("output", { class: "ed-audio-masterdb", text: "0 dB" });
    const transport = el("footer", { class: "ed-audio-transport" },
      el("div", { class: "ed-audio-tp__c" },
        btn("tostart", { ic: "start", label: "Go to start", key: "Home", onClick: () => { seek(0); ensureVisible(0); } }),
        btn("play", { ic: "play", label: "Play", key: "Space", cls: "ed-audio-play", onClick: togglePlay }),
        btn("stop", { ic: "stop", label: "Stop and return to where playing began", onClick: stop }),
        btn("toend", { ic: "end", label: "Go to end", key: "End", onClick: () => { seek(projectDur()); ensureVisible(projectDur()); } }),
        btn("loop", { ic: "loop", label: "Loop the selection (or the whole project)", key: "⇧L", toggle: true, onClick: toggleLoop }),
        btn("rec", { ic: "record", label: "Record", key: "⇧R", toggle: true, cls: "ed-audio-recb", onClick: () => toggleRecord() }),
        btn("playsel", { text: "Play selection", label: "Play the selected range once", key: "⇧Space", cls: "ed-audio-btn--text ed-audio-hide-s", onClick: () => play("selection") })),
      el("div", { class: "ed-audio-tp__t" }, clockEl, selReadout, prepEl, recEl),
      el("div", { class: "ed-audio-tp__r" },
        el("label", { class: "ed-audio-vol" }, icon("volume"), masterRange, masterOut),
        meterCv));
    const liveWrap = root;
    const dlgHost = el("div", { class: "ed-audio-dlgs" });
    // The tool strip never scrolls: what does not fit (a phone's bottom bar, a short window) waits in its More menu.
    const toolsFit = FR.fit(tools, { label: "More tools", cls: "ed-audio-btn" });
    ctx.onCleanup?.(() => toolsFit.destroy());
    root.append(topbar,
      el("div", { class: "ed-audio-body" }, tools, tlEl, inspEl),
      transport, sheetBack, fileInput, live, dlgHost);
    mount.append(root);

    /* ---------------------------------------------------------- rows (track headers + lanes) */
    const rows = [];
    function makeRow(t) {
      const cv = el("canvas", { class: "ed-audio-lanecv", "aria-label": `Waveforms of ${t.name}` });
      const nameB = el("button", { type: "button", class: "ed-audio-tname", title: TOUCH ? "Select track. Double-tap to rename." : "Select track. Double-click to rename.", onClick: () => selectTrack(t.id) });
      onDouble(nameB, () => renameTrack(t.id));
      const mB = el("button", { type: "button", class: "ed-audio-ms", "aria-label": `Mute ${t.name}`, "aria-pressed": "false", title: "Mute", text: "M", onClick: () => edit("Mute", () => { const tt = trackById(t.id); tt.mute = !tt.mute; }, { kind: "params" }) });
      const sB = el("button", { type: "button", class: "ed-audio-ms ed-audio-ms--solo", "aria-label": `Solo ${t.name}`, "aria-pressed": "false", title: "Solo", text: "S", onClick: () => edit("Solo", () => { const tt = trackById(t.id); tt.solo = !tt.solo; }, { kind: "params" }) });
      const vol = el("input", { type: "range", min: "-40", max: "12", step: "0.5", value: "0", class: "ed-audio-range ed-audio-range--sm", "aria-label": `Volume of ${t.name}`, title: TOUCH ? "Track volume (double-tap the speaker to reset)" : "Track volume (double-click to reset)" });
      const pan = el("input", { type: "range", min: "-1", max: "1", step: "0.05", value: "0", class: "ed-audio-range ed-audio-range--sm ed-audio-range--pan", "aria-label": `Pan of ${t.name}`, title: TOUCH ? "Pan (double-tap L/R to center)" : "Pan (double-click to center)" });
      vol.addEventListener("input", () => edit("Track volume", () => { trackById(t.id).vol = Number(vol.value); }, { key: `vol:${t.id}`, kind: "params" }));
      pan.addEventListener("input", () => edit("Track pan", () => { trackById(t.id).pan = Number(pan.value); }, { key: `pan:${t.id}`, kind: "params" }));
      const resetVol = () => { vol.value = "0"; vol.dispatchEvent(new Event("input")); };
      const resetPan = () => { pan.value = "0"; pan.dispatchEvent(new Event("input")); };
      vol.addEventListener("dblclick", resetVol);
      pan.addEventListener("dblclick", resetPan);
      const dot = el("i", { class: "ed-audio-dot" });
      const head = el("div", { class: "ed-audio-head" },
        el("div", { class: "ed-audio-head__top" }, dot, nameB, mB, sB),
        el("div", { class: "ed-audio-head__ctl" }, el("span", { class: "ed-audio-ctl-ic", title: "Volume" }, icon("volume")), vol),
        el("div", { class: "ed-audio-head__ctl ed-audio-head__pan" }, el("span", { class: "ed-audio-ctl-ic", text: "L/R", title: "Pan" }), pan));
      for (const [icn, fn] of [[head.querySelector(".ed-audio-head__ctl .ed-audio-ctl-ic"), resetVol], [head.querySelector(".ed-audio-head__pan .ed-audio-ctl-ic"), resetPan]]) if (icn) onDouble(icn, fn);
      const lane = el("div", { class: "ed-audio-lane" }, cv);
      const rowEl = el("div", { class: "ed-audio-row", "data-track": t.id }, head, lane);
      const nav = el("div", { class: "ed-audio-clipnav", role: "group", "aria-label": `Clips on ${t.name}` });
      lane.append(nav);
      const r = { id: t.id, el: rowEl, cv, g: cv.getContext("2d"), nameB, mB, sB, vol, pan, dot, lane, nav, navBtns: new Map() };
      cv.addEventListener("pointerdown", (e) => laneDown(e, rows.indexOf(r)));
      cv.addEventListener("pointermove", (e) => laneMove(e, rows.indexOf(r)));
      cv.addEventListener("pointerup", (e) => laneUp(e));
      cv.addEventListener("pointercancel", (e) => laneUp(e, true));
      cv.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (performance.now() - pressMenuAt < 900 || pinch) return; // the long-press timer already opened it
        const rect = cv.getBoundingClientRect();
        openContextMenu(e.clientX, e.clientY, rows.indexOf(r), tOf(e.clientX - rect.left));
      });
      lane.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); lane.classList.add("is-over"); } });
      lane.addEventListener("dragleave", () => lane.classList.remove("is-over"));
      lane.addEventListener("drop", (e) => {
        lane.classList.remove("is-over");
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        const x = e.clientX - cv.getBoundingClientRect().left;
        importFiles(Array.from(e.dataTransfer.files), { trackId: r.id, at: Math.max(0, tOf(x)) });
      });
      head.addEventListener("pointerdown", (e) => { if (e.target === head) selectTrack(t.id); });
      sizeCanvas(cv, geom().track);
      return r;
    }
    function sizeCanvas(cv, h) {
      cv.width = Math.max(1, Math.round(laneW * dpr)); cv.height = Math.round(h * dpr);
      cv.style.height = `${h}px`;
    }
    /** Make the row list match the project's tracks, and refresh header values. */
    function syncRows() {
      const want = S.tracks;
      for (let i = rows.length - 1; i >= 0; i--) if (!want.some((t) => t.id === rows[i].id)) { rows[i].el.remove(); rows.splice(i, 1); }
      want.forEach((t, i) => {
        let r = rows.find((x) => x.id === t.id);
        if (!r) { r = makeRow(t); rows.push(r); }
        const idx = rows.indexOf(r);
        if (idx !== i) { rows.splice(idx, 1); rows.splice(i, 0, r); }
        if (lanesEl.children[i] !== r.el) lanesEl.insertBefore(r.el, lanesEl.children[i] || null);
        r.nameB.textContent = t.name;
        r.nameB.setAttribute("aria-label", `Track ${t.name}`);
        r.el.classList.toggle("is-sel", sel.track === t.id);
        r.mB.setAttribute("aria-pressed", String(t.mute));
        r.sB.setAttribute("aria-pressed", String(t.solo));
        if (document.activeElement !== r.vol) r.vol.value = String(t.vol);
        if (document.activeElement !== r.pan) r.pan.value = String(t.pan);
        r.vol.title = `Track volume: ${t.vol > 0 ? "+" : ""}${t.vol} dB (${TOUCH ? "double-tap the speaker" : "double-click"} to reset)`;
        // screen readers hear dB and left/right, not the raw slider numbers; names follow a rename
        r.vol.setAttribute("aria-valuetext", `${t.vol > 0 ? "+" : ""}${t.vol} dB`);
        r.pan.setAttribute("aria-valuetext", Math.abs(t.pan) < 0.025 ? "centre" : `${Math.round(Math.abs(t.pan) * 100)} % ${t.pan < 0 ? "left" : "right"}`);
        r.vol.setAttribute("aria-label", `Volume of ${t.name}`); r.pan.setAttribute("aria-label", `Pan of ${t.name}`);
        r.pan.title = `Pan: ${Math.abs(t.pan) < 0.025 ? "centre" : `${Math.round(Math.abs(t.pan) * 100)} % ${t.pan < 0 ? "left" : "right"}`} (${TOUCH ? "double-tap L/R" : "double-click"} to centre)`;
        r.dot.style.background = `var(${TRACK_COLORS[t.color % TRACK_COLORS.length]})`;
      });
      lanesEl.classList.toggle("is-empty", rows.length === 0);
    }
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

    function selectTrack(id) {
      sel.track = id; sel.clips.clear(); sel.range = null; sel.marker = null;
      syncRows(); markDirty(); renderInspector(true);
    }
    function renameTrack(id) {
      const t = trackById(id);
      if (!t) return;
      askText("Rename track", "Track name", t.name).then((v) => { if (v != null && v.trim()) edit("Rename track", () => { t.name = v.trim().slice(0, 60); }, { kind: "params" }); });
    }

    /* ---------------------------------------------------------- selection helpers */
    function setTool(tool) {
      const was = view.tool;
      view.tool = tool; refreshTransport();
      if (tool !== was && (tool === "env" || was === "env")) markDirty();
      if (tool === "env" && was !== "env") announce(TOUCH ? "Volume tool: tap a clip to add a point, drag a point to move it, double-tap it to remove it" : "Volume tool: click a clip to add a point, drag to move it, double-click or Alt-click to remove it");
    }
    function toggleLoop() { view.loop = !view.loop; refreshTransport(); markDirty(); if (playing) { const p = getPos(); stopNodes(); playing = false; playPos = p; play(); } }
    function togglePlay() { if (playing) pause(); else play(); }
    function clearSelection() { sel.clips.clear(); sel.range = null; sel.marker = null; renderInspector(true); markDirty(); }
    function selectClips(ids, additive) {
      if (!additive) sel.clips.clear();
      for (const id of ids) sel.clips.add(id);
      sel.range = null; sel.marker = null;
      const first = [...sel.clips][0];
      const f = first && findClip(first);
      if (f) sel.track = f.track.id;
      syncRows(); renderInspector(true); markDirty();
    }
    const selectedClips = () => [...sel.clips].map(findClip).filter(Boolean);

    /* ---------------------------------------------------------- snapping */
    function snapPoints(excludeIds, noRange) {
      const pts = [0, playPos];
      for (const m of S.markers) pts.push(m.t);
      if (rangeOk() && !noRange) pts.push(sel.range.a, sel.range.b); // a range being drawn never snaps to itself (its end would stick)
      for (const t of S.tracks) for (const c of t.clips) if (!excludeIds || !excludeIds.has(c.id)) pts.push(c.start, clipEnd(c));
      if (gridOn() && S.tempo.snap !== false) for (const [t] of beatsIn(view.t0 - viewDur(), view.t0 + 2 * viewDur(), 3000)) pts.push(t);
      return pts;
    }
    /** Closest snap point to any of `ts`: returns the offset to add (0 when none is near). */
    function snapDelta(ts, excludeIds, off, noRange) {
      if (!view.snap || off) { snapGuide = null; return 0; }
      const thr = (coarseMQ.matches ? 14 : 9) / view.pps;
      let best = null, bestAbs = thr;
      const pts = snapPoints(excludeIds, noRange);
      for (const t of ts) for (const p of pts) { const d = p - t; if (Math.abs(d) < bestAbs) { bestAbs = Math.abs(d); best = { d, p }; } }
      snapGuide = best ? best.p : null;
      return best ? best.d : 0;
    }

    /* ---------------------------------------------------------- pointer interaction */
    const laneLeft = () => lanesEl.getBoundingClientRect().left + geom().head;
    function rowIndexAtY(clientY) {
      const r = lanesEl.getBoundingClientRect();
      return clamp(Math.floor((clientY - r.top + lanesEl.scrollTop) / geom().track), 0, Math.max(0, rows.length - 1));
    }
    function hitTest(ti, x, y, ptype) {
      const t = S.tracks[ti];
      if (!t) return null;
      const H = geom().track;
      const coarse = ptype === "touch" || ptype === "pen";
      const es = coarse ? 22 : 7, hr = coarse ? 22 : 9;
      for (let i = t.clips.length - 1; i >= 0; i--) {
        const c = t.clips[i];
        const x0 = xOf(c.start), x1 = xOf(clipEnd(c));
        if (x < x0 - 2 || x > x1 + 2 || y < 3 || y > H - 3) continue;
        const selected = sel.clips.has(c.id);
        if (selected && gainFits(x1 - x0, coarse)) {
          const gp = gainPill(clamp(x0, 0, laneW), clamp(x1, 0, laneW), coarse);
          if (Math.abs(x - gp.x) <= gp.w / 2 + (coarse ? 6 : 2) && Math.abs(y - gp.y) <= gp.h / 2 + (coarse ? 8 : 3)) return { clip: c, zone: "gain" };
        }
        const hy = fadeHandleY(coarse);
        if ((selected || c.fadeIn > 0 || c.fadeOut > 0) && fadeHandlesFit(x1 - x0, coarse)) {
          const hi = x0 + c.fadeIn * view.pps, ho = x1 - c.fadeOut * view.pps;
          if (Math.hypot(x - hi, y - hy) <= hr && (selected || c.fadeIn > 0)) return { clip: c, zone: "fadeIn" };
          if (Math.hypot(x - ho, y - hy) <= hr && (selected || c.fadeOut > 0)) return { clip: c, zone: "fadeOut" };
        }
        const e = Math.min(es, (x1 - x0) / 3);
        if (!coarse || selected) {
          if (x <= x0 + e) return { clip: c, zone: "left" };
          if (x >= x1 - e) return { clip: c, zone: "right" };
        }
        return { clip: c, zone: "body" };
      }
      return null;
    }
    /** The volume tool: the clip under (x, y) and the volume point within reach, if any. */
    function envHit(ti, x, y, ptype) {
      const t = S.tracks[ti];
      if (!t) return null;
      const coarse = ptype === "touch" || ptype === "pen", r = coarse ? 20 : 8;
      const [yT, yB] = envRect();
      for (let i = t.clips.length - 1; i >= 0; i--) {
        const c = t.clips[i], x0 = xOf(c.start), x1 = xOf(clipEnd(c));
        if (x < x0 - r || x > x1 + r || y < 3 || y > geom().track - 3) continue;
        let best = null, bd = r;
        for (const p of envPts(c)) { const d = Math.hypot(x0 + p.tau * view.pps - x, envY(p.db, yT, yB) - y); if (d <= bd) { bd = d; best = p.p; } }
        if (best || (x >= x0 && x <= x1)) return { clip: c, point: best };
      }
      return null;
    }
    let lastEnvTap = null;
    function rangeEdgeAt(ti, x) {
      if (!rangeOk()) return null;
      const t = S.tracks[ti];
      if (!(sel.rangeAll || !sel.track || sel.track === t.id)) return null;
      const r = coarseMQ.matches ? 14 : 6;
      if (Math.abs(x - xOf(sel.range.a)) <= r) return "a";
      if (Math.abs(x - xOf(sel.range.b)) <= r) return "b";
      return null;
    }
    function laneMove(e, ti) {
      if (drag) return dragMove(e);
      if (e.pointerType === "touch") return;
      const cv = rows[ti].cv, rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      let cur = view.tool === "range" ? "text" : "default";
      if (view.tool === "env" && S.tracks[ti] && S.tracks[ti].showEnv) cur = "crosshair";
      else if (view.tool === "env") { const h = envHit(ti, x, y, "mouse"); cur = h ? (h.point ? "grab" : "crosshair") : "default"; }
      else if (rangeEdgeAt(ti, x)) cur = "ew-resize";
      else if (view.tool === "move") {
        const h = hitTest(ti, x, y, "mouse");
        if (h) cur = h.zone === "left" || h.zone === "right" ? "ew-resize" : h.zone === "gain" ? "ns-resize" : h.zone === "body" ? "grab" : "pointer";
      }
      cv.style.cursor = cur;
    }
    const touches = new Map();
    let pinch = null;
    let longPress = 0;
    function cancelLongPress() { if (longPress) { clearTimeout(longPress); longPress = 0; } }

    /* ---- context menu: long-press with a finger, right-click with a mouse */
    let menuEl = null, menuAt = 0, pressMenuAt = 0;
    function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
    function openContextMenu(clientX, clientY, ti, t) {
      closeMenu();
      const row = rows[ti];
      if (!row) return;
      const rect = row.cv.getBoundingClientRect();
      const hit = hitTest(ti, clientX - rect.left, clientY - rect.top, "touch");
      const items = [];
      const go = (fn) => () => { closeMenu(); fn(); };
      if (hit) {
        if (!sel.clips.has(hit.clip.id)) selectClips([hit.clip.id], false);
        items.push(["Split here", go(() => { seek(Math.max(0, t)); opSplit(); })],
          ["Duplicate", go(opDuplicate)], ["Copy", go(() => opCopy())], ["Cut", go(opCut)],
          [hit.clip.fadeIn > 0 || hit.clip.fadeOut > 0 ? "Remove fades" : "Fade in and out (0.5 s)", go(() => edit("Fades", () => { const c = hit.clip; const d = clipDur(c); if (c.fadeIn > 0 || c.fadeOut > 0) { c.fadeIn = 0; c.fadeOut = 0; } else { c.fadeIn = Math.min(0.5, d / 3); c.fadeOut = Math.min(0.5, d / 3); } }, { kind: "params" }))],
          [hit.clip.bypass ? "Effects back on" : "Bypass effects (compare)", go(() => { const on = !hit.clip.bypass; edit(on ? "Bypass effects" : "Effects back on", () => eachClip((c) => { c.bypass = on; }), { kind: "params" }); })],
          ["Select this and everything after", go(() => { const ids = []; for (const tr of S.tracks) for (const c of tr.clips) if (c.start >= hit.clip.start - EPS) ids.push(c.id); selectClips(ids, false); announce(`Selected ${ids.length} clip${ids.length === 1 ? "" : "s"}`); })],
          ["Delete", go(opDelete)], ["Delete and close gap", go(() => opDelete(true))]);
      } else {
        selectTrack(S.tracks[ti].id);
        items.push(["Add marker here", go(() => { seek(Math.max(0, t)); opMarker(); })]);
        if (clipboard) items.unshift(["Paste here", go(() => { seek(Math.max(0, t)); opPaste(); })]);
        items.push(["Insert silence…", go(() => { seek(Math.max(0, t)); openSilence(); })]);
      }
      const m = el("div", { class: "ed-audio-menu", role: "menu", "aria-label": hit ? "Clip actions" : "Track actions" },
        items.map(([label, fn]) => el("button", { type: "button", role: "menuitem", class: "ed-audio-menu__i", text: label, onClick: fn })));
      root.append(m);
      const rr = root.getBoundingClientRect(), mw = m.offsetWidth || 180, mh = m.offsetHeight || items.length * 44;
      m.style.left = `${clamp(clientX - rr.left - mw / 2, 8, Math.max(8, rr.width - mw - 8))}px`;
      m.style.top = `${clamp(clientY - rr.top - mh - 12 < 8 ? clientY - rr.top + 12 : clientY - rr.top - mh - 12, 8, Math.max(8, rr.height - mh - 8))}px`;
      menuEl = m; menuAt = performance.now();
      const first = m.querySelector("button");
      if (first) first.focus({ preventScroll: true });
    }
    listen(window, "pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
    function laneDown(e, ti) {
      zoomAnim = null;
      if (pinch || ti < 0) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const cv = rows[ti].cv, rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top, t = tOf(x);
      const touch = e.pointerType === "touch";
      try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      root.focus({ preventScroll: true });
      const base = { pid: e.pointerId, ptype: e.pointerType, sx: e.clientX, sy: e.clientY, ti, moved: false, before: snap(), t0: view.t0, mod: e.shiftKey || e.metaKey || e.ctrlKey };
      closeMenu();
      cancelLongPress();
      if (touch) {
        const cx = e.clientX, cy = e.clientY;
        longPress = setTimeout(() => {
          longPress = 0;
          if (!drag || drag.pid !== e.pointerId || drag.moved || pinch) return;
          const d = drag; snapGuide = null;
          if (d.before !== snap()) applySnapshot(d.before);
          // Hold, then drag: the finger now selects a time range (no tool switch). Lifting it leaves the menu open.
          drag = { ...d, type: "holdRange", anchor: Math.max(0, t), moved: false, before: snap(), sx: cx, sy: cy };
          try { if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(12); } catch { /* no haptics */ }
          openContextMenu(cx, cy, ti, t); pressMenuAt = performance.now();
        }, 480);
      }
      if (view.tool === "env" && S.tracks[ti] && S.tracks[ti].showEnv) {
        cancelLongPress();
        const tr = S.tracks[ti], [yT, yB] = tEnvRect(), coarse = e.pointerType === "touch" || e.pointerType === "pen", rr = coarse ? 20 : 8, now = performance.now();
        let hitP = null, bd = rr;
        for (const p of tr.env || []) { const d = Math.hypot(xOf(p.t) - x, envY(p.db, yT, yB) - y); if (d <= bd) { bd = d; hitP = p; } }
        if (hitP && (e.altKey || (lastEnvTap && lastEnvTap.p === hitP && now - lastEnvTap.at < 420))) {
          lastEnvTap = null;
          const tid = tr.id, pt = hitP;
          edit("Remove track volume point", () => { const x2 = trackById(tid); if (x2) x2.env = x2.env.filter((q) => !(Math.abs(q.t - pt.t) < 1e-9 && q.db === pt.db)); }, { kind: "params" });
          announce("Track volume point removed");
          return;
        }
        if (!tr.env.length) tr.env.push({ t: 0, db: 0 });
        const p = hitP || setTrackEnvAt(tr, Math.max(0, t), envDbOfY(y, yT, yB), 0);
        lastEnvTap = { p, at: now };
        drag = { ...base, type: "tenv", tid: tr.id, p };
        tEnvDrag = { id: tr.id, p };
        markDirty();
        return;
      }
      if (view.tool === "env") {
        const h = envHit(ti, x, y, e.pointerType);
        if (h) {
          cancelLongPress();
          const c = h.clip, now = performance.now();
          if (!sel.clips.has(c.id)) selectClips([c.id], false);
          if (h.point && (e.altKey || (lastEnvTap && lastEnvTap.p === h.point && now - lastEnvTap.at < 420))) {
            // double-click (double-tap) or Alt-click: remove the point; the last one takes the line away
            lastEnvTap = null;
            const pt = h.point;
            edit("Remove volume point", () => { const f = findClip(c.id); if (!f) return; f.clip.env = f.clip.env.filter((q) => !(Math.abs(q.s - pt.s) < 1e-9 && q.db === pt.db)); if (f.clip.env.length < 2 && f.clip.env.every((q) => Math.abs(q.db) < 0.05)) f.clip.env = []; }, { kind: "params" });
            announce("Volume point removed");
            return;
          }
          const [yT, yB] = envRect();
          const p = h.point || setEnvAt(c, (x - xOf(c.start)) / view.pps, envDbOfY(y, yT, yB), 0);
          lastEnvTap = { p, at: now };
          drag = { ...base, type: "env", id: c.id, p, added: !h.point };
          envDrag = { id: c.id, p };
          markDirty();
          return;
        }
      }
      const edge = rangeEdgeAt(ti, x);
      if (edge) { drag = { ...base, type: "rangeEdge", which: edge }; return; }
      const hit = view.tool === "move" ? hitTest(ti, x, y, e.pointerType) : null;
      if (hit && hit.zone === "gain") {
        cancelLongPress();
        const c = hit.clip, now = performance.now();
        if (e.altKey || (lastGainTap && lastGainTap.id === c.id && now - lastGainTap.at < 420)) {
          lastGainTap = null;
          edit("Clip gain 0 dB", () => eachClip((x) => { x.gainDb = 0; }), { kind: "params" });
          announce("Clip gain 0 dB");
          return;
        }
        lastGainTap = { id: c.id, at: now };
        drag = { ...base, type: "gain", id: c.id, g0: c.gainDb || 0, ids: [...sel.clips], g0s: selectedClips().map(({ clip }) => clip.gainDb || 0), t, ti, decided: false };
        gainDrag = c.id;
        return;
      }
      if (hit && hit.zone === "fadeIn" || hit && hit.zone === "fadeOut") { drag = { ...base, type: "fade", id: hit.clip.id, which: hit.zone }; return; }
      if (hit && (hit.zone === "left" || hit.zone === "right") && (!touch || sel.clips.has(hit.clip.id))) { drag = { ...base, type: "trim", id: hit.clip.id, which: hit.zone }; return; }
      if (hit) {
        const id = hit.clip.id;
        const wasSel = sel.clips.has(id);
        if (touch && !wasSel) { drag = { ...base, type: "tap", id, t, panOnly: true }; return; }
        if (!wasSel) selectClips([id], base.mod);
        else if (base.mod) { sel.clips.delete(id); selectClips([...sel.clips], false); drag = { ...base, type: "none" }; return; }
        const items = selectedClips().map(({ clip, track }) => ({ id: clip.id, ti0: S.tracks.indexOf(track), start0: clip.start, end0: clipEnd(clip) }));
        drag = { ...base, type: "move", id, t, items, wasSel, ti0: ti };
        cv.style.cursor = "grabbing";
        return;
      }
      if (touch && view.tool === "move") { drag = { ...base, type: "tap", id: null, t, panOnly: true }; return; }
      if (view.tool === "move" && (e.metaKey || e.ctrlKey)) { startBox(base, t, ti, e.shiftKey); return; }
      drag = { ...base, type: "range", anchor: t, shift: e.shiftKey };
    }
    /* ---- box (rubber-band) selection: ⌘/Ctrl-drag on empty lane space, or any drag on the empty area under the tracks.
     *      Every clip the box touches is selected; with ⇧ the box adds to the selection. */
    let boxSel = null;
    function startBox(base, t, ti, additive) {
      boxSel = { t0: Math.max(0, t), t1: Math.max(0, t), ti0: ti, ti1: ti, keep: additive ? new Set(sel.clips) : new Set() };
      drag = { ...base, type: "box" };
      sel.range = null; sel.marker = null;
    }
    function boxClips() {
      const b = boxSel, a = Math.min(b.t0, b.t1), z = Math.max(b.t0, b.t1), r0 = Math.min(b.ti0, b.ti1), r1 = Math.max(b.ti0, b.ti1);
      const ids = new Set(b.keep);
      for (let i = r0; i <= r1; i++) { const tr = S.tracks[i]; if (tr) for (const c of tr.clips) if (clipEnd(c) > a && c.start < z) ids.add(c.id); }
      return ids;
    }
    lanesEl.addEventListener("pointerdown", (e) => {
      if (e.target !== lanesEl || pinch || (e.pointerType === "mouse" && e.button !== 0) || view.tool === "env") return;
      try { lanesEl.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      root.focus({ preventScroll: true });
      closeMenu();
      const t = tOf(e.clientX - laneLeft());
      startBox({ pid: e.pointerId, ptype: e.pointerType, sx: e.clientX, sy: e.clientY, ti: rowIndexAtY(e.clientY), moved: false, before: snap(), t0: view.t0, mod: e.shiftKey }, t, rowIndexAtY(e.clientY), e.shiftKey);
    });
    lanesEl.addEventListener("pointermove", (e) => { if (e.target === lanesEl && drag && drag.type === "box") dragMove(e); });
    lanesEl.addEventListener("pointerup", (e) => { if (e.target === lanesEl && drag && drag.type === "box") laneUp(e); });
    lanesEl.addEventListener("pointercancel", (e) => { if (e.target === lanesEl && drag && drag.type === "box") laneUp(e, true); });
    function dragMove(e) {
      const d = drag;
      if (!d || e.pointerId !== d.pid || pinch) return;
      const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) < (d.ptype === "touch" ? 8 : 3)) return;
      d.moved = true;
      cancelLongPress();
      const t = tOf(e.clientX - laneLeft());
      d.lastEv = e;
      if (d.type === "tap") { drag = { ...d, type: "pan" }; return; }
      if (d.type === "holdRange") { closeMenu(); d.type = "range"; if (sel.clips.size) { sel.clips.clear(); } announce("Selecting a range"); }
      if (d.type === "pan") { view.t0 = Math.max(0, d.t0 - dx / view.pps); markDirty(); return; }
      if (d.type === "gain") {
        // the pill sits in the middle of the clip: a mostly sideways start is a move, not a gain change
        if (!d.decided) {
          if (Math.hypot(dx, dy) < 6) return;
          d.decided = true;
          if (Math.abs(dx) > Math.abs(dy)) {
            gainDrag = null;
            const items = selectedClips().map(({ clip, track }) => ({ id: clip.id, ti0: S.tracks.indexOf(track), start0: clip.start, end0: clipEnd(clip) }));
            drag = { ...d, type: "move", items, wasSel: true, ti0: d.ti };
            if (rows[d.ti]) rows[d.ti].cv.style.cursor = "grabbing";
            dragMove(e);
            return;
          }
        }
        const k = e.shiftKey ? 0.05 : d.ptype === "mouse" ? 0.2 : 0.25;
        const delta = Math.round(-dy * k * 10) / 10;
        d.ids.forEach((id, i) => { const f = findClip(id); if (f) f.clip.gainDb = clamp(Math.round((d.g0s[i] + delta) * 10) / 10, -36, 24); });
        markDirty(); syncInspector();
        if (playing) applyLive();
        return;
      }
      if (d.type === "box") {
        autoScroll(e.clientX);
        boxSel.t1 = Math.max(0, t);
        boxSel.ti1 = rowIndexAtY(e.clientY);
        sel.clips = boxClips();
        markDirty(); refreshInfo();
        return;
      }
      if (d.type === "tenv") {
        const tr = trackById(d.tid);
        if (!tr) return;
        const rect = rows[d.ti].cv.getBoundingClientRect(), [yT, yB] = tEnvRect();
        const pts = tEnvPts(tr), i = pts.indexOf(d.p);
        const lo = i > 0 ? pts[i - 1].t + 0.001 : 0, hi = i >= 0 && i < pts.length - 1 ? pts[i + 1].t - 0.001 : Infinity;
        d.p.t = clamp(t, Math.min(lo, hi), Math.max(lo, hi));
        const q = e.shiftKey ? 10 : 2;
        d.p.db = clamp(Math.round(envDbOfY(e.clientY - rect.top, yT, yB) * q) / q, ENV_MIN, ENV_MAX);
        markDirty();
        if (playing) applyLive();
        return;
      }
      if (d.type === "env") {
        const f = findClip(d.id);
        if (!f) return;
        const c = f.clip, rect = rows[d.ti].cv.getBoundingClientRect(), [yT, yB] = envRect();
        const pts = envPts(c), i = pts.findIndex((q) => q.p === d.p), dur = clipDur(c);
        const lo = i > 0 ? pts[i - 1].tau + 0.001 : 0, hi = i >= 0 && i < pts.length - 1 ? pts[i + 1].tau - 0.001 : dur;
        d.p.s = srcAtTau(c, clamp(t - c.start, Math.min(lo, hi), Math.max(lo, hi)));
        const q = e.shiftKey ? 10 : 2;
        d.p.db = clamp(Math.round(envDbOfY(e.clientY - rect.top, yT, yB) * q) / q, ENV_MIN, ENV_MAX);
        markDirty();
        if (playing) applyLive();
        return;
      }
      autoScroll(e.clientX);
      if (d.type === "move") {
        let dt = t - d.t;
        const ids = new Set(d.items.map((i) => i.id));
        const minStart = Math.min(...d.items.map((i) => i.start0));
        dt = Math.max(dt, -minStart);
        const ts = [];
        for (const it of d.items) ts.push(it.start0 + dt, it.end0 + dt);
        const sd = snapDelta(ts, ids, e.altKey);
        dt = Math.max(dt + sd, -minStart);
        const tis = d.items.map((i) => i.ti0);
        const want = rowIndexAtY(e.clientY) - d.ti0;
        const dTr = clamp(want, -Math.min(...tis), rows.length - 1 - Math.max(...tis));
        for (const it of d.items) {
          const f = findClip(it.id);
          if (!f) continue;
          f.clip.start = it.start0 + dt;
          const dest = S.tracks[it.ti0 + dTr];
          if (dest && dest !== f.track) { f.track.clips.splice(f.track.clips.indexOf(f.clip), 1); dest.clips.push(f.clip); }
        }
        sel.track = S.tracks[d.ti0 + dTr] ? S.tracks[d.ti0 + dTr].id : sel.track;
        markDirty(); refreshInfo();
      } else if (d.type === "trim") {
        const f = findClip(d.id);
        if (!f) return;
        let tt = t;
        tt += snapDelta([tt], new Set([d.id]), e.altKey);
        if (d.which === "left") setClipRange(f.clip, Math.min(tt, clipEnd(f.clip) - MIN_CLIP), clipEnd(f.clip), "left");
        else setClipRange(f.clip, f.clip.start, Math.max(tt, f.clip.start + MIN_CLIP), "right");
        markDirty(); refreshInfo(); syncInspector();
      } else if (d.type === "fade") {
        const f = findClip(d.id);
        if (!f) return;
        const c = f.clip, dur = clipDur(c);
        if (d.which === "fadeIn") c.fadeIn = clamp(t - c.start, 0, dur - c.fadeOut);
        else c.fadeOut = clamp(clipEnd(c) - t, 0, dur - c.fadeIn);
        markDirty(); syncInspector();
        if (playing) applyLive();
      } else if (d.type === "range") {
        let a = d.anchor, b = t;
        b += snapDelta([b], null, e.altKey, true);
        if (!sel.range) { sel.clips.clear(); }
        sel.range = { a: Math.max(0, Math.min(a, b)), b: Math.max(0, Math.max(a, b)) };
        sel.track = S.tracks[d.ti] ? S.tracks[d.ti].id : null;
        sel.rangeAll = d.shift || e.shiftKey;
        sel.marker = null;
        markDirty(); refreshInfo();
      } else if (d.type === "rangeEdge") {
        let tt = Math.max(0, t);
        tt += snapDelta([tt], null, e.altKey, true);
        const r = sel.range;
        if (d.which === "a") r.a = Math.min(tt, r.b - 0.002); else r.b = Math.max(tt, r.a + 0.002);
        markDirty(); refreshInfo();
      }
    }
    let scrollRaf = 0;
    function autoScroll(clientX) {
      const r = lanesEl.getBoundingClientRect();
      const left = r.left + geom().head, right = r.right;
      const edge = 36;
      let v = 0;
      if (clientX > right - edge) v = (clientX - (right - edge)) / edge;
      else if (clientX < left + edge) v = -((left + edge) - clientX) / edge;
      drag && (drag.auto = v);
      if (v && !scrollRaf) {
        const step = () => {
          scrollRaf = 0;
          if (!drag || !drag.auto) return;
          view.t0 = Math.max(0, view.t0 + (drag.auto * 600) / view.pps / 60);
          if (drag.lastEv) dragMove(drag.lastEv); else markDirty();
        };
        scrollRaf = requestAnimationFrame(step);
      }
    }
    function laneUp(e, cancelled) {
      const d = drag;
      cancelLongPress();
      if (!d || e.pointerId !== d.pid) return;
      // the last move can arrive coalesced into the up event: apply its position before finishing
      if (!cancelled && d.moved && d.lastEv && (e.clientX !== d.lastEv.clientX || e.clientY !== d.lastEv.clientY)) dragMove(e);
      drag = null; snapGuide = null; envDrag = null; tEnvDrag = null; gainDrag = null;
      if (d.type === "box") {
        boxSel = null;
        if (!d.moved) { if (!d.mod) clearSelection(); seek(Math.max(0, tOf(e.clientX - laneLeft()))); }
        else { selectClips([...sel.clips], false); announce(`Selected ${sel.clips.size} clip${sel.clips.size === 1 ? "" : "s"}`); }
        markDirty(); refreshInfo();
        return;
      }
      const cv = e.target;
      if (cv && cv.style) cv.style.cursor = "";
      if (cancelled && !d.moved) { markDirty(); return; }
      const after = snap();
      const changedModel = after !== d.before;
      if (changedModel) {
        pushHistory(d.before, null, { move: "Move clip", trim: "Trim clip", fade: "Fade", env: "Volume line", tenv: "Track volume line", gain: "Clip gain" }[d.type] || "Edit");
        const kind = d.type === "fade" || d.type === "env" || d.type === "tenv" || d.type === "gain" ? "params" : "structure";
        if (d.type === "gain") { const f = findClip(d.id); if (f) announce(`Clip gain ${f.clip.gainDb > 0 ? "+" : ""}${(f.clip.gainDb || 0).toFixed(1)} dB`); }
        changed(kind);
        if (d.type === "move") announce("Moved clip");
        if (d.type === "env" || d.type === "tenv") announce(`${d.type === "tenv" ? "Track volume" : "Volume"} ${d.p.db > 0 ? "+" : ""}${d.p.db.toFixed(1)} dB`);
      }
      if (d.type === "env" || d.type === "tenv" || d.type === "gain") { markDirty(); return; }
      if (!d.moved) {
        const t = tOf(e.clientX - laneLeft());
        if (d.type === "tap" || d.type === "move" || d.type === "range" || d.type === "none") {
          if (d.type === "tap") { if (d.id) selectClips([d.id], d.mod); else { clearSelection(); } }
          if (d.type === "move" && !d.mod && d.wasSel && sel.clips.size > 1) selectClips([d.id], false);
          if (d.type === "range") { sel.range = null; sel.clips.clear(); sel.marker = null; sel.track = S.tracks[d.ti] ? S.tracks[d.ti].id : null; sel.rangeAll = false; syncRows(); renderInspector(true); }
          seek(Math.max(0, t));
        }
      } else if (d.type === "range" && rangeOk()) { renderInspector(true); syncRows(); }
      else if (d.type === "rangeEdge") renderInspector(true);
      markDirty(); refreshInfo();
    }

    /* ruler: click to seek, drag to scrub, markers */
    rulerCv.addEventListener("pointerdown", (e) => {
      zoomAnim = null;
      if (pinch || (e.pointerType === "mouse" && e.button !== 0)) return;
      const rect = rulerCv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      try { rulerCv.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      root.focus({ preventScroll: true });
      const m = S.markers.find((mk) => { const mx = xOf(mk.t); return x >= mx - 3 && x <= mx + 14 && y < 16; });
      if (m) {
        sel.marker = m.id; sel.clips.clear(); sel.range = null;
        drag = { type: "marker", pid: e.pointerId, id: m.id, before: snap(), moved: false, sx: e.clientX, sy: e.clientY, ptype: e.pointerType };
        seek(m.t); renderInspector(true); markDirty();
        return;
      }
      drag = { type: "scrub", pid: e.pointerId, moved: false, sx: e.clientX, sy: e.clientY, ptype: e.pointerType };
      seek(Math.max(0, tOf(x)), { audition: true });
    });
    rulerCv.addEventListener("pointermove", (e) => {
      if (!drag || drag.pid !== e.pointerId || pinch) return;
      const x = e.clientX - rulerCv.getBoundingClientRect().left;
      if (drag.type === "scrub") { drag.moved = true; autoScroll(e.clientX); seek(Math.max(0, tOf(x)), { audition: true }); }
      else if (drag.type === "marker") {
        if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 3) return;
        drag.moved = true;
        const mk = S.markers.find((q) => q.id === drag.id);
        if (mk) { mk.t = Math.max(0, tOf(x) + snapDelta([tOf(x)], null, e.altKey)); markDirty(); }
      }
    });
    const rulerUp = (e) => {
      if (!drag || drag.pid !== e.pointerId || (drag.type !== "scrub" && drag.type !== "marker")) return;
      const d = drag; drag = null; snapGuide = null;
      if (d.type === "marker" && d.moved) { pushHistory(d.before, null, "Move marker"); changed("params"); }
      markDirty();
    };
    rulerCv.addEventListener("pointerup", rulerUp);
    rulerCv.addEventListener("pointercancel", rulerUp);
    onDouble(rulerCv, (e) => {
      const x = e.clientX - rulerCv.getBoundingClientRect().left;
      const m = S.markers.find((mk) => { const mx = xOf(mk.t); return x >= mx - 3 && x <= mx + 14; });
      if (m) renameMarker(m.id);
    });

    /* pinch to zoom (touch) and wheel */
    listen(tlEl, "pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        cancelLongPress();
        if (drag && drag.before && drag.before !== snap() && (drag.type === "move" || drag.type === "trim" || drag.type === "fade" || drag.type === "env")) applySnapshot(drag.before);
        envDrag = null; // a second finger cancels the drag
        drag = null; snapGuide = null;
        const [a, b] = [...touches.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, pps: view.pps, tc: tOf((a.x + b.x) / 2 - laneLeft()), cy: (a.y + b.y) / 2, top: lanesEl.scrollTop };
      }
    }, true);
    listen(tlEl, "pointermove", (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const pps = clamp(pinch.pps * dist / pinch.d, MIN_PPS, MAX_PPS);
        const cx = (a.x + b.x) / 2 - laneLeft();
        setView(pinch.tc - cx / pps, pps);
        lanesEl.scrollTop = pinch.top - ((a.y + b.y) / 2 - pinch.cy); // two fingers also pan the tracks up and down
      }
    }, true);
    const endTouch = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
    listen(tlEl, "pointerup", endTouch, true);
    listen(tlEl, "pointercancel", endTouch, true);
    tlEl.addEventListener("wheel", (e) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dX = e.deltaX * unit, dY = e.deltaY * unit;
      const px = e.clientX - laneLeft();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(clamp(px, 0, laneW), Math.exp(-clamp(dY, -60, 60) * 0.012));
      } else if (e.shiftKey || Math.abs(dX) > Math.abs(dY)) {
        e.preventDefault();
        view.t0 = Math.max(0, view.t0 + (e.shiftKey && !dX ? dY : dX) / view.pps);
        markDirty();
      }
    }, { passive: false });
    lanesEl.addEventListener("scroll", () => markDirty(), { passive: true });

    /* horizontal scrollbar */
    const hTotal = () => Math.max(projectDur() * 1.15 + 10, viewDur() + view.t0);
    function updateHbar() {
      const total = hTotal(), vd = viewDur();
      hthumb.style.left = `${(view.t0 / total) * 100}%`;
      hthumb.style.width = `${Math.min(100, (vd / total) * 100)}%`;
    }
    hthumb.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      hthumb.setPointerCapture(e.pointerId);
      const w = hbarEl.getBoundingClientRect().width, total = hTotal(), sx = e.clientX, t0 = view.t0;
      const mv = (ev) => { view.t0 = Math.max(0, t0 + ((ev.clientX - sx) / w) * total); markDirty(); };
      const up = () => { hthumb.removeEventListener("pointermove", mv); hthumb.removeEventListener("pointerup", up); hthumb.removeEventListener("pointercancel", up); };
      hthumb.addEventListener("pointermove", mv); hthumb.addEventListener("pointerup", up); hthumb.addEventListener("pointercancel", up);
    });
    hbarEl.addEventListener("pointerdown", (e) => {
      if (e.target !== hbarEl) return;
      const r = hbarEl.getBoundingClientRect();
      view.t0 = Math.max(0, ((e.clientX - r.left) / r.width) * hTotal() - viewDur() / 2);
      markDirty();
    });

    /* resize */
    function onResize() {
      const g = geom();
      const w = Math.max(80, Math.floor(rulerWrap.getBoundingClientRect().width));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w !== laneW || rulerCv.width !== Math.round(w * dpr)) {
        laneW = w;
        rulerCv.width = Math.round(laneW * dpr); rulerCv.height = Math.round(g.ruler * dpr);
        rulerCv.style.height = `${g.ruler}px`;
        for (const r of rows) sizeCanvas(r.cv, g.track);
      }
      meterCv.width = Math.round(120 * dpr); meterCv.height = Math.round(14 * dpr);
      root.style.setProperty("--ed-head", `${g.head}px`);
      root.style.setProperty("--ed-ruler", `${g.ruler}px`);
      root.style.setProperty("--ed-track", `${g.track}px`);
      markDirty();
    }
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => onResize());
      ro.observe(rulerWrap); ro.observe(root);
      cleanups.push(() => ro.disconnect());
    }
    listen(window, "resize", onResize);
    for (const mq of [phoneMQ, coarseMQ]) { mq.addEventListener("change", onResize); cleanups.push(() => mq.removeEventListener("change", onResize)); }
    const themeObs = new MutationObserver(() => { themeKey = ""; markDirty(); });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    cleanups.push(() => themeObs.disconnect());
    const schemeMQ = window.matchMedia("(prefers-color-scheme: light)");
    const onScheme = () => { themeKey = ""; markDirty(); };
    schemeMQ.addEventListener("change", onScheme);
    cleanups.push(() => schemeMQ.removeEventListener("change", onScheme));

    /* ---------------------------------------------------------- change notifications */
    function changed(kind) {
      syncRows();
      if (mixOpen) syncMixer();
      refreshInfo();
      markDirty();
      syncInspector();
      persistSoon();
      prefetchStretches();
      if (playing) { if (kind === "params") applyLive(); else restartSoon(); }
      else if (ac && masterGain) masterGain.gain.setTargetAtTime(dbToLin(S.masterDb), ac.currentTime, 0.01);
      if (playing || rec) startMetro();
    }
    function refreshInfo() {
      const n = S.tracks.reduce((a, t) => a + t.clips.length, 0);
      metaEl.textContent = n ? `${S.tracks.length} track${S.tracks.length === 1 ? "" : "s"} · ${n} clip${n === 1 ? "" : "s"} · ${fmtDur(projectDur())}` : "Empty project";
      if (document.activeElement !== nameInput) nameInput.value = S.name;
      selReadout.textContent = rangeOk() ? `Selection ${fmtTime(sel.range.a)} – ${fmtTime(sel.range.b)} · ${fmtDur(sel.range.b - sel.range.a)}` : sel.clips.size ? `${sel.clips.size} clip${sel.clips.size === 1 ? "" : "s"} selected` : "";
      const has = hasClips();
      const hasRange = rangeOk();
      const hasClipSel = sel.clips.size > 0;
      const dis = (id, v) => { if (btns[id]) btns[id].disabled = v; };
      dis("undo", !undoStack.length); dis("redo", !redoStack.length);
      dis("split", !has); dis("delete", !(hasClipSel || hasRange || sel.marker)); dis("dup", !hasClipSel);
      dis("cut", !(hasClipSel || hasRange)); dis("copy", !(hasClipSel || hasRange)); dis("paste", !clipboard);
      dis("trimsel", !hasRange); dis("silence", !has); dis("export", !has); dis("playsel", !hasRange);
      dis("play", !has); dis("stop", !has); dis("tostart", !has); dis("toend", !has);
      emptyEl.hidden = has || !!rec;
      root.classList.toggle("is-empty", !has);
      fr.empty(!has);
      masterRange.value = String(S.masterDb);
      masterOut.textContent = `${S.masterDb > 0 ? "+" : ""}${S.masterDb} dB`;
    }
    function refreshTransport() {
      const p = btns.play;
      p.replaceChildren(icon(playing ? "pause" : "play"));
      p.setAttribute("aria-label", playing ? "Pause" : "Play");
      p.title = `${playing ? "Pause" : "Play"} (Space)`;
      btns.loop.setAttribute("aria-pressed", String(view.loop));
      btns.snap.setAttribute("aria-pressed", String(view.snap));
      btns.spec.setAttribute("aria-pressed", String(view.spec));
      if (btns.mixer) btns.mixer.setAttribute("aria-pressed", String(mixOpen));
      btns.rec.setAttribute("aria-pressed", String(!!rec));
      btns.rec.setAttribute("aria-label", rec ? "Stop recording" : "Record");
      btns.rec.title = rec ? "Stop recording (⇧R)" : "Record from the microphone (⇧R)";
      btns["t-move"].setAttribute("aria-pressed", String(view.tool === "move"));
      btns["t-range"].setAttribute("aria-pressed", String(view.tool === "range"));
      btns["t-env"].setAttribute("aria-pressed", String(view.tool === "env"));
      root.dataset.tool = view.tool;
      root.classList.toggle("is-playing", playing);
    }

    /* ---------------------------------------------------------- mixer: one strip per track (meter, fader, pan, mute, solo,
     *            what runs on it) and the master (meter, fader, limiter). The same settings as the track headers. */
    let mixOpen = false;
    const mixEl = el("section", { class: "ed-audio-mixer", "aria-label": "Mixer", hidden: true });
    tlEl.append(mixEl);
    const strips = new Map(); // track id (or "master") -> { el, cv, fader, out, pan, panOut, m, s, tags, lvl: [l, r] }
    let mixSig = "";
    function toggleMixer(force) {
      mixOpen = force == null ? !mixOpen : !!force;
      mixEl.hidden = !mixOpen;
      root.classList.toggle("is-mixer", mixOpen);
      if (mixOpen) { mixSig = ""; syncMixer(); }
      refreshTransport();
      announce(mixOpen ? "Mixer open" : "Mixer closed");
      kick();
    }
    const panText = (v) => (Math.abs(v) < 0.025 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`);
    const dbText = (v) => `${v > 0 ? "+" : ""}${Number(v).toFixed(1)}`;
    function stripFor(t) {
      const id = t ? t.id : "master";
      const nm = t ? t.name : "Master";
      const cv = el("canvas", { class: "ed-audio-strip__meter", role: "meter", "aria-label": `Level of ${nm}`, "aria-valuemin": "-60", "aria-valuemax": "0", "aria-valuenow": "-60", "data-db": "-inf" });
      const fader = el("input", { type: "range", class: "ed-audio-fader", min: "-40", max: "12", step: "0.5", "aria-label": `Fader of ${nm}`, "aria-orientation": "vertical" });
      const out = el("output", { class: "ed-audio-strip__db" });
      const st = { id, el: null, cv, fader, out, lvl: [0, 0], hold: 0 };
      if (t) {
        fader.addEventListener("input", () => edit("Track volume", () => { const x = trackById(id); if (x) x.vol = Number(fader.value); }, { key: `vol:${id}`, kind: "params" }));
        fader.addEventListener("dblclick", () => { fader.value = "0"; fader.dispatchEvent(new Event("input")); });
        const pan = el("input", { type: "range", class: "ed-audio-range ed-audio-range--sm", min: "-1", max: "1", step: "0.05", "aria-label": `Pan of ${nm} (mixer)` });
        pan.addEventListener("input", () => edit("Track pan", () => { const x = trackById(id); if (x) x.pan = Number(pan.value); }, { key: `pan:${id}`, kind: "params" }));
        pan.addEventListener("dblclick", () => { pan.value = "0"; pan.dispatchEvent(new Event("input")); });
        const panOut = el("output", { class: "ed-audio-strip__pan" });
        const m = el("button", { type: "button", class: "ed-audio-ms", text: "M", "aria-label": `Mute ${nm}`, "aria-pressed": "false", onClick: () => edit("Mute", () => { const x = trackById(id); if (x) x.mute = !x.mute; }, { kind: "params" }) });
        const so = el("button", { type: "button", class: "ed-audio-ms ed-audio-ms--solo", text: "S", "aria-label": `Solo ${nm}`, "aria-pressed": "false", onClick: () => edit("Solo", () => { const x = trackById(id); if (x) x.solo = !x.solo; }, { kind: "params" }) });
        const tags = el("p", { class: "ed-audio-strip__fx" });
        const name = el("button", { type: "button", class: "ed-audio-strip__name", title: "Track settings and effects", onClick: () => { selectTrack(id); if (phoneMQ.matches) toggleSheet(true); } }, el("i", { class: "ed-audio-dot", style: { background: `var(${TRACK_COLORS[t.color % TRACK_COLORS.length]})` } }), el("span", { text: nm }));
        Object.assign(st, { pan, panOut, m, s: so, tags, name });
        st.el = el("div", { class: "ed-audio-strip", role: "group", "aria-label": `Track ${nm}`, "data-track": id },
          name, el("div", { class: "ed-audio-strip__body" }, cv, fader), out,
          el("div", { class: "ed-audio-strip__panrow" }, pan, panOut), el("div", { class: "ed-audio-strip__ms" }, m, so), tags);
      } else {
        fader.addEventListener("input", () => edit("Master volume", () => { S.masterDb = Number(fader.value); }, { key: "master", kind: "params" }));
        fader.addEventListener("dblclick", () => { fader.value = "0"; fader.dispatchEvent(new Event("input")); });
        const lim = el("button", { type: "button", class: "ed-audio-ms ed-audio-strip__lim", text: "Limit", "aria-label": "Limit peaks on the master", "aria-pressed": "false", onClick: () => edit("Limit peaks", () => { S.limiter.on = !S.limiter.on; }, { kind: "params" }) });
        Object.assign(st, { lim });
        st.el = el("div", { class: "ed-audio-strip ed-audio-strip--master", role: "group", "aria-label": "Master" },
          el("p", { class: "ed-audio-strip__name ed-audio-strip__name--m" }, el("span", { text: "Master" })), el("div", { class: "ed-audio-strip__body" }, cv, fader), out,
          el("div", { class: "ed-audio-strip__ms" }, lim), el("p", { class: "ed-audio-strip__fx", text: "after every track" }));
      }
      return st;
    }
    function syncMixer() {
      if (!mixOpen) return;
      const sig = S.tracks.map((t) => `${t.id}:${t.name}:${t.color}`).join("|");
      if (sig !== mixSig) {
        mixSig = sig;
        strips.clear();
        const row = el("div", { class: "ed-audio-mix__strips" });
        for (const t of S.tracks) { const st = stripFor(t); strips.set(t.id, st); row.append(st.el); }
        const ms = stripFor(null); strips.set("master", ms);
        mixEl.replaceChildren(
          el("div", { class: "ed-audio-mix__h" }, el("h2", { text: "Mixer" }), el("span", { class: "ed-audio-note", text: S.tracks.length ? "Faders, pan and meters for every track. Track names open their effects." : "Add audio to get a strip per track." }),
            el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": "Close the mixer", onClick: () => toggleMixer(false) }, icon("close"))),
          el("div", { class: "ed-audio-mix__wrap" }, row, ms.el));
      }
      const anySolo = S.tracks.some((t) => t.solo);
      for (const t of S.tracks) {
        const st = strips.get(t.id);
        if (!st) continue;
        if (document.activeElement !== st.fader) st.fader.value = String(t.vol);
        st.out.textContent = `${dbText(t.vol)} dB`;
        if (document.activeElement !== st.pan) st.pan.value = String(t.pan);
        st.panOut.textContent = panText(t.pan);
        st.fader.setAttribute("aria-valuetext", `${dbText(t.vol)} dB`);
        st.pan.setAttribute("aria-valuetext", Math.abs(t.pan) < 0.025 ? "centre" : `${Math.round(Math.abs(t.pan) * 100)} % ${t.pan < 0 ? "left" : "right"}`);
        st.m.setAttribute("aria-pressed", String(!!t.mute)); st.s.setAttribute("aria-pressed", String(!!t.solo));
        st.el.classList.toggle("is-silent", trackLevel(t, anySolo) === 0);
        st.el.classList.toggle("is-sel", sel.track === t.id);
        const fx = [trackBands(t).length ? "EQ" : "", compOn(t) ? "Comp" : "", tEchoOn(t) ? "Echo" : "", tVerbOn(t) ? "Reverb" : "", t.duck && t.duck.live ? "Ducks" : "", t.env && t.env.length ? "Line" : ""].filter(Boolean);
        st.tags.textContent = fx.length ? fx.join(" · ") : "No track effects";
      }
      const ms = strips.get("master");
      if (ms) {
        if (document.activeElement !== ms.fader) ms.fader.value = String(S.masterDb);
        ms.out.textContent = `${dbText(S.masterDb)} dB`;
        ms.fader.setAttribute("aria-valuetext", `${dbText(S.masterDb)} dB`);
        ms.lim.setAttribute("aria-pressed", String(!!(S.limiter && S.limiter.on)));
      }
    }
    /** Meters: peak per channel, falling 24 dB a second, with the reading on the canvas for screen readers and tests. */
    function drawMixMeters() {
      let moving = false;
      const it = playing && !shuttle ? iters[0] : null;
      for (const [id, st] of strips) {
        let l = 0, r = 0;
        if (id === "master") { if (playing && anaL) { l = levelOf(anaL); r = levelOf(anaR); } }
        else { const tn = it && it.g.trackNodes.get(id); if (tn && tn.anL) { l = levelOf(tn.anL); r = levelOf(tn.anR); } }
        st.lvl[0] = Math.max(l, st.lvl[0] * 0.92); st.lvl[1] = Math.max(r, st.lvl[1] * 0.92);
        if (st.lvl[0] > 0.001 || st.lvl[1] > 0.001) moving = true;
        const pk = Math.max(st.lvl[0], st.lvl[1]);
        const dbv = pk > 1e-4 ? Math.round(linToDb(pk) * 10) / 10 : -Infinity;
        const txt = Number.isFinite(dbv) ? String(dbv) : "-inf";
        if (st.cv.dataset.db !== txt) { st.cv.dataset.db = txt; st.cv.setAttribute("aria-valuenow", String(Number.isFinite(dbv) ? Math.max(-60, dbv) : -60)); }
        const cv = st.cv, w = cv.clientWidth || 14, h = cv.clientHeight || 120;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const g = cv.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = COL["--bg-sunken"]; g.fillRect(0, 0, w, h);
        const bw = (w - 3) / 2;
        [st.lvl[0], st.lvl[1]].forEach((v, i) => {
          const d = v > 1e-4 ? linToDb(v) : -60, k = clamp((d + 60) / 60, 0, 1), y = h * (1 - k);
          g.fillStyle = d > -1 ? COL["--danger"] : d > -9 ? COL["--warning"] : COL["--success"];
          g.fillRect(1 + i * (bw + 1), y, bw, h - y);
        });
        g.fillStyle = COL["--border-strong"];
        for (const m of [-6, -12, -24, -48]) g.fillRect(0, Math.round(h * (-m / 60)), w, 1);
      }
      return playing || moving;
    }

    function toggleSpec() {
      view.spec = !view.spec;
      refreshTransport(); markDirty();
      announce(view.spec ? "Spectrogram view: low frequencies at the bottom, louder is brighter" : "Waveform view");
    }

    /* ---------------------------------------------------------- recording: the microphone onto a new track at the playhead */
    let rec = null;
    function toggleRecord() { if (rec) stopRecording(); else startRecording(); }
    /** opts.punch = { a, b, trackId }: play from `a − pre-roll`, record, and replace a…b on that track with the take. */
    async function startRecording(opts = {}) {
      if (rec || recStarting) return;
      const md = navigator.mediaDevices;
      if (!md || !md.getUserMedia) { toast("This browser cannot record on this page (recording needs a secure https page)."); return; }
      recStarting = true;
      try {
        try { ensureAudio(); if (ac.state !== "running") await ac.resume(); } catch { toast("The browser would not start audio. Click the page and try again."); return; }
        let stream;
        try { stream = await md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
        catch (e) { toast(e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "The browser blocked the microphone. Allow it from the address bar, then press Record again." : "No microphone was found. Plug one in and try again."); return; }
        if (!alive) { stream.getTracks().forEach((t) => t.stop()); return; }
        if (playing) pause();
        stopGrain();
        const punch = opts.punch && trackById(opts.punch.trackId) && opts.punch.b - opts.punch.a > 0.05 ? { ...opts.punch } : null;
        if (punch) {
          // the pre-roll and the range must be ready to play before the take's clock starts
          const pre0 = Math.max(0, punch.a - clamp(Number(S.tempo.preroll) || 0, 0, 10));
          if (anyUnready(pre0, Math.min(projectDur(), punch.b + 1))) await ensureStretched(pre0, Math.min(projectDur(), punch.b + 1));
          if (!alive) { stream.getTracks().forEach((t) => t.stop()); return; }
        }
        const node = ac.createMediaStreamSource(stream);
        const sink = ac.createGain(); sink.gain.value = 0;
        const r = { stream, node, sp: null, wk: null, sink, L: [], R: [], frames: 0, at: punch ? punch.a : playPos, sr: ac.sampleRate, peak: 0, clipAt: 0, stereo: false, engine: "", done: false, punch };
        const take = (l, rr) => {
          if (r.done) return;
          let pk = 0;
          for (let i = 0; i < l.length; i++) { const a = Math.max(Math.abs(l[i]), Math.abs(rr[i])); if (a > pk) pk = a; if (!r.stereo && Math.abs(l[i] - rr[i]) > 1e-6) r.stereo = true; }
          r.L.push(l); r.R.push(rr); r.frames += l.length;
          r.peak = Math.max(pk, r.peak * 0.8);
          if (pk >= 0.99) r.clipAt = performance.now();
          if (r.frames > r.sr * 3 * 3600 && rec === r) stopRecording(); // three hours
        };
        // An AudioWorklet records off the main thread, so a busy page drops nothing; ScriptProcessor is the fallback.
        const wk = await recWorklet();
        if (wk && alive) {
          r.wk = wk; r.engine = "worklet";
          wk.port.onmessage = (e) => { const d = e.data || {}; if (d.last) { if (r.onLast) r.onLast(); return; } if (d.l) { if (!r.frames && Number.isFinite(d.f)) r.capStart = d.f / r.sr; take(d.l, d.r); } };
          node.connect(wk); wk.connect(sink); sink.connect(ac.destination);
        } else {
          const sp = ac.createScriptProcessor(4096, 2, 2);
          sp.channelCountMode = "explicit"; sp.channelInterpretation = "speakers";
          node.connect(sp); sp.connect(sink); sink.connect(ac.destination);
          sp.onaudioprocess = (e) => { const ib = e.inputBuffer; const l = ib.getChannelData(0).slice(); take(l, ib.numberOfChannels > 1 ? ib.getChannelData(1).slice() : l); };
          r.sp = sp; r.engine = "script";
        }
        // The timeline clock of the take: position p0 at ac time `base`. Capture starts now; the count-in (or a punch-in's
        // pre-roll) is the stretch before the take's start, and is cut off when the take is kept.
        const tp = S.tempo || {}, beat = 60 / clickBpm();
        const cin = punch ? 0 : clamp(Math.round(Number(tp.countIn) || 0), 0, 4) * 4 * beat;
        const pre = punch ? Math.min(punch.a, clamp(Number(tp.preroll) || 0, 0, 10)) : 0;
        r.capStart = ac.currentTime;
        r.base = r.capStart + 0.1;
        r.p0 = r.at - cin - pre;
        r.keepFrom = r.at;
        r.clock = { from: r.p0, to: Infinity, base: r.base, key: `rec${Math.round(r.capStart * 1000)}` };
        r.counting = cin > 0;
        rec = r;
        if (punch) {
          // hear the project from the pre-roll on, in step with the take
          const total = projectDur();
          if (r.p0 < total - 0.01) {
            playStart = r.p0; playMode = { kind: "all", a: 0, b: 0 };
            iters = [mkIter(r.p0, total, r.base)];
            playing = true;
          }
        }
        root.classList.add("is-recording"); recEl.hidden = false;
        refreshTransport(); refreshInfo(); kick();
        startMetro();
        announce(punch ? `Punch-in: playing from ${fmtTime(r.p0)}, recording replaces ${fmtTime(punch.a)} to ${fmtTime(punch.b)} on ${trackById(punch.trackId).name}. It stops by itself.` : cin ? `Count-in: ${Math.round(cin / beat)} beats, then recording. Press Shift R to stop.` : "Recording. Press Shift R or the record button to stop.");
      } finally { recStarting = false; }
    }
    let recStarting = false;
    let recModule = null; // the promise of audioWorklet.addModule, once per audio context
    async function recWorklet() {
      if (!ac.audioWorklet || typeof AudioWorkletNode !== "function") return null;
      try {
        if (!recModule || recModule.ac !== ac) { const url = SELF_URL || new URL("editors/audio.js", document.baseURI).href; recModule = { ac, p: ac.audioWorklet.addModule(url) }; }
        await recModule.p;
        return new AudioWorkletNode(ac, "oxi-audio-rec", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: "explicit", channelInterpretation: "speakers" });
      } catch { recModule = null; return null; }
    }
    /** Where the take is on the timeline now (from its clock), or null before it has one. */
    const recPos = (r) => (r && ac && r.base != null ? r.p0 + (ac.currentTime - r.base) : null);
    function drawRec() {
      if (!rec) return;
      const pos = recPos(rec);
      if (pos != null && pos < rec.keepFrom) recTime.textContent = rec.punch ? `Pre-roll ${(rec.keepFrom - pos).toFixed(1)}` : `Count-in ${Math.ceil((rec.keepFrom - pos) * clickBpm() / 60)}`;
      else recTime.textContent = fmtTime(pos != null ? Math.max(0, pos - rec.keepFrom) : rec.frames / rec.sr, 1);
      const db = linToDb(rec.peak);
      recBar.style.width = `${clamp(((db + 60) / 60) * 100, 0, 100)}%`;
      recLvl.classList.toggle("is-clip", performance.now() - rec.clipAt < 1500);
      recLvl.setAttribute("aria-valuenow", Number.isFinite(db) ? db.toFixed(0) : "-60");
    }
    async function stopRecording() {
      const r = rec;
      if (!r) return;
      rec = null;
      if (r.wk) {
        // the processor sends what it still holds, then { last }: wait for it (at most half a second)
        await new Promise((res) => { r.onLast = res; try { r.wk.port.postMessage("stop"); } catch { res(); } setTimeout(res, 500); });
      }
      r.done = true;
      if (r.sp) r.sp.onaudioprocess = null;
      for (const n of [r.node, r.sp, r.wk, r.sink]) { if (!n) continue; try { n.disconnect(); } catch { /* gone */ } }
      if (r.wk) r.wk.port.onmessage = null;
      r.stream.getTracks().forEach((t) => t.stop());
      root.classList.remove("is-recording"); recEl.hidden = true;
      if (r.punch && playing) { stopNodes(); playing = false; playPos = r.punch.b; }
      stopMetro();
      refreshTransport(); refreshInfo();
      // keep the frames from the take's start (after the count-in or pre-roll) up to its end (a punch-in's range end)
      const fOf = (T) => Math.round((T - r.p0 + r.base - r.capStart) * r.sr);
      const k0 = clamp(fOf(r.keepFrom), 0, r.frames), k1 = clamp(r.punch ? fOf(r.punch.b) : r.frames, k0, r.frames);
      const n = k1 - k0;
      if (n < r.sr * 0.05) { toast(r.punch ? "The punch-in stopped before its range began, so nothing was replaced." : "The recording was too short to keep."); return; }
      const cat = (parts) => { const out = new Float32Array(n); let o = 0; for (const p of parts) { const a = Math.max(0, k0 - o), b = Math.min(p.length, k1 - o); if (b > a) out.set(p.subarray(a, b), o + a - k0); o += p.length; if (o >= k1) break; } return out; };
      const chans = r.stereo ? [cat(r.L), cat(r.R)] : [cat(r.L)];
      let buf = new AudioBuffer({ length: n, numberOfChannels: chans.length, sampleRate: r.sr });
      chans.forEach((d, i) => buf.copyToChannel(d, i));
      if (r.sr !== SR) {
        const oc = new OfflineAudioContext(chans.length, Math.max(1, Math.round((n * SR) / r.sr)), SR);
        const s = oc.createBufferSource(); s.buffer = buf; s.connect(oc.destination); s.start(0);
        buf = await oc.startRendering();
      }
      if (!alive) return;
      const n2 = Object.values(S.sources).filter((x) => /^Recording \d+/.test(x.name)).length + 1;
      const name = r.punch ? `Punch-in ${n2}.wav` : `Recording ${n2}.wav`;
      const outCh = []; for (let ch = 0; ch < buf.numberOfChannels; ch++) outCh.push(buf.getChannelData(ch));
      const { id, meta } = registerSource(name, buf, encodeWav(outCh, SR, 24));
      meta.name = name;
      let clipId = null;
      if (r.punch && trackById(r.punch.trackId)) {
        const { a, trackId } = r.punch, b = a + buf.duration;
        edit("Punch-in", () => {
          S.sources[id] = meta;
          const t = trackById(trackId);
          if (!t) return;
          splitTrackAt(t, a); splitTrackAt(t, b);
          t.clips = t.clips.filter((c) => !(c.start >= a - EPS && clipEnd(c) <= b + EPS));
          const c = makeClip(id, a);
          t.clips.push(c); clipId = c.id; sel.track = t.id; sel.range = null;
        });
        if (clipId) selectClips([clipId], false);
        ensureVisible(a);
        announce(`Punch-in: replaced ${fmtTime(a)} to ${fmtTime(b)} with the new take`);
        return;
      }
      edit("Record", () => {
        S.sources[id] = meta;
        const t = addTrack(`Recording ${n2}`);
        const c = makeClip(id, r.at);
        t.clips.push(c); clipId = c.id; sel.track = t.id;
        if (S.name === "Untitled project") S.name = `Recording ${n2}`;
      });
      selectClips([clipId], false);
      ensureVisible(r.at + buf.duration);
      announce(`Recorded ${fmtDur(buf.duration)} on a new track`);
    }

    /* ---------------------------------------------------------- metronome: clicks on the beat grid while playing and
     *      recording, the count-in before a take, and a click track (a real clip) for the export */
    const clickBpm = () => (S.tempo && S.tempo.bpm > 0 ? S.tempo.bpm : 120); // 120 BPM until a tempo is set or detected
    const clickOff = () => (S.tempo && S.tempo.bpm > 0 ? S.tempo.offset || 0 : 0);
    /** Beats in [t0, t1] on the click grid (negative times too: a count-in runs before the take): [t, accented]. */
    function clickBeats(t0, t1) {
      const beat = 60 / clickBpm(), off = clickOff(), out = [];
      for (let k = Math.ceil((t0 - off) / beat - 1e-9); out.length < 2000; k++) { const t = off + k * beat; if (t > t1) break; out.push([t, ((k % 4) + 4) % 4 === 0]); }
      return out;
    }
    /** One click: a 30 ms tone burst, 1.5 kHz on the bar's first beat, 1 kHz on the others. */
    function clickSamples(sr, accent) {
      const n = Math.round(sr * 0.03), d = new Float32Array(n), f = accent ? 1500 : 1000, amp = accent ? 0.9 : 0.6;
      for (let i = 0; i < n; i++) { const t = i / sr; d[i] = amp * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 160) * Math.min(1, i / 24); }
      return d;
    }
    const clickBufs = new Map();
    function clickBuf(sr, accent) {
      const k = `${sr}|${accent ? 1 : 0}`;
      let b = clickBufs.get(k);
      if (!b) { b = new AudioBuffer({ length: Math.round(sr * 0.03), numberOfChannels: 1, sampleRate: sr }); b.copyToChannel(clickSamples(sr, accent), 0); clickBufs.set(k, b); }
      return b;
    }
    let metro = null; // { timer, gain, done: Set, srcs: [] }
    // the tick also runs through a punch-in without clicks: it stops the take at the range end
    const clicksWanted = () => (rec ? !!(rec.counting || S.tempo.click) : !!(S.tempo && S.tempo.click && playing && !shuttle));
    const metroWanted = () => clicksWanted() || !!(rec && rec.punch);
    /** The timeline clocks that sound now: pos = from + (ac time − base). */
    function metroClocks() {
      if (rec && rec.clock) return [rec.clock];
      if (playing && !shuttle) return iters.map((it) => ({ from: it.from, to: it.to, base: it.base, key: `it${Math.round(it.base * 1000)}` }));
      return [];
    }
    function startMetro() {
      if (!ac || metro || !metroWanted()) return;
      const gain = ac.createGain();
      gain.connect(masterBus);
      metro = { gain, done: new Set(), srcs: [], timer: setInterval(metroTick, 40) };
      metroTick();
    }
    function stopMetro() {
      if (!metro) return;
      clearInterval(metro.timer);
      for (const sN of metro.srcs) { try { sN.stop(); sN.disconnect(); } catch { /* done */ } }
      try { metro.gain.disconnect(); } catch { /* gone */ }
      metro = null;
    }
    function metroTick() {
      if (!metro) return;
      if (!alive || !ac || !metroWanted()) { stopMetro(); return; }
      const now = ac.currentTime, ahead = 0.25;
      metro.gain.gain.value = dbToLin(clamp(Number(S.tempo.clickDb) || 0, -40, 6));
      // a punch-in or a count-in only clicks before the take starts, unless the click is on
      const onlyBefore = rec && !S.tempo.click ? rec.keepFrom : Infinity;
      for (const c of clicksWanted() ? metroClocks() : []) {
        const t0 = c.from + Math.max(0, now - c.base), t1 = Math.min(c.to, onlyBefore - 0.001, c.from + (now + ahead - c.base));
        if (!(t1 > t0 - 0.01)) continue;
        for (const [t, acc] of clickBeats(t0 - 0.01, t1)) {
          const key = `${c.key}|${Math.round(t * 1000)}`;
          if (metro.done.has(key)) continue;
          const at = c.base + (t - c.from);
          if (at < now - 0.01) continue;
          metro.done.add(key);
          const src = ac.createBufferSource();
          src.buffer = clickBuf(ac.sampleRate, acc);
          src.connect(metro.gain);
          src.start(Math.max(now, at));
          metro.srcs.push(src);
          src.onended = () => { const i = metro ? metro.srcs.indexOf(src) : -1; if (i >= 0) metro.srcs.splice(i, 1); try { src.disconnect(); } catch { /* gone */ } };
        }
      }
      if (metro.done.size > 4000) metro.done.clear();
      if (rec) {
        const pos = recPos(rec);
        if (rec.counting && pos != null && pos >= rec.keepFrom) { rec.counting = false; announce("Recording"); }
        if (rec.punch && pos != null && pos >= rec.punch.b + 0.05) stopRecording();
      }
    }
    /** A click track: the metronome as a clip on its own track, over the whole project (8 bars when it is empty). */
    function makeClickTrack() {
      const beat = 60 / clickBpm(), dur = Math.max(hasClips() ? projectDur() : 0, 32 * beat);
      const n = Math.ceil(dur * SR), d = new Float32Array(n);
      const hi = clickSamples(SR, true), lo = clickSamples(SR, false);
      for (const [t, acc] of clickBeats(0, dur)) { const s0 = Math.round(t * SR), src = acc ? hi : lo; for (let i = 0; i < src.length && s0 + i < n; i++) if (s0 + i >= 0) d[s0 + i] += src[i]; }
      const buf = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: SR });
      buf.copyToChannel(d, 0);
      const name = `Click ${+clickBpm().toFixed(2)} BPM.wav`;
      const { id, meta } = registerSource(name, buf, encodeWav([d], SR, 16));
      meta.name = name;
      let clipId = null;
      edit("Make a click track", () => { S.sources[id] = meta; const t = addTrack(`Click ${+clickBpm().toFixed(1)} BPM`); const c = makeClip(id, 0); t.clips.push(c); clipId = c.id; sel.track = t.id; });
      if (clipId) selectClips([clipId], false);
      announce(`Click track at ${+clickBpm().toFixed(1)} BPM added`);
    }
    function opPunchIn() {
      if (!rangeOk()) { toast("Select the part to record over first: drag across it on its track."); return; }
      const t = sel.track && !sel.rangeAll ? trackById(sel.track) : S.tracks.length === 1 ? S.tracks[0] : null;
      if (!t) { toast("Punch-in records over one track: drag the range on that track (not with Shift)."); return; }
      startRecording({ punch: { a: sel.range.a, b: sel.range.b, trackId: t.id } });
    }
    function recordingSection() {
      const tp = () => S.tempo;
      return sec("Recording and metronome",
        check("Click (metronome) while playing and recording", () => !!tp().click, (on) => { tp().click = on; }, "params", `On the beat grid, at ${tp().bpm > 0 ? `${+tp().bpm.toFixed(1)} BPM` : "120 BPM until you set or detect a tempo"}. The click is not in the export.`),
        slider({ label: "Click volume", min: -30, max: 6, step: 1, def: -6, get: () => tp().clickDb, set: (v) => { tp().clickDb = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: "clickdb" }),
        choice("Count-in before recording", [["0", "Off"], ["1", "1 bar"], ["2", "2 bars"]], () => String(tp().countIn || 0), (v) => { tp().countIn = Number(v); }),
        choice("Pre-roll before a punch-in", [["0", "None"], ["1", "1 s"], ["2", "2 s"], ["4", "4 s"]], () => String(tp().preroll == null ? 2 : tp().preroll), (v) => { tp().preroll = Number(v); }),
        el("div", { class: "ed-audio-acts" }, act("Make a click track", "metro", makeClickTrack)),
        note("Punch-in: select a range on a track and choose Punch in. The project plays from the pre-roll and the new take replaces just that range."));
    }

    /* ---------------------------------------------------------- editing commands */
    function opSplit() {
      const t = playPos;
      let made = [];
      const done = edit("Split", () => {
        const picked = selectedClips();
        const tracks = picked.length ? [...new Set(picked.map((p) => p.track))] : sel.track && trackById(sel.track) ? [trackById(sel.track)] : S.tracks;
        for (const tr of tracks) {
          for (const c of [...tr.clips]) {
            if (picked.length && !sel.clips.has(c.id)) continue;
            if (t > c.start + MIN_CLIP && t < clipEnd(c) - MIN_CLIP) { const r = splitClip(tr, c, t); if (r) made.push(r.id); }
          }
        }
      });
      if (!done) { toast("Move the playhead onto a clip, then split."); return; }
      sel.clips = new Set(made); sel.range = null;
      changed("structure"); renderInspector(true);
      announce("Split");
    }
    /** Delete the selected clips; with `ripple`, the later clips on each track move left to close the gap. */
    function opDelete(ripple) {
      if (ripple === true && sel.clips.size && !sel.marker) {
        const ids = new Set(sel.clips);
        edit("Delete and close gap", () => {
          for (const t of S.tracks) {
            const gone = t.clips.filter((c) => ids.has(c.id)).map((c) => [c.start, clipEnd(c)]).sort((a, b) => a[0] - b[0]);
            if (!gone.length) continue;
            const spans = [];
            for (const g of gone) { const l = spans[spans.length - 1]; if (l && g[0] <= l[1] + EPS) l[1] = Math.max(l[1], g[1]); else spans.push([...g]); }
            t.clips = t.clips.filter((c) => !ids.has(c.id));
            for (const c of t.clips) { let sh = 0; for (const [a, b] of spans) if (a < c.start - EPS) sh += Math.min(b, c.start) - a; c.start = Math.max(0, c.start - sh); }
          }
        });
        sel.clips.clear(); renderInspector(true); announce("Deleted and closed the gap");
        return;
      }
      if (sel.marker) {
        const id = sel.marker;
        edit("Delete marker", () => { S.markers = S.markers.filter((m) => m.id !== id); });
        sel.marker = null; renderInspector(true);
        return;
      }
      if (sel.clips.size) {
        const ids = new Set(sel.clips);
        edit("Delete clips", () => { for (const t of S.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id)); });
        sel.clips.clear(); renderInspector(true); announce("Deleted");
      } else if (rangeOk()) {
        const { a, b } = sel.range, ids = affectedTracks();
        edit("Delete range", () => removeRange(ids, a, b, true));
        sel.range = null; playPos = Math.min(playPos, a); renderInspector(true); markDirty(); announce("Deleted selection");
      }
    }
    function opSilenceRange() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = affectedTracks();
      edit("Silence range", () => removeRange(ids, a, b, false));
    }
    function opCopy(cut) {
      if (sel.clips.size) {
        const picked = selectedClips();
        const t0 = Math.min(...picked.map((p) => p.clip.start));
        clipboard = { kind: "clips", items: picked.map((p) => ({ ti: S.tracks.indexOf(p.track), clip: Object.assign(clone(p.clip), { start: p.clip.start - t0 }) })) };
      } else if (rangeOk()) {
        const { a, b } = sel.range, ids = affectedTracks();
        clipboard = { kind: "range", len: b - a, tis: ids.map((id) => S.tracks.findIndex((t) => t.id === id)), tracks: extractRange(ids, a, b) };
      } else return false;
      refreshInfo();
      if (cut !== true) toast("Copied");
      return true;
    }
    function opCut() { if (opCopy(true)) opDelete(); }
    function opPaste() {
      if (!clipboard) return;
      const t = playPos;
      let made = [];
      edit("Paste", () => {
        const baseTi = sel.track ? Math.max(0, S.tracks.findIndex((x) => x.id === sel.track)) : null;
        const tiOf = (ti, first) => (baseTi == null ? ti : baseTi + (ti - first));
        const place = (clips, ti) => {
          while (S.tracks.length <= ti) addTrack();
          for (const c of clips) { const n = clone(c); n.id = uid("c"); n.start = t + c.start; S.tracks[ti].clips.push(n); made.push(n.id); }
        };
        if (clipboard.kind === "range") {
          const first = Math.min(...clipboard.tis);
          const ids = clipboard.tis.map((ti) => { const tt = tiOf(ti, first); while (S.tracks.length <= tt) addTrack(); return S.tracks[tt].id; });
          insertGap(ids, t, clipboard.len);
          clipboard.tracks.forEach((clips, i) => place(clips, tiOf(clipboard.tis[i], first)));
        } else {
          const first = Math.min(...clipboard.items.map((i) => i.ti));
          for (const it of clipboard.items) place([it.clip], tiOf(it.ti, first));
        }
      });
      sel.clips = new Set(made); sel.range = null;
      changed("structure"); renderInspector(true); announce("Pasted");
    }
    function opDuplicate() {
      const picked = selectedClips();
      if (!picked.length) return;
      const t0 = Math.min(...picked.map((p) => p.clip.start)), t1 = Math.max(...picked.map((p) => clipEnd(p.clip)));
      const made = [];
      edit("Duplicate", () => {
        for (const p of picked) { const n = clone(p.clip); n.id = uid("c"); n.start = p.clip.start + (t1 - t0); p.track.clips.push(n); made.push(n.id); }
      });
      sel.clips = new Set(made);
      changed("structure"); renderInspector(true);
    }
    function opTrimToSelection() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = S.tracks.map((t) => t.id);
      edit("Trim to selection", () => { removeRange(ids, b, 1e9, false); removeRange(ids, 0, a, true); });
      sel.range = null; playPos = 0; view.t0 = 0; renderInspector(true); markDirty();
    }
    function opMarker() {
      const id = uid("m");
      edit("Add marker", () => { S.markers.push({ id, t: playPos, label: `Marker ${S.markers.length + 1}` }); }, { kind: "params" });
      sel.marker = id; sel.clips.clear(); sel.range = null;
      renderInspector(true); markDirty();
      toast("Marker added. Double-click it on the ruler to rename.");
    }
    function renameMarker(id) {
      const m = S.markers.find((x) => x.id === id);
      if (!m) return;
      askText("Rename marker", "Marker label", m.label).then((v) => { if (v != null) edit("Rename marker", () => { m.label = v.trim().slice(0, 40); }, { kind: "params" }); });
    }
    function selectAll() {
      const ids = [];
      for (const t of S.tracks) for (const c of t.clips) ids.push(c.id);
      selectClips(ids, false);
    }

    /* ---------------------------------------------------------- keyboard */
    const inField = (t) => t && (t.tagName === "INPUT" && !["range", "checkbox", "button"].includes(t.type) || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    function onKey(e) {
      if (!alive || !root.isConnected || !root.offsetParent) return;
      if (document.querySelector("dialog[open].ed-audio-dlg")) return;
      if (inField(e.target)) return;
      if (e.target && e.target.classList && e.target.classList.contains("ed-audio-cnav") && !e.metaKey && !e.ctrlKey && clipNavKey(e)) { e.preventDefault(); return; }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      const lk = k.length === 1 ? k.toLowerCase() : k;
      const stepT = (e.shiftKey ? 10 : 1) * (e.altKey ? 1 : 10) / view.pps;
      let handled = true;
      if (mod && lk === "z") { e.shiftKey ? redo() : undo(); }
      else if (mod && lk === "y") redo();
      else if (mod && lk === "a") selectAll();
      else if (mod && lk === "c") { if (!opCopy()) handled = false; }
      else if (mod && lk === "x") { if (!(sel.clips.size || rangeOk())) handled = false; else opCut(); }
      else if (mod && lk === "d") opDuplicate();
      else if (mod && lk === "e") openExport();
      else if (mod && lk === "o") fileInput.click();
      else if (mod && lk === "v") handled = false; // the paste event handles it
      else if (mod) handled = false;
      else if (k === " " ) { e.shiftKey ? play("selection") : togglePlay(); }
      else if (k === "Home") { seek(0); ensureVisible(0); }
      else if (k === "End") { seek(projectDur()); ensureVisible(projectDur()); }
      else if (lk === "j") { if (!e.repeat) shuttleKey(-1); }
      else if (lk === "k") { kHeld = true; if (playing) pause(); }
      else if (lk === "l" && e.shiftKey) toggleLoop();
      else if (lk === "l") { if (!e.repeat) shuttleKey(1); }
      else if (lk === "s") opSplit();
      else if (k === "Delete" || k === "Backspace") opDelete(e.shiftKey);
      else if (lk === "h" && e.shiftKey) openHistory();
      else if (lk === "e") setTool("env");
      else if (lk === "b" && sel.clips.size) { const on = !selectedClips()[0].clip.bypass; edit(on ? "Bypass effects" : "Effects back on", () => eachClip((c) => { c.bypass = on; }), { kind: "params" }); announce(on ? "Effects bypassed: you hear the original" : "Effects on"); }
      else if (lk === "m" && e.shiftKey) { if (rangeOk()) opAddRegion(); else toast("Select a range first, then add it as a region."); }
      else if (lk === "m") opMarker();
      else if (lk === "r" && e.shiftKey) toggleRecord();
      else if (lk === "g") toggleSpec();
      else if (lk === "x") toggleMixer();
      else if (lk === "i" && rangeOk()) opSplitRange();
      else if (lk === "v") setTool("move");
      else if (lk === "r") setTool("range");
      else if (lk === "n") { view.snap = !view.snap; refreshTransport(); }
      else if (lk === "f") fitView();
      else if (k === "+" || k === "=") zoomStep(1);
      else if (k === "-" || k === "_") zoomStep(-1);
      else if (k === "[") { const b = rangeOk() ? sel.range.b : Math.max(playPos + 1, projectDur()); sel.range = { a: Math.min(playPos, b - 0.01), b }; sel.clips.clear(); renderInspector(true); markDirty(); refreshInfo(); }
      else if (k === "]") { const a = rangeOk() ? sel.range.a : 0; sel.range = { a: Math.min(a, playPos - 0.01), b: playPos }; sel.clips.clear(); renderInspector(true); markDirty(); refreshInfo(); }
      else if (k === "ArrowLeft") { seek(Math.max(0, getPos() - stepT)); ensureVisible(playPos); }
      else if (k === "ArrowRight") { seek(getPos() + stepT); ensureVisible(playPos); }
      else if (k === "?" || (k === "/" && e.shiftKey)) openDlg(shortcutsDlg);
      else if (k === "Escape") {
        if (menuEl) closeMenu();
        else if (sheetOpen) toggleSheet(false);
        else if (sel.clips.size || sel.range || sel.marker || drag) { if (drag) { drag = null; snapGuide = null; } sel.track = null; syncRows(); clearSelection(); } // one Esc drops the whole selection, so a second Esc leaves
        else if (playing) pause();
        else if (sel.track && trackById(sel.track)) { sel.track = null; syncRows(); renderInspector(true); markDirty(); announce("Project settings"); }
        else handled = false; // nothing to dismiss: the shell leaves the editor
      }
      else handled = false;
      if (handled) e.preventDefault();
    }
    listen(window, "keydown", onKey, true); // capture: runs before the shell's Esc handler, which only leaves when Esc was not handled
    listen(window, "keyup", (e) => { if (e.key === "k" || e.key === "K") kHeld = false; });
    listen(window, "blur", () => { kHeld = false; });
    listen(window, "paste", (e) => {
      if (!root.isConnected || !root.offsetParent || inField(e.target)) return;
      const files = Array.from(e.clipboardData ? e.clipboardData.files : []);
      if (files.length) { if (shellFiles) return; e.preventDefault(); importFiles(files); return; }
      if (clipboard) { e.preventDefault(); opPaste(); }
    });
    const shellFiles = typeof ctx.acceptFiles === "function";
    // Files wait for start-up: one that landed while the last session was still being read would be mixed into it or saved over it.
    let boot = Promise.resolve();
    if (shellFiles) { try { ctx.acceptFiles((files) => { const go = () => { if (root.isConnected) importFiles(Array.from(files || [])); }; boot.then(go, go); }); } catch { /* old shell */ } }
    listen(window, "dragover", (e) => { if (!shellFiles && hasFiles(e) && root.offsetParent) { e.preventDefault(); root.classList.add("is-drop"); } });
    listen(window, "dragleave", (e) => { if (e.target === document.documentElement || !e.relatedTarget) root.classList.remove("is-drop"); });
    listen(window, "drop", (e) => {
      root.classList.remove("is-drop");
      if (shellFiles || !hasFiles(e) || !root.offsetParent) return;
      e.preventDefault();
      importFiles(Array.from(e.dataTransfer.files));
    });
    listen(window, "beforeunload", () => { if (persistTimer) { clearTimeout(persistTimer); persistNow(); } });
    nameInput.addEventListener("input", () => { S.name = nameInput.value.slice(0, 80); persistSoon(); });
    nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") nameInput.blur(); });
    nameInput.addEventListener("change", () => edit("Rename project", () => { S.name = nameInput.value.trim().slice(0, 80) || "Untitled project"; }, { kind: "params" }));
    masterRange.addEventListener("input", () => edit("Master volume", () => { S.masterDb = Number(masterRange.value); }, { key: "master", kind: "params" }));
    const resetMaster = () => { masterRange.value = "0"; masterRange.dispatchEvent(new Event("input")); };
    masterRange.addEventListener("dblclick", resetMaster);
    onDouble(masterRange.parentNode.querySelector("svg") || masterRange, resetMaster);
    fileInput.addEventListener("change", () => { const f = Array.from(fileInput.files || []); fileInput.value = ""; if (f.length) importFiles(f); });
    listen(document, "visibilitychange", () => { if (document.hidden && persistTimer) { clearTimeout(persistTimer); persistNow(); } });
    // Click on the empty area of the editor to give it keyboard focus without stealing from inputs.
    root.addEventListener("pointerdown", (e) => { if (!inField(e.target) && !e.target.closest("dialog")) { /* focus handled by lane handlers */ } });

    /* ---------------------------------------------------------- dialogs */
    let sheetOpen = false;
    function toggleSheet(force) {
      sheetOpen = force == null ? !sheetOpen : force;
      root.classList.toggle("is-sheet", sheetOpen);
      if (btns.insp) btns.insp.setAttribute("aria-pressed", String(sheetOpen));
    }
    function makeDlg(title, ...kids) {
      const closeB = el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": "Close", onClick: () => d.close() }, icon("close"));
      const d = el("dialog", { class: "ed-audio-dlg", "aria-label": title },
        el("div", { class: "ed-audio-dlg__h" }, el("h2", { text: title }), closeB), ...kids);
      d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
      dlgHost.append(d);
      return d;
    }
    function openDlg(d) { try { d.showModal(); } catch { d.setAttribute("open", ""); } }
    function askText(title, label, value) {
      return new Promise((resolve) => {
        const input = el("input", { type: "text", class: "ed-audio-in", value, maxlength: "60", "aria-label": label });
        const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "OK" });
        const cancel = el("button", { type: "button", class: "ed-audio-btn", text: "Cancel", onClick: () => d.close() });
        const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" }, el("label", { class: "ed-audio-fld" }, el("span", { text: label }), input), el("div", { class: "ed-audio-dlg__f" }, cancel, ok));
        const d = makeDlg(title, form);
        let result = null;
        form.addEventListener("submit", () => { result = input.value; });
        d.addEventListener("close", () => { d.remove(); resolve(result); });
        openDlg(d);
        input.select();
      });
    }
    function openSilence() {
      const def = rangeOk() ? sel.range.b - sel.range.a : 1;
      const at = rangeOk() ? sel.range.a : playPos;
      const input = el("input", { type: "number", class: "ed-audio-in", min: "0.01", max: "600", step: "0.01", value: def.toFixed(2), "aria-label": "Silence length in seconds" });
      const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "Insert silence" });
      const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" },
        el("p", { class: "ed-audio-note", text: `Opens a gap of silence at ${fmtTime(at)} on ${rangeOk() && sel.track && !sel.rangeAll ? "the selected track" : "every track"} and pushes what follows later.` }),
        el("label", { class: "ed-audio-fld" }, el("span", { text: "Length (seconds)" }), input),
        el("div", { class: "ed-audio-dlg__f" }, el("button", { type: "button", class: "ed-audio-btn", text: "Cancel", onClick: () => d.close() }), ok));
      const d = makeDlg("Insert silence", form);
      let go = false;
      form.addEventListener("submit", () => { go = true; });
      d.addEventListener("close", () => {
        const len = clamp(Number(input.value) || 0, 0, 600);
        if (go && len > 0) { const ids = affectedTracks(); edit("Insert silence", () => insertGap(ids, at, len)); }
        d.remove();
      });
      openDlg(d); input.select();
    }
    const SHORTCUTS = [
      ["Playback", [["Space", "Play / pause"], ["⇧ Space", "Play the selection"], ["K", "Pause"], ["L", "Play. Press again for 2×, then 4× (tape-style, the pitch follows)"], ["J", "Play backwards. Press again for 2×, then 4×"], ["K + J / K + L", "Step back / forward one frame (1/30 s)"], ["Home / End", "Go to start / end"], ["← / →", "Move the playhead (⇧ ×10, ⌥ fine)"], ["⇧ L", "Loop on / off"]]],
      ["Editing", [["S", "Split at the playhead"], ["⌫ / Delete", "Delete clip, range (closes the gap) or marker"], ["⇧⌫", "Delete the clip and close the gap (ripple)"], [`${MOD}D`, "Duplicate clip"], [`${MOD}X / C / V`, "Cut / copy / paste"], [`${MOD}A`, "Select all clips"], ["[ / ]", "Set range start / end at the playhead"], ["I", "Split the range into its own clips"], ["M", "Add a marker"], ["⇧M", "Add the range as a region"], [`${MOD}Z / ⇧${MOD}Z / Ctrl+Y`, "Undo / redo"], ["⇧H", "History: go back to any step"], ["B", "Bypass the clip's effects (compare)"]]],
      ["View and tools", [["V / R / E", "Move, range or volume-line tool"], ["N", "Snap on / off (hold ⌥ to skip once)"], ["+ / −", "Zoom in / out"], [`${MOD}scroll or pinch`, "Zoom at the pointer"], ["Shift+scroll", "Scroll sideways"], ["F", "Fit the project in view"], ["G", "Spectrogram / waveform"], ["X", "Mixer: faders, pan, meters"], ["⇧R", "Record from the microphone / stop"], [`${MOD}E`, "Export"], [`${MOD}O`, "Add audio"], ["?", "This list"]]],
      ["Clips by keyboard", [["Tab", "Reach the clips of each track"], ["← / →", "Previous / next clip (Home / End: first / last)"], ["↑ / ↓", "The nearest clip on the track above / below"], ["Enter", "Select the clip (⇧ adds it)"], ["⌥← / ⌥→", "Nudge the selected clips 0.1 s (⇧ for 1 s)"], ["⌥↑ / ⌥↓", "Move them to the track above / below"], [`${MOD}drag`, "Box-select clips (or drag below the tracks)"], ["dB pill", "Drag it on a selected clip for clip gain (⌥-click resets)"]]],
    ];
    const GESTURES = [
      ["Timeline", [["Tap", "Select a clip, or move the playhead on the ruler"], ["Hold, then drag", "Select a time range (cut, copy, fade, clean up part of a clip)"], ["Drag a selected clip", "Move it. Drag its edges to trim and the dots to fade"], ["Drag on empty space", "Scroll the timeline (with the range tool, select a span)"], ["Pinch", "Zoom the timeline"], ["Long-press", "Open the menu for that spot"], ["Double-tap a track name", "Rename the track"]]],
      ["Volume line", [["Volume tool, then tap a clip", "Add a point"], ["Drag a point", "Turn that moment up or down"], ["Double-tap a point", "Remove it"]]],
      ["Clip gain", [["Drag the dB pill of a selected clip", "Up or down for louder or quieter"], ["Double-tap the pill", "Back to 0 dB"]]],
      ["Sliders", [["Double-tap a slider's name or icon", "Reset it"]]],
      ["Effects", [["Drag a numbered EQ dot", "Shape the sound: sideways for frequency, up and down for gain"], ["Hold and drag over pure noise, then Learn noise", "Teach noise reduction what to remove"]]],
    ];
    const HELP = TOUCH ? GESTURES : SHORTCUTS;
    const shortcutsDlg = makeDlg(TOUCH ? "Touch gestures" : "Keyboard shortcuts",
      el("div", { class: `ed-audio-dlg__b ed-audio-keys${TOUCH ? " ed-audio-keys--touch" : ""}` }, HELP.map(([h, list]) => el("section", {}, el("h3", { text: h }), el("dl", {}, list.flatMap(([k, d]) => [el("dt", {}, TOUCH ? k : k.split(" / ").map((p, i) => [i ? " / " : "", el("kbd", { text: p })])), el("dd", { text: d })]))))));

    /* ---------------------------------------------------------- history */
    const histList = el("ol", { class: "ed-audio-hist", "aria-label": "Steps, oldest first" });
    const histDlg = makeDlg("History",
      el("div", { class: "ed-audio-dlg__b" },
        el("p", { class: "ed-audio-note", text: "Click a step to go back to how the project was right after it. Later steps stay listed until you make a new change." }),
        histList));
    /** Rebuild the history list: Start, every undo step, then the redo steps (greyed). */
    function refreshHistory() {
      if (!histDlg.open) return;
      const n = undoStack.length;
      const rows = [{ label: histBase ? `Start (${histBase} older step${histBase === 1 ? "" : "s"} dropped)` : "Start", i: 0 }];
      undoStack.forEach((u, k) => rows.push({ label: u.label, i: k + 1 }));
      for (let k = redoStack.length - 1, i = n + 1; k >= 0; k--, i++) rows.push({ label: redoStack[k].label, i, redo: true });
      histList.replaceChildren(...rows.map((r) => el("li", {},
        el("button", {
          type: "button", class: `ed-audio-hist__b${r.i === n ? " is-on" : ""}${r.redo ? " is-redo" : ""}`,
          "aria-current": r.i === n ? "step" : null, "data-step": String(r.i),
          onClick: () => { historyGo(r.i); refreshHistory(); },
        }, el("span", { class: "ed-audio-hist__n", text: r.i ? String(r.i + histBase) : "" }), el("span", { text: r.label })))));
      const on = histList.querySelector(".is-on");
      if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest" });
    }
    function openHistory() {
      if (histDlg.open) { histDlg.close(); return; }
      openDlg(histDlg); refreshHistory();
      const on = histList.querySelector(".is-on"); if (on) on.focus();
    }

    /* ---------------------------------------------------------- inspector */
    let inspSig = "";
    let inspCtl = [];
    const sign = (v, d = 1) => `${v > 0 ? "+" : ""}${v.toFixed(d)}`;
    const eachClip = (fn) => selectedClips().forEach(({ clip, track }) => fn(clip, track));
    const firstClip = () => (selectedClips()[0] || {}).clip;
    /** What the shared effect editors (EQ, echo, reverb) work on: the selected clips, or one track (track effects). */
    const CLIP_T = { kind: "clip", first: () => firstClip(), each: (fn) => eachClip(fn) };
    const trackT = (id) => ({ kind: "track", first: () => trackById(id) || {}, each: (fn) => { const t = trackById(id); if (t) fn(t); } });

    function sec(title, ...kids) { return el("section", { class: "ed-audio-sec" }, title ? el("h3", { text: title }) : null, ...kids); }
    function slider({ label, min, max, step, get, set, fmt, def, key, kind, hint, dyn }) {
      const out = el("output", { class: "ed-audio-out" });
      const inp = el("input", { type: "range", min: String(min), max: String(max), step: String(step), class: "ed-audio-range", "aria-label": label, title: TOUCH ? "Double-tap the name to reset" : "Double-click to reset" });
      const refresh = () => {
        const v = get();
        if (dyn) inp.max = String(dyn());
        if (document.activeElement !== inp) inp.value = String(v);
        out.textContent = fmt(v);
      };
      inp.addEventListener("input", () => edit(label, () => set(Number(inp.value)), { key: key || `insp:${label}:${inspSig}`, kind }));
      const reset = () => { inp.value = String(def); inp.dispatchEvent(new Event("input")); };
      inp.addEventListener("dblclick", reset);
      inspCtl.push({ refresh });
      refresh();
      const head = el("span", { class: "ed-audio-fld__h" }, el("span", { text: label }), out);
      onDouble(head, reset);
      return el("label", { class: "ed-audio-fld" }, head, inp, hint ? el("small", { text: hint }) : null);
    }
    function check(label, get, set, kind, hint) {
      const inp = el("input", { type: "checkbox", "aria-label": label });
      inp.addEventListener("change", () => edit(label, () => set(inp.checked), { kind: kind || "structure" }));
      const refresh = () => { inp.checked = !!get(); };
      inspCtl.push({ refresh }); refresh();
      return el("label", { class: "ed-audio-chk" }, inp, el("span", {}, label, hint ? el("small", { text: hint }) : null));
    }
    function timeField(label, get, set, kind) {
      const inp = el("input", { type: "text", class: "ed-audio-in", inputmode: "decimal", spellcheck: "false", "aria-label": label });
      const refresh = () => { if (document.activeElement !== inp) inp.value = fmtTime(get(), 3); };
      inp.addEventListener("change", () => {
        const v = parseTime(inp.value);
        if (isNaN(v) || v < 0) { toast("Use a time like 1:23.5 or 83.5"); refresh(); return; }
        if (kind === "sel") { set(v); markDirty(); refreshInfo(); renderInspector(false); }
        else edit(label, () => set(v), { kind: kind || "structure" });
        inp.value = fmtTime(get(), 3);
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
      inspCtl.push({ refresh }); refresh();
      return el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: label })), inp);
    }
    const act = (text, ic, fn, cls) => el("button", { type: "button", class: `ed-audio-btn ed-audio-btn--text ${cls || ""}`, onClick: fn }, ic ? icon(ic) : null, el("span", { text }));

    function choice(label, opts, get, set, kind) {
      const s = el("select", { class: "ed-audio-in", "aria-label": label }, opts.map(([v, t]) => el("option", { value: v, text: t })));
      s.addEventListener("change", () => edit(label, () => set(s.value), { kind: kind || "params" }));
      const refresh = () => { if (document.activeElement !== s) s.value = get(); };
      inspCtl.push({ refresh }); refresh();
      return el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: label })), s);
    }
    const note = (text) => el("p", { class: "ed-audio-note", text });

    function rangePanel() {
      return sec("Selection",
        el("div", { class: "ed-audio-two" },
          timeField("Start", () => sel.range ? sel.range.a : 0, (v) => { sel.range.a = Math.min(v, sel.range.b - 0.002); }, "sel"),
          timeField("End", () => sel.range ? sel.range.b : 0, (v) => { sel.range.b = Math.max(v, sel.range.a + 0.002); }, "sel")),
        el("div", { class: "ed-audio-acts" },
          act("Play", "play", () => play("selection")), act("Loop", "loop", () => { if (!view.loop) toggleLoop(); else play(); }),
          act("Cut", "cut", opCut), act("Copy", "copy", opCopy), act("Delete", "trash", opDelete),
          act("Silence it", "silence", opSilenceRange), act("Trim to it", "trim", opTrimToSelection),
          act("Split into clips", "split", opSplitRange), act("Fade in", null, () => opFadeRange(true)), act("Fade out", null, () => opFadeRange(false)),
          act("Learn noise", "wand", opLearnNoise), act("Shorten pauses…", null, () => openTruncate(true)), act("Add region", "region", opAddRegion),
          act("Punch in (record over it)", "punch", opPunchIn)),
        note(sel.track && !sel.rangeAll ? (TOUCH ? "Applies to the selected track." : "Applies to the selected track. Shift-drag selects every track.") : "Applies to every track."),
        note("To clean up or EQ just this part, choose Split into clips: the part becomes its own clip with its own effects."));
    }

    /* ---- EQ: six bands with a response curve; drag the dots, or pick a band and use the sliders */
    let eqBand = 1;
    const BAND_NAMES = ["Low cut", "Bass", "Low mid", "High mid", "Treble", "High cut"];
    const EQ_PRESETS = [
      ["", "Presets…", null],
      ["flat", "Flat", () => {}],
      ["voice", "Voice clarity", (b) => { b[0].on = true; b[0].f = 80; b[1].g = -2; b[2].f = 300; b[2].g = -3; b[3].f = 3000; b[3].g = 3; b[4].f = 10000; b[4].g = 2; }],
      ["rumble", "Reduce rumble", (b) => { b[0].on = true; b[0].f = 100; }],
      ["mud", "Less boomy (de-mud)", (b) => { b[2].f = 300; b[2].q = 1.2; b[2].g = -5; }],
      ["bass", "Bass boost", (b) => { b[1].f = 100; b[1].g = 6; }],
      ["bright", "Brighter", (b) => { b[4].f = 6000; b[4].g = 5; }],
      ["phone", "Telephone", (b) => { b[0].on = true; b[0].f = 300; b[5].on = true; b[5].f = 3400; b[2].f = 1500; b[2].q = 0.7; b[2].g = 4; }],
    ];
    const EQ_F0 = 20, EQ_F1 = 20000, EQ_DB = 18;
    function eqEditor(T = CLIP_T) {
      const cv = el("canvas", { class: "ed-audio-eqcv", role: "img", height: "150" });
      const g = cv.getContext("2d");
      const bands = () => eqBands(T.first());
      const fx = (f, w) => (Math.log(f / EQ_F0) / Math.log(EQ_F1 / EQ_F0)) * w;
      const fOf = (x, w) => EQ_F0 * Math.pow(EQ_F1 / EQ_F0, clamp(x / w, 0, 1));
      const yOf = (db, h) => h / 2 - (db / EQ_DB) * (h / 2 - 10);
      const dbOf = (y, h) => clamp(((h / 2 - y) / (h / 2 - 10)) * EQ_DB, -EQ_DB, EQ_DB);
      const respAt = (bs, f) => { let s = 0; for (const b of bs) if (bandActive(b)) s += DSP.biquadDb(DSP.biquad(b.t, b.f, b.q, b.g, SR), f, SR); return s; };
      const dotY = (b, bs, h) => yOf(isPass(b) ? (b.on ? clamp(respAt(bs, b.f), -EQ_DB, EQ_DB) : 0) : b.g, h);
      function draw() {
        const w = Math.round(cv.getBoundingClientRect().width);
        if (!w) { requestAnimationFrame(() => { if (cv.isConnected) draw(); }); return; }
        const h = 150, d = dpr;
        if (cv.width !== Math.round(w * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); cv.style.height = `${h}px`; }
        g.setTransform(d, 0, 0, d, 0, 0);
        g.fillStyle = COL["--bg-sunken"]; g.fillRect(0, 0, w, h);
        g.font = "10px " + getComputedStyle(root).getPropertyValue("--font-mono");
        g.fillStyle = COL["--border-subtle"];
        for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = Math.round(fx(f, w)) + 0.5; g.fillRect(x, 0, 1, h); }
        for (const db of [-12, -6, 0, 6, 12]) g.fillRect(0, Math.round(yOf(db, h)) + 0.5, w, db ? 1 : 1.5);
        g.fillStyle = COL["--text-tertiary"]; g.textBaseline = "top";
        for (const [f, t] of [[100, "100"], [1000, "1k"], [10000, "10k"]]) g.fillText(t, fx(f, w) + 3, h - 13);
        for (const db of [-12, 12]) g.fillText(`${db > 0 ? "+" : ""}${db}`, 3, yOf(db, h) + 2);
        const bs = bands();
        g.strokeStyle = COL["--accent-primary"]; g.lineWidth = 2;
        g.beginPath();
        for (let x = 0; x <= w; x += 2) { const y = yOf(clamp(respAt(bs, fOf(x, w)), -EQ_DB - 2, EQ_DB + 2), h); x ? g.lineTo(x, y) : g.moveTo(x, y); }
        g.stroke();
        bs.forEach((b, i) => {
          const x = fx(b.f, w), y = dotY(b, bs, h), on = i === eqBand;
          g.beginPath(); g.arc(x, y, on ? 7 : 5.5, 0, 6.2832);
          g.fillStyle = bandActive(b) ? COL["--accent-primary"] : COL["--bg-elevated"];
          g.fill(); g.lineWidth = on ? 2.5 : 1.5; g.strokeStyle = on ? COL["--text-primary"] : COL["--border-strong"]; g.stroke();
          g.fillStyle = bandActive(b) ? COL["--bg-canvas"] : COL["--text-secondary"]; g.textBaseline = "middle"; g.textAlign = "center";
          g.fillText(String(i + 1), x, y + 0.5); g.textAlign = "start";
        });
        const live = bs.filter(bandActive);
        cv.setAttribute("aria-label", live.length ? `EQ curve: ${live.map((b) => `${BAND_NAMES[bs.indexOf(b)]} ${isPass(b) ? "" : sign(b.g) + " dB "}at ${fmtHz(b.f)}`).join(", ")}` : "EQ curve: flat");
      }
      let dragI = -1;
      cv.addEventListener("pointerdown", (e) => {
        const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, bs = bands();
        let best = -1, bd = e.pointerType === "mouse" ? 14 : 26;
        bs.forEach((b, i) => { const dd = Math.hypot(fx(b.f, r.width) - x, dotY(b, bs, 150) - y); if (dd < bd) { bd = dd; best = i; } });
        if (best < 0) return;
        e.preventDefault();
        dragI = best; eqBand = best;
        cv.setPointerCapture(e.pointerId);
        refreshBand();
      });
      cv.addEventListener("pointermove", (e) => {
        if (dragI < 0) return;
        const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        const f = Math.round(fOf(x, r.width)), db = Math.round(dbOf(y, 150) * 2) / 2, i = dragI;
        edit("EQ", () => T.each((c) => { const b = eqBands(c)[i]; if (!b) return; b.f = f; if (!isPass(b)) b.g = db; else b.on = true; }), { key: `eqdrag:${inspSig}:${i}`, kind: "params" });
      });
      const end = () => { dragI = -1; };
      cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
      cv.addEventListener("wheel", (e) => {
        const b = bands()[eqBand];
        if (!b || b.t !== "peaking") return;
        e.preventDefault();
        const q = clamp(Math.round(b.q * (e.deltaY < 0 ? 1.1 : 0.9) * 100) / 100, 0.3, 8);
        edit("EQ width", () => T.each((c) => { const bb = eqBands(c)[eqBand]; if (bb) bb.q = q; }), { key: `eqq:${inspSig}`, kind: "params" });
      }, { passive: false });
      inspCtl.push({ refresh: draw });
      const tabs = el("div", { class: "ed-audio-bands", role: "group", "aria-label": "EQ band" });
      const tabBs = BAND_NAMES.map((n, i) => el("button", { type: "button", class: "ed-audio-band", "aria-pressed": "false", title: n, onClick: () => { eqBand = i; refreshBand(); } }, el("b", { text: String(i + 1) }), el("span", { text: n })));
      tabs.append(...tabBs);
      const bandOf = (c) => eqBands(c)[eqBand] || {};
      const fSl = slider({ label: "Band frequency", min: Math.log2(EQ_F0), max: Math.log2(EQ_F1), step: 0.01, def: Math.log2(1000), get: () => Math.log2(bandOf(T.first()).f || 1000), set: (v) => T.each((c) => { const b = bandOf(c); b.f = Math.round(Math.pow(2, v)); if (isPass(b)) b.on = true; }), fmt: (v) => fmtHz(Math.pow(2, v)), kind: "params", key: `eqf:${inspSig}` });
      const gSl = slider({ label: "Band gain", min: -EQ_DB, max: EQ_DB, step: 0.5, def: 0, get: () => bandOf(T.first()).g || 0, set: (v) => T.each((c) => { bandOf(c).g = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params", key: `eqg:${inspSig}` });
      const qSl = slider({ label: "Band width (Q)", min: 0.3, max: 8, step: 0.05, def: 1, get: () => bandOf(T.first()).q || 1, set: (v) => T.each((c) => { bandOf(c).q = v; }), fmt: (v) => v.toFixed(2), kind: "params", key: `eqq:${inspSig}`, hint: "Low values shape a wide range, high values a narrow one." });
      const onCk = check("Band on", () => bandOf(T.first()).on, (on) => T.each((c) => { bandOf(c).on = on; }), "params");
      function refreshBand() {
        const b = bandOf(T.first());
        tabBs.forEach((x, i) => { x.setAttribute("aria-pressed", String(i === eqBand)); x.classList.toggle("is-on", bandActive(eqBands(T.first())[i] || {})); });
        gSl.hidden = isPass(b); qSl.hidden = b.t !== "peaking"; onCk.hidden = !isPass(b);
        for (const c of inspCtl) c.refresh();
      }
      inspCtl.push({ refresh: () => { const b = bandOf(T.first()); tabBs.forEach((x, i) => { x.setAttribute("aria-pressed", String(i === eqBand)); x.classList.toggle("is-on", bandActive(eqBands(T.first())[i] || {})); }); gSl.hidden = isPass(b); qSl.hidden = b.t !== "peaking"; onCk.hidden = !isPass(b); } });
      const pre = el("select", { class: "ed-audio-in", "aria-label": "EQ preset" }, EQ_PRESETS.map(([v, t]) => el("option", { value: v, text: t })));
      pre.addEventListener("change", () => {
        const p = EQ_PRESETS.find((x) => x[0] === pre.value);
        pre.value = "";
        if (!p || !p[2]) return;
        edit(`EQ preset ${p[1]}`, () => T.each((c) => { const b = defaultEq(); p[2](b); c.eq = { bands: b }; }), { kind: "params" });
        announce(`EQ: ${p[1]}`);
      });
      const sc = sec("EQ", el("div", { class: "ed-audio-eqtop" }, pre, act("Flat", null, () => edit("Flat EQ", () => T.each((c) => { c.eq = { bands: defaultEq() }; }), { kind: "params" }))),
        cv, note(TOUCH ? "Drag a numbered dot to shape the sound." : "Drag a numbered dot: sideways for frequency, up and down for gain. Scroll on a mid band to change its width."),
        tabs, fSl, gSl, qSl, onCk);
      refreshBand();
      return sc;
    }
    const fmtHz = (f) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`);

    function cleanSection() {
      const c0 = firstClip();
      const nr = () => firstClip().fx.nr;
      const prof = c0.fx.nr.profile && S.noise[c0.fx.nr.profile];
      const statEl = el("p", { class: "ed-audio-note ed-audio-fxstat", role: "status" });
      const statText = () => {
        const c = firstClip(), k = c && fxKey(c);
        if (!k) return "";
        if (fxJobs.has(k)) return "Working on it… you hear the previous version until it is ready.";
        const v = fxCache.get(k);
        if (!v || !v.info) return "";
        const out = [];
        if (v.info.noPauses && c.fx.nr.on && !c.fx.nr.profile) out.push("No quiet moments found to learn the noise from, so noise reduction is gentle here. Select a stretch of pure noise and choose Learn noise.");
        if (v.info.clicks != null && c.fx.declick.on) out.push(`De-click repaired ${v.info.clicks} click${v.info.clicks === 1 ? "" : "s"} in this source.`);
        return out.join(" ");
      };
      const refreshStat = () => { const t = statText(); if (statEl.textContent !== t) statEl.textContent = t; statEl.hidden = !t; };
      inspCtl.push({ refresh: refreshStat }); refreshStat();
      return sec("Clean up",
        check("Cut rumble (low cut)", () => firstClip().fx.lowcut.on, (on) => eachClip((c) => { c.fx.lowcut.on = on; }), "params", "Removes rumble, wind and handling noise below the frequency. It runs first, so noise reduction can find the pauses."),
        slider({ label: "Low cut below", min: 40, max: 200, step: 5, def: 80, get: () => firstClip().fx.lowcut.f, set: (v) => eachClip((c) => { c.fx.lowcut.f = v; c.fx.lowcut.on = true; }), fmt: (v) => `${v} Hz`, kind: "params", key: `lc:${inspSig}` }),
        check("Reduce noise", () => nr().on, (on) => eachClip((c) => { c.fx.nr.on = on; }), "params", "Takes out steady hiss, hum and room noise."),
        slider({ label: "Noise reduction", min: 3, max: 40, step: 1, def: 15, get: () => nr().amount, set: (v) => eachClip((c) => { c.fx.nr.amount = v; c.fx.nr.on = true; }), fmt: (v) => `${v} dB`, kind: "params", key: `nra:${inspSig}` }),
        slider({ label: "Sensitivity", min: 0, max: 18, step: 1, def: 6, get: () => nr().sens, set: (v) => eachClip((c) => { c.fx.nr.sens = v; c.fx.nr.on = true; }), fmt: (v) => `${v} dB`, kind: "params", key: `nrs:${inspSig}`, hint: "Higher removes more, but quiet words can start to sound watery." }),
        choice("Noise profile", [["auto", "Automatic (quietest moments)"], ["adaptive", "Follow changing noise"], ...(prof ? [["learned", `Learned: ${(prof.label || "a selection").slice(0, 40)}`]] : [])],
          () => { const n = nr(); return n.mode === "adaptive" ? "adaptive" : n.profile && S.noise[n.profile] ? "learned" : "auto"; },
          (v) => eachClip((c) => { c.fx.nr.on = true; c.fx.nr.mode = v === "adaptive" ? "adaptive" : "auto"; if (v === "auto") c.fx.nr.profile = null; else if (v === "learned" && prof) c.fx.nr.profile = c0.fx.nr.profile; })),
        note(prof ? "Learned profiles fit steady noise best. Follow changing noise tracks noise that rises, falls or drifts (traffic, fans that change speed)." : "Automatic learns from the quietest moments. Follow changing noise keeps learning as the noise drifts. For steady noise, select a stretch of pure noise and choose Learn noise."),
        check("Remove clicks and pops", () => firstClip().fx.declick.on, (on) => eachClip((c) => { c.fx.declick.on = on; }), "params", "Rebuilds short clicks from the sound around them (vinyl, mouth clicks, digital ticks)."),
        slider({ label: "Click sensitivity", min: 1, max: 10, step: 1, def: 5, get: () => firstClip().fx.declick.strength, set: (v) => eachClip((c) => { c.fx.declick.strength = v; c.fx.declick.on = true; }), fmt: (v) => String(v), kind: "params", key: `dcs:${inspSig}` }),
        check("Soften harsh “s” sounds (de-ess)", () => firstClip().fx.deess.on, (on) => eachClip((c) => { c.fx.deess.on = on; }), "params"),
        slider({ label: "De-ess threshold", min: -50, max: -10, step: 1, def: -30, get: () => firstClip().fx.deess.thr, set: (v) => eachClip((c) => { c.fx.deess.thr = v; c.fx.deess.on = true; }), fmt: (v) => `${v} dB`, kind: "params", key: `des:${inspSig}`, hint: "Lower catches more sibilance." }),
        check("Silence what is quieter than the threshold", () => firstClip().gate.on, (on) => eachClip((c) => { c.gate.on = on; }), "params", "A noise gate: mutes the gaps between words or notes."),
        slider({ label: "Threshold", min: -80, max: -10, step: 1, def: -45, get: () => firstClip().gate.thr, set: (v) => eachClip((c) => { c.gate.thr = v; }), fmt: (v) => `${v} dB`, kind: "params", key: `gate:${inspSig}` }),
        statEl);
    }


    /* ---- the clip's effect chain: every effect with an on/off switch and its place in the order */
    const FX_NAMES = { lowcut: "Low cut (rumble)", declick: "Remove clicks", nr: "Reduce noise", deess: "De-ess", gate: "Noise gate", stereo: "Stereo width / karaoke", eq: "Equalizer", echo: "Echo", verb: "Reverb" };
    const FX_ON = {
      lowcut: [(c) => c.fx.lowcut.on, (c, v) => { c.fx.lowcut.on = v; }],
      declick: [(c) => c.fx.declick.on, (c, v) => { c.fx.declick.on = v; }],
      nr: [(c) => c.fx.nr.on, (c, v) => { c.fx.nr.on = v; }],
      deess: [(c) => c.fx.deess.on, (c, v) => { c.fx.deess.on = v; }],
      gate: [(c) => c.gate.on, (c, v) => { c.gate.on = v; }],
      stereo: [(c) => c.stereo.on, (c, v) => { c.stereo.on = v; }],
      eq: [(c) => c.eqOn !== false, (c, v) => { c.eqOn = v; }],
      echo: [(c) => c.echo.on, (c, v) => { c.echo.on = v; }],
      verb: [(c) => c.verb.on, (c, v) => { c.verb.on = v; }],
    };
    function chainSection() {
      const box = el("div", { class: "ed-audio-chainbox" });
      let sigNow = "";
      const group = (title, key, hint) => {
        const c = firstClip();
        const order = c[key];
        return el("div", { class: "ed-audio-chain__g" },
          el("p", { class: "ed-audio-chain__t" }, el("b", { text: title }), " ", el("span", { text: hint })),
          el("ol", { class: "ed-audio-chain" }, order.map((k, i) => {
            const on = el("input", { type: "checkbox", "aria-label": `${FX_NAMES[k]} on`, "data-fx": k });
            on.checked = !!FX_ON[k][0](c);
            on.addEventListener("change", () => edit(`${FX_NAMES[k]} ${on.checked ? "on" : "off"}`, () => eachClip((x) => FX_ON[k][1](x, on.checked)), { kind: "params" }));
            const mv = (d) => {
              edit(`Move ${FX_NAMES[k]} ${d < 0 ? "earlier" : "later"}`, () => eachClip((x) => { const a = x[key], j = a.indexOf(k), t = j + d; if (j < 0 || t < 0 || t >= a.length) return; a[j] = a[t]; a[t] = k; }), { kind: "params" });
              const b = box.querySelector(`[data-mv="${k}${d < 0 ? "-" : "+"}"]:not([disabled])`) || box.querySelector(`[data-fx="${k}"]`);
              if (b) b.focus();
            };
            return el("li", { class: FX_ON[k][0](c) ? "is-on" : "" },
              el("span", { class: "ed-audio-chain__i", text: String(i + 1) }),
              el("label", { class: "ed-audio-chain__n" }, on, el("span", { text: FX_NAMES[k] })),
              el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": `Move ${FX_NAMES[k]} earlier`, title: "Earlier in the chain", "data-mv": `${k}-`, disabled: i === 0, onClick: () => mv(-1) }, icon("up")),
              el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": `Move ${FX_NAMES[k]} later`, title: "Later in the chain", "data-mv": `${k}+`, disabled: i === order.length - 1, onClick: () => mv(1) }, icon("down")));
          })));
      };
      const draw = () => {
        const c = firstClip(); if (!c) return;
        const sg = JSON.stringify([c.cleanOrder, c.liveOrder, Object.keys(FX_ON).map((k) => !!FX_ON[k][0](c)), c.bypass]);
        if (sg === sigNow) return;
        sigNow = sg;
        const foc = document.activeElement && box.contains(document.activeElement) ? document.activeElement.getAttribute("data-mv") || document.activeElement.getAttribute("data-fx") : null;
        box.replaceChildren(
          group("Clean-up", "cleanOrder", "runs first, on the whole source"),
          group("Sound", "liveOrder", "runs after, live"));
        box.classList.toggle("is-bypassed", !!c.bypass);
        if (foc) { const f = box.querySelector(`[data-mv="${foc}"]:not([disabled])`) || box.querySelector(`[data-fx="${foc}"]`); if (f) f.focus(); }
      };
      inspCtl.push({ refresh: draw }); draw();
      return sec("Effects chain",
        check("Bypass all effects (hear the original)", () => firstClip().bypass, (on) => eachClip((c) => { c.bypass = on; }), "params", `Compare before and after. Fades and the volume line stay. Shortcut: B.`),
        box);
    }

    /* ---- volume line (automation) */
    function envSection() {
      const inClip = (c) => playPos >= c.start - 1e-6 && playPos <= clipEnd(c) + 1e-6;
      const count = el("output", { class: "ed-audio-ro" });
      inspCtl.push({ refresh: () => { const c = firstClip(); const n = c && hasEnv(c) ? c.env.length : 0; count.textContent = n ? `${n} point${n === 1 ? "" : "s"}` : "Flat (no points)"; } });
      return sec("Volume line",
        note(TOUCH ? "Turn up or down over time. With the volume tool, tap a clip to add a point, drag it, double-tap it to remove it." : "Turn up or down over time. With the volume tool (E), click a clip to add a point, drag it up or down (⇧ for fine steps), double-click or ⌥-click it to remove it."),
        slider({ label: "Level at the playhead", min: ENV_MIN, max: ENV_MAX, step: 0.5, def: 0, key: `envp:${inspSig}`, kind: "params",
          get: () => { const c = firstClip(); return c && inClip(c) ? Math.round(envDbAt(c, playPos - c.start) * 2) / 2 : 0; },
          set: (v) => { let n = 0; eachClip((c) => { if (inClip(c)) { setEnvAt(c, playPos - c.start, v, 0.05); n++; } }); if (!n) toast("Move the playhead over the clip first."); },
          fmt: (v) => `${sign(v)} dB`, hint: "Adds a point where the playhead is, or moves the one already there." }),
        el("div", { class: "ed-audio-acts" },
          count,
          act("Volume tool", "env", () => setTool(view.tool === "env" ? "move" : "env")),
          act("Clear the line", null, () => edit("Clear volume line", () => eachClip((c) => { c.env = []; }), { kind: "params" }))));
    }

    /* ---- echo, reverb, stereo */
    const ECHO_PRESETS = [
      ["", "Presets…"],
      ["slap", "Slapback", { time: 0.09, fb: 0.12, tone: 7000, mix: 0.3 }],
      ["echo", "Echo", { time: 0.3, fb: 0.4, tone: 6000, mix: 0.3 }],
      ["long", "Long echo", { time: 0.6, fb: 0.55, tone: 4500, mix: 0.35 }],
      ["dub", "Dub delay", { time: 0.375, fb: 0.7, tone: 2200, mix: 0.4 }],
    ];
    const VERB_PRESETS = [
      ["", "Presets…"],
      ["room", "Small room", { decay: 0.6, damp: 0.6, pre: 5, mix: 0.2, ir: null }],
      ["voice", "Warm voice", { decay: 1.0, damp: 0.5, pre: 15, mix: 0.18, ir: null }],
      ["plate", "Plate", { decay: 1.6, damp: 0.25, pre: 10, mix: 0.25, ir: null }],
      ["hall", "Concert hall", { decay: 2.6, damp: 0.45, pre: 25, mix: 0.28, ir: null }],
      ["church", "Cathedral", { decay: 5.5, damp: 0.35, pre: 45, mix: 0.35, ir: null }],
    ];
    function presetSel(label, list, key, name, T = CLIP_T) {
      const pre = el("select", { class: "ed-audio-in", "aria-label": `${name} preset` }, list.map(([v, n]) => el("option", { value: v, text: n })));
      pre.addEventListener("change", () => {
        const p = list.find((x) => x[0] === pre.value);
        pre.value = "";
        if (!p || !p[2]) return;
        edit(`${name} ${p[1]}`, () => T.each((c) => { Object.assign(c[key], p[2], { on: true }); }), { kind: "params" });
        announce(`${name}: ${p[1]}`);
      });
      return pre;
    }
    function echoSection(T = CLIP_T) {
      const e = () => T.first().echo;
      const on = (c) => { c.echo.on = true; };
      return sec("Echo",
        el("div", { class: "ed-audio-eqtop" }, check("Echo", () => e().on, (v) => T.each((c) => { c.echo.on = v; }), "params"), presetSel("Echo", ECHO_PRESETS, "echo", "Echo", T)),
        note("Repeats that fade away. The project grows so the last one can ring out."),
        slider({ label: "Delay", min: 20, max: 2000, step: 5, def: 300, get: () => Math.round(e().time * 1000), set: (v) => T.each((c) => { c.echo.time = v / 1000; on(c); }), fmt: (v) => `${v} ms`, kind: "params", key: `ecd:${inspSig}` }),
        slider({ label: "Feedback", min: 0, max: 90, step: 1, def: 40, get: () => Math.round(e().fb * 100), set: (v) => T.each((c) => { c.echo.fb = v / 100; on(c); }), fmt: (v) => `${v} %`, kind: "params", key: `ecf:${inspSig}`, hint: "How much of each repeat comes back: more makes more repeats." }),
        slider({ label: "Echo tone", min: 1000, max: 16000, step: 100, def: 6000, get: () => e().tone, set: (v) => T.each((c) => { c.echo.tone = v; on(c); }), fmt: (v) => `${(v / 1000).toFixed(1)} kHz`, kind: "params", key: `ect:${inspSig}`, hint: "Lower makes each repeat darker, like tape." }),
        slider({ label: "Echo mix", min: 0, max: 100, step: 1, def: 30, get: () => Math.round(e().mix * 100), set: (v) => T.each((c) => { c.echo.mix = v / 100; on(c); }), fmt: (v) => `${v} %`, kind: "params", key: `ecm:${inspSig}` }));
    }
    /* ---- impulse responses from the user's files: size-capped, decoded by the browser (or the engine), at most 12 s and
     *      2 channels, kept as a source of the project (so the session and undo keep them) but never placed on a track */
    const IR_MAX_BYTES = 25e6, IR_MAX_SEC = 12;
    const irInput = el("input", { type: "file", class: "ed-audio-irfile", hidden: true, accept: "audio/*,.wav,.flac,.aif,.aiff,.ogg,.mp3,.m4a", "aria-label": "Choose an impulse response file" });
    root.append(irInput);
    let irTarget = null;
    irInput.addEventListener("change", () => { const f = irInput.files && irInput.files[0]; irInput.value = ""; if (f && irTarget) loadIr(f, irTarget); });
    function pickIr(T) { irTarget = T; irInput.click(); }
    async function loadIr(file, T) {
      try {
        if (!file.size) throw new Error("the file is empty");
        if (file.size > IR_MAX_BYTES) throw new Error(`it is ${fmtBytes(file.size)}; impulse responses are short, use one under ${fmtBytes(IR_MAX_BYTES)}`);
        setBusy(`Reading the room in ${file.name}…`);
        const dec = await decodeAny(file.name, await file.arrayBuffer());
        let buf = dec.buf, bytes = dec.bytes;
        const ch = Math.min(2, buf.numberOfChannels);
        const n = Math.min(buf.length, Math.round(IR_MAX_SEC * buf.sampleRate));
        let peak = 0;
        const chans = [];
        for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c).slice(0, n); for (let i = 0; i < n; i++) { if (!Number.isFinite(d[i])) d[i] = 0; const a = Math.abs(d[i]); if (a > peak) peak = a; } chans.push(d); }
        if (peak < 1e-6) throw new Error("it is silent");
        if (n !== buf.length || ch !== buf.numberOfChannels) {
          buf = new AudioBuffer({ length: n, numberOfChannels: ch, sampleRate: buf.sampleRate });
          chans.forEach((d, i) => buf.copyToChannel(d, i));
          bytes = encodeWav(chans, buf.sampleRate, 16);
          if (n < dec.buf.length) toast(`Used the first ${IR_MAX_SEC} s of ${file.name}.`);
        }
        const { id, meta } = registerSource(file.name, buf, bytes);
        meta.name = file.name; meta.ir = true;
        edit("Load a room", () => { S.sources[id] = meta; T.each((c) => { c.verb.ir = id; c.verb.on = true; if (!(c.verb.mix > 0)) c.verb.mix = 0.25; }); }, { kind: "params" });
        announce(`Reverb room: ${file.name}`);
      } catch (e) { toast(`Could not use ${file.name} as a room: ${e && e.message ? e.message : e}`, "err"); }
      finally { setBusy(null); }
    }
    function verbSection(T = CLIP_T) {
      irTarget = T; // the room file the user picks goes to the reverb that is on screen
      const v = () => T.first().verb;
      const on = (c) => { c.verb.on = true; };
      const irName = el("output", { class: "ed-audio-ro" });
      const back = act("Use a generated room", null, () => edit("Generated room", () => T.each((c) => { c.verb.ir = null; }), { kind: "params" }));
      const size = slider({ label: "Room size (decay)", min: 0.2, max: 8, step: 0.1, def: 1.8, get: () => v().decay, set: (x) => T.each((c) => { c.verb.decay = x; c.verb.ir = null; on(c); }), fmt: (x) => `${x.toFixed(1)} s`, kind: "params", key: `rvd:${inspSig}` });
      const damp = slider({ label: "Damping", min: 0, max: 100, step: 1, def: 50, get: () => Math.round(v().damp * 100), set: (x) => T.each((c) => { c.verb.damp = x / 100; c.verb.ir = null; on(c); }), fmt: (x) => `${x} %`, kind: "params", key: `rvm:${inspSig}`, hint: "Soft walls: the highs die away sooner." });
      inspCtl.push({ refresh: () => { const id = userIr(v()); irName.textContent = id ? `Recorded room: ${S.sources[id].name}` : "Generated room"; back.hidden = !id; size.hidden = !!id; damp.hidden = !!id; } });
      return sec("Reverb",
        el("div", { class: "ed-audio-eqtop" }, check("Reverb", () => v().on, (x) => T.each((c) => { c.verb.on = x; }), "params"), presetSel("Reverb", VERB_PRESETS, "verb", "Reverb", T)),
        note("Puts the sound in a room, from a small booth to a cathedral, or in a real room you load as an impulse response (a WAV of a clap or sweep in that room, up to 12 s)."),
        el("div", { class: "ed-audio-acts" }, irName, act("Load a room (impulse response)…", "open", () => pickIr(T)), back),
        size, damp,
        slider({ label: "Pre-delay", min: 0, max: 200, step: 1, def: 20, get: () => v().pre, set: (x) => T.each((c) => { c.verb.pre = x; on(c); }), fmt: (x) => `${x} ms`, kind: "params", key: `rvp:${inspSig}`, hint: "A short gap before the room answers keeps words clear." }),
        slider({ label: "Reverb mix", min: 0, max: 100, step: 1, def: 25, get: () => Math.round(v().mix * 100), set: (x) => T.each((c) => { c.verb.mix = x / 100; on(c); }), fmt: (x) => `${x} %`, kind: "params", key: `rvx:${inspSig}` }));
    }
    function stereoSection() {
      const st = () => firstClip().stereo;
      const src = S.sources[firstClip().src];
      return sec("Stereo",
        slider({ label: "Width", min: 0, max: 200, step: 5, def: 100, get: () => st().width, set: (v) => eachClip((c) => { c.stereo.width = v; c.stereo.on = true; }), fmt: (v) => (v === 0 ? "Mono" : v === 100 ? "Original" : `${v} %`), kind: "params", key: `stw:${inspSig}`, hint: "0 % folds to mono, above 100 % spreads the sides wider." }),
        check("Remove vocals (karaoke)", () => st().on && st().karaoke, (on) => eachClip((c) => { c.stereo.karaoke = on; if (on) c.stereo.on = true; }), "params", "Cancels what sits in the middle of a stereo mix, usually the lead voice. Works on stereo songs only."),
        check("Keep the bass and kick", () => st().bass, (on) => eachClip((c) => { c.stereo.bass = on; }), "params", "With karaoke on, adds back the lows below 150 Hz, which also sit in the middle."),
        src && src.ch < 2 ? note("This source is mono, so width and karaoke have nothing to work with.") : null);
    }

    /* ---- tempo of a clip: detect it, then change it without changing the pitch */
    const TEMPO_MAX = 600, TEMPO_SR = 22050;
    async function detectTempo(c) {
      const buf = buffers.get(c.src);
      if (!buf) return null;
      const f0 = clamp(Math.floor(c.srcIn * buf.sampleRate), 0, buf.length), f1 = clamp(Math.ceil((c.srcIn + c.srcDur) * buf.sampleRate), f0, buf.length);
      if ((f1 - f0) / buf.sampleRate < 4) throw new Error("the clip is shorter than 4 s");
      const f2 = Math.min(f1, f0 + Math.round(TEMPO_MAX * buf.sampleRate));
      const job = runDsp("tempo", () => { const out = []; for (let ch = 0; ch < buf.numberOfChannels; ch++) out.push(buf.getChannelData(ch).slice(f0, f2)); return out; }, buf.sampleRate, { maxSec: TEMPO_MAX });
      return job.promise;
    }
    function tempoClipBlock() {
      const c0 = firstClip();
      const outBpm = el("output", { class: "ed-audio-ro" });
      const target = el("input", { type: "number", class: "ed-audio-in", min: "30", max: "300", step: "0.1", "aria-label": "New tempo in BPM", placeholder: "BPM" });
      const show = () => { const c = firstClip(); const b = c && c.bpm; outBpm.textContent = b ? `${(b * c.speed).toFixed(1)} BPM` : "Not measured"; if (b && document.activeElement !== target && !target.value) target.value = (b * c.speed).toFixed(1); };
      inspCtl.push({ refresh: show }); show();
      const det = act("Detect tempo", "beat", async () => {
        det.disabled = true; outBpm.textContent = "Listening…";
        try {
          const c = firstClip();
          const r = await detectTempo(c);
          if (!alive) return;
          if (!r || !r.bpm) { outBpm.textContent = "No steady beat found"; return; }
          edit("Detect tempo", () => { const x = findClip(c.id); if (x) { x.clip.bpm = r.bpm; x.clip.beat0 = r.offset; } }, { kind: "params" });
          target.value = (r.bpm * c.speed).toFixed(1);
          show();
          announce(`Tempo ${(r.bpm * c.speed).toFixed(1)} BPM`);
        } catch (e) { outBpm.textContent = `Could not detect: ${e.message || e}`; }
        finally { det.disabled = false; }
      });
      const apply = act("Change tempo", null, () => {
        const want = Number(target.value);
        const c = firstClip();
        if (!c.bpm) { toast("Detect the tempo first."); return; }
        if (!(want >= 30 && want <= 300)) { toast("Use a tempo between 30 and 300 BPM."); return; }
        const sp = clamp(want / c.bpm, 0.25, 4);
        edit(`Tempo ${want} BPM`, () => { const x = findClip(c.id); if (x) { x.clip.speed = sp; x.clip.keepPitch = true; fixFades(x.clip); } });
        announce(`Now ${want} BPM, same pitch`);
      });
      return el("div", { class: "ed-audio-tempo" },
        el("div", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Tempo" }), outBpm)),
        el("div", { class: "ed-audio-acts" }, det),
        el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Change to (BPM)" })), target),
        el("div", { class: "ed-audio-acts" }, apply),
        c0.bpm ? null : note("Detect the tempo, type the one you want, and the clip speeds up or slows down without changing key."));
    }
    function clipPanel() {
      const picked = selectedClips();
      const multi = picked.length > 1;
      const c0 = picked[0].clip;
      const src = S.sources[c0.src];
      const nodes = [];
      if (!multi) {
        const nm = el("input", { type: "text", class: "ed-audio-in", maxlength: "60", "aria-label": "Clip name" });
        nm.addEventListener("change", () => edit("Rename clip", () => { firstClip().name = nm.value.trim().slice(0, 60) || stem(src.name); }, { kind: "params" }));
        inspCtl.push({ refresh: () => { if (document.activeElement !== nm) nm.value = firstClip().name; } }); nm.value = c0.name;
        nodes.push(sec("Clip",
          el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Name" })), nm),
          el("div", { class: "ed-audio-two" },
            timeField("Start", () => firstClip().start, (v) => { firstClip().start = v; }),
            el("div", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Length" })), el("output", { class: "ed-audio-ro", text: fmtTime(clipDur(c0), 3) }))),
          note(`From ${src ? src.name : "source"}`)));
      } else nodes.push(sec("Clips", note(`${picked.length} clips selected. Changes apply to all of them.`)));
      nodes.push(sec("Level",
        slider({ label: "Gain", min: -36, max: 24, step: 0.1, def: 0, get: () => firstClip().gainDb, set: (v) => eachClip((c) => { c.gainDb = v; }), fmt: (v) => `${sign(v)} dB`, kind: "params" }),
        slider({ label: "Fade in", min: 0, max: Math.max(0.01, clipDur(c0)), step: 0.01, def: 0, dyn: () => Math.max(0.01, clipDur(firstClip())), get: () => firstClip().fadeIn, set: (v) => eachClip((c) => { const d = clipDur(c); c.fadeIn = clamp(v, 0, d); if (c.fadeIn + c.fadeOut > d) c.fadeOut = d - c.fadeIn; }), fmt: (v) => `${v.toFixed(2)} s`, kind: "params", hint: TOUCH ? "You can also drag the dot at the bottom-left of the clip." : "You can also drag the dot at the top-left of the clip." }),
        choice("Fade in shape", FADE_SHAPES, () => firstClip().fadeInShape, (v) => eachClip((c) => { c.fadeInShape = v; })),
        slider({ label: "Fade out", min: 0, max: Math.max(0.01, clipDur(c0)), step: 0.01, def: 0, dyn: () => Math.max(0.01, clipDur(firstClip())), get: () => firstClip().fadeOut, set: (v) => eachClip((c) => { const d = clipDur(c); c.fadeOut = clamp(v, 0, d); if (c.fadeIn + c.fadeOut > d) c.fadeIn = d - c.fadeOut; }), fmt: (v) => `${v.toFixed(2)} s`, kind: "params" }),
        choice("Fade out shape", FADE_SHAPES, () => firstClip().fadeOutShape, (v) => eachClip((c) => { c.fadeOutShape = v; })),
        check("Normalize to −1 dBFS", () => firstClip().norm > 0, (on) => eachClip((c) => { c.norm = on ? normFactor(c) : 0; }), "params", "Raises the clip so its loudest peak reaches −1 dBFS.")));
      nodes.push(chainSection());
      nodes.push(envSection());
      nodes.push(cleanSection());
      nodes.push(eqEditor());
      nodes.push(stereoSection());
      nodes.push(echoSection());
      nodes.push(verbSection());
      nodes.push(sec("Time and pitch",
        slider({ label: "Speed", min: 0.25, max: 4, step: 0.05, def: 1, get: () => firstClip().speed, set: (v) => eachClip((c) => { c.speed = v; fixFades(c); }), fmt: (v) => `${v.toFixed(2)}×` }),
        check("Keep pitch", () => firstClip().keepPitch !== false, (on) => eachClip((c) => { c.keepPitch = on; }), "structure", "On: faster or slower, same pitch. Off: like a tape, higher when faster."),
        slider({ label: "Pitch", min: -12, max: 12, step: 0.5, def: 0, get: () => firstClip().pitch || 0, set: (v) => eachClip((c) => { c.pitch = v; }), fmt: (v) => (v ? `${sign(v, 1)} semitones` : "Original"), hint: "Changes the key without changing the length." }),
        check("Reverse", () => firstClip().reverse, (on) => eachClip((c) => { c.reverse = on; })),
        multi ? null : tempoClipBlock()));
      nodes.push(sec("",
        el("div", { class: "ed-audio-acts" },
          act("Split at playhead", "split", opSplit), act("Duplicate", "dup", opDuplicate), act("Delete", "trash", () => opDelete()),
          act("Delete and close gap", "trash", () => opDelete(true)),
          act("Reset effects", null, () => edit("Reset effects", () => eachClip((c) => {
            Object.assign(c, { gainDb: 0, fadeIn: 0, fadeOut: 0, fadeInShape: "linear", fadeOutShape: "linear", norm: 0, eq: { bands: defaultEq() }, eqOn: true, gate: { on: false, thr: -45 }, fx: defaultFx(), reverse: false, speed: 1, keepPitch: true, pitch: 0,
              env: [], echo: defaultEcho(), verb: defaultVerb(), stereo: defaultStereo(), cleanOrder: [...CLEAN_ORDER], liveOrder: [...LIVE_ORDER], bypass: false });
            c.fx.nr.mode = "auto";
          }))))));
      return nodes;
    }
    function normFactor(c) {
      const b = buffers.get(c.src);
      if (!b) return 1;
      const f0 = clamp(Math.floor(c.srcIn * SR), 0, b.length), f1 = clamp(Math.ceil((c.srcIn + c.srcDur) * SR), f0, b.length);
      let pk = 0;
      for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch); for (let i = f0; i < f1; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; } }
      return pk > 1e-5 ? dbToLin(-1) / pk : 1;
    }

    /* ---- track compressor (Web Audio's, live and in the export) with a gain-reduction meter */
    const COMP_PRESETS = [
      ["", "Presets…"],
      ["voice", "Gentle voice", { thr: -20, ratio: 2.5, attack: 10, release: 150, knee: 6, makeup: 3 }],
      ["podcast", "Podcast voice", { thr: -26, ratio: 4, attack: 5, release: 120, knee: 6, makeup: 6 }],
      ["music", "Glue a music mix", { thr: -14, ratio: 2, attack: 30, release: 250, knee: 10, makeup: 2 }],
      ["radio", "Loud and even (radio)", { thr: -32, ratio: 8, attack: 2, release: 80, knee: 3, makeup: 10 }],
    ];
    let grEl = null;
    function compSection(t) {
      const tt = () => trackById(sel.track) || t;
      const cp = () => tt().comp;
      const pre = el("select", { class: "ed-audio-in", "aria-label": "Compressor preset" }, COMP_PRESETS.map(([v, n]) => el("option", { value: v, text: n })));
      pre.addEventListener("change", () => {
        const p = COMP_PRESETS.find((x) => x[0] === pre.value);
        pre.value = "";
        if (!p || !p[2]) return;
        edit(`Compressor ${p[1]}`, () => { Object.assign(tt().comp, p[2], { on: true }); }, { kind: "params" });
        announce(`Compressor: ${p[1]}`);
      });
      const bar = el("i");
      const val = el("span", { text: "0.0 dB" });
      grEl = el("div", { class: "ed-audio-gr", role: "meter", "aria-label": "Gain reduction", "aria-valuemin": "0", "aria-valuemax": "24", "aria-valuenow": "0" }, el("span", { class: "ed-audio-gr__l", text: "Gain reduction" }), el("span", { class: "ed-audio-gr__b" }, bar), val);
      grEl._bar = bar; grEl._val = val; grEl._track = t.id;
      return sec("Compressor",
        el("div", { class: "ed-audio-eqtop" }, check("Compress", () => cp().on, (on) => { cp().on = on; }, "params", "Evens out loud and quiet parts."), pre),
        slider({ label: "Compressor threshold", min: -60, max: 0, step: 1, def: -24, get: () => cp().thr, set: (v) => { cp().thr = v; }, fmt: (v) => `${v} dB`, kind: "params", key: `cthr:${t.id}` }),
        slider({ label: "Ratio", min: 1, max: 20, step: 0.5, def: 3, get: () => cp().ratio, set: (v) => { cp().ratio = v; }, fmt: (v) => `${v}:1`, kind: "params", key: `crat:${t.id}` }),
        slider({ label: "Attack", min: 1, max: 200, step: 1, def: 10, get: () => cp().attack, set: (v) => { cp().attack = v; }, fmt: (v) => `${v} ms`, kind: "params", key: `catt:${t.id}` }),
        slider({ label: "Release", min: 20, max: 1000, step: 10, def: 150, get: () => cp().release, set: (v) => { cp().release = v; }, fmt: (v) => `${v} ms`, kind: "params", key: `crel:${t.id}` }),
        slider({ label: "Make-up gain", min: -12, max: 24, step: 0.5, def: 0, get: () => cp().makeup, set: (v) => { cp().makeup = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: `cmak:${t.id}` }),
        grEl);
    }
    function updateGr() {
      if (!grEl || !grEl.isConnected) { grEl = null; return; }
      let red = 0;
      const it = iters[0];
      const tn = playing && it ? it.g.trackNodes.get(grEl._track) : null;
      if (tn && tn.comp) red = Math.max(0, -(tn.comp.reduction || 0));
      grEl._bar.style.width = `${clamp((red / 24) * 100, 0, 100)}%`;
      grEl._val.textContent = `${red.toFixed(1)} dB`;
      grEl.setAttribute("aria-valuenow", red.toFixed(1));
    }


    /* ---- auto-duck: turn the other tracks down wherever this one plays, by writing points on their volume lines */
    const DUCK_ATT = 0.15, DUCK_REL = 0.4;
    function duckClip(c, spans, amt) {
      const dur = clipDur(c);
      const traps = [];
      for (const [a, b] of spans) {
        const ta = a - c.start, tb = b - c.start;
        if (tb + DUCK_REL <= 0 || ta - DUCK_ATT >= dur) continue;
        traps.push([ta - DUCK_ATT, ta, tb, tb + DUCK_REL]);
      }
      if (!traps.length) return false;
      const duckAt = (tau) => {
        for (const [p0, p1, p2, p3] of traps) {
          if (tau <= p0 || tau >= p3) continue;
          if (tau < p1) return -amt * ((tau - p0) / (p1 - p0));
          if (tau <= p2) return -amt;
          return -amt * (1 - (tau - p2) / (p3 - p2));
        }
        return 0;
      };
      const old = envPts(c);
      const taus = [0, dur, ...old.map((p) => p.tau), ...traps.flat()].filter((x) => x >= 0 && x <= dur).sort((x, y) => x - y);
      const keep = [];
      for (const x of taus) if (!keep.length || x - keep[keep.length - 1] > 0.001) keep.push(x);
      c.env = keep.map((tau) => ({ s: srcAtTau(c, tau), db: clamp(Math.round((envDbAt(c, tau, old) + duckAt(tau)) * 10) / 10, ENV_MIN, ENV_MAX) }));
      return true;
    }
    async function opDuck(tid) {
      const t = trackById(tid);
      if (!t || !t.clips.length) { toast("This track has no audio to duck under."); return; }
      if (!S.tracks.some((x) => x.id !== tid && x.clips.length)) { toast("Put music on another track first. Ducking turns the other tracks down while this one plays."); return; }
      const a0 = Math.min(...t.clips.map((c) => c.start)), b0 = Math.max(...t.clips.map(clipEnd));
      const { amt, thr } = t.duck;
      setBusy(`Finding where ${t.name} plays…`);
      try {
        await ensureStretched(a0, b0);
        const buf = await renderMix({ from: a0, to: b0, channels: 2, sr: SR, master: false, only: tid });
        if (!alive) return;
        const quiet = DSP.silences(chansOf(buf), SR, thr, 0.3);
        const len = buf.length / SR, raw = [];
        let p = 0;
        for (const [qa, qb] of quiet) { if (qa > p) raw.push([p, qa]); p = qb; }
        if (p < len) raw.push([p, len]);
        const spans = [];
        for (const [x, y] of raw) {
          if (y - x < 0.08) continue;
          const l = spans[spans.length - 1];
          if (l && x + a0 - l[1] < DUCK_ATT + DUCK_REL + 0.1) l[1] = y + a0; else spans.push([x + a0, y + a0]);
        }
        if (!spans.length) { toast(`${t.name} never gets louder than ${thr} dB. Lower the threshold.`); return; }
        let n = 0;
        edit("Duck other tracks", () => { for (const o of S.tracks) if (o.id !== tid) for (const c of o.clips) if (duckClip(c, spans, amt)) n++; }, { kind: "params" });
        announce(n ? `Ducked ${n} clip${n === 1 ? "" : "s"} by ${amt} dB in ${spans.length} place${spans.length === 1 ? "" : "s"}` : "Nothing on the other tracks plays at the same time");
        if (!n) toast("Nothing on the other tracks plays at the same time as this one.");
      } catch (e) { toast(`Could not duck: ${e.message || e}`, "err"); }
      finally { setBusy(null); }
    }
    function duckSection(t) {
      const tt = () => trackById(sel.track) || t;
      return sec("Ducking",
        check("Duck under the other tracks", () => tt().duck.live, (on) => { tt().duck.live = on; }, "params", "Turns this track (the music) down while any other track plays (a voice), and back up in the pauses. It follows your edits: clips you add or move later are ducked too."),
        slider({ label: "Duck by", min: 3, max: 30, step: 1, def: 12, get: () => tt().duck.amt, set: (v) => { tt().duck.amt = v; }, fmt: (v) => `−${v} dB`, kind: "params", key: `dka:${t.id}` }),
        slider({ label: "Counts as playing above", min: -60, max: -15, step: 1, def: -40, get: () => tt().duck.thr, set: (v) => { tt().duck.thr = v; }, fmt: (v) => `${v} dB`, kind: "params", key: `dkt:${t.id}`, hint: "Raise it if background noise on the voice keeps the music down." }),
        note("Or, from the voice track, write the ducking onto the other tracks' volume lines once, to fine-tune it by hand:"),
        el("div", { class: "ed-audio-acts" }, act("Duck the other tracks", "duck", () => opDuck(tt().id))));
    }
    /* ---- the track volume line: one line over the whole track, in timeline time (it stays put when clips move) */
    function trackEnvSection(t) {
      const tt = () => trackById(t.id) || t;
      const count = el("output", { class: "ed-audio-ro" });
      inspCtl.push({ refresh: () => { const n = (tt().env || []).length; count.textContent = n ? `${n} point${n === 1 ? "" : "s"}` : "Flat (no points)"; } });
      return sec("Track volume line",
        note(TOUCH ? "One line for the whole track, across clips. Show it, then with the volume tool tap the lane to add a point, drag it, double-tap it to remove it." : "One line for the whole track, across clips and gaps. Show it, then with the volume tool (E) click the lane to add a point, drag it, double-click or ⌥-click it to remove it."),
        check("Show and edit the track line", () => tt().showEnv, (on) => { tt().showEnv = on; if (on && view.tool !== "env") setTool("env"); }, "params", "While it shows, the volume tool draws on the track line instead of the clips' lines."),
        slider({ label: "Track level at the playhead", min: ENV_MIN, max: ENV_MAX, step: 0.5, def: 0, key: `tenv:${t.id}`, kind: "params",
          get: () => Math.round(tEnvDbAt(tt(), playPos) * 2) / 2,
          set: (v) => { const x = tt(); if (!x.env.length && projectDur() > 0) { x.env.push({ t: 0, db: 0 }); } setTrackEnvAt(x, playPos, v, 0.05); x.showEnv = true; },
          fmt: (v) => `${sign(v)} dB`, hint: "Adds a point where the playhead is, or moves the one already there." }),
        el("div", { class: "ed-audio-acts" }, count,
          act("Clear the track line", null, () => edit("Clear track line", () => { tt().env = []; }, { kind: "params" }))));
    }
    /* ---- project tempo: beat grid and snapping */
    function tempoSection() {
      const tp = () => S.tempo;
      const bpmIn = el("input", { type: "number", class: "ed-audio-in", min: "30", max: "300", step: "0.1", "aria-label": "Project tempo in BPM" });
      bpmIn.addEventListener("change", () => {
        const v = Number(bpmIn.value);
        if (!(v >= 30 && v <= 300)) { toast("Use a tempo between 30 and 300 BPM."); bpmIn.value = tp().bpm ? String(tp().bpm) : ""; return; }
        edit("Set tempo", () => { tp().bpm = Math.round(v * 100) / 100; tp().grid = true; }, { kind: "params" });
      });
      inspCtl.push({ refresh: () => { if (document.activeElement !== bpmIn) bpmIn.value = tp().bpm ? String(tp().bpm) : ""; } });
      bpmIn.value = tp().bpm ? String(tp().bpm) : "";
      const stat = el("p", { class: "ed-audio-note", role: "status" });
      const det = act("Detect tempo", "beat", async () => {
        if (!hasClips()) return;
        det.disabled = true; stat.textContent = projectDur() > TEMPO_MAX ? "Listening to the first 10 minutes of the mix…" : "Listening to the mix…";
        try {
          // up to 10 minutes, mixed to mono at 22.05 kHz (beats live well below 10 kHz; a quarter of the work and memory)
          const to = Math.min(projectDur(), TEMPO_MAX);
          await ensureStretched(0, to);
          const buf = await renderMaster(0, to, 1, TEMPO_SR);
          const r = await runDsp("tempo", () => chansOf(buf).map((x) => x.slice()), TEMPO_SR, { maxSec: TEMPO_MAX }).promise;
          if (!alive) return;
          if (!r || !r.bpm) { stat.textContent = "No steady beat found."; return; }
          edit("Detect tempo", () => { Object.assign(tp(), { bpm: r.bpm, offset: Math.round(r.offset * 1000) / 1000, grid: true }); }, { kind: "params" });
          stat.textContent = `${r.bpm.toFixed(1)} BPM, first beat at ${fmtTime(r.offset, 3)}${r.confidence < 0.3 ? ". The beat is not very clear: check the grid." : "."}`;
          announce(`Tempo ${r.bpm.toFixed(1)} BPM`);
        } catch (e) { stat.textContent = `Could not detect: ${e.message || e}`; }
        finally { det.disabled = false; }
      });
      const scale = (k) => () => { if (!tp().bpm) return; const v = clamp(Math.round(tp().bpm * k * 100) / 100, 30, 300); edit(k > 1 ? "Double tempo" : "Halve tempo", () => { tp().bpm = v; }, { kind: "params" }); };
      return sec("Tempo and beat grid",
        el("div", { class: "ed-audio-two" },
          el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Tempo (BPM)" })), bpmIn),
          timeField("First beat", () => tp().offset, (v) => { tp().offset = v; }, "params")),
        el("div", { class: "ed-audio-acts" }, det, act("×2", null, scale(2)), act("÷2", null, scale(0.5))),
        stat,
        check("Show the beat grid", () => tp().grid && tp().bpm > 0, (on) => { tp().grid = on; }, "params", "Bars and beats on the ruler and the tracks."),
        check("Snap to beats", () => tp().snap !== false, (on) => { tp().snap = on; }, "params", "Clips, edges and the range snap to the grid while it shows."));
    }
    function trackPanel() {
      const t = trackById(sel.track);
      const nm = el("input", { type: "text", class: "ed-audio-in", maxlength: "60", "aria-label": "Track name" });
      nm.addEventListener("change", () => edit("Rename track", () => { const tt = trackById(sel.track); if (tt) tt.name = nm.value.trim().slice(0, 60) || "Track"; }, { kind: "params" }));
      inspCtl.push({ refresh: () => { const tt = trackById(sel.track); if (tt && document.activeElement !== nm) nm.value = tt.name; } }); nm.value = t.name;
      const tt = () => trackById(sel.track) || t;
      return [sec("Track",
        el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Name" })), nm),
        slider({ label: "Volume", min: -40, max: 12, step: 0.5, def: 0, get: () => tt().vol, set: (v) => { tt().vol = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: `tvol:${t.id}` }),
        slider({ label: "Pan", min: -1, max: 1, step: 0.05, def: 0, get: () => tt().pan, set: (v) => { tt().pan = v; }, fmt: (v) => (Math.abs(v) < 0.025 ? "Center" : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`), kind: "params", key: `tpan:${t.id}` }),
        el("div", { class: "ed-audio-two" },
          check("Mute", () => tt().mute, (on) => { tt().mute = on; }, "params"),
          check("Solo", () => tt().solo, (on) => { tt().solo = on; }, "params")),
        el("div", { class: "ed-audio-acts" },
          act("Delete track", "trash", () => { const id = t.id; edit("Delete track", () => { S.tracks = S.tracks.filter((x) => x.id !== id); }); sel.track = null; sel.clips.clear(); renderInspector(true); }, "ed-audio-danger"),
          act("Add track", "plus", () => edit("Add track", () => { sel.track = addTrack().id; })))),
        trackEnvSection(t),
        duckSection(t),
        sec("Track effects", note("They run on everything on this track, after each clip's own effects: EQ, then the compressor, echo and reverb.")),
        eqEditor(trackT(t.id)),
        compSection(t),
        echoSection(trackT(t.id)),
        verbSection(trackT(t.id)),
        sec("Project", rateField(), el("div", { class: "ed-audio-acts" }, act("Loudness, limiter and regions", null, () => { sel.track = null; sel.clips.clear(); syncRows(); renderInspector(true); markDirty(); })))];
    }
    function rateField() {
      const rs = el("select", { class: "ed-audio-in", "aria-label": "Project sample rate" }, [48000, 44100].map((r) => el("option", { value: String(r), text: `${r / 1000} kHz` })));
      rs.value = String(SR);
      rs.addEventListener("change", () => setProjectRate(Number(rs.value)));
      return el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Project sample rate" })), rs, el("small", { text: "Sources are converted to this rate when you add them. Exports use it unless you pick another." }));
    }
    let lastLoud = null;
    /* ---- quick jobs: three everyday tasks, one button each, each ending in the export preset that fits */
    /** The `len` seconds with the most sound in the mix (from the peak overviews, 0.25 s steps): a song's chorus, usually. */
    function loudestSpan(len) {
      const dur = projectDur();
      if (dur <= len + 0.01) return { a: 0, b: dur };
      const F = 0.25, n = Math.ceil(dur / F), e = new Float64Array(n), o = [0, 0];
      const anySolo = S.tracks.some((t) => t.solo);
      for (const t of S.tracks) {
        const tl = trackLevel(t, anySolo);
        if (!(tl > 0)) continue;
        for (const c of t.clips) {
          const pk = peaksOf.get(c.src);
          if (!pk) continue;
          const g = dbToLin(c.gainDb) * (c.norm || 1) * tl, d = clipDur(c);
          for (let tau = 0; tau < d; tau += F) {
            const t1 = Math.min(d, tau + F), s0 = srcAtTau(c, c.reverse ? t1 : tau), s1 = srcAtTau(c, c.reverse ? tau : t1);
            peakRange(pk, s0 * SR, Math.max(s0 * SR + 1, s1 * SR), o);
            const v = Math.max(-o[0], o[1]) * g * clipEnv(c, (tau + t1) / 2), i = Math.floor((c.start + tau) / F);
            if (i >= 0 && i < n) e[i] += v * v;
          }
        }
      }
      const w = Math.max(1, Math.round(len / F));
      let sum = 0, best = -1, bi = 0;
      for (let i = 0; i < n; i++) {
        sum += e[i];
        if (i >= w) sum -= e[i - w];
        if (i >= w - 1 && sum > best * (1 + 1e-9) + 1e-12) { best = sum; bi = i - w + 1; }
      }
      const a = clamp(bi * F, 0, Math.max(0, dur - len));
      return { a, b: Math.min(dur, a + len) };
    }
    function jobRingtone() {
      if (!hasClips()) return;
      const had = rangeOk();
      if (!had) { const r = loudestSpan(RING_MAX); sel.range = { a: r.a, b: r.b }; sel.rangeAll = true; sel.clips.clear(); sel.marker = null; }
      const { a, b } = sel.range;
      seek(a); ensureVisible(a); renderInspector(true); refreshInfo(); markDirty();
      announce(had ? `Ringtone from your selection, ${fmtTime(a)} to ${fmtTime(Math.min(b, a + RING_MAX))}` : `Picked the loudest ${Math.round(b - a)} seconds, ${fmtTime(a)} to ${fmtTime(b)}. Drag the selection's edges to change it.`);
      openExport("ring");
    }
    /** Tracks the voice jobs work on: the selected track, or every track that has clips (but not one ducking as music). */
    const voiceTracks = () => { const t = sel.track && trackById(sel.track); return t && t.clips.length && !(t.duck && t.duck.live) ? [t] : S.tracks.filter((x) => x.clips.length && !(x.duck && x.duck.live)); };
    function cleanVoice(t) {
      for (const c of t.clips) {
        c.fx.lowcut.on = true; c.fx.lowcut.f = 80;
        c.fx.nr.on = true; c.fx.nr.amount = Math.max(15, c.fx.nr.amount || 0);
        c.fx.deess.on = true;
        const b = defaultEq(); (EQ_PRESETS.find((x) => x[0] === "voice") || [])[2](b); b[0].on = false; c.eq = { bands: b }; c.eqOn = true;
      }
      Object.assign(t.comp, (COMP_PRESETS.find((x) => x[0] === "podcast") || [])[2], { on: true });
    }
    function jobCleanVoice() {
      const ts = voiceTracks();
      if (!ts.length) return;
      edit("Quick job: clean up a voice", () => { for (const t of ts) cleanVoice(t); S.limiter.on = true; });
      announce(`Cleaned up ${ts.length === 1 ? ts[0].name : `${ts.length} tracks`}: noise reduction, de-ess, voice EQ and a podcast compressor. Export uses the Podcast preset (−16 LUFS).`);
      openExport("podcast");
    }
    /** The track that is most likely the music: the one that sounds most of the time it spans (voices pause). */
    function guessMusic() {
      let best = null, bestF = -1;
      for (const t of S.tracks) {
        if (!t.clips.length) continue;
        let on = 0, span = 0;
        for (const c of t.clips) { span += clipDur(c); for (const [x, y] of clipActivity(c, -40)) on += y - x; }
        const f = span > 0 ? on / span : 0;
        if (f > bestF + 1e-6) { bestF = f; best = t; }
      }
      return best;
    }
    let jobMusicId = null;
    function jobVoiceOverMusic() {
      const withClips = S.tracks.filter((t) => t.clips.length);
      if (withClips.length < 2) { toast("Add a voice recording and a music file first: each goes on its own track."); return; }
      const m = (jobMusicId && trackById(jobMusicId)) || guessMusic();
      if (!m) return;
      edit("Quick job: voice over music", () => {
        m.duck.live = true; m.duck.amt = m.duck.amt || 12;
        for (const t of withClips) if (t !== m) cleanVoice(t);
        S.limiter.on = true;
      });
      announce(`${m.name} now ducks 12 dB under the voice and comes back up in the pauses. Voices are cleaned up. Export uses the Podcast preset.`);
      openExport("podcast");
    }
    /** Show the quick jobs (project inspector) and put the keyboard on the first one. */
    function showJobs() {
      if (!hasClips()) { toast("Open a file first: drop it here or press Add. Then pick a quick job."); return; }
      sel.clips.clear(); sel.track = null; sel.marker = null;
      syncRows(); renderInspector(true); refreshInfo(); markDirty();
      if (phoneMQ.matches) toggleSheet(true);
      const first = inspEl.querySelector(".ed-audio-job");
      if (first) { first.scrollIntoView({ block: "nearest" }); first.focus({ preventScroll: true }); }
      announce("Quick jobs: make a ringtone, clean up a voice, or voice over music");
    }
    function quickJobs() {
      if (!hasClips()) return null;
      const withClips = S.tracks.filter((t) => t.clips.length);
      const job = (label, sub, fn, id) => el("button", { type: "button", class: "ed-audio-job", "data-job": id, onClick: fn }, el("b", { text: label }), el("small", { text: sub }));
      let musicSel = null;
      if (withClips.length >= 2) {
        const g = (jobMusicId && trackById(jobMusicId)) || guessMusic();
        musicSel = el("select", { class: "ed-audio-in", "aria-label": "Music track" }, withClips.map((t) => el("option", { value: t.id, text: t.name })));
        if (g) musicSel.value = g.id;
        musicSel.addEventListener("change", () => { jobMusicId = musicSel.value; });
      }
      return sec("Quick jobs",
        el("div", { class: "ed-audio-jobs" },
          job("Make a ringtone", rangeOk() ? "from the selection, 30 s, faded" : "the loudest 30 s, faded", jobRingtone, "ring"),
          job("Clean up a voice", "less noise, clearer, even level", jobCleanVoice, "voice"),
          withClips.length >= 2 ? job("Voice over music", "music ducks under the voice", jobVoiceOverMusic, "duck") : null),
        musicSel ? el("label", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: "Music track (for Voice over music)" })), musicSel) : null,
        note(withClips.length >= 2 ? "Each job sets things you can still change in the inspector, then opens Export with the right preset." : "Each job sets things you can still change in the inspector, then opens Export with the right preset. Add a second file (music) for Voice over music."));
    }
    function projectPanel() {
      const list = el("ul", { class: "ed-audio-markers" });
      for (const m of [...S.markers].sort((a, b) => a.t - b.t)) {
        const isReg = m.end != null && m.end > m.t;
        const lab = el("input", { type: "text", class: "ed-audio-in", value: m.label, maxlength: "40", "aria-label": `Label of the ${isReg ? "region" : "marker"} at ${fmtTime(m.t)}` });
        lab.addEventListener("change", () => edit(isReg ? "Rename region" : "Rename marker", () => { m.label = lab.value.trim().slice(0, 40); }, { kind: "params" }));
        list.append(el("li", { class: `${sel.marker === m.id ? "is-sel" : ""} ${isReg ? "is-region" : ""}` },
          el("button", { type: "button", class: "ed-audio-mt", title: isReg ? "Select this region" : "Go to this marker", text: isReg ? `${fmtTime(m.t)}–${fmtTime(m.end)}` : fmtTime(m.t), onClick: () => {
            sel.marker = m.id; seek(m.t); ensureVisible(m.t);
            if (isReg) { sel.range = { a: m.t, b: m.end }; sel.rangeAll = true; sel.clips.clear(); }
            renderInspector(true); refreshInfo(); markDirty();
          } }),
          lab,
          el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm", "aria-label": `Delete ${isReg ? "region" : "marker"} ${m.label}`, onClick: () => { edit(isReg ? "Delete region" : "Delete marker", () => { S.markers = S.markers.filter((x) => x.id !== m.id); }); } }, icon("trash"))));
      }
      const lim = () => S.limiter;
      const loudOut = el("output", { class: "ed-audio-loud", "aria-live": "polite" });
      const showLoud = (r) => {
        if (!r) { loudOut.replaceChildren(); return; }
        loudOut.replaceChildren(
          el("span", {}, el("b", { text: Number.isFinite(r.integrated) ? `${r.integrated.toFixed(1)} LUFS` : "silent" }), " integrated"),
          el("span", {}, el("b", { text: `${Number.isFinite(r.truePeakDb) ? r.truePeakDb.toFixed(1) : "−∞"} dBTP` }), " true peak"),
          el("span", {}, el("b", { text: Number.isFinite(r.shortTermMax) ? `${r.shortTermMax.toFixed(1)} LUFS` : "–" }), " loudest 3 s"),
          el("small", { text: Number.isFinite(r.integrated) ? loudAdvice(r) : "" }));
      };
      showLoud(lastLoud);
      const analyze = act("Analyze loudness", null, async () => {
        if (!hasClips()) return;
        analyze.disabled = true; loudOut.textContent = "Measuring…";
        try {
          await ensureStretched(0, projectDur());
          const buf = await renderMaster(0, projectDur(), 2, SR);
          lastLoud = DSP.loudness(chansOf(buf), SR);
          if (alive) { showLoud(lastLoud); announce(`Integrated loudness ${lastLoud.integrated.toFixed(1)} LUFS, true peak ${lastLoud.truePeakDb.toFixed(1)} dBTP`); }
        } catch (e) { loudOut.textContent = `Could not measure: ${e.message || e}`; }
        analyze.disabled = false;
      });
      return [quickJobs(), sec("Project",
        slider({ label: "Master volume", min: -40, max: 12, step: 0.5, def: 0, get: () => S.masterDb, set: (v) => { S.masterDb = v; }, fmt: (v) => `${sign(v)} dB`, kind: "params", key: "master" }),
        rateField(),
        check("Crossfade overlapping clips", () => S.xfade !== false, (on) => { S.xfade = on; }, "params", "Where two clips on a track overlap, one fades out as the other fades in (equal power, no dip).")),
        tempoSection(),
        recordingSection(),
        sec("Loudness",
          check("Limit peaks", () => lim().on, (on) => { lim().on = on; }, "params", "A brick-wall limiter on the mix: nothing goes over the ceiling, so you can turn up without clipping."),
          slider({ label: "Ceiling", min: -6, max: 0, step: 0.1, def: -1, get: () => lim().ceiling, set: (v) => { lim().ceiling = v; lim().on = true; }, fmt: (v) => `${v.toFixed(1)} dBTP`, kind: "params", key: "limc" }),
          el("div", { class: "ed-audio-acts" }, analyze, act("Shorten pauses…", null, () => openTruncate(false))),
          loudOut,
          note("Podcasts aim for −16 LUFS and music streaming for −14 LUFS. The export presets get there for you.")),
        sec("Markers and regions", S.markers.length ? list : note(TOUCH ? "Tap the flag button to drop a marker at the playhead. Select a range and choose Add region to name a part (a chapter, a ringtone)." : "Press M to drop a marker at the playhead. Select a range and press ⇧M to add a region. Regions can be exported as separate files.")),
        hasClips() ? sec("Tips", note(TOUCH ? "Tap a clip to select it, then drag to move it. Long-press for a menu; keep your finger down and drag to select a span to cut, copy, fade or delete." : "Click a clip to edit its effects. Drag on empty space to select a range, then cut, copy or delete it.")) : null];
    }
    function loudAdvice(r) {
      const near = (x, t) => Math.abs(x - t) <= 1;
      if (near(r.integrated, -16)) return "On target for podcasts (−16 LUFS).";
      if (near(r.integrated, -14)) return "On target for music streaming (−14 LUFS).";
      if (r.integrated < -20) return "Quiet next to most podcasts and music. Export with a loudness preset to bring it up.";
      if (r.truePeakDb > -0.5) return "Peaks reach the top: turn on Limit peaks or export with a preset to avoid clipping.";
      return "Export with a loudness preset to match podcasts (−16) or streaming (−14).";
    }

    /* ---- range operations */
    function opSplitRange() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = affectedTracks();
      const mids = [];
      const done = edit("Split into clips", () => {
        for (const id of ids) { const t = trackById(id); if (!t) continue; splitTrackAt(t, a); splitTrackAt(t, b); }
        for (const id of ids) { const t = trackById(id); if (t) for (const c of t.clips) if (c.start >= a - EPS && clipEnd(c) <= b + EPS) mids.push(c.id); }
      });
      if (!mids.length) { toast("There is no audio in the selection."); return; }
      sel.range = null; sel.clips = new Set(mids);
      renderInspector(true); refreshInfo(); markDirty();
      announce(done ? `Split into ${mids.length} clip${mids.length === 1 ? "" : "s"}. Their effects now apply to the selection only.` : "Selected the clips in the range");
    }
    /** Fade the selection: split at its edges, then a fade over the clip(s) inside it (Audacity's Fade In / Fade Out). */
    function opFadeRange(fadeIn) {
      if (!rangeOk()) return;
      const { a, b } = sel.range, ids = affectedTracks();
      let n = 0;
      edit(fadeIn ? "Fade in" : "Fade out", () => {
        for (const id of ids) {
          const t = trackById(id); if (!t) continue;
          splitTrackAt(t, a); splitTrackAt(t, b);
          for (const c of t.clips) {
            if (c.start < a - EPS || clipEnd(c) > b + EPS) continue;
            const d = clipDur(c);
            if (fadeIn) { c.fadeIn = d; c.fadeOut = 0; }
            else { c.fadeOut = d; c.fadeIn = 0; }
            n++;
          }
        }
      });
      if (!n) toast("There is no audio in the selection.");
      else announce(fadeIn ? "Faded in" : "Faded out");
    }
    /** Learn the noise from the selection (pure background noise) and turn noise reduction on for that track's clips. */
    function opLearnNoise() {
      if (!rangeOk()) return;
      const { a, b } = sel.range;
      if (b - a < 0.1) { toast("Select at least 0.1 s of pure noise (a pause with no speech or music)."); return; }
      const ids = sel.track && !sel.rangeAll ? [sel.track] : S.tracks.map((t) => t.id);
      let hit = null;
      for (const id of ids) { const t = trackById(id); const c = t && t.clips.find((x) => x.start < b && clipEnd(x) > a && buffers.has(x.src)); if (c) { hit = { t, c }; break; } }
      if (!hit) { toast("There is no audio in the selection to learn from."); return; }
      const { t, c } = hit;
      const buf = buffers.get(c.src), sp = c.speed;
      const ta = Math.max(a, c.start) - c.start, tb = Math.min(b, clipEnd(c)) - c.start;
      let s0 = c.reverse ? c.srcIn + c.srcDur - tb * sp : c.srcIn + ta * sp, s1 = c.reverse ? c.srcIn + c.srcDur - ta * sp : c.srcIn + tb * sp;
      const f0 = clamp(Math.floor(s0 * buf.sampleRate), 0, buf.length), f1 = clamp(Math.ceil(s1 * buf.sampleRate), f0, buf.length);
      const pr = DSP.profileOf(chansOf(buf), buf.sampleRate, f0, f1);
      if (!pr) { toast("That selection is too short to learn from."); return; }
      const id = uid("n");
      const label = `${t.name} at ${fmtTime(a)} (${(b - a).toFixed(1)} s)`;
      edit("Learn noise", () => {
        S.noise[id] = { sr: pr.sr, n: pr.n, db: Array.from(pr.db, (x) => Math.round(x * 10) / 10), label };
        for (const x of t.clips) { x.fx.nr.on = true; x.fx.nr.profile = id; }
        // forget profiles no clip uses
        const used = new Set(); for (const tr of S.tracks) for (const x of tr.clips) if (x.fx.nr.profile) used.add(x.fx.nr.profile);
        for (const k of Object.keys(S.noise)) if (!used.has(k)) delete S.noise[k];
      }, { kind: "params" });
      toast(`Learned the noise. Noise reduction is on for the clips of ${t.name}.`);
      announce("Noise profile learned");
    }
    function opAddRegion() {
      if (!rangeOk()) return;
      const { a, b } = sel.range, id = uid("m");
      const n = S.markers.filter((m) => m.end != null).length + 1;
      edit("Add region", () => { S.markers.push({ id, t: a, end: b, label: `Region ${n}` }); }, { kind: "params" });
      sel.marker = id;
      renderInspector(true); markDirty();
      announce(`Region ${n} added`);
    }
    /** Shorten every pause longer than `min` to `keep` seconds, on all tracks together (so they stay in sync). */
    function openTruncate(inRange) {
      if (!hasClips()) return;
      const span = inRange && rangeOk() ? { a: sel.range.a, b: sel.range.b } : { a: 0, b: projectDur() };
      const thr = el("input", { type: "number", class: "ed-audio-in", min: "-80", max: "-10", step: "1", value: "-40", "aria-label": "Quieter than (dB)" });
      const min = el("input", { type: "number", class: "ed-audio-in", min: "0.1", max: "30", step: "0.1", value: "0.8", "aria-label": "Pauses longer than (seconds)" });
      const keep = el("input", { type: "number", class: "ed-audio-in", min: "0", max: "10", step: "0.05", value: "0.4", "aria-label": "Shorten them to (seconds)" });
      const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "Shorten pauses" });
      const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" },
        note(`Finds the pauses ${inRange && rangeOk() ? "in the selection" : "in the whole project"} and makes them shorter, on every track together.`),
        el("label", { class: "ed-audio-fld" }, el("span", { text: "Quieter than (dB)" }), thr),
        el("div", { class: "ed-audio-two" },
          el("label", { class: "ed-audio-fld" }, el("span", { text: "Pauses longer than (s)" }), min),
          el("label", { class: "ed-audio-fld" }, el("span", { text: "Shorten them to (s)" }), keep)),
        el("div", { class: "ed-audio-dlg__f" }, el("button", { type: "button", class: "ed-audio-btn", text: "Cancel", onClick: () => d.close() }), ok));
      const d = makeDlg("Shorten pauses", form);
      let go = false;
      form.addEventListener("submit", () => { go = true; });
      d.addEventListener("close", () => {
        d.remove();
        if (go) truncateSilence(span, clamp(Number(thr.value) || -40, -90, -6), clamp(Number(min.value) || 0.8, 0.05, 60), clamp(Number(keep.value) || 0, 0, 30));
      });
      openDlg(d); thr.select();
    }
    async function truncateSilence(span, thrDb, minDur, keep) {
      if (minDur <= keep) { toast("Pick a pause length longer than what you shorten them to."); return; }
      setBusy("Finding pauses…");
      try {
        await ensureStretched(span.a, span.b);
        const buf = await renderMix({ from: span.a, to: span.b, channels: 2, sr: SR, master: false });
        const sil = DSP.silences(chansOf(buf), SR, thrDb, minDur);
        if (!alive) return;
        if (!sil.length) { toast("No pauses that long and that quiet were found."); return; }
        const ids = S.tracks.map((t) => t.id);
        let cut = 0;
        edit("Shorten pauses", () => {
          for (let i = sil.length - 1; i >= 0; i--) {
            const [s0, s1] = sil[i];
            const a = span.a + s0 + keep / 2, b = span.a + s1 - keep / 2;
            if (b - a < 0.01) continue;
            removeRange(ids, a, b, true);
            for (const m of S.markers) { if (m.t >= b) m.t -= b - a; else if (m.t > a) m.t = a; if (m.end != null) { if (m.end >= b) m.end -= b - a; else if (m.end > a) m.end = a; } }
            cut += b - a;
          }
        });
        sel.range = null; renderInspector(true); markDirty();
        toast(`Shortened ${sil.length} pause${sil.length === 1 ? "" : "s"}: ${cut.toFixed(1)} s shorter.`);
        announce(`Shortened ${sil.length} pauses`);
      } catch (e) { toast(`Could not shorten pauses: ${e.message || e}`, "err"); }
      finally { setBusy(null); }
    }
    const chansOf = (buf) => { const out = []; for (let ch = 0; ch < buf.numberOfChannels; ch++) out.push(buf.getChannelData(ch)); return out; };
    function renderInspector(force) {
      const sig = sel.clips.size ? `c:${[...sel.clips].join(",")}` : sel.track && trackById(sel.track) && S.tracks.length ? `t:${sel.track}` : `p:${S.markers.length}:${sel.marker || ""}`;
      const full = `${sig}|${rangeOk() ? "r" : ""}`;
      if (!force && full === inspSig) { for (const c of inspCtl) c.refresh(); return; }
      inspSig = full;
      inspCtl = [];
      const kids = [];
      kids.push(el("div", { class: "ed-audio-insp__h" }, el("span", { class: "ed-audio-cap", text: "Inspector" }), el("button", { type: "button", class: "ed-audio-btn ed-audio-btn--sm ed-audio-only-s", "aria-label": "Close inspector", onClick: () => toggleSheet(false) }, icon("close"))));
      if (rangeOk()) kids.push(rangePanel());
      if (sel.clips.size && selectedClips().length) kids.push(...clipPanel());
      else if (sel.track && trackById(sel.track)) kids.push(...trackPanel());
      else kids.push(...projectPanel());
      const scrollTop = inspEl.scrollTop;
      inspEl.replaceChildren(...kids.filter(Boolean));
      inspEl.scrollTop = force ? scrollTop : scrollTop;
    }
    function syncInspector() {
      const f = findFirstSelectedMissing();
      renderInspector(f);
    }
    function findFirstSelectedMissing() {
      for (const id of [...sel.clips]) if (!findClip(id)) sel.clips.delete(id);
      return false;
    }

    /* ---------------------------------------------------------- engine bridge */
    const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "mkv", "webm", "avi", "mpg", "mpeg", "3gp", "ogv"]);
    let engineHandle = null;
    async function engineRun(job, name, data, { inFmt, outFmt, tools, onEvent } = {}) {
      const bridge = window.OXI_WASM_BRIDGE;
      if (!bridge) throw new Error("The in-browser engine is not available on this page.");
      const manifest = await bridge.loadManifest();
      const mod = bridge.pickModule(manifest, { tools: tools || [], inFmts: inFmt ? [inFmt] : [], outFmt: outFmt || null });
      if (!mod) throw new Error("This build of the engine has no module for that file type.");
      const { client } = await bridge.getClient();
      const h = client.run(job, [{ name, data }], { module: mod.name, onEvent });
      engineHandle = h;
      try {
        const res = await h.result;
        const out = (res.outputs || []).find((o) => o.data);
        if (!out) {
          const f = res.summary && res.summary.failures && res.summary.failures[0];
          throw new Error(f && f.message ? f.message : "The engine produced no output.");
        }
        return out;
      } finally { engineHandle = null; }
    }
    async function browserDecode(ab) {
      const oc = new OfflineAudioContext(2, 1, SR);
      const buf = await oc.decodeAudioData(ab.slice(0));
      if (!buf.length) throw new Error("empty");
      return buf;
    }
    /** Decode any audio or video file to a 48 kHz AudioBuffer; returns the bytes the browser could decode, for the session store. */
    async function decodeAny(name, ab) {
      try { return { buf: await browserDecode(ab), bytes: ab, name }; } catch { /* try the engine */ }
      const bridge = window.OXI_WASM_BRIDGE;
      if (!bridge) throw new Error("Your browser cannot decode this file, and the engine is not available on this page.");
      const manifest = await bridge.loadManifest();
      let cur = { name, data: ab.slice(0) };
      const ext = extOf(name);
      setBusy(`Loading the engine to read ${name}…`);
      if (VIDEO_EXT.has(ext) || bridge.formatOf(manifest, name) === null) {
        let out;
        try { out = await engineRun({ pipeline: { steps: [{ tool: "video.extract-audio" }] } }, name, cur.data, { tools: ["video.extract-audio"] }); }
        catch (e) { throw new Error(VIDEO_EXT.has(ext) ? `Could not take the audio from this video: ${e.message}` : `This file type is not supported (${ext || "no extension"}).`); }
        const ab2 = out.data;
        try { return { buf: await browserDecode(ab2.slice(0)), bytes: ab2, name: out.name || `${stem(name)}.m4a` }; } catch { /* needs the audio module */ }
        cur = { name: out.name || `${stem(name)}.m4a`, data: ab2 };
      }
      setBusy(`Converting ${cur.name} to WAV…`);
      const fmt = bridge.formatOf(manifest, cur.name);
      const wav = await engineRun({ format: "wav" }, cur.name, cur.data.slice(0), { inFmt: fmt, outFmt: "wav" });
      return { buf: await browserDecode(wav.data.slice(0)), bytes: wav.data, name: `${stem(name)}.wav` };
    }

    /* ---------------------------------------------------------- import */
    const busyEl = el("div", { class: "ed-audio-busy", role: "status", hidden: true });
    tlEl.append(busyEl);
    function setBusy(text) {
      fr.busy(text || null);
      busyEl.hidden = !text;
      busyEl.textContent = text || "";
      root.classList.toggle("is-busy", !!text);
    }
    let importing = Promise.resolve();
    function importFiles(files, opts) {
      const list = files.filter((f) => f && f.size > 0);
      if (!list.length) { toast("That file is empty."); return importing; }
      importing = importing.then(async () => {
        for (const f of list) {
          if (!alive) return;
          try { await importOne(f, opts); }
          catch (e) { toast(`Could not open ${f.name}: ${e && e.message ? e.message : e}`, "err"); }
        }
        setBusy(null);
      });
      return importing;
    }
    function registerSource(name, buf, bytes) {
      const id = uid("s");
      buffers.set(id, buf);
      peaksOf.set(id, buildPeaks(buf));
      srcBlobs.set(id, { name, bytes });
      store.set(`src:${id}`, { name, bytes }).then((ok) => { if (!ok && !storageWarned) { storageWarned = true; toast("The session could not be saved (storage is full or blocked). Your edits still work."); } });
      return { id, meta: { id, name, frames: buf.length, ch: buf.numberOfChannels } };
    }
    let storageWarned = false;
    async function importOne(file, opts = {}) {
      if (file.size > 600e6) throw new Error("this file is larger than 600 MB, which the browser cannot hold decoded");
      setBusy(`Reading ${file.name}…`);
      const ab = await file.arrayBuffer();
      setBusy(`Decoding ${file.name}…`);
      await new Promise((r) => setTimeout(r, 0));
      const dec = await decodeAny(file.name, ab);
      setBusy(`Drawing the waveform of ${file.name}…`);
      await new Promise((r) => setTimeout(r, 0));
      const wasEmpty = !hasClips();
      const { id, meta } = registerSource(file.name, dec.buf, dec.bytes);
      meta.name = file.name;
      let clipId = null;
      edit("Add audio", () => {
        S.sources[id] = meta;
        let tr = opts.trackId ? trackById(opts.trackId) : null;
        if (!tr) { tr = addTrack(stem(file.name).slice(0, 40)); }
        const c = makeClip(id, tr.clips.length || !opts.trackId ? (opts.at || 0) : 0);
        tr.clips.push(c);
        clipId = c.id;
        if (wasEmpty && S.name === "Untitled project") S.name = stem(file.name).slice(0, 80);
        sel.track = tr.id;
      });
      selectClips([clipId], false);
      if (wasEmpty || projectDur() * view.pps > laneW) fitView();
      setBusy(null);
      announce(`Added ${file.name}`);
    }
    function openSample() {
      const specs = [["Sample chords.wav", "chords"], ["Sample beat.wav", "beat"]];
      const made = specs.map(([name, kind]) => {
        const buf = synthSample(kind, SR);
        const bytes = encodeWav([buf.getChannelData(0), buf.getChannelData(1)], SR, 16);
        return { ...registerSource(name, buf, bytes), name };
      });
      edit("Open sample", () => {
        made.forEach((m, i) => {
          m.meta.name = m.name;
          S.sources[m.id] = m.meta;
          const t = addTrack(i ? "Beat" : "Chords");
          if (i) t.vol = -3;
          t.clips.push(makeClip(m.id, 0));
        });
        S.name = "Sample project";
      });
      sel.clips.clear(); sel.track = null;
      fitView(); renderInspector(true);
    }

    /* ---------------------------------------------------------- empty state */
    {
      const browse = el("button", { type: "button", class: "ed-audio-btn ed-audio-primary", onClick: () => fileInput.click() }, icon("open"), el("span", { text: "Choose files" }));
      const sample = el("button", { type: "button", class: "ed-audio-btn", onClick: openSample }, icon("sample"), el("span", { text: "Try a sample" }));
      const recB = el("button", { type: "button", class: "ed-audio-btn ed-audio-drop__rec", onClick: () => startRecording() }, icon("mic"), el("span", { text: "Record" }));
      const pasteB = el("button", { type: "button", class: "ed-audio-btn", onClick: async () => {
        try {
          const items = await navigator.clipboard.read();
          const files = [];
          for (const it of items) for (const type of it.types) if (/^(audio|video)\//.test(type)) { const b = await it.getType(type); files.push(new File([b], `pasted.${type.split("/")[1].replace("mpeg", "mp3")}`, { type })); }
          if (files.length) importFiles(files); else toast("The clipboard has no audio. Copy a file, then press Paste.");
        } catch { toast("The browser would not let this page read the clipboard. Press " + MOD + "V instead."); }
      } }, icon("paste"), el("span", { text: "Paste" }));
      emptyEl.append(el("div", { class: "ed-audio-drop" },
        el("div", { class: "ed-audio-drop__ic" }, icon("sample")),
        el("h2", { text: "Open audio" }),
        el("p", { text: `${TOUCH ? "Choose audio or video files." : "Drop audio or video here."} MP3, M4A, AAC, WAV, FLAC, Ogg, Opus, MP4, MOV, WebM and MKV work. Add more files to mix them on separate tracks.` }),
        el("div", { class: "ed-audio-drop__b" }, browse, recB, pasteB, sample),
        el("p", { class: "ed-audio-drop__jobs", text: "Then pick a quick job in the inspector: make a ringtone, clean up a voice recording, or put a voice over music." }),
        el("small", { text: "Everything stays in this tab. Nothing is uploaded." }),
        TOUCH ? null : el("small", { class: "ed-audio-drop__k" }, "Press ", el("kbd", { text: "?" }), " for keyboard shortcuts.")));
      emptyEl.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); emptyEl.classList.add("is-over"); } });
      emptyEl.addEventListener("dragleave", () => emptyEl.classList.remove("is-over"));
      emptyEl.addEventListener("drop", (e) => { emptyEl.classList.remove("is-over"); if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); importFiles(Array.from(e.dataTransfer.files)); } });
    }

    /** Switch the project between 44.1 and 48 kHz: every source is decoded again at the new rate. */
    async function setProjectRate(r) {
      if (r === SR || (r !== 44100 && r !== 48000)) return;
      const prev = SR;
      if (playing) pause();
      stopGrain();
      const ids = Object.keys(S.sources).filter((id) => srcBlobs.has(id));
      if (ids.length) setBusy(`Converting the project to ${r / 1000} kHz…`);
      try {
        SR = r;
        const fresh = [];
        for (const id of ids) fresh.push([id, await browserDecode(srcBlobs.get(id).bytes)]);
        for (const [id, buf] of fresh) { buffers.set(id, buf); peaksOf.set(id, buildPeaks(buf)); if (S.sources[id]) S.sources[id].frames = buf.length; }
        S.rate = r;
        stretchCache.clear(); clearFx();
        for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } }
        stretchJobs.clear(); refreshPrep();
        changed("structure");
        toast(`The project now runs at ${r / 1000} kHz.`);
      } catch (e) {
        SR = prev;
        toast(`Could not change the rate: ${e && e.message ? e.message : e}`, "err");
      } finally { setBusy(null); renderInspector(true); }
    }

    /* ---------------------------------------------------------- session persistence */
    let persistTimer = null;
    function persistSoon() { if (persistTimer) clearTimeout(persistTimer); fr.status(Object.keys(S.sources || {}).length ? "saving" : ""); persistTimer = setTimeout(persistNow, 600); }
    function persistNow() {
      persistTimer = null;
      const has = Object.keys(S.sources || {}).length > 0;
      return Promise.resolve(store.set("session", { v: 1, state: S, view: { pps: view.pps, t0: view.t0 }, playPos })).then((r) => {
        if (alive) fr.status(!has ? "" : r === false ? "error" : "saved");
        return r;
      }, () => { if (alive) fr.status("error"); return false; });
    }
    async function restore() {
      const sess = await store.get("session");
      if (!sess || !sess.state || !alive) return false;
      const st = sess.state;
      const ids = Object.keys(st.sources || {});
      if (!ids.length) return false;
      SR = st.rate === 44100 ? 44100 : DEFAULT_SR;
      setBusy("Restoring your last session…");
      const lost = [];
      for (const id of ids) {
        const rec = await store.get(`src:${id}`);
        try {
          if (!rec || !rec.bytes) throw new Error("missing");
          const buf = await browserDecode(rec.bytes);
          buffers.set(id, buf); peaksOf.set(id, buildPeaks(buf)); srcBlobs.set(id, rec);
          st.sources[id].frames = buf.length; st.sources[id].ch = buf.numberOfChannels;
        } catch { lost.push(st.sources[id].name || id); delete st.sources[id]; }
      }
      for (const t of st.tracks) t.clips = t.clips.filter((c) => st.sources[c.src]);
      if (!alive) return false;
      S = upgradeState(st);
      S.rate = SR;
      if (sess.view) { view.pps = clamp(sess.view.pps || 80, MIN_PPS, MAX_PPS); view.t0 = Math.max(0, sess.view.t0 || 0); }
      playPos = Math.max(0, sess.playPos || 0);
      setBusy(null);
      if (lost.length) toast(`Could not restore ${lost.join(", ")}. The rest is back.`);
      else if (hasClips()) toast("Restored your last session. Use New to start over.");
      return hasClips();
    }
    function newProject(ask) {
      const go = () => {
        stopNodes(); playing = false; stopGrain();
        S = newState();
        buffers.clear(); peaksOf.clear(); srcBlobs.clear(); stretchCache.clear(); clearFx(); for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } } stretchJobs.clear(); refreshPrep();
        undoStack.length = 0; redoStack.length = 0; lastKey = null; histBase = 0; refreshHistory();
        sel.clips.clear(); sel.track = null; sel.range = null; sel.marker = null; clipboard = null;
        playPos = 0; view.t0 = 0; view.pps = 80;
        store.clear();
        changed("structure"); renderInspector(true); refreshTransport();
        toast("Started a new project.");
      };
      if (!ask || !hasClips()) { go(); return; }
      const ok = el("button", { type: "submit", class: "ed-audio-btn ed-audio-primary", text: "Start new project" });
      const form = el("form", { method: "dialog", class: "ed-audio-dlg__b" },
        el("p", { text: "This clears the project and the saved session in this browser. Export first if you want to keep the result." }),
        el("div", { class: "ed-audio-dlg__f" }, el("button", { type: "button", class: "ed-audio-btn", text: "Keep editing", onClick: () => d.close() }), ok));
      const d = makeDlg("Start a new project?", form);
      let yes = false;
      form.addEventListener("submit", () => { yes = true; });
      d.addEventListener("close", () => { d.remove(); if (yes) go(); });
      openDlg(d);
    }

    /* ---------------------------------------------------------- export */
    let mp3Ok = false; // set when the engine manifest lists audio.encode.mp3
    const FORMATS = [
      { id: "wav", label: "WAV", ext: "wav", mime: "audio/wav" },
      { id: "mp3", label: "MP3", ext: "mp3", mime: "audio/mpeg", needs: "mp3" },
      { id: "m4a", label: "M4A (AAC)", ext: "m4a", mime: "audio/mp4", needs: "aac" },
      { id: "flac", label: "FLAC", ext: "flac", mime: "audio/flac" },
      { id: "opus", label: "Opus", ext: "opus", mime: "audio/ogg; codecs=opus" },
      { id: "ogg", label: "Ogg Vorbis", ext: "ogg", mime: "audio/ogg" },
    ];
    const RATES = { wav: [48000, 44100, 32000, 22050, 16000], mp3: [48000, 44100, 32000, 22050, 16000], m4a: [48000, 44100], flac: [48000, 44100, 32000, 22050, 16000], opus: [48000, 24000, 16000], ogg: [48000, 44100, 32000, 22050] };
    const fmtOk = (f) => !f.needs || (f.needs === "mp3" ? mp3Ok : aacOk);
    /** One click sets everything for a common job; changing any setting after that makes it a custom export. */
    const PRESETS = [
      { id: "podcast", label: "Podcast", sub: "−16 LUFS", set: () => ({ fmt: mp3Ok ? "mp3" : aacOk ? "m4a" : "opus", mp3rate: 128, bitrate: 128, norm: true, target: -16, rate: 44100, ring: false, fade: false }) },
      { id: "stream", label: "Streaming", sub: "−14 LUFS WAV", set: () => ({ fmt: "wav", bits: 24, norm: true, target: -14, rate: 0, ch: 2, ring: false, fade: false }) },
      { id: "lossless", label: "Lossless", sub: "FLAC 24-bit", set: () => ({ fmt: "flac", bits: 24, norm: false, rate: 0, ring: false, fade: false }) },
      { id: "memo", label: "Voice memo", sub: "small, mono", set: () => ({ fmt: "opus", bitrate: 64, ch: 1, norm: true, target: -16, rate: 48000, ring: false, fade: false }) },
      { id: "ring", label: "Ringtone", sub: "30 s, faded", set: () => ({ fmt: aacOk ? "m4a" : mp3Ok ? "mp3" : "ogg", bitrate: 192, mp3rate: 192, quality: 6, norm: true, target: -14, rate: 44100, ch: 2, ring: true, fade: true, scope: rangeOk() ? "sel" : "all" }) },
    ];
    const RING_MAX = 30;
    const EXP_KEY = "oxi-audio-export";
    const EXP = Object.assign({ fmt: "wav", scope: "all", ch: 0, rate: 0, bits: 16, bitrate: 128, mp3rate: 192, quality: 5, norm: false, target: -16, preset: "", ring: false, fade: false }, (() => { try { return JSON.parse(localStorage.getItem(EXP_KEY) || "{}"); } catch { return {}; } })());
    let exporting = null;
    const expUi = {};
    function buildExportDialog() {
      const custom = (fn) => () => { EXP.preset = ""; EXP.ring = false; fn(); expRefresh(); };
      const segPre = el("div", { class: "ed-audio-presets", role: "group", "aria-label": "Presets" },
        PRESETS.map((p) => el("button", { type: "button", class: "ed-audio-preset", "data-p": p.id, "aria-pressed": "false", onClick: () => {
          Object.assign(EXP, p.set(), { preset: p.id });
          if (EXP.scope === "regions" || EXP.scope === "markers") EXP.scope = rangeOk() ? "sel" : "all";
          expRefresh();
        } }, el("b", { text: p.label }), el("small", { text: p.sub }))));
      const segFmt = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "Format" },
        FORMATS.map((f) => el("button", { type: "button", "data-v": f.id, text: f.label, hidden: !fmtOk(f), onClick: custom(() => { EXP.fmt = f.id; if (EXP.rate && !RATES[f.id].includes(EXP.rate)) EXP.rate = 0; }) })));
      const segScope = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "What to export" },
        el("button", { type: "button", "data-v": "all", onClick: () => { EXP.scope = "all"; expRefresh(); } }),
        el("button", { type: "button", "data-v": "sel", onClick: () => { EXP.scope = "sel"; expRefresh(); } }),
        el("button", { type: "button", "data-v": "regions", onClick: () => { EXP.scope = "regions"; expRefresh(); } }),
        el("button", { type: "button", "data-v": "markers", onClick: () => { EXP.scope = "markers"; expRefresh(); } }),
        el("button", { type: "button", "data-v": "tracks", title: "One file per track, each as long as the project, so they line up when you load them into another editor", onClick: () => { EXP.scope = "tracks"; EXP.ring = false; if (EXP.preset === "ring") EXP.preset = ""; expRefresh(); } }));
      const segCh = el("div", { class: "ed-audio-seg", role: "group", "aria-label": "Channels" },
        el("button", { type: "button", "data-v": "0", text: "Auto", title: "Mono when every source is mono and nothing is panned or has reverb, otherwise stereo", onClick: custom(() => { EXP.ch = 0; }) }),
        el("button", { type: "button", "data-v": "2", text: "Stereo", onClick: custom(() => { EXP.ch = 2; }) }),
        el("button", { type: "button", "data-v": "1", text: "Mono", onClick: custom(() => { EXP.ch = 1; }) }));
      const sel2 = (label, id, onChange) => { const s = el("select", { class: "ed-audio-in", "aria-label": label, id: `ed-audio-${id}` }); s.addEventListener("change", () => { EXP.preset = ""; onChange(s.value); }); return s; };
      const rate = sel2("Sample rate", "rate", (v) => { EXP.rate = Number(v); expRefresh(); });
      const bits = sel2("Bit depth", "bits", (v) => { EXP.bits = Number(v); expRefresh(); });
      const br = sel2("Opus bitrate", "br", (v) => { EXP.bitrate = Number(v); expRefresh(); });
      const abr = sel2("AAC bitrate", "abr", (v) => { EXP.bitrate = Number(v); expRefresh(); });
      const mbr = sel2("MP3 bitrate", "mbr", (v) => { EXP.mp3rate = Number(v); expRefresh(); });
      const ql = sel2("Vorbis quality", "ql", (v) => { EXP.quality = Number(v); expRefresh(); });
      const norm = el("input", { type: "checkbox", "aria-label": "Normalize loudness" });
      norm.addEventListener("change", () => { EXP.preset = ""; EXP.norm = norm.checked; expRefresh(); });
      const target = sel2("Loudness target", "tg", (v) => { EXP.target = Number(v); expRefresh(); });
      for (const [v, t] of [[-14, "−14 LUFS (music streaming)"], [-16, "−16 LUFS (podcasts)"], [-18, "−18 LUFS"], [-19, "−19 LUFS (mono podcasts)"], [-23, "−23 LUFS (broadcast, EBU R128)"]]) target.append(el("option", { value: String(v), text: t }));
      const fade = el("input", { type: "checkbox", "aria-label": "Fade the edges" });
      fade.addEventListener("change", () => { EXP.preset = ""; EXP.fade = fade.checked; expRefresh(); });
      const info = el("p", { class: "ed-audio-exp-info" });
      const note = el("p", { class: "ed-audio-note" });
      const msg = el("p", { class: "ed-audio-note ed-audio-exp-msg", role: "status", hidden: true });
      const bar = el("progress", { class: "ed-audio-prog", max: "100", "aria-label": "Export progress" });
      const status = el("p", { class: "ed-audio-exp-status", role: "status" });
      const cancelRun = el("button", { type: "button", class: "ed-audio-btn", text: "Cancel export", onClick: cancelExport });
      const progWrap = el("div", { class: "ed-audio-exp-prog", hidden: true }, bar, status, cancelRun);
      const go = el("button", { type: "button", class: "ed-audio-btn ed-audio-primary", onClick: runExport }, icon("download"), el("span", { text: "Export" }));
      const close = el("button", { type: "button", class: "ed-audio-btn", text: "Close", onClick: () => { if (exporting) cancelExport(); dlg.close(); } });
      const fld = (label, ...c) => el("div", { class: "ed-audio-fld" }, el("span", { class: "ed-audio-fld__h" }, el("span", { text: label })), ...c);
      const form = el("div", { class: "ed-audio-dlg__b ed-audio-exp" },
        fld("Preset", segPre),
        fld("Format", segFmt),
        (expUi.mp3Note = el("p", { class: "ed-audio-note ed-audio-mp3", text: "MP3 is not offered: the engine has no MP3 encoder yet. Use FLAC for lossless, Opus or Ogg Vorbis for small files, WAV for the widest support." })),
        fld("Export", segScope),
        el("div", { class: "ed-audio-two" }, fld("Channels", segCh), fld("Sample rate", rate)),
        el("div", { class: "ed-audio-two" },
          (expUi.bitsF = fld("Bit depth", bits)), (expUi.brF = fld("Bitrate", br)), (expUi.abrF = fld("Bitrate", abr)), (expUi.mbrF = fld("Bitrate", mbr)), (expUi.qlF = fld("Quality", ql))),
        el("label", { class: "ed-audio-chk" }, norm, el("span", {}, "Normalize loudness", el("small", { text: "Measures the mix (ITU-R BS.1770) and sets it to the target. A true-peak limiter keeps peaks at −1 dBTP, so quiet recordings reach the target too." }))),
        (expUi.tgF = fld("Target", target)),
        el("label", { class: "ed-audio-chk" }, fade, el("span", {}, "Fade the edges", el("small", { text: "A short fade in and out (0.3 s) so the file never starts or stops with a click." }))),
        info, note, msg, progWrap,
        el("div", { class: "ed-audio-dlg__f" }, close, go));
      const dlg = makeDlg("Export", form);
      Object.assign(expUi, { dlg, segPre, segFmt, segScope, segCh, rate, bits, br, abr, mbr, ql, norm, target, fade, info, note, msg, bar, status, progWrap, go, close, cancelRun });
      dlg.addEventListener("close", () => { if (exporting) cancelExport(); try { localStorage.setItem(EXP_KEY, JSON.stringify(EXP)); } catch { /* storage blocked */ } });
      return dlg;
    }
    /** True when every source is mono and no track is panned: the mix is then one channel wide. */
    const autoMono = () => {
      const used = new Set();
      // a reverb answers in stereo (each side its own reflections), so it keeps both channels
      for (const t of S.tracks) for (const c of t.clips) { used.add(c.src); if (t.pan || verbOn(c) && !c.bypass) return false; }
      if (!used.size) return false;
      for (const id of used) { const b = buffers.get(id); if (!b || b.numberOfChannels !== 1) return false; }
      return true;
    };
    const outChannels = () => (EXP.ch === 1 || EXP.ch === 2 ? EXP.ch : autoMono() ? 1 : 2);
    const regionsOf = () => S.markers.filter((m) => m.end != null && m.end - m.t > 0.01).sort((a, b) => a.t - b.t);
    const cutPoints = () => [...new Set(S.markers.filter((m) => m.end == null).map((m) => m.t))].filter((t) => t > 0.01 && t < projectDur() - 0.01).sort((a, b) => a - b);
    const safeName = (n) => (n || "audio").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "audio";
    /** The parts an export writes: one for the project or the selection, one per region, or one per stretch between markers. */
    /** Tracks that sound in the mix (not muted, and soloed when anything is): one stem each. */
    const stemTracks = () => { const anySolo = S.tracks.some((t) => t.solo); return S.tracks.filter((t) => t.clips.length && trackLevel(t, anySolo) > 0); };
    function exportParts() {
      const base = safeName(S.name);
      if (EXP.scope === "tracks") {
        const ts = stemTracks(), pad = String(ts.length).length, end = projectDur();
        return ts.map((t, i) => ({ from: 0, to: end, only: t.id, name: `${String(i + 1).padStart(Math.max(2, pad), "0")} ${safeName(t.name)}` }));
      }
      if (EXP.scope === "regions") {
        const regs = regionsOf();
        const pad = String(regs.length).length;
        return regs.map((m, i) => ({ from: m.t, to: Math.min(m.end, projectDur()), name: `${String(i + 1).padStart(Math.max(2, pad), "0")} ${safeName(m.label || `Region ${i + 1}`)}` })).filter((p) => p.to - p.from > 0.01);
      }
      if (EXP.scope === "markers") {
        const cuts = [0, ...cutPoints(), projectDur()];
        const named = S.markers.filter((m) => m.end == null);
        const out = [];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const at = named.find((m) => Math.abs(m.t - cuts[i]) < 1e-6);
          out.push({ from: cuts[i], to: cuts[i + 1], name: `${String(i + 1).padStart(2, "0")} ${at && at.label ? safeName(at.label) : `${base} part ${i + 1}`}` });
        }
        return out.filter((p) => p.to - p.from > 0.01);
      }
      let { from, to } = EXP.scope === "sel" && rangeOk() ? { from: sel.range.a, to: sel.range.b } : { from: 0, to: projectDur() };
      if (EXP.ring) to = Math.min(to, from + RING_MAX);
      return [{ from, to, name: base }];
    }
    const exportScope = () => { const ps = exportParts(); return ps.length ? { from: ps[0].from, to: ps[ps.length - 1].to } : { from: 0, to: 0 }; };
    function expRefresh() {
      const u = expUi;
      if (!u.dlg) return;
      if (EXP.scope === "sel" && !rangeOk()) EXP.scope = "all";
      if (EXP.scope === "regions" && !regionsOf().length) EXP.scope = "all";
      if (EXP.scope === "markers" && !cutPoints().length) EXP.scope = "all";
      if (EXP.scope === "tracks" && stemTracks().length < 2) EXP.scope = "all";
      const fcur = FORMATS.find((f) => f.id === EXP.fmt);
      if (!fcur || !fmtOk(fcur)) EXP.fmt = "wav";
      for (const b of u.segPre.children) b.setAttribute("aria-pressed", String(b.dataset.p === EXP.preset));
      for (const b of u.segFmt.children) { const f = FORMATS.find((x) => x.id === b.dataset.v); b.setAttribute("aria-pressed", String(b.dataset.v === EXP.fmt)); b.hidden = !fmtOk(f); if (f.id === "m4a") b.textContent = EXP.ring ? "M4R (iPhone)" : "M4A (AAC)"; }
      u.mp3Note.hidden = mp3Ok;
      const [bAll, bSel, bReg, bMk, bStem] = u.segScope.children;
      const nStem = stemTracks().length;
      bStem.textContent = nStem > 1 ? `Each track (${nStem} stems)` : "Each track (one track)";
      bStem.disabled = nStem < 2; bStem.hidden = S.tracks.filter((t) => t.clips.length).length < 2;
      bAll.textContent = `Whole project (${fmtDur(projectDur())})`;
      bSel.textContent = rangeOk() ? `Selection (${fmtDur(sel.range.b - sel.range.a)})` : "Selection (none)";
      bSel.disabled = !rangeOk();
      const nReg = regionsOf().length, nCut = cutPoints().length;
      bReg.textContent = nReg ? `Each region (${nReg} file${nReg === 1 ? "" : "s"})` : "Each region (none)";
      bReg.disabled = !nReg; bReg.hidden = !nReg && !nCut;
      bMk.textContent = nCut ? `Split at markers (${nCut + 1} files)` : "Split at markers (none)";
      bMk.disabled = !nCut; bMk.hidden = !nReg && !nCut;
      for (const b of u.segScope.children) b.setAttribute("aria-pressed", String(b.dataset.v === EXP.scope));
      for (const b of u.segCh.children) b.setAttribute("aria-pressed", String(b.dataset.v === String(EXP.ch)));
      u.segCh.firstChild.textContent = `Auto (${autoMono() ? "mono" : "stereo"})`;
      u.rate.replaceChildren(el("option", { value: "0", text: `Project (${SR / 1000} kHz)` }), ...RATES[EXP.fmt].map((r) => el("option", { value: String(r), text: `${r / 1000} kHz` })));
      if (EXP.rate && !RATES[EXP.fmt].includes(EXP.rate)) EXP.rate = 0;
      u.rate.value = String(EXP.rate);
      const isPcm = EXP.fmt === "wav" || EXP.fmt === "flac";
      u.bitsF.hidden = !isPcm;
      const bitChoices = EXP.fmt === "wav" ? [[16, "16-bit"], [24, "24-bit"], [32, "32-bit float"]] : [[16, "16-bit"], [24, "24-bit"]];
      if (!bitChoices.some(([v]) => v === EXP.bits)) EXP.bits = 16;
      u.bits.replaceChildren(...bitChoices.map(([v, t]) => el("option", { value: String(v), text: t })));
      u.bits.value = String(EXP.bits);
      u.brF.hidden = EXP.fmt !== "opus";
      u.br.replaceChildren(...[32, 48, 64, 96, 128, 160, 192, 256].map((v) => el("option", { value: String(v), text: `${v} kbps` })));
      u.br.value = String(EXP.bitrate);
      u.abrF.hidden = EXP.fmt !== "m4a";
      u.abr.replaceChildren(...[96, 128, 160, 192, 256].map((v) => el("option", { value: String(v), text: `${v} kbps` })));
      if (![96, 128, 160, 192, 256].includes(EXP.bitrate) && EXP.fmt === "m4a") EXP.bitrate = 192;
      u.abr.value = String(EXP.bitrate);
      u.mbrF.hidden = EXP.fmt !== "mp3";
      u.mbr.replaceChildren(...[128, 192, 256, 320].map((v) => el("option", { value: String(v), text: `${v} kbps` })));
      u.mbr.value = String(EXP.mp3rate);
      u.qlF.hidden = EXP.fmt !== "ogg";
      u.ql.replaceChildren(...[[3, "3 (about 110 kbps)"], [4, "4 (about 130 kbps)"], [5, "5 (about 160 kbps)"], [6, "6 (about 190 kbps)"], [8, "8 (about 256 kbps)"]].map(([v, t]) => el("option", { value: String(v), text: t })));
      u.ql.value = String(EXP.quality);
      u.norm.checked = EXP.norm;
      u.tgF.hidden = !EXP.norm;
      u.target.value = String(EXP.target);
      u.fade.checked = EXP.fade;
      const parts = exportParts();
      const dur = parts.reduce((s2, p) => s2 + Math.max(0, p.to - p.from), 0);
      let bytes;
      const nch = outChannels(), orate = EXP.rate || SR;
      if (EXP.fmt === "wav") bytes = dur * orate * nch * (EXP.bits / 8);
      else if (EXP.fmt === "flac") bytes = dur * orate * nch * (EXP.bits / 8) * 0.55;
      else if (EXP.fmt === "mp3") bytes = (dur * EXP.mp3rate * 1000) / 8;
      else if (EXP.fmt === "opus" || EXP.fmt === "m4a") bytes = (dur * EXP.bitrate * 1000) / 8 * (nch === 1 && EXP.fmt === "opus" ? 0.6 : 1);
      else bytes = (dur * ({ 3: 110, 4: 130, 5: 160, 6: 190, 8: 256 }[EXP.quality] || 160) * 1000) / 8 * (nch === 1 ? 0.6 : 1);
      u.info.textContent = `${parts.length > 1 ? `${parts.length} files in a .zip · ` : ""}${fmtDur(dur)} · about ${fmtBytes(Math.round(bytes))}${EXP.fmt === "wav" ? "" : " (an estimate)"}`;
      const stemNote = EXP.scope === "tracks" ? " Each stem has its track's volume, pan and effects, and the master volume; loudness normalisation and the master limiter are left out so the stems add up to the mix." : "";
      const ringNote = EXP.ring ? ` Ringtones are cut to ${RING_MAX} s from the start of the ${EXP.scope === "sel" ? "selection" : "project"}.${EXP.fmt === "m4a" ? " On an iPhone, add the .m4r file in Finder or iTunes." : " Android takes this file as it is; iPhones need M4R, which this browser cannot encode."}` : "";
      u.note.textContent = (EXP.fmt === "wav" ? "WAV is written in this tab." : EXP.fmt === "m4a" ? "AAC is encoded by your browser." : `${FORMATS.find((f) => f.id === EXP.fmt).label} is encoded by the Rust engine${window.OXI_WASM_BRIDGE ? "" : " (not available on this page)"}. The first time loads the audio module (about 6 MB).`) + ringNote + stemNote;
      u.go.disabled = !!exporting || dur < 0.01;
    }
    /** MP3 is offered only when the engine's manifest lists an encoder for it. */
    async function detectMp3() {
      detectAac();
      try {
        const bridge = window.OXI_WASM_BRIDGE;
        if (!bridge) return;
        const man = await bridge.loadManifest();
        const ok = (man.modules || []).some((m) => (m.writes || []).includes("mp3") && (m.tools || []).includes("audio.encode.mp3"));
        if (ok !== mp3Ok) { mp3Ok = ok; if (expUi.dlg) expRefresh(); }
      } catch { /* manifest not reachable: no MP3 */ }
    }
    /** M4A is offered when the browser has an AAC encoder (WebCodecs). */
    let aacOk = false, aacChecked = false;
    async function detectAac() {
      if (aacChecked) return;
      aacChecked = true;
      try {
        if (typeof AudioEncoder === "undefined") return;
        const r = await AudioEncoder.isConfigSupported({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
        aacOk = !!(r && r.supported);
        if (aacOk && expUi.dlg) expRefresh();
      } catch { aacOk = false; }
    }

    /* ---- AAC in an MP4 (M4A / M4R) with WebCodecs and the video editor's muxer */
    let muxReady = null;
    function loadMuxer() {
      if (window.OXI_VIDEO && window.OXI_VIDEO.Mp4Muxer) return Promise.resolve(window.OXI_VIDEO);
      if (!muxReady) {
        muxReady = new Promise((resolve, reject) => {
          const sc = document.createElement("script");
          sc.src = new URL("editors/video-mux.js", document.baseURI).href;
          sc.onload = () => (window.OXI_VIDEO && window.OXI_VIDEO.Mp4Muxer ? resolve(window.OXI_VIDEO) : reject(new Error("video-mux.js did not load")));
          sc.onerror = () => reject(new Error("Could not load editors/video-mux.js. Check your connection and try again."));
          document.head.append(sc);
        });
        muxReady.catch(() => { muxReady = null; });
      }
      return muxReady;
    }
    /** Encode planar chunks with an AudioEncoder; returns { chunks, meta }. */
    async function aacEncode(chans, sr, cfg, onProg) {
      const nch = chans.length, len = chans[0].length;
      const out = [];
      let meta = null, err = null;
      const enc = new AudioEncoder({ output: (c, m) => { out.push(c); if (m && m.decoderConfig && !meta) meta = m.decoderConfig; }, error: (e) => { err = e; } });
      enc.configure(cfg);
      const step = 4096;
      for (let i = 0; i < len; i += step) {
        if (exportCancelled) { try { enc.close(); } catch { /* closed */ } throw new Error("cancelled"); }
        const n = Math.min(step, len - i);
        const data = new Float32Array(n * nch);
        for (let ch = 0; ch < nch; ch++) data.set(chans[ch].subarray(i, i + n), ch * n);
        const ad = new AudioData({ format: "f32-planar", sampleRate: sr, numberOfFrames: n, numberOfChannels: nch, timestamp: Math.round((i / sr) * 1e6), data });
        enc.encode(ad); ad.close();
        if (enc.encodeQueueSize > 32) await new Promise((r) => setTimeout(r, 0));
        if (onProg && (i / step) % 64 === 0) onProg(i / len);
      }
      await enc.flush(); enc.close();
      if (err) throw err;
      return { chunks: out, meta };
    }
    /** The encoder delay of this AAC encoder at this rate: encode a click, decode, find it (cached). */
    const aacDelay = new Map();
    async function measureAacDelay(cfg) {
      const key = `${cfg.sampleRate}/${cfg.numberOfChannels}`;
      if (aacDelay.has(key)) return aacDelay.get(key);
      let delay = 0;
      try {
        const n = Math.round(cfg.sampleRate / 4), sr = cfg.sampleRate;
        const tone = new Float32Array(n);
        for (let k = 0; k < n; k++) tone[k] = 0.5 * Math.sin((2 * Math.PI * 1000 * k) / sr);
        const { chunks, meta } = await aacEncode(Array.from({ length: cfg.numberOfChannels }, () => tone), sr, cfg);
        const pcm = [];
        const dec = new AudioDecoder({ output: (a) => { const x = new Float32Array(a.numberOfFrames); a.copyTo(x, { planeIndex: 0, format: "f32-planar" }); pcm.push(x); a.close(); }, error: () => {} });
        dec.configure({ codec: cfg.codec, sampleRate: sr, numberOfChannels: cfg.numberOfChannels, ...(meta && meta.description ? { description: meta.description } : {}) });
        for (const c of chunks) dec.decode(c);
        await dec.flush(); dec.close();
        let i = 0;
        outer: for (const x of pcm) { for (let k = 0; k < x.length; k++, i++) if (Math.abs(x[k]) > 0.05) break outer; }
        delay = i < n ? Math.max(0, i - 1) : 0;
      } catch { delay = 0; }
      aacDelay.set(key, delay);
      return delay;
    }
    async function encodeM4a(chans, sr, kbps, onProg) {
      const NS = await loadMuxer();
      const cfg = { codec: "mp4a.40.2", sampleRate: sr, numberOfChannels: chans.length, bitrate: kbps * 1000 };
      const sup = await AudioEncoder.isConfigSupported(cfg);
      if (!sup || !sup.supported) throw new Error(`this browser cannot encode AAC at ${sr / 1000} kHz`);
      const priming = await measureAacDelay(cfg);
      const { chunks, meta } = await aacEncode(chans, sr, cfg, onProg);
      const mux = new NS.Mp4Muxer({ video: null, audio: { codec: cfg.codec, sampleRate: sr, channels: chans.length, description: meta && meta.description, duration: chans[0].length / sr, priming } });
      for (const c of chunks) mux.addAudio(c, null);
      const bytes = new Uint8Array(await mux.finish().arrayBuffer());
      bytes.set([0x4d, 0x34, 0x41, 0x20], 8); // ftyp major brand "M4A ": players and iTunes treat it as audio
      return bytes;
    }

    /* ---- a zip (stored, no compression: the audio is compressed already) */
    const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
    const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC_T[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    function zipStore(files) {
      const enc = new TextEncoder(), parts = [], central = [];
      let off = 0;
      const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
      for (const f of files) {
        const name = enc.encode(f.name), data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data), crc = crc32(data);
        const head = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
        parts.push(new Uint8Array([...u32(0x04034b50), ...head]), name, data);
        central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), name);
        off += 30 + name.length + data.length;
      }
      const cdSize = central.reduce((s2, x) => s2 + x.length, 0);
      const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(off), ...u16(0)]);
      return new Blob([...parts, ...central, end], { type: "application/zip" });
    }

    /** Loudness to `target` LUFS: gain, then the true-peak limiter at −1 dBTP, measured again and corrected (twice at most). */
    function normalizeTo(chans, sr, target) {
      const before = DSP.lufs(chans, sr);
      if (!Number.isFinite(before)) return { note: "Too quiet or too short to measure, so the level was left as it is." };
      let now = before, maxRed = 0;
      for (let pass = 0; pass < 3 && Math.abs(target - now) > 0.2; pass++) {
        const k = dbToLin(target - now);
        for (const d of chans) for (let i = 0; i < d.length; i++) d[i] *= k;
        if (DSP.linToDb(DSP.truePeak(chans)) > -1) { const r = DSP.limit(chans, sr, { ceiling: -1 }); maxRed = Math.max(maxRed, r.maxReductionDb || 0); }
        now = DSP.lufs(chans, sr);
      }
      const tp = DSP.linToDb(DSP.truePeak(chans));
      return { before, after: now, tp, note: `Loudness ${before.toFixed(1)} → ${now.toFixed(1)} LUFS, true peak ${tp.toFixed(1)} dBTP${maxRed > 0.05 ? ` (the limiter took up to ${maxRed.toFixed(1)} dB off the loudest peaks)` : ""}.` };
    }
    function fadeEdges(chans, sr, sec) {
      const n = Math.min(Math.round(sec * sr), Math.floor(chans[0].length / 2));
      for (const d of chans) for (let i = 0; i < n; i++) { const g = Math.sin(((i / n) * Math.PI) / 2); d[i] *= g; d[d.length - 1 - i] *= g; }
    }
    async function encodePart(chans, orate, fmt, setProg, p0, p1) {
      const bits = fmt.id === "wav" || fmt.id === "flac" ? EXP.bits : 16;
      const wav = encodeWav(chans, orate, bits);
      if (fmt.id === "wav") return wav;
      if (fmt.id === "m4a") return encodeM4a(chans, orate, EXP.bitrate, (q) => setProg(p0 + (p1 - p0) * q, "Encoding AAC…"));
      setProg(p0, `Loading the engine to encode ${fmt.label}…`);
      const job = fmt.id === "flac" ? { format: "flac" }
        : fmt.id === "mp3" ? { pipeline: { steps: [{ tool: "audio.encode.mp3", opts: { bitrate: EXP.mp3rate } }] } }
          : fmt.id === "opus" ? { pipeline: { steps: [{ tool: "audio.encode.opus", opts: { bitrate: EXP.bitrate } }] } }
            : { pipeline: { steps: [{ tool: "audio.encode.ogg", opts: { quality: EXP.quality } }] } };
      const out = await engineRun(job, "mix.wav", wav, {
        inFmt: "wav", outFmt: fmt.id, tools: fmt.id === "mp3" ? ["audio.encode.mp3"] : undefined,
        onEvent: (ev) => { if (ev && ev.event === "progress" && Number(ev.total)) setProg(p0 + (p1 - p0) * (Number(ev.done) / Number(ev.total)), `Encoding ${fmt.label}…`); },
      });
      return out.data;
    }
    async function runExport() {
      if (exporting) return;
      const u = expUi;
      const fmt = FORMATS.find((f) => f.id === EXP.fmt);
      const parts = exportParts();
      if (!parts.length) return;
      exportCancelled = false;
      exporting = {};
      pause();
      u.progWrap.hidden = false; u.go.disabled = true; u.msg.hidden = true; u.msg.classList.remove("is-err");
      u.cancelRun.disabled = false;
      const setProg = (pct, text) => { u.bar.value = Math.round(pct); u.status.textContent = text; };
      try {
        const nch = outChannels(), orate = EXP.rate || SR;
        const from = parts[0].from, to = parts[parts.length - 1].to;
        if (anyUnready(from, to)) {
          setProg(0, "Preparing cleaned-up and time-stretched clips…");
          await ensureStretched(from, to);
          if (exportCancelled) throw new Error("cancelled");
        }
        const ext = EXP.ring && fmt.id === "m4a" ? "m4r" : fmt.ext;
        const files = [];
        const notes = [];
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i], span = 100 / parts.length, base = i * span;
          const label = parts.length > 1 ? ` (${i + 1} of ${parts.length})` : "";
          setProg(base, `Rendering the mix${label}…`);
          const onP = (q) => setProg(base + span * 0.5 * q, `Rendering ${p.only ? "the stem" : "the mix"}${label}… ${Math.round(q * 100)}%`);
          const rendered = p.only ? await renderMix({ from: p.from, to: p.to, channels: nch, sr: orate, onProgress: onP, only: p.only }) : await renderMaster(p.from, p.to, nch, orate, onP);
          if (exportCancelled) throw new Error("cancelled");
          const chans = chansOf(rendered);
          if (EXP.norm && !p.only) {
            setProg(base + span * 0.55, `Setting the loudness${label}…`);
            await new Promise((r) => setTimeout(r, 0));
            const r = normalizeTo(chans, orate, EXP.target);
            if (r.note) notes.push(r.note);
          }
          if (EXP.fade) fadeEdges(chans, orate, 0.3);
          if (exportCancelled) throw new Error("cancelled");
          setProg(base + span * 0.6, `Writing the file${label}…`);
          await new Promise((r) => setTimeout(r, 0));
          const bytes = await encodePart(chans, orate, fmt, setProg, base + span * 0.6, base + span * 0.98);
          if (exportCancelled) throw new Error("cancelled");
          files.push({ name: `${p.name}.${ext}`, data: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dur: p.to - p.from });
        }
        let blob, outName, mime;
        if (files.length === 1) { mime = ext === "m4r" ? "audio/mp4" : fmt.mime; blob = new Blob([files[0].data], { type: mime }); outName = files[0].name; }
        else {
          const seen = new Set();
          for (const f of files) { let n = f.name, k = 2; while (seen.has(n)) n = f.name.replace(/(\.[^.]+)$/, ` (${k++})$1`); f.name = n; seen.add(n); }
          blob = zipStore(files); mime = "application/zip"; outName = `${safeName(S.name)} ${EXP.scope === "regions" ? "regions" : EXP.scope === "tracks" ? "stems" : "parts"}.zip`;
        }
        setProg(100, "Done.");
        u.progWrap.hidden = true;
        const total = files.reduce((s2, f) => s2 + f.dur, 0);
        const loudNote = notes.length === 1 ? notes[0] : notes.length ? `${notes.length} files set to ${EXP.target} LUFS.` : "";
        const meta = `${files.length > 1 ? `${files.length} files · ` : ""}${fmtDur(total)} · ${fmtBytes(blob.size)} · ${nch === 1 ? "mono" : "stereo"} · ${orate / 1000} kHz`;
        lastExport = { blob, name: outName, mime, meta, note: loudNote, files: files.map((f) => f.name) };
        // One action: Export makes the file and saves it, like the image, video and PDF editors.
        ctx.download(blob, outName, mime);
        toast(`Exported ${outName} · ${fmtBytes(blob.size)}${loudNote ? `. ${loudNote}` : ""}`);
        announce("Export ready. The file was downloaded.");
        u.dlg.close();
      } catch (e) {
        u.progWrap.hidden = true;
        u.msg.hidden = false;
        if (exportCancelled || (e && (e.message === "cancelled" || e.code === "E-CANCELLED"))) { u.msg.textContent = "Export cancelled. Nothing was saved."; }
        else { u.msg.textContent = `The export failed: ${e && e.message ? e.message : e}`; u.msg.classList.add("is-err"); }
      } finally {
        exporting = null; exportCancelled = false; engineHandle = null;
        expRefresh();
      }
    }
    function openExport(preset) {
      if (!hasClips()) { toast("Nothing to export yet. Add some audio first."); return; }
      if (exporting) { openDlg(expUi.dlg); return; }
      detectMp3();
      if (!expUi.dlg) buildExportDialog();
      if (rangeOk()) EXP.scope = "sel"; else EXP.scope = "all";
      expUi.progWrap.hidden = true; expUi.msg.hidden = true;
      const pb = typeof preset === "string" && expUi.dlg.querySelector(`.ed-audio-preset[data-p="${preset}"]`);
      if (pb) pb.click();
      expRefresh();
      openDlg(expUi.dlg);
    }
    let exportCancelled = false;
    function cancelExport() {
      if (!exporting) return;
      exportCancelled = true;
      for (const j of stretchJobs.values()) { try { j.job && j.job.cancel(); } catch { /* done */ } }
      stretchJobs.clear(); refreshPrep();
      if (engineHandle) { try { engineHandle.cancel(); } catch { /* done */ } }
      if (exporting.rejectRender) exporting.rejectRender(new Error("cancelled"));
    }
    /** Render the project (or the selection) with the same graph the preview uses. */
    /** The mix as it is heard: master volume and, when on, the master limiter (the exact look-ahead one). */
    async function renderMaster(from, to, channels, sr, onProgress) {
      const buf = await renderMix({ from, to, channels, sr, onProgress });
      if (S.limiter && S.limiter.on) DSP.limit(chansOf(buf), sr, { ceiling: clamp(S.limiter.ceiling, -12, 0) });
      return buf;
    }
    async function renderMix({ from, to, channels, sr, onProgress, master = true, only = null }) {
      const frames = Math.max(1, Math.ceil((to - from) * sr));
      // A compressed track is scheduled early by the compressor's delay; render that much extra and drop it after.
      const pad = S.tracks.some(compOn) ? Math.ceil((compLatency + 0.002) * sr) : 0;
      const oc = new OfflineAudioContext(channels, frames + pad, sr);
      const mg = oc.createGain();
      mg.gain.value = master ? dbToLin(S.masterDb) : 1;
      mg.connect(oc.destination);
      buildGraph(oc, mg, { from, to, base: pad / sr, skipSilent: true, only });
      let rej;
      const cancelP = new Promise((_, r) => { rej = r; });
      if (exporting) exporting.rejectRender = rej;
      const chunk = Math.max(128, Math.ceil((sr * 3) / 128) * 128);
      for (let f = chunk; onProgress && f < frames - 128; f += chunk) {
        oc.suspend(f / sr).then(() => { if (exportCancelled) return; onProgress(f / frames); oc.resume(); }).catch(() => {});
      }
      const out = await Promise.race([oc.startRendering(), cancelP]);
      if (!pad) return out;
      const cut = new AudioBuffer({ length: frames, numberOfChannels: out.numberOfChannels, sampleRate: sr });
      for (let ch = 0; ch < out.numberOfChannels; ch++) cut.copyToChannel(out.getChannelData(ch).subarray(pad, pad + frames), ch);
      return cut;
    }
    let lastExport = null;

    /* ---------------------------------------------------------- start */
    detectMp3();
    readColors();
    onResize();
    syncRows();
    refreshTransport();
    refreshInfo();
    renderInspector(true);
    boot = (async () => {
      if (ctx.file) {
        await store.clear();
        await importFiles([ctx.file]);
      } else if (await restore()) {
        changed("structure");
        renderInspector(true);
        fitView();
      }
      setBusy(null);
      refreshInfo();
    })();
    // A small handle for tests and tools: reads only.
    mount.oxiAudio = {
      get state() { return JSON.parse(snap()); },
      get position() { return getPos(); },
      get playing() { return playing; },
      get selection() { return { clips: [...sel.clips], track: sel.track, range: sel.range && { ...sel.range } }; },
      get view() { return { ...view, laneW }; },
      get lastExport() { return lastExport; },
      get undoDepth() { return undoStack.length; },
      peak(srcId, t0, t1) { const o = [0, 0]; const pk = peaksOf.get(srcId); if (pk) peakRange(pk, t0 * SR, t1 * SR, o); return o; },
      importFiles,
      get rate() { return SR; },
      get shuttle() { return shuttle ? { rate: shuttle.rate, a: shuttle.a, b: shuttle.b } : null; },
      get mp3() { return mp3Ok; },
      get aac() { return aacOk; },
      /** Clean-up and stretch jobs still running (0 when every clip plays its final sound). */
      get busy() { return fxJobs.size + stretchJobs.size; },
      get recording() { return rec ? { seconds: rec.frames / rec.sr, engine: rec.engine, counting: !!rec.counting, punch: !!rec.punch, pos: recPos(rec) } : null; },
      /** What the speakers get (after the master and the metronome) for `sec` seconds, as a 16-bit mono WAV in base64,
       *  with the ac time of its first sample and the timeline clock then: for checks of live-only sound (the click). */
      async captureOutput(sec) {
        ensureAudio();
        if (ac.state !== "running") await ac.resume();
        const node = await recWorklet();
        if (!node) return null;
        const parts = [];
        let n = 0, first = null;
        node.port.onmessage = (e) => { const d = e.data || {}; if (d.l) { if (first == null) first = Number.isFinite(d.f) ? d.f / ac.sampleRate : ac.currentTime - d.l.length / ac.sampleRate; parts.push(d.l); n += d.l.length; } };
        const sink = ac.createGain(); sink.gain.value = 0;
        masterBus.connect(node); node.connect(sink); sink.connect(ac.destination);
        await new Promise((res) => setTimeout(res, clamp(Number(sec) || 1, 0.1, 30) * 1000));
        try { masterBus.disconnect(node); } catch { /* gone */ }
        node.port.onmessage = null;
        for (const x of [node, sink]) { try { x.disconnect(); } catch { /* gone */ } }
        const out = new Float32Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
        const bytes = new Uint8Array(encodeWav([out], ac.sampleRate, 16));
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return { sr: ac.sampleRate, start: first, wav: btoa(bin) };
      },
      /** Draw times of the last frames (ms): count, mean, 95th percentile and the worst; reset() starts over. */
      perf: {
        get draws() { const n = Math.min(drawN, drawTimes.length); const a = Array.from(drawTimes.subarray(0, n)).sort((x, y) => x - y); return { n: drawN, mean: n ? a.reduce((x, y) => x + y, 0) / n : 0, p95: n ? a[Math.min(n - 1, Math.floor(n * 0.95))] : 0, max: n ? a[n - 1] : 0 }; },
        reset() { drawN = 0; drawTimes.fill(0); },
      },
      get history() { return { steps: undoStack.map((u) => u.label), redo: redoStack.map((u) => u.label).reverse(), dropped: histBase }; },
      historyGo,
      specReady() { for (const t of S.tracks) for (const c of t.clips) { const v = srcView(c, true); if (!v || !v.buf || !specFor(v.buf)) return false; } return true; },
      /** The pitch-preserved buffer the preview plays for a clip (first channel), or null while it is being prepared. */
      stretched(clipId, full) {
        const f = findClip(clipId);
        if (!f) return null;
        const b = stretchCache.get(stretchKey(f.clip));
        return b ? { sr: b.sampleRate, ch: b.numberOfChannels, length: b.length, data: full ? f32b64(b.getChannelData(0)) : null } : null;
      },
    };

    return function cleanup() {
      alive = false;
      if (persistTimer) { clearTimeout(persistTimer); persistNow(); }
      try { stopNodes(); stopGrain(); } catch { /* closing */ }
      if (rec) { try { rec.stream.getTracks().forEach((t) => t.stop()); } catch { /* stopped */ } rec = null; }
      clearFx();
      if (exporting) cancelExport();
      if (ac) { try { ac.close(); } catch { /* closed */ } }
      if (rafId) cancelAnimationFrame(rafId);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* gone */ } }
      try { delete mount.oxiAudio; } catch { /* readonly */ }
      root.remove();
    };
  }

  EDITORS.audio = (mount, ctx) => create(mount, ctx);
})();
