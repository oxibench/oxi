/* Oxibench · pitch-preserving time stretch (WSOLA), shared by the audio and video editors.
 *
 * Waveform-similarity overlap-add: Hann grains at 50 % overlap, each grain taken from the input
 * at the position (± tolerance) whose start best continues the previous grain (normalised
 * cross-correlation, coarse search on a 4× decimated mono mix, then refined at full rate). Every
 * channel uses the same positions, so the stereo image holds. The output is exactly
 * round(length / speed) frames long.
 *
 * Variable speed (speed ramps): pass map = { outLen, o, i }, two ascending Float64Arrays of matching
 * output and input sample positions (piecewise linear). Each grain is then taken near i(o) instead of
 * o × speed, so the tempo follows the curve and the pitch stays; `speed` should be the fastest local
 * speed (it sizes the grains). The output is map.outLen frames long.
 *
 *   OXI_TIMESTRETCH.stretch(chans, sr, speed, map?)     -> Float32Array[]   (synchronous)
 *   OXI_TIMESTRETCH.job(chans, sr, speed, { onProgress, map }) -> { promise, cancel }
 *                                                         (a Web Worker; a chunked main-thread
 *                                                          fallback when workers are blocked)
 *
 * This file is also the worker: new Worker(<this file's url>) answers { id, chans, sr, speed, map }. */
"use strict";

(function (root) {
  const isWorker = typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope;

  /** Incremental stretcher: step(ms) does a slice of work and returns true when finished. */
  function createStretcher(chans, sr, speed, map) {
    const ch = chans.length;
    const inLen = ch ? chans[0].length : 0;
    speed = Math.min(16, Math.max(0.05, Number(speed) || 1));
    if (map && !(map.o && map.i && map.o.length >= 2 && map.o.length === map.i.length && map.outLen > 0)) map = null;
    const outLen = map ? Math.max(1, Math.min(Math.round(map.outLen), Math.round((inLen / 0.05)))) : Math.max(1, Math.round(inLen / speed));
    // Input position for output position o (map: linear between points; o only grows, so a cursor walks it).
    let mc = 0;
    const nominalAt = (o) => {
      if (!map) return o * speed;
      const O = map.o, I = map.i, last = O.length - 1;
      while (mc < last - 1 && O[mc + 1] <= o) mc++;
      const o0 = O[mc], o1 = O[mc + 1];
      const k = o1 > o0 ? (o - o0) / (o1 - o0) : 0;
      return I[mc] + (I[mc + 1] - I[mc]) * Math.max(0, Math.min(1, k));
    };
    const outs = chans.map(() => new Float32Array(outLen));
    const norm = new Float32Array(outLen);
    // Longer grains at high speed so the analysis hop never outruns the grain.
    const scale = Math.min(2, Math.max(1, speed / 2));
    let Hs = Math.max(64, Math.round((sr * 0.0215 * scale) / 4) * 4); // synthesis hop (multiple of 4)
    if (inLen < Hs * 6) Hs = Math.max(8, Math.floor(inLen / 24) * 4); // very short input: smaller grains
    const N = Hs * 2;
    const tol = Math.round(Hs * 0.5);
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N);
    // 4× decimated mono mix for the coarse search.
    const D = 4;
    const dLen = Math.ceil(inLen / D);
    const dec = new Float32Array(dLen + N); // zero padded
    {
      const a = chans[0], b = chans[ch > 1 ? 1 : 0];
      for (let i = 0; i < dLen; i++) {
        let s = 0;
        const j0 = i * D;
        for (let k = 0; k < D; k++) { const j = j0 + k; if (j < inLen) s += a[j] + (ch > 1 ? b[j] : a[j]); }
        dec[i] = s / (2 * D);
      }
    }
    const dsq = new Float64Array(dec.length + 1);
    for (let i = 0; i < dec.length; i++) dsq[i + 1] = dsq[i] + dec[i] * dec[i];
    const ma = chans[0], mb = chans[ch > 1 ? 1 : 0];
    const mono = (i) => (i < inLen ? (ma[i] + mb[i]) * 0.5 : 0);
    const L = Hs; // correlation length (the overlap)
    const Ld = L / D;
    let k = 0;           // grain index
    let prevBest = 0;
    const grains = Math.ceil(outLen / Hs) + 1;

    function grain() {
      const o = k * Hs;
      let best = 0;
      if (k > 0) {
        const nominal = Math.round(nominalAt(o));
        const ref = prevBest + Hs; // where the previous grain would have continued
        // Coarse: decimated domain.
        // Keep every grain inside the input so the last samples are covered.
        const top = Math.max(0, inLen - N);
        const hi = Math.min(top, nominal + tol), lo = Math.min(hi, Math.max(0, nominal - tol));
        let bestC = Math.min(Math.max(nominal, 0), top), bestS = -Infinity;
        if (hi >= lo && ref < inLen + N) {
          const r0 = Math.floor(ref / D);
          let tE = 0;
          for (let i = 0; i < Ld; i++) { const v = dec[r0 + i] || 0; tE += v * v; }
          const c0 = Math.ceil(lo / D), c1 = Math.floor(hi / D);
          for (let c = c0; c <= c1; c++) {
            let dot = 0;
            for (let i = 0; i < Ld; i++) dot += (dec[r0 + i] || 0) * dec[c + i];
            const e = dsq[Math.min(dec.length, c + Ld)] - dsq[c];
            const s = dot / Math.sqrt(e + 1e-9 + tE * 1e-6);
            if (s > bestS) { bestS = s; bestC = c * D; }
          }
          // Fine: ±D around the coarse winner at full rate.
          let fineS = -Infinity, fineC = bestC;
          const f0 = Math.max(lo, bestC - D), f1 = Math.min(hi, bestC + D);
          for (let c = f0; c <= f1; c++) {
            let dot = 0, e = 0;
            for (let i = 0; i < L; i += 2) { const x = mono(c + i); dot += mono(ref + i) * x; e += x * x; }
            const s = dot / Math.sqrt(e + 1e-9);
            if (s > fineS) { fineS = s; fineC = c; }
          }
          best = fineC;
        } else best = bestC;
      }
      prevBest = best;
      for (let j = 0; j < N; j++) {
        const oi = o + j, si = best + j;
        if (oi >= outLen) break;
        if (si >= inLen) break;
        const w = win[j];
        norm[oi] += w;
        for (let c = 0; c < ch; c++) outs[c][oi] += chans[c][si] * w;
      }
      k++;
    }
    function finish() {
      for (let c = 0; c < ch; c++) {
        const d = outs[c];
        for (let i = 0; i < outLen; i++) d[i] = norm[i] > 1e-6 ? d[i] / norm[i] : 0;
      }
    }
    return {
      outLen,
      get progress() { return Math.min(1, k / grains); },
      step(ms) {
        const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
        while (k < grains) {
          grain();
          if (ms && (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0 > ms) return false;
        }
        finish();
        return true;
      },
      result: () => outs,
    };
  }

  function stretch(chans, sr, speed, map) {
    if (!chans.length) return [];
    if (!map && Math.abs(speed - 1) < 1e-9) return chans.map((c) => c.slice());
    const s = createStretcher(chans, sr, speed, map);
    s.step(0);
    return s.result();
  }

  const api = { stretch, createStretcher };

  /* ---------------------------------------------------------------- worker side */
  if (isWorker) {
    self.onmessage = (e) => {
      const m = e.data || {};
      try {
        const s = createStretcher(m.chans, m.sr, m.speed, m.map);
        let last = 0;
        for (;;) {
          const done = s.step(60);
          if (done) break;
          const p = s.progress;
          if (p - last > 0.05) { last = p; self.postMessage({ id: m.id, progress: p }); }
        }
        const out = s.result();
        self.postMessage({ id: m.id, chans: out }, out.map((c) => c.buffer));
      } catch (err) {
        self.postMessage({ id: m.id, error: String(err && err.message ? err.message : err) });
      }
    };
    return;
  }

  /* ---------------------------------------------------------------- page side */
  let scriptUrl = null;
  try { scriptUrl = document.currentScript && document.currentScript.src; } catch { /* module or worker */ }
  let worker = null, nextId = 1;
  const pending = new Map();
  function getWorker() {
    if (worker) return worker;
    if (!scriptUrl || typeof Worker !== "function") return null;
    try {
      worker = new Worker(scriptUrl, { name: "oxi-timestretch" });
      worker.onmessage = (e) => {
        const m = e.data || {};
        const p = pending.get(m.id);
        if (!p) return;
        if (m.progress != null) { if (p.onProgress) p.onProgress(m.progress); return; }
        pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error)); else p.resolve(m.chans);
      };
      worker.onerror = () => {
        const dead = [...pending.values()];
        pending.clear();
        try { worker.terminate(); } catch { /* gone */ }
        worker = null;
        for (const p of dead) p.fallback();
      };
    } catch { worker = null; }
    return worker;
  }
  /** Run a stretch off the main thread. cancel() rejects with Error("cancelled"). */
  function job(chans, sr, speed, opts = {}) {
    let cancelled = false, id = 0, timer = 0;
    const promise = new Promise((resolve, reject) => {
      const runLocal = () => {
        const s = createStretcher(chans, sr, speed, opts.map);
        const tick = () => {
          if (cancelled) return;
          if (s.step(8)) { resolve(s.result()); return; }
          if (opts.onProgress) opts.onProgress(s.progress);
          timer = setTimeout(tick, 0);
        };
        tick();
      };
      const w = getWorker();
      if (!w) { runLocal(); return; }
      id = nextId++;
      const myId = id;
      const post = () => {
        const w2 = getWorker();
        if (!w2) { pending.delete(myId); runLocal(); return; }
        // The worker takes its own copy so the caller's buffers stay usable.
        const copies = chans.map((c) => c.slice());
        try { w2.postMessage({ id: myId, chans: copies, sr, speed, map: opts.map || null }, copies.map((c) => c.buffer)); }
        catch { pending.delete(myId); runLocal(); }
      };
      pending.set(myId, { resolve, reject, onProgress: opts.onProgress, fallback: runLocal, post });
      post();
    });
    return {
      promise,
      cancel() {
        cancelled = true;
        clearTimeout(timer);
        if (id && pending.has(id)) {
          // The worker is busy with it: replace the worker rather than wait, and re-queue the others.
          pending.delete(id);
          const rest = [...pending.values()];
          try { worker.terminate(); } catch { /* gone */ }
          worker = null;
          for (const p of rest) p.post();
        }
      },
    };
  }
  api.job = job;
  api.close = () => { if (worker) { try { worker.terminate(); } catch { /* gone */ } worker = null; } };
  root.OXI_TIMESTRETCH = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
