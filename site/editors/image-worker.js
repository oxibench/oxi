/* Oxibench image editor · CPU pixel work in a worker.
 *   Adjustments (used when WebGL 2 is missing or an image is larger than the GPU's texture limit); the maths mirrors
 *   the WebGL shader in image.js: keep the two in step. { id, w, h, data: ArrayBuffer (RGBA8), P, lut } → { id, data }.
 *   Colour ranges (wand, bucket, background selection): { type: "flood", … } → { id, data, count }.
 *   Background removal: { type: "cut", id, w, h, data, tol, rect, strokes } → { id, progress } messages, then
 *   { id, alpha (Uint8, 255 = hide), mode: "plain" | "cut", fg }. image.js runs each cut in a worker of its own. */
"use strict";

const LR = 0.2126, LG = 0.7152, LB = 0.0722;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Box sizes approximating a Gaussian of sigma with n boxes (Kutskir). */
function boxes(sigma, n) {
  const wIdeal = Math.sqrt((12 * sigma * sigma / n) + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const out = [];
  for (let i = 0; i < n; i++) out.push(i < m ? wl : wu);
  return out;
}
function boxH(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let c = 0; c < 4; c++) {
      let ti = row + c, li = ti, ri = ti + r * 4;
      const fv = src[row + c], lv = src[row + (w - 1) * 4 + c];
      let val = (r + 1) * fv;
      for (let j = 0; j < r; j++) val += src[row + Math.min(j, w - 1) * 4 + c];
      for (let x = 0; x < w; x++) {
        const addI = row + Math.min(x + r, w - 1) * 4 + c;
        const subI = row + Math.max(x - r - 1, 0) * 4 + c;
        val += src[addI] - (x - r - 1 < 0 ? fv : src[subI]);
        dst[ti] = val * iarr; ti += 4;
      }
      void li; void ri; void lv;
    }
  }
}
function boxV(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1);
  const stride = w * 4;
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 4; c++) {
      const col = x * 4 + c;
      const fv = src[col];
      let val = (r + 1) * fv;
      for (let j = 0; j < r; j++) val += src[Math.min(j, h - 1) * stride + col];
      for (let y = 0; y < h; y++) {
        const addI = Math.min(y + r, h - 1) * stride + col;
        const subI = Math.max(y - r - 1, 0) * stride + col;
        val += src[addI] - (y - r - 1 < 0 ? fv : src[subI]);
        dst[y * stride + col] = val * iarr;
      }
    }
  }
}
/** Gaussian blur of a Float32 RGBA buffer (values 0..1). Returns a new buffer. */
function gaussian(src, w, h, sigma) {
  if (sigma < 0.3) return src.slice();
  const bx = boxes(sigma, 3);
  let a = src.slice();
  let b = new Float32Array(src.length);
  for (const size of bx) {
    const r = (size - 1) / 2;
    boxH(a, b, w, h, r);
    boxV(b, a, w, h, r);
  }
  return a;
}

function hash(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

function processPixels(u8, w, h, P, lut) {
  const n = w * h;
  const long = Math.max(w, h);
  let base = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) base[i] = u8[i] / 255;
  if (P.blur > 0) base = gaussian(base, w, h, P.blur * 0.02 * long);
  const sb = P.sharp > 0 ? gaussian(base, w, h, Math.max(1, long * 0.0004)) : null;
  const cb = P.clar !== 0 ? gaussian(base, w, h, long * 0.012) : null;
  const evm = Math.pow(2, P.ev);
  const briE = Math.pow(2, -P.bri * 0.85);
  const conF = P.con > 0 ? 1 + P.con * 1.2 : 1 + P.con * 0.75;
  const ch = Math.cos(P.hue), sh = Math.sin(P.hue);
  const wbR = 1 + 0.18 * P.temp + 0.04 * P.tint, wbG = 1 - 0.12 * P.tint, wbB = 1 - 0.18 * P.temp + 0.04 * P.tint;
  const gx = 900 * (w / long), gy = 900 * (h / long);
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    const v = 1 - (y + 0.5) / h; // GL uv: v = 0 at the bottom
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const u = (x + 0.5) / w;
      let r = base[i], g = base[i + 1], b = base[i + 2];
      if (sb) { r += (r - sb[i]) * P.sharp * 2; g += (g - sb[i + 1]) * P.sharp * 2; b += (b - sb[i + 2]) * P.sharp * 2; }
      if (cb) {
        const L0 = r * LR + g * LG + b * LB;
        const mid = 1 - Math.pow(Math.abs(L0 * 2 - 1), 2);
        const k = P.clar * 1.2 * mid;
        r += (r - cb[i]) * k; g += (g - cb[i + 1]) * k; b += (b - cb[i + 2]) * k;
      }
      r = clamp01(r); g = clamp01(g); b = clamp01(b);
      if (P.ev !== 0) {
        r = Math.pow(Math.pow(r, 2.2) * evm, 1 / 2.2); g = Math.pow(Math.pow(g, 2.2) * evm, 1 / 2.2); b = Math.pow(Math.pow(b, 2.2) * evm, 1 / 2.2);
      }
      r = clamp01(r * wbR); g = clamp01(g * wbG); b = clamp01(b * wbB);
      if (P.bri !== 0) { r = Math.pow(r, briE); g = Math.pow(g, briE); b = Math.pow(b, briE); }
      if (P.con !== 0) { r = (r - 0.5) * conF + 0.5; g = (g - 0.5) * conF + 0.5; b = (b - 0.5) * conF + 0.5; }
      let L = clamp01(r) * LR + clamp01(g) * LG + clamp01(b) * LB;
      const ws = 1 - smooth(0, 0.55, L), wh = smooth(0.45, 1, L), wb = 1 - smooth(0, 0.3, L), ww = smooth(0.7, 1, L);
      const d = P.shad * 0.3 * ws + P.high * 0.3 * wh + P.blk * 0.18 * wb + P.wht * 0.18 * ww;
      r += d; g += d; b += d;
      if (P.fade !== 0) { const f0 = P.fade * 0.12, f1 = 1 - P.fade * 0.2; r = f0 + r * f1; g = f0 + g * f1; b = f0 + b * f1; }
      r = clamp01(r); g = clamp01(g); b = clamp01(b);
      L = r * LR + g * LG + b * LB;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const sf = Math.max(0, 1 + P.sat + P.vib * (1 - sat) * (P.vib > 0 ? 1.3 : 1));
      r = L + (r - L) * sf; g = L + (g - L) * sf; b = L + (b - L) * sf;
      if (P.hue !== 0) {
        const Y = 0.299 * r + 0.587 * g + 0.114 * b;
        const I = 0.596 * r - 0.274 * g - 0.322 * b;
        const Q = 0.211 * r - 0.523 * g + 0.312 * b;
        const I2 = I * ch - Q * sh, Q2 = I * sh + Q * ch;
        r = Y + 0.956 * I2 + 0.621 * Q2; g = Y - 0.272 * I2 - 0.647 * Q2; b = Y - 1.106 * I2 + 1.703 * Q2;
      }
      L = clamp01(r) * LR + clamp01(g) * LG + clamp01(b) * LB;
      const ls = (1 - L) * (1 - L), lh = L * L;
      r += P.splitS[0] * ls + P.splitH[0] * lh; g += P.splitS[1] * ls + P.splitH[1] * lh; b += P.splitS[2] * ls + P.splitH[2] * lh;
      r = clamp01(r); g = clamp01(g); b = clamp01(b);
      if (lut) {
        r = lut[Math.round(r * 255) * 4] / 255; g = lut[Math.round(g * 255) * 4 + 1] / 255; b = lut[Math.round(b * 255) * 4 + 2] / 255;
      }
      if (P.vig !== 0) {
        const px = (u - 0.5) * 2, py = (v - 0.5) * 2;
        const dd = Math.sqrt(px * px + py * py) / Math.SQRT2;
        const vv = smooth(0.3, 1, dd);
        if (P.vig > 0) { const m = 1 - P.vig * vv * 0.85; r *= m; g *= m; b *= m; }
        else { const m = -P.vig * vv * 0.7; r += (1 - r) * m; g += (1 - g) * m; b += (1 - b) * m; }
      }
      if (P.grain > 0) {
        const nn = (vnoise(u * gx, v * gy) - 0.5) * P.grain * 0.22;
        r += nn; g += nn; b += nn;
      }
      out[i] = clamp01(r) * 255 + 0.5; out[i + 1] = clamp01(g) * 255 + 0.5; out[i + 2] = clamp01(b) * 255 + 0.5;
      out[i + 3] = clamp01(base[i + 3]) * 255 + 0.5;
    }
  }
  return out;
}

/** Colour-range region (magic wand, paint bucket, background). A pixel matches when no channel (alpha included) differs
 *  from the reference colour by more than tol. "point": the reference is the pixel at (px, py) and, when contiguous, the
 *  region grows from it through matching neighbours. "border": the reference is the median edge colour and the region
 *  grows from every matching edge pixel. Returns RGBA: white, alpha 255 inside the region. */
function flood(src, w, h, mode, px, py, tol, contiguous) {
  const n = w * h;
  const inside = new Uint8Array(n);
  let ref;
  const seeds = [];
  if (mode === "border") {
    const rs = [], gs = [], bs = [], as = [];
    const take = (i) => { rs.push(src[i * 4]); gs.push(src[i * 4 + 1]); bs.push(src[i * 4 + 2]); as.push(src[i * 4 + 3]); };
    const edge = [];
    for (let x = 0; x < w; x++) { edge.push(x, (h - 1) * w + x); }
    for (let y = 1; y < h - 1; y++) { edge.push(y * w, y * w + w - 1); }
    for (const i of edge) take(i);
    const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1] || 0; };
    ref = [med(rs), med(gs), med(bs), med(as)];
    for (const i of edge) seeds.push(i);
  } else {
    const x0 = Math.min(w - 1, Math.max(0, px)), y0 = Math.min(h - 1, Math.max(0, py));
    const i0 = y0 * w + x0;
    ref = [src[i0 * 4], src[i0 * 4 + 1], src[i0 * 4 + 2], src[i0 * 4 + 3]];
    seeds.push(i0);
  }
  const ok = (i) => {
    const j = i * 4;
    return Math.abs(src[j] - ref[0]) <= tol && Math.abs(src[j + 1] - ref[1]) <= tol && Math.abs(src[j + 2] - ref[2]) <= tol && Math.abs(src[j + 3] - ref[3]) <= tol;
  };
  let count = 0;
  if (!contiguous && mode !== "border") {
    for (let i = 0; i < n; i++) if (ok(i)) { inside[i] = 1; count++; }
  } else {
    const stack = new Int32Array(n);
    let sp = 0;
    for (const s of seeds) if (!inside[s] && ok(s)) { inside[s] = 1; stack[sp++] = s; count++; }
    const visit = (k) => { if (!inside[k] && ok(k)) { inside[k] = 1; stack[sp++] = k; count++; } };
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < n - w) visit(i + w);
    }
  }
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { const j = i * 4; out[j] = 255; out[j + 1] = 255; out[j + 2] = 255; out[j + 3] = inside[i] ? 255 : 0; }
  return { out, count };
}

/* ---------------------------------------------------------------- background removal
   A GrabCut-style segmentation, no model download: colour models (Gaussian mixtures, 5 components each) for the subject
   and the background, and a minimum cut on the 8-connected pixel grid (Boykov-Kolmogorov max-flow), iterated. It runs on
   a copy of at most CUT_WORK_AREA pixels; the cut is then brought up to the refine size (at most the caller's size)
   with an edge-aware colour guided filter, so the edge follows the photo and is soft. Seeds: the image border (or the
   outside of a box) is background; Keep and Remove strokes are hard subject and background. */
const CUT_WORK_AREA = 110000;
const GMM_FG = 5, GMM_BG = 8; // mixture components: a busy background needs more
const HARD = 1e9;
const DX8 = [1, -1, 0, 0, 1, -1, -1, 1], DY8 = [0, 0, 1, -1, 1, -1, 1, -1]; // k ^ 1 is the opposite direction

/** Area-average downsample of RGBA u8 (w × h) to ww × hh: Float32 RGB (0..255) and alpha. */
function downsample(src, w, h, ww, hh) {
  const n = ww * hh, rgb = new Float32Array(n * 3), a = new Float32Array(n), cnt = new Float32Array(n);
  const xs = new Int32Array(w);
  for (let x = 0; x < w; x++) xs[x] = Math.min(ww - 1, Math.floor((x * ww) / w));
  for (let y = 0; y < h; y++) {
    const ty = Math.min(hh - 1, Math.floor((y * hh) / h)) * ww;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, t = ty + xs[x];
      rgb[t * 3] += src[i]; rgb[t * 3 + 1] += src[i + 1]; rgb[t * 3 + 2] += src[i + 2]; a[t] += src[i + 3]; cnt[t]++;
    }
  }
  for (let t = 0; t < n; t++) { const c = cnt[t] || 1; rgb[t * 3] /= c; rgb[t * 3 + 1] /= c; rgb[t * 3 + 2] /= c; a[t] /= c; }
  return { rgb, a };
}

/** A Gaussian mixture over RGB (0..255) with full covariances. */
function gmmNew(K) { return { K, w: new Float64Array(K), mu: new Float64Array(K * 3), inv: new Float64Array(K * 9), ln: new Float64Array(K).fill(-Infinity), v: new Float64Array(K) }; }
/** Fit each component from the pixels that carry its label (comp[i] = component, or -1 when the pixel is not used). */
function gmmFit(g, rgb, comp, n) {
  const K = g.K, N = new Float64Array(K), S1 = new Float64Array(K * 3), S2 = new Float64Array(K * 9);
  let tot = 0;
  for (let i = 0; i < n; i++) {
    const k = comp[i];
    if (k < 0) continue;
    const r = rgb[i * 3], gg = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    N[k]++; tot++;
    S1[k * 3] += r; S1[k * 3 + 1] += gg; S1[k * 3 + 2] += b;
    const o = k * 9;
    S2[o] += r * r; S2[o + 1] += r * gg; S2[o + 2] += r * b; S2[o + 4] += gg * gg; S2[o + 5] += gg * b; S2[o + 8] += b * b;
  }
  for (let k = 0; k < K; k++) {
    if (N[k] < 1 || !tot) { g.w[k] = 0; g.ln[k] = -Infinity; continue; }
    const nk = N[k], o = k * 9;
    const m0 = S1[k * 3] / nk, m1 = S1[k * 3 + 1] / nk, m2 = S1[k * 3 + 2] / nk;
    g.mu[k * 3] = m0; g.mu[k * 3 + 1] = m1; g.mu[k * 3 + 2] = m2;
    const reg = 6; // keeps flat colour regions from giving singular covariances
    const c00 = S2[o] / nk - m0 * m0 + reg, c01 = S2[o + 1] / nk - m0 * m1, c02 = S2[o + 2] / nk - m0 * m2;
    const c11 = S2[o + 4] / nk - m1 * m1 + reg, c12 = S2[o + 5] / nk - m1 * m2, c22 = S2[o + 8] / nk - m2 * m2 + reg;
    const A = c11 * c22 - c12 * c12, B = c02 * c12 - c01 * c22, C = c01 * c12 - c02 * c11;
    let det = c00 * A + c01 * B + c02 * C;
    if (!(det > 1e-6)) det = 1e-6;
    const I = g.inv;
    I[o] = A / det; I[o + 1] = B / det; I[o + 2] = C / det;
    I[o + 3] = B / det; I[o + 4] = (c00 * c22 - c02 * c02) / det; I[o + 5] = (c02 * c01 - c00 * c12) / det;
    I[o + 6] = C / det; I[o + 7] = I[o + 5]; I[o + 8] = (c00 * c11 - c01 * c01) / det;
    g.w[k] = nk / tot;
    g.ln[k] = Math.log(g.w[k]) - 0.5 * Math.log(det) - 2.7568; // 1.5 ln(2π)
  }
}
/** Log density of component k at (r, g, b). */
function gmmComp(g, k, r, gg, b) {
  const o = k * 9, I = g.inv;
  const d0 = r - g.mu[k * 3], d1 = gg - g.mu[k * 3 + 1], d2 = b - g.mu[k * 3 + 2];
  const m = d0 * (I[o] * d0 + I[o + 1] * d1 + I[o + 2] * d2) + d1 * (I[o + 3] * d0 + I[o + 4] * d1 + I[o + 5] * d2) + d2 * (I[o + 6] * d0 + I[o + 7] * d1 + I[o + 8] * d2);
  return g.ln[k] - 0.5 * m;
}
/** -log p(colour) under the mixture. */
function gmmCost(g, r, gg, b) {
  let mx = -Infinity;
  const v = g.v;
  for (let k = 0; k < g.K; k++) { if (g.ln[k] === -Infinity) { v[k] = -Infinity; continue; } v[k] = gmmComp(g, k, r, gg, b); if (v[k] > mx) mx = v[k]; }
  if (mx === -Infinity) return 50;
  let s = 0;
  for (let k = 0; k < g.K; k++) if (v[k] !== -Infinity) s += Math.exp(v[k] - mx);
  return Math.min(80, -(mx + Math.log(s)));
}
/** Initial components for the pixels with use[i]: split the widest cluster along its main axis until there are K. */
function gmmInit(g, rgb, use, n) {
  const comp = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (use[i]) comp[i] = 0;
  for (let c = 1; c < g.K; c++) {
    gmmFit(g, rgb, comp, n);
    // the main axis of each cluster, by power iteration on its covariance (recomputed plainly, without the inverse)
    const N = new Float64Array(c), M = new Float64Array(c * 3), C = new Float64Array(c * 9);
    for (let i = 0; i < n; i++) { const k = comp[i]; if (k < 0) continue; N[k]++; for (let j = 0; j < 3; j++) M[k * 3 + j] += rgb[i * 3 + j]; }
    for (let k = 0; k < c; k++) for (let j = 0; j < 3; j++) M[k * 3 + j] /= N[k] || 1;
    for (let i = 0; i < n; i++) {
      const k = comp[i]; if (k < 0) continue;
      const d = [rgb[i * 3] - M[k * 3], rgb[i * 3 + 1] - M[k * 3 + 1], rgb[i * 3 + 2] - M[k * 3 + 2]];
      for (let a = 0; a < 3; a++) for (let bb = 0; bb < 3; bb++) C[k * 9 + a * 3 + bb] += d[a] * d[bb];
    }
    let best = -1, bestL = -1, axis = null;
    for (let k = 0; k < c; k++) {
      if (N[k] < 2) continue;
      let v = [1, 0.7, 0.4], L = 0;
      for (let it = 0; it < 24; it++) {
        const o = k * 9;
        const nv = [C[o] * v[0] + C[o + 1] * v[1] + C[o + 2] * v[2], C[o + 3] * v[0] + C[o + 4] * v[1] + C[o + 5] * v[2], C[o + 6] * v[0] + C[o + 7] * v[1] + C[o + 8] * v[2]];
        L = Math.hypot(nv[0], nv[1], nv[2]);
        if (!(L > 0)) break;
        v = [nv[0] / L, nv[1] / L, nv[2] / L];
      }
      L /= N[k];
      if (L > bestL) { bestL = L; best = k; axis = v; }
    }
    if (best < 0 || !(bestL > 0)) break;
    const thr = axis[0] * M[best * 3] + axis[1] * M[best * 3 + 1] + axis[2] * M[best * 3 + 2];
    for (let i = 0; i < n; i++) if (comp[i] === best && axis[0] * rgb[i * 3] + axis[1] * rgb[i * 3 + 1] + axis[2] * rgb[i * 3 + 2] > thr) comp[i] = c;
  }
  gmmFit(g, rgb, comp, n);
}
/** Give every pixel of one label the most likely component of that label's mixture, then refit. */
function gmmLearn(g, rgb, lab, want, n) {
  const comp = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (lab[i] !== want) continue;
    const r = rgb[i * 3], gg = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    let bk = -1, bv = -Infinity;
    for (let k = 0; k < g.K; k++) { if (g.ln[k] === -Infinity) continue; const v = gmmComp(g, k, r, gg, b); if (v > bv) { bv = v; bk = k; } }
    comp[i] = bk < 0 ? 0 : bk;
  }
  gmmFit(g, rgb, comp, n);
}

/** Boykov-Kolmogorov max-flow on an 8-connected w × h grid. tr: terminal residual (> 0 from the source = subject,
 *  < 0 to the sink = background); cap: residual capacity of the edge from node p in direction k at p * 8 + k.
 *  Returns tree: 1 for nodes on the source side of the minimum cut. */
function maxflow(w, h, tr, cap, nbm) {
  const n = w * h, TERM = 8, ORPH = 9, NONE = -1;
  const OFF = DX8.map((dx, k) => dx + DY8[k] * w);
  const tree = new Uint8Array(n), parent = new Int8Array(n).fill(NONE), ts = new Int32Array(n), dist = new Int32Array(n);
  const queue = new Int32Array(n + 1), inq = new Uint8Array(n);
  let qh = 0, qt = 0;
  const push = (p) => { if (inq[p]) return; inq[p] = 1; queue[qt] = p; qt = qt === n ? 0 : qt + 1; };
  const orphans = [];
  for (let p = 0; p < n; p++) {
    if (tr[p] > 0) { tree[p] = 1; parent[p] = TERM; dist[p] = 1; push(p); }
    else if (tr[p] < 0) { tree[p] = 2; parent[p] = TERM; dist[p] = 1; push(p); }
  }
  let TIME = 0, cur = -1;
  for (;;) {
    if (cur < 0 || tree[cur] === 0) {
      cur = -1;
      while (qh !== qt) { const p = queue[qh]; qh = qh === n ? 0 : qh + 1; inq[p] = 0; if (tree[p]) { cur = p; break; } }
      if (cur < 0) break;
    }
    const p = cur, m = nbm[p];
    let s = -1, t = -1, kk = -1;
    if (tree[p] === 1) {
      for (let k = 0; k < 8; k++) {
        if (!(m & (1 << k)) || cap[p * 8 + k] <= 0) continue;
        const q = p + OFF[k];
        if (tree[q] === 0) { tree[q] = 1; parent[q] = k ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; push(q); }
        else if (tree[q] === 2) { s = p; t = q; kk = k; break; }
        else if (ts[q] <= ts[p] && dist[q] > dist[p]) { parent[q] = k ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; }
      }
    } else {
      for (let k = 0; k < 8; k++) {
        if (!(m & (1 << k))) continue;
        const q = p + OFF[k];
        if (cap[q * 8 + (k ^ 1)] <= 0) continue;
        if (tree[q] === 0) { tree[q] = 2; parent[q] = k ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; push(q); }
        else if (tree[q] === 1) { s = q; t = p; kk = k ^ 1; break; }
        else if (ts[q] <= ts[p] && dist[q] > dist[p]) { parent[q] = k ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; }
      }
    }
    if (s < 0) { cur = -1; continue; }
    TIME++;
    // Augment along source → s → t → sink.
    let f = cap[s * 8 + kk];
    for (let j = s; ;) { const a = parent[j]; if (a === TERM) { if (tr[j] < f) f = tr[j]; break; } const pr = j + OFF[a]; const c = cap[pr * 8 + (a ^ 1)]; if (c < f) f = c; j = pr; }
    for (let j = t; ;) { const a = parent[j]; if (a === TERM) { if (-tr[j] < f) f = -tr[j]; break; } const c = cap[j * 8 + a]; if (c < f) f = c; j = j + OFF[a]; }
    cap[s * 8 + kk] -= f; cap[t * 8 + (kk ^ 1)] += f;
    for (let j = s; ;) {
      const a = parent[j];
      if (a === TERM) { tr[j] -= f; if (tr[j] <= 1e-9) { tr[j] = 0; parent[j] = ORPH; orphans.push(j); } break; }
      const pr = j + OFF[a], e = pr * 8 + (a ^ 1);
      cap[e] -= f; cap[j * 8 + a] += f;
      if (cap[e] <= 1e-9) { cap[e] = 0; parent[j] = ORPH; orphans.push(j); }
      j = pr;
    }
    for (let j = t; ;) {
      const a = parent[j];
      if (a === TERM) { tr[j] += f; if (tr[j] >= -1e-9) { tr[j] = 0; parent[j] = ORPH; orphans.push(j); } break; }
      const pr = j + OFF[a], e = j * 8 + a;
      cap[e] -= f; cap[pr * 8 + (a ^ 1)] += f;
      if (cap[e] <= 1e-9) { cap[e] = 0; parent[j] = ORPH; orphans.push(j); }
      j = pr;
    }
    // Adopt the orphans: a new parent in the same tree that still reaches its terminal, or free the node.
    while (orphans.length) {
      const o = orphans.pop(), to = tree[o], mo = nbm[o];
      let best = -1, dmin = 1e9;
      for (let k = 0; k < 8; k++) {
        if (!(mo & (1 << k))) continue;
        const q = o + OFF[k];
        if (tree[q] !== to) continue;
        if ((to === 1 ? cap[q * 8 + (k ^ 1)] : cap[o * 8 + k]) <= 0) continue;
        let d = 0, j = q, ok = false;
        for (;;) {
          if (ts[j] === TIME) { d += dist[j]; ok = true; break; }
          const a = parent[j];
          d++;
          if (a === TERM) { ts[j] = TIME; dist[j] = 1; ok = true; break; }
          if (a === ORPH || a === NONE) break;
          j += OFF[a];
        }
        if (!ok) continue;
        if (d < dmin) { best = k; dmin = d; }
        for (j = q; ts[j] !== TIME; j += OFF[parent[j]]) { ts[j] = TIME; dist[j] = d--; }
      }
      if (best >= 0) { parent[o] = best; ts[o] = TIME; dist[o] = dmin + 1; continue; }
      for (let k = 0; k < 8; k++) {
        if (!(mo & (1 << k))) continue;
        const q = o + OFF[k];
        if (tree[q] !== to) continue;
        if ((to === 1 ? cap[q * 8 + (k ^ 1)] : cap[o * 8 + k]) > 0) push(q);
        const a = parent[q];
        if (a >= 0 && a < 8 && q + OFF[a] === o) { parent[q] = ORPH; orphans.push(q); }
      }
      tree[o] = 0; parent[o] = NONE;
    }
  }
  return tree;
}

/** Paint seed strokes ({ keep, r, pts: [u, v, …] } in 0..1 box units, r relative to the width) into a w × h map. */
function paintStrokes(map, w, h, strokes, pick) {
  for (const st of strokes) {
    const v = pick(st);
    if (!v) continue;
    const r = Math.max(0.75, (Number(st.r) || 0) * w), pts = st.pts || [];
    const P = [];
    for (let i = 0; i + 1 < pts.length; i += 2) P.push([pts[i] * w, pts[i + 1] * h]);
    if (P.length === 1) P.push(P[0]);
    for (let i = 0; i + 1 < P.length; i++) {
      const [ax, ay] = P[i], [bx, by] = P[i + 1];
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + r));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + r));
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
        const ex = ax + t * dx - px, ey = ay + t * dy - py;
        if (ex * ex + ey * ey <= r * r) map[y * w + x] = v;
      }
    }
  }
}
/** Hard labels on a w × h grid: 1 subject, -1 background, 0 free. hard.edge marks the pixels that are background only
 *  because they lie on the image border (the cut may release them when the subject runs off the edge). */
function hardSeeds(w, h, alpha, o) {
  const n = w * h, hard = new Int8Array(n), edge = new Uint8Array(n);
  hard.edge = edge;
  if (o.rect) {
    const x0 = Math.floor(o.rect[0] * w), y0 = Math.floor(o.rect[1] * h), x1 = Math.ceil(o.rect[2] * w), y1 = Math.ceil(o.rect[3] * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < x0 || x >= x1 || y < y0 || y >= y1) hard[y * w + x] = -1;
  } else if (o.border !== false) {
    const b = Math.max(1, Math.round(Math.min(w, h) * 0.006));
    hard.strip = b;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < b || y < b || x >= w - b || y >= h - b) { hard[y * w + x] = -1; edge[y * w + x] = 1; }
  }
  if (alpha) for (let i = 0; i < n; i++) if (alpha[i] < 16) { hard[i] = -1; edge[i] = 0; }
  paintStrokes(hard, w, h, o.strokes || [], (st) => (st.keep ? 0 : -1));
  paintStrokes(hard, w, h, o.strokes || [], (st) => (st.keep ? 1 : 0));
  for (let i = 0; i < n; i++) if (hard[i] !== -1) edge[i] = 0;
  paintStrokes(edge, w, h, o.strokes || [], () => 0);
  return hard;
}
/** Drop small subject islands (unless a Keep stroke touches them) and fill small background holes. */
function tidy(lab, hard, w, h) {
  const n = w * h, comp = new Int32Array(n).fill(-1), stack = new Int32Array(n);
  const sizes = [], keeps = [], edges = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (comp[s0] >= 0) continue;
    const want = lab[s0], id = sizes.length;
    let sp = 0, size = 0, keep = false, edge = false;
    comp[s0] = id; stack[sp++] = s0;
    while (sp) {
      const p = stack[--sp];
      size++;
      if (hard[p] === 1) keep = true;
      if (hard[p] === -1) edge = true;
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      if (x > 0 && comp[p - 1] < 0 && lab[p - 1] === want) { comp[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && comp[p + 1] < 0 && lab[p + 1] === want) { comp[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && comp[p - w] < 0 && lab[p - w] === want) { comp[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && comp[p + w] < 0 && lab[p + w] === want) { comp[p + w] = id; stack[sp++] = p + w; }
    }
    sizes.push(want ? size : -size); keeps.push(keep); edges.push(edge);
  }
  let big = 0;
  for (const s of sizes) if (s > big) big = s;
  const flip = new Uint8Array(sizes.length);
  for (let c = 0; c < sizes.length; c++) {
    const s = sizes[c];
    if (s > 0 && s < big * 0.12 && !keeps[c]) flip[c] = 1; // a stray island of "subject"
    else if (s < 0 && -s < n * 0.0015 && !edges[c]) flip[c] = 1; // a pin hole in the subject
  }
  for (let p = 0; p < n; p++) if (flip[comp[p]]) lab[p] = lab[p] ? 0 : 1;
}

/** Border stretches that may be the subject running off the edge: long runs inside one side of the border whose colour
 *  is much more common in the middle of the picture than on the rest of the border. They stay background seeds but do not teach the
 *  background colour model (a portrait's chest at the bottom edge would otherwise make the subject's colours
 *  "background"); the release pass at the end lets the cut reach the edge there. Returns a mask of them. */
function subjectEdges(rgb, w, h, hard) {
  const odd = new Uint8Array(w * h);
  const b = hard.strip || 0;
  if (!b || w < 16 || h < 16) return odd;
  const bin = (i) => ((rgb[i * 3] >> 5) << 6) | ((rgb[i * 3 + 1] >> 5) << 3) | (rgb[i * 3 + 2] >> 5);
  const Hc = new Float64Array(512), Hb = new Float64Array(512);
  let nc = 0, nb = 0;
  const cx = w / 2, cy = h / 2, rx = w * 0.3, ry = h * 0.3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (hard.edge[i]) { Hb[bin(i)]++; nb++; }
    else if (!hard[i] && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) { Hc[bin(i)]++; nc++; }
  }
  if (!nc || !nb) return odd;
  // The outer ring, in order around the picture, with the pixels of the strip behind each ring pixel.
  const ring = [];
  for (let x = 0; x < w; x++) ring.push([x, 0, 0, 1]);
  for (let y = 1; y < h; y++) ring.push([w - 1, y, -1, 0]);
  for (let x = w - 2; x >= 0; x--) ring.push([x, h - 1, 0, -1]);
  for (let y = h - 2; y > 0; y--) ring.push([0, y, 1, 0]);
  const L = ring.length, like = new Uint8Array(L);
  for (let k = 0; k < L; k++) {
    const [x, y, dx, dy] = ring[k];
    let yes = 0, all = 0;
    for (let d = 0; d < b; d++) {
      const i = (y + dy * d) * w + (x + dx * d);
      if (!hard.edge[i]) continue;
      all++;
      const c = Hc[bin(i)] / nc, e = Hb[bin(i)] / nb;
      if (c > 0.01 && c > e * 2.5) yes++;
    }
    like[k] = all && yes * 2 >= all ? 1 : 0;
  }
  // Runs of "like" (gaps of a few pixels are bridged), at least 3 % of the way round.
  const minRun = Math.max(6, Math.round(L * 0.03)), gap = 3;
  let start = -1;
  for (let k0 = 0; k0 < L; k0++) if (!like[k0]) { start = k0; break; }
  if (start < 0) return odd; // the whole border looks like the middle: no way to tell
  // A run that wraps round a corner is more likely a band of background crossing the picture than a subject cut by
  // one edge, so only runs inside one side count.
  const corners = [0, w - 1, w - 1 + h - 1, 2 * (w - 1) + h - 1];
  const free = (from, len) => {
    for (const c of corners) if ((c - from + L) % L < len) return;
    for (let t = 0; t < len; t++) {
      const [x, y, dx, dy] = ring[(from + t) % L];
      for (let d = 0; d < b; d++) { const i = (y + dy * d) * w + (x + dx * d); if (hard.edge[i]) odd[i] = 1; }
    }
  };
  let runStart = -1, lastYes = -1;
  for (let t = 1; t <= L; t++) {
    const k = (start + t) % L;
    if (like[k]) { if (runStart < 0) runStart = t; lastYes = t; }
    else if (runStart >= 0 && t - lastYes > gap) {
      if (lastYes - runStart + 1 >= minRun) free((start + runStart) % L, lastYes - runStart + 1);
      runStart = -1;
    }
  }
  if (runStart >= 0 && lastYes - runStart + 1 >= minRun) free((start + runStart) % L, lastYes - runStart + 1);
  return odd;
}

/** The graph cut on the working copy: rgb (Float32 0..255), hard seeds. Returns labels (1 = subject). */
function grabcut(rgb, w, h, hard, onStep) {
  const n = w * h;
  // Neighbour masks and n-link weights (contrast-sensitive Potts, as in GrabCut: γ = 50, β from the mean contrast).
  const nbm = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = 0; k < 8; k++) { const xx = x + DX8[k], yy = y + DY8[k]; if (xx >= 0 && yy >= 0 && xx < w && yy < h) m |= 1 << k; }
    nbm[y * w + x] = m;
  }
  const d2 = (p, q) => { const a = rgb[p * 3] - rgb[q * 3], b = rgb[p * 3 + 1] - rgb[q * 3 + 1], c = rgb[p * 3 + 2] - rgb[q * 3 + 2]; return a * a + b * b + c * c; };
  let sum = 0, cnt = 0;
  for (let p = 0; p < n; p++) for (const k of [0, 2, 4, 6]) if (nbm[p] & (1 << k)) { sum += d2(p, p + DX8[k] + DY8[k] * w); cnt++; }
  const beta = sum > 0 ? cnt / (2 * sum) : 0;
  const GAMMA = 50;
  const nw = new Float32Array(n * 8);
  for (let p = 0; p < n; p++) for (const k of [0, 2, 4, 6]) {
    if (!(nbm[p] & (1 << k))) continue;
    const q = p + DX8[k] + DY8[k] * w;
    const v = (GAMMA / (k >= 4 ? Math.SQRT2 : 1)) * Math.exp(-beta * d2(p, q));
    nw[p * 8 + k] = v; nw[q * 8 + (k ^ 1)] = v;
  }
  const odd = subjectEdges(rgb, w, h, hard);
  // Initial colour models: the background from its hard seeds (the border or the outside of the box); the subject from
  // the hard Keep seeds and the free pixels of the central region that the background model explains least.
  const fg = gmmNew(GMM_FG), bg = gmmNew(GMM_BG);
  const useB = new Uint8Array(n), useF = new Uint8Array(n);
  let nb = 0;
  for (let i = 0; i < n; i++) if (hard[i] === -1 && !odd[i]) { useB[i] = 1; nb++; }
  if (!nb) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x === 0 || y === 0 || x === w - 1 || y === h - 1) useB[y * w + x] = 1;
  gmmInit(bg, rgb, useB, n);
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hard[y * w + x] !== -1) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.max(1, (x1 - x0) * 0.36), ry = Math.max(1, (y1 - y0) * 0.36);
  const cand = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (hard[i] === 1) useF[i] = 1;
    else if (!hard[i] && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) cand.push(i);
  }
  if (cand.length) {
    const cost = new Float32Array(cand.length);
    for (let j = 0; j < cand.length; j++) { const i = cand[j]; cost[j] = gmmCost(bg, rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]); }
    const sorted = Float32Array.from(cost).sort();
    const thr = sorted[Math.floor(sorted.length * 0.4)];
    for (let j = 0; j < cand.length; j++) if (cost[j] >= thr) useF[cand[j]] = 1;
  } else for (let i = 0; i < n; i++) if (!hard[i]) useF[i] = 1;
  gmmInit(fg, rgb, useF, n);

  const lab = new Uint8Array(n);
  const tr = new Float64Array(n), cap = new Float64Array(n * 8);
  const ITER = 5, MORE = 2;
  const run = (from, to, learn) => {
    for (let it = from; it < to; it++) {
      if (learn || it > from) { gmmLearn(fg, rgb, lab, 1, n); gmmLearn(bg, rgb, lab, 0, n); }
      for (let i = 0; i < n; i++) {
        if (hard[i] === 1) tr[i] = HARD;
        else if (hard[i] === -1) tr[i] = -HARD;
        else { const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2]; tr[i] = gmmCost(bg, r, g, b) - gmmCost(fg, r, g, b); }
      }
      cap.set(nw);
      const tree = maxflow(w, h, tr, cap, nbm);
      let changed = 0;
      for (let i = 0; i < n; i++) { const v = tree[i] === 1 ? 1 : 0; if (v !== lab[i]) changed++; lab[i] = v; }
      tidy(lab, hard, w, h);
      if (onStep) onStep(it + 1, ITER + MORE);
      if (it > from && changed < n * 0.0005) break;
    }
  };
  run(0, ITER, false);
  // A subject that runs off the edge (a portrait cut at the chest): where the cut reaches one of those border stretches
  // and it looks like the subject, free those border pixels and cut again, so the subject keeps its edge.
  const b = hard.strip || 0;
  if (b) {
    let freed = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!hard.edge[i] || !odd[i]) continue;
      const j = Math.min(h - 1 - b, Math.max(b, y)) * w + Math.min(w - 1 - b, Math.max(b, x));
      if (!lab[j]) continue;
      const r = rgb[i * 3], g = rgb[i * 3 + 1], bb = rgb[i * 3 + 2];
      if (gmmCost(bg, r, g, bb) - gmmCost(fg, r, g, bb) > 0) { hard[i] = 0; freed++; }
    }
    if (freed) { for (let i = 0; i < n; i++) if (!hard[i] && hard.edge[i]) lab[i] = 1; run(ITER, ITER + MORE, true); }
  }
  if (onStep) onStep(1, 1);
  return lab;
}

/** Box mean over a (2r+1)² window (clamped at the edges) of a w × h Float32 plane, into out (tmp: scratch). */
function boxMean(src, out, tmp, w, h, r) {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let acc = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) acc += src[o + x];
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
      tmp[o + x] = acc / (hi - lo + 1);
      if (x + r + 1 < w) acc += src[o + x + r + 1];
      if (x - r >= 0) acc -= src[o + x - r];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) acc += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
      out[y * w + x] = acc / (hi - lo + 1);
      if (y + r + 1 < h) acc += tmp[(y + r + 1) * w + x];
      if (y - r >= 0) acc -= tmp[(y - r) * w + x];
    }
  }
}
/** Colour guided filter (He, Sun and Tang): filters p (Float32, in place) with the RGBA u8 image as the guide. */
function guidedFilter(src, p, w, h, r, eps) {
  const n = w * h, F = () => new Float32Array(n), tmp = F(), t = F();
  const ch = (c) => { for (let i = 0; i < n; i++) t[i] = src[i * 4 + c] / 255; return t; };
  const mI = [F(), F(), F()], mp = F(), mIp = [F(), F(), F()], mII = [F(), F(), F(), F(), F(), F()];
  boxMean(p, mp, tmp, w, h, r);
  for (let c = 0; c < 3; c++) { boxMean(ch(c), mI[c], tmp, w, h, r); }
  for (let c = 0; c < 3; c++) { for (let i = 0; i < n; i++) t[i] = (src[i * 4 + c] / 255) * p[i]; boxMean(t, mIp[c], tmp, w, h, r); }
  const pairs = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]];
  pairs.forEach(([a, b], j) => { for (let i = 0; i < n; i++) t[i] = (src[i * 4 + a] / 255) * (src[i * 4 + b] / 255); boxMean(t, mII[j], tmp, w, h, r); });
  // a = (Σ + εU)⁻¹ cov(I, p), b = mean(p) − a · mean(I); stored over mIp (a) and mp (b).
  for (let i = 0; i < n; i++) {
    const m0 = mI[0][i], m1 = mI[1][i], m2 = mI[2][i], pm = mp[i];
    const c0 = mIp[0][i] - m0 * pm, c1 = mIp[1][i] - m1 * pm, c2 = mIp[2][i] - m2 * pm;
    const s00 = mII[0][i] - m0 * m0 + eps, s01 = mII[1][i] - m0 * m1, s02 = mII[2][i] - m0 * m2;
    const s11 = mII[3][i] - m1 * m1 + eps, s12 = mII[4][i] - m1 * m2, s22 = mII[5][i] - m2 * m2 + eps;
    const A = s11 * s22 - s12 * s12, B = s02 * s12 - s01 * s22, C = s01 * s12 - s02 * s11;
    const det = s00 * A + s01 * B + s02 * C || 1e-12;
    const a0 = (A * c0 + B * c1 + C * c2) / det;
    const a1 = (B * c0 + (s00 * s22 - s02 * s02) * c1 + (s02 * s01 - s00 * s12) * c2) / det;
    const a2 = (C * c0 + (s02 * s01 - s00 * s12) * c1 + (s00 * s11 - s01 * s01) * c2) / det;
    mIp[0][i] = a0; mIp[1][i] = a1; mIp[2][i] = a2;
    mp[i] = pm - a0 * m0 - a1 * m1 - a2 * m2;
  }
  for (let c = 0; c < 3; c++) { boxMean(mIp[c], mI[c], tmp, w, h, r); }
  boxMean(mp, t, tmp, w, h, r);
  for (let i = 0; i < n; i++) p[i] = mI[0][i] * (src[i * 4] / 255) + mI[1][i] * (src[i * 4 + 1] / 255) + mI[2][i] * (src[i * 4 + 2] / 255) + t[i];
}

/** Remove the background of an RGBA image. Returns { alpha: Uint8 background-ness per pixel (255 = remove), mode, fg }. */
function cutout(src, w, h, o, progress) {
  const n = w * h;
  const strokes = Array.isArray(o.strokes) ? o.strokes : [];
  // Fast path: a plain backdrop (most of the border within the tolerance of its median colour) is a colour range.
  if (!o.rect && !strokes.length && o.plain !== false) {
    const edge = [];
    for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
    for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
    const med = (c) => { const a = edge.map((i) => src[i * 4 + c]).sort((p, q) => p - q); return a[a.length >> 1] || 0; };
    const ref = [med(0), med(1), med(2), med(3)];
    let like = 0;
    for (const i of edge) if (Math.abs(src[i * 4] - ref[0]) <= o.tol && Math.abs(src[i * 4 + 1] - ref[1]) <= o.tol && Math.abs(src[i * 4 + 2] - ref[2]) <= o.tol && Math.abs(src[i * 4 + 3] - ref[3]) <= o.tol) like++;
    if (like >= edge.length * 0.9) {
      const { out, count } = flood(src, w, h, "border", 0, 0, o.tol, true);
      if (count > n * 0.005 && count < n * 0.97) {
        const alpha = new Uint8Array(n);
        for (let i = 0; i < n; i++) alpha[i] = out[i * 4 + 3];
        return { alpha, mode: "plain", fg: 1 - count / n };
      }
    }
  }
  progress(0.05);
  // The working copy.
  const s = Math.min(1, Math.sqrt(CUT_WORK_AREA / n));
  const ww = Math.max(8, Math.round(w * s)), wh = Math.max(8, Math.round(h * s));
  const { rgb, a } = downsample(src, w, h, ww, wh);
  const hard = hardSeeds(ww, wh, a, { rect: o.rect, strokes });
  progress(0.1);
  const lab = grabcut(rgb, ww, wh, hard, (i, of) => progress(0.1 + (0.75 * i) / of));
  let fgN = 0;
  for (let i = 0; i < lab.length; i++) fgN += lab[i];
  // Up to the refine size (bilinear), then the guided filter snaps the edge to the photo and softens it.
  const p = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(wh - 1, ((y + 0.5) * wh) / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(wh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(ww - 1, ((x + 0.5) * ww) / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(ww - 1, x0 + 1), tx = fx - x0;
      const top = lab[y0 * ww + x0] * (1 - tx) + lab[y0 * ww + x1] * tx, bot = lab[y1 * ww + x0] * (1 - tx) + lab[y1 * ww + x1] * tx;
      p[y * w + x] = top * (1 - ty) + bot * ty;
    }
  }
  progress(0.88);
  const k = w / ww;
  guidedFilter(src, p, w, h, Math.max(2, Math.round(1.5 * k)), 4e-3);
  // Seeds hold at full size too (the border only matters on the working copy).
  const fine = o.rect || strokes.length ? hardSeeds(w, h, null, { rect: o.rect, strokes, border: false }) : new Int8Array(n);
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let v = (p[i] - 0.5) * 2.2 + 0.5; // keep a short, soft ramp across the edge
    if (src[i * 4 + 3] < 16 || fine[i] === -1) v = 0;
    else if (fine[i] === 1) v = 1;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    alpha[i] = Math.round((1 - v) * 255);
  }
  progress(1);
  return { alpha, mode: "cut", fg: fgN / lab.length };
}

self.onmessage = (e) => {
  const { id, w, h, data, P, lut } = e.data;
  if (e.data.type === "cut") {
    try {
      const r = cutout(new Uint8ClampedArray(data), w, h, e.data, (f) => self.postMessage({ id, progress: f }));
      self.postMessage({ id, alpha: r.alpha.buffer, mode: r.mode, fg: r.fg }, [r.alpha.buffer]);
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message || err) });
    }
    return;
  }
  if (e.data.type === "flood") {
    try {
      const m = e.data;
      const { out, count } = flood(new Uint8ClampedArray(data), w, h, m.mode, m.px, m.py, m.tol, m.contiguous);
      self.postMessage({ id, data: out.buffer, count }, [out.buffer]);
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message || err) });
    }
    return;
  }
  try {
    const out = processPixels(new Uint8ClampedArray(data), w, h, P, lut ? new Uint8Array(lut) : null);
    self.postMessage({ id, data: out.buffer }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
