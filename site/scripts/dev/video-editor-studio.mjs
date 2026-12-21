// The video editor's round-2 features (2026-12-21), each proven on the exported file (ffmpeg frame sampling)
// or on measured work, not on the UI alone:
//   perf      200+ clips: main-thread work per drag step (trim, move, box select) stays small, no long tasks
//   grade     curves and .cube LUTs: exported pixels follow the curve / table; hostile .cube files are refused
//   layout    split-screen layouts (2 side by side, 2 stacked, 3, 4): each cell of the export shows its clip
//   key       chroma key: colour picked from the preview, spill suppression keeps skin colour (no grey edge)
//   beats     cut to the beat centres transitions on the beat (measured on the exported crossfade)
//   titles    intro / outro title templates: several layers, placed at the playhead, visible in the export
//   ease      keyframe easing: overshoot, bounce and custom curves move the exported picture along the curve
//   meter     short-term loudness (3 s, BS.1770) in the level meter while playing
//   cache     preview copies kept in the browser (OPFS), reused on the next visit, size cap, Clear
//   queue     export queue: several presets in one go, each file checked with ffprobe
//   stab      stabilisation: a shaken clip exports steady (motion measured frame to frame)
//   node site/scripts/dev/video-editor-studio.mjs [--only perf,grade]     (server on PORT, default 8390)
// Fixtures are made with ffmpeg in a throwaway folder. Exit code 1 if a check fails.
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { open, sleep, reporter, saveExport } from './video-editor-helpers.mjs';
import { scratchDir } from './editors-fixtures.mjs';

process.env.BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8390}/`;
const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',')) : null;
const run = (name) => !only || only.has(name);
const fx = scratchDir('video-studio-fx');
const R = reporter(); const { check } = R;
const near = (a, b, t) => Math.abs(a - b) <= t;
const T0 = Date.now();

/* ---------------- fixtures */
const ffm = (args, out) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, path.join(fx, out)], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`fixture ${out}: ${r.stderr}`); return path.join(fx, out); };
const sine = (f, d) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=48000`];
const C709 = ['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const lazy = {};
const F = new Proxy({}, { get: (_, k) => (lazy[k] ??= MAKE[k]()) });
const MAKE = {
  red: () => ffm(['-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=4:r=30', ...sine(440, 4), ...C709, '-c:v', 'libx264', '-g', '30', '-c:a', 'aac', '-shortest'], 'red.mp4'),
  blue: () => ffm(['-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=4:r=30', ...sine(660, 4), ...C709, '-c:v', 'libx264', '-g', '30', '-c:a', 'aac', '-shortest'], 'blue.mp4'),
  green: () => ffm(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=320x180:d=4:r=30', ...C709, '-c:v', 'libx264', '-g', '30'], 'green.mp4'),
  yellow: () => ffm(['-f', 'lavfi', '-i', 'color=c=yellow:s=240x240:d=4:r=30', ...C709, '-c:v', 'libx264', '-g', '30'], 'yellow.mp4'),
  // A green screen (#2fb74a) with a skin patch, a green-spilled patch and a yellow patch, as a picture (exact colours).
  screen: () => ffm(['-f', 'lavfi', '-i', 'color=c=0x2fb84a:s=320x180', '-vf', 'format=rgb24,drawbox=x=120:y=40:w=80:h=100:color=0xd9a080:t=fill,drawbox=x=220:y=40:w=60:h=100:color=0x84ac65:t=fill,drawbox=x=30:y=40:w=60:h=100:color=0xf0d020:t=fill', '-frames:v', '1'], 'screen.png'),
  dot: () => ffm(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1'], 'dot.png'),
  // 1 kHz: 4 s at −30 dBFS, then 4 s at −15 dBFS (stereo).
  steps2: () => ffm(['-f', 'lavfi', '-i', "aevalsrc='if(lt(t,4),0.0316,0.178)*sin(2*PI*1000*t)|if(lt(t,4),0.0316,0.178)*sin(2*PI*1000*t)':s=48000:d=8", '-c:a', 'pcm_s16le'], 'loud.wav'),
  uhdA: () => ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=3840x2160:rate=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p'], 'uhd-a.mp4'),
  uhdB: () => ffm(['-f', 'lavfi', '-i', 'mandelbrot=size=3840x2160:rate=30', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p'], 'uhd-b.mp4'),
  // A still scene filmed by a shaking hand that also pans slowly right: 640×360, 4 s. The crop window never
  // leaves the 1280×720 still (x 2..158, y 17..73), or ffmpeg would clamp it and the movement would stop.
  shaky: () => {
    // Texture everywhere (soft noise blobs blended over a test card), as real scenes have.
    const still = ffm(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=1', '-f', 'lavfi', '-i', 'color=c=gray:s=200x112,noise=alls=100:allf=0', '-filter_complex', '[1]scale=1280:720:flags=bicubic[n];[0][n]blend=all_mode=average', '-frames:v', '1'], 'still.png');
    return ffm(['-framerate', '30', '-loop', '1', '-i', still, '-t', '4', '-r', '30', '-vf', "crop=1120:630:x='50+15*t+30*sin(13*t)+18*sin(29*t+1)':y='45+18*cos(11*t)+10*sin(23*t)',scale=640:360,format=yuv420p", ...C709.slice(2), '-c:v', 'libx264', '-crf', '18', '-g', '30'], 'shaky.mp4');
  },
  pic: () => ffm(['-f', 'lavfi', '-i', 'testsrc=size=320x240', '-frames:v', '1'], 'pic.png'),
  // Grey steps 0, 64, 128, 192, 255 across the frame (for curves and LUTs).
  steps: () => { const v = "if(lt(X,128),0,if(lt(X,256),64,if(lt(X,384),128,if(lt(X,512),192,255))))"; return ffm(['-f', 'lavfi', '-i', 'color=c=black:s=640x128:d=1', '-vf', `format=rgb24,geq=r='${v}':g='${v}':b='${v}'`, '-frames:v', '1'], 'steps.png'); },
  // Colour patches: red, green, blue, orange (for LUT channel checks).
  patches: () => ffm(['-f', 'lavfi', '-i', 'color=c=red:s=128x128', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=128x128', '-f', 'lavfi', '-i', 'color=c=blue:s=128x128', '-f', 'lavfi', '-i', 'color=c=0xff8000:s=128x128', '-filter_complex', 'hstack=inputs=4', '-frames:v', '1'], 'patches.png'),
};
const vinfo = (f) => {
  const j = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f], { encoding: 'utf8' }).stdout || '{}');
  const v = (j.streams || []).find((x) => x.codec_type === 'video');
  return { dur: Number(j.format && j.format.duration), w: v && v.width, h: v && v.height, size: Number(j.format && j.format.size) };
};
/** One frame of a file as RGB bytes at w×h. */
const frameRgb = (f, t, w, h) => spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 }).stdout;
/** Mean colour of the box [x0,x1)×[y0,y1) (fractions of the frame). */
function meanRgb(buf, w, h, x0, y0, x1, y1) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.floor(y0 * h); y < Math.ceil(y1 * h); y++) for (let x = Math.floor(x0 * w); x < Math.ceil(x1 * w); x++) { const i = (y * w + x) * 3; r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; n++; }
  return [r / n, g / n, b / n].map((v) => Math.round(v));
}
const sameRgb = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** Export through the dialog's own code path (app.exportWith) and save the file. */
async function exportNow(b, out, job = {}) {
  const ok = await b.EA(`(async()=>{ window.__dl=[]; const blob = await app.exportWith(${JSON.stringify({ format: 'mp4', res: 480, quality: 'high', range: 'all', aspect: 'project', limitMB: 0, preset: null, ...job })}); return Boolean(blob) })()`);
  if (!ok) throw new Error('export failed: ' + (await b.E(`document.querySelector('.ed-video-exstatus')?.textContent||''`)));
  const file = await saveExport(b, path.join(fx, out));
  await b.E(`document.querySelector('.ed-video-export')?.close()`);
  return file;
}
/** A .cube file from a function f(r, g, b) -> [r, g, b] (all 0..1), red fastest. */
function cube(name, size, f, head = '') {
  const rows = [];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) rows.push(f(r / (size - 1), g / (size - 1), b / (size - 1)).map((v) => v.toFixed(6)).join(' '));
  const file = path.join(fx, name);
  fs.writeFileSync(file, `# made by the test\nTITLE "${name.replace(/\.cube$/, '')}"\n${head}LUT_3D_SIZE ${size}\n${rows.join('\n')}\n`);
  return file;
}
const writeFx = (name, text) => { const f = path.join(fx, name); fs.writeFileSync(f, text); return f; };

async function withEditor(o, fn) {
  const b = await open(o);
  try { await fn(b); }
  catch (e) { check(false, `${o.label || 'section'}: threw`, String(e && e.message || e).slice(0, 300)); }
  finally {
    const errs = b.errors.filter((x) => /\[exception\]|\[error\]/.test(x));
    check(!errs.length, `${o.label || 'section'}: no page errors`, errs.slice(0, 3).join(' | ').slice(0, 400));
    await b.close();
  }
}
const EA2 = (b, js) => b.EA(js);
async function importAll(b, files, n = files.length) {
  await b.pick(...files);
  await b.waitFor(`app.project.media.length>=${n} && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready')`, 30000, 'media ready');
  await sleep(200);
}

/* ================================================================ perf */
if (run('perf')) await withEditor({ label: 'perf' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.red, F.pic, F.blue]);
  /** n main-track clips (video and pictures in turn), n/8 overlays on two tracks, n/24 music clips. */
  const fill = (n) => E(`(()=>{ const ms=app.project.media; app.edit(p=>{ p.clips=[]; if(!p.tracks.some(t=>t.id==='ov2')) p.tracks.splice(0,0,{id:'ov2',kind:'overlay',name:'Overlay 2',volume:1,muted:false,hidden:false});
    for(let i=0;i<${n};i++){ const m=ms[i%3]; p.clips.push(app.newClip({type:m.kind, media:m.id, track:'main', in:0, out:1.5, start:i*2})); }
    for(let i=0;i<Math.max(2,${n}/6.6|0);i++) p.clips.push(app.newClip({type:'image',media:ms[1].id,track:i%2?'ov1':'ov2',in:0,out:2,start:i*6,fit:'custom',scale:0.3}));
    for(let i=0;i<Math.max(1,${n}/20|0);i++) p.clips.push(app.newClip({type:'audio',media:ms[0].id,track:'au1',in:0,out:4,start:i*20})); }); app.select([]); return app.project.clips.length })()`);
  await b.send('Performance.enable', { timeMethod: 'threadTicks' });
  const metric = async () => Object.fromEntries((await b.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  /** Drag from the centre of `sel` by dx (40 steps): main-thread task time per step (script, style, layout, paint) and long tasks. */
  async function drag(sel, dx, dy = 0) {
    const r = await E(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'nearest',inline:'center'}); const q=e.getBoundingClientRect(); return {x:q.left+q.width/2,y:q.top+q.height/2}})()`);
    if (!r) return null;
    await sleep(300);
    await E(`(()=>{ window.__lt=[]; window.__po&&window.__po.disconnect(); window.__po=new PerformanceObserver(l=>{for(const e of l.getEntries()) window.__lt.push(e.duration)}); window.__po.observe({entryTypes:['longtask']}); })()`);
    const m0 = await metric();
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    const steps = 40;
    for (let i = 1; i <= steps; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + (dx * i) / steps, y: r.y + (dy * i) / steps, button: 'left', buttons: 1 }); await sleep(20); }
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x + dx, y: r.y + dy, button: 'left', clickCount: 1 });
    await sleep(400);
    const m1 = await metric();
    const lt = await E(`window.__lt`);
    return { perStep: Math.round(((m1.TaskDuration - m0.TaskDuration) * 1000 * 10) / steps) / 10, longTasks: lt.length, worst: Math.round(Math.max(0, ...lt)) };
  }
  /** The same three drags on a timeline of n clips: zoomed trim of a main clip, zoomed overlay move, fitted overlay drag. */
  async function measure(n) {
    await fill(n);
    await E(`(()=>{ app.pps=40; app.timeline.render(); })()`); await sleep(300);
    const trim = await drag('.ed-video-tl-row--main .ed-video-clip:nth-child(3) .ed-video-clip-h--r', 50);
    const move = await drag('.ed-video-tl-row--overlay[data-track="ov1"] .ed-video-clip:nth-child(1)', 120);
    await E(`app.timeline.fit()`); await sleep(400);
    const fit = await drag('.ed-video-tl-row--overlay[data-track="ov2"] .ed-video-clip:nth-child(1)', 80);
    const render = await E(`(()=>{ const t0=performance.now(); for(let i=0;i<20;i++) app.timeline.render(); return Math.round((performance.now()-t0)/20*10)/10 })()`);
    return { n: await E(`app.project.clips.length`), trim, move, fit, render };
  }
  // The same drags with 11 clips and with 240: the work per step may not grow much with the clip count.
  const small = await measure(8);
  const big = await measure(200);
  console.log('      ', JSON.stringify(small)); console.log('      ', JSON.stringify(big));
  check(big.n === 240, 'perf: 240 clips on the timeline', String(big.n));
  // Fitted, every clip of the big timeline is a few pixels wide, so the drag there trims instead of moving: judged
  // on its own (before this round: 70 ms per step and 38 long tasks).
  check(big.fit && big.fit.perStep < 30 && big.fit.longTasks === 0, 'perf: with all 240 clips on screen a drag costs under 30 ms per step and makes no long task', JSON.stringify(big.fit));
  for (const k of ['trim', 'move']) {
    const s0 = small[k], s1 = big[k];
    const name = { trim: 'trimming a main clip', move: 'moving an overlay' }[k];
    check(s0 && s1 && s1.perStep <= Math.max(2.2 * s0.perStep, s0.perStep + 8), `perf: ${name}: 240 clips cost at most about twice the work per step of 11 clips`, `${s0 && s0.perStep} → ${s1 && s1.perStep} ms`);
    check(s1 && s1.longTasks === 0, `perf: ${name} among 240 clips makes no long task (over 50 ms)`, JSON.stringify(s1));
  }
  check(big.render < 8, 'perf: re-rendering the timeline of 240 clips when nothing changed takes under 8 ms', `${big.render} ms`);
  const dur = await E(`V.clipDur(V.mainClips(app.project)[2])`);
  check(dur > 1.6, 'perf: the trim took effect', String(dur));
  // Every clip is still drawn where the project says (reused elements must not keep stale positions).
  const bad = await E(`(()=>{ let bad=0; for(const c of app.project.clips){ const el=document.querySelector('[data-clip="'+c.id+'"]'); if(!el){bad++;continue;} if(Math.abs(parseFloat(el.style.left)-c.start*app.pps)>0.5 || Math.abs(parseFloat(el.style.width)-Math.max(2,V.clipDur(c)*app.pps))>0.5) bad++; } return bad + Math.abs(document.querySelectorAll('.ed-video-clip').length-app.project.clips.length) })()`);
  check(bad === 0, 'perf: every clip element matches its clip after the drags', `${bad} wrong`);
  await E(`app.undo()`); await E(`app.undo()`); await sleep(200);
  const bad2 = await E(`(()=>{ let bad=0; for(const c of app.project.clips){ const el=document.querySelector('[data-clip="'+c.id+'"]'); if(!el || Math.abs(parseFloat(el.style.left)-c.start*app.pps)>0.5) bad++; } return bad + Math.abs(document.querySelectorAll('.ed-video-clip').length-app.project.clips.length) })()`);
  check(bad2 === 0, 'perf: after two undos the timeline shows the project again', `${bad2} wrong`);
  // Selecting rebuilds only the clips whose look changed.
  const kept = await E(`(()=>{ const els=[...document.querySelectorAll('.ed-video-clip')]; const id=app.project.clips[10].id; app.select([id]); const now=new Set(document.querySelectorAll('.ed-video-clip')); return els.filter(e=>now.has(e)).length })()`);
  check(kept >= 238, 'perf: selecting one clip keeps the other elements', `${kept} of 240 kept`);
});

/* ================================================================ grade */
if (run('grade')) await withEditor({ label: 'grade' }, async (b) => {
  const { E, EA } = b;
  await importAll(b, [F.steps]);
  await E(`(()=>{ app.edit(p=>{ p.settings.bg='#000000'; }); app.select([app.project.clips[0].id]); })()`);
  await sleep(300);
  // Picture placement at 480p (854×480): the 5:1 steps picture fits the width, centred.
  const W = 854, H = 480;
  const stepAt = (buf, i) => meanRgb(buf, W, H, (i + 0.3) / 5, 0.47, (i + 0.7) / 5, 0.53);
  const plain = frameRgb(await exportNow(b, 'steps-plain.mp4'), 0.5, W, H);
  const base = [0, 1, 2, 3, 4].map((i) => stepAt(plain, i)[1]);
  check(near(base[0], 0, 6) && near(base[2], 128, 6) && near(base[4], 255, 6), 'grade: without curves the steps export as 0 / 64 / 128 / 192 / 255', base.join());
  // Curves: one point pulls the middle grey up to 75 %.
  await E(`app.edit(p=>{ p.clips[0].curves={ m:[[0,0],[0.5,0.75],[1,1]] }; })`);
  const want = await E(`[0,64,128,192,255].map(v=>Math.round(V.curveTable([[0,0],[0.5,0.75],[1,1]])[v]*255))`);
  const curved = frameRgb(await exportNow(b, 'steps-curve.mp4'), 0.5, W, H);
  const got = [0, 1, 2, 3, 4].map((i) => stepAt(curved, i)[1]);
  check(got.every((v, i) => near(v, want[i] + (base[i] - [0, 64, 128, 192, 255][i]), 7)), 'grade: an exported picture follows the master curve at every step', `want ${want} got ${got}`);
  check(got[2] > base[2] + 50, 'grade: the middle grey is clearly lifted (128 → about 191)', `${base[2]} → ${got[2]}`);
  // A red-only curve leaves green and blue alone.
  await E(`app.edit(p=>{ p.clips[0].curves={ r:[[0,0],[0.5,0.9],[1,1]] }; })`);
  const red = frameRgb(await exportNow(b, 'steps-red.mp4'), 0.5, W, H);
  const mid = stepAt(red, 2);
  check(mid[0] > 200 && near(mid[1], base[2], 8) && near(mid[2], base[2], 8), 'grade: a red curve changes only red', JSON.stringify(mid));
  // The GPU path and the CPU fallback give the same pixels.
  const parity = await E(`(()=>{ const c={...V.CLIP_DEFAULTS, curves:{m:[[0,0],[0.3,0.5],[1,1]]}, look:'teal', temp:0.3};
    const cv=new OffscreenCanvas(64,8); const g=cv.getContext('2d'); for(let x=0;x<64;x++){ g.fillStyle='rgb('+(x*4)+','+(255-x*4)+','+((x*9)%256)+')'; g.fillRect(x,0,1,8); }
    const read=(r)=>{ const o=new OffscreenCanvas(64,8); const og=o.getContext('2d'); og.drawImage(r.img,0,0,64,8); return og.getImageData(0,0,64,8).data; };
    V.fxForceCpu(false); const a=read(V.applyFx(c,{img:cv,w:64,h:8},app.project)); V.fxForceCpu(true); const b2=read(V.applyFx(c,{img:cv,w:64,h:8},app.project)); V.fxForceCpu(false);
    let m=0; for(let i=0;i<a.length;i++) m=Math.max(m,Math.abs(a[i]-b2[i])); return { path: V.fxPath(), max: m } })()`);
  check(parity.max <= 4, 'grade: GPU and CPU curves agree within 4 levels', JSON.stringify(parity));
  // The curve editor: drag the middle of the line up, then the keyboard and a double-click.
  await E(`(()=>{ app.edit(p=>{ p.clips[0].curves=null; }); app.select([]); app.select([app.project.clips[0].id]); })()`);
  await sleep(300);
  await E(`(()=>{ for(const d of document.querySelectorAll('.ed-video-sec')) if(/Curves and LUT/.test(d.querySelector('summary').textContent)) { d.open=true; d.scrollIntoView(); } })()`);
  await sleep(300);
  const r = await E(`(()=>{ const q=document.querySelector('.ed-video-curve').getBoundingClientRect(); return {x:q.left,y:q.top,w:q.width,h:q.height} })()`);
  check(r.w > 150 && r.h > 100, 'grade: the curve editor is shown in the inspector', JSON.stringify(r));
  const px = (u, v) => ({ x: r.x + u * r.w, y: r.y + (1 - v) * r.h });
  let p0 = px(0.5, 0.5), p1 = px(0.5, 0.8);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p0, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x, y: p0.y + ((p1.y - p0.y) * i) / 8, button: 'left', buttons: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p1, button: 'left', clickCount: 1 });
  await sleep(200);
  let m = await E(`app.project.clips[0].curves && app.project.clips[0].curves.m`);
  check(m && m.length === 3 && near(m[1][0], 0.5, 0.02) && near(m[1][1], 0.8, 0.03), 'grade: dragging on the curve adds a point where the pointer goes', JSON.stringify(m));
  check(await E(`app.canUndo()`) && await E(`(()=>{ app.undo(); const x=app.project.clips[0].curves; app.redo(); return !x })()`), 'grade: the drag is one undo step');
  await sleep(200);
  // Undo re-draws the inspector: find the curve again, click the point to choose it, then nudge it with the keyboard.
  Object.assign(r, await E(`(()=>{ const cv=document.querySelector('.ed-video-curve'); cv.scrollIntoView({block:'center'}); const q=cv.getBoundingClientRect(); return {x:q.left,y:q.top,w:q.width,h:q.height} })()`));
  p1 = px(0.5, 0.8);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p1, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p1, button: 'left', clickCount: 1 });
  await b.key('ArrowUp'); await b.key('ArrowUp');
  m = await E(`app.project.clips[0].curves.m`);
  check(near(m[1][1], 0.82, 0.004), '↑ moves the chosen point up by 0.01'.replace(/^/, 'grade: '), JSON.stringify(m[1]));
  check(near(await E(`app.t`), 0, 1e-6), 'grade: arrow keys in the curve do not move the playhead');
  p1 = px(m[1][0], m[1][1]);
  await sleep(600);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p1, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p1, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p1, button: 'left', clickCount: 2 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p1, button: 'left', clickCount: 2 });
  await sleep(200);
  check(await E(`!app.project.clips[0].curves`), 'grade: double-clicking the point removes it (the curve is straight again)', JSON.stringify(await E(`app.project.clips[0].curves`)));
  check(await E(`app.project.clips.length`) === 1, 'grade: Delete and arrows in the curve never touch the clip');
  // Presets set a curve in one click.
  await E(`document.querySelector('[data-curve="contrast"]').click()`);
  check(await E(`V.hasCurves(app.project.clips[0].curves) && app.project.clips[0].curves.m.length===4`), 'grade: the “More contrast” preset sets an S curve');
  await E(`app.edit(p=>{ p.clips[0].curves=null; })`);

  // LUTs: a table that swaps red and blue, on colour patches.
  await importAll(b, [F.patches], 2);
  await E(`(()=>{ const m=app.project.media.find(x=>x.name==='patches.png'); app.edit(p=>{ p.clips=[]; }); app.addMediaClip(m,'main',null); app.select([app.project.clips[0].id]); })()`);
  await sleep(200);
  await b.pick(cube('swap.cube', 17, (r, g, bb) => [bb, g, r]));
  await b.waitFor(`(app.project.luts||[]).length===1 && app.project.clips[0].lut`, 10000, 'LUT imported');
  check(await E(`app.project.luts[0].name==='swap' && app.project.luts[0].size===17`), 'grade: the .cube file is read (title and size)', JSON.stringify(await E(`(app.project.luts||[]).map(x=>[x.name,x.size])`)));
  // 4:1 picture, full width at 480p: four patches across the middle.
  const patch = (buf, i) => meanRgb(buf, W, H, (i + 0.3) / 4, 0.46, (i + 0.7) / 4, 0.54);
  const lutBuf = frameRgb(await exportNow(b, 'patches-swap.mp4'), 0.5, W, H);
  const P = [0, 1, 2, 3].map((i) => patch(lutBuf, i));
  check(sameRgb(P[0], [0, 0, 255], 14) && sameRgb(P[1], [0, 255, 0], 14) && sameRgb(P[2], [255, 0, 0], 14) && sameRgb(P[3], [0, 128, 255], 16), 'grade: with the LUT, red exports blue, blue exports red, orange turns azure', JSON.stringify(P));
  await E(`app.edit(p=>{ p.clips[0].lut.mix=0.5; })`);
  const halfBuf = frameRgb(await exportNow(b, 'patches-half.mp4'), 0.5, W, H);
  const Q = [0, 3].map((i) => patch(halfBuf, i));
  check(sameRgb(Q[0], [128, 0, 128], 16) && sameRgb(Q[1], [128, 128, 128], 16), 'grade: LUT intensity 50 % mixes half way', JSON.stringify(Q));
  // A real-looking grade, checked against ffmpeg's own lut3d filter on a test pattern.
  const fancy = cube('fancy.cube', 33, (r, g, bb) => [Math.min(1, 0.05 + 0.9 * r ** 0.8 + 0.05 * g), Math.min(1, 0.85 * g + 0.1 * bb + 0.04), Math.max(0, Math.min(1, 1.1 * bb - 0.12 * r + 0.02))]);
  await importAll(b, [F.pic], 3);
  await E(`(()=>{ const m=app.project.media.find(x=>x.name==='pic.png'); app.edit(p=>{ p.clips=[]; }); app.addMediaClip(m,'main',null); app.select([app.project.clips[0].id]); })()`);
  await sleep(200);
  await b.pick(fancy);
  await b.waitFor(`(app.project.luts||[]).length===2 && app.project.clips[0].lut`, 10000, 'second LUT');
  const ours = frameRgb(await exportNow(b, 'pic-fancy.mp4'), 0.5, W, H);
  await E(`app.edit(p=>{ p.clips[0].lut=null; })`);
  const raw = frameRgb(await exportNow(b, 'pic-raw.mp4'), 0.5, W, H);
  // ffmpeg applies the same table to our un-graded export: the two must match.
  const refF = path.join(fx, 'pic-ref.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(fx, 'pic-raw.mp4'), '-vf', `lut3d=${fancy}:interp=trilinear`, '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', refF]);
  const ref = frameRgb(refF, 0.5, W, H);
  let diff = 0, n = 0, moved = 0;
  for (let gy = 0; gy < 6; gy++) for (let gx = 0; gx < 6; gx++) {
    const box = [0.22 + (gx * 0.56) / 6, 0.05 + (gy * 0.9) / 6, 0.22 + ((gx + 1) * 0.56) / 6, 0.05 + ((gy + 1) * 0.9) / 6];
    const a1 = meanRgb(ours, W, H, ...box), a2 = meanRgb(ref, W, H, ...box), a0 = meanRgb(raw, W, H, ...box);
    for (let k = 0; k < 3; k++) { diff += Math.abs(a1[k] - a2[k]); moved += Math.abs(a1[k] - a0[k]); n++; }
  }
  check(diff / n < 4, 'grade: a 33³ LUT matches ffmpeg lut3d on a test pattern (mean difference under 4 levels)', `mean ${(diff / n).toFixed(2)}, the grade itself moved colours by ${(moved / n).toFixed(1)}`);
  check(moved / n > 8, 'grade: … and the grade really changed the picture', (moved / n).toFixed(1));
  // The same table imported twice is kept once.
  await b.pick(fancy);
  await sleep(800);
  check(await E(`app.project.luts.length`) === 2, 'grade: importing the same LUT again does not add a copy');
  // Project files keep LUTs and curves; damaged LUT data in a project file is dropped.
  const rt = await E(`(()=>{ app.edit(p=>{ p.clips[0].lut={id:p.luts[1].id,mix:0.7}; p.clips[0].curves={g:[[0,0],[0.4,0.5],[1,1]]}; });
    const q=V.sanitizeProject(JSON.parse(JSON.stringify(app.project))); const c=q.clips[0];
    const bad=JSON.parse(JSON.stringify(app.project)); bad.luts[1].data=bad.luts[1].data.slice(0,-8); bad.luts.push({id:'x1',name:'evil',size:65,data:'AAAA'},{id:'x2',name:'n',size:2,data:12});
    bad.clips[0].curves={m:[[NaN,1],[0.5,'a'],[2,-5]], r:'no'}; const q2=V.sanitizeProject(bad);
    return { luts:q.luts.length, mix:c.lut&&c.lut.mix, curves:JSON.stringify(c.curves), badLuts:q2.luts.length, badLut:q2.clips[0].lut, badCurves:q2.clips[0].curves } })()`);
  check(rt.luts === 2 && near(rt.mix, 0.7, 1e-9) && /0\.4,0\.5/.test(rt.curves), 'grade: project files keep LUTs, intensity and curves', JSON.stringify(rt));
  check(rt.badLuts === 1 && rt.badLut === null, 'grade: a cut-short or wrong-size LUT in a project file is dropped, and the clip with it', JSON.stringify(rt));
  check(!rt.badCurves || JSON.stringify(rt.badCurves).length < 200, 'grade: nonsense curve points are cleaned', JSON.stringify(rt.badCurves));

  // Hostile .cube files: a plain message each, nothing added, no crash.
  const n0 = await E(`app.project.luts.length`);
  const hostile = {
    'big-size.cube': 'LUT_3D_SIZE 200\n0 0 0\n',
    'no-size.cube': '0 0 0\n1 1 1\n',
    'short.cube': 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(7),
    'long.cube': 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(9),
    'nan.cube': 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(7) + 'NaN 0 0\n',
    'inf.cube': 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(7) + '1e999 0 0\n',
    'two-cols.cube': 'LUT_3D_SIZE 2\n' + '0 0\n'.repeat(8),
    'binary.cube': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5, 0, 0, 0, 0x0d, 0x49, 0x48]).toString('latin1'),
    'domain.cube': 'DOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\nLUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(8),
    'frac-size.cube': 'LUT_3D_SIZE 2.5\n0 0 0\n',
    'late-key.cube': 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(4) + 'TITLE "x"\n' + '0 0 0\n'.repeat(4),
  };
  for (const [name, text] of Object.entries(hostile)) {
    await E(`window.__toasts=[]`);
    await b.pick(writeFx(name, text));
    await b.waitFor(`window.__toasts.length>0`, 5000, `message for ${name}`).catch(() => {});
    const t = await E(`window.__toasts.join(' | ')`);
    check(/err: .*(LUT|cube|number|size|rows|binary|DOMAIN|keyword)/i.test(t), `grade: hostile ${name} is refused with a message`, t.slice(0, 160));
  }
  // 17 MB: refused before reading.
  const huge = path.join(fx, 'huge.cube'); fs.writeFileSync(huge, Buffer.alloc(17 * 1024 * 1024, 0x30));
  await E(`window.__toasts=[]`);
  await b.pick(huge);
  await b.waitFor(`window.__toasts.length>0`, 5000, 'huge message').catch(() => {});
  check(/too large/.test(await E(`window.__toasts.join(' ')`)), 'grade: a 17 MB .cube is refused as too large');
  check(await E(`app.project.luts.length`) === n0, 'grade: no hostile file added a LUT', String(await E(`app.project.luts.length`)));
  // Domain and 1D tables.
  const dom = await E(`(()=>{ const rows=[]; for(let b=0;b<2;b++) for(let g=0;g<2;g++) for(let r=0;r<2;r++) rows.push([r,g,b].join(' '));
    const L=V.parseCube('DOMAIN_MIN 0 0 0\\nDOMAIN_MAX 2 2 2\\nLUT_3D_SIZE 2\\n'+rows.join('\\n')); const s=V.lutSample(L,1,1,1);
    const one=V.parseCube('LUT_1D_SIZE 3\\n0 0 0\\n0.8 0.5 0.2\\n1 1 1'); const s1=V.lutSample(one,0.5,0.5,0.5);
    return { dom:s.map(v=>+v.toFixed(2)), one:s1.map(v=>+v.toFixed(2)) } })()`);
  check(dom.dom.every((v) => near(v, 0.5, 0.03)), 'grade: DOMAIN_MAX 2 maps full white to the middle of the table', JSON.stringify(dom.dom));
  check(near(dom.one[0], 0.8, 0.03) && near(dom.one[1], 0.5, 0.03) && near(dom.one[2], 0.2, 0.03), 'grade: a 1D LUT is read as per-channel curves', JSON.stringify(dom.one));
});

/* ================================================================ key */
if (run('key')) await withEditor({ label: 'key' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.screen]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; p.settings.bg='#0000ff'; }); app.addMediaClip(app.project.media[0],'main',null); app.select([app.project.clips[0].id]); app.seek(1); })()`);
  await sleep(300);
  const id = await E(`app.project.clips[0].id`);
  // Switch the key on in the inspector, then pick the colour from the preview.
  await E(`(()=>{ for (const d of document.querySelectorAll('.ed-video-right details')) if (/Chroma key/.test(d.querySelector('summary')?.textContent||'')) d.open=true;
    const l=[...document.querySelectorAll('.ed-video-right label')].find(l=>/Remove a colour/.test(l.textContent)); l.querySelector('input').click(); })()`);
  await sleep(250);
  check(await E(`app.clip('${id}').key?.on===true && app.clip('${id}').key.color==='#00ff00'`), 'key: switching on starts with pure green');
  const pickBtn = `document.querySelector('.ed-video-pickbtn')`;
  check(await E(`Boolean(${pickBtn})`), 'key: “Pick from the picture” is in the inspector');
  await E(`${pickBtn}.click()`); await sleep(100);
  check(await E(`app.layout.stage.querySelector('.ed-video-frame').classList.contains('is-picking') && ${pickBtn}.getAttribute('aria-pressed')==='true'`), 'key: picking shows a crosshair and the button is pressed');
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(100);
  check(await E(`!app.keyPicking() && !app.layout.stage.querySelector('.ed-video-frame').classList.contains('is-picking') && app.clip('${id}').key.color==='#00ff00'`), 'key: Esc cancels the pick and changes nothing');
  const clickAt = async (fx, fy) => {
    const pt = await E(`(()=>{ const r=app.layout.stage.querySelector('.ed-video-frame').getBoundingClientRect(); return {x:r.left+r.width*${fx}, y:r.top+r.height*${fy}} })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pt, button: 'left', clickCount: 1 });
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pt, button: 'left', clickCount: 1 });
    await sleep(200);
  };
  await E(`${pickBtn}.click()`); await sleep(100);
  await clickAt(0.05, 0.5);
  const picked = await E(`app.clip('${id}').key.color`);
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  check(sameRgb(hexRgb(picked), [0x2f, 0xb7, 0x4a], 3), 'key: clicking the green in the preview picks its colour (not pure green)', picked);
  check(await E(`app.sel.size===1 && app.sel.has('${id}') && !app.keyPicking()`), 'key: the pick click does not deselect or start a drag');
  // Picking on the subject and outside the picture.
  await E(`${pickBtn}.click()`); await sleep(100);
  await clickAt(0.5, 0.5);
  check(sameRgb(hexRgb(await E(`app.clip('${id}').key.color`)), [0xd9, 0xa0, 0x80], 3), 'key: the colour under the pointer, whatever it is (skin patch)', await E(`app.clip('${id}').key.color`));
  await E(`app.undo()`);
  check(await E(`app.clip('${id}').key.color`) === picked, 'key: undo puts the previous colour back');
  await E(`(()=>{ app.edit(p=>{ const c=p.clips[0]; c.fit='custom'; c.scale=0.5; }); window.__toasts=[]; })()`); await sleep(150);
  await E(`${pickBtn}.click()`); await sleep(100);
  await clickAt(0.03, 0.05);
  check(/outside the clip/.test(await E(`window.__toasts.join(' ')`)) && (await E(`app.clip('${id}').key.color`)) === picked, 'key: a click outside the clip picks nothing and says so', await E(`window.__toasts.join(' ')`));
  await E(`app.edit(p=>{ const c=p.clips[0]; c.fit='fit'; c.scale=1; c.key.sim=0.2; c.key.smooth=0.08; c.key.spill=1; })`);
  // Export with full spill suppression, then with none.
  const W = 854, H = 480;
  const regions = { bg: [0.01, 0.05, 0.08, 0.18], skin: [0.42, 0.3, 0.58, 0.7], spill: [0.72, 0.3, 0.84, 0.7], yellow: [0.13, 0.3, 0.24, 0.7] };
  const measure = (f) => { const buf = frameRgb(f, 1, W, H); return Object.fromEntries(Object.entries(regions).map(([k, r]) => [k, meanRgb(buf, W, H, ...r)])); };
  const gpu = measure(await exportNow(b, 'key-gpu.mp4'));
  const Y = ([r, g, bb]) => 0.2126 * r + 0.7152 * g + 0.0722 * bb;
  check(sameRgb(gpu.bg, [0, 0, 255], 24), 'key: the picked green turns into the background in the export', JSON.stringify(gpu.bg));
  check(sameRgb(gpu.skin, [0xd9, 0xa0, 0x80], 10), 'key: skin keeps its colour (spill suppression does not grey it)', JSON.stringify(gpu.skin));
  check(sameRgb(gpu.yellow, [0xf0, 0xd0, 0x20], 12), 'key: yellow stays yellow', JSON.stringify(gpu.yellow));
  const sp = gpu.spill;
  check(sp[1] <= sp[0] + 6 && sp[0] - sp[2] > 18 && Math.abs(Y(sp) - Y([0x84, 0xac, 0x65])) < 8, 'key: a green-spilled patch loses the green cast, keeps its warmth and its brightness', JSON.stringify(sp));
  await E(`V.fxForceCpu(true)`);
  const cpu = measure(await exportNow(b, 'key-cpu.mp4'));
  await E(`V.fxForceCpu(false)`);
  check(sameRgb(cpu.spill, gpu.spill, 4) && sameRgb(cpu.skin, gpu.skin, 4) && sameRgb(cpu.bg, gpu.bg, 6), 'key: the CPU fallback matches the GPU', JSON.stringify({ cpu: cpu.spill, gpu: gpu.spill }));
  await E(`app.edit(p=>{ p.clips[0].key.spill=0; })`);
  const none = measure(await exportNow(b, 'key-none.mp4'));
  check(none.spill[1] > none.spill[0] + 25, 'key: with spill removal at 0 the patch stays green-tinted (the slider is what changes it)', JSON.stringify(none.spill));
  // A blue screen holds blue down instead (one pixel through the effect, GPU and CPU).
  const blue = await EA2(b, `(async()=>{ const cv=document.createElement('canvas'); cv.width=4; cv.height=1; const g=cv.getContext('2d'); g.fillStyle='rgb(100,110,180)'; g.fillRect(0,0,4,1);
    const c={...V.CLIP_DEFAULTS, id:'t', key:{on:true,color:'#0000ff',sim:0.05,smooth:0.01,spill:1}};
    const read=(s)=>{ const o=document.createElement('canvas'); o.width=4; o.height=1; const og=o.getContext('2d'); og.drawImage(s.img,0,0,4,1); return [...og.getImageData(1,0,1,1).data].slice(0,3); };
    const a=read(V.applyFx(c,{img:cv,w:4,h:1},app.project)); V.fxForceCpu(true); const b2=read(V.applyFx({...c},{img:cv,w:4,h:1},app.project)); V.fxForceCpu(false); return [a,b2]; })()`);
  check(blue.every((px) => sameRgb(px, [105, 115, 115], 3)), 'key: on a blue screen the blue channel is held down instead (GPU and CPU)', JSON.stringify(blue));
});

/* ================================================================ beats */
if (run('beats')) await withEditor({ label: 'beats' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.red, F.blue, F.green]);
  // Three 4 s clips; crossfades of 0.6 s into the second and third; beat markers every 1.5 s.
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; p.markers=[]; for (let i=0;i<=8;i++) p.markers.push({id:'b'+i, t:i*1.5, label:'Beat '+(i+1), beat:true}); });
    for (const n of ['red.mp4','blue.mp4','green.mp4']) app.addMediaClip(app.project.media.find(m=>m.name===n),'main',null);
    app.edit(p=>{ const m=V.mainClips(p); m[1].trans={type:'crossfade',dur:0.6}; m[2].trans={type:'crossfade',dur:0.6}; V.layout(p); }); app.select([]); })()`);
  await sleep(200);
  check(await E(`V.mainClips(app.project).length`) === 3, 'beats: three clips with crossfades');
  await E(`document.querySelector('.ed-video-tab[aria-label=Audio]').click()`); await sleep(200);
  await E(`[...document.querySelectorAll('button')].find(x=>/Cut to the beat/.test(x.textContent)).click()`); await sleep(200);
  const lay = await E(`V.mainClips(app.project).map((c,i,a)=>({s:c.start, e:V.clipEnd(c), mid: a[i+1] ? (a[i+1].start + V.clipEnd(c))/2 : V.clipEnd(c)}))`);
  check(near(lay[0].mid, 3, 1e-6) && near(lay[1].mid, 6, 1e-6) && near(lay[2].e, 9, 1e-6), 'beats: the middle of each crossfade sits on a beat; the last clip ends on one', JSON.stringify(lay));
  check(near(lay[0].e, 3.3, 1e-6) && near(lay[1].s, 2.7, 1e-6), 'beats: each clip runs on half the transition past the beat (footage allowing)', JSON.stringify(lay.slice(0, 2)));
  // Measured on the export: where the picture is half one clip and half the next.
  const f = await exportNow(b, 'beats.mp4');
  const fr = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'scale=16:9', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 }).stdout;
  const n = Math.floor(fr.length / (16 * 9 * 3)), fps = 30;
  const mean = (i, ch) => { let s = 0; for (let k = 0; k < 16 * 9; k++) s += fr[(i * 16 * 9 + k) * 3 + ch]; return s / (16 * 9); };
  const cross = (ch, from, to) => { for (let i = Math.round(from * fps); i < Math.min(n - 1, Math.round(to * fps)); i++) { const a = mean(i, ch), c = mean(i + 1, ch); if (a >= 127.5 && c < 127.5) return (i + (a - 127.5) / (a - c)) / fps; } return NaN; };
  const t1 = cross(0, 2, 4), t2 = cross(2, 5, 7);
  check(near(t1, 3, 0.034) && near(t2, 6, 0.034), 'beats: in the export the half-and-half frame of each crossfade is on the beat (within a frame)', `red→blue ${t1.toFixed(3)} s, blue→green ${t2.toFixed(3)} s`);
  check(near(n / fps, 9, 0.05), 'beats: the export ends on the last beat', `${(n / fps).toFixed(3)} s`);
  await E(`app.undo()`);
  check(await E(`V.mainClips(app.project).every(c=>Math.abs(V.clipDur(c)-4)<1e-6)`), 'beats: one undo puts the lengths back');
});

/* ================================================================ titles */
if (run('titles')) await withEditor({ label: 'titles' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.red, F.blue]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; }); for (const n of ['red.mp4','blue.mp4']) app.addMediaClip(app.project.media.find(m=>m.name===n),'main',null); app.select([]); })()`);
  await E(`document.querySelector('.ed-video-tab[aria-label=Text]').click()`); await sleep(250);
  const keys = await E(`Object.keys(V.TITLE_TEMPLATES)`);
  const drawn = await E(`[...document.querySelectorAll('.ed-video-preset[data-template]')].map(bt=>{ const c=bt.querySelector('canvas'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]>190&&d[i+1]>190) n++; return [bt.dataset.template, n] })`);
  check(drawn.length === keys.length && keys.length >= 5 && drawn.every(([, n]) => n > 30), 'titles: every template has a button with a drawn preview', JSON.stringify(drawn));
  // Outro: ends where the video ends, layers come in one after another.
  await E(`document.querySelector('.ed-video-preset[data-template="thanks"]').click()`); await sleep(250);
  const tx = await E(`app.project.clips.filter(c=>c.type==='text').map(c=>({s:c.start, e:V.clipEnd(c), tr:c.track, sel:app.sel.has(c.id)}))`);
  check(tx.length === 3 && tx.every((c) => near(c.e, 8, 1e-6) && c.sel) && near(tx[0].s, 4, 1e-6) && near(tx[1].s, 4.6, 1e-6) && near(tx[2].s, 5.1, 1e-6), 'titles: “Thanks for watching” adds 3 layers that end with the video, staggered 0 / 0.6 / 1.1 s, all selected', JSON.stringify(tx));
  check(near(await E(`app.duration()`), 8, 1e-6) && new Set(tx.map((c) => c.tr)).size === 3, 'titles: the video does not get longer; each layer has its own overlay track', String(await E(`app.duration()`)));
  // Export: half a second in only the title shows; later all three.
  const f = await exportNow(b, 'titles.mp4');
  const W = 854, H = 480;
  const count = (buf, y0, y1, test) => { let n = 0; for (let y = Math.floor(y0 * H); y < y1 * H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3; if (test(buf[i], buf[i + 1], buf[i + 2])) n++; } return n; };
  const white = (r, g, bb) => r > 200 && g > 200 && bb > 200, pill = (r, g, bb) => r > 170 && g < 90 && bb < 110, grey = (r, g, bb) => r > 170 && g > 170 && bb > 170;
  const at = (t) => { const buf = frameRgb(f, t, W, H); return { title: count(buf, 0.3, 0.46, white), pill: count(buf, 0.5, 0.6, pill), handle: count(buf, 0.65, 0.76, grey) }; };
  const early = at(4.5), late = at(5.8), before = at(3.5);
  check(before.title < 20 && before.handle < 20, 'titles: nothing before the outro starts (the red clip still plays)', JSON.stringify(before));
  check(early.title > 400 && early.pill < 20 && early.handle < 20, 'titles: half a second in, only the title shows', JSON.stringify(early));
  check(late.title > 400 && late.pill > 400 && late.handle > 150, 'titles: later the red SUBSCRIBE pill and the handle have come in', JSON.stringify(late));
  // Intro at the playhead, and one undo takes the whole template away.
  await E(`app.seek(1)`); await sleep(100);
  await E(`document.querySelector('.ed-video-preset[data-template="bigintro"]').click()`); await sleep(200);
  const intro = await E(`app.selected().map(c=>c.start)`);
  check(intro.length === 2 && near(intro[0], 1, 1e-6) && near(intro[1], 1.45, 1e-6), 'titles: an intro starts at the playhead', JSON.stringify(intro));
  await E(`app.undo()`);
  check(await E(`app.project.clips.filter(c=>c.type==='text').length`) === 3, 'titles: one undo removes the whole intro');
  check(await E(`V.sanitizeProject(JSON.parse(JSON.stringify(app.project))).clips.filter(c=>c.type==='text').length`) === 3, 'titles: project files keep the layers');
});

/* ================================================================ ease */
if (run('ease')) await withEditor({ label: 'ease' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.dot]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; p.settings.bg='#000000'; }); const c=app.addMediaClip(app.project.media[0],'ov1',0);
    app.edit(p=>{ const x=p.clips[0]; x.out=2.5; x.fit='custom'; x.scale=0.1; x.kf={x:[{t:0,v:-0.35,e:'back'},{t:2,v:0.35,e:'linear'}]}; }); app.select([app.project.clips[0].id]); app.seek(0.5); })()`);
  await sleep(300);
  const W = 854, H = 480, fps = 30;
  // Independent references (not the editor's code).
  const REF = {
    back: (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; },
    bounce: (x) => { const n = 7.5625, d = 2.75; if (x < 1 / d) return n * x * x; if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75; if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375; return n * (x - 2.625 / d) ** 2 + 0.984375; },
  };
  const bezRef = (x1, y1, x2, y2) => (x) => { let lo = 0, hi = 1, t = 0.5; for (let i = 0; i < 60; i++) { t = (lo + hi) / 2; const X = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3; if (X < x) lo = t; else hi = t; } return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3; };
  const centroid = (buf) => { let sx = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (buf[(y * W + x) * 3] > 128) { sx += x + 0.5; n++; } } return n ? sx / n / W : NaN; };
  const frames = [6, 12, 18, 24, 30, 36, 42, 48, 54];
  async function follows(name, f) {
    const file = await exportNow(b, `ease-${name}.mp4`);
    const got = frames.map((k) => centroid(frameRgb(file, k / fps - 0.002, W, H))); // -ss takes the first frame at or after the time
    const want = frames.map((k) => 0.5 - 0.35 + 0.7 * f(k / fps / 2));
    const worst = Math.max(...got.map((g, i) => Math.abs(g - want[i])));
    return { got, want, worst };
  }
  // Overshoot, picked in the inspector's easing menu.
  await E(`(()=>{ for (const d of document.querySelectorAll('.ed-video-right details')) if (/Keyframes/.test(d.querySelector('summary')?.textContent||'')) d.open=true; })()`);
  const sel = `document.querySelector('.ed-video-kfrow[data-prop="x"] .ed-video-kf-ease')`;
  check(await E(`[...${sel}.options].map(o=>o.value).join()`) === 'linear,in,out,inout,smooth,back,elastic,bounce,hold,bez', 'ease: the easing menu has overshoot, elastic, bounce and a custom curve');
  check(/Overshoot/.test(await E(`document.querySelector('.ed-video-easegraph')?.getAttribute('aria-label')||''`)), 'ease: a graph shows the easing of the row', await E(`document.querySelector('.ed-video-easegraph')?.getAttribute('aria-label')||'none'`));
  let r = await follows('back', REF.back);
  check(r.worst < 0.006, 'ease: overshoot: the exported dot follows the curve (within 5 px)', `worst ${r.worst.toFixed(4)}; got ${r.got.map((x) => x.toFixed(3))}`);
  check(Math.max(...r.got) > 0.85 + 0.03, 'ease: overshoot: the dot passes its end point and comes back', Math.max(...r.got).toFixed(3));
  await E(`(()=>{ const s=${sel}; s.value='bounce'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(200);
  check(await E(`app.clip(app.project.clips[0].id).kf.x[0].e`) === 'bounce', 'ease: choosing Bounce in the menu sets it');
  r = await follows('bounce', REF.bounce);
  check(r.worst < 0.006, 'ease: bounce: the exported dot follows the curve, dipping back after it lands', `worst ${r.worst.toFixed(4)}; got ${r.got.map((x) => x.toFixed(3))}`);
  // Custom: from Overshoot's shape, then typed handles.
  await E(`(()=>{ const s=${sel}; s.value='back'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(150);
  await E(`(()=>{ const s=document.querySelector('.ed-video-kfrow[data-prop="x"] .ed-video-kf-ease'); s.value='bez'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(200);
  check(await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`) === '[0.34,1.56,0.64,1]', 'ease: a custom curve starts from the shape that was there', await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`));
  const nums = `[...document.querySelectorAll('.ed-video-bez input')]`;
  check(await E(`${nums}.length`) === 4, 'ease: a custom curve has four handle fields');
  await E(`(()=>{ const v=[0.7,0,0.2,1.3]; ${nums}.forEach((n,i)=>{ n.value=String(v[i]); n.dispatchEvent(new Event('change',{bubbles:true})); }); })()`); await sleep(150);
  check(await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`) === '[0.7,0,0.2,1.3]', 'ease: typed handles are kept', await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`));
  r = await follows('bez', bezRef(0.7, 0, 0.2, 1.3));
  check(r.worst < 0.006, 'ease: custom: the exported dot follows cubic-bezier(0.7, 0, 0.2, 1.3)', `worst ${r.worst.toFixed(4)}; got ${r.got.map((x) => x.toFixed(3))}`);
  // Drag the first handle on the graph: one undo step.
  const g = await E(`(()=>{ const c=document.querySelector('.ed-video-easegraph'); const p=c.closest('.ed-video-ipane'); if (p && p.hidden) document.getElementById(p.getAttribute('aria-labelledby')).click(); const s=c.closest('details'); if (s) s.open=true; c.scrollIntoView({block:'center'}); const r=c.getBoundingClientRect(); return {l:r.left, t:r.top, w:r.width, h:r.height} })()`);
  const before = await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`);
  // Handle 1 is at (0.7, 0); find its pixel from the graph's own mapping: value range is recomputed from the curve.
  const hp = await E(`(()=>{ const c=document.querySelector('.ed-video-easegraph'); const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0;
    for(let i=0;i<d.length;i+=4) if(d[i+3]>250 && Math.max(d[i],d[i+1],d[i+2])-Math.min(d[i],d[i+1],d[i+2])>40) n++; return n })()`);
  check(hp > 50, 'ease: the graph draws the curve and its handles', String(hp));
  const pad = 8, u = 0.7;
  const lo = await E(`(()=>{ const f=V.bezier(0.7,0,0.2,1.3); let lo=-0.25,hi=1.25; for(let i=0;i<=64;i++){ const y=f(i/64); lo=Math.min(lo,y-0.05); hi=Math.max(hi,y+0.05);} lo=Math.min(lo,-0.05,1.25); hi=Math.max(hi,0.05,1.35); return [lo,hi] })()`);
  const hx = g.l + pad + u * (g.w - 2 * pad), hy = g.t + pad + (1 - (0 - lo[0]) / (lo[1] - lo[0])) * (g.h - 2 * pad);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hx, y: hy, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 5; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx - i * ((u - 0.3) * (g.w - 2 * pad)) / 5, y: hy, button: 'left', buttons: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hx - (u - 0.3) * (g.w - 2 * pad), y: hy, button: 'left', clickCount: 1 });
  await sleep(150);
  const dragged = await E(`app.project.clips[0].kf.x[0].b`);
  check(near(dragged[0], 0.3, 0.02) && near(dragged[1], 0, 0.03) && near(dragged[2], 0.2, 1e-9), 'ease: dragging a handle on the graph moves it', JSON.stringify(dragged));
  await E(`app.undo()`);
  check(await E(`JSON.stringify(app.project.clips[0].kf.x[0].b)`) === before, 'ease: one undo puts the handle back');
  // Project files: custom handles are kept and clamped; a custom curve without handles turns linear.
  const san = await E(`(()=>{ const q=JSON.parse(JSON.stringify(app.project)); q.clips[0].kf.x[0].b=[5,-9,'a',1]; q.clips.push({...q.clips[0], id:'cZ', kf:{x:[{t:0,v:0,e:'bez'},{t:1,v:1,e:'nope'}]}}); const s=V.sanitizeProject(q); return s.clips.map(c=>c.kf.x.slice(0,2)) })()`);
  check(JSON.stringify(san[0][0].b) === '[1,-1,0.25,1]' && san[1][0].e === 'linear' && san[1][1].e === 'linear', 'ease: project files clamp handles; a custom curve without handles or an unknown easing turns linear', JSON.stringify(san));
});

/* ================================================================ meter */
if (run('meter')) await withEditor({ label: 'meter' }, async (b) => {
  const { E } = b;
  const wav = F.steps2;
  // Reference: ffmpeg's own BS.1770 meter on each half.
  const ref = (a, z) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', wav, '-af', `atrim=${a}:${z},ebur128`, '-f', 'null', '-'], { encoding: 'utf8' }); const m = /I:\s+(-?[\d.]+) LUFS/.exec(r.stderr.split('Summary:').pop() || ''); return m ? Number(m[1]) : NaN; };
  const r1 = ref(0.5, 3.9), r2 = ref(4.5, 7.9);
  await importAll(b, [wav]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; }); app.addMediaClip(app.project.media[0],'au1',0); app.select([]); app.seek(0); })()`);
  await sleep(200);
  check(await E(`Boolean(document.querySelector('.ed-video-transport .ed-video-lufs'))`), 'meter: a loudness readout sits next to the level meter');
  await E(`app.player.play(1)`);
  const readAt = async (t) => { await b.waitFor(`app.t>=${t}`, 20000, `t ${t}`); return E(`app.shortTermLoudness()`); };
  const a = await readAt(3.6), text1 = await E(`document.querySelector('.ed-video-lufs').textContent`);
  const mid = await readAt(5.2);
  const z = await readAt(7.6);
  await E(`app.player.pause()`);
  check(near(a, r1, 0.6), 'meter: 3.6 s into a −30 dBFS tone it reads what ffmpeg ebur128 measures (within 0.6 LU)', `meter ${a.toFixed(2)}, ffmpeg ${r1}`);
  check(near(z, r2, 0.6), 'meter: 3.6 s into the louder part it reads the louder level (3-second window)', `meter ${z.toFixed(2)}, ffmpeg ${r2}`);
  check(mid > r1 + 3 && mid < r2 - 1, 'meter: in between, the window mixes both parts', `${mid.toFixed(2)}`);
  check(/^−3\d LUFS$|^−29 LUFS$/.test(text1), 'meter: the readout shows whole LUFS', text1);
  await sleep(300);
  check(await E(`document.querySelector('.ed-video-lufs').classList.contains('is-idle')`), 'meter: paused, the last reading stays, dimmed');
});

/* ================================================================ cache */
if (run('cache')) await withEditor({ label: 'cache' }, async (b) => {
  const { E, EA } = b;
  await EA(`(async()=>{ localStorage.removeItem('oxi-video-proxies'); await app.proxyStore.clear(); return 1 })()`);
  await importAll(b, [F.uhdA]);
  const idA = await E(`app.project.media[0].id`);
  await b.waitFor(`app.rtOf('${idA}').proxyState==='ready' && app.rtOf('${idA}').proxyKept===true`, 120000, 'copy made and kept');
  const sizeA = await E(`app.rtOf('${idA}').proxyFile.size`);
  const u1 = await EA(`app.proxyStore.usage()`);
  check(u1.count === 1 && u1.bytes === sizeA && sizeA > 10000, 'cache: the 720p copy is kept in the browser (OPFS)', JSON.stringify({ ...u1, sizeA }));
  await E(`document.querySelector('.ed-video-tab[aria-label=Project]').click()`); await sleep(400);
  check(/1 saved copy/.test(await E(`document.querySelector('.ed-video-proxyinfo')?.textContent||''`)) && (await E(`!document.querySelector('.ed-video-proxyclear').hidden`)), 'cache: the Project panel shows the saved copy and a Clear button', await E(`document.querySelector('.ed-video-proxyinfo')?.textContent||''`));
  // Next visit: close the editor and open it again; the copy comes back from storage, nothing is encoded.
  await E(`app.edit(p=>{ p.clips=[]; })`);
  await EA(`(async()=>{ window.__cleanup(); await new Promise(r=>setTimeout(r,700)); window.__oxiVideoApp=null;
    const o=V.toH264; window.__tx=0; V.toH264=(...a)=>{ window.__tx++; return o(...a); };
    const m=document.querySelector('.sx-editor-mount'); const open=await window.OXI_LOAD_EDITOR('video'); window.__cleanup=open(m, window.__ctx);
    for(let i=0;i<200&&!window.__oxiVideoApp;i++) await new Promise(r=>setTimeout(r,50)); return 1 })()`);
  const t0 = Date.now();
  await b.waitFor(`app.project.media.length===1 && app.rtOf('${idA}')?.proxyState==='ready'`, 30000, 'copy back');
  const back = Date.now() - t0;
  check(await E(`window.__tx`) === 0 && (await E(`app.rtOf('${idA}').proxyFile.size`)) === sizeA, 'cache: on the next visit the copy is read back, not made again', `${back} ms, encodes ${await E(`window.__tx`)}`);
  // Size cap: with room for one copy, a new one pushes out the least recently used.
  await E(`app.proxyStore.cap = ${sizeA} + 1000`);
  await importAll(b, [F.uhdB], 2);
  const idB = await E(`app.project.media.find(m=>m.name==='uhd-b.mp4').id`);
  await b.waitFor(`app.rtOf('${idB}').proxyState==='ready' && app.rtOf('${idB}').proxyKept===true`, 120000, 'second copy');
  await sleep(300);
  const names = await EA(`(await app.proxyStore.list()).map(x=>x.name)`);
  check(names.length === 1 && names[0].includes(idB), 'cache: over the size cap the least recently used copy is deleted', JSON.stringify(names));
  check(await E(`window.__tx`) === 1, 'cache: only the new clip was encoded');
  // Clear.
  await E(`document.querySelector('.ed-video-tab[aria-label=Media]').click()`); await sleep(100);
  await E(`document.querySelector('.ed-video-tab[aria-label=Project]').click()`); await sleep(400);
  await E(`(()=>{ window.__toasts=[]; document.querySelector('.ed-video-proxyclear').click(); })()`);
  await b.waitFor(`window.__toasts.length>0`, 5000, 'clear toast');
  const u3 = await EA(`app.proxyStore.usage()`);
  check(u3.count === 0 && /Deleted 1 saved preview copy/.test(await E(`window.__toasts.join(' ')`)), 'cache: “Clear saved copies” deletes them and says how many', JSON.stringify(u3) + ' ' + (await E(`window.__toasts.join(' ')`)));
  await sleep(300);
  check(await E(`document.querySelector('.ed-video-proxyclear').hidden`), 'cache: the button hides once nothing is saved');
  check(await E(`app.rtOf('${idB}').proxyState==='ready'`), 'cache: the copy in use keeps working this session');
  // A new project deletes the copies of the old one.
  await E(`app.proxyStore.cap = 2*1024**3`);
  await E(`app.setProxies(false)`); await E(`app.setProxies(true)`);
  await b.waitFor(`app.rtOf('${idB}').proxyState==='ready' && app.rtOf('${idB}').proxyKept===true`, 120000, 'kept again');
  check((await EA(`app.proxyStore.usage()`)).count >= 1, 'cache: turning copies off and on keeps one again');
  await EA(`app.newProject(true)`);
  await sleep(300);
  check((await EA(`app.proxyStore.usage()`)).count === 0, 'cache: “New project” deletes the saved copies too');
  await E(`localStorage.removeItem('oxi-video-proxies')`);
});

/* ================================================================ queue */
if (run('queue')) await withEditor({ label: 'queue' }, async (b) => {
  const { E, EA } = b;
  await importAll(b, [F.red, F.blue]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; p.name='Trip'; }); for (const n of ['red.mp4','blue.mp4']) app.addMediaClip(app.project.media.find(m=>m.name===n),'main',null); app.select([]); })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'dialog');
  // Job 1: 16:9 480p MP4. Job 2: 9:16 480p MP4 with blurred bars. Job 3: GIF 320 wide. Set in the dialog, then “Add to queue”.
  // Set the dialog's state, then re-render it by clicking the chosen Format button, then “Add to queue”.
  const add = async (job) => { await E(`(()=>{ Object.assign(app.exportState, ${JSON.stringify(job)}); return 1 })()`);
    await E(`(()=>{ [...document.querySelectorAll('.ed-video-seg[aria-label="Format"] button')].find(x=>x.textContent===${JSON.stringify(job.format === 'gif' ? 'GIF' : 'MP4')}).click(); return 1 })()`); await sleep(100);
    await E(`document.querySelector('.ed-video-queueadd').click()`); await sleep(100); };
  await add({ format: 'mp4', res: 480, quality: 'standard', aspect: 'project', range: 'all', limitMB: 0, preset: null });
  await add({ format: 'mp4', res: 480, quality: 'standard', aspect: '9:16', frame: 'blur', range: 'all', limitMB: 0, preset: null });
  await add({ format: 'gif', gifW: 320, gifFps: 8, aspect: 'project', range: 'all', preset: null });
  const labels = await E(`[...document.querySelectorAll('.ed-video-queue li .ed-video-queue-name')].map(x=>x.textContent)`);
  check(labels.length === 3 && /MP4 · 854×480$/.test(labels[0]) && /MP4 · 480×854 · 9:16/.test(labels[1]) && /GIF · 320×180/.test(labels[2]), 'queue: “Add to queue” lists each file with its format and size', JSON.stringify(labels));
  check(await E(`/Export all 3/.test(document.querySelector('.ed-video-queuego')?.textContent||'')`), 'queue: an “Export all 3” button');
  // Remove and re-add the last one (the remove button works).
  await E(`[...document.querySelectorAll('.ed-video-queue li')][2].querySelector('button').click()`); await sleep(100);
  check(await E(`app.exportQueue.jobs.length`) === 2, 'queue: a job can be removed');
  await add({ format: 'gif', gifW: 320, gifFps: 8, aspect: 'project', range: 'all', preset: null });
  await E(`window.__dl=[]`);
  await E(`document.querySelector('.ed-video-queuego').click()`);
  await b.waitFor(`!app.exportQueue.jobs.some(j=>j.state==='waiting'||j.state==='running') && !document.querySelector('.ed-video-queuego')?.disabled`, 240000, 'queue done');
  const st = await E(`app.exportQueue.jobs.map(j=>({s:j.state, n:j.result&&j.result.name}))`);
  const dl = await E(`window.__dl.map(d=>d.name)`);
  check(st.every((j) => j.s === 'done') && new Set(dl).size === 3 && dl.length === 3, 'queue: all three export, each downloaded under its own name', JSON.stringify(dl));
  check(dl[0] === 'Trip-edit-16x9-480p.mp4' && dl[1] === 'Trip-edit-9x16-480p.mp4' && dl[2] === 'Trip-edit.gif', 'queue: names say which is which', JSON.stringify(dl));
  const probe = [];
  for (let i = 0; i < 3; i++) {
    await E(`(()=>{ app.lastExport={ blob: app.exportQueue.jobs[${i}].result.blob, name: 'x' }; return 1 })()`);
    const f = await saveExport(b, path.join(fx, `q${i}.${i === 2 ? 'gif' : 'mp4'}`));
    probe.push(vinfo(f));
  }
  check(probe[0].w === 854 && probe[0].h === 480 && near(probe[0].dur, 8, 0.1), 'queue: file 1 is 854×480, 8 s', JSON.stringify(probe[0]));
  check(probe[1].w === 480 && probe[1].h === 854 && near(probe[1].dur, 8, 0.1), 'queue: file 2 is 480×854 (vertical), 8 s', JSON.stringify(probe[1]));
  check(probe[2].w === 320 && probe[2].h === 180, 'queue: file 3 is a 320×180 GIF', JSON.stringify(probe[2]));
  const vert = frameRgb(path.join(fx, 'q1.mp4'), 1, 480, 854);
  const mid = meanRgb(vert, 480, 854, 0.3, 0.45, 0.7, 0.55);
  check(sameRgb(mid, [255, 0, 0], 30), 'queue: the vertical file shows the red clip in the middle', JSON.stringify(mid));
  // Cancel stops the queue: the job running is cancelled, the rest are not exported.
  await E(`(()=>{ const j=app.exportQueue.jobs; j.splice(2,1); j[0].opts.res=720; return 1 })()`);
  await E(`window.__dl=[]`);
  await E(`document.querySelector('.ed-video-queuego').click()`);
  await b.waitFor(`app.exportQueue.jobs[0].state==='running' && app.exportState.busy`, 10000, 'running');
  await sleep(300);
  await E(`[...document.querySelectorAll('.ed-video-dlg-btns button')].find(x=>/Cancel export/.test(x.textContent)).click()`);
  await b.waitFor(`!app.exportQueue.jobs.some(j=>j.state==='waiting'||j.state==='running')`, 30000, 'stopped');
  const st2 = await E(`app.exportQueue.jobs.map(j=>j.state)`);
  check(st2[0] === 'cancelled' && st2[1] === 'skipped' && (await E(`window.__dl.length`)) === 0, 'queue: Cancel stops the queue and saves nothing more', JSON.stringify(st2));
  check(await E(`[...document.querySelectorAll('.ed-video-queue-state')].map(x=>x.textContent).join('|')`) === 'cancelled|not exported', 'queue: the list says what happened to each');
});

/* ================================================================ stab */
if (run('stab')) await withEditor({ label: 'stab' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.shaky]);
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; }); app.addMediaClip(app.project.media[0],'main',null); app.select([app.project.clips[0].id]); })()`);
  await sleep(300);
  const id = await E(`app.project.clips[0].id`), mid = await E(`app.project.media[0].id`);
  // Frame-to-frame movement of an export: the best whole-pixel shift between neighbouring frames (160×90 grey).
  const W = 320, H = 180;
  const motion = (f) => {
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 27 }).stdout;
    const n = Math.floor(raw.length / (W * H)), m = 14, sh = [];
    for (let k = 1; k < n; k++) {
      const a = raw.subarray((k - 1) * W * H, k * W * H), c = raw.subarray(k * W * H, (k + 1) * W * H);
      const cost = (dx, dy) => { let s2 = 0; for (let y = m; y < H - m; y += 2) for (let x = m; x < W - m; x += 2) s2 += Math.abs(a[y * W + x] - c[(y + dy) * W + x + dx]); return s2; };
      let best = Infinity, bx = 0, by = 0;
      for (let dy = -12; dy <= 12; dy++) for (let dx = -12; dx <= 12; dx++) { const v = cost(dx, dy); if (v < best) { best = v; bx = dx; by = dy; } }
      const sub = (l, c0, r) => { const den = l - 2 * c0 + r; return den > 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0; };
      sh.push([bx + sub(cost(bx - 1, by), best, cost(bx + 1, by)), by + sub(cost(bx, by - 1), best, cost(bx, by + 1))]);
    }
    // Jitter: how far each step is from the average of the 15 steps around it (a steady pan has none).
    let jit = 0;
    for (let i = 0; i < sh.length; i++) {
      let ax = 0, ay = 0, cnt = 0;
      for (let j = Math.max(0, i - 7); j <= Math.min(sh.length - 1, i + 7); j++) { ax += sh[j][0]; ay += sh[j][1]; cnt++; }
      jit += Math.hypot(sh[i][0] - ax / cnt, sh[i][1] - ay / cnt);
    }
    return { jitter: jit / sh.length, steps: sh.length, raw, n };
  };
  /** Horizontal shift of the picture between frames i and j (160×90, wide search, sub-pixel), in fractions of the width. */
  const shiftX = (mo, i, j) => {
    const w = 160, h = 90, big = new Uint8Array(w * h * 2);
    const small = (k, off) => { const src = mo.raw.subarray(k * W * H, (k + 1) * W * H); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) big[off + y * w + x] = (src[2 * y * W + 2 * x] + src[2 * y * W + 2 * x + 1] + src[(2 * y + 1) * W + 2 * x] + src[(2 * y + 1) * W + 2 * x + 1]) >> 2; };
    small(i, 0); small(j, w * h);
    const m = 26;
    const cost = (dx, dy) => { let s2 = 0; for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) s2 += Math.abs(big[y * w + x] - big[w * h + (y + dy) * w + x + dx]); return s2; };
    let best = Infinity, bx = 0, by = 0;
    for (let dy = -12; dy <= 12; dy++) for (let dx = -25; dx <= 25; dx++) { const v = cost(dx, dy); if (v < best) { best = v; bx = dx; by = dy; } }
    const l = cost(bx - 1, by), r = cost(bx + 1, by), den = l - 2 * best + r;
    return (bx + (den > 0 ? (0.5 * (l - r)) / den : 0)) / w;
  };
  const before = motion(await exportNow(b, 'stab-off.mp4'));
  // Switch it on in the inspector.
  await E(`(()=>{ for (const d of document.querySelectorAll('.ed-video-right details')) if (/Stabilise/.test(d.querySelector('summary')?.textContent||'')) d.open=true;
    const l=[...document.querySelectorAll('.ed-video-right label')].find(l=>/Steady shaky footage/.test(l.textContent)); l.querySelector('input').click(); })()`);
  await b.waitFor(`app.rtOf('${mid}').stabState==='ready'`, 60000, 'shake measured');
  await sleep(300);
  const msg = await E(`document.querySelector('.ed-video-stabstate')?.textContent||''`);
  check(/Steady\. It zooms in \d+ %/.test(msg), 'stab: the inspector measures the shake and says how much it zooms', msg);
  // The measured path against the one the fixture was made with (crop window moving by x(t), y(t)).
  const tr = await E(`V.stabTracks.get('${mid}')`);
  const tx = (t) => -(15 * t + 30 * Math.sin(13 * t) + 18 * Math.sin(29 * t + 1)) / 1120, ty = (t) => -(18 * Math.cos(11 * t) + 10 * Math.sin(23 * t)) / 630;
  let worst = 0;
  for (let i = 1; i < tr.x.length; i++) { const t = i / tr.fps; worst = Math.max(worst, Math.abs(tr.x[i] - tr.x[i - 1] - (tx(t) - tx(t - 1 / tr.fps))), Math.abs(tr.y[i] - tr.y[i - 1] - (ty(t) - ty(t - 1 / tr.fps)))); }
  check(tr.fps === 30 && tr.x.length >= 119 && worst < 0.004, 'stab: the measured movement matches the shake the clip was made with (every frame within 0.4 % of the frame)', `worst step error ${(worst * 100).toFixed(2)} %`);
  const after = motion(await exportNow(b, 'stab-on.mp4'));
  check(before.jitter > 2 && after.jitter < before.jitter / 4, 'stab: the exported shake drops to under a quarter (frame-to-frame jitter)', `before ${before.jitter.toFixed(2)} px/frame, after ${after.jitter.toFixed(2)}`);
  // The camera pans 15 px a second in the 1120-px window (the crop stays inside the 1280-px still): 0.0268 of the
  // width every 2 s, times the zoom once steadied.
  const zNow = await E(`V.stabPlan(V.stabTracks.get('${mid}'), 0.5).z`);
  const pans = [[0, 60], [30, 90], [59, 119]].map(([i, j]) => shiftX(after, i, j));
  const want = -(30 / 1120) * zNow;
  check(pans.every((v) => Math.abs(v - want) < Math.abs(want) * 0.3), 'stab: the slow pan is kept (measured over 2 s spans)', `want ${want.toFixed(4)}, got ${pans.map((v) => v.toFixed(4))}`);
  // Stronger smoothing: steadier still, zooms in at least as much.
  const z = await E(`[0, 0.5, 1].map(s=>V.stabPlan(V.stabTracks.get('${mid}'), s).z)`);
  check(z[0] <= z[1] + 1e-9 && z[1] <= z[2] + 1e-9 && z[2] <= 1.25 + 1e-9 && z[0] > 1, 'stab: stronger smoothing zooms in more, never past 25 %', JSON.stringify(z));
  // Kept in this browser: a second clip of the same video is not measured again.
  await E(`(()=>{ V.stabTracks.delete('${mid}'); app.rtOf('${mid}').stabState=null; window.__mp=0; const o=V.motionPath; V.motionPath=(...a)=>{ window.__mp++; return o(...a); }; })()`);
  await b.EA(`app.analyseStab('${mid}')`);
  check(await E(`window.__mp`) === 0 && (await E(`V.stabTracks.has('${mid}')`)), 'stab: the measurement is kept and read back, not made again');
  // Off: the export is the original again.
  await E(`app.edit(p=>{ p.clips[0].stab.on=false; })`);
  const off = motion(await exportNow(b, 'stab-off2.mp4'));
  check(Math.abs(off.jitter - before.jitter) < 0.5, 'stab: switching it off gives the original movement', `${off.jitter.toFixed(2)} vs ${before.jitter.toFixed(2)}`);
  check(await E(`JSON.stringify(V.sanitizeProject(JSON.parse(JSON.stringify(app.project))).clips[0].stab)`) === '{"on":false,"strength":0.5}', 'stab: project files keep the setting');
});

/* ================================================================ layout */
if (run('layout')) await withEditor({ label: 'layout' }, async (b) => {
  const { E } = b;
  await importAll(b, [F.red, F.blue, F.green, F.yellow]);
  const M = (n) => `app.project.media.find(m=>m.name==='${n}')`;
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; p.settings.bg='#000000'; }); app.addMediaClip(${M('red.mp4')},'main',null); app.addMediaClip(${M('blue.mp4')},'main',null); app.select([]); })()`);
  const W = 854, H = 480;
  const ids = await E(`V.mainClips(app.project).map(c=>c.id)`);
  // Both main-track clips selected: blue moves up to play beside red.
  await E(`app.select(${JSON.stringify(ids)})`); await sleep(300);
  check(await E(`Boolean(document.querySelector('.ed-video-laybtn[data-layout="lr"]'))`), 'layout: the layouts show for two selected clips');
  await E(`document.querySelector('.ed-video-laybtn[data-layout="lr"]').click()`);
  await sleep(200);
  const st = await E(`app.project.clips.map(c=>({n:app.media(c.media).name, track:c.track, start:c.start, box:c.box}))`);
  const red = st.find((c) => c.n === 'red.mp4'), blue = st.find((c) => c.n === 'blue.mp4');
  check(blue.track !== 'main' && near(blue.start, red.start, 1e-6), 'layout: the later clip moves onto an overlay track at the first clip\'s start', JSON.stringify(blue));
  check(red.box && near(red.box.w, 0.5, 1e-6) && blue.box && near(blue.box.x, 0.5, 1e-6), 'layout: red gets the left cell, blue the right', JSON.stringify([red.box, blue.box]));
  check(near(await E(`app.duration()`), 4, 0.02), 'layout: the main track closed up (4 s, both play together)', String(await E(`app.duration()`)));
  let buf = frameRgb(await exportNow(b, 'lr.mp4'), 1, W, H);
  let L = meanRgb(buf, W, H, 0.05, 0.1, 0.45, 0.9), Rr = meanRgb(buf, W, H, 0.55, 0.1, 0.95, 0.9);
  check(sameRgb(L, [255, 0, 0], 20) && sameRgb(Rr, [0, 0, 255], 20), 'layout: export shows red on the left half and blue on the right half', JSON.stringify([L, Rr]));
  // Top and bottom with a wide gap and rounded corners: the seam and the corners show the background.
  await E(`(()=>{ for(const b of document.querySelectorAll('.ed-video-seg[aria-label="Gap between cells"] button')) if(/Wide/.test(b.textContent)) b.click(); })()`);
  await sleep(200);
  await E(`app.applyLayout('tb',{ids:app.lastLayout.ids, gap:0.03, r:0.05})`);
  buf = frameRgb(await exportNow(b, 'tb.mp4'), 1, W, H);
  const top = meanRgb(buf, W, H, 0.2, 0.1, 0.8, 0.4), bot = meanRgb(buf, W, H, 0.2, 0.6, 0.8, 0.9), seam = meanRgb(buf, W, H, 0.3, 0.497, 0.7, 0.503);
  // Cell corner at (gap·H/W, gap) = 14.4 px; radius 5 % of the cell height ≈ 11 px. One px inside the corner is outside the arc.
  const corner = meanRgb(buf, W, H, 15 / W, 15 / H, 17 / W, 17 / H), edge = meanRgb(buf, W, H, 0.45, 18 / H, 0.55, 20 / H);
  check(sameRgb(top, [255, 0, 0], 20) && sameRgb(bot, [0, 0, 255], 20), 'layout: top and bottom: red above, blue below', JSON.stringify([top, bot]));
  check(seam.every((v) => v < 30), 'layout: the gap between the cells shows the background', JSON.stringify(seam));
  check(corner[0] < 110 && edge[0] > 200, 'layout: rounded corners show the background at the cell corner (the straight edge stays red)', JSON.stringify({ corner, edge }));
  // Grid of four: add green and yellow on overlays at the same time.
  await E(`(()=>{ app.addMediaClip(${M('green.mp4')},'ov1',0); app.addMediaClip(${M('yellow.mp4')},'ov1',0); app.select(app.project.clips.map(c=>c.id)); })()`);
  await sleep(200);
  check(await E(`app.project.clips.filter(c=>c.start<0.01).length`) === 4, 'layout: four clips play from 0 s');
  await E(`app.applyLayout('grid',{gap:0,r:0})`);
  buf = frameRgb(await exportNow(b, 'grid.mp4'), 1, W, H);
  const q = [[0.05, 0.05, 0.45, 0.45], [0.55, 0.05, 0.95, 0.45], [0.05, 0.55, 0.45, 0.95], [0.55, 0.55, 0.95, 0.95]].map((bx) => meanRgb(buf, W, H, ...bx));
  const order = await E(`app.lastLayout.ids.map(id=>app.media(app.clip(id).media).name)`);
  const COL = { 'red.mp4': [255, 0, 0], 'blue.mp4': [0, 0, 255], 'green.mp4': [0, 255, 0], 'yellow.mp4': [255, 255, 0] };
  check(order.length === 4 && order[0] === 'red.mp4' && q.every((m, i) => sameRgb(m, COL[order[i]], 24)), 'layout: grid of four: each quarter of the export shows its clip (main first)', JSON.stringify({ order, q }));
  // The square yellow clip covers its 16:9 cell (cropped, no bars).
  const yi = order.indexOf('yellow.mp4');
  const yb = [[0.01, 0.01, 0.06, 0.06], [0.51, 0.01, 0.56, 0.06], [0.01, 0.51, 0.06, 0.56], [0.51, 0.51, 0.56, 0.56]][yi];
  check(sameRgb(meanRgb(buf, W, H, ...yb), [255, 255, 0], 30), 'layout: a square clip fills its cell edge to edge', JSON.stringify(meanRgb(buf, W, H, ...yb)));
  // The preview selects by cell: a click on the lower right quarter picks that clip.
  await E(`app.select([])`); await sleep(100);
  const hit = await E(`(()=>{ const cv=app.layout.stage.querySelector('canvas'); const r=cv.getBoundingClientRect(); return {x:r.left+r.width*0.8, y:r.top+r.height*0.8} })()`);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...hit, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...hit, button: 'left', clickCount: 1 });
  await sleep(200);
  check(await E(`app.sel.size===1 && app.media(app.clip([...app.sel][0]).media).name`) === order[3], 'layout: clicking a cell in the preview selects the clip in it', String(await E(`[...app.sel].map(id=>app.media(app.clip(id).media).name)`)));
  // Full frame again, and undo.
  await E(`app.clearLayout(app.project.clips.map(c=>c.id))`);
  check(await E(`app.project.clips.every(c=>!c.box)`), 'layout: “Full frame again” removes the cells');
  await E(`app.undo()`);
  check(await E(`app.project.clips.filter(c=>c.box).length`) === 4, 'layout: undo brings the grid back');
  // One clip alone: it takes the first cell and says the other is empty.
  await E(`(()=>{ app.edit(p=>{ p.clips=p.clips.filter(c=>c.track==='main'); p.clips[0].box=null; }); window.__toasts=[]; app.select([app.project.clips[0].id]); })()`);
  await sleep(200);
  await E(`document.querySelector('.ed-video-laybtn[data-layout="lr"]').click()`);
  check(/1 cell is empty/.test(await E(`window.__toasts.join(' ')`)), 'layout: a clip alone is told the other cell is empty', await E(`window.__toasts.join(' ')`));
  // Project files: cells are kept, nonsense is cleaned.
  const keep = await E(`app.project.clips[0].box`);
  const san = await E(`(()=>{ const q=JSON.parse(JSON.stringify(app.project)); q.clips.push({...q.clips[0], id:'cX', box:{x:-3,y:'a',w:9,h:0}}, {...q.clips[0], id:'cY', box:{x:0.9,y:0.9,w:0.5,h:0.5}});
    const s=V.sanitizeProject(q); return s.clips.map(c=>c.box) })()`);
  check(san[0] && JSON.stringify(san[0]) === JSON.stringify(keep) && san.slice(1).every((x) => !x || (x.x + x.w <= 1 + 1e-12 && x.y + x.h <= 1 + 1e-12 && x.w >= 0.02)), 'layout: project files keep cells and clamp nonsense ones inside the frame', JSON.stringify(san));
});

console.log(`\n${R.passes} passed, ${R.fails} failed (${Math.round((Date.now() - T0) / 1000)} s)`);
process.exit(R.fails ? 1 : 0);
