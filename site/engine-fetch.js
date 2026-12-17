/* Oxibench · fetch shim for the engine's Web Worker. Imported by engine-worker.js
 * before the engine's own worker code, so it wraps `fetch` before that code runs.
 *
 * 1. Gzipped modules. The `all` module is 39 MB, over Cloudflare Pages' 25 MiB
 *    per-file limit, so the deploy stores it as `oxi_all_bg.wasm.gz` and points
 *    manifest.json at that name. Here the gzip stream is inflated with the
 *    browser's DecompressionStream and handed on as `application/wasm`. A server
 *    that already decoded it (Content-Encoding: gzip) is detected by the magic.
 * 2. Download progress. Bodies of `.wasm`, `.wasm.gz` and `.pack` responses are
 *    counted and reported to the page as `{oxi_fetch: {path, loaded, done}}`
 *    messages. OxiClient ignores them: they carry no protocol_version.
 */
const nativeFetch = globalThis.fetch.bind(globalThis);
const TRACKED = /\.(?:wasm|wasm\.gz|pack)$/;

function report(path, loaded, done) {
  try { globalThis.postMessage({ oxi_fetch: { path, loaded, done } }); } catch { /* page gone */ }
}

function counted(body, path) {
  let loaded = 0;
  let last = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      loaded += chunk.byteLength;
      const now = Date.now();
      if (now - last > 120) { last = now; report(path, loaded, false); }
      ctl.enqueue(chunk);
    },
    flush() { report(path, loaded, true); },
  }));
}

/** Peek the first two bytes; re-emit them in front of the rest. */
async function sniffGzip(body) {
  const reader = body.getReader();
  const head = [];
  let have = 0;
  while (have < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    head.push(value);
    have += value.byteLength;
  }
  const first = head.length ? head[0] : new Uint8Array(0);
  const isGzip = first.length >= 2 ? (first[0] === 0x1f && first[1] === 0x8b)
    : (have >= 2 && first[0] === 0x1f && head[1][0] === 0x8b);
  const stream = new ReadableStream({
    start(ctl) { for (const c of head) ctl.enqueue(c); },
    async pull(ctl) {
      const { value, done } = await reader.read();
      if (done) ctl.close(); else ctl.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return { isGzip, stream };
}

globalThis.fetch = async function oxiFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url, globalThis.location.href);
  const res = await nativeFetch(input, init);
  if (res.status === 503 && res.headers.get("X-Oxi-Offline") === "1") {
    // coi-sw.js answers this way for an engine file it has not cached; without it the error would be a MIME-type one.
    const err = new Error(`You're offline, and ${url.pathname.split("/").pop()} has not been downloaded on this device yet. Connect once, run the tool, and it works offline from then on.`);
    err.code = "E-OFFLINE";
    throw err;
  }
  if (!TRACKED.test(url.pathname) || !res.ok || !res.body) return res;
  const path = url.pathname;
  if (path.endsWith(".wasm.gz")) {
    if (typeof DecompressionStream !== "function") {
      throw new Error("this browser cannot inflate the gzipped engine module (no DecompressionStream); update the browser or use the oxi CLI");
    }
    const { isGzip, stream } = await sniffGzip(res.body);
    const raw = isGzip ? stream.pipeThrough(new DecompressionStream("gzip")) : stream;
    return new Response(counted(raw, path), { status: 200, headers: { "Content-Type": "application/wasm" } });
  }
  const headers = new Headers(res.headers);
  headers.delete("Content-Length"); // the counted body is the decoded one
  return new Response(counted(res.body, path), { status: res.status, statusText: res.statusText, headers });
};
