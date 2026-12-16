// Low-level checks of the video editor helpers (demux, decode, mux) in headless Chrome.
// node site/scripts/dev/video-editor-lowlevel.mjs <fixtures dir> <out dir>   (server on :8103)
import fs from 'node:fs'; import path from 'node:path';
import { launch } from './video-editor-cdp.mjs';
const [,, fx, out] = process.argv;
const b = await launch();
await b.send('Page.navigate', { url: (process.env.BASE || 'http://localhost:8103/') }); await new Promise((r) => setTimeout(r, 1500));
await b.ev(`(async()=>{for(const f of ['video-media','video-mux','video-core','video-export']){await new Promise((res,rej)=>{const s=document.createElement('script');s.src='editors/'+f+'.js';s.onload=res;s.onerror=rej;document.head.append(s)})}})()`);
for (const f of ['a.mp4', 'b.webm', 'hevc.mp4', 'a.mkv']) {
  const b64 = fs.readFileSync(path.join(fx, f)).toString('base64');
  await b.ev(`window.__fx=window.__fx||{};window.__fx[${JSON.stringify(f)}]=new File([Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0))],${JSON.stringify(f)});1`);
}
const res = await b.ev(`(async()=>{const V=OXI_VIDEO;const o={};
for (const f of ['a.mp4','b.webm','hevc.mp4','a.mkv']) { const d=await V.demux(__fx[f]); o[f]={kind:d&&d.kind,codec:d&&d.video&&d.video.codec,name:d&&d.videoCodecName,n:d&&d.video&&d.video.samples.length,first:d&&d.video&&d.video.samples.slice(0,4).map(s=>[+s.pts.toFixed(4),s.key])}; 
  if (d&&d.video&&await V.DecoderSource.supported(d.video)) { const src=new V.DecoderSource(__fx[f],{...d.video,bytes:d.bytes}); const ts=[]; for (const t of [0,0.5,1.0,1.01,2.5,1.2,4.0]) { const fr=await src.frameAt(t); ts.push(fr? +(fr.timestamp/1e6).toFixed(3):null);} src.close(); o[f].frames=ts; } }
// encode 2 s at 30 fps 640x360 H.264 + AAC and mux
const W=640,H=360,fps=30; const pick=await V.pickCodecs('mp4',W,H,fps,2e6,128000); o.pick=pick&&[pick.video.codec,pick.audio&&pick.audio.codec];
o.delay=await V.measureDelay(pick.audio);const mux=new V.Mp4Muxer({video:{codec:pick.video.codec,width:W,height:H},audio:{codec:pick.audio.codec,sampleRate:48000,channels:2,duration:2,priming:o.delay}});
const ae=new AudioEncoder({output:(c,m)=>mux.addAudio(c,m),error:e=>o.aerr=String(e)}); ae.configure(pick.audio);
for(let i=0;i<100;i++){const n=960;const d=new Float32Array(n*2);for(let k=0;k<n;k++){d[k]=d[k+n]=0.3*Math.sin(2*Math.PI*440*(i*n+k)/48000)};const ad=new AudioData({format:'f32-planar',sampleRate:48000,numberOfFrames:n,numberOfChannels:2,timestamp:Math.round(i*n/48*1000),data:d});ae.encode(ad);ad.close()} await ae.flush();
const ve=new VideoEncoder({output:(c,m)=>mux.addVideo(c,m),error:e=>o.verr=String(e)}); ve.configure(pick.video);
const cv=new OffscreenCanvas(W,H);const g=cv.getContext('2d');
for(let i=0;i<60;i++){g.fillStyle='hsl('+(i*6)+',70%,50%)';g.fillRect(0,0,W,H);g.fillStyle='#fff';g.font='60px sans-serif';g.fillText('frame '+i,50,200);const vf=new VideoFrame(cv,{timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)});ve.encode(vf,{keyFrame:i%30===0});vf.close()} await ve.flush();
const blob=mux.finish(); const bytes=new Uint8Array(await blob.arrayBuffer()); let s=''; for(let i=0;i<bytes.length;i+=8192) s+=String.fromCharCode(...bytes.subarray(i,i+8192)); o.mp4=btoa(s);
// webm
const pw=await V.pickCodecs('webm',W,H,fps,2e6,128000); o.pickw=[pw.video.codec,pw.audio&&pw.audio.codec];
const mw=new V.WebmMuxer({video:{codec:pw.video.codec,width:W,height:H},audio:{codec:'opus',sampleRate:48000,channels:2}});
const ae2=new AudioEncoder({output:(c,m)=>mw.addAudio(c,m),error:e=>o.aerr2=String(e)}); ae2.configure(pw.audio);
for(let i=0;i<100;i++){const n=960;const d=new Float32Array(n*2);for(let k=0;k<n;k++){d[k]=d[k+n]=0.3*Math.sin(2*Math.PI*440*(i*n+k)/48000)};const ad=new AudioData({format:'f32-planar',sampleRate:48000,numberOfFrames:n,numberOfChannels:2,timestamp:Math.round(i*n/48*1000),data:d});ae2.encode(ad);ad.close()} await ae2.flush();
const ve2=new VideoEncoder({output:(c,m)=>mw.addVideo(c,m),error:e=>o.verr2=String(e)}); ve2.configure(pw.video);
for(let i=0;i<60;i++){g.fillStyle='hsl('+(i*6)+',70%,50%)';g.fillRect(0,0,W,H);const vf=new VideoFrame(cv,{timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)});ve2.encode(vf,{keyFrame:i%30===0});vf.close()} await ve2.flush();
const b2=new Uint8Array(await mw.finish().arrayBuffer()); s=''; for(let i=0;i<b2.length;i+=8192) s+=String.fromCharCode(...b2.subarray(i,i+8192)); o.webm=btoa(s);
return o})()`);
fs.writeFileSync(path.join(out, 'll.mp4'), Buffer.from(res.mp4, 'base64')); fs.writeFileSync(path.join(out, 'll.webm'), Buffer.from(res.webm, 'base64'));
delete res.mp4; delete res.webm;
console.log(JSON.stringify(res, null, 1)); console.log(b.logs.join('\n'));
b.close(); process.exit(0);
