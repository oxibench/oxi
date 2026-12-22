// Small Chrome DevTools Protocol driver for the QA sweep (no npm packages).
//   const b = await launch(); const p = await b.page({ width, height, mobile, theme }); ... ; await b.close();
// Chrome for Testing from Playwright's cache (or CHROME_BIN), always with --mute-audio. The profile
// directory this creates is removed again by close().
import { spawn } from 'node:child_process';
import { seedProfile, acceptDialogs } from './dev/chrome-profile.mjs';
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
  throw new Error('no Chrome for Testing (set CHROME_BIN)');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-qa-chrome-'));
  const browser = spawn(findChrome(), ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let b = '';
    const t = setTimeout(() => rej(new Error('Chrome did not start')), 30000);
    browser.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]); } });
  });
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
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq;
    const t = setTimeout(() => { if (wait.has(id)) { wait.delete(id); rej(new Error(`CDP timeout: ${method}`)); } }, 120000);
    wait.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  return {
    send,
    async page({ width = 1440, height = 900, mobile = false, theme = 'light', reducedMotion = false } = {}) {
      // Each page gets its own browser context: separate localStorage, so tabs with different
      // themes (the app syncs its theme across tabs) never affect each other.
      const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const log = []; // { t, level: 'error' | 'warning', text }
      const push = (level, text) => log.push({ t: Date.now(), level, text: String(text).slice(0, 400) });
      listeners.add((m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Runtime.exceptionThrown') push('error', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning' || m.params.type === 'assert')) push(m.params.type === 'warning' ? 'warning' : 'error', m.params.args.map((a) => a.value ?? a.description).join(' '));
        if (m.method === 'Log.entryAdded' && (m.params.entry.level === 'error' || m.params.entry.level === 'warning')) push(m.params.entry.level, `${m.params.entry.text} ${m.params.entry.url || ''}`.trim());
      });
      await send('Runtime.enable', {}, sessionId);
      await send('Log.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      await send('DOM.enable', {}, sessionId);
      await send('Accessibility.enable', {}, sessionId);
      await send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId }).catch(() => {});
      const ev = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      };
      const p = {
        sessionId, log, ev, send: (m, params) => send(m, params, sessionId), sleep, width, height, mobile, theme,
        async setSize(w, h, mob) {
          p.width = w; p.height = h; p.mobile = mob;
          await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: mob }, sessionId);
          await send('Emulation.setTouchEmulationEnabled', mob ? { enabled: true, maxTouchPoints: 5 } : { enabled: false }, sessionId);
          await send('Emulation.setEmitTouchEventsForMouse', { enabled: false }, sessionId).catch(() => {});
        },
        async setMedia(th, rm) {
          p.theme = th;
          const features = [{ name: 'prefers-color-scheme', value: th }, { name: 'prefers-reduced-motion', value: rm ? 'reduce' : 'no-preference' }];
          await send('Emulation.setEmulatedMedia', { features }, sessionId);
        },
        async go(url, ms = 900) {
          await send('Page.navigate', { url }, sessionId);
          await sleep(ms);
        },
        async reload(ms = 900) { await send('Page.reload', {}, sessionId); await sleep(ms); },
        async waitFor(expr, timeout = 10000, every = 100) {
          const end = Date.now() + timeout;
          for (;;) {
            let v = null;
            try { v = await ev(expr); } catch { v = null; }
            if (v) return v;
            if (Date.now() > end) return null;
            await sleep(every);
          }
        },
        async shot(file, { scale = 1, maxH = null, format = 'png', quality = 70 } = {}) {
          const dims = await ev('({w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight, vh: innerHeight})');
          const h = Math.max(1, Math.min(dims.h, maxH || dims.h));
          const params = { format, captureBeyondViewport: true, clip: { x: 0, y: 0, width: dims.w, height: h, scale } };
          if (format === 'jpeg') params.quality = quality;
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
        async tab(shift = false) { await p.key('Tab', { code: 9, codeName: 'Tab', shift }); },
        async type(text) { await send('Input.insertText', { text }, sessionId); },
        async click(x, y) {
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
        },
        /** Unnamed interactive nodes from the accessibility tree: [{ role, desc }]. */
        async unnamed(scopeSel = 'body') {
          const { nodes } = await send('Accessibility.getFullAXTree', {}, sessionId);
          const roles = new Set(['button', 'textbox', 'combobox', 'checkbox', 'slider', 'spinbutton', 'radio', 'searchbox', 'switch', 'listbox', 'link', 'menuitem', 'tab', 'menuitemcheckbox', 'menuitemradio', 'option']);
          const out = [];
          for (const n of nodes) {
            if (n.ignored || !n.role || !roles.has(n.role.value)) continue;
            if (n.name && String(n.name.value || '').trim()) continue;
            if (!n.backendDOMNodeId) continue;
            try {
              const { object } = await send('DOM.resolveNode', { backendNodeId: n.backendDOMNodeId }, sessionId);
              const r = await send('Runtime.callFunctionOn', {
                objectId: object.objectId, returnByValue: true,
                functionDeclaration: `function(sel){ const e=this; if(!e.closest || !e.closest(sel)) return null; const b=e.getBoundingClientRect(); const cs=getComputedStyle(e); if(!b.width||!b.height||cs.visibility==='hidden') return null; return e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(typeof e.className==='string'&&e.className.trim()?'.'+e.className.trim().split(/\\s+/).join('.'):'')+(e.type?'[type='+e.type+']':''); }`,
                arguments: [{ value: scopeSel }],
              }, sessionId);
              await send('Runtime.releaseObject', { objectId: object.objectId }, sessionId).catch(() => {});
              if (r.result && r.result.value) out.push({ role: n.role.value, desc: r.result.value });
            } catch { /* node gone */ }
          }
          return out;
        },
        async close() { await send('Target.closeTarget', { targetId }).catch(() => {}); await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}); },
      };
      await p.setSize(width, height, mobile);
      await p.setMedia(theme, reducedMotion);
      // The app keeps the theme in localStorage; pin it to the emulated one for every load.
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('oxi-theme',${JSON.stringify(theme)});localStorage.setItem('oxi-mode','simple');}catch(e){}` }, sessionId);
      return p;
    },
    async close() {
      try { ws.close(); } catch { /* gone */ }
      try { browser.kill('SIGKILL'); } catch { /* gone */ }
      await sleep(300);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ }
    },
  };
}
