/**
 * Web Worker entry point. Load it as a module worker:
 * `new Worker(new URL('@oxibench/wasm/worker', import.meta.url), { type: 'module' })`.
 * `OxiClient` does this for you.
 */
import { createHandler } from './worker-core.js';
import type { Request, Response } from './protocol.js';

interface WorkerScope {
  postMessage(msg: Response, transfer: Transferable[]): void;
  addEventListener(type: 'message', cb: (e: MessageEvent<Request>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const handle = createHandler({ post: (msg, transfer) => scope.postMessage(msg, transfer) });
scope.addEventListener('message', (e) => handle(e.data));
