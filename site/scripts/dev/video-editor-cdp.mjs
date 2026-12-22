// Minimal CDP helper for the video editor checks: launches headless Chrome for Testing.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { seedProfile, acceptDialogs } from './chrome-profile.mjs';
export async function launch({ width = 1440, height = 900, mobile = false, dark = false, headless = true, extraArgs = [] } = {}) {
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright'); let chrome;
  for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) { const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'); if (fs.existsSync(p)) { chrome = p; break; } }
  const profile = seedProfile(fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-ved-')));
  const args = [headless ? '--headless=new' : '', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--enable-gpu', ...extraArgs, 'about:blank'].filter(Boolean);
  const browser = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res) => { let b = ''; browser.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
  const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const wait = new Map(); const logs = []; const handlers = new Map();
  acceptDialogs(ws);
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method && handlers.has(m.method)) { for (const fn of handlers.get(m.method)) { try { fn(m.params); } catch { /* test handler */ } } } if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } else if (m.method === 'Runtime.consoleAPICalled') { logs.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description).join(' ')); } else if (m.method === 'Runtime.exceptionThrown') { logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)); } else if (m.method === 'Log.entryAdded' && !/^Banner not shown|beforeunload/.test(m.params.entry.text)) { logs.push(`[log ${m.params.entry.level}] ${m.params.entry.text} ${m.params.entry.url || ''}`); } else if (m.method === 'Page.downloadWillBegin' || m.method === 'Browser.downloadProgress') { logs.push('[dl] ' + JSON.stringify(m.params).slice(0, 200)); } });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await s('Emulation.setTouchEmulationEnabled', { enabled: true });
  await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await s('Page.enable'); await s('Runtime.enable'); await s('Log.enable');
  const ev = async (e) => { const r = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const shot = async (file) => { const r = await s('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); };
  // Remove the profile once Chrome has exited (it writes until then). close() returns a promise for callers
  // that await it; a script that exits straight away still gets a synchronous kill-and-remove on exit.
  const rmProfile = () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  const exited = new Promise((r) => browser.once('exit', r));
  const onExit = () => { try { browser.kill('SIGKILL'); } catch {} rmProfile(); };
  process.once('exit', onExit);
  const close = () => { try { browser.kill(); } catch {} return Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]).then(() => { process.removeListener('exit', onExit); rmProfile(); }); };
  /** Listen for a CDP event of the page session (Fetch.requestPaused, …). */
  const on = (method, fn) => { if (!handlers.has(method)) handlers.set(method, []); handlers.get(method).push(fn); };
  return { send: s, ev, shot, logs, close, on };
}
