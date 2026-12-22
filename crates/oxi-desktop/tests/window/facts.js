// What the real web view offers the site. Run: oxi-desktop --self-test tests/window/facts.js --root site --data <temp>
const out = { errors: __errors };
const step = async (name, f) => { try { out[name] = await Promise.race([f(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10000))]); } catch (e) { out[name] = "FAILED " + e; } };
out.agent = navigator.userAgent;
out.secure = isSecureContext;
out.isolated = crossOriginIsolated;
out.sharedMemory = typeof SharedArrayBuffer;
out.codecs = [typeof VideoEncoder, typeof VideoDecoder, typeof AudioEncoder, typeof AudioDecoder].join();
out.serviceWorker = "serviceWorker" in navigator;
out.gpu = "gpu" in navigator;
out.visible = document.visibilityState;
out.size = [innerWidth, innerHeight];
out.scheme = matchMedia("(prefers-color-scheme: dark)").matches;
await step("frame", () => new Promise((r) => requestAnimationFrame(() => r(true))));
await step("indexedDB", () => new Promise((ok, no) => {
  const open = indexedDB.open("self-test", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("s");
  open.onerror = () => no(open.error);
  open.onsuccess = () => {
    const s = open.result.transaction("s", "readwrite").objectStore("s");
    const before = s.get("runs");
    before.onsuccess = () => { const n = (before.result || 0) + 1; s.put(n, "runs"); s.transaction.oncomplete = () => ok(n); };
  };
}));
await step("localStorage", async () => { const n = +(localStorage.selfTest || 0) + 1; localStorage.selfTest = n; return n; });
await step("persist", () => navigator.storage.persist());
await step("quota", async () => (await navigator.storage.estimate()).quota);
await step("opfs", async () => {
  const f = await (await navigator.storage.getDirectory()).getFileHandle("t", { create: true });
  const w = await f.createWritable(); await w.write("abc"); await w.close();
  return (await f.getFile()).text();
});
await step("locks", () => navigator.locks.request("x", () => true));
await step("engineWorker", () => new Promise((ok, no) => {
  const w = new Worker("engine-worker.js", { type: "module" });
  w.onerror = (e) => no(e.message || "worker failed"); setTimeout(() => { w.terminate(); ok("no error"); }, 1500);
}));
await step("wasm", async () => {
  const m = await (await fetch("engine/manifest.json")).json();
  const url = "engine/" + m.modules.find((x) => !x.wasm.endsWith(".gz")).wasm;
  const mod = await WebAssembly.compileStreaming(fetch(url));
  return WebAssembly.Module.exports(mod).length;
});
await step("h264", async () => (await VideoEncoder.isConfigSupported({ codec: "avc1.42001f", width: 640, height: 360 })).supported);
await step("range", async () => { const r = await fetch("favicon.svg", { headers: { range: "bytes=0-3" } }); return [r.status, await r.text()]; });
const post = (cmd, args, body) => fetch("/__native/" + cmd, { method: "POST", headers: { "x-oxi-args": encodeURIComponent(JSON.stringify(args)) }, body });
const N = 120 * 1024 * 1024;
const big = new Uint8Array(N); for (let i = 0; i < N; i += 4096) big[i] = i / 4096;
const same = async (id) => { const b = new Uint8Array(await (await post("file.read", { id })).arrayBuffer()); if (b.length !== N) return "length " + b.length; for (let i = 0; i < N; i += 4096) if (b[i] !== big[i]) return "differs at " + i; return true; };
for (const [name, body] of [["bufferBody", big], ["blobBody", new Blob([big])], ["fileBody", new File([big], "f")]]) {
  await step(name, async () => {
    const t = performance.now();
    const g = await (await post("file.save-as", { name: name + ".bin" }, body)).json();
    const up = performance.now() - t; const ok = await same(g.id);
    return { size: g.size, ok, upMs: Math.round(up), downMs: Math.round(performance.now() - t - up) };
  });
}
await step("abort", async () => { const c = new AbortController(); const p = fetch("engine/manifest.json", { signal: c.signal }).catch((e) => e.name); c.abort(); return p; });
await step("outside", async () => [(await fetch("/%2e%2e/%2e%2e/etc/passwd")).status, (await fetch("/_headers")).status]);
out.confirm = confirm("x");
return out;
