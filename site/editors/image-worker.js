/* Oxibench image editor · CPU pixel pipeline (used when WebGL 2 is missing or an image is
 * larger than the GPU's texture limit). The maths mirrors the WebGL shader in image.js:
 * keep the two in step. Messages: { id, w, h, data: ArrayBuffer (RGBA8), P, lut } → { id, data }. */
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

self.onmessage = (e) => {
  const { id, w, h, data, P, lut } = e.data;
  try {
    const out = processPixels(new Uint8ClampedArray(data), w, h, P, lut ? new Uint8Array(lut) : null);
    self.postMessage({ id, data: out.buffer }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
