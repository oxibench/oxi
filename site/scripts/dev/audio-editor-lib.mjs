// Shared helpers for the audio editor checks: headless Chrome for Testing over CDP, no npm packages.
//   import { launch } from './audio-editor-lib.mjs'
//   const b = await launch({ width: 1440, height: 900, downloads: '/some/dir' })
//   await b.open('http://localhost:8105/', ...); await b.mountEditor(); ...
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
  throw new Error('Chrome for Testing not found; set CHROME_BIN');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ width = 1440, height = 900, mobile = false, downloads = null, scheme = 'dark', profile = null } = {}) {
  const dir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-audio-ed-'));
  const proc = spawn(findChrome(), [
    '--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(dir)}`, '--autoplay-policy=no-user-gesture-required',
    '--mute-audio', '--no-first-run', '--disable-features=Translate', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    proc.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    proc.on('exit', () => rej(new Error('chrome exited')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const waiters = new Map();
  const listeners = [];
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiters.has(m.id)) { const w = waiters.get(m.id); waiters.delete(m.id); m.error ? w.rej(new Error(`${m.error.message} (${w.method})`)) : w.res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiters.set(id, { res, rej, method }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const errors = [];
  const logs = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Inspector.targetCrashed') { errors.push('RENDERER CRASHED'); console.error('RENDERER CRASHED'); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (m.params.type === 'error') errors.push(`console.error: ${text}`);
      else { logs.push(`${m.params.type}: ${text}`); if (process.env.TRACE) console.error('page>', text); }
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push(`log.error: ${m.params.entry.text} ${m.params.entry.url || ''}`);
  });
  await cdp('Page.enable'); await cdp('Inspector.enable'); await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('DOM.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  if (downloads) { fs.mkdirSync(downloads, { recursive: true }); await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true }); }

  const ev = async (expr) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr.slice(0, 200)}`);
    return r.result.value;
  };
  const api = {
    cdp, ev, errors, logs, proc,
    on: (fn) => listeners.push((m) => { if (m.sessionId === sessionId) fn(m); }),
    async goto(url, settle = 1200) { await cdp('Page.navigate', { url }); await sleep(settle); },
    async waitFor(expr, ms = 15000, what = expr) {
      const t0 = Date.now();
      for (;;) {
        let v = false;
        try { v = await ev(`Boolean(${expr})`); } catch { /* page navigating */ }
        if (v) return true;
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${what}`);
        await sleep(100);
      }
    },
    /** Mount the audio editor the way the shell does: a full-height mount, a ctx, then OXI_ENGINES.editor. */
    async mountEditor({ top = 0 } = {}) {
      await api.waitFor('window.OXI_ENGINES && window.OXI_ENGINES.editor', 15000, 'editor loader');
      await ev(`(() => {
        document.querySelectorAll('.sx-editor-mount').forEach((n) => n.remove());
        const mount = document.createElement('div');
        mount.className = 'sx-editor-mount';
        mount.style.cssText = 'position:fixed;left:0;right:0;bottom:0;top:${top}px;z-index:9999;background:var(--bg-canvas)';
        document.body.append(mount);
        window.__toasts = [];
        const cleanups = [];
        const ctx = { tool: { kind: 'editor:audio', id: 'audio-editor' }, file: null, onCleanup: (f) => cleanups.push(f),
          toast: (t, k) => window.__toasts.push(String(t)),
          download: (blob, name, mime) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); } };
        window.__edMount = mount; window.__edCleanups = cleanups;
        window.OXI_ENGINES.editor(mount, ctx);
      })()`);
      await api.waitFor('document.querySelector(".ed-audio")', 15000, 'editor root');
    },
    async unmountEditor() { await ev('(window.__edCleanups||[]).forEach((f)=>f()); document.querySelectorAll(".sx-editor-mount").forEach((n)=>n.remove()); true'); },
    state: () => ev('JSON.stringify(window.__edMount.oxiAudio.state)').then(JSON.parse),
    editor: (expr) => ev(`(() => { const E = window.__edMount.oxiAudio; return ${expr}; })()`),
    async setFiles(files, selector = '.ed-audio-file') {
      const { root } = await cdp('DOM.getDocument', { depth: -1 });
      const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
      await cdp('DOM.setFileInputFiles', { nodeId, files });
    },
    async rect(selector, index = 0) {
      return ev(`(() => { const n = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    },
    async mouse(type, x, y, extra = {}) { await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }); },
    async drag(x0, y0, x1, y1, steps = 12, extra = {}) {
      await api.mouse('mouseMoved', x0, y0, { buttons: 0 });
      await api.mouse('mousePressed', x0, y0, extra);
      for (let i = 1; i <= steps; i++) { await api.mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, extra); await sleep(8); }
      await api.mouse('mouseReleased', x1, y1, extra);
      await sleep(80);
    },
    async click(x, y) { await api.mouse('mouseMoved', x, y, { buttons: 0 }); await api.mouse('mousePressed', x, y); await api.mouse('mouseReleased', x, y); await sleep(60); },
    async key(key, { code = null, mods = 0, text = undefined } = {}) {
      const base = { key, code: code || (key.length === 1 ? `Key${key.toUpperCase()}` : key), modifiers: mods, windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : ({ Delete: 46, Backspace: 8, Home: 36, End: 35, ArrowLeft: 37, ArrowRight: 39, Escape: 27, Enter: 13 }[key] || 0) };
      const t = text !== undefined ? text : key.length === 1 ? key : undefined;
      await cdp('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', ...base, text: t });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(60);
    },
    async shot(file, clip = null) {
      const r = await cdp('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    },
    async setTheme(theme) { await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`); await sleep(200); },
    // Chrome keeps writing to its profile until it exits, so wait for that before removing the folder
    // (a remove at process exit raced it and left an oxi-audio-ed-* folder behind on every run).
    async close() {
      const exited = new Promise((r) => proc.once('exit', r));
      try { await send('Browser.close'); } catch { /* gone */ }
      proc.kill();
      await Promise.race([exited, sleep(5000)]);
      if (!profile) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the exit hook tries again */ }
    },
  };
  return api;
}
