#!/usr/bin/env node
// Offline and install check for the web app. Stages the live site like a deploy (hashed engine, stamped service
// worker), serves it with the headers from _headers, then:
//
//   1. first visit online: the service worker installs and caches the whole shell, the page is cross-origin isolated
//   2. online: visits 12 tool pages (two of them editors), runs 3 engine tools (a PDF compress, a PDF clean, a zstd archive),
//      and opens an audio tool whose module is only prefetched (never run)
//   3. headers: hashed engine files are immutable, the manifest and the app revalidate, wasm has the right type
//   4. OFFLINE (CDP Network.emulateNetworkConditions offline on the page and the workers, and a counter on the server
//      that must see no request): reload, open 10 tools (+ 2 editors), run the 3 cached engine tools and the prefetched
//      one with real output checks; a tool whose module was never downloaded explains that, plainly, and does not run
//   5. updates: a new deploy shows "New version" while the page keeps running the old build; Reload switches to
//      the new build and deletes the old cache; a second deploy that the visitor ignores is applied on the next load
//   6. install: manifest icons (every size, maskable, monochrome), theme colours, shortcuts that point at real tools,
//      file handlers; a file shared to the app (share_target) and a file opened with the app (launchQueue) land in the
//      home flow with the right tool suggestions
//
//   node site/scripts/dev/offline-check.mjs [--keep] [--site <staged dir>]
// Chrome always runs with --mute-audio.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropFileJs, launchChrome, mkPdf, siteDir, stageSite, startServer } from './perf-lib.mjs';

const args = process.argv.slice(2);
const KEEP = args.includes('--keep');
const ONLY = (() => { const i = args.indexOf('--only'); return i >= 0 ? String(args[i + 1] || '') : ''; })(); // e.g. --only 5 (section 1 always runs)
const want = (n) => !ONLY || ONLY.split(',').includes(String(n));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-offline-'));
const live = path.join(tmp, 'live'); // the folder the server serves; "deploys" overwrite it
const srcA = path.join(tmp, 'srcA');

let pass = 0, fail = 0;
const failures = [];
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log(`  ok   ${msg}`); } else { fail++; failures.push(msg); console.log(`  FAIL ${msg}${extra !== undefined ? `  -> ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); }
};
const section = (t) => console.log(`\n${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The site with a marker line appended to offline.js, so a build is recognisable in the page (window.__oxiMark). */
function srcWithMark(dest, mark) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(siteDir)) {
    if (e === 'engine' || e === 'node_modules' || e.endsWith('.md')) continue;
    fs.cpSync(path.join(siteDir, e), path.join(dest, e), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  }
  fs.appendFileSync(path.join(dest, 'offline.js'), `\nwindow.__oxiMark = ${JSON.stringify(mark)};\n`);
  return dest;
}
const deploy = (mark) => {
  const src = srcWithMark(path.join(tmp, `src-${mark}`), mark);
  // Stage into a sibling, then swap file by file into `live` so the server never serves a half-written tree.
  const next = path.join(tmp, `stage-${mark}`);
  stageSite(next, { src: src });
  fs.cpSync(next, live, { recursive: true, force: true });
  fs.rmSync(next, { recursive: true, force: true });
  fs.rmSync(src, { recursive: true, force: true });
};

// A WAV (1 s of silence, 8 kHz mono 16-bit) for the audio tool.
const mkWav = () => {
  const n = 8000;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
};
const mkText = () => Buffer.from('hello oxibench '.repeat(400), 'utf8');

let server = null;
let browser = null;
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log(`failed:\n  - ${failures.join('\n  - ')}`);
};

async function main() {
  console.log('staging the site like a deploy…');
  deploy('A');
  server = await startServer(live, { compress: true });
  browser = await launchChrome();
  let page = await browser.newPage({ width: 1280, height: 900, metrics: false });
  const base = server.url;
  const HOME = `${base}?mode=simple`;
  let ev = page.ev;

  // Helpers bound to the page.
  const hookBlobs = () => ev(`(() => { if (window.__blobs) { window.__blobs.length = 0; return; } window.__blobs = []; const o = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { try { window.__blobs.push(b); } catch (e) {} return o(b); }; })()`);
  const blobHead = () => ev(`(async () => { const out = []; for (const b of window.__blobs) { const u = new Uint8Array(await b.slice(0, 8).arrayBuffer()); out.push({ type: b.type, size: b.size, head: [...u].map((x) => x.toString(16).padStart(2, '0')).join('') }); } return out; })()`);
  const openTool = async (id, { timeout = 15000 } = {}) => {
    await ev(`window.OXI_SHELL.go('#/t/${id}')`);
    await page.waitFor(`(() => { const c = window.OXI_SHELL.current(); return c && c.view === 'tool' && c.tool && c.tool.id === '${id}' && !!document.querySelector('.sx-wb, .sx-editor-mount'); })()`, { timeout });
    await sleep(150);
    return ev(`(() => ({ err: !!document.querySelector('.sx-editor-mount .sx-msg--err, .sx-edskel.sx-msg--err'), title: (document.querySelector('h1') || {}).textContent || '' }))()`);
  };
  const runEngineTool = async (id, name, type, buf, expect) => {
    await openTool(id);
    await hookBlobs();
    await page.waitFor(`!!document.querySelector('.sx-th')`);
    await ev(dropFileJs(name, type, buf));
    await page.waitFor(`(() => { const b = document.querySelector('.sx-act--rail'); return b && !b.disabled; })()`, { timeout: 10000 });
    await ev(`document.querySelector('.sx-act--rail').click()`);
    const res = await page.waitFor(`(() => { const n = document.querySelector('.sx-wb__res .sx-res__name'); return n ? n.textContent : false; })()`, { timeout: 90000 }).catch(() => null);
    const status = res ? '' : await ev(`(document.querySelector('.sx-status') || {}).innerText || ''`);
    const heads = await blobHead();
    return { res, status, heads, expectOk: res ? expect(res, heads) : false };
  };

  /* ================================================================ 1. first visit */
  section('1. first visit: install, precache, isolation');
  await page.goto(HOME);
  const sw = await page.waitFor(`navigator.serviceWorker.ready.then((r) => r.active && r.active.state === 'activated' ? 'activated' : false)`, { timeout: 20000 }).catch(() => false);
  ok(sw === 'activated', 'service worker is active after the first visit', sw);
  // Wait until the precache is complete (the worker is installed only when every file is cached).
  const swText = await (await fetch(`${base}coi-sw.js`)).text();
  const build = (/const BUILD = "([0-9a-f]+)"/.exec(swText) || [])[1];
  const precache = JSON.parse((/const PRECACHE = (\[[^\]]*\])/.exec(swText) || [])[1] || '[]');
  ok(/^[0-9a-f]{12}$/.test(build || ''), `coi-sw.js is stamped with a build id (${build})`);
  ok(precache.length > 30 && precache.includes('index.html') && precache.includes('simple.js') && precache.includes('engine/manifest.json') && precache.includes('offline.js'), `precache list has the shell (${precache.length} files)`);
  ok(!precache.some((f) => f.startsWith('engine/modules/') || /^editors\/(?!loader)/.test(f)), 'precache leaves out engine modules and editors');
  await page.waitFor(`caches.keys().then((k) => k.includes('oxibench-shell-${build}'))`, { timeout: 20000 }).catch(() => false);
  const cached = await ev(`caches.open('oxibench-shell-${build}').then((c) => c.keys()).then((k) => k.map((r) => new URL(r.url).pathname.slice(1)))`);
  const missing = precache.filter((f) => !cached.includes(f));
  ok(missing.length === 0, 'every precached file is in the cache', missing.slice(0, 5));
  ok(await ev('window.crossOriginIsolated') === true, 'page is cross-origin isolated (COOP/COEP)');
  await page.goto(HOME); // now controlled
  ok(await ev('!!navigator.serviceWorker.controller') === true, 'the second load is controlled by the worker');
  const reqsBefore = server.mark();
  await page.goto(HOME);
  await sleep(500);
  const warmReqs = server.since(reqsBefore).filter((e) => !/coi-sw\.js$/.test(e.path));
  ok(warmReqs.length === 0, 'a repeat visit makes no network request for the app (only the worker update check)', warmReqs.map((e) => e.path).slice(0, 6));
  ok(await ev(`document.documentElement.classList.contains('sx-ready')`) === true, 'the app renders from the cache');

  /* ================================================================ 2. online: tools, engines */
  let SOME_TOOLS = [];
  if (want(2) || want(4)) SOME_TOOLS = await ev(`(() => { const all = window.OXI_SHELL.tools.filter((t) => !String(t.kind || '').startsWith('editor:')); const pick = []; const step = Math.max(1, Math.floor(all.length / 14)); for (let i = 0; i < all.length && pick.length < 14; i += step) pick.push(all[i].id); return pick; })()`);
  const EDITORS = ['image-editor', 'audio-editor'];
  const visitedOnline = [];
if (want(2)) {
  section('2. online: visit tools, run engine tools, prefetch');
  for (const id of [...SOME_TOOLS.slice(0, 10), ...EDITORS]) {
    try { const r = await openTool(id, { timeout: 25000 }); if (!r.err) visitedOnline.push(id); } catch (e) { ok(false, `open ${id} online`, e.message); }
  }
  ok(visitedOnline.length === 12, `12 tool pages open online, two of them editors (${visitedOnline.length})`);
  const E1 = await runEngineTool('pdf-compress', 'a.pdf', 'application/pdf', mkPdf(3), (n, h) => /\.pdf$/.test(n) && h.some((x) => x.head.startsWith('255044462d')));
  ok(E1.expectOk, 'online: Compress PDF produces a PDF', E1);
  const E2 = await runEngineTool('pdf-strip', 'b.pdf', 'application/pdf', mkPdf(2), (n, h) => /\.pdf$/.test(n) && h.some((x) => x.head.startsWith('255044462d')));
  ok(E2.expectOk, 'online: Clean PDF produces a PDF', E2);
  const E3 = await runEngineTool('zstd-compress', 'c.txt', 'text/plain', mkText(), (n) => /\.(zst|tar\.zst|tzst)$/.test(n));
  ok(E3.expectOk, 'online: Zstandard compress produces an archive', E3);
  // Prefetch: opening a tool fetches its module at idle priority; the tool is never run online.
  await openTool('audio-info');
  const prefetched = await page.waitFor(`window.OXI_OFFLINE.cachedModules().then((n) => n.some((x) => /^oxi_audio_bg\\..*\\.wasm$/.test(x)))`, { timeout: 40000 }).catch(() => false);
  ok(prefetched, 'opening Audio info prefetched the audio engine into the engine cache (without running it)');
  const engineFiles = await ev('window.OXI_OFFLINE.cachedModules()');
  ok(engineFiles.some((x) => /^oxi_pdf_bg\..*\.wasm$/.test(x)) && engineFiles.some((x) => /^oxi_archive_bg\..*\.wasm$/.test(x)), 'the pdf and archive modules are in the engine cache', engineFiles);
  ok(!engineFiles.some((x) => /^oxi_all_/.test(x)), 'the 15 MB all-in-one module was not prefetched', engineFiles);

}

    /* ================================================================ 3. headers */
if (want(3)) {
  section('3. headers (as the host sends them)');
  const head = async (p) => { const r = await fetch(`${base}${p}`, { headers: { 'accept-encoding': 'br' } }); return { h: r.headers, status: r.status }; };
  const manifest = JSON.parse(await (await fetch(`${base}engine/manifest.json`)).text());
  const pdfMod = manifest.modules.find((m) => m.name === 'pdf');
  ok(/\.[0-9a-f]{10}\.wasm$/.test(pdfMod.wasm), `engine modules have content hashes in their names (${pdfMod.wasm})`);
  const w = await head(`engine/${pdfMod.wasm}`);
  ok(/immutable/.test(w.h.get('cache-control') || '') && /max-age=31536000/.test(w.h.get('cache-control') || ''), 'hashed wasm is immutable for a year', w.h.get('cache-control'));
  ok(w.h.get('content-type') === 'application/wasm', 'wasm is served as application/wasm', w.h.get('content-type'));
  ok(w.h.get('content-encoding') === 'br', 'wasm is compressed on the wire (brotli)', w.h.get('content-encoding'));
  const gj = await head(`engine/${pdfMod.js}`);
  ok(/immutable/.test(gj.h.get('cache-control') || ''), 'hashed glue js is immutable', gj.h.get('cache-control'));
  const fontPack = await head(manifest.fonts ? `engine/${manifest.fonts.file}` : 'engine/manifest.json');
  ok(/immutable/.test(fontPack.h.get('cache-control') || ''), 'the content-hashed font pack is immutable', fontPack.h.get('cache-control'));
  ok(/no-cache/.test((await head('engine/manifest.json')).h.get('cache-control') || ''), 'engine/manifest.json is revalidated');
  ok(/no-cache/.test((await head('coi-sw.js')).h.get('cache-control') || ''), 'coi-sw.js is revalidated');
  ok(/no-cache/.test((await head('')).h.get('cache-control') || ''), 'the page is revalidated');
  const cspH = (await head('')).h.get('content-security-policy') || '';
  ok(/worker-src 'self'/.test(cspH) && !/unsafe-eval'/.test(cspH.replace(/wasm-unsafe-eval/g, '')), 'CSP still allows the worker and no script eval');

}

    /* ================================================================ 4. offline */
if (want(4)) {
  section('4. offline');
  await openTool('pdf-compress'); // leave a tool open so a failed reload cannot hide behind the previous state
  const marker = server.mark();
  await browser.setNetwork({ offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await sleep(300);
  const probe = await ev(`fetch('./never-visited-' + Date.now() + '.txt').then((r) => r.status + ' ' + (r.headers.get('x-oxi-offline') || ''), (e) => 'error')`);
  ok(/^(503 1|error)/.test(probe), 'with the network off, an unknown file fails fast (worker answers offline)', probe);
  page.errors.length = 0;
  await page.goto(HOME);
  ok(await ev(`document.documentElement.classList.contains('sx-ready')`) === true, 'reload while offline: the app renders from the cache');
  ok(await ev(`document.documentElement.hasAttribute('data-offline')`) === true, 'html[data-offline] is set');
  ok(await ev(`!!document.querySelector('#sx-title')`) === true, 'home page content is there');
  const offlineOpened = [];
  for (const id of [...SOME_TOOLS.slice(0, 10), ...EDITORS]) {
    try {
      const r = await openTool(id, { timeout: 20000 });
      if (!r.err) offlineOpened.push(id); else ok(false, `open ${id} offline (editor error)`);
    } catch (e) { ok(false, `open ${id} offline`, e.message); }
  }
  ok(offlineOpened.length === 12, `10 tool pages and 2 editors open offline (${offlineOpened.length}): ${offlineOpened.join(', ')}`);
  // New tools never visited online still render (the shell has every tool page).
  const fresh = await ev(`(() => { const all = window.OXI_SHELL.tools.filter((t) => !String(t.kind || '').startsWith('editor:')).map((t) => t.id); return all.slice(-3); })()`);
  let freshOk = 0;
  for (const id of fresh) { try { await openTool(id); freshOk++; } catch (e) { ok(false, `open never-visited tool ${id} offline`, e.message); } }
  ok(freshOk === fresh.length, `tools never opened before also open offline (${fresh.join(', ')})`);
  const O1 = await runEngineTool('pdf-compress', 'a.pdf', 'application/pdf', mkPdf(3), (n, h) => /\.pdf$/.test(n) && h.some((x) => x.head.startsWith('255044462d')));
  ok(O1.expectOk, 'offline: Compress PDF runs and produces a PDF', O1);
  const O2 = await runEngineTool('pdf-strip', 'b.pdf', 'application/pdf', mkPdf(2), (n, h) => /\.pdf$/.test(n) && h.some((x) => x.head.startsWith('255044462d')));
  ok(O2.expectOk, 'offline: Clean PDF runs and produces a PDF', O2);
  const O3 = await runEngineTool('zstd-compress', 'c.txt', 'text/plain', mkText(), (n) => /\.(zst|tar\.zst|tzst)$/.test(n));
  ok(O3.expectOk, 'offline: Zstandard compress runs and produces an archive', O3);
  const O4 = await runEngineTool('audio-info', 'silence.wav', 'audio/wav', mkWav(), (n) => !!n);
  ok(/^Done/.test(O4.status || '') && !/error|failed/i.test(O4.status || ''), 'offline: Audio info runs with a module that was only prefetched', O4);
  // A tool whose module was never downloaded: a clear message, no run, no request.
  const UNCACHED = await ev(`(async () => { for (const t of window.OXI_SHELL.tools) { if (!/^video-/.test(t.id)) continue; const i = await window.OXI_OFFLINE.moduleFor(t.id); if (i && i.cached === false) return t.id; } return null; })()`);
  ok(!!UNCACHED, `a tool whose engine module was never downloaded exists (${UNCACHED})`);
  await openTool(UNCACHED);
  await sleep(1500);
  const note1 = await ev(`[...document.querySelectorAll('.sx-toast__t')].map((e) => e.textContent).join(' | ')`);
  ok(/offline/i.test(note1) && /engine/i.test(note1) && /downloaded/i.test(note1), 'offline: a tool whose engine was never downloaded says so when it opens', note1);
  await ev(`document.querySelectorAll('.sx-toast__x').forEach((b) => b.click())`);
  await sleep(400);
  await ev(dropFileJs('x.mp4', 'video/mp4', Buffer.from('\u0000\u0000\u0000\u0018ftypmp42 not a real video')));
  // Trim stays off until there is something to cut, so give it a start time.
  await ev(`(() => { const f = [...document.querySelectorAll('.sx-sec--opts input')].find((i) => i.placeholder === 'e.g. 1:23.5'); if (f) { f.value = '1'; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
  await page.waitFor(`(() => { const b = document.querySelector('.sx-act--rail'); return b && !b.disabled; })()`, { timeout: 10000 }).catch(() => false);
  await ev(`document.querySelector('.sx-act--rail').click()`);
  await sleep(700);
  const note2 = await ev(`[...document.querySelectorAll('.sx-toast__t')].map((e) => e.textContent).join(' | ')`);
  const ran = await ev(`!!document.querySelector('.sx-wb__res .sx-res__name')`);
  ok(/offline/i.test(note2) && /Connect once/i.test(note2) && !ran, 'offline: pressing Run on it explains what to do instead of failing', note2);
  const offlineHits = server.since(marker);
  // The browser's own service-worker update check (coi-sw.js) is not made by the page or the worker and ignores the emulation.
  const appHits = offlineHits.filter((e) => !/\/coi-sw\.js$/.test(e.path));
  ok(appHits.length === 0, 'the server saw no request from the app while offline', appHits.map((e) => e.path).slice(0, 6));
  const bad = page.errors.filter((e) => !/Failed to load resource|net::ERR|offline/i.test(e));
  ok(bad.length === 0, 'no console errors while offline', bad.slice(0, 3));
  await browser.setNetwork(null);
  await sleep(300);

}

    /* ================================================================ 5. updates */
if (want(5)) {
  section('5. updates');
  await page.goto(HOME);
  ok(await ev('window.__oxiMark') === 'A', 'page runs build A');
  const keysA = await ev('caches.keys()');
  ok(keysA.includes(`oxibench-shell-${build}`) && keysA.includes('oxibench-engine-v1'), 'caches: shell for A, engine', keysA);
  // Deploy build B. The page keeps running A until the visitor reloads.
  deploy('B');
  await ev(`navigator.serviceWorker.getRegistration().then((r) => r.update())`);
  const toast = await page.waitFor(`(() => { const t = [...document.querySelectorAll('.sx-toast')].find((e) => /new version/i.test(e.textContent)); return t ? t.textContent : false; })()`, { timeout: 30000 }).catch(() => false);
  ok(!!toast, 'a new deploy shows "New version available" with a Reload action', toast);
  ok(await ev('window.__oxiMark') === 'A', 'the open page still runs build A (consistent files until Reload)');
  const stillA = await ev(`fetch('offline.js').then((r) => r.text()).then((t) => /__oxiMark = "A"/.test(t))`);
  ok(stillA, 'files requested by the open page still come from build A');
  const buildB = (/const BUILD = "([0-9a-f]+)"/.exec(await (await fetch(`${base}coi-sw.js`)).text()) || [])[1];
  ok(buildB && buildB !== build, `build B has a different id (${buildB})`);
  await ev(`[...document.querySelectorAll('.sx-toast__act')].find((b) => /reload/i.test(b.textContent)).click()`);
  const markB = await page.waitFor(`window.__oxiMark === 'B'`, { timeout: 30000 }).catch(() => false);
  ok(markB, 'Reload switches the page to build B');
  const keysB = await ev('caches.keys()');
  ok(keysB.includes(`oxibench-shell-${buildB}`) && !keysB.includes(`oxibench-shell-${build}`), 'the old build cache is deleted', keysB);
  ok(keysB.includes('oxibench-engine-v1') && (await ev('window.OXI_OFFLINE.cachedModules()')).length >= 3, 'engine modules survive an update (same content hashes)');
  // Deploy C and ignore the toast: the next load applies it without asking.
  await ev(`sessionStorage.removeItem('oxi-sw-reload')`);
  deploy('C');
  await ev(`navigator.serviceWorker.getRegistration().then((r) => r.update())`);
  await page.waitFor(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`, { timeout: 30000 }).catch(() => false);
  ok(await ev('window.__oxiMark') === 'B', 'still on B while C waits');
  // The next visit: the tab is closed and the app is opened again. The waiting worker takes over (the browser's own
  // rule: no page uses the old one any more), so build C runs without anyone clicking anything.
  await page.close();
  page = await browser.newPage({ width: 1280, height: 900, metrics: false });
  ev = page.ev;
  await page.goto(HOME);
  const markC = await page.waitFor(`window.__oxiMark === 'C'`, { timeout: 30000 }).catch(() => false);
  ok(markC, 'ignoring the toast does not trap anyone: the next visit runs build C');
  const keysC = await page.ev('caches.keys()');
  ok(keysC.filter((k) => k.startsWith('oxibench-shell-')).length === 1, 'exactly one shell cache remains', keysC);

}

    /* ================================================================ 6. install */
if (want(6)) {
  section('6. install: manifest, icons, shortcuts, files');
  const mf = JSON.parse(await (await fetch(`${base}manifest.webmanifest`)).text());
  const sizes = new Set(mf.icons.filter((i) => i.purpose === 'any' && i.type === 'image/png').map((i) => i.sizes));
  ok(['48x48', '72x72', '96x96', '128x128', '144x144', '152x152', '192x192', '256x256', '384x384', '512x512'].every((s) => sizes.has(s)), 'icons in every size (48 to 512)', [...sizes]);
  ok(mf.icons.some((i) => i.purpose === 'maskable' && i.sizes === '192x192') && mf.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'), 'maskable icons at 192 and 512');
  ok(mf.icons.some((i) => i.purpose === 'monochrome'), 'a monochrome icon for themed launchers');
  const dims = await ev(`Promise.all(${JSON.stringify(mf.icons.filter((i) => i.type === 'image/png').map((i) => i.src))}.map(async (s) => { const r = await fetch(s); const b = await createImageBitmap(await r.blob()); return [s, r.status, b.width, b.height]; }))`);
  const wrong = dims.filter(([s, st, w, h]) => st !== 200 || (s.match(/-(\d+)\.png/) && (w !== Number(s.match(/-(\d+)\.png/)[1]) || h !== w)));
  ok(wrong.length === 0, 'every manifest icon exists with the size it claims', wrong);
  ok(mf.display === 'standalone' && mf.start_url && mf.scope && mf.id, 'display standalone, id, start_url and scope are set');
  const metas = await ev(`[...document.querySelectorAll('meta[name=theme-color]')].map((m) => [m.media, m.content])`);
  ok(metas.some((m) => /dark/.test(m[0])) && metas.some((m) => /light/.test(m[0])), 'theme-color for light and dark', metas);
  ok(mf.theme_color && mf.background_color, 'manifest theme and background colours');
  const toolIds = new Set(await ev(`window.OXI_SHELL.tools.map((t) => t.id)`));
  const sc = mf.shortcuts.map((s) => ({ name: s.name, id: (/#\/t\/([^/?]+)/.exec(s.url) || [])[1] }));
  ok(sc.length >= 4 && sc.every((s) => toolIds.has(s.id)), 'every shortcut opens a real tool', sc);
  ok(mf.file_handlers.length >= 6 && mf.file_handlers.some((f) => f.accept['application/pdf']) && mf.file_handlers.some((f) => Object.keys(f.accept).some((k) => /^image\//.test(k))), `file handlers declared (${mf.file_handlers.length})`);
  ok(mf.share_target && mf.share_target.method === 'POST' && mf.share_target.params.files && mf.share_target.params.files[0].accept.length > 3, 'share_target takes files by POST');

  // Shared file: POST to the share target (what the OS share sheet does), then the page at #/shared.
  await page.goto(HOME);
  await page.waitFor(`!!navigator.serviceWorker.controller`);
  const pdfB64 = mkPdf(2).toString('base64');
  const shareRes = await ev(`(async () => { const fd = new FormData(); fd.append('files', new File([Uint8Array.from(atob(${JSON.stringify(pdfB64)}), (c) => c.charCodeAt(0))], 'shared.pdf', { type: 'application/pdf' })); const r = await fetch('./share-target', { method: 'POST', body: fd, redirect: 'manual' }); return r.type; })()`);
  ok(shareRes === 'opaqueredirect', 'POST to share-target is answered by the worker with a redirect', shareRes);
  await ev(`location.hash = '#/shared'`);
  const sharedShown = await page.waitFor(`(() => { const t = document.body.innerText; return /shared\\.pdf/.test(t) ? t : false; })()`, { timeout: 10000 }).catch(() => false);
  ok(!!sharedShown, 'a shared file arrives in the home file flow');
  ok(/Compress PDF/i.test(await ev('document.body.innerText')), 'and the right tools are suggested for it (Compress PDF)');
  ok(await ev(`caches.open('oxibench-share').then((c) => c.keys()).then((k) => k.length)`) === 0, 'the shared copy is removed from the share cache once read');

  // Opened with the app (file_handlers): launchQueue.
  const page2 = await browser.newPage({ width: 1280, height: 900, metrics: false });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer(fn) { window.__lq = fn; } } });` }, page2.sessionId);
  await page2.goto(HOME);
  await page2.waitFor(`typeof window.__lq === 'function'`, { timeout: 10000 }).catch(() => false);
  await page2.ev(`window.__lq({ files: [{ getFile: async () => new File([Uint8Array.from(atob(${JSON.stringify(pdfB64)}), (c) => c.charCodeAt(0))], 'opened.pdf', { type: 'application/pdf' }) }] })`);
  const openedShown = await page2.waitFor(`/opened\\.pdf/.test(document.body.innerText)`, { timeout: 10000 }).catch(() => false);
  ok(openedShown, 'a file opened with the installed app (launchQueue) appears in the home flow');
  ok(/Compress PDF/i.test(await page2.ev('document.body.innerText')), 'with the right tools suggested for it');
  await page2.close();
  const fatal = page.errors.filter((e) => !/Failed to load resource|net::ERR/i.test(e));
  ok(fatal.length === 0, 'no console errors during the run', fatal.slice(0, 3));
}
}

try {
  await main();
} catch (err) {
  fail++;
  failures.push(`crashed: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join(' ') : err}`);
  console.log(`  FAIL crashed: ${err && err.stack ? err.stack : err}`);
} finally {
  try { if (browser) await browser.close(); } catch { /* gone */ }
  try { if (server) await server.close(); } catch { /* gone */ }
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true }); else console.log(`kept ${tmp}`);
  summary();
  process.exit(fail ? 1 : 0);
}
