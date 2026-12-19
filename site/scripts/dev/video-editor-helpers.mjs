// Shared helpers for the video editor fix/touch checks (headless Chrome for Testing over CDP).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch } from './video-editor-cdp.mjs';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const FX = process.env.FX || path.join(os.homedir(), '.cache/oxi-editors-fx');
export const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8108}/`;

export function reporter() {
  const R = { passes: 0, fails: 0 };
  R.check = (ok, name, detail = '') => { if (ok) R.passes++; else R.fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); return ok; };
  return R;
}

/** Launch Chrome, open the app, mount the video editor in a fixed full-viewport container with a fake shell context. */
export async function open({ width = 1440, height = 900, mobile = false, shellCtx = false, extraArgs = [], beforeNavigate = null } = {}) {
  const b = await launch({ width, height, mobile, dark: true, extraArgs });
  if (beforeNavigate) await beforeNavigate(b);
  b.errors = [];
  b.logs.push = ((orig) => function (...a) { for (const x of a) b.errors.push(typeof x === 'string' ? x : JSON.stringify(x).slice(0, 300)); return orig.apply(this, a); })(b.logs.push);
  await b.send('Page.navigate', { url: BASE + '?mode=simple' }); await sleep(1800);
  await b.ev(`(async()=>{
    const m=document.createElement('div'); m.className='sx-editor-mount'; m.style.cssText='position:fixed;inset:0;z-index:9999;height:100dvh;background:var(--bg-canvas)'; document.body.append(m);
    window.__toasts=[]; window.__dl=[]; window.__closed=0; window.__accept=null;
    const ctx={file:null,onCleanup(){},download(blob,name){window.__dl.push({name,size:blob.size,type:blob.type})},toast(t,k){window.__toasts.push((k?k+': ':'')+t)},close(){window.__closed++}};
    ${shellCtx ? 'ctx.acceptFiles=(fn)=>{window.__accept=fn};' : ''}
    window.__ctx=ctx;
    const open=await window.OXI_LOAD_EDITOR('video'); window.__cleanup=open(m,ctx);
    for(let i=0;i<100&&!window.__oxiVideoApp;i++) await new Promise(r=>setTimeout(r,50));
    return !!window.__oxiVideoApp })()`);
  await sleep(600);
  const E = (expr) => b.ev(`(()=>{const app=window.__oxiVideoApp,V=OXI_VIDEO; return (${expr}) })()`);
  const EA = (expr) => b.ev(`(async()=>{const app=window.__oxiVideoApp,V=OXI_VIDEO; return (${expr}) })()`);
  const key = async (k, mods = 0, hold = 0) => {
    const code = k.length === 1 ? 'Key' + k.toUpperCase() : k;
    await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text: k.length === 1 && !mods ? k : undefined, modifiers: mods });
    if (hold) await sleep(hold);
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers: mods });
  };
  const keyDown = (k) => b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: 'Key' + k.toUpperCase(), text: k });
  const keyUp = (k) => b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: 'Key' + k.toUpperCase() });
  const pick = async (...files) => {
    const { root } = await b.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.ed-video input[type=file]' });
    await b.send('DOM.setFileInputFiles', { nodeId, files: files.map((f) => path.resolve(FX, f)) });
  };
  const waitFor = async (expr, ms = 15000, label = expr) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await E(expr)) return true; } catch { /* retry */ } await sleep(100); }
    throw new Error('timed out waiting for: ' + label);
  };
  return { ...b, E, EA, key, keyDown, keyUp, pick, waitFor };
}

export const ff = (args) => spawnSync('ffprobe', ['-v', 'error', ...args], { encoding: 'utf8' }).stdout.trim();
export const probeDur = (f) => Number(ff(['-show_entries', 'format=duration', '-of', 'csv=p=0', f]));

/** Decode a media file's audio to mono float32 PCM (via ffmpeg). */
export function pcm(file, { sr = 48000, from = 0, to = 0 } = {}) {
  const a = ['-v', 'error', ...(from ? ['-ss', String(from)] : []), ...(to ? ['-to', String(to)] : []), '-i', file, '-vn', '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'];
  const r = spawnSync('ffmpeg', a, { maxBuffer: 1 << 30 });
  const buf = r.stdout; return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
}
/** Frequency of the strongest FFT bin (Hann, zero padded x4, parabolic interpolation) in x[from..to). */
export function peakHz(x, sr, from = 0, to = x.length) {
  let N = 1; while (N < (to - from)) N <<= 1; N = Math.min(N, 1 << 17); const M = N * 4;
  const re = new Float64Array(M), im = new Float64Array(M);
  for (let i = 0; i < N && from + i < to; i++) re[i] = x[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  fft(re, im);
  let bi = 1, bv = 0;
  for (let k = 1; k < M / 2; k++) { const v = re[k] * re[k] + im[k] * im[k]; if (v > bv) { bv = v; bi = k; } }
  const mag = (k) => Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  const a = Math.log(mag(bi - 1) + 1e-12), bb = Math.log(mag(bi) + 1e-12), c = Math.log(mag(bi + 1) + 1e-12);
  const d = (0.5 * (a - c)) / (a - 2 * bb + c);
  return ((bi + (isFinite(d) ? d : 0)) * sr) / M;
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
export const maxStep = (x, a = 0, b = x.length) => { let m = 0; for (let i = a + 1; i < b; i++) { const d = Math.abs(x[i] - x[i - 1]); if (d > m) m = d; } return m; };
export const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
export async function saveExport(b, file) {
  const n = await b.ev(`(async()=>{const e=window.__oxiVideoApp.lastExport; const u=new Uint8Array(await e.blob.arrayBuffer()); window.__chunks=[]; for(let i=0;i<u.length;i+=1<<20){let s='';const c=u.subarray(i,i+(1<<20));for(let k=0;k<c.length;k++)s+=String.fromCharCode(c[k]);window.__chunks.push(btoa(s));} return window.__chunks.length})()`);
  const bufs = [];
  for (let i = 0; i < n; i++) bufs.push(Buffer.from(await b.ev(`window.__chunks[${i}]`), 'base64'));
  fs.writeFileSync(file, Buffer.concat(bufs));
  return file;
}
