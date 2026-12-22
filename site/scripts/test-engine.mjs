#!/usr/bin/env node
// End-to-end test of the in-browser engine tools on the real site, in headless Chrome.
//
//   node site/scripts/stage-engine.mjs          # once: site/engine from crates/oxi-wasm/dist
//   node site/scripts/test-engine.mjs           # both modes: _headers (Cloudflare) and none (GitHub Pages)
//   node site/scripts/test-engine.mjs --mode headers|plain [--only pdf-compress,age-encrypt]
//
// Serves site/ with serve.mjs, opens it in a fresh Chrome profile, checks the page loads
// without console errors and every tool has a runner, then for each "wasm:*" tool clicks
// through the Simple-mode UI: choose a file, fill the options, Run, press Download, and
// checks the downloaded bytes. Inputs are generated here (Markdown, CSV, a PPTX built in
// code) and with the oxi CLI (target/cli/oxi or target/debug/oxi) for PDF, DOCX, XLSX and 7z.
// Audio and video inputs are made with a local ffmpeg (H.264, HEVC, VP9, a GIF, a ~49 MB MP4)
// plus crates/oxi-audio/tests/fixtures; without ffmpeg the Audio & Video cases are skipped.
// Chrome: CHROME_BIN, or Chrome for Testing from Playwright's cache. No npm packages.
import { spawn, spawnSync } from 'node:child_process';
import { seedProfile } from './dev/chrome-profile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '..');
const repo = path.resolve(site, '..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const modes = arg('--mode') ? [arg('--mode')] : ['headers', 'plain'];
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (fs.existsSync(cache)) {
    for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
        const p = path.join(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (fs.existsSync(p)) return p;
  return null;
}

/* ------------------------------------------------------------ fixtures */
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zipStore(entries) {
  const parts = []; const central = []; let off = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name); const d = Buffer.from(text); const c = crc32(d);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(c, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(c, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(h, n, d); central.push(ch, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
function pptx() {
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main', A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rels = (...r) => `${x}<Relationships xmlns="${PR}">${r.map(([id, t, tg]) => `<Relationship Id="${id}" Type="${T}${t}" Target="${tg}"/>`).join('')}</Relationships>`;
  const tree = (inner = '') => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
  const ns = `xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"`;
  const ct = 'application/vnd.openxmlformats-officedocument.presentationml.';
  return zipStore([
    ['[Content_Types].xml', `${x}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="${ct}presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="${ct}slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${ct}slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${ct}slideMaster+xml"/></Types>`],
    ['_rels/.rels', rels(['rId1', 'officeDocument', 'ppt/presentation.xml'])],
    ['ppt/presentation.xml', `${x}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'])],
    ['ppt/slideMasters/slideMaster1.xml', `${x}<p:sldMaster ${ns}>${tree()}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
    ['ppt/slideLayouts/slideLayout1.xml', `${x}<p:sldLayout ${ns}>${tree()}</p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'])],
    ['ppt/slides/slide1.xml', `${x}<p:sld ${ns}>${tree('<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="4000"/><a:t>Hello from Oxibench</a:t></a:r></a:p></p:txBody></p:sp>')}</p:sld>`],
    ['ppt/slides/_rels/slide1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
  ]);
}

const oxi = ['target/cli/oxi', 'target/debug/oxi'].map((p) => path.join(repo, p)).find((p) => fs.existsSync(p));
if (!oxi) { console.log('no oxi CLI in target/cli or target/debug: cannot make PDF/DOCX/XLSX/7z fixtures. NOT run.'); process.exit(2); }
const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-site-fx-'));
const cli = (args, env = {}) => {
  const r = spawnSync(oxi, ['-y', ...args], { cwd: fx, env: { ...process.env, ...env }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`oxi ${args.join(' ')}: ${r.stderr}`);
  return r.stdout + r.stderr;
};
fs.writeFileSync(path.join(fx, 'notes.md'), '# Quarterly report\n\nHello **world**. Plain text for the engine.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
fs.writeFileSync(path.join(fx, 'book.csv'), 'name,qty\napple,3\npear,5\n');
fs.writeFileSync(path.join(fx, 'deck.pptx'), pptx());
cli(['notes.md', 'report.pdf']);
cli(['notes.md', 'letter.docx']);
cli(['book.csv', 'book.xlsx']);
cli(['archive', 'create', 'notes.md', 'book.csv', '-o', 'pack.7z']);
cli(['pdf', 'protect', 'report.pdf', '-o', 'locked.pdf'], { OXI_PASSWORD: 'secret' });
// For the ML tools: a page of text (PNG and a one-page "scan" PDF) and a simple subject.
fs.writeFileSync(path.join(fx, 'text.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"><rect width="900" height="300" fill="white"/><text x="40" y="170" font-family="Liberation Sans, Arial" font-size="72" fill="black">HELLO OXIBENCH</text></svg>');
fs.writeFileSync(path.join(fx, 'subject.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#9ec5e8"/><circle cx="160" cy="130" r="70" fill="#d2452b"/><rect x="140" y="40" width="40" height="40" fill="#2b6d1f"/></svg>');
cli(['text.svg', 'text.png']);
cli(['subject.svg', 'subject.png']);
cli(['pdf', 'merge', 'text.png', '-o', 'scan.pdf']);
// Model files: the local model directory of `oxi models download` (never downloaded here).
const modelDir = process.env.OXI_MODEL_DIR || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support/oxibench/models' : '.local/share/oxibench/models');
const modelFile = (p) => { const f = path.join(modelDir, p); return fs.existsSync(f) ? fs.readFileSync(f) : null; };
const fixture = (n) => fs.readFileSync(path.join(fx, n));

/* ------------------------------------------------------------ cases */
const starts = (b, s) => Buffer.from(b.subarray(0, s.length)).toString('latin1') === s;
const probe = (name, bytes) => { fs.writeFileSync(path.join(fx, `out-${name}`), bytes); return cli(['probe', `out-${name}`]); };
function unzipNames(buf) {
  const names = []; let i = 0;
  while ((i = buf.indexOf(Buffer.from([0x50, 0x4b, 1, 2]), i)) >= 0) { const n = buf.readUInt16LE(i + 28); names.push(buf.subarray(i + 46, i + 46 + n).toString()); i += 46; }
  return names;
}
const CASES = [
  { id: 'pdf-compress', files: ['report.pdf'], check: (o) => o.name.endsWith('.pdf') && starts(o.bytes, '%PDF') },
  { id: 'pdf-protect', files: ['report.pdf'], pw: ['secret', 'secret'], check: (o) => starts(o.bytes, '%PDF') && /encrypted: true/.test(probe('p.pdf', o.bytes)) },
  { id: 'pdf-unlock', label: 'pdf-unlock (wrong password)', files: ['locked.pdf'], pw: ['nope'], expectErr: /E-[A-Z-]+/ },
  { id: 'pdf-unlock', files: ['locked.pdf'], pw: ['secret'], check: (o) => starts(o.bytes, '%PDF') && !/encrypted: true/.test(probe('u.pdf', o.bytes)) },
  { id: 'pdf-to-svg', files: ['report.pdf'], check: (o) => o.name.endsWith('.svg') && /<svg/.test(o.bytes.toString('utf8', 0, 400)) },
  { id: 'pdf-to-word', files: ['report.pdf'], check: (o) => o.name.endsWith('.docx') && starts(o.bytes, 'PK') && /docx/.test(probe('w.docx', o.bytes)) },
  { id: 'pdf-strip', files: ['report.pdf'], check: (o) => starts(o.bytes, '%PDF') },
  { id: 'docx-to-pdf', files: ['letter.docx'], check: (o) => o.name.endsWith('.pdf') && starts(o.bytes, '%PDF') },
  { id: 'md-to-pdf', files: ['notes.md'], check: (o) => o.name.endsWith('.pdf') && starts(o.bytes, '%PDF') },
  { id: 'docx-to-md', files: ['letter.docx'], check: (o) => o.name.endsWith('.md') && /Quarterly report/.test(o.bytes.toString()) },
  { id: 'pptx-to-pdf', files: ['deck.pptx'], check: (o) => o.name.endsWith('.pdf') && starts(o.bytes, '%PDF') },
  { id: 'xlsx-to-csv', files: ['book.xlsx'], check: (o) => o.name.endsWith('.csv') && /apple,3/.test(o.bytes.toString()) },
  { id: 'tar-create', files: ['notes.md', 'book.csv'], check: (o) => o.bytes[0] === 0x1f && o.bytes[1] === 0x8b && zlib.gunzipSync(o.bytes).includes('Quarterly report') },
  { id: '7z-extract', files: ['pack.7z'], zip: true, check: (o) => { const n = unzipNames(o.bytes); return n.includes('notes.md') && n.includes('book.csv'); } },
  { id: 'zstd-compress', files: ['notes.md'], check: (o) => o.bytes.readUInt32LE(0) === 0xfd2fb528 },
  { id: 'age-encrypt', files: ['notes.md'], pw: ['secret', 'secret'], check: (o) => {
    if (!starts(o.bytes, 'age-encryption.org/v1')) return false;
    fs.writeFileSync(path.join(fx, 'n.age'), o.bytes);
    cli(['crypto', 'decrypt', 'n.age', '-o', 'n.txt'], { OXI_PASSWORD: 'secret' });
    return fs.readFileSync(path.join(fx, 'n.txt'), 'utf8').includes('Quarterly report');
  } },
];

/* ------------------------------------------------------------ audio & video */
const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => fs.existsSync(p))
  || (spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : null);
const ff = (args) => {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: fx, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${r.stderr}`);
};
const ffprobe = (name, entries, extra = []) => {
  const bin = ffmpeg && ffmpeg.replace(/ffmpeg$/, 'ffprobe');
  const r = spawnSync(bin, ['-v', 'error', ...extra, '-show_entries', entries, '-of', 'default=nw=1', path.join(fx, name)], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
};
/** Size, frame count and length (s) of a GIF, as ffprobe reads it. */
const gifStats = (name, bytes) => {
  saved(name, bytes);
  const out = ffprobe(name, 'stream=nb_read_frames:format=duration', ['-count_frames']);
  return { w: bytes.readUInt16LE(6), h: bytes.readUInt16LE(8), frames: Number((/nb_read_frames=(\d+)/.exec(out) || [])[1]), secs: Number((/duration=([\d.]+)/.exec(out) || [])[1]) };
};
const media = { ok: false, hevc: false, why: 'no ffmpeg on PATH' };
if (ffmpeg) {
  try {
    const src = (d, size = '320x240', rate = 25) => ['-f', 'lavfi', '-i', `testsrc=size=${size}:rate=${rate}:duration=${d}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${d}`];
    ff([...src(4), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-shortest', 'clip.mp4']);
    ff([...src(2, '160x120', 10), '-c:v', 'libvpx-vp9', '-c:a', 'libopus', '-shortest', 'clip.webm']);
    ff(['-f', 'lavfi', '-i', 'testsrc=size=120x90:rate=10:duration=1', 'anim.gif']);
    // A phone-sized clip: 10 s of it at full size is over the engine's pixel limit, so the GIF must be scaled as it decodes.
    ff([...src(12, '1920x1080', 30), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-pix_fmt', 'yuv420p', '-g', '60', '-bf', '2', '-c:a', 'aac', '-shortest', 'long.mp4']);
    ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-ac', '2', 'tone.wav']);
    media.ok = true;
    try { ff([...src(3), '-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'clip.mov']); media.hevc = true; } catch {
      try { ff([...src(3), '-c:v', 'hevc_videotoolbox', '-tag:v', 'hvc1', '-c:a', 'aac', '-shortest', 'clip.mov']); media.hevc = true; } catch { /* no HEVC encoder */ }
    }
    // A 1080p HEVC clip: the browser path must encode at the GIF's size, not full size.
    if (media.hevc) { try { ff([...src(3, '1920x1080', 30), '-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'hevc1080.mov']); } catch { /* covered by clip.mov */ } }
    // A portrait phone clip: landscape pixels with a display rotation.
    if (media.hevc) { try { ff(['-display_rotation', '90', '-i', 'clip.mov', '-c', 'copy', 'portrait.mov']); } catch { /* old ffmpeg: no portrait case */ } }
    // What an iPhone records by default: 10-bit HEVC, BT.2020 colours, HLG HDR.
    if (media.hevc) {
      try {
        ff([...src(3), '-vf', 'scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le', '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le',
          '-x265-params', 'colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=error', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc',
          '-c:a', 'aac', '-shortest', 'hdr.mov']);
        media.hdr = true;
      } catch { /* no 10-bit x265 */ }
    }
  } catch (e) { media.why = e.message.split('\n')[0]; }
}
for (const f of ['sine.mp3', 'sine.m4a']) fs.copyFileSync(path.join(repo, 'crates/oxi-audio/tests/fixtures', f), path.join(fx, f));
const isMp4 = (b) => b.subarray(4, 8).toString('latin1') === 'ftyp';
const isPng = (b) => b.readUInt32BE(0) === 0x89504e47;
const wav = (b) => starts(b, 'RIFF') && b.subarray(8, 12).toString('latin1') === 'WAVE';
// An MP3 stream: optional ID3v2 tag, then an MPEG audio frame sync (11 set bits).
const mp3 = (b) => { let i = starts(b, 'ID3') && b.length > 10 ? 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) : 0; return b.length > i + 1 && b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0; };
const saved = (name, bytes) => { fs.writeFileSync(path.join(fx, name), bytes); return name; };
/** Codec names and decoded video frame count, to compare a remux with its source. */
const streamsOf = (name) => {
  const bin = ffmpeg && ffmpeg.replace(/ffmpeg$/, 'ffprobe');
  const codecs = ffprobe(name, 'stream=codec_name').match(/codec_name=\w+/g) || [];
  const r = spawnSync(bin, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', path.join(fx, name)], { encoding: 'utf8' });
  return `${codecs.join(' ')} frames=${r.status === 0 ? r.stdout.trim() : '?'}`;
};
/** True when ffmpeg decodes the whole audio stream of a saved file without one error
 *  (ffprobe names the codec from the sample entry alone, even when its config is missing). */
const audioDecodes = (name) => {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', path.join(fx, name), '-map', '0:a:0', '-f', 'null', '-'], { encoding: 'utf8' });
  return r.status === 0 && !(r.stderr || '').trim();
};
/** Streams of a video as ffprobe sees them: { video: {codec,w,h}, audio: codec|null, secs }. */
const vprobe = (name, bytes) => {
  saved(name, bytes);
  const out = ffprobe(name, 'stream=codec_type,codec_name,width,height:format=duration');
  const blocks = out.split(/(?=codec_name=)/).filter((b) => /codec_type=/.test(b));
  const v = blocks.find((b) => /codec_type=video/.test(b)) || '';
  const a = blocks.find((b) => /codec_type=audio/.test(b));
  const get = (b, k) => (new RegExp(`${k}=([^\\n]+)`).exec(b) || [])[1];
  return { video: { codec: get(v, 'codec_name'), w: Number(get(v, 'width')), h: Number(get(v, 'height')) }, audio: a ? get(a, 'codec_name') : null, secs: Number(get(out, 'duration')) };
};
const MEDIA_CASES = [
  { id: 'video-trim', files: ['clip.mp4'], opts: { start: '1', end: '0:03' }, preview: 'video', check: (o) => o.name === 'clip-trimmed.mp4' && isMp4(o.bytes) && Number((/duration=([\d.]+)/.exec(ffprobe(saved('t.mp4', o.bytes), 'format=duration')) || [])[1]) <= 2.6 },
  { id: 'video-convert', label: 'video-convert (H.264 MP4 to MKV)', files: ['clip.mp4'], opts: { format: 'mkv' }, check: (o) => o.name === 'clip.mkv' && starts(o.bytes, '\x1aE\xdf\xa3') && streamsOf(saved('c.mkv', o.bytes)) === streamsOf('clip.mp4') && /h264 codec_name=aac/.test(streamsOf('c.mkv')) },
  { id: 'video-convert', label: 'video-convert (VP9+Opus WebM to MP4)', files: ['clip.webm'], opts: { format: 'mp4' }, check: (o) => o.name === 'clip.mp4' && isMp4(o.bytes) && streamsOf(saved('c.mp4', o.bytes)) === streamsOf('clip.webm') && /vp9 codec_name=opus/.test(streamsOf('c.mp4')) },
  { id: 'video-convert', label: 'video-convert (Automatic: MP4 becomes MOV)', files: ['clip.mp4'], opts: { format: 'auto' }, check: (o) => o.name === 'clip.mov' },
  { id: 'video-extract-audio', files: ['clip.mp4'], opts: { to: 'track' }, preview: 'audio', check: (o) => o.name === 'clip.m4a' && isMp4(o.bytes) && /codec_name=aac/.test(ffprobe(saved('a.m4a', o.bytes), 'stream=codec_name')) },
  { id: 'video-strip', files: ['clip.mp4'], check: (o) => o.name === 'clip-clean.mp4' && isMp4(o.bytes) },
  { id: 'video-info', files: ['clip.mp4'], text: /H\.264[\s\S]*320[\s\S]*AAC/ },
  { id: 'video-to-gif', files: ['clip.webm'], opts: { start: '0', duration: '1' }, preview: 'img', check: (o) => o.name === 'clip.gif' && starts(o.bytes, 'GIF89a') },
  { id: 'video-thumbnail', files: ['clip.mp4'], opts: { time: '0' }, preview: 'img', check: (o) => o.name === 'clip.png' && isPng(o.bytes) },
  { id: 'video-thumbnail', label: 'video-thumbnail (JPEG from VP9 at 1 s)', files: ['clip.webm'], opts: { time: '1', img: 'jpeg' }, check: (o) => /\.jpe?g$/.test(o.name) && o.bytes[0] === 0xff && o.bytes[1] === 0xd8 },
  { id: 'video-frames', files: ['clip.webm'], opts: { step: '5' }, zip: true, check: (o) => unzipNames(o.bytes).filter((n) => n.endsWith('.png')).length === 4 },
  { id: 'video-extract-audio', label: 'video-extract-audio (MP4 to WAV)', files: ['clip.mp4'], opts: { to: 'wav' },
    check: (o) => o.name === 'clip.wav' && wav(o.bytes) && o.bytes.length > 100000 },
  // Compress video: the browser re-encodes the picture as H.264, the engine copies the original sound in.
  { id: 'video-compress', label: 'video-compress (H.264 + AAC: sound copied, never scaled up)', files: ['clip.mp4'], opts: { size: '720', quality: 'balanced', sound: 'keep' },
    check: (o) => { const p = vprobe('c1.mp4', o.bytes); return o.name === 'clip-compressed.mp4' && p.video.codec === 'h264' && p.video.w === 320 && p.video.h === 240 && p.audio === 'aac' && Math.abs(p.secs - 4) < 0.3 && audioDecodes('c1.mp4'); } },
  { id: 'video-compress', label: 'video-compress (sound removed)', files: ['clip.mp4'], opts: { size: '480', quality: 'small', sound: 'mute' },
    check: (o) => { const p = vprobe('c2.mp4', o.bytes); return p.video.codec === 'h264' && p.audio === null; } },
  { id: 'video-compress', label: 'video-compress (VP9 + Opus WebM to MP4, Opus kept)', files: ['clip.webm'], opts: { size: '0', quality: 'high', sound: 'keep' },
    check: (o) => { const p = vprobe('c3.mp4', o.bytes); return o.name === 'clip.mp4' && p.video.codec === 'h264' && p.video.w === 160 && p.audio === 'opus' && audioDecodes('c3.mp4'); } },
  // The fixture is a flat test pattern at CRF 35 (already tiny), so check the bitrate target instead of
  // "smaller than the source": Smaller file at 720p30 aims at 0.05 bit/pixel, about 1.4 Mbit/s.
  { id: 'video-compress', label: 'video-compress (12 s of 1080p30 to 720p at the Smaller bitrate)', files: ['long.mp4'], opts: { size: '720', quality: 'small', sound: 'keep' },
    check: (o) => { const p = vprobe('c4.mp4', o.bytes); return p.video.w === 1280 && p.video.h === 720 && p.audio === 'aac' && Math.abs(p.secs - 12) < 0.3 && (o.bytes.length * 8) / 12 < 2.2e6; } },
  { id: 'video-to-gif', label: 'video-to-gif (H.264 MP4 with B-frames)', files: ['clip.mp4'], opts: { start: '0', duration: '1' }, check: (o) => o.name === 'clip.gif' && starts(o.bytes, 'GIF89a') },
  { id: 'video-to-gif', label: 'video-to-gif (10 s of 1080p30: 480 px, 15 fps, cut exactly)', files: ['long.mp4'], opts: { start: '1', duration: '10' },
    check: (o) => { const g = gifStats('l.gif', o.bytes); return o.name === 'long.gif' && g.w === 480 && g.h === 270 && Math.abs(g.frames - 150) <= 1 && Math.abs(g.secs - 10) < 0.15; } },
  { id: 'video-frames', label: 'video-frames (H.264 MP4)', files: ['clip.mp4'], opts: { step: '10' }, zip: true, check: (o) => unzipNames(o.bytes).filter((n) => n.endsWith('.png')).length >= 2 },
  { id: 'gif-to-video', files: ['anim.gif'], opts: { format: 'mp4' }, check: (o) => o.name === 'anim.mp4' && isMp4(o.bytes) && /codec_name=av1/.test(ffprobe(saved('g.mp4', o.bytes), 'stream=codec_name')) },
  { id: 'audio-convert', files: ['sine.mp3'], opts: { to: 'flac' }, preview: 'audio', check: (o) => o.name === 'sine.flac' && starts(o.bytes, 'fLaC') },
  { id: 'audio-convert', label: 'audio-convert (M4A to Opus)', files: ['sine.m4a'], opts: { to: 'opus' }, check: (o) => o.name === 'sine.opus' && starts(o.bytes, 'OggS') && o.bytes.includes('OpusHead') },
  { id: 'audio-trim', files: ['tone.wav'], opts: { start: '0.5', end: '0:01.5' }, preview: 'audio', check: (o) => o.name === 'tone-trimmed.wav' && wav(o.bytes) && Math.abs(o.bytes.length - 176444) < 2000 },
  { id: 'audio-trim', label: 'audio-trim (bad time is refused)', files: ['tone.wav'], opts: { start: 'abc' }, expectErr: /E-SITE-TIME/ },
  { id: 'audio-fade', files: ['sine.mp3'], opts: { fade_in: '0.1', fade_out: '0.1' }, check: (o) => o.name === 'sine-faded.mp3' && mp3(o.bytes) },
  { id: 'audio-volume', files: ['tone.wav'], opts: { db: '-6' }, check: (o) => wav(o.bytes) && Math.abs(o.bytes.readInt16LE(44 + 2 * 200)) < Math.abs(fixture('tone.wav').readInt16LE(44 + 2 * 200)) + 1 },
  { id: 'audio-normalize', files: ['tone.wav'], opts: { target: '-23' }, check: (o) => wav(o.bytes) },
  { id: 'audio-silence', files: ['tone.wav'], check: (o) => wav(o.bytes) },
  { id: 'audio-resample', files: ['tone.wav'], opts: { rate: '16000', channels: 'mono' }, check: (o) => wav(o.bytes) && o.bytes.readUInt32LE(24) === 16000 && o.bytes.readUInt16LE(22) === 1 },
  { id: 'audio-tags', files: ['sine.mp3'], opts: { title: 'Oxibench tune', artist: 'Test' }, check: (o) => o.name === 'sine-tagged.mp3' && o.bytes.includes('Oxibench tune') },
  { id: 'audio-strip', files: ['sine.mp3'], check: (o) => o.name === 'sine-clean.mp3' && !starts(o.bytes, 'ID3') },
  { id: 'audio-info', files: ['sine.mp3'], text: /LUFS[\s\S]*dBTP/ },
  { id: 'audio-waveform', files: ['tone.wav'], opts: { size: '800x200' }, preview: 'img', check: (o) => isPng(o.bytes) && o.bytes.readUInt32BE(16) === 800 && o.bytes.readUInt32BE(20) === 200 },
];
/** PSNR (dB) of an image against the exact test-pattern frame the fixtures were made from (ground truth),
 *  optionally turned with an ffmpeg transpose filter. */
// 4:2:0 colour alone caps this saturated pattern near 28 dB; ffmpeg's own decode of clip.mov reaches 27.6.
const psnrTruth = (img, t, turn = '') => {
  const truth = `testsrc=size=320x240:rate=25:duration=3,trim=start=${t},setpts=PTS-STARTPTS${turn ? ',' + turn : ''}`;
  const r = spawnSync(ffmpeg, ['-v', 'info', '-i', path.join(fx, img), '-f', 'lavfi', '-i', truth, '-frames:v', '1', '-lavfi', '[0:v]format=rgb24[a];[1:v]format=rgb24[b];[a][b]psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /average:([\d.]+|inf)/.exec(r.stderr || '');
  return m ? (m[1] === 'inf' ? 99 : Number(m[1])) : 0;
};
const HEVC_CASES = [
  { id: 'video-trim', label: 'video-trim (HEVC MOV, no decode)', files: ['clip.mov'], opts: { start: '1' }, check: (o) => o.name === 'clip-trimmed.mov' && /codec_name=hevc/.test(ffprobe(saved('h.mov', o.bytes), 'stream=codec_name')) },
  { id: 'video-convert', label: 'video-convert (HEVC MOV to WebM is refused in plain words)', files: ['clip.mov'], opts: { format: 'webm' }, expectErr: /HEVC \(H\.265\), which WebM cannot hold[\s\S]*Pick MKV instead/ },
  { id: 'video-convert', label: 'video-convert (HEVC MOV to MP4)', files: ['clip.mov'], opts: { format: 'mp4' }, check: (o) => o.name === 'clip.mp4' && /codec_name=hevc/.test(ffprobe(saved('h.mp4', o.bytes), 'stream=codec_name')) && audioDecodes('h.mp4') },
  { id: 'video-extract-audio', label: 'video-extract-audio (HEVC MOV: the sound plays)', files: ['clip.mov'], opts: { to: 'track' }, check: (o) => o.name === 'clip.m4a' && isMp4(o.bytes) && audioDecodes(saved('h.m4a', o.bytes)) },
  { id: 'video-info', label: 'video-info (HEVC MOV)', files: ['clip.mov'], text: /HEVC \(H\.265\)/ },
  // The engine cannot decode HEVC; a browser that can (Chrome on macOS, Safari) decodes the stretch first:
  // lossless APNG frames for GIFs, H.264 for the other frame tools.
  { id: 'video-to-gif', label: 'video-to-gif (HEVC, decoded by the browser)', files: ['clip.mov'], opts: { start: '1', duration: '1' }, browser: true,
    // Lossless APNG frames from the browser score ~25 dB on the first frame; the old H.264 hand-over 23.8.
    check: (o) => { const q = psnrTruth(saved('h.gif', o.bytes), 1); return o.name === 'clip.gif' && starts(o.bytes, 'GIF89a') && o.bytes.readUInt16LE(6) === 320 && o.bytes.readUInt16LE(8) === 240 && Math.abs(gifStats('h.gif', o.bytes).frames - 15) <= 1 && q > 24.4; } },
  { id: 'video-to-gif', label: 'video-to-gif (1080p HEVC: the browser encodes at GIF size)', files: ['hevc1080.mov'], opts: { start: '0.5', duration: '2' }, browser: true,
    check: (o) => o.name === 'hevc1080.gif' && starts(o.bytes, 'GIF89a') && o.bytes.readUInt16LE(6) === 480 && o.bytes.readUInt16LE(8) === 270
      && Math.abs(gifStats('h1.gif', o.bytes).frames - 30) <= 1 },
  { id: 'video-thumbnail', label: 'video-thumbnail (HEVC at 2 s, decoded by the browser)', files: ['clip.mov'], opts: { time: '2', img: 'png' }, browser: true,
    check: (o) => o.name === 'clip.png' && isPng(o.bytes) && o.bytes.readUInt32BE(16) === 320 && o.bytes.readUInt32BE(20) === 240 && psnrTruth(saved('h.png', o.bytes), 2) > Math.max(23, psnrTruth('h.png', 1) + 5) },
  { id: 'video-frames', label: 'video-frames (HEVC at 0.5 s and 2 s, decoded by the browser)', files: ['clip.mov'], opts: { times: '0.5, 2' }, zip: true, browser: true,
    check: (o) => unzipNames(o.bytes).filter((n) => n.endsWith('.png')).length === 2 },
  { id: 'video-frames', label: 'video-frames (HEVC every 25th frame: the browser\'s own stills)', files: ['clip.mov'], opts: { times: '', step: '25' }, zip: true, browser: true,
    check: (o) => {
      const names = unzipNames(o.bytes).filter((n) => n.endsWith('.png')).sort();
      if (names.length !== 3) return false;
      // The second still is frame 25, the picture at 1 s.
      const z = saved('h25.zip', o.bytes);
      fs.writeFileSync(path.join(fx, 'h25.png'), spawnSync('unzip', ['-p', path.join(fx, z), names[1]]).stdout);
      return psnrTruth('h25.png', 1) > Math.max(23, psnrTruth('h25.png', 0) + 3);
    } },
  { id: 'video-thumbnail', label: 'video-thumbnail (portrait HEVC comes out upright)', files: ['portrait.mov'], opts: { time: '1', img: 'png' }, browser: true,
    check: (o) => o.name === 'portrait.png' && o.bytes.readUInt32BE(16) === 240 && o.bytes.readUInt32BE(20) === 320 && psnrTruth(saved('p.png', o.bytes), 1, 'transpose=2') > Math.max(23, psnrTruth('p.png', 1, 'transpose=1') + 10) },
  { id: 'video-thumbnail', label: 'video-thumbnail (10-bit HLG HDR HEVC, like an iPhone)', files: ['hdr.mov'], opts: { time: '2', img: 'png' }, browser: true, hdr: true,
    // HLG is tone-mapped to the screen's colours, so it sits a few dB under SDR; still clearly the right frame.
    check: (o) => o.name === 'hdr.png' && o.bytes.readUInt32BE(16) === 320 && o.bytes.readUInt32BE(20) === 240 && psnrTruth(saved('hdr.png', o.bytes), 2) > Math.max(18, psnrTruth('hdr.png', 1) + 5) },
  { id: 'video-to-gif', label: 'video-to-gif (10-bit HLG HDR HEVC)', files: ['hdr.mov'], opts: { start: '0', duration: '1' }, browser: true, hdr: true,
    check: (o) => o.name === 'hdr.gif' && starts(o.bytes, 'GIF89a') },
  { id: 'video-compress', label: 'video-compress (1080p iPhone-style HEVC to 720p H.264, sound kept)', files: ['hevc1080.mov'], opts: { size: '720', quality: 'balanced', sound: 'keep' },
    check: (o) => { const p = vprobe('c5.mp4', o.bytes); return o.name === 'hevc1080.mp4' && p.video.codec === 'h264' && p.video.w === 1280 && p.video.h === 720 && p.audio === 'aac' && Math.abs(p.secs - 3) < 0.3 && audioDecodes('c5.mp4'); } },
  { id: 'video-compress', label: 'video-compress (portrait HEVC comes out upright)', files: ['portrait.mov'], opts: { size: '0', quality: 'balanced', sound: 'keep' },
    check: (o) => { const p = vprobe('c6.mp4', o.bytes); return p.video.w === 240 && p.video.h === 320 && p.audio === 'aac' && audioDecodes('c6.mp4'); } },
  { id: 'video-extract-audio', label: 'video-extract-audio (iPhone-style MOV to MP3: two engine modules)', files: ['clip.mov'], opts: { to: 'mp3', mp3_bitrate: '128' },
    check: (o) => o.name === 'clip.mp3' && mp3(o.bytes) && audioDecodes(saved('x.mp3', o.bytes)) },
  { id: 'video-thumbnail', label: 'video-thumbnail (HEVC in a browser without a decoder explains)', files: ['clip.mov'],
    setup: 'window.__vd = window.VideoDecoder; window.VideoDecoder = undefined;', cleanup: 'window.VideoDecoder = window.__vd;',
    expectErr: /HEVC \(H\.265\)[\s\S]*Open this page in Safari[\s\S]*Most Compatible/ },
];
if (media.ok) CASES.push(...MEDIA_CASES, ...(media.hevc ? HEVC_CASES.filter((c) => (!c.hdr || media.hdr) && c.files.every((f) => fs.existsSync(path.join(fx, f)))) : []));
const MEDIA_TOOL_IDS = [...new Set(MEDIA_CASES.map((c) => c.id))];

/* ------------------------------------------------------------ CDP */
async function withChrome(mode, fn) {
  const chrome = findChrome();
  if (!chrome) { console.log('no Chrome found; set CHROME_BIN. NOT run.'); process.exit(2); }
  // PORT (qa-all.mjs sets it) serves the _headers mode there and the plain mode one port lower.
  const port = process.env.PORT ? Number(process.env.PORT) - (mode === 'plain' ? 1 : 0) : 9000 + Math.floor(Math.random() * 900);
  const server = spawn(process.execPath, [path.join(here, 'serve.mjs'), ...(mode === 'plain' ? ['--no-headers'] : [])], { env: { ...process.env, PORT: String(port), OXI_SERVE_LOG: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const requests = [];
  await new Promise((r) => server.stdout.once('data', r));
  server.stdout.on('data', (d) => { for (const l of String(d).split('\n')) if (l.startsWith('GET ')) requests.push(l.slice(4)); });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-site-chrome-'));
  const browser = spawn(chrome, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    browser.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    setTimeout(() => reject(new Error('Chrome did not start')), 20000);
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const waiting = new Map();
  const problems = [];
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}${globalThis.__case ? ` (during ${globalThis.__case})` : ''}`);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page', 'Log']) await send(`${d}.enable`, {}, sessionId);
  const evaluate = async (expression, timeout = 300000) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const load = async () => {
    await send('Page.navigate', { url: `http://localhost:${port}/?mode=simple` }, sessionId);
    for (let i = 0; i < 200; i++) {
      if ((await evaluate('document.readyState')) === 'complete') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 300));
  };
  try {
    const shot = async (name) => {
      if (!process.env.OXI_SHOTS) return;
      fs.mkdirSync(process.env.OXI_SHOTS, { recursive: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
      fs.writeFileSync(path.join(process.env.OXI_SHOTS, `${mode}-${name}.png`), Buffer.from(data, 'base64'));
    };
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    const setWidth = (width, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }, sessionId);
    return await fn({ evaluate, load, problems, requests, shot, setWidth });
  } finally {
    ws.close();
    const exited = new Promise((r) => browser.once('exit', r));
    browser.kill();
    server.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// In-page helpers, installed once per page load.
const HELPERS = `
window.__t = {
  downloads: [],
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  async waitFor(fn, ms = 240000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout'); await __t.sleep(50); }
  },
  async open(toolId) {
    const tool = window.OXI_TOOLS.find((t) => t.id === toolId);
    document.querySelector('[data-view="all"]').click();
    await __t.sleep(50);
    const card = [...document.querySelectorAll('.sx-card')].find((c) => c.querySelector('.sx-card__t').firstChild.textContent === tool.name);
    card.querySelector('.sx-card__main').click();
    await __t.waitFor(() => /Run|Add a file|Checking|First run|Uses engine/.test(document.querySelector('#sx-tool').textContent));
  },
  b64ToFile(name, b64) {
    const bin = atob(b64); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new File([u], name);
  },
  setFiles(files) {
    const input = document.querySelector('#sx-tool .sx-file input[type=file]');
    const dt = new DataTransfer(); for (const f of files) dt.items.add(f);
    input.files = dt.files; input.dispatchEvent(new Event('change'));
  },
  /** Press the primary action and wait until the run settles. Returns the status line and results. */
  async run(root, ms = 240000) {
    const act = root.querySelector('.sx-act--rail');
    await __t.waitFor(() => !act.disabled, 20000);
    const statuses = new Set();
    const st = () => root.querySelector('.sx-status');
    const obs = new MutationObserver(() => { const s = st(); if (s && !s.hidden && s.textContent) statuses.add(s.textContent); });
    obs.observe(root, { subtree: true, childList: true, characterData: true });
    const t0 = performance.now();
    act.click();
    await __t.sleep(60);
    await __t.waitFor(() => !act.classList.contains('is-busy') && !(st() && /sx-status--busy/.test(st().className)), ms);
    obs.disconnect();
    const s = st();
    // A plain success shows once, in the result header (.sx-res__done), not as a status banner.
    const done = root.querySelector('.sx-res__done:not([hidden])');
    const kind = s && !s.hidden ? (/sx-status--(\\w+)/.exec(s.className) || [])[1] : done ? 'ok' : null;
    return { ms: Math.round(performance.now() - t0), kind, text: s && !s.hidden ? s.textContent : done ? done.textContent : '', statuses: [...statuses] };
  },
  /** Click the Download button of result i (or "Download all (.zip)" with zip) and return the file. */
  async download(root, zip = false, i = 0) {
    __t.downloads.length = 0;
    const btn = zip ? [...root.querySelectorAll('.sx-res__head button')].find((b) => /Download all/.test(b.textContent))
      : root.querySelectorAll('.sx-res__item')[i]?.querySelector('.sx-res__acts button');
    if (!btn) return null;
    btn.click();
    await __t.waitFor(() => __t.downloads.length, 20000);
    const d = __t.downloads[0];
    return { name: d.name, b64: await __t.blobB64(d.url) };
  },
  blobs: new Map(),
  async blobB64(url) {
    const buf = new Uint8Array(await __t.blobs.get(url).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
const createUrl = URL.createObjectURL;
URL.createObjectURL = function (b) { const u = createUrl.call(URL, b); __t.blobs.set(u, b); return u; };
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
  if (this.download && this.href.startsWith('blob:')) { __t.downloads.push({ name: this.download, url: this.href }); return; }
  return click.call(this);
};
true`;

async function runCase(evaluate, c) {
  globalThis.__case = c.label ?? c.id;
  const files = c.files.map((n) => [n, fixture(n).toString('base64')]);
  return evaluate(`(async () => {
    await __t.open(${JSON.stringify(c.id)});
    const root = document.querySelector('#sx-tool');
    __t.setFiles(${JSON.stringify(files)}.map(([n, b]) => __t.b64ToFile(n, b)));
    const pws = [...root.querySelectorAll('input[type=password]')];
    const want = ${JSON.stringify(c.pw || [])};
    want.forEach((v, i) => { pws[i].value = v; });
    for (const [k, v] of Object.entries(${JSON.stringify(c.opts || {})})) {
      const f = root.querySelector('[name="' + k + '"]');
      if (!f) return { ok: false, error: 'no option field ' + k, note: '', ms: 0 };
      if (f.type === 'checkbox') f.checked = Boolean(v); else f.value = v;
      f.dispatchEvent(new Event('input')); f.dispatchEvent(new Event('change'));
    }
    await __t.sleep(30);
    const note = root.querySelector('.xw-note')?.textContent || '';
    ${c.setup || ''}
    const r = await __t.run(root);
    ${c.cleanup || ''}
    if (r.kind === 'err' || r.kind === 'warn') return { ok: false, error: r.text, note, ms: r.ms };
    const preview = ${JSON.stringify(c.preview || null)};
    if (preview && !root.querySelector('.xw-prev ' + preview + '[src^="blob:"]')) return { ok: false, error: 'no ' + preview + ' preview', note, ms: r.ms };
    if (${Boolean(c.text)}) return { ok: true, text: root.querySelector('.sx-kv')?.textContent || '', note, ms: r.ms, statuses: r.statuses };
    const d = await __t.download(root, ${Boolean(c.zip)});
    if (!d) return { ok: false, error: 'no download button', note, ms: r.ms };
    return { ok: true, name: d.name, b64: d.b64, note, ms: r.ms, statuses: r.statuses, status: r.text };
  })()`);
}

let failed = false;
const report = (ok, what) => { console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}`); if (!ok) failed = true; };

for (const mode of modes) {
  console.log(`\n=== mode: ${mode === 'headers' ? 'with site/_headers (COOP/COEP/CSP, like Cloudflare Pages)' : 'no headers (like GitHub Pages)'}`);
  await withChrome(mode, async ({ evaluate, load, problems, requests, shot, setWidth }) => {
    await load();
    await evaluate(`Promise.all(['text', 'pdf'].map((e) => window.OXI_TOOL_CODE(e))).then(() => 1)`); // loaded on first use
    const page = await evaluate(`({ isolated: crossOriginIsolated, tools: (window.OXI_TOOLS || []).length,
      missing: (window.OXI_TOOLS || []).filter((t) => typeof window.OXI_ENGINES[(t.kind || '').split(':')[0]] !== 'function').map((t) => t.id),
      wasmTools: (window.OXI_TOOLS || []).filter((t) => t.kind.startsWith('wasm:')).length })`);
    report(page.isolated === (mode === 'headers'), `crossOriginIsolated is ${page.isolated}`);
    report(page.tools === 154 && page.missing.length === 0, `154 tools, every one has a runner (missing: ${page.missing.join(', ') || 'none'})`);
    report(page.wasmTools === 36, `36 wasm tools (${page.wasmTools})`);
    const noSpec = await evaluate(`(window.OXI_TOOLS || []).filter((t) => t.kind.startsWith('wasm:')).map((t) => t.id).filter((id) => !window.OXI_WASM_BRIDGE.SPECS[id])`);
    report(noSpec.length === 0, `every wasm tool has an in-browser recipe (missing: ${noSpec.join(', ') || 'none'})`);
    report(problems.length === 0, `no console errors on load${problems.length ? `: ${problems.join(' | ')}` : ''}`);
    // The service worker precaches the small engine shell (manifest + js glue, ~60 KB) for offline use. Modules
    // (megabytes of wasm) and the font pack must wait until a tool needs them.
    const SHELL_ENGINE = /^\/engine\/(manifest\.json|js\/[\w-]+\.js)$/;
    const heavy = () => requests.filter((r) => r.startsWith('/engine/') && !SHELL_ENGINE.test(r));
    report(heavy().length === 0, `page load fetches no engine module (${heavy().join(', ') || 'none'})`);
    await evaluate(HELPERS);

    // Opening a tool fetches the manifest, not a module (an idle prefetch may follow later, with a service worker).
    await evaluate(`__t.open('pdf-compress')`);
    await new Promise((r) => setTimeout(r, 400));
    report(requests.includes('/engine/manifest.json') && heavy().length === 0, `opening a tool fetches engine/manifest.json and no module (${heavy().join(', ') || 'none'})`);

    for (const c of CASES) {
      if (only && !only.has(c.id)) continue;
      try {
        const r = await runCase(evaluate, c);
        await shot(c.label ? `${c.id}-error` : c.id);
        if (c.expectErr) { report(!r.ok && c.expectErr.test(r.error), `${c.label}: shows the engine error: ${r.error}`); continue; }
        if (!r.ok) { report(false, `${c.label || c.id}: ${r.error}`); continue; }
        if (c.text) { report(c.text.test(r.text), `${c.label || c.id}: ${r.text.replace(/\s+/g, ' ').slice(0, 140)} (${r.ms} ms)`); continue; }
        const bytes = Buffer.from(r.b64, 'base64');
        const ok = c.check({ name: r.name, bytes }) && (!c.browser || /Decoded by your browser/.test(r.status || ''));
        report(ok, `${c.label || c.id}: ${r.name} (${bytes.length} B, ${r.ms} ms) — ${r.note}`);
      } catch (e) {
        report(false, `${c.id}: ${e.message}`);
      }
    }

    if (!media.ok) console.log(`skip   Audio & Video cases: ${media.why}`);
    else if (!media.hevc) console.log('skip   HEVC cases: ffmpeg has no HEVC encoder (libx265 or hevc_videotoolbox)');

    // Audio & Video: the drop zone names the format and offers the new tools.
    if (media.ok && (!only || only.has('dropzone'))) {
      const drops = [['clip.mp4', 'MP4', 'Trim video', 'Video to GIF'], ['clip.webm', 'WEBM', 'Extract audio from video', 'Grab a frame'], ['sine.mp3', 'MP3', 'Convert audio', 'Normalize loudness'],
        ['sine.m4a', 'M4A', 'Trim audio', 'Audio info & loudness'], ['tone.wav', 'WAV', 'Change volume', 'Cut silence'], ['anim.gif', 'GIF', 'GIF to MP4 / WebM', 'Convert image']];
      if (media.hevc) drops.push(['clip.mov', 'MOV', 'Trim video', '!Video to GIF']);
      for (const [name, fmt, want, want2] of drops) {
        const r = await evaluate(`(async () => {
          document.querySelector('[data-view="home"]')?.click();
          await __t.sleep(50);
          const input = document.querySelector('#sx-file');
          const dt = new DataTransfer(); dt.items.add(__t.b64ToFile(${JSON.stringify(name)}, ${JSON.stringify(fixture(name).toString('base64'))}));
          input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
          const res = document.querySelector('#sx-result');
          await __t.waitFor(() => res.querySelector('.sx-actions'), 20000);
          return { badge: res.querySelector('.sx-result__head .fmt')?.textContent, facts: res.querySelector('.sx-facts').textContent, actions: [...res.querySelectorAll('.sx-action')].map((b) => b.textContent) };
        })()`);
        const neg = want2.startsWith('!');
        const ok = r.badge === fmt && r.actions.includes(want) && (neg ? !r.actions.includes(want2.slice(1)) : r.actions.includes(want2));
        report(ok, `drop zone: ${name} is ${r.badge}; offers ${r.actions.slice(0, 4).join(', ')}…; ${r.facts.replace(/SHA-256.*/, '').replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }

    globalThis.__case = 'big video';
    // A ~49 MB screen-recording-sized MP4 through Trim video: read once, transferred, progress shown.
    if (media.ok && (!only || only.has('big-video'))) {
      ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30,noise=alls=30:allf=t', '-f', 'lavfi', '-i', 'sine=duration=12', '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '32M', '-maxrate', '33M', '-bufsize', '33M', '-g', '30', '-c:a', 'aac', '-shortest', 'big.mp4']);
      const big = fixture('big.mp4');
      await evaluate('window.__big = []');
      for (let i = 0; i < big.length; i += 8e6) await evaluate(`window.__big.push(Uint8Array.from(atob(${JSON.stringify(big.subarray(i, i + 8e6).toString('base64'))}), (c) => c.charCodeAt(0))); true`);
      const r = await evaluate(`(async () => {
        await __t.open('video-trim');
        const root = document.querySelector('#sx-tool');
        __t.setFiles([new File(window.__big, 'ScreenRecording.mp4', { type: 'video/mp4' })]);
        window.__big = null;
        for (const [k, v] of [['start', '2'], ['end', '0:06']]) { const f = root.querySelector('[name=' + k + ']'); f.value = v; f.dispatchEvent(new Event('input')); }
        const r = await __t.run(root, 600000);
        if (r.kind !== 'ok') return { ok: false, error: r.text, statuses: r.statuses };
        __t.downloads.length = 0;
        root.querySelector('.sx-res__item .sx-res__acts button').click();
        await __t.waitFor(() => __t.downloads.length, 10000);
        const blob = __t.blobs.get(__t.downloads[0].url);
        const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
        return { ok: true, ms: r.ms, size: blob.size, ftyp: String.fromCharCode(...head.subarray(4, 8)), statuses: r.statuses };
      })()`, 600000);
      report(r.ok && r.ftyp === 'ftyp' && r.size > 1e6 && r.size < big.length / 2, `big video: ${(big.length / 1e6).toFixed(1)} MB MP4 trimmed to ${r.size ? (r.size / 1e6).toFixed(1) + ' MB' : r.error} in ${r.ms} ms`);
      report(r.statuses.some((t) => /^Reading 4\d\.\d MB/.test(t)) && r.statuses.some((t) => /Working on ScreenRecording\.mp4/.test(t)), `big video: progress shown (${r.statuses.join(' | ').slice(0, 200)})`);
    }

    globalThis.__case = '390 px media';
    // Phone width: no Audio & Video page is wider than a 390 px screen, with a result shown.
    if (media.ok && (!only || only.has('narrow'))) {
      await setWidth(390, true);
      const wide = [];
      for (const id of MEDIA_TOOL_IDS) {
        const w = await evaluate(`(async () => { await __t.open(${JSON.stringify(id)}); await __t.sleep(100); return document.documentElement.scrollWidth; })()`);
        if (w > 390) wide.push(`${id} ${w}px`);
      }
      const shown = await runCase(evaluate, MEDIA_CASES.find((c) => c.id === 'video-thumbnail'));
      const w1 = await evaluate('document.documentElement.scrollWidth');
      const info = await runCase(evaluate, MEDIA_CASES.find((c) => c.id === 'video-info'));
      const w2 = await evaluate('document.documentElement.scrollWidth');
      await shot('narrow-video-info');
      report(wide.length === 0 && shown.ok && info.ok && w1 <= 390 && w2 <= 390, `390 px: ${MEDIA_TOOL_IDS.length} Audio & Video pages fit (${wide.join(', ') || 'all'}); with a frame preview ${w1}px, with video info ${w2}px`);
      await setWidth(1280);
    }

    globalThis.__case = 'cancel';
    // Cancel: start DOCX to PDF and cancel at once, then run it again.
    if (!only || only.has('cancel')) {
      const r = await evaluate(`(async () => {
        await __t.open('md-to-pdf');
        const root = document.querySelector('#sx-tool');
        __t.setFiles([new File(['# Big\\n\\n' + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.\\n\\n'.repeat(40000)], 'big.md')]);
        const act = root.querySelector('.sx-act--rail');
        await __t.waitFor(() => !act.disabled, 20000);
        act.click();
        const cancel = await __t.waitFor(() => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Cancel' && b.offsetParent), 60000);
        await __t.sleep(400);
        cancel.click();
        await __t.waitFor(() => !act.classList.contains('is-busy'), 60000);
        const status = root.querySelector('.sx-status');
        const first = /Cancelled\\./.test(status.textContent) && !root.querySelector('.sx-res__item');
        root.querySelector('.xw-files li button').click();
        __t.setFiles([new File(['# Small\\n\\nAgain.'], 'small.md')]);
        const r = await __t.run(root);
        return { first, second: r.kind === 'ok' && root.querySelectorAll('.sx-res__item').length === 1, text: r.kind === 'ok' ? '' : r.text };
      })()`);
      report(r.first, 'cancel: a running Markdown to PDF job stops with "Cancelled."');
      report(r.second, `cancel: the next run succeeds${r.text ? ` (${r.text})` : ''}`);
    }

    globalThis.__case = 'ML tools';
    // ML tools: with an ML module and the model files present, add the models through the
    // Models panel and run each tool; otherwise check the panel says what is missing.
    const hasMl = await evaluate(`window.OXI_WASM_BRIDGE.loadManifest().then((m) => m.modules.some((x) => x.tools.includes('ml.ocr')))`);
    const u2 = modelFile('matting/u2netp.onnx');
    const det = modelFile('ocr/text-detection.onnx');
    const rec = modelFile('ocr/text-recognition.onnx');
    const ML = [
      { id: 'apple-lift', models: [['u2netp.onnx', u2]], input: 'subject.png', check: (o) => o.name.endsWith('.png') && o.bytes.readUInt32BE(12) === 0x49484452 && o.bytes[25] === 6 },
      { id: 'apple-ocr-doc', models: [['text-detection.onnx', det], ['text-recognition.onnx', rec]], input: 'text.png', text: true },
      { id: 'apple-ocr-pdf', models: [['text-detection.onnx', det], ['text-recognition.onnx', rec]], input: 'scan.pdf', check: (o) => {
        if (!starts(o.bytes, '%PDF')) return false;
        fs.writeFileSync(path.join(fx, 'ocr-out.pdf'), o.bytes);
        return /HELLO/i.test(cli(['pdf', 'extract-text', 'ocr-out.pdf', '-o', '-']));
      } },
    ];
    for (const c of ML) {
      if (only && !only.has(c.id)) continue;
      if (!hasMl || c.models.some(([, b]) => !b)) {
        const r = await evaluate(`(async () => {
          await __t.open(${JSON.stringify(c.id)});
          await __t.sleep(400);
          const root = document.querySelector('#sx-tool');
          const act = root.querySelector('.sx-act--rail');
          return { models: /Not installed|Installed/.test(root.textContent), coming: /has no ML module/.test(root.textContent), err: root.querySelector('.sx-msg--err, .sx-status--err')?.textContent || '', disabled: act.disabled };
        })()`);
        report(r.models && !r.err && r.disabled && (hasMl || r.coming), `${c.id}: models panel shows, action waits for the model${r.coming ? ' ("no ML module")' : ''}; not run (${hasMl ? 'model files not in ' + modelDir : 'no ML module'})`);
        continue;
      }
      try {
        const r = await evaluate(`(async () => {
          await __t.open(${JSON.stringify(c.id)});
          const root = document.querySelector('#sx-tool');
          await __t.waitFor(() => root.querySelector('.xw-model input[type=file]'), 20000);
          const accept = [...root.querySelectorAll('label.sx-check')].find((l) => /I accept/.test(l.textContent));
          if (accept) { const cb = accept.querySelector('input'); cb.checked = true; cb.dispatchEvent(new Event('change')); }
          const mi = root.querySelector('.xw-model input[type=file]');
          const dt = new DataTransfer();
          for (const [n, b] of ${JSON.stringify(c.models.map(([n, b]) => [n, b.toString('base64')]))}) dt.items.add(__t.b64ToFile(n, b));
          mi.files = dt.files; mi.dispatchEvent(new Event('change'));
          await __t.waitFor(() => /Installed/.test(root.textContent) && !/Not installed/.test(root.textContent), 60000);
          const reload = /Installed/.test(root.textContent);
          __t.setFiles([__t.b64ToFile(${JSON.stringify(c.input)}, ${JSON.stringify(fixture(c.input).toString('base64'))})]);
          const note = root.querySelector('.xw-note')?.textContent || '';
          const r = await __t.run(root, 600000);
          const ms = r.ms;
          if (r.kind !== 'ok' && !(${Boolean(c.text)} && root.querySelector('textarea.xw-text'))) return { ok: false, error: r.text, note, ms };
          if (${Boolean(c.text)}) return { ok: true, text: root.querySelector('textarea.xw-text').value, note, ms, reload };
          const d = await __t.download(root);
          return { ok: true, name: d.name, b64: d.b64, note, ms, reload };
        })()`, 700000);
        await shot(c.id);
        if (!r.ok) { report(false, `${c.id}: ${r.error}`); continue; }
        const ok = c.text ? /HELLO/i.test(r.text) : c.check({ name: r.name, bytes: Buffer.from(r.b64, 'base64') });
        report(ok, `${c.id}: ${c.text ? JSON.stringify(r.text.trim().slice(0, 40)) : r.name} (${r.ms} ms) — ${r.note}`);
      } catch (e) {
        report(false, `${c.id}: ${e.message}`);
      }
    }

    // Models survive a reload (OPFS / IndexedDB).
    if (hasMl && u2 && (!only || only.has('apple-lift'))) {
      await load();
      await evaluate(HELPERS);
      const kept = await evaluate(`(async () => { await __t.open('apple-lift'); await __t.waitFor(() => /Installed|Not installed/.test(document.querySelector('#sx-tool').textContent), 20000); await __t.sleep(200); return !/Not installed/.test(document.querySelector('#sx-tool').textContent); })()`);
      report(kept, 'models: an added model is still installed after a reload');
    }

    // A wrong model file is refused by its hash.
    const bad = await evaluate(`(async () => {
      await __t.open('apple-lift');
      await __t.sleep(300);
      const input = [...document.querySelectorAll('#sx-tool input[type=file]')].find((i) => i.closest('.xw-model'));
      const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(4574861)], 'u2netp.onnx')); input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      await __t.waitFor(() => document.querySelector('#sx-tool .sx-msg--err'), 20000);
      return document.querySelector('#sx-tool .sx-msg--err').textContent;
    })()`);
    report(/E-ML-MODEL-HASH/.test(bad), 'models: a file with the right size but wrong SHA-256 is refused');

    const late = problems.filter((p) => !/the run was cancelled|E-CANCELLED/.test(p));
    report(late.length === 0, `no console errors during the run${late.length ? `: ${late.join(' | ')}` : ''}`);
    const fetched = [...new Set(requests.filter((r) => r.startsWith('/engine/modules/') && /wasm/.test(r)))];
    console.log(`modules downloaded: ${fetched.map((f) => path.basename(f)).join(', ')}`);

    if (mode === 'plain') {
      // coi-sw.js registered when the first engine tool opened; after a reload the page is isolated.
      await load();
      await new Promise((r) => setTimeout(r, 500));
      const iso = await evaluate('crossOriginIsolated');
      report(iso === true, `no headers: after a reload, coi-sw.js makes the page cross-origin isolated (${iso})`);
    }
  });
}
fs.rmSync(fx, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
