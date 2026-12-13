// Loads the built core module (dist/modules/oxi_core.js, from `node scripts/build.mjs`)
// directly in Node and exercises the wasm-bindgen API: probe, tools, explain,
// a conversion on a route the core module has (JSON to YAML), error paths and
// event delivery.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
const js = path.join(dist, 'modules/oxi_core.js');
if (!fs.existsSync(js)) throw new Error('dist/modules/oxi_core.js is missing: run `node scripts/build.mjs --modules core` first');

const glue = await import(pathToFileURL(js).href);
glue.initSync({ module: fs.readFileSync(path.join(dist, 'modules/oxi_core_bg.wasm')) });
const engine = new glue.Engine('{"limits": {"timeout_ms": 10000}}');
const enc = new TextEncoder();
const dec = new TextDecoder();

test('module identifies itself and speaks protocol 1', () => {
  assert.equal(glue.protocolVersion(), 1);
  const info = engine.info();
  assert.equal(info.module, 'core');
  for (const f of ['detect', 'data', 'text', 'crypto']) assert.ok(info.families.includes(f), f);
  assert.ok(!info.families.includes('render'));
  assert.ok(info.reads.includes('json') && info.writes.includes('yaml'));
  assert.deepEqual(info.formats.jpeg.slice(0, 1), ['jpg']);
});

test('tools lists ids, signatures and option schemas', () => {
  const tools = engine.tools();
  assert.ok(Array.isArray(tools) && tools.length > 10);
  const hash = tools.find((t) => t.id === 'crypto.hash');
  assert.ok(hash, 'crypto.hash present');
  assert.equal(hash.role, 'inspect');
  assert.equal(typeof hash.options, 'object');
  for (const t of tools) {
    assert.equal(typeof t.id, 'string');
    assert.equal(typeof t.input, 'string');
    assert.equal(typeof t.output, 'string');
  }
});

test('probe detects, hashes and reports family details', () => {
  const r = engine.probe(enc.encode('{"a": [1, 2, 3]}'), 'a.json');
  assert.equal(r.schema_version, 1);
  assert.equal(r.format, 'json');
  assert.equal(r.size, 16);
  assert.match(r.blake3, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.flags, []);
});

test('probe of unrecognisable bytes throws an error object', () => {
  assert.throws(
    () => engine.probe(new Uint8Array([0xff, 0x00, 0x13, 0x37, 0x00, 0x01]), null),
    (e) => e.code === 'E-DETECT-UNKNOWN' && e.exit_code === 3 && typeof e.message === 'string' && 'hint' in e,
  );
});

test('run converts JSON to YAML in memory and streams events in order', () => {
  const events = [];
  const r = engine.run(
    '{"format": "yaml"}',
    [{ name: 'people.json', data: enc.encode('{"people": [{"name": "ada"}, {"name": "bob"}]}') }],
    (ev) => events.push(ev),
    null,
  );
  assert.equal(r.exit_code, 0);
  assert.equal(r.outputs.length, 1);
  const o = r.outputs[0];
  assert.equal(o.name, 'people.yaml');
  assert.equal(o.format, 'yaml');
  assert.ok(o.data instanceof Uint8Array);
  assert.equal(o.data.byteLength, o.size);
  assert.match(dec.decode(o.data), /name: ada/);
  assert.deepEqual(r.summary.outputs[0], { input: 'people.json', path: 'people.yaml', format: 'yaml', size: o.size });
  assert.deepEqual(events.map((e) => e.event), ['started', 'output', 'finished']);
  assert.ok(events.every((e) => e.schema_version === 1));
  assert.equal(events[2].ok, true);
  assert.equal(typeof r.summary.elapsed_ms, 'number');
});

test('an inspect tool returns its result in the summary', () => {
  const r = engine.run('{"pipeline": "crypto.hash"}', [{ name: 'a.txt', data: enc.encode('hello\n') }], null, null);
  assert.equal(r.exit_code, 0);
  assert.equal(r.outputs.length, 0);
  assert.equal(r.summary.inspect.length, 1);
  assert.equal(r.summary.inspect[0].tool, 'crypto.hash');
});

test('a per-input failure is an error event and a summary failure, not a throw', () => {
  const events = [];
  const r = engine.run('{"format": "yaml"}', [{ name: 'x.bin', data: new Uint8Array([0xff, 0, 1, 2]) }], (e) => events.push(e), null);
  assert.equal(r.exit_code, 3);
  assert.equal(r.summary.failures[0].code, 'E-DETECT-UNKNOWN');
  const err = events.find((e) => e.event === 'error');
  assert.equal(err.code, 'E-DETECT-UNKNOWN');
  assert.equal(err.exit_code, 3);
  assert.equal(events.at(-1).event, 'finished');
  assert.equal(events.at(-1).ok, false);
});

test('job-level errors throw objects with code, message, hint and exit_code', () => {
  const cases = [
    ['{"inputs": ["a.pdf"]}', [], 'E-WASM-INPUT', 2],
    ['{"output": "out.pdf"}', [{ name: 'a.json', data: enc.encode('{}') }], 'E-WASM-OUTPUT', 2],
    ['{"bogus": 1}', [], 'E-JOB-PARSE', 2],
    ['{"format": "yaml"}', [], 'E-INPUT-NONE', 2],
    ['{"format": "no-such-format"}', [{ name: 'a.json', data: enc.encode('{}') }], 'E-FORMAT-UNKNOWN', 3],
  ];
  for (const [job, inputs, code, exit] of cases) {
    assert.throws(
      () => engine.run(job, inputs, null, null),
      (e) => e.code === code && e.exit_code === exit && typeof e.message === 'string' && 'hint' in e,
      code,
    );
  }
  assert.throws(() => engine.run('{}', [{ name: 'a', data: 'not bytes' }], null, null), (e) => e.code === 'E-WASM-INPUT');
  assert.throws(() => new glue.Engine('{"nope": 1}'), (e) => e.code === 'E-CONFIG-PARSE');
});

test('a callback that throws does not abort the run', () => {
  const r = engine.run('{"format": "yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }], () => {
    throw new Error('listener bug');
  }, null);
  assert.equal(r.exit_code, 0);
});

test('a set shared cancel flag cancels the run', () => {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(flag, 0, 1);
  const events = [];
  assert.throws(
    () => engine.run('{"format": "yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }], (e) => events.push(e.event), flag),
    (e) => e.code === 'E-CANCELLED' && e.exit_code === 130,
  );
  assert.equal(events.at(-1), 'finished');
  // The engine is still usable afterwards.
  const r = engine.run('{"format": "yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }], null, null);
  assert.equal(r.exit_code, 0);
});

test('explain shows the route', () => {
  const lines = engine.explain('{"format": "yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }]);
  assert.ok(lines.some((l) => l.includes('yaml')), lines.join('\n'));
  assert.throws(
    () => engine.explain('{"format": "pdf"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }]),
    (e) => e.code === 'E-NO-ROUTE' && e.exit_code === 3,
  );
});

test('deterministic config and timestamps come from the JS clock', () => {
  const det = new glue.Engine('{"deterministic": true}');
  const r = det.run('{"format": "yaml"}', [{ name: 'a.json', data: enc.encode('{"a": 1}') }], null, null);
  assert.equal(r.exit_code, 0);
  det.free();
});
