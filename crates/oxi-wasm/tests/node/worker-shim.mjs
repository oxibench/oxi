// Stand-in for a browser Web Worker: runs the real worker core (dist/js/worker-core.js)
// in a Node `worker_threads` worker. Only the host wiring differs from js/src/worker.ts:
// `parentPort` instead of `self`, and module bytes read from disk instead of `fetch`.
import fs from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { createHandler } from '../../dist/js/worker-core.js';

const handle = createHandler({
  post: (msg, transfer) => parentPort.postMessage(msg, transfer),
  readBytes: async (url) => {
    const b = await fs.readFile(url);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  },
});
parentPort.on('message', (msg) => handle(msg));
