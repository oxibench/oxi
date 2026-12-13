'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Engine, OxiError, convert, pipeline, probe, tools } = require('../lib/index.js');

test('commonjs entry loads the public API', async () => {
  assert.equal(typeof convert, 'function');
  assert.equal(typeof probe, 'function');
  assert.equal(typeof tools, 'function');
  assert.equal(typeof pipeline, 'function');
  assert.equal(typeof Engine, 'function');
  assert.equal(typeof OxiError, 'function');

  const list = tools();
  assert.ok(Array.isArray(list));
  assert.ok(list.length > 0);
  assert.equal(typeof list[0].id, 'string');
  assert.equal(list[0].options.type, 'object');

  const info = await probe(Buffer.from('{"cjs":true}\n'), { name: 'a.json' });
  assert.equal(info.format, 'json');
  assert.equal(info.schema_version, 1);

  await assert.rejects(
    () => probe('/no/such/oxi-node-cjs-missing.json'),
    (err) => err instanceof OxiError && err.code === 'E-IO-NOT-FOUND',
  );

  const pending = pipeline('/no/such/oxi-node-cjs-events.json').events({ format: 'json' });
  const names = [];
  for await (const event of pending) names.push(event.event);
  assert.equal(names[0], 'started');
  assert.equal(names[names.length - 1], 'finished');
});
