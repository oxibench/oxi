// Phase 2 check of every engine tool page (simple-engine-wasm.js: E.wasm and E.ml), in headless
// Chrome for Testing, through the real UI:
//   node site/scripts/dev/tools-wasm.mjs [--only id,id] [--shots dir]
// Serves site/ on PORT (default 8121) with serve.mjs unless BASE points at a running server.
// Each tool is opened with #/t/<id>, fed by its own "Try a sample" button (files made in the
// page: PDF, WAV, PNG from the shell; MP4, GIF, DOCX, PPTX, XLSX, ZIP from this runner) or by a
// file the page makes with the engine (locked PDF, .age), run with the primary action, and its
// output is checked for real: decoded again (images, audio), probed with the engine (video
// duration and codec, PDF text), unzipped or compared byte for byte. Then: edge cases (wrong
// type, empty file, bad option, several files, unicode names, cancel, opened with a file,
// remembered options), no legacy .sx-panel markup, no console errors, and no horizontal
// overflow at 390 px in light and dark.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';
import { LIB } from './tools-wasm-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const shots = arg('--shots');
const port = Number(process.env.PORT || 8121);
let base = process.env.BASE || `http://localhost:${port}/`;

async function up(url) { try { const r = await fetch(url, { method: 'HEAD' }); return r.ok; } catch { return false; } }
let server = null;
if (!(await up(base))) {
  server = spawn(process.execPath, [path.join(site, 'scripts/serve.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
  base = `http://localhost:${port}/`;
}

let fails = 0;
let passes = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); if (cond) passes++; else fails++; };

/* ------------------------------------------------------------ cases
 * Each case is page code (an async function body) that returns { ok, info }. It runs after
 * the tool is open; T is window.__t. */
const C = (id, body, label) => ({ id, label: label || id, body });
const CASES = [
  C('pdf-compress', `
    const hidden = (k) => T.root().querySelector('[name="' + k + '"]').closest('[hidden]') !== null;
    T.setOpts({ level: 'strong' }); const quiet = hidden('quality') && hidden('max_dpi');
    T.setOpts({ level: 'custom' }); const shown = !hidden('quality') && !hidden('max_dpi');
    // A Letter page holding a 1600 × 1200 noisy photo (about 200 DPI), so the levels have pictures to work on.
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const g = c.getContext('2d');
    const id = g.createImageData(1600, 1200); for (let i = 0; i < id.data.length; i += 4) { const v = (i / 4) % 1600; id.data[i] = v % 256; id.data[i + 1] = (Math.random() * 255) | 0; id.data[i + 2] = ((i / 6400) | 0) % 256; id.data[i + 3] = 255; }
    g.putImageData(id, 0, 0);
    const jpg = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
    await OXI_TOOL_CODE('pdf'); const photo = window.OXI_PDF_CORE.buildPdfFromJpegs([{ jpegBytes: jpg, w: 1600, h: 1200, components: 3 }], { pageSize: 'letter', margin: 36 });
    T.setFiles([new File([photo], 'photo.pdf', { type: 'application/pdf' })]);
    T.setOpts({ level: 'strong' });
    const r1 = await T.run(); const sb = (await T.result()).blob; const strong = sb.size;
    const sw = Number((/\\/Width (\\d+)/.exec(new TextDecoder('latin1').decode(await T.bytes(sb))) || [])[1]);
    const said = /1 photo re-encoded at 50 % and up to 96 DPI/.test(r1.text) && !/codec/i.test(r1.text);
    T.setOpts({ level: 'light' });
    const r2 = await T.run(); const light = (await T.result()).blob.size;
    return { ok: quiet && shown && r1.kind === 'ok' && r2.kind === 'ok' && strong < light && light < photo.length && sw === 960 && said, info: 'custom fields hidden ' + quiet + ', shown ' + shown + '; input ' + photo.length + ' B, strong ' + strong + ' B (' + sw + ' px wide: 96 DPI over 10 in on a landscape Letter page) < light ' + light + ' B; ' + r1.text };`, 'pdf-compress (levels: photos downsampled to the placed DPI; Strong smaller than Light)'),
  C('pdf-compress', `
    const junk = new Uint8Array(400000); junk[0] = 0xff; junk[1] = 0xd8; for (let i = 2; i < junk.length; i++) junk[i] = (i * 7919) & 255;
    await OXI_TOOL_CODE('pdf'); const bad = window.OXI_PDF_CORE.buildPdfFromJpegs([{ jpegBytes: junk, w: 2000, h: 1500, components: 3 }], { pageSize: 'a4', margin: 0 });
    T.setFiles([new File([bad], 'broken-photo.pdf', { type: 'application/pdf' })]); T.setOpts({ level: 'strong' });
    const r = await T.run();
    const kept = T.results().length === 1 && (await T.result()).blob.size >= 400000;
    return { ok: r.kind === 'ok' && kept && !/photo re-encoded/.test(r.text), info: r.kind + ': ' + r.text };`, 'pdf-compress (a damaged photo is left alone, no crash)'),
  C('pdf-compress', `
    const body = ['%PDF-1.4', '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj', '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj', '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj'];
    let pdf = '', offs = [];
    for (const line of body) { if (/^\\d+ 0 obj/.test(line)) offs.push(pdf.length); pdf += line + '\\n'; }
    const x = pdf.length;
    pdf += 'xref\\n0 4\\n0000000000 65535 f \\n' + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \\n').join('') + 'trailer<</Size 4/Root 1 0 R>>\\nstartxref\\n' + x + '\\n%%EOF\\n';
    T.setFiles([new File([pdf], 'tiny.pdf', { type: 'application/pdf' })]); T.setOpts({ level: 'light' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    const same = u.length === pdf.length && new TextDecoder().decode(u) === pdf;
    return { ok: r.kind === 'ok' && same && o.name === 'tiny-compressed.pdf' && /get the original back/.test(r.text), info: pdf.length + ' B in, ' + u.length + ' B out; ' + r.text };`, 'pdf-compress (no gain: the original comes back, said plainly)'),
  C('pdf-compress', `
    const s = await T.sample(); T.setOpts({ level: 'custom', quality: '40', max_dpi: '96' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    T.keep.pdf = new File([u], 'report.pdf', { type: 'application/pdf' });
    return { ok: r.kind === 'ok' && o.name === s[0].replace(/\\.pdf$/, '-compressed.pdf') && T.ascii(u, 0, 5) === '%PDF-' && /\\d of \\d+ MB|Engine|Working/.test(r.seen.join('|')), info: o.name + ' ' + u.length + ' B; ' + r.seen.slice(0, 3).join(' | ') };`),
  C('pdf-protect', `
    await T.sample(); T.setOpts({ no_print: true });
    const pw = T.root().querySelectorAll('input[type=password]'); pw[0].value = 'sésame'; pw[1].value = 'sésame';
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    T.keep.locked = new File([u], 'locked.pdf', { type: 'application/pdf' });
    const s = new TextDecoder('latin1').decode(u);
    return { ok: r.kind === 'ok' && T.ascii(u, 0, 5) === '%PDF-' && /\\/Encrypt/.test(s), info: o.name + ' has /Encrypt: ' + /\\/Encrypt/.test(s) };`),
  C('pdf-protect', `
    await T.sample();
    const pw = T.root().querySelectorAll('input[type=password]'); pw[0].value = 'a'; pw[1].value = 'b';
    const r = await T.run();
    return { ok: r.kind === 'err' && /differ/.test(r.text) && /E-SITE-PASSWORD/.test(r.text) && !T.results().length, info: r.text };`, 'pdf-protect (passwords differ)'),
  C('pdf-unlock', `
    T.setFiles([T.keep.locked]); T.root().querySelector('input[type=password]').value = 'wrong';
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-[A-Z]+-/.test(r.text) && !/at \\w+ \\(|\\.js:\\d/.test(r.text), info: r.text };`, 'pdf-unlock (wrong password)'),
  C('pdf-unlock', `
    T.setFiles([T.keep.locked]); T.root().querySelector('input[type=password]').value = 'sésame';
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    const s = new TextDecoder('latin1').decode(u);
    const txt = await T.pdfText(new File([u], 'u.pdf'));
    return { ok: r.kind === 'ok' && !/\\/Encrypt/.test(s) && txt.length > 0, info: o.name + ' text: ' + JSON.stringify(txt.trim().slice(0, 40)) };`),
  C('pdf-to-svg', `
    await T.sample(); T.setOpts({ pages: '1' });
    const r = await T.run(); const o = await T.result(); const t = await T.text(o.blob);
    return { ok: r.kind === 'ok' && /\\.svg$/.test(o.name) && /<svg[\\s>]/.test(t), info: o.name + ' ' + t.length + ' chars' };`),
  C('pdf-to-svg', `
    await T.sample(); T.setOpts({ pages: 'one to three' });
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-SITE-PAGES/.test(r.text), info: r.text };`, 'pdf-to-svg (bad page list)'),
  C('pdf-to-word', `
    T.setFiles([T.keep.pdf]);
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    return { ok: r.kind === 'ok' && /\\.docx$/.test(o.name) && T.zipNames(u).includes('word/document.xml'), info: o.name + ' ' + T.zipNames(u).length + ' parts' };`),
  C('pdf-strip', `
    await T.sample();
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    return { ok: r.kind === 'ok' && T.ascii(u, 0, 5) === '%PDF-', info: o.name + ' ' + u.length + ' B' };`),
  C('docx-to-pdf', `
    const s = await T.sample();
    const r = await T.run(); const o = await T.result(); const txt = await T.pdfText(o.blob);
    return { ok: r.kind === 'ok' && s[0] === 'sample-report.docx' && o.name === 'sample-report.pdf' && /Quarterly report/.test(txt) && /Sales grew 12%/.test(txt), info: JSON.stringify(txt.replace(/\\s+/g, ' ').slice(0, 60)) + '; ' + r.seen.filter((x) => /Downloading/.test(x)).slice(-1) };`),
  C('md-to-pdf', `
    T.setFiles([new File(['# Café résumé 📄\\n\\nUnicode text: naïve façade.\\n'], 'résumé 📄.md', { type: 'text/markdown' })]);
    const r = await T.run(); const o = await T.result(); const txt = await T.pdfText(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'résumé 📄.pdf' && /naïve façade/.test(txt), info: o.name + ' ' + JSON.stringify(txt.replace(/\\s+/g, ' ').slice(0, 50)) };`, 'md-to-pdf (unicode name and text)'),
  C('docx-to-md', `
    await T.sample();
    const r = await T.run(); const o = await T.result(); const t = await T.text(o.blob);
    return { ok: r.kind === 'ok' && /\\.md$/.test(o.name) && /^# (\\*\\*)?Quarterly report/m.test(t) && /\\| *Quarter *\\|/.test(t), info: JSON.stringify(t.slice(0, 70)) };`),
  C('pptx-to-pdf', `
    await T.sample();
    const r = await T.run(); const o = await T.result(); const txt = await T.pdfText(o.blob);
    return { ok: r.kind === 'ok' && /Hello from Oxibench/.test(txt), info: o.name + ' ' + JSON.stringify(txt.replace(/\\s+/g, ' ').slice(0, 50)) };`),
  C('xlsx-to-csv', `
    await T.sample();
    const r = await T.run(); const o = await T.result(); const t = await T.text(o.blob);
    return { ok: r.kind === 'ok' && /\\.csv$/.test(o.name) && /^Fruit,Qty,Price/m.test(t) && /^apple,3,0\\.5$/m.test(t), info: JSON.stringify(t) };`),
  C('tar-create', `
    T.setFiles([new File(['alpha\\n'], 'a.txt'), new File(['beta\\n'], 'b.txt')]); T.setOpts({ format: 'tgz' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    const tar = new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const names = []; for (let i = 0; i + 512 <= tar.length; i += 512) { const n = T.ascii(tar, i, 100).replace(/\\0.*$/, ''); if (!n) break; names.push(n); const size = parseInt(T.ascii(tar, i + 124, 12), 8) || 0; i += Math.ceil(size / 512) * 512; }
    return { ok: r.kind === 'ok' && o.name === 'archive.tar.gz' && u[0] === 0x1f && u[1] === 0x8b && names.includes('a.txt') && names.includes('b.txt'), info: o.name + ' holds ' + names.join(', ') };`),
  C('7z-extract', `
    await T.sample();
    const r = await T.run(); const names = T.results();
    const z = await T.zipAll(); const zn = T.zipNames(await T.bytes(z.blob));
    const o = await T.result(names.indexOf('sample/data/fruit.csv'));
    return { ok: r.kind === 'ok' && names.length === 3 && /apple,3/.test(await T.text(o.blob)) && zn.length === 3, info: names.join(', ') + '; zip: ' + z.name };`),
  C('zstd-compress', `
    T.setFiles([new File(['x'.repeat(10000)], 'big.log')]);
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    return { ok: r.kind === 'ok' && new DataView(u.buffer).getUint32(0, true) === 0xfd2fb528 && u.length < 200, info: o.name + ' ' + u.length + ' B' };`),
  C('zstd-compress', `
    T.setFiles([new File(['one'], 'a.txt'), new File(['two'], 'b.txt')]);
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    return { ok: r.kind === 'ok' && T.results().length === 1 && o.name === 'archive.tar.zst' && new DataView(u.buffer).getUint32(0, true) === 0xfd2fb528, info: o.name };`, 'zstd-compress (two files into one .tar.zst)'),
  C('age-encrypt', `
    const src = new File(['secret text ✓\\n'], 'note.txt');
    T.setFiles([src]);
    const pw = T.root().querySelectorAll('input[type=password]'); pw[0].value = 'correct horse'; pw[1].value = 'correct horse';
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    [...T.root().querySelectorAll('.sx-seg button')].find((b) => b.dataset.v === 'decrypt').click();
    T.setFiles([new File([u], o.name)]);
    T.root().querySelector('input[type=password]').value = 'correct horse';
    const label = T.act().textContent;
    const r1 = await T.run();
    T.root().querySelector('.xw-files li button').click();
    const r2 = await T.run(); const o2 = await T.result();
    return { ok: r.kind === 'ok' && T.ascii(u, 0, 21) === 'age-encryption.org/v1' && /Decrypt/.test(label) && r1.kind === 'err' && /note\\.txt is not an \\.age file/.test(r1.text) && r2.kind === 'ok' && (await T.text(o2.blob)) === 'secret text ✓\\n', info: o.name + ' → ' + o2.name + '; mixed list: ' + r1.text };`, 'age-encrypt (encrypt, then decrypt back)'),
  C('age-encrypt', `
    T.setFiles([new File(['x'], 'x.txt')]);
    T.root().querySelector('textarea[name=recipients]').value = 'age1notakey'; T.root().querySelector('textarea[name=recipients]').dispatchEvent(new Event('input'));
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-SITE-RECIPIENT/.test(r.text), info: r.text };`, 'age-encrypt (bad public key)'),
  // ---------------- video (sample: H.264 + AAC MP4 made with WebCodecs)
  C('video-info', `
    const s = await T.sample(); T.keep.mp4 = (T.root().__files || null);
    const r = await T.run(); const kv = T.root().querySelector('.sx-kv')?.textContent || '';
    return { ok: r.kind === 'ok' && s[0] === 'sample-video.mp4' && /H\\.264/.test(kv) && /320 px/.test(kv) && /240 px/.test(kv), info: kv.replace(/\\s+/g, ' ').slice(0, 140) };`),
  C('video-trim', `
    await T.sample(); T.setOpts({ start: '0.5', end: '0:02' });
    const player = await T.waitFor(() => T.root().querySelector('.xw-media video'), 5000);
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video-trimmed.mp4' && Math.abs(Number(info.duration) - 1.5) < 0.6 && !!player, info: o.name + ' duration ' + info.duration };`),
  C('video-trim', `
    await T.sample(); T.setOpts({ start: '0', end: '' }); // the sample fills 1 – 2.5 s; clear it
    const btn = () => [...T.root().querySelectorAll('button')].find((x) => /Choose the part to keep|^Trim/.test(x.textContent.trim()));
    await T.waitFor(() => btn() && btn().disabled, 5000);
    const off = btn().textContent.trim();
    T.setOpts({ start: '1', end: '' });
    await T.waitFor(() => btn() && !btn().disabled, 5000);
    return { ok: /Choose the part to keep/.test(off) && /^Trim/.test(btn().textContent.trim()), info: off + ' -> ' + btn().textContent.trim() };`, 'video-trim (nothing to cut: the button says so)'),
  C('video-trim', `
    await T.sample();
    const s = ['start', 'end'].map((k) => T.root().querySelector('[name=' + k + ']')?.value);
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: s[0] === '1' && s[1] === '2.5' && r.kind === 'ok' && Number(info.duration) > 0.8 && Number(info.duration) < 2.4, info: s.join('-') + ' duration ' + info.duration };`, 'video-trim (sample fills 1 – 2.5 s and cuts)'),
  C('video-convert', `
    await T.sample(); T.setOpts({ format: 'auto' });
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video.mov' && /h264/i.test(info.video_codec), info: o.name + ' ' + info.video_codec + '/' + info.audio_codec };`),
  C('video-convert', `
    await T.sample(); T.setOpts({ format: 'webm' });
    const r = await T.run();
    return { ok: r.kind === 'err' && /WebM cannot hold/.test(r.text) && /Pick MKV/.test(r.text), info: r.text.slice(0, 120) };`, 'video-convert (H.264 to WebM explained)'),
  C('video-extract-audio', `
    await T.sample(); T.setOpts({ to: 'track' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && /\\.(m4a|opus|ogg)$/.test(o.name) && Math.abs(a.secs - 3) < 0.3 && a.peak > 0.1, info: o.name + ' ' + a.secs.toFixed(2) + ' s peak ' + a.peak.toFixed(2) };`),
  C('video-extract-audio', `
    await T.sample(); T.setOpts({ to: 'mp3', mp3_bitrate: '128' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video.mp3' && Math.abs(a.secs - 3) < 0.3 && a.peak > 0.1, info: o.name + ' ' + a.secs.toFixed(2) + ' s peak ' + a.peak.toFixed(2) };`, 'video-extract-audio (as MP3, two engine modules)'),
  C('video-compress', `
    await T.sample(); T.setOpts({ size: '480', quality: 'small', sound: 'keep' });
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video-compressed.mp4' && /h264|avc/i.test(info.video_codec) && /smaller than the original|not smaller/.test(r.text), info: o.name + ' ' + info.video_codec + '/' + info.audio_codec + ' ' + o.blob.size + ' B · ' + r.text.slice(0, 80) };`),
  C('video-compress', `
    await T.sample(); T.setOpts({ size: '0', quality: 'balanced', sound: 'mute' });
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && /h264|avc/i.test(info.video_codec) && !info.audio_codec, info: info.video_codec + '/' + (info.audio_codec || 'no audio') };`, 'video-compress (sound removed)'),
  C('video-strip', `
    await T.sample();
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video-clean.mp4' && Math.abs(Number(info.duration) - 3) < 0.3, info: o.name + ' ' + info.duration + ' s' };`),
  C('video-to-gif', `
    await T.sample(); T.setOpts({ start: '1', duration: '1' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob); const im = await T.image(o.blob);
    return { ok: r.kind === 'ok' && o.name === 'sample-video.gif' && T.ascii(u, 0, 6) === 'GIF89a' && im.w === 320 && im.h === 240 && !!T.root().querySelector('.xw-prev img'), info: o.name + ' ' + im.w + '×' + im.h + ' ' + u.length + ' B' };`),
  C('video-thumbnail', `
    await T.sample(); T.setOpts({ time: '1.5', img: 'jpeg' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob); const im = await T.image(o.blob);
    return { ok: r.kind === 'ok' && /\\.jpe?g$/.test(o.name) && u[0] === 0xff && u[1] === 0xd8 && im.w === 320 && im.h === 240, info: o.name + ' ' + im.w + '×' + im.h };`),
  C('video-frames', `
    await T.sample(); T.setOpts({ times: '', step: '25', img: 'png' });
    const r = await T.run(); const names = T.results(); const o = await T.result(1); const im = await T.image(o.blob);
    return { ok: r.kind === 'ok' && names.length === 3 && names.every((n) => /\\.png$/.test(n)) && im.w === 320, info: names.join(', ') };`),
  C('gif-to-video', `
    const s = await T.sample();
    const r = await T.run(); const o = await T.result(); const info = await T.videoInfo(o.blob);
    return { ok: r.kind === 'ok' && s[0] === 'sample-bounce.gif' && o.name === 'sample-bounce.mp4' && /av1/i.test(info.video_codec) && Number(info.width) === 160, info: o.name + ' ' + info.video_codec + ' ' + info.width + '×' + info.height + ' ' + info.duration + ' s' };`),
  // ---------------- audio (sample: the shell's 2 s 22.05 kHz WAV)
  C('audio-convert', `
    await T.sample(); T.setOpts({ to: 'mp3', mp3_bitrate: '128' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    T.keep.mp3 = new File([o.blob], 'tone.mp3', { type: 'audio/mpeg' });
    return { ok: r.kind === 'ok' && o.name === 'sample-tone.mp3' && Math.abs(a.secs - 2) < 0.15 && a.peak > 0.3 && !!T.root().querySelector('.xw-prev audio'), info: o.name + ' ' + a.secs.toFixed(2) + ' s, ' + r.text };`, 'audio-convert (WAV to MP3)'),
  C('audio-convert', `
    await T.sample(); T.setOpts({ to: 'flac' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && T.ascii(u, 0, 4) === 'fLaC' && Math.abs(a.secs - 2) < 0.01, info: o.name + ' ' + a.secs.toFixed(3) + ' s' };`, 'audio-convert (WAV to FLAC)'),
  C('audio-trim', `
    await T.sample(); T.setOpts({ start: '0.5', end: '1.5', out: 'wav' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && Math.abs(a.secs - 1) < 0.01 && !!T.root().querySelector('.xw-media audio'), info: o.name + ' ' + a.secs.toFixed(3) + ' s' };`),
  C('audio-trim', `
    await T.sample();
    const strip = await T.waitFor(() => T.root().querySelector('.xw-rng:not([hidden])[data-pic=wave]'), 15000);
    const hA = strip.querySelector('.xw-rng__h--a'), hB = strip.querySelector('.xw-rng__h--b');
    const key = (h, k, shift) => h.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: !!shift, bubbles: true }));
    const whole = /whole file/.test(strip.textContent);
    key(hB, 'ArrowLeft', true); key(hA, 'ArrowRight'); key(hA, 'ArrowRight'); key(hA, 'ArrowRight');
    const f = (n) => T.root().querySelector('[name="' + n + '"]').value;
    const keys = f('start') === '0.3' && f('end') === '1' && hB.getAttribute('aria-valuenow') === '1';
    T.setOpts({ start: '0.25' }); await T.sleep(30);
    const typed = hA.getAttribute('aria-valuenow') === '0.3' && /0:00\.3 → 0:01\.0 · keeps 0\.8 s of 2\.0 s/.test(strip.textContent);
    // drag the selected part to the right: both ends move, the length stays
    const tr = strip.querySelector('.xw-rng__track'); tr.setPointerCapture = () => {};
    const R = tr.getBoundingClientRect(); const sel = strip.querySelector('.xw-rng__sel'); const S = sel.getBoundingClientRect();
    const pe = (type, x) => sel.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: R.y + 20, pointerId: 3, button: 0, isPrimary: true }));
    pe('pointerdown', S.x + S.width / 2); pe('pointermove', S.x + S.width / 2 + R.width / 4); pe('pointerup', S.x + S.width / 2 + R.width / 4);
    const dragged = Math.abs(Number(f('start')) - 0.75) < 0.11 && Math.abs(Number(f('end')) - 1.5) < 0.11;
    T.setOpts({ out: 'wav' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: whole && keys && typed && dragged && r.kind === 'ok' && o.name === 'sample-tone-trimmed.wav' && Math.abs(a.secs - (Number(f('end')) - Number(f('start')))) < 0.02,
      info: [whole, keys, typed, dragged, f('start'), f('end'), o.name, a.secs.toFixed(3)].join(' ') };`, 'audio-trim (waveform handles: keys, typing, drag, result)'),
  C('video-trim', `
    await T.sample();
    const strip = await T.waitFor(() => T.root().querySelector('.xw-rng:not([hidden])[data-pic=frames]'), 20000);
    const hA = strip.querySelector('.xw-rng__h--a');
    const pic = strip.querySelector('canvas'); const px = pic.getContext('2d').getImageData(Math.round(pic.width / 2), Math.round(pic.height / 2), 1, 1).data;
    const startsAt = hA.getAttribute('aria-valuenow') === '1';
    hA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const f = T.root().querySelector('[name="start"]').value;
    return { ok: startsAt && px[3] === 255 && f === '0', info: 'sample range starts at ' + hA.getAttribute('aria-valuenow') + ', frame pixel ' + [...px].join(',') + ', start after Home ' + f };`, 'video-trim (frame strip and handles)'),
  C('video-to-gif', `
    await T.sample();
    const strip = await T.waitFor(() => T.root().querySelector('.xw-rng:not([hidden])'), 20000);
    const hA = strip.querySelector('.xw-rng__h--a'), hB = strip.querySelector('.xw-rng__h--b');
    hB.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    hA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    const f = (n) => T.root().querySelector('[name="' + n + '"]').value;
    return { ok: f('start') === '1' && f('duration') === '1', info: 'start ' + f('start') + ', length ' + f('duration') };`, 'video-to-gif (handles set start and length)'),
  C('video-thumbnail', `
    await T.sample();
    const strip = await T.waitFor(() => T.root().querySelector('.xw-rng--pt:not([hidden])[data-pic=frames]'), 20000);
    const h = strip.querySelector('.xw-rng__h--a'), f = () => T.root().querySelector('[name="time"]').value;
    const one = !strip.querySelector('.xw-rng__h--b:not([hidden])') && !strip.querySelector('.xw-rng__shade:not([hidden])') && /^Frame at /.test(strip.querySelector('.xw-rng__read').textContent);
    const tr = strip.querySelector('.xw-rng__track'); tr.setPointerCapture = () => {};
    const R = tr.getBoundingClientRect();
    const pe = (type, x) => tr.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: R.y + 20, pointerId: 4, button: 0, isPrimary: true }));
    pe('pointerdown', R.x + R.width / 2); pe('pointerup', R.x + R.width / 2);
    const clicked = Math.abs(Number(f()) - 1.5) < 0.11;
    h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    const keyed = Math.abs(Number(f()) - 2.5) < 0.11;
    T.setOpts({ time: '0.5', img: 'png' });
    const typed = h.getAttribute('aria-valuenow') === '0.5';
    const r = await T.run(); const o = await T.result(); const im = await T.image(o.blob);
    return { ok: one && clicked && keyed && typed && r.kind === 'ok' && /\\.png$/.test(o.name) && im.w === 320, info: [one, clicked, keyed, typed, f(), o.name].join(' ') };`, 'video-thumbnail (frame strip picks the frame: click, keys, typing)'),
  C('audio-trim', `
    await T.sample(); T.setOpts({ start: 'abc' });
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-SITE-TIME/.test(r.text), info: r.text };`, 'audio-trim (bad time refused)'),
  C('audio-fade', `
    await T.sample(); T.setOpts({ fade_in: '1', fade_out: '0', out: 'wav' });
    const r = await T.run(); const o = await T.result();
    const ac = new OfflineAudioContext(1, 1, 44100); const buf = await ac.decodeAudioData(await o.blob.arrayBuffer()); const d = buf.getChannelData(0);
    const rms = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += d[i] * d[i]; return Math.sqrt(s / (b - a)); };
    const early = rms(Math.round(0.15 * buf.sampleRate), Math.round(0.25 * buf.sampleRate)), late = rms(Math.round(1.4 * buf.sampleRate), Math.round(1.5 * buf.sampleRate));
    return { ok: r.kind === 'ok' && early < late * 0.5, info: 'rms 0.2 s ' + early.toFixed(3) + ' vs 1.45 s ' + late.toFixed(3) };`),
  C('audio-volume', `
    await T.sample(); T.setOpts({ db: '-6', out: 'wav' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && a.peak > 0.2 && a.peak < 0.3, info: 'peak ' + a.peak.toFixed(3) + ' (input about 0.5)' };`),
  C('audio-normalize', `
    await T.sample(); T.setOpts({ target: '-23', out: 'wav' });
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && a.peak > 0.02 && a.peak < 0.5, info: o.name + ' peak ' + a.peak.toFixed(3) };`),
  C('audio-silence', `
    const rate = 22050, n = rate * 3, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let i = rate; i < rate * 2; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 12000), true);
    T.setFiles([new File([buf], 'gaps.wav', { type: 'audio/wav' })]);
    const r = await T.run(); const o = await T.result(); const a = await T.audio(o.blob);
    return { ok: r.kind === 'ok' && Math.abs(a.secs - 1) < 0.1, info: '3 s with 1 s of tone → ' + a.secs.toFixed(3) + ' s' };`),
  C('audio-resample', `
    await T.sample(); T.setOpts({ rate: '16000', channels: 'stereo', out: 'wav' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob); const dv = new DataView(u.buffer);
    return { ok: r.kind === 'ok' && dv.getUint32(24, true) === 16000 && dv.getUint16(22, true) === 2, info: dv.getUint32(24, true) + ' Hz, ' + dv.getUint16(22, true) + ' ch' };`),
  C('audio-tags', `
    T.setFiles([T.keep.mp3]); T.setOpts({ title: 'Oxibench tune ♪', artist: 'Test', year: '2026' });
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    T.keep.tagged = new File([u], 'tagged.mp3', { type: 'audio/mpeg' });
    const r2 = await T.engine({ pipeline: { steps: [{ tool: 'audio.tags' }] } }, [T.keep.tagged], 'audio');
    const tags = JSON.stringify(r2.inspect[0] && r2.inspect[0].result);
    return { ok: r.kind === 'ok' && /Oxibench tune ♪/.test(tags) && /2026/.test(tags), info: tags.slice(0, 120) };`),
  C('audio-tags', `
    T.setFiles([T.keep.mp3]); T.setOpts({ year: '26' });
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-SITE-TAG/.test(r.text), info: r.text };`, 'audio-tags (bad year)'),
  C('audio-tags', `
    T.setFiles([T.keep.tagged]);
    const f = (k) => T.root().querySelector('[name="' + k + '"]').value;
    const read = await T.waitFor(() => /tags? read from the file/.test(T.root().querySelector('.xw-prefill')?.textContent || ''), 30000);
    const shown = f('title') === 'Oxibench tune ♪' && f('artist') === 'Test' && f('year') === '2026';
    const same = await T.run();
    const unchanged = same.kind === 'err' && /Nothing changed/.test(same.text);
    T.setOpts({ artist: '', album: 'A1' });
    const r = await T.run(); const o = await T.result();
    const r2 = await T.engine({ pipeline: { steps: [{ tool: 'audio.tags' }] } }, [new File([await T.bytes(o.blob)], 'x.mp3', { type: 'audio/mpeg' })], 'audio');
    const t = (r2.inspect[0] && r2.inspect[0].result) || {};
    return { ok: !!read && shown && unchanged && r.kind === 'ok' && t.title === 'Oxibench tune ♪' && !t.artist && t.album === 'A1' && t.year === '2026', info: [!!read, shown, unchanged, JSON.stringify(t).slice(0, 140)].join(' ') };`, 'audio-tags (reads the current tags; clearing a field removes it)'),
  C('audio-strip', `
    T.setFiles([T.keep.tagged]);
    const r = await T.run(); const o = await T.result(); const u = await T.bytes(o.blob);
    return { ok: r.kind === 'ok' && T.ascii(u, 0, 3) !== 'ID3' && !new TextDecoder().decode(u).includes('Oxibench tune'), info: o.name + ' ' + u.length + ' B' };`),
  C('audio-info', `
    await T.sample();
    const r = await T.run(); const kv = T.root().querySelector('.sx-kv')?.textContent || '';
    return { ok: r.kind === 'ok' && /LUFS/.test(kv) && /dBTP/.test(kv) && /22050 Hz/.test(kv), info: kv.replace(/\\s+/g, ' ').slice(0, 140) };`),
  C('audio-waveform', `
    await T.sample(); T.setOpts({ size: '800x200', color: '#ff0000', transparent: true });
    const r = await T.run(); const o = await T.result(); const im = await T.image(o.blob);
    const bm = await createImageBitmap(o.blob); const c = new OffscreenCanvas(im.w, im.h); const g = c.getContext('2d'); g.drawImage(bm, 0, 0);
    const corner = g.getImageData(0, 0, 1, 1).data[3]; const mid = g.getImageData(400, 100, 1, 1).data;
    return { ok: r.kind === 'ok' && im.w === 800 && im.h === 200 && corner === 0 && mid[0] > 200 && mid[1] < 60, info: im.w + '×' + im.h + ', corner alpha ' + corner + ', centre ' + [...mid].join(',') };`),
  // ---------------- local ML (models are added by the user; this machine may not have them)
  C('ai-transcribe', `
    return { ok: (await (async () => { for (let i = 0; i < 100; i++) { if (/Not installed|Installed/.test(T.root().textContent)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()) && /Download model|Replace file/.test(T.root().textContent), info: 'models panel shown; action ' + (T.act().disabled ? 'waits' : 'ready') };`),
  C('ai-stems', `
    for (let i = 0; i < 100 && !/Not installed|Installed/.test(T.root().textContent); i++) await new Promise((r) => setTimeout(r, 100));
    const m = T.root().textContent;
    return { ok: /Not installed|Installed/.test(m) && /basic-quality/.test(m), info: 'models panel shown; action ' + (T.act().disabled ? 'waits' : 'ready') };`),
  C('ai-upscale', `
    const s = await T.sample();
    return { ok: s[0] === 'sample-text.png' && (await (async () => { for (let i = 0; i < 100; i++) { if (/Not installed|Installed/.test(T.root().textContent)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()), info: 'sample ' + s[0] };`),
  C('apple-lift', `
    for (let i = 0; i < 100 && !/Not installed|Installed/.test(T.root().textContent); i++) await new Promise((r) => setTimeout(r, 100));
    const m = T.root().textContent;
    return { ok: /Not installed|Installed/.test(m) && (/Installed/.test(m) && !/Not installed/.test(m) || T.act().disabled), info: 'models panel shown; action ' + (T.act().disabled ? 'waits for the model' : 'ready') };`),
  C('apple-ocr-doc', `
    const s = await T.sample();
    return { ok: s[0] === 'sample-text.png' && (await (async () => { for (let i = 0; i < 100; i++) { if (/Not installed|Installed/.test(T.root().textContent)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()), info: 'sample ' + s[0] + '; action ' + (T.act().disabled ? 'waits for the model' : 'ready') };`),
  C('apple-ocr-pdf', `
    const s = await T.sample();
    return { ok: /\\.pdf$/.test(s[0]) && (await (async () => { for (let i = 0; i < 100; i++) { if (/Not installed|Installed/.test(T.root().textContent)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()), info: 'sample ' + s[0] };`),
];

/* ------------------------------------------------------------ edge cases */
const EDGE = [
  ['wrong file type', 'pdf-compress', `
    T.setFiles([new File(['hello'], 'notes.txt', { type: 'text/plain' })]);
    await T.sleep(50); const s = T.status();
    return { ok: s.kind === 'warn' && /E-SITE-TYPE/.test(s.text) && /PDF/.test(s.text) && T.act().disabled, info: s.text };`],
  ['empty file', 'pdf-compress', `
    T.setFiles([new File([], 'empty.pdf', { type: 'application/pdf' })]);
    await T.sleep(50); const s = T.status();
    return { ok: s.kind === 'warn' && /E-SITE-EMPTY/.test(s.text) && T.act().disabled, info: s.text };`],
  ['corrupt input gives one sentence and a code', 'pdf-compress', `
    T.setFiles([new File(['%PDF-1.7 this is not really a pdf'], 'broken.pdf', { type: 'application/pdf' })]);
    const r = await T.run();
    return { ok: r.kind === 'err' && /E-PDF-/.test(r.text) && r.text.length < 400 && !/\\n\\s+at /.test(r.text), info: r.text };`],
  ['several files: one result each, Download all', 'pdf-compress', `
    await T.sample(); T.setFiles([new File([await T.keep.pdf.arrayBuffer()], 'second.pdf', { type: 'application/pdf' })]);
    const r = await T.run(); const names = T.results(); const z = await T.zipAll(); const zn = T.zipNames(await T.bytes(z.blob));
    return { ok: r.kind === 'ok' && names.length === 2 && zn.length === 2 && /Working on .* \\(2 of 2\\)/.test(r.seen.join('|')), info: names.join(', ') + ' → ' + z.name + '; ' + r.seen.filter((x) => /of 2/.test(x)).slice(0, 2).join(' | ') };`],
  ['partial failure: good results kept, failure named', 'pdf-compress', `
    T.setFiles([T.keep.pdf, new File(['%PDF-1.7 junk'], 'junk.pdf', { type: 'application/pdf' })]);
    const r = await T.run();
    return { ok: r.kind === 'warn' && /1 of 2 files failed/.test(r.text) && /junk\\.pdf/.test(r.text) && T.results().length === 1, info: r.text };`],
  ['remove a file', 'pdf-compress', `
    T.setFiles([T.keep.pdf]); const b = T.root().querySelector('.xw-files li button'); b.click(); await T.sleep(30);
    return { ok: !T.root().querySelector('.xw-files li') && T.act().disabled, info: 'list empty, action disabled' };`],
  ['cancel mid-run, then run again', 'md-to-pdf', `
    T.setFiles([new File(['# Big\\n\\n' + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.\\n\\n'.repeat(60000)], 'big.md')]);
    await T.waitFor(() => !T.act().disabled, 20000);
    T.act().click();
    const cancel = await T.waitFor(() => [...T.root().querySelectorAll('button')].find((b) => b.textContent === 'Cancel' && b.offsetParent), 20000);
    await T.waitFor(() => /Working|of \\d/.test(T.status().text), 60000);
    cancel.click();
    await T.waitFor(() => !T.act().classList.contains('is-busy'), 60000);
    const s1 = T.status();
    const first = s1.kind === 'warn' && /Cancelled/.test(s1.text) && !T.results().length;
    T.root().querySelector('.xw-files li button').click();
    T.setFiles([new File(['# Small\\n\\nAgain.'], 'small.md')]);
    const r = await T.run();
    return { ok: first && r.kind === 'ok' && T.results().length === 1, info: s1.text + ' / then ' + r.text };`],
  ['opened with a file starts at once', null, `
    window.OXI_SHELL.openTool('pdf-strip', [T.keep.pdf]);
    await T.waitFor(() => T.root() && window.OXI_SHELL.current().tool?.id === 'pdf-strip' && T.results().length, 30000);
    return { ok: T.results()[0] === 'report-clean.pdf' && T.status().kind === 'ok', info: T.results().join(', ') + ' · ' + T.status().text };`],
  ['opened with a file that needs input waits', null, `
    window.OXI_SHELL.openTool('pdf-protect', [T.keep.pdf]);
    await T.waitFor(() => T.root() && window.OXI_SHELL.current().tool?.id === 'pdf-protect' && T.root().querySelector('.xw-files li'), 20000);
    await T.sleep(600);
    return { ok: !T.results().length && !T.act().disabled, info: 'file listed, nothing run yet' };`],
  ['options are remembered', 'pdf-compress', `
    T.setOpts({ max_dpi: '300' });
    await T.open('pdf-strip'); await T.open('pdf-compress');
    const v = T.root().querySelector('[name=max_dpi]').value;
    T.setOpts({ max_dpi: '150' });
    return { ok: v === '300', info: 'max_dpi after reopening: ' + v };`],
  ['format-dependent fields', 'audio-convert', `
    T.setOpts({ to: 'mp3' }); const a = !T.root().querySelector('[name=mp3_bitrate]').closest('label').hidden && T.root().querySelector('[name=opus_bitrate]').closest('label').hidden;
    T.setOpts({ to: 'opus' }); const b = T.root().querySelector('[name=mp3_bitrate]').closest('label').hidden && !T.root().querySelector('[name=opus_bitrate]').closest('label').hidden;
    T.setOpts({ to: 'mp3' });
    return { ok: a && b, info: 'MP3 bitrate shows for MP3 only, Opus bitrate for Opus only' };`],
  ['the action label follows the mode', 'age-encrypt', `
    const a = T.act().textContent; [...T.root().querySelectorAll('.sx-seg button')].find((b) => b.dataset.v === 'decrypt').click(); const b = T.act().textContent;
    return { ok: /Encrypt/.test(a) && /Decrypt/.test(b), info: a.trim() + ' → ' + b.trim() };`],
  ['⌘↵ runs the action', 'pdf-strip', `
    T.setFiles([T.keep.pdf]);
    await T.waitFor(() => !T.act().disabled, 20000);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: !/Mac/.test(navigator.platform), bubbles: true }));
    await T.waitFor(() => T.results().length, 30000);
    return { ok: T.results().length === 1, info: T.results().join(', ') };`],
];

/* ------------------------------------------------------------ run */
const b = await launch();
try {
  const p = await b.page({ width: 1440, height: 900, theme: 'light' });
  await p.go(`${base}?mode=simple#/`, 1500);
  await p.ev('localStorage.removeItem("oxi-prefs"); true');
  await p.ev(LIB);
  const ids = await p.ev(`[...Object.keys(window.OXI_WASM_BRIDGE.SPECS), ...window.OXI_TOOLS.filter((t) => t.kind.startsWith('ml:')).map((t) => t.id)]`);
  const catalog = await p.ev(`window.OXI_TOOLS.filter((t) => /^(wasm|ml):/.test(t.kind)).map((t) => t.id)`);
  ok('every wasm/ml catalog tool has a spec', catalog.every((id) => ids.includes(id)) && ids.every((id) => catalog.includes(id)), `${catalog.length} tools`);
  const covered = new Set(CASES.map((c) => c.id));
  ok('every tool has a case here', ids.every((id) => covered.has(id)), ids.filter((id) => !covered.has(id)).join(', ') || `${ids.length}/${ids.length}`);

  // "Try a sample" on every tool: a file the tool accepts is listed within 5 s, no warning.
  if (!only || only.has('samples')) {
    const r = await p.ev(`(async () => {
      const T = window.__t, B = window.OXI_WASM_BRIDGE, out = [];
      for (const id of ${JSON.stringify(ids)}) {
        await T.open(id);
        const spec = B.SPECS[id] || B.ML_SPECS[window.OXI_TOOLS.find((t) => t.id === id).kind.split(':')[1]];
        const exts = String(spec.accept || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.startsWith('.'));
        const btn = T.root().querySelector('.sx-file__sample');
        if (!btn) { out.push(id + ': no button'); continue; }
        const t0 = performance.now(); btn.click();
        try { await T.waitFor(() => T.root().querySelector('.xw-files li') || T.root().querySelector('.sx-status--warn, .sx-status--err'), 5000); } catch { out.push(id + ': nothing after 5 s'); continue; }
        const names = [...T.root().querySelectorAll('.xw-files li span:first-child')].map((s) => s.textContent);
        const bad = T.root().querySelector('.sx-status--warn, .sx-status--err');
        if (bad && !names.length) { out.push(id + ': ' + bad.textContent.trim()); continue; }
        const wrong = names.filter((n) => exts.length && !exts.some((e) => n.toLowerCase().endsWith(e)));
        if (!names.length || wrong.length) out.push(id + ': got ' + (names.join(', ') || 'nothing'));
        T.root().querySelectorAll('.xw-files li button').forEach((b) => b.click());
        if (performance.now() - t0 > 4000) out.push(id + ': slow ' + Math.round(performance.now() - t0) + ' ms');
      }
      return out;
    })()`);
    ok('Try a sample on every tool lists a file it takes within 5 s', r.length === 0, r.join('; ') || `${ids.length}/${ids.length}`);
  }

  for (const c of CASES) {
    if (only && !only.has(c.id)) continue;
    const errsBefore = p.errors.length;
    try {
      const r = await p.ev(`(async () => { const T = window.__t; await T.open(${JSON.stringify(c.id)}); const legacy = T.legacy(); const res = await (async () => { ${c.body} })(); return Object.assign(res, { legacy }); })()`);
      const errs = p.errors.slice(errsBefore);
      ok(c.label, r.ok && r.legacy === 0 && errs.length === 0, `${r.info}${r.legacy ? `; ${r.legacy} legacy panels` : ''}${errs.length ? `; console: ${errs.join(' | ')}` : ''}`);
      if (shots) await p.shot(path.join(shots, `${c.label.replace(/[^\w-]+/g, '_')}.png`));
    } catch (e) {
      ok(c.label, false, e.message.split('\n')[0]);
    }
  }
  if (!only) {
    for (const [name, id, body] of EDGE) {
      const errsBefore = p.errors.length;
      try {
        const r = await p.ev(`(async () => { const T = window.__t; ${id ? `await T.open(${JSON.stringify(id)});` : ''} return await (async () => { ${body} })(); })()`);
        const errs = p.errors.slice(errsBefore).filter((e) => !/E-CANCELLED|cancelled/i.test(e));
        ok(`edge: ${name}`, r.ok && errs.length === 0, `${r.info}${errs.length ? `; console: ${errs.join(' | ')}` : ''}`);
      } catch (e) {
        ok(`edge: ${name}`, false, e.message.split('\n')[0]);
      }
    }
  }

  // Layout: rail at 1440, stacked with the bottom bar at 390, no overflow, both themes.
  const layout = await p.ev(`(async () => { const T = window.__t; await T.open('audio-convert'); await T.waitFor(() => document.querySelector('.sx-wb.is-rail'), 4000).catch(() => null); return {
    rail: !!document.querySelector('.sx-wb.is-rail'), optsInRail: !!document.querySelector('.sx-wb__rail .sx-sec--opts [name=to]'),
    actInRail: !!document.querySelector('.sx-wb__rail .sx-act--rail'), noteInRail: !!document.querySelector('.sx-wb__rail .xw-note') }; })()`);
  ok('1440: options, engine note and action in the rail', layout.rail && layout.optsInRail && layout.actInRail && layout.noteInRail, JSON.stringify(layout));
  await p.close?.();
  for (const theme of ['light', 'dark']) {
    const q = await b.page({ width: 390, height: 844, mobile: true, theme });
    await q.go(`${base}?mode=simple#/`, 1200);
    await q.ev(LIB);
    const wide = [];
    let small = [];
    for (const id of ids) {
      if (only && !only.has(id)) continue;
      await q.ev(`window.__t.open(${JSON.stringify(id)})`);
      await q.sleep(150);
      const o = await q.overflow();
      if (o.sw > o.vw || o.bad.length) wide.push(`${id} ${o.sw}px ${o.bad.slice(0, 2).join(' ')}`);
      const s = await q.ev(`[...document.querySelectorAll('#sx-tool .sx-actionbar:not([hidden]) .sx-act--bar, #sx-tool .sx-file, #sx-tool .sx-wb__opts select, #sx-tool .sx-wb__opts input:not([type=checkbox]):not([type=range]):not([type=color])')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 36).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().height))`);
      if (s.length) small = small.concat(`${id}: ${s.slice(0, 2).join(', ')}`);
    }
    // With results showing, too.
    const shown = await q.ev(`(async () => { const T = window.__t; await T.open('video-info'); await T.sample(); await T.run(); await T.sleep(100); return document.documentElement.scrollWidth; })()`);
    const shown2 = await q.ev(`(async () => { const T = window.__t; await T.open('7z-extract'); await T.sample(); await T.run(); await T.sleep(100); return document.documentElement.scrollWidth; })()`);
    const bar = await q.ev(`!!document.querySelector('.sx-actionbar:not([hidden]) .sx-act--bar') && !document.querySelector('.sx-wb.is-rail')`);
    ok(`390 ${theme}: no horizontal overflow on ${only ? only.size : ids.length} tool pages`, wide.length === 0 && shown <= 390 && shown2 <= 390, wide.join('; ') || `with video info ${shown}px, with 3 results ${shown2}px`);
    ok(`390 ${theme}: stacked, primary action in the bottom bar`, bar);
    ok(`390 ${theme}: action, drop zone and fields at least 36 px tall`, small.length === 0, small.slice(0, 4).join('; '));
    ok(`390 ${theme}: no console errors`, q.errors.length === 0, q.errors.slice(0, 3).join(' | '));
    if (shots) await q.shot(path.join(shots, `390-${theme}.png`));
  }
  ok('1440: no console errors overall', p.errors.filter((e) => !/E-CANCELLED|cancelled/i.test(e)).length === 0, p.errors.slice(0, 3).join(' | '));
} finally {
  b.close();
  if (server) server.kill();
}
console.log(`\n${passes}/${passes + fails} passed`);
process.exit(fails ? 1 : 0);
