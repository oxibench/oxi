#!/usr/bin/env node
// Tests of the website's server: runs worker.js in wrangler's local mode with a throwaway database and pretend Google and
// GitHub servers. Nothing goes online. Needs target/site (server/deploy.sh --stage).
//   node server/test.mjs            WRANGLER=<path> uses an installed wrangler;  --serve keeps it running afterwards
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8451);
const [bin, ...pre] = process.env.WRANGLER ? [process.env.WRANGLER] : ['npx', '--yes', 'wrangler@4'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-server-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };
let pass = 0, fail = 0;
const ok = (cond, what, extra) => { if (cond) pass++; else { fail++; console.log(`  FAIL ${what}${extra === undefined ? '' : `  -> ${JSON.stringify(extra)}`}`); } };

const google = [];
let released = true;
const fake = http.createServer((req, res) => {
  if (req.url.startsWith('/mp/collect')) {
    let s = '';
    req.on('data', (d) => { s += d; }).on('end', () => { google.push({ url: req.url, headers: req.headers, body: JSON.parse(s) }); res.writeHead(204).end(); });
  } else if (req.url.endsWith('/releases/latest')) res.writeHead(302, { Location: released ? '/x/releases/tag/v1.2.3' : '/x/releases' }).end();
  else res.writeHead(/\/v1\.2\.3\/(Oxibench-mac-arm64\.zip|Oxibench-windows-x64-setup\.exe|Oxibench-linux-x64\.AppImage)$/.test(req.url) ? 302 : 404, { Location: '/file' }).end();
});
await new Promise((r) => fake.listen(PORT + 1, '127.0.0.1', r));
const mock = `http://127.0.0.1:${PORT + 1}`;

const state = ['--persist-to', tmp];
execFileSync(bin, [...pre, 'd1', 'execute', 'oxibench', '--local', '--yes', ...state, '--file', 'schema.sql'], { cwd: here, env, stdio: 'pipe' });
const vars = { STATS_KEY: 'test-key', GA_ID: 'G-TEST', GA_SECRET: 'test-secret', GA_URL: `${mock}/mp/collect`, GITHUB: mock };
const child = spawn(bin, [...pre, 'dev', '--local', '--port', String(PORT), ...state, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

const base = `http://localhost:${PORT}`;
const send = (p, body, headers = {}, method = 'POST') => fetch(base + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const stats = async (q = '') => (await fetch(`${base}/api/stats${q}`, { headers: { Authorization: 'Bearer test-key' } })).json();
const seen = { name: 'view', tool: 'pdf-merge', visit: '1234567890', ms: 1500 };
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/release`)).ok) break; } catch { /* starting */ }
    if (i > 120) throw new Error(`the server did not start:\n${log.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  // counts
  ok((await send('/api/event', { ...seen, first: true, from: 'news.example.com' })).status === 204, 'a view is counted');
  ok((await send('/api/event', { ...seen, name: 'save' })).status === 204, 'a save is counted');
  ok((await send('/api/event', { ...seen, name: 'problem', code: 'E-PDF-PASSWORD' })).status === 204, 'an error code is counted');
  for (const [what, body] of Object.entries({
    'unknown name': { ...seen, name: 'constructor' }, 'a file name as tool': { ...seen, tool: 'My taxes.pdf' }, 'no tool': { ...seen, tool: undefined },
    'free text as code': { ...seen, name: 'problem', code: 'could not open My taxes.pdf' }, 'no visit': { ...seen, visit: 'abc' }, 'list as tool': { ...seen, tool: ['a'] },
    'not JSON': 'hello', 'a list': [], 'too long': { ...seen, pad: 'x'.repeat(2000) },
  })) ok((await send('/api/event', body)).status === 400, `refused: ${what}`);
  ok((await send('/api/event', seen, { Origin: 'https://evil.example' })).status === 400, 'refused: another site');
  // feedback
  const nasty = '<img src=x onerror=alert(1)> it broke';
  ok((await send('/api/feedback', { kind: 'problem', message: nasty, email: 'a@example.com', about: 'Tool: pdf-merge' })).status === 201, 'feedback is stored');
  ok((await send('/api/feedback', { kind: 'idea', message: '  ', email: '', about: '' })).status === 400, 'refused: empty message');
  ok((await send('/api/feedback', { kind: 'idea', message: 'x', email: 'nope', about: '' })).status === 400, 'refused: bad email');
  ok((await send('/api/feedback', { kind: 'idea', message: 'x'.repeat(4001), email: '', about: '' })).status === 400, 'refused: too long');
  const many = [];
  for (let i = 0; i < 8; i++) many.push((await send('/api/feedback', { kind: 'idea', message: 'x', email: '', about: '' })).status);
  ok(many.includes(429), 'too many messages in a minute are refused', many);
  // downloads
  const rel = await (await fetch(`${base}/api/release`)).json();
  ok(rel.version === '1.2.3' && rel.files.sort().join() === 'linux,mac,windows', 'only files of the release are offered', rel);
  const get = (p, ua = 'Mozilla/5.0', method = 'GET') => fetch(base + p, { method, redirect: 'manual', headers: { 'User-Agent': ua } });
  const dl = await get('/download/mac');
  ok(dl.status === 302 && dl.headers.get('location') === 'https://github.com/oxibench/oxi/releases/download/v1.2.3/Oxibench-mac-arm64.zip', 'a download goes to GitHub', dl.headers.get('location'));
  const dlWin = await get('/download/windows');
  ok(dlWin.status === 302 && dlWin.headers.get('location') === 'https://github.com/oxibench/oxi/releases/download/v1.2.3/Oxibench-windows-x64-setup.exe', 'windows download goes to GitHub', dlWin.headers.get('location'));
  const dlLin = await get('/download/linux');
  ok(dlLin.status === 302 && dlLin.headers.get('location') === 'https://github.com/oxibench/oxi/releases/download/v1.2.3/Oxibench-linux-x64.AppImage', 'linux download goes to GitHub', dlLin.headers.get('location'));
  await get('/download/mac', 'Googlebot/2.1'); await get('/download/mac', 'curl', 'HEAD');
  ok((await get('/download/mac-intel')).headers.get('location') === `${base}/?mode=advanced#app`, 'a missing file goes to the page');
  ok((await get('/download/constructor')).status === 404, 'an unknown file is 404');
  // numbers
  ok((await fetch(`${base}/api/stats`)).status === 401, 'the numbers need the key');
  ok((await fetch(`${base}/api/stats?id=1`, { method: 'DELETE', headers: { Authorization: 'Bearer wrong' } })).status === 401, 'deleting needs the key');
  await new Promise((r) => setTimeout(r, 300));
  let s = await stats();
  const n = (name, key) => (s.totals.find((t) => t.name === name && t.key === key) || {}).n;
  ok(n('view', 'pdf-merge') === 1 && n('save', 'pdf-merge') === 1 && n('problem', 'E-PDF-PASSWORD pdf-merge') === 1 && n('visit', 'news.example.com') === 1, 'the totals are right', s.totals);
  ok(n('download', 'mac') === 1 && n('download', 'windows') === 1 && n('download', 'linux') === 1, 'one real download per platform; the bot and the HEAD request are not counted', s.totals.filter((t) => t.name === 'download'));
  const msg = s.messages.find((m) => m.message === nasty);
  ok(msg && msg.email === 'a@example.com', 'the message is in the inbox');
  ok((await fetch(`${base}/api/stats?id=${msg.id}`, { method: 'DELETE', headers: { Authorization: 'Bearer test-key' } })).status === 204, 'a message can be deleted');
  s = await stats();
  ok(!s.messages.some((m) => m.id === msg.id), 'the message is gone');
  // Google
  const view = google.find((g) => g.body.events[0].name === 'page_view');
  ok(view && view.url.includes('measurement_id=G-TEST') && view.body.events[0].params.tool === 'pdf-merge' && view.body.events[0].params.session_id === '1234567890', 'Google gets the view', view);
  ok(['file_saved', 'problem_shown', 'feedback_sent', 'app_download'].every((x) => google.some((g) => g.body.events[0].name === x)), 'Google gets the other counts');
  ok(!/onerror|example\.com"|a@example/.test(JSON.stringify(google.map((g) => g.body)).replaceAll('news.example.com', '')), 'Google never gets a message or an email');
  ok(google.every((g) => !g.headers['x-forwarded-for'] && !JSON.stringify(g.body).includes('ip_override')), 'Google never gets an address');
  // site
  const page = await get('/');
  ok(page.status === 200 && /connect-src 'self'/.test(page.headers.get('content-security-policy') || ''), 'the site is served with its rules');
  ok((await get('/privacy')).status === 200 && (await get('/install.sh')).status === 200 && (await get('/stats')).status === 200, 'privacy, installer and numbers pages exist');
  // the pages of site/scripts/pages.mjs, as Cloudflare serves them
  for (const [at, h1] of [['/merge-pdf', 'Merge PDFs'], ['/png-to-webp', 'PNG to WebP'], ['/pdf-tools', 'PDF tools'], ['/tools', 'All tools'], ['/image-editor', 'Image editor']]) {
    const r = await get(at);
    const html = await r.text();
    ok(r.status === 200 && new RegExp(`<h1[^>]*>${h1}</h1>`).test(html) && html.includes(`${at}">`) && /connect-src 'self'/.test(r.headers.get('content-security-policy') || ''), `${at} is a page of its own`, r.status);
  }
  const ext = await get('/merge-pdf.html');
  ok([301, 307, 308].includes(ext.status) && new URL(ext.headers.get('location'), base).pathname === '/merge-pdf', '/merge-pdf.html leads to /merge-pdf', ext.status);
  const none = await get('/no-such-page');
  ok(none.status === 404 && /There is no page here/.test(await none.text()), 'an unknown address answers 404 with its page', none.status);
  ok(/xml/.test((await get('/sitemap.xml')).headers.get('content-type') || '') && (await get('/robots.txt')).status === 200, 'sitemap and robots.txt');
} catch (err) { fail++; console.log(err); }
console.log(`${pass} passed, ${fail} failed`);
const stop = () => { child.kill('SIGTERM'); fake.close(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0); }, 800); };
if (process.argv.includes('--serve')) { console.log(base); process.on('SIGINT', stop); process.on('SIGTERM', stop); } else stop();
