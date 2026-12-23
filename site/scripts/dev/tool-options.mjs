// Options of the converter (images, video, audio, archives, fonts) and of the single-purpose tools: each case sets
// an option the way a person does (the control, then input/change), runs the page and checks what came out.
//
//   PORT=9100 node site/scripts/serve.mjs &
//   BASE=http://localhost:9100/ node site/scripts/dev/tool-options.mjs [name ...]   # names: substrings of case titles
import { launch } from './shell-cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE || 'http://localhost:8123/';
const only = process.argv.slice(2);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FONT = fs.readFileSync(path.join(repo, 'crates/oxi-render/assets/fonts/Carlito-Regular.ttf')).toString('base64');

// Page-side helpers (window.__o).
const HELPERS = `(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 90000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn.toString().slice(0, 100)); await sleep(50); } };
  const blobs = new Map();
  const mk = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { const u = mk(b); blobs.set(u, b); return u; };
  const got = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith('blob:')) { got.push({ name: this.download, blob: blobs.get(this.href) }); return; } return click.call(this); };
  const root = () => document.querySelector('#sx-tool');
  const file = (bytes, name, type) => new File([bytes], name, { type: type || '' });
  const canvas = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); return c; };
  const blobOf = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
  const png = async (w, h, name = 'a.png', draw) => file(await blobOf(canvas(w, h, draw || ((g) => { g.fillStyle = '#c33'; g.fillRect(0, 0, w / 2, h); g.fillStyle = '#36c'; g.fillRect(w / 2, 0, w / 2, h); })), 'image/png'), name, 'image/png');
  const jpg = async (w, h, name = 'p.jpg') => file(await blobOf(canvas(w, h, (g) => { const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#123'); gr.addColorStop(1, '#fc9'); g.fillStyle = gr; g.fillRect(0, 0, w, h); for (let i = 0; i < 400; i++) { g.fillStyle = 'hsl(' + (i * 47 % 360) + ',80%,50%)'; g.fillRect(i * 37 % w, i * 71 % h, 9, 9); } }), 'image/jpeg', 0.95), name, 'image/jpeg');
  const wav = (secs = 2, rate = 44100, ch = 2, name = 'tone.wav', amp = 0.1) => {
    const n = Math.round(secs * rate), u = new Uint8Array(44 + n * ch * 2), d = new DataView(u.buffer);
    const s = (o, t) => { for (let i = 0; i < t.length; i++) u[o + i] = t.charCodeAt(i); };
    s(0, 'RIFF'); d.setUint32(4, u.length - 8, true); s(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, ch, true); d.setUint32(24, rate, true); d.setUint32(28, rate * ch * 2, true); d.setUint16(32, ch * 2, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, n * ch * 2, true);
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) d.setInt16(44 + (i * ch + c) * 2, Math.round(amp * 32767 * Math.sin(i * 2 * Math.PI * 440 / rate)), true);
    return file(u, name, 'audio/wav');
  };
  async function engine(job, files) {
    const { client } = await window.OXI_WASM_BRIDGE.getClient();
    const data = await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
    const r = await client.run(job, data, {}).result;
    return { outs: (r.outputs || []).filter((o) => o.data).map((o) => new File([o.data], o.name)), inspect: (r.summary && r.summary.inspect) || [], failures: (r.summary && r.summary.failures) || [] };
  }
  /** A 2-second video (AV1 MP4) made from ten 160x120 frames. */
  async function video(name = 'clip.mp4') {
    const frames = [];
    for (let i = 0; i < 10; i++) frames.push(await png(160, 120, 'f' + i + '.png', (g) => { g.fillStyle = 'hsl(' + i * 36 + ',70%,45%)'; g.fillRect(0, 0, 160, 120); g.fillStyle = '#fff'; g.fillRect(i * 12, 40, 30, 30); }));
    const r = await engine({ pipeline: { steps: [{ tool: 'video.from-frames', opts: { fps: 5 } }] } }, frames);
    if (!r.outs.length) throw new Error('no video: ' + JSON.stringify(r.failures));
    return file(await r.outs[0].arrayBuffer(), name, 'video/mp4');
  }
  const videoInfo = async (f) => (await engine({ pipeline: { steps: [{ tool: 'video.metadata' }] } }, [f])).inspect[0].result;
  const set = (el, v) => {
    if (el.type === 'checkbox') { if (el.checked !== Boolean(v)) el.click(); return; }
    el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const drop = (files) => { const input = root().querySelector('.sx-file input[type=file]'); const dt = new DataTransfer(); for (const f of files) dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); };
  async function open(id) {
    location.hash = '#/'; await sleep(100); location.hash = '#/t/' + id;
    await waitFor(() => root() && root().querySelector('.sx-th h1') && window.OXI_SHELL.current() && window.OXI_SHELL.current()?.tool?.id === id && root().querySelector('.sx-file input[type=file], .sx-wb textarea, .sx-wb input'), 30000);
    await sleep(150);
  }
  const act = () => root().querySelector('.sx-act--rail');
  const status = () => { const s = root().querySelector('.sx-status'); const d = root().querySelector('.sx-res__done'); return (s && !s.hidden ? s.textContent : '') + ' ' + (d ? d.textContent : ''); };
  /** The converter: add files, pick the target, set options in order, convert, download every result. */
  async function convert(files, target, opts) {
    localStorage.removeItem('oxi-prefs');
    await open('convert-any'); drop(files);
    await waitFor(() => root().querySelector('.cv-target[data-format="' + target + '"]'));
    root().querySelector('.cv-target[data-format="' + target + '"]').click();
    for (const [k, v] of Object.entries(opts || {})) {
      const el = await waitFor(() => root().querySelector('.cv-opts [id^="cv-' + k + '-"]'), 8000).catch(() => { throw new Error('no option ' + k + ' (' + keys().join(', ') + ')'); });
      set(el, v);
    }
    const shown = keys();
    await waitFor(() => !act().disabled, 20000);
    act().click();
    await waitFor(() => !act().classList.contains('is-busy') && root().querySelector('.cv-res'), 180000);
    const err = root().querySelector('.cv-res--err .cv-err');
    got.length = 0;
    for (const li of root().querySelectorAll('.cv-res:not(.cv-res--err)')) {
      const each = li.querySelectorAll('.cv-each button');
      if (each.length) each.forEach((b) => b.click()); else li.querySelector('.sx-btns button').click();
    }
    return { out: got.slice(), err: err ? err.textContent : '', keys: shown, status: status() };
  }
  const keys = () => [...root().querySelectorAll('.cv-opts [id^="cv-"]')].filter((e) => !e.closest('[hidden]')).map((e) => e.id.split('-')[1]);
  const bytes = async (b) => new Uint8Array(await b.arrayBuffer());
  const image = async (b) => { const bm = await createImageBitmap(b); const c = canvas(bm.width, bm.height, (g) => g.drawImage(bm, 0, 0)); const r = { w: bm.width, h: bm.height, px: (x, y) => [...c.getContext('2d').getImageData(x, y, 1, 1).data] }; bm.close(); return r; };
  const audio = async (b) => { const ac = new OfflineAudioContext(1, 1, 8000); const buf = await ac.decodeAudioData(await b.arrayBuffer()); let peak = 0; for (const x of buf.getChannelData(0)) peak = Math.max(peak, Math.abs(x)); return { secs: buf.duration, peak }; };
  /** Channels and sample rate from a WAV header. */
  const wavHead = async (b) => { const d = new DataView(await b.arrayBuffer()); return { ch: d.getUint16(22, true), rate: d.getUint32(24, true), secs: (d.byteLength - 44) / d.getUint32(28, true) }; };
  const pdfText = async (b) => new TextDecoder('latin1').decode(await b.arrayBuffer());
  const boxes = async (b) => [...(await pdfText(b)).matchAll(/\\/MediaBox\\s*\\[\\s*0 0 ([\\d.]+) ([\\d.]+)/g)].map((m) => [Math.round(+m[1]), Math.round(+m[2])]);
  const zipNames = (u) => { const out = []; const dv = new DataView(u.buffer, u.byteOffset, u.byteLength); for (let i = 0; i + 46 < u.length; i++) if (dv.getUint32(i, true) === 0x02014b50) { const n = dv.getUint16(i + 28, true); out.push({ name: new TextDecoder().decode(u.subarray(i + 46, i + 46 + n)), flags: dv.getUint16(i + 8, true), method: dv.getUint16(i + 10, true), size: dv.getUint32(i + 24, true) }); i += 45; } return out; };
  /** A tool page: add files, set the named options in order, run, download every result. */
  async function tool(id, files, opts, wait = 180000) {
    localStorage.removeItem('oxi-prefs');
    await open(id);
    await waitFor(() => !/Checking the in-browser engine/.test(root().textContent), 30000);
    drop(files);
    await sleep(400);
    for (const [k, v] of Object.entries(opts || {})) {
      const el = await waitFor(() => { const e = root().querySelector('[name="' + k + '"], [data-opt="' + k + '"]'); return e && (e.tagName !== 'SELECT' || [...e.options].some((x) => x.value === String(v))) && e; }, 8000).catch(() => { throw new Error('no option ' + k + ' = ' + v); });
      set(el, v);
    }
    await waitFor(() => !act().disabled, 20000);
    act().click();
    await sleep(100);
    await waitFor(() => !act().classList.contains('is-busy') && !root().querySelector('.sx-status--busy') && (root().querySelector('.sx-res__item') || root().querySelector('.sx-status--err, .sx-status--ok, .sx-status--warn')), wait);
    await sleep(200);
    got.length = 0;
    for (const li of root().querySelectorAll('.sx-res__item')) li.querySelector('.sx-res__acts button, button').click();
    return { out: got.slice(), status: status() };
  }
  window.__o = { tool, sleep, waitFor, file, canvas, blobOf, png, jpg, wav, engine, video, videoInfo, set, drop, open, act, status, convert, keys, bytes, image, audio, wavHead, pdfText, boxes, zipNames, root, got };
})()`;

const CASES = [];
const C = (title, body) => CASES.push({ title, body });

/* ---------------------------------------------------------------- converter: images */
C('convert: photos to PDF, default is one PDF with a page per photo, sized as the image', `
  const r = await o.convert([await o.jpg(400, 200, '1.jpg'), await o.png(200, 300, '2.png')], 'pdf');
  const b = await o.boxes(r.out[0].blob);
  return { ok: r.out.length === 1 && r.out[0].name === 'images.pdf' && b.length === 2 && b[0][0] === 300 && b[0][1] === 150 && b[1][0] === 150 && b[1][1] === 225 && r.keys.includes('pdfSize') && !r.keys.includes('pdfOrient'), info: [b, r.keys, r.err] };`);
C('convert: photos to PDF, A4 with auto orientation, a margin, and one PDF per image', `
  const r = await o.convert([await o.jpg(400, 200, '1.jpg'), await o.png(200, 300, '2.png')], 'pdf', { pdfSize: 'a4', pdfMargin: '36', pdfEach: 'each' });
  const a = await o.boxes(r.out[0].blob), b = await o.boxes(r.out[1].blob);
  return { ok: r.out.length === 2 && String(a[0]) === '842,595' && String(b[0]) === '595,842' && /q 769\\.89 0 0 384\\.9\\d* 36 /.test(await o.pdfText(r.out[0].blob)), info: [a, b, r.err, (await o.pdfText(r.out[0].blob)).match(/q [^\\n]*/)?.[0]] };`);
C('convert: photos to PDF, landscape Letter, fill the page', `
  const r = await o.convert([await o.jpg(300, 300)], 'pdf', { pdfSize: 'letter', pdfOrient: 'landscape', pdfFit: 'cover' });
  const t = await o.pdfText(r.out[0].blob);
  return { ok: String(await o.boxes(r.out[0].blob)) === '792,612' && / re W n 792 0 0 792 0 -90 cm/.test(t), info: t.match(/q [^\\n]*/)?.[0] };`);
C('convert: TIFF to PDF goes through the engine first', `
  const tiff = (await o.engine({ format: 'tiff' }, [await o.png(120, 80)])).outs[0];
  const r = await o.convert([o.file(await tiff.arrayBuffer(), 's.tiff', 'image/tiff')], 'pdf', { pdfSize: 'a5' });
  return { ok: r.out.length === 1 && String(await o.boxes(r.out[0].blob)) === '595,420', info: [r.err, r.out.length] };`);
C('convert: a damaged picture to PDF fails with a plain error', `
  const r = await o.convert([o.file(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]), 'bad.png', 'image/png')], 'pdf');
  return { ok: !r.out.length && /could not be read|E-/.test(r.err), info: r.err };`);
C('convert: picture with exact width, then width and height cropped to fill, then percent', `
  const a = await o.convert([await o.png(400, 200)], 'jpeg', { width: '100' });
  const b = await o.convert([await o.png(400, 200)], 'jpeg', { width: '100', height: '100', boxFit: 'cover' });
  const c = await o.convert([await o.png(400, 200)], 'png'.replace('png', 'webp'), { resizeBy: '25' });
  const s = [await o.image(a.out[0].blob), await o.image(b.out[0].blob), await o.image(c.out[0].blob)].map((i) => i.w + 'x' + i.h);
  return { ok: String(s) === '100x50,100x100,100x50', info: [s, a.err, b.err, c.err] };`);
C('convert: a bad width is refused', `
  await o.open('convert-any'); localStorage.removeItem('oxi-prefs');
  await o.open('convert-any'); o.drop([await o.png(40, 40)]);
  await o.waitFor(() => o.root().querySelector('.cv-target[data-format=jpeg]')); o.root().querySelector('.cv-target[data-format=jpeg]').click();
  o.set(o.root().querySelector('[id^=cv-width-]'), '0'); o.act().click(); await o.sleep(300);
  const t = o.root().textContent;
  return { ok: /whole number of pixels/.test(t) && !o.root().querySelector('.cv-res'), info: t.slice(0, 80) };`);
C('convert: transparent PNG to JPEG takes the chosen background', `
  const p = await o.png(40, 40, 't.png', (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 10, 40); });
  const r = await o.convert([p], 'jpeg', { background: '#00ff00' });
  const px = (await o.image(r.out[0].blob)).px(30, 20);
  return { ok: px[1] > 230 && px[0] < 40 && px[2] < 40, info: [px, r.err] };`);
C('convert: WebP lossless keeps every pixel and hides the quality slider', `
  const src = await o.png(64, 64, 'x.png', (g) => { for (let i = 0; i < 64; i++) { g.fillStyle = 'hsl(' + i * 29 + ',90%,' + (30 + i % 40) + '%)'; g.fillRect(i, 0, 1, 64); } });
  const before = await o.image(src);
  const r = await o.convert([src], 'webp', { lossless: true });
  const after = await o.image(r.out[0].blob);
  let same = true; for (let i = 0; i < 64; i += 3) if (String(before.px(i, i)) !== String(after.px(i, i))) same = false;
  return { ok: same && !r.keys.includes('quality'), info: [r.keys, r.err] };`);
C('convert: ICO at the chosen size', `
  const r = await o.convert([await o.png(300, 300)], 'ico', { iconSize: '48' });
  const u = await o.bytes(r.out[0].blob);
  return { ok: u[4] === 1 && u[6] === 48 && u[7] === 48, info: [[...u.slice(0, 8)], r.err] };`);
C('convert: remove metadata strips the EXIF block', `
  const j = new Uint8Array(await (await o.jpg(32, 32)).arrayBuffer());
  const exif = [0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
  const f = o.file(new Uint8Array([...j.slice(0, 2), ...exif, ...j.slice(2)]), 'e.jpg', 'image/jpeg');
  const has = async (b) => new TextDecoder('latin1').decode(await b.arrayBuffer()).includes('Exif');
  const kept = await o.convert([f], 'webp'), gone = await o.convert([f], 'webp', { stripMeta: true });
  return { ok: !(await has(gone.out[0].blob)), info: ['kept has EXIF: ' + await has(kept.out[0].blob), gone.err] };`);
C('convert: tracing style changes the SVG', `
  const a = await o.convert([await o.jpg(96, 96)], 'svg'), b = await o.convert([await o.jpg(96, 96)], 'svg', { traceStyle: 'bw' });
  return { ok: a.out.length === 1 && b.out.length === 1 && a.out[0].blob.size !== b.out[0].blob.size, info: [a.out[0]?.blob.size, b.out[0]?.blob.size, b.err] };`);

/* ---------------------------------------------------------------- converter: audio */
C('convert: audio trim, mono and sample rate', `
  const r = await o.convert([o.wav(3)], 'flac', { channels: 'mono', rate: '22050', clipStart: '0.5', clipEnd: '0:02' });
  const back = (await o.engine({ format: 'wav' }, [o.file(await r.out[0].blob.arrayBuffer(), 'x.flac')])).outs[0];
  const h = await o.wavHead(back);
  return { ok: h.ch === 1 && h.rate === 22050 && Math.abs(h.secs - 1.5) < 0.05, info: [h, r.err] };`);
C('convert: even out the volume raises a quiet file', `
  const src = o.wav(3, 44100, 2, 'q.wav', 0.02);
  const r = await o.convert([src], 'flac', { loudness: '-14' });
  const a = await o.audio(r.out[0].blob);
  return { ok: a.peak > 0.12, info: [a, r.err] };`);
C('convert: a trim that ends before it starts is refused', `
  await o.open('convert-any'); o.drop([o.wav(2)]);
  await o.waitFor(() => o.root().querySelector('.cv-target[data-format=flac]')); o.root().querySelector('.cv-target[data-format=flac]').click();
  o.set(o.root().querySelector('[id^=cv-clipStart-]'), '1.5'); o.set(o.root().querySelector('[id^=cv-clipEnd-]'), '1'); o.act().click(); await o.sleep(300);
  return { ok: /later than the start/.test(o.root().textContent), info: '' };`);

/* ---------------------------------------------------------------- converter: video */
C('convert: video trim while changing the container', `
  const two = (await o.engine({ pipeline: { steps: [{ tool: 'video.concat' }] } }, [await o.video('a.mp4'), await o.video('b.mp4')])).outs[0];
  const r = await o.convert([o.file(await two.arrayBuffer(), 'ab.mp4', 'video/mp4')], 'mkv', { clipEnd: '2' });
  const i = await o.videoInfo(o.file(await r.out[0].blob.arrayBuffer(), 'x.mkv'));
  const secs = i.duration ?? i.duration_seconds;
  return { ok: secs > 1.5 && secs < 2.5, info: [secs, r.err] };`);
C('convert: video to GIF with frame rate, width and no loop', `
  const r = await o.convert([await o.video()], 'gif', { gifWidth: '320', fps: '10', loop: 'once', seconds: '1' });
  const u = await o.bytes(r.out[0].blob);
  const txt = new TextDecoder('latin1').decode(u);
  const frames = (txt.match(/\\x21\\xf9\\x04/g) || []).length;
  return { ok: !txt.includes('NETSCAPE') && u[6] + u[7] * 256 === 160 && frames >= 5 && frames <= 11, info: ['width ' + (u[6] + u[7] * 256), 'frames ' + frames, r.err] };`);
C('convert: a video to MOV without its sound, and at a smaller size with and without it', `
  const clip = await window.OXI_WASM_BRIDGE.SAMPLES.video(); // has a picture and a sound track
  const look = async (r) => r.out.length ? o.videoInfo(o.file(await r.out[0].blob.arrayBuffer(), r.out[0].name)) : r.err;
  const kept = await look(await o.convert([clip], 'mkv', {}));
  const muted = await look(await o.convert([clip], 'mkv', { sound: 'mute' }));
  const big = (await o.engine({ pipeline: { steps: [{ tool: 'video.from-frames', opts: { fps: 5 } }] } }, await Promise.all([1, 2, 3, 4, 5].map((i) => o.png(1280, 720, 'f' + i + '.png'))))).outs[0];
  const small = await look(await o.convert([o.file(await big.arrayBuffer(), 'big.mp4', 'video/mp4')], 'mov', { videoSize: '480' }));
  const both = await look(await o.convert([clip], 'mkv', { videoSize: '480' }));
  return { ok: Boolean(kept.audio_codec) && !muted.audio_codec && Math.min(small.width, small.height) === 480 && Boolean(both.audio_codec), info: [kept, muted, small, both] };`);
C('convert: pictures from a video every N seconds, with a largest side', `
  const r = await o.convert([await o.video()], 'png', { every: '0.5', maxSide: '80' });
  const s = r.out.length ? await o.image(r.out[0].blob) : {};
  return { ok: r.out.length === 4 && s.w === 80 && s.h === 60 && !r.keys.includes('time'), info: [r.out.length, s.w, r.err, r.keys] };`);

/* ---------------------------------------------------------------- converter: archives and fonts */
C('convert: TAR.GZ to ZIP with a password locks it', `
  const tgz = (await o.engine({ pipeline: { steps: [{ tool: 'archive.create', opts: { format: 'tgz' } }] } }, [o.file(new Uint8Array(4000).fill(65), 'a.txt')])).outs[0];
  const r = await o.convert([o.file(await tgz.arrayBuffer(), 'a.tar.gz')], 'zip', { password: 'sesame' });
  if (!r.out.length) return { ok: false, info: [r.err, r.keys] };
  const out = o.file(await r.out[0].blob.arrayBuffer(), 'x.zip');
  const no = await o.engine({ pipeline: { steps: [{ tool: 'archive.extract' }] } }, [out]);
  const yes = await o.engine({ password: 'sesame', pipeline: { steps: [{ tool: 'archive.extract' }] } }, [out]);
  return { ok: !no.outs.length && yes.outs.length === 1 && yes.outs[0].size === 4000 && (o.zipNames(await o.bytes(r.out[0].blob))[0].flags & 1) === 1, info: [no.outs.length, yes.outs.length, r.err] };`);
C('convert: a locked ZIP opens with the password of the original; compression level changes the size', `
  const data = new TextEncoder().encode('oxibench '.repeat(3000));
  const zip = (await o.engine({ password: 'k', pipeline: { steps: [{ tool: 'archive.create', opts: { format: 'zip', encrypt: true } }] } }, [o.file(data, 'a.txt')])).outs[0];
  const src = o.file(await zip.arrayBuffer(), 'locked.zip');
  const no = await o.convert([src], 'tar');
  const tar = await o.convert([src], 'tar', { srcPassword: 'k' });
  const stored = await o.convert([src], 'tgz', { srcPassword: 'k', level: '0' });
  const small = await o.convert([src], 'tgz', { srcPassword: 'k', level: '9' });
  return { ok: !no.out.length && tar.out.length === 1 && stored.out[0]?.blob.size > 4 * small.out[0]?.blob.size, info: [no.err, stored.out[0]?.blob.size, small.out[0]?.blob.size, tar.err] };`);
C('convert: a password is never remembered', `
  await o.open('convert-any'); o.drop([o.file(new TextEncoder().encode('PK'), 'a.zip')]);
  await o.sleep(800);
  return { ok: !/sesame|"password":"[^"]/.test(localStorage.getItem('oxi-prefs') || ''), info: localStorage.getItem('oxi-prefs') };`);
C('convert: font to WOFF2 keeping only Latin, or only typed characters', `
  const font = () => o.file(Uint8Array.from(atob(window.__font), (c) => c.charCodeAt(0)), 'c.ttf', 'font/ttf');
  const all = await o.convert([font()], 'woff2'), latin = await o.convert([font()], 'woff2', { subset: 'latin' }), some = await o.convert([font()], 'woff2', { subset: 'text', subsetText: 'abc' });
  const s = [all, latin, some].map((r) => r.out[0]?.blob.size);
  return { ok: s[0] > s[1] && s[1] > s[2] && s[2] > 100, info: [s, latin.err, some.err] };`);

/* ---------------------------------------------------------------- video, audio, archive and sheet tools */
C('tool video-to-gif: play once', `
  const r = await o.tool('video-to-gif', [await o.video()], { duration: '1', loop: 'once' });
  const t = new TextDecoder('latin1').decode(await o.bytes(r.out[0].blob));
  return { ok: t.startsWith('GIF89a') && !t.includes('NETSCAPE'), info: r.status };`);
C('tool video-compress: a size goal is met, smaller picture if needed, and a frame rate cap', `
  const long = [await o.video('a.mp4'), await o.video('b.mp4'), await o.video('c.mp4')];
  const big = o.canvas(1280, 720, () => {});
  const frames = [];
  for (let i = 0; i < 20; i++) { const g = big.getContext('2d'); const d = g.createImageData(1280, 720); for (let k = 0; k < d.data.length; k += 4) { d.data[k] = (k * 7 + i * 31) % 256; d.data[k + 1] = (k / 5120 + i * 11) % 256; d.data[k + 2] = Math.random() * 255; d.data[k + 3] = 255; } g.putImageData(d, 0, 0); frames.push(o.file(await (await o.blobOf(big, 'image/png')).arrayBuffer(), 'n' + i + '.png', 'image/png')); }
  const src = (await o.engine({ pipeline: { steps: [{ tool: 'video.from-frames', opts: { fps: 10 } }] } }, frames)).outs[0];
  const f = o.file(await src.arrayBuffer(), 'noise.mp4', 'video/mp4');
  const r = await o.tool('video-compress', [f], { goal: 'custom', goal_mb: '0.3', fps: '15', size: '0' });
  const size = r.out[0]?.blob.size;
  return { ok: f.size > 600000 && size > 30000 && size <= 300000, info: [f.size, size, r.status] };`);
C('tool video-compress: an impossible goal says why', `
  const r = await o.tool('video-compress', [await o.video()], { goal: 'custom', goal_mb: 'abc' });
  return { ok: !r.out.length && /megabytes/.test(r.status), info: r.status };`);
C('tool video-frames: one picture every N seconds', `
  const r = await o.tool('video-frames', [await o.video()], { every: '0.5' });
  return { ok: r.out.length === 4, info: [r.out.length, r.status] };`);
C('tool audio-convert: sample rate, mono and loudness', `
  const r = await o.tool('audio-convert', [o.wav(3, 44100, 2, 'q.wav', 0.02)], { to: 'flac', rate: '16000', channels: 'mono', loudness: '-14' });
  const back = (await o.engine({ format: 'wav' }, [o.file(await r.out[0].blob.arrayBuffer(), 'x.flac')])).outs[0];
  const h = await o.wavHead(back), a = await o.audio(back);
  return { ok: h.ch === 1 && h.rate === 16000 && a.peak > 0.12, info: [h, a, r.status] };`);
C('tool audio-trim: fades with a cut, and a fade alone', `
  const r = await o.tool('audio-trim', [o.wav(3)], { start: '1', end: '2', out: 'wav', fade_in: '0.5' });
  const d = new DataView(await r.out[0].blob.arrayBuffer());
  const early = Math.max(...Array.from({ length: 200 }, (_, i) => Math.abs(d.getInt16(44 + i * 4, true))));
  const h = await o.wavHead(r.out[0].blob);
  const f = await o.tool('audio-trim', [o.wav(2)], { fade_out: '1', out: 'wav' });
  return { ok: Math.abs(h.secs - 1) < 0.02 && early < 200 && Math.abs((await o.wavHead(f.out[0].blob)).secs - 2) < 0.02, info: [h, early, r.status, f.status] };`);
C('tool 7z-extract: a locked ZIP needs its password', `
  const zip = (await o.engine({ password: 'k', pipeline: { steps: [{ tool: 'archive.create', opts: { format: 'zip', encrypt: true } }] } }, [o.file(new TextEncoder().encode('secret text'), 'a.txt')])).outs[0];
  const f = o.file(await zip.arrayBuffer(), 'l.zip');
  const no = await o.tool('7z-extract', [f]), yes = await o.tool('7z-extract', [f], { zpass: 'k' });
  return { ok: !no.out.length && yes.out.length === 1 && await yes.out[0].blob.text() === 'secret text', info: [no.status, yes.status] };`);
C('tool xlsx-to-csv: delimiter, a chosen sheet and all sheets', `
  const book = async () => {
    const enc = new TextEncoder();
    const sheet = (v) => '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c><c r="B1" t="inlineStr"><is><t>n</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>' + v + '</t></is></c><c r="B2"><v>1</v></c></row></sheetData></worksheet>';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const files = [
      ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="' + R + '"><sheets><sheet name="North" sheetId="1" r:id="rId1"/><sheet name="South" sheetId="2" r:id="rId2"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + R + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + R + '/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml', sheet('alpha')], ['xl/worksheets/sheet2.xml', sheet('beta')],
    ];
    const zip = await window.OXI_BUILD_ZIP(files.map(([name, t]) => ({ name, bytes: enc.encode(t) })));
    return o.file(await (zip instanceof Blob ? zip : new Blob([zip])).arrayBuffer(), 'book.xlsx');
  };
  const one = await o.tool('xlsx-to-csv', [await book()], { sheet: 'South', delimiter: ';' });
  const all = await o.tool('xlsx-to-csv', [await book()], { sheet: '*' });
  const t = [await one.out[0].blob.text(), ...await Promise.all(all.out.map((x) => x.blob.text()))];
  return { ok: t[0] === 'name;n\\nbeta;1\\n' && all.out.length === 2 && all.out[0].name === 'book-North.csv' && all.out[1].name === 'book-South.csv' && t[2].includes('beta'), info: [t, all.out.map((x) => x.name), one.status, all.status] };`);

C('tool zip-create and zip-extract: a password locks the files and opens them again', `
  const made = await o.tool('zip-create', [o.file(new TextEncoder().encode('secret words '.repeat(20)), 'a.txt')], { zipPassword: 'open sesame' });
  const zip = made.out[0].blob;
  const e = o.zipNames(await o.bytes(zip));
  const f = o.file(await zip.arrayBuffer(), 'locked.zip', 'application/zip');
  const bad = await o.tool('zip-extract', [f], { zipPassword: 'wrong' });
  const good = await o.tool('zip-extract', [f], { zipPassword: 'open sesame' });
  const text = good.out.length ? await good.out[0].blob.text() : '';
  return { ok: e.length === 1 && (e[0].flags & 1) === 1 && !bad.out.length && /password/i.test(bad.status) && text === 'secret words '.repeat(20), info: [e, made.status, bad.status, good.status] };`);

C('tool svg-to-png: an exact width', `
  const svg = o.file(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>'), 'r.svg', 'image/svg+xml');
  const r = await o.tool('svg-to-png', [svg], { svgWidth: '900' });
  const i = await o.image(r.out[0].blob);
  return { ok: i.w === 900 && i.h === 450 && r.out[0].name === 'r-900px.png', info: [i.w, i.h, r.out[0].name, r.status] };`);
C('tool image-convert: colour behind transparent areas, and icon size', `
  const p = await o.png(40, 40, 't.png', (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 10, 40); });
  const run = async (opts) => { await o.open('image-convert'); const fmt = o.root().querySelector('select'); o.set(fmt, opts.fmt); if (opts.fill) o.set(o.root().querySelector('[data-opt=fill]'), opts.fill); if (opts.ico) o.set(o.root().querySelector('[data-opt=icoSize]'), opts.ico);
    o.got.length = 0; o.drop([p]); await o.sleep(500); const a = o.act(); if (a && !a.disabled) a.click(); await o.waitFor(() => o.root().querySelector('.sx-res__item')); await o.sleep(200); o.got.length = 0; o.root().querySelector('.sx-res__item .sx-res__acts button, .sx-res__item button').click(); return o.got[0]; };
  const j = await run({ fmt: 'image/jpeg', fill: '#00ff00' });
  const px = (await o.image(j.blob)).px(30, 20);
  const ico = await run({ fmt: 'image/x-icon', ico: '64' });
  const u = await o.bytes(ico.blob);
  return { ok: px[1] > 230 && px[0] < 40 && u[6] === 64, info: [px, u[6]] };`);

C('tool pdf-split: by size keeps each file under the limit and every page', `
  const photos = [];
  for (let i = 0; i < 6; i++) photos.push(await o.jpg(900, 900, i + '.jpg'));
  const made = await o.convert(photos, 'pdf', { pdfQuality: '95' });
  const pdf = made.out[0].blob, limit = pdf.size / 2.5;
  await o.open('pdf-split');
  o.drop([o.file(await pdf.arrayBuffer(), 'six.pdf', 'application/pdf')]);
  await o.waitFor(() => [...o.root().querySelectorAll('button')].some((b) => b.textContent === 'By size'));
  await o.sleep(500);
  [...o.root().querySelectorAll('button')].find((b) => b.textContent === 'By size').click();
  o.set(o.root().querySelector('[data-opt=maxMb]'), (limit / 1e6).toFixed(2));
  await o.waitFor(() => !o.act().disabled);
  o.got.length = 0; o.act().click();
  await o.waitFor(() => o.root().querySelector('.sx-res__item'));
  await o.sleep(300);
  for (const li of o.root().querySelectorAll('.sx-res__item')) li.querySelector('.sx-res__acts button, button').click();
  let pages = 0; for (const f of o.got) pages += (await o.boxes(f.blob)).length;
  const max = Math.max(...o.got.map((f) => f.blob.size));
  return { ok: o.got.length >= 3 && pages === 6 && max <= Number((limit / 1e6).toFixed(2)) * 1e6, info: [pdf.size, o.got.map((f) => f.blob.size), pages, o.status()] };`);

C('tool qr: margin changes the quiet zone', `
  await o.open('qr-code' );
  const view = () => o.root().querySelector('.sx-qr svg').getAttribute('viewBox').split(' ')[2];
  await o.waitFor(() => o.root().querySelector('.sx-qr svg'));
  const sel = o.root().querySelector('[data-opt=margin]');
  o.set(sel, '4'); const a = +view(); o.set(sel, '0'); const b = +view(); o.set(sel, '4');
  return { ok: a - b === 8, info: [a, b] };`);

C('tool apple-lift: a background colour is painted behind the cut-out', `
  await o.open('apple-lift');
  const spec = o.root() && window.OXI_WASM_BRIDGE.ML_SPECS.lift;
  const run = async (values) => {
    const cut = await o.png(20, 20, 'c.png', (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 5, 20); });
    const outs = [{ data: await cut.arrayBuffer() }];
    await spec.post(outs, values);
    return (await o.image(new Blob([outs[0].data], { type: 'image/png' }))).px(15, 10);
  };
  const a = await run({ bg: 'none' }), b = await run({ bg: '#ffffff' }), c = await run({ bg: 'custom', bgColor: '#00ff00' });
  return { ok: a[3] === 0 && String(b) === '255,255,255,255' && String(c) === '0,255,0,255', info: [a, b, c] };`);

let fails = 0, passes = 0;
const b = await launch();
const p = await b.page({ width: 1440, height: 900, theme: 'light' });
for (const c of CASES) {
  if (only.length && !only.some((n) => c.title.includes(n))) continue;
  const before = p.errors.length;
  let res;
  try {
    await p.go(BASE, 700);
    await p.ev(`window.__font = ${JSON.stringify(FONT)};`);
    await p.ev(HELPERS);
    res = await p.ev(`(async () => { const o = window.__o; ${c.body} })()`);
  } catch (e) { res = { ok: false, info: String(e.message || e).slice(0, 400) }; }
  const errs = p.errors.slice(before).filter((e) => !/Failed to load resource/.test(e));
  const ok = res && res.ok && !errs.length;
  ok ? passes++ : fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.title}${ok ? '' : `  ${JSON.stringify(res && res.info)} ${errs.slice(0, 2).join(' | ')}`}`);
}
console.log(`tool-options: ${passes}/${passes + fails} passed`);
b.close();
process.exit(fails ? 1 : 0);
