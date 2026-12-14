/* Oxibench · cross-origin isolation for hosts that cannot set headers (GitHub Pages).
 *
 * Registered by simple-engine-wasm.js the first time an engine tool is opened on a
 * page that is not cross-origin isolated. From the next page load on it adds
 * COOP/COEP/CORP to same-origin responses, which makes `crossOriginIsolated` true
 * and lets the engine cancel a run through a SharedArrayBuffer instead of
 * restarting its worker. Without it everything still works; cancel is just slower.
 * Cross-origin requests are not touched. Nothing is cached. Self-written, no deps.
 */
"use strict";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  event.respondWith((async () => {
    const res = await fetch(req);
    // Opaque, redirected and error responses pass through unchanged.
    if (res.status === 0 || res.type === "opaqueredirect") return res;
    const headers = new Headers(res.headers);
    if (!headers.has("Cross-Origin-Opener-Policy")) headers.set("Cross-Origin-Opener-Policy", "same-origin");
    if (!headers.has("Cross-Origin-Embedder-Policy")) headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    if (!headers.has("Cross-Origin-Resource-Policy")) headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  })());
});
