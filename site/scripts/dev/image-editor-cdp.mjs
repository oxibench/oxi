// Headless Chrome driver for the image editor checks (no npm packages). Mounts editors/image.js
// straight into the served page with a minimal ctx, so the checks do not depend on the shell.
//   import { launch, mountEditor } from './image-editor-cdp.mjs'
import { spawn, execSync } from 'node:child_process';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BASE = process.env.BASE || 'http://localhost:8102/';

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of fs.readdirSync(cache).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const p = path.join(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error('Chrome for Testing not found');
}

export async function launch({ width = 1440, height = 900, mobile = false, scheme = 'dark', profile, gpu = process.env.OXI_GPU === '1', args = [] } = {}) {
  const dir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-'));
  const proc = spawn(findChrome(), ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(dir)}`, '--no-first-run', ...(gpu ? ['--enable-gpu-rasterization', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']), '--enable-precise-memory-info', ...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let b = '';
    proc.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    proc.on('exit', () => rej(new Error('chrome exited')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const wait = new Map();
  const listeners = [];
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  });
  const fail = (why) => { for (const w of wait.values()) w.rej(new Error(why)); wait.clear(); };
  ws.addEventListener('close', () => fail('devtools connection closed'));
  proc.on('exit', () => fail('chrome exited'));
  // Every command times out, so a hung renderer fails the check instead of hanging it.
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq;
    const t = setTimeout(() => { if (wait.delete(id)) rej(new Error(`${method} timed out`)); }, 120000);
    wait.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (method, params) => send(method, params, sessionId);
  await S('Page.enable'); await S('Runtime.enable'); await S('Log.enable'); await S('Inspector.enable').catch(() => {});
  await S('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
  const errors = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Inspector.targetCrashed') { errors.push('renderer crashed'); fail('renderer crashed'); }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  const api = {
    errors, S,
    async size(w, h, mob = mobile) {
      await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mob ? 2 : 1, mobile: mob });
      await S('Emulation.setTouchEmulationEnabled', { enabled: mob });
    },
    async scheme(s) { await S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: s }] }); },
    async goto(url) { await S('Page.navigate', { url }); await new Promise((r) => setTimeout(r, 1000)); },
    async ev(expr) {
      const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async until(expr, timeout = 30000) {
      const t0 = Date.now();
      for (;;) {
        if (await api.ev(`(()=>{try{return !!(${expr})}catch(e){return false}})()`)) return true;
        if (Date.now() - t0 > timeout) throw new Error('timeout waiting for: ' + expr);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async shot(file) { const s = await S('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.data, 'base64')); },
    async mouse(type, x, y, extra = {}) { await S('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...extra }); },
    async click(x, y, extra = {}) { await api.mouse('mouseMoved', x, y, extra); await api.mouse('mousePressed', x, y, extra); await api.mouse('mouseReleased', x, y, extra); },
    async drag(x1, y1, x2, y2, steps = 14, extra = {}) {
      await api.mouse('mouseMoved', x1, y1, extra); await api.mouse('mousePressed', x1, y1, extra);
      for (let i = 1; i <= steps; i++) { await api.mouse('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, { buttons: 1, ...extra }); await new Promise((r) => setTimeout(r, 16)); }
      await api.mouse('mouseReleased', x2, y2, extra);
    },
    async path(points, extra = {}) {
      const [x0, y0] = points[0];
      await api.mouse('mouseMoved', x0, y0, extra); await api.mouse('mousePressed', x0, y0, extra);
      for (const [x, y] of points.slice(1)) { await api.mouse('mouseMoved', x, y, { buttons: 1, ...extra }); await new Promise((r) => setTimeout(r, 8)); }
      const [xn, yn] = points[points.length - 1];
      await api.mouse('mouseReleased', xn, yn, extra);
    },
    async dblclick(x, y, extra = {}) {
      await api.mouse('mouseMoved', x, y, extra);
      for (const n of [1, 2]) { await api.mouse('mousePressed', x, y, { clickCount: n, ...extra }); await api.mouse('mouseReleased', x, y, { clickCount: n, ...extra }); }
    },
    /** Touch input (needs mobile emulation, which launch({ mobile: true }) turns on). pts are [x, y] pairs; ids are their indexes + 1. */
    async touch(type, pts = []) { await S('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 1, radiusY: 1, force: 1 })) }); },
    async tap(x, y) { await api.touch('touchStart', [[x, y]]); await new Promise((r) => setTimeout(r, 30)); await api.touch('touchEnd'); },
    async touchDrag(x1, y1, x2, y2, steps = 12) {
      await api.touch('touchStart', [[x1, y1]]);
      for (let i = 1; i <= steps; i++) { await api.touch('touchMove', [[x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps]]); await new Promise((r) => setTimeout(r, 16)); }
      await api.touch('touchEnd');
    },
    /** Two fingers: from (a1, b1) to (a2, b2), each a [x, y] pair. */
    async twoFinger(a1, b1, a2, b2, steps = 12, release = true) {
      await api.touch('touchStart', [a1, b1]);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, l = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        await api.touch('touchMove', [l(a1, a2), l(b1, b2)]);
        await new Promise((r) => setTimeout(r, 16));
      }
      if (release) await api.touch('touchEnd');
    },
    /** Resident memory of the whole browser process tree, in MB. */
    rss() {
      try {
        const rows = execSync('ps -A -o pid=,ppid=,rss=', { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
        const kids = new Map();
        for (const [pid, ppid, rss] of rows) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push([pid, rss]); }
        let sum = 0; const walk = (pid) => { for (const [c, r] of kids.get(pid) || []) { sum += r; walk(c); } };
        const self = rows.find((r) => r[0] === proc.pid); if (self) sum += self[2];
        walk(proc.pid);
        return Math.round(sum / 1024);
      } catch { return -1; }
    },
    async key(key, { code, modifiers = 0, text } = {}) {
      const vk = { Delete: 46, Backspace: 8, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32, '\\': 220 }[key] || key.toUpperCase().charCodeAt(0);
      const c = code || (key.length === 1 && /[a-z]/i.test(key) ? 'Key' + key.toUpperCase() : key === ' ' ? 'Space' : key === '\\' ? 'Backslash' : key);
      await S('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: c, windowsVirtualKeyCode: vk, modifiers, text });
      await S('Input.dispatchKeyEvent', { type: 'keyUp', key, code: c, windowsVirtualKeyCode: vk, modifiers });
    },
    async type(text) { await S('Input.insertText', { text }); },
    close() { try { proc.kill(); } catch { /* gone */ } },
  };
  await api.size(width, height, mobile);
  await api.scheme(scheme);
  return api;
}

/** Load the site, then mount the image editor full-screen with a minimal ctx. Downloads land in window.__dl. */
export async function mountEditor(b, { file = null, theme } = {}) {
  await b.goto(BASE);
  await b.until('window.OXI_LOAD_EDITOR && window.OXI_WASM_BRIDGE', 20000);
  await b.ev(`(async () => {
    ${theme ? `document.documentElement.dataset.theme = ${JSON.stringify(theme)};` : ''}
    document.body.style.overflow = 'hidden';
    const host = document.createElement('div');
    host.id = 'edhost';
    host.className = 'sx-editor-mount';
    host.style.cssText = 'position:fixed;inset:0;height:100dvh;z-index:9999;background:var(--bg-canvas)';
    document.body.append(host);
    window.__dl = []; window.__toasts = [];
    const ctx = { tool: { id: 'image-editor', kind: 'editor:image' }, file: ${file ? 'window.__file || null' : 'null'},
      onCleanup() {}, download(blob, name, mime) { window.__dl.push({ blob, name, mime }); }, toast(t) { window.__toasts.push(String(t)); } };
    const open = await window.OXI_LOAD_EDITOR('image');
    window.__close = open(host, ctx);
    return true;
  })()`);
  await b.until(`document.querySelector('.ed-image')`, 10000);
  await new Promise((r) => setTimeout(r, 400));
}

/** Rect of a selector, in CSS pixels. */
export async function rect(b, sel) {
  return b.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; })()`);
}
