// Worker protocol tests. A Node `worker_threads` worker stands in for the
// browser's Web Worker (see worker-shim.mjs): same worker core, same
// structured-clone and transfer semantics for ArrayBuffers and
// SharedArrayBuffers, but it is not a browser. Needs `node scripts/build.mjs`
// (at least `--modules core`).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { OxiClient, PROTOCOL_VERSION } from '../../dist/js/index.js';
import { createHandler } from '../../dist/js/worker-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../dist');
const baseUrl = pathToFileURL(dist + '/');
const shim = new URL('./worker-shim.mjs', import.meta.url);
const enc = new TextEncoder();
const dec = new TextDecoder();

let workersStarted = 0;
function nodeWorker() {
  workersStarted++;
  const w = new Worker(shim);
  return {
    postMessage: (msg, transfer) => w.postMessage(msg, transfer),
    addEventListener: (type, cb) => w.on(type, type === 'message' ? (data) => cb({ data }) : cb),
    terminate: () => void w.terminate(),
  };
}

const json = (obj) => enc.encode(JSON.stringify(obj)).buffer;

test('init, probe, tools, explain and run over the protocol', async (t) => {
  const client = new OxiClient({ baseUrl, createWorker: nodeWorker, sharedCancel: false });
  t.after(() => client.terminate());

  const init = await client.init();
  assert.ok(init.modules.includes('core'));
  assert.equal(init.opfs, false);

  // probe: the buffer goes to the worker (detached here) and comes back.
  const pbuf = json({ a: [1, 2, 3] });
  const plen = pbuf.byteLength;
  const probing = client.probe({ name: 'a.json', data: pbuf });
  const probed = await probing;
  assert.equal(pbuf.byteLength, 0, 'probe input detached after posting');
  assert.equal(probed.report.format, 'json');
  assert.equal(probed.data.byteLength, plen, 'probe returns the bytes');
  assert.equal(probed.report.size, plen);

  const tools = await client.tools();
  assert.equal(tools.module, 'core');
  assert.ok(tools.tools.some((x) => x.id === 'data.encode.yaml'));

  const ex = await client.explain({ format: 'yaml' }, [{ name: 'a.json', data: json({ a: 1 }) }]);
  assert.equal(ex.module, 'core');
  assert.ok(ex.lines.some((l) => l.includes('yaml')));

  // JSON to PDF needs render, which core lacks: a larger module is chosen.
  const manifest = JSON.parse(await fs.readFile(new URL('manifest.json', baseUrl), 'utf8'));
  if (manifest.modules.some((m) => m.name === 'pdf')) {
    const pdf = await client.explain({ format: 'pdf' }, [{ name: 'a.json', data: json({ a: 1 }) }]);
    assert.notEqual(pdf.module, 'core');
    assert.ok(manifest.modules.find((m) => m.name === pdf.module).writes.includes('pdf'));
  }
});

test('run transfers input buffers, streams events, transfers outputs back', async (t) => {
  const client = new OxiClient({ baseUrl, createWorker: nodeWorker, sharedCancel: false });
  t.after(() => client.terminate());
  await client.init();

  const order = [];
  const input = json({ people: [{ name: 'ada' }] });
  const size = input.byteLength;
  assert.ok(size > 0);
  const run = client.run({ format: 'yaml' }, [{ name: 'people.json', data: input }], {
    onEvent: (ev) => order.push(ev.event),
  });
  // Transferred, not copied: the page's buffer is detached as soon as run() returns.
  assert.equal(input.byteLength, 0, 'input ArrayBuffer is detached after posting');
  assert.throws(() => new Uint8Array(input), TypeError);
  const r = await run.result;
  order.push('result');
  assert.equal(r.module, 'core');
  assert.equal(r.exit_code, 0);
  assert.deepEqual(order, ['started', 'output', 'finished', 'result'], 'events stream before the result');
  const o = r.outputs[0];
  assert.ok(o.data instanceof ArrayBuffer);
  assert.equal(o.data.byteLength, o.size);
  assert.equal(o.name, 'people.yaml');
  assert.match(dec.decode(o.data), /name: ada/);
});

test('errors come back as OxiWasmError with code, hint and exit_code', async (t) => {
  const client = new OxiClient({ baseUrl, createWorker: nodeWorker, sharedCancel: false });
  t.after(() => client.terminate());
  await client.init();

  await assert.rejects(client.run({ pipeline: 'no-such-tool' }, [{ name: 'a.json', data: json({}) }]).result, (e) => {
    assert.equal(e.name, 'OxiWasmError');
    assert.equal(e.code, 'E-TOOL-UNKNOWN');
    assert.equal(e.exit_code, 2);
    assert.ok('hint' in e);
    return true;
  });
  await assert.rejects(client.tools('no-such-module'), (e) => e.code === 'E-WASM-MODULE' && e.exit_code === 3);
  // No module writes RAR: the worker tries the candidates and reports the route error.
  await assert.rejects(client.explain({ format: 'rar' }, [{ name: 'a.json', data: json({}) }]), (e) => e.code === 'E-NO-ROUTE' && e.exit_code === 3);
  // A per-input failure resolves, with the failure in the summary.
  const r = await client.run({ format: 'yaml' }, [{ name: 'x.bin', data: new Uint8Array([0xff, 0, 1]).buffer }]).result;
  assert.equal(r.exit_code, 3);
  assert.equal(r.summary.failures[0].code, 'E-DETECT-UNKNOWN');
});

test('a request with the wrong protocol version is refused', async () => {
  const posted = [];
  const handle = createHandler({ post: (m) => posted.push(m), readBytes: (u) => fs.readFile(u) });
  handle({ type: 'tools', id: 7, protocol_version: PROTOCOL_VERSION + 1 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'error');
  assert.equal(posted[0].id, 7);
  assert.equal(posted[0].error.code, 'E-WASM-PROTOCOL');
});

test('the worker lists output buffers in the transfer list', async () => {
  const posted = [];
  const handle = createHandler({
    post: (msg, transfer) => posted.push({ msg, transfer }),
    readBytes: async (u) => {
      const b = await fs.readFile(u);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
  });
  const done = (id) =>
    new Promise((resolve) => {
      const tick = () => (posted.some((p) => p.msg.id === id && p.msg.type !== 'event') ? resolve() : setTimeout(tick, 5));
      tick();
    });
  handle({ type: 'init', id: 1, protocol_version: PROTOCOL_VERSION, base_url: baseUrl.href });
  await done(1);
  handle({ type: 'run', id: 2, protocol_version: PROTOCOL_VERSION, job: { format: 'yaml' }, files: [{ name: 'a.json', data: json({ a: 1 }) }] });
  await done(2);
  const res = posted.find((p) => p.msg.id === 2 && p.msg.type === 'result');
  assert.ok(res, JSON.stringify(posted.map((p) => p.msg)));
  assert.equal(res.transfer.length, 1);
  assert.equal(res.transfer[0], res.msg.result.outputs[0].data);
  assert.ok(posted.filter((p) => p.msg.id === 2 && p.msg.type === 'event').every((p) => p.msg.protocol_version === PROTOCOL_VERSION));
});

test('cancel with a SharedArrayBuffer flag (cross-origin isolated mode)', async (t) => {
  const client = new OxiClient({ baseUrl, createWorker: nodeWorker, sharedCancel: true });
  t.after(() => client.terminate());
  await client.init();
  const before = workersStarted;
  // Two runs queue in the worker; the second is cancelled before it starts.
  const first = client.run({ format: 'yaml' }, [{ name: 'a.json', data: json({ a: 1 }) }]);
  const second = client.run({ format: 'yaml' }, [{ name: 'b.json', data: json({ b: 2 }) }]);
  second.cancel();
  assert.equal((await first.result).exit_code, 0);
  await assert.rejects(second.result, (e) => e.code === 'E-CANCELLED' && e.exit_code === 130);
  assert.equal(workersStarted, before, 'no worker restart in shared-flag mode');
  // The worker carries on.
  assert.equal((await client.run({ format: 'yaml' }, [{ name: 'c.json', data: json({ c: 3 }) }]).result).exit_code, 0);
});

test('cancel by terminate-and-restart (not isolated)', async (t) => {
  const client = new OxiClient({ baseUrl, createWorker: nodeWorker, sharedCancel: false });
  t.after(() => client.terminate());
  await client.init();
  const before = workersStarted;
  const run = client.run({ format: 'yaml' }, [{ name: 'a.json', data: json({ a: 1 }) }]);
  // Posted to the same worker; its buffer goes down with it.
  const other = client.run({ format: 'yaml' }, [{ name: 'b.json', data: json({ b: 1 }) }]);
  run.cancel();
  await assert.rejects(run.result, (e) => e.code === 'E-CANCELLED' && e.exit_code === 130);
  await assert.rejects(other.result, (e) => e.code === 'E-WASM-RESTARTED' && 'hint' in e);
  assert.equal(workersStarted, before + 1, 'a fresh worker was started');
  // The fresh worker is initialised again and works.
  const r = await client.run({ format: 'yaml' }, [{ name: 'b.json', data: json({ b: 2 }) }]).result;
  assert.equal(r.exit_code, 0);
});
