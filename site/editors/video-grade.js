/* Oxibench video editor · colour grading data: curves and 3D LUTs (.cube).
 *
 *   parseCube(text, name) -> { name, size, data: Uint8Array(size³·3) }   or throws E-VIDEO-LUT (hostile files too)
 *   lutToString / lutFromString                                          the compact form kept in the project
 *   curveTable(points) -> Float32Array(256)                               monotone cubic through the points
 *   curvesTables(curves) -> Uint8Array(256·4)                             RGBA: r, g, b after the master curve
 *   lutSample(lut, r, g, b) -> [r, g, b]                                  trilinear, 0..1 (the CPU path and the tests)
 *
 * The pixel work happens in video-fx.js (WebGL, or the CPU fallback). A LUT lives once in project.luts
 * ({ id, name, size, data }) and clips point at it with clip.lut = { id, mix }. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const MAX_TEXT = 16 * 1024 * 1024; // a 65³ LUT is about 7 MB of text
  const MAX_SIZE = 65, KEEP_SIZE = 33; // larger tables are resampled to 33³ (what the GPU path samples well)
  const fail = (msg) => Object.assign(new Error(msg), { code: "E-VIDEO-LUT" });

  /**
   * Parse an Adobe / Resolve .cube file. Accepts LUT_3D_SIZE 2..65 (and LUT_1D_SIZE 2..65536, turned into a 3D
   * table), DOMAIN_MIN / DOMAIN_MAX, TITLE and comments. Rows are red-fastest. Anything else is refused with a
   * plain sentence: wrong row count, numbers that are not finite, sizes out of range, binary data.
   */
  function parseCube(text, name = "LUT") {
    if (typeof text !== "string") throw fail("This file could not be read as text.");
    if (text.length > MAX_TEXT) throw fail("This LUT file is too large (more than 16 MB).");
    if (/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 4096))) throw fail("This is not a .cube LUT: it contains binary data.");
    let size3 = 0, size1 = 0, title = "";
    let dmin = [0, 0, 0], dmax = [1, 1, 1];
    let vals = null, n = 0, need = 0;
    const lines = text.split(/\r\n|\r|\n/);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line || line[0] === "#") continue;
      const c0 = line.charCodeAt(0);
      const numeric = (c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46;
      if (!numeric) {
        const m = /^([A-Z_0-9]+)\s*(.*)$/.exec(line);
        if (!m) throw fail(`This is not a .cube LUT (line ${li + 1} is not understood).`);
        const [, key, rest] = m;
        if (vals) throw fail(`This .cube LUT has a keyword after its table (line ${li + 1}).`);
        if (key === "TITLE") { title = rest.replace(/^"|"$/g, "").slice(0, 80); continue; }
        if (key === "LUT_3D_SIZE" || key === "LUT_1D_SIZE") {
          const v = Number(rest);
          if (!Number.isInteger(v)) throw fail(`${key} must be a whole number.`);
          if (key === "LUT_3D_SIZE") { if (v < 2 || v > MAX_SIZE) throw fail(`LUT_3D_SIZE ${v} is not supported (2 to ${MAX_SIZE}).`); size3 = v; }
          else { if (v < 2 || v > 65536) throw fail(`LUT_1D_SIZE ${v} is not supported (2 to 65536).`); size1 = v; }
          continue;
        }
        if (key === "DOMAIN_MIN" || key === "DOMAIN_MAX") {
          const p = rest.split(/\s+/).map(Number);
          if (p.length !== 3 || !p.every(Number.isFinite)) throw fail(`${key} needs three numbers.`);
          if (key === "DOMAIN_MIN") dmin = p; else dmax = p;
          continue;
        }
        if (key === "LUT_3D_INPUT_RANGE" || key === "LUT_1D_INPUT_RANGE") {
          const p = rest.split(/\s+/).map(Number);
          if (p.length !== 2 || !p.every(Number.isFinite)) throw fail(`${key} needs two numbers.`);
          dmin = [p[0], p[0], p[0]]; dmax = [p[1], p[1], p[1]];
          continue;
        }
        // Unknown keywords (LUT_IN_VIDEO_RANGE and other vendor extras) are skipped.
        continue;
      }
      if (!vals) {
        if (size3 && size1) throw fail("This .cube file has both a 1D and a 3D table.");
        if (!size3 && !size1) throw fail("This .cube LUT does not say its size (LUT_3D_SIZE).");
        need = size3 ? size3 ** 3 : size1;
        vals = new Float32Array(need * 3);
      }
      if (n >= need) throw fail(`This .cube LUT has more rows than its size says (${need}).`);
      const p = line.split(/\s+/);
      if (p.length !== 3) throw fail(`Line ${li + 1} of this .cube LUT does not have three numbers.`);
      for (let k = 0; k < 3; k++) {
        const v = Number(p[k]);
        if (!Number.isFinite(v)) throw fail(`Line ${li + 1} of this .cube LUT has a value that is not a number.`);
        vals[n * 3 + k] = v;
      }
      n++;
    }
    if (!vals) throw fail("This file has no LUT table. It should be a .cube file with LUT_3D_SIZE and rows of three numbers.");
    if (n !== need) throw fail(`This .cube LUT has ${n} rows; its size says ${need}.`);
    for (let k = 0; k < 3; k++) if (!(dmax[k] > dmin[k])) throw fail("DOMAIN_MAX must be above DOMAIN_MIN.");
    // Output values are what the table says, clamped to the displayable range.
    const q = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
    let size = size3, data;
    if (size1) {
      // 1D: per-channel curves, sampled into a 33³ cube. Input x (in the domain) maps to the row x·(N-1).
      size = KEEP_SIZE;
      const one = (ch, x) => {
        const u = Math.max(0, Math.min(1, (x - dmin[ch]) / (dmax[ch] - dmin[ch]))) * (size1 - 1);
        const i = Math.floor(u), f = u - i, j = Math.min(size1 - 1, i + 1);
        return vals[i * 3 + ch] * (1 - f) + vals[j * 3 + ch] * f;
      };
      data = new Uint8Array(size ** 3 * 3);
      for (let b = 0, o = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++, o += 3) {
        const x = [r, g, b].map((v, ch) => dmin[ch] + (v / (size - 1)) * (dmax[ch] - dmin[ch]));
        data[o] = q(one(0, x[0])); data[o + 1] = q(one(1, x[1])); data[o + 2] = q(one(2, x[2]));
      }
    } else {
      // A domain other than 0..1: our input is always 0..1, so sample the table at the domain position.
      const plainDomain = dmin.every((v) => v === 0) && dmax.every((v) => v === 1);
      const full = { size: size3, f: vals };
      const out = size3 > KEEP_SIZE || !plainDomain ? Math.min(size3, KEEP_SIZE) : size3;
      size = out;
      data = new Uint8Array(out ** 3 * 3);
      if (out === size3 && plainDomain) for (let i = 0; i < vals.length; i++) data[i] = q(vals[i]);
      else {
        const tmp = [0, 0, 0];
        for (let b = 0, o = 0; b < out; b++) for (let g = 0; g < out; g++) for (let r = 0; r < out; r++, o += 3) {
          const x = [r, g, b].map((v, ch) => ((v / (out - 1)) - dmin[ch]) / (dmax[ch] - dmin[ch]));
          sampleF(full, x[0], x[1], x[2], tmp);
          data[o] = q(tmp[0]); data[o + 1] = q(tmp[1]); data[o + 2] = q(tmp[2]);
        }
      }
    }
    return { name: String(title || name || "LUT").slice(0, 80), size, data };
  }
  /** Trilinear sample of a float table { size, f } at r, g, b in 0..1 (clamped). */
  function sampleF(t, r, g, b, out) {
    const N = t.size, f = t.f;
    const s = [r, g, b].map((v) => Math.max(0, Math.min(1, v)) * (N - 1));
    const i0 = s.map(Math.floor), i1 = i0.map((v) => Math.min(N - 1, v + 1)), w = s.map((v, k) => v - i0[k]);
    const at = (ri, gi, bi, ch) => f[((bi * N + gi) * N + ri) * 3 + ch];
    for (let ch = 0; ch < 3; ch++) {
      let acc = 0;
      for (let k = 0; k < 8; k++) {
        const ri = k & 1 ? i1[0] : i0[0], gi = k & 2 ? i1[1] : i0[1], bi = k & 4 ? i1[2] : i0[2];
        const wt = (k & 1 ? w[0] : 1 - w[0]) * (k & 2 ? w[1] : 1 - w[1]) * (k & 4 ? w[2] : 1 - w[2]);
        if (wt) acc += wt * at(ri, gi, bi, ch);
      }
      out[ch] = acc;
    }
    return out;
  }
  /** Trilinear sample of a stored LUT ({ size, data } bytes) at 0..1 colour: [r, g, b] in 0..1. */
  function lutSample(lut, r, g, b) {
    const t = lut._f || (lut._f = { size: lut.size, f: Float32Array.from(lut.data, (v) => v / 255) });
    return sampleF(t, r, g, b, [0, 0, 0]);
  }

  /* The project keeps a LUT as base64 of its bytes (a 33³ table is about 140 KB of text). */
  function lutToString(data) {
    let s = "";
    for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function lutFromString(str, size) {
    if (typeof str !== "string" || !Number.isInteger(size) || size < 2 || size > KEEP_SIZE) return null;
    const need = size ** 3 * 3;
    if (str.length > Math.ceil(need / 3) * 4 + 8) return null;
    let bin;
    try { bin = atob(str); } catch { return null; }
    if (bin.length !== need) return null;
    const out = new Uint8Array(need);
    for (let i = 0; i < need; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  /** The runtime table of a project LUT ({ id, name, size, data: base64 }), decoded once and cached by its text. */
  const decoded = new Map();
  function lutOf(project, id) {
    const L = project && Array.isArray(project.luts) ? project.luts.find((x) => x.id === id) : null;
    if (!L) return null;
    let hit = decoded.get(L.id);
    if (!hit || hit.src !== L.data) {
      const data = lutFromString(L.data, L.size);
      if (!data) return null;
      hit = { src: L.data, lut: { id: L.id, size: L.size, data, key: `${L.id}:${L.data.length}:${L.data.slice(0, 32)}` } };
      decoded.set(L.id, hit);
      if (decoded.size > 32) decoded.delete(decoded.keys().next().value);
    }
    return hit.lut;
  }

  /* ------------------------------------------------------------ curves */
  /** Clean curve points: sorted by x, 0..1, at least the two ends, at most 16 points. */
  function cleanPoints(pts) {
    let p = Array.isArray(pts) ? pts.filter((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite)).map(([x, y]) => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]) : [];
    p.sort((a, b) => a[0] - b[0]);
    p = p.filter((q, i) => i === 0 || q[0] - p[i - 1][0] > 1e-3).slice(0, 16);
    if (!p.length || p[0][0] > 0) p.unshift([0, p.length ? Math.min(p[0][1], 0) : 0]);
    if (p[p.length - 1][0] < 1) p.push([1, p.length > 1 ? Math.max(p[p.length - 1][1], 1) : 1]);
    return p;
  }
  const isIdentity = (pts) => !pts || pts.every(([x, y]) => Math.abs(x - y) < 1e-4);
  /** Monotone cubic (Fritsch–Carlson) through the points, sampled at 256 inputs. */
  function curveTable(points) {
    const p = cleanPoints(points);
    const n = p.length;
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const d = [], m = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    const out = new Float32Array(256);
    let seg = 0;
    for (let k = 0; k < 256; k++) {
      const x = k / 255;
      while (seg < n - 2 && x > xs[seg + 1]) seg++;
      const h = Math.max(1e-6, xs[seg + 1] - xs[seg]), t = Math.max(0, Math.min(1, (x - xs[seg]) / h));
      const t2 = t * t, t3 = t2 * t;
      const v = (2 * t3 - 3 * t2 + 1) * ys[seg] + (t3 - 2 * t2 + t) * h * m[seg] + (-2 * t3 + 3 * t2) * ys[seg + 1] + (t3 - t2) * h * m[seg + 1];
      out[k] = Math.max(0, Math.min(1, v));
    }
    return out;
  }
  const hasCurves = (cv) => Boolean(cv && ["m", "r", "g", "b"].some((k) => cv[k] && !isIdentity(cv[k])));
  /** The four curves as one RGBA table for the GPU (and the CPU path): channel c = curve_c(master(x)). */
  const tableCache = new Map();
  function curvesTables(cv) {
    const key = JSON.stringify(cv || null);
    if (tableCache.has(key)) return tableCache.get(key);
    const M = cv && cv.m ? curveTable(cv.m) : null;
    const ch = ["r", "g", "b"].map((k) => (cv && cv[k] ? curveTable(cv[k]) : null));
    const out = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const base = M ? M[i] : i / 255;
      for (let c = 0; c < 3; c++) {
        const t = ch[c];
        let v = base;
        if (t) { const u = base * 255, j = Math.floor(u), f = u - j; v = t[j] * (1 - f) + t[Math.min(255, j + 1)] * f; }
        out[i * 4 + c] = Math.round(Math.max(0, Math.min(1, v)) * 255);
      }
      out[i * 4 + 3] = 255;
    }
    tableCache.set(key, out);
    if (tableCache.size > 64) tableCache.delete(tableCache.keys().next().value);
    return out;
  }
  /** Curve presets for the inspector (master curve unless noted). */
  const CURVE_PRESETS = {
    contrast: { name: "More contrast", cv: { m: [[0, 0], [0.25, 0.18], [0.75, 0.82], [1, 1]] } },
    soft: { name: "Less contrast", cv: { m: [[0, 0.06], [0.25, 0.3], [0.75, 0.72], [1, 0.95]] } },
    bright: { name: "Brighter mids", cv: { m: [[0, 0], [0.5, 0.62], [1, 1]] } },
    matte: { name: "Matte", cv: { m: [[0, 0.1], [0.2, 0.2], [0.8, 0.85], [1, 0.96]] } },
    crush: { name: "Deep blacks", cv: { m: [[0, 0], [0.12, 0], [0.5, 0.48], [1, 1]] } },
    warmhi: { name: "Warm highlights", cv: { r: [[0, 0], [0.7, 0.76], [1, 1]], b: [[0, 0], [0.7, 0.64], [1, 0.94]] } },
  };
  /** Clean a clip's curves from a project file: null when there is nothing to do. */
  function cleanCurves(cv) {
    if (!cv || typeof cv !== "object") return null;
    const out = {};
    for (const k of ["m", "r", "g", "b"]) if (Array.isArray(cv[k])) { const p = cleanPoints(cv[k].slice(0, 32)); if (!isIdentity(p)) out[k] = p; }
    return Object.keys(out).length ? out : null;
  }

  Object.assign(NS, { parseCube, lutToString, lutFromString, lutOf, lutSample, curveTable, curvesTables, hasCurves, cleanPoints, cleanCurves, CURVE_PRESETS, LUT_KEEP_SIZE: KEEP_SIZE });
})();
