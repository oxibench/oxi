// The video editor's everyday-editing features (2026-12-20 round), driven through keys and the UI and checked
// in the project state, the exported files and the preview pixels:
//   keys      Premiere / CapCut shortcut parity: ⌘B split, Q / W trim to the playhead, ⌘C ⌘X ⌘V clips,
//             ⌥⌘V paste attributes, ⌥← → nudge (and reorder on the main track), \ fit
//   project   project files: save with media (a real ZIP, CRC-checked with unzip), open in a fresh session,
//             save without media and link the media again, hostile project files
//   export    “Made for” presets, platform length warnings, file size limit, blurred bars, size estimate
//   sound     loudness (BS.1770, checked against ffmpeg's ebur128), even out / normalize, level meter, export level
//   beats     beat detection (tempo and phase), beat markers, cut to the beat
//   proxy     720p preview copies of 4K clips: made in the background, faster seeks, never used for the export
//   phone     390×844 touch: fade dots with a finger, moving still works, transport and export dialog fit
//   looks     fade handles, blurred background and motion in the inspector, motion and word-by-word text in the
//             compositor, text preset and transition previews, caption animation, a faded export
//   node site/scripts/dev/video-editor-everyday.mjs [--only keys,project]     (server on PORT, default 8103)
// Fixtures are made with ffmpeg in a throwaway folder. Exit code 1 if a check fails.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { open, sleep, reporter, saveExport } from './video-editor-helpers.mjs';
import { scratchDir } from './editors-fixtures.mjs';

process.env.BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8103}/`;
const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',')) : null;
const run = (name) => !only || only.has(name);
const fx = scratchDir('video-everyday-fx');
const R = reporter(); const { check } = R;
const near = (a, b, t) => Math.abs(a - b) <= t;
const T0 = Date.now();
const META = 4, ALT = 1, SHIFT = 8;

/* ---------------- fixtures */
const ffm = (args, out) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, path.join(fx, out)], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`fixture ${out}: ${r.stderr}`); return path.join(fx, out); };
const sine = (f, d) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=48000`];
const F = {
  red: ffm(['-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=4:r=30', ...sine(440, 4), '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'red.mp4'),
  blue: ffm(['-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=3:r=30', ...sine(660, 3), '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'blue.mp4'),
  dot: ffm(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1'], 'dot.png'),
  music: ffm([...sine(330, 8), '-af', 'volume=2'], 'music.wav'),
  // Busy footage (moving test pattern with heavy grain): the encoder needs every bit it is given.
  loud: ffm(['-f', 'lavfi', '-i', 'color=c=green:s=320x180:d=6:r=30', ...sine(440, 6), '-af', 'volume=3', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest'], 'loud.mp4'),
  quiet: ffm([...sine(550, 6), '-af', 'volume=0.25'], 'quiet.wav'),
  // A kick drum at 100 BPM starting at 0.3 s, a quiet off-beat hat and a held note under it.
  drums: ffm(['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*55*mod(t-0.3,0.6))*exp(-18*mod(t-0.3,0.6))*gte(t,0.3)+0.12*(random(0)*2-1)*exp(-60*mod(t-0.6,0.6))*gte(t,0.6)+0.1*sin(2*PI*220*t)':s=48000:d=14"], 'drums.wav'),
  noise: ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=8:size=1280x720:rate=30', ...sine(440, 8), '-vf', 'noise=alls=40:allf=t', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], 'noise.mp4'),
};
const vinfo = (f) => {
  const j = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f], { encoding: 'utf8' }).stdout || '{}');
  const v = (j.streams || []).find((x) => x.codec_type === 'video');
  return { dur: Number(j.format && j.format.duration), w: v && v.width, h: v && v.height, size: Number(j.format && j.format.size) };
};
const frameRgb = (f, t, w, h) => spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 }).stdout;
/** Export through the dialog (already set up) and save the file; returns its path. */
async function exportNow(b, out) {
  await b.E(`document.querySelector('.ed-video-export .ed-video-dlg-foot .btn--primary').click()`);
  await b.waitFor(`window.__dl.length && app.lastExport && /Done in/.test(document.querySelector('.ed-video-exstatus')?.textContent||'')`, 120000, 'export done');
  // In 1 MB pieces: one big CDP message for a multi-megabyte file can stall the connection.
  return saveExport(b, path.join(fx, out));
}

/** A ZIP built here (stored or deflated entries; sizes can be faked) for the hostile project files. */
function zipOf(entries) {
  const parts = [], central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name); const raw = Buffer.from(e.data);
    const data = e.method === 8 ? zlib.deflateRawSync(raw) : raw;
    const size = e.fakeSize ?? raw.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.method || 0, 8);
    lh.writeUInt32LE(0, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.method || 0, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, name); off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** Open the editor and put red (main), blue (main), dot (overlay at 1 s) and music (audio) on the timeline. */
async function setup(o = {}) {
  const b = await open(o);
  await b.pick(F.red, F.blue, F.dot, F.music);
  await b.waitFor(`app.project.media.length===4 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready') && app.project.clips.length>=1`, 30000, 'media ready');
  await b.E(`(()=>{ app.edit((p)=>{ p.clips=[]; }); const M=(n)=>app.project.media.find(m=>m.name===n);
    app.addMediaClip(M('red.mp4'),'main',null); app.addMediaClip(M('blue.mp4'),'main',null);
    app.addMediaClip(M('dot.png'),'ov1',1); app.addMediaClip(M('music.wav'),'au1',0); app.select([]); return app.project.clips.length })()`);
  await sleep(300);
  return b;
}
const clips = (b) => b.E(`app.project.clips.map(c=>({id:c.id,type:c.type,track:c.track,start:c.start,dur:V.clipDur(c),in:c.in,out:c.out,media:(app.media(c.media)||{}).name,look:c.look,fit:c.fit,scale:c.scale}))`);
const mainNames = (b) => b.E(`V.mainClips(app.project).map(c=>(app.media(c.media)||{}).name)`);

/* ================================================================ keys */
if (run('keys')) {
  const b = await setup();
  const { E, key } = b;
  // ⌘B split
  await E(`app.seek(1.5)`);
  let n0 = (await clips(b)).length;
  await key('b', META);
  let cs = await clips(b);
  check(cs.length === n0 + 1, 'keys: ⌘B splits the main clip at the playhead', `${n0} → ${cs.length}`);
  check(cs.filter((c) => c.media === 'red.mp4').map((c) => +c.dur.toFixed(2)).sort().join() === '1.5,2.5', 'keys: the two parts are 1.5 s and 2.5 s', JSON.stringify(cs.filter((c) => c.media === 'red.mp4').map((c) => c.dur)));
  await key('z', META);
  check((await clips(b)).length === n0, 'keys: ⌘Z undoes the split');
  // Q / W: trim to the playhead on the main track (the gap closes)
  await E(`(()=>{ app.select([]); app.seek(1); })()`);
  const mainEnd0 = await E(`V.clipEnd(V.mainClips(app.project).slice(-1)[0])`);
  await key('q');
  cs = await clips(b);
  const red = cs.find((c) => c.media === 'red.mp4');
  check(near(red.dur, 3, 0.02) && near(red.in, 1, 0.02) && near(red.start, 0, 1e-3), 'keys: Q trims the start of the clip under the playhead to the playhead', JSON.stringify(red));
  check(near(await E(`V.clipEnd(V.mainClips(app.project).slice(-1)[0])`), mainEnd0 - 1, 0.02), 'keys: Q on the main track closes the gap (the main track is 1 s shorter)');
  check(near(await E(`app.t`), 0, 1e-3), 'keys: after Q the playhead is at the new start of the clip');
  await E(`app.seek(2)`);
  await key('w');
  cs = await clips(b);
  check(near(cs.find((c) => c.media === 'red.mp4').dur, 2, 0.02), 'keys: W trims the end to the playhead', String(cs.find((c) => c.media === 'red.mp4').dur));
  const blueStart = cs.find((c) => c.media === 'blue.mp4').start;
  check(near(blueStart, 2, 0.02), 'keys: W on the main track pulls the next clip up', String(blueStart));
  await key('z', META); await key('z', META);
  check(near((await clips(b)).find((c) => c.media === 'red.mp4').dur, 4, 0.02), 'keys: two undos bring the full clip back');
  // Q on an overlay keeps its place (no ripple on free tracks)
  await E(`(()=>{ app.select([app.project.clips.find(c=>c.type==='image').id]); app.seek(2); })()`);
  await key('q');
  cs = await clips(b);
  const dot = cs.find((c) => c.type === 'image');
  check(near(dot.start, 2, 0.02) && near(dot.dur, 3, 0.02), 'keys: Q on an overlay starts it at the playhead and keeps its end', JSON.stringify(dot));
  await key('z', META);
  // ⌘C / ⌘V an overlay: pasted at the playhead, same media
  await E(`(()=>{ app.select([app.project.clips.find(c=>c.type==='image').id]); app.seek(5); })()`);
  await key('c', META);
  check(await E(`Boolean(app.clipboard && app.clipboard.clips.length===1)`), 'keys: ⌘C copies the selected clip');
  await key('v', META);
  cs = await clips(b);
  const dots = cs.filter((c) => c.type === 'image').sort((x, y) => x.start - y.start);
  check(dots.length === 2 && near(dots[1].start, 5, 0.01) && near(dots[1].dur, dots[0].dur, 1e-3), 'keys: ⌘V pastes it at the playhead', JSON.stringify(dots.map((d) => [d.start, d.dur, d.track])));
  check(await E(`app.sel.size===1 && app.clip([...app.sel][0]).start>4.9`), 'keys: the pasted clip is selected');
  // ⌘X cuts it, ⌘V brings it back
  await key('x', META);
  check((await clips(b)).filter((c) => c.type === 'image').length === 1, 'keys: ⌘X removes the selected clip');
  await E(`app.seek(6)`);
  await key('v', META);
  check((await clips(b)).filter((c) => c.type === 'image').some((c) => near(c.start, 6, 0.01)), 'keys: ⌘V after ⌘X pastes it at the new playhead');
  // ⌘C / ⌘V a main clip: inserted after the clip under the playhead
  await E(`(()=>{ app.select([V.mainClips(app.project)[0].id]); app.seek(5); })()`);
  await key('c', META);
  await key('v', META);
  check(JSON.stringify(await mainNames(b)) === JSON.stringify(['red.mp4', 'blue.mp4', 'red.mp4']), 'keys: a pasted main clip goes after the clip under the playhead', JSON.stringify(await mainNames(b)));
  await E(`app.seek(1)`);
  await key('v', META);
  check(JSON.stringify(await mainNames(b)) === JSON.stringify(['red.mp4', 'red.mp4', 'blue.mp4', 'red.mp4']), 'keys: pasting inside the first clip inserts after it', JSON.stringify(await mainNames(b)));
  const gaps = await E(`(()=>{const m=V.mainClips(app.project);let g=0;for(let i=1;i<m.length;i++)g=Math.max(g,Math.abs(m[i].start-V.clipEnd(m[i-1])));return g})()`);
  check(gaps < 1e-3, 'keys: the main track stays packed after pasting', String(gaps));
  // ⌥⌘V: paste attributes
  await E(`(()=>{ const c=V.mainClips(app.project)[0]; app.edit(p=>{const x=p.clips.find(q=>q.id===c.id); x.look='sepia'; x.temp=0.5; x.brightness=1.3;}); app.select([c.id]); })()`);
  await key('c', META);
  await E(`app.select([app.project.clips.find(c=>c.media && app.media(c.media).name==='blue.mp4').id])`);
  await key('v', META | ALT);
  const blue = await E(`(()=>{const c=app.project.clips.find(c=>app.media(c.media)?.name==='blue.mp4'); return {look:c.look,temp:c.temp,brightness:c.brightness,in:c.in,out:c.out}})()`);
  check(blue.look === 'sepia' && blue.temp === 0.5 && blue.brightness === 1.3 && near(blue.out - blue.in, 3, 0.01), 'keys: ⌥⌘V pastes the look and colour, not the timing', JSON.stringify(blue));
  await key('z', META);
  check(await E(`app.project.clips.find(c=>app.media(c.media)?.name==='blue.mp4').look==='none'`), 'keys: undo removes the pasted attributes');
  // ⌥← → nudge an overlay by a frame (⇧ for 10); on the main track it reorders
  await E(`app.select([app.project.clips.find(c=>c.type==='image').id])`);
  const s0 = await E(`app.selected()[0].start`);
  await key('ArrowRight', ALT);
  const s1 = await E(`app.selected()[0].start`);
  check(near(s1 - s0, 1 / 30, 1e-4), 'keys: ⌥→ nudges the overlay one frame later', `${s0} → ${s1}`);
  await key('ArrowLeft', ALT | SHIFT);
  check(near(await E(`app.selected()[0].start`) - s1, -10 / 30, 1e-4), 'keys: ⇧⌥← nudges it ten frames earlier');
  const t0 = await E(`app.t`);
  check(near(t0, 1, 1e-6), 'keys: nudging does not move the playhead');
  await E(`app.select([V.mainClips(app.project).find(c=>app.media(c.media).name==='blue.mp4').id])`);
  await key('ArrowLeft', ALT);
  check(JSON.stringify(await mainNames(b)) === JSON.stringify(['red.mp4', 'blue.mp4', 'red.mp4', 'red.mp4']), 'keys: ⌥← moves a main clip one place earlier', JSON.stringify(await mainNames(b)));
  // \ fits the timeline
  await E(`app.timeline.zoom(4)`);
  const pps0 = await E(`app.pps`);
  await key('\\');
  const fitPps = await E(`(()=>{const sc=app.root.querySelector('.ed-video-tl-scroll'); const hw=parseFloat(getComputedStyle(app.root).getPropertyValue('--ed-video-head-w'))||112; return (sc.clientWidth-hw-24)/Math.max(1,app.duration())})()`);
  check(near(await E(`app.pps`), fitPps, 0.5) && pps0 > fitPps * 2, 'keys: \\ fits the whole timeline in view', `${pps0.toFixed(1)} → ${(await E('app.pps')).toFixed(1)} (fit ${fitPps.toFixed(1)})`);
  // The shortcut sheet lists them
  await key('?');
  const sheet = await E(`document.querySelector('.ed-video-kbd')?.textContent||''`);
  check(/Q\s+W/.test(sheet) && /⌥ ⌘ V/.test(sheet) && /⌘ B/.test(sheet), 'keys: the shortcut sheet lists Q W, ⌘B and ⌥⌘V');
  await key('Escape');
  // Copy in a text field still copies text: the editor leaves ⌘C alone while typing
  await E(`(()=>{const i=app.root.querySelector('.ed-video-name'); i.focus(); i.select(); return true})()`);
  const before = await E(`app.clipboard.clips.length`);
  await E(`app.select([V.mainClips(app.project)[1].id])`);
  await E(`app.root.querySelector('.ed-video-name').focus()`);
  await key('c', META);
  check(await E(`app.clipboard.clips.length`) === before && await E(`app.clipboard.clips[0].look==='sepia'`), 'keys: ⌘C in the name field does not copy clips');
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'keys: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

/* ================================================================ project files */
if (run('project')) {
  // 1. Save with media from a sample project, check the ZIP, open it in a fresh session.
  const b = await setup();
  await b.E(`(()=>{ app.edit(p=>{ p.name='Trip edit'; const c=V.mainClips(p)[1]; c.trans={type:'slide',dur:0.4}; c.look='warm'; p.markers.push({id:'k1',t:1.2,label:'Beat'}); });
    app.addText({content:'Hello project'}); return true })()`);
  const before = await b.E(`JSON.stringify({clips:app.project.clips.map(c=>({...c})).sort((x,y)=>x.id<y.id?-1:1), tracks:app.project.tracks, markers:app.project.markers, settings:app.project.settings, name:app.project.name})`);
  const menu = await b.E(`(async()=>{ const more=app.root.querySelector('[data-fr-slot=more] button')||app.root.querySelector('[data-fr-more]')||app.root.querySelector('.ed-fr-more'); return more ? (more.hidden?'hidden':'shown') : 'none' })()`);
  check(menu === 'shown', 'project: the header has a More menu with the project commands', menu);
  await b.EA(`app.saveProjectFile(true)`);
  const saved = await b.EA(`(async()=>{ const f=app.lastProjectFile; if(!f) return null; const u=new Uint8Array(await f.blob.arrayBuffer()); let s=''; for(let i=0;i<u.length;i+=32768) s+=String.fromCharCode.apply(null,u.subarray(i,i+32768)); return {name:f.name, b64:btoa(s)} })()`);
  check(saved && /^Trip-edit\.oxivideo$/.test(saved.name), 'project: Save project file makes <name>.oxivideo', saved && saved.name);
  const zipPath = path.join(fx, 'trip.oxivideo');
  fs.writeFileSync(zipPath, Buffer.from(saved.b64, 'base64'));
  const t = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf8' });
  check(t.status === 0 && /No errors detected/.test(t.stdout), 'project: the file is a valid ZIP (unzip -t checks every CRC)', t.stdout.split('\n').slice(-2).join(' '));
  const list = spawnSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).stdout.trim().split('\n');
  check(list[0] === 'project.json' && list.filter((x) => x.startsWith('media/')).length === 4, 'project: it holds project.json and the 4 media files', list.join(', '));
  const redZ = list.find((x) => /red\.mp4$/.test(x));
  const same = Buffer.compare(spawnSync('unzip', ['-p', zipPath, redZ], { maxBuffer: 1 << 26 }).stdout, fs.readFileSync(F.red)) === 0;
  check(same, 'project: media is stored byte for byte');
  await b.close();

  const b2 = await open();
  const setProj = async (bb, file) => {
    const { root } = await bb.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeId } = await bb.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.ed-video input[accept*=oxivideo]' });
    await bb.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  };
  check(await b2.E(`!!app.root.querySelector('.ed-video-empty-actions button:nth-child(2)') && /project file/i.test(app.root.querySelector('.ed-video-empty-actions').textContent)`), 'project: the empty state offers “Open a project file”');
  await setProj(b2, zipPath);
  await b2.waitFor(`app.project.name==='Trip edit' && app.project.media.length===4 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready')`, 30000, 'project opened');
  const after = await b2.E(`JSON.stringify({clips:app.project.clips.map(c=>({...c})).sort((x,y)=>x.id<y.id?-1:1), tracks:app.project.tracks, markers:app.project.markers, settings:app.project.settings, name:app.project.name})`);
  const A = JSON.parse(before), Bp = JSON.parse(after);
  const strip = (c) => { const o = { ...c }; delete o.order; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]])); };
  const diffs = A.clips.filter((c, i) => !Bp.clips[i] || strip(c) !== strip(Bp.clips[i]));
  check(A.clips.length === Bp.clips.length && diffs.length === 0, 'project: every clip comes back the same (timing, transition, look, text)', diffs.length ? (() => { const a = diffs[0], o = Bp.clips[A.clips.indexOf(a)] || {}; return [...new Set([...Object.keys(a), ...Object.keys(o)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(o[k])).map((k) => `${k}: ${JSON.stringify(a[k])} vs ${JSON.stringify(o[k])}`).join('; '); })() : `${A.clips.length} clips`);
  check(JSON.stringify(A.markers) === JSON.stringify(Bp.markers) && JSON.stringify(A.settings) === JSON.stringify(Bp.settings) && JSON.stringify(A.tracks) === JSON.stringify(Bp.tracks), 'project: markers, settings and tracks come back the same');
  check(await b2.E(`!app.canUndo()`), 'project: opening a project is not an undo step');
  await b2.E(`app.seek(0.5)`); await sleep(800);
  const px = await b2.E(`(()=>{const c=app.root.querySelector('.ed-video-canvas'); const g=c.getContext('2d'); const d=g.getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data; return [d[0],d[1],d[2]]})()`);
  check(px[0] > 150 && px[2] < 90, 'project: the opened project plays its media (red in the preview)', JSON.stringify(px));
  const stored = await b2.EA(`new Promise(r=>{const q=indexedDB.open('oxi-video-editor'); q.onsuccess=()=>{const t=q.result.transaction('blobs'); const k=t.objectStore('blobs').getAllKeys(); k.onsuccess=()=>r(k.result.length)}})`);
  check(stored === 4, 'project: its media is kept in this browser for the next visit', String(stored));

  // 2. Save without media, open it (media missing), then import the files to link them again.
  await b2.EA(`app.saveProjectFile(false)`);
  const js = await b2.E(`(async()=>({name:app.lastProjectFile.name, text: await app.lastProjectFile.blob.text()}))()`);
  check(/\.oxivideo\.json$/.test(js.name) && js.text.length < 200000, 'project: Save without media makes a small .oxivideo.json', `${js.name} ${js.text.length} bytes`);
  const jsPath = path.join(fx, 'trip.oxivideo.json');
  fs.writeFileSync(jsPath, js.text);
  await b2.close();
  const b3 = await open();
  await setProj(b3, jsPath);
  await b3.waitFor(`app.project.name==='Trip edit'`, 15000, 'json opened');
  await sleep(300);
  const miss = await b3.E(`app.project.media.map(m=>[m.name, app.rtOf(m.id)?.status, Boolean(app.rtOf(m.id)?.missing)])`);
  check(miss.length === 4 && miss.every((x) => x[1] === 'error' && x[2]), 'project: without media, every file shows as missing', JSON.stringify(miss));
  check(await b3.E(`/Import red\\.mp4 again/.test(app.rtOf(app.project.media.find(m=>m.name==='red.mp4').id).error)`), 'project: the media bin says to import the file again');
  const ids0 = await b3.E(`app.project.media.map(m=>m.id).join()`);
  await b3.pick(F.red, F.blue, F.dot, F.music);
  await b3.waitFor(`app.project.media.every(m=>app.rtOf(m.id)?.status==='ready')`, 30000, 'relinked');
  check(await b3.E(`app.project.media.map(m=>m.id).join()`) === ids0 && await b3.E(`app.project.media.length`) === 4, 'project: importing the same files links them again (no duplicates)');
  check(await b3.E(`window.__toasts.some(t=>/Linked red\\.mp4 again/.test(t))`), 'project: it says which files were linked');
  await b3.E(`app.seek(0.5)`); await sleep(800);
  const px3 = await b3.E(`(()=>{const c=app.root.querySelector('.ed-video-canvas'); const d=c.getContext('2d').getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data; return [d[0],d[1],d[2]]})()`);
  check(px3[0] > 150 && px3[2] < 90, 'project: the linked media plays', JSON.stringify(px3));

  // 3. Hostile project files: plain messages, nothing replaced, no exception.
  const hostile = {
    'garbage.oxivideo': Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 97) & 255)),
    'cut.oxivideo': fs.readFileSync(zipPath).subarray(0, 60000),
    'nojson.oxivideo': zipOf([{ name: 'readme.txt', data: 'hello' }]),
    'badjson.oxivideo': zipOf([{ name: 'project.json', data: '{"v":1,"clips":' }]),
    'other.oxivideo': zipOf([{ name: 'project.json', data: JSON.stringify({ hello: 'world' }) }]),
    'bomb.oxivideo': zipOf([{ name: 'project.json', data: JSON.stringify({ v: 1, tracks: [{ id: 'main', kind: 'main' }], clips: [{ id: 'c', type: 'video', track: 'main', media: 'm1' }], media: [{ id: 'm1', name: 'x.mp4', kind: 'video' }], files: { m1: 'media/x' } }) }, { name: 'media/x', data: Buffer.alloc(64 * 1024 * 1024), method: 8, fakeSize: 1000 }]),
    'many.oxivideo': (() => { const z = zipOf([{ name: 'project.json', data: '{}' }]); z.writeUInt16LE(60000, z.length - 12); z.writeUInt16LE(60000, z.length - 14); return z; })(),
  };
  const before3 = await b3.E(`JSON.stringify(app.project.clips)`);
  for (const [name, data] of Object.entries(hostile)) {
    const p = path.join(fx, name); fs.writeFileSync(p, data);
    const n0 = await b3.E(`window.__toasts.length`);
    const t1 = Date.now();
    await setProj(b3, p);
    await b3.waitFor(`window.__toasts.length>${n0}`, 15000, `toast for ${name}`);
    const msg = await b3.E(`window.__toasts.slice(${n0}).join(' | ')`);
    check(/^err: /.test(msg) && (await b3.E(`JSON.stringify(app.project.clips)`)) === before3, `project: hostile ${name} is refused with a message, the project stays`, `${Date.now() - t1} ms: ${msg.slice(0, 140)}`);
  }
  // A crafted project.json: wild values are clamped, unknown fields dropped, clips without media skipped.
  const crafted = zipOf([{ name: 'project.json', data: JSON.stringify({
    v: 1, name: 'x'.repeat(5000), settings: { aspect: '99:1', res: 7, fps: 1000, bg: 'url(javascript:alert(1))' },
    media: [{ id: 'm1', name: 'a.mp4', kind: 'video', duration: 1e99, evil: '<img onerror>' }],
    tracks: [{ id: 'main', kind: 'main' }, { id: 'ov1', kind: 'overlay', name: '<b>x</b>' }, { id: '../../etc', kind: 'overlay' }],
    clips: [
      { id: 'c1', type: 'text', track: 'ov1', in: 0, out: 1e12, start: -50, speed: 1e9, text: { content: 'Hi', size: 1e9, font: 'Comic', color: 'red;' }, __proto__x: 1, onload: 'x' },
      { id: 'c2', type: 'video', track: 'main', media: 'nope' },
      { id: 'c3', type: 'script', track: 'main' },
    ],
    markers: [{ id: 'k', t: 'NaN' }],
  }) }]);
  fs.writeFileSync(path.join(fx, 'crafted.oxivideo'), crafted);
  await setProj(b3, path.join(fx, 'crafted.oxivideo'));
  await b3.waitFor(`document.querySelector('.ed-video-confirm[open]')`, 8000, 'confirm');
  await b3.E(`document.querySelector('.ed-video-confirm[open] .btn--primary').click()`);
  await b3.waitFor(`app.project.clips.length===1 && app.project.clips[0].id==='c1'`, 8000, 'crafted opened');
  const cr = await b3.E(`(()=>{const p=app.project, c=p.clips[0]; return {name:p.name.length, s:p.settings, start:c.start, out:c.out, speed:c.speed, size:c.text.size, font:c.text.font, color:c.text.color, onload:'onload' in c, tracks:p.tracks.map(t=>t.id), markers:p.markers.length, dur:p.media[0].duration}})()`);
  check(cr.name <= 120 && cr.s.aspect === '16:9' && cr.s.res === 1080 && cr.s.fps === 30 && cr.s.bg === '#000000', 'project: crafted settings fall back to safe values', JSON.stringify(cr.s));
  check(cr.start === 0 && cr.out <= 86400 && cr.speed <= 16 && cr.size <= 1000 && cr.font === 'sans' && cr.color === '#ffffff' && !cr.onload, 'project: crafted clip values are clamped and unknown fields dropped', JSON.stringify(cr));
  check(cr.tracks.join() === 'main,ov1' && cr.markers === 0 && cr.dur <= 86400, 'project: bad track ids, markers and media lengths are dropped or clamped', JSON.stringify(cr.tracks));
  check(!b3.errors.some((x) => /exception|Uncaught/i.test(x)), 'project: no errors in the console', b3.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b3.close();
}

/* ================================================================ export presets, size limit, blurred background */
if (run('export')) {
  const b = await setup();
  const { E, EA } = b;
  await E(`(()=>{ app.edit(p=>{ p.clips=p.clips.filter(c=>c.track==='main'); }); return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=vertical]')`, 15000, 'presets');
  const names = await E(`[...document.querySelectorAll('.ed-video-expreset b')].map(x=>x.textContent)`);
  check(names.length === 6 && names.includes('Shorts, Reels, TikTok') && names.includes('Small file'), 'export: “Made for” offers six presets', names.join(', '));
  await E(`document.querySelector('[data-preset=vertical]').click()`);
  const st = await E(`({...app.exportState, caps:undefined})`);
  check(st.aspect === '9:16' && st.res === 1080 && st.quality === 'high' && st.format === 'mp4' && st.frame === 'blur', 'export: the vertical preset picks 9:16, 1080p, high, MP4 and blurred bars for landscape clips', JSON.stringify({ a: st.aspect, r: st.res, q: st.quality, f: st.frame }));
  check(await E(`document.querySelector('[data-preset=vertical]').getAttribute('aria-pressed')==='true'`), 'export: the chosen preset shows as pressed');
  check(/1080×1920/.test(await E(`document.querySelector('.ed-video-summary').textContent`)), 'export: the summary says 1080×1920');
  check(await E(`!!document.querySelector('.ed-video-dlg-foot .ed-video-summary')`), 'export: the summary with the size estimate stays in view in the footer');
  await E(`document.querySelector('.ed-video-export').close()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=vertical]')`, 15000, 'presets');
  check(/1080×1920/.test(await E(`document.querySelector('.ed-video-summary').textContent`)) && (await E(`document.querySelector('[data-preset=vertical]').getAttribute('aria-pressed')`)) === 'true', 'export: closing and opening the dialog again keeps the preset and its size');
  // A shorter range keeps the export quick.
  await E(`(()=>{ app.edit(p=>{ p.loop={a:0.5,b:2.5,on:true}; }); app.exportState.range='loop'; return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=vertical]')`, 15000, 'presets');
  const vert = await exportNow(b, 'vertical.mp4');
  const vi = vinfo(vert);
  check(vi.w === 1080 && vi.h === 1920 && near(vi.dur, 2, 0.1), 'export: the file is 1080×1920 and 2 s long', JSON.stringify(vi));
  const fr = frameRgb(vert, 0.5, 54, 96);
  const at = (x, y) => { const i = (y * 54 + x) * 3; return [fr[i], fr[i + 1], fr[i + 2]]; };
  const bar = at(27, 8), mid = at(27, 48);
  check(bar[0] > 60 && bar[0] > bar[2] * 2 && mid[0] > 150, 'export: the bars above and below are a blurred, darker copy of the red clip (not black)', `bar ${bar} middle ${mid}`);
  check(bar[0] < mid[0] - 20, 'export: the blurred bars are darker than the clip itself', `${bar[0]} < ${mid[0]}`);
  // Platform length warning: a 200 s project is too long for Shorts / Reels.
  await E(`(()=>{ app.edit(p=>{ p.loop=null; const c=V.mainClips(p)[0]; c.type='image'; c.media=app.project.media.find(m=>m.name==='dot.png').id; c.in=0; c.out=200; }); app.exportState.range='all'; return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=vertical]')`, 15000, 'presets');
  const warn = await E(`document.querySelector('.ed-video-summary .ed-video-warn')?.textContent||''`);
  check(/3 minutes/.test(warn), 'export: a video over 3 minutes warns that Shorts and Reels take up to 3 minutes', warn);
  await E(`document.querySelector('[data-preset=youtube]').click()`);
  check(!(await E(`document.querySelector('.ed-video-summary .ed-video-warn')`)), 'export: the YouTube preset has no length warning');
  await E(`document.querySelector('.ed-video-export').close()`);
  await E(`app.undo()`);
  await b.close();

  // File size limit on busy footage: the file stays under the limit and uses most of it.
  const b2 = await open();
  await b2.pick(F.noise);
  await b2.waitFor(`app.project.clips.length===1 && app.rtOf(app.project.media[0].id)?.status==='ready' && app.rtOf(app.project.media[0].id)?.audioDone`, 30000, 'noise ready');
  await b2.EA(`app.openExport()`);
  await b2.waitFor(`!!document.querySelector('[data-preset=small]')`, 15000, 'presets');
  await b2.E(`(()=>{ const ex=app.exportState; ex.preset=null; ex.aspect='project'; ex.quality='high'; ex.limitMB=-1; ex.customMB=2; ex.format='mp4'; ex.range='all'; return 1 })()`);
  await b2.EA(`app.openExport()`);
  await b2.waitFor(`!!document.querySelector('.ed-video-export .ed-video-num')`, 15000, 'custom limit field');
  await b2.E(`(()=>{ const s=[...document.querySelectorAll('.ed-video-export select')].find(s=>[...s.options].some(o=>o.value==='720')); s.value='720'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1 })()`);
  await b2.waitFor(`/1280×720/.test(document.querySelector('.ed-video-summary').textContent)`, 5000, '720p chosen');
  const sum = await b2.E(`document.querySelector('.ed-video-summary').textContent`);
  check(/lowered to stay under 2 MB/.test(sum), 'export: with a 2 MB limit the summary says the quality is lowered to stay under 2 MB', sum.slice(0, 160));
  const small = await exportNow(b2, 'limited.mp4');
  const si = vinfo(small);
  check(si.size <= 2 * 1048576 && si.size > 1.2 * 1048576, 'export: busy 8 s 720p with a 2 MB limit comes out under 2 MB and uses most of it', `${(si.size / 1048576).toFixed(2)} MB, ${si.w}×${si.h}`);
  // Far too small a limit for the footage: lowering the bitrate stops helping, so the export steps the resolution down.
  await b2.E(`(()=>{ const ex=app.exportState; ex.customMB=0.6; return 1 })()`);
  await b2.EA(`app.openExport()`);
  await b2.waitFor(`!!document.querySelector('.ed-video-export .ed-video-num')`, 15000, 'custom limit field');
  const tiny = vinfo(await exportNow(b2, 'tiny.mp4'));
  const tinyMsg = await b2.E(`document.querySelector('.ed-video-exstatus').textContent`);
  check(tiny.size <= 0.6 * 1048576, 'export: a 0.6 MB limit on busy footage is still met', `${(tiny.size / 1048576).toFixed(2)} MB at ${tiny.w}×${tiny.h}`);
  check(tiny.h < 1080 ? /to fit the size limit/.test(tinyMsg) : true, 'export: when the resolution had to go down, the result says so', tinyMsg.slice(0, 160));
  // Without a limit the estimate is close to the real size.
  await b2.E(`(()=>{ const ex=app.exportState; ex.limitMB=0; ex.quality='standard'; return 1 })()`);
  await b2.EA(`app.openExport()`);
  await b2.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'summary');
  const est = await b2.E(`(()=>{ const m=/about ([\\d.]+) (KB|MB)/.exec(document.querySelector('.ed-video-summary b').textContent); return m ? Number(m[1])*(m[2]==='MB'?1e6:1e3) : 0 })()`);
  const std = vinfo(await exportNow(b2, 'standard.mp4'));
  check(est > 0 && std.size < est * 1.35 && std.size > est * 0.5, 'export: the size estimate is within range of the real file on busy footage', `estimate ${(est / 1e6).toFixed(2)} MB, file ${(std.size / 1e6).toFixed(2)} MB`);
  check(!b2.errors.some((x) => /exception|Uncaught/i.test(x)), 'export: no errors in the console', b2.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b2.close();
}

/* ================================================================ looks: fade handles, motion, word-by-word text, previews */
async function mouseDrag(b, x0, y0, x1, y1, steps = 12, modifiers = 0) {
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, modifiers });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1, buttons: 1, modifiers });
  for (let i = 1; i <= steps; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, button: 'left', buttons: 1, modifiers }); await sleep(16); }
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1, modifiers });
  await sleep(150);
}
if (run('looks')) {
  const b = await setup();
  const { E, EA } = b;
  const ids = await E(`(()=>{ const M=(n)=>app.project.media.find(m=>m.name===n).id; const f=(n)=>app.project.clips.find(c=>c.media===M(n)).id; return {red:f('red.mp4'), music:f('music.wav'), dot:f('dot.png')} })()`);
  await E(`(()=>{ app.timeline.fit(); return 1 })()`);
  await sleep(300);
  // Fade handles: drag the red clip's top-left handle right by about 1 s.
  const geo = await E(`(()=>{ const ce=document.querySelector('.ed-video-clip[data-clip="${ids.red}"]'); const r=ce.getBoundingClientRect(); const h=ce.querySelector('.ed-video-clip-fade--in').getBoundingClientRect(); return {pps:r.width/4, x:h.left+h.width/2, y:h.top+h.height/2, w:h.width} })()`);
  check(geo.w > 0, 'looks: a clip shows fade handles', JSON.stringify(geo));
  await mouseDrag(b, geo.x, geo.y, geo.x + geo.pps * 1.0, geo.y);
  let rc = await E(`(()=>{ const c=app.clip('${ids.red}'); return {v:c.vfadeIn, a:c.afadeIn} })()`);
  check(near(rc.v, 1, 0.2) && near(rc.a, 1, 0.2), 'looks: dragging the fade-in handle of a video fades its picture and its sound in (about 1 s)', JSON.stringify(rc));
  check(await E(`document.querySelector('.ed-video-clip[data-clip="${ids.red}"] .ed-video-clip-fade--in').classList.contains('has')`), 'looks: the handle marks that a fade is set');
  await b.key('z', META);
  rc = await E(`(()=>{ const c=app.clip('${ids.red}'); return {v:c.vfadeIn||0, a:c.afadeIn||0} })()`);
  check(rc.v === 0 && rc.a === 0, 'looks: one ⌘Z undoes the whole fade drag', JSON.stringify(rc));
  await sleep(200);
  const g2 = await E(`(()=>{ const ce=document.querySelector('.ed-video-clip[data-clip="${ids.music}"]'); const r=ce.getBoundingClientRect(); const h=ce.querySelector('.ed-video-clip-fade--out').getBoundingClientRect(); return {pps:r.width/8, x:h.left+h.width/2, y:h.top+h.height/2} })()`);
  await mouseDrag(b, g2.x, g2.y, g2.x - g2.pps * 2, g2.y);
  const mc = await E(`(()=>{ const c=app.clip('${ids.music}'); return {a:c.afadeOut, v:c.vfadeOut||0} })()`);
  check(near(mc.a, 2, 0.3) && mc.v === 0, 'looks: dragging an audio clip’s fade-out handle sets only its sound fade (about 2 s)', JSON.stringify(mc));
  await E(`app.undo()`);

  // Box selection: drag on empty track space selects every clip the box touches; ⇧ adds; a click clears.
  const lanes = await E(`(()=>{ const r=(id)=>{ const q=document.querySelector('.ed-video-tl-lane[data-track="'+id+'"]').getBoundingClientRect(); return {l:q.left, r:q.right, t:q.top, b:q.bottom} }; const ends=app.project.clips.map(c=>{ const q=document.querySelector('.ed-video-clip[data-clip="'+c.id+'"]').getBoundingClientRect(); return q.right }); const vis=document.querySelector('.ed-video-tl-scroll').getBoundingClientRect(); return {ov1:r('ov1'), main:r('main'), maxClip:Math.max(...ends), visR:Math.min(innerWidth, vis.right)} })()`);
  const ex = Math.min(lanes.visR - 6, lanes.maxClip + 30);
  check(ex > lanes.maxClip + 2, 'looks: (test) there is empty track space to the right of the clips', JSON.stringify({ ex, max: lanes.maxClip, vis: lanes.visR }));
  await E(`(()=>{ app.select([]); return 1 })()`);
  await mouseDrag(b, ex, lanes.ov1.t + 6, lanes.ov1.l + 20, lanes.ov1.b - 6);
  let sel = await E(`[...app.sel].sort()`);
  check(sel.length === 1 && sel[0] === ids.dot, 'looks: dragging a box over the overlay track selects the clip in it', JSON.stringify(sel));
  check(!(await E(`!!document.querySelector('.ed-video-marquee')`)), 'looks: the box goes away on release');
  await mouseDrag(b, ex, lanes.main.t + 6, lanes.main.l + 20, lanes.main.b - 6, 12, SHIFT);
  sel = await E(`app.selected().map(c=>(app.media(c.media)||{}).name).sort()`);
  check(sel.join() === 'blue.mp4,dot.png,red.mp4', 'looks: ⇧-dragging a box adds the main-track clips to the selection', sel.join());
  await E(`app.seek(0)`);
  await mouseDrag(b, ex, lanes.ov1.t + 6, ex, lanes.ov1.t + 6, 1);
  check((await E(`app.sel.size`)) === 0 && (await E(`app.t`)) > 1, 'looks: a click on empty track space clears the selection and moves the playhead', String(await E(`app.t`)));

  // Keyframe diamonds: drag moves the keyframes at that time (every property), click goes there, ⌥-click deletes.
  await E(`(()=>{ app.select([]); app.edit(p=>{ const c=p.clips.find(x=>x.id==='${ids.red}'); V.setKf(c,'opacity',1,0.5); V.setKf(c,'scale',1,1.5); V.setKf(c,'opacity',3,1); }); return 1 })()`);
  await sleep(250);
  const kfAt = (t) => E(`(()=>{ const d=[...document.querySelectorAll('.ed-video-clip[data-clip="${ids.red}"] .ed-video-clip-kf')].find(x=>Math.abs(Number(x.dataset.kt)-${t})<1e-3); if(!d) return null; const r=d.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2} })()`);
  const k1 = await kfAt(1);
  check(!!k1, 'looks: keyframes show as diamonds on the clip');
  await mouseDrag(b, k1.x, k1.y, k1.x + geo.pps * 1.0, k1.y);
  let kf = await E(`(()=>{ const c=app.clip('${ids.red}'); return {o:c.kf.opacity.map(k=>+k.t.toFixed(3)), s:c.kf.scale.map(k=>+k.t.toFixed(3)), t:+app.t.toFixed(3)} })()`);
  check(near(kf.o[0], 2, 0.07) && near(kf.s[0], kf.o[0], 1e-6) && kf.o[1] === 3, 'looks: dragging a diamond 1 s right moves the opacity and scale keyframes there together', JSON.stringify(kf));
  check(near(kf.t, kf.o[0], 0.05), 'looks: the playhead follows, so the preview shows the frame', String(kf.t));
  await b.key('z', META);
  kf = await E(`app.clip('${ids.red}').kf.opacity.map(k=>k.t)`);
  check(kf[0] === 1, 'looks: one undo puts the keyframe back', JSON.stringify(kf));
  await sleep(200);
  await E(`app.seek(0)`);
  const k3 = await kfAt(3);
  await mouseDrag(b, k3.x, k3.y, k3.x, k3.y, 1);
  check(near(await E(`app.t`), 3, 0.01), 'looks: clicking a diamond moves the playhead to it', String(await E(`app.t`)));
  const k1b = await kfAt(1);
  await mouseDrag(b, k1b.x, k1b.y, k1b.x, k1b.y, 1, ALT);
  kf = await E(`(()=>{ const c=app.clip('${ids.red}'); return {o:(c.kf.opacity||[]).map(k=>k.t), s:(c.kf.scale||[]).map(k=>k.t)} })()`);
  check(kf.o.join() === '3' && kf.s.length === 0, 'looks: ⌥-click deletes the keyframes at that time', JSON.stringify(kf));
  await E(`(()=>{ app.edit(p=>{ const c=p.clips.find(x=>x.id==='${ids.red}'); delete c.kf; }); return 1 })()`);

  // Blurred background checkbox and the Motion select in the inspector.
  await E(`(()=>{ app.select(['${ids.red}']); return 1 })()`);
  await sleep(250);
  const hasBlur = await E(`[...document.querySelectorAll('label')].some(l=>/Blurred background behind it/.test(l.textContent))`);
  check(hasBlur, 'looks: the inspector offers a blurred background for a main clip that is not filled');
  await E(`(()=>{ const l=[...document.querySelectorAll('label')].find(l=>/Blurred background behind it/.test(l.textContent)); (l.querySelector('input')||l).click(); return 1 })()`);
  check(await E(`app.clip('${ids.red}').bgBlur===true`), 'looks: ticking it sets the blurred background');
  await E(`app.undo()`);
  check(await E(`!app.clip('${ids.red}').bgBlur`), 'looks: undo clears it');
  await E(`(()=>{ app.select(['${ids.dot}']); return 1 })()`);
  await sleep(250);
  const motionOpts = await E(`(()=>{ const s=[...document.querySelectorAll('.ed-video-inspector select, select')].find(x=>[...x.options].some(o=>o.value==='zoomin')); return s ? [...s.options].map(o=>o.value) : [] })()`);
  check(motionOpts.length === 7, 'looks: the Motion select offers none plus six moves', motionOpts.join());
  await E(`(()=>{ const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.value==='zoomin')); s.value='zoomin'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1 })()`);
  await sleep(250);
  check(await E(`app.clip('${ids.dot}').motion==='zoomin'`), 'looks: choosing Zoom in sets the clip’s motion');
  check(/zoom in/i.test(await E(`document.querySelector('.ed-video-clip[data-clip="${ids.dot}"]').textContent`)), 'looks: the clip on the timeline shows a motion badge');
  check(await E(`[...document.querySelectorAll('button')].some(x=>/Zoom every picture/.test(x.textContent))`), 'looks: pictures offer “Zoom every picture (slideshow)”');

  // Motion in the compositor (the same code draws preview and export): a centred square grows over a Zoom in clip.
  const motion = await E(`(()=>{
    const src=document.createElement('canvas'); src.width=320; src.height=180; const sg=src.getContext('2d'); sg.fillStyle='#000'; sg.fillRect(0,0,320,180); sg.fillStyle='#fff'; sg.fillRect(130,60,60,60);
    const out=document.createElement('canvas'); out.width=320; out.height=180; const g=out.getContext('2d');
    const count=(mo,t)=>{ const c={...V.CLIP_DEFAULTS,id:'x',type:'image',track:'main',in:0,out:4,start:0,fit:'fill',motion:mo}; const p={settings:{aspect:'16:9',res:1080,fps:30,bg:'#000000'},tracks:[{id:'main',kind:'main'}],clips:[c],markers:[]}; V.layout(p);
      g.setTransform(320/1920,0,0,180/1080,0,0); V.renderFrame(g,p,t,1920,1080,()=>({img:src,w:320,h:180})); g.setTransform(1,0,0,1,0,0);
      const d=g.getImageData(0,0,320,180).data; let n=0, sx=0; for(let i=0;i<d.length;i+=4) if(d[i]>128){ n++; sx+=(i/4)%320; } return {n, cx:n?sx/n:0}; };
    return {z0:count('zoomin',0.05), z1:count('zoomin',3.95), o0:count('zoomout',0.05), o1:count('zoomout',3.95), l0:count('panleft',0.05), l1:count('panleft',3.95), none:count(null,2)};
  })()`);
  check(motion.z1.n > motion.z0.n * 1.1, 'looks: Zoom in makes the picture larger by the end of the clip', `${motion.z0.n} → ${motion.z1.n} px`);
  check(motion.o1.n < motion.o0.n / 1.1, 'looks: Zoom out makes it smaller', `${motion.o0.n} → ${motion.o1.n} px`);
  check(Math.abs(motion.l1.cx - motion.l0.cx) > 4, 'looks: Pan left moves the picture sideways', `${motion.l0.cx.toFixed(1)} → ${motion.l1.cx.toFixed(1)}`);
  check(near(motion.none.cx, 160, 2), 'looks: without motion the picture stays put', String(motion.none.cx));

  // Word-by-word and karaoke text in the shared text renderer.
  const words = await E(`(()=>{
    const out=document.createElement('canvas'); out.width=480; out.height=270; const g=out.getContext('2d');
    const shot=(anim,local)=>{ const c={...V.CLIP_DEFAULTS,id:'t',type:'text',track:'ov1',in:0,out:3,start:0,text:{...V.TEXT_DEFAULTS,content:'one two three four',size:110,outline:false,shadow:false,color:'#ffffff',animIn:anim,animOut:'none',highlight:'#ffd60a'}};
      g.setTransform(1,0,0,1,0,0); g.fillStyle='#000'; g.fillRect(0,0,480,270); g.setTransform(480/1920,0,0,270/1080,0,0); V.drawText(g,c,1920,1080,local,1); g.setTransform(1,0,0,1,0,0);
      const d=g.getImageData(0,0,480,270).data; let white=0, yellow=0, yx=0, minX=480, maxX=0; for(let i=0;i<d.length;i+=4){ const x=(i/4)%480; if(d[i]>200&&d[i+1]>200&&d[i+2]>200){ white++; } if(d[i]>200&&d[i+1]>160&&d[i+2]<90){ yellow++; yx+=x; } if(d[i]>100){ minX=Math.min(minX,x); maxX=Math.max(maxX,x); } } return {white, yellow, ycx:yellow?Math.round(yx/yellow):0, span:maxX-minX}; };
    return {w0:shot('words',0.15), w1:shot('words',1.3), w2:shot('words',2.9), k1:shot('karaoke',0.6), k2:shot('karaoke',2.2), plain:shot('none',1)};
  })()`);
  check(words.w0.white < words.w1.white && words.w1.white < words.w2.white, 'looks: Word by word shows more words as the clip plays', `${words.w0.white} < ${words.w1.white} < ${words.w2.white}`);
  check(words.w2.white > words.plain.white * 0.8, 'looks: by the end every word is shown', `${words.w2.white} vs ${words.plain.white}`);
  check(words.k1.yellow > 50 && words.k1.white > 50, 'looks: Karaoke shows the whole line with the current word in the highlight colour', JSON.stringify(words.k1));
  check(words.k2.ycx > words.k1.ycx + 30 && Math.abs(words.k1.span - words.k2.span) <= 6 && words.k1.span > words.plain.span * 0.9, 'looks: the highlight moves on while the line stays in place', JSON.stringify({ k1: words.k1, k2: words.k2 }));

  // Text tab: presets have live previews drawn by the renderer, including the new animated ones.
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Text]').click(); return 1 })()`);
  await sleep(300);
  const pv = await E(`(()=>{ const cs=[...document.querySelectorAll('.ed-video-preset-cv')]; const lit=cs.filter(cv=>{ const d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]>200&&d[i+1]>200) n++; return n>20; }).length; const names=[...document.querySelectorAll('.ed-video-preset-cv')].map(cv=>cv.parentElement.textContent.trim()); return {n:cs.length, lit, names} })()`);
  check(pv.n >= 10 && pv.lit >= pv.n - 1, 'looks: every text preset shows a drawn preview', `${pv.lit}/${pv.n}`);
  check(['Word pop', 'Karaoke', 'Neon', 'Typewriter'].every((x) => pv.names.some((n) => n.includes(x))), 'looks: Word pop, Karaoke, Neon and Typewriter presets are offered', pv.names.join(', '));
  // Captions: the Caption animation select applies to every caption.
  await E(`(()=>{ app.seek(0.5); app.addCaption('first caption here'); app.seek(3); app.addCaption('and a second one'); document.querySelector('.ed-video-tab[aria-label=Text]').click(); return 1 })()`);
  await sleep(300);
  const capSel = await E(`(()=>{ const l=[...document.querySelectorAll('label')].find(l=>/Caption animation/.test(l.textContent)); const s=l && (l.querySelector('select')||document.getElementById(l.htmlFor)); if(!s) return null; s.value='karaoke'; s.dispatchEvent(new Event('change',{bubbles:true})); return [...s.options].map(o=>o.value) })()`);
  check(Array.isArray(capSel) && capSel.includes('words') && capSel.includes('karaoke'), 'looks: captions offer word-by-word and highlighted-word animation', JSON.stringify(capSel));
  const caps = await E(`app.project.clips.filter(c=>c.caption).map(c=>c.text.animIn)`);
  check(caps.length === 2 && caps.every((x) => x === 'karaoke'), 'looks: the choice applies to every caption at once', caps.join());
  await E(`app.undo()`);
  check((await E(`app.project.clips.filter(c=>c.caption).map(c=>c.text.animIn)`)).every((x) => x !== 'karaoke'), 'looks: one undo takes it back');

  // Transitions tab: each transition shows a preview drawn by the compositor, and it plays on hover.
  await E(`(()=>{ app.select([]); app.seek(4); document.querySelector('.ed-video-tab[aria-label=Transitions]').click(); return 1 })()`);
  await sleep(300);
  const tv = await E(`(()=>{ const cs=[...document.querySelectorAll('.ed-video-transcv')]; const sig=(cv)=>{ const d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data; let s=0; for(let i=0;i<d.length;i+=16) s=(s*31+d[i]+d[i+1]*3+d[i+2]*7)%1000003; return s; }; return {n:cs.length, uniq:new Set(cs.map(sig)).size, buttons:document.querySelectorAll('.ed-video-transbtn').length} })()`);
  check(tv.n === tv.buttons && tv.n >= 6, 'looks: every transition button has a drawn preview', `${tv.n} previews, ${tv.buttons} buttons`);
  check(tv.uniq >= tv.n - 1, 'looks: the previews differ from each other', `${tv.uniq} distinct of ${tv.n}`);
  const r2 = await E(`(()=>{ const b=document.querySelectorAll('.ed-video-transbtn')[2].getBoundingClientRect(); return {x:b.left+b.width/2, y:b.top+b.height/2} })()`);
  const sigOf = `(()=>{ const cv=document.querySelectorAll('.ed-video-transcv')[2]; const d=cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data; let s=0; for(let i=0;i<d.length;i+=16) s=(s*31+d[i]+d[i+1]*3+d[i+2]*7)%1000003; return s; })()`;
  const s0 = await E(sigOf);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r2.x, y: r2.y });
  const seen = new Set();
  for (let i = 0; i < 6; i++) { await sleep(180); seen.add(await E(sigOf)); }
  check(seen.size >= 3 && [...seen].some((x) => x !== s0), 'looks: hovering a transition plays its preview', `${seen.size} different frames`);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

  // Export: the fade-in shows in the file (dark at the start, full colour after it).
  await E(`(()=>{ app.edit(p=>{ p.clips=p.clips.filter(c=>c.track==='main'); const r=p.clips.find(c=>c.id==='${ids.red}'); r.vfadeIn=1; r.afadeIn=1; p.loop={a:0,b:2,on:true}; }); return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=youtube]')`, 15000, 'presets');
  await E(`(()=>{ const ex=app.exportState; ex.preset=null; ex.aspect='project'; ex.quality='standard'; ex.limitMB=0; ex.format='mp4'; ex.range='loop'; return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'summary');
  await E(`(()=>{ const s=[...document.querySelectorAll('.ed-video-export select')].find(s=>[...s.options].some(o=>o.value==='480')); s.value='480'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1 })()`);
  const faded = await exportNow(b, 'faded.mp4');
  const fa = frameRgb(faded, 0.1, 16, 9), fb = frameRgb(faded, 1.5, 16, 9);
  check(fa[3 * 72] < fb[3 * 72] * 0.4 && fb[3 * 72] > 180, 'looks: the exported file fades in from black', `red at 0.1 s ${fa[3 * 72]}, at 1.5 s ${fb[3 * 72]}`);
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'looks: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

/* ================================================================ sound: loudness, normalize, level meter */
const ebur = (f) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', f, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], { encoding: 'utf8' }); const m = /I:\s+(-?[\d.]+) LUFS/.exec(r.stderr || ''); return m ? Number(m[1]) : NaN; };
if (run('sound')) {
  const b = await open();
  const { E, EA } = b;
  // The meter itself: a 997 Hz sine at -20 dBFS in both channels reads -20 LUFS (BS.1770's reference).
  const ref = await E(`(()=>{ const sr=48000, n=sr*5; const buf=new AudioBuffer({numberOfChannels:2,length:n,sampleRate:sr}); for(let k=0;k<2;k++){ const d=buf.getChannelData(k); for(let i=0;i<n;i++) d[i]=0.1*Math.sin(2*Math.PI*997*i/sr); } const sil=new AudioBuffer({numberOfChannels:1,length:sr,sampleRate:sr}); return {ref:V.loudness(buf), part:V.loudness(buf,1,2), sil:V.loudness(sil)} })()`);
  check(near(ref.ref, -20, 0.2) && near(ref.part, -20, 0.2), 'sound: a 997 Hz sine at −20 dBFS measures −20 LUFS (the BS.1770 reference)', JSON.stringify(ref));
  check(ref.sil === null || ref.sil === -Infinity || ref.sil < -200, 'sound: silence measures as silent', String(ref.sil));
  await b.pick(F.loud, F.music, F.quiet);
  await b.waitFor(`app.project.media.length===3 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready' && app.rtOf(m.id)?.audio)`, 30000, 'media ready');
  await E(`(()=>{ app.edit((p)=>{ p.clips=[]; }); const M=(n)=>app.project.media.find(m=>m.name===n); app.addMediaClip(M('loud.mp4'),'main',null); app.addMediaClip(M('music.wav'),'au1',0); app.select([]); return 1 })()`);
  await sleep(300);
  const ids = await E(`(()=>{ const M=(n)=>app.project.media.find(m=>m.name===n).id; const f=(n)=>app.project.clips.find(c=>c.media===M(n)).id; return {v:f('loud.mp4'), m:f('music.wav')} })()`);
  // The page's measurement agrees with ffmpeg's EBU R128 meter on the real files.
  const raw = (id) => E(`(()=>{ const c=app.clip('${id}'); return V.loudness(app.rtOf(c.media).audio, c.in, c.out) })()`);
  const pageM = await raw(ids.m), ffM = ebur(F.music);
  check(near(pageM, ffM, 0.6), 'sound: the music’s loudness matches ffmpeg’s EBU R128 meter', `page ${pageM.toFixed(2)}, ffmpeg ${ffM}`);
  const pageV = await raw(ids.v), ffV = ebur(F.loud);
  check(near(pageV, ffV, 0.8), 'sound: so does the video’s sound', `page ${pageV.toFixed(2)}, ffmpeg ${ffV}`);
  const asPlayed = await E(`app.loudnessOf(app.clip('${ids.m}'))`);
  check(near(asPlayed - pageM, 3.01, 0.05), 'sound: a mono clip counts 3 dB louder, as it plays on both speakers', `${pageM.toFixed(2)} → ${asPlayed.toFixed(2)}`);
  // Audio tab: even out every clip. Clip sound goes to -16 LUFS, music under it to -24.
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Audio]').click(); return 1 })()`);
  await sleep(200);
  await E(`[...document.querySelectorAll('button')].find(x=>/Even out loudness of every clip/.test(x.textContent)).click()`);
  const after = await E(`(()=>{ const r={}; for (const [k,id] of Object.entries(${JSON.stringify(ids)})) { const c=app.clip(id); r[k]={vol:c.volume, at:app.loudnessOf(c)+20*Math.log10(c.volume)} } return r })()`);
  check(near(after.v.at, -16, 0.2), 'sound: “Even out loudness” sets the video’s sound to −16 LUFS', JSON.stringify(after.v));
  check(near(after.m.at, -24, 0.2), 'sound: and the music under it 8 LU lower (−24 LUFS)', JSON.stringify(after.m));
  check(/2 clips set to an even loudness/.test(await E(`window.__toasts.slice(-1)[0]`)), 'sound: a message says what changed', await E(`window.__toasts.slice(-1)[0]`));
  await b.key('z', META);
  check(near(await E(`app.clip('${ids.v}').volume`), 1, 1e-6) && near(await E(`app.clip('${ids.m}').volume`), 1, 1e-6), 'sound: one undo puts both volumes back');
  // Inspector: the readout and Normalize for one clip.
  await E(`(()=>{ app.select(['${ids.m}']); return 1 })()`);
  await sleep(250);
  const readout = await E(`document.querySelector('.ed-video-loud')?.textContent||''`);
  check(/Loudness -?[\d.]+ LUFS/.test(readout), 'sound: the inspector shows the clip’s loudness', readout);
  await E(`document.querySelector('.ed-video-loud button').click()`);
  const one = await E(`(()=>{ const c=app.clip('${ids.m}'); return app.loudnessOf(c)+20*Math.log10(c.volume) })()`);
  check(near(one, -16, 0.2), 'sound: Normalize sets one clip to −16 LUFS', one.toFixed(2));
  // Too quiet even at 200 %: capped, with a message.
  await E(`(()=>{ const M=(n)=>app.project.media.find(m=>m.name===n); app.addMediaClip(M('quiet.wav'),'au2',0); return 1 })()`);
  await sleep(200);
  const qid = await E(`app.project.clips.find(c=>c.media===app.project.media.find(m=>m.name==='quiet.wav').id).id`);
  await E(`(()=>{ app.select(['${qid}']); return 1 })()`);
  await sleep(250);
  await E(`document.querySelector('.ed-video-loud button').click()`);
  check((await E(`app.clip('${qid}').volume`)) === 2 && /too quiet/.test(await E(`window.__toasts.slice(-1)[0]`)), 'sound: a clip too quiet to reach it goes to 200 % and the message says so', await E(`window.__toasts.slice(-1)[0]`));
  await E(`(()=>{ app.edit(p=>{ p.clips=p.clips.filter(c=>c.id!=='${qid}'); }); app.select([]); return 1 })()`);
  // Level meter while playing.
  await E(`app.player.play(1)`);
  await sleep(900);
  const lv = await E(`(()=>{ const l=document.querySelector('.ed-video-level'); return {db:Number(l.dataset.db), w:l.firstChild.style.transform} })()`);
  check(lv.db > -30 && /scaleX\(0\.[3-9]|scaleX\(1/.test(lv.w), 'sound: the level meter moves while playing', JSON.stringify(lv));
  await E(`app.player.pause()`);
  await sleep(1500);
  const lv2 = await E(`document.querySelector('.ed-video-level').firstChild.style.transform`);
  check(/scaleX\(0(\.0\d*)?\)/.test(lv2), 'sound: and falls back when paused', lv2);
  // The export plays at the level set: clip sound at -16 with music 8 LU under it.
  await E(`(()=>{ app.evenLoudness(); app.edit(p=>{ p.loop={a:0,b:5,on:true}; p.duck.on=false; }); return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'summary');
  await E(`(()=>{ const ex=app.exportState; ex.preset=null; ex.aspect='project'; ex.quality='standard'; ex.limitMB=0; ex.format='mp4'; ex.range='loop'; return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'summary');
  const out = await exportNow(b, 'loudness.mp4');
  const L = ebur(out);
  check(L > -16.6 && L < -14.6, 'sound: the exported file measures about −15.4 LUFS (−16 plus music 8 LU under it)', `${L} LUFS`);
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'sound: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

/* ================================================================ beats: beat markers, cut to the beat */
if (run('beats')) {
  const b = await open();
  const { E } = b;
  await b.pick(F.drums, F.dot, F.music);
  await b.waitFor(`app.project.media.length===3 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready' && (m.kind!=='audio' || app.rtOf(m.id)?.audio))`, 30000, 'media ready');
  await E(`(()=>{ app.edit((p)=>{ p.clips=[]; p.markers=[]; }); const M=(n)=>app.project.media.find(m=>m.name===n); for (let i=0;i<3;i++) app.addMediaClip(M('dot.png'),'main',null); app.addMediaClip(M('drums.wav'),'au1',0); app.select([]); return 1 })()`);
  await sleep(300);
  const drumId = await E(`app.project.clips.find(c=>c.type==='audio').id`);
  await E(`(()=>{ app.select(['${drumId}']); return 1 })()`);
  await sleep(250);
  check(await E(`[...document.querySelectorAll('button')].some(x=>/Mark the beats/.test(x.textContent))`), 'beats: a music clip offers “Mark the beats” in the inspector');
  await E(`[...document.querySelectorAll('button')].find(x=>/Mark the beats/.test(x.textContent)).click()`);
  const toast = await E(`window.__toasts.slice(-1)[0]`);
  check(/^100 BPM/.test(toast), 'beats: it finds 100 BPM', toast);
  const bt = await E(`app.project.markers.filter(m=>m.beat).map(m=>m.t)`);
  const err = Math.max(...bt.map((t) => { const u = (((t - 0.3) % 0.6) + 0.6) % 0.6; return Math.min(u, 0.6 - u); }));
  check(bt.length >= 21 && bt.length <= 23 && err < 0.025, 'beats: a marker on every kick, each within 25 ms', `${bt.length} markers, worst ${(err * 1000).toFixed(0)} ms, first ${bt.slice(0, 3).join(', ')}`);
  await E(`(()=>{ const s=document.querySelector('select[aria-label="Which beats to mark"]'); s.value='4'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1 })()`);
  await E(`[...document.querySelectorAll('button')].find(x=>/Mark the beats/.test(x.textContent)).click()`);
  const bars = await E(`app.project.markers.filter(m=>m.beat).map(m=>m.t)`);
  check(bars.length >= 5 && bars.length <= 6 && near(bars[1] - bars[0], 2.4, 0.03), 'beats: “Every bar” marks every fourth beat and replaces the earlier markers', `${bars.length}: ${bars.join(', ')}`);
  // The Project panel sums the beat markers up instead of listing each one.
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Project]').click(); return 1 })()`);
  await sleep(200);
  const mlist = await E(`document.querySelector('.ed-video-markers').textContent`);
  check(/\d beat markers/.test(mlist) && (await E(`document.querySelectorAll('.ed-video-markers input').length`)) === 0, 'beats: the Project panel shows “N beat markers”, not a row each', mlist.slice(0, 80));
  check(await E(`(()=>{ const q=V.sanitizeProject(JSON.parse(JSON.stringify(app.project))); return q.markers.length===app.project.markers.length && q.markers.every(m=>m.beat===true) })()`), 'beats: project files keep beat markers as beat markers');
  // Every 2 beats, then cut to the beat: each picture ends on a beat marker.
  await E(`(()=>{ app.select(['${drumId}']); return 1 })()`);
  await sleep(200);
  await E(`(()=>{ const s=document.querySelector('select[aria-label="Which beats to mark"]'); s.value='2'; s.dispatchEvent(new Event('change',{bubbles:true})); return 1 })()`);
  await E(`[...document.querySelectorAll('button')].find(x=>/Mark the beats/.test(x.textContent)).click()`);
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Audio]').click(); return 1 })()`);
  await sleep(200);
  check(await E(`[...document.querySelectorAll('button')].some(x=>/Cut to the beat/.test(x.textContent))`), 'beats: the Audio panel offers “Cut to the beat” once there are beat markers');
  await E(`[...document.querySelectorAll('button')].find(x=>/Cut to the beat/.test(x.textContent)).click()`);
  const two = await E(`app.project.markers.filter(m=>m.beat).map(m=>m.t)`);
  const ends = await E(`V.mainClips(app.project).map(c=>+V.clipEnd(c).toFixed(3))`);
  check(ends.length === 3 && ends.every((e) => two.some((t) => Math.abs(t - e) < 0.002)), 'beats: every main-track picture now ends on a beat marker', `ends ${ends.join(', ')}; beats ${two.slice(0, 5).join(', ')}`);
  check(ends[0] >= 0.5 && ends[1] - ends[0] >= 0.5, 'beats: no clip is cut shorter than half a second', ends.join(', '));
  await b.key('z', META);
  check((await E(`V.mainClips(app.project).map(c=>V.clipDur(c))`)).every((d) => near(d, 4, 1e-6)), 'beats: one undo restores the clip lengths');
  await E(`[...document.querySelectorAll('button')].find(x=>/Remove beat markers/.test(x.textContent)).click()`);
  check((await E(`app.project.markers.length`)) === 0, 'beats: “Remove beat markers” clears them');
  // A held note has no beat: no markers are made up.
  await E(`(()=>{ const M=(n)=>app.project.media.find(m=>m.name===n); const c=app.addMediaClip(M('music.wav'),null,0); app.select([c.id]); return 1 })()`);
  await sleep(250);
  await E(`[...document.querySelectorAll('button')].find(x=>/Mark the beats/.test(x.textContent)).click()`);
  check(/No clear beat/.test(await E(`window.__toasts.slice(-1)[0]`)) && (await E(`app.project.markers.length`)) === 0, 'beats: a steady tone gets “No clear beat” and no markers', await E(`window.__toasts.slice(-1)[0]`));
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'beats: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

/* ================================================================ proxy: fast preview copies of 4K clips */
if (run('proxy')) {
  // 4K with fine detail: a 2-pixel checkerboard (a 720p copy can only show it as grey) over a moving test pattern.
  const checker = ffm(['-f', 'lavfi', '-i', "color=c=gray:s=3840x2160:d=1,geq=lum='255*mod(floor(X/2)+floor(Y/2),2)':cb=128:cr=128", '-frames:v', '1'], 'checker.png');
  const uhd = ffm(['-f', 'lavfi', '-i', 'testsrc2=duration=4:size=3840x2160:rate=30', '-loop', '1', '-t', '4', '-i', checker, '-filter_complex', '[0][1]overlay=enable=1:x=0:y=0:shortest=1,crop=3840:2160', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '60', '-pix_fmt', 'yuv420p'], 'uhd.mp4');
  const crop = (f, t) => spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', 'scale=3840:2160:flags=neighbor,crop=400:200:1700:980', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 }).stdout;
  // Sharpness: the mean step between neighbouring pixels (about 127 for a 2-pixel checkerboard, low once blurred).
  const detail = (a) => { let s = 0, n = 0; for (let y = 0; y < 200; y++) for (let x = 0; x < 399; x++) { s += Math.abs(a[y * 400 + x] - a[y * 400 + x + 1]); n++; } return s / n; };
  const b = await open();
  const { E, EA } = b;
  await E(`(()=>{ localStorage.removeItem('oxi-video-proxies'); return 1 })()`);
  await b.pick(uhd, F.red);
  await b.waitFor(`app.project.media.length===2 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready')`, 60000, 'media ready');
  const uid = await E(`app.project.media.find(m=>m.name==='uhd.mp4').id`), rid = await E(`app.project.media.find(m=>m.name==='red.mp4').id`);
  const t0 = Date.now();
  await b.waitFor(`app.rtOf('${uid}').proxyState==='ready'`, 90000, 'proxy ready');
  check(true, 'proxy: a 4K clip gets a fast preview copy in the background', `${((Date.now() - t0) / 1000).toFixed(1)} s for 4 s of 4K`);
  check(!(await E(`app.rtOf('${rid}').proxyState`)), 'proxy: a small clip does not');
  const dims = await EA(`new Promise(k=>{ const v=document.createElement('video'); v.muted=true; v.src=app.rtOf('${uid}').proxyUrl; v.onloadedmetadata=()=>k([v.videoWidth,v.videoHeight,+v.duration.toFixed(2)]); v.onerror=()=>k(null); })`);
  check(dims && dims[0] === 1280 && dims[1] === 720 && near(dims[2], 4, 0.1), 'proxy: the copy is 720p and as long as the clip', JSON.stringify(dims));
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Media]').click(); return 1 })()`);
  await sleep(300);
  check(/fast preview copy/.test(await E(`document.querySelector('.ed-video-bin').textContent`)), 'proxy: the media bin says the clip has a fast preview copy');
  // Seeking: the copy answers much faster than the 4K original.
  const seeks = await EA(`(async()=>{ const r=app.rtOf('${uid}'); const test=async(url)=>{ const v=document.createElement('video'); v.muted=true; v.preload='auto'; v.src=url; await new Promise(k=>v.addEventListener('loadeddata',k,{once:true})); const ts=[]; for(let i=0;i<14;i++){ const t=((i*1.37)%3.6)+0.1; const a=performance.now(); v.currentTime=t; await new Promise(k=>v.addEventListener('seeked',k,{once:true})); ts.push(performance.now()-a); } ts.sort((x,y)=>x-y); return ts[7]; }; return {orig:Math.round(await test(r.url)), copy:Math.round(await test(r.proxyUrl))} })()`);
  check(seeks.copy < seeks.orig, 'proxy: the copy seeks faster than the original (median)', `original ${seeks.orig} ms, copy ${seeks.copy} ms`);
  // The preview shows the clip from the copy.
  await E(`(()=>{ app.edit(p=>{ p.clips=[]; }); app.addMediaClip(app.media('${uid}'),'main',null); app.seek(1.5); return 1 })()`);
  await b.waitFor(`(()=>{ const c=document.querySelector('.ed-video-canvas'); const g=c.getContext('2d'); const d=g.getImageData(0,0,c.width,c.height).data; let n=0; for(let i=0;i<d.length;i+=400) if(d[i]+d[i+1]+d[i+2]>60) n++; return n>50 })()`, 15000, 'preview drawn');
  check(true, 'proxy: the preview draws the 4K clip');
  // The export reads the original: a 4K export matches the source closely, far better than the 720p copy could.
  await E(`(()=>{ app.edit(p=>{ p.settings.res=2160; p.loop={a:1,b:2,on:true}; }); return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('.ed-video-summary')`, 15000, 'summary');
  await E(`(()=>{ const ex=app.exportState; ex.preset=null; ex.aspect='project'; ex.quality='high'; ex.limitMB=0; ex.format='mp4'; ex.range='loop'; return 1 })()`);
  await EA(`app.openExport()`);
  await b.waitFor(`/3840×2160/.test(document.querySelector('.ed-video-summary').textContent)`, 15000, '4K summary');
  const ex4k = await exportNow(b, 'uhd-export.mp4');
  const proxyFile = path.join(fx, 'proxy-copy.mp4');
  await E(`(()=>{ app.lastExport={ blob: app.rtOf('${uid}').proxyFile, name:'proxy.mp4' }; return 1 })()`);
  await saveExport(b, proxyFile);
  const src = crop(uhd, 1.5), out = crop(ex4k, 0.5), viaCopy = crop(proxyFile, 1.5);
  const dSrc = detail(src), dOut = detail(out), dCopy = detail(viaCopy);
  check(dSrc > 100 && dOut > dSrc * 0.8 && dCopy < dSrc * 0.5, 'proxy: the 4K export keeps the fine detail the 720p copy loses (made from the original)', `detail: source ${dSrc.toFixed(0)}, export ${dOut.toFixed(0)}, copy ${dCopy.toFixed(0)}`);
  // Turning copies off drops them; on makes them again.
  await E(`(()=>{ document.querySelector('.ed-video-tab[aria-label=Project]').click(); return 1 })()`);
  await sleep(200);
  await E(`(()=>{ const l=[...document.querySelectorAll('label')].find(l=>/Fast preview copies/.test(l.textContent)); l.querySelector('input').click(); return 1 })()`);
  check(!(await E(`app.rtOf('${uid}').proxyUrl`)) && (await E(`localStorage.getItem('oxi-video-proxies')`)) === 'off', 'proxy: turning “Fast preview copies” off drops the copy and is remembered');
  await E(`(()=>{ const l=[...document.querySelectorAll('label')].find(l=>/Fast preview copies/.test(l.textContent)); l.querySelector('input').click(); return 1 })()`);
  await b.waitFor(`app.rtOf('${uid}').proxyState==='ready'`, 90000, 'proxy again');
  check(true, 'proxy: turning it on again makes a new copy');
  await E(`(()=>{ localStorage.removeItem('oxi-video-proxies'); return 1 })()`);
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'proxy: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

/* ================================================================ phone: the new controls with a finger at 390×844 */
if (run('phone')) {
  const b = await open({ width: 390, height: 844, mobile: true });
  const { E, EA } = b;
  const T = (type, pts) => b.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
  const fdrag = async (x0, y0, x1, y1, steps = 10) => { await T('touchStart', [[x0, y0]]); for (let i = 1; i <= steps; i++) { await sleep(16); await T('touchMove', [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]); } await T('touchEnd', []); await sleep(250); };
  await b.pick(F.red, F.blue, F.music);
  await b.waitFor(`app.project.media.length===3 && app.project.media.every(m=>app.rtOf(m.id)?.status==='ready')`, 30000, 'media ready');
  await E(`(()=>{ app.edit((p)=>{ p.clips=[]; }); const M=(n)=>app.project.media.find(m=>m.name===n); app.addMediaClip(M('red.mp4'),'main',null); app.addMediaClip(M('blue.mp4'),'main',null); app.addMediaClip(M('music.wav'),'au1',0); app.select([]); return 1 })()`);
  await sleep(400);
  const ids = await E(`(()=>{ const M=(n)=>app.project.media.find(m=>m.name===n).id; const f=(n)=>app.project.clips.find(c=>c.media===M(n)).id; return {red:f('red.mp4'), music:f('music.wav')} })()`);
  const tr = await E(`(()=>{ const t=document.querySelector('.ed-video-transport'); return {sw:t.scrollWidth, cw:t.clientWidth, meter:!!t.querySelector('.ed-video-level')} })()`);
  check(tr.meter && tr.sw <= tr.cw + 1, 'phone: the transport with the level meter fits 390 px', JSON.stringify(tr));
  // Zoom so the red clip is wide, select it with a tap, then drag its fade-in dot with a finger.
  await E(`(()=>{ app.pps=110; app.timeline.resize(); document.querySelector('.ed-video-tl-scroll').scrollLeft=0; return 1 })()`);
  await sleep(300);
  let r = await E(`(()=>{ const q=document.querySelector('.ed-video-clip[data-clip="${ids.red}"]').getBoundingClientRect(); return {x:q.left, y:q.top, w:q.width, h:q.height} })()`);
  const noHandleBefore = await E(`getComputedStyle(document.querySelector('.ed-video-clip[data-clip="${ids.red}"] .ed-video-clip-fade--in')).pointerEvents`);
  check(noHandleBefore === 'none', 'phone: fade dots ignore fingers until the clip is selected', noHandleBefore);
  await T('touchStart', [[r.x + r.w / 2, r.y + r.h / 2]]); await sleep(40); await T('touchEnd', []); await sleep(250);
  const fh = await E(`(()=>{ const q=document.querySelector('.ed-video-clip[data-clip="${ids.red}"] .ed-video-clip-fade--in').getBoundingClientRect(); return {x:q.left+q.width/2, y:q.top+q.height/2, w:q.width, h:q.height} })()`);
  check(fh.w >= 24 && fh.h >= 16, 'phone: a selected clip’s fade dot is a finger-sized target', JSON.stringify(fh));
  const pps = await E(`app.pps`);
  await fdrag(fh.x, fh.y, fh.x + pps * 1.0, fh.y);
  const vf = await E(`app.clip('${ids.red}').vfadeIn`);
  check(near(vf, 1, 0.25), 'phone: dragging the fade dot with a finger sets a fade of about 1 s', String(vf));
  // Moving the clip from its middle still works with the dots there.
  r = await E(`(()=>{ const q=document.querySelector('.ed-video-clip[data-clip="${ids.music}"]').getBoundingClientRect(); return {x:q.left, y:q.top, w:q.width, h:q.height} })()`);
  await T('touchStart', [[r.x + 120, r.y + r.h / 2]]); await sleep(40); await T('touchEnd', []); await sleep(250);
  const m0 = await E(`app.clip('${ids.music}').start`);
  await fdrag(r.x + 120, r.y + r.h / 2 + 4, r.x + 120 + pps, r.y + r.h / 2 + 4);
  const m1 = await E(`app.clip('${ids.music}').start`);
  check(m1 - m0 > 0.5, 'phone: dragging the middle of a selected clip still moves it', `${m0.toFixed(2)} → ${m1.toFixed(2)}`);
  // The export dialog: presets in two columns and the size summary in view.
  await EA(`app.openExport()`);
  await b.waitFor(`!!document.querySelector('[data-preset=vertical]')`, 15000, 'presets');
  const dl = await E(`(()=>{ const ps=[...document.querySelectorAll('.ed-video-expreset')].map(x=>x.getBoundingClientRect()); const sum=document.querySelector('.ed-video-summary').getBoundingClientRect(); const go=document.querySelector('.ed-video-export .ed-video-dlg-foot .btn--primary').getBoundingClientRect(); return {cols:new Set(ps.map(p=>Math.round(p.left))).size, sumIn:sum.top>=0&&sum.bottom<=innerHeight, goIn:go.bottom<=innerHeight&&go.top>=0, minH:Math.min(...ps.map(p=>p.height))} })()`);
  check(dl.cols === 2 && dl.minH >= 40, 'phone: the “Made for” presets sit in two columns of finger-sized buttons', JSON.stringify(dl));
  check(dl.sumIn && dl.goIn, 'phone: the size estimate and the Export button stay on screen', JSON.stringify(dl));
  check(!b.errors.some((x) => /exception|Uncaught/i.test(x)), 'phone: no errors in the console', b.errors.filter((x) => /exception|Uncaught/i.test(x)).slice(0, 2).join(' | '));
  await b.close();
}

console.log(`\n${R.passes} passed, ${R.fails} failed in ${Math.round((Date.now() - T0) / 1000)} s`);
process.exit(R.fails ? 1 : 0);
