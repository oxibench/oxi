// Tiny Chrome DevTools Protocol driver for the shell checks (no npm packages).
//   const b = await launch(); const p = await b.page({ width: 390, mobile: true, theme: 'dark' });
//   await p.go(url); await p.ev('1+1'); await p.shot(path); b.close();
import { spawn } from 'node:child_process';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chrome for Testing');
}

export async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-shell-'));
  const browser = spawn(findChrome(), ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  // A check that throws never reaches close(): stop Chrome and remove its profile when the script ends, however it ends.
  process.once('exit', () => { try { browser.kill('SIGKILL'); } catch { /* gone */ } try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* in use */ } });
  const wsUrl = await new Promise((res) => { let b = ''; browser.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const wait = new Map();
  const listeners = new Set();
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  return {
    send,
    on: (fn) => listeners.add(fn),
    async page({ width = 1440, height = 900, mobile = false, theme = 'dark', reducedMotion = false } = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const errors = [];
      listeners.add((m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
        if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push(`${m.params.entry.text} ${m.params.entry.url || ''}`);
      });
      await send('Runtime.enable', {}, sessionId);
      await send('Log.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      const setSize = async (w, h, mob) => {
        await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mob ? 2 : 1, mobile: mob }, sessionId);
        await send('Emulation.setTouchEmulationEnabled', { enabled: mob }, sessionId);
      };
      await setSize(width, height, mobile);
      const features = [{ name: 'prefers-color-scheme', value: theme }];
      if (reducedMotion) features.push({ name: 'prefers-reduced-motion', value: 'reduce' });
      await send('Emulation.setEmulatedMedia', { features }, sessionId);
      const ev = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      };
      const p = {
        sessionId, errors, ev, setSize,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        async go(url, ms = 900) {
          await send('Page.navigate', { url }, sessionId);
          await new Promise((r) => setTimeout(r, ms));
        },
        async shot(file, full = true) {
          const h = full ? await ev('Math.min(document.documentElement.scrollHeight, 5200)') : null;
          const w = await ev('document.documentElement.clientWidth');
          const params = { format: 'png' };
          if (full) Object.assign(params, { captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
          const s = await send('Page.captureScreenshot', params, sessionId);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, Buffer.from(s.data, 'base64'));
        },
        async key(key, opts = {}) {
          const mods = (opts.meta ? 4 : 0) | (opts.ctrl ? 2 : 0) | (opts.shift ? 8 : 0) | (opts.alt ? 1 : 0);
          const base = { key, modifiers: mods, windowsVirtualKeyCode: opts.code || 0, code: opts.codeName || '' };
          if (opts.text) base.text = opts.text;
          await send('Input.dispatchKeyEvent', { type: opts.text ? 'keyDown' : 'rawKeyDown', ...base }, sessionId);
          await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId);
        },
        async type(text) { await send('Input.insertText', { text }, sessionId); },
        async overflow() {
          return ev(`(()=>{const vw=document.documentElement.clientWidth;const bad=[...document.querySelectorAll('body *')].filter(e=>{const b=e.getBoundingClientRect();if(!b.width||b.right<=vw+1)return false;let a=e.parentElement;while(a){const s=getComputedStyle(a);if(/(auto|scroll|hidden|clip)/.test(s.overflowX)&&a!==document.body&&a!==document.documentElement)return false;a=a.parentElement}return getComputedStyle(e).position!=='fixed'}).slice(0,6).map(e=>e.tagName.toLowerCase()+'.'+(typeof e.className==='string'?e.className.trim().split(/\\s+/).join('.'):'')+' r='+Math.round(e.getBoundingClientRect().right));return {vw,sw:document.documentElement.scrollWidth,bodySw:document.body.scrollWidth,bad}})()`);
        },
      };
      return p;
    },
    close() { try { browser.kill(); } catch { /* gone */ } },
  };
}
