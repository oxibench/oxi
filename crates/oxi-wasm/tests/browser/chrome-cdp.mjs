#!/usr/bin/env node
// Browser smoke test: serves dist/ with scripts/serve.mjs (COOP/COEP and the
// demo's CSP), opens it in headless Chrome and drives OxiClient in the page
// over the Chrome DevTools Protocol (Node's built-in WebSocket; no packages).
//
//   CHROME_BIN=/path/to/chrome node tests/browser/chrome-cdp.mjs
//
// Without CHROME_BIN it looks for a Chrome for Testing in Playwright's cache.
// Exits 0 when every check passes, 1 otherwise, 2 when no Chrome is found.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const crateDir = path.resolve(here, '../..');

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (!fs.existsSync(cache)) return null;
  for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
    for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const p = path.join(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const chrome = findChrome();
if (!chrome) {
  console.log('no Chrome found; set CHROME_BIN. Browser test NOT run.');
  process.exit(2);
}

const port = 8000 + Math.floor(Math.random() * 1000);
const server = spawn(process.execPath, [path.join(crateDir, 'scripts/serve.mjs')], { env: { ...process.env, PORT: String(port), OXI_SERVE_LOG: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.once('data', r));
// Requests the page and its worker make, in order (font pack downloads are counted).
const requests = [];
let pending = '';
server.stdout.on('data', (d) => {
  pending += d;
  const lines = pending.split('\n');
  pending = lines.pop() ?? '';
  for (const l of lines) if (l.startsWith('GET ')) requests.push(l.slice(4));
});

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-chrome-'));
const browser = spawn(chrome, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  browser.stderr.on('data', (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]);
  });
  setTimeout(() => reject(new Error('Chrome did not start')), 20000);
});

const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    console.log('[page]', msg.params.type, ...msg.params.args.map((a) => a.value ?? a.description));
  } else if (msg.method === 'Runtime.exceptionThrown') {
    console.log('[page exception]', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

let failed = false;
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Page.navigate', { url: `http://localhost:${port}/` }, sessionId);
  for (let i = 0; i < 100; i++) {
    const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId);
    if (r.result.value === 'complete') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const script = fs.readFileSync(path.join(here, 'in-page.js'), 'utf8');
  const r = await send('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true, timeout: 240000 }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  const { checks, info } = r.result.value;
  if (info.fontPack) {
    // The page marks the end of its font-free jobs with a request to /__mark/.
    const fonts = requests.filter((u) => u === '/' + info.fontPack);
    const mark = requests.indexOf('/__mark/no-render-done');
    const firstFonts = requests.indexOf('/' + info.fontPack);
    info.fontPackDownloads = fonts.length;
    checks['font pack: not downloaded for font-free jobs, then exactly once'] =
      mark >= 0 && fonts.length === 1 && firstFonts > mark;
  }
  console.log(JSON.stringify(info, null, 2));
  for (const [name, ok] of Object.entries(checks)) {
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}`);
    if (!ok) failed = true;
  }
} catch (e) {
  console.error('browser test error:', e);
  failed = true;
} finally {
  ws.close();
  const exited = new Promise((r) => browser.once('exit', r));
  browser.kill();
  server.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
