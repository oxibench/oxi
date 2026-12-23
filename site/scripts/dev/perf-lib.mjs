// Shared helpers for perf-check.mjs and offline-check.mjs (no npm packages):
//   - startServer(): a static server that behaves like the production host (Cloudflare): brotli/gzip for
//     compressible types, ETag + 304, the rules from the served folder's _headers, and it counts the bytes it sends.
//   - launchChrome(): Chrome for Testing over CDP, always with --mute-audio, throttling on pages AND workers
//     (service worker and engine worker included), a metrics collector (FCP, LCP, CLS, long tasks).
//   - stageSite(): copy site/ (APFS clone) and run stage-engine.mjs on it, like the deploy does.
//   - mkPdf(): a small valid PDF generated here.
import { spawn, spawnSync } from 'node:child_process';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const siteDir = path.resolve(here, '../..');
export const repoDir = path.resolve(siteDir, '..');

/* ------------------------------------------------------------------ server */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.pack': 'application/octet-stream',
};
// What Cloudflare compresses on the fly (by Content-Type): text, JS, JSON, wasm, SVG, fonts. Not octet-stream, gzip or PNG.
const compressible = (type) => /^(text\/|application\/(javascript|json|wasm|manifest\+json|xml)|image\/svg|font\/)/.test(type);

function readHeaderRules(root) {
  const rules = [];
  let cur = null;
  let text = '';
  try { text = fs.readFileSync(path.join(root, '_headers'), 'utf8'); } catch { return rules; }
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      cur = { re: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`), headers: {} };
      rules.push(cur);
    } else if (cur) {
      const i = line.indexOf(':');
      cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}

export async function startServer(root, { port = 0, compress = true, headers = true, latencyMs = 0 } = {}) {
  const rules = headers ? readHeaderRules(root) : [];
  const brCache = new Map();
  const log = []; // { path, status, bytes, enc, t }
  let enabled = true;
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
    if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
    const hdr = {};
    for (const r of rules) if (r.re.test(url.pathname)) Object.assign(hdr, r.headers);
    const entry = { path: url.pathname, status: 200, bytes: 0, enc: 'identity', t: Date.now() };
    log.push(entry);
    const finish = (status, headersOut, body) => {
      entry.status = status;
      entry.bytes = body ? body.length : 0;
      const go = () => { res.writeHead(status, headersOut); res.end(body); };
      latencyMs ? setTimeout(go, latencyMs) : go();
    };
    if (!enabled) { res.destroy(); return; }
    // Like Cloudflare's html_handling and not_found_handling: /merge-pdf is merge-pdf.html, and that name redirects to it.
    if (file.startsWith(root) && /\.html$/.test(url.pathname) && fs.existsSync(file)) {
      finish(307, { ...hdr, Location: url.pathname.replace(/(index)?\.html$/, '') + url.search }, null);
      return;
    }
    if (!path.extname(file) && fs.existsSync(`${file}.html`)) file += '.html';
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      const own = path.join(root, '404.html');
      finish(404, { ...hdr, 'Content-Type': fs.existsSync(own) ? TYPES['.html'] : 'text/plain' }, fs.existsSync(own) ? fs.readFileSync(own) : Buffer.from('not found'));
      return;
    }
    const st = fs.statSync(file);
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const base = { 'Content-Type': type, ETag: etag, Vary: 'Accept-Encoding', ...hdr };
    if (!base['Cache-Control']) base['Cache-Control'] = 'public, max-age=0, must-revalidate'; // Workers assets default
    if (req.headers['if-none-match'] === etag) { finish(304, base, null); return; }
    const accept = String(req.headers['accept-encoding'] || '');
    let body = fs.readFileSync(file);
    if (compress && compressible(type) && body.length > 1024) {
      const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
      if (enc) {
        const key = `${enc}:${file}:${st.mtimeMs}`;
        if (!brCache.has(key)) {
          brCache.set(key, enc === 'br'
            ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
            : zlib.gzipSync(body, { level: 6 }));
        }
        body = brCache.get(key);
        base['Content-Encoding'] = enc;
        entry.enc = enc;
      }
    }
    base['Content-Length'] = body.length;
    finish(200, base, body);
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const actual = srv.address().port;
  return {
    port: actual,
    url: `http://localhost:${actual}/`,
    log,
    mark: () => log.length,
    since: (m) => log.slice(m),
    setEnabled: (v) => { enabled = v; },
    close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }),
  };
}

export const sumBytes = (entries, re) => entries.filter((e) => (!re || re.test(e.path)) && e.status !== 304).reduce((a, e) => a + e.bytes, 0);

/* ------------------------------------------------------------------ Chrome */
export function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of fs.readdirSync(cache).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chrome for Testing in ~/Library/Caches/ms-playwright');
}

/** DevTools "Fast 4G": 9 Mbps down, 1.5 Mbps up, 60 ms round trip. */
export const FAST_4G = { latency: 60, downloadThroughput: (9e6 / 8), uploadThroughput: (1.5e6 / 8) };

const METRICS_JS = `(() => {
  if (window.__perf) return;
  const P = (window.__perf = { fcp: null, lcp: null, cls: 0, long: [], shifts: [] });
  const obs = (type, fn) => { try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true }); } catch (e) {} };
  obs('paint', (e) => { if (e.name === 'first-contentful-paint') P.fcp = e.startTime; });
  obs('largest-contentful-paint', (e) => { P.lcp = e.startTime; P.lcpEl = (e.element && (e.element.id || e.element.className || e.element.tagName)) || ''; });
  obs('layout-shift', (e) => { if (!e.hadRecentInput) { P.cls += e.value; P.shifts.push([Math.round(e.startTime), +e.value.toFixed(4), (e.sources || []).map((x) => { const n = x.node; return n ? (n.id ? '#' + n.id : (n.className && String(n.className).split(' ')[0] ? '.' + String(n.className).split(' ')[0] : n.nodeName)) : '?'; }).slice(0, 3).join(',')]); } });
  obs('longtask', (e) => P.long.push([e.startTime, e.duration]));
  // "App ready": simple.js has rendered the shell and set html.sx-ready.
  const mark = () => { const d = document.documentElement; if (P.ready == null && d && d.classList.contains('sx-ready')) { P.ready = performance.now(); return true; } return false; };
  if (!mark()) { const mo = new MutationObserver(() => { if (mark()) mo.disconnect(); }); mo.observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] }); }
})();`;

export async function launchChrome({ profile } = {}) {
  const dir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-perf-'));
  const proc = spawn(findChrome(), [
    '--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(dir)}`, '--no-first-run',
    '--no-default-browser-check', '--hide-scrollbars', '--disable-features=Translate,MediaRouter', '--disable-component-update',
    '--disable-background-networking', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let b = '';
    proc.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    proc.on('exit', () => rej(new Error('Chrome exited before DevTools was ready')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const wait = new Map();
  const listeners = new Set();
  const sessions = new Map(); // sessionId -> { type, url }
  const state = { net: null, cpu: 1 };
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(`${m.error.message}`)) : w.res(m.result); return; }
    if (!m.method) return;
    if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = m.params;
      sessions.set(sessionId, { type: targetInfo.type, url: targetInfo.url });
      applyConditions(sessionId, targetInfo.type).catch(() => {});
    } else if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
    for (const l of listeners) l(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq;
    wait.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  async function applyConditions(sessionId, type) {
    if (type === 'worker' || type === 'service_worker' || type === 'shared_worker') {
      await send('Network.enable', {}, sessionId);
      if (state.net) await send('Network.emulateNetworkConditions', state.net, sessionId).catch(() => {});
      if (state.cpu !== 1) await send('Emulation.setCPUThrottlingRate', { rate: state.cpu }, sessionId).catch(() => {});
    }
  }
  // Service workers appear at browser level.
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const setNetwork = async (net) => {
    state.net = net;
    const params = net || { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
    for (const [sid, info] of sessions) {
      if (info.type === 'page' || info.type === 'worker' || info.type === 'service_worker') {
        await send('Network.enable', {}, sid).catch(() => {});
        await send('Network.emulateNetworkConditions', params, sid).catch(() => {});
      }
    }
  };
  const setCpu = async (rate) => {
    state.cpu = rate;
    for (const [sid, info] of sessions) if (info.type === 'page' || info.type === 'worker') await send('Emulation.setCPUThrottlingRate', { rate }, sid).catch(() => {});
  };

  const browser = {
    send, dir, sessions, proc,
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    /** Throttle every page and worker: `{ offline, latency, downloadThroughput, uploadThroughput }` or null. */
    setNetwork, setCpu,
    swSessions: () => [...sessions.entries()].filter(([, i]) => i.type === 'service_worker').map(([s]) => s),
    async newPage({ width = 1440, height = 900, mobile = false, metrics = true } = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      sessions.set(sessionId, { type: 'page', url: '' });
      // Dedicated workers (the engine) attach to the page session.
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
      const errors = [];
      const consoleMsgs = [];
      const off = browser.on((m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled') { const t = m.params.args.map((a) => a.value ?? a.description).join(' '); consoleMsgs.push(`${m.params.type}: ${t}`); if (m.params.type === 'error') errors.push(t); }
        if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push(`${m.params.entry.text} ${m.params.entry.url || ''}`);
      });
      await send('Runtime.enable', {}, sessionId);
      await send('Log.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      await send('Network.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile }, sessionId);
      if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true }, sessionId);
      if (metrics) await send('Page.addScriptToEvaluateOnNewDocument', { source: METRICS_JS }, sessionId);
      if (state.net) await send('Network.emulateNetworkConditions', state.net, sessionId);
      if (state.cpu !== 1) await send('Emulation.setCPUThrottlingRate', { rate: state.cpu }, sessionId);
      const ev = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      };
      const page = {
        sessionId, errors, consoleMsgs, ev,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        /** Navigate and wait for the load event (or `timeout`). Resolves with the load time in ms (wall clock). */
        async goto(url, { timeout = 60000 } = {}) {
          const t0 = Date.now();
          const loaded = new Promise((res, rej) => {
            const to = setTimeout(() => { offL(); rej(new Error(`load timeout for ${url}`)); }, timeout);
            const offL = browser.on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { clearTimeout(to); offL(); res(); } });
          });
          const nav = await send('Page.navigate', { url }, sessionId);
          if (nav.errorText) throw new Error(`navigate ${url}: ${nav.errorText}`);
          await loaded;
          return Date.now() - t0;
        },
        async waitFor(expr, { timeout = 15000, step = 50 } = {}) {
          const t0 = Date.now();
          for (;;) {
            let v; try { v = await ev(expr); } catch { v = false; }
            if (v) return v;
            if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${expr.slice(0, 120)}`);
            await page.sleep(step);
          }
        },
        async metrics() {
          return ev('JSON.parse(JSON.stringify(window.__perf || null))');
        },
        async close() { off(); await send('Target.closeTarget', { targetId }).catch(() => {}); sessions.delete(sessionId); },
      };
      return page;
    },
    async close() {
      try { ws.close(); } catch { /* closed */ }
      proc.kill('SIGKILL');
      await new Promise((r) => setTimeout(r, 200));
      if (!profile) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return browser;
}

/** TBT as Lighthouse defines it: the part of every long task over 50 ms between FCP and `until` (ms). */
export function totalBlockingTime(m, until = Infinity) {
  if (!m || m.fcp == null) return null;
  let tbt = 0;
  for (const [start, dur] of m.long) if (start + dur > m.fcp && start < until) tbt += Math.max(0, dur - 50);
  return Math.round(tbt);
}

/* ------------------------------------------------------------------ staging */
/** Copy `site/` (or `src`) into `dest` as a deployable folder: clone files, drop dev-only folders, run stage-engine
 *  (hashed engine names, build stamp). `engineFrom` reuses an already staged engine folder (no gzip rebuild). */
export function stageSite(dest, { src = siteDir, engineFrom = null, log = () => {} } = {}) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const skip = new Set(['scripts', 'engine', 'node_modules', '.gitignore', 'DESIGN.md', 'OVERHAUL.md']);
  for (const e of fs.readdirSync(src)) {
    if (skip.has(e) || e.endsWith('.md')) continue;
    fs.cpSync(path.join(src, e), path.join(dest, e), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  }
  if (engineFrom) {
    fs.cpSync(engineFrom, path.join(dest, 'engine'), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
    // Re-stamp the copied site against the staged engine: handled by stage-engine --stamp-only.
    const r = spawnSync(process.execPath, [path.join(src, 'scripts/stage-engine.mjs'), '--out', path.join(dest, 'engine'), '--stamp-only'], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`stamp failed: ${r.stderr || r.stdout}`);
    log(r.stdout.trim());
  } else {
    const r = spawnSync(process.execPath, [path.join(src, 'scripts/stage-engine.mjs'), '--dist', path.join(repoDir, 'crates/oxi-wasm/dist'), '--out', path.join(dest, 'engine')], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(`stage-engine failed: ${r.stderr || r.stdout}`);
    log(r.stdout.trim());
  }
  return dest;
}

/* ------------------------------------------------------------------ fixtures */
/** A small valid PDF (classic xref, uncompressed Helvetica text), written here, never from user files. */
export function mkPdf(pages = 3) {
  const objs = [];
  const add = (b) => { objs.push(b); return objs.length; };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  for (let i = 0; i < pages; i++) {
    const content = `BT /F1 24 Tf 72 700 Td (Oxibench perf page ${i + 1}) Tj ET\n${'0.5 g 72 600 400 12 re f\n'.repeat(20)}`;
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Drop a file on the page the way a user does (the shell routes it to the open tool's drop zone). */
export function dropFileJs(name, type, buf) {
  return `(() => { const u = Uint8Array.from(atob(${JSON.stringify(buf.toString('base64'))}), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([u], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
    const t = document.querySelector('.sx-th') || document.body;
    t.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()`;
}

export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
export const fmtMs = (v) => (v == null ? 'n/a' : `${Math.round(v)} ms`);
export const fmtKB = (v) => (v == null ? 'n/a' : `${(v / 1024).toFixed(0)} KB`);
