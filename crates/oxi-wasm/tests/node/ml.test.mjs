// The ML tools in the browser build: models are never bundled; the page hands
// their bytes to the worker (`install-model`), which installs them into every
// instance of a module with ML tools, including instances created later.
//
// Needs `node scripts/build.mjs --modules ml` (and pdf-render for the
// selection check). The models are tiny generated ONNX files in
// tests/fixtures (see LICENSES.md there), not real weights.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { createHandler } from '../../dist/js/worker-core.js';
import { candidates, needsOf } from '../../dist/js/select.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../dist');
const fixtures = path.resolve(here, '../fixtures');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const ml = manifest.modules.find((m) => m.name === 'ml');
if (!ml) throw new Error('module ml is missing: run scripts/build.mjs --modules ml');
const enc = new TextEncoder();
const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(fixtures, name)));

/** An 8-bit RGB PNG of `w × h` whose pixel colour is `rgb(x, y)`. */
function png(w, h, rgb) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < h; y++) {
    rows.push(0);
    for (let x = 0; x < w; x++) rows.push(...rgb(x, y));
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(Buffer.from(rows))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}
/** Left half white, right half black: the mean matte keeps the left. */
const halfWhite = () => png(8, 4, (x) => (x < 4 ? [255, 255, 255] : [0, 0, 0]));
/** Two black blocks on white, 200 × 64: the fixture OCR models read "X X". */
const twoBlocks = () =>
  png(200, 64, (x, y) => (y >= 20 && y < 44 && ((x >= 20 && x < 60) || (x >= 100 && x < 140)) ? [0, 0, 0] : [255, 255, 255]));

/** A one-page 200 × 64 pt PDF with two black boxes and no text. */
function blocksPdf() {
  const content = '0 g 20 20 40 24 re f 100 20 40 24 re f';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 64] /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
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
 * A worker core in this process. `trap.next = true` makes the next engine run
 * throw a plain Error, as a Rust panic (a wasm trap) does: the worker then
 * drops the instance and loads a fresh one on next use.
 */
function harness() {
  const tag = `ml=${++harnesses}`;
  const pending = new Map();
  const imports = [];
  const trap = { next: false };
  let nextId = 1;
  const handle = createHandler({
    post: (msg) => {
      if (msg.type === 'event') return;
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') p?.reject(msg.error);
      else p?.resolve(msg.result);
    },
    importModule: async (url) => {
      imports.push(url);
      const glue = await import(url + (url.includes('?') ? '&' : '?') + tag);
      class Engine extends glue.Engine {
        run(...a) {
          if (trap.next) {
            trap.next = false;
            throw new Error('unreachable executed');
          }
          return super.run(...a);
        }
      }
      return { ...glue, default: glue.default, Engine };
    },
    readBytes: async (url) => new Uint8Array(fs.readFileSync(url)),
  });
  const send = (body, transfer) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      handle({ protocol_version: 1, id, ...body }, transfer);
    });
  };
  const file = (name, bytes) => ({ name, data: bytes.slice().buffer });
  const install = (p, bytes) => send({ type: 'install-model', path: p, data: bytes.slice().buffer });
  return { send, file, install, imports, trap };
}

async function started() {
  const h = harness();
  await h.send({ type: 'init', base_url: pathToFileURL(dist + '/').href, config: { deterministic: true } });
  return h;
}

const fail = (r) => r.summary.failures[0]?.code;

test('ml jobs choose the ml module; pdf.ocr needs ml.ocr, so not pdf-render', () => {
  const pick = (job, files) => candidates(manifest, needsOf(manifest, job, files))[0]?.name;
  assert.equal(pick({ pipeline: 'ml.remove-background', format: 'png' }, ['a.png']), 'ml');
  assert.equal(pick({ pipeline: 'ml.ocr' }, ['a.jpg']), 'ml');
  assert.equal(pick({ pipeline: 'ml.transcribe' }, ['a.wav']), 'ml');
  assert.equal(pick({ pipeline: 'ml.upscale:scale=2' }, ['a.png']), 'ml');
  assert.equal(pick({ pipeline: 'pdf.ocr' }, ['a.pdf']), 'ml');
  // ml is secondary: plain PDF, image and audio jobs stay in their family modules.
  assert.equal(ml.secondary, true);
  assert.equal(ml.ml, true);
  assert.notEqual(pick({ format: 'png' }, ['a.pdf']), 'ml');
  assert.notEqual(pick({ format: 'wav' }, ['a.mp3']), 'ml');
  assert.ok(ml.bytes <= 24 * 1024 * 1024, `ml.wasm is ${ml.bytes} bytes`);
});

test('a model installed in the worker runs ml.remove-background end to end', async () => {
  const h = await started();
  const info = await h.install('./test//matte.onnx', fixture('mean-matte.onnx'));
  assert.equal(info.path, 'test/matte.onnx');
  assert.equal(info.module, 'ml');
  assert.equal(info.model, null);
  assert.equal(info.valid, null);
  assert.equal(info.sha256.length, 64);
  assert.deepEqual(await h.send({ type: 'models' }), { models: [{ path: 'test/matte.onnx', bytes: fixture('mean-matte.onnx').length }] });

  const r = await h.send({
    type: 'run',
    job: { pipeline: 'ml.remove-background:model=test/matte.onnx', format: 'png', allow_experimental: true },
    files: [h.file('photo.png', halfWhite())],
  });
  assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
  assert.equal(r.module, 'ml');
  const out = new Uint8Array(r.outputs[0].data);
  assert.equal(out[0], 0x89);
  assert.equal(r.outputs[0].format, 'png');

  // Removed: the same job now fails with E-ML-MODEL-MISSING.
  assert.deepEqual(await h.send({ type: 'remove-model', path: 'test/./matte.onnx' }), { removed: true });
  assert.deepEqual(await h.send({ type: 'models' }), { models: [] });
  const gone = await h.send({
    type: 'run',
    job: { pipeline: 'ml.remove-background:model=test/matte.onnx', format: 'png', allow_experimental: true },
    files: [h.file('photo.png', halfWhite())],
  });
  assert.equal(fail(gone), 'E-ML-MODEL-MISSING', JSON.stringify(gone.summary));
});

test('ml.ocr reads installed detection and recognition models', async () => {
  const h = await started();
  await h.install('ocr/det.onnx', fixture('dark-detector-200x64.onnx'));
  await h.install('ocr/rec.onnx', fixture('dark-recogniser.onnx'));
  const r = await h.send({
    type: 'run',
    job: {
      pipeline: { steps: [{ tool: 'ml.ocr', opts: { det_model: 'ocr/det.onnx', rec_model: 'ocr/rec.onnx', alphabet: ' X' } }] },
      allow_experimental: true,
    },
    files: [h.file('scan.png', twoBlocks())],
  });
  assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
  assert.equal(r.module, 'ml');
  assert.equal(r.summary.inspect[0].result.text, 'X X', JSON.stringify(r.summary.inspect));
});

test('a recreated module instance gets the installed models again', async () => {
  const h = await started();
  await h.install('test/matte.onnx', fixture('mean-matte.onnx'));
  const job = { pipeline: 'ml.remove-background:model=test/matte.onnx', format: 'png', allow_experimental: true };
  const first = h.imports.length;
  h.trap.next = true;
  await assert.rejects(h.send({ type: 'run', job, files: [h.file('a.png', halfWhite())] }), (e) => e.code === 'E-INTERNAL');
  const r = await h.send({ type: 'run', job, files: [h.file('a.png', halfWhite())] });
  assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
  assert.equal(r.module, 'ml');
  assert.ok(h.imports.length > first && h.imports.at(-1).includes('instance='), `imports: ${h.imports}`);
});

test('manifest files are checked: a wrong file is reported and refused', async () => {
  const h = await started();
  const info = await h.install('matting/u2netp.onnx', fixture('mean-matte.onnx'));
  assert.equal(info.model, 'u2netp');
  assert.equal(info.valid, false);
  const r = await h.send({
    type: 'run',
    job: { pipeline: 'ml.remove-background', format: 'png', allow_experimental: true },
    files: [h.file('a.png', halfWhite())],
  });
  assert.equal(fail(r), 'E-ML-MODEL-SIZE', JSON.stringify(r.summary));
  // Nothing installed for a model at all: the error names installModel.
  const up = await h.send({
    type: 'run',
    job: { pipeline: 'ml.upscale:scale=2', format: 'png', allow_experimental: true },
    files: [h.file('a.png', halfWhite())],
  });
  assert.equal(fail(up), 'E-ML-MODEL-MISSING', JSON.stringify(up.summary));
  assert.match(up.summary.failures[0].hint, /installModel/);
});

test('bad model paths are refused and nothing is kept', async () => {
  const h = await started();
  for (const p of ['../escape.onnx', '/abs.onnx', 'a/../../b.onnx', '']) {
    await assert.rejects(h.install(p, fixture('mean-matte.onnx')), (e) => e.code === 'E-ML-MODEL-PATH', p);
  }
  await assert.rejects(h.install('empty.onnx', new Uint8Array(0)), (e) => e.code === 'E-ML-MODEL-SIZE');
  assert.deepEqual(await h.send({ type: 'models' }), { models: [] });
});

test('pdf.ocr runs in the ml module and finds ml.ocr and the installed models', async () => {
  const h = await started();
  const job = { pipeline: 'pdf.ocr:dpi=72', allow_experimental: true };
  const none = await h.send({ type: 'run', job, files: [h.file('scan.pdf', blocksPdf())] });
  assert.equal(none.module, 'ml');
  assert.equal(fail(none), 'E-ML-MODEL-MISSING', JSON.stringify(none.summary));
  // The fixture models under the default ocrs names are found and run; their
  // 3-class output does not fit the default ocrs alphabet that pdf.ocr uses.
  await h.install('ocr/text-detection.onnx', fixture('dark-detector-200x64.onnx'));
  await h.install('ocr/text-recognition.onnx', fixture('dark-recogniser.onnx'));
  const ran = await h.send({ type: 'run', job, files: [h.file('scan.pdf', blocksPdf())] });
  assert.equal(ran.module, 'ml');
  assert.equal(fail(ran), 'E-ML-INFER', JSON.stringify(ran.summary));
});
