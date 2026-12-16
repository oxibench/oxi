// UI checks of the video editor: sample project, playback, autosave restore, MKV/HEVC import,
// the real-time MediaRecorder fallback, and screenshots at 1440 and 390 px in both themes.
//   node site/scripts/dev/video-editor-ui.mjs <fixtures dir> <out dir>      (server on :8103)
import fs from 'node:fs'; import path from 'node:path';
import { launch } from './video-editor-cdp.mjs';
const [,, fx, out] = process.argv;
const BASE = process.env.BASE || 'http://localhost:8103/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = {};
const MOUNT = (pre = '') => `(async()=>{ ${pre}
  const m=document.createElement('div'); m.className='sx-editor-mount'; m.style.cssText='position:fixed;inset:0;z-index:9999;height:100dvh;background:var(--bg-canvas)'; document.body.append(m);
  window.__toasts=[]; window.__dl=[];
  const ctx={file:window.__ctxFile||null,onCleanup(){},download(blob,name){window.__dl.push({name,size:blob.size,type:blob.type})},toast(t,k){window.__toasts.push((k?k+': ':'')+t)}};
  const open=await window.OXI_LOAD_EDITOR('video'); window.__cleanup=open(m,ctx);
  for(let i=0;i<100&&!window.__oxiVideoApp;i++) await new Promise(r=>setTimeout(r,50)); return 1})()`;
async function waitFor(b, expr, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await b.ev(expr)) return true; await sleep(200); } return false; }
async function injectFile(b, name, varName) {
  const b64 = fs.readFileSync(path.join(fx, name)).toString('base64');
  await b.ev(`window.${varName}=new File([Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0))],${JSON.stringify(name)},{type:${JSON.stringify(name.endsWith('.mkv') ? 'video/x-matroska' : 'video/mp4')}});1`);
}

// 1. Sample project, playback, screenshots at 1440 (dark + light), restore after reload.
{
  const b = await launch({ width: 1440, height: 900, dark: true });
  await b.send('Page.navigate', { url: BASE }); await sleep(1500);
  await b.ev(`indexedDB.deleteDatabase('oxi-video-editor');document.documentElement.dataset.theme='dark';1`);
  await b.ev(MOUNT());
  await sleep(500);
  await b.ev(`[...document.querySelectorAll('.ed-video-empty button')].find(x=>/sample/i.test(x.textContent)).click();1`);
  report.sampleReady = await waitFor(b, `(()=>{const a=window.__oxiVideoApp;return a.project.clips.length>=5 && a.project.media.every(m=>a.rtOf(m.id)?.status==='ready')})()`, 60000);
  await sleep(2500);
  report.sample = await b.ev(`(()=>{const a=window.__oxiVideoApp;return {dur:+a.duration().toFixed(2),clips:a.project.clips.map(c=>c.type+':'+c.track+(c.trans?':'+c.trans.type:'')),media:a.project.media.map(m=>m.name)}})()`);
  // Play for 1.5 s and check the clock, the canvas and that video elements are playing.
  await b.ev(`window.__oxiVideoApp.seek(0);window.__oxiVideoApp.togglePlay();1`);
  await sleep(1500);
  report.playback = await b.ev(`(()=>{const a=window.__oxiVideoApp; const c=document.querySelector('.ed-video-canvas'); const g=c.getContext('2d'); const d=g.getImageData(c.width/2|0,c.height/3|0,1,1).data; return {t:+a.t.toFixed(2),playing:a.playing,pixel:[...d].slice(0,3),audio:a.audioCtx().state}})()`);
  await b.ev(`window.__oxiVideoApp.togglePlay();window.__oxiVideoApp.seek(5.2);1`);
  await sleep(800);
  await b.ev(`window.__oxiVideoApp.select([window.__oxiVideoApp.project.clips.find(c=>c.type==='video').id]);1`);
  await sleep(400);
  await b.shot(path.join(out, 'ui-1440-dark.png'));
  await b.ev(`document.documentElement.dataset.theme='light';1`); await sleep(400);
  await b.ev(`window.__oxiVideoApp.dirty=true;window.__oxiVideoApp.emit('change',{});1`); await sleep(300);
  await b.shot(path.join(out, 'ui-1440-light.png'));
  // Export dialog screenshot.
  await b.ev(`window.__oxiVideoApp.openExport();1`); await sleep(1500);
  await b.shot(path.join(out, 'ui-1440-light-export.png'));
  await b.ev(`document.querySelector('.ed-video-export').close();window.__oxiVideoApp.openShortcuts();1`); await sleep(300);
  await b.shot(path.join(out, 'ui-1440-light-shortcuts.png'));
  await b.ev(`document.querySelector('.ed-video-kbd').close();1`);
  const before = await b.ev(`JSON.stringify(window.__oxiVideoApp.project.clips.map(c=>c.id))`);
  await sleep(900); // autosave debounce
  await b.ev(`window.__cleanup();1`); await sleep(300);
  await b.send('Page.navigate', { url: BASE }); await sleep(1500);
  await b.ev(MOUNT());
  report.restored = await waitFor(b, `(()=>{const a=window.__oxiVideoApp;return a.project.clips.length>=5 && a.project.media.every(m=>a.rtOf(m.id)?.status==='ready')})()`, 30000);
  report.restoredSame = (await b.ev(`JSON.stringify(window.__oxiVideoApp.project.clips.map(c=>c.id))`)) === before;
  report.restoreToasts = await b.ev(`window.__toasts`);
  report.console1 = b.logs.filter((l) => !/\[(log|info|debug)\]/.test(l));
  b.close();
}

// 2. Phone, 390 px: dark and light, sheet open.
for (const theme of ['dark', 'light']) {
  const b = await launch({ width: 390, height: 844, mobile: true, dark: theme === 'dark' });
  await b.send('Page.navigate', { url: BASE }); await sleep(1500);
  await b.ev(`document.documentElement.dataset.theme='${theme}';1`);
  await b.ev(MOUNT());
  await sleep(400);
  await b.shot(path.join(out, `ui-390-${theme}-empty.png`));
  await b.ev(`window.__oxiVideoApp.loadSample();1`);
  await waitFor(b, `(()=>{const a=window.__oxiVideoApp;return a.project.clips.length>=5 && a.project.media.every(m=>a.rtOf(m.id)?.status==='ready')})()`, 60000);
  await sleep(2500);
  await b.ev(`window.__oxiVideoApp.seek(1.2);1`); await sleep(500);
  await b.shot(path.join(out, `ui-390-${theme}.png`));
  report[`overflow390${theme}`] = await b.ev(`document.documentElement.scrollWidth > window.innerWidth || [...document.querySelectorAll('.ed-video *')].filter(e=>{const r=e.getBoundingClientRect(); return r.right>window.innerWidth+1 && getComputedStyle(e).position!=='fixed' && !e.closest('.ed-video-tl-scroll') && r.width>0 && !e.closest('.ed-video-left,.ed-video-right')}).map(e=>e.className).slice(0,8)`);
  await b.ev(`window.__oxiVideoApp.select([window.__oxiVideoApp.project.clips.find(c=>c.type==='text').id]);[...document.querySelectorAll('.ed-video-pbtn')].find(x=>x.textContent.trim()==='Edit').click();1`);
  await sleep(500);
  await b.shot(path.join(out, `ui-390-${theme}-sheet.png`));
  report[`console390${theme}`] = b.logs.filter((l) => !/\[(log|info|debug)\]/.test(l));
  b.close();
}

// 3. MKV (H.264 in Matroska) and HEVC MP4 import.
{
  const b = await launch({ width: 1280, height: 800 });
  await b.send('Page.navigate', { url: BASE }); await sleep(1500);
  await b.ev(`indexedDB.deleteDatabase('oxi-video-editor');1`);
  await injectFile(b, 'a.mkv', '__mkv'); await injectFile(b, 'hevc.mp4', '__hevc');
  await b.ev(MOUNT());
  await b.ev(`window.__oxiVideoApp.importFiles([window.__mkv, window.__hevc]);1`);
  await waitFor(b, `window.__oxiVideoApp.project.media.every(m=>['ready','error'].includes(window.__oxiVideoApp.rtOf(m.id)?.status))&&window.__oxiVideoApp.project.media.length===2`, 90000);
  report.containers = await b.ev(`window.__oxiVideoApp.project.media.map(m=>{const r=window.__oxiVideoApp.rtOf(m.id);return {name:m.name,status:r.status,converted:m.converted||null,w:m.width,h:m.height,dur:m.duration,error:r.error||null}})`);
  report.engineRemux = await b.ev(`(async()=>{const t0=performance.now(); const f=await window.__oxiVideoApp.engineRemux(window.__mkv,'mp4'); const v=document.createElement('video'); v.src=URL.createObjectURL(f); await new Promise((r,j)=>{v.onloadedmetadata=r;v.onerror=()=>j(new Error('no play'))}); return {name:f.name,size:f.size,duration:v.duration,w:v.videoWidth,ms:Math.round(performance.now()-t0)}})()`).catch((e) => String(e));
  report.console3 = b.logs.filter((l) => !/\[(log|info|debug)\]/.test(l));
  b.close();
}

// 4. No WebCodecs: the real-time MediaRecorder export.
{
  const b = await launch({ width: 1280, height: 800 });
  await b.send('Page.navigate', { url: BASE }); await sleep(1500);
  await b.ev(`indexedDB.deleteDatabase('oxi-video-editor');1`);
  await injectFile(b, 'a.mp4', '__a');
  await b.ev(MOUNT(`window.__ctxFile=window.__a;`));
  await waitFor(b, `(()=>{const a=window.__oxiVideoApp;return a.project.clips.length===1 && a.rtOf(a.project.media[0].id)?.audio})()`, 30000);
  await b.ev(`window.VideoEncoder=undefined;1`); // pickCodecs now reports no encoder
  await b.ev(`(()=>{const a=window.__oxiVideoApp; a.seek(1); a.setLoop('in'); a.seek(3); a.setLoop('out'); return 1})()`);
  await b.ev(`window.__oxiVideoApp.openExport();1`); await sleep(1500);
  await b.ev(`[...document.querySelectorAll('.ed-video-export .sx-seg button')].find(x=>x.textContent==='WebM').click();1`); await sleep(200);
  await b.ev(`[...document.querySelectorAll('.ed-video-export .sx-seg button')].find(x=>x.textContent.startsWith('Loop range')).click();1`); await sleep(200);
  report.fallbackSummary = await b.ev(`document.querySelector('.ed-video-summary').innerText`);
  await b.shot(path.join(out, 'ui-fallback-dialog.png'));
  await b.ev(`document.querySelector('.ed-video-export .btn--primary').click();1`);
  await waitFor(b, `!!window.__oxiVideoApp.lastExport || !!document.querySelector('.ed-video-exstatus .ed-video-err')`, 30000);
  report.fallbackStatus = await b.ev(`document.querySelector('.ed-video-exstatus').innerText`);
  const b64 = await b.ev(`(async()=>{const e=window.__oxiVideoApp.lastExport; if(!e) return null; const u=new Uint8Array(await e.blob.arrayBuffer()); let s=''; for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode(...u.subarray(i,i+8192)); return btoa(s)})()`);
  if (b64) fs.writeFileSync(path.join(out, 'fallback.webm'), Buffer.from(b64, 'base64'));
  report.console4 = b.logs.filter((l) => !/\[(log|info|debug)\]/.test(l));
  b.close();
}
fs.writeFileSync(path.join(out, 'ui-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
process.exit(0);
