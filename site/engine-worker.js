/* Oxibench · Web Worker entry for the in-browser engine (module worker).
 * The fetch shim is imported first, so it is in place before the engine's
 * worker (engine/js/worker.js, from crates/oxi-wasm/dist) evaluates.
 */
import "./engine-fetch.js";
import "./engine/js/worker.js";
