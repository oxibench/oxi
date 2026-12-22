// Tiny Chrome DevTools Protocol driver for the PDF editor tests (no npm packages).
import { spawn } from 'node:child_process';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
    for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const p = path.join(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error('Chrome for Testing not found');
}

export async function launch({ width = 1440, height = 900, mobile = false, scheme = 'light', downloadDir } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-pdfed-'));
  const proc = spawn(findChrome(), ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let b = '';
    proc.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    proc.on('exit', () => rej(new Error('chrome exited')));
  });
  // suites that call process.exit() right after close() still leave no profile behind
  process.once('exit', () => { try { proc.kill('SIGKILL'); } catch { /* gone */ } try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* busy */ } });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const wait = new Map();
  const listeners = [];
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.method + ': ' + m.error.message)) : w.res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (method, params) => send(method, params, sessionId);
  await S('Page.enable'); await S('Runtime.enable'); await S('Log.enable');
  await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await S('Emulation.setTouchEmulationEnabled', { enabled: true });
  await S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  if (downloadDir) { fs.mkdirSync(downloadDir, { recursive: true }); await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true }); }
  const errors = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  const api = {
    errors,
    S,
    onEvent: (fn) => listeners.push(fn),
    async goto(url) { await S('Page.navigate', { url }); await new Promise((r) => setTimeout(r, 1200)); },
    async ev(expr) {
      const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async until(expr, timeout = 30000, label = expr) {
      const t0 = Date.now();
      for (;;) {
        const v = await api.ev(`(()=>{try{return !!(${expr})}catch(e){return false}})()`);
        if (v) return true;
        if (Date.now() - t0 > timeout) throw new Error('timeout waiting for: ' + label);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async shot(file, { full = false } = {}) {
      const s = await S('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(s.data, 'base64'));
    },
    async mouse(type, x, y, extra = {}) { await S('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...extra }); },
    async click(x, y, extra = {}) { await api.mouse('mouseMoved', x, y, extra); await api.mouse('mousePressed', x, y, extra); await api.mouse('mouseReleased', x, y, extra); },
    async dblclick(x, y) { await api.mouse('mouseMoved', x, y); await S('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); await api.mouse('mouseMoved', x + 1, y); await S('Input.dispatchMouseEvent', { type: 'mousePressed', x: x + 1, y, button: 'left', clickCount: 2 }); await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 1, y, button: 'left', clickCount: 2 }); },
    async drag(x1, y1, x2, y2, steps = 12, extra = {}) {
      await api.mouse('mouseMoved', x1, y1, extra); await api.mouse('mousePressed', x1, y1, extra);
      for (let i = 1; i <= steps; i++) { await api.mouse('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, { buttons: 1, ...extra }); await new Promise((r) => setTimeout(r, 12)); }
      await api.mouse('mouseReleased', x2, y2, extra);
    },
    async key(key, { code, modifiers = 0, text } = {}) {
      const vk = { Delete: 46, Backspace: 8, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, a: 65, z: 90, y: 89, r: 82, d: 68 }[key] || key.toUpperCase().charCodeAt(0);
      await S('Input.dispatchKeyEvent', { type: 'keyDown', key, code: code || (key.length === 1 ? 'Key' + key.toUpperCase() : key), windowsVirtualKeyCode: vk, modifiers, text });
      await S('Input.dispatchKeyEvent', { type: 'keyUp', key, code: code || (key.length === 1 ? 'Key' + key.toUpperCase() : key), windowsVirtualKeyCode: vk, modifiers });
    },
    async type(text) { await S('Input.insertText', { text }); },
    async setFiles(selector, files) {
      const { root } = await S('DOM.getDocument', { depth: 1 });
      const { nodeId } = await S('DOM.querySelector', { nodeId: root.nodeId, selector });
      await S('DOM.setFileInputFiles', { files, nodeId });
    },
    close() {
      // the profile is a temp folder of ours: remove it once Chrome has let go of it
      proc.once('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });
      try { ws.close(); } catch { /* gone */ }
      try { proc.kill(); } catch { /* gone */ }
    },
  };
  return api;
}
