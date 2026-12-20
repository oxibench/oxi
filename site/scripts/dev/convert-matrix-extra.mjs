#!/usr/bin/env node
// Engine-level conversion checks the main matrix cannot make through the site's format table:
//   - legacy inputs common converters take: Excel 97-2003 (written by LibreOffice, an independent BIFF8 writer),
//     Photoshop, TGA (ffmpeg's run-length encoded output) and Netpbm, each decoded in the family module that
//     should hold it (not `all`), with the content checked: sheet rows, the quadrant picture's colours;
//   - the manifest maps their extensions and lists their routes in those modules;
//   - Word 97-2003 (LibreOffice) converts to DOCX, ODT, text, Markdown and PDF with its text, table, title and
//     author; PowerPoint 97-2003 is recognised;
//   - damaged copies of each new input are refused with a stable code, never a crash;
//   - JPEG -> PDF keeps the photo as it is: no re-encoding (the PDF is about the JPEG's size and holds DCTDecode),
//     and it runs in a family module.
//
//   node site/scripts/dev/convert-matrix-extra.mjs            # serves site/ on PORT (default 8312) unless BASE is set
// Exit 1 on any failure. Fixtures: convert-matrix-fixtures.mjs (ffmpeg and LibreOffice for some; missing tools fail).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';
import { makeFixtures, TOKENS } from './convert-matrix-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8312);
const t0 = Date.now();
// Not `oxi-*`: other suites sweep those temp folders.
const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-cmx-fx-'));
process.once('exit', () => { try { fs.rmSync(fx, { recursive: true, force: true }); } catch { /* busy */ } });
const { skipped } = makeFixtures(fx);

// Word and PowerPoint 97-2003 from LibreOffice, for detection only.
const soffice = ['/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].find((p) => fs.existsSync(p));
if (soffice) {
  const profile = fs.mkdtempSync(path.join(fx, 'lo-'));
  for (const [src, to] of [['report.docx', 'doc'], ['deck.pptx', 'ppt']]) {
    spawnSync(soffice, [`-env:UserInstallation=file://${profile}`, '--headless', '--convert-to', to, src], { cwd: fx, timeout: 180000 });
  }
  fs.rmSync(profile, { recursive: true, force: true });
}

let server = null;
let base = process.env.BASE;
if (!base) {
  server = spawn(process.execPath, [path.join(here, '..', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
  base = `http://localhost:${PORT}/`;
}
const browser = await launch();
const stop = () => { browser.close(); try { if (server) server.kill(); } catch { /* gone */ } };
process.once('SIGINT', () => { stop(); process.exit(130); });

const results = [];
const report = (ok, what) => { results.push({ ok, what }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const J = JSON.stringify;
const FX = new Map(fs.readdirSync(fx).filter((f) => fs.statSync(path.join(fx, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(fx, f))]));
fs.rmSync(fx, { recursive: true, force: true });
const b64 = (n) => FX.get(n).toString('base64');
const has = (n) => FX.has(n);

const PAGE = `
window.__x = (() => {
  const files = new Map();
  const put = (name, b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); files.set(name, new File([u], name)); };
  const client = async () => (await OXI_WASM_BRIDGE.getClient()).client;
  /** Run a job in a module: { ok, outputs: [{name, size, b64, text}] } or { ok: false, code, message }. */
  async function run(job, name, module, file) {
    const f = file || files.get(name);
    const c = await client();
    try {
      const h = c.run(job, [{ name: f.name, data: await f.arrayBuffer() }], { module });
      const r = await Promise.race([h.result, new Promise((_, rej) => setTimeout(() => { h.cancel(); rej(Object.assign(new Error('did not finish in 60 s'), { code: 'HANG' })); }, 60000))]);
      const got = (r.outputs || []).filter((o) => o.data && o.data.byteLength);
      if (!got.length) {
        const x = ((r.summary && r.summary.failures) || [])[0] || {};
        return { ok: false, code: x.code || 'E-NONE', message: x.message || 'no output' };
      }
      return { ok: true, outputs: await Promise.all(got.map(async (o) => {
        const u = new Uint8Array(o.data);
        let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
        return { name: o.name, size: u.length, b64: btoa(s), text: u.length < 20000 ? new TextDecoder().decode(u) : '' };
      })) };
    } catch (e) { return { ok: false, code: e.code, message: e.message }; }
  }
  /** The four quadrant colours of an image the browser decodes. */
  async function quads(b64) {
    const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([u]));
    const cv = new OffscreenCanvas(bmp.width, bmp.height); const g = cv.getContext('2d'); g.drawImage(bmp, 0, 0);
    const at = (x, y) => [...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)];
    const w = bmp.width, h = bmp.height;
    return { w, h, quads: [at(w / 4, h / 4), at(3 * w / 4, h / 4), at(w / 4, 3 * h / 4), at(3 * w / 4, 3 * h / 4)] };
  }
  async function probe(name, module) {
    const f = files.get(name); const c = await client();
    try { return (await c.probe({ name: f.name, data: await f.arrayBuffer() }, module)).report; } catch (e) { return { error: e.code || e.message }; }
  }
  async function convert(name, to) {
    try {
      const r = await OXI_CONVERT.convert(files.get(name), to, {});
      const o = r.files[0];
      const u = new Uint8Array(await o.blob.arrayBuffer());
      return { ok: true, module: r.module, size: u.length, head: new TextDecoder('latin1').decode(u.subarray(0, Math.min(u.length, 4000))) };
    } catch (e) { return { ok: false, code: e.code, message: e.message }; }
  }
  const cut = (name) => { const f = files.get(name); return new File([f.slice(0, Math.max(1, Math.floor(f.size * 0.45)))], name); };
  return { put, run, quads, probe, convert, cut, files };
})();`;

const near = (a, b, tol = 24) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const ROWS_RE = TOKENS.rows.map(([n, q]) => new RegExp(`^${n}[,\\t]${q}(\\.0+)?$`, 'm'));
const plain = (m) => typeof m === 'string' && m.length >= 12 && m.length <= 400 && !/panicked|unreachable|RuntimeError|wasm-function|undefined/.test(m);

try {
  const p = await browser.page({ width: 1280, height: 900 });
  await p.go(`${base.replace(/\/$/, '')}/?mode=simple`, 1200);
  for (let i = 0; i < 200 && !(await p.ev('!!window.OXI_CONVERT && !!window.OXI_WASM_BRIDGE').catch(() => false)); i++) await p.sleep(100);
  await p.ev(PAGE);
  for (const n of ['book.xls', 'photo.psd', 'photo.tga', 'photo.ppm', 'photo.jpg', 'report.doc', 'deck.ppt']) if (has(n)) await p.ev(`__x.put(${J(n)}, ${J(b64(n))})`);

  /* ---------------- manifest */
  const m = await p.ev('OXI_WASM_BRIDGE.loadManifest()');
  const mod = (name) => m.modules.find((x) => x.name === name) || {};
  const ext = { xls: 'xls', psd: 'psd', tga: 'tga', pnm: 'ppm', doc: 'doc', ppt: 'ppt' };
  for (const [f, e] of Object.entries(ext)) report((m.formats[f] || []).includes(e), `manifest maps .${e} to ${f}`);
  const routes = (name, from) => ((mod(name).routes || {})[from] || []).map((t) => t.replace(/^~/, ''));
  report(['xlsx', 'csv', 'ods'].every((t) => routes('sheet', 'xls').includes(t)), `sheet module routes xls → ${routes('sheet', 'xls').join(', ') || 'nothing'}`);
  for (const f of ['psd', 'tga', 'pnm']) report(['png', 'jpeg', 'webp'].every((t) => routes('image', f).includes(t)), `image module routes ${f} → ${routes('image', f).slice(0, 8).join(', ') || 'nothing'}`);
  for (const f of ['psd', 'tga', 'pnm']) report(routes('pdf-render', f).includes('pdf'), `pdf-render module routes ${f} → pdf`);

  /* ---------------- Excel 97-2003 */
  if (has('book.xls')) {
    const pr = await p.ev(`__x.probe('book.xls', 'sheet')`);
    report(pr && pr.format === 'xls', `probe: LibreOffice's book.xls is xls (${pr && (pr.format || pr.error)})`);
    for (const to of ['csv', 'xlsx', 'ods', 'json']) {
      const r = await p.ev(`__x.run({ format: ${J(to)} }, 'book.xls', 'sheet')`);
      if (!r.ok) { report(false, `xls → ${to} in sheet: ${r.code} ${r.message}`); continue; }
      const o = r.outputs[0];
      if (to === 'csv') report(ROWS_RE.every((re) => re.test(o.text.replace(/\r/g, ''))), `xls → csv keeps every row: ${J(o.text.slice(0, 60))}`);
      else if (to === 'json') report(TOKENS.rows.every(([n, q]) => new RegExp(`"${n}"[\\s\\S]{0,40}?${q}`).test(o.text)), `xls → json keeps every row (${o.size} B)`);
      else {
        // Back to CSV from the converted file: the rows survived.
        const back = await p.ev(`__x.run({ format: 'csv' }, null, 'sheet', new File([Uint8Array.from(atob(${J(o.b64)}), (c) => c.charCodeAt(0))], 'book.${to}'))`);
        report(back.ok && ROWS_RE.every((re) => re.test(back.outputs[0].text.replace(/\r/g, ''))), `xls → ${to} → csv keeps every row`);
      }
    }
  } else report(false, 'book.xls not made (LibreOffice missing)');

  /* ---------------- Photoshop, TGA, Netpbm */
  for (const name of ['photo.psd', 'photo.tga', 'photo.ppm']) {
    if (!has(name)) { report(false, `${name} not made`); continue; }
    for (const [to, module] of [['png', 'image'], ['webp', 'image'], ['jpeg', 'image'], ['pdf', 'pdf-render']]) {
      const r = await p.ev(`__x.run({ format: ${J(to)} }, ${J(name)}, ${J(module)})`);
      if (!r.ok) { report(false, `${name} → ${to} in ${module}: ${r.code} ${r.message}`); continue; }
      const o = r.outputs[0];
      if (to === 'pdf') {
        // Back to PNG through the PDF renderer, then the colours.
        const png = await p.ev(`__x.run({ format: 'png' }, null, 'pdf-render', new File([Uint8Array.from(atob(${J(o.b64)}), (c) => c.charCodeAt(0))], 'x.pdf'))`);
        const q = png.ok ? await p.ev(`__x.quads(${J(png.outputs[0].b64)})`) : null;
        report(!!q && q.quads.every((c, i) => near(c, TOKENS.quads[i], 40)), `${name} → pdf → png keeps the picture (${q ? J(q.quads) : png.code})`);
        continue;
      }
      const q = await p.ev(`__x.quads(${J(o.b64)})`);
      const tol = to === 'png' ? 0 : 24;
      report(q.w === TOKENS.w && q.h === TOKENS.h && q.quads.every((c, i) => near(c, TOKENS.quads[i], tol)), `${name} → ${to}: ${q.w}x${q.h} ${J(q.quads)}`);
    }
    // A damaged copy is refused with a code in plain words.
    const r = await p.ev(`__x.run({ format: 'png' }, null, 'image', __x.cut(${J(name)}))`);
    report(!r.ok && /^E-[A-Z0-9-]+$/.test(r.code || '') && plain(r.message), `truncated ${name} refused: ${r.code} ${r.message}`);
  }
  if (has('book.xls')) {
    const r = await p.ev(`__x.run({ format: 'csv' }, null, 'sheet', __x.cut('book.xls'))`);
    report(!r.ok && /^E-[A-Z0-9-]+$/.test(r.code || '') && plain(r.message), `truncated book.xls refused: ${r.code} ${r.message}`);
  }

  /* ---------------- Word 97-2003: read (text, table, title, author); PowerPoint 97-2003: recognised */
  for (const [name, fmt] of [['report.doc', 'doc'], ['deck.ppt', 'ppt']]) {
    if (!has(name)) { report(false, `${name} not made (LibreOffice missing)`); continue; }
    const pr = await p.ev(`__x.probe(${J(name)}, 'office')`);
    report(pr && pr.format === fmt, `probe: ${name} is ${fmt} (${pr && (pr.format || pr.error)})`);
    if (fmt === 'doc') report(pr && pr.office && pr.office.title === TOKENS.title && pr.office.author === TOKENS.author, `probe: report.doc title and author ${J(pr && pr.office && [pr.office.title, pr.office.author])}`);
  }
  report(['docx', 'odt', 'txt', 'html', 'markdown'].every((t) => routes('office', 'doc').includes(t)), `office module routes doc → ${routes('office', 'doc').join(', ') || 'nothing'}`);
  report(routes('office-pdf', 'doc').includes('pdf'), 'office-pdf module routes doc → pdf');
  if (has('report.doc')) {
    const words = ['Harbour', 'quokka', '4417'];
    const keeps = (t) => words.every((w) => t.includes(w)) && TOKENS.rows.every(([n, q]) => new RegExp(`${n}[\\s|,]*${q}`).test(t));
    for (const to of ['txt', 'markdown', 'docx', 'odt', 'pdf']) {
      const module = to === 'pdf' ? 'office-pdf' : 'office';
      const r = await p.ev(`__x.run({ format: ${J(to)} }, 'report.doc', ${J(module)})`);
      if (!r.ok) { report(false, `doc → ${to} in ${module}: ${r.code} ${r.message}`); continue; }
      const o = r.outputs[0];
      let t = o.text;
      if (to === 'docx' || to === 'odt') {
        const back = await p.ev(`__x.run({ format: 'txt' }, null, 'office', new File([Uint8Array.from(atob(${J(o.b64)}), (c) => c.charCodeAt(0))], 'x.${to}'))`);
        t = back.ok ? back.outputs[0].text : '';
      } else if (to === 'pdf') {
        const back = await p.ev(`__x.run({ pipeline: { steps: [{ tool: 'pdf.extract-text', opts: {} }] } }, null, 'pdf', new File([Uint8Array.from(atob(${J(o.b64)}), (c) => c.charCodeAt(0))], 'x.pdf'))`);
        t = back.ok ? back.outputs[0].text : '';
      }
      report(keeps(t), `doc → ${to} keeps the text and table rows${to === 'markdown' ? ` and title (${/title: "?${TOKENS.title}/.test(t)})` : ''}: ${J(t.replace(/\s+/g, ' ').slice(0, 70))}`);
    }
    const r = await p.ev(`__x.run({ format: 'txt' }, null, 'office', __x.cut('report.doc'))`);
    report(!r.ok && /^E-[A-Z0-9-]+$/.test(r.code || '') && plain(r.message), `truncated report.doc refused: ${r.code} ${r.message}`);
  }

  /* ---------------- JPEG → PDF keeps the photo as it is */
  if (has('photo.jpg')) {
    const jpg = FX.get('photo.jpg').length;
    const r = await p.ev(`__x.convert('photo.jpg', 'pdf')`);
    report(r.ok && r.module !== 'all', `jpeg → pdf runs in a family module (${r.module || r.code})`);
    report(r.ok && /\/DCTDecode/.test(r.head) && r.size < jpg * 1.2 + 4096, `jpeg → pdf embeds the JPEG unchanged: ${r.size} B PDF from a ${jpg} B photo`);
  }
  const errs = p.errors.filter((e) => !/favicon|E-CANCELLED/.test(e));
  report(errs.length === 0, `no page errors${errs.length ? `: ${errs.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  stop();
}
if (skipped.length) console.log(`\nFixtures not made: ${skipped.join(' | ')}`);
const bad = results.filter((r) => !r.ok);
console.log(`\nconvert-matrix-extra: ${results.length - bad.length}/${results.length} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(bad.length || skipped.length ? 1 : 0);
