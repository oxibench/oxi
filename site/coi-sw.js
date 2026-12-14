/* Oxibench · service worker: offline app shell and cross-origin isolation.
 *
 * Registered by boot.js on every page load (and by simple-engine-wasm.js).
 *
 * 1. Offline. Same-origin GET requests go to the network first; each good response is
 *    copied into the cache, and when the network fails the cached copy is served. So the
 *    page, its scripts and every engine module the user has already run keep working
 *    with no connection, and an online visit always gets the current files (the HTTP
 *    cache and ETags keep that cheap). The app shell is cached on install so an installed
 *    app opens offline even before any tool was used. Model files never pass through
 *    here: the page keeps them in the Origin Private File System itself.
 * 2. Cross-origin isolation for hosts that cannot set headers (GitHub Pages): COOP, COEP
 *    and CORP are added to same-origin responses that lack them, which makes
 *    `crossOriginIsolated` true from the next load on, so the engine can cancel a run
 *    through a SharedArrayBuffer. Cloudflare Pages already sends them (site/_headers).
 *
 * Cross-origin requests are not touched. Self-written, no dependencies.
 */
"use strict";

const CACHE = "oxibench-v1";
const SHELL = [
  "./", "index.html", "styles.css", "simple.css", "boot.js", "app.js", "simple.js",
  "simple-catalog.js", "simple-engines-media.js", "simple-engines-text.js",
  "simple-engines-pdf.js", "simple-engine-wasm.js", "engine-worker.js", "engine-fetch.js",
  "favicon.svg", "icon-192.png", "icon-512.png", "manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One missing file must not stop the worker from installing.
    await Promise.all(SHELL.map((u) => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

function isolate(res) {
  // Opaque, redirected and error responses pass through unchanged.
  if (res.status === 0 || res.type === "opaqueredirect") return res;
  const headers = new Headers(res.headers);
  if (!headers.has("Cross-Origin-Opener-Policy")) headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (!headers.has("Cross-Origin-Embedder-Policy")) headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  if (!headers.has("Cross-Origin-Resource-Policy")) headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  // Range requests (media seeking) go straight to the network.
  if (req.headers.has("range")) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Query strings (?mode=advanced, ?tool=...) do not change the files.
    const key = url.origin + url.pathname;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === "basic") {
        cache.put(key, res.clone()).catch(() => {});
      }
      return isolate(res);
    } catch (err) {
      const hit = (await cache.match(key)) || (req.mode === "navigate" ? await cache.match(new URL("./", self.location).href) : undefined);
      if (hit) return isolate(hit);
      throw err;
    }
  })());
});
