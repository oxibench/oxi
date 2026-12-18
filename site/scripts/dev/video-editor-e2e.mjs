// End-to-end check of the video editor in headless Chrome for Testing.
//   PORT=8103 node site/scripts/serve.mjs &
//   node site/scripts/dev/video-editor-e2e.mjs [fixtures dir with a.mp4 b.webm pic.png music.mp3] [out dir]
// Without arguments it makes the fixtures (ffmpeg) and the output folder in the OS temp folder and removes
// them at exit; then it also runs video-editor-verify.mjs on its own exports. Exit code 1 on any failure.
// Imports through the real file picker, edits with real pointer and key events, exports MP4,
// WebM, GIF and PNG, writes them to <out dir> and prints a JSON report; ffprobe checks are done
// by the caller (see video-editor-verify.sh in the report).
import fs from 'node:fs'; import path from 'node:path';
import { launch } from './video-editor-cdp.mjs';
import { fixtureDir, workDir } from './editors-fixtures.mjs';
const fx = fixtureDir(process.argv[2], 'video-e2e', ['a.mp4', 'b.webm', 'pic.png', 'music.mp3']);
const out = workDir(process.argv[3], 'video-e2e');
const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8103}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = {};

async function mountEditor(b, { theme = 'dark' } = {}) {
  await b.send('Page.navigate', { url: BASE }); await sleep(1800);
  await b.ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};1`);
  await b.ev(`(async()=>{
    const m=document.createElement('div'); m.className='sx-editor-mount'; m.style.cssText='position:fixed;inset:0;z-index:9999;height:100dvh;background:var(--bg-canvas)'; document.body.append(m);
    window.__toasts=[]; window.__dl=[];
    const ctx={file:null,onCleanup(){},download(blob,name){window.__dl.push({name,size:blob.size,type:blob.type})},toast(t,k){window.__toasts.push((k?k+': ':'')+t)}};
    const open=await window.OXI_LOAD_EDITOR('video'); window.__cleanup=open(m,ctx);
    for(let i=0;i<100&&!window.__oxiVideoApp;i++) await new Promise(r=>setTimeout(r,50));
    return !!window.__oxiVideoApp })()`);
  await sleep(600);
}
const center = async (b, sel, idx = 0) => b.ev(`(()=>{const e=document.querySelectorAll(${JSON.stringify(sel)})[${idx}]; if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height}})()`);
async function click(b, x, y) {
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function drag(b, x0, y0, x1, y1, steps = 12) {
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1, buttons: 1 });
  for (let i = 1; i <= steps; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, button: 'left', buttons: 1 }); await sleep(16); }
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
  await sleep(150);
}
async function key(b, k, mods = 0) {
  const code = k.length === 1 ? 'Key' + k.toUpperCase() : k;
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text: k.length === 1 && !mods ? k : undefined, modifiers: mods });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers: mods });
  await sleep(120);
}
async function clickText(b, sel, text) {
  const p = await b.ev(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.textContent.trim()===${JSON.stringify(text)}||x.getAttribute('aria-label')===${JSON.stringify(text)}); if(!e) return null; e.scrollIntoView({block:'nearest'}); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (!p) throw new Error(`not found: ${sel} "${text}"`);
  await click(b, p.x, p.y); await sleep(200);
}
const state = (b) => b.ev(`(()=>{const a=window.__oxiVideoApp,V=OXI_VIDEO;return {dur:a.duration(),t:a.t,settings:a.project.settings,tracks:a.project.tracks.map(t=>t.id+':'+t.kind),clips:a.project.clips.map(c=>({id:c.id,type:c.type,track:c.track,start:+c.start.toFixed(3),in:+c.in.toFixed(3),out:+c.out.toFixed(3),end:+V.clipEnd(c).toFixed(3),name:c.media?a.media(c.media).name:(c.text&&c.text.content),trans:c.trans&&c.trans.type})),sel:[...a.sel]}})()`);

async function saveExport(b, file) {
  const n = await b.ev(`(async()=>{const e=window.__oxiVideoApp.lastExport; const u=new Uint8Array(await e.blob.arrayBuffer()); window.__chunks=[]; for(let i=0;i<u.length;i+=1<<20){let s='';const c=u.subarray(i,i+(1<<20));for(let k=0;k<c.length;k+=8192)s+=String.fromCharCode(...c.subarray(k,k+8192));window.__chunks.push(btoa(s))} return window.__chunks.length})()`);
  const bufs = [];
  for (let i = 0; i < n; i++) bufs.push(Buffer.from(await b.ev(`window.__chunks[${i}]`), 'base64'));
  fs.writeFileSync(file, Buffer.concat(bufs));
  return b.ev(`(()=>{const e=window.__oxiVideoApp.lastExport;return {name:e.name,seconds:+e.seconds.toFixed(2),duration:+e.duration.toFixed(3),size:e.blob.size,type:e.blob.type}})()`);
}
async function runExport(b, fmt, opts = {}) {
  await b.ev(`window.__oxiVideoApp.lastExport=null;1`);
  await key(b, 'e', 4 /* meta */);
  for (let i = 0; i < 40; i++) { if (await b.ev(`!!document.querySelector('.ed-video-export .ed-video-dlg-body')`)) break; await sleep(100); }
  await clickText(b, '.ed-video-export .sx-seg button', { mp4: 'MP4', webm: 'WebM', gif: 'GIF', png: 'PNG frame' }[fmt]);
  if (opts.quality) await clickText(b, '.ed-video-export .sx-seg button', opts.quality);
  if (opts.range) await clickText(b, '.ed-video-export .sx-seg button', opts.range);
  const summary = await b.ev(`document.querySelector('.ed-video-summary')?.innerText`);
  await clickText(b, '.ed-video-export .btn--primary', 'Export');
  const t0 = Date.now();
  for (let i = 0; i < 1200; i++) { if (await b.ev(`!!(window.__oxiVideoApp.lastExport)`)) break; const err = await b.ev(`document.querySelector('.ed-video-exstatus .ed-video-err')?.innerText||''`); if (err) throw new Error(err); await sleep(250); }
  const status = await b.ev(`document.querySelector('.ed-video-exstatus')?.innerText`);
  const info = await saveExport(b, path.join(out, `export.${fmt}`));
  await b.ev(`document.querySelector('.ed-video-export').close();1`);
  return { summary, status, wall: (Date.now() - t0) / 1000, ...info };
}

const b = await launch({ width: 1440, height: 900, dark: true });
try {
  await mountEditor(b);
  await b.shot(path.join(out, 'e2e-0-empty-1440-dark.png'));
  // Import through the real <input type=file>.
  const { root } = await b.send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.ed-video input[type=file]' });
  await b.send('DOM.setFileInputFiles', { nodeId, files: ['a.mp4', 'b.webm', 'pic.png', 'music.mp3'].map((f) => path.resolve(fx, f)) });
  for (let i = 0; i < 120; i++) {
    const ready = await b.ev(`(()=>{const a=window.__oxiVideoApp; const ms=a.project.media; return ms.length===4 && ms.every(m=>{const r=a.rtOf(m.id); return r&&r.status==='ready'&&(m.kind!=='video'||m.hasAudio!==undefined)&&(m.kind==='image'||r.peaks)}) && a.project.clips.length===4})()`);
    if (ready) break; await sleep(250);
  }
  await sleep(800);
  report.afterImport = await state(b);
  report.media = await b.ev(`window.__oxiVideoApp.project.media.map(m=>({name:m.name,kind:m.kind,dur:+(m.duration||0).toFixed(3),w:m.width,h:m.height,audio:m.hasAudio,thumbs:window.__oxiVideoApp.rtOf(m.id).thumbs.length}))`);
  await b.shot(path.join(out, 'e2e-1-imported.png'));

  // Arrange: the picker imports a.mp4, b.webm, pic.png in that order; drag pic.png (3rd main clip) before b.webm (2nd).
  const main = () => b.ev(`OXI_VIDEO.mainClips(window.__oxiVideoApp.project).map(c=>({id:c.id,name:window.__oxiVideoApp.media(c.media).name}))`);
  let m = await main();
  const pB = await center(b, `.ed-video-clip[data-clip="${m[2].id}"]`);
  const pPic = await center(b, `.ed-video-clip[data-clip="${m[1].id}"]`);
  await drag(b, pB.x, pB.y, pPic.l + 4, pB.y);
  m = await main();
  report.afterArrange = m.map((x) => x.name);

  // Trim: drag the right edge of a.mp4 one second to the left.
  const pps = await b.ev(`window.__oxiVideoApp.pps`);
  const pA = await center(b, `.ed-video-clip[data-clip="${m[0].id}"]`);
  await drag(b, pA.r - 3, pA.y, pA.r - 3 - pps * 1.0, pA.y);
  report.afterTrim = (await state(b)).clips.filter((c) => c.track === 'main').map((c) => [c.name, c.in, c.out]);

  // Split a.mp4 at 2 s with the S key.
  await b.ev(`window.__oxiVideoApp.select([]);window.__oxiVideoApp.seek(2);1`);
  await key(b, 's');
  report.afterSplit = (await state(b)).clips.filter((c) => c.track === 'main').map((c) => [c.name, c.start, c.in, c.out]);

  // Crossfade: select the third main clip by start time (pic.png, after the split), Transitions tab, Crossfade.
  m = await main();
  const pB2 = await center(b, `.ed-video-clip[data-clip="${m[2].id}"]`);
  await click(b, pB2.x, pB2.y + 8);
  await clickText(b, '.ed-video-tab', 'Transitions');
  await clickText(b, '.ed-video-transbtn', 'Crossfade');
  report.afterTransition = (await state(b)).clips.filter((c) => c.track === 'main').map((c) => [c.name, c.start, c.end, c.trans]);

  // Text overlay: playhead at 1 s, T, type text.
  await b.ev(`window.__oxiVideoApp.select([]);window.__oxiVideoApp.seek(1);1`);
  await key(b, 't');
  const ta = await center(b, '.ed-video-textarea');
  await click(b, ta.x, ta.y);
  await b.ev(`document.querySelector('.ed-video-textarea').select();1`);
  await b.send('Input.insertText', { text: 'Oxibench export test' });
  await b.ev(`document.querySelector('.ed-video-textarea').dispatchEvent(new Event('change'));document.activeElement.blur();1`);
  report.text = (await state(b)).clips.filter((c) => c.type === 'text');

  // Speed, look and flip on b.webm through the inspector API (exercises the time-stretch and filters on export).
  await b.ev(`(()=>{const a=window.__oxiVideoApp; const c=a.project.clips.find(x=>x.media&&a.media(x.media).name==='b.webm'); a.edit(p=>{const x=p.clips.find(y=>y.id===c.id); x.speed=1.5; x.brightness=1.15; x.saturation=1.3; x.flipH=true; x.afadeOut=0.5; x.vfadeOut=0.5;}); return 1})()`);
  // 9:16.
  await clickText(b, '.ed-video-tab', 'Project');
  await clickText(b, '.ed-video-left .sx-seg button', '9:16');
  await sleep(400);
  report.settings = (await state(b)).settings;
  // Undo / redo round trip.
  await key(b, 'z', 4); const undone = (await state(b)).settings.aspect;
  await key(b, 'z', 4 | 8); const redone = (await state(b)).settings.aspect;
  report.undoRedo = { undone, redone };
  await b.ev(`window.__oxiVideoApp.seek(1.5);1`); await sleep(500);
  await b.shot(path.join(out, 'e2e-2-edited-1440-dark.png'));
  report.final = await state(b);

  // Reference frames for the text check: with and without the text clip.
  const tt = report.final.clips.find((c) => c.type === 'text');
  const tMid = +(tt.start + 1.2).toFixed(3);
  report.textTime = tMid;
  for (const [name, hide] of [['ref-with', false], ['ref-without', true]]) {
    const b64 = await b.ev(`(async()=>{const a=window.__oxiVideoApp,V=OXI_VIDEO; const p=JSON.parse(JSON.stringify(a.project)); if(${hide}) p.clips=p.clips.filter(c=>c.type!=='text'); const {W,H}=V.dims(p.settings,720); const blob=await V.exportFrame({project:p,media:(id)=>a.rtOf(id),audioOf:(id)=>a.rtOf(id)?.audio,bufferFor:(c)=>a.player.exportBuffer(c)},${tMid},W,H); const u=new Uint8Array(await blob.arrayBuffer()); let s=''; for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192)); return btoa(s)})()`);
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(b64, 'base64'));
  }

  // Exports.
  report.exportMp4 = await runExport(b, 'mp4');
  report.exportWebm = await runExport(b, 'webm');
  await b.ev(`(()=>{const a=window.__oxiVideoApp; a.seek(0.5); a.setLoop('in'); a.seek(3.0); a.setLoop('out'); a.seek(1.5); return 1})()`);
  report.exportGif = await runExport(b, 'gif', { range: 'Loop range 0:00–0:03' }).catch((e) => ({ error: String(e) }));
  report.exportPng = await runExport(b, 'png');
  report.dl = await b.ev(`window.__dl`);
  report.toasts = await b.ev(`window.__toasts`);
} catch (e) {
  report.error = String(e && e.stack || e);
  await b.shot(path.join(out, 'e2e-error.png')).catch(() => {});
}
report.console = b.logs.filter((l) => !/\[(log|info|debug)\]/.test(l));
fs.writeFileSync(path.join(out, 'e2e-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));

// What the report has to show. (The files themselves are checked with ffprobe by video-editor-verify.mjs.)
let passes = 0, fails = 0;
const check = (ok, what, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra ? '  ' + extra : ''}`); };
const names = (a) => (a || []).map((c) => (Array.isArray(c) ? c[0] : c));
check(!report.error, 'the run finished without a script error', report.error || '');
check((report.media || []).length === 4 && report.media.every((m) => m.kind === 'image' || m.dur > 2), 'four files import with their durations', JSON.stringify((report.media || []).map((m) => [m.name, m.dur])));
check(report.media && report.media.filter((m) => m.kind !== 'audio').every((m) => m.thumbs > 0), 'video and image clips have thumbnails');
check(JSON.stringify(report.afterArrange) === JSON.stringify(['a.mp4', 'pic.png', 'b.webm']), 'dragging pic.png onto b.webm reorders the main track', JSON.stringify(report.afterArrange));
check((report.afterTrim || []).find((c) => c[0] === 'a.mp4')?.[2] === 3, 'dragging the right edge of a.mp4 trims one second', JSON.stringify(report.afterTrim));
check(names(report.afterSplit).filter((n) => n === 'a.mp4').length === 2, 'S splits a.mp4 into two clips at the playhead', JSON.stringify(report.afterSplit));
check((report.afterTransition || []).some((c) => c[3] === 'crossfade'), 'the Crossfade button sets a crossfade on the selected clip', JSON.stringify(report.afterTransition));
check((report.text || []).length === 1 && report.text[0].name === 'Oxibench export test', 'T adds a text clip with the typed text');
check(report.settings?.aspect === '9:16' && report.undoRedo?.undone === '16:9' && report.undoRedo?.redone === '9:16', 'the 9:16 button sets the aspect; Ctrl+Z / Ctrl+Shift+Z undo and redo it', JSON.stringify(report.undoRedo));
for (const [k, type] of [['exportMp4', 'video/mp4'], ['exportWebm', 'video/webm'], ['exportGif', 'image/gif'], ['exportPng', 'image/png']]) {
  const x = report[k] || {};
  check(!x.error && x.type === type && x.size > 1000, `${k.slice(6).toUpperCase()} export finishes`, x.error || `${x.name} ${x.size} bytes`);
}
check((report.dl || []).length === 4, 'four files were handed to the download hook', JSON.stringify((report.dl || []).map((d) => d.name)));
check(report.console.length === 0, 'no console errors', report.console.join(' | '));
console.log(`\n${passes} passed, ${fails} failed`);
await b.close();
process.exit(fails ? 1 : 0);
