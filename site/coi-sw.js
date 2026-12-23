/* Oxibench · service worker: offline app, fast repeat visits, updates, cross-origin isolation, share target.
 *
 * Registered by boot.js after load (and by simple-engine-wasm.js). Scope: the folder it is served from.
 *
 * 1. App shell (cache "oxibench-shell-<BUILD>"). The deploy script (site/scripts/stage-engine.mjs) stamps BUILD, a hash
 *    of every shipped file, and PRECACHE, the files the first screen and every tool page need. On install the worker
 *    caches all of them, or fails and tries again at the next update check: a build is never half cached. Fetches are
 *    answered from that cache first, so a repeat visit makes no network request for the app, and every tool page works
 *    with the network off. Files that are not precached (the editors in editors/*, their fonts, anything lazy) are
 *    fetched once, then cached in the same versioned cache. Navigations to the app's own addresses (/, /merge-pdf) get
 *    index.html, and simple.js shows the view the address names; a deeper path or a file goes to the server.
 *    Unstamped (BUILD "dev", a plain checkout): network first, cache as the fallback, so edits show at once.
 * 2. Updates. A new deploy changes coi-sw.js, so the browser installs the new worker next to the old one and keeps it
 *    waiting: the open page keeps a consistent set of files. boot.js shows "New version, reload"; on Reload (or on the
 *    next load, when nothing was touched yet) the page sends SKIP_WAITING, the new worker activates, deletes the old
 *    shell cache and the page reloads. Nobody is stuck on old code: the old worker never serves a newer build's files.
 * 3. Engine (cache "oxibench-engine-v1"). The WebAssembly modules, their glue and the font pack have content hashes in
 *    their names (stage-engine.mjs), so a cached copy is never stale. They are NOT precached (the modules are 5 to 25 MB
 *    each): the first run of a tool downloads its module, which is then cached for good and runs offline. A request
 *    with `X-Oxi-Prefetch: 1` (offline.js, when a tool opens) fills the cache without handing bytes to the page; a real
 *    request that arrives meanwhile waits for it instead of downloading twice. On activation, entries the new
 *    engine/manifest.json no longer names are deleted. Offline and not cached: 503 with `X-Oxi-Offline: 1`.
 * 4. Cross-origin isolation for hosts that cannot set headers (GitHub Pages): COOP, COEP and CORP are added to
 *    same-origin responses that lack them, so `crossOriginIsolated` is true from the next load on and the engine can
 *    cancel a run through a SharedArrayBuffer. Cloudflare sends them itself (site/_headers).
 * 5. Share target. The installed app receives files shared from other apps (manifest "share_target": POST
 *    ./share-target). The files go into the "oxibench-share" cache and the page opens at #/shared, where simple.js
 *    reads them, deletes them and shows them in the home file flow.
 *
 * Cross-origin requests are not touched. Model files never pass through here (the page keeps them in OPFS).
 * Self-written, no dependencies.
 */
"use strict";

const BUILD = "dev"; /*@stamp*/
const PRECACHE = null; /*@stamp*/

const DEV = BUILD === "dev";
const SHELL_CACHE = `oxibench-shell-${BUILD}`;
const ENGINE_CACHE = "oxibench-engine-v1";
const SHARE = "oxibench-share";
const LEGACY = ["oxibench-v2", "oxibench-v1"];
const SCOPE = new URL("./", self.location).href;
const INDEX = `${SCOPE}index.html`;
// A plain checkout has no stamp: cache the same set the stamped build lists, tolerating misses.
const DEV_SHELL = [
  "index.html", "styles.css", "simple.css", "convert.css", "boot.js", "offline.js", "app.js", "simple.js", "simple-catalog.js",
  "simple-engines-media.js", "simple-engines-text.js", "simple-engines-pdf.js", "simple-engine-wasm.js", "connect.js",
  "engine-worker.js", "engine-fetch.js", "shell/formats.js", "shell/palette.js", "editors/loader.js", "convert.js",
  "favicon.svg", "icon-192.png", "icon-512.png", "manifest.webmanifest", "engine/manifest.json",
  "engine/js/client.js", "engine/js/index.js", "engine/js/protocol.js", "engine/js/select.js",
  "engine/js/worker-core.js", "engine/js/worker.js",
];
// Content-hashed engine files: safe to keep forever (stage-engine.mjs names them; a plain checkout does not).
const HASHED = /\/engine\/(?:modules\/[^/]+\.[0-9a-f]{10}\.(?:wasm|wasm\.gz|js)|fonts\/[^/]+-[0-9a-f]{12,}\.pack)$/;
const ENGINE_PATH = /\/engine\/(?:modules|fonts)\/[^/]+$/;

const keyOf = (u) => u.origin + u.pathname;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const list = PRECACHE || DEV_SHELL;
    let failed = 0;
    await Promise.all(list.map(async (rel) => {
      try {
        // "no-cache" revalidates with the server: a file the page just downloaded costs a 304, not a second download.
        // index.html is fetched as "./": some hosts redirect /index.html to /.
        const res = await fetch(new Request(rel === "index.html" ? SCOPE : new URL(rel, SCOPE).href, { cache: "no-cache" }));
        if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`);
        await cache.put(new URL(rel, SCOPE).href, plain(res));
      } catch (err) {
        failed++;
      }
    }));
    // A stamped build is cached whole or not at all; the browser retries at the next update check.
    if (PRECACHE && failed) throw new Error(`oxibench ${BUILD}: ${failed} of ${list.length} files could not be cached`);
    // Dev always takes over at once. So does an upgrade from the old network-first worker (it had no stale-code risk).
    if (DEV || (await Promise.all(LEGACY.map((k) => caches.has(k)))).some(Boolean)) await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key === SHELL_CACHE || key === ENGINE_CACHE || key === SHARE) continue;
      if (key.startsWith("oxibench-shell-") || LEGACY.includes(key)) await caches.delete(key);
    }
    await self.clients.claim();
    await pruneEngine().catch(() => {});
  })());
});

self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type === "SKIP_WAITING") self.skipWaiting();
  else if (msg.type === "GET_BUILD" && event.source) event.source.postMessage({ type: "BUILD", build: BUILD, dev: DEV });
});

/** Delete engine files the shipped manifest no longer names (an old build's modules). */
async function pruneEngine() {
  if (DEV) return;
  const shell = await caches.open(SHELL_CACHE);
  const res = await shell.match(`${SCOPE}engine/manifest.json`);
  if (!res) return;
  const m = await res.json();
  const keep = new Set();
  for (const mod of m.modules || []) { keep.add(new URL(mod.js, `${SCOPE}engine/`).href); keep.add(new URL(mod.wasm, `${SCOPE}engine/`).href); }
  if (m.fonts && m.fonts.file) keep.add(new URL(m.fonts.file, `${SCOPE}engine/`).href);
  const cache = await caches.open(ENGINE_CACHE);
  for (const req of await cache.keys()) if (!keep.has(keyOf(new URL(req.url)))) await cache.delete(req);
}

/** A copy that is not marked `redirected`: the browser refuses to answer a navigation with a redirected response. */
function plain(res) {
  return res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
}

function isolate(res) {
  // Opaque, redirected and error responses pass through unchanged.
  if (res.status === 0 || res.type === "opaqueredirect") return res;
  const headers = new Headers(res.headers);
  if (!headers.has("Cross-Origin-Opener-Policy")) headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (!headers.has("Cross-Origin-Embedder-Policy")) headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  if (!headers.has("Cross-Origin-Resource-Policy")) headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const offlineMiss = (what) => new Response(`Offline: ${what} has not been downloaded on this device yet.`, {
  status: 503, statusText: "Offline", headers: { "Content-Type": "text/plain; charset=utf-8", "X-Oxi-Offline": "1", "Cache-Control": "no-store" },
});

async function receiveShare(req) {
  const home = new URL("./", self.location).href;
  try {
    const form = await req.formData();
    const cache = await caches.open(SHARE);
    for (const k of await cache.keys()) await cache.delete(k);
    let n = 0;
    for (const f of form.getAll("files")) {
      if (!f || typeof f === "string") continue;
      await cache.put(new Request(`${home}__share/${n++}`), new Response(f, { headers: { "content-type": f.type || "application/octet-stream", "x-oxi-name": encodeURIComponent(f.name || `shared-${n}`) } }));
    }
    if (!n) {
      const text = [form.get("title"), form.get("text"), form.get("url")].filter((v) => typeof v === "string" && v.trim()).join("\n");
      if (text) await cache.put(new Request(`${home}__share/0`), new Response(text, { headers: { "content-type": "text/plain", "x-oxi-name": "shared.txt" } }));
    }
  } catch (err) { /* nothing usable was shared; the page says so */ }
  return Response.redirect(`${home}#/shared`, 303);
}

/** An app navigation (the page itself or a tool's address, any query string) gets index.html. */
function isAppNavigation(req, url) {
  if (req.mode !== "navigate") return false;
  return /^(index\.html|[^./]*)$/.test(url.pathname.slice(new URL(SCOPE).pathname.length));
}

/* ------------------------------------------------------------------ shell and lazy files */
async function shellFetch(req, url) {
  const cache = await caches.open(SHELL_CACHE);
  const nav = isAppNavigation(req, url);
  const key = nav ? INDEX : keyOf(url);
  // Engine binaries never go in the shell cache (they have their own, and a plain checkout does not need them offline).
  const store = (res) => { if (res.ok && res.type === "basic" && !ENGINE_PATH.test(url.pathname)) cache.put(key, plain(res.clone())).catch(() => {}); };
  if (DEV) {
    try {
      const res = await fetch(req);
      store(res);
      return isolate(res);
    } catch (err) {
      const hit = await cache.match(key);
      if (hit) return isolate(hit);
      throw err;
    }
  }
  const hit = await cache.match(key);
  if (hit) return isolate(hit);
  try {
    // Not precached: an editor, its fonts, a file added to the folder. Fetched once, then kept for this build.
    const res = await fetch(req);
    store(res);
    return isolate(res);
  } catch (err) {
    return isolate(offlineMiss(url.pathname.split("/").pop() || "this file"));
  }
}

/* ------------------------------------------------------------------ engine modules and fonts */
const inflight = new Map(); // cache key -> Promise<void> that settles when the file is cached (or the attempt failed)

async function engineFetch(req, url) {
  if (!HASHED.test(url.pathname)) return shellFetch(req, url); // a plain checkout: network first
  const key = keyOf(url);
  const cache = await caches.open(ENGINE_CACHE);
  const hit = await cache.match(key);
  const prefetch = req.headers.get("x-oxi-prefetch") === "1";
  if (hit) return prefetch ? new Response(null, { status: 204 }) : isolate(hit);
  const pending = inflight.get(key);
  if (pending) {
    if (prefetch) return new Response(null, { status: 204 });
    // The same file is being fetched (a prefetch): wait for it instead of downloading it twice.
    await pending;
    const again = await cache.match(key);
    if (again) return isolate(again);
  }
  let done;
  const p = new Promise((r) => { done = r; });
  inflight.set(key, p);
  p.then(() => { if (inflight.get(key) === p) inflight.delete(key); });
  try {
    if (prefetch) {
      const res = await fetch(key, { credentials: "same-origin" });
      if (res.ok && res.type === "basic" && res.status === 200) await cache.put(key, res);
      return new Response(null, { status: res.ok ? 204 : res.status });
    }
    const res = await fetch(req);
    if (res.ok && res.type === "basic" && res.status === 200) {
      // The page gets the stream while it downloads; the waiters are released once the copy is stored.
      cache.put(key, res.clone()).catch(() => {}).finally(done);
      return isolate(res);
    }
    done();
    return isolate(res);
  } catch (err) {
    done();
    return prefetch ? new Response(null, { status: 504 }) : isolate(offlineMiss(url.pathname.split("/").pop() || "the engine"));
  } finally {
    if (prefetch) done();
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/share-target")) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  // Range requests (media seeking) go straight to the network.
  if (req.headers.has("range")) return;
  if (url.pathname.startsWith(new URL(SCOPE).pathname) === false) return;
  // Pages and answers of the server (server/worker.js) and the privacy page are not part of the offline app.
  if (/^(api|download|stats|privacy)(\/|\.html$|$)/.test(url.pathname.slice(new URL(SCOPE).pathname.length))) return;
  event.respondWith(ENGINE_PATH.test(url.pathname) ? engineFetch(req, url) : shellFetch(req, url));
});
