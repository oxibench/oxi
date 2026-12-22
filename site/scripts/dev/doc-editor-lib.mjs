// Shared driver for the document editor tests (no npm packages).
// Headless Chrome for Testing, muted, with a seeded throwaway profile that never downloads into ~/Downloads.
// The profile is deleted on close.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
import { findChrome } from './pdf-editor-cdp.mjs';

export const PORT = Number(process.env.PORT || 8163);
export const BASE = process.env.BASE || `http://localhost:${PORT}/`;
export const EDITOR_URL = `${BASE}?mode=simple#/t/doc-editor`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
export const mods = (...names) => names.reduce((m, n) => m | MODS[n], 0);
// The editor maps ⌘ on Mac and Ctrl elsewhere; headless Chrome on macOS reports a Mac platform.
export const MOD = process.platform === 'darwin' ? MODS.meta : MODS.ctrl;

const KEYS = {
  Enter: [13, 'Enter', '\r'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'], Escape: [27, 'Escape'], ' ': [32, 'Space', ' '],
  ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], Home: [36, 'Home'], End: [35, 'End'],
  '[': [219, 'BracketLeft'], ']': [221, 'BracketRight'], '\\': [220, 'Backslash'], '/': [191, 'Slash'],
};

// US layout: character -> [virtual key, code, needs shift]
const PUNCT = {
  '.': [190, 'Period'], ',': [188, 'Comma'], '-': [189, 'Minus'], '=': [187, 'Equal'], ';': [186, 'Semicolon'], "'": [222, 'Quote'], '`': [192, 'Backquote'],
  '#': [51, 'Digit3', 1], '*': [56, 'Digit8', 1], '_': [189, 'Minus', 1], '~': [192, 'Backquote', 1], '>': [190, 'Period', 1], '<': [188, 'Comma', 1],
  '!': [49, 'Digit1', 1], '?': [191, 'Slash', 1], ':': [186, 'Semicolon', 1], '(': [57, 'Digit9', 1], ')': [48, 'Digit0', 1], '+': [187, 'Equal', 1], '"': [222, 'Quote', 1],
};

export async function launch({ width = 1400, height = 900, mobile = false, scheme = 'light' } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-doced-'));
  const downloadDir = path.join(profile, 'dl');
  const proc = spawn(findChrome(), ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(profile)}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (method, params) => send(method, params, sessionId);
  await S('Page.enable'); await S('Runtime.enable'); await S('Log.enable'); await S('DOM.enable');
  await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await S('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  fs.mkdirSync(downloadDir, { recursive: true });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
  const errors = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  const api = {
    errors, S, downloadDir,
    async goto(url = EDITOR_URL) { await S('Page.navigate', { url }); await sleep(600); },
    async reload() { await S('Page.reload', {}); await sleep(600); },
    async ev(expr) {
      const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async until(expr, timeout = 20000, label = expr) {
      const t0 = Date.now();
      for (;;) {
        const v = await api.ev(`(()=>{try{return !!(${expr})}catch(e){return false}})()`).catch(() => false);
        if (v) return true;
        if (Date.now() - t0 > timeout) throw new Error('timeout waiting for: ' + label);
        await sleep(80);
      }
    },
    async shot(file) { const s = await S('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.data, 'base64')); },
    async mouse(type, x, y, extra = {}) { await S('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...extra }); },
    async click(x, y, extra = {}) { await api.mouse('mouseMoved', x, y, extra); await api.mouse('mousePressed', x, y, extra); await api.mouse('mouseReleased', x, y, extra); await sleep(30); },
    async drag(x1, y1, x2, y2, steps = 10) {
      await api.mouse('mouseMoved', x1, y1); await api.mouse('mousePressed', x1, y1);
      for (let i = 1; i <= steps; i++) { await api.mouse('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, { buttons: 1 }); await sleep(10); }
      await api.mouse('mouseReleased', x2, y2); await sleep(30);
    },
    /** A real tap: touch events, then the mouse events and click the browser makes from them. */
    async tap(x, y) {
      await S('Input.synthesizeTapGesture', { x, y, duration: 40, tapCount: 1, gestureSourceType: 'touch' });
      await sleep(80);
    },
    /** Center of the first element matching a selector (scrolled into view), or null. */
    async center(sel) {
      return api.ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'nearest',inline:'nearest'}); const r=e.getBoundingClientRect(); if(!r.width&&!r.height) return null; return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`);
    },
    async clickSel(sel) { const c = await api.center(sel); if (!c) throw new Error('not visible: ' + sel); await api.click(c.x, c.y); return c; },
    async tapSel(sel) { const c = await api.center(sel); if (!c) throw new Error('not visible: ' + sel); await api.tap(c.x, c.y); return c; },
    /** A real key press. key is a DOM key name or one character; modifiers from mods(). */
    async key(key, modifiers = 0) { // eslint-disable-line
      const k = KEYS[key];
      let vk, code, text;
      if (k) [vk, code, text] = k;
      else if (/^[a-z]$/i.test(key)) { vk = key.toUpperCase().charCodeAt(0); code = 'Key' + key.toUpperCase(); text = key; }
      else if (/^[0-9]$/.test(key)) { vk = key.charCodeAt(0); code = 'Digit' + key; text = key; }
      else if (PUNCT[key]) { const [v, c, sh] = PUNCT[key]; vk = v; code = c; text = key; if (sh) modifiers |= MODS.shift; }
      else { vk = 0; code = ''; text = key; }
      if (modifiers & (MODS.meta | MODS.ctrl)) text = undefined;
      const shiftUp = modifiers & MODS.shift && text && text.length === 1 && /[a-z]/.test(text) ? text.toUpperCase() : text;
      await S('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, text: shiftUp, unmodifiedText: shiftUp });
      await S('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
      await sleep(15);
    },
    /** Types text character by character as key presses, so beforeinput/input fire as they do for a person. */
    async typeKeys(text) { for (const ch of text) { if (ch === '\n') await api.key('Enter'); else await api.key(ch); } },
    /** Inserts text as an IME commit would (one insertText). */
    async insert(text) { await S('Input.insertText', { text }); await sleep(15); },
    async setFiles(selector, files) {
      const { root } = await S('DOM.getDocument', { depth: 1 });
      const { nodeId } = await S('DOM.querySelector', { nodeId: root.nodeId, selector });
      await S('DOM.setFileInputFiles', { files, nodeId });
    },
    close() {
      try { ws.close(); } catch { /* gone */ }
      try { proc.kill('SIGKILL'); } catch { /* gone */ }
      setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } }, 300);
    },
  };
  return api;
}

/** A pass/fail counter. ok(name, cond, detail) records and prints; done() prints the summary and sets the exit code. */
export function reporter(title) {
  let pass = 0, fail = 0;
  const failed = [];
  console.log(`\n${title}`);
  return {
    ok(name, cond, detail) {
      if (cond) { pass++; console.log(`  ok   ${name}`); }
      else { fail++; failed.push(name); console.log(`  FAIL ${name}${detail !== undefined ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400) : ''}`); }
      return Boolean(cond);
    },
    get fail() { return fail; },
    done() {
      console.log(`\n${title}: ${pass} passed, ${fail} failed`);
      if (fail) { console.log('Failed: ' + failed.join(' | ')); process.exitCode = 1; }
      return fail;
    },
  };
}

/** Opens the editor at the given size, clears its saved session, and waits until it mounts. */
export async function openEditor(opts = {}) {
  const b = await launch(opts);
  await b.goto(EDITOR_URL);
  await b.until(`document.querySelector('.ed-doc')`, 20000, 'editor mount');
  await b.ev(`indexedDB.deleteDatabase('oxibench-doc-editor'), true`);
  await b.reload();
  await b.until(`document.querySelector('.ed-doc') && document.querySelector('.ed-doc').oxiDoc`, 20000, 'editor mount after reset');
  return b;
}

export const H = `document.querySelector('.ed-doc').oxiDoc`;
