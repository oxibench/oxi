import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { seedProfile } from './chrome-profile.mjs';
const URL_ = process.argv[2] || process.env.BASE || 'http://localhost:8000/'; const W = Number(process.argv[3] || 390);
const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright'); let chrome;
for (const d of fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()) { const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'); if (fs.existsSync(p)) { chrome = p; break; } }
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-ov-'));
const browser = spawn(chrome, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${seedProfile(PROFILE)}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res) => { let b = ''; browser.stderr.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const wait = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 844, deviceScaleFactor: 3, mobile: true }, sessionId);
await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }, sessionId);
await send('Page.enable', {}, sessionId);
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
const click = (txt) => `(async()=>{const b=[...document.querySelectorAll('button,a,[role=button]')].find(x=>x.offsetParent&&x.textContent.trim().startsWith(${JSON.stringify(txt)}));if(!b)return 'nf';b.click();await new Promise(r=>setTimeout(r,1200));return 'ok'})()`;
const measure = `(()=>{const g=document.documentElement.style.overflowX;document.documentElement.style.overflowX='visible';const vw=document.documentElement.clientWidth;const raw=document.documentElement.scrollWidth;const bad=[...document.querySelectorAll('body *')].filter(e=>{const b=e.getBoundingClientRect();return b.width&&b.right>vw+1&&!e.closest('[style*=overflow],pre,code,.sx-out')}).slice(0,6).map(e=>e.tagName.toLowerCase()+'.'+(typeof e.className==='string'?e.className.trim().split(/\s+/).join('.'):'')+' r='+Math.round(e.getBoundingClientRect().right));document.documentElement.style.overflowX=g;return {vw,raw,guarded:document.documentElement.scrollWidth,bad}})()`;
const scen = [['home', '?mode=simple', null], ['advanced', '?mode=advanced', null], ['all tools', '?mode=simple#/tools', null], ['tool: Compress PDF', '?mode=simple', 'Compress PDF'], ['tool: Merge PDFs', '?mode=simple', 'Merge PDFs']];
let failed = 0;
for (const [name, q, c] of scen) {
  await send('Page.navigate', { url: URL_ + q }, sessionId); await new Promise((r) => setTimeout(r, 2500));
  const cl = c ? await ev(click(c)) : '';
  const m = await ev(measure); if (m.raw > m.vw || m.bad.length) failed++;
  console.log(W, name, cl, JSON.stringify(m));
}
const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId); fs.writeFileSync(process.argv[4] || '/dev/null', Buffer.from(shot.data, 'base64'));
browser.kill(); await new Promise((r) => setTimeout(r, 300)); fs.rmSync(PROFILE, { recursive: true, force: true });
console.log(failed ? `${failed} page(s) overflow at ${W}px` : `no overflow at ${W}px`); process.exit(failed ? 1 : 0);
