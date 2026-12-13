// The font pack: modules are built with `external-fonts`, so the 2.3 MB pack
// is a separate file (dist/fonts/fonts-<hash>.pack, listed in manifest.json)
// that the worker fetches once, and only for a job that needs fonts.
//
// Needs `node scripts/build.mjs --modules core,pdf,office,office-pdf` and, for
// the byte-identity test, an office-pdf module with the fonts compiled in:
// `node scripts/build.mjs --embedded-fonts --out dist/embedded --modules office-pdf`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { createHandler } from '../../dist/js/worker-core.js';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
for (const m of ['core', 'pdf', 'office', 'office-pdf']) {
  if (!manifest.modules.some((x) => x.name === m)) throw new Error(`module ${m} is missing: run scripts/build.mjs`);
}
assert.ok(manifest.fonts, 'manifest.json lists the font pack');
const packPath = path.join(dist, manifest.fonts.file);
const pack = new Uint8Array(fs.readFileSync(packPath));
const enc = new TextEncoder();
const dec = new TextDecoder();
const DETERMINISTIC = JSON.stringify({ deterministic: true, limits: { timeout_ms: 60000 } });

const MARKDOWN = `# Quarterly report

Revenue grew in **every region**, led by *Northern* sales.

- Calibri body text, substituted by Carlito
- A second bullet with \`inline code\`

| Region | Q1 | Q2 |
| --- | --- | --- |
| North | 10 | 12 |
| South | 8 | 9 |
`;

/** A one-page PDF with no text, written by hand (xref offsets computed). */
function blankPdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>',
    '<< /Length 22 >>\nstream\n0 0 1 rg 20 20 50 50 re f\nendstream',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(out);
}

let harnesses = 0;

/**
 * A worker core in this process; counts reads per file, can swap the font
 * pack's bytes. Each harness imports its own copies of the module glue, as
 * each Web Worker would (one process shares one ES module map).
 */
function harness() {
  const tag = `h=${++harnesses}`;
  const reads = new Map();
  const state = { fontBytes: pack };
  const pending = new Map();
  const events = new Map();
  let nextId = 1;
  const handle = createHandler({
    post: (msg) => {
      if (msg.type === 'event') {
        events.get(msg.id)?.push(msg.event);
        return;
      }
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') p?.reject(msg.error);
      else p?.resolve(msg.result);
    },
    importModule: (url) => import(url + (url.includes('?') ? '&' : '?') + tag),
    readBytes: async (url) => {
      const rel = path.relative(dist, fileURLToPath(url));
      reads.set(rel, (reads.get(rel) ?? 0) + 1);
      if (rel === manifest.fonts.file) return state.fontBytes.slice();
      return new Uint8Array(fs.readFileSync(url));
    },
  });
  const send = (body) => {
    const id = nextId++;
    events.set(id, []);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      handle({ protocol_version: 1, id, ...body });
    }).then((result) => ({ ...result, events: events.get(id) }));
  };
  const fontReads = () => reads.get(manifest.fonts.file) ?? 0;
  const file = (name, bytes) => ({ name, data: bytes.slice().buffer });
  return { send, reads, fontReads, state, file };
}

/** The office module's DOCX for MARKDOWN (a run that needs no fonts). */
async function docxOf(h) {
  const r = await h.send({ type: 'run', job: { format: 'docx' }, files: [h.file('report.md', enc.encode(MARKDOWN))] });
  assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
  assert.equal(r.module, 'office');
  return new Uint8Array(r.outputs[0].data);
}

test('jobs that render nothing never fetch the font pack', async () => {
  const h = harness();
  await h.send({ type: 'init', base_url: pathToFileURL(dist + '/').href, config: { deterministic: true } });

  const y = await h.send({ type: 'run', job: { format: 'yaml' }, files: [h.file('a.json', enc.encode('{"a": 1}'))] });
  assert.equal(y.module, 'core');
  assert.equal(dec.decode(y.outputs[0].data).trim(), 'a: 1');

  const docx = await docxOf(h);
  assert.equal(String.fromCharCode(docx[0], docx[1]), 'PK');

  const rot = await h.send({
    type: 'run',
    job: { pipeline: 'pdf.rotate:angle=90' },
    files: [h.file('blank.pdf', blankPdf())],
  });
  assert.equal(rot.exit_code, 0, JSON.stringify(rot.summary));
  assert.equal(rot.module, 'pdf');
  assert.equal(dec.decode(new Uint8Array(rot.outputs[0].data).slice(0, 5)), '%PDF-');

  const probed = await h.send({ type: 'probe', file: h.file('blank.pdf', blankPdf()) });
  assert.equal(probed.report.format, 'pdf');

  assert.equal(h.fontReads(), 0, `font pack fetched: ${JSON.stringify([...h.reads])}`);
});

test('a render job fetches the font pack once, and the page never sees the missing fonts', async () => {
  const h = harness();
  await h.send({ type: 'init', base_url: pathToFileURL(dist + '/').href, config: { deterministic: true } });
  const docx = await docxOf(h);
  assert.equal(h.fontReads(), 0);

  const first = await h.send({ type: 'run', job: { format: 'pdf' }, files: [h.file('report.docx', docx)] });
  assert.equal(first.exit_code, 0, JSON.stringify(first.summary));
  assert.equal(first.module, 'office-pdf');
  const pdf = new Uint8Array(first.outputs[0].data);
  assert.equal(dec.decode(pdf.slice(0, 5)), '%PDF-');
  assert.ok(dec.decode(pdf).includes('Carlito'), 'the PDF embeds the bundled Carlito');
  assert.equal(h.fontReads(), 1);
  // One clean run as far as the page can tell: a single `started`, no errors.
  const names = first.events.map((e) => e.event);
  assert.equal(names.filter((n) => n === 'started').length, 1, names.join(','));
  assert.ok(!names.includes('error'), names.join(','));
  assert.ok(!JSON.stringify(first.events).includes('FONTS-MISSING'));

  // Again in the same module, then in another module: still one download.
  const again = await h.send({ type: 'run', job: { format: 'pdf' }, files: [h.file('report.docx', docx)] });
  assert.equal(again.exit_code, 0);
  assert.deepEqual(new Uint8Array(again.outputs[0].data), pdf, 'deterministic output');
  const marked = await h.send({
    type: 'run',
    job: { pipeline: 'pdf.watermark:text=DRAFT' },
    files: [h.file('blank.pdf', blankPdf())],
  });
  assert.equal(marked.exit_code, 0, JSON.stringify(marked.summary));
  assert.equal(marked.module, 'pdf');
  assert.equal(h.fontReads(), 1, 'the font pack is downloaded once per worker');
});

test('a corrupt or truncated font pack is an error, never a crash', async () => {
  const office = await import(pathToFileURL(path.join(dist, 'modules/oxi_office_pdf.js')).href + '?corrupt');
  office.initSync({ module: fs.readFileSync(path.join(dist, 'modules/oxi_office_pdf_bg.wasm')) });
  const engine = new office.Engine(DETERMINISTIC);
  assert.equal(office.fontsInstalled(), false);

  const h = harness();
  await h.send({ type: 'init', base_url: pathToFileURL(dist + '/').href });
  const docx = await docxOf(h);

  // Before any pack: the module says so instead of rendering without text.
  assert.throws(
    () => engine.run('{"format":"pdf"}', [{ name: 'report.docx', data: docx }], null, null),
    (e) => e.code === 'E-RENDER-FONTS-MISSING',
  );
  const flipped = pack.slice();
  for (let i = 1000; i < flipped.length; i += 997) flipped[i] ^= 0x5a;
  const bad = [
    new Uint8Array(0),
    pack.slice(0, 10),
    pack.slice(0, pack.length >> 1),
    pack.slice(0, pack.length - 1),
    flipped,
    zlib.brotliCompressSync(Buffer.from('not a font pack')),
  ];
  for (const bytes of bad) {
    assert.throws(
      () => office.installFonts(bytes),
      (e) => e.code === 'E-RENDER-FONTS-CORRUPT' && e.kind === 'corrupt',
      `pack of ${bytes.length} bytes`,
    );
    assert.equal(office.fontsInstalled(), false);
  }
  // The instance survived: it still runs, and takes a good pack afterwards.
  const ok = engine.run('{"format":"yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }], null, null);
  assert.equal(ok.exit_code, 0);
  office.installFonts(pack);
  assert.equal(office.fontsInstalled(), true);
  const pdf = engine.run('{"format":"pdf"}', [{ name: 'report.docx', data: docx }], null, null);
  assert.equal(pdf.exit_code, 0);
  engine.free();

  // Through the worker: a damaged download is reported, and the next run
  // downloads again once the file is good.
  h.state.fontBytes = flipped;
  await assert.rejects(
    h.send({ type: 'run', job: { format: 'pdf' }, files: [h.file('report.docx', docx)] }),
    (e) => e.code === 'E-RENDER-FONTS-CORRUPT',
  );
  h.state.fontBytes = pack.slice(0, 1000);
  await assert.rejects(
    h.send({ type: 'run', job: { format: 'pdf' }, files: [h.file('report.docx', docx)] }),
    (e) => e.code === 'E-RENDER-FONTS-CORRUPT',
  );
  h.state.fontBytes = pack;
  const good = await h.send({ type: 'run', job: { format: 'pdf' }, files: [h.file('report.docx', docx)] });
  assert.equal(good.exit_code, 0);
  assert.equal(h.fontReads(), 3);
});

test('docx to pdf is byte-identical to the build with fonts compiled in', async (t) => {
  const embeddedDir = path.join(dist, 'embedded', 'modules');
  if (!fs.existsSync(path.join(embeddedDir, 'oxi_office_pdf.js'))) {
    t.skip('dist/embedded is missing: node scripts/build.mjs --embedded-fonts --out dist/embedded --modules office-pdf');
    return;
  }
  const load = async (dir, tag) => {
    const glue = await import(pathToFileURL(path.join(dir, 'oxi_office_pdf.js')).href + `?${tag}`);
    glue.initSync({ module: fs.readFileSync(path.join(dir, 'oxi_office_pdf_bg.wasm')) });
    return glue;
  };
  const embedded = await load(embeddedDir, 'embedded');
  const external = await load(path.join(dist, 'modules'), 'external');
  assert.equal(embedded.fontsInstalled(), true, 'embedded build has its fonts');
  assert.equal(external.fontsInstalled(), false);
  external.installFonts(pack);

  const run = (glue, job, name, data) => {
    const e = new glue.Engine(DETERMINISTIC);
    try {
      const r = e.run(JSON.stringify(job), [{ name, data }], null, null);
      assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
      return r.outputs[0].data;
    } finally {
      e.free();
    }
  };
  const docx = run(external, { format: 'docx' }, 'report.md', enc.encode(MARKDOWN));
  assert.deepEqual(run(embedded, { format: 'docx' }, 'report.md', enc.encode(MARKDOWN)), docx);
  const a = run(embedded, { format: 'pdf' }, 'report.docx', docx);
  const b = run(external, { format: 'pdf' }, 'report.docx', docx);
  assert.ok(a.length > 1000);
  assert.ok(Buffer.from(a).equals(Buffer.from(b)), `PDFs differ: ${a.length} vs ${b.length} bytes`);
});
