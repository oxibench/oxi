// End-to-end checks against the rebuilt engine: vector routes, refusals,
// metadata stripping, determinism, timeouts and (on macOS) the apple family.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Engine, OxiError, convert, explain, hasTool, pipeline, probe } from '../lib/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, '..', '..', '..', 'corpus', 'smoke', 'valid');
const onMac = process.platform === 'darwin';

const TEXT_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="160">' +
    '<rect width="640" height="160" fill="white"/>' +
    '<text x="20" y="100" font-family="Helvetica, Arial, sans-serif" ' +
    'font-size="64" fill="black">HELLO OXI</text></svg>',
);

test('PDF to SVG', async () => {
  const result = await convert(join(corpus, 'hello.pdf'), { format: 'svg' });
  assert.equal(result.ok, true);
  assert.ok(result.buffers.length >= 1);
  assert.ok(result.buffers[0].toString('utf8').includes('<svg'));

  const route = await explain(join(corpus, 'hello.pdf'), { format: 'svg' });
  assert.ok(route.some((line) => line.includes('pdf -> svg')));
  assert.ok(route.some((line) => line.includes('lossless')));
});

test('SVG to PDF stays vector', async () => {
  const route = await explain(join(corpus, 'tiny.svg'), { format: 'pdf' });
  const joined = route.join('\n');
  assert.ok(joined.includes('<vector>'), joined);
  assert.ok(!joined.includes('<raster>'), joined);

  const fromBuffer = await explain(TEXT_SVG, { format: 'pdf', name: 't.svg' });
  assert.equal(fromBuffer[fromBuffer.length - 1], route[route.length - 1]);

  const result = await convert(join(corpus, 'tiny.svg'), { format: 'pdf' });
  assert.equal(result.buffers[0].subarray(0, 5).toString('latin1'), '%PDF-');
});

test('PNG to DOCX is refused with an OCR hint', async () => {
  const check = (err) => {
    assert.ok(err instanceof OxiError);
    assert.equal(err.code, 'E-NO-ROUTE');
    assert.equal(err.exitCode, 3);
    assert.match(err.hint ?? '', /OCR/);
    return true;
  };
  await assert.rejects(() => convert(join(corpus, 'tiny.png'), { format: 'docx' }), check);
  await assert.rejects(() => explain(join(corpus, 'tiny.png'), { format: 'docx' }), check);
});

test('same-format stripMetadata removes PDF metadata', async () => {
  const md = Buffer.from('---\ntitle: Secret Plan\nauthor: Jane Roe\n---\n# Hi\n\nbody\n');
  const [pdf] = (await convert(md, { format: 'pdf', name: 'doc.md' })).buffers;
  assert.ok(pdf.includes('Jane Roe'));

  const [kept] = (await convert(pdf, { format: 'pdf', name: 'doc.pdf' })).buffers;
  assert.ok(kept.equals(pdf));

  const [stripped] = (
    await convert(pdf, { format: 'pdf', name: 'doc.pdf', stripMetadata: true })
  ).buffers;
  assert.equal(stripped.subarray(0, 5).toString('latin1'), '%PDF-');
  for (const secret of ['Jane Roe', 'Secret Plan', '/Author', '/CreationDate', '/Metadata']) {
    assert.ok(!stripped.includes(secret), secret);
  }
});

test('deterministic engine output is byte-identical', async () => {
  const engine = new Engine({ deterministic: true });
  const md = Buffer.from('# Same\n\nEvery time.\n');
  const [a] = (await engine.convert(md, { format: 'pdf', name: 'a.md' })).buffers;
  const [b] = (await engine.convert(md, { format: 'pdf', name: 'a.md' })).buffers;
  assert.ok(a.equals(b));
});

test('timeoutMs expires with E-LIMIT-TIME', async () => {
  const body = ('# Title\n\n' + 'Lorem ipsum dolor sit amet. '.repeat(200) + '\n\n').repeat(60);
  await assert.rejects(
    () => convert(Buffer.from(body), { format: 'pdf', name: 'long.md', timeoutMs: 1 }),
    (err) => err instanceof OxiError && err.code === 'E-LIMIT-TIME' && err.exitCode === 5,
  );
  await assert.rejects(
    () => convert(Buffer.from('{}'), { format: 'yaml', name: 'a.json', timeout: 1, timeoutMs: 2 }),
    (err) => err instanceof OxiError && err.code === 'E-USAGE',
  );
  const ok = await convert(Buffer.from('{"a":1}'), { format: 'yaml', name: 'a.json', timeoutMs: 30_000 });
  assert.equal(ok.ok, true);
  const limited = new Engine({ limits: { timeoutMs: 0 } });
  assert.equal((await limited.probe(Buffer.from('{}'), { name: 'a.json' })).format, 'json');
});

test('hasTool reports the platform family', () => {
  assert.equal(hasTool('pdf.convert.pdf-svg'), true);
  assert.equal(hasTool('no.such-tool'), false);
  assert.equal(hasTool('apple.ocr'), onMac);
});

test('PNG to HEIC to JPEG', { skip: onMac ? false : 'native HEIC is macOS-only' }, async () => {
  const png = await readFile(join(corpus, 'tiny.png'));
  const [heic] = (await convert(png, { format: 'heic', name: 'tiny.png' })).buffers;
  assert.equal(heic.subarray(4, 8).toString('latin1'), 'ftyp');
  assert.equal((await probe(heic)).format, 'heic');
  const [jpg] = (await convert(heic, { format: 'jpeg', name: 'tiny.heic' })).buffers;
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});

test(
  'apple.ocr reads SVG-rendered text',
  { skip: onMac ? false : 'Apple Vision is macOS-only', timeout: 180_000 },
  async () => {
    const [png] = (await convert(TEXT_SVG, { format: 'png', name: 'text.svg' })).buffers;
    assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    // Inspect results come back on the summary, so run the recipe directly.
    const engine = new Engine();
    const run = await engine.run({
      inputs: [{ type: 'bytes', data: png.toString('base64'), name: 'text.png' }],
      pipeline: { version: 1, steps: [{ tool: 'apple.ocr', opts: {} }] },
    });
    assert.equal(run.inspect.length, 1);
    const body = run.inspect[0].result;
    assert.equal(body.engine, 'apple-vision');
    assert.match(String(body.text).toUpperCase(), /HELLO OXI/);
  },
);

test('apple.ocr rejects a broken PNG', { skip: onMac ? false : 'Apple Vision is macOS-only' }, async () => {
  const bad = Buffer.from('\x89PNG\r\n\x1a\nnot really a png', 'latin1');
  await assert.rejects(
    () => pipeline({ data: bad, name: 'bad.png' }).step('apple.ocr').run(),
    (err) => err instanceof OxiError && err.code.startsWith('E-'),
  );
});
