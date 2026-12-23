#!/usr/bin/env node
// Performance check for the web app: prints the metrics and fails when over budget.
//
//   node site/scripts/dev/perf-check.mjs                    # stage the live site into a temp dir, serve it like Cloudflare, measure
//   node site/scripts/dev/perf-check.mjs --site <dir>       # measure a folder as it is (no staging): e.g. a saved copy, "before"
//   node site/scripts/dev/perf-check.mjs --runs 5 --json    # more runs (median), machine-readable summary
//   node site/scripts/dev/perf-check.mjs --no-fail          # print only
//
// Conditions (a mid-range laptop): 4x CPU slowdown, DevTools "Fast 4G" (9 Mbps down, 1.5 Mbps up, 60 ms RTT),
// brotli on the wire, the headers from the folder's _headers, headless Chrome for Testing, --mute-audio.
//
// Measured, each as the median of --runs fresh runs:
//   cold load   `/?mode=simple` with an empty profile (no HTTP cache, no service worker): FCP, LCP, CLS, TBT,
//               bytes on the wire and JS bytes, requests, and what the service worker fetches in the background after load
//   warm load   the same URL again once the service worker is active: the same metrics
//   route open  home -> #/t/pdf-compress inside the app, until the drop zone is on screen
//   cold pages  four pages people land on from a search (a tool, a category, an editor, a conversion on a phone),
//               once each; CLS < 0.1 there, Google's "good"
//   engine      press Run on Compress PDF (a 3-page generated PDF) until the result is listed:
//               with the module not yet downloaded ("cold module") and with it cached ("warm module")
//
// Budgets (cold and warm): LCP < 2000 ms, TBT < 200 ms, CLS < 0.05; warm LCP < 1000 ms; app ready (simple.js rendered)
// < 2500 ms cold, < 1200 ms warm; engine warm module < 2500 ms.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FAST_4G, fmtKB, fmtMs, launchChrome, median, mkPdf, dropFileJs, siteDir, stageSite, startServer, sumBytes, totalBlockingTime,
} from './perf-lib.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const RUNS = Number(opt('--runs', 3));
const NOFAIL = args.includes('--no-fail');
const JSON_OUT = args.includes('--json');
const CPU = Number(opt('--cpu', 4));
const NET = args.includes('--no-throttle') ? null : { offline: false, ...FAST_4G };
const BUDGET = { lcp: 2000, tbt: 200, cls: 0.05, warmLcp: 1000, ready: 2500, warmReady: 1200, engineWarm: 2500 };

const say = (...a) => { if (!JSON_OUT) console.log(...a); else console.error(...a); };

let root = opt('--site', null);
let tmp = null;
if (!root) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-perf-site-'));
  say('staging the live site into a temp folder (hashed engine, build stamp)…');
  stageSite(path.join(tmp, 'site'), { log: say });
  root = path.join(tmp, 'site');
  // One page per tool, then the stamp again, as server/deploy.sh does.
  for (const a of [['pages.mjs', root], ['stage-engine.mjs', '--stamp-only', '--site', root, '--out', path.join(root, 'engine')]]) {
    const r = spawnSync(process.execPath, [path.join(siteDir, 'scripts', a[0]), ...a.slice(1)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${a[0]} failed: ${r.stderr || r.stdout}`);
  }
}
root = path.resolve(root);

const URL_HOME = (base) => `${base}?mode=simple`;

async function settled(page, server, quietMs = 1500, max = 20000) {
  const t0 = Date.now();
  let last = server.mark();
  let quietSince = Date.now();
  while (Date.now() - t0 < max) {
    await page.sleep(250);
    if (server.mark() !== last) { last = server.mark(); quietSince = Date.now(); }
    else if (Date.now() - quietSince >= quietMs) return true;
  }
  return false;
}

/** One navigation: metrics + bytes. `afterLoadMs` is how long to keep measuring after the load event. */
async function measureLoad(page, server, url, afterLoadMs = 3000) {
  const m0 = server.mark();
  const wall = await page.goto(url);
  const loadMark = server.mark();
  await page.sleep(afterLoadMs);
  const m = await page.metrics();
  const entries = server.since(m0);
  const nav = await page.ev(`(() => { const n = performance.getEntriesByType('navigation')[0]; return n ? { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, ttfb: n.responseStart } : null; })()`);
  const { screenFcp } = { screenFcp: m && m.fcp };
  return {
    fcp: screenFcp, ready: m && m.ready, lcp: m && m.lcp, lcpEl: m && m.lcpEl, cls: m ? Number(m.cls.toFixed(4)) : null, shifts: m && m.shifts,
    tbt: totalBlockingTime(m), longTasks: m ? m.long.length : null,
    load: nav && nav.load, dcl: nav && nav.dcl, wall,
    bytes: sumBytes(entries), jsBytes: sumBytes(entries, /\.js$/), cssBytes: sumBytes(entries, /\.css$/),
    requests: entries.length, revalidated: entries.filter((e) => e.status === 304).length,
    _marker: loadMark,
  };
}

async function swReady(page, ms = 15000) {
  return page.waitFor(`navigator.serviceWorker.ready.then((r) => !!r.active && r.active.state === 'activated')`, { timeout: ms }).catch(() => false);
}

async function routeOpen(page, id) {
  return page.ev(`new Promise((resolve) => {
    const t0 = performance.now();
    const tick = () => {
      if (document.querySelector('.sx-th') && (location.hash === '#/t/${id}' || location.pathname !== '/')) return resolve(performance.now() - t0);
      if (performance.now() - t0 > 20000) return resolve(null);
      requestAnimationFrame(tick);
    };
    location.hash = '#/t/${id}';
    tick();
  })`);
}

/** Press Run on the open tool with the PDF dropped; resolve with ms until the result is listed (null: failed). */
async function runCompress(page, pdf) {
  await page.waitFor(`!!document.querySelector('.sx-th')`);
  await page.sleep(300);
  await page.ev(dropFileJs('perf.pdf', 'application/pdf', pdf));
  await page.waitFor(`(() => { const b = document.querySelector('.sx-act--rail'); return b && !b.disabled; })()`, { timeout: 10000 });
  const t0 = Date.now();
  await page.ev(`document.querySelector('.sx-act--rail').click()`);
  const ok = await page.waitFor(`(() => { const n = document.querySelector('.sx-wb__res .sx-res__name'); return n ? n.textContent : false; })()`, { timeout: 90000 }).catch(() => null);
  const ms = Date.now() - t0;
  const err = ok ? null : await page.ev(`(document.querySelector('.sx-status') || {}).innerText || ''`).catch(() => '');
  return { ms: ok ? ms : null, name: ok || null, err };
}

async function oneRun(i) {
  const server = await startServer(root, { compress: true });
  const browser = await launchChrome();
  const out = { cold: null, warm: null, route: null, engineCold: null, engineWarm: null, background: null, errors: [] };
  try {
    await browser.setCpu(CPU);
    await browser.setNetwork(NET);
    const page = await browser.newPage({ width: 1440, height: 900 });
    const base = server.url;
    // --- cold load
    out.cold = await measureLoad(page, server, URL_HOME(base), 3000);
    const afterColdMark = server.mark();
    const swOk = await swReady(page);
    await settled(page, server, 2500, 30000);
    const bg = server.since(out.cold._marker); // everything after the load event: the service worker's precache
    out.background = { bytes: sumBytes(bg), requests: bg.length, sw: Boolean(swOk) };
    out.cold.total = sumBytes(server.since(0));
    // --- route + engine with a cold module (same session, the shell is cached now)
    out.route = await routeOpen(page, 'pdf-compress');
    await page.sleep(500);
    const pdf = mkPdf(3);
    const mEng = server.mark();
    out.engineCold = await runCompress(page, pdf);
    out.engineColdBytes = sumBytes(server.since(mEng));
    // --- warm load of the home page
    out.warm = await measureLoad(page, server, URL_HOME(base), 3000);
    await settled(page, server, 1500, 15000);
    // --- warm module: reload, open the tool, run again
    await page.goto('about:blank');
    await page.goto(URL_HOME(base) + '#/t/pdf-compress');
    const mWarm = server.mark();
    out.engineWarm = await runCompress(page, pdf);
    out.engineWarmBytes = sumBytes(server.since(mWarm));
    out.errors = page.errors.slice(0, 5);
  } finally {
    await browser.close();
    await server.close();
  }
  say(`  run ${i + 1}: shifts ${JSON.stringify(out.cold.shifts)} / warm ${JSON.stringify(out.warm.shifts)}; cold LCP ${fmtMs(out.cold.lcp)}, warm LCP ${fmtMs(out.warm.lcp)}, engine cold ${fmtMs(out.engineCold && out.engineCold.ms)}, warm ${fmtMs(out.engineWarm && out.engineWarm.ms)}`);
  return out;
}

/** A visitor from a search result: a tool's own page, in a new browser. */
const PAGES = [['compress-pdf', 1440, 900], ['image-tools', 1440, 900], ['image-editor', 1440, 900], ['png-to-webp', 390, 844]].filter(([n]) => fs.existsSync(path.join(root, `${n}.html`)));
async function coldPage([name, width, height]) {
  const server = await startServer(root, { compress: true });
  const browser = await launchChrome();
  try {
    await browser.setCpu(CPU);
    await browser.setNetwork(NET);
    return { name, width, ...(await measureLoad(await browser.newPage({ width, height, mobile: width < 600 }), server, server.url + name, 3000)) };
  } finally { await browser.close(); await server.close(); }
}

const runs = [];
say(`measuring ${root}\n  ${RUNS} run(s), CPU ${CPU}x${NET ? `, network ${(NET.downloadThroughput * 8 / 1e6).toFixed(0)} Mbps / ${NET.latency} ms RTT` : ', network unthrottled'}`);
for (let i = 0; i < RUNS; i++) runs.push(await oneRun(i));

const landed = [];
for (const p of PAGES) landed.push(await coldPage(p));

const med = (get) => { const v = runs.map(get).filter((x) => x != null && Number.isFinite(x)); return v.length ? median(v) : null; };
const S = {
  cold: { ready: med((r) => r.cold.ready), fcp: med((r) => r.cold.fcp), lcp: med((r) => r.cold.lcp), cls: med((r) => r.cold.cls), tbt: med((r) => r.cold.tbt), bytes: med((r) => r.cold.bytes), js: med((r) => r.cold.jsBytes), requests: med((r) => r.cold.requests), background: med((r) => r.background.bytes), total: med((r) => r.cold.total) },
  warm: { ready: med((r) => r.warm.ready), fcp: med((r) => r.warm.fcp), lcp: med((r) => r.warm.lcp), cls: med((r) => r.warm.cls), tbt: med((r) => r.warm.tbt), bytes: med((r) => r.warm.bytes), js: med((r) => r.warm.jsBytes), requests: med((r) => r.warm.requests), revalidated: med((r) => r.warm.revalidated) },
  routeOpen: med((r) => r.route),
  engine: { cold: med((r) => r.engineCold && r.engineCold.ms), coldBytes: med((r) => r.engineColdBytes), warm: med((r) => r.engineWarm && r.engineWarm.ms), warmBytes: med((r) => r.engineWarmBytes) },
};

const row = (label, a, b, fmt) => say(`  ${label.padEnd(22)} ${String(fmt(a)).padStart(10)} ${String(fmt(b)).padStart(10)}`);
say('\n                            cold       warm');
row('FCP', S.cold.fcp, S.warm.fcp, fmtMs);
row('LCP', S.cold.lcp, S.warm.lcp, fmtMs);
row('app ready (html.sx-ready)', S.cold.ready, S.warm.ready, fmtMs);
row('TBT', S.cold.tbt, S.warm.tbt, fmtMs);
row('CLS', S.cold.cls, S.warm.cls, (v) => (v == null ? 'n/a' : v.toFixed(3)));
row('transferred (to load+3s)', S.cold.bytes, S.warm.bytes, fmtKB);
row('JS transferred', S.cold.js, S.warm.js, fmtKB);
row('requests', S.cold.requests, S.warm.requests, (v) => v ?? 'n/a');
say(`  first visit, everything fetched until the service worker is done: ${fmtKB(S.cold.total)} (page + background precache ${fmtKB(S.cold.background)}); warm load: ${S.warm.requests} request(s), ${S.warm.revalidated} revalidation(s) (304)`);
say(`\n  open tool route (home -> Compress PDF): ${fmtMs(S.routeOpen)}`);
say(`  Compress PDF, Run -> result: cold module ${fmtMs(S.engine.cold)} (${fmtKB(S.engine.coldBytes)} fetched), warm module ${fmtMs(S.engine.warm)} (${fmtKB(S.engine.warmBytes)} fetched)`);
for (const l of landed) say(`  cold /${l.name} at ${l.width}: LCP ${fmtMs(l.lcp)}, app ready ${fmtMs(l.ready)}, TBT ${fmtMs(l.tbt)}, CLS ${l.cls}${l.shifts?.length ? ` ${JSON.stringify(l.shifts)}` : ''}, ${fmtKB(l.bytes)}`);
const errs = runs.flatMap((r) => r.errors);
if (errs.length) say(`  console errors: ${[...new Set(errs)].slice(0, 3).join(' | ')}`);

const fails = [];
const need = (ok, msg) => { if (!ok) fails.push(msg); };
need(S.cold.lcp != null && S.cold.lcp < BUDGET.lcp, `cold LCP ${fmtMs(S.cold.lcp)} >= ${BUDGET.lcp} ms`);
need(S.warm.lcp != null && S.warm.lcp < BUDGET.warmLcp, `warm LCP ${fmtMs(S.warm.lcp)} >= ${BUDGET.warmLcp} ms`);
need(S.cold.ready != null && S.cold.ready < BUDGET.ready, `cold app ready ${fmtMs(S.cold.ready)} >= ${BUDGET.ready} ms`);
need(S.warm.ready != null && S.warm.ready < BUDGET.warmReady, `warm app ready ${fmtMs(S.warm.ready)} >= ${BUDGET.warmReady} ms`);
need(S.cold.tbt != null && S.cold.tbt < BUDGET.tbt, `cold TBT ${fmtMs(S.cold.tbt)} >= ${BUDGET.tbt} ms`);
need(S.warm.tbt != null && S.warm.tbt < BUDGET.tbt, `warm TBT ${fmtMs(S.warm.tbt)} >= ${BUDGET.tbt} ms`);
need(S.cold.cls != null && S.cold.cls < BUDGET.cls, `cold CLS ${S.cold.cls} >= ${BUDGET.cls}`);
need(S.warm.cls != null && S.warm.cls < BUDGET.cls, `warm CLS ${S.warm.cls} >= ${BUDGET.cls}`);
need(S.engine.warm != null && S.engine.warm < BUDGET.engineWarm, `engine warm module ${fmtMs(S.engine.warm)} >= ${BUDGET.engineWarm} ms`);
need(!tmp || landed.length === 4, 'the pages of the tools were not measured');
need(S.routeOpen != null, 'the tool did not open from the home page');
for (const l of landed) need(l.lcp != null && l.lcp < BUDGET.lcp && l.tbt < BUDGET.tbt && l.cls != null && l.cls < 0.1, `cold /${l.name}: LCP ${fmtMs(l.lcp)}, TBT ${fmtMs(l.tbt)}, CLS ${l.cls}`);
need(S.engine.cold != null, 'engine cold-module run produced no result');
need(errs.length === 0, `console errors: ${errs[0]}`);

if (JSON_OUT) console.log(JSON.stringify({ root, runs: RUNS, cpu: CPU, summary: S, budget: BUDGET, fails }, null, 2));
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
if (fails.length) {
  say(`\n${NOFAIL ? 'over budget (not failing: --no-fail)' : 'FAIL'}:\n  - ${fails.join('\n  - ')}`);
  process.exit(NOFAIL ? 0 : 1);
}
say('\nPASS: every metric is within budget');
