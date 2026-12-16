// Makes the media fixtures the audio and video editor checks use (needs ffmpeg). Idempotent.
//   node site/scripts/dev/editors-fixtures.mjs <dir>
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function makeFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const sine = (f, d, rate = 48000) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=${rate}`];
  const jobs = {
    'a.wav': [...sine(440, 6), '-af', 'volume=4,pan=stereo|c0=c0|c1=c0'],
    'b.mp3': [...sine(880, 4, 44100), '-af', 'volume=4', '-ac', '1'],
    'c.m4a': [...sine(330, 3), '-af', 'volume=4', '-c:a', 'aac'],
    'd.flac': [...sine(550, 3), '-af', 'volume=4'],
    'e.ogg': [...sine(660, 3), '-af', 'volume=4', '-c:a', 'libopus'],
    'f.opus': [...sine(770, 3), '-af', 'volume=4', '-c:a', 'libopus'],
    'mono440.wav': [...sine(440, 6), '-af', 'volume=4', '-ac', '1'],
    'stereo-lr.wav': ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=4:sample_rate=48000', '-filter_complex', '[0][1]join=inputs=2:channel_layout=stereo,volume=4'],
    'g.mp4': ['-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', ...sine(500, 3), '-af', 'volume=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
    'a.mp4': ['-f', 'lavfi', '-i', 'testsrc2=duration=4:size=640x360:rate=30', ...sine(440, 4), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
    'b.webm': ['-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', ...sine(660, 3), '-c:v', 'libvpx', '-c:a', 'libopus', '-shortest'],
    'pic.png': ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1', '-frames:v', '1'],
    'music.mp3': [...sine(330, 6), '-af', 'volume=2'],
    // Level and effect fixtures (amplitude 0.5 = RMS 0.354 unless noted).
    'ramp.wav': ['-f', 'lavfi', '-i', 'aevalsrc=0.5*t/4*sin(2*PI*440*t):d=4:s=48000'],
    'low.wav': ['-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*100*t):d=3:s=48000'],
    'gate.wav': ['-f', 'lavfi', '-i', 'aevalsrc=if(lt(t\\,1)\\,0.5\\,0.01)*sin(2*PI*440*t):d=2:s=48000'],
    'quiet.wav': ['-f', 'lavfi', '-i', 'aevalsrc=0.1*sin(2*PI*440*t):d=3:s=48000'],
    // 15 minutes, 79 MB: the long-file checks.
    'long.wav': [...sine(220, 900, 44100), '-af', 'volume=4', '-ac', '1', '-c:a', 'pcm_s16le'],
    // 30 s video with a 2 s keyframe interval: shuttle and reverse-play checks.
    'long.mp4': ['-f', 'lavfi', '-i', 'testsrc2=duration=30:size=320x240:rate=25', ...sine(440, 30), '-af', 'volume=4', '-c:v', 'libx264', '-g', '50', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
    'hevc.mp4': ['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=25', ...sine(440, 2), '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
    // Hard cases for the import path.
    'opus-only.webm': [...sine(440, 3), '-c:a', 'libopus'],
    'a.mkv': ['-f', 'lavfi', '-i', 'testsrc2=duration=3:size=320x240:rate=25', ...sine(440, 3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
    'a.mov': ['-f', 'lavfi', '-i', 'testsrc2=duration=3:size=320x240:rate=25', ...sine(440, 3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
  };
  for (const [name, args] of Object.entries(jobs)) {
    const out = path.join(dir, name);
    if (fs.existsSync(out) && fs.statSync(out).size > 0) continue;
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, out], { encoding: 'utf8' });
    if (r.status !== 0) console.error(`fixture ${name}: ${r.stderr.trim().split('\n').pop()}`);
  }
  // A corrupt MP4: a real header, then garbage.
  const bad = path.join(dir, 'corrupt.mp4');
  if (!fs.existsSync(bad) && fs.existsSync(path.join(dir, 'g.mp4'))) {
    const src = fs.readFileSync(path.join(dir, 'g.mp4'));
    const out = Buffer.from(src.subarray(0, 2048));
    for (let i = 1024; i < 2048; i++) out[i] = (i * 131) & 255;
    fs.writeFileSync(bad, out);
  }
  // Not a media file at all, named like one.
  const txt = path.join(dir, 'notmedia.mp4');
  if (!fs.existsSync(txt)) fs.writeFileSync(txt, 'this is plain text, not a video');
  return dir;
}
if (process.argv[1] && process.argv[1].endsWith('editors-fixtures.mjs')) { console.log(makeFixtures(process.argv[2] || './fixtures')); }
