import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import {
  Engine,
  OxiError,
  convert,
  pipeline,
  probe,
  tools,
} from '../lib/index.mjs';

const require = createRequire(import.meta.url);
const native = require('../load.js');

const list = tools();
const ids = new Set(list.map((tool) => tool.id));
const canYaml = ids.has('data.decode.json') && ids.has('data.encode.yaml');
const canFormat = ids.has('data.format');
const canMinify = ids.has('data.minify');

const jsonBuf = Buffer.from('{"b":1,"a":"x"}\n');

function skip(flag, reason) {
  return flag ? false : reason;
}

test('tools() lists id, summary and an option schema', () => {
  assert.ok(list.length > 0);
  for (const tool of list) {
    assert.equal(typeof tool.id, 'string');
    assert.equal(typeof tool.summary, 'string');
    assert.equal(typeof tool.role, 'string');
    assert.equal(typeof tool.inputArity, 'string');
    assert.equal(tool.options.type, 'object');
    assert.equal(typeof tool.options.properties, 'object');
  }
  const idsInOrder = list.map((tool) => tool.id);
  assert.deepEqual(idsInOrder, [...idsInOrder].sort());
});

test('probe reads a buffer and a missing path', async () => {
  const info = await probe(jsonBuf, { name: 'a.json' });
  assert.equal(info.schema_version, 1);
  assert.equal(info.format, 'json');
  assert.equal(info.mime, 'application/json');
  assert.equal(typeof info.blake3, 'string');
  assert.equal(info.blake3.length, 64);
  assert.ok(Array.isArray(info.flags));

  const bytes = new Uint8Array(jsonBuf);
  const again = await probe(bytes, { name: 'a.json' });
  assert.equal(again.format, 'json');
  assert.equal(again.blake3, info.blake3);

  await assert.rejects(
    () => probe('/no/such/oxi-node-missing.json'),
    (err) => {
      assert.ok(err instanceof OxiError);
      assert.equal(err.code, 'E-IO-NOT-FOUND');
      assert.equal(err.exitCode, 2);
      assert.equal(typeof err.message, 'string');
      assert.ok(err.location && err.location.file);
      return true;
    },
  );
});

test('unknown engine config is E-CONFIG-PARSE', () => {
  assert.throws(
    () => new Engine({ notARealSetting: true }),
    (err) => err instanceof OxiError && err.code === 'E-CONFIG-PARSE' && err.exitCode === 2,
  );
});

test('converts a buffer to a buffer', { skip: skip(canYaml, 'JSON/YAML codecs are not in this build') }, async () => {
  const result = await convert({ data: jsonBuf, name: 'a.json' }, { format: 'yaml' });
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.buffers.length, 1);
  assert.ok(Buffer.isBuffer(result.buffers[0]));
  const text = result.buffers[0].toString('utf8');
  assert.match(text, /a:/);
  assert.match(text, /b:/);
  const back = await convert({ data: result.buffers[0], name: 'a.yaml' }, { format: 'json' });
  assert.deepEqual(JSON.parse(back.buffers[0].toString('utf8')), { b: 1, a: 'x' });
});

test('cross-family conversions work with full default family set', async () => {
  assert.ok(tools().length >= 190);
  const png = await readFile(join(import.meta.dirname, '../../../corpus/smoke/valid/tiny.png'));
  const jpgRes = await convert({ data: png, name: 'tiny.png' }, { format: 'jpeg' });
  assert.equal(jpgRes.ok, true);
  assert.equal(jpgRes.buffers[0][0], 0xff);
  assert.equal(jpgRes.buffers[0][1], 0xd8);
  const pdfRes = await convert({ data: Buffer.from('# Hello\n\nFrom Node.\n'), name: 'doc.md' }, { format: 'pdf' });
  assert.equal(pdfRes.ok, true);
  assert.equal(pdfRes.buffers[0].subarray(0, 4).toString('ascii'), '%PDF');
});

test('pipeline step options and a verb method', { skip: skip(canFormat && canMinify, 'data.format is not in this build') }, async () => {
  const pretty = await pipeline({ data: jsonBuf, name: 't.json' })
    .step('data.format', { indent: 4 })
    .run();
  assert.ok(pretty[0].toString('utf8').includes('\n    '));

  const recipe = pipeline({ data: jsonBuf, name: 't.json' })
    .step('data.format', { indent: 2 })
    .toRecipe();
  assert.equal(recipe.pipeline.steps[0].tool, 'data.format');
  assert.equal(recipe.pipeline.steps[0].opts.indent, 2);
  recipe.format = 'json';
  const fromRecipe = await new Engine().run(recipe);
  assert.equal(fromRecipe.ok, true);

  const minified = await pipeline({ data: Buffer.from('{\n  "z": 1\n}\n'), name: 't.json' })
    .minify()
    .run();
  assert.equal(minified[0].toString('utf8').includes('\n'), false);
  assert.match(minified[0].toString('utf8'), /"z"/);
});

test('explain names the input', { skip: skip(canFormat, 'data.format is not in this build') }, async () => {
  const lines = await pipeline({ data: jsonBuf, name: 'notes.json' })
    .step('data.format', { indent: 2 })
    .explain();
  assert.ok(Array.isArray(lines));
  assert.ok(lines.length > 0);
  assert.ok(lines.some((line) => line.includes('notes.json')));
});

test('reads a stream and writes a stream', { skip: skip(canYaml, 'JSON/YAML codecs are not in this build') }, async () => {
  const stream = Readable.from([Buffer.from('{"hello":'), Buffer.from('"world"}')]);
  const out = await convert({ stream, name: 'a.json' }, { type: 'stream' }, { format: 'yaml' });
  const chunks = [];
  for await (const chunk of out) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  assert.match(text, /hello/);
  assert.equal(out.summary.ok, true);
});

test('rejects a stream past the input limit', async () => {
  const engine = new Engine({ limits: { maxInputBytes: 8 } });
  const stream = Readable.from([Buffer.from('{"hello":"world"}')]);
  await assert.rejects(
    () => engine.convert({ stream, name: 'a.json' }, { format: 'json' }),
    (err) => {
      assert.ok(err instanceof OxiError);
      assert.equal(err.code, 'E-LIMIT-INPUT');
      assert.equal(err.exitCode, 5);
      return true;
    },
  );
});

test('events from the callback and the async iterator', async () => {
  const seen = [];
  const pending = convert('/no/such/oxi-node-events.json', {
    format: 'json',
    onEvent(event) {
      seen.push(event);
    },
  });
  const iterated = [];
  for await (const event of pending) iterated.push(event);
  assert.equal(iterated[0].event, 'started');
  assert.equal(iterated[0].schema_version, 1);
  assert.ok(iterated.some((event) => event.event === 'error'));
  assert.equal(iterated[iterated.length - 1].event, 'finished');
  assert.deepEqual(
    iterated.map((event) => event.event),
    seen.map((event) => event.event),
  );
  await assert.rejects(pending, (err) => err instanceof OxiError && err.code === 'E-IO-NOT-FOUND');
});

test('pipeline.events yields the same sequence', async () => {
  const source = pipeline('/no/such/oxi-node-events-2.json').events({ format: 'json' });
  const names = [];
  for await (const event of source) names.push(event.event);
  assert.equal(names[0], 'started');
  assert.equal(names[names.length - 1], 'finished');
  await assert.rejects(source.result, (err) => err.code === 'E-IO-NOT-FOUND');
});

test('AbortSignal already aborted is E-CANCELLED', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => convert({ data: jsonBuf, name: 'a.json' }, { format: 'json', signal: ac.signal }),
    (err) => {
      assert.ok(err instanceof OxiError);
      assert.equal(err.code, 'E-CANCELLED');
      assert.equal(err.exitCode, 130);
      return true;
    },
  );
});

test('aborting from onEvent is E-CANCELLED', { timeout: 120_000 }, async () => {
  const engine = new Engine({ jobs: 2, limits: { timeoutMs: 0 } });
  const parts = ['['];
  for (let i = 0; i < 80_000; i += 1) {
    if (i) parts.push(',');
    parts.push(`{"i":${i}}`);
  }
  parts.push(']');
  const ac = new AbortController();
  await assert.rejects(
    () =>
      engine.convert({ data: Buffer.from(parts.join('')), name: 'big.json' }, {
        format: canYaml ? 'yaml' : 'json',
        signal: ac.signal,
        onEvent(event) {
          if (event.event === 'started') ac.abort();
        },
      }),
    (err) => err instanceof OxiError && err.code === 'E-CANCELLED' && err.exitCode === 130,
  );
});

test('unknown tool', async () => {
  await assert.rejects(
    () => pipeline({ data: jsonBuf, name: 'a.json' }).step('not-a-real-tool').run(),
    (err) => err instanceof OxiError && err.code === 'E-TOOL-UNKNOWN' && err.exitCode === 2,
  );
});

test('bad option value', { skip: skip(canFormat, 'data.format is not in this build') }, async () => {
  await assert.rejects(
    () =>
      pipeline({ data: jsonBuf, name: 'a.json' })
        .step('data.format', { indent: 0 })
        .run(),
    (err) => err instanceof OxiError && err.code === 'E-OPT-RANGE' && err.exitCode === 2,
  );
});

test('no conversion route', async () => {
  await assert.rejects(
    () => convert({ data: jsonBuf, name: 'a.json' }, { format: 'flac' }),
    (err) => {
      assert.ok(err instanceof OxiError);
      assert.equal(err.code, 'E-NO-ROUTE');
      assert.equal(err.exitCode, 3);
      assert.equal(typeof err.hint, 'string');
      assert.ok(err.hint.length > 0);
      return true;
    },
  );
});

test('refuses to overwrite, then replaces with overwrite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oxi-node-'));
  try {
    const path = join(dir, 'out.json');
    const first = await convert({ data: jsonBuf, name: 'a.json' }, path);
    assert.equal(first.ok, true);
    const written = await readFile(path, 'utf8');
    assert.match(written, /"a"/);
    await assert.rejects(
      () => convert({ data: jsonBuf, name: 'a.json' }, path),
      (err) => err instanceof OxiError && err.code === 'E-IO-EXISTS' && err.exitCode === 2,
    );
    const replaced = await convert({ data: jsonBuf, name: 'a.json' }, path, { overwrite: true });
    assert.equal(replaced.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('writes a directory and a template', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oxi-node-'));
  try {
    const folder = join(dir, 'out');
    await convert({ data: jsonBuf, name: 'report.json' }, `${folder}/`, { format: 'json' });
    const fromDir = await readFile(join(folder, 'report.json'), 'utf8');
    assert.match(fromDir, /"b"/);
    const template = join(dir, '{stem}-copy.json');
    await convert({ data: jsonBuf, name: 'report.json' }, template);
    const fromTemplate = await readFile(join(dir, 'report-copy.json'), 'utf8');
    assert.match(fromTemplate, /"a"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the event loop keeps ticking during a conversion', { timeout: 120_000 }, async () => {
  const engine = new Engine({ jobs: 2, limits: { timeoutMs: 0 } });
  const count = canYaml ? 200_000 : 80_000;
  const parts = ['['];
  for (let i = 0; i < count; i += 1) {
    if (i) parts.push(',');
    parts.push(`{"i":${i},"s":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}`);
  }
  parts.push(']');
  const data = Buffer.from(parts.join(''));
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 10);
  const started = Date.now();
  try {
    const result = await engine.convert(
      { data, name: 'big.json' },
      { format: canYaml ? 'yaml' : 'json' },
    );
    assert.equal(result.ok, true);
    assert.ok(result.buffers[0].length > 0);
  } finally {
    clearInterval(timer);
  }
  const elapsed = Date.now() - started;
  assert.ok(
    ticks >= 1,
    `timer did not fire during a ${elapsed}ms conversion (${count} records)`,
  );
});

test('a Rust panic rejects instead of aborting the process', async () => {
  await assert.rejects(() => native.panicOnPool(), (err) => {
    const raw = String(err && err.message);
    const start = raw.indexOf('{');
    const parsed = JSON.parse(raw.slice(start));
    assert.equal(parsed.code, 'E-INTERNAL');
    assert.match(parsed.message, /oxi-node test panic/);
    assert.equal(parsed.exitCode, 1);
    return true;
  });
});
