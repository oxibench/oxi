import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { seedProfile } from './chrome-profile.mjs';
const [,, base, W, outDir, ...tools] = process.argv;
const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright'); let chrome;
for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) { const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'); if (fs.existsSync(p)) { chrome = p; break; } }
const browser = spawn(chrome, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-shot-')))}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res) => { let b = ''; browser.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const wait = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const w = Number(W); const mobile = w < 600;
await send('Emulation.setDeviceMetricsOverride', { width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }, sessionId);
await send('Page.enable', {}, sessionId);
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
const shot = async (name) => { const h = await ev('Math.min(document.documentElement.scrollHeight, 4000)'); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } }, sessionId); fs.writeFileSync(path.join(outDir, `${name}-${w}.png`), Buffer.from(s.data, 'base64')); };
await send('Page.navigate', { url: base + '?mode=simple' }, sessionId); await new Promise((r) => setTimeout(r, 2500));
await shot('home');
for (const t of tools) {
  await send('Page.navigate', { url: base + '?mode=simple' }, sessionId); await new Promise((r) => setTimeout(r, 1500));
  const r = await ev(`(async()=>{const b=[...document.querySelectorAll('button,a,[role=button]')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(t)}));if(!b)return 'nf';b.click();await new Promise(r=>setTimeout(r,1500));return 'ok'})()`);
  console.log(t, r); await shot('t-' + t.replace(/\W+/g, '_'));
}
browser.kill(); process.exit(0);
