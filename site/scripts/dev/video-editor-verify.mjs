// Verifies the files written by video-editor-e2e.mjs with ffprobe / ffmpeg.
//   node site/scripts/dev/video-editor-verify.mjs [out dir]
// With an out dir: checks what an earlier video-editor-e2e.mjs run left there. Without one: runs the
// e2e script into a temp folder (removed at exit; needs the server, PORT as for the e2e script), then checks that.
import { execFileSync, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratchDir } from './editors-fixtures.mjs';
let out = process.argv[2];
if (!out) {
  out = scratchDir('video-verify');
  const r = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'video-editor-e2e.mjs'), '-', out], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { console.log((r.stdout || '').split('\n').filter((l) => /^FAIL/.test(l)).join('\n')); console.log(`FAIL  video-editor-e2e.mjs exited with ${r.status}`); process.exit(1); }
}
const rep = JSON.parse(fs.readFileSync(path.join(out, 'e2e-report.json'), 'utf8'));
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,duration,sample_rate,channels:format=duration', '-of', 'json', f]));
const rgb = (file, W, H, t) => execFileSync('ffmpeg', ['-v', 'error', ...(t !== undefined ? ['-ss', String(t)] : []), '-i', file, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 });
const fps = rep.final.settings.fps, expected = rep.final.dur;
const result = {};
let ok = true;
for (const f of ['mp4', 'webm']) {
  const file = path.join(out, `export.${f}`);
  const p = probe(file);
  const v = p.streams.find((s) => s.codec_type === 'video'), a = p.streams.find((s) => s.codec_type === 'audio');
  const dur = Number(p.format.duration);
  const frames = Number(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]).toString().trim());
  // Text check: the frame at the text time must match the render with text, not the one without.
  const W = 720, H = Math.round((720 * 16) / 9);
  const withT = rgb(path.join(out, 'ref-with.png'), W, H), without = rgb(path.join(out, 'ref-without.png'), W, H), got = rgb(file, W, H, rep.textTime + 0.5 / fps);
  let n = 0, dWith = 0, dWithout = 0;
  for (let i = 0; i < withT.length; i += 3) {
    const diff = Math.abs(withT[i] - without[i]) + Math.abs(withT[i + 1] - without[i + 1]) + Math.abs(withT[i + 2] - without[i + 2]);
    if (diff < 90) continue; // only pixels the text changes
    n++;
    for (let k = 0; k < 3; k++) { dWith += Math.abs(got[i + k] - withT[i + k]); dWithout += Math.abs(got[i + k] - without[i + k]); }
  }
  const r = {
    video: `${v.codec_name} ${v.width}x${v.height} ${v.r_frame_rate}`, audio: a ? `${a.codec_name} ${a.sample_rate} Hz ${a.channels} ch` : 'MISSING',
    duration: dur, expected, durationOk: Math.abs(dur - expected) <= 1 / fps + 1e-6, frames, framesExpected: Math.round(expected * fps),
    textPixels: n, meanErrVsWithText: +(dWith / Math.max(1, n * 3)).toFixed(1), meanErrVsWithoutText: +(dWithout / Math.max(1, n * 3)).toFixed(1),
  };
  // Sound: music and clip audio must be there (not silence).
  const vd = spawnSync('ffmpeg', ['-v', 'info', '-i', file, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  r.meanVolumeDb = Number((/mean_volume: (-?[\d.]+) dB/.exec(vd) || [])[1]);
  r.audioOk = r.meanVolumeDb > -35;
  r.textOk = n > 500 && r.meanErrVsWithText * 3 < r.meanErrVsWithoutText;
  r.sizeOk = v.width === 1080 && v.height === 1920 && Boolean(a);
  ok = ok && r.audioOk && r.durationOk && r.textOk && r.sizeOk && frames === r.framesExpected;
  result[f] = r;
}
const g = probe(path.join(out, 'export.gif'));
result.gif = { size: `${g.streams[0].width}x${g.streams[0].height}`, duration: Number(g.format.duration), expected: rep.exportGif.duration };
result.gif.ok = Math.abs(result.gif.duration - result.gif.expected) < 0.05;
const pg = probe(path.join(out, 'export.png'));
result.png = { size: `${pg.streams[0].width}x${pg.streams[0].height}` };
ok = ok && result.gif.ok && result.png.size === '1080x1920';
console.log(JSON.stringify(result, null, 1));
console.log(ok ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED');
process.exit(ok ? 0 : 1);
