/**
 * `@oxibench/wasm`: Oxibench in the browser. `OxiClient` runs the engine in a
 * Web Worker and loads the smallest WebAssembly module that covers each job.
 */
export { OxiClient, OxiWasmError } from './client.js';
export type { ClientOptions, RunHandle, RunOptions, WorkerLike } from './client.js';
export { candidates, formatId, formatOfName, needsOf, pipelineTools } from './select.js';
export * from './protocol.js';
