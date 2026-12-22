#!/usr/bin/env node
// Conversion matrix for the "Convert anything" tool (site/convert.js), in headless Chrome.
//
//   node site/scripts/test-convert.mjs                    # every source × every advertised target, chains, UI
//   node site/scripts/test-convert.mjs --only png,docx    # these sources only
//   node site/scripts/test-convert.mjs --no-ui            # skip the UI pass
//   node site/scripts/test-convert.mjs --json out.json    # also write the results as JSON
//
// Fixtures: text formats and a PPTX are written here; images, audio and video come from
// ffmpeg; archives from python3's stdlib; a TTF from crates/oxi-render/assets/fonts. The
// formats nothing local can write (DOCX, PDF, XLSX, ODT, ODS, EPUB, 7z, Zstandard, ICO, QOI,
// WOFF, ...) are made in the page by the engine itself from the fixtures above, and are
// then tested as sources like the rest.
//
// For each source the page asks OXI_CONVERT.targets(file) (and times it), runs every
// advertised target through OXI_CONVERT.convert, and probes each output with the engine
// (`all` module): the detected format must match the target; images must have the source's
// dimensions (or the requested size); PDFs at least one page; audio and video a duration
// within 5 % (0.25 s) of the source. Prints a matrix and the failures with error codes.
// Chrome: CHROME_BIN, or Chrome for Testing from Playwright's cache. No npm packages.
import { spawn, spawnSync } from 'node:child_process';
import { seedProfile } from './dev/chrome-profile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '..');
const repo = path.resolve(site, '..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const noUi = argv.includes('--no-ui');
const jsonOut = arg('--json');
const PORT = Number(process.env.PORT || 8106);

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (fs.existsSync(cache)) {
    for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64', 'chrome-linux']) {
        for (const bin of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome']) {
          const p = path.join(cache, d, sub, bin);
          if (fs.existsSync(p)) return p;
        }
      }
    }
  }
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (fs.existsSync(p)) return p;
  return null;
}

/* ------------------------------------------------------------ fixtures (node side) */
const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-convert-fx-'));
const w = (name, data) => fs.writeFileSync(path.join(fx, name), data);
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
  const slide = (t) => `${x}<p:sld ${ns}>${tree(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="4000"/><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`)}</p:sld>`;
  return zipStore([
    ['[Content_Types].xml', `${x}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="${ct}presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="${ct}slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="${ct}slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${ct}slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${ct}slideMaster+xml"/></Types>`],
    ['_rels/.rels', rels(['rId1', 'officeDocument', 'ppt/presentation.xml'])],
    ['ppt/presentation.xml', `${x}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'])],
    ['ppt/slideMasters/slideMaster1.xml', `${x}<p:sldMaster ${ns}>${tree()}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
    ['ppt/slideLayouts/slideLayout1.xml', `${x}<p:sldLayout ${ns}>${tree()}</p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'])],
    ['ppt/slides/slide1.xml', slide('Hello from Oxibench')],
    ['ppt/slides/_rels/slide1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
    ['ppt/slides/slide2.xml', slide('Second slide')],
    ['ppt/slides/_rels/slide2.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
  ]);
}

const MD = '# Quarterly report\n\nHello **world**. Plain text for the engine.\n\n- one\n- two\n\n| name | qty |\n|---|---|\n| apple | 3 |\n| pear | 5 |\n\n## Second section\n\nMore text.\n';
w('report.md', MD);
w('notes.txt', 'Quarterly report\n\nHello world. Plain text for the engine.\nSecond line.\n');
w('page.html', '<!doctype html><html><head><meta charset="utf-8"><title>Report</title></head><body><h1>Quarterly report</h1><p>Hello <b>world</b>.</p><ul><li>one</li><li>two</li></ul><table><tr><th>name</th><th>qty</th></tr><tr><td>apple</td><td>3</td></tr></table></body></html>');
w('letter.rtf', '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs24 {\\b Quarterly report}\\par Hello world. Plain text for the engine.\\par}');
w('book.csv', 'name,qty,price\napple,3,1.5\npear,5,2.25\nplum,7,0.8\n');
w('book.tsv', 'name\tqty\tprice\napple\t3\t1.5\npear\t5\t2.25\n');
w('data.json', JSON.stringify([{ name: 'apple', qty: 3, price: 1.5 }, { name: 'pear', qty: 5, price: 2.25 }], null, 2));
w('data.ndjson', '{"name":"apple","qty":3}\n{"name":"pear","qty":5}\n');
w('data.yaml', '- name: apple\n  qty: 3\n- name: pear\n  qty: 5\n');
w('data.toml', '[[fruit]]\nname = "apple"\nqty = 3\n\n[[fruit]]\nname = "pear"\nqty = 5\n');
w('data.xml', '<?xml version="1.0"?>\n<fruits><fruit><name>apple</name><qty>3</qty></fruit><fruit><name>pear</name><qty>5</qty></fruit></fruits>\n');
w('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect width="240" height="160" fill="#9ec5e8"/><circle cx="120" cy="80" r="50" fill="#d2452b"/><text x="20" y="150" font-family="Liberation Sans" font-size="20">Oxi</text></svg>');
w('deck.pptx', pptx());
const fontSrc = path.join(repo, 'crates/oxi-render/assets/fonts/Carlito-Regular.ttf');
if (fs.existsSync(fontSrc)) fs.copyFileSync(fontSrc, path.join(fx, 'font.ttf'));

const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => fs.existsSync(p));
const ff = (args) => {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: fx, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${r.stderr}`);
};
const skipped = [];
const tryFf = (name, args) => { try { ff([...args, name]); } catch (e) { skipped.push(`${name}: ${e.message.split('\n')[0].slice(0, 160)}`); } };
if (ffmpeg) {
  const pic = ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=1:duration=1', '-frames:v', '1'];
  tryFf('photo.png', pic);
  tryFf('photo.jpg', [...pic, '-q:v', '3']);
  // photo.webp is made in the page by the engine (DERIVED below); many ffmpeg builds cannot write WebP.
  tryFf('photo.bmp', pic);
  tryFf('photo.tiff', pic);
  tryFf('photo.avif', [...pic, '-c:v', 'libsvtav1', '-pix_fmt', 'yuv420p']);
  // An iPhone-style HEIC, encoded by Apple's own codec (macOS sips); the browser decodes it (editors/heic-decode.js).
  if (fs.existsSync(path.join(fx, 'photo.png'))) {
    const r = spawnSync('sips', ['-s', 'format', 'heic', 'photo.png', '--out', 'photo.heic'], { cwd: fx, encoding: 'utf8' });
    if (r.status !== 0) skipped.push('photo.heic: needs macOS sips');
  }
  tryFf('anim.gif', ['-f', 'lavfi', '-i', 'testsrc=size=120x90:rate=10:duration=1']);
  const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-ac', '2'];
  tryFf('tone.wav', tone);
  tryFf('tone.flac', tone);
  tryFf('tone.ogg', [...tone, '-c:a', 'vorbis', '-strict', '-2']);
  tryFf('tone.opus', [...tone, '-c:a', 'libopus']);
  tryFf('tone.mp3', [...tone, '-c:a', 'libmp3lame']);
  tryFf('tone.m4a', [...tone, '-c:a', 'aac']);
  tryFf('tone.aac', [...tone, '-c:a', 'aac', '-f', 'adts']);
  const av = (d) => ['-f', 'lavfi', '-i', `testsrc=size=160x120:rate=10:duration=${d}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${d}`, '-shortest'];
  tryFf('clip.mp4', [...av(2), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac']);
  tryFf('clip.mov', [...av(2), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac']);
  tryFf('clip.webm', [...av(2), '-c:v', 'libvpx-vp9', '-c:a', 'libopus']);
  tryFf('clip.mkv', [...av(2), '-c:v', 'libvpx-vp9', '-c:a', 'libopus']);
} else skipped.push('ffmpeg not found: no image, audio or video fixtures');
const py = spawnSync('python3', ['-I', '-c', `
import zipfile, tarfile, gzip, bz2, lzma, io, os, sys
os.chdir(sys.argv[1])
files = {'readme.txt': b'Hello archive\\n' * 20, 'data/book.csv': open('book.csv','rb').read()}
with zipfile.ZipFile('pack.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for n, d in files.items(): z.writestr(n, d)
for name, mode in [('pack.tar', 'w'), ('pack.tar.gz', 'w:gz'), ('pack.tar.bz2', 'w:bz2'), ('pack.tar.xz', 'w:xz')]:
    with tarfile.open(name, mode) as t:
        for n, d in files.items():
            i = tarfile.TarInfo(n); i.size = len(d); i.mtime = 0; t.addfile(i, io.BytesIO(d))
data = open('report.md','rb').read()
open('report.md.gz','wb').write(gzip.compress(data, mtime=0))
open('report.md.bz2','wb').write(bz2.compress(data))
open('report.md.xz','wb').write(lzma.compress(data))
`, fx], { encoding: 'utf8' });
if (py.status !== 0) skipped.push(`python3 archives: ${py.stderr.slice(0, 200)}`);

/** Made in the page by the engine from another fixture: [name, from, format, opts]. */
const DERIVED = [
  ['report.docx', 'report.md', 'docx'], ['report.pdf', 'report.md', 'pdf'], ['report.odt', 'report.md', 'odt'],
  ['report.epub', 'report.md', 'epub'], ['book.xlsx', 'book.csv', 'xlsx'], ['book.ods', 'book.csv', 'ods'],
  ['pack.7z', 'pack.zip', '7z'], ['pack.tar.zst', 'pack.zip', 'tzst'], ['report.md.zst', 'report.md.gz', 'zstd'],
  ['photo.webp', 'photo.png', 'webp'], ['photo.ico', 'photo.png', 'ico'], ['photo.qoi', 'photo.png', 'qoi'],
  ['font.woff', 'font.ttf', 'woff'], ['font.woff2', 'font.ttf', 'woff2']
];
const CHAINS = [
  ['report.docx', 'pdf', 'png'], ['report.md', 'docx', 'pdf'], ['book.csv', 'xlsx', 'json'], ['tone.wav', 'flac', 'opus'],
  ['photo.png', 'avif', 'jpeg'], ['pack.zip', 'tgz', '7z'], ['deck.pptx', 'pdf', 'svg'], ['clip.mp4', 'mkv', 'mov'],
  ['clip.webm', 'mkv', 'mp4'], ['report.md', 'html', 'docx', 'odt', 'pdf'], ['data.yaml', 'json', 'csv', 'xlsx'],
  ['tone.mp3', 'wav', 'ogg', 'flac', 'mp3'], ['photo.heic', 'jpeg', 'pdf'], ['anim.gif', 'mp4', 'gif'], ['logo.svg', 'png', 'webp', 'pdf'], ['font.ttf', 'woff2', 'woff', 'ttf'],
];

/* ------------------------------------------------------------ CDP */
async function withChrome(fn) {
  const chrome = findChrome();
  if (!chrome) { console.log('no Chrome found; set CHROME_BIN. NOT run.'); process.exit(2); }
  const server = spawn(process.execPath, [path.join(here, 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-convert-chrome-'));
  const browser = spawn(chrome, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`, '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page']) await send(`${d}.enable`, {}, sessionId);
  const evaluate = async (expression, timeout = 600000) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const load = async (q = '?mode=simple') => {
    await send('Page.navigate', { url: `http://localhost:${PORT}/${q}` }, sessionId);
    for (let i = 0; i < 400; i++) {
      if ((await evaluate('document.readyState === "complete" && !!window.OXI_CONVERT && !!window.OXI_WASM_BRIDGE').catch(() => false))) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const shot = async (name, width) => {
    const dir = process.env.OXI_SHOTS;
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
    await new Promise((r) => setTimeout(r, 300));
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
    fs.writeFileSync(path.join(dir, `${name}-${width}.png`), Buffer.from(data, 'base64'));
  };
  try {
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    return await fn({ evaluate, load, problems, shot, send, sessionId });
  } finally {
    ws.close();
    const exited = new Promise((r) => browser.once('exit', r));
    browser.kill();
    server.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// In the page: a file store, convert + probe + validate.
const HELPERS = String.raw`
window.__cv = {
  files: new Map(),
  meta: new Map(),
  put(name, b64) {
    const bin = atob(b64); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    this.files.set(name, new File([u], name));
  },
  async probe(blob, name) {
    const { client } = await OXI_WASM_BRIDGE.getClient();
    const data = await blob.arrayBuffer();
    return (await client.probe({ name, data }, 'all')).report;
  },
  facts(p) {
    // Family details are flattened into the report: {format, mime, ..., image: {width, ...}}.
    const fam = Object.assign({}, ...Object.entries(p || {}).filter(([k, v]) => v && typeof v === 'object' && !Array.isArray(v) && k !== 'flags').map(([, v]) => v));
    const num = (re) => { for (const [k, v] of Object.entries(fam)) if (re.test(k) && typeof v === 'number') return v; return null; };
    return { format: p && p.format, width: num(/^width$/), height: num(/^height$/), pages: num(/^(pages|page_count|slides|slide_count)$/), duration: num(/^duration(_secs)?$/) };
  },
  async meta0(name) {
    if (!this.meta.has(name)) {
      const f = this.files.get(name);
      try { this.meta.set(name, this.facts(await this.probe(f, name))); } catch (e) { this.meta.set(name, { error: e.code || String(e) }); }
    }
    return this.meta.get(name);
  },
  async targets(name) {
    const f = this.files.get(name);
    const t0 = performance.now();
    const list = await OXI_CONVERT.targets(f);
    return { ms: performance.now() - t0, list: list.map((t) => ({ format: t.format, module: t.module, lossy: t.lossy, sizeMB: t.sizeMB })), from: await OXI_CONVERT.detect(f) };
  },
  same(target, got) {
    if (!got) return false;
    if (target === got) return true;
    const eq = { mp3: ['mp3'], tgz: ['gz'], tbz2: ['bz2'], txz: ['xz'], tzst: ['zstd'], 'audio-track': ['m4a', 'opus', 'ogg', 'mp4'], ogg: ['opus'], m4a: ['mp4'], txt: ['markdown'], markdown: ['txt'], mov: ['mp4'], webm: ['mkv'], mkv: ['webm'], ndjson: ['json'] };
    return (eq[target] || []).includes(got);
  },
  async convert(name, target, opts, saveAs) {
    const src = this.files.get(name);
    if (!src) return { ok: false, code: 'NO-FIXTURE', message: name + ' missing' };
    const t0 = performance.now();
    let r;
    try { r = await OXI_CONVERT.convert(src, target, opts || {}); } catch (e) {
      return { ok: false, code: e.code || 'E-?', message: e.message, hint: e.hint || null, ms: Math.round(performance.now() - t0) };
    }
    const ms = Math.round(performance.now() - t0);
    const srcMeta = await this.meta0(name);
    const problems = [];
    const outs = [];
    for (const f of r.files.slice(0, 3)) {
      let p;
      try { p = this.facts(await this.probe(f.blob, f.name)); } catch (e) { problems.push('probe ' + f.name + ': ' + (e.code || e.message)); continue; }
      outs.push(Object.assign({ name: f.name, size: f.blob.size }, p));
      if (!f.blob.size) problems.push(f.name + ' is empty');
      if (!this.same(target, p.format)) problems.push(f.name + ' probes as ' + p.format);
      const raster = ['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'qoi'].includes(target);
      if (raster && !(p.width > 0 && p.height > 0)) problems.push(f.name + ' has no dimensions');
      if (raster && srcMeta.width && target !== 'ico' && !(opts && opts.maxSide) && (p.width !== srcMeta.width || p.height !== srcMeta.height))
        problems.push(f.name + ' is ' + p.width + 'x' + p.height + ', source ' + srcMeta.width + 'x' + srcMeta.height);
      if (target === 'pdf' && !(p.pages > 0)) problems.push(f.name + ' has no pages (' + p.pages + ')');
      if (srcMeta.duration && p.duration != null && ['wav', 'flac', 'ogg', 'opus', 'mp3', 'mp4', 'mov', 'mkv', 'webm', 'audio-track'].includes(target)) {
        if (Math.abs(p.duration - srcMeta.duration) > Math.max(0.25, srcMeta.duration * 0.05)) problems.push(f.name + ' lasts ' + p.duration + ' s, source ' + srcMeta.duration + ' s');
      }
    }
    if (saveAs && r.files[0]) this.files.set(saveAs, new File([r.files[0].blob], saveAs));
    if (saveAs === true && r.files[0]) this.files.set(r.files[0].name, new File([r.files[0].blob], r.files[0].name));
    return { ok: problems.length === 0, problems, module: r.module, ms, outs, count: r.files.length, outName: r.files[0] && r.files[0].name };
  },
};`;

const b64 = (name) => fs.readFileSync(path.join(fx, name)).toString('base64');
const results = { matrix: [], chains: [], derived: [], timing: [], ui: [], skipped };

await withChrome(async ({ evaluate, load, problems, shot }) => {
  await load();
  await evaluate(HELPERS);
  for (const f of fs.readdirSync(fx)) await evaluate(`__cv.put(${JSON.stringify(f)}, ${JSON.stringify(b64(f))})`);
  // Derived fixtures.
  for (const [name, from, fmt] of DERIVED) {
    const r = await evaluate(`__cv.convert(${JSON.stringify(from)}, ${JSON.stringify(fmt)}, {}, ${JSON.stringify(name)})`);
    results.derived.push({ name, from, fmt, ...r });
    console.log(`fixture ${name.padEnd(16)} ${r.ok ? 'ok' : `FAILED ${r.code || ''} ${r.message || (r.problems || []).join('; ')}`}`);
  }
  const sources = (await evaluate('[...__cv.files.keys()]')).filter((n) => !only || only.has(n.split('.').pop()) || only.has(n));
  // Matrix.
  for (const name of sources.sort()) {
    const t = await evaluate(`__cv.targets(${JSON.stringify(name)})`);
    results.timing.push({ name, ms: t.ms });
    if (!t.list.length) { console.log(`\n${name} (${t.from}): no targets`); continue; }
    console.log(`\n${name} (${t.from}) → ${t.list.length} targets, listed in ${t.ms.toFixed(1)} ms`);
    for (const tg of t.list) {
      const r = await evaluate(`__cv.convert(${JSON.stringify(name)}, ${JSON.stringify(tg.format)}, {})`);
      results.matrix.push({ source: name, from: t.from, to: tg.format, module: tg.module, lossy: tg.lossy, ...r });
      const detail = r.ok ? `${r.outs.map((o) => `${o.format}${o.width ? ` ${o.width}x${o.height}` : ''}${o.pages ? ` ${o.pages}p` : ''}${o.duration ? ` ${o.duration.toFixed(2)}s` : ''}`).join(', ')}${r.count > 1 ? ` (${r.count} files)` : ''}`
        : r.code ? `${r.code}: ${r.message}` : r.problems.join('; ');
      console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${t.from} → ${tg.format.padEnd(11)} [${tg.module}] ${String(r.ms ?? '').padStart(6)} ms  ${detail}`);
    }
  }
  // Chains.
  console.log('\nChains');
  for (const [start, ...steps] of CHAINS) {
    let cur = start;
    let ok = true;
    const trail = [start];
    for (const [i, fmt] of steps.entries()) {
      const save = `chain-${i}-${start}.${fmt === 'jpeg' ? 'jpg' : fmt === 'markdown' ? 'md' : fmt === 'tgz' ? 'tar.gz' : fmt}`;
      const r = await evaluate(`__cv.convert(${JSON.stringify(cur)}, ${JSON.stringify(fmt)}, {}, ${JSON.stringify(save)})`);
      trail.push(`${fmt}${r.ok ? '' : ` ✗ (${r.code || ''} ${r.message || (r.problems || []).join('; ')})`}`);
      if (!r.ok) { ok = false; break; }
      cur = save;
    }
    results.chains.push({ chain: [start, ...steps], ok, trail });
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${trail.join(' → ')}`);
  }
  // A few options.
  console.log('\nOptions');
  const OPTS = [
    ['photo.png', 'jpeg', { quality: 40 }], ['photo.png', 'webp', { maxSide: 64 }], ['report.pdf', 'png', { pages: '1', dpi: 72 }],
    ['tone.wav', 'opus', { bitrate: 64 }], ['tone.flac', 'mp3', { bitrate: 128 }], ['tone.wav', 'flac', { rate: 16000 }], ['book.xlsx', 'csv', { delimiter: ';' }],
    ['clip.mp4', 'gif', { start: '0.5', seconds: '1' }], ['clip.webm', 'jpeg', { time: '1' }], ['report.pdf', 'png', { pages: 'x-y' }],
  ];
  for (const [src, fmt, o] of OPTS) {
    let r = await evaluate(`__cv.convert(${JSON.stringify(src)}, ${JSON.stringify(fmt)}, ${JSON.stringify(o)})`);
    // A bad page range must be refused in plain words, not run.
    if (o.pages === 'x-y') r = { ...r, ok: r.code === 'E-SITE-PAGES', problems: r.code === 'E-SITE-PAGES' ? [] : ['bad range was accepted'] };
    results.matrix.push({ source: src, to: fmt, opts: o, option: true, ...r });
    console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${src} → ${fmt} ${JSON.stringify(o)}  ${r.ok ? (r.outs || []).map((x) => `${x.format} ${x.width ? `${x.width}x${x.height}` : ''} ${x.size} B`).join(', ') : `${r.code || ''} ${r.message || r.problems.join('; ')}`}`);
  }
  // Hostile input: a file that claims to be a PNG.
  await evaluate(`__cv.files.set('broken.png', new File([new Uint8Array([0x89,0x50,0x4e,0x47,13,10,26,10,0,0,0,13,73,72,68,82,255,255,255,255])], 'broken.png'))`);
  const bad = await evaluate(`__cv.convert('broken.png', 'jpeg', {})`);
  console.log(`  ${!bad.ok && String(bad.code || '').startsWith('E-') ? 'ok  ' : 'FAIL'} truncated PNG is refused: ${bad.code} ${bad.message || ''}`);
  results.hostile = bad;

  // UI pass: open the tool, drop two files, pick a target, convert, chain.
  if (!noUi) {
    console.log('\nUI');
    await load();
    await evaluate(HELPERS);
    for (const f of ['report.md', 'book.csv', 'photo.png']) await evaluate(`__cv.put(${JSON.stringify(f)}, ${JSON.stringify(b64(f))})`);
    const ui = await evaluate(String.raw`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const waitFor = async (fn, ms = 120000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting'); await sleep(50); } };
      const tool = window.OXI_TOOLS.find((t) => t.id === 'convert-any');
      document.querySelector('[data-view="all"]').click();
      await sleep(80);
      const card = [...document.querySelectorAll('.sx-card')].find((c) => c.querySelector('.sx-card__t').firstChild.textContent === tool.name);
      card.querySelector('.sx-card__main').click();
      await waitFor(() => document.querySelector('#sx-tool .cv-targets'));
      const input = document.querySelector('#sx-tool input[type=file]');
      const dt = new DataTransfer(); dt.items.add(__cv.files.get('report.md')); dt.items.add(__cv.files.get('photo.png'));
      input.files = dt.files; input.dispatchEvent(new Event('change'));
      await waitFor(() => document.querySelectorAll('#sx-tool .cv-file').length === 2);
      const groups = [...document.querySelectorAll('#sx-tool .cv-group__t')].map((g) => g.textContent);
      const pdf = await waitFor(() => document.querySelector('#sx-tool .cv-target[data-format="pdf"]'));
      pdf.click();
      await sleep(100);
      const note = document.querySelector('#sx-tool .cv-note').textContent;
      const btn = [...document.querySelectorAll('#sx-tool button')].find((b) => /^Convert 2 files to PDF/.test(b.textContent));
      btn.click();
      await waitFor(() => document.querySelectorAll('#sx-tool .cv-res').length === 2, 240000);
      const resText = document.querySelector('#sx-tool .cv-results').textContent;
      const zipBtn = [...document.querySelectorAll('#sx-tool button')].find((b) => /Download all/.test(b.textContent));
      // Chain: PDF → PNG.
      [...document.querySelectorAll('#sx-tool .cv-res button')].find((b) => b.textContent === 'Convert again').click();
      await waitFor(() => document.querySelectorAll('#sx-tool .cv-file').length === 1 && document.querySelector('#sx-tool .cv-target[data-format="png"]'));
      document.querySelector('#sx-tool .cv-target[data-format="png"]').click();
      await sleep(50);
      const hasPages = !!document.querySelector('#sx-tool input[placeholder="e.g. 1-3, 7"]');
      [...document.querySelectorAll('#sx-tool button')].find((b) => /^Convert to PNG/.test(b.textContent)).click();
      await waitFor(() => document.querySelector('#sx-tool .cv-res'), 240000);
      const chainText = document.querySelector('#sx-tool .cv-results').textContent;
      const img = !!document.querySelector('#sx-tool .cv-res img');
      return { groups, note, resText, zip: !!zipBtn, hasPages, chainText, img, scrollW: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    results.ui.push(ui);
    const uiOk = ui.groups.includes('Documents') && /Downloads [\d.]+ MB/.test(ui.note) && /Markdown → PDF/.test(ui.resText) && /PNG → PDF/.test(ui.resText) && ui.zip && ui.hasPages && /PDF → PNG/.test(ui.chainText) && ui.img;
    console.log(`  ${uiOk ? 'ok  ' : 'FAIL'} open, two files to PDF, Download all, Convert again to PNG with page options`);
    if (!uiOk) console.log(JSON.stringify(ui, null, 1));
    results.uiOk = uiOk;
    for (const width of [390, 768, 1280]) {
      await shot('convert', width);
    }
  }
  results.problems = problems;
});

/* ------------------------------------------------------------ report */
const m = results.matrix.filter((r) => !r.option);
const pass = m.filter((r) => r.ok).length;
console.log(`\nMatrix: ${pass} of ${m.length} advertised pairs pass; chains ${results.chains.filter((c) => c.ok).length} of ${results.chains.length}; fixtures ${results.derived.filter((d) => d.ok).length} of ${results.derived.length}.`);
const slow = results.timing.filter((t) => t.ms > 300);
console.log(`targets(): max ${Math.max(0, ...results.timing.map((t) => t.ms)).toFixed(1)} ms${slow.length ? `; over 300 ms: ${slow.map((s) => s.name).join(', ')}` : ''}`);
const fails = m.filter((r) => !r.ok);
if (fails.length) {
  console.log('\nFailures');
  for (const f of fails) console.log(`  ${f.from} → ${f.to} [${f.module}] ${f.code ? `${f.code}: ${f.message}` : (f.problems || []).join('; ')}`);
}
if (skipped.length) console.log(`\nNot made: ${skipped.join(' | ')}`);
if (results.problems && results.problems.length) console.log(`\nPage problems:\n  ${[...new Set(results.problems)].slice(0, 20).join('\n  ')}`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 1));
fs.rmSync(fx, { recursive: true, force: true });
process.exit(fails.length || results.matrix.some((r) => r.option && !r.ok) || results.chains.some((c) => !c.ok) || results.uiOk === false ? 1 : 0);
