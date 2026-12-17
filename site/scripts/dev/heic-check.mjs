#!/usr/bin/env node
// HEIC photos decoded in the browser (site/editors/heic-decode.js), checked against the PNG they came from.
// Fixtures are made with macOS `sips` (Apple's own HEIC encoder, the same tiling as an iPhone): a 4032 × 3024
// photo stored as an 8 × 6 grid of 512 px tiles, and a small single-tile image of colour bars (flat colours: a wrong YUV matrix or range shows at once). Orientation (irot, imir) and
// crop (clap) are checked by applying them to the decoded tiles and comparing with the PNG turned on a canvas.
//   node site/scripts/dev/heic-check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { siteDir, startServer, launchChrome } from './perf-lib.mjs';

const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-heic-'));
const run = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: fx, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`); };
if (spawnSync('sips', ['--help']).status !== 0 || spawnSync('ffmpeg', ['-version']).status !== 0) { console.log('needs macOS sips and ffmpeg. NOT run.'); process.exit(2); }
run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=4032x3024', '-frames:v', '1', 'big.png']);
run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'smptehdbars=size=320x240', '-frames:v', '1', 'small.png']);
run('sips', ['-s', 'format', 'heic', 'big.png', '--out', 'big.heic']);
run('sips', ['-s', 'format', 'heic', 'small.png', '--out', 'small.heic']);
// Apple's own decode of each HEIC is the reference: a dense test pattern through 4:2:0 HEVC sits near 25 dB
// against its source PNG whoever decodes it (Apple's decoder too), so matching Apple's output is the check.
run('sips', ['-s', 'format', 'png', 'big.heic', '--out', 'big-apple.png']);
run('sips', ['-s', 'format', 'png', 'small.heic', '--out', 'small-apple.png']);

let failed = 0;
const ok = (cond, msg, extra) => { if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${extra !== undefined && !cond ? ` ${JSON.stringify(extra)}` : ''}`); };

const srv = await startServer(siteDir);
const browser = await launchChrome();
try {
  const page = await browser.newPage({ metrics: false });
  await page.goto(srv.url + 'index.html?mode=simple');
  await page.ev(`new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'editors/heic-decode.js'; s.onload = res; s.onerror = rej; document.head.append(s); })`);
  const put = async (name) => {
    const b = fs.readFileSync(path.join(fx, name));
    await page.ev(`window.__fx = window.__fx || {}; window.__fx[${JSON.stringify(name)}] = []; true`);
    for (let i = 0; i < b.length; i += 4e6) await page.ev(`window.__fx[${JSON.stringify(name)}].push(Uint8Array.from(atob(${JSON.stringify(b.subarray(i, i + 4e6).toString('base64'))}), (c) => c.charCodeAt(0))); true`);
  };
  for (const n of ['big-apple.png', 'big.heic', 'small-apple.png', 'small.heic']) await put(n);
  // PSNR of two same-size canvases, on RGB.
  await page.ev(`window.__psnr = (a, b) => {
    if (a.width !== b.width || a.height !== b.height) return -1;
    const x = a.getContext('2d').getImageData(0, 0, a.width, a.height).data, y = b.getContext('2d').getImageData(0, 0, b.width, b.height).data;
    let se = 0, n = 0;
    for (let i = 0; i < x.length; i += 4) for (let c = 0; c < 3; c++) { const d = x[i + c] - y[i + c]; se += d * d; n++; }
    return se ? 10 * Math.log10(255 * 255 / (se / n)) : 99;
  };
  // Colour check that ignores chroma-upsampling filters (decoders differ there on a dense pattern): both
  // pictures averaged down 8×, then PSNR. A wrong matrix or range shows here; a different filter does not.
  window.__psnr8 = (a, b) => {
    const small = (c) => { const o = new OffscreenCanvas(Math.max(1, c.width >> 3), Math.max(1, c.height >> 3)); const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, o.width, o.height); return o; };
    return a.width === b.width && a.height === b.height ? __psnr(small(a), small(b)) : -1;
  };
  // Largest channel difference where the reference is flat (a 5 × 5 patch of one colour), sampled every
  // 8 px: colour accuracy on the bars without the edges, where chroma filters differ.
  window.__flat = (a, b) => {
    if (a.width !== b.width || a.height !== b.height) return 999;
    const x = a.getContext('2d').getImageData(0, 0, a.width, a.height).data, y = b.getContext('2d').getImageData(0, 0, b.width, b.height).data;
    const W = a.width; let worst = 0, n = 0;
    for (let py = 2; py < a.height - 2; py += 8) for (let px = 2; px < W - 2; px += 8) {
      const o = (py * W + px) * 4; let flat = true;
      for (let dy = -2; dy <= 2 && flat; dy++) for (let dx = -2; dx <= 2 && flat; dx++) { const q = ((py + dy) * W + px + dx) * 4; for (let c = 0; c < 3; c++) if (y[q + c] !== y[o + c]) flat = false; }
      if (!flat) continue;
      n++;
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(x[o + c] - y[o + c]));
    }
    return n > 20 ? worst : 999;
  };
  window.__png = async (name, turn) => {
    const bmp = await createImageBitmap(new Blob(window.__fx[name], { type: 'image/png' }));
    const W = turn % 2 ? bmp.height : bmp.width, H = turn % 2 ? bmp.width : bmp.height;
    const c = new OffscreenCanvas(W, H); const g = c.getContext('2d');
    g.translate(W / 2, H / 2); g.rotate(-turn * Math.PI / 2); g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    return c;
  };
  window.__file = (name) => new File(window.__fx[name], name, { type: 'image/heic' }); true`);

  const r1 = await page.ev(`(async () => { const t0 = performance.now(); const p = []; const r = await OXI_HEIC.decode(__file('big.heic'), { onProgress: (d, n) => p.push(d + '/' + n) });
    return { w: r.width, h: r.height, via: r.via, psnr: __psnr(r.canvas, await __png('big-apple.png', 0)), col: __psnr8(r.canvas, await __png('big-apple.png', 0)), ms: Math.round(performance.now() - t0), last: p[p.length - 1] }; })()`);
  ok(r1.w === 4032 && r1.h === 3024 && r1.psnr > 33 && r1.col > 40, `48-tile 4032 × 3024 photo decodes (${r1.via}, ${r1.ms} ms; against Apple's decode ${r1.psnr.toFixed(1)} dB, colour ${r1.col.toFixed(1)} dB)`, r1);
  ok(r1.via !== 'webcodecs' || r1.last === '48/48', 'progress reported per tile', r1.last);

  const r2 = await page.ev(`(async () => { const r = await OXI_HEIC.decode(__file('small.heic')); return { w: r.width, h: r.height, diff: __flat(r.canvas, await __png('small-apple.png', 0)) }; })()`);
  ok(r2.w === 320 && r2.h === 240 && r2.diff <= 3, `single-tile 320 × 240 colour bars decode with the right colours (at most ${r2.diff} levels from Apple's decode)`, r2);

  // irot 1 = 90° anticlockwise; irot 3 = 90° clockwise (what a portrait iPhone photo carries).
  for (const turn of [1, 2, 3]) {
    const r = await page.ev(`(async () => { const b = new Uint8Array(await new Blob(__fx['small.heic']).arrayBuffer()); const info = OXI_HEIC.parse(b); info.rotate = ${turn};
      const c = OXI_HEIC._test.orient(await OXI_HEIC._test.decodeTiles(info), info); return { w: c.width, h: c.height, diff: __flat(c, await __png('small-apple.png', ${turn})) }; })()`);
    ok(r.diff <= 3, `irot ${turn} turns the picture ${turn * 90}° anticlockwise (${r.w} × ${r.h}, at most ${r.diff} levels off)`, r);
  }
  const rm = await page.ev(`(async () => { const b = new Uint8Array(await new Blob(__fx['small.heic']).arrayBuffer()); const info = OXI_HEIC.parse(b); info.mirror = 'h';
    const c = OXI_HEIC._test.orient(await OXI_HEIC._test.decodeTiles(info), info); const ref = await __png('small-apple.png', 0); const want = new OffscreenCanvas(ref.width, ref.height); const g = want.getContext('2d'); g.scale(-1, 1); g.drawImage(ref, -ref.width, 0);
    return { diff: __flat(c, want), plain: __flat(c, ref) }; })()`);
  ok(rm.diff <= 3 && rm.plain > 3, `imir flips left to right (at most ${rm.diff} levels off the flipped picture)`, rm);
  const rc = await page.ev(`(async () => { const b = new Uint8Array(await new Blob(__fx['small.heic']).arrayBuffer()); const info = OXI_HEIC.parse(b); info.crop = { x: 40, y: 20, w: 200, h: 100 };
    const c = OXI_HEIC._test.orient(await OXI_HEIC._test.decodeTiles(info), info); const ref = await __png('small-apple.png', 0); const want = new OffscreenCanvas(200, 100); want.getContext('2d').drawImage(ref, 40, 20, 200, 100, 0, 0, 200, 100);
    return { w: c.width, h: c.height, diff: __flat(c, want) }; })()`);
  ok(rc.w === 200 && rc.h === 100 && rc.diff <= 3, `clap crop keeps the right part (at most ${rc.diff} levels off)`, rc);

  // Hostile and wrong input: errors with codes, never a hang or a crash.
  const bad = await page.ev(`(async () => {
    const out = {};
    const tryIt = async (k, bytes) => { try { await OXI_HEIC.decode(new File([bytes], k)); out[k] = 'no error'; } catch (e) { out[k] = e.code || String(e); } };
    await tryIt('png', new Uint8Array(await new Blob(__fx['small-apple.png']).arrayBuffer()));
    const h = new Uint8Array(await new Blob(__fx['small.heic']).arrayBuffer());
    await tryIt('cut', h.slice(0, 600));
    const z = h.slice(); for (let i = 200; i < 260; i++) z[i] = 0xff; await tryIt('mangled', z);
    return out; })()`);
  ok(bad.png === 'E-HEIC-NOT-HEIC', 'a PNG is refused as not HEIC', bad);
  ok(/^E-HEIC-/.test(bad.cut) && /^E-HEIC-/.test(bad.mangled), 'a cut or mangled HEIC fails with an E-HEIC code', bad);
  ok(page.errors.length === 0, 'no console errors', page.errors);
} finally {
  await browser.close();
  srv.close();
  fs.rmSync(fx, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
